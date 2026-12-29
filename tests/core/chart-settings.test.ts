import { describe, expect, it } from 'vitest';
import {
  COLOR_KEYS,
  DEFAULT_CHART_SETTINGS as D,
  IND_COLORS,
  INDICATORS,
  LATER_KEYS,
  mergeChartSettings,
  PERIOD_KEYS,
  parseChartSettings,
  periodErrors,
  periodRange,
  sameChartSettings,
} from '../../core/chart-settings';
import fixture from '../fixtures/records/chart-settings.json';

// 指標の設定（#446）。fixture は API の検査（test_chart_settings.py）と共有する
describe('chart-settings', () => {
  it('fixture の列挙・範囲・既定が一致する（API と同じ）', () => {
    expect(fixture.indicators).toEqual([...INDICATORS]);
    expect(fixture.colors).toEqual([...IND_COLORS]);
    expect(fixture.colorKeys).toEqual([...COLOR_KEYS]);
    expect(fixture.periods).toEqual(
      Object.fromEntries(PERIOD_KEYS.map((k) => [k, [...periodRange(k)]])),
    );
    expect(fixture.later).toEqual(LATER_KEYS);
    expect(fixture.valid[0]).toEqual(D);
  });
  it('正しい設定は往復し、誤りは null', () => {
    for (const v of fixture.valid) expect(parseChartSettings(v)).toEqual(v);
    for (const { value } of fixture.invalid) {
      // 知らない鍵は読むときに落とすだけ（API は断る）
      const extra = JSON.stringify(value).includes('"extra"');
      expect(parseChartSettings(value) === null, JSON.stringify(value)).toBe(!extra);
    }
    expect(parseChartSettings(null)).toBeNull();
  });
  it('#462 E7: 含み損益の鍵の無い前からの設定は「出す」。知らない値は既定に戻す', () => {
    const old = fixture.withoutPnl;
    expect(parseChartSettings(old)).toEqual({
      show: { ...old.show, pnl: true, ichimoku: false },
      periods: { ...D.periods, ...old.periods },
      colors: { ...D.colors, ...old.colors },
    });
    expect(parseChartSettings({ ...D, show: { ...D.show, pnl: false } })?.show.pnl).toBe(false);
    expect(parseChartSettings({ ...D, show: { ...D.show, pnl: null } })).toBeNull();
  });
  it('#477 E8: 一目均衡表の鍵の無い前からの設定は「出さない」と初めの値。ほかの値はそのまま。知らない値は既定に戻す', () => {
    const old = fixture.withoutIchimoku;
    const got = parseChartSettings(old);
    expect(got).toEqual({
      show: { ...old.show, ichimoku: false },
      periods: { ...D.periods, ...old.periods },
      colors: { ...D.colors, ...old.colors },
    });
    // 一部だけ無くても、その鍵だけが初めの値
    const { ichiSpan: _, ...some } = { ...D.periods, ichiTenkan: 7 };
    expect(parseChartSettings({ ...D, periods: some })?.periods).toEqual({
      ...D.periods,
      ichiTenkan: 7,
    });
    expect(parseChartSettings({ ...D, show: { ...D.show, ichimoku: null } })).toBeNull();
    expect(parseChartSettings({ ...D, colors: { ...D.colors, ichiSpanA: 'red' } })).toBeNull();
  });
  it('#477 E10: 一目均衡表を出した端末と、RSI を消した端末の両方が残る', () => {
    const mine = {
      show: { ...D.show, ichimoku: true },
      periods: { ...D.periods, ichiShift: 30 },
      colors: { ...D.colors, ichiSpanA: 'purple' as const },
    };
    const theirs = parseChartSettings({
      ...fixture.withoutIchimoku,
      show: { ...fixture.withoutIchimoku.show, rsi: false },
    });
    if (!theirs) throw new Error('形');
    const got = mergeChartSettings(D, mine, theirs);
    expect(got.show).toEqual({ ...theirs.show, ichimoku: true });
    expect(got.periods).toEqual({ ...theirs.periods, ichiShift: 30 });
    expect(got.colors).toEqual({ ...theirs.colors, ichiSpanA: 'purple' });
  });
  it('#462 E9: 含み損益だけを変えた端末と、RSI だけを変えた端末の両方が残る', () => {
    const mine = { ...D, show: { ...D.show, pnl: false } };
    const theirs = { ...D, show: { ...D.show, rsi: false } };
    expect(sameChartSettings(D, mine)).toBe(false);
    expect(mergeChartSettings(D, mine, theirs).show).toEqual({ ...D.show, rsi: false, pnl: false });
  });
  it('E6: MACD は 短期 < 長期。範囲の誤りが先', () => {
    expect(periodErrors({ ...D.periods, macdFast: 26 })).toEqual({ macdFast: 'order' });
    expect(periodErrors({ ...D.periods, macdFast: 101 })).toEqual({ macdFast: 'range' });
    expect(periodErrors({ ...D.periods, rsi: null, stochD: 0, ema1: 2.5 })).toEqual({
      rsi: 'range',
      stochD: 'range',
      ema1: 'range',
    });
    // EMA の 3 本の順は問わない
    expect(periodErrors({ ...D.periods, ema1: 75, ema2: 5 })).toEqual({});
  });
  it('sameChartSettings', () => {
    expect(sameChartSettings(D, structuredClone(D))).toBe(true);
    expect(sameChartSettings(D, { ...D, show: { ...D.show, rsi: false } })).toBe(false);
    expect(sameChartSettings(D, { ...D, colors: { ...D.colors, rsi: 'gray' } })).toBe(false);
  });
});
