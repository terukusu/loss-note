// オプションのポジションの保有中の含み損益（Issue #445・設計書 C138・ADR-0041）の純関数。1 時間ごとの気配の仲値（API の
// option-prices）と足の約定から、ポジションの最大の含み損・含み益と、見ている足ごとの値を出す。判定・R・集計には使わない。保存しない。
// - ある時刻の値 = Σ 足の sign × (仲値 − 建値) × 枚数 × 乗数 × 為替。建てる前の足は 0、決済した足は決済の値で固定、満期で消えた足は
//   SQ の 9 時に決済値で終わる。決済の値はポジションの損益（手数料を除く = R の分子と同じ）
// - 使うのは、建っている足すべての気配がそろった時刻だけ。気配のある時刻の 8 割に満たなければ計算しない
// - 1 時間ごとの値なので、時間の途中の値は入らない = 最大はいつもおおよそ
// 値 = 口座の通貨、時刻 = エポックのミリ秒。丸めない。I/O・現在時刻・乱数なし
import { sqDateOf, sqOpenOf } from './contract-month';
import type { OpenPnlPeak, OpenPnlPoint } from './open-pnl';
import { legSign, optionOneR, positionNetYen } from './option';
import { factMoneyPerMove, factNetYen } from './pending-facts';
import { moneyPerMove } from './pnl';
import { isPendingReview, type StoredTrade, type TradeRecord, toTradeInput } from './record';

const HOUR_MS = 3_600_000;
/** 気配の表にある物（日経225 オプション）の乗数。ミニは表に無い */
const LARGE_MULTIPLIER = 1000;
/** 1 件の取引で読む限月の数（API の option_prices.MAX_MONTHS と同じ） */
const MAX_MONTHS = 2;
/** 気配のある時刻のうち、すべての足がそろった時刻の割合の下限 */
export const MIN_COVERAGE = 0.8;

export interface PositionLeg {
  readonly id: string;
  readonly month: string;
  /** sign × 枚数 */
  readonly size: number;
  readonly open: { readonly time: number; readonly price: number };
  readonly close: { readonly time: number; readonly price: number };
}

/** 計算に使うポジションの事実 */
export interface OptionPosition {
  readonly legs: readonly PositionLeg[];
  /** 最初に建てた時刻と、最後に決済した時刻 */
  readonly entry: number;
  readonly exit: number;
  /** 気配 1 × 1 枚あたりの口座の通貨の金額 */
  readonly unit: number;
  /** 決済の値（口座の通貨。手数料を除いた損益） */
  readonly net: number;
  /** 1R（口座の通貨）。1R の出ない取引・振り返り待ちは無し */
  readonly risk?: number;
}

/** 記録だけで分かる理由 */
export type PositionReason =
  | 'entryTime'
  | 'exitTime'
  | 'mini'
  | 'manyMonths'
  | 'noFx'
  | 'shortHours'
  | 'noQuotes';
/** 気配を読んで分かる理由（noQuotes = その限月の気配が 1 つも無い・fewQuotes = そろわない時間が多い） */
export type QuotesReason = 'noQuotes' | 'fewQuotes';

/** 足 1 本の気配（time = その値が分かる時刻 = 1 時間の終わり。時刻の順） */
export interface LegQuotes {
  readonly id: string;
  readonly points: readonly { readonly time: number; readonly mid: number }[];
}

/** 月次の限月の SQ の日の形（YYYY-MM-DD）は月次と同じ。ほかの日は週次で、気配の表に無い */
const isMonthly = (month: string): boolean =>
  sqDateOf(month)?.day === sqDateOf(month.slice(0, 7))?.day;

/** 保存した取引 → 計算に使う事実。足を持たない取引は null */
export function optionPositionOf(
  t: Pick<StoredTrade, 'record' | 'snapshot'>,
):
  | { readonly ok: true; readonly position: OptionPosition }
  | { readonly ok: false; readonly reason: PositionReason }
  | null {
  const { record: r, snapshot } = t;
  if (r.legs === undefined || r.legs.length === 0) return null;
  const no = (reason: PositionReason) => ({ ok: false, reason }) as const;
  if (snapshot.instrument.multiplier !== LARGE_MULTIPLIER) return no('mini');
  const legs: PositionLeg[] = [];
  for (const l of r.legs) {
    if (!isMonthly(l.contractMonth)) return no('noQuotes');
    if (l.entry.time === undefined) return no('entryTime');
    const closed = l.exit.kind === 'expired' ? sqOpenOf(l.contractMonth) : l.exit.time;
    if (closed === undefined) return no('exitTime');
    legs.push({
      id: l.id,
      month: l.contractMonth.slice(0, 7),
      size: legSign(l) * l.quantity,
      open: { time: l.entry.time, price: l.entry.price },
      close: { time: closed, price: l.exit.price },
    });
  }
  if (new Set(legs.map((l) => l.month)).size > MAX_MONTHS) return no('manyMonths');
  const pending = isPendingReview(r);
  const input = pending ? undefined : toTradeInput({ record: r as TradeRecord, snapshot });
  const unit = input ? moneyPerMove(input) : factMoneyPerMove(t);
  const net = input ? positionNetYen(input) : factNetYen(t);
  if (unit === undefined || net === undefined) return no('noFx');
  const entry = Math.min(...legs.map((l) => l.open.time));
  const exit = Math.max(...legs.map((l) => l.close.time));
  // 保有の間に時ちょうどが 1 つも無ければ、使える気配が無い
  if ((Math.floor(entry / HOUR_MS) + 1) * HOUR_MS >= exit) return no('shortHours');
  const risk = input && optionOneR(input)?.value;
  return {
    ok: true,
    position: { legs, entry, exit, unit, net, ...(risk === undefined ? {} : { risk }) },
  };
}

/** ある時刻のポジションの値（口座の通貨） */
export interface PositionPoint {
  readonly time: number;
  readonly money: number;
}

export type OptionOpenPnl =
  | {
      readonly ok: true;
      /** 値の分かる時刻の値（時刻の順。建てた後〜決済の前） */
      readonly points: readonly PositionPoint[];
      /** move = 口座の通貨 */
      readonly loss: OpenPnlPeak;
      readonly profit: OpenPnlPeak;
      readonly exit: number;
    }
  | { readonly ok: false; readonly reason: QuotesReason };

/** 気配が要る時刻か（建てた後・決済の前） */
const isOpen = (l: PositionLeg, time: number) => l.open.time < time && time < l.close.time;

export function optionOpenPnl(p: OptionPosition, quotes: readonly LegQuotes[]): OptionOpenPnl {
  const byLeg = new Map(quotes.map((q) => [q.id, new Map(q.points.map((x) => [x.time, x.mid]))]));
  /** 足 → 建っている間の気配の時刻 */
  const seen = p.legs.map((l) =>
    [...(byLeg.get(l.id)?.keys() ?? [])].filter((time) => isOpen(l, time)),
  );
  for (const month of new Set(p.legs.map((l) => l.month))) {
    if (p.legs.every((l, i) => l.month !== month || seen[i]?.length === 0))
      return { ok: false, reason: 'noQuotes' };
  }
  const times = [...new Set(seen.flat())].sort((a, b) => a - b);
  const at = (time: number): PositionPoint[] => {
    let sum = 0;
    for (const l of p.legs) {
      if (time <= l.open.time) continue;
      const price = time >= l.close.time ? l.close.price : byLeg.get(l.id)?.get(time);
      if (price === undefined) return [];
      sum += l.size * (price - l.open.price);
    }
    return [{ time, money: sum * p.unit }];
  };
  const quoted = times.flatMap(at);
  if (quoted.length < MIN_COVERAGE * times.length) return { ok: false, reason: 'fewQuotes' };
  // 決済した時刻に建っている足がほかに無ければ、気配が無くても値が分かる
  const settled = [...new Set(p.legs.map((l) => l.close.time))].filter(
    (time) => time < p.exit && !times.includes(time) && !p.legs.some((l) => isOpen(l, time)),
  );
  const points = [...quoted, ...settled.flatMap(at)].sort((x, y) => x.time - y.time);

  const known = [{ time: p.entry, money: 0 }, ...points, { time: p.exit, money: p.net }];
  /** 同じ値なら早いほう */
  const peak = (sign: 1 | -1): OpenPnlPeak => {
    const at = known.reduce((best, x) => (sign * x.money > sign * best.money ? x : best));
    return { move: at.money, time: at.time, possible: at.money, raw: at.money, approx: true };
  };
  return { ok: true, points, loss: peak(-1), profit: peak(1), exit: p.net };
}

/**
 * 見ている足ごとの値。決済を含む足は決済の値、ほかは足の終わりまでの直近の気配（足の長さか 1 時間より古い値は使わない =
 * 気配の無い所は null）。幅は、足の中に気配が 2 つ以上あるときだけ
 */
export function optionOpenPnlLine(
  p: OptionPosition,
  points: readonly PositionPoint[],
  bars: readonly { readonly time: number }[],
  barMs: number,
): readonly (OpenPnlPoint | null)[] {
  let next = 0; // bar の終わりまでの気配の数（足は時刻の順）
  return bars.map(({ time }) => {
    const end = time + barMs;
    while (next < points.length && (points[next] as PositionPoint).time <= end) next++;
    if (end <= p.entry || time > p.exit) return null;
    if (p.exit < end) return { close: p.net, range: null };
    const last = points[next - 1];
    if (!last || last.time <= end - Math.max(HOUR_MS, barMs)) return null;
    const inside: number[] = [];
    for (let i = next - 1; i >= 0 && (points[i] as PositionPoint).time > time; i--)
      inside.push((points[i] as PositionPoint).money);
    return {
      close: last.money,
      range: inside.length < 2 ? null : { lo: Math.min(...inside), hi: Math.max(...inside) },
    };
  });
}
