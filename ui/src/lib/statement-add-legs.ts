// 2 枚目の明細から足を足す（#260・設計書 C73・4.7・7.6）。純関数（DOM・通信・今の時刻なし）。
// - 足す行（pickAddRows）: 読んだ行のうち、今のポジションの原資産と同じ原資産（名前の同一視 4.1）のオプションの行をすべて、
//   明細の行の順に。建てた日が違っても足す（ロール・別の日の建ても同じポジションの足。C52）。別の原資産・先物の行は足さない
// - 重複（isSameLeg）: P / C・限月・行使価格・売買・枚数・建値・決済値が同じで、建てた時刻・決済した時刻が両方にあれば同じ
//   時刻（分まで）の足は同じ足（同じ明細を 2 回選んだ・手で打った足を後から明細で読んだ）
// - 足す（planAddLegs）: 今の足の後ろへ。10 本を超えるなら 1 本も足さない。足した足は読み取りの印つき（LegRead.sheet = 足した
//   明細の通し番号・行の損益・手数料・通貨・注文の種類。損益の合わせ方は statement-positions.ts の statementPnlWithLegs）
// - ポジションの時刻と注文の種類（pointAfterAdd。C54・C26）: 本人が触っていなければ、エントリーの時刻 = 足のいちばん早い建て、
//   決済の時点を決める足が足した足なら決済の時刻 = その足の決済の時刻・注文の種類 = その行の値（逆指値なら決済の理由 = LC）
import {
  fitsListed,
  type ListedProduct,
  listedOptionInstrumentOf,
  listedOptionOf,
} from '../../../core/instrument-guess';
import { positionExitPoint } from '../../../core/option';
import type { InstrumentRecord } from '../../../core/record';
import { fromLocalInput, toLocalInput } from './datetime';
import { findInstrument, nameKey } from './instrument-name';
import { fromAddedStatement, isSameLeg, type LegDraft, MAX_LEGS, readLegs } from './legs-form';

export { isSameLeg };

import type { Draft, DraftField } from './record-form';
import type { FieldMark, Marks, ReadRow } from './statement-fill';
import { legDraftOf, optionBaseOf } from './statement-positions';
import type { TzId } from './statement-tz';

/** ボタンの文字（足の一覧の ［＋ 足］ の隣。操作の言葉は「追加」= ui-guidelines 8.1） */
export const ADD_LEGS_LABEL = '明細から追加';

export const ADD_LEGS_MSG = {
  /** 押せない理由: 1 段目の明細の読み取り中 */
  statementReading: '明細を読み取っています。終わってから追加してください',
  /** 押せない理由・保存の帯: 足の読み取り中 */
  reading: '明細の足を読み取っています',
  /** 押せない理由: 足が 10 本 */
  full: `足は ${MAX_LEGS} 本までです`,
  allPresent: 'この明細の足はすべて入っています',
  noRows: 'このポジションの原資産のオプションの行がありません',
  chooseInstrument: '先に銘柄を選んでください',
  /** 銘柄の乗数・価格の通貨が、明細のオプションの 1 枚と違う（C133） */
  multiplier: '銘柄の乗数か価格の通貨が、明細のオプションと違うため追加していません',
  unchanged: '足は変わっていません。',
  pnlTyped: '損益は打った値のままです',
  cancelled: '読み取りをキャンセルしました。足は変わっていません。',
} as const;

export const addedText = (n: number) => `明細から足を ${n} 本追加しました`;
export const skippedText = (n: number) => `別の原資産・先物の ${n} 行は追加していません`;
export const duplicateText = (n: number) => `同じ足 ${n} 本は追加していません`;
export const tooManyText = (now: number, add: number) =>
  `足は ${MAX_LEGS} 本までです（今 ${now} 本 · この明細から ${add} 本）`;

/** 読み取りの失敗の文: 今の決まった文言の 1 文目 +「足は変わっていません。」（例: 「今日の読み取りの上限に達しました。足は…」） */
export function failedText(message: string): string {
  const i = message.indexOf('。');
  const first = i < 0 ? `${message}。` : message.slice(0, i + 1);
  return `${first}${ADD_LEGS_MSG.unchanged}`;
}

/**
 * 原資産の名前の鍵（名前の同一視 4.1 の後に末尾のオプションの印「オプション」「オプ」「OP」を外す。「XYZ」「XYZオプション」
 * 「XYZOP」を同じにする。銘柄の当て方 optionInstrumentName と同じ印）。日経 225 のオプションは書き方によらず大きさごとに 1 つの鍵
 * （「225OP」と「日経225」は同じ・ミニは別。C133）
 */
export function underlyingKey(name: string): string {
  const listed = listedOptionOf(name);
  if (listed !== null) return listedKey(listed);
  return nameKey(optionBaseOf(name) ?? name);
}

const listedKey = (p: ListedProduct): string => `listed:${p.id}:${p.size}`;

/**
 * 今のポジションの原資産の鍵（R2）。銘柄の欄が決まっていればその銘柄の原資産（一覧の underlying、無ければ名前）、空なら
 * 明細のオプションの行の原資産が 1 種類のときだけそれ（2 種類以上は「先に銘柄を選んでください」、0 は足す行が無い）。
 * 日経 225 の銘柄は、乗数・価格の通貨が大きさの取引所の値と違えば追加しない（足は銘柄の乗数で計算するので桁が狂う。C133）
 */
export function positionUnderlying(
  instrumentName: string,
  instruments: readonly InstrumentRecord[],
  rows: readonly ReadRow[],
): { readonly key: string } | { readonly reason: 'chooseInstrument' | 'multiplier' | 'noRows' } {
  const name = instrumentName.trim();
  if (name !== '') {
    const inst = findInstrument(name, instruments);
    // ミニは名前にだけ書かれていることがある（原資産は「日経225」）ので、銘柄の全体で大きさを見る
    const listed =
      (inst === undefined ? null : listedOptionInstrumentOf(inst)) ??
      listedOptionOf(inst?.underlying ?? name);
    if (listed === null) return { key: underlyingKey(inst?.underlying ?? name) };
    const some = rows.some((r) => listedOptionOf(r.option?.underlying ?? '') !== null);
    if (inst !== undefined && some && !fitsListed(inst, listed)) return { reason: 'multiplier' };
    return { key: listedKey(listed) };
  }
  const keys = new Set(
    rows
      .map((r) => r.option?.underlying ?? null)
      .filter((u): u is string => u !== null)
      .map(underlyingKey),
  );
  const [only] = keys;
  if (keys.size === 0 || only === undefined) return { reason: 'noRows' };
  if (keys.size > 1) return { reason: 'chooseInstrument' };
  return { key: only };
}

/** 足す行の番号（明細の行の順）と、足さない行（別の原資産・先物・原資産の読めないオプションの行）の数 */
export function pickAddRows(
  rows: readonly ReadRow[],
  key: string,
): { readonly rows: readonly number[]; readonly skipped: number } {
  const picked: number[] = [];
  rows.forEach((r, i) => {
    const u = r.option?.underlying;
    if (u != null && underlyingKey(u) === key) picked.push(i);
  });
  return { rows: picked, skipped: rows.length - picked.length };
}

export interface AddLegsInput {
  /** 今の足 */
  readonly legs: readonly LegDraft[];
  readonly instrumentName: string;
  readonly instruments: readonly InstrumentRecord[];
  /** 読んだ明細の行（parseReadResponse の行） */
  readonly rows: readonly ReadRow[];
  /** 足す明細の通し番号（1 から） */
  readonly sheet: number;
  /** 時間帯の書かれていない明細の時刻を直す時間帯（1 枚目で選んだ・端末に覚えた。無ければ足の時刻を入れない） */
  readonly zone: TzId | null;
}

export type AddLegsPlan =
  | {
      readonly kind: 'added';
      /** 足した後の足（今の足 + 足した足） */
      readonly legs: readonly LegDraft[];
      readonly added: number;
      readonly duplicates: number;
      readonly skipped: number;
      /** 結果の 1 行 */
      readonly notice: string;
    }
  | { readonly kind: 'none' | 'tooMany'; readonly notice: string };

/** 2 枚目の明細の行 → 足す足の案（R2〜R4）。今の足は変えない */
export function planAddLegs(input: AddLegsInput): AddLegsPlan {
  const pos = positionUnderlying(input.instrumentName, input.instruments, input.rows);
  if ('reason' in pos) return { kind: 'none', notice: ADD_LEGS_MSG[pos.reason] };
  const pick = pickAddRows(input.rows, pos.key);
  if (pick.rows.length === 0) return { kind: 'none', notice: ADD_LEGS_MSG.noRows };
  const fresh: { readonly raw: number; readonly leg: LegDraft }[] = [];
  let duplicates = 0;
  for (const i of pick.rows) {
    const row = input.rows[i] as ReadRow;
    const leg = legDraftOf(row, i, [], input.zone);
    if (input.legs.some((l) => isSameLeg(l, leg))) duplicates++;
    else fresh.push({ raw: i, leg });
  }
  const skippedNote = pick.skipped > 0 ? skippedText(pick.skipped) : null;
  if (fresh.length === 0) {
    return { kind: 'none', notice: ADD_LEGS_MSG.allPresent };
  }
  if (input.legs.length + fresh.length > MAX_LEGS) {
    return { kind: 'tooMany', notice: tooManyText(input.legs.length, fresh.length) };
  }
  const unit = fresh.map((f) => f.raw);
  const legs = fresh.map(({ raw, leg }) => {
    const row = input.rows[raw] as ReadRow;
    return {
      ...leg,
      read: {
        ...(leg.read as NonNullable<LegDraft['read']>),
        unit,
        sheet: input.sheet,
        pnl: row.pnl,
        fee: row.feesTotal,
        currency: row.pnlCurrency,
        orderType: row.exitOrderType,
      },
    };
  });
  const notice = [
    addedText(fresh.length),
    ...(duplicates > 0 ? [duplicateText(duplicates)] : []),
    ...(skippedNote ? [skippedNote] : []),
  ].join('。');
  return {
    kind: 'added',
    legs: [...input.legs, ...legs],
    added: fresh.length,
    duplicates,
    skipped: pick.skipped,
    notice,
  };
}

/** ［明細から足す］ を押せない理由（R1。押せれば null） */
export function addLegsBlock(p: {
  readonly statementReading: boolean;
  readonly legReading: boolean;
  readonly legs: number;
}): string | null {
  if (p.statementReading) return ADD_LEGS_MSG.statementReading;
  if (p.legReading) return ADD_LEGS_MSG.reading;
  if (p.legs >= MAX_LEGS) return ADD_LEGS_MSG.full;
  return null;
}

/**
 * 決済の時点（C54）を決める足が追加した明細の足か（#260 のレビュー N2。足を消した後に、追加で替えた注文の種類・決済の時刻を
 * 戻すかを決める）。足がそろっていない・時点が決まらないときは null（分からないので何も戻さない）
 */
export function pointIsAdded(legs: readonly LegDraft[]): boolean | null {
  const parsed = readLegs(legs).legs;
  const point = parsed === undefined ? undefined : positionExitPoint(parsed);
  if (point === undefined || parsed === undefined) return null;
  const at = parsed.findIndex((l) => l.id === point.legId);
  const leg = at >= 0 ? legs[at] : undefined;
  return point.kind === 'closed' && leg !== undefined && fromAddedStatement(leg);
}

/** pointAfterAdd が変える欄（［元に戻す］ で戻す欄と同じ） */
export const POINT_FIELDS = [
  'entryTime',
  'exitTime',
  'exitOrderType',
  'exitReason',
  'stopOrderPlaced',
] as const satisfies readonly (keyof Draft)[];

/**
 * 足した後のポジションの時刻・注文の種類・決済の理由の既定（R6。C54・C26）。本人が触った欄（touched）は変えない。
 * 時間帯を確かめていない欄（印 tz）は変えない。marks は 1 枚目の明細の印（手入力なら null = 印を付けない）
 * - エントリーの時刻: 足のいちばん早い建て（すべての足に時刻があるとき、または今の値がそれより遅いとき）
 * - 決済の時点（positionExitPoint）を決める足が足した明細の足（決済した足）なら: 決済の時刻 = その足の決済の時刻、
 *   注文の種類 = その行の値。逆指値なら決済の理由 = LC（印「明細から」）・逆指値を入れた、でなければ「明細から」の既定を外す
 */
export function pointAfterAdd(
  draft: Draft,
  marks: Marks | null,
  touched: ReadonlySet<DraftField>,
): { readonly draft: Draft; readonly marks: Marks | null } {
  const patch: { -readonly [K in keyof Draft]?: Draft[K] } = {};
  const m: Partial<Record<DraftField, FieldMark>> | null = marks ? { ...marks } : null;
  const known = draft.legs.map((l) => l.entryTime).filter((t): t is number => t !== undefined);
  if (!touched.has('entryTime') && marks?.entryTime !== 'tz' && known.length > 0) {
    const min = Math.min(...known);
    const cur = draft.entryTime.trim() === '' ? undefined : fromLocalInput(draft.entryTime.trim());
    const all = known.length === draft.legs.length;
    if ((cur === undefined && all) || (cur !== undefined && cur > min)) {
      patch.entryTime = toLocalInput(min);
      if (m) m.entryTime = 'read';
    }
  }
  const legs = readLegs(draft.legs).legs;
  const point = legs === undefined ? undefined : positionExitPoint(legs);
  const at = point?.kind === 'closed' ? (legs?.findIndex((l) => l.id === point.legId) ?? -1) : -1;
  const pointLeg = at >= 0 ? draft.legs[at] : undefined;
  if (point !== undefined && pointLeg && fromAddedStatement(pointLeg)) {
    if (!touched.has('exitTime') && marks?.exitTime !== 'tz' && point.time !== undefined) {
      patch.exitTime = toLocalInput(point.time);
      if (m) m.exitTime = 'read';
    }
    const type = pointLeg.read?.orderType ?? 'unknown';
    patch.exitOrderType = type;
    const stop = type === 'stop';
    patch.stopOrderPlaced = stop ? 'placed' : 'unanswered';
    if (!touched.has('exitReason')) {
      if (stop) {
        patch.exitReason = 'lc';
        if (m) m.exitReason = 'statement';
      } else if (m?.exitReason === 'statement') {
        patch.exitReason = 'other';
        delete m.exitReason;
      }
    }
  }
  const same = (Object.keys(patch) as (keyof Draft)[]).every((k) => patch[k] === draft[k]);
  return { draft: same ? draft : { ...draft, ...patch }, marks: m };
}

/** ［明細から追加］ の状態（#260。記録する画面と編集の画面の controller が持つ。足の一覧の中の 1 行） */
export interface LegAddState {
  readonly phase: 'reading' | 'done' | 'failed';
  /** 結果の 1 行（読み取り中は null） */
  readonly notice: string | null;
  /** ［元に戻す］ が押せる（追加した直後だけ） */
  readonly undo: boolean;
  /** 明細のプレビューの ✕ で追加した明細を消した知らせ（［元に戻す］ は消す前に戻す。#339） */
  readonly removed?: true;
  /**
   * 知らせを出す場所（#288・C84）: 省略 = 足の一覧（［明細から追加］）、statement = 明細の場所（1 段目の明細の枠の ［明細を追加］ と、
   * まとめて選んだ 2 枚目からの明細。1 段目の明細の枠と 2 段目の入れたもののカード）
   */
  readonly place?: LegAddPlace;
}

export type LegAddPlace = 'statement';

/** 1 段目の明細の枠の操作の文字（#288。足の一覧の ［明細から追加］ と同じ動き。操作の言葉は「追加」= ui-guidelines 8.1） */
export const STAGE1_ADD_LEGS_LABEL = '明細を追加';

/** 足と POINT_FIELDS の写し（［元に戻す］ の戻り先・最初に追加する前の値） */
export function pointFields(d: Draft): Partial<Draft> {
  const out: Record<string, unknown> = { legs: d.legs };
  for (const f of POINT_FIELDS) out[f] = d[f];
  return out as Partial<Draft>;
}

/**
 * ［元に戻す］ で戻す欄（#260 の R4）: 追加した直後の値（after）のままの欄だけを追加する前（before）の値へ。追加した後に本人が
 * 直した欄は今のまま
 */
export function undoAddPatch(
  current: Draft,
  before: Partial<Draft>,
  after: Partial<Draft>,
): Partial<Draft> {
  const back: Record<string, unknown> = {};
  for (const k of Object.keys(before) as (keyof Draft)[]) {
    if (current[k] === after[k]) back[k] = before[k];
  }
  return back as Partial<Draft>;
}

/**
 * 足が変わった後の決済の時点（#260 のレビュー N2）: 時点が追加した足ならその足の値（pointAfterAdd）、追加した足でなくなったら
 * 最初に追加する前の値（base）へ（本人が触った決済の時刻・決済の理由は戻さない。注文の種類と逆指値を入れたかは証拠なので戻す）。
 * 時点が決まらない（足がそろっていない・時刻が無い）間・base が無い間は変えない
 */
export function repointLegs(
  draft: Draft,
  marks: Marks | null,
  base: { readonly draft: Partial<Draft>; readonly marks: Marks | null } | null,
  touched: ReadonlySet<DraftField>,
): { readonly draft: Draft; readonly marks: Marks | null } {
  const added = pointIsAdded(draft.legs);
  if (base === null || added === null) return { draft, marks };
  if (added) return pointAfterAdd(draft, marks, touched);
  const patch: Record<string, unknown> = {
    exitOrderType: base.draft.exitOrderType,
    stopOrderPlaced: base.draft.stopOrderPlaced,
  };
  const m: Partial<Record<DraftField, FieldMark>> | null = marks ? { ...marks } : null;
  for (const f of ['exitTime', 'exitReason'] as const) {
    if (touched.has(f)) continue;
    patch[f] = base.draft[f];
    if (m) {
      const was = base.marks?.[f];
      if (was === undefined) delete m[f];
      else m[f] = was;
    }
  }
  const same = Object.keys(patch).every((k) => patch[k] === draft[k as keyof Draft]);
  return same ? { draft, marks } : { draft: { ...draft, ...(patch as Partial<Draft>) }, marks: m };
}

/**
 * 足の一覧の知らせに「損益は打った値のままです」を添えるか（#263 のレビュー 5）: 明細から追加した足があり、損益の欄を本人が
 * 打った・直した（明細の値でない）とき。追加の後に損益の欄を直したときも添える。知らせに既にあれば添えない（二重に出さない）
 */
export function legNoticeWithPnl(
  notice: string | null,
  p: { readonly hasAdded: boolean; readonly pnlTyped: boolean },
): string | null {
  if (!p.hasAdded || !p.pnlTyped) return notice;
  if (notice?.includes(ADD_LEGS_MSG.pnlTyped)) return notice;
  return notice === null ? ADD_LEGS_MSG.pnlTyped : `${notice}。${ADD_LEGS_MSG.pnlTyped}`;
}
