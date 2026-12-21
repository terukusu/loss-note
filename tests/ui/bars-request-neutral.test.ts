// 足の依頼の印（Issue #404 の AC-4・設計書 C120）は判定・R・集計に入らない。値はすべて架空。
// 設計書 5.6 の例の表の全場面（design-table.json）・全項目の取引（full-record.json）・振り返り待ち（pending-review.json）を、
// 印なし / 印あり（理由なし）/ 印あり（理由あり）の保存した取引にして、計算の入力・判定・画面の要約・期間の集計が同じことを見る
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateTrade } from '../../core/evaluate';
import {
  type AnsweredTrade,
  type BarsRequest,
  type InstrumentBody,
  isPendingReview,
  type SettingsBody,
  type StoredRecord,
  type StoredTrade,
  type TradeRecord,
  type TradeSnapshot,
  toTradeInput,
} from '../../core/record';
import { reviewPeriod } from '../../core/review';
import { DEFAULT_INSTRUMENT, summarize } from '../../ui/src/lib/record-form';
import { reviewItemOf } from '../../ui/src/lib/review-view';

const load = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`../fixtures/records/${name}`, import.meta.url), 'utf8')) as T;

interface Item {
  readonly name?: string;
  readonly scene?: string;
  readonly index?: number;
  readonly instrument: InstrumentBody;
  readonly settings: SettingsBody;
  readonly record: TradeRecord;
  readonly snapshot?: TradeSnapshot;
}

function snapshotOf(item: Item): TradeSnapshot {
  if (item.snapshot) return item.snapshot;
  const b = item.instrument;
  return {
    instrument: {
      multiplier: b.multiplier ?? DEFAULT_INSTRUMENT.multiplier,
      quantityStep: b.quantityStep ?? DEFAULT_INSTRUMENT.quantityStep,
      priceCurrency: b.priceCurrency ?? DEFAULT_INSTRUMENT.priceCurrency,
      underlyingKind: b.underlyingKind ?? DEFAULT_INSTRUMENT.underlyingKind,
      productForm: b.productForm ?? DEFAULT_INSTRUMENT.productForm,
    },
    capitalYen: item.settings.capitalYen,
    riskTolerancePct: item.settings.riskTolerancePct,
  };
}

const answered = [
  ...load<Item[]>('design-table.json'),
  ...load<{ trades: Item[] }>('full-record.json').trades,
].map((it) => ({
  name: it.name ?? `${it.scene}-${it.index}`,
  record: it.record as StoredRecord,
  snapshot: snapshotOf(it),
}));
const pending = load<{
  pending: { name: string; body: StoredRecord; snapshot: TradeSnapshot }[];
}>('pending-review.json').pending.map((p) => ({
  name: `pending-${p.name}`,
  record: p.body,
  snapshot: p.snapshot,
}));
const scenes = [...answered, ...pending];

const MARKS: readonly (BarsRequest | undefined)[] = [
  undefined,
  { requestedAt: 1_800_000_000_000 },
  { requestedAt: 1_800_000_000_000, failure: { reason: 'noBars', at: 1_800_000_060_000 } },
];

function asStored(
  s: (typeof scenes)[number],
  k: number,
  mark: BarsRequest | undefined,
): StoredTrade {
  return {
    id: `t-${k}`,
    schemaVersion: isPendingReview(s.record) ? 3 : s.record.legs === undefined ? 1 : 2,
    createdAt: 1_000 + k,
    updatedAt: 1_000 + k,
    snapshot: s.snapshot,
    record: s.record,
    ...(mark === undefined ? {} : { barsRequest: mark }),
  };
}

describe('足の依頼の印は判定・R・集計に入らない（AC-4）', () => {
  it('場面がそろっている', () => {
    expect(answered.length).toBeGreaterThanOrEqual(44);
    expect(pending.length).toBeGreaterThan(0);
  });

  it.each(scenes.map((s, k) => [s.name, k] as const))('%s', (_name, k) => {
    const s = scenes[k];
    if (s === undefined) throw new Error(String(k));
    const [plain, ...marked] = MARKS.map((m) => asStored(s, k, m));
    if (plain === undefined) throw new Error('plain');
    const want = summarize(plain);
    const wantItem = reviewItemOf(plain);
    for (const t of marked) {
      expect(summarize(t)).toEqual(want);
      expect(reviewItemOf(t)).toEqual(wantItem);
      if (!isPendingReview(s.record)) {
        // 印を持つ保存した取引をそのまま渡しても、計算の入力と判定は印なしと同じ
        const got = toTradeInput(t as AnsweredTrade);
        const base = toTradeInput(plain as AnsweredTrade);
        expect(got).toEqual(base);
        expect(evaluateTrade(got)).toEqual(evaluateTrade(base));
      }
    }
  });

  it('期間の集計（取り込みを含む / 除く）が同じ', () => {
    for (const includeImports of [false, true]) {
      const want = reviewPeriod(
        scenes.map((s, k) => reviewItemOf(asStored(s, k, undefined))),
        { includeImports },
      );
      for (const mark of MARKS.slice(1)) {
        const got = reviewPeriod(
          scenes.map((s, k) => reviewItemOf(asStored(s, k, mark))),
          { includeImports },
        );
        expect(got).toEqual(want);
      }
    }
  });
});
