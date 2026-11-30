// 設定の銘柄の画面の「同じ銘柄として数える」（#140・設計書 C89。規則は core/instrument-group.ts）の表示の形。
// 一覧の行の 1 行 `groupRowLine`・編集の原資産の欄の候補 `underlyingCandidates`・保存したらどの銘柄と一緒に数えるかの 1 行
// `groupPreview`。DOM・通信に触れない純関数
import {
  type GroupedInstrument,
  instrumentGroupKey,
  instrumentGroups,
  underlyingTextOf,
} from '../../../core/instrument-group';
import { compareInstruments, nameKey } from '../../../core/instrument-name';
import type { InstrumentRecord } from '../../../core/record';
import { type InstrumentDraft, readCurrency } from './settings-form';

/** 画面の言葉（ui-guidelines 8.3。内部の呼び名は「銘柄のまとまり」） */
export const INSTRUMENT_GROUP_TERM = '同じ銘柄として数える';

/** 価格の通貨が未設定で、同じ原資産の銘柄があるときの 1 行（AC-7） */
export const GROUP_NEEDS_CURRENCY = '価格の通貨を選ぶと、同じ原資産の銘柄とまとめて数えます';

/** 今は一緒に数えている銘柄があり、直すとどれともまとめなくなるときの 1 行 */
export const GROUP_LEAVES = 'ほかの銘柄とはまとめずに数えます';

/** 名前を並べる数の上限（越えた分は「ほか N 銘柄」） */
const NAMES_MAX = 3;

function namesText(names: readonly string[]): string {
  if (names.length <= NAMES_MAX) return names.join('、');
  return `${names.slice(0, NAMES_MAX).join('、')} ほか ${names.length - NAMES_MAX} 銘柄`;
}

/**
 * 一覧の行の 1 行（AC-5）: 2 銘柄以上のまとまりに入る銘柄だけ「同じ銘柄として数える: 〈まとまりの名前〉（ほかに 〈名前〉）」。
 * 1 銘柄だけのまとまり・通貨が未設定の銘柄は null
 */
export function groupRowLine(id: string, list: readonly InstrumentRecord[]): string | null {
  return groupRowLines(list).get(id) ?? null;
}

/** 一覧のすべての行の 1 行（銘柄の ID → 文。出す行だけ）。一覧の描画で 1 回だけ作る */
export function groupRowLines(list: readonly InstrumentRecord[]): Map<string, string> {
  const byId = new Map(list.map((i) => [i.id, i]));
  const out = new Map<string, string>();
  for (const g of instrumentGroups(list)) {
    if (g.instrumentIds.length < 2) continue;
    for (const id of g.instrumentIds) {
      const others = g.instrumentIds.filter((x) => x !== id).map((x) => byId.get(x)?.name ?? '');
      out.set(id, `${INSTRUMENT_GROUP_TERM}: ${g.label}（ほかに ${namesText(others)}）`);
    }
  }
  return out;
}

/**
 * 原資産の欄の候補（AC-6）: ほかの銘柄の原資産（空なら名前）を一覧の並びで、同一視で重ねずに。
 * 編集中の銘柄自身の名前・原資産と同じものは出さない
 */
export function underlyingCandidates(selfId: string, list: readonly InstrumentRecord[]): string[] {
  const self = list.find((i) => i.id === selfId);
  const skip = new Set<string>();
  if (self) {
    skip.add(nameKey(self.name));
    skip.add(nameKey(underlyingTextOf(self)));
  }
  const out: string[] = [];
  for (const i of [...list].sort(compareInstruments)) {
    if (i.id === selfId) continue;
    const text = underlyingTextOf(i);
    const key = nameKey(text);
    if (key === '' || skip.has(key)) continue;
    skip.add(key);
    out.push(text);
  }
  return out;
}

/**
 * 保存したらどの銘柄と一緒に数えるか（AC-7）。編集中の下書きを、ほかの銘柄の今の値と比べる。
 * - 一緒に数える銘柄がある → 「〈名前〉 と同じ銘柄として数えます」
 * - 価格の通貨が未設定で、通貨をそろえれば一緒に数える銘柄がある → GROUP_NEEDS_CURRENCY
 * - 今（保存済み）は一緒に数えている銘柄があるのに、下書きではどれともまとめない → GROUP_LEAVES
 * - まとまりが保存済みの値と同じ間・通貨の形が誤り・それ以外 → null（出さない。通貨が未設定の案内は保存済みと同じでも出す）
 */
export function groupPreview(
  selfId: string,
  draft: Pick<InstrumentDraft, 'name' | 'underlying' | 'productForm' | 'priceCurrency'>,
  list: readonly InstrumentRecord[],
): string | null {
  // 通貨の形が誤りの間は出さない（欄の誤りの文が言う）
  const read = readCurrency(draft.priceCurrency);
  if (!read.ok) return null;
  const currency = read.value;
  const saved = list.find((i) => i.id === selfId);
  const others = [...list].filter((i) => i.id !== selfId).sort(compareInstruments);
  const name = draft.name.trim() !== '' ? draft.name : (saved?.name ?? '');
  const mine: GroupedInstrument = {
    id: selfId,
    name,
    underlying: draft.underlying,
    productForm: draft.productForm,
    priceCurrency: currency,
  };
  if (currency === null) {
    // 通貨を除いて同じ原資産・同じ形の銘柄があるか（通貨をそろえればまとまる見込みがあるときだけ案内する）
    const withAny = (c: string | null) =>
      instrumentGroupKey({ ...mine, priceCurrency: c ?? 'XXX' });
    const near = others.some(
      (o) => o.priceCurrency !== null && withAny(o.priceCurrency) === instrumentGroupKey(o),
    );
    return near ? GROUP_NEEDS_CURRENCY : null;
  }
  const key = instrumentGroupKey(mine);
  // まとまりが保存済みの値と同じ間は出さない（一覧の行に同じことが出ている。P1）
  if (saved && key === instrumentGroupKey(saved)) return null;
  const mates = others.filter((o) => instrumentGroupKey(o) === key);
  if (mates.length > 0) return `${namesText(mates.map((o) => o.name))} と同じ銘柄として数えます`;
  const savedMates = saved ? groupRowLine(saved.id, list) : null;
  return savedMates ? GROUP_LEAVES : null;
}
