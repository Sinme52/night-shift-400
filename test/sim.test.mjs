// NIGHT SHIFT 400 — 物理・レース・セーブデータの自動テスト
//   node test/sim.test.mjs
// ブラウザを使わず、ゲーム本体と同じモジュール（js/sim, js/data, js/game）をそのまま動かして確かめる。

import test from 'node:test';
import assert from 'node:assert/strict';

import { CARS, CAR_BY_ID } from '../js/data/cars.js';
import { PART_CATS, EMPTY_TUNE, stagesFor } from '../js/data/parts.js';
import { CHAPTERS, STARTER_IDS, START_MONEY, PROLOGUE } from '../js/data/story.js';
import { buildSpec, staticTorque, RPM2RAD, PS_W } from '../js/sim/spec.js';
import { Vehicle } from '../js/sim/vehicle.js';
import { simulateRun, planLaunch, bitePoint } from '../js/sim/driver.js';
import { Race } from '../js/sim/race.js';
import * as S from '../js/game/state.js';

const stock = id => buildSpec(CAR_BY_ID[id], {}, {});

/**
 * キーボードで遊ぶ人を真似た操作（アクセルは全開か全閉、ペダルの追従は js/game/input.js と同じ速さ）。
 * o: { assist, tcs, shiftOffset（最適回転からのずれ rpm）, shiftDelay（最適回転に達してからシフトするまでの遅れ 秒）, jump（青の前にスタートする）, noClutch（リアルでクラッチを踏まずにシフト） }
 */
function keyboardRun(id, o = {}) {
  const spec = buildSpec(CAR_BY_ID[id], o.tune || {}, {});
  const assist = o.assist || 'easy', real = assist === 'real';
  const race = new Race({ playerSpec: spec, rivalSpec: spec, cond: o.cond || 'dry', assist, tcs: o.tcs !== false, rival: { skill: 1, seed: 1 } });
  const d = race.player.driver, v = race.player.veh;
  const dt = 1 / 120;
  let t = 0, th = 0, cl = 0, launched = false, tl = 0, lastShift = -9, seq = -1, due = -1;
  const grinds = [];
  for (let i = 0; i < 120 * 90 && race.phase !== 'finished'; i++) {
    t += dt;
    let wTh = 0, wCl = 0;
    if (race.phase === 'burnout') race.playerReady();
    else if (race.phase === 'countdown') {
      wTh = 1;
      if (real) { wCl = 1; if (v.selGear === 0 && race.tPhase > 0.5) d.shiftUp(); }
      if (o.jump && race.tPhase > 1.0) { if (real) wCl = 0; else if (v.selGear === 0) d.shiftUp(); }
    } else if (race.phase === 'racing') {
      wTh = 1;
      if (!launched) {
        if (real) wCl = 1;
        if (race.tRace > 0.2) { launched = true; tl = t; if (!real) d.shiftUp(); }
      } else {
        const g = v.selGear;
        const hooked = Math.abs(v.clutchSlip) < 300 && v.clutchPedal < 0.05 && v.slip < 0.4;
        if (seq < 0 && g >= 1 && g <= spec.shiftRpm.length && v.gear === g && hooked && t - tl > 0.5 && t - lastShift > 0.6
          && (v.rpm >= spec.shiftRpm[g - 1] + (o.shiftOffset || 0) - 60 || v.limCut)) {
          if (due < 0) due = t + (o.shiftDelay || 0);
          if (t >= due) {
            lastShift = t; due = -1;
            if (real && !o.noClutch) seq = 0; else d.shiftUp();
          }
        }
        if (seq >= 0) { seq += dt; wCl = seq < 0.16 ? 1 : 0; if (seq > 0.09 && seq - dt <= 0.09) d.shiftUp(); if (seq > 0.2) seq = -1; }
      }
    }
    th += Math.sign(wTh - th) * Math.min(Math.abs(wTh - th), dt * (wTh > th ? 11 : 14));
    cl += Math.sign(wCl - cl) * Math.min(Math.abs(wCl - cl), dt * (wCl > cl ? 14 : 6));
    d.raw.throttle = th; d.raw.clutch = cl;
    race.update(dt);
    for (const e of race.drainEvents()) if (e.type === 'veh' && e.who === 'player' && e.ev.type === 'grind') grinds.push(e);
  }
  return { race, result: race.result, grinds, spec };
}

// ---------------------------------------------------------------- データ

test('車は13車種で、どれも必要な諸元を持っている', () => {
  assert.equal(CARS.length, 13);
  assert.equal(new Set(CARS.map(c => c.id)).size, 13);
  for (const c of CARS) {
    assert.ok(c.maker && c.name && c.blurb, c.id);
    assert.ok(['FF', 'FR', 'MR', 'RR', '4WD'].includes(c.layout), `${c.id} layout`);
    assert.ok(c.gears.length >= 4 && c.gears.length <= 6, `${c.id} gears`);
    for (let i = 1; i < c.gears.length; i++) assert.ok(c.gears[i] < c.gears[i - 1], `${c.id} のギア比は高いギアほど小さい`);
    assert.ok(c.engine.curve.length >= 6 && c.colors.length >= 3 && c.price > 0, c.id);
  }
  for (const id of STARTER_IDS) assert.ok(CAR_BY_ID[id].price <= START_MONEY, `${id} は最初の所持金で買える`);
});

test('ストーリーは12人のライバルで、番付12位から1位まで続く', () => {
  assert.equal(CHAPTERS.length, 12);
  assert.deepEqual(CHAPTERS.map(c => c.rank), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  assert.ok(PROLOGUE.length > 5);
  for (const ch of CHAPTERS) {
    assert.ok(CAR_BY_ID[ch.carId], `${ch.title} の車`);
    assert.ok(ch.intro.length && ch.win.length && ch.lose.length && ch.note && ch.note.text, ch.title);
    assert.ok(ch.prize > 0 && ch.skill > 0 && ch.skill <= 1, ch.title);
  }
  for (let i = 1; i < CHAPTERS.length; i++) assert.ok(CHAPTERS[i].prize > CHAPTERS[i - 1].prize, '賞金は番付が上がるほど増える');
});

// ---------------------------------------------------------------- エンジン・諸元

test('エンジン曲線：最高出力はカタログ値どおりで、最適シフト回転は許容回転の内側にある', () => {
  for (const c of CARS) {
    const s = stock(c.id);
    assert.ok(Math.abs(s.peakPs - c.engine.powerPs) / c.engine.powerPs < 0.06, `${c.id}: ${s.peakPs.toFixed(0)}ps / カタログ ${c.engine.powerPs}ps`);
    assert.ok(s.peakTqRpm < s.peakPsRpm, `${c.id}: 最大トルクは最高出力より低い回転で出る`);
    assert.equal(s.shiftRpm.length, c.gears.length - 1);
    for (const r of s.shiftRpm) assert.ok(r > s.peakTqRpm && r <= s.revLimit, `${c.id}: shift ${r}`);
    const p = staticTorque(s, s.peakPsRpm) * s.peakPsRpm * RPM2RAD / PS_W;
    assert.ok(Math.abs(p - s.peakPs) < 2, `${c.id}: トルク×回転数＝出力`);
  }
});

test('ノーマル車のゼロヨンは現実的なタイムに収まる（重い・非力な車ほど遅い）', () => {
  const et = {};
  for (const c of CARS) {
    const r = simulateRun(stock(c.id));
    et[c.id] = r.et;
    assert.ok(!r.blown, `${c.id} は壊れない`);
    assert.ok(r.et > 11.5 && r.et < 18.5, `${c.id}: ET ${r.et.toFixed(2)}`);
    assert.ok(r.trap > 110 && r.trap < 210, `${c.id}: 終速 ${r.trap.toFixed(0)}km/h`);
    assert.ok(r.t60 - r.rt > 1.7 && r.t60 - r.rt < 3.2, `${c.id}: 60ft ${(r.t60 - r.rt).toFixed(2)}`);
  }
  assert.ok(et.suzume > et.kazami && et.kazami > et.mikado && et.mikado > et.stahl, 'パワーウェイトレシオの順に速い');
});

test('チューニング：パーツを付けると速くなり、やり過ぎるとエンジンに負担がかかる', () => {
  const car = CAR_BY_ID.hayate;
  const base = simulateRun(buildSpec(car, {}, {})).et;
  const light = simulateRun(buildSpec(car, { intake: 1, exhaust: 2, ecu: 1, tires: 2 }, {})).et;
  assert.ok(light < base - 0.3, `吸排気＋ECU＋タイヤ: ${base.toFixed(2)} → ${light.toFixed(2)}`);
  // 全カテゴリを最大まで
  for (const c of CARS) {
    const full = Object.fromEntries(PART_CATS.map(p => [p.id, stagesFor(p, c, { turbo: 1 }).length]));
    const sp = buildSpec(c, full, {});
    const r = simulateRun(sp);
    assert.ok(sp.peakPs > stock(c.id).peakPs * 1.25, `${c.id}: フルチューンで出力が上がる`);
    assert.ok(r.blown || r.et < simulateRun(stock(c.id)).et - 1.0, `${c.id}: フルチューンは速い（か、壊れる）`);
  }
  // 腰下が純正のままブーストだけ上げると、許容トルクを超える
  const t = CAR_BY_ID.ibuki;
  const risky = buildSpec(t, { turbo: stagesFor('turbo', t).length, ecu: 2 }, { boost: 9 });
  assert.ok(risky.stressRatio > 1 || risky.turbo.boost <= risky.turbo.maxSet, 'ブーストの上げ過ぎは警告対象になる');
});

test('雨の日は発進が遅くなる', () => {
  const s = stock('homura');
  const dry = simulateRun(s, { cond: 'dry' }), wet = simulateRun(s, { cond: 'wet' });
  assert.ok(wet.t60 - wet.rt > dry.t60 - dry.rt + 0.1);
  assert.ok(wet.et > dry.et + 0.2);
});

// ---------------------------------------------------------------- 車両モデル

test('クラッチを踏まずにギアを入れると入らない／踏めば入る', () => {
  const v = new Vehicle(stock('kazami'));
  for (let i = 0; i < 200; i++) v.step(0.001, { throttle: 0, clutch: 0 });
  assert.equal(v.shift(1), 'grind');
  for (let i = 0; i < 400; i++) v.step(0.001, { throttle: 0, clutch: 1 });
  assert.equal(v.shift(1), 'ok');
});

test('低回転でクラッチを一気に繋ぐとエンストする', () => {
  const v = new Vehicle(stock('mikado'));
  for (let i = 0; i < 300; i++) v.step(0.001, { throttle: 0, clutch: 1 });
  v.shift(1); v.shift(1);
  for (let i = 0; i < 400; i++) v.step(0.001, { throttle: 0, clutch: 1 });
  v.setGear(3);
  let stalled = false;
  for (let i = 0; i < 1500; i++) { v.step(0.001, { throttle: 0, clutch: 0 }); stalled = stalled || v.stalled; }
  assert.ok(stalled);
});

test('レブリミッターで回転は頭打ちになり、空ぶかしでは壊れない', () => {
  const s = stock('hayate'), v = new Vehicle(s);
  let max = 0;
  for (let i = 0; i < 4000; i++) { v.step(0.001, { throttle: 1, clutch: 1 }); max = Math.max(max, v.rpm); }
  assert.ok(max > s.revLimit - 50 && max < s.revLimit + 250, `max ${max.toFixed(0)} / limit ${s.revLimit}`);
  assert.ok(v.limiterHits > 0 && !v.blown);
});

test('半クラッチの位置は、最大トルクをちょうど伝えられるところ', () => {
  for (const c of CARS) {
    const s = stock(c.id), b = bitePoint(s);
    assert.ok(b > 0.05 && b < 0.9, `${c.id}: ${b.toFixed(2)}`);
    const cap = s.clutchCap * Math.pow((1 - b - 0.06) / 0.94, s.clutchExp);
    assert.ok(cap > s.peakTq * 0.95 && cap < s.peakTq * 1.1, `${c.id}: ${cap.toFixed(0)} / ${s.peakTq.toFixed(0)}`);
  }
});

// ---------------------------------------------------------------- 「冷静なシフト」が勝敗を分ける

test('最適回転でシフトするのがいちばん速い（早すぎても、リミッターに当て続けても遅い）', () => {
  for (const id of ['suzume', 'kazami', 'mikado', 'otori']) {
    const best = keyboardRun(id).result.player.et;
    const early = keyboardRun(id, { shiftOffset: -1800 }).result.player.et;
    const late = keyboardRun(id, { shiftDelay: 0.8 }).result.player.et;         // 最適回転を過ぎてから 0.8 秒遅れる（リミッターに当たる）
    if (process.env.VERBOSE) console.log(id, 'best', best.toFixed(2), 'early', early.toFixed(2), 'late', late.toFixed(2));
    assert.ok(early > best + 0.25, `${id}: 早すぎ ${early.toFixed(2)} / 最適 ${best.toFixed(2)}`);
    assert.ok(late > best + 0.1, `${id}: 引っ張りすぎ ${late.toFixed(2)} / 最適 ${best.toFixed(2)}`);
  }
});

test('高回転型NAはリミッター手前まで回すのが正解、ターボ車は最適回転がギアごとに違う', () => {
  for (const id of ['kazami', 'hayate', 'shinonome']) {
    const s = stock(id);
    assert.ok(s.shiftRpm.every(r => r >= s.revLimit - 130), `${id}: ${s.shiftRpm.map(Math.round)}`);
  }
  for (const id of ['suzume', 'ibuki', 'otori', 'stahl']) {
    const s = stock(id);
    assert.ok(Math.min(...s.shiftRpm) < s.revLimit - 300, `${id}: リミッターまで回すと遅いギアがある ${s.shiftRpm.map(Math.round)}`);
    assert.ok(Math.max(...s.shiftRpm) - Math.min(...s.shiftRpm) >= 100, `${id}: ${s.shiftRpm.map(Math.round)}`);
  }
  // チューンしてレブリミットを上げると、最適回転はさらにリミッターから離れる
  const boss = CHAPTERS.find(ch => ch.rank === 2), s = buildSpec(CAR_BY_ID[boss.carId], boss.tune, boss.setup || {});
  assert.ok(Math.min(...s.shiftRpm) < s.revLimit - 500, `${boss.carId}: ${s.shiftRpm.map(Math.round)} / limit ${s.revLimit}`);
});

test('シフトの評価：最適回転なら PERFECT、早すぎれば EARLY', () => {
  const a = keyboardRun('shirasagi').result.player.shifts;
  assert.ok(a.length >= 2 && a.every(s => s.grade === 'perfect'), a.map(s => s.grade).join(','));
  const b = keyboardRun('shirasagi', { shiftOffset: -1500 }).result.player.shifts;
  assert.ok(b.every(s => s.grade === 'early'), b.map(s => s.grade).join(','));
});

test('イージー：キーボードの全開発進でも、全車が理想タイムの近くで走り切れる', () => {
  for (const c of CARS) {
    const { result } = keyboardRun(c.id, { assist: 'easy' });
    assert.equal(result.reason, 'normal', c.id);
    const d = result.player.et - result.rival.et;
    assert.ok(d > -0.4 && d < 0.6, `${c.id}: 理想との差 ${d.toFixed(2)} 秒`);
  }
});

test('リアル：クラッチを自分で踏んでも全車が走り切れる（補助ONなら理想＋1秒以内）', () => {
  for (const c of CARS) {
    const { result, grinds } = keyboardRun(c.id, { assist: 'real' });
    assert.equal(result.reason, 'normal', c.id);
    assert.equal(grinds.length, 0, `${c.id}: ギア鳴りなし`);
    const d = result.player.et - result.rival.et;
    assert.ok(d > -0.5 && d < 1.0, `${c.id}: 理想との差 ${d.toFixed(2)} 秒`);
  }
});

test('リアル：補助なしでクラッチを一気に繋ぐと、ハイパワーFRは空転してタイムを失う', () => {
  const on = keyboardRun('mikado', { assist: 'real', tcs: true }).result.player;
  const off = keyboardRun('mikado', { assist: 'real', tcs: false }).result.player;
  assert.ok(off.et > on.et + 0.15, `ET ${on.et.toFixed(2)} → ${off.et.toFixed(2)}`);
});

test('リアル：クラッチを踏まずにシフトするとギアが鳴って入らない', () => {
  const { grinds } = keyboardRun('kazami', { assist: 'real', noClutch: true });
  assert.ok(grinds.length > 0);
});

// ---------------------------------------------------------------- レース進行

test('青より前に動くとフライングで負け', () => {
  for (const assist of ['easy', 'real']) {
    const { result } = keyboardRun('homura', { assist, jump: true });
    assert.equal(result.winner, 'rival', assist);
    assert.equal(result.reason, 'foul', assist);
  }
});

test('同じ車なら、腕のいい相手が勝つ／遅い相手には勝てる', () => {
  const spec = stock('hayate'), slow = stock('suzume');
  const a = keyboardRun('hayate').result;
  assert.equal(a.winner, 'rival', '理想的な CPU（skill 1）には反応時間のぶん届かない');
  const race = new Race({ playerSpec: spec, rivalSpec: slow, cond: 'dry', assist: 'easy', rival: { skill: 0.5, seed: 3 } });
  // プレイヤーをキーボード操作で走らせる
  const d = race.player.driver, v = race.player.veh;
  let launched = false, last = -9, t = 0;
  for (let i = 0; i < 120 * 90 && race.phase !== 'finished'; i++) {
    t += 1 / 120;
    if (race.phase === 'burnout') race.playerReady();
    d.raw.throttle = race.phase === 'countdown' || race.phase === 'racing' ? 1 : 0;
    if (race.phase === 'racing') {
      if (!launched && race.tRace > 0.25) { launched = true; d.shiftUp(); }
      const g = v.selGear;
      if (launched && g >= 1 && g <= spec.shiftRpm.length && v.gear === g && v.locked && v.slip < 0.4 && v.rpm >= spec.shiftRpm[g - 1] - 60 && t - last > 0.6) { last = t; d.shiftUp(); }
    }
    race.update(1 / 120); race.drainEvents();
  }
  assert.equal(race.result.winner, 'player');
  assert.ok(race.result.margin > 1);
});

test('番付のライバルは、上位ほど速い', () => {
  const ets = CHAPTERS.map(ch => simulateRun(buildSpec(CAR_BY_ID[ch.carId], ch.tune, ch.setup || {}), { skill: ch.skill, seed: 11, cond: 'dry' }));
  for (const [i, r] of ets.entries()) assert.ok(!r.blown && r.et > 8.5 && r.et < 19, `${CHAPTERS[i].title}: ${r.et.toFixed(2)}`);
  for (let i = 1; i < ets.length; i++) assert.ok(ets[i].et < ets[i - 1].et + 0.15, `${CHAPTERS[i].title} (${ets[i].et.toFixed(2)}) は前の相手 (${ets[i - 1].et.toFixed(2)}) より速い`);
  assert.ok(ets[0].et - ets[11].et > 6, '12位と1位の差は6秒以上');
});

test('発進プラン：探索した回転数・繋ぎ時間は、適当な発進より速い', () => {
  const s = stock('shinonome'), plan = planLaunch(s, 'dry');
  const lazy = simulateRun(s, { launchRpm: s.idle + 900, releaseTime: 1.1, dist: 100, noPlan: true });
  assert.ok(plan.time <= lazy.time + 1e-6);
});

// ---------------------------------------------------------------- セーブデータ・お金

function fakeStorage() { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; }

test('車の購入・パーツの取り付け・売却でお金が正しく動く', () => {
  const s = S.newState();
  assert.equal(s.money, START_MONEY);
  assert.equal(S.buyCar(s, 'stahl').ok, false, '高い車は買えない');
  const b = S.buyCar(s, 'kazami');
  assert.ok(b.ok);
  assert.equal(s.money, START_MONEY - CAR_BY_ID.kazami.price);
  const car = S.currentCar(s), before = s.money;
  const cost = S.upgradeCost(car, 'exhaust', 2);
  const r = S.installPart(s, car, 'exhaust', 2);
  assert.ok(r.ok && r.cost === cost && cost > 0);
  assert.equal(s.money, before - cost);
  assert.equal(car.tune.exhaust, 2);
  // 持っているパーツへの付け替えは無料
  assert.equal(S.installPart(s, car, 'exhaust', 0).cost, 0);
  assert.equal(S.installPart(s, car, 'exhaust', 2).cost, 0);
  assert.equal(s.money, before - cost);
  // NA 車にブースト関連パーツは付かない
  const needsBoost = PART_CATS.find(p => p.needsBoost);
  if (needsBoost) assert.equal(S.installPart(s, car, needsBoost.id, 1).ok, false);
  assert.equal(S.sellCar(s, car.uid).ok, false, '最後の1台は売れない');
  s.money = 5e6; S.buyCar(s, 'suzume');
  const resale = S.carResale(car), m = s.money;
  assert.ok(S.sellCar(s, car.uid).ok);
  assert.equal(s.money, m + resale);
  assert.ok(resale < CAR_BY_ID.kazami.price + cost);
});

test('番付戦に勝つと賞金・昇格・ノート解放、再戦は賞金4割、テスト走行は賞金なし', () => {
  const s = S.newState(); S.buyCar(s, 'hayate');
  const car = S.currentCar(s), m0 = s.money;
  const win = { winner: 'player', perfects: 2, player: { et: 15.1, foul: false } };
  const a = S.recordRace(s, car, 0, 'story', win);
  assert.deepEqual([a.won, a.prize, a.rankUp, a.unlockedNote], [true, CHAPTERS[0].prize, true, true]);
  assert.equal(s.money, m0 + CHAPTERS[0].prize);
  assert.equal(S.playerRank(s), 12);
  assert.equal(S.nextChapter(s), CHAPTERS[1]);
  const b = S.recordRace(s, car, 0, 'rematch', win);
  assert.equal(b.prize, Math.round(CHAPTERS[0].prize * S.REMATCH_RATE / 1000) * 1000);
  assert.equal(b.rankUp, false);
  const c = S.recordRace(s, car, 0, 'test', win);
  assert.equal(c.prize, 0);
  const d = S.recordRace(s, car, 1, 'story', { winner: 'rival', perfects: 0, player: { et: 16, foul: false } });
  assert.deepEqual([d.won, d.prize, s.cleared], [false, 0, 1]);
  assert.equal(car.best, 15.1);
  assert.equal(s.stats.races, 4);
});

test('セーブ＆ロードで状態が戻る／壊れたデータは無視する', () => {
  const st = fakeStorage();
  assert.equal(S.loadState(st), null);
  const s = S.newState(); S.buyCar(s, 'suzume'); S.installPart(s, S.currentCar(s), 'tires', 1); s.cleared = 3; s.settings.assist = 'real';
  assert.ok(S.saveState(s, st));
  const l = S.loadState(st);
  assert.equal(l.money, s.money);
  assert.equal(l.cleared, 3);
  assert.equal(l.settings.assist, 'real');
  assert.equal(l.settings.tcs, 'on');
  assert.equal(S.currentCar(l).tune.tires, 1);
  assert.deepEqual(Object.keys(S.currentCar(l).tune).sort(), Object.keys(EMPTY_TUNE).sort());
  st.setItem('night-shift-400.save.v1', '{broken');
  assert.equal(S.loadState(st), null);
  S.clearSave(st);
  assert.equal(S.loadState(st), null);
});

test('全クリアまでの賞金で、上位の車とチューニングに手が届く', () => {
  const total = CHAPTERS.reduce((a, c) => a + c.prize, 0);
  assert.ok(START_MONEY + total > Math.max(...CARS.map(c => c.price)), '最高額の車も買える');
  // 序盤：スターター車＋最初の賞金で、何かしらのパーツが買える
  const s = S.newState(); S.buyCar(s, 'hayate');
  const cheapest = Math.min(...PART_CATS.map(p => S.upgradeCost(S.currentCar(s), p.id, 1)).filter(x => x > 0));
  assert.ok(s.money + CHAPTERS[0].prize >= cheapest);
});
