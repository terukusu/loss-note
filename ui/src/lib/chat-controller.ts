// AI チャット（#303。設計書 C88・ADR-0029）の通信と状態。DOM を持たない。端末の保存先に触れない（会話は記憶の中だけ）。
// アプリの殻に 1 つ（App が作る）。部品（components/Chat.tsx）は購読して描くだけ。
// - 同意: 開いたとき（open）に今の版の同意を 1 回読む（GET /api/chat/consent）。無ければ同意の段。［同意して始める］ で
//   PUT（版 1）。会話の要求が 403 consent_required を返したときも同意の段へ戻す
// - 送る: 本文 = 今までの会話 + 本人の文（requestBody）+ 今いる画面の文脈。応答の SSE を読み、text を足していく。done で本人の
//   発言と AI の発言（done の content のまま）を履歴に足す。失敗・止めた発言は履歴に足さない（次に送る会話の形を壊さない）で、
//   途中の文と理由を failed に残し、［もう一度］ で同じ文を送り直す
// - ［新しい会話］ は履歴を空にし、次に送るまでは ［元に戻す］ で戻せる（P4）。ログアウトで reset（すべて捨てる）
// - 読み上げ（announce）は答えが終わったとき・失敗のときだけ替える（流れの途中は替えない）
// - 利用状況（GET /api/ai-usage）は開いたとき・答えの後に読み直す（会話の残りの回数・金額の 1 行）
// - 応答の本文・例外の文字列は持ち出さない（失敗は種類だけ）
import { type AiUsageBody, parseAiUsage } from './ai-usage';
import { AI_USAGE_PATH } from './ai-usage-controller';
import { NotSignedIn } from './api';
import {
  answerText,
  bodyBytes,
  CHAT_CONSENT_PATH,
  CHAT_CONSENT_VERSION,
  CHAT_PATH,
  CHAT_TIMEOUT_MS,
  type ChatContext,
  type ChatFailure,
  type ChatIssue,
  type ChatMessage,
  chatLimitReached,
  doneContent,
  FAILURE_TEXT,
  failureOfCode,
  failureOfStatus,
  requestBody,
  type SendBlock,
  sendBlock,
  type TurnPhase,
  userMessage,
} from './chat';
import { type AssistantBlock, isAbort, readChatStream } from './chat-stream';
import { chatPlainText } from './chat-text';
import { type ApiFn, JSON_HEADERS } from './request';

export type ConsentState = 'unknown' | 'checking' | 'needed' | 'saving' | 'granted' | 'failed';

/** 履歴の 1 件（表示の文と、次の要求に載せる発言） */
export interface ChatEntry {
  readonly id: number;
  readonly message: ChatMessage;
  /** 見える文（本人の文・AI の答えの文） */
  readonly text: string;
}

export interface ChatTurn {
  readonly text: string;
  readonly phase: TurnPhase;
  /** 流れの途中の答えの文 */
  readonly partial: string;
  /** 押した時刻（ms。経過秒の表示） */
  readonly startedAt: number;
}

export interface ChatFailed {
  readonly text: string;
  readonly partial: string;
  readonly failure: ChatFailure;
}

export interface ChatState {
  readonly consent: ConsentState;
  /** 同意の読み込み・保存の失敗の文 */
  readonly consentError: string | null;
  readonly entries: readonly ChatEntry[];
  readonly turn: ChatTurn | null;
  readonly failed: ChatFailed | null;
  /** ［新しい会話］ の前の履歴（次に送るまで ［元に戻す］ で戻せる） */
  readonly undo: readonly ChatEntry[] | null;
  /** 読み上げの領域の文（seq は同じ文が続いても替わったと分かるように） */
  readonly announce: { readonly seq: number; readonly text: string } | null;
  readonly usage: AiUsageBody | null;
  /** 発言の欄の書きかけ（記憶の中だけ。閉じても残し、ログアウトで捨てる） */
  readonly draft: string;
}

export const INITIAL_CHAT: ChatState = {
  draft: '',
  consent: 'unknown',
  consentError: null,
  entries: [],
  turn: null,
  failed: null,
  undo: null,
  announce: null,
  usage: null,
};

export interface ChatDeps {
  readonly api: ApiFn;
  /** 今の時刻（ms） */
  readonly now?: () => number;
  /** 時間の上限の時計（テストは差し替える） */
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (id: unknown) => void;
}

export interface ChatController {
  getState(): ChatState;
  /** 購読（すぐに今の状態を 1 回知らせる）。やめる関数を返す */
  subscribe(fn: (s: ChatState) => void): () => void;
  /** シートを開いた: 同意をまだ知らなければ読み、利用状況を読み直す */
  open(): void;
  /** 同意の読み込みをやり直す（失敗の後） */
  reloadConsent(): Promise<void>;
  agree(): Promise<void>;
  /** 送れない理由（送る前に画面が見る。null なら送れる） */
  blockOf(text: string, ctx: ChatContext | null): SendBlock | null;
  setDraft(text: string): void;
  /** 送る（送れなければ理由を返し、何もしない。欄の書きかけを送ったら欄を空にする） */
  send(text: string, ctx: ChatContext | null): SendBlock | null;
  stop(): void;
  /** 失敗した発言をもう一度送る */
  retry(ctx: ChatContext | null): void;
  newConversation(): void;
  undoNew(): void;
  /** ログアウト: すべて捨てる（同意の状態も読み直す） */
  reset(): void;
}

type Outcome =
  | { readonly kind: 'done'; readonly content: readonly AssistantBlock[] }
  | { readonly kind: 'fail'; readonly failure: ChatFailure };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** 失敗の応答の本文 → error と最初の issue（場所と種類だけ。ほかの中身は持ち出さない） */
async function errorOf(res: Response): Promise<{ error: unknown; issue: ChatIssue | null }> {
  try {
    const b = (await res.json()) as unknown;
    if (!isObj(b)) return { error: undefined, issue: null };
    const first = Array.isArray(b.issues) ? (b.issues[0] as unknown) : undefined;
    const issue =
      isObj(first) && typeof first.field === 'string' && typeof first.kind === 'string'
        ? { field: first.field, kind: first.kind }
        : null;
    return { error: b.error, issue };
  } catch {
    return { error: undefined, issue: null };
  }
}

export function createChatController(deps: ChatDeps): ChatController {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let state: ChatState = INITIAL_CHAT;
  const subs = new Set<(s: ChatState) => void>();
  let seq = 0;
  let entryId = 0;
  /** 今の要求（止める・ログアウトで捨てる） */
  let running: { ctl: AbortController; why: ChatFailure | null } | null = null;
  /** 世代（ログアウトで進め、遅れて届いた前の応答を捨てる） */
  let gen = 0;
  let consentLoading: Promise<void> | null = null;
  let usageLoading = false;
  /** 読み込み中に読み直しを頼まれた（終わったらもう 1 回読む。答えの後の残りの回数を古いまま残さない） */
  let usageAgain = false;

  const set = (patch: Partial<ChatState>) => {
    state = { ...state, ...patch };
    for (const fn of subs) fn(state);
  };
  const announce = (text: string) => {
    seq += 1;
    set({ announce: { seq, text } });
  };

  const call = async (path: string, init?: RequestInit): Promise<Response> => deps.api(path, init);

  const loadUsage = () => {
    if (usageLoading) {
      usageAgain = true;
      return;
    }
    usageLoading = true;
    usageAgain = false;
    const g = gen;
    void call(AI_USAGE_PATH)
      .then(async (res) => {
        if (res.status !== 200) return;
        const body = parseAiUsage(await res.json());
        if (body && g === gen) set({ usage: body });
      })
      .catch(() => {})
      .finally(() => {
        // 前の世代（ログアウトの前）の読み込みは、新しい世代の印を下ろさない
        if (g !== gen) return;
        usageLoading = false;
        if (usageAgain) loadUsage();
      });
  };

  const loadConsent = (): Promise<void> => {
    if (consentLoading) return consentLoading;
    const g = gen;
    set({ consent: 'checking', consentError: null });
    const mine = (async () => {
      try {
        const res = await call(CHAT_CONSENT_PATH);
        if (g !== gen) return;
        if (res.status !== 200) throw new Error('status');
        const body = (await res.json()) as unknown;
        if (!isObj(body) || typeof body.consented !== 'boolean') throw new Error('shape');
        const ok = body.consented && body.version === CHAT_CONSENT_VERSION;
        set({ consent: ok ? 'granted' : 'needed' });
      } catch (e) {
        if (g !== gen) return;
        set({
          consent: 'failed',
          consentError:
            e instanceof NotSignedIn ? FAILURE_TEXT.auth : '同意の状態を読み込めませんでした。',
        });
      }
    })().finally(() => {
      // 前の世代の読み込みは、新しい世代の読み込みの印を下ろさない
      if (consentLoading === mine) consentLoading = null;
    });
    consentLoading = mine;
    return mine;
  };

  const contentBytes = (text: string, ctx: ChatContext | null) =>
    bodyBytes(requestBody([...state.entries.map((e) => e.message), userMessage(text)], ctx));

  const blockOf = (text: string, ctx: ChatContext | null): SendBlock | null =>
    sendBlock({
      text,
      messages: state.entries.length,
      bytes: contentBytes(text, ctx),
      limitReached: chatLimitReached(state.usage),
    });

  const fail = (text: string, partial: string, failure: ChatFailure) => {
    set({
      turn: null,
      failed: { text, partial, failure },
      ...(failure === 'consent' ? { consent: 'needed' as const } : {}),
    });
    announce(FAILURE_TEXT[failure]);
  };

  const run = async (text: string, ctx: ChatContext | null) => {
    const g = gen;
    const ctl = new AbortController();
    const me = { ctl, why: null as ChatFailure | null };
    running = me;
    const history = state.entries.map((e) => e.message);
    const body = requestBody([...history, userMessage(text)], ctx);
    set({
      turn: { text, phase: 'sending', partial: '', startedAt: now() },
      failed: null,
      undo: null,
    });
    const timer = setTimer(() => {
      me.why = 'timeout';
      ctl.abort();
    }, CHAT_TIMEOUT_MS);
    let partial = '';
    let outcome = { kind: 'fail', failure: 'incomplete' } as Outcome;
    try {
      const res = await call(CHAT_PATH, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      if (res.status !== 200) {
        const { error, issue } = await errorOf(res);
        outcome = { kind: 'fail', failure: failureOfStatus(res.status, error, issue) };
      } else if (
        !(res.headers.get('Content-Type') ?? '').startsWith('text/event-stream') ||
        !res.body
      ) {
        outcome = { kind: 'fail', failure: 'other' };
      } else {
        await readChatStream(
          res.body,
          (ev) => {
            if (g !== gen || running !== me) return;
            const t = state.turn;
            if (!t) return;
            switch (ev.type) {
              case 'accepted':
                set({ turn: { ...t, phase: 'accepted' } });
                break;
              case 'progress':
                set({ turn: { ...t, phase: ev.phase } });
                break;
              case 'text':
                partial += ev.text;
                set({ turn: { ...t, phase: 'writing', partial } });
                break;
              case 'tool_use':
                break;
              case 'done':
                // 道具はまだ 0 本（#304・#305 で足す）。道具を待つ終わり方は受け取れなかったと同じ
                outcome =
                  ev.stopReason === 'tool_use'
                    ? { kind: 'fail', failure: 'other' }
                    : { kind: 'done', content: ev.content };
                // 見える文の無い答え（refusal・空の content・空白だけの文）は履歴に足さない（下の doneContent）
                break;
              case 'error':
                outcome = { kind: 'fail', failure: failureOfCode(ev.code) };
                break;
              case 'incomplete':
                outcome = { kind: 'fail', failure: 'incomplete' };
                break;
            }
          },
          ctl.signal,
        );
      }
    } catch (e) {
      if (me.why) outcome = { kind: 'fail', failure: me.why };
      else if (isAbort(e)) outcome = { kind: 'fail', failure: 'stopped' };
      else if (e instanceof NotSignedIn) outcome = { kind: 'fail', failure: 'auth' };
      else outcome = { kind: 'fail', failure: 'network' };
    } finally {
      clearTimer(timer);
    }
    if (g !== gen || running !== me) return;
    running = null;
    if (me.why) outcome = { kind: 'fail', failure: me.why };
    const content = outcome.kind === 'done' ? doneContent(outcome.content) : null;
    if (content !== null) {
      const shown = answerText(content);
      entryId += 1;
      const user: ChatEntry = { id: entryId, message: userMessage(text), text };
      entryId += 1;
      const ai: ChatEntry = { id: entryId, message: { role: 'assistant', content }, text: shown };
      set({ entries: [...state.entries, user, ai], turn: null, failed: null });
      announce(`AI の答え: ${chatPlainText(shown)}`);
    } else {
      fail(text, partial, outcome.kind === 'fail' ? outcome.failure : 'noAnswer');
    }
    loadUsage();
  };

  return {
    getState: () => state,
    subscribe(fn) {
      subs.add(fn);
      fn(state);
      return () => {
        subs.delete(fn);
      };
    },
    open() {
      if (state.consent === 'unknown' || state.consent === 'failed') void loadConsent();
      loadUsage();
    },
    reloadConsent: () => loadConsent(),
    async agree() {
      if (state.consent === 'saving' || state.consent === 'granted') return;
      const g = gen;
      set({ consent: 'saving', consentError: null });
      try {
        const res = await call(CHAT_CONSENT_PATH, {
          method: 'PUT',
          headers: JSON_HEADERS,
          body: JSON.stringify({ version: CHAT_CONSENT_VERSION }),
        });
        if (g !== gen) return;
        if (res.status !== 200) throw new Error('status');
        // 同意を求めて止まった発言は、同意の後の欄に残す（failed のまま。［もう一度］ で送り直せる）
        set({ consent: 'granted' });
      } catch (e) {
        if (g !== gen) return;
        set({
          consent: 'needed',
          consentError:
            e instanceof NotSignedIn
              ? FAILURE_TEXT.auth
              : '同意を保存できませんでした。もう一度押してください。',
        });
      }
    },
    blockOf,
    setDraft(text) {
      if (text !== state.draft) set({ draft: text });
    },
    send(text, ctx) {
      if (state.turn || state.consent !== 'granted') return null;
      const b = blockOf(text, ctx);
      if (b) return b;
      if (text === state.draft) set({ draft: '' });
      void run(text, ctx);
      return null;
    },
    stop() {
      running?.ctl.abort();
    },
    retry(ctx) {
      const f = state.failed;
      if (!f || state.turn || state.consent !== 'granted') return;
      if (blockOf(f.text, ctx)) return;
      void run(f.text, ctx);
    },
    newConversation() {
      if (state.turn) return;
      if (state.entries.length === 0 && !state.failed) return;
      set({ undo: state.entries, entries: [], failed: null });
      announce('新しい会話にしました。');
    },
    undoNew() {
      if (!state.undo || state.turn) return;
      set({ entries: state.undo, undo: null });
    },
    reset() {
      gen += 1;
      running?.ctl.abort();
      running = null;
      consentLoading = null;
      usageLoading = false;
      usageAgain = false;
      state = INITIAL_CHAT;
      for (const fn of subs) fn(state);
    },
  };
}
