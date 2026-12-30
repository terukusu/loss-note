// 取引の詳細の足の依頼（#404・設計書 C121 の AC-5 の E1・E2・E5・E7）: 詳細の controller で取引を開き、画面の hook の層
// （useBarsRequest）と同じ純関数（barsRequestState）と依頼の controller を通して、hook を持たない TradeDetailView を要素の木に
// 展開して見る。値はすべて架空
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import { barsIds } from '../../ui/src/components/BarsChart';
import { BarsRequestView, type BarsRequestViewProps } from '../../ui/src/components/BarsRequest';
import {
  barsRequestIds,
  barsRequestState,
  failureFixHrefs,
  failureFixOf,
  shotHref,
} from '../../ui/src/lib/bars-request';
import {
  type BarsRequestController,
  createBarsRequestController,
} from '../../ui/src/lib/bars-request-controller';
import { DETAIL_CHARTS_ADD, DETAIL_PART_EDIT } from '../../ui/src/lib/detail-view';
import { createEditController } from '../../ui/src/lib/edit-controller';
import { editBlock } from '../../ui/src/lib/edit-form';
import { CHART_NO_SOURCE_TEXT } from '../../ui/src/lib/price-data';
import { createRequest } from '../../ui/src/lib/request';
import {
  createTradeDetailController,
  type DetailController,
} from '../../ui/src/lib/trade-detail-controller';
import { notFoundState, TradeDetailView } from '../../ui/src/pages/TradeDetail';
import { TradeEditView } from '../../ui/src/pages/TradeEdit';
import { defaultAccount } from './helpers/accounts';
import { answeredPlain, at, OPT_K, plainPending } from './helpers/bars-examples';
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
import { createFakeApi, type FakeOptions } from './helpers/fake-api';
import { US30 } from './helpers/trade-examples';

const IDS = barsRequestIds('detail');
const noop = () => {};

async function open(t: StoredTrade, over: Partial<FakeOptions> = {}) {
  const fake = createFakeApi({
    trades: [t],
    instruments: [US30, OPT_K],
    accounts: [defaultAccount(1_000_000)],
    ...over,
  });
  const make = () =>
    createTradeDetailController({
      api: fake.api,
      id: t.id,
      preview: async () => {
        throw new Error('使わない');
      },
    });
  const c = make();
  await c.load();
  // 画面の hook の層と同じ: 送れたら詳細の controller に写す
  const rc = createBarsRequestController({
    request: createRequest(fake.api),
    onSaved: (_id, req, updatedAt, bars, now, prices, proxy) =>
      c.applyBarsRequest(req, updatedAt, bars, now, prices, proxy),
  });
  return { c, rc, fake, make };
}

/** 画面の hook の層（useBarsRequest）が View に渡す依頼の props（段を出さない取引は undefined） */
function requestProps(
  c: DetailController,
  rc: BarsRequestController,
): Omit<BarsRequestViewProps, 'disabled'> | undefined {
  const s = c.getState();
  if (s.phase !== 'ready') return undefined;
  const state = barsRequestState(s.trade);
  if (state === null) return undefined;
  const ctl = rc.getState();
  const mine = ctl.tradeId === s.trade.id;
  return {
    prefix: 'detail',
    state,
    busy: ctl.busy,
    error: mine ? ctl.error : null,
    shot: shotHref(s.trade, editBlock(s.trade) === null),
    // 画面の hook の層と同じ: 付けられなかったの直す場所（#417 のデザインレビュー 2）
    fix: failureFixOf(state, {
      hrefs: failureFixHrefs(s.trade, editBlock(s.trade) === null),
    }),
    onPress: (op) => void rc.send(s.trade.id, op),
  };
}

function view(c: DetailController, rc: BarsRequestController, editDraft = false): Node[] {
  const s = c.getState();
  const barsRequest = requestProps(c, rc);
  return expand(
    <TradeDetailView
      id={s.phase === 'ready' ? s.trade.id : 'x'}
      state={s}
      {...(barsRequest ? { barsRequest } : {})}
      {...(editDraft ? { editDraft } : {})}
      hidden={new Set()}
      notFound={notFoundState()}
      onDelete={noop}
      onReloadChart={noop}
      onReload={noop}
      onRelogin={noop}
    />,
  );
}

const reqCalls = (fake: { calls: readonly { path: string; method: string }[] }) =>
  fake.calls.filter((x) => x.path.endsWith('/bars-request')).map((x) => x.method);
const action = (tree: Node[]) => byId(tree, IDS.action) as El | undefined;
const line = (tree: Node[]) => text(byId(tree, IDS.line) as El);
/** 出どころの設定の無い API で押した後（アプリでは作れない。#441） */
const CANNOT_LINE = `${CHART_NO_SOURCE_TEXT.line}${CHART_NO_SOURCE_TEXT.why}`;
const press = (tree: Node[]) => ((action(tree) as El).props.onClick as () => void)();
const settle = () => new Promise((r) => setTimeout(r, 0));

const PLAIN = answeredPlain('d1', { summary: null });

describe('E1・E2 作れる → アプリでは作れない', () => {
  it('E1: ［チャートを作る］ を押すと PUT 1 本・言い切る文と理由。待たせる文も取り消しも無い。開き直しても同じ', async () => {
    const { c, rc, fake, make } = await open(PLAIN);
    let tree = view(c, rc);
    expect(byId(tree, IDS.section)).toBeDefined();
    expect(text(action(tree) as El)).toBe('チャートを作る');
    expect(line(tree)).toBe('');
    // 開くだけでは要求しない
    expect(reqCalls(fake)).toEqual([]);
    press(tree);
    await settle();
    expect(reqCalls(fake)).toEqual(['PUT']);
    tree = view(c, rc);
    expect(line(tree)).toBe(CANNOT_LINE);
    expect(action(tree)).toBeUndefined();
    // 作り直して読み直しても同じ（偽の API の GET は書いた印を返す）
    const c2 = make();
    await c2.load();
    const tree2 = view(c2, rc);
    expect(line(tree2)).toBe(CANNOT_LINE);
  });

  it('E2: アプリでは作れない取引から ［スクショを入れる］ で編集のチャートへ', async () => {
    const { c, rc } = await open({ ...PLAIN, barsRequest: { requestedAt: at(10, 0) } });
    const shot = byId(view(c, rc), IDS.shot) as El;
    expect(text(shot)).toBe('スクショを入れる');
    expect(shot.props.href).toBe('/trades/d1/edit?part=charts');
  });

  it('applyBarsRequest は最上位の印と updatedAt だけを替える（判定・記録は同じ）', async () => {
    const { c } = await open(PLAIN);
    const before = c.getState();
    if (before.phase !== 'ready') throw new Error('ready でない');
    c.applyBarsRequest({ requestedAt: 5 }, before.trade.updatedAt + 10);
    const after = c.getState();
    if (after.phase !== 'ready') throw new Error('ready でない');
    expect(after.trade.barsRequest).toEqual({ requestedAt: 5 });
    expect(after.trade.updatedAt).toBe(before.trade.updatedAt + 10);
    expect(after.trade.record).toBe(before.trade.record);
    expect(after.summary).toBe(before.summary);
    expect(after.charts).toBe(before.charts);
    c.applyBarsRequest(null);
    const cleared = c.getState();
    if (cleared.phase !== 'ready') throw new Error('ready でない');
    expect('barsRequest' in cleared.trade).toBe(false);
  });
});

describe('E5・E7 ほかの状態', () => {
  it('E5: 要約のある取引には依頼の段が無く、当時の足の id はそのまま', async () => {
    const t = answeredPlain('d5');
    const { c, rc } = await open(t);
    const tree = view(c, rc);
    expect(byId(tree, IDS.section)).toBeUndefined();
    expect(all(tree, hasClass('bars--request'))).toEqual([]);
    expect(barsRequestState(t)).toBeNull();
    expect(barsIds('detail').section).toBe('detail-bars');
  });

  it('E7: 作れなかった（priceMismatch）→ 理由の文と ［もう一度作る］。押すと PUT 1 本', async () => {
    const t = {
      ...PLAIN,
      barsRequest: {
        requestedAt: at(10, 0),
        failure: { reason: 'priceMismatch' as const, at: at(11, 0) },
      },
    };
    const { c, rc, fake } = await open(t);
    let tree = view(c, rc);
    // 理由だけ（直す場所のボタンが見出しの行にあるので、次にすることの 1 行は出さない。#428 のデザインレビュー 5）
    expect(line(tree)).toBe('チャートの価格がイン・決済と合いませんでした');
    expect(text(action(tree) as El)).toBe('もう一度作る');
    press(tree);
    await settle();
    expect(reqCalls(fake)).toEqual(['PUT']);
    tree = view(c, rc);
    expect(line(tree)).toBe(CANNOT_LINE);
  });

  it('日付だけの取引: 文だけ・段の中にボタン 0 個', async () => {
    const t = answeredPlain('d6', {
      summary: null,
      entries: [{ price: 100.6, quantity: 1, day: '2026-01-15' } as never],
    });
    const { c, rc } = await open(t);
    const tree = view(c, rc);
    const sec = byId(tree, IDS.section) as El;
    expect(line(tree)).toBe('時刻を入れるとチャートを作れます');
    expect(all([sec], (e) => e.type === 'button' && e.props.class !== 'info')).toEqual([]);
  });

  it('409 hasBars（開いた後にできていた）→ 1 回だけ読み直して、段が当時の足に替わる（#431）', async () => {
    const { c, rc, fake } = await open(PLAIN);
    // 開いた後に道具が足を付けた（偽の API の取引だけに要約を足す）
    fake.trades.splice(0, 1, { ...PLAIN, bars: answeredPlain('d1').bars } as StoredTrade);
    press(view(c, rc));
    await settle();
    const tree = view(c, rc);
    expect(byId(tree, IDS.section)).toBeUndefined();
    const s = c.getState();
    expect(s.phase === 'ready' && s.trade.bars).toBeTruthy();
    expect(
      fake.calls.filter((x) => x.method === 'GET' && x.path === '/api/trades/d1'),
    ).toHaveLength(2);
  });
});

// #417 AC-2: 見出しの行の右端の操作（見える文字・読み上げ）と状態の行（詳細の 2-1〜2-5）
describe('依頼の段の形（#417 AC-2・詳細）', () => {
  const head = (tree: Node[]) =>
    all([byId(tree, IDS.section) as El], hasClass('bars__reqhead'))[0] as El;
  const render = (state: BarsRequestViewProps['state'], timeHref?: string) =>
    expand(
      <BarsRequestView
        prefix="detail"
        state={state}
        busy={null}
        error={null}
        {...(timeHref ? { timeHref } : {})}
        onPress={noop}
      />,
    );
  it.each([
    ['2-1 出せる', { kind: 'ready' }, undefined, 'チャートを作る', undefined, ''],
    [
      '2-2 アプリでは作れない',
      { kind: 'cannot', reason: 'noSymbol', product: 'future' },
      undefined,
      null,
      undefined,
      'この取引のチャートは、アプリでは作れませんこの先物に対応する相場データがありません',
    ],
    [
      '2-3 付けられなかった',
      { kind: 'failed', reason: 'priceMismatch' },
      undefined,
      'もう一度作る',
      undefined,
      'チャートの価格がイン・決済と合いませんでしたイン・決済を確認してから、もう一度作れます',
    ],
    [
      '2-4 出せない（行き先あり）',
      { kind: 'noTime' },
      '/trades/d1/edit',
      '時刻を入れる',
      undefined,
      '時刻を入れるとチャートを作れます',
    ],
    [
      '2-5 出せない（行き先なし）',
      { kind: 'noTime' },
      undefined,
      null,
      undefined,
      '時刻を入れるとチャートを作れます',
    ],
  ] as const)('%s', (_n, state, timeHref, label, name, lineText) => {
    const tree = render(state, timeHref);
    const a = byId(tree, IDS.action) as El | undefined;
    if (label === null) expect(a).toBeUndefined();
    else {
      // 操作は見出しの行の中（題と同じ行・右端）
      expect(byId([head(tree)], IDS.action)).toBe(a);
      expect(text(a as El)).toBe(label);
      expect(a?.props['aria-label']).toBe(name);
    }
    expect(line(tree)).toBe(lineText);
  });
});

describe('デザインレビューの直し', () => {
  it('スクショの無い取引はチャートの並びが 1 行「スクショなし」（依頼の段を 1 画面目へ）', async () => {
    const { c, rc } = await open(PLAIN);
    const tree = view(c, rc);
    expect(all(tree, hasClass('dcharts--none'))).toHaveLength(1);
  });

  it('#417 R6 6-1（AC-8）: スクショなしの行の操作は「＋ スクショ」（＋ のアイコン・読み上げ「スクショを追加」・行き先は編集の画面のチャートの部分）', async () => {
    const { c, rc } = await open(PLAIN);
    const row = all(view(c, rc), hasClass('dcharts__nonerow'))[0] as El;
    const links = all([row], (e) => e.type === 'a');
    expect(links).toHaveLength(1);
    const a = links[0] as El;
    expect(text(a)).toBe('スクショ');
    expect(all([a], (e) => e.type === 'svg' && hasClass('icon')(e))).toHaveLength(1);
    expect(a.props['aria-label']).toBe('スクショを追加');
    expect(a.props.href).toBe('/trades/d1/edit?part=charts');
    expect(String(a.props.class)).toContain('btn--secondary');
    expect(DETAIL_CHARTS_ADD.part).toBe(DETAIL_PART_EDIT.charts.part);
  });

  it('#417 R6 6-1: 書きかけがあれば今と同じ添え（読み上げ「スクショを追加（入力の途中あり）」と点）', async () => {
    const { c, rc } = await open(PLAIN);
    const row = all(view(c, rc, true), hasClass('dcharts__nonerow'))[0] as El;
    const a = all([row], (e) => e.type === 'a')[0] as El;
    expect(a.props['aria-label']).toBe('スクショを追加（入力の途中あり）');
    expect(all([a], hasClass('draftdot'))).toHaveLength(1);
  });

  it('アプリでは作れない: 札・動く印・［取り消す］ が無く、文は role="status"・誤りの形ではない（#441）', async () => {
    const { c, rc } = await open({ ...PLAIN, barsRequest: { requestedAt: at(10, 0) } });
    const tree = view(c, rc);
    const sec = byId(tree, IDS.section) as El;
    for (const cls of ['badge--pending', 'wait__spin', 'wait__dot', 'field__error'])
      expect(all([sec], hasClass(cls)), cls).toEqual([]);
    expect((byId(tree, IDS.line) as El).props.role).toBe('status');
    expect(text(sec)).not.toMatch(/待ち|できたら|取り消す/);
  });

  it('付けられなかった（writeRejected）: 理由は誤りの 1 行の形・次にすることなし（1 行）', async () => {
    const t = {
      ...PLAIN,
      barsRequest: { requestedAt: 1, failure: { reason: 'writeRejected' as const, at: 2 } },
    };
    const { c, rc } = await open(t);
    const lineEl = byId(view(c, rc), IDS.line) as El;
    const reason = all([lineEl], hasClass('bars__reqreason'));
    expect(reason).toHaveLength(1);
    expect(String((reason[0] as El).props.class)).toContain('field__error');
    expect(text(reason[0] as El)).toBe('チャートを保存できませんでした');
    expect(all([lineEl], hasClass('bars__reqnext'))).toEqual([]);
  });

  it('作れなかった（priceMismatch・#417 AC-7）: 直す場所が無ければ、理由（誤りの形）とその下に次にすること（注記の形）の 2 行', () => {
    const lineEl = byId(
      expand(
        <BarsRequestView
          prefix="detail"
          state={{ kind: 'failed', reason: 'priceMismatch' }}
          busy={null}
          error={null}
          onPress={noop}
        />,
      ),
      IDS.line,
    ) as El;
    const kids = all(
      [lineEl],
      (e) => hasClass('bars__reqreason')(e) || hasClass('bars__reqnext')(e),
    );
    expect(kids.map((e) => text(e))).toEqual([
      'チャートの価格がイン・決済と合いませんでした',
      'イン・決済を確認してから、もう一度作れます',
    ]);
    expect(String((kids[1] as El).props.class)).not.toContain('field__error');
  });

  it('出せない: 時刻を入れに行く先があれば ［時刻を入れる］（リンク）', () => {
    const tree = expand(
      <BarsRequestView
        prefix="detail"
        state={{ kind: 'noTime' }}
        busy={null}
        error={null}
        timeHref="/trades/d1/edit"
        onPress={noop}
      />,
    );
    const a = byId(tree, IDS.action) as El;
    expect(a.type).toBe('a');
    expect(a.props.href).toBe('/trades/d1/edit');
    expect(text(a)).toBe('時刻を入れる');
  });

  it('別の取引を送っている間（分割で右を替えた）も押せない形', () => {
    const tree = expand(
      <BarsRequestView
        prefix="detail"
        state={{ kind: 'ready' }}
        busy="request"
        error={null}
        onPress={noop}
      />,
    );
    expect(byId(tree, IDS.action)?.props['aria-disabled']).toBe('true');
  });

  it('できた足が何の値か（chartProxy）も写す（日経平均VI の先物。開いたまま IV の足が付いたとき。#484）', async () => {
    const { c } = await open({ ...PLAIN, chartProxy: 'nikkeivi' });
    const s = c.getState();
    if (s.phase !== 'ready') throw new Error('ready でない');
    const bars = { timeframe: '4h' as const, count: 1, firstTime: 1, lastTime: 1 };
    c.applyBarsRequest(null, s.trade.updatedAt + 1, bars, false, null, 'nikkeiviIv');
    const after = c.getState();
    if (after.phase !== 'ready') throw new Error('ready でない');
    expect(after.trade).toMatchObject({ bars, chartProxy: 'nikkeiviIv' });
  });

  it('applyBarsRequest は updatedAt を古い値に戻さない', async () => {
    const { c } = await open(PLAIN);
    const s = c.getState();
    if (s.phase !== 'ready') throw new Error('ready でない');
    c.applyBarsRequest({ requestedAt: 5 }, s.trade.updatedAt - 100);
    const after = c.getState();
    if (after.phase !== 'ready') throw new Error('ready でない');
    expect(after.trade.updatedAt).toBe(s.trade.updatedAt);
  });
});

describe('置き場', () => {
  const isReq = (e: El) => e.props.id === IDS.section;
  it('判定のカード → チャートの並び → 依頼の段 → 「なぜ」のカード（同じ .detail の子として並ぶ）', async () => {
    const { c, rc } = await open(PLAIN);
    const tree = view(c, rc);
    const verdict = orderOf(tree, hasClass('verdict'));
    const charts = orderOf(tree, hasClass('dcharts'));
    const req = orderOf(tree, isReq);
    const why = orderOf(tree, hasClass('dwhy'));
    expect(verdict).toBeGreaterThanOrEqual(0);
    expect(verdict < charts && charts < req && req < why).toBe(true);
    const detail = all(tree, hasClass('detail'))[0] as El;
    const kids = detail.children.filter((n): n is El => typeof n !== 'string');
    const ix = (p: (e: El) => boolean) => kids.findIndex(p);
    expect(ix(isReq)).toBe(ix(hasClass('dcharts')) + 1);
    expect(ix(hasClass('dwhy'))).toBe(ix(isReq) + 1);
  });

  it('振り返り待ち: 主のボタン ［答えを入れる］ のまま、依頼のボタンは 2 番目の重さ', async () => {
    const { c, rc } = await open(plainPending('d7', { summary: null }));
    const tree = view(c, rc);
    const btn = action(tree) as El;
    expect(String(btn.props.class)).toContain('btn--secondary');
    expect(String(btn.props.class)).not.toContain('btn--primary');
    expect(all(tree, hasClass('pendingcard__group'))).toHaveLength(1);
  });
});

describe('編集の画面には出さない', () => {
  it('要約の無い取引の編集の画面に依頼の段が無い（どの id の接頭辞でも .bars--request が 0）', async () => {
    const fake = createFakeApi({
      trades: [PLAIN],
      instruments: [US30, OPT_K],
      accounts: [defaultAccount(1_000_000)],
    });
    const c = createEditController({
      api: fake.api,
      id: PLAIN.id,
      prepare: async () => ({ ok: false, reason: 'decode' }) as never,
      preview: async () => {
        throw new Error('使わない');
      },
    });
    await c.load();
    expect(c.getState().phase).toBe('editing');
    const tree = expand(
      <TradeEditView
        id={PLAIN.id}
        state={c.getState()}
        hidden={new Set()}
        notFound={notFoundState()}
        onUpdate={noop}
        onSave={noop}
        onReload={noop}
        onRelogin={noop}
      />,
    );
    expect(all(tree, hasClass('bars--request'))).toEqual([]);
    expect(all(tree, (e) => String(e.props.id ?? '').endsWith('-bars-request'))).toEqual([]);
    // 編集の画面の hook の層は依頼の hook を呼ばない
    const src = readFileSync(new URL('../../ui/src/pages/TradeEdit.tsx', import.meta.url), 'utf8');
    expect(src).not.toContain('BarsRequest');
  });
});

// #417 のデザインレビュー 2: 付けられなかった理由ごとの直す場所への道（tonal の小さいボタン・見出しの行の外）
describe('直す場所への道（詳細）', () => {
  const failedTrade = (
    reason: 'priceMismatch' | 'currencyMismatch' | 'noBarAtTime' | 'noBars',
  ) => ({
    ...PLAIN,
    barsRequest: { requestedAt: 1, failure: { reason, at: 2 } },
  });
  it.each([
    ['priceMismatch', 'イン・決済を直す', '/trades/d1/edit'],
    ['currencyMismatch', '銘柄の設定', '/settings/instruments'],
    ['noBarAtTime', '時刻を直す', '/trades/d1/edit'],
    ['noBars', null, null],
  ] as const)('%s → %s', async (reason, label, href) => {
    const { c, rc } = await open(failedTrade(reason));
    const tree = view(c, rc);
    const fix = byId(tree, IDS.fix) as El | undefined;
    if (label === null) {
      expect(fix).toBeUndefined();
      return;
    }
    expect(fix?.type).toBe('a');
    expect(fix?.props.href).toBe(href);
    expect(text(fix as El)).toBe(label);
    // 見出しの行の操作は直す場所（2 番目の重さ）、［もう一度作る］ は理由の下（#428 のデザインレビュー 5）。次にすることの 1 行は
    // ボタンと同じことを言うので出さない
    expect(String(fix?.props.class)).toContain('btn--secondary');
    const head = all([byId(tree, IDS.section) as El], hasClass('bars__reqhead'))[0] as El;
    expect(byId([head], IDS.fix)).toBeDefined();
    expect(byId([head], IDS.action)).toBeUndefined();
    const below = all([byId(tree, IDS.section) as El], hasClass('bars__reqfix'))[0] as El;
    expect(text(byId([below], IDS.action) as El)).toBe('もう一度作る');
    expect(all([byId(tree, IDS.line) as El], hasClass('bars__reqnext'))).toEqual([]);
  });
  it('出せる・依頼中には道が無い', async () => {
    const { c, rc } = await open(PLAIN);
    expect(byId(view(c, rc), IDS.fix)).toBeUndefined();
  });
});
