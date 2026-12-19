// AI チャットの読むだけの道具の合成の取引（Issue #305）。値はすべて架空（実際の記録を写さない）。
// insight-examples.ts の tagged（決済 2026-11-13〜11-19 の 10:00・今日 11-19 = REVIEW_NOW）で作る
import type { StoredTrade } from '../../../core/record';
import type { MoreTopicId } from '../../../core/reflection';
import { tagged } from './insight-examples';

const withReflection = (t: StoredTrade, more: MoreTopicId[], notes: string[]): StoredTrade => ({
  ...t,
  reflection: { good: { topics: [], notes: [] }, more: { topics: more, notes } },
});

/** 合成の 7 件（決済の古い順）: A −1.0R・計画どおりの勝ち +2.0R・B −2.4R（広げた）・危ない勝ち +1.5R・C（LC なし）・
 * 計画どおりの勝ち +1.0R・B −1.2R（広げた。総評あり） */
export const CHAT_TRADES: readonly StoredTrade[] = [
  tagged('c1', 0, 'A', -1, ['fear']),
  tagged('c2', 1, 'safeWin', 2, ['calm']),
  withReflection(
    tagged('c3', 2, 'B', -2.4, ['hope', 'cantCut']),
    ['noExitPlan'],
    ['架空のメモ: 広げる前に決める'],
  ),
  tagged('c4', 3, 'riskyWin', 1.5, ['overconfident']),
  tagged('c5', 4, 'C', -1.8, ['recoup']),
  tagged('c6', 5, 'safeWin', 1, []),
  {
    ...tagged('c7', 6, 'B', -1.2, ['fear']),
    record: {
      ...tagged('c7', 6, 'B', -1.2, ['fear']).record,
      exit: {
        ...tagged('c7', 6, 'B', -1.2, ['fear']).record.exit,
        review: '架空の総評の 1 行目\n2 行目',
      },
      // 答えのある取引と振り返り待ち（#377 で向き・原資産を省ける）の和の型なので、広げた後を記録の型に戻す
    } as StoredTrade['record'],
  },
];
