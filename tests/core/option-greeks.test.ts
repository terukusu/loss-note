// エントリー時のポジションの Δ・ベガ（Issue #293・設計書 5.7 の 6・C86・ADR-0028）。値はすべて架空。
// 例の既定（option-builder）: 架空の指数 XYZ のオプション（乗数 1,000・円の口座）、エントリー時の原資産 38,500、LC 37,500（LC の側 = L）。
// エントリーの時刻は 2026-12-01 10:00（日本時間）、限月 2027-01 の SQ は 2027-01-08（第 2 金曜）の 9:00（日本時間）
import { describe, expect, it } from 'vitest';
import { black76Greeks, black76Price } from '../../core/black76';
import { jstDayIndex, sqDateOf, sqEndOf, sqOpenOf } from '../../core/contract-month';
import { evaluateTrade } from '../../core/evaluate';
import { impliedVol, YEAR_MS } from '../../core/iv';
import { normCdf, normPdf } from '../../core/normal';
import { optionSideMismatch, positionDirection } from '../../core/option';
import {
  directionOf,
  EXPIRY_SYMMETRY,
  entryGreeks,
  NEUTRAL_SHARE,
  sideOfLegs,
} from '../../core/option-greeks';
import type { Leg, TradeInput } from '../../core/trade';
import { leg, position } from './helpers/option-builder';
import { forAll, type Rng } from './helpers/prng';
import { without } from './helpers/trade-builder';

const AT = Date.UTC(2026, 11, 1, 1, 0); // 2026-12-01 10:00 JST
const SQ_2701 = Date.UTC(2027, 0, 8, 0, 0); // 2027-01-08 09:00 JST
const DAY = 86_400_000;

/** エントリーの時刻つきのポジション（足の時刻は持たない = ポジションの時刻で建てたとみなす） */
function timed(legs: readonly Leg[], over: Parameters<typeof position>[2] = {}): TradeInput {
  return position(legs, 38_500, { entries: [{ price: 38_500, quantity: 1, time: AT }], ...over });
}

function greeksOf(t: TradeInput) {
  const g = entryGreeks(t);
  if (g === undefined || !g.ok) throw new Error(`出なかった: ${JSON.stringify(g)}`);
  return g.greeks;
}

describe('限月の SQ の日（core/contract-month.ts）', () => {
  it('YYYY-MM は第 2 金曜、YYYY-MM-DD はその日。読めなければ無し', () => {
    expect(sqDateOf('2027-01')).toEqual({ year: 2027, month: 1, day: 8 }); // 1 日が金曜
    expect(sqDateOf('2026-12')).toEqual({ year: 2026, month: 12, day: 11 }); // 1 日が火曜
    expect(sqDateOf('2027-02-05')).toEqual({ year: 2027, month: 2, day: 5 });
    expect(sqDateOf('2027-13')).toBeUndefined();
    expect(sqDateOf('2027-02-30')).toBeUndefined();
    expect(sqDateOf('27-01')).toBeUndefined();
  });
  it('9 時（日本時間）と日の終わり（翌日 0 時の 1 ms 前）', () => {
    expect(sqOpenOf('2027-01')).toBe(SQ_2701);
    expect(sqEndOf('2027-01')).toBe(Date.UTC(2027, 0, 8, 15, 0) - 1);
    expect(jstDayIndex(Date.UTC(2026, 11, 1, 14, 59))).toBe(jstDayIndex(AT));
    expect(jstDayIndex(Date.UTC(2026, 11, 1, 15, 0))).toBe(jstDayIndex(AT) + 1);
  });
});

describe('E10 手計算（AC-1）', () => {
  // K = F = 38,500 のコールの買い 1、T = 0.1 年、σ√T = 0.1 → σ = 0.1 ÷ √0.1 ≈ 0.316228
  // 価格 = F (2Φ(0.05) − 1)、Δ = Φ(0.05) ≈ 0.519939、ベガ（σ 1.00 あたり）= F φ(0.05) √T
  // ベガ（IV 1pt・乗数 1,000）= 38,500 × φ(0.05) × √0.1 × 0.01 × 1,000 ≈ 48,509.6円
  const F = 38_500;
  const T = 0.1;
  const sigma = 0.1 / Math.sqrt(T);
  const price = F * (2 * normCdf(0.05) - 1);

  it('ブラック 76 の価格・Δ・ベガが式の値', () => {
    expect(black76Price('call', F, F, T, sigma, 0)).toBeCloseTo(price, 8);
    const g = black76Greeks('call', F, F, T, sigma, 0);
    expect(g.delta).toBeCloseTo(normCdf(0.05), 12);
    expect(Math.abs(g.delta - 0.5199388058)).toBeLessThan(1e-9);
    expect(g.vega).toBeCloseTo(F * normPdf(0.05) * Math.sqrt(T), 8);
    // プットは Δ = Φ(d1) − 1（金利 0 の買い持ちの関係）
    expect(black76Greeks('put', F, F, T, sigma, 0).delta).toBeCloseTo(normCdf(0.05) - 1, 12);
  });

  it('ポジションでは IV の逆算 → Δ・ベガ（IV 1pt・円）', () => {
    const t = position([leg('C', 38_500, 'buy', 1, price, price)], 38_500, {
      entries: [{ price: F, quantity: 1, time: SQ_2701 - 0.1 * YEAR_MS }],
    });
    const g = greeksOf(t);
    const l = g.legs[0];
    expect(Math.abs(l.iv / sigma - 1)).toBeLessThan(1e-8);
    expect(Math.abs(g.delta - normCdf(0.05))).toBeLessThan(1e-9);
    const vega = F * normPdf(0.05) * Math.sqrt(T) * 0.01 * 1_000;
    expect(Math.abs(g.vegaPrice - vega)).toBeLessThan(1e-6);
    expect(g.vegaYen).toBe(g.vegaPrice);
    expect(vega).toBeCloseTo(48_509.6, 0);
  });
});

describe('例の表 E1〜E8（AC-3・AC-4）', () => {
  it('E1 売りのプットのスプレッド: Δ +0.19（ロング）· ν −13,239円（ショート）', () => {
    const g = greeksOf(
      timed([leg('P', 38_000, 'sell', 1, 500, 0), leg('P', 37_000, 'buy', 1, 200, 0)]),
    );
    expect(g.delta).toBeCloseTo(0.19, 2);
    expect(Math.round(g.vegaPrice)).toBe(-13_239);
    expect([g.deltaDirection, g.vegaDirection]).toEqual(['long', 'short']);
  });

  it('E2 売りのストラングル: Δ 中立（和に対して 2%）· ν S', () => {
    const g = greeksOf(
      timed([leg('P', 36_500, 'sell', 1, 150, 0), leg('C', 40_500, 'sell', 1, 120, 0)]),
    );
    const gross = g.legs.reduce((s, l) => s + Math.abs(l.delta), 0);
    expect(Math.abs(g.delta) / gross).toBeLessThan(0.03);
    expect([g.deltaDirection, g.vegaDirection]).toEqual(['neutral', 'short']);
  });

  it('E3 コールの買い 2: Δ +0.76 · ν +94,626円（どちらもロング）', () => {
    const g = greeksOf(timed([leg('C', 39_000, 'buy', 2, 400, 0)]));
    expect(g.delta).toBeCloseTo(0.76, 2);
    expect(Math.round(g.vegaPrice)).toBe(94_626);
    expect([g.deltaDirection, g.vegaDirection]).toEqual(['long', 'long']);
  });

  it('E4 カレンダー（同じ行使価格で近い限月を売り・遠い限月を買い）: Δ 中立 · ν L', () => {
    const g = greeksOf(
      timed([
        leg('C', 38_500, 'sell', 1, 600, 0, {}, '2027-01'),
        leg('C', 38_500, 'buy', 1, 900, 0, {}, '2027-02'),
      ]),
    );
    expect([g.deltaDirection, g.vegaDirection]).toEqual(['neutral', 'long']);
  });

  it('E5 プットの買いで LC が下（LC の側 = L）: Δ S · ν L、食い違いの警告', () => {
    const t = timed([leg('P', 38_500, 'buy', 1, 600, 0)]);
    const g = greeksOf(t);
    expect(g.delta).toBeCloseTo(-0.49, 2);
    expect([g.deltaDirection, g.vegaDirection]).toEqual(['short', 'long']);
    expect(optionSideMismatch(t)).toBe(true);
    // LC を上に置けば（LC の側 = S）食い違わない
    expect(optionSideMismatch(timed([leg('P', 38_500, 'buy', 1, 600, 0)], { lc: 39_500 }))).toBe(
      false,
    );
  });

  it('Δ 中立は食い違いにしない（E2 に LC を上へ置いても）', () => {
    const t = timed([leg('P', 36_500, 'sell', 1, 150, 0), leg('C', 40_500, 'sell', 1, 120, 0)], {
      lc: 39_500,
    });
    expect(optionSideMismatch(t)).toBe(false);
  });

  it('E6 本源的価値より安いイン → Δ・ベガを出さず「目線 上（LC から）」', () => {
    const t = timed([leg('P', 40_000, 'buy', 1, 1_000, 0)]);
    expect(entryGreeks(t)).toEqual({ ok: false, reason: 'belowIntrinsic', legId: 'l1' });
    expect(positionDirection(t)).toEqual({
      kind: 'view',
      side: 'L',
      source: 'lc',
      reason: 'belowIntrinsic',
    });
  });

  it('E7 エントリーの時刻が無い → 目線（LC から）。LC が無ければ満期の損益の比べ方、比べられなければ保存した L / S', () => {
    const legs = [leg('P', 38_000, 'sell', 1, 500, 0), leg('P', 37_000, 'buy', 1, 200, 0)];
    const t = position(legs, 38_500);
    expect(entryGreeks(t)).toEqual({ ok: false, reason: 'noTime' });
    expect(positionDirection(t)).toMatchObject({ kind: 'view', side: 'L', source: 'lc' });
    // LC なし: 売りのプットのスプレッドは上がるほど得 → 満期の損益から上
    expect(positionDirection(without(t, 'lc'))).toMatchObject({ side: 'L', source: 'expiry' });
    // 比べて同じ（ストラドルの買い）は保存した L / S
    const straddle = without(
      position(
        [leg('P', 38_500, 'buy', 1, 500, 500), leg('C', 38_500, 'buy', 1, 500, 500)],
        38_500,
        { side: 'S' },
      ),
      'lc',
    );
    expect(positionDirection(straddle)).toMatchObject({ side: 'S', source: 'chosen' });
  });

  it('E8 2 本目を 3 日後に建てた（ロールの新しい足）→ 1 本目だけで数える', () => {
    const later = leg('P', 37_000, 'buy', 1, 200, 0);
    const t = timed([
      leg('P', 38_000, 'sell', 1, 500, 0, {}),
      { ...later, entry: { price: 200, time: AT + 3 * DAY } },
    ]);
    const g = greeksOf(t);
    expect(g.legs.map((l) => l.id)).toEqual(['l1']);
    expect([g.deltaDirection, g.vegaDirection]).toEqual(['long', 'short']);
    // 足の時刻で日を決める: 同じ日の後の時刻は数える（T はその足の時刻から）
    const sameDay = timed([
      leg('P', 38_000, 'sell', 1, 500, 0, {}),
      { ...later, entry: { price: 200, time: AT + 3 * 3_600_000 } },
    ]);
    expect(greeksOf(sameDay).legs).toHaveLength(2);
  });

  it('解けない理由: 限月が読めない・満期の後・上限以上', () => {
    const bad = { ...leg('C', 39_000, 'buy', 1, 400, 0), contractMonth: '2027-1x' };
    expect(entryGreeks(timed([bad]))).toMatchObject({ ok: false, reason: 'contractMonth' });
    expect(
      entryGreeks(
        position([leg('C', 39_000, 'buy', 1, 400, 0)], 38_500, {
          entries: [{ price: 38_500, quantity: 1, time: SQ_2701 + DAY }],
        }),
      ),
    ).toMatchObject({ ok: false, reason: 'expired' });
    expect(entryGreeks(timed([leg('C', 39_000, 'buy', 1, 40_000, 0)]))).toMatchObject({
      ok: false,
      reason: 'aboveUpper',
    });
    // 足を持たない取引は無し
    const { option: _o, ...plain } = timed([leg('C', 39_000, 'buy', 1, 400, 0)]);
    expect(entryGreeks(plain)).toBeUndefined();
    expect(positionDirection(plain)).toBeUndefined();
  });

  it('外貨建て（価格の通貨 ≠ 口座の通貨）: ベガの口座の通貨の額は決済の為替があるときだけ', () => {
    const usd = { multiplier: 1_000, quantityStep: 1, priceInAccountCurrency: false } as const;
    const base = timed([leg('C', 39_000, 'buy', 1, 400, 0)], { instrument: usd });
    expect(greeksOf(base).vegaYen).toBeUndefined();
    const exit = base.exit;
    if (exit === undefined) throw new Error('決済が無い');
    const withFx: TradeInput = { ...base, exit: { ...exit, fxRate: 150 } };
    const g = greeksOf(withFx);
    expect(g.vegaYen).toBeCloseTo(g.vegaPrice * 150, 6);
  });
});

describe('中立の境（R5）', () => {
  it('|合計| < 0.1 × 和 は中立（ちょうど 10% は向きあり）。和が 0 も中立', () => {
    expect(directionOf(0.099, 1)).toBe('neutral');
    expect(directionOf(0.1, 1)).toBe('long');
    expect(directionOf(-0.2, 1)).toBe('short');
    expect(directionOf(0, 0)).toBe('neutral');
    expect(NEUTRAL_SHARE).toBe(0.1);
    expect(EXPIRY_SYMMETRY).toBe(0.2);
  });
});

/** IV 20%（限月 2027-01・エントリー時の原資産 38,500）のブラック 76 の価格で足を作る */
function iv20(optionType: 'P' | 'C', strike: number, side: 'buy' | 'sell', quantity = 1): Leg {
  const T = (SQ_2701 - AT) / YEAR_MS;
  const price = black76Price(optionType === 'P' ? 'put' : 'call', 38_500, strike, T, 0.2, 0);
  return leg(optionType, strike, side, quantity, price, 0);
}

/** よくある形（IV 20%・行使価格は 125 刻み）→ 期待の Δ・ベガの向き（B1）。ATM の縦のスプレッドは売りと買いのベガがほぼ打ち消し合うのでν 中立 */
const SHAPES: readonly (readonly [string, readonly Leg[], string, string])[] = [
  [
    'ブル・プット ATM 幅 500',
    [iv20('P', 38_500, 'sell'), iv20('P', 38_000, 'buy')],
    'long',
    'neutral',
  ],
  [
    'ブル・プット ATM 幅 250',
    [iv20('P', 38_500, 'sell'), iv20('P', 38_250, 'buy')],
    'long',
    'neutral',
  ],
  [
    'ブル・プット ATM 幅 125',
    [iv20('P', 38_500, 'sell'), iv20('P', 38_375, 'buy')],
    'long',
    'neutral',
  ],
  [
    'ブル・プット OTM 幅 500',
    [iv20('P', 37_500, 'sell'), iv20('P', 37_000, 'buy')],
    'long',
    'short',
  ],
  [
    'ベア・コール ATM 幅 500',
    [iv20('C', 38_500, 'sell'), iv20('C', 39_000, 'buy')],
    'short',
    'neutral',
  ],
  [
    'ベア・コール ATM 幅 125',
    [iv20('C', 38_500, 'sell'), iv20('C', 38_625, 'buy')],
    'short',
    'neutral',
  ],
  [
    'ブル・コール（買い）幅 500',
    [iv20('C', 38_500, 'buy'), iv20('C', 39_000, 'sell')],
    'long',
    'neutral',
  ],
  [
    'ベア・プット（買い）幅 500',
    [iv20('P', 38_500, 'buy'), iv20('P', 38_000, 'sell')],
    'short',
    'neutral',
  ],
  ['コールの買い', [iv20('C', 39_000, 'buy')], 'long', 'long'],
  ['プットの買い', [iv20('P', 38_000, 'buy')], 'short', 'long'],
  ['プットの売り', [iv20('P', 38_000, 'sell')], 'long', 'short'],
  ['コールの売り', [iv20('C', 39_000, 'sell')], 'short', 'short'],
  [
    '売りのストラングル',
    [iv20('P', 36_500, 'sell'), iv20('C', 40_500, 'sell')],
    'neutral',
    'short',
  ],
  ['買いのストラングル', [iv20('P', 36_500, 'buy'), iv20('C', 40_500, 'buy')], 'neutral', 'long'],
  ['売りのストラドル', [iv20('P', 38_500, 'sell'), iv20('C', 38_500, 'sell')], 'neutral', 'short'],
  [
    '売りのアイアンコンドル',
    [
      iv20('P', 36_000, 'buy'),
      iv20('P', 36_500, 'sell'),
      iv20('C', 40_500, 'sell'),
      iv20('C', 41_000, 'buy'),
    ],
    'neutral',
    'short',
  ],
];

describe('よくある形の向き（B1。縦のスプレッドは幅が狭くても向きあり、釣り合った形は中立）', () => {
  it.each(SHAPES.map(([name, legs, delta, vega]) => ({ name, legs, delta, vega })))(
    '$name → Δ $delta · ベガ $vega',
    ({ legs, delta, vega }) => {
      const g = greeksOf(timed(legs));
      expect([g.deltaDirection, g.vegaDirection]).toEqual([delta, vega]);
    },
  );
});

describe('食い違いの警告は Δ 中立なら満期の損益の比べ方（B2）', () => {
  it('縦のスプレッド + 逆の側の LC は、エントリーの時刻の有無によらず警告', () => {
    // ブル・プット（Δ L・満期の比べ方 L）なのに LC を上に置いた（LC の側 = S）
    const legs = [iv20('P', 38_500, 'sell'), iv20('P', 38_000, 'buy')];
    expect(optionSideMismatch(timed(legs, { lc: 39_500 }))).toBe(true);
    expect(optionSideMismatch(position(legs, 38_500, { lc: 39_500 }))).toBe(true);
  });
  it('Δ 中立（カレンダー）は満期の比べ方へ落とす: 限月が違うので比べられず警告なし', () => {
    const legs = [
      leg('C', 38_500, 'sell', 1, 600, 0, {}, '2027-01'),
      leg('C', 38_500, 'buy', 1, 900, 0, {}, '2027-02'),
    ];
    expect(optionSideMismatch(timed(legs, { lc: 39_500 }))).toBe(false);
  });
  it('Δ 中立（少し偏ったストラングル）でも、満期の比べ方の向きが LC の側と逆なら前と同じく警告', () => {
    // P 36,500 売り（150）・C 40,625 売り（110）: ±10% の満期は −1,590 / −1,465 で上がる側が得（L・非対称 4%）。LC を上に置く（S）
    const legs = [leg('P', 36_500, 'sell', 1, 150, 0), leg('C', 40_625, 'sell', 1, 110, 0)];
    expect(greeksOf(timed(legs)).deltaDirection).toBe('neutral');
    expect(optionSideMismatch(position(legs, 38_500, { lc: 39_500 }))).toBe(true);
    expect(optionSideMismatch(timed(legs, { lc: 39_500 }))).toBe(true);
  });
});

/** 種つきの乱数の足（建値はブラック 76 の価格から作るので必ず解ける） */
function genLeg(r: Rng, i: number): Leg {
  const optionType = r.pick(['P', 'C'] as const);
  const strike = 38_500 * (0.85 + r.next() * 0.3);
  const T = (SQ_2701 - AT) / YEAR_MS;
  const sigma = 0.08 + r.next() * 0.5;
  const price = black76Price(optionType === 'P' ? 'put' : 'call', 38_500, strike, T, sigma, 0);
  return {
    id: `l${i + 1}`,
    optionType,
    contractMonth: '2027-01',
    strike,
    side: r.pick(['buy', 'sell'] as const),
    quantity: r.int(1, 5),
    entry: { price },
    exit: { price: 0, kind: 'closed' },
  };
}

function flip(l: Leg): Leg {
  return { ...l, side: l.side === 'buy' ? 'sell' : 'buy' };
}

describe('性質（AC-2。種つき乱数 300 件）', () => {
  const T = (SQ_2701 - AT) / YEAR_MS;
  it('プットの Δ は負・コールは正、買いのベガは正（売りは負）', () => {
    forAll(
      2930,
      300,
      (r) => genLeg(r, 0),
      (l) => {
        const g = greeksOf(timed([l]));
        const s = l.side === 'buy' ? 1 : -1;
        expect(Math.sign(g.delta)).toBe(l.optionType === 'P' ? -s : s);
        expect(Math.sign(g.vegaPrice)).toBe(s);
      },
    );
  });

  it('売り買いを入れ替えると合計の符号が逆（値は −1 倍）・枚数を k 倍すると合計が k 倍', () => {
    forAll(
      2931,
      300,
      (r) => ({
        legs: Array.from({ length: r.int(1, 4) }, (_, i) => genLeg(r, i)),
        k: r.int(2, 7),
      }),
      ({ legs, k }) => {
        const g = greeksOf(timed(legs));
        const f = greeksOf(timed(legs.map(flip)));
        expect(f.delta).toBeCloseTo(-g.delta, 9);
        expect(f.vegaPrice).toBeCloseTo(-g.vegaPrice, 4);
        const m = greeksOf(timed(legs.map((l) => ({ ...l, quantity: l.quantity * k }))));
        expect(m.delta).toBeCloseTo(k * g.delta, 9);
        expect(m.vegaPrice).toBeCloseTo(k * g.vegaPrice, 4);
        // 向きは入れ替えで逆、k 倍で同じ
        const opposite = { long: 'short', short: 'long', neutral: 'neutral' } as const;
        expect(f.deltaDirection).toBe(opposite[g.deltaDirection]);
        expect(m.vegaDirection).toBe(g.vegaDirection);
      },
    );
  });

  it('価格 → IV → 価格の往復（相対 1e-8）', () => {
    forAll(
      2932,
      300,
      (r) => genLeg(r, 0),
      (l) => {
        const kind = l.optionType === 'P' ? 'put' : 'call';
        const iv = impliedVol(kind, l.entry.price, 38_500, l.strike, T, 0);
        // 生成の範囲（±15%・IV 8〜58%）はすべて解ける。解けない件を黙って飛ばさない（N2）
        if (!iv.ok) throw new Error(`解けなかった: ${iv.reason}`);
        const back = black76Price(kind, 38_500, l.strike, T, iv.sigma, 0);
        expect(Math.abs(back - l.entry.price) / l.entry.price).toBeLessThan(1e-8);
      },
    );
  });

  it('判定・R・損益は Δ・ベガで変わらない（エントリーの時刻の有無で判定が同じ。KEEP-1）', () => {
    forAll(
      2933,
      200,
      (r) => ({
        legs: Array.from({ length: r.int(1, 4) }, (_, i) => genLeg(r, i)),
        x: r.int(36_000, 41_000),
      }),
      ({ legs, x }) => {
        const a = evaluateTrade(position(legs, x));
        const b = evaluateTrade(
          position(legs, x, { entries: [{ price: 38_500, quantity: 1, time: AT }] }),
        );
        expect(JSON.stringify(b)).toBe(JSON.stringify(a));
      },
    );
  });
});

describe('LC から決まらないポジションの向き（sideOfLegs。#497・C154）', () => {
  const MULT = 1_000;
  const far = (type: 'P' | 'C', strike: number, side: 'buy' | 'sell') =>
    sideOfLegs([leg(type, strike, side, 1, 2, 2)], MULT, 38_500, AT);

  it('遠い行使価格だけでも、Δ の向きになる', () => {
    expect(far('P', 20_000, 'buy')).toBe('S');
    expect(far('P', 20_000, 'sell')).toBe('L');
    expect(far('C', 60_000, 'buy')).toBe('L');
    expect(far('C', 60_000, 'sell')).toBe('S');
  });
  it('Δ の向きは満期の損益の比べ方より先。時刻が無ければ比べ方・足の向きの合計', () => {
    // 近いコール 1 枚の売りと遠いコール 4 枚の買い: 満期の +10%（42,350）では損（S）だが、合計の Δ はプラス（L）
    const back = [leg('C', 39_000, 'sell', 1, 600, 600), leg('C', 42_000, 'buy', 4, 200, 200)];
    const g = entryGreeks(timed(back));
    if (g === undefined || !g.ok) throw new Error('Δ が出ない');
    expect(g.greeks.delta).toBeGreaterThan(0);
    expect(sideOfLegs(back, MULT, 38_500, AT)).toBe('L');
    expect(sideOfLegs(back, MULT, 38_500)).toBe('S');
    expect(sideOfLegs([leg('P', 20_000, 'buy', 5, 2, 2)], MULT, 38_500)).toBe('S');
  });
  it('釣り合う形で時刻が無ければ L（本人には聞かない）', () => {
    const straddle = [leg('P', 38_500, 'buy', 1, 500, 500), leg('C', 38_500, 'buy', 1, 500, 500)];
    expect(sideOfLegs(straddle, MULT, 38_500)).toBe('L');
  });
});
