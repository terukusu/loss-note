// まとめて読む読み取りの送り方（#299・設計書 C87）。DOM なし。同時に送る数を BATCH_PARALLEL 本までに絞り、先に頼んだ順に送る。
// - cancel = 送っている要求を止め（AbortController）、待っている要求は送らない（本人の ［キャンセル］・画面を離れた）
// - stop = 待っている要求を送らない（送っている要求はそのまま終わらせる。上限・ログイン切れ）
// - 止めた・送らなかった要求は STOPPED を返す（呼ぶ側が行を「送っていません」にする）
import { BATCH_PARALLEL } from './batch-read';

export const STOPPED: unique symbol = Symbol('stopped');
/** cancel で止めた要求の abort の理由（時間切れの abort と見分ける。read-fetch.ts） */
export const CANCELLED_REASON = 'batch-cancelled';
export type Stopped = typeof STOPPED;

export interface BatchRunner {
  /**
   * 要求を 1 つ頼む（空きができたら送る）。止めた・送らなかったら STOPPED。fatal が true を返す結果（上限・ログイン切れ）なら、
   * 空きを渡す前に止める（待っている要求を送らない）
   */
  run<T>(
    task: (ctl: AbortController) => Promise<T>,
    fatal?: (out: T) => boolean,
  ): Promise<T | Stopped>;
  /** 待っている要求を送らない（送っている要求は終わらせる） */
  stop(): void;
  /** 送っている要求も止める */
  cancel(): void;
  readonly cancelled: () => boolean;
  readonly stopped: () => boolean;
}

export function createBatchRunner(limit: number = BATCH_PARALLEL): BatchRunner {
  let active = 0;
  let isStopped = false;
  let isCancelled = false;
  const waiting: (() => void)[] = [];
  const running = new Set<AbortController>();

  const release = () => {
    active--;
    const next = waiting.shift();
    if (next) next();
  };
  const acquire = () =>
    new Promise<void>((ok) => {
      if (active < limit) {
        active++;
        ok();
        return;
      }
      waiting.push(() => {
        active++;
        ok();
      });
    });

  return {
    async run(task, fatal) {
      if (isStopped) return STOPPED;
      await acquire();
      if (isStopped) {
        release();
        return STOPPED;
      }
      const ctl = new AbortController();
      running.add(ctl);
      try {
        const out = await task(ctl);
        if (fatal?.(out)) isStopped = true;
        return isCancelled ? STOPPED : out;
      } catch (e) {
        if (isCancelled) return STOPPED;
        throw e;
      } finally {
        running.delete(ctl);
        release();
      }
    },
    stop() {
      isStopped = true;
    },
    cancel() {
      isStopped = true;
      isCancelled = true;
      for (const c of running) c.abort(CANCELLED_REASON);
      running.clear();
    },
    cancelled: () => isCancelled,
    stopped: () => isStopped,
  };
}
