// NIGHT SHIFT 400 — レンダラー本体
//
// 1フレームの流れ:
//   (1) 環境キューブマップ（車体に映り込む街路灯など）を数フレームおきに更新
//   (2) 路面の鏡像を描いて、濡れたアスファルトの反射に使う
//   (3) 本番描画 → ブルーム → 色調整（周辺減光・粒子・色収差）→ トーンマッピング

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

export const QUALITY = {
  low: { scale: 0.7, refl: 0, cube: 10, cubeSize: 64, bloom: true, maxDpr: 1 },
  medium: { scale: 1, refl: 0.5, cube: 4, cubeSize: 128, bloom: true, maxDpr: 1.25 },
  high: { scale: 1, refl: 0.75, cube: 2, cubeSize: 256, bloom: true, maxDpr: 2 },
};

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null }, uTime: { value: 0 }, uSpeed: { value: 0 }, uVignette: { value: 1 },
    uFlash: { value: 0 }, uTint: { value: new THREE.Vector3(1, 1, 1) }, uGrain: { value: 0.035 }, uFade: { value: 0 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse; uniform float uTime, uSpeed, uVignette, uFlash, uGrain, uFade; uniform vec3 uTint;
    varying vec2 vUv;
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      vec2 c = vUv - 0.5;
      float r2 = dot(c, c);
      // 速度感：周辺だけを放射状に流す＋色収差
      vec3 col = vec3(0.0);
      float amt = uSpeed * r2 * 0.09;
      if (amt > 0.0005) {
        for (int i = 0; i < 6; i++) {
          float k = 1.0 - amt * float(i) / 5.0;
          col += texture2D(tDiffuse, 0.5 + c * k).rgb;
        }
        col /= 6.0;
      } else col = texture2D(tDiffuse, vUv).rgb;
      float ca = (0.0012 + uSpeed * 0.0035) * r2 * 4.0;
      col.r = mix(col.r, texture2D(tDiffuse, 0.5 + c * (1.0 + ca)).r, 0.85);
      col.b = mix(col.b, texture2D(tDiffuse, 0.5 + c * (1.0 - ca)).b, 0.85);
      // 色調：影を青緑へ、ハイライトを暖色へ
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(col, col * vec3(0.86, 1.0, 1.10), (1.0 - smoothstep(0.0, 0.35, l)) * 0.55);
      col = mix(col, col * vec3(1.06, 1.0, 0.93), smoothstep(0.4, 2.0, l) * 0.5);
      col *= uTint;
      col *= 1.0 - uVignette * smoothstep(0.12, 0.85, r2 * 1.9) * 0.78;
      col += uFlash;
      col += (hash(vUv * vec2(1920.0, 1080.0) + fract(uTime) * 91.7) - 0.5) * uGrain * (0.35 + l);
      col *= 1.0 - uFade;
      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }`,
};

/** 水平面（y = 0）の鏡像を描く。 */
export class PlanarReflection {
  constructor() {
    this.rt = new THREE.WebGLRenderTarget(256, 256, {
      type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    });
    this.cam = new THREE.PerspectiveCamera();
    this.cam.layers.set(0); this.cam.layers.enable(1);
    this.matrix = new THREE.Matrix4();
    this._p = new THREE.Vector3(); this._t = new THREE.Vector3(); this._u = new THREE.Vector3();
  }
  setSize(w, h) { this.rt.setSize(Math.max(64, w | 0), Math.max(64, h | 0)); }
  render(renderer, scene, camera) {
    const c = this.cam;
    camera.updateMatrixWorld();
    this._p.setFromMatrixPosition(camera.matrixWorld);
    this._t.set(0, 0, -1).transformDirection(camera.matrixWorld).add(this._p);
    this._u.set(0, 1, 0).transformDirection(camera.matrixWorld);
    c.position.set(this._p.x, -this._p.y, this._p.z);
    c.up.set(this._u.x, -this._u.y, this._u.z);
    c.lookAt(this._t.x, -this._t.y, this._t.z);
    c.fov = camera.fov; c.aspect = camera.aspect; c.near = camera.near; c.far = camera.far;
    c.updateProjectionMatrix(); c.updateMatrixWorld();
    c.userData.pxScale = this.rt.height / (2 * Math.tan(c.fov * Math.PI / 360));
    this.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.matrix.multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(scene, c);
    renderer.setRenderTarget(prev);
  }
}

export class Stage {
  constructor(canvas, quality = 'high') {
    this.canvas = canvas;
    const renderer = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 1);
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.08, 4000);
    this.camera.layers.enable(1); this.camera.layers.enable(2);
    this.reflection = new PlanarReflection();
    this.composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }));
    this.renderPass = new RenderPass(new THREE.Scene(), this.camera);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, 0.6, 1.0);
    this.grade = new ShaderPass(GradeShader);
    this.output = new OutputPass();
    // 実機GPUで NaN / Inf の画素が1つでも出ると、ブルームの縮小で黒い四角に広がる。ブルームの前に必ず潰す。
    this.sanitize = new ShaderPass({
      uniforms: { tDiffuse: { value: null } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
        void main(){ vec3 c = texture2D(tDiffuse, vUv).rgb;
          if (!(c.r >= 0.0 && c.g >= 0.0 && c.b >= 0.0)) c = vec3(0.0);
          gl_FragColor = vec4(min(c, vec3(48.0)), 1.0); }`,
    });
    this.composer.addPass(this.renderPass); this.composer.addPass(this.sanitize); this.composer.addPass(this.bloom); this.composer.addPass(this.grade); this.composer.addPass(this.output);
    this.frame = 0; this.time = 0;
    this.cube = null;
    this.setQuality(quality);
    this.resize();
  }

  setQuality(q) {
    this.qualityName = q; this.q = QUALITY[q] || QUALITY.high;
    if (this.cubeRT) this.cubeRT.dispose();
    this.cubeRT = new THREE.WebGLCubeRenderTarget(this.q.cubeSize, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    this.cubeCam = new THREE.CubeCamera(0.3, 3000, this.cubeRT);
    this.cubeCam.layers.set(0); this.cubeCam.layers.enable(3);
    this.cubeDirty = true;
    this.resize();
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, this.q.maxDpr) * this.q.scale;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.reflection.setSize(w * dpr * (this.q.refl || 0.25), h * dpr * (this.q.refl || 0.25));
    this.width = w; this.height = h; this.bufH = h * dpr;
  }

  pxScale(camera = this.camera) { return this.bufH / (2 * Math.tan(camera.fov * Math.PI / 360)); }

  /**
   * シーンを1枚描く。
   * view: { scene, envAt（環境マップを撮る位置）, floor: { uniforms（tRefl / uReflMatrix / uReflOn を持つ） }, glowUniform }
   */
  render(view, dt) {
    const r = this.renderer, cam = this.camera;
    this.time += dt; this.frame++;
    cam.userData.pxScale = this.pxScale();
    // (1) 環境キューブ
    if (view.envAt && (this.cubeDirty || view.envDirty || this.lastView !== view || (!view.envStatic && this.q.cube > 0 && this.frame % this.q.cube === 0))) {
      this.lastView = view;
      this.cubeCam.position.copy(view.envAt);
      const env = view.scene.environment;
      if (view.glowUniform) view.glowUniform.value = this.q.cubeSize * 0.5;
      if (view.hideForEnv) for (const o of view.hideForEnv) o.visible = false;
      this.cubeCam.update(r, view.scene);
      if (view.hideForEnv) for (const o of view.hideForEnv) o.visible = true;
      this.cubeRT.texture.needsPMREMUpdate = true;
      if (env !== this.cubeRT.texture) view.scene.environment = this.cubeRT.texture;
      this.cubeDirty = false; view.envDirty = false;
    }
    // (2) 路面の鏡像
    if (view.floor) {
      const u = view.floor.uniforms;
      if (this.q.refl > 0) {
        if (view.glowUniform) view.glowUniform.value = this.reflection.rt.height / (2 * Math.tan(cam.fov * Math.PI / 360));
        if (view.hideForRefl) for (const o of view.hideForRefl) o.visible = false;
        this.reflection.render(r, view.scene, cam);
        if (view.hideForRefl) for (const o of view.hideForRefl) o.visible = true;
        u.tRefl.value = this.reflection.rt.texture; u.uReflMatrix.value.copy(this.reflection.matrix); u.uReflOn.value = 1;
      } else u.uReflOn.value = 0;
    }
    if (view.glowUniform) view.glowUniform.value = cam.userData.pxScale;
    // (3) 本番
    this.renderPass.scene = view.scene; this.renderPass.camera = cam;
    this.grade.uniforms.uTime.value = this.time;
    this.composer.render(dt);
  }
}
