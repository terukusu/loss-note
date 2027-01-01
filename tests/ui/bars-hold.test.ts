// 長押しの十字線の糊（lib/bars-gesture.ts の attachHold。#492・設計書 C152 の例 1〜5）
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BarsCross } from '../../ui/src/lib/bars-chart';
import { attachHold, HOLD_MS } from '../../ui/src/lib/bars-gesture';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 16));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** 図の左上 (10, 20)・価格の図は高さ 100 まで。価格 = 200 − y */
function setup(on = true) {
  const el = new EventTarget() as unknown as HTMLElement;
  el.getBoundingClientRect = () => ({ left: 10, top: 20 }) as DOMRect;
  const shown: (BarsCross | null)[] = [];
  const picked: BarsCross[] = [];
  const off = attachHold(el, {
    at: (x, y) => (on && y >= 0 && y <= 100 ? { index: Math.floor(x / 8), price: 200 - y } : null),
    show: (c) => shown.push(c),
    pick: (c) => picked.push(c),
  });
  const fire = (type: string, ...pts: readonly (readonly [number, number])[]) => {
    const touches = pts.map(([x, y]) => ({ clientX: x + 10, clientY: y + 20 }));
    const ev = Object.assign(new Event(type, { cancelable: true }), {
      touches,
      targetTouches: touches,
    });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  };
  return { fire, shown, picked, off };
}

it('例 1: 長押しで十字線が出て、動かして離した所の価格を選ぶ。図もページも動かさず、click も起こさない', () => {
  const t = setup();
  t.fire('touchstart', [40, 50]);
  expect(t.shown).toEqual([]);
  vi.advanceTimersByTime(HOLD_MS);
  expect(t.shown).toEqual([{ index: 5, price: 150 }]);
  expect(t.fire('touchmove', [60, 72])).toBe(true);
  vi.advanceTimersByTime(20);
  expect(t.shown.at(-1)).toEqual({ index: 7, price: 128 });
  expect(t.fire('contextmenu')).toBe(true);
  expect(t.fire('touchend')).toBe(true);
  expect(t.picked).toEqual([{ index: 7, price: 128 }]);
  expect(t.shown.at(-1)).toBeNull();
});

it('例 2・3: 長押しの前に払う・軽く押すは何も止めず、十字線も出さない。少しの揺れは長押しのまま', () => {
  const t = setup();
  t.fire('touchstart', [40, 50]);
  expect(t.fire('touchmove', [55, 50])).toBe(false);
  vi.advanceTimersByTime(HOLD_MS * 2);
  expect(t.fire('touchend')).toBe(false);
  t.fire('touchstart', [40, 50]);
  vi.advanceTimersByTime(100);
  expect(t.fire('touchend')).toBe(false);
  vi.advanceTimersByTime(HOLD_MS * 2);
  expect([t.shown, t.picked]).toEqual([[], []]);
  expect(t.fire('contextmenu')).toBe(false);
  t.fire('touchstart', [40, 50]);
  t.fire('touchmove', [43, 53]);
  vi.advanceTimersByTime(HOLD_MS);
  expect(t.shown).toEqual([{ index: 5, price: 147 }]);
});

it('例 4・5: 図の外で離す・2 本目の指・取り消し・外したときは選ばない', () => {
  const t = setup();
  const hold = () => {
    t.fire('touchstart', [40, 50]);
    vi.advanceTimersByTime(HOLD_MS);
  };
  hold();
  t.fire('touchmove', [40, 130]);
  t.fire('touchend');
  hold();
  t.fire('touchstart', [40, 50], [90, 50]);
  expect(t.shown.at(-1)).toBeNull();
  expect(t.fire('touchmove', [30, 50], [100, 50])).toBe(false);
  t.fire('touchend');
  hold();
  t.fire('touchcancel');
  t.fire('touchend');
  hold();
  t.off();
  expect(t.shown.at(-1)).toBeNull();
  t.fire('touchend');
  expect(t.picked).toEqual([]);
});

it('保存中など LC を選べないときは長押しを始めない', () => {
  const t = setup(false);
  t.fire('touchstart', [40, 50]);
  vi.advanceTimersByTime(HOLD_MS);
  expect(t.fire('touchend')).toBe(false);
  expect([t.shown, t.picked]).toEqual([[], []]);
});
