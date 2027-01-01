// AI チャットの読むだけの道具（Issue #305 の AC-1〜AC-3）。値はすべて架空（実際の記録を写さない）。
// 合成の取引（insight-examples.ts の tagged = 決済 2026-11-13〜11-19・今日 11-19）で道具の結果を作り、振り返り・取引の詳細の
// 画面と同じ数になることと、送る項目の許可リストを固定する。見本 tests/fixtures/records/chat-tools.json は API の
// test_chat_tools_fixture.py が結果の検査（statement_read.chat_tools.check_result）に通し、評価の道具 eval-chat が道具の結果として
// 使う。作り直しは `UPDATE_FIXTURES=1 npx vitest run tests/ui/chat-tools.test.ts`
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import {
  compareRangesOf,
  errorText,
  findTradesResult,
  MAX_RESULT_BYTES,
  parseToolCall,
  periodInputOf,
  type RangeData,
  rangeOf,
  ratePct,
  reasonTextOf,
  refsOf,
  resultText,
  reviewBreakdownResult,
  reviewCompareResult,
  reviewPeriodResult,
  roundR,
  TOOL_ENUMS,
  TOOL_NAMES,
  tradeDetailResult,
} from '../../ui/src/lib/chat-tools';
import { shownJudgment } from '../../ui/src/lib/detail-view';
import { EMOTION_TEXT } from '../../ui/src/lib/emotion-tags';
import { formatR, formatRate } from '../../ui/src/lib/format';
import { insightModel } from '../../ui/src/lib/insight-view';
import { formatPf } from '../../ui/src/lib/metrics-view';
import { groupStateOf } from '../../ui/src/lib/position-group';
import { BREACH_NAME } from '../../ui/src/lib/reasons';
import { summarize } from '../../ui/src/lib/record-form';
import { reviewModel } from '../../ui/src/lib/review-view';
import { BEFORE_TRADES, CUT_TRADES, CHAT_TRADES as TRADES } from './helpers/chat-tool-examples';
import { INSTRUMENTS as GROUP_INSTRUMENTS, h2, MON } from './helpers/group-examples';
import { tagged } from './helpers/insight-examples';
import { exitAt, REVIEW_NOW } from './helpers/review-examples';
import { INSTRUMENTS, pendingOf } from './helpers/trade-examples';

const node = (
  globalThis as unknown as {
    process: {
      env: Record<string, string | undefined>;
      getBuiltinModule(id: 'node:fs'): {
        readFileSync(p: URL, enc: 'utf8'): string;
        writeFileSync(p: URL, data: string): void;
      };
    };
  }
).process;
const fs = node.getBuiltinModule('node:fs');
const FIXTURE = new URL('../fixtures/records/chat-tools.json', import.meta.url);

const DATA = { trades: TRADES, truncated: false, groups: [], groupMembers: [] };
const ENV = { instruments: INSTRUMENTS, hidden: new Set<string>() };
const WEEK = { period: '7d' } as const;
const RANGE = rangeOf(WEEK, REVIEW_NOW);

const CUTS = { trades: [...CUT_TRADES], truncated: false, groups: [], groupMembers: [] };

describe('入力（AC-1）', () => {
  it('道具は読むだけの 5 本', () => {
    expect(TOOL_NAMES).toEqual([
      'review_period',
      'review_breakdown',
      'review_compare',
      'find_trades',
      'trade_detail',
    ]);
  });
  it.each([
    ['review_period', { period: '7d' }, true],
    ['review_period', { period: 'custom', from: '2026-11-01', to: '2026-11-19' }, true],
    ['review_period', { period: 'custom', from: '2026-11-01' }, false],
    ['review_period', { period: '7d', from: '2026-11-01' }, false],
    ['review_period', { period: '2w' }, false],
    ['review_period', { period: '7d', extra: 1 }, false],
    ['review_breakdown', { period: '3m' }, true],
    ['review_breakdown', { period: '3m', by: 'hour' }, false],
    ['review_compare', { period: '7d' }, true],
    ['review_compare', { period: '7d', before_from: '2026-11-01', before_to: '2026-11-05' }, true],
    ['review_compare', { period: '7d', before_from: '2026-11-01' }, false],
    ['review_compare', { period: '7d', before: '1m' }, false],
    ['find_trades', { period: '1m', breach: 'lcWidened', limit: 5 }, true],
    ['find_trades', { period: '1m', grade: 'none' }, true],
    ['find_trades', { period: '1m', limit: 21 }, false],
    ['find_trades', { period: '1m', emotion: 'nope' }, false],
    ['trade_detail', { trade_id: 'c3' }, true],
    ['trade_detail', { trade_id: '../x' }, false],
    ['set_emotions', { trade_id: 'c3' }, false],
  ])('%s %j → 通るか %s', (name, input, ok) => {
    expect(parseToolCall(name, input) !== null).toBe(ok);
  });
  it('指定の期間の誤り（順・長さ）は範囲が出ない = bad_period', () => {
    expect(
      rangeOf({ period: 'custom', from: '2026-11-19', to: '2026-11-01' }, REVIEW_NOW),
    ).toBeNull();
    expect(
      rangeOf({ period: 'custom', from: '2025-01-01', to: '2026-11-19' }, REVIEW_NOW),
    ).toBeNull();
  });
  it('振り返りの期間の選択 → 入力（指定の日付・取り込み）', () => {
    expect(periodInputOf({ key: '7d', imports: false })).toEqual({ period: '7d' });
    expect(
      periodInputOf({ key: 'custom', from: '2026-11-01', to: '2026-11-02', imports: true }),
    ).toEqual({ period: 'custom', from: '2026-11-01', to: '2026-11-02', include_imports: true });
  });
});

describe('丸め（画面の書き方と同じ値）', () => {
  it.each([-2.44, -2.45, 0.04, 1.25, -0.04])('R %s の数字は formatR と同じ', (r) => {
    const digits = (x: string) => x.replace(/[−+±R]/g, '');
    expect(digits(formatR(roundR(r)))).toBe(digits(formatR(r)));
  });
  it.each([0.004, 0.5, 0.996, 1, 0])('率 %s は formatRate と同じ', (rate) => {
    expect(`${ratePct(rate)}%`).toBe(formatRate(rate));
  });
});

describe('review_period（AC-3: 振り返りの画面と同じ数）', () => {
  if (!RANGE) throw new Error('range');
  const got = reviewPeriodResult(WEEK, RANGE, DATA, ENV);
  const model = reviewModel(TRADES, {
    hidden: new Set(),
    includeImports: false,
    instruments: INSTRUMENTS,
    now: REVIEW_NOW,
    range: RANGE,
  });
  const insight = insightModel(TRADES, { hidden: new Set(), includeImports: false, range: RANGE });
  it('件数・計画どおり率・規律コスト・運が振り返りの表示と同じ', () => {
    expect(got.period).toEqual({
      key: '7d',
      from: '2026-11-13',
      to: '2026-11-19',
      include_imports: false,
    });
    expect(got.total_count).toBe(model.review.total);
    expect(`${got.plan_rate_pct}%`).toBe(model.rateText);
    expect(formatR(got.discipline_cost_r)).toBe(model.costText);
    expect(got.grade_counts).toEqual(model.review.counts);
    expect(got.lucky_win_count).toBe(model.review.luck.count);
  });
  it('崩れ方・心理の行が気づきの表示と同じ（件数の多い順）', () => {
    expect(got.by_reason.map((r) => [r.kind, r.trade_count])).toEqual(
      (insight.reason?.main ?? [])
        .concat(insight.reason?.few ?? [])
        .map((r) => [r.kind, Number(r.countText.replace(/\D/g, ''))]),
    );
    expect(got.by_emotion.map((r) => r.id)).toEqual(insight.rows.map((r) => r.id));
    expect(got.more_topics).toEqual([
      { id: 'noExitPlan', name: expect.any(String), trade_count: 1 },
      { id: 'notes', name: '自分で書いた行', trade_count: 1 },
    ]);
  });
  it('指標が「数で見る」のカードと同じ（#348）', () => {
    const m = got.metrics;
    if (!m) throw new Error('metrics');
    // 0 に丸まる値の符号は渡さない（roundR）
    const zero = (x: string) => x.replace(/^−(?=0\.0R$)/, '±');
    const cells = model.metrics.rows.map((r) => [r.key, zero(r.actual), zero(r.planned)]);
    const pct = (x: number | null) =>
      x === null ? '' : x === 0 ? '±0.0%' : `−${(-x).toFixed(1)}%`;
    expect([
      ['pf', formatPf(m.pf), formatPf(m.planned_pf)],
      ['expectancy', formatR(m.expectancy_r ?? NaN), formatR(m.planned_expectancy_r ?? NaN)],
      ['drawdown', formatR(m.max_drawdown_r ?? NaN), formatR(m.planned_max_drawdown_r ?? NaN)],
      ['drawdownPct', pct(m.max_drawdown_pct), pct(m.planned_max_drawdown_pct)],
    ]).toEqual(cells);
    expect(m.trade_count).toBe(model.metrics.metrics.count);
    expect(m.sizing?.over_count).toBe(model.metrics.metrics.sizing?.over);
    expect(model.metrics.sizing?.lead).toContain(`最大 ${m.sizing?.max_times.toFixed(1)} 倍`);
  });
  it('R の出た取引が 5 件未満なら PF・期待値を渡さない。1 件も無ければ鍵が無い（#348）', () => {
    const few = reviewPeriodResult(WEEK, RANGE, { ...DATA, trades: TRADES.slice(0, 2) }, ENV);
    expect(few.metrics).toMatchObject({ enough: false, pf: null, expectancy_r: null });
    const none = reviewPeriodResult(WEEK, RANGE, { ...DATA, trades: [] }, ENV);
    expect('metrics' in none).toBe(false);
  });
  it('消した印の取引は外す', () => {
    const v = reviewPeriodResult(WEEK, RANGE, DATA, { ...ENV, hidden: new Set(['c3']) });
    expect(v.total_count).toBe(got.total_count - 1);
  });
  it('金額・価格・資金のキーが無い', () => {
    const text = JSON.stringify(got);
    for (const k of ['yen', 'Yen', 'price', 'capital', 'pnl', 'account'])
      expect(text).not.toContain(k);
  });
});

describe('review_compare（#501）', () => {
  // 後 = CHAT_TRADES の 7 日（11/13〜11/19）、前 = その前の 7 日（11/06〜11/12）の合成の 6 件
  const ranges = compareRangesOf(WEEK, REVIEW_NOW);
  if (!ranges) throw new Error('ranges');
  const BEFORE = { trades: [...BEFORE_TRADES], truncated: false, groups: [], groupMembers: [] };
  const got = reviewCompareResult(WEEK, ranges, { after: DATA, before: BEFORE }, ENV);
  it('前の期間を省くと、すぐ前の同じ日数', () => {
    expect([got.before.period.from, got.before.period.to]).toEqual(['2026-11-06', '2026-11-12']);
    expect([got.after.period.from, got.after.period.to]).toEqual(['2026-11-13', '2026-11-19']);
  });
  it('重なる・後ろの・順が逆の前の期間は出さない（bad_period）', () => {
    for (const [a, b] of [
      ['2026-11-10', '2026-11-13'],
      ['2026-11-20', '2026-11-22'],
      ['2026-11-05', '2026-11-01'],
    ] as const)
      expect(
        compareRangesOf({ period: '7d', before_from: a, before_to: b }, REVIEW_NOW),
      ).toBeNull();
  });
  it('後の側は期間の集計（振り返りのタブ）と同じ数', () => {
    const p = reviewPeriodResult(WEEK, ranges.after, DATA, ENV);
    expect(got.after).toMatchObject({
      total_count: p.total_count,
      plan_rate_pct: p.plan_rate_pct,
      loss_r: p.loss_r,
      discipline_cost_r: p.discipline_cost_r,
    });
  });
  it('前の側の手計算: 6 件・計画どおり 2 件 = 33%・規律コスト −1.5 − 1.0 − 0.5 = −3.0R（1 件あたり −0.5R）', () => {
    expect(got.before).toMatchObject({
      total_count: 6,
      plan_rate_pct: 33,
      discipline_cost_r: -3,
      cost_per_trade_r: -0.5,
    });
    expect(got.before_trades.map((t) => [t.id, t.lost_r])).toEqual([
      ['p1', -1.5],
      ['p2', -1],
      ['p3', -0.5],
    ]);
  });
  it('差は丸めた値どうしの引き算・良くなったが、件数が少なく言い切れない', () => {
    expect(got.diff.plan_rate_pct).toBe((got.after.plan_rate_pct ?? 0) - 33);
    expect(got.discipline).toBe('better');
    expect(got.clear).toBe(false);
  });
  it('札にできる取引 = 前と後の行', () => {
    expect(refsOf('review_compare', got).map((r) => r.id)).toEqual([
      ...got.after_trades.map((t) => t.id),
      ...got.before_trades.map((t) => t.id),
    ]);
  });
  it('金額・価格・資金のキーが無い', () => {
    expect(JSON.stringify(got)).not.toMatch(/yen|price|capital|account/i);
  });
});

describe('review_breakdown（#500）', () => {
  if (!RANGE) throw new Error('range');
  const got = reviewBreakdownResult(WEEK, RANGE, CUTS, ENV);
  const period = reviewPeriodResult(WEEK, RANGE, CUTS, ENV);
  it('どの切り口も、行の件数 + 不明 = 期間の件数、R の合計 = 期間の R', () => {
    expect(got.total_count).toBe(period.total_count);
    for (const cut of [got.by_entry_hour, got.by_entry_weekday, got.by_hold_time, got.by_side]) {
      const n = cut.rows.reduce((s, r) => s + r.trade_count, 0) + cut.unknown_count;
      expect(n).toBe(got.total_count);
    }
    const r = got.by_side.rows.reduce((s, x) => s + x.actual_r, 0);
    expect(Math.abs(r - period.actual_r)).toBeLessThan(0.11);
  });
  it('朝と夜の差（+3.6 ÷ 6 = +0.6R・−4.2 ÷ 6 = −0.7R）', () => {
    expect(
      got.by_entry_hour.rows.map((r) => [r.name, r.trade_count, r.win_count, r.avg_r]),
    ).toEqual([
      ['8〜12 時', 6, 4, 0.6],
      ['20〜24 時', 6, 1, -0.7],
    ]);
    expect(got.by_hold_time.rows.map((r) => r.name)).toEqual(['1 時間未満', '1〜4 時間']);
  });
  it('5 件未満の行は平均 R を渡さない', () => {
    for (const r of got.by_entry_weekday.rows) {
      expect(r.avg_r === null).toBe(r.r_trade_count < 5);
    }
  });
  it('金額・価格・資金のキーが無い', () => {
    expect(JSON.stringify(got)).not.toMatch(/yen|price|capital/i);
  });
});

describe('find_trades（例 #2）', () => {
  if (!RANGE) throw new Error('range');
  it('崩れ方で絞り、新しい順に ID・日・銘柄・向き・判定・R・崩れの文', () => {
    const v = findTradesResult({ ...WEEK, breach: 'lcWidened' }, RANGE, DATA, ENV);
    expect(v.match_count).toBe(2);
    expect(v.trades.map((t) => t.id)).toEqual(['c7', 'c3']);
    expect(v.trades[1]).toEqual({
      id: 'c3',
      exit_date: '2026-11-15',
      instrument: INSTRUMENTS[0]?.name,
      side: 'L',
      grade: 'B',
      grade_name: expect.stringContaining('悪い損失'),
      r: -2.4,
      breach: 'LC を広げた',
      position_group: false,
    });
  });
  it('判定・心理・銘柄の名前・件数で絞る', () => {
    expect(
      findTradesResult({ ...WEEK, grade: 'C' }, RANGE, DATA, ENV).trades.map((t) => t.id),
    ).toEqual(['c5']);
    expect(
      findTradesResult({ ...WEEK, emotion: 'fear' }, RANGE, DATA, ENV).trades.map((t) => t.id),
    ).toEqual(['c7', 'c1']);
    expect(findTradesResult({ ...WEEK, instrument: 'zzz' }, RANGE, DATA, ENV).match_count).toBe(0);
    // off = 崩れの取引すべて（B・危ない勝ち・C。振り返りの「崩れの取引」と同じ。件数は match_count。評価の v04）
    const off = findTradesResult({ ...WEEK, grade: 'off' }, RANGE, DATA, ENV);
    expect(
      off.trades.every((t) => t.grade === 'B' || t.grade === 'riskyWin' || t.grade === 'C'),
    ).toBe(true);
    expect(off.match_count).toBe(off.trades.length);
    expect(off.trades.map((t) => t.id)).toEqual(expect.arrayContaining(['c3', 'c5', 'c7']));
    expect(parseToolCall('find_trades', { period: '7d', grade: 'off' })).not.toBeNull();
    const two = findTradesResult({ ...WEEK, limit: 2 }, RANGE, DATA, ENV);
    expect([two.match_count, two.trades.length]).toEqual([7, 2]);
  });
});

describe('trade_detail', () => {
  const c3 = TRADES[2] as StoredTrade;
  const v = tradeDetailResult(c3, INSTRUMENTS);
  it('判定・理由・R・物差し・行動の答え・心理・Good / More', () => {
    expect([v.grade, v.r, v.breach]).toEqual(['B', -2.4, 'LC を広げた']);
    expect(v.reasons.map((r) => r.kind)).toContain('lcWidened');
    expect(v.ruler.map((x) => x.kind)).toEqual(
      expect.arrayContaining(['plannedLc', 'exit', 'entry']),
    );
    expect(v.taps.map((x) => x.question)).toContain('LC を動かしたか');
    expect(v.emotions).toEqual(['祈り', '切れない']);
    expect(v.more.notes).toEqual(['架空のメモ: 広げる前に決める']);
  });
  it('理由・行動の答えに価格を入れない（LC の前後の価格を外す）', () => {
    expect(reasonTextOf({ kind: 'lcWidened', from: 99.5, to: 98.3 })).toBe('LC を広げた');
    const answers = v.taps.map((x) => x.answer).join(' ');
    expect(answers).not.toMatch(/99|98/);
    expect(JSON.stringify(v)).not.toMatch(/price|Yen|capital/);
  });
  it('総評は先頭の 1 行だけ', () => {
    expect(tradeDetailResult(TRADES[6] as StoredTrade, INSTRUMENTS).comment_head).toBe(
      '架空の総評の 1 行目',
    );
  });
  it('チャートの状態と R の出ない理由（#504。画面と同じ文）', () => {
    expect(v.chart.state).toBe('noTime');
    expect(v.r_note).toBeNull();
    const c4 = tradeDetailResult(TRADES[3] as StoredTrade, INSTRUMENTS);
    expect(c4.chart).toEqual({
      state: 'cannot',
      text: 'この取引のチャートは、アプリでは作れません。この時期の相場データが残っていません',
      next: 'スクショを入れて振り返れます',
    });
    expect(tradeDetailResult(TRADES[4] as StoredTrade, INSTRUMENTS).r_note).toBe(
      'LC が無いため表示されません',
    );
  });
  it('札の中身（refsOf）', () => {
    expect(refsOf('trade_detail', v)).toEqual([
      expect.objectContaining({ id: 'c3', date: '2026-11-15', grade: 'B' }),
    ]);
    expect(refsOf('review_period', {})).toEqual([]);
  });
});

describe('結果の大きさ（R3）', () => {
  it('6 KiB を超えたら長い配列の末尾から落として rows_truncated', () => {
    const big = {
      trades: Array.from({ length: 200 }, (_, i) => ({ id: `t${i}`, note: 'あ'.repeat(30) })),
      rows_truncated: false,
    };
    const text = resultText(big);
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(MAX_RESULT_BYTES);
    const parsed = JSON.parse(text) as typeof big;
    expect(parsed.rows_truncated).toBe(true);
    expect(parsed.trades[0]?.id).toBe('t0');
  });
  it('誤りは決まった形', () => {
    expect(errorText('not_found')).toBe('{"error":"not_found"}');
  });
});

describe('見本 chat-tools.json（AC-2。API の結果の検査・評価の道具が使う）', () => {
  it('見本は今の道具の結果と同じ（ずれたら UPDATE_FIXTURES=1 で書き直す）', () => {
    if (!RANGE) throw new Error('range');
    const month = rangeOf({ period: '1m' }, REVIEW_NOW);
    if (!month) throw new Error('range');
    const cases = [
      { name: 'review_period', input: WEEK, result: reviewPeriodResult(WEEK, RANGE, DATA, ENV) },
      {
        name: 'find_trades',
        input: { period: '1m', breach: 'lcWidened' },
        result: findTradesResult({ period: '1m', breach: 'lcWidened' }, month, DATA, ENV),
      },
      {
        name: 'find_trades',
        input: { period: '7d' },
        result: findTradesResult(WEEK, RANGE, DATA, ENV),
      },
      ...TRADES.map((t) => ({
        name: 'trade_detail',
        input: { trade_id: t.id },
        result: tradeDetailResult(t, INSTRUMENTS),
      })),
      {
        name: 'review_breakdown',
        input: WEEK,
        result: reviewBreakdownResult(WEEK, RANGE, CUTS, ENV),
      },
      {
        name: 'review_compare',
        input: WEEK,
        result: (() => {
          const ranges = compareRangesOf(WEEK, REVIEW_NOW);
          if (!ranges) throw new Error('ranges');
          const before = { ...DATA, trades: [...BEFORE_TRADES] };
          return reviewCompareResult(WEEK, ranges, { after: DATA, before }, ENV);
        })(),
      },
    ].map((c) => ({ ...c, content: resultText(c.result) }));
    const built = {
      today: '2026-11-19',
      enums: TOOL_ENUMS,
      // 評価の道具（eval-chat の合成の道具）が絞り込みに使う名前（ID → 画面の名前）
      names: {
        emotions: Object.fromEntries(Object.entries(EMOTION_TEXT).map(([k, v]) => [k, v.name])),
        breach: BREACH_NAME,
      },
      cases: cases.map(({ name, input, content }) => ({ name, input, content })),
      // 許可リストを外れた結果（API が断る。例 #4）
      bad: [
        { name: 'trade_detail', content: JSON.stringify({ ...cases[3]?.result, pnl_yen: -24000 }) },
        { name: 'review_period', content: JSON.stringify({ ...cases[0]?.result, capital_yen: 1 }) },
        { name: 'find_trades', content: resultText({ error: 'secret' }) },
        { name: 'trade_detail', content: 'x'.repeat(MAX_RESULT_BYTES + 1) },
        // 振り返り待ちの印は true だけ（#369。false・1 は断る）
        {
          name: 'trade_detail',
          content: JSON.stringify({ ...cases[3]?.result, review_pending: false }),
        },
        {
          name: 'trade_detail',
          content: JSON.stringify({ ...cases[3]?.result, review_pending: 1 }),
        },
        {
          name: 'review_period',
          content: JSON.stringify({ ...cases[0]?.result, review_pending_count: -1 }),
        },
      ],
    };
    const json = `${JSON.stringify({ ...built, pendingCases: pendingCases() }, null, 2)}\n`;
    if (node.env.UPDATE_FIXTURES === '1') fs.writeFileSync(FIXTURE, json);
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(JSON.parse(json));
    // 決済の日は端末の時間帯の暦日（exitAt はローカルの 10:00）
    expect(new Date(exitAt(0)).getDate()).toBe(13);
  });
});

// ── 振り返り待ち（#369・C105 の例 E21〜E23）。既存の見本の取引（c1〜c7）とは別の合成の取引の組 ──
const P1 = pendingOf(tagged('p1', 5, 'A', -1, []), 'p1');
const X1 = tagged('x1', 4, 'none', -1, []);
const E21 = { trades: [P1, X1], truncated: false, groups: [], groupMembers: [] };
const E14_TRADES: StoredTrade[] = [
  tagged('j1', 0, 'A', -1, []),
  tagged('j2', 1, 'A', -0.8, []),
  pendingOf(tagged('p2', 1, 'C', -1, []), 'p2'),
  tagged('j3', 2, 'safeWin', 2, []),
  tagged('j4', 3, 'B', -1.4, []),
  tagged('j5', 4, 'C', -1, []),
  pendingOf(tagged('p3', 6, 'safeWin', 2, []), 'p3'),
];
const E23 = { trades: E14_TRADES, truncated: false, groups: [], groupMembers: [] };
/** 出どころが取り込みの振り返り待ち（#364 の一括の取り込みが作る形）と、取り込みの答えのある取引（phase-4 の N1） */
const PI1 = pendingOf(tagged('pi1', 3, 'A', -1, [], { source: 'import' }), 'pi1');
const XI1 = tagged('xi1', 2, 'A', -1, [], { source: 'import' });
const IMPORTED = { trades: [P1, PI1, XI1], truncated: false, groups: [], groupMembers: [] };
/**
 * 向き・原資産の価格の無い足つきの振り返り待ち（#377・C108。約定の履歴の取り込みが作る形）。結果の side は空の文字（形は変えない。
 * KEEP-7）
 */
const PN1: StoredTrade = (() => {
  const base = pendingOf(tagged('pn1', 3, 'A', -1, []), 'pn1');
  const { side: _side, ...rest } = base.record;
  const { price: _price, ...exit } = base.record.exit;
  const at = base.record.exit.time;
  return {
    ...base,
    record: {
      ...rest,
      entries: [{ quantity: 1, time: at - 3_600_000 }],
      exit,
      legs: [
        {
          id: 'l1',
          optionType: 'P',
          contractMonth: '2027-01',
          strike: 36_000,
          side: 'sell',
          quantity: 2,
          entry: { price: 120 },
          exit: { price: 50, kind: 'closed' },
        },
      ],
    } as StoredTrade['record'],
  };
})();
const NO_UNDERLYING = { trades: [PN1, X1], truncated: false, groups: [], groupMembers: [] };

/** 見本の pendingCases（API の test_chat_tools.py が結果の許可リストに通す） */
function pendingCases() {
  if (!RANGE) throw new Error('range');
  return [
    { name: 'find_trades', input: WEEK, result: findTradesResult(WEEK, RANGE, E21, ENV) },
    ...(['none', 'pending'] as const).map((grade) => ({
      name: 'find_trades',
      input: { ...WEEK, grade },
      result: findTradesResult({ ...WEEK, grade }, RANGE, E21, ENV),
    })),
    { name: 'trade_detail', input: { trade_id: 'p1' }, result: tradeDetailResult(P1, INSTRUMENTS) },
    { name: 'review_period', input: WEEK, result: reviewPeriodResult(WEEK, RANGE, E23, ENV) },
    {
      name: 'find_trades',
      input: { ...WEEK, grade: 'pending' },
      result: findTradesResult({ ...WEEK, grade: 'pending' }, RANGE, IMPORTED, ENV),
    },
    { name: 'review_period', input: WEEK, result: reviewPeriodResult(WEEK, RANGE, IMPORTED, ENV) },
    // #377: 向き・原資産の価格の無い振り返り待ち（入力は上の組と重ならない形 = 取り込みを含める）
    {
      name: 'find_trades',
      input: { ...WEEK, grade: 'pending', include_imports: true },
      result: findTradesResult(
        { ...WEEK, grade: 'pending', include_imports: true },
        RANGE,
        NO_UNDERLYING,
        ENV,
      ),
    },
    {
      name: 'trade_detail',
      input: { trade_id: 'pn1' },
      result: tradeDetailResult(PN1, INSTRUMENTS),
    },
  ].map(({ name, input, result }) => ({ name, input, content: resultText(result) }));
}

describe('#377 KEEP-7: 向き・原資産の価格の無い振り返り待ちの道具の結果', () => {
  it('find_trades・trade_detail の side は空の文字・振り返り待ちの印つき', () => {
    if (!RANGE) throw new Error('range');
    const found = findTradesResult({ ...WEEK, grade: 'pending' }, RANGE, NO_UNDERLYING, ENV);
    expect(found.trades.map((t) => [t.id, t.side, t.review_pending])).toEqual([['pn1', '', true]]);
    const d = tradeDetailResult(PN1, INSTRUMENTS);
    expect([d.side, d.review_pending]).toEqual(['', true]);
  });
});

describe('AC-10: 振り返り待ちは結果だけで判定なしと区別できる（#369・例 E21〜E23）', () => {
  if (!RANGE) throw new Error('range');
  it('E21: 絞り込みなし 2 行・振り返り待ちの行は印つきで判定・R・崩れの文なし。none は計算できない取引だけ、pending は振り返り待ちだけ', () => {
    const all = findTradesResult(WEEK, RANGE, E21, ENV);
    expect(all.match_count).toBe(2);
    const p = all.trades.find((t) => t.id === 'p1');
    expect(p).toMatchObject({
      review_pending: true,
      grade: null,
      r: null,
      breach: null,
      grade_name: '振り返り待ち',
    });
    const x = all.trades.find((t) => t.id === 'x1');
    expect(x?.grade_name).toBe('判定なし');
    expect(x !== undefined && 'review_pending' in x).toBe(false);
    const none = findTradesResult({ ...WEEK, grade: 'none' }, RANGE, E21, ENV);
    expect([none.match_count, none.trades.map((t) => t.id)]).toEqual([1, ['x1']]);
    const pend = findTradesResult({ ...WEEK, grade: 'pending' }, RANGE, E21, ENV);
    expect([pend.match_count, pend.trades.map((t) => t.id)]).toEqual([1, ['p1']]);
    const off = findTradesResult({ ...WEEK, grade: 'off' }, RANGE, E21, ENV);
    expect(off.match_count).toBe(0);
    // 札の判定の名前も「振り返り待ち」
    expect(
      refsOf('find_trades', JSON.parse(resultText(all))).find((r) => r.id === 'p1')?.gradeName,
    ).toBe('振り返り待ち');
  });
  it('E22: trade_detail は印つき・判定・R・リスク・理由・物差し・答えの札なし。銘柄・向き・決済の日は今どおり', () => {
    const d = tradeDetailResult(P1, INSTRUMENTS);
    expect(d).toMatchObject({
      review_pending: true,
      grade: null,
      grade_name: '振り返り待ち',
      r: null,
      risk_pct: null,
      breach: null,
      reasons: [],
      ruler: [],
      taps: [],
    });
    const base = tradeDetailResult(tagged('p1', 5, 'A', -1, []), INSTRUMENTS);
    expect([d.instrument, d.side, d.exit_date]).toEqual([
      base.instrument,
      base.side,
      base.exit_date,
    ]);
  });
  it('E23: review_period は数える件数 5・振り返り待ち 2・計画どおり率 60%・内訳は #363 の E14 と同じ', () => {
    const v = reviewPeriodResult(WEEK, RANGE, E23, ENV);
    expect(v.total_count).toBe(5);
    expect(v.review_pending_count).toBe(2);
    expect(v.plan_rate_pct).toBe(60);
    expect(v.grade_counts).toEqual({ A: 2, safeWin: 1, B: 1, riskyWin: 0, C: 1, none: 0 });
    // 振り返り待ちが無い期間は鍵が無い（答えのある取引だけの結果は今と同じ = KEEP-4）
    expect('review_pending_count' in reviewPeriodResult(WEEK, RANGE, DATA, ENV)).toBe(false);
  });
});

describe('取り込みの振り返り待ち（#369 のレビュー N1）: find_trades と review_period の数え方をそろえる', () => {
  if (!RANGE) throw new Error('range');
  it('取り込みの切り替えによらず、振り返り待ちは find_trades に出て、review_period の件数と同じ数', () => {
    const count = reviewPeriodResult(WEEK, RANGE, IMPORTED, ENV).review_pending_count;
    expect(count).toBe(2);
    const pend = findTradesResult({ ...WEEK, grade: 'pending' }, RANGE, IMPORTED, ENV);
    expect([pend.match_count, pend.trades.map((t) => t.id).sort()]).toEqual([2, ['p1', 'pi1']]);
    const withImports = findTradesResult(
      { ...WEEK, grade: 'pending', include_imports: true },
      RANGE,
      IMPORTED,
      ENV,
    );
    expect(withImports.match_count).toBe(count);
    // 取り込みの答えのある取引は今どおり切り替えで落とす（KEEP-4）
    const all = findTradesResult(WEEK, RANGE, IMPORTED, ENV);
    expect(all.trades.map((t) => t.id).sort()).toEqual(['p1', 'pi1']);
    const allIn = findTradesResult({ ...WEEK, include_imports: true }, RANGE, IMPORTED, ENV);
    expect(allIn.trades.map((t) => t.id).sort()).toEqual(['p1', 'pi1', 'xi1']);
    expect(
      reviewPeriodResult({ ...WEEK, include_imports: true }, RANGE, IMPORTED, ENV)
        .review_pending_count,
    ).toBe(2);
  });
});

describe('両建てのまとまり（#305 のレビュー B1・指摘 3）', () => {
  const { f, c, g } = h2();
  const byId = new Map([
    [f.id, f],
    [c.id, c],
  ]);
  const state = groupStateOf(g, byId);
  const range = { from: MON - 7 * 86_400_000, to: MON + 7 * 86_400_000 };
  // 保存の形のまとまり（core/record）を集計の入力の形（core/review-group）として渡す（範囲の一覧の応答と同じ読み方）
  const groups = [g] as unknown as NonNullable<RangeData['groups']>;
  const data: RangeData = { trades: [f, c], truncated: false, groups, groupMembers: [] };
  const env = { instruments: GROUP_INSTRUMENTS, hidden: new Set<string>() };
  it('trade_detail はまとまりが ok ならまとまりの判定・R（取引の詳細の shownJudgment と同じ）', () => {
    const own = tradeDetailResult(f, GROUP_INSTRUMENTS);
    const v = tradeDetailResult(f, GROUP_INSTRUMENTS, state);
    expect(state.kind).toBe('ok');
    const shown = state.kind === 'ok' && state.ev.ok ? state.ev : null;
    expect(v.judged_as_group).toBe(true);
    expect(v.grade).toBe(
      shownJudgment(summarize(f).judgment, { phase: 'ready', state, byId })?.grade,
    );
    expect(v.r).toBe(roundR(shown?.r ?? Number.NaN));
    expect(v.r).not.toBe(own.r);
    expect(own.judged_as_group).toBe(false);
    // 崩れたまとまりはその取引の値
    expect(tradeDetailResult(f, GROUP_INSTRUMENTS, { kind: 'broken', group: g })).toEqual(own);
  });
  it('find_trades の行（最初の本玉の 1 行）と同じ判定・R。review_period はまとまりを 1 件に数える', () => {
    const rows = findTradesResult({ period: '7d' }, range, data, env);
    expect(rows.trades.map((t) => t.id)).toEqual([f.id]);
    const v = tradeDetailResult(f, GROUP_INSTRUMENTS, state);
    expect([rows.trades[0]?.grade, rows.trades[0]?.r]).toEqual([v.grade, v.r]);
    expect(rows.trades[0]?.position_group).toBe(true);
    const sum = reviewPeriodResult({ period: '7d' }, range, data, env);
    const model = reviewModel([f, c], {
      hidden: new Set(),
      includeImports: false,
      instruments: GROUP_INSTRUMENTS,
      now: MON,
      range,
      groups,
      groupMembers: [],
    });
    expect(sum.total_count).toBe(1);
    expect(sum.total_count).toBe(model.review.total);
    expect(formatR(sum.discipline_cost_r)).toBe(model.costText);
  });
});
