// NIGHT SHIFT 400 — ドライバー（AI と、プレイヤーの操作アシスト）
//
// どちらも「ペダルとシフトレバー」だけを操作する。車の物理はプレイヤーも AI も完全に同じ。

import { Vehicle } from './vehicle.js';
import { clamp, staticTorque, RPM2RAD } from './spec.js';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const slew = (cur, tgt, up, down, dt) => (tgt > cur ? Math.min(tgt, cur + up * dt) : Math.max(tgt, cur - down * dt));

/** 発進前にバーンアウトでタイヤを温める必要があるか。 */
export function needsBurnout(spec) { return spec.nDriven === 2 && spec.tireCold >= 0.06; }
/** スタート時に想定するタイヤ温度。 */
export function stagedTireTemp(spec, ambient = 20) { return needsBurnout(spec) ? 84 : ambient + 6; }

// ---------------------------------------------------------------- AI

export class AIDriver {
  /**
   * p: { skill 0..1, launchRpm, releaseTime, seed, reaction（省略時は skill から） }
   */
  constructor(spec, p = {}) {
    this.spec = spec;
    const rnd = this.rnd = mulberry32(p.seed ?? 12345);
    const sk = this.skill = clamp(p.skill ?? 1);
    const miss = 1 - sk;
    const gauss = () => (rnd() + rnd() + rnd() - 1.5) / 1.5;
    this.launchRpm = clamp((p.launchRpm ?? spec.peakTqRpm) + gauss() * miss * 700, spec.idle + 500, spec.revLimit - 200);
    this.releaseTime = Math.max(0.08, (p.releaseTime ?? 0.4) * (1 + miss * (rnd() * 0.9 - 0.25)));
    this.slipTarget = 0.15 + miss * 0.25;
    this.tcGain = 2.5 + sk * 5.5;
    this.shiftAt = spec.shiftRpm.map(r => Math.min(spec.revLimit - 70, r - miss * (150 + rnd() * 650) + gauss() * miss * 150));
    this.shiftDelay = 0.03 + miss * 0.20 + rnd() * miss * 0.08;
    this.flatShift = sk > 0.8;
    this.reaction = p.reaction ?? (0.14 + miss * 0.28 + rnd() * (0.06 + miss * 0.12));
    this.nosGear = spec.layout === '4WD' ? 1 : 2;
    this.state = 'idle'; this.st = 0;
    this.ready = false;
    this.th = 0; this.cl = 1;
    this.out = { throttle: 0, clutch: 1, nos: false, brake: 0, hold: false };
    this.wantBurnout = needsBurnout(spec);
  }

  /** NOS は低回転や高ブーストで撃つとエンジンを壊すので、許容トルクに収まるときだけ使う。 */
  nosSafe(veh) {
    const s = this.spec;
    if (!s.nos || veh.rpm < 3200) return false;
    return staticTorque(s, veh.rpm) + s.nos.powerW / (veh.rpm * RPM2RAD) <= s.safeTq * 1.015;
  }

  holdRpm(veh, target) {
    if (veh.spec.launchRpm > 0) return 1;
    return clamp(0.14 + (target - veh.rpm) * 0.0016, 0, 1);
  }

  onStage(veh) { this.state = 'stage'; this.st = 0; veh.setGear(0); }
  onGreen() { this.state = 'react'; this.st = 0; }
  onFinish() { this.state = 'coast'; this.st = 0; }

  update(dt, veh, phase) {
    const s = this.spec;
    let th = 0, cl = 1, nos = false, brake = 0;
    this.st += dt;
    if (veh.blown && this.state !== 'coast') this.state = 'dead';
    else if (veh.stalled && (this.state === 'launch' || this.state === 'run' || this.state === 'shift')) { this.state = 'recover'; this.st = 0; }

    switch (this.state) {
      case 'idle':
        this.state = phase === 'burnout' ? (this.wantBurnout ? 'bo_rev' : 'bo_wait') : 'stage';
        this.st = 0;
        break;
      case 'bo_wait':
        if (this.st > 1.2 + this.rnd() * 0.01) this.ready = true;
        th = this.st > 0.4 && this.st < 1.0 ? 0.35 : 0;
        break;
      case 'bo_rev':
        if (veh.selGear === 0 && veh.clutchPedal >= 0.62) veh.shift(1);
        th = this.holdRpm(veh, s.revLimit * 0.72);
        if (this.st > 1.0 && veh.gear === 1) { this.state = 'bo_spin'; this.st = 0; }
        break;
      case 'bo_spin':
        cl = 0;
        th = clamp(0.6 + (s.revLimit * 0.78 - veh.rpm) * 0.002, 0.25, 1);
        if (veh.tireTemp >= 88 || this.st > 7 || veh.stalled) { this.state = 'bo_done'; this.st = 0; }
        break;
      case 'bo_done':
        if (this.st > 0.5) this.ready = true;
        break;
      case 'stage':
        if (phase === 'countdown' || phase === 'racing') {
          if (veh.selGear === 0 && veh.clutchPedal >= 0.62) veh.shift(1);
          th = this.holdRpm(veh, this.launchRpm);
        }
        break;
      case 'react':
        th = this.holdRpm(veh, this.launchRpm);
        if (veh.selGear === 0 && veh.clutchPedal >= 0.62) veh.shift(1);
        if (this.st >= this.reaction) { this.state = 'launch'; this.st = 0; }
        break;
      case 'launch': {
        // 半クラッチ区間：駆動力はクラッチの繋ぎ具合で決まるので、空転したら少し切り、収まれば繋いでいく
        if (this.lcl === undefined) this.lcl = 0.93;
        // （いつまでもクラッチを滑らせ続けない：繋ぎ時間＋0.8秒を過ぎたら、あとはアクセルで空転を抑える）
        const slipping = veh.slip > this.slipTarget;
        if (slipping && this.st < this.releaseTime + 0.8) this.lcl = Math.min(0.93, this.lcl + this.tcGain * 0.5 * dt);
        else this.lcl -= 0.93 / this.releaseTime * dt;
        cl = Math.max(0, this.lcl);
        th = 1;
        if (slipping && (veh.locked || this.st >= this.releaseTime + 0.8)) th = clamp(1 - (veh.slip - this.slipTarget) * this.tcGain, 0.15, 1);
        if (veh.rpm > s.revLimit - 250) th = Math.min(th, 0.5);
        if (cl <= 0) { this.state = 'run'; this.st = 0; }
        if (cl >= 0.9) this.out.clutch = this.cl = cl;
        break;
      }
      case 'run': {
        cl = 0; th = 1;
        if (veh.slip > this.slipTarget) th = clamp(1 - (veh.slip - this.slipTarget) * this.tcGain, 0.15, 1);
        const g = veh.selGear;
        nos = g >= this.nosGear && veh.slip < 0.3 && this.nosSafe(veh);
        const settled = veh.locked || this.st > 0.6;
        if (settled && g >= 1 && g < s.gears.length && veh.gear === g && (veh.rpm >= this.shiftAt[g - 1] || (veh.limCut && veh.rpm > this.shiftAt[g - 1] - 500))) {
          this.state = 'shift'; this.st = 0; this.req = false; this.tgt = g + 1;
          if (s.gearboxType === 'seq') { veh.shift(1); this.req = true; }
        }
        break;
      }
      case 'shift': {
        const type = s.gearboxType;
        if (type === 'seq') { cl = 0; th = 1; }
        else if (type === 'dog') { cl = 0; th = 0; if (!this.req && veh.throttle < 0.3) { veh.shift(1); this.req = true; } }
        else { cl = 1; th = this.flatShift ? 1 : 0; if (!this.req && veh.clutchPedal >= 0.62) { veh.shift(1); this.req = true; } }
        if (this.req && veh.gear === this.tgt) {
          this.engT = (this.engT ?? 0) + dt;
          if (this.engT >= (type === 'synchro' ? this.shiftDelay : this.shiftDelay * 0.3)) { this.state = 'run'; this.st = 0; this.engT = 0; }
        } else this.engT = 0;
        if (this.st > 1.5) { this.state = 'run'; this.st = 0; }
        break;
      }
      case 'recover':
        // エンストした：クラッチを切って再始動を待ち、回転を上げて繋ぎ直す
        cl = 1; th = veh.stalled ? 0 : this.holdRpm(veh, Math.max(this.launchRpm, s.peakTqRpm * 0.8));
        if (!veh.stalled && veh.rpm > s.peakTqRpm * 0.6 && this.st > 0.3) {
          if (veh.selGear === 0) veh.shift(1);
          this.state = 'launch'; this.st = 0; this.lcl = 0.93; this.releaseTime = Math.max(this.releaseTime, 0.5);
        }
        break;
      case 'coast':
        cl = 1; th = 0; brake = 0.55;
        break;
      case 'dead':
        cl = 1; th = 0; brake = 0;
        break;
    }
    this.th = slew(this.th, th, 11, 22, dt);
    this.cl = slew(this.cl, cl, 18, 18, dt);
    const o = this.out;
    o.throttle = this.th; o.clutch = this.cl; o.nos = nos; o.brake = brake;
    return o;
  }
}

// ---------------------------------------------------------------- 発進プランの探索

const planCache = new WeakMap();

/** その車・路面でいちばん速い「発進回転数」と「クラッチを繋ぐ時間」を総当たりで探す。 */
export function planLaunch(spec, cond = 'dry') {
  let byCond = planCache.get(spec);
  if (!byCond) { byCond = {}; planCache.set(spec, byCond); }
  if (byCond[cond]) return byCond[cond];
  let best = null;
  const lo = Math.max(spec.idle + 700, 1800), hi = spec.revLimit - 300;
  for (let i = 0; i < 7; i++) {
    const launchRpm = lo + (hi - lo) * i / 6;
    for (const releaseTime of [0.12, 0.25, 0.45, 0.75, 1.1]) {
      const r = simulateRun(spec, { cond, launchRpm, releaseTime, dist: 100, noPlan: true });
      if (r.time > 0 && (!best || r.time < best.time)) best = { launchRpm, releaseTime, time: r.time, t60: r.t60 - r.rt };
    }
  }
  if (!best) best = { launchRpm: spec.peakTqRpm, releaseTime: 0.6, time: 9, t60: 2.6 };
  byCond[cond] = best;
  return best;
}

/**
 * 1台だけを AI に走らせて結果を返す（ガレージの予想タイム、テスト、ストーリーの難度調整用）。
 */
export function simulateRun(spec, o = {}) {
  const cond = o.cond || 'dry';
  const dist = o.dist || 400;
  const dt = o.dt || 1 / 1000;
  const veh = new Vehicle(spec, { cond });
  veh.tireTemp = o.tireTemp ?? stagedTireTemp(spec, veh.ambient);
  const plan = o.noPlan ? o : { ...planLaunch(spec, cond), ...o };
  const drv = new AIDriver(spec, {
    skill: o.skill ?? 1, seed: o.seed ?? 7, reaction: o.reaction ?? 0,
    launchRpm: plan.launchRpm, releaseTime: plan.releaseTime,
  });
  drv.onStage(veh);
  for (let i = 0; i < 1.2 / dt; i++) veh.step(dt, drv.update(dt, veh, 'countdown'));
  veh.t = 0; veh.x = 0; veh.v = 0;
  drv.onGreen();
  const res = { rt: 0, t60: 0, t100: 0, time: 0, trap: 0, blown: false, log: o.log ? [] : null };
  let t = 0, n = 0;
  while (t < 60) {
    veh.step(dt, drv.update(dt, veh, 'racing'));
    t += dt; n++;
    if (!res.rt && veh.x >= 0.3) res.rt = t;
    if (!res.t60 && veh.x >= 18.288) res.t60 = t;
    if (!res.t100 && veh.v >= 100 / 3.6) res.t100 = t;
    if (res.log && n % Math.round(0.05 / dt) === 0) {
      res.log.push({ t, x: veh.x, kmh: veh.kmh, rpm: veh.rpm, gear: veh.selGear, slip: veh.slip, boost: veh.boost, th: veh.throttle, cl: veh.clutchPedal, locked: veh.locked, a: veh.a, st: drv.state });
    }
    if (veh.x >= dist) { res.time = t - (veh.x - dist) / Math.max(veh.v, 1); res.trap = veh.kmh; break; }
    if (veh.blown) { res.blown = true; break; }
  }
  res.et = res.time - res.rt;
  res.stress = veh.stress; res.limiterHits = veh.limiterHits; res.tireTemp = veh.tireTemp; res.clutchHeat = veh.clutchHeat;
  return res;
}

// ---------------------------------------------------------------- プレイヤー

/**
 * プレイヤーの入力を車へ渡す層。
 * assist = 'easy' : クラッチは自動（発進の半クラッチと変速時の断続をコンピューターが行う）
 * assist = 'real' : クラッチペダルも自分で操作する
 */
// イージーモードのトラクション補助（AI の最上級 0.15 / 8 より甘い）
const TC_SLIP = 0.2, TC_GAIN = 5, TC_CL = 4, TC_FLOOR = 0.5;

/** 半クラッチの位置（ペダル 0..1）：エンジンの最大トルクをちょうど伝えられるところ。 */
export function bitePoint(spec) {
  const frac = clamp(spec.peakTq * 1.02 / spec.clutchCap, 0.05, 0.95);
  return clamp(1 - (0.06 + 0.94 * Math.pow(frac, 1 / spec.clutchExp)), 0.05, 0.9);
}

export class PlayerDriver {
  /** opts.tcs : トラクション補助（駆動輪が空転したらアクセルを戻す）。クラッチ操作のモードとは独立。 */
  constructor(spec, assist = 'easy', plan = null, opts = {}) {
    this.spec = spec; this.assist = assist; this.plan = plan;
    this.tcs = opts.tcs !== false; this.tcActive = false;
    this.bite = bitePoint(spec);
    this.raw = { throttle: 0, clutch: 0, nos: false };
    this.queue = [];
    this.state = 'hold'; this.st = 0;
    this.cl = 1; this.ready = false;
    this.out = { throttle: 0, clutch: 1, nos: false, brake: 0, hold: false };
    this.finished = false;
    this.lastShiftResult = null;
  }
  shiftUp() { this.queue.push(1); }
  shiftDown() { this.queue.push(-1); }
  onStage(veh) { veh.setGear(0); this.state = 'hold'; this.st = 0; this.queue.length = 0; this.cl = 1; }
  onGreen() {}
  onFinish() { this.finished = true; }

  update(dt, veh, phase) {
    const s = this.spec, o = this.out;
    let th = this.raw.throttle, cl;
    this.st += dt;
    this.lastShiftResult = null;
    this.tcActive = false;
    if (this.finished || phase === 'staging') {
      this.queue.length = 0;
      this.cl = slew(this.cl, 1, 18, 18, dt);
      o.throttle = phase === 'staging' ? Math.min(th, 0.5) : 0; o.clutch = this.cl; o.nos = false;
      o.brake = this.finished ? 0.55 : 0;
      return o;
    }
    if (this.assist === 'real') {
      cl = this.raw.clutch;
      while (this.queue.length) this.lastShiftResult = veh.shift(this.queue.shift());
      this.cl = cl;
      if (this.tcs && phase === 'racing' && veh.gear > 0 && cl < 0.6 && veh.slip > TC_SLIP) {
        const lim = clamp(1 - (veh.slip - TC_SLIP) * TC_GAIN, TC_FLOOR, 1);
        if (th > lim) { th = lim; this.tcActive = true; }
      }
    } else {
      cl = this.state === 'drive' ? 0 : 1;
      const type = s.gearboxType;
      switch (this.state) {
        case 'hold':
          cl = 1;
          if (this.queue.length) {
            const d = this.queue.shift();
            if (d > 0 && veh.selGear === 0) { this.lastShiftResult = veh.shift(1); this.state = 'engage'; this.st = 0; }
          }
          break;
        case 'engage':
          cl = 1;
          if (veh.gear > 0) { this.state = 'launch'; this.st = 0; }
          break;
        case 'launch': {
          // 半クラッチはコンピューターが行う：空転したら少し切り、収まれば繋いでいく（AI より少し鈍い）
          const T = Math.max(0.22, (this.plan?.releaseTime ?? 0.45) * 1.1);
          if (this.st <= dt * 1.5) this.lcl = 0.93;
          if (this.tcs && phase !== 'burnout' && veh.slip > TC_SLIP && this.st < T + 0.8) this.lcl = Math.min(0.93, this.lcl + TC_CL * dt);
          else this.lcl -= 0.93 / T * dt;
          cl = Math.max(0, this.lcl);
          if (veh.rpm > s.revLimit - 250) th = Math.min(th, 0.5);
          if (cl <= 0) { this.state = 'drive'; this.st = 0; }
          this.queue.length = 0;
          break;
        }
        case 'drive':
          cl = 0;
          if (this.queue.length) {
            const d = this.queue.shift();
            const tgt = clamp(veh.selGear + d, 0, s.gears.length);
            if (tgt !== veh.selGear) {
              if (tgt === 0) { veh.shift(d); this.state = 'hold'; }
              else if (type === 'seq' && d > 0) { this.lastShiftResult = veh.shift(1); }
              else { this.state = 'shift'; this.st = 0; this.dir = d; this.req = false; this.tgt = tgt; }
            }
          }
          break;
        case 'shift':
          if (type === 'dog' && this.dir > 0) {
            cl = 0; th = 0;
            if (!this.req && veh.throttle < 0.3) { this.lastShiftResult = veh.shift(this.dir); this.req = true; }
          } else {
            cl = 1;
            if (!this.req && veh.clutchPedal >= 0.62) { this.lastShiftResult = veh.shift(this.dir); this.req = true; }
          }
          if (this.req && veh.gear === this.tgt) { this.state = 'drive'; this.st = 0; }
          if (this.st > 1.2) { this.state = 'drive'; this.st = 0; }
          this.queue.length = 0;        // 変速中の連打は受け付けない
          break;
      }
      const rate = this.state === 'drive' ? 11 : 18;
      this.cl = this.state === 'launch' ? cl : slew(this.cl, cl, 18, rate, dt);
      // トラクション補助：駆動輪が空転したらアクセルを戻す（バーンアウト中は効かせない）
      if (this.tcs && phase !== 'burnout' && veh.gear > 0 && veh.slip > TC_SLIP && (this.state === 'drive' || this.state === 'launch')) {
        const lim = clamp(1 - (veh.slip - TC_SLIP) * TC_GAIN, TC_FLOOR, 1);
        if (th > lim) { th = lim; this.tcActive = true; }
      }
    }
    o.throttle = th; o.clutch = this.cl; o.nos = this.raw.nos; o.brake = 0;
    return o;
  }
}
