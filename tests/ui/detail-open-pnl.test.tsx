// 取引の詳細の保有中の含み損益（#445・設計書 C138）: 段・名前の行・カードの下の 3 つの値と、出さない取引。部品（hook を持たない
// BarsChartView）を要素の木に展開して見る。値はすべて架空
import { describe, expect, it } from 'vitest';
import { DEFAULT_CHART_SETTINGS } from '../../core/chart-settings';
import type { StoredTrade } from '../../core/record';
import { BarsChart, BarsFullView, barsIds } from '../../ui/src/components/BarsChart';
import { BarsRequestView } from '../../ui/src/components/BarsRequest';
import {
  BARS_UI_START,
  type BarsData,
  barsViewOf,
  parseBarsSummary,
  storedFacts,
} from '../../ui/src/lib/bars-chart';
import { indicatorsOf, shapeOf } from '../../ui/src/lib/bars-indicators';
import { detailOpenPnl } from '../../ui/src/lib/detail-view';
import {
  chartShape,
  type OpenPnlView,
  openPnlDone,
  openPnlStart,
  pnlPane,
  withPnlPane,
} from '../../ui/src/lib/open-pnl-view';
import type { DetailState } from '../../ui/src/lib/trade-detail-controller';
import { answeredPlain, BARS_DOC } from './helpers/bars-examples';
import { all, byId, type El, expand, hasClass, text } from './helpers/bars-tree';

const IDS = barsIds('detail');
const DATA = BARS_DOC as unknown as BarsData;
const noop = () => {};
// L・イン 100.6（09:12）・LC 100.0・決済 100.3（09:22）。丸ごと保有した足は 09:15（100.6〜101.2）だけ
const TRADE = answeredPlain('p1');

function chart(pnl: OpenPnlView | null, selected: number | null = null, hidden = false) {
  const view = barsViewOf(
    parseBarsSummary(TRADE),
    { phase: 'ready', id: 'p1', data: DATA },
    storedFacts(TRADE),
  );
  if (!view) throw new Error('描けるはず');
  const shape = hidden
    ? { legend: false, panes: 0 }
    : withPnlPane({ legend: false, panes: 0 }, pnl);
  return expand(
    <BarsChart
      view={view}
      mode="view"
      prefix="detail"
      ui={selected === null ? BARS_UI_START : { ...BARS_UI_START, selected, announce: '09:15' }}
      onInput={noop}
      {...(pnl ? { pnl, pnlPane: pnlPane(pnl, DATA), shape, pnlHidden: hidden } : {})}
    />,
  );
}
const READY = openPnlDone(openPnlStart(TRADE, true), { data: DATA, missed: false }, null);
const row = (tree: ReturnType<typeof expand>) =>
  text(all(tree, (e) => e.props['data-pnl-row'] !== undefined));

describe('日経平均VI の先物を日経225 の足で描いた取引（#469・C143）', () => {
  const vi = (over: object = {}): StoredTrade =>
    ({
      ...TRADE,
      chartProxy: 'nikkeivi',
      record: { ...TRADE.record, ...over },
      snapshot: {
        ...TRADE.snapshot,
        instrument: { ...TRADE.snapshot.instrument, productForm: 'future' },
      },
    }) as StoredTrade;
  // 値を日経225 の足に合わせても（= 価格の離れの検査を通っても）計算しない
  const NIKKEI = { ...DATA, symbol: 'xyz:JP225', source: 'Hyperliquid' } as BarsData;

  it('足を読む前から理由の 1 行だけ。記録の不備より先に言う', () => {
    const blocked = { phase: 'blocked', reason: 'noViSource' };
    expect(openPnlStart(vi(), true)).toEqual(blocked);
    expect(openPnlStart(vi({ exit: { ...TRADE.record.exit, dateOnly: true } }), true)).toEqual(
      blocked,
    );
    expect(openPnlStart(vi(), false)).toBeNull();
    // IV の足（#484）でも同じ
    expect(openPnlStart({ ...vi(), chartProxy: 'nikkeiviIv' } as StoredTrade, true)).toEqual(
      blocked,
    );
  });

  it('足を読んだ後も値・段が出ない（足を頼む形 wait にならない）', () => {
    const start = openPnlStart(vi(), true);
    const done = openPnlDone(start, { data: NIKKEI, missed: false }, 'vi');
    expect(done).toBe(start);
    expect(pnlPane(done, NIKKEI)).toBeNull();
    const tree = chart(done);
    expect(all(tree, (e) => e.props['data-pnl-pane'] !== undefined)).toHaveLength(0);
    expect(all(tree, (e) => e.props['data-pnl-row'] !== undefined)).toHaveLength(0);
    const line = text(byId(tree, IDS.pnl) as El);
    expect(line).toContain('日経平均VI 先物の価格の取得元が無いため、利用できません');
    expect(line).not.toMatch(/最大|[−+]\d/);
  });

  it('IV の足が付いた後に銘柄を直した取引（印なし・水準が近い）でも、IV の値から計算しない（#484）', () => {
    const iv = { ...DATA, symbol: 'N225-IV30', source: 'BigQuery' } as BarsData;
    const start = openPnlStart(TRADE, true);
    expect(openPnlDone(start, { data: DATA, missed: false }, null)?.phase).toBe('ready');
    for (const kind of [null, 'future'] as const) {
      expect(openPnlDone(start, { data: iv, missed: false }, kind)).toEqual({
        phase: 'blocked',
        reason: 'noViSource',
      });
    }
  });

  it('印の無い応答でも、日経225 の足から VI の損益は計算しない（価格の離れ）', () => {
    const { chartProxy: _p, ...plain } = vi({
      lc: 2,
      entries: [{ price: 2.5, quantity: 1, time: TRADE.record.entries[0]?.time }],
      exit: { ...TRADE.record.exit, price: 2.7 },
    });
    const start = openPnlStart(plain as StoredTrade, true);
    expect(openPnlDone(start, { data: NIKKEI, missed: false }, 'future')).toMatchObject({
      phase: 'none',
      reason: 'farPrice',
    });
  });
});

describe('段とカードの下の行', () => {
  it('段は 1 つ・名前の行に最大・カードの下に最大の含み損 / 含み益 / 決済', () => {
    const tree = chart(READY);
    expect(all(tree, (e) => e.props['data-pnl-pane'] !== undefined)).toHaveLength(1);
    // 含み損 = 決済 (100.3 − 100.6) ÷ 0.6 = −0.5R（決済の足の安値 100.1 を入れると −0.8R なので「約」）、含み益 = (101.2 − 100.6) ÷ 0.6 = +1.0R
    expect(row(tree)).toContain('最大 −0.5R / +1.0R');
    const list = byId(tree, IDS.pnl) as El;
    const names = all([list], (e) => e.type === 'dt').map((e) => text(e));
    expect(names).toEqual(['最大の含み損', '最大の含み益', '決済']);
    expect(text(all([list], (e) => e.props['data-pnl'] === 'exit'))).toContain('−0.5R');
    // 損益に色を付けない: 判定の色のクラスを使わない
    expect(JSON.stringify(list)).not.toContain('tier');
  });

  it('足を選ぶと名前の行がその足の値になり、読み上げる。カードの下の行は変わらない', () => {
    const before = chart(READY);
    const tree = chart(READY, 3);
    // 09:15 の足の終わり 101.0: 0.4 ÷ 0.6 = +0.7R
    expect(row(tree)).toContain('+0.7R');
    expect(text(byId(tree, IDS.pnlStatus) as El)).toContain('足の終わりの含み損益 +0.7R');
    expect(text(byId(before, IDS.pnlStatus) as El)).toBe('');
    expect(text(byId(tree, IDS.pnl) as El)).toBe(text(byId(before, IDS.pnl) as El));
  });

  it('#462 E4: 設定で外すと段と読み上げだけが消え、カードの下の 3 つの値は同じ', () => {
    const [shown, off] = [chart(READY, 3), chart(READY, 3, true)];
    expect(all(off, (e) => e.props['data-pnl-pane'] !== undefined)).toHaveLength(0);
    expect(row(off)).toBe('');
    expect(byId(off, IDS.pnlStatus)).toBeUndefined();
    expect(text(byId(off, IDS.pnl) as El)).toBe(text(byId(shown, IDS.pnl) as El));
    const s = (pnl: boolean) => ({
      ...DEFAULT_CHART_SETTINGS,
      show: { ...DEFAULT_CHART_SETTINGS.show, pnl },
    });
    expect(chartShape(s(true), READY)).toEqual({ legend: true, panes: 4, pnl: true });
    expect(chartShape(s(false), READY)).toEqual({ legend: true, panes: 3 });
    // 設定を読めない間は出す
    expect(chartShape(null, READY)).toEqual({ legend: false, panes: 1, pnl: true });
  });

  it('低い窓の全画面: 段を外し、移動平均の名前の行の右に同じ 1 行。幅が無ければ出さない', () => {
    const view = barsViewOf(
      parseBarsSummary(TRADE),
      { phase: 'ready', id: 'p1', data: DATA },
      storedFacts(TRADE),
    );
    if (!view) throw new Error('描けるはず');
    const at = (
      width: number,
      height: number,
      pnl: OpenPnlView = READY as OpenPnlView,
      pnlHidden = false,
    ) =>
      expand(
        BarsFullView({
          view,
          mode: 'view',
          prefix: 'detail',
          ui: BARS_UI_START,
          onInput: noop,
          scroll: 0,
          width,
          height,
          pnl,
          pnlHidden,
          pnlPane: pnlPane(pnl, DATA),
          ind: indicatorsOf(DATA.bars, DEFAULT_CHART_SETTINGS),
          shape: withPnlPane(shapeOf(DEFAULT_CHART_SETTINGS), pnl),
        }),
      );
    const count = (tree: ReturnType<typeof expand>, key: string) =>
      all(tree, (e) => e.props[key] !== undefined).length;
    const low = at(844, 345);
    expect([count(low, 'data-pnl-pane'), count(low, 'data-pane')]).toEqual([0, 3]);
    expect(text(all(low, (e) => e.props['data-pnl-note'] !== undefined))).toBe(
      '含み損益最大 −0.5R / +1.0R',
    );
    expect(count(at(300, 345), 'data-pnl-note')).toBe(0);
    // 設定で外していれば、段の代わりの 1 行も無い（#462）
    expect(count(at(844, 345, READY as OpenPnlView, true), 'data-pnl-note')).toBe(0);
    // 計算の途中・計算できないときの 1 行も、入る幅でだけ
    const wait = openPnlStart(TRADE, true) as OpenPnlView;
    const none = openPnlDone(wait, { data: null, missed: false }, null) as OpenPnlView;
    for (const v of [wait, none]) {
      expect(count(at(300, 345, v), 'data-pnl-note')).toBe(0);
      expect(count(at(844, 345, v), 'data-pnl-note')).toBe(1);
    }
    const tall = at(844, 690);
    expect([count(tall, 'data-pnl-pane'), count(tall, 'data-pane')]).toEqual([1, 3]);
    expect(count(tall, 'data-pnl-note')).toBe(0);
  });

  it('計算の途中も段と行の場所を取り、値は書かない', () => {
    const wait = openPnlStart(TRADE, true);
    const tree = chart(wait);
    expect(all(tree, (e) => e.props['data-pnl-pane'] !== undefined)).toHaveLength(1);
    expect(row(tree)).toContain('計算しています');
    expect(all([byId(tree, IDS.pnl) as El], (e) => e.type === 'dt')).toHaveLength(3);
    expect(all(tree, hasClass('pnl__dot'))).toHaveLength(0);
  });

  it('記録だけで計算できない取引は、段なしで理由の 1 行', () => {
    const tree = chart({ phase: 'blocked', reason: 'exitTime' });
    expect(all(tree, (e) => e.props['data-pnl-pane'] !== undefined)).toHaveLength(0);
    expect(text(byId(tree, IDS.pnl) as El)).toContain('決済の時刻が無いため、計算できません');
  });

  it('渡さない画面（答え・編集）には何も出ない', () => {
    const tree = chart(null);
    expect(byId(tree, IDS.pnl)).toBeUndefined();
    expect(all(tree, (e) => e.props['data-pnl-pane'] !== undefined)).toHaveLength(0);
  });

  it('チャートを作っている間の枠にも、同じ場所を取る', () => {
    const request = (making: boolean) =>
      expand(
        <BarsRequestView
          prefix="detail"
          state={{ kind: 'ready' } as never}
          busy={making ? 'request' : null}
          error={null}
          making={making}
          framed
          pnl={openPnlStart(TRADE, true)}
          onPress={noop}
        />,
      );
    expect(byId(request(true), IDS.pnl)).toBeDefined();
    const holds = (making: boolean) =>
      all(request(making), (e) => String(e.props.class).split(' ').includes('pnl__hold')).length;
    expect(holds(true)).toBe(0);
    // 作れなかった後は、見えない形で場所だけ残す（下の欄が動かない）
    expect(byId(request(false), IDS.pnl)).toBeDefined();
    expect(holds(false)).toBe(1);
  });
});

describe('出す取引', () => {
  const state = (group: unknown, trade: StoredTrade = TRADE) =>
    ({ phase: 'ready', trade, group }) as unknown as DetailState;
  it('E13: 両建てのまとまりのメンバーには出さない。読み込み中も出さず、崩れたまとまりは出す', () => {
    expect(detailOpenPnl(state({ phase: 'none' }))?.phase).toBe('wait');
    expect(detailOpenPnl(state({ phase: 'loading' }))).toBeNull();
    expect(detailOpenPnl(state({ phase: 'ready', state: { kind: 'ok' } }))).toBeNull();
    expect(detailOpenPnl(state({ phase: 'ready', state: { kind: 'broken' } }))?.phase).toBe('wait');
    expect(detailOpenPnl({ phase: 'loading' } as unknown as DetailState)).toBeNull();
  });
});
