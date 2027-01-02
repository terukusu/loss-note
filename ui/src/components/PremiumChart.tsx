// 足ごとのプレミアムの推移（#464・設計書 C142）の部品。取引の詳細の当時のチャートのカードの、含み損益の 3 つの値の下に出る（OpenPnl.tsx）。
// - 買い = 実線・売り = 破線。色を付けない（ui-guidelines P2）。どの足かは線の右の札と図の下の行の文字
// - 図は幅を測らずに描く: 線は横に伸ばす SVG（線の太さは伸ばさない）、印・札は百分率の位置（style 属性を使わない = CSP）
// - 読む前も同じ高さを取る
import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { attachHold } from '../lib/bars-gesture';
import { formatPrice } from '../lib/format';
import { whenText } from '../lib/open-pnl-view';
import {
  isWideTag,
  nearestHour,
  PREMIUM_INFO,
  PREMIUM_SURFACE_LABEL,
  PREMIUM_TITLE,
  PREMIUM_VALUE_HEAD,
  type PremiumView,
  premiumHeight,
  premiumPath,
  premiumPlot,
  premiumRows,
  premiumSpeech,
  stepHour,
} from '../lib/premium-view';
import '../styles/premium.css';
import { InfoTip } from './InfoTip';
import { WaitDots } from './Waiting';

const pct = (x: number) => `${(x * 100).toFixed(2)}%`;

export interface PremiumChartProps {
  readonly view: PremiumView;
  readonly id: string;
  /** 最初に建てた時刻と、最後に決済した時刻 */
  readonly entry: number;
  readonly exit: number;
}

/** 選んだ時刻を持つ部品（長押しを離した・クリックした所 = 残る・指している所 = 離れると戻る。指の操作は当時のチャートと同じ長押し。C164） */
export function PremiumChart(p: PremiumChartProps) {
  const [picked, setPicked] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const chart = p.view.chart;
  // 別の取引・読み直した気配では選び直す
  useEffect(() => {
    setPicked(null);
    setHover(null);
  }, [chart]);
  const pinned = useRef(picked);
  pinned.current = picked;
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = surface.current;
    if (!chart || !el) return;
    return attachHold<number>(el, {
      at: (x, y) => {
        const box = el.getBoundingClientRect();
        if (box.width <= 0 || x < 0 || x > box.width || y < 0 || y > box.height) return null;
        return nearestHour(chart, x / box.width);
      },
      now: () => {
        const i = pinned.current;
        const hour = i === null ? undefined : chart.hours[i];
        return i === null || !hour
          ? null
          : { cross: i, x: hour.x * el.getBoundingClientRect().width, y: null };
      },
      show: setHover,
      pick: setPicked,
      clear: () => {
        setPicked(null);
        setHover(null);
      },
    });
  }, [chart]);
  return (
    <PremiumChartView
      {...p}
      picked={picked}
      hover={hover}
      onPick={setPicked}
      onHover={setHover}
      surface={surface}
    />
  );
}

export function PremiumChartView(
  p: PremiumChartProps & {
    readonly picked: number | null;
    readonly hover: number | null;
    readonly onPick?: (index: number | null) => void;
    readonly onHover?: (index: number | null) => void;
    readonly surface?: RefObject<HTMLDivElement>;
  },
) {
  const { view, id } = p;
  const { lines, chart } = view;
  // 気配が替わった直後の 1 回は、前の番号が残っていることがある
  const shown = p.hover ?? p.picked;
  const hour = shown === null ? undefined : chart?.hours[shown];
  const rows = premiumRows(view, hour ? shown : null);
  const plot = chart ? premiumPlot(lines, chart) : null;
  const height = premiumHeight(lines);
  const said = p.picked === null ? undefined : chart?.hours[p.picked];
  const at = (ev: { readonly currentTarget: Element; readonly clientX: number }) => {
    const box = ev.currentTarget.getBoundingClientRect();
    return chart && box.width > 0 ? nearestHour(chart, (ev.clientX - box.left) / box.width) : null;
  };
  return (
    <section class="prem" id={id} aria-labelledby={`${id}-title`}>
      <div class="pnl__head">
        <h3 class="pnl__title" id={`${id}-title`}>
          {PREMIUM_TITLE}
        </h3>
        <InfoTip label={PREMIUM_TITLE} body={PREMIUM_INFO} id={`info-${id}`} />
        {hour ? <span class="prem__when num">{whenText(hour.time)}</span> : null}
      </div>
      <div class={`prem__box${isWideTag(lines) ? ' prem__box--wide' : ''}`}>
        <svg class="prem__axis" width="100%" height={height} aria-hidden="true" focusable="false">
          {plot?.ticks.map((t) => (
            <text
              key={t}
              class="prem__tick num"
              x="100%"
              dx="-6"
              y={plot.y(t)}
              dy="0.35em"
              text-anchor="end"
            >
              {formatPrice(t)}
            </text>
          ))}
        </svg>
        {chart && plot ? (
          // biome-ignore lint/a11y/useSemanticElements: 図の押す面（当時のチャートと同じ group）
          <div
            class="prem__surface"
            id={`${id}-surface`}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: ← → で時刻を選ぶ面
            tabIndex={0}
            role="group"
            aria-label={PREMIUM_SURFACE_LABEL}
            aria-describedby={`${id}-status`}
            {...(p.surface ? { ref: p.surface } : {})}
            onClick={(ev) => {
              // 指している所があるのはマウスだけ = 指で軽く押しても何も起きない（C164）
              if (p.hover === null) return;
              const i = at(ev);
              p.onPick?.(i === p.picked ? null : i);
            }}
            onPointerMove={(ev) => {
              if (ev.pointerType === 'mouse') p.onHover?.(at(ev));
            }}
            onPointerLeave={(ev) => {
              if (ev.pointerType === 'mouse') p.onHover?.(null);
            }}
            onKeyDown={(ev) => {
              if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
              const next = stepHour(chart, p.picked, ev.key);
              if (next === undefined) return;
              ev.preventDefault();
              p.onHover?.(null);
              p.onPick?.(next);
            }}
          >
            <svg
              class="prem__plot"
              width="100%"
              height={height}
              aria-hidden="true"
              focusable="false"
            >
              {plot.ticks.map((t) => (
                <line key={t} class="prem__grid" x1="0" x2="100%" y1={plot.y(t)} y2={plot.y(t)} />
              ))}
              {hour ? (
                <line class="prem__cross" x1={pct(hour.x)} x2={pct(hour.x)} y1={0} y2={height} />
              ) : null}
              <svg
                viewBox={`0 0 1000 ${height}`}
                preserveAspectRatio="none"
                aria-hidden="true"
                width="100%"
                height={height}
              >
                {chart.series.map((s, i) => (
                  <path
                    key={lines[i]?.key}
                    class={`prem__line${lines[i]?.side === 'sell' ? ' prem__line--sell' : ''}`}
                    data-premium-line={lines[i]?.key}
                    d={premiumPath(s.runs, plot.y)}
                  />
                ))}
              </svg>
              {chart.series.map((s, i) => (
                <g key={lines[i]?.key}>
                  {s.runs
                    .filter((r) => r.length === 1)
                    .map((r) => (
                      <circle
                        key={r[0]?.x}
                        class="prem__dot"
                        cx={pct(r[0]?.x ?? 0)}
                        cy={plot.y(r[0]?.price ?? 0)}
                        r={1.5}
                      />
                    ))}
                  {s.marks.map((m, k) => (
                    <circle
                      key={k}
                      class={`prem__mark prem__mark--${m.kind}`}
                      data-premium-mark={m.kind}
                      cx={pct(m.x)}
                      cy={plot.y(m.price)}
                      r={3.5}
                    />
                  ))}
                  {hour && typeof s.at[shown ?? -1] === 'number' ? (
                    <circle
                      class="prem__dot"
                      cx={pct(hour.x)}
                      cy={plot.y(s.at[shown ?? -1] as number)}
                      r={3}
                    />
                  ) : null}
                </g>
              ))}
            </svg>
          </div>
        ) : (
          <div class="prem__wait" aria-hidden="true">
            <WaitDots />
          </div>
        )}
        <svg class="prem__tags" width="100%" height={height} aria-hidden="true" focusable="false">
          {plot?.tags.map((t) => (
            <text key={t.text} class="prem__tag num" x={8} y={t.y} dy="0.35em">
              {t.text}
            </text>
          ))}
        </svg>
        <p class="prem__ends num">
          <span>{whenText(p.entry)}</span>
          <span>{whenText(p.exit)}</span>
        </p>
      </div>
      <p class="prem__rowhead">{PREMIUM_VALUE_HEAD}</p>
      <ul class="prem__rows">
        {rows.map((r) => (
          <li key={r.key} class="prem__row">
            <svg class="prem__swatch" width={20} height={8} aria-hidden="true" focusable="false">
              <line
                class={`prem__line${r.sell ? ' prem__line--sell' : ''}`}
                x1={0}
                x2={20}
                y1={4}
                y2={4}
              />
            </svg>
            <span class="prem__name num">{r.name}</span>
            <span class="prem__value num" data-rest={r.rest}>
              <span>{r.value}</span>
            </span>
          </li>
        ))}
      </ul>
      <p class="sr-only" id={`${id}-status`} role="status">
        {said ? premiumSpeech(whenText(said.time), premiumRows(view, p.picked)) : ''}
      </p>
    </section>
  );
}
