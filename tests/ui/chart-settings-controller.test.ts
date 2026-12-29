// 指標の設定の通信と状態（#446 の R6・R7）。偽の API と手で進める時計で回す
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHART_SETTINGS as D,
  mergeChartSettings,
  parseChartSettings,
} from '../../core/chart-settings';
import {
  CHART_SETTINGS_SAVE_FAILED,
  CHART_SETTINGS_SAVE_MS,
  CHART_SETTINGS_SIGN_OUT_MS,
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
  it('#462 E7: 含み損益の鍵の無い保存済みの設定は「出す」。消すと鍵つきで保存し、base は読んだまま', async () => {
    const { pnl: _, ...show } = D.show;
    const old = { ...D, show } as typeof D;
    const { c, puts, save } = make({ chartSettings: old });
    await c.load();
    expect(c.getState().settings.show.pnl).toBe(true);
    c.show('pnl', false);
    expect(c.getState().settings.show.pnl).toBe(false);
    await save();
    expect(puts().map((x) => x.body)).toEqual([
      { settings: { ...D, show: { ...D.show, pnl: false } }, base: old },
    ]);
    expect(c.getState().error).toBeNull();
  });
  it('#462: 初期値に戻すは、含み損益の切り替えの無いシートからなら含み損益の選択を変えない', async () => {
    const mine = { ...MINE, show: { ...D.show, rsi: false, pnl: false } };
    const { c } = make({ chartSettings: mine });
    await c.load();
    c.restoreDefaults(false);
    expect(c.getState().settings).toEqual({ ...D, show: { ...D.show, pnl: false } });
    expect(c.getState().texts.rsi).toBe(String(D.periods.rsi));
    c.restoreDefaults();
    expect(c.getState().settings).toEqual(D);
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
    expect(puts().map((x) => x.body)).toEqual([{ settings: want, base: null }]);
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
    expect(puts().at(-1)?.body).toEqual({ settings: D, base: MINE });
  });
  it('ほかの端末の変更を消さない: 保存が断られたら、こちらで変えた項目だけを載せて送り直す', async () => {
    const { c, fake, puts, save } = make({ chartSettings: MINE });
    await c.load();
    // ほかの端末: EMA 1 本目と MACD の長期を変えた
    const other = createChartSettingsController({ request: createRequest(fake.api) });
    await other.load();
    other.period('ema1', '10');
    other.period('macdSlow', '30');
    await other.flush();
    c.color('rsi', 'gray');
    await save();
    await settle();
    const want = {
      ...MINE,
      periods: { ...MINE.periods, ema1: 10, macdSlow: 30 },
      colors: { ...MINE.colors, rsi: 'gray' },
    };
    expect(puts().at(-1)?.body).toMatchObject({ settings: want });
    expect(c.getState()).toMatchObject({ settings: want, error: null });
    expect(c.getState().texts).toMatchObject({ ema1: '10', macdSlow: '30' });
    await other.refresh();
    expect(other.getState().settings).toEqual(want);
  });
  it('mergeChartSettings: MACD の短期・長期は組で。重ねても必ず正しい設定', () => {
    const set = (fast: number, slow: number) => ({
      ...D,
      periods: { ...D.periods, macdFast: fast, macdSlow: slow },
    });
    expect(mergeChartSettings(D, set(20, 26), set(5, 15)).periods).toMatchObject({
      macdFast: 20,
      macdSlow: 26,
    });
    expect(mergeChartSettings(D, D, set(5, 15))).toEqual(set(5, 15));
    for (const [a, b] of [
      [set(20, 26), set(5, 15)],
      [set(12, 13), set(30, 40)],
    ] as const)
      expect(parseChartSettings(mergeChartSettings(D, a, b))).not.toBeNull();
  });
  it('refresh: 開き直し・戻ったときに読み直す。待っている変更・打っている途中の文字は残す。読めなければそのまま', async () => {
    const { c, fake, gets, save } = make();
    await c.refresh();
    expect(gets()).toHaveLength(0);
    await c.load();
    const other = createChartSettingsController({ request: createRequest(fake.api) });
    await other.load();
    other.period('rsi', '9');
    await other.flush();
    c.period('ema1', '');
    await c.refresh();
    expect(c.getState().settings.periods.rsi).toBe(9);
    expect(c.getState().texts).toMatchObject({ rsi: '9', ema1: '' });
    expect(c.getState().errors).toMatchObject({ ema1: 'range' });
    const n = gets().length;
    c.show('ema', false);
    await c.refresh();
    expect(gets()).toHaveLength(n);
    await save();
    const bad = make({ failOnce: { [`GET ${PATH}`]: 503 } });
    await bad.c.load();
    await bad.c.refresh();
    expect(bad.c.getState().phase).toBe('ready');
  });
  it('flush: 離れる・ログアウトの前に、待っている保存をすぐ送り、送り終えるまで待つ', async () => {
    const { c, puts, fake } = make();
    await c.flush();
    expect(puts()).toHaveLength(0);
    await c.load();
    c.show('ema', false);
    await c.flush();
    expect(puts()).toHaveLength(1);
    c.show('rsi', false);
    const first = c.flush();
    c.show('macd', false);
    await Promise.all([first, c.flush()]);
    expect(puts().length).toBeLessThanOrEqual(3);
    const again = createChartSettingsController({ request: createRequest(fake.api) });
    await again.load();
    expect(again.getState().settings.show).toEqual({
      ...D.show,
      ema: false,
      rsi: false,
      stoch: true,
      macd: false,
    });
  });
  it('読み直しの間に変えて保存したら、遅れて届いた古い応答は捨てる', async () => {
    const { c, fake, save } = make();
    await c.load();
    let free = () => {};
    const held = new Promise<void>((ok) => {
      free = ok;
    });
    // 読み出しは今の値を取った後、応答だけが遅れる
    const slow = createChartSettingsController({
      request: async (path, init) => {
        const res = await createRequest(fake.api)(path, init);
        if ((init?.method ?? 'GET') === 'GET' && started) await held;
        return res;
      },
    });
    let started = false;
    await slow.load();
    started = true;
    const again = slow.refresh();
    slow.period('rsi', '20');
    await slow.flush();
    free();
    await again;
    expect(slow.getState().settings.periods.rsi).toBe(20);
    await save();
  });
  it('応答だけが届かなかった保存は、読み直して保存済みと分かれば戻さない', async () => {
    const fake = createFakeApi({});
    const real = createRequest(fake.api);
    let drop = true;
    const c = createChartSettingsController({
      request: async (path, init) => {
        const res = await real(path, init);
        if (init?.method === 'PUT' && drop) {
          drop = false;
          throw new TypeError('fetch');
        }
        return res;
      },
    });
    await c.load();
    c.period('rsi', '20');
    await c.flush();
    expect(c.getState()).toMatchObject({ error: null, settings: { periods: { rsi: 20 } } });
    // 次の保存は、読み直した値を base にしてそのまま通る
    c.color('rsi', 'gray');
    await c.flush();
    expect(fake.calls.filter((x) => x.method === 'PUT')).toHaveLength(2);
    expect(c.getState().error).toBeNull();
  });
  it('相手の期間を取り込んだら誤りを見直し、正しくなった組み合わせは保存する', async () => {
    const { c, fake, puts, save } = make();
    await c.load();
    c.period('macdFast', '28');
    expect(c.getState().errors).toMatchObject({ macdFast: 'order' });
    const other = createChartSettingsController({ request: createRequest(fake.api) });
    await other.load();
    other.period('macdSlow', '40');
    await other.flush();
    await c.refresh();
    expect(c.getState().errors).toEqual({});
    await save();
    expect(puts().at(-1)?.body).toMatchObject({
      settings: { periods: { macdFast: 28, macdSlow: 40 } },
    });
  });
  it('flush の上限: 応答が来なければ待つのをやめる（ログアウトを止めない）。その後は送り直さない', async () => {
    const fake = createFakeApi({});
    const real = createRequest(fake.api);
    let sent = 0;
    let limit = () => {};
    const c = createChartSettingsController({
      request: (path, init) => {
        if (init?.method !== 'PUT') return real(path, init);
        sent++;
        return new Promise(() => {});
      },
      setTimer: (fn, ms) => {
        if (ms === CHART_SETTINGS_SIGN_OUT_MS) limit = fn;
        return ms;
      },
      clearTimer: () => {},
    });
    await c.load();
    c.show('ema', false);
    let done = false;
    const out = c.flush(CHART_SETTINGS_SIGN_OUT_MS).then(() => {
      done = true;
    });
    await settle();
    expect([sent, done]).toEqual([1, false]);
    limit();
    await out;
    c.reset();
    await settle();
    expect(sent).toBe(1);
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
