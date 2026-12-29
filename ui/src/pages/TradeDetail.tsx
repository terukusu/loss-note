// 取引の詳細（Issue #9 契約 U-2。設計書 7.5・9.2、ADR-0006 決定 4。#131 で 1 画面の形に作り直した）:
// - 取引のタブの次の画面。上の帯に「‹ 前の画面」・題（銘柄 · L / S）・［編集］・「…」（操作のシート: 今の値と比べる・削除）
// - 1 画面目に判定のカード（バッジ・LC の物差し〔主役。崩れの文の後・数の前。#231・C66〕・R・リスク・損益・理由・3 つのタップの答えの札）とチャート 2 枚を横に並べる
//   （押すと全画面で見る層）。追加のチャート（#89）は 2 枚の下に同じ形で並べる
// - 足の要約のある取引はチャートの並びの後ろに当時の足（見るだけ。#387・C113。components/BarsChart.tsx の mode 'view'）
// - 足の要約の無い取引は同じ所に足の依頼の段（［チャートを作る］ と依頼の 4 つの状態。#404・C121。components/BarsRequest.tsx）
// - チャートの下に「なぜ」のカード 1 枚（題は判定の段・心理 → Good / More → 総評。#248・C69）
// - 「すべての欄」「総評」は次の画面（押せる行。その場で開かない。総評の行は「なぜ」のカードの最後）
// - 比較のシートは見るだけ。［編集で今の値にする］ で編集を「今の値」を選んだ状態で開く（写し直すのは編集の保存のとき。#31 の P4）
// - 消すは確認を挟まない（[元に戻す] はアプリの殻のトースト。ADR-0007）。無い ID・ほかの利用者の取引・消した印の取引は
//   「この取引は見つかりません」と一覧へのリンク
// チャートは API から読んだバイト列を canvas に描く（object URL・data URL・img を使わない。CSP を広げない）。
// 見出しは取引が読めたら「銘柄 · L / S」（読めるまで・見つからないときは「取引の詳細」。h1 の要素は同じなので
// 画面の移りで当てたフォーカスは外れない）。
// TradeDetail は hook を持たない（App・経路のテストが 1 段だけ呼ぶ）。「見つかりません」の面は TradeDetail が作って渡す。
// TradeDetailView も hook を持たない（開いているシートは TradeDetailScreen が持って渡す）
import '../styles/detail.css';
import { Fragment, type JSX } from 'preact';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { type EmotionTagId, normalizeEmotions } from '../../../core/emotion-tags';
import { accountCurrencyOf, isPendingReview } from '../../../core/record';
import {
  normalizeReflection,
  type ReflectionSide,
  type ReflectionTopicId,
} from '../../../core/reflection';
import { api, signOutActive } from '../auth/session';
import { type BackTarget, TopBar } from '../components/AppBar';
import { BarsChart, type BarsChartProps, useBarsChart } from '../components/BarsChart';
import {
  BarsRequestView,
  type BarsRequestViewProps,
  useBarsRequest,
} from '../components/BarsRequest';
import { Button, IconButton, RowLink } from '../components/Button';
import { EXTRA_TITLE } from '../components/ChartPanel';
import { useEmotionChoices } from '../components/EmotionChoices';
import { EmotionCard, EmotionSheetBody } from '../components/Emotions';
import { EmptyState } from '../components/EmptyState';
import { BrokenGroupNotice, GroupLineLink, GroupPickerBody } from '../components/GroupParts';
import { InfoTip } from '../components/InfoTip';
import { LegTable } from '../components/LegTable';
import { PendingCard } from '../components/PendingCard';
import { ReflectionCard, ReflectionSheetBody } from '../components/Reflection';
import { ResnapshotSummary } from '../components/Resnapshot';
import { Sheet } from '../components/Sheet';
import { Verdict } from '../components/Verdict';
import { hasManyAccounts, tradeAccountName, verdictAsideText } from '../lib/accounts';
import { answerHref } from '../lib/answer-queue';
import { APP_NAME } from '../lib/app-name';
import { type DraftFacts, detailBarsTrade, storedFacts } from '../lib/bars-chart';
import { enterTimeHref, failureFixHrefs, shotHref } from '../lib/bars-request';
import { type AnySlot, isMainSlot } from '../lib/charts';
import { INTERVIEW_BUTTON, interviewGrade } from '../lib/chat';
import { ChatContext } from '../lib/chat-context';
import { DeletionsContext, NO_HIDDEN } from '../lib/deletions-context';
import {
  ACTIONS_LABEL,
  CHARTS_NONE_TEXT,
  chartCaption,
  chartCaptionParts,
  chartsCompact,
  commentHref,
  DELETE_LABEL,
  DELETE_NOTE,
  DETAIL_CHARTS_ADD,
  DETAIL_PART_EDIT,
  DETAIL_SHEET_ID,
  type DetailSheet,
  detailActions,
  detailBarsBands,
  detailOpenPnl,
  editPartHref,
  fieldsHref,
  groupActionOf,
  partEditLabel,
  shownJudgment,
  WHY_INFO_ID,
  WHY_TITLE_ID,
  whyCardModel,
} from '../lib/detail-view';
import { answerKey, DRAFT_DOT_TEXT, editKey } from '../lib/drafts';
import { DraftsKeptContext } from '../lib/drafts-context';
import { editBlock } from '../lib/edit-form';
import { hiddenOf } from '../lib/emotion-choices-controller';
import {
  createEmotionController,
  type EmotionController,
  type EmotionState,
} from '../lib/emotion-controller';
import { EMOTION_SHEET_TITLE } from '../lib/emotion-tags';
import {
  createPickerController,
  type PickerController,
  type PickerState,
} from '../lib/group-controller';
import { legRows } from '../lib/option-view';
import {
  DELETE_MEMBER_NOTE,
  groupHref,
  LINK_LABEL,
  memberLineText,
  OPEN_GROUP_LABEL,
  PICKER_TITLE,
  previewLine,
  volumeLine,
} from '../lib/position-group';
import { REFLECTION_TITLE, reflectionCardSides } from '../lib/reflection';
import {
  createReflectionController,
  type ReflectionController,
  type ReflectionState,
} from '../lib/reflection-controller';
import { createRequest } from '../lib/request';
import {
  COMPARE_ROW_LABEL,
  COMPARE_SHEET_TITLE,
  compareRowMeta,
  DETAIL_COMPARE_NOTE,
  detailOffer,
  EDIT_CURRENT_LABEL,
  editCurrentHref,
  type ResnapshotOffer,
} from '../lib/resnapshot';
import { tradeEmotionHref } from '../lib/review-trades';
import { type Navigator, NavigatorContext } from '../lib/router';
import { FROM_LABEL, screenLabel, titleOf } from '../lib/routes';
import { splitDeleteNav } from '../lib/split-view';
import { browserCodec } from '../lib/statement-image';
import {
  type ChartView,
  createTradeDetailController,
  type DetailState,
} from '../lib/trade-detail-controller';
import {
  type ChartSlotView,
  chartSlots,
  detailHeading,
  shortLabel,
  tapAnswers,
  timeframeNote,
} from '../lib/trade-view';
import { LoadState } from './Trades';

/** 取引が読めるまでの描く事実（取引が無ければ要約も無いので描かない） */
const NO_FACTS: DraftFacts = { entries: [], exit: {}, side: null, option: false, lc: null };

/** 「この取引は見つかりません」と一覧へのリンク（詳細・直すで同じ。V4・KEEP-3） */
export function notFoundState(): JSX.Element {
  return (
    <EmptyState
      art="notFound"
      title="この取引は見つかりません"
      description="削除されたか、URL が間違っている可能性があります。"
    >
      <Button href="/trades" variant="secondary" icon="back">
        一覧へ戻る
      </Button>
    </EmptyState>
  );
}

/**
 * pane = 取引のタブの分割の右（#135・9.5）: 「‹ 取引」を置かない（一覧が左に見えている）。消した後は split-view.ts の
 * splitDeleteNav（`/trades` ではその場 = 右が次の先頭に替わる、`/trades/{id}` では `/trades` へ戻る）
 */
export function TradeDetail({ id, pane }: { readonly id: string; readonly pane?: boolean }) {
  return <TradeDetailScreen id={id} notFound={notFoundState()} pane={pane === true} />;
}

function TradeDetailScreen({
  id,
  notFound,
  pane,
}: {
  readonly id: string;
  readonly notFound: JSX.Element;
  readonly pane: boolean;
}) {
  const controller = useMemo(
    () =>
      createTradeDetailController({
        api,
        id,
        preview: (bytes, type) => browserCodec.preview(bytes, type),
      }),
    [id],
  );
  const [state, setState] = useState<DetailState>(controller.getState());
  // 開いているシート（操作・比較・チャートを見る層。#131。画面を移ると捨てる）
  const [sheet, setSheet] = useState<DetailSheet | null>(null);
  const del = useContext(DeletionsContext);
  const nav = useContext(NavigatorContext);
  const kept = useContext(DraftsKeptContext);
  // 心理のタグ（#156）: シートを開くときに作り、閉じても送りが終わるまで残す（画面を離れたら捨てる）
  const emotion = useRef<EmotionController | null>(null);
  const [emotionState, setEmotionState] = useState<EmotionState | null>(null);
  // Good / More（#123）: 心理のタグと同じく、シートを開くときに作り、送りが終わるまで残す
  const reflection = useRef<ReflectionController | null>(null);
  const [reflectionState, setReflectionState] = useState<ReflectionState | null>(null);
  // 両建ての相手を選ぶ（#267）: シートを開くときに作り、閉じたら捨てる（結んでいる間は残す）
  const picker = useRef<PickerController | null>(null);
  const [pickerState, setPickerState] = useState<PickerState | null>(null);
  // 心理の選択肢の設定（#163）。画面を開くたびに読む（読めない・読み込み中はすべて出す）
  const choices = useEmotionChoices();
  useEffect(() => {
    const off = controller.subscribe(setState);
    void controller.load();
    return () => {
      off();
      controller.dispose();
      emotion.current?.dispose();
      emotion.current = null;
      reflection.current?.dispose();
      reflection.current = null;
      picker.current?.dispose();
      picker.current = null;
      // 別の取引へ移ったとき、前の取引の失敗の文言・集合を残さない
      setEmotionState(null);
      setReflectionState(null);
      setPickerState(null);
    };
  }, [controller]);
  const onSheet = (next: DetailSheet | null) => {
    if (next?.kind === 'emotion') {
      const cur = controller.getState();
      // 送っている間は同じ controller を使い続ける（押した集合を捨てない）。ほかは読んだ取引のタグから作り直す
      if (cur.phase === 'ready' && !emotion.current?.getState().sending) {
        emotion.current?.dispose();
        const c = createEmotionController({
          request: createRequest(api),
          tradeIds: [cur.trade.id],
          initial: normalizeEmotions(cur.trade.emotionTags),
          onSaved: (tags) => controller.applyEmotionTags(tags),
        });
        emotion.current = c;
        c.subscribe(setEmotionState);
      }
    }
    // ✕・戻るで閉じたら書きかけを捨てる（送り中で controller を使い続けるときも、開き直したら空の欄。設計書 9.4）
    if (next?.kind !== 'reflection' && reflection.current) {
      reflection.current.setDraft('good', '');
      reflection.current.setDraft('more', '');
    }
    if (next?.kind === 'reflection') {
      const cur = controller.getState();
      // 送っている間は同じ controller を使い続ける（押した値・書きかけを捨てない）。ほかは読んだ取引の値から作り直す
      if (cur.phase === 'ready' && !reflection.current?.getState().sending) {
        reflection.current?.dispose();
        const c = createReflectionController({
          request: createRequest(api),
          tradeIds: [cur.trade.id],
          initial: cur.trade.reflection,
          onSaved: (r) => controller.applyReflection(r),
        });
        reflection.current = c;
        c.subscribe(setReflectionState);
      }
    }
    if (next?.kind === 'link') {
      const cur = controller.getState();
      if (cur.phase === 'ready' && !picker.current) {
        const c = createPickerController({
          request: createRequest(api),
          base: cur.trade,
          instruments: cur.instruments,
          // 消した印の取引（[元に戻す] を待っている）は候補に出さない
          isHidden: (tid) => del?.state.hidden.has(tid) ?? false,
        });
        picker.current = c;
        c.subscribe(setPickerState);
        void c.load();
      }
    } else if (picker.current) {
      // 閉じたら捨てる（選んだ組は残さない。結んでいる間は結果を待つ）
      const ps = picker.current.getState();
      if (ps.phase !== 'ready' || !ps.saving) {
        picker.current.dispose();
        picker.current = null;
        setPickerState(null);
      }
    }
    setSheet(next);
  };
  // 取引が読めたら、タブ・履歴の名前も見出しと同じにする
  const heading =
    state.phase === 'ready'
      ? detailHeading(state.trade, state.instrumentName, state.accounts)
      : null;
  // 当時の足（#387・C113）: 足の要約のある取引だけ読み、見るだけ（onLc なし）。描く事実は保存した記録
  const shown = detailBarsTrade(state);
  const openPnlAt = detailOpenPnl(state);
  const bars = useBarsChart(shown, shown ? storedFacts(shown) : NO_FACTS, {
    api,
    prefix: 'detail',
    ...(heading ? { name: heading.title } : {}),
    // 物差しの帯（#415 R5）: 単独の判定のカード（物差し）を出す取引だけ（振り返り待ち・両建てのまとまりのメンバーは出さない）
    bands: detailBarsBands(state),
    pnl: openPnlAt,
  });
  // 足の依頼（#404・C121）: 足の要約の無い取引だけ。状態は保存した取引で決め、送れた印は詳細の controller に写す
  const barsRequest = useBarsRequest(state.phase === 'ready' ? state.trade : null, {
    api,
    prefix: 'detail',
    pnl: openPnlAt,
    onSaved: (req, updatedAt, bars, now, prices) =>
      controller.applyBarsRequest(req, updatedAt, bars, now, prices),
    // 出せないときの ［時刻を入れる］（振り返り待ちは答えの画面・答えのある取引は編集の画面。#404 のデザインレビュー 5）
    timeHref:
      state.phase === 'ready' ? enterTimeHref(state.trade, editBlock(state.trade) === null) : null,
    // 付けられなかったの直す場所（取引の欄・時刻 = 編集の画面か答えの画面・銘柄 = 設定の銘柄。#417 のデザインレビュー 2）
    ...(state.phase === 'ready'
      ? {
          fixHrefs: failureFixHrefs(state.trade, editBlock(state.trade) === null),
          // アプリでは作れない取引の代わりの道（スクショの無い取引だけ。#441）
          shot: shotHref(state.trade, editBlock(state.trade) === null),
        }
      : {}),
  });
  // AI に聞くの会話のシート（#305 の ［この取引を振り返る］。殻に 1 つ。無い = テスト・部品だけの描画）
  const chatHost = useContext(ChatContext);
  useEffect(() => {
    // 分割の右で `/trades` に出している先頭の取引（#135）は、タブの名前を一覧のまま（URL の画面と合わせる）
    if (pane && nav?.current.route.name !== 'trade') return;
    if (heading) document.title = `${heading.title} ${heading.sub} — ${APP_NAME}`;
    else document.title = titleOf({ name: 'trade', id });
  }, [heading?.title, heading?.sub, id]);
  return (
    <TradeDetailView
      id={id}
      onInterview={chatHost ? () => chatHost.interview() : undefined}
      back={
        // 分割の右（#135）は ‹ 取引 を置かない（一覧が左に見えている）。場所のシート（AI に聞く）から進んだときは、戻ると場所が
        // 開き直すので ‹ AI に聞く を置く（#323）
        pane && nav?.current.mark.from === undefined
          ? null
          : backTargetOf(nav, '/trades', (t) => chatHost?.canReturn(t) ?? false)
      }
      state={state}
      {...(bars ? { bars } : {})}
      {...(barsRequest ? { barsRequest } : {})}
      sheet={sheet}
      onSheet={onSheet}
      {...(emotionState ? { emotion: emotionState } : {})}
      onEmotionToggle={(id) => emotion.current?.toggle(id)}
      emotionHidden={hiddenOf(choices.state)}
      {...(reflectionState ? { reflection: reflectionState } : {})}
      onReflection={{
        toggle: (side, id) => reflection.current?.toggle(side, id),
        draft: (side, text) => reflection.current?.setDraft(side, text),
        add: (side) => reflection.current?.addNote(side),
        remove: (side, i) => reflection.current?.removeNote(side, i),
        done: () => reflection.current?.commitDrafts() ?? true,
      }}
      {...(state.phase === 'ready'
        ? {
            emotionHref: (tag: EmotionTagId) => tradeEmotionHref(state.trade, tag, Date.now()),
          }
        : {})}
      {...(pickerState
        ? {
            picker: {
              state: pickerState,
              members: picker.current?.members() ?? [],
              onToggle: (tid: string) => picker.current?.toggle(tid),
              onSwap: () => picker.current?.swap(),
              onRetry: () => void picker.current?.load(),
              onLink: () => {
                const c = picker.current;
                if (!c) return;
                void c.link().then((gid) => {
                  if (gid === null || picker.current !== c) return;
                  c.dispose();
                  picker.current = null;
                  setPickerState(null);
                  setSheet(null);
                  nav?.push(groupHref(gid));
                });
              },
            },
          }
        : {})}
      onUnlinkGroup={() => {
        void controller.unlinkGroup();
      }}
      onReloadGroup={() => {
        void controller.reloadGroup();
      }}
      hidden={del?.state.hidden ?? NO_HIDDEN}
      notFound={notFound}
      editDraft={kept.has(editKey(id))}
      answerDraft={kept.has(answerKey(id))}
      onDelete={() => {
        // 確認を挟まずに消す（取り消しはトーストの [元に戻す]。P4）。前の画面（取引のタブなら一覧）へ戻る（9.7 の 6。
        // 置き換えると同じ URL の一覧が 2 段並ぶ。消した取引は印で隠れる）。操作のシートの段は back が先に巻き戻す
        setSheet(null);
        const stay = pane && nav !== null && splitDeleteNav(nav.current.route) === 'stay';
        if (state.phase === 'ready') {
          del?.remove(id, shortLabel(state.trade, state.instrumentName), { stay });
        }
        if (stay) return;
        nav?.back('/trades');
      }}
      onReloadChart={(slot) => {
        void controller.reloadChart(slot);
      }}
      onReload={() => {
        void controller.load();
      }}
      onRelogin={() => {
        void signOutActive();
      }}
    />
  );
}

/**
 * 上の帯の「‹ 前の画面の名前」（9.2）: 今の並びの 1 つ下の画面の名前と、押すと前の画面へ（無ければ fallback へ置き換え）。
 * 殻の行き来が無い（テストで画面だけ）なら fallback へのリンク
 */
/** 上の帯の ［編集］ の ID（広い形のキーの近道 E が押す。#353。lib/shortcuts.ts の SHORTCUT_TARGET） */
export const DETAIL_EDIT_ID = 'detail-edit';
/** 振り返り待ちのカードの直後の ［答えを入れる］（#370） */
export const DETAIL_ANSWER_ID = 'detail-answer';
/** ［答えを入れる］ の文字（ui-guidelines 8.1 の操作の言葉） */
export const ANSWER_LABEL = '答えを入れる';

/**
 * 上の帯の「‹ 前の画面」。canReturn = 場所のシートの段を残して進んだ画面で、場所が開き直せるか（#323。省けば開き直せる）。
 * 開き直せない（再読み込みの後・会話を新しくした）なら、実際に着く前の画面の名前
 */
export function backTargetOf(
  nav: Navigator | null,
  fallback: string,
  canReturn?: (token: string) => boolean,
): BackTarget {
  const opts = { dev: import.meta.env.DEV };
  const stack = nav?.current.mark.stack ?? [];
  const prev = stack.length >= 2 ? stack[stack.length - 2] : undefined;
  // 場所のシート（AI に聞く）から段を残して進んだ: 戻ると場所が開き直すので、場所の名前（#323）
  const mark = nav?.current.mark;
  const from =
    mark?.from && (!canReturn || (mark.fromToken !== undefined && canReturn(mark.fromToken)))
      ? mark.from
      : undefined;
  const label = from
    ? FROM_LABEL[from]
    : (screenLabel(prev ?? fallback, opts) ?? screenLabel(fallback, opts) ?? '');
  return nav ? { label, onBack: () => nav.back(fallback) } : { label, href: fallback };
}

export interface TradeDetailViewProps {
  readonly id: string;
  /** ［この取引を振り返る］（#305・8.1 の聞き取り。判定が B・C の取引だけ出す。無ければ出さない） */
  readonly onInterview?: (() => void) | undefined;
  /** 上の帯の「‹ 前の画面」（省けば「‹ 取引」で一覧へのリンク。null = 置かない = 分割の右。#135） */
  readonly back?: BackTarget | null;
  readonly state: DetailState;
  /** 当時の足（#387・C113。見るだけ。足の要約の無い取引・省けば出さない） */
  readonly bars?: Omit<BarsChartProps, 'disabled'>;
  /** 足の依頼の段（#404・C121。足の要約の無い取引だけ。省けば出さない） */
  readonly barsRequest?: Omit<BarsRequestViewProps, 'disabled'>;
  readonly hidden: ReadonlySet<string>;
  readonly notFound: JSX.Element;
  readonly onDelete: () => void;
  readonly onReloadChart: (slot: AnySlot) => void;
  readonly onReload: () => void;
  readonly onRelogin: () => void;
  /** この取引の編集の書きかけを残している（[編集] に印の点。#75） */
  readonly editDraft?: boolean;
  /** 振り返り待ちに答えを入れる画面の書きかけを残している（［答えを入れる］ の点。#370） */
  readonly answerDraft?: boolean;
  /** 開いているシート（#131。省けばどれも閉じている） */
  readonly sheet?: DetailSheet | null;
  /** シートを開く・替える・閉じる（null） */
  readonly onSheet?: (sheet: DetailSheet | null) => void;
  /** 心理のタグの付け外し（#156。省けばシートの中身を出さない） */
  readonly emotion?: EmotionState;
  readonly onEmotionToggle?: (id: EmotionTagId) => void;
  /** 心理の選択肢に出さないタグ（#163 の設定。省く・読めない・読み込み中 = すべて出す） */
  readonly emotionHidden?: readonly EmotionTagId[];
  /** 心理のチップの行き先（#188。同じ心理の「期間の取引」。省けばチップは押せない札） */
  readonly emotionHref?: (id: EmotionTagId) => string;
  /** Good / More の付け外し・書く（#123。省けばシートの中身を出さない） */
  readonly reflection?: ReflectionState;
  readonly onReflection?: ReflectionActions;
  /** 両建ての相手を選ぶシート（#267。省けばシートの中身を出さない） */
  readonly picker?: PickerProps;
  /** 崩れたまとまりを解く（#267） */
  readonly onUnlinkGroup?: () => void;
  /** まとまりを読み直す（読めなかったとき） */
  readonly onReloadGroup?: () => void;
}

/** 相手を選ぶシートの状態と操作（#267） */
export interface PickerProps {
  readonly state: PickerState;
  readonly members: ReturnType<PickerController['members']>;
  readonly onToggle: (id: string) => void;
  readonly onSwap: () => void;
  readonly onRetry: () => void;
  readonly onLink: () => void;
}

/** Good / More のシートの操作（#123） */
export interface ReflectionActions {
  readonly toggle: (side: ReflectionSide, id: ReflectionTopicId) => void;
  readonly draft: (side: ReflectionSide, text: string) => void;
  readonly add: (side: ReflectionSide) => void;
  readonly remove: (side: ReflectionSide, index: number) => void;
  /** ［完了］: 書きかけを足す。足せない欄があれば false（閉じない） */
  readonly done: () => boolean;
}

/** 「…」のボタンの id */
export const DETAIL_MORE_ID = 'detail-more';

/** 上の帯（‹ 前の画面・題・［編集］・「…」）・決済の時刻の行・判定のカード・チャート・次の画面への行・シート（hook を持たない） */
export function TradeDetailView(p: TradeDetailViewProps) {
  const { state } = p;
  const back: BackTarget | null =
    p.back === undefined ? { label: '取引', href: '/trades' } : p.back;
  const plain = <TopBar back={back} title="取引の詳細" />;
  if (p.hidden.has(p.id) || state.phase === 'notFound') {
    return (
      <>
        {plain}
        {p.notFound}
      </>
    );
  }
  if (state.phase !== 'ready') {
    return (
      <>
        {plain}
        <LoadState {...p} />
      </>
    );
  }
  const t = state.trade;
  const block = editBlock(t);
  const h = detailHeading(t, state.instrumentName, state.accounts);
  const offer = detailOffer(t, state.instruments, state.accounts);
  const sheet = p.sheet ?? null;
  const open = (s: DetailSheet | null) => p.onSheet?.(s);
  return (
    <>
      <TopBar
        back={back}
        title={h.title}
        actions={
          <>
            {block === null ? (
              <Button
                href={`/trades/${t.id}/edit`}
                id={DETAIL_EDIT_ID}
                variant="secondary"
                size="sm"
                {...(p.editDraft ? { dot: DRAFT_DOT_TEXT } : {})}
              >
                編集
              </Button>
            ) : isPendingReview(t.record) ? (
              // 振り返り待ち（#369 のデザインレビュー 6）: ［編集］ の無い帯でも題の位置を答えのある詳細とそろえる、見えない同じ幅の
              // 置き場（読み上げ・フォーカスの外。押せない）。ほかの画面の帯は変えない
              <span class="btn btn--secondary btn--sm appbar__slot" aria-hidden="true">
                編集
              </span>
            ) : null}
            <IconButton
              icon="more"
              label={ACTIONS_LABEL}
              id={DETAIL_MORE_ID}
              class="appbar__more"
              onClick={() => open({ kind: 'actions' })}
            />
          </>
        }
      />
      <div class="detail__head">
        <p class="detail__when">
          {/* 幅 480px 以上だけ「エントリー … → 」を頭に（360 は見出しの下の行を 1 行に保つ。#58 デザインレビュー 5） */}
          {h.entry ? <span class="detail__entry">{h.entry} → </span> : null}
          {/* 区切り（決済の日時・保有・口座）の中では折らず、「·」は後ろの区切りの頭に付ける（判定の枠の数量の行と同じ） */}
          {h.sub.split(' · ').map((seg, i) => (
            <Fragment key={seg}>
              {i > 0 ? ' ' : null}
              <span class="detail__seg">{i > 0 ? `· ${seg}` : seg}</span>
            </Fragment>
          ))}
        </p>
      </div>
      <DetailBody {...p} />
      <DetailSheets {...p} offer={offer} sheet={sheet} open={open} />
    </>
  );
}

function DetailBody(p: TradeDetailViewProps) {
  const { state } = p;
  if (state.phase !== 'ready') return null;
  const t = state.trade;
  const block = editBlock(t);
  // 口座が 2 つ以上のときだけ、どの口座の資金（記録したとき）で割ったかの 1 行（U17）
  const accountLine = hasManyAccounts(state.accounts)
    ? verdictAsideText(tradeAccountName(t, state.accounts), t.snapshot.capitalYen, {
        recorded: true,
        currency: accountCurrencyOf(t.snapshot),
      })
    : undefined;
  const g = state.group ?? { phase: 'none' as const };
  // 振り返り待ち（#369・C105）: 判定のカードの代わりに「振り返り待ち」のカード（判定・物差し・R・リスク・損益・口座の 1 行・
  // 答えの札を出さない）。振り返り待ちを説明する文はカードの 1 行だけ（編集できない理由の 1 行を重ねない）
  const pending = isPendingReview(t.record);
  // ［答えを入れる］（#370・C106）: 振り返り待ちの取引で唯一の次の行動なので主の重さ・幅いっぱい。カードの状態の 1 行の直下に、
  // カードと 1 枚の面に見えるよう包みの中に置く（PendingCard の section の中には置かない = C105 のカードは押せるものを持たない。
  // デザインレビュー 2）。押すとこの取引から 1 件ずつ答えを入れる流れ
  const verdict = pending ? (
    <div class="card pendingcard__group">
      <PendingCard trade={t} />
      <div class="pendingcard__act">
        <Button
          href={answerHref(t.id)}
          id={DETAIL_ANSWER_ID}
          block
          {...(p.answerDraft ? { dot: DRAFT_DOT_TEXT } : {})}
        >
          {ANSWER_LABEL}
        </Button>
      </div>
    </div>
  ) : (
    <Verdict
      summary={state.summary}
      side={t.record.side}
      titleId="detail-verdict-title"
      rulerFirst
      {...(accountLine === undefined ? {} : { account: accountLine })}
      taps={{
        items: tapAnswers(t, state.summary.judgment),
        note: timeframeNote(t),
        // 計画・実行の答えから編集のその部分へ（直せる取引だけ。#283・C83 の段階 E）
        ...(block === null
          ? {
              edit: (
                <PartEdit id={t.id} edit={DETAIL_PART_EDIT.taps} draft={p.editDraft === true} />
              ),
            }
          : {}),
      }}
    />
  );
  return (
    <div class="detail">
      {/* 両建てのまとまりのメンバー（#267・7.7）: 単独の判定・R・LC の物差しは出さず、まとまりの判定への 1 行。崩れたまとまりは
          知らせと ［解く］ と単独の判定。読めるまで・読めなかったときも単独の判定は出さない（C78） */}
      {g.phase === 'none' ? (
        verdict
      ) : g.phase === 'loading' ? (
        <p class="detail__note gline__status" role="status">
          両建てのまとまりを読み込んでいます…
        </p>
      ) : g.phase === 'failed' ? (
        <div class="detail__note gline__status">
          <p role="alert">両建てのまとまりを読み込めませんでした。</p>
          <Button variant="secondary" size="sm" onClick={() => p.onReloadGroup?.()}>
            再読み込み
          </Button>
        </div>
      ) : g.state.kind === 'broken' ? (
        <>
          <BrokenGroupNotice
            busy={g.unlinking === true}
            error={g.error}
            onUnlink={() => p.onUnlinkGroup?.()}
          />
          {verdict}
        </>
      ) : (
        <GroupLineLink
          id="detail-group-line"
          href={groupHref(g.state.group.id)}
          text={memberLineText(
            g.state.members.find((m) => m.trade.id === t.id)?.role ?? 'main',
            g.state.ev.ok ? g.state.ev.judgment : undefined,
          )}
        />
      )}
      {block !== null && !pending ? <p class="detail__note">{block}</p> : null}
      {/* オプションのポジションの足（#117。設計書 7.6。1R の出どころ・最大損失は判定のカードの行） */}
      {t.record.legs !== undefined ? (
        <LegTable
          rows={legRows(t)}
          {...(block === null
            ? {
                edit: (
                  <PartEdit id={t.id} edit={DETAIL_PART_EDIT.legs} draft={p.editDraft === true} />
                ),
              }
            : {})}
        />
      ) : null}
      <ChartsView {...p} />
      {/* 当時の足（#387・C113）: スクショのチャートの並びの後ろ・「なぜ」の前（1 画面目の判定のカードとチャート 2 枚には足さない）。
          見るだけ（押す・← → は足を選んで見出しの行に時刻と OHLC。LC に入れない） */}
      {p.bars ? (
        <BarsChart {...p.bars} />
      ) : p.barsRequest ? (
        // 足の要約の無い取引（#404・C121）: 同じ置き場に ［チャートを作る］ と依頼の状態
        <BarsRequestView {...p.barsRequest} />
      ) : null}
      {/* なぜの段（#248・C69）: 心理 → Good / More → 総評を 1 枚のカードに。判定のカードとチャート 2 枚を最初の画面に収める
          （#131 の D131）ため、チャートの下に置く */}
      <DetailWhy {...p} />
      {/* 「すべての欄」は次の画面（その場で開かない。設計書 9.2・9.3） */}
      <nav class="dlist detail__links" aria-label="この取引の記録">
        <RowLink href={fieldsHref(t.id)}>すべての欄</RowLink>
      </nav>
    </div>
  );
}

/**
 * 「なぜ」のカード（#248・C69。設計書 9.2・9.4）: 題は判定の段（なぜ守れたか / なぜ崩れたか / 心理と振り返り）、崩れ・極悪で何も
 * 残していなければ題の下に 1 行の案内。中は 心理（#156。付いているチップは押すと同じ心理の期間の取引。#188）→ Good / More
 * （#123。崩れ・極悪は More → Good）→ 総評（総評がある取引だけ。先頭の 1 行を添えた押せる行 → 次の画面）。hook を持たない
 */
function DetailWhy(p: TradeDetailViewProps) {
  const { state } = p;
  if (state.phase !== 'ready') return null;
  const t = state.trade;
  // 振り返り待ち（#369・C105）は判定の前なので「なぜ守れたか / 崩れたか」を問わない（題と並びは判定の段で決まる。C69）
  if (isPendingReview(t.record)) return null;
  const tags = normalizeEmotions(t.emotionTags);
  const reflection = normalizeReflection(t.reflection);
  const filled = reflectionCardSides(reflection);
  // 両建てのメンバーはまとまりの判定の段（読んでいる間・読めなかったときは中立。#267・C78）
  const grade = shownJudgment(state.summary.judgment, state.group)?.grade ?? null;
  const m = whyCardModel(t, grade, {
    emotions: tags.length,
    reflection: filled.length > 0,
  });
  return (
    <section class="card dwhy" aria-labelledby={WHY_TITLE_ID}>
      <h2 class="dwhy__title" id={WHY_TITLE_ID}>
        {m.title}
        {/* 残すと何に効くかは「i」の中（崩れ・極悪で何も残していないときだけ。C70・#254） */}
        {m.hint !== null ? (
          <InfoTip label={m.title} body={m.hint} id={WHY_INFO_ID} size="sm" />
        ) : null}
      </h2>
      {/* 心理のタグ（#156。設計書 9.4: 付いているチップ〔押すと同じ心理の期間の取引。#188〕と ［変更］、無ければ「＋ 心理を付ける」。押すと同じシート） */}
      <EmotionCard
        tags={tags}
        error={p.sheet?.kind === 'emotion' ? null : (p.emotion?.error ?? null)}
        onOpen={() => p.onSheet?.({ kind: 'emotion' })}
        {...(p.emotionHref ? { hrefOf: p.emotionHref } : {})}
      />
      {/* Good / More（#123。設計書 9.4: 付いている話題の札と自分で書いた行と ［変更］、無ければ「＋ Good / More を書く」） */}
      <ReflectionCard
        sides={reflectionCardSides(reflection, { moreFirst: m.moreFirst })}
        error={p.sheet?.kind === 'reflection' ? null : (p.reflection?.error ?? null)}
        onOpen={() => p.onSheet?.({ kind: 'reflection' })}
      />
      {/* 8.1 の負けの直後の聞き取り（#305）: 悪い損失・極悪な損失の取引だけ。押すと会話のシートで AI が 2〜3 問だけ聞く */}
      {p.onInterview && interviewGrade(grade) ? (
        <div class="dwhy__part dwhy__interview">
          <Button variant="secondary" size="sm" icon="sparkle" onClick={p.onInterview}>
            {INTERVIEW_BUTTON}
          </Button>
        </div>
      ) : null}
      {m.comment !== null ? (
        <div class="dwhy__part dwhy__comment">
          <div class="dlist">
            <RowLink href={commentHref(t.id)}>
              <span class="dwhy__name">総評</span>
              <span class="dwhy__preview">{m.comment.preview}</span>
            </RowLink>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/**
 * 詳細の部分の ［編集］（#283・C83 の段階 E）: 見える文字「編集」の 2 番目の重さの小さなボタン。編集の画面をその部分で開く。
 * 書きかけがあれば上の帯の ［編集］ と同じ点を付け、読み上げにも同じ文を足す（部分から入っても書きかけの続きと分かる。#75）
 */
function PartEdit(p: {
  readonly id: string;
  readonly edit:
    | (typeof DETAIL_PART_EDIT)[keyof typeof DETAIL_PART_EDIT]
    | typeof DETAIL_CHARTS_ADD;
  readonly draft: boolean;
}) {
  // 「スクショなし」の行だけ見える中身が ＋ のアイコンと「スクショ」（#417 の R6）。ほかは「編集」
  const add = 'text' in p.edit;
  return (
    <Button
      href={editPartHref(p.id, p.edit.part)}
      variant="secondary"
      size="sm"
      label={partEditLabel(p.edit.label, p.draft)}
      {...(add ? { icon: 'plus' as const } : {})}
      {...(p.draft ? { dot: DRAFT_DOT_TEXT } : {})}
    >
      {add ? p.edit.text : '編集'}
    </Button>
  );
}

/**
 * エントリー時・決済時のチャートを横に並べる（ある枠は押すと全画面で見る層。無い枠は「チャートなし」）。その下に小見出し
 * 「追加のチャート（判定には使いません）」で分けて、追加のチャート（#89。追加した順・一言と時間足つき）
 */
function ChartsView(p: TradeDetailViewProps) {
  const { state } = p;
  if (state.phase !== 'ready') return null;
  const all = chartSlots(state.trade);
  const main = all.filter((c) => isMainSlot(c.slot));
  const extras = all.filter((c) => !isMainSlot(c.slot));
  const tile = (c: ChartSlotView) => (
    <ChartTile
      key={c.slot}
      c={c}
      view={state.charts[c.slot] ?? { phase: 'loading' }}
      onOpen={() => p.onSheet?.({ kind: 'chart', slot: c.slot })}
      onReload={() => p.onReloadChart(c.slot)}
    />
  );
  // 直せる取引は、チャートの並びの最後の行の右に ［編集］（編集の画面のチャートのカードへ。#283）。1 画面目に判定とチャートを
  // 収める（#131 の D131）ため、チャートの上には行を足さない
  const editable = editBlock(state.trade) === null;
  const edit = editable ? (
    <PartEdit id={state.trade.id} edit={DETAIL_PART_EDIT.charts} draft={p.editDraft === true} />
  ) : null;
  // 縮めた行の操作はスクショを足す道と分かる「＋ スクショ」（行き先は同じチャートのカード。#417 の R6）
  const add = editable ? (
    <PartEdit id={state.trade.id} edit={DETAIL_CHARTS_ADD} draft={p.editDraft === true} />
  ) : null;
  // 当時の足を描く取引（と依頼の段を出す取引。#404）でスクショが 1 枚も無ければ、空の 2 枠を 1 行に縮めて当時の足を 1 画面目へ
  // （#387 のデザインレビュー）
  // 依頼の段を出す取引（足の要約が無い。#404 のデザインレビュー 2）も同じ: 当時の足の置き場を 1 画面目へ寄せる
  if (chartsCompact(all, p.bars !== undefined || p.barsRequest !== undefined)) {
    return (
      <section class="dcharts dcharts--none" aria-labelledby="detail-charts-title">
        <h2 class="sr-only" id="detail-charts-title">
          チャート
        </h2>
        <div class="dcharts__nonerow">
          <p class="dcharts__nonetext">{CHARTS_NONE_TEXT}</p>
          {add}
        </div>
      </section>
    );
  }
  return (
    <section class="dcharts" aria-labelledby="detail-charts-title">
      <h2 class="sr-only" id="detail-charts-title">
        チャート
      </h2>
      <div class="dcharts__grid">{main.map(tile)}</div>
      {extras.length > 0 ? (
        <>
          <h3 class="charts__subtitle dcharts__subtitle">{EXTRA_TITLE}</h3>
          <div class="dcharts__grid">{extras.map(tile)}</div>
        </>
      ) : null}
      {edit ? <div class="dcharts__edit">{edit}</div> : null}
    </section>
  );
}

/** チャートの 1 枠（ある = 押せるサムネイル、無い = 「チャートなし」、読めない = 知らせと ［再読み込み］） */
function ChartTile(p: {
  readonly c: ChartSlotView;
  readonly view: ChartView;
  readonly onOpen: () => void;
  readonly onReload: () => void;
}) {
  const { c, view } = p;
  const parts = chartCaptionParts(c);
  const caption = (
    <>
      <span>{parts.name}</span>
      {parts.timeframe !== null ? <span class="dchart__tf">{parts.timeframe}</span> : null}
    </>
  );
  const extra = !isMainSlot(c.slot);
  const cls = `dchart chartview${extra ? ' chartview--extra' : ''}`;
  const tf = c.timeframe ?? '指定なし';
  if (!c.has) {
    return (
      <div class={`${cls} dchart--none`}>
        <span class="dchart__cap">{c.name}</span>
        <p class="chartview__none dchart__msg">チャートなし</p>
      </div>
    );
  }
  if (view.phase === 'failed') {
    return (
      <div class={`${cls} dchart--failed`}>
        <span class="dchart__cap">{caption}</span>
        <p class="dchart__msg dchart__msg--error" role="alert">
          チャートを読み込めませんでした
        </p>
        <Button variant="secondary" size="sm" onClick={p.onReload}>
          再読み込み
        </Button>
      </div>
    );
  }
  if (view.phase !== 'ready') {
    return (
      <div class={`${cls} dchart--loading`}>
        <span class="dchart__cap">{caption}</span>
        <p class="dchart__msg" role="status">
          チャートを読み込んでいます…
        </p>
      </div>
    );
  }
  return (
    <button
      type="button"
      class={`${cls} dchart--ready`}
      id={`detail-chart-${c.slot}`}
      aria-haspopup="dialog"
      aria-label={`${c.note ?? c.name}のチャート（${tf}）を大きく見る`}
      onClick={p.onOpen}
    >
      <span class="dchart__thumb" aria-hidden="true">
        <canvas
          class="chart__preview chartview__canvas dchart__canvas"
          width={view.preview.width}
          height={view.preview.height}
          ref={(el: HTMLCanvasElement | null) => {
            if (el) view.preview.draw(el);
          }}
        />
      </span>
      <span class="dchart__cap" aria-hidden="true">
        {caption}
      </span>
    </button>
  );
}

/** 操作のシート・比較のシート・チャートを見る層（hook を持たない） */
function DetailSheets(
  p: TradeDetailViewProps & {
    readonly offer: ResnapshotOffer | null;
    readonly sheet: DetailSheet | null;
    readonly open: (s: DetailSheet | null) => void;
  },
) {
  const { state, sheet, open } = p;
  if (state.phase !== 'ready') return null;
  const t = state.trade;
  const offer = p.offer;
  const groupAction = groupActionOf(t, state.group);
  const member = state.group?.phase === 'ready' && state.group.state.kind === 'ok';
  const viewing = sheet?.kind === 'chart' ? sheet.slot : null;
  const shown = viewing ? chartSlots(t).find((c) => c.slot === viewing) : undefined;
  const view = viewing ? state.charts[viewing] : undefined;
  return (
    <>
      <Sheet
        id={DETAIL_SHEET_ID.actions}
        open={sheet?.kind === 'actions'}
        kind="info"
        title={ACTIONS_LABEL}
        onDismiss={() => open(null)}
      >
        <div class="dlist detail__actions">
          {detailActions(offer !== null, groupAction).map((a) =>
            a === 'compare' && offer ? (
              <RowLink
                key={a}
                id="detail-action-compare"
                onClick={() => open({ kind: 'compare' })}
                meta={compareRowMeta(offer)}
              >
                {COMPARE_ROW_LABEL}
              </RowLink>
            ) : a === 'link' ? (
              <RowLink key={a} id="detail-action-link" onClick={() => open({ kind: 'link' })}>
                {LINK_LABEL}
              </RowLink>
            ) : a === 'openGroup' && state.group?.phase === 'ready' ? (
              <RowLink
                key={a}
                id="detail-action-group"
                href={groupHref(state.group.state.group.id)}
              >
                {OPEN_GROUP_LABEL}
              </RowLink>
            ) : a === 'delete' ? (
              // 確認を挟まずにすぐ消えるので、押す前に戻せることを添えで言う（#131 のデザインレビュー a3。色は無色のまま）。
              // 両建てのメンバーは、消すとまとまりから外れることも先に言う（4.8）
              <RowLink
                key={a}
                id="detail-action-delete"
                onClick={p.onDelete}
                meta={member ? `${DELETE_MEMBER_NOTE} · ${DELETE_NOTE}` : DELETE_NOTE}
              >
                {DELETE_LABEL}
              </RowLink>
            ) : null,
          )}
        </div>
      </Sheet>
      <Sheet
        id={DETAIL_SHEET_ID.compare}
        open={sheet?.kind === 'compare' && offer !== null}
        kind="info"
        title={COMPARE_SHEET_TITLE}
        onDismiss={() => open(null)}
      >
        {offer ? (
          <div class="detail__compare">
            <ResnapshotSummary offer={offer} prefix="detail" />
            <p class="resnap__status">{DETAIL_COMPARE_NOTE}</p>
            {/* シートのただ 1 つの操作なので幅いっぱい（重さは 2 番目のまま。#131 のデザインレビュー a4） */}
            <Button href={editCurrentHref(t.id)} variant="secondary" block>
              {EDIT_CURRENT_LABEL}
            </Button>
          </div>
        ) : null}
      </Sheet>
      <Sheet
        id={DETAIL_SHEET_ID.emotion}
        open={sheet?.kind === 'emotion' && p.emotion !== undefined}
        kind="form"
        title={EMOTION_SHEET_TITLE.detail}
        onDismiss={() => open(null)}
      >
        {p.emotion ? (
          <EmotionSheetBody
            prefix="detail"
            context="detail"
            state={p.emotion}
            {...(p.emotionHidden ? { hidden: p.emotionHidden } : {})}
            onToggle={(id) => p.onEmotionToggle?.(id)}
            onClose={() => open(null)}
          />
        ) : null}
      </Sheet>
      <Sheet
        id={DETAIL_SHEET_ID.reflection}
        open={sheet?.kind === 'reflection' && p.reflection !== undefined}
        kind="form"
        title={REFLECTION_TITLE}
        onDismiss={() => open(null)}
      >
        {p.reflection ? (
          <ReflectionSheetBody
            prefix="detail"
            state={p.reflection}
            onToggle={(side, id) => p.onReflection?.toggle(side, id)}
            onDraft={(side, text) => p.onReflection?.draft(side, text)}
            onAddNote={(side) => p.onReflection?.add(side)}
            onRemoveNote={(side, i) => p.onReflection?.remove(side, i)}
            onClose={() => {
              if (p.onReflection?.done() ?? true) open(null);
            }}
          />
        ) : null}
      </Sheet>
      <Sheet
        id={DETAIL_SHEET_ID.link}
        open={sheet?.kind === 'link' && p.picker !== undefined}
        kind="form"
        title={PICKER_TITLE}
        onDismiss={() => open(null)}
      >
        {p.picker ? (
          <GroupPickerBody
            prefix="detail"
            base={t}
            state={p.picker.state}
            members={p.picker.members}
            instruments={state.instruments}
            volume={volumeLine(p.picker.members)}
            preview={previewLine(p.picker.members)}
            accountName={(x) =>
              hasManyAccounts(state.accounts) ? tradeAccountName(x, state.accounts) : undefined
            }
            onToggle={p.picker.onToggle}
            onSwap={p.picker.onSwap}
            onRetry={p.picker.onRetry}
            onLink={p.picker.onLink}
          />
        ) : null}
      </Sheet>
      <Sheet
        id={DETAIL_SHEET_ID.chart}
        open={viewing !== null && view?.phase === 'ready'}
        kind="viewer"
        title={shown ? chartCaption(shown) : 'チャート'}
        onDismiss={() => open(null)}
      >
        {shown && view?.phase === 'ready' ? (
          <div class="viewer__stage">
            <canvas
              class="viewer__canvas"
              width={view.preview.width}
              height={view.preview.height}
              role="img"
              aria-label={`${shown.note ?? shown.name}のチャート（${shown.timeframe ?? '指定なし'}）`}
              ref={(el: HTMLCanvasElement | null) => {
                if (el) view.preview.draw(el);
              }}
            />
          </div>
        ) : null}
      </Sheet>
    </>
  );
}
