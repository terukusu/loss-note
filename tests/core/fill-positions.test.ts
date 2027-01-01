// 約定の履歴のオプションの約定の足とポジションの組み方（core/fill-positions.ts。Issue #377 の AC-2・AC-3・例 E1〜E10、#392 の手数料の下限）。
// 値はすべて架空（原資産 XYZ〔架空の指数〕。限月 2027-01 の SQ = 2027-01-08、2027-02 の SQ = 2027-02-12。時刻は日本時間）
import { describe, expect, it } from 'vitest';
import { sqEndOf, sqOpenOf } from '../../core/contract-month';
import { matchFills } from '../../core/fill-match';
import {
  bundleLegs,
  bundleQuantity,
  type FillLeg,
  type FillPosition,
  groupLegs,
  legsOfMatch,
  type OptionFill,
} from '../../core/fill-positions';
import { forAll, type Rng } from './helpers/prng';

/** 日本時間の壁の時計 → epoch ms */
const jst = (y: number, mo: number, d: number, h = 10, mi = 0) =>
  Date.UTC(y, mo - 1, d, h, mi) - 9 * 3_600_000;
const MIN = 60_000;

interface Spec {
  readonly at: number;
  readonly action: 'open' | 'close';
  /** 足の売買（新規買 / 決済売 = buy、新規売 / 決済買 = sell） */
  readonly leg: 'buy' | 'sell';
  readonly pc?: 'P' | 'C';
  readonly strike: number;
  readonly month?: string;
  readonly qty: number;
  readonly price: number;
  readonly fee?: number | null;
  readonly group?: string;
}

function fills(specs: readonly Spec[]): OptionFill[] {
  return specs.map((s, ref) => {
    const group = s.group ?? 'XYZ';
    const option = {
      contractMonth: s.month ?? '2027-01',
      optionType: s.pc ?? 'P',
      strike: s.strike,
    };
    return {
      ref,
      key: `${group}|${option.contractMonth}|${option.optionType}|${option.strike}`,
      group,
      action: s.action,
      side: s.leg === 'buy' ? 'L' : 'S',
      minute: Math.floor(s.at / MIN),
      ms: s.at,
      price: s.price,
      quantity: s.qty,
      fee: s.fee === undefined ? null : s.fee,
      pnl: null,
      orderType: 'limit',
      order: [0, ref],
      option,
    } satisfies OptionFill;
  });
}

function positions(specs: readonly Spec[], rangeEnd?: number): FillPosition[] {
  const f = fills(specs);
  const end = rangeEnd ?? Math.max(...specs.map((s) => s.at));
  return groupLegs(legsOfMatch(matchFills(f), f, end));
}

const legView = (l: FillLeg) => ({
  kind: l.kind,
  side: l.side,
  pc: l.optionType,
  strike: l.strike,
  month: l.contractMonth,
  qty: l.quantity,
  entry: l.entry.price,
  exit: l.exit?.price ?? null,
  exitTime: l.exit?.time ?? null,
});

const E1: readonly Spec[] = [
  {
    at: jst(2026, 12, 1),
    action: 'open',
    leg: 'sell',
    strike: 36000,
    qty: 2,
    price: 120,
    fee: 500,
  },
  { at: jst(2026, 12, 1), action: 'open', leg: 'buy', strike: 35000, qty: 2, price: 60, fee: 500 },
  {
    at: jst(2026, 12, 10, 14),
    action: 'close',
    leg: 'sell',
    strike: 36000,
    qty: 2,
    price: 50,
    fee: 500,
  },
  {
    at: jst(2026, 12, 10, 14),
    action: 'close',
    leg: 'buy',
    strike: 35000,
    qty: 2,
    price: 20,
    fee: 500,
  },
];

describe('足とポジション（AC-2・例 E1〜E8）', () => {
  it('E1: ポジション 1 件・足 2 本（売り 2 120 → 50・買い 2 60 → 20）・新規の手数料は足の分', () => {
    const [p, ...rest] = positions(E1);
    expect(rest).toEqual([]);
    expect(p?.legs.map(legView)).toEqual([
      {
        kind: 'closed',
        side: 'sell',
        pc: 'P',
        strike: 36000,
        month: '2027-01',
        qty: 2,
        entry: 120,
        exit: 50,
        exitTime: jst(2026, 12, 10, 14),
      },
      {
        kind: 'closed',
        side: 'buy',
        pc: 'P',
        strike: 35000,
        month: '2027-01',
        qty: 2,
        entry: 60,
        exit: 20,
        exitTime: jst(2026, 12, 10, 14),
      },
    ]);
    expect(p?.legs.map((l) => l.entryFee)).toEqual([500, 500]);
    expect(p?.start).toBe(jst(2026, 12, 1) / MIN);
    expect(p?.end).toBe(jst(2026, 12, 10, 14) / MIN);
  });

  it('E2: 調整の足（12/05 の C38000）を足しても 1 件・足 3 本', () => {
    const e2: Spec[] = [
      ...E1,
      {
        at: jst(2026, 12, 5, 11),
        action: 'open',
        leg: 'sell',
        pc: 'C',
        strike: 38000,
        qty: 1,
        price: 80,
      },
      {
        at: jst(2026, 12, 10, 14),
        action: 'close',
        leg: 'sell',
        pc: 'C',
        strike: 38000,
        qty: 1,
        price: 30,
      },
    ];
    const ps = positions(e2);
    expect(ps).toHaveLength(1);
    expect(ps[0]?.legs.map((l) => [l.optionType, l.strike])).toEqual([
      ['P', 36000],
      ['P', 35000],
      ['C', 38000],
    ]);
  });

  it('E3: 1 本の新規を 2 回に分けて決済 → 足 2 本（120 → 60 は 12/03・120 → 40 は 12/08）・新規の手数料は割合', () => {
    const ps = positions([
      {
        at: jst(2026, 12, 1),
        action: 'open',
        leg: 'sell',
        strike: 36000,
        qty: 2,
        price: 120,
        fee: 300,
      },
      { at: jst(2026, 12, 3), action: 'close', leg: 'sell', strike: 36000, qty: 1, price: 60 },
      { at: jst(2026, 12, 8), action: 'close', leg: 'sell', strike: 36000, qty: 1, price: 40 },
    ]);
    expect(ps).toHaveLength(1);
    expect(
      ps[0]?.legs.map((l) => [l.quantity, l.entry.price, l.exit?.price, l.exit?.time]),
    ).toEqual([
      [1, 120, 60, jst(2026, 12, 3)],
      [1, 120, 40, jst(2026, 12, 8)],
    ]);
    expect(ps[0]?.legs.map((l) => l.entryFee)).toEqual([150, 150]);
    expect(ps[0]?.end).toBe(jst(2026, 12, 8) / MIN);
  });

  it('E4: 同じ分のロール（決済と別の限月の新規）は切らない → 1 件・足 2 本・決済 01/20', () => {
    const ps = positions([
      { at: jst(2026, 12, 1), action: 'open', leg: 'sell', strike: 36000, qty: 1, price: 100 },
      { at: jst(2026, 12, 28), action: 'close', leg: 'sell', strike: 36000, qty: 1, price: 40 },
      {
        at: jst(2026, 12, 28),
        action: 'open',
        leg: 'sell',
        strike: 35500,
        month: '2027-02',
        qty: 1,
        price: 90,
      },
      {
        at: jst(2027, 1, 20),
        action: 'close',
        leg: 'sell',
        strike: 35500,
        month: '2027-02',
        qty: 1,
        price: 30,
      },
    ]);
    expect(ps).toHaveLength(1);
    expect(ps[0]?.legs).toHaveLength(2);
    expect(ps[0]?.end).toBe(jst(2027, 1, 20) / MIN);
  });

  it('E5: 建玉 0 の後に建て直す → 2 件', () => {
    const ps = positions([
      { at: jst(2026, 12, 1), action: 'open', leg: 'sell', strike: 36000, qty: 1, price: 100 },
      { at: jst(2026, 12, 3, 13), action: 'close', leg: 'sell', strike: 36000, qty: 1, price: 60 },
      { at: jst(2026, 12, 3, 14), action: 'open', leg: 'sell', strike: 36000, qty: 1, price: 70 },
      { at: jst(2026, 12, 5), action: 'close', leg: 'sell', strike: 36000, qty: 1, price: 50 },
    ]);
    expect(ps.map((p) => p.legs.length)).toEqual([1, 1]);
  });

  it('E6: 別の日に足した足も 1 件（建てた日では分けない）', () => {
    const ps = positions([
      { at: jst(2026, 12, 1), action: 'open', leg: 'sell', strike: 36000, qty: 1, price: 100 },
      { at: jst(2026, 12, 2), action: 'open', leg: 'buy', strike: 35000, qty: 1, price: 40 },
      { at: jst(2026, 12, 5), action: 'close', leg: 'sell', strike: 36000, qty: 1, price: 50 },
      { at: jst(2026, 12, 5), action: 'close', leg: 'buy', strike: 35000, qty: 1, price: 10 },
    ]);
    expect(ps).toHaveLength(1);
    expect(ps[0]?.legs).toHaveLength(2);
  });

  it('E7: 決済の無い足は SQ（01/08 9 時）≤ 範囲の終わり（01/15）なら満期で消滅（決済値 0・SQ の日の終わり）', () => {
    const end = jst(2027, 1, 15);
    const ps = positions(
      [
        {
          at: jst(2026, 12, 20),
          action: 'open',
          leg: 'sell',
          strike: 34000,
          qty: 1,
          price: 50,
          fee: 200,
        },
      ],
      end,
    );
    expect(ps[0]?.legs.map(legView)).toEqual([
      {
        kind: 'expired',
        side: 'sell',
        pc: 'P',
        strike: 34000,
        month: '2027-01',
        qty: 1,
        entry: 50,
        exit: 0,
        exitTime: sqEndOf('2027-01'),
      },
    ]);
    expect(sqEndOf('2027-01')).toBe(Date.UTC(2027, 0, 9) - 9 * 3_600_000 - 1);
    // 満期で消える足は SQ の日の 9 時に建玉から出る・新規の手数料は全部
    expect(ps[0]?.end).toBe((sqOpenOf('2027-01') as number) / MIN);
    expect(ps[0]?.legs[0]?.entryFee).toBe(200);
  });

  it('E8: 満期で消えた買いと 01/05 に決済した売りで 1 件', () => {
    const ps = positions(
      [
        { at: jst(2026, 12, 20), action: 'open', leg: 'buy', strike: 34000, qty: 1, price: 30 },
        { at: jst(2026, 12, 20), action: 'open', leg: 'sell', strike: 35000, qty: 1, price: 70 },
        { at: jst(2027, 1, 5), action: 'close', leg: 'sell', strike: 35000, qty: 1, price: 20 },
      ],
      jst(2027, 1, 15),
    );
    expect(ps).toHaveLength(1);
    expect(ps[0]?.legs.map((l) => [l.kind, l.side])).toEqual([
      ['expired', 'buy'],
      ['closed', 'sell'],
    ]);
  });

  it('E9・E10: SQ が範囲の終わりより後の決済の無い足は保有中（ポジションの end は終わらない）', () => {
    const e9 = positions(
      [
        {
          at: jst(2027, 1, 10),
          action: 'open',
          leg: 'sell',
          strike: 34000,
          month: '2027-02',
          qty: 1,
          price: 50,
        },
      ],
      jst(2027, 1, 15),
    );
    expect(e9[0]?.legs[0]?.kind).toBe('held');
    expect(e9[0]?.legs[0]?.exit).toBeNull();
    expect(e9[0]?.end).toBe(Number.POSITIVE_INFINITY);
    const e10 = positions(
      [
        { at: jst(2027, 1, 5), action: 'open', leg: 'sell', strike: 36000, qty: 1, price: 50 },
        { at: jst(2027, 1, 6), action: 'close', leg: 'sell', strike: 36000, qty: 1, price: 20 },
        {
          at: jst(2027, 1, 5),
          action: 'open',
          leg: 'buy',
          strike: 34000,
          month: '2027-02',
          qty: 1,
          price: 30,
        },
      ],
      jst(2027, 1, 15),
    );
    expect(e10).toHaveLength(1);
    expect(e10[0]?.legs.map((l) => l.kind).sort()).toEqual(['closed', 'held']);
  });

  it('建玉の指定（#392）で割り振った新規建手数料が新規の行の手数料を超えても、満期で消えた足の手数料は 0 未満にしない', () => {
    // 新規 2 枚の行の手数料 100、1 枚を決済した行の新規建手数料 120（会社の丸めの例）→ 残りの 1 枚は満期で消滅・手数料 0
    const f = fills([
      {
        at: jst(2026, 12, 1),
        action: 'open',
        leg: 'buy',
        strike: 36000,
        qty: 2,
        price: 120,
        fee: 100,
      },
      {
        at: jst(2026, 12, 4),
        action: 'close',
        leg: 'buy',
        strike: 36000,
        qty: 1,
        price: 50,
        fee: 0,
      },
    ]).map((x, i) =>
      i === 0
        ? { ...x, day: '2026-12-01' }
        : { ...x, lot: { day: '2026-12-01', price: 120, fee: 120 } },
    );
    const legs = legsOfMatch(matchFills(f), f, jst(2027, 1, 15));
    expect(legs.map((l) => [l.kind, l.quantity, l.entryFee])).toEqual([
      ['closed', 1, 120],
      ['expired', 1, 0],
    ]);
  });

  it('FIFO の道（建玉の指定なし）は残りの手数料に下限を掛けない（負の手数料の読み違いは負のまま = 本文の検査で止める）', () => {
    const f = fills([
      {
        at: jst(2026, 12, 1),
        action: 'open',
        leg: 'buy',
        strike: 36000,
        qty: 1,
        price: 120,
        fee: -10,
      },
    ]);
    const legs = legsOfMatch(matchFills(f), f, jst(2027, 1, 15));
    expect(legs.map((l) => [l.kind, l.entryFee])).toEqual([['expired', -10]]);
  });

  it('別の銘柄の足は混ぜない', () => {
    const ps = positions([
      E1[0] as Spec,
      { ...(E1[2] as Spec) },
      {
        at: jst(2026, 12, 2),
        action: 'open',
        leg: 'sell',
        strike: 36000,
        qty: 1,
        price: 10,
        group: 'ABC',
      },
      {
        at: jst(2026, 12, 3),
        action: 'close',
        leg: 'sell',
        strike: 36000,
        qty: 1,
        price: 5,
        group: 'ABC',
      },
    ]);
    expect(ps.map((p) => [p.group, p.legs.length])).toEqual([
      ['XYZ', 1],
      ['ABC', 1],
    ]);
  });
});

/** 1 日 = day（1 が 12/01）・h:m */
const at = (day: number, h: number, m = 0) => jst(2026, 12, day, h, m);
type LegSpec = readonly [
  leg: 'buy' | 'sell',
  strike: number,
  open: number,
  close: number | null,
  qty?: number,
  month?: string,
];
/** 足ごとの約定（値段は決まった架空の値）→ ポジションごとの [売買, 行使価格] */
function grouped(list: readonly LegSpec[], rangeEnd?: number) {
  const specs = list.flatMap(([leg, strike, open, close, qty = 1, month = '2027-01']) => [
    { at: open, action: 'open' as const, leg, strike, month, qty, price: 100 },
    ...(close === null
      ? []
      : [{ at: close, action: 'close' as const, leg, strike, month, qty, price: 50 }]),
  ]);
  return positions(specs, rangeEnd).map((p) => p.legs.map((l) => `${l.side} ${l.strike}`));
}

describe('まとめ方（#450・C134）', () => {
  const SELL = 'sell 36000';
  const BUY = 'buy 35000';
  it.each<[string, readonly LegSpec[], string[][]]>([
    [
      'E1: 同じ期間に持っていた別の狙いの足は混ぜない',
      [
        ['buy', 35000, at(1, 9), at(8, 10)],
        ['buy', 35000, at(1, 10), at(8, 10)],
        ['buy', 35000, at(1, 11), at(8, 10)],
        ['buy', 34000, at(1, 20), at(14, 10)],
        ['sell', 33000, at(1, 20, 30), at(14, 10, 5), 2],
      ],
      [
        [BUY, BUY, BUY],
        ['buy 34000', 'sell 33000'],
      ],
    ],
    [
      'E2: 5 分後のロールは 1 件',
      [
        ['sell', 36000, at(1, 10), at(3, 10)],
        ['sell', 35500, at(3, 10, 5), at(6, 10)],
      ],
      [[SELL, 'sell 35500']],
    ],
    [
      'E3: 11 分後なら別の件',
      [
        ['sell', 36000, at(1, 10), at(3, 10)],
        ['sell', 35500, at(3, 10, 11), at(6, 10)],
      ],
      [[SELL], ['sell 35500']],
    ],
    [
      'E4: 同じ物の建て直しは別の件',
      [
        ['sell', 36000, at(1, 10), at(3, 13)],
        ['sell', 36000, at(3, 13, 5), at(6, 10)],
      ],
      [[SELL], [SELL]],
    ],
    [
      'E5: 片方だけ先に決済',
      [
        ['sell', 36000, at(1, 10), at(3, 10)],
        ['buy', 35000, at(1, 10), at(8, 10)],
      ],
      [[SELL, BUY]],
    ],
    [
      'E6: 次の日に買いを足し、別の日に決済（裸の売りを残さない）',
      [
        ['sell', 36000, at(1, 10), at(5, 10)],
        ['buy', 35000, at(2, 10), at(9, 10)],
      ],
      [[SELL, BUY]],
    ],
    [
      'E7: 日をまたいだ買いどうしは別の件',
      [
        ['buy', 36000, at(1, 10), at(5, 10)],
        ['buy', 35000, at(3, 10), at(9, 10)],
      ],
      [['buy 36000'], [BUY]],
    ],
    [
      'E8: 売りの相手の買いが替わった',
      [
        ['sell', 36000, at(1, 10), at(9, 10)],
        ['buy', 35000, at(1, 10), at(4, 10)],
        ['buy', 34000, at(4, 12), at(8, 10)],
      ],
      [[SELL, BUY, 'buy 34000']],
    ],
    [
      '相手の限月が売りより先に終わる買いは、裸の売りの相手にしない',
      [
        ['sell', 36000, at(1, 10), at(9, 10), 1, '2027-02'],
        ['buy', 35000, at(2, 10), at(5, 10), 1, '2027-01'],
      ],
      [[SELL], [BUY]],
    ],
    [
      '同時に持っていた時間が 60 分ちょうどの買いは相手にしない',
      [
        ['sell', 36000, at(1, 10), at(5, 10)],
        ['buy', 35000, at(5, 9), at(9, 10)],
      ],
      [[SELL], [BUY]],
    ],
    [
      '新規の差は 60 分まで（買いどうし）',
      [
        ['buy', 36000, at(1, 10), at(5, 10)],
        ['buy', 35000, at(1, 11), at(9, 10)],
        ['buy', 34000, at(1, 12, 1), at(12, 10)],
      ],
      [['buy 36000', BUY], ['buy 34000']],
    ],
  ])('%s', (_n, list, want) => {
    expect(grouped(list)).toEqual(want);
    const sets = (g: string[][]) => g.map((x) => [...x].sort());
    expect(sets(grouped([...list].reverse()))).toEqual(sets(want));
  });

  it('保有中の売りは、別の日に建てて決済した買いを巻き込まない（#456）', () => {
    const month = '2027-06';
    const s = { leg: 'sell', strike: 36000, qty: 1, month } as const;
    const b = { leg: 'buy', strike: 35000, qty: 1, month } as const;
    const list: Spec[] = [
      { ...s, at: at(1, 10), action: 'open', price: 120 },
      { ...b, at: at(2, 10), action: 'open', price: 50 },
      { ...b, at: at(9, 10), action: 'close', price: 40 },
    ];
    expect(positions(list).map((p) => p.legs.map((l) => l.kind))).toEqual([['held'], ['closed']]);
    // 売りも決済していれば、前と同じく 1 件
    expect(
      positions([...list, { ...s, at: at(12, 10), action: 'close', price: 60 }]).map((p) =>
        p.legs.map((l) => l.kind),
      ),
    ).toEqual([['closed', 'closed']]);
    // 決済済みの売りの相手の買いが保有中なら 1 件のまま（裸の売りとして取り込まない）
    expect(
      positions([
        { ...s, at: at(1, 10), action: 'open', price: 120 },
        { ...s, at: at(9, 10), action: 'close', price: 60 },
        { ...b, at: at(2, 10), action: 'open', price: 50 },
      ]).map((p) => p.legs.length),
    ).toEqual([2]);
  });

  it('E20: 長く持った売りの相手は、足 10 本まで（11 本以上になる件とは 1 件にしない。取り込めない件を作らない）', () => {
    const buysOf = (n: number): Spec[] =>
      Array.from({ length: n }, (_, i) => {
        const b = { leg: 'buy', strike: 35000 - i * 100, qty: 1 } as const;
        return [
          { ...b, at: at(2 + i, 10), action: 'open', price: 50 },
          { ...b, at: at(2 + i, 15), action: 'close', price: 40 },
        ] satisfies Spec[];
      }).flat();
    const s = { leg: 'sell', strike: 36000, qty: 1, month: '2027-01' } as const;
    const sell: Spec[] = [
      { ...s, at: at(1, 10), action: 'open', price: 120 },
      { ...s, at: at(31, 10), action: 'close', price: 50 },
    ];
    const sizes = (n: number) => positions([...sell, ...buysOf(n)]).map((p) => p.legs.length);
    expect(sizes(5)).toEqual([6]);
    expect(sizes(9)).toEqual([10]);
    expect(sizes(12)).toEqual([10, 1, 1, 1]);
  });

  it('E9: 別の日に建てた買いがどちらも満期で消滅しても 1 件にしない', () => {
    expect(
      grouped(
        [
          ['buy', 36000, at(1, 10), null],
          ['buy', 35000, at(3, 10), null],
        ],
        jst(2027, 1, 15),
      ),
    ).toEqual([['buy 36000'], [BUY]]);
  });

  it('E10: 同じ約定の分割は 1 まとまり・2 枚。建値・時刻・決済値のどれかが違えば別', () => {
    const one = (over: Partial<Spec>, close: Partial<Spec> = {}): Spec[] => [
      { at: at(1, 10), action: 'open', leg: 'buy', strike: 35000, qty: 1, price: 50, ...over },
      { at: at(5, 10), action: 'close', leg: 'buy', strike: 35000, qty: 1, price: 60, ...close },
    ];
    const bundles = (specs: readonly Spec[]) =>
      positions(specs).flatMap((p) => bundleLegs(p.legs).map(bundleQuantity));
    expect(bundles([...one({}), ...one({})])).toEqual([2]);
    expect(bundles([...one({}), ...one({ price: 51 })])).toEqual([1, 1]);
    expect(bundles([...one({}), ...one({ at: at(1, 10, 1) })])).toEqual([1, 1]);
    expect(bundles([...one({}), ...one({}, { price: 61 })])).toEqual([1, 1]);
  });
});

// ── 性質: どの並べ方の入力でも、足の枚数の和 = 新規の数量の和。売りの足は相手の買いを別の件に残さない ──

const DAY0 = jst(2026, 12, 1, 9);
const STRIKES = [34000, 35000, 36000] as const;
const MONTHS = ['2027-01', '2027-02'] as const;

function gen(r: Rng): { specs: Spec[]; rangeEnd: number } {
  const specs: Spec[] = [];
  const n = r.int(1, 8);
  for (let i = 0; i < n; i++) {
    const at = DAY0 + r.int(0, 50) * 6 * 3_600_000 + r.int(0, 3) * MIN;
    const leg = r.pick(['buy', 'sell'] as const);
    const strike = r.pick(STRIKES);
    const month = r.pick(MONTHS);
    const pc = r.pick(['P', 'C'] as const);
    const group = r.pick(['XYZ', 'ABC'] as const);
    const qty = r.int(1, 4);
    specs.push({ at, action: 'open', leg, strike, month, pc, qty, price: r.int(1, 200), group });
    // 決済を 0〜2 回（足りない・別の時刻）
    const closes = r.int(0, 2);
    for (let k = 0; k < closes; k++) {
      specs.push({
        at: at + r.int(0, 30) * 6 * 3_600_000,
        action: 'close',
        leg,
        strike,
        month,
        pc,
        qty: r.int(1, qty),
        price: r.int(0, 200),
        group,
      });
    }
  }
  const rangeEnd = DAY0 + r.int(10, 60) * 24 * 3_600_000;
  // 並べ方を混ぜる
  for (let i = specs.length - 1; i > 0; i--) {
    const j = r.int(0, i);
    [specs[i], specs[j]] = [specs[j] as Spec, specs[i] as Spec];
  }
  return { specs, rangeEnd };
}

const round = (x: number) => Number(x.toPrecision(12));

describe('性質（AC-3）', () => {
  it('足の枚数の和 = 新規の数量の和（まとめた後も）・足は互いに素で和集合は全足・裸の売りの相手が別の件に残らない', () => {
    forAll(37701, 600, gen, ({ specs, rangeEnd }) => {
      const f = fills(specs);
      const legs = legsOfMatch(matchFills(f), f, rangeEnd);
      const ps = groupLegs(legs);
      const opened = specs.filter((s) => s.action === 'open').reduce((n, s) => n + s.qty, 0);
      const inPositions = ps.flatMap((p) => p.legs);
      expect(round(inPositions.reduce((n, l) => n + l.quantity, 0))).toBe(round(opened));
      expect(new Set(inPositions.map((l) => l.key)).size).toBe(legs.length);
      expect(inPositions.length).toBe(legs.length);
      for (const p of ps) {
        const bundles = bundleLegs(p.legs);
        expect(bundles.flat().length).toBe(p.legs.length);
        expect(round(bundles.reduce((n, b) => n + bundleQuantity(b), 0))).toBe(
          round(p.legs.reduce((n, l) => n + l.quantity, 0)),
        );
        // 相手の買いが 1 本も無い売りがあれば、同じ銘柄の別の件に、60 分を超えて同時に持っていた相手の買いは無い
        const mate = (b: FillLeg, x: FillLeg) =>
          b.side === 'buy' && b.optionType === x.optionType && b.contractMonth >= x.contractMonth;
        for (const x of p.legs.filter((l) => l.side === 'sell')) {
          if (p.legs.some((b) => mate(b, x))) continue;
          const held = (o: (typeof ps)[number]) => o.legs.some((l) => l.kind === 'held');
          for (const q of ps.filter(
            (o) =>
              o !== p &&
              // 保有中の売りの件は、決済済みだけの件を巻き込まない（#456）
              !(held(p) && !held(o)) &&
              o.group === p.group &&
              // 合わせて 11 本以上になる件とは 1 件にしない（E20）
              bundleLegs([...p.legs, ...o.legs]).length <= 10,
          ))
            for (const b of q.legs.filter((l) => mate(l, x)))
              expect(
                Math.min(b.until, x.until) - Math.max(b.entry.time, x.entry.time) / MIN,
              ).toBeLessThanOrEqual(60);
        }
        expect(new Set(p.legs.map((l) => l.group)).size).toBe(1);
      }
    });
  });

  it('入力の行の並べ替えで足とポジションが変わらない（ref・画像の並びの補いを除いて）', () => {
    forAll(37702, 300, gen, ({ specs, rangeEnd }) => {
      const shape = (list: readonly Spec[]) =>
        positions(list, rangeEnd).map((p) =>
          p.legs
            .map((l) => [
              l.kind,
              l.side,
              l.optionType,
              l.strike,
              l.contractMonth,
              l.quantity,
              l.entry.time,
              l.exit?.time ?? null,
            ])
            .sort(),
        );
      // 同じ分の行どうしの並びは画像の順で決まるので、時刻で並べ直した 2 通りを比べる（同じ時刻の行の順は保つ）
      const byTime = [...specs].sort((a, b) => a.at - b.at);
      const reversed = [...specs].reverse().sort((a, b) => a.at - b.at);
      const key = (l: Spec) => JSON.stringify([l.at, l.group, l.month, l.pc, l.strike, l.leg]);
      // 時刻 + 足の鍵が重なる行（同じ列の同じ分）を含む入力は並びで当て方が変わり得るので比べない
      if (new Set(specs.map(key)).size !== specs.length) return;
      expect(shape(byTime)).toEqual(shape(reversed));
    });
  });
});
