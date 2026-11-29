// AI チャットの応答（POST /api/chat の SSE。ADR-0029 の決定 5）を読む純関数と薄い読み手（#303）。DOM を持たない。
// - ID トークンを Authorization で送るので EventSource は使えない。fetch の ReadableStream を読み、ここで区切る（parseSse）
// - 事象は accepted {counted} → progress {phase} / text {text} / tool_use → done {stop_reason, content} か error {code}。
//   形の違う事象は捨てる（toChatEvent が null）。考える過程の中身は done の content にだけ入る（画面は表示しない）
// - done も error も無いまま流れが終わった・途中で読めなくなったら、最後に incomplete を 1 回（readChatStream）
// - 応答の本文・例外の文字列は持ち出さない（失敗は種類だけ）
// 移した元: option-simulator（MIT・同じオーナー）の data/aiStream.ts の parseSse・postAiMessages

/** AI の発言の block（done の content。API の chat.final_content の形） */
export type AssistantBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'thinking'; readonly thinking: string; readonly signature: string }
  | { readonly type: 'redacted_thinking'; readonly data: string }
  | {
      readonly type: 'tool_use';
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
    };

export type ChatPhase = 'thinking' | 'writing' | 'tool';

export type ChatEvent =
  | { readonly type: 'accepted'; readonly counted: boolean }
  | { readonly type: 'progress'; readonly phase: ChatPhase }
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'tool_use'; readonly id: string; readonly name: string }
  | {
      readonly type: 'done';
      readonly stopReason: string | null;
      readonly content: readonly AssistantBlock[];
    }
  | { readonly type: 'error'; readonly code: string }
  | { readonly type: 'incomplete' };

export interface SseMessage {
  readonly event: string;
  readonly data: string;
}

/**
 * 届いた文字列 → 区切りの済んだ事象と、残り（次の塊とつなぐ）。区切りは空行。CRLF・CR は LF に寄せる（末尾の CR は次の
 * 塊の LF と組になりうるので、寄せずに残りへ持ち越す）。注釈（: で始まる行）は捨てる。data の無い事象は捨てる
 */
export function parseSse(buffer: string): { messages: SseMessage[]; rest: string } {
  const tail = buffer.endsWith('\r') ? '\r' : '';
  const text = (tail ? buffer.slice(0, -1) : buffer).replace(/\r\n?/g, '\n');
  const messages: SseMessage[] = [];
  let start = 0;
  for (;;) {
    const end = text.indexOf('\n\n', start);
    if (end < 0) break;
    const block = text.slice(start, end);
    start = end + 2;
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line === '' || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    if (data.length > 0) messages.push({ event, data: data.join('\n') });
  }
  return { messages, rest: text.slice(start) + tail };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const PHASES: readonly ChatPhase[] = ['thinking', 'writing', 'tool'];

/** done の content の 1 つ → block（知らない型・形の違うものは null = 捨てる） */
export function blockOf(v: unknown): AssistantBlock | null {
  if (!isObj(v)) return null;
  if (v.type === 'text' && typeof v.text === 'string') return { type: 'text', text: v.text };
  if (v.type === 'thinking' && typeof v.thinking === 'string' && typeof v.signature === 'string')
    return { type: 'thinking', thinking: v.thinking, signature: v.signature };
  if (v.type === 'redacted_thinking' && typeof v.data === 'string')
    return { type: 'redacted_thinking', data: v.data };
  if (
    v.type === 'tool_use' &&
    typeof v.id === 'string' &&
    typeof v.name === 'string' &&
    'input' in v
  )
    return { type: 'tool_use', id: v.id, name: v.name, input: v.input };
  return null;
}

/** 区切った事象 → 画面の事象（形が違えば null） */
export function toChatEvent(m: SseMessage): ChatEvent | null {
  let d: unknown;
  try {
    d = JSON.parse(m.data);
  } catch {
    return null;
  }
  if (!isObj(d)) return null;
  switch (m.event) {
    case 'accepted':
      return { type: 'accepted', counted: d.counted === true };
    case 'progress':
      return PHASES.includes(d.phase as ChatPhase)
        ? { type: 'progress', phase: d.phase as ChatPhase }
        : null;
    case 'text':
      return typeof d.text === 'string' ? { type: 'text', text: d.text } : null;
    case 'tool_use':
      return typeof d.id === 'string' && typeof d.name === 'string'
        ? { type: 'tool_use', id: d.id, name: d.name }
        : null;
    case 'done': {
      if (!Array.isArray(d.content)) return null;
      const content = d.content.map(blockOf).filter((b): b is AssistantBlock => b !== null);
      return {
        type: 'done',
        stopReason: typeof d.stop_reason === 'string' ? d.stop_reason : null,
        content,
      };
    }
    case 'error':
      return { type: 'error', code: typeof d.code === 'string' ? d.code : 'other' };
    default:
      return null;
  }
}

/** 中止（AbortError）か */
export const isAbort = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError';

/**
 * 応答の本文を読み、事象を届いた順に onEvent へ渡す。done / error の無い終わり・途中の読み取りの失敗は最後に incomplete。
 * 止めた（signal）ときは何も足さずに AbortError を投げ直す
 */
export async function readChatStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (e: ChatEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  let ended = false;
  const feed = (chunk: string) => {
    const parsed = parseSse(rest + chunk);
    rest = parsed.rest;
    for (const m of parsed.messages) {
      const ev = toChatEvent(m);
      if (!ev || ended) continue;
      if (ev.type === 'done' || ev.type === 'error') ended = true;
      onEvent(ev);
    }
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      feed(decoder.decode(value, { stream: true }));
    }
    feed(decoder.decode());
  } catch (e) {
    if (isAbort(e) || signal?.aborted) throw e;
    // 途中で読めなくなった（切断）。下で incomplete
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // 読み終わっていない reader の解放の失敗は無視する
    }
  }
  if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  if (!ended) onEvent({ type: 'incomplete' });
}
