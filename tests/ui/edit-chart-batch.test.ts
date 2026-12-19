// 編集の画面のチャートの枠で複数枚を選ぶ（#301・設計書 C87）: Issue の例 #9・#10 と ［キャンセル］。偽の記録の API と偽の描き直し。
// 画像・値はすべて架空
import { describe, expect, it } from 'vitest';
import type { AnsweredTrade } from '../../core/record';
import { BATCH_SAVE_NOTICE } from '../../ui/src/lib/batch-read';
import { keptTimeframeText } from '../../ui/src/lib/chart-slots';
import { createEditController } from '../../ui/src/lib/edit-controller';
import { createFakeApi, type ReadScript } from './helpers/fake-api';
import { blobOf, fakePreview, pngBytes, preparedImage } from './helpers/statement-rows';
import { L1, pngHead, stored, US30 } from './helpers/trade-examples';

const PNG = { contentType: 'image/png' as const, size: 120 };
/** H1: L1 にエントリー時だけ 4 時間足のチャート */
const H1: AnsweredTrade = stored(
  'h1',
  { ...L1.record, entryChartTimeframe: '4h' },
  { charts: { entry: PNG } },
);
/** H2: L1 に決済時だけ 4 時間足のチャート */
const H2: AnsweredTrade = stored(
  'h2',
  { ...L1.record, exitChartTimeframe: '4h' },
  { charts: { exit: PNG } },
);

/** 画像は大きさで見分け、時間足の読み取りの答えを画像に結び付ける（同時に送るので届く順によらない） */
const P = 2002;
const Q = 2003;
const img = (size = 2048) => blobOf(pngBytes(1200, 800, size));
const tf = (timeframe: string | null): ReadScript => ({
  status: 200,
  body: { kind: 'chart', timeframe },
});
const tick = async (n = 50) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

async function opened(
  t: AnsweredTrade,
  chartReads: readonly ReadScript[],
  bySize?: Readonly<Record<number, string | null>>,
) {
  const fake = createFakeApi({
    trades: [t],
    instruments: [US30],
    chartReads,
    chartData: Object.fromEntries(
      Object.keys(t.charts ?? {}).map((s) => [`${t.id}-${s}`, pngHead(1200, 800)]),
    ),
  });
  const c = createEditController({
    api: async (path, init) => {
      const n = init?.body instanceof Uint8Array ? init.body.length : -1;
      if (path === '/api/chart-reads' && bySize && n in bySize) {
        await fake.api(path, init);
        return new Response(JSON.stringify({ kind: 'chart', timeframe: bySize[n] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return fake.api(path, init);
    },
    id: t.id,
    prepare: async (file) => ({
      ok: true,
      image: { ...preparedImage(fakePreview()), bytes: pngBytes(1200, 800, file.size) },
    }),
    preview: async () => fakePreview(),
  });
  await c.load();
  return { fake, c };
}
const writes = (fake: ReturnType<typeof createFakeApi>) =>
  fake.calls.filter((x) => x.method !== 'GET' && x.path !== '/api/chart-reads');

describe('編集の画面のチャートの枠で複数枚を選ぶ（#301）', () => {
  it('例 #9・AC-9: 差し替えの印・前の時間足の扱いは 1 枚の差し替えと同じ。保存は PUT 1 回で 2 枚', async () => {
    const { fake, c } = await opened(H1, [], { [P]: null, [Q]: '1h' });
    fake.holdChartReads();
    const p = c.setCharts('entry', [img(P), img(Q)]);
    await tick();
    // 読んでいる間は保存しない（帯の文はスクショの読み取り中）
    expect(c.getState().batch?.source).toBe('charts');
    expect(c.getState().read.canSave).toBe(false);
    expect(c.getState().read.notice).toBe(BATCH_SAVE_NOTICE);
    expect(c.getState().charts?.entry?.stored).toBe(true);
    fake.releaseChartReads();
    await p;
    const s = c.getState();
    expect(s.batch).toBeUndefined();
    expect(s.charts?.entry).toMatchObject({ phase: 'ready', replaced: true });
    expect(s.charts?.entry?.stored).toBeUndefined();
    expect(s.draft.entryChartTimeframe).toBe('4h');
    expect(s.charts?.entry?.readNote).toBe(keptTimeframeText('4h'));
    expect(s.charts?.exit).toMatchObject({ phase: 'ready', readMark: true });
    expect(s.draft.exitChartTimeframe).toBe('1h');
    expect(writes(fake)).toEqual([]);
    await c.save();
    const w = writes(fake);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ method: 'PUT', path: '/api/trades/h1' });
    expect([...(w[0]?.parts ?? [])].sort()).toEqual(['entryChart', 'exitChart', 'record']);
  });

  it('例 #10・AC-10: 保存で削除した枠には入れず、追加 1 へ', async () => {
    const { c } = await opened(H2, [tf('4h'), tf('1d')]);
    c.removeChart('exit');
    await c.setCharts('entry', [img(), img()]);
    const s = c.getState();
    expect(s.charts?.entry).toMatchObject({ phase: 'ready' });
    expect(s.charts?.exit?.phase).toBe('removed');
    expect(s.extras).toEqual([{ slot: 'x1', timeframe: '1d', note: '' }]);
    expect(s.draft.entryChartTimeframe).toBe('4h');
  });

  it('［キャンセル］ → 保存済みのチャートと時間足のまま', async () => {
    const { fake, c } = await opened(H1, [tf('1d'), tf('1h')]);
    fake.holdChartReads();
    const p = c.setCharts('entry', [img(), img()]);
    await tick();
    c.cancelBatch();
    fake.releaseChartReads();
    await p;
    await tick();
    const s = c.getState();
    expect(s.batch).toBeUndefined();
    expect(s.charts?.entry).toMatchObject({ phase: 'ready', stored: true });
    expect(s.charts?.exit).toBeUndefined();
    expect(s.draft.entryChartTimeframe).toBe('4h');
    expect(s.read.notice).not.toBe(BATCH_SAVE_NOTICE);
  });
});
