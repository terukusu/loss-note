// 約定の履歴から取り込む画面の通信と状態（ui/src/lib/fill-import-controller.ts。Issue #364 の AC-6・AC-9〜AC-11・AC-13〜AC-15）。
// 偽の API（tests/ui/helpers/fake-api.ts）と偽の描き直しで通す。値はすべて架空
import { describe, expect, it } from 'vitest';
import { ANSWER_KEYS, type StoredTrade } from '../../core/record';
import { parseQueue, pendingCount } from '../../ui/src/lib/answer-queue';
import {
  createImportController,
  IMPORT_CHECK_FAILED,
  importDraftStatus,
} from '../../ui/src/lib/fill-import-controller';
import { pendingCountOf } from '../../ui/src/lib/review-units';
import { reviewModel } from '../../ui/src/lib/review-view';
import { account, defaultAccount } from './helpers/accounts';
import { createFakeApi, type FakeOptions, type ReadScript } from './helpers/fake-api';
import { E1, E2, E3, FILL_INSTRUMENTS, fillsRead, jstAt } from './helpers/fill-rows';
import { blobOf, fakePreview, pngBytes } from './helpers/statement-rows';
import { D1, INSTRUMENTS, L1, L2 } from './helpers/trade-examples';

const img = (n = 1001) => blobOf(pngBytes(1200, 800, n));
const tick = async (n = 50) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

async function opened(fillReads: ReadScript[], over: FakeOptions = {}) {
  const fake = createFakeApi({
    instruments: [...FILL_INSTRUMENTS, ...INSTRUMENTS],
    accounts: [defaultAccount(1_000_000)],
    fillReads,
    ...over,
  });
  let zone: string | null = null;
  const c = createImportController({
    api: fake.api,
    prepare: async (file) => ({
      ok: true,
      image: {
        bytes: pngBytes(1200, 800, file.size),
        contentType: 'image/png',
        width: 1200,
        height: 800,
        preview: fakePreview(),
      },
    }),
    zoneMemory: {
      read: () => 'jst',
      write: (id) => {
        zone = id;
      },
    },
  });
  await c.load();
  return { fake, c, zone: () => zone };
}

const posts = (fake: ReturnType<typeof createFakeApi>) =>
  fake.calls.filter((x) => x.method === 'POST' && x.path === '/api/trades');

describe('読む（AC-13）', () => {
  it('E19: 5 枚・4 回目が 429 → 3 枚の行で組み、2 枚は 1 日の上限', async () => {
    const { fake, c } = await opened([
      fillsRead(E1),
      fillsRead([]),
      fillsRead([]),
      { status: 429, body: { error: 'read_limited' } },
      { status: 429, body: { error: 'read_limited' } },
    ]);
    await c.pick([img(), img(), img(), img(), img()]);
    const s = c.getState();
    expect(s.phase).toBe('confirm');
    expect(s.model?.candidates).toHaveLength(1);
    expect(s.unread).toEqual([{ reason: 'limited', images: [4, 5] }]);
    expect(fake.calls.filter((x) => x.path === '/api/fill-reads').length).toBeLessThanOrEqual(5);
  });

  it('E20: 32 枚 → 読み取り 30 回・2 枚は 1 回に 30 枚まで', async () => {
    const { fake, c } = await opened([]);
    await c.pick(Array.from({ length: 32 }, () => img()));
    expect(fake.calls.filter((x) => x.path === '/api/fill-reads')).toHaveLength(30);
    expect(c.getState().unread).toEqual([{ reason: 'overCap', images: [31, 32] }]);
    expect(c.getState().images).toBe(32);
  });

  it('同時は 2 本まで・読み取り中は batch の行・キャンセルで選ぶ前に戻る', async () => {
    const { fake, c } = await opened([fillsRead(E1), fillsRead(E2), fillsRead(E3)]);
    fake.holdFillReads();
    const p = c.pick([img(), img(), img()]);
    await tick();
    expect(fake.calls.filter((x) => x.path === '/api/fill-reads')).toHaveLength(2);
    expect(c.getState().phase).toBe('reading');
    expect(c.getState().batch?.rows.map((r) => r.phase)).toEqual(['reading', 'reading', 'waiting']);
    c.cancelRead();
    fake.releaseFillReads();
    await p;
    expect(c.getState().phase).toBe('pick');
    expect(c.getState().model).toBeNull();
  });

  it('読めない画像・約定の履歴でない画像・上から 30 行', async () => {
    const { c } = await opened([
      { status: 200, body: { kind: 'notFills', truncated: false, rows: [] } },
      fillsRead(E1, true),
      { status: 400, body: { error: 'image_rejected' } },
    ]);
    await c.pick([img(), img(), img()]);
    const s = c.getState();
    expect(s.unread).toEqual([
      { reason: 'notFills', images: [1] },
      { reason: 'rejected', images: [3] },
    ]);
    expect(s.truncated).toEqual([2]);
  });
});

describe('記録済み（AC-6）', () => {
  it('E12: E1 を取り込んだ後に同じ画像 → 記録済み 1・取り込む 0・POST 0 回・件数は同じ', async () => {
    const { fake, c } = await opened([fillsRead(E1), fillsRead(E1)]);
    await c.pick([img()]);
    await c.submit();
    expect(fake.trades).toHaveLength(1);
    const before = posts(fake).length;

    const again = createImportController({
      api: fake.api,
      prepare: async (file) => ({
        ok: true,
        image: {
          bytes: pngBytes(1200, 800, file.size),
          contentType: 'image/png',
          width: 1200,
          height: 800,
          preview: fakePreview(),
        },
      }),
    });
    await again.load();
    await again.pick([img()]);
    const s = again.getState();
    expect(s.model?.candidates).toEqual([]);
    expect(s.model?.skipped).toEqual([{ kind: 'recorded', count: 1 }]);
    await again.submit();
    expect(posts(fake).length).toBe(before);
    expect(fake.trades).toHaveLength(1);
  });
});

describe('保存（AC-10・AC-11・AC-14・AC-15）', () => {
  it('E22: E3 の (1) を外して取り込む → POST 1 回・本文は (2)', async () => {
    const { fake, c } = await opened([fillsRead(E3)]);
    await c.pick([img()]);
    const [first, second] = c.getState().model?.candidates ?? [];
    c.toggle(first?.id ?? '');
    await c.submit();
    expect(posts(fake)).toHaveLength(1);
    expect(posts(fake)[0]?.body).toEqual(second?.body);
    expect(c.getState().saved?.saved).toBe(1);
  });

  it('E23: 2 件目の保存が失敗 → 保存済み 2・［もう一度］ で 3・重ならない', async () => {
    const { fake, c } = await opened([fillsRead([...E1, ...E3])], {
      tradePost: (n) => (n === 2 ? 503 : 'ok'),
    });
    await c.pick([img()]);
    expect(c.getState().model?.candidates).toHaveLength(3);
    await c.submit();
    expect(c.getState().phase).toBe('saved');
    expect(c.getState().saved).toMatchObject({ saved: 2, failed: 1 });
    expect(fake.trades).toHaveLength(2);
    await c.submit();
    expect(c.getState().saved).toMatchObject({ saved: 3, failed: 0 });
    expect(fake.trades).toHaveLength(3);
    const keys = fake.trades.map((t) => JSON.stringify([t.record.entries, t.record.exit]));
    expect(new Set(keys).size).toBe(3);
  });

  it('E23 届いたか分からない: 保存した後に通信の失敗 → ［もう一度］ は読み直して送らない', async () => {
    const { fake, c } = await opened([fillsRead([...E1, ...E3])], {
      tradePost: (n) => (n === 2 ? 'saveThenThrow' : 'ok'),
    });
    await c.pick([img()]);
    await c.submit();
    expect(c.getState().saved).toMatchObject({ saved: 2, failed: 1 });
    expect(fake.trades).toHaveLength(3);
    const sent = posts(fake).length;
    await c.submit();
    expect(posts(fake).length).toBe(sent);
    expect(fake.trades).toHaveLength(3);
    expect(c.getState().saved).toMatchObject({ saved: 3, failed: 0 });
  });

  it('同じ鍵の 2 件: 1 件目を保存し 2 件目が失敗 → ［もう一度］ で 2 件目を送る（欠けない。N1）', async () => {
    const twice = fillsRead([
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
    ]);
    const { fake, c } = await opened([twice], { tradePost: (n) => (n === 2 ? 503 : 'ok') });
    await c.pick([img()]);
    expect(c.getState().model?.candidates).toHaveLength(2);
    await c.submit();
    expect(c.getState().saved).toMatchObject({ saved: 1, failed: 1 });
    expect(fake.trades).toHaveLength(1);
    await c.submit();
    expect(c.getState().saved).toMatchObject({ saved: 2, failed: 0 });
    expect(fake.trades).toHaveLength(2);
  });

  it('すべて解除 → 取り込む 0 件・すべて選択で戻る（デザイン 5）', async () => {
    const { c } = await opened([fillsRead([...E1, ...E3])]);
    await c.pick([img()]);
    c.setAll(false);
    expect(c.getState().excluded.size).toBe(3);
    c.setAll(true);
    expect(c.getState().excluded.size).toBe(0);
  });

  it('書きかけの状態: 保存できなかった取引が残る間は入力中・全部保存したら終わり（N3）', async () => {
    const { c } = await opened([fillsRead([...E1, ...E3])], {
      tradePost: (n) => (n === 2 ? 503 : 'ok'),
    });
    expect(importDraftStatus(c.getState(), c.hasInput())).toBe('empty');
    await c.pick([img()]);
    expect(importDraftStatus(c.getState(), c.hasInput())).toBe('input');
    await c.submit();
    expect(importDraftStatus(c.getState(), c.hasInput())).toBe('input');
    await c.submit();
    expect(importDraftStatus(c.getState(), c.hasInput())).toBe('done');
  });

  it('同じ鍵の 2 件: 届いたか分からない 1 件 → ［もう一度］ は送らない（2 件のまま。N1）', async () => {
    const twice = fillsRead([
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
    ]);
    const { fake, c } = await opened([twice], {
      tradePost: (n) => (n === 2 ? 'saveThenThrow' : 'ok'),
    });
    await c.pick([img()]);
    await c.submit();
    expect(fake.trades).toHaveLength(2);
    const sent = posts(fake).length;
    await c.submit();
    expect(posts(fake).length).toBe(sent);
    expect(c.getState().saved).toMatchObject({ saved: 2, failed: 0 });
  });

  it('確認の後にほかの画面で同じ取引を保存 → 初回は送らず記録済みに数える（N5）', async () => {
    const { fake, c } = await opened([fillsRead([...E1, ...E2])]);
    await c.pick([img()]);
    const body = c.getState().model?.candidates[0]?.body;
    await fake.api('/api/trades', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const sent = posts(fake).length;
    await c.submit();
    expect(posts(fake).length).toBe(sent + 1);
    expect(c.getState().saved).toMatchObject({ saved: 1, failed: 0, recorded: 1 });
  });

  it('E24: 2 件とも振り返り待ち・集計は前と同じ・振り返り待ちの件数 +2・行き先は列の先頭（AC-8 の画面側・AC-9・AC-14）', async () => {
    const answered: StoredTrade[] = [L1, L2, D1];
    const { fake, c } = await opened([fillsRead([...E1, ...E2])], { trades: answered });
    const opts = {
      hidden: new Set<string>(),
      includeImports: false,
      instruments: fake.instruments,
      now: jstAt('12:00', 2),
    };
    const pendingBefore = async () => {
      const r = await fake.api('/api/trades?pending=true');
      const q = parseQueue(await r.json());
      return pendingCount(q?.items ?? [], new Set(), false).n;
    };
    const before = reviewModel([...fake.trades], opts);
    const nBefore = await pendingBefore();
    await c.pick([img()]);
    await c.submit();
    const created = fake.trades.slice(answered.length);
    expect(created).toHaveLength(2);
    for (const t of created) {
      expect((t.record as { pendingReview?: boolean }).pendingReview).toBe(true);
      expect(t.record.source).toBe('statement');
      for (const k of ANSWER_KEYS) expect(t.record).not.toHaveProperty(k);
    }
    const after = reviewModel([...fake.trades], opts);
    expect(after.review).toEqual(before.review);
    expect([after.rateText, after.costText, after.countText]).toEqual([
      before.rateText,
      before.costText,
      before.countText,
    ]);
    expect(await pendingBefore()).toBe(nBefore + 2);
    expect(pendingCountOf(fake.trades, { hidden: new Set() })).toBe(2);
    // 列の先頭 = 決済の最も古い件（E2 の 09:40）
    const oldest = created.reduce((a, b) => (a.record.exit.time <= b.record.exit.time ? a : b));
    expect(c.getState().saved?.nextHref).toBe(`/trades/${oldest.id}/answer`);
  });

  it('E25: 口座 B を選ぶ → 本文の accountId = B・写した資金と許容リスクは B', async () => {
    const B = account('acc-b', '口座 B', 3_000_000, 2);
    const { fake, c } = await opened([fillsRead(E1)], {
      accounts: [defaultAccount(1_000_000), B],
    });
    expect(c.getState().accountId).toBe('default');
    await c.pick([img()]);
    c.setAccount('acc-b');
    await c.submit();
    expect((posts(fake)[0]?.body as { accountId?: string } | undefined)?.accountId).toBe('acc-b');
    expect(fake.trades[0]?.snapshot).toMatchObject({ capitalYen: 3_000_000, riskTolerancePct: 2 });
  });

  it('時間帯を替えると覚え、取引の時刻が替わる（E18）', async () => {
    const unknown = E1.map((s) => ({ ...s, zone: 'unknown' as const }));
    const { c, zone } = await opened([fillsRead(unknown)]);
    await c.pick([img()]);
    expect(c.getState().model?.needsZone).toBe(true);
    const t0 = c.getState().model?.candidates[0]?.body.exit.time ?? 0;
    await c.setZone('gmt');
    expect(zone()).toBe('gmt');
    expect(c.getState().model?.candidates[0]?.body.exit.time).toBe(t0 + 9 * 3_600_000);
  });

  it('記録済みを読めなければ送らない・決まった文言', async () => {
    const { fake, c } = await opened([fillsRead(E1)], { fail: { 'GET /api/trades?range': 503 } });
    await c.pick([img()]);
    expect(c.getState().error).toBe(IMPORT_CHECK_FAILED);
    await c.submit();
    expect(posts(fake)).toHaveLength(0);
    expect(c.getState().phase).toBe('confirm');
  });
});
