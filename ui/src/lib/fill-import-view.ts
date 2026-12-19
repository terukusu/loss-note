// 約定の履歴から取り込む画面（/record/import。#364・設計書 7.5・9.2・C107）の文と形の純関数。DOM・通信なし。
// - 取り込まないものは理由ごとの件数（黙って捨てない）。行の単位: 取引に組んだもの = 件、組めなかった行 = 行
// - 読めなかった画像は理由ごとの枚数と、何枚目か
// - 取り込む取引の 1 行: 銘柄 · L / S（エントリーが 2 つ以上なら札「エントリー N」）・決済の時刻（日本時間）・イン → 決済 ·
//   数量・損益（口座の通貨）
import type { AccountRecord } from '../../../core/record';
import { LONG_NAME_WIDTH, nameWidth } from './accounts';
import type { CandidateView, ImportModel, SkipItem, SkipKind } from './fill-import';
import type { FillReadFailure } from './fill-read';
import { formatMoney, formatPrice, formatQuantity } from './format';
import type { DraftField } from './record-form';
import { jstText } from './statement-tz';

export const IMPORT_TITLE = '約定の履歴から取り込む';
/** 記録する画面の 1 段目の入口（#364） */
export const IMPORT_ENTRY = {
  lead: '溜めた取引は',
  button: '約定の履歴から',
  /** 読み上げの名前（見える文字で始める = WCAG 2.5.3） */
  label: '約定の履歴から取り込む',
} as const;

export const IMPORT_PICK = {
  title: '約定の履歴のスクショを選ぶ',
  hint: '新規と決済の約定が並ぶ画面。30 枚まで',
  button: 'スクショを選ぶ',
} as const;

/** 取り込まない理由の名前 */
export const SKIP_NAME: Readonly<Record<SkipKind, string>> = {
  held: '保有中（決済の約定が無い新規）',
  orphanClose: '新規の約定が見つからない決済',
  unreadableAction: '新規か決済か読めない行',
  unplaceable: '銘柄・向き・数量・時刻が読めない行',
  option: 'オプションの約定',
  roundTrip: '決済明細の形の行',
  unlisted: '銘柄が一覧に無い',
  recorded: '記録済み',
  invalid: '取引の欄の誤り',
};

/** 行で数える理由（ほかは件 = 取引・新規の約定） */
const ROW_KINDS: readonly SkipKind[] = ['unreadableAction', 'unplaceable', 'option', 'roundTrip'];

/** 取引の欄の誤りの欄の名前 */
export const INVALID_FIELD_NAME: Readonly<Partial<Record<DraftField, string>>> = {
  entryPrice: 'イン',
  exitPrice: '決済',
  pnlYen: '損益',
  feeYen: '手数料',
};

/** 取り込まない理由の 1 行の形（名前・添え・数） */
export function skipLine(item: SkipItem): {
  readonly name: string;
  readonly detail: string | null;
  readonly count: string;
} {
  const unit = ROW_KINDS.includes(item.kind) ? '行' : '件';
  const detail =
    item.kind === 'unlisted'
      ? (item.names ?? []).join('・')
      : item.kind === 'invalid'
        ? (item.fields ?? []).map((f) => INVALID_FIELD_NAME[f] ?? f).join('・')
        : null;
  return {
    name: SKIP_NAME[item.kind],
    detail: detail === '' ? null : detail,
    count: `${item.count} ${unit}`,
  };
}

/** 読み上げ・テストの 1 行（「銘柄が一覧に無い（先物Z）1 件」） */
export function skipText(item: SkipItem): string {
  const v = skipLine(item);
  return `${v.name}${v.detail === null ? '' : `（${v.detail}）`} ${v.count}`;
}

/** 読めなかった画像の理由の名前 */
export const UNREAD_NAME: Readonly<Record<FillReadFailure, string>> = {
  notFills: '約定の履歴として読めません',
  notImage: '画像を読み込めません',
  rejected: 'この画像は読み取れません',
  unavailable: '今は読み取りを使えません',
  limited: '1 日の上限',
  failed: '読み取れませんでした',
  skipped: '送っていません',
  overCap: '1 回に 30 枚まで',
};

export interface UnreadGroup {
  readonly reason: FillReadFailure;
  /** 何枚目か（1 から・選んだ順） */
  readonly images: readonly number[];
}

/** 読めなかった画像の 1 行（「1 日の上限 2 枚（4・5 枚目）」） */
export function unreadText(g: UnreadGroup): string {
  return `${UNREAD_NAME[g.reason]} ${g.images.length} 枚（${g.images.join('・')} 枚目）`;
}

/** 上から 30 行だけ読んだ画像の 1 行 */
export function truncatedText(images: readonly number[]): string {
  return `上から 30 行だけ読みました（${images.join('・')} 枚目）`;
}

/** 日本時間の「12/01 10:00」 */
export function shortJst(ms: number): string {
  const t = jstText(ms); // 「2026/12/01 10:00」
  return t.slice(5);
}

/** 損益が出せない行の読み上げ（見た目は「—」） */
export const PNL_UNKNOWN = '損益は出せません';

/** 取り込む取引の 1 行の文（数は MoneyNum が出す） */
export function candidateLines(v: CandidateView): {
  readonly head: string;
  readonly entries: string | null;
  readonly time: string;
  readonly prices: string;
  /** 読み上げの名前（「先物A L 12/01 11:00 決済を取り込む」）。価格・数量・損益は説明（aria-describedby の行）で読む */
  readonly label: string;
  /** 読み上げの説明（「エントリー 2 · 100 / 98 → 101 · 2 · 損益 +3円」） */
  readonly detail: string;
  /** 行の 2 行目（「12/01 11:00 · 100 → 99.5 · 100」。決済の時刻・価格・数量） */
  readonly sub: string;
} {
  const prices = `${v.entries.map((e) => formatPrice(e.price)).join(' / ')} → ${formatPrice(v.exit.price)} · ${formatQuantity(v.quantity)}`;
  const time = `決済 ${shortJst(v.exit.time)}`;
  const sub = `${shortJst(v.exit.time)} · ${prices}`;
  return {
    head: `${v.name} · ${v.side}`,
    entries: v.entryCount >= 2 ? `エントリー ${v.entryCount}` : null,
    time,
    prices,
    sub,
    label: `${v.name} ${v.side} ${shortJst(v.exit.time)} 決済を取り込む`,
    detail: [
      v.entryCount >= 2 ? `エントリー ${v.entryCount}` : null,
      prices,
      // 出せない損益を 0 と取り違えない文にする（#364 の Phase 4 の R2-1）
      v.pnl === null ? PNL_UNKNOWN : `損益 ${formatMoney(v.pnl, v.currency)}`,
    ]
      .filter((x) => x !== null)
      .join(' · '),
  };
}

/** 主のボタンの文と押せない理由 */
export function primaryOf(p: {
  readonly model: ImportModel | null;
  readonly selected: number;
  readonly checking: boolean;
}): { readonly label: string; readonly blocked: string | null } {
  const label = `取り込む（${p.selected} 件）`;
  if (p.checking) return { label, blocked: '記録済みの取引を確認しています' };
  if (p.model === null || p.model.candidates.length === 0)
    return { label, blocked: '取り込む取引がありません' };
  if (p.selected === 0) return { label, blocked: '取り込む取引を選んでください' };
  return { label, blocked: null };
}

/** 保存中の主のボタンの文 */
export function savingText(done: number, total: number): string {
  return `保存中… ${done} / ${total}`;
}

export function savedText(n: number): string {
  return `${n} 件を振り返り待ちで保存しました`;
}

export function failedText(n: number): string {
  return `${n} 件を保存できませんでした`;
}

/** 確認の後にほかの画面で保存されていて、送らなかった取引の 1 行 */
export function recordedText(n: number): string {
  return `${n} 件は記録済みのため保存しませんでした`;
}

/** 取り込まないものの数（取り込まない理由の件・行と、読めなかった画像・上から 30 行だけ読んだ画像の枚数の和） */
export function skipTotalOf(p: {
  readonly model: ImportModel | null;
  readonly unread: readonly UnreadGroup[];
  readonly truncated: readonly number[];
}): number {
  const skipped = (p.model?.skipped ?? []).reduce((n, s) => n + s.count, 0);
  const unread = p.unread.reduce((n, g) => n + g.images.length, 0);
  return skipped + unread + p.truncated.length;
}

/** 確認の画面の上の要約のカード（題 = 選んでいる件数・取り込まないものの行は数が 1 以上のときだけ） */
export function confirmSummary(
  selected: number,
  skipTotal: number,
): {
  readonly title: string;
  readonly skip: string | null;
} {
  return {
    title: `${selected} 件を取り込みます`,
    skip: skipTotal > 0 ? `取り込まない ${skipTotal} 件` : null,
  };
}

/** 取り込まないものの下のシートの題 */
export const SKIP_SHEET_TITLE = '取り込まないもの';

/** 一覧の見出しの右のボタン（すべて選んでいれば解除、ほかは選ぶ） */
export function toggleAllLabel(allOn: boolean): string {
  return allOn ? 'すべて解除' : 'すべて選択';
}

/** 取り込める取引が 0 件の確認の画面 */
export const IMPORT_EMPTY = {
  title: '取り込める取引はありません',
  /** 見出しを折る所（「取り込める取引は / ありません」。360 で語の途中で折らない） */
  titleHead: '取り込める取引は',
  titleTail: 'ありません',
  pickAgain: '別のスクショを選ぶ',
  close: '閉じる',
} as const;

/**
 * 取り込みの画面の口座の欄を select にするか（口座が 2〜3 つで、どれかの名前が Segment の項目に収まらない = 長い名前のとき。
 * 切れた名前のまま選ばせない。記録する画面・編集の規則 accounts.ts の accountChoiceKind は変えない。#364 のデザインレビュー 2 回目の 1）
 */
export function importAccountSelect(accounts: readonly Pick<AccountRecord, 'name'>[]): boolean {
  if (accounts.length < 2 || accounts.length > 3) return false;
  return accounts.some((a) => nameWidth(a.name) >= LONG_NAME_WIDTH);
}

/** 0 件の空の状態に「取り込まない M 件 ›」を出すか（理由が 2 種類以上のときだけ。1 種類なら説明の 1 行と同じことを言う） */
export function emptyShowsSkipRow(p: {
  readonly model: ImportModel | null;
  readonly unread: readonly UnreadGroup[];
  readonly truncated: readonly number[];
}): boolean {
  const kinds = (p.model?.skipped.length ?? 0) + p.unread.length + (p.truncated.length > 0 ? 1 : 0);
  return kinds >= 2;
}

/** 0 件の空の状態の説明（理由が 1 種類なら「〈理由〉が N 件ありました」、2 種類以上なら多い 2 つと「ほか N」。無ければ null） */
export function emptyReasonText(p: {
  readonly model: ImportModel | null;
  readonly unread: readonly UnreadGroup[];
}): string | null {
  const parts: { name: string; count: string; n: number }[] = [
    ...(p.model?.skipped ?? []).map((s) => {
      const v = skipLine(s);
      return { name: v.name, count: v.count, n: s.count };
    }),
    ...p.unread.map((g) => ({
      name: UNREAD_NAME[g.reason],
      count: `${g.images.length} 枚`,
      n: g.images.length,
    })),
  ].sort((a, b) => b.n - a.n);
  const one = parts[0];
  if (one === undefined) return null;
  if (parts.length === 1) return `${one.name}が ${one.count}ありました`;
  const head = parts
    .slice(0, 2)
    .map((x) => `${x.name} ${x.count}`)
    .join('・');
  return parts.length > 2 ? `${head} ほか ${parts.length - 2}` : head;
}

/** 保存の後の説明（次にすること） */
export const SAVED_DESC = 'ホームの「振り返り待ち」から 1 件ずつ答えを入れられます。';

/** 保存の後の操作 */
export const SAVED_ACTIONS = {
  answer: '答えを入れる',
  retry: 'もう一度',
  close: '閉じる',
} as const;

/** 書きかけの知らせの頭（drafts.ts） */
export const IMPORT_DRAFT_NOTE = (images: number) => `スクショ ${images} 枚`;
