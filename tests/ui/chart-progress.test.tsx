// チャートを裏で作っている間・結果・一覧の印の見え方（#439・設計書 C130。AC-1・AC-2・AC-8）。hook を持たない部品を木に展開して見る
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import {
  ChartProgress,
  ChartStatusLine,
  candleLooks,
  PROGRESS_CANDLES,
} from '../../ui/src/components/ChartProgress';
import { TradeRow } from '../../ui/src/components/TradeRow';
import {
  chartCounts,
  chartMarkWith,
  listMarkOf,
  withChartResult,
} from '../../ui/src/lib/chart-mark';
import type { ChartQueueState } from '../../ui/src/lib/chart-queue';
import { tradeRow, withChartMark } from '../../ui/src/lib/trade-view';
import { BARS_SUMMARY, plainPending } from './helpers/bars-examples';
import { all, type El, expand, hasClass, text } from './helpers/bars-tree';
import { createFakeApi } from './helpers/fake-api';
import { US30 } from './helpers/trade-examples';

const st = (over: Partial<ChartQueueState>): ChartQueueState => ({
  running: true,
  halted: false,
  paused: null,
  total: 20,
  made: 0,
  cannot: 0,
  mismatch: 0,
  failed: 0,
  ...over,
});
const press = (e: El | undefined) => (e as El).props.onClick as () => void;
const words = (n: ReturnType<typeof expand>) => n.map((x) => text(x as El)).join('');
const plain = (id: string, over: Partial<StoredTrade> = {}): StoredTrade => ({
  ...plainPending(id, { summary: null }),
  ...over,
});
const noData = { barsRequest: { requestedAt: 1, tried: { reason: 'noSymbol' as const, at: 1 } } };

describe('保存の後のカード', () => {
  it('作っている間は進み具合と動く足、終わると件数。0 件なら何も出さない', () => {
    const busy = expand(<ChartProgress state={st({ made: 2 })} />);
    expect(words(busy)).toContain('チャートを作っています 3 / 20 件');
    expect(all(busy, hasClass('chartprog__candle--moving'))).toHaveLength(18);
    // 読み上げは件数を持たない（1 件ごとに読まない）
    const live = all(busy, (e) => e.props.role === 'status');
    expect(live).toHaveLength(1);
    expect(text(live[0] as El)).toBe('チャートを作っています');
    const done = expand(<ChartProgress state={st({ running: false, made: 17, cannot: 3 })} />);
    expect(words(done)).toContain('チャート 17 件できました');
    expect(all(done, hasClass('chartprog__candle--moving'))).toHaveLength(0);
    expect(expand(<ChartProgress state={st({ total: 0 })} />)).toEqual([]);
  });

  it('通信が届かない間は波を止め、止まったら残りの件数と ［続きを作る］', () => {
    const off = expand(<ChartProgress state={st({ made: 4, paused: 'network' })} />);
    expect(words(off)).toContain('通信できません。つながると続けます');
    expect(all(off, hasClass('chartprog--still'))).toHaveLength(1);
    let hit = 0;
    const halted = expand(
      <ChartProgress
        state={st({ running: false, halted: true, made: 4 })}
        onResume={() => hit++}
      />,
    );
    expect(words(halted)).toContain('チャート 4 件できました');
    expect(words(halted)).toContain('16 件はまだ作っていません');
    const btn = all(halted, (e) => e.props.id === 'charts-resume')[0];
    expect(btn && text(btn)).toBe('続きを作る');
    press(btn)();
    expect(hit).toBe(1);
  });

  it('件数が多いときは割合で埋め、終わりは必ず全部埋まる', () => {
    for (const [made, wait, failed] of [
      [60, 0, 0],
      [51, 8, 1],
      [0, 0, 1],
    ] as const) {
      const looks = candleLooks(st({ total: made + wait + failed, made, cannot: wait, failed }));
      expect(looks.length).toBeLessThanOrEqual(PROGRESS_CANDLES);
      expect(looks).not.toContain('moving');
    }
  });
});

describe('一覧の印と件数', () => {
  const rowOf = (t: StoredTrade) => withChartMark(tradeRow(t, [US30], []), t);

  it('印は行の中に出て、読み上げの名前の末尾にも付く。頼んでいない取引の行は変わらない', () => {
    const none = tradeRow(plain('a'), [US30], []);
    expect(withChartMark(none, plain('a'))).toBe(none);
    const row = rowOf(plain('b', noData));
    expect(row.label.endsWith('アプリではチャートを作れません')).toBe(true);
    const tree = expand(<TradeRow row={row} />);
    expect(all(tree, hasClass('chartmark'))).toHaveLength(1);
    expect(rowOf(plain('c', { bars: BARS_SUMMARY })).chart).toBe('made');
  });

  it('件数は 0 を出さず、続きがある間は「以上」', () => {
    const ts = [
      plain('a', noData),
      plain('b', { barsRequest: { requestedAt: 1, failure: { reason: 'writeRejected', at: 1 } } }),
      plain('c'),
    ];
    const marks = (xs: readonly StoredTrade[]) => xs.map((t) => listMarkOf(t, false) ?? undefined);
    expect(chartCounts(marks(ts), false).map((c) => c.text)).toEqual([
      'アプリで作れない 1 件',
      'もう一度作れる 1 件',
    ]);
    expect(chartCounts(marks(ts.slice(0, 1)), true).map((c) => c.text)).toEqual([
      'アプリで作れない 1 件以上',
    ]);
    expect(chartCounts(marks([plain('c')]), false)).toEqual([]);
    expect(expand(<ChartStatusLine queue={null} counts={[]} />)).toEqual([]);
    expect(words(expand(<ChartStatusLine queue={st({ made: 2 })} counts={[]} />))).toContain(
      '3 / 20',
    );
  });

  it('もう一度作れる件数は押せて、アプリで作れない件数は押せない。止まった列は残りと ［続きを作る］。作っている間は進み具合の線', () => {
    const counts = chartCounts(['cannot', 'failed'], false);
    let hit = 0;
    const line = expand(<ChartStatusLine queue={null} counts={counts} onFailed={() => hit++} />);
    const go = all(line, hasClass('chartline__go'));
    expect(go.map((e) => text(e))).toEqual(['もう一度作れる 1 件']);
    press(go[0])();
    expect(hit).toBe(1);
    const halted = expand(
      <ChartStatusLine queue={st({ running: false, halted: true, made: 3 })} counts={[]} />,
    );
    expect(words(halted)).toContain('17 件はまだ作っていません続きを作る');
    const bar = all(
      expand(<ChartStatusLine queue={st({ made: 4, cannot: 1 })} counts={counts} />),
      hasClass('chartline__barfill'),
    );
    expect(bar[0]?.props.width).toBe(25);
  });

  it('送れないまま終わった取引は、印が無くても作れなかった', () => {
    const row = withChartMark(tradeRow(plain('a'), [US30], []), plain('a'), true);
    expect(row.chart).toBe('failed');
    expect(listMarkOf(plain('b', { bars: BARS_SUMMARY }), true)).toBe('made');
  });

  it('取引と合わない件数は、データが無いものと分けて数え、押せる（R1）', () => {
    const t = plain('m', {
      barsRequest: { requestedAt: 1, tried: { reason: 'currencyMismatch', at: 1 } },
    });
    expect(rowOf(t).label.endsWith('チャートのデータが取引と合いません')).toBe(true);
    const hit: string[] = [];
    const counts = chartCounts(['cannot', 'mismatch', 'failed'], false);
    const line = expand(
      <ChartStatusLine queue={null} counts={counts} onFailed={(m) => hit.push(m)} />,
    );
    const go = all(line, hasClass('chartline__go'));
    expect(go.map((e) => text(e))).toEqual(['取引と合わない 1 件', 'もう一度作れる 1 件']);
    for (const e of go) press(e)();
    expect(hit).toEqual(['mismatch', 'failed']);
    expect(candleLooks(st({ total: 2, made: 1, mismatch: 1 }))).toEqual(['made', 'failed']);
  });

  it('［続きを作る］ が消えた後にフォーカスを移す先は、押す前も後もある（R2）', () => {
    for (const s of [st({ made: 3 }), st({ running: false, halted: true, made: 3 })]) {
      const card = all(
        expand(<ChartProgress state={s} />),
        (e) => e.props.id === 'charts-progress-title',
      );
      const line = all(
        expand(<ChartStatusLine queue={s} counts={[]} />),
        (e) => e.props.id === 'trades-charts',
      );
      expect([...card, ...line].map((e) => e.props.tabIndex)).toEqual([-1, -1]);
    }
  });

  it('送れなかった取引の理由の無い印は、カードと同じ作れなかった。理由があればそのまま（R6）', () => {
    const bare = plain('a', { barsRequest: { requestedAt: 1 } });
    expect(listMarkOf(bare, true)).toBe('failed');
    // 一覧の応答は、作れるか（chartNow）を返さない = 理由の無い印を「作れない」と言わない（#441 のレビュー B1）
    expect(listMarkOf(bare, false)).toBeNull();
    expect(chartCounts([listMarkOf(bare, false) ?? undefined], false)).toEqual([]);
    expect(listMarkOf(plain('b', noData), true)).toBe('cannot');
  });

  it('画面で押した応答から印を決める（R4）', () => {
    const t = plain('a', noData);
    expect(chartMarkWith(t, null, null)).toBeNull();
    expect(chartMarkWith(t, null, BARS_SUMMARY)).toBe('made');
    expect(chartMarkWith(plain('b'), noData.barsRequest, null)).toBe('cannot');
  });

  it('裏で作った結果を写す。読み直した新しい取引には写さない', () => {
    const t = plain('a');
    const got = { ...t, updatedAt: t.updatedAt + 1, bars: BARS_SUMMARY };
    expect(withChartResult(t, got).bars).toEqual(BARS_SUMMARY);
    const newer = { ...t, updatedAt: t.updatedAt + 9 };
    expect(withChartResult(newer, got)).toBe(newer);
    expect(withChartResult(t, undefined)).toBe(t);
  });
});

describe('偽の API が本物の約束に沿う（?auto=true・chartAuto。api/tests/test_chart_make.py と同じ）', () => {
  it('取り消した振り返り待ちは自動で作らず、押せば作る', async () => {
    const t = plain('a');
    const { api } = createFakeApi({
      trades: [t],
      instruments: [US30],
      chartMake: () => ({ reason: 'noBars' }),
    });
    const get = async () => (await (await api('/api/trades/a')).json()) as StoredTrade;
    const put = async (q = '') =>
      (await (
        await api(`/api/trades/a/bars-request${q}`, { method: 'PUT' })
      ).json()) as StoredTrade;
    expect((await get()).chartAuto).toBe(true);
    expect((await put('?auto=true')).barsRequest?.tried?.reason).toBe('noBars');
    await api('/api/trades/a/bars-request', { method: 'DELETE' });
    expect((await get()).chartAuto).toBeUndefined();
    expect((await put('?auto=true')).barsRequest).toBeUndefined();
    expect((await put()).barsRequest).toBeDefined();
  });
});
