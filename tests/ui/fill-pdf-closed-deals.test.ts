// PDF の形「決済済み取引」（#391）の行の読み。合成の PDF（helpers/pdf-builder.ts。架空の値）の字の塊から読む。
// 性質: 列の x をページごとにずらしても・差損益を 2 塊に折っても・日付と時刻の塊の順を入れ替えても・字の置き方を変えても
// 行の値が同じ。錨の数 = 行の数。見出し・注記・ページ番号・口座番号・期間の文字は出力に現れない。
import { describe, expect, it } from 'vitest';
import { gmtTime, readClosedDeals } from '../../ui/src/lib/fill-pdf-closed-deals';
import { parsePdf } from '../../ui/src/lib/pdf-parse';
import { pdfText, type TextItem } from '../../ui/src/lib/pdf-text';
import { rng } from '../core/helpers/prng';
import {
  buildPdf,
  type CellMode,
  type ClosedDealsSpec,
  closedDealsPages,
  type DealSpec,
  deal,
  FAKE_ACCOUNT,
  FAKE_ACCOUNT_DIGITS,
  FAKE_NOTE,
  FAKE_PERIOD,
} from './helpers/pdf-builder';
import { countingBudget } from './helpers/pdf-work';

async function read(spec: ClosedDealsSpec, flipped = false) {
  const pages = await pdfText(parsePdf(await buildPdf(closedDealsPages(spec), { flipped })));
  return readClosedDeals(pages);
}

const MIN = 60_000;

describe('gmtTime', () => {
  it('GMT の日時 → epoch（秒を捨てる・年は 2000 + YY）', () => {
    // 2026-12-03 01:15:42 GMT = 日本時間 10:15
    expect(gmtTime('03/12/26 01:15:42')).toEqual({
      written: '2026-12-03T01:15',
      timeZone: 'GMT',
      jst: '2026-12-03T10:15',
      epochMs: Date.UTC(2026, 11, 3, 1, 15),
    });
    // 時刻が上の段でも読む
    expect(gmtTime('01:15:42 03/12/26')?.epochMs).toBe(Date.UTC(2026, 11, 3, 1, 15));
  });
  it('暦に無い日時・形の違いは null', () => {
    expect(gmtTime('31/02/26 00:00:00')).toBeNull();
    expect(gmtTime('03/12/26 24:00:00')).toBeNull();
    expect(gmtTime('03/12/26')).toBeNull();
    expect(gmtTime('')).toBeNull();
  });
});

describe('readClosedDeals', () => {
  it('例 #1: 1 行の全欄', async () => {
    const r = await read({ pages: [[deal()]] });
    if (r.kind !== 'rows') throw new Error('rows');
    expect(r.currency).toBe('JPY');
    expect(r.rows).toHaveLength(1);
    const row = r.rows[0];
    expect(row).toMatchObject({
      symbol: '架空指数A',
      action: 'close',
      side: 'L',
      price: 30100,
      quantity: 2,
      feesTotal: null,
      pnl: 200,
      pnlCurrency: 'JPY',
      orderType: 'unknown',
      form: 'roundTrip',
      deal: { id: '100000001', entry: { price: 30000 } },
    });
    expect(row?.time?.epochMs).toBe(Date.UTC(2026, 11, 3, 2, 40));
    expect(row?.deal?.entry.time?.epochMs).toBe(Date.UTC(2026, 11, 3, 1, 15));
  });

  it('空のセルは null（0 にしない）・方向が買 / 売のほかは null', async () => {
    const r = await read({
      pages: [[deal({ side: '', exitPrice: '', pnl: '' }), deal({ id: '100000002', side: '両' })]],
    });
    if (r.kind !== 'rows') throw new Error('rows');
    expect(r.rows.map((x) => [x.side, x.price, x.pnl])).toEqual([
      [null, null, null],
      [null, 30100, 200],
    ]);
  });

  it('差損益は小数 2 桁の形だけ（折れた 2 行目が落ちた値・桁の足りない値は null）・負号「−」・先頭の「+」', async () => {
    const r = await read({
      pages: [
        [
          deal({ pnl: '-12,345.6' }),
          deal({ id: '100000002', pnl: '200' }),
          deal({ id: '100000003', pnl: '\u221212,345.67' }),
          deal({ id: '100000004', pnl: '+50.00', exitPrice: '\u22125' }),
          deal({ id: '100000005', pnl: ['-12,345.', '67'] }),
        ],
      ],
    });
    if (r.kind !== 'rows') throw new Error('rows');
    expect(r.rows.map((x) => x.pnl)).toEqual([null, null, -12345.67, 50, -12345.67]);
    // 文字があって読めなかった行だけ印（空のセルには付けない）
    expect(r.rows.map((x) => x.deal?.pnlUnread ?? false)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
    expect(r.rows[3]?.price).toBe(-5);
  });

  it('空の差損益のセルは印を付けない', async () => {
    const r = await read({ pages: [[deal({ pnl: '' })]] });
    if (r.kind !== 'rows') throw new Error('rows');
    expect(r.rows[0]?.pnl).toBeNull();
    expect(r.rows[0]?.deal?.pnlUnread).toBeUndefined();
  });

  it('見出しの帯の括弧だけの塊が多くても（20 万）引数の多すぎる誤りにしない', () => {
    const items: TextItem[] = [];
    const at = (x: number, y: number, text: string) => items.push({ x, y, w: 40, size: 8, text });
    '取引番号 銘柄 方向 数量 成立値 注文日時 決済レート 決済日時 差損益'
      .split(' ')
      .forEach((n, k) => {
        at(k * 60, 1000, n);
      });
    for (let i = 0; i < 200_000; i++) at(500, 995, '(A)');
    at(0, 980, '100001');
    const r = readClosedDeals([items]);
    expect(r.kind === 'rows' && r.rows.length).toBe(1);
  });

  it('塊と行が多くても（「取引番号」の塊 2 万・錨 2 万）仕事は塊の数に比例して読む', () => {
    const items: TextItem[] = [];
    const at = (x: number, y: number, text: string) => items.push({ x, y, w: 40, size: 8, text });
    for (let i = 0; i < 20_000; i++) at(-500, 100_000 + i, '取引番号');
    const names = '取引番号 銘柄 方向 数量 成立値 注文日時 決済レート 決済日時 差損益'.split(' ');
    names.forEach((n, k) => {
      at(k * 60, 90_000, n);
    });
    for (let i = 0; i < 20_000; i++) at(0, 89_990 - i * 4, String(100_000 + i));
    const { budget, work } = countingBudget();
    const r = readClosedDeals([items], budget);
    expect(r.kind === 'rows' && r.rows.length).toBe(20_000);
    // 見出しの候補 × 錨（2 万 × 2 万 = 4 億）でなく、並べ替えと二分探索の分（測った量は数十万）
    expect(work.used).toBeLessThan(items.length * 100);
  });

  it('差損益の通貨は見出しの 2 段目（USD）', async () => {
    const r = await read({ pages: [[deal()]], currency: 'USD' });
    expect(r.kind === 'rows' && r.rows[0]?.pnlCurrency).toBe('USD');
  });

  it('「差損益 (USD)」が 1 つの塊でも通貨を読む', () => {
    const at = (x: number, y: number, text: string): TextItem => ({ x, y, w: 20, size: 7, text });
    const names = [
      '取引番号',
      '銘柄',
      '方向',
      '数量',
      '成立値',
      '注文日時',
      '決済レート',
      '決済日時',
      '差損益 (USD)',
    ];
    const page = [
      ...names.map((n, i) => at(i * 60, 700, n)),
      at(0, 680, '123456'),
      at(480, 680, '-1.50'),
    ];
    const r = readClosedDeals([page]);
    if (r.kind !== 'rows') throw new Error('rows');
    expect(r.currency).toBe('USD');
    expect(r.rows.map((x) => [x.deal?.id, x.pnl, x.pnlCurrency])).toEqual([
      ['123456', -1.5, 'USD'],
    ]);
  });

  it('見出しがそろわない PDF・空の PDF は notClosedDeals', async () => {
    expect(await read({ pages: [[deal()]], headerOverride: { 決済レート: '決済価格' } })).toEqual({
      kind: 'notClosedDeals',
    });
    expect(readClosedDeals([])).toEqual({ kind: 'notClosedDeals' });
    expect(readClosedDeals([[]])).toEqual({ kind: 'notClosedDeals' });
  });

  it('見出しだけで行が 0 の PDF は読めた PDF（行 0）', async () => {
    const r = await read({ pages: [[]] });
    expect(r).toEqual({ kind: 'rows', rows: [], currency: 'JPY' });
  });

  it('例 #12: 2 ページ・見出しの繰り返し・注記・ページ番号・口座番号・期間を行にしない', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => deal({ id: String(100000010 + i) }));
    const r = await read({
      pages: [rows.slice(0, 3), rows.slice(3)],
      shift: [0, 6],
      splitGmt: true,
    });
    if (r.kind !== 'rows') throw new Error('rows');
    expect(r.rows.map((x) => x.deal?.id)).toEqual(rows.map((x) => x.id));
    const json = JSON.stringify(r);
    for (const s of [
      FAKE_ACCOUNT,
      FAKE_ACCOUNT_DIGITS,
      FAKE_PERIOD,
      FAKE_NOTE,
      '口座番号',
      '生成日時',
      '取引番号',
    ])
      expect(json).not.toContain(s);
  });
});

// --- 性質テスト ---

const SYMBOLS = ['架空指数A', '架空ドル/円', '架空コイン', '架空株B', 'FAKE US 500'];
const pad = (n: number) => String(n).padStart(2, '0');

interface Truth {
  readonly id: string;
  readonly symbol: string;
  readonly side: 'L' | 'S';
  readonly quantity: number;
  readonly entryPrice: number;
  readonly exitPrice: number;
  readonly entry: number;
  readonly exit: number;
  readonly pnl: number;
}

const fmt = (n: number, digits: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

function genRow(r: ReturnType<typeof rng>, i: number): { spec: DealSpec; truth: Truth } {
  const side = r.bool() ? 'L' : 'S';
  const digits = r.pick([0, 1, 2, 3]);
  const entryPrice = Number((r.int(1, 9_999_999) / 10 ** digits).toFixed(digits));
  const exitPrice = Number((r.int(1, 9_999_999) / 10 ** digits).toFixed(digits));
  const quantity = r.pick([1, 2, 10, 10_000, 0.05, 1.5]);
  const entry = Date.UTC(2026, r.int(0, 11), r.int(1, 28), r.int(0, 23), r.int(0, 59));
  const exit = entry + r.int(0, 3000) * MIN;
  const pnl = Number(((r.next() - 0.5) * 2_000_000).toFixed(2));
  const at = (ms: number, sec: number) => {
    const d = new Date(ms);
    return [
      `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCFullYear() % 100)}`,
      `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(sec)}`,
    ] as const;
  };
  const pnlText = fmt(pnl, 2);
  const fold = r.bool(0.4) && pnlText.length > 3;
  const cut = fold ? r.int(1, pnlText.length - 1) : 0;
  const id = String(200000000 + i);
  return {
    spec: {
      id,
      symbol: r.pick(SYMBOLS),
      side: side === 'L' ? '買' : '売',
      quantity: fmt(quantity, quantity % 1 === 0 ? 0 : 2),
      entryPrice: fmt(entryPrice, digits),
      entryAt: at(entry, r.int(0, 59)),
      exitPrice: fmt(exitPrice, digits),
      exitAt: at(exit, r.int(0, 59)),
      pnl: fold ? [pnlText.slice(0, cut), pnlText.slice(cut)] : pnlText,
    },
    truth: { id, symbol: '', side, quantity, entryPrice, exitPrice, entry, exit, pnl },
  };
}

describe('readClosedDeals の性質', () => {
  it('組んだ値と読んだ値が一致する（列のずれ・折れ・日時の段の順・字の置き方・ページの境）', async () => {
    const r = rng(391);
    for (let n = 0; n < 40; n++) {
      const count = r.int(1, 12);
      const made = Array.from({ length: count }, (_, i) => genRow(r, n * 100 + i));
      const per = r.int(1, 8);
      const pages: DealSpec[][] = [];
      for (let i = 0; i < made.length; i += per)
        pages.push(made.slice(i, i + per).map((m) => m.spec));
      const spec: ClosedDealsSpec = {
        pages,
        shift: pages.map(() => r.int(-8, 8)),
        mode: r.pick<CellMode>(['tj', 'TJ', 'glyphs']),
        dateOrder: r.bool() ? 'date-first' : 'time-first',
        splitGmt: r.bool(),
        form: r.bool(0.2),
      };
      const flipped = r.bool();
      const got = await read(spec, flipped);
      if (got.kind !== 'rows') throw new Error(`回 ${n}: notClosedDeals`);
      try {
        expect(got.rows).toHaveLength(made.length);
        got.rows.forEach((row, i) => {
          const m = made[i] as (typeof made)[number];
          expect(row.deal?.id).toBe(m.truth.id);
          expect(row.symbol).toBe(m.spec.symbol);
          expect(row.side).toBe(m.truth.side);
          expect(row.quantity).toBe(m.truth.quantity);
          expect(row.deal?.entry.price).toBe(m.truth.entryPrice);
          expect(row.price).toBe(m.truth.exitPrice);
          expect(row.deal?.entry.time?.epochMs).toBe(m.truth.entry);
          expect(row.time?.epochMs).toBe(m.truth.exit);
          expect(row.pnl).toBe(m.truth.pnl);
        });
      } catch (e) {
        throw new Error(
          `回 ${n}（flipped ${flipped}）: ${(e as Error).message}\n${JSON.stringify(spec)}`,
        );
      }
    }
  });
});
