// 銘柄の名前から原資産・原資産の種類・商品の形・限月を当てる（Issue #23・設計書 C93 の R1〜R6）。例は Issue の表 #1〜#14。
// 銘柄の名前は株価指数などの一般の名前か架空の名前で、値はすべて架空
import { describe, expect, it } from 'vitest';
import {
  guessInstrument,
  type InstrumentGuess,
  readInstrumentName,
  underlyingKindOf,
  yearMonthOf,
} from '../../core/instrument-guess';
import type { InstrumentRecord } from '../../core/record';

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

const N225F = inst('i-n225f', '日経225先物', { productForm: 'future', underlyingKind: 'index' });
const DAX = inst('i-dax', 'DAX', { underlyingKind: 'index' });
const USDJPY = inst('i-usdjpy', 'USD/JPY', { underlyingKind: 'fx' });

/** 例の表の「期待」を比べやすい形に */
function shape(g: InstrumentGuess | null) {
  if (g === null) return null;
  if (g.kind === 'exact') return { exact: g.instrument.id };
  if (g.kind === 'month') return { listed: g.instrument.id, contractMonth: g.contractMonth };
  return {
    name: g.name,
    ...(g.contractMonth === undefined ? {} : { contractMonth: g.contractMonth }),
    ...g.create,
    guessed: g.guessed,
  };
}

describe('例の表 #1〜#14（決済 2026-11）', () => {
  const cases: readonly {
    readonly no: number;
    readonly list: readonly InstrumentRecord[];
    readonly name: string;
    readonly ref?: { year: number; month: number } | null;
    readonly expected: ReturnType<typeof shape>;
  }[] = [
    { no: 1, list: [N225F], name: '日経225先物', expected: { exact: 'i-n225f' } },
    {
      no: 2,
      list: [N225F],
      name: '日経225先物 2703',
      expected: { listed: 'i-n225f', contractMonth: '2027-03' },
    },
    {
      no: 3,
      list: [],
      name: '日経225先物 2703',
      expected: {
        name: '日経225先物',
        contractMonth: '2027-03',
        underlying: '日経225',
        underlyingKind: 'index',
        productForm: 'future',
        guessed: true,
      },
    },
    {
      no: 4,
      list: [],
      name: '日経225mini 2027年3月限',
      expected: {
        name: '日経225mini',
        contractMonth: '2027-03',
        underlying: '日経225',
        underlyingKind: 'index',
        productForm: 'future',
        guessed: true,
      },
    },
    {
      no: 5,
      list: [DAX],
      name: 'ドイツ40 CFD',
      expected: {
        name: 'ドイツ40 CFD',
        underlying: 'DAX',
        underlyingKind: 'index',
        productForm: 'spotCfd',
        guessed: true,
      },
    },
    {
      no: 6,
      list: [],
      name: 'USD/JPY',
      expected: { name: 'USD/JPY', underlyingKind: 'fx', productForm: 'spotCfd', guessed: true },
    },
    {
      no: 7,
      list: [USDJPY],
      name: 'ドル円',
      expected: {
        name: 'ドル円',
        underlying: 'USD/JPY',
        underlyingKind: 'fx',
        productForm: 'spotCfd',
        guessed: true,
      },
    },
    {
      no: 8,
      list: [],
      name: '架空銘柄Q',
      expected: {
        name: '架空銘柄Q',
        underlyingKind: 'other',
        productForm: 'spotCfd',
        guessed: false,
      },
    },
    { no: 9, list: [], name: '日経225 オプション 2703 C 40000', expected: null },
    {
      no: 10,
      list: [],
      name: '金先物 3月限',
      expected: {
        name: '金先物',
        contractMonth: '2027-03',
        underlying: '金',
        underlyingKind: 'commodity',
        productForm: 'future',
        guessed: true,
      },
    },
    {
      no: 11,
      list: [],
      name: '架空商事 7203',
      expected: {
        name: '架空商事 7203',
        underlyingKind: 'other',
        productForm: 'spotCfd',
        guessed: false,
      },
    },
    {
      no: 12,
      list: [],
      name: '7203 架空商事',
      expected: {
        name: '7203 架空商事',
        underlyingKind: 'stock',
        productForm: 'spotCfd',
        guessed: true,
      },
    },
    {
      no: 13,
      list: [],
      name: '日経２２５先物　２７０３',
      expected: {
        name: '日経225先物',
        contractMonth: '2027-03',
        underlying: '日経225',
        underlyingKind: 'index',
        productForm: 'future',
        guessed: true,
      },
    },
    { no: 14, list: [], name: '日経225先物 2703', ref: null, expected: null },
  ];
  for (const c of cases) {
    it(`#${c.no}: ${c.name}`, () => {
      const ref = c.ref === undefined ? REF : c.ref;
      expect(shape(guessInstrument(c.name, c.list, ref))).toEqual(c.expected);
    });
  }
  it('#14 の後に決済の時刻を入れると #3 と同じ', () => {
    expect(shape(guessInstrument('日経225先物 2703', [], REF))).toEqual(cases[2]?.expected);
  });
});

describe('限月の形（R2）', () => {
  const month = (name: string, ref = REF) => readInstrumentName(name, ref).contractMonth;
  it('YYYY-MM・YYYY/MM・YYYY.MM・YYYY年M月（限・物）', () => {
    expect(month('架空指数A 2027-03')).toBe('2027-03');
    expect(month('架空指数A 2027/3')).toBe('2027-03');
    expect(month('架空指数A 2027.12')).toBe('2027-12');
    expect(month('架空指数A 2027年3月限')).toBe('2027-03');
    expect(month('架空指数A先物2027年12月物')).toBe('2027-12');
  });
  it('YY年M月・M月限（年は決済の月から次に来る月。同じ月はその年）', () => {
    expect(month('架空指数A 27年3月限')).toBe('2027-03');
    expect(month('架空指数A 12月限')).toBe('2026-12');
    expect(month('架空指数A 11月限')).toBe('2026-11');
    expect(month('架空指数A 10月物')).toBe('2027-10');
  });
  it('英語の月の略 + 年', () => {
    expect(month('GER40 MAR27')).toBe('2027-03');
    expect(month('GER40 Mar 2027')).toBe('2027-03');
    expect(month('GER40 dec-26')).toBe('2026-12');
  });
  it('裸の 4 桁（YYMM）は先物の印（先物・限月・ミニ・マイクロ・FUT）があるときだけ・前が区切りか日本語の文字のときだけ（F1）', () => {
    expect(month('架空指数A先物2703')).toBe('2027-03');
    expect(month('架空指数A先物 2703')).toBe('2027-03');
    expect(month('架空指数A 限月 2703')).toBe('2027-03');
    expect(month('日経225mini 2703')).toBe('2027-03');
    expect(month('日経225 ミニ 2703')).toBe('2027-03');
    expect(month('マイクロ日経225 2703')).toBe('2027-03');
    expect(month('架空指数A FUT 2703')).toBe('2027-03');
    expect(month('日経225-FUT-2703')).toBe('2027-03');
    expect(month('日経225先物(2703)')).toBe('2027-03');
    expect(month('日経225先物 27/03')).toBe('2027-03');
    // 印が無い = 証券コードかもしれないので限月にしない（名前も先物にもしない）
    expect(month('架空指数A 2703')).toBeUndefined();
    expect(month('XYZ先物2703X')).toBeUndefined();
    expect(month('日経225')).toBeUndefined();
    expect(month('ドイツ40')).toBeUndefined();
  });
  it('証券コードの形（「アサヒ 2502」「架空食品 2801」「架空 3101」）は限月にも先物にもしない（F1）', () => {
    for (const n of ['アサヒ 2502', '架空食品 2801', '架空 3101', '架空商事 7203']) {
      const g = guessInstrument(n, [], REF);
      expect(g).toMatchObject({ kind: 'new', name: n, guessed: false });
      expect(g?.kind === 'new' && g.create.productForm).toBe('spotCfd');
      expect(g?.kind === 'new' && g.contractMonth).toBeUndefined();
    }
  });
  it('限月は決済の月〜後 6 年。決済より前・6 年より先・月が 1〜12 の外は限月にせず、案も出さない（F1）', () => {
    expect(month('架空指数A先物 2611')).toBe('2026-11');
    expect(month('架空指数A先物 3212')).toBe('2032-12');
    for (const n of [
      '日経225先物 2511',
      '日経225先物 2610',
      '架空指数A先物 3301',
      '架空指数A先物 2713',
      '架空指数A 2027-00',
      '架空指数A 2025-12',
      '架空指数A 25年12月限',
    ]) {
      expect(readInstrumentName(n, REF).rejected).toBe(true);
      expect(guessInstrument(n, [], REF)).toBeNull();
    }
  });
  it('英語の月は略と完全な名前だけ（「Junior」「Market」を月に読まない。F5）', () => {
    expect(month('GER40 March 2027')).toBe('2027-03');
    expect(month('GER40 Sept 27')).toBe('2027-09');
    expect(month('Some Junior 30')).toBeUndefined();
    expect(month('Emerging Market 28')).toBeUndefined();
    expect(guessInstrument('Some Junior 30', [], REF)).toMatchObject({ guessed: false });
  });
  it('読めない位置の限月は原資産に残さない・限月の後ろの大きさの印は名前に戻す・括弧の限月は株式にしない（F4）', () => {
    const g = guessInstrument('日経225 2703 先物', [], REF);
    expect(g?.kind === 'new' && g.create).toEqual({
      underlyingKind: 'other',
      productForm: 'future',
    });
    expect(shape(guessInstrument('架空ミニ指数先物 2026年12月限 ラージ', [], REF))).toEqual({
      name: '架空ミニ指数先物 ラージ',
      contractMonth: '2026-12',
      underlying: '架空ミニ指数',
      underlyingKind: 'other',
      productForm: 'future',
      guessed: true,
    });
    expect(shape(guessInstrument('日経225先物(2703)', [], REF))).toMatchObject({
      name: '日経225先物',
      underlying: '日経225',
      underlyingKind: 'index',
    });
    expect(shape(guessInstrument('架空商事(7203)', [], REF))).toMatchObject({
      underlyingKind: 'stock',
    });
    // 前に付いた大きさの印は、残りが別名の表に当たるときだけ外す（「ミニストップ」は外さない）
    expect(readInstrumentName('マイクロ日経225', REF).core).toBe('日経225');
    expect(readInstrumentName('ミニストップ', REF).core).toBe('ミニストップ');
  });
  it('限月だけの名前は限月にしない（外すと名前が空）', () => {
    expect(month('2703')).toBeUndefined();
    expect(month('2027年3月限')).toBeUndefined();
  });
  it('決済の月の読み: 日時の欄の値の年と月（時間帯に依らない）。読めなければ null', () => {
    expect(yearMonthOf('2026-11-10T10:30')).toEqual({ year: 2026, month: 11 });
    expect(yearMonthOf('')).toBeNull();
    expect(yearMonthOf('2026-13-01T00:00')).toBeNull();
  });
});

describe('商品の形・原資産・種類（R3〜R5）', () => {
  const read = (name: string) => readInstrumentName(name, REF);
  it('先物の印（先物・FUT・FUTURES）・CFD・現物', () => {
    expect(read('日経225先物').form).toBe('future');
    expect(read('Nikkei 225 FUT').form).toBe('future');
    expect(read('DAX Futures').form).toBe('future');
    expect(read('ドイツ40 CFD').form).toBe('spotCfd');
    expect(read('金現物').form).toBe('spotCfd');
    expect(read('架空指数A').form).toBeNull();
    // 「FUT」は語のときだけ（「FUTABA」の先頭は印でない）
    expect(read('FUTABA').form).toBeNull();
  });
  it('大きさの印は原資産から除く（数字・日本語に続く・語のとき。英字の続きは除かない）', () => {
    expect(read('日経225mini').core).toBe('日経225');
    expect(read('日経225 ミニ').core).toBe('日経225');
    expect(read('日経225マイクロ先物').core).toBe('日経225');
    expect(read('Gemini').core).toBe('Gemini');
  });
  it('FX の通貨の組（英字・日本語）と仮想通貨', () => {
    for (const n of ['USDJPY', 'usd/jpy', 'USD JPY', 'ドル円', '米ドル/円']) {
      expect(read(n).identity).toEqual({ id: 'fx:USDJPY', kind: 'fx' });
    }
    expect(read('豪ドル円').identity?.id).toBe('fx:AUDJPY');
    expect(read('ユーロドル').identity?.id).toBe('fx:EURUSD');
    expect(read('USDUSD').identity?.kind).toBeNull();
    expect(read('ABCDEF').identity?.kind).toBeNull();
    expect(read('BTCUSD').identity).toEqual({ id: 'alias:btc', kind: 'crypto' });
    expect(read('ビットコイン円').identity?.id).toBe('alias:btc');
  });
  it('一覧の同じ物の銘柄の種類（その他 以外）を表より先に使う', () => {
    const mine = inst('i-vix', 'VIX', { underlyingKind: 'other' });
    expect(underlyingKindOf('VIX', [mine], REF)).toBe('index');
    const own = inst('i-gold', 'GOLD', { underlyingKind: 'other' });
    const set = inst('i-gold2', 'ゴールド', { underlyingKind: 'stock' });
    expect(underlyingKindOf('金', [own, set], REF)).toBe('stock');
    expect(underlyingKindOf('架空指数A', [], REF)).toBe('other');
    expect(
      underlyingKindOf(
        '架空指数Aオプション',
        [inst('a', '架空指数A', { underlyingKind: 'index' })],
        REF,
      ),
    ).toBe('index');
  });
  it('限月を除いた名前が一覧にあっても商品の形が違えば当てず、外す前の名前で先物の案にする（乗数がずれない。F2）', () => {
    const cfd = inst('i-cfd', '日経225先物', { productForm: 'spotCfd', multiplier: 10 });
    expect(shape(guessInstrument('日経225先物 2703', [cfd], REF))).toEqual({
      name: '日経225先物 2703',
      contractMonth: '2027-03',
      underlying: '日経225',
      underlyingKind: 'index',
      productForm: 'future',
      guessed: true,
    });
    // CFD の印と限月があれば形は現物・CFD なので、同じ形の一覧の銘柄に当てる
    const dax = inst('i-dcfd', 'ドイツ40 CFD', { productForm: 'spotCfd' });
    expect(shape(guessInstrument('ドイツ40 CFD 2027-03', [dax], REF))).toEqual({
      listed: 'i-dcfd',
      contractMonth: '2027-03',
    });
    // 一覧の CFD「日経225」には、印の無い「日経225 2703」も当てない（限月にもしない）
    const plain = inst('i-n', '日経225', { underlyingKind: 'index' });
    expect(guessInstrument('日経225 2703', [plain], REF)).toMatchObject({
      kind: 'new',
      name: '日経225 2703',
    });
  });
  it('原資産の空な一覧の銘柄からは、名前が印を含むと書き方を借りない（#140 の鍵が合わないので 1 行に原資産を出さない。F6）', () => {
    const fut = inst('i-f', '日経225先物', { productForm: 'future', underlyingKind: 'index' });
    const g = guessInstrument('日経225 CFD', [fut], REF);
    expect(g?.kind === 'new' && g.underlyingFromList).toBe(false);
    expect(g?.kind === 'new' && g.create.underlyingKind).toBe('index');
  });
  it('原資産の書き方は一覧の同じ物の銘柄の原資産（空なら印の無い名前）。一覧の並びで先のもの', () => {
    const withU = inst('i-z', 'ZZ株価指数CFD', { underlying: 'ドイツ40' });
    const g = guessInstrument('GER40 CFD', [withU, DAX], REF);
    // 並びは名前の同一視の鍵の順（「dax」<「zz…」）なので DAX が先
    expect(g?.kind === 'new' && g.create.underlying).toBe('DAX');
    const g2 = guessInstrument('GER40 CFD', [withU], REF);
    expect(g2?.kind === 'new' && g2.create.underlying).toBe('ドイツ40');
    const fut = inst('i-f', '架空指数A先物', { productForm: 'future', underlyingKind: 'index' });
    const g3 = guessInstrument('架空指数A CFD', [fut], REF);
    expect(shape(g3)).toEqual({
      name: '架空指数A CFD',
      underlying: '架空指数A',
      underlyingKind: 'index',
      productForm: 'spotCfd',
      guessed: true,
    });
  });
  it('一覧のオプションの銘柄は限月を外した名前の候補にならない名前でも、オプションの印の名前は当てない（R6）', () => {
    for (const n of [
      '架空225OP',
      '架空225 オプ',
      '架空指数A コール',
      'XYZ Put 100',
      '架空 P38000',
    ]) {
      expect(guessInstrument(n, [], REF)).toBeNull();
    }
  });
  it('当てるのは数に効かない欄だけ（乗数・数量の刻み・価格の通貨を当てない。KEEP-4）', () => {
    for (const n of [
      '日経225先物 2703',
      'ドイツ40 CFD',
      'USD/JPY',
      '金先物 3月限',
      '7203 架空商事',
    ]) {
      const g = guessInstrument(n, [DAX], REF);
      expect(g?.kind).toBe('new');
      if (g?.kind === 'new') {
        expect(Object.keys(g.create).sort()).toEqual(
          expect.arrayContaining(['productForm', 'underlyingKind']),
        );
        for (const k of ['multiplier', 'quantityStep', 'priceCurrency']) {
          expect(g.create).not.toHaveProperty(k);
        }
      }
    }
  });
});

describe('性質（AC-2）', () => {
  /** 種つきの乱数（mulberry32） */
  function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const BASES = [
    '日経225',
    'ドイツ40',
    'NAS100',
    'US30',
    'USDJPY',
    'ドル円',
    '金',
    'WTI',
    'BTCUSD',
    '架空指数A',
    '7203 架空商事',
  ];
  const FORMS = ['', '先物', ' FUT', ' CFD', 'mini', ' ミニ'];
  const MONTHS = ['', ' 2703', ' 2027-03', ' 2027年3月限', ' 3月限', ' MAR27', ' 2612'];
  const LIST = [N225F, DAX, USDJPY, inst('i-a', '架空指数A', { underlyingKind: 'index' })];
  /** 全角・大小・空白の揺れ（NFKC と大小の無視・空白の数で同じになる形） */
  function wobble(s: string, r: () => number): string {
    let out = '';
    for (const ch of s) {
      const code = ch.charCodeAt(0);
      const roll = r();
      if (code >= 0x21 && code <= 0x7e && roll < 0.3) out += String.fromCharCode(code + 0xfee0);
      else if (ch === ' ' && roll < 0.6) out += roll < 0.3 ? '　' : '  ';
      else out += ch;
    }
    const pad = r() < 0.5 ? ' ' : '';
    return `${pad}${r() < 0.5 ? out.toUpperCase() : out.toLowerCase()}${pad}`;
  }
  /** 揺れで変わらない比べ方（名前は NFKC と大小をそろえる） */
  const norm = (g: InstrumentGuess | null) => {
    const s = shape(g);
    if (s && 'name' in s) {
      return {
        ...s,
        name: s.name.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' '),
        ...(s.underlying === undefined
          ? {}
          : { underlying: s.underlying.normalize('NFKC').toLowerCase() }),
      };
    }
    return s;
  };
  it('一覧の並びを入れ替えても同じ答え（2,000 件。同じ物の銘柄は一覧の並びで選ぶ。F9）', () => {
    const r = rng(23);
    const shuffle = <T>(xs: readonly T[]): T[] => {
      const out = [...xs];
      for (let k = out.length - 1; k > 0; k--) {
        const j = Math.floor(r() * (k + 1));
        [out[k], out[j]] = [out[j] as T, out[k] as T];
      }
      return out;
    };
    const many = [
      ...LIST,
      inst('i-ger', 'GER40', { underlying: 'ドイツ40', underlyingKind: 'other' }),
      inst('i-de', 'DE40', { underlyingKind: 'index' }),
      inst('i-yen', 'ドル円', { underlyingKind: 'fx' }),
    ];
    for (let i = 0; i < 2000; i++) {
      const name = `${BASES[Math.floor(r() * BASES.length)]}${FORMS[Math.floor(r() * FORMS.length)]}${MONTHS[Math.floor(r() * MONTHS.length)]}`;
      const ref = { year: 2024 + Math.floor(r() * 4), month: 1 + Math.floor(r() * 12) };
      expect(guessInstrument(name, shuffle(many), ref)).toEqual(guessInstrument(name, many, ref));
    }
  });
  it('全角 / 半角・大文字 / 小文字・空白の揺れで答えが変わらない（2,000 件）', () => {
    const r = rng(2303);
    let compared = 0;
    for (let i = 0; i < 2000; i++) {
      const name = `${BASES[Math.floor(r() * BASES.length)]}${FORMS[Math.floor(r() * FORMS.length)]}${MONTHS[Math.floor(r() * MONTHS.length)]}`;
      const ref = { year: 2026, month: 1 + Math.floor(r() * 12) };
      const a = norm(guessInstrument(name, LIST, ref));
      const b = norm(guessInstrument(wobble(name, r), LIST, ref));
      expect(b).toEqual(a);
      compared++;
    }
    expect(compared).toBe(2000);
  });
  it('表にも一覧にも無い名前で、印も限月も無ければ当てない（guessed = false・名前はそのまま）', () => {
    const r = rng(7);
    for (let i = 0; i < 500; i++) {
      const len = 1 + Math.floor(r() * 8);
      let name = '架空';
      for (let k = 0; k < len; k++) name += String.fromCharCode(0x30a2 + Math.floor(r() * 40));
      const g = guessInstrument(name, LIST, REF);
      if (g?.kind === 'new' && !/ミニ|マイクロ|ラージ|オプ|コール|プット/u.test(name)) {
        expect(g.guessed).toBe(false);
        expect(g.name).toBe(name);
      }
    }
  });
});
