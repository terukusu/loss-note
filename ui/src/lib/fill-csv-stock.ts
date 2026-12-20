// 約定の履歴の CSV の形「株の約定履歴」（#393・設計書 7.5・C117）。国内の証券会社の株の口座が書き出す形（1 行 = 1 約定・時刻なし・
// 決済の行は建玉を指さない）。純関数。DOM・通信なし。
// - 必須の見出し 9: 約定日・銘柄・銘柄コード・取引・預り・約定数量・約定単価・手数料/諸経費等・受渡金額/決済損益（R5）。
//   知っている列（行の重なりの鍵）は使わない 5 列（市場・期限・課税・税額・受渡日）を足した 14 列
// - 値: 約定日「YYYY/MM/DD」は日本時間の日付（時刻は無い = time は null。保存できる 2000〜2099 年の外は読めない）。数は「,」を外して読む（先物の形の csvNumber）。
//   手数料/諸経費等の「-」「--」は 0（手数料の無いコースの約定）・ほかの読めない文字は null。税額は読まない（売買の費用ではない）。
//   受渡金額/決済損益は信用の返済（信用返済売・信用返済買）の行だけ明細の損益（諸経費込み・符号つき）として読み、ほかの行の値
//   （現物の受渡金額）は損益にしない。銘柄コードは NFKC して前後の空白を外す。金額は円
// - 取引の言葉（R5）: 下の表 ACTIONS。現引は「移す」（信用の買いの建玉を現物の買いへ。組み方 fill-import-stock.ts が扱う）。
//   「投信」で始まる行は読まない（rowOf が null = 行に入れず、取り込まないものにも数えない）。表に無い言葉（現渡・入庫・配当など）は
//   新規か決済か読めない行（action = null）
import { isDayString } from '../../../core/date-only';
import type { FillCsvFormat } from './fill-csv';
import { csvDay, csvNumber, nameOf } from './fill-csv-derivatives';
import type { FillRow, FillStock } from './fill-read';

const REQUIRED = [
  '約定日',
  '銘柄',
  '銘柄コード',
  '取引',
  '預り',
  '約定数量',
  '約定単価',
  '手数料/諸経費等',
  '受渡金額/決済損益',
] as const;

/** 知っている列（必須の 9 と、使わないが行の重なりの鍵に入れる列） */
const COLUMNS = [...REQUIRED, '市場', '期限', '課税', '税額', '受渡日'] as const;

const CODE_MAX = 40;

interface StockAction {
  readonly action: 'open' | 'close';
  readonly side: 'L' | 'S';
  readonly account: FillStock['account'];
  readonly transfer: boolean;
  /** 受渡金額/決済損益を明細の損益として読む（信用の返済の行だけ） */
  readonly pnl: boolean;
}

/** 取引の言葉 → 新規 / 決済・建玉の向き・信用 / 現物（R5 の表） */
export const STOCK_ACTIONS: Readonly<Record<string, StockAction>> = {
  信用新規買: { action: 'open', side: 'L', account: 'margin', transfer: false, pnl: false },
  信用返済売: { action: 'close', side: 'L', account: 'margin', transfer: false, pnl: true },
  信用新規売: { action: 'open', side: 'S', account: 'margin', transfer: false, pnl: false },
  信用返済買: { action: 'close', side: 'S', account: 'margin', transfer: false, pnl: true },
  株式現物買: { action: 'open', side: 'L', account: 'cash', transfer: false, pnl: false },
  株式現物売: { action: 'close', side: 'L', account: 'cash', transfer: false, pnl: false },
  現引: { action: 'close', side: 'L', account: 'margin', transfer: true, pnl: false },
};

/** 読まない行（投資信託）か */
const isFund = (kind: string) => kind.startsWith('投信');

/** 手数料/諸経費等（「-」「--」= 0。ほかの読めない文字・空は null） */
export function stockFee(v: string | undefined): number | null {
  const s = (v ?? '').trim();
  if (s === '-' || s === '--') return 0;
  return csvNumber(s);
}

/** 受渡金額/決済損益（信用の返済の行だけ使う。利益の行の先頭の「+」も受ける。符号の書き方は実物で未確認 = 設計書 13.2） */
export function stockPnl(v: string | undefined): number | null {
  const s = (v ?? '').trim();
  if (!s.startsWith('+')) return csvNumber(s);
  const rest = s.slice(1);
  // 「+-1」「++1」のような符号の重なりは読めない
  return rest.startsWith('-') || rest.startsWith('+') ? null : csvNumber(rest);
}

function hasBadChar(s: string): boolean {
  return /[\p{Cc}\p{Cf}]/u.test(s);
}

/** 銘柄コード（NFKC・前後の空白を外す。空・「--」・40 字超・使えない文字は null） */
export function stockCode(v: string | undefined): string | null {
  const s = (v ?? '').normalize('NFKC').trim();
  if (s === '' || s === '--' || [...s].length > CODE_MAX || hasBadChar(s)) return null;
  return s;
}

/** 預り（前後の空白を外す。空・「--」は null） */
function custodyOf(v: string | undefined): string | null {
  const s = (v ?? '').trim();
  return s === '' || s === '--' || hasBadChar(s) ? null : s;
}

function rowOf(cells: ReadonlyMap<string, string>): FillRow | null {
  const get = (n: string) => cells.get(n) ?? '';
  const kind = get('取引').trim();
  if (isFund(kind)) return null;
  const act = STOCK_ACTIONS[kind];
  // 保存できる日付（2000〜2099 年。core/date-only.ts）だけ
  const read = csvDay(get('約定日'));
  const day = read !== null && isDayString(read) ? read : null;
  const price = csvNumber(get('約定単価'));
  const quantity = csvNumber(get('約定数量'));
  const rowKey = JSON.stringify(
    COLUMNS.filter((n) => cells.has(n))
      .sort()
      .map((n) => [n, get(n)]),
  );
  return {
    symbol: nameOf(get('銘柄')),
    action: act?.action ?? null,
    side: act?.side ?? null,
    time: null,
    price: price !== null && price > 0 ? price : null,
    quantity: quantity !== null && quantity > 0 ? quantity : null,
    feesTotal: stockFee(get('手数料/諸経費等')),
    pnl: act?.pnl ? stockPnl(get('受渡金額/決済損益')) : null,
    pnlCurrency: 'JPY',
    orderType: 'unknown',
    form: 'fill',
    csv: { rowKey, tradeDay: day, lot: null, bundle: null },
    stock: {
      code: stockCode(get('銘柄コード')),
      custody: custodyOf(get('預り')),
      account: act?.account ?? 'cash',
      transfer: act?.transfer ?? false,
      day,
    },
  };
}

/** 株の約定履歴（1 行 = 1 約定・時刻なし・建玉を指さない形） */
export const STOCK_FILLS: FillCsvFormat = {
  id: 'stockFills',
  required: REQUIRED,
  columns: COLUMNS,
  rowOf,
};
