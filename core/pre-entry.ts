// 入る前の計算（#6・設計書 7.4・5.2・C100）。入る前の イン・LC から、提案の数量とそのリスク・入れた数量のリスクを出す。
// 保存しない・判定に入れない。数量の提案は 5.2 の式（`suggestQuantity`）、過剰リスクの境は 5.3 の 2%（`isOverRisk`）をそのまま使う。
// 金額は口座の通貨（為替 = 価格の通貨 1 単位 = 口座の通貨。価格の通貨 = 口座の通貨なら 1。C43）
import { isOverRisk, OVER_RISK_PCT } from './pnl';
import { suggestQuantity } from './sizing';
import type { Side } from './trade';

export interface PreEntryInput {
  readonly side: Side;
  readonly entryPrice: number;
  readonly lc: number;
  /** 資金（口座の通貨）。未設定なら無し（提案と % を出さない） */
  readonly capitalYen?: number;
  /** 許容リスク（%） */
  readonly riskTolerancePct: number;
  readonly multiplier: number;
  readonly quantityStep: number;
  /** 為替（価格の通貨 1 単位 = 口座の通貨） */
  readonly fx: number;
  /** 入れた数量（任意。その数量のリスクを出す） */
  readonly quantity?: number;
}

/** ある数量でのリスク。pct・over は資金があるときだけ */
export interface QuantityRisk {
  readonly quantity: number;
  /** 1R = |イン − LC| × 数量 × 乗数 × 為替（口座の通貨） */
  readonly riskYen: number;
  /** 1R ÷ 資金 × 100 */
  readonly riskPct?: number;
  /** 2% を超える（5.3 の過剰リスク。ちょうど 2% は超えない） */
  readonly over?: boolean;
}

export interface PreEntryResult {
  /** 1 数量あたりのリスク = |イン − LC| × 乗数 × 為替（口座の通貨） */
  readonly unitRisk: number;
  /** 許容額 = 資金 × 許容リスク ÷ 100（資金があるときだけ） */
  readonly allowance?: number;
  /** 提案の数量（5.2。資金があるときだけ。刻みに満たなければ quantity = 0） */
  readonly suggested?: QuantityRisk;
  /** 提案が 0 のとき、最小の数量（1 刻み）でのリスク */
  readonly minimum?: QuantityRisk;
  /**
   * 許容リスクが過剰リスクの境（2%）を超える口座で提案が 2% を超えるとき、2% に収まる最大の数量（5.2 の式の許容リスクを 2% に
   * 置き換えた値。刻みに満たなければ quantity = 0）
   */
  readonly capped?: QuantityRisk;
  /** 入れた数量のリスク */
  readonly entered?: QuantityRisk;
}

const positive = (x: number | undefined): x is number =>
  x !== undefined && Number.isFinite(x) && x > 0;

/**
 * 入る前の計算。LC の向きが逆（L で LC ≥ イン・S で LC ≤ イン）、イン・LC が有限でない、乗数・刻み・為替・許容リスクが 0 以下・
 * 有限でないときは無し（例外を投げない）。資金が無い・0 以下なら提案・% を出さず、1 数量あたりと入れた数量の額だけ
 */
export function preEntryRisk(p: PreEntryInput): PreEntryResult | undefined {
  const { side, entryPrice, lc, multiplier, quantityStep, fx, riskTolerancePct } = p;
  if (!Number.isFinite(entryPrice) || !Number.isFinite(lc)) return undefined;
  if (!(positive(multiplier) && positive(quantityStep) && positive(fx))) return undefined;
  if (!positive(riskTolerancePct)) return undefined;
  const directionOk = side === 'L' ? lc < entryPrice : lc > entryPrice;
  if (!directionOk) return undefined;
  const unitRisk = Math.abs(entryPrice - lc) * multiplier * fx;
  if (!positive(unitRisk)) return undefined;
  const capital = positive(p.capitalYen) ? p.capitalYen : undefined;
  const riskOf = (quantity: number): QuantityRisk => {
    const riskYen = unitRisk * quantity;
    if (capital === undefined) return { quantity, riskYen };
    const riskPct = (riskYen / capital) * 100;
    return { quantity, riskYen, riskPct, over: isOverRisk(riskPct) };
  };
  const entered = positive(p.quantity) ? riskOf(p.quantity) : undefined;
  const base = { unitRisk, ...(entered ? { entered } : {}) };
  if (capital === undefined) return base;
  const q = suggestQuantity({
    side,
    entryPrice,
    lc,
    capitalYen: capital,
    riskTolerancePct,
    multiplier,
    fx,
    quantityStep,
  });
  if (q === undefined) return base;
  const allowance = (capital * riskTolerancePct) / 100;
  const suggested = riskOf(q);
  if (q > 0) {
    if (suggested.over !== true) return { ...base, allowance, suggested };
    const cap = suggestQuantity({
      side,
      entryPrice,
      lc,
      capitalYen: capital,
      riskTolerancePct: OVER_RISK_PCT,
      multiplier,
      fx,
      quantityStep,
    });
    return { ...base, allowance, suggested, ...(cap === undefined ? {} : { capped: riskOf(cap) }) };
  }
  return { ...base, allowance, suggested, minimum: riskOf(quantityStep) };
}
