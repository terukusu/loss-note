// 保存の形（記録の API が返す取引・銘柄・口座・設定。設計書 4 章・Issue #4・#47・ADR-0004・ADR-0012）と、計算の入力への写し。
// 取引は記録したときの銘柄の値（乗数・数量の刻み・価格の通貨・原資産の種類・商品の形）と、その取引の口座の資金・許容リスクを
// snapshot に写して持つ。後で銘柄・口座を直しても過去の取引は変わらない（C36・C41）。判定・R・損益は保存しない（4.2 導出）。
// 価格は銘柄の価格の通貨、金額は口座の通貨、時点はエポックからのミリ秒（core/trade.ts と同じ）。表示の丸めはしない。
// 金額の鍵の名前（capitalYen・statementPnlYen・amountYen・valueYen）は歴史的に `…Yen` のまま。外貨の口座ではその通貨の金額
// （#47 PR-2・C43。鍵を変えると保存済みの取引・口座を書き換えることになるため。円の口座では今と同じ円）
import type { EmotionTagId } from './emotion-tags';
import type { Reflection } from './reflection';
import type {
  Entry,
  ExitOrderType,
  ExitReason,
  LcMove,
  Leg,
  OptionPosition,
  Side,
  Timeframe,
  TimeframeChange,
  TradeInput,
} from './trade';

/** 取引の状態（この Issue は closed だけを受ける。ほかは縦切り 3 の余地） */
export type TradeStatus = 'planned' | 'open' | 'closed' | 'skipped';
/** 記録の出どころ（この Issue は manual だけを作る） */
export type RecordSource = 'manual' | 'statement' | 'import';
export type StopOrderPlaced = 'placed' | 'notPlaced' | 'unanswered';
/** 「窓・滑りでしたか」の答え */
export type GapSlip = 'yes' | 'no' | 'unanswered';
export type UnderlyingKind = 'index' | 'fx' | 'commodity' | 'crypto' | 'stock' | 'other';
export type ProductForm = 'spotCfd' | 'future' | 'option';
export type PerformanceUnit = 'R' | 'yen';
/** オプションのポジションの 1R の決め方（4.7・C50）: maxLoss = 「最大損失まで」（LC と見込みを持たない） */
export type RiskPlan = NonNullable<OptionPosition['riskPlan']>;

/**
 * 取引の文書の版: 足の無い取引は 1、足を持つ取引は 2（4.7・C46・ADR-0020 の決定 7）、振り返り待ちの取引は 3
 * （#363・C104・ADR-0032。埋めたら本文の形で 1 / 2 に戻る）
 */
export type SchemaVersion = 1 | 2 | 3;

/** 明細の手数料の欄（口座の通貨。費用を正の数。7.5） */
export interface Fee {
  readonly label?: string;
  readonly amountYen: number;
}

/**
 * 保存したエントリー: 計算の入力のエントリーに、日付だけのエントリーの日付 day（#393・C115。YYYY-MM-DD・日本時間。
 * time と同時に持たない。足を持つ取引は持たない）を足したもの。計算は day を読まない（core/date-only.ts）
 */
export type RecordEntry = Entry & { readonly day?: string };

export interface RecordExit {
  /** 日付だけの決済（dateOnly）では、その日の日本時間の終わり（翌日 0 時の 1 ms 前。#393・C115） */
  readonly time: number;
  /**
   * 日付だけの決済の印（#393・C115。true のときだけ保存する。足を持つ取引は持たない）。日付だけの取引を直す PUT の
   * 本文は true / false のどちらかを必ず送る（鍵が無いと API が 409 dateOnlyMissing）
   */
  readonly dateOnly?: true;
  readonly price: number;
  readonly fxRate?: number;
  readonly orderType: ExitOrderType;
  readonly reason: ExitReason;
  readonly gapSlip: GapSlip;
  readonly emotion?: string;
  readonly review?: string;
}

/** 取引の記録（API に送る本文。応答では既定が埋まっている） */
export interface TradeRecord {
  readonly status: TradeStatus;
  readonly source: RecordSource;
  readonly instrumentId: string;
  /** 口座の ID（#47。無い = 既定の口座。移す前の取引・口座 1 つの利用者の取引） */
  readonly accountId?: string;
  /** 足を持つ取引ではポジションの向き（原資産が上がって得 = L。C47） */
  readonly side: Side;
  /** 限月・P / C・行使価格: 足を持たない取引だけ（足を持つ取引では API が 400。4.7） */
  readonly contractMonth?: string;
  readonly optionType?: 'P' | 'C';
  readonly strike?: number;
  readonly timeframe?: Timeframe;
  readonly lc?: number;
  /** 崩れの条件（一文） */
  readonly brokenCondition?: string;
  readonly lcBasis: 'chart' | 'amount';
  readonly tp?: number;
  readonly thesis?: string;
  readonly entryEmotion?: string;
  readonly stopOrderPlaced: StopOrderPlaced;
  readonly planFxRate?: number;
  readonly plannedAt?: number;
  readonly lcDecidedBeforeEntry: boolean;
  readonly lcMove: LcMove;
  readonly timeframeChange: TimeframeChange;
  readonly entries: readonly [RecordEntry, ...RecordEntry[]];
  readonly exit: RecordExit;
  readonly statementPnlYen?: number;
  readonly fees: readonly Fee[];
  readonly entryChartTimeframe?: Timeframe;
  readonly exitChartTimeframe?: Timeframe;
  /** 付属のチャート（#89。最大 5 枚・追加した順。判定に使わない）。付属の無い取引には鍵が無い */
  readonly extraCharts?: readonly ExtraChart[];
  /**
   * オプションのポジションの足（#116・4.7・C46。1〜10 本・建てた順）。持つ取引は「原資産の取引 + 足」で、
   * entries は 1 つ（price = 建てたときの原資産・quantity = 1）、exit.price = 決済したときの原資産、lc・tp = 原資産。
   * 足の無い取引（先物・現物・CFD・前からのオプションの取引）には鍵が無い
   */
  readonly legs?: readonly [Leg, ...Leg[]];
  /** 1R の決め方（足を持つ取引だけ。無い = LC の価格か「なし」。maxLoss は lc・lcLossPlanYen と同時に持たない） */
  readonly riskPlan?: RiskPlan;
  /** LC での損失の見込み（口座の通貨・正の数。足を持つ取引だけ。C49 の (1)・K15） */
  readonly lcLossPlanYen?: number;
  /**
   * 振り返り待ちを埋める本文の印（#363・ADR-0032。PUT の本文だけ。API は保存しない = 読み戻しに鍵は無い）。
   * 答えのある取引は false か鍵なし
   */
  readonly pendingReview?: false;
}

/**
 * 振り返り待ち（#363・C104）が持たない答えの欄（入る前に決めた LC・「最大損失まで」・LC を入る前に決めていたか・
 * LC を動かしたか・時間足を変えたか と、LC に結び付く崩れの条件・LC での損失の見込み）。エントリーごとの LC も答え。
 * API の schema.PENDING_ANSWER_FIELDS と同じ
 */
export const ANSWER_KEYS = [
  'lc',
  'riskPlan',
  'lcDecidedBeforeEntry',
  'lcMove',
  'timeframeChange',
  'brokenCondition',
  'lcLossPlanYen',
] as const;
export type AnswerKey = (typeof ANSWER_KEYS)[number];

/**
 * 振り返り待ちのエントリー（LC を持たない）。足を持つ取引は建てたときの原資産（price）を持たないことがある
 * （#377・C108。足の無い振り返り待ちは API が必須にする）
 */
export type PendingEntry = Omit<RecordEntry, 'lc' | 'price'> & {
  readonly price?: number;
  readonly lc?: never;
};

/** 振り返り待ちの決済。足を持つ取引は決済したときの原資産（price）を持たないことがある（#377・C108） */
export type PendingExit = Omit<RecordExit, 'price'> & { readonly price?: number };

/**
 * 振り返り待ちの取引の記録（#363・C104・ADR-0032）: 決済済みの取引の事実（銘柄・向き・エントリー・決済・為替・明細の損益・
 * 手数料・注文の種類・TP・根拠・チャート・足・口座）だけを持ち、答えの欄を持たない（未回答）。判定・集計に入れない。
 * 足を持つ取引は向き・建てたとき / 決済したときの原資産を持たないことがある（#377・C108。3 つは別々に省ける）
 */
export type PendingTradeRecord = Omit<
  TradeRecord,
  AnswerKey | 'entries' | 'pendingReview' | 'side' | 'exit'
> & {
  readonly pendingReview: true;
  /** 足を持つ取引は向きを持たないことがある（#377・C108。答えの画面・事実の直しで入る） */
  readonly side?: Side;
  readonly entries: readonly [PendingEntry, ...PendingEntry[]];
  readonly exit: PendingExit;
} & { readonly [K in AnswerKey]?: never };

/** 保存した取引の記録（答えのある取引か振り返り待ち） */
export type StoredRecord = TradeRecord | PendingTradeRecord;

/** 振り返り待ちの取引か（record.pendingReview が true のときだけ） */
export function isPendingReview(record: StoredRecord): record is PendingTradeRecord {
  return record.pendingReview === true;
}

/**
 * 振り返り待ちの足を持つ取引で、建てたとき・決済したときの原資産の価格のどちらかがまだ無いか（#377・C108）。
 * 詳細のカードの文・答えの画面の原資産の 2 欄を出すかに使う
 */
export function lacksUnderlyingPrice(record: StoredRecord): boolean {
  return (
    isPendingReview(record) &&
    record.legs !== undefined &&
    (record.entries[0].price === undefined || record.exit.price === undefined)
  );
}

/** 答えのある取引か（振り返り待ちでない。型の絞り込み） */
export function isAnswered<T extends { readonly record: StoredRecord }>(
  trade: T,
): trade is T & { readonly record: TradeRecord } {
  return !isPendingReview(trade.record);
}

/** 記録したときの銘柄の値 */
export interface InstrumentSnapshot {
  readonly multiplier: number;
  readonly quantityStep: number;
  /** ISO 4217 の 3 文字。null = 未設定（口座の通貨と同じとみなさない） */
  readonly priceCurrency: string | null;
  readonly underlyingKind: UnderlyingKind;
  readonly productForm: ProductForm;
}

/** 記録したときに API が写した値（本文では送らない） */
export interface TradeSnapshot {
  readonly instrument: InstrumentSnapshot;
  /** 記録したときの、その取引の口座の資金（口座の通貨）。資金が未設定の口座で記録した取引は null */
  readonly capitalYen: number | null;
  /** 記録したときの、その取引の口座の許容リスク（%） */
  readonly riskTolerancePct: number;
  /** 記録したとき（付け替えたとき）の口座の通貨（ISO 4217 の 3 文字。#47 PR-2）。無い = JPY（移す前・PR-1 の取引） */
  readonly accountCurrency?: string;
}

/** 口座の通貨の既定（口座の `currency`・snapshot の `accountCurrency` が無いときの値） */
export const DEFAULT_CURRENCY = 'JPY';

/** 取引の口座の通貨（snapshot に無ければ JPY。API の accounts.account_snapshot と同じ） */
export function accountCurrencyOf(snapshot: Pick<TradeSnapshot, 'accountCurrency'>): string {
  return snapshot.accountCurrency || DEFAULT_CURRENCY;
}

/** 付属のチャートの枠（#89。x1〜x5） */
export type ExtraChartSlot = 'x1' | 'x2' | 'x3' | 'x4' | 'x5';

/** 付属のチャートの記録（枠・任意の時間足・任意の一言 40 字まで） */
export interface ExtraChart {
  readonly slot: ExtraChartSlot;
  readonly timeframe?: Timeframe;
  readonly note?: string;
}

/** 保存したチャート画像の要約（形式と大きさだけ。バイト列は API の /api/trades/{id}/charts/{slot} から読む。Issue #12） */
export interface ChartMeta {
  readonly contentType: 'image/png' | 'image/jpeg';
  readonly size: number;
}

/**
 * 取引に付けた足のデータ（OHLCV）の要約（#365・設計書 4.9・C110・ADR-0034）。取引の文書の最上位（record の外）にあり、判定・R・
 * 集計の入力には入らない（toTradeInput に写さない）。足の本体は GET /api/trades/{id}/bars で読む（答えの画面が描く。#386・C112）
 */
export interface BarsSummary {
  readonly timeframe: Timeframe;
  /** 足の本数（1〜5,000） */
  readonly count: number;
  /** 最初の足・最後の足の開始の時刻（ミリ秒） */
  readonly firstTime: number;
  readonly lastTime: number;
}

/** 管理用の道具が足を付けられなかった理由（#404・C120。API の bars_request.FAILURE_REASONS と同じ） */
export type BarsRequestFailureReason =
  | 'noSymbol'
  | 'noBars'
  | 'priceMismatch'
  | 'currencyMismatch'
  | 'noBarAtTime'
  | 'writeRejected';

/** ［チャートを作る］ でその場で作れなかった理由（#431・C128。API の bars_request.TRY_REASONS と同じ） */
export type BarsTryReason =
  | 'noSymbol'
  | 'noBars'
  | 'priceMismatch'
  | 'currencyMismatch'
  | 'noBarAtTime'
  | 'forming'
  | 'unavailable'
  | 'busy'
  /** 1 日の費用の上限（日付が替われば作れる。#441） */
  | 'budget';

/**
 * 足の依頼の印（#404・設計書 4.9・C120・ADR-0034 の追記）。取引の文書の最上位（record の外）にあり、判定・R・集計の入力には
 * 入らない（toTradeInput に写さない）。書くのは PUT / DELETE /api/trades/{id}/bars-request と足を付ける書き込み（付けたら外れる）と
 * 管理用の道具（付けられなかった理由）だけ
 */
export interface BarsRequest {
  /** 依頼した（出し直した）時刻（ミリ秒） */
  readonly requestedAt: number;
  /** 道具が付けられなかったとき（理由と書いた時刻）。出し直すと消える */
  readonly failure?: { readonly reason: BarsRequestFailureReason; readonly at: number };
  /** その場で作れなかったとき（#431。理由と書いた時刻。印は残る = 手元の道具の対象）。出し直すと消える */
  readonly tried?: { readonly reason: BarsTryReason; readonly at: number };
}

export type ChartPriceField = 'entry' | 'exit';
/** チャートの値で入れた価格と、値を読んだ足の時間足 */
export interface ChartPrice {
  readonly price: number;
  readonly timeframe: string;
}
/**
 * チャートの値で入れた原資産の価格の印（#459・設計書 C139）。record の外にあり、判定・R・集計の入力には入らない。書くのは API だけ
 * （足が付いたとき）。応答にあるのは、入れた値のままの欄だけ
 */
export type ChartPrices = { readonly [K in ChartPriceField]?: ChartPrice };

export interface StoredTrade<R extends StoredRecord = StoredRecord> {
  readonly id: string;
  /** 足を持つ取引だけ 2・振り返り待ちは 3（API が本文の形で決める） */
  readonly schemaVersion: SchemaVersion;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly snapshot: TradeSnapshot;
  /** 答えのある取引の記録か、振り返り待ちの記録（#363。isPendingReview で見分ける） */
  readonly record: R;
  /** 根拠の足のチャート（エントリー時・決済時・付属 x1〜x5。ある枠だけ。チャートの無い取引には鍵が無い） */
  readonly charts?: { readonly [K in 'entry' | 'exit' | ExtraChartSlot]?: ChartMeta };
  /**
   * 心理のタグ（#156・C55・ADR-0022）。record の外に持ち、判定・R・集計の入力には入らない。付いている取引だけ鍵がある
   * （一覧の順・重複なし・平常心はほかと同時に無い）。書くのは PUT /api/trade-emotions だけ
   */
  readonly emotionTags?: readonly EmotionTagId[];
  /**
   * Good / More（#123・C58・ADR-0024。record の外で判定・R・集計の入力に入らない）。両側とも空なら鍵が無い。
   * 書くのは PUT /api/trade-reflections だけ。読むときは core/reflection.ts の normalizeReflection を通す
   */
  readonly reflection?: Reflection;
  /**
   * 両建てのまとまりの逆参照（#266・C75・ADR-0027。record の外で判定・R の入力に入らない）。メンバーの取引だけ鍵がある。
   * 書くのはまとまりの入口（POST / PUT / DELETE /api/position-groups）だけ
   */
  readonly positionGroupId?: string;
  /** 足のデータの要約（#365。足を付けた取引だけ鍵がある。書くのは PUT /api/trades/{id}/bars と管理用の道具だけ） */
  readonly bars?: BarsSummary;
  /** 足の依頼の印（#404。依頼の出ている取引だけ鍵がある） */
  readonly barsRequest?: BarsRequest;
  /** チャートの値で入れた原資産の価格の印（#459。日経 225 のオプションだけ） */
  readonly chartPrices?: ChartPrices;
  /** 印のある取引のうち、今その場で作れるもの（#431。1 件の取引を読んだ応答と、一覧のページ（#443）だけ・保存しない） */
  readonly chartNow?: boolean;
  /**
   * 保有中の含み損益に使うオプションの気配を読めるか（#445・#463。足を持つ取引の 1 件の応答だけ・保存しない）: true = 読める /
   * noSource = アプリに取得元が無い / notTarget = 対応していない銘柄
   */
  readonly optionPrices?: true | 'noSource' | 'notTarget';
  /**
   * 別の物の足でチャートを描く取引（1 件の応答だけ・保存しない。価格と損益を足から出さない）: 日経平均VI の先物で、nikkeivi =
   * 日経 225 の足（まだ足が無い取引も。#469・C143）/ nikkeiviIv = 日経 225 の IV の足（#484・C148）
   */
  readonly chartProxy?: 'nikkeivi' | 'nikkeiviIv';
  /** 答えの画面を開いたら、押さなくてもチャートを作り始めてよい振り返り待ち（#439。chartNow と同じく 1 件の応答だけ・保存しない） */
  readonly chartAuto?: boolean;
  /** チャートをその場で作る取得元のある環境か（#439。取引を作った応答と、作れない印のある 1 件の応答（#463）だけ・保存しない） */
  readonly chartSources?: boolean;
}

/** 答えのある取引（振り返り待ちでない。#363）。計算の入力に写せるのはこの形だけ */
export type AnsweredTrade = StoredTrade<TradeRecord>;

/** 両建てのまとまりのメンバーの役割（main = 本玉 / hedge = 決済の代わり。C76） */
export type GroupRole = 'main' | 'hedge';

/** 両建てのまとまりの決済の上書き（4.8 の `exit`。どれも任意） */
export interface GroupExitBody {
  /** 本人が直した固定の価格（正の数） */
  readonly price?: number;
  /** 決済の代わりを建てた注文の種類（無い = 不明。C78） */
  readonly orderType?: 'stop' | 'market' | 'limit';
  /** 決済の理由（無い = 最初の本玉の決済の理由） */
  readonly reason?: ExitReason;
}

/** まとまりを結ぶ・置き換える本文（POST / PUT /api/position-groups。#266） */
export interface PositionGroupBody {
  readonly members: readonly { readonly tradeId: string; readonly role: GroupRole }[];
  readonly exit?: GroupExitBody;
}

/** 保存した両建てのまとまり（GET /api/position-groups の 1 件。4.8・#266） */
export interface StoredPositionGroup {
  readonly id: string;
  readonly schemaVersion: number;
  /** 2〜10 件。並びは結んだ順（計算には使わない）。時刻は取引の写しで、範囲の読みだけに使う */
  readonly members: readonly {
    readonly tradeId: string;
    readonly role: GroupRole;
    readonly entryTime: number | null;
    readonly exitTime: number;
  }[];
  readonly exit?: GroupExitBody;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** 銘柄の本文（省いた欄は API が既定を入れる） */
export interface InstrumentBody {
  readonly name: string;
  readonly underlying?: string;
  readonly underlyingKind?: UnderlyingKind;
  readonly productForm?: ProductForm;
  readonly priceCurrency?: string | null;
  readonly multiplier?: number;
  readonly quantityStep?: number;
}

export interface InstrumentRecord {
  readonly id: string;
  readonly name: string;
  readonly underlying?: string;
  readonly underlyingKind: UnderlyingKind;
  readonly productForm: ProductForm;
  readonly priceCurrency: string | null;
  readonly multiplier: number;
  readonly quantityStep: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SettingsBody {
  readonly capitalYen: number | null;
  readonly riskTolerancePct: number;
  readonly performanceUnit: PerformanceUnit;
}

/** 設定（#47 の後、資金・許容リスク・資金の履歴は既定の口座へ移す元。画面は performanceUnit だけを使う） */
export interface SettingsRecord extends SettingsBody {
  /** 資金が変わったときの値と時刻（古い順） */
  readonly capitalHistory: readonly CapitalHistoryEntry[];
}

/** 既定の口座の ID（決まった値。API の accounts.DEFAULT_ACCOUNT_ID と同じ） */
export const DEFAULT_ACCOUNT_ID = 'default';
/** 既定の口座の名前（移し替えで作る。設定の画面で直せる） */
export const DEFAULT_ACCOUNT_NAME = '口座 1';

/** 取引の口座の ID（無ければ既定の口座。API の accounts.account_id_of と同じ） */
export function accountIdOf(record: Pick<TradeRecord, 'accountId'>): string {
  return record.accountId || DEFAULT_ACCOUNT_ID;
}

/** 資金の履歴の 1 件（古い順に積む） */
export interface CapitalHistoryEntry {
  /** 資金（その行の通貨。鍵の名前は歴史的に `…Yen`） */
  readonly valueYen: number | null;
  readonly at: number;
  /** その行の通貨（口座の履歴の #47 PR-2 からの行だけ。無い = JPY。設定の履歴には無い） */
  readonly currency?: string;
}

/** 口座（#47） */
export interface AccountRecord {
  readonly id: string;
  readonly name: string;
  /** 口座の通貨（ISO 4217 の 3 文字。API はいつも返す。保存に無い = JPY。#47 PR-2） */
  readonly currency: string;
  /** 資金（口座の通貨）。未設定は null */
  readonly capitalYen: number | null;
  readonly riskTolerancePct: number;
  readonly capitalHistory: readonly CapitalHistoryEntry[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** 口座を足す本文（省いた通貨は JPY・資金は未設定・許容リスクは 1） */
export interface AccountBody {
  readonly name: string;
  readonly currency?: string;
  readonly capitalYen?: number | null;
  readonly riskTolerancePct?: number;
}

/** 口座を直す本文（3 欄を丸ごと。通貨は省くと今のまま。取引のある口座の通貨を変えると 409） */
export interface AccountPut {
  readonly name: string;
  readonly currency?: string;
  readonly capitalYen: number | null;
  readonly riskTolerancePct: number;
}

/** 手数料の欄の合計（口座の通貨。空なら 0。丸めない） */
export function feesTotalYen(fees: readonly Fee[]): number {
  let sum = 0;
  for (const f of fees) sum += f.amountYen;
  return sum;
}

/**
 * 保存した取引を計算の入力に写す。銘柄の値・資金・許容リスクは snapshot だけから取る（今の銘柄・設定を引かない）。
 * 判定に使わない欄（崩れの条件・根拠・感情・総評・TP・限月・P / C・行使価格・逆指値を入れた・銘柄の ID）は写さない。
 * 足を持つ取引（#116）は option に足・LC での損失の見込み・1R の決め方（「最大損失まで」riskPlan。#114）を写す
 * （足の無い取引には option を足さない）。振り返り待ち（#363）は答えが無いので写さない（呼ぶ前に isPendingReview で分ける）
 */
export function toTradeInput(stored: {
  readonly record: TradeRecord;
  readonly snapshot: TradeSnapshot;
}): TradeInput {
  const { record: r, snapshot: s } = stored;
  const x = r.exit;
  return {
    side: r.side,
    instrument: {
      multiplier: s.instrument.multiplier,
      quantityStep: s.instrument.quantityStep,
      // 未設定（null）は口座の通貨と同じとみなさない（F11）。snapshot に口座の通貨が無ければ JPY（F15）
      priceInAccountCurrency:
        s.instrument.priceCurrency !== null && s.instrument.priceCurrency === accountCurrencyOf(s),
    },
    entries: r.entries,
    ...(r.lc === undefined ? {} : { lc: r.lc }),
    lcBasis: r.lcBasis,
    lcDecidedBeforeEntry: r.lcDecidedBeforeEntry,
    lcMove: r.lcMove,
    timeframeChange: r.timeframeChange,
    ...(r.timeframe === undefined ? {} : { timeframe: r.timeframe }),
    ...(r.entryChartTimeframe === undefined ? {} : { entryChartTimeframe: r.entryChartTimeframe }),
    ...(r.exitChartTimeframe === undefined ? {} : { exitChartTimeframe: r.exitChartTimeframe }),
    exit: {
      time: x.time,
      price: x.price,
      orderType: x.orderType,
      reason: x.reason,
      ...(x.fxRate === undefined ? {} : { fxRate: x.fxRate }),
    },
    ...(r.statementPnlYen === undefined ? {} : { statementPnlYen: r.statementPnlYen }),
    feesTotalYen: feesTotalYen(r.fees),
    ...(x.gapSlip === 'unanswered' ? {} : { gapSlipAnswer: x.gapSlip === 'yes' }),
    ...(r.planFxRate === undefined ? {} : { planFxRate: r.planFxRate }),
    ...(s.capitalYen === null ? {} : { capitalYen: s.capitalYen }),
    riskTolerancePct: s.riskTolerancePct,
    ...(r.plannedAt === undefined ? {} : { plannedAt: r.plannedAt }),
    ...(r.legs === undefined
      ? {}
      : {
          option: {
            legs: r.legs,
            ...(r.lcLossPlanYen === undefined ? {} : { lcLossPlanYen: r.lcLossPlanYen }),
            ...(r.riskPlan === undefined ? {} : { riskPlan: r.riskPlan }),
          },
        }),
  };
}
