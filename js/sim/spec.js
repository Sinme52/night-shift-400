// NIGHT SHIFT 400 — 車両スペックの組み立て
//
// 車両データ（cars.js）＋装着パーツ（tune）＋セッティング（setup）から、
// 物理シミュレーションが使う数値一式（spec）を作る。描画にも音にも依存しない。

import { EMPTY_TUNE } from '../data/parts.js';

export const G = 9.80665;
export const PS_W = 735.49875;
export const RHO = 1.2;
export const RPM2RAD = Math.PI / 30;
export const GRID_STEP = 50;
export const GRID_MAX = 12500;
const GRID_N = GRID_MAX / GRID_STEP + 1;

export const TIRE_MU = [1.00, 1.08, 1.18, 1.32, 1.55];
export const TIRE_COLD = [0.03, 0.04, 0.06, 0.11, 0.20];   // 冷えているときのグリップ低下率
export const TIRE_COND = {
  dry: [1, 1, 1, 1, 1],
  damp: [0.93, 0.93, 0.91, 0.87, 0.80],
  wet: [0.80, 0.80, 0.76, 0.66, 0.52],
};

export const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** 単調3次補間（オーバーシュートしない）。pts = [[x, y], ...] */
export function pchip(pts) {
  const n = pts.length;
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const d = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return x => {
    if (x <= xs[0]) return ys[0] * lerp(0.35, 1, clamp(x / xs[0]));
    if (x >= xs[n - 1]) return Math.max(0, ys[n - 1] * (1 - (x - xs[n - 1]) / 900));
    let i = 0;
    while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i]
      + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

const KB = 0.85;           // 1bar あたりのトルク増加率（基準）
const kbEff = (b, ic) => (KB + (ic ? 0.06 : 0)) * (1 - (ic ? 0.05 : 0.13) * Math.max(0, b - 0.9));

/** 過給機の構成を決める。 */
function resolveTurbo(car, tune, setup) {
  const e = car.engine, s = tune.turbo || 0, ecu = tune.ecu || 0, ex = tune.exhaust || 0;
  let base, hwMax, baseSet, spoolMul = 1, lagMul = 1, topGain = 0, comp = 1;
  if (e.aspiration === 'T') {
    base = e.turbo;
    hwMax = base.boost + [0.25, 0.5, 1.0, 1.6][s];
    baseSet = base.boost + [0, 0.15, 0.35, 0.6][s];
    spoolMul = [1, 1.08, 1.28, 1.5][s];
    lagMul = [1, 1.15, 1.5, 1.9][s];
    topGain = [0, 0.04, 0.08, 0.12][s];
  } else {
    if (!s) return null;
    const k = clamp(Math.sqrt(2000 / e.disp), 0.72, 1.3) * Math.sqrt(e.limit / 7500);
    base = {
      boost: [0.45, 0.75, 1.1][s - 1],
      spoolStart: [2600, 3200, 3900][s - 1] * k,
      spoolFull: [3900, 4700, 5600][s - 1] * k,
      lag: [0.45, 0.65, 0.9][s - 1],
    };
    hwMax = [0.5, 0.85, 1.25][s - 1];
    baseSet = base.boost;
    comp = [0.95, 0.90, 0.86][s - 1];
    topGain = [0, 0.03, 0.06][s - 1];
  }
  spoolMul *= [1, 0.97, 0.94][ex];
  lagMul *= [1, 0.93, 0.86][ex];
  const maxSet = ecu >= 1 ? hwMax : baseSet;
  const defSet = ecu >= 1 ? Math.min(hwMax, baseSet + 0.15) : baseSet;
  const boost = clamp(setup.boost ?? defSet, 0.2, maxSet);
  return {
    boost, maxSet, auto: setup.boost == null, minSet: 0.2, hwMax, stockBoost: base.boost,
    spoolStart: base.spoolStart * spoolMul, spoolFull: base.spoolFull * spoolMul,
    lag: base.lag * lagMul, topGain, comp, ic: (tune.intercooler || 0) > 0,
  };
}

/**
 * spec を組み立てる。
 * @param car   cars.js の車両定義
 * @param tune  パーツ装着ステージ（{intake:1, ...}）
 * @param setup セッティング（{final, gears, boost, revLimit, launchRpm, nosShot, tirePressure}）
 */
export function buildSpec(car, tune = {}, setup = {}) {
  tune = { ...EMPTY_TUNE, ...tune };
  const e = car.engine;
  const shape = pchip(e.curve);
  const isT = e.aspiration === 'T';

  // --- 純正の静的カーブで絶対値を較正
  const flow0 = rpm => (isT ? smoothstep(e.turbo.spoolStart, e.turbo.spoolFull, rpm) : 0);
  let maxP = 0, stockPeakTq = 0;
  for (let rpm = 1000; rpm <= e.limit; rpm += GRID_STEP) {
    const b = isT ? e.turbo.boost * flow0(rpm) : 0;
    const t = shape(rpm) * (1 + b * kbEff(b, false));
    maxP = Math.max(maxP, t * rpm * RPM2RAD);
    stockPeakTq = Math.max(stockPeakTq, t);
  }
  const K = e.powerPs * PS_W / maxP;
  stockPeakTq *= K;

  // --- パーツによる NA 換算トルクの変化
  const turbo = resolveTurbo(car, tune, setup);
  const camStretch = [1, 1.045, 1.10][tune.cam];
  const pkRpm = e.curve.reduce((a, p) => (p[1] > a[1] ? p : a))[0];
  const ecuGain = isT || turbo ? [1, 1.05, 1.08][tune.ecu] : [1, 1.04, 1.07][tune.ecu];
  const exK = turbo ? 1.3 : 1;
  const tqNA = new Float64Array(GRID_N);
  for (let i = 0; i < GRID_N; i++) {
    const rpm = i * GRID_STEP;
    const hi = smoothstep(0.55, 1.15, rpm / (pkRpm * camStretch));
    let m = ecuGain;
    m *= 1 + [0, 0.005, 0.01][tune.intake] + [0, 0.02, 0.045][tune.intake] * hi;
    m *= 1 + ([0, 0.01, 0.015][tune.exhaust] + [0, 0.03, 0.06][tune.exhaust] * hi) * exK;
    m *= 1 + [0, 0.03, 0.06][tune.cam] * hi;
    if (turbo) m *= turbo.comp * (1 + turbo.topGain * hi);
    tqNA[i] = K * shape(rpm / camStretch) * m;
  }

  // --- 回転数まわり
  const hwLimit = e.limit + [0, 300, 700][tune.internals] + [0, 150, 350][tune.cam];
  const revLimit = tune.ecu >= 1 ? clamp(setup.revLimit ?? hwLimit, e.limit - 1500, hwLimit) : e.limit;
  const launchRpm = tune.ecu >= 2 && setup.launchRpm ? clamp(setup.launchRpm, 1800, revLimit - 400) : 0;

  // --- 駆動系
  const gearsAdj = tune.gearbox >= 2 && Array.isArray(setup.gears) && setup.gears.length === car.gears.length;
  const gears = car.gears.map((g, i) => (gearsAdj ? clamp(setup.gears[i], g * 0.72, g * 1.3) : g));
  const final = tune.final ? clamp(setup.final ?? car.final, car.final * 0.7, car.final * 1.4) : car.final;
  const nDriven = car.layout === '4WD' ? 4 : 2;
  const rr = (car.tireR / 0.3) ** 2;
  const wheelInertia = (nDriven * 1.1 * rr + 0.35) * [1, 0.85][tune.driveline];
  const rollInertia = (4 - nDriven) * 1.1 * rr;

  // --- 車体
  const mass = car.mass * [1, 0.96, 0.92, 0.87][tune.weight] + 68
    + (tune.nos ? 12 : 0) + (!isT && tune.turbo ? 18 : 0);
  const rwd = car.layout !== 'FF' && car.layout !== '4WD';
  const su = tune.suspension;
  const transferFactor = rwd ? [1, 1.03, 1.14][su] : car.layout === 'FF' ? [1, 0.97, 0.82][su] : 1;
  const tp = clamp(setup.tirePressure ?? 2.2, 1.2, 2.8);
  const tt = tune.tires;
  const mu = TIRE_MU[tt] * car.tireMu * [1, 1.01, 1.035][su]
    * (1 + 0.035 * (tt >= 3 ? 1.8 : 1) * (2.2 - tp) / 0.8);
  const crr = 0.013 * Math.max(0.8, 1 + 0.45 * (2.2 - tp));

  const nosStage = tune.nos ? clamp(setup.nosShot ?? tune.nos, 0, tune.nos) : 0;
  const nos = nosStage ? { powerW: [50, 100, 160][nosStage - 1] * PS_W, duration: 8, stage: nosStage } : null;

  const spec = {
    car, tune, setup, id: car.id, name: `${car.maker} ${car.name}`,
    layout: car.layout, nDriven, rwd,
    mass, effMass: mass + rollInertia / (car.tireR ** 2),
    frontStatic: car.frontStatic, wheelbase: car.wheelbase,
    cgH: car.cgH - [0, 0.025, 0.035][su], transferFactor,
    cdA: car.cdA * [1, 0.95][tune.aero], crr,
    tireR: car.tireR, mu, tireStage: tt, tireCold: TIRE_COLD[tt], tirePressure: tp,
    tireHeatCap: nDriven * 2300,
    diffFactor: Math.max(car.diff, [0, 0.965, 1.0][tune.lsd]),
    idle: e.idle + [0, 100, 250][tune.cam], revLimit, hwLimit, redline: revLimit - 250,
    overRev: hwLimit + 900, launchRpm, hasLaunchControl: tune.ecu >= 2,
    engineInertia: e.inertia * [1, 0.72][tune.flywheel] * [1, 1, 0.94][tune.internals] * [1, 0.97, 0.93, 0.90][tune.clutch],
    wheelInertia,
    tqNA, turbo, nos,
    fricBase: K,
    clutchCap: stockPeakTq * [1.3, 2.0, 3.0, 4.4][tune.clutch],
    clutchExp: [1.6, 1.0, 0.7, 0.5][tune.clutch],
    shiftTime: [0.22, 0.15, 0.08, 0.045][tune.gearbox],
    gearboxType: ['synchro', 'synchro', 'dog', 'seq'][tune.gearbox],
    gears, final, eff: Math.min(0.95, car.eff + [0, 0.02][tune.driveline]),
    safeTq: stockPeakTq * (e.strength || 1) * [1.22, 1.6, 2.3][tune.internals] * (turbo && turbo.ic ? 1.05 : 1),
    stockPeakTq, stockPs: e.powerPs,
  };

  // --- 静的（定常）トルク／出力カーブ：ダイノ表示とシフトポイント計算に使う
  const st = { rpm: [], tq: [], ps: [], boost: [] };
  let peakPs = 0, peakPsRpm = 0, peakTq = 0, peakTqRpm = 0;
  for (let rpm = 1000; rpm <= revLimit + 1; rpm += GRID_STEP) {
    const t = staticTorque(spec, rpm);
    const ps = t * rpm * RPM2RAD / PS_W;
    st.rpm.push(rpm); st.tq.push(t); st.ps.push(ps);
    st.boost.push(turbo ? turbo.boost * smoothstep(turbo.spoolStart, turbo.spoolFull, rpm) : 0);
    if (ps > peakPs) { peakPs = ps; peakPsRpm = rpm; }
    if (t > peakTq) { peakTq = t; peakTqRpm = rpm; }
  }
  // ブースト未設定のときは、エンジンの許容トルクに収まる所まで自動で下げておく（安全側の既定値）
  if (turbo && turbo.auto && peakTq > spec.safeTq * 0.985 && turbo.boost > 0.3 && !setup._noAuto) {
    let b = turbo.boost;
    while (b > 0.3) {
      b = Math.round((b - 0.05) * 100) / 100;
      const trial = buildSpec(car, tune, { ...setup, boost: b, _noAuto: true });
      if (trial.peakTq <= trial.safeTq * 0.985 || b <= 0.3) { trial.setup = setup; trial.turbo.auto = true; return trial; }
    }
  }
  Object.assign(spec, { curve: st, peakPs, peakPsRpm, peakTq, peakTqRpm });
  spec.nosPs = nos ? nos.powerW / PS_W : 0;
  spec.stressRatio = Math.max(peakTq, nos ? peakTq + nos.powerW / (Math.max(3000, peakTqRpm) * RPM2RAD) : 0) / spec.safeTq;
  spec.clutchRatio = spec.clutchCap / (peakTq + (nos ? nos.powerW / (peakTqRpm * RPM2RAD) : 0));
  spec.shiftRpm = computeShiftPoints(spec);
  spec.powerToWeight = mass / peakPs;
  return spec;
}

/** グリッドから NA 換算全開トルクを引く。 */
export function naTorque(spec, rpm) {
  const f = clamp(rpm / GRID_STEP, 0, GRID_N - 1.001), i = f | 0;
  return spec.tqNA[i] + (spec.tqNA[i + 1] - spec.tqNA[i]) * (f - i);
}

export function boostGain(spec, b) {
  return 1 + b * kbEff(b, spec.turbo.ic);
}

/** 定常・全開時のトルク（ブーストが設定値まで掛かりきった状態）。 */
export function staticTorque(spec, rpm) {
  let t = naTorque(spec, rpm);
  if (spec.turbo) {
    const b = spec.turbo.boost * smoothstep(spec.turbo.spoolStart, spec.turbo.spoolFull, rpm);
    t *= boostGain(spec, b);
  }
  return t;
}

/** 各ギアの最適シフトアップ回転数（次のギアの駆動力が上回る点）。 */
export function computeShiftPoints(spec) {
  const out = [];
  const cap = spec.revLimit - 120;
  for (let g = 0; g < spec.gears.length - 1; g++) {
    const r0 = spec.gears[g], r1 = spec.gears[g + 1];
    let pt = cap;
    for (let rpm = Math.max(2500, spec.peakTqRpm || 2500); rpm <= cap; rpm += 25) {
      if (staticTorque(spec, rpm * r1 / r0) * r1 >= staticTorque(spec, rpm) * r0) { pt = rpm; break; }
    }
    out.push(Math.min(cap, pt));
  }
  return out;
}

/** あるギア・回転数での速度 [km/h] */
export function speedAt(spec, gearIdx, rpm) {
  return rpm * RPM2RAD / (spec.gears[gearIdx] * spec.final) * spec.tireR * 3.6;
}

/** セッティングの調整可能範囲（UI 用）。 */
export function setupRanges(car, tune) {
  tune = { ...EMPTY_TUNE, ...tune };
  const spec = buildSpec(car, tune, {});
  const r = {};
  if (tune.final) r.final = { min: car.final * 0.7, max: car.final * 1.4, def: car.final, step: 0.01 };
  if (tune.gearbox >= 2) r.gears = car.gears.map(g => ({ min: g * 0.72, max: g * 1.3, def: g, step: 0.01 }));
  if (spec.turbo && tune.ecu >= 1) r.boost = { min: 0.3, max: spec.turbo.maxSet, def: spec.turbo.boost, step: 0.05 };
  if (tune.ecu >= 1) r.revLimit = { min: car.engine.limit - 1500, max: spec.hwLimit, def: spec.hwLimit, step: 50 };
  if (tune.ecu >= 2) r.launchRpm = { min: 0, max: spec.revLimit - 400, def: 0, step: 100 };
  if (tune.nos) r.nosShot = { min: 0, max: tune.nos, def: tune.nos, step: 1 };
  r.tirePressure = { min: 1.2, max: 2.8, def: 2.2, step: 0.05 };
  return r;
}
