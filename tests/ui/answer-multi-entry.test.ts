// エントリーが 2 つ以上の振り返り待ちに答えを入れる（#378・設計書 C106 の改訂・5.1・5.3）: 答えの画面の controller（edit-controller の
// mode: 'answer'）に例 E1〜E9 の振り返り待ちを開き、答えを入れたときのプレビュー（下の帯の判定の 1 行・判定の枠）と保存の本文・
// 保存の後の判定を見る。値はすべて架空。
// 共通: 銘柄は乗数 10・価格の通貨 = 口座の通貨（JPY。E6 だけ USD 建て）。口座は資金 1,000,000 円・許容リスク 1%（E7 だけ
// 資金 100,000 円）。エントリーの数量は各 100（E6 は各 10）。答えは LC を動かしたか = そのまま・時間足 = 変えていない（違うものだけ）。
// 式（設計書 5.1 の「買い増しがあるとき」）: 1R = Σ (イン_i − LC) × 数量_i × 乗数（S は LC − イン）、R = Σ (決済 − イン_i) × 数量_i × 乗数 ÷ 1R
// （価格から。S は符号が逆）、リスク（%）= 1R ÷ 資金 × 100
import { describe, expect, it } from 'vitest';
import { evaluateTrade } from '../../core/evaluate';
import {
  type InstrumentRecord,
  isAnswered,
  isPendingReview,
  type StoredTrade,
  type TradeRecord,
  type TradeSnapshot,
  toTradeInput,
} from '../../core/record';
import type { Side } from '../../core/trade';
import { createEditController } from '../../ui/src/lib/edit-controller';
import { editVerdictLine } from '../../ui/src/lib/edit-screen';
import { formatPct, formatR } from '../../ui/src/lib/format';
import { type Draft, MSG, summarize } from '../../ui/src/lib/record-form';
import { defaultAccount } from './helpers/accounts';
import { createFakeApi } from './helpers/fake-api';
import { pendingOf, stored, T_1110 } from './helpers/trade-examples';

const MIN = 60_000;

/** 架空の銘柄（乗数 10・円建て）と、USD 建ての同じ形の銘柄（E6） */
const X10: InstrumentRecord = {
  id: 'inst-x10',
  name: '架空指数X',
  underlyingKind: 'index',
  productForm: 'spotCfd',
  priceCurrency: 'JPY',
  multiplier: 10,
  quantityStep: 1,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};
const X10USD: InstrumentRecord = {
  ...X10,
  id: 'inst-x10usd',
  name: '架空指数Y',
  priceCurrency: 'USD',
};

const snap = (priceCurrency: string, capitalYen = 1_000_000): TradeSnapshot => ({
  instrument: {
    multiplier: 10,
    quantityStep: 1,
    priceCurrency,
    underlyingKind: 'index',
    productForm: 'spotCfd',
  },
  capitalYen,
  riskTolerancePct: 1,
  accountCurrency: 'JPY',
});

interface Facts {
  readonly side: Side;
  readonly ins: readonly number[];
  readonly qty?: number;
  readonly exit: number;
  readonly orderType: TradeRecord['exit']['orderType'];
  readonly reason: TradeRecord['exit']['reason'];
  readonly fxRate?: number;
  readonly pnl?: number;
  readonly fee?: number;
  readonly usd?: boolean;
  readonly capital?: number;
}

/** 事実だけの振り返り待ち（エントリーは 10:00 から 20 分おき、決済は 11:00） */
function pendingTrade(id: string, f: Facts): StoredTrade {
  const qty = f.qty ?? 100;
  return pendingOf(
    stored(
      id,
      {
        instrumentId: f.usd ? X10USD.id : X10.id,
        side: f.side,
        lc: undefined,
        lcBasis: 'chart',
        statementPnlYen: f.pnl,
        fees: f.fee === undefined ? [] : [{ amountYen: f.fee }],
        entries: f.ins.map((price, i) => ({
          price,
          quantity: qty,
          time: T_1110 + i * 20 * MIN,
        })) as unknown as TradeRecord['entries'],
        exit: {
          time: T_1110 + 60 * MIN,
          price: f.exit,
          ...(f.fxRate === undefined ? {} : { fxRate: f.fxRate }),
          orderType: f.orderType,
          reason: f.reason,
          gapSlip: 'unanswered',
        },
      },
      { snapshot: snap(f.usd ? 'USD' : 'JPY', f.capital) },
    ),
  );
}

const ACCOUNTS = [defaultAccount(1_000_000)];

function setup(trades: readonly StoredTrade[]) {
  const fake = createFakeApi({ trades, instruments: [X10, X10USD], accounts: ACCOUNTS });
  const make = (id: string) =>
    createEditController({
      api: fake.api,
      id,
      mode: 'answer',
      prepare: async () => ({ ok: false, reason: 'decode' }) as never,
      preview: async () => {
        throw new Error('使わない');
      },
    });
  return { fake, make };
}

const BASE_ANSWERS: Partial<Draft> = {
  lc: '99',
  brokenCondition: '99 を割る',
  lcMove: 'none',
  timeframeChange: 'none',
};

/** E1: L・100 → 102（買い増し）・LC 99・決済 103（指値・TP）・明細 38,000 / 手数料 2,000 */
const E1 = pendingTrade('e1', {
  side: 'L',
  ins: [100, 102],
  exit: 103,
  orderType: 'limit',
  reason: 'tp',
  pnl: 38_000,
  fee: 2_000,
});
/** E2: L・100 → 99（ナンピン）・LC 98・決済 98（逆指値・LC） */
const E2 = pendingTrade('e2', {
  side: 'L',
  ins: [100, 99],
  exit: 98,
  orderType: 'stop',
  reason: 'lc',
});
/** E3: L・100 → 98.5・決済 98（成行・その他） */
const E3 = pendingTrade('e3', {
  side: 'L',
  ins: [100, 98.5],
  exit: 98,
  orderType: 'market',
  reason: 'other',
});
/** E4: S・200 → 198（買い増し）・LC 201・決済 196（指値・TP） */
const E4 = pendingTrade('e4', {
  side: 'S',
  ins: [200, 198],
  exit: 196,
  orderType: 'limit',
  reason: 'tp',
});
/** E5: L・100 → 101・LC 99・決済 98（成行・その他） */
const E5 = pendingTrade('e5', {
  side: 'L',
  ins: [100, 101],
  exit: 98,
  orderType: 'market',
  reason: 'other',
});
/** E6: L・100 → 101（USD 建て・円の口座・各 10）・LC 99・決済 102（指値・TP・為替 150）・明細 45,000 円 */
const E6 = pendingTrade('e6', {
  side: 'L',
  ins: [100, 101],
  qty: 10,
  exit: 102,
  orderType: 'limit',
  reason: 'tp',
  fxRate: 150,
  pnl: 45_000,
  usd: true,
});
/** E7: E1 と同じ事実（資金 100,000 円・明細なし） */
const E7 = pendingTrade('e7', {
  side: 'L',
  ins: [100, 102],
  exit: 103,
  orderType: 'limit',
  reason: 'tp',
  capital: 100_000,
});
/** E8: L・100 → 102・LC 99・決済 97.5（成行・その他） */
const E8 = pendingTrade('e8', {
  side: 'L',
  ins: [100, 102],
  exit: 97.5,
  orderType: 'market',
  reason: 'other',
});
/** E9: L・100 × 100（10:00）→ 101 × 50（10:20）→ 99.5 × 30（10:45）・LC 99・決済 100.5 */
const E9: StoredTrade = (() => {
  const t = pendingTrade('e9', {
    side: 'L',
    ins: [100, 101, 99.5],
    exit: 100.5,
    orderType: 'market',
    reason: 'other',
  });
  const entries = [
    { price: 100, quantity: 100, time: T_1110 },
    { price: 101, quantity: 50, time: T_1110 + 20 * MIN },
    { price: 99.5, quantity: 30, time: T_1110 + 45 * MIN },
  ];
  return { ...t, record: { ...t.record, entries } } as unknown as StoredTrade;
})();

interface Want {
  readonly grade: string;
  readonly reasons: readonly string[];
  readonly r?: string;
  readonly oneRYen?: number;
  readonly risk?: string;
  readonly pnlYen?: number;
}

const CASES: readonly (readonly [string, StoredTrade, Partial<Draft>, Want])[] = [
  // 1R = ((100−99)×100 + (102−99)×100)×10 = 4,000 円。R = ((103−100)×100 + (103−102)×100)×10 ÷ 4,000 = +1.0R。
  // リスク = 4,000 ÷ 1,000,000 = 0.4%。損益は明細の 38,000 円
  [
    'E1',
    E1,
    BASE_ANSWERS,
    { grade: 'safeWin', reasons: [], r: '+1.0R', oneRYen: 4_000, risk: '0.4%', pnlYen: 38_000 },
  ],
  // 1R = ((100−98)×100 + (99−98)×100)×10 = 3,000 円。R = ((98−100)×100 + (98−99)×100)×10 ÷ 3,000 = −1.0R。
  // 2 つ目のイン 99 は平均（100）より不利 = ナンピン → B。損益 = −3,000 円
  [
    'E2',
    E2,
    { ...BASE_ANSWERS, lc: '98' },
    {
      grade: 'B',
      reasons: ['averagingDown'],
      r: '−1.0R',
      oneRYen: 3_000,
      risk: '0.3%',
      pnlYen: -3_000,
    },
  ],
  // LC なし → C（LC を決めずに入った）・ナンピン・1R が出ないので過剰リスクは見ていない。損益 = ((98−100) + (98−98.5))×100×10 = −2,500 円
  [
    "E3'",
    E3,
    { lcNone: true, timeframeChange: 'none' },
    { grade: 'C', reasons: ['noLc', 'averagingDown', 'riskNotChecked'], pnlYen: -2_500 },
  ],
  // S: 1R = ((201−200)×100 + (201−198)×100)×10 = 4,000 円。R = ((200−196)×100 + (198−196)×100)×10 ÷ 4,000 = +1.5R。損益 6,000 円
  [
    'E4',
    E4,
    { ...BASE_ANSWERS, lc: '201' },
    { grade: 'safeWin', reasons: [], r: '+1.5R', oneRYen: 4_000, risk: '0.4%', pnlYen: 6_000 },
  ],
  // 1R = ((100−99) + (101−99))×100×10 = 3,000 円。R = ((98−100) + (98−101))×100×10 ÷ 3,000 = −1.67R → −1.7R。
  // 最後のイン 101 の幅 2 の 10% = 0.2 を超えて LC 99 を越えた（決済 98）= 持ち続けた・窓・滑りを聞く。損益 −5,000 円
  [
    'E5',
    E5,
    { ...BASE_ANSWERS, gapSlip: 'no' },
    {
      grade: 'B',
      reasons: ['heldPastLc'],
      r: '−1.7R',
      oneRYen: 3_000,
      risk: '0.3%',
      pnlYen: -5_000,
    },
  ],
  // 窓・滑り = はい → A（決めた LC で切れた・注記 窓・滑り）
  [
    "E5'",
    E5,
    { ...BASE_ANSWERS, gapSlip: 'yes' },
    {
      grade: 'A',
      reasons: ['asPlannedLc', 'gapSlip'],
      r: '−1.7R',
      oneRYen: 3_000,
      risk: '0.3%',
      pnlYen: -5_000,
    },
  ],
  // USD 建て: R = ((102−100) + (102−101))×10×10 ÷ ((100−99) + (101−99))×10×10 = 300 ÷ 300 = +1.0R。1R（円）は計画時の為替が
  // 無いので出ない → 過剰リスクは見ていない（仮定 A2）
  [
    'E6',
    E6,
    BASE_ANSWERS,
    { grade: 'safeWin', reasons: ['riskNotChecked'], r: '+1.0R', pnlYen: 45_000 },
  ],
  // 資金 100,000 円: リスク = 4,000 ÷ 100,000 = 4.0% > 2% = 過剰リスク → 危ない勝ち
  [
    'E7',
    E7,
    BASE_ANSWERS,
    { grade: 'riskyWin', reasons: ['overRisk'], r: '+1.0R', oneRYen: 4_000, risk: '4.0%' },
  ],
  // 広げた（99 → 98）・持ち続けた。R = ((97.5−100) + (97.5−102))×100×10 ÷ 4,000 = −7,000 ÷ 4,000 = −1.75 → −1.8R
  [
    'E8',
    E8,
    { ...BASE_ANSWERS, lcMove: 'widened', lcAfter: '98', gapSlip: 'no' },
    {
      grade: 'B',
      reasons: ['lcWidened', 'heldPastLc'],
      r: '−1.8R',
      oneRYen: 4_000,
      risk: '0.4%',
    },
  ],
];

const fill = (values: Partial<Draft>) => ({ type: 'fill', values }) as const;

describe('#378 AC-1: 例 E1〜E8 の答えの判定・理由・R・1R・リスク（%）', () => {
  it.each(CASES)('%s', async (_n, t, answers, want) => {
    const { fake, make } = setup([t]);
    const c = make(t.id);
    await c.load();
    // AC-5: エントリーが 2 つ以上でも答えの画面が開く（理由の空の状態にしない）
    expect(c.getState().phase).toBe('editing');
    c.update(fill(answers));
    const s = c.getState();
    expect(s.read.canSave, JSON.stringify(s.read.errors) + s.read.missing.join()).toBe(true);
    expect(s.read.fixedEntries).toHaveLength(t.record.entries.length);
    const p = s.preview;
    expect(p.judgment?.grade).toBe(want.grade);
    const kinds = p.judgment?.reasons.map((r) => r.kind) ?? [];
    for (const k of want.reasons) expect(kinds).toContain(k);
    // 「理由なし」は B・C の理由が無い（注記の riskNotChecked も無い）
    if (want.reasons.length === 0) expect(kinds).toEqual([]);
    if (want.r === undefined) expect(p.r).toBeUndefined();
    else expect(formatR(p.r)).toBe(want.r);
    if (want.oneRYen === undefined) expect(p.oneRYen).toBeUndefined();
    else expect(p.oneRYen).toBeCloseTo(want.oneRYen, 6);
    if (want.risk === undefined) expect(p.riskPct).toBeUndefined();
    else expect(formatPct(p.riskPct as number)).toBe(want.risk);
    if (want.pnlYen !== undefined) expect(p.pnlYen).toBeCloseTo(want.pnlYen, 6);
    // 下の帯の判定の 1 行の段は判定の枠と同じ
    const line = editVerdictLine(s.read, p, []);
    expect(line.kind === 'judged' ? line.grade : line.text).toBe(want.grade);
    // 保存の後の詳細（summarize）も同じ判定・R（R3）
    await c.save();
    expect(c.getState().phase).toBe('saved');
    const saved = fake.trades.find((x) => x.id === t.id) as StoredTrade;
    expect(isPendingReview(saved.record)).toBe(false);
    const after = summarize(saved);
    expect(after.judgment).toEqual(p.judgment);
    expect(after.r).toEqual(p.r);
    expect(after.oneRYen).toEqual(p.oneRYen);
    expect(after.riskPct).toEqual(p.riskPct);
  });

  it('E5: 窓・滑りでしたかを聞く（最後のエントリーのイン〜LC の幅の 10% を超えて越えた）', async () => {
    const { make } = setup([E5]);
    const c = make('e5');
    await c.load();
    c.update(fill(BASE_ANSWERS));
    expect(c.getState().preview.showGapSlip).toBe(true);
  });

  it('E1: 窓・滑りでしたかを聞かない', async () => {
    const { make } = setup([E1]);
    const c = make('e1');
    await c.load();
    c.update(fill(BASE_ANSWERS));
    expect(c.getState().preview.showGapSlip).toBe(false);
  });
});

describe('#378 AC-2・AC-3: 保存の本文', () => {
  it('AC-2 E1 の本文: 取引の LC・一言・LC を入る前に決めていた・2 つのタップ・pendingReview: false、エントリーに LC なし', async () => {
    const { fake, make } = setup([E1]);
    const c = make('e1');
    await c.load();
    c.update(fill(BASE_ANSWERS));
    await c.save();
    const put = fake.calls.filter((x) => x.method === 'PUT');
    expect(put.map((x) => x.path)).toEqual(['/api/trades/e1?expect=pending']);
    const body = put[0]?.body as TradeRecord & { pendingReview: boolean };
    expect(body.lc).toBe(99);
    expect(body.brokenCondition).toBe('99 を割る');
    expect(body.lcDecidedBeforeEntry).toBe(true);
    expect(body.lcMove).toEqual({ kind: 'none' });
    expect(body.timeframeChange).toBe('none');
    expect(body.pendingReview).toBe(false);
    expect(body.entries.every((e) => !('lc' in e))).toBe(true);
    // 事実は保存済みのまま（明細の損益・手数料・出どころ）
    expect(body.statementPnlYen).toBe(38_000);
    expect(body.fees).toEqual([{ amountYen: 2_000 }]);
    expect(body.source).toBe(E1.record.source);
  });

  it.each([
    ['E1', E1, BASE_ANSWERS],
    ['E9', E9, BASE_ANSWERS],
  ] as const)(
    'AC-3 %s: エントリーの数・価格・数量・時刻は保存済みのまま',
    async (_n, t, answers) => {
      const { fake, make } = setup([t]);
      const c = make(t.id);
      await c.load();
      c.update(fill(answers));
      expect(c.getState().read.canSave).toBe(true);
      await c.save();
      const put = fake.calls.filter((x) => x.method === 'PUT');
      const body = put[0]?.body as TradeRecord;
      expect(body.entries).toEqual(t.record.entries);
    },
  );

  it('E9: 3 つ目のイン 99.5 が平均より不利 = ナンピン（危ない勝ち）', async () => {
    const { make } = setup([E9]);
    const c = make('e9');
    await c.load();
    c.update(fill(BASE_ANSWERS));
    const j = c.getState().preview.judgment;
    expect(j?.grade).toBe('riskyWin');
    expect(j?.reasons).toContainEqual({ kind: 'averagingDown', entryIndex: 2 });
    // 1R = ((100−99)×100 + (101−99)×50 + (99.5−99)×30)×10 = (100 + 100 + 15)×10 = 2,150 円
    expect(c.getState().preview.oneRYen).toBeCloseTo(2_150, 6);
  });
});

describe('#378 AC-4: LC がどれかのエントリーの逆側なら保存しない', () => {
  it('E3（LC 99）: 2 つ目のエントリーのイン 98.5 を名指し、PUT を送らない', async () => {
    const { fake, make } = setup([E3]);
    const c = make('e3');
    await c.load();
    c.update(fill(BASE_ANSWERS));
    const s = c.getState();
    expect(s.read.canSave).toBe(false);
    expect(s.read.errors.lc).toBe(MSG.lcDirectionAt('L', 1, 98.5));
    expect(s.read.errors.lc).toContain('2 つ目のイン');
    expect(s.read.errors.lc).toContain('98.5');
    await c.save();
    expect(fake.calls.filter((x) => x.method === 'PUT')).toEqual([]);
    expect(isPendingReview((fake.trades[0] as StoredTrade).record)).toBe(true);
  });
});

// 性質テスト（種つき乱数 200 件）: L / S・エントリー 2〜4 つ・LC がすべてのエントリーの正しい側のとき、プレビュー = 保存した記録の
// 手で書いた 5.1 の式・保存した記録の evaluateTrade と一致し、本文のエントリーは保存済みと完全一致。LC が 1 つでも逆側なら保存できず、
// その番号を名指す（期待の番号は実装と別の書き方で求め、名指した番号より前はすべて正しい側）
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('#378 性質テスト', () => {
  it('200 件: プレビュー = 保存の後の判定・エントリーは保存済みのまま / 逆側の LC は名指して保存しない', async () => {
    const rand = rng(378);
    let wrongCases = 0;
    let rightCases = 0;
    for (let n = 0; n < 200; n++) {
      const side: Side = rand() < 0.5 ? 'L' : 'S';
      const count = 2 + Math.floor(rand() * 3);
      const ins = Array.from({ length: count }, () => Math.round((95 + rand() * 10) * 10) / 10);
      const exit = Math.round((90 + rand() * 20) * 10) / 10;
      const qty = 1 + Math.floor(rand() * 200);
      const t = pendingTrade(`p${n}`, {
        side,
        ins,
        qty,
        exit,
        orderType: 'market',
        reason: 'other',
      });
      const bad = rand() < 0.3;
      // 正しい側: L はすべてのインより下・S は上。逆側: どれかのインを越える
      const lo = Math.min(...ins);
      const hi = Math.max(...ins);
      const lc = bad
        ? side === 'L'
          ? Math.round((lo + 0.05) * 100) / 100
          : Math.round((hi - 0.05) * 100) / 100
        : side === 'L'
          ? Math.round((lo - 0.5 - rand() * 3) * 10) / 10
          : Math.round((hi + 0.5 + rand() * 3) * 10) / 10;
      const { fake, make } = setup([t]);
      const c = make(t.id);
      await c.load();
      c.update(fill({ lc: String(lc), lcMove: 'none', timeframeChange: 'none', gapSlip: 'no' }));
      const s = c.getState();
      // 期待は実装と別の書き方で作る（レビュー 4）: エントリーを 1 つずつ見て、LC がそのインと同じか不利でない側（L = 上・S = 下）
      // にある最初の番号。見つからなければ -1
      let wrongAt = -1;
      for (let i = 0; i < ins.length; i++) {
        const price = ins[i] as number;
        const onWrongSide = side === 'L' ? lc >= price : lc <= price;
        if (onWrongSide) {
          wrongAt = i;
          break;
        }
      }
      if (wrongAt >= 0) {
        expect(s.read.canSave).toBe(false);
        expect(s.read.errors.lc).toBe(MSG.lcDirectionAt(side, wrongAt, ins[wrongAt] as number));
        // 名指した番号より前のエントリーは、すべて LC が正しい側（L = LC より上・S = LC より下）にある
        for (const price of ins.slice(0, wrongAt))
          expect(side === 'L' ? price > lc : price < lc).toBe(true);
        await c.save();
        expect(fake.calls.filter((x) => x.method === 'PUT')).toEqual([]);
        wrongCases++;
        continue;
      }
      expect(s.read.canSave).toBe(true);
      const p = s.preview;
      // 設計書 5.1 の「買い増しがあるとき」の式を手で: 1R = Σ |イン_i − LC| × 数量 × 乗数 10、
      // R = Σ (決済 − イン_i) × 数量 × 10 ÷ 1R（S は符号が逆）、リスク（%）= 1R ÷ 資金 1,000,000 × 100
      const dir = side === 'L' ? 1 : -1;
      let oneR = 0;
      let gain = 0;
      for (const price of ins) {
        oneR += Math.abs(price - lc) * qty * 10;
        gain += dir * (exit - price) * qty * 10;
      }
      expect(p.oneRYen).toBeCloseTo(oneR, 6);
      expect(p.r).toBeCloseTo(gain / oneR, 9);
      expect(p.riskPct).toBeCloseTo((oneR / 1_000_000) * 100, 9);
      await c.save();
      const body = fake.calls.filter((x) => x.method === 'PUT')[0]?.body as TradeRecord;
      expect(body.entries).toEqual(t.record.entries);
      const saved = fake.trades.find((x) => x.id === t.id) as StoredTrade;
      // 保存した記録を core の evaluateTrade に直接通した値と、プレビューが一致する
      expect(isAnswered(saved)).toBe(true);
      if (!isAnswered(saved)) continue;
      const ev = evaluateTrade(toTradeInput(saved));
      expect(ev.ok).toBe(true);
      if (!ev.ok) continue;
      expect(ev.judgment).toEqual(p.judgment);
      expect(ev.r).toEqual(p.r);
      expect(ev.oneRYen).toEqual(p.oneRYen);
      expect(ev.riskPct).toEqual(p.riskPct);
      const after = summarize(saved);
      expect(after.judgment).toEqual(p.judgment);
      rightCases++;
    }
    // どちらの場面も十分に通っている（乱数の偏りで片方だけにならない）
    expect(wrongCases).toBeGreaterThan(20);
    expect(rightCases).toBeGreaterThan(100);
  });
});
