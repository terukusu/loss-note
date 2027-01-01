// 規律コストが集まっている所（#502・C158）。値はすべて架空
import { describe, expect, it } from 'vitest';
import { keyInsightOf } from '../../core/key-insight';
import type { CutItem } from '../../core/review-cuts';

const DAY = 86_400_000;
/** 2026-11-02（月）00:00 JST */
const MON = Date.UTC(2026, 10, 1, 15);
let n = 0;
/** n 日目の h 時（日本時間）に入って 2 時間で決済 */
const trade = (
  h: number,
  grade: CutItem['grade'],
  r: number,
  more: Partial<CutItem> = {},
): CutItem => {
  n += 1;
  const entryTime = MON + n * DAY + h * 3_600_000;
  return {
    id: `t${n}`,
    createdAt: n,
    exitTime: entryTime + 2 * 3_600_000,
    entryTime,
    side: n % 2 ? 'L' : 'S',
    grade,
    r,
    imported: false,
    ...more,
  };
};
const opts = { includeImports: false };
const good = (k: number, h: number) => Array.from({ length: k }, () => trade(h, 'A', -1));
const bad = (k: number, h: number, r = -2, more: Partial<CutItem> = {}) =>
  Array.from({ length: k }, () => trade(h, 'B', r, { reasons: ['lcWidened'], ...more }));

describe('keyInsightOf', () => {
  it('夜の 5 件（うち 4 件で −1.0R ずつ）が、15 件の規律コストを全部占める', () => {
    const k = keyInsightOf([...good(10, 9), ...good(1, 21), ...bad(4, 21)], opts);
    expect(k).toEqual({
      pattern: { kind: 'hour', id: 'h20' },
      count: 5,
      total: 15,
      cost: -4,
      totalCost: -4,
    });
  });

  it('1 件の大きな負けだけでは条件を選ばない。崩れ方も 2 件未満なら出さない', () => {
    expect(keyInsightOf([...good(10, 9), ...good(4, 21), ...bad(1, 21, -6)], opts)).toBeNull();
  });

  it('集まっている条件が無ければ、規律コストのいちばん大きい崩れ方', () => {
    const k = keyInsightOf(
      [...bad(1, 9, -3), ...bad(1, 21, -2), ...bad(2, 13, -1.5, { reasons: ['averagingDown'] })],
      opts,
    );
    expect(k).toMatchObject({ pattern: { kind: 'reason', id: 'lcWidened' }, count: 2, cost: -3 });
  });

  it('規律コストが 1R 未満・0 件なら出さない', () => {
    expect(keyInsightOf([...good(9, 9), ...bad(3, 21, -1.2)], opts)).toBeNull();
    expect(keyInsightOf([], opts)).toBeNull();
  });

  it('取り込みは切り替えのときだけ数える', () => {
    const items = [...good(10, 9), ...good(1, 21), ...bad(4, 21, -2, { imported: true })];
    expect(keyInsightOf(items, opts)).toBeNull();
    expect(keyInsightOf(items, { includeImports: true })?.pattern).toEqual({
      kind: 'hour',
      id: 'h20',
    });
  });

  it('心理のタグでも選ぶ（平常心は選ばない）', () => {
    const items = [
      ...good(8, 9),
      ...[1, 5, 13, 17, 21].flatMap((h) => bad(1, h, -2, { emotions: ['recoup'] })),
    ];
    expect(keyInsightOf(items, opts)?.pattern).toEqual({ kind: 'emotion', id: 'recoup' });
    const calm = items.map((i) => (i.emotions ? { ...i, emotions: ['calm' as const] } : i));
    expect(keyInsightOf(calm, opts)?.pattern).toEqual({ kind: 'reason', id: 'lcWidened' });
  });
});
