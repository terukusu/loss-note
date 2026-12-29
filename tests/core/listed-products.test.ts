// 日経 225 の上場の先物・オプションの見分けと 1 枚の乗数（core/instrument-guess.ts。Issue #449・設計書 C133）
import { describe, expect, it } from 'vitest';
import {
  listedFutureOf,
  listedOptionInstrumentOf,
  listedOptionOf,
  listedSpelling,
} from '../../core/instrument-guess';
import type { InstrumentRecord } from '../../core/record';

const seen = (p: ReturnType<typeof listedOptionOf>) => (p === null ? null : [p.size, p.multiplier]);

describe('オプションの名前', () => {
  it.each([
    '225ＯＰ',
    '225OP',
    '２２５ｏｐ',
    '225 OP',
    '225',
    '225オプション',
    '225ｵﾌﾟｼｮﾝ',
    '日経225',
    '日経225オプション',
    '日経225OPオプション',
    '日経平均オプ',
    'Nikkei 225 OP',
  ])('%s → 通常（1000）', (n) => expect(seen(listedOptionOf(n))).toEqual(['regular', 1000]));

  it.each([
    '225ミニOP',
    '225ﾐﾆＯＰ',
    '225miniOP',
    '225ＭＩＮＩＯＰ',
    '225OPミニ',
    '225OP mini',
    'ミニ225オプション',
    '日経225ミニオプション',
    '日経225mini オプション',
    '日経225オプション（ミニ）',
  ])('%s → ミニ（100）', (n) => expect(seen(listedOptionOf(n))).toEqual(['mini', 100]));

  it.each([
    '225マイクロOP',
    '225ﾏｲｸﾛＯＰ',
    '225microOP',
    'マイクロ日経225オプション',
    '日経225ラージオプション',
    '225ミニマイクロOP',
    'TOPIXオプション',
    'S&P500 OP',
    '架空225OP',
    '日経225VIオプション',
    '1225OP',
    'OP',
    '',
  ])('%s → 分からない（聞く）', (n) => expect(listedOptionOf(n)).toBeNull());
});

describe('一覧の銘柄', () => {
  const inst = (
    name: string,
    underlying?: string,
    productForm: 'option' | 'future' = 'option',
  ) => ({
    name,
    productForm,
    ...(underlying === undefined ? {} : { underlying }),
  });
  it('名前で決まらなければ原資産で。大きさは名前と原資産のどちらの印も数える', () => {
    expect(listedOptionInstrumentOf(inst('大阪のOP', '日経225'))?.size).toBe('regular');
    expect(listedOptionInstrumentOf(inst('日経225ミニオプション', '日経225'))?.size).toBe('mini');
    expect(listedOptionInstrumentOf(inst('大阪のミニ', '日経225'))?.size).toBe('mini');
    expect(listedOptionInstrumentOf(inst('大阪のOP', '日経225ミニ'))?.size).toBe('mini');
    expect(listedOptionInstrumentOf(inst('大阪のマイクロ', '日経225'))).toBeNull();
    expect(listedOptionInstrumentOf(inst('225ミニOP', '日経225マイクロ'))).toBeNull();
  });
  it('先物の形の銘柄・ほかの物は null', () => {
    expect(listedOptionInstrumentOf(inst('日経225', '日経225', 'future'))).toBeNull();
    expect(listedOptionInstrumentOf(inst('TOPIXオプション', 'TOPIX'))).toBeNull();
  });
});

describe('先物の名前', () => {
  it.each([
    ['日経225ラージ', 1000],
    ['日経225mini', 100],
    ['日経225ﾐﾆ先物', 100],
    ['日経225マイクロ先物', 10],
    ['マイクロ日経225', 10],
    ['VI先物', 10_000],
    ['日経平均ＶＩ先物', 10_000],
  ])('%s → %d', (n, m) => expect(listedFutureOf(n)?.multiplier).toBe(m));
  // 印の無い日経 225 はどの大きさか推測しない
  it.each([
    '日経225先物',
    '日経225ミニマイクロ',
    '225ミニ',
    'VIX先物',
    '米国VI先物',
    'VIミニ先物',
    'TOPIX先物',
    '架空マイクロ先物',
    'NYダウ先物',
  ])('%s → 当てない', (n) => expect(listedFutureOf(n)).toBeNull());
});

describe('追加する銘柄の原資産の書き方', () => {
  const rec = (name: string, underlying: string): InstrumentRecord => ({
    id: name,
    name,
    underlying,
    underlyingKind: 'index',
    productForm: 'future',
    priceCurrency: 'JPY',
    multiplier: 1000,
    quantityStep: 1,
    createdAt: 1,
    updatedAt: 1,
  });
  const ref = { year: 2027, month: 1 };
  it('一覧の日経 225 の書き方 → 無ければ「日経225」。オプションの印の残る書き方は借りない', () => {
    expect(listedSpelling('nikkei225', [rec('先物A', '日経平均')], ref)).toBe('日経平均');
    expect(listedSpelling('nikkei225', [rec('A', '日経225OP')], ref)).toBe('日経225');
    expect(listedSpelling('nikkei225', [], ref)).toBe('日経225');
  });
});
