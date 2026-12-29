// 取引の詳細の当時の足（#387・設計書 C113 の AC-1〜AC-4）: 見るだけ。詳細の controller で取引を開き、画面の hook の層
// （useBarsChart）と同じ純関数（barsLoadTarget・barsViewOf・storedFacts・barsStep の pick: false）と足の controller を通して、
// hook を持たない TradeDetailView を要素の木に展開して見る。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import { type BarsChartProps, barsIds } from '../../ui/src/components/BarsChart';
import {
  BARS_FAILED,
  BARS_OUT_OF_RANGE,
  BARS_TITLE,
  BARS_UI_START,
  type BarsInput,
  type BarsUi,
  barsLoadTarget,
  barsReadout,
  barsStep,
  barsViewOf,
  detailBarsTrade,
  parseBarsSummary,
  storedFacts,
} from '../../ui/src/lib/bars-chart';
import { type BarsController, createBarsController } from '../../ui/src/lib/bars-controller';
import { detailBarsBands } from '../../ui/src/lib/detail-view';
import { createRequest } from '../../ui/src/lib/request';
import {
  createTradeDetailController,
  type DetailController,
} from '../../ui/src/lib/trade-detail-controller';
import { notFoundState, TradeDetailView } from '../../ui/src/pages/TradeDetail';
import { defaultAccount } from './helpers/accounts';
import {
  answeredPlain,
  at,
  B,
  BARS_DOC,
  OPT_K,
  optionAnswered,
  plainPending,
} from './helpers/bars-examples';
import {
  all,
  byId,
  cls,
  type El,
  expand,
  hasClass,
  keySurface,
  type Node,
  orderOf,
  pressSurface,
  text,
} from './helpers/bars-tree';
import { createFakeApi, type FakeOptions } from './helpers/fake-api';
import { US30 } from './helpers/trade-examples';

const IDS = barsIds('detail');
const noop = () => {};

/** 詳細の controller で取引を開き、要約のある取引だけ足を読む（読むかは画面の hook の層と同じ barsLoadTarget） */
async function open(t: StoredTrade, over: Partial<FakeOptions> = {}) {
  const fake = createFakeApi({
    trades: [t],
    instruments: [US30, OPT_K],
    accounts: [defaultAccount(1_000_000)],
    bars: { [t.id]: BARS_DOC },
    ...over,
  });
  const c = createTradeDetailController({
    api: fake.api,
    id: t.id,
    preview: async () => {
      throw new Error('使わない');
    },
  });
  await c.load();
  const s = c.getState();
  if (s.phase !== 'ready') throw new Error(`開けない: ${s.phase}`);
  const bc = createBarsController({ request: createRequest(fake.api) });
  // 画面の hook の層と同じ分かれ目（TradeDetail.tsx の detailBarsTrade → useBarsChart の barsLoadTarget）
  const target = barsLoadTarget(detailBarsTrade(s));
  if (target !== null) await bc.load(target);
  return { c, bc, fake };
}

/** 画面の hook の層が View に渡す足の props（見るだけ。要約が無ければ undefined） */
function barsProps(
  c: DetailController,
  bc: BarsController,
  ui: BarsUi = BARS_UI_START,
  onInput: (i: BarsInput) => void = noop,
): Omit<BarsChartProps, 'disabled'> | undefined {
  const s = c.getState();
  if (s.phase !== 'ready') return undefined;
  const view = barsViewOf(parseBarsSummary(s.trade), bc.getState(), storedFacts(s.trade));
  return view ? { view, mode: 'view', prefix: 'detail', ui, onInput } : undefined;
}

function view(
  c: DetailController,
  bc: BarsController,
  ui: BarsUi = BARS_UI_START,
  onInput: (i: BarsInput) => void = noop,
): Node[] {
  const s = c.getState();
  const bars = barsProps(c, bc, ui, onInput);
  return expand(
    <TradeDetailView
      id={s.phase === 'ready' ? s.trade.id : 'x'}
      state={s}
      {...(bars ? { bars } : {})}
      hidden={new Set()}
      notFound={notFoundState()}
      onDelete={noop}
      onReloadChart={noop}
      onReload={noop}
      onRelogin={noop}
    />,
  );
}

const barsCalls = (fake: { calls: readonly { path: string; method: string }[] }) =>
  fake.calls.filter((x) => x.path.includes('/bars'));
const drawn = (tree: Node[]) => byId(tree, IDS.surface) !== undefined;

const V1 = answeredPlain('v1');
const V5 = plainPending('v5');

describe('AC-1 表示の条件（V1〜V5）', () => {
  it('V1: 答えのある L・要約あり → 描く（見出し・5 分足・記号・出どころ）。足を 1 回読む', async () => {
    const { c, bc, fake } = await open(V1);
    const tree = view(c, bc);
    expect(drawn(tree)).toBe(true);
    const sec = byId(tree, IDS.section) as El;
    expect(text(byId(tree, IDS.title) as El)).toBe(BARS_TITLE);
    expect(text(sec)).toContain('5 分足');
    expect(text(sec)).toContain('EXAMPLE:IDX1!');
    expect(text(sec)).toContain('TradingView');
    expect(barsCalls(fake).map((x) => x.method)).toEqual(['GET']);
  });

  it('V2: 要約なし → 当時の足も 1 行も無く、足の入口へ要求しない', async () => {
    const { c, bc, fake } = await open(answeredPlain('v2', { summary: null }));
    const tree = view(c, bc);
    expect(byId(tree, IDS.section)).toBeUndefined();
    expect(text(tree)).not.toContain(BARS_TITLE);
    expect(text(tree)).not.toContain(BARS_OUT_OF_RANGE);
    expect(text(tree)).not.toContain(BARS_FAILED);
    expect(barsCalls(fake)).toEqual([]);
  });

  it('V3: 保存したエントリーが 08:30 → 描かずに 1 行。判定のカード・チャートはそのまま', async () => {
    const t = answeredPlain('v3', { entries: [{ price: 100.6, quantity: 1, time: at(8, 30) }] });
    const { c, bc } = await open(t);
    const tree = view(c, bc);
    expect(drawn(tree)).toBe(false);
    expect(text(byId(tree, IDS.section) as El)).toContain(BARS_OUT_OF_RANGE);
    expect(all(tree, hasClass('verdict'))).toHaveLength(1);
    expect(all(tree, hasClass('dcharts'))).toHaveLength(1);
  });

  it.each([
    ['409', 409],
    ['通信の失敗', 'throw'],
  ] as const)('V4: 足の読み出しの失敗（%s）→ 描かずに 1 行。ほかはそのまま', async (_n, f) => {
    const { c, bc } = await open(V1, { fail: { 'GET /api/trades/bars': f } });
    const tree = view(c, bc);
    expect(drawn(tree)).toBe(false);
    expect(text(byId(tree, IDS.section) as El)).toContain(BARS_FAILED);
    expect(all(tree, hasClass('verdict'))).toHaveLength(1);
    expect(all(tree, hasClass('dcharts'))).toHaveLength(1);
  });

  it('V5: 振り返り待ち・要約あり → 描く', async () => {
    const { c, bc, fake } = await open(V5);
    const tree = view(c, bc);
    expect(drawn(tree)).toBe(true);
    expect(all(tree, hasClass('pendingcard__group'))).toHaveLength(1);
    expect(barsCalls(fake).map((x) => x.method)).toEqual(['GET']);
  });
});

describe('AC-2 置き場（V1・V5）', () => {
  const isBars = (e: El) => e.props.id === IDS.section;
  it('V1: 判定のカード → チャートの並び → 当時の足 → 「なぜ」のカード（判定のカードとチャートの間には無い）', async () => {
    const { c, bc } = await open(V1);
    const tree = view(c, bc);
    const verdict = orderOf(tree, hasClass('verdict'));
    const charts = orderOf(tree, hasClass('dcharts'));
    const bars = orderOf(tree, isBars);
    const why = orderOf(tree, hasClass('dwhy'));
    expect(verdict).toBeGreaterThanOrEqual(0);
    expect(verdict < charts && charts < bars && bars < why).toBe(true);
    // チャートの並びの中（追加のチャート・［編集］ の行を含む）ではなく、その後ろ
    const dcharts = all(tree, hasClass('dcharts'))[0] as El;
    expect(all([dcharts], isBars)).toEqual([]);
    // 同じ .detail の子として並ぶ
    const detail = all(tree, hasClass('detail'))[0] as El;
    const kids = detail.children.filter((n): n is El => typeof n !== 'string');
    const ix = (p: (e: El) => boolean) => kids.findIndex(p);
    expect(ix(isBars)).toBe(ix(hasClass('dcharts')) + 1);
    expect(ix(hasClass('dwhy'))).toBe(ix(isBars) + 1);
  });

  it('V5: 振り返り待ちのカード（［答えを入れる］ の包み）→ チャートの並び → 当時の足（「なぜ」のカードは無い）', async () => {
    const { c, bc } = await open(V5);
    const tree = view(c, bc);
    const card = orderOf(tree, hasClass('pendingcard__group'));
    const charts = orderOf(tree, hasClass('dcharts'));
    const bars = orderOf(tree, isBars);
    expect(card >= 0 && card < charts && charts < bars).toBe(true);
    expect(orderOf(tree, hasClass('dwhy'))).toBe(-1);
  });
});

describe('AC-3 印と LC の線（V1・V5・V6）', () => {
  const marks = (tree: Node[]) =>
    all(tree, (e) => e.props['data-price'] !== undefined).map((e) => [
      e.props['data-mark'],
      e.props['data-index'],
      e.props['data-price'],
    ]);
  const lcs = (tree: Node[]) =>
    all(tree, (e) => cls(e).includes('bars__lc')).map((e) => e.props['data-lc']);

  it('V1: b3 にイン 100.6・b5 に決済 100.3、100.0 に LC の線', async () => {
    const { c, bc } = await open(V1);
    const tree = view(c, bc);
    expect(marks(tree)).toEqual([
      ['entry', 2, 100.6],
      ['exit', 4, 100.3],
    ]);
    expect(lcs(tree)).toEqual([100]);
  });

  it('V5: 振り返り待ち → 同じ印・LC の線なし', async () => {
    const { c, bc } = await open(V5);
    const tree = view(c, bc);
    expect(marks(tree)).toEqual([
      ['entry', 2, 100.6],
      ['exit', 4, 100.3],
    ]);
    expect(lcs(tree)).toEqual([]);
  });

  it('V6: 「LC なし」→ 線なし', async () => {
    const { c, bc } = await open(answeredPlain('v6a', { lc: null }));
    const tree = view(c, bc);
    expect(drawn(tree)).toBe(true);
    expect(lcs(tree)).toEqual([]);
    expect(all(tree, (e) => cls(e).includes('bars__lclabel'))).toEqual([]);
  });

  it('V6: 足を持つ取引の「最大損失まで」→ 線なし', async () => {
    const { c, bc } = await open(optionAnswered('v6b'));
    const tree = view(c, bc);
    expect(drawn(tree)).toBe(true);
    expect(lcs(tree)).toEqual([]);
  });

  it('V6: LC 99.0 を広げた（後 98.5）→ 99 の LC だけ（値幅の下なので端の札「LC 99 ↓」。98.5 の線・札なし）', async () => {
    const t = answeredPlain('v6c', { lc: 99.0, lcMove: { kind: 'widened', after: 98.5 } });
    const { c, bc } = await open(t);
    const tree = view(c, bc);
    expect(lcs(tree)).toEqual([]);
    const labels = all(tree, (e) => cls(e).includes('bars__lclabel')).map((e) => text(e));
    expect(labels).toEqual(['LC 99 ↓']);
    expect(text(byId(tree, IDS.section) as El)).not.toContain('98.5');
    // 値幅の中の LC（99.6）なら線で、広げた後の値は描かない
    const t2 = answeredPlain('v6d', { lc: 99.6, lcMove: { kind: 'widened', after: 99.55 } });
    const o2 = await open(t2);
    const tree2 = view(o2.c, o2.bc);
    expect(lcs(tree2)).toEqual([99.6]);
    expect(text(byId(tree2, IDS.section) as El)).not.toContain('99.55');
  });
});

describe('AC-4 見るだけ（V7）', () => {
  it('押せることの 1 行・‹ › が無く、名前は LC に入れることを言わない。Enter は扱わず、Space は縦のスクロールだけ止める', async () => {
    const { c, bc } = await open(V1);
    const tree = view(c, bc);
    expect(all(tree, (e) => cls(e).includes('bars__pickrow'))).toEqual([]);
    expect(byId(tree, IDS.prev)).toBeUndefined();
    expect(byId(tree, IDS.next)).toBeUndefined();
    const surface = byId(tree, IDS.surface) as El;
    expect(String(surface.props['aria-label'])).not.toContain('LC');
    expect(surface.props['aria-describedby']).toBe(IDS.status);
    const status = byId(tree, IDS.status) as El;
    expect(cls(status)).toContain('sr-only');
    expect(status.props.role).toBe('status');
    expect(cls(byId(tree, IDS.section) as El)).toContain('bars--view');
  });

  it('V7: 押す（b1）→ LC・取引の値は変わらず、b1 を選んで見出しの行に時刻と OHLC。フォーカス → ← 2 回で b3 → b1 の読み上げ → Enter で何も変わらない。書く要求 0 件', async () => {
    const { c, bc, fake } = await open(V1);
    const before = c.getState();
    let ui = BARS_UI_START;
    const inputs: BarsInput[] = [];
    // 画面の hook の層と同じ道（View → barsStep の pick: false）
    const run = (input: BarsInput) => {
      inputs.push(input);
      const props = barsProps(c, bc, ui);
      if (props?.view.kind !== 'chart') throw new Error('描いていない');
      const r = barsStep(ui, input, props.view, { pick: false });
      expect(r.action).toBeNull();
      ui = r.ui;
    };
    pressSurface(view(c, bc, ui, run), IDS.surface, 0);
    expect(inputs).toEqual([{ type: 'pick', index: 0 }]);
    let tree = view(c, bc, ui, run);
    const b1 = B[0] as (typeof B)[number];
    expect(text(all(tree, hasClass('bars__readout'))[0] as El)).toBe('09:00 高 100.4 安 99.8');
    expect(barsReadout(b1, '09:00').map((x) => x.text)).toEqual([
      '09:00 O 100',
      'H 100.4',
      'L 99.8',
      'C 100.2',
    ]);
    expect(all(tree, (e) => e.props['data-selected'] === 0)).toHaveLength(1);
    expect(all(tree, (e) => cls(e).includes('bars__lc')).map((e) => e.props['data-lc'])).toEqual([
      100,
    ]);

    // キー: 初めから（フォーカスで最初のエントリーの足 b3）
    ui = BARS_UI_START;
    run({ type: 'focus' });
    expect(ui.selected).toBe(2);
    tree = view(c, bc, ui, run);
    expect(keySurface(tree, IDS.surface, 'ArrowLeft')).toBe(true);
    tree = view(c, bc, ui, run);
    expect(keySurface(tree, IDS.surface, 'ArrowLeft')).toBe(true);
    expect(ui.selected).toBe(0);
    tree = view(c, bc, ui, run);
    expect(text(byId(tree, IDS.status) as El)).toBe('09:00 · 高値 100.4 · 安値 99.8');
    const n = inputs.length;
    expect(keySurface(tree, IDS.surface, 'Enter')).toBe(false);
    // Space は窓の縦のスクロールを止める（preventDefault）が、入力は送らない
    expect(keySurface(tree, IDS.surface, ' ')).toBe(true);
    expect(inputs).toHaveLength(n);
    tree = view(c, bc, ui, run);
    expect(text(byId(tree, IDS.status) as El)).toBe('09:00 · 高値 100.4 · 安値 99.8');
    expect(c.getState()).toEqual(before);
    expect(fake.calls.filter((x) => x.method !== 'GET')).toEqual([]);
  });
});

describe('デザインレビューの直し（#387）', () => {
  const tagOf = (tree: Node[], c: string) => all(tree, hasClass(c))[0];
  const tagY = (e: El | undefined) => Number(e?.props['data-tag-y']);

  it('見るだけは決済の価格にも札「決済 100.3」（イン・LC の札もそのまま）', async () => {
    const { c, bc } = await open(V1);
    const tree = view(c, bc);
    expect(text(tagOf(tree, 'bars__tag--exit') as El)).toBe('決済 100.3');
    expect(text(tagOf(tree, 'bars__tag--entry') as El)).toBe('イン 100.6');
    expect(text(tagOf(tree, 'bars__lclabel') as El)).toBe('LC 100');
  });

  it('イン と LC が近くても札は重ならない（LC は線の位置・イン をずらして引き出し線）', async () => {
    const t = answeredPlain('near', { lc: 100.55 });
    const { c, bc } = await open(t);
    const tree = view(c, bc);
    const lc = tagOf(tree, 'bars__lclabel');
    const entry = tagOf(tree, 'bars__tag--entry');
    const exit = tagOf(tree, 'bars__tag--exit');
    const ys = [tagY(lc), tagY(entry), tagY(exit)].sort((a, b) => a - b);
    for (let i = 1; i < ys.length; i++)
      expect((ys[i] as number) - (ys[i - 1] as number)).toBeGreaterThanOrEqual(18);
    const line = all(tree, hasClass('bars__lc'))[0] as El;
    expect(tagY(lc)).toBeCloseTo(Number(line.props.y1), 6);
    expect(all([entry as El], hasClass('bars__tagleader'))).toHaveLength(1);
  });

  it('スクショが 1 枚も無い当時の足の取引: チャートの並びは 1 行「スクショなし」と ［＋ スクショ］（空の 2 枠を描かない。#417 R6）', async () => {
    const { c, bc } = await open(V1);
    const tree = view(c, bc);
    const row = all(tree, hasClass('dcharts__nonerow'))[0] as El;
    expect(text(row)).toContain('スクショなし');
    expect(all(tree, hasClass('dchart--none'))).toEqual([]);
    const links = all([row], (e) => e.type === 'a');
    expect(links.map((a) => [text(a), a.props['aria-label'], a.props.href])).toEqual([
      ['スクショ', 'スクショを追加', '/trades/v1/edit?part=charts'],
    ]);
  });

  it('スクショがある取引は今のまま 2 枠（当時の足があっても）', async () => {
    const t: StoredTrade = {
      ...V1,
      charts: { entry: { contentType: 'image/png', size: 120 } },
    };
    const { c, bc } = await open(t);
    const tree = view(c, bc);
    expect(all(tree, hasClass('dcharts__nonerow'))).toEqual([]);
    expect(all(tree, hasClass('dchart'))).toHaveLength(2);
    // #417 R6 6-2（AC-8）: チャートの並びの後ろの ［編集］ のまま（見える文字「編集」・読み上げ「チャートを編集」）
    const edit = all(tree, hasClass('dcharts__edit'))[0] as El;
    expect(
      all([edit], (e) => e.type === 'a').map((a) => [text(a), a.props['aria-label'], a.props.href]),
    ).toEqual([['編集', 'チャートを編集', '/trades/v1/edit?part=charts']]);
  });
});

describe('#415 押しても見出しの行が変わらない（AC-8・AC-9 #4）', () => {
  const within = (root: El, target: El): boolean =>
    root === target || root.children.some((c) => typeof c !== 'string' && within(c, target));

  it('押す前後で見出しの行は 題・時間足・記号 · 出どころのまま、押した足の読み出しは図の枠の中', async () => {
    const { c, bc } = await open(V1);
    const headOf = (tree: Node[]) => all(tree, hasClass('bars__head'))[0] as El;
    const before = view(c, bc);
    expect(all(before, hasClass('bars__readout'))).toHaveLength(0);
    let ui = BARS_UI_START;
    const run = (input: BarsInput) => {
      const props = barsProps(c, bc, ui);
      if (props?.view.kind !== 'chart') throw new Error('描いていない');
      ui = barsStep(ui, input, props.view, { pick: false }).ui;
    };
    pressSurface(view(c, bc, ui, run), IDS.surface, 0);
    const after = view(c, bc, ui, run);
    expect(text(headOf(after))).toBe(text(headOf(before)));
    expect(text(headOf(after))).toContain('EXAMPLE:IDX1!');
    expect(text(headOf(after))).toContain('TradingView');
    const r = all(after, hasClass('bars__readout'))[0] as El;
    expect(text(r)).toBe('09:00 高 100.4 安 99.8');
    expect(within(all(after, hasClass('bars__frame'))[0] as El, r)).toBe(true);
    expect(within(headOf(after), r)).toBe(false);
  });
});

describe('#415 PR-2 物差しの帯（詳細 = 見るだけでも同じ規則）', () => {
  it('答えのある取引（入る前に決めた LC）は計画の帯・振り返り待ちは帯なし', async () => {
    // V1: L・イン 100.6（足 2）・決済 100.3（足 4）・LC 100.0 → 計画の帯 100〜100.6・越えていない
    const { c, bc } = await open(V1);
    const s = c.getState();
    const b = detailBarsBands(s);
    expect(b?.items).toEqual([
      { kind: 'plan', lo: 100, hi: 100.6, lc: 100, far: 100.6, label: '−1R' },
    ]);
    const props = barsProps(c, bc);
    if (!props) throw new Error('足が無い');
    const tree = expand(
      <TradeDetailView
        id="v1"
        state={s}
        bars={{ ...props, bands: b }}
        hidden={new Set()}
        notFound={notFoundState()}
        onDelete={noop}
        onReloadChart={noop}
        onReload={noop}
        onRelogin={noop}
      />,
    );
    const rects = all(tree, (e) => e.type === 'rect' && cls(e).includes('bars__band'));
    expect(rects.map((r) => r.props.class)).toEqual(['bars__band bars__band--plan']);
    const p = await open(V5);
    expect(detailBarsBands(p.c.getState())).toBeNull();
  });

  it('LC を越えた答えのある取引（LC 100.45）は越えた帯も（段 = 崩れ）', async () => {
    const { c } = await open(answeredPlain('v9', { lc: 100.45 }));
    const b = detailBarsBands(c.getState());
    expect(b?.items.map((x) => x.kind)).toEqual(['plan', 'over']);
    expect(b?.tier).toBe('break');
  });
});
