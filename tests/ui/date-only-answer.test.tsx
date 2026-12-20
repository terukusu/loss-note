// 後から時刻を入れる（Issue #393 PR-C の AC-12・AC-13・AC-14・KEEP-6・設計書 C116）: 日付だけの欄の読み（readDraft の dayFields）・
// 保存の本文（mergeRecord・sentRecord）・［時刻だけ先に保存］ の本文（timesOnlyRecord）と controller・答えの画面の「時刻」の段。
// 本文は共有の合成の fixture `tests/fixtures/records/date-only.json`（値は架空）
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import { dayEndOf } from '../../core/date-only';
import {
  ANSWER_KEYS,
  type InstrumentRecord,
  isPendingReview,
  type PendingTradeRecord,
  type StoredTrade,
  type TradeRecord,
  type TradeSnapshot,
} from '../../core/record';
import { DayClockField } from '../../ui/src/components/TradeFields';
import { applicable } from '../../ui/src/lib/chat-fill';
import { type DayFields, dayFieldsOf } from '../../ui/src/lib/date-only-view';
import { groupActionOf } from '../../ui/src/lib/detail-view';
import {
  ANSWER_TAKEN,
  createEditController,
  type EditState,
  TIMES_SAVE_FAILED,
} from '../../ui/src/lib/edit-controller';
import {
  answerMergedOf,
  draftFromPending,
  draftFromStored,
  editContext,
  mergedOf,
  sentRecord,
  timesOnlyRecord,
} from '../../ui/src/lib/edit-form';
import { linkable } from '../../ui/src/lib/position-group';
import {
  type Draft,
  type DraftAction,
  MSG,
  readDraft,
  summarize,
} from '../../ui/src/lib/record-form';
import { Link } from '../../ui/src/lib/router';
import { streakModel } from '../../ui/src/lib/streak';
import { firstFix } from '../../ui/src/lib/submit-check';
import {
  ANSWER_SUBMIT_ID,
  ANSWER_TIMES_ID,
  ANSWER_TIMES_SAVE_ID,
  ANSWER_TIMES_TEXT,
  type AnswerFlow,
  TradeAnswerView,
  type TradeAnswerViewProps,
} from '../../ui/src/pages/TradeAnswer';
import { notFoundState } from '../../ui/src/pages/TradeDetail';
import { defaultAccount } from './helpers/accounts';
import { createFakeApi } from './helpers/fake-api';
import { closedInfoTip } from './helpers/info-tip';
import { pendingOf, SNAP_1M, stored, T_1110, US30 } from './helpers/trade-examples';

const node = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, enc: 'utf8'): string } };
  }
).process;
const FIXTURE = JSON.parse(
  node
    .getBuiltinModule('node:fs')
    .readFileSync(new URL('../fixtures/records/date-only.json', import.meta.url), 'utf8'),
) as {
  readonly pending: PendingTradeRecord;
  readonly answered: TradeRecord;
  readonly timed: PendingTradeRecord;
};

const IID = 'instX';
const X = {
  id: IID,
  name: '架空株X',
  underlying: '9999',
  underlyingKind: 'stock',
  productForm: 'spotCfd',
  priceCurrency: 'JPY',
  multiplier: 1,
  quantityStep: 1,
  createdAt: 1,
  updatedAt: 1,
} as InstrumentRecord;
const SNAP: TradeSnapshot = {
  instrument: {
    multiplier: 1,
    quantityStep: 1,
    priceCurrency: 'JPY',
    underlyingKind: 'stock',
    productForm: 'spotCfd',
  },
  capitalYen: 1_000_000,
  riskTolerancePct: 1,
  accountCurrency: 'JPY',
};
const ACCOUNTS = [defaultAccount(1_000_000)];

function storedOf<R extends TradeRecord | PendingTradeRecord>(
  id: string,
  record: R,
): StoredTrade<R> {
  return {
    id,
    schemaVersion: record.pendingReview === true ? 3 : 1,
    createdAt: 1_800_000_000_000,
    updatedAt: 1_800_000_000_000,
    snapshot: SNAP,
    record: { ...record, instrumentId: IID },
  };
}

const pending = storedOf('p1', FIXTURE.pending);
const answered = storedOf('a1', FIXTURE.answered);
/** 同じ事実で時刻つきの振り返り待ち（日本時間 11/02 10:15・11/05 14:00） */
const timedPending = storedOf('p3', FIXTURE.timed);
/** 2 つのエントリーの日付だけの振り返り待ち（11/02・11/04。架空の値） */
const pendingTwo = storedOf('p2', {
  ...FIXTURE.pending,
  entries: [
    { day: '2026-11-02', price: 1000, quantity: 100 },
    { day: '2026-11-04', price: 990, quantity: 100 },
  ],
} as PendingTradeRecord);

const END_5 = dayEndOf('2026-11-05') as number;
/** 日本時間 2026-11-02 10:15 = 01:15Z */
const T_10_15 = Date.UTC(2026, 10, 2, 1, 15);
const DAYS: DayFields = { entries: ['2026-11-02'], exit: '2026-11-05' };
/** LC 980・2 つのタップ（AC-13 の答え） */
const ANSWERS: Partial<Draft> = { lc: '980', lcMove: 'none', timeframeChange: 'none' };

function readOf(t: StoredTrade<PendingTradeRecord>, over: Partial<Draft>) {
  const ctx = editContext(t, [X], ACCOUNTS);
  const initial = draftFromPending(t, [X]);
  const draft = { ...initial, ...over };
  return { ctx, initial, draft, read: readDraft(draft, ctx) };
}

describe('readDraft の日付だけの欄（契約の表）', () => {
  it('dayFields は保存済みから: エントリー 11/02・決済 11/05', () => {
    expect(editContext(pending, [X]).dayFields).toEqual(DAYS);
    expect(dayFieldsOf(pendingTwo.record)).toEqual({
      entries: ['2026-11-02', '2026-11-04'],
      exit: '2026-11-05',
    });
  });

  it('時・分が空: エントリーは day・決済は dateOnly と日の終わり・足りない欄に時刻を数えない', () => {
    const { read, initial } = readOf(pending, ANSWERS);
    expect(initial.entryTime).toBe('');
    expect(initial.exitTime).toBe('');
    expect(initial.entryClocks).toEqual(['']);
    expect(initial.exitClock).toBe('');
    expect(read.missing).not.toContain('決済の時刻');
    const b = read.body;
    expect(b?.entries[0]).toEqual({ price: 1000, quantity: 100, day: '2026-11-02' });
    expect(b?.exit.time).toBe(END_5);
    expect(b?.exit.dateOnly).toBe(true);
    expect(read.dayFields?.exitDateOnly).toBe(true);
  });

  it('エントリーに 10:15: その日付の日本時間の時刻・day なし・決済は日付だけのまま', () => {
    const { read } = readOf(pending, { ...ANSWERS, entryClocks: ['10:15'] });
    expect(read.body?.entries[0]).toEqual({ price: 1000, quantity: 100, time: T_10_15 });
    expect(read.body?.exit.dateOnly).toBe(true);
  });

  it('決済に 14:00: 日本時間 14:00 = 05:00Z・dateOnly なし（送るとき false）', () => {
    const { read } = readOf(pending, { ...ANSWERS, exitClock: '14:00' });
    expect(read.body?.exit.time).toBe(Date.UTC(2026, 10, 5, 5));
    expect(read.body?.exit.dateOnly).toBeUndefined();
    expect(read.dayFields?.exitDateOnly).toBe(false);
  });

  it('同じ日付で エントリー 14:01 > 決済 14:00: エントリーの時刻の誤り・本文なし', () => {
    const same = storedOf('p4', {
      ...FIXTURE.pending,
      entries: [{ day: '2026-11-05', price: 1000, quantity: 100 }],
    } as PendingTradeRecord);
    const { read } = readOf(same, { ...ANSWERS, entryClocks: ['14:01'], exitClock: '14:00' });
    expect(read.errors.entryTime).toBe(MSG.entryAfterExit);
    expect(read.body).toBeUndefined();
  });

  it('時・分の形が読めない: 誤り・本文なし・押した後の移り先はエントリーの時刻の欄', () => {
    const { read } = readOf(pending, { ...ANSWERS, entryClocks: ['25:00'] });
    expect(read.errors.entryTime).toBe(MSG.notClock);
    expect(read.body).toBeUndefined();
    expect(read.dayFields?.errorAt).toBe(0);
    expect(firstFix(read, { timesOnPage: { entry: true, exit: true } })).toEqual({
      field: 'entryTime',
      place: 'page',
      elementId: 'record-entry-time',
    });
  });

  it('2 つ目のエントリーの誤りは record-entry-time-1 へ', () => {
    const { read } = readOf(pendingTwo, { ...ANSWERS, entryClocks: ['10:00', '9:5'] });
    expect(read.dayFields?.errorAt).toBe(1);
    expect(firstFix(read, { timesOnPage: { entry: true, exit: true } })?.elementId).toBe(
      'record-entry-time-1',
    );
  });

  it('dayFields なし（時刻つき）: 本文に dateOnly・day の鍵なし', () => {
    const { read, ctx } = readOf(timedPending, ANSWERS);
    expect(ctx.dayFields).toBeUndefined();
    expect('dateOnly' in (read.body?.exit ?? {})).toBe(false);
    expect('day' in (read.body?.entries[0] ?? {})).toBe(false);
  });
});

describe('保存の本文（mergeRecord・sentRecord）', () => {
  it('AC-13: 時・分が空のまま答えを入れた本文は日付だけのまま・判定は時刻つきの同じ値と一致', () => {
    const { ctx, initial, draft, read } = readOf(pending, ANSWERS);
    const merged = answerMergedOf(pending, initial, draft, read, IID, ctx);
    expect(merged?.entries[0]).toEqual({ price: 1000, quantity: 100, day: '2026-11-02' });
    expect(merged?.exit.time).toBe(END_5);
    expect(merged?.exit.dateOnly).toBe(true);
    const t = readOf(timedPending, ANSWERS);
    const mergedTimed = answerMergedOf(timedPending, t.initial, t.draft, t.read, IID, t.ctx);
    const a = summarize({ record: merged as TradeRecord, snapshot: SNAP });
    const b = summarize({ record: mergedTimed as TradeRecord, snapshot: SNAP });
    expect(a.judgment?.grade).toBeDefined();
    expect(a.judgment?.grade).toBe(b.judgment?.grade);
    expect(a.judgment?.reasons).toEqual(b.judgment?.reasons);
    expect(a.r).toBe(b.r);
    expect(a.oneRYen).toBe(b.oneRYen);
  });

  it('2 つのエントリー: 日付だけだった位置だけ本文の時刻・日付に替える', () => {
    const { ctx, initial, draft, read } = readOf(pendingTwo, {
      ...ANSWERS,
      entryClocks: ['', '09:30'],
    });
    const merged = answerMergedOf(pendingTwo, initial, draft, read, IID, ctx);
    expect(merged?.entries).toEqual([
      { day: '2026-11-02', price: 1000, quantity: 100 },
      { price: 990, quantity: 100, time: Date.UTC(2026, 10, 4, 0, 30) },
    ]);
  });

  it('sentRecord: 日付だけの欄のある取引は dateOnly を true / false で必ず送る・無ければ形を変えない', () => {
    const { ctx, initial, draft, read } = readOf(pending, { ...ANSWERS, exitClock: '14:00' });
    const merged = answerMergedOf(pending, initial, draft, read, IID, ctx) as TradeRecord;
    expect(sentRecord(merged, ctx.dayFields).exit.dateOnly).toBe(false);
    const empty = readOf(pending, ANSWERS);
    const m2 = answerMergedOf(pending, empty.initial, empty.draft, empty.read, IID, empty.ctx);
    expect(sentRecord(m2 as TradeRecord, DAYS).exit.dateOnly).toBe(true);
    const plain = timedPending.record as unknown as TradeRecord;
    expect(sentRecord(plain, undefined)).toBe(plain);
  });

  it('AC-14（純関数）: 答えのある日付だけの取引を何も変えずに直した本文は保存済みのまま', () => {
    const ctx = editContext(answered, [X], ACCOUNTS);
    const d = draftFromStored(answered, [X]);
    const read = readDraft(d, ctx);
    const merged = mergedOf(answered, d, d, read, IID, ctx) as TradeRecord;
    const sent = sentRecord(merged, ctx.dayFields);
    expect(sent.entries).toEqual(FIXTURE.answered.entries);
    expect(sent.exit.time).toBe(FIXTURE.answered.exit.time);
    expect(sent.exit.dateOnly).toBe(true);
  });
});

describe('timesOnlyRecord（［時刻だけ先に保存］ の本文）', () => {
  it('時・分だけを写し、答えの欄を持たず、振り返り待ちのまま', () => {
    const r = timesOnlyRecord(pending.record, { entryClocks: ['10:15'], exitClock: '' }, DAYS);
    expect(r?.pendingReview).toBe(true);
    expect(r?.entries[0]).toEqual({ price: 1000, quantity: 100, time: T_10_15 });
    expect(r?.exit.dateOnly).toBe(true);
    expect(r?.exit.time).toBe(END_5);
    for (const k of ANSWER_KEYS) expect(k in (r ?? {}), k).toBe(false);
  });

  it('読めない時・分・時刻の順が逆なら無し', () => {
    expect(timesOnlyRecord(pending.record, { entryClocks: ['25:00'] }, DAYS)).toBeUndefined();
    const same = {
      ...pending.record,
      entries: [{ day: '2026-11-05', price: 1000, quantity: 100 }],
    };
    expect(
      timesOnlyRecord(
        same as unknown as PendingTradeRecord,
        { entryClocks: ['14:01'], exitClock: '14:00' },
        { entries: ['2026-11-05'], exit: '2026-11-05' },
      ),
    ).toBeUndefined();
  });
});

function setup(trades: readonly StoredTrade[], extra: Parameters<typeof createFakeApi>[0] = {}) {
  const fake = createFakeApi({ trades, instruments: [X], accounts: ACCOUNTS, ...extra });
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
const set = <K extends keyof Draft>(field: K, value: Draft[K]): DraftAction =>
  ({ type: 'set', field, value }) as DraftAction;

describe('AC-12: ［時刻だけ先に保存］（答えの controller）', () => {
  it('PUT 1 本・?expect=pending・振り返り待ちのまま・答えの欄なし・エントリー 10:15（日本時間）・決済は日付だけ・下書きは残る', async () => {
    const { fake, make } = setup([pending]);
    const c = make(pending.id);
    await c.load();
    expect(c.getState().dayFields).toEqual(DAYS);
    c.update({ type: 'fill', values: { lc: '980', lcMove: 'none' } });
    c.update(set('entryClocks', ['10:15']));
    await c.saveTimes();
    const put = fake.calls.filter((x) => x.method === 'PUT');
    expect(put.map((x) => x.path)).toEqual([`/api/trades/${pending.id}?expect=pending`]);
    const body = put[0]?.body as Record<string, unknown> & {
      entries: { time?: number; day?: string }[];
      exit: { time: number; dateOnly?: boolean };
    };
    expect(body.pendingReview).toBe(true);
    for (const k of ANSWER_KEYS) expect(k in body, k).toBe(false);
    expect(body.entries[0]?.time).toBe(T_10_15);
    expect('day' in (body.entries[0] ?? {})).toBe(false);
    expect(body.exit.dateOnly).toBe(true);
    expect(body.exit.time).toBe(FIXTURE.pending.exit.time);
    const s = c.getState();
    expect(s.phase).toBe('editing');
    expect(s.timesSaved).toBe(true);
    expect(s.draft.lc).toBe('980');
    expect(s.draft.lcMove).toBe('none');
    expect(s.savedClocks).toEqual({ entries: ['10:15'], exit: '' });
    expect(isPendingReview((s.trade as StoredTrade).record)).toBe(true);
    // 欄の形は開いたときのまま（保存済みが時刻つきになっても、答えの保存で時刻を落とさない）
    expect(s.dayFields).toEqual(DAYS);
    // 時・分でない欄を変えても知らせは残る
    c.update(set('timeframeChange', 'none'));
    expect(c.getState().timesSaved).toBe(true);
    await c.save();
    const put2 = fake.calls.filter((x) => x.method === 'PUT');
    expect(put2).toHaveLength(2);
    const body2 = put2[1]?.body as {
      entries: { time?: number; day?: string }[];
      exit: { dateOnly?: boolean };
    };
    expect(body2.entries[0]?.time).toBe(T_10_15);
    expect(body2.exit.dateOnly).toBe(true);
    expect(c.getState().phase).toBe('saved');
  });

  it('時・分を変えたら「時刻を保存しました」が消える', async () => {
    const { make } = setup([pending]);
    const c = make(pending.id);
    await c.load();
    c.update(set('exitClock', '14:00'));
    await c.saveTimes();
    expect(c.getState().timesSaved).toBe(true);
    c.update(set('exitClock', '14:05'));
    expect(c.getState().timesSaved).toBeUndefined();
  });

  it('ほかの画面で答えが入った（409 notPending）: 理由の 1 行', async () => {
    const { fake, make } = setup([pending]);
    const c = make(pending.id);
    await c.load();
    // 開いた後にほかの画面で答えが入った
    const i = fake.trades.findIndex((t) => t.id === pending.id);
    (fake.trades as StoredTrade[])[i] = { ...answered, id: pending.id } as unknown as StoredTrade;
    c.update(set('entryClocks', ['10:15']));
    await c.saveTimes();
    expect(c.getState().phase).toBe('blocked');
    expect(c.getState().block).toBe(ANSWER_TAKEN);
  });

  it('通信の失敗: 誤りの 1 行・下書きは残る', async () => {
    const { make } = setup([pending], {
      failOnce: { [`PUT /api/trades/${pending.id}?expect=pending`]: 'throw' },
    });
    const c = make(pending.id);
    await c.load();
    c.update(set('entryClocks', ['10:15']));
    await c.saveTimes();
    const s = c.getState();
    expect(s.phase).toBe('editing');
    expect(s.error).toBe(TIMES_SAVE_FAILED);
    expect(s.draft.entryClocks).toEqual(['10:15']);
    expect(s.timesSaving).toBeUndefined();
  });

  it('時・分の誤りがある間は送らない', async () => {
    const { fake, make } = setup([pending]);
    const c = make(pending.id);
    await c.load();
    c.update(set('entryClocks', ['25:00']));
    await c.saveTimes();
    expect(fake.calls.filter((x) => x.method === 'PUT')).toEqual([]);
  });
});

describe('AC-13・AC-14（controller）', () => {
  it('AC-13: 時・分を空のまま答えを入れて保存 → 日付だけのまま・答えのある取引', async () => {
    const { fake, make } = setup([pending]);
    const c = make(pending.id);
    await c.load();
    c.update({ type: 'fill', values: ANSWERS });
    await c.save();
    const body = fake.calls.filter((x) => x.method === 'PUT')[0]?.body as {
      pendingReview: boolean;
      entries: { day?: string }[];
      exit: { dateOnly?: boolean; time: number };
    };
    expect(body.pendingReview).toBe(false);
    expect(body.entries[0]?.day).toBe('2026-11-02');
    expect(body.exit.dateOnly).toBe(true);
    expect(body.exit.time).toBe(END_5);
  });

  it('AC-14: 答えのある日付だけの取引を何も変えずに保存 → day・dateOnly: true・決済の時刻が保存済みと同じ', async () => {
    const { fake, make } = setup([answered]);
    const c = make(answered.id, 'edit');
    await c.load();
    expect(c.getState().phase).toBe('editing');
    await c.save();
    const put = fake.calls.filter((x) => x.method === 'PUT');
    expect(put.map((x) => x.path)).toEqual([`/api/trades/${answered.id}`]);
    const body = put[0]?.body as TradeRecord & { exit: { dateOnly?: boolean } };
    expect(body.entries[0]?.day).toBe('2026-11-02');
    expect('time' in (body.entries[0] ?? {})).toBe(false);
    expect(body.exit.dateOnly).toBe(true);
    expect(body.exit.time).toBe(FIXTURE.answered.exit.time);
  });
});

describe('AI に聞くの入力の案（D8）', () => {
  it('日付だけだった欄のエントリーの時刻・決済の時刻は案にしない', () => {
    const { read } = readOf(pending, ANSWERS);
    expect(applicable('entryTime', read)).toBe(false);
    expect(applicable('exitTime', read)).toBe(false);
    expect(applicable('exitPrice', read)).toBe(true);
    const t = readOf(timedPending, ANSWERS);
    expect(applicable('entryTime', t.read)).toBe(true);
    expect(applicable('exitTime', t.read)).toBe(true);
  });
});

// ── 答えの画面の描画（hook を持たない View を要素の木に展開して見る。answer-view.test.tsx と同じ形） ──

interface El {
  readonly type: string;
  readonly props: Record<string, unknown>;
  readonly children: Node[];
}
type Node = El | string;

function expand(v: unknown): Node[] {
  if (v === null || v === undefined || typeof v === 'boolean') return [];
  if (typeof v === 'string' || typeof v === 'number') return [String(v)];
  if (Array.isArray(v)) return v.flatMap(expand);
  const vn = v as VNode<Record<string, unknown>>;
  const tip = closedInfoTip(vn);
  if (tip) return expand(tip);
  if (vn.type === (Link as unknown)) {
    const { children, ...props } = vn.props ?? {};
    return [{ type: 'a', props, children: expand(children) }];
  }
  if (typeof vn.type === 'function') return expand((vn.type as (p: unknown) => unknown)(vn.props));
  const { children, ...props } = vn.props ?? {};
  return [{ type: String(vn.type), props, children: expand(children) }];
}
function all(nodes: Node[], pred: (e: El) => boolean, out: El[] = []): El[] {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (pred(n)) out.push(n);
    all(n.children, pred, out);
  }
  return out;
}
const text = (n: Node | Node[]): string =>
  Array.isArray(n) ? n.map(text).join('') : typeof n === 'string' ? n : text(n.children);
const byId = (tree: Node[], id: string) => all(tree, (e) => e.props.id === id)[0];
const noop = () => {};
const FLOW: AnswerFlow = { progress: '1 / 3 件', label: '次へ（残り 2 件）', onNext: noop };

function view(state: EditState, over: Partial<TradeAnswerViewProps> = {}): Node[] {
  return expand(
    <TradeAnswerView
      id={state.trade?.id ?? 'x'}
      state={state}
      flow={FLOW}
      hidden={new Set()}
      notFound={notFoundState()}
      onUpdate={noop}
      onSave={noop}
      onSaveTimes={noop}
      onReload={noop}
      onRelogin={noop}
      onCancel={noop}
      {...over}
    />,
  );
}

describe('答えの画面の「時刻」の段', () => {
  it('日付だけの欄のある取引: 段・日付の文字・時・分の欄（type=time）。取引の欄のシートには時刻の欄を出さない', async () => {
    const { make } = setup([pending]);
    const c = make(pending.id);
    await c.load();
    const tree = view(c.getState());
    const section = byId(tree, ANSWER_TIMES_ID) as El;
    expect(section).toBeDefined();
    expect(text(section)).toContain(ANSWER_TIMES_TEXT.title);
    expect(text(section)).toContain('2026/11/02');
    expect(text(section)).toContain('2026/11/05');
    const inputs = all([section], (e) => e.type === 'input');
    expect(inputs.map((i) => [i.props.id, i.props.type])).toEqual([
      ['record-entry-time', 'time'],
      ['record-exit-time', 'time'],
    ]);
    // 欄は段の中だけ（同じ id の欄が 2 つ無い）
    expect(all(tree, (e) => e.props.id === 'record-exit-time')).toHaveLength(1);
    expect(all(tree, (e) => e.props.type === 'datetime-local')).toEqual([]);
    // 時・分が保存済みと同じ間は ［時刻だけ先に保存］ を出さない
    expect(byId(tree, ANSWER_TIMES_SAVE_ID)).toBeUndefined();
    c.update(set('entryClocks', ['10:15']));
    const t2 = view(c.getState());
    expect(text(byId(t2, ANSWER_TIMES_SAVE_ID) as El)).toBe(ANSWER_TIMES_TEXT.save);
    await c.saveTimes();
    const t3 = view(c.getState());
    expect(byId(t3, ANSWER_TIMES_SAVE_ID)).toBeUndefined();
    const status = all(t3, (e) => e.props.role === 'status' && text(e) === ANSWER_TIMES_TEXT.saved);
    expect(status).toHaveLength(1);
  });

  it('2 つのエントリー: エントリーごとの欄と決済の欄', async () => {
    const { make } = setup([pendingTwo]);
    const c = make(pendingTwo.id);
    await c.load();
    const section = byId(view(c.getState()), ANSWER_TIMES_ID) as El;
    const ids = all([section], (e) => e.type === 'input').map((i) => i.props.id);
    expect(ids).toEqual(['record-entry-time', 'record-entry-time-1', 'record-exit-time']);
    expect(text(section)).toContain('2 つ目のエントリー');
    expect(text(section)).not.toContain('（任意）（任意）');
  });

  it('KEEP-6: 日付だけを持たない振り返り待ちには段も ［時刻だけ先に保存］ も無い', async () => {
    const plain = pendingOf(
      stored(
        'e1',
        {
          statementPnlYen: undefined,
          entries: [{ price: 100, quantity: 1 }],
          exit: {
            time: T_1110,
            price: 99,
            orderType: 'unknown',
            reason: 'other',
            gapSlip: 'unanswered',
          },
        },
        { snapshot: SNAP_1M },
      ),
    );
    const fake = createFakeApi({ trades: [plain], instruments: [US30], accounts: ACCOUNTS });
    const c = createEditController({ api: fake.api, id: plain.id, mode: 'answer' });
    await c.load();
    expect(c.getState().dayFields).toBeUndefined();
    expect(c.getState().draft.entryClocks).toBeUndefined();
    const tree = view(c.getState());
    expect(byId(tree, ANSWER_TIMES_ID)).toBeUndefined();
    expect(byId(tree, ANSWER_TIMES_SAVE_ID)).toBeUndefined();
    expect(text(tree)).not.toContain(ANSWER_TIMES_TEXT.save);
  });
});

describe('DayClockField', () => {
  it('日付の文字・欄の id・読み上げの説明（日付と日本時間）・誤りの aria-invalid', () => {
    const tree = expand(
      <DayClockField
        id="record-exit-time"
        label="決済の時刻"
        day="2026-11-05"
        value=""
        onInput={noop}
        error={MSG.notClock}
        info
      />,
    );
    const input = byId(tree, 'record-exit-time') as El;
    expect(input.props.type).toBe('time');
    expect(input.props.step).toBe(60);
    expect(input.props['aria-invalid']).toBe('true');
    expect(input.props['aria-describedby']).toBe('record-exit-time-day record-exit-time-error');
    const day = byId(tree, 'record-exit-time-day') as El;
    expect(text(day)).toContain('2026/11/05 の時刻（日本時間）');
    expect(text(tree)).toContain('決済の時刻（任意）');
    expect(text(tree)).toContain(MSG.notClock);
  });
});

describe('コードレビューの直し（#393 PR-C の Phase 4）', () => {
  it('1: 日付だけの取引は両建ての相手の候補にならず、［両建てに結ぶ］ も出さない', () => {
    expect(linkable(answered as unknown as StoredTrade)).toBe(false);
    expect(groupActionOf(answered, undefined)).toBeNull();
    const plain = storedOf('a2', {
      ...FIXTURE.answered,
      entries: [{ time: Date.UTC(2026, 10, 2, 1), price: 1000, quantity: 100 }],
      exit: { ...FIXTURE.answered.exit, time: Date.UTC(2026, 10, 5, 5) },
    } as unknown as TradeRecord);
    delete (plain.record.exit as { dateOnly?: true }).dateOnly;
    expect(linkable(plain as unknown as StoredTrade)).toBe(true);
    expect(groupActionOf(plain, undefined)).toBe('link');
  });

  it('2: ［時刻だけ先に保存］ の送信中は ［保存］ を押せず、文字で分かる', async () => {
    const { make } = setup([pending]);
    const c = make(pending.id);
    await c.load();
    const busy = { ...c.getState(), timesSaving: true } as EditState;
    const btn = byId(view(busy), ANSWER_SUBMIT_ID) as El;
    expect(btn.props.disabled).toBe(true);
    expect(text(btn)).toBe(ANSWER_TIMES_TEXT.saving);
    const idle = byId(view(c.getState()), ANSWER_SUBMIT_ID) as El;
    expect(idle.props.disabled).toBe(false);
  });

  /** ［時刻だけ先に保存］ でエントリーだけ時刻（日本時間 11/05 10:15:30）にした後に開き直した振り返り待ち（決済は日付だけのまま） */
  const halfTimed = storedOf('p6', {
    ...FIXTURE.pending,
    entries: [{ time: Date.UTC(2026, 10, 5, 1, 15, 30), price: 1000, quantity: 100 }],
  } as PendingTradeRecord);

  it('3: 決済の時・分がエントリーより前 → 決済の側の誤り・置き場は画面（決済の時・分の欄）', () => {
    const { read } = readOf(halfTimed, { ...ANSWERS, exitClock: '10:00' });
    expect(read.dayFields?.exit).toBe('2026-11-05');
    expect(read.errors.exitTime).toBe(MSG.exitBeforeEntry);
    expect(read.errors.entryTime).toBeUndefined();
    expect(read.body).toBeUndefined();
    const timesOnPage = { entry: false, exit: true };
    expect(firstFix(read, { timesOnPage })).toEqual({
      field: 'exitTime',
      place: 'page',
      elementId: 'record-exit-time',
    });
  });

  it('3: 同じ分なら readDraft は通し、答えの本文・時刻だけの本文はどちらも決済をエントリーの時刻にそろえる', () => {
    const { ctx, initial, draft, read } = readOf(halfTimed, { ...ANSWERS, exitClock: '10:15' });
    expect(read.errors.exitTime).toBeUndefined();
    const merged = answerMergedOf(halfTimed, initial, draft, read, IID, ctx) as TradeRecord;
    const entry = Date.UTC(2026, 10, 5, 1, 15, 30);
    expect(merged.entries[0]?.time).toBe(entry);
    expect(merged.exit.time).toBe(entry);
    expect(sentRecord(merged, ctx.dayFields).exit.dateOnly).toBe(false);
    const times = timesOnlyRecord(
      halfTimed.record,
      { exitClock: '10:15' },
      ctx.dayFields as DayFields,
    );
    expect(times?.exit.time).toBe(entry);
    expect(
      timesOnlyRecord(halfTimed.record, { exitClock: '10:00' }, ctx.dayFields as DayFields),
    ).toBeUndefined();
  });

  it('3: 日付だけのエントリーの側の欄だけ画面に置く（もとから時刻の欄の誤りは取引の欄のシートへ）', () => {
    const { read } = readOf(pending, { ...ANSWERS, entryClocks: ['25:00'] });
    expect(firstFix(read, { timesOnPage: { entry: false, exit: true } })?.place).not.toBe('page');
  });

  it('4: 直近の流れの点の読み上げの日付は日本時間の日付', () => {
    const manual = (id: string) =>
      storedOf(id, {
        ...FIXTURE.answered,
        source: 'manual',
      } as TradeRecord) as unknown as StoredTrade;
    const m = streakModel([manual('s1'), manual('s2')], new Set());
    expect(m?.dots[0]?.label.startsWith('2026/11/05 ')).toBe(true);
  });
});

describe('デザインレビューの直し（#393 PR-C の Phase 4b）', () => {
  it('主の ［保存］ だけで、入れた時・分も答えと一緒に保存する（［時刻だけ先に保存］ を押さなくてよい）', async () => {
    const { fake, make } = setup([pending]);
    const c = make(pending.id);
    await c.load();
    c.update({ type: 'fill', values: ANSWERS });
    c.update(set('entryClocks', ['10:15']));
    c.update(set('exitClock', '14:00'));
    await c.save();
    const put = fake.calls.filter((x) => x.method === 'PUT');
    expect(put).toHaveLength(1);
    const body = put[0]?.body as {
      pendingReview: boolean;
      entries: { time?: number; day?: string }[];
      exit: { time: number; dateOnly?: boolean };
    };
    expect(body.pendingReview).toBe(false);
    expect(body.entries[0]?.time).toBe(T_10_15);
    expect(body.exit.time).toBe(Date.UTC(2026, 10, 5, 5));
    expect(body.exit.dateOnly).toBe(false);
    expect(c.getState().phase).toBe('saved');
  });

  it('段は LC と 2 つのタップの後ろ・見出しに 1 回だけ「（任意）」と「i」・欄の名前は「エントリー」「決済」', async () => {
    const { make } = setup([pending]);
    const c = make(pending.id);
    await c.load();
    const tree = view(c.getState());
    const order = all(
      tree,
      (e) =>
        e.props.id === ANSWER_TIMES_ID ||
        e.props.class === 'record__lc' ||
        e.props.class === 'record__taps',
    ).map((e) => (e.props.id === ANSWER_TIMES_ID ? 'times' : String(e.props.class)));
    expect(order).toEqual(['record__lc', 'record__taps', 'times']);
    const section = byId(tree, ANSWER_TIMES_ID) as El;
    const s = text(section);
    expect(s.split('（任意）')).toHaveLength(2);
    const labels = all([section], (e) => e.type === 'label').map((e) => text(e));
    expect(labels).toEqual(['エントリー', '決済']);
    expect(all([section], (e) => String(e.props.class ?? '').includes('info-wrap'))).toHaveLength(
      1,
    );
  });
});
