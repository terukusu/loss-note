// 決済済み取引の PDF から取り込む（#391 の AC-1〜AC-6・AC-9〜AC-11・KEEP-6 の PR-1 の分）。合成の PDF（helpers/pdf-builder.ts）を
// 本物の readFillFile（fill-csv.ts → fill-pdf.ts）で読み、buildImport で組む。値・名前はすべて架空（Issue #391 の例の表）。
// 口座は円・1 つ。銘柄「架空指数A」「架空ドル/円」「架空コイン」は一覧にあり、「架空株B」は一覧に無い。
import { describe, expect, it } from 'vitest';
import type { InstrumentRecord } from '../../core/record';
import { type FileRead, readFillFile } from '../../ui/src/lib/fill-csv';
import { buildImport, importList } from '../../ui/src/lib/fill-import';
import { createImportController } from '../../ui/src/lib/fill-import-controller';
import { pnlUnreadText, skipLine, unreadText } from '../../ui/src/lib/fill-import-view';
import type { FillRow } from '../../ui/src/lib/fill-read';
import { account, defaultAccount } from './helpers/accounts';
import { createFakeApi } from './helpers/fake-api';
import { csvFile, csvText, picked } from './helpers/fill-csv';
import { PDF_INSTRUMENTS } from './helpers/fill-pdf';
import { FILL_INSTRUMENTS } from './helpers/fill-rows';
import {
  buildPdf,
  type ClosedDealsSpec,
  closedDealsPages,
  type DealSpec,
  deal,
  FAKE_ACCOUNT,
  FAKE_ACCOUNT_DIGITS,
  FAKE_NOTE,
  FAKE_PERIOD,
} from './helpers/pdf-builder';

const pdf = async (
  rows: readonly DealSpec[] | ClosedDealsSpec,
  name = 'deals.pdf',
  password?: string,
) =>
  picked(
    name,
    await buildPdf(
      closedDealsPages(
        Array.isArray(rows) ? { pages: [rows as DealSpec[]] } : (rows as ClosedDealsSpec),
      ),
      password === undefined ? {} : { encrypt: { user: password, owner: `${password}-owner` } },
    ),
  );

async function rowsOf(file: Promise<ReturnType<typeof picked>>): Promise<readonly FillRow[]> {
  const r = await readFillFile(await file);
  if (r.kind !== 'fills') throw new Error(`読めない: ${JSON.stringify(r)}`);
  return r.rows;
}

const INSTRUMENTS: readonly InstrumentRecord[] = [...PDF_INSTRUMENTS, ...FILL_INSTRUMENTS];

function model(
  images: readonly (readonly FillRow[])[],
  o: {
    zone?: Parameters<typeof buildImport>[0]['zone'];
    accounts?: Parameters<typeof buildImport>[0]['accounts'];
    saved?: Parameters<typeof buildImport>[0]['saved'];
  } = {},
) {
  const accounts = o.accounts ?? [defaultAccount(1_000_000)];
  return buildImport({
    images: images.map((rows) => ({ rows })),
    zone: o.zone ?? 'jst',
    instruments: INSTRUMENTS,
    accounts,
    accountId: (accounts[0] as { id: string }).id,
    saved: o.saved ?? [],
  });
}

/** 日本時間の壁の時計 → epoch */
const jst = (y: number, mo: number, d: number, h: number, mi: number) =>
  Date.UTC(y, mo - 1, d, h - 9, mi);

const EX2 = deal({
  id: '100000002',
  side: '売',
  quantity: '1',
  entryPrice: '30,000',
  exitPrice: '29,950',
  entryAt: ['03/12/26', '05:00:00'],
  exitAt: ['03/12/26', '05:30:00'],
  pnl: '50.00',
});

const BODY_1 = {
  status: 'closed',
  source: 'statement',
  pendingReview: true,
  instrumentId: 'i-idx',
  side: 'L',
  lcBasis: 'chart',
  stopOrderPlaced: 'unanswered',
  entries: [{ price: 30000, quantity: 2, time: jst(2026, 12, 3, 10, 15) }],
  exit: {
    time: jst(2026, 12, 3, 11, 40),
    price: 30100,
    orderType: 'unknown',
    reason: 'other',
    gapSlip: 'unanswered',
  },
  statementPnlYen: 200,
  fees: [],
};

describe('AC-1: 例 #1・#2', () => {
  it('本文の向き・エントリー・決済・明細の損益・手数料が表のとおり', async () => {
    const m = model([await rowsOf(pdf([deal(), EX2]))]);
    expect(m.skipped).toEqual([]);
    expect(m.needsZone).toBe(false);
    expect(m.candidates.map((c) => c.body)).toEqual([
      BODY_1,
      {
        ...BODY_1,
        side: 'S',
        entries: [{ price: 30000, quantity: 1, time: jst(2026, 12, 3, 14, 0) }],
        exit: { ...BODY_1.exit, time: jst(2026, 12, 3, 14, 30), price: 29950 },
        statementPnlYen: 50,
      },
    ]);
    expect(m.candidates[0]?.view).toMatchObject({
      name: '架空指数A',
      side: 'L',
      quantity: 2,
      pnl: 200,
    });
    expect(m.exitSpan).toEqual({ min: jst(2026, 12, 3, 11, 40), max: jst(2026, 12, 3, 14, 30) });
  });
});

describe('AC-2: 例 #3・#4 の日時', () => {
  it('#3 日付の境・#4 秒の切り捨て（同じ分は取り込む）', async () => {
    const m = model([
      await rowsOf(
        pdf([
          deal({ entryAt: ['31/12/26', '20:30:10'], exitAt: ['01/01/27', '00:10:00'] }),
          deal({
            id: '100000004',
            entryAt: ['05/12/26', '00:00:10'],
            exitAt: ['05/12/26', '00:00:50'],
          }),
        ]),
      ),
    ]);
    expect(m.skipped).toEqual([]);
    const byId = (exit: number) => m.candidates.find((c) => c.body.exit.time === exit);
    const c3 = byId(jst(2027, 1, 1, 9, 10));
    expect(c3?.body.entries[0]?.time).toBe(jst(2027, 1, 1, 5, 30));
    const c4 = byId(jst(2026, 12, 5, 9, 0));
    expect(c4?.body.entries[0]?.time).toBe(jst(2026, 12, 5, 9, 0));
  });
});

describe('AC-3: 例 #5・#6', () => {
  it('#5 折れた差損益・#6 数量の桁区切りと小数', async () => {
    const m = model([
      await rowsOf(
        pdf([
          deal({ pnl: ['-12,345.6', '7'] }),
          deal({
            id: '100000006',
            symbol: '架空ドル/円',
            quantity: '10,000',
            entryPrice: '150.123',
            exitPrice: '150.456',
            pnl: '3,330.00',
          }),
          deal({
            id: '100000007',
            symbol: '架空コイン',
            quantity: '0.05',
            entryPrice: '9,000,000',
            exitPrice: '9,100,000',
            pnl: '5,000.00',
          }),
        ]),
      ),
    ]);
    expect(m.skipped).toEqual([]);
    expect(
      m.candidates.map((c) => [
        c.instrumentId,
        c.body.entries[0]?.quantity,
        c.body.statementPnlYen,
      ]),
    ).toEqual([
      ['i-idx', 2, -12345.67],
      ['i-fx', 10000, 3330],
      ['i-coin', 0.05, 5000],
    ]);
  });
});

describe('#390 の E6: 一覧に無い名前から足す銘柄（銘柄の一覧は空）', () => {
  it('「指数CFD-A」買 1・売 1・「商品CFD-B」買 1 → 候補 3・追加する銘柄 2（現物・CFD）・取引の欄の誤りの行は今と同じに数える', async () => {
    const rows = await rowsOf(
      pdf([
        deal({ id: '100000601', symbol: '指数CFD-A', quantity: '1' }),
        deal({ id: '100000602', symbol: '指数CFD-A', side: '売', quantity: '1' }),
        deal({ id: '100000603', symbol: '商品CFD-B', quantity: '1' }),
        deal({ id: '100000604', symbol: '商品CFD-B', exitPrice: '' }),
      ]),
    );
    const m = buildImport({
      images: [{ rows }],
      zone: 'jst',
      instruments: [],
      accounts: [defaultAccount(1_000_000)],
      accountId: 'default',
      saved: [],
    });
    expect(m.candidates).toHaveLength(3);
    expect(m.additions.map((a) => [a.name, a.create.productForm, a.candidates.length])).toEqual([
      ['指数CFD-A', 'spotCfd', 2],
      ['商品CFD-B', 'spotCfd', 1],
    ]);
    expect(m.skipped).toEqual([{ kind: 'invalid', count: 1, fields: ['exitPrice'] }]);
  });
});

describe('AC-4: 例 #7・#10・#12 の取り込まないもの', () => {
  it('#7 一覧に無い銘柄（当て方が足さない名前 = 読めない限月。#390）・#10 読めない行と取引の欄の誤り', async () => {
    const m = model([
      await rowsOf(
        pdf([
          deal({ id: '100000070', symbol: '架空株B 26年13月限' }),
          deal({ id: '100000101', side: '' }),
          deal({ id: '100000102', exitPrice: '' }),
          deal({
            id: '100000103',
            entryAt: ['03/12/26', '02:41:00'],
            exitAt: ['03/12/26', '02:40:59'],
          }),
          deal({ id: '100000104' }),
        ]),
      ),
    ]);
    expect(m.candidates).toHaveLength(1);
    expect(m.skipped).toEqual([
      { kind: 'unplaceable', count: 1 },
      { kind: 'unlisted', count: 1, names: ['架空株B 26年13月限'] },
      { kind: 'invalid', count: 2, fields: ['exitPrice', 'exitTime'] },
    ]);
    expect(m.skipped.map((s) => skipLine(s))).toEqual([
      { name: '銘柄・向き・数量・時刻が読めない行', detail: null, count: '1 行' },
      { name: '銘柄が一覧に無い', detail: '架空株B 26年13月限', count: '1 件' },
      { name: '取引の欄の誤り', detail: '決済・決済の時刻', count: '2 件' },
    ]);
  });

  it('#12 2 ページの見出し・注記・ページ番号・口座番号・期間は取引にも理由にも出ない', async () => {
    const rows = Array.from({ length: 6 }, (_, i) =>
      deal({ id: String(100000200 + i), exitAt: ['03/12/26', `0${3 + i}:00:00`] }),
    );
    const m = model([
      await rowsOf(pdf({ pages: [rows.slice(0, 4), rows.slice(4)], shift: [0, 5] })),
    ]);
    expect(m.candidates).toHaveLength(6);
    expect(m.skipped).toEqual([]);
    const json = JSON.stringify(m);
    for (const s of [FAKE_ACCOUNT, FAKE_ACCOUNT_DIGITS, FAKE_PERIOD, FAKE_NOTE, '100000200'])
      expect(json).not.toContain(s);
  });
});

describe('AC-5: 例 #8・#9 の取引番号', () => {
  it('#8 2 つの PDF に同じ取引番号 → 1 件・#9 番号が違えば値が同じでも 2 件', async () => {
    const a = await rowsOf(pdf([deal()], 'a.pdf'));
    const b = await rowsOf(pdf([deal(), EX2], 'b.pdf'));
    expect(model([a, b]).candidates).toHaveLength(2);
    const twins = await rowsOf(pdf([deal({ id: '100000003' }), deal({ id: '100000004' })]));
    expect(model([twins]).candidates).toHaveLength(2);
  });
});

describe('時間帯の選択によらない（GMT の時刻を持つ行）', () => {
  it('ほかの時間帯を選んでも本文が同じ・時間帯の選択を出さない', async () => {
    const rows = await rowsOf(pdf([deal(), EX2]));
    const a = model([rows]);
    const b = model([rows], { zone: 'us-east' });
    expect(b.needsZone).toBe(false);
    expect(b.candidates.map((c) => c.body)).toEqual(a.candidates.map((c) => c.body));
  });
});

describe('差損益を読めなかった行', () => {
  it('明細の損益を入れずに取り込み、候補に印を残す・確認の画面の 1 行', async () => {
    const m = model([await rowsOf(pdf([deal({ pnl: '200' }), EX2]))]);
    expect(m.candidates).toHaveLength(2);
    const [a, b] = m.candidates;
    expect(a?.pnlUnread).toBe(true);
    expect(a?.body.statementPnlYen).toBeUndefined();
    expect(b?.pnlUnread).toBeUndefined();
    expect(b?.body.statementPnlYen).toBeDefined();
    expect(pnlUnreadText(m.candidates)).toBe(
      '差損益を読めなかった取引 1 件 · 明細の損益なしで取り込みます',
    );
  });

  it('すべて読めれば 1 行を出さない', async () => {
    const m = model([await rowsOf(pdf([deal(), EX2]))]);
    expect(pnlUnreadText(m.candidates)).toBeNull();
  });
});

describe('取引番号の重なりの残し方と候補の ID', () => {
  it('同じ取引番号で先の行が読めず後の行が読めるなら、読める行を残す', async () => {
    const broken = await rowsOf(pdf([deal({ side: '' })], 'a.pdf'));
    const good = await rowsOf(pdf([deal()], 'b.pdf'));
    const m = model([broken, good]);
    expect(m.skipped).toEqual([]);
    expect(m.candidates.map((c) => c.body)).toEqual([BODY_1]);
  });

  it('PDF の行の ID は CSV の行の ID と重ならない印 d を持つ', async () => {
    const m = model([await rowsOf(pdf([deal(), EX2]))]);
    expect(m.candidates.map((c) => c.id)).toEqual(['fill-0-d0', 'fill-0-d1']);
  });
});

describe('AC-6: 例 #11 口座の通貨が違う', () => {
  it('USD の口座は明細の損益を入れない（ほかは #1 と同じ）', async () => {
    const usd = account('acc-usd', '口座 USD', 10_000, 1, { currency: 'USD' });
    const m = model([await rowsOf(pdf([deal()]))], { accounts: [usd] });
    const { statementPnlYen: _, ...rest } = BODY_1;
    expect(m.candidates.map((c) => c.body)).toEqual([rest]);
  });
});

describe('AC-9: 読めなかったファイル（例 #16）', () => {
  it('見出しのそろわない PDF・5 MiB 超の PDF・.txt・PDF でない .pdf', async () => {
    const other = await pdf({ pages: [[deal()]], headerOverride: { 方向: '売買' } }, 'other.pdf');
    expect(await readFillFile(other)).toEqual({ kind: 'failed', reason: 'notClosedDealsPdf' });
    const big = picked('big.PDF', new Uint8Array(10), 5 * 1_048_576 + 1);
    expect(await readFillFile(big)).toEqual({ kind: 'failed', reason: 'tooLarge' });
    // 大きさを偽ったファイルも読んだ後に確かめる
    const lie = picked('lie.pdf', new Uint8Array(5 * 1_048_576 + 1), 10);
    expect(await readFillFile(lie)).toEqual({ kind: 'failed', reason: 'tooLarge' });
    expect(await readFillFile(picked('note.txt', new Uint8Array(3)))).toEqual({
      kind: 'failed',
      reason: 'notCsv',
    });
    expect(await readFillFile(picked('x.pdf', new TextEncoder().encode('not a pdf')))).toEqual({
      kind: 'failed',
      reason: 'notClosedDealsPdf',
    });
  });

  it('3 つの理由が何番目のファイルかつきで出る（取り込みの間の要求は記録済みの GET だけ = AC-11 の読みの分）', async () => {
    const fake = createFakeApi({
      instruments: [...INSTRUMENTS],
      accounts: [defaultAccount(1_000_000)],
    });
    const c = createImportController({
      api: fake.api,
      zoneMemory: { read: () => 'jst', write: () => {} },
    });
    await c.load();
    const before = fake.calls.length;
    await c.pick([
      await pdf([deal()], 'ok.pdf'),
      await pdf({ pages: [[deal()]], headerOverride: { 数量: '枚数' } }, 'other.pdf'),
      picked('big.pdf', new Uint8Array(1), 6 * 1_048_576),
      picked('memo.txt', new Uint8Array(1)),
    ]);
    const s = c.getState();
    expect(s.phase).toBe('confirm');
    expect(s.unread).toEqual([
      { reason: 'notClosedDealsPdf', files: [2], names: ['other.pdf'] },
      { reason: 'tooLarge', files: [3], names: ['big.pdf'] },
      { reason: 'notCsv', files: [4], names: ['memo.txt'] },
    ]);
    expect(s.unread.map(unreadText)).toEqual([
      '決済済み取引の PDF として読めません（other.pdf） 1 件',
      '大きすぎて読めません（big.pdf） 1 件',
      '対応していない形式のファイル（memo.txt） 1 件',
    ]);
    expect(s.model?.candidates).toHaveLength(1);
    const after = fake.calls.slice(before);
    expect(after.every((x) => x.method === 'GET' && x.path.startsWith('/api/trades?'))).toBe(true);
    expect(fake.calls.some((x) => x.path === '/api/fill-reads')).toBe(false);
  });
});

describe('パスワード付きの PDF の読み（AC-7 の読みの層）', () => {
  it('locked → 違えば wrong・正しければ読む・所有者のパスワードでも読む', async () => {
    const file = await pdf([deal()], 'locked.pdf', 'fake-secret');
    const r = await readFillFile(file);
    if (r.kind !== 'locked') throw new Error('locked');
    expect(await r.unlock('wrong-secret')).toBe('wrong');
    const ok = (await r.unlock('fake-secret')) as FileRead;
    expect(ok.kind === 'fills' && ok.rows.length).toBe(1);
    const owner = (await r.unlock('fake-secret-owner')) as FileRead;
    expect(owner.kind === 'fills' && owner.rows[0]?.deal?.id).toBe('100000001');
  });

  it('利用者のパスワードが空の PDF は聞かずに読む', async () => {
    const r = await readFillFile(await pdf([deal()], 'open.pdf', ''));
    expect(r.kind).toBe('fills');
  });
  // 聞く段（1 回だけ聞く・違えば聞き直す・聞くのをやめる）は fill-import-controller-pdf.test.ts（AC-7）
});

describe('AC-10: 例 #17・#18', () => {
  it('#17 記録済み', async () => {
    const rows = await rowsOf(pdf([deal()]));
    const first = model([rows]);
    const saved = first.candidates.map((c) => ({ record: c.body }));
    const again = model([rows], { saved });
    expect(again.candidates).toEqual([]);
    expect(again.skipped).toEqual([{ kind: 'recorded', count: 1 }]);
  });

  it('#18 CSV（先物）と PDF の取引が 1 つの一覧に決済の順で並ぶ', async () => {
    const csv = await readFillFile(
      csvFile(
        csvText([
          {
            at: '2026/12/03 10:00',
            symbol: '先物A',
            kind: '新規買',
            price: 380,
            qty: 1,
            fee: 11,
            tax: 1,
          },
          {
            at: '2026/12/03 12:00',
            symbol: '先物A',
            kind: '決済売',
            price: 381,
            qty: 1,
            fee: 11,
            tax: 1,
            lotDay: '2026/12/03',
            lotPrice: 380,
            lotFee: 11,
            lotTax: 1,
            pnl: -23,
          },
        ]),
      ),
    );
    if (csv.kind !== 'fills') throw new Error('csv');
    const m = model([await rowsOf(pdf([deal(), EX2])), csv.rows]);
    expect(m.skipped).toEqual([]);
    expect(importList(m).map((c) => (c.kind === 'trade' ? c.instrumentId : c.kind))).toEqual([
      'i-idx', // 11:40
      'i-a', // 12:00（CSV）
      'i-idx', // 14:30
    ]);
  });
});
