// 当時の足のチャートの時間の範囲（#441・設計書 C131・ui-guidelines 9.3）の純関数。DOM なし。
// - 見え方は「足 1 本の幅 pitch（px）」と「横のスクロールの位置 scroll（px）」の 2 つ。広げる・縮めるは pitch を変え、指の間（ポインタ・
//   足）の時刻が画面の同じ横の位置に残るように scroll を合わせる（端では寄せる）
// - 印の札と三角が同じ足・近い足で重ならない並べ方もここ（4 時間足ではイン・決済が同じ足に入ることが多い）
import { BAR_PITCH, MARK_TRI_W, plotWidthOf } from './bars-chart';

export const PITCH_MIN = 2;
export const PITCH_MAX = 32;
/** ボタン・キーの 1 回の倍率 */
export const ZOOM_STEP = 1.5;

export interface BarsZoom {
  readonly pitch: number;
  readonly scroll: number;
}

/** 幅の下限: 全部の足が窓に収まるところまで（それより縮めても余白が増えるだけ）。2px 〜 初めの 8px */
export function minPitch(n: number, viewW: number): number {
  if (n <= 0 || !(viewW > 0)) return PITCH_MIN;
  return Math.min(BAR_PITCH, Math.max(PITCH_MIN, viewW / n));
}

export const clampPitch = (pitch: number, n: number, viewW: number) =>
  Number.isFinite(pitch) ? Math.min(PITCH_MAX, Math.max(minPitch(n, viewW), pitch)) : BAR_PITCH;

/** 足が少なくて窓が余るときの初めの幅の上限（日足が数本しか無い取引など） */
export const PITCH_FIT_MAX = 20;
/** 価格の札（「LC 98.05」）が目盛りの帯より広いときに、右の足へかぶさる分（px） */
const TAG_OVER = 24;
/** 窓が余るなら、足が窓（右の札がかぶさる分を除く）を埋める幅まで広げる（余らなければそのまま） */
export const fitPitch = (pitch: number, n: number, viewW: number) =>
  n > 0 ? Math.max(pitch, Math.min(PITCH_FIT_MAX, (viewW - TAG_OVER) / n)) : pitch;

export const clampScroll = (scroll: number, n: number, viewW: number, pitch: number) =>
  Math.min(Math.max(0, plotWidthOf(n, pitch) - viewW), Math.max(0, scroll));

/** 見え方と、それを決めたときの足の見える幅（px） */
export interface BarsLook {
  readonly at: BarsZoom;
  readonly viewW: number;
}

/**
 * 見える幅が viewW に変わった後の見え方（全画面を開く・閉じる・向きを変える。#447・設計書 C135）: 見えている範囲（最初の足〜最後の足）を
 * 保ち、足 1 本の幅を窓に合わせる。幅の上限・下限で切れるときは真ん中の足を真ん中に残す
 */
export function rescale(from: BarsLook, n: number, viewW: number): BarsZoom {
  const { at } = from;
  if (!(viewW > 0) || !(from.viewW > 0) || viewW === from.viewW) return at;
  const pitch = fitPitch(clampPitch((at.pitch * viewW) / from.viewW, n, viewW), n, viewW);
  const mid = (at.scroll + from.viewW / 2) / at.pitch;
  return { pitch, scroll: clampScroll(mid * pitch - viewW / 2, n, viewW, pitch) };
}

/** at の見え方で窓の x にある時刻を、幅 pitch で窓の toX に置く（toX を省くと同じ所 = 中心が動かない） */
export function zoomAt(
  at: BarsZoom,
  pitch: number,
  x: number,
  n: number,
  viewW: number,
  toX: number = x,
): BarsZoom {
  const next = clampPitch(pitch, n, viewW);
  return {
    pitch: next,
    scroll: clampScroll(((at.scroll + x) / at.pitch) * next - toX, n, viewW, next),
  };
}

/** ボタン・キーの中心: 選んだ足 → 最初のエントリーの足（どちらも見えているときだけ）→ 窓の中央 */
export function zoomAnchor(at: BarsZoom, viewW: number, bars: readonly (number | null)[]): number {
  for (const i of bars) {
    if (i === null) continue;
    const x = (i + 0.5) * at.pitch - at.scroll;
    if (x >= 0 && x <= viewW) return x;
  }
  return viewW / 2;
}

/** 時間足を替えた後のスクロール: 足 index の中心を窓の x に置く */
export const scrollForBar = (index: number, x: number, n: number, viewW: number, pitch: number) =>
  clampScroll((index + 0.5) * pitch - x, n, viewW, pitch);

/** Ctrl（⌘）とホイール → 倍率。1 回の量を抑える（マウスの 1 目盛り = 約 1.27 倍・トラックパッドは細かく） */
export function wheelFactor(deltaY: number, deltaMode: number): number {
  const px = deltaMode === 0 ? deltaY : deltaY * 16;
  return Math.exp(-Math.min(24, Math.max(-24, px)) * 0.01);
}

/** 指 2 本の間隔の下限（px。重なった指で倍率が飛ばない） */
const PINCH_MIN_GAP = 24;

export interface Pinch {
  readonly gap: number;
  /** 2 本の中点（窓の左端からの px） */
  readonly x: number;
}

export function pinchOf(
  a: { readonly clientX: number; readonly clientY: number },
  b: { readonly clientX: number; readonly clientY: number },
  left: number,
): Pinch {
  return {
    gap: Math.max(PINCH_MIN_GAP, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
    x: (a.clientX + b.clientX) / 2 - left,
  };
}

/** ピンチの途中の見え方: 始めたときに指の間にあった時刻が、今の指の間に来る（2 本のまま横へ動かせば図も動く） */
export const pinchZoom = (start: BarsZoom, from: Pinch, now: Pinch, n: number, viewW: number) =>
  zoomAt(start, (start.pitch * now.gap) / from.gap, from.x, n, viewW, now.x);

// ── 印の重なり ──

export interface MarkTagIn {
  readonly kind: 'entry' | 'exit';
  readonly x: number;
}
export interface MarkTagOut {
  readonly text: string;
  readonly x: number;
  readonly width: number;
  readonly kinds: readonly ('entry' | 'exit')[];
}
const TAG_TEXT = { entry: 'イン', exit: '決済' } as const;
/** 時刻の帯の札の幅（px。12px の全角 + 余白） */
export const markTagWidth = (text: string) => text.length * 12 + 4;

/** 時刻の帯の札: 重なる札は 1 枚にまとめる（「イン・決済」。真ん中に置く） */
export function markTagsOf(marks: readonly MarkTagIn[]): readonly MarkTagOut[] {
  const groups: { lo: number; hi: number; kinds: ('entry' | 'exit')[] }[] = [];
  const textOf = (kinds: readonly ('entry' | 'exit')[]) => kinds.map((k) => TAG_TEXT[k]).join('・');
  const widthOf = (g: { readonly kinds: readonly ('entry' | 'exit')[] }) =>
    markTagWidth(textOf(g.kinds));
  const mid = (g: { readonly lo: number; readonly hi: number }) => (g.lo + g.hi) / 2;
  const order = [...marks].sort(
    (a, b) => a.x - b.x || (a.kind === b.kind ? 0 : a.kind === 'entry' ? -1 : 1),
  );
  for (const m of order) {
    let next = { lo: m.x, hi: m.x, kinds: [m.kind] };
    // まとめた札は広くなるので、前の札とも比べ直す
    for (let last = groups[groups.length - 1]; last; last = groups[groups.length - 1]) {
      if (mid(next) - mid(last) >= (widthOf(next) + widthOf(last)) / 2 + 2) break;
      groups.pop();
      next = { lo: last.lo, hi: next.hi, kinds: [...new Set([...last.kinds, ...next.kinds])] };
    }
    groups.push(next);
  }
  return groups.map((g) => ({
    text: textOf(g.kinds),
    x: mid(g),
    width: widthOf(g),
    kinds: g.kinds,
  }));
}

/** 価格の三角（top〜bottom の縦の範囲） */
export interface GlyphIn {
  readonly kind: 'entry' | 'exit';
  readonly x: number;
  readonly top: number;
  readonly bottom: number;
}
const GLYPH_GAP = MARK_TRI_W + 2;

/** 三角の x: エントリーと決済の三角が縦にも横にも重なるときだけ、イン = 左・決済 = 右へずらす */
export function glyphXs(glyphs: readonly GlyphIn[]): readonly number[] {
  const out = glyphs.map((g) => g.x);
  const e = glyphs.findIndex((g) => g.kind === 'exit');
  const exit = glyphs[e];
  if (!exit) return out;
  const hit = glyphs
    .map((g, i) => ({ g, i }))
    .filter(
      ({ g }) =>
        g.kind === 'entry' &&
        Math.abs(g.x - exit.x) < GLYPH_GAP &&
        g.top < exit.bottom + 2 &&
        exit.top < g.bottom + 2,
    );
  if (hit.length === 0) return out;
  const mid = (Math.max(...hit.map(({ g }) => g.x)) + exit.x) / 2;
  out[e] = mid + GLYPH_GAP / 2;
  for (const { i } of hit) out[i] = mid - GLYPH_GAP / 2;
  return out;
}
