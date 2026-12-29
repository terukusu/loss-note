// AI チャットの画面の純関数（Issue #303 の AC-7・AC-8・AC-10・AC-11・AC-13）。値はすべて架空
import { describe, expect, it } from 'vitest';
import { type AiUsageBody, parseAiUsage } from '../../ui/src/lib/ai-usage';
import {
  answerText,
  blockText,
  bodyBytes,
  type ChatMessage,
  type ChatScreen,
  chatContextOf,
  chatLimitReached,
  chatPresets,
  chatUsageLine,
  doneContent,
  failureOfCode,
  failureOfStatus,
  isSendKey,
  MAX_BODY_BYTES,
  MAX_MESSAGES,
  MAX_USER_TEXT,
  requestBody,
  requestMessages,
  sendBlock,
  userMessage,
} from '../../ui/src/lib/chat';
import { parseRoute, type Route } from '../../ui/src/lib/routes';

const ai = (...content: ChatMessage['content']): ChatMessage =>
  ({ role: 'assistant', content }) as ChatMessage;
const THINK = { type: 'thinking', thinking: '考え', signature: 'sig-1' } as const;
const REDACTED = { type: 'redacted_thinking', data: 'enc' } as const;
const TEXT = (text: string) => ({ type: 'text', text }) as const;

describe('requestMessages（AC-8・例 #12）', () => {
  it('最後の本人の文より前の AI の発言から考える過程を落とし、文は残す', () => {
    const history: ChatMessage[] = [
      userMessage('LC とは'),
      ai(THINK, TEXT('LC は…')),
      userMessage('TP とは'),
      ai(REDACTED, TEXT('TP は…')),
      userMessage('R とは'),
    ];
    const got = requestMessages(history);
    expect(got[1]).toEqual(ai(TEXT('LC は…')));
    expect(got[3]).toEqual(ai(TEXT('TP は…')));
    expect(got[0]).toBe(history[0]);
    expect(got[4]).toBe(history[4]);
    // 元の履歴は変えない（done の content のまま持つ）
    expect(history[1]).toEqual(ai(THINK, TEXT('LC は…')));
  });

  it('落とすと空になる発言は落とさない', () => {
    const only = ai(THINK);
    const got = requestMessages([userMessage('a'), only, userMessage('b')]);
    expect(got[1]).toBe(only);
  });

  it('最後の本人の文より後の AI の発言（道具の往復の途中）は変えない', () => {
    const tail = ai(THINK, { type: 'tool_use', id: 't1', name: 'x', input: {} });
    const got = requestMessages([userMessage('a'), tail]);
    expect(got[1]).toBe(tail);
  });

  it('doneContent（B1）: 空白だけの文の block を落とし、見える文が無ければ null', () => {
    expect(doneContent([])).toBeNull();
    expect(doneContent([TEXT('')])).toBeNull();
    expect(doneContent([TEXT(' \n　')])).toBeNull();
    expect(doneContent([THINK])).toBeNull();
    expect(doneContent([THINK, TEXT('')])).toBeNull();
    expect(doneContent([THINK, TEXT(''), TEXT('答え')])).toEqual([THINK, TEXT('答え')]);
    expect(doneContent([TEXT('あ')])).toEqual([TEXT('あ')]);
  });

  it('答えの見える文は文の block だけ', () => {
    expect(answerText([THINK, TEXT('あ'), TEXT('い')])).toBe('あい');
  });
});

describe('chatContextOf（AC-7・例 #10）', () => {
  const r = (path: string) => parseRoute(path, { dev: true }) as Route;
  it('取引の 4 つの画面は取引の ID、まとまりの画面はまとまりの ID を添える', () => {
    // #305: 取引の 4 画面は送る前に trade_detail を計算する（precompute。本文には結果だけ）
    const pre = { name: 'trade_detail', input: { trade_id: 'tr-001' } };
    expect(chatContextOf(r('/trades/tr-001'))).toEqual({
      screen: 'trade',
      tradeId: 'tr-001',
      precompute: pre,
    });
    expect(chatContextOf(r('/trades/tr-001/edit'))).toEqual({
      screen: 'tradeEdit',
      tradeId: 'tr-001',
      precompute: pre,
    });
    expect(chatContextOf(r('/trades/tr-001/fields'))).toEqual({
      screen: 'tradeFields',
      tradeId: 'tr-001',
      precompute: pre,
    });
    expect(chatContextOf(r('/trades/tr-001/comment'))).toEqual({
      screen: 'tradeComment',
      tradeId: 'tr-001',
      precompute: pre,
    });
    expect(chatContextOf(r('/trades/groups/g-1'))).toEqual({
      screen: 'tradeGroup',
      groupId: 'g-1',
    });
  });

  it('ほかの画面は名前だけ。ログイン・開発の見本は添えない', () => {
    expect(chatContextOf(r('/'))).toEqual({ screen: 'home' });
    expect(chatContextOf(r('/record'))).toEqual({ screen: 'record' });
    expect(chatContextOf(r('/settings/ai-usage'))).toEqual({ screen: 'settingsAiUsage' });
    expect(chatContextOf(r('/login'))).toBeNull();
    expect(chatContextOf(r('/dev/parts'))).toBeNull();
  });

  it('振り返りの今月（#142）は 1 日〜今日の指定にして review_period を計算する（道具の期間の列挙は変えない）', () => {
    const now = new Date(2026, 10, 19, 12).getTime();
    expect(chatContextOf(r('/review'), '?period=month&imports=1', now)).toEqual({
      screen: 'review',
      today: '2026-11-19',
      precompute: {
        name: 'review_period',
        input: { period: 'custom', from: '2026-11-01', to: '2026-11-19', include_imports: true },
      },
    });
    expect(chatContextOf(r('/review/table'), '?period=7d', now)?.precompute).toEqual({
      name: 'review_period',
      input: { period: '7d' },
    });
  });

  it('本文は文脈つき・文脈が無ければ鍵ごと無い', () => {
    const m = [userMessage('a')];
    expect(requestBody(m, { screen: 'home' })).toEqual({
      messages: m,
      context: { screen: 'home' },
    });
    expect('context' in requestBody(m, null)).toBe(false);
  });
});

describe('sendBlock と isSendKey（AC-10・例 #13）', () => {
  const base = { messages: 0, bytes: 100, limitReached: false };
  it('空白だけ・2,000 字を超える文は送らない（2,000 字ちょうどは送る）', () => {
    expect(sendBlock({ ...base, text: '' })).toEqual({ kind: 'empty' });
    expect(sendBlock({ ...base, text: ' \n　' })).toEqual({ kind: 'empty' });
    expect(sendBlock({ ...base, text: 'あ'.repeat(MAX_USER_TEXT) })).toBeNull();
    expect(sendBlock({ ...base, text: 'あ'.repeat(MAX_USER_TEXT + 1) })).toEqual({
      kind: 'tooLong',
      length: MAX_USER_TEXT + 1,
    });
    expect(blockText({ kind: 'tooLong', length: 2345 })).toBe('2,000 字までです（今 2,345 字）。');
  });

  it('会話が長い（発言の数・本文の大きさ）と上限の回数', () => {
    expect(sendBlock({ ...base, text: 'a', messages: MAX_MESSAGES - 1 })).toBeNull();
    expect(sendBlock({ ...base, text: 'a', messages: MAX_MESSAGES })).toEqual({
      kind: 'conversationLong',
    });
    expect(sendBlock({ ...base, text: 'a', bytes: MAX_BODY_BYTES })).toEqual({
      kind: 'conversationLong',
    });
    expect(sendBlock({ ...base, text: '', limitReached: true })).toEqual({ kind: 'limit' });
  });

  it('本文のバイト数は UTF-8', () => {
    expect(bodyBytes({ messages: [userMessage('あ')] })).toBe(
      new TextEncoder().encode(JSON.stringify({ messages: [userMessage('あ')] })).length,
    );
  });

  it('Enter で送り、Shift+Enter・変換中（isComposing・229）・ほかのキーは送らない', () => {
    expect(isSendKey({ key: 'Enter' })).toBe(true);
    expect(isSendKey({ key: 'Enter', shiftKey: true })).toBe(false);
    expect(isSendKey({ key: 'Enter', isComposing: true })).toBe(false);
    expect(isSendKey({ key: 'Enter', keyCode: 229 })).toBe(false);
    expect(isSendKey({ key: 'a' })).toBe(false);
  });
});

describe('失敗の種類', () => {
  it('応答の状態と本文の error', () => {
    expect(failureOfStatus(401, undefined)).toBe('auth');
    expect(failureOfStatus(403, 'consent_required')).toBe('consent');
    expect(failureOfStatus(403, 'forbidden')).toBe('other');
    expect(failureOfStatus(429, 'chat_limited')).toBe('limited');
    expect(failureOfStatus(429, 'chat_busy')).toBe('busy');
    expect(failureOfStatus(503, 'chat_unavailable')).toBe('unavailable');
    expect(failureOfStatus(400, 'invalid')).toBe('invalid');
    // 400 は API の issue の場所と種類で分ける
    expect(failureOfStatus(400, 'invalid', { field: '', kind: 'tooLarge' })).toBe('tooLarge');
    expect(failureOfStatus(400, 'invalid', { field: 'messages', kind: 'count' })).toBe('tooLarge');
    expect(failureOfStatus(400, 'invalid', { field: 'context.tradeId', kind: 'invalid' })).toBe(
      'badContext',
    );
    expect(failureOfStatus(400, 'invalid', { field: 'context.screen', kind: 'invalid' })).toBe(
      'badContext',
    );
    expect(
      failureOfStatus(400, 'invalid', { field: 'messages[1].content[0].text', kind: 'empty' }),
    ).toBe('invalid');
    expect(failureOfStatus(502, 'chat_failed')).toBe('other');
  });

  it('SSE の error の符号', () => {
    expect(failureOfCode('timeout')).toBe('timeout');
    expect(failureOfCode('max_tokens')).toBe('maxTokens');
    expect(failureOfCode('upstream_rate_limited')).toBe('upstream');
    expect(failureOfCode('bad_tool_input')).toBe('other');
  });
});

describe('chatPresets（AC-11）', () => {
  const screens: ChatScreen[] = [
    'home',
    'record',
    'plan',
    'trades',
    'review',
    'reviewTable',
    'reviewTrades',
    'reviewNotes',
    'trade',
    'tradeEdit',
    'tradeFields',
    'tradeComment',
    'tradeGroup',
    'settings',
    'settingsAccounts',
    'settingsInstruments',
    'settingsAiUsage',
    'settingsEmotions',
    'settingsChart',
    'settingsExport',
    'glossary',
  ];
  it.each(screens)('%s は 3 つ・数字を含まない・2,000 字以内', (s) => {
    const p = chatPresets(s);
    expect(p).toHaveLength(3);
    for (const q of p) {
      expect(q).not.toMatch(/[0-9０-９]/);
      expect(q.length).toBeLessThanOrEqual(MAX_USER_TEXT);
    }
  });
  it('記録する・編集の画面は入力を手伝う例（#306）・文脈が無ければホームの例', () => {
    expect(chatPresets('record')[0]).toContain('未入力');
    expect(chatPresets('tradeEdit')[0]).toContain('未入力');
    expect(chatPresets(null)).toEqual(chatPresets('home'));
  });
});

describe('利用状況の会話の 1 行（AC-13）', () => {
  const body = (over: Partial<AiUsageBody>): AiUsageBody =>
    parseAiUsage({
      today: { date: '2026-11-18', count: 3, microUsd: 600_000 },
      month: { month: '2026-11', count: 9, microUsd: 900_000 },
      limits: { count: 30, userMicroUsd: 3_000_000, dailyMicroUsd: 5_000_000 },
      bypass: false,
      blocked: { count: false, microUsd: false },
      chat: { today: 3, month: 9, limit: 50, blocked: false },
      ...over,
    }) as AiUsageBody;

  it('残りの回数と金額（切り捨て）', () => {
    expect(chatUsageLine(body({}))).toBe('今日の会話 あと 47 回 · 金額（目安）あと 2.40 USD');
    expect(
      chatUsageLine(body({ today: { date: '2026-11-18', count: 0, microUsd: 3_100_000 } })),
    ).toBe('今日の会話 あと 47 回 · 金額（目安）あと 0.00 USD');
  });

  it('上限を受けない利用者は使った回数だけ', () => {
    const b = parseAiUsage({
      today: { date: '2026-11-18', count: 3, microUsd: 600_000 },
      month: { month: '2026-11', count: 9, microUsd: 900_000 },
      limits: { count: null, userMicroUsd: null, dailyMicroUsd: 5_000_000 },
      bypass: true,
      blocked: { count: false, microUsd: false },
      chat: { today: 12, month: 20, limit: null, blocked: false },
    });
    expect(b && chatUsageLine(b)).toBe('今日の会話 12 回（上限なし）');
  });

  it('止まるかは会話の blocked', () => {
    expect(
      chatLimitReached(body({ chat: { today: 50, month: 50, limit: 50, blocked: true } })),
    ).toBe(true);
    expect(chatLimitReached(body({}))).toBe(false);
    expect(chatLimitReached(null)).toBe(false);
  });

  it('会話の回数の形が違えば応答ごと読めない・無ければ前の応答として読む', () => {
    expect(body({ chat: { today: -1, month: 0, limit: 50, blocked: false } })).toBeNull();
    const old = parseAiUsage({
      today: { date: '2026-11-18', count: 3, microUsd: 600_000 },
      month: { month: '2026-11', count: 9, microUsd: 900_000 },
      limits: { count: 30, userMicroUsd: 3_000_000, dailyMicroUsd: 5_000_000 },
      bypass: false,
      blocked: { count: false, microUsd: false },
    });
    expect(old).not.toBeNull();
    expect(old && 'chat' in old).toBe(false);
  });
});

describe('振り返り待ちに答えを入れる画面の文脈（#370・ルール 15）', () => {
  it('編集の画面と同じ文脈（取引の ID と trade_detail の事前計算）', () => {
    const r = parseRoute('/trades/p1/answer', { dev: true }) as Route;
    expect(chatContextOf(r)).toEqual({
      screen: 'tradeEdit',
      tradeId: 'p1',
      precompute: { name: 'trade_detail', input: { trade_id: 'p1' } },
    });
  });
});
