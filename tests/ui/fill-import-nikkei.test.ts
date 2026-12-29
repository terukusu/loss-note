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
import {
  ADD_LEGS_MSG,
  planAddLegs,
  positionUnderlying,
  underlyingKey,
} from '../../ui/src/lib/statement-add-legs';
import { parseReadResponse } from '../../ui/src/lib/statement-fill';
import { optionInstrumentName } from '../../ui/src/lib/statement-positions';
import { defaultAccount } from './helpers/accounts';
import { type CsvFill, csvText } from './helpers/fill-csv';
import { ADD_C, optionRowJson } from './helpers/statement-rows';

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

/**
 * 乗数の食い違う組をすり抜けない（C133）。1 行 = 銘柄の名前・乗数・明細の原資産 → 取り込みと記録する画面で当たるか（名前の当て方は
 * 同じ関数）・明細から足を追加できるか。原資産はどれも「日経225」。「同じ名前」は本人が乗数を決めた銘柄なので当たるが、足は乗数が
 * 違えば追加しない
 */
describe('乗数の表: オプション', () => {
  const T = true;
  const F = false;
  it.each([
    // 名前, 乗数, 明細の原資産, 当たる, 足を追加
    ['日経225オプション', 1000, '225ＯＰ', T, T],
    ['日経225オプション', 1000, '日経225OP', T, T],
    ['日経225オプション', 1000, '225ミニＯＰ', F, F],
    ['日経225オプション', 1000, '日経225ミニOP', F, F],
    ['日経225オプション', 1000, '225マイクロＯＰ', F, F],
    ['日経225オプション', 100, '225ＯＰ', F, F],
    ['日経225オプション', 100, '日経225OP', F, F],
    ['日経225オプション', 100, '225ミニＯＰ', F, F],
    ['日経225オプション', 100, '日経225オプション', T, F],
    ['日経225オプション', 100, '日経225', T, F],
    ['日経225オプション', 1, '225ＯＰ', F, F],
    ['日経225Mオプション', 100, '225ＯＰ', F, F],
    ['日経225Mオプション', 100, '日経225OP', F, F],
    ['日経225OP', 100, '日経225', F, F],
    ['日経225OPオプション', 100, '日経225OP', F, F],
    ['日経225', 100, '日経225OP', F, F],
    ['日経225ミニオプション', 100, '225ミニＯＰ', T, T],
    ['日経225ミニオプション', 100, '日経225ミニOP', T, T],
    ['日経225ミニオプション', 100, '225ＯＰ', F, F],
    ['日経225ミニオプション', 1000, '225ミニＯＰ', F, F],
    ['日経225ミニオプション', 1000, '日経225ミニOP', F, F],
    ['日経225ミニオプション', 1000, '225ＯＰ', F, F],
    ['日経225マイクロオプション', 10, '225ＯＰ', F, F],
    ['日経225マイクロオプション', 10, '日経225OP', F, F],
  ] as const)('%s（%d）に %s', (name, multiplier, underlying, hit, add) => {
    const i = inst('x', name, multiplier);
    expect(optionInstrumentName(underlying, [i]).matched).toBe(hit);
    // 数字で終わる原資産の CSV の名前は、年と区切れないので読まない
    if (!/\d$/.test(underlying)) {
      const m = build(`${underlying}27年01月限プット30,000円`, [i]);
      expect(m.positions.some((p) => p.instrumentId === 'x')).toBe(hit);
    }
    const r = parseReadResponse({
      kind: 'statement',
      rows: [optionRowJson({ ...ADD_C, underlying })],
    });
    if (!r) throw new Error('応答の形');
    const p = planAddLegs({
      legs: [],
      instrumentName: name,
      instruments: [i],
      rows: r.rows,
      sheet: 1,
      zone: null,
    });
    expect(p.kind === 'added').toBe(add);
    if (multiplier !== 1000 && underlying === '225ＯＰ' && !name.includes('ミニ'))
      expect(p.notice).toBe(ADD_LEGS_MSG.multiplier);
  });

  it('価格の通貨が違う銘柄にも足を追加しない', () => {
    const usd = { ...REGULAR, priceCurrency: 'USD' };
    const r = parseReadResponse({
      kind: 'statement',
      rows: [optionRowJson({ ...ADD_C, underlying: '225ＯＰ' })],
    });
    expect(positionUnderlying(usd.name, [usd], r?.rows ?? [])).toEqual({ reason: 'multiplier' });
  });

  it('原資産だけが日経225の銘柄（ウィークリー）より、名前で分かる銘柄を先に当てる', () => {
    const weekly = inst('w', '日経225ウィークリーオプション', 1000);
    expect(optionInstrumentName('225ＯＰ', [weekly, REGULAR]).name).toBe(REGULAR.name);
    expect(optionInstrumentName('225ＯＰ', [weekly, REGULAR_OP]).name).toBe(REGULAR_OP.name);
  });
});

describe('乗数の表: 先物（取り込みと記録する画面）', () => {
  const VI = '日経平均VI先物';
  it.each([
    // 銘柄の名前, 乗数, 明細の名前, 当たる
    [VI, 10_000, 'VI先物27年01月限', true],
    [VI, 1, 'VI先物27年01月限', false],
    [VI, 1000, 'VI先物27年01月限', false],
    ['日経225ラージ', 1000, '225ラージ27年03月限', false],
    ['日経225先物ラージ', 1000, '日経225ラージ先物27年03月限', true],
    ['日経225先物ラージ', 100, '日経225ラージ先物27年03月限', false],
    ['日経225mini先物', 100, '日経225ミニ先物27年03月限', true],
    ['日経225mini先物', 1000, '日経225ミニ先物27年03月限', false],
    ['日経225mini先物', 1, '日経225ミニ先物27年03月限', false],
    ['日経225micro先物', 10, '日経225マイクロ先物27年03月限', true],
    ['日経225micro先物', 100, '日経225マイクロ先物27年03月限', false],
    ['日経225mini先物', 100, '日経225マイクロ先物27年03月限', false],
    ['日経225先物', 1000, '日経225ラージ先物27年03月限', false],
  ] as const)('%s（%d）に %s → %s', (name, multiplier, symbol, hit) => {
    const i = inst('x', name, multiplier, 'future', name === VI ? '日経平均VI' : '日経225');
    const g = guessInstrument(symbol, [i], { year: 2027, month: 1 });
    expect(g?.kind === 'month' && g.instrument.id === 'x').toBe(hit);
    expect(build(symbol, [i]).candidates.some((c) => c.instrumentId === 'x')).toBe(hit);
  });

  it('乗数 1 の「日経平均VI先物」しか無ければ、乗数 10000・原資産「日経平均VI」の銘柄を追加する', () => {
    const m = build('VI先物27年01月限', [inst('x', VI, 1, 'future', '日経平均VI')]);
    expect(m.additions[0]?.create).toMatchObject({
      underlying: '日経平均VI',
      defaults: { multiplier: 10_000, priceCurrency: 'JPY' },
    });
  });
});
