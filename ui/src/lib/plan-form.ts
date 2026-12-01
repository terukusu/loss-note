// 入る前の計算の画面（#6・設計書 7.4・9.2・C100）の純関数。DOM・通信に触れない。保存しない計算機なので、下書き → 欄の誤り・
// 出すもの（適正の数量・リスク・知らせ）の表示の形だけを作る。計算は core の `preEntryRisk`（5.2 の式・5.3 の 2%）
import { compareInstruments } from '../../../core/instrument-name';
import { OVER_RISK_PCT } from '../../../core/pnl';
import { type PreEntryResult, preEntryRisk, type QuantityRisk } from '../../../core/pre-entry';
import {
  type AccountRecord,
  DEFAULT_ACCOUNT_ID,
  type InstrumentRecord,
  type StoredTrade,
} from '../../../core/record';
import type { Side, Timeframe } from '../../../core/trade';
import { accountLine, currencyOfAccount, defaultAccountId, findAccount } from './accounts';
import { unitOf } from './currency';
import { formatAmount, formatPct, formatQuantity } from './format';
import {
  BROKEN_CONDITION_MAX as BROKEN_MAX,
  hasBadChar,
  lengthOf,
  MAX_ABS,
  MSG,
  parseNum,
} from './record-form';

export const PLAN_TEXT = {
  title: '入る前の計算',
  /** 画面の先頭の 1 行（記録ではないことを言う） */
  lead: 'LC から数量を決めます。保存はしません。',
  /** ホームの見出しの行のボタンの読み上げの名前 */
  entry: '入る前の計算',
  empty: 'イン・LC を入れると、適正の数量が表示されます',
  noLc: 'LC を決めずに入ると、負けたときは C 極悪な損失になります',
  noCapital: '口座の資金が未設定なので、適正の数量とリスク（%）は表示されません',
  noCapitalLink: '口座の資金を設定する',
  needFx: '為替を入れると計算します',
  tooSmall: '最小の数量でも許容リスクを超えます',
  over: `過剰リスク（${OVER_RISK_PCT}% 超え）`,
  /** 許容リスクが過剰リスクの境を超える口座の 1 行（B1） */
  overTolerance: `口座の許容リスクが ${OVER_RISK_PCT}% を超えています。この数量で LC で負けると B 悪い損失（過剰リスク）です`,
  /** 2% に収まる最大の数量の行の頭 */
  capped: `${OVER_RISK_PCT}% に収まる数量`,
  cappedNone: `最小の数量でも ${OVER_RISK_PCT}% を超えます`,
  unsetCurrency: '価格の通貨が未設定なので、口座の通貨と同じとして計算しています',
  noInstrument: '数量を計算できる銘柄がありません（オプションは計算しません）',
  instrumentLabel: '銘柄',
  sideLabel: '向き',
  entryLabel: 'イン',
  lcLabel: 'LC',
  lcHint: '思惑が外れたと確認できる価格',
  quantityLabel: '数量（任意）',
  quantityHint: '入れると、その数量のリスクを表示します',
  suggestedLabel: '適正の数量',
  /** 根拠の足と崩れの条件（任意。保有中の確認が引用する。#7） */
  timeframeLabel: '根拠の足（任意）',
  timeframeNone: '指定なし',
  brokenLabel: '根拠が崩れる条件（任意）',
  brokenPlaceholder: '例: 押し目の安値を割ったら',
  /** 答えの下の保有中の確認への行（#7） */
  holdLink: '保有中に変えたくなったら',
} as const;

export interface PlanDraft {
  readonly accountId: string;
  readonly instrumentId: string;
  readonly side: Side;
  readonly entry: string;
  readonly lc: string;
  readonly lcNone: boolean;
  readonly fx: string;
  readonly quantity: string;
  /** 根拠の足（任意。'' = 選ばない。#7） */
  readonly timeframe: Timeframe | '';
  /** 根拠が崩れる条件の一言（任意。記録する画面と同じ規則。#7） */
  readonly brokenCondition: string;
}

export interface PlanContext {
  readonly accounts: readonly AccountRecord[];
  readonly instruments: readonly InstrumentRecord[];
}

/** 選べる銘柄（オプションの形を除く = 数量でなく足の枚数の組で持つ。5.7）。一覧の並び */
export function planInstruments(list: readonly InstrumentRecord[]): InstrumentRecord[] {
  return list.filter((i) => i.productForm !== 'option').sort(compareInstruments);
}

/**
 * 開いたときの下書き: 口座 = 最後に記録した取引の口座（一覧に無ければ既定の口座）、銘柄 = その取引の銘柄（選べなければ一覧の先頭）、
 * L、ほかは空
 */
export function initialPlanDraft(last: readonly StoredTrade[], ctx: PlanContext): PlanDraft {
  const choices = planInstruments(ctx.instruments);
  const lastTrade = last.reduce<StoredTrade | undefined>(
    (a, t) => (a === undefined || t.createdAt > a.createdAt ? t : a),
    undefined,
  );
  const lastId = lastTrade?.record.instrumentId;
  const instrumentId = choices.some((i) => i.id === lastId)
    ? (lastId ?? '')
    : (choices[0]?.id ?? '');
  return {
    accountId: defaultAccountId(last, ctx.accounts),
    instrumentId,
    side: 'L',
    entry: '',
    lc: '',
    lcNone: false,
    fx: '',
    quantity: '',
    timeframe: '',
    brokenCondition: '',
  };
}

export type PlanField = 'entry' | 'lc' | 'fx' | 'quantity' | 'brokenCondition';
export type PlanErrors = Partial<Record<PlanField, string>>;

/** ある数量のリスクの 1 行（「2,000円 · 1.0%」。資金が無ければ額だけ） */
export interface RiskLine {
  readonly quantity: string;
  readonly risk: string;
  readonly over: boolean;
}

export type PlanResult =
  | { readonly kind: 'noInstrument' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'noLc' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'needFx' }
  | {
      readonly kind: 'ok';
      /** 適正の数量（資金があるときだけ） */
      readonly suggested?: RiskLine;
      /** 提案が 0 のとき、最小の数量のリスク */
      readonly minimum?: RiskLine;
      /** 適正の数量が 2% を超えるとき、2% に収まる最大の数量（0 なら最小の数量でも超える） */
      readonly capped?: RiskLine;
      /** 入れた数量のリスク */
      readonly entered?: RiskLine;
      /** 資金が未設定 */
      readonly noCapital: boolean;
    };

export interface PlanView {
  readonly instruments: readonly InstrumentRecord[];
  readonly accountId: string;
  readonly currency: string;
  /** 口座の 1 行（「200,000円 · 許容 1%」） */
  readonly accountText: string;
  /** 為替の欄を出すか（価格の通貨が決まっていて口座の通貨と違うときだけ。C43） */
  readonly fxShown: boolean;
  /** 為替の欄の名前（「為替（1 USD = 円）」） */
  readonly fxLabel: string;
  /** 価格の通貨が未設定の銘柄の 1 行 */
  readonly currencyNote: string | null;
  readonly errors: PlanErrors;
  readonly result: PlanResult;
}

type Num =
  | { readonly kind: 'empty' }
  | { readonly kind: 'bad'; readonly error: string }
  | {
      readonly kind: 'ok';
      readonly value: number;
    };

/** 正の数の欄（空 = empty。読めない・0 以下・大きすぎは誤りの文） */
function positiveField(raw: string): Num {
  if (raw.trim() === '') return { kind: 'empty' };
  const p = parseNum(raw);
  if (!p.ok) return { kind: 'bad', error: MSG.notNumber };
  if (!(p.value > 0)) return { kind: 'bad', error: MSG.notPositive };
  if (p.value > MAX_ABS) return { kind: 'bad', error: MSG.tooLarge };
  return { kind: 'ok', value: p.value };
}

function lineOf(q: QuantityRisk, currency: string): RiskLine {
  const amount = formatAmount(q.riskYen, currency);
  const risk = q.riskPct === undefined ? amount : `${amount} · ${formatPct(q.riskPct)}`;
  return { quantity: formatQuantity(q.quantity), risk, over: q.over === true };
}

function resultOf(r: PreEntryResult, currency: string): PlanResult {
  return {
    kind: 'ok',
    ...(r.suggested ? { suggested: lineOf(r.suggested, currency) } : {}),
    ...(r.minimum ? { minimum: lineOf(r.minimum, currency) } : {}),
    ...(r.capped ? { capped: lineOf(r.capped, currency) } : {}),
    ...(r.entered ? { entered: lineOf(r.entered, currency) } : {}),
    noCapital: r.allowance === undefined,
  };
}

/** 下書きを読む（打つたびに呼ぶ）。誤りは欄ごと、出すものは 1 つ */
export function readPlan(draft: PlanDraft, ctx: PlanContext): PlanView {
  const instruments = planInstruments(ctx.instruments);
  const accountId = findAccount(draft.accountId, ctx.accounts)
    ? draft.accountId
    : DEFAULT_ACCOUNT_ID;
  const account = findAccount(accountId, ctx.accounts);
  const currency = account ? currencyOfAccount(account) : 'JPY';
  const accountText = account
    ? accountLine(account)
    : accountLine({ capitalYen: null, riskTolerancePct: 1 });
  const instrument = instruments.find((i) => i.id === draft.instrumentId) ?? instruments[0];
  const priceCurrency = instrument?.priceCurrency ?? null;
  const fxShown = priceCurrency !== null && priceCurrency !== currency;
  const fxLabel = `為替（1 ${priceCurrency ?? ''} = ${unitOf(currency)}）`;
  const currencyNote =
    instrument !== undefined && priceCurrency === null ? PLAN_TEXT.unsetCurrency : null;
  const view = { instruments, accountId, currency, accountText, fxShown, fxLabel, currencyNote };

  const errors: Record<string, string> = {};
  const entry = positiveField(draft.entry);
  const lc = draft.lcNone ? ({ kind: 'empty' } as const) : positiveField(draft.lc);
  const fx = fxShown ? positiveField(draft.fx) : ({ kind: 'ok', value: 1 } as const);
  const quantity = positiveField(draft.quantity);
  for (const [field, n] of [
    ['entry', entry],
    ['lc', lc],
    ['fx', fx],
    ['quantity', quantity],
  ] as const) {
    if (n.kind === 'bad') errors[field] = n.error;
  }
  // 崩れの条件の一言（記録する画面と同じ規則。答えは止めない）
  const broken = draft.brokenCondition.trim();
  const brokenError =
    lengthOf(broken) > BROKEN_MAX || hasBadChar(broken) ? MSG.brokenConditionInvalid : null;
  // LC の向き（C11）。イン・LC がそろってから
  if (entry.kind === 'ok' && lc.kind === 'ok') {
    const ok = draft.side === 'L' ? lc.value < entry.value : lc.value > entry.value;
    if (!ok) errors.lc = MSG.lcDirection(draft.side);
  }
  const done = (result: PlanResult): PlanView => ({
    ...view,
    errors: brokenError ? { ...errors, brokenCondition: brokenError } : errors,
    result,
  });
  if (instrument === undefined) return done({ kind: 'noInstrument' });
  if (draft.lcNone) return done({ kind: 'noLc' });
  if (Object.keys(errors).length > 0) return done({ kind: 'invalid' });
  if (entry.kind !== 'ok' || lc.kind !== 'ok') return done({ kind: 'empty' });
  if (fx.kind !== 'ok') return done({ kind: 'needFx' });
  const r = preEntryRisk({
    side: draft.side,
    entryPrice: entry.value,
    lc: lc.value,
    ...(account?.capitalYen != null ? { capitalYen: account.capitalYen } : {}),
    riskTolerancePct: account?.riskTolerancePct ?? 1,
    multiplier: instrument.multiplier,
    quantityStep: instrument.quantityStep,
    fx: fx.value,
    ...(quantity.kind === 'ok' ? { quantity: quantity.value } : {}),
  });
  return done(r ? resultOf(r, currency) : { kind: 'invalid' });
}

/**
 * 読み上げの短い要約（N3。答えのカード全体を読み上げの領域にしない）。打つたびに変わる 1 文で、押せる行は含めない
 */
export function planStatusText(result: PlanResult): string {
  switch (result.kind) {
    case 'noInstrument':
      return PLAN_TEXT.noInstrument;
    case 'empty':
      return PLAN_TEXT.empty;
    case 'invalid':
      return '';
    case 'needFx':
      return PLAN_TEXT.needFx;
    case 'noLc':
      return `C 極悪な損失の候補。${PLAN_TEXT.noLc}`;
    case 'ok': {
      const parts: string[] = [];
      const s = result.suggested;
      if (s && s.quantity !== '0')
        parts.push(`${PLAN_TEXT.suggestedLabel} ${s.quantity}、リスク ${s.risk}`);
      if (s?.over) parts.push(PLAN_TEXT.over);
      if (result.capped) {
        parts.push(
          result.capped.quantity === '0'
            ? PLAN_TEXT.cappedNone
            : `${PLAN_TEXT.capped} ${result.capped.quantity}`,
        );
      }
      if (result.minimum)
        parts.push(
          `${PLAN_TEXT.tooSmall}。数量 ${result.minimum.quantity} のリスク ${result.minimum.risk}`,
        );
      if (result.noCapital) parts.push(PLAN_TEXT.noCapital);
      const e = result.entered;
      if (e)
        parts.push(`数量 ${e.quantity} のリスク ${e.risk}${e.over ? `。${PLAN_TEXT.over}` : ''}`);
      return parts.join('。');
    }
  }
}

/** 保有中の確認（#7）が引用する入る前の計画（数と言葉）。答えが出ている計画だけ */
export interface PlanFacts {
  readonly instrumentName: string;
  readonly side: Side;
  readonly entry: number;
  readonly lc: number;
  /** 為替（価格の通貨 = 口座の通貨・未設定なら 1） */
  readonly fx: number;
  readonly multiplier: number;
  /**
   * 入れた数量、無ければ適正の数量。適正の数量が過剰リスク（2% 超え。許容リスクが 2% を超える口座）なら、入る前の計算が添える
   * 2% に収まる数量（#6 の B1 と同じ境 = core の OVER_RISK_PCT）。0 は無し
   */
  readonly quantity?: number;
  readonly quantitySource?: 'entered' | 'suggested' | 'capped';
  readonly capitalYen?: number;
  /** 口座の通貨 */
  readonly currency: string;
  readonly timeframe: Timeframe | null;
  /** 崩れの条件の一言（前後の空白を除く。空・誤りなら ''） */
  readonly brokenCondition: string;
}

/** 下書きから保有中の確認の計画を作る（答えが出ていない = イン・LC がそろっていない・LC なし・誤りがあるなら無し） */
export function planFacts(draft: PlanDraft, ctx: PlanContext): PlanFacts | undefined {
  const view = readPlan(draft, ctx);
  if (view.result.kind !== 'ok') return undefined;
  const instrument =
    view.instruments.find((i) => i.id === draft.instrumentId) ?? view.instruments[0];
  const account = findAccount(view.accountId, ctx.accounts);
  const num = (raw: string) => {
    const p = parseNum(raw);
    return p.ok ? p.value : undefined;
  };
  const entry = num(draft.entry);
  const lc = num(draft.lc);
  const fx = view.fxShown ? num(draft.fx) : 1;
  if (instrument === undefined || entry === undefined || lc === undefined || fx === undefined) {
    return undefined;
  }
  const capitalYen = account?.capitalYen ?? undefined;
  const entered = draft.quantity.trim() === '' ? undefined : num(draft.quantity);
  const pre =
    entered === undefined
      ? preEntryRisk({
          side: draft.side,
          entryPrice: entry,
          lc,
          ...(capitalYen != null ? { capitalYen } : {}),
          riskTolerancePct: account?.riskTolerancePct ?? 1,
          multiplier: instrument.multiplier,
          quantityStep: instrument.quantityStep,
          fx,
        })
      : undefined;
  // 適正の数量が 2% を超える口座では、入る前の計算が勧めた 2% に収まる数量を前提にする（#7 のレビュー B1）
  const fromPre =
    pre?.capped !== undefined
      ? { quantity: pre.capped.quantity, quantitySource: 'capped' as const }
      : pre?.suggested !== undefined
        ? { quantity: pre.suggested.quantity, quantitySource: 'suggested' as const }
        : undefined;
  const quantity =
    entered !== undefined
      ? { quantity: entered, quantitySource: 'entered' as const }
      : fromPre !== undefined && fromPre.quantity > 0
        ? fromPre
        : {};
  const broken = draft.brokenCondition.trim();
  return {
    instrumentName: instrument.name,
    side: draft.side,
    entry,
    lc,
    fx,
    multiplier: instrument.multiplier,
    ...quantity,
    ...(capitalYen != null && capitalYen > 0 ? { capitalYen } : {}),
    currency: view.currency,
    timeframe: draft.timeframe === '' ? null : draft.timeframe,
    brokenCondition: view.errors.brokenCondition ? '' : broken,
  };
}
