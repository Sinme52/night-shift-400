// NIGHT SHIFT 400 — レース画面（埠頭＋2台＋カメラ＋演出）
//
// 物理（sim/race.js）の状態を毎フレーム読み取って、車の位置・姿勢・煙・炎・カメラへ反映する。
// こちらから物理へ書き込むことはない。

import * as THREE from 'three';
import { buildWorld, LANE_Z } from './world.js';
import { buildCar } from './carModel.js';
import { applyLampField } from './lighting.js';
import { Particles, makeRain } from './effects.js';
import { CAR_BY_ID } from '../data/cars.js';

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const V = () => new THREE.Vector3();

export const CAM_MODES = ['chase', 'hood', 'side'];

export class RaceView {
  /**
   * o: { player: {id, color, tune, plate}, rival: {...}|null, cond, playerLane: 1|-1, seed }
   */
  constructor(stage, o = {}) {
    this.stage = stage;
    const world = this.world = buildWorld({ seed: o.seed });
    this.scene = world.scene;
    this.time = 0;
    this.cars = [];
    this.smoke = new Particles(1400, false);
    this.fire = new Particles(500, true);
    this.smoke.points.layers.set(1); this.fire.points.layers.set(1);
    this.scene.add(this.smoke.points, this.fire.points);
    this.camPos = V(); this.camTgt = V(); this.flashPos = V();
    this.camOff = V(); this.camLook = V();
    this.envAt = V().set(-9, 1.1, 0);
    this.camMode = 'chase';
    this.view = {
      scene: this.scene, envAt: this.envAt, floor: { uniforms: world.uniforms },
      glowUniform: world.glows.material.uniforms.uScale, envDirty: true,
    };
    this.reset(o);
  }

  /** 車と天候を入れ替える（埠頭そのものは使い回す）。 */
  reset(o = {}) {
    this.lastReset = o;
    for (const c of this.cars) { this.scene.remove(c.car.group); c.car.dispose(); }
    this.cars = [];
    this.cond = o.cond || 'dry';
    this.world.setCondition(this.cond);
    this.world.setSignal(0, false);
    const lane = o.playerLane || 1;
    if (o.player) this.cars.push(this.addCar(o.player, lane * LANE_Z));
    if (o.rival) this.cars.push(this.addCar(o.rival, -lane * LANE_Z));
    if (this.rain) { this.scene.remove(this.rain); this.rain.geometry.dispose(); this.rain.material.dispose(); this.rain = null; }
    if (this.cond === 'wet') this.rain = makeRain(3200);
    else if (this.cond === 'damp') { this.rain = makeRain(700); this.rain.material.uniforms.uAlpha.value = 0.2; }
    if (this.rain) this.scene.add(this.rain);
    this.smoke.clear(); this.fire.clear();
    this.camOff.set(-7, 1.7, 0); this.camLook.set(12, 0.9, 0); this.fov = 52;
    this.shake = 0; this.jolt = 0; this.flash = 0; this.speedFx = 0;
    this.view.envDirty = true;
  }

  addCar(def, z) {
    const data = CAR_BY_ID[def.id];
    const car = buildCar(def.id, { color: def.color, tune: def.tune, plate: def.plate, driver: true });
    car.group.traverse(obj => {
      obj.layers.set(1);
      if (obj.isMesh && obj.material && obj.material.isMeshStandardMaterial) applyLampField(obj.material);
    });
    car.shadow.layers.set(2);
    car.group.position.set(-9 - car.dims.L / 2, 0, z);
    car.setLights(true, 0);
    this.scene.add(car.group);
    // ヘッドライト（周囲の壁や人を照らす。路面の光だまりは路面シェーダー側）
    const spot = new THREE.SpotLight(0xfff0d8, 420, 70, 0.42, 0.7, 1.7);
    const fx = car.dims.L / 2;
    spot.position.set(fx - 0.2, 0.62, 0); spot.target.position.set(fx + 20, 0.1, 0);
    car.group.add(spot, spot.target);
    return {
      car, data, z, x: -9 - car.dims.L / 2, prevX: -9 - car.dims.L / 2, driveAng: 0, rollAng: 0, pitch: 0, smokeAcc: 0, nosAcc: 0, blownAcc: 0, brake: 0,
      exhaustTune: (def.tune?.exhaust || 0), turbo: !!(data.engine.turbo || (def.tune?.turbo || 0) > 0),
    };
  }

  setCamMode(m) { this.camMode = m; }
  nextCamMode() { this.camMode = CAM_MODES[(CAM_MODES.indexOf(this.camMode) + 1) % CAM_MODES.length]; return this.camMode; }

  /** レースからのイベント（シフト・リミッター・ブローなど）で演出を出す。 */
  handleEvent(e) {
    if (e.type === 'light') this.world.setSignal(e.n, false);
    else if (e.type === 'green') this.world.setSignal(0, true);
    else if (e.type === 'phase' && (e.phase === 'staging' || e.phase === 'burnout')) this.world.setSignal(0, false);
    else if (e.type === 'veh') {
      const c = this.cars[e.who === 'player' ? 0 : 1];
      if (!c) return;
      const t = e.ev.type;
      if (t === 'shift' && e.ev.to > e.ev.from && e.ev.from >= 1) {
        if (c.exhaustTune > 0 || c.turbo) this.backfire(c, 0.6 + 0.25 * c.exhaustTune);
        if (e.who === 'player') this.jolt = 1;
      } else if (t === 'limiter') this.backfire(c, 0.35);
      else if (t === 'bov') this.backfire(c, 0.3);
      else if (t === 'blown') {
        this.backfire(c, 1.6);
        for (let i = 0; i < 40; i++) this.smoke.emit(c.x + c.car.dims.L * 0.3 + (Math.random() - 0.5), 0.8, c.z + (Math.random() - 0.5) * 1.2,
          c.v * 0.8 + (Math.random() - 0.5) * 3, 1 + Math.random() * 3, (Math.random() - 0.5) * 3, 0.8, 2.6, 2.4 + Math.random(), 0.75, 0.75, 0.78, 0.5, 0.8);
      }
    }
  }

  backfire(c, power) {
    const ex = c.car.lightPos.exhaust;
    if (!ex.length) return;
    for (const p of ex) {
      const x = c.x + p.x, y = p.y + 0.02, z = c.z + p.z;
      const n = Math.round(5 * power) + 2;
      for (let i = 0; i < n; i++) {
        const hot = Math.random();
        this.fire.emit(x - Math.random() * 0.1, y, z, (c.v || 0) - 2 - Math.random() * 7 * power, (Math.random() - 0.3) * 1.2, (Math.random() - 0.5) * 1.4,
          0.16 + Math.random() * 0.2 * power, 0.9, 0.07 + Math.random() * 0.11, 3.2, 0.9 + hot * 1.4, 0.25 + hot * 0.9, 1, 3.5);
      }
    }
    this.flash = Math.max(this.flash, 9 * power);
    this.flashPos.set(c.x + ex[0].x - 0.8, 0.3, c.z);
  }

  /** 物理の状態を絵に反映する。race が null のとき（タイトルなど）は車を置いたままにする。 */
  sync(race, dt) {
    this.time += dt;
    if (race) {
      const sides = [race.player, race.rival];
      for (let i = 0; i < this.cars.length; i++) this.syncCar(this.cars[i], sides[i], dt, race);
    }
    // 路面に落とすヘッドライトの光
    const uh = this.world.uniforms.uHead.value;
    for (let i = 0; i < 2; i++) {
      const c = this.cars[i];
      if (c) uh[i].set(c.x + c.car.dims.L / 2 - 0.3, 0.6, c.z, 1); else uh[i].set(0, 0, 0, 0);
    }
    this.flash *= Math.exp(-dt * 16);
    this.world.uniforms.uFlash.value.set(this.flashPos.x, this.flashPos.y, this.flashPos.z, this.flash);
    this.jolt *= Math.exp(-dt * 9);
  }

  syncCar(c, side, dt, race) {
    const v = side.veh, car = c.car, r = car.dims.tireR;
    c.prevX = c.x; c.x = side.dispX - car.dims.L / 2; c.v = v.v;
    car.group.position.x = c.x;
    const dRoll = (c.x - c.prevX) / r, dDrive = v.ww * dt;
    c.rollAng -= dRoll;
    c.driveAng -= Math.abs(dDrive) > Math.abs(dRoll) ? dDrive : dRoll;
    if (c.driveAng < -1e4) c.driveAng += 1e4; if (c.rollAng < -1e4) c.rollAng += 1e4;
    const layout = c.data.layout;
    const squat = layout === 'FF' ? 0.0026 : 0.0042;
    const tgt = clamp(v.a * squat, -0.035, 0.05) + (v.wheelie ? 0.03 : 0);
    c.pitch += (tgt - c.pitch) * Math.min(1, dt * 7);
    const rpm = v.rpm;
    const vib = v.stalled || v.blown ? 0 : Math.sin(this.time * rpm * 0.105) * 0.0012 * (0.35 + v.throttle) * (1 - clamp(v.v / 30));
    car.setPose(c.driveAng, c.rollAng, c.pitch, vib, layout);
    const braking = side.finished ? 1 : 0;
    c.brake += (braking - c.brake) * Math.min(1, dt * 12);
    car.setLights(true, c.brake);

    // ---- タイヤスモーク
    const ss = Math.abs(v.slipSpeed);
    if (ss > 1.6 && v.gear > 0 && !v.stalled) {
      const heat = clamp((v.tireTemp - 15) / 70, 0.25, 1);
      const rate = clamp((ss - 1.6) / 11) * heat * (this.cond === 'wet' ? 0.35 : 1);
      c.smokeAcc += rate * 150 * dt;
      const axles = layout === '4WD' ? [car.dims.xRA, car.dims.xFA] : layout === 'FF' ? [car.dims.xFA] : [car.dims.xRA];
      const hw = car.dims.W / 2 - 0.16;
      while (c.smokeAcc >= 1) {
        c.smokeAcc -= 1;
        const ax = axles[(Math.random() * axles.length) | 0], sd = Math.random() < 0.5 ? -1 : 1;
        const g = 0.52 + Math.random() * 0.12;
        this.smoke.emit(c.x + ax - 0.25 - Math.random() * 0.3, 0.12 + Math.random() * 0.15, c.z + sd * hw + (Math.random() - 0.5) * 0.15,
          v.v * 0.55 - 1.5 - Math.random() * 3.5 * rate, 0.5 + Math.random() * 1.6, sd * (0.3 + Math.random() * 1.3),
          0.45 + Math.random() * 0.3, 1.5 + 1.6 * rate, 1.6 + Math.random() * 1.8, g * 1.02, g * 0.96, g * 0.9, 0.16 + 0.16 * rate, 0.9);
      }
    } else if (this.cond !== 'dry' && v.v > 8) {
      // 濡れた路面の水しぶき
      c.smokeAcc += clamp(v.v / 50) * (this.cond === 'wet' ? 70 : 22) * dt;
      const hw = car.dims.W / 2 - 0.16;
      while (c.smokeAcc >= 1) {
        c.smokeAcc -= 1;
        const sd = Math.random() < 0.5 ? -1 : 1;
        this.smoke.emit(c.x + car.dims.xRA - 0.5, 0.15, c.z + sd * hw, v.v * 0.7, 0.8 + Math.random() * 1.4, sd * Math.random(),
          0.4, 2.4, 0.55 + Math.random() * 0.4, 0.5, 0.52, 0.56, 0.12, 1.4);
      }
    }
    // ---- NOS の青い炎
    if (v.nosActive) {
      c.nosAcc += 90 * dt;
      while (c.nosAcc >= 1) {
        c.nosAcc -= 1;
        for (const p of car.lightPos.exhaust) this.fire.emit(c.x + p.x, p.y + 0.02, c.z + p.z, v.v - 3 - Math.random() * 6, (Math.random() - 0.4) * 0.6, (Math.random() - 0.5) * 0.6,
          0.14 + Math.random() * 0.1, 0.5, 0.06 + Math.random() * 0.06, 0.5, 1.2, 3.6, 1, 3);
      }
    }
    // ---- ブロー後の白煙
    if (v.blown) {
      c.blownAcc += 26 * dt;
      while (c.blownAcc >= 1) {
        c.blownAcc -= 1;
        this.smoke.emit(c.x + car.dims.L * 0.3, 0.75, c.z + (Math.random() - 0.5) * 0.9, v.v * 0.7, 0.8 + Math.random() * 1.2, (Math.random() - 0.5) * 1.2,
          0.6, 2.2, 2.2 + Math.random(), 0.72, 0.72, 0.75, 0.3, 0.7);
      }
    }
  }

  /** カメラ。phase が burnout のあいだは2台のまわりをゆっくり回る。 */
  updateCamera(dt, race) {
    const cam = this.stage.camera, c = this.cars[0];
    if (!c) return;
    const v = race ? race.player.veh : null;
    const speed = v ? v.v : 0, sp = clamp(speed / 75);
    const phase = race ? race.phase : 'idle';
    let off = V(), look = V(), fov, rate = 3.5, shakeK = 1;
    const lz = c.z, shape = c.car.shape, dims = c.car.dims;
    if (phase === 'burnout' || phase === 'idle') {
      const a = this.time * 0.2 + 2.4;
      off.set(Math.cos(a) * 8.2 + 0.5, 1.05 + 0.35 * Math.sin(a * 0.7), Math.sin(a) * 4.5 - lz);
      look.set(0.2, 0.62, -lz * 0.8); fov = 40; rate = 50; shakeK = 0.2;
    } else if (this.camMode === 'hood') {
      off.set(c.car.profile.xws0 + 0.34, shape.cowl + 0.16, 0); look.set(40, shape.cowl - 1.6, -lz * 0.25); fov = 62 + 10 * sp;
    } else if (this.camMode === 'side') {
      off.set(4.6 + sp * 2.5, 0.62, Math.sign(lz) * 2.9); look.set(-0.6, 0.62, -lz * 0.9); fov = 46; shakeK = 0.5;
    } else {
      const a = v ? clamp(v.a / 12, -0.5, 1) : 0;
      off.set(-6.6 - 0.9 * sp - 0.5 * a, 1.75 + 0.25 * sp, -lz * 0.42); look.set(14, 0.95, -lz * 0.55); fov = 51 + 15 * sp;
    }
    const k = 1 - Math.exp(-dt * rate);
    this.camOff.lerp(off, k); this.camLook.lerp(look, k);
    this.fov += (fov - this.fov) * (1 - Math.exp(-dt * 4));
    this.camPos.set(c.x + this.camOff.x, this.camOff.y, c.z + this.camOff.z);
    this.camTgt.set(c.x + this.camLook.x, this.camLook.y, c.z + this.camLook.z);
    // 揺れ
    const t = this.time, amp = (0.002 + 0.016 * sp * sp + 0.02 * this.jolt) * shakeK;
    this.camPos.y += (Math.sin(t * 37.1) + Math.sin(t * 59.3 + 1.3)) * amp * 0.5;
    this.camPos.z += (Math.sin(t * 31.7 + 0.6) + Math.sin(t * 47.9)) * amp * 0.4;
    if (this.camPos.y < 0.18) this.camPos.y = 0.18;
    cam.position.copy(this.camPos); cam.up.set(0, 1, 0); cam.lookAt(this.camTgt);
    if (Math.abs(cam.fov - this.fov) > 0.01) { cam.fov = this.fov; cam.updateProjectionMatrix(); }
    this.envAt.set(c.x, 1.0, c.z);
    this.speedFx = sp * sp * (this.camMode === 'side' && phase !== 'burnout' ? 0.25 : 1);
  }

  /** タイトル画面などで使う、自由なカメラ位置の指定。 */
  setFreeCamera(pos, tgt, fov = 40) {
    const cam = this.stage.camera;
    cam.position.copy(pos); cam.up.set(0, 1, 0); cam.lookAt(tgt);
    if (cam.fov !== fov) { cam.fov = fov; cam.updateProjectionMatrix(); }
    this.envAt.set(this.cars[0] ? this.cars[0].x : pos.x, 1.0, this.cars[0] ? this.cars[0].z : 0);
    this.speedFx = 0;
  }

  render(dt) {
    const st = this.stage, cam = st.camera;
    cam.userData.pxScale = st.pxScale();
    this.world.update(this.time, dt, cam);
    this.smoke.update(dt, cam.userData.pxScale); this.fire.update(dt, cam.userData.pxScale);
    if (this.rain) {
      const u = this.rain.material.uniforms;
      u.uTime.value = this.time; u.uCam.value.copy(cam.position);
      const cv = this.cars[0] ? (this.cars[0].v || 0) : 0;
      u.uVel.value.set(-cv * 0.45 - 1, -16, 0);
    }
    const g = st.grade.uniforms;
    g.uSpeed.value += (this.speedFx - g.uSpeed.value) * Math.min(1, dt * 5);
    g.uFlash.value = 0;
    st.render(this.view, dt);
  }

  dispose() {
    for (const c of this.cars) c.car.dispose();
    this.scene.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) { const ms = Array.isArray(o.material) ? o.material : [o.material]; for (const m of ms) { for (const k in m) if (m[k] && m[k].isTexture && m[k] !== this.stage.cubeRT.texture) m[k].dispose(); m.dispose(); } }
    });
  }
}
