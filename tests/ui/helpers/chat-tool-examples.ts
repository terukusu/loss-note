// AI チャットの読むだけの道具の合成の取引（Issue #305）。値はすべて架空（実際の記録を写さない）。
// insight-examples.ts の tagged（決済 2026-11-13〜11-19 の 10:00・今日 11-19 = REVIEW_NOW）で作る
import type { StoredTrade } from '../../../core/record';
import type { MoreTopicId } from '../../../core/reflection';
import { tagged } from './insight-examples';

const withReflection = (t: StoredTrade, more: MoreTopicId[], notes: string[]): StoredTrade => ({
  ...t,
  reflection: { good: { topics: [], notes: [] }, more: { topics: more, notes } },
});

const withoutBars = (t: StoredTrade): StoredTrade => {
  const [first, ...rest] = t.record.entries;
  const entry = { ...first, time: t.record.exit.time - 4 * 3_600_000 };
  return {
    ...t,
    record: { ...t.record, entries: [entry, ...rest] },
    barsRequest: { requestedAt: t.createdAt, tried: { reason: 'noBars', at: t.createdAt } },
  } as StoredTrade;
};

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
  // チャートを作れなかった取引（この時期のデータが無い。#504）
  withoutBars(tagged('c4', 3, 'riskyWin', 1.5, ['overconfident'])),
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

const H = 3_600_000;
/**
 * 成績の切り口の合成の 12 件（#500。時刻は日本時間で決め打ち = 端末の時間帯によらない）。朝 10 時に入って 2 時間の 6 件
 * （合計 +3.6R）と、夜 21 時に入って 30 分の 6 件（合計 −4.2R）
 */
export const CUT_TRADES: readonly StoredTrade[] = (
  [
    [10, 2, [2, -1, 1, 1.6, -1, 1]],
    [21, 0.5, [-1, -1, 1, -1.4, -1, -0.8]],
  ] as const
).flatMap(([hour, hold, rs], g) =>
  rs.map((r, i) => {
    // 2026-11-13（金）から 1 日ずつ
    const entry = Date.UTC(2026, 10, 13 + i, hour - 9, 0);
    const kind = r > 0 ? 'safeWin' : r < -1 ? 'B' : 'A';
    const t = tagged(`k${g * 6 + i + 1}`, i, kind, r, [], { exitTime: entry + hold * H });
    const [first, ...rest] = t.record.entries;
    return {
      ...t,
      record: { ...t.record, entries: [{ ...first, time: entry }, ...rest] },
    } as StoredTrade;
  }),
);

/** 前の 7 日（11/06〜11/12）の合成の 6 件（#501）: 悪い損失 3・危ない勝ち 1・計画どおり 2 */
export const BEFORE_TRADES: readonly StoredTrade[] = [
  tagged('p1', -7, 'B', -2.5, ['fear']),
  tagged('p2', -6, 'B', -2, []),
  tagged('p3', -5, 'B', -1.5, []),
  tagged('p4', -4, 'riskyWin', 0.5, []),
  tagged('p5', -3, 'A', -1, []),
  tagged('p6', -2, 'safeWin', 1.5, []),
];
