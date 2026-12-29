// オプションのポジションの保有中の含み損益（#445 の E14・E16・設計書 C138）。1 時間ごとの気配の仲値から。値はすべて架空
import { describe, expect, it } from 'vitest';
import {
  type OptionPosition,
  type OptionQuotes,
  optionOpenPnl,
  optionOpenPnlLine,
  optionPositionOf,
  THIN_MID,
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
/** 9 時台を 0 とした k 番目の 1 時間の、最後の気配の時刻（10 秒前） */
const at = (k: number) => T0 + (k + 1) * H - 10_000;
const series = (mids: readonly (number | null | undefined)[]) =>
  mids.flatMap((mid, k) => (mid === undefined ? [] : [{ time: at(k), mid }]));
/** 足ごとの仲値（null = 買い手がいない / undefined = 行が無い）。どの時間も、ほかの行使価格の気配はある */
const quotes = (...legs: readonly (readonly (number | null | undefined)[])[]): OptionQuotes => ({
  times: Array.from({ length: Math.max(...legs.map((l) => l.length)) }, (_, k) => at(k)),
  legs: legs.map((mids, i) => ({ id: `l${i + 1}`, points: series(mids) })),
});
const fill = (n: number, mid: number | null = 200) => Array.from({ length: n }, () => mid);

const none = (n: number) => Array.from({ length: n }, () => undefined);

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
    expect(r.loss).toMatchObject({ move: -50_000, time: at(2), approx: true });
    expect(r.profit).toMatchObject({ move: 60_000, time: at(1), approx: true });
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
      { in: [260, IN], out: [300, T0 + 1.5 * H] },
      { in: [100, T0 + 2 * H + 1], out: [90, OUT] },
    ]);
    const q = quotes([240, 999, undefined, undefined], [500, 500, 150, 60]);
    const r = optionOpenPnl(position(t), q);
    if (!r.ok) throw new Error(r.reason);
    // 9 時台 = −20 / 10:30 に決済 = +40（10 時台の気配 999 は使わない）/ 11 時台 = 40 + 50 / 12 時台 = 40 − 40
    expect(r.points.map((p) => p.money)).toEqual([-20_000, 40_000, 90_000, 0]);
  });

  it('満期で消えた足は SQ の 9 時に決済値 0 で終わる', () => {
    const t = stored([{ side: 'sell', in: [50, IN], out: 'expired' }]);
    const p = position(t);
    expect(p.exit).toBe(SQ);
    // 月曜の 9 時台〜木曜の 15 時台（夜は 17 時〜翌 6 時）。最後の気配は 5
    const clock = (k: number) => (9 + k) % 24;
    const mids = Array.from({ length: 79 }, (_, k) =>
      [6, 7, 16].includes(clock(k)) ? undefined : k === 78 ? 5 : 40,
    );
    const points = series(mids);
    const r = optionOpenPnl(p, { times: points.map((x) => x.time), legs: [{ id: 'l1', points }] });
    if (!r.ok) throw new Error(r.reason);
    expect(r.points.at(-1)).toMatchObject({ time: at(78), money: 45_000 });
    expect(r).toMatchObject({ profit: { move: 50_000, time: SQ }, exit: 50_000 });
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
  const FEW = { ok: false, reason: 'fewQuotes' };
  const NONE = { ok: false, reason: 'noQuotes' };

  it('足ごとに 8 割以上の時間に気配があれば計算し、そろわない時間は除く', () => {
    const got = (n: number, missing: number) => {
      const out = T0 + n * H + 60_000;
      const t = stored([
        { in: [260, IN], out: [210, out] },
        { side: 'sell', in: [130, IN], out: [100, out] },
      ]);
      return optionOpenPnl(position(t), quotes(fill(n), [...none(missing), ...fill(n - missing)]));
    };
    const ok = got(10, 2);
    expect(ok.ok && ok.points.length).toBe(8);
    expect(got(10, 3)).toEqual(FEW);
  });

  it('短く持った売りの足に気配が無ければ、ほかの足が足りていても計算しない', () => {
    const t = stored([
      { in: [260, IN], out: [210, T0 + 80 * H + 60_000] },
      {
        side: 'sell',
        quantity: 5,
        in: [50, T0 + 20 * H + 60_000],
        out: [55, T0 + 30 * H + 60_000],
      },
    ]);
    expect(optionOpenPnl(position(t), quotes(fill(80), []))).toEqual(FEW);
    // 気配があれば、その間の含み損が出る（(150 − 50) × 5 × 1,000 = 500,000 と、買いの足の −60）
    const r = optionOpenPnl(position(t), quotes(fill(80), fill(80, 150)));
    expect(r).toMatchObject({ ok: true, loss: { move: -560_000 } });
  });

  it('足が 1 本でも、保有の間の気配の時間に比べて少なければ計算しない', () => {
    const t = stored([{ side: 'sell', in: [100, IN], out: [90, T0 + 80 * H + 60_000] }]);
    expect(optionOpenPnl(position(t), quotes([101, ...none(79)]))).toEqual(FEW);
  });

  it('足ごとには足りても、そろう時間が 8 割に満たなければ計算しない', () => {
    // 3 本の足が 1 割ずつ別の時間に抜ける = そろうのは 7 割
    const legs = [0, 1, 2].map(
      (): LegSpec => ({ in: [100, IN], out: [100, T0 + 10 * H + 60_000] }),
    );
    const mids = [0, 1, 2].map((i) => fill(10).map((m, k) => (k === i ? undefined : m)));
    expect(optionOpenPnl(position(stored(legs)), quotes(...mids))).toEqual(FEW);
  });

  it('表の更新が決済に追い付いていなければ計算しない。夜と昼の間・週末は抜けに数えない', () => {
    // 月曜 9:10 に売り、火曜の 14:01 に決済
    const t = stored([{ side: 'sell', in: [100, IN], out: [90, T0 + 29 * H + 60_000] }]);
    const p = position(t);
    const closed = (k: number) => [6, 7, 16].includes((9 + k) % 24);
    const upTo = (n: number) => {
      const points = series(Array.from({ length: n }, (_, k) => (closed(k) ? undefined : 101)));
      return optionOpenPnl(p, { times: points.map((x) => x.time), legs: [{ id: 'l1', points }] });
    };
    expect(upTo(29).ok).toBe(true);
    expect(upTo(27).ok).toBe(true); // 直近の 2 時間はまだ無い
    expect(upTo(15)).toEqual(FEW); // 夜の途中まで
    // 金曜 15 時台に建て、月曜 9:30 に決済
    const friday = T0 - 3 * 24 * H;
    const w = position(
      stored([{ in: [100, friday + 6 * H + 60_000], out: [90, T0 + 30 * 60_000] }]),
    );
    const times = [6, ...Array.from({ length: 13 }, (_, i) => 8 + i)].map(
      (k) => friday + (k + 1) * H - 10_000,
    );
    const points = times.map((time) => ({ time, mid: 101 }));
    expect(optionOpenPnl(w, { times, legs: [{ id: 'l1', points }] }).ok).toBe(true);
    // 金曜の夜の分が無い
    expect(
      optionOpenPnl(w, {
        times: times.slice(0, 1),
        legs: [{ id: 'l1', points: points.slice(0, 1) }],
      }),
    ).toEqual(FEW);
  });

  describe("保有の途中で気配の記録が抜けている（B1'）", () => {
    const FEW = { ok: false, reason: 'fewQuotes' };
    /** P 1 枚の売り（建値 100・決済 90）。start から hours 時間。skip = 気配を見ていない時間（日本時間の時・何日目か） */
    const run = (start: number, hours: number, skip: (clock: number, day: number) => boolean) => {
      const t = stored([
        { side: 'sell', month: '2027-03', in: [100, start], out: [90, start + hours * H] },
      ]);
      const times = Array.from({ length: hours + 1 }, (_, k) => k).flatMap((k) => {
        const jst = new Date(start + (k + 9) * H);
        const [clock, trade] = [jst.getUTCHours(), new Date(+jst - 7 * H)];
        const open = clock !== 7 && trade.getUTCDay() % 6 !== 0;
        const day = Math.floor(+trade / (24 * H)) - Math.floor((start + 2 * H) / (24 * H));
        return open && !skip(clock, day) ? [Math.floor(start / H + k + 1) * H - 10_000] : [];
      });
      const points = times.map((time) => ({ time, mid: 101 }));
      return optionOpenPnl(position(t), { times, legs: [{ id: 'l1', points }] });
    };
    const all = () => false;

    it('そろっていれば計算する。週末をまたいでもよい', () => {
      expect(run(IN, 24, all).ok).toBe(true);
      expect(run(IN, 14 * 24, all).ok).toBe(true);
    });

    it('夜の立会が丸ごと無い', () => {
      expect(run(IN, 24, (c) => c >= 17 || c < 7)).toEqual(FEW);
    });

    it('14 日のうち最初と最後の 1 時間だけ', () => {
      const t = stored([
        { side: 'sell', month: '2027-03', in: [100, IN], out: [90, IN + 14 * 24 * H] },
      ]);
      const times = [T0 + H - 10_000, T0 + 14 * 24 * H - 10_000 - 2 * H];
      const points = times.map((time) => ({ time, mid: 101 }));
      expect(optionOpenPnl(position(t), { times, legs: [{ id: 'l1', points }] })).toEqual(FEW);
    });

    it('気配の無い平日は 1 日まで休みとみなす。2 日あれば抜け', () => {
      // 月曜 9:10 〜 金曜 9:10
      const without = (...days: number[]) => run(IN, 4 * 24, (_c, d) => days.includes(d));
      expect(without(2).ok).toBe(true);
      expect(without(1, 2)).toEqual(FEW);
    });

    it('約定のあった日は休みとみなさない', () => {
      // 月曜に建てた日の気配が丸ごと無く、火曜の朝の 2 時間だけある
      expect(run(IN, 25, (_c, d) => d === 0)).toEqual(FEW);
    });

    it('年末年始（12/31〜1/3）は抜けに数えない', () => {
      // 2026-12-30（水）9:10 〜 2027-01-05（火）9:10
      const start = Date.UTC(2026, 11, 30) + 10 * 60_000;
      expect(run(start, 6 * 24, (_c, d) => d >= 1 && d <= 4).ok).toBe(true);
    });

    it('短く持った足の間だけ抜けていても、その足で断る', () => {
      const t = stored([
        { month: '2027-03', in: [100, IN], out: [90, IN + 96 * H] },
        {
          side: 'sell',
          month: '2027-03',
          in: [50, T0 + 25 * H + 60_000],
          out: [55, T0 + 30 * H + 60_000],
        },
      ]);
      const times = Array.from({ length: 96 }, (_, k) => k)
        .filter((k) => (k + 9) % 24 !== 7 && !(k >= 25 && k < 30))
        .map((k) => T0 + (k + 1) * H - 10_000);
      const points = times.map((time) => ({ time, mid: 101 }));
      const legs = ['l1', 'l2'].map((id) => ({ id, points }));
      expect(optionOpenPnl(position(t), { times, legs })).toEqual(FEW);
    });
  });

  it('気配が 1 つも無い限月は「この限月は無い」、足だけ無ければ「足りない」', () => {
    const p = position(SPREAD);
    expect(optionOpenPnl(p, { times: [], legs: [] })).toEqual(NONE);
    expect(optionOpenPnl(p, quotes(fill(4), []))).toEqual(FEW);
    expect(optionOpenPnl(p, { ...quotes(fill(4)), legs: [] })).toEqual(FEW);
    // 2 つの限月の片方だけ無い
    const cal = stored([
      { in: [260, IN], out: [210, OUT] },
      { side: 'sell', month: '2027-02', in: [130, IN], out: [100, OUT] },
    ]);
    expect(optionOpenPnl(position(cal), quotes(fill(4), []))).toEqual(NONE);
  });

  it('建てる前に見た気配は使わない（その 1 時間の最後の気配が、建てた時刻より前）', () => {
    const t = stored([{ in: [260, T0 + 55 * 60_000], out: [210, OUT] }]);
    const q = quotes([999, 200, 200, 200]);
    const early = q.legs[0]?.points.map((x, k) => (k === 0 ? { ...x, time: T0 + 50 * 60_000 } : x));
    const r = optionOpenPnl(position(t), { ...q, legs: [{ id: 'l1', points: early ?? [] }] });
    expect(r).toMatchObject({ ok: true, profit: { move: 0 } });
    expect(r.ok && r.points.length).toBe(3);
  });

  it('時ちょうどをまたがない足は、気配が無くても数える（建値と決済値だけ）', () => {
    const t = stored([
      { in: [260, IN], out: [210, OUT] },
      { side: 'sell', in: [50, T0 + 70 * 60_000], out: [55, T0 + 80 * 60_000] },
    ]);
    const r = optionOpenPnl(position(t), quotes(fill(4), []));
    // 10 時台から先は −60 と、決済した足の −5
    expect(r.ok && r.points.map((x) => x.money)).toEqual([-60_000, -65_000, -65_000, -65_000]);
  });
});

describe('買い手のいない時間（仲値なし）', () => {
  /** 買い 1 枚・売り 1 枚。どちらも後ろの半分で買い手がいなくなる。直前の仲値は last */
  const spread = (last: number) => {
    const out = T0 + 10 * H + 60_000;
    const t = stored([
      { in: [30, IN], out: [1, out] },
      { side: 'sell', in: [80, IN], out: [2, out] },
    ]);
    const mids = [...fill(5, last), ...fill(4, null), last];
    return optionOpenPnl(position(t), quotes(mids, mids));
  };

  it('直前の仲値が小さければ、買いの足は 0・売りの足は直前の仲値で数える', () => {
    const r = spread(THIN_MID);
    if (!r.ok) throw new Error(r.reason);
    // 仲値あり (10 − 30) + (80 − 10) = +50 / なし (0 − 30) + (80 − 10) = +40
    expect(r.points.map((x) => x.money)).toEqual([...fill(5, 50_000), ...fill(4, 40_000), 50_000]);
  });

  it('売りの足は、次に分かる仲値も小さいときだけ（売り手が消えた急騰を隠さない）', () => {
    const few = { ok: false, reason: 'fewQuotes' };
    const sell = (mids: (number | null)[]) => {
      const t = stored([
        { side: 'sell', quantity: 5, in: [20, IN], out: [9, T0 + mids.length * H + 60_000] },
      ]);
      return optionOpenPnl(position(t), quotes(mids));
    };
    expect(sell([8, null, null, null, null, null, null])).toEqual(few); // 次が無い
    expect(sell([8, 8, null, null, null, 60])).toEqual(few); // 次が高い
    expect(sell([8, 8, null, null, null, THIN_MID])).toMatchObject({ ok: true });
  });

  it('満期で消えた売りの足は、最後の気配の次を 0 とみなす', () => {
    // 木曜の 9 時台〜15 時台（最終取引日）
    const day = SQ - 24 * H;
    const times = Array.from({ length: 7 }, (_, k) => day + (k + 1) * H - 10_000);
    const points = times.map((time, k) => ({ time, mid: k < 3 ? 2 : null }));
    const got = (out: LegSpec['out']) =>
      optionOpenPnl(position(stored([{ side: 'sell', in: [20, day + 60_000], out }])), {
        times,
        legs: [{ id: 'l1', points }],
      });
    const r = got('expired');
    expect(r.ok && r.points.map((x) => x.money)).toEqual(fill(7, 18_000));
    expect(got([1, day + 6.9 * H])).toEqual({ ok: false, reason: 'fewQuotes' });
  });

  it('直前の仲値が大きい・直前の気配が無ければ、気配なし', () => {
    expect(spread(THIN_MID + 0.5)).toEqual({ ok: false, reason: 'fewQuotes' });
    const t = stored([{ in: [5, IN], out: [1, T0 + 5 * H + 60_000] }]);
    const got = (mids: (number | null)[]) => optionOpenPnl(position(t), quotes(mids));
    expect(got([null, null, 5, 5, 5])).toEqual({ ok: false, reason: 'fewQuotes' });
    expect(got([null, 5, 5, null, 5])).toMatchObject({ ok: true, loss: { move: -5_000 } });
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
    const gap = r.points.filter((x) => x.time !== at(1));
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
      const out = T0 + hours * H + 60_000;
      const legs = Array.from({ length: 1 + Math.floor(rng() * 3) }, (): LegSpec => {
        const open = IN + Math.floor(rng() * hours) * H * 0.5;
        return {
          side: rng() < 0.5 ? 'buy' : 'sell',
          quantity: 1 + Math.floor(rng() * 3),
          in: [50 + Math.floor(rng() * 200), open],
          out: [50 + Math.floor(rng() * 200), out],
        };
      });
      const q = quotes(
        ...legs.map(() => Array.from({ length: hours }, () => 40 + Math.floor(rng() * 300))),
      );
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
