// NIGHT SHIFT 400 — 13車種のボディ形状パラメータ
//
// 単位はメートル。x は車体中心を 0 として前が＋。高さは地面からの値。
// ws0/ws1/rg0/rg1 は「ノーズ先端からの距離」で、順に
//   フロントガラス下端 / ルーフ前端 / ルーフ後端 / リアガラス下端。
// carModel.js がこの数値から断面を作り、前後に並べて面を張る（ロフト）。

const base = {
  clr: 0.15, inset: 0.065, tumble: 0.17, bulge: 0.045, waist: 0, roofArc: 0.022,
  wsCurve: 0.9, rgCurve: 0.9, hoodBulge: 0.02, crown: 0.028,
  planF: [0.42, 3.2], planR: [0.36, 3.6], sideF: [0.2, 2.7], sideR: [0.18, 2.6],
  rSh: 0.07, rSill: 0.05, rRoof: 0.085, flareF: 0.018, flareR: 0.024, arch: 1.10,
  zcF: 0.43, zcR: 0.52, rimR: 0.72, tireW: 0.205, rim: 'spoke5', rimColor: 0xc9cdd2,
  caliper: 0x222226, exhaust: [1, 'r'], wing: 'none', mirror: true,
  // 側面の造形
  creaseH: 0.72, crease: 0.014, wedge: 0.012, scallop: 0.005, rockerH: 0.15, rocker: 0.012,
  archLip: 0.009, boxF: 0, boxR: 0, boxW: 0.13,
  // 顔つき：grille = ライト間の開口（'slot' | 'bar' | 'chrome' | 'none'）、intake = 下の開口 [幅の比, 高さ]
  grille: 'slot', intake: [0.44, 0.125], ducts: true, fog: false, hoodRidge: null,
};

export const SHAPES = {
  // 軽スポーツ：小さく短く、キャビンは後ろ寄り
  suzume: {
    ...base, L: 3.295, W: 1.395, H: 1.185, wb: 2.06, foh: 0.60,
    nose: 0.56, cowl: 0.78, belt: 0.80, deck: 0.80, tail: 0.74,
    ws0: 1.12, ws1: 1.68, rg0: 2.36, rg1: 2.82, wsCurve: 0.85, rgCurve: 1.1,
    tumble: 0.13, inset: 0.05, planF: [0.34, 2.8], planR: [0.28, 3.2], rSh: 0.06,
    tireW: 0.165, rim: 'spoke6', rimColor: 0xd6d9dc,
    headLamp: 'round2', tailLamp: 'rect2', wing: 'lip', exhaust: [1, 'r'],
    intake: [0.4, 0.1], crease: 0.01,
  },
  // 80年代の角ばった3ドアクーペ：リトラクタブル風の薄いノーズ
  kazami: {
    ...base, L: 4.205, W: 1.625, H: 1.335, wb: 2.40, foh: 0.80,
    nose: 0.63, cowl: 0.86, belt: 0.88, deck: 0.90, tail: 0.86,
    ws0: 1.42, ws1: 2.02, rg0: 2.80, rg1: 3.86, wsCurve: 1.0, rgCurve: 1.0,
    tumble: 0.15, bulge: 0.02, planF: [0.26, 4.6], planR: [0.24, 5.0], sideF: [0.14, 3.2], sideR: [0.12, 3.6],
    rSh: 0.045, rRoof: 0.06, crown: 0.016, roofArc: 0.012, hoodBulge: 0.0, flareF: 0.01, flareR: 0.01,
    tireW: 0.185, rim: 'dish8', rimColor: 0x1a1a1c, rimR: 0.6,
    headLamp: 'popup', tailLamp: 'wide', wing: 'duck', exhaust: [1, 'r'],
    grille: 'none', intake: [0.52, 0.075], ducts: false, crease: 0.02, scallop: 0, wedge: 0, creaseH: 0.66,
  },
  // 90年代FF 3ドアクーペ：低いノーズ、長いドア、短い尻
  hayate: {
    ...base, L: 4.380, W: 1.695, H: 1.320, wb: 2.57, foh: 0.90,
    nose: 0.60, cowl: 0.84, belt: 0.87, deck: 0.93, tail: 0.90,
    ws0: 1.40, ws1: 2.12, rg0: 2.92, rg1: 3.94, wsCurve: 0.9, rgCurve: 0.95,
    planF: [0.5, 2.9], planR: [0.34, 3.6], sideF: [0.26, 2.2],
    tireW: 0.195, rim: 'spoke5', rimColor: 0xf2f2ee, caliper: 0xc4161c,
    headLamp: 'slim', tailLamp: 'tri', wing: 'hatch', exhaust: [1, 'r'],
    intake: [0.42, 0.1],
  },
  // 4ドアセダン：3ボックス
  mikado: {
    ...base, L: 4.760, W: 1.755, H: 1.400, wb: 2.73, foh: 0.86,
    nose: 0.69, cowl: 0.90, belt: 0.92, deck: 0.97, tail: 0.93,
    ws0: 1.50, ws1: 2.16, rg0: 3.30, rg1: 3.92, wsCurve: 0.95, rgCurve: 0.9,
    planF: [0.36, 3.6], planR: [0.34, 3.8], sideF: [0.18, 2.8], sideR: [0.16, 3.0],
    tumble: 0.16, tireW: 0.215, rim: 'mesh', rimColor: 0xbfc4c9, doors: 4,
    headLamp: 'rect', tailLamp: 'bar', wing: 'lip', exhaust: [2, 'both'],
    grille: 'chrome', intake: [0.4, 0.1], fog: true, hoodRidge: [0.5, 0.012], wedge: 0.004,
  },
  // FRターボクーペ：ノッチバック
  shirasagi: {
    ...base, L: 4.445, W: 1.695, H: 1.285, wb: 2.525, foh: 0.88,
    nose: 0.61, cowl: 0.83, belt: 0.86, deck: 0.91, tail: 0.87,
    ws0: 1.48, ws1: 2.19, rg0: 2.90, rg1: 3.66, wsCurve: 0.9, rgCurve: 0.85,
    planF: [0.46, 3.0], planR: [0.36, 3.4], sideF: [0.22, 2.4],
    tireW: 0.215, rim: 'spoke6', rimColor: 0x8d9298, caliper: 0x1f4aa5,
    headLamp: 'slim', tailLamp: 'bar', wing: 'gt', exhaust: [1, 'r'],
  },
  // ロータリークーペ：全身が曲面、バブルルーフ
  homura: {
    ...base, L: 4.285, W: 1.760, H: 1.230, wb: 2.425, foh: 0.86,
    nose: 0.54, cowl: 0.80, belt: 0.84, deck: 0.90, tail: 0.84,
    ws0: 1.50, ws1: 2.22, rg0: 2.72, rg1: 3.80, wsCurve: 0.8, rgCurve: 0.75,
    bulge: 0.07, tumble: 0.22, crown: 0.045, roofArc: 0.04, hoodBulge: 0.045,
    planF: [0.62, 2.5], planR: [0.5, 2.7], sideF: [0.32, 2.0], sideR: [0.26, 2.1],
    rSh: 0.11, rRoof: 0.13, flareF: 0.03, flareR: 0.04, waist: 0.02,
    tireW: 0.235, rim: 'spoke5', rimColor: 0x33363a, caliper: 0xc8131b,
    headLamp: 'popup', tailLamp: 'round4w', wing: 'hoop', exhaust: [2, 'r'],
    grille: 'none', intake: [0.36, 0.14], crease: 0.008, scallop: 0.008,
  },
  // ラリー直系セダン：箱型＋大型ウイング
  ibuki: {
    ...base, L: 4.350, W: 1.770, H: 1.415, wb: 2.51, foh: 0.92,
    nose: 0.70, cowl: 0.91, belt: 0.92, deck: 0.98, tail: 0.94,
    ws0: 1.42, ws1: 2.02, rg0: 3.04, rg1: 3.58, wsCurve: 0.95, rgCurve: 0.95,
    planF: [0.3, 4.0], planR: [0.28, 4.4], sideF: [0.16, 3.0], sideR: [0.14, 3.2],
    bulge: 0.03, rSh: 0.055, flareF: 0.035, flareR: 0.035, tumble: 0.15,
    tireW: 0.225, rim: 'spoke6', rimColor: 0xeeeeea, doors: 4, caliper: 0xc1121a,
    headLamp: 'rect', tailLamp: 'rect2', wing: 'gtTall', exhaust: [1, 'r'], hoodVents: true,
    grille: 'bar', intake: [0.56, 0.17], fog: true, boxF: 0.028, boxR: 0.028, hoodRidge: [0.45, 0.014],
  },
  // ミッドシップ：キャビンが前、長いリアデッキ、低い
  shinonome: {
    ...base, L: 4.430, W: 1.810, H: 1.170, wb: 2.53, foh: 1.02,
    nose: 0.52, cowl: 0.74, belt: 0.80, deck: 0.90, tail: 0.86,
    ws0: 1.12, ws1: 1.94, rg0: 2.50, rg1: 3.10, wsCurve: 0.85, rgCurve: 1.2,
    planF: [0.52, 2.8], planR: [0.36, 3.6], sideF: [0.3, 2.0], sideR: [0.16, 3.0],
    tumble: 0.2, clr: 0.13, hoodBulge: 0.01, zcF: 0.34,
    tireW: 0.245, rim: 'spoke7', rimColor: 0x9aa0a6, caliper: 0xc8101a,
    headLamp: 'popup', tailLamp: 'fullbar', wing: 'tray', exhaust: [2, 'both'], sideIntake: true,
    grille: 'none', intake: [0.5, 0.09], creaseH: 0.6, crease: 0.02, wedge: 0.03,
  },
  // 大型GTクーペ：ロングノーズ、丸い尻、アーチ型ウイング
  otori: {
    ...base, L: 4.520, W: 1.810, H: 1.275, wb: 2.55, foh: 0.94,
    nose: 0.60, cowl: 0.85, belt: 0.88, deck: 0.93, tail: 0.86,
    ws0: 1.66, ws1: 2.36, rg0: 2.94, rg1: 3.92, wsCurve: 0.85, rgCurve: 0.8,
    bulge: 0.06, crown: 0.04, roofArc: 0.035, hoodBulge: 0.035,
    planF: [0.56, 2.7], planR: [0.5, 2.8], sideF: [0.28, 2.1], sideR: [0.26, 2.2],
    rSh: 0.1, rRoof: 0.12, flareF: 0.025, flareR: 0.04, tumble: 0.21,
    tireW: 0.255, rim: 'spoke5', rimColor: 0xc8ccd0, caliper: 0x17171b,
    headLamp: 'oval', tailLamp: 'round4w', wing: 'hoopTall', exhaust: [1, 'r'],
    grille: 'none', intake: [0.5, 0.16], crease: 0.008, scallop: 0.008,
  },
  // 直6ツインターボ4WDクーペ：筋肉質な箱
  kurogane: {
    ...base, L: 4.600, W: 1.785, H: 1.360, wb: 2.72, foh: 0.86,
    nose: 0.69, cowl: 0.89, belt: 0.91, deck: 0.97, tail: 0.93,
    ws0: 1.52, ws1: 2.20, rg0: 3.02, rg1: 3.80, wsCurve: 0.95, rgCurve: 0.9,
    planF: [0.34, 3.6], planR: [0.3, 4.0], sideF: [0.18, 2.8], sideR: [0.15, 3.2],
    bulge: 0.035, rSh: 0.06, flareF: 0.03, flareR: 0.04,
    tireW: 0.245, rim: 'spoke6', rimColor: 0x55595e, caliper: 0xd9a400,
    headLamp: 'rect', tailLamp: 'round4', wing: 'gt', exhaust: [1, 'r'], hoodVents: false,
    grille: 'bar', intake: [0.5, 0.15], boxF: 0.02, boxR: 0.03, hoodRidge: [0.5, 0.012],
  },
  // 7.0L V8：幅広・ロングノーズ・ガラスハッチ
  brawler: {
    ...base, L: 4.460, W: 1.930, H: 1.245, wb: 2.685, foh: 0.98,
    nose: 0.57, cowl: 0.84, belt: 0.88, deck: 0.95, tail: 0.90,
    ws0: 1.78, ws1: 2.48, rg0: 2.98, rg1: 4.04, wsCurve: 0.85, rgCurve: 0.85,
    bulge: 0.05, crown: 0.04, hoodBulge: 0.05, waist: 0.03,
    planF: [0.6, 2.6], planR: [0.36, 3.6], sideF: [0.34, 2.0], sideR: [0.16, 3.0],
    rSh: 0.09, flareF: 0.035, flareR: 0.045, tumble: 0.24, clr: 0.13,
    tireW: 0.285, rim: 'spoke5t', rimColor: 0x1c1c1e, caliper: 0xc81a1a, rimR: 0.7,
    headLamp: 'oval', tailLamp: 'oval4', wing: 'lip', exhaust: [4, 'center'],
    grille: 'none', intake: [0.5, 0.1], hoodRidge: [0.4, 0.03], scallop: 0.012,
  },
  // 快速ワゴン：長い屋根、角ばったオーバーフェンダー。寸法は Meshy で作った車体（js/gfx/meshy/hisui.js）に合わせてある
  hisui: {
    ...base, L: 4.567, W: 1.800, H: 1.430, wb: 2.63, foh: 0.92, clr: 0.155,
    nose: 0.71, cowl: 0.93, belt: 0.95, deck: 1.02, tail: 0.98,
    ws0: 1.30, ws1: 2.06, rg0: 4.10, rg1: 4.40, wsCurve: 0.95, rgCurve: 1.0,
    planF: [0.34, 3.8], planR: [0.26, 4.4], sideF: [0.16, 3.0], sideR: [0.12, 3.4],
    tumble: 0.15, rSh: 0.05, rRoof: 0.07, crown: 0.018, roofArc: 0.014, hoodBulge: 0.01,
    flareF: 0.02, flareR: 0.03, boxF: 0.02, boxR: 0.035, arch: 1.12,
    tireW: 0.225, rim: 'spoke6', rimColor: 0x3a3d42, rimR: 0.74, doors: 4,
    headLamp: 'rect', tailLamp: 'bar', wing: 'roof', exhaust: [1, 'r'],
    grille: 'slot', intake: [0.46, 0.11], wedge: 0.004,
  },
  // リアエンジン：涙滴型、丸目、張り出したリアフェンダー
  stahl: {
    ...base, L: 4.435, W: 1.830, H: 1.295, wb: 2.35, foh: 0.98,
    nose: 0.58, cowl: 0.82, belt: 0.87, deck: 0.90, tail: 0.74,
    ws0: 1.30, ws1: 2.00, rg0: 2.46, rg1: 3.86, wsCurve: 0.85, rgCurve: 0.9,
    bulge: 0.065, crown: 0.045, roofArc: 0.045, hoodBulge: -0.015,
    planF: [0.6, 2.4], planR: [0.56, 2.5], sideF: [0.32, 1.9], sideR: [0.3, 2.0],
    rSh: 0.11, rRoof: 0.13, flareF: 0.02, flareR: 0.07, tumble: 0.2, waist: 0.035,
    tireW: 0.275, rim: 'spoke5t', rimColor: 0xb8bcc0, caliper: 0xc8a400, rimR: 0.7,
    headLamp: 'round1', tailLamp: 'fullbar', wing: 'whale', exhaust: [2, 'both'], fenderLamps: true,
    grille: 'none', intake: [0.5, 0.09], crease: 0.006, scallop: 0.004,
  },
};
