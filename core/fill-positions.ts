// 約定の履歴のオプションの約定を足に組み、足をポジションにまとめる純関数（Issue #377・設計書 7.5・C109）。AI を使わない決まった規則。
// - 足の組（legsOfMatch）: 呼ぶ側が鍵 = 銘柄 + 限月 + P / C + 行使価格、建玉の向き = 足の売買（新規買・決済売 = 買いの足、
//   新規売・決済買 = 売りの足）で core/fill-match.ts の matchFills に通した結果を受け取る。当てた 1 組（決済の行 × 当てた新規 1 つ）
//   = 足 1 本（枚数 = 当てた数量・建値 = 新規の価格・決済値 = 決済の価格・時刻はそれぞれの約定の時刻）。1 本の新規を 2 回に分けて
//   決済すれば足 2 本（足の決済の時刻は 1 つ）
// - 残りのある新規（matchFills の held）は、限月の SQ の日の日本時間 9 時（sqOpenOf）が範囲の終わり以前なら満期で消滅の足
//   （枚数 = 残り・決済値 0・決済の時刻 = SQ の日の日本時間の終わり sqEndOf = C54 の保存の形）、ほかは保有中の足（R3）
// - ポジション（groupLegs。C134。C109 の「建玉が 0 になるまで」を上書き）: 同じ銘柄（group）の足を、近い時刻のつながりでまとめる。
//   同じ期間に持っていただけでは 1 件にしない（別の狙いの足が混ざる）
//   1. 同時に持っていて、建てた時刻が NEAR_ENTRY 分以内
//   2. 同時に持っていて、決済の約定の時刻が NEAR_EXIT 分以内（満期で消滅は手を動かした決済ではないので見ない）
//   3. ロール: 決済と新規が NEAR_EXIT 分以内・売買と P / C が同じ・行使価格か限月が違う（同じ物の建て直しは別の件）
//   4. 売りの足を裸で残さない: 自分の件の中に相手の買い（同じ P / C・限月が同じか先）を持たない時間に、別の件の相手の買いと
//      NEAR_ENTRY 分を超えて同時に持っていれば、建てた時刻がいちばん近いその買いの件と 1 件にする（枚数は見ない）。足が 11 本
//      以上（MAX_LEGS 超え。分割はまとめて数える）になる件とは 1 件にしない = 長く持った売りが、間の買いをすべて集めて
//      取り込めなくなるのを防ぐ（つなげられる中でいちばん近い件を選ぶ）。保有中の足がある売りの件には、保有中の足の無い件を
//      つなげない（保有中の件は取り込まないので、決済済みの買いまで取り込めなくなる。#456）
// - 同じ約定の分割（bundleLegs。C134）: 建てた分・建値・決済の分・決済値まで同じ足は 1 本に見せる・保存する
// - 手数料: 足の新規の分は matchFills の割り振り（当てた数量の割合・最後は残り）。満期で消えた・保有中の足は新規の手数料 − 割り振った分
//   （建玉の指定で当てた新規（#392）だけ 0 未満にしない: 割り振りは決済の行の新規建手数料で、会社の丸めで新規の行の手数料を
//   超え得る。FIFO の割り振りは新規の行の手数料の割合なので超えず、負の手数料（読み違い）は負のまま本文の検査で止める）
// 時刻・乱数・DOM・通信を持たない（範囲の終わりは引数）。
import { sqEndOf, sqOpenOf } from './contract-month';
import type { Fill, MatchResult } from './fill-match';
import { MAX_LEGS } from './option';
import type { LegSide } from './trade';

const MINUTE = 60_000;

/** オプションの約定の 1 行（matchFills に渡す Fill に、ポジションの単位・時刻・足の欄を足したもの） */
export interface OptionFill extends Fill {
  /** ポジションをまとめる単位（銘柄の鍵。Fill.key = group + 限月 + P / C + 行使価格） */
  readonly group: string;
  /** 約定の時刻（epoch ms） */
  readonly ms: number;
  readonly option: {
    /** YYYY-MM */
    readonly contractMonth: string;
    readonly optionType: 'P' | 'C';
    readonly strike: number;
  };
}

export type FillLegKind = 'closed' | 'expired' | 'held';

/** 組んだ足 1 本 */
export interface FillLeg {
  /** 足の鍵（新規の行の ref と決済の行の ref。満期で消滅・保有中は決済の側が x） */
  readonly key: string;
  readonly group: string;
  /** 新規の行の ref */
  readonly open: number;
  /** 決済の行の ref（満期で消滅・保有中は null） */
  readonly close: number | null;
  readonly kind: FillLegKind;
  readonly side: LegSide;
  readonly optionType: 'P' | 'C';
  readonly contractMonth: string;
  readonly strike: number;
  readonly quantity: number;
  readonly entry: { readonly price: number | null; readonly time: number };
  /** 決済値と時刻（満期で消滅 = 0 と SQ の日の終わり、保有中 = 無し） */
  readonly exit: { readonly price: number | null; readonly time: number } | null;
  /** 新規の行の手数料のうちこの足の分（読めなければ null） */
  readonly entryFee: number | null;
  /** 建玉から出る時刻（分。満期で消える足は SQ の日の 9 時、保有中は Infinity） */
  readonly until: number;
  /** 並びの補い（新規の行の [画像の順, 上からの順]） */
  readonly order: readonly [number, number];
}

/** 足のまとまり 1 つ */
export interface FillPosition {
  readonly group: string;
  /** 建てた順（建てた分 → 新規の行の並び → 決済の分） */
  readonly legs: readonly FillLeg[];
  /** 最初の足を建てた時刻（分） */
  readonly start: number;
  /** 最後の足が建玉から出た時刻（分。保有中の足があれば Infinity） */
  readonly end: number;
}

const minuteOf = (ms: number) => Math.floor(ms / MINUTE);

/**
 * matchFills の結果 → 足（満期で消滅・保有中の足を含む）。fills は matchFills に渡した行（ref = 配列の位置）。
 * rangeEnd = 範囲の終わり（この取り込みで読めたすべての約定の行の時刻の最大。epoch ms）
 */
export function legsOfMatch(
  match: MatchResult,
  fills: readonly OptionFill[],
  rangeEnd: number,
): FillLeg[] {
  const byRef = new Map(fills.map((f) => [f.ref, f]));
  const get = (ref: number) => byRef.get(ref) as OptionFill;
  /** 新規の行ごとに割り振った手数料の和 */
  const allocated = new Map<number, number>();
  /** 建玉の指定（決済の行の lot）で当てた新規の行 */
  const byLot = new Set<number>();
  const out: FillLeg[] = [];
  const base = (open: OptionFill) => ({
    group: open.group,
    open: open.ref,
    side: (open.side === 'L' ? 'buy' : 'sell') as LegSide,
    optionType: open.option.optionType,
    contractMonth: open.option.contractMonth,
    strike: open.option.strike,
    entry: { price: open.price, time: open.ms },
    order: open.order,
  });
  for (const t of match.trades) {
    const close = get(t.close);
    for (const e of t.entries) {
      const open = get(e.ref);
      if (e.fee !== null) allocated.set(e.ref, (allocated.get(e.ref) ?? 0) + e.fee);
      if (close.lot !== undefined) byLot.add(e.ref);
      out.push({
        ...base(open),
        key: `${open.ref}:${close.ref}`,
        close: close.ref,
        kind: 'closed',
        quantity: e.quantity,
        exit: { price: close.price, time: close.ms },
        entryFee: e.fee,
        until: minuteOf(close.ms),
      });
    }
  }
  for (const h of match.held) {
    const open = get(h.ref);
    const sqOpen = sqOpenOf(open.option.contractMonth);
    const sqEnd = sqEndOf(open.option.contractMonth);
    const expired = sqOpen !== undefined && sqEnd !== undefined && sqOpen <= rangeEnd;
    const left = open.fee === null ? null : open.fee - (allocated.get(open.ref) ?? 0);
    const fee = left !== null && byLot.has(open.ref) ? Math.max(0, left) : left;
    out.push({
      ...base(open),
      key: `${open.ref}:x`,
      close: null,
      kind: expired ? 'expired' : 'held',
      quantity: h.remaining,
      exit: expired ? { price: 0, time: sqEnd as number } : null,
      entryFee: fee,
      until: expired ? minuteOf(sqOpen as number) : Number.POSITIVE_INFINITY,
    });
  }
  return out;
}

/** 足の並び（建てた分 → 新規の行の並び → 建玉から出る分 → 鍵） */
export function compareLegs(a: FillLeg, b: FillLeg): number {
  const d =
    minuteOf(a.entry.time) - minuteOf(b.entry.time) ||
    a.order[0] - b.order[0] ||
    a.order[1] - b.order[1] ||
    (a.until === b.until ? 0 : a.until < b.until ? -1 : 1);
  if (d !== 0) return d;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/** 新規どうしを同じ狙いとみなす差（分）。組み合わせは足ごとに注文を出すので、数十分かかることがある */
export const NEAR_ENTRY = 60;
/** 決済どうし・ロールの決済と新規を、続けて出した注文とみなす差（分） */
export const NEAR_EXIT = 10;

const startOf = (l: FillLeg) => minuteOf(l.entry.time);

/** 同時に持っていたか（片方の決済と同じ分にもう片方を建てたのは、同時に持っていたとみなさない） */
function heldTogether(a: FillLeg, b: FillLeg): boolean {
  const as = startOf(a);
  const bs = startOf(b);
  return as === bs || a.until === b.until || !(a.until <= bs || b.until <= as);
}

/** a を決済して b を建てたロールか */
const isRoll = (a: FillLeg, b: FillLeg): boolean =>
  a.kind === 'closed' &&
  Math.abs(startOf(b) - a.until) <= NEAR_EXIT &&
  startOf(b) > startOf(a) &&
  a.side === b.side &&
  a.optionType === b.optionType &&
  (a.strike !== b.strike || a.contractMonth !== b.contractMonth);

function isLinked(a: FillLeg, b: FillLeg): boolean {
  if (heldTogether(a, b)) {
    if (Math.abs(startOf(a) - startOf(b)) <= NEAR_ENTRY) return true;
    if (a.kind === 'closed' && b.kind === 'closed' && Math.abs(a.until - b.until) <= NEAR_EXIT)
      return true;
  }
  return isRoll(a, b) || isRoll(b, a);
}

/** 買いの足が売りの足の相手になるか（同じ P / C で、売りの限月まで残る） */
const covers = (buy: FillLeg, sell: FillLeg): boolean =>
  buy.side === 'buy' &&
  buy.optionType === sell.optionType &&
  (sqOpenOf(buy.contractMonth) ?? 0) >= (sqOpenOf(sell.contractMonth) ?? 0);

/** 売りの足が、件の中に相手の買いを持たない時間（分の区間） */
function nakedSpans(sell: FillLeg, mates: readonly FillLeg[]): (readonly [number, number])[] {
  const out: (readonly [number, number])[] = [];
  let from = startOf(sell);
  const buys = mates.filter((b) => covers(b, sell)).sort((a, b) => startOf(a) - startOf(b));
  for (const b of buys) {
    if (startOf(b) >= sell.until) break;
    if (startOf(b) > from) out.push([from, startOf(b)]);
    from = Math.max(from, b.until);
  }
  if (from < sell.until) out.push([from, sell.until]);
  return out;
}

/** 足 → ポジション（銘柄ごと。上の 1〜4）。並びは最初の足を建てた時刻の順（同じなら銘柄の鍵の順） */
export function groupLegs(legs: readonly FillLeg[]): FillPosition[] {
  const byGroup = new Map<string, FillLeg[]>();
  for (const l of legs) {
    const g = byGroup.get(l.group);
    if (g) g.push(l);
    else byGroup.set(l.group, [l]);
  }
  const out: FillPosition[] = [];
  for (const [group, list] of byGroup) {
    for (const c of clusterLegs([...list].sort(compareLegs))) {
      out.push({
        group,
        legs: c,
        start: startOf(c[0] as FillLeg),
        end: c.reduce((m, l) => Math.max(m, l.until), Number.NEGATIVE_INFINITY),
      });
    }
  }
  return out.sort(
    (a, b) => a.start - b.start || (a.group < b.group ? -1 : a.group > b.group ? 1 : 0),
  );
}

/** 並べた足 → つながりごとの足（どれも並びの順を保つ） */
function clusterLegs(legs: readonly FillLeg[]): FillLeg[][] {
  const parent = legs.map((_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r] as number;
    parent[i] = r;
    return r;
  };
  /** 1 つにまとめる（根は小さい番号）。もう同じなら false */
  const union = (i: number, j: number): boolean => {
    const a = find(i);
    const b = find(j);
    if (a === b) return false;
    parent[Math.max(a, b)] = Math.min(a, b);
    return true;
  };
  for (let i = 0; i < legs.length; i++)
    for (let j = i + 1; j < legs.length; j++)
      if (isLinked(legs[i] as FillLeg, legs[j] as FillLeg)) union(i, j);

  // 裸の売りの相手を足す。足すと件の中身が変わるので、足すものが無くなるまで繰り返す（1 回ごとに件が減るので終わる）
  /** 2 つの件を合わせても保存できる本数か */
  const fits = (i: number, k: number): boolean => {
    const a = find(i);
    const b = find(k);
    const both = legs.filter((_, n) => find(n) === a || find(n) === b);
    return bundleLegs(both).length <= MAX_LEGS;
  };
  /** 件に保有中の足があるか */
  const hasHeld = (i: number): boolean => {
    const r = find(i);
    return legs.some((l, n) => l.kind === 'held' && find(n) === r);
  };
  /** 保有中の売りの件 i が、決済済みだけの件 k を巻き込むか（#456） */
  const drags = (i: number, k: number): boolean => hasHeld(i) && !hasHeld(k);
  for (let changed = true; changed; ) {
    const joins: [number, number][] = [];
    const root = legs.map((_, i) => find(i));
    legs.forEach((sell, i) => {
      if (sell.side !== 'sell') return;
      const spans = nakedSpans(
        sell,
        legs.filter((_, k) => root[k] === root[i]),
      );
      if (spans.length === 0) return;
      let best: { readonly k: number; readonly gap: number } | null = null;
      legs.forEach((buy, k) => {
        if (root[k] === root[i] || !covers(buy, sell)) return;
        const meets = spans.some(
          ([from, to]) => Math.min(to, buy.until) - Math.max(from, startOf(buy)) > NEAR_ENTRY,
        );
        const gap = Math.abs(startOf(buy) - startOf(sell));
        if (meets && (best === null || gap < best.gap) && !drags(i, k) && fits(i, k))
          best = { k, gap };
      });
      if (best !== null) joins.push([i, (best as { readonly k: number }).k]);
    });
    changed = false;
    // 同じ回の前の結合で本数・保有中の足が増えていることがあるので、もう一度確かめる
    for (const [i, k] of joins) if (!drags(i, k) && fits(i, k) && union(i, k)) changed = true;
  }

  const out = new Map<number, FillLeg[]>();
  legs.forEach((l, i) => {
    const r = find(i);
    const c = out.get(r);
    if (c) c.push(l);
    else out.set(r, [l]);
  });
  return [...out.values()];
}

/**
 * 同じ約定の分割（売買・P / C・限月・行使価格・建てた分・建値・決済の分・決済値・決済の種類がすべて同じ足）をまとめた並び。
 * まとまりの並びは最初の足の順。1 まとまり = 保存する足 1 本（枚数 = 和 = bundleQuantity）
 */
export function bundleLegs(legs: readonly FillLeg[]): FillLeg[][] {
  const out = new Map<string, FillLeg[]>();
  for (const l of [...legs].sort(compareLegs)) {
    const key = JSON.stringify([
      l.kind,
      l.side,
      l.optionType,
      l.contractMonth,
      l.strike,
      startOf(l),
      l.entry.price,
      l.exit === null ? null : minuteOf(l.exit.time),
      l.exit?.price ?? null,
    ]);
    const b = out.get(key);
    if (b) b.push(l);
    else out.set(key, [l]);
  }
  return [...out.values()];
}

export const bundleQuantity = (legs: readonly FillLeg[]): number =>
  Number(legs.reduce((s, l) => s + l.quantity, 0).toPrecision(15));
