// 期間の成績を、入った時間帯・入った曜日・保有時間・L/S で分けて比べる（Issue #500・設計書 C155）。
// 判定・R は記録・一覧と同じ計算の結果を受けるだけで、ここでは分けて数える。通信・DOM・時刻（今）に触れず、入力を変えない。
// - 対象 = 期間の集計と同じ（取り込みは既定で外す）。1 件は 1 つの切り口でちょうど 1 行か「不明」に入る
// - 時間帯・曜日は日本時間の最初のエントリー。時刻が無い（日付だけ）取引は時間帯・保有時間で不明、曜日は日付から出す
// - 成績は R（資金・数量によらず比べられる）。1 件あたりの平均 R は、R の出た取引が 5 件以上の行だけ（6.1 と同じ境）
import { jstDayIndex } from './contract-month';
import { dayEndOf } from './date-only';
import { TOL } from './numeric';
import { MIN_JUDGED_FOR_RATE, type PeriodReview, type ReviewItem, reviewPeriod } from './review';
import type { Side } from './trade';

export interface CutItem extends ReviewItem {
  /** 最初のエントリーの時刻（日付だけ・無いときは省く） */
  readonly entryTime?: number;
  /** 日付だけのエントリーの日（YYYY-MM-DD） */
  readonly entryDay?: string;
  /** 決済が日付だけか（保有時間を出さない） */
  readonly exitDateOnly?: boolean;
  readonly side?: Side;
}

export const HOUR_KEYS = ['h00', 'h04', 'h08', 'h12', 'h16', 'h20'] as const;
export const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export const HOLD_KEYS = ['under1h', 'under4h', 'under1d', 'under5d', 'over5d'] as const;
export const SIDE_KEYS = ['L', 'S'] as const;
export type HourKey = (typeof HOUR_KEYS)[number];
export type WeekdayKey = (typeof WEEKDAY_KEYS)[number];
export type HoldKey = (typeof HOLD_KEYS)[number];

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const JST_MS = 9 * HOUR_MS;

/** 入った時間帯（日本時間・4 時間ごと） */
export function hourKeyOf(i: CutItem): HourKey | undefined {
  if (i.entryTime === undefined) return undefined;
  const inDay = (((i.entryTime + JST_MS) % DAY_MS) + DAY_MS) % DAY_MS;
  return HOUR_KEYS[Math.floor(inDay / (4 * HOUR_MS))];
}

/** 入った曜日（日本時間の暦日） */
export function weekdayKeyOf(i: CutItem): WeekdayKey | undefined {
  const at = i.entryTime ?? (i.entryDay === undefined ? undefined : dayEndOf(i.entryDay));
  if (at === undefined) return undefined;
  // 1970-01-01 は木曜（月曜から 3 つ目）
  return WEEKDAY_KEYS[(((jstDayIndex(at) + 3) % 7) + 7) % 7];
}

/** 保有時間（最初のエントリー → 決済。境はちょうどなら長いほう） */
export function holdKeyOf(i: CutItem): HoldKey | undefined {
  if (i.entryTime === undefined || i.exitDateOnly === true) return undefined;
  const h = (i.exitTime - i.entryTime) / HOUR_MS;
  if (h < 0) return undefined;
  return h < 1
    ? 'under1h'
    : h < 4
      ? 'under4h'
      : h < 24
        ? 'under1d'
        : h < 120
          ? 'under5d'
          : 'over5d';
}

export interface CutRow<K extends string> {
  readonly key: K;
  readonly review: PeriodReview;
  /** R の出た件数 */
  readonly rCount: number;
  /** R がプラスの件数 */
  readonly wins: number;
  /** 1 件あたりの平均 R（R の出た件数が 5 件未満なら null = まだ言い切れない） */
  readonly avgR: number | null;
}

export interface Cut<K extends string> {
  /** 取引のある行だけ（決まった並び） */
  readonly rows: readonly CutRow<K>[];
  /** 時刻などが無く、どの行にも入らない件数 */
  readonly unknown: number;
}

export interface ReviewCuts {
  readonly total: number;
  readonly hour: Cut<HourKey>;
  readonly weekday: Cut<WeekdayKey>;
  readonly hold: Cut<HoldKey>;
  readonly side: Cut<Side>;
}

function cutBy<K extends string>(
  items: readonly CutItem[],
  keys: readonly K[],
  keyOf: (i: CutItem) => K | undefined,
): Cut<K> {
  const by = new Map<K, CutItem[]>();
  let unknown = 0;
  for (const i of items) {
    const k = keyOf(i);
    if (k === undefined) unknown += 1;
    else by.set(k, [...(by.get(k) ?? []), i]);
  }
  const rows = keys.flatMap((key) => {
    const mine = by.get(key);
    if (mine === undefined) return [];
    const review = reviewPeriod(mine, { includeImports: true });
    const rs = mine.flatMap((i) => (i.r !== undefined && Number.isFinite(i.r) ? [i.r] : []));
    return [
      {
        key,
        review,
        rCount: rs.length,
        wins: rs.filter((r) => r > TOL).length,
        avgR: rs.length < MIN_JUDGED_FOR_RATE ? null : rs.reduce((s, r) => s + r, 0) / rs.length,
      },
    ];
  });
  return { rows, unknown };
}

export function reviewCuts(
  items: readonly CutItem[],
  opts: { readonly includeImports: boolean },
): ReviewCuts {
  const target = opts.includeImports ? items : items.filter((i) => !i.imported);
  return {
    total: target.length,
    hour: cutBy(target, HOUR_KEYS, hourKeyOf),
    weekday: cutBy(target, WEEKDAY_KEYS, weekdayKeyOf),
    hold: cutBy(target, HOLD_KEYS, holdKeyOf),
    side: cutBy(target, SIDE_KEYS, (i) => i.side),
  };
}
