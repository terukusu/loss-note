// 約定の履歴の読み取りの応答（POST /api/fill-reads。#364・ADR-0033）の検査と失敗の文言。純関数。DOM・通信なし。
// - 応答の形は画面の側でも確かめる（行は 12 の鍵だけを写し、型違い・範囲の外の欄は null。kind・行の数が外れたら null）
// - 失敗は決まった文言だけ（応答の本文・例外の文字列を持たない）
// - オプションの約定の行（form = option）は option（原資産の名前・限月・P / C・行使価格。#377・設計書 C109）を写し、価格
//   （プレミアム）は 0 を受ける。オプションでない行は option を持たない（#364 の形のまま）
import type { Side } from '../../../core/trade';
import { currencyOf } from './statement-account';
import { type ReadTime, readFailureOf } from './statement-fill';

export const FILL_READ_PATH = '/api/fill-reads';
/** 1 枚の行の上限（API の fill_history.MAX_ROWS と同じ） */
export const FILL_MAX_ROWS = 30;

const NAME_MAX = 40;
const MAX_ABS = 1e12;
const MAX_TIME_MS = 4_102_444_800_000;
const WRITTEN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const ORDER_TYPES = ['stop', 'market', 'limit', 'unknown'] as const;
const FORMS = ['fill', 'option', 'roundTrip'] as const;

export type FillOrderType = (typeof ORDER_TYPES)[number];
/** fill = 1 つの約定 / option = オプションの約定 / roundTrip = 1 行に建てと決済の両方（決済明細の形） */
export type FillForm = (typeof FORMS)[number];

/**
 * オプションの約定の行の欄（#377。API の fill_history._option の形）。型違い・範囲の外の欄は null。限月は「YYYY-MM」で、
 * 年を約定の日から補ったら expiryYearInferred
 */
export interface FillOption {
  readonly underlying: string | null;
  readonly expiry: string | null;
  readonly expiryYearInferred: boolean;
  readonly putCall: 'put' | 'call' | null;
  readonly strike: number | null;
}

/** 応答の 1 行（約定 1 つ） */
export interface FillRow {
  readonly symbol: string | null;
  readonly action: 'open' | 'close' | null;
  /** 建玉の向き（新規買 = L・新規売 = S・決済売 = L・決済買 = S。API が直した値） */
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
}

export interface FillReadResult {
  readonly kind: 'fills' | 'notFills';
  /** 31 行以上写っていて、上から 30 行だけを読んだ */
  readonly truncated: boolean;
  readonly rows: readonly FillRow[];
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

const finite = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_ABS ? v : null;

const positive = (v: unknown): number | null => {
  const n = finite(v);
  return n !== null && n > 0 ? n : null;
};

function hasBadChar(s: string): boolean {
  for (const ch of s) {
    if (ch === '‍') continue;
    if (/[\p{Cc}\p{Cf}]/u.test(ch)) return true;
    const c = ch.charCodeAt(0);
    if (ch.length === 1 && c >= 0xd800 && c <= 0xdfff) return true;
  }
  return false;
}

function symbolOf(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (s === '' || [...s].length > NAME_MAX || hasBadChar(s)) return null;
  return s;
}

function timeOf(v: unknown): ReadTime | null {
  if (!isObj(v)) return null;
  const { written, timeZone, jst, epochMs } = v;
  if (typeof written !== 'string' || !WRITTEN.test(written)) return null;
  let ms: number | null = null;
  if (epochMs !== null && epochMs !== undefined) {
    if (
      typeof epochMs !== 'number' ||
      !Number.isInteger(epochMs) ||
      epochMs < 0 ||
      epochMs >= MAX_TIME_MS
    ) {
      return null;
    }
    ms = epochMs;
  }
  return {
    written,
    timeZone: typeof timeZone === 'string' ? timeZone : 'unknown',
    jst: typeof jst === 'string' && WRITTEN.test(jst) ? jst : null,
    epochMs: ms,
  };
}

const nonNegative = (v: unknown): number | null => {
  const n = finite(v);
  return n !== null && n >= 0 ? n : null;
};

const EXPIRY = /^(\d{4})-(\d{2})$/;

function expiryOf(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = EXPIRY.exec(v);
  if (!m) return null;
  const mo = Number(m[2]);
  return mo >= 1 && mo <= 12 ? v : null;
}

/** 応答の option → FillOption（オブジェクトでなければすべて null = 組めないオプションの行） */
function optionOf(v: unknown): FillOption {
  const o = isObj(v) ? v : {};
  const expiry = expiryOf(o.expiry);
  return {
    underlying: symbolOf(o.underlying),
    expiry,
    // 年を補った印は限月が読めたときだけ
    expiryYearInferred: expiry !== null && o.expiryYearInferred === true,
    putCall: o.putCall === 'put' || o.putCall === 'call' ? o.putCall : null,
    strike: positive(o.strike),
  };
}

function rowOf(v: unknown): FillRow | null {
  if (!isObj(v)) return null;
  const form = FORMS.find((f) => f === v.form) ?? 'fill';
  const option = form === 'option';
  return {
    symbol: symbolOf(v.symbol),
    action: v.action === 'open' || v.action === 'close' ? v.action : null,
    side: v.side === 'L' || v.side === 'S' ? v.side : null,
    time: timeOf(v.time),
    // オプションの行の価格（プレミアム）は 0 以上（足の建値・決済値。設計書 4.7）
    price: option ? nonNegative(v.price) : positive(v.price),
    quantity: positive(v.quantity),
    feesTotal: finite(v.feesTotal),
    pnl: finite(v.pnl),
    pnlCurrency: currencyOf(v.pnlCurrency),
    orderType: ORDER_TYPES.find((o) => o === v.orderType) ?? 'unknown',
    form,
    ...(option ? { option: optionOf(v.option) } : {}),
  };
}

/** 応答の本文 → 読み取りの結果。kind が fills / notFills で rows が 0〜30 の配列のときだけ。ほかは null */
export function parseFillRead(json: unknown): FillReadResult | null {
  if (!isObj(json)) return null;
  if (json.kind !== 'fills' && json.kind !== 'notFills') return null;
  if (!Array.isArray(json.rows) || json.rows.length > FILL_MAX_ROWS) return null;
  const rows: FillRow[] = [];
  for (const r of json.rows) {
    const row = rowOf(r);
    if (row === null) return null;
    rows.push(row);
  }
  return { kind: json.kind, truncated: json.truncated === true, rows };
}

/** 読めなかった画像の理由（画面の段「読めなかった画像」に理由ごとの枚数で出す） */
export type FillReadFailure =
  | 'notFills'
  | 'notImage'
  | 'rejected'
  | 'unavailable'
  | 'limited'
  | 'failed'
  | 'skipped'
  | 'overCap';

/** 応答の状態 → 失敗の理由（401 は呼ぶ側がログインの切れとして扱う） */
export function fillFailureOf(
  status: number,
): 'rejected' | 'unavailable' | 'limited' | 'failed' | 'auth' {
  const k = readFailureOf(status);
  if (k === 'auth') return 'auth';
  if (k === 'rejected') return 'rejected';
  if (k === 'unavailable') return 'unavailable';
  if (k === 'limited') return 'limited';
  return 'failed';
}
