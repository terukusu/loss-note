// 限月の SQ の日（設計書 4.7・C54・5.7 の 6・C86）。限月 YYYY-MM はその月の第 2 金曜（祝日の繰り上げは見ない）、
// 週次 YYYY-MM-DD はその日。満期で消えた足の決済の時刻（SQ の日の日本時間の終わり。#116）と、建てたときの Δ・ベガの
// 満期までの年数（SQ の日の日本時間 9 時。option-simulator の model/time.ts と同じ時刻。#293）が使う。
// 曜日は暦の計算で出す（Date のオブジェクトを作らない）。I/O・時刻・乱数なし

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const JST_OFFSET_MS = 9 * HOUR_MS;

/** SQ の日（日本時間の暦日）。形が読めなければ無し（保存の形 YYYY-MM / YYYY-MM-DD。月・日は 1〜2 桁も受ける） */
export function sqDateOf(
  contractMonth: string,
): { readonly year: number; readonly month: number; readonly day: number } | undefined {
  const m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(contractMonth.trim());
  if (m === null) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) return undefined;
  const last = Math.round((Date.UTC(year, month, 1) - Date.UTC(year, month - 1, 1)) / DAY_MS);
  if (m[3] !== undefined) {
    const day = Number(m[3]);
    return day < 1 || day > last ? undefined : { year, month, day };
  }
  // 1970-01-01 は木曜（4）。1 日の曜日から第 2 金曜を数える
  const dow = (((Math.floor(Date.UTC(year, month - 1, 1) / DAY_MS) + 4) % 7) + 7) % 7;
  return { year, month, day: 1 + ((5 - dow + 7) % 7) + 7 };
}

/** SQ の日の日本時間の終わり（翌日 0 時の 1 ms 前。満期で消えた足の決済の時刻。C54・#116） */
export function sqEndOf(contractMonth: string): number | undefined {
  const d = sqDateOf(contractMonth);
  return d === undefined ? undefined : Date.UTC(d.year, d.month - 1, d.day + 1) - JST_OFFSET_MS - 1;
}

/** SQ の日の日本時間 9 時（建てたときの Δ・ベガの満期の時刻。C86） */
export function sqOpenOf(contractMonth: string): number | undefined {
  const d = sqDateOf(contractMonth);
  return d === undefined
    ? undefined
    : Date.UTC(d.year, d.month - 1, d.day) - JST_OFFSET_MS + 9 * HOUR_MS;
}

/** 日本時間の暦日の通し番号（同じ日かを比べる） */
export function jstDayIndex(ms: number): number {
  return Math.floor((ms + JST_OFFSET_MS) / DAY_MS);
}
