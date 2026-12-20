// 約定の履歴の 1 行（約定 1 つ）の形（#364・#377・#392）。組み方（fill-import.ts）の共通の行の形で、型だけを持つ。
// - 取り込みの画面（#392 から）の入力は約定の履歴の CSV（fill-csv.ts が画面の中で読む）。AI の読み取りの入口 POST /api/fill-reads
//   は API に残すが、画面からは呼ばない（ADR-0033 の追記）
// - オプションの約定の行（form = option）は option（原資産の名前・限月・P / C・行使価格。#377・設計書 C109）を持つ
// - CSV から読んだ行は csv（行の鍵・取引日・決済の行が指す建玉・1 件にまとめる鍵）を持つ（#392）
// - 決済済み取引の PDF の行（#391）は 1 行に建てと決済の両方を持つ（form = roundTrip・action = close・time / price = 決済）。
//   deal（取引番号・建ての時刻と価格）を持ち、組み方は新規と決済の突き合わせに入れずに 1 行を 1 取引にする
// - 株の約定履歴の CSV の行（#393・設計書 C117）は stock（銘柄コード・預り・信用 / 現物・現引か・約定日）を持ち、時刻を持たない
//   （time = null）。組み方は fill-import-stock.ts の日付だけの道（先物の道に入れない）
import type { Side } from '../../../core/trade';
import type { ReadTime } from './statement-fill';

export type FillOrderType = 'stop' | 'market' | 'limit' | 'unknown';
/** fill = 1 つの約定 / option = オプションの約定 / roundTrip = 1 行に建てと決済の両方（決済明細の形） */
export type FillForm = 'fill' | 'option' | 'roundTrip';

/** CSV から読んだ行だけの欄（#392） */
export interface FillCsvExtra {
  /** 重なりの鍵（形の知っている列の名前 → 値の組を名前の順に並べた JSON。列の順・知らない列によらない。R9） */
  readonly rowKey: string;
  /** 取引日（YYYY-MM-DD。夜間の約定は翌日。読めなければ null） */
  readonly tradeDay: string | null;
  /** 決済の行が指す新規の建玉（新規建日・新規建単価・新規建手数料 + 新規建消費税）。新規の行は null */
  readonly lot: {
    readonly day: string | null;
    readonly price: number | null;
    readonly fee: number | null;
  } | null;
  /** 先物の決済の行を 1 件にまとめる鍵（約定番号・約定日時・銘柄・取引・約定価格の JSON。R7）。新規の行は null */
  readonly bundle: string | null;
}

/**
 * オプションの約定の行の欄（#377）。読めない欄は null。限月は「YYYY-MM」で、
 * 年を約定の日から補ったら expiryYearInferred
 */
export interface FillOption {
  readonly underlying: string | null;
  readonly expiry: string | null;
  readonly expiryYearInferred: boolean;
  readonly putCall: 'put' | 'call' | null;
  readonly strike: number | null;
}

/** 決済済み取引の PDF の行だけの欄（#391）。取引番号は同じ回の重なりを除くのに使い、保存しない */
export interface FillDeal {
  readonly id: string;
  readonly entry: { readonly time: ReadTime | null; readonly price: number | null };
  /** 差損益のセルに文字があるのに数の形（小数 2 桁）で読めなかった（pnl は null。確認の画面で理由を出す） */
  readonly pnlUnread?: true;
}

/**
 * 株の約定履歴の CSV の行だけの欄（#393・C117）。読めない欄は null。現引（transfer）は信用の買いの建玉を現物の買いへ移す行
 * （action = close・side = L・account = margin。組み方が「移す」にする）
 */
export interface FillStock {
  /** 銘柄コード（NFKC・前後の空白を外す） */
  readonly code: string | null;
  /** 預り（特定・NISA など。書かれたまま） */
  readonly custody: string | null;
  /** 信用（margin）か現物（cash）か */
  readonly account: 'margin' | 'cash';
  /** 現引の行 */
  readonly transfer: boolean;
  /** 約定日（YYYY-MM-DD・日本時間） */
  readonly day: string | null;
}

/** 約定の 1 行 */
export interface FillRow {
  readonly symbol: string | null;
  readonly action: 'open' | 'close' | null;
  /** 建玉の向き（新規買 = L・新規売 = S・決済売 = L・決済買 = S） */
  readonly side: Side | null;
  readonly time: ReadTime | null;
  readonly price: number | null;
  readonly quantity: number | null;
  readonly feesTotal: number | null;
  readonly pnl: number | null;
  readonly pnlCurrency: string;
  readonly orderType: FillOrderType;
  readonly form: FillForm;
  /** オプションの約定の行だけ（form = option） */
  readonly option?: FillOption;
  /** CSV から読んだ行だけ（#392） */
  readonly csv?: FillCsvExtra;
  /** 決済済み取引の PDF の行だけ（#391。form = roundTrip） */
  readonly deal?: FillDeal;
  /** 株の約定履歴の CSV の行だけ（#393） */
  readonly stock?: FillStock;
}
