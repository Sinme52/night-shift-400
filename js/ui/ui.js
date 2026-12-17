// NIGHT SHIFT 400 — 画面（タイトル・会話・ガレージ各種・リザルト）
//
// DOM で組む。3D の背景（ガレージ／埠頭）は main.js 側が描いていて、ここは上に重ねる板だけを扱う。

import { CARS, CAR_BY_ID } from '../data/cars.js';
import { PART_CATS, PART_GROUPS, stageName, catName, partPrice } from '../data/parts.js';
import { CHARACTERS, CHAPTERS, STARTER_IDS, ENDING_NOTE } from '../data/story.js';
import { buildSpec, setupRanges, speedAt, G } from '../sim/spec.js';
import * as S from '../game/state.js';
import { drawDyno, drawGearChart } from './hud.js';

const yen = n => '¥' + Math.round(n).toLocaleString('ja-JP');
const kgm = nm => (nm / 9.80665).toFixed(1);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const LAYOUT = { FR: 'FR（後輪駆動）', FF: 'FF（前輪駆動）', MR: 'MR（ミッドシップ）', RR: 'RR（リアエンジン）', '4WD': '4WD（四輪駆動）' };
const GEARBOX = { synchro: 'シンクロ式', dog: 'ドグミッション', seq: 'シーケンシャル' };
const COND = { dry: 'DRY　路面：乾き', damp: 'DAMP　路面：湿り', wet: 'WET　路面：雨' };
const PALETTE = ['#d8262c', '#f2f2ee', '#17171b', '#1d4fa8', '#f0c21b', '#c9ced3', '#0f6b4f', '#ff6a13', '#6a1fb0', '#7fd1c7', '#e84a8a', '#3a3f47'];

/** この仕様で気を付けること（壊れる・滑る・食わない）を文章で返す。 */
export function warningsFor(spec) {
  const w = [];
  if (spec.stressRatio > 1.0) w.push(`エンジンの許容トルクを ${Math.round((spec.stressRatio - 1) * 100)}% 超えています。全開を続けるとブローします。ブースト／NOSを下げるか、エンジン内部を強化してください。`);
  else if (spec.stressRatio > 0.93) w.push('エンジンの許容トルクぎりぎりです。レブリミットに当て続けたり、低回転でNOSを使うと壊れます。');
  if (spec.clutchRatio < 1.0) w.push('クラッチの容量が足りません。全開で滑ってパワーが逃げます。強化クラッチが必要です。');
  const f1 = spec.peakTq * spec.gears[0] * spec.final * spec.eff / spec.tireR;
  const drivenLoad = spec.layout === '4WD' ? 1 : spec.layout === 'FF' ? spec.frontStatic * 0.85 : (1 - spec.frontStatic) * 1.25;
  const grip = spec.mu * spec.mass * G * drivenLoad;
  if (f1 > grip * 1.7) w.push('1速の駆動力がタイヤのグリップを大きく上回っています。発進は回転を抑えて丁寧に。タイヤ・LSD・サスペンションの強化が効きます。');
  if (spec.turbo && spec.turbo.spoolFull > spec.revLimit * 0.72) w.push('タービンが大きく、ブーストが掛かりきるのは高回転だけです。シフト後に回転を落とさないギア比（ファイナル）が必要です。');
  return w;
}

export class UI {
  constructor(root, app) {
    this.root = root; this.app = app; this.handlers = {}; this.keyHandler = null;
    root.addEventListener('click', e => {
      const el = e.target.closest('[data-a]');
      if (!el || el.disabled) return;
      const fn = this.handlers[el.dataset.a];
      if (fn) { e.stopPropagation(); fn(el.dataset.v, el, e); }
    });
    root.addEventListener('mouseover', e => { const b = e.target.closest('.btn,.carrow'); if (b && b !== this.lastHover) { this.lastHover = b; app.audio.sfx('hover'); } });
    addEventListener('keydown', e => { if (this.keyHandler) this.keyHandler(e); });
  }

  show(html, handlers = {}) { this.root.innerHTML = html; this.handlers = handlers; this.keyHandler = null; this.lastHover = null; }
  clear() { this.show(''); }
  click() { this.app.audio.sfx('click'); }
  toast(msg) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg; this.root.appendChild(d); setTimeout(() => d.remove(), 2500); }

  // ================================================================ タイトル

  title() {
    const has = !!this.app.hasSave;
    this.show(`
      <div class="title">
        <div class="sub">MIDNIGHT 0–400m DRAG STORY</div>
        <div class="logo">NIGHT SHIFT <b>400</b></div>
        <div class="tag">午前零時、13号埠頭。エンジンの曲線を読み、クラッチを繋ぎ、ギアを選ぶ。<br>熱くなった方が負ける——冷静なシフトだけが、400メートルを制する。</div>
        <div class="menu">
          ${has ? '<button class="btn primary" data-a="cont">つづきから</button>' : ''}
          <button class="btn ${has ? '' : 'primary'}" data-a="new">はじめから</button>
          <button class="btn" data-a="opt">オプション・操作説明</button>
        </div>
        <div class="disc">${esc(ENDING_NOTE)}</div>
      </div>`, {
      cont: () => { this.click(); this.app.continueGame(); },
      new: () => { this.click(); if (has) this.confirm('セーブデータを消して、最初から始めますか？', () => this.app.newGame()); else this.app.newGame(); },
      opt: () => { this.click(); this.options(() => this.title()); },
    });
  }

  confirm(msg, yes, no) {
    const prev = { html: this.root.innerHTML, handlers: this.handlers, key: this.keyHandler };
    const d = document.createElement('div'); d.className = 'modal';
    d.innerHTML = `<div class="panel"><h2>確認</h2><div>${esc(msg)}</div><div class="row"><button class="btn" data-a="_no">やめる</button><button class="btn primary" data-a="_yes">はい</button></div></div>`;
    this.root.appendChild(d);
    const close = () => { d.remove(); delete this.handlers._yes; delete this.handlers._no; };
    this.handlers = { ...prev.handlers, _yes: () => { this.click(); close(); yes(); }, _no: () => { this.click(); close(); if (no) no(); } };
  }

  // ================================================================ 会話

  /** lines: [[who, text], ...]。最後まで読むと onDone。 */
  dialogue(lines, opts = {}) {
    let i = 0, shown = 0, timer = null, full = '';
    const render = () => {
      const [who, text] = lines[i], c = CHARACTERS[who] || CHARACTERS.narr, narr = who === 'narr';
      full = text; shown = 0;
      this.root.querySelector('.dlg .box').innerHTML = `
        <div class="face ${narr ? 'none' : ''}" style="--c:${c.color}">${esc(c.mark || '')}</div>
        <div class="body ${narr ? 'narr' : ''}" style="--c:${c.color}">
          <div class="who">${esc(c.name)}${c.role && !narr ? `<small>${esc(c.role)}</small>` : ''}</div>
          <div class="text"></div>
        </div>`;
      const el = this.root.querySelector('.dlg .text');
      clearInterval(timer);
      timer = setInterval(() => {
        shown = Math.min(full.length, shown + 2); el.textContent = full.slice(0, shown);
        if (shown >= full.length) clearInterval(timer);
      }, 28);
      this.app.audio.sfx('page');
    };
    const done = () => { clearInterval(timer); this.keyHandler = null; opts.onDone && opts.onDone(); };
    const next = () => {
      if (shown < full.length) { shown = full.length; clearInterval(timer); this.root.querySelector('.dlg .text').textContent = full; return; }
      i++; if (i >= lines.length) done(); else render();
    };
    this.show(`
      <div class="dlg" data-a="next">
        ${opts.chapter ? `<div class="chapter">${esc(opts.chapter)}</div>` : ''}
        <div class="ctl"><button class="btn small" data-a="skip">スキップ ▶▶</button></div>
        <div class="box"></div><div class="next">▼ クリック / Enter</div>
      </div>`, { next, skip: () => { this.click(); done(); } });
    this.keyHandler = e => { if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); next(); } else if (e.code === 'Escape') done(); };
    render();
  }

  // ================================================================ ガレージ共通

  topbar() {
    const s = this.app.state, rank = S.playerRank(s);
    return `<div class="topbar">
      <div class="brand">NIGHT SHIFT <b>400</b></div><div class="stat hide-s">篝火モータース ガレージ</div><div class="sp"></div>
      <div class="stat">番付<b>${rank > 12 ? '番付外' : rank + ' 位'}</b></div>
      <div class="stat hide-s">自己ベスト<b class="num">${s.stats.bestOverall ? s.stats.bestOverall.toFixed(3) + ' s' : '—'}</b></div>
      <div class="stat">所持金<b class="money num">${yen(s.money)}</b></div>
    </div>`;
  }

  specGrid(spec, base) {
    const cell = (label, val, unit, cmp, lowerBetter) => {
      let cls = '';
      if (cmp != null && Math.abs(cmp) > 1e-6) cls = (cmp > 0) !== !!lowerBetter ? 'up' : 'dn';
      return `<div class="${cls}">${label}<b>${val}<small> ${unit}</small></b></div>`;
    };
    const d = (a, b) => (base ? a - b : null);
    return `<div class="specgrid">
      ${cell('最高出力', Math.round(spec.peakPs), `ps / ${spec.peakPsRpm}`, d(spec.peakPs, base?.peakPs))}
      ${cell('最大トルク', kgm(spec.peakTq), `kgf·m / ${spec.peakTqRpm}`, d(spec.peakTq, base?.peakTq))}
      ${cell('車重', Math.round(spec.mass - 68), 'kg', d(spec.mass, base?.mass), true)}
      ${cell('パワーウェイト', ((spec.mass - 68) / spec.peakPs).toFixed(2), 'kg/ps', d(spec.mass / spec.peakPs, base ? base.mass / base.peakPs : 0), true)}
      ${cell('レブリミット', spec.revLimit, 'rpm', d(spec.revLimit, base?.revLimit))}
      ${cell('ブースト', spec.turbo ? spec.turbo.boost.toFixed(2) : 'NA', spec.turbo ? 'bar' : '', null)}
    </div>`;
  }

  carPanel(owned, base) {
    const car = CAR_BY_ID[owned.id], spec = S.specOf(owned), warns = warningsFor(spec);
    return `<div class="side right info panel">
      <div class="carcard"><div class="maker">${esc(car.maker)}</div><div class="name">${esc(car.name)}</div><div class="kana">${esc(car.kana)}　${car.year}年式</div></div>
      ${this.specGrid(spec, base)}
      <dl class="kv">
        <dt>エンジン</dt><dd>${esc(car.engine.label)}</dd>
        <dt>駆動方式</dt><dd>${LAYOUT[car.layout] || car.layout}</dd>
        <dt>ミッション</dt><dd>${spec.gears.length}速 ${GEARBOX[spec.gearboxType]}（変速 ${Math.round(spec.shiftTime * 1000)}ms）</dd>
        <dt>ファイナル</dt><dd class="num">${spec.final.toFixed(3)}</dd>
        <dt>自己ベスト</dt><dd class="num">${owned.best ? owned.best.toFixed(3) + ' 秒' : '—'}</dd>
      </dl>
      <h3>シミュレーター計測（理想の操作をした場合）</h3>
      <div id="est" class="muted">計測中…</div>
      ${warns.map(w => `<div class="warn">⚠ ${esc(w)}</div>`).join('')}
    </div>`;
  }

  fillEstimate(owned) {
    this.app.estimate(owned, r => {
      const el = this.root.querySelector('#est'); if (!el) return;
      el.innerHTML = r.blown ? '<span class="g-late">完走できません（エンジンブロー）</span>'
        : `<table class="tbl"><tr><th>0–400m</th><th>60ft</th><th>0–100km/h</th><th>終速</th></tr>
           <tr><td class="num"><b style="font-size:17px;color:#ffe27a">${r.et.toFixed(3)}</b> s</td><td>${(r.t60 - r.rt).toFixed(3)}</td><td>${r.t100 ? (r.t100 - r.rt).toFixed(2) : '—'}</td><td>${Math.round(r.trap)} km/h</td></tr></table>
           <div class="muted" style="margin-top:6px">発進の目安：${Math.round(r.plan.launchRpm / 100) * 100} rpm で繋ぐ</div>`;
    });
  }

  // ================================================================ ハブ

  hub() {
    const app = this.app, s = app.state, owned = S.currentCar(s);
    app.enterGarage(owned);
    app.garage.focus('free');
    const next = S.nextChapter(s);
    const nextLabel = next ? `${next.rank}位　${CHARACTERS[next.who].name}（${CAR_BY_ID[next.carId].name}）` : '番付制覇！';
    this.show(`${this.topbar()}
      <div class="side left panel">
        <h2>ガレージ</h2>
        <div class="hub-menu">
          <button class="btn primary" data-a="ladder"><i>01</i><span>13号埠頭へ（番付バトル）<br><small>次の相手：${esc(nextLabel)}</small></span></button>
          <button class="btn" data-a="test"><i>02</i><span>テスト走行<br><small>理想の操作をするコンピューターと並走して練習</small></span></button>
          <button class="btn" data-a="tune"><i>03</i><span>チューニング<br><small>パーツの購入・付け替え</small></span></button>
          <button class="btn" data-a="setup"><i>04</i><span>セッティング<br><small>ギア比・ブースト・レブリミット・空気圧</small></span></button>
          <button class="btn" data-a="dyno"><i>05</i><span>ダイノ（エンジン曲線）<br><small>出力・トルク曲線と最適シフトポイント</small></span></button>
          <button class="btn" data-a="paint"><i>06</i><span>ペイント</span></button>
          <button class="btn" data-a="dealer"><i>07</i><span>ディーラー／所有車<br><small>全13車種。乗り換え・売却</small></span></button>
          <button class="btn" data-a="notes"><i>08</i><span>シフトノート<br><small>兄が残した走りの覚え書き（${s.notes}/12）</small></span></button>
          <button class="btn" data-a="opt"><i>09</i><span>オプション・操作説明</span></button>
          <button class="btn" data-a="title"><i>10</i><span>タイトルへ戻る</span></button>
        </div>
      </div>
      ${this.carPanel(owned)}`, {
      ladder: () => { this.click(); this.ladder(); }, test: () => { this.click(); app.startRace('test', 0); },
      tune: () => { this.click(); this.tune(); }, setup: () => { this.click(); this.setup(); }, dyno: () => { this.click(); this.dyno(); },
      paint: () => { this.click(); this.paint(); }, dealer: () => { this.click(); this.dealer(); }, notes: () => { this.click(); this.notes(); },
      opt: () => { this.click(); this.options(() => this.hub()); }, title: () => { this.click(); app.toTitle(); },
    });
    this.fillEstimate(owned);
  }

  // ================================================================ チューニング

  tune(group = 'engine', openCat = null, base = null) {
    const app = this.app, s = app.state, owned = S.currentCar(s), car = CAR_BY_ID[owned.id];
    base = base || S.specOf(owned);
    app.garage.focus(group === 'engine' ? 'engine' : group === 'drive' ? 'rear' : 'wheel');
    const cats = PART_CATS.filter(c => c.group === group);
    const catHtml = cats.map(c => {
      const stages = S.availableStages(owned, c.id), cur = owned.tune[c.id] || 0, own = owned.owned[c.id] || 0;
      const max = (c.stages || c.stagesTurbo || []).length || stages.length;
      const pips = Array.from({ length: Math.max(max, stages.length) }, (_, i) => `<i class="${i < cur ? 'on' : ''}"></i>`).join('');
      let inner = `<div class="muted">${esc(c.info || '')}</div>`;
      if (!stages.length) inner += '<div class="warn">この車には装着できません（過給機付きの車専用）。</div>';
      else {
        const row = (st, name, desc) => {
          const eq = cur === st, has = own >= st, cost = S.upgradeCost(owned, c.id, st);
          const btn = eq ? '<span class="ok">装着中</span>' : has ? `<button class="btn small" data-a="put" data-v="${c.id}:${st}">付け替え</button>`
            : `<button class="btn small primary" data-a="put" data-v="${c.id}:${st}" ${cost > s.money ? 'disabled' : ''}>購入</button>`;
          return `<div class="stage ${eq ? 'eq' : ''}"><div class="t"><b>${st ? 'Stage ' + st + '　' : ''}${esc(name)}</b><p>${esc(desc)}</p></div>
            <div class="p">${st === 0 ? '' : has ? '<small>所有</small>' : yen(cost)}${!has && st > own + 1 ? '<small>下位ステージ込み</small>' : ''}</div><div>${btn}</div></div>`;
        };
        inner += row(0, '純正', 'メーカー出荷状態に戻す。');
        stages.forEach((st, i) => { inner += row(i + 1, stageName(c, car, i + 1), st.desc); });
      }
      return `<div class="cat ${openCat === c.id ? 'open' : ''}"><header data-a="open" data-v="${c.id}"><b>${esc(catName(c, car))}</b><div class="lv">${pips}</div><div class="cur">${esc(stageName(c, car, cur))}</div></header><div class="inner">${inner}</div></div>`;
    }).join('');
    this.show(`${this.topbar()}
      <div class="side left panel">
        <h2>チューニング <button class="btn small back" data-a="back">◀ 戻る</button></h2>
        <div class="tabs">${PART_GROUPS.map(g => `<button class="btn ${g.id === group ? 'on' : ''}" data-a="grp" data-v="${g.id}">${g.name}</button>`).join('')}</div>
        ${catHtml}
        <div class="muted" style="margin-top:10px">速くなる部品には必ず代償があります。パワーを上げたら、クラッチ・タイヤ・エンジン内部が耐えられるか、右の警告を確認してください。</div>
      </div>
      ${this.carPanel(owned, base)}`, {
      back: () => { this.click(); this.hub(); },
      grp: v => { this.click(); this.tune(v, null, base); },
      open: v => { this.click(); this.tune(group, openCat === v ? null : v, base); },
      put: v => {
        const [cat, st] = v.split(':'), before = S.specOf(owned);
        const r = S.installPart(s, owned, cat, +st);
        if (!r.ok) { app.audio.sfx('error'); this.toast(r.why); return; }
        app.audio.sfx(r.cost > 0 ? 'buy' : 'wrench'); app.save();
        const after = S.specOf(owned), dp = Math.round(after.peakPs - before.peakPs);
        app.showGarageCar(owned);
        this.tune(group, cat, base);
        this.toast(`${stageName(cat, car, +st)} を装着${dp ? `（${dp > 0 ? '+' : ''}${dp} ps）` : ''}${r.cost ? '　' + yen(-r.cost) : ''}`);
      },
    });
    this.fillEstimate(owned);
  }

  // ================================================================ セッティング

  setup() {
    const app = this.app, s = app.state, owned = S.currentCar(s), car = CAR_BY_ID[owned.id];
    app.garage.focus('side');
    const r = setupRanges(car, owned.tune), su = owned.setup, spec0 = S.specOf(owned);
    const sl = (key, label, range, val, fmt, desc, idx) => `<div class="slider"><label>${label}<b id="v-${key}${idx ?? ''}">${fmt(val)}</b></label>
      <input type="range" min="${range.min}" max="${range.max}" step="${range.step}" value="${val}" data-k="${key}" ${idx != null ? `data-i="${idx}"` : ''}><p>${desc}</p></div>`;
    const F = {
      final: v => (+v).toFixed(3), gears: v => (+v).toFixed(3), boost: v => (+v).toFixed(2) + ' bar', revLimit: v => Math.round(v) + ' rpm',
      launchRpm: v => (+v < 1800 ? 'OFF' : Math.round(v) + ' rpm'), nosShot: v => ['OFF', '+50 ps', '+100 ps', '+160 ps'][+v], tirePressure: v => (+v).toFixed(2) + ' kgf/cm²',
    };
    let html = '';
    if (r.boost) html += sl('boost', 'ブースト圧', r.boost, su.boost ?? spec0.turbo.boost, F.boost, '上げるほどパワーが出るが、エンジンの許容トルクを超えると壊れる。未設定なら安全な上限に自動調整。');
    if (r.revLimit) html += sl('revLimit', 'レブリミット', r.revLimit, su.revLimit ?? r.revLimit.def, F.revLimit, '高回転まで引っ張れるようになる。上限はエンジン内部とカムで決まる。');
    if (r.launchRpm) html += sl('launchRpm', 'ローンチコントロール（2ステップ）', { ...r.launchRpm, min: 1700 }, su.launchRpm || 1700, F.launchRpm, '発進待機中、アクセル全開でもこの回転に保つ。いちばん左で OFF。');
    if (r.nosShot) html += sl('nosShot', 'NOS 噴射量', r.nosShot, su.nosShot ?? r.nosShot.def, F.nosShot, '8秒分。低回転で噴くとトルクが出すぎてエンジンを壊す。3000rpm以上で。');
    if (r.final) html += sl('final', 'ファイナルギア', r.final, su.final ?? r.final.def, F.final, '大きくすると加速重視（シフトが忙しく最高速は下がる）。小さくすると伸び重視。');
    if (r.gears) r.gears.forEach((g, i) => { html += sl('gears', `${i + 1}速 ギア比`, g, su.gears ? su.gears[i] : g.def, F.gears, i === 0 ? 'クロスさせる（隣どうしを近づける）と、シフト後の回転落ちが小さくなる。' : '', i); });
    html += sl('tirePressure', 'タイヤ空気圧', r.tirePressure, su.tirePressure ?? 2.2, F.tirePressure, '下げると接地面が増えて発進で食う。ただし転がり抵抗が増えて後半が伸びない。');
    const locked = [];
    if (!r.final) locked.push('ファイナルギア（要：ファイナルギアセット）');
    if (!r.gears) locked.push('各ギア比（要：ドグミッション以上）');
    if (!r.revLimit) locked.push('レブリミット／ブースト（要：ROMチューン以上）');
    if (!r.launchRpm) locked.push('ローンチコントロール（要：フルコンピューター）');
    this.show(`${this.topbar()}
      <div class="side left panel">
        <h2>セッティング <button class="btn small back" data-a="back">◀ 戻る</button></h2>
        ${html}
        ${locked.length ? `<h3>未解放の項目</h3><div class="muted">${locked.map(esc).join('<br>')}</div>` : ''}
        <div style="margin-top:12px"><button class="btn small" data-a="reset">すべて初期値に戻す</button></div>
      </div>
      <div class="side right panel">
        <h2>ギアチャート</h2>
        <canvas class="chart" id="gc"></canvas>
        <div class="muted">横軸：速度 (km/h)　縦軸：エンジン回転。点線はシフトアップで落ちる回転。水色の帯（パワーバンド）の中に落ちるのが理想。</div>
        <div id="su-info"></div>
        <h3>シミュレーター計測</h3><div id="est" class="muted">計測中…</div>
        <div id="su-warn"></div>
      </div>`, {
      back: () => { this.click(); app.save(); this.hub(); },
      reset: () => { this.click(); owned.setup = {}; app.save(); this.setup(); },
    });
    const refresh = () => {
      const spec = S.specOf(owned);
      drawGearChart(this.root.querySelector('#gc'), spec);
      const top = speedAt(spec, spec.gears.length - 1, spec.revLimit);
      this.root.querySelector('#su-info').innerHTML = `${this.specGrid(spec, spec0)}<dl class="kv"><dt>最高速（計算上）</dt><dd class="num">${Math.round(top)} km/h</dd><dt>エンジン負荷</dt><dd class="num ${spec.stressRatio > 1 ? 'g-late' : 'ok'}">許容トルクの ${Math.round(spec.stressRatio * 100)}%</dd><dt>クラッチ余裕</dt><dd class="num ${spec.clutchRatio < 1 ? 'g-late' : 'ok'}">${Math.round(spec.clutchRatio * 100)}%</dd></dl>`;
      this.root.querySelector('#su-warn').innerHTML = warningsFor(spec).map(w => `<div class="warn">⚠ ${esc(w)}</div>`).join('');
      clearTimeout(this.estT); this.root.querySelector('#est').textContent = '計測中…';
      this.estT = setTimeout(() => this.fillEstimate(owned), 350);
    };
    this.root.querySelectorAll('input[type=range]').forEach(inp => inp.addEventListener('input', () => {
      const k = inp.dataset.k, v = +inp.value;
      if (k === 'gears') { const i = +inp.dataset.i; if (!su.gears) su.gears = car.gears.slice(); su.gears[i] = v; this.root.querySelector(`#v-gears${i}`).textContent = F.gears(v); }
      else { if (k === 'launchRpm') su.launchRpm = v < 1800 ? 0 : v; else su[k] = v; this.root.querySelector(`#v-${k}`).textContent = F[k](v); }
      refresh();
    }));
    refresh();
  }

  // ================================================================ ダイノ

  dyno() {
    const app = this.app, owned = S.currentCar(app.state), car = CAR_BY_ID[owned.id];
    app.garage.focus('engine');
    const spec = S.specOf(owned), stock = buildSpec(car, {}, {});
    const tuned = Object.values(owned.tune).some(v => v > 0);
    const rows = spec.shiftRpm.map((r, i) => `<tr><td>${i + 1}速 → ${i + 2}速</td><td>${Math.round(r / 10) * 10} rpm</td><td>${Math.round(speedAt(spec, i, r))} km/h</td><td>${Math.round(r * spec.gears[i + 1] / spec.gears[i] / 10) * 10} rpm</td></tr>`).join('');
    const band = spec.curve.rpm.filter((r, i) => spec.curve.ps[i] >= spec.peakPs * 0.9);
    this.show(`${this.topbar()}
      <div class="side wide panel">
        <h2>ダイノ（エンジン性能曲線） <button class="btn small back" data-a="back">◀ 戻る</button></h2>
        <canvas class="chart tall" id="dy"></canvas>
        <div class="legend"><span><i style="background:#59d8ff"></i>出力 (ps)</span><span><i style="background:#ff9a3d"></i>トルク (kgf·m)</span>${tuned ? '<span><i style="background:rgba(255,255,255,.35)"></i>点線：純正</span>' : ''}<span><i style="background:#4dff9a"></i>最適シフトポイント</span></div>
        <div class="muted">シフトアップは「回せるだけ回す」ではなく、次のギアに入れたときの駆動力がいまのギアを上回る瞬間が正解。トルクの落ち方が急なエンジンほど、早めのシフトが速い。</div>
        <h3>最適シフトポイント</h3>
        <table class="tbl"><tr><th>シフト</th><th>このときの回転</th><th>速度</th><th>シフト後の回転</th></tr>${rows}</table>
        <h3>データ</h3>
        <dl class="kv"><dt>最高出力</dt><dd class="num">${Math.round(spec.peakPs)} ps / ${spec.peakPsRpm} rpm${tuned ? `（純正 ${Math.round(stock.peakPs)} ps）` : ''}</dd>
          <dt>最大トルク</dt><dd class="num">${kgm(spec.peakTq)} kgf·m / ${spec.peakTqRpm} rpm</dd>
          <dt>パワーバンド</dt><dd class="num">${band[0]} – ${band[band.length - 1]} rpm（最高出力の90%以上）</dd>
          ${spec.turbo ? `<dt>過給</dt><dd class="num">${spec.turbo.boost.toFixed(2)} bar／立ち上がり ${Math.round(spec.turbo.spoolStart)} → フルブースト ${Math.round(spec.turbo.spoolFull)} rpm</dd>` : ''}
          <dt>許容トルク</dt><dd class="num">${kgm(spec.safeTq)} kgf·m（現在 ${Math.round(spec.stressRatio * 100)}%）</dd></dl>
      </div>`, { back: () => { this.click(); this.hub(); } });
    drawDyno(this.root.querySelector('#dy'), spec, tuned ? stock : null);
  }

  // ================================================================ ペイント

  paint() {
    const app = this.app, s = app.state, owned = S.currentCar(s), car = CAR_BY_ID[owned.id];
    app.garage.focus('free');
    const colors = [...new Set([...car.colors, ...PALETTE])];
    let pick = owned.color;
    const draw = () => {
      this.show(`${this.topbar()}
        <div class="side left panel">
          <h2>ペイント <button class="btn small back" data-a="back">◀ 戻る</button></h2>
          <div class="muted">全塗装 ${yen(S.PAINT_PRICE)}。色を選ぶと右の実車に反映されます。</div>
          <h3>カラー</h3>
          <div class="swatches">${colors.map(c => `<button class="${c === pick ? 'on' : ''}" style="background:${c}" data-a="col" data-v="${c}" aria-label="${c}"></button>`).join('')}</div>
          <h3>調色</h3>
          <input type="color" id="cc" value="${pick}" style="width:100%;height:44px;background:none;border:1px solid var(--line);border-radius:8px">
          <div style="margin-top:16px"><button class="btn primary" data-a="apply" ${pick === owned.color || s.money < S.PAINT_PRICE ? 'disabled' : ''}>この色で塗る（${yen(S.PAINT_PRICE)}）</button></div>
        </div>`, {
        back: () => { this.click(); app.garage.setColor(owned.color); this.hub(); },
        col: v => { this.click(); pick = v; app.garage.setColor(v); draw(); },
        apply: () => { const r = S.repaint(s, owned, pick); if (!r.ok) { app.audio.sfx('error'); this.toast(r.why); return; } app.audio.sfx('buy'); app.save(); app.showGarageCar(owned); draw(); this.toast('塗り替えました'); },
      });
      const cc = this.root.querySelector('#cc');
      cc.addEventListener('input', () => { pick = cc.value; app.garage.setColor(pick); });
      cc.addEventListener('change', () => draw());
    };
    draw();
  }

  // ================================================================ ディーラー

  dealer(sel = null, forced = false) {
    const app = this.app, s = app.state, cur = S.currentCar(s);
    forced = forced || s.cars.length === 0;
    sel = sel || (cur ? cur.id : STARTER_IDS[1]);
    const car = CAR_BY_ID[sel], spec = buildSpec(car, {}, {});
    const ownedList = s.cars.filter(c => c.id === sel);
    this.selColor = this.selColorCar === sel ? this.selColor : car.colors[0]; this.selColorCar = sel;
    const previewOwned = ownedList.find(o => o.uid === s.current) || ownedList[0];
    app.enterGarage(null);
    app.showCarDef(previewOwned ? { id: sel, color: previewOwned.color, tune: previewOwned.tune, plate: previewOwned.plate } : { id: sel, color: this.selColor, tune: {}, plate: '・・・' });
    app.garage.focus('free');
    const list = CARS.slice().sort((a, b) => a.price - b.price).map(c => {
      const own = s.cars.some(o => o.id === c.id), sp = buildSpec(c, {}, {});
      return `<button class="carrow ${c.id === sel ? 'on' : ''}" data-a="sel" data-v="${c.id}"><b>${esc(c.maker)} ${esc(c.name)}</b><span class="pr num">${yen(c.price)}</span>
        <small>${Math.round(sp.peakPs)}ps・${c.mass}kg・${c.layout}・${esc(c.engine.label)}${own ? '　<span class="own">所有</span>' : ''}</small></button>`;
    }).join('');
    const ownedHtml = ownedList.map(o => `<div class="stage ${o.uid === s.current ? 'eq' : ''}"><div class="t"><b>所有車 #${o.uid}</b><p>ベスト ${o.best ? o.best.toFixed(3) + 's' : '—'}／売却額 ${yen(S.carResale(o))}</p></div>
      <div>${o.uid === s.current ? '<span class="ok">使用中</span>' : `<button class="btn small" data-a="use" data-v="${o.uid}">乗り換える</button>`}
      ${s.cars.length > 1 ? `<button class="btn small danger" data-a="sell" data-v="${o.uid}">売却</button>` : ''}</div></div>`).join('');
    this.show(`${this.topbar()}
      <div class="side left panel">
        <h2>${forced ? '最初の1台を選ぶ' : 'ディーラー／所有車'} ${forced ? '' : '<button class="btn small back" data-a="back">◀ 戻る</button>'}</h2>
        ${forced ? '<div class="muted" style="margin-bottom:10px">予算は130万円。安い車を買えば、残りをチューニングに回せます。</div>' : ''}
        <div class="carlist">${list}</div>
      </div>
      <div class="side right panel">
        <div class="carcard"><div class="maker">${esc(car.maker)}</div><div class="name">${esc(car.name)}</div><div class="kana">${esc(car.kana)}　${car.year}年式</div></div>
        <p class="muted" style="font-size:13px;color:#cfd6de">${esc(car.blurb)}</p>
        ${this.specGrid(spec)}
        <canvas class="chart" id="dy" style="height:170px"></canvas>
        <dl class="kv" style="margin-top:10px"><dt>エンジン</dt><dd>${esc(car.engine.label)}</dd><dt>駆動方式</dt><dd>${LAYOUT[car.layout]}</dd><dt>ミッション</dt><dd>${car.gears.length}速</dd><dt>車両価格</dt><dd class="num" style="color:#ffe27a;font-weight:700">${yen(car.price)}</dd></dl>
        <div id="est" class="muted" style="margin-top:8px">計測中…</div>
        ${ownedHtml ? `<h3>この車種の所有車</h3>${ownedHtml}` : ''}
        <h3>新車を買う</h3>
        <div class="swatches">${car.colors.map(c => `<button class="${c === this.selColor ? 'on' : ''}" style="background:${c}" data-a="col" data-v="${c}"></button>`).join('')}</div>
        <div style="margin-top:12px"><button class="btn primary big" data-a="buy" ${s.money < car.price ? 'disabled' : ''}>${s.money < car.price ? 'お金が足りません' : `購入する（${yen(car.price)}）`}</button></div>
      </div>`, {
      back: () => { this.click(); this.hub(); },
      sel: v => { this.click(); this.dealer(v, forced); },
      col: v => { this.click(); this.selColor = v; this.dealer(sel, forced); },
      buy: () => this.confirm(`${car.maker} ${car.name} を ${yen(car.price)} で購入しますか？`, () => {
        const r = S.buyCar(s, sel, this.selColor);
        if (!r.ok) { app.audio.sfx('error'); this.toast(r.why); return; }
        app.audio.sfx('buy'); app.save(); this.hub(); this.toast(`${car.name} を購入しました`);
      }),
      use: v => { this.click(); s.current = +v; app.save(); this.dealer(sel, forced); },
      sell: v => { const o = s.cars.find(c => c.uid === +v); this.confirm(`この車を ${yen(S.carResale(o))} で売却しますか？（パーツも一緒に手放します）`, () => { const r = S.sellCar(s, +v); if (!r.ok) { this.toast(r.why); return; } app.audio.sfx('buy'); app.save(); this.dealer(sel, forced); }); },
    });
    drawDyno(this.root.querySelector('#dy'), spec, null);
    this.fillEstimate({ id: sel, tune: {}, setup: {} });
  }

  // ================================================================ 番付

  ladder() {
    const app = this.app, s = app.state;
    app.garage.focus('free');
    const rows = CHAPTERS.map((ch, i) => ({ ch, i })).reverse().map(({ ch, i }) => {
      const c = CHARACTERS[ch.who], beaten = i < s.cleared, next = i === s.cleared, hidden = i > s.cleared + 1;
      const car = CAR_BY_ID[ch.carId];
      const btn = next ? `<button class="btn primary small" data-a="go" data-v="${i}">挑戦する</button>` : beaten ? `<button class="btn small" data-a="re" data-v="${i}">再戦</button>` : '';
      const you = next ? `<div class="rung you"><div class="rk" style="--c:#59d8ff">${s.cleared === 0 ? '—' : ch.rank + 1}</div><div class="nm"><b>ハル（あなた）</b><small>${esc(CAR_BY_ID[S.currentCar(s).id].name)}</small></div><div></div></div>` : '';
      return `<div class="rung ${beaten ? 'beaten' : next ? 'next' : 'locked'}"><div class="rk" style="--c:${c.color}">${beaten ? ch.rank + 1 : ch.rank}</div>
        <div class="nm"><b>${hidden ? '？？？' : esc(c.name)}${beaten ? '　✔' : ''}</b><small>${hidden ? '——' : `${esc(car.maker)} ${esc(car.name)}　／　賞金 ${yen(beaten ? ch.prize * S.REMATCH_RATE : ch.prize)}${ch.cond === 'wet' ? '　☂ 雨' : ''}`}</small></div><div>${btn}</div></div>${you}`;
    }).join('');
    const champion = s.cleared >= CHAPTERS.length ? '<div class="rung you"><div class="rk" style="--c:#ffe27a">★</div><div class="nm"><b>ハル（あなた）——番付制覇</b><small>再戦で腕を磨こう</small></div><div></div></div>' : '';
    this.show(`${this.topbar()}
      <div class="side left panel">
        <h2>13号埠頭 番付 <button class="btn small back" data-a="back">◀ 戻る</button></h2>
        <div class="muted" style="margin-bottom:10px">下から順に倒して1位を目指す。倒した相手とは何度でも再戦できる（賞金は40%）。</div>
        <div class="ladder">${champion}${rows}</div>
      </div>
      ${this.carPanel(S.currentCar(s))}`, {
      back: () => { this.click(); this.hub(); },
      go: v => { this.click(); app.startRace('story', +v); },
      re: v => { this.click(); app.startRace('rematch', +v); },
    });
    this.fillEstimate(S.currentCar(s));
  }

  // ================================================================ ノート

  notes() {
    const s = this.app.state;
    const pages = CHAPTERS.slice(0, s.notes).map(ch => `<div class="note"><b>${esc(ch.note.title)}</b><p>${esc(ch.note.text)}</p></div>`).join('');
    this.show(`${this.topbar()}
      <div class="side wide panel">
        <h2>シフトノート <button class="btn small back" data-a="back">◀ 戻る</button></h2>
        <div class="note"><b>0. 表紙の裏</b><p>熱くなった方が負ける。400メートルは、冷えた頭と右足と左足で走る距離だ。</p></div>
        ${pages}
        ${s.notes < 12 ? `<div class="muted">番付を上がるたびに、続きのページが読めるようになる。（${s.notes}/12）</div>` : ''}
      </div>`, { back: () => { this.click(); this.hub(); } });
  }

  // ================================================================ オプション

  options(onClose, inRace = false) {
    const app = this.app, st = app.state.settings;
    const seg = (key, opts) => `<div class="seg">${opts.map(([v, l]) => `<button class="${st[key] === v ? 'on' : ''}" data-a="set" data-v="${key}:${v}">${l}</button>`).join('')}</div>`;
    const draw = () => {
      this.show(`<div class="modal"><div class="panel" style="width:min(640px,94vw)">
        <h2>オプション・操作説明</h2>
        <div class="opt"><span>クラッチ操作<small>イージー：クラッチは自動。シフトアップするだけで発進・変速。<br>リアル：クラッチも自分で踏む。繋ぎ方ひとつでタイムが変わる。</small></span>${seg('assist', [['easy', 'イージー'], ['real', 'リアル']])}</div>
        <div class="opt"><span>トラクション補助<small>ON：駆動輪が空転するとアクセルを自動で少し戻す（キーボード向け）。<br>OFF：空転は自分の右足と半クラッチで止める（上級者・アナログ入力向け）。</small></span>${seg('tcs', [['on', 'ON'], ['off', 'OFF']])}</div>
        <div class="opt"><span>画質<small>重いときは下げてください。「自動」は処理落ちすると自動で下げます。</small></span>${seg('quality', [['auto', '自動'], ['low', '低'], ['medium', '中'], ['high', '高']])}</div>
        <div class="opt"><span>車体モデル<small>AI生成（初期設定）：画像から 3D を作る AI（Meshy）の車体。全車にあり、高精細とは別のデザインになる。窓は透けない。<br>高精細：Blender で作り込んだ車体（窓のゴム枠、掘り込んだライトと開口部、パネルの溝、陰影）。窓が透け、室内が見える。<br>HISUI Liner 25T-4 は車体そのものが AI 生成で、高精細でも AI 生成の車体になる（標準では簡易な代役）。<br>標準：コードで自動生成した車体。読み込むデータが少ない。</small></span>${seg('carModel', [['meshy', 'AI生成'], ['sculpt', '高精細'], ['proc', '標準']])}</div>
        <div class="opt"><span>視点（レース中は V キーで切替）</span>${seg('cam', [['chase', '後方'], ['hood', 'ボンネット'], ['side', '並走']])}</div>
        <div class="opt"><span>音量</span><input type="range" id="vol" min="0" max="1" step="0.05" value="${st.volume}" style="width:180px;accent-color:#ffb13d"></div>
        <h3 style="color:var(--amber);font-size:13px;letter-spacing:.14em;border-bottom:1px solid var(--line);padding-bottom:5px">操作</h3>
        <div class="keys">
          <div><kbd>↑</kbd><kbd>W</kbd><kbd>Space</kbd></div><div>アクセル</div>
          <div><kbd>→</kbd><kbd>D</kbd><kbd>E</kbd></div><div>シフトアップ（イージーでは N から入れると発進）</div>
          <div><kbd>←</kbd><kbd>A</kbd><kbd>Q</kbd></div><div>シフトダウン</div>
          <div><kbd>Shift</kbd><kbd>C</kbd></div><div>クラッチ（リアルのみ）　<kbd>X</kbd> 半クラッチ（最大トルクが伝わる位置で止める）</div>
          <div><kbd>N</kbd><kbd>F</kbd></div><div>NOS 噴射（装着車のみ）</div>
          <div><kbd>Enter</kbd></div><div>準備OK（タイヤを温め終えたら）</div>
          <div><kbd>V</kbd> / <kbd>Esc</kbd></div><div>視点切替 ／ ポーズ</div>
          <div>ゲームパッド</div><div>RT アクセル／LT クラッチ／A・RB アップ／X・LB ダウン／B NOS／START 準備OK</div>
        </div>
        <div class="row">${inRace ? '' : '<button class="btn danger small" data-a="wipe">セーブデータを消す</button>'}<button class="btn primary" data-a="close">閉じる</button></div>
      </div></div>`, {
        set: v => { this.click(); const [k, val] = v.split(':'); st[k] = val; app.applySettings(); app.save(); draw(); },
        close: () => { this.click(); app.save(); onClose(); },
        wipe: () => this.confirm('セーブデータをすべて消しますか？', () => { app.wipe(); }),
      });
      const vol = this.root.querySelector('#vol');
      vol.addEventListener('input', () => { st.volume = +vol.value; app.audio.setVolume(st.volume); });
    };
    draw();
  }

  // ================================================================ レース前後

  vs(info, onGo) {
    const card = (cls, who, nm, sub, spec) => `<div class="card panel ${cls}"><div class="who">${who}</div><div class="nm">${esc(nm)}</div><div class="car">${esc(spec.name)}</div>
      <div class="sp">${Math.round(spec.peakPs)} ps　／　${Math.round(spec.mass - 68)} kg　／　${spec.layout}</div><div class="muted">${esc(sub)}</div></div>`;
    this.show(`<div class="vs"><div class="wrap">
      <div class="cond">${esc(info.title)}　—　${COND[info.cond]}</div>
      <div class="duo">${card('p', 'YOU', 'ハル', info.assist === 'real' ? 'クラッチ：リアル' : 'クラッチ：イージー', info.pSpec)}<div class="x">VS</div>${card('r', info.rivalRole, info.rivalName, info.rivalSub, info.rSpec)}</div>
      <div class="go"><button class="btn primary big" data-a="go">スタートラインへ</button>　<button class="btn" data-a="back">やめる</button></div>
      <div class="muted" style="margin-top:14px">① その場でタイヤを温める（任意）→ Enter　② 赤3つ → 青で発進　③ 回転計の緑でシフトアップ</div>
    </div></div>`, { go: () => { this.click(); onGo(true); }, back: () => { this.click(); onGo(false); } });
    this.keyHandler = e => { if (e.code === 'Enter') { e.preventDefault(); this.keyHandler = null; onGo(true); } };
  }

  raceOverlay(onPause) {
    this.show('<button class="btn small pausebtn" data-a="p">Ⅱ ポーズ</button>', { p: onPause });
  }

  pause(cb) {
    this.show(`<div class="modal"><div class="panel"><h2>ポーズ</h2>
      <div class="hub-menu"><button class="btn primary" data-a="resume">再開</button><button class="btn" data-a="restart">最初からやり直す</button><button class="btn" data-a="opt">オプション・操作説明</button><button class="btn danger" data-a="quit">リタイアしてガレージへ</button></div>
      </div></div>`, {
      resume: () => { this.click(); cb('resume'); }, restart: () => { this.click(); cb('restart'); }, quit: () => { this.click(); cb('quit'); },
      opt: () => { this.click(); this.options(() => this.pause(cb), true); },
    });
    this.keyHandler = e => { if (e.code === 'Escape') { e.preventDefault(); cb('resume'); } };
  }

  result(d, cb) {
    const r = d.result, p = r.player, q = r.rival, won = r.winner === 'player';
    const why = r.reason === 'foul' ? (p.foul ? 'フライング——青になる前に動いてしまった' : '相手がフライング') : r.reason === 'blown' ? 'エンジンブロー' : r.reason === 'dnf' ? 'ゴールできなかった' : (r.margin != null ? `着差 ${Math.abs(r.margin).toFixed(3)} 秒` : '');
    const f = (v, n = 3) => (v > 0 ? v.toFixed(n) : '—');
    const row = (label, a, b, n, lower = true) => { const better = a > 0 && b > 0 ? ((a < b) === lower ? 'ok' : '') : ''; return `<tr><td>${label}</td><td class="${better}">${f(a, n)}</td><td>${f(b, n)}</td></tr>`; };
    const shifts = p.shifts.length ? p.shifts.map(sft => `<tr><td>${sft.from}→${sft.to}</td><td>${Math.round(sft.rpm / 10) * 10}</td><td>${Math.round(sft.opt / 10) * 10}</td><td class="g-${sft.grade}">${{ perfect: 'PERFECT', good: 'GOOD', early: '早い', late: '遅い' }[sft.grade]}</td></tr>`).join('') : '<tr><td colspan="4">シフトなし</td></tr>';
    // 走りの講評
    const adv = [];
    if (p.foul) adv.push('青が点くまでは 1 速に入れない（イージー）／クラッチを離さない（リアル）。回転を合わせて待つこと。');
    else if (p.blown) adv.push('エンジンを壊してしまった。レブリミットに当て続けない・ブーストやNOSを欲張らない・内部強化を検討する。');
    else {
      if (p.rt > 0.75) adv.push(`反応が遅い（${p.rt.toFixed(3)} 秒）。3つ目の赤が点いたら、青だけに集中。`);
      if (p.t60 > 0 && r.idealT60 && p.t60 > r.idealT60 * 1.15) adv.push(`発進で ${(p.t60 - r.idealT60).toFixed(2)} 秒ロス。回転計の「LAUNCH」に合わせて繋ぎ、空転（WHEEL SPIN）が出たらアクセルを少し戻す。`);
      const early = p.shifts.filter(x => x.grade === 'early').length, late = p.shifts.filter(x => x.grade === 'late').length;
      if (early > late && early) adv.push('シフトが早い。緑の帯まで我慢して引っ張ること。');
      else if (late) adv.push('シフトが遅い。リミッターに当たっている間は加速していない。');
      if (!adv.length && p.et > 0) adv.push(won ? '文句なしの走り。' : '操作はほぼ理想どおり。あとはクルマを仕上げるだけだ。');
    }
    const o = d.outcome;
    this.show(`<div class="result"><div class="panel">
      <div class="head ${won ? 'win' : 'lose'}">${d.kind === 'test' ? 'TEST RUN' : won ? 'YOU WIN' : 'YOU LOSE'}</div>
      <div class="why">${esc(why)}${o.rankUp ? `　／　番付 <b style="color:#ffe27a">${13 - this.app.state.cleared} 位</b> に昇格！` : ''}</div>
      ${o.prize ? `<div class="prize">賞金 ${yen(o.prize)}</div>` : ''}
      ${d.newBest ? '<div class="ok" style="font-weight:700;margin-top:4px">★ 自己ベスト更新</div>' : ''}
      <div class="cols" style="margin-top:14px">
        <div><table class="tbl"><tr><th></th><th>あなた</th><th>${esc(d.rivalName)}</th></tr>
          ${row('リアクション (s)', p.rt, q.rt)}${row('60ft (s)', p.t60, q.t60)}${row('0–100km/h (s)', p.t100, q.t100, 2)}
          ${row('0–400m ET (s)', p.et, q.et)}${row('終速 (km/h)', p.trap, q.trap, 1, false)}${row('合計タイム (s)', p.time, q.time)}</table>
          <div class="advice">${adv.map(esc).join('<br>')}</div></div>
        <div><table class="tbl"><tr><th>シフト</th><th>回転</th><th>最適</th><th>評価</th></tr>${shifts}</table></div>
      </div>
      <div class="row" style="display:flex;gap:10px;justify-content:flex-end;margin-top:18px;flex-wrap:wrap">
        <button class="btn" data-a="retry">もう一度</button><button class="btn primary" data-a="next">${d.hasStory ? '次へ ▶' : 'ガレージへ'}</button></div>
    </div></div>`, { retry: () => { this.click(); cb('retry'); }, next: () => { this.click(); cb('next'); } });
    this.keyHandler = e => { if (e.code === 'Enter') { e.preventDefault(); this.keyHandler = null; cb('next'); } };
  }

  noteUnlocked(ch, cb) {
    this.show(`<div class="modal"><div class="panel" style="width:min(600px,94vw)"><h2>シフトノートの続きが読めるようになった</h2>
      <div class="note"><b>${esc(ch.note.title)}</b><p>${esc(ch.note.text)}</p></div>
      <div class="row"><button class="btn primary" data-a="ok">閉じる</button></div></div></div>`, { ok: () => { this.click(); cb(); } });
    this.keyHandler = e => { if (e.code === 'Enter') { e.preventDefault(); this.keyHandler = null; cb(); } };
  }

  ending(cb) {
    const s = this.app.state;
    this.show(`<div class="modal" style="background:rgba(0,0,0,.82)"><div class="panel" style="width:min(680px,94vw);text-align:center">
      <div class="title" style="position:static;background:none;padding:0;align-items:center"><div class="sub">THANK YOU FOR PLAYING</div><div class="logo" style="font-size:clamp(36px,7vw,72px)">NIGHT SHIFT <b>400</b></div></div>
      <p style="line-height:2;margin:18px 0">番付制覇、おめでとうございます。<br>通算 ${s.stats.races} 戦 ${s.stats.wins} 勝　／　PERFECT SHIFT ${s.stats.perfects} 回　／　自己ベスト ${s.stats.bestOverall ? s.stats.bestOverall.toFixed(3) : '—'} 秒</p>
      <p class="muted">${esc(ENDING_NOTE)}</p>
      <p class="muted">このあとも、再戦・テスト走行・全13車種のチューニングを続けられます。</p>
      <div class="row" style="justify-content:center"><button class="btn primary big" data-a="ok">ガレージへ戻る</button></div></div></div>`, { ok: () => { this.click(); cb(); } });
  }
}
