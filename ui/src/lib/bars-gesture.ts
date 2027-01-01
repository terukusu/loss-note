// 当時の足のチャートを 2 本の指・Ctrl（⌘）とホイール・トラックパッドで広げる・縮める（#441・設計書 C131）の糊。計算は bars-zoom.ts。
// - 1 本の指の横 = 図の移動・縦 = ページの送りは、ブラウザのスクロールに任せたまま（CSS の touch-action: pan-x pan-y）。2 本目の指が
//   触れたときだけ止めて自分で描く。ページの拡大は、この図の上では起きない（外では今までどおり）
// - 触れた要素が描き直しで消えると以後の touchmove が届かなくなるので、図の中身は CSS で pointer-events: none（届く先は入れ物だけ）
// - ピンチの指を離した直後の click は捨てる（LC を変えない）
import type { BarsCross } from './bars-chart';
import { type BarsZoom, pinchOf, pinchZoom, wheelFactor, zoomAt } from './bars-zoom';

export interface ZoomTarget {
  /** 今の見え方・足の本数・足の見える幅（描けていなければ null） */
  now(): { readonly at: BarsZoom; readonly n: number; readonly viewW: number } | null;
  /** 次の見え方（描くのは呼ばれた側。1 フレームに 1 回だけ呼ぶ） */
  apply(next: BarsZoom): void;
  /** ピンチの始まりと終わり */
  pinching(on: boolean): void;
}

/** ピンチの後に click を捨てる間（ミリ秒） */
const CLICK_GUARD_MS = 400;

type GestureLike = Event & { readonly scale?: number; readonly clientX?: number };

export function attachZoom(el: HTMLElement, target: ZoomTarget): () => void {
  let frame = 0;
  let next: BarsZoom | null = null;
  let guardUntil = 0;
  const draw = (z: BarsZoom) => {
    next = z;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (next) target.apply(next);
      next = null;
    });
  };
  const leftOf = () => el.getBoundingClientRect().left;

  // ── 指 2 本 ──
  let pinch: {
    readonly at: BarsZoom;
    readonly from: ReturnType<typeof pinchOf>;
    readonly n: number;
    readonly viewW: number;
    readonly left: number;
  } | null = null;
  const end = () => {
    if (!pinch) return;
    pinch = null;
    guardUntil = performance.now() + CLICK_GUARD_MS;
    target.pinching(false);
  };
  const onTouchStart = (ev: TouchEvent) => {
    const [a, b] = [ev.targetTouches[0], ev.targetTouches[1]];
    if (ev.targetTouches.length !== 2 || !a || !b) {
      end();
      return;
    }
    const now = target.now();
    if (!now) return;
    if (ev.cancelable) ev.preventDefault();
    const left = leftOf();
    pinch = { ...now, left, from: pinchOf(a, b, left) };
    target.pinching(true);
  };
  const onTouchMove = (ev: TouchEvent) => {
    if (!pinch) return;
    const [a, b] = [ev.targetTouches[0], ev.targetTouches[1]];
    if (!a || !b) return;
    if (ev.cancelable) ev.preventDefault();
    draw(pinchZoom(pinch.at, pinch.from, pinchOf(a, b, pinch.left), pinch.n, pinch.viewW));
  };
  const onTouchEnd = (ev: TouchEvent) => {
    if (ev.targetTouches.length < 2) end();
  };

  // ── ホイールとトラックパッド（Chrome・Firefox はピンチも ctrlKey つきの wheel で届く） ──
  const onWheel = (ev: WheelEvent) => {
    if (!ev.ctrlKey && !ev.metaKey) return;
    const now = target.now();
    if (!now) return;
    ev.preventDefault();
    const at = next ?? now.at;
    const f = wheelFactor(ev.deltaY, ev.deltaMode);
    draw(zoomAt(at, at.pitch * f, ev.clientX - leftOf(), now.n, now.viewW));
  };

  // ── Safari の gesture（iOS = ページの拡大を止めるだけ・Mac のトラックパッド = 倍率を使う） ──
  let gesture: { readonly at: BarsZoom; readonly x: number } | null = null;
  const onGestureStart = (e: Event) => {
    e.preventDefault();
    const now = target.now();
    if (pinch || !now) return;
    gesture = {
      at: now.at,
      x: ((e as GestureLike).clientX ?? leftOf() + now.viewW / 2) - leftOf(),
    };
  };
  const onGestureChange = (e: Event) => {
    e.preventDefault();
    const now = target.now();
    const scale = (e as GestureLike).scale;
    if (pinch || !gesture || !now || scale === undefined) return;
    draw(zoomAt(gesture.at, gesture.at.pitch * scale, gesture.x, now.n, now.viewW));
  };
  const onGestureEnd = (e: Event) => {
    e.preventDefault();
    gesture = null;
  };

  const onClick = (ev: MouseEvent) => {
    if (performance.now() >= guardUntil) return;
    ev.preventDefault();
    ev.stopPropagation();
  };

  const active = { passive: false } as const;
  el.addEventListener('touchstart', onTouchStart, active);
  el.addEventListener('touchmove', onTouchMove, active);
  el.addEventListener('touchend', onTouchEnd);
  el.addEventListener('touchcancel', onTouchEnd);
  el.addEventListener('wheel', onWheel, active);
  el.addEventListener('gesturestart', onGestureStart, active);
  el.addEventListener('gesturechange', onGestureChange, active);
  el.addEventListener('gestureend', onGestureEnd, active);
  el.addEventListener('click', onClick, true);
  return () => {
    cancelAnimationFrame(frame);
    end();
    el.removeEventListener('touchstart', onTouchStart);
    el.removeEventListener('touchmove', onTouchMove);
    el.removeEventListener('touchend', onTouchEnd);
    el.removeEventListener('touchcancel', onTouchEnd);
    el.removeEventListener('wheel', onWheel);
    el.removeEventListener('gesturestart', onGestureStart);
    el.removeEventListener('gesturechange', onGestureChange);
    el.removeEventListener('gestureend', onGestureEnd);
    el.removeEventListener('click', onClick, true);
  };
}

/** 長押しと見なすまでの時間（ミリ秒）と、その間に動いてよい距離（px）。これより動いたら図の移動・ページの送り（#492・C152） */
export const HOLD_MS = 350;
export const HOLD_SLOP = 8;

export interface HoldTarget {
  /** 図の左上からの位置 → 十字線（価格の図の外・LC を選べないときは null） */
  at(x: number, y: number): BarsCross | null;
  /** 十字線を描く・消す */
  show(cross: BarsCross | null): void;
  /** 離した所の価格を選んだ */
  pick(cross: BarsCross): void;
}

/**
 * 1 本の指の長押しで十字線を出し、動かして離した所の価格を選ぶ糊（#492・設計書 C152）。十字線が出るまでは何も止めない（払うと図が動く）。
 * 出た後は図もページも動かさない。2 本目の指・取り消し・図の外で離したときは選ばない
 */
export function attachHold(el: HTMLElement, target: HoldTarget): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let start: { readonly x: number; readonly y: number } | null = null;
  let last = { x: 0, y: 0 };
  let held = false;
  let frame = 0;
  const pos = (t: Touch) => {
    const box = el.getBoundingClientRect();
    return { x: t.clientX - box.left, y: t.clientY - box.top };
  };
  const stop = () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    frame = 0;
    start = null;
    if (held) target.show(null);
    held = false;
  };
  const onStart = (ev: TouchEvent) => {
    stop();
    const t = ev.touches.length === 1 ? ev.targetTouches[0] : undefined;
    if (!t) return;
    start = last = pos(t);
    if (!target.at(last.x, last.y)) {
      start = null;
      return;
    }
    timer = setTimeout(() => {
      held = true;
      target.show(target.at(last.x, last.y));
    }, HOLD_MS);
  };
  const onMove = (ev: TouchEvent) => {
    const t = ev.targetTouches[0];
    if (!start || !t) return;
    last = pos(t);
    if (!held) {
      if (Math.hypot(last.x - start.x, last.y - start.y) > HOLD_SLOP) stop();
      return;
    }
    if (ev.cancelable) ev.preventDefault();
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      target.show(target.at(last.x, last.y));
    });
  };
  const onEnd = (ev: TouchEvent) => {
    const hit = held ? target.at(last.x, last.y) : null;
    // 長押しの後の click（軽く押したのと同じ知らせ）を起こさない
    if (held && ev.cancelable) ev.preventDefault();
    stop();
    if (hit) target.pick(hit);
  };
  /** 長押しのメニュー（Android）を出さない。マウスの右クリックはそのまま */
  const onMenu = (ev: Event) => {
    if (start) ev.preventDefault();
  };
  const active = { passive: false } as const;
  el.addEventListener('touchstart', onStart, { passive: true });
  el.addEventListener('touchmove', onMove, active);
  el.addEventListener('touchend', onEnd, active);
  el.addEventListener('touchcancel', stop);
  el.addEventListener('contextmenu', onMenu);
  return () => {
    stop();
    el.removeEventListener('touchstart', onStart);
    el.removeEventListener('touchmove', onMove);
    el.removeEventListener('touchend', onEnd);
    el.removeEventListener('touchcancel', stop);
    el.removeEventListener('contextmenu', onMenu);
  };
}
