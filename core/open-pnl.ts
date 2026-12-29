// 保有中の含み損益（Issue #445・設計書 C138・ADR-0041）の純関数。当時の足（高値・安値・終値）と約定から、最大の含み損・含み益と、足ごとの
// 含み損益を出す。オプションの足を持つ取引は扱わない（openPnlTradeOf が null）。判定・R・集計には使わない。保存しない。
// - 値動き M(t, p) = Σ s(p − イン_i) × 数量_i（時刻 ≤ t に建てたエントリーだけ）。R = M ÷ 1R の値動き（pnl.ts の riskMove。決済の値は
//   rMultiple と同じ）、金額 = M × 乗数 × 為替（moneyPerMove）。手数料・スワップは入れない
// - 約定の時刻を含む足（混ざる足）の高値・安値には、入る前・出た後の値が混ざる。最大は、丸ごと保有した足の高値・安値と、値の分かっている
//   約定の価格だけから決める。混ざる足も入れた値は possible（あり得た最大）
// - 足の値と約定の価格のずれ: 約定がその足の安値〜高値の外なら、近い端との差。約定と約定の間は時間で線形につなぐ
// - おおよそ: 混ざる足を入れる・ずれを直さないと 0.1R 以上違う（R が無ければ、大きいほうの最大の 10% 以上）。物差しの違う値で描いた足
//   （先物の取引に指数の値）はいつもおおよそ
// 価格 = 銘柄の価格、時刻 = エポックのミリ秒。丸めない。I/O・現在時刻・乱数なし
import { signOf } from './numeric';
import { factMoneyPerMove } from './pending-facts';
import { moneyPerMove, riskMove } from './pnl';
import { isPendingReview, type StoredTrade, type TradeRecord, toTradeInput } from './record';
import type { Side } from './trade';

/** 計算に使う足 1 本 */
export interface PnlBar {
  readonly time: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
}

/** 計算に使う取引の事実（エントリーは時刻の順） */
export interface OpenPnlTrade {
  readonly side: Side;
  readonly entries: readonly {
    readonly time: number;
    readonly price: number;
    readonly quantity: number;
  }[];
  readonly exit: { readonly time: number; readonly price: number };
  /** 1R の値動き（価格 × 数量）。LC の無い取引・振り返り待ちは無し */
  readonly risk?: number;
  /** 値動き 1 あたりの口座の通貨の金額。為替が分からなければ無し */
  readonly unit?: number;
}

/** 取引の記録だけで分かる、計算できない理由 */
export type OpenPnlTradeReason = 'exitTime' | 'entryTime' | 'noUnit';
/** 足まで見て分かる、計算できない理由 */
export type OpenPnlBarsReason = 'tooShort' | 'notCovered' | 'farPrice';
export type OpenPnlReason = OpenPnlTradeReason | OpenPnlBarsReason;

/**
 * 保存した取引 → 計算に使う事実。オプションの取引（足を持つ・商品の形がオプション = 記録の価格がプレミアムかもしれない）は null
 */
export function openPnlTradeOf(
  t: Pick<StoredTrade, 'record' | 'snapshot'>,
):
  | { readonly ok: true; readonly trade: OpenPnlTrade }
  | { readonly ok: false; readonly reason: OpenPnlTradeReason }
  | null {
  const { record: r, snapshot } = t;
  const exitPrice = r.exit.price;
  if (r.legs !== undefined || snapshot.instrument.productForm === 'option') return null;
  if (r.side === undefined || exitPrice === undefined) return null;
  if (r.exit.dateOnly === true) return { ok: false, reason: 'exitTime' };
  const entries: { time: number; price: number; quantity: number }[] = [];
  for (const e of r.entries) {
    if (e.price === undefined) return null;
    if (e.time === undefined) return { ok: false, reason: 'entryTime' };
    entries.push({ time: e.time, price: e.price, quantity: e.quantity });
  }
  entries.sort((a, b) => a.time - b.time);
  const pending = isPendingReview(r);
  const input = pending ? undefined : toTradeInput({ record: r as TradeRecord, snapshot });
  const risk = input === undefined ? undefined : riskMove(input);
  const unit =
    input === undefined ? factMoneyPerMove({ record: r, snapshot }) : moneyPerMove(input);
  if (risk === undefined && unit === undefined) return { ok: false, reason: 'noUnit' };
  return {
    ok: true,
    trade: {
      side: r.side,
      entries,
      exit: { time: r.exit.time, price: exitPrice },
      ...(risk === undefined ? {} : { risk }),
      ...(unit === undefined ? {} : { unit }),
    },
  };
}

/** 足の値と約定の価格のずれ（約定 1 つごと。時刻の順。shift = 足の値に足す価格） */
export interface PriceShift {
  readonly time: number;
  readonly shift: number;
}

/** 最大の含み損・含み益の 1 つ（move = 価格 × 数量） */
export interface OpenPnlPeak {
  readonly move: number;
  /** その足の始まり・約定の時刻（同じ値なら早いほう） */
  readonly time: number;
  /** 約定の時刻を含む足も入れたときの、あり得た最大 */
  readonly possible: number;
  /** 足の値のずれを直さないときの値 */
  readonly raw: number;
  readonly approx: boolean;
}

export type OpenPnl =
  | {
      readonly ok: true;
      readonly loss: OpenPnlPeak;
      readonly profit: OpenPnlPeak;
      /** 決済の値動き */
      readonly exit: number;
      readonly shifts: readonly PriceShift[];
    }
  | { readonly ok: false; readonly reason: OpenPnlBarsReason };

/** おおよその境（R。R の表示の 1 目盛り）と、R の無い取引の境（大きいほうの最大に対する割合） */
export const APPROX_R = 0.1;
export const APPROX_SHARE = 0.1;
/** これより離れた約定は、足の値と比べられない（価格に対する割合。当時のチャートの FAR_PRICE と同じ） */
export const FAR_SHIFT = 0.05;

type Entries = OpenPnlTrade['entries'];

/** 値動き Σ s(p − イン_i) × 数量_i */
function moveAt(side: Side, held: Entries, price: number): number {
  const s = signOf(side);
  return held.reduce((sum, e) => sum + s * (price - e.price) * e.quantity, 0);
}

/** その時刻以前に始まった最も遅い足（無ければ -1） */
function indexAt(bars: readonly PnlBar[], time: number): number {
  let lo = -1;
  let hi = bars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((bars[mid] as PnlBar).time <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const nearestGap = (b: PnlBar, price: number): number =>
  price > b.high ? price - b.high : price < b.low ? price - b.low : 0;

/** 約定ごとのずれ（その時刻に足の無い約定は除く） */
export function shiftsOf(
  t: OpenPnlTrade,
  bars: readonly PnlBar[],
  barMs: number,
): readonly PriceShift[] {
  return [...t.entries, t.exit].flatMap(({ time, price }) => {
    const b = bars[indexAt(bars, time)];
    return b && time < b.time + barMs ? [{ time, shift: nearestGap(b, price) }] : [];
  });
}

/** その時刻のずれ（約定と約定の間は線形・外側は端の値） */
export function shiftAt(shifts: readonly PriceShift[], time: number): number {
  let prev: PriceShift | undefined;
  for (const s of shifts) {
    if (s.time >= time) {
      if (!prev || s.time === time) return s.shift;
      return prev.shift + ((s.shift - prev.shift) * (time - prev.time)) / (s.time - prev.time);
    }
    prev = s;
  }
  return prev?.shift ?? 0;
}

/** 保有の始まり（最初のエントリー）と終わり（決済）の時刻 */
export interface Hold {
  readonly entry: number;
  readonly exit: number;
}

/** 足が、最初のエントリーから決済までを含むか */
export function coversHold(hold: Hold, bars: readonly PnlBar[], barMs: number): boolean {
  const first = bars[0];
  const last = bars[bars.length - 1];
  return (
    first !== undefined &&
    last !== undefined &&
    first.time <= hold.entry &&
    hold.exit < last.time + barMs
  );
}

interface Best {
  move: number;
  time: number;
}

/** 最大の含み損と含み益（proxy = 取引した物と物差しの違う値で描いた足） */
export function openPnl(
  t: OpenPnlTrade,
  bars: readonly PnlBar[],
  barMs: number,
  proxy = false,
): OpenPnl {
  const entry = t.entries[0];
  if (!entry || !coversHold({ entry: entry.time, exit: t.exit.time }, bars, barMs))
    return { ok: false, reason: 'notCovered' };
  const shifts = shiftsOf(t, bars, barMs);
  const fills = [...t.entries, t.exit];
  // ずれは近い端との差なので、価格に対する割合で見る
  if (shifts.some((s) => fills.some((f) => f.time === s.time && isFar(s.shift, f.price))))
    return { ok: false, reason: 'farPrice' };

  const from = Math.max(0, indexAt(bars, entry.time));
  const to = indexAt(bars, t.exit.time);
  const isWhole = (b: PnlBar) =>
    b.time > entry.time &&
    b.time + barMs <= t.exit.time &&
    fills.every((f) => f.time < b.time || f.time >= b.time + barMs);
  if (!bars.slice(from, to + 1).some(isWhole)) return { ok: false, reason: 'tooShort' };

  /** 直したずれで、確かな最大と、混ざる足も入れた最大 */
  const scan = (use: readonly PriceShift[]) => {
    const start = { move: 0, time: entry.time };
    const loss: Best = { ...start };
    const profit: Best = { ...start };
    let lossMay = 0;
    let profitMay = 0;
    const known = (move: number, time: number) => {
      if (move < loss.move) Object.assign(loss, { move, time });
      if (move > profit.move) Object.assign(profit, { move, time });
    };
    for (let i = from; i <= to; i++) {
      const b = bars[i] as PnlBar;
      const end = b.time + barMs;
      const d = shiftAt(use, b.time + barMs / 2);
      const before = t.entries.filter((e) => e.time < b.time);
      const inside = t.entries.filter((e) => e.time >= b.time && e.time < end);
      // この足の間にあり得た建玉（追加の前から、1 つずつ足した後まで）
      const states = [before, ...inside.map((_, k) => [...before, ...inside.slice(0, k + 1)])];
      const held = states.filter((s) => s.length > 0);
      const [bad, good] = t.side === 'L' ? [b.low, b.high] : [b.high, b.low];
      const worst = held.map((s) => moveAt(t.side, s, bad + d));
      const best = held.map((s) => moveAt(t.side, s, good + d));
      lossMay = Math.min(lossMay, ...worst);
      profitMay = Math.max(profitMay, ...best);
      // エントリー・決済を含む足は、いつの値か分からない。追加だけの足は、どちらの建玉でも出ていた分が確か
      if (before.length === 0 || t.exit.time < end) continue;
      known(Math.max(...worst), b.time);
      known(Math.min(...best), b.time);
    }
    // 値の分かっている点: 追加の直前（その価格で、前の建玉）と決済
    t.entries.forEach((e, k) => {
      if (k > 0) known(moveAt(t.side, t.entries.slice(0, k), e.price), e.time);
    });
    const exit = moveAt(t.side, t.entries, t.exit.price);
    known(exit, t.exit.time);
    return {
      loss,
      profit,
      exit,
      lossMay: Math.min(lossMay, loss.move),
      profitMay: Math.max(profitMay, profit.move),
    };
  };

  const fixed = scan(shifts);
  const plain = scan([]);
  const limit =
    t.risk !== undefined
      ? APPROX_R * t.risk
      : APPROX_SHARE * Math.max(-fixed.loss.move, fixed.profit.move);
  const peak = (at: Best, possible: number, raw: number): OpenPnlPeak => {
    const gap = Math.max(Math.abs(at.move - possible), Math.abs(at.move - raw));
    return {
      ...at,
      possible,
      raw,
      approx: proxy || (gap > 0 && gap >= limit * (1 - 1e-9)),
    };
  };
  return {
    ok: true,
    loss: peak(fixed.loss, fixed.lossMay, plain.loss.move),
    profit: peak(fixed.profit, fixed.profitMay, plain.profit.move),
    exit: fixed.exit,
    shifts,
  };
}

const isFar = (shift: number, price: number) => Math.abs(shift) > Math.abs(price) * FAR_SHIFT;

/** 足 1 本の含み損益（値動き。range = 丸ごと保有した足の幅） */
export interface OpenPnlPoint {
  readonly close: number;
  readonly range: { readonly lo: number; readonly hi: number } | null;
}

/**
 * 見ている足ごとの含み損益（保有していない足は null）。close = 足の終わりの値で、決済の足は決済の値。幅は丸ごと保有した足だけ
 */
export function openPnlLine(
  t: OpenPnlTrade,
  bars: readonly PnlBar[],
  barMs: number,
  shifts: readonly PriceShift[],
): readonly (OpenPnlPoint | null)[] {
  const entry = t.entries[0];
  const last = indexAt(bars, t.exit.time);
  return bars.map((b, i) => {
    const end = b.time + barMs;
    if (!entry || end <= entry.time || i > last) return null;
    // 決済の値にするのは、決済の時刻を含む足だけ（保有の長い取引の短い時間足は、決済の前で切れている）
    if (i === last && t.exit.time < end)
      return { close: moveAt(t.side, t.entries, t.exit.price), range: null };
    const held = t.entries.filter((e) => e.time < end);
    const close = moveAt(t.side, held, b.close + shiftAt(shifts, Math.min(end, t.exit.time)));
    const whole = b.time > entry.time && held.every((e) => e.time < b.time);
    if (!whole) return { close, range: null };
    const d = shiftAt(shifts, b.time + barMs / 2);
    const [x, y] = [moveAt(t.side, held, b.low + d), moveAt(t.side, held, b.high + d)];
    return { close, range: { lo: Math.min(x, y), hi: Math.max(x, y) } };
  });
}
