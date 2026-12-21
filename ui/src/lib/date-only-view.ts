// 日付だけの時刻（#393・設計書 C115）の見え方と、後から時刻を入れる欄の日付（#393 PR-C・設計書 C116）。DOM・通信・現在時刻に
// 触れない（今年かどうかは引数の now）。
// - 見え方の規則は 1 つ: 日付だけの欄は、保存した日本時間の日付（エントリーの day、決済の jstDayOf(exit.time)）をその場の日付の形で
//   出し、時・分を出さない。端末の時間帯で ms から日付を出さない（日本時間でない端末で日の終わりが翌日に見えない）。欄の名前を出す所
//   （すべての欄）だけ日付の後ろに「· 時刻なし」
// - 後から時刻を入れる欄（答え・編集の画面）は、開いたときに日付だけだった欄の日付（dayFieldsOf）を読みの文脈に渡す
import { jstDayOf } from '../../../core/date-only';

/** すべての欄の日付だけの欄の後ろの言葉 */
export const DAY_TIME_MISSING = '時刻なし';

/**
 * 日付だけだった欄の日付（エントリーの順。日付だけでない位置は undefined。決済は日付だけのときだけ）。答え・編集の controller が
 * 開いたときに 1 回だけ決めて保つ（record-form.ts の DraftContext.dayFields）
 */
export interface DayFields {
  readonly entries: readonly (string | undefined)[];
  readonly exit?: string;
}

interface DayRecord {
  readonly entries: readonly { readonly day?: string }[];
  readonly exit: { readonly time: number; readonly dateOnly?: true };
  readonly legs?: unknown;
}

/** 日付だけの決済の日付（日本時間。日付だけでなければ無し） */
export function exitDayOf(r: DayRecord): string | undefined {
  return r.exit.dateOnly === true ? jstDayOf(r.exit.time) : undefined;
}

/** 開いた記録の日付だけの欄（1 つも無ければ無し = 今の時刻の欄のまま） */
export function dayFieldsOf(r: DayRecord): DayFields | undefined {
  const exit = exitDayOf(r);
  const entries = r.entries.map((e) => e.day);
  if (exit === undefined && entries.every((d) => d === undefined)) return undefined;
  return { entries, ...(exit === undefined ? {} : { exit }) };
}

/** 最初の日付だけのエントリーの位置（答えの画面の ［時刻を入れる］ が移る時・分の欄。#417 R3）。無ければ null */
export function firstDayEntryIndex(days: DayFields | undefined): number | null {
  const i = days?.entries.findIndex((d) => d !== undefined) ?? -1;
  return i < 0 ? null : i;
}

const parts = (day: string) => {
  const [y = 0, m = 0, d = 0] = day.split('-').map(Number);
  return { y, m, d };
};
const pad2 = (n: number) => String(n).padStart(2, '0');

/** 「2026/11/05」（すべての欄・詳細の題の下・一覧の行の読み上げ） */
export function slashDay(day: string): string {
  return day.replaceAll('-', '/');
}

/** 「11/5」（一覧の行の 2 行目。時刻つきの行の「11/5 14:05」の日付の形） */
export function shortDay(day: string): string {
  const { m, d } = parts(day);
  return `${m}/${d}`;
}

/** 「11/05」（編集の帯・トーストの短い名前）。now の年でなければ「2025/11/05」 */
export function padDay(day: string, now?: number): string {
  const { y, m, d } = parts(day);
  // 今年かは日本時間の今日の年で見る（日付だけの日付は日本時間。端末の時間帯の年と比べない）
  const year = now === undefined || y === Number(jstDayOf(now).slice(0, 4)) ? '' : `${y}/`;
  return `${year}${pad2(m)}/${pad2(d)}`;
}

/** すべての欄の値「2026/11/05 · 時刻なし」 */
export function fieldDayText(day: string): string {
  return `${slashDay(day)} · ${DAY_TIME_MISSING}`;
}

/** 時・分の欄の上の日付の文字「2026/11/02」と読み上げの説明（「2026/11/02 の時刻・日本時間」） */
export function clockFieldDescription(day: string): string {
  return `${slashDay(day)} の時刻（日本時間）`;
}

/** 時・分の欄の値（エントリーの順・決済）。［時刻だけ先に保存］ を出すかを保存済みの値と比べる */
export interface SavedClocks {
  readonly entries: readonly string[];
  readonly exit: string;
}

/** 下書きの時・分の欄の値 */
export function clocksOf(draft: {
  readonly entryClocks?: readonly string[];
  readonly exitClock?: string;
}): SavedClocks {
  return {
    entries: (draft.entryClocks ?? []).map((c) => c.trim()),
    exit: (draft.exitClock ?? '').trim(),
  };
}

/** 日付だけだった欄の時・分が保存済みの値と違うか（［時刻だけ先に保存］ を出す条件） */
export function clocksChanged(days: DayFields, now: SavedClocks, saved: SavedClocks): boolean {
  if (days.exit !== undefined && now.exit !== saved.exit) return true;
  return days.entries.some(
    (d, i) => d !== undefined && (now.entries[i] ?? '') !== (saved.entries[i] ?? ''),
  );
}

/**
 * 日付だけだったエントリーに、保存済みと違う時・分を入れた間か（#417 のデザインレビュー 1。答えの画面の依頼の段の「時刻を保存すると
 * チャートを作れます」。決済だけを変えた間・空に戻した間は数えない = 保存しても依頼の段は出せないのまま）
 */
export function entryClockTyped(days: DayFields, now: SavedClocks, saved: SavedClocks): boolean {
  return days.entries.some((d, i) => {
    const v = now.entries[i] ?? '';
    return d !== undefined && v !== '' && v !== (saved.entries[i] ?? '');
  });
}

/**
 * 要約（record-screen.ts の tradeSummary）に渡す下書き（#393・C116）: 日付だけだった欄の時刻の欄の文字を、時・分が空なら日付「11/5」、
 * 時・分があれば「2026-11-05T14:00」（要約が「11/5 14:00」に直す）に置き換える。日付だけの欄の無い下書きはそのまま
 */
export function summaryDraftOf<
  D extends {
    readonly entryTime: string;
    readonly exitTime: string;
    readonly entryClocks?: readonly string[];
    readonly exitClock?: string;
  },
>(draft: D, days: DayFields | undefined): D {
  if (days === undefined) return draft;
  const text = (day: string, clock: string | undefined) => {
    const c = (clock ?? '').trim();
    return c === '' ? shortDay(day) : `${day}T${c}`;
  };
  const e0 = days.entries[0];
  return {
    ...draft,
    ...(e0 === undefined ? {} : { entryTime: text(e0, draft.entryClocks?.[0]) }),
    ...(days.exit === undefined ? {} : { exitTime: text(days.exit, draft.exitClock) }),
  };
}
