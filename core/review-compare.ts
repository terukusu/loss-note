// 2 つの期間の規律の比べ（#501・設計書 C157）。「先月より良くなったか」に、計算した差で答える。
// - 比べる値はどれも大きいほど良い向き（規律コスト・負けの平均はマイナスの R）。件数の違う期間どうしを比べるので、合計でなく率と
//   1 件あたりの値にする。どちらかの期間で出せない値（5 件未満など）は差を出さない（null）
// - 良くなったか（discipline）は規律の 2 つ = 計画どおり率と 1 件あたりの規律コストだけで決める。成績（期待値・PF）は運が混ざるので
//   差だけを返し、良し悪しの決め手にしない
// - clear = 計画どおり率の差が、たまたまの範囲（2 つの割合の差の 95%）を超えるか。false なら「まだ言い切れない」
// 副作用の無い純関数（DOM・通信・時刻を持たない）
import {
  MIN_JUDGED_FOR_RATE,
  type PeriodReview,
  plannedROf,
  type ReviewItem,
  reviewPeriod,
} from './review';
import { type MetricItem, reviewMetrics } from './review-metrics';

export const COMPARE_KEYS = ['planRate', 'costPerTrade', 'avgLoss', 'expectancy', 'pf'] as const;
export type CompareKey = (typeof COMPARE_KEYS)[number];
export type CompareValues = Readonly<Record<CompareKey, number | null>>;
export type Discipline = 'better' | 'worse' | 'mixed' | 'same' | 'not_enough';

export interface ComparedPeriod {
  readonly review: PeriodReview;
  readonly values: CompareValues;
}
export interface PeriodComparison {
  readonly before: ComparedPeriod;
  readonly after: ComparedPeriod;
  readonly discipline: Discipline;
  readonly clear: boolean;
}

/** 差を同じとみなす幅（計画どおり率は 1 ポイント・R は 0.05。画面の丸めで見えない差を良し悪しにしない） */
const SAME: Readonly<Record<'planRate' | 'costPerTrade', number>> = {
  planRate: 0.01,
  costPerTrade: 0.05,
};

function valuesOf(v: PeriodReview, items: readonly MetricItem[], includeImports: boolean) {
  const m = reviewMetrics(items, { includeImports });
  return {
    planRate: v.rate,
    costPerTrade: v.curve.length < MIN_JUDGED_FOR_RATE ? null : v.cost / v.curve.length,
    avgLoss: v.loss.count < MIN_JUDGED_FOR_RATE ? null : v.loss.r / v.loss.count,
    expectancy: m.enough ? m.actual.expectancy : null,
    pf: m.enough ? m.actual.pf : null,
  };
}

/** 2 つの割合の差がたまたまの範囲（両側 5%）を超えるか（合わせた割合の標準誤差で割った値が 1.96 以上） */
export function rateChangeClear(a: PeriodReview, b: PeriodReview): boolean {
  if (a.rate === null || b.rate === null) return false;
  const p = (a.planned + b.planned) / (a.judged + b.judged);
  const se = Math.sqrt(p * (1 - p) * (1 / a.judged + 1 / b.judged));
  return se > 0 && Math.abs(b.rate - a.rate) / se >= 1.96;
}

function trend(a: number, b: number, same: number): -1 | 0 | 1 {
  const d = b - a;
  return Math.abs(d) < same - 1e-9 ? 0 : d > 0 ? 1 : -1;
}

function disciplineOf(a: CompareValues, b: CompareValues): Discipline {
  if (a.planRate === null || b.planRate === null) return 'not_enough';
  const ts = [trend(a.planRate, b.planRate, SAME.planRate)];
  if (a.costPerTrade !== null && b.costPerTrade !== null)
    ts.push(trend(a.costPerTrade, b.costPerTrade, SAME.costPerTrade));
  const up = ts.includes(1);
  const down = ts.includes(-1);
  return up && down ? 'mixed' : up ? 'better' : down ? 'worse' : 'same';
}

export function comparePeriods(
  before: readonly MetricItem[],
  after: readonly MetricItem[],
  opts: { readonly includeImports: boolean },
): PeriodComparison {
  const side = (items: readonly MetricItem[]): ComparedPeriod => {
    const review = reviewPeriod(items, opts);
    return { review, values: valuesOf(review, items, opts.includeImports) };
  };
  const a = side(before);
  const b = side(after);
  return {
    before: a,
    after: b,
    discipline: disciplineOf(a.values, b.values),
    clear: rateChangeClear(a.review, b.review),
  };
}

/** 規律の差を作った取引: 計画どおりでない判定（悪い損失・極悪な損失・危ない勝ち）を、余計に失った R の大きい順に（同じなら入力の順） */
export function costliest<T extends ReviewItem>(
  items: readonly T[],
  opts: { readonly includeImports: boolean; readonly limit: number },
): readonly { readonly item: T; readonly lost: number }[] {
  return items
    .filter((i) => opts.includeImports || !i.imported)
    .filter((i) => i.grade === 'B' || i.grade === 'C' || i.grade === 'riskyWin')
    .map((item) => {
      const r = item.r;
      return {
        item,
        lost: r === undefined || !Number.isFinite(r) ? 0 : r - plannedROf(item.grade, r),
      };
    })
    .sort((x, y) => x.lost - y.lost)
    .slice(0, opts.limit);
}
