// 判定の補いの例 J1〜J12（Issue #2。設計書 5.3・5.4・C29〜C33。値はすべて架空）
import { describe, expect, it } from 'vitest';
import { type Evaluation, evaluateTrade } from '../../core/evaluate';
import { gradeOf, type ReasonKind, slipAllowance } from '../../core/judge';
import { lossPct } from '../../core/pnl';
import type { TradeInput } from '../../core/trade';
import { forAll, type Rng } from './helpers/prng';
import { closedAt, closedAtR, trade, without } from './helpers/trade-builder';

type Ok = Extract<Evaluation, { ok: true }>;

function evaluated(t: TradeInput): Ok {
  const ev = evaluateTrade(t);
  if (!ev.ok) throw new Error(`受け付けられなかった: ${JSON.stringify(ev.issues)}`);
  return ev;
}

function kinds(ev: Ok): ReasonKind[] {
  return (ev.judgment?.reasons ?? []).map((r) => r.kind);
}

describe('判定の補い J1〜J5', () => {
  it('J1 LC を決めず・時間足を長い足へ・リスク 2.8%・−1.0R は C で、理由が 3 つ並ぶ', () => {
    // 1R = 0.50 × 56,000 = 28,000 円 → 28,000 ÷ 1,000,000 × 100 = 2.8%
    const ev = evaluated(
      closedAtR(-1.0, {
        lcDecidedBeforeEntry: false,
        timeframeChange: 'longer',
        entries: [{ price: 100, quantity: 56_000 }],
      }),
    );
    expect(ev.riskPct).toBeCloseTo(2.8, 4);
    expect(ev.judgment?.grade).toBe('C');
    expect(kinds(ev)).toEqual(['noLc', 'timeframeLonger', 'overRisk']);
  });

  it('J2 リスク 2.5%・TP で +1.5R は危ない勝ち（過剰リスク）', () => {
    // 0.50 × 50,000 = 25,000 円 → 2.5%
    const ev = evaluated(
      closedAtR(1.5, { entries: [{ price: 100, quantity: 50_000 }] }, { reason: 'tp' }),
    );
    expect(ev.judgment?.grade).toBe('riskyWin');
    expect(kinds(ev)).toContain('overRisk');
  });

  it('J3 LC の根拠「金額から決めた」・+1.0R は危ない勝ち（金額ありき）', () => {
    const ev = evaluated(closedAtR(1.0, { lcBasis: 'amount' }));
    expect(ev.judgment?.grade).toBe('riskyWin');
    expect(kinds(ev)).toContain('amountBasedLc');
  });

  it('J4 事後。時間足を長い足へ・+0.4R は危ない勝ち（時間足を変えた）', () => {
    const ev = evaluated(closedAtR(0.4, { timeframeChange: 'longer' }));
    expect(ev.judgment?.grade).toBe('riskyWin');
    expect(kinds(ev)).toContain('timeframeLonger');
  });

  it('J5 含み損で買い増し・+0.2R は危ない勝ち（ナンピン）', () => {
    // (99.98 − 100.00) × 10,000 + (99.98 − 99.80) × 10,000 = 1,600、÷ 8,000 = +0.2R
    const ev = evaluated(
      closedAt(
        trade({
          entries: [
            { price: 100, quantity: 10_000, lc: 99.5 },
            { price: 99.8, quantity: 10_000, lc: 99.5 },
          ],
        }),
        99.98,
      ),
    );
    expect(ev.r).toBeCloseTo(0.2, 3);
    expect(ev.judgment?.grade).toBe('riskyWin');
    expect(kinds(ev)).toContain('averagingDown');
  });
});

describe('判定の補い J6〜J12', () => {
  it('J6 建値に詰めて刈られ R 0・明細の損益 −300 円は計画どおりの勝ち', () => {
    const ev = evaluated(
      closedAt(trade({ lcMove: { kind: 'tightened' }, statementPnlYen: -300 }), 100, {
        reason: 'lc',
      }),
    );
    expect(ev.r).toBeCloseTo(0, 3);
    expect(ev.pnlYen).toBe(-300);
    expect(ev.judgment?.outcome).toBe('win');
    expect(ev.judgment?.grade).toBe('safeWin');
  });

  it('J7 LC が無い入る前の記録は、−20,000 円で C、+10,000 円で危ない勝ち', () => {
    const base = without(
      trade({ plannedAt: 1_000, entries: [{ time: 2_000, price: 100, quantity: 10_000 }] }),
      'lc',
    );
    // (98.00 − 100.00) × 10,000 = −20,000
    const loss = evaluated(closedAt(base, 98));
    expect(loss.prePlan).toBe(true);
    expect(loss.pnlYen).toBeCloseTo(-20_000, 0);
    expect(loss.r).toBeUndefined();
    expect(loss.judgment?.grade).toBe('C');
    expect(kinds(loss)).toContain('noLc');
    // (101.00 − 100.00) × 10,000 = +10,000
    const win = evaluated(closedAt(base, 101));
    expect(win.pnlYen).toBeCloseTo(10_000, 0);
    expect(win.judgment?.grade).toBe('riskyWin');
    expect(kinds(win)).toContain('noLc');
  });

  it('J8 広げた後 99.20 で成行決済・−1.6R は B で、理由は「LC を広げた」だけ', () => {
    // (99.20 − 100.00) ÷ 0.50 = −1.6
    const ev = evaluated(
      closedAt(trade({ lcMove: { kind: 'widened', after: 99.2 } }), 99.2, { orderType: 'market' }),
    );
    expect(ev.r).toBeCloseTo(-1.6, 3);
    expect(ev.judgment?.grade).toBe('B');
    expect(ev.judgment?.reasons).toEqual([{ kind: 'lcWidened', from: 99.5, to: 99.2 }]);
  });

  it('J9 J8 と同じで 98.90（成行・窓・滑り = いいえ）・−2.2R は B で「LC を広げた」「持ち続けた」', () => {
    // (98.90 − 100.00) ÷ 0.50 = −2.2
    const ev = evaluated(
      closedAt(trade({ lcMove: { kind: 'widened', after: 99.2 }, gapSlipAnswer: false }), 98.9, {
        orderType: 'market',
      }),
    );
    expect(ev.r).toBeCloseTo(-2.2, 3);
    expect(ev.judgment?.grade).toBe('B');
    expect(kinds(ev)).toEqual(['lcWidened', 'heldPastLc']);
    const held = ev.judgment?.reasons.find((r) => r.kind === 'heldPastLc');
    expect(held && 'r' in held ? held.r : undefined).toBeCloseTo(-2.2, 3);
  });

  it('J10 広げた後の値が無い・−1.6R は B で、理由は「LC を広げた」だけ', () => {
    const ev = evaluated(closedAtR(-1.6, { lcMove: { kind: 'widened' } }));
    expect(ev.judgment?.grade).toBe('B');
    expect(ev.judgment?.reasons).toEqual([{ kind: 'lcWidened', from: 99.5 }]);
  });

  it('J11 資金が未設定・LC どおり −1.0R は A で、過剰リスクを見ていないと添える', () => {
    // −1.0R = LC 99.50 で決済
    const ev = evaluated(closedAt(without(trade(), 'capitalYen'), 99.5));
    expect(ev.riskPct).toBeUndefined();
    expect(ev.judgment?.grade).toBe('A');
    expect(ev.judgment?.reasons).toContainEqual({ kind: 'riskNotChecked', cause: 'noCapital' });
  });

  it('J12 決済 100.01・明細 −400 円（手数料 500 円）は +0.02R・計画どおりの勝ち・1R 5,000 円・0.5%', () => {
    // R = (100.01 − 100.00) ÷ 0.50 = +0.02
    // 手数料を除いた損益 = −400 + 500 = +100 → 1R = 100 × 0.50 ÷ 0.01 = 5,000 → 5,000 ÷ 1,000,000 × 100 = 0.5%
    const ev = evaluated(closedAt(trade({ statementPnlYen: -400, feesTotalYen: 500 }), 100.01));
    expect(ev.r).toBeCloseTo(0.02, 3);
    expect(ev.oneRYen).toBeCloseTo(5_000, 0);
    expect(ev.riskPct).toBeCloseTo(0.5, 4);
    expect(ev.overRisk).toBe(false);
    expect(ev.judgment?.grade).toBe('safeWin');
  });
});

describe('判定の補い J13（取引の LC が無く、エントリーごとに LC がある）', () => {
  // 100.00（LC 99.50）と 100.20（LC 99.80）。1R の価格幅 = 0.50 × 10,000 + 0.40 × 10,000 = 9,000
  const perEntryLc = without(
    trade({
      entries: [
        { price: 100, quantity: 10_000, lc: 99.5 },
        { price: 100.2, quantity: 10_000, lc: 99.8 },
      ],
    }),
    'lc',
  );

  it('J13 すべてのエントリーに LC があれば LC あり: 101.00 で +2.0R は計画どおりの勝ち', () => {
    // (1.00 × 10,000 + 0.80 × 10,000) ÷ 9,000 = +2.0
    const ev = evaluated(closedAt(perEntryLc, 101, { reason: 'tp' }));
    expect(ev.r).toBeCloseTo(2.0, 3);
    expect(ev.judgment?.grade).toBe('safeWin');
    expect(kinds(ev)).not.toContain('noLc');
  });

  it('J13 同じ取引で LC の根拠が「金額から決めた」なら金額ありきの LC が並ぶ', () => {
    const ev = evaluated(closedAt({ ...perEntryLc, lcBasis: 'amount' }, 101, { reason: 'tp' }));
    expect(ev.judgment?.grade).toBe('riskyWin');
    expect(kinds(ev)).toContain('amountBasedLc');
  });

  it('J13 エントリーの LC が 1 つでも欠ければ LC 無し（C）', () => {
    const missing = without(
      trade({
        entries: [
          { price: 100, quantity: 10_000, lc: 99.5 },
          { price: 100.2, quantity: 10_000 },
        ],
        lcBasis: 'amount',
      }),
      'lc',
    );
    // (99.00 − 100.00) × 10,000 + (99.00 − 100.20) × 10,000 = −22,000 円
    const ev = evaluated(closedAt(missing, 99));
    expect(ev.r).toBeUndefined();
    expect(ev.judgment?.grade).toBe('C');
    expect(kinds(ev)).toContain('noLc');
    expect(kinds(ev)).not.toContain('amountBasedLc');
  });
});

// #165・C56: 取り消した（置いた逆指値を外した）。L はイン 100.00・LC 99.50、S はイン 100.00・LC 100.50（1R = 0.50）
describe('取り消した と 未設定（#165 の例 E1〜E8）', () => {
  const cancelled = { lcMove: { kind: 'cancelled' } } as const;

  it('E1 L・成行で 99.10（(99.10 − 100.00) ÷ 0.50 = −1.8R）は B（取り消した・持ち続けた）', () => {
    const ev = evaluated(closedAt(trade(cancelled), 99.1, { orderType: 'market' }));
    expect(ev.r).toBeCloseTo(-1.8, 9);
    expect(ev.judgment?.grade).toBe('B');
    expect(kinds(ev)).toEqual(['lcCancelled', 'heldPastLc']);
  });

  it('E2 L・手で 99.50（−1.0R）は B（取り消した）で、持ち続けたは無い', () => {
    const ev = evaluated(closedAt(trade(cancelled), 99.5, { reason: 'brokeManual' }));
    expect(ev.judgment?.grade).toBe('B');
    expect(kinds(ev)).toContain('lcCancelled');
    expect(kinds(ev)).not.toContain('heldPastLc');
  });

  it('E3 L・TP で 100.40（+0.8R）は危ない勝ち（取り消した）', () => {
    const ev = evaluated(closedAt(trade(cancelled), 100.4, { reason: 'tp' }));
    expect(ev.r).toBeCloseTo(0.8, 9);
    expect(ev.judgment?.grade).toBe('riskyWin');
    expect(kinds(ev)).toContain('lcCancelled');
  });

  it('E4 E1 で「窓・滑りでしたか」= はい は B（取り消した）で、持ち続けたは無い', () => {
    const ev = evaluated(
      closedAt(trade({ ...cancelled, gapSlipAnswer: true }), 99.1, { orderType: 'market' }),
    );
    expect(ev.judgment?.grade).toBe('B');
    expect(kinds(ev)).toContain('lcCancelled');
    expect(kinds(ev)).not.toContain('heldPastLc');
  });

  it('E5 E1 で LC を入る前に決めていない は C（LC を決めずに・取り消した・持ち続けた）', () => {
    const ev = evaluated(
      closedAt(trade({ ...cancelled, lcDecidedBeforeEntry: false }), 99.1, { orderType: 'market' }),
    );
    expect(ev.judgment?.grade).toBe('C');
    expect(kinds(ev)).toEqual(expect.arrayContaining(['noLc', 'lcCancelled', 'heldPastLc']));
    // 表の順: LC 無しの次・LC を広げたの前（C56）
    expect(kinds(ev).indexOf('noLc')).toBeLessThan(kinds(ev).indexOf('lcCancelled'));
  });

  it('E6 S・成行で 100.90（−(100.90 − 100.00) ÷ 0.50 = −1.8R）は B（取り消した・持ち続けた）', () => {
    const s = trade({
      ...cancelled,
      side: 'S',
      lc: 100.5,
    });
    const ev = evaluated(closedAt(s, 100.9, { orderType: 'market' }));
    expect(ev.r).toBeCloseTo(-1.8, 9);
    expect(ev.judgment?.grade).toBe('B');
    expect(kinds(ev)).toEqual(expect.arrayContaining(['lcCancelled', 'heldPastLc']));
  });

  it('E7・E8 逆指値の未設定は計算の入力に入らない（判定は逆指値の答えによらず A / B 持ち続けた）', () => {
    // 逆指値を入れたか（stopOrderPlaced）は TradeInput に無い = 未回答・置いた・未設定で同じ入力になる
    const e7 = evaluated(closedAt(trade(), 99.5, { orderType: 'market', reason: 'lc' }));
    expect(e7.judgment?.grade).toBe('A');
    expect(kinds(e7)).toContain('asPlannedLc');
    const e8 = evaluated(closedAt(trade({ gapSlipAnswer: false }), 99.1, { orderType: 'market' }));
    expect(e8.judgment?.grade).toBe('B');
    expect(kinds(e8)).toContain('heldPastLc');
  });
});

describe('gradeOf', () => {
  it('負けは最も重い理由、勝ちは C・B があれば危ない勝ち', () => {
    expect(gradeOf('loss', [])).toBe('A');
    expect(gradeOf('loss', [{ kind: 'earlyExit' }])).toBe('A');
    expect(gradeOf('loss', [{ kind: 'amountBasedLc' }])).toBe('B');
    expect(gradeOf('loss', [{ kind: 'amountBasedLc' }, { kind: 'noLc' }])).toBe('C');
    expect(gradeOf('win', [{ kind: 'earlyExit' }])).toBe('safeWin');
    expect(gradeOf('win', [{ kind: 'noLc' }])).toBe('riskyWin');
  });
});

describe('#203 決済の理由「TP の前に満足して」は判定の重さにも注記にも数えない', () => {
  it('例 2: LC を広げていて +0.4R（100.20）→ 危ない勝ち（LC を広げた）。早逃げは付かない', () => {
    const ev = evaluated(
      closedAtR(0.4, { lcMove: { kind: 'widened', after: 99.2 } }, { reason: 'satisfied' }),
    );
    expect(ev.judgment?.grade).toBe('riskyWin');
    expect(kinds(ev)).toContain('lcWidened');
    expect(kinds(ev)).not.toContain('earlyExit');
  });

  it('例 3: インの少し下で満足して手仕舞い −0.1R（99.95）→ A。早逃げは付かない', () => {
    const ev = evaluated(closedAtR(-0.1, {}, { reason: 'satisfied' }));
    expect(ev.judgment?.grade).toBe('A');
    expect(kinds(ev)).not.toContain('earlyExit');
  });

  it('理由だけを other から satisfied に替えても判定と理由の一覧は同じ（性質）', () => {
    for (const r of [-1.6, -1.0, -0.3, 0, 0.6, 2.0]) {
      const other = evaluated(closedAtR(r, {}, { reason: 'other' }));
      const sat = evaluated(closedAtR(r, {}, { reason: 'satisfied' }));
      expect(sat.judgment, String(r)).toEqual(other.judgment);
    }
  });
});

describe('0.1R までの滑りは持ち続けたにしない（#258・C71）', () => {
  // 既定: L・イン 100.00・LC 99.50（幅の 10% = 0.05・価格の 0.1% = 0.0995 → 許す滑り 0.0995。C132）・1R 5,000 円。
  // 幅の 10% が効く境目は、幅が価格の 1% より広い LC（95.00・幅 5.00 → 0.50）で見る
  // （数量 1,000 → 1R 5,000 円）
  const thousand: TradeInput['entries'] = [{ price: 100, quantity: 1_000 }];
  const wide = trade({ lc: 95, entries: thousand });
  it('L・成行で 99.46（−1.08R）は A で、注記「窓・滑り」', () => {
    const ev = evaluated(closedAt(trade(), 99.46, { orderType: 'market', reason: 'lc' }));
    expect(ev.r).toBeCloseTo(-1.08, 9);
    expect(ev.judgment?.grade).toBe('A');
    expect(kinds(ev)).toEqual(expect.arrayContaining(['asPlannedLc', 'gapSlip']));
    expect(kinds(ev)).not.toContain('heldPastLc');
  });

  it('広い LC（95.00）: ちょうど 10%（94.50・−1.1R）は許す側、わずかに超える 94.49（−1.102R）は B（持ち続けた）', () => {
    expect(evaluated(closedAt(wide, 94.5)).judgment?.grade).toBe('A');
    const over = evaluated(closedAt(wide, 94.49));
    expect(over.judgment?.grade).toBe('B');
    expect(kinds(over)).toContain('heldPastLc');
    expect(kinds(over)).not.toContain('gapSlip');
  });

  it('S・イン 100.00・LC 105.00: 105.40 と 105.50 は A、105.51 は B', () => {
    const s = (price: number) =>
      evaluated(closedAt(trade({ side: 'S', lc: 105, entries: thousand }), price));
    expect(s(105.4).judgment?.grade).toBe('A');
    expect(s(105.5).judgment?.grade).toBe('A');
    expect(kinds(s(105.51))).toContain('heldPastLc');
  });

  it('為替あり（USD・150）・明細の損益あり: R も滑りも価格で測るので、99.46（−1.08R）は A・99.40（−1.2R）は B', () => {
    // 1R = 0.50 × 100 × 150 = 7,500 円。明細の損益 −8,400 円（手数料 300 円込み）。R は価格だけ（5.1）
    const usd = trade({
      instrument: { multiplier: 1, quantityStep: 1, priceInAccountCurrency: false },
      entries: [{ price: 100, quantity: 100 }],
    });
    const inside = evaluated({
      ...closedAt(usd, 99.46, { orderType: 'market', fxRate: 150 }),
      statementPnlYen: -8_400,
      feesTotalYen: 300,
    });
    expect(inside.r).toBeCloseTo(-1.08, 9);
    expect(inside.judgment?.grade).toBe('A');
    expect(kinds(inside)).toContain('gapSlip');
    const outside = evaluated({
      ...closedAt(usd, 99.4, { orderType: 'market', fxRate: 150 }),
      statementPnlYen: -9_000,
    });
    expect(outside.judgment?.grade).toBe('B');
    expect(kinds(outside)).toContain('heldPastLc');
  });

  it('広げた（95.00 → 92.00）は広げた後の LC から入る前の幅の 10%: 91.50（−1.7R）は「LC を広げた」だけ、91.49 は持ち続けたも並ぶ', () => {
    const widened = trade({ lc: 95, lcMove: { kind: 'widened', after: 92 } });
    const inside = evaluated(closedAt(widened, 91.5));
    expect(inside.judgment?.grade).toBe('B');
    expect(kinds(inside)).toContain('lcWidened');
    expect(kinds(inside)).not.toContain('heldPastLc');
    expect(kinds(evaluated(closedAt(widened, 91.49)))).toContain('heldPastLc');
  });

  it('取り消した は入る前の LC から: 94.60 は「取り消した」だけ、94.40 は持ち続けたも並ぶ', () => {
    const cancelled = trade({ lc: 95, lcMove: { kind: 'cancelled' } });
    expect(kinds(evaluated(closedAt(cancelled, 94.6)))).not.toContain('heldPastLc');
    expect(kinds(evaluated(closedAt(cancelled, 94.4)))).toContain('heldPastLc');
  });

  it('買い増しは最後のエントリーのイン〜その LC の幅で測る（平均のインではない）', () => {
    // 100.00（LC 95.00）と 98.00（LC 93.00）。比較先 93.00、幅 |98.00 − 93.00| = 5.00 → 許す滑り 0.50
    // （平均のイン 99.00 なら幅 6.00・許す滑り 0.60 で 92.45 も許してしまう）
    const t = trade({
      entries: [
        { price: 100, quantity: 10_000, lc: 95 },
        { price: 98, quantity: 10_000, lc: 93 },
      ],
    });
    expect(slipAllowance(t, {})).toBeCloseTo(0.5, 12);
    const inside = evaluated(closedAt(t, 92.6)); // (−7.4 − 5.4) ÷ 10.0 = −1.28R
    expect(inside.r).toBeCloseTo(-1.28, 9);
    expect(kinds(inside)).toContain('averagingDown');
    expect(kinds(inside)).not.toContain('heldPastLc');
    expect(kinds(evaluated(closedAt(t, 92.45)))).toContain('heldPastLc');
  });

  it('逆指値の約定は今までどおり「逆指値で切れた」で、注記「窓・滑り」は付けない', () => {
    const ev = evaluated(closedAt(trade(), 99.46, { orderType: 'stop', reason: 'lc' }));
    expect(kinds(ev)).toContain('stopFilled');
    expect(kinds(ev)).not.toContain('gapSlip');
  });

  // 性質: 幅の 10% が価格の 0.1% より大きい LC なら、越えた割合 f（幅に対する）だけで決まり、L / S で対称・数量に依らない
  const genSlip = (r: Rng) => {
    const entry = r.int(1_000, 50_000) / 10;
    return {
      entry,
      // インの 1.02%〜50%（S の LC（イン + 幅）の 0.1% より幅の 10% がいつも大きい）
      width: (entry * r.int(102, 5_000)) / 10_000,
      f: r.int(1, 3_000) / 10_000, // 0.0001〜0.3
      quantity: r.int(1, 100) * 100,
    };
  };
  const heldOf = (side: 'L' | 'S', g: ReturnType<typeof genSlip>, quantity = g.quantity) => {
    const s = side === 'L' ? 1 : -1;
    const lc = g.entry - s * g.width;
    const exit = lc - s * g.f * g.width;
    const ev = evaluated(
      closedAt(trade({ side, lc, entries: [{ price: g.entry, quantity }] }), exit, {
        orderType: 'market',
      }),
    );
    return kinds(ev).includes('heldPastLc');
  };

  it('性質: 10% 以内なら持ち続けたが付かず、超えれば付く（境目の近くは除く）', () => {
    forAll(25801, 300, genSlip, (g) => {
      if (Math.abs(g.f - 0.1) < 1e-6) return;
      expect(heldOf('L', g)).toBe(g.f > 0.1);
    });
  });

  it('性質: 許す幅は L / S で対称', () => {
    forAll(25802, 300, genSlip, (g) => {
      expect(heldOf('S', g)).toBe(heldOf('L', g));
    });
  });

  it('性質: 数量に依らない', () => {
    forAll(25803, 300, genSlip, (g) => {
      expect(heldOf('L', g, 1)).toBe(heldOf('L', g, g.quantity * 7));
    });
  });
});

describe('LC の価格の 0.1% までの滑りも持ち続けたにしない（#448・C132）', () => {
  // 既定: 数量 10,000・資金 1,000,000 円・成行。値はすべて架空
  const at = (
    lc: number,
    price: number,
    over: Partial<TradeInput> = {},
    exit: Parameters<typeof closedAt>[2] = {},
  ) => evaluated(closedAt(trade({ lc, ...over }), price, { orderType: 'market', ...exit }));
  const size = (quantity: number): Pick<TradeInput, 'entries'> => ({
    entries: [{ price: 100, quantity }],
  });

  it('E1 狭い LC（99.80・幅 0.20）を 0.06 越えた 99.74（−1.3R）は A で注記「窓・滑り」', () => {
    const ev = at(99.8, 99.74);
    expect(ev.r).toBeCloseTo(-1.3, 9);
    expect(ev.judgment?.grade).toBe('A');
    expect(kinds(ev)).toEqual(['asPlannedLc', 'gapSlip']);
  });

  it('E2 境目: 99.80 × 0.1% = 0.0998 ちょうどの 99.7002 は A、99.7001 は B', () => {
    expect(at(99.8, 99.7002).judgment?.grade).toBe('A');
    expect(at(99.8, 99.7001).judgment?.grade).toBe('B');
    expect(kinds(at(99.8, 99.7001))).toEqual(['heldPastLc']);
  });

  it('E3 S: LC 100.20 × 0.1% = 0.1002。100.3002 は A、100.3003 は B', () => {
    expect(at(100.2, 100.3002, { side: 'S' }).judgment?.grade).toBe('A');
    expect(kinds(at(100.2, 100.3003, { side: 'S' }))).toEqual(['heldPastLc']);
  });

  it('E4・E5 極端に狭い LC（99.99・幅 0.01）の 99.95（−5R）: 損失が資金の 2% ちょうどまで A、超えたら B', () => {
    const ev = at(99.99, 99.95); // 損失 0.05 × 10,000 = 500 円 = 0.05%
    expect(ev.r).toBeCloseTo(-5, 9);
    expect(kinds(ev)).toEqual(['asPlannedLc', 'gapSlip']);
    expect(at(99.99, 99.95, size(400_000)).judgment?.grade).toBe('A'); // 20,000 円 = 2.0%
    const over = at(99.99, 99.95, size(410_000)); // 20,500 円 = 2.05%（1R は 0.41% で過剰リスクではない）
    expect(over.judgment?.grade).toBe('B');
    expect(kinds(over)).toEqual(['heldPastLc']);
    const yes = at(99.99, 99.95, { ...size(410_000), gapSlipAnswer: true });
    expect(yes.judgment?.grade).toBe('A');
    expect(kinds(yes)).toEqual(['asPlannedLc', 'gapSlip']);
  });

  it('E6 幅の 10% は損失が 2% を超えても今のまま許す（計画 1.95%・−1.05R・損失 2.0475%）', () => {
    const ev = at(95, 94.75, size(3_900)); // 1R 5.00 × 3,900 = 19,500 円、損失 20,475 円
    expect(ev.overRisk).toBe(false);
    expect(ev.judgment?.grade).toBe('A');
  });

  it('E7 滑り 0（LC ちょうど）は A で、注記「窓・滑り」は付かない', () => {
    expect(kinds(at(99.8, 99.8))).toEqual(['asPlannedLc']);
  });

  it('E8〜E10 LC なし・広げた・過剰リスクは救わない', () => {
    const noLc = evaluated(closedAt(without(trade(), 'lc'), 99.74, { orderType: 'market' }));
    expect(noLc.judgment?.grade).toBe('C');
    const widened = at(99.8, 99.45, { lcMove: { kind: 'widened', after: 99.5 } });
    expect(widened.judgment?.grade).toBe('B');
    expect(kinds(widened)).toEqual(['lcWidened']);
    // 1R 0.20 × 110,000 = 22,000 円 = 2.2%、損失 2.86%
    const big = at(99.8, 99.74, size(110_000));
    expect(big.judgment?.grade).toBe('B');
    expect(kinds(big)).toEqual(['heldPastLc', 'overRisk']);
  });

  it('E11 資金が未設定なら 2% を見ない（過剰リスクと同じく、確かめられないことを崩れにしない）', () => {
    const t = without(trade({ lc: 99.99, ...size(410_000) }), 'capitalYen');
    const ev = evaluated(closedAt(t, 99.95, { orderType: 'market' }));
    expect(ev.judgment?.grade).toBe('A');
    expect(kinds(ev)).toEqual(['asPlannedLc', 'gapSlip', 'riskNotChecked']);
  });

  // E12・E13: 円の口座・ドル建て・買い増し・為替なし → 1R・リスク（%）は出ない。資金 6,500,000 円。
  // R = −(0.19 + 0.20) ÷ (0.10 + 0.11) = −1.857R、越えた幅 0.09（価格の 0.09%）
  const usdAdded = (statementPnlYen?: number, feesTotalYen?: number) =>
    evaluated({
      ...closedAt(
        trade({
          instrument: { multiplier: 1, quantityStep: 1, priceInAccountCurrency: false },
          entries: [
            { price: 100, quantity: 5_000 },
            { price: 100.01, quantity: 5_000 },
          ],
          lc: 99.9,
          capitalYen: 6_500_000,
        }),
        99.81,
      ),
      ...(statementPnlYen === undefined ? {} : { statementPnlYen }),
      ...(feesTotalYen === undefined ? {} : { feesTotalYen }),
    });

  it('E12 1R が出なくても、明細の損益と資金があれば損失 2% を見る', () => {
    const over = usdAdded(-292_500); // 4.5%
    expect(over.riskPct).toBeUndefined();
    expect(over.r).toBeCloseTo(-0.39 / 0.21, 9);
    expect(over.judgment?.grade).toBe('B');
    expect(kinds(over)).toContain('heldPastLc');
    expect(usdAdded(-97_500).judgment?.grade).toBe('A'); // 1.5%
    expect(usdAdded().judgment?.grade).toBe('A'); // 損益が出ない = 確かめられない
  });

  it('E13 損失は手数料を除いて見る（−130,500 + 500 = −130,000 円 = ちょうど 2.0%）', () => {
    expect(usdAdded(-130_500, 500).judgment?.grade).toBe('A');
    expect(usdAdded(-130_500, 400).judgment?.grade).toBe('B');
    expect(usdAdded(-130_500).judgment?.grade).toBe('B');
  });

  it('損失（%）: 損益があればそれ、無ければ −R × リスク（%）、どちらも無ければ無し', () => {
    // 計画時の為替はあるが決済の為替が無い → 損益は出ず、1R 0.20 × 10,000 × 150 = 300,000 円（資金の 3%）・−1.3R
    const t = closedAt(
      trade({
        lc: 99.8,
        instrument: { multiplier: 1, quantityStep: 1, priceInAccountCurrency: false },
        entries: [
          { price: 100, quantity: 5_000 },
          { price: 100, quantity: 5_000 },
        ],
        planFxRate: 150,
        capitalYen: 10_000_000,
      }),
      99.74,
    );
    expect(lossPct(t)).toBeCloseTo(3.9, 9);
    expect(lossPct({ ...t, statementPnlYen: -100_000 })).toBeCloseTo(1, 9);
    expect(lossPct(without(t, 'capitalYen'))).toBeUndefined();
  });

  it('買い増しは最後のエントリーの LC の価格で測る（比較先 99.90 → 許す滑り 0.0999）', () => {
    const t = trade({
      entries: [
        { price: 100, quantity: 10_000, lc: 99.8 },
        { price: 100.1, quantity: 10_000, lc: 99.9 },
      ],
    });
    expect(slipAllowance(t, {})).toBeCloseTo(0.0999, 12);
    // 99.80: (−0.20 − 0.30) ÷ 0.40 = −1.25R、越えた幅 0.10
    expect(kinds(evaluated(closedAt(t, 99.8)))).toEqual(['heldPastLc']);
    expect(kinds(evaluated(closedAt(t, 99.801)))).toEqual(['asPlannedLc', 'gapSlip']);
  });

  /** 幅 0.01%〜3%・LC の 0.05% 手前〜0.3% 先で決済。LC なし・広げた・取消・資金なしを混ぜる */
  const gen = (r: Rng): TradeInput => {
    const side = r.pick(['L', 'S'] as const);
    const s = side === 'L' ? 1 : -1;
    const entry = r.int(1_000, 500_000) / 100;
    const lc = entry * (1 - (s * r.int(1, r.pick([50, 300]))) / 10_000);
    const t = trade({
      side,
      lc,
      // 1R が 200〜30,000 円（0.02%〜3%）になる数量
      entries: [{ price: entry, quantity: (r.int(2, 300) * 100) / Math.abs(entry - lc) }],
      lcMove: r.pick([
        { kind: 'none' } as const,
        { kind: 'none' } as const,
        { kind: 'cancelled' } as const,
        { kind: 'widened', after: lc - s * entry * 0.001 } as const,
      ]),
    });
    const withLc = r.bool(0.9) ? t : without(t, 'lc');
    const base = r.bool(0.9) ? withLc : without(withLc, 'capitalYen');
    return closedAt(base, lc - (s * lc * r.int(-5, 30)) / 10_000, {
      orderType: r.pick(['market', 'unknown', 'stop'] as const),
    });
  };

  it('性質: 前の規則（幅の 10%）で許した取引に持ち続けたは付かない。LC なしの負けは C のまま', () => {
    let saved = 0;
    let held = 0;
    forAll(44801, 3_000, gen, (t) => {
      const ev = evaluated(t);
      const has = kinds(ev).includes('heldPastLc');
      const ref = t.lcMove.kind === 'widened' ? t.lcMove.after : t.lc;
      if (t.exit === undefined) return;
      if (t.lc === undefined || ref === undefined) {
        expect(has).toBe(false);
        if (ev.judgment?.outcome === 'loss') expect(ev.judgment.grade).toBe('C');
        return;
      }
      const beyond = (t.side === 'L' ? 1 : -1) * (ref - t.exit.price);
      const byWidth = beyond <= 0.1 * Math.abs(t.entries[0].price - t.lc) + 1e-9;
      const byPrice =
        beyond <= 0.001 * t.lc + 1e-9 &&
        (t.capitalYen === undefined || (-(ev.pnlYen ?? 0) / t.capitalYen) * 100 <= 2 + 1e-9);
      const before = !byWidth && t.exit.orderType !== 'stop' && (ev.r ?? 0) < -1 - 1e-9;
      expect(has).toBe(before && !byPrice);
      if (has) held += 1;
      else if (before) saved += 1;
    });
    // 救った枝と残った枝の両方を通っている
    expect(saved).toBeGreaterThan(100);
    expect(held).toBeGreaterThan(100);
  });
});
