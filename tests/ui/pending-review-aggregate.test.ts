// 振り返り待ち（Issue #363・設計書 C104）の取引を、振り返りの集計・ホームの今月の規律・直近の流れ・AI に聞くの review_period
// の対象に入れない（AC-7・KEEP-6）。例 E14・E15 の手計算と、性質テスト（判定の出る取引の無作為の集合に振り返り待ちを混ぜても
// 結果が変わらない。種つきの乱数）。値はすべて架空（review-examples.ts と同じ形: US30・円建て・L・イン 100.00・LC 99.50）
import { describe, expect, it } from 'vitest';
import type { EmotionTagId } from '../../core/emotion-tags';
import { isPendingReview, type StoredTrade } from '../../core/record';
import { findTradesResult, rangeOf, reviewPeriodResult } from '../../ui/src/lib/chat-tools';
import { monthCard } from '../../ui/src/lib/home-view';
import { insightModel } from '../../ui/src/lib/insight-view';
import { monthSelection, periodRange } from '../../ui/src/lib/period';
import { reviewUnits } from '../../ui/src/lib/review-units';
import { reviewModel } from '../../ui/src/lib/review-view';
import { STREAK_WINDOW, streakModel, streakWindow } from '../../ui/src/lib/streak';
import { forAll, type Rng } from '../core/helpers/prng';
import { tagged } from './helpers/insight-examples';
import { exitAt, REVIEW_NOW } from './helpers/review-examples';
import { INSTRUMENTS, pendingOf } from './helpers/trade-examples';

type Kind = Parameters<typeof tagged>[2];

const NONE = new Set<string>();
const MONTH = monthSelection();
const MONTH_RANGE = periodRange(MONTH, REVIEW_NOW);
const WEEK = { period: '7d' } as const;
const WEEK_RANGE = rangeOf(WEEK, REVIEW_NOW);

const modelOf = (trades: readonly StoredTrade[], includeImports: boolean) =>
  reviewModel(trades, { hidden: NONE, includeImports, instruments: INSTRUMENTS, now: REVIEW_NOW });

describe('E14: 判定の出る 5 件（A 2・計画どおりの勝ち 1・B 1・C 1）+ 振り返り待ち 2 件', () => {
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
  const all = [
    ...judged.slice(0, 2),
    pend[0] as StoredTrade,
    ...judged.slice(2),
    pend[1] as StoredTrade,
  ];

  for (const includeImports of [false, true]) {
    it(`計画どおり率 60%・内訳の合計 5・曲線は判定の出た 5 件のうち R の出た分だけ（取り込みを含める = ${includeImports}）`, () => {
      const m = modelOf(all, includeImports);
      expect(m.review.total).toBe(5);
      expect(m.review.judged).toBe(5);
      expect(m.review.planned).toBe(3);
      expect(m.rateText).toBe('60%');
      const c = m.review.counts;
      expect(c.A + c.safeWin + c.B + c.riskyWin + c.C + c.none).toBe(5);
      expect([c.A, c.safeWin, c.B, c.riskyWin, c.C, c.none]).toEqual([2, 1, 1, 0, 1, 0]);
      // 曲線の点は判定の出た 5 件の中から（C は LC なしで R が出ないので点にならない。振り返り待ちは入らない）
      expect(m.curve.map((p) => p.id)).toEqual(['j1', 'j2', 'j4']); // 勝ちの j3 は曲線に入れない（#509）
      // 振り返り待ちを除いた 5 件だけの値と同じ
      expect(m).toEqual(modelOf(judged, includeImports));
    });
  }

  it('振り返り待ちだけの期間は 0 件（空の表示）', () => {
    const m = modelOf(pend, false);
    expect(m.empty).toBe(true);
    expect(m.review.total).toBe(0);
    expect(m.review.counts.none).toBe(0);
  });
});

describe('E15: 決済の新しい順に 振り返り待ち 2 件 → 判定の出る取引 10 件', () => {
  // 判定の出る 10 件（古い順に k = 0..9）。振り返り待ちはそれより新しい
  const judged = Array.from({ length: 10 }, (_, k) =>
    tagged(`s${k + 1}`, 0, k % 3 === 0 ? 'B' : 'A', -1, [], { exitTime: exitAt(0) + k * 60_000 }),
  );
  const pend = [10, 11].map((k) =>
    pendingOf(tagged(`p${k}`, 0, 'C', -1, [], { exitTime: exitAt(0) + k * 60_000 }), `p${k}`),
  );
  const all = [...pend, ...judged];

  it('直近の流れの点は判定の出る新しい 10 件だけ（振り返り待ちの点は無い）', () => {
    const s = streakModel(all, NONE);
    expect(s?.dots.length).toBe(10);
    expect(s?.dots.map((d) => d.id)).toEqual(judged.map((t) => t.id));
    expect(s).toEqual(streakModel(judged, NONE));
    expect(s?.subline).toBe('直近 10 件のうち計画どおり 6 件');
  });

  it('窓（ホームのまとまりの範囲と同じ）も振り返り待ちを外した先頭の 10 件', () => {
    expect(streakWindow(all, NONE).map((t) => t.id)).toEqual(
      [...judged].reverse().map((t) => t.id),
    );
    expect(streakWindow(all, NONE).length).toBe(STREAK_WINDOW);
  });
});

// ── 性質テスト ──

const KINDS: readonly Kind[] = ['A', 'safeWin', 'B', 'riskyWin', 'C', 'none'];
const TAGS: readonly EmotionTagId[] = ['calm', 'fear', 'fomo', 'overconfident', 'regret'];

function randomTrade(r: Rng, id: string): StoredTrade {
  const kind = r.pick(KINDS);
  const rr = kind === 'A' || kind === 'B' ? -r.int(2, 20) / 10 : r.int(1, 30) / 10;
  const tags = r.bool(0.5) ? [r.pick(TAGS)] : [];
  const t = tagged(id, r.int(0, 6), kind, rr, tags[0] === 'calm' ? ['calm'] : tags, {
    source: r.bool(0.2) ? 'import' : 'manual',
    exitTime: exitAt(r.int(0, 6)) + r.int(0, 600) * 60_000,
  });
  if (!r.bool(0.3)) return t;
  return {
    ...t,
    reflection: {
      good: { topics: ['cutEarly'], notes: [] },
      more: { topics: ['enteredEarly'], notes: r.bool() ? ['架空の次はこうする'] : [] },
    },
  };
}

/** 判定の出る取引の集合と、そこへ振り返り待ちを無作為の位置に混ぜた集合（判定の出る取引の並びは保つ） */
function mixed(r: Rng): { readonly base: StoredTrade[]; readonly all: StoredTrade[] } {
  const n = r.int(0, 14);
  const base = Array.from({ length: n }, (_, i) => randomTrade(r, `b${i}`));
  const all: StoredTrade[] = [...base];
  const m = r.int(1, 6);
  for (let i = 0; i < m; i++) {
    const p = pendingOf(randomTrade(r, `q${i}`), `q${i}`);
    all.splice(r.int(0, all.length), 0, p);
  }
  return { base, all };
}

describe('性質: 振り返り待ちを混ぜても集計の結果は混ぜる前と同じ（AC-7・KEEP-6）', () => {
  it('reviewModel（規律・内訳・曲線・指標）・monthCard', () => {
    forAll(36301, 200, mixed, ({ base, all }) => {
      for (const inc of [false, true]) {
        const a = modelOf(all, inc);
        expect(a).toEqual(modelOf(base, inc));
        if (MONTH_RANGE.ok) {
          expect(monthCard(a, MONTH_RANGE, MONTH)).toEqual(
            monthCard(modelOf(base, inc), MONTH_RANGE, MONTH),
          );
        }
      }
    });
  });

  it('insightModel（心理・Good / More・崩れ方・銘柄・連勝の後・次はこうする）', () => {
    forAll(36302, 200, mixed, ({ base, all }) => {
      for (const inc of [false, true]) {
        const opts = {
          hidden: NONE,
          includeImports: inc,
          now: REVIEW_NOW,
          instruments: INSTRUMENTS,
        };
        expect(insightModel(all, opts)).toEqual(insightModel(base, opts));
      }
    });
  });

  it('直近の流れ（streakModel）', () => {
    forAll(36303, 200, mixed, ({ base, all }) => {
      expect(streakModel(all, NONE)).toEqual(streakModel(base, NONE));
    });
  });

  it('AI に聞くの review_period', () => {
    if (WEEK_RANGE === null) throw new Error('期間');
    const env = { instruments: INSTRUMENTS, hidden: NONE };
    forAll(36304, 200, mixed, ({ base, all }) => {
      for (const inc of [false, true]) {
        const p = { ...WEEK, include_imports: inc };
        const data = (trades: StoredTrade[]) => ({
          trades,
          truncated: false,
          groups: [],
          groupMembers: [],
        });
        // 振り返り待ちの件数 review_pending_count（#369・C105。数えていない件数）だけは足した結果にある。ほかの鍵はすべて同じ
        const { review_pending_count: _n, ...got } = reviewPeriodResult(
          p,
          WEEK_RANGE,
          data(all),
          env,
        );
        expect(got).toEqual(reviewPeriodResult(p, WEEK_RANGE, data(base), env));
      }
    });
  });

  it('集計の単位（reviewUnits）は振り返り待ちを含まない。pending: keep のときだけ残す', () => {
    forAll(36305, 200, mixed, ({ base, all }) => {
      const units = reviewUnits(all, { hidden: NONE });
      expect(units.map((u) => (u.kind === 'trade' ? u.trade.id : u.group.leadId))).toEqual(
        base.map((t) => t.id),
      );
      const kept = reviewUnits(all, { hidden: NONE, pending: 'keep' });
      expect(kept.length).toBe(all.length);
    });
  });
});

describe('find_trades は振り返り待ちを振り返り待ちと分かる行で残す（#369・C105）', () => {
  it('振り返り待ちの行は判定なし（grade null）・R なし・印 review_pending・名前「振り返り待ち」', () => {
    if (WEEK_RANGE === null) throw new Error('期間');
    const t = pendingOf(tagged('p1', 6, 'A', -1, []), 'p1');
    expect(isPendingReview(t.record)).toBe(true);
    const got = findTradesResult(
      WEEK,
      WEEK_RANGE,
      { trades: [t, tagged('j1', 5, 'A', -1, [])], truncated: false, groups: [], groupMembers: [] },
      { instruments: INSTRUMENTS, hidden: NONE },
    );
    expect(got.match_count).toBe(2);
    const row = got.trades.find((x) => x.id === 'p1');
    expect(row?.grade).toBeNull();
    expect(row?.r).toBeNull();
    expect(row?.review_pending).toBe(true);
    expect(row?.grade_name).toBe('振り返り待ち');
  });
});

describe('KEEP-6: 取り込み（判定の出る取り込み）の扱いは今と同じ', () => {
  it('既定で外れ、含めると分母に入る。振り返り待ちの取り込みは含めても入らない', () => {
    const imp = tagged('i1', 2, 'A', -1, [], { source: 'import' });
    const pendImp = pendingOf(tagged('i2', 3, 'A', -1, [], { source: 'import' }), 'i2');
    const plain = tagged('m1', 1, 'safeWin', 2, []);
    const off = modelOf([plain, imp, pendImp], false);
    expect(off.review.total).toBe(1);
    expect(off.review.excludedImports).toBe(1);
    const on = modelOf([plain, imp, pendImp], true);
    expect(on.review.total).toBe(2);
    expect(on.review.judged).toBe(2);
  });
});
