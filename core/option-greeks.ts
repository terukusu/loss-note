// 建てたときのポジションの Δ とベガ（Issue #293・設計書 5.7 の 6・C86・ADR-0028）。表示のための導出で、判定・R・損益に入れず、
// 保存しない。足ごとに建値からブラック 76（金利 0）の IV を逆算し、その IV で Δ・ベガを出して合計する。
// - F = 建てたときの原資産（entries[0].price）、K = 行使価格、T = 足の建てた時刻（無ければポジションの建てた時刻）〜
//   限月の SQ の日の日本時間 9 時 ÷ 365 日
// - 建てたときの足 = 建てた時刻がポジションの建てた時刻と同じ日本時間の日の足（後の日に足した足・ロールの新しい足は、建てたときの
//   原資産が分からないので数えない）。ポジションの建てた時刻 = entries[0].time（無ければ足の建てた時刻の最も早いもの）
// - Δ = Σ 足の Δ × 枚数 × 売買の符号（原資産の枚数換算。原資産 1 枚 = 銘柄の乗数ぶん。オプションと原資産の乗数が同じ前提）
// - ベガ = Σ 足のベガ × 0.01 × 枚数 × 売買の符号 × 乗数（IV 1pt あたりの価格の通貨）。口座の通貨は × 為替（C43 のまま。
//   価格の通貨 = 口座の通貨なら 1、違えば決済の為替。無ければ出さない）
// - 向き: |合計| < 0.1 × Σ|足ごとの値| なら中立、そうでなければ合計の符号（Δ とベガでそれぞれ）。Δ はさらに、限月がそろい満期の
//   損益が ±10% で釣り合わない（非対称 > 20%）形は中立にしない（縦のスプレッドは足の Δ が打ち消し合って割合が小さくなるが、
//   向きに賭けた形。ストラングル・コンドル・ストラドルは釣り合うので中立のまま。C86・ADR-0028）
// - 解けない（建てた時刻が無い・限月が読めない・建てた時刻が満期の後・建値が本源的価値以下か上限以上・原資産が正でない）足が
//   1 本でもあれば、その取引の Δ・ベガは出さない
// I/O・時刻・乱数なし
import { black76Greeks, type OptionKind } from './black76';
import { jstDayIndex, sqOpenOf } from './contract-month';
import { expiryPnlPrice, SIDE_PROBE, sameContractMonth, sideFromExpiry } from './expiry';
import { type IvFailure, impliedVol, YEAR_MS } from './iv';
import { TOL } from './numeric';
import type { InstrumentSpec, Leg, Side, TradeInput } from './trade';

/** 中立とみなす割合（合計の絶対値 ÷ 足ごとの絶対値の和がこれ未満。C86） */
export const NEUTRAL_SHARE = 0.1;
/** 満期の損益が釣り合うとみなす非対称の上限（|上 − 下| ÷ (|上| + |下|)。±10% の原資産で比べる。C86） */
export const EXPIRY_SYMMETRY = 0.2;

export type GreekDirection = 'long' | 'short' | 'neutral';

export interface LegGreeks {
  readonly id: string;
  /** 逆算した IV（σ。0.2 = 20%） */
  readonly iv: number;
  /** この足の Δ（枚数 × 売買の符号を掛けた原資産の枚数換算） */
  readonly delta: number;
  /** この足のベガ（IV 1pt あたり・価格の通貨・枚数 × 売買の符号 × 乗数を掛けた値） */
  readonly vegaPrice: number;
}

export interface EntryGreeks {
  /** 建てたときの足（数えた足だけ。並びは足と同じ） */
  readonly legs: readonly [LegGreeks, ...LegGreeks[]];
  /** 原資産の枚数換算 */
  readonly delta: number;
  /** IV 1pt あたり（価格の通貨） */
  readonly vegaPrice: number;
  /** IV 1pt あたり（口座の通貨。為替が出るときだけ） */
  readonly vegaYen?: number;
  readonly deltaDirection: GreekDirection;
  readonly vegaDirection: GreekDirection;
}

/**
 * 出せない理由: noTime = 建てた時刻が無い・contractMonth = 限月が読めない・expired = 建てた時刻が満期（SQ の日 9 時）の 1 分前より後・
 * belowIntrinsic = 建値が本源的価値以下・aboveUpper = 建値が上限以上・invalid = 原資産・行使価格・建値が有限の正でない
 */
export type EntryGreeksFailure = 'noTime' | 'contractMonth' | IvFailure;

export type EntryGreeksResult =
  | { readonly ok: true; readonly greeks: EntryGreeks }
  | { readonly ok: false; readonly reason: EntryGreeksFailure; readonly legId?: string };

/** 合計と足ごとの絶対値の和から向き（C86）。和が 0 なら中立 */
export function directionOf(net: number, gross: number): GreekDirection {
  if (!(gross > TOL) || Math.abs(net) < NEUTRAL_SHARE * gross - TOL) return 'neutral';
  if (Math.abs(net) <= TOL) return 'neutral';
  return net > 0 ? 'long' : 'short';
}

/**
 * 満期の損益の非対称（C86）: 限月がそろうとき、原資産 = F × (1 ∓ 10%) の満期の損益 down・up で |up − down| ÷ (|up| + |down|)。
 * 限月が違う・両方 0 なら無し
 */
export function expiryAsymmetry(
  legs: readonly Leg[],
  multiplier: number,
  F: number,
): number | undefined {
  if (!sameContractMonth(legs) || !(F > 0)) return undefined;
  const down = expiryPnlPrice(legs, multiplier, F * (1 - SIDE_PROBE));
  const up = expiryPnlPrice(legs, multiplier, F * (1 + SIDE_PROBE));
  const scale = Math.abs(up) + Math.abs(down);
  return scale > TOL ? Math.abs(up - down) / scale : undefined;
}

/** Δ の向き: 割合が小さくても、満期の損益が釣り合わない形（縦のスプレッドなど）は合計の符号で向きを出す */
function deltaDirectionOf(net: number, gross: number, asym: number | undefined): GreekDirection {
  const d = directionOf(net, gross);
  if (d !== 'neutral' || asym === undefined || asym <= EXPIRY_SYMMETRY) return d;
  if (Math.abs(net) <= TOL) return 'neutral';
  return net > 0 ? 'long' : 'short';
}

const KIND: Readonly<Record<Leg['optionType'], OptionKind>> = { P: 'put', C: 'call' };

function sideSign(l: Leg): 1 | -1 {
  return l.side === 'buy' ? 1 : -1;
}

/** Δ・ベガの計算に使う欄だけ（向き・LC の決まっていない下書きからも呼べる） */
export type GreeksInput = Pick<TradeInput, 'entries' | 'option' | 'exit'> & {
  readonly instrument: Pick<InstrumentSpec, 'multiplier' | 'priceInAccountCurrency'>;
};

/** ポジションの建てた時刻（entries[0].time、無ければ足の建てた時刻の最も早いもの） */
function openedAt(t: GreeksInput): number | undefined {
  const own = t.entries[0].time;
  if (own !== undefined) return own;
  const times = (t.option?.legs ?? []).flatMap((l) =>
    l.entry.time === undefined ? [] : [l.entry.time],
  );
  return times.length > 0 ? Math.min(...times) : undefined;
}

/** 建てたときの足（建てた時刻がポジションの建てた時刻と同じ日本時間の日。時刻の無い足はポジションの時刻で建てたとみなす） */
function openingLegs(legs: readonly Leg[], at: number): readonly Leg[] {
  const day = jstDayIndex(at);
  return legs.filter((l) => l.entry.time === undefined || jstDayIndex(l.entry.time) === day);
}

/** 建てたときのポジションの Δ・ベガ（足を持たない取引は無し） */
export function entryGreeks(t: GreeksInput): EntryGreeksResult | undefined {
  const o = t.option;
  if (o === undefined) return undefined;
  const at = openedAt(t);
  if (at === undefined || !Number.isFinite(at)) return { ok: false, reason: 'noTime' };
  const F = t.entries[0].price;
  const mult = t.instrument.multiplier;
  const out: LegGreeks[] = [];
  const counted = openingLegs(o.legs, at);
  for (const l of counted) {
    const expiry = sqOpenOf(l.contractMonth);
    if (expiry === undefined) return { ok: false, reason: 'contractMonth', legId: l.id };
    const T = (expiry - (l.entry.time ?? at)) / YEAR_MS;
    const kind = KIND[l.optionType];
    const iv = impliedVol(kind, l.entry.price, F, l.strike, T, 0);
    if (!iv.ok) return { ok: false, reason: iv.reason, legId: l.id };
    const g = black76Greeks(kind, F, l.strike, T, iv.sigma, 0);
    const w = sideSign(l) * l.quantity;
    out.push({ id: l.id, iv: iv.sigma, delta: g.delta * w, vegaPrice: g.vega * 0.01 * w * mult });
  }
  const [first, ...rest] = out;
  // 建てた日の足は少なくとも 1 本ある（建てた時刻は足の時刻の最小か、それ以前の entries[0].time）。無ければ時刻が合わない
  if (first === undefined) return { ok: false, reason: 'noTime' };
  const delta = out.reduce((s, l) => s + l.delta, 0);
  const vegaPrice = out.reduce((s, l) => s + l.vegaPrice, 0);
  const fx = t.instrument.priceInAccountCurrency ? 1 : t.exit?.fxRate;
  return {
    ok: true,
    greeks: {
      legs: [first, ...rest],
      delta,
      vegaPrice,
      ...(fx === undefined ? {} : { vegaYen: vegaPrice * fx }),
      deltaDirection: deltaDirectionOf(
        delta,
        out.reduce((s, l) => s + Math.abs(l.delta), 0),
        expiryAsymmetry(counted, mult, F),
      ),
      // ベガは足ごとの絶対値の最大と比べる（和と比べると、内側を売って外側を買うコンドルのように同じ向きの売りと買いが
      // 打ち消し合う形まで中立になる。C86）
      vegaDirection: directionOf(
        vegaPrice,
        out.reduce((m, l) => Math.max(m, Math.abs(l.vegaPrice)), 0),
      ),
    },
  };
}

/**
 * LC から決まらないポジションの向き（C154）: エントリー時の Δ の合計の符号（ヘッジしなければ損益は Δ の向きに動く）。Δ が出ない・0
 * なら満期の損益の比べ方（C47）、それでも決まらなければ足の向きの合計（コールの買い・プットの売りは +枚数、逆は −枚数）の符号、
 * 0 なら L。本人には聞かない
 */
export function sideOfLegs(
  legs: readonly Leg[],
  multiplier: number,
  entryUnderlying: number,
  time?: number,
): Side {
  const [first, ...rest] = legs;
  if (first === undefined) return 'L';
  const g = entryGreeks({
    entries: [{ price: entryUnderlying, quantity: 1, ...(time === undefined ? {} : { time }) }],
    option: { legs: [first, ...rest] },
    instrument: { multiplier, priceInAccountCurrency: true },
  });
  if (g?.ok === true && Math.abs(g.greeks.delta) > TOL) return g.greeks.delta > 0 ? 'L' : 'S';
  const fromExpiry = sideFromExpiry(legs, multiplier, entryUnderlying);
  if (fromExpiry !== undefined) return fromExpiry;
  const lean = legs.reduce(
    (sum, l) => sum + ((l.side === 'buy') === (l.optionType === 'C') ? l.quantity : -l.quantity),
    0,
  );
  return lean < 0 ? 'S' : 'L';
}
