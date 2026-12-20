// 振り返り待ちの列の純関数（#370・設計書 C106）: 例 H1〜H4（ホームの行）・F1〜F4（開く順）・主のボタン・進み具合・?done の検査と、
// 列の通信と状態（answer-queue-controller.ts）。値はすべて架空
import { describe, expect, it } from 'vitest';
import {
  answerHref,
  doneOf,
  firstOf,
  MAX_DONE,
  nextLabel,
  nextOf,
  parseQueue,
  pendingCount,
  pendingRowText,
  progressText,
  type QueueItem,
  remainingOf,
  sortQueue,
} from '../../ui/src/lib/answer-queue';
import { createQueueController } from '../../ui/src/lib/answer-queue-controller';
import { pendingRowOf } from '../../ui/src/pages/Home';
import { createFakeApi } from './helpers/fake-api';
import { pendingOf, stored, T_1110 } from './helpers/trade-examples';

const H = 3_600_000;
const item = (
  id: string,
  exitTime: number,
  entryTime: number | null = null,
  entries = 1,
): QueueItem => ({
  id,
  exitTime,
  entryTime,
  entries,
});
/** P1（決済 12/02 10:00）・P2（決済 12/01 15:00）・P3（決済 12/03 09:00）。API の並び = 決済の古い順 */
const T_1201_15 = Date.UTC(2026, 11, 1, 6);
const P1 = item('p1', T_1201_15 + 19 * H);
const P2 = item('p2', T_1201_15);
const P3 = item('p3', T_1201_15 + 42 * H);
const NONE = new Set<string>();

describe('parseQueue・sortQueue', () => {
  it('形の違う応答は null', () => {
    expect(parseQueue(null)).toBeNull();
    expect(parseQueue({ items: [] })).toBeNull();
    expect(parseQueue({ items: [{ id: 1 }], truncated: false })).toBeNull();
    expect(parseQueue({ items: [P1], truncated: false })).toEqual({
      items: [P1],
      truncated: false,
    });
  });
  it('F4: 同じ決済の時刻はエントリーの早い順（無ければ最後）→ ID の順', () => {
    const P4 = item('p4', P2.exitTime, P2.exitTime - 5 * H);
    const P2e = { ...P2, entryTime: P2.exitTime - 2 * H };
    const P5 = item('p0', P2.exitTime, null);
    expect(sortQueue([P5, P2e, P4]).map((x) => x.id)).toEqual(['p4', 'p2', 'p0']);
  });
});

describe('AC-1: ホームの行（例 H1〜H4）', () => {
  it('H1: 0 件 → 出さない', () => {
    expect(pendingCount([], NONE, false)).toEqual({ n: 0, more: false });
    expect(pendingRowOf({ phase: 'ready', items: [], truncated: false }, NONE)).toBeNull();
  });
  it('H2: 1 件 → 「振り返り待ち 1 件」', () => {
    expect(pendingRowOf({ phase: 'ready', items: [P2], truncated: false }, NONE)).toEqual({
      text: '振り返り待ち 1 件',
      n: 1,
      more: false,
      href: '/trades/p2/answer',
    });
  });
  it('H3: 25 件 → 「振り返り待ち 25 件」（直近の 1 ページに限らない）', () => {
    const items = Array.from({ length: 25 }, (_, i) => item(`q${i}`, T_1110 + i * H));
    expect(pendingRowOf({ phase: 'ready', items, truncated: false }, NONE)?.text).toBe(
      '振り返り待ち 25 件',
    );
  });
  it('H4: 3 件のうち 1 件を今消した → 2 件（消した印を除く）', () => {
    const row = pendingRowOf(
      { phase: 'ready', items: [P2, P1, P3], truncated: false },
      new Set(['p2']),
    );
    expect(row).toEqual({
      text: '振り返り待ち 2 件',
      n: 2,
      more: false,
      href: '/trades/p1/answer',
    });
  });
  it('500 件を超えたら「500 件以上」・読めない / 読み込み中は出さない', () => {
    expect(pendingRowText({ n: 500, more: true })).toBe('振り返り待ち 500 件以上');
    expect(pendingRowOf({ phase: 'failed', items: [], truncated: false }, NONE)).toBeNull();
    expect(pendingRowOf({ phase: 'loading', items: [P1], truncated: false }, NONE)).toBeNull();
  });
});

describe('AC-2: 開く順（例 F1〜F4）', () => {
  /** 流れをたどる: start から、保存のたびに列から抜け、次の先頭へ */
  function walk(
    start: string,
    items: readonly QueueItem[],
    during?: (at: string, q: QueueItem[]) => QueueItem[],
  ) {
    let q = sortQueue(items);
    const order: string[] = [];
    let at: string | null = start;
    while (at !== null) {
      order.push(at);
      const cur: string = at;
      q = q.filter((x) => x.id !== cur);
      if (during) q = during(cur, q);
      at = nextOf(q, { hidden: NONE, current: cur });
    }
    return order;
  }
  it('F1: ホームの行 → P2 → P1 → P3', () => {
    const start = firstOf(sortQueue([P1, P2, P3]), NONE);
    expect(start).toBe('p2');
    expect(walk(start as string, [P1, P2, P3])).toEqual(['p2', 'p1', 'p3']);
  });
  it('F2: P3 の詳細の ［答えを入れる］ → P3 → P2 → P1', () => {
    expect(walk('p3', [P1, P2, P3])).toEqual(['p3', 'p2', 'p1']);
  });
  it('F3: P2 を保存した後、ほかのタブで P1 を埋めた → P2 → P3', () => {
    expect(
      walk('p2', [P1, P2, P3], (at, q) => (at === 'p2' ? q.filter((x) => x.id !== 'p1') : q)),
    ).toEqual(['p2', 'p3']);
  });
  it('F4: P2・P4 が同じ決済の時刻（P4 のエントリーが早い）→ P4 → P2', () => {
    const P4 = item('p4', P2.exitTime, P2.exitTime - 5 * H);
    const P2e = { ...P2, entryTime: P2.exitTime - 2 * H };
    const start = firstOf(sortQueue([P2e, P4]), NONE);
    expect(walk(start as string, [P2e, P4])).toEqual(['p4', 'p2']);
  });
});

describe('#378 AC-5: エントリーの数で分けない（例 F1〜F3）', () => {
  // 列は決済の古い順: P（エントリー 2）・Q（1）・R（3）
  const P = item('p', T_1201_15, null, 2);
  const Q = item('q', T_1201_15 + H, null, 1);
  const R = item('r', T_1201_15 + 2 * H, null, 3);
  it('F1: ホームの行 → P（エントリー 2）が開き、進み具合は「1 / 3 件」', () => {
    const items = sortQueue([R, Q, P]);
    expect(pendingCount(items, NONE, false).n).toBe(3);
    expect(firstOf(items, NONE)).toBe('p');
    expect(progressText(0, items.length)).toBe('1 / 3 件');
  });
  it('F2: P を保存した後は「次へ（残り 2 件）」で、次は Q', () => {
    const left = [Q, R];
    expect(remainingOf(left, { hidden: NONE, current: 'p' })).toBe(2);
    expect(nextLabel(remainingOf(left, { hidden: NONE, current: 'p' }))).toBe('次へ（残り 2 件）');
    expect(nextOf(left, { hidden: NONE, current: 'p' })).toBe('q');
  });
  it('F3: Q だけ残る（R は削除済み）→ Q を保存した後は「完了」', () => {
    expect(remainingOf([], { hidden: NONE, current: 'q' })).toBe(0);
    expect(nextLabel(0)).toBe('完了');
    expect(nextOf([], { hidden: NONE, current: 'q' })).toBeNull();
  });
  it('エントリーが 2 つ以上の件も次の件・残りに数える（消した件は除く）', () => {
    const items = sortQueue([P, Q, R]);
    expect(nextOf(items, { hidden: NONE, current: 'q' })).toBe('p');
    expect(nextOf(items, { hidden: new Set(['p']), current: 'q' })).toBe('r');
    expect(remainingOf(items, { hidden: new Set(['r']), current: 'p' })).toBe(1);
  });
});

describe('主のボタン・進み具合・URL', () => {
  it('AC-7: 残りがあれば ［次へ（残り N 件）］、無ければ ［完了］', () => {
    expect(nextLabel(2)).toBe('次へ（残り 2 件）');
    expect(nextLabel(1)).toBe('次へ（残り 1 件）');
    expect(nextLabel(0)).toBe('完了');
  });
  it('進み具合「i / N 件」= done + 1 / done + 今の列', () => {
    expect(progressText(0, 5)).toBe('1 / 5 件');
    expect(progressText(2, 3)).toBe('3 / 5 件');
    expect(progressText(2, 0)).toBe('3 / 3 件');
  });
  it('?done は 0〜999 の整数だけ（外れたら 0）・answerHref', () => {
    expect(doneOf('')).toBe(0);
    expect(doneOf('?done=3')).toBe(3);
    expect(doneOf('?done=-1')).toBe(0);
    expect(doneOf('?done=1.5')).toBe(0);
    expect(doneOf('?done=1000')).toBe(0);
    expect(doneOf('?done=1&done=2')).toBe(0);
    expect(answerHref('p1')).toBe('/trades/p1/answer');
    expect(answerHref('p1', 2)).toBe('/trades/p1/answer?done=2');
    expect(answerHref('p1', 5000)).toBe(`/trades/p1/answer?done=${MAX_DONE}`);
  });
});

describe('列の通信と状態（answer-queue-controller.ts）', () => {
  it('1 回の GET ?pending=true で読む・振り返り待ちだけ・決済の古い順', async () => {
    const a = pendingOf(
      stored('a', { exit: { ...stored('x', {}).record.exit, time: T_1110 + H } }),
    );
    const b = pendingOf(stored('b', { exit: { ...stored('x', {}).record.exit, time: T_1110 } }));
    const fake = createFakeApi({ trades: [a, b, stored('c', {})] });
    const c = createQueueController({ api: fake.api });
    await c.load();
    expect(fake.calls.map((x) => `${x.method} ${x.path}`)).toEqual([
      'GET /api/trades?pending=true',
    ]);
    expect(c.getState().phase).toBe('ready');
    expect(c.getState().items.map((x) => x.id)).toEqual(['b', 'a']);
  });
  it('失敗は行を出さない状態（failed）', async () => {
    const fake = createFakeApi({ fail: { 'GET /api/trades?pending': 503 } });
    const c = createQueueController({ api: fake.api });
    await c.load();
    expect(c.getState()).toEqual({ phase: 'failed', items: [], truncated: false });
  });
  it('読み直しの間は前の列を残し、refreshing の印を立てる・settled は読み終わりまで待つ（#370 のコードレビュー 2）', async () => {
    const a = pendingOf(stored('a', {}));
    const b = pendingOf(stored('b', {}));
    const fake = createFakeApi({ trades: [a, b] });
    const c = createQueueController({ api: fake.api });
    await c.load();
    expect(c.getState().refreshing).toBeUndefined();
    // 読み直しの間に b がほかのタブで埋まった
    fake.trades.splice(fake.trades.indexOf(b), 1, { ...b, record: { ...stored('b', {}).record } });
    const loading = c.load();
    expect(c.getState().phase).toBe('ready');
    expect(c.getState().refreshing).toBe(true);
    expect(
      c
        .getState()
        .items.map((x) => x.id)
        .sort(),
    ).toEqual(['a', 'b']);
    let settled = false;
    const wait = c.settled().then(() => {
      settled = true;
    });
    expect(settled).toBe(false);
    await loading;
    await wait;
    expect(settled).toBe(true);
    expect(c.getState().refreshing).toBeUndefined();
    expect(c.getState().items.map((x) => x.id)).toEqual(['a']);
  });
  it('settled は読んでいなければすぐ解決する', async () => {
    const c = createQueueController({ api: createFakeApi({}).api });
    await c.settled();
    expect(c.getState().phase).toBe('idle');
  });
});
