// NIGHT SHIFT 400 — セーブデータと経済（お金・所有車・パーツ）
//
// 画面にも物理にも依存しない。ブラウザでは localStorage に保存する。

import { CARS, CAR_BY_ID } from '../data/cars.js';
import { PART_CATS, PART_BY_ID, EMPTY_TUNE, partPrice, stagesFor } from '../data/parts.js';
import { CHAPTERS, START_MONEY } from '../data/story.js';
import { buildSpec } from '../sim/spec.js';

const KEY = 'night-shift-400.save.v1';
export const PAINT_PRICE = 30000;
export const CAR_RESALE = 0.65, PART_RESALE = 0.5, REMATCH_RATE = 0.4;

export function newState() {
  return {
    v: 1, money: START_MONEY, cars: [], current: null, nextUid: 1,
    cleared: 0,                       // 倒した人数（0〜12）。次の相手は CHAPTERS[cleared]
    seen: { prologue: false, ending: false },
    notes: 0,                         // 読めるシフトノートのページ数
    settings: { assist: 'easy', tcs: 'on', quality: 'high', carModel: 'meshy', modelRev: 2, volume: 0.8, cam: 'chase', touch: 'auto' },      // modelRev: 車体モデルの初期設定を変えた回数（下の loadState 参照）
    stats: { races: 0, wins: 0, perfects: 0, best: {}, bestOverall: null, earned: 0 },
  };
}

/** localStorage は、埋め込み先によっては触っただけで例外になる。そのときは保存なしで動かす。 */
function defaultStorage() { try { return globalThis.localStorage || null; } catch { return null; } }

export function loadState(storage = defaultStorage()) {
  try {
    const raw = storage && storage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (!s || s.v !== 1 || !Array.isArray(s.cars)) return null;
    const base = newState();
    // 車体モデルの初期設定を「高精細」から「AI生成」に変えた。それより前のセーブは、選び直していなくても 'sculpt' と書いてあるので、
    // 一度だけ新しい初期設定へ移す（「標準」を選んでいた場合はそのまま。移したあとはオプションで選んだものが残る）
    const oldModel = !(s.settings && s.settings.modelRev >= 2);
    s.settings = { ...base.settings, ...(s.settings || {}) };
    if (oldModel) { if (s.settings.carModel === 'sculpt') s.settings.carModel = 'meshy'; s.settings.modelRev = 2; }
    s.stats = { ...base.stats, ...(s.stats || {}) };
    s.seen = { ...base.seen, ...(s.seen || {}) };
    s.cars = s.cars.filter(c => CAR_BY_ID[c.id]);
    for (const c of s.cars) { c.tune = { ...EMPTY_TUNE, ...c.tune }; c.owned = { ...EMPTY_TUNE, ...c.owned }; c.setup = c.setup || {}; }
    if (!s.cars.find(c => c.uid === s.current)) s.current = s.cars[0] ? s.cars[0].uid : null;
    return s;
  } catch { return null; }
}

export function saveState(s, storage = defaultStorage()) {
  try { storage && storage.setItem(KEY, JSON.stringify(s)); return true; } catch { return false; }
}

export function clearSave(storage = defaultStorage()) { try { storage && storage.removeItem(KEY); } catch { /* 保存できない環境では何もしない */ } }

// ---------------------------------------------------------------- 車

export const currentCar = s => s.cars.find(c => c.uid === s.current) || null;
export const carData = owned => CAR_BY_ID[owned.id];
export const specOf = owned => buildSpec(CAR_BY_ID[owned.id], owned.tune, owned.setup);

function plateFor(uid) { return `${(uid * 7) % 9 + 1}-${String((uid * 37 + 13) % 100).padStart(2, '0')}`; }

export function buyCar(s, id, color) {
  const car = CAR_BY_ID[id];
  if (!car) return { ok: false, why: '車が見つかりません' };
  if (s.money < car.price) return { ok: false, why: 'お金が足りません' };
  s.money -= car.price;
  const o = { uid: s.nextUid++, id, color: color || car.colors[0], tune: { ...EMPTY_TUNE }, owned: { ...EMPTY_TUNE }, setup: {}, runs: 0, best: null };
  o.plate = plateFor(o.uid);
  s.cars.push(o); s.current = o.uid;
  return { ok: true, car: o };
}

/** 売却額（車両本体の65％＋付けたパーツの50％）。 */
export function carResale(owned) {
  const car = CAR_BY_ID[owned.id];
  let parts = 0;
  for (const c of PART_CATS) for (let st = 1; st <= (owned.owned[c.id] || 0); st++) parts += partPrice(c, car, st);
  return Math.round((car.price * CAR_RESALE + parts * PART_RESALE) / 1000) * 1000;
}

export function sellCar(s, uid) {
  if (s.cars.length <= 1) return { ok: false, why: '最後の1台は売れません' };
  const i = s.cars.findIndex(c => c.uid === uid);
  if (i < 0) return { ok: false, why: '車が見つかりません' };
  const v = carResale(s.cars[i]);
  s.money += v; s.cars.splice(i, 1);
  if (s.current === uid) s.current = s.cars[0].uid;
  return { ok: true, value: v };
}

// ---------------------------------------------------------------- パーツ

/** あるカテゴリを stage まで上げるのに必要な金額（すでに持っている段は払わない）。 */
export function upgradeCost(owned, catId, stage) {
  const car = CAR_BY_ID[owned.id];
  let cost = 0;
  for (let st = (owned.owned[catId] || 0) + 1; st <= stage; st++) cost += partPrice(catId, car, st);
  return cost;
}

export function availableStages(owned, catId) {
  return stagesFor(PART_BY_ID[catId], CAR_BY_ID[owned.id], owned.tune);
}

/** パーツを買って付ける。持っている段へ戻す（付け替える）のは無料。 */
export function installPart(s, owned, catId, stage) {
  const cat = PART_BY_ID[catId];
  if (!cat) return { ok: false, why: 'パーツが見つかりません' };
  const max = availableStages(owned, catId).length;
  if (stage < 0 || stage > max) return { ok: false, why: 'この車には付けられません' };
  const cost = upgradeCost(owned, catId, stage);
  if (cost > s.money) return { ok: false, why: 'お金が足りません' };
  s.money -= cost;
  owned.owned[catId] = Math.max(owned.owned[catId] || 0, stage);
  owned.tune[catId] = stage;
  sanitizeSetup(owned);
  return { ok: true, cost };
}

/** パーツを外したあと、使えなくなったセッティング項目を消す。 */
export function sanitizeSetup(owned) {
  const t = owned.tune, su = owned.setup;
  if (!t.final) delete su.final;
  if (t.gearbox < 2) delete su.gears;
  if (t.ecu < 1) { delete su.boost; delete su.revLimit; }
  if (t.ecu < 2) delete su.launchRpm;
  if (!t.nos) delete su.nosShot;
  const car = CAR_BY_ID[owned.id];
  if (car.engine.aspiration !== 'T' && !t.turbo) delete su.boost;
  if (su.boost != null) { const sp = buildSpec(car, t, { ...su, boost: 9 }); if (sp.turbo) su.boost = Math.min(su.boost, sp.turbo.maxSet); else delete su.boost; }
  if (su.revLimit != null) { const sp = buildSpec(car, t, {}); su.revLimit = Math.min(su.revLimit, sp.hwLimit); }
}

export function repaint(s, owned, color) {
  if (owned.color === color) return { ok: true, cost: 0 };
  if (s.money < PAINT_PRICE) return { ok: false, why: 'お金が足りません' };
  s.money -= PAINT_PRICE; owned.color = color;
  return { ok: true, cost: PAINT_PRICE };
}

// ---------------------------------------------------------------- 番付

export const nextChapter = s => CHAPTERS[s.cleared] || null;
export const playerRank = s => 13 - s.cleared;       // 13 = 番付外

/**
 * レース結果を記録して、賞金を返す。
 * kind: 'story'（番付戦） / 'rematch'（倒した相手との再戦） / 'test'（テスト走行）
 */
export function recordRace(s, owned, chapterIndex, kind, result) {
  const won = result.winner === 'player';
  const p = result.player;
  s.stats.races++; owned.runs = (owned.runs || 0) + 1;
  if (p.et > 0 && !p.foul) {
    if (!owned.best || p.et < owned.best) owned.best = p.et;
    const b = s.stats.best[owned.id];
    if (!b || p.et < b) s.stats.best[owned.id] = p.et;
    if (!s.stats.bestOverall || p.et < s.stats.bestOverall) s.stats.bestOverall = p.et;
  }
  s.stats.perfects += result.perfects || 0;
  let prize = 0, rankUp = false, unlockedNote = false;
  if (kind !== 'test' && won) {
    s.stats.wins++;
    const ch = CHAPTERS[chapterIndex];
    if (kind === 'story' && chapterIndex === s.cleared) {
      prize = ch.prize; s.cleared++; rankUp = true;
      if (s.notes < s.cleared) { s.notes = s.cleared; unlockedNote = true; }
    } else prize = Math.round(ch.prize * REMATCH_RATE / 1000) * 1000;
    s.money += prize; s.stats.earned += prize;
  }
  return { won, prize, rankUp, unlockedNote };
}

export { CARS, CHAPTERS };
