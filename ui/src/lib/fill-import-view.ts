// 約定の履歴から取り込む画面（/record/import。#364・設計書 7.5・9.2・C107）の文と形の純関数。DOM・通信なし。
// - 取り込まないものは理由ごとの件数（黙って捨てない）。行の単位: 取引に組んだもの = 件、組めなかった行 = 行
// - 読めなかったファイル（#392 から入力は約定の履歴の CSV、#391 から決済済み取引の PDF も）は理由ごとの件数と、何番目か
// - 取り込む取引の 1 行: 銘柄 · L / S（エントリーが 2 つ以上なら札「エントリー N」）・決済の時刻（日本時間）・イン → 決済 ·
//   数量・損益（口座の通貨）。日付だけの取引（株の約定履歴。#393・C115）は時・分を出さず日付「11/02 → 11/05」・「決済 11/05」
// - オプションのポジションの 1 行（#377 の R7）: 銘柄（1 行で省略）・エントリーの時刻 → 決済の時点（満期は日付だけ）· 足 N 本 ›・
//   損益。向きと原資産の価格は出さない。足の一覧は下のシート（題の下にどのポジションか・足ごとに建てた / 決済した時刻と価格・
//   2 本目からの ［分ける］（その足だけを別のポジションにする）と、同じ銘柄の次のポジションを ［次のポジションをここに入れる］。
//   分けた・入れた後は知らせの 1 行と ［元に戻す］）
// - 追加する銘柄（#390・C111）: 設定のカードの行「追加する銘柄 N ›」（乗数待ち・誤りの札）と下のシート（1 銘柄 1 塊 = 名前・
//   当てた値・乗数 | 価格の通貨の欄）。乗数待ちのオプションのポジションの行は押せず「乗数を入力すると取り込めます」
import { jstDayOf } from '../../../core/date-only';
import type { AccountRecord } from '../../../core/record';
import { LONG_NAME_WIDTH, nameWidth } from './accounts';
import { padDay, shortDay } from './date-only-view';
import type { FileReadFailure } from './fill-csv';
import type { AnyCandidate, CandidateView, ImportModel, SkipItem, SkipKind } from './fill-import';
import { importList, isAwaiting } from './fill-import';
import {
  ADDITION_MSG,
  type AdditionReading,
  type AdditionText,
  type InstrumentAddition,
  inferredMultiplier,
  readAddition,
  textOf,
} from './fill-import-additions';
import type { PositionLegView, PositionView } from './fill-import-option';
import { formatMoney, formatPlain, formatPrice, formatQuantity } from './format';
import { PRODUCT_FORM_LABEL, UNDERLYING_KIND_LABEL } from './instrument-labels';
import { LEG_SIDE_LABEL } from './legs-form';
import type { DraftField } from './record-form';
import type { SheetDismiss } from './sheet';
import { jstText } from './statement-tz';
import { monthTitle } from './trade-list';

export const IMPORT_TITLE = '約定の履歴から取り込む';
/** 記録する画面の 1 段目の入口（#364） */
export const IMPORT_ENTRY = {
  lead: '溜めた取引は',
  button: '約定の履歴から',
  /** 読み上げの名前（見える文字で始める = WCAG 2.5.3） */
  label: '約定の履歴から取り込む',
} as const;

export const IMPORT_PICK = {
  title: '約定の履歴を選ぶ',
  /** 見出しを折る所（「約定の履歴を / 選ぶ」。360 で語の途中で割らない。#392 のデザインレビュー 1） */
  titleHead: '約定の履歴を',
  titleTail: '選ぶ',
  hint: '約定の履歴の CSV か、決済済み取引の PDF',
  button: 'ファイルを選ぶ',
  /** 読み込み中の 1 行（role=status） */
  reading: 'ファイルを読んでいます…',
  /** パスワードを聞いている間の 1 行（#391） */
  password: 'パスワードを待っています',
} as const;

/** 選ぶ画面の「i」の中身（CSV と PDF の扱いと組み方。#392・#391） */
export const IMPORT_PICK_INFO =
  'ファイルはこの端末の中で読み、送りません。1 回に 30 ファイルまで選べ、CSV と PDF を混ぜても選べます。約定の履歴の CSV は、決済の行に書かれた建玉（新規建日・新規建単価）の新規の約定に当てて取引に組み、1 つの決済の約定が建玉ごとに分かれた行は 1 件にまとめます。決済済み取引の PDF は 1 行を 1 件の取引にし、GMT の日時を日本時間に直します。パスワード付きの PDF はパスワードを聞き、その回の読みにだけ使います（保存・送信しません）。株の約定履歴の CSV は時刻が無いので日付だけで取り込み、時刻は答えの画面で後から入れられます。投資信託の行は読みません。取り込んだ取引は振り返り待ちで保存し、LC・一言・2 つのタップは後から 1 件ずつ入れます。';

/** パスワード付きの PDF を読む前に聞くシート（#391 の R2） */
export const IMPORT_PASSWORD = {
  title: 'PDF のパスワード',
  label: 'パスワード',
  /** 頭の 1 文（どの PDF か。1 件ならファイルの名前、2 件以上は先頭の名前と「ほか N 件」。#391 のデザインレビュー 3） */
  lead: (names: readonly string[]) => {
    const first = names[0] ?? '';
    const which = names.length <= 1 ? `「${first}」` : `「${first}」ほか ${names.length - 1} 件`;
    return `${which}にパスワードがかかっています。この回の読みにだけ使い、保存・送信しません。`;
  },
  wrong: 'パスワードが違います',
  submit: '読む',
  /** 開き直している間の ［読む］ の文字（遅い端末でも押したことが分かる） */
  busy: '読んでいます…',
  skip: '読まない',
  /** 欄の右の表示の切り替え（読み上げの名前。押した状態は aria-pressed。#391 のデザインレビュー 4） */
  show: 'パスワードを表示',
  /** 確認の段・0 件の空の状態から聞き直す（#391 のデザインレビュー 1） */
  again: 'パスワードを入れる',
} as const;

/**
 * パスワードのシートの閉じたい（Sheet の onDismiss の理由）→ ［読まない］ と同じにするか。後ろの暗い面を押しても閉じない
 * （誤って触ってパスワード付きの PDF を読まないにしない。✕・Esc・戻る・close watcher は ［読まない］。レビュー N2）
 */
export function passwordDismiss(reason: SheetDismiss): 'skip' | 'stay' {
  return reason === 'backdrop' ? 'stay' : 'skip';
}

/** 確認の段・0 件の空の状態でパスワードを聞き直せる理由（パスワードを入れていない・開かなかった PDF） */
export const PASSWORD_REASONS: readonly FileReadFailure[] = ['pdfNoPassword', 'pdfWrongPassword'];

/**
 * 0 件の空の状態の主のボタンを ［パスワードを入れる］ にするか（聞き直せて、取り込めない理由がパスワードの PDF だけ
 * のとき。#391 のデザインレビュー 1）
 */
export function emptyAsksPassword(p: {
  readonly askAgain?: number;
  readonly model: ImportModel | null;
  readonly unread: readonly UnreadGroup[];
}): boolean {
  if ((p.askAgain ?? 0) === 0) return false;
  if ((p.model?.skipped.length ?? 0) > 0) return false;
  return p.unread.length > 0 && p.unread.every((g) => PASSWORD_REASONS.includes(g.reason));
}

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
  exitTime: '決済の時刻',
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

/** 読めなかったファイルの理由の名前 */
export const UNREAD_NAME: Readonly<Record<FileReadFailure, string>> = {
  notCsv: '対応していない形式のファイル',
  tooLarge: '大きすぎて読めません',
  notFillCsv: '約定の履歴の CSV として読めません',
  notClosedDealsPdf: '決済済み取引の PDF として読めません',
  pdfWrongPassword: 'パスワードが違います',
  pdfNoPassword: 'パスワードを入れていない PDF',
  unreadable: 'ファイルを読み込めません',
  overCap: '1 回に 30 ファイルまで',
};

export interface UnreadGroup {
  readonly reason: FileReadFailure;
  /** 何番目か（1 から・選んだ順） */
  readonly files: readonly number[];
  /** ファイルの名前（files と同じ順。#392 のデザインレビュー 6） */
  readonly names: readonly string[];
}

/** 括弧に出すファイルの名前の長さ（超えたら中央を「…」で省く = 拡張子と頭が残る） */
const FILE_NAME_MAX = 24;
/** 括弧に並べるファイルの数（超えたら「ほか N」） */
const FILE_NAMES_SHOWN = 3;

/** 長い名前の中央を省く（「fills-2026-12-…-part2.csv」。前と後ろを残す） */
export function middleEllipsis(name: string, max = FILE_NAME_MAX): string {
  const chars = Array.from(name);
  if (chars.length <= max) return name;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return `${chars.slice(0, head).join('')}…${chars.slice(chars.length - (keep - head)).join('')}`;
}

/**
 * 読めなかったファイルの理由の行（取り込まない理由の行と同じ形: 名前・括弧の中 = ファイルの名前（3 つまで・ほか N）・右の数
 * 「N 件」。#392 のデザインレビュー 6）
 */
export function unreadLine(g: UnreadGroup): {
  readonly name: string;
  readonly detail: string | null;
  readonly count: string;
} {
  const shown = g.names.slice(0, FILE_NAMES_SHOWN).map((n) => middleEllipsis(n));
  const rest = g.names.length - shown.length;
  const detail =
    shown.length === 0 ? null : `${shown.join('・')}${rest > 0 ? ` ほか ${rest}` : ''}`;
  return { name: UNREAD_NAME[g.reason], detail, count: `${g.files.length} 件` };
}

/** 読めなかったファイルの 1 行の文（読み上げ・テスト。「対応していない形式のファイル（chart.png）1 件」） */
export function unreadText(g: UnreadGroup): string {
  const v = unreadLine(g);
  return `${v.name}${v.detail === null ? '' : `（${v.detail}）`} ${v.count}`;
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

/** 日本時間の「10:00」 */
function clockJst(ms: number): string {
  return shortJst(ms).slice(6);
}

/**
 * 行の頭の時刻（「10:00 → 11:00」。日の束の中なので日付を省く。エントリーが決済と違う日なら「11/30 23:00 → 01:00」。エントリーが
 * 2 つ以上なら最初のエントリー。#392 のデザインレビュー 2）
 */
export function clockSpan(entry: number, exit: number): string {
  const sameDay = shortJstDate(entry) === shortJstDate(exit);
  return `${sameDay ? clockJst(entry) : shortJst(entry)} → ${clockJst(exit)}`;
}

/** 取り込む取引の 1 行の文（数は MoneyNum が出す） */
export function candidateLines(v: CandidateView): {
  /** 行の頭の時刻（日の束の中。「10:00 → 11:00」） */
  readonly clock: string;
  readonly head: string;
  readonly entries: string | null;
  readonly time: string;
  readonly prices: string;
  /** 読み上げの名前（「先物A L 12/01 11:00 決済を取り込む」）。価格・数量・損益は説明（aria-describedby の行）で読む */
  readonly label: string;
  /** 読み上げの説明（「エントリー 2 · 100 / 98 → 101 · 2 · 損益 +3円」） */
  readonly detail: string;
  /** 行の 2 行目（日の束の中。「100 → 99.5 · 数量 100」。価格・数量） */
  readonly sub: string;
  /** 日の束の外の 2 行目（保存できなかった行。「12/01 11:00 · 100 → 99.5 · 数量 100」） */
  readonly dated: string;
} {
  const prices = `${v.entries.map((e) => formatPrice(e.price)).join(' / ')} → ${formatPrice(v.exit.price)} · 数量 ${formatQuantity(v.quantity)}`;
  const e0 = v.entries[0];
  // 日付だけの取引（#393）: 時・分を出さず、保存した日本時間の日付を出す。行の頭は月の束の中なので短い「11/5」で、
  // エントリーと決済が同じ日なら日付 1 つ（「11/10」。#393 の PR-B のデザインレビュー 2・3）。束の外の文は「11/05」
  const dated = v.exit.dateOnly === true || v.entries.some((e) => e.day !== undefined);
  const exitText = v.exit.dateOnly === true ? padDay(jstDayOf(v.exit.time)) : shortJst(v.exit.time);
  const headOf = (day: string | undefined, time: number) =>
    day !== undefined ? shortDay(day) : shortJst(time);
  const exitHead = headOf(
    v.exit.dateOnly === true ? jstDayOf(v.exit.time) : undefined,
    v.exit.time,
  );
  const entryHead = e0 === undefined ? exitHead : headOf(e0.day, e0.time as number);
  const clock = dated
    ? entryHead === exitHead
      ? exitHead
      : `${entryHead} → ${exitHead}`
    : clockSpan(e0?.time ?? v.exit.time, v.exit.time);
  const time = `決済 ${exitText}`;
  return {
    clock,
    head: `${v.name} · ${v.side}`,
    entries: v.entryCount >= 2 ? `エントリー ${v.entryCount}` : null,
    time,
    prices,
    sub: prices,
    dated: `${exitText} · ${prices}`,
    label: `${v.name} ${v.side} ${exitText} 決済を取り込む`,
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

/**
 * オプションのポジションの 1 行の文（#377 の R7。数は MoneyNum が出す）。取引の行と同じ骨（1 行目 = 時刻 + 名前・右に損益 /
 * 2 行目 = 細目 = ［足 N 本 ›］）。#392 の PR-2 のデザインレビュー 1
 */
export function positionLines(v: PositionView): {
  /** 行の頭の時刻（取引の行と同じ clockSpan。満期は「12/20 10:00 → 満期」） */
  readonly clock: string;
  /** 題（銘柄の名前だけ。足の本数は 2 行目のボタン） */
  readonly head: string;
  /** エントリー → 決済（日付つき。「12/01 10:00 → 12/10 14:00」。満期なら「→ 満期 01/08」）。日の束の外の行と足のシートの題の下 */
  readonly sub: string;
  /** 読み上げの名前（「XYZオプション 足 2 12/10 14:00 決済を取り込む」） */
  readonly label: string;
  /** 読み上げの説明（「エントリー 12/01 10:00 → 決済 12/10 14:00 · 損益 +58,000円」） */
  readonly detail: string;
  /** 足の一覧を開くボタンの文（「足 2 本」）と読み上げ */
  readonly legsButton: string;
  readonly legsLabel: string;
} {
  const n = v.legs.length;
  const exit = v.expiry ? `満期 ${shortJstDate(v.exit)}` : shortJst(v.exit);
  const sub = `${shortJst(v.start)} → ${exit}`;
  const clock = v.expiry
    ? `${shortJstDate(v.start) === shortJstDate(v.exit) ? clockJst(v.start) : shortJst(v.start)} → 満期`
    : clockSpan(v.start, v.exit);
  return {
    clock,
    head: v.name,
    sub,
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
 * 足のシートの操作。入れる操作は何をどこへ入れるかをボタンだけで読めるよう対象つき（［次のポジションをここに入れる］。帯の 1 行
 * 「次のポジション 12/05 11:00 · 足 1」と離れて読んでも分かる。#392 の PR-2 のデザインレビュー 4。記録する画面の足の一覧の
 * ［このポジションに入れる］ は一覧の区切りの見出しのすぐ下に置くので変えない）。
 * ［分ける］ は押した足だけを新しいポジションにする（後ろの足は元のポジションに残る）
 */
export const POSITION_ACTIONS = {
  split: '分ける',
  merge: '次のポジションをここに入れる',
  /** 入れられない理由（合わせて 11 本以上） */
  mergeTooMany: '合わせると足が 11 本以上になります',
  undo: '元に戻す',
} as const;

/**
 * ［分ける］ を出すか（足が 2 本以上で、先頭の足でない。先頭はポジションの始まりで、2 本なら 2 本目を分けるのと同じ区切り。
 * 3 本以上で先頭だけを外したいときは、後ろの足を分けてから ［次のポジションをここに入れる］ でまとめ直す）
 */
export function showSplit(canSplit: boolean, index: number): boolean {
  return canSplit && index > 0;
}

/** ［分ける］ の読み上げ（どの足か。同じ限月・P / C・行使価格・売買・枚数の足を価格で見分ける。見える文字「分ける」を含む） */
export function splitLabel(l: PositionLegView): string {
  const v = positionLegLine(l);
  return `${v.head} · ${v.prices} の足を別のポジションに${POSITION_ACTIONS.split}`;
}

/** 分けた・入れた後の知らせ（足のシートの一覧の上。［元に戻す］ と並べる） */
export function positionEditText(e: {
  readonly kind: 'split' | 'merge';
  readonly legs: number;
  readonly recorded?: 'rest' | 'piece';
}): string {
  if (e.recorded === 'rest')
    return `足 ${e.legs} 本を分けました。残りの足は記録済みなので取り込みません`;
  if (e.recorded === 'piece') return `足 ${e.legs} 本を分けました。記録済みなので取り込みません`;
  return e.kind === 'split'
    ? `足 ${e.legs} 本を別のポジションにしました`
    : `次のポジションの足 ${e.legs} 本を入れました`;
}

/** 帯の見出しの 1 行（入れる先の次のポジション: 「次のポジション 12/05 11:00 · 足 1」） */
export function nextPositionLine(next: { readonly start: number; readonly legs: number }): string {
  return `次のポジション ${shortJst(next.start)} · 足 ${next.legs}`;
}

/** ［次のポジションをここに入れる］ の読み上げ（次のポジションのエントリーの時刻つき。見える文字を含む） */
export function mergeLabel(nextStart: number): string {
  return `${shortJst(nextStart)} にエントリーした${POSITION_ACTIONS.merge}`;
}

/** 取り込む候補の数（取引 + ポジション） */
export function candidateCount(model: ImportModel | null): number {
  return model === null ? 0 : model.candidates.length + model.positions.length;
}

/** 主のボタンの文と押せない理由（additions = 追加する銘柄の様子。省けば見ない） */
export function primaryOf(p: {
  readonly model: ImportModel | null;
  readonly selected: number;
  readonly checking: boolean;
  readonly additions?: AdditionsStatus;
}): { readonly label: string; readonly blocked: string | null } {
  const label = `取り込む（${p.selected} 件）`;
  if (p.checking) return { label, blocked: '記録済みの取引を確認しています' };
  if (p.model === null || candidateCount(p.model) === 0)
    return { label, blocked: '取り込む取引がありません' };
  const a = p.additions;
  if (a && a.blocked !== null) return { label, blocked: a.blocked };
  if (p.selected === 0)
    return {
      label,
      blocked:
        a && a.waiting > 0 ? ADDITION_MSG.multiplierRequired : '取り込む取引を選んでください',
    };
  return { label, blocked: null };
}

/** 追加する銘柄の行の文（「追加する銘柄 2」）とシートの題 */
export const additionsRowText = (n: number): string => `追加する銘柄 ${n}`;
export const additionsSheetTitle = (n: number): string => `追加する銘柄（${n}）`;

/** 追加する銘柄の当てた値の 1 行（「先物 · その他」） */
export function additionKindLine(a: Pick<InstrumentAddition, 'create'>): string {
  return `${PRODUCT_FORM_LABEL[a.create.productForm]} · ${UNDERLYING_KIND_LABEL[a.create.underlyingKind]}`;
}

/** 欄の名前（見える文字）と読み上げの名前（「先物Z の乗数」） */
export const ADDITION_FIELD = { multiplier: '乗数', priceCurrency: '価格の通貨' } as const;
export const additionFieldLabel = (name: string, field: keyof typeof ADDITION_FIELD): string =>
  `${name} の${ADDITION_FIELD[field]}`;

/**
 * 追加する銘柄の乗数の欄の下の添え（空のままならどうなるか。置き文字を値の代わりに使わない。#390 のデザインレビュー 1・6）:
 * 空なら 1（オプションは乗数待ちの間、乗数が何かの 1 行。必須は名前の横の札が言う・入れたら添えなし）。価格の通貨は選ぶ欄で今の値を表示するので添えを置かない
 * （同じことを 2 回言わない = ui-guidelines P1。#428）
 */
export const ADDITION_REQUIRED = '価格が 1 動いたときの 1 枚の損益';
export function additionHints(
  a: Pick<InstrumentAddition, 'create'>,
  r: Pick<AdditionReading, 'awaiting'>,
): { readonly multiplier: string | null } {
  const option = a.create.productForm === 'option';
  // 株の約定履歴（#393・C117）と日経 225 の先物・オプション（C133）の足す銘柄は当てた既定
  const d = a.create.defaults;
  return {
    multiplier:
      d !== undefined
        ? `空なら ${formatPlain(d.multiplier)}`
        : option
          ? r.awaiting
            ? ADDITION_REQUIRED
            : null
          : a.create.productForm === 'future'
            ? FUTURE_MULTIPLIER_HINT
            : '空なら 1',
  };
}

/** 先物の乗数の添え（空のまま 1 で足すのは変えず、倍率のある先物は入れることを言う。#428 のレビュー F1） */
export const FUTURE_MULTIPLIER_HINT = '空なら 1（倍率のある先物は入力）';

/** 明細の損益から逆算した乗数の 1 行と ［入れる］（#428 のレビュー F1・デザイン 1） */
export const suggestText = (n: number): string => `明細の損益からは ${formatPlain(n)}`;
export const SUGGEST_FILL = '入れる';
export const suggestFillLabel = (name: string, n: number): string =>
  `${name}の乗数に ${formatPlain(n)} を入れる`;

/**
 * 明細の損益から逆算した乗数の案（オプションは出さない = 乗数は足から決まらない・必須の欄）。追加する銘柄を使う取引の候補で
 * fill-import-additions.ts の inferredMultiplier。今の値（打った乗数・空なら既定）と同じなら出さない（言うことが無い）
 */
export function additionSuggestion(
  model: ImportModel | null,
  a: InstrumentAddition,
  r: Pick<AdditionReading, 'multiplier' | 'priceCurrency'>,
  accountCurrency: string,
): number | null {
  if (model === null || a.create.productForm === 'option') return null;
  const ids = new Set(a.candidates);
  const bodies = model.candidates.filter((c) => ids.has(c.id)).map((c) => c.body);
  const n = inferredMultiplier(bodies, r.priceCurrency, accountCurrency);
  if (n === null) return null;
  const now = r.multiplier ?? a.create.defaults?.multiplier ?? 1;
  return n === now ? null : n;
}

/**
 * 追加する銘柄の乗数の欄の置き文字（空のまま使う既定値を見せる。値の代わりにしない = 欄の下の添えは残す。#393 の PR-B のデザイン
 * レビュー 4）: オプションでなければ既定の乗数（株 = 1・ほか = 1）。オプションは null
 */
export function additionPlaceholders(a: Pick<InstrumentAddition, 'create'>): {
  readonly multiplier: string | null;
} {
  const d = a.create.defaults;
  if (a.create.productForm === 'option' && d === undefined) return { multiplier: null };
  return { multiplier: d === undefined ? '1' : formatPlain(d.multiplier) };
}

/**
 * 追加する銘柄の行の添え（入れなくてよいとき = 誤りも乗数待ちも無いとき、足す銘柄の名前を 2 つまで +「ほか N」。どの銘柄にも
 * 何も入れていなければ「そのまま追加」を足す（乗数・価格の通貨を入れた銘柄があれば名前だけ = 事実と合わない「そのまま」を
 * 言わない。#428 のデザインレビュー 3）。札の色は付けない = 乗数待ちの札と分ける。#393 の PR-B のデザインレビュー 5）
 */
export function additionsRowNote(
  s: AdditionsStatus,
  texts: Readonly<Record<string, AdditionText>> = {},
): string | null {
  if (s.errors > 0 || s.waiting > 0 || s.readings.length === 0) return null;
  const names = s.readings.map((r) => r.addition.name);
  const head = names.slice(0, 2).join('・');
  const rest = names.length > 2 ? ` ほか ${names.length - 2}` : '';
  const untouched = s.readings.every((r) => {
    const t = textOf(texts, r.addition.id);
    return t.multiplier.trim() === '' && t.priceCurrency.trim() === '';
  });
  return untouched ? `${head}${rest} · そのまま追加` : `${head}${rest}`;
}

/** 乗数待ちの銘柄の札（名前の横） */
export const ADDITION_REQUIRED_BADGE = '必須';
/** 乗数待ちのポジションの行の押せる口（押すと追加する銘柄のシートのその欄へ） */
export const ASK_MULTIPLIER = '乗数を入力';
export const askMultiplierLabel = (name: string) => `${name}の乗数を入力`;

/** 価格の通貨の選ぶ欄のよく使う通貨（主な株価指数・FX の組の価格の通貨。#428） */
export const COMMON_CURRENCIES = [
  'JPY',
  'USD',
  'EUR',
  'GBP',
  'AUD',
  'NZD',
  'CAD',
  'CHF',
  'CNH',
  'HKD',
] as const;

/** 価格の通貨の選択肢（口座の通貨 → 一覧の銘柄の価格の通貨 → よく使う通貨。重ねない・出た順） */
export function currencyChoices(
  accountCurrency: string,
  instruments: readonly { readonly priceCurrency?: string | null }[],
): string[] {
  const out: string[] = [];
  for (const c of [
    accountCurrency,
    ...instruments.map((i) => i.priceCurrency),
    ...COMMON_CURRENCIES,
  ])
    if (typeof c === 'string' && c !== '' && !out.includes(c)) out.push(c);
  return out;
}

/** 価格の通貨の選ぶ欄の「何も選んでいない」の選択肢の文字（先物・現物・CFD = 空なら未設定） */
export const CURRENCY_UNSET = '未設定';

/**
 * 価格の通貨の選ぶ欄（#428。決まった選択肢なので文字の欄 + datalist にしない = ui-guidelines P1）: 表示する値と選択肢。
 * 既定の通貨のある銘柄（オプション = 口座の通貨・株の約定履歴 = JPY）は何も選んでいない間その通貨を表示し、空の選択肢を置かない
 * （空と同じ値になる）。先物・現物・CFD は先頭に空の選択肢「未設定」。選んだ値が選択肢に無ければ（前の値）先頭の後に足す
 */
export function currencyField(
  a: Pick<InstrumentAddition, 'create'>,
  text: Pick<AdditionText, 'priceCurrency'>,
  accountCurrency: string,
  instruments: readonly { readonly priceCurrency?: string | null }[],
): { readonly value: string; readonly options: readonly { value: string; label: string }[] } {
  const fallback =
    a.create.defaults?.priceCurrency ?? (a.create.productForm === 'option' ? accountCurrency : '');
  const typed = text.priceCurrency.trim().toUpperCase();
  const value = typed === '' ? fallback : typed;
  const codes = currencyChoices(accountCurrency, instruments);
  if (value !== '' && !codes.includes(value)) codes.unshift(value);
  const options = codes.map((c) => ({ value: c, label: c }));
  return {
    value,
    options: fallback === '' ? [{ value: '', label: CURRENCY_UNSET }, ...options] : options,
  };
}

/** 追加する銘柄のシートの「i」の中身 */
export const ADDITIONS_INFO: readonly string[] = [
  '一覧に無い銘柄は、名前から当てた取引の形態・原資産の種類で、取り込むときに銘柄の一覧へ追加します。',
  '乗数は、価格が 1 動いたときに 1 枚で損益がいくら動くかです（例: 日経225オプションは 1000、ミニオプションは 100）。欄の下に「空なら 1000」のように表示されている銘柄は取引所の決めた値、ほかの銘柄は空なら 1 で追加します。倍率のある先物は入力してください。ほかのオプションは乗数を入力するまで取り込めません。乗数は証券会社の商品の説明にあります。',
  '明細の損益から乗数が分かる取引では、欄の下に分かった値が表示され、［入れる］ で入力できます。',
  '価格の通貨が未設定のままだと（株の約定履歴の銘柄は、選ばなければ JPY）、明細の損益の無い取引の損益と 1R は表示されません。',
  '取り込んだ取引は追加したときの値で計算します。後から設定の「銘柄」で直しても、取り込んだ取引の値は変わりません。',
];

/** 追加する銘柄の様子（行の札・主のボタンの押せない理由） */
export interface AdditionsStatus {
  /** 銘柄ごとの読み（model.additions と同じ並び） */
  readonly readings: readonly {
    readonly addition: InstrumentAddition;
    readonly reading: AdditionReading;
  }[];
  /** 欄の誤りのある銘柄の数 */
  readonly errors: number;
  /** 乗数を待っている銘柄の数（取り込まないにしていない候補のある銘柄） */
  readonly waiting: number;
  /** 主のボタンを止める理由（取り込まないにしていない候補のある銘柄の誤り。無ければ null） */
  readonly blocked: string | null;
}

/**
 * 追加する銘柄の様子。止めるのは、取り込まないにしていない候補のある銘柄の欄に形の誤りがあるとき（「追加する銘柄の欄を直して
 * ください」。先物・現物・CFD の乗数の空は誤りにしない。#428）
 */
export function additionsStatus(
  model: ImportModel | null,
  excluded: ReadonlySet<string>,
  texts: Readonly<Record<string, AdditionText>>,
  accountCurrency: string,
): AdditionsStatus {
  // 取り込む候補のある銘柄だけを数えて並べる（候補をすべて取り込まないにした銘柄は追加しない = 行の N・シートに出さない。
  // 乗数待ちの候補は押せないので、取り込まないの印があっても数える = 乗数の欄を残す。#390 のレビュー F3）
  const awaiting = new Set(
    (model === null ? [] : importList(model)).filter(isAwaiting).map((c) => c.id),
  );
  // 並びは乗数が必須のオプションを先に（そのほかは出た順）。値で並べ替えると打っている間に欄が動くので、形だけで決める
  // （#390 のデザインレビュー 2）
  const readings = (model?.additions ?? [])
    .filter((a) => a.candidates.some((id) => !excluded.has(id) || awaiting.has(id)))
    .map((a, i) => ({ a, i }))
    .sort(
      (x, y) =>
        Number(y.a.create.productForm === 'option') - Number(x.a.create.productForm === 'option') ||
        x.i - y.i,
    )
    .map((x) => x.a)
    .map((addition) => ({
      addition,
      reading: readAddition(addition, textOf(texts, addition.id), accountCurrency),
    }));
  const live = readings;
  const bad = live.filter(
    (r) =>
      r.reading.errors.multiplier !== undefined || r.reading.errors.priceCurrency !== undefined,
  );
  const blocked = bad.length === 0 ? null : '追加する銘柄の欄を直してください';
  return {
    readings,
    errors: readings.filter((r) => !r.reading.ready && !r.reading.awaiting).length,
    waiting: live.filter((r) => r.reading.awaiting).length,
    blocked,
  };
}

/** 追加する銘柄の行の札（誤り → 乗数待ちの順に 1 つ。「直す 1」/「乗数の入力 1」。無ければ null） */
export function additionsBadge(s: AdditionsStatus): string | null {
  if (s.errors > 0) return `直す ${s.errors}`;
  if (s.waiting > 0) return `乗数の入力 ${s.waiting}`;
  return null;
}

/** 保存中の主のボタンの文 */
export function savingText(done: number, total: number): string {
  return `保存中… ${done} / ${total}`;
}

export function savedText(n: number): string {
  return `${n} 件を振り返り待ちに保存しました`;
}

/**
 * 保存の後の見出しの文（件数は数字の段で前に置き、同じ 1 行に続ける: 「3件」+「を振り返り待ちに保存しました」。助詞は一部の
 * 失敗の添え「N 件は振り返り待ちに保存しました」とそろえる。#392 のデザインレビュー 4・PR-2 のデザインレビュー 5）
 */
export const SAVED_TITLE_TEXT = 'を振り返り待ちに保存しました';

/** 一部が失敗したときの添え（保存できた件数。見出しは失敗の件数 = いま決めること。#392 のデザインレビュー 3） */
export function savedPartText(n: number): string {
  return `${n} 件は振り返り待ちに保存しました`;
}

/**
 * 保存できなかった理由（request.ts の失敗の種類と、ログイン切れで送らなかった分・使う銘柄を足せなかった分 instrument。#390）
 */
export type SaveFailure = 'auth' | 'network' | 'other' | 'stopped' | 'instrument' | 'changed';
export const SAVE_FAILURE_TEXT: Readonly<Record<SaveFailure, string>> = {
  auth: 'ログインが切れました',
  network: '通信できませんでした',
  other: '保存を受け付けませんでした',
  stopped: 'ログインが切れたため送っていません',
  instrument: '銘柄を追加できませんでした',
  changed: '取り込む内容が変わりました。ファイルをもう一度選んでください',
};

export function failedText(n: number): string {
  return `${n} 件を保存できませんでした`;
}

/** 確認の後にほかの画面で保存されていて、送らなかった取引の 1 行 */
export function recordedText(n: number): string {
  return `${n} 件は記録済みのため保存しませんでした`;
}

/** 取り込まないものの数（取り込まない理由の件・行と、読めなかったファイルの数の和） */
export function skipTotalOf(p: {
  readonly model: ImportModel | null;
  readonly unread: readonly UnreadGroup[];
}): number {
  const skipped = (p.model?.skipped ?? []).reduce((n, s) => n + s.count, 0);
  const unread = p.unread.reduce((n, g) => n + g.files.length, 0);
  return skipped + unread;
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

/** 取り込む一覧の日の束（決済の日本時間の日ごと。取引の一覧の月の束に倣う。#392 のデザインレビュー 2） */
export interface ImportDay {
  /** 「2026-12-01」 */
  readonly key: string;
  /** 「12/01（火）」。日付だけの取引の月の束は「2026年11月」 */
  readonly title: string;
  /** 「13 件」 */
  readonly summary: string;
  readonly items: readonly AnyCandidate[];
}

const WEEKDAY = ['日', '月', '火', '水', '木', '金', '土'] as const;
const DAY_MS = 86_400_000;
const JST_OFFSET_MS = 9 * 3_600_000;

/** 候補の決済の時刻（取引 = 決済の時刻・ポジション = 決済の時点） */
export function exitOfCandidate(c: AnyCandidate): number {
  return c.kind === 'position' ? c.view.exit : c.view.exit.time;
}

/** 日付だけの取引の候補か（月で束ねる。#393 の PR-B のデザインレビュー 1） */
function isDateOnlyCandidate(c: AnyCandidate): boolean {
  return c.kind !== 'position' && c.view.exit.dateOnly === true;
}

/**
 * 一覧（決済の古い順）を決済の日の束に分ける（並びはそのまま。同じ日が離れていれば別の束にしない = 並びが日の順なので起きない）。
 * 日付だけの取引（株。持ち越しが多く 1 日 1 件になりやすい）は決済の日本時間の月で束ね、見出しは取引のタブの月の区切りと同じ
 * 「2026年11月」（#393 の PR-B のデザインレビュー 1）。時刻のある取引と並びで交互になれば同じ月でも別の束（鍵に番号を足す）
 */
export function importDays(list: readonly AnyCandidate[]): ImportDay[] {
  const days: { key: string; base: string; title: string; items: AnyCandidate[] }[] = [];
  const used = new Map<string, number>();
  for (const c of list) {
    const local = exitOfCandidate(c) + JST_OFFSET_MS;
    const d = new Date(Math.floor(local / DAY_MS) * DAY_MS);
    const iso = d.toISOString().slice(0, 10);
    const month = isDateOnlyCandidate(c);
    const base = month ? `m-${iso.slice(0, 7)}` : iso;
    const last = days[days.length - 1];
    if (last && last.base === base) {
      last.items.push(c);
      continue;
    }
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    days.push({
      key: n === 1 ? base : `${base}-${n}`,
      base,
      title: month
        ? monthTitle(iso.slice(0, 7))
        : `${iso.slice(5, 7)}/${iso.slice(8, 10)}（${WEEKDAY[d.getUTCDay()]}）`,
      items: [c],
    });
  }
  return days.map(({ base: _b, ...d }) => ({ ...d, summary: `${d.items.length} 件` }));
}

/**
 * 取り込まないもののうち、本人が直せば取り込めるもの（銘柄が一覧に無い = 設定の「銘柄」で足す）の件数。要約のカードの行に札を
 * 付けて重さを上げる（#392 のデザインレビュー 5）
 */
export function fixableCount(model: ImportModel | null): number {
  return (model?.skipped ?? [])
    .filter((s) => s.kind === 'unlisted')
    .reduce((n, s) => n + s.count, 0);
}

/** 直せる件数の札の文（「直せる 1 件」） */
export function fixableText(n: number): string {
  return `直せる ${n} 件`;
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
  pickAgain: '別のファイルを選ぶ',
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
}): boolean {
  const kinds = (p.model?.skipped.length ?? 0) + p.unread.length;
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
      count: `${g.files.length} 件`,
      n: g.files.length,
    })),
  ].sort((a, b) => b.n - a.n);
  const one = parts[0];
  if (one === undefined) return null;
  // 英字で終わる名前（「…PDF」）は和文との間を空ける（ほかの文の「PDF の」とそろえる。#391 のデザインレビュー 6）
  if (parts.length === 1)
    return `${one.name}${/[A-Za-z0-9]$/.test(one.name) ? ' ' : ''}が ${one.count}ありました`;
  const head = parts
    .slice(0, 2)
    .map((x) => `${x.name} ${x.count}`)
    .join('・');
  return parts.length > 2 ? `${head} ほか ${parts.length - 2}` : head;
}

/** 保存の後の説明（次にすること。真ん中は折らない塊） */
export const SAVED_DESC = [
  'ホームの「振り返り待ち」から ',
  '1 件ずつ',
  '答えを入れられます。',
] as const;

/** 保存の後の操作 */
export const SAVED_ACTIONS = {
  answer: '答えを入れる',
  retry: 'もう一度',
  close: '閉じる',
} as const;

/**
 * 決済済み取引の PDF で差損益を読めなかった取引の 1 行（#391。明細の損益を入れずに取り込む。無ければ null）。確認の画面に出す
 * 「差損益を読めなかった取引 2 件 · 明細の損益なしで取り込みます」
 */
export function pnlUnreadText(candidates: readonly { readonly pnlUnread?: true }[]): string | null {
  // 数えるのは呼ぶ側が渡した候補（確認の画面は選んでいる候補だけ = 取り込む件数と合わせる。レビュー N6）
  const n = candidates.filter((c) => c.pnlUnread).length;
  return n === 0 ? null : `差損益を読めなかった取引 ${n} 件 · 明細の損益なしで取り込みます`;
}

/** 足の一部だけが記録済みのポジションの札と読み上げ・足の印（C134） */
export const OVERLAP_BADGE = '一部記録済み';
export const LEG_RECORDED = '記録済み';

/** 別の口座に同じ取引がある候補の札（#456） */
export const ELSEWHERE_BADGE = '別の口座に記録済み';

/** 最初は選ばない候補の札（無ければ null） */
export function heldBackOf(c: {
  readonly overlap?: true;
  readonly elsewhere?: true;
}): string | null {
  return c.overlap ? OVERLAP_BADGE : c.elsewhere ? ELSEWHERE_BADGE : null;
}

/** 別の口座に記録済みの候補の 1 行（無ければ null） */
export function elsewhereText(list: readonly { readonly elsewhere?: true }[]): string | null {
  const n = list.filter((c) => c.elsewhere).length;
  return n === 0 ? null : `別の口座に記録済み ${n} 件 · 最初は選んでいません`;
}

/** 足の一部だけが記録済みのポジションの 1 行（無ければ null。「一部の足が記録済み 1 件 · 最初は選んでいません」） */
export function overlapText(positions: readonly { readonly overlap?: true }[]): string | null {
  const n = positions.filter((c) => c.overlap).length;
  return n === 0 ? null : `一部の足が記録済み ${n} 件 · 最初は選んでいません`;
}

/**
 * 聞き直して開けた PDF を足して組み直したときに、保てなかった印・直しの知らせ（#391 の再レビュー R1。どちらも 0 なら null）。
 * 「PDF を読んだので、取り込まないにした取引 1 件の選択を元に戻しました」
 */
export function restoredText(
  r: { readonly excluded: number; readonly edits: number } | undefined,
): string | null {
  if (r === undefined) return null;
  const parts = [
    r.excluded > 0 ? `取り込まないにした取引 ${r.excluded} 件の選択` : null,
    r.edits > 0 ? `ポジションの分け方 ${r.edits} 件` : null,
  ].filter((x) => x !== null);
  return parts.length === 0 ? null : `PDF を読んだので、${parts.join('と')}を元に戻しました`;
}

/** 差損益を読めなかった取引の行の右の札（「—」の代わり。要約の 1 行と目で結ぶ。#391 のデザインレビュー 2）と読み上げの添え */
export const PNL_UNREAD_BADGE = '損益なし';
export const PNL_UNREAD_DETAIL = '差損益を読めませんでした';

/** 保存できなかった件があるときの主のボタン（「もう一度（1 件）」） */
export function retryText(n: number): string {
  return `${SAVED_ACTIONS.retry}（${n} 件）`;
}

/** 書きかけの知らせの頭（drafts.ts） */
export const IMPORT_DRAFT_NOTE = (files: number) => `${files} ファイル`;
