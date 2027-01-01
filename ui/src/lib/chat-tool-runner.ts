// AI チャットの読むだけの道具を画面で実行する薄い層（#305）。DOM を持たない。端末に保存しない。
// - 読むのは今の API の GET だけ（範囲の一覧 /api/trades?exitFrom&exitTo・1 件 /api/trades/<ID>・銘柄 /api/instruments・
//   両建てのメンバーの 1 件はまとまりの一覧とメンバーの取引 = group-controller.ts の loadGroupOf。#305 のレビュー B1）。
//   書く入口は呼ばない（EPIC の終了条件 6。#307）。本人の取引だけ（API が守る。ほかの利用者の ID は 404 = not_found）
// - 結果は chat-tools.ts の純関数で組み立てる（振り返り・取引の詳細の画面と同じ数）。読めなければ決まった誤り（unavailable）
// - 1 回の発言の間は、同じ範囲・銘柄の読みを使い回す（begin で捨てる。道具の往復ごとに同じ範囲を読み直さない）
import type { InstrumentRecord, StoredTrade } from '../../../core/record';
import type { StoredPositionGroup } from '../../../core/review-group';
import {
  compareRangesOf,
  type ExitRangeOf,
  errorText,
  findTradesResult,
  parseToolCall,
  type RangeData,
  rangeOf,
  refsOf,
  resultText,
  reviewBreakdownResult,
  reviewCompareResult,
  reviewPeriodResult,
  type ToolCall,
  type TradeRef,
  tradeDetailResult,
} from './chat-tools';
import { loadGroupOf } from './group-controller';
import { type ApiFn, createRequest, Failed, getJson, REQUEST_TIMEOUT_MS } from './request';
import { rangePath } from './review-controller';
import { positionGroupIdOf } from './review-units';

export interface ToolOutcome {
  /** tool_result の content（JSON） */
  readonly content: string;
  readonly isError: boolean;
  /** 結果に出た取引（札の中身） */
  readonly refs: readonly TradeRef[];
}

export interface ToolRunnerDeps {
  readonly api: ApiFn;
  readonly now: () => number;
  /** 消した印の取引（一覧・振り返りと同じく外す。無ければ空） */
  readonly hidden?: () => ReadonlySet<string>;
  readonly timeoutMs?: number;
}

export interface ToolRunner {
  /** 新しい発言の始まり: 読みの使い回しを捨てる */
  begin(): void;
  run(name: string, input: unknown): Promise<ToolOutcome>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export function createToolRunner(deps: ToolRunnerDeps): ToolRunner {
  const request = createRequest(deps.api, deps.timeoutMs ?? REQUEST_TIMEOUT_MS);
  let ranges = new Map<string, Promise<RangeData>>();
  let instruments: Promise<readonly InstrumentRecord[]> | null = null;

  const readInstruments = () => {
    instruments ??= request('/api/instruments')
      .then((r) => getJson<{ items?: unknown }>(r, 200))
      .then((b) => {
        if (!Array.isArray(b?.items)) throw new Failed('other');
        return b.items as InstrumentRecord[];
      });
    instruments.catch(() => {
      instruments = null;
    });
    return instruments;
  };

  const readRange = (range: ExitRangeOf) => {
    const key = `${range.from}-${range.to}`;
    let p = ranges.get(key);
    if (!p) {
      const mine = request(rangePath(range))
        .then((r) =>
          getJson<{
            items?: unknown;
            truncated?: unknown;
            positionGroups?: unknown;
            groupMembers?: unknown;
          }>(r, 200),
        )
        .then((b) => {
          if (!Array.isArray(b?.items)) throw new Failed('other');
          const groups = Array.isArray(b.positionGroups)
            ? (b.positionGroups as StoredPositionGroup[]).filter(
                (g) => isObj(g) && typeof g.id === 'string' && Array.isArray(g.members),
              )
            : [];
          return {
            trades: b.items as StoredTrade[],
            truncated: b.truncated === true,
            groups,
            groupMembers: Array.isArray(b.groupMembers) ? (b.groupMembers as StoredTrade[]) : [],
          };
        });
      mine.catch(() => ranges.delete(key));
      ranges.set(key, mine);
      p = mine;
    }
    return p;
  };

  const exec = async (call: ToolCall): Promise<ToolOutcome> => {
    const hidden = deps.hidden?.() ?? new Set<string>();
    if (call.name === 'trade_detail') {
      const id = call.input.trade_id;
      if (hidden.has(id)) return fail('not_found');
      const res = await request(`/api/trades/${encodeURIComponent(id)}`);
      if (res.status === 404) return fail('not_found');
      const trade = await getJson<StoredTrade>(res, 200);
      if (!isObj(trade) || !isObj((trade as { record?: unknown }).record))
        throw new Failed('other');
      // 両建てのメンバーは取引の詳細と同じくまとまりを読む（ok ならまとまりの判定・R。読めなければ unavailable。B1）
      const group =
        positionGroupIdOf(trade) === undefined ? null : await loadGroupOf(request, trade);
      const result = tradeDetailResult(trade, await readInstruments(), group?.state ?? null);
      return ok(call.name, result);
    }
    if (call.name === 'review_compare') {
      const ranges = compareRangesOf(call.input, deps.now());
      if (ranges === null) return fail('bad_period');
      const [after, before, instruments] = await Promise.all([
        readRange(ranges.after),
        readRange(ranges.before),
        readInstruments(),
      ]);
      return ok(
        call.name,
        reviewCompareResult(call.input, ranges, { after, before }, { instruments, hidden }),
      );
    }
    const range = rangeOf(call.input, deps.now());
    if (range === null) return fail('bad_period');
    const [data, inst] = await Promise.all([readRange(range), readInstruments()]);
    const env = { instruments: inst, hidden };
    const result =
      call.name === 'review_period'
        ? reviewPeriodResult(call.input, range, data, env)
        : call.name === 'review_breakdown'
          ? reviewBreakdownResult(call.input, range, data, env)
          : findTradesResult(call.input, range, data, env);
    return ok(call.name, result);
  };

  return {
    begin() {
      ranges = new Map();
      instruments = null;
    },
    async run(name, input) {
      const call = parseToolCall(name, input);
      if (call === null) return fail('bad_input');
      try {
        return await exec(call);
      } catch {
        return fail('unavailable');
      }
    },
  };
}

function ok(name: string, result: object): ToolOutcome {
  const content = resultText(result);
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(content);
  } catch {
    parsed = null;
  }
  const isError = isObj(parsed) && 'error' in parsed;
  return { content, isError, refs: isError ? [] : refsOf(name, parsed) };
}

function fail(e: Parameters<typeof errorText>[0]): ToolOutcome {
  return { content: errorText(e), isError: true, refs: [] };
}
