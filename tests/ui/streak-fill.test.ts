// ホームの直近の流れの窓を、振り返り待ち（#363・例 E15）を除いた新しい 10 件にそろえる（Phase 4 の F1）。
// 偽の記録の API にホームと同じ 1 ページ 10 件で読ませる。取引は合成（架空の値）
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import { streakModel } from '../../ui/src/lib/streak';
import { fillStreakWindow, needsStreakFill, STREAK_FILL_PAGES } from '../../ui/src/lib/streak-fill';
import { HOME_LIMIT } from '../../ui/src/lib/trade-pages';
import { createTradesController, type TradesController } from '../../ui/src/lib/trades-controller';
import { createFakeApi, type FakeApi } from './helpers/fake-api';
import { L1, pendingOf, stored, T_1110, US30 } from './helpers/trade-examples';

const NONE = new Set<string>();

/** 決済の時刻が 1 分ずつ古い取引 n 件（ID の番号 = 新しい順） */
function judged(n: number, from = 0): StoredTrade[] {
  return Array.from({ length: n }, (_, k) => {
    const i = from + k;
    return stored(
      `s${String(i).padStart(3, '0')}`,
      { exit: { ...L1.record.exit, time: T_1110 - i * 60_000 } },
      { createdAt: 1_700_000_000_000 + i },
    );
  });
}

/** 新しい順の位置 i の振り返り待ち */
function pendingAt(i: number): StoredTrade {
  const [t] = judged(1, i);
  if (t === undefined) throw new Error('取引');
  return pendingOf(t, `p${String(i).padStart(3, '0')}`);
}

const gets = (fake: FakeApi) =>
  fake.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/trades')).length;

function dots(c: TradesController): readonly string[] {
  const s = c.getState();
  if (s.phase !== 'ready') return [];
  return streakModel(s.trades, NONE)?.dots.map((d) => d.id) ?? [];
}

async function homeOf(trades: readonly StoredTrade[]) {
  const fake = createFakeApi({ trades: [...trades], instruments: [US30] });
  const c = createTradesController({ api: fake.api, pageSize: HOME_LIMIT });
  await c.load();
  return { fake, c };
}

describe('F1: ホームの直近の流れ（例 E15 を画面の読み方で）', () => {
  it('振り返り待ち 2 件（いちばん新しい）+ 判定の出る 10 件 → 続きを 1 ページ読んで点が 10 個', async () => {
    const all = [pendingAt(0), pendingAt(1), ...judged(10, 2)];
    const { fake, c } = await homeOf(all);
    expect(dots(c)).toHaveLength(8);
    const s = c.getState();
    if (s.phase !== 'ready') throw new Error('読めていない');
    expect(needsStreakFill(s.trades, NONE, s.more)).toBe(true);
    expect(await fillStreakWindow(c, NONE)).toBe(1);
    expect(gets(fake)).toBe(2);
    expect(dots(c)).toEqual(
      judged(10, 2)
        .reverse()
        .map((t) => t.id),
    );
  });

  it('続きが無い（振り返り待ち 2 件 + 判定の出る 5 件）→ 続きを読まず点は 5 個', async () => {
    const { fake, c } = await homeOf([pendingAt(0), pendingAt(1), ...judged(5, 2)]);
    expect(await fillStreakWindow(c, NONE)).toBe(0);
    expect(gets(fake)).toBe(1);
    expect(dots(c)).toHaveLength(5);
  });

  it('振り返り待ちが無い間は 1 ページのまま（要求を増やさない）', async () => {
    const { fake, c } = await homeOf(judged(25));
    expect(await fillStreakWindow(c, NONE)).toBe(0);
    expect(gets(fake)).toBe(1);
    expect(dots(c)).toHaveLength(10);
  });

  it('振り返り待ちが上限を超えて続くと、上限のページで止める（点は 10 個に満たない）', async () => {
    const n = HOME_LIMIT * (1 + STREAK_FILL_PAGES) + 5;
    const all = [...Array.from({ length: n }, (_, i) => pendingAt(i)), ...judged(10, n)];
    const { fake, c } = await homeOf(all);
    expect(await fillStreakWindow(c, NONE)).toBe(STREAK_FILL_PAGES);
    expect(gets(fake)).toBe(1 + STREAK_FILL_PAGES);
    expect(dots(c)).toHaveLength(0);
  });
});
