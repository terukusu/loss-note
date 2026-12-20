// 画面の検査（scripts/ui-check/screens/import.mjs の IM6・IM7。#391）が選ぶ合成の決済済み取引の PDF
// `tests/fixtures/pdf/ui-check-locked.pdf`（パスワード付き・3 行。うち 1 行は差損益を読めない）と `ui-check-open.pdf`（鍵なし・1 行）。
// 値・名前・パスワードはすべて架空（銘柄 US30 = 画面の検査の偽の記録の API の銘柄・パスワード fake-ui-pw）。
// 画面の検査は node で動き TS の組み立て（helpers/pdf-builder.ts）を読めないので、ここで作ってファイルに置く。
// 作り直すときは `UPDATE_FIXTURES=1 npx vitest run tests/ui/ui-check-pdf-fixture.test.ts`
import { describe, expect, it } from 'vitest';
import { readFillFile } from '../../ui/src/lib/fill-csv';
import { picked } from './helpers/fill-csv';
import { buildPdf, closedDealsPages, deal } from './helpers/pdf-builder';

const node = (
  globalThis as unknown as {
    process: {
      env: Record<string, string | undefined>;
      getBuiltinModule(id: 'node:fs'): {
        readFileSync(p: URL): Uint8Array;
        writeFileSync(p: URL, data: Uint8Array): void;
      };
    };
  }
).process;
const fs = node.getBuiltinModule('node:fs');

/** 画面の検査が入れるパスワード（架空） */
const UI_CHECK_PDF_PASSWORD = 'fake-ui-pw';

const LOCKED = new URL('../fixtures/pdf/ui-check-locked.pdf', import.meta.url);
const OPEN = new URL('../fixtures/pdf/ui-check-open.pdf', import.meta.url);

const us30 = (id: string, h: number, pnl: string) =>
  deal({
    id,
    symbol: 'US30',
    side: h % 2 === 0 ? '買' : '売',
    quantity: '2',
    entryPrice: '40,000',
    exitPrice: h % 2 === 0 ? '40,010' : '39,990',
    entryAt: ['03/12/26', `0${h}:05:00`],
    exitAt: ['03/12/26', `0${h}:45:00`],
    pnl,
  });

async function build() {
  return {
    locked: await buildPdf(
      closedDealsPages({
        pages: [
          [
            us30('900000001', 1, '20.00'),
            us30('900000002', 2, '20'),
            us30('900000003', 3, '20.00'),
          ],
        ],
      }),
      { encrypt: { user: UI_CHECK_PDF_PASSWORD, owner: `${UI_CHECK_PDF_PASSWORD}-owner` } },
    ),
    open: await buildPdf(closedDealsPages({ pages: [[us30('900000004', 4, '20.00')]] })),
  };
}

describe('画面の検査の合成の PDF', () => {
  it('鍵の要る PDF はパスワードで 3 行（差損益を読めない 1 行）・鍵の無い PDF は 1 行', async () => {
    if (node.env.UPDATE_FIXTURES === '1') {
      const b = await build();
      fs.writeFileSync(LOCKED, b.locked);
      fs.writeFileSync(OPEN, b.open);
    }
    const locked = await readFillFile(picked('ui-check-locked.pdf', fs.readFileSync(LOCKED)));
    if (locked.kind !== 'locked') throw new Error(locked.kind);
    expect(await locked.unlock('fake-wrong')).toBe('wrong');
    const opened = await locked.unlock(UI_CHECK_PDF_PASSWORD);
    if (opened === 'wrong' || opened.kind !== 'fills') throw new Error('unlock');
    expect(opened.rows.map((r) => r.deal?.pnlUnread === true)).toEqual([false, true, false]);
    const open = await readFillFile(picked('ui-check-open.pdf', fs.readFileSync(OPEN)));
    expect(open.kind === 'fills' && open.rows.length).toBe(1);
  });
});
