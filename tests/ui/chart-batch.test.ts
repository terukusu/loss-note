// チャートの枠で複数枚を選んだときの入れる先の順・上限・知らせ（#301 の R3・R4。設計書 C87）。純関数だけ
import { describe, expect, it } from 'vitest';
import { BATCH_RESULT } from '../../ui/src/lib/batch-read';
import {
  chartFillTargets,
  chartNoticeOf,
  chartReadRow,
  isFreeSlot,
  splitByCapacity,
} from '../../ui/src/lib/chart-batch';
import { type AnySlot, EXTRA_SLOTS } from '../../ui/src/lib/charts';

const has = { phase: 'ready' };
const names = (ts: ReturnType<typeof chartFillTargets>) =>
  ts.map((t) => (t.kind === 'slot' ? t.slot : '新しい追加'));

describe('chartFillTargets（R3）', () => {
  it('例 #2: すべて空でエントリー時を押す → エントリー時 → 決済時 → 新しい追加 5', () => {
    expect(names(chartFillTargets('entry', { charts: {}, extras: [] }))).toEqual([
      'entry',
      'exit',
      ...Array(5).fill('新しい追加'),
    ]);
  });

  it('例 #3: エントリー時にチャートがあっても押した枠が先（差し替え）、次は空いている決済時', () => {
    const t = names(chartFillTargets('entry', { charts: { entry: has }, extras: [] }));
    expect(t.slice(0, 2)).toEqual(['entry', 'exit']);
  });

  it('例 #4: 決済時を押す → 決済時 → 空いているエントリー時（押した枠の後ろからではない）', () => {
    const t = names(chartFillTargets('exit', { charts: {}, extras: [] }));
    expect(t.slice(0, 2)).toEqual(['exit', 'entry']);
  });

  it('例 #5: 2 枠と追加 3 枚が入っている → 押した枠 + 新しい追加 2 = 3 枚まで', () => {
    const extras = (['x1', 'x2', 'x3'] as const).map((slot) => ({ slot }));
    const charts = { entry: has, exit: has, x1: has, x2: has, x3: has };
    expect(names(chartFillTargets('entry', { charts, extras }))).toEqual([
      'entry',
      '新しい追加',
      '新しい追加',
    ]);
  });

  it('空の追加の行（画像なし）は並びの順に入れ、新しい行はその後', () => {
    const extras = [{ slot: 'x2' as const }, { slot: 'x1' as const }];
    const t = names(chartFillTargets('entry', { charts: { exit: has, x2: has }, extras }));
    expect(t).toEqual(['entry', 'x1', '新しい追加', '新しい追加', '新しい追加']);
  });

  it('押した枠が追加の空の行なら、その行 → エントリー時 → 決済時 → ほかの空の行 → 新しい行', () => {
    const extras = [{ slot: 'x1' as const }, { slot: 'x2' as const }];
    const t = names(chartFillTargets('x2', { charts: { x1: has }, extras }));
    expect(t).toEqual(['x2', 'entry', 'exit', '新しい追加', '新しい追加', '新しい追加']);
  });

  it('例 #10: 保存で削除した枠・保存済み（読み戻せなかったものも）・描き直し中は空いていない。描き直せなかった枠は空き', () => {
    const charts: Partial<Record<AnySlot, { phase: string; stored?: true }>> = {
      exit: { phase: 'removed' },
      x1: { phase: 'failed', stored: true },
      x2: { phase: 'preparing' },
      x3: { phase: 'failed' },
    };
    const extras = (['x1', 'x2', 'x3'] as const).map((slot) => ({ slot }));
    expect(names(chartFillTargets('entry', { charts, extras }))).toEqual([
      'entry',
      'x3',
      '新しい追加',
      '新しい追加',
    ]);
    // 押した枠そのものは削除した枠でも入れる（今の 1 枚と同じ）
    expect(names(chartFillTargets('exit', { charts, extras }))[0]).toBe('exit');
  });

  it('上限: どの形でも 7 枠を超えない・押した枠は必ず 1 件目・同じ枠を 2 回出さない（性質）', () => {
    const slots: AnySlot[] = ['entry', 'exit', 'x1', 'x2', 'x3', 'x4', 'x5'];
    const phases = [undefined, 'ready', 'failed', 'removed', 'preparing'];
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    for (let k = 0; k < 500; k++) {
      const extras = EXTRA_SLOTS.filter(() => rnd(2) === 1).map((slot) => ({ slot }));
      const charts: Partial<Record<AnySlot, { phase: string }>> = {};
      for (const s of slots) {
        const ph = phases[rnd(phases.length)];
        if (ph && (s === 'entry' || s === 'exit' || extras.some((e) => e.slot === s))) {
          charts[s] = { phase: ph };
        }
      }
      const pool: AnySlot[] = ['entry', 'exit', ...extras.map((e) => e.slot)];
      const start = pool[rnd(pool.length)] as AnySlot;
      const t = chartFillTargets(start, { charts, extras });
      expect(t.length).toBeLessThanOrEqual(7);
      expect(t[0]).toEqual({ kind: 'slot', slot: start });
      const named = t.flatMap((x) => (x.kind === 'slot' ? [x.slot] : []));
      expect(new Set(named).size).toBe(named.length);
      expect(t.filter((x) => x.kind === 'extra').length).toBe(5 - extras.length);
      for (const s of named.slice(1)) expect(isFreeSlot(charts[s])).toBe(true);
    }
  });
});

describe('splitByCapacity・chartNoticeOf（R4）', () => {
  it('例 #5: 入れられる 3 枚を読み、残り 1 枚は捨てる', () => {
    const targets = chartFillTargets('entry', {
      charts: { entry: has, exit: has, x1: has, x2: has, x3: has },
      extras: (['x1', 'x2', 'x3'] as const).map((slot) => ({ slot })),
    });
    expect(splitByCapacity(['a', 'b', 'c', 'd'], targets)).toEqual({
      sent: ['a', 'b', 'c'],
      dropped: 1,
    });
    expect(chartNoticeOf(null, 1)).toBe(
      '選んだ画像のうち 1 枚は入れていません（チャートは 7 枚までです）。',
    );
  });

  it('送れない知らせが先・0 枚なら出さない', () => {
    expect(chartNoticeOf('送れません', 2)).toBe('送れません');
    expect(chartNoticeOf(null, 0)).toBeNull();
    expect(chartNoticeOf(undefined, undefined)).toBeNull();
  });
});

describe('chartReadRow', () => {
  it('読めた・チャートでない・失敗・上限・ログイン切れの行', () => {
    expect(chartReadRow({ kind: 'ok', result: { kind: 'chart', timeframe: '4h' } })).toEqual({
      phase: 'done',
      result: '4 時間足',
    });
    expect(chartReadRow({ kind: 'ok', result: { kind: 'not_chart', timeframe: null } })).toEqual({
      phase: 'done',
      result: BATCH_RESULT.notChart,
    });
    expect(chartReadRow({ kind: 'failed', note: 'x', limited: false }).result).toBe(
      BATCH_RESULT.failed,
    );
    expect(chartReadRow({ kind: 'failed', note: 'x', limited: true }).result).toBe(
      BATCH_RESULT.limited,
    );
    expect(chartReadRow({ kind: 'auth' }).result).toBe(BATCH_RESULT.auth);
  });
});
