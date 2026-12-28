// 待ちの見せ方の部品（#431・ui-guidelines 10.7）。今まさに処理している間だけ動かす（順番待ち・終わった後は動かさない）。
// - CandleShadow: チャートの枠の中のローソク足の影（無彩色）。moving = 左から右へ波のように高さと濃さがゆらぐ / still = 止まった一定の濃さ（作れなかった・
//   できたチャートが上に現れる間）/ outline = 塗らない破線の輪郭（順番待ち = まだ描いていない場所。静止画でも作成中と見分けられる）
// - WaitDots: 文の後ろの、1 つずつゆらぐ点 3 つ / WaitSpin: 押した所に出す小さな回る印 / QueueDot: 順番待ちのゆっくり明滅する点 1 つ
// どれも飾り（aria-hidden。意味は隣の文が持つ）。動きは transform と opacity だけ・色は文字の色の段だけ・動きを減らす設定では
// 止まる（styles/waiting.css）。位置は SVG の属性で決める（style 属性を使わない = CSP）。hook を持たない
import '../styles/waiting.css';

/** 影の足（始値・終値・高値・安値。0〜100。架空の形で、実際の値ではない）。並べて繰り返す */
const SHAPE: readonly (readonly [number, number, number, number])[] = [
  [38, 46, 52, 33],
  [46, 42, 50, 36],
  [42, 55, 60, 40],
  [55, 63, 68, 50],
  [63, 58, 70, 54],
  [58, 67, 74, 55],
  [67, 76, 80, 62],
  [76, 70, 82, 64],
  [70, 61, 73, 57],
  [61, 66, 72, 56],
  [66, 54, 69, 48],
  [54, 47, 58, 41],
  [47, 51, 57, 43],
  [51, 40, 54, 34],
  [40, 33, 44, 26],
  [33, 38, 43, 28],
];
const PITCH = 16;
const BODY = 9;
/** 影の本数（幅の広い窓でも端まで届く。幅 360 の枠には 18〜20 本見える） */
const COUNT = SHAPE.length * 5;

export function CandleShadow({ look }: { readonly look: 'moving' | 'still' | 'outline' }) {
  return (
    <span class={`wait__candles wait__candles--${look}`} aria-hidden="true">
      <svg
        aria-hidden="true"
        class="wait__svg"
        width={COUNT * PITCH}
        viewBox={`0 0 ${COUNT * PITCH} 100`}
        preserveAspectRatio="none"
        focusable="false"
      >
        {Array.from({ length: COUNT }, (_, i) => {
          const [o, c, h, l] = SHAPE[i % SHAPE.length] as (typeof SHAPE)[number];
          const x = i * PITCH + PITCH / 2;
          return (
            <g key={i} class={c >= o ? 'wait__candle' : 'wait__candle wait__candle--down'}>
              <rect class="wait__wick" x={x - 0.5} y={100 - h} width={1} height={h - l} />
              <rect
                class="wait__body"
                x={x - BODY / 2}
                y={100 - Math.max(o, c)}
                width={BODY}
                height={Math.abs(c - o)}
              />
            </g>
          );
        })}
      </svg>
    </span>
  );
}

export function WaitDots() {
  return (
    <span class="wait__dots" aria-hidden="true">
      <span class="wait__dot" />
      <span class="wait__dot" />
      <span class="wait__dot" />
    </span>
  );
}

export function WaitSpin() {
  return <span class="wait__spin" aria-hidden="true" />;
}

export function QueueDot() {
  return <span class="wait__queue" aria-hidden="true" />;
}
