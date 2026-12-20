// 約定の履歴の新規と決済の約定を取引に組む純関数（Issue #364・設計書 7.5・C107）。AI を使わない決まった規則。
// - 鍵（銘柄）と建玉の向き（L / S）ごとに、時刻の順に、決済の約定を古い新規の約定から数量で当てる（FIFO）
// - 並び = (分, 新規 0 / 決済 1, 選んだ画像の順, 画像の中の上からの順)。同じ分の新規と決済は新規を先に数える（新しい順に並ぶ
//   画面で、同じ分に建てて決済した取引を「建てた約定が見つからない決済」にしない）
// - 決済の約定 1 行 = 1 取引。当てた新規の約定がその取引のエントリー（新規の行 1 つにつき 1 つ・数量は当てた分）
// - 当てる新規の数量が足りない決済の行は行ごと orphans（新規は減らさない。一部だけ当てると明細の損益と数量が食い違う）
// - 最後に残りが 0 より大きい新規は held（範囲の終わりで保有中）
// - 手数料: エントリーの手数料 = 新規の手数料 × 当てた数量 ÷ 新規の数量（その新規の最後の当ては残りの額 = 合計を保つ）。
//   取引の手数料 = 決済の手数料 + エントリーの手数料の和。どれか 1 つでも読めない（null）なら取引の手数料は null（読めた分だけの和で少なく入れない）。丸めない
// - 建玉の指定（Issue #392・C107 の FIFO の例外）: 決済の行が「どの新規の建玉を決済したか」（lot = 新規建日・新規建単価・
//   新規建手数料）を持つときは、同じ列の残りのある新規のうち、取引日（day）= 新規建日かつ価格が誤差の内で新規建単価に等しいもの
//   （並びの順 = 古い順。決済の分より後の新規はまだ列に無い）だけから当てる。足りなければ行ごと orphans（新規は減らさない）。
//   新規建日・新規建単価のどちらかが読めなければ orphans。エントリーの手数料 = 新規建手数料 × 当てた数量 ÷ 決済の数量
//   （その決済の最後のエントリーは残りの額。新規建手数料が読めなければ null）。lot の無い決済は FIFO のまま
// - 移す（Issue #393・C117 の現引）: action = move の行は、鍵の列（移す元）から FIFO と同じ取り方で数量を外し、外した分を移す先の
//   列（to。向きは同じ）の後ろに新規として積む（ref・価格・日・分は元の新規のまま・数量 = 外した分・手数料 = 元の新規の割り振りの分 +
//   移す行の手数料 × 外した分 ÷ 移す行の数量（移す行の最後の当ては残りの額）。どちらかが読めなければ null）。取引にしない。外す
//   数量が足りなければ行ごと orphans（何も移さない）。並びの 2 つ目は 新規 0 / 移す 1 / 決済 2（同じ分は新規 → 移す → 決済。移す
//   先の列から見れば移すは新規なので新規の側に寄せ、同じ分の決済より先に数える）。移した新規の残りは held に別の 1 件で入る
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
  /** move = 鍵の列から to の列へ建玉を移す（現引。#393） */
  readonly action: 'open' | 'close' | 'move';
  /** 移す先の列の鍵（move の行だけ） */
  readonly to?: string;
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
  /** 新規の行の取引日（YYYY-MM-DD。建玉の指定で当てるときに見る。#392） */
  readonly day?: string;
  /** 決済の行が指す建玉（#392。無ければ FIFO） */
  readonly lot?: FillLot;
}

/** 決済の行が指す新規の建玉（約定の履歴の CSV の 新規建日・新規建単価・新規建手数料 + 新規建消費税。#392） */
export interface FillLot {
  /** 新規建日（YYYY-MM-DD = 新規の行の取引日。読めなければ null） */
  readonly day: string | null;
  readonly price: number | null;
  /** この決済の行の新規の分の手数料（読めなければ null） */
  readonly fee: number | null;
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
  f.action === 'open' ? 0 : f.action === 'move' ? 1 : 2,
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
    if (f.lot !== undefined) {
      const trade = matchLot(f, f.lot, q);
      if (trade === null) orphans.push(f);
      else trades.push({ at: f, trade });
      continue;
    }
    const available = round15(q.reduce((s, o) => s + o.remaining, 0));
    if (available < f.quantity - tolOf(f.quantity)) {
      orphans.push(f);
      continue;
    }
    const taken = takeFifo(q, f.quantity);
    if (f.action === 'move') {
      moveTo(f, taken, queues, opens);
      continue;
    }
    const entries: MatchedEntry[] = taken.map((t) => ({
      ref: t.open.fill.ref,
      quantity: t.quantity,
      fee: t.fee,
    }));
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

/** 列の先頭（古い順）から数量を外す（呼ぶ側が足りることを確かめてある）。外した新規ごとの数量と割り振った手数料 */
function takeFifo(
  q: Open[],
  quantity: number,
): { readonly open: Open; readonly quantity: number; readonly fee: number | null }[] {
  let need = quantity;
  const out: { open: Open; quantity: number; fee: number | null }[] = [];
  while (need > tolOf(quantity) && q.length > 0) {
    const o = q[0] as Open;
    const take = Math.min(o.remaining, need);
    const left = round15(o.remaining - take);
    const last = left <= tolOf(o.fill.quantity);
    let fee: number | null = null;
    if (o.fill.fee !== null) {
      fee = last ? o.fill.fee - o.allocated : (o.fill.fee * take) / o.fill.quantity;
      o.allocated += fee;
    }
    out.push({ open: o, quantity: take, fee });
    o.remaining = last ? 0 : left;
    if (last) q.shift();
    need = round15(need - take);
  }
  return out;
}

/**
 * 移す行（#393）: 外した新規ごとに、移す先の列の後ろへ新規を積む（ref・価格・日・分は元のまま・数量 = 外した分・手数料 = 元の
 * 新規の割り振りの分 + 移す行の手数料の割り振りの分。移す行の最後の当ては残りの額）
 */
function moveTo(
  f: Fill,
  taken: readonly { readonly open: Open; readonly quantity: number; readonly fee: number | null }[],
  queues: Map<string, Open[]>,
  opens: Open[],
): void {
  const dk = `${f.side}\u0000${f.to ?? f.key}`;
  let dest = queues.get(dk);
  if (!dest) {
    dest = [];
    queues.set(dk, dest);
  }
  let moveLeft = f.fee;
  taken.forEach((t, i) => {
    let moveFee: number | null = null;
    if (f.fee !== null && moveLeft !== null) {
      moveFee = i === taken.length - 1 ? moveLeft : (f.fee * t.quantity) / f.quantity;
      moveLeft -= moveFee;
    }
    const src = t.open.fill;
    const fill: Fill = {
      ...src,
      key: f.to ?? f.key,
      action: 'open',
      quantity: t.quantity,
      fee: t.fee === null || moveFee === null ? null : t.fee + moveFee,
    };
    const o: Open = { fill, remaining: t.quantity, allocated: 0 };
    (dest as Open[]).push(o);
    opens.push(o);
  });
}

/** 価格が誤差の内で等しいか */
const samePrice = (a: number, b: number) => Math.abs(a - b) <= TOL * Math.max(1, Math.abs(b));

/**
 * 建玉の指定のある決済の行を当てる（#392）。当てる新規は取引日 = 新規建日・価格 = 新規建単価の残りのある新規（列の順 = 古い順）。
 * 足りない・指定が読めなければ null（新規は減らさない）。当てた新規は残りを減らし、0 になったら列から外す
 */
function matchLot(f: Fill, lot: FillLot, q: Open[]): MatchedTrade | null {
  const { day, price } = lot;
  if (day === null || price === null) return null;
  const hits = q.filter(
    (o) => o.fill.day === day && o.fill.price !== null && samePrice(o.fill.price, price),
  );
  const available = round15(hits.reduce((s, o) => s + o.remaining, 0));
  if (available < f.quantity - tolOf(f.quantity)) return null;
  let need = f.quantity;
  const taken: { o: Open; take: number }[] = [];
  for (const o of hits) {
    if (need <= tolOf(f.quantity)) break;
    const take = Math.min(o.remaining, need);
    taken.push({ o, take });
    need = round15(need - take);
  }
  let feeLeft = lot.fee;
  const entries: MatchedEntry[] = taken.map(({ o, take }, i) => {
    let fee: number | null = null;
    if (lot.fee !== null && feeLeft !== null) {
      fee = i === taken.length - 1 ? feeLeft : (lot.fee * take) / f.quantity;
      feeLeft -= fee;
      o.allocated += fee;
    }
    const left = round15(o.remaining - take);
    o.remaining = left <= tolOf(o.fill.quantity) ? 0 : left;
    return { ref: o.fill.ref, quantity: take, fee };
  });
  for (let i = q.length - 1; i >= 0; i--) if ((q[i] as Open).remaining === 0) q.splice(i, 1);
  const parts = [f.fee, ...entries.map((e) => e.fee)];
  const fee = parts.some((x) => x === null) ? null : (parts as number[]).reduce((s, x) => s + x, 0);
  return { key: f.key, side: f.side, close: f.ref, entries, quantity: f.quantity, fee };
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
