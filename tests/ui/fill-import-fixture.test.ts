// 約定の履歴から取り込む画面（#364・設計書 C107）が作る作成の本文の、共有の合成の fixture `tests/fixtures/records/fill-import.json`。
// 値・名前はすべて架空（円の口座・乗数 1）。buildImport（ui/src/lib/fill-import.ts）が組む本文をそのまま書き、API のテスト
// （api/tests/test_fill_import_fixture.py）が本物の API に通す（201・読み戻すと振り返り待ち・出どころ「明細」・答えの欄なし・
// 範囲の一覧・ほかの利用者の銘柄 / 口座は 400）。オプションのポジション（#377・C109）の本文は options（向き・原資産の価格なし）。
// 約定の履歴の CSV（#392）から組む本文は csv（例 #1・#2・#5 の形。手数料は決済の行の 4 つ・建玉ごとの行を 1 件にまとめる）と
// csvOptions（例 #8・#9 の形のオプションのポジション。建玉の指定で足に組む・満期で消えた足の手数料は新規の行の分）。
// 本文の形が変わったら `UPDATE_FIXTURES=1 npx vitest run tests/ui/fill-import-fixture.test.ts` で書き直し、
// `npx biome format --write tests/fixtures/records/fill-import.json` で整える
import { describe, expect, it } from 'vitest';
import { ANSWER_KEYS, type InstrumentBody } from '../../core/record';
import { readFillCsv } from '../../ui/src/lib/fill-csv';
import { buildImport } from '../../ui/src/lib/fill-import';
import { account, defaultAccount } from './helpers/accounts';
import { type CsvFill, csvText } from './helpers/fill-csv';
import {
  E1,
  E2,
  FILL_INSTRUMENTS,
  type FillSpec,
  fill,
  OPT_E1,
  OPT_INSTRUMENTS,
  type OptSpec,
  optSpec,
} from './helpers/fill-rows';

const node = (
  globalThis as unknown as {
    process: {
      env: Record<string, string | undefined>;
      getBuiltinModule(id: 'node:fs'): {
        readFileSync(p: URL, enc: 'utf8'): string;
        writeFileSync(p: URL, data: string): void;
      };
    };
  }
).process;
const fs = node.getBuiltinModule('node:fs');
const FIXTURE = new URL('../fixtures/records/fill-import.json', import.meta.url);

/** API が決める ID の印（テストが足した銘柄・口座の ID に置き換える） */
const IID: Record<string, string> = {
  'i-a': 'INSTRUMENT_A',
  'i-b': 'INSTRUMENT_B',
  'i-xyzop': 'INSTRUMENT_OPT',
};
const ACCOUNT_B = 'ACCOUNT_B';

const instrumentBody = (name: string): InstrumentBody => {
  const i = OPT_INSTRUMENTS.find((x) => x.name === name);
  if (!i) throw new Error(name);
  return {
    name: i.name,
    ...(i.underlying === undefined ? {} : { underlying: i.underlying }),
    underlyingKind: i.underlyingKind,
    productForm: i.productForm,
    priceCurrency: i.priceCurrency,
    multiplier: i.multiplier,
    quantityStep: i.quantityStep,
  };
};

const E4: readonly FillSpec[] = [
  { kind: 'openBuy', at: '09:00', price: 100, qty: 1, fee: 2 },
  { kind: 'openBuy', at: '09:30', price: 98, qty: 1, fee: 2 },
  { kind: 'closeSell', at: '10:00', price: 101, qty: 2, pnl: 4, fee: 4, orderType: 'stop' },
];

function bodies(specs: readonly FillSpec[], twoAccounts = false) {
  const accounts = twoAccounts
    ? [defaultAccount(1_000_000), account('acc-b', '口座 B', 3_000_000, 2)]
    : [defaultAccount(1_000_000)];
  const m = buildImport({
    images: [{ rows: specs.map(fill) }],
    zone: 'jst',
    instruments: FILL_INSTRUMENTS,
    accounts,
    accountId: twoAccounts ? 'acc-b' : 'default',
    saved: [],
  });
  expect(m.skipped).toEqual([]);
  return m.candidates.map((c) => {
    const b = { ...c.body, instrumentId: IID[c.body.instrumentId] ?? c.body.instrumentId };
    return b.accountId === 'acc-b' ? { ...b, accountId: ACCOUNT_B } : b;
  });
}

/** 範囲の終わりを 2027-01-15 にする先物の行（取引 1 件。本文の外） */
const RANGE_0115: readonly FillSpec[] = [
  { kind: 'openBuy', at: '09:00', date: '2027-01-15', price: 100, qty: 1 },
  { kind: 'closeSell', at: '10:00', date: '2027-01-15', price: 101, qty: 1 },
];

/** オプションのポジションの本文（#377 の AC-7）。E1 = 決済した足 2 本、E7 = 満期で消えた売り、E8 = 満期で消えた買い + 決済した売り */
function positionBodies(specs: readonly OptSpec[], extra: readonly FillSpec[] = []) {
  const m = buildImport({
    images: [{ rows: [...specs.map(optSpec), ...extra].map(fill) }],
    zone: 'jst',
    instruments: OPT_INSTRUMENTS,
    accounts: [defaultAccount(1_000_000)],
    accountId: 'default',
    saved: [],
  });
  expect(m.skipped).toEqual([]);
  return m.positions.map((c) => ({
    ...c.body,
    instrumentId: IID[c.body.instrumentId] ?? c.body.instrumentId,
  }));
}

/** 約定の履歴の CSV の行 → 取引の本文（#392。銘柄は 先物A・先物B = 乗数 1） */
function csvBodies(rows: readonly CsvFill[]) {
  const read = readFillCsv(csvText(rows));
  if (read.kind !== 'fills') throw new Error('CSV');
  const m = buildImport({
    images: [{ rows: read.rows }],
    zone: 'jst',
    instruments: FILL_INSTRUMENTS,
    accounts: [defaultAccount(1_000_000)],
    accountId: 'default',
    saved: [],
  });
  expect(m.skipped).toEqual([]);
  return m.candidates.map((c) => ({
    ...c.body,
    instrumentId: IID[c.body.instrumentId] ?? c.body.instrumentId,
  }));
}

/** 約定の履歴の CSV のオプションの行 → ポジションの本文（#392 の PR-2。銘柄 XYZオプション = 乗数 1,000） */
function csvPositionBodies(rows: readonly CsvFill[]) {
  const read = readFillCsv(csvText(rows));
  if (read.kind !== 'fills') throw new Error('CSV');
  const m = buildImport({
    images: [{ rows: read.rows }],
    zone: 'jst',
    instruments: OPT_INSTRUMENTS,
    accounts: [defaultAccount(1_000_000)],
    accountId: 'default',
    saved: [],
  });
  expect(m.skipped).toEqual([]);
  return m.positions.map((c) => ({
    ...c.body,
    instrumentId: IID[c.body.instrumentId] ?? c.body.instrumentId,
  }));
}

const XYZ_P = 'XYZＯＰ27年01月限プット36,000円';
const XYZ_C = 'XYZＯＰ27年01月限コール40,000円';
/** 例 #8（決済した足 1 本・手数料 880）と #9（満期で消えた売り・手数料 55。範囲の終わりは 01/12 の先物の行） */
const CSV_OPTION_ROWS: readonly CsvFill[] = [
  { at: '2026/12/01 10:00', symbol: XYZ_P, kind: '新規買', price: 120, qty: 2, fee: 400, tax: 40 },
  {
    at: '2026/12/04 10:00',
    symbol: XYZ_P,
    kind: '決済売',
    price: 50,
    qty: 2,
    fee: 400,
    tax: 40,
    lotDay: '2026/12/01',
    lotPrice: 120,
    lotFee: 400,
    lotTax: 40,
    pnl: -140_880,
  },
  { at: '2027/01/04 10:00', symbol: XYZ_C, kind: '新規売', price: 30, qty: 1, fee: 50, tax: 5 },
  { at: '2027/01/12 10:00', symbol: '先物A', kind: '新規買', price: 380, qty: 1, fee: 11, tax: 1 },
  {
    at: '2027/01/12 14:30',
    symbol: '先物A',
    kind: '決済売',
    price: 381,
    qty: 1,
    fee: 11,
    tax: 1,
    lotDay: '2027/01/12',
    lotPrice: 380,
    lotFee: 11,
    lotTax: 1,
    pnl: -23,
  },
];

const csvClose = (
  o: Pick<CsvFill, 'at' | 'symbol' | 'kind' | 'price' | 'qty' | 'lotDay' | 'lotPrice' | 'pnl'> &
    Partial<CsvFill>,
): CsvFill => ({ fee: 11, tax: 1, lotFee: 11, lotTax: 1, ...o });

/** 例 #1（L・手数料 24）・#2（S・数量 2）・#5（建玉ごとの 2 行を 1 件に。エントリー 2 つ）の形 */
const CSV_ROWS: readonly CsvFill[] = [
  { at: '2027/01/05 10:00', symbol: '先物A', kind: '新規買', price: 380, qty: 1, fee: 11, tax: 1 },
  csvClose({
    at: '2027/01/05 14:30',
    symbol: '先物A',
    kind: '決済売',
    price: 381,
    qty: 1,
    lotDay: '2027/01/05',
    lotPrice: 380,
    pnl: -23,
  }),
  { at: '2027/01/06 09:30', symbol: '先物B', kind: '新規売', price: 200, qty: 2, fee: 70, tax: 7 },
  csvClose({
    at: '2027/01/06 11:00',
    symbol: '先物B',
    kind: '決済買',
    price: 198,
    qty: 2,
    fee: 70,
    tax: 7,
    lotDay: '2027/01/06',
    lotPrice: 200,
    lotFee: 70,
    lotTax: 7,
    pnl: -150,
  }),
  { at: '2027/01/07 10:00', symbol: '先物A', kind: '新規買', price: 380, qty: 1, fee: 11, tax: 1 },
  {
    at: '2027/01/07 11:00',
    symbol: '先物A',
    kind: '新規買',
    price: 380.5,
    qty: 1,
    fee: 11,
    tax: 1,
  },
  ...[380, 380.5].map((lotPrice) =>
    csvClose({
      no: '400000001',
      at: '2027/01/08 10:00',
      symbol: '先物A',
      kind: '決済売',
      price: 381,
      qty: 1,
      lotDay: '2027/01/07',
      lotPrice,
      pnl: lotPrice === 380 ? -23 : -23.5,
    }),
  ),
];

function build() {
  return {
    settings: { capitalYen: 1_000_000, riskTolerancePct: 1, performanceUnit: 'R' },
    instruments: {
      INSTRUMENT_A: instrumentBody('先物A'),
      INSTRUMENT_B: instrumentBody('先物B'),
      INSTRUMENT_OPT: instrumentBody('XYZオプション'),
    },
    accountB: { name: '口座 B', capitalYen: 3_000_000, riskTolerancePct: 2 },
    // E24: E1・E2 を取り込む（2 件とも振り返り待ち）
    e24: bodies([...E1, ...E2]),
    // E4: エントリー 2 つ・逆指値の決済・手数料と明細の損益
    e4: bodies(E4),
    // E25: 口座 B を選んで E1 を取り込む
    e25: bodies(E1, true),
    // #392: 約定の履歴の CSV（例 #1・#2・#5 の形）
    csv: csvBodies(CSV_ROWS),
    // #392 の PR-2: 約定の履歴の CSV のオプションの行（例 #8・#9 の形）
    csvOptions: csvPositionBodies(CSV_OPTION_ROWS),
    // #377: オプションのポジション（振り返り待ち・向きと原資産の価格なし）
    options: [
      ...positionBodies(OPT_E1),
      ...positionBodies(
        [{ at: '2026-12-20 10:00', kind: 'openSell', strike: 34000, qty: 1, price: 50, fee: 200 }],
        RANGE_0115,
      ),
      ...positionBodies(
        [
          { at: '2026-12-20 10:00', kind: 'openBuy', strike: 34000, qty: 1, price: 30 },
          { at: '2026-12-20 10:00', kind: 'openSell', strike: 35000, qty: 1, price: 70 },
          {
            at: '2027-01-05 10:00',
            kind: 'closeBuy',
            strike: 35000,
            qty: 1,
            price: 20,
            pnl: 50_000,
          },
        ],
        RANGE_0115,
      ),
    ],
  };
}

describe('fill-import.json（#364）', () => {
  it('本文は振り返り待ち・出どころ「明細」・答えの欄なし（AC-8・AC-15 の本文）', () => {
    const built = build();
    for (const b of [...built.e24, ...built.e4, ...built.e25]) {
      expect(b.pendingReview).toBe(true);
      expect(b.source).toBe('statement');
      for (const k of ANSWER_KEYS) expect(b).not.toHaveProperty(k);
    }
    expect(built.e24).toHaveLength(2);
    expect(built.e4[0]?.entries).toHaveLength(2);
    expect(built.e25[0]?.accountId).toBe(ACCOUNT_B);
    expect(built.options).toHaveLength(3);
    for (const b of built.options) {
      expect(b.pendingReview).toBe(true);
      expect(b).not.toHaveProperty('side');
      expect(b.entries[0]).not.toHaveProperty('price');
      expect(b.exit).not.toHaveProperty('price');
      for (const k of ANSWER_KEYS) expect(b).not.toHaveProperty(k);
    }
    expect(built.options.map((b) => b.exit.orderType)).toEqual(['limit', 'expiry', 'limit']);
    // #392: CSV の本文は 3 件（3 件目は建玉ごとの 2 行をまとめたエントリー 2 つ）・注文の種類は分からない・手数料は 4 つの和
    expect(built.csv.map((b) => [b.side, b.entries.length, b.fees])).toEqual([
      ['L', 1, [{ amountYen: 24 }]],
      ['S', 1, [{ amountYen: 154 }]],
      ['L', 2, [{ amountYen: 48 }]],
    ]);
    expect(built.csv[2]?.statementPnlYen).toBe(-46.5);
    for (const b of built.csv) {
      expect(b.pendingReview).toBe(true);
      expect(b.source).toBe('statement');
      expect(b.exit.orderType).toBe('unknown');
      for (const k of ANSWER_KEYS) expect(b).not.toHaveProperty(k);
    }
    // #392 の PR-2: CSV のオプションのポジション 2 件（決済した足・満期で消えた足）。向きと原資産の価格なし
    expect(
      built.csvOptions.map((b) => [b.legs?.map((l) => l.exit.kind), b.exit.orderType, b.fees]),
    ).toEqual([
      [['closed'], 'unknown', [{ amountYen: 880 }]],
      [['expired'], 'expiry', [{ amountYen: 55 }]],
    ]);
    expect(built.csvOptions[0]?.statementPnlYen).toBe(-140_880);
    for (const b of built.csvOptions) {
      expect(b.pendingReview).toBe(true);
      expect(b).not.toHaveProperty('side');
      expect(b.entries[0]).not.toHaveProperty('price');
      expect(b.exit).not.toHaveProperty('price');
      for (const k of ANSWER_KEYS) expect(b).not.toHaveProperty(k);
    }
    const json = `${JSON.stringify(built, null, 2)}\n`;
    if (node.env.UPDATE_FIXTURES === '1') fs.writeFileSync(FIXTURE, json);
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(JSON.parse(json));
  });
});
