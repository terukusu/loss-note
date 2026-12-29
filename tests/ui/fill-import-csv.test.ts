// 約定の履歴の CSV から取り込む取引（ui/src/lib/fill-csv.ts・fill-csv-derivatives.ts・fill-import.ts。Issue #392 の AC-3〜AC-5・
// AC-6・AC-7・AC-8・AC-12・AC-14 と例の表 #1〜#13・#18・#20・#21）。値はすべて架空（銘柄 架空マイクロ先物・架空ミニ先物、
// 乗数 10 / 100、オプション 架空指数オプション 乗数 1,000、2026-12〜2027-01 の日本時間）
import { describe, expect, it } from 'vitest';
import { sqEndOf } from '../../core/contract-month';
import { positionNetYen, positionPnlYen } from '../../core/option';
import { type InstrumentRecord, type TradeRecord, toTradeInput } from '../../core/record';
import { readFillCsv, readFillFile } from '../../ui/src/lib/fill-csv';
import { isOptionName, optionOfName } from '../../ui/src/lib/fill-csv-derivatives';
import { buildImport, type ImportModel } from '../../ui/src/lib/fill-import';
import type { FillRow } from '../../ui/src/lib/fill-read';
import { snapshotOf } from '../../ui/src/lib/record-form';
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
});

describe('オプションの行（AC-6・AC-7 の #10・例 #8〜#10）', () => {
  /** 原資産の名前 架空指数ＯＰ（一覧の 架空指数オプション に当たる）・乗数 1,000 */
  const OPT: InstrumentRecord = {
    ...inst('i-op', '架空指数オプション', 1000),
    productForm: 'option',
  };
  const buildOpt = (
    texts: readonly string[],
    over: Partial<Parameters<typeof buildImport>[0]> = {},
  ) => build(texts, { instruments: [...INSTRUMENTS, OPT], ...over });
  const P36 = '架空指数ＯＰ27年01月限プット36,000円';
  const C40 = '架空指数ＯＰ27年01月限コール40,000円';
  /** 範囲の終わりを 2027-01 の SQ の日（01/08）の 9 時より後にする先物の 1 件（01/12） */
  const AFTER_SQ: readonly CsvFill[] = [
    {
      at: '2027/01/12 10:00',
      symbol: MICRO_SYM,
      kind: '新規買',
      price: 38000,
      qty: 1,
      fee: 11,
      tax: 1,
    },
    {
      at: '2027/01/12 14:30',
      symbol: MICRO_SYM,
      kind: '決済売',
      price: 38100,
      qty: 1,
      fee: 11,
      tax: 1,
      lotDay: '2027/01/12',
      lotPrice: 38000,
      lotFee: 11,
      lotTax: 1,
      pnl: 976,
    },
  ];

  it('名前の読み（R5）: いつも NFKC して原資産・限月 20NN-MM・P / C・行使価格（「,」を外す）。読めない欄は null・4 桁の年は読めない', () => {
    expect(optionOfName(P36)).toEqual({
      underlying: '架空指数OP',
      expiry: '2027-01',
      expiryYearInferred: false,
      putCall: 'put',
      strike: 36000,
    });
    expect(optionOfName('架空指数ＯＰ２７年０３月限コール４０，５００円')).toEqual({
      underlying: '架空指数OP',
      expiry: '2027-03',
      expiryYearInferred: false,
      putCall: 'call',
      strike: 40500,
    });
    // 月が 1〜12 の外 → 限月なし・行使価格 0 → 行使価格なし・形に合わない → すべてなし
    // 半角の数字と全角の「，」・半角カナ → 直して読む（原資産の書き方も全角の名前と同じ）
    expect(optionOfName('架空指数ＯＰ27年01月限プット36，000円')).toEqual(optionOfName(P36));
    expect(optionOfName('架空指数ＯＰ27年01月限ﾌﾟｯﾄ36,000円')).toEqual(optionOfName(P36));
    expect(isOptionName('架空指数ＯＰ27年01月限ﾌﾟｯﾄ36,000円')).toBe(true);
    // 4 桁の年は原資産を切らずに形に合わない（すべてなし = 読めない行）
    expect(optionOfName('架空指数ＯＰ2027年01月限プット36,000円').underlying).toBeNull();
    expect(optionOfName('架空指数ＯＰ2027年01月限プット36,000円').expiry).toBeNull();
    expect(optionOfName('架空指数ＯＰ27年13月限プット36,000円').expiry).toBeNull();
    expect(optionOfName('架空指数ＯＰ27年01月限プット0円').strike).toBeNull();
    expect(optionOfName('架空指数ＯＰ プット')).toEqual({
      underlying: null,
      expiry: null,
      expiryYearInferred: false,
      putCall: null,
      strike: null,
    });
    // 行の形: オプションの行（価格 0 を受ける）・1 件にまとめる鍵は持たない・決済の行は指す建玉を持つ
    const [o, c] = rowsOf(
      csvText([
        { at: '2026/12/01 10:00', symbol: P36, kind: '新規買', price: 0, qty: 2 },
        {
          at: '2026/12/04 10:00',
          symbol: P36,
          kind: '決済売',
          price: 50,
          qty: 2,
          lotDay: '2026/12/01',
          lotPrice: 0,
          pnl: 100_000,
        },
      ]),
    );
    expect(o?.form).toBe('option');
    expect(o?.price).toBe(0);
    expect(o?.option?.strike).toBe(36000);
    expect(c?.csv?.bundle).toBeNull();
    expect(c?.csv?.lot).toEqual({ day: '2026-12-01', price: 0, fee: 0 });
  });

  it('#8: 新規買 12/01 120 × 2 / 決済売 12/04 50 × 2 → ポジション 1 件・足 1 本「買い 2 · P 36,000 · 2027-01」・建値 120 → 50・明細の損益 −140,880・手数料 880・向きと原資産の価格なし', () => {
    const m = buildOpt([
      csvText([
        {
          at: '2026/12/01 10:00',
          symbol: P36,
          kind: '新規買',
          price: 120,
          qty: 2,
          fee: 400,
          tax: 40,
        },
        {
          at: '2026/12/04 10:00',
          symbol: P36,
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
      ]),
    ]);
    expect(m.skipped).toEqual([]);
    expect(m.candidates).toEqual([]);
    expect(m.positions).toHaveLength(1);
    const p = m.positions[0];
    // (50 − 120) × 2 × 1,000 = −140,000、手数料 = 決済の 400 + 40 と 新規建の 400 + 40 = 880（新規の行の 440 は足さない）、
    // 明細の損益 −140,880 = −140,000 − 880
    expect(p?.body).toEqual({
      status: 'closed',
      source: 'statement',
      pendingReview: true,
      instrumentId: 'i-op',
      lcBasis: 'chart',
      stopOrderPlaced: 'unanswered',
      entries: [{ quantity: 1, time: jst(2026, 12, 1, 10, 0) }],
      exit: {
        time: jst(2026, 12, 4, 10, 0),
        orderType: 'unknown',
        reason: 'other',
        gapSlip: 'unanswered',
      },
      statementPnlYen: -140_880,
      fees: [{ amountYen: 880 }],
      legs: [
        {
          id: 'l1',
          optionType: 'P',
          contractMonth: '2027-01',
          strike: 36000,
          side: 'buy',
          quantity: 2,
          entry: { price: 120, time: jst(2026, 12, 1, 10, 0) },
          exit: { price: 50, time: jst(2026, 12, 4, 10, 0), kind: 'closed' },
        },
      ],
    });
    expect(p?.body).not.toHaveProperty('side');
    expect(p?.body.entries[0]).not.toHaveProperty('price');
    expect(p?.body.exit).not.toHaveProperty('price');
    expect(p?.view.name).toBe('架空指数オプション');
    expect(m.needsZone).toBe(false);
  });

  it('#9: 新規売 01/04 30 × 1（手数料 50・消費税 5）・決済の行なし・範囲の終わりが SQ の日の 9 時より後 → 足 1 本 満期で消滅（決済値 0）・手数料 55', () => {
    const m = buildOpt([
      csvText([
        { at: '2027/01/04 10:00', symbol: C40, kind: '新規売', price: 30, qty: 1, fee: 50, tax: 5 },
        ...AFTER_SQ,
      ]),
    ]);
    expect(m.skipped).toEqual([]);
    expect(m.candidates).toHaveLength(1);
    expect(m.positions).toHaveLength(1);
    const p = m.positions[0];
    expect(p?.body.legs).toEqual([
      {
        id: 'l1',
        optionType: 'C',
        contractMonth: '2027-01',
        strike: 40000,
        side: 'sell',
        quantity: 1,
        entry: { price: 30, time: jst(2027, 1, 4, 10, 0) },
        exit: { price: 0, time: sqEndOf('2027-01'), kind: 'expired' },
      },
    ]);
    expect(p?.body.exit.orderType).toBe('expiry');
    expect(p?.body).not.toHaveProperty('statementPnlYen');
    expect(p?.body.fees).toEqual([{ amountYen: 55 }]);
    expect(p?.view.legs[0]?.expired).toBe(true);
  });

  it('#9 の範囲の終わりが SQ の日の 9 時より前 → 保有中のポジション 1 件', () => {
    const m = buildOpt([
      csvText([
        { at: '2027/01/04 10:00', symbol: C40, kind: '新規売', price: 30, qty: 1, fee: 50, tax: 5 },
      ]),
    ]);
    expect(m.positions).toEqual([]);
    expect(skipOf(m)).toEqual({ optionHeld: 1 });
  });

  it('#10: 限月の月が 13 の行 → オプションの限月・P / C・行使価格が読めない行 1 行・ほかは取り込める', () => {
    const m = buildOpt([
      csvText([
        ...EX1,
        {
          at: '2027/01/05 11:00',
          symbol: '架空指数ＯＰ27年13月限プット36,000円',
          kind: '新規買',
          price: 120,
          qty: 1,
        },
      ]),
    ]);
    expect(m.candidates).toHaveLength(1);
    expect(m.positions).toEqual([]);
    expect(skipOf(m)).toEqual({ optionUnreadable: 1 });
  });

  it('建玉の指定で足を組む: 決済の行の新規建単価の新規に当てる（FIFO でない）・決済した足 + 満期の足の手数料と損益（#392 の B1）', () => {
    const m = buildOpt([
      csvText([
        {
          at: '2026/12/02 09:30',
          symbol: P36,
          kind: '新規買',
          price: 100,
          qty: 1,
          fee: 200,
          tax: 20,
        },
        {
          at: '2026/12/02 10:00',
          symbol: P36,
          kind: '新規買',
          price: 110,
          qty: 1,
          fee: 200,
          tax: 20,
        },
        {
          at: '2026/12/04 10:00',
          symbol: P36,
          kind: '決済売',
          price: 50,
          qty: 1,
          fee: 200,
          tax: 20,
          lotDay: '2026/12/02',
          lotPrice: 110,
          lotFee: 200,
          lotTax: 20,
          pnl: -60_440,
        },
        ...AFTER_SQ,
      ]),
    ]);
    expect(m.skipped).toEqual([]);
    expect(m.positions).toHaveLength(1);
    const legs = m.positions[0]?.body.legs ?? [];
    // 12/02 9:30 の 100 の新規は決済されず満期で消滅（決済値 0）、12/02 10:00 の 110 の新規が 12/04 に 50 で決済
    expect(legs.map((l) => [l.entry.price, l.exit.price, l.exit.kind])).toEqual([
      [100, 0, 'expired'],
      [110, 50, 'closed'],
    ]);
    // 明細の損益があるので手数料は決済した足の分だけ = 決済の行 220 + 新規建 220 = 440（満期の足の新規の行の 220 も、12/02 の
    // 新規の行の 220 も入れない。設計書 4.7）。明細の損益 −60,440 = (50 − 110) × 1 × 1,000 − 440
    const p = m.positions[0];
    expect(p?.body.fees).toEqual([{ amountYen: 440 }]);
    expect(p?.body.statementPnlYen).toBe(-60_440);
    // 手数料を除いた損益（判定・R。core/option.ts の positionNetYen = 明細の損益 + 手数料 + 満期の足の導出の損益）
    //   = −60,440 + 440 + (0 − 100) × 1 × 1,000 = −160,000 = 手数料前の実際の損益 (50 − 110) × 1,000 + (0 − 100) × 1,000
    const fees = p?.body.fees.reduce((a, f) => a + f.amountYen, 0) ?? Number.NaN;
    expect((p?.body.statementPnlYen ?? Number.NaN) + fees + (0 - 100) * 1 * 1000).toBe(-160_000);
    // 表示の損益（positionPnlYen = 明細の損益 + 満期の足の導出の損益）= −60,440 − 100,000 = −160,440
    // （満期の足の新規の手数料 220 は損益に入らない。満期だけのポジションと同じ扱い）
    expect(p?.view.pnl).toBe(-160_440);
    // 取り込みが作る本文を core の式そのものに通しても手計算と同じ（レビュー R4）。振り返り待ちの印を外し、答えの欄は中立の値
    // （core/pending-facts.ts の factInputOf と同じ形。判定・R の道に渡すときは答えの後の値だが、損益の式は答えを読まない）
    if (!p) throw new Error('ポジションが無い');
    const { pendingReview: _p, ...rest } = p.body as typeof p.body & { pendingReview?: true };
    const input = toTradeInput({
      record: {
        ...rest,
        lcDecidedBeforeEntry: false,
        lcMove: { kind: 'none' },
        timeframeChange: 'none',
      } as unknown as TradeRecord,
      snapshot: snapshotOf({ instruments: [...INSTRUMENTS, OPT], accounts: ACC }, OPT, 'default'),
    });
    expect(positionNetYen(input)).toBe(-60_440 + 440 + (0 - 100) * 1 * 1000);
    expect(positionNetYen(input)).toBe(-160_000);
    expect(positionPnlYen(input)).toBe(-60_440 + (0 - 100) * 1 * 1000);
    expect(positionPnlYen(input)).toBe(p.view.pnl);
  });

  it('満期の足だけのポジション（明細の損益なし）は、満期の足の新規の行の手数料を入れる（#9 と同じ）', () => {
    const m = buildOpt([
      csvText([
        {
          at: '2027/01/04 10:00',
          symbol: P36,
          kind: '新規買',
          price: 100,
          qty: 1,
          fee: 200,
          tax: 20,
        },
        ...AFTER_SQ,
      ]),
    ]);
    expect(m.positions[0]?.body).not.toHaveProperty('statementPnlYen');
    expect(m.positions[0]?.body.fees).toEqual([{ amountYen: 220 }]);
  });

  it('#5 のオプション版: 同じ約定番号・同じ時刻の決済の行が建玉ごとに 2 行 → 1 件にまとめず足 2 本（R7）', () => {
    const close = (lotDay: string, lotPrice: number, pnl: number): CsvFill => ({
      no: '300000009',
      at: '2026/12/04 10:00',
      symbol: P36,
      kind: '決済売',
      price: 50,
      qty: 1,
      fee: 200,
      tax: 20,
      lotDay,
      lotPrice,
      lotFee: 200,
      lotTax: 20,
      pnl,
    });
    const m = buildOpt([
      csvText([
        {
          at: '2026/12/01 10:00',
          symbol: P36,
          kind: '新規買',
          price: 100,
          qty: 1,
          fee: 200,
          tax: 20,
        },
        {
          at: '2026/12/02 10:00',
          symbol: P36,
          kind: '新規買',
          price: 110,
          qty: 1,
          fee: 200,
          tax: 20,
        },
        close('2026/12/01', 100, -50_440),
        close('2026/12/02', 110, -60_440),
      ]),
    ]);
    expect(m.skipped).toEqual([]);
    expect(m.positions).toHaveLength(1);
    const p = m.positions[0];
    expect(p?.body.legs?.map((l) => [l.entry.price, l.quantity, l.exit.price])).toEqual([
      [100, 1, 50],
      [110, 1, 50],
    ]);
    // 明細の損益 = 2 行の決済損益の和、手数料 = 決済の行 2 つ + 新規建 2 つ = 880
    expect(p?.body.statementPnlYen).toBe(-110_880);
    expect(p?.body.fees).toEqual([{ amountYen: 880 }]);
  });

  it('決済の行の新規建単価に当たる新規が無い → ポジションの期間に入らなければ 新規の約定が見つからない決済 1 件', () => {
    const m = buildOpt([
      csvText([
        ...EX1,
        {
          at: '2026/12/04 10:00',
          symbol: P36,
          kind: '決済売',
          price: 50,
          qty: 1,
          lotDay: '2026/12/01',
          lotPrice: 120,
          pnl: -70_000,
        },
      ]),
    ]);
    expect(m.candidates).toHaveLength(1);
    expect(m.positions).toEqual([]);
    expect(skipOf(m)).toEqual({ orphanClose: 1 });
  });

  it('同じ CSV を 2 つ選んでもポジションは 1 件・保存の後はポジションも記録済み', () => {
    const text = csvText([
      {
        at: '2026/12/01 10:00',
        symbol: P36,
        kind: '新規買',
        price: 120,
        qty: 2,
        fee: 400,
        tax: 40,
      },
      {
        at: '2026/12/04 10:00',
        symbol: P36,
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
    ]);
    const twice = buildOpt([text, text]);
    expect(twice.positions).toHaveLength(1);
    const body = twice.positions[0]?.body;
    const again = buildOpt([text], {
      saved: [{ record: body } as unknown as Parameters<typeof buildImport>[0]['saved'][number]],
    });
    expect(again.positions).toEqual([]);
    expect(skipOf(again)).toEqual({ recorded: 1 });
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
