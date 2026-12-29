// オプションのポジションの保有中の含み損益の見せ方（#445 の AC-7・AC-8・設計書 C138）。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { OptionQuotes } from '../../core/option-open-pnl';
import type { StoredTrade } from '../../core/record';
import { BarsChart, barsIds } from '../../ui/src/components/BarsChart';
import {
  BARS_UI_START,
  type BarsData,
  barsViewOf,
  parseBarsSummary,
  storedFacts,
} from '../../ui/src/lib/bars-chart';
import { detailOpenPnl } from '../../ui/src/lib/detail-view';
import {
  hasPnlPane,
  type OpenPnlView,
  openPnlDone,
  openPnlFromQuotes,
  openPnlInfo,
  openPnlItems,
  openPnlReasonText,
  openPnlStart,
  pnlPane,
  pnlRow,
  pnlSpeech,
  withPnlPane,
} from '../../ui/src/lib/open-pnl-view';
import { parseOptionPrices, readOptionPrices } from '../../ui/src/lib/option-prices';
import { createRequest } from '../../ui/src/lib/request';
import type { DetailState } from '../../ui/src/lib/trade-detail-controller';
import { optionAnswered, optionPending } from './helpers/bars-examples';
import { all, byId, type El, expand, text } from './helpers/bars-tree';

const H = 3_600_000;
const T0 = Date.UTC(2027, 0, 4); // 日本時間 9 時
const IN = T0 + 10 * 60_000;
const OUT = T0 + 4 * H + 30 * 60_000;

/** P 36,000 を 130 で売り・P 37,000 を 260 で買い。13:30 に 100 / 210 で決済 = −20,000 円。見込み 50,000 円 = 1R */
function spread(
  base: StoredTrade,
  over: Record<string, unknown> = {},
  out: number = OUT,
): StoredTrade {
  const leg = (id: string, strike: number, side: string, a: number, b: number) => ({
    id,
    optionType: 'P',
    contractMonth: '2027-01',
    strike,
    side,
    quantity: 1,
    entry: { price: a, time: IN },
    exit: { price: b, time: out, kind: 'closed' },
  });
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
      entries: (record.entries as object[]).map((e) => ({ ...e, time: IN })),
      exit: { ...(record.exit as object), time: out },
      legs: [leg('l1', 37_000, 'buy', 260, 210), leg('l2', 36_000, 'sell', 130, 100)],
      ...over,
    },
  } as unknown as StoredTrade;
}
const ANSWERED = spread(optionAnswered('o1'), { lc: 99, lcLossPlanYen: 50_000 });
const PENDING = spread(optionPending('o2'));

/** その 1 時間の最後の気配の時刻（1 秒前） */
const at = (k: number) => T0 + (k + 1) * H - 1000;
const quotes = (a: readonly number[], b: readonly number[]): OptionQuotes => ({
  times: Array.from({ length: Math.max(a.length, b.length) }, (_, k) => at(k)),
  legs: [a, b].map((mids, i) => ({
    id: `l${i + 1}`,
    points: mids.map((mid, k) => ({ time: at(k), mid })),
  })),
});
const GOOD = quotes([200, 330, 180, 220], [100, 140, 100, 120]);

type Start = Parameters<typeof openPnlFromQuotes>[0];
const startOf = (t: StoredTrade) => openPnlStart(t, true) as Start;
const readyOf = (t: StoredTrade, got: Parameters<typeof openPnlFromQuotes>[1] = GOOD) =>
  openPnlFromQuotes(startOf(t), got) as Extract<OpenPnlView, { readonly trade: unknown }>;

/** 日経225 の値で描いた 1 時間足（8 時〜14 時） */
const DATA = {
  timeframe: '1h',
  symbol: 'JP225',
  source: 'Hyperliquid',
  bars: Array.from({ length: 7 }, (_, i) => ({
    time: T0 + (i - 1) * H,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 1,
  })),
} as unknown as BarsData;

describe('値と印', () => {
  it('最大は R と金額・時刻と「おおよそ」。決済は記録の値', () => {
    const [loss, profit, exit] = openPnlItems(readyOf(ANSWERED));
    // 12 時 (180−260)+(130−100) = −50 → −50,000 円 = −1.0R / 11 時 +60,000 円 = +1.2R / 決済 −20,000 円 = −0.4R
    expect(loss?.value).toMatchObject({ main: '−1.0R', money: '−50,000円', approx: true });
    expect(profit?.value).toMatchObject({ main: '+1.2R', money: '+60,000円', approx: true });
    expect(exit?.value).toMatchObject({ main: '−0.4R', money: '−20,000円', approx: false });
    expect(loss?.value?.time).toMatch(/^1\/4 \d\d:59$/);
  });

  it('振り返り待ちは金額だけ', () => {
    const [loss, , exit] = openPnlItems(readyOf(PENDING));
    expect(loss?.value).toMatchObject({ main: '−50,000円', isMoney: true, money: null });
    expect(exit?.value?.main).toBe('−20,000円');
  });

  it('振り返り待ちの原資産の価格（チャートの値。#459）が入っても、値は変わらない', () => {
    const r = PENDING.record as unknown as { entries: object[]; exit: object };
    const filled = {
      ...PENDING,
      chartPrices: {
        entry: { price: 50_120, timeframe: '1h' },
        exit: { price: 49_870, timeframe: '1h' },
      },
      record: {
        ...r,
        entries: [{ ...r.entries[0], price: 50_120 }],
        exit: { ...r.exit, price: 49_870 },
      },
    } as unknown as StoredTrade;
    expect(openPnlItems(readyOf(filled))).toEqual(openPnlItems(readyOf(PENDING)));
  });

  it('名前の行は、最大も選んだ足の値も「約」。読み上げは「おおよそ」', () => {
    const v = readyOf(ANSWERED);
    const pane = pnlPane(v, DATA);
    expect(pnlRow(v, pane, null, 400)).toBe('最大 約 −1.0R / 約 +1.2R');
    expect(pnlRow(v, pane, 1, 400)).toBe('約 −0.6R −30,000円');
    expect(pnlSpeech(v, pane, 1)).toContain('含み損益（プレミアムから計算） おおよそ −0.6R');
    expect(pnlRow(v, pane, 0, 400)).toBe('–');
  });

  it('段の線と印: 気配の時刻で終わる足に付け、決済の足は決済の値', () => {
    const pane = pnlPane(readyOf(ANSWERED), DATA);
    expect(pane?.points.map((p) => (p ? Math.round(p.close * 10) / 10 : null))).toEqual([
      null,
      -0.6,
      1.2,
      -1,
      -0.6,
      -0.4,
      null,
    ]);
    expect(pane?.marks.map((m) => [m.kind, m.index])).toEqual([
      ['loss', 3],
      ['profit', 2],
      ['exit', 5],
    ]);
    expect(pane?.risk).toBe(true);
  });

  it('気配の無い時間は線を切る', () => {
    // 5 時間のうち 1 時間だけ、片方の足の気配が無い（8 割はそろう）
    const long = spread(optionAnswered('o4'), { lc: 99, lcLossPlanYen: 50_000 }, OUT + H);
    const five = quotes([200, 330, 180, 220, 220], [100, 140, 100, 120, 120]);
    const gap = {
      ...five,
      legs: five.legs.map((l) => ({ ...l, points: l.points.filter((_, i) => i !== 1) })),
    };
    const pane = pnlPane(readyOf(long, gap), DATA);
    expect(pane?.points.map((p) => p !== null)).toEqual([
      false,
      true,
      false,
      true,
      true,
      true,
      true,
    ]);
  });

  it('「i」に、1 時間ごとの気配からの値であることを書く', () => {
    expect(openPnlInfo(readyOf(ANSWERED))).toContain('1 時間ごとの気配の仲値');
    expect(openPnlInfo(startOf(ANSWERED))).toContain('1 時間ごとの気配の仲値');
  });
});

describe('プレミアムから計算したことを言う（#463）', () => {
  const rowOf = (v: OpenPnlView) => text(byId(chart(v), barsIds('detail').pnl) as El);

  it('題・段の名前・「i」の先頭。値の出ないときの題は前のまま', () => {
    for (const v of [startOf(ANSWERED), readyOf(ANSWERED)]) {
      expect(rowOf(v)).toContain('保有中の含み損益（プレミアムから計算）');
      const names = all(chart(v), (e) => e.props['data-pnl-row'] !== undefined);
      expect(names.map((e) => text(e as El)).join()).toContain('含み損益（プレミアム）');
      expect(openPnlInfo(v)).toMatch(/^プレミアム（オプション価格）から計算した/);
      expect(openPnlInfo(v)).toContain('上のチャートは原資産の値動きで');
    }
    expect(rowOf(readyOf(ANSWERED, 'budget'))).not.toContain('プレミアムから計算');
  });

  it('幅 360px の図でも値が空にならない（R は両方・長い金額は含み損だけ）', () => {
    expect(pnlRow(readyOf(ANSWERED), null, null, 283)).toBe('約 −1.0R / 約 +1.2R');
    expect(pnlRow(readyOf(PENDING), null, null, 283)).toBe('含み損 約 −50,000円');
  });

  it('KEEP: どの状態でも、原資産の足から計算した値にならない', () => {
    const far = {
      ...DATA,
      bars: DATA.bars.map((b, i) => ({
        ...b,
        open: 50_000 + i * 900,
        high: 51_000 + i * 900,
        low: 49_000 + i * 900,
        close: 50_500 + i * 900,
      })),
    } as BarsData;
    const blocked = (mark: 'noSource' | 'notTarget') =>
      openPnlStart({ ...ANSWERED, optionPrices: mark }, true) as OpenPnlView;
    const views: readonly (readonly [string, OpenPnlView])[] = [
      ['読み込み中', startOf(ANSWERED)],
      ['気配なし', readyOf(ANSWERED, quotes([], []))],
      ['上限', readyOf(ANSWERED, 'budget')],
      ['失敗', readyOf(ANSWERED, 'pricesUnread')],
      ['取得元なし', blocked('noSource')],
      ['対象外', blocked('notTarget')],
      ['読めた', readyOf(ANSWERED)],
    ];
    for (const [name, v] of views) {
      // 足を読み終えても、足からの計算へ移らない
      for (const data of [DATA, far, null])
        expect(openPnlDone(v, { data, missed: false }, 'option'), name).toBe(v);
      // 足の値段を変えても、段は同じ
      expect(pnlPane(v, far), name).toEqual(pnlPane(v, DATA));
      if (v.phase === 'ready') continue;
      expect(pnlPane(v, DATA), name).toBeNull();
      // 出した値が 1 つも無い（R・金額）
      expect(rowOf(v), name).not.toMatch(/[−+]\d|\d円/);
    }
  });
});

describe('出せないとき（E16・AC-9）', () => {
  it.each([
    [quotes([], []), 'この限月のオプション価格がありません'],
    [quotes([200, 330, 180, 220], []), '気配の無い時間が多く、計算できません'],
    ['budget', '今日のデータの上限に達しました。次の朝 9 時（日本時間）から読めます'],
    ['pricesUnread', 'オプション価格を読めませんでした。開き直すと、もう一度読みます'],
  ] as const)('理由の 1 行（段の場所は保つ） %#', (got, want) => {
    const v = readyOf(ANSWERED, got as never);
    expect(hasPnlPane(v)).toBe(true);
    const tree = chart(v);
    expect(text(byId(tree, barsIds('detail').pnl) as El)).toContain(want);
  });

  it('記録だけで分かる理由（週次・ミニ）は、段を作らず頼まない', () => {
    const legs = (ANSWERED.record.legs ?? []).map((l) => ({ ...l, contractMonth: '2027-01-15' }));
    const weekly = spread(optionAnswered('o3'), { legs });
    expect(openPnlStart(weekly, true)).toMatchObject({ phase: 'blocked', reason: 'noQuotes' });
    const mini = {
      ...ANSWERED,
      snapshot: {
        ...ANSWERED.snapshot,
        instrument: { ...ANSWERED.snapshot.instrument, multiplier: 100 },
      },
    };
    const v = openPnlStart(mini, true);
    expect(hasPnlPane(v)).toBe(false);
    expect(text(byId(chart(v), barsIds('detail').pnl) as El)).toContain('ミニのオプション価格');
  });
});

describe('気配を使えない取引（#463・C141）', () => {
  const NO_SOURCE = 'オプション価格の取得元が無いため、利用できません';
  const NOT_TARGET = 'この銘柄のオプション価格には対応していません';
  const marked = (mark: 'noSource' | 'notTarget', t: StoredTrade = ANSWERED) =>
    openPnlStart({ ...t, optionPrices: mark }, true) as OpenPnlView;
  const noExit = spread(optionAnswered('o4'), {
    legs: (ANSWERED.record.legs ?? []).map((l) => ({
      ...l,
      exit: { price: l.exit.price, kind: 'closed' },
    })),
  });

  it.each([
    ['取得元なし', marked('noSource'), NO_SOURCE],
    [
      '取得元なし・決済の時刻も無い（先に取得元のことを言う）',
      marked('noSource', noExit),
      NO_SOURCE,
    ],
    ['取得元なし・振り返り待ち', marked('noSource', PENDING), NO_SOURCE],
    ['対象外', marked('notTarget'), NOT_TARGET],
    ['対象外・決済の時刻も無い', marked('notTarget', noExit), NOT_TARGET],
  ])('%s: 段と値を作らず、理由の 1 行だけ', (_name, v, want) => {
    expect(v.phase).toBe('blocked');
    expect(hasPnlPane(v)).toBe(false);
    const row = byId(chart(v), barsIds('detail').pnl) as El;
    expect(text(row)).toContain(want);
    // 警告の色にしない
    expect(JSON.stringify(row)).not.toMatch(/error|warn|failed/);
  });

  it('取得元があっても出ないポジション（週次・ミニ）は、取得元の有無によらず同じ文', () => {
    const legs = (ANSWERED.record.legs ?? []).map((l) => ({ ...l, contractMonth: '2027-01-15' }));
    expect(marked('noSource', spread(optionAnswered('o5'), { legs }))).toMatchObject({
      reason: 'noQuotes',
    });
  });

  it('「i」は、使えないのがこの値だけだと言う。設定のことは書かない', () => {
    const info = openPnlInfo(marked('noSource'));
    expect(info).toContain('記録・判定・振り返り');
    expect(info).not.toMatch(/設定|環境/);
  });

  it('指標の設定で含み損益を非表示にしても（#462）、3 つの値と同じく、カードの下の理由の 1 行は残る', () => {
    const row = (v: OpenPnlView) => text(byId(chart(v, true), barsIds('detail').pnl) as El);
    expect(row(marked('noSource'))).toContain(NO_SOURCE);
    expect(row(marked('notTarget'))).toContain(NOT_TARGET);
    expect(row(readyOf(ANSWERED))).toContain('最大の含み損');
  });

  it('対象外の「i」は、対応しているものを言う', () => {
    expect(openPnlInfo(marked('notTarget'))).toContain(
      '日経225 オプションの月次の限月（乗数 1,000）',
    );
  });

  it('「利用できません」は取得元の無いときだけ', () => {
    for (const r of ['budget', 'pricesUnread', 'notTarget'] as const) {
      expect(openPnlReasonText(r)).not.toContain('利用できません');
    }
  });
});

describe('出さない取引（AC-8）', () => {
  it('API の印が無ければ何も出さない。両建てのまとまりのメンバーも', () => {
    const { optionPrices: _o, ...plain } = ANSWERED;
    expect(openPnlStart(plain as StoredTrade, true)).toBeNull();
    expect(openPnlStart(ANSWERED, false)).toBeNull();
    const state = {
      phase: 'ready',
      trade: ANSWERED,
      group: { phase: 'none' },
    } as unknown as DetailState;
    expect(detailOpenPnl(state)?.phase).toBe('wait');
  });
});

describe('気配を読む', () => {
  const BODY = GOOD;
  const reply = (status: number, body: unknown = BODY) => {
    const paths: string[] = [];
    const request = createRequest(async (path) => {
      paths.push(path);
      return new Response(JSON.stringify(body), { status });
    });
    return { paths, request };
  };

  it('読めた・上限・読めない', async () => {
    const ok = reply(200);
    expect(await readOptionPrices(ok.request, 'o1', new AbortController(), 0)).toEqual(GOOD);
    expect(ok.paths).toEqual(['/api/trades/o1/option-prices']);
    const read = (status: number, body?: unknown) =>
      readOptionPrices(reply(status, body).request, 'o1', new AbortController(), 0);
    expect(await read(429, { error: 'budget' })).toBe('budget');
    expect(await read(503, { error: 'unavailable' })).toBe('pricesUnread');
    expect(await read(404)).toBe('pricesUnread');
    expect(await read(200, { legs: 1 })).toBe('pricesUnread');
  });

  it('とどまっている間に止めたら、頼まない', async () => {
    const { paths, request } = reply(200);
    const ctl = new AbortController();
    const got = readOptionPrices(request, 'o1', ctl, 5);
    ctl.abort();
    expect(await got).toBeNull();
    expect(paths).toEqual([]);
  });

  it('時間切れは「読めませんでした」。画面を閉じたときだけ null', async () => {
    const request = createRequest(() => new Promise<Response>(() => {}), 20);
    expect(await readOptionPrices(request, 'o1', new AbortController(), 0)).toBe('pricesUnread');
    const ctl = new AbortController();
    const got = readOptionPrices(request, 'o1', ctl, 0);
    setTimeout(() => ctl.abort(), 5);
    expect(await got).toBeNull();
  });

  it('応答の検査', () => {
    const bad = (point: unknown) =>
      parseOptionPrices({ times: [T0], legs: [{ id: 'l1', points: [point] }] });
    for (const mid of [1.5, null]) {
      const body = { times: [T0], legs: [{ id: 'l1', points: [{ time: T0, mid }] }] };
      expect(parseOptionPrices(body)).toEqual(body);
      expect(parseOptionPrices({ legs: body.legs })).toBeNull();
      expect(parseOptionPrices({ ...body, times: [T0, T0] })).toBeNull();
    }
    for (const p of [null, {}, { time: 'x', mid: 1 }, { time: T0, mid: 0 }, { time: T0 }])
      expect(bad(p)).toBeNull();
    const twice = {
      id: 'l1',
      points: [
        { time: T0, mid: 1 },
        { time: T0, mid: 2 },
      ],
    };
    expect(parseOptionPrices({ times: [T0], legs: [twice] })).toBeNull();
    expect(parseOptionPrices(null)).toBeNull();
  });
});

function chart(pnl: OpenPnlView | null, hidden = false) {
  const trade = { ...ANSWERED };
  const view = barsViewOf(
    parseBarsSummary(trade),
    { phase: 'ready', id: trade.id, data: DATA },
    storedFacts(trade),
    'option',
  );
  if (!view) throw new Error('描けるはず');
  const shape = withPnlPane({ legend: false, panes: 0 }, hidden ? null : pnl);
  const tree = expand(
    <BarsChart
      view={view}
      mode="view"
      prefix="detail"
      ui={BARS_UI_START}
      onInput={() => {}}
      pnlHidden={hidden}
      {...(pnl ? { pnl, pnlPane: pnlPane(pnl, DATA), shape } : {})}
    />,
  );
  expect(all(tree, (e) => e.props['data-pnl-pane'] !== undefined)).toHaveLength(
    hasPnlPane(pnl) && !hidden ? 1 : 0,
  );
  return tree;
}
