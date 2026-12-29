// 設定の画面「チャート」（#446）の木: 欄・色のボタン・誤り・シート・見本の足
import { describe, expect, it, vi } from 'vitest';
import {
  COLOR_KEYS,
  DEFAULT_CHART_SETTINGS as D,
  IND_COLORS,
  PERIOD_KEYS,
} from '../../core/chart-settings';
import {
  ChartColorSheet,
  ChartSampleView,
  ChartSettingsView,
  colorButtonId,
  periodInputId,
} from '../../ui/src/components/ChartSettings';
import { indicatorsOf } from '../../ui/src/lib/bars-indicators';
import type { ChartSettingsState } from '../../ui/src/lib/chart-settings-controller';
import {
  CHART_GROUPS,
  COLOR_NAME,
  colorTitle,
  SAMPLE_BARS,
} from '../../ui/src/lib/chart-settings-view';
import { all, byId, type El, text } from './helpers/bars-tree';

vi.mock('../../ui/src/components/Sheet', async (load) => {
  const m = await load<typeof import('../../ui/src/components/Sheet')>();
  return {
    ...m,
    Sheet: (p: { open: boolean; title: string; children: unknown }) =>
      p.open ? (
        <div class="sheet-stub" data-title={p.title}>
          {p.children as never}
        </div>
      ) : null,
  };
});
// 見本は大きさを測る hook を持つので、測った後の図だけを別に見る
vi.mock('preact/hooks', async (load) => ({
  ...(await load<typeof import('preact/hooks')>()),
  useRef: () => ({ current: null }),
  useState: (v: unknown) => [v, () => {}],
  useMemo: (f: () => unknown) => f(),
  useLayoutEffect: () => {},
}));

const { expand } = await import('./helpers/bars-tree');
const texts = Object.fromEntries(PERIOD_KEYS.map((k) => [k, String(D.periods[k])])) as never;
const state = (over: Partial<ChartSettingsState> = {}): ChartSettingsState => ({
  phase: 'ready',
  settings: D,
  pending: false,
  texts,
  errors: {},
  error: null,
  ...over,
});
const calls: unknown[][] = [];
const log =
  (name: string) =>
  (...a: unknown[]) => {
    calls.push([name, ...a]);
  };
const tree = (s = state(), pnl: 'settings' | 'here' | 'none' = 'settings') =>
  expand(
    ChartSettingsView({
      state: s,
      pnl,
      onPick: log('pick'),
      onShow: log('show'),
      onPeriod: log('period'),
      onDefaults: log('defaults'),
      onReload: log('reload'),
      onRelogin: log('relogin'),
    }),
  );
const sheet = (picking: (typeof COLOR_KEYS)[number]) =>
  expand(ChartColorSheet({ settings: D, picking, onPick: log('pick'), onColor: log('color') }));

describe('図から開く「指標の設定」の置き場', () => {
  it('取引の form の外 = 殻だけに置く（期間の欄の Enter で取引を保存しない）', () => {
    const src = import.meta.glob('../../ui/src/**/*.tsx', {
      eager: true,
      query: '?raw',
      import: 'default',
    }) as Record<string, string>;
    const users = (word: RegExp) =>
      Object.entries(src)
        .filter(([, s]) => word.test(s))
        .map(([path]) => path.replace(/^.*\/src\//, ''));
    expect(users(/<ChartTuneHost\b/)).toEqual(['App.tsx']);
    expect(users(/<ChartTuneSheet\b/)).toEqual(['components/ChartSettings.tsx']);
    expect(users(/<ChartSettingsPanel\b/)).toEqual(['pages/Settings.tsx']);
    expect(src['../../ui/src/App.tsx']).not.toMatch(/<form\b/);
    // 中のボタンも送信しない
    const raw = src['../../ui/src/components/ChartSettings.tsx'] ?? '';
    expect(raw.match(/<button\b/g)?.length).toBe(
      raw.match(/<button\s+(key=\S+\s+)?type="button"/g)?.length,
    );
  });
});

describe('設定の画面「チャート」', () => {
  it('すべての期間の欄と色のボタンがある。色のボタンは何の色かを読み上げる', () => {
    const t = tree();
    for (const k of PERIOD_KEYS) expect(byId(t, periodInputId(k))?.props.value).toBe(texts[k]);
    for (const k of COLOR_KEYS)
      expect(byId(t, colorButtonId(k))?.props['aria-label']).toMatch(/の色: .+/);
    // どの色のボタンにも、見える色の名前（色だけで伝えない）
    for (const k of COLOR_KEYS)
      expect(text(byId(t, colorButtonId(k)) as El)).toBe(COLOR_NAME[D.colors[k]]);
    expect(colorTitle('ema2')).toBe('EMA 2 本目の色');
    expect(colorTitle('rsi')).toBe('RSIの色');
    expect(colorTitle('macdSignal')).toBe('MACD シグナルの色');
    expect(CHART_GROUPS.map((g) => g.id)).toEqual(['ema', 'ichimoku', 'rsi', 'stoch', 'macd']);
    expect(colorTitle('ichiSpanB')).toBe('一目均衡表 先行2の色');
  });
  it('#462: いちばん上に表示の切り替え。同じ切り替えは 1 か所だけ。押すと逆の値を頼む', () => {
    const off = { ...D, show: { ...D.show, rsi: false, pnl: false } };
    const chips = (pnl: 'settings' | 'here' | 'none') =>
      all(tree(state({ settings: off }), pnl), (e) => e.props['aria-pressed'] !== undefined);
    const six = ['移動平均', '一目均衡表', 'RSI', 'ストキャスティクス', 'MACD', '含み損益'];
    expect(chips('settings').map(text)).toEqual(six);
    expect(chips('here').map(text)).toEqual(six);
    expect(chips('none').map(text)).toEqual(six.slice(0, 5));
    expect(chips('here').map((e) => e.props['aria-pressed'])).toEqual([
      'true',
      'false',
      'false',
      'true',
      'true',
      'false',
    ]);
    calls.length = 0;
    for (const e of chips('here')) (e.props.onClick as () => void)();
    expect(calls).toEqual([
      ['show', 'ema', false],
      ['show', 'ichimoku', true],
      ['show', 'rsi', true],
      ['show', 'stoch', false],
      ['show', 'macd', false],
      ['show', 'pnl', true],
    ]);
    // 図から開いたシートは切り替えが先頭。設定の画面だけ、含み損益の出る画面を添える
    const words = (pnl: 'settings' | 'here' | 'none') =>
      text(tree(state({ settings: off }), pnl) as never);
    for (const pnl of ['here', 'none'] as const) {
      expect(words(pnl).startsWith('表示移動平均')).toBe(true);
      expect(words(pnl)).not.toContain('取引の詳細だけ');
    }
    expect(words('settings')).toContain('含み損益は取引の詳細だけで表示します');
    // 表示していない指標のカード（期間と色は変えられる）
    expect(words('here').match(/表示していません/g)).toHaveLength(2);
  });
  it('誤りは欄の下・押すと呼ぶ', () => {
    const t = tree(state({ errors: { macdFast: 'order', stochD: 'range' } }));
    expect(text(byId(t, `${periodInputId('macdFast')}-error`) as El)).toBe('長期より小さく');
    expect(text(byId(t, `${periodInputId('stochD')}-error`) as El)).toBe('1〜20 の整数');
    calls.length = 0;
    ((byId(t, colorButtonId('rsi')) as El).props.onClick as () => void)();
    ((byId(t, 'settings-chart-defaults') as El).props.onClick as () => void)();
    expect(calls).toEqual([['pick', 'rsi'], ['defaults']]);
  });
  it('色のシート: 6 色・今の色に印・押すと変えて閉じる', () => {
    const t = sheet('ema1');
    const opts = all(t, (e) => e.props['data-color'] !== undefined);
    expect(opts.map((o) => o.props['data-color'])).toEqual([...IND_COLORS]);
    expect(opts.filter((o) => o.props['aria-pressed'] === 'true').map(text)).toEqual(['水色']);
    calls.length = 0;
    ((opts[5] as El).props.onClick as () => void)();
    expect(calls).toEqual([
      ['color', 'ema1', 'gray'],
      ['pick', null],
    ]);
  });
  it('読み込み中・読めない: 欄を出さない', () => {
    expect(byId(tree(state({ phase: 'loading' })), periodInputId('rsi'))).toBeUndefined();
    const t = tree(state({ phase: 'failed', error: '設定を読み込めませんでした。' }));
    expect(byId(t, periodInputId('rsi'))).toBeUndefined();
    expect(text(t)).toContain('再読み込み');
  });
  it('見本: 100 の期間でも線が出て、数でない値が無い', () => {
    const s = {
      ...D,
      periods: { ...D.periods, ema3: 100, rsi: 100, macdFast: 50, macdSlow: 100, macdSignal: 100 },
    };
    const t = expand(
      ChartSampleView({ settings: s, ind: indicatorsOf(SAMPLE_BARS, s), width: 304, height: 236 }),
    );
    const lines = all(t, (e) => e.props['data-ind'] !== undefined);
    expect(lines).toHaveLength(8);
    expect(lines.every((l) => String(l.props.d).startsWith('M'))).toBe(true);
    expect(JSON.stringify(t)).not.toMatch(/NaN|Infinity/);
    // 一目均衡表（#477）: 初めの期間でも 100 でも 5 本と雲
    for (const n of [null, 100]) {
      const on = {
        ...D,
        show: { ...D.show, ichimoku: true },
        periods:
          n === null
            ? D.periods
            : { ...D.periods, ichiTenkan: n, ichiKijun: n, ichiSpan: n, ichiShift: n },
      };
      const u = expand(
        ChartSampleView({
          settings: on,
          ind: indicatorsOf(SAMPLE_BARS, on),
          width: 304,
          height: 294,
        }),
      );
      const ichi = all(u, (e) => String(e.props['data-ind']).startsWith('ichi'));
      expect(ichi).toHaveLength(5);
      // ずらし 100 では、見本に見えている所に遅行スパンが無い（名前の行に「321本目まで」）
      for (const l of ichi)
        if (n === null || l.props['data-ind'] !== 'ichiLagging')
          expect(l.props.d, String(l.props['data-ind'])).toMatch(/^M/);
      const cloud = all(u, (e) => e.props['data-cloud'] !== undefined && e.props.d !== '');
      // 期間がすべて同じなら先行スパン 1 と 2 も同じ値 = 雲は無い
      expect(cloud.length > 0).toBe(n === null);
      expect(JSON.stringify(u)).not.toMatch(/NaN|Infinity|undefined/);
    }
  });
});
