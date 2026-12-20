// 日付だけの時刻（Issue #393・設計書 C115）の取引を、日付だけを知らない今の画面の純関数が受けても壊れないこと（PR-A）。
// 見え方（「11/02 → 11/05」の日付だけ）は後の PR で直す。ここでは落ちない・判定と損益が時刻つきの同じ値の取引と同じことだけを
// 確かめる（判定・R・集計は時刻を使わない = R3）。本文は共有の合成の fixture `tests/fixtures/records/date-only.json`
import { describe, expect, it } from 'vitest';
import { evaluateTrade } from '../../core/evaluate';
import { factPnlYen } from '../../core/pending-facts';
import type {
  InstrumentBody,
  InstrumentRecord,
  PendingTradeRecord,
  StoredTrade,
  TradeRecord,
  TradeSnapshot,
} from '../../core/record';
import { toTradeInput } from '../../core/record';
import { pendingFacts } from '../../ui/src/lib/detail-view';
import { draftFromPending, draftFromStored, editContext } from '../../ui/src/lib/edit-form';
import { recordFields, sortTrades, tradeRow } from '../../ui/src/lib/trade-view';

const node = (
  globalThis as unknown as {
    process: {
      getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, enc: 'utf8'): string };
    };
  }
).process;
const FIXTURE = JSON.parse(
  node
    .getBuiltinModule('node:fs')
    .readFileSync(new URL('../fixtures/records/date-only.json', import.meta.url), 'utf8'),
) as {
  readonly instrument: InstrumentBody;
  readonly pending: PendingTradeRecord;
  readonly answered: TradeRecord;
};

const IID = 'instX';
const X: InstrumentRecord = {
  id: IID,
  name: FIXTURE.instrument.name,
  underlyingKind: 'stock',
  productForm: 'spotCfd',
  priceCurrency: 'JPY',
  multiplier: 1,
  quantityStep: 1,
  createdAt: 1,
  updatedAt: 1,
} as InstrumentRecord;
const SNAP: TradeSnapshot = {
  instrument: {
    multiplier: 1,
    quantityStep: 1,
    priceCurrency: 'JPY',
    underlyingKind: 'stock',
    productForm: 'spotCfd',
  },
  capitalYen: 1_000_000,
  riskTolerancePct: 1,
  accountCurrency: 'JPY',
};

function storedOf<R extends TradeRecord | PendingTradeRecord>(
  id: string,
  record: R,
): StoredTrade<R> {
  return {
    id,
    schemaVersion: record.pendingReview === true ? 3 : 1,
    createdAt: 1_800_000_000_000,
    updatedAt: 1_800_000_000_000,
    snapshot: SNAP,
    record: { ...record, instrumentId: IID },
  };
}

const pending = storedOf('p1', FIXTURE.pending);
const answered = storedOf('a1', FIXTURE.answered);
/** 答えのある取引と同じ値で、エントリー・決済に本物の時刻を持つ取引（日本時間 11/02 10:15・11/05 14:00） */
const timedAnswered = storedOf('a2', {
  ...FIXTURE.answered,
  entries: [{ time: Date.UTC(2026, 10, 2, 1, 15), price: 1000, quantity: 100 }],
  exit: (({ dateOnly: _d, ...x }) => ({ ...x, time: Date.UTC(2026, 10, 5, 5) }))(
    FIXTURE.answered.exit,
  ),
});

describe('日付だけの取引を今の画面の純関数が受ける（PR-A）', () => {
  it('一覧の行・すべての欄・並び・振り返り待ちの事実が落ちない', () => {
    for (const t of [pending, answered]) {
      expect(() => tradeRow(t, [X])).not.toThrow();
      expect(() => recordFields(t, X.name)).not.toThrow();
    }
    expect(() => pendingFacts(pending)).not.toThrow();
    expect(sortTrades([pending, answered, timedAnswered]).map((t) => t.id)).toHaveLength(3);
  });

  it('答えの画面・編集の画面の下書きが作れる', () => {
    expect(() => draftFromPending(pending, [X])).not.toThrow();
    expect(() => draftFromStored(answered, [X])).not.toThrow();
    expect(() => editContext(pending, [X])).not.toThrow();
    expect(() => editContext(answered, [X])).not.toThrow();
  });

  it('判定・R・損益は時刻つきの同じ値の取引と同じ（判定は時刻を使わない）', () => {
    const a = evaluateTrade(toTradeInput(answered));
    const b = evaluateTrade(toTradeInput(timedAnswered));
    expect(a.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.judgment).toEqual(b.judgment);
    expect(a.r).toBe(b.r);
    expect(a.oneRYen).toBe(b.oneRYen);
    // 明細の損益 −5,120（(950 − 1,000) × 100 − 手数料 120）
    expect(factPnlYen(pending)).toBe(-5120);
  });
});
