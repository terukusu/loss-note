// 足ごとのプレミアムの推移（#464・設計書 C142）の見せ方の純関数。計算は core/option-premium.ts、部品は components/PremiumChart.tsx。
// - 買い = 実線・売り = 破線。どの足かは、線の右の札（「P 37,000」）と図の下の行（「買い 1 · P 37,000」）の文字で言う。色で分けない
// - 縦軸は全部の足で同じ円の目盛り（足ごとに変えると、組み合わせの大小を見誤る）
// - 図の高さと行の数は記録だけで決まる = 気配を読む前と後で下が動かない
import type { OptionPosition, OptionQuotes } from '../../../core/option-open-pnl';
import {
  type PremiumAt,
  type PremiumChart,
  type PremiumLine,
  premiumChart,
  premiumLines,
} from '../../../core/option-premium';
import type { Leg } from '../../../core/trade';
import { type PriceScale, priceTicks, stackTagYs } from './bars-chart';
import { formatPlain, formatPrice } from './format';
import { LEG_SIDE_LABEL } from './legs-form';

/** 原資産の値の図と取り違えないよう、題と行の見出しだけでオプションの価格だと分かる言葉にする */
export const PREMIUM_TITLE = 'オプションのプレミアムの推移';
export const PREMIUM_VALUE_HEAD = 'プレミアム（円）';
export const PREMIUM_INFO =
  '原資産（先物）の値ではなく、オプションの価格の図です。足ごとの、1 時間ごとの気配の仲値（売値と買値の真ん中）です。実線は買い、破線は売りの足で、○ はイン、● は決済です。約定の価格は売値か買値に近いので、線と少し離れます。線の切れた所は、気配が無いか、建玉がありません。朝の 5〜8 時台と 16 時台は、立会の終わりと始まりで気配がそろわないことが多いので、気配が無くても線をつなぎます。気配の記録がまったく無い平日は、1 日までは休みの日とみなし、線をつなぎます。立会の無い時間は詰めています。1 時間の途中の値は入りません。判定と集計には使いません。';
export const PREMIUM_SURFACE_LABEL =
  'オプションのプレミアムの推移。← → で時刻を選ぶと、その時刻の足ごとの値を読み上げます';

/** 図の元（chart = 気配を読む前・出せないときは null） */
export interface PremiumView {
  readonly lines: readonly PremiumLine[];
  readonly chart: PremiumChart | null;
}

export const premiumStart = (p: OptionPosition, legs: readonly Leg[]): PremiumView => ({
  lines: premiumLines(p, legs),
  chart: null,
});

export const premiumDone = (
  p: OptionPosition,
  v: PremiumView,
  quotes: OptionQuotes,
): PremiumView => ({ ...v, chart: premiumChart(p, v.lines, quotes) });

const hasMonths = (lines: readonly PremiumLine[]) => new Set(lines.map((l) => l.month)).size > 1;

/** 「P 37,000」。限月が 2 つなら「P 37,000 1月」 */
const contractText = (l: PremiumLine, months: boolean): string =>
  `${l.optionType} ${formatPrice(l.strike)}${months ? ` ${Number(l.month.slice(5))}月` : ''}`;

const AT_TEXT = {
  none: '気配なし',
  before: '未約定',
  after: '決済済み',
  flat: '建玉なし',
} as const;
const atText = (v: PremiumAt): string =>
  typeof v === 'number' ? `約 ${formatPrice(v)}` : AT_TEXT[v];

export interface PremiumRow {
  readonly key: string;
  readonly sell: boolean;
  /** 「買い 1 · P 37,000」 */
  readonly name: string;
  /** 選んだ時刻の値。選んでいなければ「260 → 210」（気配の 1 つも無い足は「気配なし」） */
  readonly value: string;
  /** 選んでいないときの値（選んで短くなっても、行の高さを保つ） */
  readonly rest: string;
}

const average = (all: readonly { readonly price: number; readonly quantity: number }[]): number =>
  Math.round(
    (all.reduce((sum, x) => sum + x.price * x.quantity, 0) /
      all.reduce((sum, x) => sum + x.quantity, 0)) *
      10,
  ) / 10;

/** 「260 → 210」。値が 2 つまでは「130 / 150」、3 つ以上なら枚数で重みをつけた「平均 140 → 90」（1 つずつの値は足の表にある） */
function fillsText({ fills }: PremiumLine): string {
  const sides = [fills.map((f) => f.open), fills.map((f) => f.close)].map((side) =>
    side.map((x, i) => ({ price: x.price, quantity: fills[i]?.quantity ?? 0 })),
  );
  const distinct = sides.map((side) => [...new Set(side.map((x) => x.price))]);
  const gone = fills.every((f) => f.expired) ? ' 満期で消滅' : '';
  const text = distinct.some((d) => d.length > 2)
    ? `平均 ${sides.map((side) => formatPrice(average(side))).join(' → ')}`
    : distinct.map((d) => d.map(formatPrice).join(' / ')).join(' → ');
  return `${text}${gone}`;
}

/** 図の下の行（凡例を兼ねる） */
export function premiumRows({ lines, chart }: PremiumView, selected: number | null): PremiumRow[] {
  const months = hasMonths(lines);
  return lines.map((l, i) => {
    const s = chart?.series[i];
    const at = selected === null ? undefined : s?.at[selected];
    const rest = fillsText(l);
    return {
      key: l.key,
      sell: l.side === 'sell',
      name: `${LEG_SIDE_LABEL[l.side]} ${formatPlain(l.quantity)} · ${contractText(l, months)}`,
      value: at !== undefined ? atText(at) : s?.runs.length === 0 ? AT_TEXT.none : rest,
      rest,
    };
  });
}

// ── 図 ──

/** 札の間（12px の文字が接しない） */
const TAG_GAP = 16;
const TAG_HALF = 7;
const LOW_H = 104;
const HIGH_H = 132;

const contractsOf = (lines: readonly PremiumLine[]) =>
  new Set(lines.map((l) => contractText(l, true))).size;

/** 図の高さ（px）: 足が 1〜2 本なら低く、札が増えたら札の並ぶ高さまで */
export function premiumHeight(lines: readonly PremiumLine[]): number {
  const n = contractsOf(lines);
  return Math.max(n <= 2 ? LOW_H : HIGH_H, n * TAG_GAP + TAG_HALF * 2);
}

/** 札に限月が付くか（右の欄の幅） */
export const isWideTag = (lines: readonly PremiumLine[]): boolean => hasMonths(lines);

export interface PremiumPlot {
  readonly height: number;
  readonly y: (price: number) => number;
  readonly ticks: readonly number[];
  readonly tags: readonly { readonly text: string; readonly y: number }[];
}

/** 縦の割り付け: 値の範囲（0 が近ければ 0 から）・目盛り・線の右の札 */
export function premiumPlot(lines: readonly PremiumLine[], chart: PremiumChart): PremiumPlot {
  const height = premiumHeight(lines);
  const all = chart.series.flatMap((s) => [
    ...s.runs.flat().map((q) => q.price),
    ...s.marks.map((m) => m.price),
  ]);
  const [lo, hi] = [Math.min(...all), Math.max(...all)];
  const bottom = lo <= hi / 2 ? 0 : lo;
  const pad = (hi - bottom) * 0.08 || Math.max(1, hi * 0.05);
  const scale: PriceScale = { min: bottom === 0 ? 0 : bottom - pad, max: hi + pad };
  const y = (price: number) =>
    TAG_HALF + ((scale.max - price) / (scale.max - scale.min)) * (height - TAG_HALF * 2);
  const months = hasMonths(lines);
  /** 契約ごとの、いちばん後の値 */
  const last = new Map<string, { x: number; y: number }>();
  lines.forEach((l, i) => {
    const s = chart.series[i];
    if (!s) return;
    // 気配の無い足は約定の印の横に
    const points = s.runs.length > 0 ? s.runs.flat() : s.marks;
    for (const q of points) {
      const key = contractText(l, months);
      if (q.x >= (last.get(key)?.x ?? -1)) last.set(key, { x: q.x, y: y(q.price) });
    }
  });
  const placed = stackTagYs(
    [...last].map(([key, at]) => ({ key, y: at.y })),
    TAG_HALF,
    height - TAG_HALF,
    TAG_GAP,
  );
  return {
    height,
    y,
    ticks: priceTicks(scale.min, scale.max, 4),
    tags: [...placed].map(([text, at]) => ({ text, y: at })),
  };
}

/** つながった点の並び → 横 0〜1000 の図の線（1 点だけの所は点で描くので含めない） */
export const premiumPath = (
  runs: PremiumChart['series'][number]['runs'],
  y: (price: number) => number,
): string =>
  runs
    .filter((r) => r.length > 1)
    .map((r) =>
      r
        .map((q, i) => `${i === 0 ? 'M' : 'L'}${(q.x * 1000).toFixed(1)} ${y(q.price).toFixed(1)}`)
        .join(''),
    )
    .join('');

// ── 選ぶ ──

/** 横の位置（0〜1）にいちばん近い時刻 */
export function nearestHour(chart: PremiumChart, x: number): number | null {
  let best: number | null = null;
  chart.hours.forEach((h, i) => {
    if (best === null || Math.abs(h.x - x) < Math.abs((chart.hours[best]?.x ?? 0) - x)) best = i;
  });
  return best;
}

/** キー → 選ぶ時刻（使わないキーは undefined。選んでいなければ端から） */
export function stepHour(
  chart: PremiumChart,
  selected: number | null,
  key: string,
): number | undefined {
  const last = chart.hours.length - 1;
  if (last < 0) return undefined;
  if (key === 'ArrowRight') return selected === null ? 0 : Math.min(last, selected + 1);
  if (key === 'ArrowLeft') return selected === null ? last : Math.max(0, selected - 1);
  return undefined;
}

/** 読み上げ「1/4 10:59、買い 1 · P 37,000 約 220、…」 */
export const premiumSpeech = (when: string, rows: readonly PremiumRow[]): string =>
  [when, ...rows.map((r) => `${r.name} ${r.value}`)].join('、');
