// AI チャットの応答（SSE）の読み取り（Issue #303 の AC-3）。値はすべて架空
import { describe, expect, it } from 'vitest';
import {
  type ChatEvent,
  parseSse,
  readChatStream,
  toChatEvent,
} from '../../ui/src/lib/chat-stream';

const ev = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

function streamOf(
  chunks: readonly (string | Uint8Array)[],
  tail?: 'error',
): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const queue = [...chunks];
  // 塊を 1 つずつ渡し、渡し終えたら閉じる（error なら次の読みで切断）
  return new ReadableStream<Uint8Array>({
    pull(ctl) {
      const c = queue.shift();
      if (c !== undefined) ctl.enqueue(typeof c === 'string' ? enc.encode(c) : c);
      else if (tail === 'error') ctl.error(new TypeError('切断'));
      else ctl.close();
    },
  });
}

async function readAll(s: ReadableStream<Uint8Array>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  await readChatStream(s, (e) => out.push(e));
  return out;
}

describe('parseSse', () => {
  it('空行で区切り、残りを次の塊へ持ち越す', () => {
    const a = parseSse('event: text\ndata: {"text":"あ"}\n\nevent: te');
    expect(a.messages).toEqual([{ event: 'text', data: '{"text":"あ"}' }]);
    expect(a.rest).toBe('event: te');
    const b = parseSse(`${a.rest}xt\ndata: {"text":"い"}\n\n`);
    expect(b.messages).toEqual([{ event: 'text', data: '{"text":"い"}' }]);
    expect(b.rest).toBe('');
  });

  it('CRLF・CR を寄せ、末尾の CR は次の塊の LF と組にする', () => {
    const a = parseSse('event: accepted\r\ndata: {}\r\n\r');
    expect(a.messages).toEqual([]);
    const b = parseSse(`${a.rest}\n`);
    expect(b.messages).toEqual([{ event: 'accepted', data: '{}' }]);
  });

  it('注釈の行・data の無い事象を捨て、複数行の data は改行でつなぐ', () => {
    const r = parseSse(': ping\n\nevent: x\n\ndata: a\ndata: b\n\n');
    expect(r.messages).toEqual([{ event: 'message', data: 'a\nb' }]);
  });
});

describe('toChatEvent', () => {
  it('事象の形を読む（考える過程は done の content にだけ入る）', () => {
    expect(toChatEvent({ event: 'accepted', data: '{"counted":true}' })).toEqual({
      type: 'accepted',
      counted: true,
    });
    expect(toChatEvent({ event: 'progress', data: '{"phase":"thinking"}' })).toEqual({
      type: 'progress',
      phase: 'thinking',
    });
    expect(
      toChatEvent({
        event: 'done',
        data: JSON.stringify({
          stop_reason: 'end_turn',
          content: [
            { type: 'thinking', thinking: '…', signature: 'sig' },
            { type: 'text', text: '答え' },
            { type: 'unknown', x: 1 },
          ],
        }),
      }),
    ).toEqual({
      type: 'done',
      stopReason: 'end_turn',
      content: [
        { type: 'thinking', thinking: '…', signature: 'sig' },
        { type: 'text', text: '答え' },
      ],
    });
    expect(toChatEvent({ event: 'error', data: '{"code":"timeout"}' })).toEqual({
      type: 'error',
      code: 'timeout',
    });
  });

  it('形の違う事象は null', () => {
    expect(toChatEvent({ event: 'text', data: 'not json' })).toBeNull();
    expect(toChatEvent({ event: 'text', data: '{"text":1}' })).toBeNull();
    expect(toChatEvent({ event: 'progress', data: '{"phase":"x"}' })).toBeNull();
    expect(toChatEvent({ event: 'done', data: '{"content":"x"}' })).toBeNull();
    expect(toChatEvent({ event: 'other', data: '{}' })).toBeNull();
  });
});

describe('readChatStream', () => {
  const whole =
    ev('accepted', { counted: true }) +
    ev('progress', { phase: 'writing' }) +
    ev('text', { text: 'LC は' }) +
    ev('text', { text: '崩れの条件です' }) +
    ev('done', {
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'LC は崩れの条件です' }],
    });

  it('塊の途中で区切りが切れても、届いた順に事象を渡す（例 #3）', async () => {
    const want = await readAll(streamOf([whole]));
    expect(want.map((e) => e.type)).toEqual(['accepted', 'progress', 'text', 'text', 'done']);
    // 1 バイトずつ（多バイトの文字が塊の境目で割れる）
    const bytes = new TextEncoder().encode(whole);
    const ones = [...bytes].map((b) => new Uint8Array([b]));
    expect(await readAll(streamOf(ones))).toEqual(want);
    // 7 バイトずつ
    const sevens: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += 7) sevens.push(bytes.slice(i, i + 7));
    expect(await readAll(streamOf(sevens))).toEqual(want);
  });

  it('done も error も無く終わった・途中で読めなくなったら最後に incomplete', async () => {
    const a = await readAll(
      streamOf([ev('accepted', { counted: true }), ev('text', { text: 'あ' })]),
    );
    expect(a.at(-1)).toEqual({ type: 'incomplete' });
    const b = await readAll(streamOf([ev('text', { text: 'あ' })], 'error'));
    expect(b.map((e) => e.type)).toEqual(['text', 'incomplete']);
    // 区切りの来ていない最後の事象は捨てる
    const c = await readAll(streamOf(['event: done\ndata: {"content":[]}']));
    expect(c).toEqual([{ type: 'incomplete' }]);
  });

  it('末尾に CR だけが残る終わり方（N6）: done の後なら incomplete を足さず、区切りの来ていない事象は捨てる', async () => {
    const done = ev('done', { stop_reason: 'end_turn', content: [] });
    const a = await readAll(streamOf([`${done}\r`]));
    expect(a.map((e) => e.type)).toEqual(['done']);
    const b = await readAll(
      streamOf([ev('text', { text: 'あ' }), 'event: done\r\ndata: {"content":[]}\r']),
    );
    expect(b.map((e) => e.type)).toEqual(['text', 'incomplete']);
  });

  it('done の content の境界: 空・知らない block だけは空の content', async () => {
    const r = await readAll(
      streamOf([ev('done', { stop_reason: 'refusal', content: [{ type: 'image' }, 'x', null] })]),
    );
    expect(r).toEqual([{ type: 'done', stopReason: 'refusal', content: [] }]);
  });

  it('error の後の事象は渡さない', async () => {
    const r = await readAll(
      streamOf([ev('error', { code: 'timeout' }) + ev('text', { text: 'x' })]),
    );
    expect(r).toEqual([{ type: 'error', code: 'timeout' }]);
  });

  it('止めたら incomplete を足さずに AbortError を投げる', async () => {
    const ctl = new AbortController();
    const s = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(ev('accepted', { counted: true })));
        ctl.signal.addEventListener('abort', () =>
          c.error(Object.assign(new Error('x'), { name: 'AbortError' })),
        );
      },
    });
    const out: ChatEvent[] = [];
    const p = readChatStream(s, (e) => out.push(e), ctl.signal);
    await new Promise((ok) => setTimeout(ok, 0));
    ctl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(out.map((e) => e.type)).toEqual(['accepted']);
  });
});
