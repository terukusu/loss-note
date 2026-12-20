// 約定の履歴の CSV から取り込む取引（ui/src/lib/fill-csv.ts・fill-csv-derivatives.ts・fill-import.ts。Issue #392 の AC-3〜AC-5・
// AC-7・AC-8・AC-12・AC-14 と例の表 #1〜#7・#11〜#13・#18・#20・#21）。値はすべて架空（銘柄 架空マイクロ先物・架空ミニ先物、
// 乗数 10 / 100、2027-01 の日本時間）
import { describe, expect, it } from 'vitest';
import type { InstrumentRecord } from '../../core/record';
import { readFillCsv, readFillFile } from '../../ui/src/lib/fill-csv';
import { buildImport, type ImportModel } from '../../ui/src/lib/fill-import';
import type { FillRow } from '../../ui/src/lib/fill-read';
import { account, defaultAccount } from './helpers/accounts';
import {
  CSV_HEADERS,
  type CsvFill,
  csvText,
  PREAMBLE,
  picked,
  sjis,
  utf8,
} from './helpers/fill-csv';

const HOUR = 3_600_000;
/** 日本時間の壁の時計 → epoch ms */
const jst = (y: number, mo: number, d: number, h: number, mi: number) =>
  Date.UTC(y, mo - 1, d, h, mi) - 9 * HOUR;

function inst(id: string, name: string, multiplier: number): InstrumentRecord {
  return {
    id,
    name,
    underlying: '架空指数',
    underlyingKind: 'index',
    productForm: 'future',
    priceCurrency: 'JPY',
    multiplier,
    quantityStep: 1,
    createdAt: 1,
    updatedAt: 1,
  };
}
const MICRO = inst('i-micro', '架空マイクロ先物', 10);
const MINI = inst('i-mini', '架空ミニ先物', 100);
const INSTRUMENTS = [MICRO, MINI];
const ACC = [defaultAccount(1_000_000)];
const MICRO_SYM = '架空マイクロ先物27年03月限';
const MINI_SYM = '架空ミニ先物27年03月限';

function rowsOf(text: string): FillRow[] {
  const r = readFillCsv(text);
  if (r.kind !== 'fills') throw new Error('約定の履歴の CSV として読めない');
  return r.rows;
}

function build(texts: readonly string[], over: Partial<Parameters<typeof buildImport>[0]> = {}) {
  return buildImport({
    images: texts.map((t) => ({ rows: rowsOf(t) })),
    zone: 'jst',
    instruments: INSTRUMENTS,
    accounts: ACC,
    accountId: 'default',
    saved: [],
    ...over,
  });
}
const skipOf = (m: ImportModel) => Object.fromEntries(m.skipped.map((s) => [s.kind, s.count]));

/** 例 #1: マイクロの先物 新規買 01/05 10:00 38,000 × 1 / 決済売 01/05 14:30 38,100 × 1 */
const EX1: readonly CsvFill[] = [
  {
    no: '200000000',
    at: '2027/01/05 10:00',
    symbol: MICRO_SYM,
    kind: '新規買',
    price: 38000,
    qty: 1,
    fee: 11,
    tax: 1,
  },
  {
    no: '200000001',
    at: '2027/01/05 14:30',
    symbol: MICRO_SYM,
    kind: '決済売',
    price: 38100,
    qty: 1,
    fee: 11,
    tax: 1,
    lotDay: '2027/01/05',
    lotPrice: 38000,
    lotFee: 11,
    lotTax: 1,
    pnl: 976,
  },
];
const EX1_TEXT = csvText(EX1);

describe('例 #1〜#3・#21（AC-3）', () => {
  it('#1: L 1 件・エントリー 38,000 × 1 @ 10:00・決済 38,100 @ 14:30・明細の損益 976・手数料 24・振り返り待ち・出どころ 明細', () => {
    const m = build([EX1_TEXT]);
    expect(m.skipped).toEqual([]);
    expect(m.needsZone).toBe(false);
    expect(m.candidates).toHaveLength(1);
    // 976 + 24 = 1,000 = (38,100 − 38,000) × 1 × 10。手数料 = 決済の 11 + 1 と 新規建の 11 + 1（新規の行の 12 は足さない）
    expect(m.candidates[0]?.body).toEqual({
      status: 'closed',
      source: 'statement',
      pendingReview: true,
      instrumentId: 'i-micro',
      side: 'L',
      contractMonth: '2027-03',
      lcBasis: 'chart',
      stopOrderPlaced: 'unanswered',
      entries: [{ price: 38000, quantity: 1, time: jst(2027, 1, 5, 10, 0) }],
      exit: {
        time: jst(2027, 1, 5, 14, 30),
        price: 38100,
        orderType: 'unknown',
        reason: 'other',
        gapSlip: 'unanswered',
      },
      statementPnlYen: 976,
      fees: [{ amountYen: 24 }],
    });
  });

  it('#2: ミニの先物 新規売 × 2 / 決済買 × 2 → S・数量 2・明細の損益 9,846・手数料 154', () => {
    const text = csvText([
      {
        at: '2027/01/06 09:30',
        symbol: MINI_SYM,
        kind: '新規売',
        price: 38200,
        qty: 2,
        fee: 70,
        tax: 7,
      },
      {
        at: '2027/01/06 11:00',
        symbol: MINI_SYM,
        kind: '決済買',
        price: 38150,
        qty: 2,
        fee: 70,
        tax: 7,
        lotDay: '2027/01/06',
        lotPrice: 38200,
        lotFee: 70,
        lotTax: 7,
        pnl: 9846,
      },
    ]);
    const c = build([text]).candidates;
    expect(c).toHaveLength(1);
    // 9,846 + 154 = 10,000 = (38,200 − 38,150) × 2 × 100
    expect(c[0]?.body).toMatchObject({
      instrumentId: 'i-mini',
      side: 'S',
      entries: [{ price: 38200, quantity: 2, time: jst(2027, 1, 6, 9, 30) }],
      exit: { price: 38150, time: jst(2027, 1, 6, 11, 0) },
      statementPnlYen: 9846,
      fees: [{ amountYen: 154 }],
    });
  });

  it('#3 夜間: 新規買 01/05 20:00（取引日 01/06）/ 決済売 01/06 01:00（新規建日 01/06）→ 1 件・エントリーは 01/05 11:00 UTC・時間帯の選択なし（AC-14）', () => {
    const text = csvText([
      {
        at: '2027/01/05 20:00',
        tradeDay: '2027/01/06',
        symbol: MICRO_SYM,
        kind: '新規買',
        price: 38000,
        qty: 1,
      },
      {
        at: '2027/01/06 01:00',
        tradeDay: '2027/01/06',
        symbol: MICRO_SYM,
        kind: '決済売',
        price: 38050,
        qty: 1,
        lotDay: '2027/01/06',
        lotPrice: 38000,
        pnl: 500,
      },
    ]);
    const m = build([text]);
    expect(m.needsZone).toBe(false);
    expect(m.candidates).toHaveLength(1);
    expect(m.candidates[0]?.body.entries[0]?.time).toBe(Date.UTC(2027, 0, 5, 11, 0));
    expect(m.candidates[0]?.body.exit.time).toBe(Date.UTC(2027, 0, 5, 16, 0));
  });

  it('#21: 数の欄が "38,000"（桁区切りつき・引用符つき）→ 38000 と読む', () => {
    const text = csvText(
      EX1.map((r) => ({
        ...r,
        price: Number(r.price).toLocaleString('en-US'),
        ...(r.lotPrice === undefined ? {} : { lotPrice: '38,000' }),
      })),
    );
    const rows = rowsOf(text);
    expect(rows.map((r) => r.price)).toEqual([38000, 38100]);
    expect(rows[1]?.csv?.lot?.price).toBe(38000);
    expect(build([text]).candidates[0]?.body).toEqual(build([EX1_TEXT]).candidates[0]?.body);
  });
});

describe('行の読み（R4）', () => {
  it('#1 の行: 向き・時刻・価格・数量・手数料の合計・決済損益・建玉・取引日・1 件にまとめる鍵', () => {
    const [o, c] = rowsOf(EX1_TEXT);
    expect(o).toMatchObject({
      symbol: MICRO_SYM,
      action: 'open',
      side: 'L',
      time: {
        written: '2027-01-05T10:00',
        timeZone: 'JST',
        jst: '2027-01-05T10:00',
        epochMs: jst(2027, 1, 5, 10, 0),
      },
      price: 38000,
      quantity: 1,
      feesTotal: 12,
      pnl: null,
      pnlCurrency: 'JPY',
      orderType: 'unknown',
      form: 'fill',
    });
    expect(o?.csv).toMatchObject({ tradeDay: '2027-01-05', lot: null, bundle: null });
    expect(c).toMatchObject({ action: 'close', side: 'L', feesTotal: 12, pnl: 976 });
    expect(c?.csv?.lot).toEqual({ day: '2027-01-05', price: 38000, fee: 12 });
    expect(JSON.parse(c?.csv?.bundle ?? 'null')).toEqual([
      '200000001',
      '2027/01/05 14:30',
      MICRO_SYM,
      '決済売',
      '38100',
    ]);
  });

  it('「--」と空は値なし・「-」は負・暦に無い日時は時刻なし・新規売 / 決済買 は S', () => {
    const text = csvText([
      {
        at: '2027/02/30 10:00',
        symbol: MICRO_SYM,
        kind: '新規売',
        price: 38000,
        qty: 1,
        fee: null,
        tax: 1,
      },
      {
        at: '2027/01/05 14:30',
        symbol: MICRO_SYM,
        kind: '決済買',
        price: 38100,
        qty: 1,
        fee: '',
        lotDay: null,
        lotPrice: 38000,
        lotFee: 1,
        lotTax: null,
        pnl: '-1,024',
      },
    ]);
    const [o, c] = rowsOf(text);
    expect(o?.time).toBeNull();
    expect(o?.side).toBe('S');
    expect(o?.feesTotal).toBeNull();
    expect(c?.side).toBe('S');
    expect(c?.feesTotal).toBeNull();
    expect(c?.pnl).toBe(-1024);
    expect(c?.csv?.lot).toEqual({ day: null, price: 38000, fee: null });
  });

  it('PR-1 の間: オプションの行は取り込まない理由「オプションの約定」に行で数え、取引は取り込める', () => {
    const opt = (kind: string, at: string, price: number): CsvFill => ({
      at,
      symbol: '架空ＯＰ27年01月限プット36,000円',
      kind,
      price,
      qty: 1,
      lotDay: '2026/12/01',
      lotPrice: 120,
      pnl: -70_000,
    });
    const text = csvText([
      ...EX1,
      opt('新規買', '2026/12/01 10:00', 120),
      opt('決済売', '2026/12/04 10:00', 50),
    ]);
    const m = build([text]);
    expect(m.candidates).toHaveLength(1);
    expect(m.positions).toEqual([]);
    expect(skipOf(m)).toEqual({ optionCsv: 2 });
  });
});

describe('建玉の指定で当てる（AC-4・例 #4・#6・#7）', () => {
  const open = (at: string, price: number): CsvFill => ({
    at,
    symbol: MICRO_SYM,
    kind: '新規買',
    price,
    qty: 1,
  });
  const close = (at: string, qty: number, lotPrice: number, lotDay = '2027/01/05'): CsvFill => ({
    at,
    symbol: MICRO_SYM,
    kind: '決済売',
    price: 38100,
    qty,
    lotDay,
    lotPrice,
    pnl: 100,
  });

  it('#4: 新規建単価 38050 の決済は 11:00 の新規に当たる・10:00 の新規は保有中 1 件', () => {
    const m = build([
      csvText([
        open('2027/01/05 10:00', 38000),
        open('2027/01/05 11:00', 38050),
        close('2027/01/05 13:00', 1, 38050),
      ]),
    ]);
    expect(m.candidates.map((c) => c.body.entries)).toEqual([
      [{ price: 38050, quantity: 1, time: jst(2027, 1, 5, 11, 0) }],
    ]);
    expect(skipOf(m)).toEqual({ held: 1 });
  });

  it('#6: 新規建単価・新規建日に当たる新規が無い → 新規の約定が見つからない決済 1 件・ほかは取り込める', () => {
    const m = build([csvText([...EX1, close('2027/01/05 15:00', 1, 37000)])]);
    expect(m.candidates).toHaveLength(1);
    expect(skipOf(m)).toEqual({ orphanClose: 1 });
  });

  it('#7: 決済 × 2 に当たる新規が × 1 → 決済は行ごと見つからない決済・新規は保有中', () => {
    const m = build([
      csvText([open('2027/01/05 10:00', 38000), close('2027/01/05 13:00', 2, 38000)]),
    ]);
    expect(m.candidates).toEqual([]);
    expect(skipOf(m)).toEqual({ held: 1, orphanClose: 1 });
  });
});

describe('1 件にまとめる（AC-5・例 #5）', () => {
  it('#5: 同じ約定番号・同じ時刻・同じ価格の決済売 2 行（新規建単価 38000 と 38050）→ 1 件・エントリー 2・損益 1,452・手数料 48', () => {
    const lot = (lotPrice: number, pnl: number): CsvFill => ({
      no: '300000001',
      at: '2027/01/06 10:00',
      symbol: MICRO_SYM,
      kind: '決済売',
      price: 38100,
      qty: 1,
      fee: 11,
      tax: 1,
      lotDay: '2027/01/05',
      lotPrice,
      lotFee: 11,
      lotTax: 1,
      pnl,
    });
    const text = csvText([
      lot(38050, 476),
      lot(38000, 976),
      {
        at: '2027/01/05 11:00',
        symbol: MICRO_SYM,
        kind: '新規買',
        price: 38050,
        qty: 1,
        fee: 11,
        tax: 1,
      },
      {
        at: '2027/01/05 10:00',
        symbol: MICRO_SYM,
        kind: '新規買',
        price: 38000,
        qty: 1,
        fee: 11,
        tax: 1,
      },
    ]);
    const m = build([text]);
    expect(m.skipped).toEqual([]);
    expect(m.candidates).toHaveLength(1);
    const c = m.candidates[0];
    expect(c?.body.entries).toEqual([
      { price: 38000, quantity: 1, time: jst(2027, 1, 5, 10, 0) },
      { price: 38050, quantity: 1, time: jst(2027, 1, 5, 11, 0) },
    ]);
    expect(c?.body.statementPnlYen).toBe(1452);
    expect(c?.body.fees).toEqual([{ amountYen: 48 }]);
    expect(c?.view.quantity).toBe(2);
    expect(c?.view.entryCount).toBe(2);
    // 決済の行の 1 行目（CSV の並びで先の行）の ID
    expect(c?.id).toBe('fill-0-0');
  });

  it('まとめた取引の行の 1 つの損益・手数料が値なしなら入れない', () => {
    const lot = (lotPrice: number, pnl: number | null, fee: number | null): CsvFill => ({
      no: '300000002',
      at: '2027/01/06 10:00',
      symbol: MICRO_SYM,
      kind: '決済売',
      price: 38100,
      qty: 1,
      fee,
      lotDay: '2027/01/05',
      lotPrice,
      pnl,
    });
    const text = csvText([
      { at: '2027/01/05 10:00', symbol: MICRO_SYM, kind: '新規買', price: 38000, qty: 1 },
      { at: '2027/01/05 11:00', symbol: MICRO_SYM, kind: '新規買', price: 38050, qty: 1 },
      lot(38000, 976, 12),
      lot(38050, null, null),
    ]);
    const c = build([text]).candidates[0];
    expect(c?.body.entries).toHaveLength(2);
    expect(c?.body).not.toHaveProperty('statementPnlYen');
    expect(c?.body.fees).toEqual([]);
  });

  it('束の 1 行でも新規が見つからなければ束ごと取り込まない（新規の約定が見つからない決済 1 件）・新規を足して選び直すと 1 件', () => {
    const lot = (lotPrice: number): CsvFill => ({
      no: '300000003',
      at: '2027/01/06 10:00',
      symbol: MICRO_SYM,
      kind: '決済売',
      price: 38100,
      qty: 1,
      lotDay: '2027/01/05',
      lotPrice,
      pnl: 100,
    });
    const text = csvText([
      { at: '2027/01/05 10:00', symbol: MICRO_SYM, kind: '新規買', price: 38000, qty: 1 },
      lot(38000),
      lot(37000),
    ]);
    const m = build([text]);
    expect(m.candidates).toHaveLength(0);
    expect(skipOf(m)).toEqual({ orphanClose: 1 });
    // 新規を含む CSV を選び直すと、束の全部の行で 1 件（前に一部だけで保存した取引と重ならない）
    const full = build([
      csvText([
        { at: '2027/01/05 09:00', symbol: MICRO_SYM, kind: '新規買', price: 37000, qty: 1 },
        { at: '2027/01/05 10:00', symbol: MICRO_SYM, kind: '新規買', price: 38000, qty: 1 },
        lot(38000),
        lot(37000),
      ]),
    ]);
    expect(full.candidates).toHaveLength(1);
    expect(full.candidates[0]?.body.entries).toHaveLength(2);
    expect(skipOf(full)).toEqual({});
  });
});

describe('組めない行（AC-7）', () => {
  it('#11: 取引の値が「現引」の行 → 新規か決済か読めない行 1 行', () => {
    const m = build([
      csvText([
        ...EX1,
        { at: '2027/01/05 15:00', symbol: MICRO_SYM, kind: '現引', price: 38000, qty: 1 },
      ]),
    ]);
    expect(m.candidates).toHaveLength(1);
    expect(skipOf(m)).toEqual({ unreadableAction: 1 });
  });
});

describe('文字コードと見出しの位置・列の順（AC-8・例 #12・#13）', () => {
  const base = build([EX1_TEXT]);

  it('#12: CP932・UTF-8（BOM あり）・UTF-8（BOM なし）で同じ結果', async () => {
    for (const bytes of [sjis(EX1_TEXT), utf8(EX1_TEXT, true), utf8(EX1_TEXT)]) {
      const r = await readFillFile(picked('fills.csv', bytes));
      expect(r.kind).toBe('fills');
      if (r.kind !== 'fills') continue;
      const m = buildImport({
        images: [{ rows: r.rows }],
        zone: 'jst',
        instruments: INSTRUMENTS,
        accounts: ACC,
        accountId: 'default',
        saved: [],
      });
      expect(m).toEqual(base);
    }
  });

  it('#13: 列の順を入れ替え・条件の行を 3 行・末尾に知らない列 → 同じ結果（行の鍵も同じ）', () => {
    const shuffled = [...CSV_HEADERS].reverse();
    const variants = [
      csvText(EX1, { headers: shuffled }),
      csvText(EX1, { preamble: PREAMBLE.slice(0, 3) }),
      csvText(EX1, { extra: { name: '備考', value: 'x' } }),
      csvText(EX1, { trailingEmpty: false, newline: '\r\n' }),
    ];
    const keys = rowsOf(EX1_TEXT).map((r) => r.csv?.rowKey);
    for (const t of variants) {
      expect(build([t])).toEqual(base);
      expect(rowsOf(t).map((r) => r.csv?.rowKey)).toEqual(keys);
    }
  });

  it('#14 の形: 見出しに「新規建単価」が無い CSV は読めない・見出しだけの CSV は 0 行', () => {
    const lacking = csvText(EX1, { headers: CSV_HEADERS.filter((h) => h !== '新規建単価') });
    expect(readFillCsv(lacking).kind).toBe('notFillCsv');
    // 取引日も必須（新規の行を決済の行の新規建日に当てるのに要る。無いとすべての決済が「新規の約定が見つからない決済」になる。N3）
    const noDay = csvText(EX1, { headers: CSV_HEADERS.filter((h) => h !== '取引日') });
    expect(readFillCsv(noDay).kind).toBe('notFillCsv');
    expect(readFillCsv(csvText([]))).toEqual({
      kind: 'fills',
      format: 'derivativesFills',
      rows: [],
    });
  });
});

describe('重なり（AC-12・例 #18）と口座の通貨（例 #20）', () => {
  it('#18: #1 の CSV を 1 回に 2 つ → 取引 1 件', () => {
    const m = build([EX1_TEXT, EX1_TEXT]);
    expect(m.candidates).toHaveLength(1);
    expect(m.skipped).toEqual([]);
  });

  it('同じ CSV の中の同じ 2 行は 2 行のまま（CSV ごとの数の最大）', () => {
    const twice = csvText([EX1[0] as CsvFill, EX1[0] as CsvFill]);
    const m = build([twice, EX1_TEXT]);
    // 新規 2 行・決済 1 行 → 取引 1 件と保有中 1 件
    expect(m.candidates).toHaveLength(1);
    expect(skipOf(m)).toEqual({ held: 1 });
  });

  it('#20: USD の口座 → 取引 1 件・明細の損益と手数料は入れない', () => {
    const usd = account('acc-usd', '口座 USD', 10_000, 1, { currency: 'USD' });
    const m = build([EX1_TEXT], { accounts: [usd], accountId: 'acc-usd' });
    expect(m.candidates).toHaveLength(1);
    expect(m.candidates[0]?.body).not.toHaveProperty('statementPnlYen');
    expect(m.candidates[0]?.body.fees).toEqual([]);
  });
});
