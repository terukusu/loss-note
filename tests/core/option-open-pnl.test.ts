// オプションのポジションの保有中の含み損益（#445 の E14・E16・設計書 C138）。1 時間ごとの気配の仲値から。値はすべて架空
import { describe, expect, it } from 'vitest';
import {
  type LegQuotes,
  type OptionPosition,
  optionOpenPnl,
  optionOpenPnlLine,
  optionPositionOf,
} from '../../core/option-open-pnl';
import type { StoredTrade } from '../../core/record';
import { mulberry32 } from './helpers/prng';

const H = 3_600_000;
/** 2027-01-04 UTC 0 時 = 日本時間 9 時（1 月限の SQ は 8 日の 9 時） */
const T0 = Date.UTC(2027, 0, 4);
const SQ = Date.UTC(2027, 0, 8);

interface LegSpec {
  readonly side?: 'buy' | 'sell';
  readonly type?: 'P' | 'C';
  readonly strike?: number;
  readonly quantity?: number;
  readonly month?: string;
  readonly in: readonly [price: number, time: number | undefined];
  readonly out: readonly [price: number, time: number | undefined] | 'expired';
}

function stored(
  legs: readonly LegSpec[],
  over: Record<string, unknown> = {},
  inst: Record<string, unknown> = {},
): StoredTrade {
  return {
    id: 'o1',
    schemaVersion: 2,
    createdAt: 1,
    updatedAt: 1,
    snapshot: {
      instrument: {
        multiplier: 1000,
        quantityStep: 1,
        priceCurrency: 'JPY',
        underlyingKind: 'index',
        productForm: 'option',
        ...inst,
      },
      capitalYen: 5_000_000,
      riskTolerancePct: 1,
      accountCurrency: 'JPY',
    },
    record: {
      status: 'closed',
      source: 'manual',
      instrumentId: 'i1',
      side: 'S',
      lc: 38_500,
      lcBasis: 'chart',
      stopOrderPlaced: 'unanswered',
      lcDecidedBeforeEntry: true,
      lcMove: { kind: 'none' },
      timeframeChange: 'none',
      entries: [{ price: 38_000, quantity: 1, time: T0 + 10 * 60_000 }],
      exit: { price: 38_200, time: T0 + 6 * H, orderType: 'stop', reason: 'lc', gapSlip: 'no' },
      fees: [],
      lcLossPlanYen: 50_000,
      legs: legs.map((l, i) => ({
        id: `l${i + 1}`,
        optionType: l.type ?? 'P',
        contractMonth: l.month ?? '2027-01',
        strike: l.strike ?? 37_000 - 1_000 * i,
        side: l.side ?? 'buy',
        quantity: l.quantity ?? 1,
        entry: { price: l.in[0], ...(l.in[1] === undefined ? {} : { time: l.in[1] }) },
        exit:
          l.out === 'expired'
            ? { price: 0, time: SQ + 15 * H - 1, kind: 'expired' }
            : {
                price: l.out[0],
                ...(l.out[1] === undefined ? {} : { time: l.out[1] }),
                kind: 'closed',
              },
      })),
      ...over,
    },
  } as unknown as StoredTrade;
}

const IN = T0 + 10 * 60_000; // 9:10
const OUT = T0 + 4 * H + 30 * 60_000; // 13:30
/** E14: P 37,000 を 260 で買い・P 36,000 を 130 で売り。13:30 に 210 / 100 で決済（−50 + 30 = −20 → −20,000 円） */
const SPREAD = stored([
  { in: [260, IN], out: [210, OUT] },
  { side: 'sell', in: [130, IN], out: [100, OUT] },
]);
const quotes = (...series: readonly (readonly (number | null)[])[]): LegQuotes[] =>
  series.map((mids, i) => ({
    id: `l${i + 1}`,
    points: mids.flatMap((mid, k) => (mid === null ? [] : [{ time: T0 + (k + 1) * H, mid }])),
  }));

function position(t: StoredTrade): OptionPosition {
  const got = optionPositionOf(t);
  if (!got?.ok) throw new Error(`計算できるはず: ${got === null ? 'null' : got.reason}`);
  return got.position;
}
const reason = (t: StoredTrade) => {
  const got = optionPositionOf(t);
  return got === null || got.ok ? null : got.reason;
};

describe('最大の含み損・含み益（E14）', () => {
  it('同じ時間の足の値を合わせる。手計算と一致する', () => {
    // 10 時 (200−260)+(130−100) = −30 / 11 時 (200−260)... を 3 点で: −30・+60・−50（× 1,000 円）
    const q = quotes([200, 330, 180, 220], [100, 140, 100, 120]);
    const r = optionOpenPnl(position(SPREAD), q);
    if (!r.ok) throw new Error(r.reason);
    // 10:00 = −60+30 = −30 / 11:00 = 70−10 = +60 / 12:00 = −80+30 = −50 / 13:00 = −40+10 = −30
    expect(r.points.map((p) => p.money)).toEqual([-30_000, 60_000, -50_000, -30_000]);
    expect(r.loss).toMatchObject({ move: -50_000, time: T0 + 3 * H, approx: true });
    expect(r.profit).toMatchObject({ move: 60_000, time: T0 + 2 * H, approx: true });
    expect(r.exit).toBe(-20_000);
    // LC での損失の見込み 50,000 円 = 1R
    expect(position(SPREAD).risk).toBe(50_000);
  });

  it('含み損・含み益が無ければ 0（建てた時刻）', () => {
    const q = quotes([200, 200, 200, 200], [130, 130, 130, 130]);
    const r = optionOpenPnl(position(SPREAD), q);
    expect(r).toMatchObject({ ok: true, profit: { move: 0, time: IN } });
  });

  it('決済の値がいちばん悪ければ、最大の含み損は決済', () => {
    const q = quotes([260, 260, 260, 260], [130, 130, 130, 130]);
    expect(optionOpenPnl(position(SPREAD), q)).toMatchObject({
      loss: { move: -20_000, time: OUT },
    });
  });

  it('決済の値は明細の損益（手数料を除く）', () => {
    const t = stored(
      [
        { in: [260, IN], out: [210, OUT] },
        { side: 'sell', in: [130, IN], out: [100, OUT] },
      ],
      { statementPnlYen: -21_000, fees: [{ label: '手数料', amountYen: 1_500 }] },
    );
    expect(position(t).net).toBe(-19_500);
  });

  it('後から建てた足は建てる前は 0、先に決済した足は決済の値で固定', () => {
    const t = stored([
      { in: [260, IN], out: [300, T0 + 2 * H] },
      { in: [100, T0 + 2 * H + 1], out: [90, OUT] },
    ]);
    const q = quotes([240, 999, null, null], [500, 500, 150, 60]);
    const r = optionOpenPnl(position(t), q);
    if (!r.ok) throw new Error(r.reason);
    // 10 時 = −20 / 11 時 = 決済と同じ時刻 +40（気配 999 は使わない）/ 12 時 = 40 + 50 / 13 時 = 40 − 40
    expect(r.points.map((p) => p.money)).toEqual([-20_000, 40_000, 90_000, 0]);
  });

  it('満期で消えた足は SQ の 9 時に決済値 0 で終わる', () => {
    const t = stored([{ side: 'sell', in: [50, IN], out: 'expired' }]);
    const p = position(t);
    expect(p.exit).toBe(SQ);
    const q = [
      {
        id: 'l1',
        points: [
          { time: SQ - H, mid: 5 },
          { time: SQ, mid: 999 },
        ],
      },
    ];
    expect(optionOpenPnl(p, q)).toMatchObject({
      ok: true,
      points: [{ time: SQ - H, money: 45_000 }],
      profit: { move: 50_000, time: SQ },
      exit: 50_000,
    });
  });

  it('振り返り待ち・LC の無い取引は 1R なし（金額だけ）', () => {
    const {
      lc: _a,
      lcLossPlanYen: _b,
      ...rest
    } = SPREAD.record as unknown as Record<string, never>;
    const {
      side: _c,
      lcDecidedBeforeEntry: _d,
      lcMove: _e,
      timeframeChange: _f,
      ...facts
    } = rest as Record<string, never>;
    const pending = {
      ...SPREAD,
      schemaVersion: 3,
      record: { ...facts, pendingReview: true },
    } as unknown as StoredTrade;
    expect(position(pending)).toMatchObject({ net: -20_000, unit: 1000 });
    expect(position(pending).risk).toBeUndefined();
  });
});

describe('気配の足りないとき（E16）', () => {
  it('気配のある時間の 8 割以上でそろえば計算し、そろわない時間は除く', () => {
    const at = (n: number, missing: number) => {
      const t = stored([
        { in: [260, IN], out: [210, T0 + (n + 1) * H] },
        { side: 'sell', in: [130, IN], out: [100, T0 + (n + 1) * H] },
      ]);
      const mids = Array.from({ length: n }, () => 200);
      return optionOpenPnl(
        position(t),
        quotes(
          mids,
          mids.map((m, i) => (i < missing ? null : m)),
        ),
      );
    };
    const ok = at(10, 2);
    expect(ok.ok && ok.points.length).toBe(8);
    expect(at(10, 3)).toEqual({ ok: false, reason: 'fewQuotes' });
  });

  it('限月の気配が 1 つも無ければ「この限月は無い」、1 本だけ無ければ「足りない」', () => {
    const p = position(SPREAD);
    expect(optionOpenPnl(p, quotes([], []))).toEqual({ ok: false, reason: 'noQuotes' });
    expect(optionOpenPnl(p, [])).toEqual({ ok: false, reason: 'noQuotes' });
    expect(optionOpenPnl(p, quotes([200, 200, 200, 200], []))).toEqual({
      ok: false,
      reason: 'fewQuotes',
    });
    // 2 つの限月の片方だけ無い
    const cal = stored([
      { in: [260, IN], out: [210, OUT] },
      { side: 'sell', month: '2027-02', in: [130, IN], out: [100, OUT] },
    ]);
    expect(optionOpenPnl(position(cal), quotes([200, 200, 200, 200], []))).toEqual({
      ok: false,
      reason: 'noQuotes',
    });
  });
});

describe('記録だけで計算できないと分かる取引', () => {
  const one = (over: Partial<LegSpec> = {}) => [
    { in: [260, IN], out: [210, OUT], ...over } as LegSpec,
  ];
  it.each([
    ['週次の限月', stored(one({ month: '2027-01-15' })), 'noQuotes'],
    ['ミニ', stored(one(), {}, { multiplier: 100 }), 'mini'],
    ['建てた時刻が無い', stored(one({ in: [260, undefined] })), 'entryTime'],
    ['決済の時刻が無い', stored(one({ out: [210, undefined] })), 'exitTime'],
    ['時ちょうどをまたがない', stored(one({ out: [210, T0 + 59 * 60_000] })), 'shortHours'],
    [
      '限月が 3 つ',
      stored(['2027-01', '2027-02', '2027-03'].flatMap((month) => one({ month }))),
      'manyMonths',
    ],
  ])('%s', (_name, t, want) => {
    expect(reason(t)).toBe(want);
  });

  it('口座の通貨が違い、為替が無い', () => {
    const t = stored(one());
    expect(reason({ ...t, snapshot: { ...t.snapshot, accountCurrency: 'USD' } })).toBe('noFx');
  });

  it('SQ の日の形で書かれた月次の限月は受ける', () => {
    expect(reason(stored(one({ month: '2027-01-08' })))).toBeNull();
  });

  it('足の無い取引は対象でない', () => {
    const t = stored(one());
    const { legs: _l, ...record } = t.record as unknown as Record<string, never>;
    expect(optionPositionOf({ ...t, record } as unknown as StoredTrade)).toBeNull();
  });
});

describe('足ごとの線', () => {
  const p = position(SPREAD);
  const q = quotes([200, 330, 180, 220], [100, 140, 100, 120]);
  const r = optionOpenPnl(p, q);
  if (!r.ok) throw new Error(r.reason);
  const bars = (step: number, from: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({ time: from + i * step }));
  const closes = (step: number, from: number, n: number) =>
    optionOpenPnlLine(p, r.points, bars(step, from, n), step).map((x) => x?.close ?? null);

  it('1 時間足: その足の終わりの値。決済の足は決済の値、保有の外は無し', () => {
    // 8 時 / 9 時（イン 9:10）/ 10 / 11 / 12 / 13 時（決済 13:30）/ 14 時
    expect(closes(H, T0 - H, 7)).toEqual([null, -30_000, 60_000, -50_000, -30_000, -20_000, null]);
  });

  it('短い足: 気配のあった時刻から 1 時間だけ同じ値。無い時間はつながない', () => {
    const gap = r.points.filter((x) => x.time !== T0 + 2 * H);
    const m30 = optionOpenPnlLine(p, gap, bars(H / 2, T0, 10), H / 2).map((x) => x?.close ?? null);
    // 9:00〜9:30 の終わりには気配が無い / 9:30〜10:00 と次の 30 分 = −30 / 10:30〜11:30 は無し / 11:30〜
    expect(m30).toEqual([
      null,
      -30_000,
      -30_000,
      null,
      null,
      -50_000,
      -50_000,
      -30_000,
      -30_000,
      -20_000,
    ]);
  });

  it('長い足: 足の中の最後の値と、2 つ以上あれば幅', () => {
    const [first, last] = optionOpenPnlLine(p, r.points, bars(4 * H, T0, 2), 4 * H);
    expect(first).toEqual({ close: -30_000, range: { lo: -50_000, hi: 60_000 } });
    expect(last).toEqual({ close: -20_000, range: null });
  });

  it('決済まで届かない足には、決済の値を書かない', () => {
    expect(closes(H, T0, 4)).toEqual([-30_000, 60_000, -50_000, -30_000]);
  });
});

describe('性質', () => {
  it('最大の含み損 ≤ 線の値・決済・0 ≤ 最大の含み益。買いと売りで符号が逆', () => {
    const rng = mulberry32(445);
    for (let n = 0; n < 200; n++) {
      const hours = 2 + Math.floor(rng() * 20);
      const out = T0 + (hours + 1) * H;
      const legs = Array.from({ length: 1 + Math.floor(rng() * 3) }, (): LegSpec => {
        const open = IN + Math.floor(rng() * hours) * H * 0.5;
        return {
          side: rng() < 0.5 ? 'buy' : 'sell',
          quantity: 1 + Math.floor(rng() * 3),
          in: [50 + Math.floor(rng() * 200), open],
          out: [50 + Math.floor(rng() * 200), out],
        };
      });
      const q = legs.map((_, i) => ({
        id: `l${i + 1}`,
        points: Array.from({ length: hours }, (_, k) => ({
          time: T0 + (k + 1) * H,
          mid: 40 + Math.floor(rng() * 300),
        })),
      }));
      const p = position(stored(legs));
      const r = optionOpenPnl(p, q);
      if (!r.ok) throw new Error(r.reason);
      const step = [H / 2, H, 4 * H][n % 3] as number;
      const line = optionOpenPnlLine(
        p,
        r.points,
        Array.from({ length: 60 }, (_, i) => ({ time: T0 + i * step })),
        step,
      );
      for (const v of [
        0,
        r.exit,
        ...line.flatMap((x) => (x ? [x.close, x.range?.lo ?? 0, x.range?.hi ?? 0] : [])),
      ]) {
        expect(v).toBeGreaterThanOrEqual(r.loss.move);
        expect(v).toBeLessThanOrEqual(r.profit.move);
      }
      const flip = legs.map((l) => ({ ...l, side: l.side === 'buy' ? 'sell' : 'buy' }) as LegSpec);
      const o = optionOpenPnl(position(stored(flip)), q);
      if (!o.ok) throw new Error(o.reason);
      expect(o.loss.move).toBeCloseTo(-r.profit.move, 6);
      expect(o.exit).toBeCloseTo(-r.exit, 6);
    }
  });
});
