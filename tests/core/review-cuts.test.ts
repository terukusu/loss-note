// 成績の切り口（Issue #500・設計書 C155）。値はすべて架空
import { describe, expect, it } from 'vitest';
import {
  type CutItem,
  holdKeyOf,
  hourKeyOf,
  reviewCuts,
  weekdayKeyOf,
} from '../../core/review-cuts';

const H = 3_600_000;
// 2026-12-07 は月曜。09:00 JST = 00:00 UTC
const MON9 = Date.UTC(2026, 11, 7, 0, 0);
const item = (id: string, over: Partial<CutItem> = {}): CutItem => ({
  id,
  exitTime: MON9 + 2 * H,
  createdAt: 0,
  grade: 'A',
  imported: false,
  entryTime: MON9,
  side: 'L',
  r: -1,
  ...over,
});

describe('行の決め方', () => {
  it('時間帯・曜日は日本時間', () => {
    expect(hourKeyOf(item('a'))).toBe('h08');
    expect(weekdayKeyOf(item('a'))).toBe('mon');
    // UTC では日曜 15:00 = 日本時間の月曜 0:00
    const midnight = item('b', { entryTime: Date.UTC(2026, 11, 6, 15, 0) });
    expect([hourKeyOf(midnight), weekdayKeyOf(midnight)]).toEqual(['h00', 'mon']);
    const before = item('c', { entryTime: Date.UTC(2026, 11, 6, 15, 0) - 1 });
    expect([hourKeyOf(before), weekdayKeyOf(before)]).toEqual(['h20', 'sun']);
  });
  it('日付だけの取引は曜日だけ分かる', () => {
    const { entryTime: _, ...rest } = item('d');
    const d: CutItem = { ...rest, entryDay: '2026-12-11', exitDateOnly: true };
    expect([hourKeyOf(d), weekdayKeyOf(d), holdKeyOf(d)]).toEqual([undefined, 'fri', undefined]);
  });
  it.each([
    [0, 'under1h'],
    [1, 'under4h'],
    [4, 'under1d'],
    [24, 'under5d'],
    [120, 'over5d'],
  ])('保有 %s 時間 → %s（境は長いほう）', (h, key) => {
    expect(holdKeyOf(item('e', { exitTime: MON9 + h * H }))).toBe(key);
  });
  it('決済がエントリーより前・決済が日付だけなら不明', () => {
    expect(holdKeyOf(item('f', { exitTime: MON9 - 1 }))).toBeUndefined();
    expect(holdKeyOf(item('f', { exitDateOnly: true }))).toBeUndefined();
  });
});

describe('集計', () => {
  it('平均 R は 5 件から（(−1 × 3 + 2 × 2) ÷ 5 = 0.2）。R 0 は勝ちに数えない', () => {
    const rs = [-1, -1, -1, 2, 2];
    const five = rs.map((r, i) => item(`l${i}`, { r }));
    const four = [0, 1, 1, 1].map((r, i) => item(`s${i}`, { r, side: 'S' }));
    const { side, total } = reviewCuts([...five, ...four], { includeImports: false });
    expect(total).toBe(9);
    const [l, s] = side.rows;
    expect(l).toMatchObject({ key: 'L', rCount: 5, wins: 2 });
    expect(l?.avgR).toBeCloseTo(0.2, 12);
    expect(s).toMatchObject({ key: 'S', rCount: 4, wins: 3, avgR: null });
  });
  it('取り込みは既定で外し、R・向きの出ない取引も件数には入る', () => {
    const { r: _r, side: _s, ...noR } = item('n');
    const items = [item('a'), item('i', { imported: true }), noR];
    const got = reviewCuts(items, { includeImports: false });
    expect(got.total).toBe(2);
    expect(got.side.unknown).toBe(1);
    expect(got.hour.rows).toHaveLength(1);
    expect(got.hour.rows[0]).toMatchObject({ rCount: 1, wins: 0 });
    expect(got.hour.rows[0]?.review.total).toBe(2);
    expect(reviewCuts(items, { includeImports: true }).total).toBe(3);
  });
  it('1 件も無ければ行が無い', () => {
    const got = reviewCuts([], { includeImports: true });
    expect([got.total, got.hour.rows, got.side.unknown]).toEqual([0, [], 0]);
  });
});
