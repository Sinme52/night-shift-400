// NIGHT SHIFT 400 — 起動とメインループ
//
// 3つの層をつなぐだけの場所:
//   sim/   … 物理（エンジン・クラッチ・タイヤ・レース進行）
//   gfx/   … 3D の絵（埠頭・ガレージ・車）
//   ui/    … 2D の計器と画面
// 状態（お金・所有車・番付）は game/state.js が持ち、localStorage に保存する。

import { Stage } from './gfx/stage.js';
import { RaceView } from './gfx/raceView.js';
import { GarageView } from './gfx/garageView.js';
import { setSculptEnabled, sculptEnabled } from './gfx/sculpt.js';
import { loadBody, bestBody, setMeshyEnabled, meshyEnabled } from './gfx/meshy.js';
import { Race } from './sim/race.js';
import { AIDriver, planLaunch, simulateRun } from './sim/driver.js';
import { buildSpec } from './sim/spec.js';
import { CAR_BY_ID } from './data/cars.js';
import { CHAPTERS, CHARACTERS, PROLOGUE } from './data/story.js';
import * as S from './game/state.js';
import { Input } from './game/input.js';
import { GameAudio } from './audio/audio.js';
import { Hud } from './ui/hud.js';
import { UI } from './ui/ui.js';

const params = new URLSearchParams(location.search);
const wait = ms => new Promise(r => setTimeout(r, ms));

class App {
  constructor() {
    this.canvas = document.getElementById('gl');
    this.fadeEl = document.getElementById('fade');
    this.touchEl = document.getElementById('touch');
    const saved = S.loadState();
    this.hasSave = !!(saved && (saved.cars.length || saved.seen.prologue));
    this.state = saved || S.newState();
    this.audio = new GameAudio(); this.audio.volume = this.state.settings.volume;
    this.input = new Input();
    this.quality = this.state.settings.quality === 'auto' ? 'high' : this.state.settings.quality;
    this.stage = new Stage(this.canvas, params.get('q') || this.quality);
    setSculptEnabled(this.state.settings.carModel !== 'proc');
    setMeshyEnabled(this.state.settings.carModel === 'meshy');
    this.hud = new Hud(document.getElementById('hud'));
    this.ui = new UI(document.getElementById('ui'), this);
    this.wharf = new RaceView(this.stage, this.titleCars());
    this.garage = null;
    this.mode = 'wharf';            // 'wharf'（埠頭を眺める）| 'garage' | 'race'
    this.race = null; this.paused = false; this.slow = 0; this.estCache = new Map();
    this.auto = params.get('auto') === '1';
    this.preloadSculpts();

    addEventListener('resize', () => { this.stage.resize(); this.hud.resize(); });
    const unlock = () => { this.audio.unlock(); this.audio.setVolume(this.state.settings.volume); };
    addEventListener('pointerdown', unlock); addEventListener('keydown', unlock);
    // ガレージでは、ドラッグで車のまわりを回れる
    let drag = null;
    this.canvas.addEventListener('pointerdown', e => { if (this.mode === 'garage') { drag = { x: e.clientX, y: e.clientY }; this.canvas.setPointerCapture(e.pointerId); } });
    this.canvas.addEventListener('pointermove', e => { if (drag && this.garage) { this.garage.orbit(e.clientX - drag.x, e.clientY - drag.y); drag = { x: e.clientX, y: e.clientY }; } });
    this.canvas.addEventListener('pointerup', () => { drag = null; });
    this.canvas.addEventListener('pointercancel', () => { drag = null; });

    this.last = performance.now();
    this.ui.title();
    this.audio.setMusic(true);
    requestAnimationFrame(t => this.frame(t));
  }

  // ---------------------------------------------------------------- 共通

  save() { S.saveState(this.state); }
  /** セーブデータを消して最初から（ページの再読み込みができない環境でも動くよう、その場で状態を作り直す）。 */
  wipe() {
    const keep = this.state.settings;
    S.clearSave();
    this.state = S.newState(); this.state.settings = keep; this.hasSave = false; this.estCache.clear();
    this.save(); this.toTitle();
  }

  /**
   * Blender で作り込んだ車体データを裏で1台ずつ読み込む。読み終えた車がいま表示中なら作り直す。
   * 読み込み前・読み込めなかった車は、自動生成の車体のまま表示される。
   */
  async preloadSculpts() {
    if (!sculptEnabled() || this.sculptLoading) return;
    this.sculptLoading = true;
    const first = [...this.state.cars.map(c => c.id), ...Object.values(this.titleCars()).filter(d => d && d.id).map(d => d.id)];
    const ids = [...new Set(first)];        // ほかの車は、表示するとき・対戦するときに読む
    for (const id of ids) {
      if (!sculptEnabled()) break;
      if (await loadBody(id)) this.onSculptLoaded(id);
    }
    this.sculptLoading = false;
  }
  onSculptLoaded(id) {
    if (!sculptEnabled()) return;
    if (this.mode === 'garage' && this.garage && this.garage.car && this.garage.car.id === id && this.garage.car.bodyKind !== bestBody(id)) { this.garage.refresh(); this.garage.view.envDirty = true; }
    // 埠頭：レースが始まる前（タイトル・対戦前の画面）なら並んでいる車を作り直す
    if (this.mode === 'wharf' && !this.race && this.wharf.cars.some(c => c.car.id === id && c.car.bodyKind !== bestBody(id))) this.refreshWharf();
  }
  refreshWharf() { if (this.wharf.lastReset) { this.wharf.reset(this.wharf.lastReset); this.wharf.setCamMode(this.state.settings.cam); } }

  applySettings() {
    const st = this.state.settings;
    const sculpt = st.carModel !== 'proc', meshy = st.carModel === 'meshy';
    if (sculpt !== sculptEnabled() || meshy !== meshyEnabled()) {
      setSculptEnabled(sculpt); setMeshyEnabled(meshy);
      this.sculptLoading = false;
      if (sculpt) this.preloadSculpts();
      if (this.garage) this.garage.refresh();
      if (this.mode === 'wharf' && !this.race) this.refreshWharf();
    }
    const q = st.quality === 'auto' ? this.quality : st.quality;
    if (q !== this.stage.qualityName) { this.quality = q; this.stage.setQuality(q); }
    this.audio.setVolume(st.volume);
    this.wharf.setCamMode(st.cam);
    if (this.race && !this.auto) { const d = this.race.player.driver; d.assist = st.assist; d.tcs = st.tcs !== 'off'; }
  }

  async fade(fn) {
    this.fadeEl.classList.add('on'); await wait(360);
    try { await fn(); } finally { await wait(60); this.fadeEl.classList.remove('on'); }
  }

  carDef(owned) { return { id: owned.id, color: owned.color, tune: owned.tune, plate: owned.plate }; }

  titleCars() {
    const cur = S.currentCar(this.state), next = S.nextChapter(this.state) || CHAPTERS[CHAPTERS.length - 1];
    return {
      player: cur ? this.carDef(cur) : { id: 'shirasagi', color: '#c8131b', tune: {}, plate: '4-00' },
      rival: { id: next.carId, color: next.color, tune: next.tune, plate: next.plate }, cond: 'dry',
    };
  }

  /** 理想の操作をしたときのタイム（計算に少し時間がかかるので、結果は覚えておく）。 */
  estimate(owned, cb) {
    const key = owned.id + JSON.stringify(owned.tune) + JSON.stringify(owned.setup);
    if (this.estCache.has(key)) { cb(this.estCache.get(key)); return; }
    setTimeout(() => {
      const spec = buildSpec(CAR_BY_ID[owned.id], owned.tune, owned.setup);
      const plan = planLaunch(spec, 'dry'), r = simulateRun(spec, { cond: 'dry' });
      r.plan = plan; this.estCache.set(key, r); cb(r);
    }, 30);
  }

  // ---------------------------------------------------------------- タイトル・ガレージ

  toTitle() {
    this.fade(() => {
      this.hasSave = this.state.cars.length > 0;
      this.mode = 'wharf'; this.race = null; this.hud.hide();
      this.wharf.reset(this.titleCars());
      this.ui.title(); this.audio.setMusic(true);
    });
  }

  newGame() {
    this.state = S.newState(); this.state.settings = { ...this.state.settings, ...(S.loadState()?.settings || {}) };
    S.clearSave(); this.save();
    this.fade(() => {
      this.enterGarage(null);
      this.ui.dialogue(PROLOGUE, { chapter: '序章　シフトノート', onDone: () => { this.state.seen.prologue = true; this.save(); this.ui.dealer(null, true); } });
    });
  }

  continueGame() {
    this.fade(() => {
      if (!this.state.cars.length) { this.enterGarage(null); this.ui.dealer(null, true); } else this.ui.hub();
    });
  }

  enterGarage(owned) {
    if (!this.garage) this.garage = new GarageView(this.stage);
    if (this.mode !== 'garage') { this.mode = 'garage'; this.garage.view.envDirty = true; this.hud.hide(); this.audio.setMusic(true); }
    if (owned) this.showGarageCar(owned);
  }

  showGarageCar(owned) { this.showCarDef(this.carDef(owned)); }

  /** ガレージに車を置く（ディーラーの試し見も含む）。作り込み版のデータがまだなら読み込み、届いたら差し替える。 */
  showCarDef(def) {
    this.garage.setCar(def); this.garage.view.envDirty = true;
    if (sculptEnabled() && this.garage.car && this.garage.car.bodyKind !== 'meshy') { const id = def.id; loadBody(id).then(a => { if (a) this.onSculptLoaded(id); }); }
  }

  // ---------------------------------------------------------------- レース

  /** kind: 'story' | 'rematch' | 'test' */
  startRace(kind, idx, skipIntro = false) {
    const owned = S.currentCar(this.state), st = this.state.settings;
    const pCar = CAR_BY_ID[owned.id], pSpec = S.specOf(owned);
    let rDef, rSpec, cond, skill, title, rivalName, rivalRole, rivalSub, ch = null;
    if (kind === 'test') {
      rDef = { id: owned.id, color: '#7d848c', tune: owned.tune, plate: 'CPU' }; rSpec = pSpec; cond = 'dry'; skill = 1;
      title = 'テスト走行'; rivalName = 'コンピューター'; rivalRole = 'IDEAL'; rivalSub = '同じ仕様の車を、理想の操作で走らせる';
    } else {
      ch = CHAPTERS[idx];
      const c = CHARACTERS[ch.who];
      rDef = { id: ch.carId, color: ch.color, tune: ch.tune, plate: ch.plate };
      rSpec = buildSpec(CAR_BY_ID[ch.carId], ch.tune, {}); cond = ch.cond; skill = ch.skill;
      title = kind === 'story' ? ch.title : `再戦　${ch.rank}位`; rivalName = c.name; rivalRole = `RANK ${ch.rank}`; rivalSub = c.role;
    }
    this.ctx = { kind, idx, ch, owned, pCar, pSpec, rDef, rSpec, cond, skill, rivalName };
    for (const id of [owned.id, rDef.id]) loadBody(id).then(a => { if (a) this.onSculptLoaded(id); });      // 対戦する2台を先に読む
    const showVs = () => this.ui.vs({ title, cond, assist: st.assist, pSpec, rSpec, rivalName, rivalRole, rivalSub }, go => (go ? this.beginRace() : this.fade(() => this.ui.hub())));
    this.fade(() => {
      this.mode = 'wharf'; this.race = null; this.hud.hide(); this.audio.setMusic(false);
      this.wharf.reset({ player: this.carDef(owned), rival: rDef, cond });
      this.wharf.setCamMode(st.cam);
      if (kind === 'story' && !skipIntro) this.ui.dialogue(ch.intro, { chapter: ch.title, onDone: showVs });
      else showVs();
    });
  }

  beginRace() {
    const c = this.ctx, st = this.state.settings;
    const race = this.race = new Race({ playerSpec: c.pSpec, rivalSpec: c.rSpec, cond: c.cond, assist: st.assist, tcs: st.tcs !== 'off', rival: { skill: c.skill, seed: (Math.random() * 1e6) | 0 } });
    if (this.auto) race.player.driver = new AIDriver(c.pSpec, { skill: 1, seed: 3, launchRpm: race.player.plan.launchRpm, releaseTime: race.player.plan.releaseTime });
    this.mode = 'race'; this.paused = false; this.resultTimer = -1; this.resultShown = false;
    this.wharf.smoke.clear(); this.wharf.fire.clear(); this.wharf.world.setSignal(0, false);
    this.hud.begin(race);
    this.input.reset(); this.input.enabled = true;
    this.input.halfPoint = race.player.driver.bite ?? 0.5;
    this.audio.unlock(); this.audio.startRace(c.pCar, c.owned.tune, CAR_BY_ID[c.rDef.id], c.rDef.tune, c.cond);
    this.ui.raceOverlay(() => this.pause());
    const touch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    if (touch) { this.input.buildTouch(this.touchEl, st.assist === 'real'); this.touchEl.classList.add('on'); }
  }

  pause() {
    if (this.mode !== 'race' || this.resultShown || this.paused) return;
    this.paused = true; this.input.enabled = false;
    if (this.audio.ctx) this.audio.ctx.suspend();
    this.ui.pause(act => {
      if (this.audio.ctx) this.audio.ctx.resume();
      if (act === 'resume') { this.paused = false; this.input.reset(); this.input.enabled = true; this.ui.raceOverlay(() => this.pause()); }
      else if (act === 'restart') { this.endRaceAudio(); this.fade(() => { this.wharf.reset({ player: this.carDef(this.ctx.owned), rival: this.ctx.rDef, cond: this.ctx.cond }); this.beginRace(); }); }
      else { this.endRaceAudio(); this.fade(() => this.ui.hub()); }
    });
  }

  endRaceAudio() { this.audio.endRace(); this.input.enabled = false; this.touchEl.classList.remove('on'); this.paused = false; }

  showResult() {
    const c = this.ctx, race = this.race, res = race.result;
    this.resultShown = true; this.input.enabled = false; this.touchEl.classList.remove('on');
    const prevBest = c.owned.best;
    const outcome = S.recordRace(this.state, c.owned, c.idx, c.kind, res);
    this.save();
    const newBest = res.player.et > 0 && !res.player.foul && (!prevBest || res.player.et < prevBest);
    this.audio.sfx(c.kind === 'test' ? 'good' : outcome.won ? 'win' : 'lose');
    this.ui.result({ result: res, outcome, kind: c.kind, rivalName: c.rivalName, newBest, hasStory: c.kind === 'story' }, act => {
      this.endRaceAudio();
      if (act === 'retry') { this.startRace(c.kind === 'story' && outcome.won ? 'rematch' : c.kind, c.idx, true); return; }
      if (c.kind !== 'story') { this.fade(() => this.ui.hub()); return; }
      // 物語の続き
      const after = () => {
        const hub = () => this.fade(() => this.ui.hub());
        const end = () => { if (this.state.cleared >= CHAPTERS.length && !this.state.seen.ending) { this.state.seen.ending = true; this.save(); this.ui.ending(hub); } else hub(); };
        if (outcome.unlockedNote) this.ui.noteUnlocked(c.ch, end); else end();
      };
      this.mode = 'wharf'; this.race = null; this.hud.hide();
      this.wharf.reset({ player: this.carDef(c.owned), rival: c.rDef, cond: c.cond });
      this.ui.dialogue(outcome.won ? c.ch.win : c.ch.lose, { chapter: c.ch.title, onDone: after });
    });
  }

  raceEvents() {
    const race = this.race, a = this.audio, c = this.ctx;
    for (const e of race.drainEvents()) {
      this.wharf.handleEvent(e); this.hud.handleEvent(e);
      if (e.type === 'light') a.sfx('beep');
      else if (e.type === 'green') a.sfx('go');
      else if (e.type === 'shiftGrade') a.sfx(e.grade === 'perfect' ? 'perfect' : e.grade === 'good' ? 'good' : 'click');
      else if (e.type === 'phase' && e.phase === 'finished') {
        this.resultTimer = race.result.reason === 'foul' ? 1.4 : 2.4;
        if (race.result.reason === 'foul') { a.sfx('foul'); this.hud.popup('FOUL START', '#ff4030', race.result.player.foul ? 'フライング' : '相手のフライング', true); }
      } else if (e.type === 'veh') {
        const mine = e.who === 'player', k = mine ? 1 : 0.35, t = e.ev.type;
        if (t === 'shift' && e.ev.to > e.ev.from) {
          if (mine) a.sfx('shift');
          const tune = mine ? c.owned.tune : c.rDef.tune;
          if (e.ev.from >= 1 && ((tune.exhaust || 0) >= 2 || (tune.turbo || 0) >= 2)) a.sfx('backfire', k * 0.7);
        } else if (t === 'grind' && mine) a.sfx('grind');
        else if (t === 'bov') a.sfx('bov', k * Math.min(1.5, 0.5 + e.ev.boost));
        else if (t === 'blown') a.sfx('blown');
        else if (t === 'stall' && mine) a.sfx('stall');
      }
    }
  }

  // ---------------------------------------------------------------- 毎フレーム

  frame(t) {
    requestAnimationFrame(tt => this.frame(tt));
    let dt = (t - this.last) / 1000; this.last = t;
    if (!(dt > 0) || document.hidden) return;
    // 処理落ちが続くときは画質を1段下げる（設定が「自動」のとき）
    if (this.state.settings.quality === 'auto' && dt < 0.5) {
      this.slow = dt > 1 / 28 ? this.slow + 1 : Math.max(0, this.slow - 2);
      if (this.slow > 90 && this.quality !== 'low') { this.quality = this.quality === 'high' ? 'medium' : 'low'; this.stage.setQuality(this.quality); this.slow = 0; }
    }
    dt = Math.min(dt, 0.05);
    if (this.mode === 'garage') { this.garage.render(dt); return; }
    const race = this.race;
    if (this.mode === 'race' && race) {
      if (!this.paused) {
        this.input.update(dt);
        const drv = race.player.driver;
        for (const q of this.input.drain()) {
          if (q === 'up') drv.shiftUp && drv.shiftUp(); else if (q === 'down') drv.shiftDown && drv.shiftDown();
          else if (q === 'ready') race.playerReady(); else if (q === 'cam') { this.state.settings.cam = this.wharf.nextCamMode(); }
          else if (q === 'pause') { this.pause(); }
        }
        if (drv.raw) { drv.raw.throttle = this.input.throttle; drv.raw.clutch = this.input.clutch; drv.raw.nos = this.input.nos; }
        race.update(dt);
        this.raceEvents();
        this.wharf.sync(race, dt);
        this.wharf.updateCamera(dt, race);
        const p = race.player.veh, r = race.rival.veh;
        this.audio.updateRace(p, r, r.x - p.x, 1, this.wharf.camMode === 'hood');
        if (this.resultTimer > 0) { this.resultTimer -= dt; if (this.resultTimer <= 0 && !this.resultShown) this.showResult(); }
      }
      this.wharf.render(this.paused ? 0 : dt);
      this.hud.draw(dt, race, this.input, this.state.settings.assist);
      return;
    }
    // 埠頭を眺めるだけの場面（タイトル・会話）
    this.wharf.sync(null, dt);
    this.wharf.updateCamera(dt, null);
    this.wharf.render(dt);
  }
}

try {
  const app = new App();
  window.__game = app;
  document.getElementById('loading')?.remove();
} catch (err) {
  console.error(err);
  const el = document.getElementById('loading');
  if (el) el.innerHTML = `<div style="max-width:32em;text-align:center;letter-spacing:.05em;line-height:1.9;font-family:sans-serif">起動できませんでした。<br>WebGL 2 に対応したブラウザ（Chrome / Edge / Firefox / Safari の最新版）でお試しください。<br><small style="opacity:.6">${String(err && err.message || err).replace(/</g, '&lt;')}</small></div>`;
}
