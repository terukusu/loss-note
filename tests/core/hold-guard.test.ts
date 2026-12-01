// 保有中の確認（#7・設計書 7.1・C102）。例の表は Issue #7 の「ルールと例」（値はすべて架空）
import { describe, expect, it } from 'vitest';
import { evaluateTrade } from '../../core/evaluate';
import {
  GUARD_WAIT_SECONDS,
  guardRemaining,
  type HoldChange,
  type HoldPlan,
  holdCheck,
  planOverRiskPct,
} from '../../core/hold-guard';
import { REASON_WEIGHT } from '../../core/judge';
import { TIMEFRAMES, type TradeInput } from '../../core/trade';
import { forAll } from './helpers/prng';

/** 共通: 資金 200,000 円・乗数 1・JPY・L 100.00 / LC 99.50・数量 4,000 → 1R 2,000 円・1.0% */
const plan: HoldPlan = {
  side: 'L',
  entryPrice: 100,
  lc: 99.5,
  quantity: 4_000,
  multiplier: 1,
  fx: 1,
  capitalYen: 200_000,
};

const close = (a: number | undefined, b: number) => expect(a).toBeCloseTo(b, 9);

describe('LC を動かす（例の表 #1〜#5・#13）', () => {
  it('#1 L 99.20 へ: 広げた・1.6R・3,200 円・1.6%・ガード「LC を広げた」', () => {
    const c = holdCheck(plan, { kind: 'lc', next: 99.2 });
    expect(c?.move).toBe('widened');
    close(c?.risk?.r, 1.6);
    close(c?.risk?.riskYen, 3_200);
    close(c?.risk?.riskPct, 1.6);
    expect(c?.guard).toEqual([{ kind: 'lcWidened' }]);
  });

  it('#2 L 99.70 へ: 狭めた・0.6R・1,200 円・0.6%・ガードなし', () => {
    const c = holdCheck(plan, { kind: 'lc', next: 99.7 });
    expect(c?.move).toBe('tightened');
    close(c?.risk?.r, 0.6);
    close(c?.risk?.riskYen, 1_200);
    close(c?.risk?.riskPct, 0.6);
    expect(c?.guard).toEqual([]);
  });

  it('#3 同じ値: 同じ・1.0R・ガードなし', () => {
    const c = holdCheck(plan, { kind: 'lc', next: 99.5 });
    expect(c?.move).toBe('same');
    close(c?.risk?.r, 1);
    expect(c?.guard).toEqual([]);
  });

  it('#4 S 100.00 / LC 100.50 を 100.80 へ: 広げた・1.6R・3,200 円', () => {
    const c = holdCheck({ ...plan, side: 'S', lc: 100.5 }, { kind: 'lc', next: 100.8 });
    expect(c?.move).toBe('widened');
    close(c?.risk?.r, 1.6);
    close(c?.risk?.riskYen, 3_200);
    expect(c?.guard).toEqual([{ kind: 'lcWidened' }]);
  });

  it('#5 L インを越えて 100.20 へ: 狭めた・R は 0 以下（損失は出ない）・額 0', () => {
    const c = holdCheck(plan, { kind: 'lc', next: 100.2 });
    expect(c?.move).toBe('tightened');
    close(c?.risk?.r, -0.4);
    expect(c?.risk?.riskYen).toBe(0);
    expect(c?.guard).toEqual([]);
  });

  it('#13 数量・資金なし: R だけ（額・% なし）・ガード「LC を広げた」', () => {
    const { quantity: _q, capitalYen: _c, ...bare } = plan;
    const c = holdCheck(bare, { kind: 'lc', next: 99.2 });
    expect(c?.risk).toEqual({ r: expect.closeTo(1.6, 9) });
    expect(c?.guard).toEqual([{ kind: 'lcWidened' }]);
  });
});

describe('時間足を変える（例の表 #6・#7）', () => {
  it('#6 4 時間足 → 日足: ガード「時間足を変えた」・リスクは出さない', () => {
    const c = holdCheck(plan, { kind: 'timeframe', from: '4h', to: '1d' });
    expect(c).toEqual({ guard: [{ kind: 'timeframeLonger' }] });
  });

  it('#7 4 時間足 → 1 時間足・同じ足: ガードなし', () => {
    expect(holdCheck(plan, { kind: 'timeframe', from: '4h', to: '1h' })?.guard).toEqual([]);
    expect(holdCheck(plan, { kind: 'timeframe', from: '4h', to: '4h' })?.guard).toEqual([]);
  });
});

describe('買い増す（例の表 #8〜#12）', () => {
  it('#8 99.80 × 2,000: 合計 2,600 円 = 1.3R・1.3%・ガード「ナンピン」', () => {
    const c = holdCheck(plan, { kind: 'add', price: 99.8, quantity: 2_000 });
    close(c?.risk?.riskYen, 2_600);
    close(c?.risk?.r, 1.3);
    close(c?.risk?.riskPct, 1.3);
    expect(c?.guard).toEqual([{ kind: 'averagingDown' }]);
  });

  it('#9 100.40 × 2,000: 合計 3,800 円 = 1.9R・1.9%・ガードなし', () => {
    const c = holdCheck(plan, { kind: 'add', price: 100.4, quantity: 2_000 });
    close(c?.risk?.riskYen, 3_800);
    close(c?.risk?.r, 1.9);
    expect(c?.guard).toEqual([]);
  });

  it('#10 100.40 × 4,000: 合計 5,600 円 = 2.8R・2.8%・ガード「過剰リスク（2.8%）」', () => {
    const c = holdCheck(plan, { kind: 'add', price: 100.4, quantity: 4_000 });
    close(c?.risk?.riskYen, 5_600);
    close(c?.risk?.r, 2.8);
    expect(c?.guard).toEqual([{ kind: 'overRisk', riskPct: expect.closeTo(2.8, 9) }]);
  });

  it('#11 LC ちょうど・LC の損の側は無し（L も S も）', () => {
    expect(holdCheck(plan, { kind: 'add', price: 99.5, quantity: 1_000 })).toBeUndefined();
    expect(holdCheck(plan, { kind: 'add', price: 99.4, quantity: 1_000 })).toBeUndefined();
    const s = { ...plan, side: 'S' as const, lc: 100.5 };
    expect(holdCheck(s, { kind: 'add', price: 100.5, quantity: 1_000 })).toBeUndefined();
    expect(holdCheck(s, { kind: 'add', price: 100.3, quantity: 1_000 })?.guard).toEqual([
      { kind: 'averagingDown' },
    ]);
  });

  it('#12 イン と同じ 100.00 × 2,000: 合計 3,000 円 = 1.5R・ナンピンでない', () => {
    const c = holdCheck(plan, { kind: 'add', price: 100, quantity: 2_000 });
    close(c?.risk?.riskYen, 3_000);
    close(c?.risk?.r, 1.5);
    expect(c?.guard).toEqual([]);
  });

  it('入る前から 2% を超えている計画は、買い増しで過剰リスクを足さない（判定に元からある）', () => {
    const c = holdCheck(
      { ...plan, quantity: 10_000 },
      { kind: 'add', price: 100.4, quantity: 1_000 },
    );
    expect(c?.guard).toEqual([]);
  });

  it('数量の無い計画: ナンピンだけを見て、リスクは出さない', () => {
    const { quantity: _q, ...bare } = plan;
    expect(holdCheck(bare, { kind: 'add', price: 99.8, quantity: 2_000 })).toEqual({
      guard: [{ kind: 'averagingDown' }],
    });
  });
});

describe('成り立たない入力', () => {
  it('LC の向きが逆・有限でない・数量 0 は無し', () => {
    expect(holdCheck({ ...plan, lc: 100.5 }, { kind: 'lc', next: 99 })).toBeUndefined();
    expect(holdCheck({ ...plan, lc: 100 }, { kind: 'lc', next: 99 })).toBeUndefined();
    expect(holdCheck(plan, { kind: 'lc', next: Number.NaN })).toBeUndefined();
    expect(holdCheck(plan, { kind: 'add', price: 100, quantity: 0 })).toBeUndefined();
    expect(holdCheck({ ...plan, fx: 0 }, { kind: 'lc', next: 99 })).toBeUndefined();
  });
});

describe('ガードの待ち（例の表 #15）', () => {
  it('0 秒 = 残り 30・29 秒 = 残り 1・30 秒 = 押せる', () => {
    expect(GUARD_WAIT_SECONDS).toBe(30);
    expect(guardRemaining(1_000, 1_000)).toBe(30);
    expect(guardRemaining(1_000, 1_000 + 29_000)).toBe(1);
    expect(guardRemaining(1_000, 1_000 + 29_999)).toBe(1);
    expect(guardRemaining(1_000, 1_000 + 30_000)).toBe(0);
    expect(guardRemaining(1_000, 1_000 + 99_000)).toBe(0);
  });
});

/** 計画と変更から、LC で決済した取引（判定の入力）を作る。changed = false なら変更の前 */
function tradeOf(p: Required<HoldPlan>, change: HoldChange, changed: boolean): TradeInput {
  const lcExit = change.kind === 'lc' && changed ? change.next : p.lc;
  const entries: TradeInput['entries'] =
    change.kind === 'add' && changed
      ? [
          { price: p.entryPrice, quantity: p.quantity },
          { price: change.price, quantity: change.quantity },
        ]
      : [{ price: p.entryPrice, quantity: p.quantity }];
  return {
    side: p.side,
    instrument: { multiplier: p.multiplier, quantityStep: 1, priceInAccountCurrency: false },
    entries,
    lc: p.lc,
    lcBasis: 'chart',
    lcDecidedBeforeEntry: true,
    lcMove:
      change.kind === 'lc' && changed
        ? change.next === p.lc
          ? { kind: 'none' }
          : p.side === 'L'
            ? change.next < p.lc
              ? { kind: 'widened', after: change.next }
              : { kind: 'tightened' }
            : change.next > p.lc
              ? { kind: 'widened', after: change.next }
              : { kind: 'tightened' }
        : { kind: 'none' },
    timeframeChange:
      change.kind === 'timeframe' && changed
        ? TIMEFRAMES.indexOf(change.to) > TIMEFRAMES.indexOf(change.from)
          ? 'longer'
          : TIMEFRAMES.indexOf(change.to) < TIMEFRAMES.indexOf(change.from)
            ? 'shorter'
            : 'none'
        : 'none',
    ...(change.kind === 'timeframe' ? { timeframe: change.from } : {}),
    exit: { price: lcExit, orderType: 'stop', reason: 'lc', fxRate: p.fx },
    planFxRate: p.fx,
    capitalYen: p.capitalYen,
    riskTolerancePct: 1,
  };
}

/** 判定が足す B の理由の種類（変更の後にあって前に無いもの） */
function addedBreaches(p: Required<HoldPlan>, change: HoldChange): string[] {
  const kinds = (t: TradeInput) => {
    const e = evaluateTrade(t);
    if (!e.ok) throw new Error(`判定の入力が通らない: ${JSON.stringify(e.issues)}`);
    if (e.judgment === undefined) throw new Error('判定が出ない');
    return new Set(
      e.judgment.reasons.filter((r) => REASON_WEIGHT[r.kind] === 'B').map((r) => r.kind),
    );
  };
  const before = kinds(tradeOf(p, change, false));
  return [...kinds(tradeOf(p, change, true))].filter((k) => !before.has(k)).sort();
}

describe('入る前の計画の過剰リスク（判定と同じ入口。#7 のレビュー B1）', () => {
  it('2% ちょうどは無し・3.0% はその %・数量か資金が無ければ無し', () => {
    expect(planOverRiskPct({ ...plan, quantity: 8_000 })).toBeUndefined();
    expect(planOverRiskPct({ ...plan, quantity: 12_000 })).toBeCloseTo(3, 9);
    const { quantity: _q, ...noQty } = plan;
    expect(planOverRiskPct(noQty)).toBeUndefined();
    const { capitalYen: _c, ...noCap } = { ...plan, quantity: 12_000 };
    expect(planOverRiskPct(noCap)).toBeUndefined();
  });
});

describe('時間足: 判定のもう 1 つの入口（チャートの時間足）とも同じ', () => {
  it('4 時間足 → 日足のガードは、エントリー時・決済時のチャートの時間足の違いでも判定が足す理由', () => {
    const base = tradeOf(
      plan as Required<HoldPlan>,
      { kind: 'timeframe', from: '4h', to: '4h' },
      false,
    );
    const e = evaluateTrade({ ...base, entryChartTimeframe: '4h', exitChartTimeframe: '1d' });
    if (!e.ok || !e.judgment) throw new Error('判定が出ない');
    expect(e.judgment.reasons.map((r) => r.kind)).toContain('timeframeLonger');
    expect(holdCheck(plan, { kind: 'timeframe', from: '4h', to: '1d' })?.guard).toEqual([
      { kind: 'timeframeLonger' },
    ]);
  });
});

// 注: 「LC を広げた」「時間足を変えた」は、判定がタップの答え（lcMove・timeframeChange）を読むだけなので、下の tradeOf が同じ規則で
// 答えを作る = この 2 つはタップの答えへの写しの確かめ。数の突き合わせになっているのはナンピンと過剰リスク（#7 のレビュー N2）
describe('性質: ガードの理由は、判定が足す B の理由と同じ（AC-4）', () => {
  it('L / S・3 種類の変更 1,200 件', () => {
    const gen = (r: import('./helpers/prng').Rng) => {
      const side = r.pick(['L', 'S'] as const);
      const entryPrice = r.int(100, 50_000) / r.pick([1, 10, 100]);
      const width = (entryPrice * r.int(1, 300)) / 10_000;
      const lc = side === 'L' ? entryPrice - width : entryPrice + width;
      const s = side === 'L' ? 1 : -1;
      const p: Required<HoldPlan> = {
        side,
        entryPrice,
        lc,
        quantity: r.int(1, 50) * r.pick([1, 100, 1_000]),
        multiplier: r.pick([1, 10, 100]),
        fx: r.pick([1, 150, 0.0065]),
        capitalYen: r.int(10, 2_000) * 10_000,
      };
      const kind = r.pick(['lc', 'timeframe', 'add'] as const);
      let change: HoldChange;
      if (kind === 'lc') {
        // 広げる・狭める・同じ・インを越える
        const k = r.pick([-1.5, -0.5, 0, 0.3, 0.9, 1.4]);
        change = { kind: 'lc', next: lc + s * width * k };
      } else if (kind === 'timeframe') {
        change = { kind: 'timeframe', from: r.pick(TIMEFRAMES), to: r.pick(TIMEFRAMES) };
      } else {
        const k = r.pick([0.2, 0.6, 1, 1.5, 3]);
        change = {
          kind: 'add',
          price: lc + s * width * k,
          quantity: r.int(1, 50) * r.pick([1, 100, 1_000]),
        };
      }
      return { p, change };
    };
    forAll(701, 1_200, gen, ({ p, change }) => {
      const c = holdCheck(p, change);
      expect(c).toBeDefined();
      const guard = (c?.guard ?? []).map((g) => g.kind).sort();
      expect(guard).toEqual(addedBreaches(p, change));
    });
  });
});
