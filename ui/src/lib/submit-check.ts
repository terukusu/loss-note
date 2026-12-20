// 押せる ［記録する］・［保存］ の「押した後」（設計書 C85・Issue 290・ui-guidelines 10.4）。DOM なし。
// 足りない・誤りがあっても主のボタンは押せる形のままにし、押したら保存せずに、画面の並びで最初に直す欄へ移して、
// 足りない欄・誤りの欄に赤の枠と欄の下の 1 行を出す（押す前は足りない欄を赤くしない。直した欄から赤が消える）。
// 下の帯の文は数ではなく名前（「未入力: LC・時間足を変えたか」「誤り: イン」）。入らなければ先頭から入るだけ +「ほか N」。
// 保存の本文・判定・検査（readDraft）は変えない: ここは readDraft の errors と missing（欄の名前の文字）を読み替えるだけ
import {
  type DraftField,
  type DraftReading,
  FIELD_LABEL,
  MISSING_LABEL,
  OPTION_LABEL,
  UNDERLYING_LABEL,
} from './record-form';
import type { NamedFieldId } from './record-screen';
import { TZ_MISSING } from './statement-fill';

/** 直す欄（取引の欄の DraftField と、タイムゾーンの確かめ） */
export type CheckField = DraftField | 'tz';

/** 足りない欄か誤りの欄か */
export type ProblemKind = 'missing' | 'error';

export interface Problem {
  readonly field: CheckField;
  readonly kind: ProblemKind;
  /** 足の欄のときの足の並びの番号（0 から。「足 2」の未入力・足の誤り） */
  readonly leg?: number;
  /** 日付だけだったエントリーの時・分の誤りの位置（#393・C116。2 つ目から = 欄の id は record-entry-time-<i>） */
  readonly at?: number;
}

/** 日付だけだったエントリーの時・分の欄の id（#393・C116。1 つ目は record-entry-time のまま） */
export const ENTRY_CLOCK_ID = (i: number) =>
  i === 0 ? 'record-entry-time' : `record-entry-time-${i}`;

/**
 * 欄の置き場: main = 取引の欄のシート、more = 同じシートの次の段（ほかの欄。記録する画面だけ）、tz = タイムゾーンのシート、
 * legs = 画面の足のカード（編集の画面。#281・C83。記録する画面の足は main = 取引の欄のシートの中）、
 * page = 画面の上（LC・一言・タップ。編集の画面は計画・実行のカードの LC の根拠・決済の理由・損失の見込みも。#282）
 */
export type FixPlace = 'main' | 'legs' | 'more' | 'tz' | 'page';

export interface FixTarget {
  readonly field: CheckField;
  readonly place: FixPlace;
  /** フォーカスする要素の id（Segment は radiogroup の id。タイムゾーンはシートが見出しへ移すので空） */
  readonly elementId: string;
}

/** 足りない欄の文（欄の下の 1 行） */
export const REQUIRED_MSG = {
  input: '入力してください',
  choose: '選んでください',
  lc: '価格を入れるか「LC なし」を選んでください',
  lcOption: '価格を入れるか「LC なし」「最大損失まで」を選んでください',
  legs: '足を追加してください',
  leg: (n: number) => `足 ${n} に入力していない欄があります`,
} as const;

/**
 * 画面の並び（取引の欄 → 足のカード（編集の画面だけ）→ タイムゾーン → ほかの欄 → LC・一言・タップ）。置き場の順の中でこの順。
 * 編集の画面（splitMore）は SPLIT_ORDER
 */
const ORDER: readonly CheckField[] = [
  'accountId',
  'instrumentName',
  'quantity',
  'instrumentMultiplier',
  'side',
  'entryPrice',
  'exitPrice',
  'fxRate',
  'legs',
  'entryTime',
  'exitTime',
  'tz',
  'pnlYen',
  'feeYen',
  'lcBasis',
  'exitReason',
  'lc',
  'lcNone',
  'lcMaxLoss',
  'lcLossPlan',
  'brokenCondition',
  'lcDecided',
  'lcMove',
  'lcAfter',
  'timeframeChange',
  'gapSlip',
];

/**
 * 編集の画面の並び（#282・C83）: 取引のシート（… 決済の時刻 → 損益 → 手数料）→ 足のカード → 計画（LC → 損失の見込み →
 * 崩れの条件 → LC の根拠）→ 実行（タップ → 窓・滑り → 決済の理由）
 */
const SPLIT_ORDER: readonly CheckField[] = [
  'accountId',
  'instrumentName',
  'quantity',
  'instrumentMultiplier',
  'side',
  'entryPrice',
  'exitPrice',
  'fxRate',
  'legs',
  'entryTime',
  'exitTime',
  'pnlYen',
  'feeYen',
  'tz',
  'lc',
  'lcNone',
  'lcMaxLoss',
  'lcLossPlan',
  'brokenCondition',
  'lcDecided',
  'lcBasis',
  'lcMove',
  'lcAfter',
  'timeframeChange',
  'gapSlip',
  'exitReason',
];

const PLACE_RANK: Readonly<Record<FixPlace, number>> = {
  main: 0,
  legs: 1,
  tz: 2,
  more: 3,
  page: 4,
};

const MAIN: readonly CheckField[] = [
  'accountId',
  'instrumentName',
  'quantity',
  'instrumentMultiplier',
  'side',
  'entryPrice',
  'exitPrice',
  'fxRate',
  'legs',
  'entryTime',
  'exitTime',
];
const MORE: readonly CheckField[] = ['pnlYen', 'feeYen', 'lcBasis', 'exitReason'];
const PAGE: readonly CheckField[] = [
  'lc',
  'lcNone',
  'lcMaxLoss',
  'brokenCondition',
  'lcDecided',
  'lcMove',
  'lcAfter',
  'timeframeChange',
  'gapSlip',
];

/**
 * 取引の欄のシートで名指した欄へフォーカスする要素の id（要約のチップで開いたとき。record-screen.ts が写して使う）。
 * 押した後に直す欄の id（ELEMENT_ID）もこの表から組む = 表は 1 つ（チップと押した後でフォーカスの先をずらさない。#290）
 */
export const FIELD_INPUT_ID: Readonly<Record<NamedFieldId | 'accountId', string>> = {
  instrumentName: 'record-instrument',
  side: 'record-side',
  quantity: 'record-quantity',
  entryPrice: 'record-entry',
  exitPrice: 'record-exit',
  exitTime: 'record-exit-time',
  fxRate: 'record-fx',
  entryTime: 'record-entry-time',
  instrumentMultiplier: 'record-new-multiplier',
  accountId: 'record-account',
  // 編集の画面の取引のシートの損益・手数料（要約のチップ。#282）
  pnlYen: 'record-pnl',
  feeYen: 'record-fee',
};

/** 欄の要素の id（TradeFields の欄の id。記録する画面と編集の画面で同じ）。取引の欄は FIELD_INPUT_ID のまま */
const ELEMENT_ID: Readonly<Partial<Record<CheckField, string>>> = {
  ...FIELD_INPUT_ID,
  exitReason: 'record-exit-reason',
  lc: 'record-lc',
  lcNone: 'record-lc',
  lcMaxLoss: 'record-lc',
  lcLossPlan: 'record-loss-plan',
  brokenCondition: 'record-broken',
  lcDecided: 'record-lc-decided',
  lcMove: 'record-lc-move',
  lcAfter: 'record-lc-after',
  timeframeChange: 'record-timeframe-change',
};

/** 足の一覧の行と ［＋ 足］ の id（LegList の LEG_LIST_ID と同じ形） */
const LEG_ROW_ID = (i: number) => `record-legs-${i}`;
const LEG_ADD_ID = 'record-legs-add';

/** 選ぶ欄（Segment。足りない文は「選んでください」） */
const CHOICE_FIELDS: readonly CheckField[] = ['side', 'lcDecided', 'lcMove', 'timeframeChange'];

/** 足りない欄の名前（readDraft の missing の文字）→ 欄 */
const MISSING_FIELD: ReadonlyMap<string, CheckField> = new Map<string, CheckField>([
  [MISSING_LABEL.instrumentName, 'instrumentName'],
  [MISSING_LABEL.side, 'side'],
  [MISSING_LABEL.entryPrice, 'entryPrice'],
  [MISSING_LABEL.exitPrice, 'exitPrice'],
  [MISSING_LABEL.quantity, 'quantity'],
  [MISSING_LABEL.exitTime, 'exitTime'],
  [MISSING_LABEL.lc, 'lc'],
  [MISSING_LABEL.lcMove, 'lcMove'],
  [MISSING_LABEL.timeframeChange, 'timeframeChange'],
  [OPTION_LABEL.entryPrice, 'entryPrice'],
  [OPTION_LABEL.exitPrice, 'exitPrice'],
  [OPTION_LABEL.lc, 'lc'],
  [UNDERLYING_LABEL.entryPrice, 'entryPrice'],
  [UNDERLYING_LABEL.exitPrice, 'exitPrice'],
  [UNDERLYING_LABEL.lc, 'lc'],
  [FIELD_LABEL.instrumentMultiplier, 'instrumentMultiplier'],
  [TZ_MISSING.exitTime, 'tz'],
  [TZ_MISSING.entryTime, 'tz'],
  ['足', 'legs'],
]);

function missingProblem(label: string): Problem | null {
  const field = MISSING_FIELD.get(label);
  if (field !== undefined) return { field, kind: 'missing' };
  const m = /^足 (\d+)$/.exec(label);
  if (m) return { field: 'legs', kind: 'missing', leg: Number(m[1]) - 1 };
  return null;
}

export interface CheckOptions {
  /** LC での損失の見込みの欄が LC の枠にある（売りの裸。readDraft の option.lossPlanUp）。無ければほかの欄（splitMore なら計画） */
  readonly lossPlanUp?: boolean;
  /**
   * 足の一覧が画面の足のカードにある（編集の画面。#281）。足の問題の置き場は legs（シートを開かずに足の行・［＋ 足］ へ）。
   * 省けば取引の欄のシートの中（記録する画面）
   */
  readonly legsOnPage?: boolean;
  /**
   * 「ほかの欄」の段が無い（編集の画面。#282・C83）: 損益・手数料は取引のシート（main）、LC の根拠・決済の理由・LC での損失の
   * 見込みは画面の計画・実行のカード（page）。省けば記録する画面の今の形（ほかの欄 = more）
   */
  readonly splitMore?: boolean;
  /**
   * L / S と建てたとき / 決済したときの原資産が画面の LC の枠にある（答えの画面で原資産の価格の無い振り返り待ち。#377・C108）。
   * 3 つの置き場は page（シートを開かずにその欄へ）
   */
  readonly pricesOnPage?: boolean;
  /**
   * 日付だけだった時刻の時・分の欄が画面の「時刻」の段にある（答えの画面で日付だけの欄のある振り返り待ち。#393・C116）。
   * 日付だけだった側（エントリー / 決済）の時刻の置き場だけ page。もとから時刻の欄は取引の欄のシートのまま
   */
  readonly timesOnPage?: { readonly entry: boolean; readonly exit: boolean };
}

/** pricesOnPage のとき画面に置く欄 */
const PRICE_FIELDS: readonly CheckField[] = ['side', 'entryPrice', 'exitPrice'];

const SPLIT_PLACE: Readonly<Partial<Record<CheckField, FixPlace>>> = {
  pnlYen: 'main',
  feeYen: 'main',
  lcBasis: 'page',
  exitReason: 'page',
  lcLossPlan: 'page',
};

/** 欄の置き場 */
export function placeOf(field: CheckField, opts: CheckOptions = {}): FixPlace | null {
  if (field === 'tz') return 'tz';
  if (opts.pricesOnPage && PRICE_FIELDS.includes(field)) return 'page';
  if (field === 'entryTime' && opts.timesOnPage?.entry) return 'page';
  if (field === 'exitTime' && opts.timesOnPage?.exit) return 'page';
  const split = opts.splitMore ? SPLIT_PLACE[field] : undefined;
  if (split !== undefined) return split;
  if (field === 'lcLossPlan') return opts.lossPlanUp ? 'page' : 'more';
  if (field === 'legs' && opts.legsOnPage) return 'legs';
  if (MAIN.includes(field)) return 'main';
  if (MORE.includes(field)) return 'more';
  if (PAGE.includes(field)) return 'page';
  return null;
}

/** 直す欄の一覧（画面の並びの順。同じ欄は 1 回。誤りを先に = 同じ欄に両方あれば誤り） */
export function problemsOf(read: DraftReading, opts: CheckOptions = {}): readonly Problem[] {
  const out: Problem[] = [];
  const seen = new Set<CheckField>();
  for (const f of Object.keys(read.errors) as DraftField[]) {
    if (read.errors[f] === undefined || placeOf(f, opts) === null || seen.has(f)) continue;
    seen.add(f);
    if (f === 'legs') {
      const i = read.option?.legErrors.findIndex((e) => Object.keys(e).length > 0) ?? -1;
      out.push({ field: f, kind: 'error', ...(i >= 0 ? { leg: i } : {}) });
    } else if (f === 'entryTime' && (read.dayFields?.errorAt ?? 0) > 0) {
      out.push({ field: f, kind: 'error', at: read.dayFields?.errorAt as number });
    } else out.push({ field: f, kind: 'error' });
  }
  for (const label of read.missing) {
    const p = missingProblem(label);
    if (p === null || seen.has(p.field)) continue;
    seen.add(p.field);
    out.push(p);
  }
  const order = opts.splitMore ? SPLIT_ORDER : ORDER;
  const key = (p: Problem) =>
    PLACE_RANK[placeOf(p.field, opts) ?? 'page'] * 100 + order.indexOf(p.field);
  return out.sort((a, b) => key(a) - key(b));
}

/**
 * 足の一覧の誤りの 1 行が指す先（LegList の errorAt）: 最初に直す足の行の番号、足が無ければ 'add'（［＋ 足］）、足の問題が
 * 無ければ null。押した後のフォーカスの先（targetOf）と同じ
 */
export function legFixOf(read: DraftReading, opts: CheckOptions = {}): number | 'add' | null {
  const p = problemsOf(read, opts).find((x) => x.field === 'legs');
  if (!p) return null;
  return p.leg ?? 'add';
}

/** 直す欄の移り先 */
export function targetOf(p: Problem, opts: CheckOptions = {}): FixTarget {
  const place = placeOf(p.field, opts) ?? 'page';
  const elementId =
    p.field === 'legs'
      ? p.leg !== undefined
        ? LEG_ROW_ID(p.leg)
        : LEG_ADD_ID
      : p.field === 'entryTime' && p.at !== undefined
        ? ENTRY_CLOCK_ID(p.at)
        : (ELEMENT_ID[p.field] ?? '');
  return { field: p.field, place, elementId };
}

/**
 * 最初に直す欄（R3）。直す欄が無ければ null（チャートの準備中などの知らせだけで止まっているとき）。読み取り中かは見ない
 * （押したときの分かれ目は pressOf が 1 か所で決める）
 */
export function firstFix(read: DraftReading, opts: CheckOptions = {}): FixTarget | null {
  const first = problemsOf(read, opts)[0];
  return first ? targetOf(first, opts) : null;
}

/**
 * ［記録する］・［保存］ を押したときにすること（記録する画面と編集の画面の hook の層が共有する）:
 * save = 保存を送る（そろっている・入力中でない。controller が最後の守り）、ignore = 何もしない（明細・足の読み取り中。R6。
 * 帯の知らせのまま・押した後の印も立てない）、fix = 押した後の印を立てて最初に直す欄へ（直す欄が無ければ target は null）
 */
export type PressOutcome =
  | { readonly kind: 'save' }
  | { readonly kind: 'ignore' }
  | { readonly kind: 'fix'; readonly target: FixTarget | null };

export function pressOf(
  read: DraftReading,
  opts: CheckOptions & { readonly editing: boolean; readonly reading: boolean },
): PressOutcome {
  if (!opts.editing || read.canSave) return { kind: 'save' };
  if (opts.reading) return { kind: 'ignore' };
  return { kind: 'fix', target: firstFix(read, opts) };
}

/** 押した後に欄へ渡す誤りの文（押す前は readDraft の誤りのまま。押した後は足りない欄にも 1 行。誤りの文を優先） */
export function shownErrors(
  read: DraftReading,
  attempted: boolean,
  opts: CheckOptions & { readonly option?: boolean } = {},
): DraftReading['errors'] {
  if (!attempted) return read.errors;
  const out: Partial<Record<DraftField, string>> = { ...read.errors };
  for (const label of read.missing) {
    const p = missingProblem(label);
    if (p === null || p.field === 'tz' || out[p.field] !== undefined) continue;
    out[p.field] =
      p.field === 'lc'
        ? opts.option
          ? REQUIRED_MSG.lcOption
          : REQUIRED_MSG.lc
        : p.field === 'legs'
          ? p.leg === undefined
            ? REQUIRED_MSG.legs
            : REQUIRED_MSG.leg(p.leg + 1)
          : CHOICE_FIELDS.includes(p.field)
            ? REQUIRED_MSG.choose
            : REQUIRED_MSG.input;
  }
  return out;
}

// ── 下の帯の 1 行（R5） ──

/** 帯に出す名前（括弧の添えを外す: 「LC（価格か「なし」）」→「LC」） */
export function bandName(label: string): string {
  return label.replace(/（.*）$/, '').trim();
}

/** 1 行の幅の見積もり（em。全角 = 1、半角 = 0.55、空白 = 0.3） */
export function textEm(s: string): number {
  let w = 0;
  for (const ch of s) w += ch === ' ' ? 0.3 : ch.charCodeAt(0) < 0x80 ? 0.55 : 1;
  return w;
}

/** 幅 360px の帯（文字 14px）の状態の文に入る幅（チェブロン・余白を除いた約 288px より少し狭く。ui:check が切れを測る） */
export const BAND_EM = 19;

/**
 * 帯の文: 誤り → 未入力の順に名前を並べる（「誤り: 決済 · 未入力: LC」）。入らなければ先頭から入るだけ +「ほか N」。
 * 1 つも入らないほど長い名前でも 1 つは出す（最後の守りは CSS の …）。どちらも無ければ ''
 */
export function bandText(
  errorLabels: readonly string[],
  missing: readonly string[],
  budget = BAND_EM,
): string {
  const uniq = (xs: readonly string[]) => [...new Set(xs.map(bandName).filter((x) => x !== ''))];
  const errs = uniq(errorLabels);
  const miss = uniq(missing).filter((m) => !errs.includes(m));
  const total = errs.length + miss.length;
  if (total === 0) return '';
  const build = (k: number) => {
    const e = errs.slice(0, k);
    const m = miss.slice(0, Math.max(0, k - errs.length));
    const parts = [
      e.length > 0 ? `誤り: ${e.join('・')}` : null,
      m.length > 0 ? `未入力: ${m.join('・')}` : null,
    ].filter((x) => x !== null);
    const rest = total - e.length - m.length;
    return parts.join(' · ') + (rest > 0 ? ` ほか ${rest}` : '');
  };
  for (let k = total; k >= 1; k--) {
    const t = build(k);
    if (textEm(t) <= budget || k === 1) return t;
  }
  return build(1);
}
