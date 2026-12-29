// 当時の足に重ねる LC の物差しの帯（#415 R5・設計書 C123 の AC-10〜AC-12）。DOM なし（純関数）。値はすべて架空（実際の記録を写さない）
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { StoredTrade, TradeRecord } from '../../core/record';
import type { Ruler } from '../../core/ruler';
import {
  type Bar,
  type BarsBands,
  bandClass,
  bandGeometry,
  barsBandsOf,
  firstCrossIndex,
  spanX,
} from '../../ui/src/lib/bars-chart';
import { singleVerdictShown } from '../../ui/src/lib/detail-view';
import { type Summary, summarize } from '../../ui/src/lib/record-form';
import { type RulerBand, rulerBands, rulerSegments } from '../../ui/src/lib/ruler-view';
import { optionAnswered } from './helpers/bars-examples';
import { exitAt } from './helpers/ruler-examples';
import { stored } from './helpers/trade-examples';

/** 判定のカードを出している画面（答え・編集 = 判定が出ている）と同じ式で帯を決める */
const bandsOf = (s: Summary): BarsBands | null => barsBandsOf(s, s.judgment !== undefined);

/** 例の表 R5 の取引（数量 10,000・明細の損益なし = 価格から。3 つのタップは計画どおり） */
const B1 = stored('b1', { lc: 99, exit: exitAt(101), statementPnlYen: undefined });
const B2 = stored('b2', { lc: 99, exit: exitAt(98.5), statementPnlYen: undefined });
const B3 = stored('b3', {
  side: 'S',
  lc: 101,
  entries: [{ price: 100, quantity: 10_000 }],
  exit: exitAt(101.4),
  statementPnlYen: undefined,
});
const B4 = stored('b4', {
  lc: 99,
  exit: exitAt(98.8, { reason: 'gapSlip', gapSlip: 'yes' }),
  statementPnlYen: undefined,
});
const B5 = stored('b5', {
  lc: 99,
  lcDecidedBeforeEntry: false,
  exit: exitAt(98),
  statementPnlYen: undefined,
});
const B6 = stored('b6', {
  lc: undefined,
  lcDecidedBeforeEntry: false,
  exit: exitAt(98),
  statementPnlYen: undefined,
});

/** 帯の種類と価格の範囲だけ（札・辺の価格は別に確かめる） */
const ranges = (b: BarsBands | null) => b?.items.map(({ kind, lo, hi }) => ({ kind, lo, hi }));

/**
 * 足を持つ取引（オプションのポジション。原資産 イン 100.4・決済 100.3）に LC の価格 lc と LC での損失の見込み 10,000 円・明細の損益
 * −30,000 円を入れたもの（R は損益 ÷ 1R = 約 −2.8R で、原資産が LC を越えたかとは別に決まる）
 */
function optionWithLc(id: string, lc: number): StoredTrade {
  const t = optionAnswered(id);
  const { riskPlan: _r, ...rec } = t.record as unknown as Record<string, unknown>;
  return {
    ...t,
    record: {
      ...rec,
      lc,
      lcLossPlanYen: 10_000,
      statementPnlYen: -30_000,
    } as unknown as TradeRecord,
  };
}

describe('#415 AC-10 例の表 B1〜B7（計画の帯・越えた帯の有無と価格の範囲）', () => {
  it('B1 L 100 / 99 / 101 入る前に決めた → 計画の帯 99〜100・越えた帯なし', () => {
    const b = bandsOf(summarize(B1));
    expect(ranges(b)).toEqual([{ kind: 'plan', lo: 99, hi: 100 }]);
    expect(b?.items[0]?.label).toBe('−1R');
    expect(b?.tier).toBe('plan');
  });
  it('B2 L 100 / 99 / 98.5 → 計画の帯 99〜100・越えた帯 98.5〜99', () => {
    const b = bandsOf(summarize(B2));
    expect(b?.items.map((x) => x.label)).toEqual(['−1R', '0.5R 超え']);
    expect(ranges(b)).toEqual([
      { kind: 'plan', lo: 99, hi: 100 },
      { kind: 'over', lo: 98.5, hi: 99 },
    ]);
  });
  it('B3 S 100 / 101 / 101.4 → 計画の帯 100〜101・越えた帯 101〜101.4', () => {
    const b = bandsOf(summarize(B3));
    expect(b?.items.map((x) => [x.lc, x.far])).toEqual([
      [101, 100],
      [101, 101.4],
    ]);
    expect(ranges(b)).toEqual([
      { kind: 'plan', lo: 100, hi: 101 },
      { kind: 'over', lo: 101, hi: 101.4 },
    ]);
  });
  it('B4 L 100 / 99 / 98.8（窓・滑り）→ 判定は計画どおり（A）・計画の帯 99〜100・越えた帯 98.8〜99', () => {
    const s = summarize(B4);
    expect(s.judgment?.grade).toBe('A');
    const b = bandsOf(s);
    expect(b?.tier).toBe('plan');
    expect(ranges(b)).toEqual([
      { kind: 'plan', lo: 99, hi: 100 },
      { kind: 'over', lo: 98.8, hi: 99 },
    ]);
  });
  it('B5 L 100 / 99 / 98 後から決めた LC → 計画の帯なし・越えた帯 98〜99', () => {
    expect(ranges(bandsOf(summarize(B5)))).toEqual([{ kind: 'over', lo: 98, hi: 99 }]);
  });
  it('B6 LC なし → 帯なし（LC なしの図は描かない）', () => {
    const s = summarize(B6);
    expect(s.ruler?.basis).toBe('price');
    expect(bandsOf(s)).toBeNull();
  });
  it('B7 判定が出ていない（答えがそろう前。preview は判定と物差しを落とす）→ 帯なし', () => {
    const { judgment: _j, ruler: _r, ...pre } = summarize(B2);
    expect(bandsOf(pre)).toBeNull();
    // 物差しがあっても判定のカードが物差しを出していなければ出さない
    expect(barsBandsOf(summarize(B2), false)).toBeNull();
  });
  it('エントリーが 2 つ（買い増し）は物差しが無い → 帯なし', () => {
    const t = stored('b8', {
      lc: 99,
      entries: [
        { price: 100, quantity: 10_000 },
        { price: 100.2, quantity: 10_000 },
      ],
      exit: exitAt(98.5),
      statementPnlYen: undefined,
    });
    expect(summarize(t).ruler).toBeUndefined();
    expect(bandsOf(summarize(t))).toBeNull();
  });
});

describe('#415 AC-12 越えた帯の色（判定の段が崩れ・極悪のときだけ段の塗り。本物の判定で）', () => {
  it.each([
    ['B2', B2, 'B', 'bars__band bars__band--over bars__band--break'],
    ['B3', B3, 'B', 'bars__band bars__band--over bars__band--break'],
    ['B4', B4, 'A', 'bars__band bars__band--over'],
    ['B5', B5, 'C', 'bars__band bars__band--over bars__band--worst'],
  ] as const)('%s（判定 %s）の越えた帯のクラス', (_, t, grade, want) => {
    const s = summarize(t);
    expect(s.judgment?.grade).toBe(grade);
    const b = bandsOf(s);
    expect(b?.items.some((x) => x.kind === 'over')).toBe(true);
    expect(bandClass('over', b?.tier ?? 'neutral')).toBe(want);
  });
  it('計画の帯は段によらず無彩色（段のクラスを付けない）', () => {
    for (const tier of ['plan', 'break', 'worst', 'neutral'] as const)
      expect(bandClass('plan', tier)).toBe('bars__band bars__band--plan');
    expect(bandClass('over', 'neutral')).toBe('bars__band bars__band--over');
  });
});

describe('#415 足を持つ取引（オプションのポジション）: 越えた帯は原資産の価格でも LC を越えたときだけ', () => {
  it('R は −1 より小さいが原資産の決済が LC の内側 → 物差しは越えた区間を描くが、帯は計画の帯だけ', () => {
    const s = summarize(optionWithLc('o1', 100.2));
    expect((s.r ?? 0) < -1).toBe(true);
    expect(rulerSegments(s.ruler as Ruler).some((g) => g.kind === 'over')).toBe(true);
    expect(ranges(bandsOf(s))).toEqual([{ kind: 'plan', lo: 100.2, hi: 100.4 }]);
  });
  it('原資産の決済が LC を越えた → 越えた帯も', () => {
    const s = summarize(optionWithLc('o2', 100.35));
    expect(ranges(bandsOf(s))).toEqual([
      { kind: 'plan', lo: 100.35, hi: 100.4 },
      { kind: 'over', lo: 100.3, hi: 100.35 },
    ]);
  });
});

const DESIGN = JSON.parse(
  readFileSync('tests/fixtures/records/design-table.json', 'utf8'),
) as (Parameters<typeof summarize>[0] & { scene: string; index: number })[];

describe('#415 AC-11 帯は判定のカードの物差しの区間と 1 対 1（設計書 5.6 の全場面）', () => {
  it('計画の区間を描く取引だけ計画の帯・越えた区間を描く取引だけ越えた帯（同じ順）', () => {
    let seen = 0;
    let withBand = 0;
    for (const item of DESIGN) {
      const where = `#${item.scene}-${item.index}`;
      const s = summarize(item);
      const want = s.ruler
        ? rulerSegments(s.ruler)
            .map((g) => g.kind)
            .filter((k) => k === 'plan' || k === 'over')
        : [];
      const bands = rulerBands(s.ruler);
      expect(
        bands.map((b) => b.kind),
        where,
      ).toEqual(want);
      // 判定のカードが物差しを出す（判定が出ている）なら同じ帯が画面へ渡る
      const shown = barsBandsOf(s, s.judgment !== undefined);
      if (s.judgment !== undefined && want.length > 0)
        expect(
          shown?.items.map((b) => b.kind),
          where,
        ).toEqual(want);
      else expect(shown, where).toBeNull();
      // 価格の端は物差しの点の価格（決めた LC と イン / 決済）
      const price = (k: string) => (s.ruler as Ruler).points.find((p) => p.kind === k)?.price;
      for (const b of bands) {
        const ends = [price('plannedLc'), price(b.kind === 'plan' ? 'entry' : 'exit')];
        expect([b.lo, b.hi], where).toEqual([
          Math.min(...(ends as number[])),
          Math.max(...(ends as number[])),
        ]);
        expect(b.lo < b.hi, where).toBe(true);
      }
      seen++;
      if (bands.length > 0) withBand++;
    }
    expect(seen).toBeGreaterThan(20);
    expect(withBand).toBeGreaterThan(5);
  });

  it('足を持つ取引の場面（option-legs.json の取引と LC の価格のあるポジション）: 価格の無い物差しは帯なし、計画の帯は物差しの計画の区間と同じ、越えた帯は物差しの越えた区間のうち原資産も LC を越えたものだけ', () => {
    const fx = JSON.parse(readFileSync('tests/fixtures/records/option-legs.json', 'utf8')) as {
      items: StoredTrade[];
    };
    const scenes = [...fx.items, optionWithLc('o1', 100.2), optionWithLc('o2', 100.35)];
    let checked = 0;
    for (const t of scenes) {
      const s = summarize(t);
      const r = s.ruler;
      const segs = r && r.basis === 'r' ? rulerSegments(r).map((g) => g.kind) : [];
      const price = (k: string) =>
        r && r.basis === 'r' ? r.points.find((p) => p.kind === k)?.price : undefined;
      const lc = price('plannedLc');
      const entry = price('entry');
      const exit = price('exit');
      const want: RulerBand['kind'][] = [];
      if (r?.basis === 'r' && r.bound === undefined && lc !== undefined && entry !== undefined) {
        if (segs.includes('plan')) want.push('plan');
        if (segs.includes('over') && exit !== undefined && (exit - lc) * (entry - lc) < 0)
          want.push('over');
      }
      expect(
        rulerBands(r).map((b) => b.kind),
        t.id,
      ).toEqual(want);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(6);
  });

  it('価格の無い物差し（オプションの計画の上限）は帯なし（区間はあっても価格に戻せない）', () => {
    const r: Ruler = {
      basis: 'r',
      bound: 'maxLoss',
      lo: -1.5,
      hi: 1,
      lcDecidedBeforeEntry: true,
      overshootR: 0.5,
      points: [
        { kind: 'exit', price: 35_500, r: -1.5, pos: 0, outOfRange: false },
        { kind: 'plannedLc', r: -1, pos: 0.2, outOfRange: false },
        { kind: 'entry', price: 36_000, r: 0, pos: 0.6, outOfRange: false },
      ],
    };
    expect(rulerSegments(r).some((g) => g.kind === 'plan' || g.kind === 'over')).toBe(true);
    expect(rulerBands(r)).toEqual([]);
    expect(rulerBands(undefined)).toEqual([]);
  });
});

/** 種つきの乱数（mulberry32） */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('#415 性質: 帯の価格の範囲（seed 41502・300 回）', () => {
  it('計画の帯 = 決めた LC〜イン（入る前に決めたときだけ）・越えた帯 = 決めた LC〜決済（決済が LC を越えたときだけ）', () => {
    const r = rng(41502);
    for (let i = 0; i < 300; i++) {
      const side = r() < 0.5 ? 'L' : 'S';
      const s = side === 'L' ? 1 : -1;
      const entry = Math.round((50 + r() * 100) * 100) / 100;
      const width = Math.round((0.1 + r() * 3) * 100) / 100;
      const lc = Math.round((entry - s * width) * 100) / 100;
      const exitR = -3 + r() * 6;
      const exit = Math.round((entry + s * width * exitR) * 100) / 100;
      const decided = r() < 0.7;
      const t = stored(`p${i}`, {
        side,
        lc,
        lcDecidedBeforeEntry: decided,
        entries: [{ price: entry, quantity: 1_000 }],
        exit: exitAt(exit),
        statementPnlYen: undefined,
      });
      const sm = summarize(t);
      const bands = rulerBands(sm.ruler);
      const where = `${i} ${side} ${entry} / ${lc} / ${exit} ${decided}`;
      const plan = bands.find((b) => b.kind === 'plan');
      const over = bands.find((b) => b.kind === 'over');
      expect(plan !== undefined, where).toBe(decided);
      if (plan)
        expect([plan.lo, plan.hi], where).toEqual([Math.min(lc, entry), Math.max(lc, entry)]);
      const beyond =
        s * (exit - lc) < 0 && sm.ruler?.basis === 'r' && sm.ruler.overshootR !== undefined;
      expect(over !== undefined, where).toBe(
        beyond && rulerSegments(sm.ruler as Ruler).some((g) => g.kind === 'over'),
      );
      if (over) {
        expect([over.lo, over.hi], where).toEqual([Math.min(lc, exit), Math.max(lc, exit)]);
        expect(s * (exit - lc) < 0, where).toBe(true);
      }
      for (const b of bands) expect(b.lo <= b.hi && Number.isFinite(b.lo), where).toBe(true);
    }
  });
});

describe('#415 帯の形（bandGeometry）', () => {
  const y = (p: number) => 100 - (p - 99) * 50; // 99 → 100px・100 → 50px（架空の目盛り）
  const model = { entryIndex: 10, exit: { index: 14 } } as const;
  /** 足 50 本（安値 99.5・高値 100.5。12 本目だけ安値 98.6 = L の LC 99 を初めて越える足） */
  const bars: Bar[] = Array.from({ length: 50 }, (_, i) => ({
    time: i,
    open: 100,
    high: 100.5,
    low: i === 12 ? 98.6 : 99.5,
    close: 100,
  }));
  const band = (kind: 'plan' | 'over', lc: number, far: number, label = 'x'): RulerBand => ({
    kind,
    lo: Math.min(lc, far),
    hi: Math.max(lc, far),
    lc,
    far,
    label,
  });
  it('保有の区間はイン / 決済の足の外の辺（保有の面と同じ座標）・同じ足は足 1 本', () => {
    expect(spanX(10, 14)).toEqual({ x: 80, width: 40 });
    expect(spanX(10, 10)).toEqual({ x: 80, width: 8 });
  });
  it('計画の帯: 横は保有の区間・縦は価格の区間・上下の辺・札「−1R」は LC の辺の内側', () => {
    const g = bandGeometry(band('plan', 99, 100, '−1R'), model, bars, y, 8, 172);
    expect(g).toMatchObject({ x: 80, y: 50, width: 40, height: 50, edges: [50, 100] });
    expect(g?.label).toEqual({ x: 84, y: 93, text: '−1R' });
    expect(g?.mark).toBeUndefined();
  });
  it('越えた帯: 左の辺は LC を初めて越えた足（12）・外側の辺だけ・LC の線の上に印', () => {
    const g = bandGeometry(band('over', 99, 98.6, '0.4R 超え'), model, bars, y, 8, 172);
    expect(g).toMatchObject({ x: 96, width: 24 });
    expect(g?.edges.map((e) => Math.round(e))).toEqual([120]);
    expect(g?.mark).toEqual({ x: 100, y: 100 });
    expect(firstCrossIndex(bars, 10, 14, 99, 'below')).toBe(12);
    expect(firstCrossIndex(bars, 10, 14, 101, 'above')).toBeNull();
  });
  it('帯が低くて札が入らなければ外へ（計画はインの辺の外・越えた帯は決済の辺の外）・面は最低 1px', () => {
    const p = bandGeometry(band('plan', 99.9, 100), model, bars, y, 8, 172);
    expect(p?.height).toBeCloseTo(5);
    expect(p?.label?.y).toBeCloseTo(43); // イン 100 = 50px の上 7px
    const thin = bandGeometry(band('plan', 99.999, 100), model, bars, y, 8, 172);
    expect(thin?.height).toBe(1);
    const o = bandGeometry(band('over', 99, 98.9), model, bars, y, 8, 172);
    expect(o?.label?.y).toBeCloseTo(112); // 決済 98.9 = 105px の下 7px
  });
  it('保有が足 2 本までか 40px より狭ければ札なし（イン・決済の足に重なる。#441 のデザインレビュー 3）', () => {
    const label = (index: number, pitch: number) =>
      (['plan', 'over'] as const).map(
        (k) =>
          bandGeometry(band(k, 99, 98.6), { ...model, exit: { index } }, bars, y, 8, 172, pitch)
            ?.label?.text,
      );
    expect(label(10, 8)).toEqual([undefined, undefined]);
    expect(label(11, 32)).toEqual([undefined, undefined]);
    expect(label(14, 4)).toEqual([undefined, undefined]);
    expect(label(14, 8)).toEqual(['x', 'x']);
  });
  it('決済の印が無ければ最後の足まで・決済 ＜ エントリー・エントリーの足なしは描かない', () => {
    const b = band('plan', 99, 100);
    expect(bandGeometry(b, { entryIndex: 10, exit: null }, bars, y, 8, 172)?.width).toBe(320);
    expect(bandGeometry(b, { entryIndex: 10, exit: { index: 9 } }, bars, y, 8, 172)).toBeNull();
    expect(bandGeometry(b, { entryIndex: null, exit: null }, bars, y, 8, 172)).toBeNull();
  });
  it('図の外は切る（切られた辺は引かない）・全部が外なら描かない（値幅は帯で広げない）', () => {
    const g = bandGeometry(band('over', 99, 97), model, bars, y, 8, 172);
    expect(g).toMatchObject({ y: 100, height: 72, edges: [] });
    expect(bandGeometry(band('over', 102, 101), model, bars, y, 8, 172)).toBeNull();
  });
});

describe('#415 単独の判定のカードを出す取引（詳細の帯の条件）', () => {
  it('まとまりなし・崩れたまとまりは出す、読み込み中・失敗・まとまりの判定は出さない', () => {
    expect(singleVerdictShown(undefined)).toBe(true);
    expect(singleVerdictShown({ phase: 'none' })).toBe(true);
    expect(singleVerdictShown({ phase: 'loading' })).toBe(false);
    expect(singleVerdictShown({ phase: 'failed' })).toBe(false);
    const ready = (kind: 'ok' | 'broken') =>
      ({ phase: 'ready', state: { kind }, byId: new Map() }) as unknown as Parameters<
        typeof singleVerdictShown
      >[0];
    expect(singleVerdictShown(ready('broken'))).toBe(true);
    expect(singleVerdictShown(ready('ok'))).toBe(false);
  });
});
