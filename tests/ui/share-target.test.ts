// 写真の「共有」から受け取った画像（Issue #78・ADR-0030）。API の差し込み → 受け箱 → 記録する画面の 1 段目でまとめて選んだのと
// 同じ流れ（AC-4〜AC-6）。画像は大きさで見分ける架空の PNG（record-bulk-pick.test.ts と同じ見分け方）
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type BackEnv, createBackLayers } from '../../ui/src/lib/back-layers';
import { backOf } from '../../ui/src/lib/back-stack';
import { SOURCE_MAX_BYTES } from '../../ui/src/lib/image-limits';
import { createRecordController } from '../../ui/src/lib/record-controller';
import { createStageLayer } from '../../ui/src/lib/record-stage-layer';
import {
  createShareInbox,
  deliverShare,
  receiveShare,
  SHARE_HOLD_MS,
  type ShareTimer,
} from '../../ui/src/lib/share-inbox';
import {
  parseSharePayload,
  SHARE_NOTICE,
  SHARE_PAYLOAD_ID,
  shareNoticeOf,
} from '../../ui/src/lib/share-target';
import { createFakeApi, type ReadScript } from './helpers/fake-api';
import { US30 } from './helpers/record-drafts';
import { fakePreview, pngBytes, ROW_E1, statementBody } from './helpers/statement-rows';

const NOW = new Date(2026, 3, 5, 14, 37, 21, 500).getTime();
const readOk: ReadScript = { status: 200, body: statementBody([ROW_E1]) };
const tf: ReadScript = { status: 200, body: { kind: 'chart', timeframe: '4h' } };

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const payloadText = (sizes: readonly number[], dropped = 0, error: string | null = null) =>
  JSON.stringify({
    images: sizes.map((n) => ({ type: 'image/png', data: b64(pngBytes(1200, 800, n)) })),
    dropped,
    error,
  });

async function opened(reads: ReadScript[] = [readOk], chartReads: ReadScript[] = []) {
  const fake = createFakeApi({ instruments: [US30], reads, chartReads });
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
  return { fake, c };
}

const aiCalls = (fake: ReturnType<typeof createFakeApi>) =>
  fake.calls
    .filter((x) => x.path === '/api/statement-reads' || x.path === '/api/chart-reads')
    .map((x) => `${x.path === '/api/statement-reads' ? 'S' : 'C'}${x.bytes}`);

async function settle() {
  for (let i = 0; i < 200; i++) await new Promise((r) => setTimeout(r, 0));
}

/** receiveShare の偽の窓（差し込みの要素・URL・履歴） */
function fakeEnv(text: string | null, pathname = '/share') {
  const replaced: string[] = [];
  let removed = false;
  const el =
    text === null
      ? null
      : {
          textContent: text,
          remove: () => {
            removed = true;
          },
        };
  return {
    env: {
      document: {
        getElementById: (id: string) => (id === SHARE_PAYLOAD_ID && !removed ? el : null),
      } as unknown as Pick<Document, 'getElementById'>,
      location: { pathname },
      history: {
        replaceState: (_s: unknown, _t: string, url?: string | URL | null) => {
          replaced.push(String(url));
        },
      },
    },
    replaced,
    removed: () => removed,
  };
}

describe('差し込みの読み取り（parseSharePayload）', () => {
  it('base64 をバイト列に戻す・送った順', () => {
    const p = parseSharePayload(payloadText([1001, 2002]));
    expect(p?.images.map((i) => i.bytes.length)).toEqual([1001, 2002]);
    expect(p?.images.map((i) => i.type)).toEqual(['image/png', 'image/png']);
    expect(p?.dropped).toBe(0);
    expect(p?.error).toBeNull();
  });

  it('形の違う差し込みは null・知らない形式と読めない base64 と空は捨てる', () => {
    expect(parseSharePayload('not json')).toBeNull();
    expect(parseSharePayload('[]')).toBeNull();
    expect(parseSharePayload('{"images":[],"error":"other"}')).toBeNull();
    const p = parseSharePayload(
      JSON.stringify({
        images: [
          { type: 'text/html', data: b64(new Uint8Array([1, 2, 3, 4])) },
          { type: 'image/png', data: '***' },
          { type: 'image/png', data: '' },
          { type: 'image/jpeg', data: b64(new Uint8Array([0xff, 0xd8, 0xff, 0])) },
        ],
        dropped: -1,
        error: null,
      }),
    );
    expect(p?.images.map((i) => i.type)).toEqual(['image/jpeg']);
    expect(p?.dropped).toBe(0);
  });

  it('9 枚目からは入れずに数える（API の上限と同じ 8 枚）', () => {
    const p = parseSharePayload(
      payloadText(
        Array.from({ length: 10 }, (_, i) => 1000 + i),
        1,
      ),
    );
    expect(p?.images).toHaveLength(8);
    expect(p?.dropped).toBe(3);
  });

  it('例 #4: 大きすぎたら画像なしで 1 段目の 1 行。画像があれば 1 行なし', () => {
    const big = parseSharePayload(payloadText([], 0, 'tooLarge'));
    expect(big && shareNoticeOf(big)).toBe(SHARE_NOTICE.tooLarge);
    const empty = parseSharePayload(payloadText([]));
    expect(empty && shareNoticeOf(empty)).toBe(SHARE_NOTICE.empty);
    const one = parseSharePayload(payloadText([1001]));
    expect(one && shareNoticeOf(one)).toBeNull();
  });
});

describe('起動の受け取り（receiveShare）', () => {
  it('差し込みを受け箱へ移して要素を消し、受け口の URL を記録する画面に置き換える', () => {
    const inbox = createShareInbox();
    const w = fakeEnv(payloadText([1001, 2002]));
    expect(receiveShare(w.env, inbox)).toBe(true);
    expect(w.removed()).toBe(true);
    expect(w.replaced).toEqual(['/record']);
    const got = inbox.take();
    expect(got?.files.map((f) => f.size)).toEqual([1001, 2002]);
    expect(got?.files.map((f) => f.type)).toEqual(['image/png', 'image/png']);
    // 1 回だけ
    expect(inbox.take()).toBeNull();
  });

  it('差し込みの無い起動は何もしない（受け口の URL を GET で開いたら記録する画面へ置き換えるだけ）', () => {
    const inbox = createShareInbox();
    const home = fakeEnv(null, '/');
    expect(receiveShare(home.env, inbox)).toBe(false);
    expect(home.replaced).toEqual([]);
    const reload = fakeEnv(null, '/share');
    expect(receiveShare(reload.env, inbox)).toBe(false);
    expect(reload.replaced).toEqual(['/record']);
    expect(inbox.has()).toBe(false);
  });

  it('形の違う差し込みは受け取らずに要素を消す', () => {
    const inbox = createShareInbox();
    const w = fakeEnv('{"broken"');
    expect(receiveShare(w.env, inbox)).toBe(false);
    expect(w.removed()).toBe(true);
    expect(inbox.has()).toBe(false);
  });

  it('記録する画面を開かないまま SHARE_HOLD_MS たったら捨てる（レビュー N5）。取り出したら時計を止める', () => {
    const timers: { fn: () => void; ms: number; live: boolean }[] = [];
    const timer: ShareTimer = {
      set: (fn, ms) => {
        const t = { fn, ms, live: true };
        timers.push(t);
        return t;
      },
      clear: (h) => {
        (h as { live: boolean }).live = false;
      },
    };
    const inbox = createShareInbox(timer);
    receiveShare(fakeEnv(payloadText([1001])).env, inbox);
    expect(timers.map((t) => t.ms)).toEqual([SHARE_HOLD_MS]);
    timers[0]?.fn();
    expect(inbox.has()).toBe(false);
    expect(inbox.take()).toBeNull();
    // 取り出したら時計は止まる（後で動いても次に受け取ったものを捨てない）
    receiveShare(fakeEnv(payloadText([1001])).env, inbox);
    expect(inbox.take()).not.toBeNull();
    expect(timers[1]?.live).toBe(false);
  });

  it('混み合っていた（API の busy）: 画像なしで 1 段目の 1 行', () => {
    const busy = parseSharePayload(payloadText([], 0, 'busy'));
    expect(busy?.error).toBe('busy');
    expect(busy && shareNoticeOf(busy)).toBe(SHARE_NOTICE.busy);
  });

  it('上限は画面が選んだファイルを受ける上限（image-limits.ts の SOURCE_MAX_BYTES）を超えない（API の share_target.py）', () => {
    const src = fs.readFileSync(
      new URL('../../api/src/loss_note_api/share_target.py', import.meta.url),
      'utf8',
    );
    const mib = (name: string) => {
      const m = src.match(new RegExp(`^${name} = (\\d+) \\* 1024 \\* 1024$`, 'm'));
      expect(m, name).not.toBeNull();
      return Number(m?.[1]) * 1024 * 1024;
    };
    const one = mib('MAX_IMAGE_BYTES');
    const total = mib('MAX_TOTAL_BYTES');
    expect(one).toBeLessThanOrEqual(SOURCE_MAX_BYTES);
    expect(one).toBeLessThanOrEqual(total);
    // base64 で 4/3 倍の応答が Cloud Run の 32 MiB に収まる
    expect((total * 4) / 3).toBeLessThan(32 * 1024 * 1024 - 1024 * 1024);
  });

  it('AC-5: ログアウト（clear）で捨てる', () => {
    const inbox = createShareInbox();
    receiveShare(fakeEnv(payloadText([1001])).env, inbox);
    inbox.clear();
    expect(inbox.take()).toBeNull();
  });
});

describe('記録する画面へ渡す（deliverShare。AC-4）', () => {
  it('例 #1: 1 枚 → 読み込みの後に明細の読み取りを始めて 2 段目', async () => {
    const inbox = createShareInbox();
    receiveShare(fakeEnv(payloadText([1001])).env, inbox);
    const { fake, c } = await opened();
    // AC-5: 読み込みの前（ログインの後に記録する画面が開いた直後）は渡さず、受け箱に残す
    expect(deliverShare(c, inbox)).toBeUndefined();
    expect(inbox.has()).toBe(true);
    await c.load();
    expect(deliverShare(c, inbox)).toBeNull();
    expect(inbox.has()).toBe(false);
    await settle();
    expect(aiCalls(fake)).toEqual(['S1001']);
    expect(c.getState().stage).toBe('review');
    expect(c.getState().statement?.phase).toBe('ready');
    // 2 回目は何も渡さない
    expect(deliverShare(c, inbox)).toBeUndefined();
  });

  it('例 #2: 3 枚 → 明細とエントリー時・決済時（まとめて選んだのと同じ）', async () => {
    const inbox = createShareInbox();
    receiveShare(fakeEnv(payloadText([1001, 2002, 3003])).env, inbox);
    const { fake, c } = await opened([readOk], [tf, tf]);
    await c.load();
    deliverShare(c, inbox);
    await settle();
    expect(aiCalls(fake)).toEqual(['S1001', 'C2002', 'C3003']);
    expect(c.getState().bulkSlots).toEqual(['entry', 'exit']);
    expect(c.getState().bulkDropped ?? 0).toBe(0);
  });

  it('例 #3: 10 枚（API が 2 枚を返さない）→ 8 枚が入り、入らなかった 2 枚を数える', async () => {
    const inbox = createShareInbox();
    const sizes = Array.from({ length: 8 }, (_, i) => 1000 + i * 10);
    receiveShare(fakeEnv(payloadText(sizes, 2)).env, inbox);
    const { c } = await opened(
      [readOk],
      Array.from({ length: 7 }, () => tf),
    );
    await c.load();
    deliverShare(c, inbox);
    await settle();
    expect(c.getState().bulkSlots).toEqual(['entry', 'exit', 'x1', 'x2', 'x3', 'x4', 'x5']);
    expect(c.getState().bulkDropped).toBe(2);
  });

  it('例 #4: 大きすぎた → 読み取りを始めず 1 段目の 1 行', async () => {
    const inbox = createShareInbox();
    receiveShare(fakeEnv(payloadText([], 0, 'tooLarge')).env, inbox);
    const { fake, c } = await opened();
    await c.load();
    expect(deliverShare(c, inbox)).toBe(SHARE_NOTICE.tooLarge);
    await settle();
    expect(aiCalls(fake)).toEqual([]);
    expect(c.getState().stage).toBe('input');
  });
});

describe('共有で開いた 2 段目の戻るの層（レビュー N1・#327）', () => {
  it('利用者の操作の外で 2 段目へ進むので、層を履歴に積まない（戻るは画面を離れる。Chrome に飛ばされる段を作らない）', async () => {
    const entries: unknown[] = [null];
    let index = 0;
    const queue: (() => void)[] = [];
    const env: BackEnv = {
      readState: () => entries[index],
      pushState: (st) => {
        entries.splice(index + 1);
        entries.push(st);
        index++;
      },
      replaceState: (st) => {
        entries[index] = st;
      },
      setScrollRestoration: () => {},
      readScrollRestoration: () => 'auto',
      go: () => {},
      onPopState: () => () => {},
      userActive: () => false,
      defer: (fn) => {
        queue.push(fn);
        return () => {};
      },
    };
    const layers = createBackLayers(env);
    const inbox = createShareInbox();
    receiveShare(fakeEnv(payloadText([1001])).env, inbox);
    const { c } = await opened();
    await c.load();
    const stage = createStageLayer(c, { layers: () => layers, userActive: env.userActive });
    expect(deliverShare(c, inbox)).toBeNull();
    await settle();
    for (const f of queue.splice(0)) f();
    expect(c.getState().stage).toBe('review');
    expect(backOf(entries[index])).toBe(0);
    expect(entries.length).toBe(1);
    stage.dispose();
  });
});

describe('AC-6: 受け取った画像を端末の保存先に書かない', () => {
  it('受け取りのソースは localStorage・sessionStorage・IndexedDB・caches に触れない', () => {
    for (const f of ['share-target.ts', 'share-inbox.ts']) {
      const src = fs.readFileSync(new URL(`../../ui/src/lib/${f}`, import.meta.url), 'utf8');
      expect(src, f).not.toMatch(/localStorage|sessionStorage|indexedDB|caches\.|createObjectURL/);
    }
  });
});
