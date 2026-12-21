// 約定の履歴から取り込むときに足す銘柄の値の読みと本文（ui/src/lib/fill-import-additions.ts。Issue #390 の AC-4・AC-5 の R4）。
// 値はすべて架空
import { describe, expect, it } from 'vitest';
import {
  addableName,
  additionBody,
  additionValuesOf,
  type InstrumentAddition,
  inferredMultiplier,
  isPendingId,
  type MultiplierFacts,
  pendingIdOf,
  pendingInstrumentOf,
  readAddition,
} from '../../ui/src/lib/fill-import-additions';
import { SETTINGS_MSG } from '../../ui/src/lib/settings-form';

const FUT: InstrumentAddition = {
  id: 'new:先物z',
  name: '先物Z',
  create: { underlying: 'Z', underlyingKind: 'other', productForm: 'future' },
  sendCreate: true,
  candidates: ['fill-0-1'],
};
const OPT: InstrumentAddition = {
  id: 'new:指数zオプション',
  name: '指数Zオプション',
  create: { underlying: '指数Z', underlyingKind: 'other', productForm: 'option' },
  sendCreate: true,
  candidates: ['opt-0-0'],
};
const t = (multiplier: string, priceCurrency: string) => ({ multiplier, priceCurrency });

describe('readAddition（R4）', () => {
  it.each([
    // [銘柄, 乗数, 価格の通貨, 乗数, 通貨, 誤り, 乗数待ち, 足せる]
    ['先物・空 / 空 → 既定（送らない）', FUT, '', '', null, null, {}, false, true],
    ['先物・1000 / 空', FUT, '1,000', '', 1000, null, {}, false, true],
    ['先物・1000 / jpy → 大文字', FUT, '1000', 'jpy', 1000, 'JPY', {}, false, true],
    // #428 が #390 の E5（価格の通貨だけで乗数が空は誤り）を上書き: 乗数は送らない = API の既定 1
    [
      '#428: 先物・空 / USD → 乗数は空のまま（誤りなし）',
      FUT,
      '',
      'USD',
      null,
      'USD',
      {},
      false,
      true,
    ],
    [
      '先物・0 → 正の数の誤り',
      FUT,
      '0',
      '',
      null,
      null,
      { multiplier: SETTINGS_MSG.notPositive },
      false,
      false,
    ],
    [
      '先物・数でない',
      FUT,
      'abc',
      '',
      null,
      null,
      { multiplier: SETTINGS_MSG.notNumber },
      false,
      false,
    ],
    [
      '先物・1e12 超',
      FUT,
      '2000000000000',
      '',
      null,
      null,
      { multiplier: SETTINGS_MSG.tooLarge },
      false,
      false,
    ],
    [
      '先物・通貨の形',
      FUT,
      '1',
      'US',
      1,
      null,
      { priceCurrency: SETTINGS_MSG.currency },
      false,
      false,
    ],
    [
      'E7: オプション・空 / 空 → 乗数待ち（誤りでない）・通貨は口座の通貨',
      OPT,
      '',
      '',
      null,
      'JPY',
      {},
      true,
      false,
    ],
    ['オプション・1000 / 空 → 口座の通貨', OPT, '1000', '', 1000, 'JPY', {}, false, true],
    ['オプション・1000 / USD', OPT, '1000', 'USD', 1000, 'USD', {}, false, true],
  ] as const)('%s', (_n, a, m, c, mult, cur, errors, awaiting, ready) => {
    const r = readAddition(a, t(m, c), 'JPY');
    expect(r).toEqual({ multiplier: mult, priceCurrency: cur, errors, awaiting, ready });
  });
});

describe('additionBody（E3・E4・E7）', () => {
  it('E3: 空なら名前と当てた欄だけ（乗数・刻み・価格の通貨を送らない）', () => {
    expect(additionBody(FUT, readAddition(FUT, t('', ''), 'JPY'))).toEqual({
      name: '先物Z',
      underlying: 'Z',
      underlyingKind: 'other',
      productForm: 'future',
    });
  });
  it('名前だけで足す名前（当てた値が既定）は名前だけ', () => {
    const plain: InstrumentAddition = {
      ...FUT,
      name: '架空株B',
      create: { underlyingKind: 'other', productForm: 'spotCfd' },
      sendCreate: false,
    };
    expect(additionBody(plain, readAddition(plain, t('', ''), 'JPY'))).toEqual({ name: '架空株B' });
  });
  it('E4: 乗数 1000・JPY', () => {
    expect(additionBody(FUT, readAddition(FUT, t('1000', 'JPY'), 'JPY'))).toMatchObject({
      multiplier: 1000,
      priceCurrency: 'JPY',
    });
  });
  it('#428 の例 #3: 先物・乗数 空・USD → 価格の通貨だけを送り乗数は送らない（API の既定 1）・仮の銘柄は乗数 1', () => {
    expect(additionBody(FUT, readAddition(FUT, t('', 'USD'), 'JPY'))).toEqual({
      name: '先物Z',
      underlying: 'Z',
      underlyingKind: 'other',
      productForm: 'future',
      priceCurrency: 'USD',
    });
    const v = additionValuesOf({ [FUT.id]: t('', 'USD') })[FUT.id];
    expect(pendingInstrumentOf('先物Z', FUT.create, v, 'JPY')).toMatchObject({
      multiplier: 1,
      priceCurrency: 'USD',
    });
  });
  it('E7: オプション・乗数 1000 → 商品の形 オプション・価格の通貨 JPY（原資産の種類 その他は送らない = #118 と同じ）', () => {
    expect(additionBody(OPT, readAddition(OPT, t('1000', ''), 'JPY'))).toEqual({
      name: '指数Zオプション',
      underlying: '指数Z',
      productForm: 'option',
      multiplier: 1000,
      priceCurrency: 'JPY',
    });
  });
});

describe('仮の銘柄', () => {
  it('ID は「new:」+ 名前の同一視。仮の銘柄の値は API が写す値と同じ（既定 = 乗数 1・刻み 1・通貨 未設定、オプションは口座の通貨）', () => {
    expect(pendingIdOf('先物Z')).toBe('new:先物z');
    expect(isPendingId('new:先物z')).toBe(true);
    expect(isPendingId('i-a')).toBe(false);
    expect(pendingInstrumentOf('先物Z', FUT.create, undefined, 'JPY')).toMatchObject({
      id: 'new:先物z',
      multiplier: 1,
      quantityStep: 1,
      priceCurrency: null,
      productForm: 'future',
      underlying: 'Z',
    });
    expect(
      pendingInstrumentOf(
        '指数Zオプション',
        OPT.create,
        { multiplier: 1000, priceCurrency: null },
        'USD',
      ),
    ).toMatchObject({ multiplier: 1000, priceCurrency: 'USD' });
  });
  it('additionValuesOf: 形の誤りの欄は null', () => {
    expect(additionValuesOf({ a: t('1,000', 'usd'), b: t('x', 'US'), c: t('', '') })).toEqual({
      a: { multiplier: 1000, priceCurrency: 'USD' },
      b: { multiplier: null, priceCurrency: null },
      c: { multiplier: null, priceCurrency: null },
    });
  });
  it('addableName: 40 字まで・制御文字なし', () => {
    expect(addableName('Z'.repeat(40))).toBe(true);
    expect(addableName('Z'.repeat(41))).toBe(false);
    expect(addableName('先物\u0007Z')).toBe(false);
    expect(addableName('先物Z', 'Z'.repeat(41))).toBe(false);
  });
});

describe('株の約定履歴の既定（defaults。#393・C117）', () => {
  const STOCK: InstrumentAddition = {
    id: 'new:架空株x',
    name: '架空株X',
    create: {
      underlying: '9999',
      underlyingKind: 'stock',
      productForm: 'spotCfd',
      defaults: { multiplier: 1, priceCurrency: 'JPY' },
    },
    sendCreate: true,
    candidates: ['fill-0-1'],
  };
  it('空の欄は既定（乗数 1・JPY）・待たない・本文に入れる', () => {
    const r = readAddition(STOCK, t('', ''), 'USD');
    expect(r).toEqual({
      multiplier: 1,
      priceCurrency: 'JPY',
      errors: {},
      awaiting: false,
      ready: true,
    });
    expect(additionBody(STOCK, r)).toEqual({
      name: '架空株X',
      underlying: '9999',
      underlyingKind: 'stock',
      productForm: 'spotCfd',
      multiplier: 1,
      priceCurrency: 'JPY',
    });
  });
  it('価格の通貨だけ入れても誤りにしない・入れた値が既定より先', () => {
    expect(readAddition(STOCK, t('', 'usd'), 'JPY')).toMatchObject({
      multiplier: 1,
      priceCurrency: 'USD',
      errors: {},
      ready: true,
    });
    expect(readAddition(STOCK, t('100', ''), 'JPY')).toMatchObject({
      multiplier: 100,
      priceCurrency: 'JPY',
    });
  });
  it('仮の銘柄も既定で組む（足した後に組み直しても本文が変わらない）', () => {
    const i = pendingInstrumentOf(STOCK.name, STOCK.create, undefined, 'USD');
    expect([i.multiplier, i.priceCurrency, i.underlyingKind, i.productForm]).toEqual([
      1,
      'JPY',
      'stock',
      'spotCfd',
    ]);
    expect(
      pendingInstrumentOf(STOCK.name, STOCK.create, { multiplier: 100, priceCurrency: null }, 'USD')
        .multiplier,
    ).toBe(100);
  });
});

// #428 のレビュー F1: 明細の損益から逆算する乗数（値はすべて架空）
describe('inferredMultiplier（明細の損益から逆算する乗数）', () => {
  const tr = (
    side: 'L' | 'S',
    entries: readonly [number, number][],
    exit: number,
    pnl: number | undefined,
    fees: readonly number[] = [],
  ): MultiplierFacts =>
    ({
      side,
      entries: entries.map(([price, quantity]) => ({ price, quantity, time: 0 })),
      exit: { price: exit, time: 1 },
      ...(pnl === undefined ? {} : { statementPnlYen: pnl }),
      fees: fees.map((amountYen) => ({ amountYen })),
    }) as unknown as MultiplierFacts;

  it('L: (損益 + 手数料) ÷ ((決済 − イン) × 数量) = (4,900 + 100) ÷ ((105 − 100) × 1) = 1,000', () => {
    expect(inferredMultiplier([tr('L', [[100, 1]], 105, 4900, [100])], null, 'JPY')).toBe(1000);
  });
  it('S の負け: 値動き = −(110 − 100) × 2 = −20、(−9,800 + 200) ÷ (−20) = 480', () => {
    // S で上がって負け: 値動き = −(110 − 100) × 2 = −20、net = −9,800 + 200 = −9,600 → 480
    expect(inferredMultiplier([tr('S', [[100, 2]], 110, -9800, [200])], null, 'JPY')).toBe(480);
  });
  it('エントリーが 2 つ: Σ s(決済 − イン_i) × 数量_i = (106 − 100) × 1 + (106 − 102) × 1 = 10 → 1,000 ÷ 10 = 100', () => {
    expect(
      inferredMultiplier(
        [
          tr(
            'L',
            [
              [100, 1],
              [102, 1],
            ],
            106,
            1000,
          ),
        ],
        'JPY',
        'JPY',
      ),
    ).toBe(100);
  });
  it('有効数字 6 桁に丸める（1,000 ÷ 3 = 333.333…→ 333.333）', () => {
    expect(inferredMultiplier([tr('L', [[100, 3]], 101, 1000)], null, 'JPY')).toBe(333.333);
  });
  it('取引ごとに同じ値ならその値・違えば null・逆算できない取引は数えない', () => {
    const a = tr('L', [[100, 1]], 105, 5000);
    const b = tr('S', [[200, 2]], 190, 20000);
    const odd = tr('L', [[100, 1]], 105, 500);
    const noPnl = tr('L', [[100, 1]], 105, undefined);
    expect(inferredMultiplier([a, b, noPnl], null, 'JPY')).toBe(1000);
    expect(inferredMultiplier([a, odd], null, 'JPY')).toBeNull();
  });
  it('出さない: 価格の通貨が口座の通貨と違う・値動き 0・損益 0・符号が合わない・候補なし', () => {
    const a = tr('L', [[100, 1]], 105, 5000);
    expect(inferredMultiplier([a], 'USD', 'JPY')).toBeNull();
    expect(inferredMultiplier([tr('L', [[100, 1]], 100, 5000)], null, 'JPY')).toBeNull();
    expect(inferredMultiplier([tr('L', [[100, 1]], 105, 0)], null, 'JPY')).toBeNull();
    expect(inferredMultiplier([tr('L', [[100, 1]], 105, -5000)], null, 'JPY')).toBeNull();
    expect(inferredMultiplier([], null, 'JPY')).toBeNull();
  });
  it('性質: L と S を入れ替えて値動きと損益の符号を反転しても同じ値・数量を k 倍して損益も k 倍なら同じ値', () => {
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let i = 0; i < 200; i++) {
      const mult = [1, 10, 100, 1000, 0.1][Math.floor(rnd() * 5)] as number;
      const entry = 100 + Math.round(rnd() * 1000) / 10;
      const d = (Math.round(rnd() * 200) + 1) / 10;
      const q = Math.floor(rnd() * 5) + 1;
      const k = Math.floor(rnd() * 4) + 1;
      const pnl = d * q * mult;
      const l = inferredMultiplier([tr('L', [[entry, q]], entry + d, pnl)], null, 'JPY');
      const sv = inferredMultiplier([tr('S', [[entry, q]], entry - d, pnl)], null, 'JPY');
      const lk = inferredMultiplier([tr('L', [[entry, q * k]], entry + d, pnl * k)], null, 'JPY');
      expect(l).toBe(Number(mult.toPrecision(6)));
      expect(sv).toBe(l);
      expect(lk).toBe(l);
    }
  });
});
