// 設定の次の画面「チャート」（#446・設計書 C136）の欄の並び・名前・文と、見本の足（架空の値）の純関数
import type {
  ColorKey,
  IndColor,
  Indicator,
  PeriodErrorKind,
  PeriodKey,
  ShowKey,
} from '../../../core/chart-settings';
import { periodRange } from '../../../core/chart-settings';
import type { Bar } from './bars-chart';

export const CHART_SETTINGS_TITLE = 'チャート';
export const CHART_SETTINGS_LEAD =
  '取引の「当時のチャート」に出す指標です。変えると、その場で保存します。';
/** 設定の画面の外（当時のチャート）で知らせる保存の失敗 */
export const CHART_NOT_SAVED = '指標の設定を保存できず、前の設定に戻しました';
/** 表示の切り替え（#462・C140）。押すとすぐ図に効く */
export const CHART_SHOW_TITLE = '表示';
export const CHART_SHOW: readonly { readonly key: ShowKey; readonly label: string }[] = [
  { key: 'ema', label: '移動平均' },
  { key: 'ichimoku', label: '一目均衡表' },
  { key: 'rsi', label: 'RSI' },
  { key: 'stoch', label: 'ストキャスティクス' },
  { key: 'macd', label: 'MACD' },
  { key: 'pnl', label: '含み損益' },
];
export const CHART_SHOW_PNL_NOTE = '含み損益は取引の詳細だけで表示します';
/** 表示していない指標のカードの題の横 */
export const CHART_HIDDEN = '表示していません';
/** 図から開く設定のシートの題とボタンの名前 */
export const CHART_TUNE_TITLE = '指標の設定';
export const CHART_SETTINGS_INFO = {
  label: '指標の計算',
  body: [
    '指標は、選んだ時間足の終値（ストキャスティクスと一目均衡表は高値と安値も）から計算します。EMA は 2 ÷（期間 + 1）の重みで最初の期間の平均から始め、RSI は Wilder の平滑、ストキャスティクスはスローです。',
    '一目均衡表の転換線・基準線・先行スパン2 は、期間の最高値と最安値の真ん中です。ずらし 26 は当日を含めて数えるので、先行スパンは 25 本先、遅行スパンは 25 本前に置きます。先行スパン1 が 2 より上なら上昇の雲（先行1 の色）、下なら下降の雲（先行2 の色に斜線）です。最後の足より先の雲は表示しません。',
    '計算の始まりに近い足では値が大きくずれるので、落ち着くまでの足には線を出しません（RSI 14 は 43 本目から、MACD 12/26 は 46 本目から）。取り出し元が違うと、ほかのチャートの値とは少し違います。判定・R には使いません。',
  ],
  id: 'settings-chart-info',
} as const;
export const CHART_DEFAULTS_LABEL = '初期値に戻す';

export const COLOR_NAME: Readonly<Record<IndColor, string>> = {
  sky: '水色',
  blue: '青',
  purple: '紫',
  magenta: '赤紫',
  pink: '桃',
  gray: '灰色',
};

export interface ChartGroup {
  readonly id: Indicator;
  readonly title: string;
  readonly periods: readonly { readonly key: PeriodKey; readonly label: string }[];
  readonly colors: readonly {
    readonly key: ColorKey;
    readonly label: string;
    readonly dash?: boolean;
  }[];
}

export const CHART_GROUPS: readonly ChartGroup[] = [
  {
    id: 'ema',
    title: 'EMA（移動平均）',
    periods: [
      { key: 'ema1', label: '1 本目' },
      { key: 'ema2', label: '2 本目' },
      { key: 'ema3', label: '3 本目' },
    ],
    colors: [
      { key: 'ema1', label: '1 本目' },
      { key: 'ema2', label: '2 本目' },
      { key: 'ema3', label: '3 本目' },
    ],
  },
  {
    id: 'ichimoku',
    title: '一目均衡表',
    periods: [
      { key: 'ichiTenkan', label: '転換線' },
      { key: 'ichiKijun', label: '基準線' },
      { key: 'ichiSpan', label: '先行スパン2' },
      { key: 'ichiShift', label: 'ずらし' },
    ],
    colors: [
      { key: 'ichiTenkan', label: '転換線' },
      { key: 'ichiKijun', label: '基準線' },
      { key: 'ichiLagging', label: '遅行', dash: true },
      { key: 'ichiSpanA', label: '先行1' },
      { key: 'ichiSpanB', label: '先行2', dash: true },
    ],
  },
  {
    id: 'rsi',
    title: 'RSI',
    periods: [{ key: 'rsi', label: '期間' }],
    colors: [{ key: 'rsi', label: 'RSI' }],
  },
  {
    id: 'stoch',
    title: 'ストキャスティクス',
    periods: [
      { key: 'stochK', label: '%K' },
      { key: 'stochSmooth', label: '平滑' },
      { key: 'stochD', label: '%D' },
    ],
    colors: [
      { key: 'stochK', label: '%K' },
      { key: 'stochD', label: '%D', dash: true },
    ],
  },
  {
    id: 'macd',
    title: 'MACD',
    periods: [
      { key: 'macdFast', label: '短期' },
      { key: 'macdSlow', label: '長期' },
      { key: 'macdSignal', label: 'シグナル' },
    ],
    colors: [
      { key: 'macd', label: 'MACD' },
      { key: 'macdSignal', label: 'シグナル', dash: true },
    ],
  },
];

/** 色を選ぶシートの題（「EMA 1 本目の色」「MACD シグナルの色」） */
export function colorTitle(key: ColorKey): string {
  const g = CHART_GROUPS.find((x) => x.colors.some((c) => c.key === key));
  const label = g?.colors.find((c) => c.key === key)?.label ?? '';
  const head = g?.id === 'ema' ? 'EMA' : (g?.title ?? '');
  return `${head === label ? head : `${head} ${label}`}の色`;
}

export function periodErrorText(key: PeriodKey, kind: PeriodErrorKind | undefined): string {
  if (!kind) return '';
  if (kind === 'order') return '長期より小さく';
  const [lo, hi] = periodRange(key);
  return `${lo}〜${hi} の整数`;
}

/** 見本の足（架空。上がって下がって戻す形で、指標の動きが見える） */
export const SAMPLE_BARS: readonly Bar[] = (() => {
  const wave = (i: number) =>
    1000 + 34 * Math.sin(i / 17) + 11 * Math.sin(i / 4.3) + 5 * Math.sin(i * 1.9) + i * 0.12;
  return Array.from({ length: 420 }, (_, i) => {
    const open = wave(i - 1);
    const close = wave(i);
    return {
      time: i * 14_400_000,
      open,
      close,
      high: Math.max(open, close) + 2 + 3 * Math.abs(Math.sin(i * 2.7)),
      low: Math.min(open, close) - 2 - 3 * Math.abs(Math.cos(i * 3.1)),
      volume: 0,
    };
  });
})();
