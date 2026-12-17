// NIGHT SHIFT 400 — 篝火モータースのガレージ
//
// 車を眺める・塗り替える・チューンするときの背景。蛍光灯の映り込みでボディラインを見せる。

import * as THREE from 'three';
import { buildCar } from './carModel.js';
import { mulberry32 } from '../sim/driver.js';

function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function noiseTex() {
  const N = 256, rnd = mulberry32(21), d = new Uint8Array(N * N * 4);
  const grid = (cells) => { const g = new Float32Array(cells * cells); for (let i = 0; i < g.length; i++) g[i] = rnd(); return g; };
  const sample = (g, cells, x, y) => {
    const fx = x / N * cells, fy = y / N * cells, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const a = g[(y0 % cells) * cells + (x0 % cells)], b = g[(y0 % cells) * cells + ((x0 + 1) % cells)];
    const c = g[((y0 + 1) % cells) * cells + (x0 % cells)], e = g[((y0 + 1) % cells) * cells + ((x0 + 1) % cells)];
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + e) * sx * sy;
  };
  const g1 = grid(64), g2 = grid(16), g3 = grid(5);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = (y * N + x) * 4;
    d[i] = (sample(g1, 64, x, y) * 0.6 + rnd() * 0.4) * 255; d[i + 1] = sample(g2, 16, x, y) * 255; d[i + 2] = sample(g3, 5, x, y) * 255; d[i + 3] = 255;
  }
  const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

const TUBES = [-2.6, 0, 2.6];        // 蛍光灯の z 位置
const TUBE_Y = 3.5, TUBE_LEN = 6.4;

function floorMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { tNoise: { value: noiseTex() }, tRefl: { value: null }, uReflMatrix: { value: new THREE.Matrix4() }, uReflOn: { value: 1 } },
    vertexShader: `uniform mat4 uReflMatrix; varying vec3 vW; varying vec4 vRefl;
      void main(){ vec4 wp = modelMatrix * vec4(position, 1.0); vW = wp.xyz; vRefl = uReflMatrix * wp; gl_Position = projectionMatrix * viewMatrix * wp; }`,
    fragmentShader: /* glsl */`
      uniform sampler2D tNoise, tRefl; uniform float uReflOn; varying vec3 vW; varying vec4 vRefl;
      float band(float v, float c, float w){ return 1.0 - smoothstep(w * 0.7, w, abs(v - c)); }
      void main(){
        vec3 nA = texture2D(tNoise, vW.xz * 0.31).rgb, nB = texture2D(tNoise, vW.xz * 0.05).rgb;
        vec3 albedo = vec3(0.105, 0.108, 0.115) * (0.75 + 0.5 * nB.g) * (0.9 + 0.2 * nA.r);
        // 作業ベイの黄色い枠と、床の目地
        float wear = smoothstep(0.3, 0.6, nB.r * 0.5 + nA.r * 0.5);
        float box = max(band(abs(vW.x), 3.3, 0.05) * step(abs(vW.z), 2.05), band(abs(vW.z), 2.0, 0.05) * step(abs(vW.x), 3.35));
        albedo = mix(albedo, vec3(0.55, 0.40, 0.04), box * wear * 0.85);
        float joint = max(band(mod(vW.x + 2.0, 4.0), 2.0, 0.012), band(mod(vW.z + 2.0, 4.0), 2.0, 0.012));
        albedo *= 1.0 - 0.5 * joint;
        float stain = smoothstep(0.62, 0.8, nB.b) * 0.5;
        albedo *= 1.0 - stain * 0.5;
        // 蛍光灯の直接光
        float E = 0.05;
        for (int i = 0; i < 3; i++) {
          float zt = i == 0 ? ${TUBES[0].toFixed(1)} : i == 1 ? ${TUBES[1].toFixed(1)} : ${TUBES[2].toFixed(1)};
          for (int k = -1; k <= 1; k++) {
            vec3 L = vec3(float(k) * ${(TUBE_LEN / 3).toFixed(2)}, ${TUBE_Y.toFixed(1)}, zt) - vW;
            float d2 = dot(L, L);
            E += 3.0 * (L.y * inversesqrt(d2)) / d2;
          }
        }
        vec3 lit = albedo * E * vec3(1.0, 0.97, 0.92);
        vec3 V = normalize(cameraPosition - vW);
        vec3 n = normalize(vec3((nA.g - 0.5) * 0.05, 1.0, (nA.b - 0.5) * 0.05));
        float fres = 0.05 + 0.95 * pow(clamp(1.0 - dot(V, n), 0.0, 1.0), 5.0);
        float gloss = (0.55 + 0.45 * nB.g) * (1.0 - 0.6 * stain);
        vec2 uv = vRefl.xy / vRefl.w + n.xz * 0.02;
        vec3 refl = texture2D(tRefl, uv, 1.6).rgb * 0.5 + texture2D(tRefl, uv + vec2(0.0, 0.006), 2.6).rgb * 0.25 + texture2D(tRefl, uv - vec2(0.0, 0.006), 2.6).rgb * 0.25;
        refl = clamp(refl, 0.0, 48.0);
        float k = clamp(fres * gloss + 0.03, 0.0, 1.0) * uReflOn;
        gl_FragColor = vec4(lit * (1.0 - k) + refl * k, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

export class GarageView {
  constructor(stage) {
    this.stage = stage;
    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x020203);
    const rnd = mulberry32(7);
    const std = o => new THREE.MeshStandardMaterial(o);

    // ---- 床
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), floorMaterial());
    floor.rotation.x = -Math.PI / 2; floor.layers.set(2); scene.add(floor);
    this.floor = floor;
    const cubeFloor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial({ color: 0x1c1c1e }));
    cubeFloor.rotation.x = -Math.PI / 2; cubeFloor.position.y = -0.01; cubeFloor.layers.set(3); scene.add(cubeFloor);

    // ---- 壁
    const wallTex = canvasTex(512, 512, (g, w, h) => {
      g.fillStyle = '#5b5f63'; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 9000; i++) { const v = 70 + rnd() * 50 | 0; g.fillStyle = `rgba(${v},${v},${v + 3},0.25)`; g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 3, 1 + rnd() * 3); }
      g.fillStyle = 'rgba(20,22,26,0.9)'; g.fillRect(0, h * 0.72, w, h * 0.28);          // 腰壁
      g.fillStyle = 'rgba(190,150,20,0.9)'; g.fillRect(0, h * 0.70, w, 8);
      for (let i = 0; i < 30; i++) { g.fillStyle = `rgba(0,0,0,${rnd() * 0.12})`; const x = rnd() * w; g.fillRect(x, rnd() * h * 0.4, 3 + rnd() * 10, 60 + rnd() * 260); }
    }, true);
    wallTex.repeat.set(4, 1);
    const wallMat = std({ map: wallTex, roughness: 0.85 });
    const back = new THREE.Mesh(new THREE.PlaneGeometry(22, 4.6), wallMat); back.position.set(0, 2.3, -6.5); scene.add(back);
    const front = new THREE.Mesh(new THREE.PlaneGeometry(22, 4.6), wallMat); front.position.set(0, 2.3, 6.5); front.rotation.y = Math.PI; scene.add(front);
    const left = new THREE.Mesh(new THREE.PlaneGeometry(13, 4.6), wallMat); left.position.set(-11, 2.3, 0); left.rotation.y = Math.PI / 2; scene.add(left);
    // シャッター（正面奥。半分開いていて、外の夜が見える）
    const shutterTex = canvasTex(256, 256, (g, w, h) => {
      for (let y = 0; y < h; y += 16) { const gr = g.createLinearGradient(0, y, 0, y + 16); gr.addColorStop(0, '#8d9296'); gr.addColorStop(0.5, '#c3c7ca'); gr.addColorStop(1, '#5c6064'); g.fillStyle = gr; g.fillRect(0, y, w, 16); }
      g.fillStyle = 'rgba(160,30,20,0.85)'; g.font = 'bold 40px sans-serif'; g.textAlign = 'center'; g.fillText('KAGARIBI', w / 2, 120); g.font = 'bold 22px sans-serif'; g.fillText('MOTORS', w / 2, 150);
    });
    const right = new THREE.Mesh(new THREE.PlaneGeometry(13, 4.6), wallMat); right.position.set(11, 2.3, 0); right.rotation.y = -Math.PI / 2; scene.add(right);
    const shutter = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 3.4), std({ map: shutterTex, roughness: 0.5, metalness: 0.6 }));
    shutter.position.set(10.97, 1.7, 0); shutter.rotation.y = -Math.PI / 2; scene.add(shutter);
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(22, 13), std({ color: 0x1a1c1f, roughness: 0.9 }));
    ceil.rotation.x = Math.PI / 2; ceil.position.y = 4.6; scene.add(ceil);
    for (let x = -9; x <= 9; x += 4.5) { const beam = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.4, 13), std({ color: 0x23262a, roughness: 0.6, metalness: 0.5 })); beam.position.set(x, 4.3, 0); scene.add(beam); }

    // ---- 看板とネオン
    const signTex = canvasTex(1024, 256, (g, w, h) => {
      g.fillStyle = '#101216'; g.fillRect(0, 0, w, h);
      g.strokeStyle = '#c9a227'; g.lineWidth = 6; g.strokeRect(10, 10, w - 20, h - 20);
      g.fillStyle = '#f2ead8'; g.font = 'bold 120px "Hiragino Kaku Gothic ProN","Noto Sans JP","Yu Gothic",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('篝火モータース', w / 2, h / 2 - 22);
      g.fillStyle = '#c9a227'; g.font = 'bold 34px sans-serif'; g.fillText('KAGARIBI MOTORS  —  TUNING & REPAIR  —  SINCE 1978', w / 2, h - 52);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 1.6), std({ map: signTex, roughness: 0.6 }));
    sign.position.set(-1.5, 3.45, -6.46); scene.add(sign);
    const neon = (pts, color, x, y) => {
      const curve = new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(p[0], p[1], 0)));
      const m = new THREE.Mesh(new THREE.TubeGeometry(curve, 60, 0.022, 6), new THREE.MeshBasicMaterial({ color }));
      m.position.set(x, y, -6.42); scene.add(m);
      return m;
    };
    const cyan = new THREE.Color(0.25, 2.6, 3.4), pink = new THREE.Color(4.2, 0.35, 1.5), amber = new THREE.Color(4.0, 1.5, 0.2);
    neon([[0, 0], [0.5, 0.5], [0.9, 0.05], [1.4, 0.55], [1.9, 0.1], [2.4, 0.5]], pink, 4.6, 2.5);       // 波形（エンジン曲線）
    neon([[0, 0], [2.5, 0]], cyan, 4.55, 2.32);
    neon([[0, 0], [0, 0.9]], cyan, 4.55, 2.32);
    neon([[-0.35, 0], [0.35, 0], [0.35, 0.5], [-0.35, 0.5], [-0.35, 0]], amber, 8.4, 2.7);
    const pl1 = new THREE.PointLight(0xff3a9a, 5, 9, 2); pl1.position.set(5.8, 2.7, -5.8); scene.add(pl1);
    const pl2 = new THREE.PointLight(0x3ad6ff, 4, 9, 2); pl2.position.set(5.0, 2.2, -5.8); scene.add(pl2);

    // ---- 蛍光灯
    const tubeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.3, 2.25, 2.1) });
    const fixMat = std({ color: 0x2a2d31, roughness: 0.5, metalness: 0.6 });
    for (const z of TUBES) {
      const tube = new THREE.Mesh(new THREE.BoxGeometry(TUBE_LEN, 0.05, 0.16), tubeMat); tube.position.set(0, TUBE_Y, z); scene.add(tube);
      const fix = new THREE.Mesh(new THREE.BoxGeometry(TUBE_LEN + 0.2, 0.08, 0.3), fixMat); fix.position.set(0, TUBE_Y + 0.07, z); scene.add(fix);
      for (const x of [-2.2, 2.2]) { const l = new THREE.PointLight(0xfff3df, 5.6, 16, 1.9); l.position.set(x, TUBE_Y - 0.15, z); scene.add(l); }
    }
    scene.add(new THREE.HemisphereLight(0x8a93a3, 0x2a2622, 0.32));

    // ---- 小物
    const red = std({ color: 0x9c1b16, roughness: 0.45, metalness: 0.5 }), dark = std({ color: 0x15171a, roughness: 0.6, metalness: 0.4 });
    const steel = std({ color: 0x8b9096, roughness: 0.35, metalness: 0.9 }), rubber = std({ color: 0x0c0c0e, roughness: 0.95 });
    const box = (w, h, d, x, y, z, mat) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); scene.add(m); return m; };
    // 工具キャビネット
    box(1.5, 1.0, 0.6, -6.5, 0.5, -6.0, red); box(1.5, 0.5, 0.55, -6.5, 1.3, -6.0, red);
    for (let i = 0; i < 5; i++) box(1.4, 0.02, 0.02, -6.5, 0.2 + i * 0.19, -5.69, steel);
    // 作業台
    box(3.0, 0.08, 0.8, -3.2, 0.92, -6.0, std({ color: 0x4a3b2a, roughness: 0.7 }));
    for (const dx of [-1.4, 1.4]) box(0.08, 0.9, 0.7, -3.2 + dx, 0.45, -6.0, dark);
    box(0.5, 0.35, 0.3, -3.9, 1.13, -6.05, steel); box(0.3, 0.22, 0.22, -2.6, 1.07, -6.0, red);
    // ペグボードと工具
    const pegTex = canvasTex(512, 256, (g, w, h) => {
      g.fillStyle = '#3a3229'; g.fillRect(0, 0, w, h);
      g.fillStyle = 'rgba(0,0,0,0.5)'; for (let y = 8; y < h; y += 16) for (let x = 8; x < w; x += 16) { g.beginPath(); g.arc(x, y, 1.6, 0, 7); g.fill(); }
      g.strokeStyle = '#c4c8cc'; g.lineCap = 'round';
      for (let i = 0; i < 13; i++) { const x = 30 + i * 36, len = 60 + (i % 5) * 22; g.lineWidth = 5; g.beginPath(); g.moveTo(x, 30); g.lineTo(x, 30 + len); g.stroke(); g.lineWidth = 11; g.beginPath(); g.moveTo(x, 26); g.lineTo(x, 34); g.stroke(); g.beginPath(); g.moveTo(x, 26 + len); g.lineTo(x, 34 + len); g.stroke(); }
      g.strokeStyle = '#b3261e'; g.lineWidth = 9; for (let i = 0; i < 6; i++) { const x = 60 + i * 70; g.beginPath(); g.moveTo(x, 190); g.lineTo(x + 30, 230); g.stroke(); }
    });
    const peg = new THREE.Mesh(new THREE.PlaneGeometry(3.0, 1.5), std({ map: pegTex, roughness: 0.8 })); peg.position.set(-3.2, 2.0, -6.47); scene.add(peg);
    // タイヤの山・ドラム缶
    const tireGeo = new THREE.TorusGeometry(0.24, 0.11, 10, 24); tireGeo.rotateX(Math.PI / 2);
    for (const [x, z, n] of [[-9.6, -5.2, 5], [-9.7, -4.3, 4], [-9.0, -5.7, 3], [9.4, 5.4, 4], [8.6, 5.6, 3]]) for (let i = 0; i < n; i++) { const m = new THREE.Mesh(tireGeo, rubber); m.position.set(x + (rnd() - 0.5) * 0.05, 0.11 + i * 0.225, z); scene.add(m); }
    const drumGeo = new THREE.CylinderGeometry(0.29, 0.29, 0.88, 18);
    for (const [x, z, c] of [[-9.8, 3.6, 0x1f4f86], [-9.7, 4.4, 0x9c2f24], [-9.0, 5.4, 0x2a2d31]]) { const m = new THREE.Mesh(drumGeo, std({ color: c, roughness: 0.5, metalness: 0.5 })); m.position.set(x, 0.44, z); scene.add(m); }
    // フロアジャッキ、エンジンクレーン風のシルエット
    box(0.9, 0.14, 0.34, -5.6, 0.1, 3.4, red); const handle = box(0.04, 0.04, 1.0, -6.1, 0.42, 3.4, steel); handle.rotation.x = 0.6; handle.rotation.y = 1.57;
    box(0.1, 2.2, 0.1, 7.8, 1.1, -5.4, steel); const arm = box(1.6, 0.1, 0.1, 7.15, 2.15, -5.4, steel); arm.rotation.z = -0.25; box(1.3, 0.1, 0.8, 7.5, 0.05, -5.4, steel);
    // 棚と部品箱
    for (let s = 0; s < 4; s++) box(2.6, 0.05, 0.5, 7.4, 0.5 + s * 0.6, 6.1, dark);
    for (let i = 0; i < 14; i++) { const w = 0.3 + rnd() * 0.3; box(w, 0.2 + rnd() * 0.25, 0.36, 6.3 + rnd() * 2.2, 0.66 + (i % 4) * 0.6, 6.1, std({ color: [0x7a5b2a, 0x23466b, 0x6b6f73, 0x8a2a1f][i % 4], roughness: 0.8 })); }
    // カレンダー・ポスター
    const poster = canvasTex(256, 384, (g, w, h) => {
      const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#0b1020'); gr.addColorStop(1, '#3a1420'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
      g.fillStyle = '#f2b90f'; g.font = 'bold 88px sans-serif'; g.textAlign = 'center'; g.fillText('400', w / 2, 150);
      g.fillStyle = '#e8e8e8'; g.font = 'bold 26px sans-serif'; g.fillText('NIGHT SHIFT', w / 2, 200);
      g.strokeStyle = '#ff4d6d'; g.lineWidth = 4; g.beginPath(); g.moveTo(30, 320); g.bezierCurveTo(90, 230, 150, 240, 226, 290); g.stroke();
    });
    const pm = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 1.35), std({ map: poster, roughness: 0.7 })); pm.position.set(2.6, 2.1, -6.47); scene.add(pm);

    // ---- カメラ
    this.angle = 0.75; this.elev = 0.2; this.dist = 6.6; this.tgtAngle = null; this.auto = true;
    this.envAt = new THREE.Vector3(0, 0.9, 0);
    this.view = { scene, envAt: this.envAt, floor: { uniforms: floor.material.uniforms }, envDirty: true, envStatic: true };
    this.car = null; this.time = 0;
    this.turn = new THREE.Group(); scene.add(this.turn);
  }

  /** 表示する車を入れ替える。def: { id, color, tune, plate } */
  setCar(def) {
    const key = JSON.stringify(def);
    if (key === this.carKey) return;
    this.carKey = key; this.carDef = def;
    if (this.car) { this.turn.remove(this.car.group); this.car.dispose(); this.car = null; }
    if (!def) return;
    const car = this.car = buildCar(def.id, { color: def.color, tune: def.tune, plate: def.plate });
    car.group.traverse(o => o.layers.set(1));
    car.shadow.layers.set(2);
    car.setLights(true, 0, 0.22); car.setPose(0, 0, 0, 0, "FR");
    this.turn.add(car.group);
    this.dist = 6.6 + car.dims.L * 0.45;
  }

  /** 同じ車を作り直す（作り込み版の読み込みが終わったとき・車体モデルの設定を変えたとき）。 */
  refresh() { if (this.carDef) { this.carKey = null; this.setCar(this.carDef); } }
  setColor(c) { if (this.car) { this.car.setColor(c); } }
  /** 注目する場所：front / rear / side / wheel / free */
  focus(where) {
    const map = { front: 0.55, rear: Math.PI - 0.6, side: Math.PI / 2, wheel: 1.15, engine: 0.3, free: null };
    this.tgtAngle = map[where] ?? null; this.auto = this.tgtAngle === null;
    this.tgtElev = where === 'wheel' ? 0.08 : where === 'engine' ? 0.38 : 0.2;
  }
  orbit(dx, dy) { this.angle -= dx * 0.006; this.elev = Math.min(0.9, Math.max(0.04, this.elev + dy * 0.004)); this.auto = false; this.tgtAngle = null; this.idle = 0; }

  render(dt) {
    this.time += dt;
    if (this.tgtAngle !== null) {
      let d = this.tgtAngle - this.angle; d = Math.atan2(Math.sin(d), Math.cos(d));
      this.angle += d * Math.min(1, dt * 2.2); this.elev += ((this.tgtElev ?? 0.2) - this.elev) * Math.min(1, dt * 2.2);
    } else if (this.auto) this.angle += dt * 0.09;
    else { this.idle = (this.idle || 0) + dt; if (this.idle > 6) this.auto = true; }
    const cam = this.stage.camera, a = this.angle, e = this.elev, d = this.dist;
    cam.position.set(Math.cos(a) * Math.cos(e) * d, 0.55 + Math.sin(e) * d, Math.sin(a) * Math.cos(e) * d);
    cam.position.x = Math.max(-10.4, Math.min(10.4, cam.position.x)); cam.position.z = Math.max(-5.9, Math.min(5.9, cam.position.z));
    cam.up.set(0, 1, 0); cam.lookAt(0, 0.55, 0);
    if (cam.fov !== 38) { cam.fov = 38; cam.updateProjectionMatrix(); }
    const g = this.stage.grade.uniforms; g.uSpeed.value = 0;
    this.stage.render(this.view, dt);
  }
}
