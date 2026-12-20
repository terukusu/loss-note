// 約定の履歴の CSV の形「先物・オプションの約定の履歴」（#392・設計書 7.5・C107）。国内の証券会社の先物・オプションの口座が
// 書き出す形（1 行 = 1 約定・決済の行が指す建玉を持つ）。純関数。DOM・通信なし。
// - 必須の見出し 14: 約定番号・約定日時・銘柄・取引・約定価格・約定数量・手数料・消費税・取引日・新規建日・新規建単価・
//   新規建手数料・新規建消費税・決済損益（R3。取引日は新規の行を決済の行の新規建日に当てるのに要る。無い CSV は対応しない形 =
//   読めなかったファイルにし、すべての決済を「新規の約定が見つからない決済」にしない。#392 のレビュー N3）
// - 値（R4）: 「--」と空は値なし。数は「,」を外して読む（「-」は負）。約定日時「YYYY/MM/DD HH:MM」は日本時間（タイムゾーンを
//   選ばせない）。取引 新規買 = 新規・L / 新規売 = 新規・S / 決済売 = 決済・L / 決済買 = 決済・S、ほかは新規か決済か読めない行。
//   市場の列は使わない。注文の種類は書かれていないので unknown。金額は円
// - 手数料の合計 = 手数料 + 消費税（どちらかが値なしなら null）。決済の行の新規の分（新規建手数料 + 新規建消費税）は csv.lot.fee
//   で、組み方（core/fill-match.ts の建玉の指定）が取引の手数料に足す（R8）
// - 銘柄（R5）: 「プット」「コール」を含む名前はオプションの行（#392 の PR-1 の間は取り込まない理由に数える印 csv.option）

import type { FillCsvFormat } from './fill-csv';
import type { FillCsvExtra, FillRow } from './fill-read';

const REQUIRED = [
  '約定番号',
  '約定日時',
  '銘柄',
  '取引',
  '約定価格',
  '約定数量',
  '手数料',
  '消費税',
  '取引日',
  '新規建日',
  '新規建単価',
  '新規建手数料',
  '新規建消費税',
  '決済損益',
] as const;

/** 知っている列（必須の 14 と、使わないが行の重なりの鍵に入れる列） */
const COLUMNS = [...REQUIRED, '市場', '約定金額', '受渡金額', '受渡日', 'SQ日'] as const;

const NAME_MAX = 40;
const MAX_ABS = 1e12;
const HOUR = 3_600_000;
const DATETIME = /^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2})$/;
const DATE = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/;

const ACTIONS: Readonly<Record<string, { action: 'open' | 'close'; side: 'L' | 'S' }>> = {
  新規買: { action: 'open', side: 'L' },
  新規売: { action: 'open', side: 'S' },
  決済売: { action: 'close', side: 'L' },
  決済買: { action: 'close', side: 'S' },
};

const pad = (n: number) => String(n).padStart(2, '0');

/** 「--」と空は値なし。数は「,」を外して読む */
export function csvNumber(v: string | undefined): number | null {
  const s = (v ?? '').trim();
  if (s === '' || s === '--') return null;
  const t = s.replace(/,/g, '');
  if (!/^-?(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) && Math.abs(n) <= MAX_ABS ? n : null;
}

/** 暦にある年月日か */
function validDate(y: number, mo: number, d: number): boolean {
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/** 「YYYY/MM/DD」→「YYYY-MM-DD」（読めなければ null） */
export function csvDay(v: string | undefined): string | null {
  const m = DATE.exec((v ?? '').trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return validDate(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null;
}

/** 「YYYY/MM/DD HH:MM」（日本時間）→ 時刻（暦に無い日時は null） */
export function csvJstTime(v: string | undefined): FillRow['time'] {
  const m = DATETIME.exec((v ?? '').trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4], m[5]].map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (!validDate(y, mo, d) || h > 23 || mi > 59) return null;
  const written = `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}`;
  return {
    written,
    timeZone: 'JST',
    jst: written,
    epochMs: Date.UTC(y, mo - 1, d, h, mi) - 9 * HOUR,
  };
}

function hasBadChar(s: string): boolean {
  for (const ch of s) {
    if (ch === '‍') continue;
    if (/[\p{Cc}\p{Cf}]/u.test(ch)) return true;
  }
  return false;
}

function nameOf(v: string | undefined): string | null {
  const s = (v ?? '').trim();
  if (s === '' || s === '--' || [...s].length > NAME_MAX || hasBadChar(s)) return null;
  return s;
}

/** オプションの行の名前か（「プット」「コール」を含む） */
export const isOptionName = (name: string): boolean => /プット|コール/.test(name);

const sumOrNull = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);

function rowOf(cells: ReadonlyMap<string, string>): FillRow {
  const get = (n: string) => cells.get(n) ?? '';
  const symbol = nameOf(get('銘柄'));
  const act = ACTIONS[get('取引')];
  const action = act?.action ?? null;
  const option = symbol !== null && isOptionName(symbol);
  const price = csvNumber(get('約定価格'));
  const quantity = csvNumber(get('約定数量'));
  const rowKey = JSON.stringify(
    COLUMNS.filter((n) => cells.has(n))
      .sort()
      .map((n) => [n, get(n)]),
  );
  const close = action === 'close';
  const csv: FillCsvExtra = {
    rowKey,
    tradeDay: csvDay(get('取引日')),
    lot: close
      ? {
          day: csvDay(get('新規建日')),
          price: csvNumber(get('新規建単価')),
          fee: sumOrNull(csvNumber(get('新規建手数料')), csvNumber(get('新規建消費税'))),
        }
      : null,
    // 先物の決済の行だけ（オプションは当てた 1 組が足 1 本のまま。R7）。約定番号は鍵の中だけで、保存しない
    bundle:
      close && !option
        ? JSON.stringify([
            get('約定番号'),
            get('約定日時'),
            get('銘柄'),
            get('取引'),
            get('約定価格'),
          ])
        : null,
    ...(option ? { option: true as const } : {}),
  };
  return {
    symbol,
    action,
    side: act?.side ?? null,
    time: csvJstTime(get('約定日時')),
    // オプションの行の価格（プレミアム）は 0 以上、ほかは正
    price: price === null ? null : option ? (price >= 0 ? price : null) : price > 0 ? price : null,
    quantity: quantity !== null && quantity > 0 ? quantity : null,
    feesTotal: sumOrNull(csvNumber(get('手数料')), csvNumber(get('消費税'))),
    pnl: close ? csvNumber(get('決済損益')) : null,
    pnlCurrency: 'JPY',
    orderType: 'unknown',
    form: 'fill',
    csv,
  };
}

/** 先物・オプションの約定の履歴（1 行 = 1 約定・決済の行が指す建玉を持つ形） */
export const DERIVATIVES_FILLS: FillCsvFormat = {
  id: 'derivativesFills',
  required: REQUIRED,
  columns: COLUMNS,
  rowOf,
};
