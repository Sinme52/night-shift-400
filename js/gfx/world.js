// NIGHT SHIFT 400 — 13号埠頭（レースの舞台）
//
// 座標系: x = 進行方向, y = 上, z = 右。スタートライン x = 0、ゴール x = 400。
// レイヤー: 0 = 背景・小物, 1 = 車, 2 = 地面（路面反射の描画からは外す）, 3 = 環境マップ専用の床

import * as THREE from 'three';
import { LAMP, LAMP_GLSL, lampUniforms, applyLampField } from './lighting.js';
import { buildCar } from './carModel.js';
import { CARS } from '../data/cars.js';
import { mulberry32 } from '../sim/driver.js';

export const LANE_Z = 1.9;
export const FOG_COLOR = new THREE.Color(0x0a0c12);
const ROAD_HALF = 7.5, X0 = -140, X1 = 1000;

// ------------------------------------------------------------------ テクスチャ

function canvasTex(w, h, draw, opts = {}) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (opts.repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  if (opts.srgb !== false) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = opts.aniso ?? 8;
  return t;
}

/** タイル可能なノイズ（R: 細かい粒, G: 中くらいのムラ, B: 大きな水たまり用）。 */
function noiseTexture() {
  const N = 256, rnd = mulberry32(99);
  const layer = (cells) => {
    const g = new Float32Array(cells * cells);
    for (let i = 0; i < g.length; i++) g[i] = rnd();
    const out = new Float32Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const fx = x / N * cells, fy = y / N * cells;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const a = g[(y0 % cells) * cells + (x0 % cells)], b = g[(y0 % cells) * cells + ((x0 + 1) % cells)];
      const c = g[((y0 + 1) % cells) * cells + (x0 % cells)], d = g[((y0 + 1) % cells) * cells + ((x0 + 1) % cells)];
      out[y * N + x] = a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    }
    return out;
  };
  const fbm = (base) => {
    const o = new Float32Array(N * N);
    let amp = 0.5, tot = 0;
    for (let oct = 0; oct < 4; oct++) { const l = layer(base << oct); for (let i = 0; i < o.length; i++) o[i] += l[i] * amp; tot += amp; amp *= 0.5; }
    for (let i = 0; i < o.length; i++) o[i] /= tot;
    return o;
  };
  const r = fbm(32), g = fbm(8), b = fbm(4);
  const data = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    data[i * 4] = Math.min(255, (r[i] * 0.7 + rnd() * 0.3) * 255);
    data[i * 4 + 1] = g[i] * 255; data[i * 4 + 2] = b[i] * 255; data[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}

function glowTexture() {
  return canvasTex(128, 128, (g) => {
    const img = g.createImageData(128, 128);
    for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
      const d = Math.hypot(x - 63.5, y - 63.5) / 64;
      const v = d >= 1 ? 0 : (Math.exp(-d * d * 60) + 0.16 * Math.exp(-d * d * 9) + 0.035 * Math.pow(1 - d, 2));
      const i = (y * 128 + x) * 4; img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.min(255, v * 255); img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  }, { srgb: false });
}

function containerTexture() {
  return canvasTex(512, 256, (g, w, h) => {
    g.fillStyle = '#d8d8d8'; g.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 16) {
      const gr = g.createLinearGradient(x, 0, x + 16, 0);
      gr.addColorStop(0, '#9a9a9a'); gr.addColorStop(0.35, '#f4f4f4'); gr.addColorStop(0.7, '#cfcfcf'); gr.addColorStop(1, '#8c8c8c');
      g.fillStyle = gr; g.fillRect(x, 10, 16, h - 20);
    }
    g.fillStyle = '#bdbdbd'; g.fillRect(0, 0, w, 10); g.fillRect(0, h - 10, w, 10);
    const rnd = mulberry32(5);
    for (let i = 0; i < 260; i++) {
      g.fillStyle = `rgba(${40 + rnd() * 50 | 0},${25 + rnd() * 25 | 0},${10 + rnd() * 10 | 0},${0.04 + rnd() * 0.12})`;
      const x = rnd() * w, y = rnd() * h;
      g.fillRect(x, y, 2 + rnd() * 5, 8 + rnd() * 60);
    }
    g.fillStyle = 'rgba(255,255,255,0.75)'; g.font = 'bold 30px sans-serif';
    g.fillText('YONAGI LINE', 28, 74);
    g.font = 'bold 16px monospace'; g.fillText('YNGU 400413 7', 330, 40); g.fillText('45G1', 440, 62);
  });
}

function skylineTexture(seed, withBridge) {
  return canvasTex(2048, 256, (g, w, h) => {
    const rnd = mulberry32(seed);
    g.clearRect(0, 0, w, h);
    const haze = g.createLinearGradient(0, h * 0.2, 0, h);
    haze.addColorStop(0, 'rgba(120,70,40,0)'); haze.addColorStop(1, 'rgba(150,85,45,0.55)');
    g.fillStyle = haze; g.fillRect(0, 0, w, h);
    for (let layer = 0; layer < 3; layer++) {
      let x = 0;
      while (x < w) {
        const bw = 14 + rnd() * 40, bh = (20 + rnd() * rnd() * 170) * (0.55 + layer * 0.25);
        const dark = 6 + layer * 5;
        g.fillStyle = `rgb(${dark},${dark + 2},${dark + 6})`;
        g.fillRect(x, h - bh, bw, bh);
        const lit = rnd() * 0.5 + 0.12;
        for (let wy = h - bh + 4; wy < h - 4; wy += 5) for (let wx = x + 2; wx < x + bw - 2; wx += 4) {
          if (rnd() < lit) {
            const c = rnd();
            g.fillStyle = c < 0.6 ? 'rgba(255,214,150,0.9)' : c < 0.85 ? 'rgba(210,235,255,0.9)' : 'rgba(255,170,90,0.9)';
            g.fillRect(wx, wy, 2, 2.4);
          }
        }
        if (bh > 120 && rnd() < 0.7) { g.fillStyle = 'rgba(255,40,30,1)'; g.fillRect(x + bw / 2 - 1.5, h - bh - 4, 3, 3); }
        x += bw + rnd() * 6;
      }
    }
    if (withBridge) {
      g.strokeStyle = 'rgba(255,230,190,0.9)'; g.lineWidth = 1.4;
      const y0 = h - 62, t1 = 520, t2 = 1120;
      g.fillStyle = 'rgb(14,16,22)'; g.fillRect(180, y0, 1300, 5);
      for (const tx of [t1, t2]) g.fillRect(tx - 5, y0 - 120, 10, 190);
      g.beginPath();
      for (let x = 180; x <= 1480; x += 6) {
        let y;
        if (x < t1) y = y0 - 120 * Math.pow((x - 180) / (t1 - 180), 2);
        else if (x < t2) { const u = (x - t1) / (t2 - t1) * 2 - 1; y = y0 - 8 - 112 * u * u; }
        else y = y0 - 120 * Math.pow((1480 - x) / (1480 - t2), 2);
        if (x === 180) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
      for (let x = 184; x < 1480; x += 9) { g.fillStyle = 'rgba(255,225,170,1)'; g.fillRect(x, y0 - 2, 2, 2); }
      for (const tx of [t1, t2]) { g.fillStyle = 'rgba(255,40,30,1)'; g.fillRect(tx - 2, y0 - 126, 4, 4); }
    }
  }, { aniso: 4 });
}

function signTexture(text, sub) {
  return canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#b9a47c'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 40; i++) { g.fillStyle = `rgba(60,40,20,${Math.random() * 0.08})`; g.fillRect(0, Math.random() * h, w, 2 + Math.random() * 5); }
    g.fillStyle = '#e8281c'; g.font = 'bold 130px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, w / 2, h / 2 - 10);
    if (sub) { g.fillStyle = '#111'; g.font = 'bold 34px sans-serif'; g.fillText(sub, w / 2, h - 34); }
  });
}

// ------------------------------------------------------------------ 路面

function makeRoadMaterial(noise) {
  return new THREE.ShaderMaterial({
    uniforms: {
      tNoise: { value: noise }, tRefl: { value: null }, uReflMatrix: { value: new THREE.Matrix4() },
      uReflOn: { value: 1 }, uWet: { value: 0.35 }, uTime: { value: 0 },
      uFogColor: { value: FOG_COLOR }, uFogDensity: { value: 0.0022 },
      uHead: { value: [new THREE.Vector4(), new THREE.Vector4()] },
      uFlash: { value: new THREE.Vector4(0, 0, 0, 0) },
      uAmbient: { value: new THREE.Color(0.010, 0.013, 0.022) },
      ...lampUniforms,
    },
    vertexShader: /* glsl */`
      uniform mat4 uReflMatrix;
      varying vec3 vW; varying vec4 vRefl;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vW = wp.xyz; vRefl = uReflMatrix * wp;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D tNoise; uniform sampler2D tRefl;
      uniform float uReflOn, uWet, uTime, uFogDensity;
      uniform vec3 uFogColor, uAmbient;
      uniform vec4 uHead[2]; uniform vec4 uFlash;
      varying vec3 vW; varying vec4 vRefl;
      ${LAMP_GLSL}
      float band(float v, float c, float w) { return 1.0 - smoothstep(w * 0.8, w, abs(v - c)); }
      void main() {
        float x = vW.x, z = vW.z;
        vec3 nA = texture2D(tNoise, vW.xz * 0.37).rgb;
        vec3 nB = texture2D(tNoise, vW.xz * 0.043 + 0.37).rgb;
        vec3 nC = texture2D(tNoise, vW.xz * 0.0071 + 0.11).rgb;
        float grain = nA.r;
        // --- アスファルト
        vec3 albedo = vec3(mix(0.030, 0.075, grain)) * (0.75 + 0.5 * nB.g) * vec3(1.0, 0.98, 0.95);
        float patchy = smoothstep(0.55, 0.62, nC.g);
        albedo *= mix(1.0, 0.72, patchy);                       // 補修跡
        // --- ペイント（かすれあり）
        float wear = smoothstep(0.25, 0.6, nB.r * 0.6 + grain * 0.5);
        float inLane = step(abs(z), 3.82);
        float paint = 0.0;
        paint = max(paint, band(abs(z), 3.75, 0.075) * wear);
        paint = max(paint, band(z, 0.0, 0.06) * step(mod(x + 2.5, 10.0), 5.0) * wear);
        vec3 paintCol = vec3(0.50, 0.50, 0.47);
        // スタートライン（スプレーの手描き）とゴールのチェッカー
        float spray = smoothstep(0.30, 0.55, nA.g + nB.r * 0.4);
        float start = band(x, 0.0, 0.16 + 0.05 * nB.b) * inLane * spray;
        paint = max(paint, start);
        float fin = step(400.0, x) * step(x, 401.5) * inLane;
        float chk = mod(floor(x * 2.0) + floor((z + 20.0) * 2.0), 2.0);
        paint = max(paint, fin * chk * spray);
        float mk = (band(x, 100.0, 0.07) + band(x, 200.0, 0.07) + band(x, 300.0, 0.07)) * inLane * spray;
        vec3 col = mix(albedo, paintCol, clamp(paint, 0.0, 1.0));
        col = mix(col, vec3(0.55, 0.42, 0.06), clamp(mk, 0.0, 1.0) * 0.9);
        // --- タイヤ痕
        float tr = 0.0;
        for (int i = 0; i < 2; i++) {
          float zl = i == 0 ? -${LANE_Z.toFixed(2)} : ${LANE_Z.toFixed(2)};
          float tq = (abs(z - zl) - 0.74) / 0.17;      // 注意：pow(負の数, 2.0) は GPU によって NaN になるので、2乗は掛け算で書く
          tr += exp(-tq * tq);
        }
        float along = smoothstep(-14.0, -3.0, x) * (1.0 - smoothstep(10.0, 110.0, x)) + 0.9 * band(x, -8.5, 3.2);
        col *= 1.0 - 0.72 * clamp(tr * along, 0.0, 1.0) * (0.55 + 0.45 * nB.r);
        // --- 濡れ
        float pud = smoothstep(0.60 - uWet * 0.42, 0.74 - uWet * 0.36, nC.b * 0.75 + nB.g * 0.25);
        float damp = clamp(uWet * 0.9 + pud, 0.0, 1.0);
        col *= mix(1.0, 0.5, damp);
        float amp = mix(0.55, 0.03, pud);
        vec3 n = normalize(vec3((nA.g - 0.5) * amp, 1.0, (nA.b - 0.5) * amp));
        // --- 光
        vec3 E = uAmbient + lampField(vW, n);
        for (int i = 0; i < 2; i++) {
          vec3 d = vW - uHead[i].xyz;
          float f = d.x;
          float bz = d.z / (0.9 + max(f, 0.0) * 0.20);
          float beam = exp(-bz * bz) * smoothstep(0.2, 3.5, f) / (1.0 + f * f * 0.012);
          E += vec3(1.0, 0.93, 0.78) * beam * uHead[i].w * 2.6;
          float bx = d.x + 4.6;
          float back = exp(-(bx * bx * 0.6 + d.z * d.z * 0.9));
          E += vec3(1.0, 0.06, 0.03) * back * uHead[i].w * 0.5;
        }
        vec3 fd = vW - uFlash.xyz;
        E += vec3(1.0, 0.55, 0.2) * uFlash.w / (dot(fd, fd) + 1.0);
        vec3 lit = col * E;
        // --- 反射
        vec3 V = normalize(cameraPosition - vW);
        float fres = 0.025 + 0.975 * pow(clamp(1.0 - dot(V, n), 0.0, 1.0), 5.0);
        float gloss = mix(0.10 + 0.55 * uWet, 1.0, pud);
        vec2 uv = vRefl.xy / vRefl.w + n.xz * mix(0.045, 0.006, pud);
        float blur = mix(3.2, 0.6, pud);
        float sp = mix(0.035, 0.004, pud);
        vec3 refl = texture2D(tRefl, uv, blur).rgb * 0.4
                  + texture2D(tRefl, uv + vec2(0.0, sp), blur).rgb * 0.2
                  + texture2D(tRefl, uv - vec2(0.0, sp), blur).rgb * 0.2
                  + texture2D(tRefl, uv + vec2(0.0, sp * 2.3), blur + 1.0).rgb * 0.1
                  + texture2D(tRefl, uv - vec2(0.0, sp * 2.3), blur + 1.0).rgb * 0.1;
        refl = clamp(refl, 0.0, 48.0);
        float k = clamp(fres * gloss * 1.25, 0.0, 1.0) * uReflOn;
        vec3 outc = lit * (1.0 - k) + refl * k;
        // 反射を切っているときの代用：街路灯の映り込みを数式で近似
        float dist = length(cameraPosition - vW);
        float fd2 = uFogDensity * dist;
        float fog = 1.0 - exp(-fd2 * fd2);
        outc = mix(outc, uFogColor, fog);
        gl_FragColor = vec4(outc, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

// ------------------------------------------------------------------ 空

function makeSky() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { uCloud: { value: 0.35 }, uTime: { value: 0 } },
    vertexShader: `varying vec3 vD; void main(){ vD = normalize(position); vec4 p = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * p; gl_Position.z = gl_Position.w; }`,
    fragmentShader: /* glsl */`
      varying vec3 vD; uniform float uCloud, uTime;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
        return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
      float fbm(vec2 p){ float a = 0.5, s = 0.0; for(int i=0;i<5;i++){ s += a*vn(p); p *= 2.03; a *= 0.5; } return s; }
      void main(){
        vec3 d = normalize(vD);
        float h = max(d.y, 0.0);
        vec3 zen = vec3(0.006, 0.010, 0.022), hor = vec3(0.045, 0.036, 0.040);
        vec3 col = mix(hor, zen, pow(h, 0.45));
        // 街明かりの照り返し（進行方向と海側が明るい）
        vec2 hd = d.xz / max(length(d.xz), 1e-4);                 // 真上・真下で 0 割りにならないように
        float city = pow(max(dot(hd, normalize(vec2(0.75, 0.66))), 0.0), 3.0);
        col += vec3(0.30, 0.15, 0.06) * exp(-h * 7.0) * (0.3 + 0.9 * city);
        // 雲
        vec2 cp = d.xz / max(d.y + 0.18, 0.02) * 1.3 + vec2(uTime * 0.004, 0.0);
        float cl = smoothstep(0.42, 0.85, fbm(cp)) * uCloud * smoothstep(0.0, 0.25, d.y);
        vec3 cloudCol = mix(vec3(0.020, 0.022, 0.030), vec3(0.16, 0.09, 0.05), exp(-h * 3.0) * (0.4 + 0.6 * city));
        // 星
        vec2 sp = d.xz / (abs(d.y) + 0.6) * 220.0;
        float st = step(0.9965, hash(floor(sp))) * smoothstep(0.08, 0.5, d.y);
        col += vec3(0.8, 0.85, 1.0) * st * (0.3 + 0.7 * hash(floor(sp) + 3.0)) * (1.0 - cl) * 0.55;
        // 月
        vec3 md = normalize(vec3(-0.35, 0.42, -0.84));
        float m = dot(d, md);
        col += vec3(0.95, 0.93, 0.85) * smoothstep(0.99955, 0.99975, m) * 2.2 * (1.0 - cl * 0.8);
        col += vec3(0.20, 0.22, 0.30) * pow(max(m, 0.0), 260.0) * 0.5;
        col = mix(col, cloudCol, cl);
        if (d.y < 0.0) col = mix(col, vec3(0.012, 0.014, 0.02), 1.0 - smoothstep(-0.06, 0.0, d.y));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(2500, 32, 16), mat);
  m.frustumCulled = false; m.renderOrder = -10;
  return m;
}

// ------------------------------------------------------------------ 世界の組み立て

export function buildWorld(opts = {}) {
  const rnd = mulberry32(opts.seed ?? 413);
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(FOG_COLOR.getHex(), 0.0022);
  scene.background = null;
  const noise = noiseTexture();
  const glowTex = glowTexture();
  const updaters = [];
  const std = (o) => applyLampField(new THREE.MeshStandardMaterial(o));

  // ---- 環境光
  const hemi = new THREE.HemisphereLight(0x3a4a6e, 0x2a1c10, 0.62);
  scene.add(hemi);
  const moon = new THREE.DirectionalLight(0x8fa3d0, 0.16); moon.position.set(-0.35, 0.42, -0.84).multiplyScalar(100); scene.add(moon);

  const sky = makeSky(); scene.add(sky);

  // ---- 地面
  const road = new THREE.Mesh(new THREE.PlaneGeometry(X1 - X0, ROAD_HALF * 2, 1, 1), makeRoadMaterial(noise));
  road.rotation.x = -Math.PI / 2; road.position.set((X0 + X1) / 2, 0, 0); road.layers.set(2);
  scene.add(road);
  const concTex = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#4d4d4c'; g.fillRect(0, 0, w, h);
    const r2 = mulberry32(8);
    for (let i = 0; i < 5000; i++) { const v = 50 + r2() * 60 | 0; g.fillStyle = `rgba(${v},${v},${v - 4},0.35)`; g.fillRect(r2() * w, r2() * h, 1 + r2() * 2, 1 + r2() * 2); }
    g.strokeStyle = 'rgba(15,15,15,0.7)'; g.lineWidth = 2; g.strokeRect(0, 0, w, h);
    for (let i = 0; i < 6; i++) { g.strokeStyle = 'rgba(10,10,10,0.35)'; g.beginPath(); let x = r2() * w, y = r2() * h; g.moveTo(x, y); for (let k = 0; k < 6; k++) { x += (r2() - 0.5) * 60; y += (r2() - 0.5) * 60; g.lineTo(x, y); } g.stroke(); }
  }, { repeat: true });
  const apronMat = std({ map: concTex, color: 0x77746f, roughness: 0.82, metalness: 0 });
  for (const [z0, z1] of [[-90, -ROAD_HALF], [ROAD_HALF, 15.5]]) {
    const g = new THREE.PlaneGeometry(X1 - X0, z1 - z0);
    const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (X1 - X0) / 6, uv.getY(i) * (z1 - z0) / 6);
    const m = new THREE.Mesh(g, apronMat); m.rotation.x = -Math.PI / 2; m.position.set((X0 + X1) / 2, -0.01, (z0 + z1) / 2); m.layers.set(2);
    scene.add(m);
  }
  // 環境マップ用の暗い床
  const cubeFloor = new THREE.Mesh(new THREE.PlaneGeometry(4000, 400), new THREE.MeshBasicMaterial({ color: 0x0a0806 }));
  cubeFloor.rotation.x = -Math.PI / 2; cubeFloor.position.set(400, -0.02, 0); cubeFloor.layers.set(3); scene.add(cubeFloor);
  // 海
  const seaMat = new THREE.MeshStandardMaterial({ color: 0x04070b, roughness: 0.12, metalness: 0.85, envMapIntensity: 1.0 });
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(6000, 3000), seaMat);
  sea.rotation.x = -Math.PI / 2; sea.position.set(600, -2.2, 15.5 + 1500); sea.layers.set(2); scene.add(sea);
  const quay = new THREE.Mesh(new THREE.BoxGeometry(X1 - X0, 2.6, 0.8), std({ color: 0x55524d, roughness: 0.9 }));
  quay.position.set((X0 + X1) / 2, -1.2, 15.6); scene.add(quay);

  // ---- 街路灯
  const lampPos = [];
  for (let k = Math.ceil(X0 / LAMP.spacing); k * LAMP.spacing < X1; k++) {
    lampPos.push([k * LAMP.spacing, -1]); lampPos.push([k * LAMP.spacing + LAMP.spacing / 2, 1]);
  }
  const poleMat = std({ color: 0x30343a, roughness: 0.6, metalness: 0.6 });
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.13, LAMP.height + 0.3, 8); poleGeo.translate(0, (LAMP.height + 0.3) / 2, 0);
  const armGeo = new THREE.BoxGeometry(0.1, 0.1, 2.6);
  const headGeo = new THREE.BoxGeometry(0.75, 0.14, 0.32);
  const poles = new THREE.InstancedMesh(poleGeo, poleMat, lampPos.length);
  const arms = new THREE.InstancedMesh(armGeo, poleMat, lampPos.length);
  const headMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 4.6, 1.6) });
  const heads = new THREE.InstancedMesh(headGeo, headMat, lampPos.length);
  const M4 = new THREE.Matrix4();
  const glowPts = [], glowCol = [], glowSize = [];
  const addGlow = (x, y, z, r, g, b, size) => { glowPts.push(x, y, z); glowCol.push(r, g, b); glowSize.push(size); return glowSize.length - 1; };
  lampPos.forEach(([x, side], i) => {
    const zp = side * (LAMP.z + 2.3);
    poles.setMatrixAt(i, M4.makeTranslation(x, 0, zp));
    arms.setMatrixAt(i, M4.makeTranslation(x, LAMP.height + 0.2, side * (LAMP.z + 1.05)));
    heads.setMatrixAt(i, M4.makeTranslation(x, LAMP.height + 0.1, side * LAMP.z));
    addGlow(x, LAMP.height, side * LAMP.z, 1.0, 0.55, 0.2, 7.5);
  });
  scene.add(poles, arms, heads);
  // 光の円錐（霧の中の光芒）
  const coneGeo = new THREE.ConeGeometry(5.6, LAMP.height, 20, 1, true); coneGeo.translate(0, -LAMP.height / 2, 0);
  const coneMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
    uniforms: { uGain: { value: 1 } },
    vertexShader: `varying float vY; varying vec3 vN; varying vec3 vV; void main(){ vY = position.y; vec4 wp = modelMatrix * instanceMatrix * vec4(position,1.0); vN = normalize(mat3(modelMatrix * instanceMatrix) * normal); vV = normalize(cameraPosition - wp.xyz); gl_Position = projectionMatrix * viewMatrix * wp; }`,
    fragmentShader: `varying float vY; varying vec3 vN; varying vec3 vV; uniform float uGain; void main(){ float a = pow(clamp(1.0 + vY / ${LAMP.height.toFixed(1)}, 0.0, 1.0), 2.2); float rim = pow(abs(dot(normalize(vN), normalize(vV))) + 1e-4, 1.6); gl_FragColor = vec4(vec3(1.0, 0.52, 0.2) * a * rim * 0.022 * uGain, 1.0); }`,
  });
  const cones = new THREE.InstancedMesh(coneGeo, coneMat, lampPos.length);
  lampPos.forEach(([x, side], i) => cones.setMatrixAt(i, M4.makeTranslation(x, LAMP.height, side * LAMP.z)));
  cones.frustumCulled = false; scene.add(cones);

  // ---- コンテナの山（左手）
  const contTex = containerTexture();
  const contMat = std({ map: contTex, roughness: 0.72, metalness: 0.25 });
  const contGeo = new THREE.BoxGeometry(12.19, 2.59, 2.44);
  const conts = [];
  const palette = [0x9c2f24, 0x1f4f86, 0x2f6b4a, 0xb98a1f, 0x6f6f6f, 0x8a3b1c, 0x25486b, 0xa9a59a, 0x5b2d6e, 0x1d6f77];
  for (let row = 0; row < 4; row++) {
    const z = -13.2 - row * 2.9 - (row > 1 ? 7 : 0);
    for (let x = X0 + 10; x < X1 - 10; x += 12.6) {
      if (rnd() < 0.13 || (x > -26 && x < 22 && row === 0)) continue;       // 通路／観客スペース
      const hgt = row === 0 ? 1 + (rnd() * 2.2 | 0) : 1 + (rnd() * 4.2 | 0);
      for (let k = 0; k < hgt; k++) conts.push([x + (rnd() - 0.5) * 0.3, 1.3 + k * 2.6, z, palette[rnd() * palette.length | 0]]);
    }
  }
  const contMesh = new THREE.InstancedMesh(contGeo, contMat, conts.length);
  const colr = new THREE.Color();
  conts.forEach((c, i) => { contMesh.setMatrixAt(i, M4.makeTranslation(c[0], c[1], c[2])); contMesh.setColorAt(i, colr.setHex(c[3])); });
  contMesh.instanceColor.needsUpdate = true; scene.add(contMesh);
  // 右手の岸壁にも低い山をまばらに
  const cont2 = [];
  for (let x = X0 + 30; x < X1; x += 12.6) if (rnd() < 0.3 && (x < -30 || x > 30)) cont2.push([x, 1.3, 12.6, palette[rnd() * palette.length | 0]]);
  const contMesh2 = new THREE.InstancedMesh(contGeo, contMat, cont2.length);
  cont2.forEach((c, i) => { contMesh2.setMatrixAt(i, M4.makeTranslation(c[0], c[1], c[2])); contMesh2.setColorAt(i, colr.setHex(c[3])); });
  if (cont2.length) { contMesh2.instanceColor.needsUpdate = true; scene.add(contMesh2); }

  // ---- 倉庫（遠景・左）
  const whMat = std({ color: 0x23262c, roughness: 0.9 });
  for (let i = 0; i < 9; i++) {
    const w = 60 + rnd() * 50, h = 14 + rnd() * 10;
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 40), whMat);
    m.position.set(X0 + 60 + i * 125 + rnd() * 20, h / 2, -62 - rnd() * 10); scene.add(m);
    for (let k = 0; k < 5; k++) if (rnd() < 0.55) addGlow(m.position.x - w / 2 + rnd() * w, h * (0.5 + rnd() * 0.35), -41.5, 0.7, 0.85, 1.0, 2.2);
  }

  // ---- ガントリークレーン（右手の岸壁）
  const craneMat = std({ color: 0x8a2a1f, roughness: 0.6, metalness: 0.4 });
  const craneDark = std({ color: 0x1c2026, roughness: 0.7, metalness: 0.5 });
  const beacons = [];
  const mkCrane = (cx) => {
    const g = new THREE.Group();
    const b = (w, h, d, x, y, z, mat = craneMat) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); g.add(m); return m; };
    const zc = 20;
    for (const dx of [-11, 11]) for (const dz of [-5.5, 6.5]) b(1.5, 40, 1.5, dx, 20, zc + dz);
    for (const dx of [-11, 11]) { b(1.2, 1.2, 13, dx, 14, zc + 0.5); b(1.2, 1.2, 13, dx, 39, zc + 0.5); }
    for (const dz of [-5.5, 6.5]) b(23, 1.6, 1.6, 0, 40, zc + dz);
    b(4, 3.4, 96, 0, 43, zc + 26);                 // ブーム
    b(1.2, 18, 1.2, 0, 52, zc + 1);                // Aフレーム
    for (const [z1, len] of [[zc + 22, 46], [zc - 8, 22]]) { const t = b(0.35, 0.35, len, 0, 52, z1, craneDark); t.rotation.x = z1 > zc ? 0.34 : -0.62; }
    b(6, 5, 8, 0, 39, zc - 4, craneDark);           // 機械室
    b(3.4, 2.6, 3.4, 0, 39.6, zc + 34, craneDark);  // 運転室
    g.position.x = cx; scene.add(g);
    beacons.push(addGlow(cx, 61.5, zc + 1, 1.0, 0.08, 0.05, 9));
    beacons.push(addGlow(cx, 45.5, zc + 73, 1.0, 0.08, 0.05, 7));
    for (const dx of [-9, 9]) addGlow(cx + dx, 38, zc - 6, 0.85, 0.92, 1.0, 13);
    addGlow(cx, 41, zc + 34, 0.8, 0.9, 1.0, 9);
  };
  [90, 270, 465, 690].forEach(mkCrane);

  // ---- 停泊中の貨物船
  {
    const g = new THREE.Group();
    const hull = new THREE.Mesh(new THREE.BoxGeometry(250, 16, 30), std({ color: 0x15171c, roughness: 0.7 })); hull.position.set(0, 5, 0); g.add(hull);
    const red = new THREE.Mesh(new THREE.BoxGeometry(250, 2.4, 30.2), std({ color: 0x5a1712, roughness: 0.8 })); red.position.set(0, -2, 0); g.add(red);
    const sup = new THREE.Mesh(new THREE.BoxGeometry(22, 26, 26), std({ color: 0xbfc3c6, roughness: 0.7 })); sup.position.set(-98, 25, 0); g.add(sup);
    const shipConts = [];
    for (let x = -70; x < 115; x += 12.6) for (let z = -11; z <= 11; z += 2.6) { const n = 2 + (rnd() * 4 | 0); for (let k = 0; k < n; k++) shipConts.push([x, 14.3 + k * 2.6, z, palette[rnd() * palette.length | 0]]); }
    const sm = new THREE.InstancedMesh(contGeo, contMat, shipConts.length);
    shipConts.forEach((c, i) => { sm.setMatrixAt(i, M4.makeTranslation(c[0], c[1], c[2])); sm.setColorAt(i, colr.setHex(c[3])); });
    sm.instanceColor.needsUpdate = true; g.add(sm);
    g.position.set(300, 0, 46); scene.add(g);
    for (let i = 0; i < 16; i++) addGlow(300 - 108 + rnd() * 20, 16 + rnd() * 22, 32.6, 1.0, 0.86, 0.6, 1.6 + rnd());
    for (let x = -110; x <= 120; x += 23) addGlow(300 + x, 14.5, 31, 1.0, 0.9, 0.7, 3.2);
    addGlow(300 - 98, 41, 46, 1.0, 0.1, 0.06, 6);
  }

  // ---- 遠景の街
  const sky1 = new THREE.Mesh(new THREE.PlaneGeometry(3600, 300), new THREE.MeshBasicMaterial({ map: skylineTexture(31, true), transparent: true, fog: false, depthWrite: false }));
  sky1.material.color.setScalar(1.9);
  sky1.position.set(900, 120, 1700); sky1.rotation.y = Math.PI; scene.add(sky1);
  const sky2 = new THREE.Mesh(new THREE.PlaneGeometry(3200, 260), new THREE.MeshBasicMaterial({ map: skylineTexture(77, false), transparent: true, fog: false, depthWrite: false }));
  sky2.material.color.setScalar(1.7);
  sky2.position.set(2300, 100, 200); sky2.rotation.y = -Math.PI / 2; scene.add(sky2);
  const sky3 = new THREE.Mesh(new THREE.PlaneGeometry(2600, 200), new THREE.MeshBasicMaterial({ map: skylineTexture(12, false), transparent: true, fog: false, depthWrite: false }));
  sky3.material.color.setScalar(1.2);
  sky3.position.set(300, 78, -900); scene.add(sky3);

  // ---- 車止め・ボラード
  const barrierGeo = new THREE.BoxGeometry(3.6, 0.8, 0.5);
  const barrierMat = std({ color: 0x8b8780, roughness: 0.9, map: concTex });
  const barr = [];
  for (let x = X0; x < X1; x += 3.75) {
    if (x > -34 && x < 26) continue;
    if (rnd() < 0.9) barr.push([x, -ROAD_HALF - 0.6]);
  }
  const barrMesh = new THREE.InstancedMesh(barrierGeo, barrierMat, barr.length);
  barr.forEach((b, i) => barrMesh.setMatrixAt(i, M4.makeTranslation(b[0], 0.4, b[1])));
  scene.add(barrMesh);
  const bolGeo = new THREE.CylinderGeometry(0.28, 0.34, 0.6, 10);
  const bol = new THREE.InstancedMesh(bolGeo, std({ color: 0xb48a16, roughness: 0.7 }), Math.floor((X1 - X0) / 18));
  for (let i = 0; i < bol.count; i++) bol.setMatrixAt(i, M4.makeTranslation(X0 + i * 18 + 4, 0.3, 14.6));
  scene.add(bol);

  // ---- 距離の立て札
  for (const [d, label] of [[100, '100'], [200, '200'], [300, '300'], [400, 'GOAL']]) {
    const board = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.5), std({ map: signTexture(label === 'GOAL' ? '400' : label, label === 'GOAL' ? 'GOAL' : 'm'), roughness: 0.9 }));
    board.position.set(d, 1.3, -6.2); board.rotation.y = Math.PI / 2 + 0.35; scene.add(board);
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.2, 0.06), poleMat); leg.position.set(d, 0.6, -6.2); scene.add(leg);
  }

  // ---- スタートシグナル（三脚の上に赤3灯＋青）
  const signal = new THREE.Group();
  {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 2.3, 8), poleMat); pole.position.y = 1.15; signal.add(pole);
    for (let i = 0; i < 3; i++) { const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.1, 6), poleMat); leg.position.set(Math.cos(i * 2.094) * 0.3, 0.5, Math.sin(i * 2.094) * 0.3); leg.rotation.set(Math.sin(i * 2.094) * 0.55, 0, -Math.cos(i * 2.094) * 0.55); signal.add(leg); }
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.15, 0.34), craneDark); box.position.y = 2.2; signal.add(box);
  }
  signal.position.set(16, 0, 0); scene.add(signal);
  const sigLamps = [];
  for (let i = 0; i < 4; i++) {
    const mat = new THREE.MeshBasicMaterial({ color: 0x1a0606 });
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.1, 14, 10), mat);
    m.scale.x = 0.5; m.position.set(-0.09, 2.62 - i * 0.26, 0); signal.add(m);
    const gi = addGlow(16 - 0.2, 2.62 - i * 0.26, 0, 0, 0, 0, i === 3 ? 5.5 : 4.2);
    sigLamps.push({ mat, gi, green: i === 3 });
  }

  // ---- 観客（シルエット）とギャラリーの車
  const personGeo = (() => {
    const pts = [[0.0, 0], [0.13, 0.02], [0.15, 0.5], [0.19, 0.95], [0.21, 1.35], [0.12, 1.47], [0.07, 1.5], [0.105, 1.58], [0.11, 1.66], [0.07, 1.74], [0.0, 1.76]].map(q => new THREE.Vector2(q[0], q[1]));
    const g = new THREE.LatheGeometry(pts, 8); g.scale(1, 1, 0.62); return g;
  })();
  const people = [];
  const placePeople = (n, x0, x1, zMin, zMax) => { for (let i = 0; i < n; i++) { const side = rnd() < 0.5 ? -1 : 1; people.push([x0 + rnd() * (x1 - x0), side * (zMin + rnd() * (zMax - zMin)), 0.9 + rnd() * 0.16, rnd() * 6.28]); } };
  placePeople(64, -30, 24, 5.3, 8.6); placePeople(18, 392, 432, 5.2, 8.0); placePeople(10, 180, 230, 5.6, 7.2);
  const pplMat = std({ color: 0x15161a, roughness: 0.85 });
  const ppl = new THREE.InstancedMesh(personGeo, pplMat, people.length);
  const q = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const shades = [0x15161a, 0x23201d, 0x1b222b, 0x2a1d1d, 0x1d2a22, 0x30302e];
  people.forEach((p, i) => {
    q.setFromAxisAngle(up, p[3]); sc.set(p[2], p[2], p[2]); ps.set(p[0], 0, p[1]);
    ppl.setMatrixAt(i, M4.compose(ps, q, sc)); ppl.setColorAt(i, colr.setHex(shades[rnd() * shades.length | 0]));
    if (rnd() < 0.3) addGlow(p[0], 1.35 * p[2], p[1] - Math.sign(p[1]) * 0.25, 0.75, 0.85, 1.0, 0.9);   // スマホの灯り
  });
  ppl.instanceColor.needsUpdate = true; scene.add(ppl);

  const parked = [];
  const parkCar = (id, x, z, yaw, color, hazard) => {
    const car = buildCar(id, { color, detail: 'low', plate: `${1 + (rnd() * 8 | 0)}-${10 + (rnd() * 89 | 0)}` });
    car.group.position.set(x, 0, z); car.group.rotation.y = yaw;
    car.setLights(true, 0);
    car.group.traverse(o => { if (o.isMesh && o.material && o.material.isMeshStandardMaterial) applyLampField(o.material); });
    car.shadow.layers.set(2);
    scene.add(car.group); parked.push({ car, hazard });
    return car;
  };
  const ids = CARS.map(c => c.id);
  const pick = () => { const c = CARS[rnd() * CARS.length | 0]; return [c.id, c.colors[rnd() * c.colors.length | 0]]; };
  const spots = [[-22, -9.6, 0.5], [-13, -10.2, 0.9], [4, -10.4, 1.25], [14, -9.8, 2.0], [-18, 10.6, -0.6], [-6, 11.2, -1.1], [9, 11.0, -1.9]];
  if (opts.crowdCars !== false) {
    for (const [x, z, yaw] of spots) { const [id, col] = pick(); parkCar(id, x, z, yaw, col, false); }
    parkCar(ids[3], 412, -6.4, 0.2, '#1a1a1e', true); parkCar(ids[6], 414, 6.6, -0.25, '#f2f2ee', true);
  }
  // 発炎筒（ゴール）とドラム缶の焚き火（スタート）
  const flares = [];
  for (const z of [-4.3, 4.3]) for (const x of [400, 400.9]) flares.push(addGlow(x, 0.12, z, 1.0, 0.12, 0.08, 3.4));
  const drums = [];
  for (const [x, z] of [[-11, -6.6], [3, 6.9]]) {
    const d = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.9, 14, 1, true), std({ color: 0x3a2a22, roughness: 0.8, metalness: 0.4, side: THREE.DoubleSide }));
    d.position.set(x, 0.45, z); scene.add(d);
    const l = new THREE.PointLight(0xff7a2a, 14, 16, 1.8); l.position.set(x, 1.4, z); scene.add(l);
    drums.push({ x, z, light: l, gi: addGlow(x, 1.05, z, 1.0, 0.45, 0.12, 3.6) });
  }

  // ---- 光のにじみ（加算スプライト）
  const glowGeo = new THREE.BufferGeometry();
  glowGeo.setAttribute('position', new THREE.Float32BufferAttribute(glowPts, 3));
  glowGeo.setAttribute('color', new THREE.Float32BufferAttribute(glowCol, 3));
  glowGeo.setAttribute('size', new THREE.Float32BufferAttribute(glowSize, 1));
  const glowMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    uniforms: { tMap: { value: glowTex }, uScale: { value: 600 }, uGain: { value: 1 } },
    vertexShader: `attribute float size; attribute vec3 color; varying vec3 vC; uniform float uScale;
      void main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * mv;
        float d = -mv.z; gl_PointSize = clamp(size * uScale / max(d, 1.0) * (0.55 + d * 0.006), 2.0, 300.0); vC *= exp(-d * 0.0012); }`,
    fragmentShader: `uniform sampler2D tMap; uniform float uGain; varying vec3 vC; void main(){ float a = texture2D(tMap, gl_PointCoord).r; gl_FragColor = vec4(vC * a * 2.4 * uGain, 1.0); }`,
  });
  const glows = new THREE.Points(glowGeo, glowMat); glows.frustumCulled = false; scene.add(glows);
  const gCol = glowGeo.attributes.color;

  // ---- API
  const world = {
    scene, road, sky, glows, hemi, parked, updaters, noise, glowTex,
    uniforms: road.material.uniforms,
    setSignal(n, green) {
      sigLamps.forEach((l, i) => {
        const on = l.green ? green : (!green && i < n);
        if (l.green) { l.mat.color.setRGB(on ? 0.3 : 0.02, on ? 6 : 0.06, on ? 1.2 : 0.03); gCol.setXYZ(l.gi, on ? 0.15 : 0, on ? 1 : 0, on ? 0.3 : 0); }
        else { l.mat.color.setRGB(on ? 7 : 0.08, on ? 0.5 : 0.01, on ? 0.3 : 0.01); gCol.setXYZ(l.gi, on ? 1 : 0, on ? 0.08 : 0, on ? 0.04 : 0); }
      });
      gCol.needsUpdate = true;
    },
    setCondition(cond) {
      const wet = cond === 'wet' ? 1.0 : cond === 'damp' ? 0.62 : 0.34;
      road.material.uniforms.uWet.value = wet;
      sky.material.uniforms.uCloud.value = cond === 'wet' ? 0.95 : cond === 'damp' ? 0.6 : 0.35;
      scene.fog.density = cond === 'wet' ? 0.0034 : cond === 'damp' ? 0.0027 : 0.0022;
      road.material.uniforms.uFogDensity.value = scene.fog.density;
    },
    update(t, dt, camera) {
      sky.position.copy(camera.position);
      sky.material.uniforms.uTime.value = t;
      road.material.uniforms.uTime.value = t;
      glowMat.uniforms.uScale.value = camera.userData.pxScale || 600;
      // 航空障害灯の明滅、発炎筒・焚き火のゆらぎ、ハザード
      const bl = (Math.sin(t * 2.2) > 0.2) ? 1 : 0.05;
      for (const b of beacons) gCol.setXYZ(b, bl, 0.08 * bl, 0.05 * bl);
      for (const f of flares) { const k = 0.7 + 0.6 * Math.abs(Math.sin(t * 31 + f)) * Math.abs(Math.sin(t * 17.3 + f * 2)); gCol.setXYZ(f, k, 0.12 * k, 0.07 * k); }
      for (const d of drums) { const k = 0.75 + 0.25 * Math.sin(t * 9 + d.x) * Math.sin(t * 13.7 + d.z); d.light.intensity = 14 * k; gCol.setXYZ(d.gi, k, 0.45 * k, 0.12 * k); }
      gCol.needsUpdate = true;
      const hz = (t % 0.9) < 0.45;
      for (const p of parked) if (p.hazard) p.car.mats.amber.emissiveIntensity = hz ? 5 : 0.1;
      for (const u of updaters) u(t, dt, camera);
    },
  };
  world.setSignal(0, false);
  return world;
}
