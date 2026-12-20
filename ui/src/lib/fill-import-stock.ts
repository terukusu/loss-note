// 株の約定履歴の CSV の行を取引に組む純関数（#393・設計書 7.5・C117）。DOM・通信・今の時刻に触れない。
// - 列（R6）: 銘柄コード + 預り + 信用 / 現物（建玉の向きは core/fill-match.ts の matchFills が分ける）。特定と NISA、信用と現物は
//   別の建玉で、混ぜると FIFO が別の口の建玉に当たる
// - 並び: 分 = 約定日の日本時間の 0 時（時刻が無いので同じ日はすべて同じ分）→ 新規 → 現引（移す）→ 決済 → CSV の上からの順。
//   同じ日に返済の行が新規の行より上にあっても、同じ日に建てて返済した取引を組める
// - 現引: 同じ銘柄コード + 預り の信用の買いの列から古い順に外し、現物の買いの列の後ろへ移す（matchFills の move）。取引にしない
// - 組めない行: 新規か決済か読めない行（取引の言葉が表に無い）・ほかの欄（銘柄・銘柄コード・預り・約定日・数量・向き、新規と決済は
//   約定単価も）が読めない行
// - 本文の素（stockFactsOf）: エントリー = 当てた新規の約定日・価格・当てた数量、決済 = 決済の行の約定日・価格。明細の損益 = 決済の
//   行の値（信用の返済の行だけ。現物の売りは null）・手数料 = 組んだ取引の手数料（matchFills の割り振り）
// - 追加する銘柄（C111 の既定の例外）: 原資産 = 銘柄コード・株式・現物・CFD・乗数 1・価格の通貨 JPY（STOCK_CREATE）
import type { Fill, MatchedTrade } from '../../../core/fill-match';
import type { Side } from '../../../core/trade';
import type { AdditionCreate } from './fill-import-additions';
import type { FillRow, FillStock } from './fill-read';

const MINUTE = 60_000;
const JST_OFFSET_MS = 9 * 3_600_000;

/** 株の行（buildImport が重なりを除いた後の行） */
export interface StockRowIn {
  readonly row: FillRow;
  readonly image: number;
  readonly index: number;
}

/** 列の鍵（銘柄コード + 預り + 信用 / 現物） */
export const stockKeyOf = (code: string, custody: string, account: FillStock['account']): string =>
  `stock:${JSON.stringify([code, custody, account])}`;

/** 約定日（YYYY-MM-DD）の日本時間の 0 時の epoch の分 */
export function dayMinuteOf(day: string): number {
  const [y = 0, m = 0, d = 0] = day.split('-').map(Number);
  return (Date.UTC(y, m - 1, d) - JST_OFFSET_MS) / MINUTE;
}

/** 一覧に無い株の銘柄を足すときの当てた欄（#393・C117） */
export function stockCreate(code: string): AdditionCreate {
  return {
    underlying: code,
    underlyingKind: 'stock',
    productForm: 'spotCfd',
    defaults: { multiplier: 1, priceCurrency: 'JPY' },
  };
}

/** 株の行 → 組む行（ref = 入力の並びの番号）と組めない行の数 */
export function stockFillsOf(rows: readonly StockRowIn[]): {
  readonly fills: Fill[];
  readonly unreadableAction: number;
  readonly unplaceable: number;
} {
  const fills: Fill[] = [];
  let unreadableAction = 0;
  let unplaceable = 0;
  rows.forEach(({ row, image, index }, ref) => {
    const s = row.stock;
    if (s === undefined) return;
    if (row.action === null) {
      unreadableAction++;
      return;
    }
    const move = s.transfer;
    if (
      row.symbol === null ||
      row.side === null ||
      row.quantity === null ||
      s.code === null ||
      s.custody === null ||
      s.day === null ||
      (!move && row.price === null)
    ) {
      unplaceable++;
      return;
    }
    fills.push({
      ref,
      key: stockKeyOf(s.code, s.custody, s.account),
      action: move ? 'move' : row.action,
      ...(move ? { to: stockKeyOf(s.code, s.custody, 'cash') } : {}),
      side: row.side,
      minute: dayMinuteOf(s.day),
      price: row.price,
      quantity: row.quantity,
      fee: row.feesTotal,
      pnl: row.pnl,
      orderType: row.orderType,
      order: [image, index],
      day: s.day,
    });
  });
  return { fills, unreadableAction, unplaceable };
}

/** 組んだ株の取引 1 件の素（日付だけ） */
export interface StockFacts {
  /** 決済の行の銘柄の名前 */
  readonly name: string;
  readonly side: Side;
  readonly entries: readonly {
    readonly price: number | null;
    readonly quantity: number;
    readonly day: string;
  }[];
  readonly exit: { readonly day: string; readonly price: number | null };
  readonly quantity: number;
  readonly fee: number | null;
  readonly pnl: number | null;
  readonly pnlCurrency: string;
}

/** 組んだ取引 → 本文の素（rows は stockFillsOf に渡した並び） */
export function stockFactsOf(t: MatchedTrade, rows: readonly StockRowIn[]): StockFacts {
  const close = (rows[t.close] as StockRowIn).row;
  return {
    name: close.symbol as string,
    side: t.side,
    entries: t.entries.map((e) => {
      const r = (rows[e.ref] as StockRowIn).row;
      return { price: r.price, quantity: e.quantity, day: r.stock?.day as string };
    }),
    exit: { day: close.stock?.day as string, price: close.price },
    quantity: t.quantity,
    fee: t.fee,
    pnl: close.pnl,
    pnlCurrency: close.pnlCurrency,
  };
}
