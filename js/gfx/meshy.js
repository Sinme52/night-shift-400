// Meshy（画像から 3D モデルを作る AI）で作った車体データ（js/gfx/meshy/<車ID>.js）の読み込みと表示。
//
// データは tools/meshy/prepare.py が Meshy の出力（GLB）から作る：ホイールを外し、ゲームの寸法に合わせ、
// 三角形を減らし、色・粗さ・金属感を焼き直したもの。車体は1枚のテクスチャで色が付いているので、
//   ・塗装色の変更 … 塗装のマスクを使って、テクスチャをその場で塗り直す
//   ・ライトの点灯 … ライトの部分だけ別の材質にして、発光の強さを変える
// という形でゲームの仕組みにつなぐ。ホイール、ナンバー、マフラー、影はゲーム側のものを使う。
// 用意のない車・読み込めないとき・無効のときは、Blender 作り込み版（なければ自動生成）が使われる。
//
// 車両データに model: 'meshy' と書いてある車は、Meshy のモデルがそのまま「その車の車体」で、Blender 作り込み版がない。
// その車では、設定が「高精細」でも Meshy 版を使う（「標準」のときだけ自動生成の代役になる）。
import * as THREE from 'three';
import { CARS } from '../data/cars.js';
import { decodeAsset, loadSculpt, sculptAsset, sculptEnabled } from './sculpt.js';

const ONLY = new Set(CARS.filter(c => c.model === 'meshy').map(c => c.id));     // 車体が Meshy 製の車
const AVAILABLE = new Set(CARS.map(c => c.id));      // Meshy 版の車体がある車（全車）
const cache = new Map();                    // id → { promise, asset }
let enabled = false;

export function setMeshyEnabled(on) { enabled = !!on; }
export function meshyEnabled() { return enabled; }
export function hasMeshy(id) { return AVAILABLE.has(id); }
const usable = id => enabled || (ONLY.has(id) && sculptEnabled());

/** 読み込み済みなら Meshy 版の車体データを返す（同期）。まだなら null。 */
export function meshyAsset(id) {
  if (!usable(id)) return null;
  const e = cache.get(id);
  return e ? e.asset : null;
}

export function loadMeshy(id) {
  if (!AVAILABLE.has(id)) return Promise.resolve(null);
  let e = cache.get(id);
  if (!e) {
    e = { asset: null, promise: null };
    e.promise = import(`./meshy/${id}.js`).then(m => prepare(m.default)).then(a => { e.asset = a; return a; }).catch(() => null);
    cache.set(id, e);
  }
  return e.promise;
}

/** その車でいま使える車体データ（Meshy 版 → Blender 作り込み版）を読み込む。 */
export function loadBody(id) {
  return Promise.all([loadSculpt(id), usable(id) ? loadMeshy(id) : null]).then(([a, b]) => b || a);
}

/** 読み込み済みのうち、いちばん上等な車体の種類。 */
export function bestBody(id) { return meshyAsset(id) ? 'meshy' : sculptAsset(id) ? 'sculpt' : 'proc'; }

async function prepare(b64) {
  const a = decodeAsset(b64);
  const size = a.head.tex;
  const pixels = async (name, type) => {
    const [off, len] = a.head.files[name];
    const bmp = await createImageBitmap(new Blob([new Uint8Array(a.buf, off, len)], { type }));
    const c = document.createElement('canvas'); c.width = c.height = size;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0, size, size);
    if (bmp.close) bmp.close();
    return { canvas: c, data: g.getImageData(0, 0, size, size).data };
  };
  const [base, mat, aux] = await Promise.all([pixels('base', 'image/jpeg'), pixels('mat', 'image/jpeg'), pixels('aux', 'image/png')]);
  // 発光: もとの色 × 灯火のマスク（G = ヘッドライト、B = テールランプ）
  const em = document.createElement('canvas'); em.width = em.height = size;
  const eg = em.getContext('2d');
  const ed = eg.createImageData(size, size);
  for (let i = 0; i < ed.data.length; i += 4) {
    const k = Math.max(aux.data[i + 1], aux.data[i + 2]) / 255;
    ed.data[i] = base.data[i] * k; ed.data[i + 1] = base.data[i + 1] * k; ed.data[i + 2] = base.data[i + 2] * k; ed.data[i + 3] = 255;
  }
  eg.putImageData(ed, 0, 0);
  const paint = new Uint8Array(size * size);
  for (let i = 0; i < paint.length; i++) paint[i] = aux.data[i * 4];
  const tex = (canvas, srgb) => {
    const t = new THREE.CanvasTexture(canvas);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  };
  return { id: a.id, size, meshes: a.meshes, plates: a.head.plates || {}, wheels: a.head.wheels || null, exhaust: a.head.exhaust || null, fit: a.head.fit || null, base: base.data, paint, matTex: tex(mat.canvas, false), emTex: tex(em, true) };
}

/**
 * Meshy 版の車体を1台ぶん作る。
 * 戻り値: { meshes, setColor(色), setLights(ヘッドライトの強さ, テールランプの強さ), dispose() }
 */
export function makeMeshyBody(asset, color) {
  const size = asset.size;
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
  const g = canvas.getContext('2d');
  const img = g.createImageData(size, size);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8;
  const body = new THREE.MeshPhysicalMaterial({
    map, roughnessMap: asset.matTex, metalnessMap: asset.matTex, clearcoatMap: asset.matTex,
    roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.15,
  });
  const lamp = () => { const m = body.clone(); m.emissiveMap = asset.emTex; m.emissive = new THREE.Color(0xffffff); m.emissiveIntensity = 0; return m; };
  const head = lamp(), tail = lamp();
  const meshes = asset.meshes.map(e => new THREE.Mesh(e.geometry, e.key === 'meshy:head' ? head : e.key === 'meshy:tail' ? tail : body));
  const tmp = new THREE.Color();
  const api = {
    meshes,
    /** 塗装の部分（マスク）だけ、明るさ × 塗装色 で塗り直す。 */
    setColor(c) {
      tmp.set(c).convertLinearToSRGB();
      const r = tmp.r, gg = tmp.g, b = tmp.b, src = asset.base, pm = asset.paint, out = img.data;
      out.set(src);
      for (let i = 0, j = 0; i < pm.length; i++, j += 4) {
        const m = pm[i];
        if (!m) continue;
        const k = m / 255, k1 = 1 - k;
        out[j] = src[j] * (k1 + k * r); out[j + 1] = src[j + 1] * (k1 + k * gg); out[j + 2] = src[j + 2] * (k1 + k * b);
      }
      g.putImageData(img, 0, 0);
      map.needsUpdate = true;
    },
    setLights(headI, tailI) { head.emissiveIntensity = headI; tail.emissiveIntensity = tailI; },
    dispose() { map.dispose(); body.dispose(); head.dispose(); tail.dispose(); },
  };
  api.setColor(color);
  return api;
}
