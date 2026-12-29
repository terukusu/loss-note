import { describe, expect, it } from 'vitest';
import { ema, ichimoku, macd, midpoints, rsi, sma, stochastic } from '../../core/technicals';

// 指標の計算（#446）。参照値は定義どおりの別の実装（Python 3）で求めた値で、option-simulator のテストから写した。足はすべて架空:
// 終値 = round((30000 + 200 sin(i/3) + 15 i) / 5)・5、高値 = 終値 + 10 + (37 i mod 40)、安値 = 終値 − 10 − (53 i mod 35)
const closes = (n: number) =>
  Array.from({ length: n }, (_, i) => Math.round((30000 + 200 * Math.sin(i / 3) + 15 * i) / 5) * 5);
const C = closes(45);
const BARS = C.map((close, i) => ({
  high: close + 10 + ((i * 37) % 40),
  low: close - 10 - ((i * 53) % 35),
  close,
}));

function randomWalk(n: number, seed: number) {
  let s = seed >>> 0;
  const r = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  let close = 30000;
  return Array.from({ length: n }, () => {
    close = Math.max(1000, close + (r() - 0.5) * 400);
    return { high: close + r() * 100, low: close - r() * 100, close };
  });
}

describe('手計算の例（E1〜E4）', () => {
  it('E1: EMA は最初の期間分の平均で始める', () => {
    expect(ema([2, 4, 6, 12], 3)).toEqual([null, null, 4, 8]);
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
    expect(sma([1, null, 3, 4, 5], 2)).toEqual([null, null, null, 3.5, 4.5]);
  });
  it('E2: RSI', () => {
    expect(rsi([1, 2, 3, 2], 2)).toEqual([null, null, 100, 50]);
  });
  it('E3: %K', () => {
    const bars = [
      { high: 10, low: 8, close: 9 },
      { high: 12, low: 9, close: 11 },
      { high: 14, low: 10, close: 13 },
    ];
    expect(stochastic(bars, 3, 1, 1).k[2]).toBeCloseTo(83.3333, 4);
  });
  it('E4: 動かない値', () => {
    const flat = new Array(60).fill(100);
    expect(rsi(flat, 14).at(-1)).toBe(50);
    const m = macd(flat, 12, 26, 9);
    expect([m.macd.at(-1), m.signal.at(-1), m.hist.at(-1)]).toEqual([0, 0, 0]);
    const s = stochastic(
      flat.map((v) => ({ high: v, low: v, close: v })),
      14,
      3,
      3,
    );
    expect([s.k.at(-1), s.d.at(-1)]).toEqual([50, 50]);
  });
});

describe('別の実装の参照値', () => {
  const near = (v: number | null | undefined, want: number) => expect(v).toBeCloseTo(want, 6);
  const first = (s: readonly (number | null)[]) => s.findIndex((v) => v !== null);
  it('EMA 5・25・75', () => {
    const c = closes(100);
    const [a, b, d] = [ema(c, 5), ema(c, 25), ema(c, 75)];
    expect([first(a), first(b), first(d)]).toEqual([4, 24, 74]);
    near(a[10], 30171.363511659816);
    near(b[60], 30719.96437767082);
    near(d[74], 30555.466666666667);
    near(a[99], 31590.073313749148);
    near(b[99], 31324.17155232884);
    near(d[99], 30942.507473246667);
  });
  it('RSI 14', () => {
    const r = rsi(C, 14);
    expect(first(r)).toBe(14);
    near(r[14], 50.92592593);
    near(r[20], 74.42214395);
    near(r[44], 79.88009482);
  });
  it('MACD 12・26・9', () => {
    const m = macd(C, 12, 26, 9);
    expect([first(m.macd), first(m.signal), first(m.hist)]).toEqual([25, 33, 33]);
    near(m.macd[44], 151.4266199);
    near(m.signal[40], 89.88043828);
    near(m.hist[33], -51.27961055);
    near(m.hist[44], 31.03313605);
  });
  it('ストキャスティクス 14・3・3', () => {
    const s = stochastic(BARS, 14, 3, 3);
    expect([first(s.k), first(s.d)]).toEqual([15, 17]);
    near(s.k[15], 12.6746507);
    near(s.k[44], 93.04262529);
    near(s.d[17], 21.32401863);
    near(s.d[44], 93.39838726);
  });
});

describe('一目均衡表（#477・設計書 C145）', () => {
  const four = [
    { high: 10, low: 8, close: 9 },
    { high: 12, low: 9, close: 11 },
    { high: 14, low: 10, close: 13 },
    { high: 13, low: 7, close: 8 },
  ];
  it('E1〜E5: 手計算（転換 2・基準 3・先行 2 は 4・ずらし 2 = 1 本）', () => {
    const v = ichimoku(four, 2, 3, 4, 2);
    // (12 + 8) / 2・(14 + 9) / 2・(14 + 7) / 2
    expect(v.tenkan).toEqual([null, 10, 11.5, 10.5]);
    // (14 + 8) / 2・(14 + 7) / 2
    expect(v.kijun).toEqual([null, null, 11, 10.5]);
    // 3 本目の (11.5 + 11) / 2 を 1 本先へ
    expect(v.spanA).toEqual([null, null, null, 11.25]);
    // 4 本目の 10.5 は 5 本目の位置 = 図の外
    expect(v.spanB).toEqual([null, null, null, null]);
    expect(v.lagging).toEqual([11, 13, 8, null]);
  });
  it('初めの期間: 先行スパン 1 は 51 本目・2 は 77 本目から、遅行スパンは後ろの 25 本に無い', () => {
    const v = ichimoku(randomWalk(120, 7), 9, 26, 52, 26);
    const first = (s: readonly (number | null)[]) => s.findIndex((x) => x !== null) + 1;
    expect([v.tenkan, v.kijun, v.spanA, v.spanB, v.lagging].map(first)).toEqual([9, 26, 51, 77, 1]);
    expect(v.lagging.filter((x) => x === null)).toHaveLength(25);
    expect(v.lagging.lastIndexOf(null)).toBe(119);
  });
  it('性質: 並べ替えて求めた値と同じ・上下を反転すると符号が反転・先の足を足しても（遅行スパンのほかは）変わらない', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const bars = randomWalk(170, seed);
      const [t, k, b, shift] = [2 + (seed % 9), 5 + seed, 20 + 3 * seed, 2 + ((seed * 7) % 60)];
      const v = ichimoku(bars, t, k, b, shift);
      const mid = (i: number, n: number) => {
        if (i < n - 1) return null;
        const w = bars.slice(i - n + 1, i + 1);
        const hi = w.map((x) => x.high).sort((x, y) => y - x)[0] as number;
        const lo = w.map((x) => x.low).sort((x, y) => x - y)[0] as number;
        return (hi + lo) / 2;
      };
      const flip = ichimoku(
        bars.map((x) => ({ high: -x.low, low: -x.high, close: -x.close })),
        t,
        k,
        b,
        shift,
      );
      const short = ichimoku(bars.slice(0, 110), t, k, b, shift);
      bars.forEach((_, i) => {
        const src = i - (shift - 1);
        expect(v.tenkan[i]).toBe(mid(i, t));
        expect(v.kijun[i]).toBe(mid(i, k));
        const [mt, mk] = [mid(src, t), mid(src, k)];
        expect(v.spanA[i]).toBe(src < 0 || mt === null || mk === null ? null : (mt + mk) / 2);
        expect(v.spanB[i]).toBe(src < 0 ? null : mid(src, b));
        expect(v.lagging[i]).toBe(bars[i + shift - 1]?.close ?? null);
        for (const key of ['tenkan', 'kijun', 'spanA', 'spanB', 'lagging'] as const) {
          const x = v[key][i] as number | null;
          const y = flip[key][i] as number | null;
          if (x === null) expect(y).toBeNull();
          else expect(y).toBeCloseTo(-x, 9);
          if (i < 110 && key !== 'lagging') expect(short[key][i]).toBe(x);
        }
      });
    }
  });
  it('足が足りない・空・1 本でも、数でない値を返さない', () => {
    for (const n of [0, 1, 8, 25, 60]) {
      const v = ichimoku(randomWalk(n, 3), 9, 26, 52, 26);
      for (const s of Object.values(v)) {
        expect(s).toHaveLength(n);
        for (const x of s) expect(x === null || Number.isFinite(x)).toBe(true);
      }
      expect(v.spanB.every((x) => x === null)).toBe(true);
    }
    expect(midpoints(four, 5)).toEqual([null, null, null, null]);
  });
});

describe('性質', () => {
  const all = (bars: ReturnType<typeof randomWalk>, n: number) => {
    const c = bars.map((b) => b.close);
    const m = macd(c, 12, 26, 9);
    const s = stochastic(bars, n, 3, 3);
    return { ema: ema(c, n), rsi: rsi(c, n), ...m, k: s.k, d: s.d };
  };
  it('先の足を足しても前の値は変わらない・数でない値を返さない・0〜100', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const bars = randomWalk(160, seed);
      for (const n of [2, 14, 100]) {
        const long = all(bars, n);
        const short = all(bars.slice(0, 90), n);
        for (const key of Object.keys(long) as (keyof typeof long)[]) {
          expect(long[key]).toHaveLength(160);
          expect(long[key].slice(0, 90)).toEqual(short[key]);
          for (const v of long[key]) expect(v === null || Number.isFinite(v)).toBe(true);
        }
        for (const v of [...long.rsi, ...long.k, ...long.d]) {
          if (v === null) continue;
          expect(v).toBeGreaterThanOrEqual(-1e-9);
          expect(v).toBeLessThanOrEqual(100 + 1e-9);
        }
      }
    }
  });
  it('足が足りなければすべて null', () => {
    for (const n of [0, 1, 5]) {
      const v = all(randomWalk(n, 1), 14);
      for (const s of Object.values(v)) expect(s).toEqual(new Array(n).fill(null));
    }
  });
});
