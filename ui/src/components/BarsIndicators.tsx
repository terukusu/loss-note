// 当時のチャートの指標の描画（#446・設計書 C136）。hook を持たない。チャート本体（BarsChart.tsx）と設定の見本（ChartSettings.tsx）が共有する。
// - IndicatorPlots: スクロールする図の中（移動平均・段の線・棒・横の線）。はみ出しは入れ子の svg で切る
// - IndicatorOver: 固定の重ね（名前の行・段の目盛り）
// 位置は SVG の属性だけ（style 属性を使わない = CSP）。線の色はクラス ind--<色>（bars.css）
import type { ComponentChildren } from 'preact';
import type { BarsLayout, PriceScale } from '../lib/bars-chart';
import { yOf } from '../lib/bars-chart';
import {
  type Indicators,
  type IndLine,
  indicatorRow,
  linePath,
  paneScale,
  paneTicks,
  paneY,
  type RowPart,
  SWATCH_W,
} from '../lib/bars-indicators';

type Range = { readonly from: number; readonly to: number };

const lineClass = (l: Pick<IndLine, 'color' | 'dash'>) =>
  `ind ind--${l.color}${l.dash ? ' ind--dash' : ''}`;

export function IndicatorPlots(p: {
  readonly ind: Indicators;
  readonly layout: BarsLayout;
  readonly scale: PriceScale;
  readonly range: Range;
  /** 描く足の範囲（見えている範囲より少し広い） */
  readonly draw: Range;
  readonly pitch: number;
  readonly width: number;
}) {
  const { ind, layout, draw, pitch } = p;
  const x = (i: number) => (i + 0.5) * pitch;
  const path = (l: IndLine, y: (v: number) => number) => (
    <path
      key={l.key}
      class={lineClass(l)}
      data-ind={l.key}
      d={linePath(l.values, draw.from, draw.to, x, y)}
    />
  );
  return (
    <>
      {ind.emas.length > 0 ? (
        <svg
          x={0}
          y={0}
          width={p.width}
          height={layout.priceY}
          overflow="hidden"
          aria-hidden="true"
        >
          {ind.emas.map((l) => path(l, (v) => yOf(p.scale, v, layout.plotH)))}
        </svg>
      ) : null}
      {ind.panes.map((pane, k) => {
        const box = layout.panes[k];
        if (!box) return null;
        const scale = paneScale(pane, p.range);
        const y = (v: number) => paneY(scale, v, box.h);
        const zero = y(0);
        return (
          <svg
            key={pane.id}
            x={0}
            y={box.y}
            width={p.width}
            height={box.h}
            overflow="hidden"
            aria-hidden="true"
            data-pane={pane.id}
          >
            <line class="ind__edge" x1={0} x2={p.width} y1={0.5} y2={0.5} />
            {pane.guides.map((g) => (
              <line key={g} class="ind__guide" x1={0} x2={p.width} y1={y(g)} y2={y(g)} />
            ))}
            {pane.hist
              ?.slice(draw.from, draw.to + 1)
              .map((v, i) =>
                v === null ? null : (
                  <rect
                    key={draw.from + i}
                    class="ind__hist"
                    x={x(draw.from + i) - Math.max(1, pitch * 0.5) / 2}
                    y={Math.min(zero, y(v))}
                    width={Math.max(1, pitch * 0.5)}
                    height={Math.abs(y(v) - zero)}
                  />
                ),
              )}
            {pane.lines.map((l) => path(l, y))}
          </svg>
        );
      })}
    </>
  );
}

/** 名前の行の地（足・縦の点線・選んだ足の帯が字を貫かない。左上の読み出しと同じ作り） */
const Ground = ({ width, y }: { readonly width: number; readonly y: number }) => (
  <rect class="ind__ground" x={0} y={y - 8} width={width} height={16} rx={4} />
);

function Row({ parts, y }: { readonly parts: readonly RowPart[]; readonly y: number }) {
  return (
    <>
      {parts.map((t, i) =>
        t.kind === 'swatch' ? (
          <line
            key={i}
            class={`${lineClass(t)} ind--swatch`}
            x1={t.x}
            x2={t.x + SWATCH_W}
            y1={y}
            y2={y}
          />
        ) : (
          <text key={i} class={`ind__text ind__text--${t.tone} num`} x={t.x} y={y} dy="0.35em">
            {t.text}
          </text>
        ),
      )}
    </>
  );
}

export function IndicatorOver(p: {
  readonly ind: Indicators;
  readonly layout: BarsLayout;
  readonly scale: PriceScale;
  readonly range: Range;
  /** 値を読む足（指した足・選んだ足） */
  readonly index: number | null;
  /** 図の全体の幅と、右の目盛りの帯の左の端 */
  readonly width: number;
  readonly bandX: number;
  /** 名前の行の地と文字の間に描くもの（LC の線。地で隠さない） */
  readonly between?: ComponentChildren;
}) {
  const { ind, layout, range, index } = p;
  const at = { count: ind.count, range, index, width: p.bandX - 2 };
  const { legendY } = layout;
  const ema =
    legendY !== null && ind.emas.length > 0
      ? indicatorRow('EMA', ind.emas, { ...at, scale: p.scale })
      : null;
  const panes = ind.panes.flatMap((pane, k) => {
    const box = layout.panes[k];
    if (!box) return [];
    return [{ pane, box, row: indicatorRow(pane.name, pane.lines, at), y: box.y + 9 }];
  });
  return (
    <>
      {ema && legendY !== null ? <Ground width={ema.width} y={legendY} /> : null}
      {panes.map(({ pane, row, y }) => (
        <Ground key={pane.id} width={row.width} y={y} />
      ))}
      {p.between}
      {ema && legendY !== null ? (
        <g data-ind-row="ema">
          <Row y={legendY} parts={ema.parts} />
        </g>
      ) : null}
      {panes.map(({ pane, box, row, y }) => (
        <g key={pane.id} data-ind-row={pane.id}>
          <Row y={y} parts={row.parts} />
          {paneTicks(pane, paneScale(pane, range), box.h).map((t) => (
            <text
              key={t.value}
              class="bars__price ind__tick num"
              x={p.width - 4}
              y={box.y + t.y}
              dy="0.35em"
              text-anchor="end"
            >
              {t.value}
            </text>
          ))}
        </g>
      ))}
    </>
  );
}
