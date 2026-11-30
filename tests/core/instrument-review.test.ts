// 銘柄のまとまりごとの規律の集計（Issue #141。設計書 6.1・6.2・C89・C91）。名前・値はすべて架空。
// 行 = そのまとまりの取引の部分集合への reviewPeriod。計画どおり率 = (A + 計画どおりの勝ち) ÷ 判定の出た取引、
// 規律コスト = Σ(実際の R − 計画どおりの R)（計画どおりの R = B・C の負けで R < −1.0 なら −1.0、ほかは実際の R）
import { describe, expect, it } from 'vitest';
import { UNKNOWN_GROUP_KEY, UNKNOWN_GROUP_LABEL } from '../../core/instrument-group';
import type { Grade } from '../../core/judge';
import type { InstrumentRecord, ProductForm } from '../../core/record';
import { type ReviewItem, reviewByInstrument, reviewPeriod } from '../../core/review';
import { UNKNOWN_INSTRUMENT } from '../../ui/src/lib/trade-view';
import { forAll, type Rng } from './helpers/prng';

const DAY = 86_400_000;
const T0 = 1_763_000_000_000;

function inst(
  id: string,
  name: string,
  underlying: string,
  priceCurrency: string | null,
  productForm: ProductForm = 'spotCfd',
): InstrumentRecord {
  return {
    id,
    name,
    ...(underlying === '' ? {} : { underlying }),
    underlyingKind: 'index',
    productForm,
    priceCurrency,
    multiplier: 1,
    quantityStep: 1,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  };
}

const X40 = inst('a', 'X40', '架空指数X', 'EUR');
const X_IDX = inst('b', '架空指数X', '', 'EUR');
const Y225 = inst('c', 'Y225', '架空指数Y', 'JPY');
const Y_USD = inst('d', 'Y225ドル', '架空指数Y', 'USD', 'future');
const Y_OPT = inst('e', 'Yオプション', '架空指数Y', 'JPY', 'option');
const LIST = [X40, X_IDX, Y225, Y_USD, Y_OPT];

let seq = 0;
function item(
  instrumentId: string | undefined,
  grade: Grade | null,
  r: number | undefined,
  imported = false,
): ReviewItem {
  seq += 1;
  return {
    id: `t${seq}`,
    exitTime: T0 + seq * DAY,
    createdAt: seq,
    grade,
    ...(r === undefined ? {} : { r }),
    imported,
    ...(instrumentId === undefined ? {} : { instrumentId }),
  };
}

const rowsOf = (items: readonly ReviewItem[], includeImports = false) =>
  reviewByInstrument(items, LIST, { includeImports }).rows.map((r) => [
    r.label,
    r.review.total,
    r.review.rate,
    r.review.cost,
  ]);

// 例の表 #1: X40 の 3 件と 架空指数X の 3 件。6 件とも A で R −1.0
const E1 = [
  item('a', 'A', -1),
  item('a', 'A', -1),
  item('a', 'A', -1),
  item('b', 'A', -1),
  item('b', 'A', -1),
  item('b', 'A', -1),
];

describe('AC-1: 例の表 #1〜#3・#5・#9', () => {
  it('#1: 同じ銘柄として数える 2 銘柄は 1 行（6 件 · 100% · 規律コスト 0）', () => {
    // 率 = 6 / 6 = 1。規律コスト = 6 × (−1.0 − (−1.0)) = 0
    expect(rowsOf(E1)).toEqual([['架空指数X · EUR', 6, 1, 0]]);
  });

  it('#2: Y225 の 2 件は件数が少ない（率なし）。行の件数の和 8 = 対象 8 件', () => {
    const items = [...E1, item('c', 'B', -1.5), item('c', 'A', -1)];
    const v = reviewByInstrument(items, LIST, { includeImports: false });
    expect(v.rows.map((r) => [r.label, r.review.total, r.review.rate])).toEqual([
      ['架空指数X · EUR', 6, 1],
      ['架空指数Y · JPY', 2, null],
    ]);
    expect(v.rows.reduce((s, r) => s + r.review.total, 0)).toBe(v.total);
    expect(v.total).toBe(8);
  });

  it('#3: Y225 の 5 件（B −2.0 が 1 件・A −1.0 が 4 件）→ 80%・崩れで −1.0R', () => {
    // 率 = 4 / 5 = 0.8。規律コスト = (−2.0 − (−1.0)) + 4 × 0 = −1.0
    const items = [
      item('c', 'B', -2),
      item('c', 'A', -1),
      item('c', 'A', -1),
      item('c', 'A', -1),
      item('c', 'A', -1),
    ];
    const [row] = reviewByInstrument(items, LIST, { includeImports: false }).rows;
    expect(row?.label).toBe('架空指数Y · JPY');
    expect(row?.review.total).toBe(5);
    expect(row?.review.planned).toBe(4);
    expect(row?.review.judged).toBe(5);
    expect(row?.review.rate).toBeCloseTo(0.8, 12);
    expect(row?.review.cost).toBeCloseTo(-1.0, 12);
  });

  it('#5: 銘柄の ID が一覧に無い 1 件と銘柄の無い 1 件は「銘柄が見つかりません」の行（最後）', () => {
    const items = [item('zz', 'A', -1), ...E1, item(undefined, 'B', -1.2)];
    const v = reviewByInstrument(items, LIST, { includeImports: false });
    expect(v.rows.map((r) => [r.key === UNKNOWN_GROUP_KEY, r.label, r.review.total])).toEqual([
      [false, '架空指数X · EUR', 6],
      [true, UNKNOWN_INSTRUMENT, 2],
    ]);
    expect(v.rows.at(-1)?.instrumentIds).toEqual([]);
  });

  it('#9: 通貨が違えば別の行（USD 建ての 1 件と JPY 建ての 5 件）。オプションも別', () => {
    const items = [
      item('d', 'A', -1),
      item('c', 'A', -1),
      item('c', 'A', -1),
      item('c', 'A', -1),
      item('c', 'A', -1),
      item('c', 'A', -1),
      item('e', 'A', -1),
    ];
    expect(rowsOf(items).map((r) => [r[0], r[1]])).toEqual([
      ['架空指数Y · JPY', 5],
      ['架空指数Y · USD', 1],
      ['架空指数Y オプション · JPY', 1],
    ]);
  });

  it('行の銘柄の ID はまとまりのすべての銘柄（一覧の並び）', () => {
    const [row] = reviewByInstrument([item('b', 'A', -1)], LIST, { includeImports: false }).rows;
    expect(row?.instrumentIds).toEqual(['a', 'b']);
  });

  it('言葉: 一覧に無い銘柄のまとまりの名前は取引の一覧・詳細と同じ「銘柄が見つかりません」', () => {
    expect(UNKNOWN_GROUP_LABEL).toBe(UNKNOWN_INSTRUMENT);
  });
});

describe('AC-3: 取り込みは既定で外す（例の表 #6）', () => {
  const items = [item('a', 'A', -1, true), item('a', 'A', -1, true), item('a', 'A', -1)];
  it('外すと 1 件・含めると 3 件', () => {
    const off = reviewByInstrument(items, LIST, { includeImports: false });
    expect(off.rows.map((r) => r.review.total)).toEqual([1]);
    expect(off.excludedImports).toBe(2);
    const on = reviewByInstrument(items, LIST, { includeImports: true });
    expect(on.rows.map((r) => r.review.total)).toEqual([3]);
    expect(on.excludedImports).toBe(0);
  });
});

describe('並び: 件数の多い順 → まとまりの並び。一覧に無い銘柄は件数によらず最後', () => {
  it('同じ件数はまとまりの並び（一覧の名前の順）', () => {
    const items = [
      item('c', 'A', -1),
      item('a', 'A', -1),
      item(undefined, 'A', -1),
      item(undefined, 'A', -1),
      item(undefined, 'A', -1),
    ];
    expect(rowsOf(items).map((r) => r[0])).toEqual([
      '架空指数X · EUR',
      '架空指数Y · JPY',
      UNKNOWN_INSTRUMENT,
    ]);
  });

  it('0 件のまとまりの行は無い・空の入力は行なし', () => {
    expect(reviewByInstrument([], LIST, { includeImports: false })).toEqual({
      total: 0,
      excludedImports: 0,
      rows: [],
    });
  });
});

describe('性質', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'zz', '-'];
  const grades: (Grade | null)[] = ['A', 'safeWin', 'B', 'riskyWin', 'C', null];
  const randomItems = (r: Rng): ReviewItem[] =>
    Array.from({ length: r.int(0, 30) }, () =>
      item(
        // '-' = 銘柄の無い 1 件（pick は undefined を選べない）
        ((id) => (id === '-' ? undefined : id))(r.pick(ids)),
        r.pick(grades),
        r.bool(0.85) ? Math.round((r.next() * 8 - 4) * 100) / 100 : undefined,
        r.bool(0.2),
      ),
    );

  it('部分集合の和 = 全体: 行の件数・判定ごとの件数・規律コスト・R の合計の和が全体の集計と等しい', () => {
    forAll(141, 400, randomItems, (items) => {
      for (const includeImports of [false, true]) {
        const v = reviewByInstrument(items, LIST, { includeImports });
        const all = reviewPeriod(items, { includeImports });
        const sum = (f: (p: (typeof v.rows)[number]['review']) => number) =>
          v.rows.reduce((s, row) => s + f(row.review), 0);
        expect(v.total).toBe(all.total);
        expect(sum((p) => p.total)).toBe(all.total);
        expect(sum((p) => p.judged)).toBe(all.judged);
        expect(sum((p) => p.planned)).toBe(all.planned);
        expect(sum((p) => p.noR)).toBe(all.noR);
        expect(sum((p) => p.cost)).toBeCloseTo(all.cost, 9);
        expect(sum((p) => p.actualR)).toBeCloseTo(all.actualR, 9);
        for (const row of v.rows) {
          expect(row.review.total).toBeGreaterThan(0);
          expect(row.review.cost).toBeLessThanOrEqual(1e-9);
          if (row.review.rate !== null) expect(row.review.judged).toBeGreaterThanOrEqual(5);
          expect(Number.isNaN(row.review.cost)).toBe(false);
        }
      }
    });
  });

  it('同じ銘柄として数える別名（X40 と 架空指数X）は 1 行にまとまり、件数は両方の和', () => {
    forAll(1411, 200, randomItems, (items) => {
      const v = reviewByInstrument(items, LIST, { includeImports: true });
      const x = v.rows.filter((r) => r.label === '架空指数X · EUR');
      const n = items.filter((i) => i.instrumentId === 'a' || i.instrumentId === 'b').length;
      expect(x.length).toBe(n > 0 ? 1 : 0);
      if (n > 0) expect(x[0]?.review.total).toBe(n);
    });
  });

  it('入力を変えない・入力の順によらず同じ行', () => {
    forAll(1412, 200, randomItems, (items) => {
      const copy = structuredClone(items);
      const a = rowsOf(items, true);
      const b = rowsOf([...items].reverse(), true);
      expect(items).toEqual(copy);
      expect(b.map((r) => [r[0], r[1]])).toEqual(a.map((r) => [r[0], r[1]]));
    });
  });
});
