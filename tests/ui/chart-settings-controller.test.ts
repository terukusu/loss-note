// 指標の設定の通信と状態（#446 の R6・R7）。偽の API と手で進める時計で回す
import { describe, expect, it } from 'vitest';
import { DEFAULT_CHART_SETTINGS as D } from '../../core/chart-settings';
import {
  CHART_SETTINGS_SAVE_FAILED,
  CHART_SETTINGS_SAVE_MS,
  CHART_SETTINGS_WAIT_MS,
  createChartSettingsController,
  CHART_SETTINGS_PATH as PATH,
  readPeriod,
} from '../../ui/src/lib/chart-settings-controller';
import { AUTH_EXPIRED, createRequest } from '../../ui/src/lib/request';
import { createFakeApi } from './helpers/fake-api';

const settle = () => new Promise((ok) => setTimeout(ok, 0));
type Opts = NonNullable<Parameters<typeof createFakeApi>[0]>;

function make(opts: Opts = {}) {
  const fake = createFakeApi(opts);
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let id = 0;
  const c = createChartSettingsController({
    request: createRequest(fake.api),
    setTimer: (fn, ms) => {
      timers.set(++id, { fn, ms });
      return id;
    },
    clearTimer: (t) => {
      timers.delete(t as number);
    },
  });
  const tick = async (ms: number) => {
    for (const [k, t] of [...timers]) {
      if (t.ms !== ms) continue;
      timers.delete(k);
      t.fn();
    }
    await settle();
  };
  const puts = () => fake.calls.filter((x) => x.method === 'PUT' && x.path === PATH);
  const gets = () => fake.calls.filter((x) => x.method === 'GET' && x.path === PATH);
  return { fake, c, tick, puts, gets, save: () => tick(CHART_SETTINGS_SAVE_MS) };
}
const MINE = { ...D, periods: { ...D.periods, rsi: 9 } };

describe('chart-settings-controller', () => {
  it('読む: 未保存は初期値・保存してあればその値。2 回目は読まない', async () => {
    const a = make();
    expect(a.c.getState()).toMatchObject({ phase: 'idle', settings: D, pending: true });
    await a.c.load();
    await a.c.load();
    expect(a.c.getState()).toMatchObject({ phase: 'ready', settings: D, pending: false });
    expect(a.gets()).toHaveLength(1);
    const b = make({ chartSettings: MINE });
    await b.c.load();
    expect(b.c.getState().settings).toEqual(MINE);
    expect(b.c.getState().texts.rsi).toBe('9');
  });
  it('E8: 読めなければ初期値で描く（待たない）。もう一度は頼まれたときだけ', async () => {
    const { c, gets } = make({ chartSettings: MINE, failOnce: { [`GET ${PATH}`]: 503 } });
    await c.load();
    expect(c.getState()).toMatchObject({ phase: 'failed', settings: D, pending: false });
    await c.load();
    expect(gets()).toHaveLength(1);
    c.show('rsi', false);
    expect(c.getState().settings).toEqual(D);
    await c.load(true);
    expect(c.getState()).toMatchObject({ phase: 'ready', settings: MINE, error: null });
  });
  it('読むのが遅ければ、先に初期値で描く', async () => {
    const { c, tick } = make();
    const p = c.load();
    expect(c.getState().pending).toBe(true);
    await Promise.all([tick(CHART_SETTINGS_WAIT_MS), p]);
    expect(c.getState().pending).toBe(false);
  });
  it('AC-7: 変えるとすぐ見え、続けて変えた分をまとめて 1 回、全体を送る', async () => {
    const { c, puts, save, fake } = make();
    await c.load();
    c.show('macd', false);
    c.color('rsi', 'gray');
    c.period('ema1', '1');
    c.period('ema1', '10');
    const want = {
      show: { ...D.show, macd: false },
      periods: { ...D.periods, ema1: 10 },
      colors: { ...D.colors, rsi: 'gray' },
    };
    expect(c.getState().settings).toEqual(want);
    expect(puts()).toHaveLength(0);
    await save();
    expect(puts().map((x) => x.body)).toEqual([{ settings: want }]);
    // 開き直した画面
    const again = createChartSettingsController({ request: createRequest(fake.api) });
    await again.load();
    expect(again.getState().settings).toEqual(want);
  });
  it('E6: 誤りの間は欄に理由・設定も保存もその前のまま。直すと保存', async () => {
    const { c, puts, save } = make();
    await c.load();
    c.period('macdFast', '26');
    expect(c.getState()).toMatchObject({ settings: D, errors: { macdFast: 'order' } });
    expect(c.getState().texts.macdFast).toBe('26');
    c.period('rsi', '');
    expect(c.getState().errors).toMatchObject({ rsi: 'range' });
    await save();
    expect(puts()).toHaveLength(0);
    c.period('rsi', '１４');
    c.period('macdSlow', '30');
    expect(c.getState().errors).toEqual({});
    await save();
    expect(puts()).toHaveLength(1);
    expect(c.getState().settings.periods).toMatchObject({ macdFast: 26, macdSlow: 30, rsi: 14 });
  });
  it('R7: 保存できなければ最後に保存できた値へ戻して知らせる', async () => {
    const { c, save } = make({ chartSettings: MINE, failOnce: { [`PUT ${PATH}`]: 500 } });
    await c.load();
    c.period('rsi', '20');
    await save();
    expect(c.getState()).toMatchObject({ settings: MINE, error: CHART_SETTINGS_SAVE_FAILED });
    expect(c.getState().texts.rsi).toBe('9');
    c.period('rsi', '20');
    expect(c.getState().error).toBeNull();
    const b = make({ failOnce: { [`PUT ${PATH}`]: 401 } });
    await b.c.load();
    b.c.show('ema', false);
    await b.save();
    expect(b.c.getState()).toMatchObject({ error: AUTH_EXPIRED, errorKind: 'auth' });
  });
  it('送っている間に変えたら、終わった後に最新を送る。同じ値に戻したら送らない', async () => {
    const { c, puts, save, tick } = make();
    await c.load();
    c.show('ema', false);
    const first = tick(CHART_SETTINGS_SAVE_MS);
    c.show('rsi', false);
    await first;
    await save();
    await settle();
    expect(puts().map((x) => (x.body as { settings: typeof D }).settings.show)).toEqual([
      { ...D.show, ema: false },
      { ...D.show, ema: false, rsi: false },
    ]);
    c.show('ema', true);
    c.show('ema', false);
    await save();
    expect(puts()).toHaveLength(2);
  });
  it('初期値に戻す: 欄の誤りも消える', async () => {
    const { c, puts, save } = make({ chartSettings: MINE });
    await c.load();
    c.period('ema1', 'x');
    c.restoreDefaults();
    expect(c.getState()).toMatchObject({ settings: D, errors: {} });
    expect(c.getState().texts.ema1).toBe('5');
    await save();
    expect(puts().at(-1)?.body).toEqual({ settings: D });
  });
  it('ログアウト: 待っている保存・前の利用者の応答を捨てる', async () => {
    const { c, puts, save } = make({ chartSettings: MINE });
    const p = c.load();
    c.reset();
    await p;
    expect(c.getState()).toMatchObject({ phase: 'idle', settings: D });
    await c.load();
    c.show('ema', false);
    c.reset();
    await save();
    expect(puts()).toHaveLength(0);
  });
  it('readPeriod', () => {
    expect(['14', ' 7 ', '１２', '', '1.5', '-3', 'abc', '12345'].map(readPeriod)).toEqual([
      14,
      7,
      12,
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});
