// 約定の履歴から取り込む画面（#364・設計書 C107）が作る作成の本文の、共有の合成の fixture `tests/fixtures/records/fill-import.json`。
// 値・名前はすべて架空（円の口座・乗数 1）。buildImport（ui/src/lib/fill-import.ts）が組む本文をそのまま書き、API のテスト
// （api/tests/test_fill_import_fixture.py）が本物の API に通す（201・読み戻すと振り返り待ち・出どころ「明細」・答えの欄なし・
// 範囲の一覧・ほかの利用者の銘柄 / 口座は 400）。オプションのポジション（#377・C109）の本文は options（向き・原資産の価格なし）。
// 本文の形が変わったら `UPDATE_FIXTURES=1 npx vitest run tests/ui/fill-import-fixture.test.ts` で書き直し、
// `npx biome format --write tests/fixtures/records/fill-import.json` で整える
import { describe, expect, it } from 'vitest';
import { ANSWER_KEYS, type InstrumentBody } from '../../core/record';
import { buildImport } from '../../ui/src/lib/fill-import';
import { account, defaultAccount } from './helpers/accounts';
import {
  E1,
  E2,
  FILL_INSTRUMENTS,
  type FillSpec,
  fill,
  OPT_E1,
  OPT_INSTRUMENTS,
  type OptSpec,
  optSpec,
} from './helpers/fill-rows';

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
const FIXTURE = new URL('../fixtures/records/fill-import.json', import.meta.url);

/** API が決める ID の印（テストが足した銘柄・口座の ID に置き換える） */
const IID: Record<string, string> = {
  'i-a': 'INSTRUMENT_A',
  'i-b': 'INSTRUMENT_B',
  'i-xyzop': 'INSTRUMENT_OPT',
};
const ACCOUNT_B = 'ACCOUNT_B';

const instrumentBody = (name: string): InstrumentBody => {
  const i = OPT_INSTRUMENTS.find((x) => x.name === name);
  if (!i) throw new Error(name);
  return {
    name: i.name,
    ...(i.underlying === undefined ? {} : { underlying: i.underlying }),
    underlyingKind: i.underlyingKind,
    productForm: i.productForm,
    priceCurrency: i.priceCurrency,
    multiplier: i.multiplier,
    quantityStep: i.quantityStep,
  };
};

const E4: readonly FillSpec[] = [
  { kind: 'openBuy', at: '09:00', price: 100, qty: 1, fee: 2 },
  { kind: 'openBuy', at: '09:30', price: 98, qty: 1, fee: 2 },
  { kind: 'closeSell', at: '10:00', price: 101, qty: 2, pnl: 4, fee: 4, orderType: 'stop' },
];

function bodies(specs: readonly FillSpec[], twoAccounts = false) {
  const accounts = twoAccounts
    ? [defaultAccount(1_000_000), account('acc-b', '口座 B', 3_000_000, 2)]
    : [defaultAccount(1_000_000)];
  const m = buildImport({
    images: [{ rows: specs.map(fill) }],
    zone: 'jst',
    instruments: FILL_INSTRUMENTS,
    accounts,
    accountId: twoAccounts ? 'acc-b' : 'default',
    saved: [],
  });
  expect(m.skipped).toEqual([]);
  return m.candidates.map((c) => {
    const b = { ...c.body, instrumentId: IID[c.body.instrumentId] ?? c.body.instrumentId };
    return b.accountId === 'acc-b' ? { ...b, accountId: ACCOUNT_B } : b;
  });
}

/** 範囲の終わりを 2027-01-15 にする先物の行（取引 1 件。本文の外） */
const RANGE_0115: readonly FillSpec[] = [
  { kind: 'openBuy', at: '09:00', date: '2027-01-15', price: 100, qty: 1 },
  { kind: 'closeSell', at: '10:00', date: '2027-01-15', price: 101, qty: 1 },
];

/** オプションのポジションの本文（#377 の AC-7）。E1 = 決済した足 2 本、E7 = 満期で消えた売り、E8 = 満期で消えた買い + 決済した売り */
function positionBodies(specs: readonly OptSpec[], extra: readonly FillSpec[] = []) {
  const m = buildImport({
    images: [{ rows: [...specs.map(optSpec), ...extra].map(fill) }],
    zone: 'jst',
    instruments: OPT_INSTRUMENTS,
    accounts: [defaultAccount(1_000_000)],
    accountId: 'default',
    saved: [],
  });
  expect(m.skipped).toEqual([]);
  return m.positions.map((c) => ({
    ...c.body,
    instrumentId: IID[c.body.instrumentId] ?? c.body.instrumentId,
  }));
}

function build() {
  return {
    settings: { capitalYen: 1_000_000, riskTolerancePct: 1, performanceUnit: 'R' },
    instruments: {
      INSTRUMENT_A: instrumentBody('先物A'),
      INSTRUMENT_B: instrumentBody('先物B'),
      INSTRUMENT_OPT: instrumentBody('XYZオプション'),
    },
    accountB: { name: '口座 B', capitalYen: 3_000_000, riskTolerancePct: 2 },
    // E24: E1・E2 を取り込む（2 件とも振り返り待ち）
    e24: bodies([...E1, ...E2]),
    // E4: エントリー 2 つ・逆指値の決済・手数料と明細の損益
    e4: bodies(E4),
    // E25: 口座 B を選んで E1 を取り込む
    e25: bodies(E1, true),
    // #377: オプションのポジション（振り返り待ち・向きと原資産の価格なし）
    options: [
      ...positionBodies(OPT_E1),
      ...positionBodies(
        [{ at: '2026-12-20 10:00', kind: 'openSell', strike: 34000, qty: 1, price: 50, fee: 200 }],
        RANGE_0115,
      ),
      ...positionBodies(
        [
          { at: '2026-12-20 10:00', kind: 'openBuy', strike: 34000, qty: 1, price: 30 },
          { at: '2026-12-20 10:00', kind: 'openSell', strike: 35000, qty: 1, price: 70 },
          {
            at: '2027-01-05 10:00',
            kind: 'closeBuy',
            strike: 35000,
            qty: 1,
            price: 20,
            pnl: 50_000,
          },
        ],
        RANGE_0115,
      ),
    ],
  };
}

describe('fill-import.json（#364）', () => {
  it('本文は振り返り待ち・出どころ「明細」・答えの欄なし（AC-8・AC-15 の本文）', () => {
    const built = build();
    for (const b of [...built.e24, ...built.e4, ...built.e25]) {
      expect(b.pendingReview).toBe(true);
      expect(b.source).toBe('statement');
      for (const k of ANSWER_KEYS) expect(b).not.toHaveProperty(k);
    }
    expect(built.e24).toHaveLength(2);
    expect(built.e4[0]?.entries).toHaveLength(2);
    expect(built.e25[0]?.accountId).toBe(ACCOUNT_B);
    expect(built.options).toHaveLength(3);
    for (const b of built.options) {
      expect(b.pendingReview).toBe(true);
      expect(b).not.toHaveProperty('side');
      expect(b.entries[0]).not.toHaveProperty('price');
      expect(b.exit).not.toHaveProperty('price');
      for (const k of ANSWER_KEYS) expect(b).not.toHaveProperty(k);
    }
    expect(built.options.map((b) => b.exit.orderType)).toEqual(['limit', 'expiry', 'limit']);
    const json = `${JSON.stringify(built, null, 2)}\n`;
    if (node.env.UPDATE_FIXTURES === '1') fs.writeFileSync(FIXTURE, json);
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(JSON.parse(json));
  });
});
