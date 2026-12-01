// 保有中の確認（`/plan/hold`。#7・設計書 7.1・9.2・C102）の純関数。DOM・通信に触れない。入る前の計算の値（タブの記憶）を引用し、
// 変えたいこと（LC を動かす・時間足を変える・買い増す）の下書き → 欄の誤り・変えた後のリスク・誘惑ガードの形を作る。
// 計算と理由の定義は core の `holdCheck`（判定 5.3 と同じ関数）、言葉は判定の理由の言葉（reasons.ts の BREACH_NAME）
import {
  GUARD_WAIT_SECONDS,
  type GuardReason,
  type HoldChange,
  type HoldCheck,
  type HoldPlan,
  holdCheck,
  planOverRiskPct,
} from '../../../core/hold-guard';
import { OVER_RISK_PCT } from '../../../core/pnl';
import type { Side, Timeframe } from '../../../core/trade';
import { formatAmount, formatPct, formatPrice, formatQuantity, formatR } from './format';
import type { PlanFacts } from './plan-form';
import { BREACH_NAME, TIMEFRAME_NAME } from './reasons';
import { MAX_ABS, MSG, parseNum } from './record-form';

export type HoldKind = 'lc' | 'timeframe' | 'add';

export const HOLD_TEXT = {
  title: '保有中の確認',
  lead: '変える前に、入る前に決めたことと増えるリスクを確認します。保存はしません。',
  empty: '入る前の計算でイン・LC（価格）を入れると、ここで引用します',
  emptyLink: '入る前の計算',
  planTitle: '入る前に決めたこと',
  quoteLead: 'あなたは入る前にこう書きました',
  kindLabel: '変えたいこと',
  kinds: { lc: 'LC', timeframe: '時間足', add: '買い増し' } as Readonly<Record<HoldKind, string>>,
  nextLc: '新しい LC',
  tfFrom: '入る前の足',
  tfTo: '見る足',
  tfNone: '選んでください',
  addPrice: '追加のイン',
  addQty: '追加の数量',
  noEffect: '判定には影響しません',
  noLoss: 'この LC で切れても損失はありません',
  needQuantity: '数量が無いので、合計のリスクは出しません',
  guardTitle: '変える前に',
  stay: '思いとどまる',
  /** 待ちの間の ［それでも変える］ の理由（ui-guidelines 10.4） */
  wait: `${GUARD_WAIT_SECONDS} 秒たつと押せます。その間に入る前に決めたことを読み直してください`,
  change: 'それでも変える',
  stayed: '思いとどまりました。入る前に決めたとおりです',
  changedLc: '決済の後の記録では「LC を動かしたか」に「広げた」と答えます',
  changedTf: '決済の後の記録では「時間足を変えたか」に「長い足へ」と答えます',
  quantitySuggested: '（適正の数量）',
  quantityCapped: `（${OVER_RISK_PCT}% に収まる数量）`,
  /** 数量か資金が無く、買い増しの過剰リスクを見られない（#7 のレビュー S1） */
  overUnknown: '数量か資金が無いので、過剰リスクは確認できません',
} as const;

/** 待ちの間の ［それでも変える］ の文字 */
export function waitingLabel(seconds: number): string {
  return `${HOLD_TEXT.change}（あと ${seconds} 秒）`;
}

/** 追加のインの向きの誤り（LC より利益の側。L は上・S は下） */
export function addDirectionError(side: Side): string {
  return side === 'L'
    ? '追加のインは LC より上にしてください'
    : '追加のインは LC より下にしてください';
}

export interface HoldDraft {
  readonly kind: HoldKind;
  readonly lc: string;
  readonly tfFrom: Timeframe | '';
  readonly tfTo: Timeframe | '';
  readonly addPrice: string;
  readonly addQuantity: string;
}

/** 開いたときの下書き（入る前の足は計画の根拠の足） */
export function initialHoldDraft(plan: PlanFacts): HoldDraft {
  return {
    kind: 'lc',
    lc: '',
    tfFrom: plan.timeframe ?? '',
    tfTo: '',
    addPrice: '',
    addQuantity: '',
  };
}

/** 変えたことの下書きを空に戻す（［思いとどまる］。種類と入る前の足は残す） */
export function clearedHoldDraft(d: HoldDraft, plan: PlanFacts): HoldDraft {
  return { ...initialHoldDraft(plan), kind: d.kind, tfFrom: d.tfFrom };
}

/** 引用の行（「名前 値」） */
export interface QuoteRow {
  readonly label: string;
  readonly value: string;
}

export interface HoldQuote {
  /** 「銘柄 · L」 */
  readonly heading: string;
  readonly rows: readonly QuoteRow[];
  /** 崩れの条件の一言（無ければ null） */
  readonly words: string | null;
  /** 入る前の計画がすでに過剰リスク（2% 超え）なら「過剰リスク（3.0%）」。無ければ null */
  readonly over: string | null;
}

/** 計画を core の HoldPlan に写す */
function holdPlanOf(plan: PlanFacts): HoldPlan {
  return {
    side: plan.side,
    entryPrice: plan.entry,
    lc: plan.lc,
    multiplier: plan.multiplier,
    fx: plan.fx,
    ...(plan.quantity === undefined ? {} : { quantity: plan.quantity }),
    ...(plan.capitalYen === undefined ? {} : { capitalYen: plan.capitalYen }),
  };
}

/** 入る前の計画の過剰リスクの言葉（判定の理由の言葉 + %）。過剰でなければ null */
function planOverText(plan: PlanFacts): string | null {
  const pct = planOverRiskPct(holdPlanOf(plan));
  return pct === undefined ? null : `${BREACH_NAME.overRisk}（${formatPct(pct)}）`;
}

/** 入る前の 1R（額。数量が無ければ無し） */
function oneRYen(plan: PlanFacts): number | undefined {
  if (plan.quantity === undefined) return undefined;
  return Math.abs(plan.entry - plan.lc) * plan.quantity * plan.multiplier * plan.fx;
}

function amountPct(yen: number, plan: PlanFacts): string {
  const amount = formatAmount(yen, plan.currency);
  return plan.capitalYen === undefined
    ? amount
    : `${amount} · ${formatPct((yen / plan.capitalYen) * 100)}`;
}

/** 「入る前に決めたこと」のカード */
export function holdQuote(plan: PlanFacts): HoldQuote {
  const rows: QuoteRow[] = [
    { label: 'イン', value: formatPrice(plan.entry) },
    { label: 'LC', value: formatPrice(plan.lc) },
  ];
  if (plan.quantity !== undefined) {
    rows.push({
      label: '数量',
      value: `${formatQuantity(plan.quantity)}${
        plan.quantitySource === 'suggested'
          ? HOLD_TEXT.quantitySuggested
          : plan.quantitySource === 'capped'
            ? HOLD_TEXT.quantityCapped
            : ''
      }`,
    });
    const r = oneRYen(plan);
    if (r !== undefined) rows.push({ label: '1R', value: amountPct(r, plan) });
  }
  if (plan.timeframe) rows.push({ label: '根拠の足', value: TIMEFRAME_NAME[plan.timeframe] });
  return {
    heading: `${plan.instrumentName} · ${plan.side}`,
    rows,
    words: plan.brokenCondition === '' ? null : plan.brokenCondition,
    over: planOverText(plan),
  };
}

export type HoldField = 'lc' | 'tfFrom' | 'addPrice' | 'addQuantity';
export type HoldErrors = Partial<Record<HoldField, string>>;

export interface HoldGuard {
  /** 足される理由の言葉（判定の理由の言葉。過剰リスクは % を添える） */
  readonly reasons: readonly string[];
  /** 増えるリスクの 1 文（7.1。「LC を 99.2 にすると、この取引のリスクは 1.6R（資金の 1.6%）になります」）。無ければ null */
  readonly riskLine: string | null;
  /** ［それでも変える］ の後の 1 行（決済の後の記録での答え方） */
  readonly afterChange: string;
  /** 待ちを数え直す鍵（種類と理由。理由が替われば最初から） */
  readonly key: string;
}

export interface HoldReading {
  readonly errors: HoldErrors;
  /** 変えた後のリスクの 1 行（「1.6R · 3,200円 · 1.6%」）か、損失が出ない知らせ。答えが無ければ null */
  readonly risk: string | null;
  /** ガードの無い変更の知らせ（「判定には影響しません」）。無ければ null */
  readonly note: string | null;
  readonly guard: HoldGuard | null;
}

const EMPTY: HoldReading = { errors: {}, risk: null, note: null, guard: null };

function positive(raw: string): { value?: number; error?: string } {
  if (raw.trim() === '') return {};
  const p = parseNum(raw);
  if (!p.ok) return { error: MSG.notNumber };
  if (!(p.value > 0)) return { error: MSG.notPositive };
  if (p.value > MAX_ABS) return { error: MSG.tooLarge };
  return { value: p.value };
}

function reasonText(g: GuardReason): string {
  return g.kind === 'overRisk'
    ? `${BREACH_NAME.overRisk}（${formatPct(g.riskPct)}）`
    : BREACH_NAME[g.kind];
}

/** R の表示（符号を付けない。「1.6R」） */
function rText(r: number): string {
  return formatR(r).replace(/^\+/, '');
}

function riskText(c: HoldCheck, plan: PlanFacts): string | null {
  const risk = c.risk;
  if (risk === undefined) return null;
  if (!(risk.r > 0)) return HOLD_TEXT.noLoss;
  const parts = [rText(risk.r)];
  if (risk.riskYen !== undefined) parts.push(formatAmount(risk.riskYen, plan.currency));
  if (risk.riskPct !== undefined) parts.push(formatPct(risk.riskPct));
  return parts.join(' · ');
}

/** 7.1 の増えるリスクの 1 文 */
function guardRiskLine(change: HoldChange, c: HoldCheck): string | null {
  const risk = c.risk;
  if (risk === undefined || !(risk.r > 0)) return null;
  const pct = risk.riskPct === undefined ? '' : `（資金の ${formatPct(risk.riskPct)}）`;
  if (change.kind === 'lc') {
    return `LC を ${formatPrice(change.next)} にすると、この取引のリスクは ${rText(risk.r)}${pct}になります`;
  }
  if (change.kind === 'add') {
    return `${formatPrice(change.price)} で ${formatQuantity(change.quantity)} 追加すると、この取引のリスクは合計 ${rText(risk.r)}${pct}になります`;
  }
  return null;
}

function guardOf(change: HoldChange, c: HoldCheck): HoldGuard | null {
  if (c.guard.length === 0) return null;
  const reasons = c.guard.map(reasonText);
  const afterChange =
    change.kind === 'lc'
      ? HOLD_TEXT.changedLc
      : change.kind === 'timeframe'
        ? HOLD_TEXT.changedTf
        : `負けたら B 悪い損失（${reasons.join('・')}）です`;
  return {
    reasons,
    riskLine: guardRiskLine(change, c),
    afterChange,
    key: `${change.kind}:${c.guard.map((g) => g.kind).join(',')}`,
  };
}

/** 下書きを読む（打つたびに呼ぶ） */
export function readHold(draft: HoldDraft, plan: PlanFacts): HoldReading {
  const base = holdPlanOf(plan);
  let change: HoldChange;
  switch (draft.kind) {
    case 'lc': {
      const n = positive(draft.lc);
      if (n.error) return { ...EMPTY, errors: { lc: n.error } };
      if (n.value === undefined) return EMPTY;
      change = { kind: 'lc', next: n.value };
      break;
    }
    case 'timeframe': {
      if (draft.tfFrom === '' || draft.tfTo === '') return EMPTY;
      change = { kind: 'timeframe', from: draft.tfFrom, to: draft.tfTo };
      break;
    }
    case 'add': {
      const p = positive(draft.addPrice);
      const q = positive(draft.addQuantity);
      const errors: HoldErrors = {
        ...(p.error ? { addPrice: p.error } : {}),
        ...(q.error ? { addQuantity: q.error } : {}),
      };
      if (p.value !== undefined) {
        const s = plan.side === 'L' ? 1 : -1;
        if (!(s * (p.value - plan.lc) > 0)) errors.addPrice = addDirectionError(plan.side);
      }
      if (Object.keys(errors).length > 0) return { ...EMPTY, errors };
      if (p.value === undefined || q.value === undefined) return EMPTY;
      change = { kind: 'add', price: p.value, quantity: q.value };
      break;
    }
  }
  const c = holdCheck(base, change);
  if (c === undefined) return EMPTY;
  const guard = guardOf(change, c);
  const risk =
    change.kind === 'add' && plan.quantity === undefined
      ? HOLD_TEXT.needQuantity
      : riskText(c, plan);
  return { errors: {}, risk, note: guard ? null : noteOf(change, plan), guard };
}

/**
 * ガードの無い変更の知らせ: 入る前の計画がすでに過剰リスクなら「判定には影響しません」と言わずにその 1 行（#7 のレビュー B1）、
 * 買い増しで数量か資金が無ければ過剰リスクを見られない 1 行（S1）、ほかは「判定には影響しません」
 */
function noteOf(change: HoldChange, plan: PlanFacts): string {
  const over = planOverText(plan);
  if (over !== null) return `入る前の計画がすでに${over}です`;
  if (change.kind === 'add' && (plan.quantity === undefined || plan.capitalYen === undefined)) {
    return HOLD_TEXT.overUnknown;
  }
  return HOLD_TEXT.noEffect;
}

/** 読み上げの短い要約（打つたびに変わる 1 文。ガードの中の押せるものは含めない） */
export function holdStatusText(r: HoldReading): string {
  if (r.guard) {
    return [`B 悪い損失になる変更です: ${r.guard.reasons.join('・')}`, r.guard.riskLine]
      .filter(Boolean)
      .join('。');
  }
  return [r.risk, r.note].filter(Boolean).join('。');
}

/** ガードの待ちの時計（出た時刻と鍵） */
export interface GuardTimer {
  readonly key: string;
  readonly startedAt: number;
}

/**
 * ガードの待ちの時計を進める（読むたびに呼ぶ）: ガードが無ければ無し、鍵（種類と理由）が同じなら数え続け、替わったら now から数え直す。
 * 値を打ち直すだけでは数え直さない（数字を直すたびに 30 秒やり直しにすると罰になる）
 */
export function nextGuardTimer(
  prev: GuardTimer | null,
  key: string | null,
  now: number,
): GuardTimer | null {
  if (key === null) return null;
  return prev?.key === key ? prev : { key, startedAt: now };
}
