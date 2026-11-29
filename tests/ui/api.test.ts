// C-7 /api の窓口（Issue #3 の例の表 L5・L6・R5）。偽のトークン取得と偽の fetch を差す
import { describe, expect, it } from 'vitest';
import { apiFetch, NotSignedIn } from '../../ui/src/lib/api';

interface Call {
  url: string;
  headers: Headers;
  method: string | undefined;
}

function fakeFetch() {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: new Headers(init?.headers), method: init?.method });
    return new Response('{"status":"ok"}', { status: 200 });
  };
  return { calls, fetch };
}

describe('apiFetch', () => {
  it('L5: ログイン中は Authorization: Bearer <ID トークン> を付ける', async () => {
    const f = fakeFetch();
    const res = await apiFetch(
      '/api/trades',
      { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      { getIdToken: async () => 'synthetic-id-token', fetch: f.fetch },
    );
    expect(res.status).toBe(200);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]?.url).toBe('/api/trades');
    expect(f.calls[0]?.method).toBe('POST');
    expect(f.calls[0]?.headers.get('Authorization')).toBe('Bearer synthetic-id-token');
    expect(f.calls[0]?.headers.get('Content-Type')).toBe('application/json');
  });

  it('L5: 呼び出し側が渡した Authorization は使わず、ログイン中のトークンで上書きする', async () => {
    const f = fakeFetch();
    await apiFetch(
      '/api/x',
      { headers: { Authorization: 'Bearer other' } },
      { getIdToken: async () => 't1', fetch: f.fetch },
    );
    expect(f.calls[0]?.headers.get('Authorization')).toBe('Bearer t1');
  });

  it('正規化したパスで送る（/api/a/../b → /api/b、クエリは残す）', async () => {
    const f = fakeFetch();
    await apiFetch('/api/a/./../b?x=1', {}, { getIdToken: async () => 't', fetch: f.fetch });
    expect(f.calls[0]?.url).toBe('/api/b?x=1');
  });

  it('L6: ログインしていない（トークンが無い）なら、要求を送らずに NotSignedIn を投げる', async () => {
    const f = fakeFetch();
    await expect(
      apiFetch('/api/trades', {}, { getIdToken: async () => null, fetch: f.fetch }),
    ).rejects.toBeInstanceOf(NotSignedIn);
    expect(f.calls).toHaveLength(0);
  });

  it.each([
    'https://evil.example/api/x',
    '//evil.example/api/x',
    '/apix',
    'api/x',
    '/other',
    '/api/../x',
    '/\\evil.example/api',
    '/api/%2e%2e/x',
    '/api/.%2E/x',
    '/api/%2E./x',
    '/api/.\t./x',
    '/api/\n../x',
    '/api/..%2fx',
    '/api%2f../x',
  ])('同一オリジンの /api/ 以外（%s）にはトークンを出さない（送らずに投げる）', async (path) => {
    const f = fakeFetch();
    let tokenAsked = false;
    await expect(
      apiFetch(
        path,
        {},
        {
          getIdToken: async () => {
            tokenAsked = true;
            return 't';
          },
          fetch: f.fetch,
        },
      ),
    ).rejects.toBeInstanceOf(TypeError);
    expect(f.calls).toHaveLength(0);
    expect(tokenAsked).toBe(false);
  });
});

describe('apiFetch の 403（使えないアカウント。#43 AC-7）', () => {
  function statusFetch(status: number) {
    let bodyRead = false;
    const fetch = async () => {
      const res = new Response(status === 204 ? null : '{"error":"forbidden"}', { status });
      const json = res.json.bind(res);
      res.json = () => {
        bodyRead = true;
        return json();
      };
      return res;
    };
    return { fetch, bodyRead: () => bodyRead };
  }

  it('403 なら onForbidden を 1 回呼び、応答はそのまま返す（本文は読まない）', async () => {
    let n = 0;
    const f = statusFetch(403);
    const res = await apiFetch(
      '/api/trades',
      {},
      { getIdToken: async () => 't', fetch: f.fetch, onForbidden: () => n++ },
    );
    expect(res.status).toBe(403);
    expect(n).toBe(1);
    expect(f.bodyRead()).toBe(false);
  });

  it.each([200, 201, 204, 400, 401, 404, 500, 503])('%i では onForbidden を呼ばない', async (s) => {
    let n = 0;
    const f = statusFetch(s);
    await apiFetch(
      '/api/trades',
      {},
      { getIdToken: async () => 't', fetch: f.fetch, onForbidden: () => n++ },
    );
    expect(n).toBe(0);
  });

  it('会話の同意が無い 403（consent_required。#303）では onForbidden を呼ばず、本文は呼ぶ側が読める', async () => {
    let n = 0;
    const fetch = async () => new Response('{"error":"consent_required"}', { status: 403 });
    const res = await apiFetch(
      '/api/chat',
      { method: 'POST' },
      { getIdToken: async () => 't', fetch, onForbidden: () => n++ },
    );
    expect(n).toBe(0);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'consent_required' });
  });

  it.each([
    ['forbidden', '{"error":"forbidden"}'],
    ['本文が JSON でない', 'not json'],
    ['本文が空', ''],
    ['error が別の符号', '{"error":"consent"}'],
  ])('403 の本文が %s なら onForbidden を呼ぶ（#303 の後も今のまま）', async (_n, raw) => {
    let n = 0;
    const fetch = async () => new Response(raw, { status: 403 });
    await apiFetch('/api/chat', {}, { getIdToken: async () => 't', fetch, onForbidden: () => n++ });
    expect(n).toBe(1);
  });

  it('onForbidden が無くても 403 を返せる（今の呼び出し側のまま）', async () => {
    const f = statusFetch(403);
    const res = await apiFetch('/api/x', {}, { getIdToken: async () => 't', fetch: f.fetch });
    expect(res.status).toBe(403);
  });
});
