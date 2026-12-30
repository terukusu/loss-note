// 当時の足のチャートの全画面（#447・設計書 C135）: 図の縦の割り付け・価格の目盛りの本数・層の種類・ページの中のカードと層の中の木
// （hook を持たない BarsChartView・BarsFullView を要素の木に展開して見る）。値はすべて架空
import { describe, expect, it } from 'vitest';
import {
  BarsChartView,
  type BarsChartViewProps,
  BarsFullView,
  barsIds,
} from '../../ui/src/components/BarsChart';
import { sheetClass } from '../../ui/src/components/Sheet';
import {
  BACK_INITIAL,
  type BackEvent,
  type BackState,
  backReduce,
} from '../../ui/src/lib/back-stack';
import {
  BARS_FULL_LABEL,
  type Bar,
  type BarsView,
  barsChartModel,
  barsLayout,
  barsTitle,
  barsTitleParts,
  CHART_H,
  PLOT_H,
  PLOT_TOP,
  priceTickMax,
  priceTicks,
  TIME_BAND,
} from '../../ui/src/lib/bars-chart';
import { FRAMES, type FrameStates } from '../../ui/src/lib/bars-frames';
import { all, byId, type El, expand, hasClass, text } from './helpers/bars-tree';

const T0 = Date.UTC(2026, 10, 2);
const H4 = 4 * 3_600_000;
const bars: Bar[] = Array.from({ length: 40 }, (_, i) => ({
  time: T0 + i * H4,
  open: 100,
  high: 102 + (i % 3),
  low: 98 - (i % 2),
  close: 101,
}));
const facts = {
  side: 'L' as const,
  option: false,
  entries: [{ time: T0 + 20 * H4, price: 100 }],
  exit: { time: T0 + 24 * H4, price: 101 },
  lc: 98,
};
const view: BarsView = {
  kind: 'chart',
  frame: '4 時間足',
  data: { timeframe: '4h', symbol: 'EXAMPLE', source: 'Hyperliquid', bars },
  model: barsChartModel(bars, '4h', facts),
  facts,
};
const states = Object.fromEntries(FRAMES.map((f) => [f, { state: 'saved' }])) as FrameStates;
const props = (over: Partial<BarsChartViewProps> = {}): BarsChartViewProps => ({
  view,
  mode: 'pick',
  prefix: 'answer',
  ui: { selected: null, announce: '' },
  scroll: 0,
  width: 360,
  switcher: { states, current: '4h', base: '4h', busy: null, note: null },
  onInput: () => {},
  ...over,
});
const IDS = barsIds('answer');
const page = (over?: Partial<BarsChartViewProps>) => expand(BarsChartView(props(over)));
const layer = (over?: Partial<BarsChartViewProps>) => expand(BarsFullView(props(over)));
const plots = (t: ReturnType<typeof expand>) => all(t, hasClass('bars__plot'));

describe('図の縦の割り付け（R6）', () => {
  it('上の余白 + 価格の図 + 時刻の帯 = 図の高さ。ページの中の図は前のまま', () => {
    for (const h of [CHART_H, 280, 320, 700]) {
      const l = barsLayout(h);
      expect(l.priceY).toBe(PLOT_TOP + l.plotH);
      expect(l.baseY + TIME_BAND).toBe(h);
      expect(l.timeY).toBe(h - TIME_BAND / 2);
    }
    expect(barsLayout(CHART_H).plotH).toBe(PLOT_H);
  });

  it('R8: 価格の目盛りの本数の上限は、ページの中の図（200・280px）で 5 本・高い図ほど増える', () => {
    expect([200, 280].map((h) => priceTickMax(barsLayout(h).plotH))).toEqual([5, 5]);
    expect(priceTickMax(barsLayout(756).plotH)).toBe(10);
    expect(priceTicks(90, 110)).toEqual([90, 95, 100, 105, 110]);
    // 90〜110 を 10 本まで: 2.5 刻み（9 本）
    expect(priceTicks(90, 110, 10)).toEqual([90, 92.5, 95, 97.5, 100, 102.5, 105, 107.5, 110]);
  });
});

describe('何の値動きかを言う題（日経平均VI の先物。#469・C143）', () => {
  const TITLE = 'チャート（日経225）';

  it('題を出すのは日経平均VI の先物だけ', () => {
    expect(barsTitle('vi')).toBe(TITLE);
    expect(barsTitle('iv')).toBe('チャート（日経225 の IV）');
    // 狭い列で見せるのは真ん中だけ。ほかの題は分けない
    expect(barsTitleParts('チャート（日経225 の IV）')).toEqual([
      { text: 'チャート（', wide: true },
      { text: '日経225 の IV', wide: false },
      { text: '）', wide: true },
    ]);
    expect(barsTitleParts('チャート（日経225）')).toEqual([
      { text: 'チャート（日経225）', wide: false },
    ]);
    for (const d of ['future', 'option', 'premium', null] as const)
      expect(barsTitle(d)).toBeUndefined();
  });

  it('見出し・全画面のボタン・押す面の読み上げが同じ題。時間足の札は出さない', () => {
    const t = page({ title: TITLE, mode: 'view' });
    expect(text(byId(t, IDS.title) as El)).toBe(TITLE);
    expect((byId(t, IDS.full) as El).props['aria-label']).toBe(`${TITLE}を全画面で見る`);
    expect(String((byId(t, IDS.surface) as El).props['aria-label'])).toMatch(
      /^チャート（日経225）。/,
    );
    expect(all(t, (e) => e.props.class === 'bars__tf')).toHaveLength(0);
  });

  it('読み込み中も同じ題', () => {
    const t = page({ title: TITLE, mode: 'view', view: { kind: 'loading', frame: '4 時間足' } });
    expect(text(byId(t, IDS.title) as El)).toBe(TITLE);
  });
});

describe('ページの中のカード（AC-1・KEEP-1）', () => {
  it('見出しの行に全画面のボタンが 1 つ。押すと開くことを頼む', () => {
    let opened = 0;
    const t = page({ onFull: () => opened++ });
    const b = byId(t, IDS.full) as El;
    expect(all(t, (e) => e.props['aria-label'] === BARS_FULL_LABEL)).toHaveLength(1);
    expect(b.props.type).toBe('button');
    (b.props.onClick as () => void)();
    expect(opened).toBe(1);
  });

  it('#462: 見出しの行に指標の設定のボタンが 1 つ。読み込み中も場所を取り、描けないときと設定の無いときは無い', () => {
    let opened = 0;
    const onTuneHere = () => opened++;
    const t = page({ onTuneHere });
    const b = all(t, (e) => e.props['aria-label'] === '指標の設定');
    expect(b.map((e) => [e.props.id, e.props.type])).toEqual([[IDS.tuneHere, 'button']]);
    ((b[0] as El).props.onClick as () => void)();
    expect(opened).toBe(1);
    const at = (v: BarsView) => byId(page({ onTuneHere, view: v }), IDS.tuneHere);
    expect(at({ kind: 'loading', frame: '4 時間足' })).toBeDefined();
    expect(at({ kind: 'message', text: 'x', frame: '4 時間足' })).toBeUndefined();
    expect(byId(page(), IDS.tuneHere)).toBeUndefined();
    // 全画面の間、ページの中のボタンと層の中のボタンは別の id
    expect(byId(page({ onTuneHere, full: true }), IDS.tuneHere)).toBeDefined();
    expect(byId(layer({ onTune: onTuneHere }), IDS.tune)).toBeDefined();
    expect(byId(layer({ onTune: onTuneHere, onTuneHere }), IDS.tuneHere)).toBeUndefined();
  });

  it('#462: 提供元の名前と記号は、図にも層にも文字・読み上げの名前にも出ない', () => {
    for (const t of [page(), layer()]) expect(JSON.stringify(t)).not.toMatch(/Hyperliquid|EXAMPLE/);
  });

  it('読み込み中も場所を取り、描けないとき（1 行）は出さない', () => {
    expect(byId(page({ view: { kind: 'loading', frame: '4 時間足' } }), IDS.full)).toBeDefined();
    const none = page({ view: { kind: 'message', text: '読めませんでした', frame: '4 時間足' } });
    expect(byId(none, IDS.full)).toBeUndefined();
  });

  it('全画面の間は図・時間足・状態の行を描かず、同じ並びの空の枠だけを残す（図はいつも 1 つ）', () => {
    for (const mode of ['pick', 'view'] as const) {
      const rows = (t: ReturnType<typeof expand>) =>
        ['bars__frame', 'bars__tools', 'bars__pickrow'].map((c) => all(t, hasClass(c)).length);
      const [shut, open] = [page({ mode }), page({ mode, full: true })];
      expect(rows(open)).toEqual(rows(shut));
      expect(plots(shut)).toHaveLength(1);
      expect(plots(open)).toHaveLength(0);
      for (const id of [IDS.surface, IDS.status, IDS.zoom, IDS.frames])
        expect(byId(open, id), `${mode} ${id}`).toBeUndefined();
      expect(byId(open, IDS.full)).toBeDefined();
    }
  });
});

describe('全画面の層の中（AC-1・AC-5）', () => {
  it('同じ id の図・時間足の行・押せる 1 行。見出し・全画面のボタンは無い', () => {
    const t = layer();
    expect(plots(t)).toHaveLength(1);
    for (const id of [IDS.surface, IDS.status, IDS.zoom, IDS.frames])
      expect(byId(t, id), id).toBeDefined();
    expect(all(t, (e) => e.type === 'h2')).toHaveLength(0);
    expect(byId(t, IDS.full)).toBeUndefined();
  });

  it('LC の線と札・押した後の文と ‹ › が層の中に出る。見るだけは文を見せず ‹ › も無い', () => {
    const ui = { selected: 21, announce: '11/6 の足の安値 98 を LC に入れました' };
    const t = layer({ ui });
    expect(text(all(t, hasClass('bars__lclabel')))).toBe('LC 98');
    expect(text(byId(t, IDS.status) as El)).toBe(ui.announce);
    expect(byId(t, IDS.prev) && byId(t, IDS.next)).toBeDefined();
    const v = layer({ ui, mode: 'view' });
    expect(all(v, hasClass('bars__pickrow'))).toHaveLength(0);
    expect(all(v, hasClass('bars__readout'))).toHaveLength(1);
  });

  it('できた動きを見せ終えた図は、行き来しても動かさない', () => {
    const wipe = (t: ReturnType<typeof expand>) => all(t, hasClass('bars__reveal')).length;
    expect(wipe(layer({ arriving: true }))).toBe(1);
    expect(wipe(layer({ arriving: true, settled: true }))).toBe(0);
    expect(wipe(page({ arriving: true, settled: true }))).toBe(0);
  });

  it('層は窓いっぱい（viewer）で、地はテーマの面（chart）', () => {
    expect(sheetClass('chart', undefined)).toBe('sheet sheet--viewer sheet--chart');
    expect(sheetClass('viewer', undefined)).toBe('sheet sheet--viewer');
  });
});

describe('戻るの層（AC-3・R5）', () => {
  const run = (events: readonly BackEvent[]) => {
    let s: BackState = BACK_INITIAL;
    const effects: unknown[] = [];
    for (const e of events) {
      const r = backReduce(s, e);
      s = r.state;
      effects.push(...r.effects);
    }
    return { s, effects };
  };
  const id = IDS.fullSheet;
  const open: BackEvent[] = [{ type: 'open', id, activation: true }, { type: 'settle' }];

  it('開くと 1 段。戻るは全画面だけを閉じ、残る段は無い', () => {
    const { s, effects } = run([...open, { type: 'popstate', back: 0 }, { type: 'settle' }]);
    expect(effects).toEqual([
      { kind: 'push', back: 1 },
      { kind: 'close', ids: [id] },
    ]);
    expect([s.layers.length, s.hist, s.awaiting]).toEqual([0, 0, null]);
  });

  it('✕・Esc で閉じたら、積んだ段を戻す（次の戻るは画面を移る）', () => {
    const { s, effects } = run([
      ...open,
      { type: 'close', id },
      { type: 'settle' },
      { type: 'popstate', back: 0 },
    ]);
    expect(effects).toEqual([
      { kind: 'push', back: 1 },
      { kind: 'go', n: -1 },
    ]);
    expect([s.layers.length, s.hist, s.awaiting]).toEqual([0, 0, null]);
  });
});
