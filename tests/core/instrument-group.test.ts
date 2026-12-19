// 銘柄のまとまり（Issue #140・設計書 C89）の規則 R1〜R8 と、例の表 #1〜#13（AC-1〜AC-4・KEEP-5）。名前・値はすべて架空
import { describe, expect, it } from 'vitest';
import { evaluateTrade } from '../../core/evaluate';
import {
  type GroupedInstrument,
  groupByInstrument,
  instrumentGroupKey,
  instrumentGroups,
  UNKNOWN_GROUP_LABEL,
} from '../../core/instrument-group';
import type { AnsweredTrade, InstrumentRecord, ProductForm } from '../../core/record';
import { toTradeInput } from '../../core/record';
import { L1, stored } from '../ui/helpers/trade-examples';

function inst(
  id: string,
  name: string,
  underlying: string,
  productForm: ProductForm,
  priceCurrency: string | null,
  multiplier = 1,
): InstrumentRecord {
  return {
    id,
    name,
    ...(underlying === '' ? {} : { underlying }),
    underlyingKind: 'index',
    productForm,
    priceCurrency,
    multiplier,
    quantityStep: 1,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  };
}

const same = (a: GroupedInstrument, b: GroupedInstrument) => {
  const ka = instrumentGroupKey(a);
  return ka !== null && ka === instrumentGroupKey(b);
};
const labelOf = (list: GroupedInstrument[], id: string) =>
  instrumentGroups(list).find((g) => g.instrumentIds.includes(id))?.label;

// 例の表の銘柄
const X40_U = inst('a', 'X40', '架空指数X', 'spotCfd', 'EUR');
const X_IDX = inst('b', '架空指数X', '', 'spotCfd', 'EUR');
const X40_NONE = inst('a', 'X40', '', 'spotCfd', 'EUR');
const Y_FUT = inst('c', 'Y225先物', '架空指数Y', 'future', 'JPY', 1000);
const Y_CFD = inst('d', 'Y225', '架空指数Y', 'spotCfd', 'JPY', 10);
const Y_USD = inst('e', 'Y225ドル', '架空指数Y', 'future', 'USD', 5);
const X40_WIDE = inst('a', 'X40', ' 架空指数Ｘ ', 'spotCfd', 'EUR');
const X40_UNSET = inst('a', 'X40', '架空指数X', 'spotCfd', null);
const X40B_UNSET = inst('f', 'X40B', '架空指数X', 'spotCfd', null);
const Y_OPT = inst('g', 'Yオプション', '架空指数Y', 'option', 'JPY', 1000);
const Y_MINI_OPT = inst('h', 'Yミニオプション', '架空指数Y', 'option', 'JPY', 100);
const A = inst('i', 'A', 'B', 'spotCfd', 'JPY');
const B = inst('j', 'B', 'C', 'spotCfd', 'JPY');

describe('AC-1: 例の表 #1〜#7・#9 の 2 銘柄が同じまとまりか別か', () => {
  it.each([
    ['#1 原資産をそろえた', X40_U, X_IDX, true],
    ['#2 原資産を入れるまでは名前で分かれる', X40_NONE, X_IDX, false],
    ['#3 形態・乗数が違ってもよい', Y_FUT, Y_CFD, true],
    ['#4 通貨が違う', Y_USD, Y_FUT, false],
    ['#5 全角と前後の空白は同一視', X40_WIDE, X_IDX, true],
    ['#6 未設定はまとめない', X40_UNSET, X_IDX, false],
    ['#7 未設定どうしもまとめない', X40_UNSET, X40B_UNSET, false],
    ['#9 原資産はたどらない', A, B, false],
  ] as const)('%s', (_name, a, b, expected) => {
    expect(same(a, b)).toBe(expected);
    // まとまりに分けた結果も同じ答え
    const groups = instrumentGroups([a, b]);
    expect(groups.length).toBe(expected ? 1 : 2);
  });

  it('#1 のまとまりの名前は「架空指数X · EUR」', () => {
    expect(labelOf([X40_U, X_IDX], 'a')).toBe('架空指数X · EUR');
    expect(labelOf([X_IDX, X40_U], 'b')).toBe('架空指数X · EUR');
  });

  it('#9 は A が「B · JPY」、B が「C · JPY」', () => {
    expect(labelOf([A, B], 'i')).toBe('B · JPY');
    expect(labelOf([A, B], 'j')).toBe('C · JPY');
  });

  it('R6: 同じ鍵で書き方が違えば、一覧の並びで先の銘柄の書き方', () => {
    // X40 (x40) が 架空指数X より先。X40 の原資産の書き方「 架空指数Ｘ 」を前後の空白を除いて使う
    expect(labelOf([X_IDX, X40_WIDE], 'b')).toBe('架空指数Ｘ · EUR');
  });

  it('R8: 通貨が未設定の銘柄は 1 つだけのまとまりで、名前は銘柄の名前', () => {
    const groups = instrumentGroups([X40_UNSET, X40B_UNSET]);
    expect(groups.map((g) => [g.label, g.instrumentIds])).toEqual([
      ['X40', ['a']],
      ['X40B', ['f']],
    ]);
  });

  it('通貨の大文字・小文字は同じ', () => {
    expect(same(X_IDX, { ...X40_U, priceCurrency: 'eur' })).toBe(true);
  });
});

describe('AC-2: オプションは先物とまとめず、オプションどうしはまとめる', () => {
  it('#8 オプションと先物は別', () => {
    expect(same(Y_OPT, Y_FUT)).toBe(false);
    const labels = instrumentGroups([Y_OPT, Y_FUT]).map((g) => g.label);
    // 名前で見分けられる
    expect(new Set(labels).size).toBe(2);
  });
  it('#13 オプションどうしは同じ。名前は「架空指数Y オプション · JPY」', () => {
    expect(same(Y_OPT, Y_MINI_OPT)).toBe(true);
    expect(labelOf([Y_OPT, Y_MINI_OPT], 'g')).toBe('架空指数Y オプション · JPY');
  });
  it('書き方がすでに「オプション」で終わるときは足さない', () => {
    const solo = inst('k', 'Zオプション', '', 'option', 'JPY');
    expect(labelOf([solo], 'k')).toBe('Zオプション · JPY');
  });
});

/** 取引（銘柄の ID だけを見る） */
const trade = (id: string, instrumentId: string): AnsweredTrade =>
  stored(id, { instrumentId }, { createdAt: 1_700_000_000_000 });

describe('AC-3: 取引をまとまりに分けた件数', () => {
  it('#10・#12: 「架空指数X · EUR」5 件・「銘柄が見つかりません」1 件', () => {
    const trades = [
      trade('t1', 'a'),
      trade('t2', 'b'),
      trade('t3', 'a'),
      trade('t4', 'b'),
      trade('t5', 'b'),
      trade('t6', 'gone'),
    ];
    const out = groupByInstrument(trades, (t) => t.record.instrumentId, [X40_U, X_IDX]);
    expect(out.map((g) => [g.label, g.items.length])).toEqual([
      ['架空指数X · EUR', 5],
      [UNKNOWN_GROUP_LABEL, 1],
    ]);
    // まとまりの中は渡した順のまま
    expect(out[0]?.items.map((t) => t.id)).toEqual(['t1', 't2', 't3', 't4', 't5']);
  });

  it('種つき乱数の多数の入力でも、分けた件数の合計は取引の件数と等しく、どの取引もちょうど 1 回入る', () => {
    let seed = 140;
    const rand = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)] as T;
    const names = ['X40', '架空指数X', 'ＸＹ', ' xy ', 'Y225', 'Q'];
    const forms: ProductForm[] = ['spotCfd', 'future', 'option'];
    const currencies = ['EUR', 'JPY', 'USD', null];
    for (let round = 0; round < 200; round += 1) {
      const n = 1 + Math.floor(rand() * 8);
      const list = Array.from({ length: n }, (_, k) =>
        inst(`i${k}`, `${pick(names)}${k}`, pick(['', ...names]), pick(forms), pick(currencies)),
      );
      const trades = Array.from({ length: Math.floor(rand() * 30) }, (_, k) =>
        trade(`t${k}`, rand() < 0.1 ? 'missing' : `i${Math.floor(rand() * n)}`),
      );
      const out = groupByInstrument(trades, (t) => t.record.instrumentId, list);
      const ids = out.flatMap((g) => g.items.map((t) => t.id));
      expect(ids.length).toBe(trades.length);
      expect(new Set(ids).size).toBe(trades.length);
      // 銘柄の分け方: どの銘柄もちょうど 1 つのまとまり
      const groupIds = instrumentGroups(list).flatMap((g) => g.instrumentIds);
      expect([...groupIds].sort()).toEqual(list.map((i) => i.id).sort());
      // 同じまとまり ⇔ 鍵が同じ（未設定はどれともまとめない）
      for (const g of instrumentGroups(list)) {
        const keys = list
          .filter((i) => g.instrumentIds.includes(i.id))
          .map((i) => instrumentGroupKey(i));
        if (keys.length > 1) expect(keys.every((k) => k !== null && k === keys[0])).toBe(true);
      }
    }
  });
});

describe('AC-4: 原資産を直すと記録済みの取引も新しいまとまりで数える（判定・R・リスクは変わらない）', () => {
  it('#11', () => {
    const trades = [
      stored('x1', { ...L1.record, instrumentId: 'a' }),
      stored('x2', { ...L1.record, instrumentId: 'a', statementPnlYen: -4_000, lc: 99.6 }),
      trade('t3', 'b'),
    ];
    const before = groupByInstrument(trades, (t) => t.record.instrumentId, [X40_NONE, X_IDX]);
    expect(before.map((g) => [g.label, g.items.map((t) => t.id)])).toEqual([
      ['X40 · EUR', ['x1', 'x2']],
      ['架空指数X · EUR', ['t3']],
    ]);
    const evalBefore = trades.map((t) => evaluateTrade(toTradeInput(t)));
    // X40 の原資産を「架空指数X」に直す（銘柄の今の値だけ。取引は書き換えない）
    const after = groupByInstrument(trades, (t) => t.record.instrumentId, [
      { ...X40_NONE, underlying: '架空指数X' },
      X_IDX,
    ]);
    expect(after.map((g) => [g.label, g.items.map((t) => t.id)])).toEqual([
      ['架空指数X · EUR', ['x1', 'x2', 't3']],
    ]);
    const evalAfter = trades.map((t) => evaluateTrade(toTradeInput(t)));
    expect(evalAfter).toEqual(evalBefore);
    const first = evalBefore[0];
    expect(first?.ok && [first.judgment?.grade, first.r, first.riskPct]).toEqual(['A', -1, 0.5]);
  });
});

describe('KEEP-5: 銘柄は合体しない', () => {
  it('#1 の 2 銘柄はまとまりの中で 2 つのまま', () => {
    const [g] = instrumentGroups([X40_U, X_IDX]);
    expect(g?.instrumentIds).toEqual(['a', 'b']);
  });
});
