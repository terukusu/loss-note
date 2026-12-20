// 足のデータの読み出し（#386・設計書 C112）の通信と状態。DOM を持たない・端末の保存先に触れない（足は記憶の中だけ）。
// - load(tradeId) で GET /api/trades/{id}/bars を 1 回読む。200 で応答を検査（bars-chart.ts の parseBarsResponse）
// - それ以外の状態（404 = 要約はあるが足が無い・409 = 知らない版）・通信の失敗・ログイン切れ・形の誤りはすべて failed（1 行で知らせる
//   だけ。［もう一度］ は置かない = 開き直せば読み直す）
// - 前の要求の答えは捨てる（別の取引を読み始めた・dispose の後）
import { type BarsData, type BarsLoad, parseBarsResponse } from './bars-chart';
import type { RequestFn } from './request';

export type BarsState = BarsLoad;

export interface BarsController {
  getState(): BarsState;
  /** 購読（すぐに今の状態を 1 回知らせる）。やめる関数を返す */
  subscribe(fn: (s: BarsState) => void): () => void;
  load(tradeId: string): Promise<void>;
  dispose(): void;
}

export const barsPath = (tradeId: string) => `/api/trades/${encodeURIComponent(tradeId)}/bars`;

export function createBarsController(deps: { readonly request: RequestFn }): BarsController {
  let state: BarsState = { phase: 'idle' };
  const subs = new Set<(s: BarsState) => void>();
  let gen = 0;
  let disposed = false;

  const set = (next: BarsState) => {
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
    async load(id) {
      if (disposed) return;
      const my = ++gen;
      set({ phase: 'loading', id });
      let data: BarsData | null = null;
      try {
        const res = await deps.request(barsPath(id));
        if (res.status === 200) data = parseBarsResponse(await res.json());
      } catch {
        data = null;
      }
      if (disposed || my !== gen) return;
      set(data ? { phase: 'ready', id, data } : { phase: 'failed', id });
    },
    dispose() {
      disposed = true;
      gen++;
      subs.clear();
    },
  };
}
