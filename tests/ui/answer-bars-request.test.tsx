// 答えの画面の足の依頼（#404・設計書 C121 の AC-5 の E3・E4・E5。#417 の C125 = 置き場・［時刻を入れる］・時刻の段の 1 行）: 答えの controller（編集の controller の answer の形）で振り返り待ちを
// 開き、画面の hook の層（useBarsRequest）と同じ純関数と依頼の controller を通して、hook を持たない TradeAnswerView を要素の木に
// 展開して見る。日付だけの取引は共有の合成の fixture `tests/fixtures/records/date-only.json`（値は架空）
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  InstrumentRecord,
  PendingTradeRecord,
  StoredTrade,
  TradeSnapshot,
} from '../../core/record';
import type { BarsRequestViewProps } from '../../ui/src/components/BarsRequest';
import { focusFixField } from '../../ui/src/components/RecordParts';
import {
  answerBarsRequestState,
  barsRequestIds,
  failureFixOf,
  TIMES_SAVED_TEXT,
} from '../../ui/src/lib/bars-request';
import {
  type BarsRequestController,
  createBarsRequestController,
} from '../../ui/src/lib/bars-request-controller';
import { clocksOf, entryClockTyped, firstDayEntryIndex } from '../../ui/src/lib/date-only-view';
import { createEditController, type EditController } from '../../ui/src/lib/edit-controller';
import { CHART_NO_SOURCE_TEXT } from '../../ui/src/lib/price-data';
import type { Draft, DraftAction } from '../../ui/src/lib/record-form';
import { createRequest } from '../../ui/src/lib/request';
import { ENTRY_CLOCK_ID } from '../../ui/src/lib/submit-check';
import {
  ANSWER_TIMES_ID,
  type AnswerFlow,
  TradeAnswerView,
  type TradeAnswerViewProps,
} from '../../ui/src/pages/TradeAnswer';
import { notFoundState } from '../../ui/src/pages/TradeDetail';
import { defaultAccount } from './helpers/accounts';
import { BARS_DOC, plainPending } from './helpers/bars-examples';
import {
  all,
  byId,
  type El,
  expand,
  hasClass,
  type Node,
  orderOf,
  text,
} from './helpers/bars-tree';
import { createFakeApi } from './helpers/fake-api';
import { US30 } from './helpers/trade-examples';

const FIXTURE = JSON.parse(
  readFileSync(new URL('../fixtures/records/date-only.json', import.meta.url), 'utf8'),
) as { readonly pending: PendingTradeRecord; readonly timed: PendingTradeRecord };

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

function storedOf(id: string, record: PendingTradeRecord): StoredTrade<PendingTradeRecord> {
  return {
    id,
    schemaVersion: 3,
    createdAt: 1_800_000_000_000,
    updatedAt: 1_800_000_000_000,
    snapshot: SNAP,
    record: { ...record, instrumentId: IID },
  };
}

/** エントリーも決済も日付だけの振り返り待ち */
const DAY = storedOf('ab1', FIXTURE.pending);
/** 同じ事実で時刻つきの振り返り待ち */
const TIMED = storedOf('ab2', FIXTURE.timed);

const IDS = barsRequestIds('answer');
const noop = () => {};
const FLOW: AnswerFlow = { progress: '1 / 3 件', label: '次へ（残り 2 件）', onNext: noop };
const set = <K extends keyof Draft>(field: K, value: Draft[K]): DraftAction =>
  ({ type: 'set', field, value }) as DraftAction;

async function open(t: StoredTrade, extra: Parameters<typeof createFakeApi>[0] = {}) {
  const fake = createFakeApi({ trades: [t], instruments: [X, US30], accounts: ACCOUNTS, ...extra });
  const c = createEditController({
    api: fake.api,
    id: t.id,
    mode: 'answer',
    prepare: async () => ({ ok: false, reason: 'decode' }) as never,
    preview: async () => {
      throw new Error('使わない');
    },
  });
  await c.load();
  expect(c.getState().phase).toBe('editing');
  const rc = createBarsRequestController({
    request: createRequest(fake.api),
    onSaved: (_id, req, updatedAt) => c.applyBarsRequest(req, updatedAt),
  });
  return { c, rc, fake };
}

/** 画面の hook の層（useBarsRequest）が View に渡す props（保存した取引で決める） */
function requestProps(
  c: EditController,
  rc: BarsRequestController,
): Omit<BarsRequestViewProps, 'disabled'> | undefined {
  const t = c.getState().trade;
  const st = c.getState();
  // 画面の hook の層と同じ: 時・分を入れて保存する前（#417 のデザインレビュー 1）
  const typed =
    st.dayFields !== undefined &&
    st.savedClocks !== undefined &&
    entryClockTyped(st.dayFields, clocksOf(st.draft), st.savedClocks);
  const state = answerBarsRequestState(t, typed);
  if (state === null || t === null) return undefined;
  const ctl = rc.getState();
  const mine = ctl.tradeId === t.id;
  // 画面の hook の層と同じ: 最初の日付だけのエントリーの時・分の欄へ（#417 R3）
  const dayEntry = firstDayEntryIndex(c.getState().dayFields);
  return {
    prefix: 'answer',
    state,
    busy: ctl.busy,
    error: mine ? ctl.error : null,
    ...(dayEntry === null ? {} : { onEnterTime: () => focusFixField(ENTRY_CLOCK_ID(dayEntry)) }),
    fix: failureFixOf(
      state,
      dayEntry === null ? {} : { onTime: () => focusFixField(ENTRY_CLOCK_ID(dayEntry)) },
    ),
    onPress: (op) => void rc.send(t.id, op),
  };
}

function view(
  c: EditController,
  rc: BarsRequestController,
  over: Partial<TradeAnswerViewProps> = {},
): Node[] {
  const barsRequest = requestProps(c, rc);
  return expand(
    <TradeAnswerView
      id={c.getState().trade?.id ?? 'x'}
      state={c.getState()}
      {...(barsRequest ? { barsRequest } : {})}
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

const action = (tree: Node[]) => byId(tree, IDS.action) as El | undefined;
const line = (tree: Node[]) => text(byId(tree, IDS.line) as El);
/** 出どころの設定の無い API で押した後（アプリでは作れない。#441） */
const CANNOT_LINE = `${CHART_NO_SOURCE_TEXT.line}${CHART_NO_SOURCE_TEXT.why}`;
const settle = () => new Promise((r) => setTimeout(r, 0));
const reqCalls = (fake: { calls: readonly { path: string; method: string }[] }) =>
  fake.calls.filter((x) => x.path.endsWith('/bars-request')).map((x) => x.method);

const timesNote = (tree: Node[]) => text(all(tree, hasClass('record__timesnote'))[0] as El);

describe('E3・E4 日付だけの取引', () => {
  it('E3・2-6: 文「エントリーの時刻を入れるとチャートを作れます」と、見出しの行の右端に ［時刻を入れる］（ボタン 1 個）', async () => {
    const { c, rc } = await open(DAY);
    const tree = view(c, rc);
    const sec = byId(tree, IDS.section) as El;
    expect(sec).toBeDefined();
    expect(line(tree)).toBe('時刻を入れるとチャートを作れます');
    const buttons = all([sec], (e) => e.type === 'button' && e.props.class !== 'info');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.props.id).toBe(IDS.action);
    expect(buttons[0]?.props.type).toBe('button');
    expect(text(buttons[0] as El)).toBe('時刻を入れる');
    // 見出しの行の中（題の後ろ）
    const head = all([sec], hasClass('bars__reqhead'))[0] as El;
    expect(byId([head], IDS.action)).toBeDefined();
    expect(byId([head], IDS.title)).toBeDefined();
  });

  it('時・分を入れただけ（保存していない）では出せない（チャートは作れない）が、文は「時刻を保存すると」・操作なし（#417 のデザインレビュー 1）', async () => {
    const { c, rc } = await open(DAY);
    c.update(set('entryClocks', ['10:15']));
    const tree = view(c, rc);
    expect(line(tree)).toBe('時刻を保存するとチャートを作れます');
    expect(action(tree)).toBeUndefined();
    // 決済だけ・空に戻した → 出せないの文と ［時刻を入れる］
    c.update(set('entryClocks', ['']));
    c.update(set('exitClock', '15:00'));
    const back = view(c, rc);
    expect(line(back)).toBe('時刻を入れるとチャートを作れます');
    expect(text(action(back) as El)).toBe('時刻を入れる');
  });

  it('E4: ［時刻だけ先に保存］ の後は ［チャートを作る］。押すと PUT 1 本 → アプリでは作れない。下書きは残る', async () => {
    const { c, rc, fake } = await open(DAY);
    c.update({ type: 'fill', values: { lc: '980', lcMove: 'none' } });
    c.update(set('entryClocks', ['10:15']));
    await c.saveTimes();
    let tree = view(c, rc);
    expect(text(action(tree) as El)).toBe('チャートを作る');
    ((action(tree) as El).props.onClick as () => void)();
    await settle();
    expect(reqCalls(fake)).toEqual(['PUT']);
    tree = view(c, rc);
    expect(line(tree)).toBe(CANNOT_LINE);
    const s = c.getState();
    expect(s.draft.lc).toBe('980');
    expect(s.phase).toBe('editing');
    expect(s.trade?.barsRequest?.requestedAt).toBeTypeOf('number');
  });

  // R4 が決めるのは依頼する前の時点（押した後は上の段が替わったので今の文 = コードレビュー 2）
  it('4-1（AC-6・依頼する前）: エントリー 10:15 を ［時刻だけ先に保存］ → 上の依頼の段を指す 1 行・［チャートを作る］', async () => {
    const { c, rc } = await open(DAY);
    expect(timesNote(view(c, rc))).toBe('');
    c.update(set('entryClocks', ['10:15']));
    await c.saveTimes();
    const tree = view(c, rc);
    expect(timesNote(tree)).toBe(TIMES_SAVED_TEXT.toRequest);
    expect(timesNote(tree)).toBe(
      '時刻を保存しました。上の「当時のチャート」からチャートを作れます',
    );
    expect(text(action(tree) as El)).toBe('チャートを作る');
  });

  it('4-2（AC-6）: 決済 15:00 だけを ［時刻だけ先に保存］ → 「時刻を保存しました」・出せないのまま', async () => {
    const { c, rc } = await open(DAY);
    c.update(set('exitClock', '15:00'));
    await c.saveTimes();
    const tree = view(c, rc);
    expect(c.getState().timesSaved).toBe(true);
    expect(timesNote(tree)).toBe('時刻を保存しました');
    expect(line(tree)).toBe('時刻を入れるとチャートを作れます');
    expect(text(action(tree) as El)).toBe('時刻を入れる');
  });
});

describe('［時刻を入れる］（#417 R3・AC-5）', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('3-1: 押すと同じ画面の最初の日付だけのエントリーの時・分の欄へフォーカス・見える所へ・要求 0 本', async () => {
    const { c, rc, fake } = await open(DAY);
    const tree = view(c, rc);
    // 時・分の欄は同じ画面にある
    expect(byId(tree, ENTRY_CLOCK_ID(0))).toBeDefined();
    const before = fake.calls.length;
    const seen: string[] = [];
    const el = {
      getAttribute: () => null,
      scrollIntoView: () => seen.push('scroll'),
      focus: () => seen.push('focus'),
    };
    vi.useFakeTimers();
    vi.stubGlobal('document', {
      getElementById: (id: string) => {
        seen.push(id);
        return id === ENTRY_CLOCK_ID(0) ? el : null;
      },
    });
    ((action(tree) as El).props.onClick as () => void)();
    vi.runAllTimers();
    expect(seen).toEqual(['record-entry-time', 'scroll', 'focus']);
    // 要求を送らない（URL は画面の hook の層が触らない = nav を呼ばない）
    expect(fake.calls.length).toBe(before);
  });

  it('3-2: エントリー [時刻あり, 日付だけ] は出せる = ［チャートを作る］（［時刻を入れる］ は出ない）', async () => {
    const mixed = storedOf('ab3', {
      ...FIXTURE.pending,
      entries: [
        { price: 1000, quantity: 50, time: Date.UTC(2026, 10, 2, 1, 0) },
        { day: '2026-11-02', price: 1010, quantity: 50 },
      ],
    } as PendingTradeRecord);
    const { c, rc } = await open(mixed);
    const tree = view(c, rc);
    expect(text(action(tree) as El)).toBe('チャートを作る');
    expect(line(tree)).toBe('');
  });
});

describe('置き場・E5', () => {
  // AC-1: 要約 → チャートの 2 枠 → 依頼の段 → LC の枠 → 2 つのタップ（→「時刻」の段）
  const orderOfParts = (tree: Node[]) =>
    [
      ['charts', hasClass('rcharts')],
      ['request', (e: El) => e.props.id === IDS.section],
      ['lc', hasClass('record__lc')],
      ['taps', hasClass('record__taps')],
      ['times', (e: El) => e.props.id === ANSWER_TIMES_ID],
    ]
      .map(([name, pred]) => [name, orderOf(tree, pred as (e: El) => boolean)] as const)
      .filter(([, i]) => i >= 0)
      .sort((a, b) => a[1] - b[1])
      .map(([name]) => name)
      .join(',');

  it('1-1: 時刻のある取引 → 2 枠の後ろ・LC の枠の前に ［チャートを作る］', async () => {
    const { c, rc } = await open(TIMED);
    const tree = view(c, rc);
    expect(text(action(tree) as El)).toBe('チャートを作る');
    expect(orderOfParts(tree)).toBe('charts,request,lc,taps');
  });

  it('1-2: 日付だけの取引 → 2 枠の後ろ・LC の枠の前（「時刻」の段は最後）', async () => {
    const { c, rc } = await open(DAY);
    expect(orderOfParts(view(c, rc))).toBe('charts,request,lc,taps,times');
  });

  it('E5: 要約のある取引には依頼の段が無い', async () => {
    const t = plainPending('ab5');
    const { c, rc } = await open(t, { bars: { [t.id]: BARS_DOC } });
    expect(byId(view(c, rc), IDS.section)).toBeUndefined();
  });

  it('保存中は押せない（disabled）', async () => {
    const { c, rc } = await open(TIMED);
    const saving = { ...c.getState(), phase: 'saving' as const };
    const barsRequest = requestProps(c, rc);
    const tree = expand(
      <TradeAnswerView
        id={TIMED.id}
        state={saving}
        {...(barsRequest ? { barsRequest } : {})}
        flow={FLOW}
        hidden={new Set()}
        notFound={notFoundState()}
        onUpdate={noop}
        onSave={noop}
        onReload={noop}
        onRelogin={noop}
        onCancel={noop}
      />,
    );
    expect(action(tree)?.props.disabled).toBe(true);
  });

  it('［時刻だけ先に保存］ の送信中も押せない', async () => {
    const { c, rc } = await open(TIMED);
    const st = { ...c.getState(), timesSaving: true as const };
    const barsRequest = requestProps(c, rc);
    const tree = expand(
      <TradeAnswerView
        id={TIMED.id}
        state={st}
        {...(barsRequest ? { barsRequest } : {})}
        flow={FLOW}
        hidden={new Set()}
        notFound={notFoundState()}
        onUpdate={noop}
        onSave={noop}
        onReload={noop}
        onRelogin={noop}
        onCancel={noop}
      />,
    );
    expect(action(tree)?.props.disabled).toBe(true);
  });

  it('applyBarsRequest は保存した取引の最上位だけを替え、下書き・判定のプレビューは同じ', async () => {
    const { c } = await open(TIMED);
    c.update({ type: 'fill', values: { lc: '980' } });
    const before = c.getState();
    c.applyBarsRequest({ requestedAt: 7 }, (before.trade?.updatedAt ?? 0) + 1);
    const after = c.getState();
    expect(after.trade?.barsRequest).toEqual({ requestedAt: 7 });
    expect(after.trade?.record).toBe(before.trade?.record);
    expect(after.draft).toBe(before.draft);
    expect(after.preview).toBe(before.preview);
    expect(after.read).toBe(before.read);
    // chartNow は渡した値だけ（前の値を残さない。#431 の再レビュー 13）
    c.applyBarsRequest({ requestedAt: 8 }, undefined, null, true);
    expect(c.getState().trade?.chartNow).toBe(true);
    c.applyBarsRequest({ requestedAt: 9 });
    expect('chartNow' in (c.getState().trade ?? {})).toBe(false);
    c.applyBarsRequest(null);
    expect('barsRequest' in (c.getState().trade ?? {})).toBe(false);
  });
});
