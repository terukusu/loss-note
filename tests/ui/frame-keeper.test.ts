// 消えていく短い時間足を裏で保存する列（#507・C161）。時計は仮想・値はすべて架空
import { describe, expect, it } from 'vitest';
import { createFrameKeeper, KEEP_GAP_MS, KEEP_TRIES } from '../../ui/src/lib/frame-keeper';

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

function setup(reply: (id: string, n: number) => number | boolean = () => false) {
  const sent: string[] = [];
  let timer: (() => void) | null = null;
  let busy = false;
  const hidden = new Set<string>();
  const keeper = createFrameKeeper({
    api: async (path, init) => {
      expect(init?.method).toBe('PUT');
      const id = /^\/api\/trades\/([^/]+)\/bars-keep$/.exec(path)?.[1] ?? '?';
      sent.push(id);
      const r = reply(id, sent.filter((x) => x === id).length);
      return typeof r === 'number'
        ? new Response('{}', { status: r })
        : new Response(JSON.stringify({ more: r }), { status: 200 });
    },
    busy: () => busy,
    hidden: () => hidden,
    setTimer: (fn, ms) => {
      expect(ms).toBe(KEEP_GAP_MS);
      timer = fn;
    },
  });
  return {
    keeper,
    sent,
    hidden,
    setBusy: (b: boolean) => {
      busy = b;
    },
    step: async () => {
      const t = timer;
      timer = null;
      t?.();
      await flush();
    },
    waiting: () => timer !== null,
  };
}

describe('frame-keeper', () => {
  it('間を空けて 1 件ずつ・同じ取引は 1 回だけ', async () => {
    const t = setup();
    t.keeper.add('a');
    t.keeper.add('b');
    t.keeper.add('a');
    expect(t.sent).toEqual([]);
    await t.step();
    expect(t.sent).toEqual(['a']);
    await t.step();
    expect(t.sent).toEqual(['a', 'b']);
    expect(t.waiting()).toBe(false);
    t.keeper.add('c');
    await t.step();
    expect(t.sent).toEqual(['a', 'b', 'c']);
  });
  it('チャートを作る列が動いている間は送らない', async () => {
    const t = setup();
    t.setBusy(true);
    t.keeper.add('a');
    await t.step();
    await t.step();
    expect(t.sent).toEqual([]);
    t.setBusy(false);
    await t.step();
    expect(t.sent).toEqual(['a']);
  });
  it('続きがあれば同じ取引を上限まで・失敗した取引はあきらめて次へ', async () => {
    const t = setup((id) => (id === 'a' ? true : id === 'b' ? 500 : false));
    for (const id of ['a', 'b', 'c']) t.keeper.add(id);
    for (let i = 0; i < KEEP_TRIES + 2; i++) await t.step();
    expect(t.sent).toEqual([...Array(KEEP_TRIES).fill('a'), 'b', 'c']);
  });
  it('使えないアカウント・ログアウトで空になる。消した印の取引は送らない', async () => {
    const t = setup(() => 403);
    t.keeper.add('a');
    t.keeper.add('b');
    await t.step();
    expect(t.waiting()).toBe(false);
    const u = setup();
    u.keeper.add('a');
    u.keeper.reset();
    await u.step();
    expect(u.sent).toEqual([]);
    u.hidden.add('b');
    u.keeper.add('b');
    await u.step();
    expect(u.sent).toEqual([]);
  });
});
