// 2 つの期間の規律の比べ（#501・C157）
import { describe, expect, it } from 'vitest';
import type { Grade } from '../../core/judge';
import type { ReviewItem } from '../../core/review';
import { reviewPeriod } from '../../core/review';
import { comparePeriods, costliest, rateChangeClear } from '../../core/review-compare';
import { forAll, type Rng } from './helpers/prng';

let n = 0;
const item = (grade: Grade | null, r?: number, imported = false): ReviewItem => {
  n += 1;
  return {
    id: `t${n}`,
    exitTime: n,
    createdAt: n,
    grade,
    imported,
    ...(r === undefined ? {} : { r }),
  };
};
const many = (k: number, grade: Grade, r: number) =>
  Array.from({ length: k }, () => item(grade, r));
const opts = { includeImports: false };

describe('comparePeriods', () => {
  it('手計算: 前 1 / 5 = 20%・−2.0 ÷ 5 = −0.4R、後 4 / 5 = 80%・0 → 良くなった', () => {
    const before = [...many(4, 'B', -1.5), item('A', -1)];
    const after = [...many(4, 'safeWin', 1), item('B', -0.5)];
    const c = comparePeriods(before, after, opts);
    expect(c.before.values.planRate).toBeCloseTo(0.2, 12);
    expect(c.before.values.costPerTrade).toBeCloseTo(-0.4, 12);
    expect(c.after.values.planRate).toBeCloseTo(0.8, 12);
    expect(c.after.values.costPerTrade).toBeCloseTo(0, 12);
    expect(c.discipline).toBe('better');
    // 合わせた割合 0.5・標準誤差 √(0.25 × 0.4) = 0.316…、0.6 ÷ 0.316 = 1.90 < 1.96 → まだ言い切れない
    expect(c.clear).toBe(false);
  });

  it('同じ割合でも件数が多ければ言い切れる（10 件ずつなら 0.6 ÷ 0.2236 = 2.68）', () => {
    const before = [...many(8, 'B', -1.5), ...many(2, 'A', -1)];
    const after = [...many(8, 'safeWin', 1), ...many(2, 'B', -0.5)];
    expect(comparePeriods(before, after, opts).clear).toBe(true);
  });

  it('5 件未満は比べない', () => {
    const c = comparePeriods(many(4, 'A', -1), many(9, 'A', -1), opts);
    expect(c.discipline).toBe('not_enough');
    expect(c.clear).toBe(false);
  });

  it('率は上がったが 1 件あたりの規律コストが増えた → まちまち', () => {
    const before = [...many(3, 'A', -1), ...many(2, 'B', -1)];
    const after = [...many(4, 'A', -1), item('C', -6)];
    expect(comparePeriods(before, after, opts).discipline).toBe('mixed');
  });

  it('成績だけが良くなっても（勝ちが大きいだけ）規律は「変わらない」', () => {
    const c = comparePeriods(many(5, 'safeWin', 1), many(5, 'safeWin', 5), opts);
    expect(c.discipline).toBe('same');
    expect(c.after.values.expectancy).toBeGreaterThan(c.before.values.expectancy ?? 0);
  });

  it('性質: 前と後を入れ替えると良くなった ⇔ 悪くなった、言い切れるかは同じ', () => {
    const flip = { better: 'worse', worse: 'better', mixed: 'mixed', same: 'same' } as const;
    const grades: readonly Grade[] = ['A', 'safeWin', 'B', 'riskyWin', 'C'];
    const gen = (rng: Rng) => {
      const list = () =>
        Array.from({ length: 5 + Math.floor(rng.next() * 20) }, () => {
          const g = grades[Math.floor(rng.next() * 5)] as Grade;
          const win = g === 'safeWin' || g === 'riskyWin';
          return item(g, win ? rng.next() * 3 : -rng.next() * 4);
        });
      return [list(), list()] as const;
    };
    forAll(501, 200, gen, ([a, b]) => {
      const x = comparePeriods(a, b, opts);
      const y = comparePeriods(b, a, opts);
      expect(y.discipline).toBe(flip[x.discipline as keyof typeof flip]);
      expect(y.clear).toBe(x.clear);
      expect(rateChangeClear(reviewPeriod(a, opts), reviewPeriod(a, opts))).toBe(false);
    });
  });
});

describe('costliest', () => {
  it('余計に失った R の大きい順・計画どおりと取り込みは入れない・R の無い崩れは 0 で最後', () => {
    const items = [
      item('B', -1.5),
      item('A', -1.2),
      item('C'),
      item('B', -3),
      item('B', -9, true),
      item('safeWin', 2),
    ];
    const got = costliest(items, { includeImports: false, limit: 3 });
    expect(got.map((x) => [x.item.grade, x.lost])).toEqual([
      ['B', -2],
      ['B', -0.5],
      ['C', 0],
    ]);
  });
});
