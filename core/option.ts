// オプションのポジション（原資産の取引 + 足）の計算（設計書 4.7・5.7・C47〜C49・C54・ADR-0020）。
// 判定は 5.3・5.4 の同じ関数（judge.ts）を通り、ここは足に特有の数だけを出す: ポジションの損益（満期で消えた足を必ず加える）・
// 手数料を除いた損益・1R（(1) 見込み・(2) 実際の動きから・(3) 満期の損益から・「最大損失まで」）・満期の損益と最大損失の口座の通貨の額・
// 向き（LC の側と満期の損益の比べ方・食い違い・見せ方。建てたときの Δ・ベガは option-greeks.ts。C86）・決済の時点と注文の種類。区分線形の式は expiry.ts（価格の通貨）。
// 金額は口座の通貨。丸めずに返す。I/O・時刻・乱数なし
import { expiryPnlPrice, maxLossPrice, sameContractMonth, sideFromExpiry } from './expiry';
import { signOf } from './numeric';
import {
  type EntryGreeks,
  type EntryGreeksFailure,
  type EntryGreeksResult,
  entryGreeks,
} from './option-greeks';
import type { ExitOrderType, Leg, Side, TradeInput } from './trade';

/** 足の本数の上限（4.7） */
export const MAX_LEGS = 10;

/** 買い = +1・売り = −1 */
export function legSign(l: Leg): 1 | -1 {
  return l.side === 'buy' ? 1 : -1;
}

/** 足の導出の損益（価格の通貨）= sign × (決済値 − 建値) × 枚数 × 乗数。満期で消えた足は決済値 = 本源的価値 */
export function legPnlPrice(l: Leg, multiplier: number): number {
  return legSign(l) * (l.exit.price - l.entry.price) * l.quantity * multiplier;
}

/** 決済の為替（価格の通貨 = 口座の通貨なら 1。C43 のまま） */
function exitFx(t: TradeInput): number | undefined {
  return t.instrument.priceInAccountCurrency ? 1 : t.exit?.fxRate;
}

function sumPrice(legs: readonly Leg[], multiplier: number): number {
  return legs.reduce((sum, l) => sum + legPnlPrice(l, multiplier), 0);
}

/** すべての足の価格の通貨の損益の合計（為替が出ないときの勝ち負けの境。4.7・C48）。足が無ければ無し */
export function positionPnlPriceCurrency(t: TradeInput): number | undefined {
  if (t.option === undefined) return undefined;
  return sumPrice(t.option.legs, t.instrument.multiplier);
}

/**
 * ポジションの損益（口座の通貨。判定と R の正。4.7）。
 * 明細の損益があれば、それ（決済した足の分）+ 満期で消えた足の導出の損益 × 為替。無ければすべての足の導出の損益 × 為替。
 * 為替が出ず換算が要るときは無し（明細の損益だけで済ませない: 消えた買いで全体がマイナスのことがあるため）
 */
export function positionPnlYen(t: TradeInput): number | undefined {
  const o = t.option;
  if (o === undefined || t.exit === undefined) return undefined;
  const mult = t.instrument.multiplier;
  const fx = exitFx(t);
  if (t.statementPnlYen !== undefined) {
    const expired = o.legs.filter((l) => l.exit.kind === 'expired');
    if (expired.length === 0) return t.statementPnlYen;
    if (fx === undefined) return undefined;
    return t.statementPnlYen + sumPrice(expired, mult) * fx;
  }
  if (fx === undefined) return undefined;
  return sumPrice(o.legs, mult) * fx;
}

/**
 * 手数料を除いた損益（勝ち負けの境と R の分子。4.7・C48・C49）。明細の損益があれば
 * 明細の損益 + 手数料の合計 + 満期で消えた足の導出の損益（明細の損益は手数料を引いた実損なので足して戻す）、
 * 無ければすべての足の導出の損益の合計（もともと手数料を含まないので手数料を足さない）。為替が出ず換算できなければ無し
 */
export function positionNetYen(t: TradeInput): number | undefined {
  const pnl = positionPnlYen(t);
  if (pnl === undefined) return undefined;
  return t.statementPnlYen === undefined ? pnl : pnl + (t.feesTotalYen ?? 0);
}

/**
 * 1R の出どころ（判定の枠と詳細に 1 語で添える。C49）: plan = 見込み・actualMove = 実際の動きから・
 * expiry = 満期の損益から・maxLoss = 最大損失（「最大損失まで」）
 */
export type OneRSource = 'plan' | 'actualMove' | 'expiry' | 'maxLoss';

export interface OptionOneR {
  /** 1R（口座の通貨。> 0） */
  readonly value: number;
  readonly source: OneRSource;
}

/**
 * 原資産 = x の満期の損益（口座の通貨。5.7 の 5）。すべての足の限月が同じで為替が出るときだけ
 * （為替は C43 のまま。価格の通貨 = 口座の通貨なら 1）。足が無ければ無し
 */
export function optionExpiryPnlYen(t: TradeInput, x: number): number | undefined {
  const o = t.option;
  if (o === undefined || !sameContractMonth(o.legs)) return undefined;
  const fx = exitFx(t);
  if (fx === undefined) return undefined;
  return expiryPnlPrice(o.legs, t.instrument.multiplier, x) * fx;
}

/**
 * 最大損失（C50）。定まるかは価格の通貨のまま見る（為替の有無で変わらない）。yen = 口座の通貨の額（> 0）で、
 * 為替が出なければ無し。定まらなければ cause（contractMonths = 限月が違う・unbounded = 売りの裸・noLoss = 損失が無い）
 */
export type OptionMaxLoss =
  | { readonly defined: true; readonly yen?: number }
  | { readonly defined: false; readonly cause: 'contractMonths' | 'unbounded' | 'noLoss' };

export function optionMaxLoss(t: TradeInput): OptionMaxLoss | undefined {
  const o = t.option;
  if (o === undefined) return undefined;
  const m = maxLossPrice(o.legs, t.instrument.multiplier);
  if (!m.defined) return m;
  const fx = exitFx(t);
  return fx === undefined ? { defined: true } : { defined: true, yen: m.value * fx };
}

/**
 * 「最大損失まで」の計画が効いているか（C50）: riskPlan が maxLoss で、最大損失が定まる（価格の通貨で。為替が空でも定まる）。
 * 定まらないのに maxLoss なら false（判定は「なし」と同じ。4.7）
 */
export function isMaxLossPlan(t: TradeInput): boolean {
  return t.option?.riskPlan === 'maxLoss' && optionMaxLoss(t)?.defined === true;
}

/** R の分母の LC（入る前の LC。C30） */
function plannedLc(t: TradeInput): number | undefined {
  return t.entries[0].lc ?? t.lc;
}

/**
 * オプションのポジションの 1R（C49・C50）。「最大損失まで」（定まる）なら 1R = 最大損失（為替が出なければ無し。見込みは受けない）。
 * そうでなければ (1) 見込み → (2) 実際の動きから → (3) 満期の損益から の順で 1 つ目に出たもの。
 * (2) は手数料を除いた損益がマイナスで、原資産が思惑と逆に LC までの幅の半分以上動いたときだけ
 * `|手数料を除いた損益| × |イン − LC| ÷ |決済 − イン|`（イン・決済・LC は原資産。LC は入る前の LC。C30）。
 * (3) はすべての足の限月が同じで為替が出るとき、原資産 = LC（入る前の LC）の満期の損益（口座の通貨）がマイナスならその絶対値。
 * (1) は口座の通貨の値なので、為替が空で損益が出ないときも出す（R は損益が無いので出ない）。(2) は損益が要る。
 * 5.1 の補いの式は当てない
 */
export function optionOneR(t: TradeInput): OptionOneR | undefined {
  if (t.option === undefined || t.exit === undefined) return undefined;
  if (isMaxLossPlan(t)) {
    const m = optionMaxLoss(t);
    return m?.defined === true && m.yen !== undefined && m.yen > 0
      ? { value: m.yen, source: 'maxLoss' }
      : undefined;
  }
  const plan = t.option.lcLossPlanYen;
  if (plan !== undefined && plan > 0) return { value: plan, source: 'plan' };

  const entry = t.entries[0];
  const lc = plannedLc(t);
  const net = positionNetYen(t);
  if (lc !== undefined && net !== undefined && net < 0) {
    const width = Math.abs(entry.price - lc);
    const move = t.exit.price - entry.price;
    const against = signOf(t.side) * move < 0;
    if (width > 0 && against && Math.abs(move) >= 0.5 * width) {
      return { value: (Math.abs(net) * width) / Math.abs(move), source: 'actualMove' };
    }
  }
  if (lc !== undefined) {
    const atLc = optionExpiryPnlYen(t, lc);
    if (atLc !== undefined && atLc < 0) return { value: -atLc, source: 'expiry' };
  }
  return undefined;
}

/** 向き（C47 の LC の側）: LC が建てたときの原資産より下なら L・上なら S。LC が無い・同じ・有限でなければ無し */
export function optionSideFromLc(
  entryUnderlying: number,
  lc: number | undefined,
): Side | undefined {
  if (lc === undefined || !Number.isFinite(lc) || !Number.isFinite(entryUnderlying))
    return undefined;
  if (lc < entryUnderlying) return 'L';
  if (lc > entryUnderlying) return 'S';
  return undefined;
}

/** 満期の損益の比べ方の向き（C47）: 限月がそろうとき、建てたときの原資産の −10% と +10% の満期の損益で得なほうへ上がる側を L */
export function optionSideFromExpiry(t: TradeInput): Side | undefined {
  const o = t.option;
  if (o === undefined) return undefined;
  return sideFromExpiry(o.legs, t.instrument.multiplier, t.entries[0].price);
}

/**
 * ポジションの向き（C47 の自動）: LC があり「最大損失まで」でなければ LC の側、LC が無い・「最大損失まで」なら
 * 満期の損益の比べ方。比べて同じ・限月が違うときは無し（保存する向きは option-greeks.ts の sideOfLegs が決める。本人には聞かない。C154）
 */
export function optionSide(t: TradeInput): Side | undefined {
  if (t.option === undefined) return undefined;
  const lc = plannedLc(t);
  if (lc !== undefined && t.option.riskPlan !== 'maxLoss') {
    return optionSideFromLc(t.entries[0].price, lc);
  }
  return optionSideFromExpiry(t);
}

/**
 * LC から決めた向きと足の形の向きが食い違うか（C47・C86。建てたときの原資産の打ち間違いなど。判定の枠に警告を 1 行出す）。
 * 足の形の向きは、エントリー時の Δ がロング / ショートで出るときは Δ の向き、出ない・中立のときは満期の損益の比べ方。
 * どちらかが出なければ食い違いにしない。判定・R には入らない（警告だけ）。g は計算済みの entryGreeks（省いたらここで出す）
 */
export function optionSideMismatch(
  t: TradeInput,
  g: EntryGreeksResult | undefined = entryGreeks(t),
): boolean {
  if (t.option === undefined) return false;
  const fromLc = optionSideFromLc(t.entries[0].price, plannedLc(t));
  if (fromLc === undefined) return false;
  if (g?.ok === true && g.greeks.deltaDirection !== 'neutral') {
    return (g.greeks.deltaDirection === 'long' ? 'L' : 'S') !== fromLc;
  }
  const fromExpiry = optionSideFromExpiry(t);
  return fromExpiry !== undefined && fromLc !== fromExpiry;
}

/**
 * ポジションの向きの見せ方（C86）。greeks = 建てたときの Δ・ベガが出た。view = 出ないので目線（上 = L・下 = S）で見せる。
 * 目線の出どころ: lc = LC の側・expiry = 満期の損益の比べ方・chosen = 保存した L / S（option-greeks.ts の sideOfLegs か、前の版で本人が選んだもの）
 */
export type PositionDirection =
  | { readonly kind: 'greeks'; readonly greeks: EntryGreeks }
  | {
      readonly kind: 'view';
      readonly side: Side;
      readonly source: 'lc' | 'expiry' | 'chosen';
      readonly reason: EntryGreeksFailure;
    };

/** 足を持つ取引の向きの見せ方（足を持たない取引は無し。見せるだけで判定・R・保存に使わない） */
export function positionDirection(
  t: TradeInput,
  g: EntryGreeksResult | undefined = entryGreeks(t),
): PositionDirection | undefined {
  if (g === undefined || t.option === undefined) return undefined;
  if (g.ok) return { kind: 'greeks', greeks: g.greeks };
  const lc = plannedLc(t);
  const fromLc =
    lc !== undefined && t.option.riskPlan !== 'maxLoss'
      ? optionSideFromLc(t.entries[0].price, lc)
      : undefined;
  if (fromLc !== undefined) return { kind: 'view', side: fromLc, source: 'lc', reason: g.reason };
  const fromExpiry = optionSideFromExpiry(t);
  if (fromExpiry !== undefined)
    return { kind: 'view', side: fromExpiry, source: 'expiry', reason: g.reason };
  return { kind: 'view', side: t.side, source: 'chosen', reason: g.reason };
}

/**
 * ポジションの決済の時点（C54）。closed = 自分で決済した足、expiredSell = 満期で消えた売りの足（SQ）、
 * expiredBuy = すべてが満期で消えた買いのとき（SQ）
 */
export interface ExitPoint {
  readonly kind: 'closed' | 'expiredSell' | 'expiredBuy';
  readonly legId: string;
  readonly time?: number;
}

function pointOf(l: Leg): ExitPoint {
  const kind =
    l.exit.kind === 'closed' ? 'closed' : l.side === 'sell' ? 'expiredSell' : 'expiredBuy';
  return { kind, legId: l.id, ...(l.exit.time === undefined ? {} : { time: l.exit.time }) };
}

/**
 * リスクが残っていた足を最後に閉じた時点（C54）。数えるのは決済した足と満期で消えた売りの足で、満期で消えた買いは
 * 数えない（損益にだけ入る）。数える足が無ければ（すべてが消えた買い）SQ。同じ時刻なら満期で消えた売りを取る（救わない側）。
 * 数える足が 2 本以上で時刻の無いものがあれば、順が決まらないので無し（C54。SQ の日はその日の日本時間の終わりとして保存する。#116）
 */
export function positionExitPoint(legs: readonly Leg[]): ExitPoint | undefined {
  const counted = legs.filter((l) => l.exit.kind === 'closed' || l.side === 'sell');
  const pool = counted.length > 0 ? counted : legs;
  const [only] = pool;
  if (only === undefined) return undefined;
  if (pool.length === 1) return pointOf(only);
  let best: Leg | undefined;
  for (const l of pool) {
    const time = l.exit.time;
    if (time === undefined) return undefined;
    const bestTime = best?.exit.time;
    if (best === undefined || bestTime === undefined || time > bestTime) {
      best = l;
    } else if (time === bestTime && pointOf(l).kind === 'expiredSell') {
      best = l;
    }
  }
  return best === undefined ? undefined : pointOf(best);
}

/**
 * ポジションの決済の注文の種類（C54）。時点が SQ（満期で消えた売り・すべてが消えた買い）なら expiry（満期（SQ））、
 * そうでなければ明細の値（無ければ unknown。expiry が渡っても unknown に戻す）。すべての足が満期で消えた買いなら時刻によらず
 * expiry。時点が決まらないときは、満期で消えた売りがあれば expiry（証拠が無いので救わない側。C26・C54）
 */
export function positionExitOrderType(
  legs: readonly Leg[],
  fromStatement: ExitOrderType | undefined,
): ExitOrderType {
  const counted = legs.filter((l) => l.exit.kind === 'closed' || l.side === 'sell');
  if (counted.length === 0 && legs.length > 0) return 'expiry';
  const point = positionExitPoint(legs);
  const sq =
    point === undefined
      ? legs.some((l) => l.exit.kind === 'expired' && l.side === 'sell')
      : point.kind !== 'closed';
  if (sq) return 'expiry';
  return fromStatement === undefined || fromStatement === 'expiry' ? 'unknown' : fromStatement;
}
