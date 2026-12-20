// 日付だけの時刻（Issue #393・設計書 C115）の純関数。日の終わりは日本時間の翌日 0 時の 1 ms 前
import { describe, expect, it } from 'vitest';
import {
  dayEndOf,
  entryAfterExit,
  hasDateOnly,
  isDayEnd,
  isDayString,
  jstDayOf,
  jstTimeOf,
  parseClock,
} from '../../core/date-only';
import { forAll } from './helpers/prng';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** テストの側の確かめ: Date の UTC の暦で 1 日足す */
function nextDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

describe('dayEndOf', () => {
  it('手計算: 2026-11-05 の終わり = 2026-11-05T14:59:59.999Z（日本時間 23:59:59.999）', () => {
    // 翌日 0 時（日本時間）= 2026-11-05T15:00Z。その 1 ms 前
    expect(dayEndOf('2026-11-05')).toBe(Date.UTC(2026, 10, 5, 15) - 1);
    expect(dayEndOf('2026-11-05')).toBe(Date.UTC(2026, 10, 6) - 9 * HOUR - 1);
  });

  it('月末・閏日・年末・範囲の両端', () => {
    expect(dayEndOf('2026-01-31')).toBe(Date.UTC(2026, 1, 1) - 9 * HOUR - 1);
    expect(dayEndOf('2028-02-29')).toBe(Date.UTC(2028, 2, 1) - 9 * HOUR - 1);
    expect(dayEndOf('2026-12-31')).toBe(Date.UTC(2027, 0, 1) - 9 * HOUR - 1);
    expect(dayEndOf('2000-01-01')).toBe(Date.UTC(2000, 0, 2) - 9 * HOUR - 1);
    expect(dayEndOf('2099-12-31')).toBe(Date.UTC(2100, 0, 1) - 9 * HOUR - 1);
  });

  it.each([
    '2026-02-29',
    '2100-02-29',
    '1999-12-31',
    '2100-01-01',
    '2026-13-01',
    '2026-00-10',
    '2026-04-31',
    '2026-1-01',
    '2026/11/05',
    '2026-11-05T00:00',
    '2026-11-05\n',
    '',
  ])('保存できない日付 %j は無し', (day) => {
    expect(isDayString(day)).toBe(false);
    expect(dayEndOf(day)).toBeUndefined();
  });
});

describe('jstDayOf', () => {
  it('手計算: 日本時間の日の境は UTC の 15 時', () => {
    expect(jstDayOf(Date.UTC(2026, 10, 5, 14, 59, 59, 999))).toBe('2026-11-05');
    expect(jstDayOf(Date.UTC(2026, 10, 5, 15))).toBe('2026-11-06');
    expect(jstDayOf(Date.UTC(2026, 10, 4, 15))).toBe('2026-11-05');
    expect(jstDayOf(0)).toBe('1970-01-01');
    expect(jstDayOf(Date.UTC(2028, 1, 28, 15))).toBe('2028-02-29');
  });

  it('性質: Date の暦と同じ日付（種つき 2,000 回・1970〜2100 年）', () => {
    forAll(
      393,
      2000,
      (r) => r.int(0, 4_102_444_800_000),
      (ms) => {
        expect(jstDayOf(ms)).toBe(new Date(ms + 9 * HOUR).toISOString().slice(0, 10));
      },
    );
  });
});

describe('日の終わりと日付の往復', () => {
  it('性質: 任意の日 d で jstDayOf(dayEndOf(d)) = d、1 ms 後は翌日、1 日前の終わり + 1 ms はその日の始まり', () => {
    forAll(
      3930,
      2000,
      // 2000-01-01〜2099-12-31 の日
      (r) => new Date(Date.UTC(2000, 0, 1) + r.int(0, 36_524) * DAY).toISOString().slice(0, 10),
      (day) => {
        expect(isDayString(day)).toBe(true);
        const end = dayEndOf(day);
        expect(end).toBeDefined();
        if (end === undefined) return;
        expect(jstDayOf(end)).toBe(day);
        expect(jstDayOf(end + 1)).toBe(nextDay(day));
        // 日の長さは 24 時間（日本時間に夏時間は無い）
        expect(jstDayOf(end - DAY + 1)).toBe(day);
        expect(jstDayOf(end - DAY)).not.toBe(day);
        // 日の終わりは整数の ms で、日本時間の 0 時の 1 ms 前
        expect(Number.isInteger(end)).toBe(true);
        expect((end + 1 + 9 * HOUR) % DAY).toBe(0);
      },
    );
  });
});

describe('hasDateOnly', () => {
  const exit = { time: 0 };
  it('決済の印か日付のエントリーがあれば true', () => {
    expect(hasDateOnly({ entries: [{ quantity: 1 }], exit: { ...exit, dateOnly: true } })).toBe(
      true,
    );
    expect(hasDateOnly({ entries: [{ quantity: 1, day: '2026-11-02' }], exit })).toBe(true);
    expect(
      hasDateOnly({ entries: [{ quantity: 1 }, { quantity: 1, day: '2026-11-02' }], exit }),
    ).toBe(true);
  });
  it('どちらも無ければ false', () => {
    expect(hasDateOnly({ entries: [{ quantity: 1 }], exit })).toBe(false);
  });
});

// #393 PR-C（設計書 C116）: 後から時刻を入れる純関数
describe('isDayEnd', () => {
  it('日の終わりだけ true（±1 ms は false）', () => {
    const end = dayEndOf('2026-11-05') as number;
    expect(isDayEnd(end)).toBe(true);
    expect(isDayEnd(end + 1)).toBe(false);
    expect(isDayEnd(end - 1)).toBe(false);
    expect(isDayEnd(Number.NaN)).toBe(false);
  });
});

describe('parseClock', () => {
  it('「HH:mm」だけ読む', () => {
    expect(parseClock('10:15')).toEqual({ h: 10, m: 15 });
    expect(parseClock('00:00')).toEqual({ h: 0, m: 0 });
    expect(parseClock('23:59')).toEqual({ h: 23, m: 59 });
  });

  it.each(['9:05', '24:00', '10:60', '', '10:15:00', ' 10:15', 'aa:bb', '1015'])(
    '%j は読まない',
    (raw) => {
      expect(parseClock(raw)).toBeUndefined();
    },
  );
});

describe('jstTimeOf', () => {
  it('手計算: 2026-11-02 10:15（日本時間）= 2026-11-02T01:15Z', () => {
    // 日本時間 = UTC + 9 時間なので、10:15 − 9 時間 = 01:15（UTC）
    expect(jstTimeOf('2026-11-02', '10:15')).toBe(Date.UTC(2026, 10, 2, 1, 15));
  });

  it('手計算: 23:59 = 日の終わりの 59,999 ms 前・00:00 = 前の日の終わりの 1 ms 後（日付をまたぐ UTC でも日本時間の日付）', () => {
    expect(jstTimeOf('2026-11-05', '23:59')).toBe((dayEndOf('2026-11-05') as number) - 59_999);
    expect(jstTimeOf('2026-11-05', '00:00')).toBe((dayEndOf('2026-11-04') as number) + 1);
    // 日本時間 08:00 は UTC の前の日の 23:00
    expect(jstTimeOf('2026-01-01', '08:00')).toBe(Date.UTC(2025, 11, 31, 23));
  });

  it('日付・時・分のどれかが読めなければ無し', () => {
    expect(jstTimeOf('2026-02-29', '10:00')).toBeUndefined();
    expect(jstTimeOf('2026-11-02', '24:00')).toBeUndefined();
    expect(jstTimeOf('2026-11-02', '')).toBeUndefined();
  });

  it('性質: 日本時間の日付が往復し、00:00 は前の日の終わりの次、分の時刻は日の終わりにならない（2,000 回）', () => {
    forAll(
      3931,
      2000,
      (r) => {
        const ms = r.int(946_738_800_000, 4_102_412_399_999);
        const day = jstDayOf(ms);
        const clock = `${String(r.int(0, 23)).padStart(2, '0')}:${String(r.int(0, 59)).padStart(2, '0')}`;
        return { day, clock };
      },
      ({ day, clock }) => {
        const t = jstTimeOf(day, clock) as number;
        expect(jstDayOf(t)).toBe(day);
        expect(isDayEnd(t)).toBe(false);
        expect(t % 60_000).toBe(0);
        const prev = jstDayOf((dayEndOf(day) as number) - DAY);
        if (isDayString(prev)) expect(jstTimeOf(day, '00:00')).toBe((dayEndOf(prev) as number) + 1);
        expect(entryAfterExit({ day }, { time: dayEndOf(day) as number, dateOnly: true })).toBe(
          false,
        );
        expect(entryAfterExit({ time: t }, { time: dayEndOf(day) as number, dateOnly: true })).toBe(
          false,
        );
      },
    );
  });
});

describe('entryAfterExit', () => {
  const end5 = dayEndOf('2026-11-05') as number;
  it('日付だけのエントリーは日の粒度', () => {
    expect(entryAfterExit({ day: '2026-11-06' }, { time: end5, dateOnly: true })).toBe(true);
    expect(entryAfterExit({ day: '2026-11-05' }, { time: end5, dateOnly: true })).toBe(false);
    // 決済が時刻（日本時間 11/05 10:00）でも、エントリーが日付だけなら日の粒度（同じ日 = 後ではない）
    expect(entryAfterExit({ day: '2026-11-05' }, { time: Date.UTC(2026, 10, 5, 1) })).toBe(false);
    expect(entryAfterExit({ day: '2026-11-06' }, { time: Date.UTC(2026, 10, 5, 1) })).toBe(true);
  });

  it('決済が日付だけなら時刻のエントリーも日の粒度', () => {
    // 日本時間 11/05 23:00 のエントリーと 11/05 の日付だけの決済 = 同じ日
    expect(
      entryAfterExit({ time: Date.UTC(2026, 10, 5, 14) }, { time: end5, dateOnly: true }),
    ).toBe(false);
    expect(
      entryAfterExit({ time: Date.UTC(2026, 10, 5, 15) }, { time: end5, dateOnly: true }),
    ).toBe(true);
  });

  it('両方が時刻なら時刻で比べる・時刻も日付も無いエントリーは false', () => {
    const x = Date.UTC(2026, 10, 5, 1, 0);
    expect(entryAfterExit({ time: x + 60_000 }, { time: x })).toBe(true);
    expect(entryAfterExit({ time: x }, { time: x })).toBe(false);
    expect(entryAfterExit({}, { time: x })).toBe(false);
  });
});
