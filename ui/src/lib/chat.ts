// AI チャットの画面（#303。設計書 C88・ADR-0029）の純関数。DOM・通信・時刻を持たない。
// - 会話は画面が持ち、毎回全部送る（API は状態を持たない）。AI の発言は done の content のまま持ち、次の要求では最後の
//   本人の文より前の AI の発言から考える過程の block を落とす（requestMessages。ADR-0029 の決定 4 が許す形。落とすと空に
//   なる発言は落とさない）
// - 文脈は今いる画面の名前の列挙と、取引の 4 画面なら取引の ID・まとまりの画面ならまとまりの ID だけ（chatContextOf）
// - 送れない理由（sendBlock）・失敗の種類と文（failureOfStatus・failureOfCode・FAILURE_TEXT）・決定キー（isSendKey）・
//   質問の例（chatPresets）・同意の文・利用状況の 1 行（chatUsageLine）
import type { AiUsageBody } from './ai-usage';
import type { AssistantBlock, ChatPhase } from './chat-stream';
import { isEnterCommit } from './keyboard';
import type { Route, RouteName } from './routes';

export const CHAT_PATH = '/api/chat';
export const CHAT_CONSENT_PATH = '/api/chat/consent';
/** 同意の版（API の chat.CONSENT_VERSION と同じ。同意の文を変えたら両方を上げる） */
export const CHAT_CONSENT_VERSION = 1;
/** 本人の文の字数の上限（API の chat_request.MAX_USER_TEXT） */
export const MAX_USER_TEXT = 2_000;
/** 発言の数の上限（API の chat_request.MAX_MESSAGES） */
export const MAX_MESSAGES = 40;
/** 本文のバイト数の上限（API の chat_request.MAX_BODY_BYTES）。送る前に見るのは余裕を引いた値 */
export const MAX_BODY_BYTES = 28 * 1024;
const BODY_MARGIN = 1024;
/** 画面の側の時間の上限（ms）。API の締め切り 40 秒 + 後始末 8 秒 + 精算の余裕 */
export const CHAT_TIMEOUT_MS = 75_000;

export const CHAT_TITLE = 'AI に聞く';
/** 入口のボタンの読み上げの名前 */
export const CHAT_BUTTON_LABEL = 'AI に聞く';
export const CHAT_SHEET_ID = 'chat-sheet';
export const CHAT_INPUT_ID = 'chat-input';

// ── 会話の形（API の本文と同じ） ──

export interface UserMessage {
  readonly role: 'user';
  readonly content: readonly [{ readonly type: 'text'; readonly text: string }];
}
export interface AssistantMessage {
  readonly role: 'assistant';
  readonly content: readonly AssistantBlock[];
}
export type ChatMessage = UserMessage | AssistantMessage;

export const userMessage = (text: string): UserMessage => ({
  role: 'user',
  content: [{ type: 'text', text }],
});

/** AI の発言の見える文（文の block をつなげたもの） */
export function answerText(content: readonly AssistantBlock[]): string {
  return content
    .flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join('')
    .trim();
}

const isThinking = (b: AssistantBlock) => b.type === 'thinking' || b.type === 'redacted_thinking';

/** 最後の本人の文の位置（道具の結果でない本人の発言。#303 では本人の発言はすべて文） */
function lastUserText(messages: readonly ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]?.role === 'user') return i;
  return -1;
}

/**
 * 次の要求に載せる会話: 最後の本人の文より前の AI の発言から考える過程の block を落とす（落とすと空になる発言は落とさない）。
 * それより後の AI の発言（道具の往復の途中。#305）は変えずに戻す
 */
export function requestMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  const keepFrom = lastUserText(messages);
  return messages.map((m, i) => {
    if (m.role !== 'assistant' || i >= keepFrom) return m;
    const kept = m.content.filter((b) => !isThinking(b));
    return kept.length > 0 && kept.length !== m.content.length ? { ...m, content: kept } : m;
  });
}

// ── 文脈 ──

export type ChatScreen = Exclude<RouteName, 'login' | 'parts'>;

export interface ChatContext {
  readonly screen: ChatScreen;
  readonly tradeId?: string;
  readonly groupId?: string;
}

/** 今いる画面 → 要求の文脈（ログイン・開発の見本は null = 添えない） */
export function chatContextOf(route: Route): ChatContext | null {
  switch (route.name) {
    case 'login':
    case 'parts':
      return null;
    case 'trade':
    case 'tradeEdit':
    case 'tradeFields':
    case 'tradeComment':
      return { screen: route.name, tradeId: route.id };
    case 'tradeGroup':
      return { screen: route.name, groupId: route.id };
    default:
      return { screen: route.name };
  }
}

export interface ChatBody {
  readonly messages: readonly ChatMessage[];
  readonly context?: ChatContext;
}

/** 要求の本文 */
export function requestBody(messages: readonly ChatMessage[], ctx: ChatContext | null): ChatBody {
  const m = requestMessages(messages);
  return ctx ? { messages: m, context: ctx } : { messages: m };
}

/** 本文の UTF-8 のバイト数 */
export const bodyBytes = (body: ChatBody): number =>
  new TextEncoder().encode(JSON.stringify(body)).length;

// ── 送れない理由 ──

export type SendBlock =
  /** 欄が空・空白だけ */
  | { readonly kind: 'empty' }
  /** 2,000 字を超えた */
  | { readonly kind: 'tooLong'; readonly length: number }
  /** 会話が長い（発言の数・本文の大きさ） */
  | { readonly kind: 'conversationLong' }
  /** 今日の会話の回数の上限に届いた */
  | { readonly kind: 'limit' };

export interface SendInput {
  readonly text: string;
  /** 今の会話の発言の数（送る文を足す前） */
  readonly messages: number;
  /** 送る文を足した本文のバイト数 */
  readonly bytes: number;
  /** 利用状況で今日の会話の回数の上限に届いている */
  readonly limitReached: boolean;
}

export function sendBlock(i: SendInput): SendBlock | null {
  if (i.limitReached) return { kind: 'limit' };
  if (i.text.trim() === '') return { kind: 'empty' };
  if (i.text.length > MAX_USER_TEXT) return { kind: 'tooLong', length: i.text.length };
  if (i.messages + 1 > MAX_MESSAGES || i.bytes > MAX_BODY_BYTES - BODY_MARGIN)
    return { kind: 'conversationLong' };
  return null;
}

const group = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export const NEW_CONVERSATION = '新しい会話';
export const CONVERSATION_LONG_TEXT = `会話が長くなりました。［${NEW_CONVERSATION}］ で始めてください。`;

export function blockText(b: SendBlock): string {
  switch (b.kind) {
    case 'empty':
      return '質問を入力してください。';
    case 'tooLong':
      return `${group(MAX_USER_TEXT)} 字までです（今 ${group(b.length)} 字）。`;
    case 'conversationLong':
      return CONVERSATION_LONG_TEXT;
    case 'limit':
      return '今日の会話の上限に届きました。日本時間の 0:00 にリセットされます。';
  }
}

/** 発言の欄の keydown で送るか（Enter。Shift+Enter は改行・変換中は送らない） */
export function isSendKey(e: {
  readonly key: string;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}): boolean {
  return isEnterCommit(e.key, e.isComposing === true, e.keyCode ?? 0) && e.shiftKey !== true;
}

// ── 失敗 ──

export type ChatFailure =
  | 'limited'
  | 'busy'
  | 'consent'
  | 'auth'
  | 'unavailable'
  /** 400: 本文が大きい（予約額の天井・本文の上限） */
  | 'tooLarge'
  /** 400: 文脈（画面の名前・ID）の誤り */
  | 'badContext'
  /** 400: ほかの形の誤り */
  | 'invalid'
  /** done の答えが空（refusal など。履歴に足さない） */
  | 'noAnswer'
  | 'network'
  | 'timeout'
  | 'maxTokens'
  | 'upstream'
  | 'incomplete'
  | 'stopped'
  | 'other';

export const FAILURE_TEXT: Readonly<Record<ChatFailure, string>> = {
  limited: '今日の AI の上限に届きました。日本時間の 0:00 にリセットされます。',
  busy: 'いま AI が混み合っています。少し待ってから、もう一度送ってください。',
  consent: '同意が済んでいなかったため、送りませんでした。同意の後に、もう一度送ってください。',
  auth: 'ログインが切れました。もう一度ログインしてください。',
  unavailable: 'AI チャットはいま使えません。時間をおいてもう一度試してください。',
  tooLarge: CONVERSATION_LONG_TEXT,
  badContext: '今の画面の情報を送れませんでした。再読み込みしてから、もう一度送ってください。',
  invalid: `送れませんでした。［${NEW_CONVERSATION}］ で始めてください。`,
  noAnswer: 'この質問には答えられませんでした。聞き方を変えて、もう一度送ってください。',
  network: '通信できませんでした。電波の良い所でもう一度送ってください。',
  timeout: '時間内に答えが返りませんでした。もう一度送ってください。',
  maxTokens: '答えが長くなり、途中で止まりました。質問を分けて、もう一度送ってください。',
  upstream: 'AI の提供元から答えを受け取れませんでした。少し待ってから、もう一度送ってください。',
  incomplete: '答えが途中で切れました。もう一度送ってください。',
  stopped: '止めました。',
  other: '答えを受け取れませんでした。もう一度送ってください。',
};

/** 400 の本文の最初の issue（場所と種類。API の chat_request.Bad.issue） */
export interface ChatIssue {
  readonly field: string;
  readonly kind: string;
}

/** 応答の状態（SSE でない応答）と本文の error・最初の issue → 失敗の種類 */
export function failureOfStatus(
  status: number,
  error: unknown,
  issue: ChatIssue | null = null,
): ChatFailure {
  if (status === 401) return 'auth';
  if (status === 403) return error === 'consent_required' ? 'consent' : 'other';
  if (status === 429) return error === 'chat_busy' ? 'busy' : 'limited';
  if (status === 503) return 'unavailable';
  if (status === 400) {
    if (issue?.kind === 'tooLarge' || (issue?.kind === 'count' && issue.field === 'messages'))
      return 'tooLarge';
    if (issue?.field.startsWith('context')) return 'badContext';
    return 'invalid';
  }
  return 'other';
}

/**
 * done の content → 履歴に足す AI の発言の content。空白だけの文の block を落とし、見える文が残らなければ null（履歴に
 * 足さない = 次の要求が API の本文の検査（AI の発言は 1 block 以上・文は空白だけ不可）で 400 にならない）
 */
export function doneContent(content: readonly AssistantBlock[]): AssistantBlock[] | null {
  const kept = content.filter((b) => b.type !== 'text' || b.text.trim() !== '');
  return answerText(kept) === '' ? null : kept;
}

/** SSE の error の符号 → 失敗の種類 */
export function failureOfCode(code: string): ChatFailure {
  if (code === 'timeout') return 'timeout';
  if (code === 'max_tokens') return 'maxTokens';
  if (code.startsWith('upstream_')) return 'upstream';
  return 'other';
}

/** ［もう一度］ を出すか（ログインの失敗はログインで直す。同意の失敗は同意の後の会話の段で出す） */
export const canRetry = (f: ChatFailure): boolean => f !== 'auth';

// ── 進み具合 ──

export type TurnPhase = 'sending' | 'accepted' | ChatPhase;

export const PHASE_TEXT: Readonly<Record<TurnPhase, string>> = {
  sending: '送っています',
  accepted: '考えています',
  thinking: '考えています',
  writing: '書いています',
  tool: '調べています',
};

// ── 同意 ──

export const CONSENT_LEAD = 'AI に聞く前に、送るものを確認してください。';
export const CONSENT_ITEMS: readonly string[] = [
  'AI の提供元（Anthropic）へ送るのは、あなたが書いた質問と、この会話の前の発言、今いる画面の名前（取引の画面では取引の ID、両建てのまとまりの画面ではまとまりの ID）です。',
  '会話はこのアプリに保存しません。シートを閉じても、アプリを開いている間は残ります。再読み込み・ログアウトで消えます。',
  '会話の回数と金額（目安）には 1 日の上限があります。金額は決済明細の読み取りと合わせて数えます。',
];
export const CONSENT_AGREE = '同意して始める';
export const CONSENT_SAVING = '保存しています…';
export const CONSENT_LOAD_FAILED = '同意の状態を読み込めませんでした。もう一度試してください。';
export const CONSENT_SAVE_FAILED = '同意を保存できませんでした。もう一度押してください。';

// ── 質問の例 ──

type PresetGroup =
  | 'home'
  | 'record'
  | 'edit'
  | 'trades'
  | 'trade'
  | 'review'
  | 'settings'
  | 'glossary';

// 使い方・用語・判定の決まりの質問だけ（答えの根拠の節が使い方の文書・判定の決まり・用語集にある。#304。
// 例ごとの根拠の節は tests/ui/user-guide.test.ts が文書の目次と突き合わせる）
const PRESETS: Readonly<Record<PresetGroup, readonly string[]>> = {
  home: [
    'このアプリの使い方を教えてください',
    '計画どおりの勝ちと危ない勝ちの違いは何ですか',
    'R とは何ですか',
  ],
  record: [
    '記録するときのスクショの入れ方を教えてください',
    'エントリーした後に決めた LC はどう入力しますか',
    '「LC を動かしたか」はどう答えればよいですか',
  ],
  edit: [
    '編集の画面で直せる欄を教えてください',
    '「今の値と比べる」とは何ですか',
    '「LC を入る前に決めていたか」とは何ですか',
  ],
  trades: [
    '一覧の判定の印の意味を教えてください',
    '危ない勝ちとは何ですか',
    'R が「—」になるのはなぜですか',
  ],
  trade: [
    'この画面の見方を教えてください',
    'B 悪い損失になるのはどんなときですか',
    'LC の物差しの見方を教えてください',
  ],
  review: [
    '振り返りの画面の見方を教えてください',
    '規律コストとは何ですか',
    '計画どおり率とは何ですか',
  ],
  settings: [
    '許容リスクとは何ですか',
    '口座と資金の設定の仕方を教えてください',
    'AI チャットの上限を教えてください',
  ],
  glossary: [
    'LC と TP の違いは何ですか',
    '「時間足を変えたか」とは何ですか',
    '窓・滑りとは何ですか',
  ],
};

const PRESET_GROUP: Readonly<Record<ChatScreen, PresetGroup>> = {
  home: 'home',
  record: 'record',
  trades: 'trades',
  review: 'review',
  reviewTable: 'review',
  reviewTrades: 'review',
  trade: 'trade',
  tradeEdit: 'edit',
  tradeFields: 'trade',
  tradeComment: 'trade',
  tradeGroup: 'trade',
  settings: 'settings',
  settingsAccounts: 'settings',
  settingsInstruments: 'settings',
  settingsAiUsage: 'settings',
  settingsEmotions: 'settings',
  settingsExport: 'settings',
  glossary: 'glossary',
};

/** 開いた画面の質問の例（3 つ。数字を入れない = 答えの数字の出どころにしない） */
export function chatPresets(screen: ChatScreen | null): readonly string[] {
  return PRESETS[screen ? PRESET_GROUP[screen] : 'home'];
}

export const PRESETS_LEAD = '使い方・言葉の意味・判定の決まりを聞けます。';

// ── 利用状況 ──

const usd = (micro: number) =>
  `${group(Math.floor(Math.max(micro, 0) / 1_000_000))}.${String(
    Math.floor((Math.max(micro, 0) % 1_000_000) / 10_000),
  ).padStart(2, '0')} USD`;

/** 会話のシートの下の小さな 1 行（今日の会話の残りの回数と、金額の残り。上限を受けない利用者は使った回数だけ） */
export function chatUsageLine(u: AiUsageBody): string {
  const chat = u.chat;
  if (u.bypass || u.limits.userMicroUsd === null || !chat || chat.limit === null) {
    return `今日の会話 ${group(chat?.today ?? 0)} 回（上限なし）`;
  }
  const left = Math.max(chat.limit - chat.today, 0);
  return `今日の会話 あと ${group(left)} 回 · 金額（目安）あと ${usd(u.limits.userMicroUsd - u.today.microUsd)}`;
}

/** 利用状況で今日の会話の回数の上限に届いているか */
export const chatLimitReached = (u: AiUsageBody | null): boolean => u?.chat?.blocked === true;
