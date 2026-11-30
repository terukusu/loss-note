// 銘柄のまとまり（Issue #140・設計書 C89・K19）: 口座ごとに名前が違っても、同じ原資産・同じ価格の通貨の銘柄を「同じ銘柄として
// 数える」。保存しない・数え方だけ（銘柄を合体しない・取引の snapshot・判定・R は変えない）。
// - R1: 鍵 = 原資産（空なら名前）の同一視（nameKey）+ 価格の通貨
// - R2: 価格の通貨が未設定の銘柄はどれともまとめない（未設定どうしも）
// - R3: 現物・CFD と先物は区別しない。オプションはオプションどうしだけ。乗数・刻み・口座は見ない
// - R4: 原資産はたどらない
// - R5: まとまりは銘柄の今の値で決める（取引の snapshot ではなく、一覧の銘柄の値）
// - R6: 名前 = 原資産（空なら名前）の書き方 + 「 · 」+ 通貨。書き方は一覧の並びで先の銘柄のもの。オプションは「 オプション」を足す
// - R7: 一覧に無い銘柄の取引は「銘柄が見つかりません」（取引の一覧・詳細と同じ言葉。#141 で「銘柄不明」から寄せた）
// - R8: 通貨が未設定の銘柄は 1 つだけのまとまりで、名前はその銘柄の名前
import { compareInstruments, nameKey } from './instrument-name';
import type { InstrumentRecord } from './record';

/** まとまりを決めるのに使う銘柄の値（乗数・刻み・口座は見ない） */
export type GroupedInstrument = Pick<
  InstrumentRecord,
  'id' | 'name' | 'underlying' | 'productForm' | 'priceCurrency'
>;

export interface InstrumentGroup {
  /** まとまりの鍵（画面に出さない） */
  readonly key: string;
  /** まとまりの名前（R6・R8） */
  readonly label: string;
  /** まとまりに入る銘柄の ID（一覧の並び） */
  readonly instrumentIds: readonly string[];
}

/** 一覧に無い銘柄の取引のまとまり（R7） */
export const UNKNOWN_GROUP_KEY = 'unknown';
export const UNKNOWN_GROUP_LABEL = '銘柄が見つかりません';

const OPTION_WORD = 'オプション';

/** 原資産の書き方（前後の空白を除く。空なら名前） */
export function underlyingTextOf(i: Pick<GroupedInstrument, 'name' | 'underlying'>): string {
  const u = (i.underlying ?? '').trim();
  return u !== '' ? u : i.name.trim();
}

/** 通貨を大文字にそろえる（空 = 未設定 = null） */
function currencyOf(i: Pick<GroupedInstrument, 'priceCurrency'>): string | null {
  const c = (i.priceCurrency ?? '').trim().toUpperCase();
  return c === '' ? null : c;
}

/** まとまりの鍵（R1〜R3）。価格の通貨が未設定なら null（どれともまとめない） */
export function instrumentGroupKey(i: GroupedInstrument): string | null {
  const currency = currencyOf(i);
  if (currency === null) return null;
  const form = i.productForm === 'option' ? 'option' : 'linear';
  return JSON.stringify([form, nameKey(underlyingTextOf(i)), currency]);
}

/** まとまりの名前（R6）。鍵のある銘柄だけ */
function labelOf(i: GroupedInstrument, currency: string): string {
  const text = underlyingTextOf(i);
  const shown =
    i.productForm === 'option' && !nameKey(text).endsWith(nameKey(OPTION_WORD))
      ? `${text} ${OPTION_WORD}`
      : text;
  return `${shown} · ${currency}`;
}

/** 通貨が未設定の銘柄の鍵（R8。ID ごとに別） */
const soloKey = (id: string) => JSON.stringify(['instrument', id]);

/** 銘柄の一覧をまとまりに分ける。どの銘柄もちょうど 1 つのまとまりに入る。並びは各まとまりの先頭の銘柄の一覧の順 */
export function instrumentGroups(list: readonly GroupedInstrument[]): InstrumentGroup[] {
  const sorted = [...list].sort(compareInstruments);
  const byKey = new Map<string, { label: string; ids: string[] }>();
  for (const i of sorted) {
    const key = instrumentGroupKey(i);
    if (key === null) {
      byKey.set(soloKey(i.id), { label: i.name.trim(), ids: [i.id] });
      continue;
    }
    const g = byKey.get(key);
    if (g) g.ids.push(i.id);
    else byKey.set(key, { label: labelOf(i, currencyOf(i) as string), ids: [i.id] });
  }
  return [...byKey].map(([key, g]) => ({ key, label: g.label, instrumentIds: g.ids }));
}

/** 銘柄の ID → まとまり */
export function instrumentGroupIndexOf(
  groups: readonly InstrumentGroup[],
): Map<string, InstrumentGroup> {
  const m = new Map<string, InstrumentGroup>();
  for (const g of groups) for (const id of g.instrumentIds) m.set(id, g);
  return m;
}

export interface GroupedItems<T> {
  readonly key: string;
  readonly label: string;
  readonly items: readonly T[];
}

/**
 * 取引をまとまりに分ける（R5・R7）。並びはまとまりの並び（instrumentGroups）で、取引の無いまとまりは出さない。
 * 一覧に無い銘柄の取引は最後の「銘柄が見つかりません」。各まとまりの中の取引は渡した順のまま。件数の合計は渡した取引の数と等しい
 */
export function groupByInstrument<T>(
  items: readonly T[],
  instrumentIdOf: (item: T) => string,
  list: readonly GroupedInstrument[],
): GroupedItems<T>[] {
  const groups = instrumentGroups(list);
  const index = instrumentGroupIndexOf(groups);
  const buckets = new Map<string, T[]>();
  const unknown: T[] = [];
  for (const item of items) {
    const g = index.get(instrumentIdOf(item));
    if (!g) {
      unknown.push(item);
      continue;
    }
    const b = buckets.get(g.key);
    if (b) b.push(item);
    else buckets.set(g.key, [item]);
  }
  const out: GroupedItems<T>[] = [];
  for (const g of groups) {
    const b = buckets.get(g.key);
    if (b) out.push({ key: g.key, label: g.label, items: b });
  }
  if (unknown.length > 0)
    out.push({ key: UNKNOWN_GROUP_KEY, label: UNKNOWN_GROUP_LABEL, items: unknown });
  return out;
}
