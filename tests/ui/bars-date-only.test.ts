// 当時の足の決済の印と日付だけの決済（#393 の PR-D・設計書 C118）。日付だけの決済（日の終わりは作った時刻）は決済の印を描かず、
// 答え・編集の画面で決済の時・分を入れたらその日付の日本時間の時刻に描く。日本時間でない端末（America/New_York）でも同じ。
// 値はすべて架空（共有の fixture date-only.json の架空株X）
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  InstrumentRecord,
  PendingTradeRecord,
  StoredTrade,
  TradeRecord,
  TradeSnapshot,
} from '../../core/record';
import { type Bar, barsChartModel, draftFacts, storedFacts } from '../../ui/src/lib/bars-chart';
import { draftFromPending, draftFromStored, editContext } from '../../ui/src/lib/edit-form';
import { readDraft } from '../../ui/src/lib/record-form';

const node = (
  globalThis as unknown as {
    process: {
      env: Record<string, string | undefined>;
      getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, enc: 'utf8'): string };
    };
  }
).process;
const FIXTURE = JSON.parse(
  node
    .getBuiltinModule('node:fs')
    .readFileSync(new URL('../fixtures/records/date-only.json', import.meta.url), 'utf8'),
) as {
  readonly pending: PendingTradeRecord;
  readonly answered: TradeRecord;
  readonly timed: PendingTradeRecord;
};

const IID = 'instX';
const X = {
  id: IID,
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

/** 日本時間の日時 → エポックのミリ秒 */
const jst = (mo: number, d: number, h: number, mi: number) =>
  Date.UTC(2026, mo - 1, d, h, mi) - 9 * 3_600_000;
const ENTRY = jst(11, 2, 10, 15);
const DAY_END = jst(11, 6, 0, 0) - 1;

/** 例 22 の形: エントリーに時刻を入れた・決済は日付だけ（11/05 の日の終わり）の振り返り待ち */
const pendingTimedEntry = storedOf('p1', {
  ...FIXTURE.pending,
  entries: [{ time: ENTRY, price: 1000, quantity: 100 }],
} as PendingTradeRecord);
const answeredDateOnly = storedOf('a1', {
  ...FIXTURE.answered,
  entries: [{ time: ENTRY, price: 1000, quantity: 100 }],
} as TradeRecord);
const timed = storedOf('t1', FIXTURE.timed);

/** 東証の立会の 5 分足（11/02 9:00 〜 11/06 15:25。11/03 を除く）。価格は架空 */
function bars(): Bar[] {
  const out: Bar[] = [];
  for (const d of [2, 4, 5, 6]) {
    for (let m = 0; m < 390; m += 5) {
      if (m >= 150 && m < 210) continue; // 11:30〜12:30 は昼休み
      out.push({ time: jst(11, d, 9, m), open: 1000, high: 1003, low: 997, close: 1001 });
    }
  }
  return out;
}

for (const tz of ['Asia/Tokyo', 'America/New_York']) {
  describe(`当時の足の決済の印と日付だけの決済（端末の時間帯 ${tz}）`, () => {
    let before: string | undefined;
    beforeAll(() => {
      before = node.env.TZ;
      node.env.TZ = tz;
    });
    afterAll(() => {
      if (before === undefined) delete node.env.TZ;
      else node.env.TZ = before;
    });

    it('fixture の決済は日付だけ（11/05 の日の終わり）', () => {
      expect(FIXTURE.pending.exit.time).toBe(DAY_END);
      expect(FIXTURE.pending.exit.dateOnly).toBe(true);
    });

    it('取引の詳細（storedFacts）: 日付だけの決済は時刻も価格も持たない → 決済の印なし', () => {
      for (const t of [pendingTimedEntry, answeredDateOnly]) {
        const f = storedFacts(t);
        expect(f.exit).toEqual({});
        expect(f.entries).toEqual([{ time: ENTRY, price: 1000 }]);
        const m = barsChartModel(bars(), '5m', f);
        expect(m.exit).toBeNull();
        expect(m.entries).toHaveLength(1);
      }
      // エントリーも日付だけ（fixture のまま）→ 印は無い
      expect(storedFacts(storedOf('p0', FIXTURE.pending))).toMatchObject({
        entries: [{ price: 1000 }],
        exit: {},
      });
    });

    it('日付だけでない取引は今と同じ（決済の時刻と価格）', () => {
      const f = storedFacts(timed);
      expect(f.exit).toEqual({ time: FIXTURE.timed.exit.time, price: 950 });
      expect(barsChartModel(bars(), '5m', f).exit).not.toBeNull();
    });

    it('答え・編集の画面（draftFacts）: 時・分が空 → 決済の印なし / 「14:00」→ 11/05 14:00 JST / 読めない → 印なし', () => {
      const ctx = editContext(pendingTimedEntry, [X]);
      expect(ctx.dayFields?.exit).toBe('2026-11-05');
      const d = draftFromPending(pendingTimedEntry, [X]);
      const factsOf = (exitClock: string) => {
        const draft = { ...d, exitClock };
        return draftFacts({
          draft,
          initial: d,
          read: readDraft(draft, ctx),
          trade: pendingTimedEntry,
        });
      };
      const empty = factsOf('');
      expect(empty.exit.time).toBeUndefined();
      expect(barsChartModel(bars(), '5m', empty).exit).toBeNull();
      const at14 = factsOf('14:00');
      expect(at14.exit.time).toBe(jst(11, 5, 14, 0));
      const m = barsChartModel(bars(), '5m', at14);
      expect(m.exit?.index).toBe(bars().findIndex((b) => b.time === jst(11, 5, 14, 0)));
      expect(factsOf('25:00').exit.time).toBeUndefined();
      expect(factsOf('abc').exit.time).toBeUndefined();
      // エントリーは保存済みの時刻
      expect(empty.entries).toEqual([{ time: ENTRY, price: 1000 }]);
    });

    it('編集の画面（答えのある日付だけの決済）も同じ', () => {
      const ctx = editContext(answeredDateOnly, [X]);
      const d = draftFromStored(answeredDateOnly, [X]);
      const f = draftFacts({
        draft: d,
        initial: d,
        read: readDraft(d, ctx),
        trade: answeredDateOnly,
      });
      expect(f.exit.time).toBeUndefined();
      const g = draftFacts({
        draft: { ...d, exitClock: '09:05' },
        initial: d,
        read: readDraft({ ...d, exitClock: '09:05' }, ctx),
        trade: answeredDateOnly,
      });
      expect(g.exit.time).toBe(jst(11, 5, 9, 5));
    });

    it('読みの文脈が無くても保存済みの日付だけの決済は印を描かない', () => {
      const d = draftFromPending(pendingTimedEntry, [X]);
      const f = draftFacts({ draft: d, initial: d, read: {}, trade: pendingTimedEntry });
      expect(f.exit.time).toBeUndefined();
    });
  });
}
