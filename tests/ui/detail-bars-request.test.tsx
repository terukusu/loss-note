// 取引の詳細の足の依頼（#404・設計書 C121 の AC-5 の E1・E2・E5・E7）: 詳細の controller で取引を開き、画面の hook の層
// （useBarsRequest）と同じ純関数（barsRequestState）と依頼の controller を通して、hook を持たない TradeDetailView を要素の木に
// 展開して見る。値はすべて架空
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import { barsIds } from '../../ui/src/components/BarsChart';
import { BarsRequestView, type BarsRequestViewProps } from '../../ui/src/components/BarsRequest';
import { BARS_REQUEST_TEXT, barsRequestIds, barsRequestState } from '../../ui/src/lib/bars-request';
import {
  type BarsRequestController,
  createBarsRequestController,
} from '../../ui/src/lib/bars-request-controller';
import { createEditController } from '../../ui/src/lib/edit-controller';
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
    onSaved: (_id, req, updatedAt) => c.applyBarsRequest(req, updatedAt),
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
    onPress: (op) => void rc.send(s.trade.id, op),
  };
}

function view(c: DetailController, rc: BarsRequestController): Node[] {
  const s = c.getState();
  const barsRequest = requestProps(c, rc);
  return expand(
    <TradeDetailView
      id={s.phase === 'ready' ? s.trade.id : 'x'}
      state={s}
      {...(barsRequest ? { barsRequest } : {})}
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
const press = (tree: Node[]) => ((action(tree) as El).props.onClick as () => void)();
const settle = () => new Promise((r) => setTimeout(r, 0));

const PLAIN = answeredPlain('d1', { summary: null });

describe('E1・E2 出せる → 依頼中 → 取り消す', () => {
  it('E1: ［チャートを作る］ を押すと PUT 1 本・「チャートを依頼中」と ［取り消す］。開き直しても依頼中', async () => {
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
    expect(line(tree)).toBe(BARS_REQUEST_TEXT.requested);
    expect(text(action(tree) as El)).toBe(BARS_REQUEST_TEXT.cancel);
    expect(action(tree)?.props['aria-label']).toBe('チャートの依頼を取り消す');
    // 作り直して読み直しても同じ（偽の API の GET は書いた印を返す）
    const c2 = make();
    await c2.load();
    const tree2 = view(c2, rc);
    expect(line(tree2)).toBe(BARS_REQUEST_TEXT.requested);
  });

  it('E2: ［取り消す］ → DELETE 1 本・［チャートを作る］ に戻る', async () => {
    const { c, rc, fake } = await open({ ...PLAIN, barsRequest: { requestedAt: at(10, 0) } });
    press(view(c, rc));
    await settle();
    expect(reqCalls(fake)).toEqual(['DELETE']);
    const tree = view(c, rc);
    expect(text(action(tree) as El)).toBe('チャートを作る');
    expect(line(tree)).toBe('');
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

  it('E7: 付けられなかった（priceMismatch）→ 理由の文と ［もう一度依頼する］。押すと PUT 1 本 → 依頼中', async () => {
    const t = {
      ...PLAIN,
      barsRequest: {
        requestedAt: at(10, 0),
        failure: { reason: 'priceMismatch' as const, at: at(11, 0) },
      },
    };
    const { c, rc, fake } = await open(t);
    let tree = view(c, rc);
    expect(line(tree)).toBe('足の価格が記録と合いませんでした');
    expect(text(action(tree) as El)).toBe('もう一度依頼する');
    press(tree);
    await settle();
    expect(reqCalls(fake)).toEqual(['PUT']);
    tree = view(c, rc);
    expect(line(tree)).toBe(BARS_REQUEST_TEXT.requested);
  });

  it('日付だけの取引: 文だけ・段の中にボタン 0 個', async () => {
    const t = answeredPlain('d6', {
      summary: null,
      entries: [{ price: 100.6, quantity: 1, day: '2026-01-15' } as never],
    });
    const { c, rc } = await open(t);
    const tree = view(c, rc);
    const sec = byId(tree, IDS.section) as El;
    expect(line(tree)).toBe('エントリーの時刻を入れるとチャートを作れます');
    expect(all([sec], (e) => e.type === 'button' && e.props.class !== 'info')).toEqual([]);
  });

  it('409 hasBars → 赤の 1 行・ボタンは残る（読み直さない）', async () => {
    const { c, rc, fake } = await open(PLAIN);
    // 開いた後に道具が足を付けた（偽の API の取引だけに要約を足す）
    fake.trades.splice(0, 1, { ...PLAIN, bars: answeredPlain('d1').bars } as StoredTrade);
    press(view(c, rc));
    await settle();
    const tree = view(c, rc);
    expect(text(byId(tree, IDS.error) as El)).toBe(
      'チャートはもう付いています。開き直すと表示されます。',
    );
    expect(action(tree)).toBeDefined();
    expect(
      fake.calls.filter((x) => x.method === 'GET' && x.path === '/api/trades/d1'),
    ).toHaveLength(1);
  });
});

describe('デザインレビューの直し', () => {
  it('スクショの無い取引はチャートの並びが 1 行「スクショなし」（依頼の段を 1 画面目へ）', async () => {
    const { c, rc } = await open(PLAIN);
    const tree = view(c, rc);
    expect(all(tree, hasClass('dcharts--none'))).toHaveLength(1);
  });

  it('依頼中: 破線の札「依頼中」・取り消しは 1 段軽い重さ', async () => {
    const { c, rc } = await open({ ...PLAIN, barsRequest: { requestedAt: at(10, 0) } });
    const tree = view(c, rc);
    const sec = byId(tree, IDS.section) as El;
    const badge = all([sec], hasClass('badge--pending'))[0] as El;
    expect(text(badge)).toBe('依頼中');
    expect(String(action(tree)?.props.class)).toContain('bars__reqact--quiet');
  });

  it('付けられなかった: 理由は誤りの 1 行の形', async () => {
    const t = {
      ...PLAIN,
      barsRequest: { requestedAt: 1, failure: { reason: 'noBars' as const, at: 2 } },
    };
    const { c, rc } = await open(t);
    expect(String((byId(view(c, rc), IDS.line) as El).props.class)).toContain('field__error');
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
