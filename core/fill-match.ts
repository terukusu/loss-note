// 約定の履歴の新規と決済の約定を取引に組む純関数（Issue #364・設計書 7.5・C107）。AI を使わない決まった規則。
// - 鍵（銘柄）と建玉の向き（L / S）ごとに、時刻の順に、決済の約定を古い新規の約定から数量で当てる（FIFO）
// - 並び = (分, 新規 0 / 決済 1, 選んだ画像の順, 画像の中の上からの順)。同じ分の新規と決済は新規を先に数える（新しい順に並ぶ
//   画面で、同じ分に建てて決済した取引を「建てた約定が見つからない決済」にしない）
// - 決済の約定 1 行 = 1 取引。当てた新規の約定がその取引のエントリー（新規の行 1 つにつき 1 つ・数量は当てた分）
// - 当てる新規の数量が足りない決済の行は行ごと orphans（新規は減らさない。一部だけ当てると明細の損益と数量が食い違う）
// - 最後に残りが 0 より大きい新規は held（範囲の終わりで保有中）
// - 手数料: エントリーの手数料 = 新規の手数料 × 当てた数量 ÷ 新規の数量（その新規の最後の当ては残りの額 = 合計を保つ）。
//   取引の手数料 = 決済の手数料 + エントリーの手数料の和。どれか 1 つでも読めない（null）なら取引の手数料は null（読めた分だけの和で少なく入れない）。丸めない
// - 重なりの除き方（dedupeFills）: 鍵ごとの行の数 = 画像ごとの数の最大（違う画像の同じ行は 1 行・同じ画像の 2 行は 2 行）
// 時刻・乱数・DOM・通信を持たない。
import { TOL } from './numeric';
import type { ExitOrderType, Side } from './trade';

/** 約定の 1 行（呼ぶ側が組めない行を除き、鍵・向き・分を決めてから渡す。quantity > 0 かつ有限） */
export interface Fill {
  /** 呼ぶ側の行の番号（結果はこれで行を指す） */
  readonly ref: number;
  /** 組む鍵（銘柄） */
  readonly key: string;
  readonly action: 'open' | 'close';
  /** 建玉の向き（新規買 = L・新規売 = S・決済売 = L・決済買 = S） */
  readonly side: Side;
  /** 約定の時刻（epoch の分 = ms / 60000 の切り捨て） */
  readonly minute: number;
  readonly price: number | null;
  readonly quantity: number;
  /** 手数料の合計（行の通貨のまま。読めなければ null） */
  readonly fee: number | null;
  readonly pnl: number | null;
  readonly orderType: ExitOrderType;
  /** 並びの補い: [選んだ画像の順, 画像の中の上からの順] */
  readonly order: readonly [number, number];
}

export interface MatchedEntry {
  /** 新規の行の ref */
  readonly ref: number;
  readonly quantity: number;
  readonly fee: number | null;
}

export interface MatchedTrade {
  readonly key: string;
  readonly side: Side;
  /** 決済の行の ref */
  readonly close: number;
  /** 当てた新規（古い順） */
  readonly entries: readonly MatchedEntry[];
  readonly quantity: number;
  readonly fee: number | null;
}

export interface MatchResult {
  /** 決済の並び（分 → 画像の順 → 上からの順）の順 */
  readonly trades: readonly MatchedTrade[];
  /** 残りのある新規（保有中）。並びの順 */
  readonly held: readonly { readonly ref: number; readonly remaining: number }[];
  /** 当てる新規が見つからない・足りない決済の行の ref。並びの順 */
  readonly orphans: readonly number[];
}

/** 引き算の結果を 15 桁にそろえる（0.1 ロットの引き算の誤差を残さない） */
const round15 = (x: number) => Number(x.toPrecision(15));
/** 数量の誤差の幅 */
const tolOf = (q: number) => TOL * Math.max(1, Math.abs(q));

const sortKey = (f: Fill): readonly number[] => [
  f.minute,
  f.action === 'open' ? 0 : 1,
  f.order[0],
  f.order[1],
];

function compareFills(a: Fill, b: Fill): number {
  const ka = sortKey(a);
  const kb = sortKey(b);
  for (let i = 0; i < ka.length; i++) {
    const d = (ka[i] as number) - (kb[i] as number);
    if (d !== 0) return d;
  }
  return a.ref - b.ref;
}

interface Open {
  readonly fill: Fill;
  remaining: number;
  /** それまでに割った手数料 */
  allocated: number;
}

export function matchFills(fills: readonly Fill[]): MatchResult {
  const sorted = [...fills].sort(compareFills);
  const queues = new Map<string, Open[]>();
  const opens: Open[] = [];
  const trades: { readonly trade: MatchedTrade; readonly at: Fill }[] = [];
  const orphans: Fill[] = [];
  for (const f of sorted) {
    const qk = `${f.side}\u0000${f.key}`;
    let q = queues.get(qk);
    if (!q) {
      q = [];
      queues.set(qk, q);
    }
    if (f.action === 'open') {
      const o: Open = { fill: f, remaining: f.quantity, allocated: 0 };
      q.push(o);
      opens.push(o);
      continue;
    }
    const available = round15(q.reduce((s, o) => s + o.remaining, 0));
    if (available < f.quantity - tolOf(f.quantity)) {
      orphans.push(f);
      continue;
    }
    let need = f.quantity;
    const entries: MatchedEntry[] = [];
    while (need > tolOf(f.quantity) && q.length > 0) {
      const o = q[0] as Open;
      const take = Math.min(o.remaining, need);
      const left = round15(o.remaining - take);
      const last = left <= tolOf(o.fill.quantity);
      let fee: number | null = null;
      if (o.fill.fee !== null) {
        fee = last ? o.fill.fee - o.allocated : (o.fill.fee * take) / o.fill.quantity;
        o.allocated += fee;
      }
      entries.push({ ref: o.fill.ref, quantity: take, fee });
      o.remaining = last ? 0 : left;
      if (last) q.shift();
      need = round15(need - take);
    }
    // 読めない手数料（null）が 1 つでもあれば取引の手数料は null（読めた分だけの和で少なく保存しない。#364 のレビュー N4）
    const parts = [f.fee, ...entries.map((e) => e.fee)];
    const fees = parts.some((x) => x === null) ? [] : (parts as number[]);
    trades.push({
      at: f,
      trade: {
        key: f.key,
        side: f.side,
        close: f.ref,
        entries,
        quantity: f.quantity,
        fee: fees.length === 0 ? null : fees.reduce((s, x) => s + x, 0),
      },
    });
  }
  return {
    trades: trades.map((t) => t.trade),
    held: opens
      .filter((o) => o.remaining > 0)
      .map((o) => ({ ref: o.fill.ref, remaining: o.remaining })),
    orphans: orphans.map((f) => f.ref),
  };
}

/**
 * 画像ごとの行の並び → 重なりを除いた行（違う画像の同じ鍵の行は、画像ごとの数の最大だけ残す。残すのは最初に出た画像の行から）。
 * 戻りは (画像, 行) の順
 */
export function dedupeFills<T>(
  images: readonly (readonly T[])[],
  keyOf: (row: T) => string,
): { readonly row: T; readonly image: number; readonly index: number }[] {
  const max = new Map<string, number>();
  for (const rows of images) {
    const count = new Map<string, number>();
    for (const r of rows) {
      const k = keyOf(r);
      count.set(k, (count.get(k) ?? 0) + 1);
    }
    for (const [k, n] of count) max.set(k, Math.max(max.get(k) ?? 0, n));
  }
  const kept = new Map<string, number>();
  const out: { row: T; image: number; index: number }[] = [];
  images.forEach((rows, image) => {
    rows.forEach((row, index) => {
      const k = keyOf(row);
      const n = kept.get(k) ?? 0;
      if (n >= (max.get(k) ?? 0)) return;
      kept.set(k, n + 1);
      out.push({ row, image, index });
    });
  });
  return out;
}
