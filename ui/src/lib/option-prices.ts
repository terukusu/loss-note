// オプションの足ごとの気配（#445・設計書 C138・ADR-0041）を読む窓口。取引の詳細だけが使う。画面は値を保存しない。
// - 頼むのは API が印（optionPrices）を付けた取引だけ（open-pnl-view.ts の openPnlStart）。初めの足を読めてから少しとどまって頼む =
//   一覧を次々に開いている間は、費用の付く問い合わせを送らない
// - 失敗は種類だけ（budget = 1 日の上限 / pricesUnread）。自動で頼み直さない
import type { LegQuotes } from '../../../core/option-open-pnl';
import type { PricesFailure } from './open-pnl-view';
import { getJson, type RequestFn } from './request';

export const PRICES_DWELL_MS = 450;

const isTime = (v: unknown): v is number => Number.isSafeInteger(v);

/** 応答の検査（1 つでも形が違えば null） */
export function parseOptionPrices(json: unknown): readonly LegQuotes[] | null {
  const legs = (json as { legs?: unknown } | null)?.legs;
  if (!Array.isArray(legs)) return null;
  const out: LegQuotes[] = [];
  for (const leg of legs) {
    if (typeof leg?.id !== 'string' || !Array.isArray(leg.points)) return null;
    const points: { time: number; mid: number }[] = [];
    for (const p of leg.points) {
      const prev = points[points.length - 1];
      if (!isTime(p?.time) || !Number.isFinite(p.mid) || p.mid <= 0) return null;
      if (prev && prev.time >= p.time) return null;
      points.push({ time: p.time, mid: p.mid });
    }
    out.push({ id: leg.id, points });
  }
  return out;
}

/** とどまってから読む。止めた（取引が替わった・画面を閉じた）ら null */
export async function readOptionPrices(
  request: RequestFn,
  tradeId: string,
  ctl: AbortController,
  dwell: number = PRICES_DWELL_MS,
): Promise<readonly LegQuotes[] | PricesFailure | null> {
  await new Promise((r) => setTimeout(r, dwell));
  if (ctl.signal.aborted) return null;
  try {
    const path = `/api/trades/${encodeURIComponent(tradeId)}/option-prices`;
    const res = await request(path, {}, { ctl });
    if (res.status === 429) return 'budget';
    return parseOptionPrices(await getJson(res, 200)) ?? 'pricesUnread';
  } catch {
    return ctl.signal.aborted ? null : 'pricesUnread';
  }
}
