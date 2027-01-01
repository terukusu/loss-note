// 振り返り待ちの見え方（Issue #369・設計書 C105）の純関数: 一覧の行（AC-1・KEEP-2）・月の見出し（AC-2）・ホームの詰めた行（AC-3）・
// すべての欄の損益（AC-5）・振り返りの 1 行と空の文（AC-7）。値はすべて架空。
// 例の取引は #363 の共有の fixture（pending-review.json）の E1（L・明細の損益 −50）・E4（S・明細の損益なし・+30 = #369 の E2）・
// E12（オプションのポジション = #369 の E3）と、insight-examples.ts の tagged（US30・円建て・決済の日の 10:00）
import { describe, expect, it } from 'vitest';
import { dayEndOf } from '../../core/date-only';
import type { PendingTradeRecord, StoredTrade, TradeSnapshot } from '../../core/record';
import { badgeModel, pendingBadge } from '../../ui/src/lib/badge';
import { pendingFacts } from '../../ui/src/lib/detail-view';
import { compactRowModel } from '../../ui/src/lib/home-view';
import { monthSelection, periodRange } from '../../ui/src/lib/period';
import { RISK_NOTE } from '../../ui/src/lib/record-form';
import { pendingCountOf } from '../../ui/src/lib/review-units';
import {
  REVIEW_EMPTY,
  REVIEW_ONLY_IMPORTS,
  REVIEW_ONLY_PENDING,
  reviewModel,
  withPending,
} from '../../ui/src/lib/review-view';
import { listRowModel, monthGroups } from '../../ui/src/lib/trade-list';
import { missingNotes, recordFields, tradeRow, visibleTrades } from '../../ui/src/lib/trade-view';
import { tagged } from './helpers/insight-examples';
import { INSTRUMENTS, pendingOf } from './helpers/trade-examples';

const node = (
  globalThis as unknown as {
    process: {
      getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, enc: 'utf8'): string };
    };
  }
).process;
const fs = node.getBuiltinModule('node:fs');
const FIXTURE = JSON.parse(
  fs.readFileSync(new URL('../fixtures/records/pending-review.json', import.meta.url), 'utf8'),
) as {
  readonly pending: readonly {
    readonly name: string;
    readonly body: PendingTradeRecord;
    readonly snapshot: TradeSnapshot;
  }[];
  readonly noUnderlying: {
    readonly body: PendingTradeRecord;
    readonly snapshot: TradeSnapshot;
  };
};

/** 12/18 10:05（端末の時間帯）。例 E1 の決済の時刻 */
const AT_1218 = new Date(2026, 11, 18, 10, 5).getTime();
const NOW = new Date(2026, 11, 19, 12, 0).getTime();

function fixture(name: string, id: string, exitTime = AT_1218): StoredTrade {
  const p = FIXTURE.pending.find((x) => x.name === name);
  if (!p) throw new Error(name);
  return {
    id,
    schemaVersion: 3,
    createdAt: 1,
    updatedAt: 1,
    snapshot: p.snapshot,
    record: { ...p.body, instrumentId: 'US30', exit: { ...p.body.exit, time: exitTime } },
  };
}
const E1 = fixture('E1', 'e1');
const E2 = fixture('E4', 'e2');
const E3 = fixture('E12', 'e3');
/** 計算できない取り込みの取引（LC がインより上 = 検査を通らない）。判定なし */
const BAD = tagged('x1', 0, 'none', -1, [], { source: 'import', exitTime: AT_1218 - 3_600_000 });

describe('AC-1・KEEP-2: 一覧の行（例 E1〜E4）', () => {
  it.each([
    ['E1', E1],
    ['E2', E2],
    ['E3', E3],
  ] as const)(
    '%s: 判定の名前の場所は「振り返り待ち」・中立の段・R とリスクの段なし（「—」も無し）',
    (_n, t) => {
      const row = tradeRow(t, INSTRUMENTS);
      expect(row.badge).toEqual(pendingBadge());
      expect(row.badge.label).toBe('振り返り待ち');
      expect(row.badge.tier).toBe('neutral');
      expect(row.badge.symbol).toBe(badgeModel(null).symbol);
      expect(row.noNums).toBe(true);
      expect(row.reviewPending).toBe(true);
      expect([row.rText, row.riskText, row.rNote, row.riskNote, row.grade, row.r]).toEqual([
        '',
        '',
        null,
        null,
        null,
        null,
      ]);
      expect(row.label).toContain('振り返り待ち');
      for (const w of ['判定なし', ' R ', 'リスク', '—']) expect(row.label).not.toContain(w);
    },
  );

  it('札は破線の形（className に badge--pending）・一覧とホームの行のモデルに pending（判定なしの行には付かない。デザインレビュー 3・5）', () => {
    const row = tradeRow(E1, INSTRUMENTS);
    expect(row.badge.className).toBe('badge badge--neutral badge--pending');
    expect(listRowModel(row).pending).toBe(true);
    expect(compactRowModel(row, NOW).pending).toBe(true);
    const bad = tradeRow(BAD, INSTRUMENTS);
    expect(bad.badge.className).toBe('badge badge--neutral');
    expect('pending' in listRowModel(bad)).toBe(false);
    expect('pending' in compactRowModel(bad, NOW)).toBe(false);
  });

  it('E3: 向きは事実だけの向きの短い形（Δ が出ないので満期の損益の目線 上）・「足 2」', () => {
    const row = tradeRow(E3, INSTRUMENTS);
    expect(row.sideText).toBe('目線 上');
    expect(row.legsText).toBe('足 2');
    expect(row.label).toContain('足 2');
  });

  it('E4: 計算できない取引は今どおり「判定なし」と「—」。説明は計算できない 1 件だけ（振り返り待ちを数えない）', () => {
    const bad = tradeRow(BAD, INSTRUMENTS);
    expect(bad.badge.label).toBe('判定なし');
    expect(bad.rText).toBe('—');
    expect(bad.rNote).toBe(RISK_NOTE.invalid);
    expect(bad.reviewPending).toBeUndefined();
    expect(missingNotes([tradeRow(E1, INSTRUMENTS), bad])).toEqual([
      'R・リスクの「—」: この記録からは計算できません（1 件）',
    ]);
  });
});

describe('AC-2: 月の見出し（例 E5〜E8）', () => {
  // 12 月の見えている行: A 2・計画どおりの勝ち 1・B 1・振り返り待ち 2（決済の新しい順）
  const at = (d: number) => new Date(2026, 11, d, 10, 0).getTime();
  const dec = [
    pendingOf(tagged('p1', 0, 'A', -1, [], { exitTime: at(18) }), 'p1'),
    tagged('a1', 0, 'A', -1, [], { exitTime: at(17) }),
    pendingOf(tagged('p2', 0, 'C', -1, [], { exitTime: at(16) }), 'p2'),
    tagged('a2', 0, 'A', -0.8, [], { exitTime: at(15) }),
    tagged('w1', 0, 'safeWin', 2, [], { exitTime: at(14) }),
    tagged('b1', 0, 'B', -1.4, [], { exitTime: at(13) }),
  ];
  const rows = (ts: readonly StoredTrade[]) => ts.map((t) => tradeRow(t, INSTRUMENTS));

  it('E5: 「6 件 · 計画どおり 3 · 振り返り待ち 2」', () => {
    const g = monthGroups(rows(dec), true);
    expect(g.map((x) => x.summary)).toEqual(['6 件 · 計画どおり 3 · 振り返り待ち 2']);
    expect(g[0]?.pending).toBe(2);
  });
  it('E6: 振り返り待ちの 1 件を消した（[元に戻す] を待つ間）→「5 件 · 計画どおり 3 · 振り返り待ち 1」', () => {
    const shown = visibleTrades(dec, new Set(['p2']));
    expect(monthGroups(rows(shown), true).map((x) => x.summary)).toEqual([
      '5 件 · 計画どおり 3 · 振り返り待ち 1',
    ]);
  });
  it('E7: 振り返り待ちが無い月は「4 件 · 計画どおり 3」（今と同じ）', () => {
    const plain = dec.filter((t) => t.id !== 'p1' && t.id !== 'p2');
    expect(monthGroups(rows(plain), true).map((x) => x.summary)).toEqual(['4 件 · 計画どおり 3']);
  });
  it('E8: 続きがある、いちばん古い月に振り返り待ちが 1 件 →「N 件を表示中 · 続きあり」', () => {
    const nov = [
      pendingOf(
        tagged('p3', 0, 'A', -1, [], { exitTime: new Date(2026, 10, 20, 10).getTime() }),
        'p3',
      ),
      tagged('a3', 0, 'A', -1, [], { exitTime: new Date(2026, 10, 19, 10).getTime() }),
    ];
    expect(monthGroups(rows([...dec, ...nov]), false).map((x) => x.summary)).toEqual([
      '6 件 · 計画どおり 3 · 振り返り待ち 2',
      '2 件を表示中 · 続きあり',
    ]);
  });
});

describe('AC-3: ホームの直近の取引の詰めた行（例 E9）', () => {
  it('2 行目「振り返り待ち · 12/18」・R もリスクも無い', () => {
    const c = compactRowModel(tradeRow(E1, INSTRUMENTS), NOW);
    expect(c.sub).toBe('振り返り待ち · 12/18');
    expect(c.noNums).toBe(true);
    expect(c.riskText).toBeNull();
    expect(c.rMissing).toBe(false);
  });
});

describe('AC-5: すべての欄の損益（例 E2・E10）', () => {
  const ANSWER_LABELS = [
    'LC',
    'LC（原資産）',
    'LC を入る前に決めていたか',
    'LC を動かしたか',
    '逆指値',
    '時間足を変えたか',
    'LC の根拠',
  ];
  it('E2（明細の損益なし）: 計算した「損益 +30円」の 1 行', () => {
    const rows = recordFields(E2, 'US30');
    expect(rows.filter((r) => r.label.startsWith('損益'))).toEqual([
      { label: '損益', value: '+30円' },
    ]);
    for (const l of ANSWER_LABELS) expect(rows.map((r) => r.label)).not.toContain(l);
  });
  it('E10（E1。明細の損益あり）: 「損益（明細の値） −50円」の 1 行（計算の行は無い）', () => {
    const rows = recordFields(E1, 'US30');
    expect(rows.filter((r) => r.label.startsWith('損益'))).toEqual([
      { label: '損益（明細の値）', value: '−50円' },
    ]);
    for (const l of ANSWER_LABELS) expect(rows.map((r) => r.label)).not.toContain(l);
  });
  it('E3（オプション・明細の損益なし）: 足の損益の合計「損益 +40円」', () => {
    expect(recordFields(E3, 'XYZ').filter((r) => r.label === '損益')).toEqual([
      { label: '損益', value: '+40円' },
    ]);
  });
  it('答えのある取引の「すべての欄」に計算した損益の行は足さない', () => {
    const t = tagged('a1', 0, 'A', -1, []);
    expect(recordFields(t, 'US30').filter((r) => r.label === '損益')).toEqual([]);
  });
});

describe('AC-7: 振り返りの 1 行と空の文（例 E14〜E17）', () => {
  const MONTH = monthSelection();
  const R = periodRange(MONTH, new Date(2026, 10, 19, 12, 0).getTime());
  if (!R.ok) throw new Error('range');
  const range = { from: R.from, to: R.to };
  const NONE = new Set<string>();
  const model = (trades: readonly StoredTrade[], includeImports = false) =>
    withPending(
      reviewModel(trades, {
        hidden: NONE,
        includeImports,
        instruments: INSTRUMENTS,
        now: R.to,
        range,
      }),
      trades,
      { hidden: NONE, range },
    );
  // #363 の E14 と同じ組（判定の出る 5 件 + 振り返り待ち 2 件。決済 2026-11-13〜11-19）
  const judged = [
    tagged('j1', 0, 'A', -1, []),
    tagged('j2', 1, 'A', -0.8, []),
    tagged('j3', 2, 'safeWin', 2, []),
    tagged('j4', 3, 'B', -1.4, []),
    tagged('j5', 4, 'C', -1, []),
  ];
  const pend = [
    pendingOf(tagged('p1', 5, 'C', -1, []), 'p1'),
    pendingOf(tagged('p2', 6, 'safeWin', 2, []), 'p2'),
  ];

  it('E14: 「振り返り待ち 2 件は数えていません」・数字は振り返り待ちを除いた 5 件と同じ（#363 の E14）', () => {
    const m = model([...judged, ...pend]);
    expect(m.pendingNote).toBe('振り返り待ち 2 件は数えていません');
    expect(m.rateText).toBe('60%');
    const base = model(judged);
    expect(m.review).toEqual(base.review);
    expect(m.curve).toEqual(base.curve);
    expect(m.legend).toEqual(base.legend);
    expect(m.curve.map((p) => p.id)).toEqual(['j1', 'j2', 'j4']); // 勝ちの j3 は曲線に入れない（#509）
    expect({ ...m, pendingNote: null }).toEqual(base);
  });
  it('E15: 振り返り待ちが無ければ 1 行が無い（今と同じ）', () => {
    expect(model(judged).pendingNote).toBeNull();
  });
  it('E16: 振り返り待ちだけの期間は振り返り待ちだけであることを言う空の文と 1 行', () => {
    const m = model(pend);
    expect(m.empty).toBe(true);
    expect(m.emptyText).toBe(REVIEW_ONLY_PENDING);
    expect(m.emptyText).not.toBe(REVIEW_EMPTY);
    expect(m.pendingNote).toBe('振り返り待ち 2 件は数えていません');
  });
  it('E17: 取り込みの振り返り待ち 1 件 + 取り込みの答えのある取引 1 件。取り込みの 1 行と振り返り待ちの 1 行。含めても残る', () => {
    const ts = [
      pendingOf(tagged('i1', 1, 'A', -1, [], { source: 'import' }), 'i1'),
      tagged('i2', 2, 'A', -1, [], { source: 'import' }),
    ];
    const off = model(ts, false);
    expect(off.importsNote).toBe('取り込んだ取引 1 件は集計に含めていません');
    expect(off.pendingNote).toBe('振り返り待ち 1 件は数えていません');
    expect(off.emptyText).toBe(REVIEW_ONLY_IMPORTS);
    const on = model(ts, true);
    expect(on.pendingNote).toBe('振り返り待ち 1 件は数えていません');
    expect(on.review.total).toBe(1);
  });
  it('件数は消した印を除き、範囲の外を数えない', () => {
    const outside = pendingOf(
      tagged('p9', 0, 'A', -1, [], { exitTime: range.from - 86_400_000 }),
      'p9',
    );
    expect(pendingCountOf([...pend, outside], { hidden: new Set(['p1']), range })).toBe(1);
    expect(pendingCountOf([...pend, outside], { hidden: NONE })).toBe(3);
  });
});

// #380（設計書 C105 の改訂）: 振り返り待ちの行の右の列の 1 段目に事実の損益（詳細のカードの事実の段の「損益」と同じ文字）。
// 例は Issue #380 の表（値はすべて架空）。E1 の fixture（L・100 → 99.5・数量 100・円の口座）を元に欄を上書きする
describe('#380: 振り返り待ちの行の事実の損益', () => {
  /** E1 の fixture の record に patch を当て、drop の鍵を外す（snapshot も差し替えられる） */
  const of = (
    id: string,
    patch: Record<string, unknown>,
    drop: readonly string[] = [],
    snapshot?: TradeSnapshot,
  ): StoredTrade => {
    const out: Record<string, unknown> = { ...E1.record, ...patch };
    for (const k of drop) delete out[k];
    return {
      ...E1,
      id,
      ...(snapshot ? { snapshot } : {}),
      record: out as unknown as PendingTradeRecord,
    };
  };
  // E1: 明細の損益 +58,000
  const P1 = of('p1', { statementPnlYen: 58_000 });
  // E2: S・明細の損益なし・JPY・1,000 → 990・数量 100・乗数 1 → (1,000 − 990) × 100 × 1 = +1,000
  const P2 = of(
    'p2',
    {
      side: 'S',
      entries: [{ price: 1_000, quantity: 100 }],
      exit: { ...E1.record.exit, price: 990 },
    },
    ['statementPnlYen'],
  );
  // E3: 外貨（USD）の口座・明細の損益 +120.5
  const P3 = of('p3', { statementPnlYen: 120.5 }, [], {
    ...E1.snapshot,
    instrument: { ...E1.snapshot.instrument, priceCurrency: 'USD' },
    accountCurrency: 'USD',
  });
  // E4: 円の口座・価格の通貨 USD・明細の損益なし・為替なし → 損益は出ない
  const P4 = of('p4', {}, ['statementPnlYen', 'fxRate'], {
    ...E1.snapshot,
    instrument: { ...E1.snapshot.instrument, priceCurrency: 'USD' },
  });
  // E5: 足を持つ・原資産の価格と向きの無い振り返り待ち（C108）・明細の損益 −3,000
  const P5: StoredTrade = {
    id: 'p5',
    schemaVersion: 3,
    createdAt: 1,
    updatedAt: 1,
    snapshot: FIXTURE.noUnderlying.snapshot,
    record: { ...FIXTURE.noUnderlying.body, instrumentId: 'US30', statementPnlYen: -3_000 },
  };
  // E6: 明細の損益 0
  const P6 = of('p6', { statementPnlYen: 0 });
  // E9: 日付だけの決済（C116）・明細の損益 −2,500
  const P9 = of('p9', {
    statementPnlYen: -2_500,
    exit: { ...E1.record.exit, time: dayEndOf('2026-11-05'), dateOnly: true },
  });
  const row = (t: StoredTrade) => tradeRow(t, INSTRUMENTS);

  describe('AC-1: 一覧の行の右の列の 1 段目（例 E1・E2・E3・E6）', () => {
    it.each([
      ['E1', P1, '+58,000円'],
      ['E2', P2, '+1,000円'],
      ['E3', P3, '+120.50 USD'],
      ['E6', P6, '±0円'],
    ] as const)('%s: 事実の損益「%s」・リスクの段なし・R なし・中立の段', (_n, t, text) => {
      const r = row(t);
      expect(r.pnlText).toBe(text);
      const m = listRowModel(r);
      expect(m.pnlText).toBe(text);
      expect(m.riskText).toBeNull();
      expect(m.tier).toBe('neutral');
      expect(r.r).toBeNull();
      expect(r.grade).toBeNull();
      // R の欄は今のまま空（損益は別の欄。KEEP-5）
      expect([r.rText, r.riskText, r.rNote, r.riskNote]).toEqual(['', '', null, null]);
    });
  });

  describe('AC-2: 行の損益の文字 = 詳細のカードの事実の段の「損益」（例 E1〜E6）', () => {
    it.each([
      ['E1', P1],
      ['E2', P2],
      ['E3', P3],
      ['E4', P4],
      ['E5', P5],
      ['E6', P6],
    ] as const)('%s', (_n, t) => {
      const card = pendingFacts(t).find((f) => f.label === '損益')?.value;
      expect(card).toBeDefined();
      const text = row(t).pnlText;
      if (card === '—') expect(text).toBeUndefined();
      else expect(text).toBe(card);
    });
  });

  it('AC-3: E4 は損益の文字なし（右の列は空のまま）・「表示されない値」の説明に数えない', () => {
    const r = row(P4);
    expect('pnlText' in r).toBe(false);
    const m = listRowModel(r);
    expect('pnlText' in m).toBe(false);
    expect(m.pending).toBe(true);
    expect(m.noNums).toBe(true);
    expect(missingNotes([r, row(BAD)])).toEqual([
      'R・リスクの「—」: この記録からは計算できません（1 件）',
    ]);
  });

  it('AC-4: E5（足あり・原資産の価格と向きなし）は「−3,000円」・向きの文字は空', () => {
    const r = row(P5);
    expect(r.pnlText).toBe('−3,000円');
    expect(r.sideText).toBe('');
  });

  it('AC-5: 読み上げの名前は E1 で「振り返り待ち 損益 +58,000円」で終わり、E4 は「損益」を含まない', () => {
    const l1 = row(P1).label;
    const l4 = row(P4).label;
    expect(l1.endsWith('振り返り待ち 損益 +58,000円')).toBe(true);
    expect(l4).not.toContain('損益');
    expect(l4.endsWith('振り返り待ち')).toBe(true);
    for (const l of [l1, l4]) {
      for (const w of ['判定なし', ' R ', 'リスク', '—']) expect(l).not.toContain(w);
    }
  });

  it('AC-6: ホームの詰めた行（E7）と日付だけの決済の一覧の行（E9）', () => {
    const c = compactRowModel(row(P1), NOW);
    expect(c.sub).toBe('振り返り待ち · 12/18');
    expect(c.pnlText).toBe('+58,000円');
    expect(c.riskText).toBeNull();
    expect('pnlText' in compactRowModel(row(P4), NOW)).toBe(false);
    const m = listRowModel(row(P9));
    expect(m.when).toBe('11/5');
    expect(m.pnlText).toBe('−2,500円');
  });

  it('答えのある取引・計算できない取引の行は損益の鍵を持たない（E11。KEEP-1）', () => {
    const answered = tagged('a1', 0, 'B', -1.4, []);
    for (const t of [answered, BAD]) {
      const r = row(t);
      expect('pnlText' in r).toBe(false);
      expect('pnlText' in listRowModel(r)).toBe(false);
      expect('pnlText' in compactRowModel(r, NOW)).toBe(false);
    }
  });
});
