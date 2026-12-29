// 約定の履歴から取り込むときに足す銘柄（#390・設計書 7.5・C111）の純関数。DOM・通信・今の時刻に触れない。
// - 一覧に無い名前は、記録する画面と同じ当て方（C93 の guessInstrument。オプションは明細のポジション（#118）の optionInstrumentName と
//   underlyingKindOf）で足す銘柄を決め、保存までは仮の銘柄（ID = 「new:」+ 名前の同一視）で取引・ポジションを組む
//   （fill-import.ts の buildImport）。本当の ID は保存の直前に足してから組み直して当てる（fill-import-controller.ts）
// - 乗数・価格の通貨は当てず、取り込む前の 1 回だけ本人が入れる（R4）: 先物・現物・CFD はどちらも任意（空 = C93 の既定 =
//   乗数 1・価格の通貨 未設定。価格の通貨を選んでも乗数の空は 1。#428 で、#390 の E5 を上書き）。オプションは乗数が必須
//   （入れるまでポジションを取り込む数に入れない）・価格の通貨の既定は口座の通貨（#118 と同じ）
// - 株の約定履歴（#393・C117）の足す銘柄は当てた既定（defaults = 乗数 1・価格の通貨 JPY）を持ち、空の欄はその既定で足す
//   （日経 225 の上場の先物・オプションも同じ = 取引所の乗数・JPY。C133。
//   株は CSV の形が株・円を決めている。乗数の入力を待たない・価格の通貨だけを入れても誤りにしない）
import type {
  InstrumentBody,
  InstrumentRecord,
  PendingTradeRecord,
  ProductForm,
  UnderlyingKind,
} from '../../../core/record';
import { nameKey } from './instrument-name';
import { hasBadChar, lengthOf, NAME_MAX } from './record-form';
import { readCurrency, readPositive } from './settings-form';

/** 仮の銘柄の ID の頭（API の銘柄の ID はこの形にならない） */
export const PENDING_PREFIX = 'new:';

/** 仮の銘柄の ID か */
export const isPendingId = (id: string): boolean => id.startsWith(PENDING_PREFIX);

/** 名前 → 仮の銘柄の ID */
export const pendingIdOf = (name: string): string => `${PENDING_PREFIX}${nameKey(name)}`;

/** 足す銘柄の当てた欄（乗数・数量の刻み・価格の通貨は当てない） */
export interface AdditionCreate {
  readonly underlying?: string;
  readonly underlyingKind: UnderlyingKind;
  readonly productForm: ProductForm;
  /**
   * 空の欄の既定（株の約定履歴（#393）と、日経 225・日経平均VI の上場の先物・オプション（C133））。無ければ今の既定（乗数 1・価格の通貨 未設定 / オプションは口座の通貨）
   */
  readonly defaults?: { readonly multiplier: number; readonly priceCurrency: string };
}

/** 確認の画面の追加する銘柄 1 つ */
export interface InstrumentAddition {
  /** 仮の銘柄の ID */
  readonly id: string;
  readonly name: string;
  readonly create: AdditionCreate;
  /**
   * 当てた欄を銘柄の追加の本文に入れるか（名前だけで足す今の形から変わる値がある = C93 の guessed。オプションは常に入れる）。
   * 入れないときは名前だけで足す（既定は API が埋める）
   */
  readonly sendCreate: boolean;
  /** この銘柄を使う候補の ID（一覧の並び） */
  readonly candidates: readonly string[];
}

/** 打った文字（欄ごと） */
export interface AdditionText {
  readonly multiplier: string;
  readonly priceCurrency: string;
}

export const EMPTY_ADDITION_TEXT: AdditionText = { multiplier: '', priceCurrency: '' };

/** 組み方に渡す値（読めた値だけ。空・形の誤りは null） */
export interface AdditionValue {
  readonly multiplier: number | null;
  readonly priceCurrency: string | null;
}

export interface AdditionReading {
  /** 銘柄の追加の本文に入れる乗数（null = 入れない） */
  readonly multiplier: number | null;
  /** 銘柄の追加の本文に入れる価格の通貨（null = 入れない = 未設定） */
  readonly priceCurrency: string | null;
  readonly errors: { readonly multiplier?: string; readonly priceCurrency?: string };
  /** 乗数を待っている（オプションの乗数が空。誤りではない） */
  readonly awaiting: boolean;
  /** 誤りが無く、足せる */
  readonly ready: boolean;
}

/** 文言（欄の誤りは設定の画面と同じ文） */
export const ADDITION_MSG = {
  /** オプションの乗数待ちで選んだ取引が 0 件のときの主のボタンの理由（R4。先物・現物・CFD の乗数の空は誤りにしない。#428） */
  multiplierRequired: '乗数を入力してください',
  /** オプションの乗数が空（R4・E7） */
  awaiting: '乗数を入力すると取り込めます',
} as const;

/** 1 銘柄の打った文字を読む（R4） */
export function readAddition(
  a: Pick<InstrumentAddition, 'create'>,
  text: AdditionText,
  accountCurrency: string,
): AdditionReading {
  const option = a.create.productForm === 'option';
  const errors: { multiplier?: string; priceCurrency?: string } = {};
  const mText = text.multiplier.trim();
  const cText = text.priceCurrency.trim();
  let multiplier: number | null = null;
  if (mText !== '') {
    const m = readPositive(mText);
    if (m.ok) multiplier = m.value;
    else errors.multiplier = m.error;
  }
  let priceCurrency: string | null = null;
  const c = readCurrency(cText);
  if (c.ok) priceCurrency = c.value;
  else errors.priceCurrency = c.error;
  const defaults = a.create.defaults;
  if (defaults !== undefined) {
    if (mText === '') multiplier = defaults.multiplier;
    if (priceCurrency === null && errors.priceCurrency === undefined)
      priceCurrency = defaults.priceCurrency;
  }
  if (option && priceCurrency === null && errors.priceCurrency === undefined)
    priceCurrency = accountCurrency;
  const awaiting = option && mText === '' && defaults === undefined;
  const hasError = errors.multiplier !== undefined || errors.priceCurrency !== undefined;
  return { multiplier, priceCurrency, errors, awaiting, ready: !hasError && !awaiting };
}

/**
 * 打った文字 → 組み方に渡す値（形の誤りの欄は null = 入れていないのと同じに組む。誤りは readAddition が出し、主のボタンを
 * 止める）。オプションの価格の通貨の既定（口座の通貨）は組み方が当てる
 */
export function additionValuesOf(
  texts: Readonly<Record<string, AdditionText>>,
): Record<string, AdditionValue> {
  const out: Record<string, AdditionValue> = {};
  for (const [id, t] of Object.entries(texts)) {
    const m = t.multiplier.trim() === '' ? null : readPositive(t.multiplier);
    const c = readCurrency(t.priceCurrency);
    out[id] = {
      multiplier: m?.ok ? m.value : null,
      priceCurrency: c.ok ? c.value : null,
    };
  }
  return out;
}

/** 2 つの値の表が同じか（組み直すかの判断） */
export function sameValues(
  a: Readonly<Record<string, AdditionValue>>,
  b: Readonly<Record<string, AdditionValue>>,
): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every(
    (k) =>
      b[k] !== undefined &&
      a[k]?.multiplier === b[k]?.multiplier &&
      a[k]?.priceCurrency === b[k]?.priceCurrency,
  );
}

/**
 * 足せる名前か（API の銘柄の名前の検査 = 1〜40 字・制御文字なし。原資産も同じ。通らない名前は足さずに「銘柄が一覧に無い」）
 */
export function addableName(name: string, underlying?: string): boolean {
  const n = name.trim();
  if (n === '' || lengthOf(n) > NAME_MAX || hasBadChar(n)) return false;
  if (underlying !== undefined && (lengthOf(underlying) > NAME_MAX || hasBadChar(underlying)))
    return false;
  return true;
}

/**
 * 仮の銘柄（組み方の入力。保存のときに API が写す値と同じ値にする = 足した後に組み直しても本文が変わらない）。オプションの
 * 乗数が無い間は 1（ポジションは乗数待ちで、損益を出さない）
 */
export function pendingInstrumentOf(
  name: string,
  create: AdditionCreate,
  value: AdditionValue | undefined,
  accountCurrency: string,
): InstrumentRecord {
  const option = create.productForm === 'option';
  return {
    id: pendingIdOf(name),
    name,
    ...(create.underlying === undefined ? {} : { underlying: create.underlying }),
    underlyingKind: create.underlyingKind,
    productForm: create.productForm,
    priceCurrency:
      value?.priceCurrency ?? create.defaults?.priceCurrency ?? (option ? accountCurrency : null),
    multiplier: value?.multiplier ?? create.defaults?.multiplier ?? 1,
    quantityStep: 1,
    createdAt: 0,
    updatedAt: 0,
  };
}

/** 銘柄の追加の本文（POST /api/instruments。E3・E4・E7） */
export function additionBody(a: InstrumentAddition, r: AdditionReading): InstrumentBody {
  const option = a.create.productForm === 'option';
  const create = a.sendCreate || option;
  return {
    name: a.name,
    ...(create && a.create.underlying !== undefined ? { underlying: a.create.underlying } : {}),
    ...(create && !(option && a.create.underlyingKind === 'other')
      ? { underlyingKind: a.create.underlyingKind }
      : {}),
    ...(create ? { productForm: a.create.productForm } : {}),
    ...(r.multiplier === null ? {} : { multiplier: r.multiplier }),
    ...(r.priceCurrency === null ? {} : { priceCurrency: r.priceCurrency }),
  };
}

/** 追加する銘柄の打った文字（無ければ空） */
export const textOf = (texts: Readonly<Record<string, AdditionText>>, id: string): AdditionText =>
  texts[id] ?? EMPTY_ADDITION_TEXT;

/** 明細の損益から逆算する乗数に使う取引の欄（#428 のレビュー） */
export type MultiplierFacts = Pick<
  PendingTradeRecord,
  'side' | 'entries' | 'exit' | 'statementPnlYen' | 'fees'
>;

/**
 * 明細の損益から逆算した乗数（#428 のレビュー F1・デザイン 1。見せて ［入れる］ で欄に入れるだけ。黙って入れない）。
 * 1 件ごとに 乗数 = (明細の損益 + 手数料) ÷ Σ s(決済 − イン_i) × 数量_i ÷ 為替（core/pnl.ts の明細からの逆算と同じ条件 =
 * 決済の価格・明細の損益があり、値動き ≠ 0・損益 ≠ 0・符号が合う）。為替は価格の通貨 = 口座の通貨（未設定は口座の通貨とみなす）
 * のときだけ 1 とし、違う通貨なら出さない（取り込みの本文は為替を持たない）。有効数字 6 桁に丸め、逆算できた取引の値が
 * 1 つにそろうときだけ返す（取引ごとに違えば null）。正の有限の数でなければ null
 */
export function inferredMultiplier(
  trades: readonly MultiplierFacts[],
  priceCurrency: string | null,
  accountCurrency: string,
): number | null {
  if (priceCurrency !== null && priceCurrency !== accountCurrency) return null;
  const values = new Set<number>();
  for (const t of trades) {
    const exit = t.exit.price;
    if (exit === undefined || t.statementPnlYen === undefined || t.side === undefined) continue;
    const sign = t.side === 'L' ? 1 : -1;
    let move = 0;
    let ok = true;
    for (const e of t.entries) {
      if (e.price === undefined) ok = false;
      else move += sign * (exit - e.price) * e.quantity;
    }
    if (!ok || move === 0 || !Number.isFinite(move)) continue;
    const net = t.statementPnlYen + t.fees.reduce((acc, f) => acc + f.amountYen, 0);
    if (net === 0 || Math.sign(net) !== Math.sign(move)) continue;
    const m = Number((net / move).toPrecision(6));
    if (!Number.isFinite(m) || m <= 0) continue;
    values.add(m);
  }
  return values.size === 1 ? ([...values][0] ?? null) : null;
}
