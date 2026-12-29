// 当時のチャートの指標（#446・設計書 C136）: 縦の割り付け・段の目盛り・線・名前の行・読み上げの純関数と、図の木。足はすべて架空
import { describe, expect, it } from 'vitest';
import { type ChartSettings, DEFAULT_CHART_SETTINGS as D } from '../../core/chart-settings';
import { ema, rsi } from '../../core/technicals';
import {
  BarsChartView,
  type BarsChartViewProps,
  BarsFullView,
  barsIds,
} from '../../ui/src/components/BarsChart';
import {
  AXIS_W,
  type Bar,
  type BarsInput,
  type BarsView,
  barsChartModel,
  barsLayout,
  LEGEND_H,
  PANE_MIN,
  TIME_BAND,
  TOP_ROOM,
} from '../../ui/src/lib/bars-chart';
import {
  digitsOf,
  emaAway,
  formatInd,
  indicatorRow,
  indicatorSpeech,
  indicatorsOf,
  linePath,
  missingText,
  paneScale,
  paneTicks,
  paneTop,
  paneY,
  type RowPart,
  shapeClass,
  shapeOf,
} from '../../ui/src/lib/bars-indicators';
import { refit, startView } from '../../ui/src/lib/bars-zoom';
import { all, byId, type El, expand, hasClass, pressSurface, text } from './helpers/bars-tree';

const T0 = Date.UTC(2026, 10, 2);
const H4 = 4 * 3_600_000;
const make = (n: number, base = 1000): Bar[] =>
  Array.from({ length: n }, (_, i) => {
    const close = base * (1 + 0.02 * Math.sin(i / 5) + i / 5000);
    const open = base * (1 + 0.02 * Math.sin((i - 1) / 5) + i / 5000);
    return {
      time: T0 + i * H4,
      open,
      close,
      high: Math.max(open, close) * 1.002,
      low: Math.min(open, close) * 0.998,
    };
  });
const withShow = (show: Partial<ChartSettings['show']>): ChartSettings => ({
  ...D,
  show: { ...D.show, ...show },
});
const OFF = withShow({ ema: false, rsi: false, stoch: false, macd: false });
const words = ({ parts }: { readonly parts: readonly RowPart[] }) =>
  parts.map((p) => (p.kind === 'text' ? p.text : p.dash ? '╌' : '─')).join(' ');

/** ページの中の図の高さ（bars.css の --bars-h と同じ式） */
const pageH = (price: number, shape: ReturnType<typeof shapeOf>) =>
  price + (shape.legend ? LEGEND_H : 0) + shape.panes * Math.max(PANE_MIN, (price - 36) / 3);

describe('縦の割り付け', () => {
  it('段の数・名前の行によらず、足を描く高さは指標の無いときと同じ（図の高さを CSS の比で足したとき）', () => {
    for (const price of [120, 200, 280])
      for (const s of [
        D,
        OFF,
        withShow({ rsi: false }),
        withShow({ ema: false, macd: false, stoch: false }),
      ]) {
        const shape = shapeOf(s);
        const h = pageH(price, shape);
        const l = barsLayout(h, shape);
        const legend = shape.legend ? LEGEND_H : 0;
        expect(l.plotH - legend).toBeCloseTo(price - 36, 6);
        expect(l.topRoom).toBe(TOP_ROOM + legend);
        // 線を描く所: 名前の行の下に 34px 以上
        for (const pane of l.panes) expect(pane.h - paneTop(pane.h)).toBeGreaterThanOrEqual(35);
        expect(l.panes).toHaveLength(shape.panes);
        expect(l.baseY).toBeCloseTo(h - TIME_BAND, 6);
        const last = l.panes.at(-1);
        if (last) expect(last.y + last.h).toBeCloseTo(l.baseY, 6);
      }
  });
  it('AC-3: 全画面の高さでは段が高くなり、価格の図が横の形で 4 割・縦で半分', () => {
    const inline = barsLayout(pageH(200, shapeOf(D)), shapeOf(D));
    for (const [h, min] of [
      [330, 54],
      [690, 70],
      [840, 90],
    ] as const) {
      const l = barsLayout(h, shapeOf(D));
      expect(l.panes[0]?.h).toBeGreaterThanOrEqual(min);
      expect(l.plotH / (h - TIME_BAND)).toBeGreaterThan(h > 600 ? 0.5 : 0.4);
    }
    expect(barsLayout(690, shapeOf(D)).panes[0]?.h).toBeGreaterThan(inline.panes[0]?.h as number);
  });
  it('ページの中の図より低い全画面（780×360 の窓）では、段を縮めて価格の図を 4 割残す', () => {
    const l = barsLayout(250, shapeOf(D));
    expect(l.plotH / (250 - TIME_BAND)).toBeGreaterThan(0.4);
    for (const p of l.panes) {
      expect(p.h).toBeGreaterThan(36);
      expect(paneTop(p.h)).toBe(18);
    }
  });
  it('段の数が増えても、隙間なく上から並び、段は合わせて 7 割まで', () => {
    for (let panes = 0; panes <= 6; panes++)
      for (const legend of [true, false]) {
        const l = barsLayout(690, { legend, panes });
        expect(l.panes).toHaveLength(panes);
        let y = l.priceY;
        for (const p of l.panes) {
          expect(p.y).toBeCloseTo(y, 6);
          expect(p.h).toBeGreaterThan(0);
          y = p.y + p.h;
        }
        expect(y).toBeCloseTo(l.baseY, 6);
        expect(l.plotH).toBeGreaterThanOrEqual((690 - TIME_BAND) * 0.28);
      }
  });
  it('#447 の範囲の引き継ぎと両立: 全画面 → 閉じるで、段の線は足と同じ横の位置のまま・割り付けも元に戻る', () => {
    const n = 400;
    const entry = 180;
    const start = (viewW: number) => startView('view', entry, 190, n, viewW);
    const pitch = 260 / 30;
    const at0 = start(260);
    const page = { viewW: 260, kept: null, shown: at0, at: { pitch, scroll: 170 * pitch } };
    const to = (l: typeof page | ReturnType<typeof refit>, viewW: number) =>
      refit(l, viewW, n, {
        at: { time: entry, x: (entry + 0.5) * l.at.pitch - l.at.scroll },
        indexOf: (t) => t,
        start,
      });
    const values = Array.from({ length: n }, () => 50);
    /** 段の線の、見えている初めの足の点（窓の中の x） */
    const firstX = (l: { at: { pitch: number; scroll: number } }) => {
      const from = Math.round(l.at.scroll / l.at.pitch);
      const d = linePath(
        values,
        from,
        from + 29,
        (i) => (i + 0.5) * l.at.pitch,
        () => 0,
      );
      return Number(/^M([\d.]+)/.exec(d)?.[1]) - l.at.scroll;
    };
    const wide = to(page, 780);
    const back = to(wide, 260);
    // 同じ 30 本 = 1 本の幅の半分の所から始まる。段を足した高さは横の計算に入らない
    for (const l of [page, wide, back]) expect(firstX(l)).toBeCloseTo(l.at.pitch / 2, 0);
    expect(wide.at.pitch).toBeCloseTo(pitch * 3, 6);
    expect(back.at.scroll).toBeCloseTo(page.at.scroll, 6);
    const h = pageH(200, shapeOf(D));
    expect(barsLayout(h, shapeOf(D)).plotH).toBeCloseTo(164 + LEGEND_H, 1);
    expect(barsLayout(690, shapeOf(D)).plotH).toBeGreaterThan(164);
  });
  it('E7: 4 つとも出さなければ、前と同じ割り付け・同じクラス', () => {
    expect(barsLayout(200, shapeOf(OFF))).toEqual(barsLayout(200));
    expect(shapeClass(shapeOf(OFF))).toBe('');
    expect(shapeClass(undefined)).toBe('');
    expect(shapeClass(shapeOf(D))).toBe(' bars--legend bars--panes3');
  });
});

describe('線と目盛り', () => {
  it('値の無い所で線を切る。すべて無ければ空', () => {
    const x = (i: number) => i;
    const y = (v: number) => v;
    expect(linePath([null, 1, 2, null, 4, 5], 0, 9, x, y)).toBe('M1 1L2 2M4 4L5 5');
    expect(linePath([null, null], 0, 1, x, y)).toBe('');
    expect(linePath([1, 2, 3], 1, 1, x, y)).toBe('M1 2');
  });
  it('RSI・ストキャスは 10〜90（はみ出す値が見えていればそこまで）、MACD は見えている範囲で 0 を含む', () => {
    const ind = indicatorsOf(make(120), D);
    const [a, b, m] = ind.panes;
    if (!a || !b || !m) throw new Error('段');
    const r = { from: 60, to: 110 };
    for (const pane of [a, b]) {
      const seen = pane.lines.flatMap((l) => l.values.slice(60, 111)) as number[];
      expect(paneScale(pane, r)).toEqual({
        min: Math.min(10, ...seen),
        max: Math.max(90, ...seen),
      });
    }
    const flat = { ...a, lines: a.lines.map((l) => ({ ...l, values: l.values.map(() => 50) })) };
    expect(paneScale(flat, r)).toEqual({ min: 10, max: 90 });
    // 目盛りの数字は、接しない高さのときだけ 2 つ
    expect(paneTicks(flat, { min: 10, max: 90 }, 54).map((t) => t.value)).toEqual([70, 30]);
    expect(paneTicks(flat, { min: 10, max: 90 }, 30).map((t) => t.value)).toEqual([70]);
    const s = paneScale(m, r);
    expect(s.min).toBeLessThan(0);
    expect(s.max).toBeGreaterThan(0);
    for (const l of m.lines)
      for (const v of l.values.slice(60, 111)) {
        expect(paneY(s, v as number, 40)).toBeGreaterThanOrEqual(0);
        expect(paneY(s, v as number, 40)).toBeLessThanOrEqual(40);
      }
    // 値がまだ無い・ずっと 0 でも幅を持つ
    expect(paneScale(m, { from: 0, to: 3 })).toEqual({ min: -1, max: 1 });
    // 全く動かない足: 計算の誤差に目盛りを合わせない
    for (const c of [38123.45, 0.1, 1.08523]) {
      const still = make(120).map((x) => ({ ...x, open: c, high: c, low: c, close: c }));
      const pane = indicatorsOf(still, D).panes[2];
      if (!pane) throw new Error('段');
      expect(paneScale(pane, { from: 60, to: 119 }), String(c)).toEqual({ min: -1, max: 1 });
    }
  });
  it('線は段の名前の行に重ならない（どの高さの段でも・下の端にも接しない）', () => {
    for (const h of [54, 72, 120]) {
      expect(paneY({ min: 10, max: 90 }, 90, h)).toBe(18);
      expect(paneY({ min: 10, max: 90 }, 10, h)).toBe(h - 2);
    }
  });
  it('始まりの近くの、本来の値からのずれが大きい所は描かない（長い足で計算した値と比べる）', () => {
    const long = make(400);
    const cut = long.slice(200);
    const whole = indicatorsOf(long, D).panes;
    const part = indicatorsOf(cut, D).panes;
    for (const [k, need] of [
      [0, 43],
      [2, 46],
    ] as const) {
      const got = part[k]?.lines[0]?.values ?? [];
      expect(got.findIndex((v) => v !== null)).toBe(need - 1);
      expect(part[k]?.lines[0]?.need).toBe(need);
    }
    for (let i = 42; i < 200; i++)
      expect(
        Math.abs(
          (part[0]?.lines[0]?.values[i] as number) -
            (whole[0]?.lines[0]?.values[i + 200] as number),
        ),
      ).toBeLessThan(3);
    // シグナルと棒は 53 本目から
    expect(part[2]?.lines[1]?.values.findIndex((v) => v !== null)).toBe(52);
    expect(part[2]?.hist?.findIndex((v) => v !== null)).toBe(52);
  });
  it('移動平均が見えている所ですべて図の外なら ↑ / ↓', () => {
    const r = { from: 0, to: 2 };
    expect(emaAway([10, 11, 12], r, { min: 0, max: 9 })).toBe('↑');
    expect(emaAway([10, 11, 12], r, { min: 13, max: 20 })).toBe('↓');
    expect(emaAway([10, 11, 12], r, { min: 11, max: 20 })).toBe('');
    expect(emaAway([null, null, null], r, { min: 0, max: 1 })).toBe('');
  });
});

describe('名前の行と読み上げ', () => {
  it('桁: 価格の大きさで 6 桁・負の値は −・0 に丸まる負は 0', () => {
    expect([39012.3, 1.08523, 151.2, 101234, 1_500_000, 0].map(digitsOf)).toEqual([
      1, 5, 3, 0, 0, 2,
    ]);
    expect(formatInd(39012.34, 1)).toBe('39012.3');
    expect(formatInd(-1.256, 2)).toBe('−1.26');
    expect(formatInd(-0.001, 1)).toBe('0.0');
  });
  it('選んでいなければ名前だけ、選ぶと値', () => {
    const bars = make(120);
    const ind = indicatorsOf(bars, D);
    const at = { count: 120, range: { from: 70, to: 119 }, width: 304 };
    const p = ind.panes[1];
    if (!p) throw new Error('段');
    expect(words(indicatorRow('EMA', ind.emas, { ...at, index: null }))).toBe('EMA ─ 5 ─ 25 ─ 75');
    expect(words(indicatorRow(p.name, p.lines, { ...at, index: null }))).toBe(
      'ストキャス 14/3/3 ─ %K ╌ %D',
    );
    const e5 = ema(
      bars.map((b) => b.close),
      5,
    )[100] as number;
    expect(words(indicatorRow('EMA', ind.emas, { ...at, index: 100 }))).toContain(
      `─ 5 ${e5.toFixed(2)}`,
    );
  });
  it('E5: 日足が 52 本だけなら EMA 75 は線が無く、理由を書く。ほかは出る', () => {
    const ind = indicatorsOf(make(52), D);
    const range = { from: 10, to: 51 };
    expect(ind.emas[2]?.values.every((v) => v === null)).toBe(true);
    expect(missingText(ind.emas[2] as never, 52, range)).toBe('足不足 52/75本');
    expect(
      words(indicatorRow('EMA', ind.emas, { count: 52, range, index: null, width: 304 })),
    ).toBe('EMA ─ 5 ─ 25 ─ 75 足不足 52/75本');
    for (const l of [...ind.emas.slice(0, 2), ...ind.panes.flatMap((p) => p.lines)])
      expect(missingText(l, 52, range)).toBe(l.key === 'macdSignal' ? '足不足 52/53本' : '');
    expect(indicatorSpeech(ind, null)).toContain('EMA 75 は足が足りません（75本要るところ 52本）');
  });
  it('まだ値の出ない所まで払ったら「75本目から」', () => {
    const ind = indicatorsOf(make(200), D);
    expect(missingText(ind.emas[2] as never, 200, { from: 0, to: 60 })).toBe('75本目から');
    expect(missingText(ind.emas[2] as never, 200, { from: 0, to: 74 })).toBe('');
  });
  it('どの桁の価格でも、値と「足不足」の理由が幅の中に入る（360px の窓の図は 274px まで）', () => {
    for (const base of [1.08, 151, 4321, 39012, 101234])
      for (const width of [274, 304, 700]) {
        const ind = indicatorsOf(make(200, base), D);
        const at = { count: 200, range: { from: 150, to: 199 }, index: 190, width };
        const scale = { min: 0, max: base * 2 };
        const row = indicatorRow('EMA', ind.emas, { ...at, scale });
        expect(row.width, `${base} ${width}`).toBeLessThanOrEqual(width);
        // 3 本の線の見本と期間・値はどの幅でも残る
        expect(words(row)).toMatch(/─ 5 [\d.]+ ─ 25 [\d.]+ ─ 75 [\d.]+$/);
        for (const p of ind.panes)
          expect(indicatorRow(p.name, p.lines, at).width, p.id).toBeLessThanOrEqual(width);
        const few = indicatorsOf(make(52, base), D);
        const short = { count: 52, range: { from: 10, to: 51 }, index: 50, width };
        const got = indicatorRow('EMA', few.emas, { ...short, scale });
        expect(got.width, `${base} ${width} 足不足`).toBeLessThanOrEqual(width);
        expect(words(got)).toMatch(/52\/75本$/);
      }
  });
  it('読み上げは選んだ足のすべての指標の値', () => {
    const bars = make(120);
    const ind = indicatorsOf(bars, D);
    const r = rsi(
      bars.map((b) => b.close),
      14,
    )[100] as number;
    const said = indicatorSpeech(ind, 100);
    expect(said).toContain(`RSI ${r.toFixed(1)}`);
    expect(said.split('、')).toHaveLength(8);
    expect(indicatorSpeech(ind, null)).toBe('');
    expect(indicatorSpeech(ind, 3)).toContain('EMA 5 はこの足ではまだ値がありません');
  });
});

describe('図の木', () => {
  const bars = make(120);
  const facts = {
    side: 'L' as const,
    option: false,
    entries: [{ time: T0 + 20 * H4, price: 1000 }],
    exit: { time: T0 + 24 * H4, price: 1010 },
    lc: 990,
  };
  const viewOf = (b: Bar[]): BarsView => ({
    kind: 'chart',
    frame: '4 時間足',
    data: { timeframe: '4h', symbol: 'EXAMPLE', source: 'Hyperliquid', bars: b },
    model: barsChartModel(b, '4h', facts),
    facts,
  });
  const props = (s: ChartSettings | null, over: Partial<BarsChartViewProps> = {}) => ({
    view: viewOf(bars),
    mode: 'pick' as const,
    prefix: 'answer' as const,
    ui: { selected: null, announce: '' },
    scroll: 400,
    width: 360,
    height: 352,
    onInput: () => {},
    ...(s ? { ind: indicatorsOf(bars, s), shape: shapeOf(s) } : {}),
    ...over,
  });
  const rows = (t: ReturnType<typeof expand>) =>
    all(t, (e) => e.props['data-ind-row'] !== undefined).map((e) => e.props['data-ind-row']);
  const lines = (t: ReturnType<typeof expand>) =>
    all(t, (e) => e.props['data-ind'] !== undefined).map((e) => e.props['data-ind']);

  it('AC-2: 何も押さずに EMA 3 本と 3 つの段。ページの中も全画面も・見るだけも同じ', () => {
    for (const mode of ['pick', 'view'] as const)
      for (const t of [
        expand(BarsChartView(props(D, { mode }))),
        expand(BarsFullView(props(D, { mode }))),
      ]) {
        expect(rows(t)).toEqual(['ema', 'rsi', 'stoch', 'macd']);
        expect(lines(t)).toEqual([
          'ema1',
          'ema2',
          'ema3',
          'rsi',
          'stochK',
          'stochD',
          'macd',
          'macdSignal',
        ]);
        expect(JSON.stringify(t)).not.toMatch(/NaN|Infinity|undefined/);
      }
  });
  it('E7・読み込み中: 指標なし / 高さのクラスだけ', () => {
    const t = expand(BarsChartView(props(null)));
    expect([rows(t), lines(t)]).toEqual([[], []]);
    expect(byId(t, barsIds('answer').indicators)).toBeUndefined();
    const wait = expand(BarsChartView(props(D, { view: { kind: 'loading', frame: '4 時間足' } })));
    expect(all(wait, hasClass('bars--panes3'))).toHaveLength(1);
  });
  it('#462 E5: 5 つとも消すと、足と時刻の帯だけ。足を描く高さは指標のある図と同じ', () => {
    const none = { ...D, show: { ema: false, rsi: false, stoch: false, macd: false, pnl: false } };
    const t = expand(BarsChartView(props(none, { height: 200, scroll: 100 })));
    expect([rows(t), lines(t)]).toEqual([[], []]);
    expect(all(t, (e) => /bars--(panes|legend)/.test(String(e.props.class ?? '')))).toEqual([]);
    expect(all(t, hasClass('bars__lc'))).toHaveLength(1);
    expect(all(t, hasClass('bars__tri'))).toHaveLength(2);
    expect(JSON.stringify(t)).not.toMatch(/NaN|Infinity|undefined/);
    expect(JSON.stringify(expand(BarsFullView(props(none))))).not.toMatch(/NaN|Infinity/);
    const bare = barsLayout(200, shapeOf(none));
    const all4 = barsLayout(pageH(200, shapeOf(D)), shapeOf(D));
    expect(all4.plotH - all4.topRoom).toBeCloseTo(bare.plotH - bare.topRoom, 5);
    expect(bare.baseY).toBe(bare.priceY);
  });
  it('E9・AC-4: 段の所を押しても、価格の図と同じ足を選ぶ。時刻の帯は選ばない', () => {
    const got: BarsInput[] = [];
    const t = expand(BarsChartView(props(D, { scroll: 0, onInput: (i) => got.push(i) })));
    const id = barsIds('answer').surface;
    pressSurface(t, id, 7);
    const surface = byId(t, id) as El;
    const press = (clientY: number) =>
      (surface.props.onClick as (ev: unknown) => void)({
        clientX: 7 * 8 + 4,
        clientY,
        currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0 }), scrollLeft: 0 },
      });
    press(300);
    press(352 - TIME_BAND + 2);
    expect(got).toEqual([
      { type: 'pick', index: 7 },
      { type: 'pick', index: 7 },
    ]);
  });
  it('AC-5: 選んだ足の値（指した足が優先）。読み上げは選んだ足だけ', () => {
    const ui = { selected: 80, announce: 'LC に入れました' };
    const r = rsi(
      bars.map((b) => b.close),
      14,
    );
    const row = (t: ReturnType<typeof expand>) =>
      text(all(t, (e) => e.props['data-ind-row'] === 'rsi'));
    const said = (t: ReturnType<typeof expand>) =>
      text(byId(t, barsIds('answer').indicators) as El);
    const t = expand(BarsChartView(props(D, { ui })));
    expect(row(t)).toContain(`RSI 14${(r[80] as number).toFixed(1)}`);
    expect(said(t)).toContain(`RSI ${(r[80] as number).toFixed(1)}`);
    const h = expand(BarsChartView(props(D, { ui, hover: 90 })));
    expect(row(h)).toContain(`RSI 14${(r[90] as number).toFixed(1)}`);
    expect(said(h)).toBe(said(t));
    expect(said(expand(BarsChartView(props(D))))).toBe('');
  });
  it('AC-6: 1 本だけの足でも数でない値を描かない', () => {
    const one = bars.slice(0, 1);
    const t = expand(
      BarsChartView(props(D, { view: viewOf(one), ind: indicatorsOf(one, D), scroll: 0 })),
    );
    expect(JSON.stringify(t)).not.toMatch(/NaN|Infinity/);
    expect(all(t, (e) => e.props['data-ind'] !== undefined).every((e) => e.props.d === '')).toBe(
      true,
    );
    expect(AXIS_W).toBe(52);
  });
});
