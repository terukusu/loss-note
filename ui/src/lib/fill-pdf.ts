// 決済済み取引などの PDF（#391・設計書 7.5・C107 の「#391 の追記」・ADR-0033 の「#391 の追記」）を画面の中で読む純関数。DOM・通信なし。
// PDF の中身・パスワード・読んだ値を AI・サーバーへ送らない。fill-csv.ts の readFillFile が PDF を選んだときだけ遅れて読み込む。
// - 暗号化なし → 文字の層 → 形の一覧（FILL_PDF_FORMATS）を順に試す → 行。どの形にも合わなければ notClosedDealsPdf
// - 標準の暗号化（RC4。V 1・2 / R 2・3）→ 空のパスワードで開けば聞かずに読む。開かなければ locked（unlock でパスワードを
//   1 回ずつ確かめる。違えば 'wrong'）。パスワードは unlock の引数の局所変数だけで持ち、閉包・戻り値・例外に残さない
// - AES など扱わない暗号化・xref のストリームなど読まない作り → notClosedDealsPdf。展開・解釈の大きさの上限 → tooLarge（大きすぎて
//   読めません）。展開の部品の無い端末 → unreadable
// - 形を足すときは FILL_PDF_FORMATS に 1 つ足すだけ（CSV の形と同じ作り）
// - 仕事の予算（pdf-budget.ts）: 読み 1 回（最初の読みと、パスワードで開き直す 1 回ごと）に 1 つ作り、字句から表の読みまで
//   同じ予算で進める。超えるか締め切りを過ぎたら tooLarge（大きすぎて読めません）。どの段の例外も読めない理由にし、投げない
import { readClosedDeals } from './fill-pdf-closed-deals';
import type { FillRow } from './fill-read';
import { type WorkBudget, type WorkBudgetOptions, workBudget } from './pdf-budget';
import { authenticate } from './pdf-crypto';
import { type PdfDocument, PdfError, parsePdf } from './pdf-parse';
import { pdfText, type TextItem } from './pdf-text';

/** PDF の形 1 つ（合わなければ null） */
export interface FillPdfFormat {
  readonly id: string;
  read(pages: readonly (readonly TextItem[])[], budget: WorkBudget): FillRow[] | null;
}

export const CLOSED_DEALS: FillPdfFormat = {
  id: 'closedDeals',
  read(pages, budget) {
    const r = readClosedDeals(pages, budget);
    return r.kind === 'rows' ? r.rows : null;
  },
};

export const FILL_PDF_FORMATS: readonly FillPdfFormat[] = [CLOSED_DEALS];

export type PdfFailure = 'notClosedDealsPdf' | 'tooLarge' | 'unreadable';

export type PdfFileRead =
  | { readonly kind: 'fills'; readonly rows: readonly FillRow[] }
  | {
      readonly kind: 'locked';
      /** パスワードで開いて読む（違えば 'wrong'） */
      unlock(password: string): Promise<PdfFileRead | 'wrong'>;
    }
  | { readonly kind: 'failed'; readonly reason: PdfFailure };

/** 誤り → 理由（展開の部品が無い = 読み込めない・大きさと仕事の上限 = 大きすぎる・ほか = 決済済み取引の PDF として読めない） */
const failed = (e: unknown): PdfFileRead => ({
  kind: 'failed',
  reason:
    e instanceof PdfError && e.kind === 'unavailable'
      ? 'unreadable'
      : e instanceof PdfError && e.kind === 'tooLarge'
        ? 'tooLarge'
        : 'notClosedDealsPdf',
});

async function readText(doc: PdfDocument): Promise<PdfFileRead> {
  try {
    const pages = await pdfText(doc);
    for (const format of FILL_PDF_FORMATS) {
      doc.budget.tick('format');
      const rows = format.read(pages, doc.budget);
      if (rows !== null) return { kind: 'fills', rows };
    }
  } catch (e) {
    return failed(e);
  }
  return { kind: 'failed', reason: 'notClosedDealsPdf' };
}

/** 読みの予算の決め方（テストが小さな予算・偽の時計を渡す。関数なら最初の読み open と開き直し unlock で分けられる） */
export interface ReadFillPdfOptions {
  readonly budget?: WorkBudgetOptions | ((attempt: 'open' | 'unlock') => WorkBudgetOptions);
}

/** PDF のバイト列 → 行・パスワードの要求・読めない理由（例外を投げない） */
export async function readFillPdf(
  bytes: Uint8Array,
  options: ReadFillPdfOptions = {},
): Promise<PdfFileRead> {
  const o = options.budget;
  const budgetOf = (attempt: 'open' | 'unlock') =>
    workBudget(typeof o === 'function' ? o(attempt) : o);
  let doc: PdfDocument;
  let enc: PdfDocument['encryption'];
  let open: Uint8Array | null = null;
  try {
    doc = parsePdf(bytes, budgetOf('open'));
    enc = doc.encryption;
    if (enc !== null && enc !== 'unsupported') open = authenticate('', enc, doc.budget);
  } catch (e) {
    return failed(e);
  }
  if (enc === 'unsupported') return { kind: 'failed', reason: 'notClosedDealsPdf' };
  if (enc === null) return readText(doc);
  if (open !== null) return readText(doc.withKey(open));
  const locked = enc;
  const base = doc;
  return {
    kind: 'locked',
    async unlock(password) {
      // 開き直す 1 回ごとに新しい予算（時計の締め切りもこの 1 回から数える）
      const budget = budgetOf('unlock');
      let key: Uint8Array | null;
      try {
        key = authenticate(password, locked, budget);
      } catch (e) {
        return failed(e);
      }
      if (key === null) return 'wrong';
      return readText(base.withKey(key, budget));
    },
  };
}
