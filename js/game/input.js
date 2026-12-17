// NIGHT SHIFT 400 — 入力（キーボード／ゲームパッド／タッチ）
//
// 操作は「アクセル」「クラッチ」「シフトアップ／ダウン」「NOS」「準備OK」の6つだけ。
// キーボードは踏む・離すしかないので、アクセルとクラッチには少しだけ追従の遅れを付けて足の動きに近づける。

const KEYMAP = {
  throttle: ['ArrowUp', 'KeyW', 'Space'],
  clutch: ['ShiftLeft', 'ShiftRight', 'KeyC'],
  half: ['KeyX'],
  up: ['KeyD', 'ArrowRight', 'KeyE'],
  down: ['KeyA', 'ArrowLeft', 'KeyQ'],
  nos: ['KeyN', 'KeyF'],
  ready: ['Enter'],
  cam: ['KeyV'],
  pause: ['Escape', 'KeyP'],
};
const CODE2ACT = {};
for (const [a, codes] of Object.entries(KEYMAP)) for (const c of codes) CODE2ACT[c] = a;

export class Input {
  constructor() {
    this.held = {}; this.touch = { throttle: 0, clutch: 0, nos: false };
    this.throttle = 0; this.clutch = 0; this.nos = false;
    this.queue = [];                  // 'up' | 'down' | 'ready' | 'cam' | 'pause'
    this.enabled = false; this.padPrev = {};
    this.usedTouch = false;
    addEventListener('keydown', e => this.onKey(e, true));
    addEventListener('keyup', e => this.onKey(e, false));
    addEventListener('blur', () => { this.held = {}; });
  }

  onKey(e, down) {
    const act = CODE2ACT[e.code];
    if (!act || !this.enabled) return;
    if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    e.preventDefault();
    if (down && !e.repeat && ['up', 'down', 'ready', 'cam', 'pause'].includes(act)) this.queue.push(act);
    this.held[act] = down;
  }

  press(act) { this.queue.push(act); }
  drain() { const q = this.queue; this.queue = []; return q; }
  reset() { this.held = {}; this.touch = { throttle: 0, clutch: 0, nos: false }; this.throttle = 0; this.clutch = 0; this.queue = []; }

  /** 毎フレーム呼ぶ。throttle / clutch を 0..1 で更新する。 */
  update(dt) {
    let th = this.held.throttle ? 1 : 0, cl = this.held.clutch ? 1 : this.held.half ? (this.halfPoint ?? 0.5) : 0, nos = !!this.held.nos, analog = false;
    let pads = [];
    try { pads = (navigator.getGamepads && navigator.getGamepads()) || []; } catch { /* 埋め込み先でゲームパッドが禁止されている */ }
    for (const p of pads) {
      if (!p || !p.connected) continue;
      const b = i => (p.buttons[i] ? p.buttons[i].value : 0), pr = this.padPrev[p.index] || {};
      const rt = b(7), lt = b(6);
      if (rt > 0.03 || lt > 0.03) analog = true;
      th = Math.max(th, rt); cl = Math.max(cl, lt); nos = nos || b(1) > 0.5 || b(3) > 0.5;
      const edge = (i, act) => { const d = b(i) > 0.5; if (d && !pr[i] && this.enabled) this.queue.push(act); pr[i] = d; };
      edge(0, 'up'); edge(5, 'up'); edge(2, 'down'); edge(4, 'down'); edge(9, 'ready'); edge(8, 'cam');
      this.padPrev[p.index] = pr;
    }
    if (this.touch.throttle > 0 || this.touch.clutch > 0) analog = true;
    th = Math.max(th, this.touch.throttle); cl = Math.max(cl, this.touch.clutch); nos = nos || this.touch.nos;
    if (analog) { this.throttle = th; this.clutch = cl; }
    else {
      // キーボード：踏み込み 0.09 秒、戻し 0.07 秒。クラッチは離す側を少しゆっくりに（0.16 秒）
      this.throttle += Math.sign(th - this.throttle) * Math.min(Math.abs(th - this.throttle), dt * (th > this.throttle ? 11 : 14));
      this.clutch += Math.sign(cl - this.clutch) * Math.min(Math.abs(cl - this.clutch), dt * (cl > this.clutch ? 14 : 6));
    }
    this.nos = nos;
  }

  /** タッチ用の操作パネルを作る。real = クラッチペダルを出すかどうか。 */
  buildTouch(root, real) {
    root.innerHTML = '';
    const mk = (cls, label) => { const d = document.createElement('div'); d.className = 'tbtn ' + cls; d.innerHTML = label; root.appendChild(d); return d; };
    const pedal = (el, key) => {
      const set = e => {
        const r = el.getBoundingClientRect(), t = [...e.touches].find(t => t.target === el || el.contains(t.target));
        this.touch[key] = t ? Math.min(1, Math.max(0.15, 1 - (t.clientY - r.top) / r.height + 0.12)) : 0;
        el.style.setProperty('--v', this.touch[key]);
      };
      for (const ev of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) el.addEventListener(ev, e => { e.preventDefault(); this.usedTouch = true; set(e); }, { passive: false });
    };
    const tap = (el, fn, hold) => {
      el.addEventListener('touchstart', e => { e.preventDefault(); this.usedTouch = true; el.classList.add('on'); fn(true); }, { passive: false });
      const end = e => { e.preventDefault(); el.classList.remove('on'); if (hold) fn(false); };
      el.addEventListener('touchend', end, { passive: false }); el.addEventListener('touchcancel', end, { passive: false });
    };
    pedal(mk('gas', '<b>アクセル</b>'), 'throttle');
    if (real) pedal(mk('clutch', '<b>クラッチ</b>'), 'clutch');
    tap(mk('up', '▲<small>UP</small>'), d => d && this.queue.push('up'));
    tap(mk('down', '▼<small>DOWN</small>'), d => d && this.queue.push('down'));
    tap(mk('nos', 'NOS'), d => { this.touch.nos = d; }, true);
    tap(mk('ready', '準備OK'), d => d && this.queue.push('ready'));
    tap(mk('cam', '視点'), d => d && this.queue.push('cam'));
    tap(mk('pause', 'Ⅱ'), d => d && this.queue.push('pause'));
  }
}
