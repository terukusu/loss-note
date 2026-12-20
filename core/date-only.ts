// 日付だけの時刻（Issue #393・設計書 C115・4.2）。時刻の無い約定の履歴から取り込んだ取引は、エントリーに time の代わりに
// 日付 day（YYYY-MM-DD。日本時間の暦日・2000〜2099 年）を持ち、決済は印 dateOnly: true と、その日の日本時間の終わり
// （翌日 0 時の 1 ms 前。contract-month.ts の sqEndOf と同じ式）の time を持つ。API の date_only.py と同じ規則
// （共有の fixture tests/fixtures/records/date-only.json の dayEnds で突き合わせる）。判定・R・集計は時刻を使わないので
// ここの値を計算に入れない。I/O・時刻・乱数なし

const DAY_MS = 86_400_000;
const JST_OFFSET_MS = 9 * 3_600_000;
const MIN_YEAR = 2000;
const MAX_YEAR = 2099;

function partsOf(day: string): { year: number; month: number; date: number } | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (m === null) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const date = Number(m[3]);
  if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12) return undefined;
  const last = Math.round((Date.UTC(year, month, 1) - Date.UTC(year, month - 1, 1)) / DAY_MS);
  return date < 1 || date > last ? undefined : { year, month, date };
}

/** 保存できる日付か（YYYY-MM-DD・暦にある日・2000〜2099 年） */
export function isDayString(day: string): boolean {
  return partsOf(day) !== undefined;
}

/** その日の日本時間の終わり（翌日 0 時の 1 ms 前）のエポックのミリ秒。保存できない日付は無し */
export function dayEndOf(day: string): number | undefined {
  const p = partsOf(day);
  return p === undefined
    ? undefined
    : Date.UTC(p.year, p.month - 1, p.date + 1) - JST_OFFSET_MS - 1;
}

/** エポックのミリ秒 → 日本時間の日付 YYYY-MM-DD（暦の計算で出す。Date のオブジェクトを作らない） */
export function jstDayOf(ms: number): string {
  // エポックからの日数 → 暦日（3 月始まりの 400 年の周期で数える）
  const z = Math.floor((ms + JST_OFFSET_MS) / DAY_MS) + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const date = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  const pad = (n: number, w: number) => String(n).padStart(w, '0');
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(date, 2)}`;
}

/** 日付だけの時刻を持つ取引か（決済の印 dateOnly が true か、day を持つエントリーがある） */
export function hasDateOnly(record: {
  readonly entries: readonly { readonly quantity: number; readonly day?: string }[];
  readonly exit: { readonly time: number; readonly dateOnly?: true };
}): boolean {
  return record.exit.dateOnly === true || record.entries.some((e) => e.day !== undefined);
}

/** 日本時間の日の終わり（翌日 0 時の 1 ms 前）の時刻か（API の date_only.is_day_end と同じ式。#393 PR-C・C116） */
export function isDayEnd(ms: number): boolean {
  return Number.isFinite(ms) && (ms + JST_OFFSET_MS + 1) % DAY_MS === 0;
}

/** 時・分の欄の値「HH:mm」（24 時間・00〜23 時・00〜59 分）→ 時と分。ほかの形は無し（C116） */
export function parseClock(s: string): { readonly h: number; readonly m: number } | undefined {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (m === null) return undefined;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h > 23 || mi > 59 ? undefined : { h, m: mi };
}

/**
 * 日付と時・分 → その日付の日本時間のその時刻のエポックのミリ秒（端末の時間帯に依らない。夏時間なし = 固定の +9 時間。C116）。
 * 日付・時・分のどれかが読めなければ無し
 */
export function jstTimeOf(day: string, clock: string): number | undefined {
  const p = partsOf(day);
  const c = parseClock(clock);
  if (p === undefined || c === undefined) return undefined;
  return Date.UTC(p.year, p.month - 1, p.date, c.h, c.m) - JST_OFFSET_MS;
}

/**
 * エントリーが決済より後か（C116・設計書 4.2）: どちらかが日付だけなら日本時間の日の粒度（エントリーの日 > 決済の日。API の
 * afterExit と同じ）、両方が時刻なら時刻で比べる。エントリーに時刻も日付も無ければ false
 */
export function entryAfterExit(
  entry: { readonly time?: number; readonly day?: string },
  exit: { readonly time: number; readonly dateOnly?: boolean },
): boolean {
  if (entry.day !== undefined) return entry.day > jstDayOf(exit.time);
  if (entry.time === undefined) return false;
  if (exit.dateOnly === true) return jstDayOf(entry.time) > jstDayOf(exit.time);
  return entry.time > exit.time;
}
