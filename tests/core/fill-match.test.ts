// 約定の突き合わせ（core/fill-match.ts。Issue #364 の AC-1・AC-2・AC-3・AC-5 の組み方の部分）。値はすべて架空。
// 時刻は 12/01 の日本時間を分で数える（M(10, 0) = 10:00）。手数料・損益は行の通貨のまま
import { describe, expect, it } from 'vitest';
import { dedupeFills, type Fill, matchFills } from '../../core/fill-match';
import type { Side } from '../../core/trade';
import { forAll, type Rng } from './helpers/prng';

/** 12/01 HH:MM の分（2026-12-01T00:00 JST = 2026-11-30T15:00Z） */
const DAY0 = Date.UTC(2026, 10, 30, 15, 0) / 60_000;
const M = (h: number, m: number) => DAY0 + h * 60 + m;

let seq = 0;
function f(
  action: Fill['action'],
  side: Side,
  quantity: number,
  price: number,
  minute: number,
  o: Partial<Fill> = {},
): Fill {
  const ref = seq++;
  return {
    ref,
    key: '先物A',
    action,
    side,
    minute,
    price,
    quantity,
    fee: null,
    pnl: null,
    orderType: 'unknown',
    order: [0, ref],
    ...o,
  };
}
const open = (side: Side, q: number, p: number, m: number, o: Partial<Fill> = {}) =>
  f('open', side, q, p, m, o);
const close = (side: Side, q: number, p: number, m: number, o: Partial<Fill> = {}) =>
  f('close', side, q, p, m, o);

describe('例（AC-1・AC-2・AC-3・AC-5）', () => {
  it('E1: 新規買 100 @100 10:00・決済売 100 @99.5 11:00 → L 1 件', () => {
    const a = open('L', 100, 100, M(10, 0));
    const b = close('L', 100, 99.5, M(11, 0), { pnl: -50 });
    const r = matchFills([a, b]);
    expect(r.trades).toEqual([
      {
        key: '先物A',
        side: 'L',
        close: b.ref,
        entries: [{ ref: a.ref, quantity: 100, fee: null }],
        quantity: 100,
        fee: null,
      },
    ]);
    expect(r.held).toEqual([]);
    expect(r.orphans).toEqual([]);
  });

  it('E2: 新規売 10 @200 09:00・決済買 10 @197 09:40 → S 1 件', () => {
    const a = open('S', 10, 200, M(9, 0));
    const b = close('S', 10, 197, M(9, 40));
    const r = matchFills([a, b]);
    expect(r.trades.map((t) => [t.side, t.close, t.entries])).toEqual([
      ['S', b.ref, [{ ref: a.ref, quantity: 10, fee: null }]],
    ]);
  });

  it('E3: 一部の決済 = 決済の行ごとに 1 取引（エントリーはどちらも 09:00 の新規）', () => {
    const a = open('L', 3, 100, M(9, 0));
    const b = close('L', 1, 102, M(10, 0));
    const c = close('L', 2, 99, M(11, 0));
    const r = matchFills([a, b, c]);
    expect(
      r.trades.map((t) => [t.close, t.quantity, t.entries.map((e) => [e.ref, e.quantity])]),
    ).toEqual([
      [b.ref, 1, [[a.ref, 1]]],
      [c.ref, 2, [[a.ref, 2]]],
    ]);
    expect(r.held).toEqual([]);
  });

  it('E4: 買い増し → 取引 1 件・エントリー 2 つ（100 × 1・98 × 1）', () => {
    const a = open('L', 1, 100, M(9, 0));
    const b = open('L', 1, 98, M(9, 30));
    const c = close('L', 2, 101, M(10, 0));
    const r = matchFills([a, b, c]);
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0]?.entries.map((e) => [e.ref, e.quantity])).toEqual([
      [a.ref, 1],
      [b.ref, 1],
    ]);
  });

  it('E5: 古い新規から当てる → 100 → 101、98 → 97', () => {
    const a = open('L', 1, 100, M(9, 0));
    const b = open('L', 1, 98, M(9, 30));
    const c = close('L', 1, 101, M(10, 0));
    const d = close('L', 1, 97, M(11, 0));
    const r = matchFills([a, b, c, d]);
    expect(r.trades.map((t) => [t.close, t.entries.map((e) => e.ref)])).toEqual([
      [c.ref, [a.ref]],
      [d.ref, [b.ref]],
    ]);
  });

  it('E6: 両建て → L と S を別々に組む', () => {
    const a = open('L', 1, 100, M(9, 0));
    const b = open('S', 1, 101, M(9, 10));
    const c = close('L', 1, 102, M(10, 0));
    const d = close('S', 1, 100, M(10, 30));
    const r = matchFills([a, b, c, d]);
    expect(r.trades.map((t) => [t.side, t.entries[0]?.ref, t.close])).toEqual([
      ['L', a.ref, c.ref],
      ['S', b.ref, d.ref],
    ]);
  });

  it('E7: 新規買 2・決済売 1 → 取引 1 件（数量 1）・保有中 1', () => {
    const a = open('L', 2, 100, M(9, 0));
    const b = close('L', 1, 101, M(10, 0));
    const r = matchFills([a, b]);
    expect(r.trades.map((t) => t.quantity)).toEqual([1]);
    expect(r.held).toEqual([{ ref: a.ref, remaining: 1 }]);
  });

  it('E8: 決済だけ → 建てた約定が見つからない決済', () => {
    const b = close('L', 1, 101, M(10, 0));
    expect(matchFills([b])).toEqual({ trades: [], held: [], orphans: [b.ref] });
  });

  it('E9: 新規だけ → 保有中', () => {
    const a = open('L', 1, 100, M(9, 0));
    expect(matchFills([a])).toEqual({
      trades: [],
      held: [{ ref: a.ref, remaining: 1 }],
      orphans: [],
    });
  });

  it('E21: 手数料 = 決済の 10 + 新規の 20 × 1 / 2 → どちらも 20', () => {
    // 1 件目: 10 + 20 × 1/2 = 20、2 件目: 10 + (20 − 10) = 20（最後の当ては残りの額）
    const a = open('L', 2, 100, M(9, 0), { fee: 20 });
    const b = close('L', 1, 101, M(10, 0), { fee: 10 });
    const c = close('L', 1, 102, M(11, 0), { fee: 10 });
    const r = matchFills([a, b, c]);
    expect(r.trades.map((t) => t.fee)).toEqual([20, 20]);
  });

  it('数量の足りない決済は行ごと orphans（新規は減らさない）', () => {
    const a = open('L', 1, 100, M(9, 0));
    const b = close('L', 2, 101, M(10, 0));
    const c = close('L', 1, 102, M(11, 0));
    const r = matchFills([a, b, c]);
    expect(r.orphans).toEqual([b.ref]);
    expect(r.trades.map((t) => t.close)).toEqual([c.ref]);
  });

  it('同じ分の新規と決済は新規を先に数える（新しい順に並ぶ画面）', () => {
    // 画像の上から: 決済売 10:00・新規買 10:00（同じ分）
    const b = close('L', 1, 101, M(10, 0), { order: [0, 0] });
    const a = open('L', 1, 100, M(10, 0), { order: [0, 1] });
    const r = matchFills([b, a]);
    expect(r.trades.map((t) => [t.close, t.entries[0]?.ref])).toEqual([[b.ref, a.ref]]);
    expect(r.orphans).toEqual([]);
  });

  it('鍵が違う行は混ざらない', () => {
    const a = open('L', 1, 100, M(9, 0), { key: '先物B' });
    const b = close('L', 1, 101, M(10, 0));
    const r = matchFills([a, b]);
    expect(r.trades).toEqual([]);
    expect(r.orphans).toEqual([b.ref]);
    expect(r.held).toEqual([{ ref: a.ref, remaining: 1 }]);
  });

  it('0.1 ロットの引き算に誤差を残さない', () => {
    const a = open('L', 0.3, 100, M(9, 0));
    const b = close('L', 0.1, 101, M(10, 0));
    const c = close('L', 0.2, 102, M(11, 0));
    const r = matchFills([a, b, c]);
    expect(r.trades.map((t) => t.entries[0]?.quantity)).toEqual([0.1, 0.2]);
    expect(r.held).toEqual([]);
  });
});

describe('dedupeFills（重なりの除き方）', () => {
  const k = (s: string) => s;
  it('E10: 違う画像の同じ行は 1 行に数える', () => {
    const out = dedupeFills([['新規', '決済'], ['決済']], k);
    expect(out.map((x) => [x.image, x.index])).toEqual([
      [0, 0],
      [0, 1],
    ]);
  });
  it('E11: 同じ画像の同じ 2 行は 2 行', () => {
    expect(dedupeFills([['新規', '新規', '決済']], k)).toHaveLength(3);
  });
  it('同じ 2 行が 2 枚に写っても 2 行（画像ごとの数の最大）', () => {
    const out = dedupeFills(
      [
        ['新規', '新規'],
        ['新規', '新規', '新規'],
      ],
      k,
    );
    expect(out.map((x) => [x.image, x.index])).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
    ]);
  });
});

// ── 性質テスト ──

interface Gen {
  readonly fills: Fill[];
}

function gen(r: Rng): Gen {
  const fills: Fill[] = [];
  let ref = 0;
  const n = r.int(0, 14);
  for (let i = 0; i < n; i++) {
    const action = r.bool(0.5) ? 'open' : 'close';
    fills.push({
      ref: ref++,
      key: r.pick(['先物A', '先物B']),
      action,
      side: r.pick(['L', 'S'] as const),
      minute: M(9, 0) + r.int(0, 6) * 10,
      price: r.int(90, 110),
      quantity: r.pick([0.1, 0.2, 0.3, 1, 2, 3, 5]),
      fee: r.bool(0.7) ? r.int(0, 30) : null,
      pnl: null,
      orderType: 'unknown',
      order: [r.int(0, 2), i],
    });
  }
  return { fills };
}

const r15 = (x: number) => Number(x.toPrecision(12));

describe('性質', () => {
  it('(1)(2)(3)(4) 数量と手数料の和を保ち、エントリーは決済より後にならない', () => {
    forAll(36401, 500, gen, ({ fills }) => {
      const res = matchFills(fills);
      const byRef = new Map(fills.map((x) => [x.ref, x]));
      const used = new Map<number, number>();
      const fees = new Map<number, number>();
      for (const t of res.trades) {
        const c = byRef.get(t.close) as Fill;
        expect(c.action).toBe('close');
        expect(r15(t.entries.reduce((s, e) => s + e.quantity, 0))).toBe(r15(c.quantity));
        for (const e of t.entries) {
          const o = byRef.get(e.ref) as Fill;
          expect(o.action).toBe('open');
          expect(o.minute).toBeLessThanOrEqual(c.minute);
          expect(o.side).toBe(c.side);
          expect(o.key).toBe(c.key);
          used.set(e.ref, (used.get(e.ref) ?? 0) + e.quantity);
          if (e.fee !== null) fees.set(e.ref, (fees.get(e.ref) ?? 0) + e.fee);
        }
        expect(Number.isFinite(t.fee ?? 0)).toBe(true);
        // 取引の手数料: どれか 1 つでも読めなければ null、ほかは決済とエントリーの和（#364 のレビュー N4）
        const parts = [c.fee, ...t.entries.map((e) => e.fee)];
        if (parts.some((x) => x === null)) expect(t.fee).toBeNull();
        else expect(r15(t.fee as number)).toBe(r15((parts as number[]).reduce((s, x) => s + x, 0)));
      }
      const held = new Map(res.held.map((h) => [h.ref, h.remaining]));
      for (const o of fills.filter((x) => x.action === 'open')) {
        expect(r15((used.get(o.ref) ?? 0) + (held.get(o.ref) ?? 0))).toBe(r15(o.quantity));
        if (o.fee !== null && !held.has(o.ref) && used.has(o.ref)) {
          expect(r15(fees.get(o.ref) ?? 0)).toBe(r15(o.fee));
        }
      }
      // 決済の行はちょうど 1 回だけ trades か orphans に出る
      const closes = fills.filter((x) => x.action === 'close').map((x) => x.ref);
      expect([...res.trades.map((t) => t.close), ...res.orphans].sort((a, b) => a - b)).toEqual(
        closes.sort((a, b) => a - b),
      );
    });
  });

  it('(5) 入力の並びを入れ替えても結果が同じ', () => {
    forAll(36402, 300, gen, ({ fills }) => {
      const a = matchFills(fills);
      const b = matchFills([...fills].reverse());
      expect(b).toEqual(a);
    });
  });

  it('(6) L と S を入れ替えると向きだけが入れ替わる', () => {
    forAll(36403, 300, gen, ({ fills }) => {
      const flip = (s: Side): Side => (s === 'L' ? 'S' : 'L');
      const a = matchFills(fills);
      const b = matchFills(fills.map((x) => ({ ...x, side: flip(x.side) })));
      expect(b.trades.map((t) => ({ ...t, side: flip(t.side) }))).toEqual(a.trades);
      expect(b.held).toEqual(a.held);
      expect(b.orphans).toEqual(a.orphans);
    });
  });
});

// ── 建玉の指定で当てる（Issue #392 の AC-4・設計書 C107 の FIFO の例外）。値はすべて架空 ──
// 取引日 D5 = 2027-01-05。決済の行の lot = 新規建日・新規建単価・新規建手数料（+ 新規建消費税）

const D5 = '2027-01-05';
const D6 = '2027-01-06';
const lotOf = (day: string | null, price: number | null, fee: number | null = null) => ({
  day,
  price,
  fee,
});

describe('建玉の指定（#392 の AC-4）', () => {
  it('例 #4: 10:00 38,000 と 11:00 38,050 の新規・新規建単価 38050 の決済 → 11:00 の新規に当て、10:00 は保有中', () => {
    const a = open('L', 1, 38_000, M(10, 0), { day: D5 });
    const b = open('L', 1, 38_050, M(11, 0), { day: D5 });
    const c = close('L', 1, 38_100, M(13, 0), { lot: lotOf(D5, 38_050) });
    const r = matchFills([a, b, c]);
    expect(r.trades.map((t) => t.entries.map((e) => [e.ref, e.quantity]))).toEqual([[[b.ref, 1]]]);
    expect(r.held).toEqual([{ ref: a.ref, remaining: 1 }]);
    expect(r.orphans).toEqual([]);
  });

  it('例 #6: 新規建単価・新規建日に当たる新規が無い → 決済は orphans・新規は保有中のまま', () => {
    const a = open('L', 1, 38_000, M(10, 0), { day: D5 });
    const c = close('L', 1, 38_100, M(13, 0), { lot: lotOf(D5, 37_900) });
    const d = close('L', 1, 38_100, M(13, 0), { lot: lotOf(D6, 38_000) });
    const r = matchFills([a, c, d]);
    expect(r.trades).toEqual([]);
    expect(r.orphans).toEqual([c.ref, d.ref]);
    expect(r.held).toEqual([{ ref: a.ref, remaining: 1 }]);
  });

  it('例 #7: 決済 × 2 に当たる新規が × 1 → 行ごと orphans・新規 × 1 は保有中（一部だけ当てない）', () => {
    const a = open('L', 1, 38_000, M(10, 0), { day: D5 });
    const c = close('L', 2, 38_100, M(13, 0), { lot: lotOf(D5, 38_000) });
    const r = matchFills([a, c]);
    expect(r.trades).toEqual([]);
    expect(r.orphans).toEqual([c.ref]);
    expect(r.held).toEqual([{ ref: a.ref, remaining: 1 }]);
  });

  it('新規建日・新規建単価のどちらかが読めない決済は orphans', () => {
    const a = open('L', 1, 38_000, M(10, 0), { day: D5 });
    const c = close('L', 1, 38_100, M(13, 0), { lot: lotOf(null, 38_000) });
    const d = close('L', 1, 38_100, M(13, 0), { lot: lotOf(D5, null) });
    expect(matchFills([a, c, d]).orphans).toEqual([c.ref, d.ref]);
  });

  it('決済の分より後の新規には当てない（同じ分は当てる）', () => {
    const later = open('L', 1, 38_000, M(13, 1), { day: D5 });
    const c = close('L', 1, 38_100, M(13, 0), { lot: lotOf(D5, 38_000) });
    expect(matchFills([later, c]).orphans).toEqual([c.ref]);
    const same = open('L', 1, 38_000, M(13, 0), { day: D5 });
    const c2 = close('L', 1, 38_100, M(13, 0), { lot: lotOf(D5, 38_000) });
    expect(matchFills([same, c2]).trades).toHaveLength(1);
  });

  it('当たる新規が 2 つ以上なら古い順・数量が足りなければ次の新規へ（夜間の約定 = 取引日で見る）', () => {
    // 取引日 D6 の夜間の新規（約定は 01/05 20:00）と、D6 の日中の新規
    const night = open('L', 1, 38_000, M(20, 0), { day: D6 });
    const day = open('L', 2, 38_000, M(20, 0) + 15 * 60, { day: D6 });
    const c = close('L', 2, 38_100, M(20, 0) + 16 * 60, { lot: lotOf(D6, 38_000) });
    const r = matchFills([day, night, c]);
    expect(r.trades[0]?.entries.map((e) => [e.ref, e.quantity])).toEqual([
      [night.ref, 1],
      [day.ref, 1],
    ]);
    expect(r.held).toEqual([{ ref: day.ref, remaining: 1 }]);
  });

  it('手数料（R8）: 取引 = 決済の行の 11 + 1 と 新規建の 11 + 1 = 24（新規の行の 12 は足さない）', () => {
    // 例 #1: 976 + 24 = 1,000 = (38,100 − 38,000) × 1 × 10
    const a = open('L', 1, 38_000, M(10, 0), { day: D5, fee: 12 });
    const c = close('L', 1, 38_100, M(14, 30), { fee: 12, lot: lotOf(D5, 38_000, 12) });
    const r = matchFills([a, c]);
    expect(r.trades[0]?.fee).toBe(24);
    expect(r.trades[0]?.entries).toEqual([{ ref: a.ref, quantity: 1, fee: 12 }]);
  });

  it('手数料: 2 つの新規に分けて当てると新規建手数料を当てた数量で割り、最後は残り（和 = 新規建手数料）', () => {
    const a = open('L', 1, 38_000, M(10, 0), { day: D5 });
    const b = open('L', 2, 38_000, M(11, 0), { day: D5 });
    const c = close('L', 3, 38_100, M(13, 0), { fee: 30, lot: lotOf(D5, 38_000, 10) });
    const t = matchFills([a, b, c]).trades[0];
    const fees = t?.entries.map((e) => e.fee) as number[];
    expect(fees[0]).toBeCloseTo(10 / 3, 12);
    expect((fees[0] as number) + (fees[1] as number)).toBe(10);
    expect(t?.fee).toBe(40);
    // 新規建手数料が読めなければエントリーも取引も null
    const a2 = open('L', 1, 38_000, M(10, 0), { day: D5, fee: 5 });
    const c2 = close('L', 1, 38_100, M(13, 0), { fee: 30, lot: lotOf(D5, 38_000, null) });
    const t2 = matchFills([a2, c2]).trades[0];
    expect(t2?.entries[0]?.fee).toBeNull();
    expect(t2?.fee).toBeNull();
  });

  it('lot の無い決済は FIFO のまま（同じ列に lot のある決済が混ざっても）', () => {
    const a = open('L', 1, 38_000, M(10, 0), { day: D5 });
    const b = open('L', 1, 38_050, M(11, 0), { day: D5 });
    const c = close('L', 1, 38_100, M(12, 0), { lot: lotOf(D5, 38_050) });
    const d = close('L', 1, 38_100, M(13, 0));
    const r = matchFills([a, b, c, d]);
    expect(r.trades.map((t) => [t.close, t.entries.map((e) => e.ref)])).toEqual([
      [c.ref, [b.ref]],
      [d.ref, [a.ref]],
    ]);
    expect(r.held).toEqual([]);
  });
});

function genLot(r: Rng): Gen {
  const fills: Fill[] = [];
  let ref = 0;
  const n = r.int(0, 14);
  const days = [D5, D6];
  const prices = [100, 101, 102];
  for (let i = 0; i < n; i++) {
    const action = r.bool(0.5) ? 'open' : 'close';
    const base = {
      ref: ref++,
      key: r.pick(['先物A', '先物B']),
      action,
      side: r.pick(['L', 'S'] as const),
      minute: M(9, 0) + r.int(0, 6) * 10,
      price: r.pick(prices),
      quantity: r.pick([0.1, 0.2, 1, 2, 3]),
      fee: r.bool(0.7) ? r.int(0, 30) : null,
      pnl: null,
      orderType: 'unknown',
      order: [r.int(0, 2), i],
    } as const;
    fills.push(
      action === 'open'
        ? { ...base, day: r.pick(days) }
        : {
            ...base,
            lot: {
              day: r.bool(0.9) ? r.pick(days) : null,
              price: r.bool(0.9) ? r.pick(prices) : null,
              fee: r.bool(0.8) ? r.int(0, 20) : null,
            },
          },
    );
  }
  return { fills };
}

describe('性質（建玉の指定。#392）', () => {
  it('当て先は取引日 = 新規建日・価格 = 新規建単価・決済の分以前の新規だけ、数量を保ち、新規建手数料の和を保つ', () => {
    forAll(39201, 500, genLot, ({ fills }) => {
      const res = matchFills(fills);
      const byRef = new Map(fills.map((x) => [x.ref, x]));
      const used = new Map<number, number>();
      for (const t of res.trades) {
        const c = byRef.get(t.close) as Fill;
        expect(r15(t.entries.reduce((s, e) => s + e.quantity, 0))).toBe(r15(c.quantity));
        for (const e of t.entries) {
          const o = byRef.get(e.ref) as Fill;
          expect(o.action).toBe('open');
          expect(o.key).toBe(c.key);
          expect(o.side).toBe(c.side);
          expect(o.minute).toBeLessThanOrEqual(c.minute);
          expect(o.day).toBe(c.lot?.day);
          expect(o.price).toBe(c.lot?.price);
          used.set(e.ref, (used.get(e.ref) ?? 0) + e.quantity);
        }
        const lf = c.lot?.fee ?? null;
        if (lf === null) expect(t.entries.every((e) => e.fee === null)).toBe(true);
        else expect(r15(t.entries.reduce((s, e) => s + (e.fee as number), 0))).toBe(r15(lf));
      }
      const held = new Map(res.held.map((h) => [h.ref, h.remaining]));
      for (const o of fills.filter((x) => x.action === 'open'))
        expect(r15((used.get(o.ref) ?? 0) + (held.get(o.ref) ?? 0))).toBe(r15(o.quantity));
      const closes = fills.filter((x) => x.action === 'close').map((x) => x.ref);
      expect([...res.trades.map((t) => t.close), ...res.orphans].sort((a, b) => a - b)).toEqual(
        closes.sort((a, b) => a - b),
      );
    });
  });

  it('入力の並びを入れ替えても結果が同じ', () => {
    forAll(39202, 300, genLot, ({ fills }) => {
      expect(matchFills([...fills].reverse())).toEqual(matchFills(fills));
    });
  });
});

describe('移す（現引。#393・設計書 C117）', () => {
  // 列 m = 信用の買い・c = 現物の買い。日付だけなので分は日の 0 時（同じ日は同じ分）
  const D = (d: number) => DAY0 + (d - 1) * 1440;
  const move = (q: number, m: number, o: Partial<Fill> = {}) =>
    f('move', 'L', q, 1000, m, { key: 'm', to: 'c', ...o });

  it('例 #4: 新規 200（手数料 0）→ 現引 200（手数料 300）→ 現物売 200（手数料 200）→ 取引 1 件・手数料 500 = 0 + 300 + 200', () => {
    const a = open('L', 200, 1000, D(2), { key: 'm', fee: 0 });
    const mv = move(200, D(4), { fee: 300 });
    const b = close('L', 200, 1100, D(9), { key: 'c', fee: 200 });
    const r = matchFills([a, mv, b]);
    expect(r.trades).toEqual([
      {
        key: 'c',
        side: 'L',
        close: b.ref,
        entries: [{ ref: a.ref, quantity: 200, fee: 300 }],
        quantity: 200,
        fee: 500,
      },
    ]);
    expect(r.held).toEqual([]);
    expect(r.orphans).toEqual([]);
  });

  it('例 #5: 新規 200 → 現引 300（足りない）→ 現引は orphans・何も移さず新規 200 は保有中', () => {
    const a = open('L', 200, 1000, D(2), { key: 'm' });
    const mv = move(300, D(4));
    const b = close('L', 200, 1100, D(9), { key: 'c' });
    const r = matchFills([a, mv, b]);
    expect(r.trades).toEqual([]);
    expect(r.orphans).toEqual([mv.ref, b.ref]);
    expect(r.held).toEqual([{ ref: a.ref, remaining: 200 }]);
  });

  it('2 つの新規から一部を移す: 手数料の割り振り（元の新規の分 + 現引の分。現引の最後の当ては残り）と残りの保有中', () => {
    // 新規 100（手数料 90）・新規 100（手数料 30）→ 現引 150（手数料 100）→ 現物売 150（手数料 0）
    const a = open('L', 100, 1000, D(2), { key: 'm', fee: 90 });
    const a2 = open('L', 100, 1010, D(3), { key: 'm', fee: 30 });
    const mv = move(150, D(4), { fee: 100 });
    const b = close('L', 150, 1100, D(9), { key: 'c', fee: 0 });
    const r = matchFills([a, a2, mv, b]);
    // a: 90（全部）+ 100 × 100 / 150 = 156.67。a2: 30 × 50 / 100 = 15 + 現引の残り 33.33
    const t = r.trades[0];
    expect(t?.entries.map((e) => [e.ref, e.quantity])).toEqual([
      [a.ref, 100],
      [a2.ref, 50],
    ]);
    expect(t?.entries[0]?.fee).toBeCloseTo(90 + 100 * (100 / 150), 9);
    expect(t?.entries[1]?.fee).toBeCloseTo(15 + (100 - 100 * (100 / 150)), 9);
    expect(t?.fee).toBeCloseTo(90 + 15 + 100, 9);
    // 信用の残り 50（a2）だけが保有中
    expect(r.held).toEqual([{ ref: a2.ref, remaining: 50 }]);
  });

  it('同じ日は 新規 → 現引 → 決済（CSV の上からの順によらない）', () => {
    const mv = move(100, D(2), { order: [0, 0] });
    const b = close('L', 100, 1100, D(2), { key: 'c', order: [0, 1] });
    const a = open('L', 100, 1000, D(2), { key: 'm', order: [0, 2] });
    const r = matchFills([mv, b, a]);
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0]?.entries).toEqual([{ ref: a.ref, quantity: 100, fee: null }]);
    expect(r.orphans).toEqual([]);
  });

  it('移した新規は移す先の列の後ろ（先にあった現物の新規から決済に当たる）・どちらかの手数料が読めなければ null', () => {
    const c0 = open('L', 100, 900, D(1), { key: 'c', fee: 10 });
    const a = open('L', 100, 1000, D(2), { key: 'm', fee: null });
    const mv = move(100, D(3), { fee: 50 });
    const b = close('L', 100, 1100, D(9), { key: 'c', fee: 20 });
    const r = matchFills([c0, a, mv, b]);
    expect(r.trades[0]?.entries).toEqual([{ ref: c0.ref, quantity: 100, fee: 10 }]);
    expect(r.trades[0]?.fee).toBe(30);
    expect(r.held).toEqual([{ ref: a.ref, remaining: 100 }]);
    // 現物の列に残ったのは移した新規（手数料 null）。次の決済の手数料は null
    const b2 = close('L', 100, 1100, D(10), { key: 'c', fee: 20 });
    const r2 = matchFills([c0, a, mv, b, b2]);
    expect(r2.trades[1]?.entries).toEqual([{ ref: a.ref, quantity: 100, fee: null }]);
    expect(r2.trades[1]?.fee).toBeNull();
  });

  /** 1 銘柄の信用の新規・現引・現物の新規・2 つの列の決済をでたらめに並べる */
  const genMove = (r: Rng) => {
    const fills: Fill[] = [];
    const n = r.int(1, 12);
    for (let i = 0; i < n; i++) {
      const kind = r.pick(['mOpen', 'move', 'cOpen', 'mClose', 'cClose'] as const);
      const day = r.int(1, 6);
      const q = r.int(1, 4) * 100;
      const fee = r.bool(0.1) ? null : r.int(0, 300);
      const o: Partial<Fill> = { fee, order: [0, i] };
      if (kind === 'mOpen') fills.push(open('L', q, 1000 + day, D(day), { ...o, key: 'm' }));
      else if (kind === 'cOpen') fills.push(open('L', q, 900 + day, D(day), { ...o, key: 'c' }));
      else if (kind === 'move') fills.push(move(q, D(day), o));
      else fills.push(close('L', q, 1100, D(day), { ...o, key: kind === 'mClose' ? 'm' : 'c' }));
    }
    return { fills };
  };

  it('性質: 決済に当てた数量 + 保有中の残り = 新規の数量の和（移した分は二重に数えない）・決済と orphans で行を尽くす', () => {
    forAll(39301, 500, genMove, ({ fills }) => {
      const res = matchFills(fills);
      const opens = fills.filter((x) => x.action === 'open');
      const movedOk = fills.filter((x) => x.action === 'move' && !res.orphans.includes(x.ref));
      const used = res.trades.reduce(
        (s, t) => s + t.entries.reduce((a, e) => a + e.quantity, 0),
        0,
      );
      const held = res.held.reduce((s, h) => s + h.remaining, 0);
      expect(used + held).toBe(opens.reduce((s, o) => s + o.quantity, 0));
      // 決済・移すの行はどれも 1 度だけ（取引か orphans か、移せた）
      const closes = fills.filter((x) => x.action === 'close').map((x) => x.ref);
      const done = [...res.trades.map((t) => t.close), ...res.orphans].sort((a, b) => a - b);
      const all = [...closes, ...fills.filter((x) => x.action === 'move').map((x) => x.ref)];
      expect(done.length + movedOk.length).toBe(all.length);
      // 取引の数量 = 当てたエントリーの数量の和
      for (const t of res.trades)
        expect(t.entries.reduce((s, e) => s + e.quantity, 0)).toBe(t.quantity);
    });
  });

  it('性質: 手数料がすべて読めるとき、取引の手数料の和は行の手数料の和を超えない（割り振りで増えない）', () => {
    forAll(39302, 500, genMove, ({ fills }) => {
      if (fills.some((x) => x.fee === null)) return;
      const res = matchFills(fills);
      const total = fills.reduce((s, x) => s + (x.fee as number), 0);
      const charged = res.trades.reduce((s, t) => s + (t.fee as number), 0);
      expect(charged).toBeLessThanOrEqual(total + 1e-6);
      for (const t of res.trades) expect(t.fee as number).toBeGreaterThanOrEqual(0);
    });
  });

  it('性質: 移すを含まない入力は 移す の列の鍵（to）を足しても結果が同じ・並びを入れ替えても同じ', () => {
    forAll(39303, 300, genMove, ({ fills }) => {
      const plain = fills.filter((x) => x.action !== 'move');
      expect(matchFills(plain.map((x) => ({ ...x, to: 'zzz' })))).toEqual(matchFills(plain));
      expect(matchFills([...fills].reverse())).toEqual(matchFills(fills));
    });
  });
});
