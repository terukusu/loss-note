// 約定の履歴のオプションの約定の足とポジションの組み方（core/fill-positions.ts。Issue #377 の AC-2・AC-3・例 E1〜E10、#392 の手数料の下限）。
// 値はすべて架空（原資産 XYZ〔架空の指数〕。限月 2027-01 の SQ = 2027-01-08、2027-02 の SQ = 2027-02-12。時刻は日本時間）
import { describe, expect, it } from 'vitest';
import { sqEndOf, sqOpenOf } from '../../core/contract-month';
import { matchFills } from '../../core/fill-match';
import {
  type FillLeg,
  type FillPosition,
  groupLegs,
  legsOfMatch,
  type OptionFill,
  zeroPoints,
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

// ── 性質（AC-3）: どの並べ方の入力でも、足の枚数の和 = 新規の数量の和、ポジションの中で建玉が 0 になるのは end だけ ──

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
  it('足の枚数の和 = 新規の数量の和・建玉が 0 になるのは end だけ・足は互いに素で和集合は全足', () => {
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
        const zeros = zeroPoints(p.legs);
        if (Number.isFinite(p.end)) expect(zeros).toEqual([p.end]);
        else expect(zeros).toEqual([]);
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
