import { describe, expect, it } from 'vitest';
import {
  COLOR_KEYS,
  DEFAULT_CHART_SETTINGS as D,
  IND_COLORS,
  INDICATORS,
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
