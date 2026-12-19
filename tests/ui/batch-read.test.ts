// まとめて読む間の進み具合のシートの行・文と、終わった後の 1 行（#299・設計書 C87）の純関数
import { describe, expect, it } from 'vitest';
import {
  BATCH_PARALLEL,
  BATCH_RESULT,
  batchDoneText,
  batchLead,
  batchLegsNotice,
  batchProgress,
  batchRowView,
  chartDoneText,
  fillsDoneText,
  statementDoneText,
  statementFailText,
} from '../../ui/src/lib/batch-read';
import { ADD_LEGS_MSG } from '../../ui/src/lib/statement-add-legs';
import { READ_MSG } from '../../ui/src/lib/statement-fill';

describe('進み具合のシートの行（AC-7）', () => {
  it('何枚目 · 種類 · 結果', () => {
    expect(batchRowView({ kind: 'statement', phase: 'reading', result: null }, 0)).toEqual({
      no: '1 枚目',
      kind: '明細',
      result: '読み取り中…',
    });
    expect(batchRowView({ kind: 'chart', phase: 'waiting', result: null }, 1).result).toBe(
      '待っています',
    );
    expect(batchRowView({ kind: 'judging', phase: 'waiting', result: null }, 1).kind).toBe(
      '判定中…',
    );
    expect(batchRowView({ kind: 'chart', phase: 'skipped', result: null }, 2).result).toBe(
      '送っていません',
    );
    expect(batchRowView({ kind: 'statement', phase: 'done', result: '足 2 本' }, 0).result).toBe(
      '足 2 本',
    );
    expect(batchRowView({ kind: 'chart', phase: 'failed', result: null }, 0).result).toBe(
      BATCH_RESULT.failed,
    );
  });

  it('先頭の 1 行と読み上げの 1 行（終わった枚数だけで替わる）', () => {
    expect(batchLead(3)).toBe('3 枚を読み取っています');
    const rows = [
      { kind: 'statement', phase: 'done', result: '2 行' },
      { kind: 'chart', phase: 'reading', result: null },
      { kind: 'chart', phase: 'failed', result: '上限に達しました' },
    ] as const;
    expect(batchProgress(rows)).toBe('2 / 3 枚が終わりました');
    // 読み取り中・待ちの移りでは変わらない
    expect(batchProgress([rows[0], { ...rows[1], phase: 'waiting' }, rows[2]])).toBe(
      '2 / 3 枚が終わりました',
    );
  });

  it('結果の短い文', () => {
    expect(statementDoneText({ rows: 2, legs: null })).toBe('2 行');
    expect(statementDoneText({ rows: 1, legs: 2 })).toBe('足 2 本');
    expect(chartDoneText('4h')).toBe('4 時間足');
    expect(chartDoneText(null)).toBe('時間足なし');
    expect(statementFailText(READ_MSG.notStatement)).toBe('明細として読めません');
    expect(statementFailText(READ_MSG.limited)).toBe('上限に達しました');
    expect(statementFailText(READ_MSG.notImage)).toBe('画像を読み込めません');
    expect(statementFailText(READ_MSG.failed)).toBe('読み取れませんでした');
    expect(statementFailText(null)).toBe('ログインが切れました');
  });

  it('同時に送る本数は 2（本番 1Gi・CPU 1。ADR-0013）', () => {
    expect(BATCH_PARALLEL).toBe(2);
  });
});

describe('約定の履歴の行（#364）', () => {
  it('種類の名前は「約定の履歴」・読めた行は「N 行」', () => {
    const v = batchRowView({ kind: 'fills', phase: 'done', result: fillsDoneText(12) }, 2);
    expect(v).toEqual({ no: '3 枚目', kind: '約定の履歴', result: '12 行' });
    expect(fillsDoneText(0)).toBe('0 行');
    expect(batchRowView({ kind: 'fills', phase: 'failed', result: null }, 0).result).toBe(
      BATCH_RESULT.failed,
    );
    const not = { kind: 'fills', phase: 'failed', result: BATCH_RESULT.notFills } as const;
    expect(batchRowView(not, 0).result).toBe('約定の履歴として読めません');
  });
});

describe('終わった後の 1 行（例 #1・#2・#6）', () => {
  it('明細とチャートの枚数・足の本数・読めなかった画像', () => {
    expect(batchDoneText({ statements: 2, notAdded: 0, charts: 1, legs: 3, failed: 0 })).toBe(
      '明細 2 枚・チャート 1 枚を読み取りました · 足 3 本',
    );
    expect(batchDoneText({ statements: 1, notAdded: 0, charts: 2, legs: null, failed: 0 })).toBe(
      '明細 1 枚・チャート 2 枚を読み取りました',
    );
    expect(batchDoneText({ statements: 2, notAdded: 0, charts: 0, legs: 4, failed: 1 })).toBe(
      '明細 2 枚を読み取りました · 足 4 本 · 読めなかった画像 1 枚',
    );
    // 例 #4（レビュー N5）: 足に入れなかった明細は分けて数える
    expect(batchDoneText({ statements: 1, notAdded: 1, charts: 0, legs: 2, failed: 0 })).toBe(
      '明細 1 枚を読み取りました · 足 2 本 · 追加できなかった明細 1 枚',
    );
  });
});

describe('複数枚の明細から足を追加した知らせ（例 #8・#9）', () => {
  const added = (n: number) => ({
    kind: 'added' as const,
    added: n,
    notice: `明細から足を ${n} 本追加しました`,
  });
  it('足した枚数と本数。入れなかった明細の枚数を添える', () => {
    expect(batchLegsNotice([added(1), added(1)])).toBe('明細 2 枚から足を 2 本追加しました');
    expect(batchLegsNotice([added(2), { kind: 'none', notice: ADD_LEGS_MSG.allPresent }])).toBe(
      '明細 1 枚から足を 2 本追加しました。1 枚からは追加していません',
    );
  });
  it('1 枚なら 1 枚ずつのときと同じ文', () => {
    expect(batchLegsNotice([added(1)])).toBe('明細から足を 1 本追加しました');
    expect(batchLegsNotice([{ kind: 'none', notice: ADD_LEGS_MSG.noRows }])).toBe(
      ADD_LEGS_MSG.noRows,
    );
  });
  it('1 本も入らない: 理由が 1 種類ならその文、ばらばらなら決まった文', () => {
    const none = (notice: string) => ({ kind: 'none' as const, notice });
    expect(batchLegsNotice([none(ADD_LEGS_MSG.allPresent), none(ADD_LEGS_MSG.allPresent)])).toBe(
      ADD_LEGS_MSG.allPresent,
    );
    expect(batchLegsNotice([none(ADD_LEGS_MSG.allPresent), none(ADD_LEGS_MSG.noRows)])).toBe(
      '選んだ 2 枚から追加できる足はありませんでした。足は変わっていません。',
    );
  });
});
