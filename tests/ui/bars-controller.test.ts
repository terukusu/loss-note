// 足のデータの読み出しの通信と状態（#386・設計書 C112）。偽の API（記憶の中）で 200 / 404 / 409 / 通信の失敗 / ログイン切れ /
// 形の誤り / 前の要求を捨てる。値はすべて架空
import { describe, expect, it } from 'vitest';
import { barsPath, createBarsController } from '../../ui/src/lib/bars-controller';
import { createRequest } from '../../ui/src/lib/request';
import { B, BARS_DOC, plainPending } from './helpers/bars-examples';
import { createFakeApi, type FakeOptions } from './helpers/fake-api';

const T = plainPending('d1');

function setup(over: Partial<FakeOptions> = {}) {
  const fake = createFakeApi({ trades: [T, plainPending('d2')], bars: { d1: BARS_DOC }, ...over });
  const c = createBarsController({ request: createRequest(fake.api) });
  return { fake, c };
}

describe('足の読み出し', () => {
  it('200: GET /api/trades/{id}/bars?timeframe=4h を 1 回読み、検査した足を持つ', async () => {
    const { fake, c } = setup();
    const seen: string[] = [];
    c.subscribe((s) => seen.push(s.phase));
    await c.load('d1');
    const s = c.getState();
    expect(s.phase).toBe('ready');
    if (s.phase !== 'ready') return;
    expect(s.id).toBe('d1');
    expect(s.data.bars).toEqual(B);
    expect(seen).toEqual(['idle', 'loading', 'ready']);
    expect(fake.calls.map((x) => `${x.method} ${x.path}`)).toEqual([
      'GET /api/trades/d1/bars?timeframe=4h',
    ]);
    expect(barsPath('a/b')).toBe('/api/trades/a%2Fb/bars?timeframe=4h');
  });

  const failures: readonly [string, Partial<FakeOptions>, string][] = [
    ['404（要約はあるが足が無い）', {}, 'd2'],
    ['409（知らない版）', { fail: { 'GET /api/trades/bars': 409 } }, 'd1'],
    ['503', { fail: { 'GET /api/trades/bars': 503 } }, 'd1'],
    ['通信の失敗', { fail: { 'GET /api/trades/bars': 'throw' } }, 'd1'],
    ['ログイン切れ（401）', { fail: { 'GET /api/trades/bars': 401 } }, 'd1'],
    ['形の誤り', { bars: { d1: { ...BARS_DOC, bars: [] } } }, 'd1'],
  ];
  it.each(failures)('%s は failed（1 行で知らせるだけ）', async (_n, over, id) => {
    const { c } = setup(over);
    await c.load(id);
    expect(c.getState()).toEqual({ phase: 'failed', id });
  });

  it('前の要求の答えは捨てる（別の取引を読み始めた・dispose の後）', async () => {
    const { fake, c } = setup({ bars: { d1: BARS_DOC, d2: BARS_DOC } });
    fake.hold();
    const first = c.load('d1');
    const second = c.load('d2');
    fake.release();
    await Promise.all([first, second]);
    const s = c.getState();
    expect(s.phase === 'ready' && s.id).toBe('d2');

    const other = setup();
    other.fake.hold();
    const p = other.c.load('d1');
    other.c.dispose();
    other.fake.release();
    await p;
    expect(other.c.getState().phase).toBe('loading');
  });

  it('PUT など書く要求は送らない（読み出しだけ）', async () => {
    const { fake, c } = setup();
    await c.load('d1');
    expect(fake.calls.filter((x) => x.method !== 'GET')).toEqual([]);
  });
});
