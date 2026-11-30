// 記録する画面で銘柄の名前から銘柄を当てる（Issue #23・設計書 C92）: 明細を読み取って記録したときの要求の本文（AC-3・AC-4）・
// 銘柄の欄の下の 1 行（AC-5）・詳細の「すべての欄」の限月（AC-7）。偽の API（tests/ui/helpers/fake-api.ts）で controller を
// 通して確かめる。値はすべて架空
import { describe, expect, it } from 'vitest';
import { guessInstrument } from '../../core/instrument-guess';
import type { InstrumentRecord, TradeRecord } from '../../core/record';
import { currencyView } from '../../ui/src/lib/currency';
import { guessLine } from '../../ui/src/lib/instrument-guess-line';
import { createRecordController, type RecordController } from '../../ui/src/lib/record-controller';
import { applyDraft, readDraft } from '../../ui/src/lib/record-form';
import { recordFields } from '../../ui/src/lib/trade-view';
import { defaultAccount } from './helpers/accounts';
import { createFakeApi, type FakeApi } from './helpers/fake-api';
import { E1 } from './helpers/record-drafts';
import {
  blobOf,
  fakePreview,
  pngBytes,
  preparedImage,
  ROW_E1,
  statementBody,
} from './helpers/statement-rows';
import { stored } from './helpers/trade-examples';

const NOW = new Date(2026, 10, 12, 9, 0).getTime();
const REF = { year: 2026, month: 11 };

const inst = (
  id: string,
  name: string,
  extra: Partial<InstrumentRecord> = {},
): InstrumentRecord => ({
  id,
  name,
  underlyingKind: 'other',
  productForm: 'spotCfd',
  priceCurrency: null,
  multiplier: 1,
  quantityStep: 1,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});
const N225F = inst('i-n225f', '日経225先物', {
  productForm: 'future',
  underlyingKind: 'index',
  priceCurrency: 'JPY',
  multiplier: 1000,
});
const DAX = inst('i-dax', 'DAX', { underlyingKind: 'index' });

/** 明細の 1 行（決済 2026-11-10 JST）を読み取った記録する画面 */
async function readRow(
  symbol: string,
  instruments: readonly InstrumentRecord[],
): Promise<{ fake: FakeApi; c: RecordController }> {
  const fake = createFakeApi({
    instruments,
    accounts: [defaultAccount(1_000_000)],
    reads: [{ status: 200, body: statementBody([{ ...ROW_E1, symbol }]) }],
  });
  const c = createRecordController({
    api: fake.api,
    now: () => NOW,
    prepare: async () => ({ ok: true, image: preparedImage(fakePreview()) }),
  });
  await c.load();
  await c.readImage(blobOf(pngBytes(1200, 800, 2048)));
  for (const a of [
    { type: 'set', field: 'lc', value: '99.0' },
    { type: 'set', field: 'lcMove', value: 'none' },
    { type: 'set', field: 'timeframeChange', value: 'none' },
  ] as const)
    c.update(a);
  return { fake, c };
}

const instrumentPosts = (fake: FakeApi) =>
  fake.calls.filter((x) => x.method === 'POST' && x.path === '/api/instruments');
const tradePosts = (fake: FakeApi): TradeRecord[] =>
  fake.calls
    .filter((x) => x.method === 'POST' && x.path === '/api/trades')
    .map((x) => x.body as TradeRecord);

describe('明細を読み取って記録する（AC-3・AC-4・KEEP-1）', () => {
  it('AC-3 例 #3: 一覧に無い「日経225先物 2703」→ 限月を外した名前と当てた欄で足し、取引の限月は 2027-03', async () => {
    const { fake, c } = await readRow('日経225先物 2703', []);
    expect(c.getState().read.canSave).toBe(true);
    await c.save();
    expect(c.getState().phase).toBe('saved');
    expect(instrumentPosts(fake).map((x) => x.body)).toEqual([
      {
        name: '日経225先物',
        underlying: '日経225',
        underlyingKind: 'index',
        productForm: 'future',
      },
    ]);
    const added = fake.instruments.find((i) => i.name === '日経225先物');
    const t = tradePosts(fake)[0];
    expect(t?.instrumentId).toBe(added?.id);
    expect(t?.contractMonth).toBe('2027-03');
  });

  it('AC-4 例 #2: 一覧に「日経225先物」→ 銘柄を足さず、その銘柄・限月 2027-03 で記録する', async () => {
    const { fake, c } = await readRow('日経225先物 2703', [N225F]);
    await c.save();
    expect(instrumentPosts(fake)).toHaveLength(0);
    const t = tradePosts(fake)[0];
    expect(t?.instrumentId).toBe(N225F.id);
    expect(t?.contractMonth).toBe('2027-03');
  });

  it('KEEP-1 例 #1: 同じ名前が一覧にある → 足さず、限月を本文に入れない', async () => {
    const { fake, c } = await readRow('日経225先物', [N225F]);
    await c.save();
    expect(instrumentPosts(fake)).toHaveLength(0);
    expect(tradePosts(fake)[0]).not.toHaveProperty('contractMonth');
  });

  it('例 #8: 当てるものが無い名前 → 今と同じく名前だけで足す', async () => {
    const { fake, c } = await readRow('架空銘柄Q', []);
    await c.save();
    expect(instrumentPosts(fake).map((x) => x.body)).toEqual([{ name: '架空銘柄Q' }]);
    expect(tradePosts(fake)[0]).not.toHaveProperty('contractMonth');
  });

  it('例 #2 の銘柄の価格の通貨は流し込みでも限月を外した銘柄から読む（JPY 建て・円の口座 → 損益を入れる）', async () => {
    const { c } = await readRow('日経225先物 2703', [N225F]);
    expect(c.getState().draft.pnlYen).not.toBe('');
  });
});

describe('手で入れた名前も同じ（決済の時刻から限月の年）', () => {
  const ctx = { instruments: [DAX], accounts: [defaultAccount(1_000_000)] };
  it('例 #5: 「ドイツ40 CFD」→ 原資産 DAX・株価指数で足す（数に効く欄は名前だけで足すときと同じ）', () => {
    const d = applyDraft(
      { ...E1, exitTime: '2026-11-10T10:30' },
      { type: 'set', field: 'instrumentName', value: 'ドイツ40 CFD' },
    );
    const r = readDraft(d, ctx);
    expect(r.instrument).toEqual({
      name: 'ドイツ40 CFD',
      create: { underlying: 'DAX', underlyingKind: 'index', productForm: 'spotCfd' },
    });
    expect(r.currency?.price).toBeNull();
    expect(r.currency?.fxShown).toBe(false);
    expect(r.body).not.toHaveProperty('contractMonth');
  });
  it('例 #14: 決済の時刻が無い間は当てない（名前だけ・1 行なし）', () => {
    const d = { ...E1, exitTime: '', instrumentName: '日経225先物 2703' };
    const r = readDraft(d, ctx);
    expect(r.instrument).toEqual({ name: '日経225先物 2703' });
    expect(r.currency?.instrumentNote).toBeUndefined();
  });
  it('KEEP-3: 当てても判定・R・1R・リスクは名前だけで足すときと同じ', () => {
    const base = { ...E1, exitTime: '2026-11-10T10:30', pnlYen: '-8,000' };
    const a = readDraft({ ...base, instrumentName: '日経225先物 2703' }, ctx);
    const b = readDraft({ ...base, instrumentName: '架空銘柄Q' }, ctx);
    expect(a.preview.judgment?.grade).toBeDefined();
    expect(a.preview.oneRYen).toBeDefined();
    expect(a.preview.judgment).toEqual(b.preview.judgment);
    expect(a.preview.r).toEqual(b.preview.r);
    expect(a.preview.oneRYen).toEqual(b.preview.oneRYen);
    expect(a.preview.riskPct).toEqual(b.preview.riskPct);
  });
  it('直す画面（文脈に元の取引）は当てない（KEEP-2）', () => {
    const t = stored('t1', {});
    const d = { ...E1, exitTime: '2026-11-10T10:30', instrumentName: '日経225先物 2703' };
    const r = readDraft(d, {
      ...ctx,
      base: { instrumentId: 'x', accountId: '', snapshot: t.snapshot },
    });
    expect(r.instrument).toEqual({ name: '日経225先物 2703' });
    expect(r.body).not.toHaveProperty('contractMonth');
  });
});

describe('銘柄の欄の下の 1 行（AC-5）', () => {
  const line = (name: string, list: readonly InstrumentRecord[]) =>
    guessLine(guessInstrument(name, list, REF), name);
  it('例 #2・#3・#5 は表の文言、#1・#8 は出さない', () => {
    expect(line('日経225先物 2703', [N225F])).toBe('「日経225先物」に記録 · 限月 2027-03');
    expect(line('日経225先物 2703', [])).toBe(
      '「日経225先物」を追加: 先物 · 株価指数 · 限月 2027-03',
    );
    expect(line('ドイツ40 CFD', [DAX])).toBe('追加: 現物・CFD · 株価指数 · 原資産 DAX');
    expect(line('日経225先物', [N225F])).toBeUndefined();
    expect(line('架空銘柄Q', [])).toBeUndefined();
  });
  it('欄の下の 1 行: 当てた 1 行 → 建ての通貨の 1 行の順につなぐ', () => {
    const base = { price: 'USD', account: 'JPY', fxShown: true } as const;
    expect(
      currencyView(
        { ...base, matched: true, instrumentNote: '「架空指数A」に記録 · 限月 2027-03' },
        undefined,
      ).instrumentHint,
    ).toBe('「架空指数A」に記録 · 限月 2027-03 · USD 建て');
    expect(currencyView({ ...base, matched: true }, undefined).instrumentHint).toBe('USD 建て');
    expect(
      currencyView(
        { ...base, price: null, matched: false, instrumentNote: '追加: 先物' },
        undefined,
      ).instrumentHint,
    ).toBe('追加: 先物');
  });
  it('記録する画面の読みが 1 行を渡す', async () => {
    const { c } = await readRow('日経225先物 2703', []);
    expect(c.getState().read.currency?.instrumentNote).toBe(
      '「日経225先物」を追加: 先物 · 株価指数 · 限月 2027-03',
    );
  });
});

describe('詳細の「すべての欄」の限月（AC-7）', () => {
  const labels = (t: ReturnType<typeof stored>) =>
    Object.fromEntries(recordFields(t, '日経225先物').map((r) => [r.label, r.value]));
  it('足を持たない取引で限月があれば「限月」の行、無ければ出さない', () => {
    expect(labels(stored('t1', { contractMonth: '2027-03' })).限月).toBe('2027-03');
    expect(labels(stored('t2', {}))).not.toHaveProperty('限月');
  });
});
