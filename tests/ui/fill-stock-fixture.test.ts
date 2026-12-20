// 株の約定履歴の CSV から取り込む画面（#393・設計書 C117）が作る本文の、共有の合成の fixture `tests/fixtures/records/fill-stock.json`。
// 値・名前はすべて架空（架空株X・コード 9999・円の口座）。一覧に無い銘柄として buildImport（ui/src/lib/fill-import.ts）が組んだ
// 追加の本文（addition）と、例 #1・#4・#8 の取引の本文（bodies。銘柄の ID は印 INSTRUMENT_X）をそのまま書き、API のテスト
// （api/tests/test_fill_stock_fixture.py）が本物の API に通す（銘柄の追加が 201・取引が 201・読み戻すと振り返り待ち・日付だけ）。
// 本文の形が変わったら `UPDATE_FIXTURES=1 npx vitest run tests/ui/fill-stock-fixture.test.ts` で書き直し、
// `npx biome format --write tests/fixtures/records/fill-stock.json` で整える
import { describe, expect, it } from 'vitest';
import { ANSWER_KEYS, type PendingTradeRecord } from '../../core/record';
import { readFillCsv } from '../../ui/src/lib/fill-csv';
import { buildImport } from '../../ui/src/lib/fill-import';
import {
  additionBody,
  EMPTY_ADDITION_TEXT,
  readAddition,
} from '../../ui/src/lib/fill-import-additions';
import { defaultAccount } from './helpers/accounts';
import { STOCK_EX1, STOCK_EX4, STOCK_EX8, type StockFill, stockCsv } from './helpers/stock-csv';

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
const FIXTURE = new URL('../fixtures/records/fill-stock.json', import.meta.url);
const MARK = 'INSTRUMENT_X';

/** 1 つの例を一覧に無い銘柄のまま組む（例ごとに別の CSV。同じ列に混ぜない） */
function model(rows: readonly StockFill[]) {
  const r = readFillCsv(stockCsv(rows));
  if (r.kind !== 'fills') throw new Error('読めない');
  return buildImport({
    images: [{ rows: r.rows }],
    zone: 'jst',
    instruments: [],
    accounts: [defaultAccount(1_000_000)],
    accountId: 'default',
    saved: [],
  });
}

function build() {
  const models = [STOCK_EX1, STOCK_EX4, STOCK_EX8].map(model);
  const a = models[0]?.additions[0];
  if (a === undefined) throw new Error('追加する銘柄が無い');
  const addition = additionBody(a, readAddition(a, EMPTY_ADDITION_TEXT, 'JPY'));
  const bodies = models.map((m) => {
    if (m.candidates.length !== 1) throw new Error('候補が 1 件でない');
    return { ...m.candidates[0]?.body, instrumentId: MARK } as PendingTradeRecord;
  });
  return {
    settings: { capitalYen: 1_000_000, riskTolerancePct: 1, performanceUnit: 'R' },
    addition,
    bodies,
  };
}

describe('fill-stock.json（#393 の AC-7・AC-9）', () => {
  it('追加の本文と、例 #1・#4・#8 の日付だけの振り返り待ちの本文', () => {
    const built = build();
    expect(built.addition).toEqual({
      name: '架空株X',
      underlying: '9999',
      underlyingKind: 'stock',
      productForm: 'spotCfd',
      multiplier: 1,
      priceCurrency: 'JPY',
    });
    // 例 #1・#4・#8 の順
    expect(
      built.bodies.map((b) => [b.side, b.exit.price, b.statementPnlYen ?? null, b.fees]),
    ).toEqual([
      ['L', 950, -5120, [{ amountYen: 120 }]],
      ['L', 1100, null, [{ amountYen: 500 }]],
      ['S', 780, 1900, [{ amountYen: 100 }]],
    ]);
    for (const b of built.bodies) {
      expect(b.pendingReview).toBe(true);
      expect(b.source).toBe('statement');
      expect(b.exit.dateOnly).toBe(true);
      expect(b.entries[0]?.day).toMatch(/^2026-11-\d{2}$/);
      expect(b.entries[0]).not.toHaveProperty('time');
      for (const k of ANSWER_KEYS) expect(b).not.toHaveProperty(k);
    }
    const json = `${JSON.stringify(built, null, 2)}\n`;
    if (node.env.UPDATE_FIXTURES === '1') fs.writeFileSync(FIXTURE, json);
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(JSON.parse(json));
  });
});
