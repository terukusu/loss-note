// 期間の指標を R と資金の % で正規化して比べる（Issue #48・設計書 6.1・C95）。判定・R・リスク（%）は記録・一覧と同じ計算
// の結果を受けるだけで、ここでは数えて足すだけ。時刻・DOM・通信に触れず、入力を変えない。
// - 対象と並び = 6.2 の曲線（reviewPeriod の curve。期間に決済した単位から取り込みを既定で外し、R の出た単位を決済の古い順）
// - PF = 勝ちの R の合計 ÷ 負けの R の絶対値の合計（|R| ≤ TOL はどちらにも入れない。負けが無ければ null =「負けなし」）
// - 期待値 = R の合計 ÷ 件数（損益 0 も件数に入る）
// - 最大ドローダウン = 0 から始めた累積の、それまでの最大からの下げの最大（0 以上）
// - 資金の % = R × リスク（%）（その取引の口座の資金に対する %。口座が 2 つ以上でも 1 本の列に足す。複利にしない）。
//   リスク（%）が出ない単位は % の列に入れず件数を数える
// - 計画どおりだったら: R は 6.2 の計画どおりの R、% はさらにリスク（%）を許容に直す（リスク（%）÷ max(1, 数量の比)）
// - 数量の比（C42）= リスク（%）÷ 許容リスク。超えた = 比 > 1 + TOL
// - 件数が少ない（6.1）: R の出た単位が 5 件未満なら PF・期待値を出さない（enough = false）。比の割合も比の出た 5 件から
import { TOL } from './numeric';
import { MIN_JUDGED_FOR_RATE, type ReviewItem, reviewPeriod } from './review';

/** 指標の 1 件（集計の 1 件 + リスク（%）と数量の比。どちらも出ないときは無し） */
export interface MetricItem extends ReviewItem {
  /** リスク（%）= 1R ÷ 資金 × 100（5.1。まとまりは 5.8 の 8） */
  readonly riskPct?: number;
  /** 数量の比 = リスク（%）÷ 許容リスク（C42） */
  readonly sizingRatio?: number;
}

/** 1 本の列（実際 / 計画どおりだったら）の指標 */
export interface SeriesMetrics {
  /** PF。負けが無ければ null（「負けなし」） */
  readonly pf: number | null;
  /** 1 件あたりの平均 R */
  readonly expectancy: number;
  /** 最大ドローダウン（R。0 以上） */
  readonly maxDrawdown: number;
}

export interface ReviewMetrics {
  /** R の出た単位の件数（6.2 の曲線の点の数） */
  readonly count: number;
  /** R が出ない単位の件数（指標に入れていない） */
  readonly noR: number;
  /** PF・期待値を出せる件数か（R の出た単位が 5 件以上） */
  readonly enough: boolean;
  readonly actual: SeriesMetrics;
  readonly planned: SeriesMetrics;
  /** 資金の % の最大ドローダウン（R の出た単位のうちリスク（%）の出た単位が 0 件なら null） */
  readonly pct: {
    readonly count: number;
    /** R は出たがリスク（%）が出ない単位の件数 */
    readonly missing: number;
    readonly actual: number;
    readonly planned: number;
  } | null;
  /** 危ない勝ちを除いた実際の PF・期待値（危ない勝ちが無ければ null） */
  readonly withoutLuck: {
    readonly luck: number;
    readonly count: number;
    readonly enough: boolean;
    readonly pf: number | null;
    readonly expectancy: number;
  } | null;
  /** サイズの妥当さ（比の出た単位が 0 件なら null） */
  readonly sizing: {
    readonly count: number;
    readonly mean: number;
    readonly max: number;
    /** 許容を超えた件数（比 > 1） */
    readonly over: number;
    /** 超えた割合（0〜1）。比の出た単位が 5 件未満なら null */
    readonly overRate: number | null;
  } | null;
}

/** PF（勝ちの合計 ÷ 負けの絶対値の合計）。負けが無ければ null */
export function profitFactor(rs: readonly number[]): number | null {
  let win = 0;
  let loss = 0;
  for (const r of rs) {
    if (r > TOL) win += r;
    else if (r < -TOL) loss -= r;
  }
  return loss > 0 ? win / loss : null;
}

/** 最大ドローダウン（0 から始めた累積の、それまでの最大からの下げの最大。0 以上） */
export function maxDrawdown(steps: readonly number[]): number {
  let cum = 0;
  let peak = 0;
  let dd = 0;
  for (const s of steps) {
    cum += s;
    if (cum > peak) peak = cum;
    if (peak - cum > dd) dd = peak - cum;
  }
  return dd;
}

function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

function series(rs: readonly number[]): SeriesMetrics {
  return { pf: profitFactor(rs), expectancy: mean(rs), maxDrawdown: maxDrawdown(rs) };
}

const finite = (x: number | undefined): x is number => x !== undefined && Number.isFinite(x);

export function reviewMetrics(
  items: readonly MetricItem[],
  opts: { readonly includeImports: boolean },
): ReviewMetrics {
  const v = reviewPeriod(items, opts);
  const byId = new Map(items.map((i) => [i.id, i]));
  const actualR = v.curve.map((p) => p.r);
  const plannedR = v.curve.map((p) => p.plannedR);

  // 資金の %（リスク（%）の出た点だけ。並びは曲線のまま）
  const pctActual: number[] = [];
  const pctPlanned: number[] = [];
  for (const p of v.curve) {
    const it = byId.get(p.id);
    const risk = it?.riskPct;
    if (!finite(risk) || !(risk > 0)) continue;
    const ratio = it?.sizingRatio;
    const plannedRisk = finite(ratio) && ratio > 1 ? risk / ratio : risk;
    pctActual.push(p.r * risk);
    pctPlanned.push(p.plannedR * plannedRisk);
  }

  // 危ない勝ちを除いた実際
  const luckless = v.curve.filter((p) => p.grade !== 'riskyWin').map((p) => p.r);
  const luck = v.curve.length - luckless.length;

  // サイズの妥当さ（対象 = 取り込みを既定で外した単位。R が出なくても比が出れば数える）
  const target = opts.includeImports ? items : items.filter((i) => !i.imported);
  const ratios = target.map((i) => i.sizingRatio).filter((x): x is number => finite(x) && x > 0);
  const over = ratios.filter((x) => x > 1 + TOL).length;

  return {
    count: v.curve.length,
    noR: v.noR,
    enough: v.curve.length >= MIN_JUDGED_FOR_RATE,
    actual: series(actualR),
    planned: series(plannedR),
    pct:
      pctActual.length === 0
        ? null
        : {
            count: pctActual.length,
            missing: v.curve.length - pctActual.length,
            actual: maxDrawdown(pctActual),
            planned: maxDrawdown(pctPlanned),
          },
    withoutLuck:
      luck === 0
        ? null
        : {
            luck,
            count: luckless.length,
            enough: luckless.length >= MIN_JUDGED_FOR_RATE,
            pf: profitFactor(luckless),
            expectancy: mean(luckless),
          },
    sizing:
      ratios.length === 0
        ? null
        : {
            count: ratios.length,
            mean: mean(ratios),
            max: ratios.reduce((a, b) => Math.max(a, b), 0),
            over,
            overRate: ratios.length >= MIN_JUDGED_FOR_RATE ? over / ratios.length : null,
          },
  };
}
