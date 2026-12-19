// 振り返り待ちの列の通信と状態（#370・設計書 C106）。DOM を持たない。
// - `GET /api/trades?pending=true` を 1 回読む（ホームを開いたとき・タブの押し直し・1 件の画面の保存の後）。開くたびの要求は 1 本
// - 失敗は行を出さない状態（failed）にするだけ（ホームの他の部分・1 件の画面の保存を巻き込まない）。応答の本文・例外の文字を持たない
// - 読み直しは前の列を残したまま（読み終わるまで前の数を出す）。その間は印 refreshing を立て、1 件の画面の ［次へ］ は
//   settled() で読み終わりを待ってから進む（前の列の先頭へ進まない。#370 のコードレビュー 2）。古い応答は捨てる
import { parseQueue, QUEUE_PATH, type QueueItem } from './answer-queue';
import { type ApiFn, createRequest, Failed, getJson, REQUEST_TIMEOUT_MS } from './request';

export interface QueueState {
  readonly phase: 'idle' | 'loading' | 'ready' | 'failed';
  readonly items: readonly QueueItem[];
  readonly truncated: boolean;
  /** 読めた列を残したまま読み直している間だけ true（読み終わったら鍵ごと無い） */
  readonly refreshing?: true;
}

export interface QueueController {
  getState(): QueueState;
  subscribe(fn: (s: QueueState) => void): () => void;
  /** 読む（読み直す）。終わったら（失敗でも）解決する */
  load(): Promise<void>;
  /** いちばん新しい読み（読み直し）が終わるまで待つ。読んでいなければすぐ解決する */
  settled(): Promise<void>;
  dispose(): void;
}

export const EMPTY_QUEUE: QueueState = { phase: 'idle', items: [], truncated: false };

export function createQueueController(deps: {
  readonly api: ApiFn;
  readonly timeoutMs?: number;
}): QueueController {
  const request = createRequest(deps.api, deps.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const listeners = new Set<(s: QueueState) => void>();
  let state: QueueState = EMPTY_QUEUE;
  let gen = 0;
  let disposed = false;
  let inflight: Promise<void> = Promise.resolve();
  const set = (next: QueueState) => {
    state = next;
    if (disposed) return;
    for (const fn of listeners) fn(state);
  };
  return {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      fn(state);
      return () => {
        listeners.delete(fn);
      };
    },
    load() {
      const my = ++gen;
      set(
        state.phase === 'ready'
          ? { ...state, refreshing: true }
          : { phase: 'loading', items: state.items, truncated: state.truncated },
      );
      const run = (async () => {
        try {
          const body = await getJson<unknown>(await request(QUEUE_PATH), 200);
          const q = parseQueue(body);
          if (q === null) throw new Failed('other');
          if (my !== gen || disposed) return;
          set({ phase: 'ready', items: q.items, truncated: q.truncated });
        } catch {
          if (my !== gen || disposed) return;
          set({ phase: 'failed', items: [], truncated: false });
        }
      })();
      inflight = run;
      return run;
    },
    settled() {
      // 待つ間に次の読みが始まったら、それも待つ
      const wait = (): Promise<void> => {
        const cur = inflight;
        return cur.then(() => (cur === inflight ? undefined : wait()));
      };
      return wait();
    },
    dispose() {
      disposed = true;
      listeners.clear();
    },
  };
}
