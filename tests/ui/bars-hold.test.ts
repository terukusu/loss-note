// 長押しの十字線の糊（lib/bars-gesture.ts の attachHold。#492・設計書 C152・C164）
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

/** 図の左上 (10, 20)・高さ 100・幅 200・足の幅 8。価格 = 200 − y。十字線は画面と同じく残す */
function setup(on = true) {
  const el = new EventTarget() as unknown as HTMLElement;
  el.getBoundingClientRect = () => ({ left: 10, top: 20 }) as DOMRect;
  const s = { cross: null as BarsCross | null, picked: [] as BarsCross[], cleared: 0 };
  const off = attachHold<BarsCross>(el, {
    at: (x, y) =>
      on && y >= 0 && y <= 100 && x >= 0 && x <= 200
        ? { index: Math.floor(x / 8), price: 200 - y }
        : null,
    now: () =>
      s.cross && { cross: s.cross, x: s.cross.index * 8 + 4, y: 200 - (s.cross.price ?? 0) },
    show: (c) => {
      s.cross = c;
    },
    pick: (c) => s.picked.push(c),
    clear: () => {
      s.cross = null;
      s.cleared++;
    },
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
  /** 長押しして離す */
  const hold = (x: number, y: number) => {
    fire('touchstart', [x, y]);
    vi.advanceTimersByTime(HOLD_MS);
    return fire('touchend');
  };
  return { s, fire, hold, off };
}

it('長押しで出て、動かして離しても残る。図もページも動かさず、click も起こさない', () => {
  const { s, fire } = setup();
  fire('touchstart', [40, 50]);
  expect(s.cross).toBeNull();
  vi.advanceTimersByTime(HOLD_MS);
  expect(s.cross).toEqual({ index: 5, price: 150 });
  expect(fire('touchmove', [60, 72])).toBe(true);
  vi.advanceTimersByTime(20);
  expect(s.cross).toEqual({ index: 7, price: 128 });
  expect(fire('contextmenu')).toBe(true);
  expect(s.picked).toEqual([]);
  expect(fire('touchend')).toBe(true);
  expect(s.picked).toEqual([{ index: 7, price: 128 }]);
  expect(s.cross).toEqual({ index: 7, price: 128 });
});

it('残った線の近くをつかむと、指との間隔を保って動き、離すたびに選ぶ', () => {
  const { s, fire, hold } = setup();
  hold(44, 50);
  // 横線（y 50）の近く・縦線（x 44）からは遠い所
  fire('touchstart', [150, 60]);
  expect(fire('touchmove', [151, 61])).toBe(true); // 少し動いただけ = まだ動かさない
  vi.advanceTimersByTime(20);
  expect(s.cross).toEqual({ index: 5, price: 150 });
  fire('touchmove', [166, 80]);
  vi.advanceTimersByTime(20);
  expect(s.cross).toEqual({ index: 7, price: 130 });
  fire('touchend');
  expect(s.picked.at(-1)).toEqual({ index: 7, price: 130 });
  // 図の外まで引いたら、最後に見えていた所で止まる
  fire('touchstart', [60, 70]);
  fire('touchmove', [60, 95]);
  vi.advanceTimersByTime(20);
  fire('touchmove', [60, 300]);
  vi.advanceTimersByTime(20);
  fire('touchend');
  expect(s.picked.at(-1)).toEqual({ index: 7, price: 105 });
  expect(s.cleared).toBe(0);
});

it('残っている間: 軽く押すと（線の上でも外でも）消え、click を起こさない。線から離れた所を払うと図が動き、十字線は残る', () => {
  const { s, fire, hold } = setup();
  hold(44, 20);
  fire('touchstart', [150, 80]);
  expect(fire('touchmove', [120, 80])).toBe(false);
  expect(fire('touchend')).toBe(false);
  expect(s.cross).toEqual({ index: 5, price: 180 });
  for (const at of [
    [44, 20],
    [150, 80],
  ] as const) {
    hold(44, 20);
    const n = s.picked.length;
    fire('touchstart', at);
    expect(fire('touchend')).toBe(true);
    expect([s.cross, s.picked.length]).toEqual([null, n]);
  }
  expect(s.cleared).toBe(2);
  // 離れた所の長押しは、そこへ移る
  hold(44, 20);
  hold(150, 80);
  expect(s.cross).toEqual({ index: 18, price: 120 });
});

it('出ていないとき: 長押しの前に払う・軽く押すは何も止めず、何も出さない。少しの揺れは長押しのまま', () => {
  const { s, fire } = setup();
  fire('touchstart', [40, 50]);
  expect(fire('touchmove', [55, 50])).toBe(false);
  vi.advanceTimersByTime(HOLD_MS * 2);
  expect(fire('touchend')).toBe(false);
  fire('touchstart', [40, 50]);
  vi.advanceTimersByTime(100);
  expect(fire('touchend')).toBe(false);
  vi.advanceTimersByTime(HOLD_MS * 2);
  expect(s).toEqual({ cross: null, picked: [], cleared: 0 });
  expect(fire('contextmenu')).toBe(false);
  fire('touchstart', [40, 50]);
  fire('touchmove', [43, 53]);
  vi.advanceTimersByTime(HOLD_MS);
  expect(s.cross).toEqual({ index: 5, price: 147 });
});

it('2 本目の指・取り消し・外したときは、触る前の十字線に戻して選ばない', () => {
  const { s, fire, hold, off } = setup();
  const start = (x: number, y: number) => {
    fire('touchstart', [x, y]);
    vi.advanceTimersByTime(HOLD_MS);
  };
  start(40, 50);
  fire('touchstart', [40, 50], [90, 50]);
  expect(s.cross).toBeNull();
  expect(fire('touchmove', [30, 50], [100, 50])).toBe(false);
  fire('touchend');
  hold(44, 20);
  const kept = s.cross;
  start(150, 80);
  expect(s.cross).not.toEqual(kept);
  fire('touchcancel');
  expect(s.cross).toEqual(kept);
  start(150, 80);
  off();
  expect(s.cross).toEqual(kept);
  fire('touchend');
  expect([s.picked.length, s.cleared]).toEqual([1, 0]);
});

it('保存中と図の外は、長押しを始めない', () => {
  const { s, hold } = setup(false);
  expect(hold(40, 50)).toBe(false);
  const b = setup();
  expect(b.hold(40, 130)).toBe(false);
  expect([s, b.s]).toEqual([
    { cross: null, picked: [], cleared: 0 },
    { cross: null, picked: [], cleared: 0 },
  ]);
});
