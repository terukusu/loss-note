// 株の約定履歴の CSV（#393・設計書 C117）の例を組む道具。値はすべて架空（銘柄 架空株X・コード 9999・価格・数量・手数料・損益）。
// - 形: 条件の行 → 見出し 14 列 → 1 行 = 1 約定（時刻なし）・すべてのセルを引用符で囲む・改行は CRLF（既定）
// - Shift_JIS のバイト列は helpers/fill-csv.ts の sjis
import { picked, sjis, utf8 } from './fill-csv';

export const STOCK_HEADERS = [
  '約定日',
  '銘柄',
  '銘柄コード',
  '市場',
  '取引',
  '期限',
  '預り',
  '課税',
  '約定数量',
  '約定単価',
  '手数料/諸経費等',
  '税額',
  '受渡日',
  '受渡金額/決済損益',
] as const;

/** 条件の行（架空の期間） */
export const STOCK_PREAMBLE: readonly (readonly string[])[] = [
  ['約定履歴照会'],
  ['対象期間', '2026/11/01', '～', '2026/11/30'],
  ['商品', '全商品'],
  [''],
];

export const STOCK_NAME = '架空株X';
export const STOCK_CODE = '9999';

/** CSV の 1 行（null = 「--」） */
export interface StockFill {
  /** 「2026/11/02」 */
  readonly day: string;
  readonly kind: string;
  readonly qty: number | string;
  readonly price: number | string;
  /** 手数料/諸経費等（既定「--」） */
  readonly fee?: number | string | null;
  /** 受渡金額/決済損益（既定「--」） */
  readonly amount?: number | string | null;
  /** 預り（既定「特定」） */
  readonly custody?: string;
  readonly name?: string;
  readonly code?: string;
  readonly market?: string;
}

const cell = (v: number | string | null | undefined): string =>
  v === null || v === undefined ? '--' : typeof v === 'number' ? v.toLocaleString('en-US') : v;
const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** 1 行 → 見出しの名前 → セルの値 */
export function stockCells(f: StockFill): Record<(typeof STOCK_HEADERS)[number], string> {
  return {
    約定日: f.day,
    銘柄: f.name ?? STOCK_NAME,
    銘柄コード: f.code ?? STOCK_CODE,
    市場: f.market ?? '東証',
    取引: f.kind,
    期限: '--',
    預り: f.custody ?? '特定',
    課税: '--',
    約定数量: cell(f.qty),
    約定単価: cell(f.price),
    '手数料/諸経費等': cell(f.fee),
    税額: '--',
    受渡日: f.day,
    '受渡金額/決済損益': cell(f.amount),
  };
}

/** 投資信託の行（読まない行） */
export function fundRow(day: string, i = 0): StockFill {
  return {
    day,
    kind: '投信金額買付',
    qty: 1000 + i,
    price: 10000,
    fee: 0,
    amount: 1000,
    name: `架空ファンド${i}`,
    code: '--',
    market: '--',
    custody: 'NISA(つ)',
  };
}

export interface StockCsvOptions {
  readonly newline?: string;
  readonly preamble?: readonly (readonly string[])[];
}

/** 行 → CSV の文字 */
export function stockCsv(rows: readonly StockFill[], o: StockCsvOptions = {}): string {
  const nl = o.newline ?? '\r\n';
  const lines = (o.preamble ?? STOCK_PREAMBLE).map((r) => r.map(quote).join(','));
  lines.push(STOCK_HEADERS.map(quote).join(','));
  for (const r of rows) {
    const c = stockCells(r);
    lines.push(STOCK_HEADERS.map((h) => quote(c[h])).join(','));
  }
  return lines.join(nl) + nl;
}

/** CSV の文字 → 選んだファイル（Shift_JIS か UTF-8） */
export const stockFile = (text: string, name = 'stock.csv', enc: 'sjis' | 'utf8' = 'sjis') =>
  picked(name, enc === 'sjis' ? sjis(text) : utf8(text));

/** 例 #1: 特定・信用新規買 11/02 100 @1,000（手数料「-」）→ 信用返済売 11/05 100 @950（手数料 120・決済損益 −5,120） */
export const STOCK_EX1: readonly StockFill[] = [
  { day: '2026/11/02', kind: '信用新規買', qty: 100, price: 1000, fee: '-' },
  { day: '2026/11/05', kind: '信用返済売', qty: 100, price: 950, fee: 120, amount: -5120 },
];

/** 例 #4: 信用新規買 11/02 200 @1,000 → 現引 11/04 200 → 株式現物売 11/09 200 @1,100 */
export const STOCK_EX4: readonly StockFill[] = [
  { day: '2026/11/02', kind: '信用新規買', qty: 200, price: 1000, fee: '-' },
  { day: '2026/11/04', kind: '現引', qty: 200, price: 1000, fee: 300, amount: -200300 },
  { day: '2026/11/09', kind: '株式現物売', qty: 200, price: 1100, fee: 200, amount: 219800 },
];

/** 例 #8: 信用新規売 11/02 100 @800 → 信用返済買 11/06 100 @780（決済損益 +1,900） */
export const STOCK_EX8: readonly StockFill[] = [
  { day: '2026/11/02', kind: '信用新規売', qty: 100, price: 800, fee: '--' },
  { day: '2026/11/06', kind: '信用返済買', qty: 100, price: 780, fee: 100, amount: 1900 },
];
