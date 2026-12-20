// 約定の履歴の CSV（#392）の例を組む道具。値はすべて架空（銘柄・価格・数量・手数料・損益・約定番号）。
// - 形は先物・オプションの約定の履歴（条件の行 5 行 → 見出し 19 列 → 1 行 = 1 約定・データの行は末尾に空の列 1 つ・すべてのセルを
//   引用符で囲む・改行は LF）
// - sjis: Shift_JIS のバイト列（TextEncoder は Shift_JIS を作れないので、TextDecoder('shift_jis') で 2 バイトの符号をすべて
//   読んだ逆引きの表を 1 回だけ作る。テストの中だけ）
// - specCsv: fill-rows.ts の FillSpec の並び → 同じ取引に組める CSV（決済の行の新規建日・新規建単価は古い新規から当てて書く。
//   2 つの新規にまたがる決済は同じ約定番号の行に分ける = 取り込みが 1 件にまとめる）
import type { PickedFile } from '../../../ui/src/lib/fill-csv';
import type { FillSpec } from './fill-rows';

export const CSV_HEADERS = [
  '約定番号',
  '約定日時',
  '市場',
  '銘柄',
  '取引',
  '約定価格',
  '約定数量',
  '手数料',
  '消費税',
  '約定金額',
  '取引日',
  '受渡金額',
  '受渡日',
  '新規建日',
  '新規建単価',
  '新規建手数料',
  '新規建消費税',
  '決済損益',
  'SQ日',
] as const;
export type CsvHeader = (typeof CSV_HEADERS)[number];

/** 条件の行（架空の期間） */
export const PREAMBLE: readonly (readonly string[])[] = [
  ['約定履歴'],
  ['商品種別', '全て'],
  ['注文種別', '全て'],
  ['取引区分', '全て'],
  ['対象', '期間指定', '2027-01-01', '-', '2027-01-31'],
];

/** CSV の 1 行（null = 「--」） */
export interface CsvFill {
  readonly no?: string;
  /** 「2027/01/05 10:00」 */
  readonly at: string;
  readonly market?: string;
  readonly symbol: string;
  /** 新規買 / 新規売 / 決済売 / 決済買 / ほか */
  readonly kind: string;
  readonly price: number | string;
  readonly qty: number | string;
  readonly fee?: number | string | null;
  readonly tax?: number | string | null;
  /** 「2027/01/05」（既定 = 約定日時の日） */
  readonly tradeDay?: string | null;
  readonly lotDay?: string | null;
  readonly lotPrice?: number | string | null;
  readonly lotFee?: number | string | null;
  readonly lotTax?: number | string | null;
  readonly pnl?: number | string | null;
  readonly sq?: string;
}

let seq = 100000001;
const cell = (v: number | string | null | undefined): string =>
  v === null || v === undefined ? '--' : String(v);

/** 1 行 → 見出しの名前 → セルの値 */
export function csvCells(f: CsvFill): Record<CsvHeader, string> {
  const close = f.kind.startsWith('決済');
  const day = f.at.slice(0, 10);
  const trade = f.tradeDay === undefined ? day : f.tradeDay;
  return {
    約定番号: f.no ?? String(seq++),
    約定日時: f.at,
    市場: f.market ?? '大阪/立会',
    銘柄: f.symbol,
    取引: f.kind,
    約定価格: cell(f.price),
    約定数量: cell(f.qty),
    手数料: cell(f.fee === undefined ? 0 : f.fee),
    消費税: cell(f.tax === undefined ? 0 : f.tax),
    約定金額: cell(Number(String(f.price).replace(/,/g, '')) * Number(f.qty)),
    取引日: cell(trade),
    受渡金額: close ? cell(f.pnl) : '--',
    受渡日: cell(trade),
    新規建日: close ? cell(f.lotDay) : '--',
    新規建単価: close ? cell(f.lotPrice) : '--',
    新規建手数料: close ? cell(f.lotFee === undefined ? 0 : f.lotFee) : '--',
    新規建消費税: close ? cell(f.lotTax === undefined ? 0 : f.lotTax) : '--',
    決済損益: close ? cell(f.pnl) : '--',
    SQ日: f.sq ?? '2027/03/12',
  };
}

const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;

export interface CsvOptions {
  /** 見出しの並び（既定 CSV_HEADERS。入れ替え・欠けの例） */
  readonly headers?: readonly string[];
  /** 条件の行（既定 PREAMBLE） */
  readonly preamble?: readonly (readonly string[])[];
  /** 末尾に足す知らない列（見出しの名前と値） */
  readonly extra?: { readonly name: string; readonly value: string };
  /** データの行の末尾の空の列（既定あり） */
  readonly trailingEmpty?: boolean;
  readonly newline?: string;
}

/** 行 → CSV の文字 */
export function csvText(rows: readonly CsvFill[], o: CsvOptions = {}): string {
  const headers = o.headers ?? CSV_HEADERS;
  const nl = o.newline ?? '\n';
  const lines: string[] = (o.preamble ?? PREAMBLE).map((r) => r.map(quote).join(','));
  lines.push([...headers, ...(o.extra ? [o.extra.name] : [])].map(quote).join(','));
  for (const r of rows) {
    const c = csvCells(r) as Record<string, string>;
    const cells = headers.map((h) => c[h] ?? '');
    if (o.extra) cells.push(o.extra.value);
    if (o.trailingEmpty ?? true) cells.push('');
    lines.push(cells.map(quote).join(','));
  }
  return lines.join(nl) + nl;
}

/** UTF-8 のバイト列（bom = 先頭に EF BB BF） */
export function utf8(text: string, bom = false): Uint8Array {
  const b = new TextEncoder().encode(text);
  if (!bom) return b;
  const out = new Uint8Array(b.length + 3);
  out.set([0xef, 0xbb, 0xbf]);
  out.set(b, 3);
  return out;
}

let SJIS: Map<string, number[]> | null = null;
function sjisTable(): Map<string, number[]> {
  if (SJIS) return SJIS;
  const t = new Map<string, number[]>();
  const dec = new TextDecoder('shift_jis');
  for (let b = 0xa1; b <= 0xdf; b++) t.set(dec.decode(new Uint8Array([b])), [b]);
  const leads = [...range(0x81, 0x9f), ...range(0xe0, 0xfc)];
  for (const l of leads)
    for (const tr of range(0x40, 0xfc)) {
      if (tr === 0x7f) continue;
      const s = dec.decode(new Uint8Array([l, tr]));
      if (s.length === 1 && s !== '\ufffd' && !t.has(s)) t.set(s, [l, tr]);
    }
  SJIS = t;
  return t;
}
function range(a: number, b: number): number[] {
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

/** Shift_JIS のバイト列（表に無い文字は投げる） */
export function sjis(text: string): Uint8Array {
  const t = sjisTable();
  const out: number[] = [];
  for (const ch of text) {
    const c = ch.codePointAt(0) as number;
    if (c < 0x80) {
      out.push(c);
      continue;
    }
    const b = t.get(ch);
    if (!b) throw new Error(`Shift_JIS に無い文字: ${ch}`);
    out.push(...b);
  }
  return new Uint8Array(out);
}

/** 選んだファイル（File の代わり） */
export function picked(name: string, bytes: Uint8Array, size = bytes.byteLength): PickedFile {
  return {
    name,
    size,
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  };
}

/** CSV の文字 → 選んだファイル（UTF-8） */
export const csvFile = (text: string, name = 'fills.csv') => picked(name, utf8(text));

// ── FillSpec（fill-rows.ts）→ CSV ──

const KIND: Readonly<Record<FillSpec['kind'], string>> = {
  openBuy: '新規買',
  openSell: '新規売',
  closeSell: '決済売',
  closeBuy: '決済買',
  buy: '現引',
};

/** FillSpec の日付（YYYY/MM/DD） */
const dateOf = (s: FillSpec) =>
  (s.date ?? `2026-12-${String(s.day ?? 1).padStart(2, '0')}`).replace(/-/g, '/');

/**
 * FillSpec の並び → CSV の行（決済の行の新規建日・新規建単価・新規建手数料は古い新規から当てて書く。2 つ以上の新規にまたがる
 * 決済は同じ約定番号の行に分け、決済損益は数量で分ける。当てる新規が足りない決済は新規建日・新規建単価を「--」に）
 */
export function specRows(specs: readonly FillSpec[]): CsvFill[] {
  const order = specs
    .map((s, i) => ({ s, i, t: `${dateOf(s)} ${s.at}` }))
    .sort(
      (a, b) =>
        (a.t < b.t ? -1 : a.t > b.t ? 1 : 0) ||
        (a.s.kind.startsWith('open') ? 0 : 1) - (b.s.kind.startsWith('open') ? 0 : 1) ||
        a.i - b.i,
    );
  const queues = new Map<
    string,
    { day: string; price: number; remaining: number; qty: number; fee: number }[]
  >();
  const out: { i: number; rows: CsvFill[] }[] = [];
  for (const { s, i, t } of order) {
    const symbol = s.symbol ?? '先物A';
    const side = s.kind === 'openBuy' || s.kind === 'closeSell' ? 'L' : 'S';
    const qk = `${symbol}\u0000${side}`;
    const q = queues.get(qk) ?? [];
    queues.set(qk, q);
    const base = {
      at: t,
      symbol,
      kind: KIND[s.kind],
      price: s.price ?? '--',
      qty: s.qty,
      fee: s.fee ?? null,
    };
    if (!s.kind.startsWith('close')) {
      if (s.kind !== 'buy')
        q.push({
          day: dateOf(s),
          price: s.price ?? 0,
          remaining: s.qty,
          qty: s.qty,
          fee: s.fee ?? 0,
        });
      out.push({ i, rows: [{ ...base, tax: 0 }] });
      continue;
    }
    const avail = q.reduce((n, o) => n + o.remaining, 0);
    if (avail < s.qty - 1e-9) {
      out.push({
        i,
        rows: [{ ...base, tax: 0, lotDay: null, lotPrice: null, pnl: s.pnl ?? null }],
      });
      continue;
    }
    // 古い新規から当て、新規建日・新規建単価が同じ分を 1 行にまとめる
    const parts: { day: string; price: number; qty: number; fee: number }[] = [];
    let need = s.qty;
    while (need > 1e-9) {
      const o = q[0] as (typeof q)[number];
      const take = Math.min(o.remaining, need);
      const fee = (o.fee * take) / o.qty;
      const last = parts.at(-1);
      if (last && last.day === o.day && last.price === o.price) {
        last.qty += take;
        last.fee += fee;
      } else parts.push({ day: o.day, price: o.price, qty: take, fee });
      o.remaining = Number((o.remaining - take).toPrecision(15));
      if (o.remaining <= 1e-9) q.shift();
      need = Number((need - take).toPrecision(15));
    }
    const no = String(seq++);
    let pnlLeft = s.pnl ?? null;
    out.push({
      i,
      rows: parts.map((p, k) => {
        const last = k === parts.length - 1;
        const pnl =
          s.pnl === null || s.pnl === undefined
            ? null
            : last
              ? pnlLeft
              : Math.round((s.pnl * p.qty) / s.qty);
        if (pnl !== null && pnlLeft !== null) pnlLeft -= pnl;
        return {
          ...base,
          no,
          qty: p.qty,
          // 決済の行の手数料は最初の行にだけ（分けた行の 2 行目からは 0）
          fee: k === 0 ? (s.fee ?? null) : s.fee === null || s.fee === undefined ? null : 0,
          tax: 0,
          lotDay: p.day,
          lotPrice: p.price,
          lotFee: p.fee,
          lotTax: 0,
          pnl,
        };
      }),
    });
  }
  return out.sort((a, b) => a.i - b.i).flatMap((x) => x.rows);
}

/** FillSpec の並び → CSV の文字 */
export const specCsv = (specs: readonly FillSpec[], o: CsvOptions = {}) =>
  csvText(specRows(specs), o);
