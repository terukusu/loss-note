// 「数で見る」の指標のカード（Issue #48・設計書 6.1・C95）。値はすべて架空
// 例の表 #1〜#5 の文字・保存した取引からの指標の 1 件（L / S・外貨建て・資金なし・数量の倍率・両建てのまとまり）・描画
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import type { Grade } from '../../core/judge';
import type { GroupMember } from '../../core/position-group';
import type { AnsweredTrade } from '../../core/record';
import type { StoredPositionGroup } from '../../core/review-group';
import type { MetricItem } from '../../core/review-metrics';
import { MetricsCard } from '../../ui/src/components/MetricsCard';
import { METRICS_FEW, metricsModel } from '../../ui/src/lib/metrics-view';
import { reviewModel } from '../../ui/src/lib/review-view';
import { FIX, hedge, MON, main } from '../core/helpers/group-builder';
import { closedInfoTip } from './helpers/info-tip';
import { REVIEW_NOW, S1 } from './helpers/review-examples';
import { INSTRUMENTS, SNAP_1M, SNAP_NO_CAPITAL, stored } from './helpers/trade-examples';

const NONE: ReadonlySet<string> = new Set();
const OFF = { includeImports: false } as const;
const model = (
  trades: readonly AnsweredTrade[],
  over: Partial<Parameters<typeof reviewModel>[1]> = {},
) =>
  reviewModel(trades, {
    hidden: NONE,
    includeImports: false,
    instruments: INSTRUMENTS,
    now: REVIEW_NOW,
    ...over,
  });

/** 保存した取引の記録の一部を差し替える（既定の記録を混ぜない） */
const withRecord = (t: AnsweredTrade, rec: Partial<AnsweredTrade['record']>): AnsweredTrade => ({
  ...t,
  record: { ...t.record, ...rec },
});

function item(i: number, grade: Grade, r: number, risk: number, ratio: number): MetricItem {
  return {
    id: `t${i}`,
    exitTime: 1_763_000_000_000 + i,
    createdAt: i,
    grade,
    r,
    imported: false,
    riskPct: risk,
    sizingRatio: ratio,
  };
}

/** 例の表 #1〜#5（決済の古い順） */
const EXAMPLE: readonly MetricItem[] = [
  item(1, 'A', -1.0, 1.0, 1.0),
  item(2, 'safeWin', 2.0, 1.0, 1.0),
  item(3, 'B', -1.5, 2.0, 2.0),
  item(4, 'riskyWin', 1.0, 0.5, 0.5),
  item(5, 'safeWin', 0.5, 1.0, 1.0),
];

describe('例の表 #1〜#5 の文字', () => {
  const m = metricsModel(EXAMPLE, OFF);

  it('4 行 × 実際 / 計画どおりだったら', () => {
    expect(m.rows.map((r) => [r.label, r.actual, r.planned])).toEqual([
      ['PF', '1.40', '1.75'],
      ['期待値（1 件あたり）', '+0.2R', '+0.3R'],
      ['最大ドローダウン', '−1.5R', '−1.0R'],
      ['最大ドローダウン（資金の %）', '−3.0%', '−1.0%'],
    ]);
    expect(m.fewText).toBeNull();
  });

  it('サイズの妥当さと危ない勝ちの 1 行', () => {
    expect(m.sizing).toEqual({
      lead: '数量の比 5 件 · 平均 1.1 倍 · 最大 2.0 倍',
      over: '許容を超えた 1 件（20%）',
    });
    expect(m.notes).toEqual(['危ない勝ち 1 件を含みます（除くと 4 件で件数が少ない）']);
  });

  it('E1 勝ちだけ: 「負けなし」・下げなし「±0.0R」「±0.0%」', () => {
    const wins = [1, 2, 0.5, 1, 1].map((r, i) => item(i, 'safeWin', r, 1, 1));
    const w = metricsModel(wins, OFF);
    expect(w.rows.map((r) => r.actual)).toEqual(['負けなし', '+1.1R', '±0.0R', '±0.0%']);
  });

  it('R の出た単位が 0 件: 下げも「件数が少ない」（±0.0R を事実のように見せない）', () => {
    const none = metricsModel([], OFF);
    expect(none.rows.map((r) => r.actual)).toEqual([METRICS_FEW, METRICS_FEW, METRICS_FEW]);
  });

  it('危ない勝ちを除いた 1 行は名前と数の間で折らない', () => {
    const six = metricsModel([...EXAMPLE, item(6, 'safeWin', 1, 1, 1)], OFF);
    expect(six.notes).toEqual(['危ない勝ち 1 件を除くと PF\u00a01.40 · 期待値\u00a0+0.2R']);
  });

  it('E10 R の出た単位が 4 件: PF・期待値は「件数が少ない」、下げは出す', () => {
    const few = metricsModel(EXAMPLE.slice(0, 4), OFF);
    expect(few.rows[0]).toMatchObject({ actual: METRICS_FEW, planned: METRICS_FEW, few: true });
    expect(few.rows[1]).toMatchObject({ actual: METRICS_FEW, planned: METRICS_FEW, few: true });
    expect(few.rows[2]?.actual).toBe('−1.5R');
    expect(few.fewText).toBe('あと 1 件で PF・期待値が表示されます（R の出た取引 4 件）');
    // 比の出た単位も 4 件: 割合は出さない
    expect(few.sizing?.over).toBe('許容を超えた 1 件');
  });
});

describe('保存した取引からの指標（S1: 資金 1,000,000 円・許容 1%・1R 5,000 円 = 0.5%）', () => {
  it('R の出た 6 件・LC なしの C は入れない（E6）・比 0.5 倍', () => {
    // R: −1, +2, −1.6, +0.5, −0.8, +1.2（5 件目は LC なし）。実際 PF 3.7 ÷ 3.4、計画どおり 3.7 ÷ 2.8
    // 累積 −1, +1, −0.6, −0.1, −0.9, +0.3 → 下げ 1.9。計画どおり −1, +1, 0, +0.5, −0.3, +0.9 → 1.3
    // % は × 0.5: 0.95 → 切り上げ 1.0%、0.65 → 0.7%
    const m = model(S1).metrics;
    expect(m.rows.map((r) => [r.actual, r.planned])).toEqual([
      ['1.09', '1.32'],
      ['+0.1R', '+0.2R'],
      ['−1.9R', '−1.3R'],
      ['−1.0%', '−0.7%'],
    ]);
    expect(m.metrics.count).toBe(6);
    expect(m.sizing).toEqual({
      lead: '数量の比 6 件 · 平均 0.5 倍 · 最大 0.5 倍',
      over: '許容を超えた 0 件（0%）',
    });
    expect(m.notes[0]).toBe('R が出ない 1 件は入れていません');
  });

  it('E4 S の取引は L と同じ R・同じ指標', () => {
    const asS = S1.map((t) =>
      withRecord(t, {
        side: 'S',
        ...(t.record.lc === undefined ? {} : { lc: 100.5 }),
        ...(t.record.lcMove.kind === 'widened'
          ? { lcMove: { kind: 'widened' as const, after: 100.8 } }
          : {}),
        exit: { ...t.record.exit, price: 200 - t.record.exit.price },
      }),
    );
    expect(model(asS).metrics.rows).toEqual(model(S1).metrics.rows);
  });

  it('E7 資金が未設定の取引は R の指標に入り、% と比に入らない', () => {
    const [first, ...rest] = S1;
    if (!first) throw new Error('S1 が空');
    const noCap = { ...first, snapshot: SNAP_NO_CAPITAL };
    const m = model([noCap, ...rest]).metrics;
    expect(m.metrics.count).toBe(6);
    expect(m.metrics.pct?.missing).toBe(1);
    expect(m.metrics.sizing?.count).toBe(5);
    expect(m.notes).toContain('資金の % が出ない 1 件は % に入れていません');
  });

  it('E5 外貨建て（USD 建て・円の口座・為替 150）: リスク（%）は口座の通貨の 1R ÷ 資金', () => {
    const usd = {
      ...SNAP_1M,
      instrument: { ...SNAP_1M.instrument, priceCurrency: 'USD' },
    };
    // L、イン 100.00、LC 99.50、数量 100、為替 150、決済 99.50 → 1R = 0.5 × 100 × 150 = 7,500 円 = 0.75%・比 0.75
    const t = stored(
      'usd',
      {
        entries: [{ price: 100, quantity: 100 }],
        exit: {
          time: REVIEW_NOW - 3_600_000,
          price: 99.5,
          fxRate: 150,
          orderType: 'unknown',
          reason: 'other',
          gapSlip: 'unanswered',
        },
      },
      { snapshot: usd },
    );
    const m = model([t]).metrics.metrics;
    expect(m.pct?.actual).toBeCloseTo(0.75, 9);
    expect(m.sizing?.max).toBeCloseTo(0.75, 9);
  });

  it('E11 すべての数量を 2 倍にしても R の指標は同じ・% は 2 倍', () => {
    const doubled = S1.map((t) =>
      withRecord(t, {
        entries: t.record.entries.map((e) => ({ ...e, quantity: e.quantity * 2 })) as never,
        ...(t.record.statementPnlYen === undefined
          ? {}
          : { statementPnlYen: t.record.statementPnlYen * 2 }),
      }),
    );
    const a = model(S1).metrics.metrics;
    const b = model(doubled).metrics.metrics;
    expect(b.actual).toEqual(a.actual);
    expect(b.planned).toEqual(a.planned);
    expect(b.pct?.actual).toBeCloseTo((a.pct?.actual ?? 0) * 2, 9);
  });

  it('E8 取り込みは既定で外し、含めると入る', () => {
    const imp = S1.map((t) => withRecord(t, { source: 'import' }));
    expect(model(imp).metrics.metrics.count).toBe(0);
    const on = model(imp, { includeImports: true });
    expect(on.metrics.metrics.count).toBe(on.review.curve.length);
    expect(on.metrics.metrics.count).toBeGreaterThan(0);
  });
});

describe('E9 両建てのまとまりは 1 件', () => {
  const asStored = (m: GroupMember): AnsweredTrade =>
    ({ schemaVersion: 1, updatedAt: 0, ...m.trade }) as AnsweredTrade;
  const F1 = main({ exitPrice: 38_600 }, 'f1');
  const C1 = hedge({ price: 38_450, exitPrice: 38_620 }, 'c1');
  const H1: StoredPositionGroup = {
    id: 'g1',
    schemaVersion: 1,
    members: [F1, C1].map((m) => ({ tradeId: m.tradeId, role: m.role })),
    exit: { orderType: 'market' },
    createdAt: 1,
    updatedAt: 1,
  };

  it('メンバー 2 件 → 指標の 1 件（まとまりの R）', () => {
    const m = model([asStored(F1), asStored(C1)], {
      range: { from: FIX - 86_400_000, to: MON + 86_400_000 },
      groups: [H1],
      instruments: [],
      now: MON,
    }).metrics.metrics;
    expect(m.count).toBe(1);
    expect(m.actual.expectancy).toBeCloseTo(1.5, 9);
  });
});

// ---- 描画（AC-7）----
interface El {
  readonly type: string;
  readonly props: Record<string, unknown>;
  readonly children: Node[];
}
type Node = El | string;

function expand(v: unknown): Node[] {
  if (v === null || v === undefined || typeof v === 'boolean') return [];
  if (typeof v === 'string' || typeof v === 'number') return [String(v)];
  if (Array.isArray(v)) return v.flatMap(expand);
  const vn = v as VNode<Record<string, unknown>>;
  const tip = closedInfoTip(vn);
  if (tip) return expand(tip);
  if (typeof vn.type === 'function') return expand((vn.type as (p: unknown) => unknown)(vn.props));
  const { children, ...props } = vn.props ?? {};
  return [{ type: String(vn.type), props, children: expand(children) }];
}
function all(nodes: Node[], pred: (e: El) => boolean, out: El[] = []): El[] {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (pred(n)) out.push(n);
    all(n.children, pred, out);
  }
  return out;
}
const text = (n: Node | Node[]): string =>
  Array.isArray(n) ? n.map(text).join('') : typeof n === 'string' ? n : text(n.children);

describe('カードの描画', () => {
  it('表の見出しは 実際 / 計画どおりだったら、行は 4 つ', () => {
    const t = expand(<MetricsCard m={metricsModel(EXAMPLE, OFF)} />);
    expect(all(t, (e) => e.type === 'thead').map(text)).toEqual(['指標実際計画どおりだったら']);
    const rows = all(t, (e) => e.type === 'tbody').flatMap((b) => all([b], (e) => e.type === 'tr'));
    expect(rows.map((r) => text(r))).toEqual([
      'PF1.401.75',
      '期待値（1 件あたり）+0.2R+0.3R',
      '最大ドローダウン−1.5R−1.0R',
      '最大ドローダウン（資金の %）−3.0%−1.0%',
    ]);
    expect(text(t)).toContain('数量の比 5 件 · 平均 1.1 倍 · 最大 2.0 倍');
  });

  it('AC-7: R の出た単位が 5 件未満なら PF と期待値の場所に「件数が少ない」が出て数字が出ない', () => {
    const t = expand(<MetricsCard m={metricsModel(EXAMPLE.slice(0, 3), OFF)} />);
    const cells = all(t, (e) => e.type === 'tr')
      .slice(1)
      .map((tr) => all([tr], (e) => e.type === 'td').map(text));
    expect(cells[0]).toEqual([METRICS_FEW, METRICS_FEW]);
    expect(cells[1]).toEqual([METRICS_FEW, METRICS_FEW]);
    expect(text(t)).not.toMatch(/PF\d/);
  });
});
