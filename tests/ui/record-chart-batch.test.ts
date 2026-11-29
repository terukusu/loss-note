// チャートの枠の選び直し・追加で複数枚を選ぶ（#301・設計書 C87）: 偽の API と偽の描き直しで記録する画面の controller を通して、
// Issue の例の表 #1〜#8 を確かめる。値はすべて架空。画像は大きさで見分ける（チャート P = 2,002 B・Q = 2,003 B・R = 3,003 B・
// S = 3,004 B・T = 3,005 B、明細 A = 1,001 B。描き直しは大きさをそのまま送る。描き直せない画像は 999 B）
import { describe, expect, it } from 'vitest';
import type { InstrumentRecord } from '../../core/record';
import { batchRowView } from '../../ui/src/lib/batch-read';
import { CHART_READ_MSG } from '../../ui/src/lib/chart-read';
import { createRecordController } from '../../ui/src/lib/record-controller';
import type { ApiFn } from '../../ui/src/lib/request';
import { defaultAccount } from './helpers/accounts';
import { createFakeApi, type ReadScript } from './helpers/fake-api';
import { US30 } from './helpers/record-drafts';
import {
  ADD_A,
  ADD_B,
  blobOf,
  fakePreview,
  optionRowJson,
  pngBytes,
  statementBody,
} from './helpers/statement-rows';

const NOW = new Date(2026, 11, 24, 10, 0).getTime();
const XYZ: InstrumentRecord = {
  id: 'i-xyz',
  name: '架空XYZオプション',
  underlying: '架空XYZ',
  underlyingKind: 'index',
  productForm: 'option',
  priceCurrency: 'JPY',
  multiplier: 1_000,
  quantityStep: 1,
  createdAt: 1,
  updatedAt: 1,
};
const A = 1001;
const P = 2002;
const Q = 2003;
const R = 3003;
const S = 3004;
const T = 3005;
const BAD = 999;
const img = (size: number) => blobOf(pngBytes(1200, 800, size));
const tf = (timeframe: string | null): ReadScript => ({
  status: 200,
  body: { kind: 'chart', timeframe },
});
const notChart: ReadScript = { status: 200, body: { kind: 'not_chart', timeframe: null } };

async function opened(chartReads: ReadScript[], reads: ReadScript[] = []) {
  const fake = createFakeApi({
    instruments: [XYZ, US30],
    accounts: [defaultAccount(20_000_000)],
    reads,
    chartReads,
  });
  let inflight = 0;
  let peak = 0;
  const api: ApiFn = async (path, init) => {
    const ai = path === '/api/chart-reads' || path === '/api/statement-reads';
    if (ai) peak = Math.max(peak, ++inflight);
    try {
      return await fake.api(path, init);
    } finally {
      if (ai) inflight--;
    }
  };
  const previews: ReturnType<typeof fakePreview>[] = [];
  const c = createRecordController({
    api,
    now: () => NOW,
    prepare: async (file) => {
      if (file.size === BAD) return { ok: false, error: 'not_image' };
      const preview = fakePreview();
      previews.push(preview);
      return {
        ok: true,
        image: {
          bytes: pngBytes(1200, 800, file.size),
          contentType: 'image/png',
          width: 1200,
          height: 800,
          preview,
        },
      };
    },
  });
  await c.load();
  // 進み具合のシートが一度でも開いたか
  const seen: boolean[] = [];
  c.subscribe((s) => seen.push(s.batch !== undefined));
  return { fake, c, peak: () => peak, seen, previews };
}

const chartCalls = (fake: ReturnType<typeof createFakeApi>) =>
  fake.calls.filter((x) => x.path === '/api/chart-reads').map((x) => x.bytes);
const tick = async (n = 50) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
type C = ReturnType<typeof createRecordController>;
const filled = (c: C) => {
  const s = c.getState();
  return Object.fromEntries(
    Object.entries(s.charts ?? {})
      .filter(([, v]) => v?.phase === 'ready')
      .map(([k]) => [k, true]),
  );
};
const rowsText = (c: C) =>
  (c.getState().batch?.rows ?? []).map((r, i) => {
    const v = batchRowView(r, i);
    return `${v.no} · ${v.kind} · ${v.result}`;
  });

describe('チャートの枠で複数枚を選ぶ（#301）', () => {
  it('例 #1・AC-1: 1 枚ならシートを開かず、押した枠だけ', async () => {
    const { c, seen } = await opened([tf('4h')]);
    await c.setCharts('entry', [img(P)]);
    expect(seen.some(Boolean)).toBe(false);
    expect(filled(c)).toEqual({ entry: true });
    expect(c.getState().draft.entryChartTimeframe).toBe('4h');
  });

  it('例 #2・AC-2・AC-3: 3 枚 → 読んでいる間は何も変えず、終わってから 3 枠と時間足を一度に。同時は 2 本まで', async () => {
    const { fake, c, peak } = await opened([tf('4h'), tf('1h'), tf('1d')]);
    const before = c.getState();
    fake.holdChartReads();
    const p = c.setCharts('entry', [img(P), img(Q), img(R)]);
    await tick();
    expect(rowsText(c)).toEqual([
      '1 枚目 · チャート · 読み取り中…',
      '2 枚目 · チャート · 読み取り中…',
      '3 枚目 · チャート · 待っています',
    ]);
    expect(c.getState().batch?.source).toBe('charts');
    // AC-2: 最後の応答の前は枠・時間足・保存の可否が選ぶ前のまま（保存はしない）
    expect(c.getState().charts).toBe(before.charts);
    expect(c.getState().extras).toBe(before.extras);
    expect(c.getState().draft.entryChartTimeframe).toBeNull();
    expect(c.getState().read.canSave).toBe(false);
    fake.releaseChartReads();
    await p;
    const s = c.getState();
    expect(s.batch).toBeUndefined();
    expect(filled(c)).toEqual({ entry: true, exit: true, x1: true });
    expect(s.draft.entryChartTimeframe).toBe('4h');
    expect(s.draft.exitChartTimeframe).toBe('1h');
    expect(s.extras).toEqual([{ slot: 'x1', timeframe: '1d', note: '' }]);
    expect(chartCalls(fake)).toEqual([P, Q, R]);
    expect(peak()).toBe(2);
    expect(s.chartDropped).toBe(0);
  });

  it('例 #3・AC-4: エントリー時にチャートがあれば 1 枚目で差し替え、2 枚目は決済時', async () => {
    const { fake, c, previews } = await opened([tf('1h'), tf('4h'), tf('1d')]);
    await c.setChart('entry', img(P));
    const old = previews[0];
    await c.setCharts('entry', [img(Q), img(R)]);
    expect(filled(c)).toEqual({ entry: true, exit: true });
    expect(c.getState().draft.entryChartTimeframe).toBe('4h');
    expect(c.getState().draft.exitChartTimeframe).toBe('1d');
    expect(old?.closed()).toBe(true);
    expect(chartCalls(fake)).toEqual([P, Q, R]);
  });

  it('例 #4・AC-4: 決済時を押す → 決済時 = 1 枚目、空いているエントリー時 = 2 枚目', async () => {
    const { c } = await opened([tf('1h'), tf('4h')]);
    await c.setCharts('exit', [img(P), img(Q)]);
    expect(c.getState().draft.exitChartTimeframe).toBe('1h');
    expect(c.getState().draft.entryChartTimeframe).toBe('4h');
    expect(c.getState().extras).toEqual([]);
  });

  it('例 #5・AC-5: 入りきらない 1 枚は読まずに捨て、知らせの枚数を持つ', async () => {
    const { fake, c } = await opened([]);
    await c.setCharts('entry', [img(P), img(Q), img(R), img(S), img(T)]);
    expect(Object.keys(filled(c)).sort()).toEqual(['entry', 'exit', 'x1', 'x2', 'x3'].sort());
    const n0 = chartCalls(fake).length;
    await c.setCharts('entry', [img(P), img(Q), img(R), img(S)]);
    expect(chartCalls(fake).length - n0).toBe(3);
    expect(Object.keys(filled(c)).sort()).toEqual(
      ['entry', 'exit', 'x1', 'x2', 'x3', 'x4', 'x5'].sort(),
    );
    expect(c.getState().chartDropped).toBe(1);
    // 次のチャートの操作で消える
    c.removeChart('x5');
    expect(c.getState().chartDropped).toBe(0);
  });

  it('入れられるのが押した枠だけなら 1 枚の流れ（シートなし）で、残りは知らせる', async () => {
    const { fake, c, seen } = await opened([]);
    await c.setCharts('entry', [img(P), img(Q), img(R), img(S), img(T), img(P), img(Q)]);
    seen.length = 0;
    const n0 = chartCalls(fake).length;
    await c.setCharts('exit', [img(R), img(S)]);
    expect(seen.some(Boolean)).toBe(false);
    expect(chartCalls(fake).length - n0).toBe(1);
    expect(c.getState().chartDropped).toBe(1);
  });

  it('例 #6・AC-6: 描き直せなかった画像は枠を取らない（次の画像がその枠へ）', async () => {
    const { fake, c } = await opened([tf('4h')]);
    fake.holdChartReads();
    const p = c.setCharts('entry', [img(BAD), img(P)]);
    await tick();
    expect(rowsText(c)).toEqual([
      '1 枚目 · チャート · 画像を読み込めません',
      '2 枚目 · チャート · 読み取り中…',
    ]);
    fake.releaseChartReads();
    await p;
    expect(filled(c)).toEqual({ entry: true });
    expect(c.getState().draft.entryChartTimeframe).toBe('4h');
    expect(c.getState().charts?.exit).toBeUndefined();
  });

  it('例 #7・AC-7: ［キャンセル］ → 選ぶ前のまま。後から届いた応答でも変わらない・プレビューを閉じる', async () => {
    const { fake, c, previews } = await opened([tf('4h'), tf('1h')]);
    const before = c.getState();
    fake.holdChartReads();
    const p = c.setCharts('entry', [img(P), img(Q)]);
    await tick();
    expect(c.getState().batch).toBeDefined();
    c.cancelBatch();
    expect(c.getState().batch).toBeUndefined();
    fake.releaseChartReads();
    await p;
    await tick();
    const s = c.getState();
    expect(s.charts ?? {}).toEqual(before.charts ?? {});
    expect(s.draft.entryChartTimeframe).toBeNull();
    expect(s.draft.exitChartTimeframe).toBeNull();
    expect(previews.every((x) => x.closed())).toBe(true);
  });

  it('例 #8・AC-8: オプションのポジションでも、チャートでない画像は枠に入り足は増えない', async () => {
    const { c } = await opened(
      [tf('4h'), notChart],
      [{ status: 200, body: statementBody([ADD_A, ADD_B].map(optionRowJson)) }],
    );
    await c.readImage(img(A));
    const legs = c.getState().draft.legs.length;
    expect(legs).toBeGreaterThan(0);
    await c.setCharts('entry', [img(P), img(Q)]);
    expect(c.getState().draft.legs.length).toBe(legs);
    expect(filled(c)).toEqual({ entry: true, exit: true });
    expect(c.getState().charts?.exit?.readNote).toBe(CHART_READ_MSG.notChart);
  });

  it('B1・KEEP-4: 明細を 1 枚読んでいる間に 2 段目のチャートの枠へ 2 枚 → 明細が終わるまで送らず、同時は全体で 2 本まで', async () => {
    const { fake, c, peak } = await opened(
      [tf('4h'), tf('1h')],
      [{ status: 200, body: statementBody([ADD_A, ADD_B].map(optionRowJson)) }],
    );
    fake.holdReads();
    const st = c.readImage(img(A));
    await tick(5);
    const p = c.setCharts('entry', [img(P), img(Q)]);
    await tick();
    expect(rowsText(c)).toEqual([
      '1 枚目 · チャート · 待っています',
      '2 枚目 · チャート · 待っています',
    ]);
    expect(chartCalls(fake)).toEqual([]);
    // R2: 待っている先の 1 行（止まって見えない）。送り始めたら消える
    expect(c.getState().batch?.wait).toBe('statement');
    fake.holdChartReads();
    fake.releaseReads();
    await st;
    await tick();
    expect(c.getState().batch?.wait).toBeUndefined();
    expect(rowsText(c)[0]).toBe('1 枚目 · チャート · 読み取り中…');
    fake.releaseChartReads();
    await p;
    expect(chartCalls(fake)).toEqual([P, Q]);
    expect(peak()).toBeLessThanOrEqual(2);
    expect(filled(c)).toEqual({ entry: true, exit: true });
  });

  it('N4: 上限で止めた残りの画像は入れず、枚数を知らせる', async () => {
    const limited: ReadScript = { status: 429, body: { error: 'read_limited' } };
    const { c } = await opened([limited, tf('4h')]);
    await c.setCharts('entry', [img(P), img(Q), img(R)]);
    const s = c.getState();
    expect(Object.keys(filled(c)).sort()).toEqual(['entry', 'exit']);
    expect(s.extras).toEqual([]);
    expect(s.chartUnread).toBe(1);
    expect(s.charts?.entry?.readNote).toBeTruthy();
  });

  it('N5: 入れなかった枚数の 1 行は、次のチャートの操作（追加・付属の時間足・まとめて選ぶ）で消える', async () => {
    const { c } = await opened([]);
    await c.setCharts('entry', [img(P), img(Q), img(R), img(S), img(T), img(P), img(Q), img(R)]);
    expect(c.getState().chartDropped).toBe(1);
    c.setExtraTimeframe('x1', '1d');
    expect(c.getState().chartDropped).toBe(0);
  });

  it('R1: 主の 2 枠の時間足を選んでも入れなかった枚数の 1 行は消える', async () => {
    const { c } = await opened([]);
    await c.setCharts('entry', [img(P), img(Q), img(R), img(S), img(T), img(P), img(Q), img(R)]);
    expect(c.getState().chartDropped).toBe(1);
    c.update({ type: 'set', field: 'exitChartTimeframe', value: '1d' });
    expect(c.getState().chartDropped).toBe(0);
  });
});
