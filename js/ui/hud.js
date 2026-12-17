// NIGHT SHIFT 400 — レース中の計器表示（2D キャンバス）
//
// 主役は回転計。緑の帯が「いまのギアでの最適シフト回転」で、ここで上げるのがいちばん速い。
// 左下には実際のエンジン曲線を出し、いまどこを使っているか・シフト後にどこへ落ちるかを見せる。

import { speedAt } from '../sim/spec.js';

const TAU = Math.PI * 2;
const FONT = '"Hiragino Kaku Gothic ProN","Yu Gothic","Noto Sans JP","Segoe UI",sans-serif';
const NUM = '"Bahnschrift","DIN Alternate","Roboto Condensed","Segoe UI",sans-serif';
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));

export class Hud {
  constructor(canvas) {
    this.cv = canvas; this.g = canvas.getContext('2d');
    this.pop = []; this.hint = ''; this.lights = 0; this.green = false; this.greenT = 9;
    this.rpmShown = 0; this.visible = false; this.msg = null; this.t = 0;
    this.resize();
  }

  resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = this.cv.clientWidth || innerWidth, h = this.cv.clientHeight || innerHeight;
    this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(h * dpr);
    this.w = w; this.h = h; this.dpr = dpr;
    this.s = Math.min(w / 1280, h / 720, 1.25);
    this.compact = w < 760;
  }

  begin(race, names) {
    this.spec = race.player.veh.spec; this.names = names;
    this.pop = []; this.lights = 0; this.green = false; this.greenT = 9; this.msg = null;
    this.rpmShown = this.spec.idle; this.visible = true;
    this.maxRpm = Math.ceil((this.spec.revLimit + 600) / 1000) * 1000;
    // 曲線パネル用に、あらかじめ最大値を取っておく
    const c = this.spec.curve;
    this.tqMax = Math.max(...c.tq) * 1.08; this.psMax = Math.max(...c.ps) * 1.08;
  }

  popup(text, color = '#fff', sub = '', big = false) { this.pop.push({ text, sub, color, t: 0, big }); if (this.pop.length > 3) this.pop.shift(); }

  handleEvent(e) {
    if (e.type === 'light') this.lights = e.n;
    else if (e.type === 'green') { this.green = true; this.greenT = 0; }
    else if (e.type === 'phase') {
      if (e.phase === 'staging') { this.lights = 0; this.green = false; }
    } else if (e.type === 'reaction') {
      const rt = e.rt, c = rt < 0.45 ? '#7dffb0' : rt < 0.7 ? '#ffe27a' : '#ff9a7a';
      this.popup(`REACTION ${rt.toFixed(3)}`, c, rt < 0.45 ? '完璧な反応' : rt < 0.7 ? '' : '出遅れ');
    } else if (e.type === 'sixty') this.popup(`60ft ${e.t60.toFixed(3)}`, e.t60 <= e.ideal * 1.06 ? '#7dffb0' : '#ffe27a', `理想 ${e.ideal.toFixed(3)}`);
    else if (e.type === 'shiftGrade') {
      const d = Math.round(e.diff / 10) * 10, sg = d > 0 ? '+' : '';
      if (e.grade === 'perfect') this.popup('PERFECT SHIFT', '#59d8ff', `${sg}${d} rpm`, true);
      else if (e.grade === 'good') this.popup('GOOD', '#7dffb0', `${sg}${d} rpm`);
      else if (e.grade === 'early') this.popup('早すぎ', '#ffe27a', `${d} rpm`);
      else this.popup('遅すぎ', '#ff9a7a', `+${d} rpm`);
    } else if (e.type === 'veh' && e.who === 'player') {
      const t = e.ev.type;
      if (t === 'grind') this.popup('ギア鳴り！', '#ff7a5a', 'クラッチを切ってからシフト');
      else if (t === 'stall') this.popup('エンスト', '#ff7a5a', '回転が低すぎた');
      else if (t === 'blown') this.popup('ENGINE BLOW', '#ff4030', 'エンジンブロー', true);
    } else if (e.type === 'finish' && e.who === 'player') this.popup(e.time.toFixed(3), '#fff', 'FINISH', true);
  }

  draw(dt, race, input, assist) {
    const g = this.g, dpr = this.dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    if (!this.visible || !race) return;
    this.t += dt; this.greenT += dt;
    const v = race.player.veh, sp = this.spec, s = this.s, W = this.w, H = this.h;
    this.rpmShown += (v.rpm - this.rpmShown) * Math.min(1, dt * 30);

    // ---------------- 上：タイム・進行バー
    this.drawTop(g, race, W, s);
    // ---------------- スタートシグナル
    if (race.phase === 'countdown' || (race.phase === 'racing' && this.greenT < 1.2)) this.drawLights(g, W, s);
    // ---------------- 右下：回転計
    const R = (this.compact ? 92 : 128) * s, cx = W - R - 26 * s - (this.compact ? 0 : 0), cy = H - R - (this.compact ? 150 : 34) * s;
    this.drawTach(g, cx, cy, R, v, race, assist);
    // ---------------- ペダル・各種ゲージ
    this.drawBars(g, cx - R - 20 * s, cy + R, R, v, race, s);
    // ---------------- 左下：エンジン曲線
    if (!this.compact) this.drawCurve(g, 26 * s, H - 196 * s, 330 * s, 170 * s, v);
    // ---------------- 中央：ポップアップ
    this.drawPopups(g, dt, W, H, s);
    // ---------------- ヒント
    const hint = this.hintFor(race, v, assist);
    if (hint) {
      g.font = `600 ${17 * s}px ${FONT}`; g.textAlign = 'center';
      const tw = g.measureText(hint).width, y = this.compact ? 96 * s : H - 236 * s;
      g.fillStyle = 'rgba(6,8,12,0.62)'; rr(g, W / 2 - tw / 2 - 16 * s, y - 22 * s, tw + 32 * s, 32 * s, 8 * s); g.fill();
      g.fillStyle = '#f3ead2'; g.fillText(hint, W / 2, y);
    }
  }

  hintFor(race, v, assist) {
    const real = assist === 'real';
    if (race.phase === 'burnout') {
      if (race.player.driver.ready) return '相手の準備を待っています…';
      return real ? 'タイヤを温める：クラッチ→1速→アクセル全開でクラッチを離す ／ 準備ができたら Enter'
        : 'タイヤを温める：シフトアップで1速→アクセル（煙が出るまで） ／ 準備ができたら Enter';
    }
    if (race.phase === 'staging') return 'スタートラインへ…';
    if (race.phase === 'countdown') {
      if (real) return v.selGear === 0 ? 'クラッチを踏んで1速へ。青と同時にクラッチを繋ぐ' : 'アクセルで回転を合わせ、青でクラッチを離す（X で半クラッチ）';
      return 'アクセルで回転を「LAUNCH」に合わせ、青になったらシフトアップで発進！';
    }
    if (race.phase === 'racing' && !race.player.res.rt && this.greenT > 1.5) return real ? '1速に入れてクラッチを繋げ！' : 'シフトアップで発進！';
    return '';
  }

  drawTop(g, race, W, s) {
    const p = race.player, q = race.rival, bw = Math.min(520 * s, W - 200 * s), x0 = W / 2 - bw / 2, y = 30 * s;
    g.fillStyle = 'rgba(6,8,12,0.55)'; rr(g, x0 - 14 * s, y - 16 * s, bw + 28 * s, 44 * s, 10 * s); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.14)'; g.fillRect(x0, y + 8 * s, bw, 3 * s);
    for (let i = 0; i <= 4; i++) { g.fillStyle = 'rgba(255,255,255,0.4)'; g.fillRect(x0 + bw * i / 4 - 0.5, y + 4 * s, 1, 11 * s); }
    const mark = (x, col, lab, up) => {
      const px = x0 + bw * clamp(x / race.dist);
      g.fillStyle = col; g.beginPath(); g.moveTo(px, y + 9 * s); g.lineTo(px - 6 * s, y + (up ? -2 : 20) * s); g.lineTo(px + 6 * s, y + (up ? -2 : 20) * s); g.closePath(); g.fill();
      g.font = `700 ${10 * s}px ${NUM}`; g.textAlign = 'center'; g.fillText(lab, px, y + (up ? -5 : 31) * s);
    };
    mark(q.veh.x, '#ff6a5a', 'RIVAL', false); mark(p.veh.x, '#59d8ff', 'YOU', true);
    // タイム
    const t = race.phase === 'racing' ? (p.finished ? p.res.time : race.tRace) : race.phase === 'finished' ? p.res.time : 0;
    g.font = `700 ${30 * s}px ${NUM}`; g.textAlign = 'right'; g.fillStyle = '#fff';
    g.fillText(t.toFixed(3), x0 - 26 * s, y + 20 * s);
    g.font = `600 ${11 * s}px ${NUM}`; g.fillStyle = 'rgba(255,255,255,0.6)'; g.fillText('TIME', x0 - 26 * s, y - 6 * s);
    // 差
    if (race.phase === 'racing' || race.phase === 'finished') {
      const gap = p.veh.x - q.veh.x;
      g.textAlign = 'left'; g.font = `700 ${22 * s}px ${NUM}`; g.fillStyle = gap >= 0 ? '#7dffb0' : '#ff9a7a';
      g.fillText(`${gap >= 0 ? '+' : ''}${gap.toFixed(1)} m`, x0 + bw + 26 * s, y + 18 * s);
      g.font = `600 ${11 * s}px ${NUM}`; g.fillStyle = 'rgba(255,255,255,0.6)'; g.fillText('GAP', x0 + bw + 26 * s, y - 6 * s);
    }
  }

  drawLights(g, W, s) {
    const r = 22 * s, gap = 62 * s, y = 120 * s, x0 = W / 2 - gap * 1.5;
    g.fillStyle = 'rgba(4,5,8,0.8)'; rr(g, x0 - 44 * s, y - 38 * s, gap * 3 + 88 * s, 76 * s, 16 * s); g.fill();
    for (let i = 0; i < 4; i++) {
      const isG = i === 3, on = isG ? this.green : (!this.green && i < this.lights);
      const x = x0 + gap * i;
      const col = isG ? (on ? '#3dff8a' : '#0d2a18') : (on ? '#ff3a2a' : '#2a0d0b');
      if (on) { g.shadowColor = col; g.shadowBlur = 34 * s; }
      g.fillStyle = col; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
      g.shadowBlur = 0;
      g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 1.5; g.stroke();
    }
  }

  drawTach(g, cx, cy, R, v, race, assist) {
    const sp = this.spec, s = this.s, A0 = Math.PI * 0.75, SW = Math.PI * 1.5, max = this.maxRpm;
    const ang = rpm => A0 + SW * clamp(rpm / max);
    // 盤面
    const gr = g.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.08);
    gr.addColorStop(0, 'rgba(18,20,26,0.92)'); gr.addColorStop(1, 'rgba(4,5,8,0.86)');
    g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, R * 1.08, 0, TAU); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.16)'; g.lineWidth = 2 * s; g.stroke();
    const arc = (a, b, col, w, r = R * 0.93) => { g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.arc(cx, cy, r, ang(a), ang(b)); g.stroke(); };
    // レッドゾーン
    arc(sp.revLimit - 250, max, 'rgba(255,50,40,0.9)', 7 * s);
    // 最適シフト帯（いまのギア）
    const gi = v.selGear;
    const opt = gi >= 1 && gi < sp.gears.length ? sp.shiftRpm[gi - 1] : null;
    if (opt) {
      arc(opt - 400, opt + 400, 'rgba(255,214,90,0.55)', 9 * s);
      arc(opt - 150, opt + 150, '#4dff9a', 11 * s);
    }
    // 発進回転の目安
    if ((race.phase === 'countdown' || race.phase === 'staging' || (race.phase === 'racing' && !race.player.res.rt)) && race.player.plan) {
      const lr = race.player.plan.launchRpm;
      arc(lr - 250, lr + 250, '#59d8ff', 9 * s, R * 1.0);
      const a = ang(lr); g.fillStyle = '#59d8ff'; g.font = `700 ${10 * s}px ${NUM}`; g.textAlign = 'center';
      g.fillText('LAUNCH', cx + Math.cos(a) * R * 1.19, cy + Math.sin(a) * R * 1.19 + 4 * s);
    }
    // 目盛り
    for (let r = 0; r <= max; r += 500) {
      const a = ang(r), major = r % 1000 === 0, r0 = R * (major ? 0.78 : 0.84), r1 = R * 0.89;
      g.strokeStyle = r >= sp.revLimit - 250 ? '#ff5a4a' : 'rgba(255,255,255,0.85)'; g.lineWidth = (major ? 2.4 : 1.2) * s;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); g.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); g.stroke();
      if (major) { g.fillStyle = r >= sp.revLimit - 250 ? '#ff7a6a' : '#fff'; g.font = `700 ${15 * s}px ${NUM}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(r / 1000), cx + Math.cos(a) * R * 0.66, cy + Math.sin(a) * R * 0.66); }
    }
    g.textBaseline = 'alphabetic';
    g.fillStyle = 'rgba(255,255,255,0.45)'; g.font = `600 ${10 * s}px ${NUM}`; g.textAlign = 'center'; g.fillText('×1000 rpm', cx, cy - R * 0.36);
    // 針
    const a = ang(this.rpmShown);
    const inOpt = opt && Math.abs(v.rpm - opt) <= 150, near = opt && v.rpm > opt + 150;
    g.strokeStyle = v.limCut ? '#ff3a2a' : inOpt ? '#4dff9a' : '#ff8a2a'; g.lineWidth = 4 * s; g.lineCap = 'round';
    g.shadowColor = g.strokeStyle; g.shadowBlur = 12 * s;
    g.beginPath(); g.moveTo(cx - Math.cos(a) * R * 0.12, cy - Math.sin(a) * R * 0.12); g.lineTo(cx + Math.cos(a) * R * 0.9, cy + Math.sin(a) * R * 0.9); g.stroke();
    g.shadowBlur = 0; g.lineCap = 'butt';
    g.fillStyle = '#16181d'; g.beginPath(); g.arc(cx, cy, R * 0.3, 0, TAU); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.2)'; g.lineWidth = 1.5 * s; g.stroke();
    // ギア
    const gearTxt = v.selGear === 0 ? 'N' : String(v.selGear);
    g.fillStyle = v.gear === 0 && v.selGear !== 0 ? '#ffe27a' : inOpt ? '#4dff9a' : near ? '#ff7a5a' : '#fff';
    g.font = `800 ${R * 0.42}px ${NUM}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(gearTxt, cx, cy + R * 0.02);
    g.textBaseline = 'alphabetic';
    // 速度・回転数
    g.fillStyle = '#fff'; g.font = `700 ${R * 0.26}px ${NUM}`; g.fillText(String(Math.round(v.kmh)), cx, cy + R * 0.66);
    g.fillStyle = 'rgba(255,255,255,0.55)'; g.font = `600 ${R * 0.09}px ${NUM}`; g.fillText('km/h', cx, cy + R * 0.8);
    g.fillStyle = 'rgba(255,255,255,0.7)'; g.font = `600 ${R * 0.11}px ${NUM}`; g.fillText(`${Math.round(v.rpm / 10) * 10} rpm`, cx, cy + R * 0.45);
    // シフトランプ（最適点へ向かって点灯、ど真ん中で青く光る）
    const n = 10, lw = R * 1.7 / n, ly = cy - R * 1.24, lx = cx - R * 0.85, target = opt || sp.revLimit - 200;
    const prog = clamp((v.rpm - (target - 1600)) / 1600);
    const flash = v.rpm > target + 150 && (this.t * 12 % 1) < 0.5;
    for (let i = 0; i < n; i++) {
      const on = prog * n > i + 0.01;
      let col = i < 4 ? '#3dff8a' : i < 7 ? '#ffd23d' : '#ff4a3a';
      if (inOpt) col = '#59d8ff'; if (flash) col = '#ff2a1a';
      g.fillStyle = on || inOpt || flash ? col : 'rgba(255,255,255,0.1)';
      if (on || inOpt || flash) { g.shadowColor = col; g.shadowBlur = 10 * s; }
      rr(g, lx + i * lw + 2 * s, ly, lw - 4 * s, 9 * s, 3 * s); g.fill(); g.shadowBlur = 0;
    }
    if (inOpt && v.selGear >= 1) { g.fillStyle = '#59d8ff'; g.font = `800 ${14 * s}px ${NUM}`; g.fillText('SHIFT!', cx, ly - 8 * s); }
  }

  drawBars(g, x, yBottom, R, v, race, s) {
    const sp = this.spec, h = R * 1.5, bw = 13 * s, gap = 9 * s;
    let bx = x;
    const bar = (val, col, label, txt) => {
      bx -= bw;
      g.fillStyle = 'rgba(6,8,12,0.6)'; rr(g, bx - 2 * s, yBottom - h - 2 * s, bw + 4 * s, h + 4 * s, 4 * s); g.fill();
      g.fillStyle = col; const hh = h * clamp(val); g.fillRect(bx, yBottom - hh, bw, hh);
      g.save(); g.translate(bx + bw / 2, yBottom + 12 * s); g.fillStyle = 'rgba(255,255,255,0.75)'; g.font = `700 ${9.5 * s}px ${NUM}`; g.textAlign = 'center'; g.fillText(label, 0, 0); g.restore();
      if (txt) { g.fillStyle = '#fff'; g.font = `700 ${10 * s}px ${NUM}`; g.textAlign = 'center'; g.fillText(txt, bx + bw / 2, yBottom - h - 7 * s); }
      bx -= gap + 6 * s;
    };
    bar(v.throttle, '#4dff9a', 'ACC');
    bar(v.clutchPedal, '#59a8ff', 'CLT');
    if (sp.turbo) bar(v.boost / Math.max(0.6, sp.turbo.boost * 1.1), v.boost > sp.turbo.boost * 0.9 ? '#ffb13d' : '#c8823a', 'BST', v.boost.toFixed(2));
    if (sp.nos) bar(v.nosLeft / sp.nos.duration, v.nosActive ? '#b08aff' : '#6a5aa8', 'NOS');
    // タイヤ温度（冷たい＝青、適温＝緑、熱すぎ＝赤）
    const tt = v.tireTemp, tcol = tt < 45 ? '#59a8ff' : tt < 105 ? '#4dff9a' : '#ff5a4a';
    bar((tt - 10) / 120, tcol, 'TIRE', `${Math.round(tt)}°`);
    if (v.stress > 0.02 || v.knock) bar(v.stress, v.knock && (this.t * 8 % 1) < 0.5 ? '#fff' : '#ff3a2a', 'ENG');
    if (v.clutchHeat > 0.25) bar(v.clutchHeat, '#ff8a3a', 'C.T');
    // 空転・クラッチ滑りの警告
    const warnY = yBottom - h - 30 * s;
    g.textAlign = 'right'; g.font = `800 ${13 * s}px ${NUM}`;
    const tc = race.player.driver.tcActive;
    if (tc && v.gear > 0) { g.fillStyle = (this.t * 10 % 1) < 0.6 ? '#ffd23d' : '#8a7320'; g.fillText('TCS', x, warnY); }
    else if (v.slip > 0.22 && v.gear > 0 && race.phase !== 'burnout') { g.fillStyle = '#ffd23d'; g.fillText('WHEEL SPIN', x, warnY); }
    else if (Math.abs(v.clutchSlip) > 250 && v.clutchPedal < 0.1 && v.gear > 0) { g.fillStyle = '#ff8a3a'; g.fillText('CLUTCH SLIP', x, warnY); }
    else if (v.knock) { g.fillStyle = '#ff3a2a'; g.fillText('OVER TORQUE', x, warnY); }
  }

  drawCurve(g, x, y, w, h, v) {
    const sp = this.spec, c = sp.curve, s = this.s, max = this.maxRpm, r0 = 1000;
    g.fillStyle = 'rgba(6,8,12,0.62)'; rr(g, x - 8 * s, y - 24 * s, w + 16 * s, h + 40 * s, 10 * s); g.fill();
    const X = rpm => x + w * clamp((rpm - r0) / (max - r0)), Yt = t => y + h - h * t / this.tqMax, Yp = p => y + h - h * p / this.psMax;
    g.strokeStyle = 'rgba(255,255,255,0.1)'; g.lineWidth = 1;
    for (let r = 2000; r < max; r += 1000) { g.beginPath(); g.moveTo(X(r), y); g.lineTo(X(r), y + h); g.stroke(); }
    // 最適シフト点と、シフト後に落ちる回転
    const gi = v.selGear;
    if (gi >= 1 && gi < sp.gears.length) {
      const opt = sp.shiftRpm[gi - 1], land = opt * sp.gears[gi] / sp.gears[gi - 1];
      g.fillStyle = 'rgba(77,255,154,0.14)'; g.fillRect(X(land), y, X(opt) - X(land), h);
      g.strokeStyle = '#4dff9a'; g.lineWidth = 2 * s; g.beginPath(); g.moveTo(X(opt), y); g.lineTo(X(opt), y + h); g.stroke();
      g.setLineDash([4 * s, 4 * s]); g.strokeStyle = 'rgba(77,255,154,0.7)'; g.beginPath(); g.moveTo(X(land), y); g.lineTo(X(land), y + h); g.stroke(); g.setLineDash([]);
      g.fillStyle = '#4dff9a'; g.font = `700 ${10 * s}px ${NUM}`; g.textAlign = 'right';
      g.fillText(`${gi}→${gi + 1}  ${Math.round(opt / 10) * 10}`, X(opt) - 5 * s, y + h - 6 * s);
    }
    const line = (arr, Y, col, lw) => { g.strokeStyle = col; g.lineWidth = lw; g.beginPath(); for (let i = 0; i < c.rpm.length; i += 2) { const px = X(c.rpm[i]), py = Y(arr[i]); if (i === 0) g.moveTo(px, py); else g.lineTo(px, py); } g.stroke(); };
    line(c.ps, Yp, '#59d8ff', 2 * s); line(c.tq, Yt, '#ff9a3d', 2.4 * s);
    // 現在位置
    const rpm = clamp(v.rpm, r0, sp.revLimit), i = clamp(Math.round((rpm - 1000) / 50), 0, c.rpm.length - 1);
    g.strokeStyle = 'rgba(255,255,255,0.8)'; g.lineWidth = 1.5 * s; g.beginPath(); g.moveTo(X(rpm), y); g.lineTo(X(rpm), y + h); g.stroke();
    g.fillStyle = '#ff9a3d'; g.beginPath(); g.arc(X(rpm), Yt(c.tq[i]), 4.5 * s, 0, TAU); g.fill();
    g.fillStyle = '#59d8ff'; g.beginPath(); g.arc(X(rpm), Yp(c.ps[i]), 4.5 * s, 0, TAU); g.fill();
    g.font = `700 ${11 * s}px ${FONT}`; g.textAlign = 'left';
    g.fillStyle = '#ff9a3d'; g.fillText(`トルク ${(c.tq[i] / 9.80665).toFixed(1)} kgf·m`, x, y - 8 * s);
    g.fillStyle = '#59d8ff'; g.textAlign = 'right'; g.fillText(`出力 ${Math.round(c.ps[i])} ps`, x + w, y - 8 * s);
    g.fillStyle = 'rgba(255,255,255,0.5)'; g.font = `600 ${9.5 * s}px ${NUM}`; g.textAlign = 'center';
    for (let r = 2000; r < max; r += 2000) g.fillText(String(r), X(r), y + h + 12 * s);
  }

  drawPopups(g, dt, W, H, s) {
    let y = H * 0.36;
    for (const p of this.pop) p.t += dt;
    this.pop = this.pop.filter(p => p.t < 1.6);
    for (const p of this.pop.slice().reverse()) {
      const a = clamp(p.t / 0.08) * clamp((1.6 - p.t) / 0.4), k = 1 + 0.25 * Math.max(0, 1 - p.t / 0.15);
      g.globalAlpha = a; g.textAlign = 'center';
      g.font = `800 italic ${(p.big ? 44 : 32) * s * k}px ${NUM}, ${FONT}`;
      g.shadowColor = 'rgba(0,0,0,0.8)'; g.shadowBlur = 10 * s; g.fillStyle = p.color; g.fillText(p.text, W / 2, y);
      if (p.sub) { g.font = `600 ${15 * s}px ${FONT}`; g.fillStyle = '#fff'; g.fillText(p.sub, W / 2, y + 24 * s); }
      g.shadowBlur = 0; g.globalAlpha = 1;
      y -= 70 * s;
    }
  }

  hide() { this.visible = false; this.g.setTransform(1, 0, 0, 1, 0, 0); this.g.clearRect(0, 0, this.cv.width, this.cv.height); }
}

function rr(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

/** ダイノ画面用：出力・トルク曲線、各ギアの守備範囲、最適シフト点を1枚に描く。 */
export function drawDyno(canvas, spec, ref) {
  const dpr = Math.min(devicePixelRatio || 1, 2), w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  const padL = 46, padR = 46, padT = 16, padB = 28, pw = w - padL - padR, ph = h - padT - padB;
  const max = Math.ceil((Math.max(spec.revLimit, ref ? ref.revLimit : 0) + 300) / 1000) * 1000;
  const pa = niceAxis(Math.max(spec.peakPs, ref ? ref.peakPs : 0)), ta = niceAxis(Math.max(spec.peakTq, ref ? ref.peakTq : 0) / 9.80665);
  const psMax = pa.max, tqMax = ta.max;
  const X = r => padL + pw * (r - 1000) / (max - 1000), Yp = p => padT + ph - ph * p / psMax, Yt = t => padT + ph - ph * (t / 9.80665) / tqMax;
  g.font = `600 11px ${NUM}`; g.lineWidth = 1;
  for (let r = 1000; r <= max; r += 1000) { g.strokeStyle = 'rgba(255,255,255,0.08)'; g.beginPath(); g.moveTo(X(r), padT); g.lineTo(X(r), padT + ph); g.stroke(); g.fillStyle = 'rgba(255,255,255,0.55)'; g.textAlign = 'center'; g.fillText(String(r), X(r), h - 9); }
  for (let i = 0; i <= pa.n; i++) {
    const y = padT + ph * (1 - i / pa.n); g.strokeStyle = 'rgba(255,255,255,0.08)'; g.beginPath(); g.moveTo(padL, y); g.lineTo(padL + pw, y); g.stroke();
    g.fillStyle = '#59d8ff'; g.textAlign = 'right'; g.fillText(String(Math.round(pa.step * i)), padL - 6, y + 4);
  }
  for (let i = 0; i <= ta.n; i++) { g.fillStyle = '#ff9a3d'; g.textAlign = 'left'; g.fillText(String(Math.round(ta.step * i)), padL + pw + 6, padT + ph * (1 - i / ta.n) + 4); }
  // レッドゾーン
  g.fillStyle = 'rgba(255,50,40,0.12)'; g.fillRect(X(spec.revLimit - 250), padT, X(max) - X(spec.revLimit - 250), ph);
  // シフト点
  // シフト点（同じ回転に重なるものは1本にまとめて表示）
  const groups = [];
  spec.shiftRpm.forEach((r, i) => { const gq = groups.find(q => Math.abs(q.r - r) < 90); if (gq) gq.to = i + 2; else groups.push({ r, from: i + 1, to: i + 2 }); });
  groups.forEach((q, k) => {
    g.strokeStyle = 'rgba(77,255,154,0.55)'; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(X(q.r), padT); g.lineTo(X(q.r), padT + ph); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#4dff9a'; g.textAlign = 'center'; g.font = `700 11px ${NUM}`;
    g.fillText(q.to - q.from > 1 ? `${q.from}速〜${q.to}速` : `${q.from}→${q.to}`, Math.min(X(q.r), padL + pw - 26), padT + ph - 8 - (k % 2) * 13);
  });
  const plot = (s, key, Y, col, lw, dash) => { g.strokeStyle = col; g.lineWidth = lw; g.setLineDash(dash || []); g.beginPath(); s.curve.rpm.forEach((r, i) => { const px = X(r), py = Y(s.curve[key][i]); if (i === 0) g.moveTo(px, py); else g.lineTo(px, py); }); g.stroke(); g.setLineDash([]); };
  if (ref) { plot(ref, 'ps', Yp, 'rgba(89,216,255,0.35)', 1.5, [5, 4]); plot(ref, 'tq', Yt, 'rgba(255,154,61,0.35)', 1.5, [5, 4]); }
  plot(spec, 'ps', Yp, '#59d8ff', 2.5); plot(spec, 'tq', Yt, '#ff9a3d', 2.5);
  const dot = (r, y, col, txt, ty, align) => { g.fillStyle = col; g.beginPath(); g.arc(X(r), y, 4, 0, TAU); g.fill(); g.font = `700 12px ${NUM}`; g.textAlign = align; g.fillText(txt, X(r) + (align === 'right' ? -8 : align === 'left' ? 8 : 0), ty); };
  const yP = Yp(spec.peakPs), yT = Yt(spec.peakTq);
  dot(spec.peakPsRpm, yP, '#59d8ff', `${Math.round(spec.peakPs)} ps / ${spec.peakPsRpm} rpm`, Math.abs(yP - yT) < 30 ? Math.max(yP, yT) + 20 : yP + 18, 'right');
  dot(spec.peakTqRpm, yT, '#ff9a3d', `${(spec.peakTq / 9.80665).toFixed(1)} kgf·m / ${spec.peakTqRpm} rpm`, Math.min(yP, yT) - 10 < padT + 10 ? padT + 12 : Math.min(yP, yT) - 10, 'right');
}

/** ギアチャート：各ギアで「速度に対して回転がどう上がるか」のノコギリ形を描く。 */
export function drawGearChart(canvas, spec) {
  const dpr = Math.min(devicePixelRatio || 1, 2), w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  const padL = 46, padR = 14, padT = 12, padB = 26, pw = w - padL - padR, ph = h - padT - padB;
  const n = spec.gears.length, vmax = Math.ceil(speedAt(spec, n - 1, spec.revLimit) / 50) * 50, rmax = Math.ceil(spec.revLimit / 1000) * 1000;
  const X = v => padL + pw * v / vmax, Y = r => padT + ph - ph * r / rmax;
  g.font = `600 11px ${NUM}`;
  for (let v = 0; v <= vmax; v += 50) { g.strokeStyle = 'rgba(255,255,255,0.08)'; g.beginPath(); g.moveTo(X(v), padT); g.lineTo(X(v), padT + ph); g.stroke(); g.fillStyle = 'rgba(255,255,255,0.55)'; g.textAlign = 'center'; g.fillText(String(v), X(v), h - 8); }
  for (let r = 0; r <= rmax; r += 2000) { g.strokeStyle = 'rgba(255,255,255,0.08)'; g.beginPath(); g.moveTo(padL, Y(r)); g.lineTo(padL + pw, Y(r)); g.stroke(); g.fillStyle = 'rgba(255,255,255,0.55)'; g.textAlign = 'right'; g.fillText(String(r), padL - 6, Y(r) + 4); }
  // パワーバンド（最大出力の90％以上が出る回転域）
  const band = spec.curve.rpm.filter((r, i) => spec.curve.ps[i] >= spec.peakPs * 0.9);
  if (band.length) { g.fillStyle = 'rgba(89,216,255,0.10)'; g.fillRect(padL, Y(band[band.length - 1]), pw, Y(band[0]) - Y(band[band.length - 1])); g.fillStyle = 'rgba(89,216,255,0.7)'; g.textAlign = 'right'; g.fillText('パワーバンド', padL + pw - 4, Y(band[band.length - 1]) + 12); }
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const up = i < n - 1 ? spec.shiftRpm[i] : spec.revLimit, v1 = speedAt(spec, i, up), r0 = i === 0 ? 0 : spec.shiftRpm[i - 1] * spec.gears[i] / spec.gears[i - 1];
    g.strokeStyle = `hsl(${30 + i * 32}, 90%, 62%)`; g.lineWidth = 2.5;
    g.beginPath(); g.moveTo(X(prev), Y(r0)); g.lineTo(X(v1), Y(up)); g.stroke();
    if (i < n - 1) { g.setLineDash([3, 3]); g.lineWidth = 1.2; g.beginPath(); g.moveTo(X(v1), Y(up)); g.lineTo(X(v1), Y(up * spec.gears[i + 1] / spec.gears[i])); g.stroke(); g.setLineDash([]); }
    g.fillStyle = g.strokeStyle; g.textAlign = 'center'; g.font = `800 12px ${NUM}`; g.fillText(String(i + 1), X((prev + v1) / 2), Y((r0 + up) / 2) - 8);
    prev = v1;
  }
  g.fillStyle = 'rgba(255,255,255,0.5)'; g.font = `600 10px ${NUM}`; g.textAlign = 'right'; g.fillText('km/h', padL + pw, padT + ph - 4);
}

function niceAxis(v) { const st = v > 700 ? 200 : v > 320 ? 100 : v > 130 ? 50 : v > 60 ? 20 : v > 25 ? 10 : 5; const n = Math.ceil(v * 1.12 / st); return { max: n * st, step: st, n }; }
