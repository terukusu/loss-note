// 足の依頼の通信と状態（#404・設計書 C121）: PUT / DELETE の経路と方法、200 → onSaved、失敗の文、二度押し、dispose。値はすべて架空
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BarsRequest, BarsSummary } from '../../core/record';
import { NotSignedIn } from '../../ui/src/lib/api';
import {
  BARS_REQUEST_FAILED,
  BARS_REQUEST_GUARD_MS,
  BARS_REQUEST_LIMIT_MS,
  BARS_REQUEST_POLL_MAX,
  BARS_REQUEST_POLL_MS,
} from '../../ui/src/lib/bars-request';
import { createBarsRequestController, pollWaiting } from '../../ui/src/lib/bars-request-controller';
import { AUTH_EXPIRED, createRequest } from '../../ui/src/lib/request';
import { answeredPlain, at } from './helpers/bars-examples';
import { createFakeApi, type FakeOptions } from './helpers/fake-api';

const T = answeredPlain('q1', { summary: null });

const SUMMARY_OF = answeredPlain('q1').bars as BarsSummary;

function setup(over: Partial<FakeOptions> = {}) {
  const fake = createFakeApi({ trades: [T], ...over });
  const saved: {
    id: string;
    req: BarsRequest | null;
    updatedAt: number | undefined;
    bars: BarsSummary | null | undefined;
  }[] = [];
  const clock = { t: 1_000_000 };
  const c = createBarsRequestController({
    request: createRequest(fake.api),
    onSaved: (id, req, updatedAt, bars) => saved.push({ id, req, updatedAt, bars }),
    now: () => clock.t,
  });
  const reqCalls = () =>
    fake.calls.filter((x) => x.path.endsWith('/bars-request')).map((x) => `${x.method} ${x.path}`);
  return { fake, c, saved, reqCalls, clock };
}

describe('送る', () => {
  it('作る = PUT 1 本 → onSaved に印と updatedAt。取り消す = DELETE 1 本 → onSaved に null', async () => {
    const { c, saved, reqCalls, clock } = setup();
    expect(reqCalls()).toEqual([]);
    await c.send('q1', 'request');
    expect(reqCalls()).toEqual(['PUT /api/trades/q1/bars-request']);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.id).toBe('q1');
    expect(typeof saved[0]?.req?.requestedAt).toBe('number');
    expect(saved[0]?.req?.failure).toBeUndefined();
    expect(typeof saved[0]?.updatedAt).toBe('number');
    expect(c.getState()).toEqual({ busy: null, error: null, tradeId: null });
    // 状態が替わった直後（700ms の間）の押下は無視する = 依頼の直後の 2 度押しで取り消さない
    clock.t += BARS_REQUEST_GUARD_MS - 1;
    await c.send('q1', 'cancel');
    expect(reqCalls()).toEqual(['PUT /api/trades/q1/bars-request']);
    clock.t += 1;
    await c.send('q1', 'cancel');
    expect(reqCalls()).toEqual([
      'PUT /api/trades/q1/bars-request',
      'DELETE /api/trades/q1/bars-request',
    ]);
    expect(saved[1]?.req).toBeNull();
  });

  it('理由のある印を出し直すと、応答の印は理由なし', async () => {
    const failed = {
      ...T,
      barsRequest: {
        requestedAt: at(10, 0),
        failure: { reason: 'noBars' as const, at: at(11, 0) },
      },
    };
    const { c, saved } = setup({ trades: [failed] });
    await c.send('q1', 'request');
    expect(saved[0]?.req?.failure).toBeUndefined();
  });

  it('送っている間の二度押しは 1 本だけ', async () => {
    const { c, reqCalls } = setup();
    const a = c.send('q1', 'request');
    expect(c.getState().busy).toBe('request');
    const b = c.send('q1', 'request');
    await Promise.all([a, b]);
    expect(reqCalls()).toHaveLength(1);
  });
});

describe('送れなかった', () => {
  it('404 → 見つからない', async () => {
    const { c, saved } = setup({ trades: [] });
    await c.send('q1', 'request');
    expect(c.getState()).toMatchObject({ busy: null, error: BARS_REQUEST_FAILED.notFound });
    expect(saved).toEqual([]);
  });

  it('409 hasBars → 取引を 1 回だけ読み直して、できている足の要約を写す（#431）', async () => {
    const { c, saved, fake } = setup({ trades: [answeredPlain('q1')] });
    await c.send('q1', 'request');
    expect(c.getState().error).toBeNull();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ req: null, bars: { timeframe: expect.any(String) } });
    expect(fake.calls.filter((x) => x.method === 'GET')).toHaveLength(1);
  });

  it.each([
    ['409 知らない版', 409],
    ['400', 400],
    ['503', 503],
  ] as const)('%s → 保存できなかった', async (_n, status) => {
    const { c } = setup({ fail: { 'PUT /api/trades/bars-request': status } });
    await c.send('q1', 'request');
    expect(c.getState().error).toBe(BARS_REQUEST_FAILED.other);
  });

  it('通信の失敗 → もう一度押す文（応答・例外の文字を出さない）', async () => {
    const { c } = setup({ fail: { 'DELETE /api/trades/bars-request': 'throw' } });
    await c.send('q1', 'cancel');
    expect(c.getState()).toMatchObject({
      error: BARS_REQUEST_FAILED.network,
      errorKind: 'network',
    });
  });

  it('ログイン切れ（401）→ AUTH_EXPIRED', async () => {
    const { c } = setup({ fail: { 'PUT /api/trades/bars-request': 401 } });
    await c.send('q1', 'request');
    expect(c.getState()).toMatchObject({ error: AUTH_EXPIRED, errorKind: 'auth' });
  });

  it('ログインしていない → AUTH_EXPIRED', async () => {
    const c = createBarsRequestController({
      request: createRequest(async () => {
        throw new NotSignedIn();
      }),
      onSaved: () => {},
    });
    await c.send('q1', 'request');
    expect(c.getState().error).toBe(AUTH_EXPIRED);
  });

  it('clearError で誤りを消す・次に送れば消える', async () => {
    const { c } = setup({ fail: { 'PUT /api/trades/bars-request': 503 } });
    await c.send('q1', 'request');
    c.clearError();
    expect(c.getState().error).toBeNull();
  });
});

describe('dispose', () => {
  it('dispose の後に届いた応答は知らせない・送らない', async () => {
    const { c, saved, reqCalls } = setup();
    const p = c.send('q1', 'request');
    c.dispose();
    await p;
    expect(saved).toEqual([]);
    await c.send('q1', 'request');
    expect(reqCalls()).toHaveLength(1);
  });
});

// ［チャートを作る］ でその場でできた・できなかった（#431・設計書 C128）
describe('その場で作る', () => {
  const SUMMARY = answeredPlain('q1').bars as BarsSummary;

  it('できた → 応答の足の要約を写す（印は無い）', async () => {
    const { c, saved } = setup({ chartMake: () => ({ bars: SUMMARY }) });
    await c.send('q1', 'request');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ req: null, bars: SUMMARY });
  });

  it('できなかった → 作成待ちの印に理由・要約は null', async () => {
    const { c, saved } = setup({ chartMake: () => ({ reason: 'unavailable' }) });
    await c.send('q1', 'request');
    expect(saved[0]?.req?.tried?.reason).toBe('unavailable');
    expect(saved[0]?.bars).toBeNull();
  });

  it('作る要求の時間の上限は 25 秒（動きっぱなしにしない）。取り消すは既定のまま', async () => {
    const limits: (number | undefined)[] = [];
    const clock = { t: 0 };
    const c = createBarsRequestController({
      request: async (_p, _i, limit) => {
        limits.push(limit?.ms);
        return new Response(JSON.stringify(T), { status: 200 });
      },
      onSaved: () => {},
      now: () => clock.t,
    });
    await c.send('q1', 'request');
    clock.t = 10_000;
    await c.send('q1', 'cancel');
    expect(limits).toEqual([BARS_REQUEST_LIMIT_MS, undefined]);
  });

  it('通信の失敗の後は 1 回だけ読み直す: API の側でできていれば誤りを消して写す', async () => {
    const { c, saved, fake } = setup({ fail: { 'PUT /api/trades/bars-request': 'throw' } });
    fake.trades.splice(0, 1, answeredPlain('q1'));
    await c.send('q1', 'request');
    expect(c.getState().error).toBeNull();
    expect(saved.at(-1)?.bars).toMatchObject({ count: SUMMARY.count });
    expect(fake.calls.filter((x) => x.method === 'GET')).toHaveLength(1);
  });

  it('refresh: 印と要約を写す・失敗は黙る・送っている間と、読む間に送り始めたら写さない', async () => {
    const { c, saved, fake } = setup();
    await c.refresh('q1');
    expect(saved).toMatchObject([{ req: null, bars: null }]);
    await c.refresh('missing');
    expect(saved).toHaveLength(1);
    expect(c.getState().error).toBeNull();
    fake.hold();
    const r = c.refresh('q1');
    const s = c.send('q1', 'request');
    await c.refresh('q1');
    fake.release();
    await Promise.all([r, s]);
    expect(saved).toHaveLength(2);
    expect(saved[1]?.req).not.toBeNull();
  });
});

describe('読み直し（#431 のコードレビュー 6〜10）', () => {
  it.each([500, 503])(
    '作るの %s の後も 1 回読み直す: 印が付いていれば写して誤りを消す',
    async (n) => {
      const { c, saved, fake } = setup({ fail: { 'PUT /api/trades/bars-request': n } });
      fake.trades.splice(0, 1, { ...T, barsRequest: { requestedAt: at(10, 0) } });
      await c.send('q1', 'request');
      expect(c.getState().error).toBeNull();
      expect(saved).toMatchObject([{ req: { requestedAt: at(10, 0) } }]);
      expect(fake.calls.filter((x) => x.method === 'GET')).toHaveLength(1);
    },
  );

  it('5xx の後の印が前と同じなら、送れなかった文を残す', async () => {
    const old = { ...T, barsRequest: { requestedAt: at(10, 0) } };
    const fake = createFakeApi({ trades: [old], fail: { 'PUT /api/trades/bars-request': 503 } });
    const c = createBarsRequestController({
      request: createRequest(fake.api),
      onSaved: () => {},
      current: () => old,
    });
    await c.send('q1', 'request');
    expect(c.getState().error).toBe(BARS_REQUEST_FAILED.other);
  });

  it('今の画面と同じなら写さない・替わったら写す', async () => {
    const fake = createFakeApi({ trades: [T] });
    let saved = 0;
    const c = createBarsRequestController({
      request: createRequest(fake.api),
      onSaved: () => {
        saved += 1;
      },
      current: () => T,
    });
    expect(await c.refresh('q1')).toBe('ok');
    expect(saved).toBe(0);
    fake.trades.splice(0, 1, answeredPlain('q1'));
    await c.refresh('q1');
    expect(saved).toBe(1);
  });

  it('chartNow を写す（5xx の後の読み直しも）・chartNow だけが違っても写す', async () => {
    const waiting = { ...T, barsRequest: { requestedAt: at(10, 0) } };
    const fake = createFakeApi({
      trades: [{ ...waiting, chartNow: true }],
      fail: { 'PUT /api/trades/bars-request': 503 },
    });
    const now: (boolean | undefined)[] = [];
    const c = createBarsRequestController({
      request: createRequest(fake.api),
      onSaved: (_id, _req, _at, _bars, n) => now.push(n),
      current: () => waiting,
    });
    await c.send('q1', 'request');
    expect(now).toEqual([true]);
    fake.trades.splice(0, 1, { ...T, bars: SUMMARY_OF });
    await c.refresh('q1');
    expect(now).toEqual([true, false]);
  });

  it('404・401・403 は止める・5xx と通信の失敗は次の回へ', async () => {
    const replies: [number, 'ok' | 'stop'][] = [
      [404, 'stop'],
      [401, 'stop'],
      [403, 'stop'],
      [503, 'ok'],
    ];
    for (const [status, want] of replies) {
      const c = createBarsRequestController({
        request: createRequest(async () => new Response('{}', { status })),
        onSaved: () => {},
      });
      expect(await c.refresh('q1'), String(status)).toBe(want);
    }
  });

  it('canSend: 送っている間と直後の 700ms は false', async () => {
    const { c, clock } = setup();
    expect(c.canSend()).toBe(true);
    const p = c.send('q1', 'request');
    expect(c.canSend()).toBe(false);
    await p;
    expect(c.canSend()).toBe(false);
    clock.t += BARS_REQUEST_GUARD_MS;
    expect(c.canSend()).toBe(true);
  });
});

describe('pollWaiting（作成待ちの間）', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  function poll(result: 'ok' | 'stop' = 'ok') {
    vi.useFakeTimers();
    const on = new Set<() => void>();
    const page = {
      visibilityState: 'visible',
      addEventListener: (_t: string, f: () => void) => void on.add(f),
      removeEventListener: (_t: string, f: () => void) => void on.delete(f),
    };
    const refresh = vi.fn(async () => result);
    const count = { n: 0 };
    const s = { typing: false };
    const start = () =>
      pollWaiting({ count, refresh, typing: () => s.typing, page, now: Date.now });
    return { page, refresh, count, s, on, start, stop: start() };
  }
  const minutes = (n: number) => vi.advanceTimersByTimeAsync(BARS_REQUEST_POLL_MS * n);

  it('1 分ごと。裏のタブ・文字を入れている間は読まず、戻ったら読む。離れたら止まる', async () => {
    const { page, refresh, s, on, stop } = poll();
    await minutes(2);
    expect(refresh).toHaveBeenCalledTimes(2);
    page.visibilityState = 'hidden';
    await minutes(3);
    expect(refresh).toHaveBeenCalledTimes(2);
    page.visibilityState = 'visible';
    for (const f of on) f();
    for (const f of on) f(); // 続けて戻っても 1 回だけ
    expect(refresh).toHaveBeenCalledTimes(3);
    s.typing = true;
    await minutes(2);
    expect(refresh).toHaveBeenCalledTimes(3);
    s.typing = false;
    stop();
    await minutes(5);
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(on.size).toBe(0);
  });

  it('stop が返ったら終わり・上限の回数で終わり・同じ取引では始め直さない', async () => {
    const gone = poll('stop');
    await minutes(5);
    expect(gone.refresh).toHaveBeenCalledTimes(1);
    gone.start();
    await minutes(5);
    expect(gone.refresh).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    const long = poll();
    await minutes(BARS_REQUEST_POLL_MAX + 20);
    expect(long.refresh).toHaveBeenCalledTimes(BARS_REQUEST_POLL_MAX);
    expect(long.on.size).toBe(0);
  });
});
