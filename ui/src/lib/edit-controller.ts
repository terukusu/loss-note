// 取引を編集画面の通信と状態（Issue #9 契約 U-3。設計書 C36・4 章の冒頭・7.5、ADR-0004 決定 5・ADR-0006 決定 7）。
// DOM を持たない。画面（pages/TradeEdit.tsx）は購読して描くだけ。
// - 開いたら取引・銘柄・口座を並行に読み、保存した値の入った下書きを作る（edit-form.ts）。404 = notFound、
//   建てが複数・建てごとの LC の取引 = blocked
// - 下書きのたびに、写した資金・許容リスク（口座を付け替えたら付け替え先の今の値。#47）で判定・R・リスクを出し直す
//   （readDraft + editPreview）
// - 保存は PUT（JSON。チャートの変更があれば multipart）。1 回押して 1 件（実行中は同じ Promise）。PUT は冪等なので、
//   時間切れの後に送り直してよい。チャートの無い枠の時間足は本文に入らない（orphanTimeframes をその旨として出す）
// - 今の値で計算し直す（#31）: 写した値と取引の口座・銘柄の今の値が違えば offer（違う値と判定・R・リスクの 前 → 後）を出す。
//   setRefresh(true) で「今の値」を選ぶとプレビューは今の値で出し、保存の PUT に ?snapshot=current を付ける（選ばなければ付けない。
//   C36）。違いが無くなったら（口座・銘柄を付け替えた等）選択も戻す。保存の前に口座・銘柄を読み直し、開いてから今の値が
//   変わっていたら保存せずに知らせる（見せた値と違う値で保存しない）
// - 失敗は決まった文言だけ（応答の本文・例外の文字を持たない）。下書きは記憶の中だけ（端末の保存先・URL・履歴に書かない）
// - 通貨の違う口座へ付け替えたら損益・手数料を空に戻し（currencyCleared）、元の通貨の口座へ戻したら開いたときの値に戻す
//   （#47 PR-2・A9・U33。保存済みの値は元の口座の通貨の金額なので、別の通貨の口座に持ち込まない）
// - チャート（#89）: 保存済みのチャートを読み戻してプレビューに置き（chart-slots.ts。記録する画面と同じもの）、追加・
//   差し替え・削除・付属の枠ができる。変更は [保存する] まで送らない。保存は取引の欄とチャートの変更を 1 要求
//   （PUT の multipart: 差し替え・足す画像 + 外す枠）で、API が 1 トランザクションで書く（失敗すれば取引もチャートも前のまま）。
//   [キャンセル]・画面を離れると捨てる（dispose でプレビューを閉じる）。足した枠の時間足は空から読み取りで埋める。
//   2 枠を差し替えたときは前に保存した時間足を残し、読めたら置き換える（失敗で終われば「前のチャートの時間足のまま」）。
//   読み取りの途中で保存したら、その枠は「指定なし」で保存する（#89 N2）。removeChart は利用者が [削除] した枠だけ。
//   判定のプレビューは今の枠（チャートの有無）で出し直す（保存の帯の「判定: 前 → 後」）
// - ［明細から追加］（#263・設計書 C82・C73）: 足を持つ取引で、明細の画像を 1 枚読み（記録する画面と同じ入口・1 日の上限）、
//   取引の原資産のオプションの行を今の足の後ろに追加する（statement-add-legs.ts の planAddLegs）。保存済みの足・LC・口座・
//   明細の特徴の覚え・端末の時間帯は変えない。損益・手数料は readDraft が決める（開いたときの足が変わっていなければ保存済みの
//   値 + 追加した行。4.7）。決済の時点が追加した足になったら、決済の時刻（この編集で触っていなければ）・注文の種類・逆指値を
//   入れたかをその足の値にする（決済の理由は保存した値のまま）。読み取り中は保存しない・チャートの時間足の読み取りは後
// - 答えを入れる形（mode: 'answer'。#370・設計書 C106）: 振り返り待ちの取引だけを開き、答えの欄が空の下書き（draftFromPending）から
//   始める。保存は答えをすべて本文から取る mergeAnswer と PUT の ?expect=pending（ほかの画面で埋めた後は 409 notPending で何も
//   書かない = blocked の ANSWER_TAKEN、消した後は 404 = ANSWER_DELETED）。今の値の再計算（#31）は出さない。既定の 'edit' は今のまま
import {
  type AccountRecord,
  type AnsweredTrade,
  accountCurrencyOf,
  type BarsRequest,
  type BarsSummary,
  type ChartPrices,
  type InstrumentRecord,
  isAnswered,
  isPendingReview,
  type PendingTradeRecord,
  type StoredTrade,
  type TradeRecord,
} from '../../../core/record';
import type { Timeframe } from '../../../core/trade';
import { sortAccounts } from './accounts';
import {
  BATCH_RESULT,
  BATCH_SAVE_NOTICE,
  type BatchRow,
  type BatchState,
  type BatchWait,
  batchLegsNotice,
  type LegSheetOutcome,
  statementDoneText,
  statementFailText,
} from './batch-read';
import { type BatchRunner, createBatchRunner, STOPPED } from './batch-runner';
import { chartFillTargets, placeable, readChartBatch, splitByCapacity } from './chart-batch';
import { filledFields, type PriceDraftField, withChartPrices } from './chart-price';
import { CHART_READ_TIMEOUT_MS } from './chart-read';
import {
  type ChartSlots,
  type ChartSlotsChange,
  type ChartsState,
  createChartSlots,
  keptReadingSlots,
} from './chart-slots';
import {
  ALL_SLOTS,
  type AnySlot,
  CHART_TIMEFRAME_FIELD,
  type ChartSlot,
  chartSaveTimeoutMs,
  type ExtraEntry,
  type ExtraSlot,
  extraNoteErrors,
  extraNoteTooLong,
  extrasBody,
  extrasFromRecord,
  isMainSlot,
  tradeFormData,
} from './charts';
import { accountCurrencyIn } from './currency';
import { clocksOf, type DayFields, dayFieldsOf, type SavedClocks } from './date-only-view';
import {
  answerMergedOf,
  draftFromPending,
  draftFromStored,
  EDIT_PENDING,
  editBlock,
  editContext,
  editFxOpts,
  editPreview,
  editSnapshot,
  factsDraftOf,
  mergeAnswer,
  mergedOf,
  mergeEdit,
  type OrphanTimeframe,
  orphanTimeframes,
  sentRecord,
  timesOnlyRecord,
} from './edit-form';
import type { ImageType } from './image-limits';
import { resolveInstrument } from './instrument-resolve';
import { fromAddedStatement, MAX_LEGS } from './legs-form';
import { conflictReason, SIDE_LOCKED } from './position-group';
import { fatalRead, fetchStatementRead, type StatementFetch } from './read-fetch';
import { type FillMemo, READ_PATH, READ_TIMEOUT_MS, type ZoneMemory } from './record-controller';
import {
  applyDraft,
  type Draft,
  type DraftAction,
  type DraftContext,
  type DraftField,
  type DraftReading,
  EMPTY_DRAFT,
  type FxPair,
  fxPairOf,
  fxStale,
  type Preview,
  readDraft,
  refineFxBasis,
  type Summary,
  summarize,
} from './record-form';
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
  currentSnapshot,
  RESNAPSHOT_QUERY,
  type ResnapshotOffer,
  resnapshotOffer,
  withoutStaleFx,
} from './resnapshot';
import {
  ADD_LEGS_MSG,
  failedText,
  type LegAddState,
  pickAddRows,
  planAddLegs,
  pointAfterAdd,
  pointFields,
  positionUnderlying,
  repointLegs,
  undoAddPatch,
} from './statement-add-legs';
import { parseReadResponse, READ_MSG, readFailureOf } from './statement-fill';
import type { PrepareResult, PreviewHandle } from './statement-image';
import {
  createSheetPreviews,
  type SheetPreview,
  sheetRemovedNotice,
  withoutSheet,
} from './statement-shots';
import type { TzId } from './statement-tz';
import { loadChartPreview, tradePath } from './trade-detail-controller';
import { CHART_PREPARING } from './verdict-notes';

/** ほかの画面でチャートが変わっていて、この画面の並びと食い違う（API の 400 noChart / noEntry。#89） */
export const EDIT_CHARTS_CHANGED =
  'ほかの画面でチャートが変わったため保存できませんでした。再読み込みしてから、もう一度編集してください。';

export const EDIT_LOAD_FAILED =
  '取引を読み込めませんでした。通信状況を確認して、再読み込みしてください。';
export const EDIT_SAVE_FAILED =
  '保存できませんでした。入力内容は残っています。もう一度 [保存] を押してください。';
export const EDIT_VALUES_CHANGED =
  '開いてから口座・銘柄の値が変わりました。表示を今の値に更新したので、確認してから、もう一度 [保存] を押してください。';
export const EDIT_NETWORK_FAILED =
  '通信できませんでした。入力内容は残っています。もう一度 [保存] を押してください（二重には保存されません）。';

/** 答えを入れる形（#370）で、開いた・保存しようとした取引がもう振り返り待ちでない（ほかの画面で答えが入った） */
export const ANSWER_TAKEN = 'この取引はほかの画面で答えが入りました。';
/** 答えを入れる形で、保存しようとした取引が消えていた */
export const ANSWER_DELETED = 'この取引は削除されています。';
/** 埋める PUT の前提のクエリ（#370。API の routes.py の EXPECT_PENDING） */
export const EXPECT_PENDING_QUERY = '?expect=pending';
/** ［時刻だけ先に保存］ の通信の失敗（#393・C116） */
export const TIMES_SAVE_FAILED =
  '時刻を保存できませんでした。入力内容は残っています。時刻だけ先に保存をもう一度押してください。';

/** controller の形: 'edit' = 答えのある取引の編集（既定）/ 'answer' = 振り返り待ちに答えを入れる（#370） */
export type EditMode = 'edit' | 'answer';

export type EditPhase =
  | 'loading'
  | 'notFound'
  | 'blocked'
  | 'loadFailed'
  | 'editing'
  | 'saving'
  | 'saved';

export interface EditState {
  readonly phase: EditPhase;
  readonly trade: StoredTrade | null;
  readonly instruments: readonly InstrumentRecord[];
  /** 口座（名前の順。#47） */
  readonly accounts: readonly AccountRecord[];
  readonly draft: Draft;
  /** 開いたときの下書き（手数料・時刻を変えたかを見る） */
  readonly initial: Draft;
  readonly read: DraftReading;
  /** 判定・R・リスク（保存する記録で計算。足りない欄があれば readDraft のプレビュー） */
  readonly preview: Preview;
  /** 直す前（開いたとき）の判定・R・リスク（保存した取引のまま） */
  readonly before: Summary;
  /** チャートの無い枠の時間足（保存で外す） */
  readonly orphans: readonly OrphanTimeframe[];
  /** 直せない理由（phase = blocked） */
  readonly block: string | null;
  /** 写した値と今の値の違い（違わなければ null。#31） */
  readonly offer: ResnapshotOffer | null;
  /** 今の値で計算し直すを選んでいる（offer があるときだけ効く） */
  readonly refresh: boolean;
  /** 通貨の違う口座へ付け替えて、損益・手数料を空に戻した（U33 の知らせと「ほかの欄」を開く） */
  readonly currencyCleared: boolean;
  /** そのとき打ってあった為替も空に戻した（知らせに「為替」を足す） */
  readonly fxCleared: boolean;
  readonly error: string | null;
  readonly errorKind?: FailureKind;
  /** チャートの枠（保存済み・足した・差し替えた。#89） */
  readonly charts?: ChartsState;
  /** 付属のチャートの行（追加した順。#89） */
  readonly extras: readonly ExtraEntry[];
  /** 保存でチャートの画像を送っている（帯の文を「チャートを送っています…」に。#89） */
  readonly sendingCharts?: true;
  /** ［明細から追加］ の状態（#263。足の一覧の中の 1 行。次の足の操作・シートを閉じる・保存で消す） */
  readonly legAdd?: LegAddState;
  /**
   * ［明細から追加］・チャートの枠（#301）で 2 枚以上をまとめて読んでいる間の進み具合のシート（#299・C87。開いている間だけ）
   */
  readonly batch?: BatchState;
  /** チャートの枠で複数枚を選んで、枠が足りずに入れなかった枚数（#301。0 = 出さない。次のチャートの操作で 0） */
  readonly chartDropped?: number;
  /** チャートの枠で複数枚を選んで、上限・ログイン切れで読まずに入れなかった枚数（#301 のレビュー N4） */
  readonly chartUnread?: number;
  /**
   * この編集で ［明細から追加］ で読んだ明細の画像（#339。記憶の中だけ。保存済みの取引の明細の画像は持たない。見せるのは足が
   * 残っている明細だけ = statement-shots.ts の statementShots）。開き直し・離れたら捨てる
   */
  readonly sheetPreviews?: readonly SheetPreview[];
  /**
   * 開いたときに日付だけだった欄（#393・C116。開いた後は変えない）。画面は答えの画面の「時刻」の段・編集の画面の取引の欄のシートの
   * 時・分の欄をこの欄だけに置く
   */
  readonly dayFields?: DayFields;
  /** 保存済みの時・分（開いたとき = 空、［時刻だけ先に保存］ の後 = 保存した値）。［時刻だけ先に保存］ はこれと違う間だけ出す */
  readonly savedClocks?: SavedClocks;
  /** ［時刻だけ先に保存］ を送っている */
  readonly timesSaving?: true;
  /** ［時刻だけ先に保存］ が保存できた（「時刻を保存しました」。次に時・分を変えたら消す） */
  readonly timesSaved?: true;
}

export interface EditController {
  getState(): EditState;
  subscribe(fn: (s: EditState) => void): () => void;
  load(): Promise<void>;
  update(action: DraftAction): void;
  /** 更新したら下書きがどう読まれるか（下書きは変えない。記録する画面の controller と同じ。#306） */
  readAfter(action: DraftAction): DraftReading;
  /** 下書きの鍵（編集の画面は取引 1 件。#306） */
  draftKey(): string;
  /** 欄の値・触った印を覚える / 戻す（AI の案の ［元に戻す］。記録する画面の controller と同じ。#306 のレビュー B2） */
  fillMemo(fields: readonly DraftField[]): FillMemo;
  restoreFill(memo: FillMemo, fields: readonly DraftField[]): void;
  /** 計算に使う値: true = 今の値、false = 記録したとき（#31。違いが無ければ何もしない） */
  setRefresh(on: boolean): void;
  save(): Promise<void>;
  /**
   * ［時刻だけ先に保存］（#393・C116。答えの形だけ）: 日付だけだった欄の時・分だけを写した振り返り待ちの記録を ?expect=pending で PUT する
   * （答えの欄は送らない）。下書きはそのまま
   */
  saveTimes(): Promise<void>;
  /** チャートを枠に入れる（描き直してプレビュー・時間足の読み取り。送るのは [保存する]。#89） */
  setChart(slot: AnySlot, file: Blob): Promise<void>;
  /**
   * チャートの枠で選んだ画像（選んだ順。#301）: 1 枚なら setChart と同じ。2 枚以上なら進み具合のシートで時間足を読み、終わってから
   * 1 枚目を押した枠（差し替え）、2 枚目からを空いている枠へ一度に入れる。送るのは今どおり [保存する] の 1 回
   */
  setCharts(slot: AnySlot, files: readonly Blob[]): Promise<void>;
  /** [削除]: 枠のチャートと時間足を消す（付属の枠は行ごと。保存済みのチャートは [保存する] で消える） */
  removeChart(slot: AnySlot): void;
  /** [＋ チャートを追加] */
  addExtraChart(): ExtraSlot | null;
  setExtraTimeframe(slot: ExtraSlot, value: Timeframe | null): void;
  setExtraNote(slot: ExtraSlot, note: string): void;
  /** [〈読めた値〉にする] */
  acceptChartTimeframe(slot: AnySlot): void;
  /** [元に戻す]: 削除・差し替えした枠を保存済みのチャートに戻す */
  restoreChart(slot: AnySlot): void;
  /**
   * ［明細から追加］（#263・C82）: 明細の画像を 1 枚読み、取引の原資産のオプションの行を今の足の後ろに追加する。保存済みの足・
   * LC・口座・明細の特徴の覚えは変えない
   */
  addLegsFromStatement(file: Blob | readonly Blob[]): Promise<void>;
  /** 進み具合のシートの ［キャンセル］（戻る・Esc・✕ も）: まとめて読むのをやめ、足を変えずに閉じる（#299） */
  cancelBatch(): void;
  /** 足の読み取りをやめる（足は変えない） */
  cancelLegRead(): void;
  /** 追加した直後の ［元に戻す］: 追加する前の足・時刻・注文の種類・逆指値を入れたかに戻す（AI へ送らない） */
  undoAddLegs(): void;
  /** 明細のプレビューの ✕（#339）: その明細から追加した足を取り除く（足の削除と同じ規則）。［元に戻す］ は足の一覧の 1 行 */
  removeAddedSheet(sheet: number): void;
  /** 足の一覧の知らせと ［元に戻す］ を消す（編集の画面を離れた。足は画面の足のカードにある・#281。読み取り中は続ける） */
  dismissLegAdd(): void;
  /**
   * 足の依頼を送れた（#404・C121。答えの画面）: 保存した取引の最上位の barsRequest（null = 外した）と updatedAt だけを差し替える
   * （下書き・判定・チャートは変えない。取引が無ければ何もしない）。prices = 足と一緒に入った原資産の価格（#459）: 空の欄と
   * チャートの値のままの欄のうち、本人が触っていない欄だけ下書きにも入れる（書きかけに数えない）。typing = いま入力中の欄（空でも入れない）
   */
  applyBarsRequest(
    req: BarsRequest | null,
    updatedAt?: number,
    bars?: BarsSummary | null,
    chartNow?: boolean,
    prices?: ChartPrices | null,
    typing?: PriceDraftField | null,
    proxy?: StoredTrade['chartProxy'],
  ): void;
  dispose(): void;
}

const EMPTY_CTX: DraftContext = { instruments: [], accounts: [] };

/**
 * 編集の間の取引（振り返り待ちは読み込みで blocked にして下書きを作らないので、編集の間は答えのある取引だけ。#363）
 */
function answeredTrade(t: StoredTrade): AnsweredTrade {
  if (!isAnswered(t)) throw new Error(EDIT_PENDING);
  return t;
}

/** 答えを入れる形の間の取引（読み込みで振り返り待ちでなければ blocked にするので、入力の間は振り返り待ちだけ。#370） */
function pendingTrade(t: StoredTrade): StoredTrade<PendingTradeRecord> {
  if (!isPendingReview(t.record)) throw new Error(ANSWER_TAKEN);
  return t as StoredTrade<PendingTradeRecord>;
}

/** 2 つの組が同じか（価格の通貨と口座の通貨） */
const samePair = (a: FxPair, b: FxPair) => a.price === b.price && a.account === b.account;

/** 下書きの口座の通貨（元の口座なら取引に写した通貨、付け替えたら付け替え先の今の通貨） */
function draftCurrency(
  trade: StoredTrade,
  accounts: readonly AccountRecord[],
  draft: Pick<Draft, 'accountId'>,
): string {
  const ctx = editContext(trade, [], accounts);
  const id = draft.accountId === '' ? ctx.base?.accountId : draft.accountId;
  if (id === ctx.base?.accountId) return accountCurrencyOf(trade.snapshot);
  return accountCurrencyIn(accounts, id ?? '');
}

export function createEditController(deps: {
  readonly api: ApiFn;
  readonly id: string;
  readonly timeoutMs?: number;
  /** 画像を送る形に描き直す（画面が statement-image.ts の prepareImage を渡す。テストは偽物。#89） */
  readonly prepare?: (file: Blob) => Promise<PrepareResult>;
  /** 保存済みのチャートを canvas に描ける形にする（画面は browserCodec.preview。省けば読み戻さない） */
  readonly preview?: (bytes: Uint8Array, type: ImageType) => Promise<PreviewHandle>;
  readonly readTimeoutMs?: number;
  /** 明細の読み取り（［明細から追加］。#263）の時間の上限。省けば記録する画面と同じ */
  readonly statementReadTimeoutMs?: number;
  /** 端末に覚えた明細の時間帯（読むだけ。書かない = KEEP-4。#263） */
  readonly zoneMemory?: ZoneMemory;
  /** 'answer' = 振り返り待ちに答えを入れる（#370）。省けば編集 */
  readonly mode?: EditMode;
}): EditController {
  const answerMode = deps.mode === 'answer';
  const request = createRequest(deps.api, deps.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const listeners = new Set<(s: EditState) => void>();
  const emptyRead = readDraft(EMPTY_DRAFT, EMPTY_CTX);
  let state: EditState = {
    phase: 'loading',
    trade: null,
    instruments: [],
    accounts: [],
    draft: EMPTY_DRAFT,
    initial: EMPTY_DRAFT,
    read: emptyRead,
    preview: emptyRead.preview,
    before: { noLc: false },
    orphans: [],
    block: null,
    offer: null,
    refresh: false,
    currencyCleared: false,
    fxCleared: false,
    error: null,
    extras: [],
  };
  let inflight: Promise<void> | null = null;
  let gen = 0;
  let disposed = false;
  /** この編集で本人が触った欄（#263 の R5「触っていなければ」） */
  let touched = new Set<DraftField>();
  /** 開いたときに日付だけだった欄（#393・C116。開くたびに決め、開いている間は変えない） */
  let openedDays: DayFields | undefined;
  /** 読みの文脈（開いたときの日付だけの欄を渡し続ける） */
  const ctxOf = (
    trade: StoredTrade,
    instruments: readonly InstrumentRecord[],
    accounts: readonly AccountRecord[],
    charts?: { readonly entry: boolean; readonly exit: boolean },
  ) => editContext(trade, instruments, accounts, charts, openedDays);
  /** ［明細から追加］ の世代（新しい読み取り・やめた・開き直し・保存・離れるで進め、古い応答を捨てる） */
  let legGen = 0;
  let legAbort: AbortController | null = null;
  /** 追加した明細の数（追加した足の LegRead.sheet の通し番号） */
  let legSheets = 0;
  /** ［明細から追加］ で読んだ明細の画像（#339。通し番号ごと） */
  const sheetShots = createSheetPreviews();
  const syncShots = () => {
    state = { ...state, sheetPreviews: sheetShots.list() };
  };
  /** 追加した直後の ［元に戻す］ の戻り先 */
  let legUndo: {
    readonly before: Partial<Draft>;
    readonly after: Partial<Draft>;
    /** 足した明細の枚数（まとめて読んだときは 2 枚以上。#299） */
    readonly sheets: number;
  } | null = null;
  /** まとめて読んでいる読み取り（#299。進み具合のシートが開いている間だけ） */
  let batchRun: BatchRunner | null = null;
  /** 最初に追加する前の足・決済の時点の欄（決済の時点を決めていた追加の足を消したら戻す。#260 のレビュー N2 と同じ） */
  let pointBase: { readonly draft: Partial<Draft>; readonly marks: null } | null = null;
  const legReading = () => state.legAdd?.phase === 'reading';
  /** R5: 決済の理由は保存した値（本人の答え）のまま。ほかは触った欄だけ変えない */
  const touchedNow = (): ReadonlySet<DraftField> => new Set([...touched, 'exitReason']);

  /** ［明細から追加］ の 1 枚の読み取りが終わるのを待っているまとめて読むチャート（同時は全体で 2 本まで。#301 のレビュー B1） */
  let idleWaiters: (() => void)[] = [];
  const emit = () => {
    for (const fn of listeners) fn(state);
    if (idleWaiters.length > 0 && !legReading()) {
      const ws = idleWaiters;
      idleWaiters = [];
      for (const w of ws) w();
    }
  };
  const legIdle = () =>
    legReading() ? new Promise<void>((ok) => idleWaiters.push(ok)) : Promise.resolve();
  /** チャートの場所の入れなかった枚数の 1 行を消す（次のチャートの操作。#301 のレビュー N5） */
  const dropChartNotes = () => {
    if ((state.chartDropped ?? 0) > 0 || (state.chartUnread ?? 0) > 0) {
      state = { ...state, chartDropped: 0, chartUnread: 0 };
    }
  };

  /** 下書きの読み取りの文脈（withDraft と readAfter が同じものを使う） */
  const editCtxOf = (
    trade: StoredTrade,
    instruments: readonly InstrumentRecord[],
    accounts: readonly AccountRecord[],
    draft0: Draft,
    initial: Draft,
  ): DraftContext => ({
    ...ctxOf(trade, instruments, accounts, {
      entry: slots.has('entry'),
      exit: slots.has('exit'),
    }),
    // 損益・手数料の欄を本人が直したら、明細から追加した行の分を足さない（#263・C82）
    statementPnl: draft0.pnlYen === initial.pnlYen,
    statementFee: draft0.feeYen === initial.feeYen,
  });

  /**
   * ［明細から追加］ に渡す銘柄の一覧。この取引の銘柄は、計算に使う値（記録したときの値。「今の値」を選んでいれば一覧の値）で
   * 乗数を比べる（C133）
   */
  const legInstruments = (): readonly InstrumentRecord[] => {
    const trade = state.trade;
    if (trade === null || (state.refresh && state.offer !== null)) return state.instruments;
    const { multiplier, priceCurrency } = trade.snapshot.instrument;
    return state.instruments.map((i) =>
      i.id === trade.record.instrumentId ? { ...i, multiplier, priceCurrency } : i,
    );
  };

  /** 下書きを読み直して状態を置く（「窓・滑りでしたか」の問いが消えたら答えも消す。記録する画面と同じ） */
  const withDraft = (
    trade: StoredTrade,
    instruments: readonly InstrumentRecord[],
    accounts: readonly AccountRecord[],
    draft0: Draft,
    initial: Draft,
    refresh: boolean,
  ) => {
    const ctx = editCtxOf(trade, instruments, accounts, draft0, initial);
    let draft = draft0;
    let read = readDraft(draft, ctx);
    // ただし開いたときのまま（触っていない）答えは残す（保存で書き換えない。mergeEdit）
    if (
      !read.preview.showGapSlip &&
      draft.gapSlip !== 'unanswered' &&
      draft.gapSlip !== initial.gapSlip
    ) {
      draft = { ...draft, gapSlip: 'unanswered' };
      read = readDraft(draft, ctx);
    }
    const id = read.instrument.matchedId ?? trade.record.instrumentId;
    const merged = answerMode
      ? answerMergedOf(pendingTrade(trade), initial, draft, read, id, ctx)
      : mergedOf(answeredTrade(trade), initial, draft, read, id, ctx);
    const stored = editSnapshot(read, ctx, draft);
    // 答えを入れる形は取り込んだときの値で計算する（今の値の再計算は出さない。#370）
    const offer = answerMode
      ? null
      : resnapshotOffer(stored, currentSnapshot(read, ctx, draft), merged);
    const snapshot = refresh && offer !== null ? offer.snapshot : stored;
    // 今の値で通貨の組（価格の通貨 / 口座の通貨）が変わるなら、打った為替は今の組では意味を失うので外して計算する（#47 PR-2）
    const forPreview =
      refresh && offer !== null && merged !== undefined
        ? withoutStaleFx(merged, stored, snapshot)
        : merged;
    // チャートの描き直し中・付属の一言が長すぎる間は保存しない（記録する画面と同じ。#89）
    let gated = read;
    if (slots.preparing()) {
      gated = { ...gated, canSave: false, notice: gated.notice ?? CHART_PREPARING };
    }
    if (extraNoteErrors(slots.view().extras).length > 0) {
      gated = { ...gated, canSave: false, notice: gated.notice ?? extraNoteTooLong };
    }
    // 明細の足の読み取り中は保存しない（足りない足のまま保存しない。#263 の R1。まとめて読んでいる間も。#299）
    if (legReading() || batchRun !== null) {
      const notice = state.batch?.source === 'charts' ? BATCH_SAVE_NOTICE : ADD_LEGS_MSG.reading;
      gated = { ...gated, canSave: false, notice: gated.notice ?? notice };
    }
    return {
      draft,
      read: gated,
      offer,
      preview: editPreview(read, forPreview, snapshot),
      orphans: orphanTimeframes(trade, (s) => slots.has(s)),
    };
  };

  const set = (patch: Partial<EditState>) => {
    // 失敗の種類は失敗の文言がある間だけ持つ
    const next: EditState = { ...state, ...patch };
    if (next.error === null) {
      const { errorKind: _gone, ...rest } = next;
      state = rest;
    } else {
      state = next;
    }
    emit();
  };

  /** 為替の基準の組（開いたときの組 → 為替を打ったときの組）と、規則で空にしたか（#47 PR-2） */
  let fxBasis: FxPair = { price: null, account: 'JPY', matched: false };
  let fxAutoCleared = false;

  /** チャートの枠（chart-slots.ts。記録する画面と同じもの） */
  const slots: ChartSlots = createChartSlots({
    request,
    readTimeoutMs: deps.readTimeoutMs ?? CHART_READ_TIMEOUT_MS,
    ...(deps.prepare ? { prepare: deps.prepare } : {}),
    timeframeOf: (slot) => state.draft[CHART_TIMEFRAME_FIELD[slot]],
    // 明細の足の読み取り（#263）の間は待つ（AI の読み取りは 1 つずつ）
    othersBusy: () => legReading() || batchRun !== null,
    commit: (c: ChartSlotsChange) => {
      const trade = state.trade;
      if (disposed || trade === null || state.phase === 'loading') return;
      let draft = state.draft;
      for (const [slot, tf] of Object.entries(c.timeframes ?? {})) {
        draft = { ...draft, [CHART_TIMEFRAME_FIELD[slot as ChartSlot]]: tf };
      }
      state = { ...state, charts: c.view.charts, extras: c.view.extras };
      const next = withDraft(
        trade,
        state.instruments,
        state.accounts,
        draft,
        state.initial,
        state.refresh,
      );
      set({
        ...next,
        ...(next.offer === null ? { refresh: false } : {}),
        ...(c.authExpired ? { error: AUTH_EXPIRED, errorKind: 'auth' as const } : {}),
      });
    },
  });

  /** 保存済みのチャートを読み戻して枠に置く（読めない枠は「読み込めませんでした」。差し替え・削除はできる） */
  const loadStoredCharts = async (trade: StoredTrade, my: number) => {
    const stored = ALL_SLOTS.filter((s) => trade.charts?.[s] !== undefined);
    const preview = deps.preview;
    if (!preview) return;
    await Promise.all(
      stored.map(async (slot) => {
        let handle: PreviewHandle | null = null;
        try {
          handle = await loadChartPreview(request, deps.id, slot, preview);
        } catch {
          handle = null;
        }
        // 開き直した・離れた後に届いた応答は捨てる（差し替え・削除の後でも元のチャートとして持つ = [元に戻す]）
        if (my !== gen || disposed) {
          handle?.close();
          return;
        }
        slots.setStored(slot, handle);
      }),
    );
  };

  const load = async () => {
    const my = ++gen;
    set({ phase: 'loading', error: null });
    try {
      const [res, inst, acc] = await Promise.all([
        request(tradePath(deps.id)),
        request('/api/instruments').then((r) => getJson<{ items: InstrumentRecord[] }>(r, 200)),
        request('/api/accounts').then((r) => getJson<{ items: AccountRecord[] }>(r, 200)),
      ]);
      if (my !== gen || disposed) return;
      if (res.status === 404) {
        set({ phase: 'notFound', error: null });
        return;
      }
      const trade = await getJson<StoredTrade>(res, 200);
      if (
        !trade ||
        typeof trade !== 'object' ||
        !Array.isArray(inst?.items) ||
        !Array.isArray(acc?.items)
      ) {
        throw new Failed('other');
      }
      if (my !== gen || disposed) return;
      const accounts = sortAccounts(acc.items);
      // 直せない取引・振り返り待ち（#363）は下書きを作らず、保存を送らない。答えを入れる形（#370）は振り返り待ちでない取引
      // （ほかの画面で答えが入った）を開かない。エントリーが 2 つ以上の振り返り待ちも開く（保存済みのエントリーで読む。#378）
      const block = answerMode
        ? !isPendingReview(trade.record)
          ? ANSWER_TAKEN
          : null
        : editBlock(trade);
      if (block !== null || (!answerMode && !isAnswered(trade))) {
        set({
          phase: 'blocked',
          trade,
          instruments: inst.items,
          accounts,
          block: block ?? EDIT_PENDING,
          error: null,
        });
        return;
      }
      const initial = answerMode
        ? draftFromPending(pendingTrade(trade), inst.items)
        : draftFromStored(answeredTrade(trade), inst.items);
      endLegAdd();
      touched = new Set();
      legSheets = 0;
      sheetShots.clear();
      syncShots();
      openedDays = dayFieldsOf(trade.record);
      fxBasis = fxPairOf(initial, ctxOf(trade, inst.items, accounts));
      fxAutoCleared = false;
      // 保存済みのチャートは読み戻すまで「読み込んでいます」（チャートはある = 判定・時間足の欄はそのまま）
      slots.clear();
      for (const slot of ALL_SLOTS) {
        if (trade.charts?.[slot] === undefined) continue;
        slots.markStored(slot, isMainSlot(slot) ? initial[CHART_TIMEFRAME_FIELD[slot]] : null);
      }
      slots.init(extrasFromRecord(trade.record.extraCharts).filter((e) => slots.has(e.slot)));
      state = { ...state, trade, charts: slots.view().charts, extras: slots.view().extras };
      const next = withDraft(trade, inst.items, accounts, initial, initial, false);
      const { dayFields: _d, savedClocks: _c, timesSaving: _s, timesSaved: _v, ...rest } = state;
      state = {
        ...rest,
        ...(openedDays === undefined
          ? {}
          : { dayFields: openedDays, savedClocks: clocksOf(initial) }),
      };
      set({
        phase: 'editing',
        trade,
        instruments: inst.items,
        accounts,
        initial,
        ...next,
        before: summarize(trade),
        block: null,
        refresh: false,
        currencyCleared: false,
        fxCleared: false,
        error: null,
      });
      await loadStoredCharts(trade, my);
    } catch (e) {
      if (my !== gen || disposed) return;
      const kind = kindOf(e);
      set({
        phase: 'loadFailed',
        error: kind === 'auth' ? AUTH_EXPIRED : EDIT_LOAD_FAILED,
        errorKind: kind,
      });
    }
  };

  /** 400 の理由が、チャートの並び・有無の食い違い（ほかの画面でチャートが変わった）か */
  const chartsConflict = async (res: Response): Promise<boolean> => {
    try {
      const j = (await res.clone().json()) as { issues?: { kind?: unknown }[] };
      return (j.issues ?? []).some((i) => i.kind === 'noChart' || i.kind === 'noEntry');
    } catch {
      return false;
    }
  };

  /** チャートの変更（差し替え・足す画像と外す枠）。変更が無ければ null（今の JSON の PUT） */
  const chartChanges = (trade: StoredTrade) => {
    const uploads = slots.uploads();
    // removeChart を送るのは、利用者が [削除] した保存済みの枠だけ（差し替えの失敗などで黙って消さない。#89 R1）
    const removes = slots.removedSlots().filter((s) => trade.charts?.[s] !== undefined);
    if (Object.keys(uploads).length === 0 && removes.length === 0) return null;
    return { uploads, removes };
  };

  const doSave = async () => {
    // 2 枠を差し替えて時間足の読み取りの途中なら、前のチャートの時間足を新しいチャートに付けず「指定なし」で保存する
    // （保存の前の帯で知らせる。利用者が選んだ値はそのまま。#89 N2）
    const keptReading = keptReadingSlots(state.charts);
    if (keptReading.length > 0 && state.phase === 'editing' && state.trade !== null) {
      let d = state.draft;
      for (const slot of keptReading) d = { ...d, [CHART_TIMEFRAME_FIELD[slot]]: null };
      const next = withDraft(
        state.trade,
        state.instruments,
        state.accounts,
        d,
        state.initial,
        state.refresh,
      );
      state = { ...state, ...next };
    }
    const { trade, read, draft, initial } = state;
    // 「今の値」を選んでいて、記録したときの値と今の値が違うときだけ保存し直しを頼む（#31）
    const refresh = state.refresh && state.offer !== null;
    if (state.phase !== 'editing' || trade === null || !read.canSave || read.body === undefined) {
      return;
    }
    const body = read.body;
    // ［明細から追加］ の知らせと ［元に戻す］ は保存で終わる（#263）
    dropLegNotice();
    // 終わっていない時間足の読み取りは止めて結果を捨てる（記録する画面と同じ。#27）
    const stopped = slots.stopReads();
    if (stopped.length > 0) state = { ...state, charts: slots.view().charts };
    set({ phase: 'saving', error: null });
    try {
      if (refresh) {
        // 開いてから口座・銘柄の今の値が変わっていたら、表示を更新して保存しない（N-6）
        const [inst2, acc2] = await Promise.all([
          request('/api/instruments').then((r) => getJson<{ items: InstrumentRecord[] }>(r, 200)),
          request('/api/accounts').then((r) => getJson<{ items: AccountRecord[] }>(r, 200)),
        ]);
        if (disposed) return;
        if (!Array.isArray(inst2?.items) || !Array.isArray(acc2?.items)) throw new Failed('other');
        const accounts2 = sortAccounts(acc2.items);
        const next = withDraft(trade, inst2.items, accounts2, draft, initial, true);
        const seen = JSON.stringify(state.offer?.snapshot);
        if (next.offer === null || JSON.stringify(next.offer.snapshot) !== seen) {
          set({
            phase: 'editing',
            instruments: inst2.items,
            accounts: accounts2,
            ...next,
            refresh: next.offer !== null,
            error: EDIT_VALUES_CHANGED,
          });
          // 保存の前に止めた時間足の読み取りを送り直す（#89 R3）
          slots.requeue(stopped);
          return;
        }
      }
      const inst = await resolveInstrument(
        request,
        read.instrument.name,
        read.instrument.matchedId,
        state.instruments,
      );
      // 足した銘柄は保存に失敗しても一覧に残す（次に押したときに同じ名前を足し直さない）
      if (inst.instruments !== state.instruments) set({ instruments: inst.instruments });
      const ctx = ctxOf(trade, state.instruments, state.accounts);
      const opts = editFxOpts(read, ctx, initial, draft);
      const record0: TradeRecord = answerMode
        ? mergeAnswer(pendingTrade(trade).record, initial, draft, body, inst.id, opts)
        : mergeEdit(answeredTrade(trade).record, initial, draft, body, inst.id, opts);
      // 今の値で写し直す（#31）とき、通貨の組が変わるなら為替を外して送る（#47 PR-2。為替は組に縛られた値）
      const offer = state.offer;
      const merged =
        refresh && offer !== null
          ? withoutStaleFx(record0, editSnapshot(read, ctx, draft), offer.snapshot)
          : record0;
      const extraCharts = extrasBody(slots.view().extras, (x) => slots.has(x));
      // 開いたときに日付だけの欄があった取引は決済に dateOnly の鍵を必ず置く（#393・C116）
      const record = sentRecord(
        { ...merged, ...(extraCharts ? { extraCharts } : {}) } as TradeRecord,
        openedDays,
      );
      // チャートの変更があれば取引と一緒に 1 要求（multipart。API が 1 トランザクションで書く）。無ければ今の JSON
      const changes = chartChanges(trade);
      const path = `${tradePath(deps.id)}${refresh ? RESNAPSHOT_QUERY : ''}${answerMode ? EXPECT_PENDING_QUERY : ''}`;
      if (changes) set({ sendingCharts: true });
      const res = changes
        ? await request(
            path,
            { method: 'PUT', body: tradeFormData(record, changes.uploads, changes.removes) },
            { ms: chartSaveTimeoutMs(changes.uploads) },
          )
        : await request(path, {
            method: 'PUT',
            headers: JSON_HEADERS,
            body: JSON.stringify(record),
          });
      if (disposed) return;
      if (res.status === 404) {
        // 答えを入れる形（#370 の X2）: 開いた後に消えた取引は理由の 1 行と ［次へ］
        if (answerMode) {
          unsend();
          set({ phase: 'blocked', block: ANSWER_DELETED, error: null });
          return;
        }
        set({ phase: 'notFound', error: null });
        return;
      }
      // 答えを入れる形（#370 の X1）: ほかの画面で答えが入った後は上書きしない（API は何も書かない）
      if (answerMode && res.status === 409 && (await conflictReason(res)) === 'notPending') {
        unsend();
        set({ phase: 'blocked', block: ANSWER_TAKEN, error: null });
        return;
      }
      // 本文に付属の並びがあれば JSON の保存でも同じ食い違いが起きうる（#89 R4）
      if (
        (changes || record.extraCharts !== undefined) &&
        res.status === 400 &&
        (await chartsConflict(res))
      ) {
        unsend();
        set({ phase: 'editing', error: EDIT_CHARTS_CHANGED, errorKind: 'other' });
        slots.requeue(stopped);
        return;
      }
      // 両建てのまとまりのメンバーの向きを変えた（409 inPositionGroup。#266・4.8）: 解いてから変える
      if (res.status === 409 && (await conflictReason(res)) === 'inPositionGroup') {
        unsend();
        set({ phase: 'editing', error: SIDE_LOCKED, errorKind: 'other' });
        slots.requeue(stopped);
        return;
      }
      const saved = await getJson<StoredTrade>(res, 200);
      unsend();
      set({ phase: 'saved', trade: saved, error: null });
    } catch (e) {
      if (disposed) return;
      unsend();
      const kind = kindOf(e);
      set({
        phase: 'editing',
        error:
          kind === 'auth'
            ? AUTH_EXPIRED
            : kind === 'network'
              ? EDIT_NETWORK_FAILED
              : EDIT_SAVE_FAILED,
        errorKind: kind,
      });
      // 編集に戻った: 保存の前に止めた時間足の読み取りを送り直す
      slots.requeue(stopped);
    }
  };

  const editing = () => state.phase === 'editing' && state.trade !== null;

  /** ［時刻だけ先に保存］ を送っている要求（二重に送らない） */
  let timesInflight: Promise<void> | null = null;
  const doSaveTimes = async () => {
    const trade = state.trade;
    const days = openedDays;
    if (!answerMode || state.phase !== 'editing' || trade === null || days === undefined) return;
    if (state.read.errors.entryTime !== undefined || state.read.errors.exitTime !== undefined) {
      return;
    }
    const record = timesOnlyRecord(pendingTrade(trade).record, state.draft, days);
    if (record === undefined) return;
    const clocks = clocksOf(state.draft);
    const my = gen;
    set({ timesSaving: true, error: null });
    const done = (patch: Partial<EditState>) => {
      const { timesSaving: _s, ...rest } = state;
      state = rest;
      set(patch);
    };
    try {
      const res = await request(`${tradePath(deps.id)}${EXPECT_PENDING_QUERY}`, {
        method: 'PUT',
        headers: JSON_HEADERS,
        body: JSON.stringify(sentRecord(record, days)),
      });
      if (disposed || my !== gen) return;
      // ［保存］ と同じ（#370 の X1・X2）: 消えた・ほかの画面で答えが入った取引は理由の 1 行と ［次へ］
      if (res.status === 404) {
        done({ phase: 'blocked', block: ANSWER_DELETED, error: null });
        return;
      }
      if (res.status === 409 && (await conflictReason(res)) === 'notPending') {
        done({ phase: 'blocked', block: ANSWER_TAKEN, error: null });
        return;
      }
      const saved = await getJson<StoredTrade>(res, 200);
      if (disposed || my !== gen) return;
      // 保存済みを差し替える（下書き・欄の形はそのまま = 開いたときの日付だけの欄で読み続ける）
      const next = withDraft(
        saved,
        state.instruments,
        state.accounts,
        state.draft,
        state.initial,
        state.refresh,
      );
      done({ trade: saved, ...next, savedClocks: clocks, timesSaved: true, error: null });
    } catch (e) {
      if (disposed || my !== gen) return;
      const kind = kindOf(e);
      done({ error: kind === 'auth' ? AUTH_EXPIRED : TIMES_SAVE_FAILED, errorKind: kind });
    }
  };

  /** 下書きを置き直す（withDraft を通す） */
  const redraw = (draft: Draft, patch: Partial<EditState> = {}) => {
    const trade = state.trade;
    if (trade === null) return;
    // 足の読み取りの状態は先に置く（withDraft の保存の門が今の状態を見る）
    if ('legAdd' in patch) state = { ...state, legAdd: patch.legAdd as LegAddState };
    const next = withDraft(
      trade,
      state.instruments,
      state.accounts,
      draft,
      state.initial,
      state.refresh,
    );
    set({ ...next, ...(next.offer === null ? { refresh: false } : {}), ...patch });
  };

  /** ［明細から追加］ を終える: 読み取りを止め、知らせと ［元に戻す］ を消す（知らせは次の set で消える） */
  function endLegAdd() {
    const wasReading = legReading();
    legGen++;
    legAbort?.abort();
    legAbort = null;
    legUndo = null;
    pointBase = null;
    if (state.legAdd) {
      const { legAdd: _gone, ...rest } = state;
      state = rest;
    }
    if (wasReading) queueMicrotask(() => slots.pump());
  }
  /** 知らせと ［元に戻す］ だけを消す（次の足の操作・シートを閉じた・保存。読み取り中は続ける） */
  function dropLegNotice() {
    legUndo = null;
    if (state.legAdd && state.legAdd.phase !== 'reading') {
      const { legAdd: _gone, ...rest } = state;
      state = rest;
    }
  }

  const rememberedZone = (): TzId | null => {
    try {
      return deps.zoneMemory?.read() ?? null;
    } catch {
      return null;
    }
  };

  /** 足の読み取りの失敗・やめた: 下書きを変えず、決まった文言の 1 文目 +「足は変わっていません。」（R3） */
  const legFailed = (my: number, notice: string) => {
    if (my !== legGen || !editing()) return;
    redraw(state.draft, { legAdd: { phase: 'failed', notice, undo: false } });
  };

  /** 足した足を下書きに写す（1 枚と、まとめて読んだ明細（#299）が使う。sheets = 足した明細の枚数） */
  const commitAddedLegs = (legs: Draft['legs'], planNotice: string, sheets: number) => {
    const before = state.draft;
    const point = pointAfterAdd({ ...before, legs }, null, touchedNow());
    // 損益の欄を本人が直した: その値を正として追加した行の分を足さない（R4）
    const typed = before.pnlYen !== state.initial.pnlYen;
    const notice = typed ? `${planNotice}。${ADD_LEGS_MSG.pnlTyped}` : planNotice;
    if (pointBase === null) pointBase = { draft: pointFields(before), marks: null };
    legUndo = { before: pointFields(before), after: pointFields(point.draft), sheets };
    redraw(point.draft, { error: null, legAdd: { phase: 'done', notice, undo: true } });
  };

  /** シートの行を書き換える（そのまとまりがまだ読んでいる間だけ） */
  const batchRow = (run: BatchRunner, i: number, patch: Partial<BatchRow>) => {
    if (batchRun !== run || !state.batch) return;
    set({
      batch: {
        ...state.batch,
        rows: state.batch.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)),
      },
    });
  };

  /** まとめて読むのを終える（シートを閉じる） */
  const endBatch = (run: BatchRunner) => {
    if (batchRun !== run) return;
    batchRun = null;
    if (state.batch) {
      const { batch: _b, ...rest } = state;
      state = rest;
    }
  };

  const cancelBatch = () => {
    const run = batchRun;
    if (!run) return;
    endBatch(run);
    run.cancel();
    if (!disposed) {
      redraw(state.draft);
      slots.pump();
    }
  };

  /**
   * ［明細から追加］ で 2 枚以上選んだ（#299・C87）: 選んだ明細を同時に（BATCH_PARALLEL 本まで）読み、全部終わってから選んだ順に
   * 足へ追加する（途中は足を変えない。［元に戻す］ は 1 回で全部戻す）
   */
  const addLegsBatch = async (files: readonly Blob[]) => {
    const prepare = deps.prepare;
    if (!prepare || !editing() || !state.read.option || batchRun) return;
    if (legReading() || state.draft.legs.length >= MAX_LEGS) return;
    dropLegNotice();
    const run = createBatchRunner();
    batchRun = run;
    redraw(state.draft, { error: null });
    set({
      batch: {
        source: 'legs',
        rows: files.map((): BatchRow => ({ kind: 'statement', phase: 'waiting', result: null })),
      },
    });
    await slots.idle();
    // 足に入ったら明細の並びに出す画像（#339。入らなければ閉じる）
    const shots: (PreviewHandle | null)[] = files.map(() => null);
    const results = await Promise.all(
      files.map(async (file, i): Promise<StatementFetch | null> => {
        let prepared: PrepareResult;
        try {
          prepared = await prepare(file);
        } catch {
          prepared = { ok: false, error: 'not_image' };
        }
        if (batchRun !== run) {
          if (prepared.ok) prepared.image.preview.close();
          return null;
        }
        if (prepared.ok) shots[i] = prepared.image.preview;
        if (!prepared.ok) {
          batchRow(run, i, { phase: 'failed', result: BATCH_RESULT.notImage });
          return {
            kind: 'failed',
            message: prepared.error === 'not_image' ? READ_MSG.notImage : READ_MSG.rejected,
          };
        }
        const image = prepared.image;
        const out = await run.run((ctl) => {
          batchRow(run, i, { phase: 'reading' });
          return fetchStatementRead(
            request,
            image,
            { ms: deps.statementReadTimeoutMs ?? READ_TIMEOUT_MS, ctl },
            () => {},
          );
        }, fatalRead);
        if (out === STOPPED) {
          batchRow(run, i, { phase: 'skipped' });
          return null;
        }
        batchRow(run, i, legRowOf(out));
        return out;
      }),
    );
    if (batchRun !== run || disposed || !editing()) {
      for (const p of shots) p?.close();
      if (batchRun === run && !disposed) endBatch(run);
      return;
    }
    endBatch(run);
    const outcomes: LegSheetOutcome[] = [];
    let legs = state.draft.legs;
    let sheets = 0;
    for (const [i, f] of results.entries()) {
      const shot = shots[i] ?? null;
      if (f === null || f.kind !== 'ok') {
        shot?.close();
        outcomes.push({
          kind: 'none',
          notice: failedText(f?.kind === 'failed' ? f.message : READ_MSG.failed),
        });
        continue;
      }
      if (legs.length >= MAX_LEGS) {
        shot?.close();
        outcomes.push({ kind: 'none', notice: ADD_LEGS_MSG.full });
        continue;
      }
      const plan = planAddLegs({
        legs,
        instrumentName: state.draft.instrumentName,
        instruments: legInstruments(),
        rows: f.result.rows,
        sheet: legSheets + sheets + 1,
        zone: rememberedZone(),
      });
      if (plan.kind !== 'added') {
        shot?.close();
        outcomes.push({ kind: 'none', notice: plan.notice });
        continue;
      }
      legs = plan.legs;
      sheets++;
      if (shot) sheetShots.add(legSheets + sheets, shot);
      outcomes.push({ kind: 'added', added: plan.added, notice: plan.notice });
    }
    const notice = batchLegsNotice(outcomes);
    if (sheets === 0) redraw(state.draft, { legAdd: { phase: 'failed', notice, undo: false } });
    else {
      legSheets += sheets;
      syncShots();
      commitAddedLegs(legs, notice, sheets);
    }
    if (results.some((r) => r?.kind === 'auth')) set({ error: AUTH_EXPIRED, errorKind: 'auth' });
    slots.pump();
  };

  /** 明細の読み取りの結果 → 進み具合のシートの行（足に入れる行の数） */
  const legRowOf = (out: StatementFetch): Partial<BatchRow> => {
    if (out.kind === 'auth') return { phase: 'failed', result: BATCH_RESULT.auth };
    if (out.kind === 'failed') return { phase: 'failed', result: statementFailText(out.message) };
    const pos = positionUnderlying(state.draft.instrumentName, legInstruments(), out.result.rows);
    const n = 'key' in pos ? pickAddRows(out.result.rows, pos.key).rows.length : 0;
    return {
      phase: 'done',
      result: n > 0 ? statementDoneText({ rows: 0, legs: n }) : BATCH_RESULT.noLegs,
    };
  };

  const setOneChart = async (slot: AnySlot, file: Blob, dropped = 0) => {
    if (!editing()) return;
    state = { ...state, error: null, chartDropped: dropped, chartUnread: 0 };
    await slots.setChart(slot, file);
  };

  /**
   * チャートの枠で 2 枚以上選んだ（#301・C87）: 入れられる枚数だけ時間足を同時に（BATCH_PARALLEL 本まで）読み、全部終わってから
   * 1 枚目を押した枠（差し替え）、2 枚目からを空いている枠へ一度に置く（途中は枠も時間足も変えない。保存しない）
   */
  const setCharts = async (slot: AnySlot, files: readonly Blob[]) => {
    const [one] = files;
    if (files.length <= 1) {
      if (one) await setOneChart(slot, one);
      return;
    }
    const prepare = deps.prepare;
    if (!prepare || !editing() || batchRun) return;
    const fill = () => ({ charts: state.charts ?? {}, extras: state.extras });
    const { sent, dropped } = splitByCapacity(files, chartFillTargets(slot, fill()));
    const [only] = sent;
    if (sent.length <= 1) {
      if (only) await setOneChart(slot, only, dropped);
      return;
    }
    const run = createBatchRunner();
    batchRun = run;
    const held = new Set<PreviewHandle>();
    state = {
      ...state,
      error: null,
      chartDropped: 0,
      chartUnread: 0,
      batch: {
        source: 'charts',
        rows: sent.map((): BatchRow => ({ kind: 'chart', phase: 'waiting', result: null })),
      },
    };
    redraw(state.draft);
    // ［明細から追加］ の 1 枚とチャートの 1 枚の読み取りが終わるまで、行は「待っています」のまま。待っている間はシートの先頭に
    // 待っている先の 1 行（#301 の再レビュー R2）
    const setWait = (wait: BatchWait | null) => {
      if (batchRun !== run || !state.batch || (state.batch.wait ?? null) === wait) return;
      const { wait: _w, ...rest } = state.batch;
      set({ batch: wait === null ? rest : { ...rest, wait } });
    };
    if (legReading()) {
      setWait('legs');
      await legIdle();
    }
    if (slots.reading()) setWait('chart');
    await slots.idle();
    if (batchRun !== run || disposed) return;
    setWait(null);
    const items = await readChartBatch({
      files: sent,
      prepare,
      request,
      readTimeoutMs: deps.readTimeoutMs ?? CHART_READ_TIMEOUT_MS,
      runner: run,
      row: (i, patch) => batchRow(run, i, patch),
      hold: (prepared) => {
        if (batchRun !== run) {
          if (prepared.ok) prepared.image.preview.close();
          return false;
        }
        if (prepared.ok) held.add(prepared.image.preview);
        return true;
      },
    });
    const closeHeld = () => {
      for (const p of held) p.close();
      held.clear();
    };
    if (batchRun !== run || disposed) {
      closeHeld();
      return;
    }
    endBatch(run);
    if (!editing()) {
      closeHeld();
      return;
    }
    // ここから同じ 1 回で置く（押した枠 → 空いている枠。#301 の R3）
    const targets = chartFillTargets(slot, fill());
    let lost = dropped;
    let auth = items.some((x) => x?.read?.kind === 'auth');
    const { items: live, unread } = placeable(items);
    let at = 0;
    for (const item of live) {
      const target = targets[at++];
      const to = target?.kind === 'slot' ? target.slot : target ? slots.addExtra() : null;
      if (!to) {
        lost++;
        continue;
      }
      held.delete(item.image.preview);
      slots.place(to, item.image, item.read);
      if (item.read?.kind === 'auth') auth = true;
    }
    closeHeld();
    redraw(state.draft, {
      chartDropped: lost,
      chartUnread: unread,
      ...(auth ? { error: AUTH_EXPIRED, errorKind: 'auth' as const } : {}),
    });
    slots.pump();
  };

  const addLegsFromStatement = async (files: Blob | readonly Blob[]) => {
    const list: readonly Blob[] = files instanceof Blob ? [files] : files;
    const [one] = list;
    if (list.length >= 2) await addLegsBatch(list);
    else if (one) await addLegsFromOne(one);
  };

  const addLegsFromOne = async (file: Blob) => {
    if (!deps.prepare || !editing() || !state.read.option) return;
    if (legReading() || state.draft.legs.length >= MAX_LEGS) return;
    dropLegNotice();
    legGen++;
    const my = legGen;
    const ctl = new AbortController();
    legAbort = ctl;
    redraw(state.draft, { legAdd: { phase: 'reading', notice: null, undo: false }, error: null });
    // 足に入ったら明細の並びに出す画像（#339。入らなければ finally で閉じる）
    let shot: PreviewHandle | null = null;
    try {
      let prepared: PrepareResult;
      try {
        prepared = await deps.prepare(file);
      } catch {
        prepared = { ok: false, error: 'not_image' };
      }
      if (prepared.ok) shot = prepared.image.preview;
      if (my !== legGen) return;
      if (!prepared.ok) {
        legFailed(
          my,
          failedText(prepared.error === 'not_image' ? READ_MSG.notImage : READ_MSG.rejected),
        );
        return;
      }
      const { bytes, contentType } = prepared.image;
      // 送っているチャートの時間足の読み取りがあれば終わるのを待つ（AI の読み取りは 1 つずつ）
      await slots.idle();
      if (my !== legGen) return;
      const res = await request(
        READ_PATH,
        { method: 'POST', headers: { 'Content-Type': contentType }, body: bytes as BodyInit },
        { ms: deps.statementReadTimeoutMs ?? READ_TIMEOUT_MS, ctl },
      );
      if (my !== legGen) return;
      if (res.status !== 200) {
        const kind = readFailureOf(res.status);
        if (kind === 'auth') throw new Failed('auth');
        legFailed(my, failedText(READ_MSG[kind]));
        return;
      }
      let json: unknown;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      if (my !== legGen) return;
      // 応答の明細の特徴（profile）は使わない: 口座を選び直さず、覚えない（KEEP-4）
      const result = parseReadResponse(json);
      if (result === null) {
        legFailed(my, failedText(READ_MSG.failed));
        return;
      }
      if (result.kind !== 'statement' || result.rows.length === 0) {
        legFailed(my, failedText(READ_MSG.notStatement));
        return;
      }
      if (!editing()) return;
      const plan = planAddLegs({
        legs: state.draft.legs,
        instrumentName: state.draft.instrumentName,
        instruments: legInstruments(),
        rows: result.rows,
        sheet: legSheets + 1,
        zone: rememberedZone(),
      });
      if (plan.kind !== 'added') {
        legFailed(my, plan.notice);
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
      if (my !== legGen) return;
      legFailed(my, failedText(READ_MSG.failed));
      if (kindOf(e) === 'auth') set({ error: AUTH_EXPIRED, errorKind: 'auth' });
    } finally {
      shot?.close();
      if (legAbort === ctl) legAbort = null;
      if (!disposed) slots.pump();
    }
  };

  const undoAddLegs = () => {
    const u = legUndo;
    if (!u || !editing()) return;
    legUndo = null;
    const back = undoAddPatch(state.draft, u.before, u.after);
    legSheets = Math.max(0, legSheets - u.sheets);
    if (u.sheets > 0) {
      sheetShots.trim(legSheets);
      syncShots();
    }
    const legs = back.legs ?? state.draft.legs;
    if (!legs.some(fromAddedStatement)) pointBase = null;
    const { legAdd: _gone, ...rest } = state;
    state = rest;
    redraw({ ...state.draft, ...back }, { error: null });
  };

  /** 送っている印を外す */
  function unsend() {
    if (state.sendingCharts) {
      const { sendingCharts: _s, ...rest } = state;
      state = rest;
    }
  }

  const self: EditController = {
    getState: () => state,
    draftKey: () => `${answerMode ? 'answer' : 'edit'}:${deps.id}`,
    fillMemo(fields) {
      return {
        draft: Object.fromEntries(fields.map((f) => [f, state.draft[f]])) as Partial<Draft>,
        marks: null,
        touched: fields.filter((f) => touched.has(f)),
        manualTouched: [],
        gapSlip: state.draft.gapSlip,
      };
    },
    restoreFill(memo, fields) {
      const trade = state.trade;
      if (state.phase !== 'editing' || trade === null) return;
      const values: Partial<Record<DraftField, unknown>> = {};
      for (const f of fields) values[f] = memo.draft[f];
      if (state.draft.gapSlip === 'unanswered' && memo.gapSlip !== 'unanswered') {
        values.gapSlip = memo.gapSlip;
      }
      for (const f of fields) {
        if (memo.touched.includes(f)) touched.add(f);
        else touched.delete(f);
      }
      const draft = { ...state.draft, ...(values as Partial<Draft>) };
      const next = withDraft(
        trade,
        state.instruments,
        state.accounts,
        draft,
        state.initial,
        state.refresh,
      );
      set({ ...next, ...(next.offer === null ? { refresh: false } : {}), error: null });
    },
    readAfter(action) {
      const draft = applyDraft(state.draft, action);
      if (state.trade === null) return readDraft(draft, EMPTY_CTX);
      return readDraft(
        draft,
        editCtxOf(state.trade, state.instruments, state.accounts, draft, state.initial),
      );
    },
    subscribe(fn) {
      listeners.add(fn);
      fn(state);
      return () => {
        listeners.delete(fn);
      };
    },
    load,
    update(action) {
      const trade = state.trade;
      if (state.phase !== 'editing' || trade === null) return;
      // 時・分を変えたら「時刻を保存しました」を消す（#393・C116）
      if (
        state.timesSaved &&
        action.type === 'set' &&
        (action.field === 'entryClocks' || action.field === 'exitClock')
      ) {
        const { timesSaved: _v, ...rest } = state;
        state = rest;
      }
      // チャートの時間足を利用者が選んだ: 後で届く読み取りで上書きせず、読み取りの印と知らせを消す（#27）
      if (action.type === 'set') {
        for (const slot of ['entry', 'exit'] as const) {
          if (action.field !== CHART_TIMEFRAME_FIELD[slot]) continue;
          slots.touch(slot, action.value as Timeframe | null);
          state = { ...state, charts: slots.view().charts };
          dropChartNotes();
        }
      }
      if (action.type === 'set') {
        touched.add(action.field);
        // 足の操作をしたら追加した直後の ［元に戻す］ は終わる（#263）
        if (action.field === 'legs') dropLegNotice();
      }
      let draft = applyDraft(state.draft, action);
      // 足を消した・直した: 決済の時点を決めていた追加の足でなくなったら、追加で替えた欄を戻す（#260 のレビュー N2 と同じ）
      if (action.type === 'set' && action.field === 'legs' && pointBase !== null) {
        draft = repointLegs(draft, null, pointBase, touchedNow()).draft;
      }
      let currencyCleared = state.currencyCleared;
      let fxCleared = state.fxCleared;
      if (action.type === 'set' && action.field === 'accountId') {
        const original = accountCurrencyOf(trade.snapshot);
        const before = draftCurrency(trade, state.accounts, state.draft);
        const after = draftCurrency(trade, state.accounts, draft);
        if (after !== before && after !== original) {
          // 通貨の違う口座へ: 損益・手数料を空に戻す（A9・U33）。付け替えた後に手で打った値も、通貨が変われば
          // その口座の通貨の金額ではなくなるので空にする（為替と同じ規則。再レビュー 3）
          draft = { ...draft, pnlYen: '', feeYen: '' };
          currencyCleared = true;
          fxCleared = state.draft.fxRate !== '';
        } else if (after === original && before !== original) {
          // 元の通貨へ戻した: 開いたときの値に戻す（保存の前なら取り消せる）
          draft = { ...draft, pnlYen: state.initial.pnlYen, feeYen: state.initial.feeYen };
          currencyCleared = false;
          fxCleared = false;
        }
      }
      // 為替: 意味を失う移り（口座の通貨が変わる・決まった価格の通貨どうしが違う。fxStale）なら空にし、開いたときの組へ
      // 戻したら開いたときの値に戻す（為替は組に縛られた値。#47 PR-2 のレビュー block）。銘柄の名前を打っている途中
      // （一覧に当たらない）では空にしない（再レビュー 2）
      const ctx = ctxOf(trade, state.instruments, state.accounts);
      const now = fxPairOf(draft, ctx);
      const initialPair = fxPairOf(state.initial, ctx);
      if (action.type === 'set' && action.field === 'fxRate') {
        fxBasis = now;
        fxAutoCleared = false;
      } else if (
        now.matched &&
        samePair(now, initialPair) &&
        (fxAutoCleared || fxStale(fxBasis, now))
      ) {
        // 開いたときの組へ戻した: 規則で空にした為替も、別の組で打った為替も、開いたときの値に戻す（3 回目の再レビュー 2）
        draft = { ...draft, fxRate: state.initial.fxRate };
        fxBasis = initialPair;
        fxAutoCleared = false;
      } else if (draft.fxRate !== '' && fxStale(fxBasis, now)) {
        draft = { ...draft, fxRate: '' };
        fxAutoCleared = true;
      } else {
        fxBasis = refineFxBasis(fxBasis, now);
      }
      const next = withDraft(
        trade,
        state.instruments,
        state.accounts,
        draft,
        state.initial,
        state.refresh,
      );
      // 違いが無くなったら選択も戻す（付け替えて戻したときに、押した覚えの無い「今の値」にならない。N-8）
      set({
        ...next,
        ...(next.offer === null ? { refresh: false } : {}),
        currencyCleared,
        fxCleared,
        error: null,
      });
    },
    setRefresh(on) {
      const trade = state.trade;
      if (state.phase !== 'editing' || trade === null) return;
      if (on && state.offer === null) return;
      const next = withDraft(
        trade,
        state.instruments,
        state.accounts,
        state.draft,
        state.initial,
        on,
      );
      set({ ...next, refresh: on, error: null });
    },
    saveTimes() {
      if (timesInflight) return timesInflight;
      if (inflight) return inflight;
      const p = doSaveTimes().finally(() => {
        timesInflight = null;
      });
      timesInflight = p;
      return p;
    },
    save() {
      if (timesInflight) return timesInflight;
      if (inflight) return inflight;
      const p = doSave().finally(() => {
        inflight = null;
      });
      inflight = p;
      return p;
    },
    setChart: setOneChart,
    setCharts,
    removeChart(slot) {
      if (!editing()) return;
      state = { ...state, error: null };
      dropChartNotes();
      slots.remove(slot);
    },
    addExtraChart() {
      if (!editing()) return null;
      dropChartNotes();
      return slots.addExtra();
    },
    setExtraTimeframe(slot, value) {
      if (!editing()) return;
      dropChartNotes();
      slots.setExtraTimeframe(slot, value);
    },
    setExtraNote(slot, note) {
      if (editing()) slots.setExtraNote(slot, note);
    },
    acceptChartTimeframe(slot) {
      if (editing()) slots.accept(slot);
    },
    restoreChart(slot) {
      if (!editing()) return;
      state = { ...state, error: null };
      dropChartNotes();
      slots.restore(slot);
    },
    addLegsFromStatement,
    cancelBatch,
    cancelLegRead() {
      if (!legReading()) return;
      legGen++;
      legAbort?.abort();
      legAbort = null;
      redraw(state.draft, {
        legAdd: { phase: 'failed', notice: ADD_LEGS_MSG.cancelled, undo: false },
      });
      queueMicrotask(() => slots.pump());
    },
    undoAddLegs,
    removeAddedSheet(sheet) {
      if (!editing() || batchRun || legReading()) return;
      const before = state.draft;
      const legs = withoutSheet(before.legs, sheet);
      const removed = before.legs.length - legs.length;
      if (removed === 0) return;
      // 足の削除と同じ道（決済の時点の戻し・損益の足し方）
      self.update({ type: 'set', field: 'legs', value: legs });
      if (state.draft === before) return;
      legUndo = { before: pointFields(before), after: pointFields(state.draft), sheets: 0 };
      redraw(state.draft, {
        legAdd: {
          phase: 'done',
          notice: sheetRemovedNotice(`明細 ${sheet + 1}`, removed),
          undo: true,
          removed: true,
        },
      });
    },
    dismissLegAdd() {
      if (!state.legAdd || legReading()) return;
      dropLegNotice();
      emit();
    },
    applyBarsRequest(req, updatedAt, bars, chartNow, prices, typing, proxy) {
      const before = state.trade;
      if (disposed || before === null) return;
      const trade = withChartPrices(before, prices, updatedAt);
      const { barsRequest: _old, chartNow: _now, chartAuto: _auto, ...kept } = trade;
      // その場でできた・読み直したらできていた: 足の要約も写す（足は画面が読む。#431）
      const rest = bars ? { ...kept, bars, ...(proxy ? { chartProxy: proxy } : {}) } : kept;
      // updatedAt は古い値に戻さない（先に届いた別の保存の応答のほうが新しいことがある）
      const base =
        updatedAt === undefined
          ? rest
          : { ...rest, updatedAt: Math.max(rest.updatedAt, updatedAt) };
      const next: StoredTrade = req
        ? { ...base, barsRequest: req, ...(chartNow ? { chartNow } : {}) }
        : base;
      const values: Partial<Record<PriceDraftField, string>> = {};
      if (state.phase === 'editing') {
        const stored = factsDraftOf(next.record, []);
        for (const f of filledFields(before, next)) {
          if (state.draft[f] === state.initial[f] && !touched.has(f) && f !== typing)
            values[f] = stored[f];
        }
      }
      if (Object.keys(values).length === 0) {
        set({ trade: next });
        return;
      }
      const draft = { ...state.draft, ...values };
      const initial = { ...state.initial, ...values };
      const read = withDraft(
        next,
        state.instruments,
        state.accounts,
        draft,
        initial,
        state.refresh,
      );
      set({ trade: next, initial, ...read });
    },
    dispose() {
      disposed = true;
      batchRun?.cancel();
      batchRun = null;
      gen++;
      legGen++;
      legAbort?.abort();
      legAbort = null;
      slots.clear();
      sheetShots.clear();
      listeners.clear();
    },
  };
  return self;
}
