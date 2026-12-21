// 足の依頼の通信と状態（#404・設計書 C121）: PUT / DELETE の経路と方法、200 → onSaved、失敗の文、二度押し、dispose。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { BarsRequest } from '../../core/record';
import { NotSignedIn } from '../../ui/src/lib/api';
import { BARS_REQUEST_FAILED, BARS_REQUEST_GUARD_MS } from '../../ui/src/lib/bars-request';
import { createBarsRequestController } from '../../ui/src/lib/bars-request-controller';
import { AUTH_EXPIRED, createRequest } from '../../ui/src/lib/request';
import { answeredPlain, at } from './helpers/bars-examples';
import { createFakeApi, type FakeOptions } from './helpers/fake-api';

const T = answeredPlain('q1', { summary: null });

function setup(over: Partial<FakeOptions> = {}) {
  const fake = createFakeApi({ trades: [T], ...over });
  const saved: { id: string; req: BarsRequest | null; updatedAt: number | undefined }[] = [];
  const clock = { t: 1_000_000 };
  const c = createBarsRequestController({
    request: createRequest(fake.api),
    onSaved: (id, req, updatedAt) => saved.push({ id, req, updatedAt }),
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

  it('409 hasBars → もうできている（読み直さない）', async () => {
    const { c, saved, fake } = setup({ trades: [answeredPlain('q1')] });
    await c.send('q1', 'request');
    expect(c.getState().error).toBe(BARS_REQUEST_FAILED.hasBars);
    expect(saved).toEqual([]);
    expect(fake.calls.filter((x) => x.method === 'GET')).toEqual([]);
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
