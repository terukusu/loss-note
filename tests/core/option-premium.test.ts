// 足ごとのプレミアムの推移（#464 の R1〜R5・設計書 C142）。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { OptionPosition, OptionQuotes } from '../../core/option-open-pnl';
import { premiumChart, premiumLines } from '../../core/option-premium';
import type { Leg } from '../../core/trade';
import { mulberry32 } from './helpers/prng';

const H = 3_600_000;
const M = 60_000;
/** 2027-01-04（月）日本時間 9 時 */
const T0 = Date.UTC(2027, 0, 4);
const IN = T0 + 10 * M;
const OUT = T0 + 4 * H + 30 * M;
/** k 時間目の最後の気配（:59） */
const at = (k: number) => T0 + (k + 1) * H - M;

interface Spec {
  readonly strike: number;
  readonly side: 'buy' | 'sell';
  readonly in: readonly [number, number];
  readonly out: readonly [number, number];
  readonly month?: string;
  readonly expired?: boolean;
}
const P37: Spec = { strike: 37_000, side: 'buy', in: [260, IN], out: [210, OUT] };
const P36: Spec = { strike: 36_000, side: 'sell', in: [130, IN], out: [100, OUT] };

function build(specs: readonly Spec[]) {
  const legs = specs.map((s, i) => ({
    id: `l${i + 1}`,
    optionType: 'P',
    contractMonth: s.month ?? '2027-01',
    strike: s.strike,
    side: s.side,
    quantity: 1,
    entry: { price: s.in[0], time: s.in[1] },
    exit: s.expired
      ? { price: s.out[0], kind: 'expired' }
      : { price: s.out[0], time: s.out[1], kind: 'closed' },
  })) as unknown as Leg[];
  const position: OptionPosition = {
    legs: specs.map((s, i) => ({
      id: `l${i + 1}`,
      month: s.month ?? '2027-01',
      size: s.side === 'buy' ? 1 : -1,
      open: { price: s.in[0], time: s.in[1] },
      close: { price: s.out[0], time: s.out[1] },
      expired: s.expired === true,
    })),
    entry: Math.min(...specs.map((s) => s.in[1])),
    exit: Math.max(...specs.map((s) => s.out[1])),
    unit: 1000,
    net: 0,
  };
  return { position, lines: premiumLines(position, legs) };
}
type Mids = readonly (number | null | undefined)[];
/** undefined = その足の気配を見ていない（行が無い） */
const quotesOf = (mids: readonly Mids[], times: readonly number[] = [0, 1, 2, 3].map(at)) =>
  ({
    times,
    legs: mids.map((m, i) => ({
      id: `l${i + 1}`,
      points: m.flatMap((mid, k) => (mid === undefined ? [] : [{ time: times[k] as number, mid }])),
    })),
  }) satisfies OptionQuotes;
const MIDS: readonly Mids[] = [
  [200, 220, 180, 205],
  [100, undefined, 100, 98],
];
const chartOf = (specs: readonly Spec[], q: OptionQuotes) => {
  const { position, lines } = build(specs);
  return premiumChart(position, lines, q);
};
const prices = (c: ReturnType<typeof chartOf>) =>
  c?.series.map((s) => s.runs.map((r) => r.map((x) => x.price)));

describe('線と印', () => {
  it('E1: 足ごとの線。気配の無い時間で切り、印は約定の価格', () => {
    const c = chartOf([P37, P36], quotesOf(MIDS));
    expect(prices(c)).toEqual([[[200, 220, 180, 205]], [[100], [100, 98]]]);
    expect(c?.series.map((s) => s.marks.map((m) => [m.kind, m.price, m.x]))).toEqual([
      [
        ['entry', 260, 0],
        ['exit', 210, 1],
      ],
      [
        ['entry', 130, 0],
        ['exit', 100, 1],
      ],
    ]);
    expect(c?.series[1]?.at).toEqual([100, 'none', 100, 98]);
  });

  it('買い手のいない時間（仲値なし）も切る。安い足を 0 とみなさない', () => {
    const c = chartOf(
      [P37, P36],
      quotesOf([
        [8, null, 7, 6],
        [5, 5, 5, 5],
      ]),
    );
    expect(prices(c)?.[0]).toEqual([[8], [7, 6]]);
  });

  it('E3: 先に決済した足は、決済の後を描かない', () => {
    const c = chartOf([P37, { ...P36, out: [90, T0 + 2.5 * H] }], quotesOf(MIDS));
    expect(prices(c)?.[1]).toEqual([[100]]);
    expect(c?.series[1]?.at).toEqual([100, 'none', 'after', 'after']);
  });

  it('後から建てた足は、建てる前を描かない', () => {
    const c = chartOf([P37, { ...P36, in: [130, T0 + 2.5 * H] }], quotesOf(MIDS));
    expect(prices(c)?.[1]).toEqual([[100, 98]]);
    expect(c?.series[1]?.at).toEqual(['before', 'before', 100, 98]);
  });

  it('E7: 満期で消えた足は、最後の気配までの線と、右の端の 0 の印', () => {
    const sq = Date.UTC(2027, 0, 8);
    // 最後の立会は前の日の 16 時（日本時間）まで
    const times = [0, 1, 2, 3, 4, 5, 6].map((k) => Date.UTC(2027, 0, 7) + (k + 1) * H - M);
    const leg: Spec = {
      ...P37,
      in: [260, Date.UTC(2027, 0, 7) + 10 * M],
      out: [0, sq],
      expired: true,
    };
    const c = chartOf([leg], quotesOf([[50, 40, 30, 20, 10, 5, 2]], times));
    expect(prices(c)).toEqual([[[50, 40, 30, 20, 10, 5, 2]]]);
    expect(c?.series[0]?.marks[1]).toEqual({ kind: 'exit', x: 1, price: 0 });
  });

  it('仲値が 1 つも無ければ null。片方だけなら出す（E8）', () => {
    expect(chartOf([P37, P36], quotesOf([[], []], []))).toBeNull();
    expect(chartOf([P37, P36], quotesOf([[null, null], []]))).toBeNull();
    expect(prices(chartOf([P37, P36], quotesOf([[200], []])))).toEqual([[[200]], []]);
  });
});

describe('横軸', () => {
  it('E4: 立会の無い週末を詰めて、つなぐ', () => {
    // 金曜（8 日）の翌朝 5:59 の次は、月曜（11 日）の 8:59
    const start = Date.UTC(2027, 0, 8, 19);
    const times = [
      start + H - M,
      start + 2 * H - M,
      Date.UTC(2027, 0, 10, 23, 59),
      Date.UTC(2027, 0, 11, 0, 59),
    ];
    const leg: Spec = {
      ...P37,
      month: '2027-02',
      in: [260, start + 10 * M],
      out: [210, Date.UTC(2027, 0, 11, 1, 30)],
    };
    const c = chartOf([leg], quotesOf([[200, 210, 220, 230]], times));
    expect(prices(c)).toEqual([[[200, 210, 220, 230]]]);
    const xs = c?.hours.map((h) => h.x) ?? [];
    expect((xs[2] as number) - (xs[1] as number)).toBeCloseTo(
      (xs[1] as number) - (xs[0] as number),
    );
  });

  it('立会の合間（16 時台）に気配が無くても、線を切らない', () => {
    const t = Date.UTC(2027, 0, 4, 5); // 14 時
    const times = [t + H - M, t + 2 * H - M, t + 4 * H - M];
    const leg: Spec = { ...P37, in: [260, t + 10 * M], out: [210, t + 4.5 * H] };
    expect(prices(chartOf([leg], quotesOf([[200, 210, 220]], times)))).toEqual([[[200, 210, 220]]]);
  });

  it('E5: 立会なのに気配の記録が無い 2 時間は、場所を空けて切る', () => {
    const times = [0, 3, 4].map(at);
    const c = chartOf([{ ...P37, out: [210, T0 + 5.5 * H] }], quotesOf([[200, 180, 205]], times));
    expect(prices(c)).toEqual([[[200], [180, 205]]]);
    expect(c?.hours).toHaveLength(5);
    expect(c?.series[0]?.at).toEqual([200, 'none', 'none', 180, 205]);
  });
});

describe('まとめる', () => {
  it('E6: 同じ契約の同じ売買は 1 本。印は足ごと', () => {
    const specs = [P36, { ...P36, in: [150, T0 + 80 * M] as const }];
    const { lines } = build(specs);
    expect(lines).toMatchObject([{ quantity: 2, side: 'sell', strike: 36_000 }]);
    const c = chartOf(specs, quotesOf([MIDS[1] as Mids, MIDS[1] as Mids]));
    expect(c?.series).toHaveLength(1);
    expect(c?.series[0]?.marks.map((m) => m.kind)).toEqual(['entry', 'exit', 'entry', 'exit']);
  });

  it('決済してから建て直すまでは線を切り、「建玉なし」（flat）にする。1 時間の中の建て直しも切る', () => {
    const again = (out: number, back: number) =>
      chartOf(
        [
          { ...P37, out: [210, T0 + out * M] },
          { ...P37, in: [200, T0 + back * M] },
        ],
        quotesOf([
          [200, 220, 180, 205],
          [200, 220, 180, 205],
        ]),
      );
    const c = again(90, 190);
    expect(prices(c)).toEqual([[[200], [205]]]);
    expect(c?.series[0]?.at).toEqual([200, 'flat', 'flat', 205]);
    expect(prices(again(125, 170))).toEqual([
      [
        [200, 220],
        [180, 205],
      ],
    ]);
    // 同じ時刻の乗り換え・重なって持つときは切らない
    expect(prices(again(125, 125))).toEqual([[[200, 220, 180, 205]]]);
    expect(prices(again(170, 125))).toEqual([[[200, 220, 180, 205]]]);
  });

  it('E10: 限月か売買が違えば分ける', () => {
    expect(build([P37, { ...P37, month: '2027-02' }]).lines).toHaveLength(2);
    expect(build([P37, { ...P37, side: 'sell' }]).lines).toHaveLength(2);
  });
});

it('性質: 線の値は応答の仲値だけ・横は 0〜1 で右へ進む・足の並びを替えても同じ', () => {
  const rnd = mulberry32(464);
  for (let n = 0; n < 200; n++) {
    const specs = [37_000, 36_000, 35_000].map((strike, i): Spec => {
      const a = T0 + Math.floor(rnd() * 5 * 60) * M;
      return {
        strike,
        side: i % 2 ? 'sell' : 'buy',
        in: [100, a],
        out: [90, a + Math.floor((1.1 + rnd() * 6) * 60) * M],
      };
    });
    const times = Array.from({ length: 13 }, (_, k) => at(k));
    const mids = specs.map(() =>
      times.map(() => (rnd() < 0.2 ? undefined : rnd() < 0.1 ? null : 1 + Math.floor(rnd() * 300))),
    );
    const c = chartOf(specs, quotesOf(mids, times));
    if (!c) continue;
    c.series.forEach((s, i) => {
      const run = s.runs.flat();
      expect(run.every((q) => (mids[i] as readonly unknown[]).includes(q.price))).toBe(true);
      expect(
        run.every((q, k) => q.x >= 0 && q.x <= 1 && (k === 0 || q.x > (run[k - 1]?.x ?? 0))),
      ).toBe(true);
      expect(s.at.filter((v) => typeof v === 'number')).toEqual(run.map((q) => q.price));
      const [a, b] = [s.marks[0]?.x as number, s.marks[1]?.x as number];
      expect(run.every((q) => q.x > a && q.x < b)).toBe(true);
    });
    const { position, lines } = build(specs);
    const back = premiumChart(position, [...lines].reverse(), quotesOf(mids, times));
    expect(back?.series).toEqual([...c.series].reverse());
  }
});
