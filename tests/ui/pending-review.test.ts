// 振り返り待ち（Issue #363・設計書 C104）の取引を、画面の純関数が判定しない・落ちないこと（AC-1・AC-3・AC-8・KEEP-4）。
// 例は共有の fixture `tests/fixtures/records/pending-review.json`（E1・E4・E12。値はすべて架空）
import { describe, expect, it } from 'vitest';
import {
  isAnswered,
  isPendingReview,
  type PendingTradeRecord,
  type StoredTrade,
  type TradeRecord,
  type TradeSnapshot,
} from '../../core/record';
import { EDIT_BLOCKED, EDIT_PENDING, editBlock } from '../../ui/src/lib/edit-form';
import { legRows } from '../../ui/src/lib/option-view';
import { summarize } from '../../ui/src/lib/record-form';
import { detailOffer } from '../../ui/src/lib/resnapshot';
import { breachItemOf, reviewItemOf } from '../../ui/src/lib/review-view';
import { sideTextOf, tapAnswers, timeframeNote, tradeRow } from '../../ui/src/lib/trade-view';

const node = (
  globalThis as unknown as {
    process: {
      getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, enc: 'utf8'): string };
    };
  }
).process;
const fs = node.getBuiltinModule('node:fs');

interface Fixture {
  readonly pending: readonly {
    readonly name: string;
    readonly body: PendingTradeRecord;
    readonly snapshot: TradeSnapshot;
  }[];
  readonly direct: readonly {
    readonly name: string;
    readonly of: string;
    readonly body: TradeRecord;
  }[];
}

const FIXTURE = JSON.parse(
  fs.readFileSync(new URL('../fixtures/records/pending-review.json', import.meta.url), 'utf8'),
) as Fixture;

function trade(name: string): StoredTrade {
  const p = FIXTURE.pending.find((x) => x.name === name);
  if (!p) throw new Error(name);
  return {
    id: `t-${name}`,
    schemaVersion: 3,
    createdAt: 1,
    updatedAt: 1,
    snapshot: p.snapshot,
    record: { ...p.body, instrumentId: 'inst1' },
  };
}

function filled(name: string): StoredTrade {
  const d = FIXTURE.direct.find((x) => x.name === name);
  const p = FIXTURE.pending.find((x) => x.name === d?.of);
  if (!d || !p) throw new Error(name);
  return {
    id: `t-${name}`,
    schemaVersion: d.body.legs === undefined ? 1 : 2,
    createdAt: 1,
    updatedAt: 1,
    snapshot: p.snapshot,
    record: { ...d.body, instrumentId: 'inst1' },
  };
}

const NAMES = ['E1', 'E4', 'E12'] as const;

describe('型の見分け', () => {
  it('isPendingReview は印 true だけ真。答えのある取引は isAnswered', () => {
    for (const n of NAMES) {
      expect(isPendingReview(trade(n).record), n).toBe(true);
      expect(isAnswered(trade(n)), n).toBe(false);
    }
    for (const n of ['E2', 'E3', 'E5', 'E6', 'E12']) {
      expect(isPendingReview(filled(n).record), n).toBe(false);
      expect(isAnswered(filled(n)), n).toBe(true);
    }
  });
});

describe('AC-3: 振り返り待ちは判定しない', () => {
  it.each(NAMES)(
    '%s: 判定・理由・R・1R・リスク・損益・物差し・数量の比・オプションの添えが無い',
    (n) => {
      const s = summarize(trade(n));
      expect(s.reviewPending).toBe(true);
      expect(s.noLc).toBe(false);
      for (const k of [
        'judgment',
        'r',
        'oneRYen',
        'riskPct',
        'pnlYen',
        'ruler',
        'sizing',
        'option',
        'riskNote',
        'invalid',
      ] as const) {
        expect(s[k], `${n} ${k}`).toBeUndefined();
      }
    },
  );

  it.each(NAMES)('%s: 集計の 1 件は判定なし・R なし・崩れの理由なし', (n) => {
    const item = reviewItemOf(trade(n));
    expect(item.grade).toBeNull();
    expect(item.r).toBeUndefined();
    expect(breachItemOf(trade(n)).reasons).toBeUndefined();
  });

  // 一覧の行の見え方は #369（C105）で「判定なし」から「振り返り待ち」（R・リスクの段なし）に替えた
  it.each(NAMES)(
    '%s: 一覧の行は振り返り待ち（R・リスクの段なし）・答えの札・時間足の 1 行が無い',
    (n) => {
      const row = tradeRow(trade(n), []);
      expect(row.grade).toBeNull();
      expect(row.badge.label).toBe('振り返り待ち');
      expect(row.rText).toBe('');
      expect(row.noNums).toBe(true);
      expect(tapAnswers(trade(n))).toEqual([]);
      expect(timeframeNote(trade(n))).toBeNull();
    },
  );

  // #369（C105・ルール 3）: 足を持つ振り返り待ちの向きは、答え（LC）を使わない事実だけの向き（Δ・ベガ → 満期の損益の目線）。
  // 埋めた後（E12 の direct = 「最大損失まで」で LC を持たない）と同じ文字
  it('E12: 向きは答えの LC から出さない（事実だけの向き = 埋めた後と同じ）・足の行は事実から出る', () => {
    const t = trade('E12');
    expect(sideTextOf(t, 'short')).toBe(sideTextOf(filled('E12'), 'short'));
    expect(sideTextOf(t, 'full')).toBe(sideTextOf(filled('E12'), 'full'));
    expect(sideTextOf(t, 'short')).toBe('目線 上');
    const legs = legRows(t);
    expect(legs.map((l) => l.head)).toHaveLength(2);
    // 損益（円の口座・円建て・乗数 1）: C の買い (100 − 30) = +70・C の売り −(40 − 10) = −30
    expect(legs.map((l) => l.pnl)).toEqual(legRows(filled('E12')).map((l) => l.pnl));
  });
});

describe('KEEP-4: 「LC なし」で記録した取引は今までどおり C・危ない勝ち（振り返り待ちと別）', () => {
  it('E3 = C・E6 = 危ない勝ち、E1・E4（振り返り待ち）は判定なし', () => {
    expect(summarize(filled('E3')).judgment?.grade).toBe('C');
    expect(summarize(filled('E3')).noLc).toBe(true);
    expect(summarize(filled('E6')).judgment?.grade).toBe('riskyWin');
    expect(summarize(trade('E1')).judgment).toBeUndefined();
    expect(summarize(trade('E4')).judgment).toBeUndefined();
  });
});

describe('AC-8: 編集の守り（純関数）', () => {
  it.each(NAMES)('%s: editBlock は EDIT_PENDING・比較の提案は出さない', (n) => {
    expect(editBlock(trade(n))).toBe(EDIT_PENDING);
    expect(detailOffer(trade(n), [], [])).toBeNull();
  });

  it('振り返り待ちはほかの直せない理由より先・埋めた取引は直せる', () => {
    const t = trade('E1');
    const multi: StoredTrade = {
      ...t,
      record: {
        ...(t.record as PendingTradeRecord),
        entries: [
          { price: 100, quantity: 1 },
          { price: 101, quantity: 1 },
        ],
      },
    };
    expect(editBlock(multi)).toBe(EDIT_PENDING);
    expect(EDIT_PENDING).not.toBe(EDIT_BLOCKED);
    expect(editBlock(filled('E2'))).toBeNull();
  });
});
