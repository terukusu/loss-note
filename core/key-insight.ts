// 期間の取引のうち、規律コストが集まっている所を 1 つ選ぶ（#502・設計書 C158）。副作用の無い純関数。
// 1. 条件（心理・連勝の後・入った時間帯・曜日・保有時間・L/S・銘柄）: 判定の出た取引が 5 件以上・対象の半分以下で、規律コストの 6 割以上を
//    占め、余計に失った取引が 3 件以上ある条件のうち、コストの割合と件数の割合の差がいちばん大きいもの（1 件の大きな負けだけで選ばない）
// 2. 無ければ崩れ方: 余計に失った取引が 2 件以上ある崩れ方のうち、規律コストがいちばん大きいもの
// 3. 規律コストが 1R 未満・どちらも無ければ null（画面は何も出さない）
import { CALM, EMOTION_TAG_IDS, type EmotionTagId } from './emotion-tags';
import { type GroupedInstrument, groupByInstrument, UNKNOWN_GROUP_KEY } from './instrument-group';
import {
  afterWinStreak,
  BREACH_KINDS,
  type BreachKind,
  MIN_JUDGED_FOR_RATE,
  plannedROf,
  type ReviewItem,
  reviewPeriod,
} from './review';
import {
  type CutItem,
  HOLD_KEYS,
  HOUR_KEYS,
  type HoldKey,
  type HourKey,
  holdKeyOf,
  hourKeyOf,
  SIDE_KEYS,
  WEEKDAY_KEYS,
  type WeekdayKey,
  weekdayKeyOf,
} from './review-cuts';
import type { Side } from './trade';

export const MIN_TOTAL_COST = 1;
export const MIN_COST_SHARE = 0.6;
export const MAX_COUNT_SHARE = 0.5;
export const MIN_COSTLY_IN_PATTERN = 3;
export const MIN_COSTLY_IN_REASON = 2;

export type KeyPattern =
  | { readonly kind: 'emotion'; readonly id: EmotionTagId }
  | { readonly kind: 'winStreak' }
  | { readonly kind: 'hour'; readonly id: HourKey }
  | { readonly kind: 'weekday'; readonly id: WeekdayKey }
  | { readonly kind: 'hold'; readonly id: HoldKey }
  | { readonly kind: 'side'; readonly id: Side }
  | { readonly kind: 'instrument'; readonly id: string; readonly label: string };

export interface KeyInsight {
  readonly pattern: KeyPattern | { readonly kind: 'reason'; readonly id: BreachKind };
  /** 判定の出た件数と、対象の判定の出た件数 */
  readonly count: number;
  readonly total: number;
  /** その条件の規律コストと、期間の規律コスト（マイナスの R） */
  readonly cost: number;
  readonly totalCost: number;
}

function costly(items: readonly ReviewItem[]): number {
  return items.filter((i) => {
    if (i.grade === null || i.r === undefined || !Number.isFinite(i.r)) return false;
    return i.r - plannedROf(i.grade, i.r) < -1e-9;
  }).length;
}

export function keyInsightOf(
  items: readonly CutItem[],
  opts: {
    readonly includeImports: boolean;
    readonly instruments?: readonly GroupedInstrument[];
  },
): KeyInsight | null {
  const target = opts.includeImports ? items : items.filter((i) => !i.imported);
  const all = { includeImports: true };
  const whole = reviewPeriod(target, all);
  if (whole.cost > -MIN_TOTAL_COST + 1e-9) return null;

  const streak = afterWinStreak(target, all);
  const where = (pattern: KeyPattern, test: (i: CutItem) => boolean) => ({
    pattern,
    items: target.filter(test),
  });
  const candidates = [
    ...EMOTION_TAG_IDS.filter((id) => id !== CALM).map((id) =>
      where({ kind: 'emotion', id }, (i) => i.emotions?.includes(id) === true),
    ),
    where({ kind: 'winStreak' }, (i) => streak.has(i.id)),
    ...HOUR_KEYS.map((id) => where({ kind: 'hour', id }, (i) => hourKeyOf(i) === id)),
    ...WEEKDAY_KEYS.map((id) => where({ kind: 'weekday', id }, (i) => weekdayKeyOf(i) === id)),
    ...HOLD_KEYS.map((id) => where({ kind: 'hold', id }, (i) => holdKeyOf(i) === id)),
    ...SIDE_KEYS.map((id) => where({ kind: 'side', id }, (i) => i.side === id)),
    ...groupByInstrument(target, (i) => i.instrumentId ?? '', opts.instruments ?? [])
      .filter((g) => g.key !== UNKNOWN_GROUP_KEY)
      .map((g) => ({
        pattern: {
          kind: 'instrument',
          id: g.items[0]?.instrumentId ?? '',
          label: g.label,
        } as KeyPattern,
        items: g.items,
      })),
  ];
  let best: KeyInsight | null = null;
  let lift = 0;
  for (const c of candidates) {
    const v = reviewPeriod(c.items, all);
    const part = v.judged / whole.judged;
    const share = v.cost / whole.cost;
    if (v.judged < MIN_JUDGED_FOR_RATE || part > MAX_COUNT_SHARE) continue;
    if (share < MIN_COST_SHARE - 1e-9 || costly(c.items) < MIN_COSTLY_IN_PATTERN) continue;
    if (share - part > lift + 1e-9) {
      lift = share - part;
      best = {
        pattern: c.pattern,
        count: v.judged,
        total: whole.judged,
        cost: v.cost,
        totalCost: whole.cost,
      };
    }
  }
  if (best) return best;

  for (const id of BREACH_KINDS) {
    const own = target.filter((i) => i.reasons?.includes(id) === true);
    if (costly(own) < MIN_COSTLY_IN_REASON) continue;
    const v = reviewPeriod(own, all);
    if (best === null || v.cost < best.cost - 1e-9)
      best = {
        pattern: { kind: 'reason', id },
        count: v.judged,
        total: whole.judged,
        cost: v.cost,
        totalCost: whole.cost,
      };
  }
  return best;
}
