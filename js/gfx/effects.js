// NIGHT SHIFT 400 — パーティクル（タイヤスモーク／炎／雨）

import * as THREE from 'three';

function puffTexture(soft) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  if (soft) {
    // もくもくした煙：ずらした円をいくつも重ねる
    for (let i = 0; i < 26; i++) {
      const a = (i * 2.399) % 6.283, r = 10 + (i * 7 % 26);
      const x = 64 + Math.cos(a) * r, y = 64 + Math.sin(a) * r, rad = 22 + (i * 13 % 18);
      const gr = g.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, 'rgba(255,255,255,0.20)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    }
  } else {
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.3, 'rgba(255,255,255,0.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  }
  return new THREE.CanvasTexture(c);
}

/** 汎用パーティクル。additive = true で炎・火花、false で煙。 */
export class Particles {
  constructor(max, additive) {
    this.max = max; this.n = 0; this.cursor = 0;
    this.p = new Float32Array(max * 3); this.v = new Float32Array(max * 3);
    this.c = new Float32Array(max * 4); this.s = new Float32Array(max);
    this.life = new Float32Array(max); this.ttl = new Float32Array(max);
    this.grow = new Float32Array(max); this.a0 = new Float32Array(max); this.drag = new Float32Array(max);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.p, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.c, 4));
    geo.setAttribute('size', new THREE.BufferAttribute(this.s, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { tMap: { value: puffTexture(!additive) }, uScale: { value: 600 } },
      vertexShader: `attribute float size; attribute vec4 color; varying vec4 vC; uniform float uScale;
        void main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
          gl_PointSize = min(900.0, size * uScale / max(-mv.z, 0.3)); }`,
      fragmentShader: additive
        ? `uniform sampler2D tMap; varying vec4 vC; void main(){ float a = texture2D(tMap, gl_PointCoord).a; gl_FragColor = vec4(vC.rgb * a * vC.a, 1.0); }`
        : `uniform sampler2D tMap; varying vec4 vC; void main(){ float a = texture2D(tMap, gl_PointCoord).a * vC.a; if (a < 0.004) discard; gl_FragColor = vec4(vC.rgb, a); }`,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false; this.points.renderOrder = additive ? 6 : 5;
    this.geo = geo; this.mat = mat;
  }

  emit(x, y, z, vx, vy, vz, size, grow, ttl, r, g, b, a, drag = 1.2) {
    const i = this.cursor; this.cursor = (this.cursor + 1) % this.max;
    this.p[i * 3] = x; this.p[i * 3 + 1] = y; this.p[i * 3 + 2] = z;
    this.v[i * 3] = vx; this.v[i * 3 + 1] = vy; this.v[i * 3 + 2] = vz;
    this.c[i * 4] = r; this.c[i * 4 + 1] = g; this.c[i * 4 + 2] = b; this.c[i * 4 + 3] = a;
    this.s[i] = size; this.grow[i] = grow; this.life[i] = ttl; this.ttl[i] = ttl; this.a0[i] = a; this.drag[i] = drag;
  }

  update(dt, pxScale) {
    const { p, v, c, s, life, ttl, grow, a0, drag, max } = this;
    for (let i = 0; i < max; i++) {
      if (life[i] <= 0) { if (c[i * 4 + 3] !== 0) c[i * 4 + 3] = 0; continue; }
      life[i] -= dt;
      const k = Math.max(0, 1 - drag[i] * dt);
      v[i * 3] *= k; v[i * 3 + 1] *= k; v[i * 3 + 2] *= k;
      p[i * 3] += v[i * 3] * dt; p[i * 3 + 1] += v[i * 3 + 1] * dt; p[i * 3 + 2] += v[i * 3 + 2] * dt;
      if (p[i * 3 + 1] < 0.05) { p[i * 3 + 1] = 0.05; v[i * 3 + 1] = Math.abs(v[i * 3 + 1]) * 0.3; }
      s[i] += grow[i] * dt;
      const t = Math.max(0, life[i] / ttl[i]);
      c[i * 4 + 3] = a0[i] * Math.min(1, t * 1.6) * Math.min(1, (1 - t) * 12);
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
    this.geo.attributes.size.needsUpdate = true;
    this.mat.uniforms.uScale.value = pxScale;
  }

  clear() { this.life.fill(0); this.c.fill(0); this.geo.attributes.color.needsUpdate = true; }
}

/** 雨。頂点シェーダーだけで動かす（カメラの周りの箱の中を循環）。 */
export function makeRain(count = 2600) {
  const base = new Float32Array(count * 6), end = new Float32Array(count * 2), seed = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const x = Math.random() * 60, y = Math.random() * 26, z = Math.random() * 40, sd = Math.random();
    base.set([x, y, z, x, y, z], i * 6); end.set([0, 1], i * 2); seed.set([sd, sd], i * 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(base, 3));
  geo.setAttribute('end', new THREE.BufferAttribute(end, 1));
  geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    uniforms: { uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uVel: { value: new THREE.Vector3(0, -16, 0) }, uAlpha: { value: 0.32 } },
    vertexShader: `attribute float end; attribute float seed; uniform float uTime; uniform vec3 uCam, uVel; varying float vA;
      void main(){ vec3 box = vec3(60.0, 26.0, 40.0);
        // 落下は常に真下。uVel は「カメラから見た流れ」で、筋の向きと長さだけを決める
        vec3 p = position + vec3(0.6, -16.0, 0.0) * uTime * (0.8 + seed * 0.4);
        p = mod(p - uCam + box * 0.5, box) - box * 0.5 + uCam;
        float vl = max(length(uVel), 1e-4);
        p += uVel / vl * end * (0.5 + seed * 0.5) * min(0.9, 0.022 * vl);
        vA = (1.0 - end) * 0.9 + 0.1;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
    fragmentShader: `uniform float uAlpha; varying float vA; void main(){ gl_FragColor = vec4(vec3(0.75, 0.80, 0.95) * uAlpha * vA, 1.0); }`,
  });
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false; lines.renderOrder = 7;
  return lines;
}
