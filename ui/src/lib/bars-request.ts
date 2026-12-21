// 足の依頼（#404・設計書 C121・C120）の純関数。DOM・通信なし。
// - 依頼の段の状態は保存した取引だけで決める（下書きのエントリーの時刻は見ない = API の bars_request.issue_of と同じ見方:
//   要約 bars の鍵があれば段ごと出さない・時刻のあるエントリーが無ければ「出せない」・印の有無と理由で 出せる / 依頼中 / 付けられなかった）
// - 印（barsRequest）は判定・R・集計に入らない（toTradeInput に写さない）。応答の理由の文字は画面に出さず、決まった文だけを選ぶ
import {
  type BarsRequestFailureReason,
  isPendingReview,
  type StoredRecord,
  type StoredTrade,
} from '../../../core/record';
import { answerHref } from './answer-queue';

/** 付けられなかった理由の文（API の bars_request.FAILURE_REASONS と同じ鍵。共有の fixture bars-request.json で突き合わせる） */
export const FAILURE_TEXT: Readonly<Record<BarsRequestFailureReason, string>> = {
  noSymbol: '銘柄に合うチャートが見つかりませんでした',
  noBars: 'その期間の足がありませんでした',
  priceMismatch: '足の価格が記録と合いませんでした',
  currencyMismatch: '足の通貨が記録と合いませんでした',
  noBarAtTime: '取引の時刻の足がありませんでした',
  writeRejected: 'チャートを保存できませんでした',
};
/** 知らない理由（画面より新しい道具が書いた理由など） */
export const FAILURE_UNKNOWN = 'チャートを付けられませんでした';

const REASONS = Object.keys(FAILURE_TEXT) as readonly BarsRequestFailureReason[];

export const BARS_REQUEST_TEXT = {
  title: '当時の足',
  request: 'チャートを作る',
  requested: 'チャートを依頼中です。付くとここに表示されます',
  /** 依頼中の札（振り返り待ちと同じ破線の中立の札） */
  requestedBadge: '依頼中',
  cancel: '依頼を取り消す',
  cancelName: 'チャートの依頼を取り消す',
  retry: 'もう一度依頼する',
  noTime: 'エントリーの時刻を入れるとチャートを作れます',
  /** 詳細の出せないの道（答えの画面の「時刻」の段・編集の画面へ） */
  enterTime: '時刻を入れる',
} as const;

/** 状態が替わった直後に押しても無視する間（ミリ秒）。依頼の直後の 2 度押しで取り消さない（#404 のデザインレビュー 1） */
export const BARS_REQUEST_GUARD_MS = 700;

/** 「i」（4 つの状態すべて。常に出すのは状態の 1 行だけ = ui-guidelines P1・C70） */
export const BARS_REQUEST_INFO = {
  label: '当時の足のチャート',
  body: '依頼したチャートは、当時の足を取得する処理を行ったときに付きます。すぐには表示されません。付くとここに当時の足が表示され、付けられなかったときは理由が表示されます。理由が表示されたら、もう一度依頼できます。',
} as const;

/** 送れなかったときの文（状態の文の下の赤の 1 行。ボタンは残す） */
export const BARS_REQUEST_FAILED = {
  network: '通信できませんでした。もう一度押してください。',
  notFound: 'この取引は見つかりませんでした。',
  hasBars: 'チャートはもう付いています。開き直すと表示されます。',
  other: '依頼を保存できませんでした。',
} as const;

export const barsRequestPath = (tradeId: string) =>
  `/api/trades/${encodeURIComponent(tradeId)}/bars-request`;

/** 置く画面（id の接頭辞。当時の足の `<prefix>-bars` とは別の id） */
export type BarsRequestPrefix = 'detail' | 'answer';

export function barsRequestIds(prefix: BarsRequestPrefix) {
  const base = `${prefix}-bars-request`;
  return {
    section: base,
    title: `${base}-title`,
    line: `${base}-line`,
    action: `${base}-action`,
    error: `${base}-error`,
    info: `info-${base}`,
  } as const;
}

/** 応答の印の検査（崩れていれば null。知らない理由の文字は reason: null で残す = 汎用の文） */
export type ParsedBarsRequest = {
  readonly requestedAt: number;
  readonly failure?: { readonly reason: BarsRequestFailureReason | null; readonly at: number };
};

export function parseBarsRequest(v: unknown): ParsedBarsRequest | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as { requestedAt?: unknown; failure?: unknown };
  if (typeof o.requestedAt !== 'number' || !Number.isFinite(o.requestedAt)) return null;
  if (o.failure === undefined) return { requestedAt: o.requestedAt };
  const f = o.failure as { reason?: unknown; at?: unknown } | null;
  if (typeof f !== 'object' || f === null) return null;
  if (typeof f.reason !== 'string' || typeof f.at !== 'number' || !Number.isFinite(f.at)) {
    return null;
  }
  const reason = (REASONS as readonly string[]).includes(f.reason)
    ? (f.reason as BarsRequestFailureReason)
    : null;
  return { requestedAt: o.requestedAt, failure: { reason, at: f.at } };
}

/** 時刻のあるエントリーが 1 つでもあるか（API の bars.first_entry_time と同じ見方。日付だけのエントリーは数えない） */
export function hasEntryTime(record: StoredRecord): boolean {
  return (record.entries ?? []).some((e) => typeof e.time === 'number');
}

export type BarsRequestState =
  | { readonly kind: 'noTime' }
  | { readonly kind: 'ready' }
  | { readonly kind: 'requested' }
  | { readonly kind: 'failed'; readonly reason: BarsRequestFailureReason | null };

/**
 * 依頼の段の状態（null = 段ごと出さない = 取引が無い・要約 bars の鍵がある）。保存した取引だけで決める
 */
export function barsRequestState(trade: StoredTrade | null): BarsRequestState | null {
  if (trade === null) return null;
  if ((trade as { bars?: unknown }).bars !== undefined) return null;
  if (!hasEntryTime(trade.record)) return { kind: 'noTime' };
  const req = parseBarsRequest((trade as { barsRequest?: unknown }).barsRequest);
  if (req === null) return { kind: 'ready' };
  if (req.failure === undefined) return { kind: 'requested' };
  return { kind: 'failed', reason: req.failure.reason };
}

/**
 * 答えの画面の段の状態: 出せない（noTime）は、日付だけのエントリーがある取引（同じ画面の「時刻」の段で時・分を入れられる）だけに
 * 出す。時刻も日付も無いエントリーの取引は答えの画面で時刻を入れられないので段ごと出さない（1 画面の形を削らない。詳細では出す =
 * 編集の画面で時刻を入れられる）
 */
export function answerBarsRequestState(trade: StoredTrade | null): BarsRequestState | null {
  const s = barsRequestState(trade);
  if (s?.kind !== 'noTime' || trade === null) return s;
  return (trade.record.entries ?? []).some((e) => typeof (e as { day?: unknown }).day === 'string')
    ? s
    : null;
}

export type BarsRequestOp = 'request' | 'cancel';

export interface BarsRequestView {
  /** 状態の文（出せるは null） */
  readonly line: string | null;
  /** 状態の文の見え方: hint = 注記 / failed = 付けられなかった（誤りの 1 行の形） */
  readonly tone: 'hint' | 'failed';
  /** 見出しの行の札（依頼中だけ） */
  readonly badge: string | null;
  /** ボタン（出せないは null）。name = 読み上げの名前（文字と違うときだけ）。quiet = 1 段軽い重さ（取り消し） */
  readonly action: {
    readonly label: string;
    readonly name?: string;
    readonly op: BarsRequestOp;
    /** 送っている間（押せない形） */
    readonly busy: boolean;
    readonly quiet?: true;
  } | null;
  /** 送れなかったときの文 */
  readonly error: string | null;
}

export function barsRequestView(
  state: BarsRequestState,
  ctl: { readonly busy: BarsRequestOp | null; readonly error: string | null },
): BarsRequestView {
  const busy = ctl.busy !== null;
  const T = BARS_REQUEST_TEXT;
  switch (state.kind) {
    case 'noTime':
      return { line: T.noTime, tone: 'hint', badge: null, action: null, error: null };
    case 'ready':
      return {
        line: null,
        tone: 'hint',
        badge: null,
        action: { label: T.request, op: 'request', busy },
        error: ctl.error,
      };
    case 'requested':
      return {
        line: T.requested,
        tone: 'hint',
        badge: T.requestedBadge,
        action: { label: T.cancel, name: T.cancelName, op: 'cancel', busy, quiet: true },
        error: ctl.error,
      };
    case 'failed':
      return {
        line: state.reason === null ? FAILURE_UNKNOWN : FAILURE_TEXT[state.reason],
        tone: 'failed',
        badge: null,
        action: { label: T.retry, op: 'request', busy },
        error: ctl.error,
      };
  }
}

/**
 * 詳細の「出せない」から時刻を入れに行く先（#404 のデザインレビュー 5）: 振り返り待ちは、日付だけのエントリーがあれば答えの画面
 * （「時刻」の段）。答えのある取引は、直せる取引なら編集の画面（取引の欄で時刻を入れる）。どこでも入れられなければ null（文だけ）
 */
export function enterTimeHref(trade: StoredTrade, editable: boolean): string | null {
  if (isPendingReview(trade.record)) {
    const hasDay = (trade.record.entries ?? []).some(
      (e) => typeof (e as { day?: unknown }).day === 'string',
    );
    return hasDay ? answerHref(trade.id) : null;
  }
  return editable ? `/trades/${encodeURIComponent(trade.id)}/edit` : null;
}
