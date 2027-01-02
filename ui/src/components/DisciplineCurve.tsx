// 規律コストの曲線（Issue #88 契約 U-1・P-4。設計書 6.2）。負けた取引だけの（#509）規律コスト（余計に失った R）の累積。LC どおりの
// 負けは 0 のまま、崩れの負けの所だけ右上がりに上がる（#516・C163）。hook を持たない。
// 右端に今の値、崩れた取引（計画どおりの R に置き換えた取引）の点に判定のバッジと同じ形の印。
// 横軸は取引の順（両端に最初と最後の決済の日付、下に「負けた順」）。
// 図は読み上げから外し（aria-hidden）、同じ中身を見出しの文と「数で見る」の表で読ませる（P5）。
// 線と面は viewBox 0〜100 の SVG を幅に伸ばし（線は non-scaling-stroke）、目盛り・札・印は伸ばさない SVG に百分率の位置で
// 置く（文字と形が潰れない。style 属性を使わない = CSP）
import type { JSX } from 'preact';
import type { CurvePoint } from '../../../core/review';
import type { TierSymbol } from '../lib/badge';
import { curveGeometry } from '../lib/review-chart';

export interface DisciplineCurveProps {
  readonly curve: readonly CurvePoint[];
  /** 最初と最後の決済の日付（「11/13」。同じ日なら last は null） */
  readonly firstDate: string;
  readonly lastDate: string | null;
}

/** 曲線の名前（図の上の 1 行） */
export const CURVE_LABEL = '余計に失った R の累積';

/** 判定のバッジと同じ形（Icon の 24 の座標を 0 中心・半径 6 に縮めた形） */
function markShape(symbol: TierSymbol): JSX.Element {
  switch (symbol) {
    case 'triangle':
      return <path d="M0 -5.5L5.5 4.5H-5.5Z" />;
    case 'cross':
      return <path d="M-4.5 -4.5L4.5 4.5M4.5 -4.5L-4.5 4.5" />;
    case 'circle':
      return <circle cx="0" cy="0" r="4.5" />;
    case 'dash':
      return <path d="M-5 0H5" />;
  }
}

/** 件数が多いときの印（画面の幅で崩れの印を横軸の上の帯に。CSS の幅の段と組む） */
export function curveClass(dense: { readonly narrow: boolean; readonly wide: boolean }): string {
  return `curve${dense.narrow ? ' curve--dense' : ''}${dense.wide ? ' curve--dense-wide' : ''}`;
}

export function DisciplineCurve(p: DisciplineCurveProps) {
  const g = curveGeometry(p.curve);
  return (
    <div class={curveClass(g.dense)} aria-hidden="true">
      <svg class="curve__axis" aria-hidden="true" focusable="false">
        {g.ticks.map((t) => (
          <text
            key={t.label}
            class="curve__tick"
            x="100%"
            y={`${t.y}%`}
            dx="-6"
            dy="0.35em"
            text-anchor="end"
          >
            {t.label}
          </text>
        ))}
      </svg>
      <svg
        class="curve__plot"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        {g.ticks
          .filter((t) => !t.zero)
          .map((t) => (
            <line
              key={t.label}
              class="curve__grid"
              x1="0"
              x2="100"
              y1={t.y}
              y2={t.y}
              vector-effect="non-scaling-stroke"
            />
          ))}
        <line
          class="curve__zero"
          x1="0"
          x2="100"
          y1={g.zeroY}
          y2={g.zeroY}
          vector-effect="non-scaling-stroke"
        />
        {g.area ? <polygon class="curve__gap" points={g.area} /> : null}
        <polyline class="curve__line" points={g.points} vector-effect="non-scaling-stroke" />
      </svg>
      <svg class="curve__over" aria-hidden="true" focusable="false">
        {g.dots.map((d) => (
          <circle key={`${d.x}`} class="curve__dot" cx={`${d.x}%`} cy={`${d.y}%`} r="2.5" />
        ))}
        <g class="curve__marks-line">
          {g.marks.map((m) => (
            <svg key={`${m.x}`} x={`${m.x}%`} y={`${m.y}%`} overflow="visible" aria-hidden="true">
              <g class={`curve__mark curve__mark--${m.tier}`}>{markShape(m.symbol)}</g>
            </svg>
          ))}
        </g>
        {/* 件数が多いとき: 崩れの印を横軸のすぐ上の帯に並べる（近い印は 1 つにまとめる。線を隠さない） */}
        <g class="curve__marks-rug">
          {g.rug.map((m) => (
            <svg key={`${m.x}`} x={`${m.x}%`} y="100%" overflow="visible" aria-hidden="true">
              <g class={`curve__mark curve__mark--${m.tier}`} transform="translate(0 -4)">
                {markShape(m.symbol)}
              </g>
            </svg>
          ))}
        </g>
      </svg>
      <svg class="curve__ends" aria-hidden="true" focusable="false">
        <text class="curve__end" x="8" y={`${g.end.y}%`} dy="0.35em">
          {g.end.text}
        </text>
      </svg>
      <div class="curve__dates">
        <span>{p.firstDate}</span>
        <span class="curve__order">負けた順</span>
        <span>{p.lastDate ?? ''}</span>
      </div>
    </div>
  );
}
