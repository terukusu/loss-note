// 振り返り待ちの列（#370・設計書 C106）の純関数。DOM・通信・現在時刻に触れない。
// - 列は API の `GET /api/trades?pending=true`（ID・決済の時刻・最も早いエントリーの時刻・エントリーの数。決済の古い順 →
//   エントリーの早い順（時刻なしは最後）→ ID の順に並べて返す = api/src/loss_note_api/pending_queue.py の sort_key）
// - ホームの行「振り返り待ち N 件」の数は消した印（［元に戻す］ の間）を除いた全件。500 件を超えたら「500 件以上」
// - ホームの行を押した先 = エントリーが 1 つの最古（全部が複数なら最古 = 理由の画面）。［次へ］ = 今の件・消した件・エントリーが
//   複数の件を除いた先頭（ほかの画面で埋めた件は読み直した列に無い）
// - 流れの状態は URL の検索部分 `?done=<この流れで保存した件数>` だけ（殻に入れ物を足さない）

/** 列の 1 件（API の pending_queue.queue_item） */
export interface QueueItem {
  readonly id: string;
  readonly exitTime: number;
  readonly entryTime: number | null;
  readonly entries: number;
}

export interface Queue {
  readonly items: readonly QueueItem[];
  readonly truncated: boolean;
}

/** 列の入口（API の pending_queue.PARAM） */
export const QUEUE_PATH = '/api/trades?pending=true';
/** 流れで保存した件数の上限（URL の ?done= の値。外れたら 0） */
export const MAX_DONE = 999;

const isItem = (x: unknown): x is QueueItem => {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    o.id !== '' &&
    Number.isFinite(o.exitTime) &&
    (o.entryTime === null || Number.isFinite(o.entryTime)) &&
    Number.isInteger(o.entries) &&
    (o.entries as number) >= 1
  );
};

/** 応答の検査（形が外れたら null） */
export function parseQueue(body: unknown): Queue | null {
  if (typeof body !== 'object' || body === null) return null;
  const o = body as Record<string, unknown>;
  if (!Array.isArray(o.items) || typeof o.truncated !== 'boolean') return null;
  if (!o.items.every(isItem)) return null;
  return { items: o.items as QueueItem[], truncated: o.truncated };
}

/** 並びの鍵（API の sort_key と同じ。テストが API と同じ例で固定する。列の並べ直しには使わない = API の並びのまま） */
export function sortQueue(items: readonly QueueItem[]): QueueItem[] {
  const t = (x: QueueItem) => (x.entryTime === null ? Number.POSITIVE_INFINITY : x.entryTime);
  return [...items].sort(
    (a, b) => a.exitTime - b.exitTime || t(a) - t(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** 消した印の ID を除いた列（並びは API のまま） */
export function queueOf(items: readonly QueueItem[], hidden: ReadonlySet<string>): QueueItem[] {
  return items.filter((x) => !hidden.has(x.id));
}

/** ホームの行の数（n = 0 なら行を出さない。more = 上限を超えた） */
export function pendingCount(
  items: readonly QueueItem[],
  hidden: ReadonlySet<string>,
  truncated: boolean,
): { readonly n: number; readonly more: boolean } {
  return { n: queueOf(items, hidden).length, more: truncated };
}

/** ホームの行の文字 */
export function pendingRowText(count: { readonly n: number; readonly more: boolean }): string {
  return count.more ? `振り返り待ち ${count.n} 件以上` : `振り返り待ち ${count.n} 件`;
}

/** ホームの行を押した先の取引（エントリーが 1 つの最古。無ければ最古。空なら null） */
export function firstOf(items: readonly QueueItem[], hidden: ReadonlySet<string>): string | null {
  const q = queueOf(items, hidden);
  return (q.find((x) => x.entries === 1) ?? q[0])?.id ?? null;
}

/** 次の件（今の件・消した件・エントリーが複数の件を除いた先頭。無ければ null） */
export function nextOf(
  items: readonly QueueItem[],
  opts: { readonly hidden: ReadonlySet<string>; readonly current: string },
): string | null {
  return (
    queueOf(items, opts.hidden).find((x) => x.id !== opts.current && x.entries === 1)?.id ?? null
  );
}

/** 次に進める残りの件数（今の件・消した件・エントリーが複数の件を除く） */
export function remainingOf(
  items: readonly QueueItem[],
  opts: { readonly hidden: ReadonlySet<string>; readonly current: string },
): number {
  return queueOf(items, opts.hidden).filter((x) => x.id !== opts.current && x.entries === 1).length;
}

/** 保存の後の主のボタンの文字（残り 0 = 完了） */
export function nextLabel(remaining: number): string {
  return remaining <= 0 ? '完了' : `次へ（残り ${remaining} 件）`;
}

/** 進み具合「i / N 件」。done = この流れで保存した件数、remaining = 今の列の件数（今開いている件を含む） */
export function progressText(done: number, remaining: number): string {
  return `${done + 1} / ${done + Math.max(remaining, 1)} 件`;
}

/**
 * 上の帯の下の端の進み具合の線の割合（0〜1。#370 のデザインレビュー 7）: この流れで済んだ件数 ÷ 全件。done = 前の件までに保存した
 * 件数、saved = 今の件を保存した、remaining = 今の列の件数（今開いている件を含む）
 */
export function progressRatio(done: number, remaining: number, saved: boolean): number {
  const total = done + Math.max(remaining, 1);
  return Math.min(1, (done + (saved ? 1 : 0)) / total);
}

/**
 * 最後の件を保存した後の 1 行（#370 のデザインレビュー 4）: 振り返り待ちが残っていなければ「振り返り待ちにすべて答えを入れました
 * （N 件）」（N = この流れで保存した件数）。エントリーが複数の件など、まだ残っていれば null（今の「保存しました」）
 */
export function clearedText(
  items: readonly QueueItem[],
  opts: { readonly hidden: ReadonlySet<string>; readonly current: string; readonly done: number },
): string | null {
  const left = queueOf(items, opts.hidden).filter((x) => x.id !== opts.current).length;
  return left === 0 ? `振り返り待ちにすべて答えを入れました（${opts.done + 1} 件）` : null;
}

/** URL の検索部分の ?done=（0〜999 の整数。ほかは 0） */
export function doneOf(search: string): number {
  const raw = new URLSearchParams(search).getAll('done');
  if (raw.length !== 1 || !/^[0-9]{1,3}$/.test(raw[0] as string)) return 0;
  const n = Number(raw[0]);
  return n <= MAX_DONE ? n : 0;
}

/** 1 件の画面の URL（done が 0 なら検索部分を付けない） */
export function answerHref(id: string, done = 0): string {
  const base = `/trades/${encodeURIComponent(id)}/answer`;
  return done > 0 ? `${base}?done=${Math.min(done, MAX_DONE)}` : base;
}
