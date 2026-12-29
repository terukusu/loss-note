// オプションの足ごとの気配（#445・設計書 C138・ADR-0041）を読む窓口。取引の詳細だけが使う。画面は値を保存しない。
// - 頼むのは API が印（optionPrices）を付けた取引だけ（open-pnl-view.ts の openPnlStart）。初めの足を読めてから少しとどまって頼む =
//   一覧を次々に開いている間は、費用の付く問い合わせを送らない
// - 失敗は種類だけ（budget = 1 日の上限 / pricesUnread）。自動で頼み直さない
import type { LegQuotes, OptionQuotes } from '../../../core/option-open-pnl';
import type { PricesFailure } from './open-pnl-view';
import { getJson, type RequestFn } from './request';

export const PRICES_DWELL_MS = 450;

/** 時刻の順か（1 時間に 1 つ） */
const isRising = (times: readonly unknown[]): times is number[] =>
  times.every(
    (t, i) => Number.isSafeInteger(t) && (i === 0 || (times[i - 1] as number) < (t as number)),
  );

/** 応答の検査（1 つでも形が違えば null） */
export function parseOptionPrices(json: unknown): OptionQuotes | null {
  const { legs, times } = (json ?? {}) as { legs?: unknown; times?: unknown };
  if (!Array.isArray(legs) || !Array.isArray(times) || !isRising(times)) return null;
  const out: LegQuotes[] = [];
  for (const leg of legs) {
    if (typeof leg?.id !== 'string' || !Array.isArray(leg.points)) return null;
    const points: { time: number; mid: number | null }[] = [];
    for (const p of leg.points) {
      if (p?.mid !== null && !(Number.isFinite(p?.mid) && p.mid > 0)) return null;
      points.push({ time: p.time, mid: p.mid });
    }
    if (!isRising(points.map((x) => x.time))) return null;
    out.push({ id: leg.id, points });
  }
  return { times, legs: out };
}

/** とどまってから読む。止めた（取引が替わった・画面を閉じた）ら null */
export async function readOptionPrices(
  request: RequestFn,
  tradeId: string,
  ctl: AbortController,
  dwell: number = PRICES_DWELL_MS,
): Promise<OptionQuotes | PricesFailure | null> {
  await new Promise((r) => setTimeout(r, dwell));
  if (ctl.signal.aborted) return null;
  // 要求には別の止める口を渡す（時間切れでも要求の側の口が止まるので、共有すると「止めた」と見分けられない）
  const own = new AbortController();
  const stop = () => own.abort();
  ctl.signal.addEventListener('abort', stop, { once: true });
  try {
    const path = `/api/trades/${encodeURIComponent(tradeId)}/option-prices`;
    const res = await request(path, {}, { ctl: own });
    if (res.status === 429) return 'budget';
    return parseOptionPrices(await getJson(res, 200)) ?? 'pricesUnread';
  } catch {
    return ctl.signal.aborted ? null : 'pricesUnread';
  } finally {
    ctl.signal.removeEventListener('abort', stop);
  }
}
