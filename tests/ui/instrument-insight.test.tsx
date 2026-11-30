// 振り返りの「何で崩れたか」の銘柄（銘柄のまとまり）の切り口と、行から「期間の取引」へたどる・AI に聞くの道具（Issue #141 の
// AC-1〜AC-6・KEEP-3・KEEP-4。設計書 6.1・C89・C91）。部品は関数として展開する（DOM を使わない）。名前・値はすべて架空。
// 共通: 円建ての資金 1,000,000 円、L、イン 100.00、LC 99.50（幅 0.5）、数量 10,000。R = (決済 − イン) ÷ 0.5
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import type { InstrumentRecord, ProductForm, StoredTrade } from '../../core/record';
import type { StoredPositionGroup } from '../../core/review-group';
import type { ReviewSlot } from '../../ui/src/components/ReviewSummary';
import { findTradesResult, rangeOf, reviewPeriodResult } from '../../ui/src/lib/chat-tools';
import {
  insightModel,
  insightModelFor,
  UNKNOWN_INSTRUMENT_TRAIL,
} from '../../ui/src/lib/insight-view';
import {
  type PeriodSelection,
  parseWhy,
  periodRange,
  reviewHref,
  reviewTableHref,
  type WhyKey,
} from '../../ui/src/lib/period';
import type { ReviewState } from '../../ui/src/lib/review-controller';
import {
  parseTrail,
  REVIEW_TRADES_NAME,
  REVIEW_TRADES_NONE,
  reviewTradesHref,
  reviewTradesModel,
  type TrailFilter,
  trailTitle,
  UNKNOWN_INSTRUMENT_NONE,
  whyOfTrail,
} from '../../ui/src/lib/review-trades';
import { reviewModelFor } from '../../ui/src/lib/review-view';
import { Link } from '../../ui/src/lib/router';
import { bootStack } from '../../ui/src/lib/tab-nav';
import { UNKNOWN_INSTRUMENT } from '../../ui/src/lib/trade-view';
import type { TradesState } from '../../ui/src/lib/trades-controller';
import { ReviewView } from '../../ui/src/pages/Review';
import { FIX, hedge, MON, main } from '../core/helpers/group-builder';
import { closedInfoTip } from './helpers/info-tip';
import { exitAt, REVIEW_NOW } from './helpers/review-examples';
import { stored } from './helpers/trade-examples';

function inst(
  id: string,
  name: string,
  underlying: string,
  priceCurrency: string | null,
  productForm: ProductForm = 'spotCfd',
): InstrumentRecord {
  return {
    id,
    name,
    ...(underlying === '' ? {} : { underlying }),
    underlyingKind: 'index',
    productForm,
    priceCurrency,
    multiplier: 1,
    quantityStep: 1,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  };
}

// 例の表の銘柄
const X40 = inst('ix40', 'X40', '架空指数X', 'EUR');
const X_IDX = inst('ixidx', '架空指数X', '', 'EUR');
const Y225 = inst('iy225', 'Y225', '架空指数Y', 'JPY');
const Y_USD = inst('iyusd', 'Y225ドル', '架空指数Y', 'USD', 'future');
const LIST = [X40, X_IDX, Y225, Y_USD];

/** day 日目の 10:00 に決済した取引（R → 決済の価格 = 100 + R × 0.5） */
function tr(
  id: string,
  instrumentId: string,
  day: number,
  r: number,
  opts: { readonly source?: 'manual' | 'import'; readonly widened?: number } = {},
): StoredTrade {
  const price = Math.round((100 + r * 0.5) * 1e6) / 1e6;
  const n = Number(id.replace(/\D/g, '')) || 0;
  return stored(
    id,
    {
      instrumentId,
      source: opts.source ?? 'manual',
      entries: [{ price: 100, quantity: 10_000 }],
      exit: {
        time: exitAt(day),
        price,
        orderType: 'unknown',
        reason: 'other',
        gapSlip: 'unanswered',
      },
      statementPnlYen: Math.round((price - 100) * 10_000),
      ...(opts.widened === undefined ? {} : { lcMove: { kind: 'widened', after: opts.widened } }),
    },
    { createdAt: 1_763_000_000_000 + n },
  );
}

// 例の表 #1: X40 の 3 件と 架空指数X の 3 件。6 件とも A で R −1.0
const E1: readonly StoredTrade[] = [
  tr('t1', 'ix40', 0, -1),
  tr('t2', 'ix40', 1, -1),
  tr('t3', 'ix40', 2, -1),
  tr('t4', 'ixidx', 3, -1),
  tr('t5', 'ixidx', 4, -1),
  tr('t6', 'ixidx', 5, -1),
];
// 例の表 #2: Y225 の B（R −1.5。LC を 99.25 へ広げて決済）1 件と A（R −1.0）1 件
const E2: readonly StoredTrade[] = [
  ...E1,
  tr('t7', 'iy225', 5, -1.5, { widened: 99.25 }),
  tr('t8', 'iy225', 6, -1),
];

const SEVEN: PeriodSelection = { key: '7d', imports: false };
const range7 = periodRange(SEVEN, REVIEW_NOW);
const R7 = range7.ok ? { from: range7.from, to: range7.to } : { from: 0, to: 1 };
const model = (
  trades: readonly StoredTrade[],
  over: {
    includeImports?: boolean;
    groups?: StoredPositionGroup[];
    list?: InstrumentRecord[];
  } = {},
) =>
  insightModel(trades, {
    hidden: new Set(),
    includeImports: over.includeImports ?? false,
    range: R7,
    now: REVIEW_NOW,
    instruments: over.list ?? LIST,
    ...(over.groups ? { groups: over.groups } : {}),
  });

describe('AC-1: 例の表 #1〜#3・#5・#9 の銘柄の行', () => {
  it('#1: X40 と 架空指数X は「架空指数X · EUR」の 1 行に 6 件 · 100%（6 / 6）· 崩れなし ±0.0R', () => {
    const v = model(E1).instrument;
    expect(v?.headText).toBe('6 件 · 1 銘柄');
    expect(v?.rows.map((r) => r.text)).toEqual([
      '架空指数X · EUR 6 件 · 100%（6 / 6）· 崩れなし ±0.0R',
    ]);
    expect(v?.main.map((r) => r.trailId)).toEqual(['ix40']);
    expect(v?.main[0]?.srText).toBe(
      '架空指数X · EUR 6 件、計画どおり率 100%（6 / 6）、規律コスト 崩れなし ±0.0R',
    );
  });

  it('#2: Y225 の 2 件は件数が少ない行・行の件数の和 8 = 対象 8 件', () => {
    const v = model(E2).instrument;
    expect(v?.headText).toBe('8 件 · 2 銘柄');
    expect(v?.main.map((r) => r.name)).toEqual(['架空指数X · EUR']);
    expect(v?.few.map((r) => [r.text, r.restText])).toEqual([
      ['架空指数Y · JPY 2 件 · 件数が少ない', 'あと 3 件'],
    ]);
  });

  it('#3: Y225 の 5 件（B −2.0 が 1 件・A が 4 件）→ 80%（4 / 5）· 崩れで −1.0R', () => {
    // 規律コスト = (−2.0 − (−1.0)) = −1.0（LC を 99.0 へ広げて決済）
    const five = [
      tr('t1', 'iy225', 0, -2, { widened: 99 }),
      tr('t2', 'iy225', 1, -1),
      tr('t3', 'iy225', 2, -1),
      tr('t4', 'iy225', 3, -1),
      tr('t5', 'iy225', 4, -1),
    ];
    expect(model(five).instrument?.rows.map((r) => r.text)).toEqual([
      '架空指数Y · JPY 5 件 · 80%（4 / 5）· 崩れで −1.0R',
    ]);
  });

  it('#5: 銘柄が一覧に無い取引は「銘柄が見つかりません」の行（最後）・絞り方の値は _unknown', () => {
    const v = model([...E1, tr('t9', 'gone', 6, -1)]).instrument;
    expect(v?.rows.map((r) => [r.name, r.countText, r.trailId])).toEqual([
      ['架空指数X · EUR', '6 件', 'ix40'],
      [UNKNOWN_INSTRUMENT, '1 件', UNKNOWN_INSTRUMENT_TRAIL],
    ]);
  });

  it('#9: 通貨が違えば別の行', () => {
    const v = model([tr('t1', 'iyusd', 0, -1), tr('t2', 'iy225', 1, -1)]).instrument;
    expect(v?.rows.map((r) => r.name)).toEqual(['架空指数Y · JPY', '架空指数Y · USD']);
  });

  it('対象 0 件は切り口を作らない・銘柄の一覧を渡さない組み立ても作らない', () => {
    expect(model([]).instrument).toBeNull();
    const m = insightModel(E1, { hidden: new Set(), includeImports: false, range: R7 });
    expect(m.instrument).toBeUndefined();
  });
});

describe('AC-2: 両建てのまとまりは最初の本玉の銘柄の行に 1 件（例の表 #4）', () => {
  const HOUR = 3_600_000;
  const F = main({ exitPrice: 38_600 }, 'f1');
  const C = hedge({ price: 38_450, exitPrice: 38_620 }, 'c1');
  const asStored = (m: typeof F): StoredTrade =>
    ({ schemaVersion: 1, updatedAt: 0, ...m.trade }) as StoredTrade;
  const G: StoredPositionGroup = {
    id: 'g1',
    schemaVersion: 1,
    members: [
      { tradeId: 'f1', role: 'main' },
      { tradeId: 'c1', role: 'hedge' },
    ],
    exit: { orderType: 'market' },
    createdAt: 1,
    updatedAt: 1,
  };
  // 本玉 = Y225先物（架空指数Y・JPY）、決済の代わり = ZCFD（架空指数Z・JPY）
  const list = [
    inst(F.trade?.record.instrumentId ?? '', 'Y225先物', '架空指数Y', 'JPY', 'future'),
    inst(C.trade?.record.instrumentId ?? '', 'ZCFD', '架空指数Z', 'JPY'),
  ];
  it('「架空指数Y · JPY」1 件・「架空指数Z · JPY」の行は無い', () => {
    const m = insightModel([asStored(F), asStored(C)], {
      hidden: new Set(),
      includeImports: false,
      range: { from: FIX - 3 * 86_400_000, to: MON + 3 * 86_400_000 + HOUR },
      instruments: list,
      groups: [G],
      groupMembers: [],
    });
    expect(m.instrument?.rows.map((r) => [r.name, r.countText])).toEqual([
      ['架空指数Y · JPY', '1 件'],
    ]);
  });
});

describe('AC-3: 取り込みは既定で外す（例の表 #6）', () => {
  const six = [
    tr('i1', 'ix40', 0, -1, { source: 'import' }),
    tr('i2', 'ix40', 1, -1, { source: 'import' }),
    tr('t3', 'ix40', 2, -1),
  ];
  it('外すと 1 件・含めると 3 件', () => {
    expect(model(six).instrument?.rows.map((r) => r.countText)).toEqual(['1 件']);
    expect(model(six, { includeImports: true }).instrument?.rows.map((r) => r.countText)).toEqual([
      '3 件',
    ]);
  });
});

// ── 画面（部品を関数として展開する）──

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
  if (vn.type === (Link as unknown)) {
    const { children, ...props } = vn.props ?? {};
    return [{ type: 'a', props, children: expand(children) }];
  }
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
const hasClass = (c: string) => (e: El) =>
  String(e.props.class ?? '')
    .split(' ')
    .includes(c);
const noop = () => {};

function render(trades: readonly StoredTrade[], why: WhyKey): El {
  const range = periodRange(SEVEN, REVIEW_NOW);
  const state: ReviewState = { phase: 'ready', range: R7, trades, truncated: false };
  const opts = { hidden: new Set<string>(), includeImports: false, now: REVIEW_NOW };
  const review: ReviewSlot = {
    selection: SEVEN,
    range,
    state,
    model: reviewModelFor(state, range, { ...opts, instruments: LIST }),
    why,
    insight: insightModelFor(state, range, { ...opts, instruments: LIST }),
    onWhy: noop,
    tableHref: reviewTableHref(SEVEN),
    trailHref: (f: TrailFilter) => reviewTradesHref(SEVEN, f),
    onKey: noop,
    period: { draft: null, options: [], onOpen: noop, onEdit: noop, onApply: noop, onClose: noop },
    onReload: noop,
    onRelogin: noop,
  };
  const tradesState: TradesState = {
    phase: 'ready',
    trades,
    instruments: LIST,
    accounts: [],
    more: 'done',
  };
  const tree = expand(
    <ReviewView
      state={tradesState}
      hidden={new Set()}
      empty={<p>空</p>}
      onReload={noop}
      onRelogin={noop}
      review={review}
    />,
  );
  return all(tree, hasClass('why'))[0] as El;
}

describe('AC-4: 切り替えの「銘柄」と順位図', () => {
  it('切り替えは 心理 / 崩れ方 / 銘柄 / More / Good の 5 つで、銘柄が選ばれ、見出しの右に「8 件 · 2 銘柄」', () => {
    const card = render(E2, 'instrument');
    expect(card.props['data-why']).toBe('instrument');
    const radios = all([card], (e) => e.type === 'input' && e.props.name === 'review-why');
    expect(radios.map((e) => e.props.value)).toEqual([
      'emotion',
      'reason',
      'instrument',
      'more',
      'good',
    ]);
    expect(text(all([card], (e) => e.type === 'label'))).toContain('銘柄');
    expect(radios.find((e) => e.props.checked)?.props.value).toBe('instrument');
    expect(text(all([card], (e) => e.type === 'h2'))).toBe('何で崩れたか');
    expect(text(card)).toContain('8 件 · 2 銘柄');
  });

  it('値の行と件数が少ない行は押せる行で、そのまとまりの期間の取引へ。重なりの 1 行は無い', () => {
    const card = render(E2, 'instrument');
    const rows = all([card], (e) => e.type === 'li' && e.props['data-instrument'] !== undefined);
    expect(
      rows.map((li) => [
        li.props['data-instrument'],
        all([li], (e) => e.type === 'a')[0]?.props.href,
      ]),
    ).toEqual([
      ['ix40', '/review/trades?period=7d&instrument=ix40'],
      ['iy225', '/review/trades?period=7d&instrument=iy225'],
    ]);
    expect(all([card], hasClass('insight__fewhead'))).toHaveLength(1);
    expect(text(card)).not.toContain('行の件数の和');
  });

  it('URL: 銘柄は `&why=instrument`（往復で同じ）。前からの URL は今のまま（KEEP-4）', () => {
    expect(reviewHref(SEVEN, 'instrument')).toBe('/review?period=7d&why=instrument');
    expect(parseWhy('?period=7d&why=instrument')).toBe('instrument');
    expect(parseWhy('?period=7d&why=reason')).toBe('reason');
    expect(parseWhy('?period=7d&why=more')).toBe('more');
    expect(parseWhy('?period=7d')).toBe('emotion');
    expect(parseWhy('?period=7d&why=emotion')).toBe('emotion');
    expect(parseWhy('?period=7d&why=instruments')).toBe('emotion');
  });
});

describe('AC-5: 銘柄の行から期間の取引へ（例の表 #7）', () => {
  const filter: TrailFilter = { kind: 'instrument', id: 'ix40' };
  const href = reviewTradesHref(SEVEN, filter);
  const trail = (f: TrailFilter, trades: readonly StoredTrade[] = E2, list = LIST) =>
    reviewTradesModel(trades, {
      hidden: new Set(),
      includeImports: false,
      range: R7,
      filter: f,
      instruments: list,
    });

  it('URL の往復・銘柄の ID の形でない値は該当なし', () => {
    expect(href).toBe('/review/trades?period=7d&instrument=ix40');
    expect(parseTrail('?period=7d&instrument=ix40')).toEqual(filter);
    expect(parseTrail(`?period=7d&instrument=${UNKNOWN_INSTRUMENT_TRAIL}`)).toEqual({
      kind: 'instrument',
      id: UNKNOWN_INSTRUMENT_TRAIL,
    });
    expect(parseTrail('?period=7d&instrument=a_b')).toBeNull();
    expect(parseTrail('?period=7d&instrument=')).toBeNull();
    // 前からの絞り方の URL は今のまま（KEEP-4）
    expect(parseTrail('?period=7d&reason=lcWidened')).toEqual({ kind: 'reason', id: 'lcWidened' });
    expect(parseTrail('?period=7d&tier=off')).toEqual({ kind: 'off' });
  });

  it('題はまとまりの名前・行は 6 行（決済の新しい順）・要約は行と同じ値・銘柄の名前は取引の銘柄のまま（KEEP-3）', () => {
    const m = trail(filter);
    expect(m.title).toBe('架空指数X · EUR');
    expect(m.rows.map((r) => [r.id, r.instrumentName])).toEqual([
      ['t6', '架空指数X'],
      ['t5', '架空指数X'],
      ['t4', '架空指数X'],
      ['t3', 'X40'],
      ['t2', 'X40'],
      ['t1', 'X40'],
    ]);
    expect(m.summary).toBe('6 件 · 100%（6 / 6）· 崩れなし ±0.0R');
    expect(m.summaryParts).toEqual([
      '6 件',
      '計画どおり率 100%（6 / 6）',
      '規律コスト 崩れなし ±0.0R',
    ]);
    // 同じまとまりのほかの銘柄の ID でも同じ行
    expect(trail({ kind: 'instrument', id: 'ixidx' }).rows).toHaveLength(6);
  });

  it('一覧に無い銘柄の行・当たらない ID・0 件', () => {
    const gone = trail({ kind: 'instrument', id: UNKNOWN_INSTRUMENT_TRAIL }, [
      ...E2,
      tr('t9', 'gone', 6, -1),
    ]);
    expect([gone.title, gone.rows.map((r) => r.id)]).toEqual([UNKNOWN_INSTRUMENT, ['t9']]);
    // 一覧に無い銘柄の取引が 0 件の期間（#141 のレビュー N3）
    expect(trail({ kind: 'instrument', id: UNKNOWN_INSTRUMENT_TRAIL }).emptyText).toBe(
      UNKNOWN_INSTRUMENT_NONE,
    );
    expect(UNKNOWN_INSTRUMENT_NONE).toBe('この期間に銘柄が見つからない取引はありません');
    const unknownId = trail({ kind: 'instrument', id: 'nothere' });
    expect([unknownId.title, unknownId.emptyText]).toEqual([
      REVIEW_TRADES_NAME,
      REVIEW_TRADES_NONE,
    ]);
    const none = trail({ kind: 'instrument', id: 'iyusd' });
    expect(none.emptyText).toBe('この期間に「架空指数Y · USD」の取引はありません');
    // 銘柄の一覧が読めていない間の題は「期間の取引」
    expect(trailTitle(filter)).toBe(REVIEW_TRADES_NAME);
    expect(trailTitle(filter, LIST)).toBe('架空指数X · EUR');
  });

  it('戻る先は銘柄の切り口の振り返り（直接開いたときの組み直しも）', () => {
    expect(whyOfTrail(filter)).toBe('instrument');
    expect(bootStack(href, { dev: false })).toEqual([
      '/',
      '/review?period=7d&why=instrument',
      href,
    ]);
  });
});

describe('AC-6: AI に聞くの道具', () => {
  const WEEK = { period: '7d' } as const;
  const RANGE = rangeOf(WEEK, REVIEW_NOW) ?? { from: 0, to: 1 };
  const DATA = { trades: E2, truncated: false };
  const ENV = { instruments: LIST, hidden: new Set<string>() };

  it('review_period に銘柄のまとまりの行（件数の多い順・率は 5 件から）', () => {
    const v = reviewPeriodResult(WEEK, RANGE, DATA, ENV);
    expect(v.by_instrument).toEqual([
      { name: '架空指数X · EUR', trade_count: 6, plan_rate_pct: 100, discipline_cost_r: 0 },
      { name: '架空指数Y · JPY', trade_count: 2, plan_rate_pct: null, discipline_cost_r: -0.5 },
    ]);
    expect(v.rows_truncated).toBe(false);
  });

  it('#8: find_trades の銘柄「架空指数X」は X40 の取引も当たる（6 件）。ほかのまとまりは当たらない', () => {
    const v = findTradesResult({ ...WEEK, instrument: '架空指数X', limit: 20 }, RANGE, DATA, ENV);
    expect(v.match_count).toBe(6);
    expect(new Set(v.trades.map((t) => t.instrument))).toEqual(new Set(['X40', '架空指数X']));
    // 名前の一部（X40）でも同じまとまりの 架空指数X が当たる
    expect(findTradesResult({ ...WEEK, instrument: 'x40' }, RANGE, DATA, ENV).match_count).toBe(6);
    expect(findTradesResult({ ...WEEK, instrument: 'Y225' }, RANGE, DATA, ENV).match_count).toBe(2);
    // 通貨のコード・まとまりの名前の区切りだけでは当たらない（まとまりの名前には当てない。#141 のレビュー B1）
    for (const q of ['EUR', 'JPY', '·', '架空指数X · EUR']) {
      expect(findTradesResult({ ...WEEK, instrument: q }, RANGE, DATA, ENV).match_count, q).toBe(0);
    }
  });
});
