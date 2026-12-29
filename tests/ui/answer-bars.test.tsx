// 振り返り待ちの答えの画面の足のデータから描いたチャート（#386・設計書 C112 の AC-1〜AC-6・KEEP-2）。DOM のライブラリを使わず、
// hook を持たない View を要素の木に展開して見る（answer-view.test.tsx と同じ作り。スクロールを持つ BarsChart は BarsChartView の
// スクロール 0・幅 360 に置き換える）。画面の hook の層（useBarsChart）がすることは、
// 同じ純関数（barsViewOf・barsStep）と足の controller を通して画面に戻す。値はすべて架空
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import {
  BARS_NEXT_ID,
  BARS_PREV_ID,
  BARS_SECTION_ID,
  BARS_STATUS_ID,
  BARS_SURFACE_ID,
  BARS_TITLE_ID,
  BarsChart,
  type BarsChartProps,
  BarsChartView,
  ZOOM_TEXT,
} from '../../ui/src/components/BarsChart';
import {
  BARS_FAILED,
  BARS_OUT_OF_RANGE,
  BARS_TITLE,
  BARS_UI_START,
  type BarsInput,
  type BarsUi,
  barsBandsOf,
  barsStartScroll,
  barsStep,
  barsViewOf,
  draftFacts,
  initialScrollPick,
  initialScrollSpan,
  MARK_TRI_H,
  MARK_TRI_W,
  parseBarsSummary,
} from '../../ui/src/lib/bars-chart';
import { type BarsController, createBarsController } from '../../ui/src/lib/bars-controller';
import { CHART_READ_NOTICE } from '../../ui/src/lib/chart-read';
import { createEditController, type EditController } from '../../ui/src/lib/edit-controller';
import { createRecordController } from '../../ui/src/lib/record-controller';
import { miniChartId } from '../../ui/src/lib/record-screen';
import { createRequest } from '../../ui/src/lib/request';
import { Link } from '../../ui/src/lib/router';
import { createTradeDetailController } from '../../ui/src/lib/trade-detail-controller';
import { TradeAnswerView, type TradeAnswerViewProps } from '../../ui/src/pages/TradeAnswer';
import { notFoundState } from '../../ui/src/pages/TradeDetail';
import { defaultAccount } from './helpers/accounts';
import {
  at,
  B,
  BARS_DOC,
  BARS_SUMMARY,
  OPT_K,
  optionPending,
  plainPending,
} from './helpers/bars-examples';
import { createFakeApi, type FakeApi, type FakeOptions } from './helpers/fake-api';
import { closedInfoTip } from './helpers/info-tip';
import { stored, US30 } from './helpers/trade-examples';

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
  if (vn.type === (BarsChart as unknown)) {
    return expand(
      BarsChartView({ ...(vn.props as unknown as BarsChartProps), scroll: 0, width: 360 }),
    );
  }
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
const cls = (e: El) => String(e.props.class ?? '').split(' ');
const noop = () => {};

/** 要素の祖先の並び（木の上から） */
function pathTo(nodes: Node[], id: string, up: El[] = []): El[] | null {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (n.props.id === id) return [...up, n];
    const found = pathTo(n.children, id, [...up, n]);
    if (found) return found;
  }
  return null;
}

/** 振り返り待ちを答えの画面の controller で開き、足の controller で足を読む（要約のある取引だけ = 画面の hook の層と同じ） */
async function open(t: StoredTrade, over: Partial<FakeOptions> = {}) {
  const fake = createFakeApi({
    trades: [t],
    instruments: [US30, OPT_K],
    accounts: [defaultAccount(1_000_000)],
    bars: { [t.id]: BARS_DOC },
    ...over,
  });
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
  const bc = createBarsController({ request: createRequest(fake.api) });
  const trade = c.getState().trade;
  if (parseBarsSummary(trade) && trade) await bc.load(trade.id);
  return { c, bc, fake };
}

/** 画面の hook の層が View に渡す足の props（純関数の結果。要約が無ければ undefined） */
function barsProps(
  c: EditController,
  bc: BarsController,
  ui: BarsUi = BARS_UI_START,
  onInput: (i: BarsInput) => void = noop,
): Omit<BarsChartProps, 'disabled'> | undefined {
  const s = c.getState();
  const view = barsViewOf(parseBarsSummary(s.trade), bc.getState(), draftFacts(s));
  return view ? { view, ui, onInput } : undefined;
}

function view(
  c: EditController,
  bc: BarsController,
  over: Partial<TradeAnswerViewProps> & { ui?: BarsUi; onInput?: (i: BarsInput) => void } = {},
): Node[] {
  const { ui, onInput, ...rest } = over;
  const bars = barsProps(c, bc, ui, onInput);
  return expand(
    <TradeAnswerView
      id={c.getState().trade?.id ?? 'x'}
      state={c.getState()}
      flow={{ progress: '1 / 3 件', label: '次へ（残り 2 件）', onNext: noop }}
      hidden={new Set()}
      notFound={notFoundState()}
      onUpdate={noop}
      onSave={noop}
      onReload={noop}
      onRelogin={noop}
      {...(bars ? { bars } : {})}
      {...rest}
    />,
  );
}

/** 足の押す面を指で押す（View の onClick に合成のイベント。入れ物の左 0・スクロール 0） */
function press(tree: Node[], index: number) {
  const surface = byId(tree, BARS_SURFACE_ID) as El;
  (surface.props.onClick as (ev: unknown) => void)({
    clientX: index * 8 + 4,
    clientY: 100,
    currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0 }), scrollLeft: 0 },
  });
}

/** 押した足を、画面の hook の層と同じ道で LC の欄へ（View → barsStep → controller.update） */
function pressAndApply(c: EditController, bc: BarsController, index: number) {
  let got: BarsInput | null = null;
  press(
    view(c, bc, {
      onInput: (i) => {
        got = i;
      },
    }),
    index,
  );
  expect(got).toEqual({ type: 'pick', index });
  const props = barsProps(c, bc);
  if (props?.view.kind !== 'chart') throw new Error('描いていない');
  const r = barsStep(BARS_UI_START, got as unknown as BarsInput, props.view);
  if (r.action) c.update(r.action);
  return r;
}

const D1 = plainPending('d1');

describe('AC-1 表示の条件（D1〜D6）', () => {
  const chartDrawn = (tree: Node[]) => byId(tree, BARS_SURFACE_ID) !== undefined;
  const hasShots = (tree: Node[]) =>
    all(tree, (e) => cls(e).includes('rcharts')).some(
      (sec) =>
        byId([sec], miniChartId('entry', 'answer')) !== undefined &&
        byId([sec], miniChartId('exit', 'answer')) !== undefined,
    );

  it('D1: 要約あり・エントリー 09:12 → 描く。スクショの 2 枠もある', async () => {
    const { c, bc, fake } = await open(D1);
    const tree = view(c, bc);
    expect(chartDrawn(tree)).toBe(true);
    expect(hasShots(tree)).toBe(true);
    expect(fake.calls.filter((x) => x.path.includes('/bars?')).map((x) => x.method)).toEqual([
      'GET',
    ]);
  });

  it('D2: 要約なし → 描いたチャートも 1 行も無く、足を読まない', async () => {
    const t = plainPending('d2', { summary: null });
    const { c, bc, fake } = await open(t);
    const tree = view(c, bc);
    expect(byId(tree, BARS_SECTION_ID)).toBeUndefined();
    expect(text(tree)).not.toContain(BARS_TITLE);
    expect(text(tree)).not.toContain(BARS_OUT_OF_RANGE);
    expect(text(tree)).not.toContain(BARS_FAILED);
    expect(hasShots(tree)).toBe(true);
    expect(fake.calls.filter((x) => x.path.includes('/bars'))).toEqual([]);
  });

  it('D3: 取引の欄でエントリーを 08:30 に直した → 描かずに 1 行', async () => {
    const { c, bc } = await open(D1);
    c.update({ type: 'set', field: 'entryTime', value: '2026-01-15T08:30' });
    const tree = view(c, bc);
    expect(chartDrawn(tree)).toBe(false);
    expect(text(byId(tree, BARS_SECTION_ID) as El)).toContain(BARS_OUT_OF_RANGE);
    expect(hasShots(tree)).toBe(true);
  });

  it('D4: エントリー 09:29 は描く / 09:30 は D3 と同じ 1 行', async () => {
    const t29 = plainPending('d4a', { entries: [{ price: 100.6, quantity: 1, time: at(9, 29) }] });
    const a = await open(t29);
    expect(chartDrawn(view(a.c, a.bc))).toBe(true);
    const t30 = plainPending('d4b', {
      entries: [{ price: 100.6, quantity: 1, time: at(9, 30) }],
      exit: { time: at(9, 40), price: 100.3 },
    });
    const b = await open(t30);
    const tree = view(b.c, b.bc);
    expect(chartDrawn(tree)).toBe(false);
    expect(text(byId(tree, BARS_SECTION_ID) as El)).toContain(BARS_OUT_OF_RANGE);
    expect(hasShots(tree)).toBe(true);
  });

  it.each([
    ['409', 409],
    ['通信の失敗', 'throw'],
  ] as const)(
    'D5: 足の読み出しの失敗（%s）→ 描かずに 1 行・LC を打って保存できる',
    async (_n, f) => {
      const { c, bc, fake } = await open(D1, { fail: { 'GET /api/trades/bars': f } });
      const tree = view(c, bc);
      expect(chartDrawn(tree)).toBe(false);
      expect(text(byId(tree, BARS_SECTION_ID) as El)).toContain(BARS_FAILED);
      expect(hasShots(tree)).toBe(true);
      c.update({
        type: 'fill',
        values: { lc: '99.8', brokenCondition: '架空', lcMove: 'none', timeframeChange: 'none' },
      });
      await c.save();
      expect(c.getState().phase).toBe('saved');
      expect(fake.calls.filter((x) => x.method === 'PUT').map((x) => x.path)).toEqual([
        '/api/trades/d1?expect=pending',
      ]);
    },
  );

  it('D6: エントリー 2 つ（09:12・09:22）→ 描き、エントリーの印は 2 つ', async () => {
    const t = plainPending('d6', {
      entries: [
        { price: 100.6, quantity: 1, time: at(9, 12) },
        { price: 100.1, quantity: 1, time: at(9, 22) },
      ],
      exit: { time: at(9, 24), price: 100.5 },
    });
    const { c, bc } = await open(t);
    const tree = view(c, bc);
    expect(chartDrawn(tree)).toBe(true);
    expect(hasShots(tree)).toBe(true);
    const marks = all(tree, (e) => e.props['data-mark'] === 'entry').map(
      (e) => e.props['data-index'],
    );
    expect(marks).toEqual([2, 4]);
  });

  it('読み込み中は描かずに同じ高さの面と 1 行（範囲の判定をしない）', async () => {
    const { c, fake } = await open(D1);
    const bc = createBarsController({ request: createRequest(fake.api) });
    fake.hold();
    const p = bc.load('d1');
    const tree = view(c, bc);
    expect(all(tree, (e) => cls(e).includes('bars__frame--wait'))).toHaveLength(1);
    // 枠は「足を押すと…」の行の分も含めた高さ（読み終わっても下の LC の欄が動かない。#431）
    expect(all(tree, (e) => cls(e).includes('bars--pick'))).toHaveLength(1);
    // 「足を押すと…」の行は空のまま場所を取る（時間足の行と順番が替わらない。#441）
    expect(all(tree, (e) => cls(e).includes('bars__pickrow')).map(text)).toEqual(['']);
    expect(text(tree)).toContain('足のデータを読み込んでいます…');
    fake.release();
    await p;
  });
});

describe('AC-2 見出し（D1）', () => {
  it('記号と出どころが同じ文字でも添えの key が重ならない（位置の key）', async () => {
    const { c, bc } = await open(D1, {
      bars: { d1: { ...BARS_DOC, symbol: 'SAME', source: 'SAME' } },
    });
    const props = barsProps(c, bc);
    if (!props) throw new Error('出ない');
    const vn = BarsChartView({ ...props, scroll: 0, width: 360 }) as VNode;
    /** 生の VNode の木から class の要素を探す（key は展開すると消えるため） */
    const find = (v: unknown, c: string): VNode | null => {
      if (Array.isArray(v)) {
        for (const x of v) {
          const f = find(x, c);
          if (f) return f;
        }
        return null;
      }
      if (typeof v !== 'object' || v === null) return null;
      const n = v as VNode<{ class?: string; children?: unknown }>;
      if (
        typeof n.type === 'string' &&
        String(n.props?.class ?? '')
          .split(' ')
          .includes(c)
      )
        return n;
      return find(n.props?.children, c);
    };
    const sub = find(vn, 'bars__sub') as VNode<{ children: VNode[] }>;
    const keys = sub.props.children.map((x) => x.key);
    expect(keys).toEqual([0, 1]);
    expect(text(expand(vn))).toContain('SAME · SAME');
  });

  it('見出し「当時のチャート」と時間足の札・記号 · 出どころの添え。スクショの 2 枠の section とは別', async () => {
    const { c, bc } = await open(D1);
    const tree = view(c, bc);
    const title = byId(tree, BARS_TITLE_ID) as El;
    expect(text(title)).toBe(BARS_TITLE);
    const section = byId(tree, BARS_SECTION_ID) as El;
    expect(section.type).toBe('section');
    expect(section.props['aria-labelledby']).toBe(BARS_TITLE_ID);
    const head = text(all([section], (e) => cls(e).includes('bars__head'))[0] as El);
    for (const s of ['5 分足', 'EXAMPLE:IDX1!', 'TradingView']) expect(head).toContain(s);
    expect(text(all([section], (e) => cls(e).includes('bars__tf'))[0] as El)).toBe('5 分足');
    // スクショの 2 枠と祖先を共有しない（描いたチャートの section の中にスクショの枠が無く、スクショの section の中に描いたチャートが無い）
    expect(all([section], (e) => cls(e).includes('rcharts'))).toEqual([]);
    const shots = all(tree, (e) => cls(e).includes('rcharts'))[0];
    expect(shots).toBeDefined();
    expect(byId([shots as El], miniChartId('entry', 'answer'))).toBeDefined();
    expect(pathTo(tree, BARS_SECTION_ID)?.some((e) => cls(e).includes('rcharts'))).toBe(false);
    expect(byId([shots as El], BARS_SECTION_ID)).toBeUndefined();
    expect(text(shots as El)).not.toContain(BARS_TITLE);
  });

  it('置き場は LC の枠のすぐ前（価格のある取引: スクショ → 当時の足 → LC / 価格の無い取引: 当時の足 → LC → スクショ）', async () => {
    const orderOf = (tree: Node[]) =>
      all(tree, (e) => {
        const k = cls(e);
        return k.includes('rcharts') || k.includes('record__lc') || e.props.id === BARS_SECTION_ID;
      }).map((e) =>
        e.props.id === BARS_SECTION_ID ? 'bars' : cls(e).includes('rcharts') ? 'shots' : 'lc',
      );
    const a = await open(D1);
    expect(orderOf(view(a.c, a.bc))).toEqual(['shots', 'bars', 'lc']);
    const b = await open(optionPending('m2'));
    expect(orderOf(view(b.c, b.bc))).toEqual(['bars', 'lc', 'shots']);
  });

  it('#417 R7 7-1（AC-9）: 2 枠の下の送信の注記は「チャートの画像は AI の提供元（Anthropic）に送ります。」で、その下に当時の足（送らない）', async () => {
    expect(CHART_READ_NOTICE).toBe('チャートの画像は AI の提供元（Anthropic）に送ります。');
    const { c, bc } = await open(D1);
    const tree = view(c, bc);
    const seen = all(
      tree,
      (e) => cls(e).includes('rcharts__notice') || e.props.id === BARS_SECTION_ID,
    );
    expect(seen.map((e) => (e.props.id === BARS_SECTION_ID ? 'bars' : text(e)))).toEqual([
      CHART_READ_NOTICE,
      'bars',
    ]);
  });
});

describe('AC-3 印と LC の横線（M1〜M4）', () => {
  const marks = (tree: Node[], kind: 'entry' | 'exit') =>
    all(tree, (e) => e.props['data-mark'] === kind).map((e) => ({
      index: e.props['data-index'],
      ...(e.props['data-price'] === undefined ? {} : { price: e.props['data-price'] }),
    }));
  const lcLine = (tree: Node[]) =>
    all(tree, (e) => cls(e).includes('bars__lc')).map((e) => e.props['data-lc']);

  it('M1: L・イン 100.6（09:12）・決済 100.3（09:22）→ b3 の 100.6・b5 の 100.3', async () => {
    const { c, bc } = await open(D1);
    const tree = view(c, bc);
    expect(marks(tree, 'entry')).toEqual([{ index: 2, price: 100.6 }]);
    expect(marks(tree, 'exit')).toEqual([{ index: 4, price: 100.3 }]);
  });

  it('LC が見えている足の値幅の外: 横線を引かず、下（上）の端に「LC 値 ↓（↑）」のラベル', async () => {
    const { c, bc } = await open(D1);
    c.update({ type: 'set', field: 'lc', value: '90' });
    const tree = view(c, bc);
    expect(lcLine(tree)).toEqual([]);
    const label = all(tree, (e) => cls(e).includes('bars__lclabel'));
    expect(label.map((e) => e.props['data-lc-edge'])).toEqual(['below']);
    expect(text(label)).toBe('LC 90 ↓');
    c.update({ type: 'set', field: 'lc', value: '120' });
    const up = all(view(c, bc), (e) => cls(e).includes('bars__lclabel'));
    expect(up.map((e) => e.props['data-lc-edge'])).toEqual(['above']);
    expect(text(up)).toBe('LC 120 ↑');
  });

  it('M2: 足を持つ取引・原資産の価格なし → b3・b5 に時刻の印だけ', async () => {
    const { c, bc } = await open(optionPending('m2'));
    const tree = view(c, bc);
    expect(marks(tree, 'entry')).toEqual([{ index: 2 }]);
    expect(marks(tree, 'exit')).toEqual([{ index: 4 }]);
  });

  it('M3: 決済 09:40 → エントリーの印だけ', async () => {
    const { c, bc } = await open(plainPending('m3', { exit: { time: at(9, 40), price: 100.3 } }));
    const tree = view(c, bc);
    expect(marks(tree, 'entry')).toEqual([{ index: 2, price: 100.6 }]);
    expect(marks(tree, 'exit')).toEqual([]);
  });

  it('M4: LC の欄 99.8 → 空 → 「LC なし」 → 「abc」で 99.8 の横線 → なし → なし → なし', async () => {
    const { c, bc } = await open(D1);
    c.update({ type: 'set', field: 'lc', value: '99.8' });
    expect(lcLine(view(c, bc))).toEqual([99.8]);
    c.update({ type: 'set', field: 'lc', value: '' });
    expect(lcLine(view(c, bc))).toEqual([]);
    c.update({ type: 'set', field: 'lcNone', value: true });
    expect(lcLine(view(c, bc))).toEqual([]);
    c.update({ type: 'set', field: 'lc', value: 'abc' });
    expect(lcLine(view(c, bc))).toEqual([]);
  });
});

describe('AC-4 押して LC（P1〜P10）', () => {
  const lcState = (c: EditController) => {
    const s = c.getState();
    return {
      lc: s.draft.lc,
      lcNone: s.draft.lcNone,
      lcMaxLoss: s.draft.lcMaxLoss,
      lcAfter: s.draft.lcAfter,
      error: s.read.errors.lc,
    };
  };
  const none = { lcNone: false, lcMaxLoss: false, lcAfter: '', error: undefined };

  it('P1: L・イン 100.6 で b1 → 99.8・誤りなし', async () => {
    const { c, bc } = await open(D1);
    pressAndApply(c, bc, 0);
    expect(lcState(c)).toEqual({ lc: '99.8', ...none });
  });

  it('P2: S・イン 100.6 で b4 → 101.2', async () => {
    const { c, bc } = await open(
      plainPending('p2', { side: 'S', exit: { time: at(9, 22), price: 100.9 } }),
    );
    pressAndApply(c, bc, 3);
    expect(lcState(c)).toEqual({ lc: '101.2', ...none });
  });

  it('P3: 決済 09:22 の後の b6 も押せる → 99.5', async () => {
    const { c, bc } = await open(D1);
    pressAndApply(c, bc, 5);
    expect(lcState(c)).toEqual({ lc: '99.5', ...none });
  });

  it('P4: L・イン 100.6 で b4 → 100.6（= イン）。インの逆側の誤りが出て保存できない・値は残る', async () => {
    const { c, bc } = await open(D1);
    pressAndApply(c, bc, 3);
    expect(lcState(c)).toEqual({
      ...none,
      lc: '100.6',
      error: 'ロングの LC はインより下にしてください',
    });
    expect(c.getState().read.canSave).toBe(false);
  });

  it('P5: 足を持つ取引・原資産の価格なし（基準 = b3 の終値 100.7）で b1 → 99.8 / b4 → 101.2', async () => {
    const a = await open(optionPending('p5'));
    pressAndApply(a.c, a.bc, 0);
    expect(a.c.getState().draft.lc).toBe('99.8');
    const b = await open(optionPending('p5b'));
    pressAndApply(b.c, b.bc, 3);
    expect(b.c.getState().draft.lc).toBe('101.2');
  });

  it('P6: 足を持つ取引・イン（原資産）100.4 で b3（終値 100.7）→ 100.9', async () => {
    const { c, bc } = await open(optionPending('p6'));
    c.update({ type: 'set', field: 'entryPrice', value: '100.4' });
    pressAndApply(c, bc, 2);
    expect(c.getState().draft.lc).toBe('100.9');
  });

  it('P7: L・「LC なし」を選んでいた → b1 で 99.8 が入り「LC なし」が外れる', async () => {
    const { c, bc } = await open(D1);
    c.update({ type: 'set', field: 'lcNone', value: true });
    expect(c.getState().draft.lcNone).toBe(true);
    pressAndApply(c, bc, 0);
    expect(lcState(c)).toEqual({ lc: '99.8', ...none });
  });

  it('P8: 足を持つ取引・「最大損失まで」を選んでいた → b1 で 99.8 が入り「最大損失まで」が外れる', async () => {
    const { c, bc } = await open(optionPending('p8'));
    c.update({ type: 'set', field: 'lcMaxLoss', value: true });
    expect(c.getState().draft.lcMaxLoss).toBe(true);
    pressAndApply(c, bc, 0);
    const s = lcState(c);
    expect([s.lc, s.lcMaxLoss, s.lcNone]).toEqual(['99.8', false, false]);
  });

  it('P9: L・イン 100.6（09:12）と 100.1（09:22）で b5 → 100.1。2 つ目のエントリーを名指す', async () => {
    const t = plainPending('p9', {
      entries: [
        { price: 100.6, quantity: 1, time: at(9, 12) },
        { price: 100.1, quantity: 1, time: at(9, 22) },
      ],
      exit: { time: at(9, 24), price: 100.5 },
    });
    const { c, bc } = await open(t);
    pressAndApply(c, bc, 4);
    expect(lcState(c)).toEqual({
      ...none,
      lc: '100.1',
      error: 'ロングの LC は 2 つ目のイン 100.1 より下にしてください',
    });
  });

  it('P10: LC 99.0・広げた・広げた後 98.5 で b2 → LC 100（= 100.0）・広げた後 98.5 のまま', async () => {
    const { c, bc } = await open(D1);
    c.update({
      type: 'fill',
      values: { lc: '99.0', lcMove: 'widened', lcAfter: '98.5' },
    });
    pressAndApply(c, bc, 1);
    const s = c.getState();
    expect(Number(s.draft.lc)).toBe(100.0);
    expect(s.draft.lc).toBe('100');
    expect(s.draft.lcAfter).toBe('98.5');
    expect(s.draft.lcMove).toBe('widened');
    expect(s.read.errors.lc).toBeUndefined();
  });

  it('押す面の右の価格の目盛りの帯（見えない足）・下の時刻の目盛りの帯は押さない・保存中は押せない', async () => {
    const { c, bc } = await open(D1);
    let got: BarsInput | null = null;
    const tree = view(c, bc, { onInput: (i) => (got = i) });
    const surface = byId(tree, BARS_SURFACE_ID) as El;
    const click = (clientX: number, clientY: number) =>
      (surface.props.onClick as (ev: unknown) => void)({
        clientX,
        clientY,
        currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0 }), scrollLeft: 0 },
      });
    click(340, 100);
    expect(got).toBeNull();
    // 時刻の目盛りの帯（図の下の端 172px より下）
    click(4, 173);
    click(4, 196);
    expect(got).toBeNull();
    // 図の下の端ちょうどは足を選ぶ
    click(4, 172);
    expect(got).toEqual({ type: 'pick', index: 0 });
    got = null;
    const saving = { ...c.getState(), phase: 'saving' as const };
    const t2 = view(c, bc, { state: saving, onInput: (i) => (got = i) });
    const s2 = byId(t2, BARS_SURFACE_ID) as El;
    expect(s2.props['aria-disabled']).toBe('true');
    press(t2, 0);
    expect(got).toBeNull();
  });
});

describe('AC-5 保存（S1）', () => {
  it('b1 を押して一言・2 つのタップで保存: LC 99.8・時間足の欄は本人の答えのまま・足の入口へ書かない・判定は 99.8 を打ったときと同じ', async () => {
    const { c, bc, fake } = await open(D1);
    pressAndApply(c, bc, 0);
    c.update({
      type: 'fill',
      values: { brokenCondition: '架空の崩れの条件', lcMove: 'none', timeframeChange: 'shorter' },
    });
    // 記録する画面で 99.8 を打ったときと同じ判定の 1 行
    const typed = await open(plainPending('d1'));
    typed.c.update({
      type: 'fill',
      values: {
        lc: '99.8',
        brokenCondition: '架空の崩れの条件',
        lcMove: 'none',
        timeframeChange: 'shorter',
      },
    });
    expect(c.getState().preview).toEqual(typed.c.getState().preview);
    await c.save();
    expect(c.getState().phase).toBe('saved');
    const put = fake.calls.filter((x) => x.method === 'PUT');
    expect(put.map((x) => x.path)).toEqual(['/api/trades/d1?expect=pending']);
    const body = put[0]?.body as Record<string, unknown>;
    expect(body.lc).toBe(99.8);
    expect(body.timeframeChange).toBe('shorter');
    expect('entryChartTimeframe' in body).toBe(false);
    expect('exitChartTimeframe' in body).toBe(false);
    expect(fake.calls.filter((x) => x.path.includes('/bars') && x.method !== 'GET')).toEqual([]);
  });
});

describe('AC-6 キーと読み上げ（K1・K2）', () => {
  it('フォーカス → ← 2 回で b3 → b1（LC は変わらない・読み上げ）→ Enter で LC 99.8 と読み上げ', async () => {
    const { c, bc } = await open(D1);
    let ui = BARS_UI_START;
    const step = (input: BarsInput) => {
      const props = barsProps(c, bc, ui);
      if (props?.view.kind !== 'chart') throw new Error('描いていない');
      const r = barsStep(ui, input, props.view);
      ui = r.ui;
      if (r.action) c.update(r.action);
    };
    /** View の押す面に出来事を渡す（ふるまいは View の onKeyDown / onFocus のまま） */
    const surface = () => byId(view(c, bc, { ui, onInput: step }), BARS_SURFACE_ID) as El;
    const key = (k: string) => {
      let prevented = false;
      (surface().props.onKeyDown as (ev: unknown) => void)({
        key: k,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        preventDefault: () => {
          prevented = true;
        },
      });
      return prevented;
    };
    (surface().props.onFocus as () => void)();
    expect(ui.selected).toBe(2);
    expect(key('ArrowLeft')).toBe(true);
    expect(key('ArrowLeft')).toBe(true);
    expect(ui.selected).toBe(0);
    expect(c.getState().draft.lc).toBe('');
    const tree = view(c, bc, { ui });
    expect(text(byId(tree, BARS_STATUS_ID) as El)).toBe('09:00 · 高値 100.4 · 安値 99.8');
    expect(all(tree, (e) => e.props['data-selected'] === 0)).toHaveLength(1);
    expect(key('Enter')).toBe(true);
    expect(c.getState().draft.lc).toBe('99.8');
    expect(text(byId(view(c, bc, { ui }), BARS_STATUS_ID) as El)).toBe(
      '09:00 の足の安値 99.8 を LC に入れました',
    );
    // Space も Enter と同じ・ほかのキーは素通し
    expect(key(' ')).toBe(true);
    expect(key('Tab')).toBe(false);
    const s = surface();
    expect(s.props.tabIndex).toBe(0);
    expect(s.props['aria-describedby']).toBe(BARS_STATUS_ID);
    expect(String(s.props['aria-label'])).toContain('Enter');
  });
});

describe('KEEP-2 記録する画面・すべての欄・総評は足を読まず、描かない（#387）', () => {
  const answered = { ...stored('k2', { statementPnlYen: -5_000 }), bars: BARS_SUMMARY };

  it('3 つの画面の controller は足の要約のある取引でも足の入口へ要求を送らない', async () => {
    const fake: FakeApi = createFakeApi({
      trades: [answered],
      instruments: [US30],
      accounts: [defaultAccount(1_000_000)],
      bars: { k2: BARS_DOC },
    });
    const edit = createEditController({
      api: fake.api,
      id: 'k2',
      prepare: async () => ({ ok: false, reason: 'decode' }) as never,
      preview: async () => {
        throw new Error('使わない');
      },
    });
    await edit.load();
    expect(edit.getState().phase).toBe('editing');
    const detail = createTradeDetailController({
      api: fake.api,
      id: 'k2',
      preview: async () => {
        throw new Error('使わない');
      },
    });
    await detail.load();
    const record = createRecordController({ api: fake.api, now: () => at(10, 0) });
    await record.load();
    expect(fake.calls.length).toBeGreaterThan(0);
    expect(fake.calls.filter((x) => x.path.includes('/bars'))).toEqual([]);
  });

  it('描いたチャートの部品と足の controller を読み込むのは答えの画面・取引の詳細・編集の画面だけ（#387）', () => {
    const node = (
      globalThis as unknown as {
        process: {
          getBuiltinModule(id: 'node:fs'): {
            readFileSync(p: URL, enc: 'utf8'): string;
            readdirSync(p: URL, o: { recursive: true }): string[];
          };
        };
      }
    ).process.getBuiltinModule('node:fs');
    const root = new URL('../../ui/src/', import.meta.url);
    const users = node
      .readdirSync(root, { recursive: true })
      .filter((f) => /\.tsx?$/.test(f))
      .filter((f) =>
        /from '[./]*(components\/BarsChart|lib\/bars-controller|\.\/BarsChart|\.\/bars-controller)'/.test(
          node.readFileSync(new URL(f, root), 'utf8'),
        ),
      )
      .sort();
    expect(users).toEqual([
      'components/BarsChart.tsx',
      'pages/TradeAnswer.tsx',
      'pages/TradeDetail.tsx',
      'pages/TradeEdit.tsx',
    ]);
  });
});

describe('デザインレビューの直し（押せることの 1 行・‹ ›・印の札・読み出し・高さ）', () => {
  it('押す前は見える 1 行「足を押すと、その安値を LC に入れます」（S は高値・足を持つ取引は安値か高値）', async () => {
    const { c, bc } = await open(D1);
    const status = byId(view(c, bc), BARS_STATUS_ID) as El;
    expect(cls(status)).toContain('field__hint');
    expect(cls(status)).not.toContain('sr-only');
    expect(status.props.role).toBe('status');
    expect(text(status)).toBe('足を押すと、その安値を LC に入れます');
    const s = await open(plainPending('s1', { side: 'S' }));
    expect(text(byId(view(s.c, s.bc), BARS_STATUS_ID) as El)).toContain('その高値を');
    const o = await open(optionPending('o1'));
    expect(text(byId(view(o.c, o.bc), BARS_STATUS_ID) as El)).toContain('その安値か高値を');
    // 押す前は ‹ › を出さない
    expect(byId(view(c, bc), BARS_PREV_ID)).toBeUndefined();
  });

  it('押した後は状態の文と ‹ ›。› で隣の足の安値が LC に・端では同じ足のまま', async () => {
    const { c, bc } = await open(D1);
    let ui = BARS_UI_START;
    const run = (input: BarsInput) => {
      const props = barsProps(c, bc, ui);
      if (props?.view.kind !== 'chart') throw new Error('描いていない');
      const r = barsStep(ui, input, props.view);
      ui = r.ui;
      if (r.action) c.update(r.action);
    };
    run({ type: 'pick', index: 0 });
    let tree = view(c, bc, { ui, onInput: run });
    expect(text(byId(tree, BARS_STATUS_ID) as El)).toBe('09:00 の足の安値 99.8 を LC に入れました');
    expect((byId(tree, BARS_PREV_ID) as El).props['aria-label']).toBe('前の足を LC に入れる');
    ((byId(tree, BARS_NEXT_ID) as El).props.onClick as () => void)();
    expect(c.getState().draft.lc).toBe(String(B[1]?.low));
    tree = view(c, bc, { ui, onInput: run });
    expect(text(byId(tree, BARS_STATUS_ID) as El)).toContain('09:05 の足の安値');
    for (let i = 0; i < 10; i++) run({ type: 'nudge', dir: 1 });
    expect(ui.selected).toBe(B.length - 1);
    run({ type: 'nudge', dir: 1 });
    expect(ui.selected).toBe(B.length - 1);
    expect(c.getState().draft.lc).toBe(String(B[B.length - 1]?.low));
  });

  it('印: エントリー・決済の時刻に縦の点線と札（近いので 1 枚「イン・決済」）、価格に三角（L のイン ▲・決済 ▼。S は逆）。価格の帯に「イン 100.6」', async () => {
    const { c, bc } = await open(D1);
    const tree = view(c, bc);
    const vlines = all(tree, (e) => cls(e).includes('bars__vline'));
    expect(vlines.map((e) => e.props.x1)).toEqual([2 * 8 + 4, 4 * 8 + 4]);
    expect(text(all(tree, (e) => cls(e).includes('bars__mtag')))).toBe('イン・決済');
    const dirs = all(tree, (e) => e.props['data-dir'] !== undefined).map((e) => [
      e.props['data-mark'],
      e.props['data-dir'],
    ]);
    expect(dirs).toEqual([
      ['entry', 'up'],
      ['exit', 'down'],
    ]);
    expect(text(all(tree, (e) => cls(e).includes('bars__tag--entry')))).toBe('イン 100.6');
    const s = await open(plainPending('s2', { side: 'S' }));
    const sd = all(view(s.c, s.bc), (e) => e.props['data-dir'] !== undefined).map(
      (e) => e.props['data-dir'],
    );
    expect(sd).toEqual(['down', 'up']);
  });

  it('LC の札は地つき（LC の値の札）で、札に近い価格の目盛りは描かない', async () => {
    const { c, bc } = await open(D1);
    c.update({ type: 'set', field: 'lc', value: '100' });
    const tree = view(c, bc);
    const tag = all(tree, (e) => cls(e).includes('bars__tag--lc'))[0] as El;
    expect(text(tag)).toBe('LC 100');
    expect(all([tag], (e) => cls(e).includes('bars__tagbg'))).toHaveLength(1);
    const prices = all(tree, (e) => cls(e).includes('bars__price')).map((e) => text(e));
    expect(prices).not.toContain('100');
  });

  it('マウスで指した足: 十字線と見出しの行の読み出し「09:05 O … H … L … C …」', async () => {
    const { c, bc } = await open(D1);
    const props = barsProps(c, bc);
    if (!props) throw new Error('出ない');
    const tree = expand(BarsChartView({ ...props, scroll: 0, width: 360, hover: 1 }));
    expect(all(tree, (e) => e.props['data-hover'] === 1)).toHaveLength(1);
    const b = B[1] as (typeof B)[number];
    expect(text(all(tree, (e) => cls(e).includes('bars__readout'))[0] as El)).toBe(
      `09:05 高 ${b.high} 安 ${b.low}`,
    );
    const wide = expand(BarsChartView({ ...props, scroll: 0, width: 640, hover: 1 }));
    expect(text(all(wide, (e) => cls(e).includes('bars__readout'))[0] as El)).toBe(
      `09:05 O ${b.open} H ${b.high} L ${b.low} C ${b.close}`,
    );
    // 押すと LC に入る値だけ太く（L は安値）
    expect(all(wide, (e) => cls(e).includes('bars__readlc')).map(text)).toEqual([` L ${b.low}`]);
  });

  it('高さ 280（広い形）: 時刻の帯は下の 28px・押せるのは帯の上まで', async () => {
    const { c, bc } = await open(D1);
    const props = barsProps(c, bc);
    if (!props) throw new Error('出ない');
    let got: BarsInput | null = null;
    const tree = expand(
      BarsChartView({ ...props, scroll: 0, width: 360, height: 280, onInput: (i) => (got = i) }),
    );
    const plot = all(tree, (e) => cls(e).includes('bars__plot'))[0] as El;
    expect(plot.props.height).toBe(280);
    const surface = byId(tree, BARS_SURFACE_ID) as El;
    const click = (clientY: number) =>
      (surface.props.onClick as (ev: unknown) => void)({
        clientX: 4,
        clientY,
        currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0 }), scrollLeft: 0 },
      });
    click(253);
    expect(got).toBeNull();
    click(252);
    expect(got).toEqual({ type: 'pick', index: 0 });
  });
});

describe('#415 当時の足の見え方（R1〜R4）', () => {
  /** 木の中の要素の子孫か */
  const within = (root: El, target: El): boolean =>
    root === target || root.children.some((c) => typeof c !== 'string' && within(c, target));

  it('AC-1 陽線（終値 ≥ 始値）は bars__bar--up・陰線は --down（例の表 R1 #1〜#3。同値は陽線）', async () => {
    const { c, bc } = await open(D1);
    const props = barsProps(c, bc);
    if (props?.view.kind !== 'chart') throw new Error('描いていない');
    const t0 = B[0]?.time as number;
    const bars = [
      { time: t0, open: 100, high: 100.6, low: 99.9, close: 100.5 },
      { time: t0 + 300_000, open: 100, high: 100.1, low: 99.4, close: 99.5 },
      { time: t0 + 600_000, open: 100, high: 100.2, low: 99.8, close: 100 },
    ];
    const v = { ...props.view, data: { ...props.view.data, bars } };
    const tree = expand(BarsChartView({ ...props, view: v, scroll: 0, width: 360 }));
    const kinds = all(tree, (e) => e.props['data-bar'] !== undefined).map((e) =>
      cls(e).find((k) => k.startsWith('bars__bar--')),
    );
    expect(kinds).toEqual(['bars__bar--up', 'bars__bar--down', 'bars__bar--up']);
  });

  it('AC-4 価格のある印の三角は幅 12・高さ 10（L のイン ▲ は価格の 2px 下が先・S は逆）', async () => {
    const { c, bc } = await open(D1);
    const tris = all(view(c, bc), (e) => cls(e).includes('bars__tri'));
    expect(tris.length).toBe(2);
    for (const t of tris) {
      const nums = String(t.props.d)
        .match(/-?\d+(\.\d+)?/g)
        ?.map(Number) as number[];
      // M x tip L x+6 base H x-6 Z
      const [x, tip, right, base, left] = nums as [number, number, number, number, number];
      expect(right - left).toBeCloseTo(MARK_TRI_W, 9);
      expect(right - x).toBeCloseTo(MARK_TRI_W / 2, 9);
      expect(Math.abs(base - tip)).toBeCloseTo(MARK_TRI_H, 9);
    }
    expect(MARK_TRI_W).toBe(12);
    expect(MARK_TRI_H).toBe(10);
  });

  it('保有した区間の面（最初のエントリーの足〜決済の足）・価格の帯はいちばん広い札の左まで（押す・指すのも）', async () => {
    const { c, bc } = await open(D1);
    let got: BarsInput | null = null;
    const tree = view(c, bc, { onInput: (i) => (got = i) });
    const hold = all(tree, (e) => cls(e).includes('bars__hold'));
    expect(hold).toHaveLength(1);
    // D1: エントリー b3（index 2）・決済 b5（index 4）→ x 16・幅 24
    expect([hold[0]?.props.x, hold[0]?.props.width]).toEqual([16, 24]);
    // 札「イン 100.6」= 8 字 × 7 + 10 = 66px → 帯は 360 − 4 − 66 = 290 から
    const band = all(tree, (e) => cls(e).includes('bars__axisbg'))[0] as El;
    expect(band.props.x).toBe(290);
    const surface = byId(tree, BARS_SURFACE_ID) as El;
    const click = (clientX: number) =>
      (surface.props.onClick as (ev: unknown) => void)({
        clientX,
        clientY: 100,
        currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0 }), scrollLeft: 0 },
      });
    click(295);
    expect(got).toBeNull();
    click(285);
    expect(got).toEqual({ type: 'pick', index: 5 }); // 足は 6 本（最後の足）
  });

  it('AC-5 押して LC の初めの位置は initialScrollPick・見るだけは initialScrollSpan のまま', () => {
    expect(barsStartScroll('pick', 80, 92, 120, 268)).toBe(500);
    expect(barsStartScroll('pick', 80, 92, 120, 268)).toBe(initialScrollPick(80, 92, 120, 268));
    expect(barsStartScroll('view', 80, 92, 120, 268)).toBe(initialScrollSpan(80, 92, 120, 268));
    expect(barsStartScroll('pick', 80, null, 120, 268)).toBe(456);
  });

  it('AC-8・AC-9 指した足の読み出しは図の枠の中（見出しの行の外）・見出しの行に記号と出どころが残る', async () => {
    const { c, bc } = await open(D1);
    const props = barsProps(c, bc);
    if (!props) throw new Error('出ない');
    for (const hover of [null, 1]) {
      const tree = expand(BarsChartView({ ...props, scroll: 0, width: 360, hover }));
      const head = all(tree, (e) => cls(e).includes('bars__head'))[0] as El;
      expect(text(head)).toContain('EXAMPLE:IDX1!');
      expect(text(head)).toContain('TradingView');
      const readouts = all(tree, (e) => cls(e).includes('bars__readout'));
      if (hover === null) {
        expect(readouts).toHaveLength(0);
        continue;
      }
      expect(readouts).toHaveLength(1);
      const r = readouts[0] as El;
      const frame = all(tree, (e) => cls(e).includes('bars__frame'))[0] as El;
      expect(within(frame, r)).toBe(true);
      expect(within(head, r)).toBe(false);
      // 見出しの行の中身は指す前と同じ
      expect(all([head], (e) => cls(e).includes('bars__sub'))).toHaveLength(1);
    }
  });

  it('AC-7 押せる 1 行: 押す前は文だけ（左の端からそろえる・空きを置かない）、押した後は ‹ 文 ›', async () => {
    const { c, bc } = await open(D1);
    let tree = view(c, bc);
    const row = all(tree, (e) => cls(e).includes('bars__pickrow'))[0] as El;
    expect(row.children.map((n) => (typeof n === 'string' ? n : cls(n)[0]))).toEqual([
      'field__hint',
    ]);
    const props = barsProps(c, bc);
    if (props?.view.kind !== 'chart') throw new Error('描いていない');
    const r = barsStep(BARS_UI_START, { type: 'pick', index: 0 }, props.view);
    if (r.action) c.update(r.action);
    tree = view(c, bc, { ui: r.ui });
    const row2 = all(tree, (e) => cls(e).includes('bars__pickrow'))[0] as El;
    expect(row2.children.map((n) => (typeof n === 'string' ? n : cls(n)[0]))).toEqual([
      'iconbtn',
      'field__hint',
      'iconbtn',
    ]);
    expect(byId(tree, BARS_PREV_ID)).toBeDefined();
    expect(byId(tree, BARS_NEXT_ID)).toBeDefined();
  });
});

describe('#415 PR-2 物差しの帯（R5・設計書 C123 の AC-10・AC-12・AC-13）', () => {
  /** 画面の hook の層と同じ道で帯を渡した足の props（答えの画面 = 判定が出ている間だけ） */
  function withBands(c: EditController, bc: BarsController, ui: BarsUi = BARS_UI_START) {
    const props = barsProps(c, bc, ui);
    if (!props) throw new Error('足が無い');
    const p = c.getState().preview;
    return { ...props, bands: barsBandsOf(p, p.judgment !== undefined) };
  }
  const bands = (tree: Node[]) =>
    all(tree, (e) => e.type === 'rect' && cls(e).includes('bars__band'));
  /** 足 1 本の幅を 16px に広げた図（画面では拡大したとき。View の pitch は BarsChart が持つので、ここで足す） */
  const widened = <T extends object>(p: T) => Object.assign({}, p, { pitch: 16 });
  const bandTags = (tree: Node[]) =>
    all(tree, (e) => e.type === 'text' && cls(e).includes('bars__bandtag')).map((e) =>
      e.children.join(''),
    );
  /** M1: L・イン 100.6（09:12 = 足 2）・決済 100.3（09:22 = 足 4） */
  const M1 = () => plainPending('m1');
  const answer = (c: EditController, lc: string) =>
    c.update({
      type: 'fill',
      values: { lc, brokenCondition: '架空', lcMove: 'none', timeframeChange: 'none' },
    });

  it('B7 LC を足から入れても 2 つのタップの前は帯なし・答えがそろうと計画の帯', async () => {
    const { c, bc } = await open(M1());
    c.update({ type: 'set', field: 'lc', value: '100' });
    expect(c.getState().preview.judgment).toBeUndefined();
    expect(withBands(c, bc).bands).toBeNull();
    expect(bands(view(c, bc, { bars: withBands(c, bc) }))).toHaveLength(0);
    answer(c, '100');
    const b = withBands(c, bc).bands;
    expect(b?.items).toEqual([
      { kind: 'plan', lo: 100, hi: 100.6, lc: 100, far: 100.6, label: '−1R' },
    ]);
    const tree = view(c, bc, { bars: withBands(c, bc) });
    const rects = bands(tree);
    expect(rects.map((r) => r.props.class)).toEqual(['bars__band bars__band--plan']);
    // 横は最初のエントリーの足（2）〜決済の足（4）
    expect(rects[0]?.props.x).toBe(16);
    expect(rects[0]?.props.width).toBe(24);
    // 札「−1R」（物差しの言葉）は、保有の区間が 40px 以上に広がったときだけ（狭いとイン・決済の足に重なる。#441）
    expect(bandTags(tree)).toEqual([]);
    expect(bandTags(view(c, bc, { bars: widened(withBands(c, bc)) }))).toEqual(['−1R']);
  });

  it('越えた帯: 決済が決めた LC を越えた（持ち続けた = B）→ 計画の帯と越えた帯（崩れの塗り）。足・印より下に描く', async () => {
    const { c, bc } = await open(M1());
    // 越えた幅 0.15 は幅の 10%・価格の 0.1% のどちらより大きい（C132）
    answer(c, '100.45');
    expect(c.getState().preview.judgment?.grade).toBe('B');
    const tree = view(c, bc, { bars: withBands(c, bc) });
    const rects = bands(tree);
    expect(rects.map((r) => [r.props['data-band'], r.props.class])).toEqual([
      ['plan', 'bars__band bars__band--plan'],
      ['over', 'bars__band bars__band--over bars__band--break'],
    ]);
    expect(rects.map((r) => [r.props['data-lo'], r.props['data-hi']])).toEqual([
      [100.45, 100.6],
      [100.3, 100.45],
    ]);
    // 札: 計画の帯 = 「−1R」・越えた帯 = 物差しと同じ「1.0R 超え」（決済 −2.0R）
    const wide = view(c, bc, { bars: widened(withBands(c, bc)) });
    expect(bandTags(wide)).toEqual(['−1R', '1.0R 超え']);
    // 越えた足の印（LC 100.45 を初めて越えた足 = 安値が 100.45 より下の最初の足）
    const mark = all(tree, (e) => cls(e).includes('bars__bandmark'))[0];
    const k = B.findIndex((x, i) => i >= 2 && x.low < 100.45);
    expect(mark?.props['data-band-mark']).toBe(k);
    expect(rects[1]?.props.x).toBe(k * 8);
    // 描く順: 帯 → 選んだ足の柱 → 印の縦の点線 → 足 → 帯の札（同じ svg の子の並び）
    const picked = view(c, bc, {
      bars: widened(withBands(c, bc, { selected: 3, announce: '' })),
    });
    const svg = all(picked, (e) => e.type === 'svg' && cls(e).includes('bars__plot'))[0] as El;
    const kinds = ['bars__bandset', 'bars__sel', 'bars__vline', 'bars__bar', 'bars__bandtags'];
    const order = svg.children
      .filter((n): n is El => typeof n !== 'string')
      .map((e) => kinds.find((k) => cls(e).includes(k)) ?? null)
      .filter((x) => x !== null);
    const first = (k: string) => order.indexOf(k);
    const last = (k: string) => order.lastIndexOf(k);
    expect(first('bars__sel')).toBeGreaterThan(-1);
    expect(last('bars__bandset')).toBeLessThan(first('bars__sel'));
    expect(first('bars__sel')).toBeLessThan(first('bars__vline'));
    expect(last('bars__vline')).toBeLessThan(first('bars__bar'));
    expect(last('bars__bar')).toBeLessThan(first('bars__bandtags'));
  });

  it('AC-13 帯の有無で、同じ足を押した入力・LC に入る値・読み上げの文は同じ', async () => {
    const run = async (withB: boolean) => {
      const { c, bc } = await open(M1());
      answer(c, '100.4');
      let got: BarsInput | null = null;
      const props = withB ? withBands(c, bc) : (barsProps(c, bc) as BarsChartProps);
      expect(props.bands ? 2 : 0).toBe(withB ? 2 : 0);
      const tree = view(c, bc, {
        bars: {
          ...props,
          onInput: (i) => {
            got = i;
          },
        },
      });
      expect(bands(tree).length > 0).toBe(withB);
      press(tree, 1);
      if (props.view.kind !== 'chart') throw new Error('描いていない');
      const r = barsStep(BARS_UI_START, got as unknown as BarsInput, props.view);
      if (r.action) c.update(r.action);
      return { got, announce: r.ui.announce, lc: c.getState().draft.lc };
    };
    const a = await run(true);
    const b = await run(false);
    expect(a).toEqual(b);
    expect(a.got).toEqual({ type: 'pick', index: 1 });
    expect(a.lc).toBe(String(B[1]?.low));
  });
});

describe('#441 時間足の行と「時間の範囲」の入れ替え・［取引 ›］', () => {
  const none = { state: 'none', reason: 'noSymbol' } as const;
  const saved = { state: 'saved' } as const;
  const run = async (over: Partial<Parameters<typeof BarsChartView>[0]>) => {
    const { c, bc } = await open(D1);
    const props = barsProps(c, bc);
    if (!props) throw new Error('出ない');
    return expand(BarsChartView({ ...props, scroll: 0, width: 360, ...over }));
  };
  const switcher = (frames: Record<string, unknown>) =>
    ({
      states: { '5m': saved, '15m': none, '1h': none, '4h': none, '1d': none, ...frames },
      base: '5m',
      current: '5m',
      busy: null,
      note: null,
      fresh: false,
    }) as unknown as NonNullable<Parameters<typeof BarsChartView>[0]['switcher']>;
  const press = (e: El | undefined, ev: unknown = {}) => {
    if (!e) throw new Error('ボタンが無い');
    (e.props.onClick as (x: unknown) => void)(ev);
  };
  const button = (tree: Node[], label: string) =>
    all(tree, (e) => e.type === 'button' && e.props['aria-label'] === label)[0];

  it('開くと同じ行が − ＋ 戻す に替わり、同じボタンで閉じる。取れない時間足は押せて理由の名前つき', async () => {
    const asked: boolean[] = [];
    const ops: string[] = [];
    const s = switcher({ '4h': saved });
    const closed = await run({ switcher: s, onZoomOpen: (o) => asked.push(o) });
    const tabs = all(closed, (e) => cls(e).includes('bars__frametab'));
    expect(tabs.map((t) => t.props['aria-label'])).toEqual([
      '5 分足',
      '15 分足（取れません。押すと理由）',
      '1 時間足（取れません。押すと理由）',
      '4 時間足',
      '日足（取れません。押すと理由）',
    ]);
    expect(tabs.every((t) => !t.props.disabled)).toBe(true);
    press(button(closed, ZOOM_TEXT.open));
    const opened = await run({
      switcher: s,
      zoomOpen: true,
      onZoomOpen: (o) => asked.push(o),
      onZoom: (o) => ops.push(o),
    });
    expect(all(opened, (e) => cls(e).includes('bars__frametab'))).toEqual([]);
    for (const l of [ZOOM_TEXT.out, ZOOM_TEXT.in, ZOOM_TEXT.reset]) press(button(opened, l));
    const toggle = button(opened, ZOOM_TEXT.close);
    expect(toggle?.props.id).toBe(button(closed, ZOOM_TEXT.open)?.props.id);
    press(toggle);
    expect([asked, ops]).toEqual([
      [true, false],
      ['out', 'in', 'reset'],
    ]);
    // 図の枠の中には無い（足を隠さない）
    const frame = all(opened, (e) => cls(e).includes('bars__frame'));
    expect(frame.flatMap((f) => all([f], (e) => cls(e).includes('bars__zoompad')))).toEqual([]);
  });

  it('ほかの時間足が全部取れないと確定した取引は、列の代わりに「5分足」', async () => {
    const tree = await run({ switcher: switcher({}) });
    expect(all(tree, (e) => cls(e).includes('bars__frametab'))).toEqual([]);
    expect(text(all(tree, (e) => cls(e).includes('bars__onlyframe')))).toBe('5分足');
  });

  it('［取引 ›］ は取引が窓の外の間だけ。キーで押したかを渡す', async () => {
    const keys: boolean[] = [];
    const onBack = (k: boolean) => keys.push(k);
    expect(button(await run({ onBack }), ZOOM_TEXT.back)).toBeUndefined();
    const away = button(await run({ onBack, pitch: 32, scroll: 400 }), ZOOM_TEXT.back);
    expect(away && text(away)).toBe('‹ 取引');
    press(away, { detail: 0 });
    press(away, { detail: 1 });
    expect(keys).toEqual([true, false]);
  });
});
