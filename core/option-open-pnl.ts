// オプションのポジションの保有中の含み損益（Issue #445・設計書 C138・ADR-0041）の純関数。1 時間ごとの気配の仲値（API の
// option-prices）と足の約定から、ポジションの最大の含み損・含み益と、見ている足ごとの値を出す。判定・R・集計には使わない。保存しない。
// - ある時刻の値 = Σ 足の sign × (仲値 − 建値) × 枚数 × 乗数 × 為替。建てる前の足は 0、決済した足は決済の値で固定、満期で消えた足は
//   SQ の 9 時に決済値で終わる。決済の値はポジションの損益（手数料を除く = R の分子と同じ）
// - 気配は 1 時間に 1 つ（その時間の最後）。足どうしは同じ 1 時間の中で合わせる。使うのは、建っている足すべての気配がそろった時間だけ
// - 気配が足りないまま小さい含み損を出さない: 足ごと・ポジション全体のどちらかで、気配のあった時間が 8 割に満たなければ計算しない。
//   分母は、行使価格によらず気配を見ていた時間と、気配を見ていない立会の時間（sessionHours）
// - 買い手のいない時間（仲値なし）は、直前の仲値がごく小さい足だけ、含み損を小さく見せない値で数える（THIN_MID）
// - 1 時間ごとの値なので、時間の途中の値は入らない = 最大はいつもおおよそ。時ちょうどをまたがない足の、途中の含み損も入らない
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
/** 気配が要る時間のうち、気配のあった時間の割合の下限（足ごと・ポジション全体） */
export const MIN_COVERAGE = 0.8;
/**
 * 買い手のいない時間に、値がほぼ無いとみなせる直前の仲値の上限（円）。満期に近い保護の買いは買い気配が消えるのがふつうで、これを
 * 「気配なし」にするとスプレッドが丸ごと出なくなる。10 円は乗数 1,000 で 1 枚 1 万円 = 0 との差が小さい所まで
 */
export const THIN_MID = 10;

export interface PositionLeg {
  readonly id: string;
  readonly month: string;
  /** sign × 枚数 */
  readonly size: number;
  readonly open: { readonly time: number; readonly price: number };
  readonly close: { readonly time: number; readonly price: number };
  /** 満期で消えた（決済値 0） */
  readonly expired: boolean;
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

/** 足 1 本の気配（1 時間に 1 つ。time = その時間の最後に気配を見た時刻・時刻の順。mid が null = 見ていたが買い手がいない） */
export interface LegQuotes {
  readonly id: string;
  readonly points: readonly { readonly time: number; readonly mid: number | null }[];
}

export interface OptionQuotes {
  /** 行使価格によらず、気配を見ていた時間（1 時間に 1 つ。その時間の最後の時刻・時刻の順） */
  readonly times: readonly number[];
  readonly legs: readonly LegQuotes[];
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
      expired: l.exit.kind === 'expired' && l.exit.price === 0,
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
  /** この値で線をつないでよい終わり（次の 1 時間の終わり） */
  readonly until: number;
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
const hourOf = (time: number) => Math.floor(time / HOUR_MS);

/**
 * 足 1 本の、1 時間ごとの値段（price なし = 気配なし）。仲値の無い時間は、直前の仲値がごく小さい足だけ数える: 買いの足は 0（含み損を
 * 大きく数える側）、売りの足は直前の値のまま（含み益を大きく見せない）。売り手のほうが消えた急騰でも仲値は無くなるので、売りの足は
 * 次に分かる仲値もごく小さいときだけ（満期で消えた足は、最後の気配の次を 0 とみなす）
 */
function hourly(l: PositionLeg, points: LegQuotes['points']) {
  const isThin = (mid: number | undefined): mid is number => mid !== undefined && mid <= THIN_MID;
  const next: (number | undefined)[] = [];
  let ahead = l.expired ? 0 : undefined;
  for (let i = points.length - 1; i >= 0; i--) {
    next[i] = ahead;
    ahead = points[i]?.mid ?? ahead;
  }
  let last: number | undefined;
  return new Map(
    points.map(({ time, mid }, i) => {
      if (mid !== null) last = mid;
      const thin = !isThin(last) ? undefined : l.size > 0 ? 0 : isThin(next[i]) ? last : undefined;
      return [hourOf(time), { time, price: mid ?? thin }] as const;
    }),
  );
}

/** 時間（エポックからの通し）→ 取引日の通し番号。日本時間の 8 時台〜翌朝 6 時台が 1 日 */
const sessionDay = (hour: number) => Math.floor((hour + 9 - 7) / 24);

/** 立会の 1 時間か（取引日が平日の、7 時台のほか。年末年始 12/31〜1/3 は休み。ほかの休みの日は見分けない） */
function isSession(hour: number): boolean {
  const day = sessionDay(hour);
  const weekday = (day + 4) % 7; // 1970-01-01 は木曜。0 = 日曜
  // いちばん近い元日からの日数（−1 = 12/31）
  const newYear = Date.UTC(1970 + Math.round(day / 365.2425), 0, 1) / (24 * HOUR_MS);
  const isYearEnd = day - newYear >= -1 && day - newYear <= 2;
  return (hour + 9) % 24 !== 7 && weekday >= 1 && weekday <= 5 && !isYearEnd;
}

/**
 * 保有の間の立会の時間のうち、行使価格によらず気配を 1 つも見ていない時間（表の更新が決済に追い付いていない・途中で止まっていた）。
 * 1 時間も気配の無い取引日は、休みの日かもしれないので 1 日だけ除く。約定のあった日は休みではないので除かない
 */
export function missedHours(p: OptionPosition, times: readonly number[]): number[] {
  // 最後の立会は SQ の前の日の 16 時まで（SQ の 9 時の 17 時間前）
  const until = Math.min(
    p.exit,
    Math.max(...p.legs.map((l) => sqOpenOf(l.month) ?? 0)) - 17 * HOUR_MS,
  );
  const seen = new Set(times.map(hourOf));
  const missed: number[] = [];
  for (let h = hourOf(p.entry); (h + 1) * HOUR_MS <= until; h++)
    if (!seen.has(h) && isSession(h)) missed.push(h);
  const active = new Set(
    [
      ...seen,
      ...p.legs.flatMap((l) => [l.open.time, ...(l.expired ? [] : [l.close.time])]).map(hourOf),
    ].map(sessionDay),
  );
  const holiday = missed.map(sessionDay).find((day) => !active.has(day));
  return missed.filter((h) => sessionDay(h) !== holiday);
}

export function optionOpenPnl(p: OptionPosition, { times, legs }: OptionQuotes): OptionOpenPnl {
  if (times.length === 0) return { ok: false, reason: 'noQuotes' };
  const rows = p.legs.map((l) => ({
    ...l,
    quotes: hourly(l, legs.find((q) => q.id === l.id)?.points ?? []),
  }));
  /** 時間ごとの、足の様子（その足の気配の時刻で、建っているかを決める）。気配を見ていない時間は、どの足も気配なし */
  const hours = [...times, ...missedHours(p, times).map((h) => (h + 1) * HOUR_MS - 1)]
    .sort((a, b) => a - b)
    .map((market) =>
      rows.map((l) => {
        const q = l.quotes.get(hourOf(market));
        const time = q?.time ?? market;
        return { l, time, open: isOpen(l, time), price: q?.price };
      }),
    )
    .filter((states) => states.some((x) => x.open));
  const need = rows.map((_, i) => hours.filter((states) => states[i]?.open));
  // 限月が 2 つのとき、片方の限月だけ表に無い
  const months = new Set(p.legs.map((l) => l.month));
  if (months.size > 1) {
    for (const month of months) {
      const own = rows.map((l, i) => ({ l, i })).filter(({ l }) => l.month === month);
      if (own.some(({ i }) => need[i]?.length) && own.every(({ l }) => l.quotes.size === 0))
        return { ok: false, reason: 'noQuotes' };
    }
  }
  const quoted = hours.filter((states) => states.every((x) => !x.open || x.price !== undefined));
  const thin = need.some(
    (own, i) => own.filter((x) => x[i]?.price !== undefined).length < MIN_COVERAGE * own.length,
  );
  if (quoted.length === 0 || thin || quoted.length < MIN_COVERAGE * hours.length)
    return { ok: false, reason: 'fewQuotes' };

  const inHour = quoted.map((states): PositionPoint => {
    let sum = 0;
    for (const { l, time, open, price } of states) {
      if (time <= l.open.time) continue;
      sum += l.size * ((open ? (price as number) : l.close.price) - l.open.price);
    }
    const time = Math.max(...states.flatMap((x) => (x.open ? [x.time] : [])));
    return { time, money: sum * p.unit, until: (hourOf(time) + 2) * HOUR_MS };
  });
  // 決済した時刻に建っている足がほかに無ければ、気配が無くても値が分かる
  const settled = [...new Set(p.legs.map((l) => l.close.time))]
    .filter((time) => time < p.exit && !p.legs.some((l) => isOpen(l, time)))
    .map((time): PositionPoint => {
      const done = p.legs.filter((l) => l.close.time <= time);
      const sum = done.reduce((a, l) => a + l.size * (l.close.price - l.open.price), 0);
      return { time, money: sum * p.unit, until: time + HOUR_MS };
    });
  const points = [...inHour, ...settled].sort((x, y) => x.time - y.time);

  const known = [{ time: p.entry, money: 0 }, ...points, { time: p.exit, money: p.net }];
  /** 同じ値なら早いほう */
  const peak = (sign: 1 | -1): OpenPnlPeak => {
    const at = known.reduce((best, x) => (sign * x.money > sign * best.money ? x : best));
    return { move: at.money, time: at.time, possible: at.money, raw: at.money, approx: true };
  };
  return { ok: true, points, loss: peak(-1), profit: peak(1), exit: p.net };
}

/**
 * 見ている足ごとの値。決済を含む足は決済の値、ほかは足の終わりまでの直近の気配（次の 1 時間の終わりまで来たら使わない =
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
    if (!last || (last.time <= time && end >= last.until)) return null;
    const inside: number[] = [];
    for (let i = next - 1; i >= 0 && (points[i] as PositionPoint).time > time; i--)
      inside.push((points[i] as PositionPoint).money);
    return {
      close: last.money,
      range: inside.length < 2 ? null : { lo: Math.min(...inside), hi: Math.max(...inside) },
    };
  });
}
