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
// - 読むだけの道具（#305）: done が道具を待つ終わり方（stop_reason tool_use）なら、画面が道具を実行し（chat-tool-runner.ts。
//   GET だけ）、結果を付けて続きの要求を送る（本人の文の後 4 回まで。4 回目は実行せず tool_limit）。取引・振り返りの画面では
//   送る前に道具を 1 つ計算して文脈に入れる（precompute）。道具の往復の発言は履歴に hidden で残し（次の要求に載せる）、見える
//   のは本人の文と答えだけ。答えの entry に、この発言で読んだ値（facts = 数字の照らす元）と取引（refs = 札）を持つ
// - ［この取引を振り返る］（ask。8.1 の聞き取り）: 同意がまだなら同意の後に送る
// - 入力の案（#306）: 記録する・編集の画面では今の下書きを文脈 draft に添える（置き場 chat-fill-host.ts に登録された controller
//   から読む）。AI の suggest_fields は画面が下書きと照らして案のカードにし（chat-fill.ts。下書きは変えない）、答えの entry の
//   fill に持つ。［入れる］・［全部入れる］（applyFill）を押したときだけ controller の update で下書きへ入れ、［元に戻す］
//   （undoFill）は入れた値のままの欄だけ戻す。保存は本人の ［記録する］・［保存］ だけ
import { type AiUsageBody, parseAiUsage } from './ai-usage';
import { AI_USAGE_PATH } from './ai-usage-controller';
import { NotSignedIn } from './api';
import {
  type AssistantMessage,
  answerText,
  bodyBytes,
  CHAT_CONSENT_PATH,
  CHAT_CONSENT_VERSION,
  CHAT_PATH,
  CHAT_TIMEOUT_MS,
  type ChatBody,
  type ChatContext,
  type ChatFailure,
  type ChatIssue,
  type ChatMessage,
  chatLimitReached,
  DRAFT_FORM_OF,
  doneContent,
  FAILURE_TEXT,
  failureOfCode,
  failureOfStatus,
  MAX_BODY_BYTES,
  MAX_MESSAGES,
  type PrecomputedItem,
  requestBody,
  type SendBlock,
  sendBlock,
  type ToolResultMessage,
  type TurnPhase,
  userMessage,
} from './chat';
import {
  checkSuggestion,
  type FillItem,
  type FillSet,
  type FillView,
  fillAction,
  applicable as fillApplicable,
  fillItemOf,
  mergeItems,
  parseSuggestInput,
  type Rejected,
  rawOf,
  rejectText,
  SUGGEST_TOOL,
  type SuggestField,
  suggestResultText,
  type UndoEntry,
  undoable,
  type WireDraft,
  wireDraftOf,
} from './chat-fill';
import { type CurrentTarget, type FillHost, slotOf } from './chat-fill-host';
import { type AssistantBlock, isAbort, readChatStream } from './chat-stream';
import { chatPlainText } from './chat-text';
import { createToolRunner, type ToolOutcome, type ToolRunner } from './chat-tool-runner';
import { errorText, MAX_TOOL_ROUNDS, type TradeRef } from './chat-tools';
import { ymdOf, ymdText } from './period';
import { type ApiFn, JSON_HEADERS } from './request';

export type ConsentState = 'unknown' | 'checking' | 'needed' | 'saving' | 'granted' | 'failed';

/** 履歴の 1 件（表示の文と、次の要求に載せる発言） */
export interface ChatEntry {
  readonly id: number;
  readonly message: ChatMessage;
  /** 見える文（本人の文・AI の答えの文） */
  readonly text: string;
  /** 道具の往復の発言（次の要求に載せるが、画面に出さない。#305） */
  readonly hidden?: true;
  /** この答えの発言で読んだ道具の結果・計算した結果（数字の照らす元。#305） */
  readonly facts?: readonly unknown[];
  /** この答えの発言の道具の結果に出た取引（札。#305） */
  readonly refs?: readonly TradeRef[];
  /** この答えの発言で AI が出した入力の案（カード。#306） */
  readonly fill?: FillSet;
}

/** 会話の札の中身（entries と流れの途中の発言に出た取引。ID → 要約） */
export function refsMap(
  entries: readonly ChatEntry[],
  more: readonly TradeRef[] = [],
): ReadonlyMap<string, TradeRef> {
  const out = new Map<string, TradeRef>();
  for (const e of entries) for (const r of e.refs ?? []) out.set(r.id, r);
  for (const r of more) out.set(r.id, r);
  return out;
}

export interface ChatTurn {
  readonly text: string;
  readonly phase: TurnPhase;
  /** 流れの途中の答えの文 */
  readonly partial: string;
  /** 押した時刻（ms。経過秒の表示） */
  readonly startedAt: number;
  /** この発言で読んだ取引（流れの途中の札。無い = まだ読んでいない） */
  readonly refs?: readonly TradeRef[];
}

export interface ChatFailed {
  readonly text: string;
  readonly partial: string;
  readonly failure: ChatFailure;
  /** 聞き取りの発言（［もう一度］ で同じ印で送り直す。印はその取引の詳細にいるときだけ付け直す） */
  readonly mode?: ChatContext['mode'];
  readonly tradeId?: string;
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
  /**
   * 今開いている下書き（記録する・編集の画面）の場所（chat-fill-host.ts の slotOf。入力の途中でなければ null）。案のカードを
   * 押せるのは、案を出した下書きの場所と同じときだけ（#306。明細の次の行・保存・読み直しで替わる = レビュー B1）
   */
  readonly fillTarget: string | null;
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
  fillTarget: null,
};

export interface ChatDeps {
  readonly api: ApiFn;
  /** 読むだけの道具の実行（テストは差し替える。無ければ api で作る） */
  readonly runner?: ToolRunner;
  /** 消した印の取引（道具の集計から外す） */
  readonly hidden?: () => ReadonlySet<string>;
  /** 入力の案の置き場（記録する・編集の画面の下書き。#306。無ければ下書きを添えず、案の道具は no_draft） */
  readonly fill?: FillHost;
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
  /**
   * 決まった発言を送る（［この取引を振り返る］。#305）。同意がまだ・読み込み中なら同意の後に送る。送っている間は何もしない
   */
  ask(text: string, ctx: ChatContext | null): void;
  /**
   * 案のカードの ［入れる］（fields = 1 つ）・［全部入れる］（省く = まだ入れていない案すべて）。押した時点の下書きで欄の検査を
   * 通る値だけ controller の update で入れる（#306）。案を出した下書きの画面にいなければ何もしない
   */
  applyFill(entryId: number, fields?: readonly SuggestField[]): void;
  /** 案のカードの ［元に戻す］: 入れた値のままの欄だけ、入れる前の値に戻す */
  undoFill(entryId: number): void;
  newConversation(): void;
  undoNew(): void;
  /** ログアウト: すべて捨てる（同意の状態も読み直す） */
  reset(): void;
}

type Outcome =
  | {
      readonly kind: 'done';
      readonly content: readonly AssistantBlock[];
      readonly stopReason: string | null;
    }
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
  const runner =
    deps.runner ??
    createToolRunner({ api: deps.api, now, ...(deps.hidden ? { hidden: deps.hidden } : {}) });
  /** 同意の後に送る決まった発言（ask） */
  let pending: { text: string; ctx: ChatContext | null } | null = null;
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

  // 入力の案（#306）: 今開いている下書き
  const fillHost = deps.fill;
  const fillNow = () => slotOf(fillHost?.current() ?? null);
  state = { ...state, fillTarget: fillNow() };
  fillHost?.subscribe(() => {
    const id = fillNow();
    if (id !== state.fillTarget) set({ fillTarget: id });
  });
  /** 今の画面の下書き（記録する・編集の画面で、置き場の下書きの形が画面に合い、入力の途中のときだけ） */
  const fillFor = (ctx: ChatContext | null): CurrentTarget | null => {
    const cur = fillHost?.current() ?? null;
    if (!cur || !ctx || DRAFT_FORM_OF[ctx.screen] !== cur.form) return null;
    return cur.target.getState().phase === 'editing' ? cur : null;
  };
  const viewOf = (cur: CurrentTarget): FillView => {
    const st = cur.target.getState();
    return { draft: st.draft, read: st.read, readAfter: (a) => cur.target.readAfter(a) };
  };
  /** 案の道具を画面で実行する（下書きと照らしてカードにするだけ。下書きは変えない） */
  const runSuggest = (
    input: unknown,
    cur: CurrentTarget | null,
  ): { readonly outcome: ToolOutcome; readonly items: readonly FillItem[] } => {
    if (!cur)
      return { outcome: { content: errorText('no_draft'), isError: true, refs: [] }, items: [] };
    const parsed = parseSuggestInput(input);
    if (!parsed)
      return { outcome: { content: errorText('bad_input'), isError: true, refs: [] }, items: [] };
    const view = viewOf(cur);
    const items: FillItem[] = [];
    const rejected: Rejected[] = [...parsed.rejected];
    for (const sg of parsed.suggestions) {
      const why = checkSuggestion(sg, view);
      if (why) rejected.push({ field: sg.field, why });
      else items.push(fillItemOf(sg, view));
    }
    return {
      outcome: { content: suggestResultText(items.length, rejected), isError: false, refs: [] },
      items,
    };
  };
  /** 案の組を替える（答えの entry の fill） */
  const setFill = (entryId: number, fill: FillSet) =>
    set({ entries: state.entries.map((e) => (e.id === entryId ? { ...e, fill } : e)) });
  /** 案を出した下書きが今開いていて、入力の途中か（場所が同じ = 同じ取引・同じ行・同じ世代） */
  const fillTargetOf = (fill: FillSet): CurrentTarget | null => {
    const cur = fillHost?.current() ?? null;
    return slotOf(cur) === fill.target ? cur : null;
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

  const fail = (text: string, partial: string, failure: ChatFailure, ctx: ChatContext | null) => {
    set({
      turn: null,
      failed: {
        text,
        partial,
        failure,
        ...(ctx?.mode ? { mode: ctx.mode, ...(ctx.tradeId ? { tradeId: ctx.tradeId } : {}) } : {}),
      },
      ...(failure === 'consent' ? { consent: 'needed' as const } : {}),
    });
    announce(FAILURE_TEXT[failure]);
  };

  /** 1 本の要求を送り、SSE を読む（止める・時間の上限は要求ごと）。partial は届いた文を足していく */
  const post = async (
    body: ChatBody,
    g: number,
    me: { ctl: AbortController; why: ChatFailure | null },
    onText: (piece: string) => void,
  ): Promise<Outcome> => {
    const timer = setTimer(() => {
      me.why = 'timeout';
      me.ctl.abort();
    }, CHAT_TIMEOUT_MS);
    let outcome = { kind: 'fail', failure: 'incomplete' } as Outcome;
    try {
      const res = await call(CHAT_PATH, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
        signal: me.ctl.signal,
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
                set({ turn: { ...t, phase: t.phase === 'tool' ? 'tool' : 'accepted' } });
                break;
              case 'progress':
                set({ turn: { ...t, phase: ev.phase } });
                break;
              case 'text':
                onText(ev.text);
                break;
              case 'tool_use':
                break;
              case 'done':
                // 道具を待つ終わり方（#305）は画面が道具を実行して続きを送る。見える文の無い答えは履歴に足さない（doneContent）
                outcome = { kind: 'done', content: ev.content, stopReason: ev.stopReason };
                break;
              case 'error':
                outcome = { kind: 'fail', failure: failureOfCode(ev.code) };
                break;
              case 'incomplete':
                outcome = { kind: 'fail', failure: 'incomplete' };
                break;
            }
          },
          me.ctl.signal,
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
    if (me.why) outcome = { kind: 'fail', failure: me.why };
    return outcome;
  };

  const run = async (text: string, given: ChatContext | null) => {
    // 今日の日付は送るときに入れ直す（日をまたいで同じ画面にいても、道具の期間と同じ日にする。#305 のレビュー指摘 7）
    const ctx: ChatContext | null =
      given && given.today !== undefined ? { ...given, today: ymdText(ymdOf(now())) } : given;
    const g = gen;
    const ctl = new AbortController();
    const me = { ctl, why: null as ChatFailure | null };
    running = me;
    runner.begin();
    // 記録する・編集の画面の今の下書き（#306。送る前に 1 回組む。道具の往復の間はシートが開いていて下書きは変わらない）
    const cur = fillFor(ctx);
    const curSlot = slotOf(cur);
    const wdraft: WireDraft | undefined = cur
      ? wireDraftOf(cur.form, cur.target.getState().draft, cur.target.getState().read)
      : undefined;
    let fillItems: readonly FillItem[] = [];
    const history = state.entries.map((e) => e.message);
    set({
      turn: { text, phase: 'sending', partial: '', startedAt: now(), refs: [] },
      failed: null,
      undo: null,
    });
    let partial = '';
    const onText = (piece: string) => {
      partial += piece;
      const t = state.turn;
      if (t) set({ turn: { ...t, phase: 'writing', partial } });
    };
    // この発言で読んだ値（数字の照らす元）と取引（札）
    const facts: unknown[] = [];
    const refs: TradeRef[] = [];
    const note = (o: ToolOutcome) => {
      if (o.isError) return;
      try {
        facts.push(JSON.parse(o.content) as unknown);
      } catch {
        // 結果は runner が JSON にしている（読めなければ照らさない）
      }
      refs.push(...o.refs);
      const t = state.turn;
      if (t) set({ turn: { ...t, refs: [...refs] } });
    };

    // 送る前に計算する道具（#305。取引の画面の trade_detail・振り返りの今の期間の review_period）
    let pre: PrecomputedItem[] = [];
    if (ctx?.precompute) {
      const o = await runner.run(ctx.precompute.name, ctx.precompute.input);
      if (g !== gen || running !== me) return;
      if (me.ctl.signal.aborted) {
        running = null;
        fail(text, '', 'stopped', ctx);
        return;
      }
      if (!o.isError) {
        pre = [{ name: ctx.precompute.name, input: ctx.precompute.input, result: o.content }];
        note(o);
      }
    }

    const msgs: ChatMessage[] = [...history, userMessage(text)];
    const turnMsgs: ChatMessage[] = [userMessage(text)];
    const shownParts: string[] = [];
    let rounds = 0;
    let outcome: Outcome = { kind: 'fail', failure: 'incomplete' };
    for (;;) {
      // 計算した結果は続きの要求にも同じものを送る（API は文脈を最後の本人の文に毎回足す = 続きでも上流から消えない。
      // レビュー B2。#305）。入れると大きすぎるときは、その要求から結果なしで送る（AI が道具で読む）
      let body = requestBody(msgs, ctx, pre, wdraft);
      if (pre.length > 0 && bodyBytes(body) > MAX_BODY_BYTES) {
        pre = [];
        body = requestBody(msgs, ctx, [], wdraft);
      }
      if (bodyBytes(body) > MAX_BODY_BYTES || msgs.length > MAX_MESSAGES) {
        outcome = { kind: 'fail', failure: 'tooLarge' };
        break;
      }
      outcome = await post(body, g, me, onText);
      if (g !== gen || running !== me) return;
      if (outcome.kind !== 'done' || outcome.stopReason !== 'tool_use') break;
      // 道具の往復（#305）: 画面で実行して結果を続きの要求で返す。4 回目は実行せず tool_limit（ここまでで答えさせる）
      const content = outcome.content.filter((b) => b.type !== 'text' || b.text.trim() !== '');
      const uses = content.filter(
        (b): b is Extract<AssistantBlock, { type: 'tool_use' }> => b.type === 'tool_use',
      );
      if (uses.length === 0) {
        outcome = { kind: 'fail', failure: 'other' };
        break;
      }
      // tool_limit を返した後もまだ道具を呼んだ: 5 回目の続きは API が断るので送らない（指摘 4）
      if (rounds >= MAX_TOOL_ROUNDS) {
        outcome = { kind: 'fail', failure: 'noAnswer' };
        break;
      }
      const said = answerText(content);
      if (said !== '') shownParts.push(said);
      rounds += 1;
      const t = state.turn;
      if (t) set({ turn: { ...t, phase: 'tool' } });
      const results: ToolOutcome[] =
        rounds >= MAX_TOOL_ROUNDS
          ? uses.map(() => ({ content: errorText('tool_limit'), isError: true, refs: [] }))
          : await Promise.all(
              uses.map((u) => {
                if (u.name !== SUGGEST_TOOL) return runner.run(u.name, u.input);
                // 入力の案（#306）: 下書きと照らしてカードにするだけ（下書きは変えない）
                const r = runSuggest(u.input, cur);
                if (r.items.length > 0) fillItems = mergeItems(fillItems, r.items);
                return Promise.resolve(r.outcome);
              }),
            );
      if (g !== gen || running !== me) return;
      if (me.ctl.signal.aborted) {
        outcome = { kind: 'fail', failure: me.why ?? 'stopped' };
        break;
      }
      // 案の道具の結果は数字の照らす元にしない（読んだ取引・集計ではない）
      results.forEach((r, i) => {
        if (uses[i]?.name !== SUGGEST_TOOL) note(r);
      });
      const assistant: AssistantMessage = { role: 'assistant', content };
      const reply: ToolResultMessage = {
        role: 'user',
        content: uses.map((u, i) => {
          const r = results[i] as ToolOutcome;
          return r.isError
            ? { type: 'tool_result', tool_use_id: u.id, content: r.content, is_error: true }
            : { type: 'tool_result', tool_use_id: u.id, content: r.content };
        }),
      };
      msgs.push(assistant, reply);
      turnMsgs.push(assistant, reply);
      partial = partial === '' ? '' : `${partial}\n\n`;
    }
    running = null;
    const content = outcome.kind === 'done' ? doneContent(outcome.content) : null;
    if (content !== null && outcome.kind === 'done' && outcome.stopReason !== 'tool_use') {
      const shown = [...shownParts, answerText(content)].join('\n\n');
      const added: ChatEntry[] = turnMsgs.map((message, i) => {
        entryId += 1;
        if (i === 0) return { id: entryId, message, text };
        return { id: entryId, message, text: '', hidden: true as const };
      });
      entryId += 1;
      const ai: ChatEntry = {
        id: entryId,
        message: { role: 'assistant', content },
        text: shown,
        ...(facts.length > 0 ? { facts } : {}),
        ...(refs.length > 0 ? { refs } : {}),
        ...(cur && curSlot !== null && fillItems.length > 0
          ? { fill: { target: curSlot, form: cur.form, items: fillItems } }
          : {}),
      };
      set({ entries: [...state.entries, ...added, ai], turn: null, failed: null });
      const all = refsMap([...state.entries]);
      announce(`AI の答え: ${chatPlainText(shown, { refs: all })}`);
    } else {
      fail(text, partial, outcome.kind === 'fail' ? outcome.failure : 'noAnswer', ctx);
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
        // 同意の前に押した決まった発言（［この取引を振り返る］）は、同意の後に送る
        const p = pending;
        pending = null;
        if (p && !state.turn && !blockOf(p.text, p.ctx)) void run(p.text, p.ctx);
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
      // 聞き取りの発言は同じ印で送り直す（今の画面が取引の詳細のときだけ印が効く = wireContext）
      const c = f.mode && ctx && ctx.tradeId === f.tradeId ? { ...ctx, mode: f.mode } : ctx;
      if (blockOf(f.text, c)) return;
      void run(f.text, c);
    },
    ask(text, ctx) {
      if (state.turn) return;
      if (state.consent !== 'granted') {
        pending = { text, ctx };
        if (state.consent === 'unknown' || state.consent === 'failed') void loadConsent();
        return;
      }
      if (blockOf(text, ctx)) return;
      void run(text, ctx);
    },
    applyFill(entryId, fields) {
      const entry = state.entries.find((e) => e.id === entryId);
      const fill = entry?.fill;
      if (!fill) return;
      const cur = fillTargetOf(fill);
      if (!cur) return;
      const undo: UndoEntry[] = [];
      const items = fill.items.map((item): FillItem => {
        if (item.status !== 'pending' || (fields && !fields.includes(item.field))) return item;
        // 押した時点の下書きで検査する（前の案を入れた後の下書き）
        const view = viewOf(cur);
        const why = checkSuggestion(item, view);
        const action = fillAction(item.field, item.value);
        if (why !== null || action === null) {
          const err =
            why === 'invalid' && action && fillApplicable(item.field, view.read)
              ? view.readAfter(action).errors[item.field]
              : undefined;
          return { ...item, status: 'failed', note: rejectText(why ?? 'invalid', err) };
        }
        const before = rawOf(view.draft, item.field);
        // 入れる前の値・明細の印・触った印を覚える（［元に戻す］ で印ごと戻す。#306 のレビュー B2）
        const memo = cur.target.fillMemo([item.field]);
        // 印の値を先に覚える（update の知らせで描き直す画面が同じ値を読む）
        fillHost?.remember(fill.target, item.field, item.value);
        cur.target.update(action);
        undo.push({ field: item.field, before, value: item.value, memo });
        return { ...item, status: 'applied' };
      });
      setFill(entryId, {
        ...fill,
        items,
        ...(undo.length > 0 || fill.undo ? { undo: [...(fill.undo ?? []), ...undo] } : {}),
      });
      const done = items.filter(
        (i, k) => i.status === 'applied' && fill.items[k]?.status !== 'applied',
      );
      const failed = items.filter(
        (i, k) => i.status === 'failed' && fill.items[k]?.status !== 'failed',
      );
      const said = [
        done.length > 0
          ? `${done.map((i) => i.label).join('・')} に AI の案を入れました。保存はまだです。`
          : '',
        failed.length > 0
          ? `${failed.map((i) => i.label).join('・')} は入れられませんでした。`
          : '',
      ]
        .filter((t) => t !== '')
        .join('');
      if (said !== '') announce(said);
    },
    undoFill(entryId) {
      const entry = state.entries.find((e) => e.id === entryId);
      const fill = entry?.fill;
      if (!fill?.undo) return;
      const cur = fillTargetOf(fill);
      if (!cur) return;
      // 入れた値のままの欄だけ、入れる前の値・明細の印・触った印へ（入れた順の逆）
      for (const u of undoable(cur.target.getState().draft, fill.undo)) {
        fillHost?.forget(fill.target, u.field, u.value);
        if (u.memo) cur.target.restoreFill(u.memo as never, [u.field]);
        else {
          const a = fillAction(u.field, u.before);
          if (a) cur.target.update(a);
        }
      }
      const back = new Set(fill.undo.map((u) => u.field));
      const { undo: _gone, ...rest } = fill;
      setFill(entryId, {
        ...rest,
        items: fill.items.map((i) =>
          i.status === 'applied' && back.has(i.field) ? { ...i, status: 'pending' } : i,
        ),
      });
      announce('AI の案を入れる前の値に戻しました。');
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
      pending = null;
      runner.begin();
      consentLoading = null;
      usageLoading = false;
      usageAgain = false;
      fillHost?.reset();
      state = { ...INITIAL_CHAT, fillTarget: fillNow() };
      for (const fn of subs) fn(state);
    },
  };
}
