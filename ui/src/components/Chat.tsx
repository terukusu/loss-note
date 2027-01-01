// AI に聞く（#303。設計書 C88・ADR-0029・ui-guidelines 9.3）。どの画面からも開ける会話のシート。
// 3 層: 純関数（lib/chat.ts・chat-stream.ts・chat-text.ts）→ 通信と状態（lib/chat-controller.ts。殻に 1 つ）→ この部品。
// - ChatButton: 殻の上の帯の右の入口（アイコンのボタン・読み上げ「AI に聞く」）。文脈 ChatContext で開くことを頼む
// - ChatHost: アプリに 1 つの会話のシート（下のシートの部品 Sheet の見せ方 chat）。戻る・Esc・✕ で閉じる（会話は残る）。
//   画面が替わったら閉じる（説明のシートの ［用語集で見る］ で用語集へ移った）。描き直しは 1 フレームに 1 回にまとめる（流れの
//   途中の text ごとに描かない）
// - 答えの用語のリンク（#324）: 会話を閉じずに、上に説明のシート（components/InfoSheet.tsx の InfoHost。「i」と同じもの）を
//   重ねる。戻る・Esc・✕ で説明だけ閉じ、会話の同じ位置・押したリンクへ。修飾キー・中クリックは用語集の画面（href のまま）
// - 答えの取引の札（#323）: 会話の段を履歴に残したまま取引の詳細へ進む（router の push の keep）。押したときの会話の枠の位置と
//   札を控え（lib/chat-resume.ts）、戻るで会話の段に着いたら（current.resume が控えの札）動かさずに開き直し、位置とフォーカスを
//   戻す。今いる取引の札は会話を閉じるだけ
// - ChatBody・ChatAnswer・ChatButtonView は hook を持たない（テストは関数として呼ぶ）
// - 答えの文はテキストのノードと部品だけで組む（HTML として入れない。P11）。会話の枠は読み上げの領域にせず、答えが終わった
//   とき・失敗のときだけ読み上げの領域の文を替える
// - 答えの [[trade:ID]] は、この会話の道具の結果に出た取引だけ押せる札（取引の詳細へ。会話のシートを閉じる。#305）。道具の
//   結果を読んだ答えは、R・%・件数を読んだ値と照らし、合わない数に点線の印と答えの下の 1 行（chat-numbers.ts）。道具の往復の
//   発言（hidden）は描かない
import { type ComponentChildren, Fragment } from 'preact';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { signOutActive } from '../auth/session';
import { backLayers } from '../lib/back-layers';
import {
  blockText,
  CHAT_BUTTON_LABEL,
  CHAT_INPUT_ID,
  CHAT_SHEET_ID,
  CHAT_TITLE,
  type ChatContext as ChatRequestContext,
  CONSENT_AGREE,
  CONSENT_ITEMS,
  CONSENT_LEAD,
  CONSENT_SAVING,
  canRetry,
  chatLimitReached,
  chatPresets,
  chatUsageLine,
  FAILURE_TEXT,
  INTERVIEW_TEXT,
  interviewContext,
  isSendKey,
  MAX_USER_TEXT,
  NEW_CONVERSATION,
  PHASE_TEXT,
  PRESETS_LEAD,
  type SendBlock,
} from '../lib/chat';
import { ChatContext } from '../lib/chat-context';
import type { ChatController, ChatEntry, ChatState } from '../lib/chat-controller';
import { refsMap } from '../lib/chat-controller';
import {
  FILL_APPLIED,
  FILL_APPLY,
  FILL_APPLY_ALL,
  FILL_SAVE_NOTE,
  FILL_TITLE,
  FILL_UNDO,
  type FillSet,
  type SuggestField,
  unavailableText,
} from '../lib/chat-fill';
import {
  collectSources,
  type NumSources,
  UNVERIFIED_NOTE,
  UNVERIFIED_SR,
  unmatchedTokens,
} from '../lib/chat-numbers';
import { OPEN_SCREENS, type OpenScreen, openScreensOf } from '../lib/chat-open';
import {
  addParked,
  type ChatParked,
  conversationOf,
  isHereTrade,
  newBootId,
  parkedFor,
  parkToken,
  tradeHref,
} from '../lib/chat-resume';
import { type AnswerMarks, chatBlocks, type Inline, withoutCards } from '../lib/chat-text';
import type { TradeRef } from '../lib/chat-tools';
import type { GlossaryId } from '../lib/glossary';
import { glossaryHref } from '../lib/glossary-text';
import { InfoContext } from '../lib/info-context';
import { appResumeHolds, registerPlace } from '../lib/place-resume';
import { RECORD_STAGE_LAYER } from '../lib/record-screen';
import { Link, type PushKeep } from '../lib/router';
import { shouldInterceptClick } from '../lib/routes';
import '../styles/chat.css';
import { Button } from './Button';
import { Icon } from './Icon';
import { Sheet } from './Sheet';

// ── 入口 ──

export interface ChatButtonViewProps {
  readonly expanded: boolean;
  readonly onOpen: () => void;
}

/** 殻の上の帯の右の入口（hook なし） */
export function ChatButtonView(p: ChatButtonViewProps) {
  return (
    <button
      type="button"
      id="chat-open"
      class="iconbtn chatopen"
      aria-label={CHAT_BUTTON_LABEL}
      aria-haspopup="dialog"
      aria-controls={CHAT_SHEET_ID}
      aria-expanded={p.expanded ? 'true' : 'false'}
      onClick={p.onOpen}
    >
      <Icon name="sparkle" />
    </button>
  );
}

export function ChatButton() {
  const host = useContext(ChatContext);
  return <ChatButtonView expanded={host?.isOpen ?? false} onOpen={() => host?.open()} />;
}

// ── 答えの文 ──

/** 取引の札の押し方（#323。ChatHost が渡す。無ければ札は詳細へ進むだけ = 会話を閉じる onTerm） */
export interface TradeCardHooks {
  /** 今の画面のパス（今いる取引の札は閉じるだけ） */
  readonly here: string;
  /** 押した札の要素 → 会話の段を残す指定（位置と札を控える） */
  readonly keep: (card: HTMLElement) => PushKeep | undefined;
  /** 今いる取引の札: 会話を閉じる */
  readonly close: () => void;
}

/** 用語のリンクの素の押下（#324）: 用語の ID と押したリンク（説明のシートの頼み主・閉じたときのフォーカスの戻り先） */
export type TermLinkHook = (id: GlossaryId, link: HTMLElement) => void;

function TradeCard({
  part,
  onTerm,
  trade,
}: {
  readonly part: Extract<Inline, { kind: 'trade' }>;
  readonly onTerm?: (() => void) | undefined;
  readonly trade?: TradeCardHooks | undefined;
}) {
  const href = tradeHref(part.ref.id);
  const label = `取引の詳細: ${part.text}`;
  // 今いる取引の札は押すと会話を閉じるだけ（読み上げの名前も押した結果に合わせる。#323 のレビュー N7）
  if (trade && isHereTrade(part.ref.id, trade.here)) {
    return (
      <a
        class="chat__trade"
        href={href}
        aria-label={`${label}（表示中の取引。会話を閉じる）`}
        onClick={(e) => {
          if (!shouldInterceptClick(e)) return;
          e.preventDefault();
          trade.close();
        }}
      >
        {part.text}
      </a>
    );
  }
  let card: HTMLElement | null = null;
  return (
    <Link
      class="chat__trade"
      href={href}
      aria-label={label}
      onClick={(e) => {
        card = (e?.currentTarget as HTMLElement | null | undefined) ?? null;
        if (!trade) onTerm?.();
      }}
      keep={trade ? () => (card ? trade.keep(card) : undefined) : undefined}
    >
      {part.text}
    </Link>
  );
}

function InlineText({
  parts,
  from,
  onTerm,
  onTrade,
  onTermLink,
}: {
  readonly parts: readonly Inline[];
  readonly from?: string | undefined;
  readonly onTerm?: (() => void) | undefined;
  readonly onTrade?: TradeCardHooks | undefined;
  /** 用語のリンクの素の押下（#324。ChatHost が渡す = 会話の上に説明のシート。無ければ用語集へ進む = onTerm） */
  readonly onTermLink?: TermLinkHook | undefined;
}) {
  return (
    <>
      {parts.map((x, i) => {
        const body =
          x.kind === 'link' ? (
            onTermLink ? (
              // 会話の上に説明のシートを重ねる（#324。会話は閉じない）。行き先は用語集のまま = 修飾キー・中クリックはブラウザに任せる
              <a
                key={i}
                class="glink"
                href={glossaryHref(x.id, from)}
                data-term={x.id}
                onClick={(e) => {
                  if (!shouldInterceptClick(e)) return;
                  e.preventDefault();
                  onTermLink(x.id, e.currentTarget as HTMLElement);
                }}
              >
                {x.text}
              </a>
            ) : (
              <Link
                key={i}
                class="glink"
                href={glossaryHref(x.id, from)}
                onClick={() => onTerm?.()}
              >
                {x.text}
              </Link>
            )
          ) : x.kind === 'trade' ? (
            <TradeCard key={i} part={x} onTerm={onTerm} trade={onTrade} />
          ) : x.unverified ? (
            <span key={i} class="chat__unverified">
              {x.text}
              <span class="sr-only">{UNVERIFIED_SR}</span>
            </span>
          ) : (
            x.text
          );
        return x.bold ? <strong key={i}>{body}</strong> : body;
      })}
    </>
  );
}

export interface ChatAnswerProps {
  readonly text: string;
  /** 札（この会話の道具の結果に出た取引）と数字の照らす元（#305） */
  readonly marks?: AnswerMarks | undefined;
  /** 用語のリンクの ?from=（今の画面のパス） */
  readonly from?: string | undefined;
  /** 用語のリンクを押した（onTermLink が無いとき = 用語集へ進む前に会話のシートを閉じる） */
  readonly onTerm?: (() => void) | undefined;
  /** 取引の札の押し方（#323） */
  readonly onTrade?: TradeCardHooks | undefined;
  /** 用語のリンクの素の押下（#324。ChatHost が渡す = 会話の上に説明のシート。無ければ用語集へ進む = onTerm） */
  readonly onTermLink?: TermLinkHook | undefined;
}

/** 画面を開く札（#503）。取引の札と同じ進み方 = 会話の段を残して進み、戻ると会話を開き直す */
function OpenCard({
  screen,
  onTerm,
  trade,
}: {
  readonly screen: OpenScreen;
  readonly onTerm?: (() => void) | undefined;
  readonly trade?: TradeCardHooks | undefined;
}) {
  const s = OPEN_SCREENS[screen];
  let card: HTMLElement | null = null;
  return (
    <Link
      class="chat__trade chat__open"
      href={s.href}
      onClick={(e) => {
        card = (e?.currentTarget as HTMLElement | null | undefined) ?? null;
        if (!trade) onTerm?.();
      }}
      keep={trade ? () => (card ? trade.keep(card) : undefined) : undefined}
    >
      {s.label}
      <Icon name="chevron" />
    </Link>
  );
}

/** AI の答えの文（段落・箇条書き・強調・用語のリンク。hook なし） */
export function ChatAnswer(p: ChatAnswerProps) {
  const marks = p.marks ?? {};
  const unverified = marks.numbers
    ? unmatchedTokens(withoutCards(p.text), marks.numbers).length > 0
    : false;
  const opens = openScreensOf(p.text, p.onTrade?.here ?? p.from);
  return (
    <div class="chat__answer">
      {chatBlocks(p.text, marks).map((b, i) =>
        b.kind === 'p' ? (
          <p key={i}>
            {b.lines.map((l, j) => (
              <Fragment key={j}>
                {j > 0 ? <br /> : null}
                <InlineText
                  parts={l}
                  from={p.from}
                  onTerm={p.onTerm}
                  onTrade={p.onTrade}
                  onTermLink={p.onTermLink}
                />
              </Fragment>
            ))}
          </p>
        ) : b.kind === 'ul' ? (
          <ul key={i}>
            {b.items.map((l, j) => (
              <li key={j}>
                <InlineText
                  parts={l}
                  from={p.from}
                  onTerm={p.onTerm}
                  onTrade={p.onTrade}
                  onTermLink={p.onTermLink}
                />
              </li>
            ))}
          </ul>
        ) : (
          <ol key={i}>
            {b.items.map((l, j) => (
              <li key={j}>
                <InlineText
                  parts={l}
                  from={p.from}
                  onTerm={p.onTerm}
                  onTrade={p.onTrade}
                  onTermLink={p.onTermLink}
                />
              </li>
            ))}
          </ol>
        ),
      )}
      {opens.length > 0 ? (
        <div class="chat__opens">
          {opens.map((s) => (
            <OpenCard key={s} screen={s} onTerm={p.onTerm} trade={p.onTrade} />
          ))}
        </div>
      ) : null}
      {unverified ? <p class="chat__note">{UNVERIFIED_NOTE}</p> : null}
    </div>
  );
}

/** 会話の札と数字の照らす元（entries の道具の結果・本人の文。#305）。流れの途中の発言の札も足す */
export function conversationMarks(s: ChatState): {
  readonly refs: ReadonlyMap<string, TradeRef>;
  readonly numbers: NumSources | null;
} {
  const facts = s.entries.flatMap((e) => e.facts ?? []);
  const said = s.entries.filter((e) => e.message.role === 'user' && !e.hidden).map((e) => e.text);
  return {
    refs: refsMap(s.entries, s.turn?.refs ?? []),
    numbers: facts.length > 0 ? collectSources(facts, said) : null,
  };
}

/** 答えの entry の印（道具の結果を読んだ答えだけ数字を照らす） */
const entryMarks = (e: ChatEntry, m: ReturnType<typeof conversationMarks>): AnswerMarks => ({
  refs: m.refs,
  numbers: e.facts && e.facts.length > 0 ? m.numbers : null,
});

// ── 中身 ──

export interface ChatBodyProps {
  readonly state: ChatState;
  /** 開いた画面の文脈（質問の例を選ぶ） */
  readonly context: ChatRequestContext | null;
  /** 押した後の送れない理由（欄の下の 1 行） */
  readonly attempted: SendBlock | null;
  /** 送っている間の経過秒 */
  readonly elapsed: number;
  readonly from?: string | undefined;
  readonly onDraft: (text: string) => void;
  readonly onSend: (text: string) => void;
  /** 欄の書きかけを送る（今の書きかけは呼ぶ側が読む = 描いた値が 1 フレーム古くても打った文字を落とさない） */
  readonly onSubmit?: (() => void) | undefined;
  readonly onStop: () => void;
  readonly onRetry: () => void;
  readonly onAgree: () => void;
  readonly onReloadConsent: () => void;
  readonly onUndoNew: () => void;
  readonly onTerm?: (() => void) | undefined;
  /** 取引の札の押し方（#323。省けば札は会話を閉じて詳細へ） */
  readonly onTrade?: TradeCardHooks | undefined;
  /** 用語のリンクの素の押下（#324。ChatHost が渡す = 会話の上に説明のシート。無ければ用語集へ進む = onTerm） */
  readonly onTermLink?: TermLinkHook | undefined;
  readonly onRelogin?: (() => void) | undefined;
  /** 入力の案のカードの ［入れる］（fields = 1 つ）・［全部入れる］（省く）。#306 */
  readonly onApplyFill?: ((entryId: number, fields?: readonly SuggestField[]) => void) | undefined;
  /** 入力の案のカードの ［元に戻す］ */
  readonly onUndoFill?: ((entryId: number) => void) | undefined;
}

const REASON_ID = 'chat-reason';

export interface FillCardsProps {
  readonly entryId: number;
  readonly fill: FillSet;
  /** 案を出した下書きの画面にいる（押せる） */
  readonly available: boolean;
  readonly onApply?: ((entryId: number, fields?: readonly SuggestField[]) => void) | undefined;
  readonly onUndo?: ((entryId: number) => void) | undefined;
}

/**
 * 答えの下の入力の案のカード（#306。hook なし）。欄の名前・今の値 → 案の値・理由と ［入れる］。2 つ以上まだ入れていなければ
 * ［全部入れる］、入れた後は ［元に戻す］。案を出した下書きの画面にいないときは押せない形と理由の 1 行
 */
export function FillCards(p: FillCardsProps) {
  const { fill, available, entryId } = p;
  const pending = fill.items.filter((i) => i.status === 'pending');
  const noteId = `chat-fill-${entryId}-note`;
  const canPress = available && p.onApply !== undefined;
  return (
    <section class="chat__fill" aria-label={FILL_TITLE}>
      <ul class="chat__fill-list">
        {fill.items.map((i) => (
          <li key={i.field} class="chat__fill-item" data-status={i.status}>
            <p class="chat__fill-head">
              <span class="chat__fill-label">{i.label}</span>
              <span class="chat__fill-values">
                <span class="chat__fill-before">{i.before}</span>
                <span aria-hidden="true"> → </span>
                <span class="sr-only">から</span>
                <strong class="chat__fill-after">{i.after}</strong>
              </span>
            </p>
            <p class="chat__fill-reason">{i.reason}</p>
            {i.status === 'pending' ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={!canPress}
                {...(available ? {} : { describedBy: noteId })}
                label={`${i.label} に ${i.after} を入れる`}
                onClick={() => p.onApply?.(entryId, [i.field])}
              >
                {FILL_APPLY}
              </Button>
            ) : i.status === 'applied' ? (
              <p class="chat__fill-done">{FILL_APPLIED}</p>
            ) : (
              <p class="chat__fill-failed">{i.note}</p>
            )}
          </li>
        ))}
      </ul>
      <div class="chat__fill-actions">
        {pending.length >= 2 ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={!canPress}
            {...(available ? {} : { describedBy: noteId })}
            onClick={() => p.onApply?.(entryId)}
          >
            {FILL_APPLY_ALL}
          </Button>
        ) : null}
        {fill.undo && fill.undo.length > 0 ? (
          <Button
            variant="tonal"
            size="sm"
            icon="undo"
            disabled={!available || p.onUndo === undefined}
            {...(available ? {} : { describedBy: noteId })}
            onClick={() => p.onUndo?.(entryId)}
          >
            {FILL_UNDO}
          </Button>
        ) : null}
      </div>
      {!available ? (
        <p class="chat__note" id={noteId}>
          {unavailableText(fill.form)}
        </p>
      ) : fill.undo && fill.undo.length > 0 ? (
        <p class="chat__note">{FILL_SAVE_NOTE}</p>
      ) : null}
    </section>
  );
}

function UserBubble({ text, id }: { readonly text: string; readonly id?: string }) {
  return (
    <div class="chat__msg chat__msg--user" id={id}>
      <span class="sr-only">あなた: </span>
      <p class="chat__bubble">{text}</p>
    </div>
  );
}

function AiMessage(p: {
  readonly text: string;
  readonly from?: string | undefined;
  readonly onTerm?: (() => void) | undefined;
  readonly onTrade?: TradeCardHooks | undefined;
  /** 用語のリンクの素の押下（#324。ChatHost が渡す = 会話の上に説明のシート。無ければ用語集へ進む = onTerm） */
  readonly onTermLink?: TermLinkHook | undefined;
  readonly marks?: AnswerMarks | undefined;
  readonly children?: ComponentChildren;
}) {
  return (
    <div class="chat__msg chat__msg--ai">
      <span class="sr-only">AI: </span>
      {p.text ? (
        <ChatAnswer
          text={p.text}
          from={p.from}
          onTerm={p.onTerm}
          onTrade={p.onTrade}
          onTermLink={p.onTermLink}
          marks={p.marks}
        />
      ) : null}
      {p.children ?? null}
    </div>
  );
}

function Consent(p: ChatBodyProps) {
  const s = p.state;
  if (s.consent === 'unknown' || s.consent === 'checking') {
    return <p class="chat__lead">読み込んでいます…</p>;
  }
  if (s.consent === 'failed') {
    return (
      <div class="chat__consent">
        <p class="chat__error">{s.consentError ?? FAILURE_TEXT.other}</p>
        <Button variant="secondary" onClick={p.onReloadConsent}>
          再読み込み
        </Button>
      </div>
    );
  }
  const saving = s.consent === 'saving';
  return (
    <div class="chat__consent">
      <p class="chat__lead">{CONSENT_LEAD}</p>
      <ul class="chat__consent-items">
        {CONSENT_ITEMS.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      {s.consentError ? <p class="chat__error">{s.consentError}</p> : null}
      <Button variant="primary" block disabled={saving} onClick={p.onAgree}>
        {saving ? CONSENT_SAVING : CONSENT_AGREE}
      </Button>
    </div>
  );
}

function Composer(p: ChatBodyProps) {
  const s = p.state;
  const sending = s.turn !== null;
  // 今日の会話の上限は押す前から見せる（押せない形 + 理由。10.4 の 4）。字数の超えは打った時点から、空の欄は押した後だけ
  const limit = chatLimitReached(s.usage);
  const block: SendBlock | null = limit
    ? { kind: 'limit' }
    : s.draft.length > MAX_USER_TEXT
      ? { kind: 'tooLong', length: s.draft.length }
      : p.attempted;
  const reason = block ? blockText(block) : null;
  return (
    <form
      class="chat__composer"
      onSubmit={(e) => {
        e.preventDefault();
        if (!sending) (p.onSubmit ?? (() => p.onSend(s.draft)))();
      }}
    >
      <label class="sr-only" for={CHAT_INPUT_ID}>
        AI への質問
      </label>
      <textarea
        id={CHAT_INPUT_ID}
        class="chat__input"
        rows={1}
        enterkeyhint="send"
        placeholder="質問を入力"
        value={s.draft}
        aria-invalid={reason && !limit ? 'true' : undefined}
        aria-describedby={reason ? REASON_ID : undefined}
        onInput={(e) => p.onDraft((e.currentTarget as HTMLTextAreaElement).value)}
        onKeyDown={(e) => {
          if (!isSendKey(e)) return;
          e.preventDefault();
          if (!sending) (p.onSubmit ?? (() => p.onSend(s.draft)))();
        }}
      />
      {sending ? (
        <Button variant="secondary" class="chat__send" onClick={p.onStop}>
          止める
        </Button>
      ) : (
        <Button
          variant="primary"
          type="submit"
          class="chat__send"
          disabled={limit}
          {...(reason ? { describedBy: REASON_ID } : {})}
        >
          送る
        </Button>
      )}
      {reason ? (
        <p class="chat__reason" id={REASON_ID}>
          {reason}
        </p>
      ) : null}
      {s.usage ? <p class="chat__usage">{chatUsageLine(s.usage)}</p> : null}
    </form>
  );
}

/** 会話のシートの中身（同意の段・会話の段。hook なし） */
export function ChatBody(p: ChatBodyProps) {
  const s = p.state;
  // 読み上げの領域は段（同意 / 会話）の外の同じ位置に 1 つ（段が替わっても作り直さない）
  const announce = (
    <p key="announce" class="sr-only" role="status" aria-live="polite">
      {s.announce?.text ?? ''}
    </p>
  );
  if (s.consent !== 'granted') {
    return (
      <div class="chat">
        {announce}
        <Consent {...p} />
      </div>
    );
  }
  const empty = s.entries.length === 0 && !s.turn && !s.failed;
  const marks = conversationMarks(s);
  const t = s.turn;
  const f = s.failed;
  return (
    <div class="chat">
      {announce}
      <div class="chat__log" role="log" aria-live="off" aria-label="会話">
        {empty ? (
          <div class="chat__start">
            {s.undo ? (
              <p class="chat__undo">
                新しい会話にしました。
                <Button variant="tonal" size="sm" onClick={p.onUndoNew}>
                  元に戻す
                </Button>
              </p>
            ) : null}
            <p class="chat__lead">{PRESETS_LEAD}</p>
            <ul class="chat__presets" aria-label="質問の例">
              {chatPresets(p.context?.screen ?? null).map((q) => (
                <li key={q}>
                  <button type="button" class="chat__preset" onClick={() => p.onSend(q)}>
                    {q}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {s.entries.map((e) =>
          e.hidden ? null : e.message.role === 'user' ? (
            <UserBubble key={e.id} text={e.text} />
          ) : (
            <AiMessage
              key={e.id}
              text={e.text}
              from={p.from}
              onTerm={p.onTerm}
              onTrade={p.onTrade}
              onTermLink={p.onTermLink}
              marks={entryMarks(e, marks)}
            >
              {e.fill ? (
                <FillCards
                  entryId={e.id}
                  fill={e.fill}
                  available={s.fillTarget === e.fill.target}
                  onApply={p.onApplyFill}
                  onUndo={p.onUndoFill}
                />
              ) : null}
            </AiMessage>
          ),
        )}
        {t ? (
          <>
            <UserBubble text={t.text} id="chat-turn" />
            <AiMessage
              text={t.partial}
              from={p.from}
              onTerm={p.onTerm}
              onTrade={p.onTrade}
              onTermLink={p.onTermLink}
              marks={{ refs: marks.refs }}
            >
              <p class="chat__progress">
                <span class="chat__dots" aria-hidden="true" />
                {PHASE_TEXT[t.phase]}
                <span aria-hidden="true">（{p.elapsed} 秒）</span>
              </p>
            </AiMessage>
          </>
        ) : null}
        {f ? (
          <>
            <UserBubble text={f.text} id="chat-turn" />
            <AiMessage
              text={f.partial}
              from={p.from}
              onTerm={p.onTerm}
              onTrade={p.onTrade}
              onTermLink={p.onTermLink}
              marks={{ refs: marks.refs }}
            >
              <div class="chat__failed">
                <p class="chat__error">{FAILURE_TEXT[f.failure]}</p>
                {canRetry(f.failure) ? (
                  <Button variant="secondary" size="sm" icon="undo" onClick={p.onRetry}>
                    もう一度
                  </Button>
                ) : f.failure === 'auth' && p.onRelogin ? (
                  <Button variant="secondary" size="sm" onClick={p.onRelogin}>
                    もう一度ログイン
                  </Button>
                ) : null}
              </div>
            </AiMessage>
          </>
        ) : null}
      </div>
      <Composer {...p} />
    </div>
  );
}

// ── 殻に 1 つのシート ──

export interface ChatHostProps {
  readonly controller: ChatController;
  /** 今の画面の文脈（質問の例・要求の文脈） */
  readonly context: ChatRequestContext | null;
  /** 今の画面のパス（替わったらシートを閉じる・用語のリンクの ?from=） */
  readonly pathKey: string;
  /** 戻るで会話の残した段に着いた: その段の札（router の current.resume。#323）。ほかは null */
  readonly resume?: string | null;
  readonly children: ComponentChildren;
}

/** 購読（描き直しは 1 フレームに 1 回にまとめる。流れの途中の text ごとに描かない） */
function useChatState(controller: ChatController): ChatState {
  const [state, setState] = useState<ChatState>(controller.getState());
  useEffect(() => {
    let frame = 0;
    let shown = controller.getState().draft;
    const off = controller.subscribe((s) => {
      if (typeof requestAnimationFrame === 'undefined') {
        setState(s);
        return;
      }
      // 発言の欄の書きかけが替わったときはすぐ描く（古い値で描き直して打った文字・IME の変換を戻さない）
      if (s.draft !== shown) {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        shown = s.draft;
        setState(s);
        return;
      }
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setState(controller.getState());
      });
    });
    return () => {
      off();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [controller]);
  return state;
}

export function ChatHost(p: ChatHostProps) {
  const { controller } = p;
  const [open, setOpen] = useState(false);
  const [attempted, setAttempted] = useState<SendBlock | null>(null);
  const state = useChatState(controller);
  const [tick, setTick] = useState(0);
  // 取引の札で進んだときの控え（#323。札ごと・最大 8）と、開き直すときの控え・動かさずに開くか。札は起動ごとの乱数 + 連番
  // （文書をまたいで履歴の段が戻っても、古い段の札が新しい控えに当たらない。レビュー N3）
  const parked = useRef<ChatParked[]>([]);
  const parkSeq = useRef(0);
  const bootId = useRef(newBootId());
  const reopening = useRef<ChatParked | null>(null);
  const [instant, setInstant] = useState(false);
  const conversation = conversationOf(state);
  // 用語のリンクは会話の上に説明のシート（#324）。頼み主は押したリンクの要素（開いている間は印 aria-expanded = 広い形の吹き出しの錨）
  const info = useContext(InfoContext);
  const termLink = (id: GlossaryId, link: HTMLElement) => {
    // 閉じたときのフォーカスの戻り先（説明のシートは開いた時点のフォーカスへ戻す。押してもリンクにフォーカスしないブラウザがある）
    link.focus({ preventScroll: true });
    info?.open({ source: { term: id }, owner: link });
  };
  const infoOwner = info?.owner ?? null;
  const infoOwnerRef = useRef(infoOwner);
  infoOwnerRef.current = infoOwner;
  useLayoutEffect(() => {
    if (!(infoOwner instanceof HTMLElement) || !infoOwner.classList.contains('glink')) return;
    infoOwner.setAttribute('aria-expanded', 'true');
    return () => infoOwner.removeAttribute('aria-expanded');
  }, [infoOwner]);
  const value = useMemo(
    () => ({
      canReturn: (token: string) => parkedFor(parked.current, token, conversation) !== null,
      isOpen: open,
      open: () => {
        controller.open();
        setOpen(true);
      },
      interview: () => {
        controller.open();
        setOpen(true);
        const ctx = interviewContext(p.context);
        if (ctx) controller.ask(INTERVIEW_TEXT, ctx);
      },
      ask: (question: string) => {
        controller.open();
        setOpen(true);
        controller.ask(question, p.context);
      },
    }),
    [open, controller, p.context, conversation],
  );
  const trade = useMemo(
    () => ({
      here: p.pathKey,
      keep: (card: HTMLElement): PushKeep | undefined => {
        const body = document.querySelector(`#${CHAT_SHEET_ID} .sheet__body`);
        const cards = body ? Array.from(body.querySelectorAll('.chat__trade')) : [];
        parkSeq.current += 1;
        const entry: ChatParked = {
          token: parkToken(bootId.current, parkSeq.current),
          scrollTop: body?.scrollTop ?? 0,
          card: Math.max(0, cards.indexOf(card)),
          conversation: conversationOf(controller.getState()),
        };
        parked.current = addParked(parked.current, entry);
        // 記録する画面の 2 段目の戻るの層（#327）が会話の下にあれば一緒に残す（戻ると画面が引き取って開き直す）
        return { ids: [CHAT_SHEET_ID, RECORD_STAGE_LAYER], token: entry.token, from: 'chat' };
      },
      close: () => setOpen(false),
    }),
    [p.pathKey, controller],
  );

  // 画面が替わったら閉じる（用語のリンクで用語集へ移った・札で進んだ。router が先に層の記録を捨てている）。戻るで会話の残した段に
  // 着き、札が控えと今の会話に合えば開き直す（#323。合わなければ閉じたまま = 糊が画面の段へ戻す）
  // 説明のシートの ［用語集で見る］ で、会話の上の説明ごと進む（#325）: 開いていれば同じ札で控えを取り、会話の段も残させる
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(
    () =>
      registerPlace({
        park: (token) => {
          if (!openRef.current) return null;
          const body = document.querySelector(`#${CHAT_SHEET_ID} .sheet__body`);
          const terms = body ? Array.from(body.querySelectorAll('.chat__answer a.glink')) : [];
          const owner = infoOwnerRef.current;
          const term = owner instanceof HTMLElement ? terms.indexOf(owner) : -1;
          parked.current = addParked(parked.current, {
            token,
            scrollTop: body?.scrollTop ?? 0,
            card: 0,
            ...(term >= 0 ? { term } : {}),
            conversation: conversationOf(controller.getState()),
          });
          return CHAT_SHEET_ID;
        },
      }),
    [controller],
  );

  const lastPath = useRef(p.pathKey);
  useLayoutEffect(() => {
    if (lastPath.current === p.pathKey) return;
    lastPath.current = p.pathKey;
    const back = parkedFor(parked.current, p.resume ?? null, conversationOf(controller.getState()));
    const layers = backLayers();
    // 新しい引き取りの始まり: 持ち合いを数え直す（この殻の効果は説明の殻より先に走る = 最初の場所。#325 のレビュー N3・N4）
    if (p.resume) appResumeHolds().begin(p.resume);
    // 引き取りの途中のときだけ開き直す（着いた後に続けて戻った = 引き取りをやめた後は開かない。レビュー N1）。開き直さないなら
    // ここで引き取りを終える（引き取られなかった段を戻す）。開き直すなら、開いた後の効果で終える（順を描きに頼らない。レビュー N4）
    if (back && p.resume && (layers === null || layers.adopting())) {
      reopening.current = back;
      // 説明のシートも同じ札で開き直すことがある: 終えるのは全部が開き直した後（lib/place-resume.ts。#325）
      appResumeHolds().hold(p.resume);
      setInstant(true);
      controller.open();
      setOpen(true);
      return;
    }
    setInstant(false);
    setOpen(false);
    if (p.resume) appResumeHolds().settle(p.resume);
  }, [p.pathKey, p.resume, controller]);

  // 送っている間は経過秒を 1 秒ごとに描き直す
  const turnAt = state.turn?.startedAt ?? null;
  useEffect(() => {
    if (turnAt === null) return;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [turnAt]);

  // 送った発言を会話の枠の上端へ（答えはその下に伸びる。前の発言の位置を揺らさない）
  useLayoutEffect(() => {
    if (turnAt === null) return;
    document.getElementById('chat-turn')?.scrollIntoView({ block: 'start' });
  }, [turnAt]);

  // 開いたら最後の発言が見える所へ。札から戻って開き直したときは、押したときの位置と押した札へ（#323）
  useLayoutEffect(() => {
    if (!open) {
      setInstant(false);
      return;
    }
    const body = document.querySelector(`#${CHAT_SHEET_ID} .sheet__body`);
    const back = reopening.current;
    reopening.current = null;
    if (back) {
      if (body) body.scrollTop = back.scrollTop;
      const card =
        back.term !== undefined
          ? body?.querySelectorAll<HTMLElement>('.chat__answer a.glink')[back.term]
          : body?.querySelectorAll<HTMLElement>('.chat__trade')[back.card];
      card?.focus({ preventScroll: true });
      // シート（子）の効果が層を開いて段を引き取った後: 引き取りを終える（#323 のレビュー N4）
      if (p.resume) appResumeHolds().release(p.resume);
      else backLayers()?.resumeDone();
      return;
    }
    if (body) body.scrollTop = body.scrollHeight;
  }, [open]);

  const elapsed = turnAt === null ? 0 : Math.max(0, Math.floor((Date.now() - turnAt) / 1000));
  void tick;

  const send = (text: string) => {
    const b = controller.send(text, p.context);
    setAttempted(b);
    if (b) document.getElementById(CHAT_INPUT_ID)?.focus({ preventScroll: true });
  };

  return (
    <ChatContext.Provider value={value}>
      {p.children}
      <Sheet
        id={CHAT_SHEET_ID}
        open={open}
        title={CHAT_TITLE}
        kind="chat"
        instant={instant && open}
        actions={
          // 空の会話では出さない（消すものが無い。10.4 の 6）。答えを書いている間（「…」の進み具合）だけ押せなくする
          state.consent === 'granted' && (state.entries.length > 0 || state.failed) ? (
            <Button
              variant="tonal"
              size="sm"
              disabled={state.turn !== null}
              onClick={() => {
                setAttempted(null);
                controller.newConversation();
              }}
            >
              {NEW_CONVERSATION}
            </Button>
          ) : null
        }
        onDismiss={() => setOpen(false)}
      >
        <ChatBody
          state={state}
          context={p.context}
          attempted={attempted}
          elapsed={elapsed}
          from={p.pathKey}
          onDraft={(t) => {
            controller.setDraft(t);
            if (attempted && attempted.kind !== 'limit') setAttempted(null);
          }}
          onSend={send}
          onSubmit={() => send(controller.getState().draft)}
          onStop={() => controller.stop()}
          onRetry={() => controller.retry(p.context)}
          onAgree={() => void controller.agree()}
          onReloadConsent={() => void controller.reloadConsent()}
          onUndoNew={() => controller.undoNew()}
          onTrade={trade}
          onTermLink={info ? termLink : undefined}
          onRelogin={() => void signOutActive()}
          onApplyFill={(id, fields) => controller.applyFill(id, fields)}
          onUndoFill={(id) => controller.undoFill(id)}
        />
      </Sheet>
    </ChatContext.Provider>
  );
}
