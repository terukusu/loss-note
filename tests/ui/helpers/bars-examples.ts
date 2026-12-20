// #386 の例の表（足 b1〜b6・D1〜D6・M1〜M4・P1〜P10・S1・K1〜K2）の足と振り返り待ち、#387 の例の表（V1〜V7・E1〜E9）の答えのある
// 取引。値はすべて架空（実際の記録・足を写さない）。
// 足は 5 分足・記号 EXAMPLE:IDX1!・出どころ TradingView。時刻は端末の時間帯の 2026-01-15 の 09:00 から（vitest は TZ を固定していない
// ので、new Date(年, 月, 日, 時, 分) の地方時で作る。表示も端末の時間帯）
import type {
  AnsweredTrade,
  BarsSummary,
  InstrumentRecord,
  StoredTrade,
  TradeRecord,
} from '../../../core/record';
import type { LcMove } from '../../../core/trade';
import type { Bar } from '../../../ui/src/lib/bars-chart';
import { pendingOf, SNAP_1M, stored, US30 } from './trade-examples';

/** 2026-01-15 の hh:mm（端末の時間帯） */
export const at = (h: number, m: number) => new Date(2026, 0, 15, h, m).getTime();

const bar = (
  h: number,
  m: number,
  open: number,
  high: number,
  low: number,
  close: number,
): Bar => ({
  time: at(h, m),
  open,
  high,
  low,
  close,
});

/** b1〜b6（本文の例の表） */
export const B: readonly Bar[] = [
  bar(9, 0, 100.0, 100.4, 99.8, 100.2),
  bar(9, 5, 100.2, 100.6, 100.0, 100.5),
  bar(9, 10, 100.5, 100.9, 100.3, 100.7),
  bar(9, 15, 100.7, 101.2, 100.6, 101.0),
  bar(9, 20, 101.0, 101.1, 100.1, 100.2),
  bar(9, 25, 100.2, 100.3, 99.5, 99.6),
];

/** 読み出しの応答（本物の bars.bars_response の形。volume は付けない） */
export const BARS_DOC = {
  timeframe: '5m',
  symbol: 'EXAMPLE:IDX1!',
  source: 'TradingView',
  bars: B.map((b) => ({ ...b })),
} as const;

/** 取引の要約（本物の bars.summary_of の形） */
export const BARS_SUMMARY: BarsSummary = {
  timeframe: '5m',
  count: 6,
  firstTime: at(9, 0),
  lastTime: at(9, 25),
};

/** 価格の通貨が口座と同じ（円）の US30 */
const SNAP_JPY = { ...SNAP_1M, instrument: { ...SNAP_1M.instrument, priceCurrency: 'JPY' } };

const exit = (time: number, price: number) => ({
  time,
  price,
  orderType: 'unknown' as const,
  reason: 'other' as const,
  gapSlip: 'unanswered' as const,
});

/**
 * 足のない取引（足を持たない）の振り返り待ち。既定は M1: L・イン 100.6（09:12）・決済 100.3（09:22）・数量 1・要約あり
 */
export function plainPending(
  id: string,
  over: {
    readonly side?: 'L' | 'S';
    readonly entries?: readonly { price: number; quantity: number; time?: number }[];
    readonly exit?: { readonly time: number; readonly price: number };
    readonly summary?: BarsSummary | null;
  } = {},
): StoredTrade {
  const x = over.exit ?? { time: at(9, 22), price: 100.3 };
  const t = pendingOf(
    stored(
      id,
      {
        side: over.side ?? 'L',
        statementPnlYen: undefined,
        entries: (over.entries ?? [
          { price: 100.6, quantity: 1, time: at(9, 12) },
        ]) as unknown as TradeRecord['entries'],
        exit: exit(x.time, x.price),
      },
      { snapshot: SNAP_JPY },
    ),
  );
  const summary = over.summary === undefined ? BARS_SUMMARY : over.summary;
  return summary === null ? t : { ...t, bars: summary };
}

/** 架空のオプションの銘柄（乗数 1,000・円建て。#377 の例と同じ形） */
export const OPT_K: InstrumentRecord = {
  ...US30,
  id: 'inst-qrv',
  name: '架空指数QRVオプション',
  underlying: 'QRV',
  productForm: 'option',
  priceCurrency: 'JPY',
  multiplier: 1000,
};

/**
 * 足を持つ取引・原資産の価格なし（C108）の振り返り待ち（M2・P5・P6・P8）: P 36,000 売り 2 枚 120 → 50・P 35,000 買い 2 枚 60 → 20、
 * 明細の損益 +58,000・手数料 2,000。エントリー 09:12・決済 09:22・要約あり
 */
export function optionPending(id: string): StoredTrade {
  const openAt = at(9, 12);
  const exitAt = at(9, 22);
  return {
    id,
    schemaVersion: 3,
    createdAt: 1,
    updatedAt: 1,
    snapshot: {
      instrument: {
        multiplier: 1000,
        quantityStep: 1,
        priceCurrency: 'JPY',
        underlyingKind: 'index',
        productForm: 'option',
      },
      capitalYen: 1_000_000,
      riskTolerancePct: 1,
      accountCurrency: 'JPY',
    },
    record: {
      status: 'closed',
      source: 'statement',
      pendingReview: true,
      instrumentId: OPT_K.id,
      lcBasis: 'chart',
      stopOrderPlaced: 'unanswered',
      entries: [{ quantity: 1, time: openAt }],
      exit: { time: exitAt, orderType: 'limit', reason: 'other', gapSlip: 'unanswered' },
      statementPnlYen: 58_000,
      fees: [{ amountYen: 2_000 }],
      legs: [
        {
          id: 'l1',
          optionType: 'P',
          contractMonth: '2027-01',
          strike: 36_000,
          side: 'sell',
          quantity: 2,
          entry: { price: 120, time: openAt },
          exit: { price: 50, time: exitAt, kind: 'closed' },
        },
        {
          id: 'l2',
          optionType: 'P',
          contractMonth: '2027-01',
          strike: 35_000,
          side: 'buy',
          quantity: 2,
          entry: { price: 60, time: openAt },
          exit: { price: 20, time: exitAt, kind: 'closed' },
        },
      ],
    } as unknown as StoredTrade['record'],
    bars: BARS_SUMMARY,
  };
}

/**
 * 答えのある足を持たない取引（#387 の V1・E1）: 既定は L・イン 100.6（09:12）・決済 100.3（09:22）・LC 100.0・数量 1・円建て・
 * 要約あり。lc = null は「LC なし」（lc の鍵なし・入る前に決めていない）
 */
export function answeredPlain(
  id: string,
  over: {
    readonly side?: 'L' | 'S';
    readonly lc?: number | null;
    readonly lcMove?: LcMove;
    readonly entries?: readonly { price: number; quantity: number; time?: number }[];
    readonly summary?: BarsSummary | null;
  } = {},
): AnsweredTrade {
  const lc = over.lc === undefined ? 100.0 : over.lc;
  const t = stored(
    id,
    {
      side: over.side ?? 'L',
      statementPnlYen: undefined,
      lc: lc === null ? undefined : lc,
      lcDecidedBeforeEntry: lc !== null,
      lcMove: over.lcMove ?? { kind: 'none' },
      entries: (over.entries ?? [
        { price: 100.6, quantity: 1, time: at(9, 12) },
      ]) as unknown as TradeRecord['entries'],
      exit: exit(at(9, 22), 100.3),
    },
    { snapshot: SNAP_JPY },
  );
  const summary = over.summary === undefined ? BARS_SUMMARY : over.summary;
  return summary === null ? t : { ...t, bars: summary };
}

/**
 * 答えのある足を持つ取引（#387 の V6・E6）: optionPending と同じ足・イン（原資産）100.4（09:12）・決済（原資産）100.3（09:22）・
 * 向き L・「最大損失まで」（LC の価格なし）・要約あり
 */
export function optionAnswered(id: string): AnsweredTrade {
  const p = optionPending(id);
  const {
    pendingReview: _p,
    entries,
    exit: x,
    ...rest
  } = p.record as unknown as Record<string, unknown> & {
    readonly entries: readonly { readonly quantity: number; readonly time?: number }[];
    readonly exit: Record<string, unknown>;
  };
  return {
    ...p,
    schemaVersion: 2,
    record: {
      ...rest,
      side: 'L',
      riskPlan: 'maxLoss',
      lcDecidedBeforeEntry: true,
      lcMove: { kind: 'none' },
      timeframeChange: 'none',
      entries: entries.map((e) => ({ ...e, price: 100.4 })),
      exit: { ...x, price: 100.3 },
    } as unknown as TradeRecord,
  } as AnsweredTrade;
}
