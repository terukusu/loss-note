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
  type BarsShape,
  type BarsView,
  barsChartModel,
  barsLayout,
  fullShape,
  ICHIMOKU_ROW_W,
  LEGEND_H,
  legendRowsIn,
  PANE_MIN,
  TIME_BAND,
  TOP_ROOM,
} from '../../ui/src/lib/bars-chart';
import {
  cloudName,
  cloudPaths,
  digitsOf,
  emaAway,
  formatInd,
  indicatorRow,
  indicatorSpeech,
  indicatorsOf,
  legendRowsOf,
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
  price + legendRowsIn(shape) * LEGEND_H + shape.panes * Math.max(PANE_MIN, (price - 36) / 3);

describe('縦の割り付け', () => {
  it('段の数・名前の行によらず、足を描く高さは指標の無いときと同じ（図の高さを CSS の比で足したとき）', () => {
    for (const price of [120, 200, 280])
      for (const s of [
        D,
        OFF,
        withShow({ rsi: false }),
        withShow({ ichimoku: true }),
        withShow({ ichimoku: true, ema: false, rsi: false }),
        withShow({ ema: false, macd: false, stoch: false }),
      ]) {
        const shape = shapeOf(s);
        const h = pageH(price, shape);
        const l = barsLayout(h, shape);
        const legend = legendRowsIn(shape) * LEGEND_H;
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

describe('一目均衡表（#477・設計書 C145）', () => {
  const ON = withShow({ ichimoku: true });
  const wide = { min: 0, max: 1e7 };
  /** 足の並びの、雲の面の広さ（x = 足の番号・y = 値） */
  const area = (d: string) =>
    d
      .split('M')
      .filter(Boolean)
      .reduce((sum, part) => {
        const pts = part
          .replace('Z', '')
          .split('L')
          .map((q) => q.split(' ').map(Number) as [number, number]);
        const twice = pts.reduce((a, [x, y], i) => {
          const [nx, ny] = pts[(i + 1) % pts.length] as [number, number];
          return a + x * ny - nx * y;
        }, 0);
        return sum + Math.abs(twice) / 2;
      }, 0);
  const id = (v: number) => v;

  it('初めの設定では出ない。出すと名前の行が 2 行増え、段は増えない', () => {
    expect(indicatorsOf(make(120), D).ichimoku).toBeNull();
    expect(shapeOf(D)).toEqual({ legend: true, panes: 3 });
    expect(shapeOf(ON)).toEqual({ legend: true, ichimoku: 2, panes: 3 });
    expect(shapeClass(shapeOf(ON))).toBe(' bars--legend3 bars--panes3');
    expect(shapeClass(shapeOf({ ...ON, show: { ...OFF.show, ichimoku: true } }))).toBe(
      ' bars--legend2',
    );
  });
  it('AC-5: 足を描く高さは出す前と同じ（ページの中の図）。広い全画面では 1 行にまとめる', () => {
    for (const price of [120, 200, 280]) {
      const [a, b] = [D, ON].map((s) => barsLayout(pageH(price, shapeOf(s)), shapeOf(s)));
      if (!a || !b) throw new Error('形');
      expect(b.plotH - b.topRoom).toBeCloseTo(a.plotH - a.topRoom, 6);
      expect(b.panes.map((p) => p.h)).toEqual(a.panes.map((p) => p.h));
    }
    const s: BarsShape = { ...shapeOf(ON), panes: 4, pnl: true };
    expect(fullShape(700, s, ICHIMOKU_ROW_W)).toEqual({ ...s, ichimoku: 1 });
    expect(fullShape(700, s, ICHIMOKU_ROW_W - 1)).toEqual(s);
    // 低い窓: 含み損益の段を外しても、一目均衡表の行は残る
    expect(fullShape(300, s, 800)).toEqual({ legend: true, ichimoku: 1, panes: 3 });
    // 幅の狭いスマホを横にした全画面でも、足を描く高さが残る
    const l = barsLayout(250, fullShape(250, shapeOf(ON), 700));
    expect(l.plotH - l.topRoom).toBeGreaterThan(40);
  });
  it('AC-3・E6: 60 本では先行スパン 2 が「足不足 60/77本」で雲は無い。ほかは出る', () => {
    const ind = indicatorsOf(make(60), ON);
    const c = ind.ichimoku;
    if (!c) throw new Error('一目');
    const range = { from: 20, to: 59 };
    expect(c.main.map((l) => missingText(l, 60, range))).toEqual(['', '', '']);
    expect(c.spans.map((l) => missingText(l, 60, range))).toEqual(['', '足不足 60/77本']);
    expect(cloudPaths(c.spans[0].values, c.spans[1].values, 0, 59, id, id)).toEqual({
      up: '',
      down: '',
    });
    expect(cloudName(c, 55)).toBe('');
    expect(indicatorSpeech(ind, null)).toContain(
      '先行スパン2 は足が足りません（77本要るところ 60本）',
    );
  });
  it('遅行スパンは後ろの 25 本に無い: そこだけを見ていれば「95本目まで」', () => {
    const ind = indicatorsOf(make(120), ON);
    const l = ind.ichimoku?.main[2];
    if (!l) throw new Error('遅行');
    expect(missingText(l, 120, { from: 95, to: 119 })).toBe('95本目まで');
    expect(missingText(l, 120, { from: 94, to: 119 })).toBe('');
    expect(missingText(l, 20, { from: 0, to: 19 })).toBe('足不足 20/26本');
    expect(indicatorSpeech(ind, 95)).toContain(
      '遅行スパン はこの足には値がありません（95本目まで）',
    );
    expect(indicatorSpeech(ind, 94)).not.toContain('遅行スパン はこの足');
  });
  it('AC-4・E7: 雲は交わる所で上昇と下降に分かれる', () => {
    // 差が +2 → −2: 真ん中の 0.5 で交わる
    const p = cloudPaths([12, 8], [10, 10], 0, 1, id, id);
    expect(p).toEqual({ up: 'M0 12L0.5 10L0.5 10L0 10Z', down: 'M0.5 10L1 8L1 10L0.5 10Z' });
    // ちょうど同じ値の足で替わる
    expect(cloudPaths([12, 10, 8], [10, 10, 10], 0, 2, id, id)).toEqual({
      up: 'M0 12L1 10L1 10L0 10Z',
      down: 'M1 10L2 8L2 10L1 10Z',
    });
    // 同じ値だけ・値の無い所は描かない
    expect(cloudPaths([5, 5, 5], [5, 5, 5], 0, 2, id, id)).toEqual({ up: '', down: '' });
    expect(cloudPaths([12, null, 12, 12], [10, 10, 10, 10], 0, 3, id, id).up).toBe(
      'M2 12L3 12L3 10L2 10Z',
    );
  });
  it('性質: 上昇と下降の面を合わせた広さは、2 本の差の絶対値の積分と同じ', () => {
    let s = 5;
    const r = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return Math.round((s / 4294967296) * 40) - 20;
    };
    for (let k = 0; k < 40; k++) {
      const a = Array.from({ length: 30 }, r);
      const b = Array.from({ length: 30 }, r);
      const want = { up: 0, down: 0 };
      for (let i = 1; i < 30; i++) {
        const [p, q] = [
          (a[i - 1] as number) - (b[i - 1] as number),
          (a[i] as number) - (b[i] as number),
        ];
        if (p * q >= 0) want[p + q > 0 ? 'up' : 'down'] += Math.abs(p + q) / 2;
        else {
          const t = p / (p - q);
          want[p > 0 ? 'up' : 'down'] += (Math.abs(p) * t) / 2;
          want[q > 0 ? 'up' : 'down'] += (Math.abs(q) * (1 - t)) / 2;
        }
      }
      const got = cloudPaths(a, b, 0, 29, id, id);
      // 道筋は 0.01 に丸める
      expect(Math.abs(area(got.up) - want.up)).toBeLessThan(1);
      expect(Math.abs(area(got.down) - want.down)).toBeLessThan(1);
    }
  });
  it('AC-7: 名前の行。選んでいなければ期間、選ぶと 5 つの値と雲の向き', () => {
    const ind = indicatorsOf(make(200), ON);
    const at = { count: 200, range: { from: 100, to: 190 }, width: 304, scale: wide };
    const rows = (index: number | null, shape = shapeOf(ON), width = 304) =>
      legendRowsOf(ind, { ...at, width, index }, shape);
    expect(rows(null).map((r) => r.id)).toEqual(['ema', 'ichimoku', 'cloud']);
    expect(rows(null).slice(1).map(words)).toEqual([
      '一目 9/26/52/26 ─ 転換 ─ 基準 ╌ 遅行',
      '雲 ─ 先行1 ╌ 先行2',
    ]);
    const c = ind.ichimoku;
    if (!c) throw new Error('一目');
    const name = cloudName(c, 150);
    expect(name).toMatch(/^(上昇|下降)の雲$/);
    const [, , cloud] = rows(150);
    if (!cloud) throw new Error('行');
    expect(words(cloud).startsWith(`${name} ─ 先行1 `)).toBe(true);
    // 広い全画面の 1 行にも雲の向き
    const one = rows(150, { ...shapeOf(ON), ichimoku: 1 }, 790);
    expect(one).toHaveLength(2);
    expect(words(one[1] as never)).toContain(name);
    expect(indicatorSpeech(ind, 150)).toContain(name);
    expect(indicatorSpeech(ind, 150)).toMatch(
      /転換線 [\d.]+、基準線 [\d.]+、遅行スパン [\d.]+、先行スパン1 /,
    );
    // 両方の向きが出る
    const seen = new Set(Array.from({ length: 200 }, (_, i) => cloudName(c, i)));
    expect([...seen].sort()).toEqual(['', '上昇の雲', '下降の雲']);
  });
  it('AC-7: どの桁の価格でも、値・理由・↑ が幅の中に入る（360px の窓の図は 274px まで）', () => {
    for (const base of [1.08, 151, 4321, 39012, 101234, 1_500_000])
      for (const n of [60, 200])
        for (const scale of [
          { min: 0, max: base * 2 },
          { min: base * 3, max: base * 4 },
        ])
          for (const [width, ichi] of [
            [274, 2],
            [304, 2],
            [ICHIMOKU_ROW_W - AXIS_W - 40, 1],
          ] as const) {
            const ind = indicatorsOf(make(n, base), ON);
            const at = {
              count: n,
              range: { from: n - 50, to: n - 1 },
              index: n - 30,
              width,
              scale,
            };
            const [, ...got] = legendRowsOf(ind, at, { ...shapeOf(ON), ichimoku: ichi });
            expect(got).toHaveLength(ichi);
            // 雲の向きは、狭い幅でも縮めない
            const name = ind.ichimoku ? cloudName(ind.ichimoku, n - 30) : '';
            if (ichi === 2 && name) expect(words(got[1] as never)).toContain(name);
            for (const row of got)
              expect(row.width, `${base} ${width} ${words(row)}`).toBeLessThanOrEqual(width);
            expect(got.flatMap((r) => r.parts).filter((p) => p.kind === 'swatch')).toHaveLength(5);
            const values = got
              .flatMap((r) => r.parts)
              .filter((p) => p.kind === 'text' && p.tone === 'value');
            expect(values).toHaveLength(n === 60 ? 4 : 5);
          }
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
    const none = {
      ...D,
      show: { ...D.show, ema: false, rsi: false, stoch: false, macd: false, pnl: false },
    };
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
  it('#477 AC-2・AC-4〜AC-6: 一目均衡表は足・移動平均・印・LC の線より先に描く。図の横の長さ・値幅は同じ。下降の雲だけ斜線', () => {
    const on = withShow({ ichimoku: true });
    for (const full of [false, true]) {
      const View = full ? BarsFullView : BarsChartView;
      const [a, b] = [D, on].map((s) =>
        expand(View(props(s, { height: pageH(200, shapeOf(s)), scroll: 100 }))),
      );
      if (!a || !b) throw new Error('木');
      expect(lines(a)).not.toContain('ichiTenkan');
      expect(
        lines(b)
          .filter((k) => String(k).startsWith('ichi'))
          .sort(),
      ).toEqual(['ichiKijun', 'ichiLagging', 'ichiSpanA', 'ichiSpanB', 'ichiTenkan']);
      const flat = all(b, () => true);
      const at = (f: (e: El) => boolean) => flat.findIndex(f);
      const ichi = Math.max(
        ...flat.flatMap((e, i) => (String(e.props['data-ind']).startsWith('ichi') ? [i] : [])),
      );
      for (const later of [
        at((e) => e.props['data-bar'] !== undefined),
        at((e) => e.props['data-ind'] === 'ema1'),
        at(hasClass('bars__tri')),
        at(hasClass('bars__vline')),
        at(hasClass('bars__lc')),
      ])
        expect(later).toBeGreaterThan(ichi);
      const plot = (t: typeof a) => all(t, hasClass('bars__plot'))[0]?.props.width;
      expect(plot(b)).toBe(plot(a));
      const count = (t: typeof a) => all(t, (e) => e.props['data-bar'] !== undefined).length;
      expect(count(b)).toBe(count(a));
      const cloud = (k: string) => all(b, (e) => e.props['data-cloud'] === k)[0]?.props;
      expect(cloud('hatch')?.d).toBe(cloud('down')?.d);
      expect(cloud('hatch')?.fill).toBe(`url(#${barsIds('answer').hatch})`);
      expect(all(b, (e) => e.props.id === barsIds('answer').hatch)).toHaveLength(1);
      expect(JSON.stringify(b)).not.toMatch(/NaN|Infinity|undefined/);
      if (full) continue;
      // 値幅は同じ: 足の体の高さがそろう
      const bodies = (t: typeof a) =>
        all(t, hasClass('bars__body')).map((e) => Number(e.props.height).toFixed(4));
      expect(bodies(b)).toEqual(bodies(a));
    }
  });
  it('E9・AC-4: 段の所を押しても、価格の図と同じ足を選ぶ。時刻の帯は選ばない', () => {
    const got: BarsInput[] = [];
    const t = expand(
      BarsChartView(
        props(D, { scroll: 0, cross: { index: 0, price: null }, onInput: (i) => got.push(i) }),
      ),
    );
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
