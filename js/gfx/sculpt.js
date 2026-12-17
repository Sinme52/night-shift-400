// Blender で作り込んだ車体データ（js/gfx/sculpt/<車ID>.js）の読み込み。
//
// データは tools/sculpt/ の手順で、自動生成の車体をもとに Blender で加工したもの
// （ガラスの落とし込み、開口部とライトの掘り込み、陰影の焼き込み）。
// 読み込めないとき・無効にしたときは、自動生成の車体がそのまま使われる。
import * as THREE from 'three';
import { CARS } from '../data/cars.js';

const NONE = new Set(CARS.filter(c => c.model === 'meshy').map(c => c.id));      // 作り込み版のない車（車体が Meshy 製）
const cache = new Map();      // id → { promise, asset }（asset: null = まだ／失敗）
let enabled = true;

export function setSculptEnabled(on) { enabled = !!on; }
export function sculptEnabled() { return enabled; }

/** 読み込み済みなら作り込みデータを返す（同期）。まだなら null。 */
export function sculptAsset(id) {
  if (!enabled) return null;
  const e = cache.get(id);
  return e ? e.asset : null;
}

/** 作り込みデータを読み込む。失敗しても例外にせず null を返す。 */
export function loadSculpt(id) {
  if (NONE.has(id)) return Promise.resolve(null);
  let e = cache.get(id);
  if (!e) {
    e = { asset: null, promise: null };
    e.promise = import(`./sculpt/${id}.js`).then(m => { e.asset = decodeAsset(m.default); return e.asset; }).catch(() => null);
    cache.set(id, e);
  }
  return e.promise;
}

/** まとめて順番に読み込む（1台ずつ。通信を独り占めしない）。 */
export async function preloadSculpts(ids) {
  for (const id of ids) await loadSculpt(id);
}

/** 車体データ（base64）を形状に戻す。tools/meshy のデータも同じ形式（画像などは head.files に [位置, 長さ]、中身は buf）。 */
export function decodeAsset(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const hl = new DataView(bytes.buffer).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + hl)));
  const base = 4 + hl;
  const buf = bytes.buffer.slice(base);         // 4 バイト境界から始まる写し
  const meshes = head.meshes.map(e => {
    const g = new THREE.BufferGeometry();
    const q = new Uint16Array(buf, e.pos, e.nv * 3);
    const pos = new Float32Array(e.nv * 3);
    for (let i = 0; i < pos.length; i++) pos[i] = e.lo[i % 3] + q[i] / 65535 * e.span[i % 3];
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(buf, e.nor, e.nv * 3), 3, true));
    if (e.uv !== undefined) {
      const uq = new Uint16Array(buf, e.uv, e.nv * 2);
      const uv = new Float32Array(e.nv * 2);
      for (let i = 0; i < uv.length; i++) uv[i] = e.uvlo[i % 2] + uq[i] / 65535 * e.uvspan[i % 2];
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    }
    if (e.ao !== undefined) {
      const a = new Uint8Array(buf, e.ao, e.nv);
      const col = new Uint8Array(e.nv * 3);
      for (let i = 0; i < e.nv; i++) col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = a[i];
      g.setAttribute('color', new THREE.BufferAttribute(col, 3, true));
    }
    g.setIndex(new THREE.BufferAttribute(e.i32 ? new Uint32Array(buf, e.idx, e.ni) : new Uint16Array(buf, e.idx, e.ni), 1));
    g.computeBoundingSphere();
    return { key: e.key, order: e.order || 0, cabin: !!e.cabin, ao: e.ao !== undefined, geometry: g };
  });
  return { id: head.id, meshes, head, buf };
}
