// 足のデータから描いたチャート（振り返り待ちの答えの画面の LC の枠の後ろ。#386・設計書 C112。取引の詳細 = 見るだけ・
// 編集の計画の見出しの後 = 押して LC。#387・C113）。ローソク足・エントリーと決済の印・
// LC の横線・価格と時刻の目盛り。横に動くのはチャートの入れ物の中だけ（ブラウザの横スクロールに任せる。押すは click = 払った後には
// 発火しない）。足を押す・← → で選んで Enter / Space で、その足の安値 / 高値を LC の欄に入れる（手で打ったのと同じ道）。
// スクショのチャートの 2 枠とは別の見出し「足のデータから描いたチャート」と添え（時間足 · 記号 · 出どころ）で分ける（R2）。
// 描くのは見えている足 ± 20 本だけ。位置は SVG の属性だけで決める（style 属性を使わない = CSP）。
// BarsChartView は hook を持たない。足の読み込み・選ぶ足・読み上げは useBarsChart（画面の hook の層。足の本体は bars-controller.ts の
// 記憶の中だけ）、スクロールの位置と入れ物の幅は BarsChart（この部品の中だけ = 払う間に答えの画面の全体を描き直さない）が持つ。
// mode = 'view'（取引の詳細）: 押せることの 1 行・‹ › を出さず、押す・← → は足を選んで図の中の左上に時刻と OHLC（LC に入れない）、
// Enter / Space は扱わない。id は画面ごとの接頭辞（barsIds。分割で一覧と詳細が並んでも重ならない）。
// 押す・指す前後で高さを変えない（#415・C123）: 読み出しは見出しの行ではなく図の枠の中の左上に重ね、見出しの行は題・時間足・出どころのまま。
// 押せる 1 行は文の 2 行分の高さを持つ（‹ › の有無で高さが変わらない）
// 物差しの帯（#415 R5・C123）: 判定のカードが LC の物差しを出している取引だけ、計画（決めた LC〜イン）と越えた（決めた LC〜決済）の
// 価格の帯を保有の区間に、足・印・LC の線の下に重ねる（押せない・読み上げない。帯を出すかは画面の hook の層が barsBandsOf で決める）
import '../styles/bars.css';
import type { JSX, RefObject } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { StoredTrade } from '../../../core/record';
import {
  AXIS_TAG_HALF,
  AXIS_W,
  axisBandX,
  axisTagWidth,
  BAR_BODY,
  BAR_PITCH,
  BARS_ARRIVED,
  BARS_ARRIVED_MS,
  BARS_ARRIVED_SHORT,
  BARS_LOADING,
  BARS_NEXT_LABEL,
  BARS_PREV_LABEL,
  BARS_SOURCE_LABEL,
  BARS_SURFACE_LABEL,
  BARS_TITLE,
  BARS_UI_START,
  BARS_VIEW_SURFACE_LABEL,
  type BarsBands,
  type BarsInput,
  type BarsUi,
  type BarsView,
  bandClass,
  bandGeometry,
  barAtX,
  barsHint,
  barsLoadTarget,
  barsReadout,
  barsSourceBody,
  barsStartScroll,
  barsStep,
  barsViewOf,
  barTimeLabel,
  CHART_H,
  clampTagX,
  DRAW_MARGIN,
  type DraftFacts,
  firstEntryTime,
  lcPlacement,
  MARK_TAG,
  MARK_TRI_H,
  MARK_TRI_W,
  markGlyphDir,
  markPricesIn,
  PLOT_TOP,
  parseBarsSummary,
  pickBottomOf,
  plotHOf,
  plotWidthOf,
  priceScale,
  priceTicks,
  scrollToShow,
  shownPriceTicks,
  shownTimeTicks,
  spanX,
  stackTagYs,
  stepSelection,
  TAG_TICK,
  viewWidthOf,
  visibleRange,
  withTopRoom,
  yOf,
} from '../lib/bars-chart';
import { type BarsState, createBarsController } from '../lib/bars-controller';
import { BARS_REQUEST_TEXT } from '../lib/bars-request';
import { formatPlain } from '../lib/format';
import type { DraftAction } from '../lib/record-form';
import { type ApiFn, createRequest } from '../lib/request';
import { IconButton } from './Button';
import { Icon } from './Icon';
import { InfoTip } from './InfoTip';
import { CandleShadow, WaitDots, WaitSpin } from './Waiting';

/** 置く画面（id の接頭辞。#387） */
export type BarsPrefix = 'answer' | 'detail' | 'edit';

/** 画面ごとの id（`answer-bars`・`detail-bars`・`edit-bars` と、その見出し・押す面・状態の文・‹ ›） */
export function barsIds(prefix: BarsPrefix) {
  const base = `${prefix}-bars`;
  return {
    section: base,
    title: `${base}-title`,
    surface: `${base}-surface`,
    status: `${base}-status`,
    prev: `${base}-prev`,
    next: `${base}-next`,
  } as const;
}

const ANSWER_IDS = barsIds('answer');
export const BARS_SECTION_ID = ANSWER_IDS.section;
export const BARS_TITLE_ID = ANSWER_IDS.title;
export const BARS_SURFACE_ID = ANSWER_IDS.surface;
export const BARS_STATUS_ID = ANSWER_IDS.status;
export const BARS_PREV_ID = ANSWER_IDS.prev;
export const BARS_NEXT_ID = ANSWER_IDS.next;

/** 測る前の入れ物の幅（px。幅 360 の窓の中身の幅に近い値） */
const DEFAULT_WIDTH = 320;

export interface BarsChartViewProps {
  readonly view: BarsView;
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
  /** マウスで指している足（十字線と図の中の読み出し。無ければ null） */
  readonly hover?: number | null;
  /** 物差しの帯（#415 R5。判定のカードが物差しを出していなければ null / 省く） */
  readonly bands?: BarsBands | null;
  /** この画面を開いている間にできたチャート（#431）: 読む間は作っている間と同じ形・描いたら左から右へ現れる */
  readonly arriving?: boolean;
  /** できた知らせを出している間（見出しの行の右端の 1 語と読み上げ） */
  readonly arrived?: boolean;
  /** 保存中（押せない） */
  readonly disabled?: boolean;
  readonly scrollRef?: RefObject<HTMLDivElement>;
  readonly onInput: (input: BarsInput) => void;
  readonly onScroll?: (left: number) => void;
  readonly onHover?: (index: number | null) => void;
}

const KEYS: Readonly<Record<string, 'ArrowLeft' | 'ArrowRight' | 'Enter'>> = {
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Enter: 'Enter',
  ' ': 'Enter',
};

/** 当時の足のチャート（hook を持たない） */
export function BarsChartView(p: BarsChartViewProps) {
  const v = p.view;
  const ids = barsIds(p.prefix ?? 'answer');
  const viewOnly = p.mode === 'view';
  const [tf, ...meta] = v.sub;
  const chart = v.kind === 'chart' ? v : null;
  const sourceBody = chart ? barsSourceBody(chart.data) : null;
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
  // 押した後（選んだ足があり、読み上げの文がある）は ‹ › で隣の足へ（端では同じ足のまま。押せなくはしない = 理由の要る disabled を作らない）
  const picked = chart !== null && sel !== null && p.ui.announce !== '';
  return (
    <section
      class={`bars ${viewOnly ? 'bars--view' : 'bars--pick'}${p.arriving ? ' bars--arriving' : ''}`}
      id={ids.section}
      aria-labelledby={ids.title}
    >
      {/* 見出しの行は図のカードの中の上端（ほかの部分と同じ組み）。押せることの 1 行もカードの中の下端（待ちの間は同じ場所に待ちの文。#431） */}
      <div class="bars__card">
        <div class="bars__head">
          <h2 class="bars__title" id={ids.title} tabIndex={-1}>
            {BARS_TITLE}
          </h2>
          {tf ? <span class="bars__tf">{tf}</span> : null}
          {/* 公開の相場データ（別の市場の値）で描いたチャートだけ、値の出どころを「i」で（#431） */}
          {sourceBody ? (
            <InfoTip
              label={BARS_SOURCE_LABEL}
              body={sourceBody}
              id={`info-${ids.section}-source`}
            />
          ) : null}
          {v.kind === 'loading' && p.arriving ? <WaitSpin /> : null}
          {/* できた知らせは回る印のあった所に。数秒で出どころに替わる（読み上げは下の role="status"） */}
          {chart && p.arrived ? (
            <span class="bars__arrived" aria-hidden="true">
              <Icon name="check" />
              {BARS_ARRIVED_SHORT}
            </span>
          ) : meta.length > 0 ? (
            <p class="bars__sub">
              {meta.map((s, i) => (
                // 添えの並びは固定（記号と出どころが同じ文字でも key が重ならない）
                <span key={i} class="bars__subpart">
                  {i > 0 ? ' · ' : ''}
                  {s}
                </span>
              ))}
            </p>
          ) : null}
        </div>
        {v.kind === 'loading' ? (
          <div class="bars__frame bars__frame--wait" aria-busy="true">
            <CandleShadow look="moving" />
            <div class="bars__waitbody">
              <p class="bars__loading" role="status">
                {p.arriving ? BARS_REQUEST_TEXT.making : BARS_LOADING}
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
            readout={hoverBar && hover !== null ? barsReadout(hoverBar, label(hover)) : null}
          />
        )}
        {chart && !viewOnly ? (
          <div class="bars__pickrow">
            {/* 押す前は文を左の端からそろえる。押した後に ‹ › が並んでも行の高さは変えない（CSS の .bars__hint の 2 行分の高さ。#415） */}
            {picked ? (
              <IconButton
                id={ids.prev}
                icon="back"
                label={BARS_PREV_LABEL}
                class="bars__nudge"
                disabled={p.disabled}
                onClick={() => p.onInput({ type: 'nudge', dir: -1 })}
              />
            ) : null}
            <p class="field__hint bars__hint" id={ids.status} role="status">
              {p.ui.announce !== '' ? p.ui.announce : barsHint(chart.facts)}
            </p>
            {picked ? (
              <IconButton
                id={ids.next}
                icon="chevron"
                label={BARS_NEXT_LABEL}
                class="bars__nudge"
                disabled={p.disabled}
                onClick={() => p.onInput({ type: 'nudge', dir: 1 })}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      {p.arriving ? (
        <p class="sr-only" role="status">
          {p.arrived && chart ? BARS_ARRIVED : ''}
        </p>
      ) : null}
      {chart && viewOnly ? (
        <p class="sr-only" id={ids.status} role="status">
          {p.ui.announce}
        </p>
      ) : null}
    </section>
  );
}

function BarsSurface(
  p: BarsChartViewProps & {
    readonly view: Extract<BarsView, { kind: 'chart' }>;
    /** 図の中の左上に重ねる読み出し「時刻 O H L C」（無ければ null） */
    readonly readout: string | null;
  },
) {
  const { data, model, facts } = p.view;
  const bars = data.bars;
  const n = bars.length;
  const width = p.width > 0 ? p.width : DEFAULT_WIDTH;
  const chartH = p.height !== undefined && p.height > 0 ? p.height : CHART_H;
  const plotH = plotHOf(chartH);
  const baseY = pickBottomOf(plotH);
  const timeY = baseY + (chartH - baseY) / 2;
  const viewW = viewWidthOf(width);
  const range = visibleRange(p.scroll, viewW, n);
  // 見えている印の価格は値幅に含める（印が図の外に出ない）。上の端は TOP_ROOM px 空ける（読み出しの帯。#415）
  const scale = withTopRoom(priceScale(bars, range, markPricesIn(model, range)), plotH);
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
    baseY - AXIS_TAG_HALF,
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
  const ticks = shownPriceTicks(priceTicks(scale.min, scale.max), y, tagYs);
  const gridTicks = priceTicks(scale.min, scale.max);
  const cx = (i: number) => i * BAR_PITCH + BAR_PITCH / 2;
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
          x={cx(i) - BAR_BODY / 2}
          y={top}
          width={BAR_BODY}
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
        x={spanX(holdFrom, model.exit.index).x}
        y={PLOT_TOP}
        width={spanX(holdFrom, model.exit.index).width}
        height={baseY - PLOT_TOP}
      />
    ) : null;
  // 物差しの帯（#415 R5）: 保有の面の上・選んだ足の柱・十字線・印・足の下に面と辺、足の上に札「−1R」/「1.2R 超え」と越えた足の印。
  // 横は保有の区間（越えた帯は LC を初めて越えた足から）、縦は価格の区間を図の中で切る
  const tier = p.bands?.tier ?? 'neutral';
  const bandShapes = (p.bands?.items ?? [])
    .map((b) => ({ b, g: bandGeometry(b, model, bars, y, PLOT_TOP, baseY) }))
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
      <text
        class={`bars__bandtag bars__bandtag--${b.kind} num`}
        data-band-tag={b.kind}
        x={g.label.x}
        y={g.label.y}
        dy="0.35em"
      >
        {g.label.text}
      </text>
      {g.mark ? (
        <line
          class={bandClass('over', tier).replaceAll('bars__band', 'bars__bandmark')}
          data-band-mark={Math.round((g.mark.x - BAR_PITCH / 2) / BAR_PITCH)}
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
  const markGlyphs = marks.map(({ kind, m }, k) => {
    if (m.price === undefined) return null;
    const x = cx(m.index);
    const py = y(m.price);
    const dir = markGlyphDir(kind, facts.side);
    // 三角は幅 MARK_TRI_W・高さ MARK_TRI_H（#415）。先は価格から 2px 離す
    const tip = dir === 'up' ? py + 2 : py - 2;
    const base = dir === 'up' ? tip + MARK_TRI_H : tip - MARK_TRI_H;
    const half = MARK_TRI_W / 2;
    return (
      <g key={`g-${kind}-${k}`} class={`bars__mark bars__mark--${kind}`}>
        <line class="bars__mtick" x1={x - BAR_PITCH} x2={x + BAR_PITCH} y1={py} y2={py} />
        <path
          class="bars__tri"
          d={`M${x} ${tip}L${x + half} ${base}H${x - half}Z`}
          data-mark={kind}
          data-index={m.index}
          data-price={m.price}
          data-dir={dir}
        />
      </g>
    );
  });
  const markTags = marks.map(({ kind, m }, k) => {
    const text = MARK_TAG[kind];
    const w = axisTagWidth(text) + 4;
    return (
      <g key={`t-${kind}-${k}`} class={`bars__mtag bars__mtag--${kind}`}>
        <rect
          class="bars__mtagbg"
          x={clampTagX(cx(m.index), w / 2, p.scroll, bandX) - w / 2}
          y={timeY - AXIS_TAG_HALF}
          width={w}
          height={AXIS_TAG_HALF * 2}
          rx={4}
        />
        <text
          class="bars__mtagtext"
          x={clampTagX(cx(m.index), w / 2, p.scroll, bandX)}
          y={timeY}
          dy="0.35em"
          text-anchor="middle"
        >
          {text}
        </text>
      </g>
    );
  });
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
  const sel = p.ui.selected;
  const hover = p.hover ?? null;
  const ids = barsIds(p.prefix ?? 'answer');
  const viewOnly = p.mode === 'view';
  return (
    <div class="bars__frame">
      {p.readout !== null ? <p class="bars__readout num">{p.readout}</p> : null}
      {/* biome-ignore lint/a11y/useSemanticElements: 欄の束（fieldset）ではなく、足を選ぶ 1 つの押す面の名前づけ */}
      <div
        class="bars__scroll"
        id={ids.surface}
        {...(p.scrollRef ? { ref: p.scrollRef } : {})}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 足を ← → で選び Enter で LC に入れる押す面（R5。取引の詳細の見るだけは ← → で選んで読むだけ）
        tabIndex={0}
        role="group"
        aria-label={viewOnly ? BARS_VIEW_SURFACE_LABEL : BARS_SURFACE_LABEL}
        aria-describedby={ids.status}
        aria-disabled={p.disabled === true ? 'true' : undefined}
        data-count={n}
        onFocus={() => p.onInput({ type: 'focus' })}
        onScroll={(ev) => p.onScroll?.(ev.currentTarget.scrollLeft)}
        onPointerMove={(ev) => {
          if (ev.pointerType !== 'mouse' || !p.onHover) return;
          const el = ev.currentTarget;
          const box = el.getBoundingClientRect();
          const at = ev.clientX - box.left;
          p.onHover(
            at < 0 || at > bandX || ev.clientY - box.top > baseY
              ? null
              : barAtX(at + el.scrollLeft, n),
          );
        }}
        onPointerLeave={() => p.onHover?.(null)}
        onClick={(ev) => {
          if (p.disabled) return;
          const el = ev.currentTarget;
          const box = el.getBoundingClientRect();
          const at = ev.clientX - box.left;
          // 右の価格の目盛りの帯の下の足は見えないので押さない。下の時刻の目盛りの帯も押さない（目盛りを読む指で LC を変えない）
          if (at < 0 || at > bandX) return;
          if (ev.clientY - box.top > baseY) return;
          p.onInput({ type: 'pick', index: barAtX(at + el.scrollLeft, n) });
        }}
        onKeyDown={(ev) => {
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
          width={plotWidthOf(n) + AXIS_W}
          height={chartH}
          aria-hidden="true"
          focusable="false"
        >
          {gridTicks.map((t) => (
            <line
              key={t}
              class="bars__grid"
              x1={0}
              x2={plotWidthOf(n) + AXIS_W}
              y1={y(t)}
              y2={y(t)}
            />
          ))}
          {holdFace}
          {bandFaces}
          {sel !== null && sel >= 0 && sel < n ? (
            <rect
              class="bars__sel"
              data-selected={sel}
              x={sel * BAR_PITCH}
              y={0}
              width={BAR_PITCH}
              height={baseY}
            />
          ) : null}
          {hover !== null && hover >= 0 && hover < n ? (
            <line
              class="bars__cross"
              data-hover={hover}
              x1={cx(hover)}
              x2={cx(hover)}
              y1={0}
              y2={baseY}
            />
          ) : null}
          {markLines}
          {items}
          {markGlyphs}
          {bandTags}
          {shownTimeTicks(
            range,
            p.scroll,
            bandX,
            marks.map(({ m }) => m.index),
          ).map((i) => (
            <text
              key={i}
              class="bars__time num"
              x={cx(i)}
              y={timeY}
              dy="0.35em"
              text-anchor="middle"
            >
              {barTimeLabel((bars[i] as (typeof bars)[number]).time, data.timeframe, ref)}
            </text>
          ))}
          {markTags}
        </svg>
      </div>
      <svg class="bars__over" width={width} height={chartH} aria-hidden="true" focusable="false">
        {lcAt?.kind === 'line' ? (
          <line
            class="bars__lc"
            data-lc={model.lc ?? undefined}
            x1={0}
            x2={bandX}
            y1={lcAt.y}
            y2={lcAt.y}
          />
        ) : null}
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
            {formatPlain(t)}
          </text>
        ))}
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
      </svg>
      {/* できたときの現れ方（#431）: 作っている間と同じ所の影を左から右へ拭い、下の本物の足に替える（何も無いコマを作らない）。価格の
          目盛りと札は拭わずに薄く現れる（文字が途中で切れない） */}
      {p.arriving ? (
        <div class="bars__reveal" aria-hidden="true">
          <CandleShadow look="still" />
        </div>
      ) : null}
    </div>
  );
}

/** 画面の hook の層が渡すもの（スクロールの位置・幅は BarsChart の中で持つ） */
export type BarsChartProps = Pick<
  BarsChartViewProps,
  'view' | 'mode' | 'prefix' | 'ui' | 'disabled' | 'onInput' | 'bands' | 'arriving' | 'arrived'
>;

/**
 * スクロールの位置と入れ物の幅を持つ部品（払う間の描き直しはこの部品の中だけ・1 フレームに 1 回）。描き始めた（読み終えた・範囲の
 * 中に戻った・別の足を読んだ）ときだけ、初めの位置（barsStartScroll。押して LC = エントリーを左から 70% から決済 + 3 本が入るまで右へ・
 * 見るだけ = イン〜決済の区間）へ寄せる（描いている間にエントリーの時刻を範囲の中で
 * 直しても寄せ直さない = 本人が払って見ている位置を動かさない）。キー・‹ › で選ぶ足が替わるときは、その足が見える所までだけ動かす
 */
export function BarsChart(p: BarsChartProps) {
  const chart = p.view.kind === 'chart' ? p.view : null;
  const data = chart?.data ?? null;
  const n = data?.bars.length ?? 0;
  const entryIndex = chart?.model.entryIndex ?? 0;
  const exitIndex = chart?.model.exit?.index ?? null;
  // 初めの位置: LC を選ぶ画面はエントリーを左から 70%（崩れの足はイン前後）から、区間が収まれば決済 + 3 本が右端に入るまで右へ
  // （#415・C123）。見るだけはイン〜決済の区間（#387 のデザインレビュー）
  const startAt = (viewW: number) =>
    barsStartScroll(p.mode === 'view' ? 'view' : 'pick', entryIndex, exitIndex, n, viewW);
  const [scroll, setScroll] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const frame = useRef(0);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!data || !el) {
      setScroll(null);
      return;
    }
    const w = el.clientWidth;
    setWidth(w);
    // 高さは入れ物の中身の高さ（広い形は CSS の --bars-h = 280px。横のスクロールバーの分を除く = 時刻の帯が隠れない）
    setHeight(el.clientHeight);
    el.scrollLeft = startAt(viewWidthOf(w));
    setScroll(el.scrollLeft);
  }, [data]);
  useEffect(() => {
    if (!data) return;
    const onResize = () => {
      const el = scrollRef.current;
      if (!el) return;
      setWidth(el.clientWidth);
      setHeight(el.clientHeight);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [data]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const w = width > 0 ? width : DEFAULT_WIDTH;
  return (
    <BarsChartView
      {...p}
      scroll={scroll ?? startAt(viewWidthOf(w))}
      width={width}
      height={height}
      hover={hover}
      onHover={setHover}
      scrollRef={scrollRef}
      onInput={(input) => {
        p.onInput(input);
        // キー（← →）・‹ › で選ぶ足が替わるときは、その足が見える所までだけ動かす（押した足はもう見えている）
        const el = scrollRef.current;
        if (!el || n === 0) return;
        const start = p.ui.selected ?? entryIndex;
        const next =
          input.type === 'nudge'
            ? Math.min(n - 1, Math.max(0, start + input.dir))
            : input.type === 'key' && input.key !== 'Enter'
              ? stepSelection(start, input.key, n)
              : null;
        if (next === null) return;
        const to = scrollToShow(next, el.scrollLeft, viewWidthOf(el.clientWidth));
        if (to !== el.scrollLeft) el.scrollLeft = to;
      }}
      onScroll={() => {
        if (frame.current) return;
        frame.current = requestAnimationFrame(() => {
          frame.current = 0;
          const el = scrollRef.current;
          if (el) setScroll(el.scrollLeft);
        });
      }}
    />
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
    /** 物差しの帯（#415 R5。barsBandsOf。無ければ帯なし） */
    readonly bands?: BarsBands | null;
  },
): Omit<BarsChartProps, 'disabled'> | null {
  const { api, onLc, prefix, bands = null } = deps;
  const controller = useMemo(() => createBarsController({ request: createRequest(api) }), [api]);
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

  const [ui, setUi] = useState<BarsUi>(BARS_UI_START);
  // 別の取引を開いた: 選ぶ足を初めに戻す（スクロールは BarsChart が読んだ足ごとに寄せ直す）
  useEffect(() => {
    setUi(BARS_UI_START);
  }, [tradeId]);

  const current =
    load.phase !== 'idle' && load.id === tradeId ? load : ({ phase: 'idle' } as const);
  const view = barsViewOf(summary, current, facts);
  // 要約の無かった取引に、画面を開いている間に要約が付いた = ここでできた（押した・作成待ちの読み直し。#431）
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
  const mode = onLc ? 'pick' : 'view';
  return {
    view,
    mode,
    prefix,
    ui,
    bands,
    ...(arriving ? { arriving, arrived } : {}),
    onInput: (input) => {
      if (view.kind !== 'chart') return;
      const r = barsStep(ui, input, view, { pick: mode === 'pick' });
      setUi(r.ui);
      if (r.action) onLc?.(r.action);
    },
  };
}
