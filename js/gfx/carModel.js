// NIGHT SHIFT 400 — 車体のプロシージャル生成
//
// 車体は「断面を前後に並べて面を張る（ロフト）」で作る。1つの断面は
//   床 → サイドシル → ドア面 → ショルダー → ガラス面 → ルーフ
// と一筆書きで、ボンネットやトランクの位置ではガラス面の高さが 0 に潰れる。
// ホイールアーチは、円周に頂点を寄せてから内側の三角形を抜いて「穴」にしている。
// 座標系: x = 前, y = 上, z = 右。原点は車体中心の地面。

import * as THREE from 'three';
import { sculptAsset } from './sculpt.js';
import { meshyAsset, makeMeshyBody } from './meshy.js';
import { SHAPES } from './carShapes.js';
import { CAR_BY_ID } from '../data/cars.js';
import { pchip, clamp, lerp, smoothstep } from '../sim/spec.js';

const SEG = { A: 0, B: 1, C: 2, D: 3, E: 4, F: 5, G: 6, H: 7 };
const CNT = [5, 4, 22, 5, 3, 7, 4, 12];      // 各区間の点数（A は中心点を含む）
const HALF_N = CNT.reduce((a, b) => a + b, 0);

// ------------------------------------------------------------------ 形状関数

function makeProfile(p, tireR) {
  const xF = p.L / 2, xR = -p.L / 2;
  const nx = d => xF - d;
  const xFA = xF - p.foh, xRA = xFA - p.wb;
  const xws0 = nx(p.ws0), xws1 = nx(p.ws1), xrg0 = nx(p.rg0), xrg1 = nx(p.rg1);
  const xMid = (xws0 + xrg1) / 2;
  const hoodMid = (xws0 + xF) / 2;
  const hTopF = pchip([
    [xR, p.tail], [xrg1, p.deck], [xMid, p.belt], [xws0, p.cowl],
    [hoodMid, (p.cowl + p.nose) / 2 + 0.035 + p.hoodBulge], [xF, p.nose],
  ]);
  const hTop = x => (x <= xR ? p.tail : x >= xF ? p.nose : hTopF(x));
  const roofC = (xws1 + xrg0) / 2, roofHalf = Math.max(0.2, (xws1 - xrg0) / 2);
  const gMax = p.H - p.belt;
  const gh = x => {
    if (x >= xws0 || x <= xrg1) return 0;
    const top = p.H - p.roofArc * ((x - roofC) / roofHalf) ** 2;
    let f = 1;
    if (x > xws1) f = 1 - Math.pow(1 - (xws0 - x) / (xws0 - xws1), 1.5 * p.wsCurve);
    else if (x < xrg0) f = 1 - Math.pow(1 - (x - xrg1) / (xrg0 - xrg1), 1.75 * p.rgCurve);
    return Math.max(0, (Math.min(top, p.H) - hTop(x)) * f);
  };
  const sq = (d, len, n) => (d >= len ? 1 : Math.pow(1 - Math.pow(1 - d / len, n), 1 / n));
  const flMax = Math.max(p.flareF, p.flareR);
  const wHalf = x => {
    const t = sq(xF - x, p.planF[0], p.planF[1]) * sq(x - xR, p.planR[0], p.planR[1]);
    let w = p.W / 2 - flMax;
    w -= p.waist * Math.exp(-(((x - xMid) / 0.7) ** 2));
    w += p.flareF * Math.exp(-(((x - xFA) / 0.36) ** 2)) + p.flareR * Math.exp(-(((x - xRA) / 0.4) ** 2));
    return Math.max(0, w * t);
  };
  const vTaper = x => sq(xF - x, p.sideF[0], p.sideF[1]) * sq(x - xR, p.sideR[0], p.sideR[1]);
  // 下側は短い範囲だけ丸める（バンパー下端が前から見て「への字」にならないように）
  const vTaperB = x => sq(xF - x, p.sideF[0] * 0.45, p.sideF[1] + 1.5) * sq(x - xR, p.sideR[0] * 0.45, p.sideR[1] + 1.5);
  const zc = x => lerp(p.zcR, p.zcF, clamp((x - xR) / p.L));
  const hBot = x => p.clr + 0.035 * smoothstep(xFA + 0.3, xF, x) + 0.07 * smoothstep(xRA - 0.3, xR, x);
  return { p, tireR, xF, xR, xFA, xRA, xws0, xws1, xrg0, xrg1, xMid, gMax, hTop, gh, wHalf, vTaper, vTaperB, zc, hBot };
}

/** 断面（右半分）の点列を返す。lat = 横方向, h = 高さ。 */
function section(P, x, out) {
  const p = P.p;
  const w = P.wHalf(x), sv = P.vTaper(x), zc = P.zc(x);
  const hb = zc - (zc - P.hBot(x)) * P.vTaperB(x);
  const hs = zc + (P.hTop(x) - zc) * sv;
  const g = P.gh(x);
  const hh = Math.max(1e-4, hs - hb);
  const rSill = Math.min(p.rSill, hh * 0.3, w * 0.5), rSh = Math.min(p.rSh, hh * 0.35, w * 0.5);
  const zW = hb + 0.46 * hh;
  const barrel = (lat, h) => {
    const u = (h - zW) / (0.54 * hh);
    return lat - p.bulge * sv * u * u * (u < 0 ? 2.1 : 1) * (w > 0 ? lat / w : 0);
  };
  // 側面の造形：キャラクターライン（折れ線）、サイドシルの段、ホイールアーチの張り出し
  const hC = hb + hh * p.creaseH + p.wedge * (P.xMid - x);
  const hR = hb + hh * p.rockerH;
  const cy = P.tireR, Ra = P.tireR * p.arch;
  const nearF = Math.abs(x - P.xFA) < Ra + 0.3, nearR = Math.abs(x - P.xRA) < Ra + 0.3;
  const rock = p.rocker * sv * smoothstep(P.xRA - 0.1, P.xRA + 0.15, x) * (1 - smoothstep(P.xFA - 0.15, P.xFA + 0.1, x));
  const feat = hy => {
    let d = 0;
    if (hy > hC) d -= p.crease * sv * (hy - hC) / Math.max(0.03, hs - hC);
    else if (hy > hR) { const u = (hy - hR) / Math.max(0.03, hC - hR); d -= p.scallop * sv * Math.sin(Math.PI * u) * (0.35 + 0.65 * u); }
    if (hy < hR + 0.014) d += rock * clamp((hR + 0.014 - hy) / 0.014);
    for (let q = 0; q < 2; q++) {
      if (q ? !nearR : !nearF) continue;
      const dx = x - (q ? P.xRA : P.xFA), dist = Math.hypot(dx, hy - cy) - Ra, k = q ? p.boxR : p.boxF;
      if (dist < 0.3) {
        d += p.archLip * Math.exp(-((dist / 0.045) ** 2));
        if (k > 0) d += k * (1 - smoothstep(0.02, p.boxW, dist)) * clamp((hy - hb) / 0.12);
      }
    }
    return d;
  };
  const side = (l, hy) => barrel(l, hy) + feat(hy);
  const wgBase = Math.max(0, w - rSh - p.inset * (w / (p.W / 2)));
  const wr = Math.max(0, wgBase - p.tumble * (g / P.gMax));
  const rR = Math.min(p.rRoof, g * 0.45, wr * 0.6);
  const top = hs + g;
  const cr = (g > 0.03 ? p.crown * 0.7 : p.crown) * sv;
  const lat = out.lat, h = out.h;
  let k = 0;
  const put = (a, b) => { lat[k] = a; h[k] = b; k++; };
  for (let i = 0; i < CNT[0]; i++) put((w - rSill) * i / (CNT[0] - 1), hb);
  for (let i = 1; i <= CNT[1]; i++) {
    const a = -Math.PI / 2 + (Math.PI / 2) * i / CNT[1];
    const hy = hb + rSill + rSill * Math.sin(a);
    put(side(w - rSill + rSill * Math.cos(a), hy), hy);
  }
  const s0 = hb + rSill, s1 = hs - rSh;
  // 折れ線の高さに必ず点が来るよう、最寄りの点をそこへ寄せる
  const n2 = CNT[2];
  const iC = clamp(Math.round((hC - s0) / (s1 - s0) * n2), 3, n2 - 1), iR = clamp(Math.round((hR - s0) / (s1 - s0) * n2), 1, iC - 2);
  for (let i = 1; i <= n2; i++) {
    let hy = lerp(s0, s1, i / n2);
    if (s1 - s0 > 0.2) { if (i === iC) hy = clamp(hC, s0, s1); else if (i === iR) hy = clamp(hR, s0, s1); else if (i === iR + 1) hy = clamp(hR + 0.014, s0, s1); }
    put(side(w, hy), hy);
  }
  for (let i = 1; i <= CNT[3]; i++) {
    const a = (Math.PI / 2) * i / CNT[3];
    const hy = hs - rSh + rSh * Math.sin(a);
    put(side(w - rSh + rSh * Math.cos(a), hy), hy);
  }
  const e0 = side(w - rSh, hs);
  for (let i = 1; i <= CNT[4]; i++) put(lerp(e0, Math.min(e0, wgBase), i / CNT[4]), hs);
  const wg = Math.min(e0, wgBase);
  for (let i = 1; i <= CNT[5]; i++) { const t = i / CNT[5]; put(lerp(wg, wr, t), hs + (g - rR) * t); }
  for (let i = 1; i <= CNT[6]; i++) {
    const a = (Math.PI / 2) * i / CNT[6];
    put(wr - rR + rR * Math.cos(a), top - rR + rR * Math.sin(a));
  }
  const yE = Math.max(1e-4, wr - rR);
  // ボンネット中央の盛り上がり（パワーバルジ）
  let hrK = 0, hrL = 0;
  if (p.hoodRidge && x > P.xws0) {
    const t = clamp((x - P.xws0) / (P.xF - P.xws0));
    hrK = p.hoodRidge[1] * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.8)), 0.7) * sv;
    hrL = p.hoodRidge[0] * yE * lerp(1, 0.72, t);
  }
  for (let i = 1; i <= CNT[7]; i++) {
    const y = yE * (1 - i / CNT[7]);
    let ridge = 0;
    if (hrK > 0) ridge = hrK * (1 - smoothstep(hrL - 0.022, hrL + 0.022, y));
    put(y, top + cr * (1 - (y / yE) ** 2) + ridge);
  }
  out.w = w; out.hb = hb; out.hs = hs; out.g = g; out.rSh = rSh; out.barrel = barrel; out.side = side; out.wr = wr; out.top = top;
  return out;
}

const segOf = [];
CNT.forEach((n, s) => { for (let i = 0; i < n; i++) segOf.push(s); });

function stations(P) {
  const xs = [];
  const add = x => { if (x >= P.xR && x <= P.xF) xs.push(x); };
  for (let x = P.xR; x <= P.xF + 1e-6; x += 0.05) add(x);
  const ends = [0, 0.003, 0.009, 0.02, 0.036, 0.058, 0.085, 0.12, 0.16, 0.21, 0.27, 0.34, 0.42];
  for (const d of ends) { add(P.xF - d); add(P.xR + d); }
  const Ra = P.tireR * P.p.arch + 0.08;
  for (const xa of [P.xFA, P.xRA]) for (let x = xa - Ra; x <= xa + Ra; x += 0.02) add(x);
  for (const x of [P.xws0, P.xws1, P.xrg0, P.xrg1, P.xws0 - 0.03, P.xrg1 + 0.03]) add(x);
  xs.sort((a, b) => a - b);
  const out = [xs[0]];
  for (let i = 1; i < xs.length; i++) if (xs[i] - out[out.length - 1] > 0.006) out.push(xs[i]);
  out[out.length - 1] = P.xF;
  return out;
}

// ------------------------------------------------------------------ ボディ

const HEAD = {
  slim: ['headSlim', 0.47, 0.088, 4], rect: ['headRect', 0.41, 0.128, 6], oval: ['headOval', 0.37, 0.155, 2.8],
  round1: ['headRound', 0.2, 0.19, 2], round2: ['headRound', 0.175, 0.175, 2],
};
/** 顔まわりの高さの基準（ライト、バンパー上端の線、ボンネット前端の線）。 */
function frontLayout(p) {
  const hd = p.headLamp;
  const headLat = p.W / 2 * (hd === 'round1' ? 0.68 : 0.66);
  const headH = hd === 'round1' ? p.nose - 0.005 : lerp(p.nose, p.zcF, 0.28) + 0.01;
  const headHt = HEAD[hd] ? HEAD[hd][2] : 0.06;
  const hBF = hd === 'popup' ? headH - 0.09 : hd === 'round1' ? p.zcF + 0.02 : headH - headHt / 2 - 0.02;
  const hHood = hd === 'popup' || hd === 'round1' ? Math.max(hBF + 0.03, p.nose - 0.02) : Math.min(p.nose - 0.004, headH + headHt / 2 + 0.014);
  return { hd, headLat, headH, headHt, hBF, hHood };
}

/** ドア後端の位置（2ドアは後輪アーチの手前、4ドアは前後ドアの境目）。 */
function doorRearX(P) {
  const p = P.p;
  return p.doors === 4 ? (P.xws1 + P.xrg0) / 2 + 0.05 : Math.max(P.xRA + P.tireR * p.arch + 0.12, P.xrg0 - 0.1);
}

function buildBody(P) {
  const p = P.p;
  const xs = stations(P);
  const NS = xs.length, M = HALF_N, R = 2 * M - 2;
  const pos = new Float32Array(NS * R * 3);
  const half = new Int16Array(R);       // リング上の各点が、右半分の何番目に当たるか
  for (let k = 0; k < R; k++) half[k] = k < M ? k : R - k;
  const tmp = { lat: new Float64Array(M), h: new Float64Array(M) };
  for (let i = 0; i < NS; i++) {
    section(P, xs[i], tmp);
    for (let k = 0; k < R; k++) {
      const j = half[k], sgn = k < M ? 1 : -1, o = (i * R + k) * 3;
      pos[o] = xs[i]; pos[o + 1] = tmp.h[j]; pos[o + 2] = sgn * tmp.lat[j];
    }
  }

  // ---- ホイールアーチ：円周の少し内側にある頂点を円周上へ寄せる
  const Ra = P.tireR * p.arch;
  const cy = P.tireR;
  const inside = new Uint8Array(NS * R);     // 1 = アーチの内側（抜く）, 2 = 円周上
  const tolIn = 0.045;
  for (let i = 0; i < NS; i++) {
    for (let k = 0; k < R; k++) {
      const j = half[k], sg = segOf[j];
      if (sg > SEG.D) continue;
      const o = (i * R + k) * 3;
      if (sg === SEG.A && Math.abs(pos[o + 2]) < P.wHalf(xs[i]) - 0.34) continue;
      for (const xa of [P.xFA, P.xRA]) {
        const dx = pos[o] - xa, dy = pos[o + 1] - cy, d = Math.hypot(dx, dy);
        if (d >= Ra) continue;
        if (d > Ra - tolIn && d > 1e-4) {
          pos[o] = xa + dx / d * Ra; pos[o + 1] = cy + dy / d * Ra;
          inside[i * R + k] = 2;
        } else inside[i * R + k] = 1;
      }
    }
  }

  // ---- 面を張り、材質ごとに振り分ける
  const idx = { paint: [], hood: [], glass: [], trim: [] };
  const sideR = lerp(P.xrg0, P.xrg1, p.quarter ?? 0.3);
  const xB = p.doors === 4 ? (P.xws1 + P.xrg0) / 2 + 0.05 : null;
  const xD1 = doorRearX(P);
  const xBp = p.doors !== 4 && xD1 - 0.03 > sideR + 0.1 && p.bPillar !== false ? xD1 - 0.035 : null;
  const hoodY = frontLayout(p).hHood, hoodW = P.wHalf(P.xws0 + 0.05) * 0.88;
  const inHood = (a, b, c, d) => {
    const y = (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1] + pos[d * 3 + 1]) / 4, z = Math.abs(pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2] + pos[d * 3 + 2]) / 4;
    return y >= hoodY && z <= hoodW;
  };
  for (let i = 0; i < NS - 1; i++) {
    const xc = (xs[i] + xs[i + 1]) / 2;
    for (let k = 0; k < R; k++) {
      const k1 = (k + 1) % R;
      const a = i * R + k, b = i * R + k1, c = (i + 1) * R + k1, d = (i + 1) * R + k;
      const ja = half[k], jb = half[k1];
      const sg = segOf[Math.max(ja, jb)];
      let mat = 'paint';
      if (sg === SEG.F) {
        const g = P.gh(xc);
        const inB = xB !== null && Math.abs(xc - xB) < 0.04;
        if (g > 0.05 && xc < P.xws0 - 0.05 && xc > sideR) mat = inB || (xBp !== null && Math.abs(xc - xBp) < 0.04) ? 'trim' : 'glass';
      } else if (sg === SEG.H) {
        if (P.gh(xc) > 0.012 && ((xc > P.xws1 && xc < P.xws0 - 0.02) || (xc < P.xrg0 && xc > P.xrg1 + 0.02))) mat = 'glass';
        else if (xc >= P.xws0 + 0.05 && inHood(a, b, c, d)) mat = 'hood';
      }
      else if ((sg === SEG.A || sg === SEG.B) && xc > P.xRA - 0.25 && xc < P.xFA + 0.25) mat = 'trim';
      const tri = (u, v, w2) => {
        if (inside[u] === 1 || inside[v] === 1 || inside[w2] === 1) return;
        if (inside[u] === 2 && inside[v] === 2 && inside[w2] === 2) return;
        idx[mat].push(u, v, w2);
      };
      if (k < M - 1) { tri(a, d, c); tri(a, c, b); } else { tri(a, d, c); tri(a, c, b); }
    }
  }
  const mk = list => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(list);
    g.computeVertexNormals();
    return g;
  };
  return { paint: mk(idx.paint), hood: mk(idx.hood), glass: mk(idx.glass), trim: mk(idx.trim), xs, pos, R, M, half, Ra };
}

// ------------------------------------------------------------------ 表面の問い合わせ

function makeSurface(P) {
  const tmp = { lat: new Float64Array(HALF_N), h: new Float64Array(HALF_N) };
  const insideAt = (x, lat, h) => {
    if (x >= P.xF || x <= P.xR) return false;
    section(P, x, tmp);
    const a = Math.abs(lat);
    let c = false;
    for (let i = 0, j = HALF_N - 1; i < HALF_N; j = i++) {
      const yi = tmp.h[i], yj = tmp.h[j], xi = tmp.lat[i], xj = tmp.lat[j];
      if ((yi > h) !== (yj > h) && a < (xj - xi) * (h - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  /** 前端（dir=+1）または後端（dir=-1）で、(lat, h) を通る表面の x を返す。 */
  const endX = (dir, lat, h, near) => {
    let lo = dir > 0 ? P.xFA : P.xRA, hi = dir > 0 ? P.xF : P.xR, n = 17;
    if (near !== undefined) {
      // 直前の点の近くにあるはずなので、狭い範囲から探す（外れていたら全範囲でやり直す）
      const a = near - dir * 0.03, b = dir > 0 ? Math.min(hi, near + 0.012) : Math.max(hi, near - 0.012);
      if (insideAt(a, lat, h) && !(b !== hi && insideAt(b, lat, h))) { lo = a; hi = b; n = 8; }
    }
    if (n === 17 && !insideAt(lo, lat, h)) lo = dir > 0 ? P.xFA - 0.5 : P.xRA + 0.5;
    for (let i = 0; i < n; i++) {
      const m = (lo + hi) / 2;
      if (insideAt(m, lat, h)) lo = m; else hi = m;
    }
    return lo;
  };
  /** 側面の横位置（高さ h における車体の幅の半分）。 */
  const sideLat = (x, h) => { section(P, x, tmp); return tmp.side(tmp.w, clamp(h, tmp.hb, tmp.hs)); };
  /** 上面（ボンネット／ルーフ／トランク）の高さ。 */
  const topH = (x, lat) => {
    section(P, x, tmp);
    let best = tmp.h[HALF_N - 1];
    const a = Math.abs(lat);
    for (let i = HALF_N - 1; i > 0; i--) {
      const l0 = tmp.lat[i], l1 = tmp.lat[i - 1];
      if (a >= l0 && a <= l1 && l1 > l0) { best = lerp(tmp.h[i], tmp.h[i - 1], (a - l0) / (l1 - l0)); break; }
    }
    return best;
  };
  /**
   * 高さ h で車体を水平に切った輪郭に沿って、lat0 から左右へ sMax だけ進んだ範囲を調べる。
   * 返り値は s（表面に沿った距離, m）→ [x, lat, nx, nlat]（位置と外向き法線）。
   * 前後の面から角を回り、側面（アーチの手前まで）へ続く。
   */
  const contour = (dir, h, lat0, sMax) => {
    const xa = dir > 0 ? P.xFA : P.xRA, Ra = P.tireR * P.p.arch;
    const xStop = xa + dir * (Math.sqrt(Math.max(0, Ra * Ra - (h - P.tireR) ** 2)) + 0.015);
    const latMax = P.wHalf(xa) - 0.012;
    const march = sgn => {
      const pts = [[endX(dir, lat0, h), lat0, 0]];
      let lat = lat0, s = 0, side = false;
      while (s < sMax && pts.length < 400) {
        const pv = pts[pts.length - 1];
        let x, l;
        if (!side) {
          l = lat + sgn * 0.01;
          if (Math.abs(l) > latMax) side = true;
          else { x = endX(dir, l, h, pv[0]); if (Math.abs(x - pv[0]) > 0.028) side = true; }
        }
        if (side) {
          x = pv[0] - dir * 0.012;
          if ((x - xStop) * dir < 0) break;
          l = sgn * sideLat(x, h);
        }
        lat = l; s += Math.hypot(x - pv[0], l - pv[1]);
        pts.push([x, l, s]);
      }
      return pts;
    };
    const A = march(1), B = march(-1);
    const fn = s => {
      const pts = s >= 0 ? A : B, a = Math.abs(s);
      let i = 1;
      while (i < pts.length - 1 && pts[i][2] < a) i++;
      const p0 = pts[i - 1], p1 = pts[Math.min(i, pts.length - 1)];
      const t = p1[2] > p0[2] ? clamp((a - p0[2]) / (p1[2] - p0[2])) : 0;
      let tx = p1[0] - p0[0], tl = p1[1] - p0[1];
      if (pts.length < 2) { tx = 0; tl = 1; }
      const len = Math.hypot(tx, tl) || 1;
      // 外向き法線：接線を 90 度回し、前後方向の符号を dir に合わせる（側面では lat の符号に合わせる）
      let nx = Math.abs(tl) / len * dir, nl = -tx / len * Math.sign(tl || 1) * dir;
      if (nx * dir < 0.2) { nl = Math.sign(p1[1] || 1) * Math.abs(tx) / len; nx = dir * Math.abs(tl) / len; }
      return [lerp(p0[0], p1[0], t), lerp(p0[1], p1[1], t), nx, nl];
    };
    fn.len = [A[A.length - 1][2], B[B.length - 1][2]];
    return fn;
  };
  /** 側面ガラスの下端・上端（lat, h）。 */
  const iF0 = CNT[0] + CNT[1] + CNT[2] + CNT[3] + CNT[4] - 1, iF1 = iF0 + CNT[5];
  const glassEdge = x => { section(P, x, tmp); return { g: tmp.g, l0: tmp.lat[iF0], h0: tmp.h[iF0], l1: tmp.lat[iF1], h1: tmp.h[iF1] }; };
  return { insideAt, endX, sideLat, topH, glassEdge, contour };
}

// ------------------------------------------------------------------ 材質

const texCache = {};
function plateTexture(text) {
  if (texCache[text]) return texCache[text];
  const c = document.createElement('canvas'); c.width = 256; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#e9ece8'; g.fillRect(0, 0, 256, 128);
  g.strokeStyle = '#1c5a38'; g.lineWidth = 6; g.strokeRect(5, 5, 246, 118);
  g.fillStyle = '#1c5a38'; g.textAlign = 'center';
  g.font = 'bold 26px sans-serif'; g.fillText('夜凪 330', 128, 36);
  g.font = 'bold 68px sans-serif'; g.fillText(text, 138, 106);
  g.font = 'bold 30px sans-serif'; g.fillText('よ', 30, 96);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return (texCache[text] = t);
}

function carbonTexture() {
  if (texCache.carbon) return texCache.carbon;
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#0c0d0f'; g.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    g.fillStyle = (x + y) % 2 ? '#191b1f' : '#101114';
    g.fillRect(x * 8, y * 8, 8, 8);
    g.fillStyle = 'rgba(255,255,255,0.05)';
    if ((x + y) % 2) g.fillRect(x * 8, y * 8, 8, 2); else g.fillRect(x * 8, y * 8, 2, 8);
  }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(40, 40);
  t.colorSpace = THREE.SRGBColorSpace;
  return (texCache.carbon = t);
}

export function makeCarMaterials(color) {
  const paint = new THREE.MeshPhysicalMaterial({
    color, metalness: 0.5, roughness: 0.34, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.15,
  });
  const paintDS = paint.clone(); paintDS.side = THREE.DoubleSide;
  return {
    paint, paintDS,
    hood: paint,
    carbon: new THREE.MeshPhysicalMaterial({ color: 0x9a9da2, map: carbonTexture(), metalness: 0.3, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1 }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x06080b, metalness: 0.0, roughness: 0.04, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.6 }),
    // 透けるガラス（室内が見える）。反射は不透明度で薄まるぶん強めておく。
    glassClear: new THREE.MeshPhysicalMaterial({ color: 0x0b1116, metalness: 0.0, roughness: 0.03, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 2.4, transparent: true, opacity: 0.68 }),
    cabin: new THREE.MeshBasicMaterial({ color: 0x050506, side: THREE.BackSide }),
    interior: new THREE.MeshStandardMaterial({ color: 0x1b1c20, metalness: 0, roughness: 0.92 }),
    seat: new THREE.MeshStandardMaterial({ color: 0x25272c, metalness: 0, roughness: 0.85 }),
    skin: new THREE.MeshStandardMaterial({ color: 0x8a6a55, metalness: 0, roughness: 0.8 }),
    trim: new THREE.MeshStandardMaterial({ color: 0x0b0c0e, metalness: 0.2, roughness: 0.6 }),
    well: new THREE.MeshBasicMaterial({ color: 0x020203, side: THREE.DoubleSide }),
    rubber: new THREE.MeshStandardMaterial({ color: 0x0b0b0d, metalness: 0, roughness: 0.92 }),
    tire: new THREE.MeshStandardMaterial({ color: 0x1b1b1d, map: tireTexture(), metalness: 0, roughness: 0.86 }),
    rimLip: new THREE.MeshStandardMaterial({ color: 0xd9dcdf, metalness: 1, roughness: 0.16 }),
    rimInner: new THREE.MeshStandardMaterial({ color: 0x4a4c50, metalness: 0.8, roughness: 0.45, side: THREE.DoubleSide }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xcfd3d8, metalness: 1, roughness: 0.18 }),
    disc: new THREE.MeshStandardMaterial({ color: 0x77797d, metalness: 0.9, roughness: 0.45, emissive: 0xff3a00, emissiveIntensity: 0 }),
    head: new THREE.MeshStandardMaterial({ color: 0x9a9a92, emissive: 0xfff0cf, emissiveIntensity: 3.2, roughness: 0.2 }),
    headOff: new THREE.MeshStandardMaterial({ color: 0x8f9499, metalness: 0.9, roughness: 0.15 }),
    tail: new THREE.MeshStandardMaterial({ color: 0x4a0503, emissive: 0xff1608, emissiveIntensity: 1.4, roughness: 0.3 }),
    amber: new THREE.MeshStandardMaterial({ color: 0x5a2a00, emissive: 0xff8a10, emissiveIntensity: 0.25, roughness: 0.3 }),
    tailPanel: new THREE.MeshStandardMaterial({ color: 0x08090b, metalness: 0.3, roughness: 0.22 }),
    trimDS: new THREE.MeshStandardMaterial({ color: 0x0b0c0e, metalness: 0.2, roughness: 0.6, side: THREE.DoubleSide }),
    reflector: new THREE.MeshStandardMaterial({ color: 0x8a0a0c, metalness: 0.2, roughness: 0.25, emissive: 0xff1608, emissiveIntensity: 0.12 }),
    fog: new THREE.MeshStandardMaterial({ map: lampTextures('headRound').map, metalness: 0.3, roughness: 0.2, emissive: 0xfff0cf, emissiveMap: lampTextures('headRound').em, emissiveIntensity: 0.0 }),
    ic: new THREE.MeshStandardMaterial({ map: grilleTexture('ic'), metalness: 0.6, roughness: 0.5 }),
    mesh: new THREE.MeshStandardMaterial({ map: grilleTexture('mesh'), metalness: 0.4, roughness: 0.6 }),
    slats: new THREE.MeshStandardMaterial({ map: grilleTexture('slats'), metalness: 0.4, roughness: 0.5 }),
    chromeSlats: new THREE.MeshStandardMaterial({ map: grilleTexture('chromeSlats'), metalness: 0.9, roughness: 0.25 }),
    duct: new THREE.MeshStandardMaterial({ map: grilleTexture('duct'), metalness: 0.2, roughness: 0.7 }),
    vents: new THREE.MeshStandardMaterial({ map: grilleTexture('vents'), metalness: 0.3, roughness: 0.6 }),
    emblem: new THREE.MeshStandardMaterial({ map: emblemTexture(), metalness: 0.9, roughness: 0.25 }),
    recess: new THREE.MeshBasicMaterial({ map: recessTexture(), transparent: true, depthWrite: false, color: 0x000000 }),
    // 作り込み版（Blender）だけで使う：掘り込んだ開口の内側と、ライトのレンズ
    pocket: new THREE.MeshStandardMaterial({ color: 0x0a0a0c, metalness: 0.3, roughness: 0.7 }),
    lens: new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0, roughness: 0.03, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 2.2, transparent: true, opacity: 0.16, depthWrite: false }),
  };
}

// ------------------------------------------------------------------ ホイール

const wheelGeoCache = new Map();

function tireTexture() {
  if (texCache.tire) return texCache.tire;
  // LatheGeometry の v は断面に沿って 0→1。中央がトレッド、両端がサイドウォール。
  const c = document.createElement('canvas'); c.width = 128; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#9a9a9a'; g.fillRect(0, 0, 128, 256);
  g.fillStyle = '#b4b4b4'; g.fillRect(0, 0, 128, 70); g.fillRect(0, 186, 128, 70);        // サイドウォールは少し艶がある
  g.fillStyle = '#2a2a2a';
  for (const y of [100, 118, 138, 156]) g.fillRect(0, y - 2, 128, 4);                      // 縦溝
  g.strokeStyle = '#3a3a3a'; g.lineWidth = 2;
  for (let i = 0; i < 8; i++) {                                                             // 斜めの横溝
    g.beginPath(); g.moveTo(i * 16, 78); g.lineTo(i * 16 + 9, 100); g.stroke();
    g.beginPath(); g.moveTo(i * 16 + 9, 156); g.lineTo(i * 16, 178); g.stroke();
  }
  g.strokeStyle = '#c8c8c8'; g.lineWidth = 1.5;
  for (const y of [22, 48, 208, 234]) { g.beginPath(); g.moveTo(0, y); g.lineTo(128, y); g.stroke(); }
  const t = new THREE.CanvasTexture(c); t.wrapS = THREE.RepeatWrapping; t.repeat.set(14, 1); t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  return (texCache.tire = t);
}

function wheelGeometries(style, r, w, rimK) {
  const key = `${style}|${r.toFixed(3)}|${w.toFixed(3)}|${rimK}`;
  if (wheelGeoCache.has(key)) return wheelGeoCache.get(key);
  const rr = r * rimK, hw = w / 2;
  // タイヤ（回転体）。外側が -z。サイドウォールは丸く膨らませる。
  const sw = r - rr, prof = [];
  const NP = 9;
  for (let i = 0; i <= NP; i++) { const t = i / NP; prof.push([rr + sw * (0.02 + 0.93 * Math.sin(t * Math.PI / 2)), -hw - 0.011 * Math.sin(t * Math.PI) + 0.022 * t * t]); }
  prof.push([r, -hw + 0.04], [r, -hw * 0.5], [r, 0], [r, hw * 0.5], [r, hw - 0.04]);
  for (let i = NP; i >= 0; i--) { const t = i / NP; prof.push([rr + sw * (0.02 + 0.93 * Math.sin(t * Math.PI / 2)), hw + 0.011 * Math.sin(t * Math.PI) - 0.022 * t * t]); }
  const tire = new THREE.LatheGeometry(prof.map(q => new THREE.Vector2(q[0], q[1])), 48); tire.rotateX(Math.PI / 2);
  // リム：外周のリップ（磨き）と、奥へ落ちる筒
  //   n: スポーク数, wIn/wOut: 根元と先端の幅(m), dish: リップからの落ち込み, conc: 中心への落ち込み,
  //   twin: 2本組の開き角(rad), cross: メッシュの傾き(rad)
  const cfg = {
    spoke5: { n: 5, wIn: 0.05, wOut: 0.034, dish: 0.03, conc: 0.045 },
    spoke5t: { n: 5, wIn: 0.02, wOut: 0.016, dish: 0.035, conc: 0.06, twin: 0.2 },
    spoke6: { n: 6, wIn: 0.04, wOut: 0.028, dish: 0.03, conc: 0.045 },
    spoke7: { n: 7, wIn: 0.03, wOut: 0.022, dish: 0.03, conc: 0.04 },
    dish8: { n: 8, wIn: 0.05, wOut: 0.06, dish: 0.075, conc: 0.0, short: 0.74 },
    mesh: { n: 9, wIn: 0.014, wOut: 0.011, dish: 0.06, conc: 0.012, cross: 0.34, short: 0.86 },
  }[style] || { n: 5, wIn: 0.05, wOut: 0.034, dish: 0.03, conc: 0.045 };
  const { n, dish } = cfg;
  const lipW = cfg.short ? (1 - cfg.short) * rr * 0.6 : 0;      // 深リムの場合、磨きリップが幅広になる
  const lipProf = [
    [rr + 0.004, -hw + 0.004], [rr + 0.008, -hw - 0.006], [rr - 0.004, -hw - 0.009], [rr - 0.014, -hw - 0.003], [rr - 0.018, -hw + 0.01],
    [rr - 0.02 - lipW * 0.25, -hw + dish * 0.75], [rr - 0.022 - lipW, -hw + dish],
  ].map(q => new THREE.Vector2(q[0], q[1]));
  const lip = new THREE.LatheGeometry(lipProf, 48); lip.rotateX(Math.PI / 2);
  const rimProf = [
    [rr - 0.02, -hw + dish], [rr - 0.03, -hw + dish + 0.03], [rr - 0.045, hw - 0.03], [rr - 0.012, hw - 0.012],
  ].map(q => new THREE.Vector2(q[0], q[1]));
  const barrel = new THREE.LatheGeometry(rimProf, 48); barrel.rotateX(Math.PI / 2);
  // スポーク：1本ずつ「面取りした角棒」を半径方向に押し出す。中心ほど奥へ落ちる。
  const rOut = rr - 0.02 - lipW, rIn = rr * 0.2;
  const thick = style === 'mesh' ? 0.016 : style === 'dish8' ? 0.02 : 0.028;
  const zf = rad => -hw + dish + cfg.conc * Math.pow(clamp(1 - (rad - rIn) / (rOut - rIn)), 1.25);
  const sPos = [], sIdx = [];
  const MS = 9;
  const addSpoke = (a0, tilt) => {
    const base = sPos.length / 3;
    for (let m = 0; m <= MS; m++) {
      const t = m / MS, rad = lerp(rIn * 0.9, rOut + 0.006, t);
      const a = a0 + tilt * t;
      const hwid = lerp(cfg.wIn, cfg.wOut, Math.pow(t, 0.7)) / 2 * (1 + 0.5 * Math.pow(t, 6)), ch = Math.min(0.006, hwid * 0.45);
      const z0 = zf(rad), z1 = z0 + thick;
      const ca = Math.cos(a), sa = Math.sin(a);
      for (const [u, z] of [[-hwid, z1], [-hwid, z0 + ch], [-hwid + ch, z0], [hwid - ch, z0], [hwid, z0 + ch], [hwid, z1]]) sPos.push(ca * rad - sa * u, sa * rad + ca * u, z);
      if (m < MS) for (let k = 0; k < 5; k++) { const p0 = base + m * 6 + k, p1 = p0 + 6; sIdx.push(p0, p0 + 1, p1 + 1, p0, p1 + 1, p1); }
    }
  };
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + Math.PI / 2;
    if (cfg.twin) { addSpoke(a - cfg.twin * 0.5, cfg.twin * 0.22); addSpoke(a + cfg.twin * 0.5, -cfg.twin * 0.22); }
    else if (cfg.cross) { addSpoke(a, cfg.cross); addSpoke(a, -cfg.cross); }
    else addSpoke(a, 0);
  }
  const spokes = new THREE.BufferGeometry();
  spokes.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3)); spokes.setIndex(sIdx); spokes.computeVertexNormals();
  // ハブ（センターディスク）とキャップ
  const zH = zf(rIn);
  const rHub = rIn * (style === 'dish8' ? 2.4 : 1.75);
  const hubProf = [[0.0001, zH - 0.004], [rIn * 0.5, zH - 0.004], [rIn * 0.56, zH + 0.002], [rHub * 0.8, zf(rHub * 0.8) - 0.002], [rHub, zf(rHub) + 0.004], [rHub, zf(rHub) + thick]].map(q => new THREE.Vector2(q[0], q[1]));
  const cap = new THREE.LatheGeometry(hubProf, 32); cap.rotateX(Math.PI / 2);
  // ハブナット（5個）
  const nutPos = [], nutIdx = [];
  const nut = new THREE.CylinderGeometry(0.0085, 0.0085, 0.018, 6); nut.rotateX(Math.PI / 2);
  const rNut = (rIn * 0.56 + rHub * 0.8) / 2;
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + Math.PI / 2 + Math.PI / 5, base = nutPos.length / 3;
    const np = nut.attributes.position;
    for (let k = 0; k < np.count; k++) nutPos.push(np.getX(k) + Math.cos(a) * rNut, np.getY(k) + Math.sin(a) * rNut, np.getZ(k) + zf(rNut) - 0.004);
    for (let k = 0; k < nut.index.count; k++) nutIdx.push(nut.index.getX(k) + base);
  }
  const nuts = new THREE.BufferGeometry();
  nuts.setAttribute('position', new THREE.Float32BufferAttribute(nutPos, 3)); nuts.setIndex(nutIdx); nuts.computeVertexNormals();
  // ブレーキ：ディスク（外周の摩擦面＋ベルハット）とキャリパー
  const zD = Math.min(hw - 0.03, zH + thick + 0.03);
  const discProf = [[rr * 0.3, zD - 0.028], [rr * 0.4, zD - 0.028], [rr * 0.43, zD - 0.01], [rr * 0.82, zD - 0.01], [rr * 0.82, zD + 0.012], [rr * 0.4, zD + 0.012]].map(q => new THREE.Vector2(q[0], q[1]));
  const disc = new THREE.LatheGeometry(discProf, 40); disc.rotateX(Math.PI / 2);
  const cal = roundedBoxGeo(0.07, rr * 0.26, rr * 0.6, 0.018); cal.rotateX(Math.PI / 2); cal.rotateZ(Math.PI / 2);
  cal.translate(0, rr * 0.68, zD - 0.006);
  const g = { tire, lip, barrel, spokes, cap, nuts, disc, cal, rr };
  wheelGeoCache.set(key, g);
  return g;
}

function buildWheel(style, r, w, rimK, mats, rimMat, calMat, side) {
  const g = wheelGeometries(style, r, w, rimK);
  const root = new THREE.Group();
  const spin = new THREE.Group();
  spin.add(new THREE.Mesh(g.tire, mats.tire), new THREE.Mesh(g.lip, mats.rimLip), new THREE.Mesh(g.barrel, mats.rimInner), new THREE.Mesh(g.spokes, rimMat),
    new THREE.Mesh(g.cap, rimMat), new THREE.Mesh(g.nuts, mats.chrome), new THREE.Mesh(g.disc, mats.disc));
  const cal = new THREE.Mesh(g.cal, calMat);
  cal.rotation.z = side > 0 ? 0.9 : -0.9;
  root.add(spin, cal);
  // 外側が -z になるよう作ってあるので、右輪は裏返す
  if (side > 0) root.rotation.y = Math.PI;
  root.userData.spin = spin;
  return root;
}

// ------------------------------------------------------------------ 小物

const unitSphere = new THREE.SphereGeometry(1, 24, 16);
const unitBox = new THREE.BoxGeometry(1, 1, 1);
function roundedBoxGeo(w, h, d, r = 0.02) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  r = Math.min(r, w / 2, h / 2);
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  const g = new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false, curveSegments: 5 });
  g.translate(0, 0, -d / 2);
  g.rotateY(Math.PI / 2);       // 厚み方向を x に
  return g;
}

/** 車体表面（前後端）に灯火類を埋め込む。 */
function placeOnEnd(S, dir, lat, h, mesh, embed = 0.012) {
  const x = S.endX(dir, lat, h);
  const e = 0.03;
  const xl = S.endX(dir, lat + (lat >= 0 ? -e : e), h), xu = S.endX(dir, lat, h + e), xd = S.endX(dir, lat, h - e);
  const yaw = Math.atan2((xl - x) * (lat >= 0 ? 1 : -1), e);
  mesh.position.set(x - dir * embed, h, lat);
  mesh.rotation.order = 'YZX';
  mesh.rotation.y = dir > 0 ? yaw : -yaw;
  mesh.rotation.z = clamp(Math.atan2(xd - xu, 2 * e) * dir, -0.9, 0.9) * (dir > 0 ? 1 : 1);
  return mesh;
}

/**
 * 車体の前後端の表面に沿った「貼り付けパッチ」を作る（灯火類・パネル用）。
 * 形は超楕円：n = 2 で楕円、大きいほど角丸の四角になる。
 */
let PATCH_RES = [8, 20];
function surfacePatch(S, P, dir, lat0, h0, w, hgt, n, mat, off = 0.004, mirror = false) {
  const [ROWS, COLS] = PATCH_RES;           // 行 = 高さ、列 = 表面に沿った横方向
  const pos = [], uv = [], idx = [];
  const ms = mirror ? -1 : 1;
  for (let r = 0; r <= ROWS; r++) {
    const v = -1 + 2 * r / ROWS, vv = Math.min(0.985, Math.abs(v));
    const half = Math.pow(1 - Math.pow(vv, n), 1 / n) * (r === 0 || r === ROWS ? 0.55 : 1);   // 上下端は少し丸める
    const h = h0 + v * hgt / 2;
    const at = S.contour(dir, h, lat0, w / 2 + 0.02);
    for (let c = 0; c <= COLS; c++) {
      const u = (-1 + 2 * c / COLS) * half;
      const q = at(u * w / 2);
      pos.push(q[0] + q[2] * off, h, q[1] + q[3] * off);
      uv.push(0.5 + 0.5 * u * ms, 0.5 + 0.5 * v);
    }
  }
  const flip = dir > 0;
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const a = r * (COLS + 1) + c, b = a + 1, d = a + COLS + 1, e = d + 1;
    if (flip) idx.push(a, d, b, b, d, e); else idx.push(a, b, d, b, e, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat);
  const ci = ((ROWS / 2) * (COLS + 1) + COLS / 2) * 3;
  m.userData.center = new THREE.Vector3(pos[ci], pos[ci + 1], pos[ci + 2]);
  m.userData.grid = [ROWS + 1, COLS + 1];
  return m;
}

// ------------------------------------------------------------------ 灯火類・グリルの絵柄
//
// どれも「外側が u = 1」になるよう描く（左右のランプで同じ絵を鏡写しに使う）。
// col = 消灯時の見た目、em = 光る部分（点灯時に emissive として足される）。

function mkCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function finishTex(c, srgb = true) {
  const t = new THREE.CanvasTexture(c); t.anisotropy = 4;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function rr2(g, x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }

function lampTextures(kind) {
  const key = 'lamp:' + kind;
  if (texCache[key]) return texCache[key];
  const round = kind.endsWith('Round') || kind === 'tailRing' || kind === 'tailRingIn';
  const W = round ? 128 : 256, H = 128;
  const c = mkCanvas(W, H), e = mkCanvas(W, H);
  const g = c.getContext('2d'), q = e.getContext('2d');
  q.fillStyle = '#000'; q.fillRect(0, 0, W, H);
  g.fillStyle = '#0c0d10'; g.fillRect(0, 0, W, H);
  const chrome = (x, y, w, h, r) => {
    const gr = g.createLinearGradient(0, y, 0, y + h);
    gr.addColorStop(0, '#f2f4f6'); gr.addColorStop(0.45, '#9aa0a8'); gr.addColorStop(0.55, '#5f656d'); gr.addColorStop(1, '#c3c8ce');
    g.fillStyle = gr; rr2(g, x, y, w, h, r); g.fill();
  };
  const flutesV = (x, y, w, h, step, col) => { g.strokeStyle = col; g.lineWidth = 1; for (let i = x + step; i < x + w; i += step) { g.beginPath(); g.moveTo(i, y); g.lineTo(i, y + h); g.stroke(); } };
  const flutesH = (x, y, w, h, step, col) => { g.strokeStyle = col; g.lineWidth = 1; for (let i = y + step; i < y + h; i += step) { g.beginPath(); g.moveTo(x, i); g.lineTo(x + w, i); g.stroke(); } };
  // 丸いレンズ（プロジェクター／リフレクター）
  const bulb = (cx, cy, r, emK = 1, tint = '255,255,255') => {
    chrome(cx - r, cy - r, r * 2, r * 2, r);
    const gr = g.createRadialGradient(cx - r * 0.2, cy - r * 0.25, r * 0.05, cx, cy, r * 0.86);
    gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.35, '#c9d3de'); gr.addColorStop(0.8, '#59626d'); gr.addColorStop(1, '#22262b');
    g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, r * 0.86, 0, 7); g.fill();
    g.strokeStyle = 'rgba(0,0,0,0.5)'; g.lineWidth = 1.5; g.beginPath(); g.arc(cx, cy, r * 0.5, 0, 7); g.stroke();
    const eg = q.createRadialGradient(cx, cy, 0, cx, cy, r * 0.9);
    eg.addColorStop(0, `rgba(${tint},${emK})`); eg.addColorStop(0.55, `rgba(${tint},${emK * 0.75})`); eg.addColorStop(1, `rgba(${tint},${emK * 0.12})`);
    q.fillStyle = eg; q.beginPath(); q.arc(cx, cy, r * 0.9, 0, 7); q.fill();
  };
  const reflector = (x, y, w, h, r, emK = 0.8) => {
    chrome(x, y, w, h, r);
    g.save(); rr2(g, x, y, w, h, r); g.clip(); flutesV(x, y, w, h, 5, 'rgba(0,0,0,0.22)'); g.restore();
    const eg = q.createRadialGradient(x + w / 2, y + h / 2, 0, x + w / 2, y + h / 2, Math.max(w, h) * 0.6);
    eg.addColorStop(0, `rgba(255,250,235,${emK})`); eg.addColorStop(1, `rgba(255,250,235,${emK * 0.35})`);
    q.fillStyle = eg; rr2(q, x, y, w, h, r); q.fill();
  };
  const colorLens = (x, y, w, h, r, col, emCol, emK, ribs = 'h') => {
    g.fillStyle = col; rr2(g, x, y, w, h, r); g.fill();
    const gl = g.createLinearGradient(0, y, 0, y + h); gl.addColorStop(0, 'rgba(255,255,255,0.28)'); gl.addColorStop(0.4, 'rgba(255,255,255,0.03)'); gl.addColorStop(1, 'rgba(0,0,0,0.25)');
    g.fillStyle = gl; rr2(g, x, y, w, h, r); g.fill();
    g.save(); rr2(g, x, y, w, h, r); g.clip();
    if (ribs === 'h') flutesH(x, y, w, h, 6, 'rgba(0,0,0,0.3)'); else if (ribs === 'v') flutesV(x, y, w, h, 6, 'rgba(0,0,0,0.3)');
    g.restore();
    if (emK > 0) {
      const eg = q.createLinearGradient(0, y, 0, y + h);
      eg.addColorStop(0, `rgba(${emCol},${emK * 0.75})`); eg.addColorStop(0.5, `rgba(${emCol},${emK})`); eg.addColorStop(1, `rgba(${emCol},${emK * 0.75})`);
      q.fillStyle = eg; rr2(q, x, y, w, h, r); q.fill();
    }
  };
  const RED = '#a30d10', AMB = '#c96a0c', WHT = '#d5d8da';
  const eRED = '255,38,18', eAMB = '255,140,28';
  switch (kind) {
    case 'headSlim':
      reflector(8, 14, 118, 100, 16, 0.85); bulb(64, 64, 40, 1);
      reflector(132, 14, 62, 100, 14, 0.5);
      colorLens(200, 14, 50, 100, 14, AMB, eAMB, 0.16, 'v');
      break;
    case 'headRect':
      reflector(6, 10, 96, 108, 10, 0.75); bulb(54, 64, 38, 1);
      reflector(106, 10, 96, 108, 10, 0.9); bulb(154, 64, 34, 0.9);
      colorLens(206, 10, 46, 108, 10, AMB, eAMB, 0.16, 'v');
      break;
    case 'headOval':
      g.fillStyle = '#15171b'; g.fillRect(0, 0, W, H);
      bulb(150, 62, 50, 1); bulb(64, 66, 38, 0.85);
      colorLens(206, 44, 40, 46, 20, AMB, eAMB, 0.16, 'v');
      break;
    case 'headRound': {
      chrome(2, 2, 124, 124, 62);
      const gr = g.createRadialGradient(52, 46, 4, 64, 64, 56);
      gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.4, '#d5dde6'); gr.addColorStop(0.85, '#7d8792'); gr.addColorStop(1, '#3a4047');
      g.fillStyle = gr; g.beginPath(); g.arc(64, 64, 54, 0, 7); g.fill();
      g.save(); g.beginPath(); g.arc(64, 64, 54, 0, 7); g.clip(); flutesV(10, 10, 108, 108, 7, 'rgba(0,0,0,0.16)'); g.restore();
      g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 2; g.beginPath(); g.arc(64, 64, 22, 0, 7); g.stroke();
      const eg = q.createRadialGradient(64, 64, 0, 64, 64, 56);
      eg.addColorStop(0, 'rgba(255,250,235,1)'); eg.addColorStop(0.6, 'rgba(255,250,235,0.8)'); eg.addColorStop(1, 'rgba(255,250,235,0.2)');
      q.fillStyle = eg; q.beginPath(); q.arc(64, 64, 56, 0, 7); q.fill();
      break;
    }
    case 'headPop':
      chrome(4, 4, 248, 120, 10);
      reflector(14, 12, 228, 104, 8, 0.95);
      g.save(); flutesH(14, 12, 228, 104, 9, 'rgba(0,0,0,0.16)'); g.restore();
      g.strokeStyle = 'rgba(0,0,0,0.3)'; g.lineWidth = 2; g.beginPath(); g.ellipse(128, 64, 46, 34, 0, 0, 7); g.stroke();
      break;
    case 'tailRect':           // 赤＋外側アンバー＋内側バック
      g.fillStyle = '#16191c'; g.fillRect(0, 0, W, H);
      colorLens(52, 8, 142, 112, 8, RED, eRED, 1);
      colorLens(198, 8, 52, 112, 8, AMB, eAMB, 0.1, 'v');
      colorLens(6, 8, 42, 112, 8, WHT, '0,0,0', 0, 'v');
      break;
    case 'tailWide':           // 80年代風：横に長い3分割、上下2段
      g.fillStyle = '#101214'; g.fillRect(0, 0, W, H);
      colorLens(60, 6, 190, 56, 4, RED, eRED, 1); colorLens(130, 66, 120, 56, 4, RED, eRED, 0.8);
      colorLens(60, 66, 66, 56, 4, AMB, eAMB, 0.1, 'v'); colorLens(6, 6, 50, 116, 4, WHT, '0,0,0', 0, 'v');
      break;
    case 'tailTri':
      g.fillStyle = '#16191c'; g.fillRect(0, 0, W, H);
      colorLens(6, 34, 244, 88, 10, RED, eRED, 1);
      colorLens(120, 6, 130, 32, 8, AMB, eAMB, 0.1, 'v'); colorLens(6, 6, 108, 32, 8, WHT, '0,0,0', 0, 'v');
      break;
    case 'tailBar':
      g.fillStyle = '#16191c'; g.fillRect(0, 0, W, H);
      colorLens(6, 8, 176, 112, 10, RED, eRED, 1);
      colorLens(188, 8, 62, 52, 8, AMB, eAMB, 0.1, 'v'); colorLens(188, 66, 62, 54, 8, WHT, '0,0,0', 0, 'v');
      break;
    case 'tailFull':
      colorLens(0, 0, 256, 128, 0, '#7a0a0c', eRED, 0.55);
      colorLens(0, 34, 256, 60, 0, RED, eRED, 1);
      break;
    case 'tailRing': case 'tailRingIn': case 'tailOvalRound': {
      const inner = kind === 'tailRingIn';
      g.fillStyle = '#0b0c0e'; g.fillRect(0, 0, W, H);
      chrome(3, 3, 122, 122, 61);
      g.fillStyle = '#6e0709'; g.beginPath(); g.arc(64, 64, 55, 0, 7); g.fill();
      const gr = g.createRadialGradient(64, 64, 20, 64, 64, 55);
      gr.addColorStop(0, '#5a0507'); gr.addColorStop(0.55, '#c0151a'); gr.addColorStop(1, '#7d0a0d');
      g.fillStyle = gr; g.beginPath(); g.arc(64, 64, 55, 0, 7); g.fill();
      g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 1;
      for (const r of [18, 28, 38, 47]) { g.beginPath(); g.arc(64, 64, r, 0, 7); g.stroke(); }
      g.fillStyle = 'rgba(255,255,255,0.22)'; g.beginPath(); g.ellipse(48, 40, 26, 12, -0.5, 0, 7); g.fill();
      if (inner) { g.fillStyle = WHT; g.beginPath(); g.arc(64, 64, 17, 0, 7); g.fill(); }
      const eg = q.createRadialGradient(64, 64, 6, 64, 64, 56);
      if (inner) { eg.addColorStop(0, 'rgba(0,0,0,1)'); eg.addColorStop(0.32, 'rgba(0,0,0,1)'); eg.addColorStop(0.36, `rgba(${eRED},0.8)`); }
      else { eg.addColorStop(0, `rgba(${eRED},0.55)`); eg.addColorStop(0.4, `rgba(${eRED},0.7)`); }
      eg.addColorStop(0.72, `rgba(${eRED},1)`); eg.addColorStop(0.95, `rgba(${eRED},0.9)`); eg.addColorStop(1, `rgba(${eRED},0.2)`);
      q.fillStyle = eg; q.beginPath(); q.arc(64, 64, 56, 0, 7); q.fill();
      break;
    }
  }
  return (texCache[key] = { map: finishTex(c), em: finishTex(e) });
}

function grilleTexture(kind) {
  const key = 'grille:' + kind;
  if (texCache[key]) return texCache[key];
  const c = mkCanvas(256, 128), g = c.getContext('2d');
  g.fillStyle = '#030304'; g.fillRect(0, 0, 256, 128);
  const meshLines = (col, step) => {
    g.strokeStyle = col; g.lineWidth = 1.5;
    for (let i = -128; i < 256 + 128; i += step) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i + 128, 128); g.stroke(); g.beginPath(); g.moveTo(i + 128, 0); g.lineTo(i, 128); g.stroke(); }
  };
  if (kind === 'ic') {
    // 前置きインタークーラー：アルミのコア＋左右のタンク
    const gr = g.createLinearGradient(0, 18, 0, 112); gr.addColorStop(0, '#c9ced4'); gr.addColorStop(0.5, '#8b929a'); gr.addColorStop(1, '#5d646c');
    g.fillStyle = gr; g.fillRect(34, 20, 188, 90);
    g.strokeStyle = 'rgba(0,0,0,0.42)'; g.lineWidth = 1; for (let x = 36; x < 222; x += 3) { g.beginPath(); g.moveTo(x, 20); g.lineTo(x, 110); g.stroke(); }
    g.strokeStyle = 'rgba(0,0,0,0.5)'; g.lineWidth = 2; for (let y = 32; y < 110; y += 13) { g.beginPath(); g.moveTo(34, y); g.lineTo(222, y); g.stroke(); }
    g.fillStyle = '#aab0b7'; g.fillRect(14, 16, 22, 98); g.fillRect(220, 16, 22, 98);
    const sh = g.createLinearGradient(0, 0, 0, 128); sh.addColorStop(0, 'rgba(0,0,0,0.75)'); sh.addColorStop(0.3, 'rgba(0,0,0,0.1)'); sh.addColorStop(1, 'rgba(0,0,0,0.3)');
    g.fillStyle = sh; g.fillRect(0, 0, 256, 128);
  } else if (kind === 'mesh') {
    meshLines('#24272b', 10);
    const sh = g.createLinearGradient(0, 0, 0, 128); sh.addColorStop(0, 'rgba(0,0,0,0.85)'); sh.addColorStop(0.5, 'rgba(0,0,0,0.0)'); sh.addColorStop(1, 'rgba(0,0,0,0.2)');
    g.fillStyle = sh; g.fillRect(0, 0, 256, 128);
  } else if (kind === 'slats') {
    for (let y = 14; y < 128; y += 26) { const gr = g.createLinearGradient(0, y, 0, y + 12); gr.addColorStop(0, '#3b3f44'); gr.addColorStop(1, '#0d0e10'); g.fillStyle = gr; g.fillRect(0, y, 256, 12); }
  } else if (kind === 'chromeSlats') {
    for (let y = 12; y < 128; y += 28) { const gr = g.createLinearGradient(0, y, 0, y + 12); gr.addColorStop(0, '#f1f3f5'); gr.addColorStop(0.5, '#8d939a'); gr.addColorStop(1, '#4b5057'); g.fillStyle = gr; g.fillRect(0, y, 256, 12); }
  } else if (kind === 'duct') {
    const gr = g.createLinearGradient(0, 0, 0, 128); gr.addColorStop(0, '#000'); gr.addColorStop(0.7, '#0c0d0f'); gr.addColorStop(1, '#1d2024');
    g.fillStyle = gr; g.fillRect(0, 0, 256, 128);
  } else if (kind === 'vents') {
    g.fillStyle = '#060607'; g.fillRect(0, 0, 256, 128);
    for (let x = 10; x < 256; x += 34) { const gr = g.createLinearGradient(x, 0, x + 22, 0); gr.addColorStop(0, '#000'); gr.addColorStop(1, '#2a2d31'); g.fillStyle = gr; g.fillRect(x, 8, 22, 112); }
  }
  return (texCache[key] = finishTex(c));
}

/** くぼみに見せる影（上が暗く、下端にわずかな明るい縁）。黒の半透明で車体色に重ねる。 */
function recessTexture() {
  if (texCache.recess) return texCache.recess;
  const c = mkCanvas(256, 128), g = c.getContext('2d');
  g.clearRect(0, 0, 256, 128);
  const gr = g.createLinearGradient(0, 0, 0, 128);
  gr.addColorStop(0, 'rgba(255,255,255,0.62)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.22)'); gr.addColorStop(0.7, 'rgba(255,255,255,0.06)'); gr.addColorStop(1, 'rgba(255,255,255,0.0)');
  g.fillStyle = gr; rr2(g, 3, 3, 250, 122, 18); g.fill();
  const t = new THREE.CanvasTexture(c);
  return (texCache.recess = t);
}

function emblemTexture() {
  if (texCache.emblem) return texCache.emblem;
  const c = mkCanvas(128, 64), g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 64); gr.addColorStop(0, '#fafbfc'); gr.addColorStop(0.5, '#8f959c'); gr.addColorStop(1, '#d0d4d8');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 64);
  g.fillStyle = '#101114'; g.beginPath(); g.ellipse(64, 32, 50, 22, 0, 0, 7); g.fill();
  g.strokeStyle = '#e4e7ea'; g.lineWidth = 5; g.beginPath(); g.moveTo(34, 42); g.lineTo(52, 22); g.lineTo(64, 38); g.lineTo(76, 22); g.lineTo(94, 42); g.stroke();
  return (texCache.emblem = finishTex(c));
}

function lens(mat, w, h, round, depth = 0.05) {
  if (round) { const m = new THREE.Mesh(unitSphere, mat); m.scale.set(depth, h / 2, w / 2); return m; }
  return new THREE.Mesh(roundedBoxGeo(w, h, depth, Math.min(w, h) * 0.28), mat);
}

// ------------------------------------------------------------------ 組み立て

/**
 * 車を1台作る。
 * opts: { color, tune, plate, detail: 'high' | 'low' }
 */
export function buildCar(carId, opts = {}) {
  const car = CAR_BY_ID[carId];
  const p = SHAPES[carId];
  const tune = opts.tune || {};
  const tireR = car.tireR;
  const P = makeProfile(p, tireR);
  const S = makeSurface(P);
  const mats = makeCarMaterials(new THREE.Color(opts.color || car.colors[0]));
  const group = new THREE.Group();
  const chassis = new THREE.Group();
  group.add(chassis);
  const drop = [0, 0.012, 0.022][tune.suspension || 0];
  chassis.position.y = -drop;

  // 作り込み版（Blender で加工した車体）が読み込み済みなら、チューニングで変わらない部品はそれを使う。
  // その場合、重い自動生成（車体の面、内装、継ぎ目）は作らずに済ませる。
  const seeThrough = opts.detail !== 'low';
  // Meshy 版（AI が作った車体）が読み込み済みなら、そちらを優先する。車体・ミラー・ウイングまで1つの形に入っている。
  const meshy = seeThrough && !opts.raw ? meshyAsset(carId) : null;
  const asset = !meshy && seeThrough && !opts.raw ? sculptAsset(carId) : null;
  const swapped = asset || meshy;
  const patchFull = opts.fine ? [16, 32] : [8, 20];      // fine: Blender へ渡すときは外形を細かくする
  PATCH_RES = swapped ? [2, 2] : patchFull;                // 作り込み版に置き換わるパッチは、位置だけ分かればよい
  const carbonHood = (tune.weight || 0) >= 3;
  const hoodMat = carbonHood ? mats.carbon : mats.paint;
  // key = 作り込み版で材質を引き当てるための名前、dyn = チューニングや設定で変わる部品（作り込み版でも自動生成のまま）
  const tag = (m, o) => { Object.assign(m.userData, o); return m; };
  const dyn = m => tag(m, { dyn: true });
  if (!swapped) {
    const body = buildBody(P);
    const glassMesh = new THREE.Mesh(body.glass, seeThrough ? mats.glassClear : mats.glass);
    glassMesh.renderOrder = 3;
    chassis.add(tag(new THREE.Mesh(body.paint, mats.paint), { body: 1 }), tag(new THREE.Mesh(body.hood, hoodMat), { body: 1, key: 'hood' }), tag(glassMesh, { body: 1, key: 'glassClear' }), tag(new THREE.Mesh(body.trim, mats.trim), { body: 1 }));
    if (seeThrough) {
      // 車体の裏側を黒く塗って「内張り」にし、その中に内装を置く
      for (const g of [body.paint, body.hood, body.trim]) chassis.add(tag(new THREE.Mesh(g, mats.cabin), { skip: 1 }));
      chassis.add(buildInterior(P, p, mats));
    }
  }
  if (seeThrough && opts.driver && !meshy) chassis.add(dyn(buildDriver(P, p, mats)));      // Meshy 版は窓が透けないので乗せない

  const Ra = tireR * p.arch;
  const tireW = p.tireW + [0, 0, 0.01, 0.02, 0.03][tune.tires || 0];
  const wheels = [];
  const rimMat = new THREE.MeshStandardMaterial({ color: p.rimColor, metalness: 0.85, roughness: 0.3 });
  const calMat = new THREE.MeshStandardMaterial({ color: p.caliper, metalness: 0.3, roughness: 0.45 });
  for (const [xa, isFront] of [[P.xFA, true], [P.xRA, false]]) {
    for (const side of [-1, 1]) {
      // タイヤハウス：車体の切り口に沿って、塗装の折り返し → 黒い内張り の順に張る
      if (!asset) {
      const a0 = Math.asin(clamp((P.hBot(xa) + 0.012 - tireR) / Ra, -1, 1));
      const NA = 36, depth = 0.36, fl = 0.008;
      const edge = [];
      let latMin = 1e9;
      for (let i = 0; i <= NA; i++) {
        const a = a0 + (Math.PI - 2 * a0) * i / NA;
        const cx = Math.cos(a), sy = Math.sin(a);
        const lat = S.sideLat(xa + cx * Ra, tireR + sy * Ra);
        edge.push([cx, sy, lat]); latMin = Math.min(latMin, lat);
      }
      const lp = [], li = [], wp = [], wi2 = [];
      const latBack = latMin - depth;
      edge.forEach(([cx, sy, lat], i) => {
        lp.push(xa + cx * Ra, tireR + sy * Ra, side * (lat + 0.0005), xa + cx * (Ra - fl), tireR + sy * (Ra - fl), side * (lat - 0.006));
        wp.push(xa + cx * (Ra - fl), tireR + sy * (Ra - fl), side * (lat - 0.006), xa + cx * (Ra + 0.01), tireR + sy * (Ra + 0.01), side * (lat - 0.05), xa + cx * (Ra + 0.01), tireR + sy * (Ra + 0.01), side * latBack);
        if (i < NA) {
          const a = i * 2, b = a + 2; li.push(a, b, a + 1, a + 1, b, b + 1);
          const c = i * 3, d = c + 3; wi2.push(c, d, c + 1, c + 1, d, d + 1, c + 1, d + 1, c + 2, c + 2, d + 1, d + 2);
        }
      });
      const mkG = (pos, idx) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return g; };
      const lipM = new THREE.Mesh(mkG(lp, li), mats.paintDS);
      const well = new THREE.Mesh(mkG(wp, wi2), mats.well);
      const back = new THREE.Mesh(new THREE.CircleGeometry(Ra + 0.012, 28, 0, Math.PI), mats.well);
      back.position.set(xa, tireR, side * latBack);
      back.rotation.y = side > 0 ? 0 : Math.PI;
      chassis.add(lipM, well, back);
      }
      // ホイール本体（車体ではなく group 直下：車体が沈んでもタイヤは地面に残る）
      // Meshy 製の車体は、形から測ったタイヤの位置と大きさでホイールを置く（[x, 高さ, 横, 半径, 幅] が前左・前右・後左・後右の順）。
      // 見た目だけの話で、走りの計算に使うタイヤ径は変えない。
      const fit = meshy && meshy.wheels && meshy.wheels.find(w => (w[0] > 0) === isFront && Math.sign(w[2]) === side);
      const wR = fit ? fit[3] : tireR;
      const wh = buildWheel(p.rim, wR, tireW, p.rimR, mats, rimMat, calMat, side);
      const lat = fit ? Math.abs(fit[2]) - (tireW - p.tireW) / 2 : S.sideLat(xa, tireR + Ra) - tireW / 2 - 0.016 + (isFront ? 0 : 0.004);
      wh.position.set(fit ? fit[0] : xa, wR, side * lat);
      group.add(wh);
      wheels.push({ root: wh, spin: wh.userData.spin, front: isFront, side });
    }
  }

  const detail = opts.detail !== 'low';
  const isTurbo = car.engine.aspiration === 'T' || (tune.turbo || 0) > 0;
  // ---- 灯火類（絵柄つき。点灯は emissiveMap の明るさで決まる）
  const headMats = [], tailMats = [], lampByKey = {};
  const lampMat = (kind, tail) => {
    const t = lampTextures(kind);
    const m = new THREE.MeshStandardMaterial({ map: t.map, emissiveMap: t.em, emissive: 0xffffff, emissiveIntensity: 1, roughness: 0.16, metalness: 0.25 });
    (tail ? tailMats : headMats).push(m);
    m.userData.key = `lamp:${kind}:${tail ? 't' : 'h'}`;
    lampByKey[m.userData.key] ??= m;
    return m;
  };
  const { hd, headLat, headH, headHt, hBF, hHood } = frontLayout(p);
  const lightPos = { head: [], tail: [], exhaust: [] };
  const hI = p.zcF - 0.105, hIh = p.intake[1];           // 下の開口の中心高さと高さ
  for (const side of [-1, 1]) {
    if (hd === 'popup') {
      // リトラクタブルライト（上げた状態）
      // くさび形のポッド：前面が立ち、上面（ふた）は後ろへ向かってボンネットへ沈む
      const w = 0.27, hgt = 0.092, dep = 0.3, bx = P.xF - 0.4, lat = side * (headLat - 0.02);
      const yF = S.topH(bx + dep / 2, lat) - 0.012, yB = S.topH(bx - dep / 2, lat) - 0.004;
      const sh = new THREE.Shape();
      sh.moveTo(dep / 2, yF); sh.lineTo(dep / 2, yF + hgt); sh.lineTo(dep / 2 - 0.035, yF + hgt + 0.006); sh.lineTo(-dep / 2, yB + 0.012); sh.lineTo(-dep / 2, yB); sh.closePath();
      const pg = new THREE.ExtrudeGeometry(sh, { depth: w, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.006, bevelSegments: 2 });
      pg.translate(0, 0, -w / 2);
      const pod = new THREE.Mesh(pg, mats.paint);
      pod.position.set(bx, 0, lat);
      const ln = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.012, hgt - 0.014), lampMat('headPop'));
      ln.rotation.y = Math.PI / 2; ln.position.set(bx + dep / 2 + 0.0075, yF + hgt / 2 + 0.002, lat);
      chassis.add(pod, ln);
      lightPos.head.push(new THREE.Vector3(bx + dep / 2 + 0.02, yF + hgt / 2, lat));
      // バンパーのコンビランプ（スモール＋ウインカー）
      chassis.add(tag(surfacePatch(S, P, 1, side * headLat, headH - 0.045, 0.3, 0.062, 5, mats.well, 0.003), { cut: { d: 0.024, drop: 1 } }));
      chassis.add(tag(surfacePatch(S, P, 1, side * (headLat + 0.05), headH - 0.045, 0.17, 0.046, 5, mats.amber, 0.005), { sink: 0.016 }));
      chassis.add(tag(surfacePatch(S, P, 1, side * (headLat - 0.085), headH - 0.045, 0.09, 0.046, 5, mats.chrome, 0.005), { sink: 0.016 }));
    } else {
      const [kind, w, hgt, n] = HEAD[hd] || HEAD.rect;
      const m = tag(surfacePatch(S, P, 1, side * headLat, headH, w, hgt, n, lampMat(kind), 0.006, side < 0), { cut: { d: 0.05, lens: 1 } });
      chassis.add(m);
      lightPos.head.push(m.userData.center.clone().add(new THREE.Vector3(0.04, 0, 0)));
    }
    // バンパー両脇のダクト（中にウインカー、車種によってフォグ）
    const dLat = side * p.W / 2 * 0.67, dH = Math.max(0.07, hIh * 0.8);
    if (p.ducts) chassis.add(tag(surfacePatch(S, P, 1, dLat, hI, 0.24, dH, 5, mats.duct, 0.003), { cut: { d: 0.05 } }));
    if (hd !== 'popup') chassis.add(tag(surfacePatch(S, P, 1, dLat + side * 0.035, hI + 0.008, 0.11, 0.04, 5, mats.amber, 0.006), { sink: p.ducts ? 0.028 : 0 }));
    if (p.fog) chassis.add(tag(surfacePatch(S, P, 1, dLat - side * 0.055, hI, 0.07, 0.07, 2, mats.fog, 0.006), { sink: p.ducts ? 0.032 : 0 }));
  }
  // テール
  const tailH = lerp(p.tail, p.zcR, 0.36), tW = p.W / 2;
  let tailHt = 0.1;
  const hasPanel = ['round4w', 'wide', 'bar', 'fullbar'].includes(p.tailLamp);
  const addTail = (kind, lat, h, w, hgt, n) => {
    const m = surfacePatch(S, P, -1, lat, h, w, hgt, n, lampMat(kind, true), 0.007, lat < 0);
    if (!hasPanel) tag(m, { cut: { d: 0.032, lens: 1 } });
    chassis.add(m);
    lightPos.tail.push(m.userData.center.clone().add(new THREE.Vector3(-0.04, 0, 0)));
    tailHt = Math.max(tailHt, hgt + 2 * Math.abs(h - tailH));
  };
  const panel = (w, hgt, h, mat = mats.tailPanel) => chassis.add(surfacePatch(S, P, -1, 0, h, w, hgt, 7, mat, 0.003));
  if (p.tailLamp === 'round4w') panel(p.W * 0.88, 0.165, tailH);
  if (p.tailLamp === 'wide') panel(p.W * 0.9, 0.135, tailH);
  if (p.tailLamp === 'bar') panel(p.W * 0.86, 0.11, tailH);
  if (p.tailLamp === 'fullbar') panel(p.W * 0.9, 0.085, tailH + 0.02);
  for (const side of [-1, 1]) {
    switch (p.tailLamp) {
      case 'rect2': addTail('tailRect', side * tW * 0.62, tailH, 0.28, 0.108, 5); break;
      case 'wide': addTail('tailWide', side * tW * 0.55, tailH, 0.47, 0.115, 6); break;
      case 'tri': addTail('tailTri', side * tW * 0.6, tailH + 0.02, 0.4, 0.13, 4); break;
      case 'bar': addTail('tailBar', side * tW * 0.57, tailH, 0.43, 0.095, 5); break;
      case 'round4': addTail('tailRing', side * tW * 0.71, tailH, 0.15, 0.15, 2); addTail('tailRingIn', side * tW * 0.44, tailH, 0.15, 0.15, 2); break;
      case 'round4w': addTail('tailRing', side * tW * 0.68, tailH, 0.138, 0.138, 2); addTail('tailRingIn', side * tW * 0.42, tailH, 0.128, 0.128, 2); break;
      case 'oval4': addTail('tailRing', side * tW * 0.71, tailH, 0.185, 0.12, 2); addTail('tailRingIn', side * tW * 0.43, tailH, 0.185, 0.12, 2); break;
      case 'fullbar': addTail('tailFull', side * tW * 0.5, tailH + 0.02, 0.7, 0.062, 6); break;
    }
  }
  if (p.tailLamp === 'fullbar') { const m = surfacePatch(S, P, -1, 0, tailH + 0.02, p.W * 0.42, 0.062, 6, lampMat('tailFull', true), 0.007); chassis.add(m); }
  const hBR = tailH - tailHt / 2 - 0.022;                                                                    // 後バンパー上端の線

  // ---- グリル・開口・ナンバー・小物
  const grW = p.W * p.intake[0];
  chassis.add(tag(surfacePatch(S, P, 1, 0, hI, grW, hIh, 6, isTurbo ? mats.ic : mats.mesh, 0.005), { key: 'intake', cut: { d: 0.07 } }));
  if (p.grille === 'slot') chassis.add(tag(surfacePatch(S, P, 1, 0, headH + 0.004, p.W * 0.3, 0.042, 6, mats.well, 0.003), { cut: { d: 0.05, drop: 1 } }));
  else if (p.grille === 'bar' || p.grille === 'chrome') {
    const gw = p.W * 0.36, ghh = headHt * 0.92;
    chassis.add(tag(surfacePatch(S, P, 1, 0, headH, gw, ghh, 7, p.grille === 'chrome' ? mats.chromeSlats : mats.slats, 0.005), { cut: { d: 0.035 } }));
  }
  const plateTex = plateTexture(opts.plate || '4-00');
  const plateMat = new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.5, emissive: 0xffffff, emissiveMap: plateTex, emissiveIntensity: 0.25 });
  const pH = Math.min(p.zcR - 0.06, hBR - 0.11);
  {
    chassis.add(surfacePatch(S, P, -1, 0, pH, 0.5, 0.23, 8, mats.recess, 0.004));
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.33, 0.165), plateMat);
    plate.position.set(S.endX(-1, 0, pH) - 0.008, pH, 0); plate.rotation.y = -Math.PI / 2;
    chassis.add(tag(dyn(plate), { plate: 'rear' }));
  }
  // 後ろ下の黒い部分（ここからマフラーが出る）と反射板
  chassis.add(surfacePatch(S, P, -1, 0, p.clr + 0.135, p.W * 0.62, 0.1, 7, mats.trim, 0.003));
  for (const side of [-1, 1]) chassis.add(surfacePatch(S, P, -1, side * tW * 0.74, p.clr + 0.25, 0.12, 0.03, 5, mats.reflector, 0.005));
  if (detail) {
    // 前ナンバー（ターボ車はインタークーラーを避けて助手席側へ寄せる）
    {
      let fl = isTurbo ? -(grW / 2 - 0.1) : 0;
      const fh = isTurbo ? hI + hIh / 2 + 0.06 : hI;
      const ph = Math.max(P.hBot(P.xF - 0.05) + 0.125, Math.min(fh, hBF - 0.1));
      // 鼻先が丸い車では、板の外端が車体から浮かない位置まで中央へ戻す
      while (fl < -0.02 && S.endX(1, fl, ph) - S.endX(1, fl - 0.165, ph) > 0.045) fl += 0.02;
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.33, 0.165), plateMat);
      placeOnEnd(S, 1, fl, ph, plate, -0.012);
      plate.rotation.set(0, Math.PI / 2 + plate.rotation.y * 0.5, 0);
      chassis.add(tag(dyn(plate), { plate: 'front' }));
    }
    // エンブレム
    const eh = hd === 'round1' ? p.nose + 0.0 : (p.grille === 'bar' || p.grille === 'chrome') ? headH : headH + headHt / 2 + 0.038;
    if (eh < p.nose + 0.01) chassis.add(surfacePatch(S, P, 1, 0, eh, 0.09, 0.045, 2, mats.emblem, 0.008));
    const ehR = tailH + tailHt / 2 + 0.04;
    if (ehR < p.tail - 0.02) chassis.add(surfacePatch(S, P, -1, 0, ehR, 0.09, 0.045, 2, mats.emblem, 0.006));
    // あごのリップと、リア下端
    chassis.add(buildChin(S, P, 1, P.hBot(P.xF - 0.05) + 0.04, 0.045, 0.03, mats.trimDS));
    if (p.sideIntake) for (const side of [-1, 1]) {
      const x = P.xRA + 0.62, h = 0.52;
      const m = new THREE.Mesh(roundedBoxGeo(0.26, 0.2, 0.03, 0.05), mats.vents);
      m.rotation.y = Math.PI / 2; m.position.set(x, h, side * (S.sideLat(x, h) - 0.008));
      chassis.add(m);
    }
    if (p.hoodVents) for (const side of [-1, 1]) {
      const x = P.xws0 + 0.38;
      const m = new THREE.Mesh(roundedBoxGeo(0.2, 0.02, 0.26, 0.008), mats.trim);
      m.rotation.y = Math.PI / 2; m.position.set(x, S.topH(x, side * 0.3) + 0.002, side * 0.3);
      chassis.add(m);
    }
    if (p.hoodScoop) {
      const x = P.xws0 + 0.55;
      const m = tag(new THREE.Mesh(unitSphere, hoodMat), { key: 'hood' });
      m.scale.set(0.42, 0.05, 0.22); m.position.set(x, S.topH(x, 0) - 0.008, 0);
      chassis.add(m);
    }
    if (p.fenderLamps) for (const side of [-1, 1]) {
      const m = new THREE.Mesh(roundedBoxGeo(0.3, 0.012, 0.42, 0.005), mats.trim);
      m.rotation.y = Math.PI / 2; m.position.set(P.xR + 0.62, S.topH(P.xR + 0.62, side * 0.26) + 0.004, side * 0.26);
      chassis.add(m);
    }
    const xD1 = doorRearX(P);
    for (const side of [-1, 1]) {
      // ドアミラー（黒い台座＋ボディ色のハウジング＋鏡）
      if (p.mirror) {
        const x = P.xws0 - 0.27, hb2 = P.hTop(x), lat0 = S.sideLat(x, hb2 - 0.06);
        const m = tag(new THREE.Mesh(unitSphere, mats.paint), { mirror: side });      // 作り込み版では Blender で形を作り直す
        m.scale.set(0.062, 0.05, 0.088); m.position.set(x - 0.01, hb2 + 0.085, side * (lat0 + 0.065));
        const gl = tag(new THREE.Mesh(new THREE.CircleGeometry(1, 16), mats.chrome), { mirrorGlass: 1 });
        gl.scale.set(0.07, 0.038, 1); gl.rotation.y = -Math.PI / 2; gl.position.set(x - 0.066, hb2 + 0.085, side * (lat0 + 0.068));
        const st = new THREE.Mesh(unitBox, mats.trim); st.scale.set(0.07, 0.022, 0.09); st.position.set(x + 0.005, hb2 + 0.045, side * (lat0 + 0.0));
        chassis.add(m, gl, st);
      }
      // ドアハンドル
      const xh = xD1 + 0.13, hh2 = P.hTop(xh) - 0.115;
      const hdl = new THREE.Mesh(roundedBoxGeo(0.115, 0.03, 0.018, 0.01), mats.trim);
      hdl.rotation.y = Math.PI / 2; hdl.position.set(xh, hh2, side * (S.sideLat(xh, hh2) + 0.002));
      chassis.add(hdl);
      // サイドマーカー
      const xm = P.xFA - Ra - 0.11, hm = tireR + Ra * 0.55;
      const mk = new THREE.Mesh(roundedBoxGeo(0.07, 0.024, 0.012, 0.008), mats.amber);
      mk.rotation.y = Math.PI / 2; mk.position.set(xm, hm, side * (S.sideLat(xm, hm) + 0.001));
      chassis.add(mk);
    }
    // ハイマウントストップランプ
    {
      const x = P.xrg0 - 0.14;
      const m = new THREE.Mesh(roundedBoxGeo(0.2, 0.012, 0.016, 0.004), mats.tail);
      m.rotation.y = Math.PI / 2; m.position.set(x, S.topH(x, 0) - 0.012, 0);
      chassis.add(m);
    }
    // パネルの継ぎ目と窓まわりのモール
    if (!swapped) chassis.add(buildSeams(P, S, p, { hBF, hBR, xD1, Ra, hHood }, mats));
  }
  // マフラー
  const [nEx, exSide] = p.exhaust;
  const exR = 0.036 + [0, 0.006, 0.014][tune.exhaust || 0];
  const exH = p.clr + 0.15 + exR * 0.4;
  const exLats = exSide === 'center' ? (nEx === 4 ? [-0.3, -0.16, 0.16, 0.3] : [-0.09, 0.09])
    : exSide === 'both' ? (nEx === 2 ? [-tW * 0.6, tW * 0.6] : [-tW * 0.66, -tW * 0.5, tW * 0.5, tW * 0.66])
      : nEx === 2 ? [tW * 0.5, tW * 0.66] : [tW * 0.58];
  const pipeMat = new THREE.MeshStandardMaterial({ color: 0xb9bdc2, metalness: 1, roughness: 0.25, side: THREE.DoubleSide });
  if (meshy && meshy.exhaust) {
    // Meshy 製の車体にはマフラーの先が作り込んであるので、同じ位置にゲームのマフラーを重ねる（マフラー交換で太くなる）
    for (const [x, h, lat, r] of meshy.exhaust) {
      const rr = r * [1.04, 1.12, 1.24][tune.exhaust || 0];
      const tip = new THREE.Mesh(new THREE.CylinderGeometry(rr, rr, 0.16, 20, 1, true), pipeMat);
      tip.rotation.z = Math.PI / 2; tip.position.set(x + 0.06, h, lat);
      const inner = new THREE.Mesh(new THREE.CircleGeometry(rr * 0.97, 18), mats.well);
      inner.rotation.y = -Math.PI / 2; inner.position.set(x + 0.05, h, lat);
      chassis.add(dyn(tip), dyn(inner));
      lightPos.exhaust.push(new THREE.Vector3(x - 0.06, h, lat));
    }
  } else if (meshy) {
    // マフラーの位置が分からない Meshy 製の車体: 車体に作り込まれた先端をそのまま見せる（炎の出る位置だけ決める）
    for (const lat of exLats) lightPos.exhaust.push(new THREE.Vector3(S.endX(-1, lat, exH) - 0.06, exH, lat));
  } else for (const lat of exLats) {
    const x = S.endX(-1, lat, exH);
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(exR, exR, 0.2, 18, 1, true), pipeMat);
    tip.rotation.z = Math.PI / 2; tip.position.set(x + 0.055, exH, lat);
    const inner = new THREE.Mesh(new THREE.CircleGeometry(exR * 0.96, 16), mats.well);
    inner.rotation.y = -Math.PI / 2; inner.position.set(x + 0.01, exH, lat);
    chassis.add(dyn(tip), dyn(inner));
    PATCH_RES = patchFull;
    chassis.add(dyn(surfacePatch(S, P, -1, lat, exH, exR * 3.4, exR * 3.0, 3, mats.well, 0.002)));
    PATCH_RES = swapped ? [2, 2] : patchFull;
    lightPos.exhaust.push(new THREE.Vector3(x - 0.06, exH, lat));
  }

  // ---- ウイング／エアロ
  const aero = (tune.aero || 0) > 0;
  const wingType = aero && (p.wing === 'none' || p.wing === 'lip' || p.wing === 'duck' || p.wing === 'hatch') ? 'gt' : p.wing;
  const mfit = meshy && meshy.fit;      // Meshy 製の車体から測った寸法（敷居・鼻先）。ゲームの形とは寸法が違うので、エアロはこちらに沿わせる
  if (!meshy || (!mfit && wingType !== p.wing)) chassis.add(dyn(buildWing(wingType, P, S, p, mats, aero)));      // Meshy 版はウイングが車体に入っている
  if (aero) {
    const lipF = placeOnEnd(S, 1, 0, p.clr + 0.03, new THREE.Mesh(roundedBoxGeo(p.W * 0.82, 0.025, 0.16, 0.01), mats.trim), 0.03);
    lipF.rotation.set(0, 0, 0); lipF.position.x += 0.04;
    if (mfit) { lipF.position.set((mfit.lipX ?? mfit.nose) - 0.065, mfit.noseH + 0.004, 0); lipF.scale.z = (mfit.lipW ?? mfit.frontW) * 2 * 0.94 / (p.W * 0.82); }
    const prof = mfit && mfit.lipProf && mfit.lipProf.length >= 3 ? mfit.lipProf : null;
    if (prof) {
      // 鼻先の下の縁の曲線（車体から測ったもの）に沿った板。まっすぐな板だと、角の丸い車で両端だけ前へ飛び出す
      const pts = [...prof.slice(1).reverse().map(([z, x]) => [-z, x]), ...prof];
      const sh = new THREE.Shape();
      pts.forEach(([z, x], i) => (i ? sh.lineTo(x + 0.018, z) : sh.moveTo(x + 0.018, z)));
      for (let i = pts.length - 1; i >= 0; i--) sh.lineTo(pts[i][1] - 0.11, pts[i][0]);
      const g = new THREE.ExtrudeGeometry(sh, { depth: 0.022, bevelEnabled: false });
      g.rotateX(-Math.PI / 2);      // 形の (x, 横) → (x, 高さ方向へ押し出し, −横)
      const lipC = new THREE.Mesh(g, mats.trim);
      lipC.position.y = mfit.noseH - 0.008;
      chassis.add(dyn(lipC));
    } else chassis.add(dyn(lipF));
    for (const side of [-1, 1]) {
      const sk = new THREE.Mesh(unitBox, mats.trim);
      const len = P.xFA - P.xRA - Ra * 2 - 0.1;
      sk.scale.set(len, 0.05, 0.06);
      sk.position.set((P.xFA + P.xRA) / 2, p.clr + 0.01, side * (S.sideLat((P.xFA + P.xRA) / 2, p.clr + 0.05) + 0.0));
      if (mfit && meshy.wheels) {
        const xs = meshy.wheels.map(w => w[0]), rr = meshy.wheels[0][3], x1 = Math.max(...xs), x0 = Math.min(...xs);
        sk.scale.x = x1 - x0 - rr * 2.3 - 0.06;
        sk.position.set((x1 + x0) / 2, mfit.sillH + 0.012, side * (mfit.sill - 0.022));
      }
      chassis.add(dyn(sk));
    }
  }

  // ---- 接地影（やわらかい黒い板）
  const shL = mfit ? mfit.x1 - mfit.x0 : p.L, shW = mfit ? mfit.half * 2 : p.W;
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(shL * 1.16, shW * 1.28), new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false, opacity: 0.92 }));
  shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.012; shadow.renderOrder = 1;
  if (mfit) shadow.position.x = (mfit.x0 + mfit.x1) / 2;
  group.add(shadow);

  // ---- 作り込み版（Blender で加工した車体）が読み込み済みなら、変わらない部品をそれに置き換える
  const paintLike = [mats.paint, mats.paintDS];
  const extraMats = [];
  let meshyBody = null;
  if (swapped) {
    for (const c of [...chassis.children]) {
      if (c.userData.dyn) continue;
      chassis.remove(c);
      c.traverse(o => { if (o.geometry && !sharedGeo.has(o.geometry)) o.geometry.dispose(); });
    }
  }
  if (meshy) {
    meshyBody = makeMeshyBody(meshy, mats.paint.color);
    for (const m of meshyBody.meshes) { chassis.add(m); sharedGeo.add(m.geometry); }
    // ナンバーは、Meshy が車体に作った台座の位置と向きに合わせる
    for (const c of chassis.children) {
      const pose = c.userData.plate && meshy.plates && meshy.plates[c.userData.plate];
      if (!pose) continue;
      const n = new THREE.Vector3(...pose.n).normalize();
      const ax = new THREE.Vector3(0, 1, 0).cross(n).normalize();
      c.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(ax, new THREE.Vector3().crossVectors(n, ax), n));
      c.position.set(...pose.pos).addScaledVector(n, 0.004);
    }
  }
  if (asset) {
    const aoMats = new Map();
    const withAO = base => {
      let m = aoMats.get(base);
      if (!m) {
        m = base.clone(); m.vertexColors = true;
        aoMats.set(base, m); extraMats.push(m);
        if (base === mats.paint || base === mats.paintDS) paintLike.push(m);
      }
      return m;
    };
    for (const e of asset.meshes) {
      const base = e.key === 'hood' ? hoodMat : e.key === 'intake' ? (isTurbo ? mats.ic : mats.mesh) : e.key.startsWith('lamp:') ? (lampByKey[e.key] || lampMat(e.key.split(':')[1], e.key.endsWith(':t'))) : e.key === 'groove' ? mats.well : mats[e.key];
      if (!base) continue;
      const m = new THREE.Mesh(e.geometry, e.ao ? withAO(base) : base);
      m.renderOrder = e.order;
      chassis.add(m);
      if (e.cabin) chassis.add(new THREE.Mesh(e.geometry, mats.cabin));
      sharedGeo.add(e.geometry);
    }
  }

  const api = {
    id: carId, group, chassis, wheels, mats, lightPos, shape: p, profile: P, shadow, sculpted: !!asset, bodyKind: meshy ? 'meshy' : asset ? 'sculpt' : 'proc',
    dims: { L: p.L, W: p.W, H: p.H, xFA: P.xFA, xRA: P.xRA, tireR, drop },
    wheelAngle: 0, pitch: 0, heave: 0,
    setColor(c) { for (const m of paintLike) m.color.set(c); if (meshyBody) meshyBody.setColor(mats.paint.color); },
    /** gain: ヘッドライトの明るさの倍率（ガレージでは白飛びしないよう下げる） */
    setLights(headOn, brake = 0, gain = 1) {
      const hi = headOn ? 3.2 * gain : 0;
      for (const m of headMats) m.emissiveIntensity = hi;
      mats.fog.emissiveIntensity = hi * 0.5;
      const ti = (headOn ? 1.3 : 0.04) + brake * 4.5;
      for (const m of tailMats) m.emissiveIntensity = ti;
      mats.tail.emissiveIntensity = ti;
      if (meshyBody) meshyBody.setLights(hi, ti);
    },
    /** 駆動輪／従動輪の回転角（rad）と、車体の姿勢を反映する。 */
    setPose(drivenAngle, rolledAngle, pitch, heave, layout) {
      for (const w of wheels) {
        const driven = layout === '4WD' || (layout === 'FF' ? w.front : !w.front);
        w.spin.rotation.z = (driven ? drivenAngle : rolledAngle) * (w.side > 0 ? 1 : -1);
      }
      // 後輪の接地点あたりを中心にピッチさせる
      chassis.rotation.z = pitch;
      chassis.position.y = -drop + heave + Math.abs(Math.sin(pitch)) * 0.0;
      chassis.position.x = 0;
      const pivot = layout === 'FF' ? P.xFA : P.xRA;
      chassis.position.x = pivot - pivot * Math.cos(pitch);
      chassis.position.y += -pivot * Math.sin(pitch);
    },
    dispose() {
      group.traverse(o => { if (o.geometry && !sharedGeo.has(o.geometry)) o.geometry.dispose(); });
      for (const m of [...Object.values(mats), ...headMats, ...tailMats, ...extraMats, plateMat, rimMat, calMat]) m.dispose();
      if (meshyBody) meshyBody.dispose();
    },
  };
  return api;
}

const sharedGeo = new Set([unitSphere, unitBox]);

function shadowTexture() {
  if (texCache.shadow) return texCache.shadow;
  const c = document.createElement('canvas'); c.width = 256; c.height = 128;
  const g = c.getContext('2d');
  const img = g.createImageData(256, 128);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 256; x++) {
    const u = Math.abs(x / 255 * 2 - 1), v = Math.abs(y / 127 * 2 - 1);
    const d = Math.pow(Math.pow(u, 4) + Math.pow(v, 4), 0.25);
    const a = 1 - smoothstep(0.62, 1, d);
    const o = (y * 256 + x) * 4;
    img.data[o] = img.data[o + 1] = img.data[o + 2] = 0; img.data[o + 3] = a * 235;
  }
  g.putImageData(img, 0, 0);
  return (texCache.shadow = new THREE.CanvasTexture(c));
}

/** 内装：ダッシュボード、ハンドル、シート、リアシェルフ。driver = 運転席に人影を置く。 */
function buildInteriorParts(P, p) {
  const zs = p.W * 0.2, sw = Math.min(0.48, p.W * 0.27);
  const floorY = p.clr + 0.1;
  const xSeat = Math.max(P.xrg0 + 0.2, P.xws1 - 0.42);
  const roofAt = x => P.hTop(x) + P.gh(x);
  const backTop = Math.min(p.H - 0.2, p.belt + 0.2, roofAt(xSeat - 0.1) - 0.2);
  return { zs, sw, floorY, xSeat, backTop, roofAt };
}

function buildInterior(P, p, mats) {
  const g = new THREE.Group();
  const { zs, sw, floorY, xSeat, backTop, roofAt } = buildInteriorParts(P, p);
  const box = (mat, sx, sy, sz, x, y, z, rz = 0) => { const m = new THREE.Mesh(unitBox, mat); m.scale.set(sx, sy, sz); m.position.set(x, y, z); m.rotation.z = rz; g.add(m); return m; };
  const rbox = (mat, w, h, d, x, y, z, rz = 0, r = 0.04) => { const m = new THREE.Mesh(roundedBoxGeo(w, h, d, r), mat); m.position.set(x, y, z); m.rotation.z = rz; g.add(m); return m; };
  // ダッシュボードとメーターフード
  const xd = P.xws0 - 0.2;
  box(mats.interior, 0.46, 0.22, p.W - 0.34, xd, p.cowl - 0.12, 0);
  rbox(mats.interior, 0.34, 0.09, 0.2, xd - 0.14, p.cowl + 0.0, zs, 0, 0.03);
  // ハンドル（右ハンドル）
  const wheelG = new THREE.TorusGeometry(0.175, 0.016, 8, 28); wheelG.rotateY(Math.PI / 2);
  const sw2 = new THREE.Mesh(wheelG, mats.interior); sw2.position.set(xd - 0.34, p.cowl - 0.06, zs); sw2.rotation.z = -0.38; g.add(sw2);
  box(mats.interior, 0.2, 0.035, 0.035, xd - 0.26, p.cowl - 0.09, zs, -0.38);
  // 前席
  for (const s of [-1, 1]) {
    const z = s * zs;
    rbox(mats.seat, sw, 0.13, 0.5, xSeat + 0.27, floorY + 0.2, z, 0.08);                       // 座面
    const bh = backTop - (floorY + 0.2);
    rbox(mats.seat, sw, bh, 0.11, xSeat - 0.06, floorY + 0.2 + bh / 2, z, 0.22);                // 背もたれ
    rbox(mats.seat, sw * 0.52, 0.16, 0.085, xSeat - 0.15, Math.min(roofAt(xSeat - 0.15) - 0.15, backTop + 0.1), z, 0.16, 0.035);   // ヘッドレスト
  }
  // センターコンソール
  box(mats.interior, 0.9, 0.2, 0.2, xSeat + 0.45, floorY + 0.14, 0);
  // 後ろ：隔壁（またはリアシート）とシェルフ
  const deckY = Math.min(P.hTop(P.xrg1 + 0.1), p.belt) - 0.03;
  const xBulk = xSeat - 0.36;
  if (xBulk - P.xrg1 > 0.55) {
    rbox(mats.seat, p.W - 0.5, 0.14, 0.42, xBulk - 0.16, floorY + 0.24, 0, 0.06);
    rbox(mats.seat, p.W - 0.5, deckY - floorY - 0.2, 0.1, xBulk - 0.42, (deckY + floorY + 0.2) / 2, 0, 0.3);
    box(mats.interior, Math.max(0.05, xBulk - 0.5 - P.xrg1), 0.03, p.W - 0.42, (xBulk - 0.5 + P.xrg1) / 2, deckY, 0);
  } else {
    box(mats.interior, 0.06, deckY - floorY, p.W - 0.4, xBulk, (deckY + floorY) / 2, 0);
    box(mats.interior, Math.max(0.05, xBulk - P.xrg1), 0.03, p.W - 0.42, (xBulk + P.xrg1) / 2, deckY, 0);
  }
  return g;
}

/** 運転席の人影（頭・胴・肩・腕） */
function buildDriver(P, p, mats) {
  const g = new THREE.Group();
  const { zs, floorY, xSeat, backTop, roofAt } = buildInteriorParts(P, p);
  const box = (mat, sx, sy, sz, x, y, z, rz = 0) => { const m = new THREE.Mesh(unitBox, mat); m.scale.set(sx, sy, sz); m.position.set(x, y, z); m.rotation.z = rz; g.add(m); return m; };
  const rbox = (mat, w, h, d, x, y, z, rz = 0, r = 0.04) => { const m = new THREE.Mesh(roundedBoxGeo(w, h, d, r), mat); m.position.set(x, y, z); m.rotation.z = rz; g.add(m); return m; };
  {
    const headY = Math.min(roofAt(xSeat + 0.02) - 0.17, backTop + 0.12);
    const head = new THREE.Mesh(unitSphere, mats.skin); head.scale.set(0.1, 0.115, 0.095); head.position.set(xSeat + 0.02, headY, zs); g.add(head);
    const hair = new THREE.Mesh(unitSphere, mats.interior); hair.scale.set(0.104, 0.1, 0.1); hair.position.set(xSeat - 0.006, headY + 0.03, zs); g.add(hair);
    rbox(mats.interior, 0.4, headY - 0.14 - (floorY + 0.26), 0.2, xSeat + 0.05, (headY - 0.14 + floorY + 0.26) / 2, zs, 0.18, 0.07);
    for (const s of [-1, 1]) box(mats.interior, 0.42, 0.07, 0.075, xSeat + 0.27, headY - 0.3, zs + s * 0.17, -0.25);
  }
  return g;
}

/** 折れ線の束を、細い四角断面の管として1つのメッシュにまとめる。 */
function tubeLines(lines, r) {
  const pos = [], idx = [];
  const t = new THREE.Vector3(), n1 = new THREE.Vector3(), n2 = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), fw = new THREE.Vector3(1, 0, 0);
  for (const pts of lines) {
    if (pts.length < 2) continue;
    const base = pos.length / 3;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      t.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
      n1.crossVectors(t, up); if (n1.lengthSq() < 0.05) n1.crossVectors(t, fw);
      n1.normalize(); n2.crossVectors(t, n1);
      for (let k = 0; k < 4; k++) {
        const c = Math.cos(k * Math.PI / 2 + Math.PI / 4) * r, sn = Math.sin(k * Math.PI / 2 + Math.PI / 4) * r;
        pos.push(pts[i][0] + n1.x * c + n2.x * sn, pts[i][1] + n1.y * c + n2.y * sn, pts[i][2] + n1.z * c + n2.z * sn);
      }
      if (i) for (let k = 0; k < 4; k++) { const p0 = base + (i - 1) * 4 + k, p1 = base + (i - 1) * 4 + (k + 1) % 4; idx.push(p0, p1, p1 + 4, p0, p1 + 4, p0 + 4); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

function buildSeams(P, S, p, lay, mats) {
  const seams = [], moldings = [], wipers = [];
  const inArch = (x, h, m = 0.012) => Math.hypot(x - P.xFA, h - P.tireR) < lay.Ra + m || Math.hypot(x - P.xRA, h - P.tireR) < lay.Ra + m;
  const push = (list, pts) => {                          // アーチの中に入った点で線を切る
    let cur = [];
    for (const q of pts) { if (q && !inArch(q[0], q[1])) cur.push(q); else { if (cur.length > 1) list.push(cur); cur = []; } }
    if (cur.length > 1) list.push(cur);
  };
  const vLine = (x, h0, h1) => { for (const side of [-1, 1]) { const pts = []; for (let i = 0; i <= 16; i++) { const h = lerp(h0, h1, i / 16); pts.push([x, h, side * S.sideLat(x, h)]); } push(seams, pts); } };
  const hLine = (x0, x1, h) => { for (const side of [-1, 1]) { const pts = []; for (let i = 0; i <= 18; i++) { const x = lerp(x0, x1, i / 18); pts.push([x, h, side * S.sideLat(x, h)]); } push(seams, pts); } };
  const crossLine = (x, wFrac) => { const pts = [], wMax = P.wHalf(x) * wFrac; for (let i = 0; i <= 24; i++) { const lat = lerp(-wMax, wMax, i / 24); pts.push([x, S.topH(x, lat), lat]); } push(seams, pts); return wMax; };
  const topLine = (x0, x1, f0, f1) => { for (const side of [-1, 1]) { const pts = []; for (let i = 0; i <= 20; i++) { const x = lerp(x0, x1, i / 20), lat = side * P.wHalf(x) * lerp(f0, f1, i / 20); pts.push([x, S.topH(x, lat), lat]); } push(seams, pts); } };
  const endLine = (dir, h) => {                         // 表面に沿って等間隔に点を打つ（角でも線が沈まない）
    const at = S.contour(dir, h, 0, 3), pts = [];
    const n = Math.ceil((at.len[0] + at.len[1]) / 0.016);
    for (let i = 0; i <= n; i++) { const q = at(lerp(-at.len[1], at.len[0], i / n)); pts.push([q[0], h, q[1]]); }
    push(seams, pts);
  };
  const faceV = (dir, lat, h0, h1) => { const pts = []; for (let i = 0; i <= 10; i++) { const h = lerp(h0, h1, i / 10); pts.push([S.endX(dir, lat, h), h, lat]); } push(seams, pts); };

  const sill = P.hBot(0) + (P.hTop(0) - P.hBot(0)) * p.rockerH + 0.035;
  const xD0 = Math.min(P.xws0 - 0.1, P.xFA - lay.Ra - 0.07), xD1 = lay.xD1;
  const belt = x => P.hTop(x) - 0.012;
  vLine(xD0, sill, belt(xD0));
  vLine(xD1, sill, belt(xD1));
  if (p.doors === 4) { const x2 = Math.max(P.xRA + 0.05, P.xrg0 - 0.2); vLine(x2, P.tireR + lay.Ra + 0.01, belt(x2)); hLine(xD0, P.xRA + lay.Ra * 0.7, sill); }
  else hLine(xD0, xD1, sill);
  // ボンネット：後端・左右・前端
  const xHr = P.xws0 + 0.05, xHf = P.xF - Math.max(0.1, p.planF[0] * 0.5);
  {
    // 左右はほぼ真っ直ぐ前へ。前端はライト／グリルの上の線に沿う。
    const hw0 = P.wHalf(xHr) * 0.88, hE = lay.hHood;
    crossLine(xHr, 0.88);
    const front = [];
    for (let i = 0; i <= 40; i++) { const lat = hw0 * 0.97 * Math.sin(lerp(-Math.PI / 2, Math.PI / 2, i / 40)); front.push([S.endX(1, lat, hE), hE, lat]); }
    push(seams, front);
    for (const side of [-1, 1]) {
      const e = side > 0 ? front[front.length - 1] : front[0], pts = [];
      for (let i = 0; i <= 22; i++) {
        const t = i / 22, x = lerp(xHr, e[0], t), lat = side * lerp(hw0, Math.abs(e[2]), t * t);
        pts.push([x, Math.max(lerp(S.topH(x, lat), e[1], Math.pow(t, 6)), i === 22 ? e[1] : 0), lat]);
      }
      pts[pts.length - 1] = e;
      push(seams, pts);
    }
  }
  // ワイパー
  for (const [la, lb] of [[p.W * 0.02, p.W * 0.33], [-p.W * 0.31, p.W * 0.0]]) {
    const pts = [];
    for (let i = 0; i <= 6; i++) { const t = i / 6, x = lerp(P.xws0 + 0.012, P.xws0 - 0.028, t), lat = lerp(la, lb, t); pts.push([x, S.topH(x, lat) + 0.01, lat]); }
    wipers.push(pts);
  }
  // バンパー上端の線（前後とも、アーチからアーチまで回り込む）
  endLine(1, lay.hBF); endLine(-1, lay.hBR);
  // トランク
  if (P.xrg1 - P.xR > 0.5) {
    const xT = P.xrg1 - 0.06, f = 0.8;
    crossLine(xT, f);
    topLine(xT, P.xR + 0.07, f, f);
    for (const side of [-1, 1]) faceV(-1, side * P.wHalf(P.xR + 0.07) * f, lay.hBR, P.hTop(P.xR + 0.07) - 0.04);
  }
  // 給油口
  { const x = P.xRA - 0.02, h = P.hTop(x) - 0.16, pts = []; for (let i = 0; i <= 16; i++) { const a = i / 16 * Math.PI * 2; const xx = x + Math.cos(a) * 0.065, hh = h + Math.sin(a) * 0.065; pts.push([xx, hh, S.sideLat(xx, hh)]); } push(seams, pts); }
  // 窓まわりのモール（側面ガラスの下端と上端）
  const sideR = lerp(P.xrg0, P.xrg1, p.quarter ?? 0.3);
  for (const side of [-1, 1]) {
    const lo = [], hi = [];
    for (let i = 0; i <= 30; i++) {
      const x = lerp(sideR, P.xws0 - 0.05, i / 30), e = S.glassEdge(x);
      if (e.g < 0.04) continue;
      lo.push([x, e.h0 + 0.003, side * (e.l0 + 0.002)]); hi.push([x, e.h1, side * (e.l1 + 0.002)]);
    }
    if (lo.length > 1) { moldings.push(lo, hi, [lo[0], hi[0]], [lo[lo.length - 1], hi[hi.length - 1]]); }
  }
  const g = new THREE.Group();
  const seamMesh = new THREE.Mesh(tubeLines(seams, 0.0032), mats.well), moldMesh = new THREE.Mesh(tubeLines(moldings, 0.0075), mats.trim);
  seamMesh.userData.lines = seams;          // 作り込み版では、この線に沿って実際に溝を切る
  moldMesh.userData.molding = 1;            // 作り込み版では、ガラスのゴム枠に置き換わる
  g.add(seamMesh, moldMesh, new THREE.Mesh(tubeLines(wipers, 0.0045), mats.trim));
  return g;
}

/** バンパー下端に沿う黒いリップ。 */
function buildChin(S, P, dir, h, fwd, drop, mat) {
  const latMax = P.wHalf(dir > 0 ? P.xFA : P.xRA) - 0.02, N = 48;
  const xa = dir > 0 ? P.xFA : P.xRA, Ra = P.tireR * P.p.arch;
  const base = [];
  for (let i = 0; i <= N; i++) { const lat = latMax * Math.sin(lerp(-Math.PI / 2, Math.PI / 2, i / N)); base.push([S.endX(dir, lat, h), lat]); }
  const pos = [], idx = [];
  let rows = 0, prevOk = false;
  for (let i = 0; i <= N; i++) {
    const a = base[Math.max(0, i - 1)], b = base[Math.min(N, i + 1)], c = base[i];
    let nx = (b[1] - a[1]), nz = -(b[0] - a[0]);
    const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
    if (nx * dir < 0) { nx = -nx; nz = -nz; }
    const ok = Math.abs(c[0] - xa) > Ra + 0.03;
    if (ok) {
      pos.push(c[0], h, c[1], c[0] + nx * fwd, h - drop, c[1] + nz * fwd, c[0] - nx * 0.05, h - drop - 0.004, c[1] - nz * 0.05);
      if (prevOk) { const q = (rows - 1) * 3, r2 = rows * 3; idx.push(q, r2, q + 1, q + 1, r2, r2 + 1, q + 1, r2 + 1, q + 2, q + 2, r2 + 1, r2 + 2); }
      rows++;
    }
    prevOk = ok;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return new THREE.Mesh(g, mat);
}

function airfoil(span, chord, thick) {
  const s = new THREE.Shape();
  s.moveTo(-chord / 2, 0);
  s.quadraticCurveTo(-chord * 0.3, thick, chord * 0.1, thick * 0.8);
  s.quadraticCurveTo(chord * 0.4, thick * 0.4, chord / 2, thick * 0.1);
  s.lineTo(chord / 2, 0);
  s.quadraticCurveTo(0, -thick * 0.35, -chord / 2, 0);
  const g = new THREE.ExtrudeGeometry(s, { depth: span, bevelEnabled: false, curveSegments: 6 });
  g.translate(0, 0, -span / 2);
  return g;
}

function buildWing(type, P, S, p, mats, aero) {
  const g = new THREE.Group();
  if (type === 'none') return g;
  const xT = P.xR + 0.16;
  const deckH = x => S.topH(x, 0);
  const wingMat = aero ? mats.carbon : mats.paint;
  if (type === 'lip' || type === 'duck') {
    const m = new THREE.Mesh(roundedBoxGeo(p.W * (type === 'duck' ? 0.8 : 0.72), type === 'duck' ? 0.07 : 0.02, type === 'duck' ? 0.11 : 0.075, 0.009), mats.paint);
    m.position.set(xT + (type === 'duck' ? 0.02 : -0.03), deckH(xT) + (type === 'duck' ? 0.02 : 0.012), 0);
    m.rotation.z = type === 'duck' ? 0.5 : 0.3;
    g.add(m);
  } else if (type === 'hatch') {
    const x = P.xrg0 - 0.05;
    const m = new THREE.Mesh(roundedBoxGeo(p.W * 0.6, 0.03, 0.2, 0.012), mats.paint);
    m.position.set(x - 0.09, S.topH(x, 0) + 0.012, 0); m.rotation.z = 0.06;
    const m2 = new THREE.Mesh(airfoil(p.W * 0.8, 0.2, 0.03), mats.paint);
    const x2 = P.xR + 0.2; m2.position.set(x2, deckH(x2) + 0.11, 0); m2.rotation.z = Math.PI - 0.1;
    for (const s of [-1, 1]) { const st = new THREE.Mesh(unitBox, mats.paint); st.scale.set(0.1, 0.11, 0.02); st.position.set(x2, deckH(x2) + 0.055, s * p.W * 0.3); g.add(st); }
    g.add(m, m2);
  } else if (type === 'roof') {
    // ワゴン：屋根の後端から伸びる長いスポイラー
    const x = P.xrg0 - 0.02;
    const m = new THREE.Mesh(roundedBoxGeo(p.W * 0.74, 0.03, 0.26, 0.012), mats.paint);
    m.position.set(x - 0.1, S.topH(x, 0) + 0.006, 0); m.rotation.z = 0.04;
    g.add(m);
  } else if (type === 'tray' || type === 'whale') {
    const x = P.xR + (type === 'whale' ? 0.34 : 0.22);
    const m = new THREE.Mesh(airfoil(p.W * (type === 'whale' ? 0.9 : 0.84), type === 'whale' ? 0.42 : 0.24, 0.04), mats.paint);
    m.position.set(x, deckH(x) + (type === 'whale' ? 0.075 : 0.1), 0); m.rotation.z = Math.PI - 0.08;
    g.add(m);
    for (const s of [-1, 1]) { const st = new THREE.Mesh(unitBox, mats.paint); st.scale.set(type === 'whale' ? 0.3 : 0.12, 0.1, 0.03); st.position.set(x, deckH(x) + 0.04, s * p.W * 0.3); g.add(st); }
  } else {
    // GT ウイング系
    const tall = type === 'gtTall' ? 0.3 : type === 'hoopTall' ? 0.24 : type === 'hoop' ? 0.17 : 0.22;
    const hgt = tall + (aero ? 0.06 : 0);
    const x = P.xR + 0.22;
    const span = p.W * (aero ? 0.96 : 0.86);
    const foil = new THREE.Mesh(airfoil(span, aero ? 0.26 : 0.2, 0.032), wingMat);
    foil.position.set(x, deckH(x) + hgt, 0); foil.rotation.z = Math.PI - 0.14;
    g.add(foil);
    const hoop = type === 'hoop' || type === 'hoopTall';
    for (const s of [-1, 1]) {
      if (hoop) {
        // アーチ型：両端の脚が翼端にそのままつながる
        const lat = s * (span / 2 - 0.02), base = S.topH(x + 0.02, lat * 0.96), top = deckH(x) + hgt;
        const leg = new THREE.Mesh(roundedBoxGeo(0.13, top - base + 0.03, 0.035, 0.016), mats.paint);
        leg.position.set(x + 0.01, (top + base) / 2 - 0.005, lat); leg.rotation.set(-s * 0.1, Math.PI / 2, 0);
        g.add(leg);
        continue;
      }
      const lat = s * p.W * 0.26;
      const base = S.topH(x + 0.04, lat);
      const st = new THREE.Mesh(unitBox, mats.trim);
      const hh = deckH(x) + hgt - base;
      st.scale.set(0.14, hh, 0.012);
      st.position.set(x + 0.03, base + hh / 2, lat);
      st.rotation.z = -0.18;
      g.add(st);
      const end = new THREE.Mesh(unitBox, wingMat);
      end.scale.set(aero ? 0.3 : 0.22, aero ? 0.12 : 0.07, 0.008);
      end.position.set(x, deckH(x) + hgt + 0.01, s * span / 2);
      g.add(end);
    }
  }
  return g;
}
