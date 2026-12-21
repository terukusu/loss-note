// 日付だけの時刻の見え方（Issue #393 PR-C の AC-11・設計書 C116）: 例 1（エントリー 2026-11-02・決済 2026-11-05 の日付だけ）の取引の
// 出力のどれにも時・分（「00:00」「23:59」など）が無く、保存した日本時間の日付が出る。日本時間でない端末（America/New_York）でも
// 日付が翌日・前日にずれない。本文は共有の合成の fixture `tests/fixtures/records/date-only.json`（値は架空）
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  InstrumentRecord,
  PendingTradeRecord,
  StoredTrade,
  TradeRecord,
  TradeSnapshot,
} from '../../core/record';
import { tradeDetailResult } from '../../ui/src/lib/chat-tools';
import {
  DAY_TIME_MISSING,
  dayFieldsOf,
  entryClockTyped,
  firstDayEntryIndex,
  summaryDraftOf,
} from '../../ui/src/lib/date-only-view';
import { pendingAsksOf, pendingCardText, pendingFacts } from '../../ui/src/lib/detail-view';
import { draftFromPending, draftFromStored, editContext } from '../../ui/src/lib/edit-form';
import { editHeading } from '../../ui/src/lib/edit-screen';
import { exportCsv } from '../../ui/src/lib/export-csv';
import { EXPORT_FORMAT, type ExportData } from '../../ui/src/lib/export-data';
import { compactRowModel } from '../../ui/src/lib/home-view';
import { readDraft } from '../../ui/src/lib/record-form';
import { fixedEntryRows, tradeSummary } from '../../ui/src/lib/record-screen';
import { listRowModel } from '../../ui/src/lib/trade-list';
import { detailHeading, recordFields, shortLabel, tradeRow } from '../../ui/src/lib/trade-view';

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

const pending = storedOf('p1', FIXTURE.pending);
const answered = storedOf('a1', FIXTURE.answered);
/** 2 つのエントリーの日付だけの振り返り待ち（架空の値。11/02 と 11/04） */
const pendingTwo = storedOf('p2', {
  ...FIXTURE.pending,
  entries: [
    { day: '2026-11-02', price: 1000, quantity: 100 },
    { day: '2026-11-04', price: 990, quantity: 100 },
  ],
} as PendingTradeRecord);
/** 2026 年の日本時間 11/10 正午（今年の判定に使う） */
const NOW = Date.UTC(2026, 10, 10, 3);
/** 時・分の文字（「00:00」「23:59」「10:15」など） */
const CLOCK = /\d{1,2}:\d{2}/;

function texts(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.flatMap(texts);
  if (v !== null && typeof v === 'object') return Object.values(v).flatMap(texts);
  return [];
}
const noClock = (v: unknown) => {
  for (const t of texts(v)) expect(t, t).not.toMatch(CLOCK);
};

for (const tz of ['Asia/Tokyo', 'America/New_York']) {
  describe(`AC-11: 日付だけの取引の見え方（端末の時間帯 ${tz}）`, () => {
    let before: string | undefined;
    beforeAll(() => {
      before = node.env.TZ;
      node.env.TZ = tz;
    });
    afterAll(() => {
      if (before === undefined) delete node.env.TZ;
      else node.env.TZ = before;
    });

    it('時間帯がテストの中で効いている', () => {
      // 2026-11-05T15:00Z は東京では 11/06 0 時、ニューヨークでは 11/05 10 時
      const d = new Date(Date.UTC(2026, 10, 5, 15));
      expect(d.getDate()).toBe(tz === 'Asia/Tokyo' ? 6 : 5);
    });

    it('一覧の行（tradeRow → listRowModel）: 「11/5」・datetime は保存した日付・読み上げに時・分なし', () => {
      for (const t of [pending, answered]) {
        const row = tradeRow(t, [X]);
        expect(row.dateText).toBe('2026/11/05');
        expect(row.dateIso).toBe('2026-11-05');
        expect(row.exitDateOnly).toBe(true);
        const m = listRowModel(row);
        expect(m.when).toBe('11/5');
        expect(m.whenIso).toBe('2026-11-05');
        noClock([row.label, m.when, m.whenIso]);
      }
    });

    it('ホームの行（compactRowModel）: 「11/05」ではなく今の形の日付「11/5」', () => {
      const c = compactRowModel(tradeRow(answered, [X]), NOW);
      expect(c.date).toBe('11/5');
      noClock(c);
    });

    it('詳細の題の下（detailHeading）: 「決済 2026/11/05」・保有時間と広い幅のエントリーを出さない', () => {
      for (const t of [pending, answered]) {
        const h = detailHeading(t, X.name);
        expect(h.sub).toBe('決済 2026/11/05');
        expect(h.entry).toBeUndefined();
        noClock(h);
      }
      expect(shortLabel(answered, X.name)).toBe('架空株X L 11/05');
    });

    it('すべての欄（recordFields）: 「2026/11/05 · 時刻なし」', () => {
      for (const t of [pending, answered]) {
        const rows = recordFields(t, X.name);
        const v = (label: string) => rows.find((r) => r.label === label)?.value;
        expect(v('決済の時刻')).toBe(`2026/11/05 · ${DAY_TIME_MISSING}`);
        expect(v('エントリーの時刻')).toBe(`2026/11/02 · ${DAY_TIME_MISSING}`);
        noClock(rows);
      }
      const two = recordFields(pendingTwo, X.name).find((r) => r.label === 'エントリーの時刻');
      expect(two?.value).toBe(
        `2026/11/02 · ${DAY_TIME_MISSING} / 2026/11/04 · ${DAY_TIME_MISSING}`,
      );
    });

    it('振り返り待ちのカード（pendingFacts・pendingCardText・pendingAsksOf）に時・分なし', () => {
      noClock([pendingFacts(pending), pendingCardText(pending), pendingAsksOf(pending)]);
    });

    it('答えの要約（tradeSummary の record と edit の形・fixedEntryRows）: 「11/5 決済」「11/2 → 11/5」', () => {
      const ctx = editContext(pending, [X]);
      const d = draftFromPending(pending, [X]);
      const read = readDraft(d, ctx);
      const rec = tradeSummary(summaryDraftOf(d, ctx.dayFields), read.errors, {});
      expect(rec.line3Parts[0]).toBe('11/5 決済 ·');
      noClock(rec);
      const ad = draftFromStored(answered, [X]);
      const actx = editContext(answered, [X]);
      const ed = tradeSummary(
        summaryDraftOf(ad, actx.dayFields),
        readDraft(ad, actx).errors,
        {},
        undefined,
        'JPY',
        'edit',
      );
      expect(ed.line3Parts).toEqual(['11/2 →', '11/5']);
      noClock(ed);
      const rows = fixedEntryRows([
        { day: '2026-11-02', price: 1000, quantity: 100 },
        { day: '2026-11-04', price: 990, quantity: 100 },
      ]);
      expect(rows.map((r) => r.parts[2])).toEqual(['11/2', '11/4']);
      noClock(rows);
      // 時・分を入れた欄は入れた時刻（日本時間のその時刻の文字のまま）
      const typed = tradeSummary(
        summaryDraftOf({ ...d, exitClock: '14:00' }, ctx.dayFields),
        read.errors,
        {},
      );
      expect(typed.line3Parts[0]).toBe('11/5 14:00 決済 ·');
    });

    it('編集の上の帯（editHeading）: 「決済 11/05 · 編集中」・今年でなければ年', () => {
      expect(editHeading(answered, [X], NOW).sub).toBe('決済 11/05 · 編集中');
      expect(editHeading(answered, [X], Date.UTC(2027, 5, 1)).sub).toBe('決済 2026/11/05 · 編集中');
    });

    it('書き出しの CSV: 決済の時刻 2026-11-05・エントリーの時刻 2026-11-02（時・分なし）', () => {
      const data: ExportData = {
        format: EXPORT_FORMAT,
        version: 1,
        exportedAt: NOW,
        settings: {},
        emotionTagSettings: { hidden: [] },
        accounts: [],
        instruments: [X],
        trades: [answered, pending],
      };
      const lines = exportCsv(data)
        .replace(/^\uFEFF/, '')
        .split('\r\n');
      for (const line of lines.slice(1, 3)) {
        expect(line.startsWith('2026-11-05,2026-11-02,')).toBe(true);
        expect(line).not.toMatch(CLOCK);
      }
    });

    it('AI に聞くの取引の詳細の道具の結果: exit_date 2026-11-05・時・分なし', () => {
      for (const t of [pending, answered]) {
        const r = tradeDetailResult(t, [X]);
        expect(r.exit_date).toBe('2026-11-05');
        noClock(r);
      }
    });
  });
}

describe('日付だけの欄の無い取引は今の見え方のまま', () => {
  it('時刻つきの取引は時・分を出し、dayFieldsOf は無し', () => {
    const timed = storedOf('t1', {
      ...FIXTURE.answered,
      entries: [{ time: Date.UTC(2026, 10, 2, 1, 15), price: 1000, quantity: 100 }],
      exit: { ...FIXTURE.answered.exit, time: Date.UTC(2026, 10, 5, 5) },
    } as TradeRecord);
    const { dateOnly: _d, ...exit } = timed.record.exit as TradeRecord['exit'];
    const t = { ...timed, record: { ...timed.record, exit } } as StoredTrade;
    expect(dayFieldsOf(t.record)).toBeUndefined();
    const row = tradeRow(t, [X]);
    expect(row.exitDateOnly).toBeUndefined();
    expect(listRowModel(row).when).toMatch(CLOCK);
    expect(detailHeading(t, X.name).sub).toMatch(CLOCK);
  });
});

// #417 R3: 答えの画面の ［時刻を入れる］ が移る時・分の欄（最初の日付だけのエントリー）
describe('firstDayEntryIndex', () => {
  it.each([
    [undefined, null],
    [{ entries: [] }, null],
    [{ entries: [undefined], exit: '2026-11-03' }, null],
    [{ entries: ['2026-11-02'] }, 0],
    [{ entries: [undefined, '2026-11-02', '2026-11-03'] }, 1],
  ] as const)('%j → %s', (days, i) => {
    expect(firstDayEntryIndex(days)).toBe(i);
  });
});

// #417 のデザインレビュー 1: 日付だけのエントリーに保存済みと違う時・分を入れた間
describe('entryClockTyped', () => {
  const days = { entries: ['2026-11-02', undefined], exit: '2026-11-05' };
  const saved = { entries: ['', ''], exit: '' };
  it.each([
    ['入れていない', { entries: ['', ''], exit: '' }, false],
    ['日付だけのエントリーに入れた', { entries: ['10:15', ''], exit: '' }, true],
    ['決済だけ入れた', { entries: ['', ''], exit: '15:00' }, false],
    ['日付だけでないエントリーの位置', { entries: ['', '10:15'], exit: '' }, false],
  ] as const)('%s → %s', (_n, now, want) => {
    expect(entryClockTyped(days, now, saved)).toBe(want);
  });
  it('保存済みと同じ・空に戻した → false', () => {
    expect(
      entryClockTyped(
        days,
        { entries: ['10:15', ''], exit: '' },
        { entries: ['10:15', ''], exit: '' },
      ),
    ).toBe(false);
  });
});
