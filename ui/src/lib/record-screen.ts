// 記録する画面の形（#130。2026-11-21 に 2 段へ。設計書 0.4 K17・9.2 の記録するの行・docs/ui-guidelines.md 9.4）の純関数。DOM なし。
// - 同じ全画面のシートの中の 2 つの段: 1 段目「スクショを入れる」（明細・チャートの絵の枠）→ 2 段目「振り返る」（要約・LC 以下）。
//   ［次へ］ は置かず、明細を選ぶ・［明細なしで手入力］ が段を進める（読み取りを待たない。C23）
// - 明細の場所は同じ場所で 3 つの状態が入れ替わる: 選ぶ前（pick）・読み取り中（reading）・読み取りの後（summary）
// - 読み取りの後（と ［明細なしで手入力］ の後）は、取引の欄を 3 行の要約（名前 / 向き・数量・イン → 決済 / 決済の時刻・明細の損益。何も切らない。#164）に畳み、読めなかった・未入力・誤りの欄を名指す
//   （7.5 の「確かめずに記録へ入る経路は無い」を、要約が常に見えていることと名指しで守る。K17）
// - 判定は下の帯に 1 行（押すと判定のシート）。タイムゾーンが未選択なら押せない理由を 1 行に出す（保存の門は 7.5 のまま）
// - 読み取りが終わったとき、どの欄にもフォーカスが無ければ LC へ移す（入力中の欄から奪わない）

import type { Grade } from '../../../core/judge';
import type { RecordEntry } from '../../../core/record';
import type { Entry } from '../../../core/trade';
import { type BatchSummary, batchDoneText } from './batch-read';
import { APPROX } from './chart-price';
import type { AnySlot } from './charts';
import { shortDay } from './date-only-view';
import { toLocalInput } from './datetime';
import { formatAmount, formatMoney, formatPrice, formatQuantity, totalQuantity } from './format';
import { hasYearInferred, type LegDraft } from './legs-form';
import { directionText, VIEW_TEXT } from './option-view';
import type { RecordPhase } from './record-controller';
import {
  type Draft,
  type DraftField,
  type DraftReading,
  FIELD_LABEL,
  parseNum,
} from './record-form';
import { breachView, cautionText } from './risky-win';
import type { FieldMark, Marks } from './statement-fill';
import { submitStatus } from './verdict-notes';

export type StatementArea = 'pick' | 'reading' | 'summary';

/** 明細の読み取りの段（controller の StatementPhase と同じ値。層の向きを純関数 ← controller にするため、ここで受ける形だけ書く） */
export type StatementPhaseLike = 'preparing' | 'reading' | 'ready' | 'failed' | 'done';

/**
 * 明細の場所の状態: 読み取り中 → reading、読めた行がある・［明細なしで手入力］ を押した・取引の欄（L / S・イン・決済）に値が
 * ある → summary、ほか → pick。取引の値があるのに選ぶ前へ戻すと、要約が見えないまま記録できてしまう（2 枚目の読み取りの
 * 失敗・キャンセルの後。7.5 の「確かめずに記録へ入る経路は無い」。#130 のレビュー B1）。開いたときに既定で入る銘柄・数量・
 * 決済の時刻は数えない
 */
export function statementArea(s: {
  readonly statement?: { readonly phase: StatementPhaseLike } | undefined;
  readonly manual?: boolean | undefined;
  readonly draft?: Pick<Draft, 'side' | 'entryPrice' | 'exitPrice'> | undefined;
}): StatementArea {
  const phase = s.statement?.phase;
  if (phase === 'preparing' || phase === 'reading') return 'reading';
  if (phase === 'ready' || s.manual === true) return 'summary';
  const d = s.draft;
  if (d && (d.side !== null || d.entryPrice.trim() !== '' || d.exitPrice.trim() !== ''))
    return 'summary';
  return 'pick';
}

/** 要約に畳む取引の欄（要約が名指しする欄。画面の並びの順） */
export const SUMMARY_FIELDS = [
  'instrumentName',
  'side',
  'quantity',
  'entryPrice',
  'exitPrice',
  'exitTime',
] as const satisfies readonly DraftField[];

export type SummaryField = (typeof SUMMARY_FIELDS)[number];

/** 要約の行には出さないが、誤りなら名指す取引の欄（取引の欄のシートの中。#130 のレビュー N4） */
export const NAMED_EXTRA_FIELDS = [
  'fxRate',
  'entryTime',
  // 明細のポジションでその場で足すオプションの銘柄の乗数（#118）
  'instrumentMultiplier',
] as const satisfies readonly DraftField[];

/**
 * 編集の画面（4 行の形）だけ、誤りなら名指す欄（損益・手数料は取引のシートの決済の時刻の後。「ほかの欄」の段が無い。#282）
 */
export const EDIT_NAMED_FIELDS = ['pnlYen', 'feeYen'] as const satisfies readonly DraftField[];

export type NamedFieldId =
  | SummaryField
  | (typeof NAMED_EXTRA_FIELDS)[number]
  | (typeof EDIT_NAMED_FIELDS)[number];

/** 名指しの種類: 誤り / 読み取れなかった / 未入力 */
export type NamedKind = 'error' | 'unread' | 'missing';

export interface NamedField {
  readonly field: NamedFieldId;
  readonly label: string;
  readonly kind: NamedKind;
}

export interface TradeSummary {
  /**
   * 1 行目: 銘柄の名前だけ（無ければ「—」）。切らずに折り返す（#164。「ミニ日経225先物 26/12」が「…」で切れて意味が
   * 分からなかった）
   */
  readonly name: string;
  /** 限月の年を補ったまま（本人が直していない）の足がある（注意の札。#118 のデザインレビュー 1） */
  readonly yearInferred?: boolean;
  /** 2 行目: 「L · 数量 1 · イン 100 → 決済 99.2」（オプションの形は「L · 足 2 · 原資産 イン … → 決済 …」） */
  readonly line2: string;
  /**
   * 2 行目を折り返してよい所で分けたもの（間は空白 1 つ。join(' ') で line2）。区切りの「·」「→」は前の塊の末尾に付け、
   * 折り返した行の頭に来ないようにする（#164 のレビュー）
   */
  readonly line2Parts: readonly string[];
  /**
   * 2 行目の小さな札（#378 のデザインレビュー 1: エントリーが 2 つ以上の振り返り待ちの「エントリー 2」）。line2Parts の at 番目の塊の
   * 前に置く（向きの後）。line2 の文字には入れない（読み上げは spoken が「エントリー 2 つ」と読む）。無ければ札なし
   */
  readonly line2Mark?: { readonly text: string; readonly at: number };
  /**
   * 3 行目: 「3/4 10:00 決済」と、明細の損益が読めていれば「· 明細の損益 −800円」（時刻を先に書き、2 行目の価格と分ける）。
   * 編集の形（#282）は時刻の行「3/3 09:00 → 3/4 10:00」（エントリーの時刻が無ければ「3/4 10:00 決済」）
   */
  readonly line3: string;
  readonly line3Parts: readonly string[];
  /** 4 行目（編集の形だけ。#282）: 「損益 −800円 · 手数料 120円」（無い値は「—」） */
  readonly line4?: string;
  readonly line4Parts?: readonly string[];
  /** 明細の損益（口座の通貨の書き方）。損益を書いた行（3 行目か、編集の形は 4 行目）の塊の数の部分（画面は数だけ 1 段強く） */
  readonly pnl?: string;
  /** 読み上げの文（「L、数量 1、イン 100、決済 99.2、3/4 10:00 決済、明細の損益 −800円」。記号「·」「→」を読ませない） */
  readonly spoken: string;
  /** 読み取りの値が入っている（印「読み取り」） */
  readonly read: boolean;
  /** 名指す欄（誤り → 読み取れなかった → 未入力の順は問わず、画面の並びの順） */
  readonly named: readonly NamedField[];
}

const DASH = '—';

/** 空の欄の要約の言葉（「—」だけでは何が無いのか分からない。読み上げと同じ言葉） */
export const SUMMARY_MISSING = '未入力';

/**
 * 欄の文字を要約の数に（読めれば 3 桁区切り）。空は「未入力」、読めない値（誤り）は「—」（誤りの値は出さず、名指しの
 * チップに任せる）
 */
function numText(raw: string, fmt: (n: number) => string): string {
  const t = raw.trim();
  if (t === '') return SUMMARY_MISSING;
  const p = parseNum(t);
  // 読めない値は出さない（誤りは名指しのチップに任せる。#130 のデザインレビュー a5）
  return p.ok ? fmt(p.value) : DASH;
}

/** 決済の時刻の要約（端末の時刻の欄 YYYY-MM-DDTHH:mm は「M/D HH:mm」。タイムゾーンの無い書かれた時刻はそのまま） */
export function timeText(raw: string): string {
  const t = raw.trim();
  if (t === '') return DASH;
  const m = /^\d{4}-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(t);
  if (!m) return t;
  return `${Number(m[1])}/${Number(m[2])} ${m[3]}:${m[4]}`;
}

const READ_MARKS: readonly FieldMark[] = ['read', 'edited', 'tz', 'unread'];

const NONE_ON_PAGE: ReadonlySet<'side' | 'entryPrice' | 'exitPrice'> = new Set();

/** 取引の欄の 3 行の要約（名前 / 向き・数量・イン → 決済 / 決済の時刻・明細の損益。編集の画面は 4 行の形。#282）と、名指す欄 */
export function tradeSummary(
  draft: Draft,
  errors: DraftReading['errors'],
  marks: Marks,
  /**
   * オプションの形（#117。readDraft の option）。渡すと数量の代わりに足の本数、L / S は自動の向き（出ないときだけ名指す）
   */
  option?: DraftReading['option'],
  /** 口座の通貨（明細の損益の書き方。省いたら JPY） */
  currency = 'JPY',
  /**
   * 編集の画面の 4 行の形（#282・設計書 C83）: 3 行目を時刻の行（エントリー → 決済）、4 行目を損益と手数料の行にし、損益・
   * 手数料の誤りも名指す。省けば記録する画面の 3 行（#164）
   */
  shape: 'record' | 'edit' = 'record',
  /**
   * 明細の損益の欄が空のときに出す計算の損益（口座の通貨。#370・C106 の振り返り待ちに答えを入れる画面: 答えに依らない事実の損益 =
   * core/pending-facts の factPnlYen と同じ計算）。渡すと 3 行目に「損益 〈額〉」。省けば今の形
   */
  factPnl?: number,
  /**
   * 画面に置いた欄（#377・C108: 原資産の価格の無い振り返り待ちの答えの画面の L / S・原資産の 2 欄）。要約の 2 行目と名指しから
   * 外す（欄が直下にあり、押した後は欄の赤と下の帯が名指す）。省けば今の形
   */
  onPage: ReadonlySet<'side' | 'entryPrice' | 'exitPrice'> = NONE_ON_PAGE,
  /**
   * 保存済みのエントリー（#378。readDraft の fixedEntries = エントリーが 2 つ以上の振り返り待ち）。渡すとイン を「100 / 102」・数量を
   * 合計にし（詳細の事実の段と同じ書き方）、数量・イン は名指さない（この画面では直せない）。省けば今の形
   */
  fixed?: readonly Entry[],
): TradeSummary {
  const name =
    errors.instrumentName !== undefined
      ? DASH
      : draft.instrumentName.trim() === ''
        ? `${FIELD_LABEL.instrumentName} ${SUMMARY_MISSING}`
        : draft.instrumentName.trim();
  // オプションの形は向きを Δ・ベガで（判定の枠のプレビューが出てから。出るまでは目線。C86）。L / S の 1 文字を出さない
  const letter = option ? (option.autoSide ?? (option.askSide ? draft.side : null)) : draft.side;
  // 向きが出ない（オプションの形で Δ・目線が出ない）ときは向きの塊を出さない（「— ·」では何か分からない）
  const side = onPage.has('side')
    ? null
    : option
      ? option.direction !== undefined
        ? directionText(option.direction)
        : letter === null
          ? null
          : VIEW_TEXT[letter]
      : (letter ?? `${FIELD_LABEL.side} ${SUMMARY_MISSING}`);
  const qty = fixed
    ? formatQuantity(totalQuantity(fixed))
    : numText(draft.quantity, formatQuantity);
  const entry = fixed
    ? fixed.map((e) => formatPrice(e.price)).join(' / ')
    : (marks.entryPrice === 'chart' ? `${APPROX} ` : '') + numText(draft.entryPrice, formatPrice);
  // チャートの値で入れた原資産の価格は「約」（#459）
  const exit =
    (marks.exitPrice === 'chart' ? `${APPROX} ` : '') + numText(draft.exitPrice, formatPrice);
  // 見出しを付ける（「100 → 99.2」だけでは何の数か分からない。#164）。画面は塊ごとに次の行へ回す（区切りは塊の末尾）
  const size = option ? `足 ${draft.legs.length}` : `数量 ${qty}`;
  const inLabel = option ? '原資産 イン' : 'イン';
  // 画面に置いた原資産の 2 欄は 2 行目に出さない（#377）
  const prices = !(onPage.has('entryPrice') && onPage.has('exitPrice'));
  const line2Parts = prices
    ? [
        ...(side === null ? [] : [`${side} ·`]),
        `${size} ·`,
        // 固定のエントリー（#378）は価格ごとの塊で、区切りを塊の前に付ける（「イン 100」「/ 102」「→ 決済 103」。3 つ以上でも
        // 折れた行の頭が「/」「→」になり、行末に区切りが残らない。#378 のデザインレビュー 1）
        ...(fixed
          ? [
              ...fixed.map((e, i) =>
                i === 0 ? `${inLabel} ${formatPrice(e.price)}` : `/ ${formatPrice(e.price)}`,
              ),
              `→ 決済 ${exit}`,
            ]
          : [`${inLabel} ${entry} →`, `決済 ${exit}`]),
      ]
    : [...(side === null ? [] : [`${side} ·`]), size];
  const time = errors.exitTime !== undefined ? DASH : timeText(draft.exitTime);
  const timeMissing = `${FIELD_LABEL.exitTime} ${SUMMARY_MISSING}`;
  // 足を追加して明細の損益に足したときは、欄の値（1 枚目の明細）ではなく足した合計を出す（保存の本文と同じ値）
  const summed = option?.summedPnl;
  const statementPnl =
    summed !== undefined
      ? formatMoney(summed, currency)
      : pnlText(draft.pnlYen, errors.pnlYen !== undefined || option?.legsEdited === true, currency);
  // 明細の損益が無ければ計算の損益（#370。渡したときだけ）
  const computed = statementPnl === null && factPnl !== undefined;
  const pnlLabel = computed ? '損益' : summed !== undefined ? '明細の損益（合計）' : '明細の損益';
  const pnl = computed ? formatMoney(factPnl as number, currency) : statementPnl;
  const at = time === DASH && errors.exitTime === undefined ? timeMissing : `${time} 決済`;
  const say = (t: string) => (t === DASH ? SUMMARY_MISSING : t);
  const head = [
    ...(side === null ? [] : [side]),
    ...(fixed ? [fixedEntriesCount(fixed)] : []),
    option ? size : `数量 ${say(qty)}`,
    ...(prices ? [`${inLabel} ${say(entry)}`, `決済 ${say(exit)}`] : []),
  ];
  const edit =
    shape === 'edit'
      ? editLines(draft, errors, time, at, pnl, summed !== undefined, currency, option)
      : null;
  const line3Parts = edit
    ? edit.line3Parts
    : pnl === null
      ? [at]
      : [`${at} ·`, `${pnlLabel} ${pnl}`];
  const spoken = [
    ...head,
    ...(edit
      ? edit.spoken
      : [time === DASH ? timeMissing : at, ...(pnl === null ? [] : [`${pnlLabel} ${pnl}`])]),
  ].join('、');
  const named: NamedField[] = [];
  for (const f of SUMMARY_FIELDS) {
    // オプションの形は数量を聞かず、L / S は自動の向きが出ないときだけ聞く
    if (option && (f === 'quantity' || (f === 'side' && !option.askSide))) continue;
    // 画面に置いた欄は名指さない（#377）
    if ((f === 'side' || f === 'entryPrice' || f === 'exitPrice') && onPage.has(f)) continue;
    // 固定のエントリー（#378）の数量・イン は直せないので名指さない
    if (fixed && (f === 'quantity' || f === 'entryPrice')) continue;
    const label = FIELD_LABEL[f];
    if (errors[f] !== undefined) named.push({ field: f, label, kind: 'error' });
    else if (isEmpty(draft, f)) {
      named.push({ field: f, label, kind: marks[f] === 'unread' ? 'unread' : 'missing' });
    }
  }
  for (const f of NAMED_EXTRA_FIELDS) {
    if (fixed && f === 'entryTime') continue;
    if (errors[f] !== undefined) named.push({ field: f, label: FIELD_LABEL[f], kind: 'error' });
  }
  if (edit) {
    for (const f of EDIT_NAMED_FIELDS) {
      if (errors[f] !== undefined) named.push({ field: f, label: FIELD_LABEL[f], kind: 'error' });
    }
  }
  // その場で足すオプションの銘柄の乗数（推さない = 空なら未入力として名指す。#118）
  if (
    option?.newInstrument !== undefined &&
    errors.instrumentMultiplier === undefined &&
    draft.instrumentMultiplier.trim() === ''
  ) {
    named.push({
      field: 'instrumentMultiplier',
      label: FIELD_LABEL.instrumentMultiplier,
      kind: 'missing',
    });
  }
  const read = SUMMARY_FIELDS.some((f) => READ_MARKS.includes(marks[f] as FieldMark));
  return {
    name,
    line2: line2Parts.join(' '),
    line2Parts,
    ...(fixed && prices
      ? { line2Mark: { text: fixedEntriesMark(fixed), at: side === null ? 0 : 1 } }
      : {}),
    line3: line3Parts.join(' '),
    line3Parts,
    ...(edit ? { line4: edit.line4Parts.join(' '), line4Parts: edit.line4Parts } : {}),
    ...(pnl === null ? {} : { pnl }),
    spoken,
    read,
    named,
    ...(option && hasYearInferred(draft.legs) ? { yearInferred: true } : {}),
  };
}

/** 取引の欄のシートの読むだけのエントリーの 1 行（#378） */
export interface FixedEntryRow {
  /** 「1 つ目」 */
  readonly label: string;
  /** 塊ごとに折れる値（「イン 100」「数量 100」「12/1 10:00」。時刻の無いエントリーは時刻の塊なし） */
  readonly parts: readonly string[];
}

/** 要約の 2 行目の小さな札（#378 のデザインレビュー 1）: 「エントリー 2」 */
export function fixedEntriesMark(entries: readonly Entry[]): string {
  return `エントリー ${entries.length}`;
}

/** 要約の読み上げの「エントリー 2 つ」（#378） */
function fixedEntriesCount(entries: readonly Entry[]): string {
  return `エントリー ${entries.length} つ`;
}

/** 取引の欄のシートの読むだけの見出し（#378） */
export function fixedEntriesTitle(entries: readonly Entry[]): string {
  return `エントリー（${entries.length} つ）`;
}

/**
 * 保存済みのエントリーの読むだけの行（#378。答えの画面の取引の欄のシート）。時刻は端末の時間帯の「M/D HH:mm」（取引の欄と同じ）
 */
export function fixedEntryRows(entries: readonly RecordEntry[]): readonly FixedEntryRow[] {
  return entries.map((e, i) => ({
    label: `${i + 1} つ目`,
    parts: [
      `イン ${formatPrice(e.price)}`,
      `数量 ${formatQuantity(e.quantity)}`,
      // 日付だけのエントリー（#393・C116）は日本時間の日付だけ「11/2」
      ...(e.day !== undefined
        ? [shortDay(e.day)]
        : e.time === undefined
          ? []
          : [timeText(toLocalInput(e.time))]),
    ],
  }));
}

/** 足を編集して明細の損益を本文から外したときの 4 行目の損益の読み上げ（見える文字は「—」。#282 のレビュー F2） */
export const PNL_LEGS_EDITED_SPOKEN = '明細の値を使わず、足の合計で計算';

/**
 * 編集の形の 3・4 行目（#282）: 時刻の行（エントリーの時刻があれば「3/3 09:00 → 3/4 10:00」、無ければ「3/4 10:00 決済」）と、
 * 損益・手数料の行（「損益 −800円 · 手数料 120円」。無い・読めない・誤りの値は「—」。足を追加して足したときは「損益（合計）」）
 */
function editLines(
  draft: Draft,
  errors: DraftReading['errors'],
  exitTime: string,
  /** 決済の時刻だけの行（「3/4 10:00 決済」。空なら「決済の時刻 未入力」） */
  exitAt: string,
  pnl: string | null,
  summed: boolean,
  currency: string,
  option?: DraftReading['option'],
): { line3Parts: string[]; line4Parts: string[]; spoken: string[] } {
  const entryTime =
    errors.entryTime !== undefined || draft.entryTime.trim() === ''
      ? DASH
      : timeText(draft.entryTime);
  const exitMissing = exitTime === DASH && errors.exitTime === undefined;
  const line3Parts =
    entryTime === DASH
      ? [exitAt]
      : [`${entryTime} →`, exitMissing ? `${FIELD_LABEL.exitTime} ${SUMMARY_MISSING}` : exitTime];
  const pnlLabel = summed ? '損益（合計）' : '損益';
  // 明細から追加した足の手数料（#263・C82）は保存の本文と同じく手数料に加えた合計で出す（レビュー F1）
  const added = option?.addedFees;
  const feeNum = errors.feeYen !== undefined ? null : parseNum(draft.feeYen.trim() || '0');
  const fee =
    errors.feeYen !== undefined
      ? DASH
      : added !== undefined && added > 0 && feeNum?.ok
        ? formatAmount(Number.parseFloat((feeNum.value + added).toPrecision(15)), currency)
        : numText(draft.feeYen, (n) => formatAmount(n, currency));
  const feeLabel = added !== undefined && added > 0 && feeNum?.ok ? '手数料（合計）' : '手数料';
  // 欄が空なら「未入力」。読めない・誤り・足を編集して使わない値は「—」
  const pnlShown =
    pnl ?? (draft.pnlYen.trim() === '' && errors.pnlYen === undefined ? SUMMARY_MISSING : DASH);
  const say = (t: string) => (t === DASH ? SUMMARY_MISSING : t);
  // 足を編集して明細の損益を本文から外した（欄には値が残る）: 「未入力」と読まず、外した理由を読む（レビュー F2）
  const pnlSpoken =
    pnl === null && option?.legsEdited === true && draft.pnlYen.trim() !== ''
      ? PNL_LEGS_EDITED_SPOKEN
      : say(pnlShown);
  return {
    line3Parts,
    line4Parts: [`${pnlLabel} ${pnlShown} ·`, `${feeLabel} ${fee}`],
    // 時刻は「エントリーの時刻」「決済の時刻」と読む（2 行目の価格の「決済」と聞き分ける。レビュー F3）
    spoken: [
      ...(entryTime === DASH ? [] : [`エントリーの時刻 ${entryTime}`]),
      `決済の時刻 ${say(exitTime)}`,
      `${pnlLabel} ${pnlSpoken}`,
      `${feeLabel} ${say(fee)}`,
    ],
  };
}

/** 明細の損益（読めて誤りが無いときだけ。無い・読めない・足を直して使わないときは出さない = null） */
function pnlText(raw: string, skip: boolean, currency: string): string | null {
  const t = raw.trim();
  if (skip || t === '') return null;
  const p = parseNum(t);
  return p.ok ? formatMoney(p.value, currency) : null;
}

function isEmpty(d: Draft, f: SummaryField): boolean {
  if (f === 'side') return d.side === null;
  return d[f].trim() === '';
}

/** 名指しの文（「未入力: 決済」「読み取れませんでした: 数量」「誤り: イン」）の頭の言葉 */
export const NAMED_LEAD: Readonly<Record<NamedKind, string>> = {
  error: '誤り',
  unread: '読み取れませんでした',
  missing: '未入力',
};

/** 名指しのチップの読み上げの名前（押すと取引の欄のシートがその欄で開く） */
export function namedLabel(n: NamedField): string {
  return `${NAMED_LEAD[n.kind]}: ${n.label}（取引の欄を開く）`;
}

/** タイムゾーンの状態の形（controller の TzState の受ける所だけ） */
export interface TzLike {
  readonly fields: readonly ('exitTime' | 'entryTime')[];
  readonly choice: string | null;
  readonly remembered: boolean;
  readonly gap: string | null;
}

/**
 * タイムゾーンの確かめを出すか（利用者が欄を直していない、印が tz か選んだタイムゾーンで入れた read の欄がある）。
 * choose = 未選択（要約の行に印と ［タイムゾーンを選ぶ］。保存できない）、chosen = 選んだ・覚えで入れた（［タイムゾーンを選ぶ］ だけ）
 */
export function timeZoneNeed(tz: TzLike | undefined, marks: Marks): 'choose' | 'chosen' | null {
  if (!tz) return null;
  const visible = tz.fields.some((f) => marks[f] === 'tz' || marks[f] === 'read');
  if (!visible) return null;
  const pending = tz.fields.some((f) => marks[f] === 'tz');
  return pending ? 'choose' : 'chosen';
}

/** 要約の行の印と、判定の 1 行の理由 */
export const TZ_PENDING = {
  /** 要約の行の印（保存できない理由を状態の言葉で。ボタンと同じ言葉を 2 回出さない。#130 のデザインレビュー a6） */
  mark: '時刻が未確定',
  button: 'タイムゾーンを選ぶ',
  line: 'タイムゾーンが未選択',
} as const;

export type VerdictLine =
  | {
      readonly kind: 'judged';
      readonly grade: Grade;
      readonly r?: number;
      readonly riskPct?: number;
      /**
       * 危ない勝ちの帯の文（反実の 1 行か崩れの文。#227・C59）。あるときは R・リスクの数字を帯に出さない（r・riskPct を持たない）
       */
      readonly caution?: string;
    }
  | { readonly kind: 'status'; readonly text: string };

/**
 * 下の帯の判定の 1 行。読み取り中・チャートの準備中の知らせ → タイムゾーンが未選択 → 誤り・あと n 欄 → 判定（バッジ・R・
 * リスク）。押すと判定のシート（中身は今の判定の枠）
 */
export function verdictLine(
  read: DraftReading,
  errorLabels: readonly string[],
  tzPending: boolean,
): VerdictLine {
  if (read.notice) return { kind: 'status', text: submitStatus(read, errorLabels) };
  if (tzPending) return { kind: 'status', text: TZ_PENDING.line };
  const j = read.preview.judgment;
  if (errorLabels.length > 0 || read.missing.length > 0 || !j) {
    // 欄はそろっているのに判定が出ない（計算できない取引）ときは、数ではなく中立の文（#130 のレビュー N5）
    return { kind: 'status', text: submitStatus(read, errorLabels) || '判定を見る' };
  }
  // 危ない勝ちは R を帯の主役にしない（実際の R は押して開く判定のシートの中に小さく残る。#227）
  const risky = breachView(j, read.preview.r, read.body?.side);
  if (risky) return { kind: 'judged', grade: j.grade, caution: cautionText(risky) };
  return {
    kind: 'judged',
    grade: j.grade,
    ...(read.preview.r === undefined ? {} : { r: read.preview.r }),
    ...(read.preview.riskPct === undefined ? {} : { riskPct: read.preview.riskPct }),
  };
}

/**
 * 読み取りが終わったとき LC へフォーカスを移すか: 読み取り中（preparing / reading）→ 読めた（ready）に移り、フォーカスが
 * どの入力の欄にも無いときだけ（入力中の欄から奪わない。9.4）
 */
export function focusLcAfterRead(
  before: StatementPhaseLike | undefined,
  after: StatementPhaseLike | undefined,
  focus: 'field' | 'none',
): boolean {
  const wasReading = before === 'preparing' || before === 'reading';
  return wasReading && after === 'ready' && focus === 'none';
}

/** 開いているシート（RecordScreen が持つ。View は受けて描くだけ） */
export type RecordSheet =
  | {
      readonly kind: 'fields';
      /**
       * main = 取引の欄、more = ほかの欄（任意。同じシートの次の段）、leg = 足 1 本の欄（#117。同じシートの次の段。
       * 同時に開くのは 1 本。設計書 7.6）
       */
      readonly step: 'main' | 'more' | 'leg';
      /** step = leg のときの足の並びの番号（0 から） */
      readonly leg?: number;
      /** 開いたときにフォーカスする欄（要約の名指しから開いた） */
      readonly focus?: DraftField;
    }
  | { readonly kind: 'tz' }
  | { readonly kind: 'verdict' }
  | { readonly kind: 'chart' }
  /** 保存の後のシート「記録しました」（心理のタグ。#156・設計書 9.4） */
  | { readonly kind: 'emotion' };

/** シートの ID（dialog の id。開いたボタンの aria-controls） */
export const SHEET_ID = {
  fields: 'record-fields-sheet',
  tz: 'record-tz-sheet',
  verdict: 'record-verdict-sheet',
  chart: 'record-chart-sheet',
  emotion: 'record-emotion-sheet',
} as const;

/**
 * 保存の後のシートを開くか（#156 R4・AC-4）: 保存の後（saved）に移ったときだけ = 記録の保存のたびに 1 度。複数行の明細は
 * 途中の行の保存では editing のまま次の行へ進むので開かず、最後の行の後に 1 度だけ。保存の後のまま画面に戻った（借り直した）
 * ときは移りが無いので開かない
 */
export function opensEmotionSheet(before: RecordPhase, after: RecordPhase): boolean {
  return before !== 'saved' && after === 'saved';
}

/**
 * 取引の欄のシートで、名指した欄へフォーカスする要素の id（L / S は Segment の先頭の radio を画面が探す）。表は押した後に直す欄の
 * id（submit-check.ts）と 1 つ（#290）。submit-check.ts が持ち、ここは写すだけ（verdict-notes → submit-check の向きで循環させない）
 */
export { FIELD_INPUT_ID } from './submit-check';

/**
 * 折り返してよい所で分けた 1 行の塊（#212。ui-guidelines 10.3）。画面は塊の間（空白 1 つ）で折り、atom の塊（時間足・
 * 「追加 5 枚」・枠の名前「エントリー時 ·」）は中で折らない。atom でない塊（「時間足を読み取り中…」などの文）は、行より
 * 長いときだけ中で折る。区切りの「·」は前の塊の末尾に付ける（2 段目の要約の行と同じ。#164）
 */
export interface LinePart {
  readonly text: string;
  readonly atom: boolean;
}

const atomPart = (text: string): LinePart => ({ text, atom: true });
const textPart = (text: string): LinePart => ({ text, atom: false });

/** 塊を元の 1 行の文字に戻す（間は空白 1 つ） */
export function joinParts(parts: readonly LinePart[]): string {
  return parts.map((p) => p.text).join(' ');
}

/** チャートの枠の状態（小さな枠の 1 行の入力） */
export interface ChartLike {
  readonly hasChart: boolean;
  readonly preparing: boolean;
  readonly reading: boolean;
  readonly failed: boolean;
  readonly timeframe: string | null;
  readonly suggest: string | null;
  /**
   * 編集の画面の変えた枠の印（「差し替え済み」「追加（未保存）」「削除（未保存）」。ChartPanel の changeMark。#131）。
   * あれば読み取りの途中・案より先に出す（保存で何が変わるかを 2 枠の上で言う）
   */
  readonly change?: string | null;
}

/** 小さなチャートの枠の 2 行目（時間足・読み取り中・読めた値の案）を塊で。時間足は atom（#212） */
export function chartSlotParts(c: ChartLike): readonly LinePart[] {
  if (c.preparing) return [textPart('準備しています…')];
  if (c.change) return [textPart(c.change)];
  if (!c.hasChart) return [textPart(c.failed ? '使えない画像です' : 'チャートを選ぶ')];
  if (c.reading) return [textPart('時間足を読み取り中…')];
  if (c.suggest) return [textPart('チャートからは'), atomPart(c.suggest)];
  return [c.timeframe ? atomPart(c.timeframe) : textPart('時間足 指定なし')];
}

/** 小さなチャートの枠の 2 行目（時間足・読み取り中・読めた値の案） */
export function chartSlotLine(c: ChartLike): string {
  return joinParts(chartSlotParts(c));
}

/** 小さなチャートの枠の id（シートの中の今の枠 `record-chart-<slot>` とは別。編集の画面は接頭辞 edit。#131） */
export const miniChartId = (slot: AnySlot, prefix = 'record') => `${prefix}-mini-${slot}`;
/** 記録する画面の段: input = 1 段目「スクショを入れる」、review = 2 段目「振り返る」（2026-11-21。K17） */
export type RecordStage = 'input' | 'review';

/** 今の段（controller が持つ。省けば振り返る段 = 状態だけを描くテスト） */
export function stageOf(s: { readonly stage?: RecordStage | undefined }): RecordStage {
  return s.stage ?? 'review';
}

/**
 * 2 段目の戻るの層の id（#327）。AI に聞くから札で進むときに会話の段と一緒に残す（#323 の park の keep）ので、会話の側からも参照する
 */
export const RECORD_STAGE_LAYER = 'record~stage';

/** 入力中の段（読み込み・保存中・保存の後・失敗は null = 段の戻るの層を持たない。#327） */
export function editingStageOf(s: {
  readonly phase: string;
  readonly stage?: RecordStage | undefined;
}): RecordStage | null {
  return s.phase === 'editing' ? stageOf(s) : null;
}

/**
 * 2 段目の戻るの層を持つか（#327・ui-guidelines 9.4・9.7 の 4・設計書 K17）。1 段目から 2 段目へ進んだ（明細を選ぶ・貼る・
 * ［振り返りへ進む］・［明細なしで手入力］）ときだけ層を 1 段積み、戻る = 上の帯の ［スクショ］ = 1 段目へ。開いたときに 2 段目
 * （書きかけを借り直した）・保存に失敗して 2 段目へ戻ったときは積まない（戻るは今のまま書きかけを残して離れる）。1 段目へ
 * 戻った・［記録する］ を押した（保存中・保存の後）・読み込み中は外す。before / after は前と今の入力中の段（editingStageOf）。
 * hold: 押した操作の中で先に積んだ層（予約）を、2 段目でない間も保つ（明細を選ぶ画面が開いている・まとめて読んでいる = 1 段目、
 * 保存中・保存の後の心理のシートを閉じるまで = 入力中でない）。選ぶ（change）・保存の応答は操作の外になりうる（Chrome の操作の
 * 一時的な有効は約 5 秒）ので、押した瞬間に積んでおく。開け閉めは record-stage-layer.ts
 */
export function stageLayerNext(
  layered: boolean,
  before: RecordStage | null,
  after: RecordStage | null,
  hold = false,
): boolean {
  if (after === 'review') return before === 'input' ? true : layered;
  return layered && hold;
}

/**
 * 2 段目の明細の行の状態: 読み取り中 / 要約 / やり直し（失敗・キャンセルで取引の値が無い。選ぶ枠は 1 段目だけなので、
 * 理由と ［スクショを選ぶ］・［手入力で続ける］ を出す。要約を通らずに記録できる経路は作らない = 7.5）
 */
export type StatementRow = 'reading' | 'summary' | 'retry';

export function statementRow(s: Parameters<typeof statementArea>[0]): StatementRow {
  const a = statementArea(s);
  return a === 'pick' ? 'retry' : a;
}

/** 1 段目の明細の枠: 空（絵と ［スクショを選ぶ］）か、入った（実物の写しと状態の文と ［スクショを変更］） */
export type Stage1Statement =
  | { readonly kind: 'empty' }
  | { readonly kind: 'filled'; readonly text: string };

export function stage1Statement(
  st:
    | {
        readonly phase: StatementPhaseLike;
        readonly rows: { readonly length: number };
        /** 応答の行（オプションの足をポジションにまとめる前。#118）。省けば rows */
        readonly raw?: { readonly length: number } | undefined;
      }
    | undefined,
): Stage1Statement {
  if (!st || st.phase === 'done' || st.phase === 'failed') return { kind: 'empty' };
  if (st.phase === 'preparing' || st.phase === 'reading')
    return { kind: 'filled', text: '読み取り中…' };
  const n = st.raw?.length ?? st.rows.length;
  // オプションのポジションにまとめた明細は「件」で数える（2 段目の「1 / 2 件目」と揃える。#118 のデザインレビュー 6）
  if (st.raw !== undefined && st.raw.length !== st.rows.length) {
    return { kind: 'filled', text: `${st.rows.length} 件（明細の ${n} 行）を読み取りました` };
  }
  return {
    kind: 'filled',
    text: n >= 2 ? `${n} 行を読み取りました` : '読み取りました',
  };
}

/**
 * 今の件がオプションのポジションの明細か（#288・C84）: 明細が読めていて、今の件が明細から足を読んだまとまり（unitRow の合成の
 * 行 = legs を持つ）。1 段目の ［明細を追加］ と、まとめて選んだ 2 枚目からを足に追加するかを決める
 */
export function optionStatement(
  st:
    | {
        readonly phase: StatementPhaseLike;
        readonly index: number;
        readonly rows: readonly { readonly legs?: readonly unknown[] | undefined }[];
      }
    | undefined,
): boolean {
  return st?.phase === 'ready' && st.rows[st.index]?.legs !== undefined;
}

/** 1 段目で読み取りの途中か（［読み取りをキャンセル］ を出す。読み取り中に 1 段目へ戻ってもやめられる。2 段化のレビュー指摘 2） */
export function stage1Reading(st: { readonly phase: StatementPhaseLike } | undefined): boolean {
  return st?.phase === 'preparing' || st?.phase === 'reading';
}

/**
 * 1 段目の下に ［振り返りへ進む］ を出すか（2 段目に見せる要約があるとき・2 段目で手で入れたものがあるとき。無ければ
 * ［明細なしで手入力］）。2 段目で LC・崩れの一言・足を入れてから ［スクショ］ で 1 段目へ来たら、読み取りが失敗・キャンセル
 * でも、オプションのポジションで L / S・イン・決済が空でも、続きへ戻れる（2026-11-29 のオーナーの指摘）
 */
export function showProceed(
  s: Parameters<typeof statementArea>[0] & {
    readonly draft?:
      | Pick<Draft, 'side' | 'entryPrice' | 'exitPrice' | 'lc' | 'brokenCondition' | 'legs'>
      | undefined;
  },
): boolean {
  if (statementArea(s) !== 'pick') return true;
  const d = s.draft;
  return (
    d !== undefined && (d.lc.trim() !== '' || d.brokenCondition.trim() !== '' || d.legs.length > 0)
  );
}

/**
 * 2 段目の明細の行の状態の文（#166。設計書 7.5・ui-guidelines 9.4 の状態 2）: 読み取り中 → 「読み取り中…」、読めた → 完了の文
 * （前半は 1 段目の明細の枠と同じ件数の言い方。要約が名指す欄が 1 つ以上なら「 · 入力が必要な欄 n」）、キャンセル →
 * 「読み取りをキャンセルしました」、明細の知らせ（「1 / 2 行目を記録しました。次の行（2 / 2）です」・スキップ・ポジションを
 * 分けた / まとめた）→ その文（kind = notice。#180: 完了の文と同じ名前の上の 1 行・同じ読み上げの領域に寄せる）、ほか
 * （失敗 = 決まった文言の警告・手入力）→ null。完了の文は読めた最初の行で知らせが無い間だけ（R4・R5。次の行へ進んだら
 * 知らせに替わる）。名指す欄の数は今の要約から数える（欄を埋めると減り、0 で後ろが外れる）
 */
export type StatementStatus = {
  readonly kind: 'reading' | 'done' | 'cancelled' | 'notice';
  readonly text: string;
  /** 完了の文の「入力が必要な欄」の数（kind = done のとき。1 以上なら印をチェックでなく中立の「!」にする。#166 のデザインレビュー 2） */
  readonly need?: number;
} | null;

/**
 * 知らせの文を「。」の後ろで文ごとに分ける（#180。画面は文の中で折らず文の間で折る = 「次の行（2 / 2）です」を「（2 /」で
 * 切らない）。つなげると元の文に戻る
 */
export function sentencesOf(text: string): readonly string[] {
  // 後読みの正規表現を使わない（対象の外の古い Safari で画面のスクリプト全体が構文の誤りになる。#180 のコードレビュー 3）
  const out: string[] = [];
  let from = 0;
  for (let i = text.indexOf('。'); i >= 0; i = text.indexOf('。', from)) {
    out.push(text.slice(from, i + 1));
    from = i + 1;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

export const READ_CANCELLED = '読み取りをキャンセルしました';
/** 別の明細の読み直しの途中の文（#184。キャンセル・失敗で前の明細に戻る） */
export const REREADING = '別の明細を読み取り中…';
/** 読み直しの途中の ［キャンセル］ の読み上げ（#184） */
export const REREAD_CANCEL_LABEL = '読み取りをキャンセルして前の明細に戻す';

/**
 * 読み直しが失敗して前の明細に戻したときの文（#184 R6・デザインレビュー 1）: 決まった失敗の文言の 1 文目（何が起きたか）+
 * 「前の明細に戻しました。」。「手入力してください。」など次にすることの文は付けない（目の前に前の明細の値がある）
 */
export function revertedMessage(message: string): string {
  const i = message.indexOf('。');
  const head = i < 0 ? message : message.slice(0, i + 1);
  return `${head}${REVERTED_TAIL}`;
}
export const REVERTED_TAIL = '前の明細に戻しました。';

export function statementStatus(
  st:
    | (Parameters<typeof stage1Statement>[0] & {
        readonly index: number;
        readonly notice: string | null;
        /**
         * 別の明細の読み直しをやめて、この明細に戻した（#184 R6）。キャンセル → キャンセルの文、失敗 → null（決まった文言の
         * 警告を別に出す）
         */
        readonly reverted?: { readonly kind: 'failed' | 'cancelled' } | undefined;
        /** 別の明細の読み直しの途中（#184） */
        readonly rereading?: true | undefined;
        /** まとめて読んだ後の枚数（#299・C87。あれば読み取りの文の代わりに完了の 1 行） */
        readonly summary?: BatchSummary | undefined;
      })
    | undefined,
  named: number,
  /** 読み取り中に ［キャンセル］ を押した（controller の readCancelled） */
  cancelled = false,
  /**
   * 今の足（オプションのポジションのとき）。完了の 1 行の「足 N 本」と「明細 N 枚」は今の足から数える（［元に戻す］・足の削除・
   * まとめて読んだ後の 1 枚の ［明細を追加］ / ［明細から追加］ の後もずれない。#299 のレビュー B1・R1）
   */
  legs: readonly LegDraft[] | null = null,
): StatementStatus {
  if (!st) return cancelled ? { kind: 'cancelled', text: READ_CANCELLED } : null;
  if (st.phase === 'preparing' || st.phase === 'reading')
    return { kind: 'reading', text: st.rereading ? REREADING : '読み取り中…' };
  if (st.reverted) {
    return st.reverted.kind === 'cancelled' ? { kind: 'cancelled', text: READ_CANCELLED } : null;
  }
  if (st.phase !== 'ready') return null;
  if (st.notice !== null) return { kind: 'notice', text: st.notice };
  if (st.index !== 0) return null;
  const s1 = stage1Statement(st);
  if (s1.kind !== 'filled') return null;
  const text = st.summary ? batchDoneText(batchNow(st.summary, legs)) : s1.text;
  return {
    kind: 'done',
    text: named > 0 ? `${text} · 入力が必要な欄 ${named}` : text,
    need: named,
  };
}

/**
 * まとめて読んだ後の枚数を今の足で数え直す（#299 のレビュー B1・R1）。明細の枚数 = 1 枚目 + 今の足にある足した明細の通し番号の数
 * （後から 1 枚で足した明細も数え、足をすべて消した明細は数えない）。オプションのポジションでなければ読んだときの枚数のまま
 */
function batchNow(
  summary: BatchSummary,
  legs: readonly LegDraft[] | null,
): BatchSummary & { readonly legs: number | null } {
  if (legs === null) return { ...summary, legs: null };
  const sheets = new Set(legs.flatMap((l) => (l.read?.sheet !== undefined ? [l.read.sheet] : [])));
  return { ...summary, statements: 1 + sheets.size, legs: legs.length };
}

/**
 * 明細の行の 1 回だけの動き（#166 R3）: 読み取り中から読めた・失敗したへ移ったときだけ true。キャンセル（利用者が押した）・
 * ほかの移りは false
 */
export function readFinished(
  before: StatementPhaseLike | undefined,
  after: StatementPhaseLike | undefined,
): boolean {
  const wasReading = before === 'preparing' || before === 'reading';
  return wasReading && (after === 'ready' || after === 'failed');
}

/** 取引の欄のシートの題（記録する画面・編集の画面。#280・設計書 C83 で「取引の欄」から名詞「取引」に） */
export const FIELDS_SHEET_TITLE = '取引';
