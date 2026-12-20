// 約定の履歴の CSV（#392・設計書 7.5・C107）を画面の中で読む純関数。DOM・通信なし（ファイルの読み込みは呼ぶ側の
// arrayBuffer を待つだけ）。CSV の中身は AI・サーバーへ送らない。
// - 1 ファイル: 拡張子 .csv（大小を問わない）でなければ notCsv → 1 MiB 超は読まずに tooLarge → 読み込みの失敗は unreadable →
//   文字コード（UTF-8 / Shift_JIS）が合わなければ notFillCsv → 形の見出しが見つからなければ notFillCsv
// - 形（FILL_CSV_FORMATS）: 必須の見出しの名前をすべて含む最初の行を見出しにし、列は名前で見つける（列の順・条件の行の数・
//   ほかの列・末尾の空の列に頼らない）。形は一覧の順に試す。見出しの後の空の行（セルがすべて空）は飛ばす。データの行が 0 でも
//   読めたファイル（失敗に数えない）
// - 形を足すときは FILL_CSV_FORMATS に 1 つ足すだけ（組み方・確認の画面は変えない）。形は 2 つ: 先物・オプションの約定の履歴
//   （fill-csv-derivatives.ts）と株の約定履歴（fill-csv-stock.ts。#393・C117）。必須の見出しが重ならないので取り違えない
// - 形の rowOf が null を返す行は読まない行（株の約定履歴の投資信託の行）で、行に入れず取り込まないものにも数えない
// - PDF（拡張子 .pdf。#391）: 5 MiB 超は読まずに tooLarge → fill-pdf.ts を遅れて読み込んで読む（パスワード付きは locked。
//   unlock でパスワードを確かめる）→ 形に合わない・読まない作りは notClosedDealsPdf。PDF の部品は PDF を選んだときだけ読み込む
import { decodeCsvText, parseCsv } from './csv';
import { DERIVATIVES_FILLS } from './fill-csv-derivatives';
import { STOCK_FILLS } from './fill-csv-stock';
import type { PdfFileRead } from './fill-pdf';
import type { FillRow } from './fill-read';

/** 1 ファイルの大きさの上限（1 MiB。超えたら読まない） */
export const FILL_CSV_MAX_BYTES = 1_048_576;
/** PDF の 1 ファイルの大きさの上限（5 MiB。#391 の R1） */
export const FILL_PDF_MAX_BYTES = 5 * 1_048_576;

/** 選んだファイル（File が満たす） */
export interface PickedFile {
  readonly name: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/**
 * 読めなかったファイルの理由（overCap = 1 回の上限を超えて読まなかった。notCsv = 対応していない形式（名前は前のまま）。
 * notClosedDealsPdf・pdfWrongPassword・pdfNoPassword は PDF（#391））
 */
export type FileReadFailure =
  | 'notCsv'
  | 'tooLarge'
  | 'notFillCsv'
  | 'notClosedDealsPdf'
  | 'pdfWrongPassword'
  | 'pdfNoPassword'
  | 'unreadable'
  | 'overCap';

export type FileRead =
  | { readonly kind: 'fills'; readonly rows: readonly FillRow[] }
  | {
      /** パスワード付きの PDF（#391。unlock で開いて読む・違えば 'wrong'） */
      readonly kind: 'locked';
      unlock(password: string): Promise<FileRead | 'wrong'>;
    }
  | {
      readonly kind: 'failed';
      readonly reason: Exclude<FileReadFailure, 'overCap' | 'pdfWrongPassword' | 'pdfNoPassword'>;
    };

/** CSV の形 1 つ */
export interface FillCsvFormat {
  readonly id: string;
  /** 見出しの行にすべて含まれる名前 */
  readonly required: readonly string[];
  /** 知っている列の名前（行の重なりの鍵に入れる列） */
  readonly columns: readonly string[];
  /** 見出しの名前 → セルの値（無い列は空）→ 約定の 1 行（null = 読まない行） */
  rowOf(cells: ReadonlyMap<string, string>): FillRow | null;
}

export const FILL_CSV_FORMATS: readonly FillCsvFormat[] = [DERIVATIVES_FILLS, STOCK_FILLS];

const isEmptyRow = (cells: readonly string[]) => cells.every((c) => c.trim() === '');

/** CSV の文字 → 約定の行（どの形の見出しも見つからなければ notFillCsv） */
export function readFillCsv(text: string):
  | { readonly kind: 'fills'; readonly format: string; readonly rows: FillRow[] }
  | {
      readonly kind: 'notFillCsv';
    } {
  const table = parseCsv(text);
  for (const format of FILL_CSV_FORMATS) {
    const at = table.findIndex((cells) => {
      const names = new Set(cells.map((c) => c.trim()));
      return format.required.every((n) => names.has(n));
    });
    if (at < 0) continue;
    const header = (table[at] as string[]).map((c) => c.trim());
    const index = new Map<string, number>();
    header.forEach((n, i) => {
      if (n !== '' && !index.has(n)) index.set(n, i);
    });
    const rows: FillRow[] = [];
    for (const cells of table.slice(at + 1)) {
      if (isEmptyRow(cells)) continue;
      const map = new Map<string, string>();
      for (const [n, i] of index) map.set(n, (cells[i] ?? '').trim());
      const row = format.rowOf(map);
      if (row !== null) rows.push(row);
    }
    return { kind: 'fills', format: format.id, rows };
  }
  return { kind: 'notFillCsv' };
}

const fromPdf = (r: PdfFileRead): FileRead => {
  if (r.kind !== 'locked') return r;
  return {
    kind: 'locked',
    async unlock(password) {
      const out = await r.unlock(password);
      return out === 'wrong' ? out : fromPdf(out);
    },
  };
};

/** PDF のファイル 1 つを読む（大きさ → 読み込み → fill-pdf.ts） */
async function readPdfFile(file: PickedFile): Promise<FileRead> {
  if (file.size > FILL_PDF_MAX_BYTES) return { kind: 'failed', reason: 'tooLarge' };
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return { kind: 'failed', reason: 'unreadable' };
  }
  if (bytes.byteLength > FILL_PDF_MAX_BYTES) return { kind: 'failed', reason: 'tooLarge' };
  const { readFillPdf } = await import('./fill-pdf');
  return fromPdf(await readFillPdf(bytes));
}

/** ファイル 1 つを読む（拡張子 → 大きさ → 読み込み → 文字コード → 見出し。PDF は readPdfFile） */
export async function readFillFile(file: PickedFile): Promise<FileRead> {
  if (/\.pdf$/i.test(file.name)) return readPdfFile(file);
  if (!/\.csv$/i.test(file.name)) return { kind: 'failed', reason: 'notCsv' };
  if (file.size > FILL_CSV_MAX_BYTES) return { kind: 'failed', reason: 'tooLarge' };
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return { kind: 'failed', reason: 'unreadable' };
  }
  // 大きさを偽ったファイルも読んだ後に確かめる
  if (bytes.byteLength > FILL_CSV_MAX_BYTES) return { kind: 'failed', reason: 'tooLarge' };
  const text = decodeCsvText(bytes);
  if (text === null) return { kind: 'failed', reason: 'notFillCsv' };
  const read = readFillCsv(text);
  if (read.kind !== 'fills') return { kind: 'failed', reason: 'notFillCsv' };
  return { kind: 'fills', rows: read.rows };
}
