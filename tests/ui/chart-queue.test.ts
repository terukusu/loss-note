// 取り込んだ取引のチャートを裏で 1 件ずつ作る列（#439・設計書 C130。AC-1〜AC-5・AC-7）。時計は仮想・値はすべて架空
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import {
  CHART_PROGRESS_INFO,
  chartMarkOf,
  chartProgressNotes,
  chartProgressText,
  chartResultText,
} from '../../ui/src/lib/chart-mark';
import {
  CHART_QUEUE_BUSY_MAX,
  CHART_QUEUE_BUSY_MS,
  CHART_QUEUE_GAP_MS,
  CHART_QUEUE_OFFLINE_MAX,
  type ChartQueue,
  chartsLeft,
  createChartQueue,
} from '../../ui/src/lib/chart-queue';
import { at, BARS_SUMMARY, plainPending } from './helpers/bars-examples';

const tick = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

/** 保存した直後の取引（取得元のある環境の作成の応答）。i が大きいほど後の決済 */
const saved = (i: number, over: Partial<StoredTrade> = {}): StoredTrade => ({
  ...plainPending(`t${i}`, {
    summary: null,
    entries: [{ price: 100, quantity: 1, time: at(9, 0) + i * 60_000 }],
    exit: { time: at(10, 0) + i * 60_000, price: 101 },
  }),
  chartSources: true,
  ...over,
});

type Reply =
  | 'made'
  | 'auth'
  | 'network'
  | 'none'
  | 'changed'
  | 'noEntryTime'
  | number
  | { readonly tried: string };

/** 仮想の時計と台本の API。reply(id, その取引の何回目か)。hold した取引は release まで返さない */
function setup(
  trades: readonly StoredTrade[],
  reply: (id: string, n: number) => Reply = () => 'made',
  hidden: ReadonlySet<string> = new Set(),
) {
  let now = 0;
  /** 通信が切れている（PUT も GET も届かない） */
  let down: () => boolean = () => false;
  let timers: { id: number; at: number; fn: () => void }[] = [];
  let seq = 0;
  const docs = new Map(trades.map((t) => [t.id, t]));
  const puts: { id: string; at: number }[] = [];
  const gets: string[] = [];
  const counts = new Map<string, number>();
  let inFlight = 0;
  let maxInFlight = 0;
  let held: { id: string; go: () => void } | null = null;
  let holdId: string | null = null;
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const api = async (path: string, init?: RequestInit) => {
    const m = /^\/api\/trades\/([^/?]+)(\/bars-request\?auto=true)?$/.exec(path);
    const id = m?.[1] ?? '';
    const doc = docs.get(id);
    if (!m?.[2]) {
      gets.push(id);
      if (down()) throw new TypeError('offline');
      return doc ? json(200, doc) : json(404, {});
    }
    expect(init?.method).toBe('PUT');
    puts.push({ id, at: now });
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    if (holdId === id) {
      await new Promise<void>((go) => {
        held = { id, go };
      });
    }
    inFlight--;
    if (down()) throw new TypeError('offline');
    const n = (counts.get(id) ?? 0) + 1;
    counts.set(id, n);
    const r = reply(id, n);
    if (doc === undefined) return json(404, {});
    if (r === 'network') throw new TypeError('offline');
    if (r === 'auth') return json(401, {});
    if (r === 'noEntryTime') {
      return json(400, { issues: [{ field: 'barsRequest', kind: 'noEntryTime' }] });
    }
    if (typeof r === 'number') return json(r, r === 409 ? { reason: 'hasBars' } : {});
    const { barsRequest: _r, chartNow: _n, ...plain } = doc;
    const next: StoredTrade = {
      ...plain,
      updatedAt: doc.updatedAt + n,
      ...(r === 'made' ? { bars: BARS_SUMMARY } : {}),
      ...(r === 'changed' ? { barsRequest: { requestedAt: 1 }, chartNow: true } : {}),
      ...(typeof r === 'object'
        ? { barsRequest: { requestedAt: 1, tried: { reason: r.tried as 'busy', at: 1 } } }
        : {}),
    };
    if (r !== 'none') docs.set(id, next);
    return json(200, next);
  };
  const q = createChartQueue({
    api,
    hidden: () => hidden,
    now: () => now,
    setTimer: (fn, ms) => {
      timers.push({ id: ++seq, at: now + ms, fn });
      return seq;
    },
    clearTimer: (id) => {
      timers = timers.filter((t) => t.id !== id);
    },
  });
  /** 仮想の時間を進める（待ちが無くなるか until まで） */
  const run = async (until = Number.POSITIVE_INFINITY) => {
    await tick();
    for (;;) {
      const next = timers.sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > until) break;
      now = next.at;
      next.fn();
      await tick();
    }
    if (until !== Number.POSITIVE_INFINITY) now = until;
  };
  return {
    q,
    run,
    docs,
    puts,
    gets,
    ids: () => puts.map((p) => p.id),
    maxInFlight: () => maxInFlight,
    now: () => now,
    offline: (fn: () => boolean) => {
      down = fn;
    },
    hold: (id: string | null) => {
      holdId = id;
    },
    release: async () => {
      holdId = null;
      held?.go();
      held = null;
      await tick();
    },
  };
}

const tally = (q: ChartQueue) => {
  const { total, made, cannot, failed, running } = q.getState();
  return { total, made, cannot, failed, running };
};

describe('順番と間（AC-1・AC-5）', () => {
  it('答えを入れる順（決済の古い順）に 1 本ずつ、3 秒空けて送る', async () => {
    const ts = [saved(3), saved(1), saved(2)];
    const s = setup(ts);
    s.q.add(ts);
    expect(chartProgressText(s.q.getState())).toBe('チャートを作っています 1 / 3 件');
    await s.run();
    expect(s.puts).toEqual([
      { id: 't1', at: 0 },
      { id: 't2', at: CHART_QUEUE_GAP_MS },
      { id: 't3', at: 2 * CHART_QUEUE_GAP_MS },
    ]);
    expect(s.maxInFlight()).toBe(1);
    expect(tally(s.q)).toEqual({ total: 3, made: 3, cannot: 0, failed: 0, running: false });
    expect(s.q.resultOf('t1')?.bars).toEqual(BARS_SUMMARY);
  });

  it('60 件が 3 分ほどで終わり、どの 1 分も 24 回（API の歯止め）を超えない', async () => {
    const ts = Array.from({ length: 60 }, (_, i) => saved(i));
    const s = setup(ts);
    s.q.add(ts);
    await s.run();
    expect(s.q.getState().made).toBe(60);
    expect(s.now()).toBeLessThanOrEqual(180_000);
    for (const p of s.puts) {
      expect(s.puts.filter((x) => x.at >= p.at && x.at < p.at + 60_000).length).toBeLessThan(24);
    }
  });

  it('歯止めに数えられる結果の後は、外へ要求していなくても空ける（1 分 24 回に当たらない）', async () => {
    const ts = Array.from({ length: 40 }, (_, i) => saved(i));
    const s = setup(ts, (_id, n) => ({ tried: n % 2 ? 'forming' : 'currencyMismatch' }));
    s.q.add(ts);
    await s.run();
    expect(s.puts).toHaveLength(40);
    for (const p of s.puts) {
      expect(s.puts.filter((x) => x.at >= p.at && x.at < p.at + 60_000).length).toBeLessThan(24);
    }
  });

  it('歯止めに数えない結果（noSymbol）の後は空けない', async () => {
    const ts = [saved(1), saved(2)];
    const s = setup(ts, () => ({ tried: 'noSymbol' }));
    s.q.add(ts);
    await s.run();
    expect(s.puts.map((p) => p.at)).toEqual([0, 0]);
    expect(tally(s.q)).toMatchObject({ total: 2, cannot: 2 });
  });

  it('作れない取引は数えない: 時刻の無いエントリーだけ・足がある・取得元の無い環境', async () => {
    const { chartSources: _c, ...off } = saved(1);
    const day = plainPending('d', {
      summary: null,
      entries: [{ price: 100, quantity: 1 }],
    });
    const s = setup([]);
    s.q.add([off as StoredTrade, { ...day, chartSources: true }, saved(2, { bars: BARS_SUMMARY })]);
    await s.run();
    expect(s.puts).toEqual([]);
    expect(s.q.getState()).toMatchObject({ total: 0, running: false });
    // 前の回の結果も消す
    s.docs.set('t9', saved(9));
    s.q.add([saved(9)]);
    await s.run();
    expect(s.q.getState().total).toBe(1);
    s.q.add([off as StoredTrade]);
    expect(s.q.getState().total).toBe(0);
    // 保存できた取引が 0 件の取り込みの後も（F1）
    s.docs.set('t10', saved(10));
    s.q.add([saved(10)]);
    await s.run();
    expect(s.q.getRound().total).toBe(1);
    s.q.add([]);
    expect(s.q.getRound().total).toBe(0);
  });

  it('作っている間に足すと全体の件数が増え、終わった後に足すと数え直す', async () => {
    const ts = [saved(1), saved(2), saved(3)];
    const s = setup(ts);
    s.q.add(ts.slice(0, 2));
    await tick();
    s.q.add(ts.slice(2));
    expect(s.q.getState().total).toBe(3);
    await s.run();
    const more = saved(4);
    s.docs.set('t4', more);
    s.q.add([more]);
    expect(tally(s.q)).toMatchObject({ total: 1, made: 0, running: true });
  });
});

describe('開いた取引を先に（AC-3・AC-6）', () => {
  it('列にある取引を開くと、間を空けずに次に作る', async () => {
    const ts = [saved(1), saved(2), saved(3)];
    const s = setup(ts);
    s.q.add(ts);
    await tick();
    s.q.open('t3', false);
    await s.run();
    expect(s.puts).toEqual([
      { id: 't1', at: 0 },
      { id: 't3', at: 0 },
      { id: 't2', at: CHART_QUEUE_GAP_MS },
    ]);
    expect(s.q.getState().total).toBe(3);
  });

  it('作っている間の取引を開いても 2 回送らない', async () => {
    const ts = [saved(1)];
    const s = setup(ts);
    s.hold('t1');
    s.q.add(ts);
    await tick();
    expect(s.q.has('t1')).toBe(true);
    s.q.open('t1', true);
    await s.release();
    await s.run();
    expect(s.ids()).toEqual(['t1']);
    expect(s.q.has('t1')).toBe(false);
  });

  it('列に無い取引は start のときだけ作り、1 回だけ', async () => {
    const s = setup([saved(1)]);
    s.q.open('t1', false);
    await s.run();
    expect(s.puts).toEqual([]);
    s.q.open('t1', true);
    await s.run();
    s.q.open('t1', true);
    await s.run();
    expect(s.ids()).toEqual(['t1']);
  });
});

describe('件数は取り込みごと（F2）', () => {
  it('［もう一度］ は同じ回に足し、答えの画面の自動は数えない', async () => {
    const ts = [1, 2, 3, 4].map((i) => saved(i));
    const s = setup(ts);
    s.q.add(ts.slice(0, 2));
    await s.run();
    s.q.open('t4', true);
    await s.run();
    expect(s.ids()).toEqual(['t1', 't2', 't4']);
    expect(tally(s.q)).toMatchObject({ total: 2, made: 2 });
    s.q.add(ts.slice(2, 3), true);
    expect(chartProgressText(s.q.getRound())).toBe('チャートを作っています 3 / 3 件');
    await s.run();
    expect(s.q.getRound()).toMatchObject({ total: 3, made: 3 });
  });

  it('前の取り込みを作っている間の取り込み: カードは新しい分だけ、一覧は全部', async () => {
    const ts = [1, 2, 3].map((i) => saved(i));
    const s = setup(ts);
    s.q.add(ts.slice(0, 2));
    await tick();
    s.q.add(ts.slice(2));
    expect(s.q.getRound().total).toBe(1);
    expect(s.q.getState().total).toBe(3);
    await s.run();
    expect(s.q.getState().made).toBe(3);
  });
});

describe('待つ・もう一度（AC-5・AC-7）', () => {
  it('歯止めは失敗にせず、少し待って同じ取引から続ける', async () => {
    const ts = [saved(1), saved(2)];
    const s = setup(ts, (id, n) => (id === 't1' && n <= 2 ? { tried: 'busy' } : 'made'));
    s.q.add(ts);
    await tick();
    expect(s.q.getState().paused).toBe('busy');
    await s.run();
    expect(s.ids()).toEqual(['t1', 't1', 't1', 't2']);
    expect(tally(s.q)).toMatchObject({ made: 2, failed: 0 });
  });

  it.each([[{ tried: 'busy' } as const], [429 as const]])(
    '%o が続いても失敗にせず、上限で止まって ［続きを作る］ で再開する',
    async (r) => {
      let full = true;
      const ts = [saved(1), saved(2)];
      const s = setup(ts, () => (full ? r : 'made'));
      s.q.add(ts);
      await s.run();
      expect(s.puts).toHaveLength(CHART_QUEUE_BUSY_MAX + 1);
      expect(tally(s.q)).toEqual({ total: 2, made: 0, cannot: 0, failed: 0, running: false });
      expect(s.q.getState().halted).toBe(true);
      expect(chartsLeft(s.q.getState())).toBe(2);
      expect([s.q.has('t1'), s.q.unsent('t1')]).toEqual([false, 'left']);
      full = false;
      s.q.resume();
      expect(s.q.getState()).toMatchObject({ halted: false, running: true });
      await s.run();
      expect(tally(s.q)).toMatchObject({ total: 2, made: 2 });
    },
  );

  it('通信が 60 秒切れても次へ進まず、戻ったら同じ取引から全部作る', async () => {
    const ts = Array.from({ length: 5 }, (_, i) => saved(i));
    const s = setup(ts);
    s.offline(() => s.now() >= 3_000 && s.now() < 63_000);
    s.q.add(ts);
    await s.run(4_000);
    expect(s.q.getState().paused).toBe('network');
    await s.run();
    expect(new Set(s.ids()).size).toBe(5);
    expect(s.ids().filter((x) => x !== 't1')).toEqual(['t0', 't2', 't3', 't4']);
    expect(tally(s.q)).toMatchObject({ total: 5, made: 5, failed: 0 });
  });

  it('通信が戻った知らせで待ちを切り上げる。切れたままなら上限で止まり、知らせ・残りの取引を開くと続ける', async () => {
    const ts = [saved(1), saved(2)];
    const s = setup(ts);
    let off = true;
    s.offline(() => off);
    s.q.add(ts);
    await s.run();
    expect(s.ids()).toEqual(Array(CHART_QUEUE_OFFLINE_MAX + 1).fill('t1'));
    expect(s.now()).toBeLessThan(240_000);
    expect(s.q.getState()).toMatchObject({ halted: true, running: false, failed: 0 });
    s.q.open('t2', false);
    await tick();
    expect(s.ids().at(-1)).toBe('t2');
    expect(s.q.getState().paused).toBe('network');
    off = false;
    const t = s.now();
    s.q.nudge();
    await tick();
    expect(s.q.resultOf('t2')).toBeDefined();
    expect(s.now()).toBe(t);
    await s.run();
    expect(tally(s.q)).toMatchObject({ made: 2, running: false });
  });

  it('通信の待ちの間に取引を開くと、待たずにその取引を先に作る（R5）', async () => {
    const ts = [saved(1), saved(2), saved(3)];
    const s = setup(ts);
    let off = true;
    s.offline(() => off);
    s.q.add(ts);
    await s.run(20_000);
    expect(s.q.getState().paused).toBe('network');
    off = false;
    const n = s.puts.length;
    const t = s.now();
    s.q.open('t3', false);
    await tick();
    expect(s.puts.slice(n)).toEqual([{ id: 't3', at: t }]);
    await s.run();
    expect(tally(s.q)).toMatchObject({ made: 3, running: false });
    // 開き直しでも切り上げる（1 回目に開いたときの要求が届かなかった）
    const u = setup([saved(1)]);
    u.offline(() => true);
    u.q.open('t1', true);
    await tick();
    u.q.open('t1', false);
    await tick();
    expect(u.puts).toEqual([
      { id: 't1', at: 0 },
      { id: 't1', at: 0 },
    ]);
  });

  it('歯止め・混雑の待ちは、取引を開いても切り上げない（R5）', async () => {
    for (const first of [{ tried: 'busy' }, 429] as const) {
      const ts = [saved(1), saved(2)];
      const s = setup(ts, (id, n) => (id === 't1' && n === 1 ? first : 'made'));
      s.q.add(ts);
      await tick();
      expect(s.q.getState().paused).toBe('busy');
      s.q.open('t2', false);
      await tick();
      expect(s.ids()).toEqual(['t1']);
      await s.run();
      expect(s.puts[1]).toEqual({ id: 't2', at: CHART_QUEUE_BUSY_MS });
    }
  });

  it('画面で作り直した・取り消した取引は、送れなかった・まだ作っていないを残さない（R4）', async () => {
    const ts = [saved(1), saved(2)];
    const s = setup(ts, () => 418);
    s.q.add(ts);
    await s.run();
    expect(s.q.unsent('t1')).toBe('lost');
    s.q.handled('t1', 'made');
    s.q.handled('t2', null);
    expect([s.q.unsent('t1'), s.q.unsent('t2')]).toEqual([null, null]);
    expect(tally(s.q)).toMatchObject({ total: 1, made: 1, failed: 0 });
    // 止まった列の残り
    const u = setup(ts);
    u.offline(() => true);
    u.q.add(ts);
    await u.run();
    expect(u.q.unsent('t2')).toBe('left');
    u.q.handled('t2', 'cannot');
    expect(u.q.unsent('t2')).toBeNull();
    expect(chartsLeft(u.q.getState())).toBe(1);
    u.q.handled('t1', 'made');
    expect(tally(u.q)).toMatchObject({ total: 2, made: 1, cannot: 1 });
    expect(u.q.getState().halted).toBe(false);
    const n = u.puts.length;
    u.q.nudge();
    await u.run();
    expect(u.puts).toHaveLength(n);
  });

  it('消した印のある取引は、自動で始めない（R3。画面を「作っています」のままにしない）', () => {
    const hidden = new Set(['t1']);
    const s = setup([saved(1)], () => 'made', hidden);
    expect(s.q.attempted('t1')).toBe(true);
    hidden.clear();
    expect(s.q.attempted('t1')).toBe(false);
  });

  it('歯止めの待ちは知らせで切り上げない', async () => {
    const s = setup([saved(1)], (_id, n) => (n === 1 ? { tried: 'busy' } : 'made'));
    s.q.add([saved(1)]);
    await tick();
    s.q.nudge();
    await tick();
    expect(s.puts).toHaveLength(1);
    await s.run();
    expect(s.q.getState().made).toBe(1);
  });

  it('想定外の 4xx は作れなかったに数えて次へ（全体の件数を減らさない）。時刻が無くなった取引は数えない', async () => {
    const ts = [1, 2, 3, 4].map((i) => saved(i));
    const s = setup(ts, (id) =>
      id === 't1' ? 400 : id === 't2' ? 413 : id === 't3' ? 'noEntryTime' : 'made',
    );
    s.q.add(ts);
    await s.run();
    expect(s.ids()).toEqual(['t1', 't2', 't3', 't4']);
    expect(tally(s.q)).toMatchObject({ total: 3, failed: 2, made: 1 });
    expect(s.q.unsent('t1')).toBe('lost');
  });

  it('消した印で飛ばした取引は、［元に戻す］ の後に開くと自動で作る', async () => {
    const hidden = new Set(['t1']);
    const s = setup([saved(1)], () => 'made', hidden);
    s.q.add([saved(1)]);
    await s.run();
    s.q.open('t1', true);
    await s.run();
    expect(s.puts).toEqual([]);
    hidden.clear();
    s.q.open('t1', true);
    await s.run();
    expect(s.ids()).toEqual(['t1']);
  });

  it('届くのに作れない取引は読み直し、できていなければ少し待ってもう一度。続けば作れなかったに数えて次へ', async () => {
    const ts = [saved(1), saved(2)];
    const s = setup(ts, (id) => (id === 't1' ? 'network' : 'made'));
    s.q.add(ts);
    await s.run();
    expect(s.ids()).toEqual(['t1', 't1', 't1', 't2']);
    expect(s.gets).toEqual(['t1', 't1', 't1']);
    expect(tally(s.q)).toMatchObject({ made: 1, failed: 1 });
    expect(s.q.unsent('t1')).toBe('lost');
    expect(s.q.unsent('t2')).toBeNull();
  });

  it('応答だけ届かなかった・もう足がある（409）は、読み直してできた数に入れる', async () => {
    const ts = [saved(1)];
    const s = setup(ts, () => 409);
    s.q.add(ts);
    s.docs.set('t1', { ...saved(1), bars: BARS_SUMMARY });
    await s.run();
    expect(tally(s.q)).toMatchObject({ made: 1, failed: 0 });
  });

  it('作っている間に答えを保存した取引は、もう一度送る', async () => {
    const s = setup([saved(1)], (_id, n) => (n === 1 ? 'changed' : 'made'));
    s.q.add([saved(1)]);
    await s.run();
    expect(s.ids()).toEqual(['t1', 't1']);
    expect(tally(s.q)).toMatchObject({ made: 1 });
  });

  it('消えた・取り消した・消した印の取引は数えずに次へ', async () => {
    const ts = [saved(1), saved(2), saved(3), saved(4)];
    const s = setup(ts, (id) => (id === 't2' ? 'none' : 'made'), new Set(['t3']));
    s.docs.delete('t1');
    s.q.add(ts);
    await s.run();
    expect(s.ids()).toEqual(['t1', 't2', 't4']);
    expect(tally(s.q)).toMatchObject({ total: 1, made: 1 });
  });

  it.each([['auth' as const], [403]])(
    'ログイン切れ・使えないアカウント（%s）で残りを送らない',
    async (r) => {
      const ts = [saved(1), saved(2)];
      const s = setup(ts, () => r);
      s.q.add(ts);
      await s.run();
      expect(s.ids()).toEqual(['t1']);
      expect(s.q.getState()).toMatchObject({ total: 0, running: false });
    },
  );

  it('ログアウト（reset）で止まり、結果も残さない。作っている途中の応答も使わない', async () => {
    const ts = [saved(1), saved(2)];
    const s = setup(ts);
    s.q.add(ts);
    await tick();
    expect(s.q.resultOf('t1')).toBeDefined();
    s.hold('t2');
    await s.run(CHART_QUEUE_GAP_MS);
    s.q.reset();
    await s.release();
    await s.run();
    expect(s.gets).toEqual([]);
    expect(s.q.resultOf('t1')).toBeUndefined();
    expect(s.q.resultOf('t2')).toBeUndefined();
    expect(s.q.getState()).toMatchObject({ total: 0, running: false });
    // 入り直した後も使える
    s.q.add([saved(1)]);
    await s.run();
    expect(s.q.getState().made).toBe(1);
  });
});

describe('終わりの文（AC-2）', () => {
  const st = (made: number, cannot: number, failed: number, left = 0, mismatch = 0) => ({
    running: false,
    halted: left > 0,
    paused: null,
    total: made + cannot + failed + left + mismatch,
    made,
    cannot,
    mismatch,
    failed,
  });
  it('状態ごとに 1 行。いつ作るかは約束しない', () => {
    expect(chartResultText(st(20, 0, 0))).toEqual({ title: 'チャート 20 件できました', rest: [] });
    expect(chartResultText(st(16, 3, 1))).toEqual({
      title: 'チャート 16 件できました',
      rest: ['3 件はアプリでは作れません', '1 件は取引を開くと作り直せます'],
    });
    expect(chartResultText(st(1, 2, 0, 0, 3)).rest).toEqual([
      '2 件はアプリでは作れません',
      '3 件は取引と合いません（開くと直せます）',
    ]);
    expect(chartResultText(st(0, 3, 0)).title).toBe('チャートは作れませんでした');
    expect(chartResultText(st(0, 0, 0, 5))).toEqual({
      title: 'チャートの作成が止まりました',
      rest: ['5 件はまだ作っていません'],
    });
    expect(JSON.stringify([chartResultText(st(1, 1, 1, 1)), CHART_PROGRESS_INFO])).not.toContain(
      'あとで',
    );
  });
  it('全部終わる直前も全体の件数を超えない', () => {
    expect(chartProgressText({ ...st(20, 0, 0), running: true })).toBe(
      'チャートを作っています 20 / 20 件',
    );
  });
  it('作っている間の添えは、アプリを開いている間だけだと分かる', () => {
    expect(chartProgressNotes({ ...st(1, 0, 0, 3), running: true }).join()).toContain(
      'アプリを開いている間',
    );
    expect(CHART_PROGRESS_INFO.body.join()).toContain('アプリを閉じると止まります');
  });
});

describe('印（AC-8）', () => {
  it('データが無い = アプリで作れない / 直すもの = 取引と合わない / 押すもの = もう一度作れる / 頼んでいない = なし', () => {
    const t = (reason?: string, over: object = {}) =>
      saved(1, {
        barsRequest: {
          requestedAt: 1,
          ...(reason ? { tried: { reason: reason as 'busy', at: 1 } } : {}),
          ...over,
        },
      });
    expect(chartMarkOf(saved(1))).toBeNull();
    expect(chartMarkOf(saved(1, { bars: BARS_SUMMARY }))).toBe('made');
    for (const r of [undefined, 'noSymbol', 'noBars']) {
      expect(chartMarkOf(t(r)), String(r)).toBe('cannot');
    }
    for (const r of ['priceMismatch', 'currencyMismatch', 'noBarAtTime']) {
      expect(chartMarkOf(t(r)), r).toBe('mismatch');
      expect(chartMarkOf(t(undefined, { failure: { reason: r, at: 1 } })), r).toBe('mismatch');
    }
    for (const r of ['busy', 'unavailable', 'forming', 'budget'])
      expect(chartMarkOf(t(r)), r).toBe('failed');
    expect(chartMarkOf(t(undefined, { failure: { reason: 'noBars', at: 1 } }))).toBe('cannot');
    expect(chartMarkOf(t(undefined, { failure: { reason: 'writeRejected', at: 1 } }))).toBe(
      'failed',
    );
  });
});
