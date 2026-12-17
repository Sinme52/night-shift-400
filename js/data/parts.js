// NIGHT SHIFT 400 — チューニングパーツ定義
//
// 各カテゴリは「ステージ0 = 純正」を含まない配列。tune[cat] = 装着ステージ（0 = 純正）。
// 価格は base × 車両ごとの tier。効果の数値は sim/spec.js が解釈する。

export const PART_CATS = [
  {
    id: 'intake', group: 'engine', name: '吸気',
    info: '吸入抵抗を減らして高回転の充填効率を上げる。',
    stages: [
      { name: 'スポーツエアクリーナー', price: 38000, desc: '高回転域 +2%。吸気音が大きくなる。' },
      { name: '大口径スロットル＋サージタンク', price: 148000, desc: '高回転域 +4.5%。全域でレスポンス向上。' },
    ],
  },
  {
    id: 'exhaust', group: 'engine', name: '排気',
    info: '排気抵抗を減らす。ターボ車はタービンの回りも良くなる。',
    stages: [
      { name: 'スポーツマフラー', price: 85000, desc: '高回転域 +3%。ターボ車はブーストの立ち上がりが少し早くなる。' },
      { name: 'フルエキゾースト（EXマニ＋ストレート）', price: 268000, desc: '高回転域 +6%。シフト時にアフターファイアが出る。' },
    ],
  },
  {
    id: 'ecu', group: 'engine', name: 'ECU',
    info: '燃料と点火を最適化。レブリミットやブーストの設定変更が可能になる。',
    stages: [
      { name: 'ROMチューン', price: 98000, desc: '全域 +4%。レブリミット／ブースト設定を解放。' },
      { name: 'フルコンピューター', price: 320000, desc: '全域 +7%。ローンチコントロール（2ステップ）を解放。' },
    ],
  },
  {
    id: 'cam', group: 'engine', name: 'カムシャフト',
    reName: 'ポート加工',
    info: 'バルブの開いている時間を延ばし、パワーバンドを高回転側へ移す。低回転トルクは痩せる。',
    stages: [
      { name: 'ハイカム（264°）', reName: 'サイドポート拡大', price: 138000, desc: 'パワーバンドが約+4%高回転へ。上が伸び、下が細る。' },
      { name: 'レーシングカム（280°）', reName: 'ブリッジポート', price: 298000, desc: 'パワーバンドが約+10%高回転へ。アイドリングは不安定。要・高回転シフト。' },
    ],
  },
  {
    id: 'internals', group: 'engine', name: 'エンジン内部',
    info: 'ピストン・コンロッド・クランクの強化。パワーは増えないが、「壊れない上限」が上がる。',
    stages: [
      { name: '鍛造ピストン＋H断面コンロッド', price: 480000, desc: '許容トルク 1.6倍。レブリミット上限 +300rpm。' },
      { name: 'フルカウンタークランク＋完全バランス', price: 980000, desc: '許容トルク 2.3倍。レブリミット上限 +700rpm。回転が軽くなる。' },
    ],
  },
  {
    id: 'turbo', group: 'engine', name: '過給機',
    info: 'ターボ車はタービン交換、NA車はボルトオンターボ。大きいタービンほど上は出るが、立ち上がり（ラグ）が遅くなる。',
    stagesTurbo: [
      { name: 'ハイフロータービン', price: 280000, desc: '最大ブースト +0.5bar。スプール回転 +8%。' },
      { name: 'ビッグタービンキット', price: 620000, desc: '最大ブースト +1.0bar。スプール回転 +28%、ラグ大。' },
      { name: 'ドラッグ用 T-MONSTER シングル', price: 1250000, desc: '最大ブースト +1.6bar。下はスカスカ、上は別世界。' },
    ],
    stagesNA: [
      { name: 'ボルトオンターボ（低ブースト）', price: 420000, desc: '最大 0.5bar の後付けターボ。純正内部でも耐えられる範囲。' },
      { name: 'ターボキット＋圧縮比ダウン', price: 780000, desc: '最大 0.85bar。圧縮比を落とすので下は細る。要・内部強化。' },
      { name: 'ドラッグ用ビッグシングル', price: 1380000, desc: '最大 1.25bar。もはや別のエンジン。' },
    ],
  },
  {
    id: 'intercooler', group: 'engine', name: 'インタークーラー', needsBoost: true,
    info: '圧縮で熱くなった吸気を冷やす。高ブーストほど効果が大きく、ノッキング耐性も上がる。',
    stages: [
      { name: '前置きインタークーラー', price: 128000, desc: '過給時のトルク +4〜8%。高ブースト時の効率低下を抑える。' },
    ],
  },
  {
    id: 'nos', group: 'engine', name: 'ナイトラス（NOS）',
    info: '亜酸化窒素を噴射して一時的に出力を上乗せ。全開・3000rpm以上でのみ作動。1レース約8秒ぶん。',
    stages: [
      { name: 'ドライショット 50ps', price: 180000, desc: '+50ps。純正エンジンでも比較的安全。' },
      { name: 'ウェットショット 100ps', price: 340000, desc: '+100ps。低回転で撃つとトルクが跳ね上がり、エンジンに厳しい。' },
      { name: 'ダイレクトポート 160ps', price: 620000, desc: '+160ps。要・内部強化。' },
    ],
  },
  {
    id: 'clutch', group: 'drive', name: 'クラッチ',
    info: 'エンジントルクを受け止める容量。足りないと全開で滑る。容量が大きいほど半クラッチは難しくなる。',
    stages: [
      { name: '強化クラッチ（メタル）', price: 98000, desc: '伝達容量 純正比1.55倍。繋がりはやや唐突。' },
      { name: 'ツインプレート', price: 248000, desc: '伝達容量 2.3倍。半クラ領域が狭い。' },
      { name: 'トリプルプレート', price: 420000, desc: '伝達容量 3.4倍。ほぼON/OFF。回転が軽い。' },
    ],
  },
  {
    id: 'flywheel', group: 'drive', name: 'フライホイール',
    info: '軽くすると吹け上がりが鋭くなる。その代わり発進で回転が落ちやすい。',
    stages: [
      { name: '軽量クロモリフライホイール', price: 72000, desc: 'エンジン回転慣性 −28%。低いギアの加速が良くなる。' },
    ],
  },
  {
    id: 'gearbox', group: 'drive', name: 'ミッション',
    info: 'シフトに掛かる時間と、ギア比の自由度。',
    stages: [
      { name: 'クイックシフト＋強化シンクロ', price: 88000, desc: 'シフト時間 0.22秒→0.15秒。' },
      { name: 'クロスドグミッション', price: 680000, desc: 'シフト時間 0.08秒。アクセルを抜けばクラッチ無しでシフトアップ可。各ギア比を調整可能。' },
      { name: 'シーケンシャルドグ＋点火カット', price: 1480000, desc: 'シフト時間 0.045秒。全開のままクラッチ無しでシフトアップ可。' },
    ],
  },
  {
    id: 'final', group: 'drive', name: 'ファイナルギア',
    info: '最終減速比を変更可能にする。加速寄り（ローギアード）か、伸び寄り（ハイギアード）か。',
    stages: [
      { name: 'ファイナルギアセット', price: 68000, desc: 'セッティング画面で最終減速比を調整できる。' },
    ],
  },
  {
    id: 'lsd', group: 'drive', name: 'デフ',
    info: '左右の駆動輪の回転差を制限する。片輪だけ空転するのを防ぎ、トラクションが上がる。',
    stages: [
      { name: '1.5way 機械式LSD', price: 128000, desc: '有効トラクション向上（中）。' },
      { name: '2way 機械式LSD（ドラッグ用）', price: 198000, desc: '有効トラクション向上（大）。' },
    ],
  },
  {
    id: 'driveline', group: 'drive', name: '駆動系軽量化',
    info: 'プロペラシャフトやドライブシャフトの軽量化。駆動ロスと回転慣性を減らす。',
    stages: [
      { name: 'カーボンプロペラシャフト＋軽量ハブ', price: 168000, desc: '駆動効率 +2%。ホイール側の回転慣性 −15%。' },
    ],
  },
  {
    id: 'tires', group: 'chassis', name: 'タイヤ',
    info: '路面と接する唯一の部品。グリップが高いタイヤほど、温まっていないと本領を出さない。',
    stages: [
      { name: 'スポーツラジアル', price: 64000, desc: 'グリップ μ1.08。扱いやすい。' },
      { name: 'ハイグリップラジアル', price: 108000, desc: 'グリップ μ1.18。' },
      { name: 'セミスリック', price: 168000, desc: 'グリップ μ1.32。冷えていると滑る。雨に弱い。' },
      { name: 'ドラッグラジアル', price: 238000, desc: 'グリップ μ1.55。バーンアウト必須。雨では使い物にならない。' },
    ],
  },
  {
    id: 'suspension', group: 'chassis', name: 'サスペンション',
    info: '加速時の荷重移動をコントロールする。',
    stages: [
      { name: '車高調', price: 148000, desc: '重心が下がり、姿勢変化が安定。' },
      { name: 'ドラッグセットアップ', price: 268000, desc: '後輪駆動は荷重を後ろへ多く載せ、FFはフロントの浮きを抑える。' },
    ],
  },
  {
    id: 'weight', group: 'chassis', name: '軽量化',
    info: '軽さは加速のすべてに効く。',
    stages: [
      { name: 'ステージ1（内装・遮音材撤去）', price: 60000, desc: '車重 −4%。' },
      { name: 'ステージ2（アクリル窓・バケットシート）', price: 220000, desc: '車重 −8%。' },
      { name: 'ステージ3（カーボンボンネット・ドア）', price: 580000, desc: '車重 −13%。' },
    ],
  },
  {
    id: 'aero', group: 'chassis', name: 'エアロ',
    info: '外観パーツ。空気抵抗がわずかに減り、後半の伸びに効く。',
    stages: [
      { name: 'エアロキット＋GTウイング', price: 198000, desc: '空気抵抗 −5%。見た目が変わる。' },
    ],
  },
];

export const PART_GROUPS = [
  { id: 'engine', name: 'エンジン' },
  { id: 'drive', name: '駆動系' },
  { id: 'chassis', name: '車体・足回り' },
];

export const PART_BY_ID = Object.fromEntries(PART_CATS.map(c => [c.id, c]));

/** その車で使えるステージ配列を返す（無ければ空配列）。 */
export function stagesFor(cat, car, tune = {}) {
  const c = typeof cat === 'string' ? PART_BY_ID[cat] : cat;
  if (c.id === 'turbo') return car.engine.aspiration === 'T' ? c.stagesTurbo : c.stagesNA;
  if (c.needsBoost) {
    const boosted = car.engine.aspiration === 'T' || (tune.turbo || 0) > 0;
    return boosted ? c.stages : [];
  }
  return c.stages;
}

export function stageName(cat, car, stage) {
  const c = typeof cat === 'string' ? PART_BY_ID[cat] : cat;
  if (!stage) return '純正';
  const st = stagesFor(c, car, { turbo: 1 })[stage - 1];
  if (!st) return '純正';
  return (car.engine.type === 'RE' && st.reName) ? st.reName : st.name;
}

export function catName(cat, car) {
  const c = typeof cat === 'string' ? PART_BY_ID[cat] : cat;
  return (car.engine.type === 'RE' && c.reName) ? c.reName : c.name;
}

export function partPrice(cat, car, stage) {
  const c = typeof cat === 'string' ? PART_BY_ID[cat] : cat;
  const st = stagesFor(c, car, { turbo: 1 })[stage - 1];
  if (!st) return 0;
  const tierScale = c.group === 'chassis' ? 0.6 + 0.4 * car.tier : car.tier;
  return Math.round(st.price * tierScale / 1000) * 1000;
}

export const EMPTY_TUNE = Object.fromEntries(PART_CATS.map(c => [c.id, 0]));

/** 装着済みパーツの合計金額（売却査定などに使う）。 */
export function tuneValue(car, tune) {
  let v = 0;
  for (const c of PART_CATS) {
    const s = tune[c.id] || 0;
    for (let i = 1; i <= s; i++) v += partPrice(c, car, i);
  }
  return v;
}
