import { describe, expect, it } from 'vitest';
import { ema, macd, rsi, sma, stochastic } from '../../core/technicals';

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
