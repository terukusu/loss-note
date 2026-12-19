// 振り返り待ちの取引の答えに依らない事実の値（Issue #369・設計書 C105。core/pending-facts.ts）。値はすべて架空。
// 例は #363 の共有の fixture（pending-review.json の E1・E4・E12 と、それを埋めた E2・E3・E5・E6・E12）。
// 性質: (1) 答えのある取引では pnl.ts の pnlYen と同じ（設計書 5.6 の全場面・オプションの足つきの取引）、
// (2) 振り返り待ちと埋めた後で同じ値、(3) 答えの欄（LC・3 つの答え・「最大損失まで」・見込み）を変えても変わらない
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { positionDirection } from '../../core/option';
import { factDirection, factPnlYen } from '../../core/pending-facts';
import { pnlYen } from '../../core/pnl';
import {
  type PendingTradeRecord,
  type TradeRecord,
  type TradeSnapshot,
  toTradeInput,
} from '../../core/record';
import { forAll } from './helpers/prng';

const load = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`../fixtures/records/${name}`, import.meta.url), 'utf8')) as T;

interface PendingFixture {
  readonly pending: readonly {
    readonly name: string;
    readonly body: PendingTradeRecord;
    readonly snapshot: TradeSnapshot;
  }[];
  readonly direct: readonly {
    readonly name: string;
    readonly of: string;
    readonly body: TradeRecord;
  }[];
}
const PR = load<PendingFixture>('pending-review.json');
const NU = load<{
  noUnderlying: { body: PendingTradeRecord; snapshot: TradeSnapshot; factEdit: PendingTradeRecord };
}>('pending-review.json').noUnderlying;

function pending(name: string) {
  const p = PR.pending.find((x) => x.name === name);
  if (!p) throw new Error(name);
  return { record: p.body, snapshot: p.snapshot };
}
function direct(name: string) {
  const d = PR.direct.find((x) => x.name === name);
  const p = PR.pending.find((x) => x.name === d?.of);
  if (!d || !p) throw new Error(name);
  return { of: d.of, stored: { record: d.body, snapshot: p.snapshot } };
}

interface Item {
  readonly name?: string;
  readonly scene?: string;
  readonly index?: number;
  readonly record: TradeRecord;
  readonly settings: { readonly capitalYen: number | null; readonly riskTolerancePct: number };
  readonly instrument: {
    readonly multiplier?: number;
    readonly quantityStep?: number;
    readonly priceCurrency?: string | null;
    readonly underlyingKind?: TradeSnapshot['instrument']['underlyingKind'];
    readonly productForm?: TradeSnapshot['instrument']['productForm'];
  };
  readonly snapshot?: TradeSnapshot;
}
function snapshotOf(it: Item): TradeSnapshot {
  return (
    it.snapshot ?? {
      instrument: {
        multiplier: it.instrument.multiplier ?? 1,
        quantityStep: it.instrument.quantityStep ?? 1,
        priceCurrency: it.instrument.priceCurrency ?? 'JPY',
        underlyingKind: it.instrument.underlyingKind ?? 'index',
        productForm: it.instrument.productForm ?? 'spotCfd',
      },
      capitalYen: it.settings.capitalYen,
      riskTolerancePct: it.settings.riskTolerancePct,
    }
  );
}
const ANSWERED: { name: string; stored: { record: TradeRecord; snapshot: TradeSnapshot } }[] = [
  ...load<Item[]>('design-table.json'),
  ...load<{ trades: Item[] }>('full-record.json').trades,
  ...load<{ items: Item[] }>('option-legs.json').items,
].map((it) => ({
  name: it.name ?? `${it.scene}-${it.index}`,
  stored: { record: it.record, snapshot: snapshotOf(it) },
}));

describe('例: #363 の E1・E4・E12（手計算）', () => {
  it('E1: 明細の損益 −50 をそのまま', () => {
    expect(factPnlYen(pending('E1'))).toBe(-50);
  });
  it('E4: S・(200 − 197) × 10 × 乗数 1 × 為替 1 = +30', () => {
    expect(factPnlYen(pending('E4'))).toBe(30);
  });
  it('E12: 足の損益の合計 C 買い (100 − 30) + C 売り −(40 − 10) = +40', () => {
    expect(factPnlYen(pending('E12'))).toBe(40);
  });
  it('足の無い取引の向きは無し', () => {
    expect(factDirection(pending('E1'))).toBeUndefined();
  });
  it('E12: 向きは Δ が出ない（エントリーの時刻なし）ので満期の損益の目線 上（LC を使わない）', () => {
    expect(factDirection(pending('E12'))).toEqual({
      kind: 'view',
      side: 'L',
      source: 'expiry',
      reason: expect.any(String),
    });
  });
});

describe('#377 向き・原資産の価格の無い振り返り待ち（C108。fixture の noUnderlying）', () => {
  const nu = { record: NU.body, snapshot: NU.snapshot };
  it('損益は明細の損益 +58,000（足の合計 (120 − 50) × 2 − (60 − 20) × 2 = 60 × 乗数 1,000 = 60,000 から手数料を引いた明細の値）', () => {
    expect(factPnlYen(nu)).toBe(58_000);
  });
  it('明細の損益が無ければ足の合計（原資産の価格を使わない）= 60 × 1,000 = +60,000', () => {
    const { statementPnlYen: _s, ...rest } = NU.body;
    expect(factPnlYen({ record: rest as PendingTradeRecord, snapshot: NU.snapshot })).toBe(60_000);
  });
  it('向きは出さない（建てたときの原資産が無い）', () => {
    expect(factDirection(nu)).toBeUndefined();
  });
  it('原資産の価格を足した後（向きなし）: 損益は同じ・向きは Δ か満期の目線（保存した向きに戻るなら無し）', () => {
    const priced = { record: NU.factEdit, snapshot: NU.snapshot };
    expect(factPnlYen(priced)).toBe(58_000);
    const d = factDirection(priced);
    if (d?.kind === 'view') expect(d.source).not.toBe('chosen');
  });
});

describe('性質 (2): 振り返り待ちと埋めた後で同じ損益・向き', () => {
  it.each(['E2', 'E3', 'E5', 'E6', 'E12'])('%s', (n) => {
    const d = direct(n);
    expect(factPnlYen(pending(d.of))).toBe(pnlYen(toTradeInput(d.stored)));
    expect(factPnlYen(pending(d.of))).toBe(factPnlYen(d.stored));
    if (d.stored.record.legs !== undefined) {
      expect(factDirection(pending(d.of))).toEqual(positionDirection(toTradeInput(d.stored)));
    }
  });
});

describe('性質 (1): 答えのある取引では pnlYen と同じ', () => {
  it('設計書 5.6 の全場面・全項目の取引・足つきの取引', () => {
    expect(ANSWERED.length).toBeGreaterThan(40);
    for (const a of ANSWERED) {
      expect(factPnlYen(a.stored), a.name).toBe(pnlYen(toTradeInput(a.stored)));
    }
  });
});

describe('性質 (3): 答えの欄を変えても変わらない', () => {
  it('LC・3 つの答え・崩れの条件・「最大損失まで」・見込み・エントリーの LC を無作為に変える', () => {
    forAll(
      36901,
      300,
      (r) => {
        const base = r.pick(ANSWERED).stored;
        const rec = base.record;
        const lc = r.bool() ? undefined : rec.entries[0].price * (1 + (r.int(-50, 50) || 1) / 1000);
        const changed = JSON.parse(
          JSON.stringify({
            ...rec,
            ...(lc === undefined ? { lc: undefined } : { lc }),
            lcDecidedBeforeEntry: r.bool(),
            lcMove: r.pick([
              { kind: 'none' },
              { kind: 'tightened' },
              { kind: 'widened', after: rec.entries[0].price * 0.9 },
            ] as const),
            timeframeChange: r.pick(['none', 'longer', 'shorter'] as const),
            brokenCondition: r.bool() ? '架空の崩れの条件' : undefined,
            ...(rec.legs !== undefined && r.bool()
              ? { lc: undefined, riskPlan: 'maxLoss' as const }
              : rec.legs !== undefined
                ? { lcLossPlanYen: r.int(1, 9999) }
                : {}),
            entries: rec.entries.map((e) =>
              r.bool(0.3) ? { ...e, lc: e.price * 0.99 } : e,
            ) as unknown as TradeRecord['entries'],
          }),
        ) as TradeRecord;
        return { base, changed: { record: changed, snapshot: base.snapshot } };
      },
      ({ base, changed }) => {
        expect(factPnlYen(changed)).toBe(factPnlYen(base));
        expect(factDirection(changed)).toEqual(factDirection(base));
      },
    );
  });
});
