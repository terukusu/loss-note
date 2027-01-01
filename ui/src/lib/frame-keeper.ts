// 日がたつと取れなくなる短い時間足（5分・15分・1時間など）を、チャートができた後に裏で先に保存する列（#507・設計書 C161）。
// アプリの殻に 1 つ（chart-queue.ts が持つ）・記憶の中だけ・DOM を持たない。画面には何も出さない（失敗しても、開き直したときに
// また頼む）。どの時間足を保存するかは API が決める（PUT /api/trades/{id}/bars-keep → { more }）
// - 1 本ずつ・始まりから KEEP_GAP_MS 空ける。チャートを作る列が動いている間は待つ（作るほうが先）
// - more（混んでいた・時間切れ）は同じ取引を KEEP_TRIES 回まで。通信の失敗・想定外の応答はその取引をあきらめる
// - 同じ取引は 1 回の起動で 1 回だけ。401・403 とログアウト（reset）で空にする
import { type ApiFn, createRequest, getJson, kindOf } from './request';

export const KEEP_GAP_MS = 10_000;
export const KEEP_TRIES = 6;
const KEEP_LIMIT_MS = 25_000;

export const barsKeepPath = (id: string) => `/api/trades/${encodeURIComponent(id)}/bars-keep`;

export interface FrameKeeper {
  add(id: string): void;
  reset(): void;
}

export function createFrameKeeper(deps: {
  readonly api: ApiFn;
  /** チャートを作る列が動いているか */
  readonly busy: () => boolean;
  readonly hidden?: () => ReadonlySet<string>;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
}): FrameKeeper {
  const request = createRequest(deps.api);
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  let queue: string[] = [];
  let seen = new Set<string>();
  let gen = 0;
  let running = false;

  const sleep = () => new Promise<void>((ok) => void setTimer(ok, KEEP_GAP_MS));
  const send = async (id: string): Promise<'done' | 'more' | 'stop'> => {
    try {
      const res = await request(barsKeepPath(id), { method: 'PUT' }, { ms: KEEP_LIMIT_MS });
      if (res.status === 403) return 'stop';
      const body = await getJson<{ more?: unknown }>(res, 200);
      return body?.more === true ? 'more' : 'done';
    } catch (e) {
      return kindOf(e) === 'auth' ? 'stop' : 'done';
    }
  };
  const run = async () => {
    const my = gen;
    let tries = 0;
    while (queue.length > 0) {
      await sleep();
      if (my !== gen) return;
      if (deps.busy()) continue;
      const id = queue[0] as string;
      const out = deps.hidden?.().has(id) ? 'done' : await send(id);
      if (my !== gen) return;
      if (out === 'stop') {
        reset();
        return;
      }
      if (out === 'more' && ++tries < KEEP_TRIES) continue;
      tries = 0;
      queue.shift();
    }
    running = false;
  };
  const reset = () => {
    gen++;
    queue = [];
    seen = new Set();
    running = false;
  };
  return {
    add(id) {
      if (seen.has(id)) return;
      seen.add(id);
      queue.push(id);
      if (running) return;
      running = true;
      void run();
    },
    reset,
  };
}
