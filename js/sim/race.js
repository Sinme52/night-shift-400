// NIGHT SHIFT 400 — レース進行
//
// フェーズ: burnout（任意でタイヤを温める）→ staging（スタートラインへ）→ countdown（赤3灯→青）
//          → racing（400m）→ finished
// 描画・音には依存しない。UI へは events 配列で通知する。

import { Vehicle } from './vehicle.js';
import { AIDriver, PlayerDriver, planLaunch, mulberry32 } from './driver.js';

export const DT = 1 / 1000;
export const ROLLOUT = 0.3;          // この距離を動いた瞬間を「スタートした」とみなす
export const SIXTY_FT = 18.288;
export const BURNOUT_BOX = -9;       // バーンアウト位置（スタートラインの手前）

export class Race {
  /**
   * o: { playerSpec, rivalSpec, cond, assist, tcs, rival: {skill, seed}, distance, seed }
   */
  constructor(o) {
    this.dist = o.distance || 400;
    this.cond = o.cond || 'dry';
    this.rng = mulberry32(o.seed ?? ((Math.random() * 1e9) | 0));
    const pPlan = planLaunch(o.playerSpec, this.cond);
    const rPlan = planLaunch(o.rivalSpec, this.cond);
    const pv = new Vehicle(o.playerSpec, { cond: this.cond });
    const rv = new Vehicle(o.rivalSpec, { cond: this.cond });
    this.player = {
      isPlayer: true, veh: pv, plan: pPlan,
      driver: new PlayerDriver(o.playerSpec, o.assist || 'easy', pPlan, { tcs: o.tcs }),
      res: newRes(), dispX: BURNOUT_BOX, finished: false,
    };
    this.rival = {
      isPlayer: false, veh: rv, plan: rPlan,
      driver: new AIDriver(o.rivalSpec, {
        skill: o.rival?.skill ?? 0.7, seed: (o.rival?.seed ?? 1) + ((this.rng() * 1e6) | 0),
        launchRpm: rPlan.launchRpm, releaseTime: rPlan.releaseTime,
      }),
      res: newRes(), dispX: BURNOUT_BOX, finished: false,
    };
    this.cars = [this.player, this.rival];
    this.phase = 'burnout'; this.tPhase = 0;
    this.lights = 0; this.green = false; this.tRace = 0;
    this.greenAt = 0;
    this.acc = 0;
    this.events = [];
    this.result = null;
    this.endTimer = -1;
  }

  emit(type, data) { this.events.push({ type, ...data }); }
  drainEvents() { const e = this.events.slice(); this.events.length = 0; return e; }

  /** プレイヤーが「準備完了（ステージ）」を押した。 */
  playerReady() { if (this.phase === 'burnout') this.player.driver.ready = true; }

  setPhase(p) { this.phase = p; this.tPhase = 0; this.emit('phase', { phase: p }); }

  update(dtFrame) {
    this.acc += Math.min(dtFrame, 0.1);
    let n = 0;
    while (this.acc >= DT && n < 120) { this.acc -= DT; n++; this.substep(DT); }
    if (n === 120) this.acc = 0;
  }

  substep(dt) {
    this.tPhase += dt;
    const ph = this.phase;

    if (ph === 'burnout') {
      for (const c of this.cars) {
        const inp = c.driver.update(dt, c.veh, ph);
        inp.hold = true;
        c.veh.step(dt, inp);
        c.dispX = BURNOUT_BOX;
        this.pump(c);
      }
      if ((this.player.driver.ready && this.rival.driver.ready) || this.tPhase > 40) {
        for (const c of this.cars) { c.driver.onStage(c.veh); c.veh.ww = 0; }
        this.setPhase('staging');
      }
      return;
    }

    if (ph === 'staging') {
      const T = 2.0, k = Math.min(1, this.tPhase / T), e = k * k * (3 - 2 * k);
      for (const c of this.cars) {
        const inp = c.driver.update(dt, c.veh, ph);
        inp.hold = true; inp.clutch = 1;
        c.veh.step(dt, inp);
        c.dispX = BURNOUT_BOX * (1 - e);
        c.veh.events.length = 0;
      }
      if (this.tPhase >= T + 0.5) {
        for (const c of this.cars) { c.veh.x = 0; c.veh.v = 0; c.veh.ww = 0; c.dispX = 0; }
        this.greenAt = 2.4 + 0.7 + this.rng() * 1.9;
        this.setPhase('countdown');
      }
      return;
    }

    if (ph === 'countdown') {
      const L = this.tPhase >= 2.4 ? 3 : this.tPhase >= 1.6 ? 2 : this.tPhase >= 0.8 ? 1 : 0;
      if (L !== this.lights) { this.lights = L; this.emit('light', { n: L }); }
      for (const c of this.cars) {
        const inp = c.driver.update(dt, c.veh, ph);
        inp.hold = false;
        c.veh.step(dt, inp);
        c.dispX = c.veh.x;
        this.pump(c);
        if (c.veh.x > ROLLOUT) {
          c.res.foul = true;
          this.finish(c.isPlayer ? 'rival' : 'player', 'foul');
          return;
        }
      }
      if (this.tPhase >= this.greenAt) {
        this.green = true; this.tRace = 0;
        for (const c of this.cars) { c.driver.onGreen(); c.veh.t = 0; }
        this.setPhase('racing');
        this.emit('green', {});
      }
      return;
    }

    if (ph === 'finished') {
      // 決着後：アクセルを戻してブレーキ。車はそのまま惰性で減速していく
      for (const c of this.cars) {
        const inp = c.driver.update(dt, c.veh, ph);
        inp.hold = false; inp.throttle = 0; inp.nos = false; inp.clutch = 1; inp.brake = 0.55;
        c.veh.step(dt, inp);
        c.dispX = c.veh.x;
        c.veh.events.length = 0;
      }
      return;
    }

    if (ph === 'racing') {
      this.tRace += dt;
      const t = this.tRace;
      for (const c of this.cars) {
        const v = c.veh, r = c.res;
        const inp = c.driver.update(dt, v, ph);
        inp.hold = false;
        v.step(dt, inp);
        c.dispX = v.x;
        this.pump(c);
        if (c.finished) continue;
        if (v.kmh > r.maxKmh) r.maxKmh = v.kmh;
        if (v.rpm > r.maxRpm) r.maxRpm = v.rpm;
        if (!r.rt && v.x >= ROLLOUT) { r.rt = t; if (c.isPlayer) this.emit('reaction', { rt: t }); }
        if (!r.t60 && v.x >= SIXTY_FT) {
          r.t60 = t - r.rt;
          if (c.isPlayer) this.emit('sixty', { t60: r.t60, ideal: c.plan.t60 });
        }
        if (!r.t100 && v.kmh >= 100) r.t100 = t - r.rt;
        if (!r.t200m && v.x >= 200) r.t200m = t;
        if (v.x >= this.dist) {
          r.time = t - (v.x - this.dist) / Math.max(v.v, 1);
          r.et = r.time - r.rt; r.trap = v.kmh;
          c.finished = true; c.driver.onFinish();
          this.emit('finish', { who: c.isPlayer ? 'player' : 'rival', time: r.time, first: !this.firstDone });
          if (!this.firstDone) this.firstDone = c.isPlayer ? 'player' : 'rival';
        }
        if (v.blown && !r.blown) { r.blown = true; r.blownAt = t; }
      }
      const p = this.player, q = this.rival;
      if (this.endTimer < 0) {
        if (p.finished && q.finished) this.endTimer = 1.6;
        else if (p.finished && (q.res.blown || t - p.res.time > 6)) this.endTimer = 1.0;
        else if (q.finished && p.res.blown) this.endTimer = 1.5;
        else if (q.finished && t - q.res.time > 12) this.endTimer = 0.5;
        else if (p.res.blown && q.res.blown) this.endTimer = 2;
        else if (t > 60) this.endTimer = 0.1;
      } else {
        this.endTimer -= dt;
        if (this.endTimer <= 0) {
          let w;
          if (p.finished && q.finished) w = p.res.time <= q.res.time ? 'player' : 'rival';
          else w = p.finished ? 'player' : 'rival';
          this.finish(w, p.res.blown && !p.finished ? 'blown' : (!p.finished && q.finished ? 'dnf' : 'normal'));
        }
      }
    }
  }

  /** 車両イベントを UI 向けイベントに変換する。 */
  pump(c) {
    const ev = c.veh.events;
    if (!ev.length) return;
    for (const e of ev) {
      const who = c.isPlayer ? 'player' : 'rival';
      if (e.type === 'shift' && c.isPlayer && this.phase === 'racing' && e.to > e.from && e.from >= 1) {
        const opt = c.veh.spec.shiftRpm[e.from - 1];
        const d = e.rpm - opt;
        const ad = Math.abs(d);
        const grade = ad <= 150 ? 'perfect' : ad <= 400 ? 'good' : d < 0 ? 'early' : 'late';
        c.res.shifts.push({ from: e.from, to: e.to, rpm: e.rpm, opt, grade });
        this.emit('shiftGrade', { grade, diff: d, rpm: e.rpm, opt, from: e.from, to: e.to });
      }
      this.emit('veh', { who, ev: e });
    }
    ev.length = 0;
  }

  finish(winner, reason) {
    if (this.phase === 'finished') return;
    const p = this.player.res, q = this.rival.res;
    this.result = {
      winner, reason, cond: this.cond, dist: this.dist,
      player: p, rival: q,
      margin: p.time && q.time ? q.time - p.time : null,
      perfects: p.shifts.filter(s => s.grade === 'perfect').length,
      idealT60: this.player.plan.t60,
    };
    for (const c of this.cars) c.driver.onFinish();
    this.setPhase('finished');
  }
}

function newRes() {
  return { rt: 0, t60: 0, t100: 0, t200m: 0, time: 0, et: 0, trap: 0, maxKmh: 0, maxRpm: 0, blown: false, foul: false, shifts: [] };
}
