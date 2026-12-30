// 足の依頼（#404・設計書 C121）の通信と状態。DOM を持たない・端末の保存先に触れない。
// - send(tradeId, 'request') = PUT /api/trades/{id}/bars-request（作る・作り直す）。1 本ずつ
//   （送っている間の send は何もしない = 二度押しで 1 本）。開くだけでは要求しない
// - 印の値は持たない（持ち主は画面の controller 1 つ）: 200 の応答の barsRequest と updatedAt を onSaved で画面の controller に写す
//   その場でチャートができたとき（#431）は応答の足の要約 bars も写す
// - 送れなかったときは決まった文だけ（404・409 hasBars・通信の失敗・ログイン切れ・ほか）。409 hasBars と通信の失敗（時間切れを含む。
//   API の側でできていることがある）と 5xx（印を書いた後に落ちたことがある）の後は、取引を 1 回だけ読み直して印と要約だけを写す（下書きは変えない）
// - refresh(tradeId) = 作れなかった取引を開いている間の読み直し（GET /api/trades/{id}）。失敗は知らせない・送っている間は何もしない。
//   印・要約・chartNow が今の画面（deps.current）と同じなら onSaved を呼ばない。404・401・403 は 'stop'（続けて読んでも変わらない）
// - 送れた直後（BARS_REQUEST_GUARD_MS の間）の押下は無視する（2 度押しで 2 本送らない。#404 のデザインレビュー 1）
// - dispose の後・別の取引を送り始めた後に届いた応答は捨てる
import type { BarsRequest, BarsSummary, ChartPrices, StoredTrade } from '../../../core/record';
import { chartProxyOf, parseBarsSummary } from './bars-chart';
import {
  BARS_REQUEST_FAILED,
  BARS_REQUEST_GUARD_MS,
  BARS_REQUEST_LIMIT_MS,
  BARS_REQUEST_POLL_GAP_MS,
  BARS_REQUEST_POLL_MAX,
  BARS_REQUEST_POLL_MS,
  type BarsRequestOp,
  barsRequestPath,
  parseBarsRequest,
} from './bars-request';
import { parseChartPrices } from './chart-price';
import { conflictReason } from './position-group';
import { AUTH_EXPIRED, type FailureKind, getJson, kindOf, type RequestFn } from './request';

export interface BarsRequestCtlState {
  /** 送っている操作（送っていなければ null） */
  readonly busy: BarsRequestOp | null;
  /** 送れなかったときの文（無ければ null） */
  readonly error: string | null;
  /** 送っている・送れなかった取引（別の取引の段に誤りを出さない） */
  readonly tradeId: string | null;
  readonly errorKind?: FailureKind;
}

export interface BarsRequestController {
  getState(): BarsRequestCtlState;
  /** 購読（すぐに今の状態を 1 回知らせる）。やめる関数を返す */
  subscribe(fn: (s: BarsRequestCtlState) => void): () => void;
  send(tradeId: string, op: BarsRequestOp): Promise<void>;
  /** 今 send を呼んだら送るか（送っている間・送れた直後の BARS_REQUEST_GUARD_MS の間は送らない） */
  canSend(): boolean;
  /** 読み直し（印か要約が替わっていれば onSaved。失敗は黙って次の回へ）。'stop' = もう読まない */
  refresh(tradeId: string): Promise<'ok' | 'stop'>;
  /** 誤りの文を消す（別の取引を開いた） */
  clearError(): void;
  dispose(): void;
}

const IDLE: BarsRequestCtlState = { busy: null, error: null, tradeId: null };

export function createBarsRequestController(deps: {
  readonly request: RequestFn;
  /** 送れた・読み直した: 応答の印（null = 外れた）と updatedAt と足の要約（null = 無い） */
  readonly onSaved: (
    tradeId: string,
    req: BarsRequest | null,
    updatedAt?: number,
    bars?: BarsSummary | null,
    chartNow?: boolean,
    /** チャートの値で入れた原資産の価格（#459） */
    prices?: ChartPrices | null,
    /** 付いた足が何の値か（日経平均VI の先物。#484） */
    proxy?: StoredTrade['chartProxy'],
  ) => void;
  /** 今の画面が持つ取引（読み直しが同じなら写さない。無ければいつも写す） */
  readonly current?: (
    tradeId: string,
  ) => Pick<StoredTrade, 'barsRequest' | 'bars' | 'chartNow'> | null;
  /** 時計（テストが差し込む） */
  readonly now?: () => number;
}): BarsRequestController {
  const now = deps.now ?? (() => Date.now());
  let state: BarsRequestCtlState = IDLE;
  /** 最後に送れた時刻（状態が替わった時刻） */
  let settledAt = Number.NEGATIVE_INFINITY;
  const subs = new Set<(s: BarsRequestCtlState) => void>();
  let gen = 0;
  let disposed = false;

  const set = (next: BarsRequestCtlState) => {
    state = next;
    for (const fn of subs) fn(state);
  };

  /** 応答の取引 → 画面の controller へ写す（印・updatedAt・足の要約） */
  const save = (tradeId: string, json: Record<string, unknown>) => {
    const req =
      parseBarsRequest(json.barsRequest) === null ? null : (json.barsRequest as BarsRequest);
    const updatedAt =
      typeof json.updatedAt === 'number' && Number.isFinite(json.updatedAt)
        ? json.updatedAt
        : undefined;
    const bars = parseBarsSummary(json as { bars?: BarsSummary });
    deps.onSaved(
      tradeId,
      req,
      updatedAt,
      bars,
      json.chartNow === true,
      parseChartPrices(json.chartPrices),
      chartProxyOf(json.chartProxy),
    );
  };

  const same = (tradeId: string, json: Record<string, unknown>) => {
    const cur = deps.current?.(tradeId);
    if (!cur) return false;
    const key = (t: { barsRequest?: unknown; bars?: unknown; chartNow?: unknown }) =>
      JSON.stringify([t.barsRequest ?? null, t.bars ?? null, t.chartNow === true]);
    return key(cur) === key(json);
  };

  const canSend = () =>
    !disposed && state.busy === null && now() - settledAt >= BARS_REQUEST_GUARD_MS;

  const refresh = async (tradeId: string): Promise<'ok' | 'stop'> => {
    if (disposed || state.busy !== null) return 'ok';
    const my = gen;
    try {
      const res = await deps.request(`/api/trades/${encodeURIComponent(tradeId)}`);
      if (res.status === 404 || res.status === 403) return 'stop';
      const json = await getJson<Record<string, unknown>>(res, 200);
      if (disposed || my !== gen) return 'ok';
      const unchanged = same(tradeId, json);
      // 送れなかったあとに読み直して、要約か新しい印が付いていた = 送れていた: 誤りの文を消す
      const done = json.bars !== undefined || (json.barsRequest !== undefined && !unchanged);
      if (state.error !== null && done) set(IDLE);
      if (!unchanged) save(tradeId, json);
      return 'ok';
    } catch (e) {
      // 読めなければ次の回。ログイン切れは続けて読まない（ほかの操作で分かる）
      return kindOf(e) === 'auth' ? 'stop' : 'ok';
    }
  };

  return {
    getState: () => state,
    refresh,
    canSend,
    subscribe(fn) {
      subs.add(fn);
      fn(state);
      return () => {
        subs.delete(fn);
      };
    },
    async send(tradeId, op) {
      if (!canSend()) return;
      const my = ++gen;
      set({ busy: op, error: null, tradeId });
      try {
        const res = await deps.request(
          barsRequestPath(tradeId),
          { method: 'PUT' },
          { ms: BARS_REQUEST_LIMIT_MS },
        );
        if (res.status === 200) {
          const json = await getJson<Record<string, unknown>>(res, 200);
          if (disposed || my !== gen) return;
          settledAt = now();
          // 先に画面へ写す（作っている間 → 結果の間に、押す前の形を 1 回描かない）
          save(tradeId, json);
          set(IDLE);
          return;
        }
        let error: string = BARS_REQUEST_FAILED.other;
        if (res.status === 404) error = BARS_REQUEST_FAILED.notFound;
        else if (res.status === 409 && (await conflictReason(res)) === 'hasBars') {
          error = BARS_REQUEST_FAILED.hasBars;
        }
        if (disposed || my !== gen) return;
        set({ busy: null, error, tradeId, errorKind: 'other' });
        if (error === BARS_REQUEST_FAILED.hasBars || res.status >= 500) {
          await refresh(tradeId);
        }
      } catch (e) {
        if (disposed || my !== gen) return;
        const kind = kindOf(e);
        set({
          busy: null,
          error:
            kind === 'auth'
              ? AUTH_EXPIRED
              : kind === 'network'
                ? BARS_REQUEST_FAILED.network
                : BARS_REQUEST_FAILED.other,
          tradeId,
          errorKind: kind,
        });
        if (kind === 'network') await refresh(tradeId);
      }
    },
    clearError() {
      if (state.error === null || state.busy !== null) return;
      set(IDLE);
    },
    dispose() {
      disposed = true;
      gen++;
      subs.clear();
    },
  };
}

/** 読み直しに要る画面の口（document。テストは偽物を渡す） */
interface PollPage {
  readonly visibilityState: string;
  addEventListener(type: 'visibilitychange', fn: () => void): void;
  removeEventListener(type: 'visibilitychange', fn: () => void): void;
}

/**
 * 作れなかった取引を開いている間の読み直し: 画面に戻ったときと BARS_REQUEST_POLL_MS ごと。見えている間だけ・文字を入れている間は枠を割り込ませない・
 * 前の回から BARS_REQUEST_POLL_GAP_MS は空ける。count は取引ごとに画面が持ち、BARS_REQUEST_POLL_MAX 回か 'stop' で終わる。
 * 戻り値で止める（画面を離れた・状態が替わった）
 */
export function pollWaiting(deps: {
  readonly count: { n: number };
  readonly refresh: () => Promise<'ok' | 'stop'>;
  readonly typing: () => boolean;
  readonly page: PollPage;
  readonly now: () => number;
}): () => void {
  const { count, page } = deps;
  if (count.n >= BARS_REQUEST_POLL_MAX) return () => {};
  let last = deps.now();
  const stop = () => {
    clearInterval(timer);
    page.removeEventListener('visibilitychange', read);
  };
  const read = () => {
    if (page.visibilityState !== 'visible' || deps.typing()) return;
    if (deps.now() - last < BARS_REQUEST_POLL_GAP_MS) return;
    last = deps.now();
    count.n += 1;
    if (count.n >= BARS_REQUEST_POLL_MAX) stop();
    void deps.refresh().then((r) => {
      if (r !== 'stop') return;
      count.n = BARS_REQUEST_POLL_MAX;
      stop();
    });
  };
  const timer = setInterval(read, BARS_REQUEST_POLL_MS);
  page.addEventListener('visibilitychange', read);
  return stop;
}
