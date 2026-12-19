// オプションのポジションの見せ方の純関数（#117。設計書 5.7・7.6・C47・C49・C50）。DOM・通信なし。
// - 判定の枠と詳細の 1R の出どころの 1 語・最大損失の 1 行・向きの食い違いの 1 行・足を直した 1 行
// - 詳細の足の行（損益つき。数字は無色 = 色の情報を持たない。C34）
// - 一覧の行の「足 3」
// - 向き（C86。#293）: 建てたときの Δ・ベガの向き「Δ L · ν S」・短い形「ΔL νS」・数の 1 行
//   「エントリー時 Δ +0.19 · ν −13,239円 / IV 1pt」。出ないときは目線「目線 上（LC から）」

import type { OneRSource, OptionMaxLoss, PositionDirection } from '../../../core/option';
import { legPnlPrice } from '../../../core/option';
import type { EntryGreeksFailure, GreekDirection } from '../../../core/option-greeks';
import type { StoredTrade } from '../../../core/record';
import { accountCurrencyOf } from '../../../core/record';
import type { Leg, Side } from '../../../core/trade';
import { formatAmount, formatMoney, formatPlain, formatPrice } from './format';
import { LEG_SIDE_LABEL } from './legs-form';
import type { OptionSummary } from './record-form';

/** 1R の出どころの名前（C49。「すべての欄」の行の値。判定の枠は「1R は〈名前〉から」） */
export const ONE_R_SOURCE_LABEL: Readonly<Record<OneRSource, string>> = {
  plan: 'LC での損失の見込み',
  actualMove: '実際の動き',
  expiry: '満期の損益',
  maxLoss: '最大損失',
};

/** 向きの食い違い（C47。#114 の 2） */
export const SIDE_MISMATCH =
  'LC の向きと足の形の向きが合いません。エントリー時の原資産を確認してください';
/** 直す画面で足を直したとき（4.7） */
export const LEGS_EDITED = '足を編集したので、損益は足の合計です';
/** 直す画面で明細から追加した足の損益を明細の損益に足せなかったとき（足は直していない。#263・C82） */
export const ADDED_NOT_SUMMED =
  '明細から追加した足の損益を明細の損益に合算できないので、損益は足の合計です';
/** 「最大損失まで」で負けた A の注記（#114 の 3。core の asPlannedLc の文言を替える） */
export { MAX_LOSS_AS_PLANNED } from './reasons';

/** 最大損失の 1 行（C50。「最大損失 250,000円」/「最大損失は定まらない（売りの裸）」） */
export function maxLossText(m: OptionMaxLoss, currency: string): string {
  if (m.defined) {
    return m.yen === undefined
      ? '最大損失は為替を入力すると表示されます'
      : `最大損失 ${formatAmount(m.yen, currency)}`;
  }
  if (m.cause === 'unbounded') return '最大損失は定まらない（売りの裸）';
  if (m.cause === 'contractMonths') return '最大損失は定まらない（限月が違う）';
  return '最大損失は定まらない（満期で損失の出ない形）';
}

/** 1R の出どころの 1 行（1R が出たときだけ） */
export function oneRSourceText(source: OneRSource | undefined): string | null {
  if (source === undefined) return null;
  const label = ONE_R_SOURCE_LABEL[source];
  // 英数字の前は半角の空き（「1R は LC での損失の見込みから」）
  return `1R は${/^[A-Za-z0-9]/.test(label) ? ' ' : ''}${label}から`;
}

/**
 * 判定の枠の数の下に添える行。facts は 1R の出どころと最大損失を「 · 」でつないだ 1 行（離すと何の見込みか読み取りにくい。
 * デザインレビュー N3）、maxLossTip は最大損失の「i」を添えるか。判定が出ていない間（pending）は出さない
 */
export function optionVerdictLines(
  o: OptionSummary | undefined,
  currency: string,
  opts: { readonly legsEdited?: boolean; readonly addedNotSummed?: boolean } = {},
): {
  readonly facts: readonly string[];
  readonly maxLossTip: boolean;
  /** 建てたときの Δ・ベガの 1 行（C86。出ないときは null。「i」は Δ の用語） */
  readonly greeks: string | null;
  readonly warnings: readonly string[];
} {
  const parts: string[] = [];
  const warnings: string[] = [];
  if (o !== undefined) {
    const src = oneRSourceText(o.oneRSource);
    if (src !== null) parts.push(src);
    if (o.maxLoss !== undefined) parts.push(maxLossText(o.maxLoss, currency));
    if (o.sideMismatch) warnings.push(SIDE_MISMATCH);
  }
  if (opts.legsEdited) warnings.push(opts.addedNotSummed ? ADDED_NOT_SUMMED : LEGS_EDITED);
  return {
    facts: parts.length === 0 ? [] : [parts.join(' · ')],
    maxLossTip: o?.maxLoss !== undefined,
    greeks: greeksLine(o?.direction, currency),
    warnings,
  };
}

/** 詳細の足の 1 行（720px 未満は 2 行のカード、以上は 1 行の表で同じ値を使う） */
export interface LegRowView {
  readonly id: string;
  readonly contractMonth: string;
  readonly optionType: 'P' | 'C';
  readonly strike: string;
  readonly side: string;
  readonly quantity: string;
  readonly entry: string;
  readonly exit: string;
  readonly expired: boolean;
  /** 損益（口座の通貨。為替が出なければ「—」）。色は付けない（C34） */
  readonly pnl: string;
  /** カードの 1 行目「売り 2 · P 36,000 · 2027-01」 */
  readonly head: string;
  /** カードの 2 行目「120 → 60」 */
  readonly prices: string;
}

export function legRows(t: Pick<StoredTrade, 'record' | 'snapshot'>): readonly LegRowView[] {
  const legs = t.record.legs;
  if (legs === undefined) return [];
  // 為替と乗数は snapshot と事実の欄から（toTradeInput と同じ規則。振り返り待ちも同じに出す。#363）
  const s = t.snapshot;
  const sameCurrency =
    s.instrument.priceCurrency !== null && s.instrument.priceCurrency === accountCurrencyOf(s);
  const fx = sameCurrency ? 1 : t.record.exit.fxRate;
  const multiplier = s.instrument.multiplier;
  const currency = t.snapshot.accountCurrency ?? 'JPY';
  return legs.map((l: Leg) => {
    const pnl = fx === undefined ? '—' : formatMoney(legPnlPrice(l, multiplier) * fx, currency);
    const side = LEG_SIDE_LABEL[l.side];
    const quantity = formatPlain(l.quantity);
    const strike = formatPrice(l.strike);
    const entry = formatPrice(l.entry.price);
    const exit = formatPrice(l.exit.price);
    const expired = l.exit.kind === 'expired';
    return {
      id: l.id,
      contractMonth: l.contractMonth,
      optionType: l.optionType,
      strike,
      side,
      quantity,
      entry,
      exit,
      expired,
      pnl,
      head: `${side} ${quantity} · ${l.optionType} ${strike} · ${l.contractMonth}`,
      prices: `${entry} → ${exit}${expired ? ' 満期で消滅' : ''}`,
    };
  });
}

/** 一覧の行の 1 行目に添える「足 3」（足の無い取引は null） */
export function legCountText(t: Pick<StoredTrade, 'record'>): string | null {
  const n = t.record.legs?.length;
  return n === undefined ? null : `足 ${n}`;
}

/** 向きの言葉（C86。相場の言葉のまま） */
export const GREEK_DIRECTION_TEXT: Readonly<Record<GreekDirection, string>> = {
  long: 'L',
  short: 'S',
  neutral: '中立',
};
/** 短い形（一覧・ホームの行。360px で銘柄の名前を残す） */
const GREEK_DIRECTION_SHORT: Readonly<Record<GreekDirection, string>> = {
  long: 'L',
  short: 'S',
  neutral: '中立',
};
/** 目線（Δ・ベガが出ないとき。L = 上・S = 下） */
export const VIEW_TEXT: Readonly<Record<Side, string>> = { L: '目線 上', S: '目線 下' };
const VIEW_SOURCE_TEXT = { lc: '（LC から）', expiry: '（満期の損益から）', chosen: '' } as const;

/** Δ・ベガが出ない理由（詳細の「すべての欄」の値） */
export const GREEKS_FAILURE_TEXT: Readonly<Record<EntryGreeksFailure, string>> = {
  noTime: 'エントリーの時刻が無いので出せません',
  contractMonth: '限月が読めないので出せません',
  expired: 'エントリーの時刻が満期の後なので出せません',
  belowIntrinsic: 'イン（プレミアム）が本源的価値以下の足があるので出せません',
  aboveUpper: 'イン（プレミアム）が上限を超える足があるので出せません',
  invalid: '原資産・行使価格・イン（プレミアム）が読めないので出せません',
};

/** 向きの文（「Δ L · ν S」/「目線 上（LC から）」）。詳細の題・要約のカード・「すべての欄」・CSV */
export function directionText(d: PositionDirection): string {
  if (d.kind === 'view') return `${VIEW_TEXT[d.side]}${VIEW_SOURCE_TEXT[d.source]}`;
  const g = d.greeks;
  return `Δ ${GREEK_DIRECTION_TEXT[g.deltaDirection]} · ν ${GREEK_DIRECTION_TEXT[g.vegaDirection]}`;
}

/** 短い向き（「ΔL νS」/「Δ中立 νS」/「目線 上」）。一覧・ホームの行 */
export function directionShort(d: PositionDirection): string {
  if (d.kind === 'view') return VIEW_TEXT[d.side];
  const g = d.greeks;
  return `Δ${GREEK_DIRECTION_SHORT[g.deltaDirection]} ν${GREEK_DIRECTION_SHORT[g.vegaDirection]}`;
}

/** Δ の数（小数 2 桁・符号つき。0 は符号なし。原資産の枚数換算） */
export function formatDelta(delta: number): string {
  const rounded = Math.round(delta * 100) / 100;
  if (rounded === 0) return '0.00';
  return `${rounded > 0 ? '+' : '−'}${Math.abs(rounded).toFixed(2)}`;
}

/**
 * 判定の枠の数の 1 行（「エントリー時 Δ +0.19 · ν −13,239円 / IV 1pt」）。Δ・ベガが出ないときは null。
 * ベガの金額は口座の通貨（為替が出ないときはベガを向きの言葉だけにする）
 */
export function greeksLine(d: PositionDirection | undefined, currency: string): string | null {
  if (d === undefined || d.kind !== 'greeks') return null;
  const g = d.greeks;
  const vega =
    g.vegaYen === undefined
      ? `ν ${GREEK_DIRECTION_TEXT[g.vegaDirection]}`
      : `ν ${formatMoney(g.vegaYen, currency)} / IV 1pt`;
  return `エントリー時 Δ ${formatDelta(g.delta)} · ${vega}`;
}
