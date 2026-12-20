// 日付だけの時刻（Issue #393・設計書 C115）の共有の合成の fixture `tests/fixtures/records/date-only.json`。
// 値・名前はすべて架空（架空の銘柄 X = 株式・現物・CFD・乗数 1・円。円の口座・資金 1,000,000・許容リスク 1%）。
// API のテスト（api/tests/test_date_only.py）が同じ fixture を本物の API に通し、保存・読み戻し・400・409・足・両建てを確かめ、
// 日の終わりの表 dayEnds を Python の date_only.day_end_ms と突き合わせる。後の PR（株の CSV・見え方）のテストも同じ本文を使う。
// 本文の形が変わったら `UPDATE_FIXTURES=1 npx vitest run tests/core/date-only-fixture.test.ts` で書き直し、
// `npx biome format --write tests/fixtures/records/date-only.json` で整える
import { describe, expect, it } from 'vitest';
import { dayEndOf } from '../../core/date-only';
import type {
  InstrumentBody,
  PendingTradeRecord,
  SettingsBody,
  TradeRecord,
} from '../../core/record';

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
const FIXTURE = new URL('../fixtures/records/date-only.json', import.meta.url);
/** API が決める銘柄の ID の印（テストが足した銘柄の ID に置き換える） */
const PLACEHOLDER = 'INSTRUMENT';
const HOUR = 3_600_000;
/** 日本時間の時刻 → エポックのミリ秒（テストの側の手計算） */
const jst = (y: number, m: number, d: number, h = 0, min = 0) =>
  Date.UTC(y, m - 1, d, h, min) - 9 * HOUR;

function endOf(day: string): number {
  const t = dayEndOf(day);
  if (t === undefined) throw new Error(`日付が読めない: ${day}`);
  return t;
}

const settings: SettingsBody = { capitalYen: 1_000_000, riskTolerancePct: 1, performanceUnit: 'R' };

const X: InstrumentBody = {
  name: '架空株X',
  underlying: '9999',
  underlyingKind: 'stock',
  productForm: 'spotCfd',
  priceCurrency: 'JPY',
  multiplier: 1,
  quantityStep: 1,
};

const OPT: InstrumentBody = {
  name: '架空株Xオプション',
  underlying: '9999',
  underlyingKind: 'stock',
  productForm: 'option',
  priceCurrency: 'JPY',
  multiplier: 1,
  quantityStep: 1,
};

/** 例 1 の決済の時刻: 2026-11-05 の日本時間の終わり（= 2026-11-05T14:59:59.999Z） */
const EXIT_END = endOf('2026-11-05');

/**
 * 例 1（振り返り待ち）: L・エントリー 2026-11-02（日付だけ）@1,000 × 100・決済 2026-11-05（日付だけ）@950・
 * 明細の損益 −5,120（(950 − 1,000) × 100 − 手数料 120）・手数料 120
 */
const pending: PendingTradeRecord = {
  status: 'closed',
  source: 'statement',
  pendingReview: true,
  instrumentId: PLACEHOLDER,
  side: 'L',
  lcBasis: 'chart',
  stopOrderPlaced: 'unanswered',
  entries: [{ day: '2026-11-02', price: 1000, quantity: 100 }],
  exit: {
    time: EXIT_END,
    dateOnly: true,
    price: 950,
    orderType: 'unknown',
    reason: 'other',
    gapSlip: 'unanswered',
  },
  statementPnlYen: -5120,
  fees: [{ label: '手数料', amountYen: 120 }],
};

/** 答えのある日付だけの取引（例 21 の形: 時刻を入れずに LC 980・2 つのタップで答えた） */
const answered: TradeRecord = {
  status: 'closed',
  source: 'statement',
  instrumentId: PLACEHOLDER,
  side: 'L',
  lc: 980,
  brokenCondition: '980 を割ったら押し目の根拠が崩れる',
  lcBasis: 'chart',
  stopOrderPlaced: 'unanswered',
  lcDecidedBeforeEntry: true,
  lcMove: { kind: 'none' },
  timeframeChange: 'none',
  entries: [{ day: '2026-11-02', price: 1000, quantity: 100 }],
  exit: {
    time: EXIT_END,
    dateOnly: true,
    price: 950,
    orderType: 'unknown',
    reason: 'other',
    gapSlip: 'unanswered',
  },
  statementPnlYen: -5120,
  fees: [{ label: '手数料', amountYen: 120 }],
};

/**
 * 日付だけを知らない画面（今の mergeEdit / mergeAnswer）が例 1 へ送る形（AC-3・例 17）: 答えを入れ、エントリーの day と
 * 決済の dateOnly を落とした本文（決済の時刻は日の終わりのまま）。API は 409 dateOnlyMissing で何も書かない
 */
const legacyPut = (() => {
  const { dateOnly: _d, ...exit } = answered.exit;
  const entries = answered.entries.map(
    ({ day: _day, ...e }) => e,
  ) as unknown as TradeRecord['entries'];
  return { ...answered, entries, exit, pendingReview: false } as TradeRecord & {
    readonly pendingReview: false;
  };
})();

/**
 * 例 1 に時刻を入れて振り返り待ちのまま事実を直す本文（AC-4）: エントリー 2026-11-02 10:15・決済 2026-11-05 14:00（日本時間）・
 * 決済の dateOnly: false。応答に day・dateOnly は無い
 */
const timed = {
  ...pending,
  entries: [{ time: jst(2026, 11, 2, 10, 15), price: 1000, quantity: 100 }],
  exit: {
    ...(({ dateOnly: _d, ...x }) => x)(pending.exit),
    time: jst(2026, 11, 5, 14, 0),
    dateOnly: false,
  },
};

/** API が断る本文（AC-2）。issue は必ず入る誤りの 1 つ（道筋と種類） */
const invalid = [
  {
    // 例 13: 日付だけの決済の時刻が日の終わりでない（11/05 10:00）
    name: 'ex13DateOnlyNotDayEnd',
    body: { ...pending, exit: { ...pending.exit, time: jst(2026, 11, 5, 10, 0) } },
    issue: { field: 'exit.time', kind: 'dayEnd' },
  },
  {
    // 例 14: エントリーに time と day の両方
    name: 'ex14TimeAndDay',
    body: {
      ...pending,
      entries: [{ time: jst(2026, 11, 2, 10, 15), day: '2026-11-02', price: 1000, quantity: 100 }],
    },
    issue: { field: 'entries[0].day', kind: 'withTime' },
  },
  {
    // 例 15: 日付だけのエントリー 11/06・日付だけの決済 11/05
    name: 'ex15DayAfterExit',
    body: { ...pending, entries: [{ day: '2026-11-06', price: 1000, quantity: 100 }] },
    issue: { field: 'entries[0].day', kind: 'afterExit' },
  },
  {
    // 足を持つ取引（オプションのポジション。振り返り待ち・原資産の価格なし = C108）の日付だけ
    name: 'withLegs',
    instrument: 'option',
    body: {
      status: 'closed',
      source: 'statement',
      pendingReview: true,
      instrumentId: PLACEHOLDER,
      lcBasis: 'chart',
      stopOrderPlaced: 'unanswered',
      entries: [{ day: '2026-11-02', quantity: 1 }],
      exit: {
        time: EXIT_END,
        dateOnly: true,
        orderType: 'unknown',
        reason: 'other',
        gapSlip: 'unanswered',
      },
      fees: [],
      legs: [
        {
          id: 'l1',
          optionType: 'P',
          contractMonth: '2026-12',
          strike: 900,
          side: 'buy',
          quantity: 1,
          entry: { price: 10 },
          exit: { price: 5, kind: 'closed' },
        },
      ],
    },
    issue: { field: 'entries[0].day', kind: 'withLegs' },
  },
];

/** 日の終わりの表（Python の date_only.day_end_ms と突き合わせる）。保存できない日付は null */
const DAYS = [
  '2000-01-01',
  '2026-01-31',
  '2026-02-28',
  '2026-11-02',
  '2026-11-05',
  '2026-12-31',
  '2028-02-29',
  '2099-12-31',
  '2026-02-29',
  '1999-12-31',
  '2100-01-01',
  '2026-04-31',
  '2026-1-01',
  '2026/11/05',
];
const dayEnds = Object.fromEntries(DAYS.map((d) => [d, dayEndOf(d) ?? null]));

describe('日付だけの時刻の fixture', () => {
  it('手計算: 例 1 の決済の時刻は 2026-11-05T14:59:59.999Z', () => {
    expect(EXIT_END).toBe(Date.UTC(2026, 10, 5, 14, 59, 59, 999));
    expect(new Date(EXIT_END).toISOString()).toBe('2026-11-05T14:59:59.999Z');
  });

  it('fixture は本文の組み立てと同じ（ずれたら UPDATE_FIXTURES=1 で書き直す）', () => {
    const built = {
      settings,
      instrument: X,
      optionInstrument: OPT,
      pending,
      answered,
      legacyPut,
      timed,
      invalid,
      range: {
        // 例 1 の決済の日（日本時間 11/05 0:00〜11/06 0:00）と翌日
        day: { exitFrom: jst(2026, 11, 5), exitTo: jst(2026, 11, 6) },
        next: { exitFrom: jst(2026, 11, 6), exitTo: jst(2026, 11, 7) },
      },
      dayEnds,
    };
    if (node.env.UPDATE_FIXTURES === '1') {
      fs.writeFileSync(FIXTURE, `${JSON.stringify(built, null, 2)}\n`);
    }
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(JSON.parse(JSON.stringify(built)));
  });
});
