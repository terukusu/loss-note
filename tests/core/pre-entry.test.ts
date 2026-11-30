// 入る前の計算（#6・設計書 7.4・5.2・C100）。例の表は Issue #6 の「ルールと例」（値はすべて架空）
import { describe, expect, it } from 'vitest';
import { type PreEntryInput, preEntryRisk } from '../../core/pre-entry';
import { forAll } from './helpers/prng';

/** 例の表 #1: 資金 200,000 円・許容 1%・乗数 1・刻み 1,000・円建て・L 100.00 / LC 99.50 */
const base: PreEntryInput = {
  side: 'L',
  entryPrice: 100,
  lc: 99.5,
  capitalYen: 200_000,
  riskTolerancePct: 1,
  multiplier: 1,
  quantityStep: 1_000,
  fx: 1,
};

describe('入る前の計算の例（Issue #6 の例の表）', () => {
  it('#1 L: 2,000 ÷ 0.5 = 4,000 → 提案 4,000・リスク 2,000 円・1.0%', () => {
    const r = preEntryRisk(base);
    expect(r?.unitRisk).toBe(0.5);
    expect(r?.allowance).toBe(2_000);
    expect(r?.suggested).toEqual({ quantity: 4_000, riskYen: 2_000, riskPct: 1, over: false });
    expect(r?.minimum).toBeUndefined();
    expect(r?.entered).toBeUndefined();
  });

  it('#2 S（#1 と対称）: S 100.00 / LC 100.50 → 提案 4,000', () => {
    const r = preEntryRisk({ ...base, side: 'S', lc: 100.5 });
    expect(r?.suggested).toEqual({ quantity: 4_000, riskYen: 2_000, riskPct: 1, over: false });
  });

  it('#3 外貨建て: 3,000 ÷ (10 × 1 × 150) = 2.0 → 提案 2.0・リスク 3,000 円・1.0%', () => {
    const r = preEntryRisk({
      ...base,
      entryPrice: 5_000,
      lc: 4_990,
      capitalYen: 300_000,
      quantityStep: 0.1,
      fx: 150,
    });
    expect(r?.unitRisk).toBe(1_500);
    expect(r?.suggested).toEqual({ quantity: 2, riskYen: 3_000, riskPct: 1, over: false });
  });

  it('#4 乗数 100: 10,000 ÷ (100 × 100) = 1 → 提案 1・リスク 10,000 円・1.0%', () => {
    const r = preEntryRisk({
      ...base,
      entryPrice: 38_000,
      lc: 37_900,
      capitalYen: 1_000_000,
      multiplier: 100,
      quantityStep: 1,
    });
    expect(r?.suggested).toEqual({ quantity: 1, riskYen: 10_000, riskPct: 1, over: false });
  });

  it('#5 刻みに満たない: 5,000 ÷ 10,000 = 0.5 → 提案 0・最小の 1 のリスク 10,000 円・2.0%（過剰でない）', () => {
    const r = preEntryRisk({
      ...base,
      entryPrice: 38_000,
      lc: 37_900,
      capitalYen: 500_000,
      multiplier: 100,
      quantityStep: 1,
    });
    expect(r?.suggested?.quantity).toBe(0);
    expect(r?.suggested?.riskYen).toBe(0);
    expect(r?.minimum).toEqual({ quantity: 1, riskYen: 10_000, riskPct: 2, over: false });
  });

  it('#6 小数の刻み: 3,000 ÷ 10,000 = 0.3 → 0.3（小数の誤差で 0.2 に落とさない）', () => {
    const r = preEntryRisk({
      ...base,
      entryPrice: 100,
      lc: 90,
      capitalYen: 300_000,
      multiplier: 1_000,
      quantityStep: 0.1,
    });
    expect(r?.suggested?.quantity).toBe(0.3);
    expect(r?.suggested?.riskYen).toBeCloseTo(3_000, 6);
  });

  it('#7 数量 10,000: 1R 0.5 × 10,000 = 5,000 円・2.5%・過剰リスク。提案 4,000 も出す', () => {
    const r = preEntryRisk({ ...base, quantity: 10_000 });
    expect(r?.entered).toEqual({ quantity: 10_000, riskYen: 5_000, riskPct: 2.5, over: true });
    expect(r?.suggested?.quantity).toBe(4_000);
  });

  it('許容 3% の口座: 6,000 ÷ 0.5 = 12,000 → 3.0% で過剰・2% に収まる数量 4,000 ÷ 0.5 = 8,000（4,000 円・2.0%）', () => {
    // 200,000 × 3% = 6,000 円 → 12,000（6,000 円 = 3.0% > 2%）。2% の上限は 200,000 × 2% ÷ 0.5 = 8,000
    const r = preEntryRisk({ ...base, riskTolerancePct: 3 });
    expect(r?.suggested).toEqual({ quantity: 12_000, riskYen: 6_000, riskPct: 3, over: true });
    expect(r?.capped).toEqual({ quantity: 8_000, riskYen: 4_000, riskPct: 2, over: false });
  });

  it('許容 3% でも刻みの切り捨てで 2% 以下に収まれば capped を出さない・2% に 1 刻みも入らなければ 0', () => {
    // 乗数 100・38,000 / 37,900・資金 1,000,000・3% → 30,000 ÷ 10,000 = 3 → 3.0%（過剰）・2% は 2
    const fut = {
      ...base,
      entryPrice: 38_000,
      lc: 37_900,
      capitalYen: 1_000_000,
      multiplier: 100,
      quantityStep: 1,
    };
    expect(preEntryRisk({ ...fut, riskTolerancePct: 3 })?.capped?.quantity).toBe(2);
    // 資金 400,000・2.5% → 10,000 ÷ 10,000 = 1 → 2.5%（過剰）・2% は 8,000 ÷ 10,000 = 0.8 → 0
    const r = preEntryRisk({ ...fut, capitalYen: 400_000, riskTolerancePct: 2.5 });
    expect(r?.suggested?.over).toBe(true);
    expect(r?.capped?.quantity).toBe(0);
    // 資金 1,000,000・2.5% → 25,000 ÷ 10,000 = 2.5 → 2（2.0%。過剰でない）→ capped なし
    expect(preEntryRisk({ ...fut, riskTolerancePct: 2.5 })?.capped).toBeUndefined();
  });

  it('#9 LC の向きが逆なら無し（L で LC ≥ イン・S で LC ≤ イン・LC = イン）', () => {
    expect(preEntryRisk({ ...base, lc: 100.5 })).toBeUndefined();
    expect(preEntryRisk({ ...base, lc: 100 })).toBeUndefined();
    expect(preEntryRisk({ ...base, side: 'S', lc: 99.5 })).toBeUndefined();
  });

  it('#10 資金が未設定: 提案と % を出さず、入れた数量の 1R の額だけ（4,000 → 2,000 円）', () => {
    const { capitalYen: _c, ...noCapital } = base;
    const r = preEntryRisk({ ...noCapital, quantity: 4_000 });
    expect(r).toEqual({ unitRisk: 0.5, entered: { quantity: 4_000, riskYen: 2_000 } });
    expect(preEntryRisk({ ...base, capitalYen: 0 })?.suggested).toBeUndefined();
  });

  it('#13 ちょうど 2% は過剰でない: 乗数 100・38,000 / 37,800・数量 1 → 20,000 円・2.0%', () => {
    const r = preEntryRisk({
      ...base,
      entryPrice: 38_000,
      lc: 37_800,
      capitalYen: 1_000_000,
      multiplier: 100,
      quantityStep: 1,
      quantity: 1,
    });
    expect(r?.entered).toEqual({ quantity: 1, riskYen: 20_000, riskPct: 2, over: false });
  });

  it('有限でない・0 以下の値は無し（例外を投げない）', () => {
    expect(preEntryRisk({ ...base, entryPrice: Number.NaN })).toBeUndefined();
    expect(preEntryRisk({ ...base, multiplier: 0 })).toBeUndefined();
    expect(preEntryRisk({ ...base, quantityStep: -1 })).toBeUndefined();
    expect(preEntryRisk({ ...base, fx: Number.POSITIVE_INFINITY })).toBeUndefined();
    expect(preEntryRisk({ ...base, riskTolerancePct: 0 })).toBeUndefined();
    // 入れた数量が 0 以下・有限でなければ、入れていないのと同じ
    expect(preEntryRisk({ ...base, quantity: 0 })?.entered).toBeUndefined();
    expect(preEntryRisk({ ...base, quantity: Number.NaN })?.entered).toBeUndefined();
  });
});

describe('入る前の計算の性質', () => {
  const steps = [1_000, 100, 1, 0.1, 0.01];
  const gen = (r: import('./helpers/prng').Rng) => ({
    step: r.pick(steps),
    entry: r.int(1_000, 50_000) / r.pick([1, 100]),
    width: r.int(1, 500) / r.pick([1, 10, 100]),
    capital: r.int(10, 50_000) * 1_000,
    tol: r.pick([0.5, 1, 1.5, 2, 2.5, 3]),
    mult: r.pick([1, 10, 100, 1_000]),
    fx: r.pick([1, 150, 0.9]),
  });

  it('提案のリスクは許容以下・提案 + 1 刻みは許容を超える（提案が 0 でないとき）', () => {
    forAll(601, 1_000, gen, ({ step, entry, width, capital, tol, mult, fx }) => {
      const r = preEntryRisk({
        side: 'L',
        entryPrice: entry,
        lc: entry - width,
        capitalYen: capital,
        riskTolerancePct: tol,
        multiplier: mult,
        quantityStep: step,
        fx,
      });
      const s = r?.suggested;
      if (r === undefined || s === undefined || s.riskPct === undefined) {
        throw new Error('提案が出ない');
      }
      if (s.riskPct > tol + 1e-9) throw new Error(`許容を超える ${s.riskPct}`);
      if (s.quantity > 0 && ((s.quantity + step) * r.unitRisk * 100) / capital <= tol) {
        throw new Error(`1 刻み足しても許容に収まる ${s.quantity}`);
      }
      if (s.quantity === 0 && r.minimum === undefined) throw new Error('最小の数量のリスクが無い');
      // 適正の数量が 2% を超えるときだけ 2% に収まる数量を出し、それは 2% を超えない（C8）
      if ((s.over === true) !== (r.capped !== undefined))
        throw new Error('capped の有無が over と合わない');
      if (r.capped?.over) throw new Error(`2% に収まる数量が 2% を超える ${r.capped.riskPct}`);
    });
  });

  it('L と S を入れ替え、LC をインの反対側に写すと同じ答え', () => {
    forAll(602, 1_000, gen, ({ step, entry, width, capital, tol, mult, fx }) => {
      const common = {
        entryPrice: entry,
        capitalYen: capital,
        riskTolerancePct: tol,
        multiplier: mult,
        quantityStep: step,
        fx,
        quantity: step * 7,
      };
      const l = preEntryRisk({ ...common, side: 'L', lc: entry - width });
      const s = preEntryRisk({ ...common, side: 'S', lc: entry + width });
      if (l?.suggested?.quantity !== s?.suggested?.quantity) {
        throw new Error(`提案が違う ${l?.suggested?.quantity} / ${s?.suggested?.quantity}`);
      }
      const a = l?.entered?.riskYen ?? Number.NaN;
      const b = s?.entered?.riskYen ?? Number.NaN;
      if (!(Math.abs(a - b) <= 1e-9 * Math.max(1, a))) throw new Error(`1R が違う ${a} / ${b}`);
    });
  });
});
