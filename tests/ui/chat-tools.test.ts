// AI チャットの読むだけの道具（Issue #305 の AC-1〜AC-3）。値はすべて架空（実際の記録を写さない）。
// 合成の取引（insight-examples.ts の tagged = 決済 2026-11-13〜11-19・今日 11-19）で道具の結果を作り、振り返り・取引の詳細の
// 画面と同じ数になることと、送る項目の許可リストを固定する。見本 tests/fixtures/records/chat-tools.json は API の
// test_chat_tools_fixture.py が結果の検査（statement_read.chat_tools.check_result）に通し、評価の道具 eval-chat が道具の結果として
// 使う。作り直しは `UPDATE_FIXTURES=1 npx vitest run tests/ui/chat-tools.test.ts`
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import {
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
import { groupStateOf } from '../../ui/src/lib/position-group';
import { BREACH_NAME } from '../../ui/src/lib/reasons';
import { summarize } from '../../ui/src/lib/record-form';
import { reviewModel } from '../../ui/src/lib/review-view';
import { CHAT_TRADES as TRADES } from './helpers/chat-tool-examples';
import { INSTRUMENTS as GROUP_INSTRUMENTS, h2, MON } from './helpers/group-examples';
import { exitAt, REVIEW_NOW } from './helpers/review-examples';
import { INSTRUMENTS } from './helpers/trade-examples';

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

describe('入力（AC-1）', () => {
  it('道具は読むだけの 3 本', () => {
    expect(TOOL_NAMES).toEqual(['review_period', 'find_trades', 'trade_detail']);
  });
  it.each([
    ['review_period', { period: '7d' }, true],
    ['review_period', { period: 'custom', from: '2026-11-01', to: '2026-11-19' }, true],
    ['review_period', { period: 'custom', from: '2026-11-01' }, false],
    ['review_period', { period: '7d', from: '2026-11-01' }, false],
    ['review_period', { period: '2w' }, false],
    ['review_period', { period: '7d', extra: 1 }, false],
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
      ],
    };
    const json = `${JSON.stringify(built, null, 2)}\n`;
    if (node.env.UPDATE_FIXTURES === '1') fs.writeFileSync(FIXTURE, json);
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(JSON.parse(json));
    // 決済の日は端末の時間帯の暦日（exitAt はローカルの 10:00）
    expect(new Date(exitAt(0)).getDate()).toBe(13);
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
