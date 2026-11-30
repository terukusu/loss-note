// 設定の銘柄の画面の「同じ銘柄として数える」（Issue #140 の AC-5〜AC-7・KEEP-1・KEEP-3）の表示の形。名前・値はすべて架空
import { describe, expect, it } from 'vitest';
import type { InstrumentRecord } from '../../core/record';
import {
  GROUP_LEAVES,
  GROUP_NEEDS_CURRENCY,
  groupPreview,
  groupRowLine,
  underlyingCandidates,
} from '../../ui/src/lib/instrument-group-view';
import { findInstrument } from '../../ui/src/lib/instrument-name';
import { resolveInstrument } from '../../ui/src/lib/instrument-resolve';
import { createRequest } from '../../ui/src/lib/request';
import { instrumentDraftOf } from '../../ui/src/lib/settings-form';
import { tradeRow } from '../../ui/src/lib/trade-view';
import { createFakeApi } from './helpers/fake-api';
import { L1, stored } from './helpers/trade-examples';

function inst(id: string, name: string, over: Partial<InstrumentRecord> = {}): InstrumentRecord {
  return {
    id,
    name,
    underlyingKind: 'index',
    productForm: 'spotCfd',
    priceCurrency: 'EUR',
    multiplier: 1,
    quantityStep: 1,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...over,
  };
}

/** 例の表 #1: X40（原資産 架空指数X）と 架空指数X */
const X40_U = inst('a', 'X40', { underlying: '架空指数X' });
const X_IDX = inst('b', '架空指数X');
const EX1 = [X40_U, X_IDX];
/** 例の表 #2: X40（原資産 空）と 架空指数X */
const X40 = inst('a', 'X40');
const EX2 = [X40, X_IDX];

describe('AC-5: 一覧の行の「同じ銘柄として数える」', () => {
  it('#1 の 2 行にまとまりの名前と相手の名前', () => {
    expect(groupRowLine('a', EX1)).toBe(
      '同じ銘柄として数える: 架空指数X · EUR（ほかに 架空指数X）',
    );
    expect(groupRowLine('b', EX1)).toBe('同じ銘柄として数える: 架空指数X · EUR（ほかに X40）');
  });
  it('#2 の 2 行には出ない（1 銘柄だけのまとまり）', () => {
    expect(groupRowLine('a', EX2)).toBeNull();
    expect(groupRowLine('b', EX2)).toBeNull();
  });
  it('価格の通貨が未設定の銘柄には出ない', () => {
    const list = [inst('a', 'X40', { underlying: '架空指数X', priceCurrency: null }), X_IDX];
    expect(groupRowLine('a', list)).toBeNull();
  });
  it('相手が 4 銘柄以上なら 3 つと「ほか N 銘柄」', () => {
    const list = ['P', 'Q', 'R', 'S', 'T'].map((n) => inst(n, n, { underlying: '架空指数Z' }));
    expect(groupRowLine('P', list)).toBe(
      '同じ銘柄として数える: 架空指数Z · EUR（ほかに Q、R、S ほか 1 銘柄）',
    );
  });
});

describe('AC-6: 原資産の欄の候補', () => {
  it('#2 の X40 を編集すると候補は「架空指数X」だけ（自分の名前は出ない）', () => {
    expect(underlyingCandidates('a', EX2)).toEqual(['架空指数X']);
  });
  it('同一視で重複を除く（一覧の並びで先の書き方）', () => {
    const list = [
      inst('a', 'X40'),
      inst('b', '架空指数X'),
      inst('c', 'XB', { underlying: ' 架空指数Ｘ ' }),
      inst('d', 'Y', { underlying: '架空指数Y' }),
    ];
    expect(underlyingCandidates('a', list)).toEqual(['架空指数Ｘ', '架空指数Y']);
  });
  it('自分の原資産と同じものも出さない', () => {
    expect(underlyingCandidates('a', EX1)).toEqual([]);
  });
});

describe('AC-7: 保存したらどの銘柄と一緒に数えるか', () => {
  const draft = instrumentDraftOf(X40);
  it('#2 の X40 の原資産に「架空指数X」と打つと文が出る', () => {
    expect(groupPreview('a', draft, EX2)).toBeNull();
    expect(groupPreview('a', { ...draft, underlying: '架空指数X' }, EX2)).toBe(
      '架空指数X と同じ銘柄として数えます',
    );
  });
  it('通貨を未設定にすると案内に替わる', () => {
    expect(groupPreview('a', { ...draft, underlying: '架空指数X', priceCurrency: '' }, EX2)).toBe(
      GROUP_NEEDS_CURRENCY,
    );
    expect(GROUP_NEEDS_CURRENCY).toBe('価格の通貨を選ぶと、同じ原資産の銘柄とまとめて数えます');
  });
  it('通貨が未設定でも、同じ原資産の銘柄が無ければ出さない', () => {
    expect(
      groupPreview('a', { ...draft, underlying: '架空指数Q', priceCurrency: '' }, EX2),
    ).toBeNull();
  });
  it('通貨の形が誤りの間は出さない（欄の誤りの文に任せる）', () => {
    expect(
      groupPreview('a', { ...draft, underlying: '架空指数X', priceCurrency: 'EU' }, EX2),
    ).toBeNull();
  });
  it('小文字の通貨・全角の原資産でも同じ', () => {
    expect(
      groupPreview('a', { ...draft, underlying: '架空指数Ｘ', priceCurrency: 'eur' }, EX2),
    ).toBe('架空指数X と同じ銘柄として数えます');
  });
  it('オプションにすると先物・CFD とはまとめない', () => {
    expect(
      groupPreview('a', { ...draft, underlying: '架空指数X', productForm: 'option' }, EX2),
    ).toBeNull();
  });
  it('今は一緒に数えている銘柄を、どれともまとめない値に直すと知らせる', () => {
    const d1 = instrumentDraftOf(X40_U);
    // 保存済みと同じまとまりの間は出さない（N6。一覧の行に出ている）
    expect(groupPreview('a', d1, EX1)).toBeNull();
    expect(groupPreview('a', { ...d1, priceCurrency: 'USD' }, EX1)).toBe(GROUP_LEAVES);
  });
});

describe('KEEP-1: 記録する・直す画面の銘柄の当て方は名前だけ', () => {
  it('原資産「架空指数X」の X40 があっても、名前「架空指数X」は X40 に当たらない', () => {
    const x40 = X40_U;
    expect(findInstrument('架空指数X', [x40])).toBeUndefined();
    expect(findInstrument('架空指数X', EX1)?.id).toBe('b');
  });
  it('記録の道: 一覧に「架空指数X」が無ければ、原資産「架空指数X」の X40 に当てず名前だけで足す', async () => {
    const fake = createFakeApi({ instruments: [X40_U] });
    const request = createRequest(fake.api);
    const matched = findInstrument('架空指数X', [X40_U])?.id;
    const out = await resolveInstrument(request, '架空指数X', matched, [X40_U]);
    expect(out.id).not.toBe(X40_U.id);
    expect(fake.calls.filter((c) => c.method === 'POST')).toEqual([
      expect.objectContaining({ path: '/api/instruments', body: { name: '架空指数X' } }),
    ]);
    expect(out.instruments.map((i) => i.name)).toEqual(['X40', '架空指数X']);
  });
});

describe('KEEP-3: 取引の行の銘柄の名前は、その取引の銘柄の名前のまま', () => {
  it('#1 の X40 の取引の行の銘柄は「X40」', () => {
    const t = stored('x1', { ...L1.record, instrumentId: 'a' });
    expect(tradeRow(t, EX1).instrumentName).toBe('X40');
  });
});
