// オプションのポジションの足ごとのプレミアムの推移（Issue #464・設計書 C142・ADR-0041）の純関数。含み損益のために読んだ 1 時間ごとの気配
// （option-open-pnl.ts と同じもの）を、足ごとの線と約定の印に並べる。表示だけ。判定・R・集計に使わず、保存しない。
// - 値は気配の仲値そのもの。気配の無い時間は線を切る（立会の端の時間だけは切らない。#473）。含み損益の計算で安い足を 0 や直前の値とみなす決まりは使わない
// - 横軸は、保有の間に気配を見た時間と、立会なのに気配を見ていない時間（場所を空ける）。立会の無い時間は詰める。左の端 0 = 最初に建てた
//   時刻、右の端 1 = 最後に決済した時刻
// - 同じ限月・P / C・行使価格・売買の足は 1 本にまとめる（同じ値の破線を重ねると実線に見える）。印は足ごと
// 値 = 気配の値（円）、時刻 = エポックのミリ秒。丸めない。I/O・現在時刻・乱数なし
import { missedHours, type OptionPosition, type OptionQuotes } from './option-open-pnl';
import type { Leg } from './trade';

const HOUR_MS = 3_600_000;

/** 線 1 本 = 同じ契約の同じ売買 */
export interface PremiumLine {
  readonly key: string;
  /** YYYY-MM */
  readonly month: string;
  readonly optionType: 'P' | 'C';
  readonly strike: number;
  readonly side: Leg['side'];
  /** 枚数の合計 */
  readonly quantity: number;
  readonly fills: readonly {
    readonly open: { readonly time: number; readonly price: number };
    readonly close: { readonly time: number; readonly price: number };
    readonly expired: boolean;
    readonly quantity: number;
    readonly legId: string;
  }[];
}

/** その時刻の様子: 値（仲値）/ none = 持っているが気配なし / before = まだ建てていない / after = 決済済み / flat = 決済した後、同じ契約を建て直すまで */
export type PremiumAt = number | 'none' | 'before' | 'after' | 'flat';

export interface PremiumChart {
  /** 選べる時刻（1 時間に 1 つ・時刻の順。x は 0〜1） */
  readonly hours: readonly { readonly time: number; readonly x: number }[];
  /** lines と同じ並び。at は hours と同じ並び */
  readonly series: readonly {
    readonly at: readonly PremiumAt[];
    /** つないでよい点の並びごと */
    readonly runs: readonly (readonly { readonly x: number; readonly price: number }[])[];
    readonly marks: readonly {
      readonly kind: 'entry' | 'exit';
      readonly x: number;
      readonly price: number;
    }[];
  }[];
}

const hourOf = (time: number) => Math.floor(time / HOUR_MS);

/**
 * 立会の端の時間: 日本時間の 5〜8 時台（夜の立会の終わり〜日中の立会の始まり）と 16 時台（日中と夜の間）。売値か買値の片方しか無い
 * ことが多く、毎朝線が切れてしまうので、気配が無いだけなら線を切らない（#473）。値があればそのまま使う
 */
const isEdge = (hour: number): boolean => {
  const jst = (hour + 9) % 24;
  return (jst >= 5 && jst <= 8) || jst === 16;
};

/** 気配を読む前に記録だけで決まる、線の一覧（足の並びの順） */
export function premiumLines(p: OptionPosition, legs: readonly Leg[]): readonly PremiumLine[] {
  const out = new Map<string, PremiumLine>();
  for (const l of legs) {
    const held = p.legs.find((x) => x.id === l.id);
    if (!held) continue;
    const key = [held.month, l.optionType, l.strike, l.side].join('/');
    const { open, close } = held;
    const fill = {
      open,
      close,
      expired: l.exit.kind === 'expired',
      quantity: l.quantity,
      legId: l.id,
    };
    const line = out.get(key);
    out.set(key, {
      key,
      month: held.month,
      optionType: l.optionType,
      strike: l.strike,
      side: l.side,
      quantity: (line?.quantity ?? 0) + l.quantity,
      fills: [...(line?.fills ?? []), fill],
    });
  }
  return [...out.values()];
}

const isHeldAt = ({ fills }: PremiumLine, time: number): boolean =>
  fills.some((f) => f.open.time < time && time < f.close.time);

/** 線の気配（同じ契約の足には同じ気配が返る） */
const pointsOf = ({ fills }: PremiumLine, quotes: OptionQuotes) =>
  quotes.legs.find((q) => q.id === fills[0]?.legId)?.points ?? [];

/** a〜b の間に、どの足も持っていない時があるか（1 時間の中で決済して建て直したときも線をつながない） */
const isFlatBetween = ({ fills }: PremiumLine, a: number, b: number): boolean =>
  fills.some(
    (f) =>
      a < f.close.time &&
      f.close.time < b &&
      !fills.some((o) => o.open.time <= f.close.time && f.close.time < o.close.time),
  );

/** 気配 → 図の形（持っている間の仲値が 1 つも無ければ null） */
export function premiumChart(
  p: OptionPosition,
  lines: readonly PremiumLine[],
  quotes: OptionQuotes,
): PremiumChart | null {
  const [from, to] = [hourOf(p.entry), hourOf(p.exit)];
  /** 持っている足のどれかに仲値のある時間 */
  const priced = new Set(
    lines.flatMap((line) =>
      pointsOf(line, quotes)
        .filter((q) => q.mid !== null && isHeldAt(line, q.time))
        .map((q) => hourOf(q.time)),
    ),
  );
  const market = [
    // 端の時間は、どの足にも値が無ければ場所を取らない
    ...quotes.times.filter((t) => !isEdge(hourOf(t)) || priced.has(hourOf(t))),
    ...missedHours(p, quotes.times)
      .filter((h) => !isEdge(h))
      .map((h) => (h + 1) * HOUR_MS - 1),
  ]
    .filter((t) => hourOf(t) >= from && hourOf(t) <= to)
    .sort((a, b) => a - b);
  const index = new Map(market.map((t, i) => [hourOf(t), i]));
  /** 立会の無い時間を詰めた横の位置（時間の番号 + 時間の中の割合） */
  const place = (time: number): number => {
    const h = hourOf(time);
    const i = index.get(h);
    return i === undefined
      ? market.filter((t) => hourOf(t) < h).length
      : i + (time % HOUR_MS) / HOUR_MS;
  };
  const start = place(p.entry);
  const span = place(p.exit) - start;
  if (!(span > 0)) return null;
  const x = (time: number) => Math.min(1, Math.max(0, (place(time) - start) / span));
  const hours = market
    .filter((time) => p.entry < time && time < p.exit)
    .map((time) => ({ time, x: x(time) }));

  const series = lines.map((line) => {
    const mids = new Map(pointsOf(line, quotes).map((q) => [hourOf(q.time), q]));
    const runs: { x: number; price: number }[][] = [];
    let run: { x: number; price: number }[] | null = null;
    let last = p.entry;
    const at = hours.map(({ time: seen }): PremiumAt => {
      const q = mids.get(hourOf(seen));
      const time = q?.time ?? seen;
      const isHeld = isHeldAt(line, time);
      if (!isHeld || !q || q.mid === null) {
        // 端の時間に気配が無いだけなら、前後の値をつなぐ
        if (!isHeld || !isEdge(hourOf(time))) run = null;
        if (isHeld) return 'none';
        if (line.fills.every((f) => f.open.time >= time)) return 'before';
        return line.fills.every((f) => f.close.time <= time) ? 'after' : 'flat';
      }
      if (isFlatBetween(line, last, time)) run = null;
      last = time;
      if (run === null) {
        run = [];
        runs.push(run);
      }
      run.push({ x: x(time), price: q.mid });
      return q.mid;
    });
    const marks = line.fills.flatMap((f) => [
      { kind: 'entry' as const, x: x(f.open.time), price: f.open.price },
      { kind: 'exit' as const, x: x(f.close.time), price: f.close.price },
    ]);
    return { at, runs, marks };
  });
  return series.some((s) => s.runs.length > 0) ? { hours, series } : null;
}
