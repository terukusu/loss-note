// 保有中の確認（#7・設計書 7.1・C102）。入る前の計画（イン・LC・数量）に対して、保有中にしたくなった変更（LC を動かす・
// 時間足を変える・買い増す）で増えるリスクと、判定（5.3）が足す B の理由（= 誘惑ガードを出す理由）を出す。保存しない・判定に入れない。
// 理由の定義は判定と同じ関数を使う（LC を広げた = 損の側へ動かした・時間足 = isLongerTimeframe・ナンピン = isAveragingDown・
// 過剰リスク = isOverRisk）。突き合わせは tests/core/hold-guard.test.ts の性質テスト（evaluateTrade）
import { isAveragingDown } from './judge';
import { signOf } from './numeric';
import { isOverRisk, oneRYen, riskPct } from './pnl';
import { type Entry, isLongerTimeframe, type Side, type Timeframe, type TradeInput } from './trade';

export interface HoldPlan {
  readonly side: Side;
  readonly entryPrice: number;
  /** 入る前の LC（R の分母） */
  readonly lc: number;
  /** 数量（入れた数量か適正の数量）。無ければ額・%・買い増しの合計を出さない */
  readonly quantity?: number;
  readonly multiplier: number;
  /** 為替（価格の通貨 1 単位 = 口座の通貨） */
  readonly fx: number;
  /** 資金（口座の通貨）。無ければ % と過剰リスクを出さない */
  readonly capitalYen?: number;
}

export type HoldChange =
  | { readonly kind: 'lc'; readonly next: number }
  | { readonly kind: 'timeframe'; readonly from: Timeframe; readonly to: Timeframe }
  | { readonly kind: 'add'; readonly price: number; readonly quantity: number };

/** 誘惑ガードを出す理由（判定の B の理由の種類と同じ名前） */
export type GuardReason =
  | { readonly kind: 'lcWidened' }
  | { readonly kind: 'timeframeLonger' }
  | { readonly kind: 'averagingDown' }
  | { readonly kind: 'overRisk'; readonly riskPct: number };

/** 変えた後の LC で切れたときの損失（入る前の 1R に対する R と、額・%） */
export interface HoldRisk {
  /** 入る前の 1R に対する倍率（0 以下 = 損失が出ない） */
  readonly r: number;
  /** 口座の通貨（数量があるときだけ） */
  readonly riskYen?: number;
  /** 資金に対する %（数量と資金があるときだけ） */
  readonly riskPct?: number;
}

export interface HoldCheck {
  /** LC の変更だけ: 広げた（損の側）/ 狭めた / 同じ */
  readonly move?: 'widened' | 'tightened' | 'same';
  /** LC の変更・買い増しのリスク（時間足の変更は価格のリスクを変えないので無し） */
  readonly risk?: HoldRisk;
  /** ガードを出す理由（判定が足す B の理由。空 = ガードなし） */
  readonly guard: readonly GuardReason[];
}

/**
 * 入る前の計画（と買い増し）を判定と同じ入口（計算の入力 TradeInput → pnl.ts の oneRYen・riskPct）に写す。未決済なので 1R は
 * 計画時の為替で、エントリーごとのそのときの LC は取引の LC（4.2）。判定の過剰リスク（5.3）と同じ数になる
 */
function plannedTrade(plan: HoldPlan, entries: readonly [Entry, ...Entry[]]): TradeInput {
  return {
    side: plan.side,
    instrument: { multiplier: plan.multiplier, quantityStep: 1, priceInAccountCurrency: false },
    entries,
    lc: plan.lc,
    lcBasis: 'chart',
    lcDecidedBeforeEntry: true,
    lcMove: { kind: 'none' },
    timeframeChange: 'none',
    planFxRate: plan.fx,
    ...(plan.capitalYen === undefined ? {} : { capitalYen: plan.capitalYen }),
    riskTolerancePct: 1,
  };
}

/**
 * 入る前の計画のリスク（%）が過剰リスク（5.3 の 2%・`isOverRisk`）なら、その %。数量・資金が無い・過剰でないなら無し。
 * 許容リスクが 2% を超える口座の適正の数量（#6 の B1）もここで印を付ける
 */
export function planOverRiskPct(plan: HoldPlan): number | undefined {
  if (plan.quantity === undefined || !(plan.quantity > 0)) return undefined;
  const pct = riskPct(plannedTrade(plan, [{ price: plan.entryPrice, quantity: plan.quantity }]));
  return pct !== undefined && Number.isFinite(pct) && isOverRisk(pct) ? pct : undefined;
}

const finite = (...xs: number[]) => xs.every(Number.isFinite);

/**
 * 保有中の変更を確かめる。計画が成り立たない（LC の向きが逆・有限でない・乗数や為替が 0 以下）、変更の値が有限でない・数量が 0 以下、
 * 買い増しのインが LC の損の側（L は LC 以下・S は LC 以上）なら無し（例外を投げない）
 */
export function holdCheck(plan: HoldPlan, change: HoldChange): HoldCheck | undefined {
  const { side, entryPrice, lc, multiplier, fx } = plan;
  if (!finite(entryPrice, lc, multiplier, fx) || !(multiplier > 0 && fx > 0)) return undefined;
  const s = signOf(side);
  const width = s * (entryPrice - lc); // 入る前の LC までの幅（価格。正）
  if (!(width > 0)) return undefined;
  const qty =
    plan.quantity !== undefined && Number.isFinite(plan.quantity) && plan.quantity > 0
      ? plan.quantity
      : undefined;
  const capital =
    plan.capitalYen !== undefined && Number.isFinite(plan.capitalYen) && plan.capitalYen > 0
      ? plan.capitalYen
      : undefined;
  const unit = multiplier * fx; // 価格 1 動いたときの 1 数量あたりの口座の通貨
  const riskOf = (r: number, yen: number | undefined): HoldRisk => {
    if (yen === undefined) return { r };
    return capital === undefined
      ? { r, riskYen: yen }
      : { r, riskYen: yen, riskPct: (yen / capital) * 100 };
  };

  switch (change.kind) {
    case 'lc': {
      const { next } = change;
      if (!Number.isFinite(next)) return undefined;
      // 広げた = 損の側（L は下・S は上）へ動かした（判定の「LC を広げた」。同じ値は動かしていない）
      const toward = s * (lc - next);
      const move = toward > 0 ? 'widened' : toward < 0 ? 'tightened' : 'same';
      const loss = s * (entryPrice - next); // 新しい LC で切れたときの 1 数量あたりの損（価格）
      const r = loss / width;
      const yen = qty === undefined ? undefined : Math.max(loss, 0) * qty * unit;
      return {
        move,
        risk: riskOf(r, yen),
        guard: move === 'widened' ? [{ kind: 'lcWidened' }] : [],
      };
    }
    case 'timeframe':
      return {
        guard: isLongerTimeframe(change.from, change.to) ? [{ kind: 'timeframeLonger' }] : [],
      };
    case 'add': {
      const { price, quantity } = change;
      if (!finite(price, quantity) || !(quantity > 0)) return undefined;
      // 足すインは LC より利益の側（LC で切れる前に足す）。買い増しの LC は入る前の LC と同じ（4.2）
      if (!(s * (price - lc) > 0)) return undefined;
      // ナンピンは数量によらず向きで決まる（入る前のエントリーが 1 つなので、重みは 1 で同じ）
      const averaging = isAveragingDown(side, [{ price: entryPrice, quantity: 1 }], price);
      const averagingGuard: GuardReason[] = averaging ? [{ kind: 'averagingDown' }] : [];
      if (qty === undefined) return { guard: averagingGuard };
      // 合計の 1R と %: 判定と同じ入口（買い増しを 2 つ目のエントリーにした計算の入力）
      const first: Entry = { price: entryPrice, quantity: qty };
      const one = plannedTrade(plan, [first]);
      const both = plannedTrade(plan, [first, { price, quantity }]);
      const before = oneRYen(one);
      const total = oneRYen(both);
      if (before === undefined || total === undefined || !(before > 0)) return undefined;
      const risk = riskOf(total / before, total);
      // 並びは判定の理由の並び（5.3 の表の順: 過剰リスク → ナンピン）
      const guard: GuardReason[] = [];
      const beforePct = riskPct(one);
      const afterPct = riskPct(both);
      if (beforePct !== undefined && afterPct !== undefined) {
        if (isOverRisk(afterPct) && !isOverRisk(beforePct)) {
          guard.push({ kind: 'overRisk', riskPct: afterPct });
        }
      }
      guard.push(...averagingGuard);
      return { risk, guard };
    }
  }
}

/** 誘惑ガードの待ち（秒。7.1）。この間は ［それでも変える］ を押せない */
export const GUARD_WAIT_SECONDS = 30;

/** ガードが出た時刻 startedAt（ミリ秒）から now までに、［それでも変える］ を押せるまでの残りの秒数（0 = 押せる） */
export function guardRemaining(startedAt: number, now: number): number {
  const left = startedAt + GUARD_WAIT_SECONDS * 1000 - now;
  return left <= 0 ? 0 : Math.ceil(left / 1000);
}
