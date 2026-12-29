// 足のデータの読み出し（#386・設計書 C112）と時間足の切り替え（#441・C131）の通信と状態。DOM を持たない・端末の保存先に触れない
// （足は記憶の中だけ）。
// - load(tradeId) で GET /api/trades/{id}/bars?timeframe=4h を 1 回読む（開いたときは 4 時間足。無ければ API が初めの 1 枚を返す）。
//   200 で応答を検査（bars-chart.ts の parseBarsResponse）
// - それ以外の状態（404 = 要約はあるが足が無い・409 = 知らない版）・通信の失敗・ログイン切れ・形の誤りはすべて failed（1 行で知らせる
//   だけ。［もう一度］ は置かない = 開き直せば読み直す）
// - 4 時間足が無くて取れる見込みがあれば、少しとどまった後に作る（前からの取引。すぐ閉じた画面では取りに行かない）。取れなければ
//   保存してある足を見せて 1 行で知らせる
// - pick(tf): 読んだもの → すぐ / 保存してある → GET / 取れる → PUT …/bars-frames / 取れない → 理由。続けて別の時間足を選んだら、
//   前の答えは入れ物にだけ入れて画面は替えない
// - 描いた後に、保存してあるほかの時間足を 1 つずつ先に読む（電波が切れても切り替えられる・要求は画面を開いている間だけ）
// - finest(hold): 保有中の含み損益（#445・C138）に使う、決済まで届くいちばん短い時間足。見ている時間足は替えない。まだ保存していない
//   足を取りに行くのは 1 取引 1 回まで（取れなければ、保存してある次に短い足）
// - 前の要求の答えは捨てる（別の取引を読み始めた・dispose の後）
import { coversHold, type Hold } from '../../../core/open-pnl';
import type { Timeframe } from '../../../core/trade';
import {
  BAR_MS,
  type BarsData,
  type BarsLoad,
  type FrameSwitcher,
  parseBarsResponse,
} from './bars-chart';
import {
  asTimeframe,
  DEFAULT_FRAME,
  FRAMES,
  type FrameReason,
  type FrameStates,
  isFrame,
  parseFrames,
  parseTried,
} from './bars-frames';
import { type Finest, pnlFrames } from './open-pnl-frame';
import type { RequestFn } from './request';

export type BarsState = BarsLoad;

export interface BarsController {
  getState(): BarsState;
  /** 購読（すぐに今の状態を 1 回知らせる）。やめる関数を返す */
  subscribe(fn: (s: BarsState) => void): () => void;
  load(tradeId: string): Promise<void>;
  /** 時間足を選ぶ */
  pick(tf: Timeframe): Promise<void>;
  /** 決済まで届く、いちばん短い時間足の足（別の取引に替わったら undefined） */
  finest(hold: Hold): Promise<Finest | undefined>;
  /** 理由の 1 行を消す */
  dismissNote(): void;
  dispose(): void;
}

const tradePath = (id: string) => `/api/trades/${encodeURIComponent(id)}`;
export const barsPath = (id: string, tf: Timeframe = DEFAULT_FRAME) =>
  // 5 つの外の時間足は初めの 1 枚だけ（時間足を指定しない読み出し）
  isFrame(tf) ? `${tradePath(id)}/bars?timeframe=${tf}` : `${tradePath(id)}/bars`;
export const barsFramePath = (id: string, tf: Timeframe) =>
  `${tradePath(id)}/bars-frames?timeframe=${tf}`;

/** 開いてから自動で作り始めるまで（ミリ秒） */
export const FRAME_DWELL_MS = 450;
/** 混んでいるときに取り直す間（ミリ秒）と回数 */
export const FRAME_BUSY_MS = 3_000;
export const FRAME_BUSY_TRIES = 4;
/** 作る要求の時間の上限（ミリ秒。API は 12 秒までに収める） */
export const FRAME_LIMIT_MS = 25_000;

interface Got {
  readonly data: BarsData;
  readonly states: FrameStates | null;
  readonly tried: FrameReason | null;
  readonly base: Timeframe | null;
}

export function createBarsController(deps: {
  readonly request: RequestFn;
  readonly wait?: (ms: number) => Promise<void>;
}): BarsController {
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let state: BarsState = { phase: 'idle' };
  const subs = new Set<(s: BarsState) => void>();
  let gen = 0;
  let asked = 0;
  let disposed = false;
  let cache = new Map<Timeframe, BarsData>();
  /** finest が今は読めなかった時間足（同じ取引で計算し直しても、「データが無い」と言い換えない） */
  const missedFrames = new Set<Timeframe>();
  /** finest が足を取りに行った取引の読み込み（1 回まで） */
  let fetched = -1;
  /** 途中の要求（鍵 = メソッドとパス）。行き来して同じ時間足を選んでも、同じものを 2 本送らない（#441 のレビュー N2） */
  const going = new Map<string, Promise<Got | null>>();

  const set = (next: BarsState) => {
    state = next;
    for (const fn of subs) fn(state);
  };

  const share = (key: string, send: () => Promise<Got | null>): Promise<Got | null> => {
    const now = going.get(key);
    if (now) return now;
    const sent = send().finally(() => {
      if (going.get(key) === sent) going.delete(key);
    });
    going.set(key, sent);
    return sent;
  };
  const read = (path: string) => share(`GET ${path}`, () => ask(path));

  const ask = async (path: string, init?: RequestInit, ms?: number): Promise<Got | null> => {
    try {
      const res = await deps.request(path, init, ms === undefined ? undefined : { ms });
      if (res.status !== 200) return null;
      const json = await res.json();
      const data = parseBarsResponse(json);
      return data
        ? {
            data,
            states: parseFrames(json),
            tried: parseTried(json),
            base: asTimeframe(json?.base),
          }
        : null;
    } catch {
      return null;
    }
  };

  const ready = () => (state.phase === 'ready' && state.switcher ? state : null);
  /** 切り替えの状態だけ替える */
  const patch = (next: Partial<FrameSwitcher>, data?: BarsData) => {
    const s = ready();
    if (!s?.switcher) return;
    set({ ...s, data: data ?? s.data, switcher: { ...s.switcher, ...next } });
  };

  /** 時間足を作る要求（混んでいれば、wanted の間だけ間を空けて送り直す） */
  const put = (path: string, wanted: () => boolean) =>
    share(`PUT ${path}`, async () => {
      for (let i = 1; ; i++) {
        const res = await ask(path, { method: 'PUT' }, FRAME_LIMIT_MS);
        if (res?.tried !== 'busy' || i >= FRAME_BUSY_TRIES || !wanted()) return res;
        await wait(FRAME_BUSY_MS);
        if (!wanted()) return res;
      }
    });

  const make = async (id: string, tf: Timeframe, my: number): Promise<void> => {
    const turn = ++asked;
    const mine = () => !disposed && my === gen;
    const shown = () => mine() && turn === asked;
    patch({ current: tf, busy: 'make', note: null, fresh: false });
    const path = barsFramePath(id, tf);
    // 混んでいる間の取り直しも 1 つの列で。ほかの時間足へ移っていたらやめる（戻ってきていれば続ける）
    const wanted = () => mine() && ready()?.switcher?.current === tf;
    const got = await put(path, wanted);
    if (!mine()) return;
    if (got) {
      cache.set(got.data.timeframe, got.data);
      if (got.states) patch({ states: got.states });
    }
    if (!shown()) return;
    if (got?.data.timeframe === tf) {
      patch({ busy: null, fresh: true }, got.data);
      void prefetch(id, my);
      return;
    }
    const st = got?.states && isFrame(tf) ? got.states[tf] : null;
    back(tf, got?.tried ?? (st?.state === 'none' ? (st.reason ?? 'noBars') : 'unavailable'));
  };

  /** 取れなかった: 前に見せていた足へ戻して理由を出す */
  const back = (tf: Timeframe, reason: FrameReason) => {
    const s = ready();
    if (s) patch({ current: s.data.timeframe, busy: null, note: { tf, reason }, fresh: false });
  };

  const prefetch = async (id: string, my: number): Promise<void> => {
    for (const tf of FRAMES) {
      if (disposed || my !== gen) return;
      if (cache.has(tf) || ready()?.switcher?.states[tf].state !== 'saved') continue;
      const got = await read(barsPath(id, tf));
      if (disposed || my !== gen) return;
      if (!got) return;
      cache.set(got.data.timeframe, got.data);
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
    async load(id) {
      if (disposed) return;
      const my = ++gen;
      const turn = ++asked;
      cache = new Map();
      missedFrames.clear();
      going.clear();
      set({ phase: 'loading', id });
      const got = await read(barsPath(id));
      if (disposed || my !== gen) return;
      if (!got) {
        set({ phase: 'failed', id });
        return;
      }
      const { data, states } = got;
      cache.set(data.timeframe, data);
      if (!states) {
        set({ phase: 'ready', id, data });
        return;
      }
      const missing = data.timeframe !== DEFAULT_FRAME && states[DEFAULT_FRAME].state === 'ready';
      set({
        phase: 'ready',
        id,
        data,
        switcher: {
          states,
          base: got.base ?? data.timeframe,
          current: missing ? DEFAULT_FRAME : data.timeframe,
          busy: missing ? 'make' : null,
          note: null,
        },
      });
      if (!missing) {
        void prefetch(id, my);
        return;
      }
      await wait(FRAME_DWELL_MS);
      if (disposed || my !== gen || turn !== asked) return;
      await make(id, DEFAULT_FRAME, my);
    },
    async pick(tf) {
      const s = ready();
      if (!s?.switcher || (s.switcher.current === tf && s.switcher.busy)) return;
      const my = gen;
      const hit = cache.get(tf);
      if (hit) {
        asked++;
        patch({ current: tf, busy: null, note: null, fresh: false }, hit);
        return;
      }
      const st = isFrame(tf) ? s.switcher.states[tf] : { state: 'saved' as const };
      if (st.state === 'none') {
        // 取っている途中なら、それは続ける（理由だけ見せる）
        patch({ note: { tf, reason: ('reason' in st ? st.reason : undefined) ?? 'noBars' } });
        return;
      }
      if (st.state === 'ready') {
        await make(s.id, tf, my);
        return;
      }
      const turn = ++asked;
      patch({ current: tf, busy: 'read', note: null, fresh: false });
      const got = await read(barsPath(s.id, tf));
      if (disposed || my !== gen) return;
      if (got) cache.set(got.data.timeframe, got.data);
      if (turn !== asked) return;
      if (got?.data.timeframe === tf) patch({ busy: null }, got.data);
      else back(tf, 'unavailable');
    },
    async finest(hold) {
      if (state.phase !== 'ready') return undefined;
      const { id, data: shown, switcher } = state;
      const my = gen;
      const mine = () => !disposed && my === gen;
      const base = switcher?.base ?? shown.timeframe;
      let missed = false;
      for (const { tf, how } of pnlFrames(switcher?.states ?? null, base, hold)) {
        let data = cache.get(tf);
        if (!data) {
          if (how === 'ready') {
            if (fetched === my) {
              missed ||= missedFrames.has(tf);
              continue;
            }
            // すぐ閉じた・次の取引へ移った画面では取りに行かない
            await wait(FRAME_DWELL_MS);
            if (!mine()) return undefined;
            // 待つ間に本人が選んで取れていれば、同じものをもう 1 本送らない（#477）
            data = cache.get(tf);
            // 先に「取れない」と分かった時間足も頼まない
            if (!data && ready()?.switcher?.states[tf as keyof FrameStates].state === 'none')
              continue;
            if (!data) fetched = my;
          }
        }
        if (!data) {
          const got =
            how === 'saved' ? await read(barsPath(id, tf)) : await put(barsFramePath(id, tf), mine);
          if (!mine()) return undefined;
          if (got) {
            cache.set(got.data.timeframe, got.data);
            if (how === 'ready' && got.states) patch({ states: got.states });
          }
          data = cache.get(tf);
          // 続けて頼めば取れるかもしれない（返事が無い・一時の理由）
          if (!data && (got === null || got.tried !== null)) {
            missedFrames.add(tf);
            missed = true;
          }
        }
        if (data && coversHold(hold, data.bars, BAR_MS[data.timeframe])) return { data, missed };
      }
      return { data: null, missed };
    },
    dismissNote() {
      if (ready()?.switcher?.note) patch({ note: null });
    },
    dispose() {
      disposed = true;
      gen++;
      subs.clear();
    },
  };
}
