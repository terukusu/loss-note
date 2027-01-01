// AI チャットの画面で実行する読むだけの道具（#305。設計書 C88・8.2・ADR-0029 の追記）。純関数（DOM・通信・時刻を持たない。
// 「今」は引数で受ける）。読むのは呼ぶ側（chat-tool-runner.ts）で、ここは読んだ取引から結果を組み立てるだけ。
// - 判定・R・集計は振り返り・取引の詳細の画面と同じ純関数（summarize・reviewUnits・insightUnitItems・core/review.ts）で出す
//   （Python に判定を写さない）。期間は振り返りと同じ決め方（period.ts の periodRange）
// - 結果のキーは許可リスト（API の packages/statement-read の chat_tools.RESULT_SHAPES と同じ。見本
//   tests/fixtures/records/chat-tools.json を pytest が通す）。単位はキーの名前（*_r = R・*_pct = %・*_count = 件）。
//   R は小数 1 桁（formatR と同じ丸め）・率は整数の %（formatRate と同じ）・リスクは小数 1 桁の切り上げ（formatPct と同じ）
// - 送らないもの: 資金・損益・価格の実額、口座の名前、チャート画像、明細。理由・行動の答えの文から価格を外す
// - 結果は UTF-8 で 6 KiB まで（resultText。いちばん長い配列の末尾から落として rows_truncated を立てる）

import { EMOTION_TAG_IDS, type EmotionTagId, normalizeEmotions } from '../../../core/emotion-tags';
import {
  instrumentGroupIndexOf,
  instrumentGroups,
  UNKNOWN_GROUP_KEY,
  underlyingTextOf,
} from '../../../core/instrument-group';
import type { Grade, Reason, ReasonKind } from '../../../core/judge';
import { REASON_ORDER } from '../../../core/judge';
import { type InstrumentRecord, isPendingReview, type StoredTrade } from '../../../core/record';
import { normalizeReflection, type ReflectionSide } from '../../../core/reflection';
import {
  BREACH_KINDS,
  type BreachKind,
  breachKindsOf,
  type PeriodReview,
  type ReviewItem,
  reviewAfterWinStreak,
  reviewByEmotion,
  reviewByInstrument,
  reviewByReason,
  reviewByReflection,
  reviewPeriod,
  runKindOf,
} from '../../../core/review';
import {
  type CompareValues,
  comparePeriods,
  costliest,
  type Discipline,
} from '../../../core/review-compare';
import {
  type Cut,
  type CutItem,
  HOLD_KEYS,
  HOUR_KEYS,
  type HoldKey,
  type HourKey,
  reviewCuts,
  SIDE_KEYS,
  WEEKDAY_KEYS,
  type WeekdayKey,
} from '../../../core/review-cuts';
import type { StoredPositionGroup } from '../../../core/review-group';
import { type ReviewMetrics, reviewMetrics } from '../../../core/review-metrics';
import type { Side } from '../../../core/trade';
import { badgeModel, PENDING_LABEL } from './badge';
import { exitDayOf } from './date-only-view';
import { commentOf, commentPreview } from './detail-view';
import { EMOTION_TEXT, emotionNames } from './emotion-tags';
import { insightUnitItems, NOTES_ROW_NAME } from './insight-view';
import { metricItemOf } from './metrics-view';
import {
  type PeriodKey,
  type PeriodSelection,
  periodRange,
  previousSelection,
  ymdOf,
  ymdText,
} from './period';
import { type GroupState, groupSummary } from './position-group';
import { BREACH_NAME, reasonText } from './reasons';
import { summarize } from './record-form';
import { REFLECTION_TOPIC_NAME } from './reflection';
import {
  newestFirst,
  pendingCountOf,
  positionGroupIdOf,
  type ReviewUnit,
  reviewUnits,
  unitExitTime,
  unitTrade,
} from './review-units';
import { instrumentNameOf, sideTextOf, tapAnswers, UNKNOWN_INSTRUMENT } from './trade-view';

export const TOOL_NAMES = [
  'review_period',
  'review_breakdown',
  'review_compare',
  'find_trades',
  'trade_detail',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];
export const isToolName = (s: unknown): s is ToolName =>
  typeof s === 'string' && (TOOL_NAMES as readonly string[]).includes(s);

/** 結果の大きさの上限（UTF-8。API の chat_tools.MAX_RESULT_BYTES と同じ） */
export const MAX_RESULT_BYTES = 6 * 1024;
/** review_period の銘柄のまとまりの行の上限（API の chat_tools.MAX_INSTRUMENT_ROWS と同じ。#141） */
export const MAX_INSTRUMENT_ROWS = 20;
export const MAX_FIND_ROWS = 20;
export const DEFAULT_FIND_ROWS = 10;
/** 道具の往復の上限（本人の文の後。API の chat_request.MAX_TOOL_ROUNDS と同じ）。この回の呼び出しは実行せず tool_limit */
export const MAX_TOOL_ROUNDS = 4;

export const GRADE_KEYS = ['A', 'safeWin', 'B', 'riskyWin', 'C', 'none'] as const;
export type GradeFilter = (typeof GRADE_KEYS)[number];
/**
 * find_trades の判定の絞り込み（判定のほかに off = 崩れの取引 = 計画どおりでない判定（B・危ない勝ち・C）。振り返りの
 * 「崩れの取引」と同じ runKindOf。件数を AI に数えさせない。2 回目の評価の v04）。pending = 振り返り待ち（#369・C105。
 * none = 判定なしにも off にも入れない）
 */
export const FIND_GRADES = [...GRADE_KEYS, 'off', 'pending'] as const;
export type FindGrade = (typeof FIND_GRADES)[number];
export const RULER_KINDS = ['entry', 'plannedLc', 'movedLc', 'exit', 'tp', 'noLc'] as const;
export const TOOL_ERRORS = [
  'not_found',
  'bad_input',
  'bad_period',
  'unavailable',
  'tool_limit',
  /** 入力の案の道具（chat-fill.ts。#306）を下書きの無い画面で呼んだ */
  'no_draft',
] as const;
export type ToolError = (typeof TOOL_ERRORS)[number];

/** 見本に書く列挙（API の chat_tools の列挙と pytest が突き合わせる） */
export const TOOL_ENUMS = {
  periods: ['1d', '7d', '1m', '3m', 'custom'] as readonly PeriodKey[],
  grades: GRADE_KEYS.filter((g) => g !== 'none') as readonly string[],
  findGrades: FIND_GRADES,
  breachKinds: BREACH_KINDS,
  reasonKinds: REASON_ORDER,
  emotionIds: EMOTION_TAG_IDS,
  rulerKinds: RULER_KINDS,
  hourKeys: HOUR_KEYS,
  weekdayKeys: WEEKDAY_KEYS,
  holdKeys: HOLD_KEYS,
  sideKeys: SIDE_KEYS,
  disciplines: ['better', 'worse', 'mixed', 'same', 'not_enough'] as readonly Discipline[],
  errors: TOOL_ERRORS,
} as const;

// ── 入力（API の chat_tools.check_* と同じ検査。画面は AI の入力を信じずに読み直す） ──

export interface PeriodInput {
  readonly period: PeriodKey;
  readonly from?: string;
  readonly to?: string;
  readonly include_imports?: boolean;
}
export interface FindInput extends PeriodInput {
  readonly grade?: FindGrade;
  readonly breach?: BreachKind;
  readonly emotion?: EmotionTagId;
  readonly instrument?: string;
  readonly limit?: number;
}
/** 比べる 2 つの期間（#501）。before を省くと、期間のすぐ前の同じ日数 */
export interface CompareInput extends PeriodInput {
  readonly before_from?: string;
  readonly before_to?: string;
}
export type ToolCall =
  | { readonly name: 'review_compare'; readonly input: CompareInput }
  | { readonly name: 'review_period' | 'review_breakdown'; readonly input: PeriodInput }
  | { readonly name: 'find_trades'; readonly input: FindInput }
  | { readonly name: 'trade_detail'; readonly input: { readonly trade_id: string } };

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TRADE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function periodOf(v: Record<string, unknown>): PeriodInput | null {
  const p = v.period;
  if (!(TOOL_ENUMS.periods as readonly unknown[]).includes(p)) return null;
  const out: { -readonly [K in keyof PeriodInput]: PeriodInput[K] } = { period: p as PeriodKey };
  if (p === 'custom') {
    if (typeof v.from !== 'string' || !DATE.test(v.from)) return null;
    if (typeof v.to !== 'string' || !DATE.test(v.to)) return null;
    out.from = v.from;
    out.to = v.to;
  } else if ('from' in v || 'to' in v) return null;
  if ('include_imports' in v) {
    if (typeof v.include_imports !== 'boolean') return null;
    out.include_imports = v.include_imports;
  }
  return out;
}

const onlyKeys = (v: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(v).every((k) => keys.includes(k));

/** AI の入力 → 検査済みの呼び出し（外れたら null = bad_input） */
export function parseToolCall(name: string, input: unknown): ToolCall | null {
  if (!isObj(input)) return null;
  switch (name) {
    case 'review_period':
    case 'review_breakdown': {
      if (!onlyKeys(input, ['period', 'from', 'to', 'include_imports'])) return null;
      const p = periodOf(input);
      return p ? { name, input: p } : null;
    }
    case 'review_compare': {
      const keys = ['period', 'from', 'to', 'include_imports', 'before_from', 'before_to'];
      if (!onlyKeys(input, keys)) return null;
      const p = periodOf(input);
      if (!p) return null;
      if (!('before_from' in input) && !('before_to' in input)) return { name, input: p };
      const { before_from: a, before_to: b } = input;
      if (typeof a !== 'string' || !DATE.test(a) || typeof b !== 'string' || !DATE.test(b))
        return null;
      return { name, input: { ...p, before_from: a, before_to: b } };
    }
    case 'find_trades': {
      const keys = ['period', 'from', 'to', 'include_imports', 'grade', 'breach', 'emotion'];
      if (!onlyKeys(input, [...keys, 'instrument', 'limit'])) return null;
      const p = periodOf(input);
      if (!p) return null;
      const out: { -readonly [K in keyof FindInput]: FindInput[K] } = { ...p };
      if ('grade' in input) {
        if (!(FIND_GRADES as readonly unknown[]).includes(input.grade)) return null;
        out.grade = input.grade as FindGrade;
      }
      if ('breach' in input) {
        if (!(BREACH_KINDS as readonly unknown[]).includes(input.breach)) return null;
        out.breach = input.breach as BreachKind;
      }
      if ('emotion' in input) {
        if (!(EMOTION_TAG_IDS as readonly unknown[]).includes(input.emotion)) return null;
        out.emotion = input.emotion as EmotionTagId;
      }
      if ('instrument' in input) {
        const s = input.instrument;
        if (typeof s !== 'string' || s.trim() === '' || s.length > 40) return null;
        out.instrument = s;
      }
      if ('limit' in input) {
        const n = input.limit;
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_FIND_ROWS)
          return null;
        out.limit = n;
      }
      return { name, input: out };
    }
    case 'trade_detail': {
      if (!onlyKeys(input, ['trade_id'])) return null;
      const id = input.trade_id;
      return typeof id === 'string' && TRADE_ID.test(id) ? { name, input: { trade_id: id } } : null;
    }
    default:
      return null;
  }
}

/** 期間の入力 → 振り返りの期間の選択（取り込みの既定は含めない = 振り返りの既定） */
export function selectionOf(p: PeriodInput): PeriodSelection {
  return {
    key: p.period,
    ...(p.from === undefined ? {} : { from: p.from }),
    ...(p.to === undefined ? {} : { to: p.to }),
    imports: p.include_imports === true,
  };
}

/** 期間の選択 → 道具の入力（先に計算する文脈。振り返りの画面の今の期間） */
export function periodInputOf(sel: PeriodSelection): PeriodInput {
  return {
    period: sel.key,
    ...(sel.key === 'custom' && sel.from !== undefined ? { from: sel.from } : {}),
    ...(sel.key === 'custom' && sel.to !== undefined ? { to: sel.to } : {}),
    ...(sel.imports ? { include_imports: true } : {}),
  };
}

export interface ExitRangeOf {
  readonly from: number;
  readonly to: number;
}

/** 期間の入力 → 決済の時刻の範囲（開始を含み終了を含まない）。誤り（指定の順・長さ）は null = bad_period */
export function rangeOf(p: PeriodInput, now: number): ExitRangeOf | null {
  const r = periodRange(selectionOf(p), now);
  return r.ok ? { from: r.from, to: r.to } : null;
}

/** 比べる 2 つの範囲（#501）。前の側が誤り・重なる・後ろにあるなら null = bad_period */
export function compareRangesOf(
  p: CompareInput,
  now: number,
): {
  readonly after: ExitRangeOf;
  readonly before: ExitRangeOf;
  readonly beforeInput: PeriodInput;
} | null {
  const after = rangeOf(p, now);
  if (after === null) return null;
  const imports = p.include_imports === true;
  const beforeInput = periodInputOf(
    p.before_from === undefined || p.before_to === undefined
      ? previousSelection(after, imports)
      : { key: 'custom', from: p.before_from, to: p.before_to, imports },
  );
  const before = rangeOf(beforeInput, now);
  return before === null || before.to > after.from ? null : { after, before, beforeInput };
}

// ── 数の丸め（画面の書き方と同じ値） ──

/** R の小数 1 桁（formatR と同じ: 0 から遠い側へ丸める） */
export function roundR(r: number): number {
  const n = Math.round(Math.abs(r) * 10 + 1e-9) / 10;
  return r < 0 && n !== 0 ? -n : n;
}

/** 計画どおり率 → 整数の %（formatRate と同じ。0 と 100 は本当にそのときだけ） */
export function ratePct(rate: number | null): number | null {
  if (rate === null || !Number.isFinite(rate)) return null;
  const n = Math.round(rate * 100 + 1e-9);
  return rate < 1 && n >= 100 ? 99 : rate > 0 && n <= 0 ? 1 : n;
}

/** リスク（%）の小数 1 桁の切り上げ（formatPct と同じ） */
export function riskPct(p: number): number {
  const v = Math.ceil((p - 1e-9) * 10) / 10;
  return v === 0 ? 0 : v;
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// ── 結果 ──

/** 範囲の一覧の応答（review-controller と同じ読み方）と、銘柄・消した印 */
export interface RangeData {
  readonly trades: readonly StoredTrade[];
  readonly truncated: boolean;
  readonly groups?: readonly StoredPositionGroup[];
  readonly groupMembers?: readonly StoredTrade[];
}

export interface ToolEnv {
  readonly instruments: readonly InstrumentRecord[];
  readonly hidden: ReadonlySet<string>;
}

export interface PeriodOut {
  readonly key: PeriodKey;
  readonly from: string;
  /** 最後の日（含む） */
  readonly to: string;
  readonly include_imports: boolean;
}

export function periodOut(p: PeriodInput, range: ExitRangeOf): PeriodOut {
  return {
    key: p.period,
    from: ymdText(ymdOf(range.from)),
    to: ymdText(ymdOf(range.to - 1)),
    include_imports: p.include_imports === true,
  };
}

/** 期間の単位。振り返り待ち（#363）は集計（review_period）から外し、find_trades だけ一覧と同じに残す（pending: 'keep'） */
function unitsOf(data: RangeData, env: ToolEnv, range: ExitRangeOf, pending?: 'keep') {
  return reviewUnits(data.trades, {
    hidden: env.hidden,
    range,
    groups: data.groups,
    groupMembers: data.groupMembers,
    ...(pending === undefined ? {} : { pending }),
  });
}

const costR = (v: PeriodReview) => roundR(v.cost);

/** 指標（planned_ = 計画どおりだったら。enough が false = R の出た取引が 5 件未満で PF・期待値は null） */
export interface MetricsOut {
  readonly trade_count: number;
  readonly enough: boolean;
  readonly pf: number | null;
  readonly expectancy_r: number | null;
  readonly max_drawdown_r: number | null;
  readonly planned_pf: number | null;
  readonly planned_expectancy_r: number | null;
  readonly planned_max_drawdown_r: number | null;
  readonly max_drawdown_pct: number | null;
  readonly planned_max_drawdown_pct: number | null;
  readonly without_lucky_wins: {
    readonly trade_count: number;
    readonly enough: boolean;
    readonly pf: number | null;
    readonly expectancy_r: number | null;
  } | null;
  readonly sizing: {
    readonly trade_count: number;
    readonly mean_times: number;
    readonly max_times: number;
    readonly over_count: number;
    readonly over_rate_pct: number | null;
  } | null;
}

/** 小数 2 桁（formatPf と同じ丸め） */
const round2 = (x: number | null): number | null =>
  x === null || !Number.isFinite(x) ? null : Math.round(x * 100 + 1e-9) / 100;
/** 小数 1 桁へ切り上げ（formatPct・formatTimes と同じ） */
const ceil1 = (x: number): number => Math.max(0, Math.ceil((x - 1e-9) * 10) / 10);
/** 下げは画面と同じ負の数（無ければ 0） */
const down = (x: number): number => (x === 0 ? 0 : -x);

/** 「数で見る」の指標（core の reviewMetrics）→ 道具の結果。画面の文字と同じ丸め */
function metricsOut(m: ReviewMetrics): MetricsOut | null {
  if (m.count === 0 && m.sizing === null) return null;
  const rate = <T>(ok: boolean, x: T): T | null => (ok ? x : null);
  const dd = (x: number) => rate(m.count > 0, roundR(-x));
  return {
    trade_count: m.count,
    enough: m.enough,
    pf: rate(m.enough, round2(m.actual.pf)),
    expectancy_r: rate(m.enough, roundR(m.actual.expectancy)),
    max_drawdown_r: dd(m.actual.maxDrawdown),
    planned_pf: rate(m.enough, round2(m.planned.pf)),
    planned_expectancy_r: rate(m.enough, roundR(m.planned.expectancy)),
    planned_max_drawdown_r: dd(m.planned.maxDrawdown),
    max_drawdown_pct: m.pct === null ? null : down(ceil1(m.pct.actual)),
    planned_max_drawdown_pct: m.pct === null ? null : down(ceil1(m.pct.planned)),
    without_lucky_wins:
      m.withoutLuck === null
        ? null
        : {
            trade_count: m.withoutLuck.count,
            enough: m.withoutLuck.enough,
            pf: rate(m.withoutLuck.enough, round2(m.withoutLuck.pf)),
            expectancy_r: rate(m.withoutLuck.enough, roundR(m.withoutLuck.expectancy)),
          },
    sizing:
      m.sizing === null
        ? null
        : {
            trade_count: m.sizing.count,
            mean_times: ceil1(m.sizing.mean),
            max_times: ceil1(m.sizing.max),
            over_count: m.sizing.over,
            over_rate_pct: ratePct(m.sizing.overRate),
          },
  };
}

export interface ReviewPeriodResult {
  readonly period: PeriodOut;
  readonly total_count: number;
  readonly excluded_imports_count: number;
  readonly judged_count: number;
  readonly planned_count: number;
  readonly plan_rate_pct: number | null;
  readonly grade_counts: Readonly<Record<GradeFilter, number>>;
  /** 負けだけの件数・R の合計・LC を守っていればの R（振り返りのタブの先頭と同じ数。#509） */
  readonly loss_count: number;
  readonly loss_r: number;
  readonly loss_planned_r: number;
  /** 勝ちも足した R の合計 */
  readonly actual_r: number;
  readonly planned_r: number;
  readonly discipline_cost_r: number;
  readonly lucky_win_count: number;
  readonly lucky_win_r: number;
  readonly no_r_count: number;
  readonly truncated: boolean;
  readonly by_reason: readonly {
    kind: BreachKind;
    name: string;
    trade_count: number;
    discipline_cost_r: number;
  }[];
  readonly by_emotion: readonly {
    id: EmotionTagId;
    name: string;
    trade_count: number;
    plan_rate_pct: number | null;
    discipline_cost_r: number;
  }[];
  /** 銘柄のまとまり（同じ銘柄として数える。C89）ごとの行（#141・C91。件数の多い順・一覧に無い銘柄は最後） */
  readonly by_instrument: readonly {
    name: string;
    trade_count: number;
    plan_rate_pct: number | null;
    discipline_cost_r: number;
  }[];
  readonly more_topics: readonly { id: string; name: string; trade_count: number }[];
  readonly good_topics: readonly { id: string; name: string; trade_count: number }[];
  readonly after_win_streak: {
    trade_count: number;
    plan_rate_pct: number | null;
    discipline_cost_r: number;
  } | null;
  readonly rows_truncated: boolean;
  /** R と資金の % で正規化した指標（「数で見る」の指標のカードと同じ数。#348・C153）。R もサイズの比も出ない期間は鍵が無い */
  readonly metrics?: MetricsOut;
  /** 期間の振り返り待ち（数えていない）の件数（1 件以上のときだけ鍵がある。#369・C105） */
  readonly review_pending_count?: number;
}

function topicRows(items: readonly ReviewItem[], side: ReflectionSide, includeImports: boolean) {
  return reviewByReflection(items, side, { includeImports }).rows.map((row) => ({
    id: row.key,
    name:
      row.key === 'notes'
        ? NOTES_ROW_NAME
        : clip(REFLECTION_TOPIC_NAME[row.key as keyof typeof REFLECTION_TOPIC_NAME] ?? row.key, 40),
    trade_count: row.review.total,
  }));
}

/** review_period: 期間の規律の集計（振り返りのタブの数と同じ = review-view.ts・insight-view.ts と同じ単位・純関数） */
export function reviewPeriodResult(
  p: PeriodInput,
  range: ExitRangeOf,
  data: RangeData,
  env: ToolEnv,
): ReviewPeriodResult {
  const includeImports = p.include_imports === true;
  const units = unitsOf(data, env, range);
  const items = insightUnitItems(units);
  const metrics = metricsOut(
    reviewMetrics(
      units.map((u, i) =>
        metricItemOf(
          u,
          items[i] as ReviewItem,
          u.kind === 'trade' ? summarize(u.trade).riskPct : undefined,
        ),
      ),
      { includeImports },
    ),
  );
  const v = reviewPeriod(items, { includeImports });
  const streak = reviewAfterWinStreak(items, { includeImports });
  const byInstrument = reviewByInstrument(items, env.instruments, { includeImports }).rows;
  // 振り返り待ち（#369）は数えない。件数だけを返す（消した印を除く・取り込みの切り替えによらない = 振り返りのタブの 1 行と同じ）
  const pending = pendingCountOf(data.trades, { hidden: env.hidden, range });
  return {
    period: periodOut(p, range),
    total_count: v.total,
    excluded_imports_count: v.excludedImports,
    judged_count: v.judged,
    planned_count: v.planned,
    plan_rate_pct: ratePct(v.rate),
    grade_counts: { ...v.counts },
    loss_count: v.loss.count,
    loss_r: roundR(v.loss.r),
    loss_planned_r: roundR(v.loss.plannedR),
    actual_r: roundR(v.actualR),
    planned_r: roundR(v.plannedR),
    discipline_cost_r: costR(v),
    lucky_win_count: v.luck.count,
    lucky_win_r: roundR(v.luck.r),
    no_r_count: v.noR,
    truncated: data.truncated,
    by_reason: reviewByReason(items, { includeImports }).rows.map((row) => ({
      kind: row.kind,
      name: BREACH_NAME[row.kind],
      trade_count: row.review.total,
      discipline_cost_r: costR(row.review),
    })),
    by_emotion: reviewByEmotion(items, { includeImports }).rows.map((row) => ({
      id: row.id,
      name: EMOTION_TEXT[row.id].name,
      trade_count: row.review.total,
      plan_rate_pct: ratePct(row.review.rate),
      discipline_cost_r: costR(row.review),
    })),
    by_instrument: byInstrument.slice(0, MAX_INSTRUMENT_ROWS).map((row) => ({
      name: row.key === UNKNOWN_GROUP_KEY ? UNKNOWN_INSTRUMENT : clip(row.label, 40),
      trade_count: row.review.total,
      plan_rate_pct: ratePct(row.review.rate),
      discipline_cost_r: costR(row.review),
    })),
    more_topics: topicRows(items, 'more', includeImports),
    good_topics: topicRows(items, 'good', includeImports),
    after_win_streak:
      streak.ids.size === 0
        ? null
        : {
            trade_count: streak.review.total,
            plan_rate_pct: ratePct(streak.review.rate),
            discipline_cost_r: costR(streak.review),
          },
    // 銘柄のまとまりの行を上限で切ったときも立てる（#141）
    rows_truncated: byInstrument.length > MAX_INSTRUMENT_ROWS,
    ...(metrics === null ? {} : { metrics }),
    ...(pending > 0 ? { review_pending_count: pending } : {}),
  };
}

/** 切り口の行の名前（日本時間の最初のエントリー・保有時間・向き） */
const HOUR_NAME: Readonly<Record<HourKey, string>> = {
  h00: '0〜4 時',
  h04: '4〜8 時',
  h08: '8〜12 時',
  h12: '12〜16 時',
  h16: '16〜20 時',
  h20: '20〜24 時',
};
const WEEKDAY_NAME: Readonly<Record<WeekdayKey, string>> = {
  mon: '月曜',
  tue: '火曜',
  wed: '水曜',
  thu: '木曜',
  fri: '金曜',
  sat: '土曜',
  sun: '日曜',
};
const HOLD_NAME: Readonly<Record<HoldKey, string>> = {
  under1h: '1 時間未満',
  under4h: '1〜4 時間',
  under1d: '4〜24 時間',
  under5d: '1〜5 日',
  over5d: '5 日以上',
};
const SIDE_NAME: Readonly<Record<Side, string>> = { L: 'L', S: 'S' };

export interface CutRowOut {
  readonly key: string;
  readonly name: string;
  readonly trade_count: number;
  readonly r_trade_count: number;
  readonly win_count: number;
  readonly actual_r: number;
  /** R の出た取引が 5 件未満なら null（まだ言い切れない） */
  readonly avg_r: number | null;
  readonly plan_rate_pct: number | null;
  readonly discipline_cost_r: number;
}
export interface CutOut {
  readonly rows: readonly CutRowOut[];
  /** 時刻が無くてどの行にも入らない件数 */
  readonly unknown_count: number;
}
export interface ReviewBreakdownResult {
  readonly period: PeriodOut;
  readonly total_count: number;
  readonly truncated: boolean;
  readonly by_entry_hour: CutOut;
  readonly by_entry_weekday: CutOut;
  readonly by_hold_time: CutOut;
  readonly by_side: CutOut;
}

function cutOut<K extends string>(cut: Cut<K>, name: Readonly<Record<K, string>>): CutOut {
  return {
    rows: cut.rows.map((row) => ({
      key: row.key,
      name: name[row.key],
      trade_count: row.review.total,
      r_trade_count: row.rCount,
      win_count: row.wins,
      actual_r: roundR(row.review.actualR),
      avg_r: row.avgR === null ? null : roundR(row.avgR),
      plan_rate_pct: ratePct(row.review.rate),
      discipline_cost_r: costR(row.review),
    })),
    unknown_count: cut.unknown,
  };
}

/** 集計の単位 → 切り口の 1 件（両建てのまとまりは最初の本玉の入り・向きと、まとまりの決済の時刻） */
function cutItemOf(u: ReviewUnit, item: ReviewItem): CutItem {
  const r = unitTrade(u).record;
  const first = r.entries[0];
  // オプションのポジションはエントリーの時刻が無ければ、いちばん早い足の時刻
  const legTimes = (r.legs ?? []).flatMap((l) =>
    l.entry.time === undefined ? [] : [l.entry.time],
  );
  const time = first?.time ?? (legTimes.length > 0 ? Math.min(...legTimes) : undefined);
  return {
    ...item,
    ...(time === undefined ? {} : { entryTime: time }),
    ...(first?.day === undefined ? {} : { entryDay: first.day }),
    ...(u.kind === 'trade' && r.exit.dateOnly === true ? { exitDateOnly: true } : {}),
    ...(r.side === undefined ? {} : { side: r.side }),
  };
}

/** review_breakdown: 期間の成績を、入った時間帯・曜日・保有時間・L/S で分ける（#500・C155） */
export function reviewBreakdownResult(
  p: PeriodInput,
  range: ExitRangeOf,
  data: RangeData,
  env: ToolEnv,
): ReviewBreakdownResult {
  const units = unitsOf(data, env, range);
  const items = insightUnitItems(units);
  const cuts = reviewCuts(
    units.map((u, i) => cutItemOf(u, items[i] as ReviewItem)),
    { includeImports: p.include_imports === true },
  );
  return {
    period: periodOut(p, range),
    total_count: cuts.total,
    truncated: data.truncated,
    by_entry_hour: cutOut(cuts.hour, HOUR_NAME),
    by_entry_weekday: cutOut(cuts.weekday, WEEKDAY_NAME),
    by_hold_time: cutOut(cuts.hold, HOLD_NAME),
    by_side: cutOut(cuts.side, SIDE_NAME),
  };
}

export interface CompareValuesOut {
  readonly plan_rate_pct: number | null;
  readonly cost_per_trade_r: number | null;
  readonly avg_loss_r: number | null;
  readonly expectancy_r: number | null;
  readonly pf: number | null;
}
export interface CompareSideOut extends CompareValuesOut {
  readonly period: PeriodOut;
  readonly total_count: number;
  readonly judged_count: number;
  readonly planned_count: number;
  readonly loss_count: number;
  readonly loss_r: number;
  readonly discipline_cost_r: number;
  readonly review_pending_count?: number;
}
export interface CostlyTradeOut extends TradeRowOut {
  /** LC を守っていればより余計に失った R（0 以下） */
  readonly lost_r: number;
}
export interface ReviewCompareResult {
  readonly before: CompareSideOut;
  readonly after: CompareSideOut;
  /** 後 − 前（丸めた値どうしの引き算。どれもプラスが良い向き。どちらかが出せなければ null） */
  readonly diff: CompareValuesOut;
  readonly discipline: Discipline;
  /** 計画どおり率の差が、たまたまの範囲を超えるか */
  readonly clear: boolean;
  readonly by_reason: readonly {
    readonly kind: BreachKind;
    readonly name: string;
    readonly before_count: number;
    readonly after_count: number;
    readonly before_cost_r: number;
    readonly after_cost_r: number;
  }[];
  readonly before_trades: readonly CostlyTradeOut[];
  readonly after_trades: readonly CostlyTradeOut[];
  readonly truncated: boolean;
  readonly rows_truncated: boolean;
}

const MAX_COSTLY = 3;

function compareValues(v: CompareValues): CompareValuesOut {
  const r = (x: number | null) => (x === null ? null : roundR(x));
  return {
    plan_rate_pct: ratePct(v.planRate),
    cost_per_trade_r: r(v.costPerTrade),
    avg_loss_r: r(v.avgLoss),
    expectancy_r: r(v.expectancy),
    pf: round2(v.pf),
  };
}

/** review_compare: 2 つの期間の規律を比べる（#501・C157）。良くなったか・差・差を作った崩れ方と取引 */
export function reviewCompareResult(
  p: CompareInput,
  ranges: {
    readonly after: ExitRangeOf;
    readonly before: ExitRangeOf;
    readonly beforeInput: PeriodInput;
  },
  data: { readonly after: RangeData; readonly before: RangeData },
  env: ToolEnv,
): ReviewCompareResult {
  const includeImports = p.include_imports === true;
  const load = (d: RangeData, range: ExitRangeOf) => {
    const units = unitsOf(d, env, range);
    const items = insightUnitItems(units).map((item, i) => ({
      ...item,
      unit: units[i] as ReviewUnit,
    }));
    const reasons = new Map(
      reviewByReason(items, { includeImports }).rows.map((r) => [r.kind, r.review]),
    );
    const costly = costliest(items, { includeImports, limit: MAX_COSTLY }).map(
      ({ item, lost }) => ({
        ...rowOut(
          unitTrade(item.unit),
          item,
          item.unit.kind === 'group',
          unitExitTime(item.unit),
          env.instruments,
        ),
        lost_r: roundR(lost),
      }),
    );
    const pending = pendingCountOf(d.trades, { hidden: env.hidden, range });
    return { items, reasons, costly, pending };
  };
  const a = load(data.before, ranges.before);
  const b = load(data.after, ranges.after);
  const c = comparePeriods(a.items, b.items, { includeImports });
  const side = (
    x: typeof c.before,
    input: PeriodInput,
    range: ExitRangeOf,
    pending: number,
  ): CompareSideOut => ({
    period: periodOut(input, range),
    total_count: x.review.total,
    judged_count: x.review.judged,
    planned_count: x.review.planned,
    loss_count: x.review.loss.count,
    loss_r: roundR(x.review.loss.r),
    discipline_cost_r: costR(x.review),
    ...compareValues(x.values),
    ...(pending > 0 ? { review_pending_count: pending } : {}),
  });
  const before = side(c.before, ranges.beforeInput, ranges.before, a.pending);
  const after = side(c.after, p, ranges.after, b.pending);
  const sub = (k: keyof CompareValuesOut): number | null => {
    const x = before[k];
    const y = after[k];
    return x === null || y === null ? null : Math.round((y - x) * 100) / 100 + 0;
  };
  return {
    before,
    after,
    diff: {
      plan_rate_pct: sub('plan_rate_pct'),
      cost_per_trade_r: sub('cost_per_trade_r'),
      avg_loss_r: sub('avg_loss_r'),
      expectancy_r: sub('expectancy_r'),
      pf: sub('pf'),
    },
    discipline: c.discipline,
    clear: c.clear,
    by_reason: BREACH_KINDS.flatMap((kind) => {
      const x = a.reasons.get(kind);
      const y = b.reasons.get(kind);
      if (!x && !y) return [];
      return [
        {
          kind,
          name: BREACH_NAME[kind],
          before_count: x?.total ?? 0,
          after_count: y?.total ?? 0,
          before_cost_r: x ? costR(x) : 0,
          after_cost_r: y ? costR(y) : 0,
        },
      ];
    }),
    before_trades: a.costly,
    after_trades: b.costly,
    truncated: data.before.truncated || data.after.truncated,
    rows_truncated: false,
  };
}

export interface TradeRowOut {
  readonly id: string;
  readonly exit_date: string;
  readonly instrument: string;
  readonly side: string;
  readonly grade: Grade | null;
  readonly grade_name: string;
  readonly r: number | null;
  readonly breach: string | null;
  readonly position_group: boolean;
  /** 振り返り待ち（#363・C104）の取引だけに付く印（#369・C105）。grade・r・breach は null、grade_name は「振り返り待ち」 */
  readonly review_pending?: true;
}

export interface FindTradesResult {
  readonly period: PeriodOut;
  readonly match_count: number;
  readonly trades: readonly TradeRowOut[];
  readonly truncated: boolean;
  readonly rows_truncated: boolean;
}

/** 銘柄の名前の比べ方（大文字小文字・全角半角を同じに） */
const nameKey = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

/**
 * 銘柄の ID → 銘柄の文字で絞るときに見る文字（#141・C91）: 同じまとまり（同じ銘柄として数える。C89）の銘柄の名前・原資産（空なら
 * 名前）。比べ方の形（nameKey）にして持つ。まとまりの名前（「架空指数X · EUR」）は入れない（通貨のコード・区切りだけで別の銘柄に
 * 当てないため。#141 のレビュー B1）
 */
function instrumentTexts(instruments: readonly InstrumentRecord[]): Map<string, string[]> {
  const byId = new Map(instruments.map((i) => [i.id, i]));
  const out = new Map<string, string[]>();
  for (const [id, g] of instrumentGroupIndexOf(instrumentGroups(instruments))) {
    const texts: string[] = [];
    for (const mate of g.instrumentIds) {
      const i = byId.get(mate);
      if (i) texts.push(i.name, underlyingTextOf(i));
    }
    out.set(id, [...new Set(texts.map(nameKey))]);
  }
  return out;
}

function rowOut(
  trade: StoredTrade,
  item: ReviewItem,
  group: boolean,
  exitTime: number,
  instruments: readonly InstrumentRecord[],
): TradeRowOut {
  const first = item.reasons?.[0];
  const pending = !group && isPendingReview(trade.record);
  return {
    id: item.id,
    exit_date: (group ? undefined : exitDayOf(trade.record)) ?? ymdText(ymdOf(exitTime)),
    instrument: clip(instrumentNameOf(trade, instruments), 40),
    side: clip(sideTextOf(trade, 'short'), 24),
    grade: item.grade,
    grade_name: pending ? PENDING_LABEL : badgeModel(item.grade).label,
    r: item.r === undefined || !Number.isFinite(item.r) ? null : roundR(item.r),
    breach: first === undefined ? null : BREACH_NAME[first],
    position_group: group,
    ...(pending ? { review_pending: true as const } : {}),
  };
}

/** find_trades: 期間の取引を絞った一覧（決済の新しい順 = 一覧の並び。両建てのまとまりは最初の本玉の 1 行） */
export function findTradesResult(
  p: FindInput,
  range: ExitRangeOf,
  data: RangeData,
  env: ToolEnv,
): FindTradesResult {
  const includeImports = p.include_imports === true;
  // 並びは一覧と同じ（まとまりの無い応答の単位は入力の順なので並べ直す）
  const units = [...unitsOf(data, env, range, 'keep')].sort(newestFirst);
  const items = insightUnitItems(units);
  const want = p.instrument === undefined ? null : nameKey(p.instrument);
  const texts = want === null ? null : instrumentTexts(env.instruments);
  const rows: TradeRowOut[] = [];
  units.forEach((u, i) => {
    const item = items[i];
    if (!item) return;
    // 振り返り待ち（#369）は判定の鍵 pending（判定なし none・崩れの取引 off に入れない）。集計に入らないので取り込みの切り替え
    // （include_imports）では落とさない = review_period の review_pending_count と同じ数え方（C105。#364 の取り込みの振り返り待ち）
    const pending = u.kind === 'trade' && isPendingReview(u.trade.record);
    if (item.imported && !includeImports && !pending) return;
    if (
      p.grade === 'off'
        ? pending || runKindOf(item.grade ?? null) !== 'off'
        : p.grade !== undefined && (pending ? 'pending' : (item.grade ?? 'none')) !== p.grade
    )
      return;
    if (p.breach !== undefined && !(item.reasons ?? []).includes(p.breach)) return;
    if (p.emotion !== undefined && !(item.emotions ?? []).includes(p.emotion)) return;
    const trade = unitTrade(u);
    if (
      want !== null &&
      !(
        texts?.get(trade.record.instrumentId) ?? [nameKey(instrumentNameOf(trade, env.instruments))]
      ).some((t) => t.includes(want))
    )
      return;
    rows.push(rowOut(trade, item, u.kind === 'group', unitExitTime(u), env.instruments));
  });
  return {
    period: periodOut(p, range),
    match_count: rows.length,
    trades: rows.slice(0, p.limit ?? DEFAULT_FIND_ROWS),
    truncated: data.truncated,
    rows_truncated: false,
  };
}

export interface TradeDetailResult extends TradeRowOut {
  /**
   * 判定・R・リスク・理由・物差しが両建てのまとまりの値か（取引の詳細の shownJudgment と同じ。まとまりが ok ならまとまりの値、
   * 崩れたまとまり・まとまりでない取引はその取引の値。#305 のレビュー B1）
   */
  readonly judged_as_group: boolean;
  readonly risk_pct: number | null;
  readonly imported: boolean;
  readonly reasons: readonly { kind: ReasonKind; text: string }[];
  readonly ruler: readonly { kind: (typeof RULER_KINDS)[number]; r: number }[];
  readonly taps: readonly { question: string; answer: string; off_plan: boolean }[];
  readonly emotions: readonly string[];
  readonly good: { readonly topics: readonly string[]; readonly notes: readonly string[] };
  readonly more: { readonly topics: readonly string[]; readonly notes: readonly string[] };
  readonly comment_head: string | null;
  readonly rows_truncated: boolean;
}

/**
 * 価格を入れない理由の文（LC の前後・原資産の価格を外す。R・%・時間足はそのまま）。maxLossPlan = 「最大損失まで」が効く
 * オプションのポジション（画面の判定の枠と同じく「最大損失までの計画どおり」）
 */
export function reasonTextOf(r: Reason, maxLossPlan = false): string {
  if (r.kind === 'lcWidened') return BREACH_NAME.lcWidened;
  if (r.kind === 'heldPastLc' && r.underlying !== undefined) return BREACH_NAME.heldPastLc;
  return clip(reasonText(r, 'L', { maxLossPlan }), 80);
}

/** 行動の答えから価格を外す（「広げた（98.5）」→「広げた」） */
const withoutPrice = (s: string) => s.replace(/（[^）]*\d[^）]*）$/, '');

const NOTES_SENT = 3;
const NOTE_CHARS = 100;

/**
 * trade_detail: 1 件の詳細（取引の詳細の判定の枠・「なぜ」のカードと同じ値。金額・価格は入れない）。group は取引が両建ての
 * まとまりのメンバーのときに読んだまとまりの状態（ok ならまとまりの判定・R・リスク・理由・物差し = 詳細の shownJudgment と
 * find_trades の行と同じ。崩れたまとまり・無しはその取引の値。#305 のレビュー B1）
 */
export function tradeDetailResult(
  t: StoredTrade,
  instruments: readonly InstrumentRecord[],
  group?: GroupState | null,
): TradeDetailResult {
  const asGroup = group?.kind === 'ok';
  const s = asGroup ? groupSummary(group.ev, group.members) : summarize(t);
  const j = s.judgment;
  const grade = j?.grade ?? null;
  const firstBreach = breachKindsOf(j?.reasons ?? [])[0];
  const ruler =
    s.ruler === undefined
      ? []
      : s.ruler.basis === 'r'
        ? s.ruler.points.map((x) => ({ kind: x.kind, r: roundR(x.r) }))
        : [];
  const refl = normalizeReflection(t.reflection);
  const side = (k: ReflectionSide) => ({
    topics: refl[k].topics.map((id) =>
      clip(REFLECTION_TOPIC_NAME[id as keyof typeof REFLECTION_TOPIC_NAME] ?? id, 40),
    ),
    notes: refl[k].notes.slice(0, NOTES_SENT).map((n) => clip(n, NOTE_CHARS)),
  });
  const comment = commentOf(t);
  const head = comment === null ? null : commentPreview(comment);
  // 振り返り待ち（#369・C105）: summarize が判定・R・リスク・物差しを出さず、答えの札も空。印と名前だけを足す
  const pending = isPendingReview(t.record);
  return {
    id: t.id,
    // 日付だけの決済（#393・C116）は保存した日本時間の日付
    exit_date: exitDayOf(t.record) ?? ymdText(ymdOf(t.record.exit.time)),
    instrument: clip(instrumentNameOf(t, instruments), 40),
    side: clip(sideTextOf(t, 'short', s.option?.direction), 24),
    grade,
    grade_name: pending ? PENDING_LABEL : badgeModel(grade).label,
    r: s.r === undefined || !Number.isFinite(s.r) ? null : roundR(s.r),
    breach: firstBreach === undefined ? null : BREACH_NAME[firstBreach],
    position_group: positionGroupIdOf(t) !== undefined,
    judged_as_group: asGroup,
    risk_pct: s.riskPct === undefined || !Number.isFinite(s.riskPct) ? null : riskPct(s.riskPct),
    imported: t.record.source === 'import',
    reasons: (j?.reasons ?? []).map((x) => ({
      kind: x.kind,
      text: reasonTextOf(x, s.option?.maxLossPlan === true),
    })),
    ruler,
    taps: tapAnswers(t, j).map((a) => ({
      question: clip(a.label, 40),
      answer: clip(a.term === 'lcMove' ? withoutPrice(a.value) : a.value, 40),
      off_plan: a.offPlan,
    })),
    emotions: emotionNames(normalizeEmotions(t.emotionTags)),
    good: side('good'),
    more: side('more'),
    comment_head: head === null ? null : clip(head, NOTE_CHARS),
    rows_truncated: false,
    ...(pending ? { review_pending: true as const } : {}),
  };
}

// ── 結果の文字 ──

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** いちばん長い（JSON の長さ）配列（入れ子も見る）。無ければ null */
function longestArray(v: unknown): unknown[] | null {
  let best: unknown[] | null = null;
  let bestLen = 0;
  const walk = (x: unknown) => {
    if (Array.isArray(x)) {
      if (x.length > 0) {
        const n = JSON.stringify(x).length;
        if (n > bestLen) {
          best = x;
          bestLen = n;
        }
      }
      for (const y of x) walk(y);
    } else if (isObj(x)) for (const y of Object.values(x)) walk(y);
  };
  walk(v);
  return best;
}

/**
 * 結果 → tool_result の content（JSON）。UTF-8 で 6 KiB を超えたら、いちばん長い配列の末尾から 1 つずつ落として
 * rows_truncated を立てる（行の意味を変えない）。入力は変えない
 */
export function resultText(result: object): string {
  let text = JSON.stringify(result);
  if (bytes(text) <= MAX_RESULT_BYTES) return text;
  const copy = JSON.parse(text) as Record<string, unknown>;
  copy.rows_truncated = true;
  for (;;) {
    text = JSON.stringify(copy);
    if (bytes(text) <= MAX_RESULT_BYTES) return text;
    const arr = longestArray(copy);
    if (!arr) return JSON.stringify({ error: 'unavailable' });
    arr.pop();
  }
}

export const errorText = (e: ToolError): string => JSON.stringify({ error: e });

// ── 札（答えの [[trade:ID]]）の中身 ──

/** 札に見せる取引の要約（道具の結果に出た取引だけ。ID → 要約） */
export interface TradeRef {
  readonly id: string;
  /** 決済の日（YYYY-MM-DD） */
  readonly date: string;
  readonly instrument: string;
  readonly side: string;
  readonly gradeName: string;
  readonly grade: Grade | null;
}

/** 道具の結果（JSON の値）→ 結果に出た取引の要約（find_trades の行・trade_detail） */
export function refsOf(name: string, result: unknown): TradeRef[] {
  const one = (x: unknown): TradeRef | null => {
    if (!isObj(x) || typeof x.id !== 'string' || typeof x.exit_date !== 'string') return null;
    return {
      id: x.id,
      date: x.exit_date,
      instrument: typeof x.instrument === 'string' ? x.instrument : '',
      side: typeof x.side === 'string' ? x.side : '',
      gradeName: typeof x.grade_name === 'string' ? x.grade_name : badgeModel(null).label,
      grade:
        typeof x.grade === 'string' && (GRADE_KEYS as readonly string[]).includes(x.grade)
          ? (x.grade as Grade)
          : null,
    };
  };
  if (!isObj(result)) return [];
  if (name === 'trade_detail') {
    const r = one(result);
    return r ? [r] : [];
  }
  if (name === 'review_compare')
    return [result.after_trades, result.before_trades]
      .flatMap((rows) => (Array.isArray(rows) ? rows.map(one) : []))
      .filter((r): r is TradeRef => r !== null);
  if (name === 'find_trades' && Array.isArray(result.trades))
    return result.trades.map(one).filter((r): r is TradeRef => r !== null);
  return [];
}
