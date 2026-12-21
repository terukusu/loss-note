// 答えの画面の足の依頼（#404・設計書 C121 の AC-5 の E3・E4・E5）: 答えの controller（編集の controller の answer の形）で振り返り待ちを
// 開き、画面の hook の層（useBarsRequest）と同じ純関数と依頼の controller を通して、hook を持たない TradeAnswerView を要素の木に
// 展開して見る。日付だけの取引は共有の合成の fixture `tests/fixtures/records/date-only.json`（値は架空）
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type {
  InstrumentRecord,
  PendingTradeRecord,
  StoredTrade,
  TradeSnapshot,
} from '../../core/record';
import type { BarsRequestViewProps } from '../../ui/src/components/BarsRequest';
import {
  answerBarsRequestState,
  BARS_REQUEST_TEXT,
  barsRequestIds,
} from '../../ui/src/lib/bars-request';
import {
  type BarsRequestController,
  createBarsRequestController,
} from '../../ui/src/lib/bars-request-controller';
import { createEditController, type EditController } from '../../ui/src/lib/edit-controller';
import type { Draft, DraftAction } from '../../ui/src/lib/record-form';
import { createRequest } from '../../ui/src/lib/request';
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
  const state = answerBarsRequestState(t);
  if (state === null || t === null) return undefined;
  const ctl = rc.getState();
  const mine = ctl.tradeId === t.id;
  return {
    prefix: 'answer',
    state,
    busy: ctl.busy,
    error: mine ? ctl.error : null,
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
const settle = () => new Promise((r) => setTimeout(r, 0));
const reqCalls = (fake: { calls: readonly { path: string; method: string }[] }) =>
  fake.calls.filter((x) => x.path.endsWith('/bars-request')).map((x) => x.method);

describe('E3・E4 日付だけの取引', () => {
  it('E3: 文「エントリーの時刻を入れるとチャートを作れます」だけ・段の中にボタン 0 個', async () => {
    const { c, rc } = await open(DAY);
    const tree = view(c, rc);
    const sec = byId(tree, IDS.section) as El;
    expect(sec).toBeDefined();
    expect(line(tree)).toBe('エントリーの時刻を入れるとチャートを作れます');
    expect(all([sec], (e) => e.type === 'button' && e.props.class !== 'info')).toEqual([]);
  });

  it('時・分を入れただけ（保存していない）では出せないのまま', async () => {
    const { c, rc } = await open(DAY);
    c.update(set('entryClocks', ['10:15']));
    expect(line(view(c, rc))).toBe('エントリーの時刻を入れるとチャートを作れます');
  });

  it('E4: ［時刻だけ先に保存］ の後は ［チャートを作る］。押すと PUT 1 本 → 依頼中。下書きは残る', async () => {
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
    expect(line(tree)).toBe(BARS_REQUEST_TEXT.requested);
    const s = c.getState();
    expect(s.draft.lc).toBe('980');
    expect(s.phase).toBe('editing');
    expect(s.trade?.barsRequest?.requestedAt).toBeTypeOf('number');
  });
});

describe('置き場・E5', () => {
  it('時刻のある取引: ［チャートを作る］ が 2 つのタップの後ろ（LC の枠より後）', async () => {
    const { c, rc } = await open(TIMED);
    const tree = view(c, rc);
    expect(text(action(tree) as El)).toBe('チャートを作る');
    const isReq = (e: El) => e.props.id === IDS.section;
    const lc = orderOf(tree, hasClass('record__lc'));
    const taps = orderOf(tree, hasClass('record__taps'));
    const req = orderOf(tree, isReq);
    expect(lc).toBeGreaterThanOrEqual(0);
    expect(lc < taps && taps < req).toBe(true);
  });

  it('日付だけの取引: 依頼の段は「時刻」の段の後ろ', async () => {
    const { c, rc } = await open(DAY);
    const tree = view(c, rc);
    const times = orderOf(tree, (e) => e.props.id === ANSWER_TIMES_ID);
    const req = orderOf(tree, (e) => e.props.id === IDS.section);
    expect(times).toBeGreaterThanOrEqual(0);
    expect(times < req).toBe(true);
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
    c.applyBarsRequest(null);
    expect('barsRequest' in (c.getState().trade ?? {})).toBe(false);
  });
});
