// 判定のピクトグラム（#68・設計書 C97）: 値動きの線と LC の線の小さな図。判定のカードの見出しの行のバッジの左に置く。
// 図は読み上げから隠す（判定の名前はバッジのラベルが持つ）。色は持たず、線は文字の色・崩れの区間だけ段の塗り（CSS の段のクラス）。
// 形の選び方と線は lib/pictogram.ts。hook を持たない
import { GRADE_PICTO_BOX, GRADE_PICTO_SHAPES, type GradePicto } from '../lib/pictogram';

/** LC の線の破線・崩れの値動きの破線（SVG の属性。色ではなく形で見分ける） */
const DASH = '2.5 2.5';
const OFF_DASH = '3.5 3';

export function GradePictoView({ picto }: { readonly picto: GradePicto }) {
  const s = GRADE_PICTO_SHAPES[picto.name];
  const { width, height } = GRADE_PICTO_BOX;
  return (
    // 包みは見出しの行の余地を受ける入れ物（余地が足りなければ CSS が図を隠す。行を増やさない）
    <span class={`gpicto gpicto--${picto.tier}`} data-picto={picto.name}>
      <svg
        class="gpicto__svg"
        viewBox={`0 0 ${width} ${height}`}
        fill="none"
        stroke="currentColor"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <g transform={picto.flip ? `matrix(1 0 0 -1 0 ${height})` : undefined}>
          {/* 広げる前の決めた LC・入る前に決めていない LC は破線（物差しの「−1R（後から）」と同じ） */}
          {s.plannedLc ? <path class="gpicto__lc" d={s.plannedLc} stroke-dasharray={DASH} /> : null}
          {s.lc ? (
            <path
              class="gpicto__lc"
              d={s.lc}
              {...(picto.lcLate ? { 'stroke-dasharray': DASH } : {})}
            />
          ) : null}
          {s.path.map((d) => (
            <path key={d} class="gpicto__path" d={d} />
          ))}
          {s.breach ? <path class="gpicto__breach" d={s.breach} /> : null}
          {/* LC の内で終わった崩れの値動き: 段の塗りの破線（LC を越えたようには描かない） */}
          {s.offPath ? (
            <path class="gpicto__breach" d={s.offPath} stroke-dasharray={OFF_DASH} />
          ) : null}
          {s.arrow ? <path class="gpicto__breach" d={s.arrow} /> : null}
          {s.end ? <circle class="gpicto__end" cx={s.end[0]} cy={s.end[1]} r="2.4" /> : null}
        </g>
      </svg>
    </span>
  );
}
