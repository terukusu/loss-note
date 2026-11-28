// ブラック 76（先物オプション）の価格と Δ・ベガ（Issue #293・設計書 5.7 の 6・C86・ADR-0028）。
// 出どころ: 同じオーナーの option-simulator（MIT）の model/black76.ts。loss-note が使う価格・Δ・ベガだけを写した
// （ガンマ・セータは使わないので写さない）。式は変えていない。I/O・時刻・乱数なし
//
// c = e^{−rT} [F Φ(d1) − K Φ(d2)]、p = e^{−rT} [K Φ(−d2) − F Φ(−d1)]、
// d1 = (ln(F/K) + σ²T/2) / (σ√T)、d2 = d1 − σ√T。
// ここの Δ・ベガは「原資産 1 単位・σ 1.00・1 年」あたりの生の値（乗数・枚数・売買の符号を掛けない。掛けるのは option-greeks.ts）。
// 極限（T → 0、σ → 0、K → 0 / ∞）で NaN を出さない。loss-note は金利 0 で呼ぶ（r を 0 にすれば割引は 1）
import { normCdf, normPdf } from './normal';

export type OptionKind = 'call' | 'put';

export interface Greeks {
  /** ∂V/∂F */
  readonly delta: number;
  /** ∂V/∂σ（σ = 1.00 あたり） */
  readonly vega: number;
}

/** 割引した本源的価値 e^{−rT} max(±(F − K), 0)。T ≤ 0 は割引なし。 */
export function discountedIntrinsic(
  type: OptionKind,
  F: number,
  K: number,
  T: number,
  r: number,
): number {
  const df = T > 0 ? Math.exp(-r * T) : 1;
  if (type === 'call') return K === Number.POSITIVE_INFINITY ? 0 : df * Math.max(F - K, 0);
  if (K === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
  return df * Math.max(K - F, 0);
}

/** 無裁定の上限（call は e^{−rT}F、put は e^{−rT}K）。 */
export function upperBound(type: OptionKind, F: number, K: number, T: number, r: number): number {
  const df = T > 0 ? Math.exp(-r * T) : 1;
  return df * (type === 'call' ? F : K);
}

interface D12 {
  readonly d1: number;
  readonly d2: number;
  readonly sd: number;
}

function d12(F: number, K: number, T: number, sigma: number): D12 | null {
  const sd = sigma * Math.sqrt(T);
  if (!(sd > 0) || !(F > 0) || !(K > 0) || !Number.isFinite(K) || !Number.isFinite(sd)) {
    return null;
  }
  const lnFK = Math.log(F / K);
  const d1 = lnFK / sd + sd / 2;
  return { d1, d2: d1 - sd, sd };
}

/** ブラック 76 の価格。T ≤ 0 または σ ≤ 0 のときは割引本源的価値。 */
export function black76Price(
  type: OptionKind,
  F: number,
  K: number,
  T: number,
  sigma: number,
  r: number,
): number {
  if (!(T > 0) || !(sigma > 0)) return discountedIntrinsic(type, F, K, T, r);
  const df = Math.exp(-r * T);
  if (K <= 0) return type === 'call' ? df * F : 0;
  if (K === Number.POSITIVE_INFINITY) return type === 'call' ? 0 : Number.POSITIVE_INFINITY;
  if (F <= 0) return type === 'call' ? 0 : df * K;
  const d = d12(F, K, T, sigma);
  if (d === null) return discountedIntrinsic(type, F, K, T, r);
  // 丸め誤差で割引本源的価値を下回らないよう下限を付ける
  if (type === 'call') return df * Math.max(F * normCdf(d.d1) - K * normCdf(d.d2), F - K, 0);
  return df * Math.max(K * normCdf(-d.d2) - F * normCdf(-d.d1), K - F, 0);
}

const ZERO_GREEKS: Greeks = { delta: 0, vega: 0 };

/** 解析的な Δ・ベガ。T ≤ 0 / σ ≤ 0 では本源的価値の傾き（Δ は 0 / ±e^{−rT}、ベガは 0）。 */
export function black76Greeks(
  type: OptionKind,
  F: number,
  K: number,
  T: number,
  sigma: number,
  r: number,
): Greeks {
  const d = T > 0 && sigma > 0 ? d12(F, K, T, sigma) : null;
  if (d === null) {
    const df = T > 0 ? Math.exp(-r * T) : 1;
    if (!(F > 0) || !(K > 0) || !Number.isFinite(K)) {
      // K → 0: call は先物そのもの（Δ = e^{−rT}）、put は 0。K → ∞: put は −e^{−rT}
      if (K <= 0) return type === 'call' ? { ...ZERO_GREEKS, delta: df } : ZERO_GREEKS;
      if (K === Number.POSITIVE_INFINITY)
        return type === 'put' ? { ...ZERO_GREEKS, delta: -df } : ZERO_GREEKS;
      return ZERO_GREEKS;
    }
    const itm = type === 'call' ? F > K : F < K;
    return { ...ZERO_GREEKS, delta: itm ? (type === 'call' ? df : -df) : 0 };
  }
  const df = Math.exp(-r * T);
  const delta = type === 'call' ? df * normCdf(d.d1) : -df * normCdf(-d.d1);
  const vega = df * F * normPdf(d.d1) * Math.sqrt(T);
  return { delta, vega };
}
