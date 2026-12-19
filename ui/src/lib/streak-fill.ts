// ホームの直近の流れの窓を、振り返り待ち（#363・設計書 C104）を除いた新しい STREAK_WINDOW 件にそろえる（DOM なし）。
// ホームは 1 ページ（HOME_LIMIT 件）だけ読むので、その中に振り返り待ちがあると点が 10 個に満たない。足りず続きがある間だけ、
// 取引の一覧の controller の loadMore で続きのページを読む。振り返り待ちが無い間は 1 ページで終わる（今の要求の数のまま）。
// 直近の取引の行（直近 3 件など）は読み足した分でも先頭の同じ行のまま（見え方は後の Issue）
import type { StoredTrade } from '../../../core/record';
import { STREAK_WINDOW, streakWindow } from './streak';
import type { TradesController, TradesState } from './trades-controller';

/**
 * 読み足す続きのページの上限（最初の 1 ページの後。HOME_LIMIT = 10 なら合わせて 50 件まで）。
 * ホームを開くたびの要求の数を有限に保つため（振り返り待ちは取り込みでまとめて増えうるので、窓が埋まるまで読み続けない）。
 * 新しい順に振り返り待ちが 40 件を超えて続く間は、点が 10 個に満たないまま出す（埋めていけば戻る）
 */
export const STREAK_FILL_PAGES = 4;

/** 窓が足りず、続きを読めるか（読み込み済みで続きがあり、読んでいない・失敗していない） */
export function needsStreakFill(
  trades: readonly StoredTrade[],
  hidden: ReadonlySet<string>,
  more: Extract<TradesState, { phase: 'ready' }>['more'],
): boolean {
  return more === 'idle' && streakWindow(trades, hidden).length < STREAK_WINDOW;
}

/** 窓がそろうか・続きが無いか・上限まで、続きのページを読む。読んだページの数を返す */
export async function fillStreakWindow(
  controller: Pick<TradesController, 'getState' | 'loadMore'>,
  hidden: ReadonlySet<string>,
  max: number = STREAK_FILL_PAGES,
): Promise<number> {
  let pages = 0;
  while (pages < max) {
    const s = controller.getState();
    if (s.phase !== 'ready' || !needsStreakFill(s.trades, hidden, s.more)) break;
    pages++;
    await controller.loadMore();
  }
  return pages;
}
