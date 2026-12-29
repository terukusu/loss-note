// 先物・オプションの取引を日経225 の値で描いた当時のチャート（#443・設計書 C137）: 見出し・「i」・価格を重ねない取引。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import {
  barsSourceBody,
  barsSubLine,
  barsViewOf,
  type Derivative,
  derivativeOf,
  parseBarsResponse,
  parseBarsSummary,
  storedFacts,
} from '../../ui/src/lib/bars-chart';
import { chartMarkOf, listMarkOf } from '../../ui/src/lib/chart-mark';
import {
  answeredPlain,
  at,
  BARS_DOC,
  optionAnswered,
  optionPending,
} from './helpers/bars-examples';

const HL = { symbol: 'xyz:JP225', source: 'Hyperliquid' };
const DUKA = { symbol: 'JPNIDXJPY', source: 'Dukascopy' };

const formOf = (t: StoredTrade, productForm: string): StoredTrade =>
  ({
    ...t,
    snapshot: { ...t.snapshot, instrument: { ...t.snapshot.instrument, productForm } },
  }) as StoredTrade;

function chart(t: StoredTrade, doc: object = { ...BARS_DOC, ...HL }) {
  const data = parseBarsResponse(doc);
  if (!data) throw new Error('足の形');
  const v = barsViewOf(
    parseBarsSummary(t),
    { phase: 'ready', id: t.id, data },
    storedFacts(t),
    derivativeOf(t),
  );
  if (v?.kind !== 'chart') throw new Error('描けない');
  return v;
}

describe('取引の種類（derivativeOf）', () => {
  const plain = answeredPlain('a');
  it('先物・足つき・足なしのオプション・現物を見分ける', () => {
    expect(derivativeOf(null)).toBeNull();
    expect(derivativeOf(formOf(plain, 'spotCfd'))).toBeNull();
    expect(derivativeOf(formOf(plain, 'future'))).toBe('future');
    expect(derivativeOf(formOf(plain, 'option'))).toBe('premium');
    expect(derivativeOf(optionAnswered('b'))).toBe('option');
    const month = { ...plain, record: { ...plain.record, contractMonth: '2027-03' } };
    expect(derivativeOf(formOf(month as StoredTrade, 'spotCfd'))).toBe('future');
  });
});

describe('見出しと「i」', () => {
  it('先物・オプションは「日経225 の値」。現物・手元の道具の足・ほかの記号は今のまま', () => {
    for (const d of ['future', 'option', 'premium'] as const) {
      expect(barsSubLine('4h', HL, d)).toEqual(['4 時間足', '日経225 の値']);
      expect(barsSubLine('4h', DUKA, d)).toEqual(['4 時間足', '日経225 の値']);
    }
    expect(barsSubLine('4h', HL, null)).toEqual(['4 時間足', 'Hyperliquid']);
    expect(barsSubLine('4h', { symbol: 'xyz:EXAMPLE', source: 'Hyperliquid' }, 'future')).toEqual([
      '4 時間足',
      'Hyperliquid',
    ]);
    expect(barsSubLine('5m', { symbol: 'EXAMPLE:IDX1!', source: 'TradingView' }, 'future')).toEqual(
      ['5 分足', 'EXAMPLE:IDX1!', 'TradingView'],
    );
  });

  it('「i」は取引そのものの値ではないことを先に言い、出どころと記号も言う', () => {
    const body = (d: Derivative | null) => barsSourceBody(DUKA, d) ?? '';
    expect(body('future')).toMatch(/^日経225 の値で、取引した先物そのものの値ではない/);
    expect(body('option')).toMatch(/^日経225 の値で、オプションの価格ではありません。原資産の価格/);
    expect(body('premium')).toMatch(
      /^日経225 の値で、オプションの価格ではありません。記録した価格/,
    );
    for (const d of ['future', 'option', 'premium'] as const) {
      expect(body(d)).toContain('Dukascopy');
      expect(body(d)).toContain('JPNIDXJPY');
    }
    expect(body(null)).not.toContain('日経225');
  });
});

describe('重ねるもの', () => {
  it('E1 先物: イン・決済の価格と LC の線を重ねる', () => {
    const v = chart(formOf(answeredPlain('f'), 'future'));
    expect(v.facts).toMatchObject({ entries: [{ price: 100.6 }], exit: { price: 100.3 }, lc: 100 });
    expect(v.timesOnly).toBeUndefined();
  });

  it('E4 足つきで原資産の価格あり: その価格に印', () => {
    const v = chart(optionAnswered('o'));
    expect(v.facts.entries[0]?.price).toBe(100.4);
    expect(v.model.exit?.price).toBe(100.3);
    expect(v.timesOnly).toBeUndefined();
  });

  it('E5 原資産の価格の無い振り返り待ち: 時刻だけ', () => {
    const v = chart(optionPending('p'));
    expect(v.model.entries).toHaveLength(1);
    expect(v.model.entries[0]?.price).toBeUndefined();
    expect(v.model.exit?.price).toBeUndefined();
  });

  it('E6 足を持たないオプション: 価格（プレミアム）と LC を落とし、時刻だけ。値幅も変えない', () => {
    const t = formOf(
      answeredPlain('q', { lc: 3, entries: [{ price: 5, quantity: 1, time: at(9, 12) }] }),
      'option',
    );
    const v = chart(t);
    expect(v.timesOnly).toBe(true);
    expect(v.facts).toEqual({
      entries: [{ time: at(9, 12) }],
      exit: { time: at(9, 22) },
      side: 'L',
      option: false,
      lc: null,
    });
    expect(v.model.entries[0]?.price).toBeUndefined();
    // 手元の道具が価格を照らして付けた足には、今までどおり重ねる
    expect(chart(t, BARS_DOC).timesOnly).toBeUndefined();
    expect(chart(t, BARS_DOC).facts.lc).toBe(3);
  });
});

describe('古い「作れない」の印（E10）', () => {
  const { bars: _b, ...base } = optionPending('m');
  const old = (reason: string, over: object = {}) =>
    ({
      ...base,
      barsRequest: { requestedAt: 1, tried: { reason, at: 2 } },
      ...over,
    }) as StoredTrade;
  it('いま作れる取引（chartNow）は一覧の印を出さない。価格が合わない印は変わらない', () => {
    expect(listMarkOf(old('noSymbol'), false)).toBe('cannot');
    expect(listMarkOf(old('noSymbol', { chartNow: true }), false)).toBeNull();
    expect(listMarkOf(old('noBars', { chartNow: true }), false)).toBeNull();
    expect(chartMarkOf(old('noSymbol', { chartNow: true }))).toBeNull();
    expect(listMarkOf(old('priceMismatch', { chartNow: true }), false)).toBe('mismatch');
  });
});
