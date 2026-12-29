/**
 * テクニカル指標の計算（#446・設計書 C136・ADR-0039）。副作用の無い純関数で、option-simulator（同じ作者・MIT）の model/technicals.ts から
 * 移した。値の並びは入力と同じ長さで、足が足りない位置は null（NaN を返さない）。どの値もその位置までの足だけで決まる（先読みしない。
 * 一目均衡表の遅行スパンだけは、先の足の終値を前に置く線なので別）。
 *
 * - EMA(n): α = 2 / (n + 1)。最初の n 個の単純平均で始める（TA-Lib と同じ）。最初の値は n 本目
 * - RSI(n): Wilder の平滑。最初の n 個の変化の上げ・下げの単純平均で始め、以後 avg = (avg・(n − 1) + x) / n。
 *   RSI = 100 − 100 / (1 + 上げの平均 / 下げの平均)。下げの平均が 0 なら 100（上げも 0 なら 50）。最初の値は n + 1 本目
 * - MACD(短期, 長期, シグナル): MACD = EMA(短期) − EMA(長期)、シグナル = MACD の EMA、棒 = MACD − シグナル
 * - スロー・ストキャスティクス(k, 平滑, d): 生の %K = 100・(終値 − k 本の最安値) / (k 本の最高値 − 最安値)（幅 0 なら 50）、
 *   %K = 生の %K の単純平均、%D = %K の単純平均
 * - 一目均衡表(転換, 基準, 先行 2, ずらし)（#477・設計書 C145）: 転換線・基準線 = その本数の（最高値 + 最安値）/ 2、先行スパン 1 =（転換線 +
 *   基準線）/ 2、先行スパン 2 = 先行 2 の本数の中値。先行スパンは先へ・遅行スパン（終値）は前へ、ずらし − 1 本（当日を含めて数える）
 *
 * 判定・R・集計には使わない（チャートに描くだけ）。
 */

export type Series = (number | null)[];

const nulls = (n: number): Series => new Array<number | null>(n).fill(null);

/** 単純移動平均（null を含む窓は null）。窓ごとに足し直す（足し引きの誤差で 0〜100 の外に出ない） */
export function sma(values: readonly (number | null)[], period: number): Series {
  const out = nulls(values.length);
  if (!(period >= 1)) return out;
  for (let i = period - 1; i < values.length; i++) {
    let sum = 0;
    let full = true;
    for (let j = i - period + 1; j <= i && full; j++) {
      const v = values[j];
      if (v === null || v === undefined) full = false;
      else sum += v;
    }
    if (full) out[i] = sum / period;
  }
  return out;
}

/**
 * 指数移動平均（α = 2 / (period + 1)、最初の period 個の単純平均で始める）。先頭の null は飛ばし（そこから数え始める）、
 * 途中の null は以後を null にする
 */
export function ema(values: readonly (number | null)[], period: number): Series {
  const n = values.length;
  const out = nulls(n);
  if (!(period >= 1)) return out;
  const a = 2 / (period + 1);
  let start = 0;
  while (start < n && values[start] === null) start++;
  if (start + period > n) return out;
  let sum = 0;
  for (let i = start; i < start + period; i++) {
    const v = values[i];
    if (v === null || v === undefined) return out;
    sum += v;
  }
  let prev = sum / period;
  out[start + period - 1] = prev;
  for (let i = start + period; i < n; i++) {
    const v = values[i];
    if (v === null || v === undefined) return out;
    prev = a * v + (1 - a) * prev;
    out[i] = prev;
  }
  return out;
}

/** RSI（Wilder の平滑） */
export function rsi(closes: readonly number[], period: number): Series {
  const n = closes.length;
  const out = nulls(n);
  if (!(period >= 1) || n <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = (closes[i] as number) - (closes[i - 1] as number);
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  const val = (g: number, l: number) => (l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));
  out[period] = val(gain, loss);
  for (let i = period + 1; i < n; i++) {
    const d = (closes[i] as number) - (closes[i - 1] as number);
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = val(gain, loss);
  }
  return out;
}

export interface MacdSeries {
  readonly macd: Series;
  readonly signal: Series;
  readonly hist: Series;
}

/** MACD（EMA fast − EMA slow、シグナル = MACD の EMA） */
export function macd(
  closes: readonly number[],
  fast: number,
  slow: number,
  signalPeriod: number,
): MacdSeries {
  const f = ema(closes, fast);
  const s = ema(closes, slow);
  const line: Series = f.map((v, i) => {
    const w = s[i];
    return v === null || w === null || w === undefined ? null : v - w;
  });
  const signal = ema(line, signalPeriod);
  const hist: Series = line.map((v, i) => {
    const g = signal[i];
    return v === null || g === null || g === undefined ? null : v - g;
  });
  return { macd: line, signal, hist };
}

export interface StochSeries {
  readonly k: Series;
  readonly d: Series;
}

/** スロー・ストキャスティクス（生の %K → スロー %K = SMA、%D = スロー %K の SMA） */
export function stochastic(
  bars: readonly { readonly high: number; readonly low: number; readonly close: number }[],
  kPeriod: number,
  smooth: number,
  dPeriod: number,
): StochSeries {
  const n = bars.length;
  const raw = nulls(n);
  for (let i = kPeriod - 1; i < n; i++) {
    let hi = Number.NEGATIVE_INFINITY;
    let lo = Number.POSITIVE_INFINITY;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      const b = bars[j] as (typeof bars)[number];
      if (b.high > hi) hi = b.high;
      if (b.low < lo) lo = b.low;
    }
    const c = (bars[i] as (typeof bars)[number]).close;
    raw[i] = hi > lo ? (100 * (c - lo)) / (hi - lo) : 50;
  }
  const k = sma(raw, smooth);
  return { k, d: sma(k, dPeriod) };
}

type HighLow = { readonly high: number; readonly low: number };

/** 期間の中値（period 本の最高値と最安値の真ん中） */
export function midpoints(bars: readonly HighLow[], period: number): Series {
  const out = nulls(bars.length);
  if (!(period >= 1)) return out;
  for (let i = period - 1; i < bars.length; i++) {
    let hi = Number.NEGATIVE_INFINITY;
    let lo = Number.POSITIVE_INFINITY;
    for (let j = i - period + 1; j <= i; j++) {
      const b = bars[j] as HighLow;
      if (b.high > hi) hi = b.high;
      if (b.low < lo) lo = b.low;
    }
    out[i] = (hi + lo) / 2;
  }
  return out;
}

export interface IchimokuSeries {
  readonly tenkan: Series;
  readonly kijun: Series;
  readonly spanA: Series;
  readonly spanB: Series;
  readonly lagging: Series;
}

/** 一目均衡表。どの並びも「その足の位置に描く値」（ずらした後）。最後の足より先に出る先行スパンは返さない */
export function ichimoku(
  bars: readonly (HighLow & { readonly close: number })[],
  tenkanPeriod: number,
  kijunPeriod: number,
  spanPeriod: number,
  shift: number,
): IchimokuSeries {
  const tenkan = midpoints(bars, tenkanPeriod);
  const kijun = midpoints(bars, kijunPeriod);
  const wide = midpoints(bars, spanPeriod);
  const by = shift - 1;
  return {
    tenkan,
    kijun,
    spanA: bars.map((_, i) => {
      const t = tenkan[i - by];
      const k = kijun[i - by];
      return typeof t === 'number' && typeof k === 'number' ? (t + k) / 2 : null;
    }),
    spanB: bars.map((_, i) => wide[i - by] ?? null),
    lagging: bars.map((_, i) => bars[i + by]?.close ?? null),
  };
}
