// 振り返りの「規律コストが集まっている所」の表示の形（#502・設計書 C158）。選ぶのは core/key-insight.ts。
// 文は 1 つ、押せるのは「AI に聞く」（決まった質問を送る）と、絞れる条件だけ「取引を見る」（期間の取引）
import { type KeyInsight, keyInsightOf } from '../../../core/key-insight';
import type { InstrumentRecord } from '../../../core/record';
import { EMOTION_TEXT } from './emotion-tags';
import { formatR, formatRate } from './format';
import { insightUnitItems } from './insight-view';
import type { PeriodRange } from './period';
import { BREACH_NAME } from './reasons';
import type { ReviewState } from './review-controller';
import { cutItemOf, HOLD_NAME, HOUR_NAME, WEEKDAY_NAME } from './review-cut-view';
import type { TrailFilter } from './review-trades';
import { type ReviewUnit, reviewUnits } from './review-units';
import { COST_NAME } from './review-view';

export const KEY_INSIGHT_TITLE = `${COST_NAME}が集まっている所`;
export const KEY_INSIGHT_ASK = 'AI に聞く';
export const KEY_INSIGHT_TRADES = '取引を見る';
export const KEY_INSIGHT_INFO = {
  label: KEY_INSIGHT_TITLE,
  body: '期間の取引を、心理・連勝の後・入った時刻・曜日・保有時間・L/S・銘柄で分け、少ない件数に規律コストがいちばん集まっている所を 1 つ表示します。5 件以上あり、余計に失った取引が 3 件以上ある所だけを選びます。無ければ、規律コストのいちばん大きい崩れ方を表示します。',
  id: 'review-key-insight-info',
} as const;

export interface KeyInsightModel {
  readonly text: string;
  /** 期間の取引の絞り方（時刻・曜日・保有時間・L/S は絞り方が無いので null） */
  readonly trail: TrailFilter | null;
  /** 「AI に聞く」で送る質問 */
  readonly question: string;
}

/** 条件の言い方（「〜の取引」の前に置く） */
function phraseOf(p: KeyInsight['pattern']): string {
  switch (p.kind) {
    case 'emotion':
      return `「${EMOTION_TEXT[p.id].name}」を付けた`;
    case 'winStreak':
      return '連勝の後の';
    case 'hour':
      return `${HOUR_NAME[p.id]}に入った`;
    case 'weekday':
      return `${WEEKDAY_NAME[p.id]}に入った`;
    case 'hold':
      return `保有が ${HOLD_NAME[p.id]}の`;
    case 'side':
      return `${p.id} の`;
    case 'instrument':
      return `${p.label} の`;
    case 'reason':
      return `「${BREACH_NAME[p.id]}」`;
  }
}

function trailOf(p: KeyInsight['pattern']): TrailFilter | null {
  switch (p.kind) {
    case 'emotion':
      return { kind: 'emotion', id: p.id };
    case 'winStreak':
      return { kind: 'winStreak' };
    case 'instrument':
      return { kind: 'instrument', id: p.id };
    case 'reason':
      return { kind: 'reason', id: p.id };
    default:
      return null;
  }
}

export function keyInsightText(k: KeyInsight): KeyInsightModel {
  const phrase = phraseOf(k.pattern);
  const trail = trailOf(k.pattern);
  if (k.pattern.kind === 'reason')
    return {
      text: `${COST_NAME} ${formatR(k.totalCost)} のうち ${formatR(k.cost)} は、${phrase}の ${k.count} 件です`,
      trail,
      question: `${phrase}取引に共通することと、次に気をつけることを教えてください`,
    };
  return {
    text: `${phrase}取引は ${k.total} 件のうち ${k.count} 件ですが、${COST_NAME}の ${formatRate(k.cost / k.totalCost)}（${formatR(k.cost)}）を占めています`,
    trail,
    question: `${phrase}取引に${COST_NAME}が集まっています。何が起きているかと、次に気をつけることを教えてください`,
  };
}

export function keyInsightModel(
  units: readonly ReviewUnit[],
  opts: {
    readonly includeImports: boolean;
    readonly instruments?: readonly InstrumentRecord[] | undefined;
  },
): KeyInsightModel | null {
  const items = insightUnitItems(units);
  const k = keyInsightOf(
    units.flatMap((u, i) => {
      const item = items[i];
      return item ? [cutItemOf(u, item)] : [];
    }),
    {
      includeImports: opts.includeImports,
      ...(opts.instruments ? { instruments: opts.instruments } : {}),
    },
  );
  return k ? keyInsightText(k) : null;
}

/** 読み込みの結果 → 表示の形（insightModelFor と同じ条件。範囲が食い違う間は null） */
export function keyInsightFor(
  state: ReviewState,
  range: PeriodRange,
  opts: {
    readonly hidden: ReadonlySet<string>;
    readonly includeImports: boolean;
    readonly instruments?: readonly InstrumentRecord[];
  },
): KeyInsightModel | null {
  if (state.phase !== 'ready' || !range.ok) return null;
  if (state.range.from !== range.from || state.range.to !== range.to) return null;
  return keyInsightModel(
    reviewUnits(state.trades, {
      hidden: opts.hidden,
      range: state.range,
      groups: state.groups,
      groupMembers: state.groupMembers,
    }),
    opts,
  );
}
