// 気づき（#86・設計書 4.4・9.2・C96・ADR-0031）の純関数。DOM・通信を持たない。
// - 記録の形: 日付（暦の日 YYYY-MM-DD）・内容（1〜1,000 字・改行可）・関係する取引の ID（0〜20 件）。取引と別の記録
// - 一覧の並びは API と同じ（日付の新しい順 → 作った時刻の新しい順 → ID）
// - 結んだ取引が消えたら ID は残る。画面は今ある取引の行と「削除した取引 N 件」を出す
import type { AccountRecord, InstrumentRecord, StoredTrade } from '../../../core/record';
import { ymdOf, ymdText } from './period';
import { positionGroupIdOf } from './review-units';
import { type TradeRow, tradeRow } from './trade-view';

export const NOTES_PATH = '/api/notes';
/** 気づきの画面（振り返りの次の画面） */
export const NOTES_HREF = '/review/notes';
/** 内容の上限（コードポイント。API の notes.MAX_TEXT と同じ） */
export const NOTE_MAX_TEXT = 1_000;
/** 関係する取引の上限（API の notes.MAX_TRADES と同じ） */
export const NOTE_MAX_TRADES = 20;
/** 関係する取引の候補の 1 回の読み込みの件数（取引の一覧の 1 ページ） */
export const NOTE_PICK_PAGE = 30;

export interface NoteRecord {
  readonly id: string;
  readonly date: string;
  readonly text: string;
  readonly tradeIds: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface NoteBody {
  readonly date: string;
  readonly text: string;
  readonly tradeIds: readonly string[];
}

export interface NoteList {
  readonly notes: readonly NoteRecord[];
  /** 気づきが結ぶ取引のうち今あるもの */
  readonly trades: readonly StoredTrade[];
  readonly truncated: boolean;
}

export const NOTES_TEXT = {
  title: '気づき',
  add: '気づきを書く',
  addShort: '＋ 気づき',
  lead: '取引と 1 対 1 でない気づきを、思いついたときに残せます。関係する取引を結ぶと、ここからたどれます。',
  empty:
    'まだ気づきはありません。取引の振り返りで気づいたことや、相場を見ていて思ったことを 1 行から残せます。',
  sheetNew: '気づきを書く',
  sheetEdit: '気づきを編集',
  date: '日付',
  text: '内容',
  textHint: '改行できます。1,000 字まで。',
  trades: '関係する取引（任意）',
  tradesHint: '20 件まで。直近の取引から選びます。',
  pickMore: 'さらに読み込む',
  pickNone: '選べる取引はまだありません。',
  save: '保存',
  saving: '保存しています…',
  remove: '削除',
  removed: '気づきを削除しました',
  undo: '元に戻す',
  undoing: '戻しています…',
  undoFailed: '戻せませんでした。結んだ取引が消えた可能性があります。',
  loadFailed: '気づきを読み込めませんでした。',
  saveFailed: '保存できませんでした。通信状況を確認して、もう一度 ［保存］ を押してください。',
  removeFailed: '削除できませんでした。通信状況を確認して、もう一度操作してください。',
  notFound: '結ぶ取引か気づきが見つかりませんでした。画面を読み直してください。',
  invalid: '内容に保存できない文字があります。内容を確認してください。',
  stashed: '書きかけの気づきがあります',
  resume: '続きを書く',
  discard: '破棄',
  truncated: '新しい 1,000 件だけを表示しています。',
} as const;

const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function noteOf(v: unknown): NoteRecord | null {
  if (v === null || typeof v !== 'object') return null;
  const n = v as Record<string, unknown>;
  if (!isStr(n.id) || !isStr(n.date) || !isStr(n.text) || !Array.isArray(n.tradeIds)) return null;
  if (!n.tradeIds.every(isStr) || !isNum(n.createdAt) || !isNum(n.updatedAt)) return null;
  return {
    id: n.id,
    date: n.date,
    text: n.text,
    tradeIds: n.tradeIds,
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
  };
}

/** 1 件の応答（作る・直す）の検査。形が違えば null */
export function parseNote(body: unknown): NoteRecord | null {
  return noteOf(body);
}

/** 一覧の応答の検査（形が違えば null。中身の文字は持ち出さない） */
export function parseNoteList(body: unknown): NoteList | null {
  if (body === null || typeof body !== 'object') return null;
  const b = body as { items?: unknown; trades?: unknown; truncated?: unknown };
  if (!Array.isArray(b.items) || !Array.isArray(b.trades)) return null;
  const notes: NoteRecord[] = [];
  for (const it of b.items) {
    const n = noteOf(it);
    if (!n) return null;
    notes.push(n);
  }
  const trades = b.trades.filter(
    (t): t is StoredTrade =>
      t !== null && typeof t === 'object' && isStr((t as { id?: unknown }).id),
  );
  return { notes: sortNotes(notes), trades, truncated: b.truncated === true };
}

/** 日付の新しい順 → 作った時刻の新しい順 → ID の昇順（API の notes.sort_key と同じ）。入力は変えない */
export function sortNotes(ns: readonly NoteRecord[]): NoteRecord[] {
  return [...ns].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** 端末の時間帯の今日（YYYY-MM-DD。書くときの日付の既定） */
export function todayOf(now: number): string {
  return ymdText(ymdOf(now));
}

/** 「2026年11月20日」（今年なら年を省く。暦の日なので時間帯で動かない） */
export function noteDateText(date: string, now: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const md = `${Number(m[2])}月${Number(m[3])}日`;
  return Number(m[1]) === ymdOf(now).y ? md : `${m[1]}年${md}`;
}

// ── 下書き（書く・直すシート）──

export interface NoteDraft {
  readonly date: string;
  readonly text: string;
  readonly tradeIds: readonly string[];
}

export interface NoteErrors {
  readonly date?: string;
  readonly text?: string;
  readonly trades?: string;
}

export interface NoteReading {
  readonly errors: NoteErrors;
  /** 送れる本文（誤りがあれば null） */
  readonly body: NoteBody | null;
}

export const NOTE_ERRORS = {
  dateRequired: '日付を入力してください。',
  dateFormat: '日付が暦にありません。',
  textRequired: '内容を入力してください。',
  textLong: (n: number) => `1,000 字までです（今 ${n.toLocaleString('ja-JP')} 字）。`,
  tradesMany: `関係する取引は ${NOTE_MAX_TRADES} 件までです。`,
} as const;

/**
 * 改行を \n にそろえ、API が受けない見えない文字（書式文字 = ゼロ幅スペース・BOM・ソフトハイフン・双方向の上書きなど。絵文字を組む
 * ZWJ は残す）と改行・タブのほかの制御文字を除き、行と段落の区切り（U+2028・U+2029）は改行にして、前後の空白を除く。
 * Web やメモから貼った文に混ざりやすく、残すと API が 400 で保存しない（#86 のレビュー S2）
 */
export function normalizeText(raw: string): string {
  return raw
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/\p{Cf}|\p{Cc}|\p{Cs}/gu, (c) => (c === '\u200d' || c === '\n' || c === '\t' ? c : ''))
    .trim();
}

/** コードポイントの数（API の len と同じ数え方） */
export function charCount(s: string): number {
  return [...s].length;
}

function dateError(date: string): string | undefined {
  if (date === '') return NOTE_ERRORS.dateRequired;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return NOTE_ERRORS.dateFormat;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) {
    return NOTE_ERRORS.dateFormat;
  }
  if (y < 2000 || y > 2099) return NOTE_ERRORS.dateFormat;
  return undefined;
}

/** 下書き → 誤り（欄ごと）と送れる本文 */
export function readNoteDraft(d: NoteDraft): NoteReading {
  const errors: { date?: string; text?: string; trades?: string } = {};
  const date = dateError(d.date);
  if (date) errors.date = date;
  const text = normalizeText(d.text);
  if (text === '') errors.text = NOTE_ERRORS.textRequired;
  else if (charCount(text) > NOTE_MAX_TEXT) errors.text = NOTE_ERRORS.textLong(charCount(text));
  if (d.tradeIds.length > NOTE_MAX_TRADES) errors.trades = NOTE_ERRORS.tradesMany;
  const ok = Object.keys(errors).length === 0;
  return { errors, body: ok ? { date: d.date, text, tradeIds: [...d.tradeIds] } : null };
}

/** 新しく書く下書き（日付は今日。結ぶ取引を先に入れられる） */
export function newDraft(now: number, tradeIds: readonly string[] = []): NoteDraft {
  return { date: todayOf(now), text: '', tradeIds: tradeIds.slice(0, NOTE_MAX_TRADES) };
}

/** 直す下書き（消えた取引は外す = 保存で 404 にしない。外したことはシートの 1 行が言う） */
export function editDraft(n: NoteRecord, existing: ReadonlySet<string>): NoteDraft {
  return { date: n.date, text: n.text, tradeIds: n.tradeIds.filter((id) => existing.has(id)) };
}

/** 関係する取引の付け外し（上限を越えては付けない） */
export function toggleTrade(d: NoteDraft, id: string): NoteDraft {
  if (d.tradeIds.includes(id)) return { ...d, tradeIds: d.tradeIds.filter((t) => t !== id) };
  if (d.tradeIds.length >= NOTE_MAX_TRADES) return d;
  return { ...d, tradeIds: [...d.tradeIds, id] };
}

/** 下書きを最初の値から変えたか（変えていなければ閉じても失うものが無い） */
export function draftChanged(a: NoteDraft, b: NoteDraft): boolean {
  return (
    a.date !== b.date ||
    a.text !== b.text ||
    a.tradeIds.length !== b.tradeIds.length ||
    a.tradeIds.some((t, i) => b.tradeIds[i] !== t)
  );
}

// ── 表示の形 ──

/** 取引の行（両建てのメンバーは単独の判定を出さない = 一覧と同じ「両建て」。C78） */
export function noteTradeRow(
  t: StoredTrade,
  instruments: readonly InstrumentRecord[],
  accounts: readonly AccountRecord[],
): TradeRow {
  return positionGroupIdOf(t) === undefined
    ? tradeRow(t, instruments, accounts)
    : tradeRow(t, instruments, accounts, { kind: 'unknown' });
}

export interface NoteCardModel {
  readonly id: string;
  readonly dateText: string;
  /** time 要素の datetime */
  readonly dateIso: string;
  /** 内容（改行を含む。画面は改行を保って出す） */
  readonly text: string;
  readonly rows: readonly TradeRow[];
  /** 消えた取引の件数の文（無ければ null） */
  readonly missingText: string | null;
}

export function missingText(n: number): string | null {
  return n > 0 ? `削除した取引 ${n} 件` : null;
}

/** 1 件の気づき → カードの形（行は結んだ順） */
export function noteCardModel(
  n: NoteRecord,
  byId: ReadonlyMap<string, StoredTrade>,
  instruments: readonly InstrumentRecord[],
  accounts: readonly AccountRecord[],
  now: number,
): NoteCardModel {
  const rows: TradeRow[] = [];
  let missing = 0;
  for (const id of n.tradeIds) {
    const t = byId.get(id);
    if (t) rows.push(noteTradeRow(t, instruments, accounts));
    else missing += 1;
  }
  return {
    id: n.id,
    dateText: noteDateText(n.date, now),
    dateIso: n.date,
    text: n.text,
    rows,
    missingText: missingText(missing),
  };
}

export interface PickRow {
  readonly id: string;
  readonly row: TradeRow;
  readonly checked: boolean;
  /** 上限に達していて付けられない */
  readonly disabled: boolean;
}

/**
 * 関係する取引の候補の行: 選んだ取引（候補に無くても。結んだ順）→ 候補（決済の新しい順。選んだものを除く）。
 * 上限に達したら、選んでいない行は押せない
 */
export function pickRows(
  draft: NoteDraft,
  candidates: readonly StoredTrade[],
  byId: ReadonlyMap<string, StoredTrade>,
  instruments: readonly InstrumentRecord[],
  accounts: readonly AccountRecord[],
  hidden: ReadonlySet<string> = new Set(),
): PickRow[] {
  const full = draft.tradeIds.length >= NOTE_MAX_TRADES;
  const out: PickRow[] = [];
  const seen = new Set<string>();
  const cand = new Map(candidates.map((t) => [t.id, t]));
  for (const id of draft.tradeIds) {
    const t = cand.get(id) ?? byId.get(id);
    if (!t) continue;
    seen.add(id);
    out.push({
      id,
      row: noteTradeRow(t, instruments, accounts),
      checked: true,
      disabled: false,
    });
  }
  for (const t of candidates) {
    if (seen.has(t.id) || hidden.has(t.id)) continue;
    seen.add(t.id);
    out.push({
      id: t.id,
      row: noteTradeRow(t, instruments, accounts),
      checked: false,
      disabled: full,
    });
  }
  return out;
}

/** 選んだ件数の文（「2 / 20 件」） */
export function pickCountText(n: number): string {
  return `${n} / ${NOTE_MAX_TRADES} 件`;
}
