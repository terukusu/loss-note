// 取り込みの確認の画面の日付だけの取引の行（ui/src/lib/fill-import-view.ts の candidateLines。Issue #393 の AC-11 の「取り込みの
// 確認の行」・設計書 C115）と、株の追加する銘柄の欄の添え（additionHints）。端末の時間帯が日本時間でなくても時・分が出ず、日付が
// ずれない。値はすべて架空（銘柄 架空株X・コード 9999）
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFillCsv } from '../../ui/src/lib/fill-csv';
import { buildImport, type ImportModel } from '../../ui/src/lib/fill-import';
import { EMPTY_ADDITION_TEXT, readAddition } from '../../ui/src/lib/fill-import-additions';
import {
  additionHints,
  additionPlaceholders,
  additionsRowNote,
  additionsStatus,
  candidateLines,
  importDays,
} from '../../ui/src/lib/fill-import-view';
import { defaultAccount } from './helpers/accounts';
import { STOCK_EX1, type StockFill, stockCsv } from './helpers/stock-csv';

const node = (globalThis as unknown as { process: { env: Record<string, string | undefined> } })
  .process;
const CLOCK = /\d{1,2}:\d{2}/;

function model(rows: readonly StockFill[]): ImportModel {
  const r = readFillCsv(stockCsv(rows));
  if (r.kind !== 'fills') throw new Error('読めない');
  return buildImport({
    images: [{ rows: r.rows }],
    zone: 'jst',
    instruments: [],
    accounts: [defaultAccount(1_000_000)],
    accountId: 'default',
    saved: [],
  });
}

for (const tz of ['Asia/Tokyo', 'America/New_York']) {
  describe(`AC-11: 取り込みの確認の行（端末の時間帯 ${tz}）`, () => {
    let before: string | undefined;
    beforeAll(() => {
      before = node.env.TZ;
      node.env.TZ = tz;
    });
    afterAll(() => {
      if (before === undefined) delete node.env.TZ;
      else node.env.TZ = before;
    });

    it('例 #1: 「11/2 → 11/5」・「決済 11/05」・行のどの文字にも時・分が無い', () => {
      const m = model(STOCK_EX1);
      const c = m.candidates[0];
      if (c === undefined) throw new Error('候補が無い');
      const l = candidateLines(c.view);
      expect(l.clock).toBe('11/2 → 11/5');
      expect(l.time).toBe('決済 11/05');
      expect(l.dated.startsWith('11/05 · ')).toBe(true);
      expect(l.label).toBe('架空株X L 11/05 決済を取り込む');
      for (const t of [l.clock, l.time, l.dated, l.label, l.detail, l.sub, l.head])
        expect(t, t).not.toMatch(CLOCK);
      // 日付だけの取引は決済の月（日本時間）の束・見出しは取引のタブの月の区切りと同じ（デザインレビュー 1）
      expect(importDays([c]).map((d) => [d.key, d.title, d.summary])).toEqual([
        ['m-2026-11', '2026年11月', '1 件'],
      ]);
    });

    it('同じ日に建てて返済した取引は日付を 1 つにする（デザインレビュー 3）', () => {
      const m = model([
        { day: '2026/11/10', kind: '信用新規買', qty: 100, price: 500 },
        { day: '2026/11/10', kind: '信用返済売', qty: 100, price: 520, amount: 2000 },
      ]);
      const c = m.candidates[0];
      if (c === undefined) throw new Error('候補が無い');
      expect(candidateLines(c.view).clock).toBe('11/10');
    });
  });
}

describe('追加する銘柄の欄の添え（株・#393）', () => {
  it('株の約定履歴から足す銘柄: 「空なら 1」「空なら JPY」', () => {
    const a = model(STOCK_EX1).additions[0];
    if (a === undefined) throw new Error('追加する銘柄が無い');
    const r = readAddition(a, EMPTY_ADDITION_TEXT, 'USD');
    expect(additionHints(a, r, 'USD')).toEqual({
      multiplier: '空なら 1',
      priceCurrency: '空なら JPY',
    });
  });
});

describe('デザインレビューの直し（#393 の PR-B）', () => {
  it('1: 日付だけの取引は決済の月で束ねる（11 月 2 件・12 月 1 件 = 束 2 つ・行は束の中）', () => {
    const m = model([
      { day: '2026/11/02', kind: '信用新規買', qty: 100, price: 1000, fee: '-' },
      { day: '2026/11/05', kind: '信用返済売', qty: 100, price: 950, fee: '-', amount: -5000 },
      { day: '2026/11/10', kind: '信用新規買', qty: 100, price: 500, fee: '-' },
      { day: '2026/11/30', kind: '信用返済売', qty: 100, price: 520, fee: '-', amount: 2000 },
      { day: '2026/12/01', kind: '信用新規売', qty: 100, price: 800, fee: '-' },
      { day: '2026/12/03', kind: '信用返済買', qty: 100, price: 780, fee: '-', amount: 2000 },
    ]);
    expect(importDays(m.candidates).map((d) => [d.key, d.title, d.items.length])).toEqual([
      ['m-2026-11', '2026年11月', 2],
      ['m-2026-12', '2026年12月', 1],
    ]);
  });

  it('4: 追加する銘柄の欄の置き文字（株 = 1・JPY）', () => {
    const a = model(STOCK_EX1).additions[0];
    if (a === undefined) throw new Error('追加する銘柄が無い');
    const { defaults: _d, ...plain } = a.create;
    expect(additionPlaceholders(a)).toEqual({ multiplier: '1', priceCurrency: 'JPY' });
    expect(additionPlaceholders({ create: { ...plain, productForm: 'option' } })).toEqual({
      multiplier: null,
      priceCurrency: null,
    });
    expect(additionPlaceholders({ create: plain })).toEqual({
      multiplier: '1',
      priceCurrency: null,
    });
  });

  it('5: 入れなくてよいときは追加する銘柄の行に名前と「そのまま追加」', () => {
    const m = model(STOCK_EX1);
    const s = additionsStatus(m, new Set(), {}, 'JPY');
    expect(additionsRowNote(s)).toBe('架空株X · そのまま追加');
    expect(additionsRowNote({ ...s, waiting: 1 })).toBeNull();
    expect(additionsRowNote({ ...s, errors: 1 })).toBeNull();
    const r = s.readings[0];
    if (r === undefined) throw new Error('読みが無い');
    const named = (name: string) => ({ ...r, addition: { ...r.addition, name } });
    expect(
      additionsRowNote({ ...s, readings: [named('A'), named('B'), named('C'), named('D')] }),
    ).toBe('A・B ほか 2 · そのまま追加');
  });
});
