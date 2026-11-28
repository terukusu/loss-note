// IV の逆算（Newton + 二分法の囲い込み。Issue #293・設計書 5.7 の 6・C86・ADR-0028）。
// 出どころ: 同じオーナーの option-simulator（MIT）の model/iv.ts の impliedVol。分解能の帯（ivResolutionBand）は使わないので
// 写さない。違いは 1 つだけ: 時間価値の下限の既定を 0 にした（loss-note の価格の単位は銘柄ごとに違い、option-simulator の
// 「0.01 円」を当てられない。建値が本源的価値以下なら解なし、のままにする）。I/O・時刻・乱数なし
//
// 解の存在範囲: 割引本源的価値 < 価格 < 上限（call は e^{−rT}F、put は e^{−rT}K）。
// その外、または T ≤ T_min は「解なし」。
import {
  black76Greeks,
  black76Price,
  discountedIntrinsic,
  type OptionKind,
  upperBound,
} from './black76';

/** 1 年（暦日 365 日）のミリ秒 */
export const YEAR_MS = 365 * 86_400_000;
/** T_min = 1 分（年。option-simulator と同じ） */
export const T_MIN_YEARS = 60_000 / YEAR_MS;

export type IvFailure = 'belowIntrinsic' | 'aboveUpper' | 'expired' | 'invalid';

export type IvResult =
  | { readonly ok: true; readonly sigma: number; readonly iterations: number }
  | { readonly ok: false; readonly reason: IvFailure };

export interface IvOptions {
  /** T がこれ以下なら解なし（既定 T_min = 1 分） */
  readonly tMin?: number;
  /** σ の許容誤差（既定 1e-10） */
  readonly sigmaTol?: number;
  readonly maxIterations?: number;
  /** 時間価値（価格 − 割引本源的価値）がこれ未満なら解なし（belowIntrinsic）。既定 0（価格 ≤ 本源的価値だけを解なしに） */
  readonly minTimeValue?: number;
}

const SIGMA_LO = 1e-8;
const SIGMA_HI_MAX = 1e3;

/** 価格から IV を逆算する。 */
export function impliedVol(
  type: OptionKind,
  price: number,
  F: number,
  K: number,
  T: number,
  r: number,
  opts: IvOptions = {},
): IvResult {
  const tMin = opts.tMin ?? T_MIN_YEARS;
  const tol = opts.sigmaTol ?? 1e-10;
  const maxIter = opts.maxIterations ?? 200;
  if (![price, F, K, T, r].every(Number.isFinite) || F <= 0 || K <= 0) {
    return { ok: false, reason: 'invalid' };
  }
  if (T <= tMin) return { ok: false, reason: 'expired' };
  const lower = discountedIntrinsic(type, F, K, T, r);
  const upper = upperBound(type, F, K, T, r);
  if (price - lower < (opts.minTimeValue ?? 0) || price <= lower) {
    return { ok: false, reason: 'belowIntrinsic' };
  }
  if (price >= upper) return { ok: false, reason: 'aboveUpper' };

  const f = (s: number) => black76Price(type, F, K, T, s, r) - price;
  // 囲い込み [lo, hi]: f(lo) < 0 < f(hi)
  let lo = SIGMA_LO;
  let hi = 2;
  if (f(lo) >= 0) return { ok: true, sigma: lo, iterations: 0 };
  while (f(hi) <= 0) {
    lo = hi;
    hi *= 2;
    if (hi > SIGMA_HI_MAX) return { ok: false, reason: 'aboveUpper' };
  }
  // 初期値: Brenner–Subrahmanyam（ATM 近似）を囲いに収める
  const atmGuess = (Math.sqrt((2 * Math.PI) / T) * price) / (Math.exp(-r * T) * F);
  let s = Math.min(Math.max(atmGuess, lo), hi);
  if (!(s > lo && s < hi)) s = 0.5 * (lo + hi);
  for (let i = 1; i <= maxIter; i++) {
    const v = f(s);
    if (v === 0) return { ok: true, sigma: s, iterations: i };
    if (v < 0) lo = s;
    else hi = s;
    const vega = black76Greeks(type, F, K, T, s, r).vega;
    let next = vega > 0 ? s - v / vega : Number.NaN;
    // Newton の一歩が囲いの外に出る / 進まないときは二分法
    if (!(next > lo && next < hi)) next = 0.5 * (lo + hi);
    const step = Math.abs(next - s);
    s = next;
    if (step <= tol * Math.max(1, s) || hi - lo <= tol) {
      return { ok: true, sigma: s, iterations: i };
    }
  }
  return { ok: true, sigma: s, iterations: maxIter };
}
