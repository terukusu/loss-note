// 約定の履歴から取り込む画面（/record/import。#364・設計書 7.5・9.2・C107）の文と形の純関数。DOM・通信なし。
// - 取り込まないものは理由ごとの件数（黙って捨てない）。行の単位: 取引に組んだもの = 件、組めなかった行 = 行
// - 読めなかった画像は理由ごとの枚数と、何枚目か
// - 取り込む取引の 1 行: 銘柄 · L / S（エントリーが 2 つ以上なら札「エントリー N」）・決済の時刻（日本時間）・イン → 決済 ·
//   数量・損益（口座の通貨）
// - オプションのポジションの 1 行（#377 の R7）: 銘柄（1 行で省略）・エントリーの時刻 → 決済の時点（満期は日付だけ）· 足 N 本 ›・
//   損益。向きと原資産の価格は出さない。足の一覧は下のシート（題の下にどのポジションか・足ごとに建てた / 決済した時刻と価格・
//   2 本目からの ［分ける］（その足だけを別のポジションにする）と、同じ銘柄の次のポジションを ［このポジションに入れる］。
//   分けた・入れた後は知らせの 1 行と ［元に戻す］）
import type { AccountRecord } from '../../../core/record';
import { LONG_NAME_WIDTH, nameWidth } from './accounts';
import type { CandidateView, ImportModel, SkipItem, SkipKind } from './fill-import';
import type { PositionLegView, PositionView } from './fill-import-option';
import type { FillReadFailure } from './fill-read';
import { formatMoney, formatPlain, formatPrice, formatQuantity } from './format';
import { LEG_SIDE_LABEL } from './legs-form';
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
  optionUnreadable: 'オプションの限月・P / C・行使価格が読めない行',
  roundTrip: '決済明細の形の行',
  optionHeld: '保有中のポジション',
  optionGap: '足が欠けているかもしれないポジション',
  optionTooMany: '足が 11 本以上のポジション',
  unlisted: '銘柄が一覧に無い',
  recorded: '記録済み',
  invalid: '取引の欄の誤り',
};

/** 行で数える理由（ほかは件 = 取引・新規の約定） */
const ROW_KINDS: readonly SkipKind[] = [
  'unreadableAction',
  'unplaceable',
  'optionUnreadable',
  'roundTrip',
];

/** 取引の欄の誤りの欄の名前 */
export const INVALID_FIELD_NAME: Readonly<Partial<Record<DraftField, string>>> = {
  legs: '足',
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

/** 日本時間の「12/01」（満期の決済の時点は SQ の日の終わり = 保存の都合の時刻なので日付だけ出す） */
export function shortJstDate(ms: number): string {
  return shortJst(ms).slice(0, 5);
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

/** オプションのポジションの 1 行の文（#377 の R7。数は MoneyNum が出す） */
export function positionLines(v: PositionView): {
  /** 題（銘柄の名前だけ。足の本数はメタの行の末尾のボタン） */
  readonly head: string;
  /** 行の 2 行目（エントリー → 決済。「12/01 10:00 → 12/10 14:00」。満期なら「→ 満期 01/08」） */
  readonly sub: string;
  /** 読み上げの名前（「XYZオプション 足 2 12/10 14:00 決済を取り込む」） */
  readonly label: string;
  /** 読み上げの説明（「エントリー 12/01 10:00 → 決済 12/10 14:00 · 損益 +58,000円」） */
  readonly detail: string;
  /** 足の一覧を開くボタンの文（「足 2 本」）と読み上げ */
  readonly legsButton: string;
  readonly legsLabel: string;
  /** 足のシートの題の下の 1 行（どのポジションか: 「XYZオプション · 12/01 10:00 → 12/10 14:00」） */
  readonly sheetSub: string;
} {
  const n = v.legs.length;
  const exit = v.expiry ? `満期 ${shortJstDate(v.exit)}` : shortJst(v.exit);
  const sub = `${shortJst(v.start)} → ${exit}`;
  return {
    head: v.name,
    sub,
    sheetSub: `${v.name} · ${sub}`,
    label: `${v.name} 足 ${n} ${exit} 決済を取り込む`,
    detail: [
      `エントリー ${shortJst(v.start)} → 決済 ${exit}`,
      v.pnl === null ? PNL_UNKNOWN : `損益 ${formatMoney(v.pnl, v.currency)}`,
    ].join(' · '),
    legsButton: `足 ${n} 本`,
    legsLabel: `${v.name} の足 ${n} 本を見る`,
  };
}

/** 足の一覧のシートの題 */
export function legsSheetTitle(n: number): string {
  return `足（${n} 本）`;
}

/**
 * 足の 1 行（1 行目は記録する画面の足のカードと同じ形「売り 2 · P 36,000 · 2027-01」。2 行目は建てた → 決済した時刻と価格
 * 「12/01 10:00 → 12/04 10:00 · 120 → 50」。満期で消えた足は「12/20 10:00 → 01/08 · 50 → 0 満期で消滅（決済値 0）」=
 * SQ で価値の残っていた足は答えの画面で決済値を直す。分ける足を時期で選べるよう時刻を先に置く）
 */
export function positionLegLine(l: PositionLegView): {
  readonly head: string;
  /** 2 行目の時刻の段（「12/01 10:00 → 12/04 10:00」） */
  readonly times: string;
  /** 2 行目の価格の段（「120 → 50」/「50 → 0 満期で消滅（決済値 0）」） */
  readonly prices: string;
  /** 2 行目の全体 */
  readonly sub: string;
} {
  const times = `${shortJst(l.entryTime)} → ${l.expired ? shortJstDate(l.exitTime) : shortJst(l.exitTime)}`;
  const prices = `${formatPrice(l.entry)} → ${formatPrice(l.exit)}${l.expired ? ' 満期で消滅（決済値 0）' : ''}`;
  return {
    head: `${LEG_SIDE_LABEL[l.side]} ${formatPlain(l.quantity)} · ${l.optionType} ${formatPrice(l.strike)} · ${l.contractMonth}`,
    times,
    prices,
    sub: `${times} · ${prices}`,
  };
}

/**
 * 足のシートの操作（入れる操作の見える文字は記録する画面の足の一覧の ［このポジションに入れる］ と同じ）。
 * ［分ける］ は押した足だけを新しいポジションにする（後ろの足は元のポジションに残る）
 */
export const POSITION_ACTIONS = {
  split: '分ける',
  merge: 'このポジションに入れる',
  /** 入れられない理由（合わせて 11 本以上） */
  mergeTooMany: '合わせると足が 11 本以上になります',
  undo: '元に戻す',
} as const;

/**
 * ［分ける］ を出すか（足が 2 本以上で、先頭の足でない。先頭はポジションの始まりで、2 本なら 2 本目を分けるのと同じ区切り。
 * 3 本以上で先頭だけを外したいときは、後ろの足を分けてから ［このポジションに入れる］ でまとめ直す）
 */
export function showSplit(canSplit: boolean, index: number): boolean {
  return canSplit && index > 0;
}

/** ［分ける］ の読み上げ（どの足か。同じ限月・P / C・行使価格・売買・枚数の足を価格で見分ける。見える文字「分ける」を含む） */
export function splitLabel(l: PositionLegView): string {
  const v = positionLegLine(l);
  return `${v.head} · ${v.prices} の足を別のポジションに${POSITION_ACTIONS.split}`;
}

/** 分けた・入れた後の知らせ（足のシートの一覧の下。［元に戻す］ と並べる） */
export function positionEditText(e: {
  readonly kind: 'split' | 'merge';
  readonly legs: number;
}): string {
  return e.kind === 'split'
    ? `足 ${e.legs} 本を別のポジションにしました`
    : `次のポジションの足 ${e.legs} 本を入れました`;
}

/** 帯の見出しの 1 行（入れる先の次のポジション: 「次のポジション 12/05 11:00 · 足 1」） */
export function nextPositionLine(next: { readonly start: number; readonly legs: number }): string {
  return `次のポジション ${shortJst(next.start)} · 足 ${next.legs}`;
}

/** ［このポジションに入れる］ の読み上げ（次のポジションのエントリーの時刻つき） */
export function mergeLabel(nextStart: number): string {
  return `${shortJst(nextStart)} にエントリーした次のポジションを${POSITION_ACTIONS.merge}`;
}

/** 取り込む候補の数（取引 + ポジション） */
export function candidateCount(model: ImportModel | null): number {
  return model === null ? 0 : model.candidates.length + model.positions.length;
}

/** 主のボタンの文と押せない理由 */
export function primaryOf(p: {
  readonly model: ImportModel | null;
  readonly selected: number;
  readonly checking: boolean;
}): { readonly label: string; readonly blocked: string | null } {
  const label = `取り込む（${p.selected} 件）`;
  if (p.checking) return { label, blocked: '記録済みの取引を確認しています' };
  if (p.model === null || candidateCount(p.model) === 0)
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

/** 保存できなかった件があるときの主のボタン（「もう一度（1 件）」） */
export function retryText(n: number): string {
  return `${SAVED_ACTIONS.retry}（${n} 件）`;
}

/** 書きかけの知らせの頭（drafts.ts） */
export const IMPORT_DRAFT_NOTE = (images: number) => `スクショ ${images} 枚`;
