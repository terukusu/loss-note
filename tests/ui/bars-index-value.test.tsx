// 先物・オプションの取引を日経225 の値で描いた当時のチャート（#443・設計書 C137）: 見出し・「i」・価格を重ねない取引。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import {
  BARS_UI_START,
  type BarsBands,
  barsLook,
  barsReadout,
  barsSourceBody,
  barsStep,
  barsViewOf,
  type Derivative,
  derivativeOf,
  markPricesIn,
  parseBarsResponse,
  parseBarsSummary,
  priceScale,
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

/** 日経225 の IV の足（#484・C148。% の値） */
const IV = { symbol: 'N225-IV30', source: 'BigQuery' };
/** 手元の道具が付けた日経225 の先物の足（銘柄を後から日経平均VI に直した取引に残る） */
const NK_MINI = { symbol: 'OSE:NK225MH2027', source: 'TradingView' };

/** 日経平均VI の先物（API の印つき。#469・C143）。L・イン 24.5・決済 26・LC 23 */
function viTrade(id: string, exitTime = at(9, 22)): StoredTrade {
  const t = answeredPlain(id, {
    lc: 23,
    entries: [{ price: 24.5, quantity: 1, time: at(9, 12) }],
  });
  const record = { ...t.record, exit: { ...t.record.exit, price: 26, time: exitTime } };
  return {
    ...formOf({ ...t, record } as StoredTrade, 'future'),
    chartProxy: 'nikkeivi',
  };
}

describe('日経平均VI の先物（#469・C143）', () => {
  it('印のある先物だけ vi。印の無い先物・オプションは今までどおり', () => {
    expect(derivativeOf(viTrade('v'))).toBe('vi');
    const { chartProxy: _p, ...own } = viTrade('v');
    expect(derivativeOf(own)).toBe('future');
  });

  it('E1 時刻の縦線だけ: 価格・LC を落とし、値幅も変えない', () => {
    for (const src of [HL, DUKA, NK_MINI]) {
      const v = chart(viTrade('v'), { ...BARS_DOC, ...src });
      expect(v.timesOnly).toBe(true);
      expect(v.model.entries).toHaveLength(1);
      expect(v.model.entries[0]?.price).toBeUndefined();
      expect(v.model.exit).not.toBeNull();
      expect(v.model.exit?.price).toBeUndefined();
      expect(v.model.lc).toBeNull();
      expect(v.farPrice).toBeUndefined();
      expect(markPricesIn(v.model, { from: 0, to: v.data.bars.length - 1 })).toEqual([]);
    }
  });

  it('答え・編集の画面でも見るだけ・帯なし（読み込み中も）。足を押しても LC に入れない', () => {
    const v = chart(viTrade('v'));
    const mini = chart(viTrade('v'), { ...BARS_DOC, ...NK_MINI });
    const bands: BarsBands = { items: [], tier: 'good' as BarsBands['tier'] };
    for (const x of [v, mini, { kind: 'loading', frame: '4 時間足' } as const])
      expect(barsLook(x, 'vi', true, bands)).toEqual({ mode: 'view', bands: null });
    const r = barsStep(BARS_UI_START, { type: 'pick', index: 0 }, v, { pick: false });
    expect(r.action).toBeNull();
    expect(r.ui.announce).not.toContain('LC');
  });

  it('「i」は日経225 の値動きで、日経平均VI の値ではないことから始める', () => {
    expect(barsSourceBody(HL, 'vi')).toMatch(
      /^日経225 の値動きで、日経平均VI の値ではありません。日経平均VI は、日経平均が下がると上がりやすい指数です。/,
    );
    expect(barsSourceBody(NK_MINI, 'vi')).toMatch(
      /^日経225 の値動きで、日経平均VI の値ではありません。/,
    );
    expect(barsSourceBody(NK_MINI, 'future')).toMatch(/^TradingView のデータで描いています。/);
  });

  it('銘柄の名前を変えて印が消えても、価格が離れていれば時刻だけ・LC に入れる操作なし', () => {
    const { chartProxy: _p, ...t } = viTrade('v');
    const v = chart(t);
    expect(v.farPrice).toBe('記録した価格が日経225 の値と離れています');
    expect(markPricesIn(v.model, { from: 0, to: v.data.bars.length - 1 })).toEqual([]);
    expect(v.model.lc).toBeNull();
    expect(barsLook(v, 'future', true, null)).toEqual({ mode: 'view', bands: null });
  });

  it('決済の時刻に足が無ければ、直前の足に線を引く', () => {
    expect(chart(viTrade('v', at(18, 0))).model.exit).toEqual({ index: BARS_DOC.bars.length - 1 });
  });
});

describe('日経平均VI の先物を日経225 の IV の足で描く（#484・C148）', () => {
  const iv = (t = viTrade('v')): StoredTrade => ({ ...t, chartProxy: 'nikkeiviIv' });

  it('時刻の縦線だけ・見るだけ・帯なしは日経225 の足のときと同じ', () => {
    expect(derivativeOf(iv())).toBe('iv');
    const v = chart(iv(), { ...BARS_DOC, ...IV });
    expect(v.derivative).toBe('iv');
    expect(v.timesOnly).toBe(true);
    expect(v.model.entries[0]?.price).toBeUndefined();
    expect(v.model.exit).not.toBeNull();
    expect(v.model.exit?.price).toBeUndefined();
    expect(v.model.lc).toBeNull();
    const bands: BarsBands = { items: [], tier: 'good' as BarsBands['tier'] };
    for (const x of [v, { kind: 'loading', frame: '4 時間足' } as const])
      expect(barsLook(x, 'iv', true, bands)).toEqual({ mode: 'view', bands: null });
    // 決済の時刻に足が無ければ、直前の足に線を引く
    expect(chart(iv(viTrade('v', at(18, 0))), { ...BARS_DOC, ...IV }).model.exit).toEqual({
      index: BARS_DOC.bars.length - 1,
    });
  });

  it('値は % と分かる: 読み出し・読み上げ。日経225 の足には付けない', () => {
    const bar = { time: at(9, 0), open: 20.1, high: 21.25, low: 19.8, close: 20.6 };
    const texts = (w: number, u: string) =>
      barsReadout(bar, '09:00', 'low', w, u).map((x) => x.text);
    expect(texts(360, '%')).toEqual(['09:00', '高 21.25%', '安 19.8%']);
    expect(texts(800, '%')).toEqual(['09:00 O 20.1%', 'H 21.25%', 'L 19.8%', 'C 20.6%']);
    const say = (doc: object, t: StoredTrade) =>
      barsStep(BARS_UI_START, { type: 'pick', index: 0 }, chart(t, { ...BARS_DOC, ...doc }), {
        pick: false,
      }).ui.announce;
    expect(say(IV, iv())).toMatch(/高値 [\d.]+% · 安値 [\d.]+%$/);
    expect(say(HL, viTrade('v'))).not.toContain('%');
  });

  it('「i」は何の値か・水準の違い・向きから始め、次の段落でイン・決済の線と出どころ', () => {
    const body = barsSourceBody(IV, 'iv');
    const [first, second, third] = body.split('\n');
    expect(first).toBe(
      '日経225 のオプションの価格から計算した IV（残り 30 日・年率 %）の推移です。日経平均VI の先物の値段とは水準が少し違いますが、上がり下がりの向きは近いです。',
    );
    expect(second).toBe('記録した価格とは比べられないので、イン・決済の時刻だけを線で示します。');
    expect(third).toBe(
      'BigQuery の表に保存した値で描いています。記録した損益と判定には使いません。データの記号は N225-IV30 です。',
    );
  });

  it('銘柄を直して印が替わった取引でも、足が IV なら IV として描く', () => {
    const { chartProxy: _p, ...t } = viTrade('v');
    for (const x of [t as StoredTrade, viTrade('v')]) {
      const v = chart(x, { ...BARS_DOC, ...IV });
      expect(v.derivative).toBe('iv');
      expect(v.timesOnly).toBe(true);
    }
  });
});

describe('値の出どころの「i」', () => {
  it('「i」は取引そのものの値ではないことを先に言い、出どころと記号も言う', () => {
    const body = (d: Derivative | null) => barsSourceBody(DUKA, d);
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
    // 手元の道具の足・ほかの記号は、指数の値だと言わない
    for (const x of [
      { symbol: 'xyz:EXAMPLE', source: 'Hyperliquid' },
      { symbol: 'EXAMPLE:IDX1!', source: 'TradingView' },
    ])
      expect(barsSourceBody(x, 'future')).not.toContain('日経225');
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

describe('原資産の価格が日経225 の値と離れている取引（レビュー 3）', () => {
  /** 足つきのオプションのイン・決済（原資産）と LC を替える */
  const legs = (entry: number, exit: number, lc?: number) => {
    const t = optionAnswered('far');
    const { riskPlan: _r, ...rest } = t.record as unknown as Record<string, unknown>;
    return {
      ...t,
      record: {
        ...rest,
        ...(lc === undefined ? {} : { lc }),
        entries: t.record.entries.map((e) => ({ ...e, price: entry })),
        exit: { ...t.record.exit, price: exit },
      },
    } as unknown as StoredTrade;
  };
  const heightOf = (v: ReturnType<typeof chart>) => {
    const range = { from: 0, to: v.data.bars.length - 1 };
    const s = priceScale(v.data.bars, range, markPricesIn(v.model, range));
    return s.max - s.min;
  };
  const bare = heightOf(chart(optionPending('bare')));

  it('桁違いの価格は値幅に入れず、足をつぶさない。時刻の縦線と 1 行を出す', () => {
    for (const [e, x] of [
      [10, 100.3],
      [1000, 100.3],
      [100.4, 10],
      [5, 3],
    ] as const) {
      const v = chart(legs(e, x));
      expect(v.farPrice).toBe('記録した原資産の価格が日経225 の値と離れています');
      expect(heightOf(v)).toBeLessThanOrEqual(bare * 1.05);
      expect(v.model.entries).toHaveLength(1);
      expect(v.model.exit).not.toBeNull();
    }
    expect(chart(legs(100.4, 10)).model.entries[0]?.price).toBe(100.4);
    expect(chart(legs(100.4, 10)).model.exit?.price).toBeUndefined();
  });

  it('境は 5%。近い価格は今までどおり描く', () => {
    // エントリーの足（09:10）は高値 100.9・終値 100.7 → 100.9 + 5.035 まで
    expect(chart(legs(105.9, 100.3)).farPrice).toBeUndefined();
    expect(chart(legs(106, 100.3)).farPrice).toBeDefined();
  });

  it('LC は離れているときだけ落とす（足を押して入れた LC は残る）', () => {
    expect(chart(legs(1000, 1003, 995)).model.lc).toBeNull();
    expect(chart(legs(1000, 1003, 100)).model.lc).toBe(100);
  });

  it('先物・手元の道具の足では働かない', () => {
    expect(chart(legs(1000, 1003), BARS_DOC).farPrice).toBeUndefined();
    const f = formOf(answeredPlain('f2'), 'future');
    expect(chart(f).farPrice).toBeUndefined();
  });
});

describe('決済の時刻に足が無いオプション（レビュー 2）', () => {
  const at0 = (t: StoredTrade, time: number) =>
    ({ ...t, record: { ...t.record, exit: { ...t.record.exit, time } } }) as StoredTrade;
  const rows = BARS_DOC.bars.length;
  it('直前の足に印を付ける（足の間・最後の足の後）', () => {
    const gap = {
      ...BARS_DOC,
      ...HL,
      bars: BARS_DOC.bars.filter((b) => b.time !== at(9, 20)),
    };
    expect(chart(optionPending('g'), gap).model.exit?.index).toBe(3);
    for (const t of [optionPending('n'), optionAnswered('o')]) {
      expect(chart(at0(t, at(18, 0))).model.exit?.index).toBe(rows - 1);
      // 足の範囲から遠い決済は、最後の足に付けない
      expect(chart(at0(t, at(18, 0) + 10 * 86_400_000)).model.exit).toBeNull();
    }
    const future = formOf(answeredPlain('f3'), 'future');
    expect(chart(at0(future, at(18, 0))).model.exit).toBeNull();
  });
});

describe('画面の形（barsLook。レビュー 8）', () => {
  const bands: BarsBands = { items: [], tier: 'good' as BarsBands['tier'] };
  const loading = { kind: 'loading', frame: '4 時間足' } as const;
  it('足を持たないオプションは、LC に入れられる画面でも見るだけ・帯なし（読み込み中も）', () => {
    const v = chart(formOf(answeredPlain('q2'), 'option'));
    expect(barsLook(v, 'premium', true, bands)).toEqual({ mode: 'view', bands: null });
    expect(barsLook(loading, 'premium', true, bands)).toEqual({ mode: 'view', bands: null });
  });
  it('先物・足つきは押せて帯あり。詳細は見るだけ。価格の離れた取引は押せて帯なし', () => {
    const v = chart(optionAnswered('o2'));
    expect(barsLook(v, 'option', true, bands)).toEqual({ mode: 'pick', bands });
    expect(barsLook(v, 'option', false, bands)).toEqual({ mode: 'view', bands });
    expect(barsLook(loading, 'future', true, bands)).toEqual({ mode: 'pick', bands });
    const far = { ...v, farPrice: 'x' };
    expect(barsLook(far, 'option', true, bands)).toEqual({ mode: 'pick', bands: null });
  });
});

describe('LC に入るのは日経225 の値だと言う（レビュー 1）', () => {
  it('「i」は押せる画面だけ・足を選んだ文に「（日経225 の値）」', () => {
    expect(barsSourceBody(HL, 'future', true)).toContain('LC に入る値も日経225 の値です');
    expect(barsSourceBody(HL, 'option', true)).toContain('取引した価格に合わせて直せます');
    expect(barsSourceBody(HL, 'future')).not.toContain('LC に入る');
    expect(barsSourceBody(HL, null, true)).not.toContain('LC に入る');
    const v = chart(formOf(answeredPlain('f4'), 'future'));
    const enter = { type: 'key', key: 'Enter' } as const;
    const first = { selected: 0, announce: '' };
    const r = barsStep(first, enter, v);
    expect(r.ui.announce).toMatch(/の安値 99\.8（日経225 の値）を LC に入れました$/);
    expect(r.action).toMatchObject({ field: 'lc', value: '99.8' });
    const cfd = chart(answeredPlain('c4'));
    expect(barsStep(first, enter, cfd).ui.announce).toMatch(/の足の安値 99\.8 を LC に入れました$/);
  });
});
