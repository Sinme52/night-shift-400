// NIGHT SHIFT 400 — 音（すべて WebAudio で合成。音声ファイルは使わない）
//
// エンジン音は「爆発の周波数（回転数×気筒数÷2）」のノコギリ波と、その分数次の波を重ねて作る。
// 気筒配列ごとに重ね方を変えると、直4・直6・V8・ロータリーの違いが出る。

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));

/** エンジン形式ごとの音色。f = 爆発周波数に掛ける倍率、g = 音量。 */
const VOICES = {
  I3: { fire: 3 / 120, parts: [[1, 'sawtooth', 0.55], [0.5, 'sawtooth', 0.30], [2, 'square', 0.16], [1 / 3, 'sine', 0.3]], lp: [260, 0.62], res: 210, drive: 1.6 },
  I4: { fire: 4 / 120, parts: [[1, 'sawtooth', 0.6], [0.5, 'sawtooth', 0.2], [2, 'square', 0.2], [0.25, 'sine', 0.25]], lp: [280, 0.66], res: 240, drive: 1.8 },
  I6: { fire: 6 / 120, parts: [[1, 'sawtooth', 0.5], [0.5, 'sawtooth', 0.3], [1 / 3, 'sawtooth', 0.26], [2, 'triangle', 0.14]], lp: [240, 0.52], res: 180, drive: 1.3 },
  V6: { fire: 6 / 120, parts: [[1, 'sawtooth', 0.5], [0.5, 'sawtooth', 0.36], [1 / 3, 'square', 0.14], [2, 'sawtooth', 0.14]], lp: [260, 0.6], res: 230, drive: 1.6 },
  V8: { fire: 8 / 120, parts: [[1, 'sawtooth', 0.4], [0.5, 'sawtooth', 0.5], [0.25, 'sawtooth', 0.5], [0.75, 'square', 0.16]], lp: [200, 0.42], res: 120, drive: 2.2 },
  F6: { fire: 6 / 120, parts: [[1, 'sawtooth', 0.5], [0.5, 'square', 0.26], [1.5, 'sawtooth', 0.2], [1 / 3, 'sine', 0.3]], lp: [300, 0.64], res: 300, drive: 1.9 },
  RE: { fire: 2 / 60, parts: [[1, 'square', 0.5], [2, 'sawtooth', 0.34], [0.5, 'sawtooth', 0.22], [3, 'square', 0.1]], lp: [340, 0.8], res: 420, drive: 2.4 },
};

function noiseBuffer(ctx, sec = 2) {
  const b = ctx.createBuffer(1, ctx.sampleRate * sec, ctx.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

function driveCurve(k) {
  const n = 512, c = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(x * k) / Math.tanh(k); }
  return c;
}

class EngineVoice {
  constructor(audio, engine, exhaustStage = 0, turbo = false) {
    const ctx = this.ctx = audio.ctx;
    this.v = VOICES[engine.type] || VOICES.I4;
    this.turbo = turbo; this.ex = exhaustStage;
    this.out = ctx.createGain(); this.out.gain.value = 0;
    this.pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    this.mix = ctx.createGain(); this.mix.gain.value = 0.5;
    this.shaper = ctx.createWaveShaper(); this.shaper.curve = driveCurve(this.v.drive + exhaustStage * 0.5); this.shaper.oversample = '2x';
    this.lp = ctx.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.Q.value = 0.8;
    this.peak = ctx.createBiquadFilter(); this.peak.type = 'peaking'; this.peak.frequency.value = this.v.res; this.peak.Q.value = 1.6; this.peak.gain.value = 7 + exhaustStage * 2;
    this.cut = ctx.createGain();
    // レブリミッターの「バババ」：矩形波で音量を刻む
    this.cutOsc = ctx.createOscillator(); this.cutOsc.type = 'square'; this.cutOsc.frequency.value = 23;
    this.cutDepth = ctx.createGain(); this.cutDepth.gain.value = 0;
    this.cutOsc.connect(this.cutDepth); this.cutDepth.connect(this.cut.gain); this.cutOsc.start();
    this.oscs = this.v.parts.map(([mul, type, g]) => {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = 30;
      const gn = ctx.createGain(); gn.gain.value = g;
      o.connect(gn); gn.connect(this.mix); o.start();
      return { o, mul, gn, g };
    });
    // 回転のムラ（アイドリングのばらつき）
    this.jit = ctx.createOscillator(); this.jit.frequency.value = 7.3; this.jitG = ctx.createGain(); this.jitG.gain.value = 6;
    this.jit.connect(this.jitG); for (const p of this.oscs) this.jitG.connect(p.o.detune); this.jit.start();
    // 吸気・排気のザラつき
    this.noise = ctx.createBufferSource(); this.noise.buffer = audio.noiseBuf; this.noise.loop = true;
    this.nbp = ctx.createBiquadFilter(); this.nbp.type = 'bandpass'; this.nbp.Q.value = 0.9;
    this.ng = ctx.createGain(); this.ng.gain.value = 0;
    this.noise.connect(this.nbp); this.nbp.connect(this.ng); this.noise.start();
    this.mix.connect(this.shaper); this.shaper.connect(this.lp); this.lp.connect(this.peak); this.peak.connect(this.cut); this.ng.connect(this.cut);
    // ターボの笛
    if (turbo) {
      this.wh = ctx.createOscillator(); this.wh.type = 'sine'; this.whG = ctx.createGain(); this.whG.gain.value = 0;
      this.wh.connect(this.whG); this.whG.connect(this.cut); this.wh.start();
    }
    if (this.pan) { this.cut.connect(this.pan); this.pan.connect(this.out); } else this.cut.connect(this.out);
    this.out.connect(audio.sfxBus);
  }

  /** s: { rpm, load, throttle, boost, cut, dead }、vol: 0..1、pan: -1..1、muffle: 0..1（遠いほど籠もる） */
  update(s, vol = 1, pan = 0, muffle = 0) {
    const t = this.ctx.currentTime, v = this.v, tc = 0.035;
    const rpm = Math.max(300, s.rpm), f = rpm * v.fire;
    for (const p of this.oscs) p.o.frequency.setTargetAtTime(f * p.mul, t, tc);
    const load = clamp(s.load * 0.75 + s.throttle * 0.25);
    const open = v.lp[0] + rpm * v.lp[1] * (0.35 + 0.65 * load) * (1 + this.ex * 0.18);
    this.lp.frequency.setTargetAtTime(Math.min(9000, open) * (1 - 0.7 * muffle), t, tc);
    this.mix.gain.setTargetAtTime(0.32 + 0.5 * load, t, tc);
    this.jitG.gain.setTargetAtTime(rpm < 1600 ? 14 : 4, t, 0.2);
    this.nbp.frequency.setTargetAtTime(500 + rpm * 0.22, t, tc);
    this.ng.gain.setTargetAtTime((0.02 + 0.16 * load * load) * (1 + this.ex * 0.3) * (1 - muffle), t, tc);
    this.cutDepth.gain.setTargetAtTime(s.cut ? 0.42 : 0, t, 0.01);
    this.cut.gain.setTargetAtTime(s.cut ? 0.55 : 1, t, 0.01);
    if (this.wh) {
      const b = clamp(s.boost / 1.6);
      this.wh.frequency.setTargetAtTime(1800 + rpm * 0.35 + b * 2600, t, 0.08);
      this.whG.gain.setTargetAtTime(b * b * 0.05 * (0.4 + 0.6 * s.throttle) * (1 - muffle), t, 0.06);
    }
    const g = s.dead ? 0 : (0.2 + 0.5 * load + 0.2 * clamp(rpm / 8000)) * vol;
    this.out.gain.setTargetAtTime(g, t, 0.05);
    if (this.pan) this.pan.pan.setTargetAtTime(pan, t, 0.08);
  }

  stop() {
    const t = this.ctx.currentTime;
    this.out.gain.setTargetAtTime(0, t, 0.08);
    setTimeout(() => {
      try { for (const p of this.oscs) p.o.stop(); this.cutOsc.stop(); this.jit.stop(); this.noise.stop(); if (this.wh) this.wh.stop(); this.out.disconnect(); } catch { /* すでに止まっている */ }
    }, 400);
  }
}

export class GameAudio {
  constructor() { this.ctx = null; this.volume = 0.8; this.voices = []; this.musicOn = false; }

  /** ブラウザの制約で、音はユーザーの最初の操作のあとにしか出せない。 */
  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.noiseBuf = noiseBuffer(ctx);
    this.master = ctx.createGain(); this.master.gain.value = this.volume;
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 5; comp.attack.value = 0.004; comp.release.value = 0.18;
    this.master.connect(comp); comp.connect(ctx.destination);
    this.sfxBus = ctx.createGain(); this.sfxBus.connect(this.master);
    this.musicBus = ctx.createGain(); this.musicBus.gain.value = 0; this.musicBus.connect(this.master);
    // 常時鳴らしておく環境音（音量 0 で待機）
    const loopNoise = (type, freq, q) => {
      const src = ctx.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
      const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain(); g.gain.value = 0;
      src.connect(f); f.connect(g); g.connect(this.sfxBus); src.start();
      return { f, g };
    };
    this.squeal = loopNoise('bandpass', 950, 9);
    this.squeal2 = loopNoise('bandpass', 1450, 12);
    this.wind = loopNoise('lowpass', 400, 0.5);
    this.rain = loopNoise('highpass', 2600, 0.5);
    this.amb = loopNoise('lowpass', 160, 0.7);
    if (this.musicOn) this.startMusic();
  }

  setVolume(v) { this.volume = v; if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05); }

  // ------------------------------------------------------------ レース

  startRace(playerCar, playerTune, rivalCar, rivalTune, cond) {
    if (!this.ctx) return;
    this.endRace();
    const mk = (car, tune) => new EngineVoice(this, car.engine, tune.exhaust || 0, car.engine.aspiration === 'T' || (tune.turbo || 0) > 0);
    this.voices = [mk(playerCar, playerTune)];
    if (rivalCar) this.voices.push(mk(rivalCar, rivalTune || {}));
    const t = this.ctx.currentTime;
    this.rain.g.gain.setTargetAtTime(cond === 'wet' ? 0.07 : cond === 'damp' ? 0.02 : 0, t, 0.5);
    this.amb.g.gain.setTargetAtTime(0.1, t, 0.5);
  }

  /** p / r: Vehicle、dx: ライバルとの前後差 [m]、lane: 自車のレーン（±1） */
  updateRace(p, r, dx, lane, inCar) {
    if (!this.ctx || !this.voices.length) return;
    const st = v => ({ rpm: v.rpm, load: v.stalled ? 0 : v.load, throttle: v.throttle, boost: v.boost, cut: (v.limCut || v.lcCut) && v.throttle > 0.3, dead: v.stalled || v.blown });
    this.voices[0].update(st(p), inCar ? 0.9 : 1, 0, inCar ? 0.25 : 0);
    if (r && this.voices[1]) {
      const d = Math.abs(dx);
      this.voices[1].update(st(r), 0.9 / (1 + d / 9), clamp(-lane * 0.7 + clamp(dx / 30, -0.3, 0.3), -1, 1), clamp(d / 60, 0, 0.8));
    }
    const t = this.ctx.currentTime;
    const sl = clamp((Math.abs(p.slipSpeed) - 1.2) / 9) * (p.gear > 0 ? 1 : 0);
    this.squeal.g.gain.setTargetAtTime(sl * 0.2, t, 0.05); this.squeal2.g.gain.setTargetAtTime(sl * 0.1, t, 0.05);
    this.squeal.f.frequency.setTargetAtTime(820 + sl * 260, t, 0.1);
    const w = clamp(p.v / 75);
    this.wind.g.gain.setTargetAtTime(w * w * 0.32, t, 0.1); this.wind.f.frequency.setTargetAtTime(300 + p.v * 14, t, 0.1);
  }

  endRace() {
    for (const v of this.voices) v.stop();
    this.voices = [];
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const n of [this.squeal, this.squeal2, this.wind, this.rain, this.amb]) n.g.gain.setTargetAtTime(0, t, 0.1);
  }

  // ------------------------------------------------------------ 効果音

  burst(o) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime + (o.delay || 0);
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = o.type || 'bandpass'; f.Q.value = o.q ?? 1;
    f.frequency.setValueAtTime(o.f0, t); if (o.f1) f.frequency.exponentialRampToValueAtTime(o.f1, t + o.dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(o.gain, t + (o.attack ?? 0.004)); g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    src.connect(f); f.connect(g); g.connect(this.sfxBus);
    src.start(t, Math.random()); src.stop(t + o.dur + 0.05);
  }

  tone(o) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime + (o.delay || 0);
    const osc = ctx.createOscillator(); osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(o.f0, t); if (o.f1) osc.frequency.exponentialRampToValueAtTime(o.f1, t + o.dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(o.gain, t + (o.attack ?? 0.005)); g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    osc.connect(g); g.connect(o.music ? this.musicBus : this.sfxBus); osc.start(t); osc.stop(t + o.dur + 0.05);
  }

  sfx(name, k = 1) {
    if (!this.ctx) return;
    switch (name) {
      case 'shift': this.burst({ f0: 1800, f1: 500, dur: 0.06, gain: 0.25, q: 2 }); this.tone({ f0: 140, f1: 70, dur: 0.07, gain: 0.25, type: 'triangle' }); break;
      case 'grind': for (let i = 0; i < 5; i++) this.burst({ f0: 2400 + i * 200, dur: 0.05, gain: 0.3, q: 6, delay: i * 0.045 }); break;
      case 'backfire': this.burst({ type: 'lowpass', f0: 1400, f1: 180, dur: 0.16, gain: 0.55 * k }); this.tone({ f0: 110, f1: 45, dur: 0.14, gain: 0.4 * k, type: 'square' }); break;
      case 'bov': this.burst({ f0: 4200, f1: 1500, dur: 0.34, gain: 0.2 * k, q: 1.4, attack: 0.02 }); break;
      case 'blown': this.burst({ type: 'lowpass', f0: 900, f1: 80, dur: 1.2, gain: 0.8 }); this.tone({ f0: 90, f1: 28, dur: 0.9, gain: 0.5, type: 'sawtooth' }); for (let i = 0; i < 6; i++) this.burst({ f0: 3000, dur: 0.05, gain: 0.3, q: 5, delay: 0.1 + i * 0.08 }); break;
      case 'stall': this.tone({ f0: 60, f1: 25, dur: 0.4, gain: 0.3, type: 'sawtooth' }); break;
      case 'beep': this.tone({ f0: 440, dur: 0.16, gain: 0.22, type: 'square' }); break;
      case 'go': this.tone({ f0: 880, dur: 0.5, gain: 0.26, type: 'square' }); break;
      case 'foul': this.tone({ f0: 160, dur: 0.6, gain: 0.3, type: 'sawtooth' }); this.tone({ f0: 151, dur: 0.6, gain: 0.3, type: 'sawtooth' }); break;
      case 'perfect': this.tone({ f0: 1320, dur: 0.1, gain: 0.12 }); this.tone({ f0: 1980, dur: 0.16, gain: 0.1, delay: 0.06 }); break;
      case 'good': this.tone({ f0: 990, dur: 0.1, gain: 0.08 }); break;
      case 'click': this.tone({ f0: 620, f1: 420, dur: 0.05, gain: 0.1, type: 'triangle' }); break;
      case 'hover': this.tone({ f0: 900, dur: 0.025, gain: 0.03, type: 'triangle' }); break;
      case 'page': this.burst({ f0: 2600, f1: 900, dur: 0.12, gain: 0.06, q: 0.8 }); break;
      case 'buy': this.burst({ f0: 3500, dur: 0.06, gain: 0.2, q: 3 }); this.tone({ f0: 660, dur: 0.1, gain: 0.12, delay: 0.05 }); this.tone({ f0: 990, dur: 0.2, gain: 0.12, delay: 0.13 }); break;
      case 'wrench': for (let i = 0; i < 4; i++) this.burst({ f0: 2600, dur: 0.035, gain: 0.22, q: 8, delay: i * 0.07 }); break;
      case 'error': this.tone({ f0: 200, dur: 0.14, gain: 0.16, type: 'square' }); break;
      case 'win': [523, 659, 784, 1047].forEach((f, i) => this.tone({ f0: f, dur: 0.5, gain: 0.12, delay: i * 0.11, type: 'triangle' })); break;
      case 'lose': [392, 330, 262].forEach((f, i) => this.tone({ f0: f, dur: 0.5, gain: 0.1, delay: i * 0.16, type: 'triangle' })); break;
    }
  }

  // ------------------------------------------------------------ BGM（ガレージ用の静かなシンセ）

  setMusic(on) {
    this.musicOn = on;
    if (!this.ctx) return;
    this.musicBus.gain.setTargetAtTime(on ? 0.5 : 0, this.ctx.currentTime, on ? 0.8 : 0.25);
    if (on) this.startMusic();
  }

  startMusic() {
    if (this.musicTimer || !this.ctx) return;
    const ctx = this.ctx;
    const prog = [[57, 60, 64, 67], [53, 57, 60, 64], [48, 55, 60, 64], [55, 59, 62, 67]];       // Am7 / Fmaj7 / C / G
    const hz = m => 440 * Math.pow(2, (m - 69) / 12);
    const beat = 60 / 84;
    let next = ctx.currentTime + 0.1, step = 0;
    const lpPad = ctx.createBiquadFilter(); lpPad.type = 'lowpass'; lpPad.frequency.value = 900; lpPad.Q.value = 0.6; lpPad.connect(this.musicBus);
    const tick = () => {
      if (!this.musicOn) return;
      while (next < ctx.currentTime + 0.4) {
        const bar = Math.floor(step / 8) % prog.length, ch = prog[bar], s = step % 8;
        if (s === 0) {
          for (const m of ch) for (const det of [-6, 6]) {
            const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = hz(m); o.detune.value = det;
            const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, next); g.gain.linearRampToValueAtTime(0.035, next + 1.2); g.gain.linearRampToValueAtTime(0.0001, next + beat * 4.2);
            o.connect(g); g.connect(lpPad); o.start(next); o.stop(next + beat * 4.3);
          }
        }
        if (s % 2 === 0) {
          const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = hz(ch[0] - 24);
          const g = ctx.createGain(); g.gain.setValueAtTime(0.16, next); g.gain.exponentialRampToValueAtTime(0.0001, next + beat * 0.9);
          o.connect(g); g.connect(this.musicBus); o.start(next); o.stop(next + beat);
        }
        if ((step * 7) % 5 < 2) {
          const m = ch[(step * 3) % ch.length] + 12;
          const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = hz(m);
          const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, next); g.gain.linearRampToValueAtTime(0.045, next + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, next + beat * 1.4);
          o.connect(g); g.connect(this.musicBus); o.start(next); o.stop(next + beat * 1.5);
        }
        next += beat / 2; step++;
      }
    };
    this.musicTimer = setInterval(tick, 120);
  }
}
