// 振り返り待ち（#363・C104・ADR-0032）の取引の、答えに依らない事実だけから出す値（#369・C105）。副作用なし。
// 振り返り待ちは判定しない（evaluateTrade に渡さない）。ここで出すのは、本人の答え（LC・「最大損失まで」・LC での損失の見込み・
// LC を入る前に決めていたか・LC を動かしたか・時間足を変えたか）を使わない値だけ:
// - 損益（口座の通貨。pnl.ts の pnlYen と同じ式 = 明細の損益があればそれ、無ければ価格と数量（と為替）から。足を持つ取引は
//   明細の損益 + 満期で消えた足）。答えのある取引では summarize の損益と同じ値（埋めた後も同じ値）
// - 足を持つ取引の向き（option.ts の positionDirection = エントリー時の Δ・ベガ、出なければ満期の損益の目線 → 保存した L / S。
//   答えの LC の目線は使わない）
// 振り返り待ちの足を持つ取引は向き・建てたとき / 決済したときの原資産の価格を持たないことがある（#377・C108）。損益（足を持つ取引の
// 式は原資産の価格を使わない）はそのまま出し、向きは無しにする
import { type PositionDirection, positionDirection } from './option';
import { moneyPerMove, netPnlYen, pnlYen } from './pnl';
import {
  isPendingReview,
  type StoredRecord,
  type TradeRecord,
  type TradeSnapshot,
  toTradeInput,
} from './record';
import type { TradeInput } from './trade';

interface Stored {
  readonly record: StoredRecord;
  readonly snapshot: TradeSnapshot;
}

/**
 * 事実の欄だけの計算の入力（export しない・evaluateTrade に渡さない）。答えの欄は中立の値（LC なし・「最大損失まで」なし・
 * 見込みなし・決めていない・動かしていない・変えていない）にし、損益と向きの式が答えを読まないようにする
 */
function factInputOf(stored: Stored): TradeInput {
  const r = stored.record;
  const facts: TradeRecord = isPendingReview(r)
    ? (() => {
        const { pendingReview: _p, ...rest } = r;
        return {
          ...rest,
          lcDecidedBeforeEntry: false,
          lcMove: { kind: 'none' },
          timeframeChange: 'none',
        } as TradeRecord;
      })()
    : (() => {
        const {
          lc: _lc,
          riskPlan: _rp,
          lcLossPlanYen: _lp,
          brokenCondition: _bc,
          pendingReview: _p,
          ...rest
        } = r;
        return {
          ...rest,
          entries: r.entries.map(({ lc: _e, ...e }) => e) as unknown as TradeRecord['entries'],
          lcDecidedBeforeEntry: false,
          lcMove: { kind: 'none' },
          timeframeChange: 'none',
        } as TradeRecord;
      })();
  return toTradeInput({ record: facts, snapshot: stored.snapshot });
}

/** 損益（口座の通貨・丸めない）。為替が要るのに無ければ無し（答えのある取引と同じ規則） */
export function factPnlYen(stored: Stored): number | undefined {
  return pnlYen(factInputOf(stored));
}

/** 手数料を除いた損益（口座の通貨・丸めない。保有中の含み損益の決済の値。#445） */
export function factNetYen(stored: Stored): number | undefined {
  return netPnlYen(factInputOf(stored));
}

/** 値動き（価格 × 数量）1 あたりの口座の通貨の金額（振り返り待ちの保有中の含み損益。#445） */
export function factMoneyPerMove(stored: Stored): number | undefined {
  return moneyPerMove(factInputOf(stored));
}

/**
 * 足を持つ取引の向き（足が無ければ無し）。答えの LC の目線を使わない。建てたときの原資産の価格が無い振り返り待ち（#377・C108）は
 * Δ・ベガも満期の損益の比べ方も出せないので無し。保存した向きに戻る取引で向きが無ければ無し
 */
export function factDirection(stored: Stored): PositionDirection | undefined {
  const r = stored.record;
  if (r.legs === undefined || r.entries[0].price === undefined) return undefined;
  const d = positionDirection(factInputOf(stored));
  if (d?.kind === 'view' && d.source === 'chosen' && r.side === undefined) return undefined;
  return d;
}
