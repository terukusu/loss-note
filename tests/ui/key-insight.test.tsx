// 振り返りの「規律コストが集まっている所」の文と、押せるもの（#502・C158）
import { describe, expect, it } from 'vitest';
import type { KeyInsight } from '../../core/key-insight';
import { KeyInsightCard } from '../../ui/src/components/KeyInsightCard';
import { keyInsightText } from '../../ui/src/lib/key-insight-view';

const base = { count: 5, total: 15, cost: -3.2, totalCost: -4 };
const text = (pattern: KeyInsight['pattern']) => keyInsightText({ ...base, pattern });

describe('keyInsightText', () => {
  it('条件は件数と割合', () => {
    expect(text({ kind: 'hour', id: 'h20' }).text).toBe(
      '20〜24 時に入った取引は 15 件のうち 5 件ですが、規律コストの 80%（−3.2R）を占めています',
    );
    expect(text({ kind: 'emotion', id: 'recoup' }).text).toContain('」を付けた取引は 15 件のうち');
    expect(text({ kind: 'hold', id: 'under1h' }).text).toMatch(/^保有が 1 時間未満の取引は/);
    expect(text({ kind: 'instrument', id: 'x', label: '銘柄 X' }).text).toMatch(/^銘柄 X の取引は/);
    expect(text({ kind: 'winStreak' }).text).toMatch(/^連勝の後の取引は/);
  });
  it('崩れ方は合計のうちいくらか', () => {
    expect(text({ kind: 'reason', id: 'lcWidened' }).text).toBe(
      '規律コスト −4.0R のうち −3.2R は、「LC を広げた」の 5 件です',
    );
  });
  it('絞れる条件だけ取引を見る', () => {
    expect(text({ kind: 'hour', id: 'h20' }).trail).toBeNull();
    expect(text({ kind: 'reason', id: 'lcWidened' }).trail).toEqual({
      kind: 'reason',
      id: 'lcWidened',
    });
  });
});

describe('KeyInsightCard', () => {
  const json = (props: Parameters<typeof KeyInsightCard>[0]) =>
    JSON.stringify(KeyInsightCard(props), (k, v) => (k.startsWith('__') ? undefined : v));
  it('会話の置き場が無ければ AI に聞くを出さない', () => {
    const k = text({ kind: 'hour', id: 'h20' });
    expect(json({ k })).not.toContain('sparkle');
    expect(json({ k, onAsk: () => {} })).toContain('sparkle');
  });
});
