// 約定の履歴の読み取りの行（#364）の例を組む道具。値はすべて架空（銘柄 先物A・先物B・先物Z、2026-12-01 の日本時間）。
// - fill = 画面の行（FillRow。buildImport に直接渡す）/ fillJson = API の応答の行（偽の API の台本）
// - 約定の書き方: 新規買 = L・決済売 = L・新規売 = S・決済買 = S（API が直した建玉の向き）
import type { InstrumentRecord } from '../../../core/record';
import type { FillRow } from '../../../ui/src/lib/fill-read';
import type { ReadScript } from './fake-api';

export type FillKind = 'openBuy' | 'openSell' | 'closeSell' | 'closeBuy' | 'buy';

export interface FillSpec {
  readonly kind: FillKind;
  /** 「10:00」（2026-12-01。zone の時間帯の壁の時計） */
  readonly at: string;
  readonly price: number | null;
  readonly qty: number;
  readonly symbol?: string;
  readonly fee?: number | null;
  readonly pnl?: number | null;
  readonly orderType?: FillRow['orderType'];
  readonly form?: FillRow['form'];
  /** 書かれた時間帯（既定 JST。unknown = 時間帯が読めない） */
  readonly zone?: 'JST' | 'GMT' | 'unknown';
  readonly pnlCurrency?: string;
  readonly day?: number;
}

const HOUR = 3_600_000;
const offsetOf = (zone: 'JST' | 'GMT' | 'unknown') => (zone === 'GMT' ? 0 : 9 * HOUR);

/** 2026-12-<day> の時刻（日本時間の壁の時計 → epoch ms） */
export function jstAt(at: string, day = 1): number {
  const [h, m] = at.split(':').map(Number);
  return Date.UTC(2026, 11, day, h ?? 0, m ?? 0) - 9 * HOUR;
}

function sideOf(kind: FillKind): FillRow['side'] {
  if (kind === 'openBuy' || kind === 'closeSell') return 'L';
  if (kind === 'openSell' || kind === 'closeBuy') return 'S';
  return null;
}

function actionOf(kind: FillKind): FillRow['action'] {
  if (kind === 'openBuy' || kind === 'openSell') return 'open';
  if (kind === 'closeBuy' || kind === 'closeSell') return 'close';
  return null;
}

export function fill(s: FillSpec): FillRow {
  const zone = s.zone ?? 'JST';
  const day = s.day ?? 1;
  const written = `2026-12-${String(day).padStart(2, '0')}T${s.at}`;
  const [h, m] = s.at.split(':').map(Number);
  const epoch = Date.UTC(2026, 11, day, h ?? 0, m ?? 0) - offsetOf(zone);
  return {
    symbol: s.symbol ?? '先物A',
    action: actionOf(s.kind),
    side: sideOf(s.kind),
    time: {
      written,
      timeZone: zone,
      jst: null,
      epochMs: zone === 'unknown' ? null : epoch,
    },
    price: s.price,
    quantity: s.qty,
    feesTotal: s.fee ?? null,
    pnl: s.pnl ?? null,
    pnlCurrency: s.pnlCurrency ?? 'JPY',
    orderType: s.orderType ?? 'market',
    form: s.form ?? 'fill',
  };
}

/** API の応答の行（12 の鍵） */
export function fillJson(s: FillSpec): Record<string, unknown> {
  const r = fill(s);
  return {
    symbol: r.symbol,
    action: r.action,
    side: r.side,
    time: r.time,
    price: r.price,
    quantity: r.quantity,
    fees: r.feesTotal === null ? [] : [r.feesTotal],
    feesTotal: r.feesTotal,
    pnl: r.pnl,
    pnlCurrency: r.pnlCurrency,
    orderType: r.orderType,
    form: r.form,
  };
}

/** 読み取りの台本（1 枚） */
export function fillsRead(specs: readonly FillSpec[], truncated = false): ReadScript {
  return { status: 200, body: { kind: 'fills', truncated, rows: specs.map(fillJson) } };
}

function inst(id: string, name: string): InstrumentRecord {
  return {
    id,
    name,
    underlyingKind: 'index',
    productForm: 'future',
    priceCurrency: 'JPY',
    multiplier: 1,
    quantityStep: 0.1,
    createdAt: 1,
    updatedAt: 1,
  };
}

export const FUT_A = inst('i-a', '先物A');
export const FUT_B = inst('i-b', '先物B');
export const FILL_INSTRUMENTS: readonly InstrumentRecord[] = [FUT_A, FUT_B];

/** 例の行（Issue #364 の例の表。架空） */
export const E1: readonly FillSpec[] = [
  { kind: 'openBuy', at: '10:00', price: 100, qty: 100 },
  { kind: 'closeSell', at: '11:00', price: 99.5, qty: 100, pnl: -50 },
];
export const E2: readonly FillSpec[] = [
  { kind: 'openSell', at: '09:00', price: 200, qty: 10, symbol: '先物B' },
  { kind: 'closeBuy', at: '09:40', price: 197, qty: 10, pnl: 30, symbol: '先物B' },
];
export const E3: readonly FillSpec[] = [
  { kind: 'openBuy', at: '09:00', price: 100, qty: 3 },
  { kind: 'closeSell', at: '10:00', price: 102, qty: 1, pnl: 2 },
  { kind: 'closeSell', at: '11:00', price: 99, qty: 2, pnl: -2 },
];
