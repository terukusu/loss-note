// 決済済み取引の PDF（#391）から組む作成の本文の、共有の合成の fixture `tests/fixtures/records/fill-pdf.json`。値・名前はすべて
// 架空（円の口座・乗数 1）。合成の PDF（helpers/pdf-builder.ts）を本物の readFillFile で読み、buildImport が組む本文をそのまま
// 書く。API のテスト（api/tests/test_fill_pdf_fixture.py）が本物の API に通す（KEEP-2: 本文の検査と取引の版を変えずに 201・
// 読み戻すと振り返り待ち・出どころ「明細」・答えの欄なし・取引番号を持たない）。
// 本文の形が変わったら `UPDATE_FIXTURES=1 npx vitest run tests/ui/fill-pdf-fixture.test.ts` で書き直し、
// `npx biome format --write tests/fixtures/records/fill-pdf.json` で整える
import { describe, expect, it } from 'vitest';
import { ANSWER_KEYS, type InstrumentBody } from '../../core/record';
import { readFillFile } from '../../ui/src/lib/fill-csv';
import { buildImport } from '../../ui/src/lib/fill-import';
import { defaultAccount } from './helpers/accounts';
import { picked } from './helpers/fill-csv';
import { PDF_INSTRUMENTS } from './helpers/fill-pdf';
import { buildPdf, closedDealsPages, deal } from './helpers/pdf-builder';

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
const FIXTURE = new URL('../fixtures/records/fill-pdf.json', import.meta.url);

/** API が決める ID の印 */
const IID: Record<string, string> = {
  'i-idx': 'INSTRUMENT_IDX',
  'i-fx': 'INSTRUMENT_FX',
  'i-coin': 'INSTRUMENT_COIN',
};

const instrumentBody = (id: string): InstrumentBody => {
  const i = PDF_INSTRUMENTS.find((x) => x.id === id);
  if (!i) throw new Error(id);
  return {
    name: i.name,
    underlyingKind: i.underlyingKind,
    productForm: i.productForm,
    priceCurrency: i.priceCurrency,
    multiplier: i.multiplier,
    quantityStep: i.quantityStep,
  };
};

/** 例 #1（L）・#2（S）・#5（折れた差損益）・#6（数量 10,000 / 0.05） */
async function bodies() {
  const bytes = await buildPdf(
    closedDealsPages({
      pages: [
        [
          deal(),
          deal({
            id: '100000002',
            side: '売',
            quantity: '1',
            exitPrice: '29,950',
            entryAt: ['03/12/26', '05:00:00'],
            exitAt: ['03/12/26', '05:30:00'],
            pnl: '50.00',
          }),
          deal({ id: '100000005', exitAt: ['04/12/26', '02:40:05'], pnl: ['-12,345.6', '7'] }),
        ],
        [
          deal({
            id: '100000006',
            symbol: '架空ドル/円',
            quantity: '10,000',
            entryPrice: '150.123',
            exitPrice: '150.456',
            exitAt: ['05/12/26', '02:40:05'],
            pnl: '3,330.00',
          }),
          deal({
            id: '100000007',
            symbol: '架空コイン',
            quantity: '0.05',
            entryPrice: '9,000,000',
            exitPrice: '9,100,000',
            exitAt: ['06/12/26', '02:40:05'],
            pnl: '5,000.00',
          }),
        ],
      ],
    }),
    { encrypt: { user: 'fake-pass', owner: 'fake-owner' } },
  );
  const r = await readFillFile(picked('deals.pdf', bytes));
  if (r.kind !== 'locked') throw new Error('locked');
  const opened = await r.unlock('fake-pass');
  if (opened === 'wrong' || opened.kind !== 'fills') throw new Error('fills');
  const m = buildImport({
    images: [{ rows: opened.rows }],
    zone: 'jst',
    instruments: PDF_INSTRUMENTS,
    accounts: [defaultAccount(1_000_000)],
    accountId: 'default',
    saved: [],
  });
  expect(m.skipped).toEqual([]);
  return m.candidates.map((c) => ({
    ...c.body,
    instrumentId: IID[c.body.instrumentId] ?? c.body.instrumentId,
  }));
}

describe('fill-pdf.json（#391 の KEEP-2）', () => {
  it('本文は振り返り待ち・出どころ「明細」・答えの欄なし・手数料なし・取引番号を持たない', async () => {
    const built = {
      settings: { capitalYen: 1_000_000, riskTolerancePct: 1, performanceUnit: 'R' },
      instruments: {
        INSTRUMENT_IDX: instrumentBody('i-idx'),
        INSTRUMENT_FX: instrumentBody('i-fx'),
        INSTRUMENT_COIN: instrumentBody('i-coin'),
      },
      pdf: await bodies(),
    };
    expect(built.pdf.map((b) => [b.side, b.entries[0]?.quantity, b.statementPnlYen])).toEqual([
      ['L', 2, 200],
      ['S', 1, 50],
      ['L', 2, -12345.67],
      ['L', 10000, 3330],
      ['L', 0.05, 5000],
    ]);
    for (const b of built.pdf) {
      expect(b.pendingReview).toBe(true);
      expect(b.source).toBe('statement');
      expect(b.fees).toEqual([]);
      expect(b.exit.orderType).toBe('unknown');
      for (const k of ANSWER_KEYS) expect(b).not.toHaveProperty(k);
    }
    const json = `${JSON.stringify(built, null, 2)}\n`;
    for (const s of ['100000001', '100000002', 'deal', 'fake-pass']) expect(json).not.toContain(s);
    if (node.env.UPDATE_FIXTURES === '1') fs.writeFileSync(FIXTURE, json);
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(JSON.parse(json));
  });
});
