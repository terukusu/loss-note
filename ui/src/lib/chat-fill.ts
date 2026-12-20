// AI チャットの入力の案（#306。設計書 C88・8.2・ADR-0029 の追記）の純関数。DOM・通信・時刻を持たない。
// - 文脈の下書き（wireDraftOf）: 記録する・編集の画面の今の下書き → 本文の context.draft（API の chat_fill.check_draft の形）。
//   案にできる欄は値、本人の欄（LC・根拠が崩れる条件・LC を動かしたか・時間足を変えたか）は入っているかだけ。欄の誤りの文と
//   足りない欄の名前も添える。LC の価格・一言・決済までの行動の答えの値・画像は送らない
// - 案の道具 suggest_fields の入力の読み（parseSuggestInput）と、1 つの案の検査（checkSuggestion。押した時点の下書きで、その値を
//   入れた下書きを readDraft で読んで欄の誤りが無いか）。案にできない欄・欄の形に合わない値・空・今と同じ値は入れない
// - 案のカードの形（fillItemOf）・押したときに入れる更新（fillAction）・［元に戻す］ の戻し（undoActions = 入れた値のままの
//   欄だけ）・印「AI の案」（aiMarksOf = 入れた値のままの欄だけ）
// 案を出しても下書きは変わらない（入れるのは押したときに controller の update だけ。EPIC の終了条件 7）
import type { ExitReason, Side } from '../../../core/trade';
import { formatDateTime, fromLocalInput } from './datetime';
import {
  type Draft,
  type DraftAction,
  type DraftField,
  type DraftReading,
  FIELD_LABEL,
  OPTION_LABEL,
} from './record-form';
import type { Marks } from './statement-fill';
import { EXIT_REASON_TEXT } from './trade-view';

export const SUGGEST_TOOL = 'suggest_fields';

/** 案にできる欄（API の chat_fill.SUGGEST_FIELDS と同じ並び。明細の事実の欄と決済の理由） */
export const SUGGEST_FIELDS = [
  'instrumentName',
  'side',
  'entryPrice',
  'exitPrice',
  'quantity',
  'fxRate',
  'entryTime',
  'exitTime',
  'pnlYen',
  'feeYen',
  'exitReason',
] as const satisfies readonly DraftField[];
export type SuggestField = (typeof SUGGEST_FIELDS)[number];

/** 文脈に「入っているか」だけを添える本人の欄（値を送らない・案にできない。API の chat_fill.OWN_FIELDS） */
export const OWN_FIELDS = [
  'lc',
  'brokenCondition',
  'lcMove',
  'timeframeChange',
] as const satisfies readonly DraftField[];

/** 案にできる決済の理由（判定を変える「窓・滑り」と心理の答え「崩れる前に怖くなって」を除く。API の chat_fill.EXIT_REASONS） */
export const SUGGEST_EXIT_REASONS = [
  'lc',
  'tp',
  'brokeManual',
  'satisfied',
  'timeout',
  'other',
] as const satisfies readonly ExitReason[];

export const REJECT_WHY = ['invalid', 'same', 'empty', 'not_applicable', 'not_allowed'] as const;
export type RejectWhy = (typeof REJECT_WHY)[number];

export const MAX_SUGGESTIONS = 8;
const MAX_VALUE = 40;
const MAX_REASON = 80;
const MAX_LABEL = 40;
const MAX_ERROR = 80;
const MAX_MISSING = 16;
const FIELD_NAME = /^[A-Za-z]{1,32}$/;
// 制御文字（API の chat_fill._CONTROL と同じ）
// biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を断るための式
const CONTROL = /[\u0000-\u001f\u007f]/;

export type FillForm = 'record' | 'edit';

const isSuggestField = (s: unknown): s is SuggestField =>
  typeof s === 'string' && (SUGGEST_FIELDS as readonly string[]).includes(s);

// ── 文脈の下書き ──

export interface WireDraftField {
  readonly field: DraftField;
  readonly label: string;
  readonly filled: boolean;
  /** 案にできる欄の値（打ったままの文字） */
  readonly value?: string;
  /** 欄の誤りの文（アプリの決まった文） */
  readonly error?: string;
}

/** 本文の context.draft（API の chat_fill.check_draft の形） */
export interface WireDraft {
  readonly form: FillForm;
  /** オプションの形（L / S は自動・数量は聞かない） */
  readonly option?: true;
  readonly fields: readonly WireDraftField[];
  readonly missing: readonly string[];
}

/** 案の欄の下書きの文字（選択の欄は ID・未選択は空） */
export function rawOf(draft: Draft, field: SuggestField): string {
  const v = draft[field];
  return v === null ? '' : String(v);
}

/** この下書きで案にできる欄か（オプションの形の L / S・数量、欄が出ていない為替、固定のエントリーのイン・数量・時刻は聞かない） */
export function applicable(field: SuggestField, read: DraftReading): boolean {
  if (read.option !== undefined && (field === 'side' || field === 'quantity')) return false;
  // エントリーが 2 つ以上の振り返り待ち（#378）: イン・数量・エントリーの時刻は保存済みのまま（下書きの欄は 1 つ目の値だけ）
  if (
    read.fixedEntries !== undefined &&
    (field === 'entryPrice' || field === 'quantity' || field === 'entryTime')
  )
    return false;
  // 日付だけだった欄（#393・C116）: 時刻の案は日時の値で、日付を打ち直させない（時・分の欄だけ）ので案にしない
  if (field === 'entryTime' && read.dayFields?.entries.some((d) => d !== undefined)) return false;
  if (field === 'exitTime' && read.dayFields?.exit !== undefined) return false;
  if (field === 'fxRate') return read.currency?.fxShown === true;
  return true;
}

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

const labelOf = (field: DraftField, read: DraftReading): string => {
  if (read.option !== undefined && (field === 'entryPrice' || field === 'exitPrice')) {
    return OPTION_LABEL[field];
  }
  return FIELD_LABEL[field];
};

const ownFilled = (draft: Draft, field: (typeof OWN_FIELDS)[number]): boolean => {
  switch (field) {
    case 'lc':
      return draft.lcNone || draft.lcMaxLoss || draft.lc.trim() !== '';
    case 'brokenCondition':
      return draft.brokenCondition.trim() !== '';
    case 'lcMove':
      return draft.lcMove !== null;
    case 'timeframeChange':
      return draft.timeframeChange !== null;
  }
};

/** 今の下書き → 本文の context.draft（案にできる欄は値・本人の欄は入っているかだけ・誤りの文・足りない欄） */
export function wireDraftOf(form: FillForm, draft: Draft, read: DraftReading): WireDraft {
  const fields: WireDraftField[] = [];
  const err = (f: DraftField) => {
    const e = read.errors[f];
    return e ? { error: cut(e, MAX_ERROR) } : {};
  };
  for (const f of SUGGEST_FIELDS) {
    if (!applicable(f, read)) continue;
    const value = cut(rawOf(draft, f), MAX_VALUE);
    fields.push({
      field: f,
      label: cut(labelOf(f, read), MAX_LABEL),
      filled: value.trim() !== '',
      value,
      ...err(f),
    });
  }
  for (const f of OWN_FIELDS) {
    fields.push({
      field: f,
      label: cut(f === 'lc' && read.option ? OPTION_LABEL.lc : FIELD_LABEL[f], MAX_LABEL),
      filled: ownFilled(draft, f),
      ...err(f),
    });
  }
  return {
    form,
    ...(read.option !== undefined ? { option: true as const } : {}),
    fields,
    missing: read.missing.slice(0, MAX_MISSING).map((m) => cut(m, MAX_LABEL)),
  };
}

// ── 案の道具の入力 ──

export interface Suggestion {
  readonly field: SuggestField;
  readonly value: string;
  readonly reason: string;
}

export interface Rejected {
  readonly field: string;
  readonly why: RejectWhy;
}

export interface SuggestInput {
  readonly suggestions: readonly Suggestion[];
  /** 案にできない欄（API が通さないはずの細工。画面でも断る） */
  readonly rejected: readonly Rejected[];
}

const text = (v: unknown, limit: number): string | null =>
  typeof v === 'string' && v.trim() !== '' && v.length <= limit && !CONTROL.test(v) ? v : null;

/** suggest_fields の入力 → 案と、案にできない欄（形の誤りは null = bad_input） */
export function parseSuggestInput(input: unknown): SuggestInput | null {
  if (typeof input !== 'object' || input === null) return null;
  const keys = Object.keys(input);
  if (keys.length !== 1 || keys[0] !== 'suggestions') return null;
  const items = (input as { suggestions?: unknown }).suggestions;
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_SUGGESTIONS) return null;
  const suggestions: Suggestion[] = [];
  const rejected: Rejected[] = [];
  const seen = new Set<string>();
  for (const s of items as unknown[]) {
    if (typeof s !== 'object' || s === null) return null;
    const o = s as Record<string, unknown>;
    // 鍵は 3 つちょうど（API の check_suggest と同じ。#306 のレビュー N3）
    if (Object.keys(o).sort().join() !== 'field,reason,value') return null;
    const field = o.field;
    const value = text(o.value, MAX_VALUE);
    const reason = text(o.reason, MAX_REASON);
    if (typeof field !== 'string' || !FIELD_NAME.test(field) || seen.has(field)) return null;
    if (value === null || reason === null) return null;
    seen.add(field);
    if (!isSuggestField(field)) {
      rejected.push({ field, why: 'not_allowed' });
      continue;
    }
    suggestions.push({ field, value, reason });
  }
  return { suggestions, rejected };
}

/** 案の値を欄の文字に直す（前後の空白を除く。時刻は「YYYY-MM-DD HH:mm」も受けて T に） */
export function normalizeValue(field: SuggestField, value: string): string {
  const v = value.trim();
  if (field === 'entryTime' || field === 'exitTime') {
    return v.replace(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/, '$1T$2');
  }
  return v;
}

/** 案 → 下書きの更新（選択の欄は型に合う値だけ。合わなければ null） */
export function fillAction(field: SuggestField, value: string): DraftAction | null {
  if (field === 'side') {
    return value === 'L' || value === 'S'
      ? { type: 'set', field: 'side', value: value as Side }
      : null;
  }
  if (field === 'exitReason') {
    return (SUGGEST_EXIT_REASONS as readonly string[]).includes(value)
      ? { type: 'set', field: 'exitReason', value: value as ExitReason }
      : null;
  }
  return { type: 'set', field, value } as DraftAction;
}

/** 押した時点の下書き（と、更新したらどう読まれるか） */
export interface FillView {
  readonly draft: Draft;
  readonly read: DraftReading;
  readonly readAfter: (action: DraftAction) => DraftReading;
}

/**
 * 1 つの案の検査（null = 入れられる）。空・この取引の形で聞かない欄・型に合わない値・今と同じ値・入れた下書きで
 * その欄に誤り（readDraft）が出る値は入れない。ほかの欄の誤りでは止めない
 */
export function checkSuggestion(
  s: { readonly field: string; readonly value: string },
  view: FillView,
): RejectWhy | null {
  if (!isSuggestField(s.field)) return 'not_allowed';
  const field = s.field;
  const value = normalizeValue(field, s.value);
  if (value === '') return 'empty';
  if (!applicable(field, view.read)) return 'not_applicable';
  if (field === 'exitReason' && (value === 'gapSlip' || value === 'fearEarly')) {
    return 'not_allowed';
  }
  const action = fillAction(field, value);
  if (action === null) return 'invalid';
  if (rawOf(view.draft, field) === value) return 'same';
  if ((field === 'entryTime' || field === 'exitTime') && fromLocalInput(value) === undefined) {
    return 'invalid';
  }
  const after = view.readAfter(action);
  return after.errors[field] === undefined ? null : 'invalid';
}

/** 画面で入れられなかった理由の 1 行（カード） */
export function rejectText(why: RejectWhy, error?: string): string {
  switch (why) {
    case 'invalid':
      return error ? `入れられません（${error}）` : '欄の形に合わないため入れられません';
    case 'same':
      return '今の値と同じです';
    case 'empty':
      return '値が空のため入れられません';
    case 'not_applicable':
      return 'この取引では使わない欄です';
    case 'not_allowed':
      return 'この欄は AI の案では入れられません';
  }
}

// ── 案のカード ──

/** 欄の値の見せ方（空は「—」・L / S・決済の理由は名前・時刻は 2026/11/20 09:30） */
export function displayOf(field: SuggestField, raw: string): string {
  const v = raw.trim();
  if (v === '') return '—';
  if (field === 'exitReason') return EXIT_REASON_TEXT[v as ExitReason] ?? v;
  if (field === 'entryTime' || field === 'exitTime') {
    const ms = fromLocalInput(v);
    return ms === undefined ? v : formatDateTime(ms);
  }
  return v;
}

export type FillStatus = 'pending' | 'applied' | 'failed';

/** カードの 1 件 */
export interface FillItem {
  readonly field: SuggestField;
  readonly label: string;
  /** 入れる値（欄の文字） */
  readonly value: string;
  readonly reason: string;
  /** 案を出したときの今の値（見せ方） */
  readonly before: string;
  /** 案の値（見せ方） */
  readonly after: string;
  readonly status: FillStatus;
  /** 入れられなかった理由の 1 行 */
  readonly note?: string;
}

/** 答えの下のカードの組（どの下書きの案か） */
export interface FillSet {
  /** 案を出した下書きの場所（controller ごとの番号と下書きの鍵。chat-fill-host.ts の slotOf） */
  readonly target: string;
  readonly form: FillForm;
  readonly items: readonly FillItem[];
  /** 直前に入れた欄（［元に戻す］ の戻し先。入れる前の値と入れた値） */
  readonly undo?: readonly UndoEntry[];
}

export interface UndoEntry {
  readonly field: SuggestField;
  readonly before: string;
  readonly value: string;
  /** 入れる前の欄の値・明細の印・触った印（controller の fillMemo。［元に戻す］ で印ごと戻す。#306 のレビュー B2） */
  readonly memo?: unknown;
}

/** 検査を通った案 → カードの 1 件 */
export function fillItemOf(s: Suggestion, view: FillView): FillItem {
  const value = normalizeValue(s.field, s.value);
  return {
    field: s.field,
    label: labelOf(s.field, view.read),
    value,
    reason: s.reason.trim(),
    before: displayOf(s.field, rawOf(view.draft, s.field)),
    after: displayOf(s.field, value),
    status: 'pending',
  };
}

/** 案の道具の結果（AI へ返す tool_result の content。API の chat_fill.check_result の形） */
export function suggestResultText(shown: number, rejected: readonly Rejected[]): string {
  return JSON.stringify({ shown_count: shown, rejected: rejected.slice(0, MAX_SUGGESTIONS) });
}

/**
 * 1 回の発言の案の組を足す（同じ欄の案は後のものに替える。8 件まで）
 */
export function mergeItems(
  prev: readonly FillItem[],
  next: readonly FillItem[],
): readonly FillItem[] {
  const out = prev.filter((p) => !next.some((n) => n.field === p.field));
  return [...out, ...next].slice(0, MAX_SUGGESTIONS);
}

/** ［元に戻す］ で戻す欄（入れた値のままの欄だけ。本人がその後に書き換えた欄は戻さない）。入れた順の逆 */
export function undoable(draft: Draft, undo: readonly UndoEntry[]): UndoEntry[] {
  return undo.filter((u) => rawOf(draft, u.field) === u.value).reverse();
}

/** 印「AI の案」（入れた値のままの欄だけ。保存の本文・判定には入らない） */
export function aiMarksOf(draft: Draft, filled: ReadonlyMap<SuggestField, string>): Marks {
  const out: Partial<Record<DraftField, 'ai'>> = {};
  for (const [f, v] of filled) if (rawOf(draft, f) === v) out[f] = 'ai';
  return out;
}

/** 案を入れられない理由（今の画面が案を出した下書きでない）の 1 行 */
export function unavailableText(form: FillForm): string {
  return form === 'record' ? '記録する画面で入れられます' : 'この取引の編集の画面で入れられます';
}

export const FILL_TITLE = '入力の案';
export const FILL_APPLY = '入れる';
export const FILL_APPLY_ALL = '全部入れる';
export const FILL_UNDO = '元に戻す';
export const FILL_APPLIED = '入れました';
/** 案を入れた後の 1 行（保存は本人だけ） */
export const FILL_SAVE_NOTE = '保存はまだです。画面の ［記録する］・［保存］ で保存します。';
