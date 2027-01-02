// 足ごとのプレミアムの推移の見せ方（#464 の R4〜R6・設計書 C142）。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { OptionQuotes } from '../../core/option-open-pnl';
import type { StoredTrade } from '../../core/record';
import { OpenPnlRow } from '../../ui/src/components/OpenPnl';
import { PremiumChartView } from '../../ui/src/components/PremiumChart';
import {
  type OpenPnlView,
  openPnlFromQuotes,
  openPnlReasonText,
  openPnlStart,
  premiumOf,
} from '../../ui/src/lib/open-pnl-view';
import { legRows } from '../../ui/src/lib/option-view';
import {
  nearestHour,
  type PremiumView,
  premiumHeight,
  premiumPlot,
  premiumRows,
  stepHour,
} from '../../ui/src/lib/premium-view';
import { optionAnswered, optionPending } from './helpers/bars-examples';
import { all, cls, type El, expand, hasClass, text } from './helpers/bars-tree';

const H = 3_600_000;
const M = 60_000;
/** 2027-01-04（月）日本時間 9 時 */
const T0 = Date.UTC(2027, 0, 4);
const IN = T0 + 10 * M;
const OUT = T0 + 4 * H + 30 * M;

interface Spec {
  readonly strike: number;
  readonly side: 'buy' | 'sell';
  readonly in: readonly [number, number];
  readonly out: readonly [number, number];
  readonly type?: 'P' | 'C';
  readonly month?: string;
  readonly expired?: boolean;
  readonly quantity?: number;
}
const P37: Spec = { strike: 37_000, side: 'buy', in: [260, IN], out: [210, OUT] };
const P36: Spec = { strike: 36_000, side: 'sell', in: [130, IN], out: [100, OUT] };

function trade(
  specs: readonly Spec[] = [P37, P36],
  over: Record<string, unknown> = {},
  base: StoredTrade = optionAnswered('p1'),
): StoredTrade {
  const {
    riskPlan: _r,
    statementPnlYen: _s,
    ...record
  } = base.record as unknown as Record<string, unknown>;
  return {
    ...base,
    optionPrices: true,
    record: {
      ...record,
      fees: [],
      lcLossPlanYen: 50_000,
      legs: specs.map((s, i) => ({
        id: `l${i + 1}`,
        optionType: s.type ?? 'P',
        contractMonth: s.month ?? '2027-01',
        strike: s.strike,
        side: s.side,
        quantity: s.quantity ?? 1,
        entry: { price: s.in[0], time: s.in[1] },
        exit: { price: s.out[0], time: s.out[1], kind: s.expired ? 'expired' : 'closed' },
      })),
    },
    ...over,
  } as unknown as StoredTrade;
}

const quotesOf = (mids: readonly (readonly (number | null | undefined)[])[]): OptionQuotes => {
  const times = [0, 1, 2, 3].map((k) => T0 + (k + 1) * H - M);
  return {
    times,
    legs: mids.map((m, i) => ({
      id: `l${i + 1}`,
      points: m.flatMap((mid, k) => (mid === undefined ? [] : [{ time: times[k] as number, mid }])),
    })),
  };
};
const GOOD = quotesOf([
  [200, 220, 180, 205],
  [100, undefined, 100, 98],
]);
type Start = Parameters<typeof openPnlFromQuotes>[0];
const viewOf = (t: StoredTrade, q: Parameters<typeof openPnlFromQuotes>[1] = GOOD) =>
  openPnlFromQuotes(openPnlStart(t, true) as Start, q);
const premium = (t: StoredTrade, q?: OptionQuotes) => premiumOf(viewOf(t, q)) as PremiumView;
const draw = (v: PremiumView, picked: number | null = null, on: object = {}) =>
  expand(
    PremiumChartView({
      view: v,
      id: 'x',
      entry: IN,
      exit: OUT,
      picked,
      hover: null,
      ...on,
    }),
  );
const rowTexts = (v: PremiumView, i: number | null = null) =>
  premiumRows(v, i).map((r) => `${r.name} ${r.value}`);

describe('行（凡例）', () => {
  it('ふだんは建てた価格 → 決済の価格。選ぶとその時刻の値（E2）', () => {
    const v = premium(trade());
    expect(rowTexts(v)).toEqual(['買い 1 · P 37,000 260 → 210', '売り 1 · P 36,000 130 → 100']);
    expect(rowTexts(v, 1)).toEqual(['買い 1 · P 37,000 220', '売り 1 · P 36,000 気配なし']);
  });

  it('先に決済した足は「決済済み」、まだ建てていない足は「未約定」（E3）', () => {
    const early = premium(trade([P37, { ...P36, out: [90, T0 + 2.5 * H] }]));
    expect(rowTexts(early, 3)[1]).toBe('売り 1 · P 36,000 決済済み');
    const late = premium(trade([P37, { ...P36, in: [130, T0 + 2.5 * H] }]));
    expect(rowTexts(late, 0)[1]).toBe('売り 1 · P 36,000 未約定');
  });

  it('気配の 1 つも無い足は「気配なし」（E8）', () => {
    expect(rowTexts(premium(trade(), quotesOf([[200, 220, 180, 205], []])))[1]).toBe(
      '売り 1 · P 36,000 気配なし',
    );
  });

  it('同じ契約はまとめる。約定の違いは「/」で（E6）', () => {
    const v = premium(trade([P36, { ...P36, in: [150, T0 + 80 * M] }]));
    expect(rowTexts(v)).toEqual(['売り 2 · P 36,000 130 / 150 → 100']);
  });

  it('値が 3 種類以上なら、枚数で重みをつけた平均。1 つずつの値は足の表にある（はみ出さない）', () => {
    const entries = [130, 150, 142, 160, 155];
    const t = trade(
      entries.map((price, i) => ({
        ...P36,
        in: [price, IN] as const,
        out: [100 - 5 * i, OUT] as const,
        quantity: i === 0 ? 2 : 1,
      })),
    );
    // (130×2 + 150 + 142 + 160 + 155) / 6 = 144.5、(100×2 + 95 + 90 + 85 + 80) / 6 = 91.67
    expect(rowTexts(premium(t))).toEqual(['売り 6 · P 36,000 平均 144.5 → 91.7']);
    expect(legRows(t).map((r) => r.prices)).toEqual(
      entries.map((price, i) => `${price} → ${100 - 5 * i}`),
    );
  });

  it('満期で消えた足は「260 → 0 満期で消滅」（E7）。一部だけなら付けない', () => {
    const sq = Date.UTC(2027, 0, 8);
    const gone: Spec = { ...P37, out: [0, sq], expired: true };
    const wait = (specs: readonly Spec[]) =>
      premiumOf(openPnlStart(trade(specs), true) as OpenPnlView) as PremiumView;
    expect(rowTexts(wait([gone]))).toEqual(['買い 1 · P 37,000 260 → 0 満期で消滅']);
    expect(rowTexts(wait([gone, P37]))).toEqual(['買い 2 · P 37,000 260 → 0 / 210']);
  });

  it('決済してから建て直すまでの時刻は「建玉なし」', () => {
    const v = premium(
      trade([
        { ...P37, out: [210, T0 + 90 * M] },
        { ...P37, in: [200, T0 + 190 * M] },
      ]),
    );
    expect(rowTexts(v, 1)).toEqual(['買い 2 · P 37,000 建玉なし']);
  });

  it('限月が 2 つなら、行にも札にも付ける（E10）', () => {
    const v = premium(trade([P37, { ...P37, month: '2027-02' }]));
    expect(premiumRows(v, null).map((r) => r.name)).toEqual([
      '買い 1 · P 37,000 1月',
      '買い 1 · P 37,000 2月',
    ]);
    expect(premiumPlot(v.lines, v.chart as never).tags.map((t) => t.text)).toEqual(
      expect.arrayContaining(['P 37,000 1月', 'P 37,000 2月']),
    );
  });
});

describe('図', () => {
  it('買いは実線・売りは破線。凡例の見本も同じ（AC-4）', () => {
    const tree = draw(premium(trade()));
    const lines = all(tree, (e) => e.props['data-premium-line'] !== undefined);
    expect(lines.map((e) => cls(e).includes('prem__line--sell'))).toEqual([false, true]);
    const swatches = all(tree, hasClass('prem__swatch'));
    expect(swatches.map((s) => all(s.children, hasClass('prem__line--sell')).length)).toEqual([
      0, 1,
    ]);
  });

  it('切れ目: 1 点だけの所は点、続きは別の線', () => {
    const tree = draw(premium(trade()));
    const sell = all(tree, (e) => String(e.props['data-premium-line']).endsWith('sell'))[0] as El;
    expect(String(sell.props.d).match(/M/g)).toHaveLength(1);
    expect(all(tree, hasClass('prem__dot'))).toHaveLength(1);
    expect(all(tree, (e) => e.props['data-premium-mark'] !== undefined)).toHaveLength(4);
  });

  it('縦軸は全部の足で 1 つ。0 が近ければ 0 から、遠ければ値の範囲', () => {
    const near = premium(trade());
    const p = premiumPlot(near.lines, near.chart as never);
    expect(p.ticks[0]).toBe(0);
    expect(p.y(260)).toBeLessThan(p.y(98));
    const far = premium(
      trade([{ ...P37, in: [900, IN], out: [880, OUT] }]),
      quotesOf([[890, 910, 905, 885]]),
    );
    expect(premiumPlot(far.lines, far.chart as never).ticks[0]).toBeGreaterThan(800);
  });

  it('高さは読む前と同じ。1〜2 本は低い。札は 10 本でも重ならず図の中', () => {
    const wait = premiumOf(openPnlStart(trade(), true) as OpenPnlView) as PremiumView;
    expect(wait.chart).toBeNull();
    const h = (tree: ReturnType<typeof draw>) =>
      all(tree, hasClass('prem__tags')).map((e) => e.props.height);
    expect(h(draw(wait))).toEqual(h(draw(premium(trade()))));
    expect(all(draw(wait), hasClass('prem__row'))).toHaveLength(2);
    const ten = Array.from({ length: 10 }, (_, i): Spec => ({ ...P36, strike: 36_000 - 500 * i }));
    const v = premium(trade(ten), quotesOf(ten.map(() => [100, 100, 100, 100])));
    expect(premiumHeight(premium(trade()).lines)).toBeLessThan(premiumHeight(v.lines));
    const plot = premiumPlot(v.lines, v.chart as never);
    const ys = plot.tags.map((t) => t.y).sort((a, b) => a - b);
    expect(ys).toHaveLength(10);
    for (let i = 1; i < 10; i++)
      expect((ys[i] as number) - (ys[i - 1] as number)).toBeGreaterThanOrEqual(16);
    expect((ys[0] as number) >= 7 && (ys[9] as number) <= plot.height - 7).toBe(true);
  });
});

describe('選ぶ（AC-3）', () => {
  const v = premium(trade());
  const surface = (tree: ReturnType<typeof draw>) => all(tree, hasClass('prem__surface'))[0] as El;

  it('押した所にいちばん近い時刻。もう一度押すと戻る', () => {
    const got: unknown[] = [];
    const press = (picked: number | null) =>
      (
        surface(draw(v, picked, { hover: 0, onPick: (i: unknown) => got.push(i) })).props
          .onClick as (e: unknown) => void
      )({
        clientX: 110,
        currentTarget: { getBoundingClientRect: () => ({ left: 10, width: 200 }) },
      });
    press(null);
    const i = got[0] as number;
    expect(i).toBe(nearestHour(v.chart as never, 0.5));
    press(i);
    expect(got[1]).toBeNull();
    // 指で軽く押しても（指している所が無い）選ばない（C164）
    (
      surface(draw(v, null, { onPick: (i: unknown) => got.push(i) })).props.onClick as (
        e: unknown,
      ) => void
    )({});
    expect(got).toHaveLength(2);
  });

  it('← → で動き、端で止まる。ほかのキーは使わない', () => {
    const c = v.chart as never;
    expect([stepHour(c, null, 'ArrowRight'), stepHour(c, null, 'ArrowLeft')]).toEqual([0, 3]);
    expect([stepHour(c, 3, 'ArrowRight'), stepHour(c, 0, 'ArrowLeft')]).toEqual([3, 0]);
    expect(stepHour(c, 1, 'Enter')).toBeUndefined();
  });

  it('選んだ時刻の値を、行と同じ文で読み上げる', () => {
    const status = all(draw(v, 1), (e) => e.props.role === 'status')[0] as El;
    expect(text(status)).toMatch(/:59、買い 1 · P 37,000 220、売り 1 · P 36,000 気配なし$/);
    expect(text(all(draw(v), (e) => e.props.role === 'status')[0] as El)).toBe('');
  });
});

describe('出せないとき（AC-5）', () => {
  const row = (view: OpenPnlView) => expand(OpenPnlRow({ view, id: 'r' }));
  const count = (s: string, w: string) => s.split(w).length - 1;
  const BOTH = '保有中の含み損益・プレミアムの推移';

  it.each([
    ['取得元なし', openPnlStart({ ...trade(), optionPrices: 'noSource' }, true), 'noSource'],
    ['対象外', openPnlStart({ ...trade(), optionPrices: 'notTarget' }, true), 'notTarget'],
    ['1 日の上限', viewOf(trade(), 'budget'), 'budget'],
    ['読めなかった', viewOf(trade(), 'pricesUnread'), 'pricesUnread'],
    ['気配が 1 つも無い', viewOf(trade(), { times: [], legs: [] }), 'noQuotes'],
  ] as const)('E9 %s: 見出し 1 つと理由 1 回だけ', (_n, view, reason) => {
    const tree = row(view as OpenPnlView);
    expect(all(tree, (e) => e.type === 'h3').map(text)).toEqual([BOTH]);
    expect(count(text(tree), openPnlReasonText(reason))).toBe(1);
    expect(all(tree, hasClass('prem'))).toHaveLength(0);
  });

  it('E8: 含み損益は計算できなくても、気配があれば図は出す', () => {
    const view = viewOf(trade(), quotesOf([[200, 220, 180, 205], []]));
    expect(view).toMatchObject({ phase: 'none', reason: 'fewQuotes' });
    const tree = row(view);
    expect(all(tree, (e) => e.type === 'h3').map(text)).toEqual([
      '保有中の含み損益',
      'オプションのプレミアムの推移',
    ]);
    expect(count(text(tree), openPnlReasonText('fewQuotes'))).toBe(1);
  });

  it('振り返り待ちにも出す。両建てのメンバー・印の無い取引には出さない', () => {
    expect(premium(trade([P37, P36], {}, optionPending('p2'))).chart).not.toBeNull();
    expect(openPnlStart(trade(), false)).toBeNull();
    expect(openPnlStart(trade([P37], { optionPrices: undefined }), true)).toBeNull();
  });
});
