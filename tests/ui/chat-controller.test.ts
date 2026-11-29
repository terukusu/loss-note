// AI チャットの通信と状態（Issue #303 の AC-2〜AC-6・AC-8）。偽の API（helpers/fake-api.ts）で、実際の AI は呼ばない。
// 値はすべて架空
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NotSignedIn } from '../../ui/src/lib/api';
import { FAILURE_TEXT } from '../../ui/src/lib/chat';
import {
  type ChatController,
  type ChatState,
  createChatController,
} from '../../ui/src/lib/chat-controller';
import type { ApiFn } from '../../ui/src/lib/request';
import { CHAT_TRADES } from './helpers/chat-tool-examples';
import { type ChatScript, createFakeApi, type FakeApi } from './helpers/fake-api';
import { INSTRUMENTS as GROUP_INSTRUMENTS, h2, MON } from './helpers/group-examples';
import { REVIEW_NOW } from './helpers/review-examples';
import { INSTRUMENTS } from './helpers/trade-examples';

const flush = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise((ok) => setTimeout(ok, 0));
};

/** 偽の時計（時間の上限を手で進める） */
function fakeTimers() {
  const timers = new Map<number, () => void>();
  let id = 0;
  return {
    setTimer: (fn: () => void) => {
      id += 1;
      timers.set(id, fn);
      return id;
    },
    clearTimer: (t: unknown) => {
      timers.delete(t as number);
    },
    fireAll: () => {
      for (const [k, fn] of [...timers]) {
        timers.delete(k);
        fn();
      }
    },
  };
}

function setup(opts: { consented?: boolean; chats?: ChatScript[]; api?: ApiFn } = {}) {
  const fake = createFakeApi({ chatConsented: opts.consented ?? true, chats: opts.chats ?? [] });
  const timers = fakeTimers();
  const c = createChatController({
    api: opts.api ?? fake.api,
    now: () => 1_800_000_000_000,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  const seen: ChatState[] = [];
  c.subscribe((s) => seen.push(s));
  return { fake, c, timers, seen };
}

async function opened(c: ChatController) {
  c.open();
  await flush();
}

const SCREEN = { screen: 'home' } as const;

describe('同意（AC-2・例 #1・#2）', () => {
  it('同意が無ければ同意の段、同意の入口へ版 3 を送ってから会話の段。同意の前に会話の要求 0 件', async () => {
    const { fake, c } = setup({ consented: false });
    await opened(c);
    expect(c.getState().consent).toBe('needed');
    expect(c.send('LC とは', SCREEN)).toBeNull();
    expect(fake.chatBodies).toHaveLength(0);
    await c.agree();
    expect(fake.chatConsented()).toBe(true);
    expect(c.getState().consent).toBe('granted');
  });

  it('同意が済んでいれば会話の段。読めなければ失敗の文で、もう一度読める', async () => {
    const { c } = setup();
    await opened(c);
    expect(c.getState().consent).toBe('granted');
    let fail = true;
    const fake2 = createFakeApi({ chatConsented: true });
    const c2 = createChatController({
      api: async (p, i) => {
        if (fail && p === '/api/chat/consent') throw new TypeError('x');
        return fake2.api(p, i);
      },
    });
    await opened(c2);
    expect(c2.getState().consent).toBe('failed');
    expect(c2.getState().consentError).not.toBeNull();
    fail = false;
    await c2.reloadConsent();
    expect(c2.getState().consent).toBe('granted');
  });

  it('同意の保存に失敗したら同意の段のまま文を出す', async () => {
    const fake = createFakeApi({ chatConsented: false });
    const c = createChatController({
      api: async (p, i) =>
        p === '/api/chat/consent' && i?.method === 'PUT'
          ? new Response('{}', { status: 503 })
          : fake.api(p, i),
    });
    await opened(c);
    await c.agree();
    expect(c.getState().consent).toBe('needed');
    expect(c.getState().consentError).toContain('保存できませんでした');
  });
});

describe('送る（AC-3・例 #3）', () => {
  it('text を届いた順につなげ、done の content を AI の発言として履歴に足し、終わりに 1 回だけ読み上げる', async () => {
    const { fake, c, seen } = setup({
      chats: [
        {
          events: [
            ['accepted', { counted: true }],
            ['progress', { phase: 'thinking' }],
            ['progress', { phase: 'writing' }],
            ['text', { text: 'LC は' }],
            ['text', { text: '崩れの条件です' }],
            [
              'done',
              {
                stop_reason: 'end_turn',
                content: [
                  { type: 'thinking', thinking: '考え', signature: 'sig' },
                  { type: 'text', text: 'LC は崩れの条件です' },
                ],
              },
            ],
          ],
          chunk: 5,
        },
      ],
    });
    await opened(c);
    c.setDraft('LC とは何ですか');
    expect(c.send('LC とは何ですか', SCREEN)).toBeNull();
    expect(c.getState().draft).toBe('');
    expect(c.getState().turn?.phase).toBe('sending');
    await flush();
    const s = c.getState();
    expect(s.turn).toBeNull();
    expect(s.entries.map((e) => [e.message.role, e.text])).toEqual([
      ['user', 'LC とは何ですか'],
      ['assistant', 'LC は崩れの条件です'],
    ]);
    // done の content のまま持つ（考える過程の block を含む）
    expect(s.entries[1]?.message.content).toHaveLength(2);
    // 流れの途中の文が伸びる
    const partials = seen.flatMap((x) => (x.turn ? [x.turn.partial] : []));
    expect(partials).toContain('LC は');
    expect(partials.at(-1)).toBe('LC は崩れの条件です');
    // 読み上げは終わりの 1 回だけ（流れの途中では替わらない）
    const announces = [...new Set(seen.map((x) => x.announce?.seq))].filter((x) => x !== undefined);
    expect(announces).toHaveLength(1);
    expect(s.announce?.text).toBe('AI の答え: LC は崩れの条件です');
    // 要求は文脈つき
    expect(fake.chatBodies[0]).toEqual({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'LC とは何ですか' }] }],
      context: { screen: 'home' },
    });
  });

  it('2 往復目の要求は 1 往復目の AI の発言の考える過程を落とす（AC-8・例 #12）', async () => {
    const { fake, c } = setup({
      chats: [
        {
          events: [
            ['accepted', { counted: true }],
            [
              'done',
              {
                stop_reason: 'end_turn',
                content: [
                  { type: 'thinking', thinking: '考え', signature: 'sig' },
                  { type: 'text', text: '一つ目' },
                ],
              },
            ],
          ],
        },
      ],
    });
    await opened(c);
    c.send('一', { screen: 'trade', tradeId: 'tr-001' });
    await flush();
    c.send('二', { screen: 'trade', tradeId: 'tr-001' });
    await flush();
    expect(fake.chatBodies[1]).toEqual({
      messages: [
        { role: 'user', content: [{ type: 'text', text: '一' }] },
        { role: 'assistant', content: [{ type: 'text', text: '一つ目' }] },
        { role: 'user', content: [{ type: 'text', text: '二' }] },
      ],
      context: { screen: 'trade', tradeId: 'tr-001' },
    });
    expect(c.getState().entries).toHaveLength(4);
  });

  it('送っている間は重ねて送らない・送れない文は理由を返して送らない', async () => {
    const { fake, c } = setup({
      chats: [{ events: [['accepted', { counted: true }]], hang: true }],
    });
    await opened(c);
    c.send('一', SCREEN);
    expect(c.send('二', SCREEN)).toBeNull();
    await flush();
    expect(fake.chatBodies).toHaveLength(1);
    c.stop();
    await flush();
    expect(c.send('  ', SCREEN)).toEqual({ kind: 'empty' });
    expect(fake.chatBodies).toHaveLength(1);
  });
});

describe('失敗（AC-4・例 #4・#5・#7）', () => {
  const cases: [string, ChatScript | 'auth' | 'timer', keyof typeof FAILURE_TEXT][] = [
    ['429 chat_limited', { status: 429, body: { error: 'chat_limited' } }, 'limited'],
    [
      'SSE の error timeout（途中の文は残す）',
      {
        events: [
          ['accepted', { counted: true }],
          ['text', { text: '途中' }],
          ['error', { code: 'timeout' }],
        ],
      },
      'timeout',
    ],
    ['401（ログイン切れ）', { status: 401, body: { error: 'unauthorized' } }, 'auth'],
    ['ログインしていない', 'auth', 'auth'],
    ['通信の失敗', 'throw', 'network'],
    [
      'done も error も無い終わり',
      {
        events: [
          ['accepted', { counted: true }],
          ['text', { text: '途中' }],
        ],
      },
      'incomplete',
    ],
    ['503', { status: 503, body: { error: 'chat_unavailable' } }, 'unavailable'],
    ['429 chat_busy', { status: 429, body: { error: 'chat_busy' } }, 'busy'],
    ['画面の時間の上限', 'timer', 'timeout'],
    ['SSE でない 200', { events: [], contentType: 'text/html' }, 'other'],
    ['upstream の失敗', { events: [['error', { code: 'upstream_overloaded' }]] }, 'upstream'],
    ['最大出力', { events: [['error', { code: 'max_tokens' }]] }, 'maxTokens'],
  ];
  it.each(cases)(
    '%s: 決まった文・本人の発言は履歴に足さない・もう一度で同じ文を送り直す',
    async (_n, script, want) => {
      const fake = createFakeApi({
        chatConsented: true,
        chats:
          script === 'auth'
            ? []
            : script === 'timer'
              ? [{ events: [['accepted', { counted: true }]], hang: true }]
              : [script],
      });
      const timers = fakeTimers();
      let signedIn = true;
      const c = createChatController({
        api: async (p, i) => {
          if (script === 'auth' && p === '/api/chat' && !signedIn) throw new NotSignedIn();
          return fake.api(p, i);
        },
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
      });
      await opened(c);
      if (script === 'auth') signedIn = false;
      c.send('LC とは', SCREEN);
      await flush();
      if (script === 'timer') {
        timers.fireAll();
        await flush();
      }
      const s = c.getState();
      expect(s.turn).toBeNull();
      expect(s.entries).toEqual([]);
      expect(s.failed).toMatchObject({ text: 'LC とは', failure: want });
      expect(s.announce?.text).toBe(FAILURE_TEXT[want]);
      if (want === 'timeout' && script !== 'timer') expect(s.failed?.partial).toBe('途中');
      // もう一度（ログインの失敗は ［もう一度］ を出さないが、retry は同じ文を送る）
      if (script === 'auth') signedIn = true;
      const before = fake.chatBodies.length;
      c.retry(SCREEN);
      await flush();
      expect(fake.chatBodies.length).toBe(before + 1);
      expect(fake.chatBodies.at(-1)).toMatchObject({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'LC とは' }] }],
      });
      expect(c.getState().entries.map((e) => e.text)).toEqual(['LC とは', 'テストの答え']);
      expect(c.getState().failed).toBeNull();
    },
  );

  it('失敗しても前の履歴は変わらない', async () => {
    const { c } = setup({
      chats: [{ events: [] }, { status: 429, body: { error: 'chat_limited' } }],
    });
    await opened(c);
    c.send('一', SCREEN); // 台本 1: 事象 0 = incomplete
    await flush();
    c.retry(SCREEN); // 台本 2: 429
    await flush();
    expect(c.getState().failed?.failure).toBe('limited');
    c.retry(SCREEN); // 既定の答え
    await flush();
    c.send('二', SCREEN);
    await flush();
    expect(c.getState().entries.map((e) => e.text)).toEqual([
      '一',
      'テストの答え',
      '二',
      'テストの答え',
    ]);
  });

  it('止める（例 #4）: 要求を止め、本人の発言を履歴から外し「止めました」', async () => {
    const { c } = setup({
      chats: [
        {
          events: [
            ['accepted', { counted: true }],
            ['text', { text: '途中' }],
          ],
          hang: true,
        },
      ],
    });
    await opened(c);
    c.send('LC とは', SCREEN);
    await flush();
    expect(c.getState().turn?.partial).toBe('途中');
    c.stop();
    await flush();
    expect(c.getState().entries).toEqual([]);
    expect(c.getState().failed).toEqual({ text: 'LC とは', partial: '途中', failure: 'stopped' });
  });
});

describe('見える文の無い答え（B1）', () => {
  const doneOf = (content: unknown[], stop = 'end_turn'): ChatScript => ({
    events: [
      ['accepted', { counted: true }],
      ['done', { stop_reason: stop, content }],
    ],
  });
  it.each([
    ['content が空', doneOf([])],
    ['文の block が空', doneOf([{ type: 'text', text: '' }])],
    ['文の block が空白だけ', doneOf([{ type: 'text', text: ' \n' }])],
    ['考える過程だけ', doneOf([{ type: 'thinking', thinking: 'x', signature: 's' }])],
    ['refusal で空', doneOf([], 'refusal')],
    ['知らない block だけ', doneOf([{ type: 'image', x: 1 }])],
  ])(
    '%s: 履歴に足さず「答えられませんでした」。次の送信は API の本文の検査に通る',
    async (_n, script) => {
      const { fake, c } = setup({ chats: [script] });
      await opened(c);
      c.send('一', SCREEN);
      await flush();
      expect(c.getState().entries).toEqual([]);
      expect(c.getState().failed?.failure).toBe('noAnswer');
      expect(c.getState().announce?.text).toBe(FAILURE_TEXT.noAnswer);
      c.send('二', SCREEN);
      await flush();
      expect(c.getState().entries.map((e) => e.text)).toEqual(['二', 'テストの答え']);
      expect(fake.chatBodies.at(-1)).toEqual({
        messages: [{ role: 'user', content: [{ type: 'text', text: '二' }] }],
        context: { screen: 'home' },
      });
    },
  );

  it('空白だけの文の block は落として履歴に足す（次の要求の AI の発言は見える文だけ）', async () => {
    const { fake, c } = setup({
      chats: [
        doneOf([
          { type: 'text', text: '' },
          { type: 'text', text: '答え' },
        ]),
      ],
    });
    await opened(c);
    c.send('一', SCREEN);
    await flush();
    c.send('二', SCREEN);
    await flush();
    expect((fake.chatBodies.at(-1) as { messages: unknown[] }).messages[1]).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: '答え' }],
    });
  });
});

describe('400 の言い方（N5）', () => {
  it.each([
    [{ error: 'invalid', issues: [{ field: '', kind: 'tooLarge' }] }, 'tooLarge'],
    [{ error: 'invalid', issues: [{ field: 'context.tradeId', kind: 'invalid' }] }, 'badContext'],
    [{ error: 'invalid', issues: [{ field: 'messages[1].content', kind: 'type' }] }, 'invalid'],
    [{ error: 'invalid' }, 'invalid'],
  ])('%j → %s', async (body, want) => {
    const { c } = setup({ chats: [{ status: 400, body }] });
    await opened(c);
    c.send('一', SCREEN);
    await flush();
    expect(c.getState().failed?.failure).toBe(want);
  });
});

describe('同意なしの 403（AC-5・例 #6）', () => {
  it('会話の要求が 403 consent_required なら同意の段へ戻る', async () => {
    const fake = createFakeApi({ chatConsented: true });
    let consented = true;
    const c = createChatController({
      api: async (p, i) => {
        if (p === '/api/chat' && !consented)
          return new Response('{"error":"consent_required"}', { status: 403 });
        return fake.api(p, i);
      },
    });
    await opened(c);
    consented = false;
    c.send('LC とは', SCREEN);
    await flush();
    expect(c.getState().consent).toBe('needed');
    expect(c.getState().failed?.failure).toBe('consent');
    consented = true;
    await c.agree();
    expect(c.getState().consent).toBe('granted');
    // 同意の後は同じ文を送り直せる
    c.retry(SCREEN);
    await flush();
    expect(c.getState().entries).toHaveLength(2);
  });
});

describe('履歴は記憶の中だけ（AC-6・例 #8・#9）', () => {
  it('新しい会話で空にし、次に送るまで元に戻せる', async () => {
    const { c } = setup();
    await opened(c);
    c.send('一', SCREEN);
    await flush();
    c.newConversation();
    expect(c.getState().entries).toEqual([]);
    expect(c.getState().undo).toHaveLength(2);
    c.undoNew();
    expect(c.getState().entries).toHaveLength(2);
    c.newConversation();
    c.send('二', SCREEN);
    await flush();
    expect(c.getState().undo).toBeNull();
    expect(c.getState().entries.map((e) => e.text)).toEqual(['二', 'テストの答え']);
  });

  it('閉じて開き直しても残り（open は履歴を変えない）、ログアウト（reset）で空・同意も読み直す', async () => {
    const { c } = setup();
    await opened(c);
    c.setDraft('書きかけ');
    c.send('一', SCREEN);
    await flush();
    c.setDraft('書きかけ');
    await opened(c);
    expect(c.getState().entries).toHaveLength(2);
    expect(c.getState().draft).toBe('書きかけ');
    c.reset();
    expect(c.getState().entries).toEqual([]);
    expect(c.getState().draft).toBe('');
    expect(c.getState().consent).toBe('unknown');
  });

  it('ログアウトの後に届いた前の応答は捨てる', async () => {
    const { c } = setup({ chats: [{ events: [['accepted', { counted: true }]], hang: true }] });
    await opened(c);
    c.send('一', SCREEN);
    await flush();
    c.reset();
    await flush();
    expect(c.getState().entries).toEqual([]);
    expect(c.getState().failed).toBeNull();
    expect(c.getState().turn).toBeNull();
  });

  it('会話のソースは端末の保存先に触れない', () => {
    for (const f of [
      'ui/src/lib/chat.ts',
      'ui/src/lib/chat-controller.ts',
      'ui/src/lib/chat-stream.ts',
      'ui/src/lib/chat-text.ts',
      'ui/src/lib/chat-context.ts',
      'ui/src/components/Chat.tsx',
    ]) {
      const src = readFileSync(join(__dirname, '../..', f), 'utf8');
      expect(src, f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
      expect(src, f).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
    }
  });
});

describe('読み込みの印（N4）', () => {
  it('読み込み中に読み直しを頼まれたら、終わった後にもう 1 回読む', async () => {
    const fake = createFakeApi({ chatConsented: true });
    let reads = 0;
    let release: (() => void) | null = null;
    const c = createChatController({
      api: async (p, i) => {
        if (p === '/api/ai-usage') {
          reads += 1;
          if (reads === 1) await new Promise<void>((ok) => (release = ok));
        }
        return fake.api(p, i);
      },
    });
    c.open(); // 1 回目（止めてある）
    await flush();
    c.send('一', SCREEN);
    await flush(); // 答えの後の読み直しは読み込み中なので印だけ
    expect(reads).toBe(1);
    (release as unknown as () => void)();
    await flush();
    expect(reads).toBe(2);
  });

  it('ログアウトの前の読み込みの終わりは、新しい読み込みの印を下ろさない', async () => {
    const fake = createFakeApi({ chatConsented: true });
    let consentReads = 0;
    const gates: (() => void)[] = [];
    const c = createChatController({
      api: async (p, i) => {
        if (p === '/api/chat/consent' && (i?.method ?? 'GET') === 'GET') {
          consentReads += 1;
          await new Promise<void>((ok) => gates.push(ok));
        }
        return fake.api(p, i);
      },
    });
    c.open();
    await flush();
    c.reset();
    c.open();
    await flush();
    expect(consentReads).toBe(2);
    gates[0]?.(); // 前の世代の読み込みが終わる
    await flush();
    void c.reloadConsent(); // 新しい読み込みの途中なので同じ Promise（重ねて送らない）
    await flush();
    expect(consentReads).toBe(2);
    gates[1]?.();
    await flush();
    expect(c.getState().consent).toBe('granted');
  });
});

describe('利用状況（AC-13）', () => {
  it('開いたとき・答えの後に読み直し、上限に届いていれば送らない', async () => {
    let reads = 0;
    let blocked = false;
    const fake: FakeApi = createFakeApi({ chatConsented: true });
    const c = createChatController({
      api: async (p, i) => {
        if (p === '/api/ai-usage') {
          reads += 1;
          return new Response(
            JSON.stringify({
              today: { date: '2026-11-18', count: 0, microUsd: 0 },
              month: { month: '2026-11', count: 0, microUsd: 0 },
              limits: { count: 30, userMicroUsd: 3_000_000, dailyMicroUsd: 5_000_000 },
              bypass: false,
              blocked: { count: false, microUsd: false },
              chat: { today: blocked ? 50 : 1, month: 1, limit: 50, blocked },
            }),
            { status: 200 },
          );
        }
        return fake.api(p, i);
      },
    });
    await opened(c);
    expect(reads).toBe(1);
    expect(c.getState().usage?.chat?.today).toBe(1);
    blocked = true;
    c.send('一', SCREEN);
    await flush();
    expect(reads).toBe(2);
    expect(c.send('二', SCREEN)).toEqual({ kind: 'limit' });
    expect(fake.chatBodies).toHaveLength(1);
  });
});

// ── 読むだけの道具（Issue #305 の AC-1・AC-4・AC-7・AC-8）──

const toolUse = (id: string, name: string, input: unknown): ChatScript => ({
  events: [
    ['accepted', { counted: true }],
    ['done', { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] }],
  ],
});
const answer = (text: string): ChatScript => ({
  events: [
    ['accepted', { counted: false }],
    ['text', { text }],
    ['done', { stop_reason: 'end_turn', content: [{ type: 'text', text }] }],
  ],
});

function toolSetup(chats: ChatScript[], consented = true) {
  const fake = createFakeApi({
    chatConsented: consented,
    chats,
    trades: CHAT_TRADES,
    instruments: INSTRUMENTS,
  });
  const seen: string[] = [];
  const api: ApiFn = (p, i) => {
    seen.push(`${(i?.method ?? 'GET').toUpperCase()} ${p.split('?')[0]}`);
    return fake.api(p, i);
  };
  const c = createChatController({ api, now: () => REVIEW_NOW });
  return { fake, c, seen };
}

type Body = {
  messages: { role: string; content: { type: string; [k: string]: unknown }[] }[];
  context?: Record<string, unknown>;
};

describe('読むだけの道具（#305）', () => {
  it('道具を呼んだら画面が実行して続きを送り、答えの札と照らす元を持つ（AC-8）。読むのは GET だけ（AC-1）', async () => {
    const { fake, c, seen } = toolSetup([
      toolUse('toolu_1', 'find_trades', { period: '7d', breach: 'lcWidened' }),
      answer('広げた取引は [[trade:c3]] で −2.4R です'),
    ]);
    await opened(c);
    c.send('広げた取引は？', SCREEN);
    await flush(60);
    const bodies = fake.chatBodies as Body[];
    expect(bodies).toHaveLength(2);
    const last = bodies[1]?.messages ?? [];
    expect(last.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    const result = last[2]?.content[0];
    expect(result).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_1' });
    expect(JSON.parse(String(result?.content)).trades.map((t: { id: string }) => t.id)).toEqual([
      'c7',
      'c3',
    ]);
    const s = c.getState();
    expect(s.entries.filter((e) => !e.hidden).map((e) => e.text)).toEqual([
      '広げた取引は？',
      '広げた取引は [[trade:c3]] で −2.4R です',
    ]);
    expect(s.entries.filter((e) => e.hidden)).toHaveLength(2);
    const ai = s.entries.at(-1);
    expect(ai?.refs?.map((r) => r.id)).toEqual(['c7', 'c3']);
    expect(ai?.facts).toHaveLength(1);
    expect(seen.filter((x) => !x.startsWith('POST /api/chat') && !x.startsWith('GET'))).toEqual([]);
    // 次の発言は道具の往復ごと送る（API の本文の検査に通る）
    c.send('ありがとう', SCREEN);
    await flush(30);
    expect((fake.chatBodies as Body[])[2]?.messages).toHaveLength(5);
  });

  it('取引の画面は trade_detail を先に計算して新しい発言の文脈に入れる（AC-4・例 #1）', async () => {
    const { fake, c } = toolSetup([answer('B 悪い損失です')]);
    await opened(c);
    const ctx = {
      screen: 'trade',
      tradeId: 'c3',
      today: '2026-11-19',
      precompute: { name: 'trade_detail', input: { trade_id: 'c3' } },
    } as const;
    c.send('この取引の判定は？', ctx);
    await flush(40);
    const b = (fake.chatBodies as Body[])[0];
    expect(Object.keys(b?.context ?? {}).sort()).toEqual([
      'precomputed',
      'screen',
      'today',
      'tradeId',
    ]);
    const pre = (b?.context?.precomputed as { name: string; result: string }[] | undefined)?.[0];
    expect(pre?.name).toBe('trade_detail');
    expect(JSON.parse(String(pre?.result)).id).toBe('c3');
    expect(
      c
        .getState()
        .entries.at(-1)
        ?.refs?.map((r) => r.id),
    ).toEqual(['c3']);
  });

  it('続きの要求にも同じ先に計算した結果を入れる（API が最後の本人の文に毎回足す。#305 のレビュー B2）', async () => {
    const { fake, c } = toolSetup([
      toolUse('toolu_1', 'review_period', { period: '7d' }),
      answer('この期間は 7 件です'),
    ]);
    await opened(c);
    c.send('振り返って', {
      screen: 'review',
      precompute: { name: 'review_period', input: { period: '7d' } },
    });
    await flush(60);
    const bodies = fake.chatBodies as Body[];
    expect(bodies[0]?.context?.precomputed).toBeDefined();
    expect(bodies[1]?.context?.precomputed).toEqual(bodies[0]?.context?.precomputed);
  });

  it('4 回目の道具は実行せず tool_limit（例 #9）', async () => {
    const { fake, c } = toolSetup([
      toolUse('toolu_1', 'review_period', { period: '7d' }),
      toolUse('toolu_2', 'review_period', { period: '1m' }),
      toolUse('toolu_3', 'review_period', { period: '3m' }),
      toolUse('toolu_4', 'review_period', { period: '1d' }),
      answer('ここまでの結果で答えます'),
    ]);
    await opened(c);
    c.send('何度も調べて', SCREEN);
    await flush(120);
    const bodies = fake.chatBodies as Body[];
    expect(bodies).toHaveLength(5);
    const last = bodies[4]?.messages.at(-1)?.content[0];
    expect(last).toMatchObject({ is_error: true, content: '{"error":"tool_limit"}' });
    expect(c.getState().entries.at(-1)?.text).toBe('ここまでの結果で答えます');
  });

  it('ほかの利用者・無い取引は not_found（例 #3）', async () => {
    const { fake, c } = toolSetup([
      toolUse('toolu_1', 'trade_detail', { trade_id: 'zz' }),
      answer('見つかりませんでした'),
    ]);
    await opened(c);
    c.send('zz は？', SCREEN);
    await flush(60);
    const r = (fake.chatBodies as Body[])[1]?.messages.at(-1)?.content[0];
    expect(r).toMatchObject({ is_error: true, content: '{"error":"not_found"}' });
  });

  it('［この取引を振り返る］: 同意がまだなら同意の後に、聞き取りの印つきで送る（AC-7・例 #7）', async () => {
    const { fake, c } = toolSetup([answer('1. 何を考えていましたか')], false);
    await opened(c);
    const ctx = {
      screen: 'trade',
      tradeId: 'c3',
      precompute: { name: 'trade_detail', input: { trade_id: 'c3' } },
    } as const;
    c.ask('この取引を振り返ります。', { ...ctx, mode: 'interview' });
    await flush();
    expect(fake.chatBodies).toHaveLength(0);
    await c.agree();
    await flush(40);
    const b = (fake.chatBodies as Body[])[0];
    expect(b?.context?.mode).toBe('interview');
    expect(b?.messages[0]?.content[0]).toMatchObject({ text: 'この取引を振り返ります。' });
  });
});

describe('両建てのメンバーの trade_detail（#305 のレビュー B1）', () => {
  it('まとまりを読んで、まとまりの判定・R を返す（GET だけ）', async () => {
    const { f, c, g } = h2();
    const fake = createFakeApi({
      chatConsented: true,
      chats: [
        toolUse('toolu_1', 'trade_detail', { trade_id: f.id }),
        answer('まとまりで −1.5R です'),
      ],
      trades: [f, c],
      groups: [g],
      instruments: GROUP_INSTRUMENTS,
    });
    const seen: string[] = [];
    const api: ApiFn = (p, i) => {
      seen.push(`${(i?.method ?? 'GET').toUpperCase()} ${p.split('?')[0]}`);
      return fake.api(p, i);
    };
    const c2 = createChatController({ api, now: () => MON });
    await opened(c2);
    c2.send('この取引は？', SCREEN);
    await flush(60);
    const r = (fake.chatBodies as Body[])[1]?.messages.at(-1)?.content[0];
    const v = JSON.parse(String(r?.content));
    expect([v.judged_as_group, v.grade, v.r]).toEqual([true, 'B', -1.5]);
    expect(seen).toContain('GET /api/position-groups');
    expect(seen.filter((x) => !x.startsWith('GET') && !x.startsWith('POST /api/chat'))).toEqual([]);
  });
});

describe('往復の端（#305 のレビュー 指摘 4・7・9）', () => {
  it('tool_limit を返した後も道具を呼んだら、5 回目の続きを送らずに終える', async () => {
    const { fake, c } = toolSetup(
      Array.from({ length: 5 }, (_, i) => toolUse(`toolu_${i}`, 'review_period', { period: '7d' })),
    );
    await opened(c);
    c.send('何度も', SCREEN);
    await flush(140);
    expect(fake.chatBodies).toHaveLength(5);
    expect(c.getState().failed?.failure).toBe('noAnswer');
  });
  it('今日の日付は送るときの日付', async () => {
    const { fake, c } = toolSetup([answer('はい')]);
    await opened(c);
    c.send('今日は', { screen: 'home', today: '2000-01-01' });
    await flush(30);
    expect((fake.chatBodies as Body[])[0]?.context?.today).toBe('2026-11-19');
  });
  it('［もう一度］ の聞き取りの印は、同じ取引の詳細にいるときだけ付け直す', async () => {
    const { fake, c } = toolSetup([{ status: 503 }, answer('a'), { status: 503 }, answer('b')]);
    await opened(c);
    c.ask('この取引を振り返ります。', { screen: 'trade', tradeId: 'c3', mode: 'interview' });
    await flush(30);
    c.retry({ screen: 'trade', tradeId: 'c3' });
    await flush(30);
    expect((fake.chatBodies as Body[])[1]?.context?.mode).toBe('interview');
    c.ask('この取引を振り返ります。', { screen: 'trade', tradeId: 'c3', mode: 'interview' });
    await flush(30);
    c.retry({ screen: 'trade', tradeId: 'c7' });
    await flush(30);
    expect((fake.chatBodies as Body[])[3]?.context?.mode).toBeUndefined();
  });
});
