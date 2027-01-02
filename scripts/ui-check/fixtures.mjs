// 画面の検査の偽の記録の API と例の取引・画像（値はすべて架空）
import { readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { settleLayers } from './base.mjs';

// ── 偽の記録の API（記憶の中だけ。値はすべて架空。形は api/src/loss_note_api/routes.py に合わせる） ──
export const FAKE_US30 = {
  id: 'inst-us30',
  name: 'US30',
  underlyingKind: 'index',
  productForm: 'spotCfd',
  priceCurrency: null,
  multiplier: 1,
  quantityStep: 1,
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
};

/** 前に記録した架空の取引（開いたときの既定 R1 の確かめ: 銘柄 US30・数量 2） */
export function fakeTrade(id, instrumentId, quantity, createdAt) {
  return {
    id,
    schemaVersion: 1,
    createdAt,
    updatedAt: createdAt,
    snapshot: {
      instrument: {
        multiplier: 1,
        quantityStep: 1,
        priceCurrency: null,
        underlyingKind: 'index',
        productForm: 'spotCfd',
      },
      capitalYen: null,
      riskTolerancePct: 1,
    },
    record: {
      status: 'closed',
      source: 'manual',
      instrumentId,
      side: 'L',
      lc: 99.5,
      lcBasis: 'chart',
      stopOrderPlaced: 'unanswered',
      lcDecidedBeforeEntry: true,
      lcMove: { kind: 'none' },
      timeframeChange: 'none',
      entries: [{ price: 100, quantity }],
      exit: {
        time: createdAt,
        price: 99.5,
        orderType: 'unknown',
        reason: 'other',
        gapSlip: 'unanswered',
      },
      fees: [],
    },
  };
}

// ── 取引の一覧・詳細・直すの例（Issue #9 の例の表 L1〜L3・D1・D2・E1・E2・H1。値はすべて架空）──
// 作った時刻はすべて t-last（1700000100000）より前（記録する画面の既定 R1 を変えない）。
// 損益 = (決済 − イン) × 数量。資金 1,000,000 円（L2 は資金なし）
export const DAY_MS = 86400000;
export const T_1110 = Date.UTC(2026, 10, 10, 0, 0);
export const SNAP = {
  instrument: {
    multiplier: 1,
    quantityStep: 1,
    priceCurrency: null,
    underlyingKind: 'index',
    productForm: 'spotCfd',
  },
  capitalYen: 1000000,
  riskTolerancePct: 1,
};
export function exampleTrade(id, createdAt, over = {}, top = {}) {
  const record = {
    status: 'closed',
    source: 'manual',
    instrumentId: FAKE_US30.id,
    side: 'L',
    lc: 99.5,
    lcBasis: 'chart',
    stopOrderPlaced: 'unanswered',
    lcDecidedBeforeEntry: true,
    lcMove: { kind: 'none' },
    timeframeChange: 'none',
    entries: [{ price: 100, quantity: 10000 }],
    exit: {
      time: T_1110,
      price: 99.5,
      orderType: 'unknown',
      reason: 'other',
      gapSlip: 'unanswered',
    },
    fees: [],
    statementPnlYen: -5000,
    ...over,
  };
  for (const k of Object.keys(record)) if (record[k] === undefined) delete record[k];
  return { id, schemaVersion: 1, createdAt, updatedAt: createdAt, snapshot: SNAP, record, ...top };
}
export const TX_L1 = exampleTrade('x-l1', 1700000000001);
export const TX_L2 = exampleTrade(
  'x-l2',
  1700000000002,
  {
    side: 'S',
    lc: 150.5,
    entries: [{ price: 150, quantity: 10000 }],
    exit: {
      time: T_1110 + 2 * DAY_MS,
      price: 149,
      orderType: 'unknown',
      reason: 'tp',
      gapSlip: 'unanswered',
    },
    statementPnlYen: 10000,
  },
  { snapshot: { ...SNAP, capitalYen: null } },
);
export const TX_L3 = exampleTrade('x-l3', 1700000000003, {
  lc: undefined,
  lcDecidedBeforeEntry: false,
  entries: [{ price: 100, quantity: 3000 }],
  exit: {
    time: T_1110 + DAY_MS,
    price: 101,
    orderType: 'unknown',
    reason: 'other',
    gapSlip: 'unanswered',
  },
  statementPnlYen: 3000,
});
export const D1_RECORD = {
  lcMove: { kind: 'widened', after: 99.2 },
  exit: {
    time: T_1110 - DAY_MS,
    price: 99.2,
    orderType: 'unknown',
    reason: 'other',
    gapSlip: 'unanswered',
  },
  statementPnlYen: -8000,
  entryChartTimeframe: '4h',
};
export const TX_D1 = exampleTrade(
  'x-d1',
  1700000000004,
  { ...D1_RECORD, exitChartTimeframe: '1d' },
  {
    charts: {
      entry: { contentType: 'image/png', size: 1 },
      exit: { contentType: 'image/png', size: 1 },
    },
  },
);
export const TX_D2 = exampleTrade(
  'x-d2',
  1700000000005,
  { ...D1_RECORD, exit: { ...D1_RECORD.exit, time: T_1110 - 2 * DAY_MS } },
  { charts: { entry: { contentType: 'image/png', size: 1 } } },
);
export const TX_E1 = exampleTrade('x-e1', 1700000000006, {
  lcMove: { kind: 'widened', after: 99.2 },
  exit: {
    time: T_1110 - 3 * DAY_MS,
    price: 99.5,
    orderType: 'unknown',
    reason: 'other',
    gapSlip: 'unanswered',
  },
});
export const TX_E2 = exampleTrade('x-e2', 1700000000007, {
  exit: {
    time: T_1110 - 4 * DAY_MS,
    price: 99.5,
    orderType: 'unknown',
    reason: 'other',
    gapSlip: 'unanswered',
  },
  entryChartTimeframe: '4h',
  exitChartTimeframe: '1d',
});
/** Issue #34 の撮影の場面（物差し）: 危ない勝ちで LC を広げていた（L）・TP を入れた（L）・ショートで LC を広げた。架空の値。
 * 決済の時刻は一覧・ホームの並びの後ろ（既存の手順の件数・並びを変えない） */
export const rulerExit = (days, price, reason = 'other') => ({
  time: T_1110 - days * DAY_MS,
  price,
  orderType: 'unknown',
  reason,
  gapSlip: 'unanswered',
});
export const TX_R1 = exampleTrade('x-r1', 1700000000011, {
  lcMove: { kind: 'widened', after: 99.2 },
  exit: rulerExit(20, 100.75),
  statementPnlYen: 7500,
});
export const TX_R2 = exampleTrade('x-r2', 1700000000012, {
  tp: 101,
  exit: rulerExit(21, 101, 'tp'),
  statementPnlYen: 10000,
});
export const TX_R3 = exampleTrade('x-r3', 1700000000013, {
  side: 'S',
  lc: 150.5,
  // エントリーの時刻は決済の 2 日 4 時間前（詳細の見出しの下の行に保有時間。#58）
  entries: [{ price: 150, quantity: 10000, time: T_1110 - 22 * DAY_MS - 2 * DAY_MS - 4 * 3600000 }],
  lcMove: { kind: 'widened', after: 150.8 },
  exit: rulerExit(22, 150.8),
  statementPnlYen: -8000,
});
/**
 * #202 の例 #6: 前からの「価格あり・決めていなかった」の取引（後から書いた LC 99.5・決済 100.75 → 危ない勝ち +1.5R）。値は架空。
 * EXAMPLE_TRADES には入れない（一覧の件数を変えない。LD1 だけが使う）
 */
export const TX_LATE = exampleTrade('x-late', 1700000000020, {
  lcDecidedBeforeEntry: false,
  exit: {
    time: T_1110 - DAY_MS,
    price: 100.75,
    orderType: 'unknown',
    reason: 'other',
    gapSlip: 'unanswered',
  },
  statementPnlYen: 7500,
});
export const EXAMPLE_TRADES = [
  TX_L1,
  TX_L2,
  TX_L3,
  TX_D1,
  TX_D2,
  TX_E1,
  TX_E2,
  TX_R1,
  TX_R2,
  TX_R3,
];
/**
 * 両建てのまとまり（#267。設計書 5.8 の H1・H2 を US30 の架空の値に置き換えた）。EXAMPLE_TRADES には入れない（一覧の件数を
 * 変えない。G267 だけが使う）。x-gf1 / x-gc1 = まだ結んでいない本玉 L と決済の代わり S（結ぶと +0.9R・計画どおりの勝ち）、
 * x-gf2 / x-gc2 = まとまり x-g2（LC を割った後に固定 = B）
 */
const groupTrade = (id, createdAt, side, entry, lc, exit, top = {}) =>
  exampleTrade(
    id,
    createdAt,
    {
      side,
      lc,
      lcDecidedBeforeEntry: lc !== undefined,
      entries: [{ time: entry.time, price: entry.price, quantity: 10000 }],
      exit: {
        time: exit.time,
        price: exit.price,
        orderType: 'unknown',
        reason: 'other',
        gapSlip: 'unanswered',
      },
      statementPnlYen: undefined,
    },
    top,
  );
export const TX_GF1 = groupTrade(
  'x-gf1',
  1700000000031,
  'L',
  { time: T_1110 - 2 * DAY_MS, price: 100 },
  99.5,
  { time: T_1110, price: 100.6 },
);
export const TX_GC1 = groupTrade(
  'x-gc1',
  1700000000032,
  'S',
  { time: T_1110 - DAY_MS, price: 100.45 },
  undefined,
  { time: T_1110 + 300000, price: 100.62 },
);
export const TX_GF2 = groupTrade(
  'x-gf2',
  1700000000033,
  'L',
  { time: T_1110 - 4 * DAY_MS, price: 100 },
  99.5,
  { time: T_1110 - 2 * DAY_MS + 600000, price: 99.2 },
  { positionGroupId: 'x-g2' },
);
export const TX_GC2 = groupTrade(
  'x-gc2',
  1700000000034,
  'S',
  { time: T_1110 - 3 * DAY_MS, price: 99.35 },
  undefined,
  { time: T_1110 - 2 * DAY_MS + 900000, price: 99.22 },
  { positionGroupId: 'x-g2' },
);
export const GROUP_X_G2 = {
  id: 'x-g2',
  schemaVersion: 1,
  members: [
    {
      tradeId: 'x-gf2',
      role: 'main',
      entryTime: TX_GF2.record.entries[0].time,
      exitTime: TX_GF2.record.exit.time,
    },
    {
      tradeId: 'x-gc2',
      role: 'hedge',
      entryTime: TX_GC2.record.entries[0].time,
      exitTime: TX_GC2.record.exit.time,
    },
  ],
  createdAt: 1700000000040,
  updatedAt: 1700000000040,
};
export const GROUP_TRADES = [TX_GF1, TX_GC1, TX_GF2, TX_GC2];

/**
 * Issue #88 の例の表 S1 の 7 件（架空の値）。決済は端末の今日から 6 日前〜今日の 10:00（7 日・3 か月に入り、1 日は今日の 1 件）。
 * 1 A −1.0R・2 計画どおりの勝ち +2.0R・3 B LC を広げた −1.6R・4 危ない勝ち +0.5R・5 C LC なし・6 A −0.8R・7 計画どおりの勝ち +1.2R
 */
export function reviewExit(daysAgo) {
  const t = new Date();
  return new Date(t.getFullYear(), t.getMonth(), t.getDate() - daysAgo, 10, 0).getTime();
}
export function reviewTrade(i, id, price, over = {}, source = 'manual') {
  return exampleTrade(id, 1700000001000 + i, {
    source,
    exit: {
      time: reviewExit(6 - i),
      price,
      orderType: 'unknown',
      reason: 'other',
      gapSlip: 'unanswered',
    },
    statementPnlYen: Math.round((price - 100) * 10000),
    ...over,
  });
}
export const REVIEW_S1 = [
  reviewTrade(0, 'rv-1', 99.5),
  reviewTrade(1, 'rv-2', 101),
  reviewTrade(2, 'rv-3', 99.2, { lcMove: { kind: 'widened', after: 99.2 } }),
  reviewTrade(3, 'rv-4', 100.25, { timeframeChange: 'longer' }),
  reviewTrade(4, 'rv-5', 99, { lc: undefined, lcDecidedBeforeEntry: false }),
  reviewTrade(5, 'rv-6', 99.6),
  reviewTrade(6, 'rv-7', 100.6),
];
/**
 * 振り返り待ちの取引（#363・#369・設計書 C104・C105）。答えの欄（LC・2 つのタップ・LC を入る前に決めていたか・崩れの条件）を持たず
 * pendingReview: true。値は架空。EXAMPLE_TRADES には入れない（一覧の件数を変えない。PR369 だけが使う）。
 * px-1 = L・明細の損益 −3,000（今日の 9:00）、px-2 = S・明細の損益なし・価格の通貨 JPY（事実から +5,000。昨日の 9:00）
 */
export function pendingTrade(id, createdAt, over = {}, top = {}) {
  const t = exampleTrade(id, createdAt, over, top);
  const record = { ...t.record, pendingReview: true };
  for (const k of [
    'lc',
    'riskPlan',
    'lcDecidedBeforeEntry',
    'lcMove',
    'timeframeChange',
    'brokenCondition',
    'lcLossPlanYen',
  ])
    delete record[k];
  return { ...t, schemaVersion: 3, record };
}
/**
 * 買い増しでエントリーが 3 つの振り返り待ち（#369 の再レビュー N6。詳細の事実の段のインが「 / 」の後で折れるか。7 日の範囲の外 =
 * 振り返りのタブの 1 行の件数を変えない）。明細の損益 −1,234,567 = 一覧の行の右の列の長い金額（#380 の例 E10。幅 360 で 1 行に
 * 出て、「振り返り待ち」の文字を切らない）
 */
export const PENDING_MANY_ENTRIES = pendingTrade('px-3', 1700000004003, {
  entries: [
    { price: 12345.5, quantity: 3000 },
    { price: 12360, quantity: 3000 },
    { price: 12380.25, quantity: 4000 },
  ],
  exit: {
    time: reviewExit(9) - 3600000,
    price: 12300,
    orderType: 'unknown',
    reason: 'other',
    gapSlip: 'unanswered',
  },
  statementPnlYen: -1234567,
});
/**
 * 買い増しでエントリーが 2 つの振り返り待ち（#378 の例 E1）: L・100 × 100 → 102 × 100・決済 103（指値・TP）・明細の損益 38,000 /
 * 手数料 2,000・乗数 10・円建て。答えの単位の文脈だけに入れる（ホームの件数・ほかの単位の件数を変えない）。LC 99 と 2 つのタップで
 * 計画どおりの勝ち +1.0R
 */
export const PENDING_TWO_ENTRIES = pendingTrade(
  'px-4',
  1700000004004,
  {
    source: 'statement',
    entries: [
      { price: 100, quantity: 100, time: reviewExit(2) - 7200000 },
      { price: 102, quantity: 100, time: reviewExit(2) - 6000000 },
    ],
    exit: {
      time: reviewExit(2) - 3600000,
      price: 103,
      orderType: 'limit',
      reason: 'tp',
      gapSlip: 'unanswered',
    },
    statementPnlYen: 38000,
    fees: [{ amountYen: 2000 }],
  },
  {
    snapshot: {
      ...SNAP,
      instrument: { ...SNAP.instrument, multiplier: 10, priceCurrency: 'JPY' },
    },
  },
);
/**
 * 日付だけの時刻（#393・設計書 C115・C116）の取引。エントリーは日付（日本時間）だけ・決済は日付だけ（その日の終わり = 翌日 0:00 の
 * 1 ms 前）。px-day = 振り返り待ち（11/02 → 11/05）、px-day2 = エントリーが 2 つ（11/02・11/04）の振り返り待ち、t-day = 答えのある
 * 取引（A・−1.0R 相当）。値は架空。EXAMPLE_TRADES・PENDING_TRADES には入れない（ほかの単位の件数を変えない。T-A12・E393・L393・
 * D393 だけが使う）
 */
export const DAY_ONLY_EXIT_END = Date.UTC(2026, 10, 5, 15) - 1;
const dayOnlyExit = {
  time: DAY_ONLY_EXIT_END,
  dateOnly: true,
  price: 99.5,
  orderType: 'unknown',
  reason: 'other',
  gapSlip: 'unanswered',
};
export const DAY_ONLY_PENDING = pendingTrade('px-day', 1700000004020, {
  source: 'import',
  entries: [{ day: '2026-11-02', price: 100, quantity: 10000 }],
  exit: dayOnlyExit,
});
export const DAY_ONLY_PENDING_TWO = pendingTrade('px-day2', 1700000004021, {
  source: 'import',
  entries: [
    { day: '2026-11-02', price: 100, quantity: 5000 },
    { day: '2026-11-04', price: 100.2, quantity: 5000 },
  ],
  exit: dayOnlyExit,
  statementPnlYen: -6000,
});
/** ［時刻だけ先に保存］ でエントリーの時刻（日本時間 11/02 10:15）だけを入れた後の振り返り待ち（決済は日付だけのまま） */
export const DAY_ONLY_HALF = pendingTrade('px-dayh', 1700000004023, {
  source: 'import',
  entries: [{ time: Date.UTC(2026, 10, 2, 1, 15), price: 100, quantity: 10000 }],
  exit: dayOnlyExit,
});
export const DAY_ONLY_ANSWERED = exampleTrade('t-day', 1700000004022, {
  source: 'import',
  entries: [{ day: '2026-11-02', price: 100, quantity: 10000 }],
  exit: dayOnlyExit,
});
export const PENDING_TRADES = [
  pendingTrade('px-1', 1700000004001, {
    exit: {
      time: reviewExit(0) - 3600000,
      price: 99.7,
      orderType: 'unknown',
      reason: 'other',
      gapSlip: 'unanswered',
    },
    statementPnlYen: -3000,
  }),
  pendingTrade(
    'px-2',
    1700000004002,
    {
      side: 'S',
      entries: [{ price: 150, quantity: 10000 }],
      exit: {
        time: reviewExit(1) - 3600000,
        price: 149.5,
        orderType: 'unknown',
        reason: 'other',
        gapSlip: 'unanswered',
      },
      statementPnlYen: undefined,
      // 価格の通貨が口座と同じ円（事実から損益 +5,000 円が出る。#370・C106）
    },
    { snapshot: { ...SNAP, instrument: { ...SNAP.instrument, priceCurrency: 'JPY' } } },
  ),
];
/**
 * 足のデータ（#365）を付けた振り返り待ち（#386・設計書 C112 の T-A11）: L・数量 10,000・エントリーは 4 日前の 7:00・決済はその 60 分後。
 * 足は 5 分足 120 本（最初のエントリーの足は 81 本目 = 前に 80 本・後ろに 39 本）を式で作る（値は架空。実際の相場を写さない）。
 * 答えの単位の文脈だけに入れる（ほかの単位の件数を変えない）。偽の API の bars に PENDING_BARS_DOC を置いて使う
 */
export const PENDING_BARS_ENTRY_INDEX = 80;
export const PENDING_BARS_DOC = (() => {
  const step = 5 * 60000;
  const entryAt = reviewExit(4) - 3 * 3600000;
  const t0 = entryAt - PENDING_BARS_ENTRY_INDEX * step;
  const r2 = (x) => Math.round(x * 100) / 100;
  const bars = [];
  let prev = 100;
  for (let i = 0; i < 120; i++) {
    const close = r2(100 + 0.8 * Math.sin(i / 7) + 0.3 * Math.sin(i / 2.3));
    const open = prev;
    bars.push({
      time: t0 + i * step,
      open,
      high: r2(Math.max(open, close) + 0.05 + 0.02 * (i % 3)),
      low: r2(Math.min(open, close) - 0.05 - 0.02 * (i % 4)),
      close,
    });
    prev = close;
  }
  return { timeframe: '5m', symbol: 'EXAMPLE:IDX1!', source: 'TradingView', bars };
})();
export const PENDING_WITH_BARS = (() => {
  const bars = PENDING_BARS_DOC.bars;
  const entry = bars[PENDING_BARS_ENTRY_INDEX];
  const exitBar = bars[PENDING_BARS_ENTRY_INDEX + 12];
  const t = pendingTrade('px-bars', 1700000004005, {
    // イン = エントリーの足の終値 + 0.05（その足の値幅の中 = 印が足に重なる。高値は終値 + 0.05 以上。架空の値）
    entries: [
      {
        price: Math.round((entry.close + 0.05) * 100) / 100,
        quantity: 10000,
        time: entry.time + 120000,
      },
    ],
    exit: {
      time: exitBar.time + 60000,
      price: exitBar.close,
      orderType: 'unknown',
      reason: 'other',
      gapSlip: 'unanswered',
    },
    statementPnlYen: undefined,
  });
  return {
    ...t,
    bars: {
      timeframe: '5m',
      count: bars.length,
      firstTime: bars[0].time,
      lastTime: bars.at(-1).time,
    },
  };
})();
/** GET …/bars?timeframe= の本文（形は routes.py の get_bars。初めの 1 枚に base と、5 つの時間足の状態を添える） */
function frameBody(api, id, tf) {
  const base = api.bars[id];
  const f = api.frames[id] ?? { docs: {}, none: {}, lone: true };
  const frames = Object.fromEntries(
    ['5m', '15m', '1h', '4h', '1d'].map((t) => {
      if (t === base.timeframe || f.docs?.[t]) return [t, { state: 'saved' }];
      if (f.none?.[t] || f.lone) return [t, { state: 'none', reason: f.none?.[t] ?? 'noBars' }];
      return [t, { state: 'ready' }];
    }),
  );
  return { ...(f.docs?.[tf] ?? base), base: base.timeframe, frames };
}
const FRAME_MS = { '5m': 300000, '15m': 900000, '1h': 3600000, '4h': 14400000, '1d': 86400000 };
/**
 * PENDING_WITH_BARS のイン・決済に合う時間足の足（#441。前 200 本 + 後ろ 50 本。1 本の線の値を時間足ごとに区切る = どの時間足でも同じ
 * 動き。架空の値で、実際の相場を写さない）
 */
export function frameDocOf(tf, { source = 'Hyperliquid', before = 450, after = 50 } = {}) {
  const { entries, exit } = PENDING_WITH_BARS.record;
  const ms = FRAME_MS[tf];
  const wave = (t) => {
    const h = (t - entries[0].time) / 3600000;
    const at = (x) =>
      0.35 * Math.sin(x * 3.1) +
      0.9 * Math.sin(x / 2.7) +
      2.2 * Math.sin(x / 19) +
      5 * Math.sin(x / 170);
    return entries[0].price + at(h) - at(0);
  };
  const r2 = (x) => Math.round(x * 100) / 100;
  const from = Math.floor(entries[0].time / ms) * ms - before * ms;
  const to = Math.floor(exit.time / ms) * ms + after * ms;
  const bars = [];
  for (let t = from; t <= to; t += ms) {
    const pts = Array.from({ length: 13 }, (_, k) => wave(t + (k * ms) / 12));
    bars.push({
      time: t,
      open: r2(pts[0]),
      high: r2(Math.max(...pts) + 0.03),
      low: r2(Math.min(...pts) - 0.03),
      close: r2(pts[12]),
    });
  }
  return { timeframe: tf, symbol: 'xyz:EXAMPLE', source, bars };
}
/** 上の足に合わせた要約 */
export const frameSummaryOf = (doc) => ({
  timeframe: doc.timeframe,
  count: doc.bars.length,
  firstTime: doc.bars[0].time,
  lastTime: doc.bars.at(-1).time,
});
/**
 * 足のデータを付けた答えのある取引（#387・設計書 C113 の T-D4・T-E11）: PENDING_WITH_BARS と同じ足の時刻・同じイン・決済で、
 * LC はエントリーの足の前 20 本の安値の最小 − 0.05（崩れと見た足の安値の少し下。架空の値）。詳細・編集の単位の文脈だけに入れる
 */
export const ANSWERED_WITH_BARS = (() => {
  const bars = PENDING_BARS_DOC.bars;
  const low = Math.min(
    ...bars.slice(PENDING_BARS_ENTRY_INDEX - 20, PENDING_BARS_ENTRY_INDEX).map((b) => b.low),
  );
  const { record, bars: summary } = PENDING_WITH_BARS;
  const t = exampleTrade(
    'tx-bars',
    1700000004006,
    {
      entries: record.entries,
      exit: record.exit,
      lc: Math.round((low - 0.05) * 100) / 100,
      statementPnlYen: undefined,
    },
    { snapshot: { ...SNAP, instrument: { ...SNAP.instrument, priceCurrency: 'JPY' } } },
  );
  return { ...t, bars: summary };
})();
/**
 * 物差しの帯の崩れの形（#415 R5・AC-14 の T-D4）: ANSWERED_WITH_BARS と同じ足・同じ時刻・同じイン / 決済の価格で向きを S にし、LC を
 * イン + 0.64 に置く（決済がイン + 1.4 = LC を約 1.2R 越えた = 持ち続けた B）。計画の帯（イン〜LC）と越えた帯（LC〜決済・崩れの塗り）が出る。
 * 架空の値。詳細の単位の T-D4 の文脈だけに入れる
 */
export const ANSWERED_BARS_BREAK = (() => {
  const { record, bars: summary } = PENDING_WITH_BARS;
  const entry = record.entries[0].price;
  const t = exampleTrade(
    'tx-bars-b',
    1700000004007,
    {
      side: 'S',
      entries: record.entries,
      exit: record.exit,
      lc: Math.round((entry + 0.64) * 100) / 100,
      statementPnlYen: undefined,
    },
    { snapshot: { ...SNAP, instrument: { ...SNAP.instrument, priceCurrency: 'JPY' } } },
  );
  return { ...t, bars: summary };
})();
/**
 * 物差しの帯の窓・滑りの形（#415 R5 のデザインレビュー）: ANSWERED_BARS_BREAK と同じで、決済の理由を窓・滑り（はい）にしたもの = 計画どおり（A）。
 * 越えた帯は本文の色（段の塗りなし）。架空の値。詳細の単位の T-D4 の文脈だけに入れる
 */
export const ANSWERED_BARS_GAP = (() => {
  const t = ANSWERED_BARS_BREAK;
  return {
    ...t,
    id: 'tx-bars-g',
    createdAt: 1700000004008,
    record: { ...t.record, exit: { ...t.record.exit, reason: 'gapSlip', gapSlip: 'yes' } },
  };
})();
/**
 * 物差しの帯の LC なしの形（#415 R5 のデザインレビュー）: ANSWERED_BARS_BREAK と同じで LC なし（入る前に決めていない）= 極悪（C）。
 * 物差しは価格の位置の図で、当時の足に帯は出ない。架空の値。詳細の単位の T-D4 の文脈だけに入れる
 */
export const ANSWERED_BARS_NOLC = (() => {
  const t = ANSWERED_BARS_BREAK;
  const { lc: _lc, ...rest } = t.record;
  return {
    ...t,
    id: 'tx-bars-n',
    createdAt: 1700000004009,
    record: { ...rest, lcDecidedBeforeEntry: false },
  };
})();
/**
 * 足の依頼（#404・設計書 C121 の T-D5）: 足の要約の無い答えのある取引。エントリーに時刻あり（10:10）・印なし / 依頼中 /
 * 付けられなかった（priceMismatch）。詳細の単位の手順の文脈だけに入れる（ほかの手順の件数を変えない）
 */
const reqEntry = [{ price: 100, quantity: 10000, time: T_1110 - 50 * 60_000 }];
export const TX_BARS_READY = exampleTrade('tx-req', 1700000004030, { entries: reqEntry });
export const TX_BARS_REQUESTED = exampleTrade(
  'tx-reqd',
  1700000004031,
  { entries: reqEntry },
  { barsRequest: { requestedAt: 1800000000000 } },
);
export const TX_BARS_FAILED = exampleTrade(
  'tx-reqf',
  1700000004032,
  { entries: reqEntry },
  {
    barsRequest: {
      requestedAt: 1800000000000,
      failure: { reason: 'priceMismatch', at: 1800000060000 },
    },
  },
);
/** 足の依頼（#404・C121 の T-A13）: 足の要約の無い・エントリーに時刻のある振り返り待ち（答えの単位の手順の文脈だけに入れる） */
export const PX_BARS_READY = pendingTrade('px-req', 1700000004033, { entries: reqEntry });
/** 足の依頼（#417 の T-A13）: 同じ形の振り返り待ちの依頼中・付けられなかった（priceMismatch）。答えの単位の T-A13 の文脈だけに入れる */
export const PX_BARS_REQUESTED = pendingTrade(
  'px-reqd',
  1700000004034,
  { entries: reqEntry },
  { barsRequest: { requestedAt: 1800000000000 } },
);
export const PX_BARS_FAILED = pendingTrade(
  'px-reqf',
  1700000004035,
  { entries: reqEntry },
  {
    barsRequest: {
      requestedAt: 1800000000000,
      failure: { reason: 'priceMismatch', at: 1800000060000 },
    },
  },
);
/** 架空のオプションの銘柄（#377。乗数 1,000・円建て） */
export const FAKE_OPT_QRV = {
  ...FAKE_US30,
  id: 'inst-qrv-op',
  name: '架空指数QRVオプション',
  underlying: 'QRV',
  productForm: 'option',
  priceCurrency: 'JPY',
  multiplier: 1000,
};
/**
 * 向き・建てたとき / 決済したときの原資産の価格の無い足つきの振り返り待ち（#377・設計書 C108。約定の履歴の取り込みが作る形）。
 * P 36,000 売り 2 枚 120 → 50・P 35,000 買い 2 枚 60 → 20、明細の損益 +58,000・手数料 2,000。決済は今日の 9:30（ホームの直近の 2 行目。値は架空）。
 * 偽の API の銘柄に FAKE_OPT_QRV を足して使う
 */
export const PENDING_NO_UNDERLYING = (() => {
  const exitAt = reviewExit(0) - 1800000;
  const openAt = exitAt - 3 * DAY_MS;
  const t = pendingTrade(
    'px-nu',
    1700000004004,
    {
      source: 'statement',
      instrumentId: FAKE_OPT_QRV.id,
      side: undefined,
      entries: [{ quantity: 1, time: openAt }],
      exit: { time: exitAt, orderType: 'limit', reason: 'other', gapSlip: 'unanswered' },
      statementPnlYen: 58000,
      fees: [{ amountYen: 2000 }],
      legs: [
        {
          id: 'l1',
          optionType: 'P',
          contractMonth: '2027-01',
          strike: 36000,
          side: 'sell',
          quantity: 2,
          entry: { price: 120, time: openAt },
          exit: { price: 50, time: exitAt, kind: 'closed' },
        },
        {
          id: 'l2',
          optionType: 'P',
          contractMonth: '2027-01',
          strike: 35000,
          side: 'buy',
          quantity: 2,
          entry: { price: 60, time: openAt },
          exit: { price: 20, time: exitAt, kind: 'closed' },
        },
      ],
    },
    {
      snapshot: {
        ...SNAP,
        instrument: {
          multiplier: 1000,
          quantityStep: 1,
          priceCurrency: 'JPY',
          underlyingKind: 'index',
          productForm: 'option',
        },
      },
    },
  );
  return t;
})();
/**
 * 両建てのまとまり（#268・設計書 6.5）の 2 件（架空の値）: 本玉 L（イン 100・LC 99.5）を 2 日前に建て、1 日前の夜に決済の代わり S
 * （同じ量・LC なし）を 100.6 で建てて固定（+1.2R・計画どおりの勝ち）、at（既定は今日の 10:00）に両方を外した。固定は at の fixGap 前。偽の API は最上位の
 * positionGroupId・groupRole（偽の API だけの印）からまとまりを組み、範囲の一覧に positionGroups・groupMembers を返す
 */
export function groupPair(prefix, at = reviewExit(0), fixGap = 12 * 3600_000) {
  const fix = at - fixGap;
  const gid = `${prefix}-g`;
  const mainT = exampleTrade(
    `${prefix}-m`,
    1700000003001,
    {
      entries: [{ time: at - 2 * DAY_MS, price: 100, quantity: 10000 }],
      exit: {
        time: at,
        price: 100.9,
        orderType: 'unknown',
        reason: 'other',
        gapSlip: 'unanswered',
      },
      statementPnlYen: 9000,
    },
    { positionGroupId: gid, groupRole: 'main' },
  );
  const hedgeT = exampleTrade(
    `${prefix}-h`,
    1700000003002,
    {
      side: 'S',
      lc: undefined,
      lcDecidedBeforeEntry: false,
      entries: [{ time: fix, price: 100.6, quantity: 10000 }],
      exit: {
        time: at + 5 * 60_000,
        price: 100.9,
        orderType: 'unknown',
        reason: 'other',
        gapSlip: 'unanswered',
      },
      statementPnlYen: -3000,
    },
    { positionGroupId: gid, groupRole: 'hedge' },
  );
  return [mainT, hedgeT];
}
/** 振り返りの S1 + 両建てのまとまり 1 件（#268。8 件 = S1 の 7 件 + まとまり 1 件。LC が無いのは rv-5 の 1 件だけ） */
export const REVIEW_GROUP = [...REVIEW_S1, ...groupPair('rvg', reviewExit(0) - 3 * 3600_000)];

/** 偽の API: 取引の最上位の印からまとまり（#268。4.8 の形。時刻の写しは取引から） */
export function groupsOf(trades) {
  const by = new Map();
  for (const t of trades) {
    if (!t.positionGroupId) continue;
    const list = by.get(t.positionGroupId) ?? [];
    list.push({
      tradeId: t.id,
      role: t.groupRole ?? 'main',
      entryTime: t.record.entries[0]?.time ?? t.record.exit.time,
      exitTime: t.record.exit.time,
    });
    by.set(t.positionGroupId, list);
  }
  return [...by].map(([id, members]) => ({
    id,
    schemaVersion: 1,
    members,
    createdAt: 1700000003000,
    updatedAt: 1700000003000,
  }));
}
/** S4 の取り込んだ取引 2 件（A −1.0R・B −1.3R） */
export const REVIEW_IMPORTS = [
  reviewTrade(1, 'rv-i1', 99.5, {}, 'import'),
  reviewTrade(2, 'rv-i2', 99.35, { lcMove: { kind: 'widened', after: 99.3 } }, 'import'),
];
/** S2: 判定の出た取引 3 件（A 1・B 2） */
/**
 * ホームの今月の規律（#128）の取引: S1 の 7 件の決済を今日の 0:01〜0:07 に寄せる（月の初めに流しても今月に入る）。
 * 直近の流れの点 10 個は TX_H1（7 件）と合わせて出す
 */
export function homeMonthTrades() {
  const t = new Date();
  const start = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  return REVIEW_S1.map((x, i) => ({
    ...x,
    record: { ...x.record, exit: { ...x.record.exit, time: start + (i + 1) * 60_000 } },
  }));
}
export const REVIEW_S2 = REVIEW_S1.slice(0, 3);
/** 差が無い期間（S1 から 3 番の B を除く） */
export const REVIEW_NOGAP = REVIEW_S1.filter((t) => t.id !== 'rv-3');
/** 差も曲線の外の取引も無い期間（規律コスト「なし」） */
export const REVIEW_CLEAN = REVIEW_S1.filter((t) => t.id !== 'rv-3' && t.id !== 'rv-5');
/** 今日から 120 日前に決済した取引だけ（1 日・7 日・1 か月・3 か月はどれも 0 件） */
export const REVIEW_OLD = REVIEW_S1.map((t) => ({
  ...t,
  record: { ...t.record, exit: { ...t.record.exit, time: reviewExit(120) } },
}));
/** 大きな負け（LC を広げて −8.0R の B）が 1 件ある期間 */
export const REVIEW_BIG = [
  ...REVIEW_S1,
  reviewTrade(6, 'rv-big', 96, { lcMove: { kind: 'widened', after: 95.5 } }),
];
/**
 * 振り返りの気づき（#162）の心理ごとの集計の取引（架空の値。Issue の例 E1 の形）: 平常心 5 件（A 3・計画どおりの勝ち 2）、
 * 取り戻したい 5 件（B 3・危ない勝ち 1・C 1）、ほかは 1〜2 件（件数が少ない行。長めの名前も入れる）、タグなし 1 件
 */
export const withTags = (t, tags) => ({ ...t, emotionTags: tags });
export const REVIEW_INSIGHT = [
  withTags(reviewTrade(0, 'rvi-1', 99.5), ['calm']),
  withTags(reviewTrade(0, 'rvi-2', 99.55), ['calm']),
  withTags(reviewTrade(1, 'rvi-3', 101), ['calm']),
  withTags(reviewTrade(1, 'rvi-4', 99.5), ['calm']),
  withTags(reviewTrade(2, 'rvi-5', 100.75), ['calm']),
  withTags(reviewTrade(2, 'rvi-6', 99.2, { lcMove: { kind: 'widened', after: 99.2 } }), [
    'wantPosition',
    'recoup',
  ]),
  withTags(reviewTrade(3, 'rvi-7', 99, { lcMove: { kind: 'widened', after: 99 } }), ['recoup']),
  withTags(reviewTrade(3, 'rvi-8', 100.5, { timeframeChange: 'longer' }), [
    'overconfident',
    'recoup',
  ]),
  withTags(reviewTrade(4, 'rvi-9', 99, { lc: undefined, lcDecidedBeforeEntry: false }), [
    'recoup',
    'cantCut',
  ]),
  reviewTrade(4, 'rvi-10', 99.5),
  withTags(reviewTrade(5, 'rvi-11', 99.4, { lcMove: { kind: 'widened', after: 99.4 } }), [
    'fomo',
    'recoup',
    'confirmation',
  ]),
  withTags(reviewTrade(6, 'rvi-12', 99.5), ['lossAversion']),
  withTags(reviewTrade(6, 'rvi-13', 100.6), ['lossAversion']),
];
/**
 * 名前の長い心理が値の出る行になる期間（#162 のデザインレビュー）: 乗り遅れ怖い 5 件（B 2・A 3）・都合よく解釈 5 件（A 4・C 1）と、
 * 件数の少ない平常心 2 件（平常心は件数が少なくても基準の場所に出る）
 */
export const REVIEW_INSIGHT_LONG = [
  ...[0, 1, 2, 3, 4].map((i) =>
    withTags(
      reviewTrade(
        i,
        `rvl-f${i}`,
        i < 2 ? 99.2 : 99.5,
        i < 2 ? { lcMove: { kind: 'widened', after: 99.2 } } : {},
      ),
      ['fomo'],
    ),
  ),
  ...[0, 1, 2, 3, 4].map((i) =>
    withTags(
      reviewTrade(
        i,
        `rvl-c${i}`,
        99.5,
        i === 4 ? { lc: undefined, lcDecidedBeforeEntry: false } : {},
      ),
      ['confirmation'],
    ),
  ),
  withTags(reviewTrade(5, 'rvl-k1', 101), ['calm']),
  withTags(reviewTrade(6, 'rvl-k2', 99.5), ['calm']),
];
/**
 * 気づきの Good / More（#221）の取引（架空の値）: REVIEW_INSIGHT に Good / More を足す。More = 数量が多すぎた 5 件（値の出る行）・
 * 名前の長い話題 1〜2 件・自分で書いた行、Good = ルールどおりに動けた 5 件・早めに撤退できた 3 件・自分で書いた行
 */
export const withReflection = (t, good, more, notes = {}) => ({
  ...t,
  reflection: {
    good: { topics: good, notes: notes.good ?? [] },
    more: { topics: more, notes: notes.more ?? [] },
  },
});
export const REFLECT_PLAN = {
  'rvi-1': [['cutEarly', 'followedRules'], []],
  'rvi-2': [['cutEarly', 'followedRules'], [], { good: ['前提が崩れたので LC の前に決済した'] }],
  'rvi-3': [['followedRules', 'letProfitRun'], []],
  'rvi-4': [['cutEarly', 'followedRules'], []],
  'rvi-5': [['followedRules'], []],
  'rvi-6': [[], ['enteredEarly', 'oversized']],
  'rvi-7': [[], ['oversized', 'againstHigherTf']],
  'rvi-8': [[], ['oversized']],
  'rvi-9': [[], ['oversized', 'noExitPlan']],
  'rvi-11': [
    [],
    ['oversized', 'againstHigherTf', 'reEntered'],
    {
      more: [
        '入る前に数量を 1R から逆算して、許容リスクを超える分は入らない',
        '同じ日に 2 回目は入らない',
      ],
    },
  ],
};
export const REVIEW_REFLECT = REVIEW_INSIGHT.map((t) => {
  const plan = REFLECT_PLAN[t.id];
  return plan ? withReflection(t, plan[0], plan[1], plan[2]) : t;
});
/**
 * 振り返りの「規律が崩れた要因」の崩れ方（#239・C68）の取引（架空の値）: REVIEW_REFLECT に崩れの取引を 4 件足す。LC を広げた 5 件（値の出る
 * 行。rvi-6・rvi-7・rvi-11 と rvr-1・rvr-2）、件数が少ない行に 時間足を変えた・LC を決めずに入った・持ち続けた・過剰リスク（数量 50,000 →
 * 2.5%）・逆指値を取消・金額ありき。2 つ以上の崩れ方の取引があるので重なりの 1 行も出る
 */
export const REVIEW_REASON = [
  ...REVIEW_REFLECT,
  reviewTrade(1, 'rvr-1', 99, { lcMove: { kind: 'widened', after: 99.2 } }),
  reviewTrade(2, 'rvr-2', 99.3, {
    lcMove: { kind: 'widened', after: 99.3 },
    entries: [{ price: 100, quantity: 50000 }],
    statementPnlYen: -35000,
  }),
  reviewTrade(4, 'rvr-3', 99.5, { lcMove: { kind: 'cancelled' } }),
  reviewTrade(5, 'rvr-4', 99.75, { lcBasis: 'amount' }),
];
/**
 * 振り返りの「規律が崩れた要因」の銘柄（#141・C91）の銘柄（架空の値）: X40 と 架空指数X は同じ原資産・同じ通貨（同じ銘柄として数える。
 * C89）、Y225 は別の原資産、名前の長いオプションの銘柄は名前の長さ（360px の折り返し）を測る
 */
export const REVIEW_INSTRUMENT_LIST = [
  { ...FAKE_US30, id: 'inst-x40', name: 'X40', underlying: '架空指数X', priceCurrency: 'EUR' },
  { ...FAKE_US30, id: 'inst-xidx', name: '架空指数X', priceCurrency: 'EUR' },
  { ...FAKE_US30, id: 'inst-y225', name: 'Y225', underlying: '架空指数Y', priceCurrency: 'JPY' },
  {
    ...FAKE_US30,
    id: 'inst-ylong',
    name: 'Yミニオプション',
    underlying: '架空のとても長い名前の株価指数ミニ',
    productForm: 'option',
    priceCurrency: 'JPY',
  },
];
/**
 * 銘柄の切り口の取引（架空の値）: 架空指数X · EUR に 7 件（X40 4 件・架空指数X 3 件。LC を広げた B が 2 件 = 値の出る行）、
 * 架空指数Y · JPY に 2 件（件数が少ない行）、名前の長いオプションのまとまりに 1 件、US30（通貨が未設定 = その銘柄だけ）に 1 件、
 * 一覧に無い銘柄（銘柄が見つかりません）に 1 件
 */
export const REVIEW_INSTRUMENT = [
  ...[0, 1, 2, 3].map((i) =>
    reviewTrade(i, `rvn-x${i}`, i < 2 ? 99.2 : 99.5, {
      instrumentId: 'inst-x40',
      ...(i < 2 ? { lcMove: { kind: 'widened', after: 99.2 } } : {}),
    }),
  ),
  ...[4, 5, 6].map((i) => reviewTrade(i, `rvn-i${i}`, 100.5, { instrumentId: 'inst-xidx' })),
  reviewTrade(1, 'rvn-y1', 99.5, { instrumentId: 'inst-y225' }),
  reviewTrade(2, 'rvn-y2', 101, { instrumentId: 'inst-y225' }),
  reviewTrade(3, 'rvn-l1', 99.5, { instrumentId: 'inst-ylong' }),
  reviewTrade(4, 'rvn-u1', 99.5),
  reviewTrade(5, 'rvn-g1', 99.5, { instrumentId: 'inst-gone' }),
];
/** 期間の取引（#185）の状態ごとの題 */
export const REVIEW_TRADES_TITLE = {
  'review-trades': '取り戻したい',
  'review-trades-streak': '連勝の後',
  'review-trades-empty': '期間の取引',
  'review-trades-topic': '数量が多すぎた',
  'review-trades-notes': 'More の自分で書いた行',
  'review-trades-off': '崩れの取引',
  'review-trades-reason': 'LC を広げた',
  'review-trades-instrument': '架空指数X · EUR',
};
/**
 * 連勝の後（#185）の取引（架空の値。Issue の例 B3 の形）: 決済の古い順に W W B W W A W W B W W A W W A の 15 件（W = 計画どおりの
 * 勝ち +1.0R）。連勝の後は 3・6・9・12・15 件目の 5 件（60%・規律コスト −1.5R）。3・9 件目に「調子に乗った」。決済は 7 日の中で 1 分ずつ
 */
export const REVIEW_STREAK = Array.from({ length: 15 }, (_, k) => {
  const n = k + 1;
  const off = n % 3 === 0;
  const price = !off ? 100.5 : n === 3 ? 99.25 : n === 9 ? 99 : n === 15 ? 99.6 : 99.5;
  const over = n === 3 || n === 9 ? { lcMove: { kind: 'widened', after: price } } : {};
  const t = reviewTrade(0, `rvs-${n}`, price, over);
  const traded = {
    ...t,
    createdAt: 1700000002000 + n,
    record: { ...t.record, exit: { ...t.record.exit, time: reviewExit(5) + n * 60_000 } },
  };
  return n === 3 || n === 9 ? withTags(traded, ['overconfident']) : traded;
});
/** 取引の多い期間（合成 120 件。決済は今日から 0〜84 日前。10 件に 1 件が LC を広げた −1.5R の B） */
export const REVIEW_MANY = Array.from({ length: 120 }, (_, i) => {
  const daysAgo = Math.floor((119 - i) * 0.7);
  const price = i % 10 === 0 ? 99.25 : i % 3 === 0 ? 99.5 : 100.4;
  return exampleTrade(`rv-m${i}`, 1700000100000 + i, {
    exit: {
      time: reviewExit(daysAgo) + (i % 5) * 60000,
      price,
      orderType: 'unknown',
      reason: 'other',
      gapSlip: 'unanswered',
    },
    statementPnlYen: Math.round((price - 100) * 10000),
    ...(i % 10 === 0 ? { lcMove: { kind: 'widened', after: 99.2 } } : {}),
  });
});
/** #47 PR-2: JPY の口座 × USD 建て・為替 150 の取引（詳細の外貨建ての測りで一時だけ足す。架空の値） */
/** Issue #89: エントリー時・決済時 + 追加のチャート 5 枚（一言の有り無し・時間足の有り無しを混ぜる。値は架空） */
export const CHART_META = { contentType: 'image/png', size: 1 };
export const TX_C7 = exampleTrade(
  'x-c7',
  1700000000040,
  {
    ...D1_RECORD,
    exitChartTimeframe: '1d',
    extraCharts: [
      { slot: 'x2', timeframe: '1w', note: '上位足の環境（週足の高値の下）' },
      { slot: 'x1', timeframe: '15m', note: '下位足のタイミング' },
      { slot: 'x3' },
      { slot: 'x5', note: '指標の予定の画面' },
      { slot: 'x4', timeframe: '1h' },
    ],
  },
  {
    charts: Object.fromEntries(
      ['entry', 'exit', 'x1', 'x2', 'x3', 'x4', 'x5'].map((slot) => [slot, CHART_META]),
    ),
  },
);

/** 実際の桁の架空の銘柄と取引（#164 のレビュー。編集の画面の要約を測る）。値は架空 */
export const FAKE_REAL = {
  ...FAKE_US30,
  id: 'inst-real',
  name: '架空ミニ指数先物 26/12',
  multiplier: 1000,
};
export const TX_REAL = exampleTrade(
  'x-real',
  1700000000031,
  {
    instrumentId: FAKE_REAL.id,
    lc: 61180,
    entries: [{ price: 61234.5, quantity: 1 }],
    exit: {
      time: T_1110,
      price: 61139.5,
      orderType: 'unknown',
      reason: 'lc',
      gapSlip: 'unanswered',
    },
    statementPnlYen: -95000,
  },
  { snapshot: { ...SNAP, instrument: { ...SNAP.instrument, multiplier: 1000 } } },
);
export const TX_FX = exampleTrade(
  'x-fx',
  1700000000021,
  {
    instrumentId: 'inst-usd',
    entries: [{ price: 100, quantity: 100 }],
    exit: { ...rulerExit(30, 99.5, 'lc'), fxRate: 150 },
    statementPnlYen: undefined,
  },
  {
    snapshot: {
      ...SNAP,
      instrument: { ...SNAP.instrument, priceCurrency: 'USD' },
      accountCurrency: 'JPY',
    },
  },
);
/** 心理のタグの付いた取引（#156。外貨建ての取引の写しに 3 つ。一覧の順） */
export const TX_EMO = {
  ...TX_FX,
  id: 'x-emo',
  emotionTags: ['wantPosition', 'overconfident', 'recoup'],
};
/** #123: Good / More の付いた取引（話題と自分で書いた行。架空の文） */
export const TX_REFL = {
  ...TX_FX,
  id: 'x-refl',
  emotionTags: ['fomo'],
  reflection: {
    good: { topics: ['cutEarly', 'readRight'], notes: [] },
    more: {
      topics: ['enteredEarly', 'againstHigherTf', 'lcTooTight'],
      notes: [
        '入る前に TP と出口を決め、上位足の向きを確かめてから入る',
        '架空の長い一言: 刈られた直後に同じ根拠で入り直さず、次の足の確定まで待つことを決まりにする',
      ],
    },
  },
};
/**
 * #248: 「なぜ」のカード（C69）。x-d1 と同じ B（LC を広げた）で、心理も Good / More も無く、総評は空の行で始まる長い 2 行
 * （題「規律が崩れた要因」・案内の 1 行・総評の添えは先頭の 1 行を 2 行で切る。架空の文）
 */
export const TX_WHY = exampleTrade('x-why', 1700000000023, {
  ...D1_RECORD,
  exit: {
    ...D1_RECORD.exit,
    review:
      '\n架空の総評: 押し目の安値を割ったのに、戻ると思って LC を広げた。根拠が崩れたら切る、を入る前に決めておく。次の取引から逆指値を先に置いてから入る\n架空の 2 行目',
  },
});
/** #248（AC-7 の W1）: x-d1 と同じ B に心理と Good / More の両側（More → Good で並ぶ。架空の文） */
export const TX_WHY_W1 = exampleTrade(
  'x-why-w1',
  1700000000024,
  { ...D1_RECORD },
  {
    emotionTags: ['recoup'],
    reflection: {
      good: { topics: ['readRight'], notes: [] },
      more: {
        topics: ['enteredEarly', 'againstHigherTf'],
        notes: ['架空の一言: 根拠が崩れたら広げずに切る'],
      },
    },
  },
);
/** #248（AC-7 の W5）: 取り込んだ C（LC なしの負け）と総評（案内の 1 行は出さない。架空の値） */
export const TX_WHY_W5 = exampleTrade('x-why-w5', 1700000000025, {
  source: 'import',
  lc: undefined,
  lcBasis: undefined,
  lcDecidedBeforeEntry: false,
  exit: { ...D1_RECORD.exit, price: 98.75, review: '【取り込み】元の判定 C' },
  statementPnlYen: -12500,
});
/** #47 PR-2: USD の口座・USD 建ての取引（明細の損益 −51.50 USD・手数料 1.50 USD。詳細の測りで一時だけ足す。架空の値） */
export const TX_FXU = exampleTrade(
  'x-fxu',
  1700000000022,
  {
    instrumentId: 'inst-usd',
    accountId: 'acc-usd',
    entries: [{ price: 100, quantity: 100 }],
    exit: rulerExit(31, 99.5, 'lc'),
    statementPnlYen: -51.5,
    fees: [{ amountYen: 1.5 }],
  },
  {
    snapshot: {
      ...SNAP,
      instrument: { ...SNAP.instrument, priceCurrency: 'USD' },
      capitalYen: 10000,
      accountCurrency: 'USD',
    },
  },
);
/** H1: 決済の時刻の違う 7 件（新しい方から 2 件目が危ない勝ち = L3 の形） */
export const TX_H1 = Array.from({ length: 7 }, (_, i) => {
  const base = i === 1 ? TX_L3 : TX_L1;
  return exampleTrade(`x-h${i}`, 1700000000010 + i, {
    ...base.record,
    exit: { ...base.record.exit, time: T_1110 - i * DAY_MS },
  });
});

/**
 * #176 LV1: いちばん長い値の取引（ui-guidelines 10.3「いちばん長い実際の桁で確かめる」）。価格は 6 桁 + 小数、銘柄は限月つきの
 * 長い名前、口座は長い名前、金額は 7 桁、判定の名前は最長の「計画どおりの勝ち」、決済は去年の大みそか 23:59（日本時間。年つきの
 * 日付）、追加のチャートは 40 字の一言 + 15 分足。値はすべて架空
 */
export const FAKE_LONG = {
  ...FAKE_US30,
  id: 'inst-long',
  name: '架空指数ミニ先物 2027年3月限（夜間）',
  multiplier: 100,
};
export const LV_EXIT = Date.UTC(2025, 11, 31, 14, 59);
export const LV_SNAP = {
  ...SNAP,
  instrument: { ...SNAP.instrument, multiplier: 100 },
  capitalYen: 98765432,
};
export const LV_NOTE =
  '架空の一言のメモ（上位足の高値の下で戻りを待ってから入った。指標の前で様子見た）';
export const TX_LV = [
  exampleTrade(
    'x-lv1',
    1700000000051,
    {
      instrumentId: FAKE_LONG.id,
      accountId: 'acc-long',
      lc: 123000.25,
      tp: 124567.75,
      entries: [{ price: 123456.75, quantity: 10 }],
      exit: { ...rulerExit(0, 124567.75, 'tp'), time: LV_EXIT },
      statementPnlYen: 1111000,
    },
    { snapshot: LV_SNAP },
  ),
  exampleTrade(
    'x-lv2',
    1700000000052,
    {
      instrumentId: FAKE_LONG.id,
      accountId: 'acc-long',
      side: 'S',
      lc: undefined,
      lcDecidedBeforeEntry: false,
      entries: [{ price: 123456.75, quantity: 10 }],
      exit: { ...rulerExit(0, 124691.25), time: LV_EXIT - 60000 },
      statementPnlYen: -1234567,
      entryChartTimeframe: '4h',
      exitChartTimeframe: '15m',
      extraCharts: [{ slot: 'x1', timeframe: '15m', note: LV_NOTE }],
    },
    {
      snapshot: LV_SNAP,
      charts: Object.fromEntries(['entry', 'exit', 'x1'].map((slot) => [slot, CHART_META])),
    },
  ),
  exampleTrade(
    'x-lv3',
    1700000000053,
    {
      instrumentId: FAKE_LONG.id,
      lc: 123000.25,
      lcMove: { kind: 'widened', after: 122876.5 },
      entries: [{ price: 123456.75, quantity: 10 }],
      exit: { ...rulerExit(0, 122876.5), time: LV_EXIT - 120000 },
      statementPnlYen: -580250,
    },
    { snapshot: LV_SNAP },
  ),
];
/**
 * 省略してよい所（ui-guidelines 10.3 の表。tests/ui/truncation-rules.test.ts の ALLOWED のうち、名前・上の帯・詳細の総評の添え）。
 * LV1 はこれ以外の要素で実際に「…」が出たら外れにする（保険の 2 つ = 下の帯の状態の文・Google のボタンも外れ）
 */
export const CUT_ALLOWED = [
  '.traderow__name',
  '.traderow__account',
  '.homerow__name',
  '.homerow__account',
  '.seg__note',
  '.seg__text',
  '.appbar__title',
  '.appbar__backlabel',
  '.dwhy__preview',
];

/** 架空のチャートの画像（無圧縮の画素を deflate した小さな PNG。縞の色で枠を見分ける） */
export function makePng(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const k = (x >> 3) % 2 === 0 ? 1 : 0.6;
      raw[row + 1 + x * 3] = Math.round(rgb[0] * k);
      raw[row + 2 + x * 3] = Math.round(rgb[1] * k);
      raw[row + 3 + x * 3] = Math.round(rgb[2] * k);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // ビットの深さ
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
export const CHART_PNG = {
  entry: makePng(480, 300, [40, 160, 120]),
  exit: makePng(480, 300, [200, 120, 40]),
  // 追加のチャート（Issue #89）
  x1: makePng(480, 300, [70, 110, 200]),
  x2: makePng(480, 300, [150, 80, 180]),
  x3: makePng(480, 300, [60, 150, 170]),
  x4: makePng(480, 300, [180, 160, 60]),
  x5: makePng(480, 300, [120, 120, 120]),
};
/** API の trade_sort_key と同じ並び（決済の時刻の新しい順 → 作った時刻の新しい順 → ID） */
export const tradeSort = (a, b) =>
  b.record.exit.time - a.record.exit.time ||
  b.createdAt - a.createdAt ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** API の order=created と同じ並び（作った時刻の新しい順 → ID の降順。Issue #87） */
export const createdSort = (a, b) =>
  b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

// ── 偽の読み取りの応答の行（Issue #15 の例の表。値は架空。形は normalize_row と同じ 12 の鍵） ──
export const pad2 = (n) => String(n).padStart(2, '0');
export function jstTime(y, mo, d, h, mi) {
  const written = `${y}-${pad2(mo)}-${pad2(d)}T${pad2(h)}:${pad2(mi)}`;
  return {
    written,
    timeZone: 'JST',
    jst: written,
    epochMs: Date.UTC(y, mo - 1, d, h, mi) - 9 * 3600000,
  };
}
export const READ_E1 = {
  symbol: '架空指数A',
  side: 'L',
  entryPrice: 100,
  exitPrice: 99,
  quantity: 2,
  pnl: -2000,
  pnlCurrency: 'JPY',
  entryTime: jstTime(2026, 11, 10, 9, 5),
  exitTime: jstTime(2026, 11, 10, 10, 30),
  timeZoneNeedsCheck: false,
  fees: [100, 50],
  feesTotal: 150,
  exitOrderType: 'unknown',
};
/**
 * 明細の読み取りが終わって要約が出た印: 読めた最初の行は名前の上の完了の文（#166）、次の行・ほかは名前の右の札「読み取り」
 */
export const READ_DONE = '.rsum__status--done, .rsum__mark';
/**
 * 実際の桁の架空の明細の行（#164 のレビュー）: オーナーの例と同じ桁（6 万台・小数 1 桁、損益 6 桁、名前の長さ）。値は架空
 */
export const READ_REAL = {
  ...READ_E1,
  symbol: '架空ミニ指数先物 26/12',
  entryPrice: 61234.5,
  exitPrice: 61139.5,
  quantity: 1,
  pnl: -95000,
};
/** 3 行。行 1 は決済の時刻の時間帯が明細に無い（E9 + E10） */
export const READ_E10 = [
  {
    ...READ_E1,
    entryTime: null,
    exitTime: { written: '2026-11-10T10:30', timeZone: 'unknown', jst: null, epochMs: null },
    timeZoneNeedsCheck: true,
  },
  { ...READ_E1, symbol: '架空指数C', side: 'S', entryPrice: 200, exitPrice: 201.5, quantity: 1 },
  { ...READ_E1, symbol: '架空指数D', entryPrice: 50, exitPrice: 51, quantity: 3, pnl: 3000 },
];
export const SYNTHETIC_STATEMENT = 'tools/statement-eval/synthetic/s05.png';

/**
 * 文脈の /api/** を偽の記録の API に置き換える。opts.capitalYen（資金）、opts.failTrades（POST /api/trades の状態）、
 * opts.delayMs（POST /api/trades を待たせる）。返す api.posts で保存の要求を数える。
 * 設定（Issue #5）: api.settings は書き換えてよい（PUT /api/settings で変わる。資金が変わったときだけ履歴に足す）。
 * PUT /api/instruments/<id> は本文に無い欄を既定に戻し、名前が自分以外と同じなら 409。設定・銘柄の書き込みは api.writes に残す
 * POST /api/statement-reads は api.read（{ status, rows, holdMs }。後から書き換えてよい）で答え、要求の
 * Content-Type と本文のバイト列を api.reads に残す（このスクリプトの記憶の中だけ）。api.read.profile（#66。明細の特徴の
 * 鍵と提案の口座。省けば null）を応答に足す。api.readQueue に答えを並べると、届いた順に先頭から 1 つずつ使い、空なら api.read
 * （まとめて読むとき = 同時に届く明細の読み取りに別々に答える。#299）。PUT /api/statement-profiles/<鍵> は 204 で api.profiles に残す
 * 口座（Issue #47）: api.accounts（opts.accounts。書き換えてよい）。既定の口座 default（「口座 1」）が無ければ、口座を読む・使う
 * 入口で api.settings から作る（本物の移し替えと同じ）。取引の snapshot の資金・許容リスクは取引の口座から写し、PUT で口座を
 * 付け替えたときだけ付け替え先の今の値で写し直す。opts.failAccounts は PUT /api/accounts/<id> の状態
 * POST /api/chart-reads（Issue #27）は api.chartTimeframes の先頭から順に時間足を返す（無ければ null = 読めなかった）。
 * api.chartRead（{ status, kind, holdMs }。後から書き換えてよい）で状態・種類・待ちを変える。要求の数を api.chartReads に残す。
 * 返す時間足は要求が届いた時点で取り出す（待たせた後に取り出すと、画面を離れた後に目覚めた前の状態の要求が、次の状態の
 * 時間足を横取りする。#149）
 * 口座の通貨（Issue #47 PR-2）: 口座はいつも currency を返す（無い = JPY）。POST / PUT の currency は任意（PUT の省略は今のまま）。
 * 取引のある口座の通貨を変える PUT は 409 currencyLocked。取引の snapshot に口座の通貨（accountCurrency）を写す
 */
/** 心理のタグの一覧の順（core/emotion-tags.ts の EMOTION_TAG_IDS と同じ。偽の API が並べ直すのに使う。#156） */
export const EMOTION_ORDER = JSON.parse(
  readFileSync(new URL('../../tests/fixtures/records/emotion-tags.json', import.meta.url), 'utf8'),
).ids;
/** Good / More の話題の一覧の順（core/reflection.ts の REFLECTION_TOPICS と同じ。偽の API が並べ直すのに使う。#123） */
export const REFLECTION_ORDER = JSON.parse(
  readFileSync(
    new URL('../../tests/fixtures/records/reflection-topics.json', import.meta.url),
    'utf8',
  ),
);

/**
 * 記録の保存の後: 心理のシート「記録しました」（#156）が開くのを待って ［あとで］ で閉じ、保存の後の画面の知らせを待つ
 * （シートは modal なので、閉じないと後ろの ［次の取引を記録］ などを押せない）
 */
export async function waitSaved(p, text) {
  const sheet = p.locator('#record-emotion-sheet[open]');
  await sheet.waitFor({ timeout: 10000 });
  await sheet.locator('.emotions__actions button').click();
  await p.locator('#record-emotion-sheet[open]').waitFor({ state: 'detached', timeout: 10000 });
  await p.getByRole('status').filter({ hasText: text }).waitFor({ timeout: 10000 });
  // ［あとで］ で閉じた後のアプリの history.go を待つ（続けて goto・goBack を重ねない）
  await settleLayers(p);
}

/**
 * 気づき（#86）の合成の 3 件（架空の文。振り返りの S1 の取引 rv-1・rv-3 と、消えた取引の ID を結ぶ。1 件は長い文と長い語で
 * 幅 360px の折り返しを見る）
 */
export const FAKE_NOTES = [
  {
    id: 'note-1',
    schemaVersion: 1,
    date: '2026-11-20',
    text: '指標の前に入ると LC が滑る。\n発表の 30 分前からは新しく建てない。',
    tradeIds: ['rv-1', 'rv-3', 'rv-gone'],
    createdAt: 1800000000000,
    updatedAt: 1800000000000,
  },
  {
    id: 'note-2',
    schemaVersion: 1,
    date: '2026-11-18',
    text: `${'押し目買いは上位足の流れの向きだけ。'.repeat(12)}\nhttps://example.com/very/long/path/that/should/wrap/inside/the/card/without/horizontal/scroll`,
    tradeIds: [],
    createdAt: 1799990000000,
    updatedAt: 1799990000000,
  },
  {
    id: 'note-3',
    schemaVersion: 1,
    date: '2025-12-01',
    text: '連敗の後はサイズを半分にする。',
    tradeIds: ['rv-2'],
    createdAt: 1790000000000,
    updatedAt: 1790000000000,
  },
];

export async function installFakeApi(context, opts = {}) {
  const api = {
    /** 気づき（#86。形は routes.py の notes の入口） */
    notes: [...(opts.notes ?? FAKE_NOTES)],
    /** 心理のタグの選択肢に出さないタグ（#163） */
    emotionHidden: [],
    /** 当時のチャートの指標の設定（#446。null = 未保存） */
    chartSettings: null,
    instruments: [FAKE_US30],
    trades: opts.trades
      ? [...opts.trades]
      : [fakeTrade('t-last', FAKE_US30.id, 2, 1700000100000), ...EXAMPLE_TRADES],
    /** 取引の PUT・DELETE・チャートの GET（Issue #9） */
    puts: [],
    /** 取引の一覧の GET のクエリ（Issue #87。件数・カーソル・並び） */
    tradeGets: [],
    /** 取引の一覧のページの応答を待たせる（ミリ秒。Issue #87 の読み込み中の確かめ） */
    tradesPageDelayMs: 0,
    /**
     * 保存の後のシートの候補の読み（#230。order=created・limit=100 の 1 ページだけ）の状態と、応答を止める Promise
     * （放すまで答えない。開いた後に届いても候補が入れ替わらないことを見る）
     */
    historyStatus: 200,
    historyGate: null,
    /** 決済の時刻の範囲の読み（Issue #88）の状態（200 以外 = 振り返りだけ失敗させる） */
    rangeStatus: 200,
    /** 決済の時刻の範囲の応答を待たせる（ミリ秒。読み込み中の状態を撮る） */
    rangeHoldMs: 0,
    deletes: [],
    chartGets: [],
    /** 取引の PUT のチャートの変更（Issue #89） */
    chartPuts: [],
    posts: [],
    chartPosts: [],
    read: { status: 200, rows: [READ_E1], holdMs: 0 },
    /** 明細の読み取りの答えを届いた順に（空なら read。#299） */
    readQueue: [],
    reads: [],
    profiles: [],
    chartTimeframes: [],
    chartRead: { status: 200, kind: 'chart', holdMs: 0 },
    chartReads: 0,
    /**
     * 約定の履歴の読み取り（#364。POST /api/fill-reads）の届いた数。#392 から取り込みの画面は CSV を画面の中で読み、この入口を
     * 呼ばない（0 のままであることを確かめる。届いたら 0 行の fills を返す）
     */
    fillReadCount: 0,
    /** 取引の作成の n 回目（1 から）を失敗させる状態（#364 の一部の保存の失敗。null = 普通に保存） */
    tradePostFail: null,
    tradePostCount: 0,
    settings: {
      capitalYen: opts.capitalYen ?? null,
      riskTolerancePct: 1,
      performanceUnit: 'R',
      capitalHistory: [],
    },
    writes: [],
    accounts: [...(opts.accounts ?? [])],
    /** 両建てのまとまり（#267。形は routes.py の position-groups の入口。メンバーの逆参照を同じ要求で付け外しする） */
    groups: [...(opts.groups ?? [])],
    /** GET /api/ai-usage の応答（Issue #62。{ status, body, holdMs }。後から書き換えてよい） */
    aiUsage: { status: 200, body: FAKE_AI_USAGE },
    /** AI に聞く（#303）: 同意の状態・応答の台本（{ status, body } か { events, holdMs }。空なら CHAT_ANSWER）・届いた本文 */
    chatConsented: opts.chatConsented ?? false,
    chats: [...(opts.chats ?? [])],
    chatBodies: [],
    consentPuts: 0,
    /** 足のデータ（#386。取引の ID → GET /api/trades/<id>/bars の本文）と、読んだ・書こうとした取引の ID */
    bars: { ...(opts.bars ?? {}) },
    barsGets: [],
    barsWrites: [],
    /**
     * 時間足ごとの足（#441・C131。取引の ID → { docs, none, make }）。docs = 保存してある / none = 理由 / make(tf) = PUT …/bars-frames の
     * 結果 { wait, doc } か { wait, reason }。無い取引は、初めの 1 枚だけがあって、ほかの時間足のデータが無い形
     */
    frames: { ...(opts.frames ?? {}) },
    framePuts: [],
    /** オプションの気配（#445。取引の ID → () => { status, body }）と届いた要求。取引の印 optionPrices は手順の側で付ける */
    optionPrices: { ...(opts.optionPrices ?? {}) },
    priceGets: [],
    /** 足の依頼（#404・C121）: 届いた要求（{ method, id }） */
    barsRequests: [],
    /** その場で作る（#431・C128。取引の ID → { wait, bars, doc } か { wait, reason }。無ければ出どころの設定なし = アプリでは作れない） */
    chartMake: {},
    /** 取得元のある環境か（#439・C130）: 作った応答の chartSources・1 件の chartAuto・?auto=true。chartMakeFor = ID ごとの既定の結果 */
    chartSources: false,
    chartMakeFor: null,
    /** チャートを作る要求と 1 件の取引の読み直しが届かない（通信が切れた） */
    chartDown: false,
    /** 本人が取り消した振り返り待ち（自動で作らない） */
    autoOff: new Set(),
  };
  let seq = 0;
  let clock = 1800000000000;
  const settings = () => api.settings;
  /** 名前の同一視（API の name_key と同じ） */
  const nameKey = (n) => n.normalize('NFKC').toUpperCase().toLowerCase().trim();
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  /** 既定の口座が無ければ設定から作る（移し替え） */
  const ensureDefault = () => {
    if (api.accounts.some((a) => a.id === 'default')) return;
    const s = api.settings;
    api.accounts.push({
      id: 'default',
      name: '口座 1',
      capitalYen: s.capitalYen,
      riskTolerancePct: s.riskTolerancePct,
      capitalHistory: [...s.capitalHistory],
      createdAt: clock,
      updatedAt: clock,
    });
  };
  const sortedAccounts = () =>
    [...api.accounts].sort(
      (a, b) => cmp(nameKey(a.name), nameKey(b.name)) || cmp(a.name, b.name) || cmp(a.id, b.id),
    );
  const okCap = (cap) => cap === null || (typeof cap === 'number' && cap > 0);
  const okRisk = (risk) => typeof risk === 'number' && risk >= 0.5 && risk <= 3;
  const okCurrency = (c) => typeof c === 'string' && /^[A-Z]{3}$/.test(c);
  const currencyOf = (a) => a.currency || 'JPY';
  const withCurrency = (a) => ({ ...a, currency: currencyOf(a) });
  const json = (route, status, body) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await context.route('**/api/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const key = `${req.method()} ${path}`;
    // AI に聞く（#303。本物の chat.py の形。実際の AI は呼ばない）
    if (key === 'GET /api/chat/consent') {
      return json(route, 200, { version: 3, consented: api.chatConsented });
    }
    if (key === 'PUT /api/chat/consent') {
      api.consentPuts += 1;
      api.chatConsented = true;
      return json(route, 200, { version: 3, consented: true });
    }
    if (key === 'POST /api/chat') {
      api.chatBodies.push(JSON.parse(req.postData() ?? '{}'));
      if (!api.chatConsented) return json(route, 403, { error: 'consent_required' });
      const s = api.chats.length > 0 ? api.chats.shift() : { events: CHAT_ANSWER };
      if (s.holdMs) {
        await new Promise((ok) => {
          const t = setTimeout(ok, s.holdMs);
          t.unref?.();
        });
      }
      try {
        if (s.status) return await json(route, s.status, s.body ?? { error: 'x' });
        return await route.fulfill({
          status: 200,
          contentType: 'text/event-stream; charset=utf-8',
          body: s.events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''),
        });
      } catch {
        return undefined; // 待たせている間に止めた・画面を離れた
      }
    }
    if (key === 'POST /api/statement-reads') {
      api.reads.push({
        contentType: req.headers()['content-type'] ?? '',
        body: req.postDataBuffer() ?? Buffer.alloc(0),
      });
      const r = api.readQueue.length > 0 ? api.readQueue.shift() : api.read;
      if (r.holdMs) {
        await new Promise((ok) => {
          const t = setTimeout(ok, r.holdMs);
          t.unref?.();
        });
      }
      try {
        return await json(
          route,
          r.status,
          r.status === 200
            ? { kind: 'statement', rows: r.rows, profile: r.profile ?? null }
            : { error: 'read_unavailable', detail: 'SECRET-本文' },
        );
      } catch {
        return undefined; // 待たせている間に画面を離れた
      }
    }
    // 心理のタグ（Issue #156。形は routes.py の put_trade_emotions: 取引の集合のタグを置き換え、空なら鍵ごと消す）
    if (key === 'PUT /api/trade-emotions') {
      const b = JSON.parse(req.postData() ?? '{}');
      const ids = Array.isArray(b.tradeIds) ? b.tradeIds : [];
      const idx = ids.map((id) => api.trades.findIndex((t) => t.id === id));
      if (ids.length === 0 || idx.some((i) => i < 0))
        return json(route, 404, { error: 'not_found' });
      const tags = EMOTION_ORDER.filter((t) => (b.tags ?? []).includes(t));
      for (const i of idx) {
        const { emotionTags: _old, ...rest } = api.trades[i];
        api.trades[i] = tags.length > 0 ? { ...rest, emotionTags: tags } : rest;
      }
      return json(route, 200, { tags });
    }
    // Good / More（Issue #123。形は routes.py の put_trade_reflections: 取引の集合の Good / More を置き換え、両側とも空なら鍵ごと消す）
    if (key === 'PUT /api/trade-reflections') {
      const b = JSON.parse(req.postData() ?? '{}');
      const ids = Array.isArray(b.tradeIds) ? b.tradeIds : [];
      const idx = ids.map((id) => api.trades.findIndex((t) => t.id === id));
      if (ids.length === 0 || idx.some((i) => i < 0))
        return json(route, 404, { error: 'not_found' });
      const part = (side) => ({
        topics: REFLECTION_ORDER[side].filter((t) => (b[side]?.topics ?? []).includes(t)),
        notes: (b[side]?.notes ?? []).map((n) => String(n).trim()),
      });
      const saved = { good: part('good'), more: part('more') };
      const empty = ['good', 'more'].every(
        (s) => saved[s].topics.length === 0 && saved[s].notes.length === 0,
      );
      for (const i of idx) {
        const { reflection: _old, ...rest } = api.trades[i];
        api.trades[i] = empty ? rest : { ...rest, reflection: saved };
      }
      return json(route, 200, saved);
    }
    const profileM = /^\/api\/statement-profiles\/([0-9a-f]{32})$/.exec(path);
    if (req.method() === 'PUT' && profileM) {
      api.profiles.push({ key: profileM[1], body: JSON.parse(req.postData() ?? '{}') });
      return route.fulfill({ status: 204 });
    }
    if (key === 'POST /api/chart-reads') {
      api.chartReads++;
      const r = api.chartRead;
      // 時間足は届いた時点で取り出す（#149。「チャートの読み取り中」の状態は 20 秒待たせたまま次の状態へ移るので、待った後に
      // 取り出すと、同じ窓で後に流れる状態（「2 段目（読み取りの後・判定）」など）の時間足を横取りして、その状態が開けない）
      const timeframe =
        r.status === 200 && r.kind === 'chart' ? (api.chartTimeframes.shift() ?? null) : null;
      if (r.holdMs) {
        await new Promise((ok) => {
          const t = setTimeout(ok, r.holdMs);
          t.unref?.();
        });
      }
      try {
        if (r.status !== 200) return await json(route, r.status, { error: 'read_unavailable' });
        return await json(route, 200, { kind: r.kind, timeframe });
      } catch {
        return undefined; // 待たせている間に画面を離れた
      }
    }
    if (key === 'POST /api/fill-reads') {
      api.fillReadCount++;
      return json(route, 200, { kind: 'fills', truncated: false, rows: [] });
    }
    // 取引の作成の multipart（#12）: 部分 record（JSON の文字）+ entryChart / exitChart（画像）
    const ctype = req.headers()['content-type'] ?? '';
    let body;
    let chartParts = null;
    let chartRemoves = [];
    if (ctype.startsWith('multipart/form-data')) {
      const fd = await new Response(req.postDataBuffer(), {
        headers: { 'Content-Type': ctype },
      }).formData();
      body = JSON.parse(String(fd.get('record')));
      chartParts = {};
      chartRemoves = fd.getAll('removeChart').map(String);
      for (const slot of ['entry', 'exit', 'x1', 'x2', 'x3', 'x4', 'x5']) {
        const f = fd.get(`${slot}Chart`);
        if (f && typeof f !== 'string') {
          chartParts[slot] = { type: f.type, bytes: Buffer.from(await f.arrayBuffer()) };
        }
      }
      api.chartPosts.push({ parts: [...fd.keys()], charts: chartParts });
    } else {
      body = req.postData() ? JSON.parse(req.postData()) : undefined;
    }
    // 両建てのまとまり（#267。本物の入口の要点: 無い取引 404・別のまとまり 409・メンバーの逆参照を付け外し）
    if (key === 'GET /api/position-groups') {
      return json(route, 200, {
        items: [...api.groups].sort((a, b) => b.createdAt - a.createdAt),
        truncated: false,
      });
    }
    const groupM = /^\/api\/position-groups(?:\/([^/]+))?$/.exec(path);
    if (groupM && ['POST', 'PUT', 'DELETE'].includes(req.method())) {
      const gid = groupM[1] === undefined ? undefined : decodeURIComponent(groupM[1]);
      const gi = gid === undefined ? -1 : api.groups.findIndex((g) => g.id === gid);
      if (req.method() !== 'POST' && gi < 0) return json(route, 404, { error: 'not_found' });
      const before = gi < 0 ? [] : api.groups[gi].members.map((m) => m.tradeId);
      const relink = (after, to) => {
        api.trades = api.trades.map((t) => {
          if (before.includes(t.id) && !after.includes(t.id) && t.positionGroupId === to) {
            const { positionGroupId: _g, ...rest } = t;
            return rest;
          }
          return after.includes(t.id) ? { ...t, positionGroupId: to } : t;
        });
      };
      if (req.method() === 'DELETE') {
        relink([], gid);
        api.groups.splice(gi, 1);
        return route.fulfill({ status: 204, body: '' });
      }
      const members = Array.isArray(body?.members) ? body.members : [];
      const ts = members.map((m) => api.trades.find((t) => t.id === m.tradeId));
      if (members.length < 2 || ts.some((t) => !t)) return json(route, 404, { error: 'not_found' });
      if (ts.some((t) => t.positionGroupId !== undefined && t.positionGroupId !== gid)) {
        return json(route, 409, { error: 'conflict', reason: 'inOtherGroup' });
      }
      clock += 1;
      const id = gid ?? `x-g${++seq}`;
      const doc = {
        id,
        schemaVersion: 1,
        members: ts.map((t, i) => ({
          tradeId: t.id,
          role: members[i].role,
          entryTime: t.record.entries[0].time ?? null,
          exitTime: t.record.exit.time,
        })),
        ...(body.exit ? { exit: body.exit } : {}),
        createdAt: gi < 0 ? clock : api.groups[gi].createdAt,
        updatedAt: clock,
      };
      relink(
        ts.map((t) => t.id),
        id,
      );
      if (gi < 0) api.groups.push(doc);
      else api.groups[gi] = doc;
      return json(route, gi < 0 ? 201 : 200, doc);
    }
    if (key === 'GET /api/trades') {
      // ページ分け（Issue #87。本物の trade_pages.py と同じ並びと切り出し。カーソルは並びの鍵の JSON）
      const q = new URL(req.url()).searchParams;
      api.tradeGets.push(q.toString());
      // 振り返り待ちの列（#370・C106。本物の pending_queue.py と同じ形と並び: 決済の古い順 → エントリーの早い順（無ければ最後）
      // → ID。500 件まで）。api.pendingStatus で失敗させる
      if (q.has('pending')) {
        if (q.get('pending') !== 'true' || [...q.keys()].length !== 1)
          return json(route, 400, { error: 'invalid' });
        if ((api.pendingStatus ?? 200) !== 200)
          return json(route, api.pendingStatus, { error: 'unavailable' });
        const items = api.trades
          .filter((t) => t.record.pendingReview === true)
          .map((t) => {
            const times = t.record.entries.map((e) => e.time).filter((x) => typeof x === 'number');
            return {
              id: t.id,
              exitTime: t.record.exit.time,
              entryTime: times.length > 0 ? Math.min(...times) : null,
              entries: t.record.entries.length,
            };
          })
          .sort(
            (a, b) =>
              a.exitTime - b.exitTime ||
              (a.entryTime ?? Number.POSITIVE_INFINITY) -
                (b.entryTime ?? Number.POSITIVE_INFINITY) ||
              // 下の範囲の一覧の `cmp`（並びの関数）と名前がぶつかって初期化の前に読むので、ID の比べは外の `cmp` を使わない（#393）
              (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
          );
        return json(route, 200, { items: items.slice(0, 500), truncated: items.length > 500 });
      }
      // 決済の時刻の範囲（Issue #88。本物の trade_range.py と同じ境目: 開始を含み終了を含まない。367 日まで）
      if (q.has('exitFrom') || q.has('exitTo')) {
        const from = Number(q.get('exitFrom'));
        const to = Number(q.get('exitTo'));
        if (!(from >= 0 && to > from && to - from <= 367 * 86400000) || q.has('limit')) {
          return json(route, 400, { error: 'invalid' });
        }
        if (api.rangeHoldMs) {
          await new Promise((ok) => {
            const t = setTimeout(ok, api.rangeHoldMs);
            t.unref?.();
          });
        }
        if (api.rangeStatus !== 200) {
          try {
            return await json(route, api.rangeStatus, { error: 'unavailable' });
          } catch {
            return undefined; // 待たせている間に画面を離れた
          }
        }
        const items = api.trades
          .filter((t) => t.record.exit.time >= from && t.record.exit.time < to)
          .sort(tradeSort);
        // 両建て（#266・#268）: 時刻の写しの幅が範囲と重なるまとまりと、範囲の外のメンバー（本物の routes.py と同じ）
        const groups = groupsOf(api.trades).filter((g) => {
          const lo = Math.min(...g.members.map((m) => m.entryTime));
          const hi = Math.max(...g.members.map((m) => m.exitTime));
          return lo < to && hi >= from;
        });
        const inRange = new Set(items.map((t) => t.id));
        const outside = new Set(
          groups.flatMap((g) => g.members.map((m) => m.tradeId)).filter((id) => !inRange.has(id)),
        );
        try {
          return await json(route, 200, {
            items: items.slice(0, 2000),
            truncated: items.length > 2000,
            positionGroups: groups,
            groupMembers: api.trades.filter((t) => outside.has(t.id)).sort(tradeSort),
          });
        } catch {
          return undefined; // 待たせている間に画面を離れた
        }
      }
      if (!q.has('limit')) return json(route, 200, { items: [...api.trades].sort(tradeSort) });
      const limit = Number(q.get('limit'));
      const order = q.get('order') ?? 'exit';
      if (!(limit >= 1 && limit <= 100) || (order !== 'exit' && order !== 'created')) {
        return json(route, 400, { error: 'invalid' });
      }
      if (order === 'created' && limit === 100) {
        if (api.historyGate) await api.historyGate;
        if (api.historyStatus !== 200) {
          try {
            return await json(route, api.historyStatus, { error: 'unavailable' });
          } catch {
            return undefined; // 待たせている間に画面を離れた
          }
        }
      }
      const cmp = order === 'exit' ? tradeSort : createdSort;
      const sorted = [...api.trades].sort(cmp);
      let start = 0;
      if (q.has('cursor')) {
        const k = JSON.parse(Buffer.from(q.get('cursor'), 'base64url').toString('utf8'));
        const at = { id: k.id, createdAt: k.c, record: { exit: { time: k.t } } };
        start = sorted.findIndex((t) => cmp(t, at) > 0);
        if (start < 0) start = sorted.length;
      }
      if (api.tradesPageDelayMs) await new Promise((ok) => setTimeout(ok, api.tradesPageDelayMs));
      const items = sorted.slice(start, start + limit);
      const last = items.at(-1);
      const next =
        start + limit < sorted.length && last
          ? Buffer.from(
              JSON.stringify({ t: last.record.exit.time, c: last.createdAt, id: last.id }),
            ).toString('base64url')
          : null;
      return json(route, 200, { items, next });
    }
    // 取引 1 件・チャート（Issue #9。形は routes.py の get_trade / update_trade / delete_trade / get_chart）
    // 足の依頼（#404・C120・C121。形は routes.py の put / delete_bars_request。本物の順: 無い取引 404 → 要約あり 409 hasBars →
    // 時刻のあるエントリーが無い 400 → 印を置いて 200 + 取引。DELETE は印を外して 200 + 取引）
    const barsReqM = /^\/api\/trades\/([^/]+)\/bars-request$/.exec(path);
    if (barsReqM && (req.method() === 'PUT' || req.method() === 'DELETE')) {
      const id = decodeURIComponent(barsReqM[1]);
      const auto = new URL(req.url()).searchParams.get('auto') === 'true';
      api.barsRequests.push({ method: req.method(), id, ...(auto ? { auto } : {}) });
      if (api.chartDown) return route.abort('internetdisconnected');
      const i = api.trades.findIndex((x) => x.id === id);
      if (i < 0) return json(route, 404, { error: 'not_found' });
      const { barsRequest: had, ...rest } = api.trades[i];
      if (req.method() === 'DELETE') {
        if (had !== undefined) {
          clock += 1;
          api.trades[i] = { ...rest, updatedAt: Math.max(clock, rest.updatedAt + 1) };
          if (rest.record.pendingReview === true) api.autoOff.add(id);
        }
        return json(route, 200, api.trades[i]);
      }
      if (rest.bars !== undefined)
        return json(route, 409, { error: 'conflict', reason: 'hasBars' });
      if (!(rest.record.entries ?? []).some((e) => typeof e.time === 'number'))
        return json(route, 400, {
          error: 'invalid',
          issues: [{ field: 'barsRequest', kind: 'noEntryTime' }],
        });
      const settled = had !== undefined && had.tried?.reason !== 'busy';
      if (auto && (!api.chartSources || api.autoOff.has(id) || settled))
        return json(route, 200, api.trades[i]);
      api.autoOff.delete(id);
      clock += 1;
      const made = api.chartMake[id] ?? api.chartMakeFor?.(id);
      if (made?.wait) await made.wait;
      if (made?.bars) {
        api.bars[id] = made.doc;
        api.trades[i] = {
          ...rest,
          bars: made.bars,
          updatedAt: Math.max(clock, rest.updatedAt + 1),
        };
        return json(route, 200, api.trades[i]);
      }
      api.trades[i] = {
        ...rest,
        barsRequest: {
          requestedAt: clock,
          ...(made?.reason ? { tried: { reason: made.reason, at: clock } } : {}),
        },
        updatedAt: Math.max(clock, rest.updatedAt + 1),
      };
      return json(route, 200, api.trades[i]);
    }
    // 足のデータ（#365・#386。形は routes.py の get_bars）: 読むだけ。書く方法は 405（画面が足の入口へ書かないことの確かめ）
    const barsM = /^\/api\/trades\/([^/]+)\/bars$/.exec(path);
    if (barsM) {
      const id = decodeURIComponent(barsM[1]);
      if (req.method() !== 'GET') {
        api.barsWrites.push(id);
        return json(route, 405, { error: 'method_not_allowed' });
      }
      api.barsGets.push(id);
      const doc = api.bars[id];
      if (!doc || !api.trades.some((x) => x.id === id))
        return json(route, 404, { error: 'not_found' });
      const tf = new URL(req.url()).searchParams.get('timeframe');
      return json(route, 200, tf === null ? doc : frameBody(api, id, tf));
    }
    const priceM = /^\/api\/trades\/([^/]+)\/option-prices$/.exec(path);
    if (priceM && req.method() === 'GET') {
      const id = decodeURIComponent(priceM[1]);
      api.priceGets.push(id);
      const r = await api.optionPrices[id]?.();
      return json(route, r?.status ?? 404, r?.body ?? { error: 'not_found' });
    }
    const frameM = /^\/api\/trades\/([^/]+)\/bars-frames$/.exec(path);
    if (frameM && req.method() === 'PUT') {
      const id = decodeURIComponent(frameM[1]);
      const tf = new URL(req.url()).searchParams.get('timeframe');
      api.framePuts.push({ id, tf });
      const f = api.frames[id];
      if (!f || !api.bars[id]) return json(route, 404, { error: 'not_found' });
      const made = (await f.make?.(tf)) ?? { reason: 'unavailable' };
      if (made.doc) f.docs = { ...f.docs, [tf]: made.doc };
      else if (['forming', 'unavailable', 'busy', 'budget'].includes(made.reason)) {
        return json(route, 200, { ...frameBody(api, id, tf), tried: made.reason });
      } else f.none = { ...f.none, [tf]: made.reason };
      return json(route, 200, frameBody(api, id, tf));
    }
    const chartM = /^\/api\/trades\/([^/]+)\/charts\/([^/]+)$/.exec(path);
    if (chartM && req.method() === 'GET') {
      const id = decodeURIComponent(chartM[1]);
      api.chartGets.push(`${id}-${chartM[2]}`);
      const t = api.trades.find((x) => x.id === id);
      const png = CHART_PNG[chartM[2]];
      if (!t?.charts?.[chartM[2]] || !png) return json(route, 404, { error: 'not_found' });
      return route.fulfill({ status: 200, contentType: 'image/png', body: png });
    }
    const tradeM = /^\/api\/trades\/([^/]+)$/.exec(path);
    if (tradeM) {
      const id = decodeURIComponent(tradeM[1]);
      const idx = api.trades.findIndex((x) => x.id === id);
      if (idx < 0) return json(route, 404, { error: 'not_found' });
      const prev = api.trades[idx];
      if (req.method() === 'GET') {
        if (api.chartDown) return route.abort('internetdisconnected');
        const canAuto =
          api.chartSources &&
          prev.record.pendingReview === true &&
          !api.autoOff.has(id) &&
          prev.bars === undefined &&
          prev.barsRequest === undefined &&
          prev.record.entries.some((e) => typeof e.time === 'number');
        return json(route, 200, canAuto ? { ...prev, chartAuto: true } : prev);
      }
      if (req.method() === 'DELETE') {
        api.deletes.push(id);
        api.trades.splice(idx, 1);
        return route.fulfill({ status: 204, body: '' });
      }
      if (req.method() === 'PUT') {
        // ?snapshot=current（#31）: 銘柄・口座が同じでも今の値で写し直す（routes.py の update_trade と同じ）
        const query = new URL(req.url()).search;
        const resnap = query === '?snapshot=current';
        api.puts.push({ id, body, query });
        // ?expect=pending（#370）: 保存済みが振り返り待ちでなければ何も書かずに 409 notPending
        if (query === '?expect=pending' && prev.record.pendingReview !== true)
          return json(route, 409, { error: 'conflict', reason: 'notPending' });
        // 日付だけの印を外す本文の dateOnly: false は保存しない（本物と同じ。#393）
        if (body.exit?.dateOnly === false) {
          const { dateOnly: _cleared, ...exitRest } = body.exit;
          body = { ...body, exit: exitRest };
        }
        // 埋める本文の pendingReview: false は保存しない（本物と同じ）
        if (body.pendingReview === false) {
          const { pendingReview: _filled, ...rest } = body;
          body = rest;
        }
        const inst = api.instruments.find((i) => i.id === body.instrumentId);
        if (!inst) return json(route, 400, { error: 'invalid' });
        // チャートの変更（Issue #89。multipart の PUT: 差し替え・足す画像 + 外す枠）。直した後の枠で時間足を見る
        const nextCharts = {};
        for (const slot of ['entry', 'exit', 'x1', 'x2', 'x3', 'x4', 'x5']) {
          if (chartParts?.[slot])
            nextCharts[slot] = { contentType: chartParts[slot].type, size: 1 };
          else if (prev.charts?.[slot] && !chartRemoves.includes(slot))
            nextCharts[slot] = prev.charts[slot];
        }
        api.chartPuts.push({ id, parts: Object.keys(chartParts ?? {}), removes: chartRemoves });
        for (const slot of ['entry', 'exit']) {
          if (body[`${slot}ChartTimeframe`] !== undefined && !nextCharts[slot]) {
            return json(route, 400, { error: 'invalid', issues: [{ kind: 'noChart' }] });
          }
        }
        // 口座を付け替えたときだけ、付け替え先の今の資金・許容リスクで写し直す（本文に口座が無ければ前の口座のまま）
        const prevAcc = prev.record.accountId || 'default';
        const target = body.accountId ?? prevAcc;
        let moved = null;
        if (resnap || target !== prevAcc) {
          ensureDefault();
          moved = api.accounts.find((a) => a.id === target);
          if (!moved) return json(route, 400, { error: 'invalid' });
        }
        clock += 1;
        const changed = resnap || inst.id !== prev.record.instrumentId;
        const snap = changed
          ? {
              ...prev.snapshot,
              instrument: {
                multiplier: inst.multiplier,
                quantityStep: inst.quantityStep,
                priceCurrency: inst.priceCurrency,
                underlyingKind: inst.underlyingKind,
                productForm: inst.productForm,
              },
            }
          : prev.snapshot;
        const { charts: _prevCharts, ...prevRest } = prev;
        const next = {
          ...prevRest,
          ...(Object.keys(nextCharts).length > 0 ? { charts: nextCharts } : {}),
          updatedAt: clock,
          snapshot: moved
            ? {
                ...snap,
                capitalYen: moved.capitalYen,
                riskTolerancePct: moved.riskTolerancePct,
                accountCurrency: currencyOf(moved),
              }
            : snap,
          record:
            body.accountId === undefined && prev.record.accountId !== undefined
              ? { ...body, accountId: prev.record.accountId }
              : body,
        };
        api.trades[idx] = next;
        return json(route, 200, next);
      }
    }
    if (key === 'GET /api/accounts') {
      ensureDefault();
      return json(route, 200, { items: sortedAccounts().map(withCurrency) });
    }
    if (key === 'POST /api/accounts') {
      api.writes.push({ key, body });
      ensureDefault();
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const cap = body.capitalYen ?? null;
      const risk = body.riskTolerancePct ?? 1;
      const currency = body.currency ?? 'JPY';
      if (name === '' || !okCap(cap) || !okRisk(risk) || !okCurrency(currency))
        return json(route, 400, { error: 'invalid' });
      if (api.accounts.some((a) => nameKey(a.name) === nameKey(name))) {
        return json(route, 409, { error: 'conflict', reason: 'duplicateName' });
      }
      clock += 1;
      const acc = {
        id: `acc-${++seq}`,
        name,
        currency,
        capitalYen: cap,
        riskTolerancePct: risk,
        capitalHistory: cap === null ? [] : [{ valueYen: cap, at: clock, currency }],
        createdAt: clock,
        updatedAt: clock,
      };
      api.accounts.push(acc);
      return json(route, 201, acc);
    }
    const accountM = /^\/api\/accounts\/([^/]+)$/.exec(path);
    if (accountM) {
      ensureDefault();
      const id = decodeURIComponent(accountM[1]);
      const idx = api.accounts.findIndex((a) => a.id === id);
      if (idx < 0) return json(route, 404, { error: 'not_found' });
      const prev = api.accounts[idx];
      if (req.method() === 'GET') return json(route, 200, withCurrency(prev));
      if (req.method() === 'PUT') {
        api.writes.push({ key, body });
        if (opts.failAccounts) return json(route, opts.failAccounts, { error: 'unavailable' });
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const prevCurrency = currencyOf(prev);
        const currency = body.currency ?? prevCurrency;
        if (
          name === '' ||
          !okCap(body.capitalYen) ||
          !okRisk(body.riskTolerancePct) ||
          !okCurrency(currency)
        ) {
          return json(route, 400, { error: 'invalid' });
        }
        if (
          currency !== prevCurrency &&
          api.trades.some((t) => (t.record.accountId || 'default') === id)
        ) {
          return json(route, 409, { error: 'conflict', reason: 'currencyLocked' });
        }
        if (api.accounts.some((a) => a.id !== id && nameKey(a.name) === nameKey(name))) {
          return json(route, 409, { error: 'conflict', reason: 'duplicateName' });
        }
        clock += 1;
        const next = {
          id,
          name,
          currency,
          capitalYen: body.capitalYen,
          riskTolerancePct: body.riskTolerancePct,
          capitalHistory:
            body.capitalYen === prev.capitalYen && currency === prevCurrency
              ? prev.capitalHistory
              : [...prev.capitalHistory, { valueYen: body.capitalYen, at: clock, currency }],
          createdAt: prev.createdAt,
          updatedAt: clock,
        };
        api.accounts[idx] = next;
        return json(route, 200, next);
      }
    }
    if (key === 'GET /api/instruments') return json(route, 200, { items: api.instruments });
    // 気づき（#86。形は routes.py の list_notes / create_note / update_note / delete_note）
    if (key === 'GET /api/notes') {
      const items = [...api.notes].sort(
        (a, b) => cmp(b.date, a.date) || b.createdAt - a.createdAt || cmp(a.id, b.id),
      );
      const ids = new Set(items.flatMap((n) => n.tradeIds));
      const trades = api.trades.filter((t) => ids.has(t.id));
      return json(route, 200, { items, trades, truncated: false });
    }
    const noteMatch = /^\/api\/notes(?:\/([^/]+))?$/.exec(path);
    if (noteMatch && req.method() !== 'GET') {
      api.writes.push({ key, body });
      const nid = noteMatch[1];
      const prev = nid ? api.notes.find((n) => n.id === nid) : null;
      if (nid && !prev) return json(route, 404, { error: 'not_found' });
      if (req.method() === 'DELETE') {
        api.notes = api.notes.filter((n) => n.id !== nid);
        return route.fulfill({ status: 204, body: '' });
      }
      const tradeIds = Array.isArray(body?.tradeIds) ? body.tradeIds : [];
      if (tradeIds.some((id) => !api.trades.some((t) => t.id === id)))
        return json(route, 404, { error: 'not_found' });
      clock += 1;
      const note = {
        id: prev ? prev.id : `note-${++seq}`,
        schemaVersion: 1,
        date: body.date,
        text: String(body.text ?? '').trim(),
        tradeIds,
        createdAt: prev ? prev.createdAt : clock,
        updatedAt: clock,
      };
      api.notes = [...api.notes.filter((n) => n.id !== note.id), note];
      return json(route, prev ? 200 : 201, note);
    }
    if (key === 'GET /api/settings') return json(route, 200, settings());
    // 当時のチャートの指標の設定（#446。形は routes.py の get / put_chart_settings。丸ごと置き換え）
    if (key === 'GET /api/settings/chart') {
      return json(route, 200, { settings: api.chartSettings });
    }
    if (key === 'PUT /api/settings/chart') {
      api.writes.push({ key, body });
      if (JSON.stringify(body?.base ?? null) !== JSON.stringify(api.chartSettings)) {
        return json(route, 409, { error: 'conflict', settings: api.chartSettings });
      }
      api.chartSettings = body?.settings ?? null;
      return json(route, 200, { settings: api.chartSettings });
    }
    // 心理のタグの選択肢の設定（#163。形は routes.py の get / put_emotion_settings。丸ごと置き換え）
    if (key === 'GET /api/settings/emotion-tags') {
      return json(route, 200, { hidden: api.emotionHidden });
    }
    if (key === 'PUT /api/settings/emotion-tags') {
      api.writes.push({ key, body });
      api.emotionHidden = Array.isArray(body?.hidden) ? body.hidden : [];
      return json(route, 200, { hidden: api.emotionHidden });
    }
    if (key === 'POST /api/instruments') {
      api.writes.push({ key, body });
      if (api.instruments.some((i) => nameKey(i.name) === nameKey(body.name))) {
        return json(route, 409, { error: 'conflict', reason: 'duplicateName' });
      }
      clock += 1;
      const inst = {
        id: `inst-${++seq}`,
        name: body.name.trim(),
        // 本文にある欄は本物と同じく受ける（無ければ既定。一覧に無い名前から足す銘柄の乗数・価格の通貨・商品の形。#390）
        ...(typeof body.underlying === 'string' ? { underlying: body.underlying } : {}),
        underlyingKind: body.underlyingKind ?? 'other',
        productForm: body.productForm ?? 'spotCfd',
        priceCurrency: body.priceCurrency ?? null,
        multiplier: body.multiplier ?? 1,
        quantityStep: body.quantityStep ?? 1,
        createdAt: clock,
        updatedAt: clock,
      };
      api.instruments.push(inst);
      return json(route, 201, inst);
    }
    if (key === 'PUT /api/settings') {
      api.writes.push({ key, body });
      if (opts.failSettings) return json(route, opts.failSettings, { error: 'unavailable' });
      const cap = body.capitalYen;
      const risk = body.riskTolerancePct;
      if (
        !(cap === null || (typeof cap === 'number' && cap > 0)) ||
        !(typeof risk === 'number' && risk >= 0.5 && risk <= 3) ||
        !['R', 'yen'].includes(body.performanceUnit)
      ) {
        return json(route, 400, { error: 'invalid' });
      }
      clock += 1;
      const cur = api.settings;
      api.settings = {
        capitalYen: cap,
        riskTolerancePct: risk,
        performanceUnit: body.performanceUnit,
        capitalHistory:
          cap === cur.capitalYen
            ? cur.capitalHistory
            : [...cur.capitalHistory, { valueYen: cap, at: clock }],
      };
      return json(route, 200, api.settings);
    }
    if (req.method() === 'PUT' && path.startsWith('/api/instruments/')) {
      api.writes.push({ key, body });
      const id = decodeURIComponent(path.slice('/api/instruments/'.length));
      const idx = api.instruments.findIndex((i) => i.id === id);
      if (idx < 0) return json(route, 404, { error: 'not_found' });
      if (api.instruments.some((i) => i.id !== id && nameKey(i.name) === nameKey(body.name))) {
        return json(route, 409, { error: 'conflict', reason: 'duplicateName' });
      }
      clock += 1;
      const prev = api.instruments[idx];
      const next = {
        id,
        name: body.name.trim(),
        ...(body.underlying === undefined ? {} : { underlying: body.underlying }),
        underlyingKind: body.underlyingKind ?? 'other',
        productForm: body.productForm ?? 'spotCfd',
        priceCurrency: body.priceCurrency ?? null,
        multiplier: body.multiplier ?? 1,
        quantityStep: body.quantityStep ?? 1,
        createdAt: prev.createdAt,
        updatedAt: clock,
      };
      api.instruments[idx] = next;
      return json(route, 200, next);
    }
    if (key === 'POST /api/trades') {
      api.posts.push(body);
      if (opts.delayMs) await new Promise((ok) => setTimeout(ok, opts.delayMs));
      if (opts.failTrades) return json(route, opts.failTrades, { error: 'unavailable' });
      api.tradePostCount++;
      const failAt = api.tradePostFail?.(api.tradePostCount) ?? null;
      if (failAt) return json(route, failAt, { error: 'unavailable' });
      const inst = api.instruments.find((i) => i.id === body.instrumentId);
      if (!inst) return json(route, 400, { error: 'invalid' });
      // 資金・許容リスクは取引の口座（無ければ既定の口座）から写す（#47）
      ensureDefault();
      const s = api.accounts.find((a) => a.id === (body.accountId || 'default'));
      if (!s) return json(route, 400, { error: 'invalid' });
      clock += 1;
      const stored = {
        id: `trade-${++seq}`,
        schemaVersion: 1,
        createdAt: clock,
        updatedAt: clock,
        snapshot: {
          instrument: {
            multiplier: inst.multiplier,
            quantityStep: inst.quantityStep,
            priceCurrency: inst.priceCurrency,
            underlyingKind: inst.underlyingKind,
            productForm: inst.productForm,
          },
          capitalYen: s.capitalYen,
          riskTolerancePct: s.riskTolerancePct,
          accountCurrency: currencyOf(s),
        },
        record: body,
        ...(chartParts && Object.keys(chartParts).length > 0
          ? {
              charts: Object.fromEntries(
                Object.entries(chartParts).map(([k, v]) => [
                  k,
                  { contentType: v.type, size: v.bytes.length },
                ]),
              ),
            }
          : {}),
      };
      api.trades.push(stored);
      return json(route, 201, api.chartSources ? { ...stored, chartSources: true } : stored);
    }
    if (key === 'GET /api/ai-usage') {
      const u = api.aiUsage;
      if (u.holdMs) {
        await new Promise((ok) => {
          const t = setTimeout(ok, u.holdMs);
          t.unref?.();
        });
      }
      try {
        return await json(route, u.status, u.body);
      } catch {
        return undefined; // 待たせている間に画面を離れた
      }
    }
    if (key === 'GET /api/export') {
      // データの書き出し（#167。本物の export.export_body と同じ形: 一覧の API と同じ形・並びの設定・口座・銘柄・取引）
      ensureDefault();
      api.exportGets = (api.exportGets ?? 0) + 1;
      return json(route, 200, {
        format: 'loss-note-export',
        version: 1,
        exportedAt: clock,
        settings: settings(),
        emotionTagSettings: { hidden: [...(api.emotionHidden ?? [])] },
        chartSettings: api.chartSettings ?? null,
        accounts: sortedAccounts().map(withCurrency),
        instruments: api.instruments,
        trades: [...api.trades].sort(
          (x, y) =>
            y.record.exit.time - x.record.exit.time ||
            y.createdAt - x.createdAt ||
            (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
        ),
      });
    }
    if (key === 'GET /api/health') return json(route, 200, { status: 'ok' });
    return json(route, 404, { error: 'not_found' });
  });
  return api;
}

/** 記録する画面を開き、入力の欄が出るまで待つ */
/** 開いたページで出たダイアログの種類（beforeunload を受けた数を DR1 が見る。#75） */
export const dialogsSeen = [];

/** 口座の例（Issue #47。名前・値はすべて架空） */
export const acct = (id, name, capitalYen, riskTolerancePct = 1, currency = 'JPY') => ({
  id,
  name,
  currency,
  capitalYen,
  riskTolerancePct,
  capitalHistory: capitalYen === null ? [] : [{ valueYen: capitalYen, at: 1799000000000 }],
  createdAt: 1799000000000,
  updatedAt: 1799000000000,
});
export const ACC_ONE = acct('default', '口座 1', 1000000);
export const ACC_B = acct('acc-b', '口座 B', 200000);
export const ACC_C = acct('acc-c', '口座 C', null);
export const ACC_D = acct('acc-d', '口座 D', 500000);
export const ACC_LONG = acct(
  'acc-long',
  '架空の長い名前の口座 B（長期の積み立てと短期の売買）',
  200000,
);
/** USD の口座（#47 PR-2。架空の値） */
export const ACC_USD = acct('acc-usd', '口座 D', 10000, 1, 'USD');
export const ACCOUNTS_2 = [ACC_ONE, ACC_B];
export const ACCOUNTS_3_LONG = [ACC_ONE, ACC_LONG, ACC_C];
export const ACCOUNTS_4 = [ACC_ONE, ACC_B, ACC_C, ACC_D];
/** 偽の API の口座を入れ替える（空 = 既定の口座を設定から作り直す） */
/** 明細の特徴（#66）: 提案の口座の ID は API の ID の形（英数だけ） */
/** 状態の中の確かめ（外れたら投げる = その状態は「開けない」） */
export const mustEq = (got, want, what) => {
  if (got !== want)
    throw new Error(`${what}: ${JSON.stringify(got)}（期待 ${JSON.stringify(want)}）`);
};
export const ACCOUNTS_ALNUM = [ACC_ONE, { ...ACC_B, id: 'accB' }];
export const PROFILE_NEW = { key: 'd'.repeat(32), accountId: null };
export const PROFILE_B = { key: 'c'.repeat(32), accountId: 'accB' };
export const READ_USD = { ...READ_E1, pnl: -62, feesTotal: 2, fees: [2], pnlCurrency: 'USD' };
export const setAccounts = (api, list) => api.accounts.splice(0, api.accounts.length, ...list);
/** EUR 建ての架空の銘柄（#47 PR-2） */
export const FAKE_EUR_IDX = {
  ...FAKE_US30,
  id: 'inst-eur',
  name: '架空指数E',
  priceCurrency: 'EUR',
};
/** USD 建ての架空の銘柄（#47 PR-2）を一覧に足す（何度呼んでも 1 つ） */
export const FAKE_USD_IDX = {
  ...FAKE_US30,
  id: 'inst-usd',
  name: '架空指数U',
  priceCurrency: 'USD',
};
export const withUsdInstrument = (api) => {
  if (!api.instruments.some((i) => i.id === FAKE_USD_IDX.id)) api.instruments.push(FAKE_USD_IDX);
};

// ── 設定の画面（Issue #5 の E16）。値はすべて架空 ──
export const FAKE_N225 = {
  ...FAKE_US30,
  id: 'inst-n225',
  name: '日経225',
  underlying: '架空指数',
  priceCurrency: 'JPY',
};
export const FAKE_XAU = {
  ...FAKE_US30,
  id: 'inst-xau',
  name: 'XAU',
  underlyingKind: 'commodity',
  priceCurrency: 'USD',
  multiplier: 100,
  quantityStep: 0.01,
};
/**
 * AI の利用状況（Issue #62。架空の値）: 今日 3 回・0.12 USD、今月（18 日まで）41 回・0.96 USD、既定の上限。
 * 状態の値は、今月 ≥ 今日・今月の回数 ≤ 1 日の上限 × 経過日数の範囲にそろえる（ありえない数を写さない）
 */
export const FAKE_AI_USAGE = {
  today: { date: '2026-11-18', count: 3, microUsd: 120000 },
  month: { month: '2026-11', count: 41, microUsd: 960000 },
  limits: { count: 30, userMicroUsd: 1000000, dailyMicroUsd: 2000000 },
  bypass: false,
  blocked: { count: false, microUsd: false },
  /** 会話の回数（#303） */
  chat: { today: 2, month: 9, limit: 50, blocked: false },
};

/** AI に聞くの既定の答え（#303。架空の文。強調・箇条書き・用語のリンク・長い語を含む = 幅 360 の折り返しを見る） */
export const CHAT_ANSWER_TEXT =
  '**LC** は、エントリーの根拠が崩れたと確かめられる価格です。\n\n- 入る前に決める\n- [[brokenCondition]] と合わせて書く\n- 長い語の折り返しの確かめ: ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMNOPQRSTUVWXYZ\n\n[[open:settingsAccounts]]';
export const CHAT_ANSWER = [
  ['accepted', { counted: true }],
  ['progress', { phase: 'thinking' }],
  ['progress', { phase: 'writing' }],
  ['text', { text: CHAT_ANSWER_TEXT.slice(0, 20) }],
  ['text', { text: CHAT_ANSWER_TEXT.slice(20) }],
  [
    'done',
    {
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: '架空の考える過程', signature: 'sig-x' },
        { type: 'text', text: CHAT_ANSWER_TEXT },
      ],
    },
  ],
];
export const usageBody = (over) => ({ ...FAKE_AI_USAGE, ...over });
/** 自動で足されたままの銘柄（初期値のまま） */
export const FAKE_US30_AUTO = { ...FAKE_US30, underlyingKind: 'other' };

/** 資金 1,000,000円（履歴 3 件。移し替えで「口座 1」へ）・銘柄 3 件にする */
export function seedSettings(api) {
  setAccounts(api, []);
  api.instruments.splice(0, api.instruments.length, FAKE_US30_AUTO, FAKE_N225, FAKE_XAU);
  api.settings = {
    capitalYen: 1000000,
    riskTolerancePct: 1,
    performanceUnit: 'R',
    capitalHistory: [
      { valueYen: 800000, at: 1799000000000 },
      { valueYen: 1200000, at: 1799500000000 },
      { valueYen: 1000000, at: 1799900000000 },
    ],
  };
}

/** 設定の画面の題と、開いた後に待つ要素（#133: 設定はタブの根のまとめた一覧と、口座・銘柄・AI の利用状況の次の画面に分けた） */
