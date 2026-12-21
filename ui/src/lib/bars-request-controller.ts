// 足の依頼（#404・設計書 C121）の通信と状態。DOM を持たない・端末の保存先に触れない。
// - send(tradeId, 'request') = PUT /api/trades/{id}/bars-request（出す・出し直す）、'cancel' = DELETE（取り消す）。1 本ずつ
//   （送っている間の send は何もしない = 二度押しで 1 本）。開くだけでは要求しない
// - 印の値は持たない（持ち主は画面の controller 1 つ）: 200 の応答の barsRequest と updatedAt を onSaved で画面の controller に写す
// - 送れなかったときは決まった文だけ（404・409 hasBars・通信の失敗・ログイン切れ・ほか）。409 hasBars でも読み直さない
//   （答えの画面は読み直すと下書きを失う。詳細と同じ規則）
// - 送れた直後（BARS_REQUEST_GUARD_MS の間）の押下は無視する（依頼の直後の 2 度押しで取り消さない。#404 のデザインレビュー 1）
// - dispose の後・別の取引を送り始めた後に届いた応答は捨てる
import type { BarsRequest } from '../../../core/record';
import {
  BARS_REQUEST_FAILED,
  BARS_REQUEST_GUARD_MS,
  type BarsRequestOp,
  barsRequestPath,
  parseBarsRequest,
} from './bars-request';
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
  /** 誤りの文を消す（別の取引を開いた） */
  clearError(): void;
  dispose(): void;
}

const IDLE: BarsRequestCtlState = { busy: null, error: null, tradeId: null };

export function createBarsRequestController(deps: {
  readonly request: RequestFn;
  /** 送れた: 応答の印（null = 外れた）と updatedAt */
  readonly onSaved: (tradeId: string, req: BarsRequest | null, updatedAt?: number) => void;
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

  return {
    getState: () => state,
    subscribe(fn) {
      subs.add(fn);
      fn(state);
      return () => {
        subs.delete(fn);
      };
    },
    async send(tradeId, op) {
      if (disposed || state.busy !== null) return;
      if (now() - settledAt < BARS_REQUEST_GUARD_MS) return;
      const my = ++gen;
      set({ busy: op, error: null, tradeId });
      try {
        const res = await deps.request(barsRequestPath(tradeId), {
          method: op === 'request' ? 'PUT' : 'DELETE',
        });
        if (res.status === 200) {
          const json = await getJson<{ barsRequest?: unknown; updatedAt?: unknown }>(res, 200);
          if (disposed || my !== gen) return;
          const parsed = parseBarsRequest(json.barsRequest);
          const req = parsed === null ? null : (json.barsRequest as BarsRequest);
          const updatedAt =
            typeof json.updatedAt === 'number' && Number.isFinite(json.updatedAt)
              ? json.updatedAt
              : undefined;
          settledAt = now();
          set(IDLE);
          deps.onSaved(tradeId, req, updatedAt);
          return;
        }
        let error: string = BARS_REQUEST_FAILED.other;
        if (res.status === 404) error = BARS_REQUEST_FAILED.notFound;
        else if (res.status === 409 && (await conflictReason(res)) === 'hasBars') {
          error = BARS_REQUEST_FAILED.hasBars;
        }
        if (disposed || my !== gen) return;
        set({ busy: null, error, tradeId, errorKind: 'other' });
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
