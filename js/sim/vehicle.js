// NIGHT SHIFT 400 — 車両の縦方向ダイナミクス
//
// 3つの慣性（エンジン／駆動輪／車体）を、クラッチの摩擦とタイヤのスリップで繋いだモデル。
//   エンジン ──(クラッチ: 容量つき摩擦)── ギア ── 駆動輪 ──(タイヤ: スリップ率→摩擦係数)── 車体
// 1ステップ 1ms 程度で回す想定（低速時のタイヤは硬いので、車輪速は半陰解法で更新する）。

import { G, RHO, RPM2RAD, TIRE_COND, clamp, smoothstep, naTorque, boostGain } from './spec.js';

const PB = 14, PC = 1.45;                 // タイヤ曲線（Pacejka 簡易形）: ピークはスリップ率 約13%
const muCurve = s => Math.sin(PC * Math.atan(PB * s));
const muSlope = s => PC * PB * Math.cos(PC * Math.atan(PB * s)) / (1 + PB * PB * s * s);

export class Vehicle {
  constructor(spec, opts = {}) {
    this.spec = spec;
    this.cond = opts.cond || 'dry';
    this.ambient = opts.ambient ?? (this.cond === 'wet' ? 14 : 20);
    this.condMu = TIRE_COND[this.cond][spec.tireStage];
    this.events = [];
    this.reset();
  }

  reset() {
    const s = this.spec;
    this.t = 0;
    this.x = 0; this.v = 0; this.a = 0; this.aF = 0;
    this.we = s.idle * RPM2RAD;      // エンジン角速度
    this.ww = 0;                     // 駆動輪角速度
    this.gear = 0;                   // 実際に噛んでいるギア（0 = ニュートラル／シフト中）
    this.selGear = 0;                // シフトレバーの位置
    this.shiftTimer = 0; this.shiftTarget = 0; this.shiftLock = 0;
    this.locked = false;             // クラッチが完全に繋がっているか
    this.throttle = 0; this.clutchPedal = 1;
    this.boost = 0;
    this.nosLeft = s.nos ? s.nos.duration : 0; this.nosActive = false;
    this.tireTemp = this.ambient;
    this.clutchHeat = 0;
    this.stress = 0; this.blown = false; this.knock = false;
    this.stalled = false; this.stallTimer = 0;
    this.limCut = false; this.limHold = 0; this.lcCut = false; this.cutTimer = 0; this.limiterHits = 0;
    this.slip = 0; this.slipSpeed = 0; this.wheelie = false; this.nz = 0;
    this.engineTq = 0; this.clutchTq = 0; this.load = 0; this.clutchSlip = 0;
    this.lastShift = null;
    this.events.length = 0;
  }

  get rpm() { return this.we / RPM2RAD; }
  get kmh() { return this.v * 3.6; }
  get wheelKmh() { return this.ww * this.spec.tireR * 3.6; }
  get tireGrip() {
    const s = this.spec;
    const cold = clamp((75 - this.tireTemp) / 55), hot = clamp((this.tireTemp - 125) / 50);
    return 1 - s.tireCold * cold - 0.12 * hot;
  }

  emit(type, data) { this.events.push({ type, t: this.t, ...data }); }
  drainEvents() { const e = this.events.slice(); this.events.length = 0; return e; }

  /** シフト操作。dir = +1 / -1。戻り値: 'ok' | 'grind' | 'busy' | 'none' */
  shift(dir) {
    const s = this.spec, n = s.gears.length;
    if (this.shiftTimer > 0 || this.shiftLock > 0) return 'busy';
    const tgt = clamp(this.selGear + dir, 0, n);
    if (tgt === this.selGear) return 'none';
    let ok = this.clutchPedal >= 0.6 || tgt === 0;
    let cut = 0;
    if (!ok) {
      if (s.gearboxType === 'seq') {
        if (dir > 0) { ok = true; cut = s.shiftTime + 0.035; } else ok = this.throttle < 0.3;
      } else if (s.gearboxType === 'dog') {
        ok = this.throttle < 0.35;
      }
    }
    if (!ok) {
      this.shiftLock = 0.28;
      this.emit('grind', { gear: this.selGear });
      return 'grind';
    }
    this.lastShift = { from: this.selGear, to: tgt, rpm: this.rpm, t: this.t };
    this.emit('shift', this.lastShift);
    this.selGear = tgt;
    this.cutTimer = Math.max(this.cutTimer, cut);
    if (tgt === 0) { this.gear = 0; this.locked = false; return 'ok'; }
    this.gear = 0; this.locked = false;
    this.shiftTarget = tgt; this.shiftTimer = s.shiftTime;
    return 'ok';
  }

  /** シミュレーション外から直接ギアを入れる（スタート準備など）。 */
  setGear(g) { this.selGear = g; this.gear = g; this.shiftTimer = 0; this.locked = false; }

  /**
   * 1ステップ進める。
   * inp: { throttle 0..1, clutch 0..1（1 = 踏み切り）, nos, brake 0..1, hold（ラインロック: 車体を固定） }
   */
  step(dt, inp) {
    const s = this.spec;
    this.t += dt;
    const th = clamp(inp.throttle || 0), cl = clamp(inp.clutch || 0);
    this.throttle = th; this.clutchPedal = cl;
    if (this.shiftLock > 0) this.shiftLock -= dt;
    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt;
      if (this.shiftTimer <= 0) { this.gear = this.shiftTarget; this.locked = false; this.emit('engage', { gear: this.gear }); }
    }

    let rpm = this.we / RPM2RAD;

    // ---- エンスト／再始動
    if (this.stalled) {
      if (cl > 0.7 || this.gear === 0) {
        this.stallTimer += dt;
        if (this.stallTimer > 0.9 && !this.blown) { this.stalled = false; this.we = s.idle * RPM2RAD; rpm = s.idle; this.emit('restart'); }
      } else if (rpm > 700 && !this.blown) { this.stalled = false; }
    } else if (rpm < 320 && !this.blown) {
      this.stalled = true; this.stallTimer = 0; this.emit('stall');
    }

    // ---- 燃料カット（レブリミッター／ローンチコントロール／点火カット）
    // レブリミッターは「当てたら損」：一度カットが入ると最低 0.1 秒、回転が 220rpm 落ちるまで燃料が戻らない
    if (this.limHold > 0) this.limHold -= dt;
    if (rpm > s.revLimit) { if (!this.limCut) { this.limiterHits++; this.limHold = 0.1; this.emit('limiter'); } this.limCut = true; }
    else if (rpm < s.revLimit - 220 && this.limHold <= 0) this.limCut = false;
    const lcOn = s.launchRpm > 0 && this.v < 0.6 && cl > 0.5 && th > 0.3;
    if (lcOn) { if (rpm > s.launchRpm) this.lcCut = true; else if (rpm < s.launchRpm - 70) this.lcCut = false; }
    else this.lcCut = false;
    if (this.cutTimer > 0) this.cutTimer -= dt;
    const dead = this.blown || this.stalled;
    const cut = dead || this.limCut || this.lcCut || this.cutTimer > 0;
    let thEff = cut ? 0 : th;
    if (!dead && !cut && rpm < s.idle + 200) thEff = Math.max(thEff, clamp((s.idle + 120 - rpm) / 400, 0, 0.4));

    // ---- 駆動系の状態
    const ratio = this.gear > 0 ? s.gears[this.gear - 1] * s.final : 0;
    const fade = 1 - 0.4 * smoothstep(0.55, 1, this.clutchHeat);
    const eng = 1 - cl;
    const capFrac = eng <= 0.06 ? 0 : Math.pow((eng - 0.06) / 0.94, s.clutchExp);
    const Tcap = s.clutchCap * capFrac * fade;
    const engaged = ratio > 0 && Tcap > 0;

    // ---- ブースト
    if (s.turbo) {
      const tb = s.turbo;
      const flow = smoothstep(tb.spoolStart, tb.spoolFull, rpm);
      const loaded = engaged && (this.locked || Tcap > 0.3 * s.clutchCap);
      const noLoadK = this.lcCut || (lcOn && s.hasLaunchControl) ? 0.8 : 0.5;
      const pedal = dead ? 0 : th;
      const target = tb.boost * flow * Math.pow(pedal, 1.3) * (loaded ? 1 : noLoadK);
      let tau;
      if (target > this.boost) tau = tb.lag * (0.45 + 1.1 * (1 - clamp(rpm / s.revLimit)));
      else tau = pedal < 0.2 ? 0.12 : 0.45;
      const prev = this.boost;
      this.boost += (target - this.boost) * Math.min(1, dt / tau);
      if (prev > 0.25 && pedal < 0.2 && !this._bov) { this._bov = true; this.emit('bov', { boost: prev }); }
      if (pedal > 0.5) this._bov = false;
    }

    // ---- エンジントルク
    const ω = Math.max(this.we, 1);
    let full = naTorque(s, rpm);
    if (s.turbo) full *= boostGain(s, this.boost);
    this.nosActive = false;
    if (inp.nos && s.nos && this.nosLeft > 0 && th > 0.85 && rpm > 3000 && this.gear > 0 && !cut) {
      full += s.nos.powerW / ω;
      this.nosLeft -= dt; this.nosActive = true;
    }
    const fric = s.fricBase * (0.045 + 0.085 * (rpm / s.hwLimit) ** 2) * (dead ? 3 : 1);
    const Te = thEff * (full + fric) - fric;
    this.engineTq = Te;
    this.load = clamp(thEff * full / Math.max(1, s.peakTq));

    // ---- エンジンへの負担（許容トルク超過／オーバーレブ）
    this.knock = false;
    if (!dead) {
      const gross = thEff * full;
      if (gross > s.safeTq) { this.stress += (gross / s.safeTq - 1) * 1.25 * dt; this.knock = true; }
      if (rpm > s.overRev) this.stress = 1.01;
      if (this.stress >= 1) { this.blown = true; this.emit('blown', { rpm }); }
    }

    // ---- タイヤ
    const mg = s.mass * G;
    const dN = s.mass * this.aF * s.cgH / s.wheelbase * s.transferFactor;
    let Nz;
    if (s.layout === 'FF') Nz = Math.max(mg * 0.12, mg * s.frontStatic - dN);
    else if (s.layout === '4WD') Nz = mg * 0.97;
    else { Nz = Math.min(mg, mg * (1 - s.frontStatic) + dN); }
    this.wheelie = s.rwd && Nz >= mg * 0.985;
    this.nz = Nz;
    const perTire = Nz / s.nDriven / (mg / 4);
    const loadSens = clamp(1 - 0.06 * (perTire - 1), 0.86, 1.04);
    const mu = s.mu * this.condMu * s.diffFactor * this.tireGrip * loadSens;
    const hold = !!inp.hold;
    const v = hold ? 0 : this.v;
    const r = s.tireR;
    const vref = Math.max(Math.abs(v), 1.5);
    const slip = (this.ww * r - v) / vref;
    const F = Nz * mu * muCurve(slip);
    const dFdw = Nz * mu * Math.max(0, muSlope(slip)) * r / vref;
    const Tt = r * F;
    this.slip = slip; this.slipSpeed = this.ww * r - v;

    // ---- クラッチとエンジン／車輪の回転
    const Ie = s.engineInertia, Iw = s.wheelInertia, η = s.eff;
    let Tc = 0;
    if (!engaged) {
      this.locked = false;
      this.we += dt * Te / Ie;
      this.ww += dt * (-Tt) / (Iw + dt * r * dFdw);
      this.clutchSlip = 0;
    } else {
      const Ieq = Iw + Ie * ratio * ratio * η;
      if (this.locked) {
        Tc = (Te * Iw + Ie * ratio * Tt) / Ieq;
        if (Math.abs(Tc) > Tcap) this.locked = false;
      }
      if (this.locked) {
        this.ww += dt * (Te * ratio * η - Tt) / (Ieq + dt * r * dFdw);
        this.we = this.ww * ratio;
        this.clutchSlip = 0;
      } else {
        const dω = this.we - this.ww * ratio;
        Tc = Tcap * clamp(dω / 3, -1, 1);
        const we1 = this.we + dt * (Te - Tc) / Ie;
        const ww1 = this.ww + dt * (Tc * ratio * η - Tt) / (Iw + dt * r * dFdw);
        const dω1 = we1 - ww1 * ratio;
        this.we = we1; this.ww = ww1;
        this.clutchHeat += Math.abs(Tc * dω) * dt / (s.clutchCap * 2200);
        this.clutchSlip = dω / RPM2RAD;
        if (dω1 * dω <= 0 || Math.abs(dω1) < 2) {
          const TcLock = (Te * Iw + Ie * ratio * Tt) / Ieq;
          if (Math.abs(TcLock) <= Tcap) { this.locked = true; this.we = this.ww * ratio; }
        }
      }
    }
    this.clutchTq = Tc;
    if (this.we < 0) this.we = 0;
    if (this.ww < 0 && this.v <= 0) this.ww = 0;
    this.clutchHeat = Math.max(0, this.clutchHeat - dt / 40);

    // ---- 車体
    const brake = clamp(inp.brake || 0);
    if (hold) {
      this.a = 0; this.v = 0;
    } else {
      const drag = 0.5 * RHO * s.cdA * this.v * this.v;
      const roll = this.v > 0.05 ? s.crr * mg : 0;
      let Fx = F - drag - roll;
      if (brake > 0) {
        Fx -= brake * mg * 0.95;
        this.ww = Math.max(0, this.ww - dt * brake * 60);
      }
      this.a = Fx / s.effMass;
      this.v += this.a * dt;
      if (this.v < 0) { this.v = 0; if (this.a < 0) this.a = 0; }
      this.x += this.v * dt;
    }
    this.aF += (this.a - this.aF) * Math.min(1, dt / 0.09);

    // ---- タイヤ温度
    const heat = Math.abs(F * this.slipSpeed);
    this.tireTemp += heat * dt / s.tireHeatCap - (this.tireTemp - this.ambient) * dt / 45;
  }
}
