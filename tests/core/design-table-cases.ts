// 設計書 5.6 の例の表の場面（テスト側の入力と期待）。場面の文章は写さず、設計書の `#` で対応づける。
// 値はすべて架空。既定（helpers/trade-builder）: L、イン 100.00、LC 99.50（1R = 0.50 × 10,000 = 5,000 円）、
// 資金 1,000,000 円、決済の注文の種類 unknown・理由 other
import type { Grade, ReasonKind } from '../../core/judge';
import type { TradeInput } from '../../core/trade';
import { closedAt, closedAtR, trade, without } from './helpers/trade-builder';

export interface Scene {
  readonly label?: string;
  readonly input: TradeInput;
  readonly grade: Grade;
  /** 理由の一覧に含まれること（ほかに並んでもよい。C31） */
  readonly reasons: readonly ReasonKind[];
  /** 理由の一覧に含まれないこと */
  readonly absent?: readonly ReasonKind[];
}

// 買い増しの 2 エントリー（含み損でのナンピン）: 100.00 と 99.80、ともに LC 99.50 → 1R 8,000 円
const averagingDown = trade({
  entries: [
    { price: 100, quantity: 10_000, lc: 99.5 },
    { price: 99.8, quantity: 10_000, lc: 99.5 },
  ],
});

export const DESIGN_TABLE_CASES: Readonly<Record<string, readonly Scene[]>> = {
  '1': [{ input: closedAtR(-1.0, {}, { reason: 'lc' }), grade: 'A', reasons: ['asPlannedLc'] }],
  '2': [
    {
      // 99.20 で −1.6R、理由: 窓・滑り
      input: closedAtR(-1.6, {}, { reason: 'gapSlip' }),
      grade: 'A',
      reasons: ['gapSlip'],
      absent: ['heldPastLc'],
    },
  ],
  '3': [
    {
      // LC 無し: (98.75 − 100.00) × 10,000 = −12,500 円
      input: closedAt(without(trade(), 'lc'), 98.75),
      grade: 'C',
      reasons: ['noLc'],
    },
  ],
  '4': [
    {
      // LC 無し: (100.75 − 100.00) × 10,000 = +7,500 円
      input: closedAt(without(trade(), 'lc'), 100.75),
      grade: 'riskyWin',
      reasons: ['noLc'],
    },
  ],
  '5': [
    {
      // (99.20 − 100.00) ÷ 0.50 = −1.6R。広げた後の LC で切れたので持ち続けたは出ない
      input: closedAt(trade({ lcMove: { kind: 'widened', after: 99.2 } }), 99.2),
      grade: 'B',
      reasons: ['lcWidened'],
      absent: ['heldPastLc'],
    },
  ],
  '6': [
    {
      label: '時間足を日足へ、−3.0R',
      input: closedAtR(-3.0, { timeframe: '4h', timeframeChange: 'longer' }),
      grade: 'B',
      reasons: ['timeframeLonger', 'heldPastLc'],
    },
    {
      label: 'LC も 99.20 へ広げていた、−3.0R',
      input: closedAtR(-3.0, {
        timeframe: '4h',
        timeframeChange: 'longer',
        lcMove: { kind: 'widened', after: 99.2 },
      }),
      grade: 'B',
      reasons: ['lcWidened', 'timeframeLonger', 'heldPastLc'],
    },
  ],
  '7': [{ input: closedAtR(-1.8), grade: 'B', reasons: ['heldPastLc'] }],
  '8': [
    {
      // 0.50 × 56,000 = 28,000 円 → 2.8%
      input: closedAtR(-1.0, { entries: [{ price: 100, quantity: 56_000 }] }, { reason: 'lc' }),
      grade: 'B',
      reasons: ['overRisk'],
    },
  ],
  '9': [{ input: closedAtR(-1.0, { lcBasis: 'amount' }), grade: 'B', reasons: ['amountBasedLc'] }],
  '10': [
    {
      // (−0.66 − 0.46) × 10,000 ÷ 8,000 = −1.4R（LC 99.50 を割っているので持ち続けたも並ぶ）
      input: closedAt(averagingDown, 99.34),
      grade: 'B',
      reasons: ['averagingDown'],
    },
  ],
  '11': [
    {
      // 100.00（LC 99.50）と含み益で 100.50（LC 100.25）。100.25 で刈られて (0.25 − 0.25) × 10,000 = 0 → 0R
      input: closedAt(
        trade({
          entries: [
            { price: 100, quantity: 10_000, lc: 99.5 },
            { price: 100.5, quantity: 10_000, lc: 100.25 },
          ],
          lcMove: { kind: 'tightened' },
        }),
        100.25,
        { reason: 'lc' },
      ),
      grade: 'safeWin',
      reasons: [],
    },
  ],
  '12': [{ input: closedAtR(2.0, {}, { reason: 'tp' }), grade: 'safeWin', reasons: [] }],
  '13': [
    {
      input: closedAtR(0.5, { lcMove: { kind: 'widened', after: 99.2 } }),
      grade: 'riskyWin',
      reasons: ['lcWidened'],
    },
  ],
  '14': [
    { input: closedAtR(-0.3, {}, { reason: 'fearEarly' }), grade: 'A', reasons: ['earlyExit'] },
  ],
  '15': [{ input: closedAtR(-0.8, {}, { reason: 'brokeManual' }), grade: 'A', reasons: [] }],
  '16': [
    {
      // 0.50 × 30,000 = 15,000 円 → 1.5%
      input: closedAtR(-1.0, { entries: [{ price: 100, quantity: 30_000 }] }, { reason: 'lc' }),
      grade: 'A',
      reasons: [],
      absent: ['overRisk'],
    },
  ],
  '17': [
    {
      input: closedAtR(-1.0, {}, { orderType: 'market', reason: 'lc' }),
      grade: 'A',
      reasons: ['asPlannedLc'],
    },
  ],
  '18': [
    {
      input: closedAtR(-1.1, {}, { orderType: 'stop', reason: 'lc' }),
      grade: 'A',
      reasons: ['stopFilled'],
      absent: ['heldPastLc'],
    },
  ],
  '18b': [
    {
      // 99.40（LC を 0.10 越えた = 幅 0.50 の 20%・価格の 0.1005%。許す滑りの外。C71・C132）
      input: closedAtR(-1.2, { gapSlipAnswer: true }, { reason: 'lc' }),
      grade: 'A',
      reasons: ['asPlannedLc'],
      absent: ['heldPastLc', 'stopFilled'],
    },
  ],
  '18c': [
    {
      input: closedAtR(-1.2, { gapSlipAnswer: false }, { reason: 'lc' }),
      grade: 'B',
      reasons: ['heldPastLc'],
    },
  ],
  '19': [
    { input: closedAtR(-1.0, { lcDecidedBeforeEntry: false }), grade: 'C', reasons: ['noLc'] },
  ],
  '20': [
    {
      input: closedAtR(-1.4, { entryChartTimeframe: '4h', exitChartTimeframe: '1d' }),
      grade: 'B',
      reasons: ['timeframeLonger', 'heldPastLc'],
    },
  ],
  '21': [
    {
      input: closedAtR(-1.6, { lcMove: { kind: 'widened' } }),
      grade: 'B',
      reasons: ['lcWidened'],
      absent: ['heldPastLc'],
    },
  ],
  '22': [
    {
      input: closedAtR(-1.3, { timeframeChange: 'longer' }),
      grade: 'B',
      reasons: ['timeframeLonger', 'heldPastLc'],
    },
  ],
  '23': [
    {
      input: closedAtR(-0.6, { lcMove: { kind: 'tightened' }, timeframeChange: 'shorter' }),
      grade: 'A',
      reasons: [],
      absent: ['lcWidened', 'timeframeLonger'],
    },
  ],
  '24': [{ input: closedAtR(1.8, {}, { reason: 'tp' }), grade: 'safeWin', reasons: [] }],
  '25': [
    {
      input: closedAtR(0.9, { lcDecidedBeforeEntry: false }),
      grade: 'riskyWin',
      reasons: ['noLc'],
    },
  ],
  '26': [
    {
      // 0.50 × 40,000 = 20,000 円 → ちょうど 2.0%（過剰でない）
      input: closedAtR(-1.0, { entries: [{ price: 100, quantity: 40_000 }] }, { reason: 'lc' }),
      grade: 'A',
      reasons: [],
      absent: ['overRisk'],
    },
  ],
  '27': [
    {
      // 99.375（LC を 0.125 越えた = 幅 0.50 の 25%・価格の 0.13%。許す滑りの外。C71・C132）
      label: '成行で −1.25R・窓・滑り = はい',
      input: closedAtR(-1.25, { gapSlipAnswer: true }, { orderType: 'market', reason: 'lc' }),
      grade: 'A',
      reasons: [],
      absent: ['heldPastLc'],
    },
    {
      label: '注文の種類が不明で −1.25R・窓・滑り = いいえ',
      input: closedAtR(-1.25, { gapSlipAnswer: false }, { reason: 'lc' }),
      grade: 'B',
      reasons: ['heldPastLc'],
    },
  ],
  '28': [
    {
      input: closedAtR(-1.0, { lcDecidedBeforeEntry: false }, { orderType: 'stop', reason: 'lc' }),
      grade: 'C',
      reasons: ['noLc'],
    },
  ],
  '29': [
    {
      // 0.50 × 50,000 = 25,000 円 → 2.5%
      input: closedAtR(1.5, { entries: [{ price: 100, quantity: 50_000 }] }, { reason: 'tp' }),
      grade: 'riskyWin',
      reasons: ['overRisk'],
    },
  ],
  '30': [
    { input: closedAtR(1.0, { lcBasis: 'amount' }), grade: 'riskyWin', reasons: ['amountBasedLc'] },
  ],
  '31': [
    {
      input: closedAtR(0.4, { timeframeChange: 'longer' }),
      grade: 'riskyWin',
      reasons: ['timeframeLonger'],
    },
  ],
  '32': [
    {
      // (99.98 − 100.00) × 10,000 + (99.98 − 99.80) × 10,000 = 1,600 → ÷ 8,000 = +0.2R
      input: closedAt(averagingDown, 99.98),
      grade: 'riskyWin',
      reasons: ['averagingDown'],
    },
  ],
  // #165・C56: 置いた逆指値を持っている間に外した（取り消した）。B の理由で、持ち続けたは入る前の LC 99.50 と比べる
  '33': [
    {
      // 成行で 99.10: (99.10 − 100.00) ÷ 0.50 = −1.8R
      input: closedAtR(-1.8, { lcMove: { kind: 'cancelled' } }, { orderType: 'market' }),
      grade: 'B',
      reasons: ['lcCancelled', 'heldPastLc'],
      absent: ['lcWidened'],
    },
  ],
  '34': [
    {
      // 手で 99.50: −1.0R（入る前の LC より不利でないので持ち続けたは出ない）
      input: closedAtR(-1.0, { lcMove: { kind: 'cancelled' } }, { reason: 'brokeManual' }),
      grade: 'B',
      reasons: ['lcCancelled'],
      absent: ['heldPastLc'],
    },
  ],
  '35': [
    {
      // TP で 100.40: +0.8R
      input: closedAtR(0.8, { lcMove: { kind: 'cancelled' } }, { reason: 'tp' }),
      grade: 'riskyWin',
      reasons: ['lcCancelled'],
    },
  ],
  '36': [
    {
      // 逆指値は未設定（stopOrderPlaced は計算の入力に入らない = 判定は #17 と同じ）。成行で 99.50 −1.0R
      input: closedAtR(-1.0, {}, { orderType: 'market', reason: 'lc' }),
      grade: 'A',
      reasons: ['asPlannedLc'],
      absent: ['lcCancelled', 'heldPastLc'],
    },
  ],
  '37': [
    {
      // TP の前に満足して 100.30 で決済: +0.6R（#203。判定の重さにも注記にも数えない）
      input: closedAtR(0.6, {}, { reason: 'satisfied' }),
      grade: 'safeWin',
      reasons: [],
      absent: ['earlyExit'],
    },
  ],
  '38': [
    {
      // 99.46（LC を 0.04 越えた = 幅 0.50 の 8%）。0.1R までの滑りなので問いを待たずに A・注記「窓・滑り」（C71）
      label: '成行で −1.08R',
      input: closedAtR(-1.08, {}, { orderType: 'market', reason: 'lc' }),
      grade: 'A',
      reasons: ['asPlannedLc', 'gapSlip'],
      absent: ['heldPastLc'],
    },
    {
      label: '注文の種類が不明で −1.08R・窓・滑り = いいえ',
      input: closedAtR(-1.08, { gapSlipAnswer: false }, { reason: 'lc' }),
      grade: 'A',
      reasons: ['asPlannedLc', 'gapSlip'],
      absent: ['heldPastLc'],
    },
  ],
  '39': [
    {
      // 広げた後の LC 99.20 を 0.04 越えた 99.16（入る前の幅 0.50 の 8%）: (99.16 − 100.00) ÷ 0.50 = −1.68R
      input: closedAt(trade({ lcMove: { kind: 'widened', after: 99.2 } }), 99.16),
      grade: 'B',
      reasons: ['lcWidened'],
      absent: ['heldPastLc'],
    },
  ],
  '40': [
    {
      // LC 99.80（幅 0.20）を 0.06 越えた 99.74 = 幅の 30%・LC の価格の 0.06%。1R 2,000 円、損失 0.26%（C132）
      input: closedAt(trade({ lc: 99.8 }), 99.74, { orderType: 'market', reason: 'lc' }),
      grade: 'A',
      reasons: ['asPlannedLc', 'gapSlip'],
      absent: ['heldPastLc'],
    },
  ],
  '41': [
    {
      // LC 99.99（幅 0.01）を 0.04 越えた 99.95 = 幅の 400%・価格の 0.04%。数量 10,000 → 損失 500 円 = 0.05%
      label: '損失が資金の 0.05%',
      input: closedAt(trade({ lc: 99.99 }), 99.95, { orderType: 'market', reason: 'lc' }),
      grade: 'A',
      reasons: ['asPlannedLc', 'gapSlip'],
      absent: ['heldPastLc'],
    },
    {
      // 数量 410,000 → 1R 4,100 円（0.41%）、損失 20,500 円 = 2.05%（2% を超えたので価格の 0.1% は使わない）
      label: '損失が資金の 2.05%',
      input: closedAt(trade({ lc: 99.99, entries: [{ price: 100, quantity: 410_000 }] }), 99.95, {
        orderType: 'market',
        reason: 'lc',
      }),
      grade: 'B',
      reasons: ['heldPastLc'],
      absent: ['overRisk'],
    },
  ],
};
