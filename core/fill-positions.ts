// 約定の履歴のオプションの約定を足に組み、足をポジションにまとめる純関数（Issue #377・設計書 7.5・C109）。AI を使わない決まった規則。
// - 足の組（legsOfMatch）: 呼ぶ側が鍵 = 銘柄 + 限月 + P / C + 行使価格、建玉の向き = 足の売買（新規買・決済売 = 買いの足、
//   新規売・決済買 = 売りの足）で core/fill-match.ts の matchFills に通した結果を受け取る。当てた 1 組（決済の行 × 当てた新規 1 つ）
//   = 足 1 本（枚数 = 当てた数量・建値 = 新規の価格・決済値 = 決済の価格・時刻はそれぞれの約定の時刻）。1 本の新規を 2 回に分けて
//   決済すれば足 2 本（足の決済の時刻は 1 つ）
// - 残りのある新規（matchFills の held）は、限月の SQ の日の日本時間 9 時（sqOpenOf）が範囲の終わり以前なら満期で消滅の足
//   （枚数 = 残り・決済値 0・決済の時刻 = SQ の日の日本時間の終わり sqEndOf = C54 の保存の形）、ほかは保有中の足（R3）
// - ポジション（groupLegs）: 同じ銘柄（group）の足を建てた時刻の順に掃き、建玉（残っている足の枚数の合計）が 0 になった時点で区切る。
//   足は建てた時刻（分）に建玉に入り、決済の時刻（分。満期で消える足は SQ の日の 9 時・保有中の足は終わらない）に出る。同じ分の
//   建てと決済は建てを先に数える（ロールで切らない。C52）。建てた日は見ない（R4）
// - 手数料: 足の新規の分は matchFills の割り振り（当てた数量の割合・最後は残り）。満期で消えた・保有中の足は新規の手数料 − 割り振った分
//   （建玉の指定で当てた新規（#392）だけ 0 未満にしない: 割り振りは決済の行の新規建手数料で、会社の丸めで新規の行の手数料を
//   超え得る。FIFO の割り振りは新規の行の手数料の割合なので超えず、負の手数料（読み違い）は負のまま本文の検査で止める）
// 時刻・乱数・DOM・通信を持たない（範囲の終わりは引数）。
import { sqEndOf, sqOpenOf } from './contract-month';
import type { Fill, MatchResult } from './fill-match';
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
  /** 建玉が 0 になった時刻（分。保有中の足があれば Infinity） */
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

/** 足 → ポジション（銘柄ごとに建玉の連続で区切る）。並びは最初の足を建てた時刻の順（同じなら銘柄の鍵の順） */
export function groupLegs(legs: readonly FillLeg[]): FillPosition[] {
  const byGroup = new Map<string, FillLeg[]>();
  for (const l of legs) {
    const g = byGroup.get(l.group);
    if (g) g.push(l);
    else byGroup.set(l.group, [l]);
  }
  const out: FillPosition[] = [];
  for (const [group, list] of byGroup) {
    const sorted = [...list].sort(compareLegs);
    let cur: FillLeg[] = [];
    let end = Number.NEGATIVE_INFINITY;
    for (const l of sorted) {
      const at = minuteOf(l.entry.time);
      // 同じ分の建ては決済より先に数える（建玉が 0 になる前に入る）
      if (cur.length > 0 && at > end) {
        out.push(positionOf(group, cur, end));
        cur = [];
        end = Number.NEGATIVE_INFINITY;
      }
      cur.push(l);
      end = Math.max(end, l.until);
    }
    if (cur.length > 0) out.push(positionOf(group, cur, end));
  }
  return out.sort(
    (a, b) => a.start - b.start || (a.group < b.group ? -1 : a.group > b.group ? 1 : 0),
  );
}

function positionOf(group: string, legs: FillLeg[], end: number): FillPosition {
  return { group, legs, start: minuteOf((legs[0] as FillLeg).entry.time), end };
}

/** ポジションの中の建玉の推移で 0 になる分（性質テスト・確かめに使う。同じ分は建てを先に数える） */
export function zeroPoints(legs: readonly FillLeg[]): number[] {
  const events: { at: number; d: number }[] = [];
  for (const l of legs) {
    events.push({ at: minuteOf(l.entry.time), d: l.quantity });
    if (Number.isFinite(l.until)) events.push({ at: l.until, d: -l.quantity });
  }
  events.sort((a, b) => a.at - b.at || b.d - a.d);
  const out: number[] = [];
  let open = 0;
  for (let i = 0; i < events.length; i++) {
    const e = events[i] as { at: number; d: number };
    open = Number((open + e.d).toPrecision(15));
    const next = events[i + 1];
    // 同じ分のほかの出来事を数え終えてから見る
    if (next !== undefined && next.at === e.at) continue;
    if (Math.abs(open) < 1e-9) out.push(e.at);
  }
  return out;
}
