// 記録する画面の通信と状態（Issue #13 契約 R-3）。DOM を持たず、画面（pages/Record.tsx）は購読して描くだけ。
// - 開いたら取引・銘柄・口座を並行に読み、既定（最後に記録した取引の銘柄・数量・口座、決済の時刻 = 開いた時刻）を入れる
//   （AC-9・#47 R4）
// - 口座（#47）: 口座が 2 つ以上なら下書きの口座で資金・許容リスクを決める（本文にも入れる）。その場で足す（名前 + 資金の
//   2 欄。POST /api/accounts）と、足した口座を一覧に足して選ぶ。ほかの欄・明細・チャートは触らない。送っている間は
//   保存しない（帯の文「口座を足しています」）
// - 保存は 1 回押して 1 件（実行中は同じ Promise を返す。AC-10）。銘柄は一覧に同じ名前（nameKey）があればその ID、
//   無ければ名前だけで足す（既定は API が埋める。C21）。409 なら一覧を取り直して照合する
// - 失敗は決まった文言だけを状態に置く（応答の本文・例外の文字列を持たない = 画面に反射しない）。
//   401・ログインしていない = ログインが切れた / 時間切れ・通信の失敗 = つながらない / ほか = 保存できなかった
// - 要求には時間の上限を置く。保存の要求が時間切れ・通信の失敗になったときは、API に届いて保存された可能性がある。
//   API に冪等のための ID は無いので、次に押したときはまず取引の一覧を読み、同じ本文の取引があれば
//   それを保存した取引として扱い、送り直さない（二重に保存しない）
// - 下書き・取引の値は記憶の中だけ。Web Storage・IndexedDB に触れない（AC-11）。画面を離れても、入力があれば殻の
//   書きかけの置き場（drafts.ts。#75）がこの controller ごと同じタブの記憶に残す
// - 決済明細の読み取り（#15）: readImage で画像を描き直して（差し込まれた prepare。DOM はここに来ない）
//   POST /api/statement-reads に送り、応答の行を下書きに流し込む（statement-fill.ts）。読み取り中も入力でき、
//   保存の門（gateReading）で読み取り中・時間帯の未確認は保存しない。新しい読み取り・やめた・画面を離れた（dispose）は
//   世代を進めて要求を止め、古い応答は捨てる。画像のプレビューは保存の後・やめた・離れたで close して参照を捨てる。
//   画像・読み取りの値も記憶の中だけ（端末の保存先・URL・履歴に書かない）
// - 根拠の足のチャート（#12）: setChart で枠ごとに画像を描き直してプレビューを出すだけ（送らない）。[記録する] で
//   取引と一緒に 1 要求（multipart。時間の上限 30 秒）で送る。描き直し中は保存しない。差し替え・外すとその枠の時間足は
//   空に戻る（選び直し）。保存の後・明細の次の行・画面を離れたらプレビューを close して捨てる。保存の失敗では残す。
//   チャートの画像も記憶の中だけ
// - チャートの時間足の読み取り（#27）: 枠の画像が使えるようになったら追加の操作なしで POST /api/chart-reads に送り、
//   枠の時間足が空で利用者が触っていなければ読んだ値で埋めて印を付ける（chart-read.ts）。利用者が違う値を選んでいれば
//   上書きせず「チャートからは … と読めました」と 1 タップで直せる案を出す。AI の読み取りは 1 つずつ送る（明細が先、
//   チャートはその後に枠の順。同時の予約と CPU の取り合いを減らす。ADR-0015）。読み取り中も [記録する] は押せ、
//   記録した時点で終わっていない読み取りは止めて結果を捨てる（時間足は任意の欄）。差し替え・外す・離れたでも止める。
//   失敗は決まった文言で知らせ、欄は空のまま
// - 読み取りの準備（#65・#99 の続き）: warmRead なら、開いたとき・明細の読み取りが API に届いた後（先立ては 1 回で
//   捨てるので次の 1 枚のために立て直す）・画面に戻ったとき（refreshWarm。前に送ってから WARM_REFRESH_MS 以上）に
//   POST /api/statement-reads/prepare を送る。重ねて送らない（読み取りの後に送っている間だったら、終わってから 1 回
//   だけ送り直す）。AI を呼ばず、失敗は画面に出さない。離れた（dispose）後は送らない。書きかけを残して画面の外に
//   いる間（setOnScreen(false)。#75）も送らず、そのあいだに送り直せなかった分は戻ったとき（refreshWarm）に間を置かず送る

import { yearMonthOf } from '../../../core/instrument-guess';
import {
  type AccountRecord,
  accountIdOf,
  type InstrumentBody,
  type InstrumentRecord,
  type StoredTrade,
  type TradeRecord,
} from '../../../core/record';
import type { Timeframe } from '../../../core/trade';
import {
  ACCOUNT_ADDING,
  ACCOUNT_MSG,
  type AccountField,
  type AccountReading,
  accountNameOf,
  defaultAccountId,
  EMPTY_NEW_ACCOUNT,
  type NewAccountDraft,
  readNewAccountDraft,
  sortAccounts,
} from './accounts';
import {
  BATCH_RESULT,
  BATCH_SAVE_NOTICE,
  type BatchRow,
  type BatchState,
  type BatchSummary,
  type BatchWait,
  batchLegsNotice,
  chartDoneText,
  type LegSheetOutcome,
  statementDoneText,
  statementFailText,
} from './batch-read';
import { type BatchRunner, createBatchRunner, STOPPED } from './batch-runner';
import { planPicks, swapTargetOf } from './bulk-pick';
import { chartFillTargets, placeable, readChartBatch, splitByCapacity } from './chart-batch';
import { CHART_READ_MSG } from './chart-read';
import {
  CHART_MSG,
  type ChartPhase,
  type ChartSlots,
  type ChartSlotsChange,
  type ChartState,
  type ChartsState,
  createChartSlots,
} from './chart-slots';
import {
  type AnySlot,
  CHART_TIMEFRAME_FIELD,
  type ChartSlot,
  chartSaveTimeoutMs,
  EXTRA_FULL,
  EXTRA_SLOTS,
  type ExtraEntry,
  type ExtraSlot,
  extraNoteErrors,
  extraNoteTooLong,
  extrasBody,
  tradeFormData,
} from './charts';
import { accountCurrencyIn } from './currency';
import { floorToMinute, toLocalInput } from './datetime';
import { formatPlain } from './format';
import { nameKey as nameKeyOf } from './instrument-name';
import { resolveInstrument as resolveInstrumentId } from './instrument-resolve';
import { fromAddedStatement, fromMainStatement, MAX_LEGS } from './legs-form';
import {
  type ChartFetch,
  fatalRead,
  fetchChartRead,
  fetchStatementRead,
  type StatementFetch,
  type Upload,
} from './read-fetch';
import {
  applyDraft,
  applyFxRule,
  type Draft,
  type DraftAction,
  type DraftContext,
  type DraftField,
  type DraftReading,
  EMPTY_DRAFT,
  type FxPair,
  fxPairOf,
  listedInstrumentOf,
  readDraft,
  type Summary,
  summarize,
} from './record-form';
import { optionStatement, type RecordStage } from './record-screen';
import {
  type ApiFn,
  AUTH_EXPIRED,
  createRequest,
  Failed,
  type FailureKind,
  getJson,
  JSON_HEADERS,
  kindOf,
  REQUEST_TIMEOUT_MS,
} from './request';
import {
  learnedAccountId,
  pnlFillOf,
  profilePath,
  type StatementProfile,
  suggestedAccount,
} from './statement-account';
import {
  ADD_LEGS_MSG,
  failedText,
  type LegAddPlace,
  type LegAddState,
  pickAddRows,
  planAddLegs,
  pointAfterAdd,
  pointFields,
  positionUnderlying,
  repointLegs,
  undoAddPatch,
} from './statement-add-legs';
import {
  type FieldMark,
  type Filled,
  fillFromRow,
  gateReading,
  type Marks,
  markEdited,
  parseReadResponse,
  READ_FIELDS,
  READ_MSG,
  type ReadResult,
  type ReadRow,
  readFailureOf,
  refillMoney,
  rowLabel,
} from './statement-fill';
import type { PrepareResult, PreviewHandle } from './statement-image';
import {
  gatePosition,
  hasPositions,
  initialUnits,
  legsWithZone,
  mergeNext,
  nextPositionIndex,
  optionInstrumentName,
  splitUnit,
  syncExpiry,
  type Unit,
  unitLegs,
  unitRows,
} from './statement-positions';
import { type KeptAnswer, restoreStatement, stripStatement } from './statement-remove';
import {
  createSheetPreviews,
  type SheetPreview,
  sheetRemovedNotice,
  withoutSheet,
} from './statement-shots';
import {
  applyZone,
  isOtherZone,
  type TzField,
  type TzId,
  tzFieldsOf,
  unapplyZone,
} from './statement-tz';
import { DELIVERED_LIMIT, tradesPath } from './trade-pages';
import { CHART_PREPARING } from './verdict-notes';

export type { ApiFn, FailureKind, LegAddState };
export { AUTH_EXPIRED, REQUEST_TIMEOUT_MS };

export const LOAD_FAILED =
  '記録の準備ができませんでした。通信状況を確認して、再読み込みしてください。';
export const SAVE_FAILED =
  '保存できませんでした。入力内容は残っています。もう一度 [記録する] を押してください。';
export const NETWORK_FAILED =
  '通信できませんでした。入力内容は残っています。もう一度 [記録する] を押してください（二重には保存されません）。';

/** 読み取りの要求の時間の上限（API の締め切り 20 秒 + 後始末 約 5 秒 + 余裕。R3） */
export const READ_TIMEOUT_MS = 30_000;
export const READ_PATH = '/api/statement-reads';
/** 読み取りの準備（#65）: 開いたときに 1 回送り、API が明細の読み取りの CLI を先に立てる。応答は使わない */
export const READ_PREPARE_PATH = '/api/statement-reads/prepare';
/** 準備の要求の時間の上限（API が待つ上限 = 立ち上がり 20 秒 + 静まり 5 秒（#99）より長く、Cloud Run・gunicorn の 60 秒より短い） */
export const READ_PREPARE_TIMEOUT_MS = 30_000;
/**
 * 画面に戻ったときに準備を送り直す間隔（#99 の続き）。API の先立ては作ってから 10 分で捨てられ、インスタンスも
 * 使われなければ止まる。生きている先立てがあれば API はすぐ返す（AI を呼ばない）ので、短く取ってタブの行き来だけを間引く
 */
export const WARM_REFRESH_MS = 60_000;

/** 明細の読み取りの応答が AI へ送った後のものか（200 と、503 を除く 5xx。#99 の続き） */
export function sentToAi(status: number): boolean {
  return status === 200 || (status >= 500 && status !== 503);
}

/**
 * 画面に戻った（見えるようになった）ときに onVisible を呼ぶつなぎ（#99 の続き）。target は document、
 * isVisible は document.visibilityState === 'visible'。返す関数で外す（画面を離れたとき）
 */
export function watchVisible(
  target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  isVisible: () => boolean,
  onVisible: () => void,
): () => void {
  const fn = () => {
    if (isVisible()) onVisible();
  };
  target.addEventListener('visibilitychange', fn);
  return () => target.removeEventListener('visibilitychange', fn);
}
export const ROWS_DONE = '明細のすべての行を確認しました';
/** 「行目」か「件目」（オプションのポジションを含む明細は取引とポジションを合わせて数える。#118） */
type RowUnit = '行目' | '件目';
const nextWord = (unit: RowUnit) => (unit === '件目' ? '取引' : '行');
export const rowSaved = (index: number, total: number, unit: RowUnit = '行目') =>
  `${rowLabel(index, total, unit)}を記録しました。次の${nextWord(unit)}（${index + 2} / ${total}）です`;
export const rowSkipped = (index: number, total: number, unit: RowUnit = '行目') =>
  `${rowLabel(index, total, unit)}をスキップしました。次の${nextWord(unit)}（${index + 2} / ${total}）です`;
/** [別のポジションにする]・［このポジションに入れる］ の後の知らせ（#118） */
export const POSITION_SPLIT = (next: number, total: number) =>
  `足を別のポジションにしました。次の取引（${next} / ${total}）で記録します`;
export const POSITION_MERGED = (legs: number) => `次のポジションの足 ${legs} 本を入れました`;

/** 明細の行の数え方 */
export function rowUnitOf(st: Pick<StatementState, 'rows'>): RowUnit {
  return hasPositions(st.rows) ? '件目' : '行目';
}
/** チャートつきの保存の時間の上限（画像 2 枚で約 1 MB を送る） */
export const CHART_SAVE_TIMEOUT_MS = 30_000;
export type { ChartPhase, ChartState, ChartsState };
export { CHART_MSG, CHART_PREPARING, EXTRA_FULL };
/** 前の保存が届いたか分からない間は枠を変えない（次の [記録する] は届いた取引を探すので、変えた枠が送られない） */
export const CHART_LOCKED =
  '前回の記録が保存されたか確認できていません。チャートを変更する前に、もう一度 [記録する] を押してください。';
/** その場で足す口座の失敗（足す欄の中の知らせ。欄の値は残る。U8） */
export const ACCOUNT_ADD_FAILED = '口座を追加できませんでした。もう一度 [追加] を押してください。';
export const ACCOUNT_ADD_NETWORK_FAILED =
  '通信できませんでした。もう一度 [追加] を押してください（二重には追加されません）。';
export { ACCOUNT_ADDING };
export const READ_BLOCKED = {
  notReady: '記録の準備ができてから、もう一度貼り付けてください。',
  saving: '記録しています。終わってから、もう一度貼り付けてください。',
} as const;

export type RecordPhase = 'loading' | 'loadFailed' | 'editing' | 'saving' | 'saved';

/** 明細の読み取りの段階: 描き直し中 / 読み取り中 / 行を確かめている / 失敗 / 行を最後まで見た */
export type StatementPhase = 'preparing' | 'reading' | 'ready' | 'failed' | 'done';

export interface StatementState {
  readonly phase: StatementPhase;
  /**
   * 記録する単位の行（phase = ready のとき 1 行以上）。先物の行は応答の行のまま、オプションの行はポジションのまとまりごとの
   * 合成の行（statement-positions.ts の unitRow。#118）
   */
  readonly rows: readonly ReadRow[];
  /** 応答の行そのもの（#118。まとめ直しに使う。phase = ready のとき） */
  readonly raw?: readonly ReadRow[];
  /** まとまり（応答の行の番号の並び。rows と同じ並び。#118） */
  readonly units?: readonly Unit[];
  /** 今の行の番号（0 から） */
  readonly index: number;
  /** 欄の印 */
  readonly marks: Marks;
  /** 失敗の決まった文言（phase = failed のとき。ログインが切れたときは null で、error に出す） */
  readonly message: string | null;
  /** 知らせ（「1 / 3 行目を記録しました」など） */
  readonly notice: string | null;
  /** 送るものと同じ画像のプレビュー（記憶の中だけ） */
  readonly preview: PreviewHandle | null;
  /**
   * 覚えの無い明細で、本人がまだ口座を選んでいない（口座の欄の下に「この明細の口座を選んでください。次から自動で
   * 選びます」。#66 デザイン 1）。本人が口座を選ぶ・追加すると false
   */
  readonly firstTime?: boolean;
  /** 明細に時間帯の書かれていない時刻があった（#58 の後半）。無ければ省く */
  readonly tz?: TzState;
  /**
   * 別の明細の読み直しが失敗・キャンセルで終わり、この明細（選ぶ前の明細）に戻した（#184 R6）。失敗は決まった文言。次の読み取り・
   * 削除・次の行で外す
   */
  readonly reverted?: StatementReverted;
  /** 別の明細の読み直しの途中（キャンセル・失敗で前の明細に戻る。#184。読み取り中の文を「別の明細を読み取り中…」に） */
  readonly rereading?: true;
  /** まとめて読んだ後の枚数（完了の 1 行「明細 2 枚・チャート 1 枚を読み取りました · 足 3 本」。足は今の足から数える。#299） */
  readonly summary?: BatchSummary;
}

/** 読み直しをやめて前の明細に戻した理由（#184 R6） */
export type StatementReverted =
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'cancelled' };

/** 時間帯の確かめ（#58 の後半・statement-tz.ts） */
export interface TzState {
  /** この行で時間帯が書かれていなかった欄 */
  readonly fields: readonly TzField[];
  /** 選んだ（覚えた）時間帯。まだ選んでいなければ null */
  readonly choice: TzId | null;
  /**
   * 覚えた時間帯（またはこの明細の前の行で選んだ時間帯）で最初から入れた。gap があるときは入れておらず、その時間帯では
   * 存在しない時刻だったことを示す
   */
  readonly remembered: boolean;
  /** [ほかのタイムゾーン…] を開いている */
  readonly otherOpen: boolean;
  /** その時間帯に無い時刻だった（夏時間の切り替え）。理由の 1 行に出す */
  readonly gap: TzId | null;
}

/**
 * 明細の状態の写し（#184。削除の ［元に戻す］ と読み直しの戻り先）: 直前の下書き・明細から来たものを取り除いた下書き・明細
 * （画像ごと）・明細ごとの記憶。記憶の中だけ
 */
interface StatementSnap {
  readonly before: Draft;
  readonly stripped: Draft;
  readonly statement: StatementState;
  readonly touched: ReadonlySet<DraftField>;
  readonly profile: StatementProfile | null;
  readonly accountTouched: boolean;
  readonly learnedInStatement: boolean;
  readonly statementSaved: StoredTrade[];
  readonly statementZone: TzId | null;
  readonly fxBasis: FxPair | null;
  readonly autoAccount: { readonly from: string; readonly to: string } | null;
}

/** 端末に覚えた時間帯（画面が zone-memory.ts で作る。テストは偽物。書くのは時間帯の ID だけ） */
export interface ZoneMemory {
  read(): TzId | null;
  write(id: TzId): void;
}

export interface SavedView {
  readonly trade: StoredTrade;
  readonly instrumentName: string;
  readonly summary: Summary;
  /** 保存した取引の口座の名前と、保存したときの口座の数（「口座 A に記録しました」。U11） */
  readonly accountName: string;
  readonly accountCount: number;
  /** 明細の特徴を覚えた（覚えが無かった・覚えと違う口座で記録した。口座 2 つ以上のときだけ。#66 デザイン 5） */
  readonly learned?: boolean;
  /**
   * 保存の後のシートで心理を付ける取引（#156 R4。1 件の記録なら [trade]、複数行の明細なら同じ明細から保存した行すべて。
   * 保存の順）。controller は常に入れる（任意なのは、手で組む SavedView の形を変えないため。無ければ [trade]）
   */
  readonly trades?: readonly StoredTrade[];
}

/** その場で足す口座の欄（開いている間だけ。#47 B5・U5〜U9） */
export interface AddAccountState {
  readonly draft: NewAccountDraft;
  /** 欄の誤り（名前が空の誤りは [足す] を押した後だけ） */
  readonly errors: AccountReading<unknown>['errors'];
  readonly saving: boolean;
  /** 通信の失敗の文言（欄の中の知らせ） */
  readonly message: string | null;
  /** ログインが切れた */
  readonly auth?: true;
}

export interface RecordState {
  readonly phase: RecordPhase;
  readonly draft: Draft;
  readonly instruments: readonly InstrumentRecord[];
  /** 口座（名前の順。#47） */
  readonly accounts: readonly AccountRecord[];
  /** その場で足す口座の欄（開いているときだけ） */
  readonly addAccount?: AddAccountState;
  /** 今の下書きの読み取り（誤り・足りない欄・プレビュー） */
  readonly read: DraftReading;
  /** 読み込み・保存の失敗の文言（決まった文言だけ） */
  readonly error: string | null;
  /** 失敗の種類（ログインし直す案内を出すか） */
  readonly errorKind?: FailureKind;
  /** 保存した取引とその判定（phase = saved のとき） */
  readonly saved?: SavedView;
  /** 決済明細の読み取り（貼った・選んだとき。#15） */
  readonly statement?: StatementState;
  /** 読み込み中・保存中などで画像を受けられなかったときの知らせ（黙って捨てない） */
  readonly readBlocked?: string | null;
  /** 根拠の足のチャートの枠（貼った・選んだ枠だけ。#12。付属の x1〜x5 は #89） */
  readonly charts?: ChartsState;
  /** 付属のチャートの行（追加した順。#89） */
  readonly extras?: readonly ExtraEntry[];
  /** 枠を変えられなかった知らせ（前の保存が届いたか分からない間。黙って捨てない） */
  readonly chartBlocked?: string | null;
  /**
   * 空の下書きに戻したときの下書き（開いたとき・次の取引・最後の行のスキップ）。これと違えば「入力がある」（#75 R0。
   * draft-status.ts）
   */
  readonly baseline?: Draft;
  /**
   * ［明細なしで手入力］ を押した（#130。明細の場所を要約の状態にする。次の取引・最後の行のスキップで戻す）。書きかけの
   * 判定（draft-status.ts）には数えない（押しただけでは入力ではない）
   */
  readonly manual?: boolean;
  /**
   * 段（2026-11-21。設計書 K17）: input = 1 段目「スクショを入れる」、review = 2 段目「振り返る」。開いたとき・次の取引・最後の
   * 行のスキップは input、明細を選ぶ（読み取りを待たない。C23）・［明細なしで手入力］ は review。書きかけと一緒に預かるので、
   * 戻ったときも同じ段。書きかけの判定には数えない
   */
  readonly stage?: RecordStage;
  /**
   * 読み取り中に ［キャンセル］ を押した（2 段目の明細の行に「読み取りをキャンセルしました」。#166 R1）。次の読み取り・
   * ［明細なしで手入力］・保存・次の取引で false に戻す
   */
  readonly readCancelled?: boolean;
  /**
   * 読み取った明細を削除した直後で、［元に戻す］ が押せる（1 段目の明細の枠の 1 行「明細を削除しました」。#184 R3・R4）。
   * 次の明細を選ぶ・記録する・✕・画面を離れると false
   */
  readonly statementRemoved?: boolean;
  /**
   * まとめて選んだチャートがまだ入っている枠（選んだ順。#232・C67）。まとめて選んだ明細と組になっていて、明細が「明細として
   * 読めない」ときに入れ替えの相手を選ぶ（bulk-pick.ts の swapTargetOf）。本人の選び直し・削除・手入力・入れ替えで空に戻す
   */
  readonly bulkSlots?: readonly AnySlot[];
  /** まとめて選んだ画像のうち、枠が足りずに入れなかった枚数（2 段目の 1 行。#232。0 = 出さない） */
  readonly bulkDropped?: number;
  /**
   * ［明細から足す］ の状態（#260・C73。取引の欄のシートの足の一覧の中の 1 行）。読み取り中・結果の知らせ・［元に戻す］ を
   * 押せるか。次の足の操作・シートを閉じる・記録する・次の行で消す
   */
  readonly legAdd?: LegAddState;
  /** まとめて読んでいる間の進み具合のシート（#299・C87。開いている間だけ） */
  readonly batch?: BatchState;
  /**
   * チャートの枠で複数枚を選んで、枠が足りずに入れなかった枚数（#301。チャートの場所の 1 行。0 = 出さない）。次のチャートの
   * 操作・次の取引で 0
   */
  readonly chartDropped?: number;
  /** チャートの枠で複数枚を選んで、上限・ログイン切れで読まずに入れなかった枚数（#301 のレビュー N4。消え方は chartDropped と同じ） */
  readonly chartUnread?: number;
  /**
   * 足に追加した 2 枚目からの明細の画像（#339。記憶の中だけ。見せるのは足が残っている明細だけ = statement-shots.ts の
   * statementShots）。次の行・空の下書き・次の取引・離れたら捨てる
   */
  readonly sheetPreviews?: readonly SheetPreview[];
}

/** AI の入力の案の ［元に戻す］ の戻し先（欄の値・明細の印・触った印・窓・滑りの答え。#306 のレビュー B2） */
export interface FillMemo {
  readonly draft: Partial<Draft>;
  readonly marks: Partial<Record<DraftField, FieldMark | undefined>> | null;
  readonly touched: readonly DraftField[];
  readonly manualTouched: readonly DraftField[];
  readonly gapSlip: Draft['gapSlip'];
}

export interface RecordController {
  getState(): RecordState;
  /** 購読（すぐに今の状態を 1 回知らせる）。やめる関数を返す */
  subscribe(fn: (s: RecordState) => void): () => void;
  load(): Promise<void>;
  update(action: DraftAction): void;
  /**
   * 更新したら下書きがどう読まれるか（下書きは変えない。AI の入力の案を押した時点で欄の検査を通るかを見る。#306）。
   * 欄の誤り・足りない欄は readDraft のまま（保存の門の知らせは足さない）
   */
  readAfter(action: DraftAction): DraftReading;
  /** 下書きの鍵（取引・明細の行・世代。AI の入力の案を作った下書きと今の下書きが同じか。#306 のレビュー B1） */
  draftKey(): string;
  /** 欄の値・印・触った印を覚える（AI の案を入れる直前。［元に戻す］ の戻し先。#306 のレビュー B2） */
  fillMemo(fields: readonly DraftField[]): FillMemo;
  /** 覚えた値・印・触った印に戻す（AI の案の ［元に戻す］）。明細の時間帯の確かめの門・損益の出どころも入れる前に戻る */
  restoreFill(memo: FillMemo, fields: readonly DraftField[]): void;
  save(): Promise<void>;
  /** [次の取引を記録]: 空の入力に戻す（既定は今保存した取引から。API は読み直さない） */
  next(): void;
  /** 明細の画像を 1 枚受けて、描き直して読み取りに送る（追加の操作なし。前の読み取りは捨てる） */
  readImage(file: Blob): Promise<void>;
  /**
   * まとめて選んだ画像（選んだ順。#232・C67）: 1 枚目を明細の読み取りへ、2 枚目からを空いているチャートの枠へ（エントリー時 →
   * 決済時 → 追加）。振り分けは順だけで決める（AI を使わない）。1 枚なら readImage と同じ。dropped = 渡す前に入れなかった
   * 枚数（写真の「共有」で API が返さなかった 9 枚目から。#78）。入らなかった枚数の 1 行に足す
   */
  pickMany(files: readonly Blob[], dropped?: number): Promise<void>;
  /**
   * ［入れ替える］（#232）: まとめて選んだ明細が「明細として読めない」とき、明細と相手の枠（swapTargetOf）の画像を入れ替えて
   * 読み直す（ファイルの選択を開かない）。1 回だけ（押した後は組を解く）
   */
  swapBulk(): Promise<void>;
  /**
   * 読み取りをやめる（後で届いた応答は捨てる）。別の明細の読み直しなら、選ぶ前の明細の状態（値・印・画像・行）に戻す（#184 R6）
   */
  cancelRead(): void;
  /**
   * ［削除］: 読み取った明細を削除する（明細から来た値を取り除き、LC・一言・決済までの行動のタップ・チャートなど本人が入れたものは残す。
   * AI へ送らない。#184 R1〜R3）
   */
  removeStatement(): void;
  /** ［元に戻す］: 削除の直前の明細の状態（値・印・画像・行）に戻す（AI へ送らない。#184 R4） */
  undoRemoveStatement(): void;
  /** 明細の時刻の時間帯を選ぶ: 選んだ時間帯から日本時間に直して欄に入れ、端末に覚える（#58） */
  chooseTimeZone(id: TzId): void;
  /** [ほかのタイムゾーン…] を開く（前に選んだ時間帯で入れた欄は明細の時刻に戻す） */
  openOtherZones(): void;
  /** [この行を飛ばす] */
  skipRow(): void;
  /** [別のポジションにする]: 明細から読んだ足（下書きの足の番号）を次の取引として記録する（#118・7.6） */
  splitLeg(legIndex: number): void;
  /** ［このポジションに入れる］: 次の同じ原資産のポジションの足を今のポジションに入れる（#118・7.6） */
  mergeNextPosition(): void;
  /**
   * ［明細から足す］（#260・C73）: 明細の画像を 1 枚読み（1 枚目と同じ入口・上限）、今のポジションの原資産のオプションの行を
   * 今の足の後ろに足す。今の足・LC・ほかの欄・口座・明細の特徴の覚えは変えない
   */
  addLegsFromStatement(file: Blob | readonly Blob[]): Promise<void>;
  /**
   * 1 段目の明細の枠の ［明細を追加］（#288・C84）: addLegsFromStatement と同じ規則で、今の件がオプションのポジションの明細の
   * ときだけ足に追加する。知らせは明細の場所（legAdd.place = statement）
   */
  addStatementLegs(file: Blob | readonly Blob[]): Promise<void>;
  /**
   * 進み具合のシートの ［キャンセル］（戻る・Esc・✕ も。#299・C87）: まとめて読むのをやめ、まとめて選ぶ前の状態のまま閉じる
   */
  cancelBatch(): void;
  /** 足の読み取りをやめる（足は変えない） */
  cancelLegRead(): void;
  /** 足した直後の ［元に戻す］: 足す前の足・時刻・注文の種類・決済の理由に戻す（AI へ送らない） */
  undoAddLegs(): void;
  /**
   * 明細のプレビューの ✕（2 枚目から。#339）: その明細から追加した足を取り除く（足の削除と同じ規則で損益・手数料・決済の時点が
   * 戻る）。知らせと ［元に戻す］ は place の場所（省略 = 足の一覧）。1 枚目の明細の ✕ は removeStatement
   */
  removeAddedSheet(sheet: number, place?: LegAddPlace): void;
  /** 足の一覧の知らせと ［元に戻す］ を消す（シートを閉じた。読み取り中は続ける。明細の場所の知らせは消さない。#288） */
  dismissLegAdd(): void;
  /** ［明細なしで手入力］: 明細の場所を要約の状態にする（取引の欄のシートを開くのは画面。#130） */
  startManual(): void;
  /** 段を替える（2 段目の上の帯の ［スクショ］ = input、1 段目の ［振り返りへ進む］ = review。値はそのまま） */
  setStage(stage: RecordStage): void;
  /** チャートを 1 枚、枠に入れる（描き直してプレビューを出すだけ。送るのは [記録する]。同じ枠なら置き換え） */
  setChart(slot: AnySlot, file: Blob): Promise<void>;
  /**
   * チャートの枠で選んだ画像（選んだ順。#301）: 1 枚なら setChart と同じ。2 枚以上なら進み具合のシートで時間足を読み、終わってから
   * 1 枚目を押した枠、2 枚目からを空いている枠（chart-batch.ts の chartFillTargets）へ一度に入れる
   */
  setCharts(slot: AnySlot, files: readonly Blob[]): Promise<void>;
  /** [削除]: 枠の画像と時間足を消す（付属の枠は行ごと） */
  removeChart(slot: AnySlot): void;
  /** [＋ チャートを追加]: 付属の枠を末尾に足す（足した枠。5 枚なら null） */
  addExtraChart(): ExtraSlot | null;
  /** 付属の枠の時間足・一言 */
  setExtraTimeframe(slot: ExtraSlot, value: Timeframe | null): void;
  setExtraNote(slot: ExtraSlot, note: string): void;
  /** [＋ 口座を足す]: その場で足す欄を開く（ほかの欄は触らない） */
  openAddAccount(): void;
  /** [やめる]・Esc: 足す欄を閉じる（送っている間は閉じない） */
  closeAddAccount(): void;
  setNewAccount(field: Extract<AccountField, 'name' | 'capital'>, value: string): void;
  /** [足す]: POST /api/accounts。足せたら一覧に足して選ぶ（下書きのほかの欄・明細・チャートはそのまま） */
  addAccount(): Promise<void>;
  /** [〈読めた値〉にする]: チャートから読めた値で枠の時間足を直す（印を付ける） */
  acceptChartTimeframe(slot: AnySlot): void;
  /**
   * 画面に戻った（タブが見えるようになった）: 前に準備を送ってから WARM_REFRESH_MS 以上たっていれば送り直す
   * （warmRead のときだけ。#99 の続き）
   */
  refreshWarm(): void;
  /**
   * 記録する画面に出ている（true）か、書きかけを置き場に残して画面の外にいる（false）か（#75）。画面の外では準備を送らない
   * （終わっていない読み取りが後で返っても送らない。その分は戻ったときの refreshWarm が間を置かず送る）。既定は true
   */
  setOnScreen(on: boolean): void;
  /** 画面を離れた: 読み取りを止め、画像と残りの行を捨てる（チャートも捨てる） */
  dispose(): void;
}

/**
 * 記録する画面に出た（#75）。初めての controller は読み込む（開いたときの準備を含む）。書きかけを借り直したときは読み込み直さず、
 * 準備だけを refreshWarm の規則で送る（前に送ってから WARM_REFRESH_MS 以上、または画面の外で送り直せなかった分）。
 * 返す関数で画面を離れる（以後、戻るまで準備を送らない）。started は読み込みを 1 回にするための印（画面が 1 つ持つ）
 */
export function enterRecordScreen(
  c: RecordController,
  started: WeakSet<RecordController>,
): () => void {
  c.setOnScreen(true);
  if (started.has(c)) c.refreshWarm();
  else {
    started.add(c);
    void c.load();
  }
  return () => c.setOnScreen(false);
}

/**
 * 開いたときの既定（AC-9・#47 R4）: 最後に記録した取引（作った時刻が最大）の銘柄・数量・口座（一覧に無い口座は既定の口座）、
 * 決済の時刻 = 今（分まで）
 */
export function defaultsFrom(
  trades: readonly StoredTrade[],
  instruments: readonly InstrumentRecord[],
  now: number,
  accounts: readonly AccountRecord[] = [],
): Partial<Draft> {
  const exitTime = toLocalInput(floorToMinute(now));
  const accountId = defaultAccountId(trades, accounts);
  let last: StoredTrade | undefined;
  for (const t of trades) if (!last || t.createdAt > last.createdAt) last = t;
  if (!last) return { exitTime, accountId };
  const name = instruments.find((i) => i.id === last.record.instrumentId)?.name ?? '';
  return {
    instrumentName: name,
    quantity: formatPlain(last.record.entries[0].quantity),
    exitTime,
    accountId,
  };
}

/** 鍵の順に依らない JSON（同じ本文の取引かを比べる） */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

function messageOf(kind: FailureKind): string {
  if (kind === 'auth') return AUTH_EXPIRED;
  if (kind === 'network') return NETWORK_FAILED;
  return SAVE_FAILED;
}

/** まとめて読んでいる 1 回（#299） */
interface BatchRun {
  readonly runner: BatchRunner;
  readonly previews: Set<PreviewHandle>;
}

type PreparedImage = Extract<PrepareResult, { ok: true }>['image'];

/** まとめて選んだ 2 枚目からの 1 枚の結果（leg = 明細として読んだ結果。undefined = 明細として読んでいない、null = 送らなかった） */
interface BatchChart {
  readonly file: Blob;
  readonly image: PreparedImage | null;
  readonly read: ChartFetch | null;
  readonly leg: StatementFetch | null | undefined;
}
type PlacedChart = BatchChart & { readonly image: PreparedImage };

/** 空の下書きと、それを「入力が無い」の基準にする組（#75） */
function withBaseline(draft: Draft): { draft: Draft; baseline: Draft } {
  return { draft, baseline: draft };
}

export function createRecordController(deps: {
  readonly api: ApiFn;
  readonly now: () => number;
  readonly timeoutMs?: number;
  /** 画像を送る形に描き直す（画面が statement-image.ts の prepareImage を渡す。テストは偽物） */
  readonly prepare?: (file: Blob) => Promise<PrepareResult>;
  readonly readTimeoutMs?: number;
  /**
   * 読み取りの準備を送る（#65。画面が true を渡す。失敗は画面に出さない）: 開いたとき・読み取りの後・画面に
   * 戻ったとき（#99 の続き）
   */
  readonly warmRead?: boolean;
  /** 明細の時刻の時間帯を端末に覚える（#58。省けば覚えない） */
  readonly zoneMemory?: ZoneMemory;
}): RecordController {
  const { now } = deps;
  const timeoutMs = deps.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const readTimeoutMs = deps.readTimeoutMs ?? READ_TIMEOUT_MS;
  const listeners = new Set<(s: RecordState) => void>();
  let state: RecordState = {
    phase: 'loading',
    draft: EMPTY_DRAFT,
    instruments: [],
    accounts: [],
    read: readDraft(EMPTY_DRAFT, { instruments: [], accounts: [] }),
    error: null,
  };
  let inflight: Promise<void> | null = null;
  /** 届いたか分からない保存の本文（時間切れ・通信の失敗の後） */
  let uncertain: TradeRecord | null = null;
  /** 読み取りの世代（新しい読み取り・やめた・離れたで進め、古い応答を捨てる） */
  let readGen = 0;
  /**
   * 下書きの世代（AI の入力の案の鍵。#306 のレビュー B1）。明細の次の行・保存・次の取引・手入力・ポジションの分け直しで進める
   * （明細の読み直し・削除・戻しは readGen が進む）。案を作ったときの鍵と今の鍵が違えば、前の案のカードは押せない
   */
  let draftGen = 0;
  let readAbort: AbortController | null = null;
  /** 貼った後に利用者が触った欄（応答で上書きしない） */
  let touched = new Set<DraftField>();
  /**
   * 明細の特徴（#66。応答の鍵と提案の口座。記憶の中だけ = 端末の保存先・URL・履歴に書かない）と、その明細で本人が
   * 口座を選んだ・足したか（選んでいれば提案を使わない。R4・S3）。もう 1 枚・最後の行の後・やめた・離れたで捨てる
   */
  let profile: StatementProfile | null = null;
  let accountTouched = false;
  /** その明細で覚えを新しくした（記録の後の 1 行。#66 デザイン 5） */
  let learnedInStatement = false;
  /** 同じ明細から保存した取引（保存の順。スキップした行・失敗した行は入らない。保存の後のシートで心理を付ける先。#156 R4） */
  let statementSaved: StoredTrade[] = [];
  /** その明細で選んだ（当てた）時間帯（同じ明細のほかの行に使う。Z8）。もう 1 枚・やめた・離れたで捨てる */
  let statementZone: TzId | null = null;
  /** 空の下書きに戻すときの既定（開いたとき、保存の後は今保存した取引から） */
  let defaults: Partial<Draft> = {};
  /** その場で足す口座: [足す] を押した（空の名前の誤りを出す）・409 の名前の鍵・届いたか分からない名前 */
  let addTried = false;
  let accountTaken: string | null = null;
  let uncertainAccount: string | null = null;
  let addingAccount: Promise<void> | null = null;
  /** 読み取りの準備（#99 の続き）: 送っている間・送っている間に要るようになった・最後に送った時刻・離れた */
  let warmInflight = false;
  let warmAgain = false;
  let warmSentAt: number | null = null;
  let disposed = false;
  let onScreen = true;
  /** 画面の外にいて送り直せなかった（戻ったら WARM_REFRESH_MS を待たずに送る。#75） */
  let warmMissed = false;
  /** 明細から自動で選んだ口座（選ぶ前 → 選んだ。#66）。本人が触っていなければ削除・読み直しで選ぶ前に戻す（#184 R1） */
  let autoAccount: { readonly from: string; readonly to: string } | null = null;
  /** 削除の ［元に戻す］ の戻り先（#184 R4。画像を持つので、終わったら close して捨てる） */
  let undoSnap: StatementSnap | null = null;
  /** 別の明細の読み直しの戻り先（#184 R6。読み直しが失敗・キャンセルで終わったら戻す。読めたら捨てる） */
  let rollback: StatementSnap | null = null;
  /**
   * まとめて選んだ組（#232）: 明細へ送った画像と、チャートの枠へ入れた画像（記憶の中だけ。入れ替えに使う）。状態の bulkSlots と
   * 同じ枠を持つ
   */
  let bulk: { readonly statement: Blob; readonly slots: Map<AnySlot, Blob> } | null = null;
  /** ［明細から足す］ の読み取りの世代（#260。新しい読み取り・やめた・1 枚目の明細・次の行で進め、古い応答を捨てる） */
  let legGen = 0;
  let legAbort: AbortController | null = null;
  /** 今のポジションに足した明細の数（足した足の LegRead.sheet の通し番号。次の行・空の下書きで 0） */
  let legSheets = 0;
  /** 足に追加した明細の画像（#339。通し番号ごと。閉じるのは入れ物だけ） */
  const sheetShots = createSheetPreviews();
  /** 通し番号を 0 に戻し、追加した明細の画像を捨てる（次の行・空の下書き・次の取引） */
  const resetSheets = () => {
    legSheets = 0;
    sheetShots.clear();
    if (state.sheetPreviews) {
      const { sheetPreviews: _gone, ...rest } = state;
      state = rest;
    }
  };
  /** 入れ物の今の画像を状態に写す（次の set で知らせる） */
  const syncShots = () => {
    state = { ...state, sheetPreviews: sheetShots.list() };
  };
  /** 今の ［明細から足す］ の知らせの場所（#288。null = 足の一覧） */
  let legPlace: LegAddPlace | null = null;
  /** まとめて読んでいる読み取り（#299・C87。進み具合のシートが開いている間だけ。画像のプレビューは反映するか捨てるまで持つ） */
  let batchRun: BatchRun | null = null;
  /** ほかの読み取りが終わるのを待っている（set のたびに確かめる。#301 のレビュー B1） */
  let idleWaiters: (() => void)[] = [];
  /** 足した直後の ［元に戻す］ の戻り先（足す前と足した直後の足・時刻・注文の種類・決済の理由と印） */
  let legUndo: {
    readonly before: Partial<Draft>;
    readonly after: Partial<Draft>;
    readonly marksBefore: Marks | null;
    readonly marksAfter: Marks | null;
    /** 足した明細の枚数（まとめて読んだときは 2 枚以上。#299） */
    readonly sheets: number;
  } | null = null;
  /**
   * 最初に足を追加する前の決済の時刻・注文の種類・決済の理由と印（#260 のレビュー N2）。決済の時点を決めていた追加の足を消したら、
   * 本人が触っていない欄をこの値へ戻す。次の件・空の下書き・1 枚目の明細の入れ替え・削除で捨てる
   */
  let pointBase: { readonly draft: Partial<Draft>; readonly marks: Marks | null } | null = null;
  /** 明細が無い間に本人が触った欄（#260 の R6「触っていなければ」。明細がある間は touched が持つ） */
  let manualTouched = new Set<DraftField>();

  /** 下書きの読み取りの文脈（今の状態の銘柄・口座・チャート・明細の印から。set と readAfter が同じものを使う） */
  const draftCtxOf = (base: Omit<RecordState, 'read'>): DraftContext => ({
    instruments: base.instruments,
    accounts: base.accounts,
    charts: {
      entry: base.charts?.entry?.phase === 'ready',
      exit: base.charts?.exit?.phase === 'ready',
    },
    // 損益の欄を本人が打った・直したら、手で追加した足・足した明細の足の損益を加えない（#118 のレビュー 3・#260）。
    // 明細が無い（手入力）なら欄が空のときだけ加える
    statementPnl: base.statement
      ? base.statement.marks.pnlYen === 'read'
      : base.draft.pnlYen.trim() === '',
    // 1 枚目の明細の今の行がオプションのポジションか（その足をすべて消したら明細の損益を使わない。#336）
    statementPosition:
      base.statement?.phase === 'ready' &&
      base.statement.rows[base.statement.index]?.legs !== undefined,
    // 手数料の欄を本人が打った・直したら、足した明細の足の手数料を加えない（#260）
    statementFee: base.draft.feeYen.trim() === '' || base.statement?.marks.feeYen === 'read',
    // 明細の損益の通貨（その場で足すオプションの銘柄の価格の通貨。#118 の見直し 2）
    ...(() => {
      const st = base.statement;
      const c = st?.phase === 'ready' ? st.rows[st.index]?.pnlCurrency : undefined;
      return c !== undefined && /^[A-Z]{3}$/.test(c) ? { statementCurrency: c } : {};
    })(),
  });

  const set = (patch: Partial<Omit<RecordState, 'read'>>, clearSaved = false) => {
    const merged = { ...state, ...patch };
    const { saved, errorKind, ...rest } = merged;
    let base: Omit<RecordState, 'read'> = {
      ...rest,
      ...(clearSaved || saved === undefined ? {} : { saved }),
      ...(merged.error === null || errorKind === undefined ? {} : { errorKind }),
    };
    const ctx = draftCtxOf(base);
    // 明細から作ったポジション（#118）: 決済の時点が SQ かで、明細の逆指値の既定と決済の時刻を合わせる（C54）
    const st0 = base.statement;
    const unitRow0 = st0?.phase === 'ready' ? st0.rows[st0.index] : undefined;
    if (st0 && unitRow0?.legs) {
      const synced = syncExpiry(base.draft, st0.marks, touched, unitRow0, st0.tz?.choice ?? null);
      if (synced.draft !== base.draft || synced.marks !== st0.marks) {
        base = { ...base, draft: synced.draft, statement: { ...st0, marks: synced.marks } };
      }
    }
    let read = readDraft(base.draft, ctx);
    // 「窓・滑りでしたか」の問いが消えたら答えも消す（後で問いが出直したときに古い答えを選んだまま出さない）
    if (!read.preview.showGapSlip && base.draft.gapSlip !== 'unanswered') {
      base = { ...base, draft: { ...base.draft, gapSlip: 'unanswered' } };
      read = readDraft(base.draft, ctx);
    }
    const st = base.statement;
    if (st) {
      read = gateReading(read, {
        reading: st.phase === 'preparing' || st.phase === 'reading',
        marks: st.marks,
      });
      // 銘柄がオプションの形でないポジションは保存しない（#118）
      read = gatePosition(read, unitRow0);
    }
    // まとめて読んでいる間は保存しない（まだ何も反映していない。#299）
    if (base.batch) {
      read = { ...read, canSave: false, notice: read.notice ?? BATCH_SAVE_NOTICE };
    }
    // 明細の足の読み取り中は保存しない（足りない足のまま保存しない。#260 の R1）
    if (base.legAdd?.phase === 'reading') {
      read = { ...read, canSave: false, notice: read.notice ?? ADD_LEGS_MSG.reading };
    }
    // チャートの描き直し中は保存しない（送るものが決まっていない）
    if (Object.values(base.charts ?? {}).some((c) => c?.phase === 'preparing')) {
      read = { ...read, canSave: false, notice: read.notice ?? CHART_PREPARING };
    }
    // 付属の一言が長すぎる間は保存しない（#89）
    if (extraNoteErrors(base.extras ?? []).length > 0) {
      read = { ...read, canSave: false, notice: read.notice ?? extraNoteTooLong };
    }
    // 口座を足している間は保存しない（U9）
    if (base.addAccount?.saving) {
      read = { ...read, canSave: false, notice: read.notice ?? ACCOUNT_ADDING };
    }
    // チャートの時間足の読み取り中も保存できる（任意の欄。待たずに記録できることを帯に出す。#27）
    if (read.canSave && Object.values(base.charts ?? {}).some((c) => c?.read === 'reading')) {
      read = { ...read, notice: read.notice ?? CHART_READ_MSG.reading };
    }
    state = { ...base, read };
    for (const fn of listeners) fn(state);
    // ほかの読み取りが終わるのを待っているまとめて読むチャート（#301 のレビュー B1）
    if (idleWaiters.length > 0 && !othersReading()) {
      const ws = idleWaiters;
      idleWaiters = [];
      for (const w of ws) w();
    }
  };

  /** 明細・足の追加の 1 枚の読み取りが走っている（まとめて読むチャートは終わるのを待つ。#301 のレビュー B1） */
  const othersReading = () => statementBusy() || state.legAdd?.phase === 'reading';
  const othersIdle = () =>
    othersReading() ? new Promise<void>((ok) => idleWaiters.push(ok)) : Promise.resolve();

  const statementBusy = () =>
    state.statement?.phase === 'preparing' || state.statement?.phase === 'reading';

  /** まとめて選んだチャートの枠に描き直し中のものがある（#232） */
  const bulkPreparing = () =>
    (state.bulkSlots ?? []).some((slot) => state.charts?.[slot]?.phase === 'preparing');

  /** 時間の上限つきの要求。時間切れ・通信の失敗は network、ログインしていなければ auth（request.ts） */
  const request = createRequest(deps.api, timeoutMs);

  /** チャートの枠（エントリー時・決済時・付属。chart-slots.ts。編集の画面と同じもの） */
  const slots: ChartSlots = createChartSlots({
    request,
    readTimeoutMs,
    ...(deps.prepare ? { prepare: deps.prepare } : {}),
    timeframeOf: (slot) => state.draft[CHART_TIMEFRAME_FIELD[slot]],
    // まとめて選んだチャートの描き直しが残っている間も待つ（全部そろってから枠の順に送る。#232）
    // 明細の足の読み取り（#260）の間も待つ（AI の読み取りは 1 つずつ）
    // まとめて読んでいる間も待つ（同時の本数は batch-runner が数える。#299）
    othersBusy: () =>
      statementBusy() || bulkPreparing() || state.legAdd?.phase === 'reading' || batchRun !== null,
    commit: (c: ChartSlotsChange) => {
      let draft = state.draft;
      for (const [slot, tf] of Object.entries(c.timeframes ?? {})) {
        draft = { ...draft, [CHART_TIMEFRAME_FIELD[slot as ChartSlot]]: tf };
      }
      set({
        charts: c.view.charts,
        extras: c.view.extras,
        draft,
        ...(c.authExpired ? { error: AUTH_EXPIRED, errorKind: 'auth' as const } : {}),
      });
    },
  });
  const pump = () => slots.pump();
  const chartIdle = () => slots.idle();

  /** すべての枠を空に戻す（知らせは次の set で出す） */
  const clearCharts = () => {
    slots.clear();
    dropBulk();
    dropChartNotes();
    if (state.charts || state.extras) {
      const { charts: _gone, extras: _x, ...rest } = state;
      state = rest;
    }
  };

  /** まとめて選んだ組を解く（入れ替えを出さない。入らなかった枚数の 1 行も消す。知らせは次の set で出す） */
  const dropBulk = () => {
    bulk = null;
    if ((state.bulkSlots?.length ?? 0) > 0 || (state.bulkDropped ?? 0) > 0) {
      state = { ...state, bulkSlots: [], bulkDropped: 0 };
    }
  };

  /** チャートの場所の入れなかった枚数の 1 行を消す（次のチャートの操作。#301 のレビュー N5。次の set で写る） */
  const dropChartNotes = () => {
    if ((state.chartDropped ?? 0) > 0 || (state.chartUnread ?? 0) > 0) {
      state = { ...state, chartDropped: 0, chartUnread: 0 };
    }
  };

  /** 本人がその枠を差し替えた・削除した: その枠を組から外す */
  const unbulkSlot = (slot: AnySlot) => {
    bulk?.slots.delete(slot);
    if (state.bulkSlots?.includes(slot)) {
      state = { ...state, bulkSlots: state.bulkSlots.filter((s) => s !== slot) };
    }
  };

  /**
   * 読み取りの準備を送る（重ねない）。again = 送っている間なら、終わってから 1 回だけ送り直す（読み取りの後。
   * 送っている準備の先立ては、その読み取りが使ったかもしれない）
   */
  const warm = (again = false) => {
    if (!deps.warmRead || disposed) return;
    if (!onScreen) {
      if (again) warmMissed = true;
      return;
    }
    if (warmInflight) {
      if (again) warmAgain = true;
      return;
    }
    warmInflight = true;
    warmAgain = false;
    warmMissed = false;
    warmSentAt = now();
    void request(READ_PREPARE_PATH, { method: 'POST' }, { ms: READ_PREPARE_TIMEOUT_MS })
      .catch(() => undefined)
      .finally(() => {
        warmInflight = false;
        if (warmAgain) warm(true);
      });
  };

  const load = async () => {
    set({ phase: 'loading', error: null, readBlocked: null }, true);
    warm();
    try {
      const [t, i, a] = await Promise.all([
        // 既定に使うのは前回（作った時刻が最大）の 1 件だけ。全件を読まない（Issue #87）
        request(tradesPath({ order: 'created', limit: 1 })).then((r) =>
          getJson<{ items: StoredTrade[] }>(r, 200),
        ),
        request('/api/instruments').then((r) => getJson<{ items: InstrumentRecord[] }>(r, 200)),
        request('/api/accounts').then((r) => getJson<{ items: AccountRecord[] }>(r, 200)),
      ]);
      if (!Array.isArray(t.items) || !Array.isArray(i.items) || !Array.isArray(a.items)) {
        throw new Failed('other');
      }
      const accounts = sortAccounts(a.items);
      defaults = defaultsFrom(t.items, i.items, now(), accounts);
      endLegAdd();
      resetSheets();
      manualTouched = new Set();
      const { addAccount: _closed, ...rest } = state;
      state = rest;
      set({
        phase: 'editing',
        stage: 'input',
        instruments: i.items,
        accounts,
        ...withBaseline(applyDraft(EMPTY_DRAFT, { type: 'reset', values: defaults })),
        error: null,
      });
    } catch (e) {
      const kind = kindOf(e);
      set({
        phase: 'loadFailed',
        error: kind === 'auth' ? AUTH_EXPIRED : LOAD_FAILED,
        errorKind: kind,
      });
    }
  };

  /** 銘柄の ID を決める（一覧に同じ名前があればそれ、無ければ足す。409 なら取り直して照合。instrument-resolve.ts） */
  const resolveInstrument = (
    name: string,
    matchedId: string | undefined,
    create?: Omit<InstrumentBody, 'name'>,
  ) => resolveInstrumentId(request, name, matchedId, state.instruments, create);

  /** 前の保存が届いていたか（同じ本文の取引が、作った時刻の新しい順の先頭 DELIVERED_LIMIT 件にあるか。Issue #87） */
  const findDelivered = async (record: TradeRecord): Promise<StoredTrade | undefined> => {
    const list = await getJson<{ items: StoredTrade[] }>(
      await request(tradesPath({ order: 'created', limit: DELIVERED_LIMIT })),
      200,
    );
    if (!Array.isArray(list.items)) throw new Failed('other');
    const want = canonical(record);
    return list.items.find((t) => canonical(t.record) === want);
  };

  /** 読み取りを止めて、画像（プレビュー）と残りの行を捨てる（読み直しの戻り先も捨てる） */
  const endStatement = () => {
    dropRollback();
    detachStatement();
    touched = new Set();
    accountTouched = false;
  };

  /**
   * 明細を外す（読み取りを止め、明細ごとの記憶を捨てる）。前の明細の後に本人が直した読み取りの欄は持ち越さない（#184 Q1）ので
   * touched から読み取りの欄を外し、本人の答え（決めていた・決済の理由など）は残す。本人が選んだ口座（accountTouched）は残す
   * （R2・R5）。画像は戻り先（削除の ［元に戻す］・読み直しの戻り先）が持っていなければ close する
   */
  const detachStatement = () => {
    readGen++;
    readAbort?.abort();
    readAbort = null;
    touched = new Set([...touched].filter((f) => !(READ_FIELDS as readonly string[]).includes(f)));
    profile = null;
    learnedInStatement = false;
    statementSaved = [];
    statementZone = null;
    autoAccount = null;
    const prev = state.statement;
    if (!prev) return;
    if (prev.preview && !kept(prev.preview)) prev.preview.close();
    const { statement: _gone, ...rest } = state;
    state = rest;
  };

  /** 戻り先が持っている画像か（close しない） */
  const kept = (preview: PreviewHandle) =>
    undoSnap?.statement.preview === preview || rollback?.statement.preview === preview;

  /**
   * 今の明細（ready）の写し（削除の ［元に戻す］・読み直しの戻り先。#184）。取り除いた下書きには為替の規則を当てない: 口座を
   * 選ぶ前に戻しても、銘柄が空になるので通貨の組が決まらず、打った為替は「ほかの任意の欄」として残す（R2）。規則は次に銘柄・口座が
   * 決まったとき（入力・次の明細の流し込み）に当たり、［元に戻す］ では基準の組（fxBasis）ごと戻す
   */
  const takeSnap = (st: StatementState): StatementSnap => {
    const accountFrom =
      !accountTouched && autoAccount !== null && state.draft.accountId === autoAccount.to
        ? autoAccount.from
        : undefined;
    return {
      before: state.draft,
      stripped: stripStatement(state.draft, st.marks, accountFrom),
      statement: st,
      touched: new Set(touched),
      profile,
      accountTouched,
      learnedInStatement,
      statementSaved,
      statementZone,
      fxBasis,
      autoAccount,
    };
  };

  /** 戻り先を捨てる（画像は今の明細が使っていなければ close） */
  const dropSnap = (snap: StatementSnap | null) => {
    const p = snap?.statement.preview;
    if (p && state.statement?.preview !== p) p.close();
  };
  const dropRollback = () => {
    const snap = rollback;
    rollback = null;
    dropSnap(snap);
  };
  /** 削除の ［元に戻す］ を終える（知らせの 1 行も外す。知らせは次の set で出す） */
  const dropUndo = () => {
    const snap = undoSnap;
    undoSnap = null;
    dropSnap(snap);
    if (state.statementRemoved) state = { ...state, statementRemoved: false };
  };

  /**
   * ［明細から足す］ を終える（#260）: 読み取りを止め、知らせと ［元に戻す］ を消す（知らせは次の set で出す）。1 枚目の明細を
   * 選ぶ・削除する・次の行・空の下書き・記録する・離れるで呼ぶ
   */
  const endLegAdd = (keepPoint = false) => {
    const wasReading = state.legAdd?.phase === 'reading';
    legGen++;
    legAbort?.abort();
    legAbort = null;
    legUndo = null;
    // 2 回目の ［明細から追加］ では最初に追加する前の値を保つ（レビュー N2 の続き）
    if (!keepPoint) pointBase = null;
    if (state.legAdd) {
      const { legAdd: _gone, ...rest } = state;
      state = rest;
    }
    // 足の読み取りを待っていたチャートの読み取りを送り出す（今の操作が終わった後に）
    if (wasReading) queueMicrotask(pump);
  };
  /** 足の一覧の知らせと ［元に戻す］ だけを消す（次の足の操作・シートを閉じた。読み取り中は続ける） */
  const dropLegNotice = () => {
    legUndo = null;
    if (state.legAdd && state.legAdd.phase !== 'reading') {
      const { legAdd: _gone, ...rest } = state;
      state = rest;
    }
  };
  /** R6 の「本人が触った欄」（明細がある間は touched、無い間は明細の前後に触った欄も） */
  const touchedNow = (): ReadonlySet<DraftField> =>
    state.statement ? touched : new Set([...touched, ...manualTouched]);

  /** 足が変わった後の決済の時点（#260 のレビュー N2。statement-add-legs.ts の repointLegs） */
  const repoint = (draft: Draft, marks: Marks | null) =>
    repointLegs(draft, marks, pointBase, touchedNow());

  /**
   * 写しの明細の状態に戻す（#184 R4・R6）: 明細から来た値・印・画像・行・明細ごとの記憶を戻し、本人の計画の欄は今のまま。
   * reverted: 読み直しをやめて戻した理由（明細の枠の 1 行）
   */
  const restore = (snap: StatementSnap, reverted?: StatementReverted) => {
    readGen++;
    readAbort?.abort();
    readAbort = null;
    const cur = state.statement;
    if (cur?.preview && cur.preview !== snap.statement.preview) cur.preview.close();
    // 写しの後に本人が選んだ答え・口座は戻さない
    const chosen = new Set<KeptAnswer>([
      ...(['exitReason'] as const).filter((f) => touched.has(f)),
      ...(accountTouched && !snap.accountTouched ? (['accountId'] as const) : []),
    ]);
    // 読み取りの欄は写しの値に戻すので、触った印も写しのもの
    touched = new Set([
      ...snap.touched,
      ...[...touched].filter((f) => !(READ_FIELDS as readonly string[]).includes(f)),
    ]);
    profile = snap.profile;
    accountTouched = snap.accountTouched || accountTouched;
    learnedInStatement = snap.learnedInStatement;
    statementSaved = snap.statementSaved;
    statementZone = snap.statementZone;
    fxBasis = snap.fxBasis;
    autoAccount = snap.autoAccount;
    const draft = restoreStatement(
      state.draft,
      snap.before,
      snap.stripped,
      snap.statement.marks,
      chosen,
    );
    // 戻さなかった「明細から」「自動で選択」の答えは本人の答え（印を外す）
    let marks = snap.statement.marks;
    for (const f of ['exitReason', 'accountId'] as const) {
      if (draft[f] !== snap.before[f]) marks = markEdited(marks, f);
    }
    const { reverted: _old, ...st } = snap.statement;
    set({
      draft,
      error: null,
      readCancelled: false,
      statementRemoved: false,
      statement: { ...st, marks, ...(reverted ? { reverted } : {}) },
    });
  };

  /** 覚えた時間帯（読めない・例外は null） */
  const rememberedZone = (): TzId | null => {
    try {
      return deps.zoneMemory?.read() ?? null;
    } catch {
      return null;
    }
  };

  /**
   * 流し込んだ行に時間帯の無い時刻があれば、この明細で選んだ時間帯（無ければ覚えた時間帯）で直して入れる（Z7・Z8）。
   * どちらも無ければ印 tz のまま（選ぶか欄を直すまで記録しない）
   */
  const withZone = (
    filled: Filled,
    row: ReadRow,
    raw: readonly ReadRow[] = [],
  ): Filled & { tz?: TzState } => {
    const fields = tzFieldsOf(filled.marks);
    if (fields.length === 0) return filled;
    const preferred = statementZone ?? rememberedZone();
    if (preferred === null) {
      return {
        ...filled,
        tz: { fields, choice: null, remembered: false, otherOpen: false, gap: null },
      };
    }
    const a = applyZone(filled.draft, filled.marks, row, preferred, fields);
    if (a.gaps.length > 0) {
      // 覚えた時間帯では存在しない時刻（夏時間の切り替え）: どの欄も直さず（手で選ぶ道と同じ）、ほかを選ぶよう促す
      return {
        ...filled,
        tz: { fields, choice: null, remembered: true, otherOpen: false, gap: preferred },
      };
    }
    statementZone = preferred;
    return {
      // 明細から読んだ足の時刻も同じ時間帯で（#118）
      draft: row.legs ? { ...a.draft, legs: legsWithZone(a.draft.legs, raw, preferred) } : a.draft,
      marks: a.marks,
      tz: {
        fields,
        choice: preferred,
        remembered: true,
        otherOpen: isOtherZone(preferred),
        gap: null,
      },
    };
  };

  /**
   * 口座を替えた後の下書きと印（#47 PR-2・ux 2.1）: 明細の行が読めていて口座の通貨が変わったら、外貨の口座へは読み取りで
   * 入れた損益・手数料を空に戻し、JPY の口座へは今の行から入れ直す（手で打った値・触った欄は触らない）
   */
  const afterAccountChange = (
    draft: Draft,
    accounts: readonly AccountRecord[],
  ): { draft: Draft; statement?: StatementState } => {
    const st = state.statement;
    const row = st?.phase === 'ready' ? st.rows[st.index] : undefined;
    if (!st || !row) return { draft };
    const before = accountCurrencyIn(state.accounts, state.draft.accountId);
    const after = accountCurrencyIn(accounts, draft.accountId);
    if (before === after) return { draft };
    const filled = refillMoney(
      { draft, marks: st.marks },
      row,
      touched,
      after,
      priceCurrencyOf(row),
    );
    return { draft: filled.draft, statement: { ...st, marks: filled.marks } };
  };

  /**
   * 行の銘柄の価格の通貨（一覧の名前と同じ名前の銘柄か、末尾の限月を外した名前の銘柄。#23。無い・未設定は null。#66 P3）
   */
  const priceCurrencyOf = (row: ReadRow): string | null => {
    if (row.symbol === null) return null;
    // 年と月は流し込む決済の時刻の欄と同じ（epoch があれば端末の時刻、無ければ書かれた値）にそろえる（readDraft と同じ基準。F8）
    const t = row.exitTime;
    const ref = yearMonthOf(
      t === null ? '' : t.epochMs !== null ? toLocalInput(t.epochMs) : t.written,
    );
    return listedInstrumentOf(row.symbol, state.instruments, ref)?.priceCurrency ?? null;
  };

  /** 為替を打ったときの通貨の組（打っていなければ null。#47 PR-2） */
  let fxBasis: FxPair | null = null;
  /** 下書きに為替の規則を当てる（typed = いま為替の欄を打った: 基準の組を今の組にする） */
  const withFxRule = (draft: Draft, accounts: readonly AccountRecord[], typed = false): Draft => {
    const now = fxPairOf(draft, { instruments: state.instruments, accounts });
    if (typed) {
      fxBasis = draft.fxRate === '' ? null : now;
      return draft;
    }
    const r = applyFxRule(draft, fxBasis, now);
    fxBasis = r.basis;
    return r.draft;
  };

  /**
   * 行（先物の行かポジションのまとまり）を下書きに流し込む。ポジションは足も（明細の行の順 + 手で追加した足。#118）
   */
  const fillUnit = (
    base: Draft,
    row: ReadRow,
    opts: { readonly accountCurrency: string; readonly priceCurrency: string | null },
  ): Filled => {
    const filled = fillFromRow(base, row, touched, opts);
    if (!row.legs) return filled;
    // 銘柄はオプションの形の銘柄の中からだけ当てる（原資産の名前 / 原資産 +「オプション」。先物には当てない。レビュー B1）
    const named =
      row.symbol === null || touched.has('instrumentName')
        ? undefined
        : optionInstrumentName(row.symbol, state.instruments, defaults.instrumentName);
    return {
      draft: {
        ...filled.draft,
        ...(named ? { instrumentName: named.name } : {}),
        legs: unitLegs(base.legs, row, statementZone),
      },
      marks: filled.marks,
    };
  };

  /** 行 index の下書き（読み取りの欄 = 行、LC・一言・決済までの行動のタップ・広げた後の LC は空） */
  const showRow = (st: StatementState, index: number, notice: string | null) => {
    const row = st.rows[index];
    if (!row) return;
    draftGen++;
    touched = new Set();
    // 足した明細の足は今の件のもの（次の件へ持ち越さない。#260）
    endLegAdd();
    resetSheets();
    clearCharts();
    // 次の行は前の行の口座を引き継ぐ（#47 R4・B6）。外貨の口座では損益・手数料を入れない（PR-2・R7）
    const filled = withZone(
      fillUnit({ ...EMPTY_DRAFT, accountId: state.draft.accountId }, row, {
        accountCurrency: accountCurrencyIn(state.accounts, state.draft.accountId),
        priceCurrency: priceCurrencyOf(row),
      }),
      row,
      st.raw,
    );
    const { tz: _oldTz, reverted: _r, ...rest } = st;
    set(
      {
        phase: 'editing',
        error: null,
        chartBlocked: null,
        draft: filled.draft,
        statement: {
          ...rest,
          ...(filled.tz ? { tz: filled.tz } : {}),
          phase: 'ready',
          index,
          marks: filled.marks,
          notice,
          message: null,
          firstTime: false,
        },
      },
      true,
    );
  };

  /**
   * まとめ直した（#118）: 今のポジションを新しいまとまりで流し込み直す。本人が触った欄・直した足・手で追加した足は保つ
   */
  const regroup = (st: StatementState, units: readonly Unit[], notice: string) => {
    const raw = st.raw ?? [];
    const rows = unitRows(raw, units);
    const row = rows[st.index];
    if (!row) return;
    dropLegNotice();
    // 前のまとまりの明細の行から入れた既定（逆指値 → 決済の理由）と読み取りの欄の印は、新しいまとまりの行で
    // 決め直す（証拠の行を分けた後に「明細から」を残さない。本人が触った欄は残す。レビュー B2）
    let base = state.draft;
    const marks: Partial<Record<DraftField, FieldMark>> = { ...st.marks };
    if (!touched.has('exitReason') && st.marks.exitReason === 'statement') {
      base = { ...base, exitReason: 'other' };
    }
    for (const f of [...READ_FIELDS, 'exitReason'] as const) {
      if (!touched.has(f)) delete marks[f];
    }
    const filled = withZone(
      fillUnit(base, row, {
        accountCurrency: accountCurrencyIn(state.accounts, state.draft.accountId),
        priceCurrency: priceCurrencyOf(row),
      }),
      row,
      raw,
    );
    const { tz: oldTz, reverted: _r, ...rest } = st;
    const tz = filled.tz ?? (tzFieldsOf(filled.marks).length > 0 ? oldTz : undefined);
    set({
      draft: withFxRule(filled.draft, state.accounts),
      error: null,
      statement: {
        ...rest,
        ...(tz ? { tz } : {}),
        rows,
        units,
        marks: { ...marks, ...filled.marks },
        notice,
      },
    });
  };

  const statementFailed = (gen: number, message: string | null) => {
    if (gen !== readGen) return;
    // 別の明細の読み直しなら、選ぶ前の明細の状態に戻して決まった文言を出す（出どころの印の無い前の値を残さない。#184 R6）
    const snap = rollback;
    if (snap) {
      rollback = null;
      restore(snap, message === null ? undefined : { kind: 'failed', message });
      return;
    }
    const st = state.statement;
    if (!st) return;
    set({ statement: { ...st, phase: 'failed', message, rows: [], index: 0, marks: {} } });
  };

  /** 明細を読む（まとめて選んだ組はそのまま。pickMany・swapBulk の中から使う） */
  const readStatement = async (file: Blob) => {
    try {
      await readImageInner(file);
    } finally {
      pump();
    }
  };

  /** 本人が明細を選んだ・貼った（まとめて選んだ組は解く。まとめて読んでいる途中なら、それをやめる） */
  const readImage = (file: Blob) => {
    cancelBatch();
    dropBulk();
    return readStatement(file);
  };

  const pickMany = async (files: readonly Blob[], dropped = 0) => {
    dropChartNotes();
    if (files.length <= 1) {
      if (files[0]) await readImage(files[0]);
      return;
    }
    cancelBatch();
    if (state.phase === 'saved') next();
    if (!deps.prepare) return;
    if (state.phase !== 'editing') {
      set({ readBlocked: state.phase === 'saving' ? READ_BLOCKED.saving : READ_BLOCKED.notReady });
      return;
    }
    // 前にまとめて選んだ組の枠（本人が触っていない枠）は、まとめて選び直したら外して空きにする（取り違えた組を 1 段目で
    // 選び直して直せる。本人が 1 枚ずつ入れた枠は今のまま飛ばす = 例 #3。C67）。外すのは反映するとき（#299。キャンセルなら残す）
    const prevSlots = bulk ? [...bulk.slots.keys()] : [];
    if (uncertain !== null) {
      // 前の保存が届いたか分からない間はチャートを変えない（今の setChart と同じ知らせ。入らなかった枚数に数える）。明細だけ読む
      dropBulk();
      const [statement] = files;
      bulk = statement ? { statement, slots: new Map() } : null;
      set({ chartBlocked: CHART_LOCKED, bulkSlots: [], bulkDropped: files.length - 1 + dropped });
      if (statement) await readStatement(statement);
      return;
    }
    const plan = planPicks(files, freeSlots(prevSlots));
    const statement = plan.statement;
    if (!statement) return;
    await pickBatch(
      statement,
      plan.charts.map((c) => c.file),
      prevSlots,
      plan.dropped + dropped,
    );
  };

  /** 空いているチャートの枠（free = これから外す枠。まとめて選び直した前の組の枠） */
  const freeSlots = (free: readonly AnySlot[]) => {
    const charts = state.charts ?? {};
    const taken = (slot: ChartSlot) => {
      const c = charts[slot];
      return !free.includes(slot) && c !== undefined && c.phase !== 'failed';
    };
    const extras = (state.extras ?? []).filter((e) => !free.includes(e.slot)).length;
    return {
      taken: { entry: taken('entry'), exit: taken('exit') },
      extrasFree: EXTRA_SLOTS.length - extras,
    };
  };

  /** 描き直し（失敗は not_image と同じに扱う） */
  const safePrepare = async (file: Blob): Promise<PrepareResult> => {
    if (!deps.prepare) return { ok: false, error: 'not_image' };
    try {
      return await deps.prepare(file);
    } catch {
      return { ok: false, error: 'not_image' };
    }
  };
  const prepareFailText = (r: Extract<PrepareResult, { ok: false }>) =>
    r.error === 'not_image' ? READ_MSG.notImage : READ_MSG.rejected;

  /** まとめて読み始める: 進み具合のシートを開く（#299・C87） */
  const startBatch = (source: BatchState['source'], rows: readonly BatchRow[]) => {
    const run = { runner: createBatchRunner(), previews: new Set<PreviewHandle>() };
    batchRun = run;
    set({ batch: { source, rows }, error: null, readBlocked: null, chartBlocked: null });
    return run;
  };

  /** シートの先頭の待っている先の 1 行（#301 の再レビュー R2） */
  const setBatchWait = (run: BatchRun, wait: BatchWait | null) => {
    if (batchRun !== run || !state.batch || (state.batch.wait ?? null) === wait) return;
    const { wait: _w, ...rest } = state.batch;
    set({ batch: wait === null ? rest : { ...rest, wait } });
  };

  /** シートの行を書き換える（そのまとまりがまだ読んでいる間だけ） */
  const batchRow = (run: BatchRun, i: number, patch: Partial<BatchRow>) => {
    if (batchRun !== run || !state.batch) return;
    set({
      batch: {
        ...state.batch,
        rows: state.batch.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)),
      },
    });
  };

  /** 描き直した画像のプレビューを、反映するか捨てるまで持つ（やめた後なら閉じて false） */
  const holdPrepared = (run: BatchRun, prepared: PrepareResult): boolean => {
    if (batchRun !== run) {
      if (prepared.ok) prepared.image.preview.close();
      return false;
    }
    if (prepared.ok) run.previews.add(prepared.image.preview);
    return true;
  };

  /** まとめて読むのを終える（シートを閉じる。反映する前） */
  const endBatch = (run: BatchRun) => {
    if (batchRun !== run) return;
    batchRun = null;
    if (state.batch) {
      const { batch: _b, ...rest } = state;
      state = rest;
    }
  };

  /**
   * ［キャンセル］（戻る・Esc・✕ も）・画面を離れた・別の明細を選んだ: 送っている読み取りを止め、まとめて選ぶ前の状態のまま
   * シートを閉じる（まだ何も反映していないので戻すものは無い。#299 R4）
   */
  const cancelBatch = () => {
    const run = batchRun;
    if (!run) return;
    endBatch(run);
    run.runner.cancel();
    for (const p of run.previews) p.close();
    run.previews.clear();
    if (!disposed) set({});
    pump();
  };

  /** 明細の読み取りを 1 つ送る（空きができたら。送り始めたら行を「読み取り中…」に。上限・ログイン切れなら残りを送らない） */
  const sendStatement = (run: BatchRun, i: number, image: Upload) =>
    run.runner.run((ctl) => {
      batchRow(run, i, { phase: 'reading' });
      return fetchStatementRead(request, image, { ms: readTimeoutMs, ctl }, () => warm(true));
    }, fatalRead);

  /** 明細の読み取りの結果 → 行（足に入れる行の数は原資産の鍵 key で数える） */
  const statementRow = (out: StatementFetch, key: string | null): Partial<BatchRow> => {
    if (out.kind === 'auth') return { phase: 'failed', result: BATCH_RESULT.auth };
    if (out.kind === 'failed') return { phase: 'failed', result: statementFailText(out.message) };
    if (key === null) {
      const units = unitRows(out.result.rows, initialUnits(out.result.rows));
      const legs = units[0]?.legs;
      return {
        phase: 'done',
        result: statementDoneText({ rows: units.length, legs: legs ? legs.length : null }),
      };
    }
    const n = pickAddRows(out.result.rows, key).rows.length;
    return {
      phase: 'done',
      result: n > 0 ? statementDoneText({ rows: 0, legs: n }) : BATCH_RESULT.noLegs,
    };
  };

  /**
   * 1 段目でまとめて選んだ（2 枚以上。#299・C87）: 1 枚目を明細、2 枚目からをチャートとして同時に（BATCH_PARALLEL 本まで）読み、
   * 1 枚目がオプションのポジションなら「チャートでない」と分かった画像を明細として読む。全部終わるまで画面に反映せず、終わったら
   * 一度に反映する（明細 → 下書き・チャート → 空いている枠と時間足・足 → 足の追加）。AI の呼び出しの数は 1 枚ずつのときと同じ
   */
  const pickBatch = async (
    statement: Blob,
    charts: readonly Blob[],
    prevSlots: readonly AnySlot[],
    dropped0: number,
  ) => {
    const run = startBatch('pick', [
      { kind: 'statement', phase: 'waiting', result: null },
      ...charts.map((): BatchRow => ({ kind: 'chart', phase: 'waiting', result: null })),
    ]);
    // 1 枚目の明細を先に送る（チャートは明細を頼んだ後に頼む）。1 枚目がオプションのポジションか（原資産の鍵）は読めてから分かる
    let sent: () => void = () => {};
    const stSent = new Promise<void>((ok) => {
      sent = ok;
    });
    let known: (key: string | null) => void = () => {};
    const stKnown = new Promise<string | null>((ok) => {
      known = ok;
    });
    await chartIdle();
    const stJob = (async () => {
      const prepared = await safePrepare(statement);
      if (!holdPrepared(run, prepared)) {
        sent();
        known(null);
        return null;
      }
      if (!prepared.ok) {
        batchRow(run, 0, { phase: 'failed', result: BATCH_RESULT.notImage });
        sent();
        known(null);
        return { prepared, fetch: null };
      }
      const req = sendStatement(run, 0, prepared.image);
      sent();
      const out = await req;
      if (out === STOPPED) {
        batchRow(run, 0, { phase: 'skipped' });
        known(null);
        return { prepared, fetch: null };
      }
      batchRow(run, 0, statementRow(out, null));
      const first =
        out.kind === 'ok' ? unitRows(out.result.rows, initialUnits(out.result.rows))[0] : undefined;
      // 足に入れる行の数え方は反映（planAddLegs）と同じ鍵: 反映で入る銘柄の名前（fillUnit と同じ当て方）の原資産（レビュー N4）
      if (out.kind !== 'ok' || !first?.legs || first.symbol === null) known(null);
      else {
        const name =
          optionInstrumentName(first.symbol, state.instruments, defaults.instrumentName)?.name ??
          first.symbol;
        const pos = positionUnderlying(name, state.instruments, out.result.rows);
        known('key' in pos ? pos.key : null);
      }
      return { prepared, fetch: out };
    })();
    // 明細として読む 2 枚目からは 1 枚ずつ・選んだ順（ログイン切れ・上限で次を送らない。チャートの読み取りは同時のまま）
    const legTurns = charts.map(() => {
      let ok: () => void = () => {};
      const p = new Promise<void>((r) => {
        ok = r;
      });
      return { p, ok };
    });
    const chartJobs = charts.map(async (file, k): Promise<BatchChart | null> => {
      try {
        return await chartJob(file, k);
      } finally {
        legTurns[k]?.ok();
      }
    });
    async function chartJob(file: Blob, k: number): Promise<BatchChart | null> {
      const i = k + 1;
      const prepared = await safePrepare(file);
      if (!holdPrepared(run, prepared)) return null;
      if (!prepared.ok) {
        batchRow(run, i, { phase: 'failed', result: BATCH_RESULT.notImage });
        return { file, image: null, read: null, leg: undefined };
      }
      const image = prepared.image;
      await stSent;
      const read = await run.runner.run((ctl) => {
        batchRow(run, i, { phase: 'reading' });
        return fetchChartRead(request, image, { ms: readTimeoutMs, ctl });
      }, fatalRead);
      if (read === STOPPED) {
        batchRow(run, i, { phase: 'skipped' });
        return { file, image, read: null, leg: undefined };
      }
      if (read.kind !== 'ok') {
        batchRow(run, i, {
          phase: 'failed',
          result:
            read.kind === 'auth'
              ? BATCH_RESULT.auth
              : read.limited
                ? BATCH_RESULT.limited
                : BATCH_RESULT.failed,
        });
        return { file, image, read, leg: undefined };
      }
      if (read.result.kind === 'chart') {
        batchRow(run, i, { phase: 'done', result: chartDoneText(read.result.timeframe) });
        return { file, image, read, leg: undefined };
      }
      // チャートでない: 1 枚目がオプションのポジションの明細なら、明細として読んで足に入れる（#288・C84）
      batchRow(run, i, { kind: 'judging', phase: 'waiting' });
      const key = await stKnown;
      if (key === null) {
        batchRow(run, i, { kind: 'chart', phase: 'done', result: BATCH_RESULT.notChart });
        return { file, image, read, leg: undefined };
      }
      batchRow(run, i, { kind: 'statement', phase: 'waiting' });
      await legTurns[k - 1]?.p;
      const leg = await sendStatement(run, i, image);
      if (leg === STOPPED) {
        batchRow(run, i, { phase: 'skipped' });
        return { file, image, read, leg: null };
      }
      batchRow(run, i, statementRow(leg, key));
      return { file, image, read, leg };
    }
    const [st, ...items] = await Promise.all([stJob, ...chartJobs]);
    if (batchRun !== run || st === null || disposed) return;
    const rows = state.batch?.rows ?? [];
    endBatch(run);
    if (state.phase !== 'editing') {
      for (const p of run.previews) p.close();
      return;
    }
    // ここから同じ 1 回で反映する（#299 R2）
    dropBulk();
    for (const slot of prevSlots) slots.remove(slot);
    const gen = beginStatement();
    const st0 = state.statement;
    if (st.prepared.ok && st0) {
      run.previews.delete(st.prepared.image.preview);
      set({ statement: { ...st0, phase: 'reading', preview: st.prepared.image.preview } });
    }
    let auth = false;
    if (!st.prepared.ok) statementFailed(gen, prepareFailText(st.prepared));
    else if (st.fetch === null) statementFailed(gen, READ_MSG.failed);
    else if (st.fetch.kind === 'ok') fillStatement(st.fetch.result);
    else if (st.fetch.kind === 'failed') statementFailed(gen, st.fetch.message);
    else {
      statementFailed(gen, null);
      auth = true;
    }
    // チャート: 足に入れる画像を除き、選んだ順に空いている枠へ（足が分かった後なので、1 枚目のチャートがエントリー時に入る）
    const live = items.filter((x): x is BatchChart => x !== null);
    const option = optionStatement(state.statement);
    const legItems = option ? live.filter((x) => x.leg !== undefined) : [];
    const chartItems = live.filter(
      (x): x is PlacedChart => x.image !== null && !legItems.includes(x),
    );
    const plan = planPicks<PlacedChart | null>([null, ...chartItems], freeSlots([]));
    const placed = new Map<AnySlot, Blob>();
    let chartsRead = 0;
    let dropped = dropped0 + plan.dropped;
    for (const { target, file: item } of plan.charts) {
      if (item === null) continue;
      const slot = target.kind === 'main' ? target.slot : slots.addExtra();
      if (!slot) {
        dropped++;
        continue;
      }
      run.previews.delete(item.image.preview);
      slots.place(slot, item.image, item.read);
      if (item.read?.kind === 'auth') auth = true;
      if (item.read?.kind === 'ok') chartsRead++;
      placed.set(slot, item.file);
    }
    // 足に入れる明細の画像は足に入ったら持つ（#339）。使わなかった画像（枠に入らなかった）のプレビューは閉じる
    for (const x of legItems) if (x.image) run.previews.delete(x.image.preview);
    for (const p of run.previews) p.close();
    run.previews.clear();
    bulk = { statement, slots: placed };
    set({ bulkSlots: [...placed.keys()], bulkDropped: dropped });
    let addedSheets = 0;
    if (legItems.length > 0) {
      legPlace = 'statement';
      if (legItems.some((x) => x.leg?.kind === 'auth')) auth = true;
      addedSheets = applyLegSheets(
        legItems.map((x) => x.leg ?? null),
        legItems.map((x) => x.image?.preview ?? null),
      );
    }
    const ready = state.statement;
    if (ready?.phase === 'ready') {
      const legsRead = legItems.filter((x) => x.leg?.kind === 'ok').length;
      const failed = rows
        .slice(1)
        .filter((r) => r.phase === 'failed' || r.phase === 'skipped').length;
      set({
        statement: {
          ...ready,
          summary: {
            statements: 1 + addedSheets,
            notAdded: legsRead - addedSheets,
            charts: chartsRead,
            failed,
          },
        },
      });
    }
    if (auth) set({ error: AUTH_EXPIRED, errorKind: 'auth' });
    pump();
  };

  /**
   * まとめて読んだ明細を足に追加する（#299。選んだ順に、#260 の規則で。［元に戻す］ は 1 回で全部戻す）。null = 送らなかった
   */
  /** 足に入れた明細の枚数を返す */
  const applyLegSheets = (
    fetches: readonly (StatementFetch | null)[],
    previews: readonly (PreviewHandle | null)[] = [],
  ): number => {
    const outcomes: LegSheetOutcome[] = [];
    let legs = state.draft.legs;
    let sheets = 0;
    const kept: { sheet: number; preview: PreviewHandle }[] = [];
    /** 1 枚を足に入れる（入れられなければ null。知らせは outcomes に） */
    const applyLegSheet = (f: StatementFetch | null): true | null => {
      if (f === null || f.kind !== 'ok') {
        const message = f?.kind === 'failed' ? f.message : READ_MSG.failed;
        outcomes.push({ kind: 'none', notice: failedText(message) });
        return null;
      }
      if (legs.length >= MAX_LEGS) {
        outcomes.push({ kind: 'none', notice: ADD_LEGS_MSG.full });
        return null;
      }
      const plan = planAddLegs({
        legs,
        instrumentName: state.draft.instrumentName,
        instruments: state.instruments,
        rows: f.result.rows,
        sheet: legSheets + sheets + 1,
        zone: statementZone ?? rememberedZone(),
      });
      if (plan.kind !== 'added') {
        outcomes.push({ kind: 'none', notice: plan.notice });
        return null;
      }
      legs = plan.legs;
      sheets++;
      outcomes.push({ kind: 'added', added: plan.added, notice: plan.notice });
      return true;
    };
    for (const [i, f] of fetches.entries()) {
      const preview = previews[i] ?? null;
      const added = applyLegSheet(f);
      if (added === null) {
        preview?.close();
        continue;
      }
      if (preview) kept.push({ sheet: legSheets + sheets, preview });
    }
    const notice = batchLegsNotice(outcomes);
    if (sheets === 0) {
      set({ legAdd: { phase: 'failed', notice, undo: false, ...legPlaceOf() } });
      return 0;
    }
    legSheets += sheets;
    for (const k of kept) sheetShots.add(k.sheet, k.preview);
    syncShots();
    commitAddedLegs(legs, notice, sheets);
    return sheets;
  };

  /**
   * ［明細から追加］・［明細を追加］ で 2 枚以上選んだ（#299）: 選んだ明細を同時に（BATCH_PARALLEL 本まで）読み、全部終わってから
   * 選んだ順に足へ追加する（途中は足を変えない）
   */
  const addLegsBatch = async (files: readonly Blob[], place: LegAddPlace | null) => {
    if (!deps.prepare || state.phase !== 'editing' || batchRun) return;
    if (place === null ? !state.read.option : !optionStatement(state.statement)) return;
    if (statementBusy() || state.legAdd?.phase === 'reading') return;
    if (state.draft.legs.length >= MAX_LEGS) return;
    endLegAdd(true);
    legPlace = place;
    const run = startBatch(
      'legs',
      files.map((): BatchRow => ({ kind: 'statement', phase: 'waiting', result: null })),
    );
    await chartIdle();
    const shots: (PreviewHandle | null)[] = files.map(() => null);
    const held = run.previews;
    const results = await Promise.all(
      files.map(async (file, i): Promise<StatementFetch | null> => {
        const prepared = await safePrepare(file);
        // プレビューは足に入ったら明細の並びに出す（#339。反映するか捨てるまで持つ）
        if (!holdPrepared(run, prepared)) return null;
        if (prepared.ok) shots[i] = prepared.image.preview;
        if (!prepared.ok) {
          batchRow(run, i, { phase: 'failed', result: BATCH_RESULT.notImage });
          return { kind: 'failed', message: prepareFailText(prepared) };
        }
        const out = await sendStatement(run, i, prepared.image);
        if (out === STOPPED) {
          batchRow(run, i, { phase: 'skipped' });
          return null;
        }
        const pos =
          out.kind === 'ok'
            ? positionUnderlying(state.draft.instrumentName, state.instruments, out.result.rows)
            : null;
        batchRow(run, i, statementRow(out, pos && 'key' in pos ? pos.key : ''));
        return out;
      }),
    );
    if (batchRun !== run || disposed) return;
    endBatch(run);
    for (const p of shots) if (p) held.delete(p);
    for (const p of held) p.close();
    held.clear();
    if (state.phase !== 'editing') {
      for (const p of shots) p?.close();
      return;
    }
    applyLegSheets(results, shots);
    if (results.some((r) => r?.kind === 'auth')) set({ error: AUTH_EXPIRED, errorKind: 'auth' });
    pump();
  };

  const swapBulk = async () => {
    const b = bulk;
    if (!b || state.phase !== 'editing') return;
    dropChartNotes();
    const target = swapTargetOf({
      statement: state.statement,
      charts: state.charts,
      slots: state.bulkSlots ?? [],
    });
    const chart = target ? b.slots.get(target) : undefined;
    if (!target || !chart) return;
    if (uncertain !== null) {
      set({ chartBlocked: CHART_LOCKED });
      return;
    }
    // 1 回だけ（押した後は組を解く。入れ替えても読めなければ、選び直し・手入力で直す）
    bulk = null;
    state = { ...state, bulkSlots: [], chartBlocked: null };
    const jobs = [readStatement(chart)];
    jobs.push(slots.setChart(target, b.statement));
    await Promise.all(jobs);
  };

  /**
   * 明細を読み始める（前の明細の後始末・読み直しの戻り先・2 段目へ移って「読み取り中」）。読み取りの世代を返す。1 枚の読み取りと、
   * まとめて読んだ結果を反映するとき（#299）が使う
   */
  const beginStatement = (): number => {
    // 次の明細を選んだら削除の ［元に戻す］ は終わる（#184 R4）
    dropUndo();
    // 足の読み取り・足した直後の ［元に戻す］ も終わる（足した明細の足は残す。#260）
    endLegAdd();
    manualTouched = new Set();
    // 読めた明細があれば、明細から来たもの（読み取りの欄 9 つ。読んだ後に本人が直した値も・明細の足・「明細から」の既定・
    // 自動で選んだ口座）を取り除いてから読む（#184 R5・Q1 = 持ち越さない）。前の明細は読み直しの戻り先に持つ（失敗・キャンセルで
    // 戻す。R6）。読み取りの途中で選び直したときは、前の戻り先（最後に読めた明細）のまま
    const prev = state.statement;
    let draft = state.draft;
    if (prev?.phase === 'ready') {
      dropRollback();
      const snap = takeSnap(prev);
      rollback = snap;
      draft = snap.stripped;
    } else if (prev?.phase !== 'preparing' && prev?.phase !== 'reading') {
      dropRollback();
    }
    detachStatement();
    set({
      error: null,
      readBlocked: null,
      readCancelled: false,
      // 明細を選んだら読み取りを待たずに 2 段目へ（C23。2026-11-21）
      stage: 'review',
      draft,
      statement: {
        phase: 'preparing',
        rows: [],
        index: 0,
        marks: {},
        message: null,
        notice: null,
        preview: null,
        ...(rollback ? { rereading: true as const } : {}),
      },
    });
    return readGen;
  };

  /** 読めた明細を下書きに流し込む（1 枚の読み取りと、まとめて読んだ結果の反映（#299）が使う） */
  const fillStatement = (result: ReadResult) => {
    const st = state.statement;
    // オプションの行は同じ position のまとまりを 1 件に（#118・7.6 の 2）
    const raw = result.rows;
    const units = initialUnits(raw);
    const rows = unitRows(raw, units);
    const row = rows[0];
    if (!st || !row || state.phase !== 'editing') {
      // 明細が外れた・編集中でない: 戻り先の画像を持ち続けない
      dropRollback();
      return;
    }
    // 明細から口座を選ぶ（#66・R4）: 口座 2 つ以上・提案の口座が一覧にある・本人がまだ選んでいないときだけ。
    // 損益・手数料は選んだ口座の通貨で流し込む（R6）
    profile = result.profile;
    const suggested = suggestedAccount(profile, state.accounts, accountTouched);
    const base = suggested === undefined ? state.draft : { ...state.draft, accountId: suggested };
    // 明細から替えた口座は、本人が触らなければ削除・読み直しで選ぶ前に戻す（#184 R1）
    autoAccount =
      suggested !== undefined && suggested !== state.draft.accountId
        ? { from: state.draft.accountId, to: suggested }
        : null;
    const accountCurrency = accountCurrencyIn(state.accounts, base.accountId);
    const priceCurrency = priceCurrencyOf(row);
    const filled = withZone(fillUnit(base, row, { accountCurrency, priceCurrency }), row, raw);
    // 印「自動で選択」は確かな提案のときだけ（提案の口座の通貨が明細の損益と合わなければ印を付けない。デザイン 4）
    const sure =
      suggested !== undefined &&
      pnlFillOf(row.pnlCurrency, accountCurrency, '', priceCurrency).fills;
    // 覚えの無い明細（鍵はあるが覚えが無い・覚えの口座が一覧に無い）で、本人がまだ選んでいない（デザイン 1）
    const firstTime =
      profile !== null &&
      !accountTouched &&
      state.accounts.length >= 2 &&
      !state.accounts.some((a) => a.id === profile?.accountId);
    const { accountId: _oldMark, ...prevMarks } = st.marks;
    const { tz: _oldTz, rereading: _rr, ...stRest } = st;
    set({
      // 読み取りが銘柄・口座を入れ替えたときも為替の規則を当てる（#47 PR-2 の 3 回目の再レビュー 3）
      draft: withFxRule(filled.draft, state.accounts),
      statement: {
        ...stRest,
        ...(filled.tz ? { tz: filled.tz } : {}),
        phase: 'ready',
        rows,
        raw,
        units,
        index: 0,
        marks: {
          ...prevMarks,
          ...filled.marks,
          ...(sure ? { accountId: 'auto' as const } : {}),
        },
        message: null,
        notice: null,
        firstTime,
      },
    });
    // 読めた: 前の明細の戻り先を捨てる（画像を close）
    dropRollback();
  };

  const readImageInner = async (file: Blob) => {
    if (state.phase === 'saved') next();
    if (!deps.prepare) return;
    if (state.phase !== 'editing') {
      set({ readBlocked: state.phase === 'saving' ? READ_BLOCKED.saving : READ_BLOCKED.notReady });
      return;
    }
    const gen = beginStatement();
    const ctl = new AbortController();
    readAbort = ctl;
    let prepared: PrepareResult;
    try {
      prepared = await deps.prepare(file);
    } catch {
      prepared = { ok: false, error: 'not_image' };
    }
    if (gen !== readGen) {
      if (prepared.ok) prepared.image.preview.close();
      return;
    }
    if (!prepared.ok) {
      statementFailed(gen, prepared.error === 'not_image' ? READ_MSG.notImage : READ_MSG.rejected);
      return;
    }
    const { bytes, contentType, preview } = prepared.image;
    const st0 = state.statement;
    if (!st0) {
      preview.close();
      return;
    }
    set({ statement: { ...st0, phase: 'reading', preview } });
    // 送っているチャートの読み取りがあれば終わるのを待つ（AI の読み取りは 1 つずつ。明細が先なので、待っている
    // チャートより前に送る）
    await chartIdle();
    if (gen !== readGen) return;
    try {
      const res = await request(
        READ_PATH,
        { method: 'POST', headers: { 'Content-Type': contentType }, body: bytes as BodyInit },
        { ms: readTimeoutMs, ctl },
      );
      // API が先立てを使った（または使えずにその場で立てた）ので、次の 1 枚のために立て直す（#99 の続き）。
      // AI へ送った応答（200・送り口の失敗の 502 / 504 など）だけ。AI へ送る前に返す 400・403・413・429・503 の後は
      // 送らない（401 は request が投げる）
      if (sentToAi(res.status)) warm(true);
      if (gen !== readGen) return;
      if (res.status !== 200) {
        const kind = readFailureOf(res.status);
        if (kind === 'auth') throw new Failed('auth');
        statementFailed(gen, READ_MSG[kind]);
        return;
      }
      let json: unknown;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      if (gen !== readGen) return;
      const result = parseReadResponse(json);
      if (result === null) {
        statementFailed(gen, READ_MSG.failed);
        return;
      }
      if (result.kind !== 'statement' || result.rows.length === 0) {
        statementFailed(gen, READ_MSG.notStatement);
        return;
      }
      fillStatement(result);
    } catch (e) {
      if (gen !== readGen) return;
      if (kindOf(e) === 'auth') {
        statementFailed(gen, null);
        set({ error: AUTH_EXPIRED, errorKind: 'auth' });
        return;
      }
      // 時間切れ・通信の失敗: API に届いて先立てを使ったかもしれないので立て直す（利用者がやめた・新しい読み取りは
      // 上の世代の確かめで返っている。#99 の続き）
      if (kindOf(e) === 'network') warm(true);
      statementFailed(gen, READ_MSG.failed);
    } finally {
      if (readAbort === ctl) readAbort = null;
    }
  };

  /** 足の読み取りの失敗・やめた: 足も下書きも変えず、決まった文言の 1 文目 +「足は変わっていません。」（R4） */
  const legFailed = (gen: number, notice: string) => {
    if (gen !== legGen) return;
    set({ legAdd: { phase: 'failed', notice, undo: false, ...legPlaceOf() } });
  };
  const legPlaceOf = (): { place?: LegAddPlace } => (legPlace ? { place: legPlace } : {});

  /**
   * 足に追加する（#260・#288）。place = statement は明細の場所から（1 段目の ［明細を追加］・まとめて選んだ 2 枚目から）で、
   * 今の件がオプションのポジションの明細のときだけ（銘柄の欄がまだ一覧に無いオプションでも、明細の足には追加する）
   */
  /** 読み取りに入ったら true（早い return で何もしなかったら false。レビュー 4） */
  const addLegs = async (file: Blob, place: LegAddPlace | null): Promise<boolean> => {
    if (!deps.prepare || state.phase !== 'editing') return false;
    if (place === null ? !state.read.option : !optionStatement(state.statement)) return false;
    if (statementBusy() || state.legAdd?.phase === 'reading') return false;
    if (state.draft.legs.length >= MAX_LEGS) return false;
    endLegAdd(true);
    legPlace = place;
    const gen = legGen;
    const ctl = new AbortController();
    legAbort = ctl;
    set({ legAdd: { phase: 'reading', notice: null, undo: false, ...legPlaceOf() }, error: null });
    await readAddedLegs(file, gen, ctl, deps.prepare);
    return true;
  };

  /**
   * 足した足を下書きに写す（1 枚の ［明細から追加］ と、まとめて読んだ明細（#299）が使う）。決済の時点・注文の種類を合わせ、
   * ［元に戻す］ の戻り先を持つ（sheets = 足した明細の枚数。戻すと通し番号もその分戻す）
   */
  const commitAddedLegs = (legs: Draft['legs'], planNotice: string, sheets: number) => {
    const st = state.statement;
    const marks = st ? st.marks : null;
    const before = state.draft;
    const point = pointAfterAdd({ ...before, legs }, marks, touchedNow());
    // 損益の欄を本人が打った・直した（明細の値でない）: その値を正として追加した行の分を足さない（R5）
    const typed = before.pnlYen.trim() !== '' && st?.marks.pnlYen !== 'read';
    const notice = typed ? `${planNotice}。${ADD_LEGS_MSG.pnlTyped}` : planNotice;
    const pick = pointFields;
    if (pointBase === null) pointBase = { draft: pick(before), marks };
    let undo = {
      before: pick(before),
      after: pick(point.draft),
      marksBefore: marks,
      marksAfter: point.marks,
      sheets,
    };
    set({
      draft: point.draft,
      error: null,
      legAdd: { phase: 'done', notice, undo: true, ...legPlaceOf() },
      ...(st && point.marks ? { statement: { ...st, marks: point.marks } } : {}),
    });
    // set の syncExpiry（C54）が時刻を替えたら、戻すときの「足した直後」もその値
    undo = { ...undo, after: pick(state.draft) };
    const after = state.statement?.marks;
    if (after) undo = { ...undo, marksAfter: after };
    legUndo = undo;
  };

  /** addLegs の読み取りと追加（読み取りに入った後。結果は legAdd に出す） */
  const readAddedLegs = async (
    file: Blob,
    gen: number,
    ctl: AbortController,
    prepare: (file: Blob) => Promise<PrepareResult>,
  ) => {
    // 足に入ったら明細の並びに出す画像（#339。入らなければ finally で閉じる）
    let shot: PreviewHandle | null = null;
    try {
      let prepared: PrepareResult;
      try {
        prepared = await prepare(file);
      } catch {
        prepared = { ok: false, error: 'not_image' };
      }
      if (prepared.ok) shot = prepared.image.preview;
      if (gen !== legGen) return;
      if (!prepared.ok) {
        legFailed(
          gen,
          failedText(prepared.error === 'not_image' ? READ_MSG.notImage : READ_MSG.rejected),
        );
        return;
      }
      const { bytes, contentType } = prepared.image;
      // 送っているチャートの読み取りがあれば終わるのを待つ（AI の読み取りは 1 つずつ）
      await chartIdle();
      if (gen !== legGen) return;
      const res = await request(
        READ_PATH,
        { method: 'POST', headers: { 'Content-Type': contentType }, body: bytes as BodyInit },
        { ms: readTimeoutMs, ctl },
      );
      if (sentToAi(res.status)) warm(true);
      if (gen !== legGen) return;
      if (res.status !== 200) {
        const kind = readFailureOf(res.status);
        if (kind === 'auth') throw new Failed('auth');
        legFailed(gen, failedText(READ_MSG[kind]));
        return;
      }
      let json: unknown;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      if (gen !== legGen) return;
      // 応答の明細の特徴（profile）は使わない: 口座を選び直さず、覚えない（R4・KEEP-2）
      const result = parseReadResponse(json);
      if (result === null) {
        legFailed(gen, failedText(READ_MSG.failed));
        return;
      }
      if (result.kind !== 'statement' || result.rows.length === 0) {
        legFailed(gen, failedText(READ_MSG.notStatement));
        return;
      }
      if (state.phase !== 'editing') return;
      const plan = planAddLegs({
        legs: state.draft.legs,
        instrumentName: state.draft.instrumentName,
        instruments: state.instruments,
        rows: result.rows,
        sheet: legSheets + 1,
        zone: statementZone ?? rememberedZone(),
      });
      if (plan.kind !== 'added') {
        legFailed(gen, plan.notice);
        return;
      }
      legSheets++;
      if (shot) {
        sheetShots.add(legSheets, shot);
        shot = null;
        syncShots();
      }
      commitAddedLegs(plan.legs, plan.notice, 1);
    } catch (e) {
      if (gen !== legGen) return;
      if (kindOf(e) === 'auth') {
        legFailed(gen, failedText(READ_MSG.failed));
        set({ error: AUTH_EXPIRED, errorKind: 'auth' });
        return;
      }
      if (kindOf(e) === 'network') warm(true);
      legFailed(gen, failedText(READ_MSG.failed));
    } finally {
      shot?.close();
      if (legAbort === ctl) legAbort = null;
      pump();
    }
  };
  /** 1 枚なら今のまま、2 枚以上ならまとめて読む（#299） */
  const addLegsFrom = async (files: Blob | readonly Blob[], place: LegAddPlace | null) => {
    const list: readonly Blob[] = files instanceof Blob ? [files] : files;
    const [one] = list;
    if (list.length >= 2) await addLegsBatch(list, place);
    else if (one) await addLegs(one, place);
  };
  const addLegsFromStatement = (files: Blob | readonly Blob[]) => addLegsFrom(files, null);
  const addStatementLegs = (files: Blob | readonly Blob[]) => addLegsFrom(files, 'statement');

  const undoAddLegs = () => {
    const u = legUndo;
    if (!u || state.phase !== 'editing') return;
    legUndo = null;
    // 足した後に本人が直した欄（足した直後の値と違う欄）は今のまま
    const back: Record<string, unknown> = undoAddPatch(state.draft, u.before, u.after);
    const st = state.statement;
    let marks = st?.marks;
    if (st && u.marksBefore && u.marksAfter) {
      const m: Partial<Record<DraftField, FieldMark>> = { ...st.marks };
      for (const f of ['entryTime', 'exitTime', 'exitReason'] as const) {
        if (st.marks[f] !== u.marksAfter[f] || back[f] === undefined) continue;
        if (u.marksBefore[f] === undefined) delete m[f];
        else m[f] = u.marksBefore[f];
      }
      marks = m;
    }
    legSheets = Math.max(0, legSheets - u.sheets);
    if (u.sheets > 0) {
      sheetShots.trim(legSheets);
      syncShots();
    }
    if (!((back.legs as Draft['legs'] | undefined) ?? state.draft.legs).some(fromAddedStatement)) {
      pointBase = null;
    }
    const { legAdd: _gone, ...rest } = state;
    state = rest;
    set({
      draft: { ...state.draft, ...(back as Partial<Draft>) },
      error: null,
      ...(st && marks ? { statement: { ...st, marks } } : {}),
    });
  };

  /** チャートの枠を変えてよいか（保存の後なら次の取引へ。変えられなければ知らせて false） */
  const chartsEditable = (): boolean => {
    if (state.phase === 'saved') next();
    if (!deps.prepare) return false;
    if (state.phase !== 'editing') {
      set({ readBlocked: state.phase === 'saving' ? READ_BLOCKED.saving : READ_BLOCKED.notReady });
      return false;
    }
    if (uncertain !== null) {
      set({ chartBlocked: CHART_LOCKED });
      return false;
    }
    return true;
  };

  const setChart = async (slot: AnySlot, file: Blob, dropped = 0) => {
    if (!chartsEditable()) return;
    cancelBatch();
    // 差し替えたらその枠の時間足は選び直し（前のチャートの足が残って、誤って「時間足を変えた」にしない）
    unbulkSlot(slot);
    state = {
      ...state,
      error: null,
      readBlocked: null,
      chartBlocked: null,
      chartDropped: dropped,
      chartUnread: 0,
    };
    await slots.setChart(slot, file);
  };

  /**
   * チャートの枠で 2 枚以上選んだ（#301・C87）: 入れられる枚数だけ時間足を同時に（BATCH_PARALLEL 本まで）読み、全部終わってから
   * 1 枚目を押した枠、2 枚目からを空いている枠へ一度に置く（途中は枠も時間足も変えない）。描き直せなかった画像は枠を取らない
   */
  const setCharts = async (slot: AnySlot, files: readonly Blob[]) => {
    const [one] = files;
    if (files.length <= 1) {
      if (one) await setChart(slot, one);
      return;
    }
    if (!chartsEditable() || !deps.prepare) return;
    cancelBatch();
    const fill = () => ({ charts: state.charts ?? {}, extras: state.extras ?? [] });
    const { sent, dropped } = splitByCapacity(files, chartFillTargets(slot, fill()));
    const [only] = sent;
    if (sent.length <= 1) {
      if (only) await setChart(slot, only, dropped);
      return;
    }
    state = { ...state, chartDropped: 0, chartUnread: 0 };
    const run = startBatch(
      'charts',
      sent.map((): BatchRow => ({ kind: 'chart', phase: 'waiting', result: null })),
    );
    // 明細・足の読み取りとチャートの 1 枚の読み取りが終わるまで、行は「待っています」のまま（同時は全体で 2 本まで）。待っている間は
    // シートの先頭に待っている先の 1 行（止まって見えないように。#301 の再レビュー R2）
    if (othersReading()) {
      setBatchWait(run, statementBusy() ? 'statement' : 'legs');
      await othersIdle();
    }
    if (slots.reading()) setBatchWait(run, 'chart');
    await chartIdle();
    if (batchRun !== run || disposed) return;
    setBatchWait(run, null);
    const items = await readChartBatch({
      files: sent,
      prepare: deps.prepare,
      request,
      readTimeoutMs,
      runner: run.runner,
      row: (i, patch) => batchRow(run, i, patch),
      hold: (prepared) => holdPrepared(run, prepared),
    });
    if (batchRun !== run || disposed) return;
    endBatch(run);
    if (state.phase !== 'editing' || uncertain !== null) {
      for (const p of run.previews) p.close();
      run.previews.clear();
      set({});
      return;
    }
    // ここから同じ 1 回で置く（押した枠 → 空いている枠。#301 の R3）
    const targets = chartFillTargets(slot, fill());
    const { items: live, unread } = placeable(items);
    let lost = dropped;
    let auth = false;
    for (const [i, item] of live.entries()) {
      const target = targets[i];
      const to = target?.kind === 'slot' ? target.slot : target ? slots.addExtra() : null;
      if (!to) {
        lost++;
        continue;
      }
      unbulkSlot(to);
      run.previews.delete(item.image.preview);
      slots.place(to, item.image, item.read);
      if (item.read?.kind === 'auth') auth = true;
    }
    for (const p of run.previews) p.close();
    run.previews.clear();
    if (items.some((x) => x?.read?.kind === 'auth')) auth = true;
    set({
      chartDropped: lost,
      chartUnread: unread,
      ...(auth ? { error: AUTH_EXPIRED, errorKind: 'auth' as const } : {}),
    });
    pump();
  };

  const removeChart = (slot: AnySlot) => {
    if (state.phase !== 'editing') return;
    const isExtraRow = state.extras?.some((e) => e.slot === slot) ?? false;
    if (!state.charts?.[slot] && !isExtraRow) return;
    if (uncertain !== null) {
      set({ chartBlocked: CHART_LOCKED });
      return;
    }
    unbulkSlot(slot);
    state = { ...state, error: null, chartDropped: 0, chartUnread: 0 };
    slots.remove(slot);
  };

  const next = () => {
    const saved = state.saved;
    if (state.phase !== 'saved' || !saved) return;
    draftGen++;
    dropBulk();
    endLegAdd();
    resetSheets();
    manualTouched = new Set();
    set(
      {
        phase: 'editing',
        stage: 'input',
        error: null,
        manual: false,
        readCancelled: false,
        chartDropped: 0,
        chartUnread: 0,
        ...withBaseline(
          applyDraft(EMPTY_DRAFT, {
            type: 'reset',
            values: { ...defaults, exitTime: toLocalInput(floorToMinute(now())) },
          }),
        ),
      },
      true,
    );
  };

  const doSave = async () => {
    const read = state.read;
    const body = read.body;
    if (state.phase !== 'editing' || !read.canSave || body === undefined) return;
    // 記録したら削除の ［元に戻す］ は終わる（#184 R4）。足した直後の ［元に戻す］ も（#260）
    dropUndo();
    endLegAdd();
    // 終わっていない時間足の読み取りは止めて結果を捨てる（時間足は利用者が選んだ値か空のまま記録する。#27）
    const stopped = slots.stopReads();
    if (stopped.length > 0) state = { ...state, ...slots.view() };
    set({ phase: 'saving', error: null });
    try {
      const inst = await resolveInstrument(
        read.instrument.name,
        read.instrument.matchedId,
        read.instrument.create,
      );
      // 足した銘柄は保存に失敗しても一覧に残す（次に押したときに同じ名前を足し直さない）
      if (inst.instruments !== state.instruments) set({ instruments: inst.instruments });
      const extraCharts = extrasBody(state.extras ?? [], (x) => slots.has(x));
      const record: TradeRecord = {
        ...body,
        instrumentId: inst.id,
        ...(extraCharts ? { extraCharts } : {}),
      };
      let trade: StoredTrade | undefined;
      if (uncertain !== null && canonical(uncertain) === canonical(record)) {
        trade = await findDelivered(record);
      }
      if (trade === undefined) {
        // チャートがあれば取引と一緒に 1 要求（multipart）。無ければ今の JSON
        const uploads = slots.uploads();
        const withCharts = Object.keys(uploads).length > 0;
        try {
          const res = await request(
            '/api/trades',
            withCharts
              ? { method: 'POST', body: tradeFormData(record, uploads) }
              : { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(record) },
            withCharts ? { ms: Math.max(CHART_SAVE_TIMEOUT_MS, chartSaveTimeoutMs(uploads)) } : {},
          );
          uncertain = null;
          trade = await getJson<StoredTrade>(res, 201);
        } catch (e) {
          if (kindOf(e) === 'network') uncertain = record;
          throw e;
        }
      }
      uncertain = null;
      const found = trade;
      // 覚える（#66・R5）: 明細から作った下書きを記録したら、鍵 → その取引の口座を上書きで覚える。失敗は黙って捨てる
      // （記録は成功のまま・知らせを出さない）。鍵が無ければ送らない
      const fromStatement = state.statement?.phase === 'ready';
      const learnedId = learnedAccountId(accountIdOf(found.record));
      // 記録の後の 1 行（デザイン 5）: 覚えが無かった・覚えと違う口座で記録したとき（口座 2 つ以上だけ）
      const learned =
        fromStatement &&
        profile !== null &&
        state.accounts.length >= 2 &&
        profile.accountId !== learnedId;
      if (fromStatement && profile) {
        learn(profile.key, learnedId);
        profile = { ...profile, accountId: learnedId };
      }
      if (learned) learnedInStatement = true;
      const learnedOnce = learnedInStatement;
      // 明細の行なら、同じ明細から保存した取引に足す（最後の行の後のシートで、保存した行すべてに心理を付ける。#156 R4）
      const inStatement = state.statement?.phase === 'ready';
      if (inStatement) statementSaved = [...statementSaved, found];
      const savedTrades = inStatement ? statementSaved : [found];
      const name = inst.instruments.find((i) => i.id === found.record.instrumentId)?.name ?? '';
      defaults = {
        instrumentName: name,
        quantity: formatPlain(found.record.entries[0].quantity),
        accountId: accountIdOf(found.record),
      };
      // 保存したチャートは捨てる（次の取引・次の行の枠は空。1 取引 = その取引のチャート）
      clearCharts();
      // 明細の残りの行があれば、次の行で下書きを作り直す（C20。R7）。保存した取引の下書きは終わり（#306 のレビュー B1）
      draftGen++;
      const st = state.statement;
      if (st && st.phase === 'ready' && st.index + 1 < st.rows.length) {
        const saved = st.index;
        showRow(st, saved + 1, rowSaved(saved, st.rows.length, rowUnitOf(st)));
        return;
      }
      endStatement();
      set({
        phase: 'saved',
        readCancelled: false,
        saved: {
          trade: found,
          trades: savedTrades,
          instrumentName: name,
          summary: summarize(found),
          accountName: accountNameOf(accountIdOf(found.record), state.accounts),
          accountCount: state.accounts.length,
          ...(learnedOnce ? { learned: true } : {}),
        },
        error: null,
        chartBlocked: null,
      });
    } catch (e) {
      const kind = kindOf(e);
      set({ phase: 'editing', error: messageOf(kind), errorKind: kind });
      // 記録が失敗して編集に戻った: 記録の前に止めた時間足の読み取りを送り直す（1 つずつ・明細が先の順のまま。#27 R1）
      slots.requeue(stopped);
    }
  };

  /** 明細の特徴の鍵 → 口座を覚える（PUT /api/statement-profiles/{鍵}。待たない・失敗は捨てる。#66） */
  const learn = (key: string, accountId: string) => {
    const path = profilePath(key);
    if (path === undefined) return;
    void request(path, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify({ accountId }),
    }).catch(() => undefined);
  };

  /** 足す欄の誤り（名前が空の誤りは [足す] を押した後だけ。API の 409 の名前は重複） */
  const addErrors = (draft: NewAccountDraft, accounts: readonly AccountRecord[]) => {
    const r = readNewAccountDraft(draft, accounts);
    const errors: Partial<Record<AccountField, string>> = { ...r.errors };
    if (errors.name === ACCOUNT_MSG.nameRequired && !addTried) delete errors.name;
    if (!errors.name && accountTaken !== null && nameKeyOf(draft.name) === accountTaken) {
      errors.name = ACCOUNT_MSG.duplicateName;
    }
    return { reading: r, errors };
  };

  const setAdd = (patch: Partial<AddAccountState>) => {
    const cur = state.addAccount;
    if (!cur) return;
    const next = { ...cur, ...patch };
    set({ addAccount: { ...next, errors: addErrors(next.draft, state.accounts).errors } });
  };

  const closeAdd = () => {
    const { addAccount: _closed, ...rest } = state;
    state = rest;
  };

  const doAddAccount = async () => {
    const cur = state.addAccount;
    if (state.phase !== 'editing' || !cur || cur.saving) return;
    addTried = true;
    const { reading, errors } = addErrors(cur.draft, state.accounts);
    const body = Object.keys(errors).length === 0 ? reading.body : null;
    if (body === null) {
      setAdd({ message: null });
      return;
    }
    const key = nameKeyOf(body.name);
    const { auth: _a, ...base } = cur;
    set({ addAccount: { ...base, errors: {}, saving: true, message: null } });
    const finish = (patch: Partial<AddAccountState>) => {
      const c = state.addAccount;
      if (!c) return;
      const { auth: _x, ...rest } = c;
      set({
        addAccount: {
          ...rest,
          saving: false,
          ...patch,
          errors: addErrors(c.draft, state.accounts).errors,
        },
      });
    };
    /** 足せた: 一覧に足して選び、欄を閉じる（下書きのほかの欄・明細・チャートはそのまま。B5） */
    const added = (accounts: AccountRecord[], id: string) => {
      addTried = false;
      accountTaken = null;
      uncertainAccount = null;
      closeAdd();
      // その場で足して選んだ口座も本人が選んだ口座（提案で上書きしない。#66・S10）
      if (state.statement) accountTouched = true;
      const moved = withFxRule({ ...state.draft, accountId: id }, accounts);
      const changed = afterAccountChange(moved, accounts);
      const st = changed.statement ?? state.statement;
      set({
        accounts,
        ...changed,
        ...(st
          ? { statement: { ...st, marks: markEdited(st.marks, 'accountId'), firstTime: false } }
          : {}),
      });
    };
    try {
      let res: Response;
      try {
        res = await request('/api/accounts', {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify(body),
        });
      } catch (e) {
        if (kindOf(e) === 'network') uncertainAccount = key;
        throw e;
      }
      if (res.status === 409) {
        // 前の [足す] が届いていた（時間切れ・通信の失敗の後）なら、その口座を足せたものとして選ぶ
        const wasUncertain = uncertainAccount === key;
        uncertainAccount = null;
        const list = await getJson<{ items: AccountRecord[] }>(await request('/api/accounts'), 200);
        if (!Array.isArray(list.items)) throw new Failed('other');
        const accounts = sortAccounts(list.items);
        const hit = accounts.find((a) => nameKeyOf(a.name) === key);
        if (wasUncertain && hit) {
          added(accounts, hit.id);
          return;
        }
        accountTaken = key;
        set({ accounts });
        finish({ message: null });
        return;
      }
      const created = await getJson<AccountRecord>(res, 201);
      added(sortAccounts([...state.accounts, created]), created.id);
    } catch (e) {
      const kind = kindOf(e);
      finish(
        kind === 'auth'
          ? { message: AUTH_EXPIRED, auth: true }
          : { message: kind === 'network' ? ACCOUNT_ADD_NETWORK_FAILED : ACCOUNT_ADD_FAILED },
      );
    }
  };

  const self: RecordController = {
    getState: () => state,
    readAfter(action) {
      const next = { ...state, draft: applyDraft(state.draft, action) };
      return readDraft(next.draft, draftCtxOf(next));
    },
    draftKey: () => `${readGen}:${draftGen}`,
    fillMemo(fields) {
      const st = state.statement;
      return {
        draft: Object.fromEntries(fields.map((f) => [f, state.draft[f]])) as Partial<Draft>,
        marks: st ? Object.fromEntries(fields.map((f) => [f, st.marks[f]])) : null,
        touched: fields.filter((f) => touched.has(f)),
        manualTouched: fields.filter((f) => manualTouched.has(f)),
        gapSlip: state.draft.gapSlip,
      };
    },
    restoreFill(memo, fields) {
      if (state.phase !== 'editing') return;
      const values: Partial<Record<DraftField, unknown>> = {};
      for (const f of fields) values[f] = memo.draft[f];
      // 案を入れて「窓・滑りでしたか」の問いが消え、答えが消えた: 問いが戻れば答えも戻す（#306 のレビュー N1）
      if (state.draft.gapSlip === 'unanswered' && memo.gapSlip !== 'unanswered') {
        values.gapSlip = memo.gapSlip;
      }
      for (const f of fields) {
        if (memo.touched.includes(f)) touched.add(f);
        else touched.delete(f);
        if (memo.manualTouched.includes(f)) manualTouched.add(f);
        else manualTouched.delete(f);
      }
      const st = state.statement;
      let marks = st?.marks;
      if (st && memo.marks) {
        const m: Partial<Record<DraftField, FieldMark>> = { ...st.marks };
        for (const f of fields) {
          const was = memo.marks[f];
          if (was === undefined) delete m[f];
          else m[f] = was;
        }
        marks = m;
      }
      set({
        draft: { ...state.draft, ...(values as Partial<Draft>) },
        ...(st && marks ? { statement: { ...st, marks } } : {}),
        error: null,
      });
    },
    subscribe(fn) {
      listeners.add(fn);
      fn(state);
      return () => {
        listeners.delete(fn);
      };
    },
    load,
    openAddAccount() {
      if (state.phase !== 'editing' || state.addAccount) return;
      addTried = false;
      accountTaken = null;
      set({
        addAccount: { draft: EMPTY_NEW_ACCOUNT, errors: {}, saving: false, message: null },
      });
    },
    closeAddAccount() {
      if (!state.addAccount || state.addAccount.saving) return;
      addTried = false;
      accountTaken = null;
      closeAdd();
      set({});
    },
    setNewAccount(field, value) {
      const cur = state.addAccount;
      if (!cur || cur.saving) return;
      if (field === 'name' && value.trim() === '') addTried = false;
      setAdd({ draft: { ...cur.draft, [field]: value }, message: null });
    },
    addAccount() {
      if (addingAccount) return addingAccount;
      const p = doAddAccount().finally(() => {
        addingAccount = null;
      });
      addingAccount = p;
      return p;
    },
    update(action) {
      if (state.phase !== 'editing') return;
      // チャートの時間足を利用者が選んだ: 後で届く読み取りで上書きせず、読み取りの印と知らせを消す（#27）
      if (action.type === 'set') {
        for (const slot of ['entry', 'exit'] as const) {
          if (action.field !== CHART_TIMEFRAME_FIELD[slot]) continue;
          slots.touch(slot, action.value as Timeframe | null);
          state = { ...state, ...slots.view() };
          dropChartNotes();
        }
      }
      const st = state.statement;
      if (action.type === 'set') {
        // 明細が無い間に触った欄（#260 の R6）。足の操作をしたら足した直後の ［元に戻す］ は終わる
        if (!st) manualTouched.add(action.field);
        if (action.field === 'legs') dropLegNotice();
      }
      // 口座・銘柄を替えて為替が意味を失ったら、打った為替を空にする（#47 PR-2。fxStale の規則）
      let nextDraft = withFxRule(
        applyDraft(state.draft, action),
        state.accounts,
        action.type === 'set' && action.field === 'fxRate',
      );
      // 足を消した・直した: 決済の時点を決めていた追加の足でなくなったら、追加で替えた欄を戻す（#260 のレビュー N2）
      if (action.type === 'set' && action.field === 'legs' && pointBase !== null) {
        const moved = repoint(nextDraft, st?.marks ?? null);
        if (moved.draft !== nextDraft) {
          nextDraft = moved.draft;
          if (st && moved.marks) state = { ...state, statement: { ...st, marks: moved.marks } };
        }
      }
      // 削除の後に本人が選んだ答え・口座も、［元に戻す］・次の明細の提案で上書きしない（#184 R2）
      if (!st && undoSnap && action.type === 'set') {
        if (action.field === 'accountId') accountTouched = true;
        else touched.add(action.field);
      }
      if (st && action.type === 'set' && action.field === 'accountId') {
        // 口座は読み取りの欄ではない（触った欄に入れない）。通貨が変われば損益・手数料を合わせる。
        // 本人が選んだので、この明細では提案を使わず、印「自動で選択」は外す（「直した」にはしない。#66・R4・S3）
        accountTouched = true;
        const moved = afterAccountChange(nextDraft, state.accounts);
        const base = moved.statement ?? st;
        const marks = markEdited(base.marks, 'accountId');
        set({
          ...moved,
          statement: { ...base, marks, firstTime: false },
          error: null,
          readBlocked: null,
          chartBlocked: null,
        });
        return;
      }
      if (st && action.type === 'set') {
        touched.add(action.field);
        const marks = markEdited(st.marks, action.field);
        set({
          draft: nextDraft,
          error: null,
          readBlocked: null,
          chartBlocked: null,
          ...(marks === st.marks ? {} : { statement: { ...st, marks } }),
        });
        return;
      }
      set({
        draft: nextDraft,
        error: null,
        readBlocked: null,
        chartBlocked: null,
      });
    },
    save() {
      if (inflight) return inflight;
      const p = doSave().finally(() => {
        inflight = null;
      });
      inflight = p;
      return p;
    },
    next,
    readImage,
    pickMany,
    setCharts,
    swapBulk,
    setChart,
    removeChart,
    addExtraChart() {
      if (state.phase === 'saved') next();
      if (state.phase !== 'editing') return null;
      if (uncertain !== null) {
        set({ chartBlocked: CHART_LOCKED });
        return null;
      }
      state = { ...state, error: null, chartBlocked: null };
      dropChartNotes();
      return slots.addExtra();
    },
    setExtraTimeframe(slot, value) {
      if (state.phase !== 'editing') return;
      dropChartNotes();
      slots.setExtraTimeframe(slot, value);
    },
    setExtraNote(slot, note) {
      if (state.phase !== 'editing') return;
      slots.setExtraNote(slot, note);
    },
    cancelRead() {
      const st = state.statement;
      if (!st || (st.phase !== 'preparing' && st.phase !== 'reading')) return;
      // 別の明細の読み直しなら、選ぶ前の明細の状態に戻す（#184 R6）
      const snap = rollback;
      if (snap) {
        rollback = null;
        restore(snap, { kind: 'cancelled' });
        set({ readCancelled: true });
        pump();
        return;
      }
      endStatement();
      // 明細の行に「読み取りをキャンセルしました」を出す（読み取りの値・画像は捨てたまま。#166 R1）
      set({ readCancelled: true });
      pump();
    },
    removeStatement() {
      const st = state.statement;
      if (state.phase !== 'editing' || st?.phase !== 'ready') return;
      dropUndo();
      dropBulk();
      endLegAdd();
      const snap = takeSnap(st);
      undoSnap = snap;
      detachStatement();
      set({
        draft: snap.stripped,
        error: null,
        readBlocked: null,
        readCancelled: false,
        statementRemoved: true,
      });
    },
    undoRemoveStatement() {
      const snap = undoSnap;
      if (!snap || state.phase !== 'editing' || state.statement) return;
      undoSnap = null;
      restore(snap);
    },
    acceptChartTimeframe(slot) {
      const c = state.charts?.[slot];
      if (state.phase !== 'editing' || !c?.readSuggest) return;
      state = { ...state, error: null };
      slots.accept(slot);
    },
    chooseTimeZone(id) {
      const st = state.statement;
      const tz = st?.tz;
      if (st?.phase !== 'ready' || !tz || state.phase !== 'editing') return;
      const row = st.rows[st.index];
      if (!row) return;
      const a = applyZone(state.draft, st.marks, row, id, tz.fields);
      if (a.gaps.length > 0) {
        // その時間帯に無い時刻: 欄は変えず、理由を出す（Z5）。覚えない
        set({ statement: { ...st, tz: { ...tz, gap: id } } });
        return;
      }
      statementZone = id;
      try {
        deps.zoneMemory?.write(id);
      } catch {
        // 覚えられなくてもその場では当てる
      }
      set({
        draft: row.legs
          ? { ...a.draft, legs: legsWithZone(a.draft.legs, st.raw ?? [], id) }
          : a.draft,
        statement: {
          ...st,
          marks: a.marks,
          tz: { ...tz, choice: id, remembered: false, otherOpen: isOtherZone(id), gap: null },
        },
      });
    },
    openOtherZones() {
      const st = state.statement;
      const tz = st?.tz;
      if (st?.phase !== 'ready' || !tz || state.phase !== 'editing' || tz.otherOpen) return;
      const row = st.rows[st.index];
      if (!row) return;
      const u = unapplyZone(state.draft, st.marks, row, tz.fields);
      set({
        draft: row.legs
          ? { ...u.draft, legs: legsWithZone(u.draft.legs, st.raw ?? [], null) }
          : u.draft,
        statement: {
          ...st,
          marks: u.marks,
          tz: { ...tz, choice: null, remembered: false, otherOpen: true, gap: null },
        },
      });
    },
    skipRow() {
      const st = state.statement;
      if (st?.phase !== 'ready' || state.phase !== 'editing') return;
      if (st.index + 1 < st.rows.length) {
        showRow(st, st.index + 1, rowSkipped(st.index, st.rows.length, rowUnitOf(st)));
        return;
      }
      // 最後の行を飛ばした: 読み取りを終えて、空の下書き（既定 = 今保存した取引か開いたとき）に戻す
      endStatement();
      endLegAdd();
      resetSheets();
      manualTouched = new Set();
      clearCharts();
      set({
        error: null,
        manual: false,
        stage: 'input',
        ...withBaseline(
          applyDraft(EMPTY_DRAFT, {
            type: 'reset',
            values: { ...defaults, exitTime: toLocalInput(floorToMinute(now())) },
          }),
        ),
        statement: {
          phase: 'done',
          rows: [],
          index: 0,
          marks: {},
          message: null,
          notice: ROWS_DONE,
          preview: null,
        },
      });
    },
    splitLeg(legIndex) {
      const st = state.statement;
      if (st?.phase !== 'ready' || state.phase !== 'editing' || !st.raw || !st.units) return;
      const leg = state.draft.legs[legIndex];
      // 追加した明細の足は 1 枚目の明細の行ではないので分けない（#260）
      if (leg?.read === undefined || !fromMainStatement(leg)) return;
      const units = splitUnit(st.raw, st.units, st.index, leg.read.raw);
      if (units === null) return;
      regroup(st, units, POSITION_SPLIT(st.index + 2, units.length));
    },
    mergeNextPosition() {
      const st = state.statement;
      if (st?.phase !== 'ready' || state.phase !== 'editing' || !st.raw || !st.units) return;
      const j = nextPositionIndex(st.raw, st.units, st.index);
      const units = mergeNext(st.raw, st.units, st.index);
      if (j === null || units === null) return;
      regroup(st, units, POSITION_MERGED(st.units[j]?.length ?? 0));
    },
    addLegsFromStatement,
    addStatementLegs,
    cancelBatch,
    cancelLegRead() {
      if (state.legAdd?.phase !== 'reading') return;
      legGen++;
      legAbort?.abort();
      legAbort = null;
      set({
        legAdd: { phase: 'failed', notice: ADD_LEGS_MSG.cancelled, undo: false, ...legPlaceOf() },
      });
      pump();
    },
    undoAddLegs,
    removeAddedSheet(sheet, place) {
      if (state.phase !== 'editing' || batchRun || state.legAdd?.phase === 'reading') return;
      const before = state.draft;
      const legs = withoutSheet(before.legs, sheet);
      const removed = before.legs.length - legs.length;
      if (removed === 0) return;
      const marksBefore = state.statement?.marks ?? null;
      // 足の削除と同じ道（決済の時点の戻し・損益の切り替え。#260 のレビュー N2・#336）
      self.update({ type: 'set', field: 'legs', value: legs });
      if (state.draft === before) return;
      legPlace = place ?? null;
      legUndo = {
        before: pointFields(before),
        after: pointFields(state.draft),
        marksBefore,
        marksAfter: state.statement?.marks ?? null,
        sheets: 0,
      };
      set({
        legAdd: {
          phase: 'done',
          notice: sheetRemovedNotice(`明細 ${sheet + 1}`, removed),
          undo: true,
          removed: true,
          ...legPlaceOf(),
        },
      });
    },
    dismissLegAdd() {
      if (!state.legAdd || state.legAdd.phase === 'reading') return;
      if (state.legAdd.place === 'statement') return;
      dropLegNotice();
      set({});
    },
    startManual() {
      if (state.phase !== 'editing') return;
      if (state.manual === true && state.stage === 'review') return;
      draftGen++;
      dropBulk();
      // キャンセルの文は手入力の要約に持ち込まない（#166）
      set({ manual: true, stage: 'review', readCancelled: false });
    },
    setStage(stage) {
      if (state.phase !== 'editing' || state.stage === stage) return;
      set({ stage });
    },
    refreshWarm() {
      if (!warmMissed && warmSentAt !== null && now() - warmSentAt < WARM_REFRESH_MS) return;
      warm();
    },
    setOnScreen(on) {
      onScreen = on;
      // 画面を離れた（✕ を含む）ら削除の ［元に戻す］ は終わり、画像を捨てる（#184 R4）
      if (!on && undoSnap) {
        dropUndo();
        set({});
      }
    },
    dispose() {
      disposed = true;
      cancelBatch();
      dropUndo();
      endLegAdd();
      endStatement();
      clearCharts();
      sheetShots.clear();
    },
  };
  return self;
}
