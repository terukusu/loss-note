// 足のデータから描くチャートの純関数（#386・設計書 C112 の契約）。例の表（b1〜b6・D・M・P・K）と性質テスト。値はすべて架空
import { describe, expect, it } from 'vitest';
import { TIMEFRAMES, type Timeframe } from '../../core/trade';
import {
  AXIS_TAG_HALF,
  AXIS_W,
  axisBandX,
  BAR_MS,
  BAR_PITCH,
  BARS_FAILED,
  BARS_OUT_OF_RANGE,
  BARS_UI_START,
  type Bar,
  type BarsInput,
  type BarsView,
  barAtX,
  barIndexAt,
  barsAnnounce,
  barsAvailability,
  barsChartModel,
  barsLoadTarget,
  barsReadout,
  barsSourceBody,
  barsStep,
  barsViewOf,
  barTimeLabel,
  type CrossGeo,
  clampTagX,
  crossAt,
  crossSpot,
  type DraftFacts,
  dateMark,
  detailBarsTrade,
  draftFacts,
  editBarsTrade,
  firstEntryTime,
  freshAnnounce,
  initialScroll,
  initialScrollPick,
  initialScrollSpan,
  lcActionOf,
  lcPlacement,
  MARK_TRI_H,
  MARK_TRI_W,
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
  SPAN_MARGIN_BARS,
  scrollToShow,
  shownPriceTicks,
  shownTimeTicks,
  stackTagYs,
  stepSelection,
  storedFacts,
  TAG_GAP,
  TIME_LABEL_HALF,
  TOP_ROOM,
  timeLabelHalf,
  timeTicks,
  tradeAway,
  visibleRange,
  withTopRoom,
  yOf,
} from '../../ui/src/lib/bars-chart';
import { toLocalInput } from '../../ui/src/lib/datetime';
import { EMPTY_DRAFT } from '../../ui/src/lib/record-form';
import { forAll } from '../core/helpers/prng';
import {
  answeredPlain,
  at,
  B,
  BARS_DOC,
  BARS_SUMMARY,
  optionAnswered,
  optionPending,
  plainPending,
} from './helpers/bars-examples';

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
      frame: '5 分足',
    });
    expect(barsViewOf(BARS_SUMMARY, { phase: 'failed', id: 'x' }, f)).toEqual({
      kind: 'message',
      text: BARS_FAILED,
      frame: '5 分足',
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
      frame: '5 分足',
    });
    const v = barsViewOf(BARS_SUMMARY, { phase: 'ready', id: 'x', data }, f);
    expect(v?.kind).toBe('chart');
    expect(v?.frame).toBe('5 分足');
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

  it('値の出どころの「i」: 公開の相場データはどこの何の値か・手元の道具の足は出どころと記号（#462）・VIX は指数そのものではないと言う', () => {
    expect(barsSourceBody({ symbol: 'xyz:JP225', source: 'Hyperliquid' })).toBe(
      '暗号資産の取引所 Hyperliquid の、期限の無い先物の値で描いています。証券会社の値とは少し違うことがあります。記録した損益と判定には使いません。データの記号は xyz:JP225 です。',
    );
    expect(barsSourceBody({ symbol: 'USA30IDXUSD', source: 'Dukascopy' })).toBe(
      'スイスの銀行 Dukascopy が公開している値（売値）で描いています。証券会社の値とは少し違うことがあります。記録した損益と判定には使いません。データの記号は USA30IDXUSD です。',
    );
    expect(barsSourceBody({ symbol: 'VOLIDXUSD', source: 'Dukascopy' })).toContain(
      'VIX 指数そのものではなく、期近の VIX 先物に近い値です。',
    );
    expect(barsSourceBody({ symbol: 'EXAMPLE:IDX1!', source: 'TradingView' })).toBe(
      'TradingView のデータで描いています。記録した損益と判定には使いません。データの記号は EXAMPLE:IDX1! です。',
    );
    expect(barsSourceBody({ symbol: 'EXAMPLE:IDX1!' })).toBe(
      '取り込んだ足のデータで描いています。記録した損益と判定には使いません。データの記号は EXAMPLE:IDX1! です。',
    );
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

  it('十字線の価格（price）: 吸い付かずにそのまま LC へ・足も選ぶ（#492 の例 1）', () => {
    const r = barsStep(BARS_UI_START, { type: 'price', index: 1, price: 100.32 }, view);
    expect(r.ui).toEqual({ selected: 1, announce: '100.32 を LC に入れました' });
    expect(r.action).toEqual({ type: 'set', field: 'lc', value: '100.32' });
    expect(barsAnnounce.price(38700, '日経225')).toBe('38700（日経225 の値）を LC に入れました');
  });

  it('同じ文が続くときは末尾にノーブレークスペースを足し外す（読み上げが 2 回目も読む）', () => {
    expect(freshAnnounce('', 'a')).toBe('a');
    expect(freshAnnounce('a', 'a')).toBe('a\u00a0');
    expect(freshAnnounce('a\u00a0', 'a')).toBe('a');
    const enter: BarsInput = { type: 'key', key: 'Enter' };
    const p1 = barsStep({ selected: 0, announce: '' }, enter, view);
    const p2 = barsStep(p1.ui, enter, view);
    const p3 = barsStep(p2.ui, { type: 'key', key: 'Enter' }, view);
    expect(p2.ui.announce).not.toBe(p1.ui.announce);
    expect(p3.ui.announce).toBe(p1.ui.announce);
    expect(p2.ui.announce.trim()).toBe(p1.ui.announce);
    expect(p2.action).toEqual(p1.action);
  });

  it('十字線を消すと選んだ足も外れる（LC は変えない。C164）', () => {
    const r = barsStep({ selected: 2, announce: 'x' }, { type: 'clear' }, view);
    expect(r).toEqual({ ui: BARS_UI_START, action: null });
  });

  it('足だけの十字線はその足を選んで読むだけ（LC は変えない。#492 の例 3）', () => {
    const r = barsStep(BARS_UI_START, { type: 'pick', index: 0 }, view);
    expect(r.ui).toEqual({ selected: 0, announce: '09:00 · 高値 100.4 · 安値 99.8' });
    expect(r.action).toBeNull();
  });
});

describe('十字線の位置 → 足と価格（crossAt。#492・設計書 C152）', () => {
  // 100.00〜103.28 を高さ 164px = 1px 0.02（架空の値）
  const g: CrossGeo = {
    scale: { min: 100, max: 103.28 },
    plotH: 164,
    priceY: PLOT_TOP + 164,
    baseY: PLOT_TOP + 260,
    bandX: 300,
    scroll: 80,
    pitch: 8,
    n: 50,
  };
  const at = (price: number) => PLOT_TOP + (103.28 - price) / 0.02;

  it('例 1・7: 1px = 0.02 の図は小数 2 桁。スクロールを足した所の足', () => {
    expect(crossAt(g, 20, at(100.32))).toEqual({ index: 12, price: 100.32 });
  });

  it('例 6: 1px = 9.1 の図は 1 の位まで・1px = 0.5 は小数 1 桁・1px = 40 は 10 の位', () => {
    const of = (span: number, y: number) =>
      crossAt({ ...g, scale: { min: 38000, max: 38000 + span } }, 20, PLOT_TOP + y)?.price;
    expect(of(9.1 * 164, 3)).toBe(Math.round(38000 + 9.1 * 161));
    expect(of(0.5 * 164, 1)).toBe(38081.5);
    expect(of(40 * 164, 1)).toBe(44520);
  });

  it('例 4: 図の外（上・時刻の帯・右の帯・左）は null。上の余白・下の段・0 以下の価格は足だけ（C164）', () => {
    const only = { index: 12, price: null };
    expect(crossAt(g, 20, PLOT_TOP - 1)).toEqual(only);
    expect(crossAt(g, 20, g.priceY + 1)).toEqual(only);
    expect(crossAt(g, 20, -1)).toBeNull();
    expect(crossAt(g, 20, g.baseY + 1)).toBeNull();
    expect(crossAt(g, 301, 60)).toBeNull();
    expect(crossAt(g, -1, 60)).toBeNull();
    expect(crossAt({ ...g, n: 0 }, 20, 60)).toBeNull();
    expect(crossAt({ ...g, scale: { min: -5, max: 1 } }, 20, g.priceY)).toEqual(only);
  });

  it('残した十字線の位置（C164）: 図を動かすと縦線も動き、値幅の外では横線が無い', () => {
    const c = { index: 12, price: 100.32 };
    expect(crossSpot(g, c).x).toBe(20);
    expect(crossSpot(g, c).y).toBeCloseTo(at(100.32), 6);
    expect(crossSpot({ ...g, scroll: 40 }, c).x).toBe(60);
    expect(crossSpot(g, { index: 12, price: 99 }).y).toBeNull();
    expect(crossSpot(g, { index: 12, price: null }).y).toBeNull();
  });

  it('性質: 入る価格は指の高さの価格から 1px 以内・足は並びの中', () => {
    forAll(
      492,
      300,
      (r) => ({
        min: r.int(1, 50000) / 10 ** r.int(0, 4),
        span: r.int(1, 9999) / 10 ** r.int(0, 4),
        x: r.int(0, 300),
        y: r.int(0, 164),
      }),
      ({ min, span, x, y }) => {
        const c = crossAt({ ...g, scale: { min, max: min + span } }, x, PLOT_TOP + y);
        if (c?.price == null) return; // 桁を丸めて 0 になる端
        const raw = min + span * (1 - y / 164);
        expect(Math.abs(c.price - raw)).toBeLessThanOrEqual(span / 164 / 2 + 1e-9);
        expect(c.index).toBeGreaterThanOrEqual(0);
        expect(c.index).toBeLessThan(50);
      },
    );
  });
});

describe('デザインレビューの直し（純関数）', () => {
  it('三角の向き: L のイン ▲・決済 ▼、S は逆、向きなしは L と同じ', () => {
    expect(markGlyphDir('entry', 'L')).toBe('up');
    expect(markGlyphDir('exit', 'L')).toBe('down');
    expect(markGlyphDir('entry', 'S')).toBe('down');
    expect(markGlyphDir('exit', 'S')).toBe('up');
    expect(markGlyphDir('entry', null)).toBe('up');
  });

  it('読み出しは「時刻 O H L C」で値は足のまま。狭い図は高値と安値だけ・LC に入る側が太い', () => {
    const bar = { time: 0, open: 99.92, high: 99.95, low: 99.78, close: 99.8 };
    const read = (...a: [('low' | 'high')?, number?]) => {
      const parts = barsReadout(bar, '05:45', ...a);
      return [parts.map((x) => x.text).join(' '), parts.find((x) => x.lc)?.text];
    };
    expect(read()).toEqual(['05:45 O 99.92 H 99.95 L 99.78 C 99.8', 'L 99.78']);
    expect(read('high', 304)).toEqual(['05:45 高 99.95 安 99.78', '高 99.95']);
  });

  it('日付の目盛り: 左の端 → 札・ボタンの右の順に入る所へ 1 つ（#441 のデザインレビュー 8）', () => {
    const at = (avoid: { lo: number; hi: number }[], width = 250) =>
      dateMark(100, width, avoid, 200, 4, (i) => `12/${i}`);
    expect(at([])).toMatchObject({ index: 25, text: '12/25' });
    expect(at([{ lo: 90, hi: 160 }])).toMatchObject({ index: 40 });
    expect(
      at([
        { lo: 90, hi: 160 },
        { lo: 175, hi: 300 },
      ]),
    ).toMatchObject({ index: 75 });
    expect(at([{ lo: 90, hi: 340 }])).toBeNull();
    for (const avoid of [[], [{ lo: 90, hi: 160 }]]) {
      const m = at(avoid);
      if (!m) throw new Error('無い');
      expect(m.x - timeLabelHalf(m.text)).toBeGreaterThanOrEqual(100);
    }
  });

  it('取引が窓の外なら出た側。一部でも見えていれば戻るボタンは出さない（#441 のデザインレビュー 8）', () => {
    const m = { entryIndex: 50, exit: { index: 60 } };
    const away = (scroll: number, model: Parameters<typeof tradeAway>[0] = m) =>
      tradeAway(model, scroll, 100, 8);
    expect([away(0), away(300), away(420), away(490)]).toEqual(['right', 'right', null, 'left']);
    expect(away(0, { entryIndex: null, exit: null })).toBeNull();
    // 保有の途中だけが見えている（イン・決済とも窓の外）
    expect(away(420, { entryIndex: 10, exit: { index: 90 } })).toBeNull();
  });

  it('札に近い価格の目盛り（±16px 未満）は描かない・時刻の札の足の近くの時刻の目盛りは描かない', () => {
    const y = (t: number) => t;
    expect(shownPriceTicks([10, 30, 50], y, [26])).toEqual([10, 50]);
    expect(shownPriceTicks([10, 30, 50], y, [])).toEqual([10, 30, 50]);
    expect(shownTimeTicks({ from: 0, to: 39 }, 0, 308, [{ lo: 150, hi: 180 }])).toEqual([10, 30]);
  });

  it('図の高さ → 足を描く高さ（200 → 164・280 → 244）', () => {
    expect(plotHOf(200)).toBe(PLOT_H);
    expect(plotHOf(280)).toBe(244);
  });
});

describe('詳細の事実（storedFacts。#387・C113）', () => {
  it('V1: 答えのある L → エントリー・決済の時刻と価格・向き・LC 100', () => {
    expect(storedFacts(answeredPlain('v1'))).toEqual({
      entries: [{ time: at(9, 12), price: 100.6 }],
      exit: { time: at(9, 22), price: 100.3 },
      side: 'L',
      option: false,
      lc: 100,
    });
  });

  it('V5: 振り返り待ち → LC の線なし（印は同じ）', () => {
    const f = storedFacts(plainPending('v5'));
    expect(f.lc).toBeNull();
    expect(f.entries).toEqual([{ time: at(9, 12), price: 100.6 }]);
    expect(f.exit).toEqual({ time: at(9, 22), price: 100.3 });
  });

  it('C108 の振り返り待ち（足を持つ・原資産の価格なし）→ 価格なし・向き null・option', () => {
    expect(storedFacts(optionPending('p'))).toEqual({
      entries: [{ time: at(9, 12) }],
      exit: { time: at(9, 22) },
      side: null,
      option: true,
      lc: null,
    });
  });

  it('V6: 「LC なし」→ null / 足を持つ取引の「最大損失まで」→ null / 広げた（後 98.5）→ 99.0 だけ', () => {
    expect(storedFacts(answeredPlain('a', { lc: null })).lc).toBeNull();
    const opt = storedFacts(optionAnswered('b'));
    expect(opt.lc).toBeNull();
    expect(opt.option).toBe(true);
    expect(opt.entries).toEqual([{ time: at(9, 12), price: 100.4 }]);
    expect(
      storedFacts(answeredPlain('c', { lc: 99.0, lcMove: { kind: 'widened', after: 98.5 } })).lc,
    ).toBe(99);
  });

  it('エントリー 2 つ → 2 つとも写す（最初のエントリーは早いほう）', () => {
    const f = storedFacts(
      answeredPlain('m', {
        entries: [
          { price: 100.6, quantity: 1, time: at(9, 12) },
          { price: 100.8, quantity: 1, time: at(9, 3) },
        ],
      }),
    );
    expect(f.entries).toEqual([
      { time: at(9, 12), price: 100.6 },
      { time: at(9, 3), price: 100.8 },
    ]);
    expect(firstEntryTime(f)).toBe(at(9, 3));
  });

  it('性質: 最初のエントリー = 記録の時刻の最小・LC = 「最大損失まで」なら null でなければ record.lc ?? null・NaN を出さない', () => {
    forAll(
      387,
      300,
      (r) => {
        const n = r.int(1, 4);
        const entries = Array.from({ length: n }, () => ({
          price: Math.round(r.next() * 20_000) / 100,
          quantity: r.int(1, 5),
          ...(r.bool(0.8) ? { time: at(9, 0) + r.int(0, 600) * 60_000 } : {}),
        }));
        const lc = r.bool(0.3) ? null : Math.round(r.next() * 20_000) / 100;
        const base = answeredPlain('x', { side: r.pick(['L', 'S'] as const), lc, entries });
        const maxLoss = r.bool(0.2);
        const { lc: _lc, ...rest } = base.record;
        const t = maxLoss
          ? { ...base, record: { ...rest, riskPlan: 'maxLoss' as const } as typeof base.record }
          : base;
        return { t, entries, lc, maxLoss };
      },
      ({ t, entries, lc, maxLoss }) => {
        const f = storedFacts(t);
        const times = entries.flatMap((e) => (e.time === undefined ? [] : [e.time]));
        expect(firstEntryTime(f)).toBe(times.length ? Math.min(...times) : undefined);
        expect(f.lc).toBe(maxLoss ? null : lc);
        for (const v of [
          f.lc,
          f.exit.price,
          f.exit.time,
          ...f.entries.flatMap((e) => [e.price, e.time]),
        ])
          if (v !== null && v !== undefined) expect(Number.isFinite(v)).toBe(true);
        expect(f.entries).toHaveLength(entries.length);
      },
    );
  });
});

describe('読むか（barsLoadTarget。#387）', () => {
  it('要約あり → 取引の ID / なし・形の誤り・取引なし → null', () => {
    expect(barsLoadTarget(answeredPlain('v1'))).toBe('v1');
    expect(barsLoadTarget(answeredPlain('v2', { summary: null }))).toBeNull();
    expect(
      barsLoadTarget({ ...answeredPlain('v3'), bars: { timeframe: '7m' } as never }),
    ).toBeNull();
    expect(barsLoadTarget(null)).toBeNull();
  });
});

describe('見るだけ（barsStep の pick: false。#387・C113）', () => {
  const data = parseBarsResponse(BARS_DOC);
  if (!data) throw new Error('読めない');
  const view = barsViewOf(
    BARS_SUMMARY,
    { phase: 'ready', id: 'x', data },
    facts({ lc: 100 }),
  ) as Extract<BarsView, { kind: 'chart' }>;
  const VIEW = { pick: false } as const;

  it('V7: 押す（b1）→ b1 を選んで読み上げ・LC は変えない。フォーカス → ← 2 回で b3 → b1。Enter・十字線の価格は何もしない', () => {
    const tap = barsStep(BARS_UI_START, { type: 'pick', index: 0 }, view, VIEW);
    expect(tap.action).toBeNull();
    expect(tap.ui).toEqual({ selected: 0, announce: '09:00 · 高値 100.4 · 安値 99.8' });
    let r = barsStep(BARS_UI_START, { type: 'focus' }, view, VIEW);
    expect(r.ui.selected).toBe(2);
    r = barsStep(r.ui, { type: 'key', key: 'ArrowLeft' }, view, VIEW);
    r = barsStep(r.ui, { type: 'key', key: 'ArrowLeft' }, view, VIEW);
    expect(r.ui).toEqual({ selected: 0, announce: '09:00 · 高値 100.4 · 安値 99.8' });
    expect(r.action).toBeNull();
    const enter = barsStep(r.ui, { type: 'key', key: 'Enter' }, view, VIEW);
    expect(enter).toEqual({ ui: r.ui, action: null });
    const price = barsStep(r.ui, { type: 'price', index: 1, price: 99.72 }, view, VIEW);
    expect(price).toEqual({ ui: r.ui, action: null });
  });

  it('性質: どの入力の列でも action は null・Enter / price の前後で ui が同じ・← → の移りは pick: true と同じ足', () => {
    forAll(
      3871,
      300,
      (r) =>
        Array.from(
          { length: r.int(1, 12) },
          (): BarsInput =>
            r.pick([
              { type: 'focus' },
              { type: 'key', key: 'ArrowLeft' },
              { type: 'key', key: 'ArrowRight' },
              { type: 'key', key: 'Enter' },
              { type: 'price', index: 1, price: 99.72 },
              { type: 'pick', index: r.int(0, B.length - 1) },
            ] as const),
        ),
      (inputs) => {
        let ui = BARS_UI_START;
        for (const input of inputs) {
          const r = barsStep(ui, input, view, VIEW);
          expect(r.action).toBeNull();
          if (input.type === 'price' || (input.type === 'key' && input.key === 'Enter'))
            expect(r.ui).toBe(ui);
          if (input.type === 'key' && input.key !== 'Enter')
            expect(r.ui.selected).toBe(barsStep(ui, input, view).ui.selected);
          if (input.type === 'pick') expect(r.ui.selected).toBe(input.index);
          ui = r.ui;
        }
      },
    );
  });

  it('既定（pick: true）は今のまま（Enter で LC）', () => {
    const r = barsStep({ selected: 0, announce: '' }, { type: 'key', key: 'Enter' }, view);
    expect(r.action).toEqual({ type: 'set', field: 'lc', value: '99.8' });
  });
});

describe('画面ごとの足に渡す取引（detailBarsTrade・editBarsTrade。レビューの直し）', () => {
  it('詳細は ready の取引だけ、編集は blocked なら null', () => {
    const t = { id: 'x' };
    expect(detailBarsTrade({ phase: 'ready', trade: t })).toBe(t);
    for (const phase of ['loading', 'notFound', 'loadFailed'])
      expect(detailBarsTrade({ phase }), phase).toBeNull();
    expect(editBarsTrade({ phase: 'blocked', trade: t })).toBeNull();
    for (const phase of ['editing', 'saving', 'saved', 'loading'])
      expect(editBarsTrade({ phase, trade: t }), phase).toBe(t);
    expect(editBarsTrade({ phase: 'loading', trade: null })).toBeNull();
  });
});

describe('価格の帯の札を重ならないように（stackTagYs。#387 のデザインレビュー）', () => {
  it('札の間は札の高さ + 2（AXIS_TAG_HALF から）', () => {
    expect(TAG_GAP).toBe(AXIS_TAG_HALF * 2 + 2);
  });

  it('近いイン と LC: LC は線の位置のまま、イン を離す方向へ（イン が上なら上へ）', () => {
    const m = stackTagYs(
      [
        { key: 'lc', y: 100, fixed: true },
        { key: 'entry', y: 95 },
      ],
      8,
      192,
    );
    expect(m.get('lc')).toBe(100);
    expect(m.get('entry')).toBe(100 - TAG_GAP);
    const below = stackTagYs(
      [
        { key: 'lc', y: 100, fixed: true },
        { key: 'entry', y: 104 },
      ],
      8,
      192,
    );
    expect(below.get('entry')).toBe(100 + TAG_GAP);
  });

  it('離れていれば動かさない', () => {
    const m = stackTagYs(
      [
        { key: 'lc', y: 150, fixed: true },
        { key: 'entry', y: 60 },
        { key: 'exit', y: 100 },
      ],
      8,
      192,
    );
    expect([m.get('lc'), m.get('entry'), m.get('exit')]).toEqual([150, 60, 100]);
  });

  it('LC が下の端の札で イン も下の端 → イン は LC の上へ回す', () => {
    const m = stackTagYs(
      [
        { key: 'lc', y: 186, fixed: true },
        { key: 'entry', y: 190 },
      ],
      8,
      192,
    );
    expect(m.get('lc')).toBe(186);
    expect(m.get('entry')).toBe(186 - TAG_GAP);
  });

  it('性質: 0〜3 枚（LC は 0〜1 枚）・差 0〜16px の札どうしも重ならず、LC は動かず、範囲の中', () => {
    forAll(
      38701,
      300,
      (r) => {
        const base = 30 + r.next() * 140;
        const withLc = r.int(0, 1) === 1;
        const k = r.int(1, 2);
        const tags: { key: string; y: number; fixed?: boolean }[] = [
          ...(withLc ? [{ key: 'lc', y: base, fixed: true }] : []),
          ...Array.from({ length: k }, (_, i) => ({
            key: `t${i}`,
            y: base + (r.next() * 32 - 16),
          })),
        ];
        return tags;
      },
      (tags) => {
        const m = stackTagYs(tags, 8, 192);
        const ys = [...m.values()].sort((a, b) => a - b);
        for (let i = 1; i < ys.length; i++)
          expect((ys[i] as number) - (ys[i - 1] as number)).toBeGreaterThanOrEqual(TAG_GAP - 1e-9);
        for (const y of ys) {
          expect(y).toBeGreaterThanOrEqual(8);
          expect(y).toBeLessThanOrEqual(192);
        }
        const lc = tags.find((t) => t.fixed);
        if (lc) expect(m.get('lc')).toBe(lc.y);
      },
    );
  });
});

describe('見るだけの初めの位置（initialScrollSpan。#387 のデザインレビュー）', () => {
  const visible = (s: number, w: number, i: number) => {
    const x = i * BAR_PITCH + BAR_PITCH / 2 - s;
    return x >= 0 && x <= w;
  };

  it('イン〜決済が窓に収まれば、区間の中心を窓の中心へ（両方が見える）', () => {
    const s = initialScrollSpan(60, 70, 120, 308);
    expect(visible(s, 308, 60)).toBe(true);
    expect(visible(s, 308, 70)).toBe(true);
    const mid = ((60 - SPAN_MARGIN_BARS + 70 + SPAN_MARGIN_BARS + 1) / 2) * BAR_PITCH;
    expect(Math.abs(s + 308 / 2 - mid)).toBeLessThanOrEqual(1);
  });

  it('収まらなければ、決済の足（と右の余白 3 本）を窓の右端へ', () => {
    const s = initialScrollSpan(10, 100, 120, 308);
    expect(visible(s, 308, 100)).toBe(true);
    expect(s).toBe((100 + SPAN_MARGIN_BARS + 1) * BAR_PITCH - 308);
  });

  it('決済が無い → エントリーを左から 70%（initialScroll と同じ）', () => {
    expect(initialScrollSpan(60, null, 120, 308)).toBe(initialScroll(60, 120, 308));
  });

  it('性質: 位置は 0〜右端の間で、決済の足はいつも窓の中', () => {
    forAll(
      38702,
      300,
      (r) => {
        const n = r.int(5, 600);
        const entry = r.int(0, n - 1);
        const exit = r.int(entry, n - 1);
        return { n, entry, exit, w: r.int(120, 1300) };
      },
      ({ n, entry, exit, w }) => {
        const s = initialScrollSpan(entry, exit, n, w);
        expect(s).toBeGreaterThanOrEqual(0);
        expect(s).toBeLessThanOrEqual(Math.max(0, n * BAR_PITCH - w));
        if (n * BAR_PITCH > w) expect(visible(s, w, exit)).toBe(true);
      },
    );
  });
});

describe('#415 押して LC の画面の初めの位置（initialScrollPick）', () => {
  // 足 120 本・1 本 8px・足の見える幅 268px（縦 360 の窓）。base = initialScroll = エントリーの足の中心を左から 70%
  //   = round(80 × 8 + 4 − 268 × 0.7) = round(456.4) = 456
  const visible = (s: number, w: number, i: number) => {
    const x = i * BAR_PITCH + BAR_PITCH / 2 - s;
    return x >= 0 && x <= w;
  };

  it('例の表 #1〜#5', () => {
    // #1 決済 92: 区間 77〜96（19 本 = 152px ≤ 268）。右端 = 96 × 8 − 268 = 500 ＞ 456 → 500
    expect(initialScrollPick(80, 92, 120, 268)).toBe(500);
    // #2 決済 85: 89 × 8 − 268 = 444 ＜ 456 → 456（70% のままで決済 + 3 本が見える）
    expect(initialScrollPick(80, 85, 120, 268)).toBe(456);
    // #3 足 200 本・決済 119: 区間 77〜123（46 本 = 368px ＞ 268）→ 456
    expect(initialScrollPick(80, 119, 200, 268)).toBe(456);
    // #4 決済なし → 456
    expect(initialScrollPick(80, null, 120, 268)).toBe(456);
    // #5 エントリー 110・決済 117: max(696, 121 × 8 − 268 = 700) を右端 960 − 268 = 692 で切る → 692
    expect(initialScrollPick(110, 117, 120, 268)).toBe(692);
  });

  it('決済がエントリーより前なら initialScroll と同じ', () => {
    expect(initialScrollPick(80, 70, 120, 268)).toBe(initialScroll(80, 120, 268));
  });

  it('印の三角は幅 12・高さ 10', () => {
    expect(MARK_TRI_W).toBe(12);
    expect(MARK_TRI_H).toBe(10);
  });

  it('性質: 0〜右端の間・収まらない / 決済なしは initialScroll・収まればイン・決済の両方と前の 3 本が見える', () => {
    forAll(
      41501,
      300,
      (r) => {
        const n = r.int(5, 600);
        const entry = r.int(0, n - 1);
        const kind = r.int(0, 3);
        const exit =
          kind === 0 ? null : kind === 1 && entry > 0 ? r.int(0, entry - 1) : r.int(entry, n - 1);
        return { n, entry, exit, w: r.int(120, 1300) };
      },
      ({ n, entry, exit, w }) => {
        const s = initialScrollPick(entry, exit, n, w);
        const base = initialScroll(entry, n, w);
        const max = Math.max(0, n * BAR_PITCH - w);
        expect(Number.isInteger(s)).toBe(true);
        expect(s).toBeGreaterThanOrEqual(0);
        expect(s).toBeLessThanOrEqual(max);
        const fits =
          exit !== null &&
          exit >= entry &&
          (exit + SPAN_MARGIN_BARS + 1 - (entry - SPAN_MARGIN_BARS)) * BAR_PITCH <= w;
        if (!fits) {
          expect(s).toBe(base);
          return;
        }
        if (n * BAR_PITCH <= w) return;
        expect(visible(s, w, entry)).toBe(true);
        expect(visible(s, w, exit as number)).toBe(true);
        // 端で切られない限り、エントリーの前に 3 本以上見え、70% より右へだけずらす
        if (s < max) {
          expect(s).toBeGreaterThanOrEqual(base);
          if (entry >= SPAN_MARGIN_BARS) {
            expect(s).toBeLessThanOrEqual((entry - SPAN_MARGIN_BARS) * BAR_PITCH);
          }
        }
      },
    );
  });
});

describe('#415 デザインレビューの直し（withTopRoom・axisBandX）', () => {
  it('withTopRoom: 元の値幅の上の端が図の上から PLOT_TOP + TOP_ROOM に来る・下の端はそのまま', () => {
    const s0 = { min: 99, max: 101 };
    const plotH = 164;
    const s1 = withTopRoom(s0, plotH);
    expect(s1.min).toBe(99);
    expect(yOf(s1, 101, plotH)).toBeCloseTo(PLOT_TOP + TOP_ROOM, 9);
    expect(yOf(s1, 99, plotH)).toBeCloseTo(PLOT_TOP + plotH, 9);
    expect(withTopRoom(s0, TOP_ROOM)).toEqual(s0);
    expect(withTopRoom({ min: 1, max: 1 }, plotH)).toEqual({ min: 1, max: 1 });
  });

  it('axisBandX: 目盛りの帯（AXIS_W）より広い札があれば、その札の左の 2px 手前まで帯を広げる', () => {
    expect(axisBandX(360, [])).toBe(360 - AXIS_W);
    expect(axisBandX(360, ['LC 100'])).toBe(360 - 4 - 52); // 6 × 7 + 10 = 52 + 左右の余白 2px ずつ
    expect(axisBandX(360, ['LC 100', 'イン 100.6'])).toBe(360 - 4 - 66);
    expect(axisBandX(40, ['決済 100.66'])).toBe(0);
  });
});

describe('時刻の帯の札を窓の中へ（clampTagX）', () => {
  it('右端・左端の札は窓の中へ寄せ、見えていない印はそのまま', () => {
    expect(clampTagX(305, 15, 0, 308)).toBe(293);
    expect(clampTagX(4, 15, 0, 308)).toBe(15);
    expect(clampTagX(150, 15, 0, 308)).toBe(150);
    expect(clampTagX(500, 15, 0, 308)).toBe(500);
    expect(clampTagX(805, 15, 500, 308)).toBe(793);
  });
});
