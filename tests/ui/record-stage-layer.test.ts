// 記録する画面の 2 段目の戻るの層（#327）を、本物の戻るの層の記録（back-layers.ts）と偽の履歴で流す。操作の一時的な有効
// （userActive）は手で切る（Chrome は約 5 秒で切れる。画面の検査の Playwright は評価のたびに付け直すので、切れた後はここで見る）
import { describe, expect, it } from 'vitest';
import { type BackEnv, createBackLayers } from '../../ui/src/lib/back-layers';
import { backOf } from '../../ui/src/lib/back-stack';
import { createRecordController, type RecordController } from '../../ui/src/lib/record-controller';
import { createStageLayer } from '../../ui/src/lib/record-stage-layer';
import { createFakeApi, type ReadScript } from './helpers/fake-api';
import { E1, US30 } from './helpers/record-drafts';
import {
  blobOf,
  fakePreview,
  pngBytes,
  preparedImage,
  ROW_E1,
  statementBody,
} from './helpers/statement-rows';

/** 同じ URL の項目だけの偽の履歴（go と popstate は flush で届く） */
function fakeEnv() {
  const entries: unknown[] = [null];
  let index = 0;
  let active = true;
  let queue: (() => void)[] = [];
  const pops = new Set<(s: unknown) => void>();
  const env: BackEnv = {
    readState: () => entries[index],
    pushState: (s) => {
      entries.splice(index + 1);
      entries.push(s);
      index++;
    },
    replaceState: (s) => {
      entries[index] = s;
    },
    setScrollRestoration: () => {},
    readScrollRestoration: () => 'auto',
    go: (n) => {
      queue.push(() => {
        const to = Math.max(0, Math.min(entries.length - 1, index + n));
        if (to === index) return;
        index = to;
        for (const f of [...pops]) f(entries[index]);
      });
    },
    onPopState: (fn) => {
      pops.add(fn);
      return () => pops.delete(fn);
    },
    userActive: () => active,
    defer: (fn) => {
      let live = true;
      queue.push(() => {
        if (live) fn();
      });
      return () => {
        live = false;
      };
    },
  };
  const flush = () => {
    for (let i = 0; i < 50 && queue.length > 0; i++) {
      const q = queue;
      queue = [];
      for (const f of q) f();
    }
  };
  return {
    env,
    flush,
    back: () => {
      env.go(-1);
      flush();
    },
    depth: () => backOf(entries[index]),
    setActive: (v: boolean) => {
      active = v;
    },
  };
}

const NOW = new Date(2026, 10, 20, 15, 0).getTime();
const ok: ReadScript = { status: 200, body: statementBody([ROW_E1]) };
const img = () => blobOf(pngBytes(1200, 800, 2048));
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 0));
};

async function setup(opts: { reads?: ReadScript[]; fail?: Record<string, number> } = {}) {
  const h = fakeEnv();
  const layers = createBackLayers(h.env);
  const fake = createFakeApi({
    instruments: [US30],
    reads: opts.reads ?? [],
    ...(opts.fail ? { fail: opts.fail } : {}),
  });
  const c: RecordController = createRecordController({
    api: fake.api,
    now: () => NOW,
    prepare: async () => ({ ok: true, image: preparedImage(fakePreview()) }),
  });
  await c.load();
  const stage = createStageLayer(c, { layers: () => layers, userActive: h.env.userActive });
  return { h, layers, c, stage };
}

describe('明細を選ぶ画面で時間がかかる（操作の有効が切れた後に選ぶ。#327 のレビュー B1）', () => {
  it('押した操作の中で予約すれば、選んだときに有効が切れていても段がある。戻るで 1 段目', async () => {
    const { h, c, stage } = await setup({ reads: [ok] });
    stage.reserve();
    h.flush();
    expect(h.depth()).toBe(1);
    h.setActive(false);
    void c.readImage(img());
    stage.release();
    h.flush();
    expect(c.getState().stage).toBe('review');
    expect(h.depth()).toBe(1);
    h.back();
    expect(c.getState().stage).toBe('input');
    expect(h.depth()).toBe(0);
  });

  it('予約しないと、有効が切れた後に 2 段目へ移っても段が無い（戻るは画面を離れる = 予約の要る理由）', async () => {
    const { h, c } = await setup({ reads: [ok] });
    h.setActive(false);
    void c.readImage(img());
    h.flush();
    expect(c.getState().stage).toBe('review');
    expect(h.depth()).toBe(0);
  });

  it('選ばずに閉じた（cancel）: 段を戻し、戻る 1 回で画面の段（空振りしない）', async () => {
    const { h, stage } = await setup();
    stage.reserve();
    h.flush();
    expect(h.depth()).toBe(1);
    h.setActive(false);
    stage.release();
    h.flush();
    expect(h.depth()).toBe(0);
  });
});

describe('保存の後の心理のシート（R6。保存の応答が操作の有効より遅い）', () => {
  it('保存を押した操作の中で予約すれば、遅れて開いたシートも戻る 1 回で閉じ、画面に残る。もう 1 回で画面の段', async () => {
    const { h, layers, c, stage } = await setup();
    c.startManual();
    h.flush();
    expect(h.depth()).toBe(1);
    c.update({ type: 'fill', values: { ...E1 } });
    stage.reserveSave();
    h.setActive(false);
    await c.save();
    h.flush();
    expect(c.getState().phase).toBe('saved');
    // 操作の外でシートを開く（段を持たない層）
    let sheetOpen = true;
    layers.open('sheet:emotion', () => {
      sheetOpen = false;
    });
    h.flush();
    expect(h.depth()).toBe(1);
    h.back();
    expect(sheetOpen).toBe(false);
    stage.savedSheetClosed();
    h.flush();
    expect(h.depth()).toBe(0);
    expect(c.getState().phase).toBe('saved');
  });

  it('予約しないと、遅れて開いたシートは段を持たない（iOS・PC の戻るは画面ごと離れる = 予約の要る理由）', async () => {
    const { h, layers, c } = await setup();
    c.update({ type: 'fill', values: { ...E1 } });
    h.setActive(false);
    await c.save();
    layers.open('sheet:emotion', () => {});
    h.flush();
    expect(h.depth()).toBe(0);
  });

  it('すぐ保存できた（シートも段を持つ）: 戻る = シートを閉じる → 閉じた後に予約の段を戻す（段 0・空振りしない）', async () => {
    const { h, layers, c, stage } = await setup();
    c.startManual();
    h.flush();
    c.update({ type: 'fill', values: { ...E1 } });
    stage.reserveSave();
    await c.save();
    let sheetOpen = true;
    layers.open('sheet:emotion', () => {
      sheetOpen = false;
    });
    h.flush();
    expect(h.depth()).toBe(2);
    h.back();
    expect(sheetOpen).toBe(false);
    stage.savedSheetClosed();
    h.flush();
    expect(h.depth()).toBe(0);
  });
});

describe('保存の失敗', () => {
  it('予約した層は 2 段目へ戻っても残り、戻るで 1 段目', async () => {
    const { h, c, stage } = await setup({ fail: { 'POST /api/trades': 503 } });
    c.startManual();
    h.flush();
    c.update({ type: 'fill', values: { ...E1 } });
    stage.reserveSave();
    h.setActive(false);
    await c.save();
    await until(() => c.getState().phase === 'editing');
    h.flush();
    expect(h.depth()).toBe(1);
    h.back();
    expect(c.getState().stage).toBe('input');
  });
});
