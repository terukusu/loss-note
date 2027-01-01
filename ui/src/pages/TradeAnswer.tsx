// 振り返り待ちに答えを入れる（#370・設計書 C106・9.2）: ホームの「振り返り待ち N 件 ›」・詳細の ［答えを入れる］ から、決済の古い
// 順に 1 件ずつ LC・一言・2 つのタップ（と心理）を入れて次へ進む全画面のシート。経路は `/trades/<id>/answer?done=<k>`（流れの
// 状態は URL の数だけ）。中身は記録する画面の 2 段目と同じ並び（components/RecordParts.tsx の SummaryCard・MiniCharts、
// components/TradeFields.tsx の LcFields・TapFields、下の帯の判定の 1 行と ［記録する］）で、取引の欄（足を持つ取引は足の一覧と
// 段 leg）・チャート・判定は下のシート。controller は編集の controller の answer の形（lib/edit-controller.ts の mode。読み込み
// = 振り返り待ちだけ・答えは空から・保存は `PUT ?expect=pending`）。保存の後は同じ画面で判定のカードと主のボタン（［次へ（残り N 件）］
// / ［完了］）と心理のシート（短い形。シートの下のボタンが流れの主のボタン）。次の件は保存の後に読み直した列（lib/answer-queue.ts）
// の先頭。［次へ］ は今の段を置き換えて進み、［完了］・✕ は流れを開いた画面へ戻る。
// 足のデータの要約のある取引は LC の枠の前に当時の足のチャート（#386・C112。components/BarsChart.tsx。押すと LC の欄へ）。
// 要約の無い取引は同じ所（チャートの 2 枠の後ろ・LC の枠の前）に足の依頼の段（#404・C121・#417 の C125。components/BarsRequest.tsx）。
// TradeAnswer・TradeAnswerView・AnswerSaved・AnswerCharts は hook を持たない（開いているシートと列は TradeAnswerScreen が持つ）
import { asksUnderlyingPrice, chartPriceMarks, type PriceDraftField } from '../lib/chart-price';
import { notePress, takeSubmit } from '../lib/keyboard-reveal';
import '../styles/record.css';
import '../styles/detail.css';
import type { JSX } from 'preact';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { EmotionTagId } from '../../../core/emotion-tags';
import { factPnlYen } from '../../../core/pending-facts';
import { accountIdOf, DEFAULT_ACCOUNT_ID, isAnswered } from '../../../core/record';
import type { Timeframe } from '../../../core/trade';
import { api, signOutActive } from '../auth/session';
import { ACCOUNT_FIELD_ID, AccountField } from '../components/AccountField';
import { SheetBar } from '../components/AppBar';
import { BarsChart, type BarsChartProps, useBarsChart } from '../components/BarsChart';
import {
  BarsRequestView,
  type BarsRequestViewProps,
  useBarsRequest,
} from '../components/BarsRequest';
import { BatchReadSheet } from '../components/BatchRead';
import { Button } from '../components/Button';
import { addExtraId, ChartPanel, chartBoxId } from '../components/ChartPanel';
import { useEmotionChoices } from '../components/EmotionChoices';
import { EmotionSheetBody, type EmotionShort, emotionMoreStartId } from '../components/Emotions';
import type { EmptyArtName } from '../components/EmptyArt';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { InfoTip } from '../components/InfoTip';
import { LegEditor } from '../components/LegEditor';
import { LEG_LIST_ID, LEG_UNDO_ID } from '../components/LegList';
import {
  focusFixField,
  MiniCharts,
  RecordAside,
  SummaryCard,
  VerdictLineButton,
} from '../components/RecordParts';
import { Segment } from '../components/Segment';
import { Sheet } from '../components/Sheet';
import {
  DayClockFields,
  LcFields,
  LossPlanField,
  MoneyFields,
  TapFields,
  TradeCoreFields,
  type TradeFieldsProps,
  UnderlyingFields,
} from '../components/TradeFields';
import { Verdict } from '../components/Verdict';
import { accountChoiceKind, findAccount, selectedAccountId, switchHint } from '../lib/accounts';
import {
  answerHref,
  clearedText,
  doneOf,
  nextLabel,
  nextOf,
  progressRatio,
  progressText,
  remainingOf,
} from '../lib/answer-queue';
import { createQueueController, type QueueState } from '../lib/answer-queue-controller';
import { barsBandsOf, draftFacts } from '../lib/bars-chart';
import { answerTimesSavedText, hasNoShots, TIMES_SAVED_TEXT } from '../lib/bars-request';
import { chartNoticeOf, isFreeSlot } from '../lib/chart-batch';
import { type AnySlot, CHART_TIMEFRAME_FIELD, type ExtraSlot, isMainSlot } from '../lib/charts';
import { FillHostContext } from '../lib/chat-context';
import { CURRENCY_CLEARED_NOTE, CURRENCY_FX_CLEARED_NOTE, currencyView } from '../lib/currency';
import {
  clocksChanged,
  clocksOf,
  entryClockTyped,
  firstDayEntryIndex,
  summaryDraftOf,
} from '../lib/date-only-view';
import { DeletionsContext, NO_HIDDEN } from '../lib/deletions-context';
import { entriesText } from '../lib/detail-view';
import { editDraftImages, editDraftLabel, editDraftStatus, resumedNote } from '../lib/draft-status';
import { answerKey } from '../lib/drafts';
import { DraftsContext } from '../lib/drafts-context';
import {
  ANSWER_DELETED,
  ANSWER_TAKEN,
  createEditController,
  type EditController,
  type EditState,
} from '../lib/edit-controller';
import { answerHeading, editVerdictLine } from '../lib/edit-screen';
import { hiddenOf } from '../lib/emotion-choices-controller';
import {
  createEmotionController,
  type EmotionController,
  type EmotionState,
} from '../lib/emotion-controller';
import { loadEmotionCounts } from '../lib/emotion-history';
import { savedCandidates } from '../lib/emotion-tags';
import { enterChain, enterPropsOf } from '../lib/enter-chain';
import { FormContext } from '../lib/form-context';
import { type LegUndo, legRemovedText, nextLeg, undoLegRemove } from '../lib/legs-form';
import { periodAround, reviewHref } from '../lib/period';
import { reasonText } from '../lib/reasons';
import { type DraftAction, type DraftField, FIELD_LABEL, summarize } from '../lib/record-form';
import {
  FIELD_INPUT_ID,
  FIELDS_SHEET_TITLE,
  miniChartId,
  tradeSummary,
} from '../lib/record-screen';
import { createRequest } from '../lib/request';
import { NavigatorContext } from '../lib/router';
import { stepDismiss } from '../lib/sheet';
import { isSplitForm } from '../lib/split-view';
import { browserCodec, prepareImage } from '../lib/statement-image';
import { ENTRY_CLOCK_ID, legFixOf, pressOf, shownErrors } from '../lib/submit-check';
import { sideTextOf } from '../lib/trade-view';
import { blockReason, submitStatus } from '../lib/verdict-notes';
import { deviceZoneMemory } from '../lib/zone-memory';
import { notFoundState } from './TradeDetail';
import { LoadState } from './Trades';

export function TradeAnswer({ id }: { readonly id: string }) {
  return <TradeAnswerScreen id={id} notFound={notFoundState()} />;
}

/** ［記録する］ の ID（広い形の ⌘ / Ctrl + Enter が押す = lib/shortcuts.ts の SHORTCUT_TARGET.submit） */
export const ANSWER_SUBMIT_ID = 'answer-submit';
/** 日付だけの欄のある振り返り待ちの「時刻」の段（#393・C116） */
export const ANSWER_TIMES_ID = 'answer-times';
export const ANSWER_TIMES_TITLE_ID = 'answer-times-title';
export const ANSWER_TIMES_SAVE_ID = 'answer-times-save';
/** 「時刻」の段の見出し・ボタン・知らせ（#393・C116） */
/** 「時刻（任意）」の見出しの横の「i」（#393 のデザインレビュー 3・7）: 主の ［保存］ でも時刻を保存すること・先に保存する理由・日本時間 */
export const ANSWER_TIMES_INFO = {
  label: '時刻',
  body: '日付だけで取り込んだ取引です。時・分は日本時間で入れます。入れた時・分は、答えと一緒に「保存」で保存されます。答えを後にするときは「時刻だけ先に保存」で時・分だけを先に保存できます（当時の足のチャートを作るときなど）。空のままなら日付だけのまま保存します（判定は時刻を使いません）。',
  id: 'info-answer-times',
} as const;

export const ANSWER_TIMES_TEXT = {
  title: '時刻（任意）',
  save: '時刻だけ先に保存',
  saved: TIMES_SAVED_TEXT.plain,
  saving: '時刻を保存しています…',
} as const;
/** 保存の後・答えられない件の主のボタン（［次へ（残り N 件）］ / ［完了］） */
export const ANSWER_NEXT_ID = 'answer-next';
/** 全部答えた後の、振り返りのタブへのボタン（#418） */
export const ANSWER_REVIEW_ID = 'answer-review';
export const ANSWER_REVIEW_TEXT = '振り返りで見る';
export const ANSWER_VERDICT_LINE_ID = 'answer-verdict-line';
export const ANSWER_SAVED_TITLE_ID = 'answer-saved-title';
/** 保存の後の判定のカードの添えと心理のシートの題（取引は記録済みで答えを足しただけ = 「保存しました」。#370 のデザインレビュー 6） */
export const ANSWER_SAVED_TEXT = '保存しました';
const ASIDE_VERDICT_TITLE_ID = 'answer-aside-verdict-title';
const VERDICT_HINT_ID = 'answer-verdict-hint';

/** 1 件の画面のシートの ID */
export const ANSWER_SHEET_ID = {
  fields: 'answer-fields-sheet',
  chart: 'answer-chart-sheet',
  verdict: 'answer-verdict-sheet',
  emotion: 'answer-emotion-sheet',
} as const;

/**
 * 開いているシート: 取引の欄（段 main = 取引の欄・損益・手数料と足の一覧 / 段 leg = 足 1 本の欄。記録する画面の段 leg と同じ
 * 作り = 戻るの層は段で 1 段）・チャート・判定・保存の後の心理
 */
export type AnswerSheet =
  | {
      readonly kind: 'fields';
      readonly step?: 'main' | 'leg';
      readonly leg?: number;
      readonly focus?: DraftField;
    }
  | { readonly kind: 'chart' }
  | { readonly kind: 'verdict' }
  | { readonly kind: 'emotion' };

/** 流れの主のボタン（保存の後・答えられない件）の形 */
export interface AnswerFlow {
  /** 上の帯の進み具合（「2 / 5 件」。列が読めていなければ null） */
  readonly progress: string | null;
  /** 上の帯の下の端の進み具合の線の割合（0〜1。列が読めていなければ null = 線を出さない） */
  readonly ratio?: number | null;
  /** 主のボタンの文字（読み直しの途中は「次へ」、読めたら「次へ（残り N 件）」/「完了」） */
  readonly label: string;
  /** 最後の件を保存して振り返り待ちが残っていないときの 1 行（無ければ「保存しました」） */
  readonly cleared?: string | null;
  readonly onNext: () => void;
}

/** 描き直しの後にフォーカスを移す（消えたボタンの代わり） */
function focusLater(id: string) {
  requestAnimationFrame(() => document.getElementById(id)?.focus());
}

/**
 * 流れの形（純粋）: 列の状態 → 進み具合と主のボタンの文字。saved = 今の件を保存した（進み具合は保存した件を含めて数える）
 */
export function flowOf(
  q: QueueState,
  opts: {
    readonly id: string;
    readonly done: number;
    readonly hidden: ReadonlySet<string>;
    readonly saved: boolean;
  },
): {
  readonly progress: string | null;
  readonly ratio: number | null;
  readonly label: string;
  readonly next: string | null;
  readonly cleared: string | null;
} {
  if (q.phase !== 'ready') {
    return {
      progress: null,
      ratio: null,
      label: q.phase === 'failed' ? '完了' : '次へ',
      next: null,
      cleared: null,
    };
  }
  const at = { hidden: opts.hidden, current: opts.id };
  const left = remainingOf(q.items, at);
  return {
    progress: progressText(opts.done, left + 1),
    ratio: progressRatio(opts.done, left + 1, opts.saved),
    label: nextLabel(left),
    next: nextOf(q.items, at),
    cleared: opts.saved ? clearedText(q.items, { ...at, done: opts.done }) : null,
  };
}

/**
 * 要約の 3 行目に出す答えに依らない損益（明細の損益の欄が空のときだけ。core/pending-facts の factPnlYen と同じ値 = 今の下書きの
 * 事実を、答えを中立にして読んだ損益。答えの欄をどう変えても同じ）。入力の途中でなければ undefined
 */
export function answerFactPnl(
  c: Pick<EditController, 'getState' | 'readAfter'>,
): number | undefined {
  const s = c.getState();
  if (s.phase !== 'editing' || s.draft.pnlYen.trim() !== '') return undefined;
  const v = c.readAfter({
    type: 'fill',
    values: { lcNone: true, lc: '', lcMaxLoss: false, lcMove: null, timeframeChange: 'none' },
  }).preview.pnlYen;
  if (v !== undefined) return v;
  // 原資産の価格の無い振り返り待ち（#377・C108）: 原資産の価格が空の間は下書きを読めないので、足を開いたときから直していなければ
  // 保存済みの事実の値（足の合計。損益の式は原資産の価格を使わない = 4.7）
  const t = s.trade;
  const o = s.read.option;
  if (t && asksUnderlyingPrice(t) && o && !o.legsEdited && s.read.errors.legs === undefined)
    return factPnlYen(t);
  return undefined;
}

function TradeAnswerScreen({
  id,
  notFound,
}: {
  readonly id: string;
  readonly notFound: JSX.Element;
}) {
  const drafts = useContext(DraftsContext);
  const form = useContext(FormContext);
  const nav = useContext(NavigatorContext);
  const del = useContext(DeletionsContext);
  const hidden = del?.state.hidden ?? NO_HIDDEN;
  const store = drafts?.drafts;
  const done = doneOf(nav?.current.search ?? '');
  // 書きかけの置き場（ADR-0019）から取引ごとに借りる。入れた答えがあるまま離れた書きかけは残り、戻ると借り直す
  const { controller, restored, resumedAt } = useMemo(() => {
    const create = () =>
      createEditController({
        api,
        id,
        mode: 'answer',
        prepare: (file) => prepareImage(file, browserCodec),
        preview: (bytes, type) => browserCodec.preview(bytes, type),
        zoneMemory: deviceZoneMemory(),
      });
    if (!store) return { controller: create(), restored: false, resumedAt: null };
    return store.acquire<EditController>(answerKey(id), () => {
      const c = create();
      return {
        controller: c,
        kind: 'answer',
        href: answerHref(id, done),
        status: () => editDraftStatus(c.getState()),
        subscribe: (fn) => c.subscribe(() => fn()),
        label: () => editDraftLabel(c.getState()),
        images: () => editDraftImages(c.getState()),
        dispose: () => c.dispose(),
      };
    });
  }, [id, store, done]);
  const [state, setState] = useState<EditState>(controller.getState());
  const [sheet, setSheet] = useState<AnswerSheet | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [legUndo, setLegUndo] = useState<LegUndo | null>(null);
  const removedLeg = useRef(false);
  useEffect(() => {
    const off = controller.subscribe(setState);
    if (!restored) void controller.load();
    return () => {
      off();
      controller.dismissLegAdd();
      if (store) store.release(answerKey(id), controller);
      else controller.dispose();
    };
  }, [controller, restored, store, id]);
  // 振り返り待ちの列（開いたとき 1 回 = 進み具合・答えられない件の次。保存の後にもう 1 回 = 次の件）
  const queue = useMemo(() => createQueueController({ api }), []);
  const [q, setQ] = useState<QueueState>(queue.getState());
  useEffect(() => {
    const off = queue.subscribe(setQ);
    void queue.load();
    return () => {
      off();
      queue.dispose();
    };
  }, [queue]);
  // 入力の案（#306）: 編集の画面と同じ形で下書きを会話の置き場に登録する（文脈は編集の画面 = chat.ts の tradeAnswer）
  const fillHost = useContext(FillHostContext);
  useEffect(() => fillHost?.register(controller, 'edit'), [fillHost, controller]);
  useEffect(() => fillHost?.refresh(), [fillHost, state.phase]);
  const aiMarks = fillHost ? fillHost.marksFor(controller, state.draft) : undefined;

  // 保存の後の心理（#156・#230）。候補はシートを開く時点で決めて固定する
  const emotion = useRef<EmotionController | null>(null);
  const [emotionState, setEmotionState] = useState<EmotionState | null>(null);
  const choices = useEmotionChoices();
  useEffect(() => () => emotion.current?.dispose(), []);
  const emotionCounts = useRef<ReadonlyMap<EmotionTagId, number> | null>(null);
  useEffect(() => {
    let live = true;
    void loadEmotionCounts(createRequest(api)).then((c) => {
      if (c && live) emotionCounts.current = c;
    });
    return () => {
      live = false;
    };
  }, []);
  const [emotionPicks, setEmotionPicks] = useState<{
    readonly candidates: readonly EmotionTagId[];
    readonly expanded: boolean;
  } | null>(null);
  useEffect(() => {
    if (!emotionPicks?.expanded) return;
    document
      .querySelector<HTMLElement>(`[data-focus-id="${emotionMoreStartId('answer')}"]`)
      ?.focus();
  }, [emotionPicks?.expanded]);

  const prev = useRef(state.phase);
  useEffect(() => {
    const before = prev.current;
    prev.current = state.phase;
    if (before === state.phase) return;
    if (state.phase === 'saved' && before === 'saving' && state.trade) {
      window.scrollTo({ top: 0 });
      // 次の件: 保存した件の抜けた列を読み直す
      void queue.load();
      emotion.current?.dispose();
      const c = createEmotionController({
        request: createRequest(api),
        tradeIds: [state.trade.id],
        initial: [],
      });
      emotion.current = c;
      c.subscribe(setEmotionState);
      setEmotionPicks({
        candidates: savedCandidates(emotionCounts.current, hiddenOf(choices.state)),
        expanded: false,
      });
      setSheet({ kind: 'emotion' });
    } else if (before === 'saving' && state.phase === 'editing' && state.error) {
      document.getElementById(ANSWER_SUBMIT_ID)?.focus();
    } else if (before === 'saving' && state.phase === 'blocked') {
      // 保存の前提が崩れた（ほかの画面で答えが入った・消えた）: 次の件を読み直す
      setSheet(null);
      void queue.load();
      focusLater(ANSWER_NEXT_ID);
    }
  }, [state.phase, state.error, state.trade, queue, choices.state]);

  const saved = state.phase === 'saved';
  const flow = flowOf(q, { id, done, hidden, saved });
  // 主のボタン: 次の件があれば今の段を置き換えて進む（戻るで埋めた件に戻らない）、無ければ流れを開いた画面へ戻る
  const retried = useRef(false);
  const moved = useRef(false);
  const go = () => {
    const s = queue.getState();
    if (s.phase === 'idle') {
      void queue.load().then(go);
      return;
    }
    if (s.phase === 'loading' || s.refreshing) {
      // 読み直しの途中（保存の直後を含む）: 読み終わるのを待って進む（前の列の先頭 = ほかのタブで埋めた件へ進まない）
      void queue.settled().then(go);
      return;
    }
    if (s.phase === 'failed' && !retried.current) {
      retried.current = true;
      void queue.load().then(go);
      return;
    }
    // 待っている間に 2 回押しても 1 回だけ移る（戻るを 2 段進めない）
    if (moved.current) return;
    moved.current = true;
    const f = flowOf(s, { id, done, hidden, saved });
    setSheet(null);
    if (f.next !== null) nav?.push(answerHref(f.next, saved ? done + 1 : done), { replace: true });
    else nav?.back(`/trades/${id}`);
  };

  const factPnl = answerFactPnl(controller);
  // 足のデータから描いたチャート（#386・C112）: 要約のある取引だけ読む。押した足の値は手で打ったのと同じ道で LC の欄へ
  const bars = useBarsChart(state.trade, draftFacts(state), {
    api,
    onLc: (action) => controller.update(action),
    prefix: 'answer',
    ...(state.trade ? { name: answerHeading(state.trade, state.instruments, null).title } : {}),
    // 物差しの帯（#415 R5）: 判定のカードと同じく答えがそろって判定が出てから
    bands: barsBandsOf(state.preview, state.preview.judgment !== undefined),
  });
  // 足の依頼（#404・C121）: 足の要約の無い取引だけ。状態は保存した取引（［時刻だけ先に保存］ の後は保存した時刻）で決め、
  // 送れた印は編集の controller の保存した取引に写す（下書きは変えない）
  // 出せない（日付だけ）の ［時刻を入れる］ は同じ画面の「時刻」の段の最初の日付だけのエントリーの時・分の欄へ（#417 R3。要求なし）
  const dayEntry = firstDayEntryIndex(state.dayFields);
  const barsRequest = useBarsRequest(state.trade, {
    api,
    prefix: 'answer',
    onSaved: (req, updatedAt, bars, now, prices, proxy) =>
      controller.applyBarsRequest(req, updatedAt, bars, now, prices, typingPrice(), proxy),
    ...(dayEntry === null ? {} : { onEnterTime: () => focusFixField(ENTRY_CLOCK_ID(dayEntry)) }),
    // 取ったデータと合わなかったときの直す場所（取引の欄のシート。#431 の再レビュー A）
    onFixRecord: () => onSheet({ kind: 'fields', step: 'main' }),
    // アプリでは作れない取引は、上の空の枠にスクショを入れる（ファイルを選ぶ画面を開く。#441）
    shot:
      state.trade && hasNoShots(state.trade) && isFreeSlot(state.charts?.entry)
        ? {
            press: () => document.getElementById(`${miniChartId('entry', 'answer')}-file`)?.click(),
          }
        : null,
    // 時・分を入れて保存する前は「時刻を保存するとチャートを作れます」（#417 のデザインレビュー 1）
    entryTyped:
      state.dayFields !== undefined &&
      state.savedClocks !== undefined &&
      entryClockTyped(state.dayFields, clocksOf(state.draft), state.savedClocks),
  });

  const onSheet = (next: AnswerSheet | null) => {
    const closedLeg =
      sheet?.kind === 'fields' &&
      sheet.step === 'leg' &&
      !(next?.kind === 'fields' && next.step === 'leg')
        ? (sheet.leg ?? null)
        : null;
    const wasEmotion = sheet?.kind === 'emotion' && next?.kind !== 'emotion';
    setSheet(next);
    if (closedLeg !== null) {
      const removed = removedLeg.current;
      removedLeg.current = false;
      focusLater(removed ? LEG_UNDO_ID : `${LEG_LIST_ID}-${closedLeg}`);
    }
    // 心理のシートを ✕・戻るで閉じた: 判定のカードの見出しへ（主のボタンに輪を出して「選択中」に見せない。#370 のデザインレビュー 4）
    if (wasEmotion) focusLater(ANSWER_SAVED_TITLE_ID);
    if (next?.kind === 'fields' && next.focus) {
      const f = next.focus;
      setTimeout(() => {
        const el =
          f === 'side'
            ? document.querySelector<HTMLElement>('[role="radiogroup"][aria-label="L / S"] input')
            : f === 'accountId'
              ? document.getElementById(ACCOUNT_FIELD_ID)
              : document.getElementById(FIELD_INPUT_ID[f as keyof typeof FIELD_INPUT_ID] ?? '');
        el?.focus();
      }, 0);
    }
  };

  return (
    <TradeAnswerView
      twoCol={isSplitForm(form)}
      id={id}
      state={state}
      {...(aiMarks ? { aiMarks } : {})}
      {...(factPnl === undefined ? {} : { factPnl })}
      {...(bars ? { bars } : {})}
      {...(barsRequest ? { barsRequest } : {})}
      flow={{
        progress: flow.progress,
        ratio: flow.ratio,
        label: flow.label,
        cleared: flow.cleared,
        onNext: go,
      }}
      sheet={sheet}
      onSheet={onSheet}
      attempted={attempted}
      hidden={hidden}
      notFound={notFound}
      legUndo={legUndo}
      onLegRemoved={(u) => {
        removedLeg.current = true;
        setLegUndo(u);
      }}
      onLegUndo={() => {
        if (!legUndo) return;
        controller.update({
          type: 'set',
          field: 'legs',
          value: undoLegRemove(controller.getState().draft.legs, legUndo),
        });
        setLegUndo(null);
        focusLater(`${LEG_LIST_ID}-${legUndo.index}`);
      }}
      onUpdate={(action) => {
        if (action.type === 'set' && action.field === 'legs' && !removedLeg.current)
          setLegUndo(null);
        controller.update(action);
      }}
      onSaveTimes={() => {
        void controller.saveTimes();
      }}
      onSave={() => {
        const s = controller.getState();
        const press = pressOf(s.read, {
          editing: s.phase === 'editing',
          // 原資産の価格の無い振り返り待ちは L / S・原資産の 2 欄が画面の LC の枠（#377）
          pricesOnPage: s.trade !== null && asksUnderlyingPrice(s.trade),
          // 日付だけだった時刻の時・分は画面の「時刻」の段（#393・C116）
          ...(s.dayFields
            ? {
                timesOnPage: {
                  entry: s.dayFields.entries.some((x) => x !== undefined),
                  exit: s.dayFields.exit !== undefined,
                },
              }
            : {}),
          reading: s.legAdd?.phase === 'reading',
          lossPlanUp: s.read.option?.lossPlanUp === true,
          // 損益・手数料は取引の欄のシート・LC での損失の見込みは LC の後（「ほかの欄」の段が無い = 編集の画面と同じ置き場）
          splitMore: true,
        });
        if (press.kind === 'save') {
          void controller.save();
          return;
        }
        if (press.kind === 'ignore') return;
        setAttempted(true);
        const t = press.target;
        if (!t) return;
        // LC での損失の見込みは、売りの裸でなければ取引の欄のシート（submit-check の splitMore は画面の計画に置く前提）
        const inSheet =
          t.place === 'main' ||
          (t.elementId === 'record-loss-plan' && s.read.option?.lossPlanUp !== true);
        if (inSheet) {
          if (sheet?.kind !== 'fields') setSheet({ kind: 'fields' });
        } else if (sheet !== null) setSheet(null);
        if (t.elementId) focusFixField(t.elementId);
      }}
      onPickChart={(slot, file) => {
        void controller.setChart(slot, file);
      }}
      onPickCharts={(slot, files) => {
        void controller.setCharts(slot, files);
      }}
      onRemoveChart={(slot) => {
        controller.removeChart(slot);
        focusLater(isMainSlot(slot) ? chartBoxId('answer', slot) : addExtraId('answer'));
      }}
      onAddExtraChart={() => {
        const slot = controller.addExtraChart();
        if (slot) focusLater(chartBoxId('answer', slot));
      }}
      onExtraTimeframe={controller.setExtraTimeframe}
      onExtraNote={controller.setExtraNote}
      onAcceptChartTimeframe={(slot) => {
        controller.acceptChartTimeframe(slot);
        focusLater(`${chartBoxId('answer', slot)}-tf`);
      }}
      onCancelBatch={controller.cancelBatch}
      onReload={() => {
        void controller.load();
      }}
      onRelogin={() => {
        void signOutActive();
      }}
      {...(drafts ? { onCancel: () => drafts.cancel(answerKey(id), `/trades/${id}`) } : {})}
      {...(nav
        ? {
            onClose: () => {
              if (moved.current) return;
              moved.current = true;
              setSheet(null);
              nav.back(`/trades/${id}`);
            },
          }
        : {})}
      resumedAt={resumedAt}
      {...(emotionState ? { emotion: emotionState } : {})}
      onEmotionToggle={(tag) => emotion.current?.toggle(tag)}
      emotionHidden={hiddenOf(choices.state)}
      {...(emotionPicks
        ? {
            emotionShort: {
              ...emotionPicks,
              onMore: () => setEmotionPicks((cur) => (cur ? { ...cur, expanded: true } : cur)),
            },
          }
        : {})}
    />
  );
}

export interface TradeAnswerViewProps {
  /** 横・広いの 2 列（右の列に判定のカード。判定のシートの中身は描かない） */
  readonly twoCol?: boolean;
  readonly id: string;
  readonly state: EditState;
  readonly aiMarks?: TradeFieldsProps['marks'];
  /** 明細の損益の欄が空のときの答えに依らない損益（要約の 3 行目「損益 〈額〉」。省けば今の形） */
  readonly factPnl?: number;
  /** 足のデータから描いたチャート（#386。足の要約のある取引だけ。省けば今の画面） */
  readonly bars?: Omit<BarsChartProps, 'disabled'>;
  /** 足の依頼の段（#404・C121。足の要約の無い取引だけ。省けば出さない） */
  readonly barsRequest?: Omit<BarsRequestViewProps, 'disabled'>;
  readonly flow: AnswerFlow;
  readonly sheet?: AnswerSheet | null;
  readonly onSheet?: (sheet: AnswerSheet | null) => void;
  readonly attempted?: boolean;
  readonly hidden: ReadonlySet<string>;
  readonly notFound: JSX.Element;
  readonly onUpdate: (action: DraftAction) => void;
  readonly onSave: () => void;
  /** ［時刻だけ先に保存］（#393・C116。日付だけの欄のある取引だけ。省けばボタンを出さない） */
  readonly onSaveTimes?: () => void;
  readonly onReload: () => void;
  readonly onRelogin: () => void;
  /** ✕（キャンセル。ADR-0019 の書きかけの規則）。省けば詳細へのリンク */
  readonly onCancel?: () => void;
  /**
   * 保存の後・答えられない件の ✕（［完了］ と同じく流れを開いた画面へ戻る = 設計書 C106。#370 のコードレビュー 1）。省けば詳細への
   * リンク
   */
  readonly onClose?: () => void;
  readonly resumedAt?: number | null;
  readonly now?: number;
  readonly legUndo?: LegUndo | null;
  readonly onLegRemoved?: (u: LegUndo) => void;
  readonly onLegUndo?: () => void;
  readonly onPickChart?: (slot: AnySlot, file: File) => void;
  readonly onPickCharts?: (slot: AnySlot, files: File[]) => void;
  readonly onRemoveChart?: (slot: AnySlot) => void;
  readonly onAddExtraChart?: () => void;
  readonly onExtraTimeframe?: (slot: ExtraSlot, value: Timeframe | null) => void;
  readonly onExtraNote?: (slot: ExtraSlot, note: string) => void;
  readonly onAcceptChartTimeframe?: (slot: AnySlot) => void;
  readonly onCancelBatch?: () => void;
  readonly emotion?: EmotionState;
  readonly onEmotionToggle?: (id: EmotionTagId) => void;
  readonly emotionHidden?: readonly EmotionTagId[];
  readonly emotionShort?: EmotionShort;
}

/** 1 件の画面（hook を持たない）: 上の帯（✕・どの取引か・進み具合）と中身 */
export function TradeAnswerView(p: TradeAnswerViewProps) {
  const saving = p.state.phase === 'saving';
  const heading = answerHeading(p.state.trade, p.state.instruments, p.flow.progress);
  const after = p.state.phase === 'saved' || p.state.phase === 'blocked';
  return (
    <>
      <SheetBar
        title={heading.title}
        titleLabel={heading.label}
        {...(heading.sub ? { sub: heading.sub } : {})}
        {...(p.flow.ratio == null ? {} : { progress: p.flow.ratio })}
        {...(p.onCancel && !after
          ? { onCancel: p.onCancel, cancelDisabled: saving }
          : after && p.onClose
            ? { onCancel: p.onClose }
            : { cancelHref: `/trades/${p.id}` })}
      />
      <TradeAnswerBody {...p} />
    </>
  );
}

function TradeAnswerBody(p: TradeAnswerViewProps) {
  const { state } = p;
  if (state.phase === 'saved') return <AnswerSaved {...p} />;
  if (state.phase === 'blocked') {
    // 答えられない件（ほかの画面で答えが入った・削除された）: 空の状態の形で理由を中央に、流れの主のボタンは
    // ほかの画面と同じ下の帯（#370 のデザインレビュー 5）
    const b = blockedView(state.block);
    return (
      <div class="record record--one answer__blocked">
        <div class="record__fields" role="status">
          <EmptyState
            art={b.art}
            title={b.title}
            {...(b.description ? { description: b.description } : {})}
          />
        </div>
        <div class="record__submit record__submit--bar">
          <Button id={ANSWER_NEXT_ID} block onClick={p.flow.onNext}>
            {p.flow.label}
          </Button>
        </div>
      </div>
    );
  }
  if (p.hidden.has(p.id) || state.phase === 'notFound') return p.notFound;
  if (state.phase === 'loading') return <AnswerLoading />;
  if (state.phase === 'loadFailed') {
    return <LoadState state={state} onReload={p.onReload} onRelogin={p.onRelogin} />;
  }
  return <AnswerForm {...p} />;
}

/**
 * 読み込み中: 1 件の画面の形のまま、要約のカードと同じ位置・高さの面を置く（読み終えても段がずれない。#370 の見直し 5）
 */
function AnswerLoading() {
  return (
    <div class="record record--one answer__loading">
      <div class="record__fields">
        <div class="rinput">
          <div class="rstmt__card rstmt__card--sum answer__skel" aria-hidden="true" />
        </div>
        <p class="loading" role="status">
          読み込んでいます…
        </p>
      </div>
    </div>
  );
}

/** 最後の件の 1 行: 件数の塊「（N 件）」は折らない（「（2 / 件）」にしない。#370 の見直し 3） */
function clearedStatus(text: string) {
  const at = text.lastIndexOf('（');
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <span class="verdict__nowrap">{text.slice(at)}</span>
    </>
  );
}

/**
 * 答えられない件の空の状態の形（純粋）: 理由の文の最初の文を見出し、残りを説明に。削除された件は「見つからない」の絵、ほかは
 * 取引の一覧の絵
 */
export function blockedView(block: string | null | undefined): {
  readonly art: EmptyArtName;
  readonly title: string;
  readonly description: string | null;
} {
  const text = block ?? ANSWER_TAKEN;
  const at = text.indexOf('。');
  const title = at < 0 ? text : text.slice(0, at);
  const rest = at < 0 ? '' : text.slice(at + 1).trim();
  return {
    art: text === ANSWER_DELETED ? 'notFound' : 'noTrades',
    title,
    description: rest === '' ? null : rest,
  };
}

/**
 * チャートの 2 枠（#365 の差し込み口。今は記録する画面の 2 段目と同じ MiniCharts を包むだけ。チャートのシートを開く・選ぶの口は
 * props にまとめる）
 */
export function AnswerCharts(p: {
  readonly state: EditState;
  readonly onPick: (slot: AnySlot, file: File) => void;
  readonly onPickMany?: ((slot: AnySlot, files: File[]) => void) | undefined;
  readonly onOpen: () => void;
}) {
  const d = p.state.draft;
  return (
    <MiniCharts
      prefix="answer"
      charts={p.state.charts}
      timeframes={{ entry: d.entryChartTimeframe, exit: d.exitChartTimeframe }}
      blocked={chartNoticeOf(null, p.state.chartDropped, p.state.chartUnread)}
      extras={p.state.extras.length}
      onPick={p.onPick}
      onPickMany={p.onPickMany}
      onOpen={p.onOpen}
    />
  );
}

/** いま入力中の原資産の欄（開いている間に足が付いても、打とうとしている欄には入れない。#459） */
function typingPrice(): PriceDraftField | null {
  const id = document.activeElement?.id;
  return id === FIELD_INPUT_ID.entryPrice
    ? 'entryPrice'
    : id === FIELD_INPUT_ID.exitPrice
      ? 'exitPrice'
      : null;
}

/** 画面に置いた原資産の 2 欄・L / S（要約の名指しから押したときシートを開かない欄。#377） */
const PRICE_FOCUS: ReadonlySet<string> = new Set(['side', 'entryPrice', 'exitPrice']);
/** 要約の 2 行目と名指しから外す欄（画面の LC の枠に置いた L / S・原資産の 2 欄。#377 のデザインレビュー 2） */
const PRICES_ON_PAGE: ReadonlySet<'side' | 'entryPrice' | 'exitPrice'> = new Set([
  'side',
  'entryPrice',
  'exitPrice',
]);

/** 記録する画面の 2 段目と同じ並びの 1 画面（hook を持たない） */
function AnswerForm(p: TradeAnswerViewProps) {
  const { state } = p;
  const d = state.draft;
  const read = state.read;
  const e = read.errors;
  const saving = state.phase === 'saving';
  const errorFields = (Object.keys(e) as (keyof typeof e)[]).filter((k) => e[k] !== undefined);
  const errorLabels = [...new Set(errorFields.map((k) => FIELD_LABEL[k]))];
  const original = state.trade ? accountIdOf(state.trade.record) : DEFAULT_ACCOUNT_ID;
  const accountId = selectedAccountId(d.accountId, original);
  const switched = switchHint(findAccount(accountId, state.accounts), accountId !== original);
  const accountHint =
    state.currencyCleared && switched !== null
      ? `${switched}。${state.fxCleared ? CURRENCY_FX_CLEARED_NOTE : CURRENCY_CLEARED_NOTE}`
      : switched;
  const currency = read.currency ? currencyView(read.currency, state.preview.derivedFx) : undefined;
  const sheet = p.sheet ?? null;
  const openSheet = (s: AnswerSheet | null) => p.onSheet?.(s);
  const set =
    <K extends keyof typeof d>(field: K) =>
    (value: (typeof d)[K]) =>
      p.onUpdate({ type: 'set', field, value } as DraftAction);
  // 原資産の価格の無い振り返り待ち（#377・C108）: 開いた元の記録で決め、入力中は動かさない。
  // 原資産の 2 欄を LC の枠の LC の上に置き、取引の欄のシートからは外す
  const pricesOnPage = state.trade !== null && asksUnderlyingPrice(state.trade);
  const days = state.dayFields;
  const timesBusy = state.timesSaving === true;
  const timesDirty =
    days !== undefined &&
    state.savedClocks !== undefined &&
    clocksChanged(days, clocksOf(d), state.savedClocks);
  const legAt = sheet?.kind === 'fields' && sheet.step === 'leg' ? (sheet.leg ?? 0) : null;
  const legIndex = legAt !== null && d.legs[legAt] !== undefined ? legAt : null;
  const openLeg = (i: number) => openSheet({ kind: 'fields', step: 'leg', leg: i });
  const setLegs = (value: typeof d.legs) => p.onUpdate({ type: 'set', field: 'legs', value });
  const fields: TradeFieldsProps = {
    draft: d,
    errors: shownErrors(read, p.attempted === true, {
      lossPlanUp: read.option?.lossPlanUp === true,
      option: read.option !== undefined,
    }),
    ...(pricesOnPage ? { pricesOnPage: true } : {}),
    // エントリーが 2 つ以上の振り返り待ち（#378）: 取引の欄のシートはエントリーを読むだけの一覧に
    ...(read.fixedEntries ? { fixedEntries: read.fixedEntries } : {}),
    // 日付だけだった時刻（#393・C116）: 時・分の欄を画面の「時刻」の段に置き、取引の欄のシートからは外す
    ...(days ? { dayFields: days, timesOnPage: true } : {}),
    ...(read.dayFields?.errorAt === undefined ? {} : { errorAt: read.dayFields.errorAt }),
    instruments: state.instruments,
    marks: { ...chartPriceMarks(state.trade, d), ...(p.aiMarks ?? {}) },
    ...(state.trade?.chartPrices ? { chartNote: true } : {}),
    onUpdate: p.onUpdate,
    // LC での損失の見込みは記録する画面と同じ置き場（売りの裸だけ LC の後・ほかは取引の欄のシートの損益・手数料の後。1 画面に収める）
    ...(currency ? { currency } : {}),
    ...(read.option
      ? {
          option: {
            reading: read.option,
            legErrorAt: legFixOf(read, {
              lossPlanUp: read.option.lossPlanUp === true,
              splitMore: true,
            }),
            onOpenLeg: openLeg,
            onAddLeg: () => {
              setLegs([...d.legs, nextLeg(d.legs)]);
              openLeg(d.legs.length);
            },
            removed: p.legUndo ? legRemovedText(p.legUndo) : null,
            ...(p.onLegUndo ? { onUndoRemove: p.onLegUndo } : {}),
          },
        }
      : {}),
  };
  // LC での損失の見込み（足を持つ取引の任意の欄）: 売りの裸でなければ取引の欄のシートの損益・手数料の後（記録する画面のほかの欄と
  // 同じ並び。決定キーは 損益 → 手数料 → 見込み）
  const lossPlanHere = read.option !== undefined && read.option.lossPlanUp !== true && !d.lcMaxLoss;
  const moneyChain = enterChain(['record-pnl', 'record-fee', lossPlanHere && 'record-loss-plan']);
  const choice = accountChoiceKind(state.accounts.length);
  const account = findAccount(accountId, state.accounts);
  const line = editVerdictLine(read, state.preview, errorLabels);
  const status = line.kind === 'status' ? line.text : submitStatus(read, errorLabels);
  // 押せない理由（判定のシートの案内。記録する画面と同じ）
  const reasonHint = blockReason(read, errorLabels);
  const verdict = (titleId?: string, hintId?: string) => (
    <Verdict
      {...(titleId ? { titleId } : {})}
      {...(hintId ? { hintId } : {})}
      summary={state.preview}
      side={read.option?.autoSide ?? d.side ?? 'L'}
      pending={state.preview.judgment === undefined}
      hasErrors={errorFields.length > 0}
      hint={reasonHint}
    />
  );
  const charts = (
    <AnswerCharts
      state={state}
      onPick={(slot, f) => p.onPickChart?.(slot, f)}
      onPickMany={p.onPickCharts}
      onOpen={() => openSheet({ kind: 'chart' })}
    />
  );
  return (
    <form
      class="record record--one record--answer"
      noValidate
      onPointerDown={notePress}
      onPointerUp={notePress}
      onPointerCancel={notePress}
      onKeyDown={notePress}
      onSubmit={(ev) => {
        ev.preventDefault();
        if (!takeSubmit(ev.currentTarget)) return;
        p.onSave();
      }}
    >
      <fieldset class="record__fields" disabled={saving}>
        <legend class="sr-only">振り返り待ちに答えを入れる</legend>
        {p.resumedAt != null && state.phase === 'editing' ? (
          <p class="draft__resumed">{resumedNote('record', p.resumedAt, p.now ?? Date.now())}</p>
        ) : null}

        <div class="rinput">
          <SummaryCard
            prefix="answer"
            summary={tradeSummary(
              summaryDraftOf(d, days),
              e,
              {},
              read.option,
              read.currency?.account,
              'record',
              p.factPnl,
              pricesOnPage ? PRICES_ON_PAGE : undefined,
              read.fixedEntries,
            )}
            accountChip={choice === 'select' && account ? account.name : null}
            attempted={p.attempted === true}
            onFields={(focus) => {
              // 画面に置いた原資産の 2 欄・L / S はシートを開かずにその欄へ（#377）
              if (pricesOnPage && focus && PRICE_FOCUS.has(focus)) {
                focusFixField(FIELD_INPUT_ID[focus as keyof typeof FIELD_INPUT_ID]);
                return;
              }
              openSheet({ kind: 'fields', ...(focus ? { focus } : {}) });
            }}
          >
            {choice === 'segment' ? (
              <div class="rsum__accounts">
                <AccountField
                  accounts={state.accounts}
                  value={accountId}
                  onChange={set('accountId')}
                  hint={accountHint}
                />
              </div>
            ) : choice === 'select' && accountHint ? (
              <p class="field__hint rsum__hint">{accountHint}</p>
            ) : null}
          </SummaryCard>
        </div>

        {pricesOnPage ? null : charts}

        {/* 当時の足（#386・C112）: 見てから選ぶ順に、押して入る LC の欄のすぐ前。スクショの 2 枠とは別の見出し */}
        {p.bars ? <BarsChart {...p.bars} disabled={saving} /> : null}

        {/* 足の依頼（#404・C121・#417 の C125）: 足の要約の無い取引は当時の足と同じ所（LC を入れる前に手がかりを頼めると気づける）。
            出せるは見出しの行だけ（当時の足より低い = LC の欄は 1 画面目のまま）。当時の足とは排他（要約があれば段なし） */}
        {p.barsRequest ? (
          <BarsRequestView {...p.barsRequest} disabled={saving || state.timesSaving === true} />
        ) : null}

        <div class="record__lc">
          {pricesOnPage ? <UnderlyingFields {...fields} /> : null}
          <LcFields {...fields} />
        </div>

        {/* 原資産の価格の無い振り返り待ち（#377）は、原資産の 2 欄と LC を最初の画面に入れるため、チャートを LC の枠の後ろへ */}
        {pricesOnPage ? charts : null}

        <div class="record__taps">
          <TapFields {...fields} moveHintInInfo />
          {state.preview.showGapSlip ? (
            <Segment
              label="窓・滑りでしたか"
              value={d.gapSlip === 'unanswered' ? null : d.gapSlip}
              onChange={set('gapSlip')}
              options={[
                { value: 'yes', label: 'はい' },
                { value: 'no', label: 'いいえ' },
              ]}
            />
          ) : null}
        </div>

        {/* 日付だけだった時刻（#393・C116）: 日付を見せたまま時・分だけを入れる任意の段。主の入力（LC と 2 つのタップ）の後ろに置く
            （#393 のデザインレビュー 1）。時・分は主の ［保存］ でも答えと一緒に保存する。［時刻だけ先に保存］ は時・分が保存済みと
            違う間だけで、保存の後はボタンと同じ位置に結果の 1 行（デザインレビュー 3） */}
        {days ? (
          <section
            id={ANSWER_TIMES_ID}
            class="record__times"
            aria-labelledby={ANSWER_TIMES_TITLE_ID}
          >
            <div class="record__timeshead">
              <h2 id={ANSWER_TIMES_TITLE_ID} class="part__title">
                {ANSWER_TIMES_TEXT.title}
              </h2>
              <InfoTip
                label={ANSWER_TIMES_INFO.label}
                body={ANSWER_TIMES_INFO.body}
                id={ANSWER_TIMES_INFO.id}
              />
            </div>
            <DayClockFields {...fields} />
            {timesDirty && p.onSaveTimes ? (
              <Button
                id={ANSWER_TIMES_SAVE_ID}
                variant="secondary"
                disabled={timesBusy || saving}
                onClick={p.onSaveTimes}
              >
                {ANSWER_TIMES_TEXT.save}
              </Button>
            ) : null}
            <p class="record__timesnote" role="status">
              {state.timesSaved ? (
                <>
                  <Icon name="check" />
                  <span>{answerTimesSavedText(days, p.barsRequest?.state.kind ?? null)}</span>
                </>
              ) : null}
            </p>
          </section>
        ) : null}

        <BatchReadSheet
          id="answer-batch-sheet"
          batch={state.batch}
          onCancel={() => p.onCancelBatch?.()}
        />

        {/* 取引の欄（段 main = 取引・損益・手数料と足の一覧 / 段 leg = 足 1 本の欄） */}
        <Sheet
          id={ANSWER_SHEET_ID.fields}
          open={sheet?.kind === 'fields'}
          kind="form"
          title={legIndex !== null ? `足 ${legIndex + 1}` : FIELDS_SHEET_TITLE}
          lead={
            legIndex !== null ? (
              <button
                type="button"
                class="info__up"
                aria-label={`${FIELDS_SHEET_TITLE}へ戻る`}
                onClick={() => openSheet({ kind: 'fields', step: 'main' })}
              >
                <Icon name="back" />
                <span>{FIELDS_SHEET_TITLE}</span>
              </button>
            ) : null
          }
          focusKey={
            sheet?.kind === 'fields' ? (legIndex !== null ? `leg-${legIndex}` : 'main') : 'none'
          }
          onDismiss={(reason) => {
            const up = legIndex !== null ? stepDismiss(reason, 1) === 'up' : false;
            openSheet(up ? { kind: 'fields', step: 'main' } : null);
          }}
        >
          {legIndex !== null && d.legs[legIndex] ? (
            <div class="record__sheetbody">
              <LegEditor
                leg={d.legs[legIndex]}
                index={legIndex}
                {...(read.option?.legErrors[legIndex]
                  ? { errors: read.option.legErrors[legIndex] }
                  : {})}
                onChange={(leg) => setLegs(d.legs.map((x, i) => (i === legIndex ? leg : x)))}
                onRemove={() => {
                  const leg = d.legs[legIndex];
                  if (leg) p.onLegRemoved?.({ leg, index: legIndex });
                  setLegs(d.legs.filter((_, i) => i !== legIndex));
                  openSheet({ kind: 'fields', step: 'main' });
                }}
              />
            </div>
          ) : (
            <div class="record__sheetbody">
              <TradeCoreFields
                {...fields}
                accounts={choice === 'select' ? state.accounts : []}
                accountId={accountId}
                {...(choice === 'select' ? { accountHint } : {})}
              />
              <MoneyFields {...fields} chain={moneyChain} />
              {lossPlanHere ? (
                <LossPlanField {...fields} enter={enterPropsOf(moneyChain, 'record-loss-plan')} />
              ) : null}
            </div>
          )}
        </Sheet>

        <Sheet
          id={ANSWER_SHEET_ID.chart}
          open={sheet?.kind === 'chart'}
          kind="form"
          title="チャート"
          onDismiss={() => openSheet(null)}
        >
          <ChartPanel
            idPrefix="answer"
            title="チャート（任意）"
            charts={state.charts}
            extras={state.extras}
            timeframes={{ entry: d.entryChartTimeframe, exit: d.exitChartTimeframe }}
            blocked={chartNoticeOf(null, state.chartDropped, state.chartUnread)}
            {...(p.onPickChart ? { onPick: p.onPickChart } : {})}
            {...(p.onPickCharts ? { onPickMany: p.onPickCharts } : {})}
            {...(p.onRemoveChart ? { onRemove: p.onRemoveChart } : {})}
            {...(p.onAcceptChartTimeframe ? { onAccept: p.onAcceptChartTimeframe } : {})}
            {...(p.onAddExtraChart ? { onAddExtra: p.onAddExtraChart } : {})}
            {...(p.onExtraNote ? { onNote: p.onExtraNote } : {})}
            onTimeframe={(slot, value) => {
              if (isMainSlot(slot))
                p.onUpdate({ type: 'set', field: CHART_TIMEFRAME_FIELD[slot], value });
              else p.onExtraTimeframe?.(slot, value);
            }}
          />
        </Sheet>

        <Sheet
          id={ANSWER_SHEET_ID.verdict}
          open={sheet?.kind === 'verdict' && p.twoCol !== true}
          kind="info"
          title="判定"
          onDismiss={() => openSheet(null)}
        >
          {p.twoCol ? null : verdict(undefined, VERDICT_HINT_ID)}
        </Sheet>
      </fieldset>

      <div class="record__submit record__submit--bar">
        {p.twoCol ? (
          <RecordAside
            verdict={verdict(ASIDE_VERDICT_TITLE_ID, `${ASIDE_VERDICT_TITLE_ID}-hint`)}
            status={status}
            judged={line.kind === 'judged'}
            hintInCard={
              line.kind === 'status' &&
              state.preview.judgment === undefined &&
              reasonHint !== null &&
              p.attempted !== true
            }
          />
        ) : null}
        {state.error ? (
          <div class="notice notice--error" role="alert">
            <p>{state.error}</p>
            {state.errorKind === 'auth' ? (
              <Button variant="secondary" icon="logout" onClick={p.onRelogin}>
                もう一度ログイン
              </Button>
            ) : null}
          </div>
        ) : null}
        <VerdictLineButton
          id={ANSWER_VERDICT_LINE_ID}
          line={line}
          status={status}
          disabled={saving}
          onOpen={() => openSheet({ kind: 'verdict' })}
        />
        {/* 取引はもう記録済みで、ここでは答えを足すだけ = 編集の画面と同じ ［保存］（#370 のデザインレビュー 6） */}
        {/* ［時刻だけ先に保存］ の送信中は ［保存］ を押せない（押しても答えは送らない。押せない理由はボタンの文字。#393 のコードレビュー 2） */}
        <Button
          type="submit"
          id={ANSWER_SUBMIT_ID}
          icon="check"
          block
          disabled={saving || state.timesSaving === true}
        >
          {saving
            ? state.sendingCharts
              ? 'チャートを送っています…'
              : '保存しています…'
            : state.timesSaving
              ? ANSWER_TIMES_TEXT.saving
              : '保存'}
        </Button>
      </div>
    </form>
  );
}

/**
 * 保存の後（hook を持たない）: 判定のカード（記録する画面の保存の後と同じ形）と流れの主のボタン、心理のシート（短い形。シートの
 * 下のボタンが流れの主のボタン = 押すとシートを閉じて進む）
 */
export function AnswerSaved(p: TradeAnswerViewProps) {
  const t = p.state.trade;
  // 保存の後の取引は答えのある取引（API の応答）
  if (!t || !isAnswered(t)) return null;
  const summary = summarize(t);
  const r = t.record;
  const name = answerHeading(t, p.state.instruments, null).title.split(' · ')[0] ?? '';
  const first = summary.judgment?.reasons[0];
  const reason = first
    ? reasonText(first, r.side, summary.option?.maxLossPlan ? { maxLossPlan: true } : {})
    : undefined;
  // 全部答えた後の次の一歩（#418）: いま答えた取引を含む期間の振り返りへ（画面とシートの下のボタンの両方）
  const toReview = (id: string) =>
    p.flow.cleared ? (
      <Button
        id={id}
        variant="secondary"
        block
        href={reviewHref(periodAround(r.exit.time, Date.now(), r.source === 'import'))}
      >
        {ANSWER_REVIEW_TEXT}
      </Button>
    ) : null;
  return (
    <div class="record answer__saved">
      <Verdict
        summary={summary}
        side={r.side}
        titleId={ANSWER_SAVED_TITLE_ID}
        status={p.flow.cleared ? clearedStatus(p.flow.cleared) : ANSWER_SAVED_TEXT}
        caption={`${name} · ${sideTextOf(t, 'full')} · ${entriesText(r, t.chartPrices)}`}
      />
      {p.emotion?.error && p.sheet?.kind !== 'emotion' ? (
        <p class="notice notice--error" role="alert">
          {p.emotion.error}
        </p>
      ) : null}
      <Button id={ANSWER_NEXT_ID} block onClick={p.flow.onNext}>
        {p.flow.label}
      </Button>
      {toReview(ANSWER_REVIEW_ID)}
      {p.emotion ? (
        <Sheet
          id={ANSWER_SHEET_ID.emotion}
          open={p.sheet?.kind === 'emotion'}
          kind="form"
          title={ANSWER_SAVED_TEXT}
          onDismiss={() => p.onSheet?.(null)}
        >
          <EmotionSheetBody
            prefix="answer"
            context="saved"
            state={p.emotion}
            verdicts={[
              {
                grade: summary.judgment?.grade ?? null,
                ...(summary.r === undefined ? {} : { r: summary.r }),
                ...(reason ? { reason } : {}),
              },
            ]}
            {...(p.emotionHidden ? { hidden: p.emotionHidden } : {})}
            {...(p.emotionShort ? { short: p.emotionShort } : {})}
            closeLabel={p.flow.label}
            closePrimary
            after={toReview(`${ANSWER_REVIEW_ID}-sheet`)}
            onToggle={(id) => p.onEmotionToggle?.(id)}
            onClose={p.flow.onNext}
          />
        </Sheet>
      ) : null}
    </div>
  );
}
