// 取引を編集（Issue #9 契約 U-3。設計書 C36・4 章の冒頭・7.5・9.2。#131 で記録する画面と同じ全画面のシートの形にした）:
// 上の帯は左上の ✕（キャンセル）と題「どの取引か」（#280）。中身は記録する画面（#130）と同じ部品（components/RecordParts.tsx）で、
// 要約（4 行。#282）+ ［編集］（取引のシート。段なし = 「ほかの欄」は無く、損益・手数料はこのシートの決済の時刻の後。#282・C83）・
// 足を持つ取引は足のカード（行を押すと並列のシート「足 N」。#281・C83）・計画（足の要約のある取引は見出しの後に当時の足 = 押すと
// その足の安値 / 高値が LC の欄へ。#387・C113。LC・一言・LC の根拠）・実行（決済までの行動の
// タップ・決済の理由）・チャートの小さな 2 枠（チャートのシート）、
// 下の帯に判定の 1 行（押すと判定のシート）と ［保存］。記録したときの値と今の値（#31）は 1 行「今の値と比べる」→ 比較のシート
// （2 択「計算に使う値」）。詳細の比較のシートの ［編集で今の値にする］ から来たとき（?values=current）は、読み込んだ後に
// 「今の値」を選ぶ（保存までは写し直さない）。詳細の部分の ［編集］ から来たとき（?part=legs|plan|action|charts。#283）は、読み込んだ
// 後にその部分のカードへスクロールして見出しへフォーカスする（開いた後の位置だけ。URL・戻るの規則は同じ）。
// 直している間も判定・理由・R・リスク（%）はその場で出直し、資金・許容リスクは取引に写した値で計算する（今の設定を使わない）。
// 明細の場所は出さない。チャート（#89）は記録する画面と同じ枠（ChartPanel）で追加・差し替え・削除・付属の枠ができ、[保存] で
// 取引と一緒に 1 要求で保存する（✕ で捨てる。変更があればトーストの [元に戻す] で戻せる。画面を移っても変更は書きかけの置き場に
// 残る。#75）。チャートの無い枠に記録された時間足は保存で外し、その旨を出す。保存できたら前の画面（詳細）へ戻る。
// TradeEdit は hook を持たない。「見つかりません」の面は詳細と同じ。TradeEditView も hook を持たない（開いているシートは
// TradeEditScreen が持つ）
import { chartPriceMarks } from '../lib/chart-price';
import { summaryDraftOf } from '../lib/date-only-view';
import { notePress, takeSubmit } from '../lib/keyboard-reveal';
import '../styles/record.css';
import '../styles/detail.css';
import type { JSX } from 'preact';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { accountIdOf, DEFAULT_ACCOUNT_ID, isAnswered } from '../../../core/record';
import type { Timeframe } from '../../../core/trade';
import { api, signOutActive } from '../auth/session';
import { ACCOUNT_FIELD_ID, AccountField } from '../components/AccountField';
import { SheetBar } from '../components/AppBar';
import { BarsChart, type BarsChartProps, useBarsChart } from '../components/BarsChart';
import { BatchReadSheet } from '../components/BatchRead';
import { Button, RowLink } from '../components/Button';
import { addExtraId, ChartPanel, chartBoxId, restoreId } from '../components/ChartPanel';
import { LegEditor } from '../components/LegEditor';
import {
  LEG_ADD_CANCEL_ID,
  LEG_ADD_FROM_ID,
  LEG_ADD_UNDO_ID,
  LEG_LIST_ID,
  LEG_LIST_TITLE_ID,
  LEG_UNDO_ID,
} from '../components/LegList';
import {
  focusFixField,
  MiniCharts,
  PartTitle,
  partIds,
  RecordAside,
  SummaryCard,
  VerdictLineButton,
} from '../components/RecordParts';
import { ResnapshotBody } from '../components/Resnapshot';
import { Segment } from '../components/Segment';
import { Sheet } from '../components/Sheet';
import { ShotViewer, StatementShots } from '../components/StatementShots';
import {
  ExitReasonField,
  LcBasisField,
  LcFields,
  LegFields,
  MoneyFields,
  TapFields,
  TradeCoreFields,
  type TradeFieldsProps,
} from '../components/TradeFields';
import { Verdict } from '../components/Verdict';
import { accountChoiceKind, findAccount, selectedAccountId, switchHint } from '../lib/accounts';
import { barsBandsOf, draftFacts, editBarsTrade } from '../lib/bars-chart';
import { chartNoticeOf } from '../lib/chart-batch';
import { chartChangeCount, keptReadingSlots, keptReadingText } from '../lib/chart-slots';
import {
  type AnySlot,
  CHART_SLOT_TEXT,
  CHART_TIMEFRAME_FIELD,
  chartSlotOf,
  type ExtraSlot,
  isMainSlot,
} from '../lib/charts';
import { FillHostContext } from '../lib/chat-context';
import { CURRENCY_CLEARED_NOTE, CURRENCY_FX_CLEARED_NOTE, currencyView } from '../lib/currency';
import { DeletionsContext, NO_HIDDEN } from '../lib/deletions-context';
import { editDraftImages, editDraftLabel, editDraftStatus, resumedNote } from '../lib/draft-status';
import { editKey } from '../lib/drafts';
import { DraftsContext } from '../lib/drafts-context';
import { createEditController, type EditController, type EditState } from '../lib/edit-controller';
import { asksLcDecided, bandText, changeText } from '../lib/edit-form';
import {
  EDIT_ELSEWHERE_NOTE,
  EDIT_PART_TITLE,
  EDIT_SHEET_ID,
  type EditPart,
  type EditSheet,
  editHeading,
  editPartOf,
  editValuesNote,
  editVerdictLine,
  legSheetTitle,
  openLegIndex,
  pendingRedirectOf,
} from '../lib/edit-screen';
import { FormContext } from '../lib/form-context';
import {
  fromAddedStatement,
  type LegUndo,
  legRemovedText,
  nextLeg,
  undoLegRemove,
} from '../lib/legs-form';
import { TIMEFRAME_NAME } from '../lib/reasons';
import { type DraftAction, FIELD_LABEL } from '../lib/record-form';
import {
  FIELD_INPUT_ID,
  FIELDS_SHEET_TITLE,
  miniChartId,
  tradeSummary,
} from '../lib/record-screen';
import {
  CHOICE_NAME,
  COMPARE_ROW_LABEL,
  COMPARE_SHEET_TITLE,
  compareRowMeta,
  RESNAPSHOT_LABEL,
  wantsCurrentValues,
} from '../lib/resnapshot';
import { NavigatorContext } from '../lib/router';
import { isSplitForm } from '../lib/split-view';
import { addLegsBlock, legNoticeWithPnl } from '../lib/statement-add-legs';
import { imageFileFromClipboard, type Marks, type PasteTarget } from '../lib/statement-fill';
import { browserCodec, prepareImage } from '../lib/statement-image';
import { clampShot, statementShots } from '../lib/statement-shots';
import { legFixOf, pressOf, shownErrors } from '../lib/submit-check';
import { submitStatus } from '../lib/verdict-notes';
import { deviceZoneMemory } from '../lib/zone-memory';
import { notFoundState } from './TradeDetail';
import { LoadState } from './Trades';

export function TradeEdit({ id }: { readonly id: string }) {
  return <TradeEditScreen id={id} notFound={notFoundState()} />;
}

const SUBMIT_ID = 'edit-submit';
const IDS = partIds('edit');
/** 「今の値と比べる」の行（比較のシートを閉じたらここへフォーカスが戻る） */
export const COMPARE_ROW_ID = 'edit-compare';

/** 部分のカードの見出しの id（計画・実行のカードの見出し。?part= で開いたときのフォーカスの先。#283） */
export const EDIT_PLAN_TITLE_ID = 'edit-plan-title';
export const EDIT_ACTION_TITLE_ID = 'edit-action-title';
/** 詳細の部分の ［編集］ から入る部分（?part=）→ その部分のカードの見出しの id（#283・C83 の段階 E） */
export const EDIT_PART_HEADING_ID: Readonly<Record<EditPart, string>> = {
  legs: LEG_LIST_TITLE_ID,
  plan: EDIT_PLAN_TITLE_ID,
  action: EDIT_ACTION_TITLE_ID,
  charts: IDS.chartsTitle,
};

/**
 * 部分のカードを上の帯の下へスクロールし、見出しへフォーカスを移す（#283）。殻が画面の移りで題へフォーカスして先頭へ
 * 戻した後に動かす。見出しが無い（足を持たない取引の足など）なら何もしない = 今の開き方
 */
function revealPart(headingId: string) {
  setTimeout(() => {
    requestAnimationFrame(() => {
      const h = document.getElementById(headingId);
      if (!h) return;
      h.setAttribute('tabindex', '-1');
      (h.closest('section') ?? h).scrollIntoView?.({ block: 'start' });
      h.focus({ preventScroll: true });
    });
  }, 0);
}

function TradeEditScreen({
  id,
  notFound,
}: {
  readonly id: string;
  readonly notFound: JSX.Element;
}) {
  // 書きかけの置き場（#75）から取引ごとに借りる。変更があるまま離れた書きかけは残り、戻ると借り直す（読み込み直さない）
  const drafts = useContext(DraftsContext);
  // 横・広いの 2 列（#135）: 右の列の判定のカードを描くか
  const form = useContext(FormContext);
  const store = drafts?.drafts;
  const { controller, restored, resumedAt } = useMemo(() => {
    const create = () =>
      createEditController({
        api,
        id,
        prepare: (file) => prepareImage(file, browserCodec),
        preview: (bytes, type) => browserCodec.preview(bytes, type),
        // ［明細から追加］ の時刻を直す時間帯（読むだけ。#263）
        zoneMemory: deviceZoneMemory(),
      });
    if (!store) return { controller: create(), restored: false, resumedAt: null };
    return store.acquire<EditController>(editKey(id), () => {
      const c = create();
      return {
        controller: c,
        kind: 'edit',
        href: `/trades/${id}/edit`,
        status: () => editDraftStatus(c.getState()),
        subscribe: (fn) => c.subscribe(() => fn()),
        // どの取引の編集か（知らせ「US30 L 11/09 の編集の変更は残っています」。#75 N3）
        label: () => editDraftLabel(c.getState()),
        images: () => editDraftImages(c.getState()),
        dispose: () => c.dispose(),
      };
    });
  }, [id, store]);
  const [state, setState] = useState<EditState>(controller.getState());
  // 開いているシート（取引の欄・足 1 本の欄・チャート・判定・比較。#131・#281。書きかけには残さない）
  const [sheet, setSheet] = useState<EditSheet | null>(null);
  // 直前に消した足（［元に戻す］。足のカードの中なので、シートを閉じても残し、画面を離れたら忘れる。足の一覧が変わる次の操作 =
  // ほかの足を直す・［＋ 足］ でも忘れる = 知らせの「足 N」と戻る位置をずらさない。#117・#281）
  const [legUndo, setLegUndo] = useState<LegUndo | null>(null);
  // 読んだ明細の画像を全画面で見ている番号（#339。null = 閉じている）
  const [shot, setShot] = useState<number | null>(null);
  // 足のシートの ［この足を削除］ で閉じた: 閉じた後のフォーカスは足の行ではなく ［元に戻す］ へ（#281）
  const removedLeg = useRef(false);
  // ［保存］ を押した後（足りない・誤りがあって保存しなかった。#290・C85）。保存したら画面を離れるので戻さない
  const [attempted, setAttempted] = useState(false);
  const del = useContext(DeletionsContext);
  const nav = useContext(NavigatorContext);
  const prev = useRef(state.phase);
  // ［明細から追加］ を 2 枚以上で読み終えた（進み具合のシートが閉じた）: 1 枚のときと同じく ［元に戻す］（追加できなければ
  // ［明細から追加］）へ。シートが開いたボタンへフォーカスを戻した後に移す（#299 のレビュー N2）
  const hadBatch = useRef(state.batch?.source);
  /** チャートの枠で 2 枚以上を選んだ枠（読み終えたらそこへフォーカスを戻す。#301 のレビュー N1・N2） */
  const chartsPick = useRef<{ readonly slot: AnySlot; readonly inSheet: boolean } | null>(null);
  useEffect(() => {
    const ended = state.batch === undefined ? hadBatch.current : undefined;
    hadBatch.current = state.batch?.source;
    // ［明細から追加］ を 2 枚以上で読み終えたときだけ足のカードへ（チャートのときは足へ飛ばさない。#301 のレビュー N1）
    if (ended === 'legs') focusLater(state.legAdd?.undo ? LEG_ADD_UNDO_ID : LEG_ADD_FROM_ID);
    if (ended === 'charts') {
      const pick = chartsPick.current;
      chartsPick.current = null;
      if (pick) {
        focusLater(
          pick.inSheet || !isMainSlot(pick.slot)
            ? chartBoxId('edit', pick.slot)
            : miniChartId(pick.slot, 'edit'),
        );
      }
    }
  });
  // 入力の案（#306）: 画面にいる間だけ下書きを会話の置き場に登録する（AI の案を押したときだけ update で入る）
  const fillHost = useContext(FillHostContext);
  useEffect(() => fillHost?.register(controller, 'edit'), [fillHost, controller]);
  // 入力の途中か（保存中は押せない）が替わったら置き場に知らせる
  useEffect(() => fillHost?.refresh(), [fillHost, state.phase]);
  const aiMarks = fillHost ? fillHost.marksFor(controller, state.draft) : undefined;
  useEffect(() => {
    const off = controller.subscribe(setState);
    if (!restored) void controller.load();
    return () => {
      off();
      // ［明細から追加］ の知らせと ［元に戻す］ は画面の足のカードの中なので、画面を離れたら忘れる（読み取り中は続ける。#281）。
      // 書きかけの置き場に残る controller の足そのものは残す
      controller.dismissLegAdd();
      if (store) store.release(editKey(id), controller);
      else controller.dispose();
    };
  }, [controller, restored, store, id]);
  // 詳細の比較のシートの ［編集で今の値にする］ から来た（?values=current）: 読み込めたら 1 回だけ「今の値」を選ぶ
  // （借り直した書きかけは、もう読めているのですぐ。違いが無くなっていれば何もしない。保存までは写し直さない = #31 の P4）
  const wantCurrent = wantsCurrentValues(nav?.current.search ?? '');
  const appliedCurrent = useRef(false);
  useEffect(() => {
    if (!wantCurrent || appliedCurrent.current || state.phase !== 'editing') return;
    appliedCurrent.current = true;
    if (state.offer !== null && !state.refresh) controller.setRefresh(true);
  }, [wantCurrent, state.phase, state.offer, state.refresh, controller]);
  // 詳細の部分の ［編集］ から来た（?part=。#283）: 読み込めたら 1 回だけ、その部分のカードへスクロールして見出しへフォーカス
  // （借り直した書きかけは、もう読めているのですぐ。知らない値・無い部分は今の開き方のまま）
  const wantPart = editPartOf(nav?.current.search ?? '');
  const appliedPart = useRef(false);
  useEffect(() => {
    if (wantPart === null || appliedPart.current || state.phase !== 'editing') return;
    appliedPart.current = true;
    revealPart(EDIT_PART_HEADING_ID[wantPart]);
  }, [wantPart, state.phase]);
  // 枠そのもの（輪と「ここに貼れます」が出ている状態）にフォーカスがあるときだけ、貼った画像をその枠へ（記録する画面と
  // 同じ行き先。#89）。ほかの貼り付けは横取りしない（編集には明細の枠が無い）
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const slot = chartSlotOf(e.target as Element | null);
      if (!slot) return;
      const file = imageFileFromClipboard(e.clipboardData?.items, e.target as PasteTarget | null);
      if (!file) return;
      e.preventDefault();
      // まとめて読んでいる間（進み具合のシートが開いている間）の貼り付けは受けない（記録する画面と同じ。#301）
      if (controller.getState().batch) return;
      void controller.setChart(slot, file);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [controller]);
  // 振り返り待ちの取引（#370・C106）: 編集の画面を描かずに、履歴を置き換えて 1 件ずつ答えを入れる画面へ（戻るで詳細）
  const redirect = pendingRedirectOf(state);
  useEffect(() => {
    if (redirect !== null) nav?.push(redirect, { replace: true });
  }, [redirect, nav]);
  // 当時の足（#387・C113）: 足の要約のある取引だけ読む（直せない取引 = 振り返り待ちは答えの画面へ置き換える・ほかは理由の 1 行
  // なので読まない）。押した足の値は手で打ったのと同じ道で LC の欄へ
  const bars = useBarsChart(editBarsTrade(state), draftFacts(state), {
    api,
    onLc: (action) => controller.update(action),
    prefix: 'edit',
    ...(state.trade ? { name: editHeading(state.trade, state.instruments).title } : {}),
    // 物差しの帯（#415 R5）: 判定のカードと同じく判定が出ている間だけ
    bands: barsBandsOf(state.preview, state.preview.judgment !== undefined),
  });
  useEffect(() => {
    const before = prev.current;
    prev.current = state.phase;
    if (state.phase === 'saved') {
      setSheet(null);
      // 保存できたら前の画面（詳細）へ戻る（今の積み重ねの 1 つ下。戻るで編集の画面に戻らない。9.7 の 6・ADR-0019 の追記）
      nav?.back(`/trades/${id}`);
    } else if (before === 'saving' && state.phase === 'editing' && state.error) {
      // 保存に失敗して戻った: 押した [保存] へフォーカスを戻す（失敗の文言は role="alert"）
      document.getElementById(SUBMIT_ID)?.focus();
    }
  }, [state.phase, state.error, id, nav]);

  /**
   * シートを開く・替える・閉じる。名指した欄から開いたら、開いた後にその欄へフォーカスを移す。足のシートを閉じたら、その足の行
   * （［＋ 足］ で足した足も、足した行）へ。消して閉じたら ［元に戻す］ へ（#281。シートの部品が開いたボタンへ戻した後に移す）。
   * 足のカードの知らせ・［元に戻す］ はシートを閉じても消さない（画面を離れたら忘れる。#281）
   */
  const onSheet = (next: EditSheet | null) => {
    const closedLeg = sheet?.kind === 'leg' && next?.kind !== 'leg' ? sheet.index : null;
    setSheet(next);
    if (closedLeg !== null) {
      const removed = removedLeg.current;
      removedLeg.current = false;
      focusLater(removed ? LEG_UNDO_ID : `${LEG_LIST_ID}-${closedLeg}`);
    }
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
    <TradeEditView
      twoCol={isSplitForm(form)}
      id={id}
      state={state}
      {...(bars ? { bars } : {})}
      {...(aiMarks ? { aiMarks } : {})}
      sheet={sheet}
      onSheet={onSheet}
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
        // ボタンは消えるので、戻した足の行へ
        focusLater(`${LEG_LIST_ID}-${legUndo.index}`);
      }}
      onAddLegsFromStatement={(f) => {
        setLegUndo(null);
        // 押したボタンは読み取り中は押せないので ［キャンセル］ へ、終わったら ［元に戻す］ か ［明細から追加］ へ（記録する画面と同じ）
        focusLater(LEG_ADD_CANCEL_ID);
        void controller.addLegsFromStatement(f).then(() => {
          const a = document.activeElement;
          if (a !== null && a !== document.body && a.id !== LEG_ADD_CANCEL_ID) return;
          focusLater(controller.getState().legAdd?.undo ? LEG_ADD_UNDO_ID : LEG_ADD_FROM_ID);
        });
      }}
      onCancelBatch={controller.cancelBatch}
      onCancelLegRead={() => {
        controller.cancelLegRead();
        focusLater(LEG_ADD_FROM_ID);
      }}
      onUndoAddLegs={() => {
        controller.undoAddLegs();
        focusLater(LEG_ADD_FROM_ID);
      }}
      shotIndex={shot}
      onShot={setShot}
      onRemoveSheet={(sheet) => {
        setLegUndo(null);
        controller.removeAddedSheet(sheet);
        // 押した ✕ は画像ごと消えるので、同じ場所の ［元に戻す］ へ
        focusLater(LEG_ADD_UNDO_ID);
      }}
      hidden={del?.state.hidden ?? NO_HIDDEN}
      notFound={notFound}
      onUpdate={(action) => {
        // 消した直後の足の一覧の更新（削除そのもの）以外で足の一覧が変わったら、消した足の ［元に戻す］ を忘れる（#281）
        if (action.type === 'set' && action.field === 'legs' && !removedLeg.current)
          setLegUndo(null);
        controller.update(action);
      }}
      onSetRefresh={controller.setRefresh}
      onRecalcNow={() => {
        // 判定のシートのボタンは押すと消えるので、比較のシートを開いて行き先の「今の値」へフォーカスを移す（N-3）
        controller.setRefresh(true);
        setSheet({ kind: 'compare' });
        setTimeout(() => {
          document
            .querySelector<HTMLInputElement>(`input[name="${CHOICE_NAME}"][value="current"]`)
            ?.focus();
        }, 0);
      }}
      attempted={attempted}
      onSave={() => {
        const s = controller.getState();
        // 足りない・誤りがある: 保存せずに、最初に直す欄へ移して赤を出す（#290・C85）。足の読み取り中は帯の知らせのまま
        const press = pressOf(s.read, {
          editing: s.phase === 'editing',
          reading: s.legAdd?.phase === 'reading',
          lossPlanUp: s.read.option?.lossPlanUp === true,
          // 足は画面の足のカード（シートを開かずに足の行・［＋ 足］ へ。#281）
          legsOnPage: true,
          // 「ほかの欄」の段が無い: 損益・手数料は取引のシート、LC の根拠・決済の理由・見込みは画面（#282）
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
        // 取引のシート（損益・手数料を含む）か、画面（足のカード・計画・実行。シートを閉じる）。splitMore では more に落ちる欄は無い（#282）
        if (t.place === 'main') {
          if (sheet?.kind !== 'fields') setSheet({ kind: 'fields' });
        } else if (sheet !== null) setSheet(null);
        if (t.elementId) focusFixField(t.elementId);
      }}
      onPickChart={(slot, file) => {
        void controller.setChart(slot, file);
      }}
      onPickCharts={(slot, files) => {
        chartsPick.current = { slot, inSheet: sheet?.kind === 'chart' };
        void controller.setCharts(slot, files);
      }}
      onRemoveChart={(slot) => {
        controller.removeChart(slot);
        // [削除] の後: 保存済みのチャートは枠が残るので [元に戻す] へ。新しく足した追加の枠は枠ごと消えるので [＋ 追加] へ
        const c = controller.getState().charts?.[slot];
        focusLater(
          c?.phase === 'removed'
            ? restoreId('edit', slot)
            : isMainSlot(slot)
              ? chartBoxId('edit', slot)
              : addExtraId('edit'),
        );
      }}
      onRestoreChart={(slot) => {
        controller.restoreChart(slot);
        focusLater(chartBoxId('edit', slot));
      }}
      onAddExtraChart={() => {
        const slot = controller.addExtraChart();
        if (slot) focusLater(chartBoxId('edit', slot));
      }}
      onExtraTimeframe={controller.setExtraTimeframe}
      onExtraNote={controller.setExtraNote}
      onAcceptChartTimeframe={(slot) => {
        controller.acceptChartTimeframe(slot);
        focusLater(`${chartBoxId('edit', slot)}-tf`);
      }}
      onReload={() => {
        void controller.load();
      }}
      onRelogin={() => {
        void signOutActive();
      }}
      {...(drafts ? { onCancel: () => drafts.cancel(editKey(id), `/trades/${id}`) } : {})}
      resumedAt={resumedAt}
    />
  );
}

export interface TradeEditViewProps {
  /**
   * 横・広いの形の 2 列（#135・#38）: 右の列に判定のカードを描き、判定のシートの中身は描かない（判定のカードはいつも 1 つ）。
   * 省けば縦の形（下の帯の判定の 1 行と判定のシート）
   */
  readonly twoCol?: boolean;
  readonly id: string;
  readonly state: EditState;
  /** 当時の足（#387・C113。計画の見出しの後。足の要約の無い取引・省けば出さない） */
  readonly bars?: Omit<BarsChartProps, 'disabled'>;
  /** 欄の印「AI の案」（会話の案を押して入れた欄。#306。省けば無い） */
  readonly aiMarks?: Marks;
  readonly hidden: ReadonlySet<string>;
  readonly notFound: JSX.Element;
  readonly onUpdate: (action: DraftAction) => void;
  /** 計算に使う値（#31）: true = 今の値、false = 記録したとき。省けば何もしない */
  readonly onSetRefresh?: (on: boolean) => void;
  /** 判定のシートの注記のそばの [今の値で再計算]（#31。押すと「今の値」を選び、比較のシートでそこへフォーカスを移す） */
  readonly onRecalcNow?: () => void;
  readonly onSave: () => void;
  /** ［保存］ を押した後（#290・C85）。足りない欄にも赤の枠と欄の下の 1 行、要約のチップを誤りの形に */
  readonly attempted?: boolean;
  readonly onReload: () => void;
  readonly onRelogin: () => void;
  /**
   * ✕（キャンセル。#75）: 変更を捨てて前の画面へ（変更があれば [元に戻す] のトースト）。省けば詳細へのリンク（置き場の無い
   * テストの描画）
   */
  readonly onCancel?: () => void;
  /** 離れていた書きかけを借り直した: 離れた時刻（「前の変更の続きです」。#75）。省けば出さない */
  readonly resumedAt?: number | null;
  /** 今の時刻（「N 分前」。省けば Date.now） */
  readonly now?: number;
  /** 直前に消した足（一覧の「足 2 を削除しました ［元に戻す］」。P4・#117 のレビュー B1。省けば出さない） */
  readonly legUndo?: LegUndo | null;
  /** ［この足を削除］ で消した（戻すために覚える） */
  readonly onLegRemoved?: (u: LegUndo) => void;
  /** ［元に戻す］（元の位置・ID・時刻ごと戻す） */
  readonly onLegUndo?: () => void;
  /** 開いているシート（#131。省けばどれも閉じている） */
  readonly sheet?: EditSheet | null;
  /** シートを開く・替える・閉じる（null） */
  readonly onSheet?: (sheet: EditSheet | null) => void;
  /** チャートの枠（#89。省けば何もしない） */
  readonly onPickChart?: (slot: AnySlot, file: File) => void;
  /** チャートの枠で 2 枚以上選んだ（選んだ順。#301） */
  readonly onPickCharts?: (slot: AnySlot, files: File[]) => void;
  readonly onRemoveChart?: (slot: AnySlot) => void;
  readonly onRestoreChart?: (slot: AnySlot) => void;
  readonly onAddExtraChart?: () => void;
  readonly onExtraTimeframe?: (slot: ExtraSlot, value: Timeframe | null) => void;
  readonly onExtraNote?: (slot: ExtraSlot, note: string) => void;
  readonly onAcceptChartTimeframe?: (slot: AnySlot) => void;
  /** ［明細から追加］（#263・C82）: 明細の画像を 1 枚選んだ。省けばボタンを出さない */
  readonly onAddLegsFromStatement?: (files: File[]) => void;
  readonly onCancelLegRead?: () => void;
  readonly onUndoAddLegs?: () => void;
  /** 読んだ明細の画像を全画面で見ている番号（#339。null・省略 = 閉じている） */
  readonly shotIndex?: number | null;
  readonly onShot?: (index: number | null) => void;
  /** 明細の画像の ✕（#339）: その明細から追加した足を取り除く。省けば ✕ を出さない */
  readonly onRemoveSheet?: (sheet: number) => void;
  /** 進み具合のシートの ［キャンセル］（［明細から追加］ で 2 枚以上をまとめて読むのをやめる。#299） */
  readonly onCancelBatch?: () => void;
}

/** 描き直しの後にフォーカスを移す（消えたボタンの代わり） */
function focusLater(id: string) {
  requestAnimationFrame(() => document.getElementById(id)?.focus());
}

/** チャートの無い枠の時間足を外す旨（D7） */
export function orphanNotice(state: Pick<EditState, 'orphans'>): string | null {
  if (state.orphans.length === 0) return null;
  const list = state.orphans
    .map((o) => `${CHART_SLOT_TEXT[o.slot].name}: ${TIMEFRAME_NAME[o.timeframe]}`)
    .join('・');
  return `チャートが無い時間足（${list}）は、保存時に削除されます。チャートが無いと時間足の違いを確認できないためです。`;
}

/**
 * 編集の全画面のシート（hook を持たない）: 上の帯（左上の ✕ = キャンセル・題 = どの取引か）と、要約・足のカード（足を持つ取引だけ。
 * Issue 281）・LC・決済までの行動のタップ（前からの「価格あり・決めていなかった」の取引だけ LC を入る前に決めていたかも。#202）・
 * チャート・下の帯（判定の 1 行・[保存]）。✕ は保存中は押せない（#75 R4）。置き場の無いテストの描画では詳細へのリンク
 */
export function TradeEditView(p: TradeEditViewProps) {
  const saving = p.state.phase === 'saving' || p.state.phase === 'saved';
  // 題は「どの取引か」（詳細と同じ「US30 · L」）と「決済 11/09 14:30 · 編集中」。読み上げは「US30 L の取引を編集」（#280・C83）
  const heading = editHeading(p.state.trade, p.state.instruments, p.now ?? Date.now());
  return (
    <>
      <SheetBar
        title={heading.title}
        titleLabel={heading.label}
        {...(heading.sub ? { sub: heading.sub } : {})}
        {...(p.onCancel
          ? { onCancel: p.onCancel, cancelDisabled: saving }
          : { cancelHref: `/trades/${p.id}` })}
      />
      <TradeEditBody {...p} />
    </>
  );
}

/** 編集の 1 画面の形（記録する画面と同じ部品。hook を持たない） */
function TradeEditBody(p: TradeEditViewProps) {
  const { state } = p;
  if (p.hidden.has(p.id) || state.phase === 'notFound') return p.notFound;
  if (state.phase === 'blocked') {
    return (
      <section class="card section">
        <p class="section__note">{state.block}</p>
        <div>
          <Button href={`/trades/${p.id}`} variant="secondary" icon="back">
            詳細へ戻る
          </Button>
        </div>
      </section>
    );
  }
  if (state.phase === 'loading' || state.phase === 'loadFailed') {
    return <LoadState state={state} onReload={p.onReload} onRelogin={p.onRelogin} />;
  }
  const d = state.draft;
  const read = state.read;
  const e = read.errors;
  const saving = state.phase === 'saving' || state.phase === 'saved';
  const errorFields = (Object.keys(e) as (keyof typeof e)[]).filter((k) => e[k] !== undefined);
  const errorLabels = [...new Set(errorFields.map((k) => FIELD_LABEL[k]))];
  const notice = orphanNotice(state);
  // チャートの変更の数（差し替え・追加・削除。保存の帯に出す。#89）
  const chartChanges = chartChangeCount(state.charts);
  // 2 枠の時間足の読み取りの途中（保存すると「指定なし」。#89 N2）
  const keptReading = keptReadingSlots(state.charts);
  // 口座（#47）: 開いたときは取引の口座（付いていない取引は既定の口座）。替えたら欄の下に 1 行（U19）
  const original = state.trade ? accountIdOf(state.trade.record) : DEFAULT_ACCOUNT_ID;
  const accountId = selectedAccountId(d.accountId, original);
  const switched = switchHint(findAccount(accountId, state.accounts), accountId !== original);
  // 通貨の違う口座へ替えたら、損益・手数料を空に戻した旨を同じ 1 行に足す（#47 PR-2・U33）
  const accountHint =
    state.currencyCleared && switched !== null
      ? `${switched}。${state.fxCleared ? CURRENCY_FX_CLEARED_NOTE : CURRENCY_CLEARED_NOTE}`
      : switched;
  const currency = read.currency ? currencyView(read.currency, state.preview.derivedFx) : undefined;
  // 記録したときの値と今の値（#31）: 違うときだけ 1 行「今の値と比べる」
  const offer = state.offer;
  const refresh = state.refresh && offer !== null;
  const sheet = p.sheet ?? null;
  const openSheet = (s: EditSheet | null) => p.onSheet?.(s);
  const set =
    <K extends keyof typeof d>(field: K) =>
    (value: (typeof d)[K]) =>
      p.onUpdate({ type: 'set', field, value } as DraftAction);
  // オプションのポジション（#117。元の取引に足がある）: 足の行・[＋ 足] は画面の足のカード。押すと並列のシート「足 N」（#281・C83）
  const legIndex = openLegIndex(sheet, d.legs.length);
  const openLeg = (i: number) => openSheet({ kind: 'leg', index: i });
  const setLegs = (value: typeof d.legs) => p.onUpdate({ type: 'set', field: 'legs', value });
  // この編集で ［明細から追加］ で読んだ明細の画像（足が残っている明細だけ。#339）
  const shots = statementShots(null, state.sheetPreviews, d.legs);
  const shotIndex = clampShot(p.shotIndex ?? null, shots.length);
  const fields: TradeFieldsProps = {
    draft: d,
    // 押した後は足りない欄にも 1 行（#290・C85）。押す前は誤りの文だけ
    errors: shownErrors(read, p.attempted === true, {
      lossPlanUp: read.option?.lossPlanUp === true,
      option: read.option !== undefined,
    }),
    instruments: state.instruments,
    // 日付だけだった時刻（#393・C116）: 取引の欄のシートの時刻の欄の位置に、日付の文字 + 時・分の欄
    ...(state.dayFields ? { dayFields: state.dayFields } : {}),
    ...(read.dayFields?.errorAt === undefined ? {} : { errorAt: read.dayFields.errorAt }),
    marks: { ...chartPriceMarks(state.trade, d), ...(p.aiMarks ?? {}) },
    ...(state.trade?.chartPrices ? { chartNote: true } : {}),
    onUpdate: p.onUpdate,
    // 足の一覧は取引の欄のシートではなく画面の足のカード（#281）
    legsOnPage: true,
    // LC での損失の見込みは計画のカードの LC の後（「ほかの欄」の段が無い。#282）
    lossPlanInPlan: true,
    // 前からの「価格あり・決めていなかった」の取引だけ、LC を入る前に決めていたかを聞く（C57・#202）
    ...(state.trade && isAnswered(state.trade) && asksLcDecided(state.trade.record)
      ? { askLcDecided: true }
      : {}),
    ...(currency ? { currency } : {}),
    ...(read.option
      ? {
          option: {
            reading: read.option,
            legErrorAt: legFixOf(read, {
              lossPlanUp: read.option.lossPlanUp === true,
              legsOnPage: true,
              splitMore: true,
            }),
            onOpenLeg: openLeg,
            onAddLeg: () => {
              setLegs([...d.legs, nextLeg(d.legs)]);
              openLeg(d.legs.length);
            },
            removed: p.legUndo ? legRemovedText(p.legUndo) : null,
            ...(p.onLegUndo ? { onUndoRemove: p.onLegUndo } : {}),
            ...(p.onAddLegsFromStatement
              ? {
                  fromStatement: {
                    blocked: addLegsBlock({
                      statementReading: false,
                      legReading: state.legAdd?.phase === 'reading',
                      legs: d.legs.length,
                    }),
                    reading: state.legAdd?.phase === 'reading',
                    // 損益の欄を直していれば、追加の前でも後でも「損益は打った値のままです」を添える（レビュー 5）
                    notice:
                      state.legAdd?.phase === 'reading'
                        ? null
                        : legNoticeWithPnl(state.legAdd?.notice ?? null, {
                            hasAdded: d.legs.some(fromAddedStatement),
                            pnlTyped: d.pnlYen !== state.initial.pnlYen,
                          }),
                    undo: state.legAdd?.undo === true,
                    onPick: p.onAddLegsFromStatement,
                    onCancel: () => p.onCancelLegRead?.(),
                    onUndo: () => p.onUndoAddLegs?.(),
                    shots: (
                      <StatementShots
                        prefix="edit"
                        class="legs__shots"
                        shots={shots}
                        onOpen={(i) => p.onShot?.(i)}
                        onRemove={
                          p.onRemoveSheet && state.legAdd?.phase !== 'reading'
                            ? (x) => {
                                if (x.sheet !== null) p.onRemoveSheet?.(x.sheet);
                              }
                            : undefined
                        }
                      />
                    ),
                  },
                }
              : {}),
          },
        }
      : {}),
  };
  const choice = accountChoiceKind(state.accounts.length);
  const account = findAccount(accountId, state.accounts);
  const line = editVerdictLine(read, state.preview, errorLabels);
  const status = line.kind === 'status' ? line.text : submitStatus(read, errorLabels);
  // 判定のカード（下のシートと、横・広いの 2 列の右の列で同じ中身。見出しの ID だけ分ける。#135・#38）
  const verdict = (titleId?: string) => (
    <Verdict
      {...(titleId ? { titleId } : {})}
      summary={state.preview}
      side={read.option?.autoSide ?? d.side ?? 'L'}
      pending={state.preview.judgment === undefined}
      hasErrors={errorFields.length > 0}
      before={state.before}
      legsEdited={read.option?.legsEdited === true}
      addedNotSummed={read.option?.addedNotSummed === true}
      note={editValuesNote(refresh)}
      {...(offer?.nearVerdict && !refresh
        ? {
            asideAction: (
              <Button variant="secondary" onClick={() => p.onRecalcNow?.()}>
                {RESNAPSHOT_LABEL}
              </Button>
            ),
          }
        : {})}
    />
  );
  return (
    <form
      class="record record--one record--edit"
      noValidate
      onPointerDown={notePress}
      onPointerUp={notePress}
      onPointerCancel={notePress}
      onKeyDown={notePress}
      onSubmit={(ev) => {
        ev.preventDefault();
        // キーボードが出ている間は、本文の最後の送るボタンを押したときだけ送り、欄の Enter による暗黙の送信では保存しない。
        // 送る前にフォーカス中の欄を外して入力を確定させる（ui-guidelines 10.1。#172・#183）
        if (!takeSubmit(ev.currentTarget)) return;
        p.onSave();
      }}
    >
      <fieldset class="record__fields" disabled={saving}>
        <legend class="sr-only">取引を編集</legend>
        {p.resumedAt != null && state.phase === 'editing' ? (
          <p class="draft__resumed">{resumedNote('edit', p.resumedAt, p.now ?? Date.now())}</p>
        ) : null}

        <section class="rstmt" data-area="summary" aria-labelledby="edit-trade-title">
          <PartTitle id="edit-trade-title" visible>
            {read.option ? EDIT_PART_TITLE.position : EDIT_PART_TITLE.trade}
          </PartTitle>
          <SummaryCard
            prefix="edit"
            summary={tradeSummary(
              summaryDraftOf(d, state.dayFields),
              e,
              chartPriceMarks(state.trade, d),
              read.option,
              read.currency?.account,
              'edit',
            )}
            accountChip={choice === 'select' && account ? account.name : null}
            attempted={p.attempted === true}
            onFields={(focus) => openSheet({ kind: 'fields', ...(focus ? { focus } : {}) })}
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
        </section>

        {read.option ? (
          // 足のカード（#281・C83）: 見出し「足」・すべての足の行・［＋ 足］・［明細から追加］ と、その知らせ・［元に戻す］
          <section class="edit__legs" aria-labelledby={LEG_LIST_TITLE_ID}>
            <LegFields {...fields} partTitle />
          </section>
        ) : null}

        <section class="record__lc" aria-labelledby={EDIT_PLAN_TITLE_ID}>
          <PartTitle id={EDIT_PLAN_TITLE_ID} visible>
            {EDIT_PART_TITLE.plan}
          </PartTitle>
          {/* 当時の足（#387・C113）: 見てから選ぶ順に、押して入る LC の欄のすぐ前（答えの画面と同じ部品・同じ規則） */}
          {p.bars ? <BarsChart {...p.bars} disabled={saving} /> : null}
          <LcFields {...fields} />
          {/* LC の根拠（「ほかの欄」から移した。#282・C83） */}
          <LcBasisField {...fields} />
        </section>

        <section class="record__taps" aria-labelledby={EDIT_ACTION_TITLE_ID}>
          <PartTitle id={EDIT_ACTION_TITLE_ID} visible>
            {EDIT_PART_TITLE.action}
          </PartTitle>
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
          {/* 決済の理由（「ほかの欄」から移した。#282・C83） */}
          <ExitReasonField {...fields} />
        </section>

        <MiniCharts
          prefix="edit"
          charts={state.charts}
          timeframes={{ entry: d.entryChartTimeframe, exit: d.exitChartTimeframe }}
          markChanges
          visibleTitle
          blocked={chartNoticeOf(null, state.chartDropped, state.chartUnread)}
          onPick={(slot, f) => p.onPickChart?.(slot, f)}
          onPickMany={p.onPickCharts}
          onOpen={() => openSheet({ kind: 'chart' })}
        />
        {notice ? (
          <p class="notice edit__orphans" id="edit-orphans">
            {notice}
          </p>
        ) : null}

        {offer ? (
          <div class="dlist edit__compare">
            <RowLink
              id={COMPARE_ROW_ID}
              onClick={() => openSheet({ kind: 'compare' })}
              meta={compareRowMeta(offer, refresh)}
            >
              {COMPARE_ROW_LABEL}
            </RowLink>
          </div>
        ) : null}

        <p class="edit__elsewhere">{EDIT_ELSEWHERE_NOTE}</p>

        {/* ［明細から追加］ で 2 枚以上をまとめて読む間の進み具合（#299・C87） */}
        <BatchReadSheet
          id="edit-batch-sheet"
          batch={state.batch}
          onCancel={() => p.onCancelBatch?.()}
        />

        {/* シート「取引」（要約の ［編集］・名指しの欄。段なし。足の一覧は画面の足のカード・#281。損益・手数料は決済の時刻の後・#282） */}
        <Sheet
          id={EDIT_SHEET_ID.fields}
          open={sheet?.kind === 'fields'}
          kind="form"
          title={FIELDS_SHEET_TITLE}
          onDismiss={() => openSheet(null)}
        >
          <div class="record__sheetbody">
            <TradeCoreFields
              {...fields}
              accounts={choice === 'select' ? state.accounts : []}
              accountId={accountId}
              {...(choice === 'select' ? { accountHint } : {})}
            />
            <MoneyFields {...fields} />
          </div>
        </Sheet>

        {/* シート「足 N」（足のカードの行・［＋ 足］。段なし = 戻るの層はシートの 1 段だけ。#281・C83・7.6） */}
        <Sheet
          id={EDIT_SHEET_ID.leg}
          open={legIndex !== null}
          kind="form"
          title={legIndex !== null ? legSheetTitle(legIndex) : ''}
          focusKey={legIndex ?? 'none'}
          onDismiss={() => openSheet(null)}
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
                  openSheet(null);
                }}
              />
            </div>
          ) : null}
        </Sheet>

        <Sheet
          id={EDIT_SHEET_ID.chart}
          open={sheet?.kind === 'chart'}
          kind="form"
          title="チャート"
          onDismiss={() => openSheet(null)}
        >
          <ChartPanel
            idPrefix="edit"
            title="チャート（任意）"
            charts={state.charts}
            extras={state.extras}
            markChanges
            timeframes={{ entry: d.entryChartTimeframe, exit: d.exitChartTimeframe }}
            blocked={chartNoticeOf(null, state.chartDropped, state.chartUnread)}
            {...(p.onPickChart ? { onPick: p.onPickChart } : {})}
            {...(p.onPickCharts ? { onPickMany: p.onPickCharts } : {})}
            {...(p.onRemoveChart ? { onRemove: p.onRemoveChart } : {})}
            {...(p.onRestoreChart ? { onRestore: p.onRestoreChart } : {})}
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
          id={EDIT_SHEET_ID.verdict}
          // 2 列の間は判定のカードが右の列にあるので開かない（縦で開いたまま横・広いへ回しても空のシートを残さない。#135 レビュー S3）
          open={sheet?.kind === 'verdict' && p.twoCol !== true}
          kind="info"
          title="判定"
          onDismiss={() => openSheet(null)}
        >
          {/* 2 列の間は判定のカードが右の列にあるので、シートの中身は描かない（#135） */}
          {p.twoCol ? null : verdict()}
        </Sheet>

        <Sheet
          id={EDIT_SHEET_ID.compare}
          open={sheet?.kind === 'compare' && offer !== null}
          kind="form"
          title={COMPARE_SHEET_TITLE}
          onDismiss={() => openSheet(null)}
        >
          {offer ? (
            <div class="record__sheetbody compare__body">
              <ResnapshotBody offer={offer} on={refresh} onChoose={(on) => p.onSetRefresh?.(on)} />
            </div>
          ) : null}
        </Sheet>
      </fieldset>

      <div class="record__submit record__submit--bar edit__submit">
        {/* 横・広いの 2 列の右の列（#135。縦の形は描かない） */}
        {p.twoCol ? (
          <RecordAside
            verdict={verdict('edit-aside-verdict-title')}
            status={status}
            judged={line.kind === 'judged'}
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
          id={IDS.verdictLine}
          line={line}
          status={status}
          disabled={saving}
          onOpen={() => openSheet({ kind: 'verdict' })}
        />
        <p class="edit__change" id="edit-change" aria-live="polite">
          {bandText(changeText(state.before, state.preview), chartChanges, refresh)}
        </p>
        {keptReading.length > 0 ? (
          <p class="field__hint edit__kept" role="status">
            {keptReadingText(keptReading)}
          </p>
        ) : null}
        {/* キャンセルは上の帯の左上の ✕（9.3・9.12。#127） */}
        {/* 足りない・誤りがあっても押せる形のまま（押すと保存せずに最初に直す欄へ。#290・C85）。保存中だけ押せない */}
        <Button type="submit" id={SUBMIT_ID} icon="check" block disabled={saving}>
          {saving ? (state.sendingCharts ? 'チャートを送っています…' : '保存しています…') : '保存'}
        </Button>
      </div>
      <ShotViewer
        id="edit-shot-viewer"
        shots={shots}
        index={shotIndex}
        onIndex={(i) => p.onShot?.(i)}
        onClose={() => p.onShot?.(null)}
      />
    </form>
  );
}
