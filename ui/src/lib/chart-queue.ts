// 取り込んだ取引のチャートを裏で 1 件ずつ作る列（#439・設計書 C130）。アプリの殻に 1 つ・記憶の中だけ・DOM を持たない。
// - 積む口は 2 つ: add = 取り込みで保存した取引（答えを入れる順に並べる。件数に数える）/ open = 画面で取引を開いた（列にあれば先頭へ。
//   start なら列に無くても作り始める = 答えの画面の chartAuto。件数には数えない）
// - 1 本ずつ PUT /api/trades/{id}/bars-request?auto=true。始まりから CHART_QUEUE_GAP_MS 空ける（API の歯止めと相手の API のため）。空けないのは
//   API が歯止めに数えない結果（CHART_FREE_TRIES）の後と、開いた取引だけ
// - 歯止め（busy）・混雑（429）と、通信が届かない間は、次へ進まずに待って同じ取引から続ける（通信は間を延ばしながら）。online・画面に
//   戻った（nudge）・取引を開いた（open）で通信の待ちを切り上げる。続けて待った回数の上限で止まり（halted）、残りは「まだ作っていない」= resume・nudge・残りの取引を
//   開くと続きから。サーバーに届くのに作れない取引（5xx など）は CHART_QUEUE_RETRY_MAX 回で作れなかったに数えて次へ、想定外の 4xx はすぐ
// - 作っている間に記録が変わった（答えを保存した）取引は、理由の無い印が返るので、もう一度送る
// - 件数は 2 つ: getState = 動き始めてからの全部（一覧の 1 行）/ getRound = 直近の取り込みの分だけ（保存の後のカード。［もう一度］ は足す）
// - 結果は resultOf に応答の取引を持ち、開いている画面（useBarsRequest）と一覧がそれを写す
// - ログイン切れ（401）・使えないアカウント（403）で列を空にして止まる。ログアウトは reset（この後は 1 本も送らない）
import type { BarsTryReason, StoredTrade } from '../../../core/record';
import { sortQueue } from './answer-queue';
import { BARS_REQUEST_LIMIT_MS, barsRequestPath, hasEntryTime } from './bars-request';
import { type ChartMark, chartMarkOf } from './chart-mark';
import type { FrameKeeper } from './frame-keeper';
import { conflictReason } from './position-group';
import { type ApiFn, createRequest, getJson, kindOf } from './request';

/** 要求の始まりから次の始まりまで（1 分 20 回。API の歯止めは 1 分 24 回 = 手で押す分を残す） */
export const CHART_QUEUE_GAP_MS = 3_000;
/** 歯止めに当たったときに待つ間 */
export const CHART_QUEUE_BUSY_MS = 10_000;
/** 歯止めで待つ回数の上限（1 分の窓を必ず越える） */
export const CHART_QUEUE_BUSY_MAX = 12;
/** 通信が届かないときに待つ間（1 回ごとに倍、上限 60 秒）と、続けて待つ回数の上限（約 3 分 + 要求の時間） */
export const CHART_QUEUE_RETRY_MS = 5_000;
export const CHART_QUEUE_RETRY_LIMIT_MS = 60_000;
export const CHART_QUEUE_OFFLINE_MAX = 6;
/** サーバーに届くのに作れない取引を、もう一度送る回数 */
export const CHART_QUEUE_RETRY_MAX = 2;

/** API が歯止めに数えない結果（chart_make の歯止めの前に返る理由。共有の fixture bars-request.json の freeTries で API と突き合わせる） */
export const CHART_FREE_TRIES: readonly BarsTryReason[] = ['noSymbol'];

export interface ChartQueueState {
  /** 作っている（次までの間・待ちを含む） */
  readonly running: boolean;
  /** 待っても続けられずに止まった（残りがある。resume で続きから） */
  readonly halted: boolean;
  /** 待っている理由（歯止め・混雑 / 通信が届かない） */
  readonly paused: 'busy' | 'network' | null;
  /** 件数（終わった件 + 残り）と結果の内訳 */
  readonly total: number;
  readonly made: number;
  readonly cannot: number;
  /** 取ったデータが取引と合わない（直せば作れる） */
  readonly mismatch: number;
  readonly failed: number;
}

/** まだ作っていない件数 */
export const chartsLeft = (s: ChartQueueState): number =>
  s.total - s.made - s.cannot - s.mismatch - s.failed;

export interface ChartQueue {
  getState(): ChartQueueState;
  /** 直近の取り込みの分だけの件数 */
  getRound(): ChartQueueState;
  subscribe(fn: () => void): () => void;
  /** more = 同じ取り込みの ［もう一度］（件数を足す）。空でも呼ぶ（前の取り込みの件数を出し続けない） */
  add(trades: readonly StoredTrade[], more?: boolean): void;
  open(id: string, start: boolean): void;
  /** 列にある・今作っている（止まっている間の残りは含まない） */
  has(id: string): boolean;
  /** この起動で 1 回でも列に入れた・消した印がある（画面が自動で始めない） */
  attempted(id: string): boolean;
  /** 取引に理由の残っていない「できていない」: lost = 作れなかった / left = 止まった列の残り（画面が文を出す） */
  unsent(id: string): 'lost' | 'left' | null;
  /** 画面で押して作った・取り消した結果（null = 印なし）。列が残した「作れなかった」「まだ作っていない」を消す */
  handled(id: string, mark: ChartMark | null): void;
  /** 作った結果の取引（無ければ undefined） */
  resultOf(id: string): StoredTrade | undefined;
  /** 止まった列を続きから（［続きを作る］） */
  resume(): void;
  /** 通信が戻った・画面に戻った: 通信の待ちを切り上げる・止まっていれば続きから */
  nudge(): void;
  /** チャートのある取引の、消えていく短い時間足を裏で保存する（#507。frame-keeper.ts） */
  keep(id: string): void;
  reset(): void;
}

type Mark = ChartMark | 'left';

type Sent =
  | { readonly kind: 'done'; readonly mark: ChartMark; readonly trade: StoredTrade }
  /** 数えない（消えた・取り消した・時刻が無くなった） */
  | { readonly kind: 'drop' }
  /** 消した印の取引（［元に戻す］ の後は自動の対象に戻す） */
  | { readonly kind: 'hidden' }
  /** 作っている間に記録が変わった */
  | { readonly kind: 'changed'; readonly trade: StoredTrade }
  /** lost = 作れない（想定外の 4xx）/ error = 届くのに作れない / network = 届かない / stop = 401・403・やめた */
  | { readonly kind: 'busy' | 'lost' | 'error' | 'network' | 'stop' };

const isFree = (t: StoredTrade): boolean => {
  const r = t.barsRequest?.tried?.reason;
  return r !== undefined && CHART_FREE_TRIES.includes(r);
};

/** 400 の理由が「時刻のあるエントリーが無い」か（保存の後に時刻を消した。対象外） */
async function isNoEntryTime(res: Response): Promise<boolean> {
  try {
    const body = (await res.json()) as { issues?: readonly { kind?: unknown }[] };
    return body.issues?.some((x) => x.kind === 'noEntryTime') === true;
  } catch {
    return false;
  }
}

/** 答えを入れる順（決済の古い順 → エントリーの早い順 → ID。ホームの行・［次へ］ と同じ） */
function inAnswerOrder(trades: readonly StoredTrade[]): string[] {
  return sortQueue(
    trades.map((t) => {
      const times = t.record.entries.flatMap((e) => (typeof e.time === 'number' ? [e.time] : []));
      return {
        id: t.id,
        exitTime: t.record.exit.time,
        entryTime: times.length > 0 ? Math.min(...times) : null,
        entries: t.record.entries.length,
      };
    }),
  ).map((x) => x.id);
}

export function createChartQueue(deps: {
  readonly api: ApiFn;
  /** 消した印の取引（作らない） */
  readonly hidden?: () => ReadonlySet<string>;
  /** 消えていく短い時間足を保存する列（#507） */
  readonly keeper?: FrameKeeper;
  readonly now?: () => number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (id: unknown) => void;
}): ChartQueue {
  const request = createRequest(deps.api);
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as never));
  const keeper = deps.keeper;
  const subs = new Set<() => void>();
  let queue: string[] = [];
  let current: string | null = null;
  /** 数える取引の結果（all = 動き始めてから・round = 直近の取り込み） */
  let marks = new Map<string, Mark>();
  let all = new Set<string>();
  let round = new Set<string>();
  /** 開いた取引（間を空けずに作る） */
  let urgent = new Set<string>();
  let seen = new Set<string>();
  let results = new Map<string, StoredTrade>();
  let tries = new Map<string, number>();
  let lost = new Set<string>();
  let active = false;
  let halted = false;
  let paused: ChartQueueState['paused'] = null;
  /** 続けて待った回数 */
  let misses = 0;
  let gen = 0;
  let lastStart = Number.NEGATIVE_INFINITY;
  let holdUntil = Number.NEGATIVE_INFINITY;
  let ctl: AbortController | null = null;
  let wake: (() => void) | null = null;

  const tally = (ids: ReadonlySet<string>): ChartQueueState => {
    const n = (m: Mark) => [...ids].filter((id) => marks.get(id) === m).length;
    const left = n('left');
    return {
      running: active && left > 0,
      halted: halted && left > 0,
      paused: left > 0 ? paused : null,
      total: ids.size,
      made: n('made'),
      cannot: n('cannot'),
      mismatch: n('mismatch'),
      failed: n('failed'),
    };
  };
  let state = tally(all);
  let roundState = state;
  const emit = () => {
    state = tally(all);
    roundState = tally(round);
    for (const fn of [...subs]) fn();
  };

  const sleep = (ms: number) =>
    new Promise<void>((ok) => {
      const id = setTimer(done, ms);
      function done() {
        clearTimer(id);
        wake = null;
        ok();
      }
      wake = done;
    });

  /** 応答の取引 → 結果 */
  const read = (t: StoredTrade): Sent => {
    const reason = t.barsRequest?.tried?.reason;
    if (reason === 'busy') return { kind: 'busy' };
    // 印はあるのに、まだその場で試していない（取っている間に直した）
    if (t.barsRequest && !t.barsRequest.failure && reason === undefined && t.chartNow === true) {
      return { kind: 'changed', trade: t };
    }
    const mark = chartMarkOf(t);
    // 印も足も無い = 何もされなかった（本人が取り消した・取得元が無い）
    if (mark === null) return { kind: 'drop' };
    return { kind: 'done', mark, trade: t };
  };

  const reread = async (id: string): Promise<Sent> => {
    ctl = new AbortController();
    try {
      const res = await request(`/api/trades/${encodeURIComponent(id)}`, {}, { ctl });
      if (res.status === 403) return { kind: 'stop' };
      if (res.status === 404) return { kind: 'drop' };
      if (res.status === 429) return { kind: 'busy' };
      const t = await getJson<StoredTrade>(res, 200);
      const got = chartMarkOf(t) === null ? null : read(t);
      // 届くのにまだ作られていない（印が無い・途中で落ちた）
      return got === null || got.kind === 'changed' ? { kind: 'error' } : got;
    } catch (e) {
      return { kind: kindOf(e) === 'auth' ? 'stop' : 'network' };
    }
  };

  const send = async (id: string, my: number): Promise<Sent> => {
    if (deps.hidden?.().has(id)) return { kind: 'hidden' };
    ctl = new AbortController();
    let again: boolean;
    try {
      const res = await request(
        `${barsRequestPath(id)}?auto=true`,
        { method: 'PUT' },
        { ms: BARS_REQUEST_LIMIT_MS, ctl },
      );
      if (res.status === 200) return read(await getJson<StoredTrade>(res, 200));
      if (res.status === 403) return { kind: 'stop' };
      if (res.status === 404) return { kind: 'drop' };
      if (res.status === 429) return { kind: 'busy' };
      if (res.status === 400 && (await isNoEntryTime(res))) return { kind: 'drop' };
      again =
        res.status >= 500 || (res.status === 409 && (await conflictReason(res)) === 'hasBars');
    } catch (e) {
      if (kindOf(e) === 'auth') return { kind: 'stop' };
      again = true;
    }
    // やめた後（ログアウト）は読み直しも送らない
    if (my !== gen) return { kind: 'stop' };
    return again ? await reread(id) : { kind: 'lost' };
  };

  const settle = (id: string, mark: ChartMark) => {
    urgent.delete(id);
    if (marks.has(id)) marks.set(id, mark);
  };
  const forget = (id: string) => {
    urgent.delete(id);
    marks.delete(id);
    all.delete(id);
    round.delete(id);
  };
  /** 同じ取引をもう一度（待つ間に開いた取引があれば、その後ろ） */
  const putBack = (id: string) => {
    const at = queue[0] !== undefined && urgent.has(queue[0]) && !urgent.has(id) ? 1 : 0;
    queue.splice(at, 0, id);
  };
  /** 取引ごとの回数を数える（超えたら false） */
  const once = (id: string): boolean => {
    const n = (tries.get(id) ?? 0) + 1;
    tries.set(id, n);
    return n <= CHART_QUEUE_RETRY_MAX;
  };

  const run = async () => {
    const my = gen;
    while (my === gen) {
      const head = queue[0];
      if (head === undefined) break;
      const gap = urgent.has(head) ? 0 : lastStart + CHART_QUEUE_GAP_MS;
      const wait = Math.max(gap, holdUntil) - now();
      if (wait > 0) {
        await sleep(wait);
        continue;
      }
      queue.shift();
      current = head;
      lastStart = now();
      const out = await send(head, my);
      if (my !== gen) return;
      current = null;
      if (out.kind === 'stop') {
        stop();
        return;
      }
      if (out.kind === 'busy' || out.kind === 'network') {
        putBack(head);
        const max = out.kind === 'busy' ? CHART_QUEUE_BUSY_MAX : CHART_QUEUE_OFFLINE_MAX;
        misses++;
        if (misses > max) {
          halted = true;
          break;
        }
        paused = out.kind;
        holdUntil =
          now() +
          (out.kind === 'busy'
            ? CHART_QUEUE_BUSY_MS
            : Math.min(CHART_QUEUE_RETRY_MS * 2 ** (misses - 1), CHART_QUEUE_RETRY_LIMIT_MS));
        emit();
        continue;
      }
      misses = 0;
      paused = null;
      if (out.kind === 'done') {
        results.set(head, out.trade);
        if (isFree(out.trade)) lastStart = Number.NEGATIVE_INFINITY;
        settle(head, out.mark);
        if (out.mark === 'made') keeper?.add(head);
      } else if (out.kind === 'drop' || out.kind === 'hidden') {
        lastStart = Number.NEGATIVE_INFINITY;
        if (out.kind === 'hidden') seen.delete(head);
        forget(head);
      } else if (out.kind !== 'lost' && once(head)) {
        putBack(head);
        if (out.kind === 'error') holdUntil = now() + CHART_QUEUE_RETRY_MS;
      } else {
        // 記録が変わり続けた取引は、開けば押して作れる形のまま（一覧の印はカードと同じ作れなかった）
        if (out.kind === 'changed') results.set(head, out.trade);
        lost.add(head);
        settle(head, 'failed');
      }
      emit();
    }
    if (my !== gen) return;
    active = false;
    paused = null;
    emit();
  };

  const start = () => {
    if (active || queue.length === 0) return;
    active = true;
    halted = false;
    misses = 0;
    holdUntil = Number.NEGATIVE_INFINITY;
    void run();
  };

  const enqueue = (ids: readonly string[], front: boolean) => {
    for (const id of ids) {
      seen.add(id);
      tries.delete(id);
      lost.delete(id);
    }
    queue = front ? [...ids, ...queue] : [...queue, ...ids];
  };

  const stop = () => {
    gen++;
    queue = [];
    current = null;
    marks = new Map();
    all = new Set();
    round = new Set();
    active = false;
    halted = false;
    paused = null;
    misses = 0;
    holdUntil = Number.NEGATIVE_INFINITY;
    ctl?.abort();
    ctl = null;
    wake?.();
    emit();
  };

  const retryNow = () => {
    misses = 0;
    holdUntil = Number.NEGATIVE_INFINITY;
  };

  const listed = (id: string) => current === id || queue.includes(id);

  return {
    getState: () => state,
    getRound: () => roundState,
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    add(trades, more = false) {
      // 時刻のあるエントリーが無い（日付だけ）取引は作れないので数えない。取得元の無い環境（chartSources なし）では何もしない
      const ids = inAnswerOrder(
        trades.filter(
          (t) =>
            t.chartSources === true &&
            t.bars === undefined &&
            hasEntryTime(t.record) &&
            !listed(t.id),
        ),
      );
      if (!more) round = new Set();
      // 前の回が残り無く終わっていれば、数え直す（同じ取り込みの ［もう一度］ は足す）
      if (![...all].some((id) => marks.get(id) === 'left')) all = new Set(round);
      for (const id of ids) {
        marks.set(id, 'left');
        all.add(id);
        round.add(id);
      }
      enqueue(ids, false);
      if (ids.length > 0) start();
      emit();
    },
    open(id, begin) {
      if (current === id) return;
      if (queue.includes(id)) {
        if (urgent.has(id) && !halted && paused !== 'network') return;
        queue = [id, ...queue.filter((x) => x !== id)];
      } else {
        if (!begin || seen.has(id) || deps.hidden?.().has(id)) return;
        enqueue([id], true);
      }
      urgent.add(id);
      // 通信の待ちは切り上げる（nudge と同じ）。歯止め・混雑の待ちは守る
      if (paused === 'network') retryNow();
      start();
      wake?.();
      emit();
    },
    has: (id) => !halted && listed(id),
    attempted: (id) => seen.has(id) || deps.hidden?.().has(id) === true,
    unsent: (id) => (lost.has(id) ? 'lost' : halted && queue.includes(id) ? 'left' : null),
    handled(id, mark) {
      lost.delete(id);
      // 今送っている取引は、その応答で決まる
      if (current !== id) {
        queue = queue.filter((x) => x !== id);
        if (mark === null) forget(id);
        else settle(id, mark);
      }
      emit();
    },
    resultOf: (id) => results.get(id),
    resume() {
      start();
      emit();
    },
    nudge() {
      if (halted) {
        start();
        emit();
      } else if (paused === 'network') {
        retryNow();
        wake?.();
      }
    },
    keep: (id) => keeper?.add(id),
    reset() {
      keeper?.reset();
      urgent = new Set();
      seen = new Set();
      results = new Map();
      tries = new Map();
      lost = new Set();
      stop();
    },
  };
}
