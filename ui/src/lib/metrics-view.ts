// 「数で見る」の指標のカードの表示の形（Issue #48・設計書 6.1・C95）。DOM・通信に触れない。
// 数は core/review-metrics.ts の reviewMetrics（R と資金の % で正規化した PF・期待値・最大ドローダウンとサイズの妥当さ）。
// 集計の単位（取引 1 件 / 両建てのまとまり 1 件。review-units.ts）→ 指標の 1 件（リスク（%）と数量の比）もここ。
// 成績は R が主で、% は正規化のため（6.3）。色を付けない（P3）
import type { StoredTrade } from '../../../core/record';
import { MIN_JUDGED_FOR_RATE, type ReviewItem } from '../../../core/review';
import { type MetricItem, type ReviewMetrics, reviewMetrics } from '../../../core/review-metrics';
import { formatPct, formatR, formatRate, formatTimes } from './format';
import type { ReviewUnit } from './review-units';

export const METRICS_TITLE = '指標';
export const METRICS_COLUMNS = { actual: '実際', planned: '計画どおりだったら' } as const;
export const METRICS_FEW = '件数が少ない';
export const METRICS_LABEL = {
  pf: 'PF',
  expectancy: '期待値（1 件あたり）',
  drawdown: '最大ドローダウン',
  drawdownPct: '最大ドローダウン（資金の %）',
} as const;
export const SIZING_TITLE = 'サイズの妥当さ';
export const SIZING_EMPTY = '数量の比が出る取引がありません';
export const NO_PCT = '資金の % が出る取引がありません';
/** 「i」の説明（指標の定義。設計書 6.1・C95） */
export const METRICS_INFO: readonly string[] = [
  'PF は、勝ちの R の合計 ÷ 負けの R の合計です。1 を超えると勝ちが負けを上回っています。',
  '期待値は、1 件あたりの平均の R です。',
  '最大ドローダウンは、累積の R がそれまでのいちばん高い所から落ちた幅のうち、いちばん大きいものです。',
  '資金の % は、R × その取引のリスク（%）です。取引ごとに口座の資金で割った値を順に合計したもので、口座の残高ではありません。',
  '計画どおりだったらは、−1.0R より大きく負けた B・C を −1.0R に、許容リスクを超えた数量を許容の数量に置き換えた値です。危ない勝ちはどちらにも入っています。',
  '数量の比は、リスク（%）÷ 許容リスクです。1 を超えると許容より多く賭けています。',
];

export interface MetricRow {
  readonly key: keyof typeof METRICS_LABEL;
  readonly label: string;
  readonly actual: string;
  readonly planned: string;
  /** 件数が少なく数を出さない（actual・planned は「件数が少ない」） */
  readonly few: boolean;
}

export interface MetricsModel {
  readonly metrics: ReviewMetrics;
  readonly rows: readonly MetricRow[];
  /** 件数が少ないときの 1 行「あと 1 件で PF・期待値が表示されます（R の出た取引 4 件）」 */
  readonly fewText: string | null;
  /** 添えの文（R が出ない・% が出ない・危ない勝ち） */
  readonly notes: readonly string[];
  /** サイズの妥当さの 2 行（比が出なければ null） */
  readonly sizing: { readonly lead: string; readonly over: string } | null;
}

/** PF の表示（小数 2 桁へ四捨五入。負けが無ければ「負けなし」） */
export function formatPf(pf: number | null): string {
  if (pf === null) return '負けなし';
  if (!Number.isFinite(pf)) return 'PF なし';
  return (Math.round(pf * 100 + 1e-9) / 100).toFixed(2);
}

/** 下げの表示（R）: 「−1.5R」・下げが無ければ「±0.0R」 */
function ddR(dd: number): string {
  return formatR(dd === 0 ? 0 : -dd);
}

/** 下げの表示（%）: 小数 1 桁へ切り上げて「−3.0%」（リスク（%）と同じ切り上げ。小さく見せない）・無ければ「±0.0%」 */
function ddPct(dd: number): string {
  const t = formatPct(dd);
  return t === '0.0%' ? '±0.0%' : `−${t}`;
}

/** 集計の単位 → 指標の 1 件（item は規律の集計と同じ 1 件。リスク（%）・数量の比を足す） */
export function metricItemOf(u: ReviewUnit, item: ReviewItem, riskPct?: number): MetricItem {
  const risk =
    u.kind === 'trade' ? riskPct : u.group.evaluation.ok ? u.group.evaluation.riskPct : undefined;
  if (risk === undefined || !Number.isFinite(risk) || !(risk > 0)) return item;
  const tol = toleranceOf(u.kind === 'trade' ? [u.trade] : u.group.trades);
  return { ...item, riskPct: risk, ...(tol === undefined ? {} : { sizingRatio: risk / tol }) };
}

/** 許容リスク（取引の snapshot。まとまりはすべてのメンバーで同じときだけ） */
function toleranceOf(trades: readonly StoredTrade[]): number | undefined {
  const tols = new Set(trades.map((t) => t.snapshot.riskTolerancePct));
  const [tol] = [...tols];
  return tols.size === 1 && tol !== undefined && Number.isFinite(tol) && tol > 0 ? tol : undefined;
}

export function metricsModel(
  items: readonly MetricItem[],
  opts: { readonly includeImports: boolean },
): MetricsModel {
  const m = reviewMetrics(items, opts);
  const few = !m.enough;
  // R の出た単位が 0 件なら下げも「件数が少ない」（±0.0R を事実のように見せない）
  const none = m.count === 0;
  const dd = (x: string) => (none ? METRICS_FEW : x);
  const rate = (x: string) => (few ? METRICS_FEW : x);
  const rows: MetricRow[] = [
    {
      key: 'pf',
      label: METRICS_LABEL.pf,
      actual: rate(formatPf(m.actual.pf)),
      planned: rate(formatPf(m.planned.pf)),
      few,
    },
    {
      key: 'expectancy',
      label: METRICS_LABEL.expectancy,
      actual: rate(formatR(m.actual.expectancy)),
      planned: rate(formatR(m.planned.expectancy)),
      few,
    },
    {
      key: 'drawdown',
      label: METRICS_LABEL.drawdown,
      actual: dd(ddR(m.actual.maxDrawdown)),
      planned: dd(ddR(m.planned.maxDrawdown)),
      few: none,
    },
    ...(m.pct === null
      ? []
      : [
          {
            key: 'drawdownPct' as const,
            label: METRICS_LABEL.drawdownPct,
            actual: ddPct(m.pct.actual),
            planned: ddPct(m.pct.planned),
            few: false,
          },
        ]),
  ];
  const notes: string[] = [];
  if (m.noR > 0) notes.push(`R が出ない ${m.noR} 件は入れていません`);
  if (m.pct === null) {
    if (m.count > 0) notes.push(NO_PCT);
  } else if (m.pct.missing > 0) {
    notes.push(`資金の % が出ない ${m.pct.missing} 件は % に入れていません`);
  }
  const wl = m.withoutLuck;
  if (wl !== null) {
    notes.push(
      wl.enough
        ? // 名前と数の間は折らない（「期待値 / −0.0R」と離さない）
          `危ない勝ち ${wl.luck} 件を除くと PF\u00a0${formatPf(wl.pf)} · 期待値\u00a0${formatR(wl.expectancy)}`
        : `危ない勝ち ${wl.luck} 件を含みます（除くと ${wl.count} 件で件数が少ない）`,
    );
  }
  const s = m.sizing;
  return {
    metrics: m,
    rows,
    fewText: few
      ? `あと ${MIN_JUDGED_FOR_RATE - m.count} 件で PF・期待値が表示されます（R の出た取引 ${m.count} 件）`
      : null,
    notes,
    sizing:
      s === null
        ? null
        : {
            lead: `数量の比 ${s.count} 件 · 平均 ${formatTimes(s.mean)} 倍 · 最大 ${formatTimes(s.max)} 倍`,
            over:
              s.overRate === null
                ? `許容を超えた ${s.over} 件`
                : `許容を超えた ${s.over} 件（${formatRate(s.overRate)}）`,
          },
  };
}
