// 約定の履歴から取り込む画面の通信と状態（ui/src/lib/fill-import-controller.ts。Issue #364 の AC-6・AC-9〜AC-11・AC-13〜AC-15、
// #392 の AC-2・AC-9〜AC-11・AC-13）。偽の API（tests/ui/helpers/fake-api.ts）と合成の CSV（tests/ui/helpers/fill-csv.ts）で通す。
// 時刻の時間帯が読めない行・オプションのポジションの行は、CSV の読み（#392 の PR-1）が作らないので、読みを差し替えて行を直に渡す。
// 値はすべて架空
import { describe, expect, it } from 'vitest';
import { ANSWER_KEYS, type StoredTrade } from '../../core/record';
import { parseQueue, pendingCount } from '../../ui/src/lib/answer-queue';
import type { FileRead, PickedFile } from '../../ui/src/lib/fill-csv';
import { selectedCandidates } from '../../ui/src/lib/fill-import';
import {
  createImportController,
  IMPORT_CHECK_FAILED,
  importDraftStatus,
} from '../../ui/src/lib/fill-import-controller';
import { pendingCountOf } from '../../ui/src/lib/review-units';
import { reviewModel } from '../../ui/src/lib/review-view';
import { account, defaultAccount } from './helpers/accounts';
import { createFakeApi, type FakeOptions } from './helpers/fake-api';
import { CSV_HEADERS, csvFile, csvText, picked, specCsv, utf8 } from './helpers/fill-csv';
import {
  E1,
  E2,
  E3,
  FILL_INSTRUMENTS,
  type FillSpec,
  fill,
  jstAt,
  OPT_E1,
  OPT_XYZ,
  type OptSpec,
  optSpec,
} from './helpers/fill-rows';
import { pngBytes } from './helpers/statement-rows';
import { STOCK_EX1, stockCsv, stockFile } from './helpers/stock-csv';
import { D1, INSTRUMENTS, L1, L2 } from './helpers/trade-examples';

/** FillSpec の並び → 約定の履歴の CSV のファイル */
const csvOf = (specs: readonly FillSpec[], name = 'fills.csv') => csvFile(specCsv(specs), name);
const tick = async (n = 50) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

/** 行を直に渡す読み（ファイルの名前「rows-<i>.csv」→ i 番目の行の並び） */
function rowsReader(images: readonly (readonly FillSpec[])[]): {
  readonly read: (file: PickedFile) => Promise<FileRead>;
  readonly files: (n?: number) => PickedFile[];
} {
  return {
    read: async (file) => {
      const i = Number(/rows-(\d+)\.csv/.exec(file.name)?.[1] ?? -1);
      const specs = images[i];
      return specs === undefined
        ? { kind: 'failed', reason: 'notFillCsv' }
        : { kind: 'fills', rows: specs.map(fill) };
    },
    files: (n = images.length) =>
      Array.from({ length: n }, (_, i) => picked(`rows-${i}.csv`, new Uint8Array())),
  };
}

async function opened(over: FakeOptions = {}, read?: (file: PickedFile) => Promise<FileRead>) {
  const fake = createFakeApi({
    instruments: [...FILL_INSTRUMENTS, ...INSTRUMENTS],
    accounts: [defaultAccount(1_000_000)],
    ...over,
  });
  let zone: string | null = null;
  const c = createImportController({
    api: fake.api,
    zoneMemory: {
      read: () => 'jst',
      write: (id) => {
        zone = id;
      },
    },
    ...(read ? { read } : {}),
  });
  await c.load();
  return { fake, c, zone: () => zone };
}

const posts = (fake: ReturnType<typeof createFakeApi>) =>
  fake.calls.filter((x) => x.method === 'POST' && x.path === '/api/trades');
const fillReads = (fake: ReturnType<typeof createFakeApi>) =>
  fake.calls.filter((x) => x.path === '/api/fill-reads');

describe('CSV を読む（#392 の AC-2・AC-9〜AC-11）', () => {
  it('AC-2: 例 #1 の CSV と PNG（#16）→ 確認まで進み、AI の読み取りの要求は 0 本・PNG は対応していない形式', async () => {
    const { fake, c } = await opened();
    await c.pick([csvOf(E1), picked('chart.png', pngBytes(1200, 800, 2000))]);
    const s = c.getState();
    expect(s.phase).toBe('confirm');
    expect(s.model?.candidates).toHaveLength(1);
    expect(s.unread).toEqual([{ reason: 'notCsv', files: [2], names: ['chart.png'] }]);
    expect(fillReads(fake)).toHaveLength(0);
    // 名前が .csv でも中身が画像なら約定の履歴の CSV として読めない
    await c.pick([picked('x.CSV', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xfd, 0xfe, 0xff]))]);
    expect(c.getState().unread).toEqual([{ reason: 'notFillCsv', files: [1], names: ['x.CSV'] }]);
    expect(fillReads(fake)).toHaveLength(0);
  });

  it('AC-9: #14（新規建単価の無い見出し）・#17（1.5 MiB・31 個）・読み込みの失敗の理由と番号', async () => {
    const { c } = await opened();
    const lacking = csvFile(
      csvText([], { headers: CSV_HEADERS.filter((h) => h !== '新規建単価') }),
    );
    const big = picked('big.csv', utf8('x'), 1.5 * 1_048_576);
    const broken: PickedFile = {
      name: 'broken.csv',
      size: 10,
      arrayBuffer: () => Promise.reject(new Error('x')),
    };
    await c.pick([lacking, big, broken]);
    expect(c.getState().unread).toEqual([
      { reason: 'notFillCsv', files: [1], names: [lacking.name] },
      { reason: 'tooLarge', files: [2], names: ['big.csv'] },
      { reason: 'unreadable', files: [3], names: ['broken.csv'] },
    ]);
    const one = csvOf(E1);
    await c.pick(Array.from({ length: 31 }, () => one));
    expect(c.getState().unread).toEqual([{ reason: 'overCap', files: [31], names: ['fills.csv'] }]);
    expect(c.getState().files).toBe(31);
    // 30 個とも同じ CSV（重なり）→ 取引 1 件
    expect(c.getState().model?.candidates).toHaveLength(1);
  });

  it('AC-10: #14 と #1 を一緒に選ぶ → #1 の取引 1 件が候補', async () => {
    const { c } = await opened();
    const lacking = csvFile(
      csvText([], { headers: CSV_HEADERS.filter((h) => h !== '新規建単価') }),
    );
    await c.pick([lacking, csvOf(E1)]);
    expect(c.getState().model?.candidates).toHaveLength(1);
    expect(c.getState().unread).toEqual([
      { reason: 'notFillCsv', files: [1], names: [lacking.name] },
    ]);
  });

  it('#393 の AC-10: 先物の約定の履歴と株の約定履歴（Shift_JIS）を 1 回に選ぶ → 読めなかったファイル 0・候補に両方', async () => {
    const { c } = await opened();
    await c.pick([csvOf(E1), stockFile(stockCsv(STOCK_EX1))]);
    const s = c.getState();
    expect(s.phase).toBe('confirm');
    expect(s.unread).toEqual([]);
    expect(s.model?.candidates).toHaveLength(2);
    expect(s.model?.candidates.filter((x) => x.body.exit.dateOnly === true)).toHaveLength(1);
  });

  it('AC-11: #15 見出しだけの CSV → 候補 0・読めなかったファイルに数えない', async () => {
    const { c } = await opened();
    await c.pick([csvFile(csvText([]))]);
    const s = c.getState();
    expect(s.phase).toBe('confirm');
    expect(s.model?.candidates).toEqual([]);
    expect(s.model?.skipped).toEqual([]);
    expect(s.unread).toEqual([]);
  });

  it('読み込み中は reading・キャンセルで選ぶ前に戻る（後から読み終えても反映しない）', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const slow: PickedFile = {
      name: 'slow.csv',
      size: 10,
      arrayBuffer: async () => {
        await gate;
        return utf8(specCsv(E1)).buffer as ArrayBuffer;
      },
    };
    const { c } = await opened();
    const p = c.pick([slow]);
    await tick();
    expect(c.getState().phase).toBe('reading');
    expect(c.hasInput()).toBe(false);
    c.cancelRead();
    release();
    await p;
    expect(c.getState().phase).toBe('pick');
    expect(c.getState().model).toBeNull();
  });
});

describe('記録済み（#364 の AC-6・#392 の AC-13）', () => {
  it('#19: E1 を取り込んだ後に同じ CSV → 記録済み 1・取り込む 0・POST 0 回・件数は同じ', async () => {
    const { fake, c } = await opened();
    await c.pick([csvOf(E1)]);
    await c.submit();
    expect(fake.trades).toHaveLength(1);
    const before = posts(fake).length;

    const again = createImportController({ api: fake.api });
    await again.load();
    await again.pick([csvOf(E1)]);
    const s = again.getState();
    expect(s.model?.candidates).toEqual([]);
    expect(s.model?.skipped).toEqual([{ kind: 'recorded', count: 1 }]);
    await again.submit();
    expect(posts(fake).length).toBe(before);
    expect(fake.trades).toHaveLength(1);
    expect(fillReads(fake)).toHaveLength(0);
  });
});

describe('保存（AC-10・AC-11・AC-14・AC-15）', () => {
  it('E22: E3 の (1) を外して取り込む → POST 1 回・本文は (2)', async () => {
    const { fake, c } = await opened();
    await c.pick([csvOf(E3)]);
    const [first, second] = c.getState().model?.candidates ?? [];
    c.toggle(first?.id ?? '');
    await c.submit();
    expect(posts(fake)).toHaveLength(1);
    expect(posts(fake)[0]?.body).toEqual(second?.body);
    expect(c.getState().saved?.saved).toBe(1);
  });

  it('E23: 2 件目の保存が失敗 → 保存済み 2・［もう一度］ で 3・重ならない', async () => {
    const { fake, c } = await opened({ tradePost: (n) => (n === 2 ? 503 : 'ok') });
    await c.pick([csvOf([...E1, ...E3])]);
    expect(c.getState().model?.candidates).toHaveLength(3);
    const ids = c.getState().model?.candidates.map((x) => x.id) ?? [];
    await c.submit();
    expect(c.getState().phase).toBe('saved');
    expect(c.getState().saved).toMatchObject({ saved: 2, failed: 1 });
    // 保存できなかった 1 件を画面に出す（#377 のデザインレビュー 8）
    expect(c.getState().saved?.failedItems.map((x) => x.id)).toEqual([ids[1]]);
    // 理由も持つ（503 = 受け付けなかった。#392 のデザインレビュー 3）
    expect(c.getState().saved?.failedReasons).toEqual({ [ids[1] as string]: 'other' });
    expect(fake.trades).toHaveLength(2);
    await c.submit();
    expect(c.getState().saved).toMatchObject({ saved: 3, failed: 0, failedItems: [] });
    expect(fake.trades).toHaveLength(3);
    const keys = fake.trades.map((t) => JSON.stringify([t.record.entries, t.record.exit]));
    expect(new Set(keys).size).toBe(3);
  });

  it('E23 届いたか分からない: 保存した後に通信の失敗 → ［もう一度］ は読み直して送らない', async () => {
    const { fake, c } = await opened({ tradePost: (n) => (n === 2 ? 'saveThenThrow' : 'ok') });
    await c.pick([csvOf([...E1, ...E3])]);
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
    const twice = csvOf([
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
    ]);
    const { fake, c } = await opened({ tradePost: (n) => (n === 2 ? 503 : 'ok') });
    await c.pick([twice]);
    expect(c.getState().model?.candidates).toHaveLength(2);
    await c.submit();
    expect(c.getState().saved).toMatchObject({ saved: 1, failed: 1 });
    expect(fake.trades).toHaveLength(1);
    await c.submit();
    expect(c.getState().saved).toMatchObject({ saved: 2, failed: 0 });
    expect(fake.trades).toHaveLength(2);
  });

  it('すべて解除 → 取り込む 0 件・すべて選択で戻る（デザイン 5）', async () => {
    const { c } = await opened();
    await c.pick([csvOf([...E1, ...E3])]);
    c.setAll(false);
    expect(c.getState().excluded.size).toBe(3);
    c.setAll(true);
    expect(c.getState().excluded.size).toBe(0);
  });

  it('書きかけの状態: 保存できなかった取引が残る間は入力中・全部保存したら終わり（N3）', async () => {
    const { c } = await opened({ tradePost: (n) => (n === 2 ? 503 : 'ok') });
    expect(importDraftStatus(c.getState(), c.hasInput())).toBe('empty');
    await c.pick([csvOf([...E1, ...E3])]);
    expect(importDraftStatus(c.getState(), c.hasInput())).toBe('input');
    await c.submit();
    expect(importDraftStatus(c.getState(), c.hasInput())).toBe('input');
    await c.submit();
    expect(importDraftStatus(c.getState(), c.hasInput())).toBe('done');
  });

  it('同じ鍵の 2 件: 届いたか分からない 1 件 → ［もう一度］ は送らない（2 件のまま。N1）', async () => {
    const twice = csvOf([
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
    ]);
    const { fake, c } = await opened({ tradePost: (n) => (n === 2 ? 'saveThenThrow' : 'ok') });
    await c.pick([twice]);
    await c.submit();
    expect(fake.trades).toHaveLength(2);
    const sent = posts(fake).length;
    await c.submit();
    expect(posts(fake).length).toBe(sent);
    expect(c.getState().saved).toMatchObject({ saved: 2, failed: 0 });
  });

  it('確認の後にほかの画面で同じ取引を保存 → 初回は送らず記録済みに数える（N5）', async () => {
    const { fake, c } = await opened();
    await c.pick([csvOf([...E1, ...E2])]);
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
    const { fake, c } = await opened({ trades: answered });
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
    await c.pick([csvOf([...E1, ...E2])]);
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
    const { fake, c } = await opened({ accounts: [defaultAccount(1_000_000), B] });
    expect(c.getState().accountId).toBe('default');
    await c.pick([csvOf(E1)]);
    c.setAccount('acc-b');
    await c.submit();
    expect((posts(fake)[0]?.body as { accountId?: string } | undefined)?.accountId).toBe('acc-b');
    expect(fake.trades[0]?.snapshot).toMatchObject({ capitalYen: 3_000_000, riskTolerancePct: 2 });
  });

  it('時間帯を替えると覚え、取引の時刻が替わる（E18）', async () => {
    // 時間帯の読めない時刻は CSV からは出ない（日本時間）。行を直に渡す
    const r = rowsReader([E1.map((s) => ({ ...s, zone: 'unknown' as const }))]);
    const { c, zone } = await opened({}, r.read);
    await c.pick(r.files());
    expect(c.getState().model?.needsZone).toBe(true);
    const t0 = c.getState().model?.candidates[0]?.body.exit.time ?? 0;
    await c.setZone('gmt');
    expect(zone()).toBe('gmt');
    expect(c.getState().model?.candidates[0]?.body.exit.time).toBe(t0 + 9 * 3_600_000);
  });

  it('記録済みを読めなければ送らない・決まった文言', async () => {
    const { fake, c } = await opened({ fail: { 'GET /api/trades?range': 503 } });
    await c.pick([csvOf(E1)]);
    expect(c.getState().error).toBe(IMPORT_CHECK_FAILED);
    await c.submit();
    expect(posts(fake)).toHaveLength(0);
    expect(c.getState().phase).toBe('confirm');
  });
});

// ── オプションのポジション（Issue #377 の AC-6・AC-15）。値はすべて架空 ──

/** E2（#377）: E1 に 12/05 の C38000 の調整の足 */
const OPT_E2: readonly OptSpec[] = [
  ...OPT_E1,
  { at: '2026-12-05 11:00', kind: 'openSell', pc: 'call', strike: 38000, qty: 1, price: 80 },
  { at: '2026-12-10 14:00', kind: 'closeBuy', pc: 'call', strike: 38000, qty: 1, price: 30 },
];
/** 別の画像の 2 件目のポジション（12/14 に建てて 12/16 に決済） */
const OPT_LATER: readonly OptSpec[] = [
  { at: '2026-12-14 10:00', kind: 'openSell', strike: 35500, qty: 1, price: 70, fee: 300 },
  {
    at: '2026-12-16 10:00',
    kind: 'closeBuy',
    strike: 35500,
    qty: 1,
    price: 30,
    pnl: 39_700,
    fee: 300,
  },
];

describe('オプションのポジション（#377 の AC-6・AC-15）', () => {
  // オプションの CSV の行は #392 の PR-1 の間は取り込まない。ポジションの組み方・確認の画面の検査は行を直に渡す
  const withOption = async (images: readonly (readonly FillSpec[])[]) => {
    const r = rowsReader(images);
    const o = await opened({ instruments: [...FILL_INSTRUMENTS, OPT_XYZ, ...INSTRUMENTS] }, r.read);
    return { ...o, files: r.files };
  };

  it('AC-15: 先物とオプションの混ざった 2 枚 → ［取り込む］ 1 回で確認の件数と同じだけ振り返り待ちで保存・ポジションの本文は向き・原資産の価格なし', async () => {
    const { fake, c, files } = await withOption([
      [...E1, ...OPT_E1.map(optSpec)],
      [...E2, ...OPT_LATER.map(optSpec)],
    ]);
    await c.pick(files());
    const s = c.getState();
    expect(s.model?.candidates).toHaveLength(2);
    expect(s.model?.positions).toHaveLength(2);
    expect(s.model?.skipped).toEqual([]);
    await c.submit();
    expect(c.getState().saved).toMatchObject({ saved: 4, failed: 0 });
    expect(posts(fake)).toHaveLength(4);
    const legBodies = posts(fake)
      .map((x) => x.body as Record<string, unknown>)
      .filter((b) => Array.isArray(b.legs));
    expect(legBodies).toHaveLength(2);
    for (const b of legBodies) {
      expect(b.pendingReview).toBe(true);
      expect(b.source).toBe('statement');
      expect(b).not.toHaveProperty('side');
      expect((b.entries as Record<string, unknown>[])[0]).not.toHaveProperty('price');
      expect(b.exit as Record<string, unknown>).not.toHaveProperty('price');
      for (const k of ANSWER_KEYS) expect(b).not.toHaveProperty(k);
    }
    expect(legBodies.map((b) => b.statementPnlYen)).toEqual([58_000, 39_700]);
    expect(fake.trades.every((t) => t.record.pendingReview === true)).toBe(true);
  });

  it('AC-6: 分ける・入れる で組み直し、時間帯を替えると元に戻る。取り込まないの印は残る候補だけ', async () => {
    const unknown = OPT_E2.map((r) => optSpec({ ...r, zone: 'unknown' }));
    const { c, files } = await withOption([unknown]);
    await c.pick(files());
    const base = c.getState().model?.positions[0];
    expect(base?.body.legs).toHaveLength(3);
    const l3 = base?.view.legs[2]?.key as string;
    c.split(base?.id as string, l3);
    expect(c.getState().model?.positions.map((p) => p.body.legs?.length)).toEqual([2, 1]);
    const child = c.getState().model?.positions[1]?.id as string;
    c.toggle(child);
    expect(c.getState().excluded.has(child)).toBe(true);
    // 入れ直すと分けたポジションは無くなり、その印も消える
    c.merge(base?.id as string);
    expect(c.getState().model?.positions.map((p) => p.body.legs?.length)).toEqual([3]);
    expect(c.getState().excluded.size).toBe(0);
    c.split(base?.id as string, l3);
    expect(c.getState().model?.positions).toHaveLength(2);
    await c.setZone('gmt');
    expect(c.getState().model?.positions.map((p) => p.body.legs?.length)).toEqual([3]);
    // 足が 1 本のポジション・入れる先の無いポジションの操作は何もしない
    c.merge(base?.id as string);
    expect(c.getState().model?.positions).toHaveLength(1);
  });

  it('取り込まないにしたポジションを分けると、分けた側も取り込まないのまま（コードレビュー 6）', async () => {
    const { fake, c, files } = await withOption([OPT_E2.map(optSpec)]);
    await c.pick(files());
    const base = c.getState().model?.positions[0];
    if (!base) throw new Error('ポジションが無い');
    c.toggle(base.id);
    c.split(base.id, base.view.legs[2]?.key as string);
    const ids = c.getState().model?.positions.map((p) => p.id) ?? [];
    expect(ids).toHaveLength(2);
    expect(ids.every((id) => c.getState().excluded.has(id))).toBe(true);
    // 取り込む候補が 0 件なので送らない
    await c.submit();
    expect(posts(fake)).toHaveLength(0);
  });

  it('分ける・入れるの後は知らせ（lastEdit）と ［元に戻す］。戻すと前の組み方・間に別の組み直しがあれば戻さない', async () => {
    const { c, files } = await withOption([OPT_E2.map(optSpec)]);
    await c.pick(files());
    const base = c.getState().model?.positions[0];
    if (!base) throw new Error('ポジションが無い');
    const l3 = base.view.legs[2]?.key as string;
    c.split(base.id, l3);
    expect(c.getState().lastEdit).toEqual({ kind: 'split', position: base.id, legs: 1 });
    // 分けたのは押した足だけ（残りの 2 本は元のポジションに残る）
    expect(c.getState().model?.positions.map((p) => p.view.legs.map((l) => l.key))).toEqual([
      base.view.legs.slice(0, 2).map((l) => l.key),
      [l3],
    ]);
    c.undoEdit();
    expect(c.getState().lastEdit).toBeUndefined();
    expect(c.getState().model?.positions.map((p) => p.body.legs?.length)).toEqual([3]);
    expect(c.getState().model?.positions[0]?.id).toBe(base.id);
    // 入れるも同じ
    c.split(base.id, l3);
    c.merge(base.id);
    expect(c.getState().lastEdit).toEqual({ kind: 'merge', position: base.id, legs: 1 });
    c.undoEdit();
    expect(c.getState().model?.positions.map((p) => p.body.legs?.length)).toEqual([2, 1]);
    // シートを閉じたら知らせを忘れ、戻さない
    c.split(base.id, base.view.legs[1]?.key as string);
    c.dismissEdit();
    expect(c.getState().lastEdit).toBeUndefined();
    c.undoEdit();
    expect(c.getState().model?.positions).toHaveLength(3);
    // 時間帯を替えて組み直したら知らせは無し
    const p0 = c.getState().model?.positions[0];
    c.merge(p0?.id as string);
    expect(c.getState().lastEdit?.kind).toBe('merge');
    await c.setZone('gmt');
    expect(c.getState().lastEdit).toBeUndefined();
  });

  it('分けたポジションを外して取り込むと、残りだけを保存する', async () => {
    const { fake, c, files } = await withOption([OPT_E2.map(optSpec)]);
    await c.pick(files());
    const base = c.getState().model?.positions[0];
    if (!base) throw new Error('ポジションが無い');
    c.split(base.id, base.view.legs[2]?.key as string);
    c.toggle(c.getState().model?.positions[1]?.id as string);
    await c.submit();
    expect(posts(fake)).toHaveLength(1);
    expect((posts(fake)[0]?.body as { legs?: unknown[] } | undefined)?.legs).toHaveLength(2);
  });
});

// ── パスワード付きの PDF を確認の段から聞き直したとき（#391 の再レビュー R1）。読みを差し替えて、locked-N の名前のファイルは
// 鍵が要り（パスワード fake-pw で images[N] の行が開く）、ほかは rowsReader と同じ。値はすべて架空 ──
describe('聞き直して開けても外した印と分け方を保つ（#391 の再レビュー R1）', () => {
  const lockedReader = (images: readonly (readonly FillSpec[])[]) => {
    const rows = rowsReader(images);
    const read = async (file: PickedFile): Promise<FileRead> => {
      const m = /locked-(\d+)/.exec(file.name);
      if (m === null) return rows.read(file);
      const specs = images[Number(m[1])] ?? [];
      return {
        kind: 'locked',
        unlock: async (pw) =>
          pw === 'fake-pw' ? { kind: 'fills', rows: specs.map(fill) } : 'wrong',
      };
    };
    return read;
  };
  const withLocked = async (images: readonly (readonly FillSpec[])[]) =>
    opened({ instruments: [...FILL_INSTRUMENTS, OPT_XYZ, ...INSTRUMENTS] }, lockedReader(images));

  it('前に鍵の要る PDF があっても、開けた後に外した取引・分けたポジションの ID は同じで、印と直しは残り知らせは出ない', async () => {
    const { c } = await withLocked([E3, [...E1, ...OPT_E2.map(optSpec)]]);
    await c.pick([
      picked('locked-0.pdf', new Uint8Array()),
      picked('rows-1.csv', new Uint8Array()),
    ]);
    await c.skipPassword();
    let s = c.getState();
    const trade = s.model?.candidates[0]?.id as string;
    const base = s.model?.positions[0];
    if (!base) throw new Error('position');
    c.split(base.id, base.view.legs[2]?.key as string);
    const child = c.getState().model?.positions[1]?.id as string;
    c.toggle(trade);
    c.toggle(child);
    c.askPassword();
    await c.submitPassword('fake-pw');
    s = c.getState();
    expect(s.phase).toBe('confirm');
    expect(s.unread).toEqual([]);
    // E3 の取引が足され、外した取引と分けたポジションはそのまま
    expect(s.model?.candidates.length).toBeGreaterThan(1);
    expect(s.model?.positions.map((p) => p.body.legs?.length)).toEqual([2, 1]);
    expect(s.model?.positions[1]?.id).toBe(child);
    expect([...s.excluded].sort()).toEqual([trade, child].sort());
    expect(s.restored).toBeUndefined();
  });

  it('保てなかった印があれば数を知らせる（同じ約定が開けた PDF にもあって、代表の行が替わった）', async () => {
    const { c } = await withLocked([E1, E1]);
    await c.pick([
      picked('locked-0.pdf', new Uint8Array()),
      picked('rows-1.csv', new Uint8Array()),
    ]);
    await c.skipPassword();
    const id = c.getState().model?.candidates[0]?.id as string;
    c.toggle(id);
    c.askPassword();
    await c.submitPassword('fake-pw');
    const s = c.getState();
    expect(s.model?.candidates).toHaveLength(1);
    // 重なりの代表は前のファイル（開けた PDF）の行に替わり、ID が替わる → 印は外れ、数を知らせる（黙って戻さない）
    expect(s.model?.candidates[0]?.id).not.toBe(id);
    expect(s.excluded.size).toBe(0);
    expect(s.restored).toEqual({ excluded: 1, edits: 0 });
    // 選び直すと知らせは消える
    await c.pick([picked('rows-1.csv', new Uint8Array())]);
    expect(c.getState().restored).toBeUndefined();
  });
});

// ── 一覧に無い名前から足す銘柄（Issue #390 の AC-3〜AC-6・KEEP-1）。銘柄の一覧は空・口座は円の口座 1 つ ──

describe('追加する銘柄の保存（#390）', () => {
  const instPosts = (fake: ReturnType<typeof createFakeApi>) =>
    fake.calls.filter((x) => x.method === 'POST' && x.path === '/api/instruments');
  const zPair = (sym: string, at: [string, string]): FillSpec[] => [
    { kind: 'openSell', at: at[0], price: 100, qty: 1, symbol: sym },
    { kind: 'closeBuy', at: at[1], price: 99, qty: 1, symbol: sym, pnl: 10 },
  ];
  const E1Z = zPair('先物Z 27年03月限', ['09:00', '10:00']);
  const E6: FillSpec[] = [
    ...zPair('指数CFD-A', ['11:00', '11:30']),
    ...zPair('指数CFD-A', ['12:00', '12:30']),
    ...zPair('商品CFD-B', ['13:00', '13:30']),
  ];
  const E7: OptSpec[] = [
    { at: '2026-12-01 10:00', kind: 'openBuy', underlying: '指数Z', strike: 100, qty: 1, price: 5 },
    {
      at: '2026-12-02 10:00',
      kind: 'closeSell',
      underlying: '指数Z',
      strike: 100,
      qty: 1,
      price: 7,
      pnl: 2000,
    },
  ];
  const raced = {
    id: 'i-raced',
    name: '先物Z',
    underlyingKind: 'other' as const,
    productForm: 'future' as const,
    priceCurrency: null,
    multiplier: 1,
    quantityStep: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  async function start(images: readonly (readonly FillSpec[])[], over: FakeOptions = {}) {
    const r = rowsReader(images);
    const o = await opened({ instruments: [], ...over }, r.read);
    await o.c.pick(r.files());
    return o;
  }
  const ids = (fake: ReturnType<typeof createFakeApi>) =>
    posts(fake).map((x) => (x.body as { instrumentId: string }).instrumentId);
  const bodyOf = (x: { body?: unknown }) => x.body as Record<string, unknown>;

  it('E3: 乗数・価格の通貨が空 → 銘柄の追加 1 回（名前と当てた欄だけ）→ その ID で取引 1 件', async () => {
    const { fake, c } = await start([E1Z]);
    expect(c.getState().model?.additions.map((a) => a.name)).toEqual(['先物Z']);
    await c.submit();
    expect(instPosts(fake).map(bodyOf)).toEqual([
      { name: '先物Z', underlying: 'Z', underlyingKind: 'other', productForm: 'future' },
    ]);
    const id = fake.instruments.find((i) => i.name === '先物Z')?.id;
    expect(ids(fake)).toEqual([id]);
    expect(bodyOf(posts(fake)[0] ?? {}).contractMonth).toBe('2027-03');
    // 銘柄の追加は取引より先
    const order = fake.calls
      .filter((x) => x.method === 'POST')
      .map((x) => x.path)
      .filter((p) => p === '/api/instruments' || p === '/api/trades');
    expect(order).toEqual(['/api/instruments', '/api/trades']);
    expect(c.getState().saved).toMatchObject({ saved: 1, failed: 0 });
    // 足した銘柄は一覧に残り、保存の後の組み直しでは追加する銘柄が無い
    expect(c.getState().instruments.map((i) => i.name)).toEqual(['先物Z']);
    expect(c.getState().model?.additions).toEqual([]);
  });

  it('E4: 乗数 1000・JPY → 本文に入れ、保存した取引の写した乗数も 1000', async () => {
    const { fake, c } = await start([E1Z]);
    const id = c.getState().model?.additions[0]?.id as string;
    c.setAddition(id, 'multiplier', '1000');
    c.setAddition(id, 'priceCurrency', 'JPY');
    await c.submit();
    expect(bodyOf(instPosts(fake)[0] ?? {})).toMatchObject({
      multiplier: 1000,
      priceCurrency: 'JPY',
    });
    expect(c.savedTrades()[0]?.snapshot.instrument.multiplier).toBe(1000);
  });

  it('#428（#390 の E5 を上書き）: 先物で価格の通貨だけ → 乗数を送らずに銘柄を足し（API の既定 1）、取引も送る', async () => {
    const { fake, c } = await start([E1Z]);
    const id = c.getState().model?.additions[0]?.id as string;
    c.setAddition(id, 'priceCurrency', 'USD');
    await c.submit();
    expect(instPosts(fake)).toHaveLength(1);
    const body = bodyOf(instPosts(fake)[0] ?? {});
    expect(body).toMatchObject({ priceCurrency: 'USD' });
    expect(body).not.toHaveProperty('multiplier');
    expect(posts(fake)).toHaveLength(1);
    expect(c.savedTrades()[0]?.snapshot.instrument.multiplier).toBe(1);
    expect(c.savedTrades()[0]?.snapshot.instrument.priceCurrency).toBe('USD');
  });

  it('乗数の形の誤り（0）→ 押しても銘柄を足さず取引も送らない（主のボタンの理由は fill-import-view.test）', async () => {
    const { fake, c } = await start([E1Z]);
    const id = c.getState().model?.additions[0]?.id as string;
    c.setAddition(id, 'multiplier', '0');
    c.setAddition(id, 'priceCurrency', 'USD');
    await c.submit();
    expect(instPosts(fake)).toHaveLength(0);
    expect(posts(fake)).toHaveLength(0);
    expect(c.getState().saved).toMatchObject({ saved: 0, failed: 1 });
    expect(Object.values(c.getState().saved?.failedReasons ?? {})).toEqual(['instrument']);
  });

  it('E7: オプションは乗数が入るまで送らない・1000 を入れると商品の形 オプション・乗数 1000・JPY で足す', async () => {
    const { fake, c } = await start([E7.map(optSpec)]);
    const m = c.getState().model;
    expect(m?.positions[0]?.awaiting).toBe('multiplier');
    await c.submit();
    expect(instPosts(fake)).toHaveLength(0);
    expect(c.getState().phase).toBe('confirm');
    const id = m?.additions[0]?.id as string;
    c.setAddition(id, 'multiplier', '1000');
    expect(c.getState().model?.positions[0]?.awaiting).toBeUndefined();
    await c.submit();
    expect(instPosts(fake).map(bodyOf)).toEqual([
      {
        name: '指数Zオプション',
        underlying: '指数Z',
        productForm: 'option',
        multiplier: 1000,
        priceCurrency: 'JPY',
      },
    ]);
    const optId = fake.instruments.find((i) => i.name === '指数Zオプション')?.id;
    expect(ids(fake)).toEqual([optId]);
    expect(c.savedTrades()[0]?.snapshot.instrument).toMatchObject({
      productForm: 'option',
      multiplier: 1000,
      priceCurrency: 'JPY',
    });
  });

  it('E8: 「商品CFD-B」の行だけ解除 → 銘柄の追加は 2 回（先物Z・指数CFD-A）', async () => {
    const { fake, c } = await start([[...E1Z, ...E6]]);
    const s = c.getState();
    const b = s.model?.additions.find((a) => a.name === '商品CFD-B');
    expect(s.model?.additions.map((a) => a.name)).toEqual(['先物Z', '指数CFD-A', '商品CFD-B']);
    for (const id of b?.candidates ?? []) c.toggle(id);
    await c.submit();
    expect(instPosts(fake).map((x) => bodyOf(x).name)).toEqual(['先物Z', '指数CFD-A']);
    expect(posts(fake)).toHaveLength(3);
    expect(c.getState().saved).toMatchObject({ saved: 3, failed: 0 });
  });

  it('E9: 銘柄の追加が 409（ほかの端末が先に足した）→ 一覧を取り直してその ID で保存・銘柄は 1 つ', async () => {
    const { fake, c } = await start([E1Z], { conflictOnce: raced });
    await c.submit();
    expect(fake.instruments.filter((i) => i.name === '先物Z')).toHaveLength(1);
    expect(ids(fake)).toEqual(['i-raced']);
    expect(c.getState().saved).toMatchObject({ saved: 1, failed: 0 });
  });

  it('E9 の続き: 409 の先の銘柄に同じ取引が記録済み → 送らずに記録済み 1 件', async () => {
    const { fake, c } = await start([E1Z]);
    const body = c.getState().model?.candidates[0]?.body;
    // 確認の後にほかの端末で「先物Z」が足され、同じ取引が記録された（銘柄の追加は同じ名前で 409 になる）
    fake.instruments.push(raced);
    const res = await fake.api('/api/trades', {
      method: 'POST',
      body: JSON.stringify({ ...body, instrumentId: 'i-raced' }),
    });
    expect(res.status).toBe(201);
    const before = posts(fake).length;
    await c.submit();
    expect(posts(fake)).toHaveLength(before);
    expect(c.getState().saved).toMatchObject({ saved: 0, failed: 0, recorded: 1 });
  });

  it('E9 の続き（F1）: 409 の先がオプションでない形の同じ名前の銘柄 → 記録済みにせず「銘柄を追加できませんでした」', async () => {
    const { fake, c } = await start([E7.map(optSpec)], {
      conflictOnce: { ...raced, id: 'i-spot', name: '指数Zオプション', productForm: 'spotCfd' },
    });
    const id = c.getState().model?.additions[0]?.id as string;
    c.setAddition(id, 'multiplier', '1000');
    expect(selectedCandidates(c.getState().model, c.getState().excluded)).toHaveLength(1);
    await c.submit();
    expect(posts(fake)).toHaveLength(0);
    const s = c.getState().saved;
    expect(s).toMatchObject({ saved: 0, failed: 1, recorded: 0 });
    expect(Object.values(s?.failedReasons ?? {})).toEqual(['instrument']);
  });

  it('F4: ［すべて解除］ は乗数待ちの候補に印を付けない → 乗数を入れると選んだ状態で数に入る', async () => {
    const { c } = await start([[...E1Z], E7.map(optSpec)]);
    expect(selectedCandidates(c.getState().model, c.getState().excluded)).toHaveLength(1);
    c.setAll(false);
    expect(selectedCandidates(c.getState().model, c.getState().excluded)).toHaveLength(0);
    const opt = c.getState().model?.additions.find((a) => a.create.productForm === 'option');
    c.setAddition(opt?.id as string, 'multiplier', '1000');
    const sel = selectedCandidates(c.getState().model, c.getState().excluded);
    expect(sel.map((x) => x.kind)).toEqual(['position']);
  });

  it('E10: 銘柄の追加が 500 → 取引を送らず 1 件を保存できなかった（銘柄を追加できませんでした）。［もう一度］ で銘柄から送り直して保存', async () => {
    const { fake, c } = await start([E1Z], { failOnce: { 'POST /api/instruments': 500 } });
    await c.submit();
    expect(posts(fake)).toHaveLength(0);
    const s = c.getState();
    expect(s.saved).toMatchObject({ saved: 0, failed: 1 });
    expect(Object.values(s.saved?.failedReasons ?? {})).toEqual(['instrument']);
    expect(c.getState().model?.additions).toHaveLength(1);
    await c.submit();
    expect(instPosts(fake)).toHaveLength(2);
    expect(posts(fake)).toHaveLength(1);
    expect(c.getState().saved).toMatchObject({ saved: 1, failed: 0 });
  });

  it('銘柄の追加でログインが切れた → 取引を送らず auth と stopped', async () => {
    const { fake, c } = await start([[...E1Z, ...E6]], {
      failOnce: { 'POST /api/instruments': 401 },
    });
    await c.submit();
    expect(instPosts(fake)).toHaveLength(1);
    expect(posts(fake)).toHaveLength(0);
    const reasons = Object.values(c.getState().saved?.failedReasons ?? {});
    expect(reasons.filter((r) => r === 'auth')).toHaveLength(1);
    expect(reasons.filter((r) => r === 'stopped')).toHaveLength(3);
    expect(c.getState().errorKind).toBe('auth');
  });

  it('E11・KEEP-1: 一覧に「先物Z」がある → 銘柄の追加を送らない', async () => {
    const z = { ...raced, id: 'i-z' };
    const { fake, c } = await start([E1Z], { instruments: [z] });
    expect(c.getState().model?.additions).toEqual([]);
    await c.submit();
    expect(instPosts(fake)).toHaveLength(0);
    expect(ids(fake)).toEqual(['i-z']);
  });

  it('打った値は選び直すと空。打った文字が同じ数なら組み直さない', async () => {
    const r = rowsReader([E1Z]);
    const { c } = await opened({ instruments: [] }, r.read);
    await c.pick(r.files());
    const id = c.getState().model?.additions[0]?.id as string;
    c.setAddition(id, 'multiplier', '1000');
    const model = c.getState().model;
    c.setAddition(id, 'multiplier', '1,000');
    expect(c.getState().model).toBe(model);
    expect(c.getState().additionTexts[id]?.multiplier).toBe('1,000');
    await c.pick(r.files());
    expect(c.getState().additionTexts).toEqual({});
  });
});

describe('保存した取引のチャートを裏で作り始める（#439・C130 の AC-1・AC-7）', () => {
  it('保存が 0 件でも空で呼ぶ（前の取り込みの件数を出し続けない）', async () => {
    const fake = createFakeApi({
      instruments: [...FILL_INSTRUMENTS, ...INSTRUMENTS],
      accounts: [defaultAccount(1_000_000)],
    });
    const passed: number[] = [];
    const c = createImportController({
      api: async (path, init) =>
        path === '/api/trades' && init?.method === 'POST'
          ? new Response('{}', { status: 503 })
          : fake.api(path, init),
      zoneMemory: { read: () => 'jst', write: () => {} },
      onSaved: (ts) => passed.push(ts.length),
    });
    await c.load();
    await c.pick([csvOf([...E1, ...E2])]);
    await tick();
    await c.submit();
    await tick();
    expect(c.getState().saved?.saved).toBe(0);
    expect(passed).toEqual([0]);
  });

  it('保存できた分だけを 1 回で渡し、［もう一度］ は増えた分だけ。保存の結果は待たせない', async () => {
    const fake = createFakeApi({
      instruments: [...FILL_INSTRUMENTS, ...INSTRUMENTS],
      accounts: [defaultAccount(1_000_000)],
      chartMake: () => null,
    });
    let posts = 0;
    const passed: StoredTrade[][] = [];
    const retries: boolean[] = [];
    const c = createImportController({
      api: async (path, init) => {
        if (path === '/api/trades' && init?.method === 'POST' && ++posts === 2) {
          return new Response('{}', { status: 503 });
        }
        return fake.api(path, init);
      },
      zoneMemory: { read: () => 'jst', write: () => {} },
      onSaved: (ts, retry) => {
        passed.push([...ts]);
        retries.push(retry);
      },
    });
    await c.load();
    await c.pick([csvOf([...E1, ...E2, ...E3])]);
    await tick();
    const s = c.getState();
    const n = selectedCandidates(s.model, s.excluded).length;
    expect(n).toBeGreaterThan(1);
    await c.submit();
    await tick();
    expect(c.getState().phase).toBe('saved');
    expect(passed.map((x) => x.length)).toEqual([n - 1]);
    expect(passed[0]?.every((t) => t.chartSources === true)).toBe(true);
    await c.submit();
    await tick();
    expect(passed.map((x) => x.length)).toEqual([n - 1, 1]);
    expect(retries).toEqual([false, true]);
  });
});
