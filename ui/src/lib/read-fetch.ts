// 読み取りの要求を 1 つ送って、結果を種類で返す（#299。まとめて読むとき、反映する前に結果だけを持つため）。DOM なし。
// - 明細: POST /api/statement-reads → 読めた行 / 決まった文言の失敗 / ログイン切れ。AI へ送った応答（200・送り口の 5xx）と
//   時間切れ・通信の失敗の後は onSent（読み取りの準備を立て直す。#99 の続き。1 枚ずつのときと同じ）
// - チャート: POST /api/chart-reads → 読めた結果 / 決まった文言の失敗 / ログイン切れ
// - 約定の履歴（#364）: POST /api/fill-reads → 読めた結果 / 失敗の理由 / ログイン切れ
// - 応答の本文・例外の文字列は持ち出さない（失敗は決まった文言だけ）
import { CANCELLED_REASON } from './batch-runner';
import {
  CHART_READ_MSG,
  CHART_READ_PATH,
  type ChartReadResult,
  chartReadFailureMessage,
  parseChartReadResponse,
} from './chart-read';
import {
  FILL_READ_PATH,
  type FillReadFailure,
  type FillReadResult,
  fillFailureOf,
  parseFillRead,
} from './fill-read';
import type { ImageType } from './image-limits';
import { kindOf, type RequestFn } from './request';
import { parseReadResponse, READ_MSG, type ReadResult, readFailureOf } from './statement-fill';

export interface Upload {
  readonly bytes: Uint8Array;
  readonly contentType: ImageType;
}

export type StatementFetch =
  | { readonly kind: 'ok'; readonly result: ReadResult }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'auth' };

export type ChartFetch =
  | { readonly kind: 'ok'; readonly result: ChartReadResult }
  | { readonly kind: 'failed'; readonly note: string; readonly limited: boolean }
  | { readonly kind: 'auth' };

const STATEMENT_PATH = '/api/statement-reads';

/** 明細の読み取りの応答が AI へ送った後のものか（record-controller.ts の sentToAi と同じ） */
const sentToAi = (status: number) => status === 200 || (status >= 500 && status !== 503);

export async function fetchStatementRead(
  request: RequestFn,
  upload: Upload,
  limit: { readonly ms: number; readonly ctl: AbortController },
  onSent: () => void,
): Promise<StatementFetch> {
  try {
    const res = await request(
      STATEMENT_PATH,
      {
        method: 'POST',
        headers: { 'Content-Type': upload.contentType },
        body: upload.bytes as BodyInit,
      },
      limit,
    );
    if (sentToAi(res.status)) onSent();
    if (res.status !== 200) {
      const kind = readFailureOf(res.status);
      if (kind === 'auth') return { kind: 'auth' };
      return { kind: 'failed', message: READ_MSG[kind] };
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    const result = parseReadResponse(json);
    if (result === null) return { kind: 'failed', message: READ_MSG.failed };
    if (result.kind !== 'statement' || result.rows.length === 0) {
      return { kind: 'failed', message: READ_MSG.notStatement };
    }
    return { kind: 'ok', result };
  } catch (e) {
    if (kindOf(e) === 'auth') return { kind: 'auth' };
    // 時間切れ・通信の失敗は API に届いて先立てを使ったかもしれないので立て直す。利用者がやめた（止めた）ときは呼ばない
    // （1 枚の読み取りがやめたときに世代の確かめで返るのと同じ。#299 のレビュー N3）
    if (kindOf(e) === 'network' && limit.ctl.signal.reason !== CANCELLED_REASON) onSent();
    return { kind: 'failed', message: READ_MSG.failed };
  }
}

export async function fetchChartRead(
  request: RequestFn,
  upload: Upload,
  limit: { readonly ms: number; readonly ctl: AbortController },
): Promise<ChartFetch> {
  try {
    const res = await request(
      CHART_READ_PATH,
      {
        method: 'POST',
        headers: { 'Content-Type': upload.contentType },
        body: upload.bytes as BodyInit,
      },
      limit,
    );
    if (res.status !== 200) {
      return {
        kind: 'failed',
        note: chartReadFailureMessage(res.status),
        limited: readFailureOf(res.status) === 'limited',
      };
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    const result = parseChartReadResponse(json);
    if (result === null) return { kind: 'failed', note: CHART_READ_MSG.failed, limited: false };
    return { kind: 'ok', result };
  } catch (e) {
    if (kindOf(e) === 'auth') return { kind: 'auth' };
    return { kind: 'failed', note: CHART_READ_MSG.failed, limited: false };
  }
}

export type FillFetch =
  | { readonly kind: 'ok'; readonly result: FillReadResult }
  | { readonly kind: 'failed'; readonly reason: Exclude<FillReadFailure, 'skipped' | 'overCap'> }
  | { readonly kind: 'auth' };

export async function fetchFillRead(
  request: RequestFn,
  upload: Upload,
  limit: { readonly ms: number; readonly ctl: AbortController },
): Promise<FillFetch> {
  try {
    const res = await request(
      FILL_READ_PATH,
      {
        method: 'POST',
        headers: { 'Content-Type': upload.contentType },
        body: upload.bytes as BodyInit,
      },
      limit,
    );
    if (res.status !== 200) {
      const reason = fillFailureOf(res.status);
      return reason === 'auth' ? { kind: 'auth' } : { kind: 'failed', reason };
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    const result = parseFillRead(json);
    if (result === null) return { kind: 'failed', reason: 'failed' };
    if (result.kind !== 'fills') return { kind: 'failed', reason: 'notFills' };
    return { kind: 'ok', result };
  } catch (e) {
    if (kindOf(e) === 'auth') return { kind: 'auth' };
    return { kind: 'failed', reason: 'failed' };
  }
}

/** 約定の履歴の読み取りで残りを送らない結果（上限・ログイン切れ） */
export function fatalFill(out: FillFetch): boolean {
  return out.kind === 'auth' || (out.kind === 'failed' && out.reason === 'limited');
}

/** 上限・ログイン切れ（まとめて読むとき、残りを送らない。#299 R5） */
export function fatalRead(out: StatementFetch | ChartFetch): boolean {
  if (out.kind === 'auth') return true;
  if (out.kind !== 'failed') return false;
  return 'limited' in out ? out.limited : out.message === READ_MSG.limited;
}
