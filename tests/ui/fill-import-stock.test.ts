// 株の約定履歴の CSV から取り込む取引（ui/src/lib/fill-csv-stock.ts・fill-import-stock.ts・fill-import.ts。Issue #393 の PR-B の
// AC-6〜AC-10・AC-19 と例の表 #1〜#12）。値はすべて架空（銘柄 架空株X・コード 9999・2026 年 11 月の日本時間の日付）
import { describe, expect, it } from 'vitest';
import { dayEndOf } from '../../core/date-only';
import { factPnlYen } from '../../core/pending-facts';
import type { InstrumentRecord, PendingTradeRecord } from '../../core/record';
import { readFillCsv, readFillFile } from '../../ui/src/lib/fill-csv';
import { STOCK_ACTIONS, stockFee, stockPnl } from '../../ui/src/lib/fill-csv-stock';
import {
  buildImport,
  type ImportModel,
  isAwaiting,
  selectedCandidates,
} from '../../ui/src/lib/fill-import';
import {
  additionBody,
  EMPTY_ADDITION_TEXT,
  pendingIdOf,
  readAddition,
} from '../../ui/src/lib/fill-import-additions';
import type { FillRow } from '../../ui/src/lib/fill-read';
import { recordedCounts, recordedKeyOf, recordedKeysOf } from '../../ui/src/lib/fill-recorded';
import { snapshotOf } from '../../ui/src/lib/record-form';
import { account, defaultAccount } from './helpers/accounts';
import { csvText, picked, specRows, utf8 } from './helpers/fill-csv';
import { FILL_INSTRUMENTS, E1 as FUT_E1 } from './helpers/fill-rows';
import {
  fundRow,
  STOCK_CODE,
  STOCK_EX1,
  STOCK_EX4,
  STOCK_EX8,
  STOCK_NAME,
  type StockFill,
  stockCsv,
  stockFile,
} from './helpers/stock-csv';

const HOUR = 3_600_000;
/** 日本時間の壁の時計 → epoch ms */
const jst = (y: number, mo: number, d: number, h: number, mi: number) =>
  Date.UTC(y, mo - 1, d, h, mi) - 9 * HOUR;

const X: InstrumentRecord = {
  id: 'i-x',
  name: STOCK_NAME,
  underlying: STOCK_CODE,
  underlyingKind: 'stock',
  productForm: 'spotCfd',
  priceCurrency: 'JPY',
  multiplier: 1,
  quantityStep: 1,
  createdAt: 1,
  updatedAt: 1,
};
const ACC = [defaultAccount(1_000_000)];

function rowsOf(text: string): FillRow[] {
  const r = readFillCsv(text);
  if (r.kind !== 'fills') throw new Error('約定の履歴の CSV として読めない');
  return r.rows;
}

function build(
  rowsList: readonly (readonly StockFill[])[],
  over: Partial<Parameters<typeof buildImport>[0]> = {},
): ImportModel {
  return buildImport({
    images: rowsList.map((rows) => ({ rows: rowsOf(stockCsv(rows)) })),
    zone: 'jst',
    instruments: [X],
    accounts: ACC,
    accountId: 'default',
    saved: [],
    ...over,
  });
}
const skipOf = (m: ImportModel) => Object.fromEntries(m.skipped.map((s) => [s.kind, s.count]));
const only = (m: ImportModel) => {
  expect(m.candidates).toHaveLength(1);
  return m.candidates[0]?.body as PendingTradeRecord;
};

describe('行の読み（R5）', () => {
  it('見出し 14 列・条件の行の後ろ → 形 stockFills。投信の行は読まない', () => {
    const text = stockCsv([
      ...Array.from({ length: 9 }, (_, i) => fundRow('2026/11/01', i)),
      ...STOCK_EX1,
    ]);
    const r = readFillCsv(text);
    expect(r.kind === 'fills' && r.format).toBe('stockFills');
    expect(r.kind === 'fills' && r.rows).toHaveLength(2);
  });

  it('取引の言葉の表: 新規 / 決済・向き・信用 / 現物・現引', () => {
    const kinds = Object.keys(STOCK_ACTIONS);
    const rows = rowsOf(
      stockCsv(kinds.map((kind) => ({ day: '2026/11/02', kind, qty: 100, price: 1000 }))),
    );
    expect(rows.map((r) => [r.action, r.side, r.stock?.account, r.stock?.transfer])).toEqual([
      ['open', 'L', 'margin', false],
      ['close', 'L', 'margin', false],
      ['open', 'S', 'margin', false],
      ['close', 'S', 'margin', false],
      ['open', 'L', 'cash', false],
      ['close', 'L', 'cash', false],
      ['close', 'L', 'margin', true],
    ]);
    expect(kinds).toEqual([
      '信用新規買',
      '信用返済売',
      '信用新規売',
      '信用返済買',
      '株式現物買',
      '株式現物売',
      '現引',
    ]);
  });

  it('例 #1 の行: 日付・時刻なし・手数料「-」= 0・決済損益は信用の返済の行だけ', () => {
    const [a, b] = rowsOf(stockCsv(STOCK_EX1));
    expect(a).toMatchObject({
      symbol: STOCK_NAME,
      action: 'open',
      side: 'L',
      time: null,
      price: 1000,
      quantity: 100,
      feesTotal: 0,
      pnl: null,
      pnlCurrency: 'JPY',
      orderType: 'unknown',
      form: 'fill',
      stock: {
        code: '9999',
        custody: '特定',
        account: 'margin',
        transfer: false,
        day: '2026-11-02',
      },
    });
    expect(b).toMatchObject({ action: 'close', feesTotal: 120, pnl: -5120 });
    // 現物の売りの受渡金額は損益にしない
    const [, , sell] = rowsOf(stockCsv(STOCK_EX4));
    expect(sell?.pnl).toBeNull();
  });

  it('損益の列の先頭の「+」を受ける（#393 の N1。手計算: 信用新規売 @800 → 信用返済買 @780 × 100 − 手数料 100 = +1,900）', () => {
    expect([
      stockPnl('+1,900'),
      stockPnl('-1,900'),
      stockPnl('1,900'),
      stockPnl('+-1'),
      stockPnl('++1'),
    ]).toEqual([1900, -1900, 1900, null, null]);
    const plus = rowsOf(
      stockCsv([STOCK_EX8[0] as StockFill, { ...(STOCK_EX8[1] as StockFill), amount: '+1,900' }]),
    );
    expect(plus[1]?.pnl).toBe(1900);
    expect(
      only(
        build([[STOCK_EX8[0] as StockFill, { ...(STOCK_EX8[1] as StockFill), amount: '+1,900' }]]),
      ).statementPnlYen,
    ).toBe(1900);
    // 損の行: 信用新規買 @1,000 → 信用返済売 @981 × 100 − 手数料 0 = −1,900
    const minus = rowsOf(
      stockCsv([
        { day: '2026/11/02', kind: '信用新規買', qty: 100, price: 1000, fee: '-' },
        { day: '2026/11/05', kind: '信用返済売', qty: 100, price: 981, fee: '-', amount: '-1,900' },
      ]),
    );
    expect(minus[1]?.pnl).toBe(-1900);
    expect(
      only(
        build([
          [
            { day: '2026/11/02', kind: '信用新規買', qty: 100, price: 1000, fee: '-' },
            {
              day: '2026/11/05',
              kind: '信用返済売',
              qty: 100,
              price: 981,
              fee: '-',
              amount: '-1,900',
            },
          ],
        ]),
      ).statementPnlYen,
    ).toBe(-1900);
  });

  it('値の読み: 「--」= 0・読めない手数料は null・読めない日付・2100 年・現渡は新規か決済か読めない・コードは NFKC', () => {
    expect([
      stockFee('-'),
      stockFee('--'),
      stockFee('1,234'),
      stockFee('abc'),
      stockFee(''),
    ]).toEqual([0, 0, 1234, null, null]);
    const rows = rowsOf(
      stockCsv([
        { day: '2026/02/30', kind: '信用新規買', qty: 100, price: 1000 },
        { day: '2100/01/04', kind: '信用新規買', qty: 100, price: 1000 },
        { day: '2026/11/02', kind: '現渡', qty: 100, price: 1000 },
        { day: '2026/11/02', kind: '信用新規買', qty: 100, price: 1000, code: '９９９９ ' },
        { day: '2026/11/02', kind: '信用新規買', qty: 100, price: 1000, fee: 'abc' },
        { day: '2026/11/02', kind: '信用新規買', qty: 0, price: 1000, custody: '' },
      ]),
    );
    expect(rows[0]?.stock?.day).toBeNull();
    expect(rows[1]?.stock?.day).toBeNull();
    expect(rows[2]?.action).toBeNull();
    expect(rows[3]?.stock?.code).toBe('9999');
    expect(rows[4]?.feesTotal).toBeNull();
    expect(rows[5]?.quantity).toBeNull();
    expect(rows[5]?.stock?.custody).toBeNull();
  });

  it('Shift_JIS と UTF-8 のファイルを同じに読む（readFillFile）', async () => {
    const text = stockCsv(STOCK_EX1);
    const a = await readFillFile(stockFile(text, 'a.csv', 'sjis'));
    const b = await readFillFile(stockFile(text, 'b.csv', 'utf8'));
    expect(a.kind).toBe('fills');
    expect(a).toEqual(b);
  });
});

describe('例の表（AC-6）', () => {
  it('例 #1: L 1 件・振り返り待ち・エントリー day・決済 dateOnly（11/05 の日の終わり）・明細の損益 −5,120・手数料 120', () => {
    const m = build([STOCK_EX1]);
    const body = only(m);
    expect(body.entries).toEqual([{ day: '2026-11-02', price: 1000, quantity: 100 }]);
    expect(body.entries[0]).not.toHaveProperty('time');
    expect(body.exit).toEqual({
      time: dayEndOf('2026-11-05'),
      dateOnly: true,
      price: 950,
      orderType: 'unknown',
      reason: 'other',
      gapSlip: 'unanswered',
    });
    expect(body).toMatchObject({
      status: 'closed',
      source: 'statement',
      pendingReview: true,
      instrumentId: 'i-x',
      side: 'L',
      lcBasis: 'chart',
      stopOrderPlaced: 'unanswered',
      statementPnlYen: -5120,
      fees: [{ amountYen: 120 }],
    });
    expect(m.skipped).toEqual([]);
    // 手計算: 事実から計算した損益（手数料を含まない = pnl.ts の pnlYen）= (950 − 1,000) × 100 = −5,000。
    // 明細の損益（諸経費込み）= −5,000 − 120 = −5,120
    const snapshot = snapshotOf({ instruments: [X], accounts: ACC }, X, 'default');
    const { statementPnlYen: _p, ...noPnl } = body;
    expect(factPnlYen({ record: noPnl as PendingTradeRecord, snapshot })).toBe(-5000);
    expect(-5000 - 120).toBe(body.statementPnlYen);
  });

  it('例 #2: 同じ日に CSV の上から 返済 @520・新規 @500 → 同じ日は新規を先 → L 1 件（500 → 520）', () => {
    const body = only(
      build([
        [
          { day: '2026/11/10', kind: '信用返済売', qty: 100, price: 520, fee: 50, amount: 1950 },
          { day: '2026/11/10', kind: '信用新規買', qty: 100, price: 500, fee: '-' },
        ],
      ]),
    );
    expect(body.entries).toEqual([{ day: '2026-11-10', price: 500, quantity: 100 }]);
    expect(body.exit.price).toBe(520);
    expect(body.exit.time).toBe(dayEndOf('2026-11-10'));
    // 手計算: (520 − 500) × 100 − 50 = 1,950（利益の行の符号 = 正）
    expect(body.statementPnlYen).toBe(1950);
  });

  it('例 #3: 返済だけ → 候補 0・「新規の約定が見つからない決済」1', () => {
    const m = build([
      [{ day: '2026/11/05', kind: '信用返済売', qty: 100, price: 950, amount: -5000 }],
    ]);
    expect(m.candidates).toEqual([]);
    expect(skipOf(m)).toEqual({ orphanClose: 1 });
  });

  it('例 #4: 新規 → 現引 → 現物売 → L 1 件・明細の損益なし・手数料 = 0 + 300 + 200', () => {
    const m = build([STOCK_EX4]);
    const body = only(m);
    expect(body.entries).toEqual([{ day: '2026-11-02', price: 1000, quantity: 200 }]);
    expect(body.exit).toMatchObject({ time: dayEndOf('2026-11-09'), dateOnly: true, price: 1100 });
    expect(body).not.toHaveProperty('statementPnlYen');
    expect(body.fees).toEqual([{ amountYen: 500 }]);
    expect(m.skipped).toEqual([]);
    // 確認の行の損益は事実から計算（手数料を含まない）: (1,100 − 1,000) × 200 = 20,000
    expect(m.candidates[0]?.view.pnl).toBe(20000);
  });

  it('例 #5: 新規 200 → 現引 300 → 現引は「新規の約定が見つからない決済」・信用の建玉 200 は保有中', () => {
    const m = build([
      [
        { day: '2026/11/02', kind: '信用新規買', qty: 200, price: 1000 },
        { day: '2026/11/04', kind: '現引', qty: 300, price: 1000 },
      ],
    ]);
    expect(m.candidates).toEqual([]);
    expect(skipOf(m)).toEqual({ held: 1, orphanClose: 1 });
  });

  it('例 #6: 株式現物買だけ → 保有中 1', () => {
    const m = build([[{ day: '2026/11/02', kind: '株式現物買', qty: 100, price: 1000 }]]);
    expect(m.candidates).toEqual([]);
    expect(skipOf(m)).toEqual({ held: 1 });
  });

  it('例 #7: 投信の行 9 行 + 例 #1 → 取引 1 件・取り込まないものは空', () => {
    const m = build([
      [...Array.from({ length: 9 }, (_, i) => fundRow('2026/11/03', i)), ...STOCK_EX1],
    ]);
    expect(m.candidates).toHaveLength(1);
    expect(m.skipped).toEqual([]);
  });

  it('例 #8: 信用新規売 @800 → 信用返済買 @780 → S 1 件・明細の損益 +1,900', () => {
    const body = only(build([STOCK_EX8]));
    expect(body.side).toBe('S');
    expect(body.entries).toEqual([{ day: '2026-11-02', price: 800, quantity: 100 }]);
    expect(body.exit).toMatchObject({ time: dayEndOf('2026-11-06'), price: 780 });
    expect(body.statementPnlYen).toBe(1900);
    expect(body.fees).toEqual([{ amountYen: 100 }]);
    // 手計算: S の事実の損益は (800 − 780) × 100 = 2,000・明細の損益（諸経費込み）= 2,000 − 100 = 1,900
    const snapshot = snapshotOf({ instruments: [X], accounts: ACC }, X, 'default');
    const { statementPnlYen: _p, ...noPnl } = body;
    expect(factPnlYen({ record: noPnl as PendingTradeRecord, snapshot })).toBe(2000);
  });

  it('例 #9: NISA の現物買 → 特定の現物売 → 列が違うので組まない（決済 1 行・保有中 1 件）', () => {
    const m = build([
      [
        { day: '2026/11/02', kind: '株式現物買', qty: 100, price: 1000, custody: 'NISA(成)' },
        { day: '2026/11/05', kind: '株式現物売', qty: 100, price: 1100, amount: 110000 },
      ],
    ]);
    expect(m.candidates).toEqual([]);
    expect(skipOf(m)).toEqual({ held: 1, orphanClose: 1 });
  });

  it('組めない行: 読めない言葉（現渡）と読めない欄の数・同じ CSV を 2 つ選んでも 1 件', () => {
    const rows: StockFill[] = [
      ...STOCK_EX1,
      { day: '2026/11/03', kind: '現渡', qty: 100, price: 1000 },
      { day: '2026/02/30', kind: '信用新規買', qty: 100, price: 1000 },
      { day: '2026/11/03', kind: '信用新規買', qty: 100, price: 'abc' },
    ];
    const m = build([rows, rows]);
    expect(m.candidates).toHaveLength(1);
    expect(skipOf(m)).toEqual({ unreadableAction: 1, unplaceable: 2 });
  });
});

describe('記録済み（AC-8・R8）', () => {
  const saved = (body: PendingTradeRecord) => [{ record: body }];

  it('例 #10: 時刻を入れた後の保存済み（エントリー 11/02 10:15・決済 11/05 14:00）→ 候補 0・記録済み 1', () => {
    const first = only(build([STOCK_EX1]));
    const { day: _d, ...e0 } = first.entries[0] as {
      day?: string;
      price: number;
      quantity: number;
    };
    const { dateOnly: _o, ...exit } = first.exit;
    const timed = {
      ...first,
      entries: [{ ...e0, time: jst(2026, 11, 2, 10, 15) }],
      exit: { ...exit, time: jst(2026, 11, 5, 14, 0) },
    } as unknown as PendingTradeRecord;
    const m = build([STOCK_EX1], { saved: saved(timed) });
    expect(m.candidates).toEqual([]);
    expect(skipOf(m)).toEqual({ recorded: 1 });
    // 保存済みは分の鍵と日の鍵の両方を持ち、候補は日の鍵
    expect(recordedKeysOf(timed)).toHaveLength(2);
    expect(recordedKeysOf(timed)).toContain(recordedKeyOf(first));
  });

  it('日付だけのままの保存済みも記録済み・別の日の保存済みは記録済みにならない', () => {
    const first = only(build([STOCK_EX1]));
    expect(skipOf(build([STOCK_EX1], { saved: saved(first) }))).toEqual({ recorded: 1 });
    const other = {
      ...first,
      entries: [{ day: '2026-11-03', price: 1000, quantity: 100 }],
    } as unknown as PendingTradeRecord;
    expect(build([STOCK_EX1], { saved: saved(other) }).candidates).toHaveLength(1);
    // 決済の日が違う（時刻を入れた日の日本時間が 11/06）
    const timedOther = {
      ...first,
      exit: { ...first.exit, dateOnly: undefined, time: jst(2026, 11, 6, 0, 30) },
    } as unknown as PendingTradeRecord;
    expect(build([STOCK_EX1], { saved: saved(timedOther) }).candidates).toHaveLength(1);
  });

  it('同じ鍵の取引 2 件に保存済み 1 件 → 1 件だけ記録済み（多重集合）', () => {
    const first = only(build([STOCK_EX1]));
    const twice: StockFill[] = [
      { day: '2026/11/02', kind: '信用新規買', qty: 100, price: 1000, fee: '-' },
      { day: '2026/11/02', kind: '信用新規買', qty: 100, price: 1000, fee: '--' },
      { day: '2026/11/05', kind: '信用返済売', qty: 100, price: 950, fee: 120, amount: -5120 },
      { day: '2026/11/05', kind: '信用返済売', qty: 100, price: 950, fee: 120, amount: -5121 },
    ];
    const m = build([twice], { saved: saved(first) });
    expect(m.candidates).toHaveLength(1);
    expect(skipOf(m)).toEqual({ recorded: 1 });
    expect(recordedCounts(saved(first)).get(recordedKeyOf(first) as string)).toBe(1);
  });

  it('足を持つ取引の鍵は今のまま（日の鍵を足さない）', () => {
    const legs = { legs: [] } as unknown as PendingTradeRecord;
    const r = { ...only(build([STOCK_EX1])), ...legs };
    expect(recordedKeysOf(r)).toEqual([recordedKeyOf(r)].filter((k) => k !== null));
  });
});

describe('追加する銘柄（AC-9）', () => {
  it('例 #11: 一覧に無い銘柄 X → 原資産 9999・株式・現物・CFD・乗数 1・JPY。乗数を待たずに選べる', () => {
    const m = build([STOCK_EX1], { instruments: [] });
    expect(m.additions).toEqual([
      {
        id: pendingIdOf(STOCK_NAME),
        name: STOCK_NAME,
        create: {
          underlying: '9999',
          underlyingKind: 'stock',
          productForm: 'spotCfd',
          defaults: { multiplier: 1, priceCurrency: 'JPY' },
        },
        sendCreate: true,
        candidates: [m.candidates[0]?.id],
      },
    ]);
    const a = m.additions[0] as (typeof m.additions)[number];
    const r = readAddition(a, EMPTY_ADDITION_TEXT, 'JPY');
    expect(r).toMatchObject({ ready: true, awaiting: false, multiplier: 1, priceCurrency: 'JPY' });
    expect(additionBody(a, r)).toEqual({
      name: STOCK_NAME,
      underlying: '9999',
      underlyingKind: 'stock',
      productForm: 'spotCfd',
      multiplier: 1,
      priceCurrency: 'JPY',
    });
    const c = m.candidates[0];
    expect(c && isAwaiting(c)).toBe(false);
    expect(selectedCandidates(m, new Set())).toHaveLength(1);
    // 仮の銘柄で組んだ本文と、足した後の本当の銘柄で組んだ本文は銘柄の ID だけが違う
    const real = { ...X, id: 'i-new' };
    const after = only(build([STOCK_EX1], { instruments: [real] }));
    expect({ ...after, instrumentId: '' }).toEqual({
      ...(c?.body as PendingTradeRecord),
      instrumentId: '',
    });
  });

  it('同じ名前の後の取引は同じ仮の銘柄に当たる・株の名前の末尾の数字を限月と読まない', () => {
    const name = '架空株Y2612';
    const rows = [
      ...STOCK_EX1.map((r) => ({ ...r, name, code: '1234' })),
      ...STOCK_EX8.map((r) => ({ ...r, name, code: '1234' })),
    ];
    const m = build([rows], { instruments: [] });
    expect(m.candidates).toHaveLength(2);
    expect(m.additions).toHaveLength(1);
    expect(m.additions[0]?.name).toBe(name);
    expect(m.candidates.every((c) => !('contractMonth' in c.body))).toBe(true);
  });

  it('乗数 100 だけ入れる → 乗数 100・JPY。価格の通貨だけ USD → 誤りなし・乗数 1', () => {
    const a = build([STOCK_EX1], { instruments: [] }).additions[0] as never;
    expect(readAddition(a, { multiplier: '100', priceCurrency: '' }, 'JPY')).toMatchObject({
      ready: true,
      multiplier: 100,
      priceCurrency: 'JPY',
    });
    expect(readAddition(a, { multiplier: '', priceCurrency: 'usd' }, 'JPY')).toMatchObject({
      ready: true,
      multiplier: 1,
      priceCurrency: 'USD',
      errors: {},
    });
  });
});

describe('口座の通貨（AC-19）', () => {
  it('例 #12: USD の口座 → 本文に明細の損益が無く手数料は空', () => {
    const usd = account('u', '口座 U', 10_000, 1, { currency: 'USD' });
    const body = only(build([STOCK_EX1], { accounts: [usd], accountId: 'u' }));
    expect(body).not.toHaveProperty('statementPnlYen');
    expect(body.fees).toEqual([]);
  });
});

describe('先物・オプションと混ぜる（AC-10・KEEP-3）', () => {
  it('AC-10: 先物の約定の履歴と株の約定履歴を一緒に読む → 読めなかったファイル 0・候補に両方', async () => {
    const fut = await readFillFile(picked('fut.csv', utf8(csvText(specRows(FUT_E1)))));
    const stock = await readFillFile(stockFile(stockCsv(STOCK_EX1)));
    expect(fut.kind).toBe('fills');
    expect(stock.kind).toBe('fills');
    if (fut.kind !== 'fills' || stock.kind !== 'fills') return;
    const both = buildImport({
      images: [{ rows: fut.rows }, { rows: stock.rows }],
      zone: 'jst',
      instruments: [...FILL_INSTRUMENTS, X],
      accounts: ACC,
      accountId: 'default',
      saved: [],
    });
    const futOnly = buildImport({
      images: [{ rows: fut.rows }],
      zone: 'jst',
      instruments: [...FILL_INSTRUMENTS, X],
      accounts: ACC,
      accountId: 'default',
      saved: [],
    });
    expect(both.candidates).toHaveLength(futOnly.candidates.length + 1);
    // 先物の本文は株の行と混ぜても同じ（時刻つき）
    const futBodies = both.candidates.filter((c) => c.instrumentId !== 'i-x').map((c) => c.body);
    expect(futBodies).toEqual(futOnly.candidates.map((c) => c.body));
    expect(futBodies.every((b) => b.exit.dateOnly === undefined)).toBe(true);
  });
});

describe('性質（損益の符号・L / S・数量の線形性・手数料）', () => {
  const gen = (i: number) => {
    // 種つきでない単純な格子: 向き × 利益 / 損失 × 手数料の書き方 × 数量
    const side = i % 2 === 0 ? 'L' : 'S';
    const win = Math.floor(i / 2) % 2 === 0;
    const feeText = ['-', '--', '0', '150'][Math.floor(i / 4) % 4] as string;
    const qty = 100 * (1 + (Math.floor(i / 16) % 5));
    return { side, win, feeText, qty };
  };
  it('格子の 80 通り: 事実から計算した損益の符号は 向き × 値動き・数量に比例、手数料は「-」「--」= 0', () => {
    for (let i = 0; i < 80; i++) {
      const { side, win, feeText, qty } = gen(i);
      const up = side === 'L' ? win : !win;
      const inPrice = 1000;
      const outPrice = up ? 1020 : 980;
      const rows: StockFill[] =
        side === 'L'
          ? [
              { day: '2026/11/02', kind: '信用新規買', qty, price: inPrice, fee: feeText },
              { day: '2026/11/05', kind: '信用返済売', qty, price: outPrice, fee: feeText },
            ]
          : [
              { day: '2026/11/02', kind: '信用新規売', qty, price: inPrice, fee: feeText },
              { day: '2026/11/05', kind: '信用返済買', qty, price: outPrice, fee: feeText },
            ];
      const m = build([rows]);
      const c = m.candidates[0];
      expect(c?.body.side).toBe(side);
      const fee = feeText === '150' ? 300 : 0;
      expect(c?.body.fees).toEqual([{ amountYen: fee }]);
      const gross = (side === 'L' ? outPrice - inPrice : inPrice - outPrice) * qty;
      // 明細の損益の無い行（この格子は受渡金額/決済損益が「--」）は事実から計算 = 手数料を含まない
      expect(c?.body).not.toHaveProperty('statementPnlYen');
      expect(c?.view.pnl).toBe(gross);
      expect(Math.sign(gross)).toBe(win ? 1 : -1);
    }
  });

  it('現引の道でも 事実の損益 = (決済 − イン) × 数量・手数料 = 3 行の和', () => {
    for (const qty of [100, 300, 1000]) {
      for (const [inP, outP] of [
        [1000, 1100],
        [1000, 900],
      ] as const) {
        const m = build([
          [
            { day: '2026/11/02', kind: '信用新規買', qty, price: inP, fee: '--' },
            { day: '2026/11/04', kind: '現引', qty, price: inP, fee: 30 },
            { day: '2026/11/09', kind: '株式現物売', qty, price: outP, fee: 70 },
          ],
        ]);
        expect(m.candidates[0]?.view.pnl).toBe((outP - inP) * qty);
        expect(m.candidates[0]?.body.fees).toEqual([{ amountYen: 100 }]);
      }
    }
  });
});
