// オプションのポジションの向きの見せ方（Issue #293・設計書 5.7 の 6・C86）。値・名前はすべて架空。
// 要約のカード・詳細の題・一覧の行・判定の枠・「すべての欄」・CSV の L / S の列・トースト・編集の読み上げで、足を持つ取引は
// L / S の 1 文字ではなく、エントリー時の Δ・ベガの向き（出なければ目線）を出す。オプションでない取引は今どおり
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import type { InstrumentRecord, StoredTrade } from '../../core/record';
import type { Leg } from '../../core/trade';
import { Verdict } from '../../ui/src/components/Verdict';
import { editHeading } from '../../ui/src/lib/edit-screen';
import { CSV_COLUMNS, exportCsv } from '../../ui/src/lib/export-csv';
import { EXPORT_FORMAT } from '../../ui/src/lib/export-data';
import {
  directionShort,
  directionText,
  formatDelta,
  greeksLine,
  optionVerdictLines,
} from '../../ui/src/lib/option-view';
import { summarize } from '../../ui/src/lib/record-form';
import {
  detailHeading,
  recordFields,
  shortLabel,
  sideTextOf,
  tradeRow,
} from '../../ui/src/lib/trade-view';
import { closedInfoTip } from './helpers/info-tip';
import { L1, US30 } from './helpers/trade-examples';

const AT = Date.UTC(2026, 11, 1, 1, 0); // 2026-12-01 10:00 JST

const XYZ: InstrumentRecord = {
  id: 'i-xyz',
  name: '架空指数XYZオプション',
  underlyingKind: 'index',
  productForm: 'option',
  priceCurrency: 'JPY',
  multiplier: 1_000,
  quantityStep: 1,
  createdAt: 1,
  updatedAt: 1,
};

function lg(
  id: string,
  optionType: 'P' | 'C',
  strike: number,
  side: 'buy' | 'sell',
  entry: number,
): Leg {
  return {
    id,
    optionType,
    contractMonth: '2027-01',
    strike,
    side,
    quantity: 1,
    entry: { price: entry },
    exit: { price: 0, kind: 'closed', time: AT + 86_400_000 },
  };
}

/** 足を持つ保存した取引（エントリー時の原資産 38,500・LC 37,500・決済 38,900）。time = エントリーの時刻（null なら省く） */
function optionTrade(legs: readonly [Leg, ...Leg[]], time: number | null = AT): StoredTrade {
  return {
    id: 'T-opt',
    schemaVersion: 2,
    createdAt: 1,
    updatedAt: 1,
    record: {
      status: 'closed',
      source: 'manual',
      instrumentId: XYZ.id,
      side: 'L',
      lc: 37_500,
      lcBasis: 'chart',
      stopOrderPlaced: 'unanswered',
      lcDecidedBeforeEntry: true,
      lcMove: { kind: 'none' },
      timeframeChange: 'none',
      entries: [{ price: 38_500, quantity: 1, ...(time === null ? {} : { time }) }],
      exit: {
        time: AT + 86_400_000,
        price: 38_900,
        orderType: 'unknown',
        reason: 'other',
        gapSlip: 'unanswered',
      },
      fees: [],
      legs,
    },
    snapshot: {
      instrument: {
        multiplier: 1_000,
        quantityStep: 1,
        priceCurrency: 'JPY',
        underlyingKind: 'index',
        productForm: 'option',
      },
      capitalYen: 10_000_000,
      riskTolerancePct: 1,
    },
  };
}

/** E1: P 38,000 売り（500）・P 37,000 買い（200）→ Δ +0.19 · ベガ −13,239円 */
const E1 = optionTrade([lg('l1', 'P', 38_000, 'sell', 500), lg('l2', 'P', 37_000, 'buy', 200)]);
/** E7: E1 でエントリーの時刻が無い → 目線 上（LC から） */
const E7 = optionTrade(E1.record.legs as [Leg, ...Leg[]], null);
/** E2: 売りのストラングル → Δ 中立 · ベガ ショート */
const E2 = optionTrade([lg('l1', 'P', 36_500, 'sell', 150), lg('l2', 'C', 40_500, 'sell', 120)]);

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
function text(n: Node | Node[]): string {
  if (Array.isArray(n)) return n.map(text).join('');
  return typeof n === 'string' ? n : text(n.children);
}

describe('向きの文（option-view）', () => {
  it('E1: 「Δ ロング · ベガ ショート」・短い形「ΔL ベガS」・数の 1 行', () => {
    const d = summarize(E1).option?.direction;
    if (d === undefined) throw new Error('向きが無い');
    expect(directionText(d)).toBe('Δ ロング · ベガ ショート');
    expect(directionShort(d)).toBe('ΔL ベガS');
    expect(greeksLine(d, 'JPY')).toBe('エントリー時 Δ +0.19 · ベガ −13,239円 / IV 1pt');
  });
  it('E2: 「Δ 中立 · ベガ ショート」・「Δ中立 ベガS」', () => {
    const d = summarize(E2).option?.direction;
    if (d === undefined) throw new Error('向きが無い');
    expect(directionText(d)).toBe('Δ 中立 · ベガ ショート');
    expect(directionShort(d)).toBe('Δ中立 ベガS');
  });
  it('E7: 目線（LC から）。数の 1 行は出さない', () => {
    const d = summarize(E7).option?.direction;
    if (d === undefined) throw new Error('向きが無い');
    expect(directionText(d)).toBe('目線 上（LC から）');
    expect(directionShort(d)).toBe('目線 上');
    expect(greeksLine(d, 'JPY')).toBeNull();
  });
  it('Δ の数は小数 2 桁・符号つき（0 は符号なし。マイナスは U+2212）', () => {
    expect(formatDelta(0.188)).toBe('+0.19');
    expect(formatDelta(-0.4922)).toBe('−0.49');
    expect(formatDelta(0.004)).toBe('0.00');
  });
});

describe('取引の表示（AC-5）', () => {
  it('一覧の行・読み上げ・詳細の題・トースト・編集の読み上げ', () => {
    const row = tradeRow(E1, [XYZ]);
    expect(row.sideText).toBe('ΔL ベガS');
    expect(row.label).toContain('Δ ロング · ベガ ショート');
    expect(detailHeading(E1, XYZ.name).title).toBe(
      '架空指数XYZオプション · Δ ロング · ベガ ショート',
    );
    expect(shortLabel(E1, XYZ.name)).toMatch(/^架空指数XYZオプション ΔL ベガS \d{2}\/\d{2}$/);
    expect(editHeading(E1, [XYZ], AT).label).toBe('架空指数XYZオプション ΔL ベガS の取引を編集');
    expect(tradeRow(E7, [XYZ]).sideText).toBe('目線 上');
  });

  it('「すべての欄」: 向き・Δ・ベガの行（L / S の行は無い）。出せないときは理由', () => {
    const rows = recordFields(E1, XYZ.name);
    const get = (label: string) => rows.find((r) => r.label === label)?.value;
    expect(get('L / S')).toBeUndefined();
    expect(get('向き')).toBe('Δ ロング · ベガ ショート');
    expect(get('Δ（エントリー時）')).toBe('+0.19');
    expect(get('ベガ（エントリー時）')).toBe('−13,239円 / IV 1pt');
    const none = recordFields(E7, XYZ.name);
    expect(none.find((r) => r.label === '向き')?.value).toBe('目線 上（LC から）');
    expect(none.find((r) => r.label === 'Δ・ベガ（エントリー時）')?.value).toBe(
      'エントリーの時刻が無いので出せません',
    );
  });

  it('CSV の L / S の列: 足を持つ取引は向きの文、ほかは L / S（E9）', () => {
    const csv = exportCsv({
      format: EXPORT_FORMAT,
      version: 1,
      exportedAt: 1,
      settings: {},
      emotionTagSettings: { hidden: [] },
      accounts: [],
      instruments: [XYZ, US30],
      trades: [E1, L1],
    });
    const col = CSV_COLUMNS.indexOf('L / S');
    const lines = csv.replace(/^﻿/, '').trim().split('\r\n');
    const cells = lines.slice(1).map((l) => l.split(',')[col]);
    expect(cells.sort()).toEqual(['L', 'Δ ロング · ベガ ショート']);
  });

  it('オプションでない取引は今どおり（E9）', () => {
    expect(sideTextOf(L1, 'short')).toBe('L');
    expect(sideTextOf(L1, 'full')).toBe('L ロング');
    expect(tradeRow(L1, [US30]).sideText).toBe('L');
    expect(recordFields(L1, US30.name).find((r) => r.label === 'L / S')?.value).toBe('L ロング');
  });
});

describe('外貨建てで為替が無い（AC-6・N1）', () => {
  // 価格の通貨 USD・円の口座・決済の為替なし → ベガの金額を出さず向きの言葉だけ
  const usd: StoredTrade = {
    ...E1,
    snapshot: { ...E1.snapshot, instrument: { ...E1.snapshot.instrument, priceCurrency: 'USD' } },
  };
  it('数の 1 行は「エントリー時 Δ +0.19 · ベガ ショート」', () => {
    expect(optionVerdictLines(summarize(usd).option, 'JPY').greeks).toBe(
      'エントリー時 Δ +0.19 · ベガ ショート',
    );
  });
  it('「すべての欄」のベガの行は向きの言葉だけ', () => {
    const rows = recordFields(usd, XYZ.name);
    expect(rows.find((r) => r.label === 'ベガ（エントリー時）')?.value).toBe('ショート');
    expect(rows.find((r) => r.label === 'Δ（エントリー時）')?.value).toBe('+0.19');
  });
});

describe('判定の枠（AC-6・AC-7）', () => {
  it('エントリー時の Δ・ベガの 1 行と Δ の「i」', () => {
    const tree = expand(<Verdict summary={summarize(E1)} side="L" />);
    const line = all(tree, (e) => String(e.props.class ?? '').includes('verdict__greeks'))[0];
    if (line === undefined) throw new Error('1 行が無い');
    expect(text(line)).toContain('エントリー時 Δ +0.19 · ベガ −13,239円 / IV 1pt');
    const tip = all([line], (e) => e.props['aria-label'] === '「Δ（デルタ）」の説明');
    expect(tip).toHaveLength(1);
  });
  it('出せない取引・オプションでない取引は 1 行を出さない', () => {
    expect(optionVerdictLines(summarize(E7).option, 'JPY').greeks).toBeNull();
    expect(optionVerdictLines(summarize(L1).option, 'JPY').greeks).toBeNull();
  });
});
