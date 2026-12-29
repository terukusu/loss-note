/**
 * 当時のチャートの指標の設定（#446・設計書 C136・ADR-0039）: 期間・線の色・表示するか。既定はここだけが持つ（API は保存された値を返すだけ）。
 * 色は色の ID で持ち、値はテーマごとのトークン（--ind-<ID>）で引く。API の検査（schema.py の validate_chart_settings）と
 * 範囲・色・大小の規則が同じことは共有の fixture chart-settings.json で突き合わせる
 */

export const INDICATORS = ['ema', 'ichimoku', 'rsi', 'stoch', 'macd'] as const;
export type Indicator = (typeof INDICATORS)[number];
/** 図に出す / 出さないを選べるもの: 指標と、保有中の含み損益の段（#462・C140） */
export const SHOW_KEYS = [...INDICATORS, 'pnl'] as const;
export type ShowKey = (typeof SHOW_KEYS)[number];

/** 選べる色。判定の段（緑・橙・赤）と、それに近い黄・青緑・茶は置かない */
export const IND_COLORS = ['sky', 'blue', 'purple', 'magenta', 'pink', 'gray'] as const;
export type IndColor = (typeof IND_COLORS)[number];

export const PERIOD_KEYS = [
  'ema1',
  'ema2',
  'ema3',
  'rsi',
  'stochK',
  'stochSmooth',
  'stochD',
  'macdFast',
  'macdSlow',
  'macdSignal',
  'ichiTenkan',
  'ichiKijun',
  'ichiSpan',
  'ichiShift',
] as const;
export type PeriodKey = (typeof PERIOD_KEYS)[number];

export const COLOR_KEYS = [
  'ema1',
  'ema2',
  'ema3',
  'rsi',
  'stochK',
  'stochD',
  'macd',
  'macdSignal',
  'ichiTenkan',
  'ichiKijun',
  'ichiLagging',
  'ichiSpanA',
  'ichiSpanB',
] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];

/**
 * 後から足した鍵（含み損益 #462・一目均衡表 #477）。前からの文書には無いので、無ければ初めの値で読む。API は無い本文を受け、保存済みの
 * 値を残す（chart_settings.py の carried）
 */
export const LATER_KEYS = {
  show: ['pnl', 'ichimoku'],
  periods: ['ichiTenkan', 'ichiKijun', 'ichiSpan', 'ichiShift'],
  colors: ['ichiTenkan', 'ichiKijun', 'ichiLagging', 'ichiSpanA', 'ichiSpanB'],
} as const;

export interface ChartSettings {
  readonly show: Readonly<Record<ShowKey, boolean>>;
  readonly periods: Readonly<Record<PeriodKey, number>>;
  readonly colors: Readonly<Record<ColorKey, IndColor>>;
}

export const DEFAULT_CHART_SETTINGS: ChartSettings = {
  show: { ema: true, ichimoku: false, rsi: true, stoch: true, macd: true, pnl: true },
  periods: {
    ema1: 5,
    ema2: 25,
    ema3: 75,
    rsi: 14,
    stochK: 14,
    stochSmooth: 3,
    stochD: 3,
    macdFast: 12,
    macdSlow: 26,
    macdSignal: 9,
    ichiTenkan: 9,
    ichiKijun: 26,
    ichiSpan: 52,
    ichiShift: 26,
  },
  colors: {
    ema1: 'sky',
    ema2: 'magenta',
    ema3: 'purple',
    rsi: 'purple',
    stochK: 'sky',
    stochD: 'magenta',
    macd: 'sky',
    macdSignal: 'magenta',
    ichiTenkan: 'blue',
    ichiKijun: 'pink',
    ichiLagging: 'purple',
    ichiSpanA: 'sky',
    ichiSpanB: 'magenta',
  },
};

/** 期間の範囲（両端を含む整数） */
export function periodRange(key: PeriodKey): readonly [number, number] {
  return key === 'stochSmooth' || key === 'stochD' ? [1, 20] : [2, 100];
}

export type PeriodErrorKind = 'range' | 'order';

/** 期間の誤り（範囲の外・整数でない = range、MACD の 短期 ≥ 長期 = order。order は短期の欄に付ける） */
export function periodErrors(
  periods: Readonly<Record<PeriodKey, number | null>>,
): Partial<Record<PeriodKey, PeriodErrorKind>> {
  const out: Partial<Record<PeriodKey, PeriodErrorKind>> = {};
  for (const key of PERIOD_KEYS) {
    const v = periods[key];
    const [lo, hi] = periodRange(key);
    if (v === null || !Number.isInteger(v) || v < lo || v > hi) out[key] = 'range';
  }
  const { macdFast, macdSlow } = periods;
  if (!out.macdFast && !out.macdSlow && (macdFast as number) >= (macdSlow as number)) {
    out.macdFast = 'order';
  }
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** 保存された値を読む（形が違えば null = 既定で描く。知らない鍵は落とす。後から足した鍵が無ければ初めの値） */
export function parseChartSettings(v: unknown): ChartSettings | null {
  if (!isObject(v) || !isObject(v.show) || !isObject(v.periods) || !isObject(v.colors)) return null;
  const filled = (part: keyof typeof LATER_KEYS, from: Record<string, unknown>) => {
    const later: Readonly<Record<string, unknown>> = DEFAULT_CHART_SETTINGS[part];
    const out = { ...from };
    for (const k of LATER_KEYS[part]) if (out[k] === undefined) out[k] = later[k];
    return out;
  };
  const show = filled('show', v.show);
  const periods = filled('periods', v.periods);
  const colors = filled('colors', v.colors);
  if (!SHOW_KEYS.every((k) => typeof show[k] === 'boolean')) return null;
  if (!COLOR_KEYS.every((k) => (IND_COLORS as readonly unknown[]).includes(colors[k]))) return null;
  if (!PERIOD_KEYS.every((k) => typeof periods[k] === 'number')) return null;
  const pick = <K extends string, V>(keys: readonly K[], from: Record<string, unknown>) =>
    Object.fromEntries(keys.map((k) => [k, from[k]])) as Record<K, V>;
  const p = pick<PeriodKey, number>(PERIOD_KEYS, periods);
  if (Object.keys(periodErrors(p)).length > 0) return null;
  return {
    show: pick<ShowKey, boolean>(SHOW_KEYS, show),
    periods: p,
    colors: pick<ColorKey, IndColor>(COLOR_KEYS, colors),
  };
}

export const sameChartSettings = (a: ChartSettings, b: ChartSettings): boolean =>
  SHOW_KEYS.every((k) => a.show[k] === b.show[k]) &&
  PERIOD_KEYS.every((k) => a.periods[k] === b.periods[k]) &&
  COLOR_KEYS.every((k) => a.colors[k] === b.colors[k]);

/**
 * ほかの端末の変更と合わせる: base（こちらが最後に読んだ設定）から mine で変えた項目だけを theirs に載せる。MACD の短期と長期は大小の
 * 決まりがあるので、どちらかを変えていれば両方をこちらの値にする
 */
export function mergeChartSettings(
  base: ChartSettings,
  mine: ChartSettings,
  theirs: ChartSettings,
): ChartSettings {
  const over = <K extends string, V>(
    b: Readonly<Record<K, V>>,
    m: Readonly<Record<K, V>>,
    t: Readonly<Record<K, V>>,
  ): Record<K, V> => {
    const out: Record<K, V> = { ...t };
    for (const k of Object.keys(m) as K[]) if (m[k] !== b[k]) out[k] = m[k];
    return out;
  };
  const periods = over(base.periods, mine.periods, theirs.periods);
  const { macdFast, macdSlow } = mine.periods;
  if (macdFast !== base.periods.macdFast || macdSlow !== base.periods.macdSlow) {
    periods.macdFast = macdFast;
    periods.macdSlow = macdSlow;
  }
  return {
    show: over(base.show, mine.show, theirs.show),
    periods,
    colors: over(base.colors, mine.colors, theirs.colors),
  };
}
