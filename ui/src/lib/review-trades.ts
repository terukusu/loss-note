// 振り返りの次の画面「期間の取引」（`/review/trades?period=…&emotion=<ID>` / `&after=winStreak`。#185。設計書 9.2・9.4）の
// 絞り方の URL と表示の形。取引の詳細の心理のチップの行き先（tradeEmotionHref。#188）もここ。DOM・通信に触れない。
// 対象は気づき（insight-view.ts）と同じ: 消した印を外し、範囲の外を落とし、取り込みは切り替えに従う。心理は気づきの行に数えた取引
// （そのタグが付いた取引）、連勝の後は core の afterWinStreak の取引。並びは取引の一覧と同じ（決済の新しい順）。
// 要約は気づきの行・連勝の後のカードと同じ文（summaryOf）。URL の心理は一覧（C55）の ID だけを通す（知らない値は「該当なし」）
// Good / More（#221）: 話題（`&good=<ID>` / `&more=<ID>`。その側の一覧（C58）の ID だけ）と自分で書いた行（`&notes=good|more`）
// 崩れの取引（#228。`&tier=off`。判定が B・危ない勝ち・C = core の runKindOf が off。振り返りの「崩れの取引を見る ›」から）
// 崩れ方（#239・C68。`&reason=<種類>`。判定の崩れの理由がその種類の取引。崩れの理由の 8 種の ID だけ通す。要約は率を出さない）
// 銘柄（#141・C91。`&instrument=<銘柄の ID>`。その銘柄の今のまとまり（C89）の取引。一覧に無い銘柄の取引は `&instrument=_unknown`。
// 値は銘柄の ID の形（英数字 40 字まで）か `_unknown` だけ通す。題はまとまりの名前）
// 両建てのまとまり（#268・6.5）: 気づきと同じ単位で 1 件。行は最初の本玉の 1 行（まとまりの判定の札・R・リスク・決済の日付、
// 銘柄の後ろに「· 両建て」）で、ほかのメンバーの行は出さない（行の数 = 要約の件数）。並びはまとまりの決済の時刻。押すと最初の本玉の詳細
import {
  type EmotionTagId,
  isEmotionTagId,
  normalizeEmotions,
  OVERCONFIDENT,
} from '../../../core/emotion-tags';
import { instrumentGroupIndexOf, instrumentGroups } from '../../../core/instrument-group';
import type { AccountRecord, InstrumentRecord, StoredTrade } from '../../../core/record';
import {
  isTopicOf,
  normalizeReflection,
  REFLECTION_SIDES,
  type ReflectionSide,
  type ReflectionTopicId,
} from '../../../core/reflection';
import {
  afterWinStreak,
  type BreachKind,
  isBreachKind,
  type ReviewItem,
  reviewPeriod,
  runKindOf,
} from '../../../core/review';
import type { GroupUnit } from '../../../core/review-group';
import { badgeModel } from './badge';
import { formatDate } from './datetime';
import { EMOTION_TEXT } from './emotion-tags';
import { formatPct, formatR } from './format';
import {
  insightUnitItems,
  labeledSummaryOf,
  NOTES_ROW_NAME,
  reasonLabeledSummaryOf,
  reasonSummaryOf,
  STREAK_NONE,
  STREAK_TITLE,
  summaryOf,
  UNKNOWN_INSTRUMENT_TRAIL,
} from './insight-view';
import {
  type PeriodRange,
  type PeriodSelection,
  periodAround,
  periodSearch,
  type WhyKey,
} from './period';
import { BREACH_NAME } from './reasons';
import { RISK_NOTE } from './record-form';
import { REFLECTION_SIDE_TEXT, REFLECTION_TOPIC_NAME } from './reflection';
import type { ReviewState } from './review-controller';
import {
  type GroupSource,
  newestFirst,
  type ReviewUnit,
  reviewUnits,
  unitId,
  unitIdsByTrade,
  unitTrade,
} from './review-units';
import { GROUP_SUFFIX, TRUNCATED } from './review-view';
import {
  MISSING,
  sideTextOf,
  type TradeRow,
  tradeRow,
  UNKNOWN_INSTRUMENT,
  withSide,
} from './trade-view';

/** 経路の名前（上の帯の「‹ 期間の取引」・知らない絞り方の題） */
export const REVIEW_TRADES_NAME = '期間の取引';
/** 該当の取引が無い（知らない絞り方・0 件） */
export const REVIEW_TRADES_NONE = 'この期間に該当する取引はありません';

/** 一覧に無い銘柄の行の該当なし（#141 のレビュー N3） */
export const UNKNOWN_INSTRUMENT_NONE = 'この期間に銘柄が見つからない取引はありません';

/** 崩れの取引の題（#228） */
export const OFF_TITLE = '崩れの取引';
/** 振り返りの押せる行「崩れの取引を見る ›」（#228。#142 の「崩れの取引を見る」） */
export const OFF_LINK = '崩れの取引を見る';

/**
 * 絞り方: 心理（気づきの行）か、連勝の後（連勝の後のカード）か、Good / More の話題・自分で書いた行（#221）か、
 * 崩れの取引（#228）
 */
export type TrailFilter =
  | { readonly kind: 'emotion'; readonly id: EmotionTagId }
  | { readonly kind: 'winStreak' }
  | { readonly kind: 'off' }
  | { readonly kind: 'reason'; readonly id: BreachKind }
  /** 銘柄のまとまり（#141。id = まとまりの中の銘柄の ID か UNKNOWN_INSTRUMENT_TRAIL） */
  | { readonly kind: 'instrument'; readonly id: string }
  | { readonly kind: 'topic'; readonly side: ReflectionSide; readonly id: ReflectionTopicId }
  | { readonly kind: 'notes'; readonly side: ReflectionSide };

const AFTER_WIN_STREAK = 'winStreak';
const NOTES = 'notes';
const TIER = 'tier';
const REASON = 'reason';
const INSTRUMENT = 'instrument';
/** 銘柄の ID の形（API の ID_PATTERN = 英数字 40 字まで。合成のデータの「-」も通す。`_unknown` とは重ならない） */
const INSTRUMENT_ID = /^[A-Za-z0-9-]{1,40}$/;
const TIER_OFF = 'off';

/**
 * URL の検索部分 → 絞り方（心理は一覧の ID だけ、話題はその側の一覧の ID だけ、崩れ方は崩れの理由の 8 種だけ、銘柄は銘柄の ID の形か
 * `_unknown` だけ。前から 心理 → Good → More → 自分で書いた行 → 崩れ方 → 銘柄 → 崩れの取引 → 連勝の後 の順に最初にある鍵で決め、
 * その値が通らなければ null。どれでもなければ null）
 */
export function parseTrail(search: string): TrailFilter | null {
  const q = new URLSearchParams(search);
  const emotion = q.get('emotion');
  if (emotion !== null) return isEmotionTagId(emotion) ? { kind: 'emotion', id: emotion } : null;
  for (const side of REFLECTION_SIDES) {
    const id = q.get(side);
    if (id !== null) return isTopicOf(side, id) ? { kind: 'topic', side, id } : null;
  }
  const notes = q.get(NOTES);
  if (notes !== null) {
    return (REFLECTION_SIDES as readonly string[]).includes(notes)
      ? { kind: 'notes', side: notes as ReflectionSide }
      : null;
  }
  const reason = q.get(REASON);
  if (reason !== null) return isBreachKind(reason) ? { kind: 'reason', id: reason } : null;
  const instrument = q.get(INSTRUMENT);
  if (instrument !== null) {
    return instrument === UNKNOWN_INSTRUMENT_TRAIL || INSTRUMENT_ID.test(instrument)
      ? { kind: 'instrument', id: instrument }
      : null;
  }
  const tier = q.get(TIER);
  if (tier !== null) return tier === TIER_OFF ? { kind: 'off' } : null;
  return q.get('after') === AFTER_WIN_STREAK ? { kind: 'winStreak' } : null;
}

/**
 * 絞り方 → 戻る先の振り返りの「何で崩れたか」の切り替え（#228）: More / Good の行から来たらその側、崩れ方の行から来たら崩れ方
 * （#239）、銘柄の行から来たら銘柄（#141）、ほか（心理・連勝の後・崩れの取引・知らない絞り方）は心理
 */
export function whyOfTrail(filter: TrailFilter | null): WhyKey {
  if (filter?.kind === 'reason') return 'reason';
  if (filter?.kind === 'instrument') return 'instrument';
  return filter && (filter.kind === 'topic' || filter.kind === 'notes') ? filter.side : 'emotion';
}

/**
 * 取引の詳細から来た印の **鍵 via と値 trade**（`&via=trade`。期間は自動で決めたと範囲の行で言う。#188）。
 * 下の元の取引の ID の **鍵 trade**（`&trade=<ID>`）とは別物: 同じ語が `via=trade&trade=x-emo` のように鍵と値に出るが、
 * 印は isFromTrade（via の値を見る）、ID は originOf（trade の値を見る）だけが読む。印の値は前からの URL（#188）と同じに保つ
 */
const VIA = 'via';
const VIA_TRADE = 'trade';
/** 押して来た元の取引の ID の鍵（`&trade=<ID>`。一覧のその行に札「この取引」を付ける。#194）。上の印の値とは別 */
const ORIGIN = 'trade';
/** 元の取引の行の札 */
export const ORIGIN_BADGE = 'この取引';

/**
 * 選んだ期間 + 絞り方 → 期間の取引の URL（期間の検索部分は振り返りのタブと同じ。parsePeriod・parseTrail と往復で同じ）。
 * fromTrade = 取引の詳細の心理のチップから（期間は periodAround で自動。`&via=trade`）。期間を選び直すと印は外れる。
 * trade = 押して来た元の取引の ID（`&trade=`。#194）。期間を選び直しても呼ぶ側が渡し続ける（元の取引は変わらない）
 */
export function reviewTradesHref(
  sel: PeriodSelection,
  filter: TrailFilter,
  opts: { readonly fromTrade?: boolean; readonly trade?: string | null } = {},
): string {
  const q = new URLSearchParams(periodSearch(sel).slice(1));
  if (filter.kind === 'emotion') q.set('emotion', filter.id);
  else if (filter.kind === 'topic') q.set(filter.side, filter.id);
  else if (filter.kind === 'notes') q.set(NOTES, filter.side);
  else if (filter.kind === 'reason') q.set(REASON, filter.id);
  else if (filter.kind === 'instrument') q.set(INSTRUMENT, filter.id);
  else if (filter.kind === 'off') q.set(TIER, TIER_OFF);
  else q.set('after', AFTER_WIN_STREAK);
  if (opts.fromTrade) q.set(VIA, VIA_TRADE);
  if (opts.trade) q.set(ORIGIN, opts.trade);
  return `/review/trades?${q.toString()}`;
}

/** URL の検索部分 → 取引の詳細から来た（期間を自動で決めた）か */
export function isFromTrade(search: string): boolean {
  return new URLSearchParams(search).get(VIA) === VIA_TRADE;
}

/**
 * URL の検索部分 → 押して来た元の取引の ID（無い・空なら null）。外から入る値なので、一覧の行の ID と比べるだけで、
 * 画面の文字にも要求にも使わない（#194）
 */
export function originOf(search: string): string | null {
  const id = new URLSearchParams(search).get(ORIGIN);
  return id ? id : null;
}

/**
 * 範囲の行の頭に添える期間の名前（#188。取引の詳細から来て期間を自動で決めたときだけ。ほかは null = 日付だけ）:
 * 「3 か月」なら「この取引を含む 3 か月」、決済の日までの指定の期間なら「この取引までの 3 か月」
 */
export function autoPeriodLead(sel: PeriodSelection, fromTrade: boolean): string | null {
  if (!fromTrade) return null;
  if (sel.key === '3m') return 'この取引を含む 3 か月';
  if (sel.key === 'custom') return 'この取引までの 3 か月';
  return null;
}

/**
 * 取引の詳細の心理のチップの行き先（#188。設計書 9.4）: その心理で絞った期間の取引。期間は決済の日を含む 3 か月（periodAround）、
 * 取り込んだ取引なら取り込みを含める（押した取引が一覧に入る）。押した取引の ID を持たせ、一覧のその行に札を付ける（#194）
 */
export function tradeEmotionHref(trade: StoredTrade, id: EmotionTagId, now: number): string {
  const imports = trade.record.source === 'import';
  return reviewTradesHref(
    periodAround(trade.record.exit.time, now, imports),
    { kind: 'emotion', id },
    { fromTrade: true, trade: trade.id },
  );
}

/** 自分で書いた行の絞り方の題（「More の自分で書いた行」。#221） */
export function notesTitle(side: ReflectionSide): string {
  return `${REFLECTION_SIDE_TEXT[side].name} の${NOTES_ROW_NAME}`;
}

/**
 * 銘柄の絞り方のまとまり（#141）: 一覧に無い銘柄の行 = unknown、銘柄の ID がまとまりにある = そのまとまり、ほか（一覧に無い ID・
 * 銘柄の一覧が読めていない）= null
 */
function instrumentTrailOf(
  id: string,
  instruments: readonly InstrumentRecord[],
):
  | { readonly kind: 'unknown' }
  | { readonly kind: 'group'; readonly key: string; readonly label: string }
  | null {
  if (id === UNKNOWN_INSTRUMENT_TRAIL) return { kind: 'unknown' };
  const g = instrumentGroupIndexOf(instrumentGroups(instruments)).get(id);
  return g ? { kind: 'group', key: g.key, label: g.label } : null;
}

/**
 * 絞り方の題（心理の名前・「連勝の後」・話題の名前・「More の自分で書いた行」・銘柄のまとまりの名前。知らない絞り方は「期間の取引」）。
 * 銘柄は銘柄の一覧で名前を決める（一覧が無い・当たらなければ「期間の取引」）
 */
export function trailTitle(
  filter: TrailFilter | null,
  instruments: readonly InstrumentRecord[] = [],
): string {
  if (filter === null) return REVIEW_TRADES_NAME;
  switch (filter.kind) {
    case 'emotion':
      return EMOTION_TEXT[filter.id].name;
    case 'topic':
      return REFLECTION_TOPIC_NAME[filter.id];
    case 'notes':
      return notesTitle(filter.side);
    case 'winStreak':
      return STREAK_TITLE;
    case 'off':
      return OFF_TITLE;
    case 'reason':
      return BREACH_NAME[filter.id];
    case 'instrument': {
      const t = instrumentTrailOf(filter.id, instruments);
      return t === null ? REVIEW_TRADES_NAME : t.kind === 'unknown' ? UNKNOWN_INSTRUMENT : t.label;
    }
  }
}

export interface ReviewTradesModel {
  readonly title: string;
  /** 期間の範囲の取り込んだ取引の数（絞り方・取り込みの切り替えの前。期間のシートの切り替えを出すか。#142） */
  readonly importCount: number;
  /** 押した行と同じ要約（「5 件 · 0%（0 / 5）· 余計に失った分 −1.8R」）。該当なしは null */
  readonly summary: string | null;
  /** 画面に出す名前つきの要約の組（「5 件」「計画どおり率 0%（0 / 5）」「余計に失った分 −1.8R」）。該当なしは空 */
  readonly summaryParts: readonly string[];
  /**
   * 行ごとの心理の添え（取引の ID → 「調子に乗った・取り戻したい ほか 1」）。心理で絞った画面では絞った心理を省く。
   * 連勝の後では「調子に乗った」を先に出す。心理の無い行は無い（#185 デザインレビュー 3）
   */
  readonly notes: Readonly<Record<string, string>>;
  /** 期間の取引が上限（2,000 件）を超えたときの文（気づき・規律と同じ。C44）。超えなければ null */
  readonly truncatedText: string | null;
  /** 札「この取引」を付ける行の ID（URL の元の取引が行にあるときだけ。無い・当たらないなら null。#194） */
  readonly origin: string | null;
  /** 決済の新しい順の行 */
  readonly rows: readonly TradeRow[];
  readonly empty: boolean;
  /** 該当なしの文（行があれば null） */
  readonly emptyText: string | null;
}

/** 該当なしの文（絞りが分かるときは何で絞ったかを言う。#185 デザインレビュー 7） */
function noneTextOf(
  filter: TrailFilter | null,
  instruments: readonly InstrumentRecord[] = [],
): string {
  if (filter === null) return REVIEW_TRADES_NONE;
  if (filter.kind === 'instrument') {
    if (filter.id === UNKNOWN_INSTRUMENT_TRAIL) return UNKNOWN_INSTRUMENT_NONE;
    const title = trailTitle(filter, instruments);
    return title === REVIEW_TRADES_NAME
      ? REVIEW_TRADES_NONE
      : `この期間に「${title}」の取引はありません`;
  }
  if (filter.kind === 'winStreak') return STREAK_NONE;
  if (filter.kind === 'off') return `この期間に${OFF_TITLE}はありません`;
  if (filter.kind === 'reason') return `この期間に「${trailTitle(filter)}」の取引はありません`;
  if (filter.kind === 'notes') {
    return `この期間に ${REFLECTION_SIDE_TEXT[filter.side].name} を自分で書いた取引はありません`;
  }
  return `この期間に「${trailTitle(filter)}」を付けた取引はありません`;
}

/** 心理の添えに出す名前の数（超えた分は「ほか N」） */
const NOTE_NAMES = 2;

/**
 * Good / More の絞り方の行の添え（#221）: 話題 = 同じ側のほかの話題（一覧の順・2 つまで + 「ほか N」）、自分で書いた行 = 最初の行を
 * かぎ括弧で（2 行以上なら「ほか N 行」）。文は利用者が書いたものなので、画面はテキストのノードで出す
 */
function reflectionNoteOf(
  t: StoredTrade,
  filter: { readonly side: ReflectionSide; readonly id?: ReflectionTopicId },
): string | null {
  const part = normalizeReflection(t.reflection)[filter.side];
  if (filter.id === undefined) {
    const [first, ...rest] = part.notes;
    if (first === undefined) return null;
    return rest.length > 0 ? `「${first}」ほか ${rest.length} 行` : `「${first}」`;
  }
  const topics = part.topics.filter((id) => id !== filter.id);
  if (topics.length === 0) return null;
  const names = topics.slice(0, NOTE_NAMES).map((id) => REFLECTION_TOPIC_NAME[id]);
  const more = topics.length - NOTE_NAMES;
  return more > 0 ? `${names.join('・')} ほか ${more}` : names.join('・');
}

/** 名前の並び（2 つまで + 「ほか N」） */
function namesNote(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const more = names.length - NOTE_NAMES;
  const head = names.slice(0, NOTE_NAMES).join('・');
  return more > 0 ? `${head} ほか ${more}` : head;
}

function noteOf(t: StoredTrade, filter: TrailFilter, item: ReviewItem | undefined): string | null {
  if (filter.kind === 'reason') {
    // 崩れ方の絞り方の行の添え（#239）: 同じ取引のほかの崩れ方（5.3 の表の順）
    const kinds = (item?.reasons ?? []).filter((k) => k !== filter.id);
    return namesNote(kinds.map((k) => BREACH_NAME[k]));
  }
  if (filter.kind === 'topic') return reflectionNoteOf(t, filter);
  if (filter.kind === 'notes') return reflectionNoteOf(t, { side: filter.side });
  let tags: EmotionTagId[] = normalizeEmotions(t.emotionTags);
  if (filter.kind === 'emotion') tags = tags.filter((id) => id !== filter.id);
  else if (filter.kind === 'winStreak' && tags.includes(OVERCONFIDENT)) {
    tags = [OVERCONFIDENT, ...tags.filter((id) => id !== OVERCONFIDENT)];
  }
  if (tags.length === 0) return null;
  const names = tags.slice(0, NOTE_NAMES).map((id) => EMOTION_TEXT[id].name);
  const more = tags.length - NOTE_NAMES;
  return more > 0 ? `${names.join('・')} ほか ${more}` : names.join('・');
}

/** 絞り方に当たる集計の 1 件（対象 = 取り込みの切り替えの後） */
function pick(
  items: readonly ReviewItem[],
  filter: TrailFilter,
  includeImports: boolean,
  instruments: readonly InstrumentRecord[],
): ReviewItem[] {
  const target = includeImports ? [...items] : items.filter((i) => !i.imported);
  if (filter.kind === 'instrument') {
    // 銘柄のまとまり（#141）: 振り返りの銘柄の行と同じまとまり（銘柄の今の値。C89 の R5）
    const t = instrumentTrailOf(filter.id, instruments);
    if (t === null) return [];
    const index = instrumentGroupIndexOf(instrumentGroups(instruments));
    return target.filter((i) => {
      const g = index.get(i.instrumentId ?? '');
      return t.kind === 'unknown' ? g === undefined : g?.key === t.key;
    });
  }
  if (filter.kind === 'emotion') return target.filter((i) => i.emotions?.includes(filter.id));
  if (filter.kind === 'topic') {
    return target.filter((i) => i.reflection?.[filter.side].topics.includes(filter.id));
  }
  if (filter.kind === 'notes') {
    return target.filter((i) => (i.reflection?.[filter.side].notes.length ?? 0) > 0);
  }
  if (filter.kind === 'off') return target.filter((i) => runKindOf(i.grade) === 'off');
  if (filter.kind === 'reason') return target.filter((i) => i.reasons?.includes(filter.id));
  const ids = afterWinStreak(target, { includeImports: true });
  return target.filter((i) => ids.has(i.id));
}

/** 行の添えに使う取引（まとまりは最初の本玉に、まとまりの心理・Good / More の和を写したもの） */
function noteTrade(u: ReviewUnit, item: ReviewItem | undefined): StoredTrade {
  const t = unitTrade(u);
  if (u.kind === 'trade') return t;
  const { emotionTags: _e, reflection: _r, ...rest } = t;
  return {
    ...rest,
    ...(item?.emotions === undefined ? {} : { emotionTags: item.emotions }),
    ...(item?.reflection === undefined ? {} : { reflection: item.reflection }),
  };
}

/**
 * まとまりの行（最初の本玉の行に、まとまりの判定の札・R・リスク・決済の時刻。銘柄の後ろに「· 両建て」。6.5）。
 * 取引の一覧の行の形（tradeRow）を使い、まとまりの値だけを差し替える
 */
function groupRow(
  g: GroupUnit<StoredTrade>,
  instruments: readonly InstrumentRecord[],
  accounts: readonly AccountRecord[],
): TradeRow {
  const base = tradeRow(g.lead, instruments, accounts);
  const ev = g.evaluation;
  const grade = g.item.grade;
  const badge = badgeModel(grade);
  const r = g.item.r;
  const riskPct = ev.ok ? ev.riskPct : undefined;
  const rText = r === undefined ? MISSING : formatR(r);
  const rNote = r === undefined ? (g.noLc ? RISK_NOTE.noLc : RISK_NOTE.invalid) : null;
  const riskText = riskPct === undefined ? MISSING : formatPct(riskPct);
  // リスクが出ない理由（単独の行の riskNoteOf と同じ文言: LC が無い → 資金の未設定 → 計算できない）
  const noCapital = g.trades.some(
    (t) => g.lead.record.side === t.record.side && t.snapshot.capitalYen == null,
  );
  const riskNote =
    riskPct === undefined
      ? g.noLc
        ? RISK_NOTE.noLc
        : noCapital
          ? RISK_NOTE.noCapital
          : RISK_NOTE.invalid
      : null;
  const instrumentName = `${base.instrumentName}${GROUP_SUFFIX}`;
  const exitTime = g.item.exitTime;
  const d = new Date(exitTime);
  const dateText = formatDate(exitTime);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  return {
    ...base,
    grade,
    badge,
    rText,
    r: r ?? null,
    rNote,
    riskText,
    riskNote,
    instrumentName,
    dateText,
    dateIso: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
    exitTime,
    label: `${dateText} ${withSide(instrumentName, sideTextOf(g.lead, 'full'))}${base.accountName === undefined ? '' : ` ${base.accountName}`} ${badge.label} R ${rNote ?? rText} リスク ${riskNote ?? riskText}`,
  };
}

/** 期間の取引（範囲つきの一覧の応答）→ 期間の取引の画面の表示の形 */
export function reviewTradesModel(
  trades: readonly StoredTrade[],
  opts: GroupSource & {
    readonly hidden: ReadonlySet<string>;
    readonly includeImports: boolean;
    readonly range?: { readonly from: number; readonly to: number };
    readonly filter: TrailFilter | null;
    readonly instruments: readonly InstrumentRecord[];
    readonly accounts?: readonly AccountRecord[];
    readonly truncated?: boolean;
    /** URL の元の取引の ID（originOf） */
    readonly origin?: string | null;
  },
): ReviewTradesModel {
  const title = trailTitle(opts.filter, opts.instruments);
  const truncatedText = opts.truncated ? TRUNCATED : null;
  const none: ReviewTradesModel = {
    title,
    importCount: 0,
    summary: null,
    summaryParts: [],
    rows: [],
    notes: {},
    empty: true,
    emptyText: noneTextOf(opts.filter, opts.instruments),
    truncatedText,
    origin: null,
  };
  if (opts.filter === null) return none;
  const units = reviewUnits(trades, opts);
  const items = insightUnitItems(units);
  const importCount = items.filter((i) => i.imported).length;
  const picked = pick(items, opts.filter, opts.includeImports, opts.instruments);
  if (picked.length === 0) return { ...none, importCount };
  const ids = new Set(picked.map((i) => i.id));
  const filter = opts.filter;
  const shown = units.filter((u) => ids.has(unitId(u))).sort(newestFirst);
  const rows = shown.map((u) =>
    u.kind === 'trade'
      ? tradeRow(u.trade, opts.instruments, opts.accounts ?? [])
      : groupRow(u.group, opts.instruments, opts.accounts ?? []),
  );
  const byId = new Map(picked.map((i) => [i.id, i]));
  const notes: Record<string, string> = {};
  for (const u of shown) {
    const id = unitId(u);
    const n = noteOf(noteTrade(u, byId.get(id)), filter, byId.get(id));
    if (n !== null) notes[id] = n;
  }
  // URL の元の取引がまとまりのメンバーなら、まとまりの行（最初の本玉の行）に札を付ける
  const origin = opts.origin ? unitIdsByTrade(shown).get(opts.origin) : undefined;
  const v = reviewPeriod(picked, { includeImports: true });
  const reason = filter.kind === 'reason';
  return {
    title,
    importCount,
    summary: reason ? reasonSummaryOf(v) : summaryOf(v),
    summaryParts: reason ? reasonLabeledSummaryOf(v) : labeledSummaryOf(v),
    rows,
    notes,
    empty: false,
    emptyText: null,
    truncatedText,
    origin: origin !== undefined && ids.has(origin) ? origin : null,
  };
}

/** 画面の状態 → 表示の形（insightModelFor と同じ: 読み終えた範囲が今の期間の範囲と同じときだけ。null = 読み込み中） */
export function reviewTradesModelFor(
  state: ReviewState,
  range: PeriodRange,
  opts: {
    readonly hidden: ReadonlySet<string>;
    readonly includeImports: boolean;
    readonly filter: TrailFilter | null;
    readonly instruments: readonly InstrumentRecord[];
    readonly accounts?: readonly AccountRecord[];
    readonly origin?: string | null;
  },
): ReviewTradesModel | null {
  if (state.phase !== 'ready' || !range.ok) return null;
  if (state.range.from !== range.from || state.range.to !== range.to) return null;
  return reviewTradesModel(state.trades, {
    ...opts,
    range: state.range,
    truncated: state.truncated,
    groups: state.groups,
    groupMembers: state.groupMembers,
  });
}
