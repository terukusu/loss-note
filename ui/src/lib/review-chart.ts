// 規律コストの曲線の描く位置（Issue #88 契約 P-4。設計書 6.2）。DOM なし。
// 面は viewBox 0〜100 × 0〜100（preserveAspectRatio="none" で幅に伸ばす。線は non-scaling-stroke）。印・右端の札・斜線の
// 模様は伸ばさない別の SVG に百分率の位置で置く（形が潰れない）。
// 横軸は取引の順番（0 = 原点。時刻の間隔ではない）、縦軸は規律コスト（余計に失った R）の累積（上が +。渡す点は負けた取引だけ。#509）。
// 計画どおりの負けは 0 のまま進み、崩れの負けの所だけ上がる（右上がり。#516・C163）。下がることは無い。
// 縦の範囲 = 0〜最後の値（1R に満たなければ 1R に広げる）を、きりのよい刻み（0.5・1・2・2.5・5 × 10^k の R。目盛り 3〜7 本・
// 上の空きが最小）の倍数まで広げ、さらに上下に 8% の余白（端の目盛りの文字が切れない）
import type { Grade } from '../../../core/judge';
import type { CurvePoint } from '../../../core/review';
import { badgeModel, type Tier, type TierSymbol } from './badge';
import { formatR } from './format';

/** 差を差として扱う最小の幅（numeric.ts の誤差の約束） */
const EPS = 1e-9;
const PAD = 0.08;
/** 点の印を全部の点に打つ件数の上限（多いと点が潰れる。崩れの印はいつも打つ） */
const DOT_MAX = 40;
/**
 * 1 件あたりの横幅が 8px を切る件数の目安（面の幅 = 360px で約 130px・720px 以上で約 700px）。超えたら
 * 崩れの印を線の上から横軸の上の帯（rug）に移す（印が線を隠すため）
 */
export const DENSE_NARROW = 16;
export const DENSE_WIDE = 88;
/** rug の印をまとめる横の間隔（面の幅の %） */
const RUG_GAP = 4;

export interface CurveTick {
  readonly r: number;
  /** 面の上からの位置（0〜100） */
  readonly y: number;
  readonly label: string;
  readonly zero: boolean;
}

/** 崩れ（計画どおりの R に置き換えた取引）の印 */
export interface CurveMark {
  readonly x: number;
  readonly y: number;
  readonly tier: Tier;
  readonly symbol: TierSymbol;
}

/** 右端の札（今の値「0.6R」。位置は面の上からの %） */
export interface EndLabel {
  readonly y: number;
  readonly text: string;
}

export interface CurveGeometry {
  /** 規律コストの累積の折れ線（原点を含む。SVG の points） */
  readonly points: string;
  /** 線と 0 の間の面の多角形の points（コストが 0 なら null） */
  readonly area: string | null;
  /** きりのよい刻みの目盛り（0 を含む 3〜7 本） */
  readonly ticks: readonly CurveTick[];
  readonly step: number;
  /** 0 の線の位置 */
  readonly zeroY: number;
  /** 縦の範囲（R） */
  readonly lo: number;
  readonly hi: number;
  /** 崩れの印（判定のバッジと同じ形） */
  readonly marks: readonly CurveMark[];
  /** 線の点（件数が多いときは空） */
  readonly dots: readonly { readonly x: number; readonly y: number }[];
  /** 横軸の上の帯に並べる崩れの印（近いものは 1 つにまとめ、件数を持つ）。件数が多いときに使う */
  readonly rug: readonly (CurveMark & { readonly count: number })[];
  /** 件数が多い（狭い幅 / 広い幅で 1 件あたり 8px を切る）。画面の幅で印の置き場所を切り替える */
  readonly dense: { readonly narrow: boolean; readonly wide: boolean };
  readonly end: EndLabel;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * きりのよい刻み（0.5・1・2・2.5・5 × 10^k の R）。範囲を刻みの倍数まで広げたときの目盛りが 3〜7 本のうち、広げた分（上下の空き）が
 * いちばん小さいもの（同じなら本数の少ない方）。大きな負けの期間でも上端が大きく空かない
 */
export function niceStep(lo: number, hi: number): number {
  let best = { step: 10 ** 9, waste: Number.POSITIVE_INFINITY, count: 0 };
  for (let k = -1; k < 9; k++) {
    for (const m of [1, 2, 2.5, 5]) {
      const step = m * 10 ** k;
      if (step < 0.5 - EPS) continue;
      const a = Math.floor(lo / step + EPS);
      const b = Math.ceil(hi / step - EPS);
      const count = b - a + 1;
      if (count < 3 || count > 7) continue;
      const waste = (b - a) * step - (hi - lo);
      if (waste < best.waste - EPS || (Math.abs(waste - best.waste) <= EPS && count < best.count)) {
        best = { step, waste, count };
      }
    }
  }
  return best.step;
}

/** 失った大きさの文字（符号なし。刻みが整数の目盛りは「2R」、ほかは「1.5R」） */
const sizeR = (r: number) => (r < EPS ? '0' : formatR(r).replace('+', ''));

function tickLabel(r: number, step: number): string {
  if (Math.abs(r) < EPS) return '0';
  if (Number.isInteger(step)) return `${Math.round(r)}R`;
  return sizeR(r);
}

/** 崩れ（置き換えた取引）の判定の形と段 */
function markOf(grade: Grade | null): { tier: Tier; symbol: TierSymbol } {
  const b = badgeModel(grade);
  return { tier: b.tier, symbol: b.symbol };
}

export function curveGeometry(curve: readonly CurvePoint[]): CurveGeometry {
  // 1 件ずつの差（0 以上）を足す（2 つの累積の引き算の誤差を入れない）
  const cost = [0];
  for (const p of curve) cost.push((cost[cost.length - 1] ?? 0) + Math.max(0, p.plannedR - p.r));
  const last = cost[cost.length - 1] ?? 0;
  let lo = 0;
  let hi = Math.max(1, last);
  const step = niceStep(lo, hi);
  lo = Math.floor(lo / step + EPS) * step;
  hi = Math.ceil(hi / step - EPS) * step;
  const tickRs: number[] = [];
  for (let v = lo; v <= hi + EPS; v += step) tickRs.push(Math.abs(v) < EPS ? 0 : v);
  const span = hi - lo;
  const top = hi + span * PAD;
  const bottom = lo - span * PAD;
  const n = curve.length;
  const xOf = (i: number) => (n === 0 ? 0 : round((i / n) * 100));
  const yOf = (r: number) => round(((top - r) / (top - bottom)) * 100);
  const points = cost.map((v, i) => `${xOf(i)},${yOf(v)}`).join(' ');

  const marks: CurveMark[] = [];
  curve.forEach((p, i) => {
    if (p.plannedR - p.r > EPS)
      marks.push({ x: xOf(i + 1), y: yOf(cost[i + 1] ?? 0), ...markOf(p.grade) });
  });
  const dots =
    n <= DOT_MAX ? curve.map((_, i) => ({ x: xOf(i + 1), y: yOf(cost[i + 1] ?? 0) })) : [];
  // rug: 印を横軸の上の帯に。前の印から RUG_GAP % 以内なら同じ印にまとめる（重い方の段の形を残す）
  const weight: Readonly<Record<Tier, number>> = { worst: 3, break: 2, neutral: 1, plan: 0 };
  const rug: { x: number; y: number; tier: Tier; symbol: TierSymbol; count: number }[] = [];
  for (const m of marks) {
    const near = rug[rug.length - 1];
    if (near && m.x - near.x < RUG_GAP) {
      near.count += 1;
      if (weight[m.tier] > weight[near.tier]) {
        near.tier = m.tier;
        near.symbol = m.symbol;
      }
    } else rug.push({ ...m, y: 100, count: 1 });
  }

  return {
    points,
    area: last > EPS ? `${points} 100,${yOf(0)} 0,${yOf(0)}` : null,
    ticks: tickRs.map((r) => ({ r, y: yOf(r), label: tickLabel(r, step), zero: r === 0 })),
    step,
    zeroY: yOf(0),
    lo: bottom,
    hi: top,
    marks,
    dots,
    rug,
    dense: { narrow: n > DENSE_NARROW, wide: n > DENSE_WIDE },
    end: { y: yOf(last), text: sizeR(last) },
  };
}

/** points の文字 → 点の座標（テスト・検査用） */
export function pointsOf(points: string): readonly { readonly x: number; readonly y: number }[] {
  return points
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => {
      const [x, y] = p.split(',').map(Number);
      return { x: x ?? 0, y: y ?? 0 };
    });
}

/** 面の y → R（curveGeometry の逆。テストで点の R を読み戻す） */
export function rOfY(y: number, g: Pick<CurveGeometry, 'lo' | 'hi'>): number {
  return g.hi - (y / 100) * (g.hi - g.lo);
}
