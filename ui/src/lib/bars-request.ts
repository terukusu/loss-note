// 足の依頼（#404・設計書 C121・C120）の純関数。DOM・通信なし。
// - 依頼の段の状態は保存した取引だけで決める（下書きのエントリーの時刻は見ない = API の bars_request.issue_of と同じ見方:
//   要約 bars の鍵があれば段ごと出さない・時刻のあるエントリーが無ければ「出せない」・印の有無と理由で 出せる / 依頼中 / 付けられなかった）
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

/**
 * その場で作れなかった理由の文（#431・C128。API の bars_request.TRY_REASONS と同じ鍵。共有の fixture で突き合わせる）。理由 → この後
 * どうなるか（待てばよい = BARS_REQUEST_TEXT.requested / 押す = TRY_PRESS）の順に 2 行で言う。1 行は幅 360px に収まる長さ
 */
export const TRY_TEXT: Readonly<Record<BarsTryReason, string>> = {
  noSymbol: 'この銘柄のチャートは、すぐには作れません',
  noBars: 'この時期のチャートは、すぐには作れません',
  priceMismatch: 'このデータの価格は、イン・決済と合いません',
  currencyMismatch: 'データの通貨が、価格の通貨と合いません',
  noBarAtTime: '取引の時刻のデータが見つかりません',
  forming: '決済の足が確定していないため、作れません',
  unavailable: 'データを取得できず、作れませんでした',
  busy: '続けて押されたため、作れませんでした',
};

/**
 * 待たずに本人が押せばよい理由と、次にすること（#431 のデザインレビュー 2）: 待つのか押すのかを 1 つに決める。作成待ちの札と
 * ［取り消す］ は出さない（印は残るので、手元の道具が先に作ればチャートに替わる）
 */
export const TRY_PRESS: Readonly<Partial<Record<BarsTryReason, string>>> = {
  forming: '足が確定した後に押すと、その場で作ります',
  unavailable: '［もう一度作る］で、すぐに試せます',
  busy: '1 分ほど待って押すと、その場で作ります',
};

/**
 * 待つ理由のうち、取ったデータが取引と合わなかったもの（#431 の再レビュー A）: 手元の道具が別の取得元で作るので待てばよく、記録・設定の
 * 間違いなら直す。主の操作は直す場所（FAILURE_FIX）。同じ値で押し直しても同じ結果なので ［もう一度作る］ は出さない（取引を直すと
 * API が理由を外し、chartNow で ［今すぐ作る］ になる）。通貨だけは銘柄の設定で直り、取引に跡が残らないので ［もう一度作る］ も出す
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
    /** 答えの画面の取引の欄のシート（作成待ちだけ。#431 の再レビュー A） */
    readonly onRecord?: () => void;
  },
): FailureFix | null {
  const waits = state.kind === 'requested';
  const reason = waits ? state.tried : state.kind === 'failed' ? state.reason : null;
  if (!reason || (waits && !TRY_FIX.has(reason as BarsTryReason))) return null;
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
const TRIES = Object.keys(TRY_TEXT) as readonly BarsTryReason[];

export const BARS_REQUEST_TEXT = {
  title: '当時のチャート',
  request: 'チャートを作る',
  /** 依頼中の状態の行の文（頭に札「依頼中」が付くので「依頼中」を重ねない。#417 R2。当時の足のチャートは「作る」と言う。#428） */
  requested: 'チャートができたら、ここに表示します',
  /** 取ったデータが取引と合わなかったとき（TRY_FIX）のこの後 */
  requestedOther: '別のデータで作り、できたらここに表示します',
  /** 同じく、直す場所があるとき */
  fixHint: '入力違いなら、直すとすぐ試せます',
  /** 依頼中の札（振り返り待ちと同じ破線の中立の札。押した ［チャートを作る］ と言葉をそろえる。#428） */
  requestedBadge: '作成待ち',
  /** 作っている間（押した瞬間から。#431） */
  making: 'チャートを作っています',
  /** 作り始めて BARS_REQUEST_SLOW_MS を過ぎた */
  makingSlow: '時間がかかっています。お待ちください',
  cancel: '取り消す',
  cancelName: 'チャートの作成を取り消す',
  retry: 'もう一度作る',
  /** その場で試していない（か、試した後に取得元が増えた）作成待ちで、今その場で作れる銘柄（取引の chartNow） */
  now: '今すぐ作る',
  /** 幅 360 で「ます」だけが折れない短さ（見出しの行の ［時刻を入れる］ と言葉をそろえる。#428 のデザインレビュー 7） */
  noTime: '時刻を入れるとチャートを作れます',
  /** 答えの画面で日付だけのエントリーに時・分を入れて、まだ保存していない間（#417 のデザインレビュー 1） */
  unsavedTime: '時刻を保存するとチャートを作れます',
  /** 出せないの道（詳細 = 答えの画面の「時刻」の段・編集の画面へのリンク / 答えの画面 = 同じ画面の時・分の欄へ。#417 R3） */
  enterTime: '時刻を入れる',
} as const;

/** 依頼中の札と文の間の見えない区切り（読み上げだけ。#417 のコードレビュー 1） */
export const BARS_REQUEST_SEP = '、';

/** 状態が替わった直後に押しても無視する間（ミリ秒）。依頼の直後の 2 度押しで取り消さない（#404 のデザインレビュー 1） */
export const BARS_REQUEST_GUARD_MS = 700;

/** 作っている間の文を「時間がかかっています…」に替えるまで（ミリ秒。#431） */
export const BARS_REQUEST_SLOW_MS = 4_000;
/** ［チャートを作る］ の要求の時間の上限（ミリ秒）。API は足を取る時間を 12 秒までに収める（chart_make.py） */
export const BARS_REQUEST_LIMIT_MS = 25_000;
/** 作成待ちの間に取引を読み直す間隔（ミリ秒。画面が見えている間だけ） */
export const BARS_REQUEST_POLL_MS = 60_000;
/** 作成待ちの間の読み直しの回数の上限（取引を開いてから。戻ってきたときの分も数える） */
export const BARS_REQUEST_POLL_MAX = 60;
/** 画面に戻ったときの読み直しの、前の読み直しからの最短の間（ミリ秒） */
export const BARS_REQUEST_POLL_GAP_MS = 5_000;

/** 「i」（4 つの状態すべて。常に出すのは状態の 1 行だけ = ui-guidelines P1・C70） */
export const BARS_REQUEST_INFO = {
  label: '当時のチャート',
  body: '公開されている相場のデータから、この取引のチャートを作ります。約定の履歴から取り込んだ取引は自動で作り、ほかの取引は［チャートを作る］を押すと作ります。すぐに作れない銘柄や時期のときは「作成待ち」になり、あとで作って、ここに表示します。作れなかったときは理由と、次にすることを表示します。',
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
    second: `${base}-second`,
    error: `${base}-error`,
    fix: `${base}-fix`,
    info: `info-${base}`,
  } as const;
}

/** 応答の印の検査（崩れていれば null。知らない理由の文字は reason: null で残す = 汎用の文） */
export type ParsedBarsRequest = {
  readonly requestedAt: number;
  readonly failure?: { readonly reason: BarsRequestFailureReason | null; readonly at: number };
  /** その場で作れなかった理由（#431。知らない理由・崩れた形は捨てる = 理由なしの作成待ち） */
  readonly tried?: BarsTryReason;
};

export function parseBarsRequest(v: unknown): ParsedBarsRequest | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as { requestedAt?: unknown; failure?: unknown };
  if (typeof o.requestedAt !== 'number' || !Number.isFinite(o.requestedAt)) return null;
  if (o.failure === undefined) {
    const t = (v as { tried?: { reason?: unknown } | null }).tried?.reason;
    const tried = TRIES.find((r) => r === t);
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
  /** 作成待ち（手元の道具の番）。tried = その場で作れなかった理由・now = 今の取得元でまだ試していず、今その場で作れる（#431・#432） */
  | { readonly kind: 'requested'; readonly tried?: BarsTryReason; readonly now?: true }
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
  if (req.failure === undefined) {
    // 試した後に取得元が増えて作れるようになった（#432。API が noSymbol・noBars だけに chartNow を付ける）: 前の理由は古い
    const stale = trade.chartNow === true && (req.tried === 'noSymbol' || req.tried === 'noBars');
    if (req.tried && !stale) return { kind: 'requested', tried: req.tried };
    return { kind: 'requested', ...(trade.chartNow === true ? { now: true as const } : {}) };
  }
  return { kind: 'failed', reason: req.failure.reason };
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

export type BarsRequestOp = 'request' | 'cancel';

export interface BarsRequestAction {
  readonly label: string;
  /** 読み上げの名前（文字と違うときだけ） */
  readonly name?: string;
  readonly op: BarsRequestOp;
  /** 送っている間（押せない形） */
  readonly busy: boolean;
  /** 1 段軽い重さ（取り消し） */
  readonly quiet?: true;
}

export interface BarsRequestView {
  /** 状態の文（出せるは null） */
  readonly line: string | null;
  /** 状態の文の見え方: hint = 注記 / failed = 付けられなかった（誤りの 1 行の形） */
  readonly tone: 'hint' | 'failed';
  /** 状態の行の頭の札（依頼中だけ。#417 R2 で見出しの行から状態の行へ移した） */
  readonly badge: string | null;
  /** 付けられなかった理由の下の次にすること（注記の形。FAILURE_NEXT の 3 つの理由だけ。ほかは null） */
  readonly next: string | null;
  /** ボタン（出せない・作っている間は null） */
  readonly action: BarsRequestAction | null;
  /** 状態の文の下のボタン（作成待ちで、今その場で作れる・作り直せるとき。#431）。［取り消す］ は見出しの行の右端のまま */
  readonly second?: BarsRequestAction;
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
  if (ctl.making) {
    return {
      line: ctl.slow ? T.makingSlow : T.making,
      tone: 'hint',
      badge: null,
      next: null,
      action: null,
      error: null,
    };
  }
  switch (state.kind) {
    case 'noTime':
      return { line: T.noTime, tone: 'hint', badge: null, next: null, action: null, error: null };
    case 'unsavedTime':
      return {
        line: T.unsavedTime,
        tone: 'hint',
        badge: null,
        next: null,
        action: null,
        error: null,
      };
    case 'ready':
      return {
        line: null,
        tone: 'hint',
        badge: null,
        next: null,
        action: { label: T.request, op: 'request', busy },
        error: ctl.error,
      };
    case 'requested': {
      const cancel = {
        label: T.cancel,
        name: T.cancelName,
        op: 'cancel',
        busy,
        quiet: true,
      } as const;
      const press = state.tried === undefined ? undefined : TRY_PRESS[state.tried];
      if (state.tried !== undefined && press !== undefined) {
        return {
          line: TRY_TEXT[state.tried],
          tone: 'failed',
          badge: null,
          next: press,
          action: { label: T.retry, op: 'request', busy },
          error: ctl.error,
        };
      }
      const again =
        state.now === true ? T.now : state.tried === 'currencyMismatch' ? T.retry : null;
      return {
        line: state.tried === undefined ? T.requested : TRY_TEXT[state.tried],
        tone: 'hint',
        badge: T.requestedBadge,
        next:
          state.tried === undefined
            ? null
            : TRY_FIX.has(state.tried)
              ? T.requestedOther
              : T.requested,
        action: cancel,
        ...(again === null ? {} : { second: { label: again, op: 'request', busy } as const }),
        error: ctl.error,
      };
    }
    case 'failed':
      return {
        line: state.reason === null ? FAILURE_UNKNOWN : FAILURE_TEXT[state.reason],
        tone: 'failed',
        badge: null,
        next: state.reason === null ? null : (FAILURE_NEXT[state.reason] ?? null),
        action: { label: T.retry, op: 'request', busy },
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
