// 日付だけの取引（Issue #393 PR-C・設計書 C116）に、答え・編集の画面が送る PUT の本文を、共有の合成の fixture
// `tests/fixtures/records/date-only-screen.json` に書く。API のテスト（api/tests/test_date_only_screen_fixture.py）が同じ fixture を
// 本物の API に通し、200・日付だけの欄・振り返り待ちの印が期待どおり、409 dateOnlyMissing にならないことを確かめる。
// 元の記録は `date-only.json` の pending・answered と、ここで作る 2 つのエントリーの日付だけの振り返り待ち（値はすべて架空）。
// 本文の形が変わったら `UPDATE_FIXTURES=1 npx vitest run tests/ui/date-only-screen-fixture.test.ts` で書き直す
import { describe, expect, it } from 'vitest';
import type {
  InstrumentRecord,
  PendingTradeRecord,
  StoredTrade,
  TradeRecord,
  TradeSnapshot,
} from '../../core/record';
import type { DayFields } from '../../ui/src/lib/date-only-view';
import {
  answerMergedOf,
  draftFromPending,
  draftFromStored,
  editContext,
  mergedOf,
  sentRecord,
  timesOnlyRecord,
} from '../../ui/src/lib/edit-form';
import { type Draft, readDraft } from '../../ui/src/lib/record-form';
import { defaultAccount } from './helpers/accounts';

const node = (
  globalThis as unknown as {
    process: {
      env: Record<string, string | undefined>;
      getBuiltinModule(id: 'node:fs'): {
        readFileSync(p: URL, enc: 'utf8'): string;
        writeFileSync(p: URL, data: string): void;
      };
    };
  }
).process;
const fs = node.getBuiltinModule('node:fs');
const SOURCE = JSON.parse(
  fs.readFileSync(new URL('../fixtures/records/date-only.json', import.meta.url), 'utf8'),
) as { readonly pending: PendingTradeRecord; readonly answered: TradeRecord };
const FIXTURE = new URL('../fixtures/records/date-only-screen.json', import.meta.url);
const PLACEHOLDER = 'INSTRUMENT';

const X = {
  id: PLACEHOLDER,
  name: '架空株X',
  underlying: '9999',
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
const ACCOUNTS = [defaultAccount(1_000_000)];
const ANSWERS: Partial<Draft> = { lc: '980', lcMove: 'none', timeframeChange: 'none' };

function storedOf<R extends TradeRecord | PendingTradeRecord>(record: R): StoredTrade<R> {
  return {
    id: 't',
    schemaVersion: 1,
    createdAt: 1,
    updatedAt: 1,
    snapshot: SNAP,
    record,
  };
}

/** 2 つのエントリーの日付だけの振り返り待ち（11/02・11/04。決済 11/05 の日付だけ） */
const MULTI: PendingTradeRecord = {
  ...SOURCE.pending,
  entries: [
    { day: '2026-11-02', price: 1000, quantity: 100 },
    { day: '2026-11-04', price: 990, quantity: 100 },
  ],
} as PendingTradeRecord;

interface Scene {
  readonly name: string;
  /** 元の記録（POST で作る） */
  readonly original: TradeRecord | PendingTradeRecord;
  /** 画面が送る PUT の本文 */
  readonly body: unknown;
  /** PUT のクエリ（答えの画面は ?expect=pending） */
  readonly query: string;
}

function times(original: PendingTradeRecord, clocks: Partial<Draft>): unknown {
  const t = storedOf(original);
  const days = editContext(t, [X], ACCOUNTS).dayFields as DayFields;
  const rec = timesOnlyRecord(original, clocks, days);
  if (rec === undefined) throw new Error('時刻だけの本文が作れない');
  return sentRecord(rec, days);
}

function build(): { readonly scenes: readonly Scene[] } {
  const pending = storedOf(SOURCE.pending);
  // 例 21（AC-13）: 時・分を空のまま LC と 2 つのタップ
  const ctx = editContext(pending, [X], ACCOUNTS);
  const initial = draftFromPending(pending, [X]);
  const draft = { ...initial, ...ANSWERS };
  const answer = answerMergedOf(pending, initial, draft, readDraft(draft, ctx), PLACEHOLDER, ctx);
  if (answer === undefined) throw new Error('答えの本文が作れない');
  // AC-14: 答えのある日付だけの取引を何も変えずに保存
  const answered = storedOf(SOURCE.answered);
  const actx = editContext(answered, [X], ACCOUNTS);
  const ad = draftFromStored(answered, [X]);
  const edit = mergedOf(answered, ad, ad, readDraft(ad, actx), PLACEHOLDER, actx);
  if (edit === undefined) throw new Error('編集の本文が作れない');
  return {
    scenes: [
      {
        // 例 20（AC-12）: エントリーに 10:15 を入れて ［時刻だけ先に保存］
        name: 'timesOnly',
        original: SOURCE.pending,
        body: times(SOURCE.pending, { entryClocks: ['10:15'], exitClock: '' }),
        query: '?expect=pending',
      },
      {
        name: 'answer',
        original: SOURCE.pending,
        body: sentRecord(answer, ctx.dayFields),
        query: '?expect=pending',
      },
      {
        name: 'editUnchanged',
        original: SOURCE.answered,
        body: sentRecord(edit, actx.dayFields),
        query: '',
      },
      {
        // 2 つのエントリー: 2 つ目だけ 09:30・決済 15:00（日付だけの印を外す）
        name: 'timesOnlyMulti',
        original: MULTI,
        body: times(MULTI, { entryClocks: ['', '09:30'], exitClock: '15:00' }),
        query: '?expect=pending',
      },
    ],
  };
}

describe('日付だけの取引の画面の PUT の本文（#393 PR-C）', () => {
  it('fixture は今の画面の純関数が作る本文と同じ（ずれたら UPDATE_FIXTURES=1 で書き直す）', () => {
    const built = build();
    const json = `${JSON.stringify(built, null, 2)}\n`;
    if (node.env.UPDATE_FIXTURES === '1') fs.writeFileSync(FIXTURE, json);
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(built);
  });

  it('本文の要点: 振り返り待ちの印・dateOnly の鍵・day', () => {
    const s = Object.fromEntries(build().scenes.map((x) => [x.name, x.body])) as Record<
      string,
      {
        pendingReview?: boolean;
        entries: { day?: string; time?: number }[];
        exit: { dateOnly?: boolean; time: number };
      }
    >;
    expect(s.timesOnly?.pendingReview).toBe(true);
    expect(s.timesOnly?.entries[0]?.time).toBe(Date.UTC(2026, 10, 2, 1, 15));
    expect(s.timesOnly?.exit.dateOnly).toBe(true);
    expect(s.answer?.pendingReview).toBe(false);
    expect(s.answer?.entries[0]?.day).toBe('2026-11-02');
    expect(s.answer?.exit.dateOnly).toBe(true);
    expect(s.editUnchanged?.entries[0]?.day).toBe('2026-11-02');
    expect(s.editUnchanged?.exit.dateOnly).toBe(true);
    expect(s.timesOnlyMulti?.entries.map((e) => e.day ?? e.time)).toEqual([
      '2026-11-02',
      Date.UTC(2026, 10, 4, 0, 30),
    ]);
    expect(s.timesOnlyMulti?.exit).toMatchObject({
      dateOnly: false,
      time: Date.UTC(2026, 10, 5, 6),
    });
  });
});
