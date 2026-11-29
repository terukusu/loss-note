// AI の答えの数字の照合（Issue #305 の AC-6・例 #6）。値はすべて架空
import { describe, expect, it } from 'vitest';
import {
  collectSources,
  matches,
  numTokens,
  RULE_VALUES,
  unmatchedTokens,
} from '../../ui/src/lib/chat-numbers';

const RESULT = {
  total_count: 7,
  plan_rate_pct: 43,
  discipline_cost_r: -1.4,
  by_reason: [{ kind: 'lcWidened', trade_count: 2, discipline_cost_r: -1.4 }],
  grade_counts: { A: 1, B: 2, C: 1 },
  reasons: [{ kind: 'overRisk', text: '過剰リスク（2.5%）' }],
  trades: [
    { id: 't1', r: -2.4 },
    { id: 't2', r: null },
  ],
};
const SRC = collectSources([RESULT], ['この 3 件はどうですか']);

describe('トークン', () => {
  it('R・%・件だけ（符号・全角・小数）', () => {
    const t = numTokens('−2.4R と +1R、43%・７件、2026-11-19 の 10:00、節 5.6');
    expect(t.map((x) => [x.raw, x.value, x.cls, x.signed])).toEqual([
      ['−2.4R', -2.4, 'r', true],
      ['+1R', 1, 'r', true],
      ['43%', 43, 'pct', false],
      ['７件', 7, 'count', false],
    ]);
  });
  it('箇条書きの「- 」は符号にしない・英字に続く数字は数えない', () => {
    expect(numTokens('- 3 件').map((x) => x.value)).toEqual([3]);
    expect(numTokens('US30R').length).toBe(0);
  });
});

describe('照合（例 #6）', () => {
  it('結果の値は丸めの桁で合う・符号を書いたら向きも合う', () => {
    const [a, b, c] = numTokens('−2.4R、+2.4R、−2R');
    expect(a && matches(a, SRC)).toBe(true);
    expect(b && matches(b, SRC)).toBe(false);
    expect(c && matches(c, SRC)).toBe(true);
  });
  it('% と件数（キーの単位・grade_counts・配列の数・文字の中の値・本人の文）', () => {
    expect(
      unmatchedTokens('率は 43% で 7 件、広げたのは 2 件、リスク 2.5%、その 3 件', SRC),
    ).toEqual([]);
    expect(unmatchedTokens('率は 75% です', SRC).map((t) => t.raw)).toEqual(['75%']);
    expect(unmatchedTokens('−9.9R の損', SRC).map((t) => t.raw)).toEqual(['−9.9R']);
  });
  it('「1 件ずつ」は数え方の言い方で件数に数えない（#306 の 2 回目の評価の v04）', () => {
    expect(unmatchedTokens('1 件ずつ振り返れます。3件ずつでも', SRC)).toEqual([]);
    expect(unmatchedTokens('崩れは 9 件', SRC).map((t) => t.raw)).toEqual(['9 件']);
  });
  it('決まりの値は合う（1R・−1R・5 件・1〜2%）', () => {
    expect(unmatchedTokens('1R は −1R、5 件から、1〜2%', collectSources([]))).toEqual([]);
    expect(RULE_VALUES.count).toContain(5);
  });
  it('照らす元が無い答え（使い方の答え）は照らさない', () => {
    expect(unmatchedTokens('75% と 9 件', null)).toEqual([]);
  });
});
