// 保有中の含み損益の見せ方（#445・設計書 C138）: 値の文字・理由・「i」・段の形・段の割り付け・計算に使う時間足。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import type { Timeframe } from '../../core/trade';
import {
  BAR_MS,
  type Bar,
  type BarsData,
  barsLayout,
  fullShape,
  LEGEND_H,
  PANE_MIN,
} from '../../ui/src/lib/bars-chart';
import { createBarsController } from '../../ui/src/lib/bars-controller';
import type { FrameStates } from '../../ui/src/lib/bars-frames';
import { pnlFrames, reachesExit } from '../../ui/src/lib/open-pnl-frame';
import {
  hasPnlPane,
  type OpenPnlView,
  openPnlDone,
  openPnlInfo,
  openPnlItems,
  openPnlReasonText,
  openPnlStart,
  pnlPane,
  pnlRow,
  pnlSpeech,
  whenText,
  withPnlPane,
} from '../../ui/src/lib/open-pnl-view';
import { createRequest } from '../../ui/src/lib/request';
import { answeredPlain, BARS_DOC, optionPending, plainPending } from './helpers/bars-examples';
import { createFakeApi, type FakeFrames } from './helpers/fake-api';

const T0 = new Date(2026, 10, 10, 10, 0).getTime();
const at = (m: number) => T0 + m * 60_000;
const bar = (m: number, low: number, high: number): Bar => ({
  time: at(m),
  open: low,
  high,
  low,
  close: (low + high) / 2,
});
const E1: BarsData = {
  timeframe: '5m',
  symbol: 'EXAMPLE:IDX1!',
  bars: [
    bar(0, 99.5, 100.5),
    bar(5, 97, 101),
    bar(10, 98.5, 102),
    bar(15, 101, 104),
    bar(20, 102, 104.5),
    bar(25, 100, 103),
  ],
};
/** 例の表の E1: L・イン 100（10:02）・数量 10・LC 98・決済 103（10:22）。口座も価格も円・乗数 1 */
const of = (t: StoredTrade): StoredTrade =>
  ({
    ...t,
    snapshot: { ...t.snapshot, instrument: { ...t.snapshot.instrument, multiplier: 1 } },
    record: { ...t.record, exit: { ...t.record.exit, time: at(22), price: 103 } },
  }) as StoredTrade;
const entries = [{ price: 100, quantity: 10, time: at(2) }];
const ANSWERED = of(answeredPlain('p1', { lc: 98, entries }));
const PENDING = of(plainPending('p2', { entries }));

type Drawn = Extract<OpenPnlView, { readonly trade: unknown }>;
const viewOf = (t: StoredTrade, data: BarsData | null = E1, missed = false): Drawn => {
  const v = openPnlDone(openPnlStart(t, true), { data, missed }, null);
  if (!v || v.phase === 'blocked') throw new Error('段のある取引のはず');
  return v;
};
const itemsText = (v: Drawn) =>
  openPnlItems(v).map((i) =>
    i.value
      ? [i.name, i.value.main, i.value.money, i.value.time].filter((x) => x !== null)
      : [i.name],
  );

describe('値と理由', () => {
  it('E1: R・金額・時刻。決済の足を入れると変わる含み益は「i」で言う', () => {
    expect(itemsText(viewOf(ANSWERED))).toEqual([
      ['最大の含み損', '−1.5R', '−30円', '11/10 10:05'],
      ['最大の含み益', '+2.0R', '+40円', '11/10 10:15'],
      ['決済', '+1.5R', '+30円', '11/10 10:22'],
    ]);
    expect(whenText(at(5))).toBe('11/10 10:05');
  });

  it('E7: 振り返り待ちは金額だけ', () => {
    expect(itemsText(viewOf(PENDING))).toEqual([
      ['最大の含み損', '−30円', '11/10 10:05'],
      ['最大の含み益', '+40円', '11/10 10:15'],
      ['決済', '+30円', '11/10 10:22'],
    ]);
  });

  it('E12: 一度も下回らなければ「含み損なし」', () => {
    const up = { ...E1, bars: E1.bars.map((b) => ({ ...b, low: Math.max(b.low, 100) })) };
    expect(itemsText(viewOf(ANSWERED, up))[0]).toEqual(['最大の含み損', '含み損なし']);
    // エントリーの足では逆行していたかもしれないとき（99.5 → −0.25R）は言い切らない
    const may = { ...up, bars: up.bars.map((b, i) => (i === 0 ? { ...b, low: 99.5 } : b)) };
    expect(itemsText(viewOf(ANSWERED, may))[0]).toEqual(['最大の含み損', '確かな含み損なし']);
    // 段の名前の行は「±0.0R」と出さない（小さいと読める）
    expect(pnlRow(viewOf(ANSWERED, may) as Drawn, null, null, 320)).toMatch(/^最大 – \/ /);
  });

  it('計算できない理由。記録だけで分かる理由は段を作らず、足を見て分かる理由は段を保つ', () => {
    const day = {
      ...ANSWERED,
      record: { ...ANSWERED.record, exit: { ...ANSWERED.record.exit, dateOnly: true } },
    } as StoredTrade;
    const blocked = openPnlStart(day, true) as OpenPnlView;
    expect(blocked).toEqual({ phase: 'blocked', reason: 'exitTime' });
    expect(openPnlReasonText('exitTime')).toBe('決済の時刻が無いため、計算できません');
    expect(hasPnlPane(blocked)).toBe(false);
    expect(openPnlDone(blocked, { data: E1, missed: false }, null)).toBe(blocked);

    const none = viewOf(ANSWERED, null);
    expect(none).toMatchObject({ phase: 'none', reason: 'notCovered' });
    expect(hasPnlPane(none)).toBe(true);
    expect(pnlRow(none, null, null, 300)).toBe('計算できません');
    // 入らない幅では出さない（低い窓の全画面の 1 行が、移動平均の名前の行に重ならない）
    expect(pnlRow(none, null, null, 100)).toBe('');
    expect(pnlRow(openPnlStart(ANSWERED, true) as Drawn, null, null, 100)).toBe('');
    const short = { ...E1, timeframe: '1h' as const, bars: [bar(0, 97, 104)] };
    expect(viewOf(ANSWERED, short)).toMatchObject({ phase: 'none', reason: 'tooShort' });
    // 今は読めなかっただけのときは、足が無い・保有が短いと言わない
    expect(viewOf(ANSWERED, null, true)).toMatchObject({ phase: 'none', reason: 'unread' });
    expect(viewOf(ANSWERED, short, true)).toMatchObject({ phase: 'none', reason: 'unread' });
    expect(viewOf(ANSWERED, E1, true).phase).toBe('ready');
    expect(openPnlReasonText('unread')).toBe('チャートのデータを読めませんでした');
    expect(openPnlReasonText('tooShort')).toBe('保有が短く、足からは計算できません');
  });

  it('オプション・見せない画面（両建てのメンバー）は何も出さない', () => {
    expect(openPnlStart(optionPending('o1'), true)).toBeNull();
    expect(openPnlStart(ANSWERED, false)).toBeNull();
    expect(openPnlStart(null, true)).toBeNull();
  });
});

describe('「i」', () => {
  it('使った時間足・あり得た最大・手数料を入れないこと・判定に使わないこと', () => {
    const body = openPnlInfo(viewOf(ANSWERED));
    for (const part of ['手数料とスワップは入りません', '5分足で計算', '最大の含み益は +2.3R'])
      expect(body).toContain(part);
    expect(body).not.toContain('最大の含み損は');
    expect(body.endsWith('判定と集計には使いません。')).toBe(true);
  });
  it('指数の値で描いた先物は、いつもおおよそで、「i」でそう言う。値に「約」「おおよそ」を付けない（#479）', () => {
    const index = { ...E1, symbol: 'xyz:JP225', source: 'Hyperliquid' };
    const v = openPnlDone(
      openPnlStart(ANSWERED, true),
      { data: index, missed: false },
      'future',
    ) as Drawn;
    if (v.phase !== 'ready') throw new Error('計算できるはず');
    expect(v.index).toBe('日経225');
    expect([v.result.loss.approx, v.result.profit.approx]).toEqual([true, true]);
    expect(openPnlInfo(v)).toContain('取引した先物そのものの値ではありません');
    expect(openPnlInfo(v)).toContain('間の値はおおよそです');
    const pane = pnlPane(v, index);
    expect(pnlRow(v, pane, null, 300)).toBe('最大 −1.5R / +2.0R');
    expect(pnlRow(v, pane, 1, 300)).toBe('−0.5R −10円');
    expect(pnlSpeech(v, pane, 1)).toBe('足の終わりの含み損益 −0.5R、−10円');
    expect(pnlRow(v, pane, 5, 300)).toBe('–');
  });
});

describe('段', () => {
  const v = viewOf(ANSWERED);
  const pane = pnlPane(v, E1);
  it('線は R。最大と決済の印、−1R と 0 が目盛りの中', () => {
    if (!pane) throw new Error('段があるはず');
    expect(pane.points[1]?.close).toBeCloseTo(-0.5, 9);
    expect(pane.points[1]?.range).toEqual({
      lo: expect.closeTo(-1.5, 9),
      hi: expect.closeTo(0.5, 9),
    });
    expect(pane.points[5]).toBeNull();
    expect(pane.marks.map((m) => [m.kind, m.index])).toEqual([
      ['loss', 1],
      ['profit', 3],
      ['exit', 4],
    ]);
    expect(pane.scale.min).toBeLessThan(-1.5);
    expect(pane.scale.max).toBeGreaterThan(2);
    expect(pane.risk).toBe(true);
    expect(pnlPane(viewOf(PENDING), E1)?.risk).toBe(false);
  });
  it('名前の行: 選ばなければ最大、選べばその足の値。狭ければ短く', () => {
    expect(pnlRow(v, pane, null, 300)).toBe('最大 −1.5R / +2.0R');
    expect(pnlRow(v, pane, null, 165)).toBe('−1.5R / +2.0R');
    expect(pnlRow(v, pane, 1, 300)).toBe('−0.5R −10円');
    expect(pnlRow(v, pane, 5, 300)).toBe('–');
    expect(pnlRow(openPnlStart(ANSWERED, true) as Drawn, null, null, 300)).toBe('計算しています');
    expect(pnlSpeech(v, pane, 1)).toBe('足の終わりの含み損益 −0.5R、−10円');
    expect(pnlSpeech(v, pane, 5)).toBe('この足では保有していません');
    expect(pnlSpeech(v, pane, null)).toBe('');
  });
  it('時間足を替えても、最大の印の値は同じ', () => {
    const hour = { ...E1, timeframe: '1h' as const, bars: [bar(0, 97, 104.5)] };
    const p = pnlPane(v, hour);
    expect(p?.marks.map((m) => m.value)).toEqual(pane?.marks.map((m) => m.value));
    expect(p?.marks.map((m) => m.index)).toEqual([0, 0, 0]);
  });
});

describe('段の割り付け（価格 → 含み損益 → 指標）', () => {
  const pageH = (price: number, legend: boolean, n: number) =>
    price + (legend ? LEGEND_H : 0) + n * Math.max(PANE_MIN, (price - 36) / Math.max(3, n));
  it('ページの中: 足を描く高さは、含み損益の段と指標の数によらず同じ', () => {
    for (const price of [120, 160, 200, 280])
      for (const legend of [true, false])
        for (let n = 1; n <= 4; n++) {
          const l = barsLayout(pageH(price, legend, n), { legend, panes: n, pnl: true });
          expect(l.panes).toHaveLength(n);
          expect(l.plotH - (legend ? LEGEND_H : 0)).toBeCloseTo(price - 36, 6);
          for (const p of l.panes) expect(p.h).toBeGreaterThanOrEqual(PANE_MIN - 1e-9);
        }
  });
  describe('全画面（図の高さ 250〜900px を走査）', () => {
    const of = (h: number, n: number, legend = true) => {
      const shape = fullShape(h, { legend, panes: n, pnl: true });
      const top = legend ? LEGEND_H : 0;
      const l = barsLayout(h, shape);
      return { shape, l, price: l.plotH - top, room: h - 36 - top };
    };
    it('含み損益の段が出ない高さでは、割り付けは指標だけの図と同じ値', () => {
      for (const legend of [true, false])
        for (let n = 1; n <= 4; n++)
          for (let h = 250; h <= 900; h++) {
            const { shape, l } = of(h, n, legend);
            if (!shape.pnl) expect(l).toEqual(barsLayout(h, { legend, panes: n - 1 }));
          }
      // 横向きのスマートフォン（図 345px）は指標 3 つのまま
      expect(of(345, 4).l.panes).toHaveLength(3);
    });
    it('含み損益の段が出る高さでは、価格の図が半分以上・段は下限以上', () => {
      for (const legend of [true, false])
        for (let n = 1; n <= 4; n++)
          for (let h = 250; h <= 900; h++) {
            const { shape, l, price, room } = of(h, n, legend);
            if (!shape.pnl) continue;
            expect(price / room, `${n} ${h}`).toBeGreaterThanOrEqual(0.5 - 1e-9);
            for (const p of l.panes) expect(p.h).toBeGreaterThanOrEqual(PANE_MIN - 1e-9);
          }
    });
    it('指標 3 つの図は、含み損益の段が出る境で価格の図が小さくならない（境は 54 × 4 × 2 = 432px）', () => {
      const first = Array.from({ length: 651 }, (_, i) => 250 + i).find((h) => of(h, 4).shape.pnl);
      expect(first).toBe(432 + 36 + LEGEND_H);
      const h = first as number;
      expect(of(h, 4).price).toBeGreaterThanOrEqual(of(h - 1, 4).price);
      for (let x = h; x < 900; x++)
        expect(of(x + 1, 4).price).toBeGreaterThanOrEqual(of(x, 4).price);
    });
    it('指標を消した分に、含み損益の段が入る', () => {
      expect(of(345, 3).shape.pnl).toBeUndefined();
      expect(of(345, 2).shape.pnl).toBe(true);
    });
    it('答え・編集の図（含み損益なし）は形を変えない', () => {
      const shape = { legend: true, panes: 3 };
      expect(fullShape(250, shape)).toBe(shape);
    });
  });
  it('指標の設定がまだ無くても、段は 1 つ', () => {
    const start = openPnlStart(ANSWERED, true);
    expect(withPnlPane(undefined, start)).toEqual({ legend: false, panes: 1, pnl: true });
    expect(withPnlPane({ legend: true, panes: 3 }, start)).toMatchObject({ panes: 4 });
    expect(withPnlPane({ legend: true, panes: 3 }, null)).toEqual({ legend: true, panes: 3 });
  });
});

describe('計算に使う時間足', () => {
  const DAY = 86_400_000;
  const hold = (days: number) => ({ entry: T0, exit: T0 + days * DAY });
  const ready = { state: 'ready' } as const;
  const READY: FrameStates = { '5m': ready, '15m': ready, '1h': ready, '4h': ready, '1d': ready };
  it('新しく取る足は、2,000 本のうちエントリーの前 451 本を引いた残りで決済まで届くときだけ', () => {
    // 5 分足: (2000 − 451) × 5 分 = 5.37 日
    expect(reachesExit('5m', hold(5.3))).toBe(true);
    expect(reachesExit('5m', hold(5.5))).toBe(false);
    // 15 分足: 16.1 日、1 時間足: 64.5 日
    expect(pnlFrames(READY, '4h', hold(30)).map((x) => x.tf)).toEqual(['1h', '4h', '1d']);
  });
  it('短い順。保存してある足は読んで確かめる。切り替えの無い API は初めの 1 枚、5 つの外の 1 枚も候補', () => {
    const none = { state: 'none', reason: 'noBars' } as const;
    const s: FrameStates = { ...READY, '5m': none, '4h': { state: 'saved' } };
    expect(pnlFrames(s, '30m', hold(1))).toEqual([
      { tf: '15m', how: 'ready' },
      { tf: '30m', how: 'saved' },
      { tf: '1h', how: 'ready' },
      { tf: '4h', how: 'saved' },
      { tf: '1d', how: 'ready' },
    ]);
    expect(pnlFrames(null, '5m', hold(1))).toEqual([{ tf: '5m', how: 'saved' }]);
  });
});

describe('controller の finest', () => {
  /** イン 10:00 を含み、決済まで届く足 */
  const docOf = (tf: Timeframe, n: number) => ({
    ...BARS_DOC,
    timeframe: tf,
    bars: Array.from({ length: n }, (_, i) => {
      const step = BAR_MS[tf];
      return { time: T0 - (T0 % step) + (i - 1) * step, open: 100, high: 101, low: 99, close: 100 };
    }),
  });
  const HOLD = { entry: at(2), exit: at(62) };
  const setup = (make: NonNullable<FakeFrames['make']>, docs = {}) => {
    const fake = createFakeApi({
      trades: [PENDING],
      bars: { p2: docOf('4h', 5) },
      frames: { p2: { docs, make } },
    });
    const c = createBarsController({ request: createRequest(fake.api), wait: async () => {} });
    const puts = () => fake.calls.filter((x) => x.method === 'PUT').map((x) => x.path);
    return { c, puts };
  };

  it('いちばん短い時間足を 1 回だけ取り、見ている時間足は替えない。2 回目は読んだものを使う', async () => {
    const { c, puts } = setup((tf) => ({ doc: docOf(tf as Timeframe, 20) }));
    await c.load('p2');
    const data = await c.finest(HOLD);
    expect(data).toMatchObject({ data: { timeframe: '5m' }, missed: false });
    expect(puts()).toHaveLength(1);
    const s = c.getState();
    if (s.phase !== 'ready') throw new Error('ready のはず');
    expect(s.data.timeframe).toBe('4h');
    expect(s.switcher).toMatchObject({ current: '4h', busy: null, note: null });
    expect((await c.finest(HOLD))?.data?.timeframe).toBe('5m');
    expect(puts()).toHaveLength(1);
  });

  it('取れなければ、もう取りに行かず、保存してある足を使う', async () => {
    const { c, puts } = setup(() => ({ reason: 'noBars' }));
    await c.load('p2');
    expect((await c.finest(HOLD))?.data?.timeframe).toBe('4h');
    expect(puts()).toHaveLength(1);
  });

  it('保存してある短い足が決済まで届かなければ、次に短い足へ', async () => {
    const { c, puts } = setup(() => ({ reason: 'noBars' }), {
      '5m': docOf('5m', 5),
      '15m': docOf('15m', 20),
    });
    await c.load('p2');
    expect((await c.finest(HOLD))?.data?.timeframe).toBe('15m');
    expect(puts()).toHaveLength(0);
  });

  it('混雑・通信の失敗で短い足を読めなければ missed', async () => {
    const { c } = setup(() => ({ reason: 'unavailable' }));
    await c.load('p2');
    expect(await c.finest(HOLD)).toMatchObject({ data: { timeframe: '4h' }, missed: true });
    // 同じ取引で計算し直しても（心理のタグを付けたなど）、読めなかったことは変わらない
    expect(await c.finest(HOLD)).toMatchObject({ data: { timeframe: '4h' }, missed: true });
    await c.load('p2');
    expect((await c.finest(HOLD))?.missed).toBe(true);
  });

  it('待っている間に本人が同じ時間足を選んで取れていれば、もう 1 本送らない（#477）', async () => {
    const fake = createFakeApi({
      trades: [PENDING],
      bars: { p2: docOf('4h', 5) },
      frames: { p2: { docs: {}, make: (tf) => ({ doc: docOf(tf as Timeframe, 20) }) } },
    });
    let release = () => {};
    const c = createBarsController({
      request: createRequest(fake.api),
      wait: () => new Promise<void>((r) => (release = r)),
    });
    await c.load('p2');
    const got = c.finest(HOLD);
    await c.pick('5m');
    release();
    expect((await got)?.data?.timeframe).toBe('5m');
    expect(fake.calls.filter((x) => x.method === 'PUT')).toHaveLength(1);
  });

  it('待っている間に本人が選んで「取れない」と分かった時間足は、もう頼まない（#477）', async () => {
    const fake = createFakeApi({
      trades: [PENDING],
      bars: { p2: docOf('4h', 5) },
      frames: { p2: { docs: {}, make: () => ({ reason: 'noBars' }) } },
    });
    const releases: (() => void)[] = [];
    const c = createBarsController({
      request: createRequest(fake.api),
      wait: () => new Promise<void>((r) => releases.push(r)),
    });
    await c.load('p2');
    const got = c.finest(HOLD);
    await c.pick('5m');
    releases[0]?.();
    await new Promise((r) => setTimeout(r, 0));
    releases[1]?.();
    await got;
    const puts = fake.calls.filter((x) => x.method === 'PUT').map((x) => x.path);
    expect(new Set(puts).size).toBe(puts.length);
  });

  it('届く足が無ければ null。読んでいない・閉じた後は undefined', async () => {
    const { c } = setup(() => ({ reason: 'noBars' }));
    expect(await c.finest(HOLD)).toBeUndefined();
    await c.load('p2');
    expect(await c.finest({ entry: at(2), exit: at(60 * 24 * 30) })).toEqual({
      data: null,
      missed: false,
    });
    const closed = setup((tf) => ({ doc: docOf(tf as Timeframe, 20) })).c;
    await closed.load('p2');
    const late = closed.finest(HOLD);
    closed.dispose();
    expect(await late).toBeUndefined();
  });
});

describe('E11: 保有 30 日を 5 つの時間足で見る', () => {
  const DAY = 86_400_000;
  const EXIT = T0 + 30 * DAY;
  const price = (t: number) => 100 + 3 * Math.sin((t - T0) / DAY / 2);
  /** API と同じ範囲（エントリーの前 451 本から 2,000 本まで）の足。値は決まった曲線の上 */
  const frame = (tf: Timeframe): BarsData => {
    const step = BAR_MS[tf];
    const start = T0 - (T0 % step) - 451 * step;
    const count = Math.min(2000, Math.ceil((EXIT - start) / step) + 50);
    const bars = Array.from({ length: count }, (_, i) => {
      const time = start + i * step;
      const p = Array.from({ length: 49 }, (_, k) => price(time + (k * step) / 48));
      return {
        time,
        open: p[0] as number,
        high: Math.max(...p),
        low: Math.min(...p),
        close: p[48] as number,
      };
    });
    return { timeframe: tf, symbol: 'EXAMPLE', bars };
  };
  const trade = {
    ...ANSWERED,
    record: {
      ...ANSWERED.record,
      entries: [{ price: 100, quantity: 10, time: T0 }],
      exit: { ...ANSWERED.record.exit, time: EXIT, price: price(EXIT) },
    },
  } as StoredTrade;

  it('最大は決済まで届く 1 時間足で決まり、どの時間足でも同じ。届かない足の最後は、その足の終わりの値', async () => {
    const all = ['5m', '15m', '1h', '4h', '1d'] as const;
    const fake = createFakeApi({
      trades: [PENDING],
      bars: { p2: frame('4h') },
      frames: { p2: { docs: Object.fromEntries(all.map((tf) => [tf, frame(tf)])) } },
    });
    const c = createBarsController({ request: createRequest(fake.api), wait: async () => {} });
    await c.load('p2');
    const got = await c.finest({ entry: T0, exit: EXIT });
    expect(got?.data?.timeframe).toBe('1h');
    const v = openPnlDone(openPnlStart(trade, true), got as NonNullable<typeof got>, null);
    if (v?.phase !== 'ready') throw new Error('計算できるはず');
    const text = JSON.stringify(openPnlItems(v));
    for (const tf of all) {
      await c.pick(tf);
      const s = c.getState();
      if (s.phase !== 'ready') throw new Error('ready のはず');
      expect(s.data.timeframe).toBe(tf);
      const pane = pnlPane(v, s.data);
      expect(JSON.stringify(openPnlItems(v))).toBe(text);
      expect(pnlRow(v, pane, null, 300)).toBe(pnlRow(v, null, null, 300));
      const reaches = tf !== '5m' && tf !== '15m';
      const last = (pane?.points ?? []).reduce((at, p, i) => (p === null ? at : i), -1);
      const b = s.data.bars[last] as Bar;
      const close = reaches ? price(EXIT) : b.close;
      // R = (値 − 100) × 10 ÷ 20
      expect(pane?.points[last]?.close, tf).toBeCloseTo((close - 100) / 2, 6);
      expect(
        pane?.marks.some((m) => m.kind === 'exit'),
        tf,
      ).toBe(reaches);
    }
  });
});
