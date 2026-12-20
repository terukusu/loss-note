// 足のデータから描くチャートの純関数（#386・設計書 C112 の契約）。例の表（b1〜b6・D・M・P・K）と性質テスト。値はすべて架空
import { describe, expect, it } from 'vitest';
import { TIMEFRAMES, type Timeframe } from '../../core/trade';
import {
  BAR_MS,
  BAR_PITCH,
  BARS_FAILED,
  BARS_OUT_OF_RANGE,
  BARS_UI_START,
  type Bar,
  type BarsView,
  barAtX,
  barIndexAt,
  barsAnnounce,
  barsAvailability,
  barsChartModel,
  barsHint,
  barsReadout,
  barsStep,
  barsSubLine,
  barsViewOf,
  barTimeLabel,
  type DraftFacts,
  draftFacts,
  freshAnnounce,
  initialScroll,
  lcActionOf,
  lcPlacement,
  markGlyphDir,
  markPricesIn,
  PICK_BOTTOM,
  PLOT_H,
  PLOT_TOP,
  parseBarsResponse,
  parseBarsSummary,
  pickLcValue,
  plotHOf,
  priceScale,
  priceTicks,
  scrollToShow,
  shownPriceTicks,
  shownTimeTicks,
  stepSelection,
  TIME_LABEL_HALF,
  timeTicks,
  visibleRange,
} from '../../ui/src/lib/bars-chart';
import { toLocalInput } from '../../ui/src/lib/datetime';
import { EMPTY_DRAFT } from '../../ui/src/lib/record-form';
import { forAll } from '../core/helpers/prng';
import { at, B, BARS_DOC, BARS_SUMMARY } from './helpers/bars-examples';

const fs = (
  globalThis as unknown as {
    process: {
      getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, enc: 'utf8'): string };
    };
  }
).process.getBuiltinModule('node:fs');

/** 足を持たない L の取引の事実（既定 M1: イン 100.6（09:12）・決済 100.3（09:22）） */
const facts = (over: Partial<DraftFacts> = {}): DraftFacts => ({
  entries: [{ time: at(9, 12), price: 100.6 }],
  exit: { time: at(9, 22), price: 100.3 },
  side: 'L',
  option: false,
  lc: null,
  ...over,
});
const b = (i: number) => B[i] as Bar;

describe('時間足の長さ（API の bars.TIMEFRAME_MS と同じ値）', () => {
  it('9 つの時間足の表が API の Python の表と一致する（1w = 7 日・1M = 31 日）', () => {
    const src = fs.readFileSync(
      new URL('../../api/src/loss_note_api/bars.py', import.meta.url),
      'utf8',
    );
    const block = /TIMEFRAME_MS = \{([\s\S]*?)\n\}/.exec(src)?.[1] ?? '';
    const api: Record<string, number> = {};
    for (const m of block.matchAll(/"(\w+)":\s*([^,\n]+),/g)) {
      const expr = (m[2] ?? '').replace(/_DAY_MS/g, '86400000').replace(/_/g, '');
      api[m[1] ?? ''] = (expr.split('*') as string[]).reduce((a, x) => a * Number(x.trim()), 1);
    }
    expect(api).toEqual(BAR_MS);
    expect(Object.keys(BAR_MS)).toEqual([...TIMEFRAMES]);
    expect(BAR_MS['1w']).toBe(7 * 86_400_000);
    expect(BAR_MS['1M']).toBe(31 * 86_400_000);
  });
});

describe('応答と要約の検査', () => {
  it('例の足の応答はそのまま読める（出どころつき）', () => {
    const d = parseBarsResponse(BARS_DOC);
    expect(d?.timeframe).toBe('5m');
    expect(d?.symbol).toBe('EXAMPLE:IDX1!');
    expect(d?.source).toBe('TradingView');
    expect(d?.bars).toEqual(B);
  });

  it('volume つきの足も読む（描かない）・出どころの無い応答も読む', () => {
    const { source: _s, ...rest } = BARS_DOC;
    const d = parseBarsResponse({ ...rest, bars: B.map((x) => ({ ...x, volume: 12 })) });
    expect(d?.source).toBeUndefined();
    expect(d?.bars[0]).toEqual(b(0));
  });

  const bad: readonly [string, unknown][] = [
    ['本文でない', null],
    ['知らない時間足', { ...BARS_DOC, timeframe: '2h' }],
    ['記号が文字でない', { ...BARS_DOC, symbol: 1 }],
    ['出どころが文字でない', { ...BARS_DOC, source: 3 }],
    ['足が 0 本', { ...BARS_DOC, bars: [] }],
    [
      '足が 5,001 本',
      { ...BARS_DOC, bars: Array.from({ length: 5001 }, (_, i) => ({ ...b(0), time: i })) },
    ],
    ['時刻が昇順でない', { ...BARS_DOC, bars: [b(1), b(0)] }],
    ['時刻が同じ', { ...BARS_DOC, bars: [b(0), b(0)] }],
    ['時刻が整数でない', { ...BARS_DOC, bars: [{ ...b(0), time: 1.5 }] }],
    ['価格が有限でない', { ...BARS_DOC, bars: [{ ...b(0), high: Number.POSITIVE_INFINITY }] }],
    ['価格が文字', { ...BARS_DOC, bars: [{ ...b(0), close: '100' }] }],
    ['高値 < 始値・終値', { ...BARS_DOC, bars: [{ ...b(0), high: 100.1 }] }],
    ['安値 > 始値・終値', { ...BARS_DOC, bars: [{ ...b(0), low: 100.1 }] }],
    ['volume が数でない', { ...BARS_DOC, bars: [{ ...b(0), volume: 'x' }] }],
  ];
  it.each(bad)('%s は読めない（null）', (_n, json) => {
    expect(parseBarsResponse(json)).toBeNull();
  });

  it('要約は形が合えば読み、違えば null（= 要約なしと同じ）', () => {
    expect(parseBarsSummary({ bars: BARS_SUMMARY })).toEqual(BARS_SUMMARY);
    expect(parseBarsSummary({})).toBeNull();
    expect(parseBarsSummary(null)).toBeNull();
    expect(parseBarsSummary({ bars: { ...BARS_SUMMARY, timeframe: 'x' } as never })).toBeNull();
    expect(parseBarsSummary({ bars: { ...BARS_SUMMARY, count: 0 } })).toBeNull();
    expect(parseBarsSummary({ bars: { ...BARS_SUMMARY, firstTime: 1.5 } })).toBeNull();
  });
});

describe('R1 表示の条件（barsAvailability・barsViewOf）', () => {
  const entryAt = (t: number | undefined) =>
    facts({ entries: t === undefined ? [{}] : [{ time: t }] });
  it('D1・D3・D4・D6: 最初の足の開始 ≤ 最初のエントリー ＜ 最後の足の開始 + 5 分', () => {
    expect(barsAvailability(B, '5m', entryAt(at(9, 12)))).toBe('draw');
    expect(barsAvailability(B, '5m', entryAt(at(8, 30)))).toBe('outOfRange');
    expect(barsAvailability(B, '5m', entryAt(at(9, 29)))).toBe('draw');
    expect(barsAvailability(B, '5m', entryAt(at(9, 30)))).toBe('outOfRange');
    expect(barsAvailability(B, '5m', entryAt(at(9, 30) - 1))).toBe('draw');
    expect(barsAvailability(B, '5m', entryAt(at(9, 0)))).toBe('draw');
    expect(barsAvailability(B, '5m', entryAt(at(9, 0) - 1))).toBe('outOfRange');
    // D6: 範囲は最初のエントリー（時刻のあるエントリーの最小）で見る
    const two = facts({ entries: [{ time: at(9, 22) }, { time: at(9, 12) }] });
    expect(barsAvailability(B, '5m', two)).toBe('draw');
    const late = facts({ entries: [{ time: at(9, 35) }, { time: at(9, 12) }] });
    expect(barsAvailability(B, '5m', late)).toBe('draw');
    const early = facts({ entries: [{ time: at(9, 22) }, { time: at(8, 55) }] });
    expect(barsAvailability(B, '5m', early)).toBe('outOfRange');
  });

  it('エントリーの時刻が空・読めないときは outOfRange', () => {
    expect(barsAvailability(B, '5m', entryAt(undefined))).toBe('outOfRange');
    expect(barsAvailability(B, '5m', facts({ entries: [] }))).toBe('outOfRange');
  });

  it('1w = 7 日・1M = 31 日の長さで最後の足の終わりを決める', () => {
    const day = 86_400_000;
    const one = [{ ...b(0), time: 0 }];
    expect(barsAvailability(one, '1w', entryAt(7 * day - 1))).toBe('draw');
    expect(barsAvailability(one, '1w', entryAt(7 * day))).toBe('outOfRange');
    expect(barsAvailability(one, '1M', entryAt(31 * day - 1))).toBe('draw');
    expect(barsAvailability(one, '1M', entryAt(31 * day))).toBe('outOfRange');
  });

  it('描き分け: 要約なし = null・読み込み中・読めなかった・範囲外の 1 行・描く', () => {
    const f = facts();
    const data = parseBarsResponse(BARS_DOC);
    if (!data) throw new Error('読めない');
    expect(barsViewOf(null, { phase: 'ready', id: 'x', data }, f)).toBeNull();
    expect(barsViewOf(BARS_SUMMARY, { phase: 'idle' }, f)?.kind).toBe('loading');
    expect(barsViewOf(BARS_SUMMARY, { phase: 'loading', id: 'x' }, f)).toEqual({
      kind: 'loading',
      sub: ['5 分足'],
    });
    expect(barsViewOf(BARS_SUMMARY, { phase: 'failed', id: 'x' }, f)).toEqual({
      kind: 'message',
      text: BARS_FAILED,
      sub: ['5 分足'],
    });
    expect(
      barsViewOf(
        BARS_SUMMARY,
        { phase: 'ready', id: 'x', data },
        facts({ entries: [{ time: at(8, 30) }] }),
      ),
    ).toEqual({
      kind: 'message',
      text: BARS_OUT_OF_RANGE,
      sub: ['5 分足', 'EXAMPLE:IDX1!', 'TradingView'],
    });
    const v = barsViewOf(BARS_SUMMARY, { phase: 'ready', id: 'x', data }, f);
    expect(v?.kind).toBe('chart');
    expect(v?.sub).toEqual(['5 分足', 'EXAMPLE:IDX1!', 'TradingView']);
  });

  it('範囲は読み出した足で見る（要約が食い違っても本体の最初と最後）', () => {
    const data = parseBarsResponse(BARS_DOC);
    if (!data) throw new Error('読めない');
    const wide = { ...BARS_SUMMARY, firstTime: at(8, 0) };
    expect(
      barsViewOf(wide, { phase: 'ready', id: 'x', data }, facts({ entries: [{ time: at(8, 30) }] }))
        ?.kind,
    ).toBe('message');
  });

  it('添えは時間足 · 記号 · 出どころ（出どころが無ければ 2 つ）', () => {
    expect(barsSubLine('5m', { symbol: 'EXAMPLE:IDX1!', source: 'TradingView' })).toEqual([
      '5 分足',
      'EXAMPLE:IDX1!',
      'TradingView',
    ]);
    expect(barsSubLine('1d', { symbol: 'EXAMPLE:IDX1!' })).toEqual(['日足', 'EXAMPLE:IDX1!']);
  });
});

describe('R3 印（barIndexAt・barsChartModel）', () => {
  it('開始がその時刻以前で最も遅い足。最初の足より前・最後の足の終わり以後は null', () => {
    expect(barIndexAt(B, '5m', at(9, 12))).toBe(2);
    expect(barIndexAt(B, '5m', at(9, 0))).toBe(0);
    expect(barIndexAt(B, '5m', at(9, 10))).toBe(2);
    expect(barIndexAt(B, '5m', at(9, 30) - 1)).toBe(5);
    expect(barIndexAt(B, '5m', at(9, 30))).toBeNull();
    expect(barIndexAt(B, '5m', at(9, 0) - 1)).toBeNull();
  });

  it('性質: 印の足 i は bars[i].time ≤ t かつ（最後でなければ）t < bars[i+1].time。範囲の中なら null にならない', () => {
    forAll(
      386,
      300,
      (r) => {
        let t = r.int(0, 1000);
        const bars = Array.from({ length: r.int(1, 40) }, () => {
          t += r.int(1, 600_000);
          return { ...b(0), time: t };
        });
        const tf = r.pick(TIMEFRAMES) as Timeframe;
        const q = r.int(Math.max(0, bars[0]?.time ?? 0) - 1000, t + BAR_MS[tf] + 1000);
        return { bars, tf, q };
      },
      ({ bars, tf, q }) => {
        const i = barIndexAt(bars, tf, q);
        const first = bars[0] as Bar;
        const last = bars[bars.length - 1] as Bar;
        const inRange = first.time <= q && q < last.time + BAR_MS[tf];
        expect(i === null).toBe(!inRange);
        if (i === null) return;
        expect((bars[i] as Bar).time).toBeLessThanOrEqual(q);
        if (i < bars.length - 1) expect(q).toBeLessThan((bars[i + 1] as Bar).time);
      },
    );
  });

  it('M1: L・イン 100.6（09:12）→ b3 の 100.6・決済 100.3（09:22）→ b5 の 100.3', () => {
    const m = barsChartModel(B, '5m', facts());
    expect(m.entries).toEqual([{ index: 2, price: 100.6 }]);
    expect(m.exit).toEqual({ index: 4, price: 100.3 });
    expect(m.entryIndex).toBe(2);
  });

  it('M2: 価格の無い取引は b3・b5 に時刻の印だけ', () => {
    const m = barsChartModel(
      B,
      '5m',
      facts({
        entries: [{ time: at(9, 12) }],
        exit: { time: at(9, 22) },
        option: true,
        side: null,
      }),
    );
    expect(m.entries).toEqual([{ index: 2 }]);
    expect(m.exit).toEqual({ index: 4 });
  });

  it('M3: 決済 09:40 は最後の足の終わり（09:30）以後なので決済の印なし', () => {
    const m = barsChartModel(B, '5m', facts({ exit: { time: at(9, 40), price: 100.3 } }));
    expect(m.entries).toEqual([{ index: 2, price: 100.6 }]);
    expect(m.exit).toBeNull();
  });

  it('M4: LC の線は事実の lc（99.8 → なし）。D6: エントリーごとに印', () => {
    expect(barsChartModel(B, '5m', facts({ lc: 99.8 })).lc).toBe(99.8);
    expect(barsChartModel(B, '5m', facts({ lc: null })).lc).toBeNull();
    const two = barsChartModel(
      B,
      '5m',
      facts({
        entries: [
          { time: at(9, 12), price: 100.6 },
          { time: at(9, 22), price: 100.1 },
        ],
      }),
    );
    expect(two.entries).toEqual([
      { index: 2, price: 100.6 },
      { index: 4, price: 100.1 },
    ]);
  });
});

describe('今の下書きの事実（draftFacts）', () => {
  const saved = {
    record: {
      entries: [{ price: 100.6, quantity: 1, time: at(9, 12) + 34_000 }],
      exit: { time: at(9, 22) + 5_000 },
    },
  } as never;
  const draft = {
    ...EMPTY_DRAFT,
    side: 'L' as const,
    entryPrice: '100.6',
    exitPrice: '100.3',
    entryTime: toLocalInput(at(9, 12) + 34_000),
    exitTime: toLocalInput(at(9, 22) + 5_000),
  };
  it('欄が開いたときのままなら保存済みの時刻（秒を保つ）、直したら欄の時刻', () => {
    const f = draftFacts({ draft, initial: draft, read: {}, trade: saved });
    expect(f.entries).toEqual([{ time: at(9, 12) + 34_000, price: 100.6 }]);
    expect(f.exit).toEqual({ time: at(9, 22) + 5_000, price: 100.3 });
    const moved = { ...draft, entryTime: '2026-01-15T08:30', exitTime: '' };
    const g = draftFacts({ draft: moved, initial: draft, read: {}, trade: saved });
    expect(g.entries).toEqual([{ time: at(8, 30), price: 100.6 }]);
    expect(g.exit).toEqual({ price: 100.3 });
  });

  it('LC の線: 読める価格だけ（空・LC なし・最大損失まで・読めない値は null）', () => {
    const lcOf = (over: Partial<typeof draft>) =>
      draftFacts({ draft: { ...draft, ...over }, initial: draft, read: {}, trade: saved }).lc;
    expect(lcOf({ lc: '99.8' })).toBe(99.8);
    expect(lcOf({ lc: '' })).toBeNull();
    expect(lcOf({ lc: '', lcNone: true })).toBeNull();
    expect(lcOf({ lc: '99.8', lcMaxLoss: true })).toBeNull();
    expect(lcOf({ lc: 'abc' })).toBeNull();
  });

  it('保存済みのエントリー（#378）があればそれを使い、足を持つ取引の印', () => {
    const f = draftFacts({
      draft,
      initial: draft,
      read: {
        fixedEntries: [
          { price: 100.6, quantity: 1, time: at(9, 12) },
          { price: 100.1, quantity: 1, time: at(9, 22) },
        ],
        option: {} as never,
      },
      trade: saved,
    });
    expect(f.entries).toEqual([
      { time: at(9, 12), price: 100.6 },
      { time: at(9, 22), price: 100.1 },
    ]);
    expect(f.option).toBe(true);
  });
});

describe('R4 押して LC（pickLcValue・lcActionOf）', () => {
  it('足を持たない取引: L = 安値・S = 高値', () => {
    expect(pickLcValue(b(0), facts(), b(2))).toEqual({ value: 99.8, which: 'low' });
    expect(pickLcValue(b(3), facts({ side: 'S' }), b(2))).toEqual({ value: 101.2, which: 'high' });
    expect(pickLcValue(b(5), facts(), b(2))).toEqual({ value: 99.5, which: 'low' });
  });

  it('足を持つ取引: 押した足の終値が基準（イン（原資産）、無ければエントリーの足の終値）以下なら安値・上なら高値', () => {
    const opt = facts({ option: true, side: null, entries: [{ time: at(9, 12) }] });
    // P5: 基準 = b3 の終値 100.7
    expect(pickLcValue(b(0), opt, b(2)).value).toBe(99.8);
    expect(pickLcValue(b(3), opt, b(2)).value).toBe(101.2);
    // 終値が基準と同じなら安値
    expect(pickLcValue(b(2), opt, b(2)).value).toBe(100.3);
    // P6: イン（原資産）100.4 → b3 の終値 100.7 は上 = 高値
    const withPrice = facts({
      option: true,
      side: null,
      entries: [{ time: at(9, 12), price: 100.4 }],
    });
    expect(pickLcValue(b(2), withPrice, b(2)).value).toBe(100.9);
    // 基準が無ければ安値
    expect(pickLcValue(b(3), facts({ option: true, side: null, entries: [{}] }), null).value).toBe(
      100.6,
    );
  });

  it('性質: 値はいつも押した足の安値か高値（丸めない）・足を持たない L ⇒ 安値・S ⇒ 高値', () => {
    forAll(
      3861,
      500,
      (r) => {
        const lo = r.int(1, 1_000_000) / 10 ** r.int(0, 6);
        const hi = lo + r.int(0, 100_000) / 10 ** r.int(0, 6);
        const open = lo + (hi - lo) * r.next();
        const close = lo + (hi - lo) * r.next();
        const bar = { time: 0, open, high: hi, low: lo, close };
        const option = r.bool();
        const side = r.pick(['L', 'S', null] as const);
        const price = r.bool() ? lo + (hi - lo) * 2 * r.next() : undefined;
        return { bar, option, side, price };
      },
      ({ bar, option, side, price }) => {
        const f = facts({
          option,
          side,
          entries: [price === undefined ? { time: 0 } : { time: 0, price }],
        });
        const got = pickLcValue(bar, f, bar);
        expect([bar.low, bar.high]).toContain(got.value);
        expect(got.value).toBe(got.which === 'low' ? bar.low : bar.high);
        if (!option && side === 'L') expect(got.which).toBe('low');
        if (!option && side === 'S') expect(got.which).toBe('high');
        expect(Number.isNaN(got.value)).toBe(false);
      },
    );
  });

  it('LC の欄の文字は足の値のまま（末尾の 0 は数の値と同じ・指数の表記にしない）', () => {
    const data = { timeframe: '5m' as const, bars: B };
    expect(lcActionOf(data, 1, facts())?.action).toEqual({
      type: 'set',
      field: 'lc',
      value: '100',
    });
    const tiny = {
      timeframe: '5m' as const,
      bars: [{ ...b(0), low: 1e-7, open: 1e-6, close: 1e-6 }],
    };
    expect(lcActionOf(tiny, 0, facts({ entries: [{ time: at(9, 0) }] }))?.action).toEqual({
      type: 'set',
      field: 'lc',
      value: '0.0000001',
    });
    expect(lcActionOf(data, 9, facts())).toBeNull();
  });
});

describe('見え方（1 本 8px・初めの位置・目盛り）', () => {
  it('性質: 初めの位置は 0〜最大の間で、足が窓より多く端から離れていれば、最初のエントリーの足の前の本数 > 後ろの本数', () => {
    forAll(
      3862,
      400,
      (r) => {
        const n = r.int(1, 5000);
        return { n, i: r.int(0, n - 1), w: r.int(100, 1600) };
      },
      ({ n, i, w }) => {
        const s = initialScroll(i, n, w);
        expect(s).toBeGreaterThanOrEqual(0);
        expect(s).toBeLessThanOrEqual(Math.max(0, n * BAR_PITCH - w));
        const room = w / BAR_PITCH;
        if (n * BAR_PITCH > w && i >= room * 0.7 && n - 1 - i >= room * 0.3 + 1) {
          const { from, to } = visibleRange(s, w, n);
          expect(i).toBeGreaterThanOrEqual(from);
          expect(i).toBeLessThanOrEqual(to);
          expect(i - from).toBeGreaterThan(to - i);
        }
      },
    );
  });

  it('性質: 押した x の足はいつも 0 ≤ i < n', () => {
    forAll(
      3863,
      300,
      (r) => ({ x: r.int(-100, 50_000), n: r.int(1, 5000) }),
      ({ x, n }) => {
        const i = barAtX(x, n);
        expect(i).toBeGreaterThanOrEqual(0);
        expect(i).toBeLessThan(n);
      },
    );
    expect(barAtX(4, 6)).toBe(0);
    expect(barAtX(8, 6)).toBe(1);
    expect(barAtX(47, 6)).toBe(5);
  });

  it('見えている範囲・選んだ足が見える位置', () => {
    expect(visibleRange(0, 308, 6)).toEqual({ from: 0, to: 5 });
    expect(visibleRange(80, 160, 120)).toEqual({ from: 10, to: 29 });
    expect(scrollToShow(5, 100, 160)).toBe(40);
    expect(scrollToShow(40, 100, 160)).toBe(168);
    expect(scrollToShow(15, 100, 160)).toBe(100);
  });

  it('縦の目盛り: 見えている足の高値・安値 + 上下 8%、幅 0 なら広げる。刻みは 3〜5 本で範囲の中', () => {
    const s = priceScale(B, { from: 0, to: 5 });
    expect(s.min).toBeCloseTo(99.5 - 1.7 * 0.08, 10);
    expect(s.max).toBeCloseTo(101.2 + 1.7 * 0.08, 10);
    const flat = priceScale([{ ...b(0), high: 100, low: 100, open: 100, close: 100 }], {
      from: 0,
      to: 0,
    });
    expect(flat.max - flat.min).toBeGreaterThan(0);
    forAll(
      3864,
      300,
      (r) => {
        const min = (r.next() - 0.5) * 10 ** r.int(-3, 6);
        return { min, max: min + 10 ** r.int(-4, 5) * (0.1 + r.next()) };
      },
      ({ min, max }) => {
        const t = priceTicks(min, max);
        expect(t.length).toBeGreaterThanOrEqual(2);
        expect(t.length).toBeLessThanOrEqual(5);
        for (const v of t) {
          expect(v).toBeGreaterThanOrEqual(min - (max - min) * 1e-6);
          expect(v).toBeLessThanOrEqual(max + (max - min) * 1e-6);
        }
      },
    );
    expect(priceTicks(99.36, 101.34)).toEqual([99.5, 100, 100.5, 101]);
  });

  it('時刻の目盛りは位置が 10 の倍数の足（払っても揺れない）', () => {
    expect(timeTicks({ from: 3, to: 35 })).toEqual([10, 20, 30]);
    expect(timeTicks({ from: 0, to: 5 })).toEqual([0]);
  });

  it('描く時刻の目盛りは、文字が左端 0 〜 価格の帯の手前に収まるものだけ（幅 360 の右端で半分隠れない）', () => {
    // 足 0 の中心は 4px（文字の左端が 0 より左）→ 描かない。足 10 の中心 84px は描く
    expect(shownTimeTicks({ from: 0, to: 39 }, 0, 308)).toEqual([10, 20, 30]);
    // 足 30 の中心 244 − スクロール 0 + 半幅 18 = 262 ≤ 260 でない → 幅 260 では描かない
    expect(shownTimeTicks({ from: 0, to: 39 }, 0, 260)).toEqual([10, 20]);
    forAll(
      3865,
      300,
      (r) => {
        const scroll = r.int(0, 2000);
        const width = r.int(100, 900);
        return { scroll, width, from: Math.floor(scroll / 8), to: Math.ceil((scroll + width) / 8) };
      },
      ({ scroll, width, from, to }) => {
        for (const i of shownTimeTicks({ from, to }, scroll, width)) {
          const x = i * BAR_PITCH + BAR_PITCH / 2 - scroll;
          expect(x - TIME_LABEL_HALF).toBeGreaterThanOrEqual(0);
          expect(x + TIME_LABEL_HALF).toBeLessThanOrEqual(width);
        }
      },
    );
  });

  it('押せる高さは図の下の端まで（時刻の目盛りの帯は押さない）', () => {
    expect(PICK_BOTTOM).toBe(PLOT_TOP + PLOT_H);
  });
});

describe('値幅の外の LC と印（レビューの直し）', () => {
  const model = barsChartModel(B, '5m', facts());

  it('見えている印の価格は値幅に含める（見えていない印は含めない）・有限でない値は無視', () => {
    const marks = {
      entries: [{ index: 2, price: 103 }],
      exit: { index: 5, price: 98 },
    };
    expect(markPricesIn(marks, { from: 0, to: 5 })).toEqual([103, 98]);
    expect(markPricesIn(marks, { from: 0, to: 3 })).toEqual([103]);
    expect(markPricesIn({ entries: [{ index: 2 }], exit: null }, { from: 0, to: 5 })).toEqual([]);
    const s = priceScale(B, { from: 0, to: 5 }, [103, 98, Number.NaN]);
    expect(s.min).toBeLessThan(98);
    expect(s.max).toBeGreaterThan(103);
    expect(priceScale(B, { from: 0, to: 5 }, [Number.POSITIVE_INFINITY])).toEqual(
      priceScale(B, { from: 0, to: 5 }),
    );
    // 例の取引の印（エントリー 100.6・決済 100.3）は足の値幅の中 = 目盛りは変わらない
    expect(priceScale(B, { from: 0, to: 5 }, markPricesIn(model, { from: 0, to: 5 }))).toEqual(
      priceScale(B, { from: 0, to: 5 }),
    );
  });

  it('LC は値幅の中なら横線、上なら上の端・下なら下の端（線を引かない）、無ければ出さない', () => {
    const s = { min: 99, max: 101 };
    expect(lcPlacement(100, s)).toEqual({ kind: 'line', y: PLOT_TOP + PLOT_H / 2 });
    expect(lcPlacement(101, s)).toEqual({ kind: 'line', y: PLOT_TOP });
    expect(lcPlacement(101.01, s)).toMatchObject({ kind: 'edge', side: 'above' });
    expect(lcPlacement(10, s)).toMatchObject({ kind: 'edge', side: 'below' });
    expect(lcPlacement(null, s)).toBeNull();
    expect(lcPlacement(Number.NaN, s)).toBeNull();
    forAll(
      3866,
      300,
      (r) => ({ lc: (r.next() - 0.5) * 10 ** r.int(-2, 6) }),
      ({ lc }) => {
        const p = lcPlacement(lc, s);
        if (!p) throw new Error('出ない');
        // 端も線もいつも図の中
        expect(p.y).toBeGreaterThanOrEqual(PLOT_TOP);
        expect(p.y).toBeLessThanOrEqual(PLOT_TOP + PLOT_H);
        expect(p.kind === 'line').toBe(lc >= s.min && lc <= s.max);
      },
    );
  });
});

describe('R5 キーと読み上げ（stepSelection・barsAnnounce・barsStep）', () => {
  const data = parseBarsResponse(BARS_DOC);
  if (!data) throw new Error('読めない');
  const view = barsViewOf(BARS_SUMMARY, { phase: 'ready', id: 'x', data }, facts()) as Extract<
    BarsView,
    { kind: 'chart' }
  >;

  it('← / → で 1 本ずつ・端で止まる', () => {
    expect(stepSelection(2, 'ArrowLeft', 6)).toBe(1);
    expect(stepSelection(0, 'ArrowLeft', 6)).toBe(0);
    expect(stepSelection(5, 'ArrowRight', 6)).toBe(5);
    expect(stepSelection(3, 'Enter', 6)).toBe(3);
  });

  it('時刻の表示: 日中の足は同じ日なら HH:mm・違えば M/D HH:mm、日足以上は M/D（年が違えば年つき）', () => {
    expect(barTimeLabel(at(9, 0), '5m', at(9, 12))).toBe('09:00');
    expect(barTimeLabel(at(9, 0) + 86_400_000, '5m', at(9, 12))).toBe('1/16 09:00');
    expect(barTimeLabel(at(9, 0), '1d', at(9, 12))).toBe('1/15');
    expect(barTimeLabel(new Date(2025, 11, 31).getTime(), '1d', at(9, 12))).toBe('2025/12/31');
  });

  it('K1・K2: フォーカス → b3、← 2 回で b1（LC は変えない・読み上げ）、Enter で LC 99.8 と読み上げ', () => {
    let ui = barsStep(BARS_UI_START, { type: 'focus' }, view);
    expect(ui.ui.selected).toBe(2);
    expect(ui.action).toBeNull();
    ui = barsStep(ui.ui, { type: 'key', key: 'ArrowLeft' }, view);
    expect(ui.ui.selected).toBe(1);
    ui = barsStep(ui.ui, { type: 'key', key: 'ArrowLeft' }, view);
    expect(ui.ui.selected).toBe(0);
    expect(ui.action).toBeNull();
    expect(ui.ui.announce).toBe('09:00 · 高値 100.4 · 安値 99.8');
    ui = barsStep(ui.ui, { type: 'key', key: 'Enter' }, view);
    expect(ui.action).toEqual({ type: 'set', field: 'lc', value: '99.8' });
    expect(ui.ui.announce).toBe('09:00 の足の安値 99.8 を LC に入れました');
    expect(barsAnnounce.pick('09:15', 'high', 101.2)).toBe(
      '09:15 の足の高値 101.2 を LC に入れました',
    );
  });

  it('‹ › （nudge）は隣の足を選んで LC に入れ、端で止まる', () => {
    const r1 = barsStep(BARS_UI_START, { type: 'pick', index: 1 }, view);
    const r2 = barsStep(r1.ui, { type: 'nudge', dir: -1 }, view);
    expect(r2.ui.selected).toBe(0);
    expect(r2.action).toEqual({ type: 'set', field: 'lc', value: '99.8' });
    const r3 = barsStep(r2.ui, { type: 'nudge', dir: -1 }, view);
    expect(r3.ui.selected).toBe(0);
  });

  it('同じ文が続くときは末尾にノーブレークスペースを足し外す（読み上げが 2 回目も読む）', () => {
    expect(freshAnnounce('', 'a')).toBe('a');
    expect(freshAnnounce('a', 'a')).toBe('a\u00a0');
    expect(freshAnnounce('a\u00a0', 'a')).toBe('a');
    const p1 = barsStep(BARS_UI_START, { type: 'pick', index: 0 }, view);
    const p2 = barsStep(p1.ui, { type: 'pick', index: 0 }, view);
    const p3 = barsStep(p2.ui, { type: 'key', key: 'Enter' }, view);
    expect(p2.ui.announce).not.toBe(p1.ui.announce);
    expect(p3.ui.announce).toBe(p1.ui.announce);
    expect(p2.ui.announce.trim()).toBe(p1.ui.announce);
    expect(p2.action).toEqual(p1.action);
  });

  it('押すとその足を選んで LC に（フォーカスより前でも）', () => {
    const r = barsStep(BARS_UI_START, { type: 'pick', index: 5 }, view);
    expect(r.ui.selected).toBe(5);
    expect(r.action).toEqual({ type: 'set', field: 'lc', value: '99.5' });
  });
});

describe('デザインレビューの直し（純関数）', () => {
  it('押せることの 1 行は向きで安値 / 高値、足を持つ取引・向きなしは安値か高値', () => {
    expect(barsHint({ side: 'L', option: false })).toBe(
      '崩れたと見る足を押すと、その足の安値が LC に入ります',
    );
    expect(barsHint({ side: 'S', option: false })).toContain('その足の高値が');
    expect(barsHint({ side: 'L', option: true })).toContain('その足の安値か高値が');
    expect(barsHint({ side: null, option: false })).toContain('その足の安値か高値が');
  });

  it('三角の向き: L のイン ▲・決済 ▼、S は逆、向きなしは L と同じ', () => {
    expect(markGlyphDir('entry', 'L')).toBe('up');
    expect(markGlyphDir('exit', 'L')).toBe('down');
    expect(markGlyphDir('entry', 'S')).toBe('down');
    expect(markGlyphDir('exit', 'S')).toBe('up');
    expect(markGlyphDir('entry', null)).toBe('up');
  });

  it('読み出しは「時刻 O H L C」で値は足のまま', () => {
    expect(
      barsReadout({ time: 0, open: 99.92, high: 99.95, low: 99.78, close: 99.8 }, '05:45'),
    ).toBe('05:45 O 99.92 H 99.95 L 99.78 C 99.8');
  });

  it('札に近い価格の目盛り（±16px 未満）は描かない・時刻の札の足の近くの時刻の目盛りは描かない', () => {
    const y = (t: number) => t;
    expect(shownPriceTicks([10, 30, 50], y, [26])).toEqual([10, 50]);
    expect(shownPriceTicks([10, 30, 50], y, [])).toEqual([10, 30, 50]);
    expect(shownTimeTicks({ from: 0, to: 39 }, 0, 308, [21])).toEqual([10, 30]);
  });

  it('図の高さ → 足を描く高さ（200 → 164・280 → 244）', () => {
    expect(plotHOf(200)).toBe(PLOT_H);
    expect(plotHOf(280)).toBe(244);
  });
});
