// チャートの値で入れた原資産の価格（#459・設計書 C139）の見え方の純関数。値を入れるのは API（足が付いたとき）で、画面は
// 取引の最上位の印 chartPrices を見て「約」と出すだけ。印は入れた値と今の値が同じ間だけ効く（下書きで違う値を打てばすぐ消える）
import {
  type ChartPrice,
  type ChartPriceField,
  type ChartPrices,
  isPendingReview,
  lacksUnderlyingPrice,
  type StoredTrade,
} from '../../../core/record';
import { formatPrice } from './format';
import { type Draft, parseNum } from './record-form';
import type { Marks } from './statement-fill';

/** 印のある値の前に付ける字 */
export const APPROX = '約';
export const CHART_PRICE_NOTE = 'チャートの値（おおよそ）';
/** 2 欄の下の 1 行（欄の読み上げの説明にも使う） */
export const CHART_PRICE_NOTE_ID = 'record-chart-price';
export const CHART_PRICE_INFO = {
  label: CHART_PRICE_NOTE,
  body: [
    '当時の日経225 のチャートから、エントリーと決済の時刻の値を 10 円単位で入れています。満期（SQ）で決済したときは、SQ の日の朝 9 時の値です。',
    '先物の価格や SQ 値とは少しずれます。違っていたら打ち直してください。変えた欄に自動で入れ直すことはありません。',
  ],
  id: 'info-chart-price',
} as const;

const FIELDS: readonly ChartPriceField[] = ['entry', 'exit'];
const DRAFT_FIELD = { entry: 'entryPrice', exit: 'exitPrice' } as const;
export type PriceDraftField = (typeof DRAFT_FIELD)[ChartPriceField];

const priceOf = (t: Pick<StoredTrade, 'record'>, f: ChartPriceField): number | undefined =>
  f === 'entry' ? t.record.entries[0].price : t.record.exit.price;

/** その欄の今の値がチャートの値か */
export function isChartPrice(
  t: Pick<StoredTrade, 'record' | 'chartPrices'>,
  f: ChartPriceField,
): boolean {
  const mark = t.chartPrices?.[f];
  return mark !== undefined && mark.price === priceOf(t, f);
}

/** 価格の文字（チャートの値なら「約 50,120」） */
export function priceText(
  t: Pick<StoredTrade, 'record' | 'chartPrices'>,
  f: ChartPriceField,
  price: number,
): string {
  return isChartPrice(t, f) ? `${APPROX} ${formatPrice(price)}` : formatPrice(price);
}

/** 原資産の 2 欄を答えの画面の LC の上に置くか: 価格の無い振り返り待ち（C108）と、チャートの値が入った振り返り待ち */
export function asksUnderlyingPrice(t: Pick<StoredTrade, 'record' | 'chartPrices'>): boolean {
  if (lacksUnderlyingPrice(t.record)) return true;
  return (
    isPendingReview(t.record) &&
    t.record.legs !== undefined &&
    FIELDS.some((f) => isChartPrice(t, f))
  );
}

/** 下書きの欄の印: 欄の値がチャートの値のままの間だけ */
export function chartPriceMarks(
  t: Pick<StoredTrade, 'chartPrices'> | null,
  draft: Pick<Draft, PriceDraftField>,
): Marks {
  const out: Partial<Record<PriceDraftField, 'chart'>> = {};
  for (const f of FIELDS) {
    const mark = t?.chartPrices?.[f];
    if (mark === undefined) continue;
    const v = parseNum(draft[DRAFT_FIELD[f]]);
    if (v.ok && v.value === mark.price) out[DRAFT_FIELD[f]] = 'chart';
  }
  return out;
}

function parseMark(v: unknown): ChartPrice | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const { price, timeframe } = v as Record<string, unknown>;
  return typeof price === 'number' && Number.isFinite(price) && typeof timeframe === 'string'
    ? { price, timeframe }
    : undefined;
}

/** 応答の印（無い・形が違えば null） */
export function parseChartPrices(v: unknown): ChartPrices | null {
  if (typeof v !== 'object' || v === null) return null;
  const src = v as Record<string, unknown>;
  const entry = parseMark(src.entry);
  const exit = parseMark(src.exit);
  if (entry === undefined && exit === undefined) return null;
  return { ...(entry ? { entry } : {}), ...(exit ? { exit } : {}) };
}

/**
 * 画面を開いている間に足が付いた・短い足の値に入れ直された: 応答の印の値を、読み込み済みの振り返り待ちの空の価格と、チャートの値の
 * ままの価格に写す（本人の値は変えない）。updatedAt = 応答の取引の時刻。手元の取引より古い応答の値は写さない
 */
export function withChartPrices(
  t: StoredTrade,
  prices: ChartPrices | null | undefined,
  updatedAt?: number,
): StoredTrade {
  if (!prices || !isPendingReview(t.record) || t.record.legs === undefined) return t;
  if (updatedAt !== undefined && updatedAt < t.updatedAt) return t;
  let record = t.record;
  const marks: { entry?: ChartPrice; exit?: ChartPrice } = { ...t.chartPrices };
  for (const f of FIELDS) {
    const mark = prices[f];
    if (mark === undefined) continue;
    const now = priceOf(t, f);
    if (now !== undefined && now !== mark.price && !isChartPrice(t, f)) continue;
    marks[f] = mark;
    record =
      f === 'entry'
        ? { ...record, entries: [{ ...record.entries[0], price: mark.price }] }
        : { ...record, exit: { ...record.exit, price: mark.price } };
  }
  return { ...t, record, chartPrices: marks };
}

/** withChartPrices で値の替わった下書きの欄 */
export function filledFields(before: StoredTrade, after: StoredTrade): readonly PriceDraftField[] {
  return FIELDS.filter((f) => priceOf(before, f) !== priceOf(after, f)).map((f) => DRAFT_FIELD[f]);
}
