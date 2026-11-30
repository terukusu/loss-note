// まとめて選んだスクショを一度に読む（#299・設計書 C87）: 偽の API と偽の描き直しで記録する画面の controller を通して、Issue の
// 例の表を確かめる。値はすべて架空（原資産 架空XYZ・乗数 1,000・円の口座）。画像は大きさで見分ける（明細 A = 1,001 B・
// 明細 B = 1,002 B・チャート P = 2,002 B・R = 3,003 B。描き直しは大きさをそのまま送る）
import { describe, expect, it } from 'vitest';
import type { InstrumentRecord } from '../../core/record';
import { batchRowView } from '../../ui/src/lib/batch-read';
import { CHART_READ_MSG } from '../../ui/src/lib/chart-read';
import { createRecordController } from '../../ui/src/lib/record-controller';
import { statementStatus } from '../../ui/src/lib/record-screen';
import type { ApiFn } from '../../ui/src/lib/request';
import { defaultAccount } from './helpers/accounts';
import { createFakeApi, type ReadScript } from './helpers/fake-api';
import { US30 } from './helpers/record-drafts';
import { trackStageLayer } from './helpers/stage-layer';
import {
  ADD_A,
  ADD_B,
  ADD_C,
  blobOf,
  fakePreview,
  type OptionRowSpec,
  optionRowJson,
  pngBytes,
  ROW_E1,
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
const B = 1002;
const C = 1003;
const F = 1004;
const P = 2002;
const R = 3003;
const ADD_D: OptionRowSpec = { ...ADD_C, strike: 41_000 };
const img = (size: number) => blobOf(pngBytes(1200, 800, size));
const opt = (specs: readonly OptionRowSpec[]): ReadScript => ({
  status: 200,
  body: statementBody(specs.map(optionRowJson)),
});
const fut: ReadScript = { status: 200, body: statementBody([ROW_E1]) };
const tf = (timeframe: string | null): ReadScript => ({
  status: 200,
  body: { kind: 'chart', timeframe },
});
const notChart: ReadScript = { status: 200, body: { kind: 'not_chart', timeframe: null } };

async function opened(reads: ReadScript[], chartReads: ReadScript[]) {
  const fake = createFakeApi({
    instruments: [XYZ, US30],
    accounts: [defaultAccount(20_000_000)],
    reads,
    chartReads,
  });
  // 同時に送っている読み取りの数を数える（AC-3）
  let inflight = 0;
  let peak = 0;
  const api: ApiFn = async (path, init) => {
    const ai = path === '/api/statement-reads' || path === '/api/chart-reads';
    if (ai) peak = Math.max(peak, ++inflight);
    try {
      return await fake.api(path, init);
    } finally {
      if (ai) inflight--;
    }
  };
  const c = createRecordController({
    api,
    now: () => NOW,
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
  await c.load();
  return { fake, c, peak: () => peak };
}

const aiCalls = (fake: ReturnType<typeof createFakeApi>) =>
  fake.calls
    .filter((x) => x.path === '/api/statement-reads' || x.path === '/api/chart-reads')
    .map((x) => `${x.path === '/api/statement-reads' ? 'S' : 'C'}${x.bytes}`);
const sorted = (xs: readonly string[]) => [...xs].sort();
const tick = async (n = 50) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const strikes = (c: ReturnType<typeof createRecordController>) =>
  c.getState().draft.legs.map((l) => l.strike);
const rowsText = (c: ReturnType<typeof createRecordController>) =>
  (c.getState().batch?.rows ?? []).map((r, i) => {
    const v = batchRowView(r, i);
    return `${v.no} · ${v.kind} · ${v.result}`;
  });

describe('まとめて読む（#299 例 #1・#2）', () => {
  it('AC-1・AC-3・AC-4: [A, B, P] は最後の応答まで反映しない。同時は 2 本まで・明細が最初。数は 1 枚ずつと同じ', async () => {
    const { fake, c, peak } = await opened(
      [opt([ADD_A, ADD_B]), opt([ADD_C])],
      [notChart, tf('4h')],
    );
    const before = c.getState();
    fake.holdReads();
    fake.holdChartReads();
    const p = c.pickMany([img(A), img(B), img(P)]);
    await tick();
    expect(aiCalls(fake)).toEqual([`S${A}`, `C${B}`]);
    expect(rowsText(c)).toEqual([
      '1 枚目 · 明細 · 読み取り中…',
      '2 枚目 · チャート · 読み取り中…',
      '3 枚目 · チャート · 待っています',
    ]);
    // チャートの応答（B = チャートでない・P = 4 時間足）が先に届いても、明細の応答の前は画面に何も反映しない（AC-1）
    fake.releaseChartReads();
    await tick();
    expect(sorted(aiCalls(fake))).toEqual(sorted([`S${A}`, `C${B}`, `C${P}`]));
    expect(rowsText(c)).toEqual([
      '1 枚目 · 明細 · 読み取り中…',
      '2 枚目 · 判定中… · 待っています',
      '3 枚目 · チャート · 4\u00a0時間足',
    ]);
    const mid = c.getState();
    expect(mid.batch).toBeDefined();
    expect(mid.statement).toBe(before.statement);
    expect(mid.draft).toBe(before.draft);
    expect(mid.charts ?? {}).toEqual({});
    expect(mid.stage).toBe('input');
    expect(mid.read.canSave).toBe(false);
    fake.releaseReads();
    await p;
    await tick();
    const s = c.getState();
    expect(s.batch).toBeUndefined();
    expect(s.stage).toBe('review');
    expect(strikes(c)).toEqual(['36000', '35000', '40000']);
    expect(s.charts?.entry?.phase).toBe('ready');
    expect(s.draft.entryChartTimeframe).toBe('4h');
    expect(s.charts?.exit).toBeUndefined();
    expect(peak()).toBe(2);
    expect(aiCalls(fake)[0]).toBe(`S${A}`);
    expect(sorted(aiCalls(fake))).toEqual(sorted([`S${A}`, `C${B}`, `S${B}`, `C${P}`]));
    // 2 段目の明細の行の完了の文（AC-7）
    expect(statementStatus(s.statement, 0, false, s.draft.legs)?.text).toBe(
      '明細 2 枚・チャート 1 枚を読み取りました · 足 3 本',
    );
  });

  it('例 #2: [F, P, R] → 下書きは F・エントリー時 P（4 時間足）・決済時 R（日足）', async () => {
    const { fake, c } = await opened([fut], [tf('4h'), tf('1d')]);
    fake.holdChartReads();
    const p = c.pickMany([img(F), img(P), img(R)]);
    await tick();
    fake.releaseChartReads();
    await p;
    await tick();
    const s = c.getState();
    expect(s.statement?.phase).toBe('ready');
    expect(s.draft.entryChartTimeframe).toBe('4h');
    expect(s.draft.exitChartTimeframe).toBe('1d');
    expect(statementStatus(s.statement, 0)?.text).toBe('明細 1 枚・チャート 2 枚を読み取りました');
  });

  it('KEEP-1: 1 枚だけならシートを出さず、選んだらすぐ 2 段目（今のまま）', async () => {
    const { fake, c } = await opened([fut], []);
    fake.holdReads();
    const p = c.pickMany([img(F)]);
    expect(c.getState().batch).toBeUndefined();
    expect(c.getState().stage).toBe('review');
    fake.releaseReads();
    await p;
    expect(c.getState().statement?.phase).toBe('ready');
    expect(c.getState().statement?.summary).toBeUndefined();
  });
});

describe('止め方（#299 例 #6・#7）', () => {
  it('AC-6 例 #6: [A, P, R] で P が上限 → R は送らない。読めた分（A）は反映し、P・R は枠に入る', async () => {
    const { fake, c } = await opened([opt([ADD_A, ADD_B])], [{ status: 429, body: {} }, tf('1d')]);
    fake.holdReads();
    const p = c.pickMany([img(A), img(P), img(R)]);
    await tick();
    // P の上限が先に返る → R は送らない
    expect(rowsText(c)).toEqual([
      '1 枚目 · 明細 · 読み取り中…',
      '2 枚目 · チャート · 上限に達しました',
      '3 枚目 · チャート · 送っていません',
    ]);
    fake.releaseReads();
    await p;
    await tick();
    const s = c.getState();
    expect(aiCalls(fake)).toEqual([`S${A}`, `C${P}`]);
    expect(strikes(c)).toEqual(['36000', '35000']);
    expect(s.charts?.entry?.readNote).toBe(CHART_READ_MSG.limited);
    expect(s.charts?.exit?.phase).toBe('ready');
    expect(statementStatus(s.statement, 0, false, s.draft.legs)?.text).toBe(
      '明細 1 枚を読み取りました · 足 2 本 · 読めなかった画像 2 枚',
    );
  });

  it('AC-6 例 #7: 明細がログイン切れ → 残りを送らず、ログインし直す案内', async () => {
    const { fake, c } = await opened([{ status: 401, body: {} }], [tf('4h'), tf('1d')]);
    fake.holdChartReads();
    const p = c.pickMany([img(A), img(P), img(R)]);
    await tick();
    fake.releaseChartReads();
    await p;
    await tick();
    const s = c.getState();
    expect(s.errorKind).toBe('auth');
    // 明細と同時に送った P だけ。R は送らない
    expect(aiCalls(fake)).toEqual([`S${A}`, `C${P}`]);
    expect(s.statement?.phase).toBe('failed');
  });
});

describe('足の追加で複数枚（#299 例 #8・#9）', () => {
  async function withA(reads: ReadScript[]) {
    const r = await opened([opt([ADD_A, ADD_B]), ...reads], []);
    await r.c.readImage(img(A));
    await tick();
    expect(strikes(r.c)).toEqual(['36000', '35000']);
    return r;
  }

  it('AC-8 例 #9: 1 段目の ［明細を追加］ で [C, D] → 足 4 本・知らせは明細の場所。［元に戻す］ 1 回で 2 本', async () => {
    const { fake, c } = await withA([opt([ADD_C]), opt([ADD_D])]);
    fake.holdReads();
    const p = c.addStatementLegs([img(B), img(C)]);
    await tick();
    expect(c.getState().batch?.rows).toHaveLength(2);
    expect(strikes(c)).toEqual(['36000', '35000']);
    fake.releaseReads();
    await p;
    const s = c.getState();
    expect(strikes(c)).toEqual(['36000', '35000', '40000', '41000']);
    expect(s.legAdd).toEqual({
      phase: 'done',
      notice: '明細 2 枚から足を 2 本追加しました',
      undo: true,
      place: 'statement',
    });
    c.undoAddLegs();
    expect(strikes(c)).toEqual(['36000', '35000']);
  });

  it('AC-8 例 #8: 足の一覧の ［明細から追加］ で [C, C′]（同じ足）→ 足 3 本「明細 1 枚から足を 1 本追加しました。1 枚からは追加していません」', async () => {
    const { c } = await withA([opt([ADD_C]), opt([ADD_C])]);
    await c.addLegsFromStatement([img(B), img(C)]);
    const s = c.getState();
    expect(strikes(c)).toEqual(['36000', '35000', '40000']);
    expect(s.legAdd?.notice).toBe('明細 1 枚から足を 1 本追加しました。1 枚からは追加していません');
    expect(s.legAdd?.place).toBeUndefined();
    c.undoAddLegs();
    expect(strikes(c)).toEqual(['36000', '35000']);
  });

  it('［キャンセル］ で足を変えずに閉じる', async () => {
    const { fake, c } = await withA([opt([ADD_C]), opt([ADD_D])]);
    fake.holdReads();
    const p = c.addLegsFromStatement([img(B), img(C)]);
    await tick();
    c.cancelBatch();
    fake.releaseReads();
    await p;
    expect(strikes(c)).toEqual(['36000', '35000']);
    expect(c.getState().batch).toBeUndefined();
    expect(c.getState().legAdd).toBeUndefined();
  });
});

describe('［スクショを変更］ で複数枚（#299 例 #10）', () => {
  it('AC-10: F を読んだ後に [A, B] → F の値を取り除いて A を流し込み、足 3 本', async () => {
    const { fake, c } = await opened([fut, opt([ADD_A, ADD_B]), opt([ADD_C])], [notChart]);
    await c.readImage(img(F));
    await tick();
    const fName = c.getState().draft.instrumentName;
    fake.holdReads();
    const p = c.pickMany([img(A), img(B)]);
    await tick();
    // 読んでいる間は前の F の要約のまま
    expect(c.getState().draft.instrumentName).toBe(fName);
    expect(c.getState().statement?.phase).toBe('ready');
    fake.releaseReads();
    await p;
    await tick();
    const s = c.getState();
    expect(strikes(c)).toEqual(['36000', '35000', '40000']);
    expect(s.draft.instrumentName).toBe(XYZ.name);
    expect(s.draft.instrumentName).not.toBe(fName);
  });

  it('［キャンセル］ で前の F のまま（要約・段も変わらない）', async () => {
    const { fake, c } = await opened([fut, opt([ADD_A, ADD_B])], [notChart]);
    await c.readImage(img(F));
    await tick();
    const before = c.getState();
    fake.holdReads();
    const p = c.pickMany([img(A), img(B)]);
    await tick();
    c.cancelBatch();
    fake.releaseReads();
    await p;
    await tick();
    const s = c.getState();
    expect(s.statement).toBe(before.statement);
    expect(s.draft).toBe(before.draft);
    expect(s.stage).toBe(before.stage);
  });
});

describe('2 段目の戻るの層の予約（#327）: まとめて読む間は 1 段目のまま保つ', () => {
  it('読み終えて 2 段目へ移っても積み直さない（選ぶ画面を開いた操作の中で積んだ段のまま）', async () => {
    const { fake, c } = await opened([fut], [tf('4h')]);
    const t = trackStageLayer(c);
    t.reserve();
    fake.holdReads();
    const p = c.pickMany([img(F), img(P)]);
    t.release();
    await tick();
    expect(c.getState().batch).toBeDefined();
    expect(c.getState().stage).toBe('input');
    expect(t.log).toEqual(['open']);
    fake.releaseReads();
    await p;
    expect(c.getState().stage).toBe('review');
    expect(t.log).toEqual(['open']);
  });

  it('まとめて読むのをやめて 1 段目のままなら外す', async () => {
    const { fake, c } = await opened([fut], [tf('4h')]);
    const t = trackStageLayer(c);
    t.reserve();
    fake.holdReads();
    const p = c.pickMany([img(F), img(P)]);
    t.release();
    await tick();
    c.cancelBatch();
    expect(c.getState().stage).toBe('input');
    expect(t.log).toEqual(['open', 'close']);
    fake.releaseReads();
    await p;
    expect(t.log).toEqual(['open', 'close']);
  });
});
