// 規律コストの曲線の描く位置（Issue #88 契約 P-4・AC-9）。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { CurvePoint } from '../../core/review';
import { reviewPeriod } from '../../core/review';
import { curveGeometry, niceStep, pointsOf, rOfY } from '../../ui/src/lib/review-chart';
import { reviewItemOf } from '../../ui/src/lib/review-view';
import { forAll } from '../core/helpers/prng';
import { S1 } from './helpers/review-examples';

const curveOf = (ts = S1) =>
  reviewPeriod(ts.map(reviewItemOf), { includeImports: false }).curve.filter((p) => p.r < 0);
/** 点の R を読み戻す（小数 1 桁。座標は小数 3 桁に丸めてあるので 0.05 の幅で十分） */
const rs = (points: string, g: ReturnType<typeof curveGeometry>) =>
  pointsOf(points).map((p) => Math.round(rOfY(p.y, g) * 10) / 10 + 0);

describe('curveGeometry: S1（AC-9）', () => {
  const g = curveGeometry(curveOf());

  it('線は 0 から始まり、LC どおりの負けでは横ばい、崩れの負け（−1.6R）の所だけ 0.6R 上がる（#516）', () => {
    expect(rs(g.points, g)).toEqual([0, 0, 0.6, 0.6]);
  });

  it('横は順番の等間隔（0〜100）', () => {
    expect(pointsOf(g.points).map((p) => p.x)).toEqual([0, 33.333, 66.667, 100]);
  });

  it('面は線と 0 の間（線の点 + 0 の線の両端）', () => {
    const area = pointsOf(g.area ?? '');
    expect(area.slice(0, 4)).toEqual(pointsOf(g.points));
    expect(area.slice(4)).toEqual([
      { x: 100, y: g.zeroY },
      { x: 0, y: g.zeroY },
    ]);
  });

  it('目盛りは 0 から上だけ・符号なし（1R まで 0.5R ごと）', () => {
    expect(g.step).toBe(0.5);
    expect(g.ticks.map((t) => t.label)).toEqual(['0', '0.5R', '1.0R']);
    for (const t of g.ticks) {
      expect(t.y).toBeGreaterThan(0);
      expect(t.y).toBeLessThan(100);
    }
  });

  it('右端の札は今の値 0.6R（最後の点の高さ）', () => {
    expect(g.end).toEqual({ text: '0.6R', y: pointsOf(g.points).at(-1)?.y });
  });

  it('崩れの印は置き換えた 2 番目の負け（B）の点だけ・判定のバッジと同じ形（△・崩れの段）。点は 3 つ', () => {
    expect(g.marks.map((m) => [m.x, m.tier, m.symbol])).toEqual([[66.667, 'break', 'triangle']]);
    expect(g.dots).toHaveLength(3);
  });
});

describe('niceStep: 0.5・1・2・2.5・5 × 10^k・3〜7 本・上下の空きが最小（同じなら本数の少ない方）', () => {
  it.each([
    [-1, 1, 1],
    [-0.5, 0.5, 0.5],
    [-3.2, 0, 2],
    [-8, 2, 2],
    [-7.6, 1, 2],
    [0, 12, 2],
    [-1.3, 1.1, 0.5],
    [-40, 3, 10],
    [-120, 10, 25],
  ])('[%s, %s] → %s', (lo, hi, want) => {
    expect(niceStep(lo, hi)).toBe(want);
  });
});

describe('curveGeometry: 端', () => {
  it('差 0 の 1 件だけ: 線は 0 のまま・面は無く、札は 0', () => {
    const one: CurvePoint[] = [
      { id: 'a', grade: 'A', r: -1, plannedR: -1, actualCum: -1, plannedCum: -1 },
    ];
    const g = curveGeometry(one);
    expect(rs(g.points, g)).toEqual([0, 0]);
    expect(g.area).toBeNull();
    expect(g.end.text).toBe('0');
  });

  it('rug: 近い崩れの印は 1 つにまとめ、件数と重い方の形を残す', () => {
    let a = 0;
    let p = 0;
    const near: CurvePoint[] = Array.from({ length: 60 }, (_, i) => {
      const grade = i === 30 ? 'C' : i === 31 ? 'B' : 'safeWin';
      const r = i === 30 || i === 31 ? -1.5 : 0.2;
      const pr = Math.max(r, -1);
      a += r;
      p += pr;
      return { id: `n${i}`, grade, r, plannedR: pr, actualCum: a, plannedCum: p };
    });
    const g = curveGeometry(near);
    expect(g.dense).toEqual({ narrow: true, wide: false });
    expect(g.rug.map((m) => [m.count, m.symbol])).toEqual([[2, 'cross']]);
  });

  it('大きな負け（−8R の C）でも目盛りはきりのよい刻み（余計に失った 7R を含む範囲）', () => {
    const big: CurvePoint[] = [
      { id: 'a', grade: 'C', r: -8, plannedR: -1, actualCum: -8, plannedCum: -1 },
    ];
    const g = curveGeometry(big);
    expect(g.step).toBe(2.5);
    expect(g.ticks.map((t) => t.label)).toEqual(['0', '2.5R', '5.0R', '7.5R']);
    expect(g.marks.map((m) => m.symbol)).toEqual(['cross']);
    expect(g.end.text).toBe('7.0R');
  });

  it('件数が多い（120 件）と点は打たず、崩れの印だけ', () => {
    let a = 0;
    let p = 0;
    const many: CurvePoint[] = Array.from({ length: 120 }, (_, i) => {
      const r = i % 10 === 0 ? -1.5 : 0.3;
      const pr = Math.max(r, -1);
      a += r;
      p += pr;
      return {
        id: `p${i}`,
        grade: r < -1 ? 'B' : 'safeWin',
        r,
        plannedR: pr,
        actualCum: a,
        plannedCum: p,
      };
    });
    const g = curveGeometry(many);
    expect(g.dots).toEqual([]);
    expect(g.marks).toHaveLength(12);
    // 件数が多い: 狭い幅でも広い幅でも 1 件あたり 8px 未満 → rug。印は 10 件ごと（約 8.3% 間隔）なのでまとめない
    expect(g.dense).toEqual({ narrow: true, wide: true });
    expect(g.rug).toHaveLength(12);
    expect(g.rug.every((m) => m.y === 100 && m.count === 1)).toBe(true);
  });

  it('1 件だけでも 0 から 1 本の線・縦の幅は 1R 以上', () => {
    const one: CurvePoint[] = [
      { id: 'a', grade: 'A', r: -0.1, plannedR: -0.1, actualCum: -0.1, plannedCum: -0.1 },
    ];
    const g = curveGeometry(one);
    expect(pointsOf(g.points)).toHaveLength(2);
    expect(g.hi - g.lo).toBeGreaterThanOrEqual(1);
    expect(g.area).toBeNull();
  });

  it('差が 1e-9 以下の区間は面にしない', () => {
    const tiny: CurvePoint[] = [
      { id: 'a', grade: 'B', r: -1, plannedR: -1 + 1e-12, actualCum: -1, plannedCum: -1 + 1e-12 },
    ];
    expect(curveGeometry(tiny).area).toBeNull();
  });

  it('性質: 座標はすべて 0〜100・有限、点の数 = 取引 + 1、線は下がらない', () => {
    forAll(
      8803,
      300,
      (r) => {
        const n = r.int(1, 30);
        let a = 0;
        let p = 0;
        return Array.from({ length: n }, (_, i): CurvePoint => {
          const v = r.pick([-3, -1.6, -1, -0.5, 0, 0.5, 2, 7]);
          const pr = r.bool(0.3) && v < -1 ? -1 : v;
          a += v;
          p += pr;
          return { id: `p${i}`, grade: 'B', r: v, plannedR: pr, actualCum: a, plannedCum: p };
        });
      },
      (curve) => {
        const g = curveGeometry(curve);
        const all = [g.points, g.area ?? ''].flatMap(pointsOf);
        for (const pt of all) {
          expect(Number.isFinite(pt.x) && Number.isFinite(pt.y)).toBe(true);
          expect(pt.x).toBeGreaterThanOrEqual(0);
          expect(pt.x).toBeLessThanOrEqual(100);
          expect(pt.y).toBeGreaterThanOrEqual(0);
          expect(pt.y).toBeLessThanOrEqual(100);
        }
        expect(pointsOf(g.points)).toHaveLength(curve.length + 1);
        const anyGap = curve.some((c) => c.plannedCum - c.actualCum > 1e-9);
        expect(g.area !== null).toBe(anyGap);
        // 右上がり: 前の点より下がらず（y が増えない）、最後の高さは 2 つの累積の差
        const ps = pointsOf(g.points);
        ps.forEach((pt, i) => {
          expect(pt.y).toBeLessThanOrEqual((ps[i - 1]?.y ?? 100) + 1e-9);
        });
        const end = curve.at(-1);
        const cost = (end?.plannedCum ?? 0) - (end?.actualCum ?? 0);
        expect(Math.abs(rOfY(ps.at(-1)?.y ?? 0, g) - cost)).toBeLessThan(0.01);
        // 目盛りは 3〜7 本で 0 を含む
        expect(g.ticks.length).toBeGreaterThanOrEqual(3);
        expect(g.ticks.length).toBeLessThanOrEqual(7);
        expect(g.ticks.some((t) => t.zero)).toBe(true);
      },
    );
  });
});
