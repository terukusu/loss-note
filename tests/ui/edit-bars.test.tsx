// 編集の画面の当時の足（#387・設計書 C113 の AC-5〜AC-7）: 押して LC。編集の controller（既定の mode）で取引を開き、画面の hook の層
// （useBarsChart）と同じ純関数（barsLoadTarget・barsViewOf・draftFacts・barsStep）と足の controller を通して、hook を持たない
// TradeEditView を要素の木に展開して見る。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import { type BarsChartProps, barsIds } from '../../ui/src/components/BarsChart';
import {
  BARS_FAILED,
  BARS_OUT_OF_RANGE,
  BARS_UI_START,
  type BarsInput,
  type BarsUi,
  barsAnnounce,
  barsLoadTarget,
  barsStep,
  barsViewOf,
  draftFacts,
  editBarsTrade,
  parseBarsSummary,
} from '../../ui/src/lib/bars-chart';
import { type BarsController, createBarsController } from '../../ui/src/lib/bars-controller';
import { CHART_READ_NOTICE } from '../../ui/src/lib/chart-read';
import { createEditController, type EditController } from '../../ui/src/lib/edit-controller';
import { createRequest } from '../../ui/src/lib/request';
import { notFoundState } from '../../ui/src/pages/TradeDetail';
import { EDIT_PLAN_TITLE_ID, TradeEditView } from '../../ui/src/pages/TradeEdit';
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
  pressSurface,
  text,
} from './helpers/bars-tree';
import { createFakeApi, type FakeOptions } from './helpers/fake-api';
import { US30 } from './helpers/trade-examples';

const IDS = barsIds('edit');
const LC_INPUT_ID = 'record-lc';
const noop = () => {};

/** 編集の controller で取引を開き、要約のある取引だけ足を読む（読むかは画面の hook の層と同じ barsLoadTarget） */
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
    prepare: async () => ({ ok: false, reason: 'decode' }) as never,
    preview: async () => {
      throw new Error('使わない');
    },
  });
  await c.load();
  expect(c.getState().phase).toBe('editing');
  const bc = createBarsController({ request: createRequest(fake.api) });
  // 画面の hook の層と同じ分かれ目（TradeEdit.tsx の editBarsTrade → useBarsChart の barsLoadTarget）
  const target = barsLoadTarget(editBarsTrade(c.getState()));
  if (target !== null) await bc.load(target);
  return { c, bc, fake };
}

/** 画面の hook の層が View に渡す足の props（押して LC。要約が無ければ undefined） */
function barsProps(
  c: EditController,
  bc: BarsController,
  ui: BarsUi = BARS_UI_START,
  onInput: (i: BarsInput) => void = noop,
): Omit<BarsChartProps, 'disabled'> | undefined {
  const s = c.getState();
  const view = barsViewOf(parseBarsSummary(s.trade), bc.getState(), draftFacts(s));
  return view ? { view, mode: 'pick', prefix: 'edit', ui, onInput } : undefined;
}

function view(
  c: EditController,
  bc: BarsController,
  over: { ui?: BarsUi; onInput?: (i: BarsInput) => void; onSave?: () => void } = {},
): Node[] {
  const bars = barsProps(c, bc, over.ui, over.onInput);
  return expand(
    <TradeEditView
      id={c.getState().trade?.id ?? 'x'}
      state={c.getState()}
      {...(bars ? { bars } : {})}
      hidden={new Set()}
      notFound={notFoundState()}
      onUpdate={noop}
      onSave={over.onSave ?? noop}
      onReload={noop}
      onRelogin={noop}
    />,
  );
}

/** 足を押して選び、Enter でその足の値を LC の欄へ（View → barsStep → controller.update。画面の hook の層と同じ道） */
function pressAndApply(c: EditController, bc: BarsController, index: number) {
  let got: BarsInput | null = null;
  pressSurface(
    view(c, bc, {
      onInput: (i) => {
        got = i;
      },
    }),
    IDS.surface,
    index,
  );
  expect(got).toEqual({ type: 'pick', index });
  const props = barsProps(c, bc);
  if (props?.view.kind !== 'chart') throw new Error('描いていない');
  const tap = barsStep(BARS_UI_START, got as unknown as BarsInput, props.view);
  expect(tap.action).toBeNull();
  const r = barsStep(tap.ui, { type: 'key', key: 'Enter' }, props.view);
  if (r.action) c.update(r.action);
  return r;
}

const barsCalls = (fake: { calls: readonly { path: string; method: string }[] }) =>
  fake.calls.filter((x) => x.path.includes('/bars'));
const lcs = (tree: Node[]) =>
  all(tree, (e) => cls(e).includes('bars__lc')).map((e) => e.props['data-lc']);

const E1 = answeredPlain('e1');

describe('AC-5 表示の条件と置き場（E1・E3・E4・E5）', () => {
  it('E1: 部分「計画」の見出しの後・LC の欄の前に当時の足（押せることの 1 行つき）。100 の LC の線、b3・b5 の印', async () => {
    const { c, bc, fake } = await open(E1);
    const tree = view(c, bc);
    const plan = all(tree, (e) => e.type === 'section' && cls(e).includes('record__lc'))[0] as El;
    expect(plan).toBeDefined();
    const flat = all([plan], () => true);
    const ix = (id: string) => flat.findIndex((e) => e.props.id === id);
    expect(ix(EDIT_PLAN_TITLE_ID)).toBeGreaterThanOrEqual(0);
    expect(ix(EDIT_PLAN_TITLE_ID) < ix(IDS.section)).toBe(true);
    expect(ix(IDS.section) < ix(LC_INPUT_ID)).toBe(true);
    expect(all([plan], hasClass('bars__pickrow'))).toHaveLength(1);
    // 見出しの行は図のカードの中・押せることの 1 行もカードの中の下端（#431）
    const section = all([plan], (e) => e.props.id === IDS.section)[0] as El;
    const kids = section.children.filter((n): n is El => typeof n !== 'string');
    expect(kids.map((e) => cls(e).join(' '))).toEqual(['bars__card']);
    expect(all([kids[0] as El], hasClass('bars__head'))).toHaveLength(1);
    expect(all([kids[0] as El], hasClass('bars__pickrow'))).toHaveLength(1);
    // 決済の札は見るだけ（詳細）だけ。LC を選ぶ画面は イン と LC の札
    expect(all(tree, hasClass('bars__tag--exit'))).toEqual([]);
    expect(all(tree, hasClass('bars__tag--entry'))).toHaveLength(1);
    expect(lcs(tree)).toEqual([100]);
    const marks = all(tree, (e) => e.props['data-price'] !== undefined).map((e) => [
      e.props['data-mark'],
      e.props['data-index'],
    ]);
    expect(marks).toEqual([
      ['entry', 2],
      ['exit', 4],
    ]);
    expect(barsCalls(fake).map((x) => x.method)).toEqual(['GET']);
  });

  it('E3: 取引の欄でエントリーを 08:30 に直す → 描かずに 1 行。LC を打って保存できる', async () => {
    const { c, bc, fake } = await open(E1);
    c.update({ type: 'set', field: 'entryTime', value: '2026-01-15T08:30' });
    const tree = view(c, bc);
    expect(byId(tree, IDS.surface)).toBeUndefined();
    expect(text(byId(tree, IDS.section) as El)).toContain(BARS_OUT_OF_RANGE);
    expect(byId(tree, LC_INPUT_ID)).toBeDefined();
    c.update({ type: 'set', field: 'lc', value: '99.5' });
    await c.save();
    expect(c.getState().phase).toBe('saved');
    expect(fake.calls.filter((x) => x.method === 'PUT')).toHaveLength(1);
  });

  it('E4: 要約なし → 今の編集の画面のまま（足の入口への要求 0 件）', async () => {
    const { c, bc, fake } = await open(answeredPlain('e4', { summary: null }));
    const tree = view(c, bc);
    expect(byId(tree, IDS.section)).toBeUndefined();
    expect(byId(tree, LC_INPUT_ID)).toBeDefined();
    expect(barsCalls(fake)).toEqual([]);
    // #417 R7 7-2（AC-9）: 編集の画面の 2 枠の下の送信の注記も同じ文
    expect(all(tree, hasClass('rcharts__notice')).map(text)).toEqual([CHART_READ_NOTICE]);
  });

  it.each([
    ['409', 409],
    ['通信の失敗', 'throw'],
  ] as const)('E5: 足の読み出しの失敗（%s）→ 1 行。LC を打って保存できる', async (_n, f) => {
    const { c, bc, fake } = await open(E1, { fail: { 'GET /api/trades/bars': f } });
    const tree = view(c, bc);
    expect(byId(tree, IDS.surface)).toBeUndefined();
    expect(text(byId(tree, IDS.section) as El)).toContain(BARS_FAILED);
    c.update({ type: 'set', field: 'lc', value: '99.5' });
    await c.save();
    expect(c.getState().phase).toBe('saved');
    expect(fake.calls.filter((x) => x.method === 'PUT')).toHaveLength(1);
  });
});

describe('AC-6 押して LC（E2・E6・E7・E8・E9）', () => {
  it('E2: b1 を押す → LC の欄 99.8・線も 99.8', async () => {
    const { c, bc } = await open(E1);
    pressAndApply(c, bc, 0);
    expect(c.getState().draft.lc).toBe('99.8');
    expect(lcs(view(c, bc))).toEqual([99.8]);
  });

  it('E6: 足を持つ取引・イン（原資産）100.4・「最大損失まで」→ b1（終値 100.2）→ LC 99.8・「最大損失まで」が外れる', async () => {
    const { c, bc } = await open(optionAnswered('e6'));
    expect(c.getState().draft.lcMaxLoss).toBe(true);
    pressAndApply(c, bc, 0);
    expect(c.getState().draft.lc).toBe('99.8');
    expect(c.getState().draft.lcMaxLoss).toBe(false);
  });

  it('E7: L・LC 99.0・広げた（後 98.5）→ b2 → LC 100・広げた後 98.5 のまま', async () => {
    const t = answeredPlain('e7', { lc: 99.0, lcMove: { kind: 'widened', after: 98.5 } });
    const { c, bc } = await open(t);
    expect(c.getState().draft.lcAfter).toBe('98.5');
    pressAndApply(c, bc, 1);
    expect(c.getState().draft.lc).toBe('100');
    expect(c.getState().draft.lcAfter).toBe('98.5');
  });

  it('E8: フォーカス → ← 2 回 → Enter → LC 99.8・読み上げ。フォームを送らない（保存の要求 0 件）', async () => {
    const { c, bc, fake } = await open(E1);
    let ui = BARS_UI_START;
    let saves = 0;
    const run = (input: BarsInput) => {
      const props = barsProps(c, bc, ui);
      if (props?.view.kind !== 'chart') throw new Error('描いていない');
      const r = barsStep(ui, input, props.view);
      ui = r.ui;
      if (r.action) c.update(r.action);
    };
    const tree = () => view(c, bc, { ui, onInput: run, onSave: () => saves++ });
    run({ type: 'focus' });
    expect(keySurface(tree(), IDS.surface, 'ArrowLeft')).toBe(true);
    expect(keySurface(tree(), IDS.surface, 'ArrowLeft')).toBe(true);
    expect(c.getState().draft.lc).toBe('100');
    expect(keySurface(tree(), IDS.surface, 'Enter')).toBe(true);
    expect(c.getState().draft.lc).toBe('99.8');
    expect(text(byId(tree(), IDS.status) as El)).toBe(barsAnnounce.pick('09:00', 'low', 99.8));
    expect(saves).toBe(0);
    expect(c.getState().phase).toBe('editing');
    expect(fake.calls.filter((x) => x.method === 'PUT')).toEqual([]);
  });

  it('E9: S・イン 100.6・LC 101.5 → b4 → LC 101.2（高値）', async () => {
    const { c, bc } = await open(answeredPlain('e9', { side: 'S', lc: 101.5 }));
    pressAndApply(c, bc, 3);
    expect(c.getState().draft.lc).toBe(String(B[3]?.high));
    expect(c.getState().draft.lc).toBe('101.2');
  });
});

describe('AC-7 保存（E2 の保存）', () => {
  it('b1 を押して保存した本文 = LC の欄に 99.8 を打って保存した本文。LC だけが元と違い、足の入口へ書かない', async () => {
    const a = await open(E1);
    pressAndApply(a.c, a.bc, 0);
    await a.c.save();
    const b = await open(E1);
    b.c.update({ type: 'set', field: 'lc', value: '99.8' });
    await b.c.save();
    const putOf = (f: typeof a.fake) => f.calls.filter((x) => x.method === 'PUT');
    expect(putOf(a.fake)).toHaveLength(1);
    const pa = putOf(a.fake)[0]?.body as Record<string, unknown>;
    const pb = putOf(b.fake)[0]?.body as Record<string, unknown>;
    expect(pa).toEqual(pb);
    expect(pa.lc).toBe(99.8);
    // LC だけが元（開いたときの記録）と違う
    const orig = E1.record as unknown as Record<string, unknown>;
    const diff = Object.keys({ ...orig, ...pa }).filter(
      (k) => JSON.stringify(orig[k]) !== JSON.stringify(pa[k]),
    );
    expect(diff).toEqual(['lc']);
    for (const f of [a.fake, b.fake])
      expect(barsCalls(f).filter((x) => x.method !== 'GET')).toEqual([]);
  });
});

describe('直せない取引は足を読まない（レビューの直し・計画からの逸脱 3）', () => {
  it('足の要約のある振り返り待ち・エントリー 2 つ以上の答えのある取引を編集で開く → blocked で editBarsTrade は null・/bars への要求 0 件', async () => {
    const two = answeredPlain('eb2', {
      entries: [
        { price: 100.6, quantity: 1, time: at(9, 12) },
        { price: 100.8, quantity: 1, time: at(9, 15) },
      ],
    });
    for (const t of [plainPending('eb1'), two]) {
      const fake = createFakeApi({
        trades: [t],
        instruments: [US30, OPT_K],
        accounts: [defaultAccount(1_000_000)],
        bars: { [t.id]: BARS_DOC },
      });
      const c = createEditController({
        api: fake.api,
        id: t.id,
        prepare: async () => ({ ok: false, reason: 'decode' }) as never,
        preview: async () => {
          throw new Error('使わない');
        },
      });
      await c.load();
      expect(c.getState().phase, t.id).toBe('blocked');
      expect(barsLoadTarget(c.getState().trade), t.id).toBe(t.id);
      expect(editBarsTrade(c.getState()), t.id).toBeNull();
      const target = barsLoadTarget(editBarsTrade(c.getState()));
      if (target !== null)
        await createBarsController({ request: createRequest(fake.api) }).load(target);
      expect(barsCalls(fake), t.id).toEqual([]);
    }
  });
});
