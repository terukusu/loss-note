// 約定の履歴の読み取りの応答の検査（ui/src/lib/fill-read.ts。Issue #364）。値はすべて架空
import { describe, expect, it } from 'vitest';
import { fillFailureOf, parseFillRead } from '../../ui/src/lib/fill-read';
import { E1, fillJson, OPT_E1, optSpec } from './helpers/fill-rows';

const body = (rows: unknown[], extra: Record<string, unknown> = {}) => ({
  kind: 'fills',
  truncated: false,
  rows,
  ...extra,
});

describe('parseFillRead', () => {
  it('行の 12 の鍵を写す・時刻はそのまま', () => {
    const r = parseFillRead(body(E1.map(fillJson)));
    expect(r?.kind).toBe('fills');
    expect(r?.rows).toHaveLength(2);
    expect(r?.rows[1]).toMatchObject({
      symbol: '先物A',
      action: 'close',
      side: 'L',
      price: 99.5,
      quantity: 100,
      pnl: -50,
      pnlCurrency: 'JPY',
      orderType: 'market',
      form: 'fill',
    });
    expect(r?.rows[1]?.time?.written).toBe('2026-12-01T11:00');
  });

  it('notFills・truncated', () => {
    expect(parseFillRead({ kind: 'notFills', truncated: false, rows: [] })?.kind).toBe('notFills');
    expect(parseFillRead(body([], { truncated: true }))?.truncated).toBe(true);
  });

  it('型違い・範囲の外の欄は null・知らない列挙は既定', () => {
    const row = {
      ...fillJson(E1[0] as never),
      symbol: 'a\u0000b',
      price: -1,
      quantity: 'x',
      side: 'X',
      action: 'buy',
      orderType: 'iceberg',
      form: 'spread',
      pnlCurrency: 'yen',
      time: { written: '2026/12/01 10:00', timeZone: 'JST', jst: null, epochMs: 1 },
    };
    expect(parseFillRead(body([row]))?.rows[0]).toEqual({
      symbol: null,
      action: null,
      side: null,
      time: null,
      price: null,
      quantity: null,
      feesTotal: null,
      pnl: null,
      pnlCurrency: 'unknown',
      orderType: 'unknown',
      form: 'fill',
    });
  });

  it('オプションの約定の行は option を写す・価格 0 を受ける・オプションでない行は option を持たない（#377 の AC-1）', () => {
    const json = fillJson(optSpec(OPT_E1[2] as never));
    const r = parseFillRead(body([{ ...json, price: 0 }, fillJson(E1[0] as never)]));
    expect(r?.rows[0]?.form).toBe('option');
    expect(r?.rows[0]?.price).toBe(0);
    expect(r?.rows[0]?.option).toEqual({
      underlying: 'XYZ',
      expiry: '2027-01',
      expiryYearInferred: false,
      putCall: 'put',
      strike: 36000,
    });
    expect(r?.rows[1]).not.toHaveProperty('option');
    // 型違い・範囲の外は null（印は限月が読めたときだけ）・欄の無いオプションの行はすべて null
    const bad = parseFillRead(
      body([
        {
          ...json,
          option: {
            underlying: 1,
            expiry: '2027-13',
            expiryYearInferred: true,
            putCall: 'P',
            strike: -1,
          },
        },
        { ...json, option: undefined },
        { ...fillJson(E1[0] as never), price: 0, option: json.option },
      ]),
    );
    const nulls = {
      underlying: null,
      expiry: null,
      expiryYearInferred: false,
      putCall: null,
      strike: null,
    };
    expect(bad?.rows[0]?.option).toEqual(nulls);
    expect(bad?.rows[1]?.option).toEqual(nulls);
    // オプションでない行は価格 0 を捨て、option を写さない
    expect(bad?.rows[2]?.price).toBeNull();
    expect(bad?.rows[2]).not.toHaveProperty('option');
  });

  it('形の外れた応答は null（kind・rows・31 行・行が object でない）', () => {
    expect(parseFillRead(null)).toBeNull();
    expect(parseFillRead({ kind: 'statement', rows: [] })).toBeNull();
    expect(parseFillRead({ kind: 'fills' })).toBeNull();
    expect(
      parseFillRead(body(Array.from({ length: 31 }, () => fillJson(E1[0] as never)))),
    ).toBeNull();
    expect(parseFillRead(body([1]))).toBeNull();
  });

  it('失敗の分類は明細の読み取りと同じ', () => {
    expect([400, 401, 429, 503, 502, 500].map(fillFailureOf)).toEqual([
      'rejected',
      'auth',
      'limited',
      'unavailable',
      'failed',
      'failed',
    ]);
  });
});
