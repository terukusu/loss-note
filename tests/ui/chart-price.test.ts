// チャートの値で入れた原資産の価格（Issue #459・設計書 C139）の見え方と、画面を開いている間の反映。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { InstrumentRecord, PendingTradeRecord, StoredTrade } from '../../core/record';
import { withChartResult } from '../../ui/src/lib/chart-mark';
import {
  asksUnderlyingPrice,
  chartPriceMarks,
  parseChartPrices,
  withChartPrices,
} from '../../ui/src/lib/chart-price';
import { entriesText, pendingAsksOf, pendingFacts } from '../../ui/src/lib/detail-view';
import { editDraftStatus } from '../../ui/src/lib/draft-status';
import { createEditController } from '../../ui/src/lib/edit-controller';
import { EMPTY_DRAFT } from '../../ui/src/lib/record-form';
import { tradeSummary } from '../../ui/src/lib/record-screen';
import { recordFields } from '../../ui/src/lib/trade-view';
import { defaultAccount } from './helpers/accounts';
import { createFakeApi } from './helpers/fake-api';

const node = (
  globalThis as unknown as {
    process: {
      getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, enc: 'utf8'): string };
    };
  }
).process;
const NU = (
  JSON.parse(
    node
      .getBuiltinModule('node:fs')
      .readFileSync(new URL('../fixtures/records/pending-review.json', import.meta.url), 'utf8'),
  ) as { noUnderlying: { body: PendingTradeRecord; snapshot: StoredTrade['snapshot'] } }
).noUnderlying;
const OPT: InstrumentRecord = {
  id: 'op',
  name: '架空指数QRVオプション',
  underlying: 'QRV',
  underlyingKind: 'index',
  productForm: 'option',
  priceCurrency: 'JPY',
  multiplier: 1000,
  quantityStep: 1,
  createdAt: 1,
  updatedAt: 1,
};
const EMPTY: StoredTrade = {
  id: 'cp1',
  schemaVersion: 3,
  createdAt: 1,
  updatedAt: 1,
  snapshot: NU.snapshot,
  record: { ...NU.body, instrumentId: OPT.id },
};
const PRICES = {
  entry: { price: 37_020, timeframe: '5m' },
  exit: { price: 36_880, timeframe: '4h' },
} as const;
const FILLED = withChartPrices(EMPTY, PRICES);
const BARS = { timeframe: '4h', symbol: 'X', count: 60, firstTime: 1, lastTime: 2 } as never;

async function open(t: StoredTrade) {
  const fake = createFakeApi({
    trades: [t],
    instruments: [OPT],
    accounts: [defaultAccount(1_000_000)],
  });
  const c = createEditController({ api: fake.api, id: t.id, mode: 'answer' });
  await c.load();
  expect(c.getState().phase).toBe('editing');
  return c;
}

describe('見え方（AC-7・KEEP-2）', () => {
  it('詳細のカードとすべての欄は「約」、未入力の札は出ない', () => {
    expect(
      pendingFacts(FILLED)
        .map((f) => f.value)
        .slice(0, 2),
    ).toEqual(['約 37,020', '約 36,880']);
    expect(pendingAsksOf(FILLED)).not.toContain('原資産の価格');
    const rows = recordFields(FILLED, OPT.name);
    expect(rows.filter((r) => r.value.includes('チャートの値')).map((r) => r.value)).toEqual([
      '約 37,020（チャートの値）',
      '約 36,880（チャートの値）',
    ]);
  });

  it('値が印と違えば「約」を付けない（印を知らない版で直された）', () => {
    const t: StoredTrade = {
      ...FILLED,
      record: { ...FILLED.record, exit: { ...FILLED.record.exit, price: 36_900 } } as never,
    };
    expect(pendingFacts(t)[1]?.value).toBe('36,900');
    expect(entriesText(t.record as never, t.chartPrices)).toBe('イン 約 37,020 → 決済 36,900');
    expect(entriesText(t.record as never)).toBe('イン 37,020 → 決済 36,900');
  });

  it('編集の要約の行も「約」', () => {
    const draft = { ...EMPTY_DRAFT, entryPrice: '37,020', exitPrice: '36900' };
    const marks = chartPriceMarks(FILLED, draft);
    expect(marks).toEqual({ entryPrice: 'chart' });
    expect(tradeSummary(draft, {}, marks).line2).toContain('イン 約 37,020 → 決済 36,900');
    expect(tradeSummary(draft, {}, {}).line2).toContain('イン 37,020 →');
  });

  it('2 欄を画面に置くのは、価格の無い・チャートの値の入った振り返り待ちだけ', () => {
    expect(asksUnderlyingPrice(EMPTY)).toBe(true);
    expect(asksUnderlyingPrice(FILLED)).toBe(true);
    const { chartPrices: _c, ...own } = FILLED;
    expect(asksUnderlyingPrice(own)).toBe(false);
    const { pendingReview: _p, ...answered } = FILLED.record as PendingTradeRecord;
    expect(asksUnderlyingPrice({ ...FILLED, record: answered as never })).toBe(false);
  });
});

describe('応答の印', () => {
  it('形の違うものは読まない', () => {
    expect(parseChartPrices(undefined)).toBeNull();
    expect(
      parseChartPrices({ entry: { price: '1', timeframe: '5m' }, exit: { done: true } }),
    ).toBeNull();
    expect(parseChartPrices(PRICES)).toEqual(PRICES);
  });

  it('値のある欄は変えない', () => {
    const own = { ...EMPTY, record: { ...EMPTY.record, exit: { ...EMPTY.record.exit, price: 1 } } };
    const t = withChartPrices(own as StoredTrade, PRICES);
    expect([t.record.entries[0].price, t.record.exit.price]).toEqual([37_020, 1]);
    expect(t.chartPrices).toEqual({ entry: PRICES.entry });
  });

  it('チャートの値のままの欄は新しい印の値に入れ替え、変えた欄・古い応答の値は写さない', () => {
    const next = {
      entry: { price: 37_050, timeframe: '5m' },
      exit: { price: 36_890, timeframe: '5m' },
    };
    const own = {
      ...FILLED,
      record: { ...FILLED.record, exit: { ...FILLED.record.exit, price: 36_000 } },
    } as StoredTrade;
    const t = withChartPrices(own, next, 9);
    expect([t.record.entries[0].price, t.record.exit.price]).toEqual([37_050, 36_000]);
    expect(t.chartPrices?.entry).toEqual(next.entry);
    expect(withChartPrices({ ...FILLED, updatedAt: 10 }, next, 9).record).toEqual(FILLED.record);
  });

  it('裏で作った結果を一覧・詳細の取引に写すと、価格も入る', () => {
    const result = { ...FILLED, updatedAt: 9, bars: BARS };
    const t = withChartResult(EMPTY, result);
    expect(t.record).toEqual(FILLED.record);
    expect(t.chartPrices).toEqual(PRICES);
  });
});

describe('答えの画面を開いている間に足が付いた（AC-6）', () => {
  it('触っていない空の欄に入り、書きかけにならない', async () => {
    const c = await open(EMPTY);
    c.applyBarsRequest(null, 5, BARS, false, PRICES, null);
    const s = c.getState();
    expect([s.draft.entryPrice, s.draft.exitPrice]).toEqual(['37020', '36880']);
    expect(chartPriceMarks(s.trade, s.draft)).toEqual({ entryPrice: 'chart', exitPrice: 'chart' });
    expect(editDraftStatus(s)).toBe('empty');
    expect(s.trade?.bars).toEqual(BARS);
  });

  it('短い足の値に入れ直されたら、触っていない欄だけ追う', async () => {
    const c = await open(FILLED);
    c.update({ type: 'set', field: 'exitPrice', value: '36000' });
    const next = {
      entry: { price: 37_050, timeframe: '5m' },
      exit: { price: 36_890, timeframe: '5m' },
    };
    c.applyBarsRequest(null, 9, BARS, false, next, null);
    const s = c.getState();
    expect([s.draft.entryPrice, s.draft.exitPrice]).toEqual(['37050', '36000']);
    expect(chartPriceMarks(s.trade, s.draft)).toEqual({ entryPrice: 'chart' });
  });

  it('打った欄・打って消した欄・いま入力中の欄は変えない', async () => {
    const c = await open(EMPTY);
    c.update({ type: 'set', field: 'entryPrice', value: '37500' });
    c.applyBarsRequest(null, 5, BARS, false, PRICES, 'exitPrice');
    expect([c.getState().draft.entryPrice, c.getState().draft.exitPrice]).toEqual(['37500', '']);

    const c2 = await open(EMPTY);
    c2.update({ type: 'set', field: 'entryPrice', value: '3' });
    c2.update({ type: 'set', field: 'entryPrice', value: '' });
    c2.applyBarsRequest(null, 5, BARS, false, PRICES);
    expect([c2.getState().draft.entryPrice, c2.getState().draft.exitPrice]).toEqual(['', '36880']);
  });
});
