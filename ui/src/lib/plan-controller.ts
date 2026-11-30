// 入る前の計算（#6・C100）の通信と状態。DOM を持たない。読むだけ（GET 3 本: 最後に記録した取引 1 件・銘柄・口座）で、
// 書く要求を送らない（保存しない計算機。AC-8）。下書きは画面を離れたら捨てる（書きかけの置き場に入れない）。
// 失敗は決まった文言だけ（ログインが切れた / 読み込めなかった）
import type { AccountRecord, InstrumentRecord, StoredTrade } from '../../../core/record';
import { sortAccounts } from './accounts';
import { initialPlanDraft, type PlanContext, type PlanDraft } from './plan-form';
import { type ApiFn, AUTH_EXPIRED, createRequest, Failed, getJson, kindOf } from './request';
import { tradesPath } from './trade-pages';

export const PLAN_LOAD_FAILED =
  '口座と銘柄を読み込めませんでした。通信状況を確認して、再読み込みしてください。';

export type PlanState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'failed'; readonly text: string; readonly auth: boolean }
  | { readonly phase: 'ready'; readonly ctx: PlanContext; readonly draft: PlanDraft };

export interface PlanController {
  getState(): PlanState;
  subscribe(fn: (s: PlanState) => void): () => void;
  load(): Promise<void>;
  /** 下書きの 1 欄を替える（読めている間だけ） */
  update<K extends keyof PlanDraft>(field: K, value: PlanDraft[K]): void;
  dispose(): void;
}

export function createPlanController(deps: { readonly api: ApiFn }): PlanController {
  const request = createRequest(deps.api);
  let state: PlanState = { phase: 'loading' };
  let disposed = false;
  let seq = 0;
  const subs = new Set<(s: PlanState) => void>();
  const set = (next: PlanState) => {
    if (disposed) return;
    state = next;
    for (const fn of subs) fn(state);
  };

  const load = async () => {
    const mine = ++seq;
    set({ phase: 'loading' });
    try {
      const [t, i, a] = await Promise.all([
        // 既定（口座・銘柄）に使うのは最後に記録した 1 件だけ（記録する画面と同じ。#87）
        request(tradesPath({ order: 'created', limit: 1 })).then((r) =>
          getJson<{ items: StoredTrade[] }>(r, 200),
        ),
        request('/api/instruments').then((r) => getJson<{ items: InstrumentRecord[] }>(r, 200)),
        request('/api/accounts').then((r) => getJson<{ items: AccountRecord[] }>(r, 200)),
      ]);
      if (!Array.isArray(t.items) || !Array.isArray(i.items) || !Array.isArray(a.items)) {
        throw new Failed('other');
      }
      if (mine !== seq) return;
      const ctx: PlanContext = { accounts: sortAccounts(a.items), instruments: i.items };
      set({ phase: 'ready', ctx, draft: initialPlanDraft(t.items, ctx) });
    } catch (e) {
      if (mine !== seq) return;
      const auth = kindOf(e) === 'auth';
      set({ phase: 'failed', text: auth ? AUTH_EXPIRED : PLAN_LOAD_FAILED, auth });
    }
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
    load,
    update(field, value) {
      if (state.phase !== 'ready') return;
      set({ ...state, draft: { ...state.draft, [field]: value } });
    },
    dispose() {
      disposed = true;
      subs.clear();
    },
  };
}
