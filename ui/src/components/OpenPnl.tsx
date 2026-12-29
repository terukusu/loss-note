// 保有中の含み損益（#445・設計書 C138）の部品。hook を持たない。
// - OpenPnlPlot: 当時のチャートの中の段（足ごとの幅・線・0・−1R・最大と決済の印）。スクロールする図の中
// - OpenPnlOver: 段の名前の行と目盛り（固定の重ね）
// - OpenPnlRow: カードの下の「最大の含み損・最大の含み益・決済」（全画面では出さない = 段の名前の行に最大が出る）
//   オプションのポジションは、その下に足ごとのプレミアムの推移（PremiumChart.tsx。#464・C142）。どちらも出せなければ理由は 1 回だけ
// - OpenPnlNote: 段を外した低い窓の全画面で、移動平均の名前の行の右の空きに出す同じ 1 行
// 損益に色を付けない（ui-guidelines P2）。位置は SVG の属性だけ（style 属性を使わない = CSP）
import type { BarsLayout } from '../lib/bars-chart';
import { linePath, paneY, textW } from '../lib/bars-indicators';
import {
  APPROX,
  OPEN_PNL_WAIT,
  type OpenPnlView,
  openPnlInfo,
  openPnlItems,
  openPnlPaneName,
  openPnlReasonText,
  openPnlTitle,
  type PnlPane,
  pnlRow,
  premiumOf,
  SURE,
} from '../lib/open-pnl-view';
import { InfoTip } from './InfoTip';
import { TierNum } from './Num';
import { PremiumChart } from './PremiumChart';
import { WaitDots } from './Waiting';

type Box = BarsLayout['panes'][number];

export function OpenPnlPlot(p: {
  readonly pane: PnlPane | null;
  readonly box: Box;
  /** 描く足の範囲 */
  readonly draw: { readonly from: number; readonly to: number };
  readonly pitch: number;
  readonly width: number;
}) {
  const { pane, box, draw, pitch } = p;
  const x = (i: number) => (i + 0.5) * pitch;
  const y = (v: number) => (pane ? paneY(pane.scale, v, box.h) : 0);
  const w = Math.max(1, pitch * 0.5);
  return (
    <svg
      x={0}
      y={box.y}
      width={p.width}
      height={box.h}
      overflow="hidden"
      aria-hidden="true"
      data-pnl-pane=""
    >
      <line class="ind__edge" x1={0} x2={p.width} y1={0.5} y2={0.5} />
      {pane ? (
        <>
          <line class="pnl__zero" x1={0} x2={p.width} y1={y(0)} y2={y(0)} />
          {pane.risk ? <line class="pnl__risk" x1={0} x2={p.width} y1={y(-1)} y2={y(-1)} /> : null}
          {pane.points
            .slice(draw.from, draw.to + 1)
            .map((pt, i) =>
              pt?.range ? (
                <rect
                  key={draw.from + i}
                  class="pnl__range"
                  x={x(draw.from + i) - w / 2}
                  y={y(pt.range.hi)}
                  width={w}
                  height={Math.max(1, y(pt.range.lo) - y(pt.range.hi))}
                />
              ) : null,
            )}
          <path
            class="pnl__line"
            d={linePath(
              pane.points.map((pt) => pt?.close ?? null),
              draw.from,
              draw.to,
              x,
              y,
            )}
          />
          {pane.marks.map((m) => (
            <circle
              key={m.kind}
              class="pnl__dot"
              data-pnl-mark={m.kind}
              data-index={m.index}
              cx={x(m.index)}
              cy={y(m.value)}
              r={m.kind === 'exit' ? 3 : 4}
            />
          ))}
        </>
      ) : null}
    </svg>
  );
}

/** 目盛りの数字どうしが接しない間 */
const TICK_GAP = 13;

export function OpenPnlOver(p: {
  readonly view: Extract<OpenPnlView, { readonly trade: unknown }>;
  readonly pane: PnlPane | null;
  readonly box: Box;
  /** 値を読む足（指した足・選んだ足） */
  readonly index: number | null;
  readonly width: number;
  readonly bandX: number;
}) {
  const { pane, box } = p;
  const y = box.y + 9;
  const row = pnlRow(p.view, pane, p.index, p.bandX);
  const name = openPnlPaneName(p.view);
  const nameW = textW(name);
  const ticks = pane
    ? [
        { text: '0', y: paneY(pane.scale, 0, box.h) },
        ...(pane.risk ? [{ text: '−1R', y: paneY(pane.scale, -1, box.h) }] : []),
      ].filter((t, i, all) => i === 0 || Math.abs(t.y - (all[0]?.y ?? 0)) >= TICK_GAP)
    : [];
  return (
    <g data-pnl-row="">
      <rect
        class="ind__ground"
        x={0}
        y={y - 8}
        width={12 + nameW + textW(row)}
        height={16}
        rx={4}
      />
      <text class="ind__text ind__text--name" x={4} y={y} dy="0.35em">
        {name}
      </text>
      <text class="ind__text ind__text--value num" x={8 + nameW} y={y} dy="0.35em">
        {row}
      </text>
      {ticks.map((t) => (
        <text
          key={t.text}
          class="bars__price ind__tick num"
          x={p.width - 4}
          y={box.y + t.y}
          dy="0.35em"
          text-anchor="end"
        >
          {t.text}
        </text>
      ))}
    </g>
  );
}

/**
 * 段の無い図の 1 行（名前の行と同じ中身）。地（ground）は LC の線より先・文字（text）は後に描く = 線を隠さない。from（左の行の右の端）から to までに
 * 入らなければ出さない
 */
export function OpenPnlNote(p: {
  readonly part: 'ground' | 'text';
  readonly view: Extract<OpenPnlView, { readonly trade: unknown }>;
  readonly pane: PnlPane | null;
  readonly index: number | null;
  readonly y: number;
  readonly from: number;
  readonly to: number;
}) {
  const row = pnlRow(p.view, p.pane, p.index, p.to - p.from - 16);
  if (row === '') return null;
  const name = openPnlPaneName(p.view);
  const nameW = textW(name);
  const w = 12 + nameW + textW(row);
  const x = p.to - w - 4;
  return p.part === 'ground' ? (
    <rect class="ind__ground" x={x} y={p.y - 8} width={w} height={16} rx={4} />
  ) : (
    <g data-pnl-note="">
      <text class="ind__text ind__text--name" x={x + 4} y={p.y} dy="0.35em">
        {name}
      </text>
      <text class="ind__text ind__text--value num" x={x + 8 + nameW} y={p.y} dy="0.35em">
        {row}
      </text>
    </g>
  );
}

export function OpenPnlRow({ view, id }: { readonly view: OpenPnlView; readonly id: string }) {
  const title = openPnlTitle(view);
  const reason = view.phase === 'blocked' || view.phase === 'none' ? view.reason : null;
  const premium = premiumOf(view);
  const row = (
    <section class="pnl" id={id} aria-labelledby={`${id}-title`}>
      <div class="pnl__head">
        <h3 class="pnl__title" id={`${id}-title`}>
          {title}
        </h3>
        <InfoTip label={title} body={openPnlInfo(view)} id={`info-${id}`} />
        {view.phase === 'wait' ? (
          <span class="sr-only" role="status">
            {OPEN_PNL_WAIT}
          </span>
        ) : null}
      </div>
      {reason !== null ? (
        <p class="field__hint pnl__reason">{openPnlReasonText(reason)}</p>
      ) : view.phase === 'blocked' ? null : (
        <dl class="pnl__list">
          {openPnlItems(view).map(({ key, name, value }) => (
            <div key={key} class="pnl__item" data-pnl={key}>
              <dt>{name}</dt>
              {value ? (
                <>
                  <dd class={`pnl__value${value.isMoney ? ' pnl__value--money' : ''}`}>
                    {value.isMoney ? (
                      <span class="num">
                        {/* 狭い列では「確かな」の後ろで折る */}
                        {value.main.startsWith(SURE) ? (
                          <>
                            {SURE}
                            <wbr />
                            <span class="pnl__whole">{value.main.slice(SURE.length)}</span>
                          </>
                        ) : (
                          value.main
                        )}
                      </span>
                    ) : (
                      <TierNum text={value.main} />
                    )}
                  </dd>
                  {value.money ? <dd class="pnl__sub num">{value.money}</dd> : null}
                  {value.time ? <dd class="pnl__sub num">{value.time}</dd> : null}
                  {value.approx ? <dd class="pnl__sub">{APPROX}</dd> : null}
                </>
              ) : (
                <dd class="pnl__value" aria-hidden="true">
                  <WaitDots />
                </dd>
              )}
            </div>
          ))}
        </dl>
      )}
    </section>
  );
  if (premium === null || view.phase === 'blocked' || view.position === undefined) return row;
  return (
    <>
      {row}
      <PremiumChart
        view={premium}
        id={`${id}-premium`}
        entry={view.position.entry}
        exit={view.position.exit}
        approx={APPROX}
      />
    </>
  );
}
