// 日経 225 のオプション・先物の取り込みの銘柄の当て方と既定の乗数（Issue #449・設計書 C133）。価格・数量・日付はすべて架空
import { describe, expect, it } from 'vitest';
import { guessInstrument } from '../../core/instrument-guess';
import type { InstrumentRecord, ProductForm, StoredTrade } from '../../core/record';
import { readFillCsv } from '../../ui/src/lib/fill-csv';
import { buildImport, type ImportModel } from '../../ui/src/lib/fill-import';
import {
  additionBody,
  EMPTY_ADDITION_TEXT,
  readAddition,
} from '../../ui/src/lib/fill-import-additions';
import {
  additionHints,
  additionPlaceholders,
  additionsStatus,
  currencyField,
} from '../../ui/src/lib/fill-import-view';
import { positionUnderlying, underlyingKey } from '../../ui/src/lib/statement-add-legs';
import { optionInstrumentName } from '../../ui/src/lib/statement-positions';
import { defaultAccount } from './helpers/accounts';
import { type CsvFill, csvText } from './helpers/fill-csv';

const inst = (
  id: string,
  name: string,
  multiplier: number,
  productForm: ProductForm = 'option',
  underlying = '日経225',
): InstrumentRecord => ({
  id,
  name,
  underlying,
  underlyingKind: 'index',
  productForm,
  priceCurrency: 'JPY',
  multiplier,
  quantityStep: 1,
  createdAt: 1,
  updatedAt: 1,
});
const REGULAR = inst('reg', '日経225オプション', 1000);
const REGULAR_OP = inst('regop', '日経225OPオプション', 1000, 'option', '日経225OP');
const MINI = inst('mini', '日経225ミニオプション', 100);
const FUTURE = inst('fut', '日経225', 1000, 'future');

const csv = (symbol: string): CsvFill[] => [
  { at: '2027/01/05 10:00', symbol, kind: '新規買', price: 50, qty: 1, fee: 10, tax: 1 },
  {
    at: '2027/01/05 14:00',
    symbol,
    kind: '決済売',
    price: 60,
    qty: 1,
    fee: 10,
    tax: 1,
    lotDay: '2027/01/05',
    lotPrice: 50,
    lotFee: 10,
    lotTax: 1,
    pnl: 9_978,
  },
];
const build = (
  symbol: string,
  instruments: readonly InstrumentRecord[],
  saved: readonly StoredTrade[] = [],
): ImportModel => {
  const r = readFillCsv(csvText(csv(symbol)));
  if (r.kind !== 'fills') throw new Error('CSV として読めない');
  return buildImport({
    images: [{ rows: r.rows }],
    zone: 'jst',
    instruments,
    accounts: [defaultAccount(1_000_000)],
    accountId: 'default',
    saved,
  });
};
const OP = '225ＯＰ27年01月限プット30,000円';
const MINI_OP = '225ミニＯＰ27年01月限プット30,000円';
const used = (m: ImportModel) => m.positions.map((p) => [p.instrumentId, p.awaiting]);

describe('名前の当て方', () => {
  const name = (u: string, list: readonly InstrumentRecord[], last?: string) =>
    optionInstrumentName(u, list, last);
  it('通常はミニに、ミニは通常に当たらない。両方あれば正しい側（一覧の並びによらない）', () => {
    for (const list of [
      [REGULAR, MINI],
      [MINI, REGULAR],
    ]) {
      expect(name('225ＯＰ', list).name).toBe(REGULAR.name);
      for (const u of ['225ミニOP', '225ﾐﾆＯＰ', '225miniOP', '225ＭＩＮＩＯＰ', '225OPミニ'])
        expect(name(u, list).name).toBe(MINI.name);
    }
    expect(name('225ＯＰ', [MINI]).matched).toBe(false);
    expect(name('225ミニOP', [REGULAR]).matched).toBe(false);
  });
  it('マイクロは通常にもミニにも当たらない', () => {
    expect(name('225マイクロOP', [REGULAR, MINI]).matched).toBe(false);
  });
  it('2 つあれば、最後に記録した取引の銘柄 → 印が 1 つだけの名前', () => {
    const both = [REGULAR_OP, REGULAR];
    expect(name('225ＯＰ', both).name).toBe(REGULAR.name);
    expect(name('225ＯＰ', both, REGULAR_OP.name).name).toBe(REGULAR_OP.name);
    expect(name('225ＯＰ', both, MINI.name).name).toBe(REGULAR.name);
  });
  it('名前で当たる銘柄が先（今までと同じ）', () => {
    const direct = inst('direct', '225OP', 1000);
    expect(name('225ＯＰ', [REGULAR, direct]).name).toBe('225OP');
    expect(name('日経225OP', [REGULAR_OP, REGULAR]).name).toBe(REGULAR_OP.name);
  });
  it('先物・別の原資産・乗数や通貨の違う銘柄には当てない', () => {
    const topix = inst('t', 'TOPIXオプション', 1000, 'option', 'TOPIX');
    const wrong = { ...REGULAR, multiplier: 100 };
    const usd = { ...REGULAR, priceCurrency: 'USD' };
    for (const i of [FUTURE, topix, wrong, usd])
      expect(name('225ＯＰ', [i])).toEqual({ name: '225ＯＰ', matched: false });
    expect(name('架空225OP', [REGULAR]).matched).toBe(false);
  });
});

describe('約定の履歴の取り込み', () => {
  it('登録済みの銘柄に当たり、追加する銘柄も乗数待ちも無い', () => {
    const m = build(OP, [FUTURE, MINI, REGULAR_OP, REGULAR]);
    expect(used(m)).toEqual([['reg', undefined]]);
    expect(m.additions).toEqual([]);
    expect(used(build(MINI_OP, [REGULAR, MINI]))).toEqual([['mini', undefined]]);
  });

  it.each([
    [OP, [FUTURE, MINI], 1000],
    [MINI_OP, [FUTURE, REGULAR], 100],
  ] as const)(
    '%s: 一覧に無ければ取引所の乗数・JPY を既定に、聞かずに追加する',
    (symbol, list, n) => {
      const m = build(symbol, list);
      expect(m.positions).toHaveLength(1);
      expect(m.positions[0]?.awaiting).toBeUndefined();
      expect(m.positions[0]?.view.pnl).not.toBeNull();
      const a = m.additions[0];
      if (!a) throw new Error('追加する銘柄が無い');
      const r = readAddition(a, EMPTY_ADDITION_TEXT, 'USD');
      expect(r).toMatchObject({
        multiplier: n,
        priceCurrency: 'JPY',
        awaiting: false,
        ready: true,
      });
      expect(additionBody(a, r)).toMatchObject({
        underlying: '日経225',
        underlyingKind: 'index',
        productForm: 'option',
        multiplier: n,
        priceCurrency: 'JPY',
      });
      expect(additionHints(a, r).multiplier).toBe(`空なら ${n}`);
      expect(additionPlaceholders(a).multiplier).toBe(String(n));
      expect(currencyField(a, EMPTY_ADDITION_TEXT, 'USD', []).value).toBe('JPY');
      expect(additionsStatus(m, new Set(), {}, 'JPY')).toMatchObject({ waiting: 0, blocked: null });
      // 直した値が勝つ
      expect(readAddition(a, { multiplier: '10', priceCurrency: '' }, 'JPY').multiplier).toBe(10);
    },
  );

  it.each(['225マイクロＯＰ', '架空指数ＯＰ'])('%s は今までどおり乗数を聞く', (u) => {
    const m = build(`${u}27年01月限プット30,000円`, [REGULAR, MINI]);
    expect(m.positions[0]?.awaiting).toBe('multiplier');
    expect(m.additions[0]?.create.defaults).toBeUndefined();
  });

  it.each([
    ['日経225ラージ27年03月限', 1000],
    ['VI先物27年01月限', 10_000],
    ['日経225mini27年03月限', 100],
    ['日経225マイクロ27年03月限', 10],
  ])('先物 %s: 一覧に無ければ乗数 %d・JPY が既定', (symbol, n) => {
    const m = build(symbol, []);
    expect(m.candidates).toHaveLength(1);
    expect(m.additions[0]?.create).toMatchObject({
      productForm: 'future',
      defaults: { multiplier: n, priceCurrency: 'JPY' },
    });
  });
});

describe('先物の書き方の違い', () => {
  const fut = (id: string, name: string, multiplier: number) =>
    inst(id, name, multiplier, 'future');
  const VI = fut('vi', '日経平均VI先物', 10_000);
  const LARGE = fut('large', '日経225先物ラージ', 1000);
  const MINI_F = fut('minif', '日経225ミニ先物', 100);
  const MICRO = fut('micro', '日経225マイクロ先物', 10);
  const PLAIN = fut('plain', '日経225先物', 1000);
  const all = [PLAIN, VI, LARGE, MINI_F, MICRO];
  const hit = (symbol: string, list: readonly InstrumentRecord[]) => {
    const m = build(symbol, list);
    expect(m.candidates).toHaveLength(1);
    return [m.candidates[0]?.instrumentId, m.candidates[0]?.body.contractMonth];
  };
  it.each([
    ['VI先物27年01月限', 'vi', '2027-01'],
    ['ＶＩ先物27年01月限', 'vi', '2027-01'],
    ['日経225ラージ27年03月限', 'large', '2027-03'],
    ['日経225mini27年03月限', 'minif', '2027-03'],
    ['ﾐﾆ日経225先物27年03月限', 'minif', '2027-03'],
    ['日経225micro27年03月限', 'micro', '2027-03'],
  ])('%s → %s（限月 %s）', (symbol, id, month) => {
    expect(hit(symbol, all)).toEqual([id, month]);
    expect(hit(symbol, [...all].reverse())).toEqual([id, month]);
  });
  it('違う大きさ・別の形・別の物には当てず、追加する銘柄にする', () => {
    const added = (symbol: string, list: readonly InstrumentRecord[]) => {
      expect(String(hit(symbol, list)[0])).toMatch(/^new:/);
    };
    added('日経225mini27年03月限', [PLAIN, LARGE, MICRO]);
    added('日経225マイクロ27年03月限', [PLAIN, LARGE, MINI_F]);
    added('日経225ラージ27年03月限', [PLAIN, MINI_F, MICRO]);
    // 乗数の違う銘柄（大きさを書き間違えた銘柄）
    added('日経225mini27年03月限', [fut('x', '日経225ミニ先物', 10)]);
    added('VI先物27年01月限', [inst('o', '日経平均VI先物', 10_000, 'spotCfd')]);
    added('VI先物27年01月限', [fut('vix', 'VIX先物', 10_000)]);
  });
  it('大きさの印の無い日経 225 は、書き方の違う銘柄に寄せず、既定の乗数も入れない', () => {
    const m = build('日経225先物27年03月限', [LARGE, MINI_F, MICRO]);
    expect(m.additions[0]?.create.defaults).toBeUndefined();
    expect(m.candidates[0]?.instrumentId).toBe('new:日経225先物');
  });
  it('同じ名前の銘柄があればそれが先。英語の限月（CFD の会社の書き方）は寄せない', () => {
    const own = fut('own', 'VI先物', 1);
    expect(hit('VI先物27年01月限', [VI, own])[0]).toBe('own');
    expect(guessInstrument('VI先物 MAR27', [VI], { year: 2027, month: 1 })?.kind).toBe('new');
  });
});

describe('記録済みの検出（鍵は変えない）', () => {
  it('当たった登録済みの銘柄に取り込んだ取引は、もう一度取り込んでも 2 件にしない', () => {
    const list = [REGULAR_OP, REGULAR];
    const first = build(OP, list).positions[0];
    const saved = [{ id: 's', record: first?.body } as unknown as StoredTrade];
    expect(build(OP, list, saved).skipped).toEqual([{ kind: 'recorded', count: 1 }]);
  });
  it('前の取り込みで追加した「225OP」（原資産なし）があれば今までどおりそれに当たり、記録済みも見つかる', () => {
    const { underlying: _u, ...added } = inst('added', '225OP', 1000);
    const first = build(OP, [added]).positions[0];
    expect(first?.instrumentId).toBe('added');
    const saved = [{ id: 's', record: first?.body } as unknown as StoredTrade];
    const m = build(OP, [REGULAR_OP, REGULAR, added], saved);
    expect(m.positions).toEqual([]);
    expect(m.skipped).toEqual([{ kind: 'recorded', count: 1 }]);
  });
});

describe('明細から足を追加する', () => {
  it('当たった銘柄の原資産と明細の「225ＯＰ」は同じ鍵。ミニ・先物の銘柄とは別', () => {
    const keyOf = (i: InstrumentRecord) => positionUnderlying(i.name, [i], []);
    expect(keyOf(REGULAR)).toEqual({ key: underlyingKey('225ＯＰ') });
    expect(keyOf(REGULAR_OP)).toEqual({ key: underlyingKey('日経225') });
    expect(keyOf(MINI)).toEqual({ key: underlyingKey('225ﾐﾆOP') });
    expect(underlyingKey('225ミニOP')).not.toBe(underlyingKey('225OP'));
  });
});
