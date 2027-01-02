// README の画面の画像（`npm run readme:shots`）。Chromium（Playwright）で主な画面を開き、docs/images/ に WebP で書く。
// 画面の検査（scripts/ui-check/）の仕組みを使い回す: 開発サーバー・エミュレーターの架空のアカウントでのログイン・偽の記録の API
// （記憶の中だけ）・例の取引。取引・明細・チャート・AI の答えはすべて架空の値で、本番・実際の API・実際の AI には触れない。
// 決済明細とチャートの画像も、このスクリプトが canvas で描く合成のもの（架空の会社・架空の値・架空のローソク足）。
//
// 前提: `npm ci` の後に一度 `npx playwright install chromium`。Auth のエミュレーター（127.0.0.1:9099。`npm run emulators`）が
// 動いていること（ログインの画面は apis.google.com を読むので、ネットに出られること）。開発サーバーはこのスクリプトが立てて閉じる。
//
//   npm run readme:shots                  全部を撮り直す
//   npm run readme:shots -- --only hero   名前に hero を含むものだけ（カンマ区切りで複数）
//
// 月の 15 日までは、前の月の 28 日の画面として撮る（readme-shots-date.mjs）。
// 画像は PNG で撮ってからブラウザの canvas で WebP に変える（依存を足さない）。スマホの画面は端末の倍率 2 で撮る。
// biome-ignore assist/source/organizeImports: 日付をずらすモジュールは、例の値を作るモジュールより先に読み込む
import { SHIFT_MS, shiftDate } from './readme-shots-date.mjs';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_CHART_SETTINGS } from '../core/chart-settings.ts';
import {
  AUTH_EMULATOR,
  emulatorUp,
  freePort,
  gotoAcrossUnload,
  loginViaPopup,
  ROOT,
  settle,
  setupContext,
  waitDetail,
  waitReady,
} from './ui-check/base.mjs';
import {
  DAY_MS,
  frameSummaryOf,
  groupPair,
  groupsOf,
  installFakeApi,
  jstTime,
  READ_DONE,
  REVIEW_REASON,
  reviewExit,
  SNAP,
} from './ui-check/fixtures.mjs';
import { openRecord, seg } from './ui-check/helpers.mjs';

const OUT = join(ROOT, 'docs/images');
const WEBP_QUALITY = 0.8;
const PHONE = [390, 844];
const PC = [1440, 900];

const args = process.argv.slice(2);
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 ? (args[onlyIdx + 1] ?? '').split(',').filter(Boolean) : [];

// ── 架空のデータ ──────────────────────────────────────────────────────────────
/** 資金（架空の値）。許容リスク 1% = 50,000 円 */
const CAPITAL = 5_000_000;
const STAMP = 1700000000000;
/** 架空の銘柄: 指数の先物（乗数 100） */
const MINI = {
  id: 'inst-mini',
  name: '日経225mini',
  underlyingKind: 'index',
  productForm: 'future',
  priceCurrency: 'JPY',
  multiplier: 100,
  quantityStep: 1,
  createdAt: STAMP,
  updatedAt: STAMP,
};
const SNAP_MINI = {
  ...SNAP,
  instrument: { ...SNAP.instrument, productForm: 'future', priceCurrency: 'JPY', multiplier: 100 },
  capitalYen: CAPITAL,
};

/**
 * 画面の検査の振り返りの例（価格 100 前後・数量 10,000）を、指数の先物の形（価格 3 万 8 千台・数量 1〜5）に写す。
 * 価格は 1 次の式で写すので、LC・決済・広げた後の LC の大小と R は元の例と同じ（判定も同じ）
 */
function toMini(t, k) {
  const base = 38800 + (((k * 7) % 9) - 4) * 60;
  const f = (x) => (x == null ? x : Math.round((base + (x - 100) * 240) / 5) * 5);
  const r = structuredClone(t.record);
  r.instrumentId = MINI.id;
  r.lc = f(r.lc);
  r.tp = f(r.tp);
  r.entries = r.entries.map((e) => ({
    ...e,
    price: f(e.price),
    quantity: Math.max(1, Math.round((e.quantity * 2) / 10000)),
  }));
  r.exit = { ...r.exit, price: f(r.exit.price) };
  if (r.lcMove?.after != null) r.lcMove = { ...r.lcMove, after: f(r.lcMove.after) };
  for (const key of Object.keys(r)) if (r[key] === undefined) delete r[key];
  if (r.statementPnlYen !== undefined) {
    const q = r.entries.reduce((s, e) => s + e.quantity, 0);
    const avg = r.entries.reduce((s, e) => s + e.price * e.quantity, 0) / q;
    const sign = r.side === 'L' ? 1 : -1;
    r.statementPnlYen = Math.round((r.exit.price - avg) * sign * q * 100);
  }
  return { ...structuredClone(t), record: r, snapshot: SNAP_MINI };
}

const CHARTS = {
  entry: { contentType: 'image/png', size: 1 },
  exit: { contentType: 'image/png', size: 1 },
};
const REVIEW_DATA = REVIEW_REASON.map(toMini);
/** 詳細で見せる B（LC を広げた）の取引: チャート 2 枚・崩れの条件・総評（架空の文） */
const B_ID = 'rvi-6';
const RISKY_ID = 'rvi-8';
for (const t of REVIEW_DATA) {
  if (t.id === B_ID) {
    t.charts = CHARTS;
    t.record.entryChartTimeframe = '1h';
    t.record.exitChartTimeframe = '1h';
    t.record.brokenCondition = '押し目の安値を割ったら';
    t.record.exit.review =
      '押し目の安値を割ったのに、戻ると思って LC を広げた。根拠が崩れたら切る、を守る。';
  }
  if (t.id === RISKY_ID) {
    t.charts = { entry: CHARTS.entry };
    t.record.entryChartTimeframe = '15m';
  }
}
/** 両建てのまとまり（本玉 L と決済の代わり S。架空の値） */
const GROUP_DATA = groupPair('g', reviewExit(1)).map((t, i) => toMini(t, 20 + i));
const GROUP_ID = 'g-g';

/** オプションのポジション（合成の fixture option-legs.json の P1。時刻は 2 日前の決済に寄せる） */
const P1 = JSON.parse(
  readFileSync(join(ROOT, 'tests/fixtures/records/option-legs.json'), 'utf8'),
).items.find((x) => x.name === 'P1');
const OPT_INST = {
  id: 'inst-opt',
  ...P1.instrument,
  name: '日経225OP',
  createdAt: STAMP,
  updatedAt: STAMP,
};
delete OPT_INST.underlying;
const OPT_ID = 'x-opt';
const OPT_TRADE = (() => {
  const shift = P1.record.exit.time - (reviewExit(2) + 4 * 3600_000);
  const s = (o) => (o && typeof o.time === 'number' ? { ...o, time: o.time - shift } : o);
  const r = structuredClone(P1.record);
  r.instrumentId = OPT_INST.id;
  r.entries = r.entries.map(s);
  r.exit = s(r.exit);
  r.exit.review = '原資産が LC を割ったところで、足をまとめて決済した。';
  r.legs = r.legs.map((l) => ({ ...l, entry: s(l.entry), exit: s(l.exit) }));
  return {
    id: OPT_ID,
    schemaVersion: 2,
    createdAt: STAMP + 50,
    updatedAt: STAMP + 50,
    record: r,
    snapshot: P1.snapshot,
  };
})();

/**
 * 当時のチャートの架空の相場: 5 分ごとの値の列（種つきの乱数。実際の相場を写さない）。marks = [インからの時間, 値] を必ず通る。
 * 時間足の足はこの 1 本の列を区切って作るので、どの時間足でも同じ値動きになる
 */
const M5 = 5 * 60_000;
const FRAMES = { '5m': M5, '15m': 3 * M5, '1h': 12 * M5, '4h': 48 * M5, '1d': 288 * M5 };
function market({ entryAt, marks, seed, sigma, pull = 0, digits = 0, symbol, source, days = 460 }) {
  // mulberry32（下の桁まで偏らない種つきの乱数。線形合同法は 4 つの和に癖が出て、値が一方へ流れる）
  let s = seed;
  const rnd = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const gauss = () => rnd() + rnd() + rnd() + rnd() - 2;
  const n0 = days * 288;
  const n = n0 + 60 * 288;
  const walk = new Float64Array(n + 1);
  for (let i = 1; i <= n; i++) walk[i] = walk[i - 1] * (1 - pull) + gauss() * sigma;
  const at = marks.map(([h, v]) => [n0 + Math.round(h * 12), v]);
  const gap = at.map(([i, v]) => v - walk[i]);
  const value = (i) => {
    if (i <= at[0][0]) return walk[i] + gap[0];
    for (let k = 1; k < at.length; k++) {
      const [a] = at[k - 1];
      const [b] = at[k];
      if (i <= b) return walk[i] + gap[k - 1] + ((gap[k] - gap[k - 1]) * (i - a)) / (b - a);
    }
    return walk[i] + gap.at(-1);
  };
  const unit = 10 ** digits;
  const round = (x) => Math.round(x * unit) / unit;
  const t0 = entryAt - n0 * M5;
  const docs = {};
  for (const [timeframe, ms] of Object.entries(FRAMES)) {
    const from = Math.floor(entryAt / ms) * ms - 450 * ms;
    const to = Math.floor((entryAt + marks.at(-1)[0] * 3600_000) / ms) * ms + 50 * ms;
    const bars = [];
    for (let t = from; t <= to; t += ms) {
      const a = Math.round((t - t0) / M5);
      const b = a + ms / M5;
      // 今より先の足は無い
      if (a < 0 || b > n || t + ms > Date.now()) continue;
      const vs = [];
      for (let i = a; i <= b; i++) vs.push(value(i));
      bars.push({
        time: t,
        open: round(vs[0]),
        high: round(Math.max(...vs)),
        low: round(Math.min(...vs)),
        close: round(vs.at(-1)),
      });
    }
    docs[timeframe] = { timeframe, symbol, source, bars };
  }
  return docs;
}
const INDEX = { symbol: 'xyz:JP225', source: 'Hyperliquid' };
/** 当時のチャートを付けた取引と、偽の API に渡す足（tf = 初めに出す時間足） */
function withBars(trade, docs, tf) {
  const { [tf]: base, ...rest } = docs;
  return { trade: { ...trade, bars: frameSummaryOf(base) }, base, docs: rest };
}

/** チャートの主役: 日経225mini の L。LC 38,700 を 38,420 に広げて −2.4R（架空の値） */
const CHART_ID = 'x-chart';
const CHART_AT = reviewExit(3) + 11 * 60_000;
const chartRecord = {
  ...structuredClone(REVIEW_DATA.find((t) => t.id === B_ID).record),
  side: 'L',
  lc: 38700,
  tp: 39500,
  lcMove: { kind: 'widened', after: 38420 },
  entries: [{ price: 38900, quantity: 2, time: CHART_AT }],
  statementPnlYen: -96000,
};
chartRecord.exit = {
  ...chartRecord.exit,
  price: 38420,
  time: CHART_AT + 30 * 3600_000,
};
const CHART = withBars(
  {
    id: CHART_ID,
    schemaVersion: 1,
    createdAt: STAMP + 60,
    updatedAt: STAMP + 60,
    record: chartRecord,
    snapshot: SNAP_MINI,
    emotionTags: ['recoup'],
  },
  market({
    entryAt: CHART_AT,
    marks: [
      [-190, 37600],
      [-120, 38350],
      [-70, 38150],
      [-26, 39050],
      [-8, 38720],
      [0, 38900],
      [6, 39090],
      [17, 38690],
      [30, 38420],
      [44, 38080],
      [90, 38600],
    ],
    seed: 77,
    sigma: 21,
    ...INDEX,
  }),
  '1h',
);

/** 振り返り待ち（約定の履歴から取り込んだ形）。チャートを見て LC を決める */
const ANSWER_ID = 'x-answer';
const ANSWER = (() => {
  const { lc, lcMove, timeframeChange, brokenCondition, lcDecidedBeforeEntry, ...facts } =
    chartRecord;
  const r = structuredClone(facts);
  for (const k of ['entryChartTimeframe', 'exitChartTimeframe']) delete r[k];
  delete r.exit.review;
  return withBars(
    {
      ...CHART.trade,
      id: ANSWER_ID,
      schemaVersion: 3,
      emotionTags: undefined,
      record: { ...r, source: 'statement', pendingReview: true },
    },
    { '1h': CHART.base, ...CHART.docs },
    '1h',
  );
})();

/** オプションのポジションの当時のチャートと、足ごとの 1 時間ごとの気配（架空の値） */
const OPT_CHART = (() => {
  const { entries, exit } = OPT_TRADE.record;
  const at = entries[0].time;
  const hours = (exit.time - at) / 3600_000;
  const docs = market({
    entryAt: at,
    marks: [
      [-100, 37500],
      [0, entries[0].price],
      [9, entries[0].price + 160],
      [hours, exit.price],
      [hours + 40, exit.price + 350],
    ],
    seed: 5,
    sigma: 20,
    ...INDEX,
  });
  const month = new Date(
    Date.UTC(new Date(exit.time).getUTCFullYear(), new Date(exit.time).getUTCMonth() + 2, 1),
  )
    .toISOString()
    .slice(0, 7);
  const trade = structuredClone(OPT_TRADE);
  trade.record.legs = trade.record.legs.map((l) => ({ ...l, contractMonth: month }));
  trade.optionPrices = true;
  const close = new Map(docs['1h'].bars.map((b) => [b.time, b.close]));
  const first = Math.ceil(at / 3600_000) * 3600_000;
  const times = [];
  for (let t = first; t < exit.time; t += 3600_000) times.push(t);
  const p0 = entries[0].price;
  const p1 = exit.price;
  // 気配は原資産の動きに合わせて、建値と決済の値の間をたどる
  const legs = trade.record.legs.map((l) => ({
    id: l.id,
    points: times.map((t) => {
      const u = ((close.get(t - 3600_000) ?? p0) - p0) / (p1 - p0);
      return {
        time: t - 1000,
        mid: Math.max(1, Math.round(l.entry.price * (l.exit.price / l.entry.price) ** u)),
      };
    }),
  }));
  return { ...withBars(trade, docs, '1h'), prices: { times: times.map((t) => t - 1000), legs } };
})();

/** 日経平均VI の先物の取引: 日経225 のオプションの IV の推移で描く（架空の値） */
const VI_ID = 'x-vi';
const VI_INST = {
  ...MINI,
  id: 'inst-vi',
  name: '日経平均VI先物',
  multiplier: 10000,
  quantityStep: 1,
};
const VI = withBars(
  {
    ...CHART.trade,
    id: VI_ID,
    chartProxy: 'nikkeiviIv',
    emotionTags: undefined,
    snapshot: { ...SNAP_MINI, instrument: { ...SNAP_MINI.instrument, multiplier: 10000 } },
    record: {
      ...chartRecord,
      instrumentId: 'inst-vi',
      side: 'S',
      lc: 31.5,
      tp: 25,
      lcMove: { kind: 'none' },
      brokenCondition: '前の高値を超えたら',
      entries: [{ price: 29.8, quantity: 2, time: CHART_AT }],
      exit: {
        ...chartRecord.exit,
        price: 26.4,
        orderType: 'limit',
        reason: 'tp',
        review: undefined,
      },
      statementPnlYen: 68000,
    },
  },
  market({
    entryAt: CHART_AT,
    marks: [
      [-120, 21],
      [-40, 24],
      [-6, 31],
      [0, 29.6],
      [30, 25.8],
    ],
    seed: 9,
    sigma: 0.14,
    pull: 0.0006,
    digits: 2,
    symbol: 'N225-IV30',
    source: 'BigQuery',
  }),
  '1h',
);

const CHARTED = [CHART, ANSWER, OPT_CHART, VI];

const TRADES = [...REVIEW_DATA, ...GROUP_DATA, OPT_TRADE];
const GROUPS = groupsOf(TRADES);

/** 明細の日付: ほかの例の取引と同じ頃（端末の今日の 2 日前。日本時間） */
const READ_DAY = (() => {
  const d = new Date(Date.now() + 9 * 3600_000 - 2 * DAY_MS);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
})();
/** 明細の読み取りの偽の答え（このスクリプトが描く合成の明細と同じ値。架空） */
const READ_ROW = {
  symbol: '日経225mini',
  side: 'L',
  entryPrice: 37850,
  exitPrice: 37760,
  quantity: 1,
  pnl: -9082,
  pnlCurrency: 'JPY',
  entryTime: jstTime(...READ_DAY, 9, 45),
  exitTime: jstTime(...READ_DAY, 10, 20),
  timeZoneNeedsCheck: false,
  fees: [82],
  feesTotal: 82,
  exitOrderType: 'stop',
};

/** AI に聞くの偽の答え（架空の文。数は振り返りの例の取引から） */
const CHAT_TEXT =
  'この 1 週間でいちばん多い崩れ方は **LC を広げた** です（5 件・規律コスト −3.2R）。\n\n- 5 件のうち 3 件に「取り戻したい」のタグが付いています\n- 決めた LC で切っていれば、どれも −1R 前後で済んでいました\n\n次は、LC を広げたくなった時点で「根拠が崩れたか」を確かめ、崩れていれば広げずに決済する、を決まりにしてみてください（関係する言葉: [[lcMove]]）。';
const CHAT_EVENTS = [
  ['accepted', { counted: true }],
  ['progress', { phase: 'thinking' }],
  ['text', { text: CHAT_TEXT }],
  [
    'done',
    {
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: CHAT_TEXT }],
    },
  ],
];

// ── 道具 ──────────────────────────────────────────────────────────────────────
let browser;
let base;
let signedIn;
let encoder;

/** 架空のローソク足のチャート（PNG のバイト列）。押し目の安値の水平線と、架空の価格の目盛り */
async function chartPng(seed, trend) {
  if (!encoder) encoder = await (await browser.newContext()).newPage();
  const bytes = await encoder.evaluate(
    async ({ seed, trend }) => {
      const w = 1280;
      const h = 720;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = '#131722';
      g.fillRect(0, 0, w, h);
      let s = seed;
      const rnd = () => {
        s = (s * 1103515245 + 12345) & 0x7fffffff;
        return s / 0x7fffffff;
      };
      const n = 70;
      const bars = [];
      let p = 38900;
      for (let i = 0; i < n; i++) {
        const o = p;
        const drift = trend[Math.floor((i / n) * trend.length)];
        p = o + drift + (rnd() - 0.5) * 70;
        const hi = Math.max(o, p) + rnd() * 30;
        const lo = Math.min(o, p) - rnd() * 30;
        bars.push({ o, c: p, hi, lo });
      }
      const max = Math.max(...bars.map((b) => b.hi)) + 40;
      const min = Math.min(...bars.map((b) => b.lo)) - 40;
      const plotW = w - 110;
      const y = (v) => ((max - v) / (max - min)) * (h - 40) + 20;
      g.strokeStyle = '#232837';
      g.lineWidth = 1;
      g.fillStyle = '#787b86';
      g.font = '20px sans-serif';
      const step = 100;
      for (let v = Math.ceil(min / step) * step; v < max; v += step) {
        g.beginPath();
        g.moveTo(0, y(v));
        g.lineTo(plotW, y(v));
        g.stroke();
        g.fillText(v.toLocaleString('en-US'), plotW + 14, y(v) + 7);
      }
      const bw = plotW / n;
      bars.forEach((b, i) => {
        const x = i * bw + bw / 2;
        const up = b.c >= b.o;
        g.strokeStyle = g.fillStyle = up ? '#26a69a' : '#ef5350';
        g.beginPath();
        g.moveTo(x, y(b.hi));
        g.lineTo(x, y(b.lo));
        g.stroke();
        g.fillRect(
          x - bw * 0.35,
          y(Math.max(b.o, b.c)),
          bw * 0.7,
          Math.max(2, Math.abs(y(b.o) - y(b.c))),
        );
      });
      // 押し目の安値（前半の安値）の水平線
      const support = Math.min(...bars.slice(10, 40).map((b) => b.lo));
      g.setLineDash([10, 8]);
      g.strokeStyle = '#f0b90b';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(0, y(support));
      g.lineTo(plotW, y(support));
      g.stroke();
      const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    },
    { seed, trend },
  );
  return Buffer.from(bytes);
}

/** 合成の決済明細（PNG のバイト列）。架空の会社・架空の値で、READ_ROW と同じ行 */
async function statementPng() {
  if (!encoder) encoder = await (await browser.newContext()).newPage();
  const [y, mo, d] = READ_DAY;
  const day = `${y}/${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
  const bytes = await encoder.evaluate(
    async ({ day }) => {
      const cols = [
        ['銘柄', 150],
        ['売買', 90],
        ['数量', 70],
        ['建単価', 100],
        ['建約定日時', 180],
        ['決済単価', 100],
        ['決済約定日時', 180],
        ['手数料', 90],
        ['損益（円）', 120],
      ];
      const row = [
        '日経225mini',
        '買→売',
        '1',
        '37,850',
        `${day} 09:45`,
        '37,760',
        `${day} 10:20`,
        '82',
        '−9,082',
      ];
      const w = 1120;
      const h = 260;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#222';
      g.font = '22px sans-serif';
      g.fillText('架空証券（合成・架空の値）', 20, 40);
      g.font = 'bold 28px sans-serif';
      g.fillText('約定明細（決済済み）', 20, 84);
      let x = 20;
      const top = 120;
      g.font = '18px sans-serif';
      for (let i = 0; i < cols.length; i++) {
        const [name, cw] = cols[i];
        g.fillStyle = '#eef0f3';
        g.fillRect(x, top, cw, 44);
        g.strokeStyle = '#c8ccd2';
        g.strokeRect(x, top, cw, 44);
        g.strokeRect(x, top + 44, cw, 56);
        g.fillStyle = '#333';
        g.fillText(name, x + 8, top + 28);
        const v = row[i];
        if (i === 4 || i === 6) {
          const [dd, tt] = v.split(' ');
          g.fillText(dd, x + 8, top + 68);
          g.fillText(tt, x + 8, top + 90);
        } else {
          g.fillText(v, x + 8, top + 80);
        }
        x += cw;
      }
      const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    },
    { day },
  );
  return Buffer.from(bytes);
}

/** 画像（PNG）をページの要素へ貼り付ける（target が無ければ document.body） */
async function pastePng(page, png, target = null) {
  await page.evaluate(
    ({ bytes, target }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png' }));
      const el = target ? document.querySelector(target) : document.body;
      (el ?? document.body).dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
      );
    },
    { bytes: Array.from(png), target },
  );
}

/** ログイン済みの文脈と偽の記録の API を用意してページを開く */
async function session({ size = PHONE, theme = 'dark', dpr = 2, charted = [], show = null } = {}) {
  const [w, h] = size;
  const c = await browser.newContext({
    viewport: { width: w, height: h },
    deviceScaleFactor: dpr,
    reducedMotion: 'reduce',
    hasTouch: w < 720,
    storageState: signedIn,
  });
  await setupContext(c, theme);
  await c.addInitScript(shiftDate, SHIFT_MS);
  // 手元のエミュレーターに繋いでいる印（開発のときだけの帯の札）は README の画像に入れない
  await c.addInitScript(() => {
    const add = () => {
      const st = document.createElement('style');
      st.textContent = '.envchip { display: none !important; }';
      document.head.appendChild(st);
    };
    if (document.head) add();
    else document.addEventListener('DOMContentLoaded', add);
  });
  const api = await installFakeApi(c, {
    trades: [
      ...TRADES.filter((t) => !charted.some((x) => x.trade.id === t.id)),
      ...charted.map((x) => x.trade),
    ],
    bars: Object.fromEntries(charted.map((x) => [x.trade.id, x.base])),
    frames: Object.fromEntries(charted.map((x) => [x.trade.id, { docs: x.docs }])),
    optionPrices: Object.fromEntries(
      charted
        .filter((x) => x.prices)
        .map((x) => [x.trade.id, () => ({ status: 200, body: x.prices })]),
    ),
    groups: GROUPS,
    capitalYen: CAPITAL,
    chatConsented: true,
  });
  api.instruments.splice(0, api.instruments.length, MINI, OPT_INST, VI_INST);
  if (show) api.chartSettings = { ...DEFAULT_CHART_SETTINGS, show };
  // 詳細のチャートは架空のローソク足（偽の API の縞の画像の代わり。後から足した経路が先に当たる）
  const entryPng = await chartPng(11, [6, 4, -2, -6, -3, 5, 8]);
  const exitPng = await chartPng(23, [4, 2, -5, -9, -6, -8, -4]);
  await c.route(/\/api\/trades\/[^/]+\/charts\/[^/]+$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: route.request().url().endsWith('/exit') ? exitPng : entryPng,
    }),
  );
  const p = await c.newPage();
  p.on('dialog', (d) => d.accept().catch(() => {}));
  return { c, p, api, entryPng, exitPng };
}

/** 見える範囲を撮る（マウスを外し、動きが落ち着いてから） */
async function shoot(p, opts = {}) {
  await p.mouse.move(0, 0);
  await settle(p);
  return p.screenshot(opts);
}

/** PNG → WebP（ブラウザの canvas で） */
async function toWebp(png) {
  if (!encoder) encoder = await (await browser.newContext()).newPage();
  const b64 = await encoder.evaluate(
    async ({ src, q }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      return c.toDataURL('image/webp', q).split(',')[1];
    },
    { src: `data:image/png;base64,${png.toString('base64')}`, q: WEBP_QUALITY },
  );
  return Buffer.from(b64, 'base64');
}

const written = [];
async function save(name, png) {
  const path = join(OUT, `${name}.webp`);
  writeFileSync(path, await toWebp(png));
  const size = statSync(path).size;
  written.push([name, size]);
  console.log(`${name}.webp ${(size / 1024).toFixed(0)} KB`);
}

// ── 画面を開く手順 ────────────────────────────────────────────────────────────
async function home(theme, size = PHONE) {
  const s = await session({ theme, size, dpr: size === PC ? 1 : 2 });
  await s.p.goto(`${base}/`);
  await waitReady(s.p, 'ホーム');
  await s.p.locator('.homerow').first().waitFor();
  await s.p.locator('.streak__item').first().waitFor();
  await s.p.locator('.homemonth').first().waitFor();
  const png = await shoot(s.p);
  await s.c.close();
  return png;
}

/** 記録する画面: 合成の明細を貼って読み取り、チャート 2 枚を入れる。lc があれば LC・崩れの条件・2 つのタップまで入れる */
async function recordSession(theme, { judged = true, size = PHONE } = {}) {
  const s = await session({ theme, size, dpr: size === PC ? 1 : 2 });
  const { p, api } = s;
  api.read = { status: 200, rows: [READ_ROW], holdMs: 0 };
  api.chartTimeframes = ['1h', '1h'];
  await openRecord(p, base);
  await pastePng(p, await statementPng());
  await p.locator('#record-lc').waitFor({ state: 'visible', timeout: 15000 });
  await p.locator(READ_DONE).first().waitFor({ timeout: 10000 });
  for (const [slot, png] of [
    ['entry', await chartPng(31, [5, 3, -1, 4, 6, -3, -5])],
    ['exit', await chartPng(47, [3, 4, -4, -8, -7, -5, -6])],
  ]) {
    const mini = `#record-mini-${slot}`;
    const full = (await p.locator(`button${mini}`).count()) > 0;
    await pastePng(p, png, full ? mini : `${mini}-file`);
    await p.locator(`${mini} canvas`).waitFor({ timeout: 10000 });
  }
  if (judged) {
    await p.locator('#record-lc').fill('37765');
    await p.locator('#record-broken').fill('押し目の安値を割ったら');
    await seg(p, 'LC を動かしたか', 'そのまま').click();
    await seg(p, '時間足を変えたか', 'そのまま').click();
    // 縦の形は下の帯の 1 行・広い形は右の列の判定のカード
    await p.locator('.vline .badge:visible, .record__aside .badge:visible').first().waitFor();
    await p.locator('#record-lc').blur();
    // 読み取りの後に LC へ寄せたスクロールを先頭へ戻す（窓とシートの中の両方）
    await p.evaluate(() => {
      window.scrollTo(0, 0);
      for (const el of document.querySelectorAll('*')) if (el.scrollTop > 0) el.scrollTop = 0;
    });
  }
  return s;
}

async function recordJudged(theme, size = PHONE) {
  const s = await recordSession(theme, { size });
  const png = await shoot(s.p);
  await s.c.close();
  return png;
}

async function recordStage1(theme) {
  const s = await recordSession(theme, { judged: false });
  await s.p.locator('#record-to-input').click();
  await s.p.locator('#record-proceed').waitFor();
  const png = await shoot(s.p);
  await s.c.close();
  return png;
}

async function recordSaved(theme) {
  const s = await recordSession(theme);
  const { p } = s;
  await p.locator('button[type="submit"]').click();
  const sheet = p.locator('#record-emotion-sheet[open]');
  await sheet.waitFor();
  for (const name of ['平常心']) {
    await sheet.getByRole('button', { name, exact: true }).click();
    await sheet.locator('.chip--toggle[aria-pressed="true"]', { hasText: name }).waitFor();
  }
  const png = await shoot(p);
  await s.c.close();
  return png;
}

async function detail(id, theme, size = PHONE, prep = null) {
  const s = await session({ theme, size, dpr: size === PC ? 1 : 2 });
  await s.p.goto(`${base}/trades/${id}`);
  await waitDetail(s.p);
  if ((await s.p.locator('canvas.chartview__canvas').count()) > 0)
    await s.p.locator('canvas.chartview__canvas').first().waitFor();
  if (prep) await prep(s.p);
  const png = await shoot(s.p);
  await s.c.close();
  return png;
}

/** 当時のチャートのある取引の画面。at = 上に寄せる要素・full = 全画面・prep = 撮る前の操作 */
async function charted(
  x,
  theme,
  {
    size = PHONE,
    dpr,
    at = null,
    full = false,
    path = '',
    tf = null,
    show = null,
    prep = null,
  } = {},
) {
  const s = await session({
    theme,
    size,
    dpr: dpr ?? (size === PC ? 1 : 2),
    charted: CHARTED,
    show,
  });
  const { p } = s;
  await p.goto(`${base}/trades/${x.trade.id}${path}`);
  const pre = path === '/answer' ? 'answer' : 'detail';
  await p.locator(`#${pre}-bars-surface`).waitFor({ timeout: 20000 });
  await settle(p);
  if (tf) {
    await p.locator(`#${pre}-bars`).getByText(tf, { exact: true }).click();
    await settle(p);
  }
  // 含み損益とプレミアムの計算が終わるまで（待ちの 3 つの点が消えるまで）
  await p.waitForFunction((q) => !document.querySelector(`${q} .wait__dots`), `#${pre}-bars`, {
    timeout: 15000,
  });
  if (full) {
    await p.locator(`#${pre}-bars-full`).click();
    await p.locator(`#${pre}-bars-fullsheet[open]`).waitFor();
  }
  if (prep) await prep(p);
  if (at)
    await p.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 64);
    }, at);
  else if (!full) await p.evaluate(() => window.scrollTo(0, 0));
  const png = await shoot(p);
  await s.c.close();
  return png;
}
/** 指標（一目均衡表まで）をすべて出す設定 */
const ALL_ON = { ema: true, ichimoku: true, rsi: true, stoch: true, macd: true, pnl: true };

const chartFull = () => charted(CHART, 'dark', { size: PC, full: true, tf: '1時間', show: ALL_ON });

/** 約定の履歴の CSV（架空の値。先物・オプションの約定の履歴の形）から取り込む確認の画面 */
async function importConfirm(theme) {
  const heads =
    '約定番号,約定日時,市場,銘柄,取引,約定価格,約定数量,手数料,消費税,約定金額,取引日,受渡金額,受渡日,新規建日,新規建単価,新規建手数料,新規建消費税,決済損益,SQ日'.split(
      ',',
    );
  const day = (ago) => {
    const d = new Date(reviewExit(ago));
    return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  };
  let no = 1001;
  const row = (kind, symbol, [ago, time], price, qty, lot = null, pnl = 0) => {
    const c = {
      約定番号: no++,
      約定日時: `${day(ago)} ${time}`,
      市場: '架空市場',
      銘柄: symbol,
      取引: kind,
      約定価格: price,
      約定数量: qty,
      手数料: 35,
      消費税: 3,
      約定金額: price * qty,
      取引日: day(ago),
      受渡日: day(ago),
      ...(lot
        ? {
            受渡金額: pnl,
            新規建日: day(lot[0]),
            新規建単価: lot[1],
            新規建手数料: 35,
            新規建消費税: 3,
            決済損益: pnl,
          }
        : {}),
    };
    return heads.map((h) => c[h] ?? '--');
  };
  const at = new Date(reviewExit(0));
  const m = new Date(Date.UTC(at.getFullYear(), at.getMonth() + 2, 1));
  const month = `${String(m.getUTCFullYear()).slice(2)}年${String(m.getUTCMonth() + 1).padStart(2, '0')}月限`;
  const mini = `日経225mini${month}`;
  const put = (k) => `日経225OP${month}プット${k.toLocaleString('en-US')}円`;
  const rows = [
    row('新規買', mini, [6, '09:12'], 38450, 1),
    row('決済売', mini, [6, '11:40'], 38395, 1, [6, 38450], -5576),
    row('新規売', mini, [5, '13:05'], 38620, 2),
    row('決済買', mini, [5, '14:50'], 38470, 2, [5, 38620], 29848),
    row('新規買', put(37000), [5, '09:30'], 260, 1),
    row('新規売', put(36000), [5, '09:31'], 135, 1),
    row('決済売', put(37000), [3, '10:20'], 330, 1, [5, 260], 69924),
    row('決済買', put(36000), [3, '10:21'], 165, 1, [5, 135], -30076),
    row('新規買', mini, [2, '10:02'], 38700, 1),
    row('決済売', mini, [1, '09:35'], 38820, 1, [2, 38700], 11924),
  ];
  const text = [['約定履歴'], heads, ...rows]
    .map((r) => r.map((c) => `"${c}"`).join(','))
    .join('\n');
  const s = await session({ theme });
  const { p } = s;
  await p.goto(`${base}/record/import`);
  await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
  await p.locator('#import-file').setInputFiles({
    name: '約定の履歴.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`${text}\n`, 'utf8'),
  });
  await p.locator('#import-submit').waitFor({ timeout: 20000 });
  const png = await shoot(p);
  await s.c.close();
  return png;
}

/** HTML を 1 枚の PNG に（dpr = 端末の倍率） */
async function board(html, [width, height], dpr) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr });
  const pg = await ctx.newPage();
  await pg.setContent(`<!doctype html><html><head><style>
    *{box-sizing:border-box;margin:0}
    body{width:${width}px;height:${height}px;overflow:hidden;position:relative;color:#f3f4f8;
      font-family:'Noto Sans CJK JP','Noto Sans JP','Hiragino Sans',sans-serif;
      background:radial-gradient(900px 600px at 80% 0%,#27306b 0%,transparent 70%),radial-gradient(700px 500px at 0% 100%,#1c3a4a 0%,transparent 70%),#0b0d12}
    img{display:block}
    .pc,.phone{position:absolute;box-shadow:0 24px 60px rgba(0,0,0,.6);border:1px solid rgba(255,255,255,.14);overflow:hidden}
    .pc{border-radius:14px}.phone{border-radius:26px}
    .pc img,.phone img{width:100%}
  </style></head><body>${html}</body></html>`);
  await pg.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  await pg.evaluate(() => document.fonts.ready);
  const png = await pg.screenshot();
  await ctx.close();
  return png;
}
const uri = (png) => `data:image/png;base64,${png.toString('base64')}`;

/** README の先頭の 1 枚: 全画面のチャートの手前に、スマホのホームと取引の詳細 */
const heroBoard = (pc, left, right) =>
  board(
    `<div class="pc" style="left:270px;top:40px;width:1290px"><img src="${uri(pc)}"></div>
     <div class="phone" style="left:40px;top:290px;width:292px"><img src="${uri(left)}"></div>
     <div class="phone" style="left:356px;top:290px;width:292px"><img src="${uri(right)}"></div>`,
    [1600, 970],
    1.25,
  );

const socialCard = (pc, phone) =>
  board(
    `<div class="pc" style="left:390px;top:60px;width:850px"><img src="${uri(pc)}"></div>
     <div style="position:absolute;inset:0;background:linear-gradient(90deg,#0b0d12 40%,rgba(11,13,18,0) 60%)"></div>
     <div class="phone" style="left:590px;top:130px;width:250px"><img src="${uri(phone)}"></div>
     <div style="position:absolute;left:64px;top:150px;width:600px">
       <div style="font-size:72px;font-weight:800;letter-spacing:.02em">損失ノート</div>
       <div style="margin-top:22px;font-size:32px;font-weight:700;line-height:1.5">同じ負け方を、<br>繰り返さないために。</div>
       <div style="margin-top:26px;font-size:21px;line-height:1.7;color:#b9bfce">入る前に決めた LC と実際の決済を比べる<br>裁量トレーダーの振り返りアプリ</div>
       <div style="margin-top:30px;font-size:18px;color:#8d95a8">オープンソース（MIT） · 画面は架空の値</div>
     </div>`,
    [1280, 640],
    1,
  );

async function page(path, theme, wait, { size = PHONE, h1 = null, scrollTo = null } = {}) {
  const s = await session({ theme, size, dpr: size === PC ? 1 : 2 });
  await gotoAcrossUnload(s.p, `${base}${path}`);
  if (h1) await waitReady(s.p, h1);
  await s.p.locator(wait).first().waitFor({ timeout: 15000 });
  if (scrollTo) {
    await s.p.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 64);
    }, scrollTo);
  }
  const png = await shoot(s.p);
  await s.c.close();
  return png;
}

async function chat(theme) {
  const s = await session({ theme });
  const { p, api } = s;
  api.chats.push({ events: CHAT_EVENTS });
  await p.goto(`${base}/review?period=7d`);
  await waitReady(p, '振り返り');
  await p.locator('.curve').first().waitFor();
  await p.locator('#chat-open').click();
  const sheet = p.locator('dialog#chat-sheet[open]');
  await sheet.waitFor();
  await sheet.locator('textarea').fill('この 1 週間、規律が崩れた要因で多いのは何ですか');
  await sheet.locator('.chat__send').click();
  await sheet.locator('.chat__msg--ai .chat__answer').first().waitFor({ timeout: 10000 });
  await p.waitForFunction(() => !document.querySelector('dialog#chat-sheet .chat__progress'));
  const png = await shoot(p);
  await s.c.close();
  return png;
}

// ── 撮るもの ─────────────────────────────────────────────────────────────────
const SHOTS = {
  async 'chart-full'() {
    await save('chart-full', await chartFull());
  },
  async 'chart-detail'() {
    await save('chart-detail', await charted(CHART, 'dark', { at: '#detail-bars' }));
  },
  async 'chart-pc'() {
    await save('chart-pc', await charted(CHART, 'light', { size: PC, tf: '1時間' }));
  },
  async 'chart-answer'() {
    await save(
      'chart-answer',
      await charted(ANSWER, 'light', {
        path: '/answer',
        tf: '1時間',
        at: '#answer-bars',
        // インの前の押し目のすぐ下を十字線で選んで、その価格を LC に入れる
        prep: async (p) => {
          const surface = p.locator('#answer-bars-surface');
          await p.evaluate(() => {
            const el = document.querySelector('#answer-bars');
            window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 64);
          });
          await settle(p);
          const pitch = Number(await surface.getAttribute('data-pitch'));
          const line = await p.locator('#answer-bars-surface .bars__vline').first().boundingBox();
          const x = line.x - 8 * pitch;
          // その足の安値の 4px 下
          const low = await p.evaluate((at) => {
            const near = [...document.querySelectorAll('#answer-bars .bars__wick')]
              .map((w) => w.getBoundingClientRect())
              .sort((m, n) => Math.abs(m.x - at) - Math.abs(n.x - at))[0];
            return near.bottom;
          }, x);
          await p.mouse.move(x, low + 4);
          await p.mouse.click(x, low + 4);
          await p.locator('#answer-bars .bars__lclabel').first().waitFor({ timeout: 5000 });
        },
      }),
    );
  },
  async 'chart-option'() {
    await save('chart-option', await charted(OPT_CHART, 'dark', { at: '#detail-bars-pnl' }));
  },
  async 'chart-vi'() {
    await save('chart-vi', await charted(VI, 'light', { at: '#detail-bars' }));
  },
  async import() {
    await save('import', await importConfirm('light'));
  },
  async hero() {
    const [pc, left, right] = [
      await chartFull(),
      await home('dark'),
      await charted(CHART, 'dark', { tf: '1時間' }),
    ];
    await save('hero', await heroBoard(pc, left, right));
  },
  // SNS のカードの画像（1280 × 640）。GitHub の Social preview は PNG か JPEG だけ
  async social() {
    const png = await socialCard(await chartFull(), await charted(CHART, 'dark', { tf: '1時間' }));
    const path = join(OUT, 'social.png');
    writeFileSync(path, png);
    written.push(['social', png.length]);
    console.log(`social.png ${(png.length / 1024).toFixed(0)} KB`);
  },
  async 'record-stage1'() {
    await save('record-stage1', await recordStage1('light'));
  },
  async 'record-stage2'() {
    await save('record-stage2', await recordJudged('light'));
  },
  async 'record-saved'() {
    await save('record-saved', await recordSaved('dark'));
  },
  async 'detail-risky'() {
    await save('detail-risky', await detail(RISKY_ID, 'light'));
  },
  async 'detail-why'() {
    await save(
      'detail-why',
      await detail(B_ID, 'light', PHONE, async (p) => {
        await p.evaluate(() => {
          const el = document.querySelector('.dwhy');
          if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 64);
        });
      }),
    );
  },
  async option() {
    await save('option', await detail(OPT_ID, 'dark'));
  },
  async group() {
    await save('group', await page(`/trades/groups/${GROUP_ID}`, 'light', 'main h1', { h1: null }));
  },
  async trades() {
    await save('trades', await page('/trades', 'light', '.traderow', { h1: '取引' }));
  },
  async 'review-top'() {
    await save(
      'review-top',
      await page('/review?period=7d', 'light', '.curve', { h1: '振り返り' }),
    );
  },
  async 'review-why'() {
    await save(
      'review-why',
      await page('/review?period=7d&why=reason', 'dark', '.why .insight__row', {
        h1: '振り返り',
        scrollTo: '.why',
      }),
    );
  },
  async 'review-trades'() {
    await save(
      'review-trades',
      await page('/review/trades?period=7d&reason=lcWidened', 'light', '.traderow'),
    );
  },
  async 'review-pc'() {
    await save(
      'review-pc',
      await page('/review?period=7d', 'dark', '.curve', { size: PC, h1: '振り返り' }),
    );
  },
  async chat() {
    await save('chat', await chat('dark'));
  },
  // PC（幅 720 以上はタブが上の帯に並ぶ）
  async 'home-pc'() {
    await save('home-pc', await home('light', PC));
  },
  async 'record-pc'() {
    await save('record-pc', await recordJudged('light', PC));
  },
  // ダーク / ライトの見比べ（README の 2 列の表）
  async 'theme-home'() {
    await save('theme-home-dark', await home('dark'));
    await save('theme-home-light', await home('light'));
  },
  async 'theme-detail'() {
    await save('theme-detail-dark', await detail(B_ID, 'dark'));
    await save('theme-detail-light', await detail(B_ID, 'light'));
  },
};

async function main() {
  const names = Object.keys(SHOTS).filter(
    (n) => only.length === 0 || only.some((o) => n.includes(o)),
  );
  if (names.length === 0) {
    console.error(`撮るものがありません（名前: ${Object.keys(SHOTS).join(', ')}）`);
    process.exit(2);
  }
  if (!(await emulatorUp())) {
    console.error(
      `Auth のエミュレーター（${AUTH_EMULATOR}）に繋がりません。別の端末で \`npm run emulators\` を起動してください。`,
    );
    process.exit(2);
  }
  let chromium;
  let createServer;
  try {
    ({ chromium } = await import('playwright'));
    ({ createServer } = await import('vite'));
  } catch (e) {
    console.error(
      `読み込めません（npm ci を済ませてください）: ${e instanceof Error ? e.message : e}`,
    );
    process.exit(2);
  }
  process.chdir(ROOT);
  mkdirSync(OUT, { recursive: true });
  const port = await freePort();
  const server = await createServer({
    configFile: join(ROOT, 'vite.config.ts'),
    logLevel: 'error',
    server: { host: '127.0.0.1', port, strictPort: true, hmr: false },
  });
  await server.listen();
  base = `http://127.0.0.1:${port}`;
  let failed = 0;
  try {
    browser = await chromium.launch();
    // ログインした状態（エミュレーターの架空のアカウント）を 1 回作り、撮るたびの文脈で使い回す
    const c = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const p = await c.newPage();
    await p.goto(`${base}/login`);
    await waitReady(p, 'ログイン');
    await loginViaPopup(p);
    await waitReady(p, 'ホーム');
    signedIn = await c.storageState({ indexedDB: true });
    await c.close();
    for (const name of names) {
      try {
        await SHOTS[name]();
      } catch (e) {
        failed++;
        console.error(`${name}: 撮れません: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
      }
    }
  } finally {
    await browser?.close();
    await server.close();
  }
  const total = written.reduce((s, [, n]) => s + n, 0);
  console.log(`${written.length} 枚・合計 ${(total / 1024).toFixed(0)} KB（${OUT}）`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
