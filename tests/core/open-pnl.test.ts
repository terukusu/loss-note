// 保有中の含み損益（#445・設計書 C138）の計算。例の表（Issue の E1〜E12）を手計算の値で、性質を種つきの乱数で確かめる。値はすべて架空
import { describe, expect, it } from 'vitest';
import {
  coversHold,
  type OpenPnl,
  type OpenPnlTrade,
  openPnl,
  openPnlLine,
  openPnlTradeOf,
  type PnlBar,
  shiftAt,
} from '../../core/open-pnl';
import { rMultiple } from '../../core/pnl';
import { type StoredTrade, toTradeInput } from '../../core/record';
import type { TradeInput } from '../../core/trade';
import { rng } from './helpers/prng';
import { fromTradeInput } from './helpers/record';

const M = 60_000;
const M5 = 5 * M;
const T0 = Date.UTC(2026, 10, 10, 10, 0);
/** 10:00 から n 分 */
const at = (n: number) => T0 + n * M;
const bar = (n: number, low: number, high: number, close = (low + high) / 2): PnlBar => ({
  time: at(n),
  low,
  high,
  close,
});

const input = (over: Partial<TradeInput> = {}): TradeInput => ({
  side: 'L',
  instrument: { multiplier: 1, quantityStep: 1, priceInAccountCurrency: true },
  entries: [{ time: at(2), price: 100, quantity: 10 }],
  lc: 98,
  lcBasis: 'chart',
  lcDecidedBeforeEntry: true,
  lcMove: { kind: 'none' },
  timeframeChange: 'none',
  exit: { time: at(22), price: 103, orderType: 'unknown', reason: 'other' },
  capitalYen: 10_000,
  riskTolerancePct: 1,
  ...over,
});
type Stored = Pick<StoredTrade, 'record' | 'snapshot'>;
const factsOf = (t: Stored): OpenPnlTrade => {
  const got = openPnlTradeOf(t);
  if (!got?.ok) throw new Error('計算できる取引のはず');
  return got.trade;
};
const facts = (over: Partial<TradeInput> = {}) => factsOf(fromTradeInput(input(over)));
/** 振り返り待ち（答えの欄を持たない） */
const pendingOf = (s: Stored): Stored => {
  const {
    lc: _lc,
    lcDecidedBeforeEntry: _d,
    lcMove: _m,
    timeframeChange: _t,
    ...rest
  } = s.record as unknown as Record<string, unknown>;
  return { ...s, record: { ...rest, pendingReview: true } as unknown as Stored['record'] };
};
type Ok = Extract<OpenPnl, { ok: true }>;
const ok = (r: OpenPnl): Ok => {
  if (!r.ok) throw new Error(`計算できるはず: ${r.reason}`);
  return r;
};
const inR = (t: OpenPnlTrade, move: number) => move / (t.risk as number);
const inMoney = (t: OpenPnlTrade, move: number) => move * (t.unit as number);

/** E1 の足 */
const E1 = [
  bar(-5, 99, 101),
  bar(0, 99.5, 100.5),
  bar(5, 97, 101),
  bar(10, 98.5, 102),
  bar(15, 101, 104),
  bar(20, 102, 104.5),
  bar(25, 90, 120),
];

describe('例の表', () => {
  it('E1: L。最大の含み損 (97 − 100) × 10 = −30 = −1.5R、最大の含み益 (104 − 100) × 10 = +40 = +2.0R', () => {
    const t = facts();
    const r = ok(openPnl(t, E1, M5));
    // 1R = |100 − 98| × 10 = 20
    expect(t.risk).toBe(20);
    expect(inR(t, r.loss.move)).toBeCloseTo(-1.5, 9);
    expect(inMoney(t, r.loss.move)).toBeCloseTo(-30, 9);
    expect(r.loss.time).toBe(at(5));
    expect(r.loss.approx).toBe(false);
    expect(inR(t, r.profit.move)).toBeCloseTo(2, 9);
    expect(inMoney(t, r.profit.move)).toBeCloseTo(40, 9);
    expect(r.profit.time).toBe(at(15));
    // 決済の足も入れると (104.5 − 100) × 10 = 45 = 2.25R
    expect(r.profit.approx).toBe(true);
    expect(inR(t, r.profit.possible)).toBeCloseTo(2.25, 9);
    expect(inR(t, r.exit)).toBeCloseTo(1.5, 9);
  });

  it('E2: S。最大の含み損 (100 − 101) × 10 = −0.5R、最大の含み益 (100 − 98) × 10 = +1.0R', () => {
    const t = facts({
      side: 'S',
      lc: 102,
      exit: { time: at(12), price: 99, orderType: 'unknown', reason: 'other' },
    });
    const r = ok(openPnl(t, [bar(0, 99.8, 100.2), bar(5, 98, 101), bar(10, 98.9, 99.5)], M5));
    expect(inR(t, r.loss.move)).toBeCloseTo(-0.5, 9);
    expect(inR(t, r.profit.move)).toBeCloseTo(1, 9);
    expect(inR(t, r.exit)).toBeCloseTo(0.5, 9);
  });

  it('E3: 買い増し。前の足は前の数量・後の足は両方の数量で数える', () => {
    const t = facts({
      entries: [
        { time: at(2), price: 100, quantity: 10, lc: 95 },
        { time: at(12), price: 96, quantity: 10, lc: 95 },
      ],
      exit: { time: at(22), price: 98, orderType: 'unknown', reason: 'other' },
    });
    // 1R = 5 × 10 + 1 × 10 = 60
    expect(t.risk).toBe(60);
    const bars = [
      bar(0, 99.5, 100.5),
      bar(5, 96.5, 99.5),
      bar(10, 95.5, 97),
      bar(15, 95.2, 99),
      bar(20, 97.5, 98.5),
    ];
    const r = ok(openPnl(t, bars, M5));
    // (95.2 − 100) × 10 + (95.2 − 96) × 10 = −56
    expect(inMoney(t, r.loss.move)).toBeCloseTo(-56, 9);
    expect(inR(t, r.loss.move)).toBeCloseTo(-56 / 60, 9);
    // (99 − 100) × 10 + (99 − 96) × 10 = +20
    expect(inMoney(t, r.profit.move)).toBeCloseTo(20, 9);
    expect(inR(t, r.profit.move)).toBeCloseTo(1 / 3, 9);
    expect(r.exit).toBeCloseTo(0, 9);
  });

  it('買い増しの足の安値は、どちらの数量でも出ていた分だけを確かな値にし、大きいほうはあり得た最大に入れる', () => {
    const t = facts({
      entries: [
        { time: at(2), price: 100, quantity: 10, lc: 90 },
        { time: at(12), price: 99, quantity: 10, lc: 90 },
      ],
      exit: { time: at(22), price: 101, orderType: 'unknown', reason: 'other' },
    });
    const bars = [
      bar(0, 99.5, 100.5),
      bar(5, 99, 101),
      bar(10, 94, 99.5),
      bar(15, 99, 101),
      bar(20, 100, 101.5),
    ];
    const r = ok(openPnl(t, bars, M5));
    // 前の数量: (94 − 100) × 10 = −60、足した後: −60 + (94 − 99) × 10 = −110
    expect(r.loss.move).toBeCloseTo(-60, 9);
    expect(r.loss.possible).toBeCloseTo(-110, 9);
    expect(r.loss.approx).toBe(true); // 差 50 ÷ 1R 190
  });

  it('E4・E5: 丸ごと保有した足が無ければ計算しない', () => {
    const exit = (n: number) => ({
      time: at(n),
      price: 101,
      orderType: 'unknown' as const,
      reason: 'other' as const,
    });
    for (const n of [4, 7]) {
      expect(openPnl(facts({ exit: exit(n) }), E1, M5)).toEqual({ ok: false, reason: 'tooShort' });
    }
    // 足の始まりちょうどの約定は、秒が分からないので混ざる足（10:05 に建てて 10:10 に決済）
    const t = facts({ entries: [{ time: at(5), price: 100, quantity: 10 }], exit: exit(10) });
    expect(openPnl(t, E1, M5)).toEqual({ ok: false, reason: 'tooShort' });
  });

  it('E6: 足の値が約定より 0.6 高い。両端のずれ −0.6 を足して (98.0 − 100) × 10 = −1.0R、直さなければ −0.7R', () => {
    const t = facts();
    const bars = [
      bar(0, 100.6, 101),
      bar(5, 98.6, 101.5),
      bar(10, 100.5, 102),
      bar(15, 101, 103),
      bar(20, 103.6, 104),
    ];
    const r = ok(openPnl(t, bars, M5));
    expect(r.shifts.map((s) => s.shift)).toEqual([
      expect.closeTo(-0.6, 9),
      expect.closeTo(-0.6, 9),
    ]);
    expect(inR(t, r.loss.move)).toBeCloseTo(-1, 9);
    expect(inR(t, r.loss.raw)).toBeCloseTo(-0.7, 9);
    expect(r.loss.approx).toBe(true);
  });

  it('E7: 振り返り待ちは金額だけ（1R を持たない）', () => {
    const t = factsOf(pendingOf(fromTradeInput(input())));
    expect(t.risk).toBeUndefined();
    const r = ok(openPnl(t, E1, M5));
    expect(inMoney(t, r.loss.move)).toBeCloseTo(-30, 9);
    expect(inMoney(t, r.profit.move)).toBeCloseTo(40, 9);
    // 決済の足を入れた +45 との差 5 は、大きいほうの最大 40 の 10% 以上
    expect(r.profit.approx).toBe(true);
    expect(r.loss.approx).toBe(false);
  });

  it('E8・E9: 外貨は決済の為替、無ければ明細から逆算した為替、どちらも無ければ R だけ', () => {
    const usd = { multiplier: 1, quantityStep: 1, priceInAccountCurrency: false };
    const exit = { time: at(22), price: 103, orderType: 'unknown', reason: 'other' } as const;
    const a = facts({ instrument: usd, exit: { ...exit, fxRate: 150 } });
    expect(inMoney(a, ok(openPnl(a, E1, M5)).loss.move)).toBeCloseTo(-4_500, 6);
    // 明細の損益 4,350 + 手数料 150 = 4,500 = 30 × 為替 150
    const b = facts({ instrument: usd, exit, statementPnlYen: 4_350, feesTotalYen: 150 });
    expect(b.unit).toBeCloseTo(150, 9);
    const c = facts({ instrument: usd, exit });
    expect(c.unit).toBeUndefined();
    expect(inR(c, ok(openPnl(c, E1, M5)).loss.move)).toBeCloseTo(-1.5, 9);
    // LC も為替も無い
    const { lc: _lc, ...noLc } = input({ instrument: usd, exit });
    expect(openPnlTradeOf(fromTradeInput(noLc))).toEqual({ ok: false, reason: 'noUnit' });
  });

  it('E10: 日付だけの決済・日付だけや時刻の無いエントリーは計算しない', () => {
    const s = fromTradeInput(input());
    const dated = { ...s, record: { ...s.record, exit: { ...s.record.exit, dateOnly: true } } };
    expect(openPnlTradeOf(dated as Stored)).toEqual({ ok: false, reason: 'exitTime' });
    for (const e of [
      { price: 100, quantity: 10, day: '2026-11-10' },
      { price: 100, quantity: 10 },
    ]) {
      const t = { ...s, record: { ...s.record, entries: [e] } } as unknown as Stored;
      expect(openPnlTradeOf(t)).toEqual({ ok: false, reason: 'entryTime' });
    }
  });

  it('E11: 足が決済まで届かなければ計算しない', () => {
    const t = facts();
    const hold = { entry: at(2), exit: at(22) };
    expect(coversHold(hold, E1.slice(0, 5), M5)).toBe(false);
    expect(openPnl(t, E1.slice(0, 5), M5)).toEqual({ ok: false, reason: 'notCovered' });
    expect(openPnl(t, E1.slice(2), M5)).toEqual({ ok: false, reason: 'notCovered' });
    expect(openPnl(t, [], M5)).toEqual({ ok: false, reason: 'notCovered' });
    expect(coversHold(hold, E1.slice(1, 6), M5)).toBe(true);
  });

  it('E12: 一度も下回らなければ最大の含み損は 0', () => {
    const t = facts();
    const bars = [
      bar(0, 100, 100.5),
      bar(5, 100.2, 101),
      bar(10, 100.4, 102),
      bar(15, 101, 104),
      bar(20, 102.5, 103.5),
    ];
    const r = ok(openPnl(t, bars, M5));
    expect(r.loss).toMatchObject({ move: 0, time: at(2), approx: false });
  });

  it('オプションの取引（足を持つ・商品の形がオプション）は対象でない', () => {
    const s = fromTradeInput(input());
    expect(
      openPnlTradeOf({ ...s, record: { ...s.record, legs: [] } } as unknown as Stored),
    ).toBeNull();
    const snapshot = {
      ...s.snapshot,
      instrument: { ...s.snapshot.instrument, productForm: 'option' as const },
    };
    expect(openPnlTradeOf({ ...s, snapshot })).toBeNull();
  });

  it('価格が足から 5% を超えて離れていれば計算しない。物差しの違う値で描いた足はいつもおおよそ', () => {
    const t = facts();
    const far = E1.map((b) => ({
      ...b,
      low: b.low * 1.2,
      high: b.high * 1.2,
      close: b.close * 1.2,
    }));
    expect(openPnl(t, far, M5)).toEqual({ ok: false, reason: 'farPrice' });
    const r = ok(openPnl(t, E1, M5, true));
    expect([r.loss.approx, r.profit.approx]).toEqual([true, true]);
  });
});

describe('ずれのつなぎ方', () => {
  it('約定と約定の間は時間で線形、外側は端の値、1 つも無ければ 0', () => {
    const s = [
      { time: 0, shift: 1 },
      { time: 10, shift: 3 },
    ];
    expect([-5, 0, 5, 10, 20].map((t) => shiftAt(s, t))).toEqual([1, 1, 2, 3, 3]);
    expect(shiftAt([], 5)).toBe(0);
  });
});

describe('足ごとの含み損益', () => {
  it('足の終わりの値。決済の足は決済の値・保有の外は無し・幅は丸ごと保有した足だけ', () => {
    const t = facts();
    const line = openPnlLine(t, E1, M5, []);
    expect(line.map((p) => p?.close ?? null)).toEqual([null, 0, -10, 2.5, 25, 30, null]);
    expect(line.map((p) => p?.range ?? null)).toEqual([
      null,
      null,
      { lo: -30, hi: 10 },
      { lo: -15, hi: 20 },
      { lo: 10, hi: 40 },
      null,
      null,
    ]);
  });
  it('決済の前で切れている足の最後は、決済の値ではなく、その足の終わりの値と幅（レビューの再現）', () => {
    // L・イン 100（10:02）・数量 10・LC 98・決済 110（15:00）。11:00 で切れる 5 分足
    const t = facts({
      exit: { time: at(300), price: 110, orderType: 'unknown', reason: 'other' },
    });
    const bars = Array.from({ length: 12 }, (_, i) => bar(i * 5, 99.5, 100.5, 99.8));
    const last = openPnlLine(t, bars, M5, []).at(-1);
    // (99.8 − 100) × 10 = −2
    expect(last?.close).toBeCloseTo(-2, 9);
    expect(last?.range).toEqual({ lo: -5, hi: 5 });
    // 足の抜けた時間に決済したときも、直前の足を決済の値にしない
    const gap = [...bars, bar(400, 109, 111)];
    const line = openPnlLine(t, gap, M5, []);
    expect(line[11]?.close).toBeCloseTo(-2, 9);
    expect(line[12]).toBeNull();
  });
  it('インより後から始まる足の最初は、丸ごと保有した足として終わりの値と幅', () => {
    const t = facts();
    expect(openPnlLine(t, E1.slice(2), M5, [])[0]).toEqual({
      close: -10,
      range: { lo: -30, hi: 10 },
    });
    // 買い増しの後から始まる足は、両方の建玉で数える
    const added = facts({
      entries: [
        { time: at(2), price: 100, quantity: 10 },
        { time: at(7), price: 98, quantity: 10 },
      ],
    });
    // 終値 100.25: (0.25 + 2.25) × 10 = 25
    expect(openPnlLine(added, E1.slice(3), M5, [])[0]?.close).toBeCloseTo(25, 9);
  });
  it('1 本の足の中で建てて決済した粗い時間足でも、決済の値を出す', () => {
    const t = facts();
    expect(openPnlLine(t, [bar(0, 97, 105)], 60 * M, [])).toEqual([{ close: 30, range: null }]);
  });
});

describe('性質', () => {
  const r = rng(445);
  /** 5 分足 60 本と、その中の取引 */
  const scene = () => {
    let p = 100;
    const bars = Array.from({ length: 60 }, (_, i) => {
      const open = p;
      p = open + (r.next() - 0.5) * 2;
      const hi = Math.max(open, p) + r.next();
      return bar(i * 5, Math.min(open, p) - r.next(), hi, p);
    });
    const priceIn = (n: number) => {
      const b = bars[Math.floor(n / 5)] as PnlBar;
      return b.low + r.next() * (b.high - b.low) + (r.bool(0.3) ? r.next() - 0.5 : 0);
    };
    const n0 = r.int(5, 100);
    const n1 = r.int(n0 + 11, 280);
    const adds = r.int(0, 2);
    const side = r.pick(['L', 'S'] as const);
    const lc = side === 'L' ? 80 : 120;
    const times = [n0, ...Array.from({ length: adds }, () => r.int(n0, n1))].sort((a, b) => a - b);
    const entries = times.map((n) => ({
      time: at(n),
      price: priceIn(n),
      quantity: r.int(1, 9),
    })) as unknown as TradeInput['entries'];
    const over: Partial<TradeInput> = {
      side,
      lc,
      entries,
      exit: { time: at(n1), price: priceIn(n1), orderType: 'unknown', reason: 'other' },
    };
    return { bars, over };
  };

  it('最大の含み損 ≤ 0・決済 ≤ 最大の含み益、あり得た最大は外側、決済の R は R 倍数と同じ、NaN なし', () => {
    let seen = 0;
    for (let k = 0; k < 500; k++) {
      const { bars, over } = scene();
      const s = fromTradeInput(input(over));
      const t = factsOf(s);
      const got = openPnl(t, bars, M5);
      if (!got.ok) continue;
      seen++;
      const { loss, profit, exit } = got;
      expect(loss.move).toBeLessThanOrEqual(Math.min(0, exit));
      expect(profit.move).toBeGreaterThanOrEqual(Math.max(0, exit));
      expect(loss.possible).toBeLessThanOrEqual(loss.move);
      expect(profit.possible).toBeGreaterThanOrEqual(profit.move);
      expect(inR(t, exit)).toBeCloseTo(rMultiple(toTradeInput(s)) as number, 9);
      for (const v of [loss.raw, profit.raw, loss.time, profit.time, exit])
        expect(Number.isFinite(v)).toBe(true);
      // 線の点は、あり得た最大の外に出ない（丸ごと保有した足）
      for (const p of openPnlLine(t, bars, M5, got.shifts)) {
        if (!p?.range) continue;
        expect(p.range.lo).toBeGreaterThanOrEqual(loss.possible - 1e-9);
        expect(p.range.hi).toBeLessThanOrEqual(profit.possible + 1e-9);
      }
    }
    expect(seen).toBeGreaterThan(300);
  });

  it('L と S を価格ごと上下に反転すると同じ値、数量を k 倍すると R は同じで金額が k 倍', () => {
    for (let k = 0; k < 200; k++) {
      const { bars, over } = scene();
      const t = facts(over);
      const a = openPnl(t, bars, M5);
      if (!a.ok) continue;
      const flip = (p: number) => 200 - p;
      const mirrored = facts({
        ...over,
        side: over.side === 'L' ? 'S' : 'L',
        lc: flip(over.lc as number),
        entries: (over.entries as TradeInput['entries']).map((e) => ({
          ...e,
          price: flip(e.price),
        })) as unknown as TradeInput['entries'],
        exit: { ...(over.exit as NonNullable<TradeInput['exit']>), price: flip(t.exit.price) },
      });
      const b = ok(
        openPnl(
          mirrored,
          bars.map((x) => ({
            ...x,
            low: flip(x.high),
            high: flip(x.low),
            close: flip(x.close),
          })),
          M5,
        ),
      );
      expect(b.loss.move).toBeCloseTo(a.loss.move, 6);
      expect(b.profit.move).toBeCloseTo(a.profit.move, 6);
      const big = facts({
        ...over,
        entries: (over.entries as TradeInput['entries']).map((e) => ({
          ...e,
          quantity: e.quantity * 3,
        })) as unknown as TradeInput['entries'],
      });
      const c = ok(openPnl(big, bars, M5));
      expect(inR(big, c.loss.move)).toBeCloseTo(inR(t, a.loss.move), 9);
      expect(inMoney(big, c.loss.move)).toBeCloseTo(3 * inMoney(t, a.loss.move), 6);
      expect(c.loss.approx).toBe(a.loss.approx);
    }
  });

  it('約定がすべて足の中なら、直した値と直さない値が同じ', () => {
    const t = facts();
    const got = ok(openPnl(t, E1, M5));
    expect(got.shifts.every((s) => s.shift === 0)).toBe(true);
    expect([got.loss.raw, got.profit.raw]).toEqual([got.loss.move, got.profit.move]);
  });
});
