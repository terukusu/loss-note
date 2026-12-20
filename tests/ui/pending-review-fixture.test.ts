// 振り返り待ち（Issue #363・設計書 C104・ADR-0032）の、共有の合成の fixture `tests/fixtures/records/pending-review.json`。
// 値・名前はすべて架空（円の口座・資金 1,000,000・許容リスク 1%・乗数 1・手数料なし）。
// 記録する画面の readDraft が作る本文（direct = 埋める本文の元。例 E2・E3・E5・E6・E12）から、答えの欄を外して振り返り待ちの
// 本文（pending = 例 E1・E4・E12）を作る。API のテスト（api/tests/test_pending_review.py）が同じ fixture を本物の API に通し、
// 作成・読み戻し・埋める PUT・誤りの本文の 400 / 409 を確かめる。
// 本文の形が変わったら `UPDATE_FIXTURES=1 npx vitest run tests/ui/pending-review-fixture.test.ts` で書き直し、
// `npx biome format --write tests/fixtures/records/pending-review.json` で整える
import { describe, expect, it } from 'vitest';
import { evaluateTrade } from '../../core/evaluate';
import { factPnlYen } from '../../core/pending-facts';
import {
  ANSWER_KEYS,
  type InstrumentBody,
  type InstrumentRecord,
  isPendingReview,
  type PendingTradeRecord,
  type SettingsBody,
  type StoredTrade,
  type TradeRecord,
  type TradeSnapshot,
  toTradeInput,
} from '../../core/record';
import { draftFromPending, editContext, mergeAnswer } from '../../ui/src/lib/edit-form';
import { EMPTY_LEG } from '../../ui/src/lib/legs-form';
import {
  applyDraft,
  type Draft,
  EMPTY_DRAFT,
  readDraft,
  summarize,
} from '../../ui/src/lib/record-form';
import { recordFields, tapAnswers } from '../../ui/src/lib/trade-view';
import { accountsOf } from './helpers/accounts';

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
const FIXTURE = new URL('../fixtures/records/pending-review.json', import.meta.url);
/** API が決める銘柄の ID の印（テストが足した銘柄の ID に置き換える） */
const PLACEHOLDER = 'INSTRUMENT';
/** 決済の時刻（datetime-local の読みは端末の時間帯に依るので、決まった時点に置き換える。日本時間 2027-01-06 13:30） */
const EXIT_TIME = 1_799_209_800_000;

const settings: SettingsBody = { capitalYen: 1_000_000, riskTolerancePct: 1, performanceUnit: 'R' };

const SPOT: InstrumentBody = {
  name: '架空指数PRV',
  underlying: 'PRV',
  underlyingKind: 'index',
  productForm: 'spotCfd',
  priceCurrency: 'JPY',
  multiplier: 1,
  quantityStep: 1,
};

const OPT: InstrumentBody = {
  name: '架空指数PRVオプション',
  underlying: 'PRV',
  underlyingKind: 'index',
  productForm: 'option',
  priceCurrency: 'JPY',
  multiplier: 1,
  quantityStep: 1,
};

function recordOf(i: InstrumentBody): InstrumentRecord {
  return {
    id: PLACEHOLDER,
    name: i.name,
    underlyingKind: i.underlyingKind ?? 'other',
    productForm: i.productForm ?? 'spotCfd',
    priceCurrency: i.priceCurrency ?? null,
    multiplier: i.multiplier ?? 1,
    quantityStep: i.quantityStep ?? 1,
    createdAt: 1,
    updatedAt: 1,
  };
}

function snapshotOf(i: InstrumentBody): TradeSnapshot {
  const r = recordOf(i);
  return {
    instrument: {
      multiplier: r.multiplier,
      quantityStep: r.quantityStep,
      priceCurrency: r.priceCurrency,
      underlyingKind: r.underlyingKind,
      productForm: r.productForm,
    },
    capitalYen: settings.capitalYen,
    riskTolerancePct: settings.riskTolerancePct,
    accountCurrency: 'JPY',
  };
}

interface Expect {
  readonly grade: string;
  readonly reasons: readonly string[];
  readonly r: number | null;
  readonly oneR: number | null;
}

/** 記録する画面で同じ値を入れて保存した本文（埋める PUT の本文は これ + pendingReview: false） */
interface Direct {
  readonly name: string;
  /** 埋める振り返り待ちの本文の名前 */
  readonly of: string;
  readonly body: TradeRecord;
  readonly expect: Expect;
}

interface Pending {
  readonly name: string;
  readonly instrument: InstrumentBody;
  readonly body: PendingTradeRecord;
  /** API が作るときに写す値 */
  readonly snapshot: TradeSnapshot;
}

interface Invalid {
  readonly name: string;
  /** 元の振り返り待ちの本文の名前 */
  readonly of: string;
  readonly body: Record<string, unknown>;
  /** API の issues に出る欄と種類 */
  readonly issue: { readonly field: string; readonly kind: string };
}

interface Fixture {
  readonly settings: SettingsBody;
  readonly pending: readonly Pending[];
  readonly direct: readonly Direct[];
  /** 例 E7（印 + 答えの欄を 1 つ）と、エントリーの LC・「最大損失まで」・見込み */
  readonly invalidCreate: readonly Invalid[];
  /** 振り返り待ちの E1 への誤った埋める PUT（例 E8・E9）。400 で値は変わらない */
  readonly badFill: readonly Invalid[];
  /** 振り返り待ちの E1 の決済を直す（例 E11。印つき・答えなし）。200 で振り返り待ちのまま */
  readonly factEdit: { readonly of: string; readonly body: PendingTradeRecord };
  /** 振り返り待ちを知らない画面の本文（E2 の本文から印の鍵を外したもの）。振り返り待ちへの PUT は 409 */
  readonly noKey: { readonly of: string; readonly body: TradeRecord };
  /** 向き・原資産の価格を持たない足つきの振り返り待ち（#377・C108。例 E20・E21・E24） */
  readonly noUnderlying: NoUnderlying;
  /** エントリーが 2 つ以上の振り返り待ち（#378 の例 E1。買い増し）と、答えの画面が作る埋める PUT の本文 */
  readonly multiEntry: MultiEntry;
}

/**
 * エントリーが 2 つ以上の振り返り待ち（#378・C106 の改訂）。answer = 答えの画面（editContext → readDraft → mergeAnswer）が LC 99・
 * 一言・2 つのタップで作る本文（pendingReview: false）。API の test_answer_multi_entry が 200・エントリー 2 件のままを確かめる
 */
interface MultiEntry {
  readonly instrument: InstrumentBody;
  readonly body: PendingTradeRecord;
  readonly snapshot: TradeSnapshot;
  readonly answer: TradeRecord & { readonly pendingReview: false };
  readonly expect: Expect;
}

/**
 * 原資産の価格の無い振り返り待ち（#377・C108）。約定の履歴の取り込み（PR-2）が作る形を手で組む（記録する画面の readDraft は
 * 向き・原資産の価格の無い本文を作らない）
 */
interface NoUnderlying {
  readonly instrument: InstrumentBody;
  /** E20: 振り返り待ち・足あり・向きと 2 つの原資産の価格なし → 201 */
  readonly body: PendingTradeRecord;
  readonly snapshot: TradeSnapshot;
  /** E20 の 400 の 2 本（振り返り待ちでない・足なしの振り返り待ち）。issues は必ず入る 3 つの required */
  readonly invalid: readonly {
    readonly name: string;
    readonly body: Record<string, unknown>;
    readonly issues: readonly { readonly field: string; readonly kind: string }[];
  }[];
  /** E21: 振り返り待ちのまま原資産 37,000 / 36,800 を足す PUT（向きは足さない）→ 200 */
  readonly factEdit: PendingTradeRecord;
  /** E24 の事実の損益（明細の損益。足の合計 (120 − 50) × 2 − (60 − 20) × 2 = 60 × 乗数 1,000 から手数料を引いた明細の値） */
  readonly pnlYen: number;
}

/** 記録する画面の下書き → 本文（決済の時刻は決まった時点に） */
function bodyOf(i: InstrumentBody, d: Partial<Draft>): TradeRecord {
  const read = readDraft(
    { ...EMPTY_DRAFT, instrumentName: i.name, exitTime: '2027-01-06T13:30', ...d },
    { instruments: [recordOf(i)], accounts: accountsOf(settings) },
  );
  if (!read.body) throw new Error(`記録する画面で本文が作れない: ${JSON.stringify(read.errors)}`);
  return { ...read.body, instrumentId: PLACEHOLDER, exit: { ...read.body.exit, time: EXIT_TIME } };
}

/** 本文から答えの欄（とエントリーの LC）を外して振り返り待ちにする */
function pendingOf(r: TradeRecord): PendingTradeRecord {
  const out: Record<string, unknown> = { ...r };
  for (const k of ANSWER_KEYS) delete out[k];
  const entries = r.entries.map(({ lc: _lc, ...e }) => e);
  return { ...out, entries, pendingReview: true } as unknown as PendingTradeRecord;
}

function expectOf(body: TradeRecord, i: InstrumentBody): Expect {
  const ev = evaluateTrade(toTradeInput({ record: body, snapshot: snapshotOf(i) }));
  if (!ev.ok) throw new Error(`受け付けられなかった ${JSON.stringify(ev.issues)}`);
  return {
    grade: ev.judgment?.grade ?? '',
    reasons: (ev.judgment?.reasons ?? []).map((x) => x.kind),
    r: ev.r ?? null,
    oneR: ev.oneRYen ?? null,
  };
}

const PLANNED: Partial<Draft> = { lcMove: 'none', timeframeChange: 'none' };
// E1 の事実: L・イン 100.00・決済 99.50・数量 100・明細の損益 −50
const E1_FACTS: Partial<Draft> = {
  side: 'L',
  entryPrice: '100.00',
  exitPrice: '99.50',
  quantity: '100',
  pnlYen: '-50',
};
// E4 の事実: S・イン 200.0・決済 197.0・数量 10（勝ちの側）
const E4_FACTS: Partial<Draft> = {
  side: 'S',
  entryPrice: '200.0',
  exitPrice: '197.0',
  quantity: '10',
};
// E12 の事実: 原資産 L・建てたとき 1,000・決済したとき 1,100。同じ限月の C 1,000 の買い 1 枚（30 → 100）と
// C 1,100 の売り 1 枚（10 → 40）。最大損失 = (30 − 10) × 乗数 1 = 20
const leg = (o: Partial<typeof EMPTY_LEG>) => ({ ...EMPTY_LEG, contractMonth: '2027-03', ...o });
const E12_FACTS: Partial<Draft> = {
  entryPrice: '1000',
  exitPrice: '1100',
  legs: [
    leg({
      optionType: 'C',
      strike: '1000',
      side: 'buy',
      quantity: '1',
      entryPrice: '30',
      exitPrice: '100',
    }),
    leg({
      optionType: 'C',
      strike: '1100',
      side: 'sell',
      quantity: '1',
      entryPrice: '10',
      exitPrice: '40',
    }),
  ],
};

/** 原資産の価格の無い振り返り待ちの銘柄（乗数 1,000） */
const OPT_K: InstrumentBody = {
  name: '架空指数QRVオプション',
  underlying: 'QRV',
  underlyingKind: 'index',
  productForm: 'option',
  priceCurrency: 'JPY',
  multiplier: 1000,
  quantityStep: 1,
};
/** 日本時間 2026-12-01 10:00（建てた）・2026-12-10 14:00（決済した） */
const NU_OPEN = Date.UTC(2026, 11, 1, 1, 0);
const NU_CLOSE = Date.UTC(2026, 11, 10, 5, 0);

/** 例 E20・E21・E24（Issue #377 の E1 の足）: P 36,000 売り 2 枚 120 → 50・P 35,000 買い 2 枚 60 → 20 */
function noUnderlyingOf(): NoUnderlying {
  const body = {
    status: 'closed',
    source: 'statement',
    pendingReview: true,
    instrumentId: PLACEHOLDER,
    lcBasis: 'chart',
    stopOrderPlaced: 'unanswered',
    entries: [{ quantity: 1, time: NU_OPEN }],
    exit: { time: NU_CLOSE, orderType: 'limit', reason: 'other', gapSlip: 'unanswered' },
    statementPnlYen: 58_000,
    fees: [{ amountYen: 2_000 }],
    legs: [
      {
        id: 'l1',
        optionType: 'P',
        contractMonth: '2027-01',
        strike: 36_000,
        side: 'sell',
        quantity: 2,
        entry: { price: 120, time: NU_OPEN },
        exit: { price: 50, time: NU_CLOSE, kind: 'closed' },
      },
      {
        id: 'l2',
        optionType: 'P',
        contractMonth: '2027-01',
        strike: 35_000,
        side: 'buy',
        quantity: 2,
        entry: { price: 60, time: NU_OPEN },
        exit: { price: 20, time: NU_CLOSE, kind: 'closed' },
      },
    ],
  } satisfies PendingTradeRecord;
  const { pendingReview: _p, ...notPending } = body;
  const { legs: _l, ...noLegs } = body;
  const required = ['side', 'entries[0].price', 'exit.price'].map((field) => ({
    field,
    kind: 'required',
  }));
  return {
    instrument: OPT_K,
    body,
    snapshot: snapshotOf(OPT_K),
    invalid: [
      { name: 'notPending', body: notPending, issues: required },
      { name: 'noLegs', body: noLegs, issues: required },
    ],
    factEdit: {
      ...body,
      entries: [{ ...body.entries[0], price: 37_000 }],
      exit: { ...body.exit, price: 36_800 },
    },
    pnlYen: 58_000,
  };
}

/** 乗数 10 の銘柄（#378 の例 E1） */
const SPOT10: InstrumentBody = {
  name: '架空指数PRW',
  underlying: 'PRW',
  underlyingKind: 'index',
  productForm: 'spotCfd',
  priceCurrency: 'JPY',
  multiplier: 10,
  quantityStep: 1,
};

/**
 * #378 の例 E1: L・100 × 100（10:00）→ 102 × 100（10:20。買い増し）・決済 103（指値・TP。11:00）・明細の損益 38,000 / 手数料 2,000。
 * 答え LC 99 → 計画どおりの勝ち · +1.0R · 1R = ((100 − 99) + (102 − 99)) × 100 × 10 = 4,000
 */
function multiEntryOf(): MultiEntry {
  const open = Date.UTC(2026, 11, 1, 1, 0);
  const body = {
    status: 'closed',
    source: 'statement',
    pendingReview: true,
    instrumentId: PLACEHOLDER,
    side: 'L',
    lcBasis: 'chart',
    stopOrderPlaced: 'unanswered',
    entries: [
      { price: 100, quantity: 100, time: open },
      { price: 102, quantity: 100, time: open + 20 * 60_000 },
    ],
    exit: {
      time: open + 60 * 60_000,
      price: 103,
      orderType: 'limit',
      reason: 'tp',
      gapSlip: 'unanswered',
    },
    statementPnlYen: 38_000,
    fees: [{ amountYen: 2_000 }],
  } satisfies PendingTradeRecord;
  const snapshot = snapshotOf(SPOT10);
  const t = stored(body, snapshot) as StoredTrade<PendingTradeRecord>;
  const instruments = [recordOf(SPOT10)];
  const ctx = editContext(t, instruments, accountsOf(settings));
  const initial = draftFromPending(t, instruments);
  const d = applyDraft(initial, {
    type: 'fill',
    values: { lc: '99', brokenCondition: '99 を割る', lcMove: 'none', timeframeChange: 'none' },
  });
  const read = readDraft(d, ctx);
  if (!read.body) throw new Error(`答えの画面で本文が作れない: ${JSON.stringify(read.errors)}`);
  const answer = mergeAnswer(body, initial, d, read.body, PLACEHOLDER);
  return { instrument: SPOT10, body, snapshot, answer, expect: expectOf(answer, SPOT10) };
}

function build(): Fixture {
  const e2 = bodyOf(SPOT, { ...E1_FACTS, ...PLANNED, lc: '99.50' });
  const e3 = bodyOf(SPOT, { ...E1_FACTS, ...PLANNED, lcNone: true });
  const e5 = bodyOf(SPOT, { ...E4_FACTS, ...PLANNED, lc: '201.0' });
  const e6 = bodyOf(SPOT, { ...E4_FACTS, ...PLANNED, lcNone: true });
  const e12 = bodyOf(OPT, { ...E12_FACTS, lcMaxLoss: true, timeframeChange: 'none' });
  const p1 = pendingOf(e2);
  const p4 = pendingOf(e5);
  const p12 = pendingOf(e12);
  const pending: Pending[] = [
    { name: 'E1', instrument: SPOT, body: p1, snapshot: snapshotOf(SPOT) },
    { name: 'E4', instrument: SPOT, body: p4, snapshot: snapshotOf(SPOT) },
    { name: 'E12', instrument: OPT, body: p12, snapshot: snapshotOf(OPT) },
  ];
  const direct: Direct[] = [
    { name: 'E2', of: 'E1', body: e2, expect: expectOf(e2, SPOT) },
    { name: 'E3', of: 'E1', body: e3, expect: expectOf(e3, SPOT) },
    { name: 'E5', of: 'E4', body: e5, expect: expectOf(e5, SPOT) },
    { name: 'E6', of: 'E4', body: e6, expect: expectOf(e6, SPOT) },
    { name: 'E12', of: 'E12', body: e12, expect: expectOf(e12, OPT) },
  ];
  const plus = (
    name: string,
    of: string,
    base: PendingTradeRecord,
    extra: Record<string, unknown>,
    field: string,
  ): Invalid => ({
    name,
    of,
    body: { ...base, ...extra },
    issue: { field, kind: 'pendingAnswer' },
  });
  const invalidCreate: Invalid[] = [
    plus('lc', 'E1', p1, { lc: 99.5 }, 'lc'),
    plus('lcDecidedBeforeEntry', 'E1', p1, { lcDecidedBeforeEntry: true }, 'lcDecidedBeforeEntry'),
    plus('lcMove', 'E1', p1, { lcMove: { kind: 'none' } }, 'lcMove'),
    plus('timeframeChange', 'E1', p1, { timeframeChange: 'none' }, 'timeframeChange'),
    plus('brokenCondition', 'E1', p1, { brokenCondition: '架空の崩れの条件' }, 'brokenCondition'),
    plus('entryLc', 'E1', p1, { entries: [{ ...p1.entries[0], lc: 99.5 }] }, 'entries[0].lc'),
    plus('riskPlan', 'E12', p12, { riskPlan: 'maxLoss' }, 'riskPlan'),
    plus('lcLossPlanYen', 'E12', p12, { lcLossPlanYen: 20 }, 'lcLossPlanYen'),
  ];
  const { pendingReview: _p, ...e1Facts } = p1;
  const badFill: Invalid[] = [
    // E8: LC だけ（2 つのタップなし）→ 必須の欄が足りない
    {
      name: 'E8',
      of: 'E1',
      body: { ...e1Facts, pendingReview: false, lc: 99.5 },
      issue: { field: 'lcMove', kind: 'required' },
    },
    // E9: LC = イン（L の LC はインより下。C11）
    {
      name: 'E9',
      of: 'E1',
      body: { ...e2, lc: 100, pendingReview: false },
      issue: { field: 'entries[0].lc', kind: 'lcDirection' },
    },
  ];
  const factEdit = {
    of: 'E1',
    body: { ...p1, exit: { ...p1.exit, price: 99.4 } },
  };
  return {
    settings,
    pending,
    direct,
    invalidCreate,
    badFill,
    factEdit,
    noKey: { of: 'E1', body: e2 },
    noUnderlying: noUnderlyingOf(),
    multiEntry: multiEntryOf(),
  };
}

const stored = (body: PendingTradeRecord | TradeRecord, snapshot: TradeSnapshot): StoredTrade => ({
  id: 'T1',
  schemaVersion: isPendingReview(body) ? 3 : body.legs === undefined ? 1 : 2,
  createdAt: 1,
  updatedAt: 1,
  snapshot,
  record: body,
});

describe('振り返り待ちの共有の fixture（pending-review.json。#363）', () => {
  const built = build();

  it('fixture が場面から作った値と一致する', () => {
    const json = `${JSON.stringify(built, null, 2)}\n`;
    if (node.env.UPDATE_FIXTURES === '1') fs.writeFileSync(FIXTURE, json);
    const onDisk = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as Fixture;
    expect(onDisk).toEqual(built);
  });

  it('AC-1 読み戻しの形: 印 true・答えの欄の鍵が無い・判定を出さない・答えの札が無い', () => {
    const onDisk = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as Fixture;
    expect(onDisk.pending.map((p) => p.name)).toEqual(['E1', 'E4', 'E12']);
    for (const p of onDisk.pending) {
      const r = p.body as unknown as Record<string, unknown>;
      expect(r.pendingReview, p.name).toBe(true);
      for (const k of ANSWER_KEYS) expect(k in r, `${p.name} ${k}`).toBe(false);
      for (const e of p.body.entries) expect('lc' in e, p.name).toBe(false);
      const t = stored(p.body, p.snapshot);
      expect(isPendingReview(t.record), p.name).toBe(true);
      // 「LC なし」「最大損失まで」として読まない（noLc でもオプションの「最大損失まで」でもない）
      const s = summarize(t);
      expect(s, p.name).toEqual({ noLc: false, reviewPending: true, currency: 'JPY' });
      expect(tapAnswers(t), p.name).toEqual([]);
      // 「すべての欄」に LC・答えの行を出さない（「なし」「そのまま」と読めない）
      const labels = recordFields(t, p.instrument.name).map((f) => f.label);
      for (const l of [
        'LC',
        'LC（原資産）',
        'LC を入る前に決めていたか',
        'LC を動かしたか',
        '時間足を変えたか',
      ]) {
        expect(labels, `${p.name} ${l}`).not.toContain(l);
      }
    }
    // オプションのポジションは事実の足を持つ
    expect(onDisk.pending[2]?.body.legs?.length).toBe(2);
  });

  it('AC-4 埋めた後の判定: 記録する画面の本文の判定と一致し、例の期待どおり', () => {
    const byName = Object.fromEntries(built.direct.map((d) => [d.name, d.expect]));
    // E2: 決めた LC で切れた負け = A・−1.0R（1R = 0.50 × 100 = 50）
    expect(byName.E2?.grade).toBe('A');
    expect(byName.E2?.r).toBeCloseTo(-1, 12);
    expect(byName.E2?.oneR).toBeCloseTo(50, 9);
    // E3: LC を決めずに入った負け = C・R なし（5.6 の #3）
    expect(byName.E3?.grade).toBe('C');
    expect(byName.E3?.r).toBeNull();
    expect(byName.E3?.reasons).toContain('noLc');
    // E5: 計画どおりの勝ち・+3.0R（1R = 1.0 × 10 = 10）
    expect(byName.E5?.grade).toBe('safeWin');
    expect(byName.E5?.r).toBeCloseTo(3, 12);
    expect(byName.E5?.oneR).toBeCloseTo(10, 9);
    // E6: LC を決めずに入った勝ち = 危ない勝ち（5.6 の #4）
    expect(byName.E6?.grade).toBe('riskyWin');
    expect(byName.E6?.reasons).toContain('noLc');
    // E12: 「最大損失まで」→ 1R = 最大損失 (30 − 10) × 1 = 20・損益 (100 − 30) − (40 − 10) = 40 → +2.0R
    expect(byName.E12?.oneR).toBeCloseTo(20, 9);
    expect(byName.E12?.r).toBeCloseTo(2, 12);
    // 埋める本文（direct + pendingReview: false）を保存した形 = 印の鍵の無い本文の判定は direct と同じ
    for (const d of built.direct) {
      const p = built.pending.find((x) => x.name === d.of);
      if (!p) throw new Error(d.of);
      const s = summarize(stored(d.body, p.snapshot));
      expect(s.reviewPending, d.name).toBeUndefined();
      expect(s.judgment?.grade ?? '', d.name).toBe(d.expect.grade);
      expect(s.judgment?.reasons.map((x) => x.kind) ?? [], d.name).toEqual(d.expect.reasons);
      expect(s.r ?? null, d.name).toBe(d.expect.r);
      // 埋める本文の事実の欄は振り返り待ちの本文と同じ（答えの欄だけが増える）
      expect(pendingOf(d.body), d.name).toEqual(p.body);
    }
  });

  it('KEEP-4: 「LC なし」で記録した E3・E6 は C・危ない勝ち、振り返り待ちの E1・E4 は判定なし（別の結果）', () => {
    const [e1, e4] = built.pending;
    if (!e1 || !e4) throw new Error('E1・E4 が無い');
    expect(summarize(stored(e1.body, e1.snapshot)).judgment).toBeUndefined();
    expect(summarize(stored(e4.body, e4.snapshot)).judgment).toBeUndefined();
    const e3 = built.direct.find((d) => d.name === 'E3');
    const e6 = built.direct.find((d) => d.name === 'E6');
    expect(e3?.expect.grade).toBe('C');
    expect(e6?.expect.grade).toBe('riskyWin');
  });

  it('誤りの本文: 印 + 答えの欄の 8 通り・E8・E9・事実の直し・印の鍵の無い本文の形', () => {
    expect(built.invalidCreate.map((x) => x.issue.field)).toEqual([
      'lc',
      'lcDecidedBeforeEntry',
      'lcMove',
      'timeframeChange',
      'brokenCondition',
      'entries[0].lc',
      'riskPlan',
      'lcLossPlanYen',
    ]);
    for (const x of built.invalidCreate) expect(x.body.pendingReview, x.name).toBe(true);
    expect(built.factEdit.body.exit.price).toBe(99.4);
    expect(built.factEdit.body.pendingReview).toBe(true);
    expect('pendingReview' in built.noKey.body).toBe(false);
  });

  it('#377 原資産の価格の無い振り返り待ち（E20・E21・E24）: 向き・2 つの価格の鍵が無く、事実の損益は明細の値・判定なし', () => {
    const nu = built.noUnderlying;
    const r = nu.body as unknown as Record<string, unknown>;
    expect('side' in r).toBe(false);
    expect('price' in nu.body.entries[0]).toBe(false);
    expect('price' in nu.body.exit).toBe(false);
    for (const k of ANSWER_KEYS) expect(k in r, k).toBe(false);
    const t = stored(nu.body, nu.snapshot);
    expect(summarize(t)).toEqual({ noLc: false, reviewPending: true, currency: 'JPY' });
    expect(factPnlYen(t)).toBe(nu.pnlYen);
    // E21: 価格を足しても振り返り待ちのまま（向きは足さない）
    expect(nu.factEdit.pendingReview).toBe(true);
    expect(nu.factEdit.entries[0].price).toBe(37_000);
    expect(nu.factEdit.exit.price).toBe(36_800);
    expect('side' in nu.factEdit).toBe(false);
    expect(nu.invalid.map((x) => [x.name, 'pendingReview' in x.body, 'legs' in x.body])).toEqual([
      ['notPending', false, true],
      ['noLegs', true, false],
    ]);
  });

  it('#378 エントリーが 2 つ以上（例 E1）: 埋める本文はエントリー 2 件のまま・LC は取引に 1 つ・計画どおりの勝ち +1.0R', () => {
    const m = built.multiEntry;
    expect(m.answer.entries).toEqual(m.body.entries);
    for (const e of m.answer.entries) expect('lc' in e).toBe(false);
    expect(m.answer.lc).toBe(99);
    expect(m.answer.pendingReview).toBe(false);
    expect(m.answer.lcDecidedBeforeEntry).toBe(true);
    expect(m.expect.grade).toBe('safeWin');
    expect(m.expect.reasons).toEqual([]);
    expect(m.expect.r).toBeCloseTo(1, 12);
    expect(m.expect.oneR).toBeCloseTo(4_000, 9);
    // 埋める本文の事実の欄は振り返り待ちの本文と同じ（答えの欄と印だけが変わる）
    const { pendingReview: _p, ...answered } = m.answer;
    expect(pendingOf(answered as TradeRecord)).toEqual(m.body);
  });
});
