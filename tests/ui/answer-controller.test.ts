// 振り返り待ちに答えを入れる（#370・設計書 C106）: 編集の controller の answer の形と、埋める本文（edit-form.ts の
// draftFromPending・mergeAnswer）。例 E1〜E8・AC-3・AC-4・AC-12・X1〜X4 と、エントリーが複数・答えのある取引。
// 値はすべて架空。比べる元は記録する画面の下書きの読み（readDraft。base なし）で、同じ事実・同じ答えを入れた本文
import { describe, expect, it } from 'vitest';
import {
  type InstrumentRecord,
  isPendingReview,
  type PendingTradeRecord,
  type StoredTrade,
  type TradeRecord,
} from '../../core/record';
import {
  ANSWER_DELETED,
  ANSWER_MULTI,
  ANSWER_TAKEN,
  createEditController,
} from '../../ui/src/lib/edit-controller';
import { draftFromPending, draftFromStored, EDIT_PENDING } from '../../ui/src/lib/edit-form';
import {
  applyDraft,
  type Draft,
  type DraftAction,
  EMPTY_DRAFT,
  readDraft,
  summarize,
} from '../../ui/src/lib/record-form';
import { tradeSummary } from '../../ui/src/lib/record-screen';
import { bandText, pressOf, shownErrors } from '../../ui/src/lib/submit-check';
import { blockReason } from '../../ui/src/lib/verdict-notes';
import { defaultAccount } from './helpers/accounts';
import { createFakeApi } from './helpers/fake-api';
import { pendingOf, stored, T_1110, US30 } from './helpers/trade-examples';

/** 架空のオプションの銘柄（E5。足 2 本の買いのコール・スプレッド = 最大損失が定まる） */
const OPT: InstrumentRecord = {
  ...US30,
  id: 'inst-opt',
  name: '架空指数オプション',
  underlying: '架空指数',
  productForm: 'option',
  priceCurrency: 'JPY',
};

/** 答えのある取引の形で事実を組み、答えを外して振り返り待ちにする（helpers の pendingOf） */
function pending(
  id: string,
  facts: Partial<TradeRecord>,
  over: Partial<StoredTrade> = {},
): StoredTrade {
  return pendingOf(stored(id, { statementPnlYen: undefined, ...facts }, over));
}

/** E1: L・イン 100.0・決済 99.0・数量 1 */
const P_E1 = pending('e1', {
  side: 'L',
  entries: [{ price: 100, quantity: 1 }],
  exit: { time: T_1110, price: 99, orderType: 'unknown', reason: 'other', gapSlip: 'unanswered' },
});
/** E2: S・イン 200.0・決済 201.0・数量 1 */
const P_E2 = pending('e2', {
  side: 'S',
  entries: [{ price: 200, quantity: 1 }],
  exit: { time: T_1110, price: 201, orderType: 'unknown', reason: 'other', gapSlip: 'unanswered' },
});
/** E3: L・イン 100.0・決済 98.0 */
const P_E3 = pending('e3', {
  side: 'L',
  entries: [{ price: 100, quantity: 1 }],
  exit: { time: T_1110, price: 98, orderType: 'unknown', reason: 'other', gapSlip: 'unanswered' },
});
/** E4・E6・E7: L・イン 100.0・決済 101.0（E6 は出どころ 取り込み） */
const P_E4 = pending('e4', {
  side: 'L',
  entries: [{ price: 100, quantity: 1 }],
  exit: { time: T_1110, price: 101, orderType: 'unknown', reason: 'other', gapSlip: 'unanswered' },
});
const P_E6 = pending('e6', { ...P_E4.record, source: 'import' } as Partial<TradeRecord>);
const P_E7 = pending('e7', P_E4.record as Partial<TradeRecord>);
/** E5: 足 2 本のオプションのポジション（買いのコール 1000・売りのコール 1100） */
const P_E5 = pending(
  'e5',
  {
    instrumentId: OPT.id,
    side: 'L',
    entries: [{ price: 1000, quantity: 1 }],
    exit: {
      time: T_1110,
      price: 1100,
      orderType: 'unknown',
      reason: 'other',
      gapSlip: 'unanswered',
    },
    legs: [
      {
        id: 'l1',
        optionType: 'C',
        contractMonth: '2027-03',
        strike: 1000,
        side: 'buy',
        quantity: 1,
        entry: { price: 30 },
        exit: { price: 100, kind: 'closed' },
      },
      {
        id: 'l2',
        optionType: 'C',
        contractMonth: '2027-03',
        strike: 1100,
        side: 'sell',
        quantity: 1,
        entry: { price: 10 },
        exit: { price: 40, kind: 'closed' },
      },
    ],
  },
  {
    snapshot: {
      instrument: {
        multiplier: 1,
        quantityStep: 1,
        priceCurrency: 'JPY',
        underlyingKind: 'index',
        productForm: 'option',
      },
      capitalYen: 1_000_000,
      riskTolerancePct: 1,
      accountCurrency: 'JPY',
    },
  },
);

const ACCOUNTS = [defaultAccount(1_000_000)];

function setup(trades: readonly StoredTrade[], extra: Parameters<typeof createFakeApi>[0] = {}) {
  const fake = createFakeApi({
    trades,
    instruments: [US30, OPT],
    accounts: ACCOUNTS,
    ...extra,
  });
  const make = (id: string, mode: 'answer' | 'edit' = 'answer') =>
    createEditController({
      api: fake.api,
      id,
      mode,
      prepare: async () => ({ ok: false, reason: 'decode' }) as never,
      preview: async () => {
        throw new Error('使わない');
      },
    });
  return { fake, make };
}

const fill = (values: Partial<Draft>): DraftAction => ({ type: 'fill', values });

/** 記録する画面で同じ事実・同じ答えを入れたときの本文と判定（readDraft・base なし。資金は取引に写した値と同じ 1,000,000） */
function recordScreen(t: StoredTrade, answers: Partial<Draft>) {
  const facts = draftFromPending(t as StoredTrade<PendingTradeRecord>, [US30, OPT]);
  const d = applyDraft(facts, fill(answers));
  const read = readDraft(d, { instruments: [US30, OPT], accounts: ACCOUNTS });
  if (!read.body) throw new Error('記録する画面で保存できない');
  const record = { ...read.body, instrumentId: t.record.instrumentId } as TradeRecord;
  const s = summarize({ ...t, record } as StoredTrade);
  return { record, summary: s };
}

const ANSWER_FIELDS = [
  'lc',
  'brokenCondition',
  'lcDecidedBeforeEntry',
  'lcMove',
  'timeframeChange',
  'riskPlan',
  'lcLossPlanYen',
] as const;

describe('AC-3: 開いた時点で答えは空', () => {
  it.each([
    ['E1', P_E1],
    ['E5', P_E5],
  ] as const)('%s: LC・「LC なし」・「最大損失まで」・2 つのタップ・一言が空', async (_n, t) => {
    const { make } = setup([t]);
    const c = make(t.id);
    await c.load();
    const s = c.getState();
    expect(s.phase).toBe('editing');
    const d = s.draft;
    expect(d.lc).toBe('');
    expect(d.lcNone).toBe(false);
    expect(d.lcMaxLoss).toBe(false);
    expect(d.lcMove).toBeNull();
    expect(d.timeframeChange).toBeNull();
    expect(d.brokenCondition).toBe('');
    expect(d.lcAfter).toBe('');
    expect(d.lcDecided).toBeNull();
    // 今の値の再計算の提案は出さない（取り込んだときの値で計算）
    expect(s.offer).toBeNull();
  });

  it('事実の欄は、答えのある同じ事実の取引を編集で開いたときと同じ', () => {
    const answered = stored('x', {
      ...(P_E1.record as Partial<TradeRecord>),
      lc: 99,
      lcDecidedBeforeEntry: true,
      lcMove: { kind: 'none' },
      timeframeChange: 'none',
    });
    const a = draftFromStored(answered, [US30, OPT]);
    const p = draftFromPending(P_E1 as StoredTrade<PendingTradeRecord>, [US30, OPT]);
    for (const k of [
      'instrumentName',
      'side',
      'entryPrice',
      'exitPrice',
      'quantity',
      'exitTime',
      'entryTime',
      'pnlYen',
      'feeYen',
      'fxRate',
      'lcBasis',
      'exitReason',
    ] as const) {
      expect(p[k], k).toEqual(a[k]);
    }
    for (const k of ['lc', 'lcNone', 'lcMove', 'timeframeChange', 'lcDecided'] as const) {
      expect(p[k], k).toEqual(EMPTY_DRAFT[k]);
    }
  });
});

describe('AC-4: 例 E1〜E8 の答えで ［記録する］', () => {
  const cases = [
    [
      'E1',
      P_E1,
      { lc: '99.0', brokenCondition: '99 を割る', lcMove: 'none', timeframeChange: 'none' },
      'A',
      -1,
    ],
    ['E2', P_E2, { lc: '202.0', lcMove: 'none', timeframeChange: 'none' }, undefined, -0.5],
    ['E3', P_E3, { lcNone: true, timeframeChange: 'none' }, 'C', undefined],
    [
      'E5',
      P_E5,
      { lcMaxLoss: true, lcMove: 'none', timeframeChange: 'none' },
      undefined,
      undefined,
    ],
    [
      'E5（LC と見込み）',
      P_E5,
      { lc: '950', lcLossPlan: '20000', lcMove: 'none', timeframeChange: 'none' },
      undefined,
      undefined,
    ],
    ['E6', P_E6, { lc: '99.0', lcMove: 'none', timeframeChange: 'none' }, undefined, 1],
    [
      'E7',
      P_E7,
      { lc: '99.0', lcMove: 'widened', lcAfter: '98.5', timeframeChange: 'none' },
      undefined,
      undefined,
    ],
  ] as const;

  it.each(cases)(
    '%s: 保存でき、判定・理由・R・リスク・答えの欄が記録する画面と一致し、振り返り待ちが終わる',
    async (_n, t, answers, grade, r) => {
      const { fake, make } = setup([t]);
      const c = make(t.id);
      await c.load();
      c.update(fill(answers as Partial<Draft>));
      expect(c.getState().read.canSave).toBe(true);
      await c.save();
      const s = c.getState();
      expect(s.phase).toBe('saved');
      // 埋める PUT は前提つき（X1 で上書きしない）
      const put = fake.calls.filter((x) => x.method === 'PUT');
      expect(put.map((x) => x.path)).toEqual([`/api/trades/${t.id}?expect=pending`]);
      expect((put[0]?.body as { pendingReview?: unknown } | undefined)?.pendingReview).toBe(false);
      const saved = fake.trades.find((x) => x.id === t.id) as StoredTrade;
      expect(isPendingReview(saved.record)).toBe(false);
      expect('pendingReview' in saved.record).toBe(false);
      const want = recordScreen(t, answers as Partial<Draft>);
      const got = summarize(saved);
      expect(got.judgment?.grade).toEqual(want.summary.judgment?.grade);
      expect(got.judgment?.reasons).toEqual(want.summary.judgment?.reasons);
      expect(got.r).toEqual(want.summary.r);
      expect(got.riskPct).toEqual(want.summary.riskPct);
      for (const k of ANSWER_FIELDS) {
        expect((saved.record as unknown as Record<string, unknown>)[k], k).toEqual(
          (want.record as unknown as Record<string, unknown>)[k],
        );
      }
      // 一言・見込みを入れた例は、その値が本文に入っている（比べる欄が空どうしで一致しただけにしない。コードレビュー 8）
      const a = answers as Partial<Draft>;
      if (a.brokenCondition) expect(saved.record.brokenCondition).toBe(a.brokenCondition);
      if (a.lcLossPlan) expect(saved.record.lcLossPlanYen).toBe(Number(a.lcLossPlan));
      // 出どころは変えない（E6 = 取り込みのまま）
      expect(saved.record.source).toBe(t.record.source);
      if (grade !== undefined) expect(got.judgment?.grade).toBe(grade);
      if (r !== undefined) expect(got.r).toBeCloseTo(r, 10);
    },
  );

  it('E3: 「LC なし」は LC を入る前に決めていなかった・LC を動かしたかを聞かない', async () => {
    const { fake, make } = setup([P_E3]);
    const c = make('e3');
    await c.load();
    c.update(fill({ lcNone: true, timeframeChange: 'none' }));
    await c.save();
    const saved = fake.trades[0] as StoredTrade;
    expect(saved.record.lcDecidedBeforeEntry).toBe(false);
    expect(summarize(saved).judgment?.grade).toBe('C');
  });

  it('E5: 「最大損失まで」は LC を入る前に決めていた', async () => {
    const { fake, make } = setup([P_E5]);
    const c = make('e5');
    await c.load();
    c.update(fill({ lcMaxLoss: true, lcMove: 'none', timeframeChange: 'none' }));
    await c.save();
    const saved = fake.trades[0] as StoredTrade;
    expect(saved.record.lcDecidedBeforeEntry).toBe(true);
    expect(saved.record.riskPlan).toBe('maxLoss');
  });

  it('E4: LC がイン と同じ = 保存しない。LC の欄に記録する画面と同じ誤りの文・振り返り待ちのまま', async () => {
    const { fake, make } = setup([P_E4]);
    const c = make('e4');
    await c.load();
    c.update(fill({ lc: '100.0', lcMove: 'none', timeframeChange: 'none' }));
    const s = c.getState();
    expect(s.read.canSave).toBe(false);
    const facts = draftFromPending(P_E4 as StoredTrade<PendingTradeRecord>, [US30, OPT]);
    const want = readDraft(
      applyDraft(facts, fill({ lc: '100.0', lcMove: 'none', timeframeChange: 'none' })),
      { instruments: [US30, OPT], accounts: ACCOUNTS },
    );
    expect(s.read.errors.lc).toBe(want.errors.lc);
    expect(s.read.errors.lc).toBeTruthy();
    await c.save();
    expect(fake.calls.filter((x) => x.method === 'PUT')).toEqual([]);
    expect(isPendingReview((fake.trades[0] as StoredTrade).record)).toBe(true);
  });

  it('E8: 何も入れない = 保存しない。足りない欄は LC・LC を動かしたか・時間足を変えたか', async () => {
    const { fake, make } = setup([P_E1]);
    const c = make('e1');
    await c.load();
    const s = c.getState();
    expect(s.read.canSave).toBe(false);
    // 帯の文は記録する画面と同じ「未入力: LC・LC を動かしたか ほか 1」、押した後の最初に直す欄は LC
    expect(bandText([], s.read.missing)).toBe('未入力: LC・LC を動かしたか ほか 1');
    const press = pressOf(s.read, { editing: true, reading: false, splitMore: true });
    expect(press.kind === 'fix' ? press.target?.elementId : null).toBe('record-lc');
    await c.save();
    expect(fake.calls.filter((x) => x.method === 'PUT')).toEqual([]);
    expect(isPendingReview((fake.trades[0] as StoredTrade).record)).toBe(true);
  });
});

describe('AC-12: 事実の ［編集］ で直した値も 1 回の保存で書く', () => {
  it('E1 で決済を 99.0 → 99.5 に直して保存すると、決済 99.5・−0.5R', async () => {
    const { fake, make } = setup([P_E1]);
    const c = make('e1');
    await c.load();
    c.update({ type: 'set', field: 'exitPrice', value: '99.5' });
    c.update(fill({ lc: '99.0', lcMove: 'none', timeframeChange: 'none' }));
    await c.save();
    expect(fake.calls.filter((x) => x.method === 'PUT')).toHaveLength(1);
    const saved = fake.trades[0] as StoredTrade;
    expect(saved.record.exit.price).toBe(99.5);
    expect(summarize(saved).r).toBeCloseTo(-0.5, 10);
  });
});

describe('AC-9: 競合・失敗（X1〜X4）', () => {
  const answers = { lc: '99.0', lcMove: 'none', timeframeChange: 'none' } as const;

  it('X1: 開いた後にほかの画面で埋めた → 上書きしない・「ほかの画面で答えが入りました」', async () => {
    const { fake, make } = setup([P_E1]);
    const c = make('e1');
    await c.load();
    // ほかのタブ: 別の答えで埋める（LC 98.0）
    const other = { ...(fake.trades[0] as StoredTrade) };
    const otherRecord: Record<string, unknown> = { ...other.record, lc: 98 };
    delete otherRecord.pendingReview;
    Object.assign(otherRecord, {
      lcDecidedBeforeEntry: true,
      lcMove: { kind: 'none' },
      timeframeChange: 'none',
    });
    fake.trades[0] = { ...other, record: otherRecord as unknown as TradeRecord };
    c.update(fill(answers));
    await c.save();
    const s = c.getState();
    expect(s.phase).toBe('blocked');
    expect(s.block).toBe(ANSWER_TAKEN);
    expect((fake.trades[0] as StoredTrade).record.lc).toBe(98);
  });

  it('X2: 開いた後にほかの画面で消した → 保存しない・「削除されています」', async () => {
    const { fake, make } = setup([P_E1]);
    const c = make('e1');
    await c.load();
    fake.trades.splice(0, 1);
    c.update(fill(answers));
    await c.save();
    const s = c.getState();
    expect(s.phase).toBe('blocked');
    expect(s.block).toBe(ANSWER_DELETED);
  });

  it('X3: 通信の失敗 → 編集の画面と同じ知らせ・入力は残る・振り返り待ちのまま', async () => {
    const { fake, make } = setup([P_E1], {
      failOnce: { 'PUT /api/trades/e1?expect=pending': 503 },
    });
    const c = make('e1');
    await c.load();
    c.update(fill(answers));
    await c.save();
    const s = c.getState();
    expect(s.phase).toBe('editing');
    expect(s.error).toBeTruthy();
    expect(s.draft.lc).toBe('99.0');
    expect(isPendingReview((fake.trades[0] as StoredTrade).record)).toBe(true);
    // もう一度押せる
    await c.save();
    expect(c.getState().phase).toBe('saved');
  });

  it('X4: ログイン切れ → ［もう一度ログイン］ の種類・入力は残る', async () => {
    const { fake, make } = setup([P_E1], {
      failOnce: { 'PUT /api/trades/e1?expect=pending': 401 },
    });
    const c = make('e1');
    await c.load();
    c.update(fill(answers));
    await c.save();
    const s = c.getState();
    expect(s.phase).toBe('editing');
    expect(s.errorKind).toBe('auth');
    expect(s.draft.lc).toBe('99.0');
    expect(isPendingReview((fake.trades[0] as StoredTrade).record)).toBe(true);
  });
});

describe('開いた時点で答えられない取引', () => {
  it('答えのある取引（列が古い）→ 「ほかの画面で答えが入りました」', async () => {
    const answered = stored('a1', {});
    const { make } = setup([answered]);
    const c = make('a1');
    await c.load();
    expect(c.getState().phase).toBe('blocked');
    expect(c.getState().block).toBe(ANSWER_TAKEN);
  });

  it('エントリーが複数の振り返り待ち → 理由の 1 行', async () => {
    const multi = pending('m1', {
      entries: [
        { price: 100, quantity: 1 },
        { price: 101, quantity: 1 },
      ],
    });
    const { make } = setup([multi]);
    const c = make('m1');
    await c.load();
    expect(c.getState().phase).toBe('blocked');
    expect(c.getState().block).toBe(ANSWER_MULTI);
  });

  it('無い取引 → 「この取引は見つかりません」の面（読み込みの 404 は今どおり）', async () => {
    const { make } = setup([]);
    const c = make('none');
    await c.load();
    expect(c.getState().phase).toBe('notFound');
  });

  it('KEEP: 編集の形のまま開くと、振り返り待ちは今どおり直せない（EDIT_PENDING）', async () => {
    const { make } = setup([P_E1]);
    const c = make('e1', 'edit');
    await c.load();
    expect(c.getState().phase).toBe('blocked');
    expect(c.getState().block).toBe(EDIT_PENDING);
  });

  it('書きかけの鍵は answer:<id>', async () => {
    const { make } = setup([P_E1]);
    expect(make('e1').draftKey()).toBe('answer:e1');
    expect(make('e1', 'edit').draftKey()).toBe('edit:e1');
  });
});

describe('操作の数（AC-15 の自動の部分）', () => {
  it('打つ 2（LC・一言）・選ぶ 2（2 つのタップ）で保存できる', async () => {
    const { make } = setup([P_E1]);
    const c = make('e1');
    await c.load();
    const ops: DraftAction[] = [
      { type: 'set', field: 'lc', value: '99.0' },
      { type: 'set', field: 'brokenCondition', value: 'サポート割れ' },
      { type: 'set', field: 'lcMove', value: 'none' },
      { type: 'set', field: 'timeframeChange', value: 'none' },
    ];
    for (const op of ops) c.update(op);
    expect(c.getState().read.canSave).toBe(true);
    await c.save();
    expect(c.getState().phase).toBe('saved');
  });
});

// ── 原資産の価格の無い振り返り待ち（#377・設計書 C108。例 E22・E23）。共有の fixture の noUnderlying（乗数 1,000・足 2 本） ──

const NU = (
  JSON.parse(
    (
      globalThis as unknown as {
        process: {
          getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, enc: 'utf8'): string };
        };
      }
    ).process
      .getBuiltinModule('node:fs')
      .readFileSync(new URL('../fixtures/records/pending-review.json', import.meta.url), 'utf8'),
  ) as {
    noUnderlying: { body: PendingTradeRecord; snapshot: StoredTrade['snapshot'] };
  }
).noUnderlying;
const OPT_K: InstrumentRecord = {
  ...US30,
  id: 'inst-qrv',
  name: '架空指数QRVオプション',
  underlying: 'QRV',
  productForm: 'option',
  priceCurrency: 'JPY',
  multiplier: 1000,
};
/** 例 E22・E23 の取引（向き・原資産の価格なし） */
const P_NU: StoredTrade = {
  id: 'nu',
  schemaVersion: 3,
  createdAt: 1,
  updatedAt: 1,
  snapshot: NU.snapshot,
  record: { ...NU.body, instrumentId: OPT_K.id },
};
const E22_ANSWERS: Partial<Draft> = {
  entryPrice: '37000',
  exitPrice: '36800',
  lc: '36400',
  lcMove: 'none',
  timeframeChange: 'none',
};

function setupNu() {
  const fake = createFakeApi({ trades: [P_NU], instruments: [OPT_K], accounts: ACCOUNTS });
  const c = createEditController({
    api: fake.api,
    id: P_NU.id,
    mode: 'answer',
    prepare: async () => ({ ok: false, reason: 'decode' }) as never,
    preview: async () => {
      throw new Error('使わない');
    },
  });
  return { fake, c };
}

describe('#377 原資産の価格の無い振り返り待ちに答えを入れる', () => {
  it('開いた時点: 原資産の 2 欄と向きは空（「undefined」を入れない）・足と明細の損益は保存した値', async () => {
    const { c } = setupNu();
    await c.load();
    const d = c.getState().draft;
    expect([d.entryPrice, d.exitPrice, d.side]).toEqual(['', '', null]);
    expect(d.legs).toHaveLength(2);
    expect(d.pnlYen).toBe('58000');
  });

  it('AC-11 例 E22: 原資産 37,000 / 36,800・LC 36,400・2 つのタップで保存 → 向き L・判定・R が記録する画面と一致', async () => {
    const { fake, c } = setupNu();
    await c.load();
    c.update(fill(E22_ANSWERS));
    expect(c.getState().read.canSave).toBe(true);
    await c.save();
    expect(c.getState().phase).toBe('saved');
    const put = fake.calls.filter((x) => x.method === 'PUT');
    expect(put.map((x) => x.path)).toEqual([`/api/trades/${P_NU.id}?expect=pending`]);
    const body = put[0]?.body as TradeRecord & { pendingReview?: boolean };
    expect(body.pendingReview).toBe(false);
    // 向きは記録する画面と同じ自動（C47。LC が建てたときの原資産より下 = L）
    expect(body.side).toBe('L');
    expect(body.entries[0].price).toBe(37_000);
    expect(body.exit.price).toBe(36_800);
    const saved = fake.trades.find((x) => x.id === P_NU.id) as StoredTrade;
    expect(isPendingReview(saved.record)).toBe(false);
    // 記録する画面で同じ足・値を入れたとき（readDraft・base なし）
    const facts = draftFromPending(P_NU as StoredTrade<PendingTradeRecord>, [OPT_K]);
    const read = readDraft(applyDraft(facts, fill(E22_ANSWERS)), {
      instruments: [OPT_K],
      accounts: ACCOUNTS,
    });
    if (!read.body) throw new Error('記録する画面で保存できない');
    const want = summarize({
      ...P_NU,
      record: { ...read.body, instrumentId: OPT_K.id },
    } as StoredTrade);
    const got = summarize(saved);
    expect(read.body.side).toBe('L');
    expect(got.judgment?.grade).toBeDefined();
    expect(got.judgment?.grade).toEqual(want.judgment?.grade);
    expect(got.judgment?.reasons).toEqual(want.judgment?.reasons);
    expect(got.r).toEqual(want.r);
    expect(got.riskPct).toEqual(want.riskPct);
    // 損益は明細の損益のまま
    expect(got.pnlYen).toBe(58_000);
  });

  it('判定のヒントは短く（原資産の 2 欄は「原資産の価格 2 つ」・LC の選択肢を並べない）・帯は詳細と同じ欄の名前（デザインレビュー 3・6）', async () => {
    const { c } = setupNu();
    await c.load();
    const r = c.getState().read;
    expect(blockReason(r, [])).toBe(
      'あと 5 欄で判定が表示されます（原資産の価格 2 つ・LC・決済までの行動の 2 つ）。',
    );
    // 帯は欄の名前の括弧を落とす今の約束（bandName）のまま、詳細と同じ語の「イン」「決済」
    expect(bandText([], r.missing)).toBe('未入力: イン・決済・LC ほか 2');
  });

  it('要約: 画面に置いた欄（L / S・原資産の 2 欄）は 2 行目と名指しから外す（デザインレビュー 2・コードレビュー 3）', async () => {
    const { c } = setupNu();
    await c.load();
    const s = c.getState();
    const onPage = new Set(['side', 'entryPrice', 'exitPrice'] as const);
    const sum = tradeSummary(
      s.draft,
      s.read.errors,
      {},
      s.read.option,
      'JPY',
      'record',
      58_000,
      onPage,
    );
    expect(sum.line2).toBe('足 2');
    expect(sum.named.map((n) => n.field)).toEqual([]);
    expect(sum.spoken).not.toContain('イン');
    // 渡さなければ今の形（名指しに 2 つの原資産）
    const before = tradeSummary(s.draft, s.read.errors, {}, s.read.option, 'JPY', 'record', 58_000);
    expect(before.named.map((n) => n.field)).toEqual(['entryPrice', 'exitPrice']);
    expect(before.line2).toContain('原資産 イン 未入力');
  });

  it('AC-12 例 E23: 原資産が空のまま保存 → 要求 0 件・最初に直す欄はイン（原資産）（画面）・2 欄に「入力してください」', async () => {
    const { fake, c } = setupNu();
    await c.load();
    c.update(fill({ lc: '36400', lcMove: 'none', timeframeChange: 'none' }));
    const s = c.getState();
    expect(s.read.canSave).toBe(false);
    expect(s.read.missing).toEqual(
      // 欄の名前は詳細の表と同じ（#377 のデザインレビュー 3）
      expect.arrayContaining(['イン（原資産）', '決済（原資産）']),
    );
    const press = pressOf(s.read, {
      editing: true,
      reading: false,
      splitMore: true,
      pricesOnPage: true,
    });
    expect(press).toEqual({
      kind: 'fix',
      target: { field: 'entryPrice', place: 'page', elementId: 'record-entry' },
    });
    const shown = shownErrors(s.read, true, { option: true });
    expect([shown.entryPrice, shown.exitPrice]).toEqual(['入力してください', '入力してください']);
    await c.save();
    expect(fake.calls.filter((x) => x.method === 'PUT')).toEqual([]);
    expect(isPendingReview((fake.trades[0] as StoredTrade).record)).toBe(true);
  });
});
