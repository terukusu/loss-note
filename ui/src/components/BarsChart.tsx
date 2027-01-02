// 足のデータから描いたチャート（振り返り待ちの答えの画面の LC の枠の後ろ。#386・設計書 C112。取引の詳細 = 見るだけ・
// 編集の計画の見出しの後 = 押して LC。#387・C113）。ローソク足・エントリーと決済の印・
// LC の横線・価格と時刻の目盛り。横に動くのはチャートの入れ物の中だけ（ブラウザの横スクロールに任せる。押すは click = 払った後には
// 発火しない）。長押しの十字線（マウスは指した所）を離した・クリックした所の価格を、吸い付かずに LC の欄に入れる（#492・C152）。軽く
// 押すは足を読むだけ。← → で選んで Enter / Space は、その足の安値 / 高値を LC の欄に（手で打ったのと同じ道）。
// スクショのチャートの 2 枠とは別の見出しで分ける（R2）。値の出どころは見出しの「i」だけで言う（#462・C140）。
// 描くのは見えている足 ± 20 本だけ。位置は SVG の属性だけで決める（style 属性を使わない = CSP）。
// BarsChartView は hook を持たない。足の読み込み・選ぶ足・読み上げは useBarsChart（画面の hook の層。足の本体は bars-controller.ts の
// 記憶の中だけ）、スクロールの位置と入れ物の幅は BarsChart（この部品の中だけ = 払う間に答えの画面の全体を描き直さない）が持つ。
// mode = 'view'（取引の詳細）: 押せることの 1 行を出さず、押す・← → は足を選んで図の中の左上に時刻と OHLC（LC に入れない）、
// Enter / Space は扱わない。id は画面ごとの接頭辞（barsIds。分割で一覧と詳細が並んでも重ならない）。
// 押す・指す前後で高さを変えない（#415・C123）: 読み出しは見出しの行ではなく図の枠の中の左上に重ね、見出しの行はそのまま。
// 押せる 1 行は文の 2 行分の高さを持つ（文の長さで高さが変わらない）
// 物差しの帯（#415 R5・C123）: 判定のカードが LC の物差しを出している取引だけ、計画（決めた LC〜イン）と越えた（決めた LC〜決済）の
// 価格の帯を保有の区間に、足・印・LC の線の下に重ねる（押せない・読み上げない。帯を出すかは画面の hook の層が barsBandsOf で決める）
// 時間足の切り替えと時間の範囲（#441・C131）: 図の下に 5分・15分・1時間・4時間・日足（開いたときは 4 時間足）と「時間の範囲」。取っている間は
// 影の動き、できたら左から右へ現れる。取れない時間足は押すと理由の 1 行（図の中の下の端に重ねる = 高さを変えない）。広げる・縮めるは
// 2 本の指・Ctrl とホイール（lib/bars-gesture.ts）・「時間の範囲」の − ＋・キーの ＋ − 0。足 1 本の幅 pitch は BarsChart が持つ
// 保有中の含み損益（#445・C138。取引の詳細だけ）: 価格の図のすぐ下の段と、カードの下の「最大の含み損・最大の含み益・決済」（部品 OpenPnl.tsx）
// 全画面（#447・C135）: 見出しの行のボタンで、同じ図・同じ操作を窓いっぱいの層（Sheet の chart）に出す。図はいつも 1 つだけ描き、全画面の
// 間はページの中のカードに同じ高さの空の枠を残す（id が重ならない・見え方の状態が 1 つ）。開く・閉じる・向きを変えるでは、本人が最後に
// 決めた見え方（origin）から、変えた範囲・位置だけを引き継いで計算し直す（bars-zoom.ts の refit。時間足の切り替えと同じ決まり）。足は読み直さない
import '../styles/bars.css';
import type { JSX, RefObject } from 'preact';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ChartSettings } from '../../../core/chart-settings';
import type { StoredTrade } from '../../../core/record';
import type { Timeframe } from '../../../core/trade';
import {
  AXIS_TAG_HALF,
  AXIS_W,
  axisBandX,
  axisTagWidth,
  BAR_PITCH,
  BARS_ARRIVED,
  BARS_ARRIVED_MS,
  BARS_ARRIVED_SHORT,
  BARS_CROSS_INFO,
  BARS_HINT,
  BARS_LOADING,
  BARS_SOURCE_LABEL,
  BARS_SURFACE_LABEL,
  BARS_TITLE,
  BARS_UI_START,
  type BarsBands,
  type BarsCross,
  type BarsData,
  type BarsInput,
  type BarsShape,
  type BarsUi,
  type BarsView,
  bandClass,
  bandGeometry,
  barAtX,
  barIndexAt,
  barsFullLabel,
  barsLayout,
  barsLoadTarget,
  barsLook,
  barsReadout,
  barsSourceBody,
  barsStep,
  barsTitle,
  barsTitleParts,
  barsUnit,
  barsViewOf,
  barsViewSurfaceLabel,
  barTimeLabel,
  bodyWidthOf,
  CHART_H,
  type CrossGeo,
  clampTagX,
  crossAt,
  crossSpot,
  type Derivative,
  DRAW_MARGIN,
  type DraftFacts,
  dateMark,
  derivativeOf,
  type FrameSwitcher,
  firstEntryTime,
  fullShape,
  lcActionOf,
  lcPlacement,
  MARK_TAG,
  MARK_TRI_H,
  MARK_TRI_W,
  markGlyphDir,
  markPricesIn,
  NO_SHAPE,
  PLOT_TOP,
  parseBarsSummary,
  plotWidthOf,
  priceScale,
  priceTickMax,
  priceTicks,
  type ReadoutPart,
  scrollToShow,
  shownPriceTicks,
  shownTimeTicks,
  spanX,
  stackTagYs,
  startPitch,
  stepSelection,
  TAG_TICK,
  TRADE_BACK_W,
  tickLabel,
  timeLabelHalf,
  tradeAway,
  viewWidthOf,
  visibleRange,
  withTopRoom,
  yOf,
} from '../lib/bars-chart';
import { type BarsController, type BarsState, createBarsController } from '../lib/bars-controller';
import { frameNoteText, frameTabs, onlyFrame } from '../lib/bars-frames';
import { attachHold, attachZoom } from '../lib/bars-gesture';
import {
  type Indicators,
  indicatorSpeech,
  indicatorsOf,
  legendRowsOf,
  shapeClass,
} from '../lib/bars-indicators';
import { BARS_REQUEST_TEXT } from '../lib/bars-request';
import {
  type BarsLook,
  type BarsZoom,
  carriedView,
  glyphXs,
  type KeptView,
  keptAfter,
  markTagsOf,
  refit,
  scaleKept,
  scrollForBar,
  startView,
  ZOOM_STEP,
  zoomAnchor,
  zoomAt,
} from '../lib/bars-zoom';
import { ChartQueueContext } from '../lib/chart-queue-context';
import { ChartTuneContext, useChartSettings } from '../lib/chart-settings-context';
import { CHART_NOT_SAVED, CHART_TUNE_TITLE } from '../lib/chart-settings-view';
import { ChartFullContext } from '../lib/form-context';
import { formatPlain } from '../lib/format';
import {
  chartShape,
  hasPnlPane,
  type OpenPnlView,
  openPnlDone,
  openPnlFromQuotes,
  openPnlId,
  type PnlPane,
  pnlPane,
  pnlSpeech,
} from '../lib/open-pnl-view';
import { readOptionPrices } from '../lib/option-prices';
import { TIMEFRAME_NAME } from '../lib/reasons';
import type { DraftAction } from '../lib/record-form';
import { type ApiFn, createRequest, type RequestFn } from '../lib/request';
import { IchimokuPlot, IndicatorOver, IndicatorPlots } from './BarsIndicators';
import { IconButton } from './Button';
import { Icon } from './Icon';
import { InfoTip } from './InfoTip';
import { OpenPnlNote, OpenPnlOver, OpenPnlPlot, OpenPnlRow } from './OpenPnl';
import { Sheet } from './Sheet';
import { CandleShadow, WaitDots, WaitSpin } from './Waiting';

/** 置く画面（id の接頭辞。#387） */
export type BarsPrefix = 'answer' | 'detail' | 'edit';

/** 画面ごとの id（`answer-bars`・`detail-bars`・`edit-bars` と、その見出し・押す面・状態の文） */
export function barsIds(prefix: BarsPrefix) {
  const base = `${prefix}-bars`;
  return {
    section: base,
    title: `${base}-title`,
    surface: `${base}-surface`,
    status: `${base}-status`,
    frames: `${base}-frames`,
    note: `${base}-note`,
    zoom: `${base}-zoom`,
    zoomPad: `${base}-zoompad`,
    back: `${base}-back`,
    full: `${base}-full`,
    fullSheet: `${base}-fullsheet`,
    indicators: `${base}-indicators`,
    /** 下降の雲の斜線の模様（#477） */
    hatch: `${base}-hatch`,
    pnl: openPnlId(prefix),
    pnlStatus: `${base}-pnl-status`,
    tune: `${base}-tune`,
    /** ページの中の図の見出しの行のボタン（全画面の間も残るので、別の id） */
    tuneHere: `${base}-tune-here`,
    tuneSheet: `${base}-tunesheet`,
  } as const;
}

const ANSWER_IDS = barsIds('answer');
export const BARS_SECTION_ID = ANSWER_IDS.section;
export const BARS_TITLE_ID = ANSWER_IDS.title;
export const BARS_SURFACE_ID = ANSWER_IDS.surface;
export const BARS_STATUS_ID = ANSWER_IDS.status;

/** 測る前の入れ物の幅（px。幅 360 の窓の中身の幅に近い値） */
const DEFAULT_WIDTH = 320;

/** 選んだ足の柱の幅の下限（px。細い足でも、どれを選んだかが分かる） */
const SEL_MIN_W = 7;
/** 時間の範囲の操作の名前（#441） */
export const ZOOM_TEXT = {
  open: '時間の範囲を変える',
  close: '時間足の切り替えに戻る',
  title: '時間の範囲',
  out: '時間の範囲を広げる',
  in: '時間の範囲をせばめる',
  reset: '初めの範囲に戻す',
  frames: '時間足',
  read: 'チャートを読み込んでいます',
  back: '取引の所へ戻る',
} as const;

export type ZoomOp = 'in' | 'out' | 'reset';

export interface BarsChartViewProps {
  readonly view: BarsView;
  /** 図の題（何の値動きかを言う取引だけ = 日経平均VI の先物。C143。既定は「当時のチャート」） */
  readonly title?: string;
  /** pick = 押して LC（答え・編集。既定）/ view = 見るだけ（取引の詳細。#387） */
  readonly mode?: 'pick' | 'view';
  /** id の接頭辞（既定 answer） */
  readonly prefix?: BarsPrefix;
  /** 選んでいる足と読み上げの文 */
  readonly ui: BarsUi;
  /** チャートの入れ物の横のスクロールの位置と幅・高さ（px。BarsChart が測る。高さは無ければ CHART_H） */
  readonly scroll: number;
  readonly width: number;
  readonly height?: number;
  /** 足 1 本の幅（px。広げる・縮める。#441。既定 8） */
  readonly pitch?: number;
  /** ピンチの間（ブラウザの横のスクロールを止める） */
  readonly pinching?: boolean;
  /** 時間足の切り替え（#441。無い API・読めなかったときは null = 切り替えを出さない）と、選んだとき */
  readonly switcher?: FrameSwitcher | null;
  readonly onFrame?: (tf: Timeframe) => void;
  /** 時間の範囲の − ＋ を開いているか・開け閉め・操作 */
  readonly zoomOpen?: boolean;
  readonly onZoomOpen?: (open: boolean) => void;
  readonly onZoom?: (op: ZoomOp) => void;
  /** 取引が窓の外にあるときの ［取引 ›］（押すと取引の所へ戻す。byKey = キーで押した） */
  readonly onBack?: (byKey: boolean) => void;
  /** マウスで指している足（十字線と図の中の読み出し。無ければ null） */
  readonly hover?: number | null;
  /** 十字線（長押しの指・マウス。LC を選ぶ画面だけ。#492・C152）と、描いた図の形の写し（指の位置を価格に直すのに使う） */
  readonly cross?: BarsCross | null;
  /** 指の長押しで残した十字線か（選んだ足の面を重ねない。C164） */
  readonly pinned?: boolean;
  readonly geo?: { current: CrossGeo | null };
  /** 物差しの帯（#415 R5。判定のカードが物差しを出していなければ null / 省く） */
  readonly bands?: BarsBands | null;
  /** 指標（#446。計算した値）と、図の下に足す段の形（読み込み中も同じ高さにする）。無ければ指標なし */
  readonly ind?: Indicators | null;
  readonly shape?: BarsShape;
  /** 保有中の含み損益（#445。取引の詳細だけ）と、見ている時間足の段の形 */
  readonly pnl?: OpenPnlView | null;
  readonly pnlPane?: PnlPane | null;
  /** 含み損益の段を設定で外している（#462・C140。段の代わりの 1 行も出さない・図の下の 3 つの数は出す） */
  readonly pnlHidden?: boolean;
  /** この画面を開いている間にできたチャート（#431）: 読む間は作っている間と同じ形・描いたら左から右へ現れる */
  readonly arriving?: boolean;
  /** できた知らせを出している間（見出しの行の右端の 1 語と読み上げ） */
  readonly arrived?: boolean;
  /** 保存中（押せない） */
  readonly disabled?: boolean;
  /** 全画面で開いている（図は層の中。ページの中のカードには同じ高さの空の枠だけ。#447） */
  readonly full?: boolean;
  /** 全画面で開く */
  readonly onFull?: () => void;
  /** 指標の設定を開く（全画面の中の時間足の行。#446 / ページの中の図の見出しの行。#462） */
  readonly onTune?: () => void;
  readonly onTuneHere?: () => void;
  /** 図の時刻の帯に重ねる知らせ（指標の設定を保存できなかった） */
  readonly chartNote?: string | null;
  /** できた動きを見せ終えた図か（全画面との行き来で描き直しても、もう一度は動かさない） */
  readonly settled?: boolean;
  readonly scrollRef?: RefObject<HTMLDivElement>;
  readonly onInput: (input: BarsInput) => void;
  readonly onScroll?: (left: number) => void;
  readonly onHover?: (index: number | null) => void;
  readonly onCross?: (cross: BarsCross | null) => void;
}

const ZOOM_KEYS: Readonly<Record<string, ZoomOp>> = {
  '+': 'in',
  '=': 'in',
  ';': 'in',
  '-': 'out',
  '0': 'reset',
};

const KEYS: Readonly<Record<string, 'ArrowLeft' | 'ArrowRight' | 'Enter'>> = {
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Enter: 'Enter',
  ' ': 'Enter',
};

/** 動きをつける図か: ここでできたチャート・今作った時間足（見せ終えた図は動かさない） */
const revealing = (p: BarsChartViewProps) =>
  p.settled !== true && (p.arriving === true || p.switcher?.fresh === true);
const sectionClass = (p: BarsChartViewProps) =>
  `bars ${p.mode === 'view' ? 'bars--view' : 'bars--pick'}${revealing(p) ? ' bars--arriving' : ''}${shapeClass(p.shape)}`;

/** 当時の足のチャート（ページの中のカード。hook を持たない） */
export function BarsChartView(p: BarsChartViewProps) {
  const v = p.view;
  const ids = barsIds(p.prefix ?? 'answer');
  const switcher = p.switcher ?? null;
  const chart = v.kind === 'chart' ? v : null;
  const arrived = chart !== null && p.arrived === true;
  const sourceBody = chart ? barsSourceBody(chart.data, chart.derivative, p.mode !== 'view') : null;
  return (
    <section class={sectionClass(p)} id={ids.section} aria-labelledby={ids.title}>
      {/* 見出しの行は図のカードの中の上端（ほかの部分と同じ組み）。押せることの 1 行もカードの中の下端（待ちの間は同じ場所に待ちの文。#431） */}
      <div class="bars__card">
        <div class="bars__head bars__head--chart">
          <h2 class="bars__title" id={ids.title} tabIndex={-1}>
            {barsTitleParts(p.title ?? BARS_TITLE).map((x) =>
              x.wide ? (
                <span key={x.text} class="bars__titlewide">
                  {x.text}
                </span>
              ) : (
                x.text
              ),
            )}
          </h2>
          {/* 時間足は下の切り替えが言う（#441）。切り替えの無いときだけ札で。題の長い取引は、ボタンのある間は出さない（幅 360px で 1 行） */}
          {!arrived && !tabbedOf(p) && (p.title === undefined || v.kind === 'message') ? (
            <span class="bars__tf">{v.frame}</span>
          ) : null}
          {/* 値の出どころ（#431・#462）。できた知らせを出している間は場所を譲る（幅 360px で 1 行に収める） */}
          {sourceBody && !arrived ? (
            <InfoTip
              label={BARS_SOURCE_LABEL}
              body={`${sourceBody}\n${BARS_CROSS_INFO}`}
              id={`info-${ids.section}-source`}
            />
          ) : null}
          {v.kind === 'loading' && (p.arriving || switcher?.busy === 'make') ? <WaitSpin /> : null}
          {/* できた知らせは回る印のあった所に数秒だけ（読み上げは下の role="status"） */}
          {arrived ? (
            <span class="bars__arrived" aria-hidden="true">
              <Icon name="check" />
              {p.title === undefined ? BARS_ARRIVED_SHORT : null}
            </span>
          ) : null}
        </div>
        {/* 指標の設定（#462）と全画面（#447）。読み込み中も場所を取る（読んだ後に見出しの行が動かない） */}
        {v.kind !== 'message' ? (
          <div class="bars__acts">
            {p.onTuneHere ? (
              <IconButton
                id={ids.tuneHere}
                icon="settings"
                label={CHART_TUNE_TITLE}
                class="bars__zoombtn"
                onClick={p.onTuneHere}
              />
            ) : null}
            <IconButton
              id={ids.full}
              icon="fullscreen"
              label={barsFullLabel(p.title ?? BARS_TITLE)}
              class="bars__zoombtn"
              {...(p.onFull ? { onClick: p.onFull } : {})}
            />
          </div>
        ) : null}
        {p.full ? (
          <>
            <div class="bars__frame" />
            {tabbedOf(p) && v.kind !== 'message' ? <div class="bars__tools" /> : null}
            {p.mode === 'view' ? null : <div class="bars__pickrow" />}
          </>
        ) : (
          <BarsStage {...p} />
        )}
        <FarPriceNote {...p} />
        {/* 保有中の含み損益（#445）: 最大の含み損・含み益と決済。全画面の間も場所を保つ */}
        {p.pnl && v.kind !== 'message' ? <OpenPnlRow view={p.pnl} id={ids.pnl} /> : null}
      </div>
      {p.arriving ? (
        <p class="sr-only" role="status">
          {p.arrived && chart ? BARS_ARRIVED : ''}
        </p>
      ) : null}
      {p.full ? null : <BarsViewStatus {...p} />}
    </section>
  );
}

/** 全画面の層の中身（#447。hook を持たない）: 図・時間足の行・押した後の行。題と ✕ は層の見出しの行 */
export function BarsFullView(props: BarsChartViewProps) {
  // 低い窓では含み損益の段を外す（#445）。段の数のクラスも、読む間の影の高さも同じ形から決まる
  const h = props.height !== undefined && props.height > 0 ? props.height : CHART_H;
  const p = props.shape ? { ...props, shape: fullShape(h, props.shape, props.width) } : props;
  return (
    <div class={`${sectionClass(p)} bars--full`}>
      <BarsStage {...p} />
      <FarPriceNote {...p} />
      <BarsViewStatus {...p} />
    </div>
  );
}

/** 見るだけの図の下の 1 行: 原資産の値が離れていて価格を描かない（#443）。押せる画面は押せることの 1 行に出す */
function FarPriceNote(p: BarsChartViewProps) {
  return p.view.kind === 'chart' && p.view.farPrice && p.mode === 'view' ? (
    <p class="field__hint bars__message">{p.view.farPrice}</p>
  ) : null;
}

/** 見るだけ（取引の詳細）の読み上げと、選んだ足の指標の値の読み上げ（どの画面も。#446） */
function BarsViewStatus(p: BarsChartViewProps) {
  if (p.view.kind !== 'chart') return null;
  const ids = barsIds(p.prefix ?? 'answer');
  return (
    <>
      {p.mode === 'view' ? (
        <p class="sr-only" id={ids.status} role="status">
          {p.ui.announce}
        </p>
      ) : null}
      {p.ind ? (
        <p class="sr-only" id={ids.indicators} role="status">
          {indicatorSpeech(p.ind, p.ui.announce !== '' ? p.ui.selected : null)}
        </p>
      ) : null}
      {p.pnl && !p.pnlHidden ? (
        <p class="sr-only" id={ids.pnlStatus} role="status">
          {pnlSpeech(p.pnl, p.pnlPane ?? null, p.ui.announce !== '' ? p.ui.selected : null)}
        </p>
      ) : null}
    </>
  );
}

/** 切り替えの行は読み込み中から場所を取る（足を読んだ後に下が動かない） */
const tabbedOf = (p: BarsChartViewProps) =>
  (p.switcher ?? null) !== null || p.view.kind === 'loading';

/** 図・時間足の行・押せる 1 行（ページの中のカードと全画面で同じもの） */
function BarsStage(p: BarsChartViewProps) {
  const v = p.view;
  const ids = barsIds(p.prefix ?? 'answer');
  const viewOnly = p.mode === 'view';
  const switcher = p.switcher ?? null;
  const chart = v.kind === 'chart' ? v : null;
  const sel = p.ui.selected;
  // 図の中の左上の読み出し: マウスで指した足（優先）。見るだけでは、押した・← → で選んだ足も（指・キーで読む道。#387）。
  // 見出しの行には置かない = 指す・押す前後で見出しの行の高さと出どころが変わらない（#415）
  const hover =
    chart && p.hover !== undefined && p.hover !== null
      ? p.hover
      : chart && viewOnly && sel !== null && p.ui.announce !== ''
        ? sel
        : null;
  const hoverBar = hover !== null ? chart?.data.bars[hover] : undefined;
  const label = (i: number) =>
    chart
      ? barTimeLabel(
          (chart.data.bars[i] as (typeof chart.data.bars)[number]).time,
          chart.data.timeframe,
          firstEntryTime(chart.facts),
        )
      : '';
  return (
    <>
      {v.kind === 'loading' ? (
        <div class="bars__frame bars__frame--wait bars__frame--tabbed" aria-busy="true">
          <CandleShadow look="moving" />
          <div class="bars__waitbody">
            <p class="bars__loading" role="status">
              {switcher?.busy === 'make'
                ? `${v.frame}のチャートを作っています`
                : switcher?.busy === 'read'
                  ? ZOOM_TEXT.read
                  : p.arriving
                    ? BARS_REQUEST_TEXT.making
                    : BARS_LOADING}
              <WaitDots />
            </p>
          </div>
        </div>
      ) : v.kind === 'message' ? (
        <p class="field__hint bars__message" role="status">
          {v.text}
        </p>
      ) : (
        <BarsSurface
          {...p}
          view={v}
          readout={
            hoverBar && hover !== null
              ? barsReadout(
                  hoverBar,
                  label(hover),
                  v.timesOnly ? undefined : lcActionOf(v.data, hover, v.facts)?.which,
                  p.width > 0 ? p.width : DEFAULT_WIDTH,
                  barsUnit(v.data),
                )
              : null
          }
        />
      )}
      {tabbedOf(p) && v.kind !== 'message' ? <FrameRow {...p} ids={ids} /> : null}
      {v.kind === 'loading' && !viewOnly ? <div class="bars__pickrow" /> : null}
      {chart && !viewOnly ? (
        <div class="bars__pickrow">
          {/* 案内と結果の文は同じ行（CSS の .bars__hint の 2 行分の高さ = 文が替わっても下が動かない。#415） */}
          <p class="field__hint bars__hint" id={ids.status} role="status">
            {p.ui.announce !== '' ? (
              p.ui.announce
            ) : chart.farPrice ? (
              chart.farPrice
            ) : (
              <>
                <span class="bars__hinttouch">{BARS_HINT.touch}</span>
                <span class="bars__hintmouse">{BARS_HINT.mouse}</span>
              </>
            )}
          </p>
        </div>
      ) : null}
    </>
  );
}

/**
 * 時間足の切り替えと「時間の範囲」の行（図の下 = 親指の届く所。幅の広い列では見出しの行の右。#441）。右端のボタンを開いている間は、
 * 同じ行が − ＋ と初めの範囲に戻すに替わる（図に重ねない・高さは同じ・フォーカスは押したボタンのまま）
 */
function FrameRow(p: BarsChartViewProps & { readonly ids: ReturnType<typeof barsIds> }) {
  const s = p.switcher ?? null;
  const tabs = frameTabs(s?.states ?? null, s?.current ?? '4h', s?.base ?? null);
  const chart = p.view.kind === 'chart';
  const open = p.zoomOpen === true && chart;
  const op = (icon: 'minus' | 'plus' | 'undo', label: string, zoom: ZoomOp) => (
    <IconButton icon={icon} label={label} class="bars__zoombtn" onClick={() => p.onZoom?.(zoom)} />
  );
  return (
    <div class="bars__tools">
      {open ? (
        // biome-ignore lint/a11y/useSemanticElements: 欄の束ではなく、時間の範囲の 3 つの操作の名前づけ
        <div class="bars__zoompad" id={p.ids.zoomPad} role="group" aria-label={ZOOM_TEXT.title}>
          <span class="bars__toolname" aria-hidden="true">
            {ZOOM_TEXT.title}
          </span>
          {op('minus', ZOOM_TEXT.out, 'out')}
          {op('plus', ZOOM_TEXT.in, 'in')}
          {op('undo', ZOOM_TEXT.reset, 'reset')}
        </div>
      ) : s !== null && chart && onlyFrame(s.states, s.current) ? (
        <p class="bars__toolname bars__onlyframe" id={p.ids.frames}>
          {TIMEFRAME_NAME[s.current].replace(' ', '')}
        </p>
      ) : (
        <fieldset class="bars__frames" id={p.ids.frames}>
          <legend class="sr-only">{ZOOM_TEXT.frames}</legend>
          {tabs.map((t) => (
            <button
              key={t.tf}
              type="button"
              class={`bars__frametab${t.off ? ' bars__frametab--off' : ''}`}
              data-frame={t.tf}
              aria-label={t.off ? `${t.name}（取れません。押すと理由）` : t.name}
              aria-pressed={t.current ? 'true' : 'false'}
              onClick={() => p.onFrame?.(t.tf)}
            >
              <span>{t.label}</span>
            </button>
          ))}
        </fieldset>
      )}
      <IconButton
        id={p.ids.zoom}
        icon={open ? 'close' : 'timeRange'}
        label={open ? ZOOM_TEXT.close : ZOOM_TEXT.open}
        class="bars__zoombtn bars__zoomtoggle"
        expanded={open}
        controls={p.ids.zoomPad}
        onClick={() => {
          if (chart) p.onZoomOpen?.(p.zoomOpen !== true);
        }}
      />
      {/* 指標の設定（#446）: 全画面の行の右端。時間の範囲を開いている間は場所を譲る */}
      {p.onTune && !open ? (
        <IconButton
          id={p.ids.tune}
          icon="settings"
          label={CHART_TUNE_TITLE}
          class="bars__zoombtn"
          onClick={p.onTune}
        />
      ) : null}
    </div>
  );
}

/** 十字線を離した・クリックした所 → 操作（見るだけの画面と下の段は、足を選んで読むだけ） */
const crossInput = (c: BarsCross, viewOnly: boolean): BarsInput =>
  viewOnly || c.price === null
    ? { type: 'pick', index: c.index }
    : { type: 'price', index: c.index, price: c.price };

function BarsSurface(
  p: BarsChartViewProps & {
    readonly view: Extract<BarsView, { kind: 'chart' }>;
    /** 図の中の左上に重ねる読み出し（無ければ null） */
    readonly readout: readonly ReadoutPart[] | null;
  },
) {
  const { data, model, facts } = p.view;
  const unit = barsUnit(data);
  const bars = data.bars;
  const n = bars.length;
  const width = p.width > 0 ? p.width : DEFAULT_WIDTH;
  const chartH = p.height !== undefined && p.height > 0 ? p.height : CHART_H;
  // plotH・priceY = 価格の図の高さと下の端、baseY = 図の下の端（時刻の帯の上。縦の点線・保有の面・選んだ足・押す範囲はここまで）
  const layout = barsLayout(chartH, p.shape);
  const { plotH, priceY, baseY, timeY } = layout;
  const ind = p.ind ?? null;
  // 含み損益の段（#445）は一番上。指標はその下の段から
  const drawnPnl = p.pnl && p.pnl.phase !== 'blocked' && !p.pnlHidden ? p.pnl : null;
  const pnl = p.shape?.pnl ? drawnPnl : null;
  const pnlBox = pnl ? layout.panes[0] : undefined;
  const pnlPane = p.pnlPane ?? null;
  const indLayout = pnl ? { ...layout, panes: layout.panes.slice(1) } : layout;
  const viewW = viewWidthOf(width);
  const pitch = p.pitch ?? BAR_PITCH;
  const body = bodyWidthOf(pitch);
  const plotW = plotWidthOf(n, pitch);
  const range = visibleRange(p.scroll, viewW, n, pitch);
  // 見えている印の価格は値幅に含める（印が図の外に出ない）。上の端は読み出しと移動平均の名前の行の分を空ける（#415・#446）
  const scale = withTopRoom(
    priceScale(bars, range, markPricesIn(model, range)),
    plotH,
    layout.topRoom,
  );
  const y = (price: number) => yOf(scale, price, plotH);
  const from = Math.max(0, range.from - DRAW_MARGIN);
  const to = Math.min(n - 1, range.to + DRAW_MARGIN);
  const ref = firstEntryTime(facts);
  // LC は値幅の中なら横線、外なら上 / 下の端に札と矢印（値幅を LC で広げない = 打っている途中の値で足が縮まない）
  const lcAt = lcPlacement(model.lc, scale, plotH);
  // 価格の帯の「イン」の札（最初の価格のあるエントリー・値幅の中だけ）。LC の破線との距離 = 1R が目で読める
  const entryPrice = model.entries.find((m) => m.price !== undefined)?.price;
  const entryTagY =
    entryPrice !== undefined && entryPrice >= scale.min && entryPrice <= scale.max
      ? y(entryPrice)
      : null;
  // 見るだけ（取引の詳細）は決済の価格にも札（計画と実行を帯で比べる。#387 のデザインレビュー）
  const exitPrice = p.mode === 'view' ? model.exit?.price : undefined;
  const exitTagY =
    exitPrice !== undefined && exitPrice >= scale.min && exitPrice <= scale.max
      ? y(exitPrice)
      : null;
  // 札は重ならないようにずらす（LC は線の位置のまま。イン・決済を離す）。ずらした札は細い引き出し線で価格の位置を指す
  const stacked = stackTagYs(
    [
      ...(lcAt ? [{ key: 'lc', y: lcAt.y, fixed: true }] : []),
      ...(entryTagY !== null ? [{ key: 'entry', y: entryTagY }] : []),
      ...(exitTagY !== null ? [{ key: 'exit', y: exitTagY }] : []),
    ],
    AXIS_TAG_HALF,
    priceY - AXIS_TAG_HALF,
  );
  const tagYs = [...stacked.values()];
  // 価格の帯の札の文字（幅は札ごと）。いちばん広い札の左までを価格の帯にする = 足が札の下に潜らない（#415 のデザインレビュー 5）。
  // 押す・指すのも帯の手前まで
  const entryText =
    entryTagY !== null && entryPrice !== undefined
      ? `${MARK_TAG.entry} ${formatPlain(entryPrice)}`
      : null;
  const exitText =
    exitTagY !== null && exitPrice !== undefined
      ? `${MARK_TAG.exit} ${formatPlain(exitPrice)}`
      : null;
  const lcText =
    lcAt === null
      ? null
      : lcAt.kind === 'line'
        ? `LC ${formatPlain(model.lc as number)}`
        : `LC ${formatPlain(model.lc as number)} ${lcAt.side === 'above' ? '↑' : '↓'}`;
  const bandX = axisBandX(
    width,
    [entryText, exitText, lcText].filter((t): t is string => t !== null),
  );
  const geo: CrossGeo = { scale, plotH, priceY, baseY, bandX, scroll: p.scroll, pitch, n };
  if (p.geo) p.geo.current = geo;
  const cross = p.cross ?? null;
  // 残した十字線は、図を動かして値幅の外に出たら横線だけ消える
  const crossPrice = cross && crossSpot(geo, cross).y !== null ? cross.price : null;
  const gridTicks = priceTicks(scale.min, scale.max, priceTickMax(plotH));
  const ticks = shownPriceTicks(gridTicks, y, tagYs);
  const cx = (i: number) => (i + 0.5) * pitch;
  const items: JSX.Element[] = [];
  for (let i = from; i <= to; i++) {
    const b = bars[i];
    if (!b) continue;
    const up = b.close >= b.open;
    const top = y(Math.max(b.open, b.close));
    const bottom = y(Math.min(b.open, b.close));
    items.push(
      <g key={i} class={`bars__bar bars__bar--${up ? 'up' : 'down'}`} data-bar={i}>
        <line class="bars__wick" x1={cx(i)} x2={cx(i)} y1={y(b.high)} y2={y(b.low)} />
        <rect
          class="bars__body"
          x={cx(i) - body / 2}
          y={top}
          width={body}
          height={Math.max(1, bottom - top)}
        />
      </g>,
    );
  }
  const marks = [
    ...model.entries.map((m) => ({ kind: 'entry' as const, m })),
    ...(model.exit ? [{ kind: 'exit' as const, m: model.exit }] : []),
  ].filter(({ m }) => m.index >= from && m.index <= to);
  // 保有した区間（最初のエントリーの足〜決済の足）の薄い面（アクセントの系統。判定・損益の色は使わない。#415 のデザインレビュー 1）
  const holdFrom = model.entryIndex;
  const holdFace =
    model.exit && holdFrom !== null && model.exit.index >= holdFrom ? (
      <rect
        class="bars__hold"
        x={spanX(holdFrom, model.exit.index, pitch).x}
        y={PLOT_TOP}
        width={spanX(holdFrom, model.exit.index, pitch).width}
        height={baseY - PLOT_TOP}
      />
    ) : null;
  // 物差しの帯（#415 R5）: 保有の面の上・選んだ足の柱・十字線・印・足の下に面と辺、足の上に札「−1R」/「1.2R 超え」と越えた足の印。
  // 横は保有の区間（越えた帯は LC を初めて越えた足から）、縦は価格の区間を図の中で切る
  const tier = p.bands?.tier ?? 'neutral';
  const bandShapes = (p.bands?.items ?? [])
    .map((b) => ({ b, g: bandGeometry(b, model, bars, y, PLOT_TOP, priceY, pitch) }))
    .filter((x): x is { b: (typeof x)['b']; g: NonNullable<(typeof x)['g']> } => x.g !== null);
  const bandFaces = bandShapes.map(({ b, g }) => (
    <g key={`band-${b.kind}`} class="bars__bandset">
      <rect
        class={bandClass(b.kind, tier)}
        data-band={b.kind}
        data-lo={b.lo}
        data-hi={b.hi}
        x={g.x}
        y={g.y}
        width={g.width}
        height={g.height}
      />
      {g.edges.map((ey, k) => (
        <line
          key={`e${k}`}
          class={bandClass(b.kind, tier).replaceAll('bars__band', 'bars__bandedge')}
          x1={g.x}
          x2={g.x + g.width}
          y1={ey}
          y2={ey}
        />
      ))}
    </g>
  ));
  const bandTags = bandShapes.map(({ b, g }) => (
    <g key={`bandtag-${b.kind}`} class="bars__bandtags">
      {g.label ? (
        <text
          class={`bars__bandtag bars__bandtag--${b.kind} num`}
          data-band-tag={b.kind}
          x={g.label.x}
          y={g.label.y}
          dy="0.35em"
        >
          {g.label.text}
        </text>
      ) : null}
      {g.mark ? (
        <line
          class={bandClass('over', tier).replaceAll('bars__band', 'bars__bandmark')}
          data-band-mark={Math.round(g.mark.x / pitch - 0.5)}
          x1={g.mark.x}
          x2={g.mark.x}
          y1={g.mark.y - 4}
          y2={g.mark.y + 4}
        />
      ) : null}
    </g>
  ));
  // 印: 縦の点線（全高）・時刻の帯の札「イン」/「決済」・価格があれば短い横の目盛りと三角（L のイン = ▲・決済 = ▼）
  const markLines = marks.map(({ kind, m }, k) => (
    <line
      key={`v-${kind}-${k}`}
      class={`bars__vline bars__vline--${kind}`}
      x1={cx(m.index)}
      x2={cx(m.index)}
      y1={PLOT_TOP}
      y2={baseY}
      {...(m.price === undefined ? { 'data-mark': kind, 'data-index': m.index } : {})}
    />
  ));
  // 三角は幅 MARK_TRI_W・高さ MARK_TRI_H（#415）。先は価格から 2px 離す。同じ足・近い足のイン・決済が重なるときは左右へ離す（#441）
  const priced = marks.flatMap(({ kind, m }) => {
    if (m.price === undefined) return [];
    const py = y(m.price);
    const dir = markGlyphDir(kind, facts.side);
    const tip = dir === 'up' ? py + 2 : py - 2;
    const base = dir === 'up' ? tip + MARK_TRI_H : tip - MARK_TRI_H;
    return [
      {
        kind,
        m,
        py,
        dir,
        tip,
        base,
        x: cx(m.index),
        top: Math.min(tip, base),
        bottom: Math.max(tip, base),
      },
    ];
  });
  const triXs = glyphXs(priced);
  const markGlyphs = priced.map(({ kind, m, py, dir, tip, base, x }, k) => {
    const at = triXs[k] ?? x;
    const half = MARK_TRI_W / 2;
    return (
      <g key={`g-${kind}-${k}`} class={`bars__mark bars__mark--${kind}`}>
        <line
          class="bars__mtick"
          x1={Math.min(x, at) - 8}
          x2={Math.max(x, at) + 8}
          y1={py}
          y2={py}
        />
        <path
          class="bars__tri"
          d={`M${at} ${tip}L${at + half} ${base}H${at - half}Z`}
          data-mark={kind}
          data-index={m.index}
          data-price={m.price}
          data-dir={dir}
        />
      </g>
    );
  });
  // 時刻の帯の札（重なる札は「イン・決済」の 1 枚に。端で切れないよう寄せる）
  const markTagBoxes = markTagsOf(marks.map(({ kind, m }) => ({ kind, x: cx(m.index) }))).map(
    (t) => ({ ...t, x: clampTagX(t.x, t.width / 2 + 2, p.scroll, bandX) }),
  );
  const markTags = markTagBoxes.map((t) => (
    <g key={`t-${t.text}-${t.kinds.join()}`} class={`bars__mtag bars__mtag--${t.kinds[0]}`}>
      <rect
        class="bars__mtagbg"
        x={t.x - t.width / 2}
        y={timeY - AXIS_TAG_HALF}
        width={t.width}
        height={AXIS_TAG_HALF * 2}
        rx={4}
      />
      <text class="bars__mtagtext" x={t.x} y={timeY} dy="0.35em" text-anchor="middle">
        {t.text}
      </text>
    </g>
  ));
  const timeLabel = (i: number) =>
    tickLabel((bars[i] as (typeof bars)[number]).time, data.timeframe, pitch, ref);
  // 取引が窓の外に出たら、出た側の時刻の帯の端に ［取引 ›］。その場所には目盛りを置かない
  const away = p.onBack ? tradeAway(model, p.scroll, bandX, pitch) : null;
  const right = p.scroll + viewW;
  const avoid = [
    ...markTagBoxes.map((t) => ({ lo: t.x - t.width / 2, hi: t.x + t.width / 2 })),
    ...(away === 'left' ? [{ lo: p.scroll, hi: p.scroll + TRADE_BACK_W }] : []),
    ...(away === 'right' ? [{ lo: right - TRADE_BACK_W, hi: right + AXIS_W }] : []),
  ];
  const halfOf = (i: number) => timeLabelHalf(timeLabel(i));
  const timeAt = shownTimeTicks(range, p.scroll, bandX, avoid, pitch, halfOf);
  // 日付の目盛りが 1 つも無ければ（時刻だけ・広げて札だけになった）、日付を 1 つ足し、重なる時刻を外す
  const date = timeAt.some((i) => timeLabel(i).includes('/'))
    ? null
    : dateMark(p.scroll, bandX, avoid, n, pitch, (i) =>
        barTimeLabel((bars[i] as (typeof bars)[number]).time, '1d', ref),
      );
  const timeTexts = [
    ...(date ? [{ key: 'date', x: date.x, text: date.text }] : []),
    ...timeAt
      .filter((i) => !date || Math.abs(cx(i) - date.x) >= halfOf(i) + timeLabelHalf(date.text) + 4)
      .map((i) => ({ key: String(i), x: cx(i), text: timeLabel(i) })),
  ];
  const axisTag = (
    cls: string,
    at: number,
    key: string,
    text: string,
    extra: Record<string, unknown> = {},
  ) => {
    const w = axisTagWidth(text);
    const x0 = width - 2 - w;
    const y0 = stacked.get(key) ?? at;
    return (
      <g class={`bars__tag ${cls}`} data-tag-y={y0} {...extra}>
        {/* ずらした札: 元の価格の高さに帯の左の端から短い横の目盛り（斜めの線をやめる。#415 のデザインレビュー 7） */}
        {Math.abs(y0 - at) >= 0.5 ? (
          <path class="bars__tagleader" d={`M${bandX} ${at}H${bandX + TAG_TICK}`} />
        ) : null}
        <rect
          class="bars__tagbg"
          x={x0}
          y={y0 - AXIS_TAG_HALF}
          width={w}
          height={AXIS_TAG_HALF * 2}
          rx={4}
        />
        <text class="bars__tagtext num" x={x0 + w / 2} y={y0} dy="0.35em" text-anchor="middle">
          {text}
        </text>
      </g>
    );
  };
  const lcLine =
    lcAt?.kind === 'line' ? (
      <line
        class="bars__lc"
        data-lc={model.lc ?? undefined}
        x1={0}
        x2={bandX}
        y1={lcAt.y}
        y2={lcAt.y}
      />
    ) : null;
  const sel = p.ui.selected;
  const hover = p.hover ?? null;
  /** 名前の行に値を出す足（指した足・選んだ足） */
  const valueAt = hover ?? (p.ui.announce !== '' ? sel : null);
  const ids = barsIds(p.prefix ?? 'answer');
  const viewOnly = p.mode === 'view';
  // 含み損益の段を外した低い窓の全画面（#445）: 価格の図の 1 行目の名前の行（移動平均・無ければ一目均衡表）の右の空きに 1 行
  const legendAt = { index: valueAt, range, width: bandX - 2, scale };
  const firstRow =
    drawnPnl && !pnl && ind
      ? legendRowsOf(ind, { ...legendAt, count: ind.count }, p.shape ?? NO_SHAPE)[0]
      : undefined;
  const note =
    drawnPnl && firstRow && layout.legendY !== null
      ? {
          view: drawnPnl,
          pane: pnlPane,
          index: valueAt,
          y: layout.legendY,
          from: firstRow.width,
          to: bandX,
        }
      : null;
  return (
    <div class="bars__frame">
      {p.readout !== null ? (
        <p class="bars__readout num">
          {p.readout.map((r, i) => (
            <span key={i} class={r.lc ? 'bars__readlc' : undefined}>
              {i > 0 ? ' ' : ''}
              {r.text}
            </span>
          ))}
        </p>
      ) : null}
      {/* biome-ignore lint/a11y/useSemanticElements: 欄の束（fieldset）ではなく、足を選ぶ 1 つの押す面の名前づけ */}
      <div
        class={`bars__scroll${p.pinching ? ' bars__scroll--pinch' : ''}`}
        id={ids.surface}
        {...(p.scrollRef ? { ref: p.scrollRef } : {})}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 足を ← → で選び Enter で LC に入れる押す面（R5。取引の詳細の見るだけは ← → で選んで読むだけ）
        tabIndex={0}
        role="group"
        aria-label={viewOnly ? barsViewSurfaceLabel(p.title ?? BARS_TITLE) : BARS_SURFACE_LABEL}
        aria-describedby={ids.status}
        aria-disabled={p.disabled === true ? 'true' : undefined}
        data-count={n}
        data-pitch={pitch}
        data-timeframe={data.timeframe}
        // 指・マウスで触れただけでは足を選ばない（キーで来たときだけ。C164）
        onFocus={(ev) => {
          if (ev.currentTarget.matches(':focus-visible')) p.onInput({ type: 'focus' });
        }}
        onScroll={(ev) => p.onScroll?.(ev.currentTarget.scrollLeft)}
        onPointerMove={(ev) => {
          if (ev.pointerType !== 'mouse' || !p.onHover) return;
          const el = ev.currentTarget;
          const box = el.getBoundingClientRect();
          const at = ev.clientX - box.left;
          p.onHover(
            at < 0 || at > bandX || ev.clientY - box.top > baseY
              ? null
              : barAtX(at + el.scrollLeft, n, pitch),
          );
          p.onCross?.(p.disabled ? null : crossAt(geo, at, ev.clientY - box.top));
        }}
        onPointerLeave={(ev) => {
          // 指を離しても十字線は残す（C164）
          if (ev.pointerType !== 'mouse') return;
          p.onHover?.(null);
          p.onCross?.(null);
        }}
        onClick={(ev) => {
          // 指で軽く押しても何も選ばない（指は長押しに統一。残した十字線を消すのは attachHold。C164）
          if (p.disabled || !cross || p.pinned) return;
          const el = ev.currentTarget;
          const box = el.getBoundingClientRect();
          const at = ev.clientX - box.left;
          // 右の価格の目盛りの帯の下の足は見えないので押さない。下の時刻の目盛りの帯も押さない（目盛りを読む指で LC を変えない）
          if (at < 0 || at > bandX) return;
          if (ev.clientY - box.top > baseY) return;
          // クリックは十字線の価格を LC に（#492・C152）。見るだけの画面・下の段は、足を選んで読むだけ
          // 値は見えている十字線のもの（クリックの座標は整数に丸まり、計算し直すと表示と最後の桁がずれる）
          const index = barAtX(at + el.scrollLeft, n, pitch);
          p.onInput(crossInput({ index, price: cross.price }, viewOnly));
        }}
        onKeyDown={(ev) => {
          const zoom = ZOOM_KEYS[ev.key];
          // 時間の範囲（保存中・見るだけでも。Ctrl / ⌘ つきはブラウザの拡大のまま）
          if (zoom && p.onZoom && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
            ev.preventDefault();
            p.onZoom(zoom);
            return;
          }
          const key = KEYS[ev.key];
          if (!key || ev.altKey || ev.ctrlKey || ev.metaKey) return;
          // 見るだけは ← → だけ: Enter は既定の動きのまま（何も入らない）、Space は窓の縦のスクロールだけ止めて何もしない
          if (viewOnly && ev.key === 'Enter') return;
          ev.preventDefault();
          if (viewOnly && key === 'Enter') return;
          if (p.disabled) return;
          p.onInput({ type: 'key', key });
        }}
      >
        <svg
          class="bars__plot"
          width={plotW + AXIS_W}
          height={chartH}
          aria-hidden="true"
          focusable="false"
        >
          {gridTicks.map((t) => (
            <line key={t} class="bars__grid" x1={0} x2={plotW + AXIS_W} y1={y(t)} y2={y(t)} />
          ))}
          {ind?.ichimoku ? (
            <IchimokuPlot
              ind={ind}
              layout={layout}
              scale={scale}
              draw={{ from, to }}
              pitch={pitch}
              width={plotW}
              id={ids.hatch}
            />
          ) : null}
          {holdFace}
          {bandFaces}
          {sel !== null && sel >= 0 && sel < n && !p.pinned ? (
            <rect
              class="bars__sel"
              data-selected={sel}
              x={cx(sel) - Math.max(pitch, SEL_MIN_W) / 2}
              y={0}
              width={Math.max(pitch, SEL_MIN_W)}
              height={baseY}
            />
          ) : null}
          {hover !== null && hover >= 0 && hover < n ? (
            <line
              class={`bars__cross${cross ? ' bars__cross--on' : ''}`}
              data-hover={hover}
              x1={cx(hover)}
              x2={cx(hover)}
              y1={0}
              y2={baseY}
            />
          ) : null}
          {markLines}
          {items}
          {pnlBox ? (
            <OpenPnlPlot
              pane={pnlPane}
              box={pnlBox}
              draw={{ from, to }}
              pitch={pitch}
              width={plotW}
            />
          ) : null}
          {ind ? (
            <IndicatorPlots
              ind={ind}
              layout={indLayout}
              scale={scale}
              range={range}
              draw={{ from, to }}
              pitch={pitch}
              width={plotW}
            />
          ) : null}
          {markGlyphs}
          {bandTags}
          {timeTexts.map((t) => (
            <text
              key={t.key}
              class="bars__time num"
              x={t.x}
              y={timeY}
              dy="0.35em"
              text-anchor="middle"
            >
              {t.text}
            </text>
          ))}
          {markTags}
        </svg>
      </div>
      <svg class="bars__over" width={width} height={chartH} aria-hidden="true" focusable="false">
        {ind ? null : lcLine}
        <rect class="bars__axisbg" x={bandX} y={0} width={width - bandX} height={chartH} />
        {ticks.map((t) => (
          <text
            key={t}
            class="bars__price num"
            x={width - 4}
            y={y(t)}
            dy="0.35em"
            text-anchor="end"
          >
            {`${formatPlain(t)}${unit}`}
          </text>
        ))}
        {/* 指標の名前の行: 指した足、無ければ選んだ足の値（#446） */}
        {note ? <OpenPnlNote part="ground" {...note} /> : null}
        {ind ? (
          <IndicatorOver
            ind={ind}
            layout={indLayout}
            shape={p.shape ?? NO_SHAPE}
            scale={scale}
            range={range}
            index={valueAt}
            width={width}
            bandX={bandX}
            between={lcLine}
          />
        ) : null}
        {pnl && pnlBox ? (
          <OpenPnlOver
            view={pnl}
            pane={pnlPane}
            box={pnlBox}
            index={valueAt}
            width={width}
            bandX={bandX}
          />
        ) : null}
        {note ? <OpenPnlNote part="text" {...note} /> : null}
        {entryTagY !== null && entryText !== null
          ? axisTag('bars__tag--entry', entryTagY, 'entry', entryText)
          : null}
        {exitTagY !== null && exitText !== null
          ? axisTag('bars__tag--exit', exitTagY, 'exit', exitText)
          : null}
        {lcAt !== null && lcText !== null
          ? axisTag(
              'bars__tag--lc bars__lclabel',
              lcAt.y,
              'lc',
              lcText,
              lcAt.kind === 'edge' ? { 'data-lc-edge': lcAt.side } : {},
            )
          : null}
        {/* 十字線の横線と価格の札（いちばん上。札はずらさない） */}
        {crossPrice !== null ? (
          <>
            <line
              class="bars__crossh"
              data-cross={crossPrice}
              x1={0}
              x2={bandX}
              y1={y(crossPrice)}
              y2={y(crossPrice)}
            />
            {axisTag('bars__tag--cross', y(crossPrice), 'cross', formatPlain(crossPrice))}
          </>
        ) : null}
      </svg>
      {away ? (
        <button
          type="button"
          id={ids.back}
          class={`bars__back bars__back--${away}`}
          aria-label={ZOOM_TEXT.back}
          onClick={(ev) => p.onBack?.(ev.detail === 0)}
        >
          <span class="bars__backpill" aria-hidden="true">
            {away === 'left' ? '‹ 取引' : '取引 ›'}
          </span>
        </button>
      ) : null}
      {/* 選べない・取れなかった時間足の理由（#441）: 図の時刻の帯に重ねる = 足を隠さない・カードの高さを変えない */}
      <p class="bars__note" id={ids.note} role="status">
        {p.switcher?.note ? (
          <span>{frameNoteText(p.switcher.note.tf, p.switcher.note.reason)}</span>
        ) : p.chartNote ? (
          <span>{p.chartNote}</span>
        ) : null}
      </p>
      {/* できたときの現れ方（#431）: 作っている間と同じ所の影を左から右へ拭い、下の本物の足に替える（何も無いコマを作らない）。価格の
          目盛りと札は拭わずに薄く現れる（文字が途中で切れない） */}
      {revealing(p) ? (
        <div class="bars__reveal" key={data.timeframe} aria-hidden="true">
          <CandleShadow look="still" />
        </div>
      ) : null}
    </div>
  );
}

/** 画面の hook の層が渡すもの（スクロールの位置・幅は BarsChart の中で持つ） */
export type BarsChartProps = Pick<
  BarsChartViewProps,
  | 'view'
  | 'title'
  | 'mode'
  | 'prefix'
  | 'ui'
  | 'disabled'
  | 'onInput'
  | 'bands'
  | 'arriving'
  | 'arrived'
  | 'switcher'
  | 'onFrame'
  | 'shape'
  | 'chartNote'
  | 'pnl'
  | 'pnlHidden'
> & {
  /** どの取引か（「US30 · L」。全画面の題。無ければ「当時のチャート」） */
  readonly name?: string;
  /** 指標の設定（#446。無ければ指標なし） */
  readonly settings?: ChartSettings | null;
  /** 取引の ID（別の取引に替わったら見え方を初めに戻す） */
  readonly tradeId?: string;
};

/**
 * スクロールの位置と入れ物の幅を持つ部品（払う間の描き直しはこの部品の中だけ・1 フレームに 1 回）。描き始めた（読み終えた・範囲の
 * 中に戻った・別の足を読んだ）ときだけ、初めの位置（barsStartScroll。押して LC = エントリーを左から 70% から決済 + 3 本が入るまで右へ・
 * 見るだけ = イン〜決済の区間）へ寄せる（描いている間にエントリーの時刻を範囲の中で
 * 直しても寄せ直さない = 本人が払って見ている位置を動かさない）。大きさが変わったとき（全画面を開く・閉じる・向き）は、本人が
 * 変えた範囲・位置を引き継いで描き直す（#447）。キーで選ぶ足が替わるときは、その足が見える所までだけ動かす
 */
export function BarsChart(p: BarsChartProps) {
  const chart = p.view.kind === 'chart' ? p.view : null;
  const data = chart?.data ?? null;
  const n = data?.bars.length ?? 0;
  const settings = p.settings ?? null;
  // 足か設定が替わったときだけ計算する（払う・広げる間は計算しない）
  const ind = useMemo(
    () => (data && settings ? indicatorsOf(data.bars, settings) : null),
    [data, settings],
  );
  const pnlPaneNow = useMemo(() => (data && p.pnl ? pnlPane(p.pnl, data) : null), [data, p.pnl]);
  const entryIndex = chart?.model.entryIndex ?? 0;
  const exitIndex = chart?.model.exit?.index ?? null;
  // 初めの位置: LC を選ぶ画面はエントリーを左から 70%（崩れの足はイン前後）から、区間が収まれば決済 + 3 本が右端に入るまで右へ
  // （#415・C123）。見るだけはイン〜決済の区間（#387 のデザインレビュー）
  const startAt = (viewW: number): BarsZoom =>
    startView(p.mode === 'view' ? 'view' : 'pick', entryIndex, exitIndex, n, viewW);
  // 見え方（足 1 本の幅とスクロールの位置）は 1 つの状態で替える（広げる途中に、幅と位置がずれたコマを描かない）
  const [at, setAt] = useState<BarsZoom | null>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [cross, setCross] = useState<BarsCross | null>(null);
  const [pinned, setPinned] = useState(false);
  const geo = useRef<CrossGeo | null>(null);
  const [pinching, setPinching] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  /** 指標の設定のシート（殻に 1 つ。全画面を閉じる・画面を離れたら一緒に閉じる） */
  const tune = useContext(ChartTuneContext);
  const scrollRef = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const pinchRef = useRef(false);
  /** 今の見え方（描き直しを待たずに続けて広げる・縮める） */
  const live = useRef<BarsLook | null>(null);
  /** 本人が最後に決めた見え方と、その足の並び。大きさが変わったらここから計算し直す（幅の上限で切られても、戻せば元のまま） */
  const origin = useRef<{ readonly look: BarsLook; readonly data: BarsData } | null>(null);
  /** 時間足を替える前の、引き継ぐもの（keptAfter）とそのときの見える幅 */
  const keep = useRef<{ id?: string; view: KeptView; viewW: number } | null>(null);
  const ids = barsIds(p.prefix ?? 'answer');
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (full) return () => tune?.close();
  }, [full, tune]);
  /** 全画面との行き来のときに見せていた図（できた動きをもう一度見せない） */
  const settled = useRef<BarsData | null>(null);

  const place = (next: BarsLook) => {
    live.current = next;
    setAt(next.at);
  };
  /** 今の足の並びでの見え方として覚える */
  const settle = (next: BarsLook) => {
    const d = look.current.data;
    if (d) origin.current = { look: next, data: d };
    place(next);
  };
  /** 描き始め・［戻す］ */
  const start = (first: BarsZoom, kept: KeptView | null, viewW: number) =>
    settle({ viewW, kept, shown: first, at: first });
  /** 本人が動かした */
  const show = (next: BarsZoom) => {
    if (live.current) settle({ ...live.current, at: next });
  };
  /** 基準の時刻（見えていれば最初のエントリー、無ければ窓の中央の足）と窓の中の位置 */
  const anchorOf = ({ at: z, viewW }: BarsLook, bars: BarsData['bars']) => {
    const x = (entryIndex + 0.5) * z.pitch - z.scroll;
    const seen = x >= 0 && x <= viewW;
    const i = seen ? entryIndex : barAtX(z.scroll + viewW / 2, bars.length, z.pitch);
    const entry = seen && chart ? firstEntryTime(chart.facts) : undefined;
    return { time: entry ?? (bars[i]?.time as number), x: (i + 0.5) * z.pitch - z.scroll };
  };
  /** 測り・指の糊が読む今の値（描き直しのたびに替わる） */
  const look = useRef({ n, startAt, data, id: p.tradeId, anchorOf });
  look.current = { n, startAt, data, id: p.tradeId, anchorOf };
  /** 入れ物の大きさを測り、見え方を合わせる（初めて描く・大きさが変わった） */
  const measure = () => {
    const el = scrollRef.current;
    const now = look.current;
    if (!now.data || !el || el.clientWidth <= 0) return;
    const viewW = viewWidthOf(el.clientWidth);
    setWidth(el.clientWidth);
    // 高さは入れ物の中身の高さ（広い形は CSS の --bars-h = 280px。横のスクロールバーの分を除く = 時刻の帯が隠れない）
    setHeight(el.clientHeight);
    const { bars, timeframe } = now.data;
    const indexOf = (time: number) => barIndexAt(bars, timeframe, time);
    if (origin.current?.data === now.data) {
      if (live.current?.viewW === viewW) return;
      const from = origin.current.look;
      const at = now.anchorOf(from, bars);
      place(refit(from, viewW, now.n, { at, indexOf, start: now.startAt }));
      return;
    }
    const before = keep.current?.id === now.id ? keep.current : null;
    // 時間足を替えている間に大きさも変わった（作っている間に全画面を閉じた）なら、その比で
    const kept = before ? scaleKept(before.view, viewW / before.viewW) : null;
    const index = kept ? indexOf(kept.time) : null;
    if (kept && index !== null) start(carriedView(kept, index, now.n, viewW), kept, viewW);
    else start(now.startAt(viewW), null, viewW);
  };

  // 開いている間は、端末を回しても画面の作り（1 列 ⇄ 分割）を替えないよう殻に知らせる
  const tellFull = useContext(ChartFullContext);
  useEffect(() => {
    if (!full) return;
    tellFull?.(true);
    return () => tellFull?.(false);
  }, [full, tellFull]);
  // 開いている間に読めなくなったら、閉じたときに戻るボタンが無い: 題へ（#447 レビュー N5）
  const wasFull = useRef(false);
  useLayoutEffect(() => {
    if (wasFull.current && !full && !document.getElementById(ids.full))
      document.getElementById(ids.title)?.focus({ preventScroll: true });
    wasFull.current = full;
  }, [full]);
  // 別の取引に替わったら全画面を閉じる
  useEffect(() => setFull(false), [p.tradeId]);

  useLayoutEffect(() => {
    if (!data) {
      live.current = null;
      setAt(null);
      return;
    }
    measure();
    return () => {
      // 替わる前の見え方を覚える（次の時間足の足が届いたら同じ所へ）
      const now = live.current;
      if (!now) return;
      keep.current = {
        ...(p.tradeId === undefined ? {} : { id: p.tradeId }),
        view: keptAfter(now.kept, now.shown, now.at, anchorOf(now, data.bars)),
        viewW: now.viewW,
      };
    };
  }, [data, p.tradeId, full]);
  // 描いた幅に合わせてから位置を入れる（縮めた・広げた後の中身の幅で切られない）
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && at && Math.abs(el.scrollLeft - at.scroll) > 0.01) el.scrollLeft = at.scroll;
  }, [at, data, full]);
  // 大きさの変わり（窓・向き・全画面の行の折り返し）
  useEffect(() => {
    const el = scrollRef.current;
    if (!data || !el) return;
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [data, full]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!data || !el) return;
    return attachZoom(el, {
      now: () =>
        live.current ? { at: live.current.at, viewW: live.current.viewW, n: look.current.n } : null,
      apply: show,
      pinching: (on) => {
        pinchRef.current = on;
        setPinching(on);
      },
    });
  }, [data, full]);
  const viewOnly = p.mode === 'view';
  const pin = (c: BarsCross | null) => {
    setCross(c);
    setHover(c ? c.index : null);
    setPinned(c !== null);
  };
  // 長押しの十字線（#492・C152・C164）: どの画面も同じ。離しても残り、
  // LC を選ぶ画面は離すたびに価格を LC に・見るだけは足を読むだけ。描き直しのたびに替わる値は ref から読む
  const hold = useRef<{
    readonly on: boolean;
    readonly cross: BarsCross | null;
    readonly input: (i: BarsInput) => void;
  }>({ on: false, cross: null, input: () => {} });
  hold.current = {
    on: p.disabled !== true,
    cross: pinned ? cross : null,
    input: p.onInput,
  };
  useEffect(() => {
    const el = scrollRef.current;
    if (!data || !el) return;
    return attachHold(el, {
      at: (x, y) => (hold.current.on && geo.current ? crossAt(geo.current, x, y) : null),
      now: () => {
        const c = hold.current.cross;
        return c && geo.current ? { cross: c, ...crossSpot(geo.current, c) } : null;
      },
      show: pin,
      pick: (c) => hold.current.input(crossInput(c, viewOnly)),
      clear: () => {
        pin(null);
        hold.current.input({ type: 'clear' });
      },
    });
  }, [data, full, viewOnly]);
  // 別の足の並び（時間足の切り替え・別の取引）では、残した十字線の番号が別の足になるので消す
  useEffect(() => pin(null), [data]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const zoom = (op: ZoomOp) => {
    const el = scrollRef.current;
    if (!el || !live.current) return;
    const { at: z, viewW } = live.current;
    if (op === 'reset') {
      start(startAt(viewW), null, viewW);
      return;
    }
    const x = zoomAnchor(z, viewW, [p.ui.selected, chart ? entryIndex : null]);
    show(zoomAt(z, op === 'in' ? z.pitch * ZOOM_STEP : z.pitch / ZOOM_STEP, x, n, viewW));
  };

  /** 取引の所へ戻す（足の幅はそのまま。イン 〜 決済の真ん中を窓の中央へ） */
  const back = (byKey: boolean) => {
    const el = scrollRef.current;
    if (!el || !live.current) return;
    const { at: z, viewW } = live.current;
    const mid = (entryIndex + (exitIndex ?? entryIndex)) / 2;
    const fits = Math.abs((exitIndex ?? entryIndex) - entryIndex) * z.pitch < viewW * 0.8;
    show({
      pitch: z.pitch,
      scroll: scrollForBar(fits ? mid : entryIndex, viewW / 2, n, viewW, z.pitch),
    });
    // ボタンは消えるので、キーで押したときは図へ
    if (byKey) el.focus({ preventScroll: true });
  };

  const w = width > 0 ? width : DEFAULT_WIDTH;
  const first = startAt(viewWidthOf(w));
  const toggle = (on: boolean) => {
    settled.current = data;
    // 残した十字線と一緒に、その足の印も外す（C164）
    if (pinned) p.onInput({ type: 'clear' });
    pin(null);
    setFull(on);
  };
  const view: BarsChartViewProps = {
    ...p,
    ind,
    pnlPane: pnlPaneNow,
    settled: data !== null && settled.current === data,
    scroll: at?.scroll ?? first.scroll,
    pitch: at?.pitch ?? first.pitch,
    pinching,
    zoomOpen,
    onZoomOpen: setZoomOpen,
    onZoom: zoom,
    onBack: back,
    width,
    height,
    hover,
    onHover: setHover,
    cross,
    pinned,
    onCross: (c) => {
      setCross(c);
      setPinned(false);
    },
    geo,
    scrollRef,
    onInput: (input) => {
      if (input.type === 'key') pin(null);
      p.onInput(input);
      // キー（← →）で選ぶ足が替わるときは、その足が見える所までだけ動かす（押した足はもう見えている）
      const el = scrollRef.current;
      if (!el || n === 0) return;
      const start = p.ui.selected ?? entryIndex;
      const next =
        input.type === 'key' && input.key !== 'Enter' ? stepSelection(start, input.key, n) : null;
      if (next === null) return;
      const pitch = live.current?.at.pitch ?? startPitch(viewWidthOf(el.clientWidth));
      const to = scrollToShow(next, el.scrollLeft, viewWidthOf(el.clientWidth), pitch);
      if (to !== el.scrollLeft) el.scrollLeft = to;
    },
    onScroll: () => {
      // ピンチの間は自分で位置を決めている
      if (frame.current || pinchRef.current) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        const el = scrollRef.current;
        const now = live.current;
        // 大きさが変わった直後の、ブラウザが寄せた位置の知らせは見ない（measure が決める）
        if (!el || !now || pinchRef.current || viewWidthOf(el.clientWidth) !== now.viewW) return;
        const z = now.at;
        // 自分で入れた位置の知らせ（端数の丸め）では描き直さない
        if (Math.abs(el.scrollLeft - z.scroll) > 1) show({ pitch: z.pitch, scroll: el.scrollLeft });
      });
    },
  };
  /** 指標の設定のシートを開く。閉じたら戻る先（開いた要素）にするため、先に押したボタンへフォーカスを移す */
  const openTune =
    settings && tune
      ? (from: string) => () => {
          document.getElementById(from)?.focus();
          tune.open(ids.tuneSheet, hasPnlPane(p.pnl ?? null));
        }
      : null;
  return (
    <>
      <BarsChartView
        {...view}
        full={full}
        {...(openTune ? { onTuneHere: openTune(ids.tuneHere) } : {})}
        onFull={() => {
          // Safari は押したボタンにフォーカスを移さない: 閉じたら戻る先（開いた要素）にする
          document.getElementById(ids.full)?.focus();
          toggle(true);
        }}
      />
      <Sheet
        id={ids.fullSheet}
        kind="chart"
        open={full}
        // 題の長い取引（C143）は、何の値動きかを先に見せる（長い名前は後ろから切れる）
        title={p.title ? [p.title, p.name].filter(Boolean).join(' · ') : (p.name ?? BARS_TITLE)}
        titleSpoken={p.name && !p.title ? ` の${BARS_TITLE}` : undefined}
        onDismiss={() => toggle(false)}
      >
        {full ? (
          <BarsFullView {...view} {...(openTune ? { onTune: openTune(ids.tune) } : {})} />
        ) : null}
      </Sheet>
    </>
  );
}

/**
 * 画面の hook の層: 足の要約のある取引を開いたときだけ足を読み（bars-controller.ts。読むかは barsLoadTarget）、選ぶ足と読み上げを
 * 記憶に持つ。押した値は onLc（LC の欄を書き換える操作）へ。onLc が無い = 見るだけ（取引の詳細。#387）。要約の無い取引は null
 * （部品ごと出さない）。facts = 描く事実（答え・編集 = 今の下書きの draftFacts、詳細 = 保存した記録の storedFacts）
 */
export function useBarsChart(
  trade: StoredTrade | null,
  facts: DraftFacts,
  deps: {
    readonly api: ApiFn;
    readonly onLc?: (action: DraftAction) => void;
    readonly prefix: BarsPrefix;
    /** どの取引か（全画面の題。#446） */
    readonly name?: string;
    /** 物差しの帯（#415 R5。barsBandsOf。無ければ帯なし） */
    readonly bands?: BarsBands | null;
    /** 保有中の含み損益（#445。openPnlStart の形。見せない画面・取引は null）。計算し直すのは trade の updatedAt が替わったとき */
    readonly pnl?: OpenPnlView | null;
  },
): Omit<BarsChartProps, 'disabled'> | null {
  const { api, onLc, prefix, name, bands = null } = deps;
  const request = useMemo(() => createRequest(api), [api]);
  const controller = useMemo(() => createBarsController({ request }), [request]);
  const [load, setLoad] = useState<BarsState>(controller.getState());
  useEffect(() => {
    const off = controller.subscribe(setLoad);
    return () => {
      off();
      controller.dispose();
    };
  }, [controller]);
  const summary = parseBarsSummary(trade);
  const target = barsLoadTarget(trade);
  const tradeId = trade?.id ?? null;
  useEffect(() => {
    if (target !== null) void controller.load(target);
  }, [controller, target]);

  // 取れる時間足が残っていれば、消えていくものを裏で保存しておく（#507）
  const charts = useContext(ChartQueueContext);
  const states = load.phase === 'ready' && load.id === tradeId ? load.switcher?.states : null;
  const fetchable = states ? Object.values(states).some((s) => s.state === 'ready') : false;
  useEffect(() => {
    if (fetchable && tradeId !== null) charts?.keep(tradeId);
  }, [charts, fetchable, tradeId]);

  const [ui, setUi] = useState<BarsUi>(BARS_UI_START);
  // 別の取引を開いた: 選ぶ足を初めに戻す（スクロールは BarsChart が読んだ足ごとに寄せ直す）
  // 時間足を替えたときも（番号は足の並びの中の位置なので、ほかの時間足では別の時刻になる）。入れた LC は変えない（#441）
  const shownFrame = load.phase === 'ready' ? load.data.timeframe : null;
  useEffect(() => {
    setUi(BARS_UI_START);
  }, [tradeId, shownFrame]);

  const current =
    load.phase !== 'idle' && load.id === tradeId ? load : ({ phase: 'idle' } as const);
  // 指標の設定（#446）: 読んでいる間は足だけを先に描かない（後から段が増えて下が動かない）
  const { controller: chartSettings, state: chart } = useChartSettings(summary !== null);
  const settings = chart?.settings ?? null;
  const derivative = derivativeOf(trade);
  const drawable = barsViewOf(summary, current, facts, derivative);
  const view: BarsView | null =
    drawable?.kind === 'chart' && chart?.pending
      ? { kind: 'loading', frame: drawable.frame }
      : drawable;
  const pnl = useOpenPnl(controller, request, current, deps.pnl ?? null, trade, derivative);
  // 要約の無かった取引に、画面を開いている間に要約が付いた = ここでできた（押した・裏で作った・読み直した。#431）
  const without = useRef<string | null>(null);
  if (tradeId !== null && summary === null) without.current = tradeId;
  else if (tradeId !== null && without.current !== tradeId) without.current = null;
  const arriving = summary !== null && without.current === tradeId;
  const drawn = arriving && view?.kind === 'chart';
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    setArrived(drawn);
    if (!drawn) return;
    const t = setTimeout(() => setArrived(false), BARS_ARRIVED_MS);
    return () => clearTimeout(t);
  }, [drawn, tradeId]);
  if (view === null) return null;
  const shape = chartShape(settings, pnl);
  // 描けたら足の値で決まる種類で言う（IV の足。#484）
  const title = barsTitle(view.kind === 'chart' ? (view.derivative ?? null) : derivative);
  const { mode, bands: shownBands } = barsLook(view, derivative, onLc !== undefined, bands);
  return {
    view,
    ...(title ? { title } : {}),
    mode,
    prefix,
    ui,
    bands: shownBands,
    ...(name ? { name } : {}),
    ...(settings ? { settings } : {}),
    ...(shape ? { shape } : {}),
    pnl,
    pnlHidden: settings?.show.pnl === false,
    // 設定の画面を離れた後に保存の失敗が分かったときも、図で知らせる（押す・動かすと消える）
    chartNote: chart?.phase === 'ready' && chart.error !== null ? CHART_NOT_SAVED : null,
    ...(tradeId === null ? {} : { tradeId }),
    switcher: current.phase === 'ready' ? (current.switcher ?? null) : null,
    onFrame: (tf) => void controller.pick(tf),
    ...(arriving ? { arriving, arrived } : {}),
    onInput: (input) => {
      if (view.kind !== 'chart') return;
      if (input.type !== 'focus') {
        controller.dismissNote();
        chartSettings?.dismissError();
      }
      const r = barsStep(ui, input, view, { pick: mode === 'pick' });
      setUi(r.ui);
      if (r.action) onLc?.(r.action);
    },
  };
}

/**
 * 保有中の含み損益（#445・C138）: 初めの足を読めたら、決済まで届くいちばん短い時間足を 1 回だけ読み（bars-controller.ts の finest）、
 * 最大を計算する（オプションのポジションは気配を 1 回だけ読む = option-prices.ts）。同じ取引を見ている間は計算し直さない = 時間足を切り替えても変わらない
 */
function useOpenPnl(
  controller: BarsController,
  request: RequestFn,
  load: BarsState,
  start: OpenPnlView | null,
  trade: StoredTrade | null,
  derivative: Derivative | null,
): OpenPnlView | null {
  const key = trade && start?.phase === 'wait' ? `${trade.id}@${trade.updatedAt}` : null;
  const [done, setDone] = useState<{ readonly key: string; readonly view: OpenPnlView } | null>(
    null,
  );
  // 4 時間足を作っている間は待つ（同じ取引の 2 つの取得を同時に頼まない）
  const ready = load.phase === 'ready' && !load.switcher?.busy;
  const asked = useRef<string | null>(null);
  // 取引が替わった・足を読み直した後は、もう一度計算する
  if (asked.current !== key || load.phase !== 'ready') asked.current = null;
  useEffect(() => {
    if (key === null || !ready || asked.current === key || start?.phase !== 'wait') return;
    if (start.position !== undefined) return;
    asked.current = key;
    const entry = start.trade.entries[0]?.time as number;
    void controller.finest({ entry, exit: start.trade.exit.time }).then((got) => {
      const view = got && openPnlDone(start, got, derivative);
      if (view && asked.current === key) setDone({ key, view });
    });
  }, [controller, key, ready]);
  // オプションのポジション: 足ごとの気配を 1 回だけ読む。取引が替わったら止める
  const loaded = load.phase === 'ready';
  const finished = done?.key === key;
  useEffect(() => {
    if (key === null || !loaded || finished || !trade) return;
    if (start?.phase !== 'wait' || start.position === undefined) return;
    const ctl = new AbortController();
    void readOptionPrices(request, trade.id, ctl).then((got) => {
      if (got !== null && !ctl.signal.aborted)
        setDone({ key, view: openPnlFromQuotes(start, got) });
    });
    return () => ctl.abort();
  }, [request, key, loaded, finished]);
  return done !== null && done.key === key ? done.view : start;
}
