// 気づきの画面の通信と状態（Issue #86 の AC-1 の画面の側・AC-7・E9）。偽の /api/notes（記憶の中）で通す。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { NoteRecord } from '../../ui/src/lib/notes';
import { createNotesController, type NotesState } from '../../ui/src/lib/notes-controller';
import { AUTH_EXPIRED } from '../../ui/src/lib/request';

const NOW = Date.UTC(2026, 10, 25, 3, 0);

function fakeNotesApi(init: NoteRecord[] = [], existing = new Set(['t1', 't2'])) {
  let notes = [...init];
  let seq = 0;
  let clock = 100;
  const calls: string[] = [];
  const fail = new Map<string, number>();
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const api = async (path: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    const key = `${method} ${path.replace(/\/[A-Za-z0-9]+$/, (m) => (path === '/api/notes' ? m : '/:id'))}`;
    calls.push(`${method} ${path}`);
    const f = fail.get(key);
    if (f !== undefined) return new Response(null, { status: f });
    if (method === 'GET' && path === '/api/notes') {
      const ids = new Set(notes.flatMap((n) => n.tradeIds));
      return json(200, {
        items: notes,
        trades: [...ids].filter((i) => existing.has(i)).map((id) => ({ id })),
        truncated: false,
      });
    }
    const body = init?.body ? (JSON.parse(String(init.body)) as Omit<NoteRecord, 'id'>) : null;
    if (body?.tradeIds.some((t) => !existing.has(t))) return new Response(null, { status: 404 });
    if (method === 'POST') {
      clock += 1;
      const n = {
        ...(body as object),
        id: `n${++seq}`,
        createdAt: clock,
        updatedAt: clock,
      } as NoteRecord;
      notes.push(n);
      return json(201, n);
    }
    const id = path.split('/').pop() ?? '';
    const prev = notes.find((n) => n.id === id);
    if (!prev) return new Response(null, { status: 404 });
    if (method === 'PUT') {
      clock += 1;
      const n = { ...prev, ...(body as object), updatedAt: clock } as NoteRecord;
      notes = notes.map((x) => (x.id === id ? n : x));
      return json(200, n);
    }
    notes = notes.filter((x) => x.id !== id);
    return new Response(null, { status: 204 });
  };
  return { api, calls, fail, notes: () => notes };
}

const ready = (s: NotesState) => {
  if (s.phase !== 'ready') throw new Error(s.phase);
  return s;
};
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('notes-controller', () => {
  it('書く → 一覧の先頭・直す・消して ［元に戻す］ で同じ本文（E1・E9・AC-7）', async () => {
    const f = fakeNotesApi();
    const c = createNotesController({ api: f.api, now: () => NOW });
    await c.load();
    expect(ready(c.getState()).notes).toEqual([]);
    c.openNew(['t1']);
    expect(ready(c.getState()).sheet?.draft.tradeIds).toEqual(['t1']);
    c.edit({ text: '  押し目買いは上位足の向きだけ  ', date: '2026-11-20' });
    c.toggleTrade('t2');
    expect(c.dirty()).toBe(true);
    expect(await c.save()).toBe(true);
    await flush();
    let s = ready(c.getState());
    expect(s.sheet).toBeNull();
    expect(s.notes.map((n) => [n.date, n.text, n.tradeIds])).toEqual([
      ['2026-11-20', '押し目買いは上位足の向きだけ', ['t1', 't2']],
    ]);
    const id = s.notes[0]?.id ?? '';
    // 直す
    c.openEdit(id);
    c.edit({ text: '直した' });
    expect(await c.save()).toBe(true);
    expect(ready(c.getState()).notes[0]?.text).toBe('直した');
    // 消す → 元に戻す
    c.openEdit(id);
    expect(await c.remove()).toBe(true);
    s = ready(c.getState());
    expect(s.notes).toEqual([]);
    expect(s.removed?.body).toEqual({ date: '2026-11-20', text: '直した', tradeIds: ['t1', 't2'] });
    expect(await c.undo()).toBe(true);
    await flush();
    s = ready(c.getState());
    expect(s.removed).toBeNull();
    expect(s.notes.map((n) => [n.date, n.text, n.tradeIds])).toEqual([
      ['2026-11-20', '直した', ['t1', 't2']],
    ]);
    expect(s.notes[0]?.id).not.toBe(id);
  });

  it('足りない欄は送らずに誤りを出す（E4）', async () => {
    const f = fakeNotesApi();
    const c = createNotesController({ api: f.api, now: () => NOW });
    await c.load();
    c.openNew();
    expect(await c.save()).toBe(false);
    expect(ready(c.getState()).sheet?.attempted).toBe(true);
    expect(f.calls.filter((x) => x.startsWith('POST'))).toEqual([]);
  });

  it('消えた取引は直すときに外し、戻すときも外す（E8）', async () => {
    const f = fakeNotesApi(
      [
        {
          id: 'a1',
          date: '2026-11-20',
          text: 'x',
          tradeIds: ['t1', 'gone'],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      new Set(['t1']),
    );
    const c = createNotesController({ api: f.api, now: () => NOW });
    await c.load();
    c.openEdit('a1');
    expect(ready(c.getState()).sheet?.draft.tradeIds).toEqual(['t1']);
    expect(ready(c.getState()).sheet?.dropped).toBe(1);
    expect(await c.remove()).toBe(true);
    expect(ready(c.getState()).removed?.body.tradeIds).toEqual(['t1']);
  });

  it('失敗: 404 は見つからない文・ログイン切れは決まった文・戻せなければ印', async () => {
    const f = fakeNotesApi();
    const c = createNotesController({ api: f.api, now: () => NOW });
    await c.load();
    c.openNew(['nope']);
    c.edit({ text: 'x' });
    expect(await c.save()).toBe(false);
    expect(ready(c.getState()).sheet?.error).toContain('見つかりませんでした');
    c.close();
    f.fail.set('POST /api/notes', 401);
    c.openNew();
    c.edit({ text: 'x' });
    expect(await c.save()).toBe(false);
    expect(ready(c.getState()).sheet?.error).toBe(AUTH_EXPIRED);
    f.fail.delete('POST /api/notes');
    expect(await c.save()).toBe(true);
    const id = ready(c.getState()).notes[0]?.id ?? '';
    c.openEdit(id);
    await c.remove();
    f.fail.set('POST /api/notes', 503);
    expect(await c.undo()).toBe(false);
    expect(ready(c.getState()).removed?.failed).toBe(true);
  });

  it('読めなければ failed', async () => {
    const f = fakeNotesApi();
    f.fail.set('GET /api/notes', 500);
    const c = createNotesController({ api: f.api, now: () => NOW });
    await c.load();
    expect(c.getState().phase).toBe('failed');
  });
});
