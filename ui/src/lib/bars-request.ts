// 足の依頼（#404・設計書 C121・C120）の純関数。DOM・通信なし。
// - 依頼の段の状態は保存した取引だけで決める（下書きのエントリーの時刻は見ない = API の bars_request.issue_of と同じ見方:
//   要約 bars の鍵があれば段ごと出さない・時刻のあるエントリーが無ければ「出せない」・印の理由で 作れる / アプリでは作れない /
//   もう一度作れる / データが合わない / 付けられなかった）。「待てばできる」と読める状態は置かない（#441）
// - 印（barsRequest）は判定・R・集計に入らない（toTradeInput に写さない）。応答の理由の文字は画面に出さず、決まった文だけを選ぶ
import {
  type BarsRequestFailureReason,
  type BarsTryReason,
  isPendingReview,
  type StoredRecord,
  type StoredTrade,
} from '../../../core/record';
import { answerHref } from './answer-queue';
import type { DayFields } from './date-only-view';
import { CHART_NO_SOURCE_TEXT } from './price-data';

/** 付けられなかった理由の文（API の bars_request.FAILURE_REASONS と同じ鍵。共有の fixture bars-request.json で突き合わせる） */
export const FAILURE_TEXT: Readonly<Record<BarsRequestFailureReason, string>> = {
  // 利用者の言葉（画面で呼ぶ「チャート」「イン・決済」「価格の通貨」「エントリー・決済の時刻」）で言う。#428 のデザインレビュー 5
  noSymbol: 'この銘柄のチャートが見つかりませんでした',
  noBars: '保有した期間の足が見つかりませんでした',
  priceMismatch: 'チャートの価格がイン・決済と合いませんでした',
  currencyMismatch: 'チャートの通貨が価格の通貨と合いませんでした',
  noBarAtTime: 'エントリー・決済の時刻の足が見つかりませんでした',
  writeRejected: 'チャートを保存できませんでした',
};
/** 知らない理由（画面より新しい道具が書いた理由など） */
export const FAILURE_UNKNOWN = 'チャートを作れませんでした';

/**
 * 付けられなかった理由の下の次にすること（#417 R5・設計書 C125）: 本人が記録・設定で直せる理由だけ。銘柄の対応表に無い・期間の
 * 足が無い・保存の失敗・知らない理由は本人が記録で直せないので出さない（誤った行動を促さない。もう一度依頼できることは「i」と
 * ボタンの文字）。文は ui-guidelines 8 章の言葉（「確認」・価格の欄の名前「イン」「決済」）
 */
export const FAILURE_NEXT: Readonly<Partial<Record<BarsRequestFailureReason, string>>> = {
  // 幅 360px の状態の行で 1 行（21 字まで。#417 のデザインレビュー 3）
  // 直す場所のボタンが無い画面だけに出す（ボタンがあれば同じことを言うので出さない。#428 のデザインレビュー 5）
  priceMismatch: 'イン・決済を確認してから、もう一度作れます',
  currencyMismatch: '価格の通貨を確認してから、もう一度作れます',
  noBarAtTime: '時刻を確認してから、もう一度作れます',
};

/** アプリで作れない理由（銘柄に対応する相場データが無い・時期のデータが無い・アプリに相場データの取得元が無い。#441） */
export type CannotReason = 'noSymbol' | 'noBars' | 'noSource';
/** 作れない取引の商品の形（理由の言い方だけに使う） */
export type CannotProduct = 'option' | 'future' | 'other';

/** 作れなかった理由のうち、アプリでは作れないと言い切るもの以外の文（#431・#441。鍵は API の bars_request.TRY_REASONS） */
export const TRY_TEXT: Readonly<Record<Exclude<BarsTryReason, 'noSymbol' | 'noBars'>, string>> = {
  priceMismatch: 'このデータの価格は、イン・決済と合いません',
  currencyMismatch: 'データの通貨が、価格の通貨と合いません',
  noBarAtTime: '取引の時刻のデータが見つかりません',
  forming: '決済の足が確定していないため、作れません',
  unavailable: 'データを取得できず、作れませんでした',
  busy: '続けて押されたため、作れませんでした',
  budget: '今日のデータの上限に達しました',
};

/** もう一度作れる理由（一時の失敗）と、次にすること */
export const TRY_PRESS: Readonly<Partial<Record<BarsTryReason, string>>> = {
  forming: '足が確定した後に押すと、その場で作ります',
  unavailable: '［もう一度作る］で、すぐに試せます',
  busy: '1 分ほど待って押すと、その場で作ります',
  budget: '次の朝 9 時（日本時間）から作れます',
};

/**
 * 取ったデータが取引と合わなかった理由（#431 の再レビュー A）: 記録・設定の間違いなら直すと作れる。主の操作は直す場所（FAILURE_FIX）。
 * 同じ値で押し直しても同じ結果なので ［もう一度作る］ は出さない（取引を直すと API が理由を外して作れるに戻る）。通貨だけは銘柄の
 * 設定で直り、取引に跡が残らないので ［もう一度作る］ も出す
 */
const TRY_FIX: ReadonlySet<BarsTryReason> = new Set([
  'priceMismatch',
  'currencyMismatch',
  'noBarAtTime',
]);

/** 次にすることの直す場所（#417 のデザインレビュー 2）: record = 取引の欄（イン・決済）/ instrument = 銘柄の設定 / time = 時刻 */
export type FailureFixTarget = 'record' | 'instrument' | 'time';

/** 理由ごとの直す場所と、状態の行の 2 番目の重さより軽い（tonal）ボタンの文字 */
export const FAILURE_FIX: Readonly<
  Partial<
    Record<BarsRequestFailureReason, { readonly target: FailureFixTarget; readonly label: string }>
  >
> = {
  priceMismatch: { target: 'record', label: 'イン・決済を直す' },
  currencyMismatch: { target: 'instrument', label: '銘柄の設定' },
  noBarAtTime: { target: 'time', label: '時刻を直す' },
};

/** 直す場所への道（href = 画面を移るリンク / press = 同じ画面の欄へ）。行き先の無い理由・画面は null（文だけ） */
export type FailureFix =
  | { readonly label: string; readonly href: string }
  | { readonly label: string; readonly press: () => void };

/**
 * 付けられなかったの直す場所への道。詳細は hrefs（取引の欄・時刻 = 編集の画面か答えの画面、銘柄 = 設定の銘柄）、答えの画面は
 * 時刻だけを同じ画面の時・分の欄へ（onTime。日付だけのエントリーがあるときだけ。ほかの理由は文だけ）
 */
export function failureFixOf(
  state: BarsRequestState,
  ways: {
    readonly hrefs?: Readonly<Partial<Record<FailureFixTarget, string | null>>>;
    readonly onTime?: () => void;
    /** 答えの画面の取引の欄のシート（データが合わないだけ。#431 の再レビュー A） */
    readonly onRecord?: () => void;
  },
): FailureFix | null {
  const waits = state.kind === 'mismatch';
  const reason = waits || state.kind === 'failed' ? state.reason : null;
  if (!reason) return null;
  const fix = FAILURE_FIX[reason as BarsRequestFailureReason];
  if (fix === undefined) return null;
  const href = ways.hrefs?.[fix.target];
  if (href) return { label: fix.label, href };
  if (fix.target === 'time' && ways.onTime) return { label: fix.label, press: ways.onTime };
  if (waits && fix.target !== 'instrument' && ways.onRecord) {
    return { label: fix.label, press: ways.onRecord };
  }
  return null;
}

/** 詳細の直す場所（答えのある直せる取引 = 編集の画面・振り返り待ち = 答えの画面・銘柄 = 設定の銘柄。直せなければ取引の欄と時刻は無し） */
export function failureFixHrefs(
  trade: StoredTrade,
  editable: boolean,
): Readonly<Record<FailureFixTarget, string | null>> {
  const rec = isPendingReview(trade.record)
    ? answerHref(trade.id)
    : editable
      ? `/trades/${encodeURIComponent(trade.id)}/edit`
      : null;
  return { record: rec, time: rec, instrument: '/settings/instruments' };
}

const REASONS = Object.keys(FAILURE_TEXT) as readonly BarsRequestFailureReason[];
/** 理由の一覧（API の bars_request.TRY_REASONS と fixture で突き合わせる） */
export const TRY_REASONS = [
  'noSymbol',
  'noBars',
  ...Object.keys(TRY_TEXT),
] as readonly BarsTryReason[];

export const BARS_REQUEST_TEXT = {
  title: '当時のチャート',
  request: 'チャートを作る',
  /** アプリでは作れない（結果として言い切る。待てばできるように読ませない。#441） */
  cannot: 'この取引のチャートは、アプリでは作れません',
  /** 代わりにできること（詳細 = 編集の画面のチャート・答えの画面 = 上のチャートの枠） */
  shot: 'スクショを入れる',
  /** データが合わないとき、直す場所の上に */
  fixHint: '入力違いなら、直すとすぐ試せます',
  /** 作っている間（押した瞬間から。#431） */
  making: 'チャートを作っています',
  /** 作り始めて BARS_REQUEST_SLOW_MS を過ぎた */
  makingSlow: '時間がかかっています。お待ちください',
  retry: 'もう一度作る',
  /** 幅 360 で「ます」だけが折れない短さ（見出しの行の ［時刻を入れる］ と言葉をそろえる。#428 のデザインレビュー 7） */
  noTime: '時刻を入れるとチャートを作れます',
  /** 答えの画面で日付だけのエントリーに時・分を入れて、まだ保存していない間（#417 のデザインレビュー 1） */
  unsavedTime: '時刻を保存するとチャートを作れます',
  /** 出せないの道（詳細 = 答えの画面の「時刻」の段・編集の画面へのリンク / 答えの画面 = 同じ画面の時・分の欄へ。#417 R3） */
  enterTime: '時刻を入れる',
} as const;

/** 作れない理由の 1 行（幅 360px の状態の行で 1〜2 行） */
export function cannotText(reason: CannotReason, product: CannotProduct): string {
  if (reason === 'noSource') return CHART_NO_SOURCE_TEXT.why;
  if (reason === 'noBars') return 'この時期の相場データが残っていません';
  if (product === 'option') return 'このオプションに対応する相場データがありません';
  if (product === 'future') return 'この先物に対応する相場データがありません';
  return 'この銘柄に対応する相場データがありません';
}

/** 状態が替わった直後に押しても無視する間（ミリ秒）。依頼の直後の 2 度押しで取り消さない（#404 のデザインレビュー 1） */
export const BARS_REQUEST_GUARD_MS = 700;

/** 作っている間の文を「時間がかかっています…」に替えるまで（ミリ秒。#431） */
export const BARS_REQUEST_SLOW_MS = 4_000;
/** ［チャートを作る］ の要求の時間の上限（ミリ秒）。API は足を取る時間を 12 秒までに収める（chart_make.py） */
export const BARS_REQUEST_LIMIT_MS = 25_000;
/** 作れなかった取引を開いている間に読み直す間隔（ミリ秒。画面が見えている間だけ。手元の道具が付けたら替わる） */
export const BARS_REQUEST_POLL_MS = 60_000;
/** その読み直しの回数の上限（取引を開いてから。戻ってきたときの分も数える） */
export const BARS_REQUEST_POLL_MAX = 60;
/** 画面に戻ったときの読み直しの、前の読み直しからの最短の間（ミリ秒） */
export const BARS_REQUEST_POLL_GAP_MS = 5_000;

/** 「i」（4 つの状態すべて。常に出すのは状態の 1 行だけ = ui-guidelines P1・C70） */
export const BARS_REQUEST_INFO = {
  label: '当時のチャート',
  body: '公開されている相場のデータから、この取引のチャートを作ります。約定の履歴から取り込んだ取引は自動で作り、ほかの取引は［チャートを作る］を押すと作ります。日経225 の先物・オプションは日経225 の値で、日経平均VI の先物は日経225 の IV か日経225 の値で作ります。ほかの先物・オプション、日本の株や、データの残っていない時期の取引は、アプリでは作れません。代わりにスクショを入れて振り返れます。通信の失敗などで作れなかったときは、もう一度作れます。',
} as const;

/** 送れなかったときの文（状態の文の下の赤の 1 行。ボタンは残す） */
export const BARS_REQUEST_FAILED = {
  network: '通信できませんでした。もう一度押してください。',
  notFound: 'この取引は見つかりませんでした。',
  hasBars: 'チャートはもうできています。開き直すと表示されます。',
  other: 'チャートの作成を送れませんでした。もう一度押してください。',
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
    shot: `${base}-shot`,
    error: `${base}-error`,
    fix: `${base}-fix`,
    info: `info-${base}`,
  } as const;
}

/** 応答の印の検査（崩れていれば null。知らない理由の文字は reason: null で残す = 汎用の文） */
export type ParsedBarsRequest = {
  readonly requestedAt: number;
  readonly failure?: { readonly reason: BarsRequestFailureReason | null; readonly at: number };
  /** その場で作れなかった理由（#431。知らない理由・崩れた形は捨てる = 理由なし） */
  readonly tried?: BarsTryReason;
};

export function parseBarsRequest(v: unknown): ParsedBarsRequest | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as { requestedAt?: unknown; failure?: unknown };
  if (typeof o.requestedAt !== 'number' || !Number.isFinite(o.requestedAt)) return null;
  if (o.failure === undefined) {
    const t = (v as { tried?: { reason?: unknown } | null }).tried?.reason;
    const tried = TRY_REASONS.find((r) => r === t);
    return { requestedAt: o.requestedAt, ...(tried ? { tried } : {}) };
  }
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
  /** 答えの画面だけ: 出せないの取引の日付だけのエントリーに時・分を入れて、保存する前（文だけ・操作なし） */
  | { readonly kind: 'unsavedTime' }
  | { readonly kind: 'ready' }
  /** アプリでは作れない（待っても替わらない。印は手元の道具の対象として残る = 画面では言わない） */
  | { readonly kind: 'cannot'; readonly reason: CannotReason; readonly product: CannotProduct }
  /** 一時の失敗。もう一度作れる */
  | { readonly kind: 'again'; readonly reason: BarsTryReason }
  /** 取ったデータが取引と合わない。入力違いなら直すと作れる */
  | { readonly kind: 'mismatch'; readonly reason: BarsTryReason }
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
  const now = trade.chartNow === true;
  const failed = req.failure?.reason;
  if (req.failure !== undefined && failed !== 'noSymbol' && failed !== 'noBars') {
    return { kind: 'failed', reason: req.failure.reason };
  }
  const tried: BarsTryReason | undefined =
    failed === 'noSymbol' || failed === 'noBars' ? failed : req.tried;
  if (tried === undefined || tried === 'noSymbol' || tried === 'noBars') {
    // まだその場で試していない・試した後に取得元が増えた（#432。API が chartNow を付ける）なら、作れるに戻す
    if (now) return { kind: 'ready' };
    // まだ試していないのに作れない: 取得元があれば（API の chartSources）この銘柄が対象外、無ければ機能ごと利用できない（#463）
    const untried = trade.chartSources === true ? 'noSymbol' : 'noSource';
    return { kind: 'cannot', reason: tried ?? untried, product: productOf(trade) };
  }
  return TRY_FIX.has(tried)
    ? { kind: 'mismatch', reason: tried }
    : { kind: 'again', reason: tried };
}

function productOf(t: StoredTrade): CannotProduct {
  const form = t.snapshot?.instrument?.productForm;
  if (form === 'option' || t.record.legs !== undefined) return 'option';
  return form === 'future' ? 'future' : 'other';
}

/**
 * 答えの画面の段の状態: 出せない（noTime）は、日付だけのエントリーがある取引（同じ画面の「時刻」の段で時・分を入れられる）だけに
 * 出す。時刻も日付も無いエントリーの取引は答えの画面で時刻を入れられないので段ごと出さない（1 画面の形を削らない。詳細では出す =
 * 編集の画面で時刻を入れられる）
 */
export function answerBarsRequestState(
  trade: StoredTrade | null,
  /** 日付だけのエントリーに保存済みと違う時・分を入れた間（date-only-view.ts の entryClockTyped） */
  entryTyped = false,
): BarsRequestState | null {
  const s = barsRequestState(trade);
  if (s?.kind !== 'noTime' || trade === null) return s;
  if (!(trade.record.entries ?? []).some((e) => typeof (e as { day?: unknown }).day === 'string')) {
    return null;
  }
  return entryTyped ? { kind: 'unsavedTime' } : s;
}

export type BarsRequestOp = 'request';

export interface BarsRequestAction {
  readonly label: string;
  readonly op: BarsRequestOp;
  /** 送っている間（押せない形） */
  readonly busy: boolean;
}

export interface BarsRequestView {
  /** 状態の文（出せるは null） */
  readonly line: string | null;
  /** 状態の文の見え方: hint = 注記 / failed = 付けられなかった（誤りの 1 行の形） */
  readonly tone: 'hint' | 'failed';
  /** 付けられなかった理由の下の次にすること（注記の形。無ければ null） */
  readonly next: string | null;
  /** ボタン（出せない・作っている間は null） */
  readonly action: BarsRequestAction | null;
  /** 代わりにスクショを入れる道を出すか（アプリでは作れない取引。#441） */
  readonly shot: boolean;
  /** 送れなかったときの文 */
  readonly error: string | null;
}

export function barsRequestView(
  state: BarsRequestState,
  ctl: {
    readonly busy: BarsRequestOp | null;
    readonly error: string | null;
    /** この取引のチャートを作っている（#431。別の取引を送っている間は false） */
    readonly making?: boolean;
    readonly slow?: boolean;
  },
): BarsRequestView {
  const busy = ctl.busy !== null;
  const T = BARS_REQUEST_TEXT;
  const none = { tone: 'hint', next: null, action: null, shot: false, error: null } as const;
  const press = (label: string): BarsRequestAction => ({ label, op: 'request', busy });
  if (ctl.making) return { ...none, line: ctl.slow ? T.makingSlow : T.making };
  switch (state.kind) {
    case 'noTime':
      return { ...none, line: T.noTime };
    case 'unsavedTime':
      return { ...none, line: T.unsavedTime };
    case 'ready':
      return { ...none, line: null, action: press(T.request), error: ctl.error };
    case 'cannot':
      return {
        ...none,
        line: state.reason === 'noSource' ? CHART_NO_SOURCE_TEXT.line : T.cannot,
        next: cannotText(state.reason, state.product),
        shot: true,
        error: ctl.error,
      };
    case 'again':
      return {
        ...none,
        line: TRY_TEXT[state.reason as keyof typeof TRY_TEXT],
        tone: 'failed',
        next: TRY_PRESS[state.reason] ?? null,
        action: press(T.retry),
        error: ctl.error,
      };
    case 'mismatch':
      return {
        ...none,
        line: TRY_TEXT[state.reason as keyof typeof TRY_TEXT],
        tone: 'failed',
        next: T.fixHint,
        action: state.reason === 'currencyMismatch' ? press(T.retry) : null,
        error: ctl.error,
      };
    case 'failed':
      return {
        ...none,
        line: state.reason === null ? FAILURE_UNKNOWN : FAILURE_TEXT[state.reason],
        tone: 'failed',
        next: state.reason === null ? null : (FAILURE_NEXT[state.reason] ?? null),
        action: press(T.retry),
        error: ctl.error,
      };
  }
}

/** 答えの画面の「時刻」の段の結果の 1 行（#417 R4・設計書 C116 の追記） */
export const TIMES_SAVED_TEXT = {
  plain: '時刻を保存しました',
  toRequest: '時刻を保存しました。上の「当時のチャート」からチャートを作れます',
} as const;

/**
 * ［時刻だけ先に保存］ の後の結果の 1 行: 開いたときにすべてのエントリーが日付だけ（= 開いたときの依頼の段が「出せない」）で、
 * 今の依頼の段が「出せる」に替わったときだけ、上の依頼の段を指す文。R4 が決めるのは依頼する前の時点だけ（［チャートを作る］ を押して
 * 依頼中になった後は、上の段がもう替わったので今の文に戻る = 押せないものを指し続けない）。ほか（決済の時刻だけを入れた・開いたときから出せた・段が無い）は
 * 今の文。days は開いたときの日付だけの欄（edit-controller の dayFields）、kind は保存した取引で決めた今の段の状態
 */
export function answerTimesSavedText(
  days: DayFields | undefined,
  kind: BarsRequestState['kind'] | null,
): string {
  const allDay =
    days !== undefined && days.entries.length > 0 && days.entries.every((d) => d !== undefined);
  return allDay && kind === 'ready' ? TIMES_SAVED_TEXT.toRequest : TIMES_SAVED_TEXT.plain;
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

/** 取引にスクショが 1 枚も無いか */
export const hasNoShots = (trade: StoredTrade): boolean =>
  Object.keys(trade.charts ?? {}).length === 0;

/** 詳細の ［スクショを入れる］ の行き先（振り返り待ち = 答えの画面・答えのある取引 = 編集の画面のチャート。入れてあれば無し） */
export function shotHref(trade: StoredTrade, editable: boolean): { readonly href: string } | null {
  if (!hasNoShots(trade)) return null;
  if (isPendingReview(trade.record)) return { href: answerHref(trade.id) };
  return editable ? { href: `/trades/${encodeURIComponent(trade.id)}/edit?part=charts` } : null;
}

/** 当時のチャートの状態を言葉にしたもの（AI に聞くの道具 trade_detail。#504・設計書 C160。文は画面の段と同じ） */
export const CHART_STATES = [
  'made',
  'ready',
  'noTime',
  'cannot',
  'again',
  'mismatch',
  'failed',
] as const;
export interface ChartStatusText {
  readonly state: (typeof CHART_STATES)[number];
  readonly text: string;
  readonly next: string | null;
}
export function chartStatusText(trade: StoredTrade): ChartStatusText {
  const s = barsRequestState(trade);
  const T = BARS_REQUEST_TEXT;
  if (s === null) return { state: 'made', text: 'チャートはできています', next: null };
  switch (s.kind) {
    case 'noTime':
    case 'unsavedTime':
      return {
        state: 'noTime',
        text: 'エントリーの時刻が無いので、チャートを作れません',
        next: '編集の画面でエントリーの時刻を入れると作れます',
      };
    case 'ready':
      return {
        state: 'ready',
        text: 'まだ作っていません',
        next: `取引の詳細の［${T.request}］で作れます`,
      };
    case 'cannot':
      return {
        state: 'cannot',
        text: `${T.cannot}。${cannotText(s.reason, s.product)}`,
        next: 'スクショを入れて振り返れます',
      };
    case 'again':
      return {
        state: 'again',
        text: TRY_TEXT[s.reason as keyof typeof TRY_TEXT],
        next: TRY_PRESS[s.reason] ?? null,
      };
    case 'mismatch':
      return {
        state: 'mismatch',
        text: TRY_TEXT[s.reason as keyof typeof TRY_TEXT],
        next: T.fixHint,
      };
    case 'failed':
      return {
        state: 'failed',
        text: s.reason === null ? FAILURE_UNKNOWN : FAILURE_TEXT[s.reason],
        next: s.reason === null ? null : (FAILURE_NEXT[s.reason] ?? null),
      };
  }
}
