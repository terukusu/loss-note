// 1 段目でオプションの明細を複数受け取ったら足に追加する（#288・設計書 C84）: 偽の API と偽の描き直しで controller を通して、
// Issue の例の表 #1〜#9 を確かめる。値はすべて架空（原資産 架空XYZ・乗数 1,000・円の口座）。画像は大きさで見分ける
// （明細 A = 1,001 B・明細 B = 1,002 B・チャート P = 2,002 B・R = 3,003 B …。描き直しは大きさをそのまま送る）
import { describe, expect, it } from 'vitest';
import type { InstrumentRecord } from '../../core/record';
import { CHART_READ_MSG } from '../../ui/src/lib/chart-read';
import { createRecordController } from '../../ui/src/lib/record-controller';
import { ADD_LEGS_MSG, failedText } from '../../ui/src/lib/statement-add-legs';
import { READ_MSG } from '../../ui/src/lib/statement-fill';
import { defaultAccount } from './helpers/accounts';
import { createFakeApi, type ReadScript } from './helpers/fake-api';
import { US30 } from './helpers/record-drafts';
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
const B2 = 1003;
const F = 1004;
const X = 1005;
const Y = 1006;
const P = 2002;
const R = 3003;
const img = (size: number) => blobOf(pngBytes(1200, 800, size));
const opt = (specs: readonly OptionRowSpec[]): ReadScript => ({
  status: 200,
  body: statementBody(specs.map(optionRowJson)),
});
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
  const c = createRecordController({
    api: fake.api,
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
  return { fake, c };
}

/** AI の読み取りの要求の並び（明細 = S・チャート = C と送ったバイト数） */
const aiCalls = (fake: ReturnType<typeof createFakeApi>) =>
  fake.calls
    .filter((x) => x.path === '/api/statement-reads' || x.path === '/api/chart-reads')
    .map((x) => `${x.path === '/api/statement-reads' ? 'S' : 'C'}${x.bytes}`);

async function settle() {
  for (let i = 0; i < 300; i++) await new Promise((r) => setTimeout(r, 0));
}

const strikes = (c: ReturnType<typeof createRecordController>) =>
  c.getState().draft.legs.map((l) => l.strike);

describe('まとめて選んだ 2 枚目からのオプションの明細（#288）', () => {
  it('例 #1・AC-1: [A, B, P] → B は枠から外れて足 3 本、P は決済時のまま。AI は 1 つずつ', async () => {
    const { fake, c } = await opened([opt([ADD_A, ADD_B]), opt([ADD_C])], [notChart, tf('1h')]);
    await c.pickMany([img(A), img(B), img(P)]);
    await settle();
    const s = c.getState();
    expect(strikes(c)).toEqual(['36000', '35000', '40000']);
    expect(s.charts?.entry).toBeUndefined();
    expect(s.charts?.exit?.phase).toBe('ready');
    expect(s.draft.exitChartTimeframe).toBe('1h');
    expect(s.bulkSlots).toEqual(['exit']);
    expect(s.legAdd).toEqual({
      phase: 'done',
      notice: '明細から足を 1 本追加しました',
      undo: true,
      place: 'statement',
    });
    // 明細 A → チャート B（チャートでない）→ 明細 B（足）→ チャート P。重ねて送らない
    expect(aiCalls(fake)).toEqual([`S${A}`, `C${B}`, `S${B}`, `C${P}`]);
    // 判定の入力にも 3 本（明細の損益は 1 枚目 + 追加した行。#260 の規則のまま）
    expect(s.read.option?.summedPnl).toBeDefined();
  });

  it('例 #2・KEEP-1: 1 枚目が先物 [F, B, P] → B はエントリー時の枠のまま（知らせも今のまま）。足には追加しない', async () => {
    const { fake, c } = await opened(
      [{ status: 200, body: statementBody([ROW_E1]) }],
      [notChart, tf('1h')],
    );
    await c.pickMany([img(F), img(B), img(P)]);
    await settle();
    const s = c.getState();
    expect(s.draft.legs).toEqual([]);
    expect(s.charts?.entry?.phase).toBe('ready');
    expect(s.charts?.entry?.readNote).toBe(CHART_READ_MSG.notChart);
    expect(s.charts?.exit?.phase).toBe('ready');
    expect(s.legAdd).toBeUndefined();
    expect(aiCalls(fake)).toEqual([`S${F}`, `C${B}`, `C${P}`]);
  });

  it('例 #3・AC-2: 別の原資産の明細 X → 枠から外れ、足は 2 本のまま「このポジションの原資産のオプションの行がありません」', async () => {
    const { c } = await opened(
      [opt([ADD_A, ADD_B]), opt([{ ...ADD_C, underlying: '架空ABC' }])],
      [notChart],
    );
    await c.pickMany([img(A), img(X)]);
    await settle();
    const s = c.getState();
    expect(strikes(c)).toEqual(['36000', '35000']);
    expect(s.charts?.entry).toBeUndefined();
    expect(s.legAdd).toEqual({
      phase: 'failed',
      notice: ADD_LEGS_MSG.noRows,
      undo: false,
      place: 'statement',
    });
  });

  it('例 #4・AC-2: 明細でもチャートでもない Y → 枠から外れ「決済明細として読めませんでした。足は変わっていません。」', async () => {
    const { c } = await opened(
      [opt([ADD_A, ADD_B]), { status: 200, body: { kind: 'notStatement', rows: [] } }],
      [notChart],
    );
    await c.pickMany([img(A), img(Y)]);
    await settle();
    const s = c.getState();
    expect(strikes(c)).toEqual(['36000', '35000']);
    expect(s.charts?.entry).toBeUndefined();
    expect(s.legAdd?.notice).toBe(failedText(READ_MSG.notStatement));
    expect(s.legAdd?.notice).toBe('決済明細として読めませんでした。足は変わっていません。');
  });

  it('例 #5・AC-3: チャートの読み取りが失敗した枠はチャートのまま、足に追加しない', async () => {
    const { fake, c } = await opened([opt([ADD_A, ADD_B])], [{ status: 500, body: {} }]);
    await c.pickMany([img(A), img(R)]);
    await settle();
    const s = c.getState();
    expect(strikes(c)).toEqual(['36000', '35000']);
    expect(s.charts?.entry?.phase).toBe('ready');
    expect(s.legAdd).toBeUndefined();
    expect(aiCalls(fake)).toEqual([`S${A}`, `C${R}`]);
  });

  it('例 #6・AC-4: #1 の後の ［元に戻す］ で足 2 本。B はチャートの枠に戻らない', async () => {
    const { c } = await opened([opt([ADD_A, ADD_B]), opt([ADD_C])], [notChart, tf('1h')]);
    await c.pickMany([img(A), img(B), img(P)]);
    await settle();
    c.undoAddLegs();
    const s = c.getState();
    expect(strikes(c)).toEqual(['36000', '35000']);
    expect(s.charts?.entry).toBeUndefined();
    expect(s.legAdd).toBeUndefined();
  });

  it("例 #9: 同じ足の明細 B' は「この明細の足はすべて入っています」で足 3 本のまま", async () => {
    const { fake, c } = await opened(
      [opt([ADD_A, ADD_B]), opt([ADD_C]), opt([ADD_C])],
      [notChart, notChart],
    );
    await c.pickMany([img(A), img(B), img(B2)]);
    await settle();
    const s = c.getState();
    expect(strikes(c)).toEqual(['36000', '35000', '40000']);
    expect(s.charts?.entry).toBeUndefined();
    expect(s.charts?.exit).toBeUndefined();
    expect(s.legAdd?.notice).toBe(ADD_LEGS_MSG.allPresent);
    expect(aiCalls(fake)).toEqual([`S${A}`, `C${B}`, `S${B}`, `C${B2}`, `S${B2}`]);
  });

  it('追加の枠の画像も「チャートでない」と読めたら足に追加する（追加の枠は知らせを出さないが答えで見る）', async () => {
    const { c } = await opened([opt([ADD_A, ADD_B]), opt([ADD_C])], [tf('1h'), tf('4h'), notChart]);
    await c.pickMany([img(A), img(P), img(R), img(B)]);
    await settle();
    const s = c.getState();
    expect(strikes(c)).toEqual(['36000', '35000', '40000']);
    expect(s.charts?.entry?.phase).toBe('ready');
    expect(s.charts?.exit?.phase).toBe('ready');
    expect(s.extras ?? []).toEqual([]);
  });
});

describe('まとめて選んだ 2 枚目からの止め方（#288 のレビュー 2・3）', () => {
  it('読み取り中の ［キャンセル］ で残りの足への追加も止める（残りの「チャートでない」画像は枠から外す）', async () => {
    const { fake, c } = await opened(
      [opt([ADD_A, ADD_B]), opt([ADD_C]), opt([ADD_C])],
      [notChart, notChart],
    );
    // 1 枚目の明細が読めるまでチャートの読み取りを止め、読めたら明細の読み取りを止めてからチャートを放す
    fake.holdChartReads();
    void c.pickMany([img(A), img(B), img(B2)]);
    for (let i = 0; i < 300 && c.getState().statement?.phase !== 'ready'; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    fake.holdReads();
    fake.releaseChartReads();
    for (let i = 0; i < 300 && c.getState().legAdd?.phase !== 'reading'; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(c.getState().legAdd?.phase).toBe('reading');
    c.cancelLegRead();
    fake.releaseReads();
    await settle();
    const s = c.getState();
    expect(strikes(c)).toEqual(['36000', '35000']);
    expect(s.legAdd).toEqual({
      phase: 'failed',
      notice: ADD_LEGS_MSG.cancelled,
      undo: false,
      place: 'statement',
    });
    // B' はチャートの読み取りまで（チャートでない）で、明細としては送らない。枠からは外す
    expect(aiCalls(fake)).toEqual([`S${A}`, `C${B}`, `S${B}`, `C${B2}`]);
    expect(s.charts?.entry).toBeUndefined();
    expect(s.charts?.exit).toBeUndefined();
  });

  it('ログインが切れたら次の画像を明細として送らない', async () => {
    const { fake, c } = await opened(
      [opt([ADD_A, ADD_B]), { status: 401, body: {} }, opt([ADD_C])],
      [notChart, notChart],
    );
    await c.pickMany([img(A), img(B), img(B2)]);
    await settle();
    const s = c.getState();
    expect(s.errorKind).toBe('auth');
    expect(strikes(c)).toEqual(['36000', '35000']);
    expect(aiCalls(fake).filter((x) => x.startsWith('S'))).toEqual([`S${A}`, `S${B}`]);
  });
});

describe('1 段目の明細の枠の ［明細を追加］（#288）', () => {
  it('例 #7・AC-5: A を読んだ後に B → 足 3 本・知らせは明細の場所。シートを閉じても消さない', async () => {
    const { c } = await opened([opt([ADD_A, ADD_B]), opt([ADD_C])], []);
    await c.readImage(img(A));
    await c.addStatementLegs(img(B));
    expect(strikes(c)).toEqual(['36000', '35000', '40000']);
    expect(c.getState().legAdd).toEqual({
      phase: 'done',
      notice: '明細から足を 1 本追加しました',
      undo: true,
      place: 'statement',
    });
    c.dismissLegAdd();
    expect(c.getState().legAdd?.place).toBe('statement');
    c.undoAddLegs();
    expect(strikes(c)).toEqual(['36000', '35000']);
  });

  it('例 #8・AC-5: 先物の明細の後は何もしない（AI に送らない）', async () => {
    const { fake, c } = await opened([{ status: 200, body: statementBody([ROW_E1]) }], []);
    await c.readImage(img(F));
    await c.addStatementLegs(img(B));
    expect(c.getState().legAdd).toBeUndefined();
    expect(aiCalls(fake)).toEqual([`S${F}`]);
  });

  it('KEEP-3: 足の一覧の ［明細から追加］ の知らせは今の形（place なし）で、シートを閉じたら消える', async () => {
    const { c } = await opened([opt([ADD_A, ADD_B]), opt([ADD_C])], []);
    await c.readImage(img(A));
    await c.addLegsFromStatement(img(B));
    expect(c.getState().legAdd).toEqual({
      phase: 'done',
      notice: '明細から足を 1 本追加しました',
      undo: true,
    });
    c.dismissLegAdd();
    expect(c.getState().legAdd).toBeUndefined();
  });
});
