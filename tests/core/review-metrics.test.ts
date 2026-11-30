// 期間の指標（Issue #48・設計書 6.1・C95）。値はすべて架空。
// PF = 勝ちの R の合計 ÷ 負けの R の絶対値の合計、期待値 = R の合計 ÷ 件数、最大ドローダウン = 0 から始めた累積の最大からの下げ、
// 資金の % = R × リスク（%）、計画どおりだったらの % = 計画どおりの R × リスク（%）÷ max(1, 数量の比)
import { describe, expect, it } from 'vitest';
import type { Grade } from '../../core/judge';
import {
  type MetricItem,
  maxDrawdown,
  profitFactor,
  reviewMetrics,
} from '../../core/review-metrics';
import { forAll, type Rng } from './helpers/prng';

const DAY = 86_400_000;
const T0 = 1_763_000_000_000;
const OFF = { includeImports: false } as const;

function item(
  i: number,
  grade: Grade | null,
  r?: number,
  over: Partial<MetricItem> = {},
): MetricItem {
  return {
    id: `t${i}`,
    exitTime: T0 + i * DAY,
    createdAt: 1_000 + i,
    grade,
    ...(r === undefined ? {} : { r }),
    imported: false,
    ...over,
  };
}

/** 例の表 #1〜#5（資金 1,000,000 円・許容 1% の口座。決済の古い順）。入力の順はわざと崩す */
const EXAMPLE: readonly MetricItem[] = [
  item(3, 'B', -1.5, { riskPct: 2.0, sizingRatio: 2.0 }),
  item(1, 'A', -1.0, { riskPct: 1.0, sizingRatio: 1.0 }),
  item(5, 'safeWin', 0.5, { riskPct: 1.0, sizingRatio: 1.0 }),
  item(2, 'safeWin', 2.0, { riskPct: 1.0, sizingRatio: 1.0 }),
  item(4, 'riskyWin', 1.0, { riskPct: 0.5, sizingRatio: 0.5 }),
];

describe('例の表 #1〜#5（AC-1〜3）', () => {
  const m = reviewMetrics(EXAMPLE, OFF);

  it('PF・期待値・最大ドローダウン（R）: 実際と計画どおりだったら（AC-1）', () => {
    // 実際: 勝ち 2 + 1 + 0.5 = 3.5、負け 1 + 1.5 = 2.5 → 1.40。期待値 1.0 ÷ 5 = 0.2。累積 −1, +1, −0.5, +0.5, +1 → 下げ 1.5
    expect(m.actual.pf).toBeCloseTo(1.4, 3);
    expect(m.actual.expectancy).toBeCloseTo(0.2, 3);
    expect(m.actual.maxDrawdown).toBeCloseTo(1.5, 3);
    // 計画どおり: #3 の −1.5 → −1.0。勝ち 3.5、負け 2.0 → 1.75。期待値 1.5 ÷ 5 = 0.3。累積 −1, +1, 0, +1, +1.5 → 下げ 1.0
    expect(m.planned.pf).toBeCloseTo(1.75, 3);
    expect(m.planned.expectancy).toBeCloseTo(0.3, 3);
    expect(m.planned.maxDrawdown).toBeCloseTo(1.0, 3);
    expect(m.count).toBe(5);
    expect(m.enough).toBe(true);
  });

  it('最大ドローダウン（資金の %）（AC-2）', () => {
    // 実際: −1×1, +2×1, −1.5×2, +1×0.5, +0.5×1 = −1, +2, −3, +0.5, +0.5 → 累積 −1, +1, −2, −1.5, −1 → 下げ 3.0
    // 計画どおり: −1×1, +2×1, −1×(2÷2), +1×0.5, +0.5×1 → 累積 −1, +1, 0, +0.5, +1 → 下げ 1.0
    expect(m.pct?.actual).toBeCloseTo(3.0, 3);
    expect(m.pct?.planned).toBeCloseTo(1.0, 3);
    expect(m.pct?.count).toBe(5);
    expect(m.pct?.missing).toBe(0);
  });

  it('サイズの妥当さと危ない勝ちを除いた値（AC-3）', () => {
    expect(m.sizing).toEqual({ count: 5, mean: 1.1, max: 2.0, over: 1, overRate: 0.2 });
    expect(m.sizing?.mean).toBeCloseTo(1.1, 9);
    // 危ない勝ち 1 件を除くと 4 件 → 件数が少ない（PF・期待値は出さない）
    expect(m.withoutLuck?.luck).toBe(1);
    expect(m.withoutLuck?.count).toBe(4);
    expect(m.withoutLuck?.enough).toBe(false);
  });
});

describe('端のケース（AC-4）', () => {
  it('E1 勝ちだけ: 負けなし・下げなし', () => {
    const rs = [1, 2, 0.5, 1, 1];
    const m = reviewMetrics(
      rs.map((r, i) => item(i, 'safeWin', r)),
      OFF,
    );
    expect(m.actual.pf).toBeNull();
    expect(m.actual.expectancy).toBeCloseTo(1.1, 9);
    expect(m.actual.maxDrawdown).toBe(0);
  });

  it('E2 負けだけ: PF 0', () => {
    const m = reviewMetrics(
      [-1, -1, -0.5, -1, -0.8].map((r, i) => item(i, 'A', r)),
      OFF,
    );
    expect(m.actual.pf).toBe(0);
    expect(m.actual.maxDrawdown).toBeCloseTo(4.3, 9);
  });

  it('E3 損益 0 も件数に入り、勝ちにも負けにも入らない', () => {
    const m = reviewMetrics(
      [1, 0, -1, 1, 0].map((r, i) => item(i, r < 0 ? 'A' : 'safeWin', r)),
      OFF,
    );
    expect(m.actual.pf).toBeCloseTo(2, 9);
    expect(m.actual.expectancy).toBeCloseTo(0.2, 9);
  });

  it('E6 R が出ない単位は指標に入れず件数を数える', () => {
    const items = [...EXAMPLE, item(9, 'C')];
    const m = reviewMetrics(items, OFF);
    expect(m.noR).toBe(1);
    expect(m.count).toBe(5);
    expect(m.actual.pf).toBeCloseTo(1.4, 9);
  });

  it('E7 リスク（%）が出ない単位は % と比に入れず、R の指標には入る', () => {
    const items = [...EXAMPLE, item(6, 'A', -1.0)];
    const m = reviewMetrics(items, OFF);
    expect(m.count).toBe(6);
    expect(m.pct?.count).toBe(5);
    expect(m.pct?.missing).toBe(1);
    expect(m.sizing?.count).toBe(5);
    // R の列には入る: 合計 1.0 − 1.0 = 0 → 期待値 0、累積の最後 0（ピーク +1 から 1.0 の下げ。最大は 1.5 のまま）
    expect(m.actual.expectancy).toBeCloseTo(0, 9);
    expect(m.actual.maxDrawdown).toBeCloseTo(1.5, 9);
    // % の列には入らない（下げは 3.0 のまま）
    expect(m.pct?.actual).toBeCloseTo(3.0, 9);
  });

  it('E7 リスク（%）がどれも出なければ % は無し', () => {
    const m = reviewMetrics([item(1, 'A', -1), item(2, 'safeWin', 2)], OFF);
    expect(m.pct).toBeNull();
    expect(m.sizing).toBeNull();
  });

  it('E8 取り込みは既定で外し、含めると入る', () => {
    const items = [...EXAMPLE, item(6, 'A', -1.0, { imported: true, riskPct: 3, sizingRatio: 3 })];
    const off = reviewMetrics(items, OFF);
    expect(off.count).toBe(5);
    expect(off.sizing?.count).toBe(5);
    const on = reviewMetrics(items, { includeImports: true });
    expect(on.count).toBe(6);
    expect(on.sizing?.count).toBe(6);
    expect(on.sizing?.max).toBe(3);
  });

  it('E10 R の出た単位が 4 件: 件数が少ないが下げは出す', () => {
    const m = reviewMetrics(EXAMPLE.slice(0, 4), OFF);
    expect(m.count).toBe(4);
    expect(m.enough).toBe(false);
    expect(m.sizing?.overRate).toBeNull();
    expect(m.actual.maxDrawdown).toBeGreaterThan(0);
  });

  it('危ない勝ちが無ければ withoutLuck は無し', () => {
    const m = reviewMetrics(
      EXAMPLE.filter((i) => i.grade !== 'riskyWin'),
      OFF,
    );
    expect(m.withoutLuck).toBeNull();
  });

  it('空の期間: 件数 0・NaN を出さない', () => {
    const m = reviewMetrics([], OFF);
    expect(m.count).toBe(0);
    expect(m.actual.expectancy).toBe(0);
    expect(m.actual.maxDrawdown).toBe(0);
    expect(m.actual.pf).toBeNull();
  });
});

describe('部品', () => {
  it('profitFactor: |R| ≤ 1e-9 は勝ちにも負けにも入れない', () => {
    expect(profitFactor([1e-10, -1])).toBe(0);
    expect(profitFactor([1, -1e-10])).toBeNull();
  });

  it('maxDrawdown: 0 から始め、最初の下げも数える', () => {
    expect(maxDrawdown([-2, 1])).toBe(2);
    expect(maxDrawdown([1, -0.5, 2, -3])).toBe(3);
    expect(maxDrawdown([])).toBe(0);
  });
});

const GRADES: readonly Grade[] = ['A', 'safeWin', 'B', 'riskyWin', 'C'];

function randomItems(r: Rng): MetricItem[] {
  const n = r.int(0, 30);
  return Array.from({ length: n }, (_, i) => {
    const grade = r.pick(GRADES);
    const win = grade === 'safeWin' || grade === 'riskyWin';
    const rv = r.bool(0.1) ? undefined : ((win ? 1 : -1) * Math.round(r.next() * 300)) / 100;
    const risk = r.bool(0.2) ? undefined : Math.round((0.2 + r.next() * 3) * 100) / 100;
    return item(i, grade, rv, {
      imported: r.bool(0.1),
      ...(risk === undefined ? {} : { riskPct: risk, sizingRatio: risk / r.pick([0.5, 1, 2]) }),
    });
  });
}

describe('性質（AC-5）', () => {
  it('資金を k 倍にすると実際の % のドローダウンは 1 / k（R の指標は変わらない）', () => {
    forAll(48, 200, randomItems, (items) => {
      const base = reviewMetrics(items, OFF);
      for (const k of [2, 0.5, 4]) {
        const scaled = items.map((i) =>
          i.riskPct === undefined
            ? i
            : { ...i, riskPct: i.riskPct / k, sizingRatio: (i.sizingRatio ?? 0) / k },
        );
        const m = reviewMetrics(scaled, OFF);
        expect(m.actual).toEqual(base.actual);
        expect(m.planned).toEqual(base.planned);
        if (base.pct === null) expect(m.pct).toBeNull();
        else expect(m.pct?.actual).toBeCloseTo(base.pct.actual / k, 9);
      }
    });
  });

  it('最大ドローダウンは 0 以上で、計画どおりだったらは実際より大きくならない（R）', () => {
    forAll(4801, 200, randomItems, (items) => {
      for (const include of [false, true]) {
        const m = reviewMetrics(items, { includeImports: include });
        expect(m.actual.maxDrawdown).toBeGreaterThanOrEqual(0);
        expect(m.planned.maxDrawdown).toBeGreaterThanOrEqual(0);
        expect(m.pct?.actual ?? 0).toBeGreaterThanOrEqual(0);
        expect(m.pct?.planned ?? 0).toBeGreaterThanOrEqual(0);
        expect(m.planned.expectancy).toBeGreaterThanOrEqual(m.actual.expectancy - 1e-9);
        // R では計画どおりの差（実際 − 計画どおり）が非増加なので、下げは実際以下（% では許容に直すので成り立たない）
        expect(m.planned.maxDrawdown).toBeLessThanOrEqual(m.actual.maxDrawdown + 1e-9);
        for (const v of [m.actual.expectancy, m.actual.maxDrawdown, m.actual.pf ?? 0]) {
          expect(Number.isFinite(v)).toBe(true);
        }
      }
    });
  });

  it('PF・期待値・比は入力の並びの入れ替えで変わらない', () => {
    forAll(4802, 200, randomItems, (items) => {
      const a = reviewMetrics(items, OFF);
      const shuffled = [...items].reverse();
      // 決済の時刻を並べ替えて曲線の並び自体を変える（PF・期待値・比は並びに依らない）
      const reordered = items.map((i, k) => ({
        ...i,
        exitTime: items[items.length - 1 - k]?.exitTime ?? i.exitTime,
      }));
      for (const other of [shuffled, reordered]) {
        const b = reviewMetrics(other, OFF);
        if (a.actual.pf === null) expect(b.actual.pf).toBeNull();
        else expect(b.actual.pf).toBeCloseTo(a.actual.pf, 9);
        expect(b.actual.expectancy).toBeCloseTo(a.actual.expectancy, 9);
        expect(b.sizing?.over).toBe(a.sizing?.over);
      }
    });
  });

  it('PF = 勝ちの合計 ÷ 負けの合計（個別の和と一致）', () => {
    forAll(4803, 200, randomItems, (items) => {
      const m = reviewMetrics(items, { includeImports: true });
      const rs = items.flatMap((i) => (i.r === undefined ? [] : [i.r]));
      const win = rs.filter((r) => r > 0).reduce((a, b) => a + b, 0);
      const loss = -rs.filter((r) => r < 0).reduce((a, b) => a + b, 0);
      if (loss === 0) expect(m.actual.pf).toBeNull();
      else expect(m.actual.pf).toBeCloseTo(win / loss, 9);
    });
  });
});
