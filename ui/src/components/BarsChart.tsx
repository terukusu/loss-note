// 足のデータから描いたチャート（振り返り待ちの答えの画面の LC の枠の後ろ。#386・設計書 C112）。ローソク足・エントリーと決済の印・
// LC の横線・価格と時刻の目盛り。横に動くのはチャートの入れ物の中だけ（ブラウザの横スクロールに任せる。押すは click = 払った後には
// 発火しない）。足を押す・← → で選んで Enter / Space で、その足の安値 / 高値を LC の欄に入れる（手で打ったのと同じ道）。
// スクショのチャートの 2 枠とは別の見出し「足のデータから描いたチャート」と添え（時間足 · 記号 · 出どころ）で分ける（R2）。
// 描くのは見えている足 ± 20 本だけ。位置は SVG の属性だけで決める（style 属性を使わない = CSP）。
// BarsChartView は hook を持たない。足の読み込み・選ぶ足・読み上げは useBarsChart（画面の hook の層。足の本体は bars-controller.ts の
// 記憶の中だけ）、スクロールの位置と入れ物の幅は BarsChart（この部品の中だけ = 払う間に答えの画面の全体を描き直さない）が持つ
import '../styles/bars.css';
import type { JSX, RefObject } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  AXIS_TAG_HALF,
  AXIS_W,
  axisTagWidth,
  BAR_BODY,
  BAR_PITCH,
  BARS_LOADING,
  BARS_NEXT_LABEL,
  BARS_PREV_LABEL,
  BARS_SURFACE_LABEL,
  BARS_TITLE,
  BARS_UI_START,
  type BarsInput,
  type BarsUi,
  type BarsView,
  barAtX,
  barsHint,
  barsReadout,
  barsStep,
  barsViewOf,
  barTimeLabel,
  CHART_H,
  DRAW_MARGIN,
  draftFacts,
  firstEntryTime,
  initialScroll,
  lcPlacement,
  MARK_TAG,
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
  stepSelection,
  viewWidthOf,
  visibleRange,
  yOf,
} from '../lib/bars-chart';
import { type BarsState, createBarsController } from '../lib/bars-controller';
import type { EditState } from '../lib/edit-controller';
import { formatPlain } from '../lib/format';
import type { DraftAction } from '../lib/record-form';
import { type ApiFn, createRequest } from '../lib/request';
import { IconButton } from './Button';

export const BARS_SECTION_ID = 'answer-bars';
export const BARS_TITLE_ID = 'answer-bars-title';
export const BARS_SURFACE_ID = 'answer-bars-surface';
export const BARS_STATUS_ID = 'answer-bars-status';
export const BARS_PREV_ID = 'answer-bars-prev';
export const BARS_NEXT_ID = 'answer-bars-next';

/** 測る前の入れ物の幅（px。幅 360 の窓の中身の幅に近い値） */
const DEFAULT_WIDTH = 320;

export interface BarsChartViewProps {
  readonly view: BarsView;
  /** 選んでいる足と読み上げの文 */
  readonly ui: BarsUi;
  /** チャートの入れ物の横のスクロールの位置と幅・高さ（px。BarsChart が測る。高さは無ければ CHART_H） */
  readonly scroll: number;
  readonly width: number;
  readonly height?: number;
  /** マウスで指している足（十字線と読み出し。無ければ null） */
  readonly hover?: number | null;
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
  const [tf, ...meta] = v.sub;
  const chart = v.kind === 'chart' ? v : null;
  const sel = p.ui.selected;
  const hover = chart && p.hover !== undefined && p.hover !== null ? p.hover : null;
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
    <section class="bars" id={BARS_SECTION_ID} aria-labelledby={BARS_TITLE_ID}>
      <div class="bars__head">
        <h2 class="bars__title" id={BARS_TITLE_ID}>
          {BARS_TITLE}
        </h2>
        {tf ? <span class="bars__tf">{tf}</span> : null}
        {hoverBar && hover !== null ? (
          <span class="bars__readout num">{barsReadout(hoverBar, label(hover))}</span>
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
        <div class="bars__frame bars__frame--skel">
          <p class="bars__loading" role="status">
            {BARS_LOADING}
          </p>
        </div>
      ) : v.kind === 'message' ? (
        <p class="field__hint bars__message" role="status">
          {v.text}
        </p>
      ) : (
        <>
          <div class="bars__pickrow">
            {picked ? (
              <IconButton
                id={BARS_PREV_ID}
                icon="back"
                label={BARS_PREV_LABEL}
                class="bars__nudge"
                disabled={p.disabled}
                onClick={() => p.onInput({ type: 'nudge', dir: -1 })}
              />
            ) : null}
            <p class="field__hint bars__hint" id={BARS_STATUS_ID} role="status">
              {p.ui.announce !== '' ? p.ui.announce : barsHint(v.facts)}
            </p>
            {picked ? (
              <IconButton
                id={BARS_NEXT_ID}
                icon="chevron"
                label={BARS_NEXT_LABEL}
                class="bars__nudge"
                disabled={p.disabled}
                onClick={() => p.onInput({ type: 'nudge', dir: 1 })}
              />
            ) : null}
          </div>
          <BarsSurface {...p} view={v} />
        </>
      )}
    </section>
  );
}

function BarsSurface(
  p: BarsChartViewProps & { readonly view: Extract<BarsView, { kind: 'chart' }> },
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
  // 見えている印の価格は値幅に含める（印が図の外に出ない）
  const scale = priceScale(bars, range, markPricesIn(model, range));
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
  const tagYs = [...(lcAt ? [lcAt.y] : []), ...(entryTagY !== null ? [entryTagY] : [])];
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
    const tip = dir === 'up' ? py + 2 : py - 2;
    const base = dir === 'up' ? py + 9 : py - 9;
    return (
      <g key={`g-${kind}-${k}`} class={`bars__mark bars__mark--${kind}`}>
        <line class="bars__mtick" x1={x - BAR_PITCH} x2={x + BAR_PITCH} y1={py} y2={py} />
        <path
          class="bars__tri"
          d={`M${x} ${tip}L${x + 4.5} ${base}H${x - 4.5}Z`}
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
          x={cx(m.index) - w / 2}
          y={timeY - AXIS_TAG_HALF}
          width={w}
          height={AXIS_TAG_HALF * 2}
          rx={4}
        />
        <text class="bars__mtagtext" x={cx(m.index)} y={timeY} dy="0.35em" text-anchor="middle">
          {text}
        </text>
      </g>
    );
  });
  const axisTag = (cls: string, y0: number, text: string, extra: Record<string, unknown> = {}) => {
    const w = axisTagWidth(text);
    const x0 = width - 2 - w;
    return (
      <g class={`bars__tag ${cls}`} {...extra}>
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
  return (
    <div class="bars__frame">
      {/* biome-ignore lint/a11y/useSemanticElements: 欄の束（fieldset）ではなく、足を選ぶ 1 つの押す面の名前づけ */}
      <div
        class="bars__scroll"
        id={BARS_SURFACE_ID}
        {...(p.scrollRef ? { ref: p.scrollRef } : {})}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 足を ← → で選び Enter で LC に入れる押す面（R5）
        tabIndex={0}
        role="group"
        aria-label={BARS_SURFACE_LABEL}
        aria-describedby={BARS_STATUS_ID}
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
            at < 0 || at > viewW || ev.clientY - box.top > baseY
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
          if (at < 0 || at > viewW) return;
          if (ev.clientY - box.top > baseY) return;
          p.onInput({ type: 'pick', index: barAtX(at + el.scrollLeft, n) });
        }}
        onKeyDown={(ev) => {
          const key = KEYS[ev.key];
          if (!key || ev.altKey || ev.ctrlKey || ev.metaKey) return;
          ev.preventDefault();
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
          {shownTimeTicks(
            range,
            p.scroll,
            viewW,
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
            x2={viewW}
            y1={lcAt.y}
            y2={lcAt.y}
          />
        ) : null}
        <rect class="bars__axisbg" x={viewW} y={0} width={AXIS_W} height={chartH} />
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
        {entryTagY !== null && entryPrice !== undefined
          ? axisTag('bars__tag--entry', entryTagY, `${MARK_TAG.entry} ${formatPlain(entryPrice)}`)
          : null}
        {lcAt !== null
          ? axisTag(
              'bars__tag--lc bars__lclabel',
              lcAt.y,
              lcAt.kind === 'line'
                ? `LC ${formatPlain(model.lc as number)}`
                : `LC ${formatPlain(model.lc as number)} ${lcAt.side === 'above' ? '↑' : '↓'}`,
              lcAt.kind === 'edge' ? { 'data-lc-edge': lcAt.side } : {},
            )
          : null}
      </svg>
    </div>
  );
}

/** 画面の hook の層が渡すもの（スクロールの位置・幅は BarsChart の中で持つ） */
export type BarsChartProps = Pick<BarsChartViewProps, 'view' | 'ui' | 'disabled' | 'onInput'>;

/**
 * スクロールの位置と入れ物の幅を持つ部品（払う間の描き直しはこの部品の中だけ・1 フレームに 1 回）。描き始めた（読み終えた・範囲の
 * 中に戻った・別の足を読んだ）ときだけ、最初のエントリーの足を窓の左から 70% の所へ寄せる（描いている間にエントリーの時刻を範囲の中で
 * 直しても寄せ直さない = 本人が払って見ている位置を動かさない）。キー・‹ › で選ぶ足が替わるときは、その足が見える所までだけ動かす
 */
export function BarsChart(p: BarsChartProps) {
  const chart = p.view.kind === 'chart' ? p.view : null;
  const data = chart?.data ?? null;
  const n = data?.bars.length ?? 0;
  const entryIndex = chart?.model.entryIndex ?? 0;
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
    el.scrollLeft = initialScroll(entryIndex, n, viewWidthOf(w));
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
      scroll={scroll ?? initialScroll(entryIndex, n, viewWidthOf(w))}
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
 * 画面の hook の層: 足の要約のある取引を開いたときだけ足を読み（bars-controller.ts）、選ぶ足と読み上げを記憶に持つ。押した値は
 * onLc（LC の欄を書き換える操作）へ。要約の無い取引は null（部品ごと出さない）
 */
export function useBarsChart(
  state: EditState,
  deps: { readonly api: ApiFn; readonly onLc: (action: DraftAction) => void },
): Omit<BarsChartProps, 'disabled'> | null {
  const { api, onLc } = deps;
  const controller = useMemo(() => createBarsController({ request: createRequest(api) }), [api]);
  const [load, setLoad] = useState<BarsState>(controller.getState());
  useEffect(() => {
    const off = controller.subscribe(setLoad);
    return () => {
      off();
      controller.dispose();
    };
  }, [controller]);
  const summary = parseBarsSummary(state.trade);
  const tradeId = state.trade?.id ?? null;
  const has = summary !== null;
  useEffect(() => {
    if (has && tradeId !== null) void controller.load(tradeId);
  }, [controller, has, tradeId]);

  const [ui, setUi] = useState<BarsUi>(BARS_UI_START);
  // 別の取引を開いた: 選ぶ足を初めに戻す（スクロールは BarsChart が読んだ足ごとに寄せ直す）
  useEffect(() => {
    setUi(BARS_UI_START);
  }, [tradeId]);

  const current =
    load.phase !== 'idle' && load.id === tradeId ? load : ({ phase: 'idle' } as const);
  const view = barsViewOf(summary, current, draftFacts(state));
  if (view === null) return null;
  return {
    view,
    ui,
    onInput: (input) => {
      if (view.kind !== 'chart') return;
      const r = barsStep(ui, input, view);
      setUi(r.ui);
      if (r.action) onLc(r.action);
    },
  };
}
