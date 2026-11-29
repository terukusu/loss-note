// 振り返りの期間の帯と期間のシート（#142。設計書 9.2 の振り返りの行・C44・ui-guidelines 9.3）。DOM・通信なし。「今」は引数で受ける。
// - 帯は 5 つ: 1日・7日・1か月・3か月・5 つ目（今月を選んでいるときは「今月」、ほかは「指定」）。5 つ目は押すと期間のシート
// - シートは 6 つ（1日・7日・今月・1か月・3か月・日付を指定）から 1 つ。日付を指定のときだけ開始日・終了日、取り込みの切り替えは
//   期間に取り込んだ取引があるときだけ（決めるのは画面）。［適用］ で URL を置き換える（同じなら変えない = period.ts の periodActions）
// - 開いたときの選択（R4）: 5 つ目から = 今が今月・指定ならそのまま、ほかは「日付を指定」。［変更］（取り込みの 1 行）から = 今の期間。
//   日付の最初の値は今の期間の範囲（1 日目〜最後の日。指定の誤りは書いたままの値）
import {
  PERIOD_KEYS,
  PERIOD_LABEL,
  type PeriodKey,
  type PeriodSelection,
  periodRange,
  ymdOf,
  ymdText,
} from './period';

export const PERIOD_SHEET_ID = 'period-sheet';
export const PERIOD_SHEET_TITLE = '期間';
/** シートの中の 6 つの選択肢の読み上げの名前（帯の「期間」と分ける） */
export const PERIOD_SHEET_GROUP = '期間を選ぶ';
export const PERIOD_FROM_ID = 'period-from';
export const PERIOD_TO_ID = 'period-to';
/** URL で開いた誤りの指定の期間の 1 行（集計しない） */
export const PERIOD_ERROR_ID = 'review-period-error';
export const PERIOD_APPLY = '適用';
/** 範囲の行の下の今の状態の 1 行と ［変更］ の包みのクラス（［適用］ の後のフォーカスの戻し先を探す） */
export const CHANGE_CLASS = 'review__change';
export const PERIOD_CHANGE = '変更';
export const IMPORTS_LABEL = '取り込んだ取引を含めて集計する';

/** 帯の 4 つ（押すとすぐ置き換える） */
const BAR_KEYS: readonly PeriodKey[] = ['1d', '7d', '1m', '3m'];

/** シートの中の文字（指定は「日付を指定」） */
export const SHEET_LABEL: Readonly<Record<PeriodKey, string>> = {
  ...PERIOD_LABEL,
  custom: '日付を指定',
};

/** 帯の 5 つ目か（今月・指定。押すとシートを開く） */
export function isSheetKey(key: PeriodKey): boolean {
  return !BAR_KEYS.includes(key);
}

export interface BarOption {
  readonly value: PeriodKey;
  readonly label: string;
}

/** 帯の 5 つの選択肢（5 つ目は今月なら「今月」・ほかは「指定」。値が選択と同じなら選ばれて見える） */
export function barOptions(sel: PeriodSelection): readonly BarOption[] {
  const fifth: PeriodKey = sel.key === 'month' ? 'month' : 'custom';
  return [
    ...BAR_KEYS.map((k) => ({ value: k, label: PERIOD_LABEL[k] })),
    { value: fifth, label: PERIOD_LABEL[fifth] },
  ];
}

export interface PeriodDraft {
  readonly key: PeriodKey;
  /** 開始日・終了日（YYYY-MM-DD。空 = 未選択） */
  readonly from: string;
  readonly to: string;
  readonly imports: boolean;
  /** ［適用］ を押したときの日付の誤り（終了日の下。変えたら消す） */
  readonly error: string | null;
}

/** シートを開いた（via: slot = 帯の 5 つ目・change = 取り込みの 1 行の ［変更］・誤りの 1 行の ［変更］） */
export function openDraft(sel: PeriodSelection, now: number, via: 'slot' | 'change'): PeriodDraft {
  const key: PeriodKey = via === 'change' || isSheetKey(sel.key) ? sel.key : 'custom';
  const r = periodRange(sel, now);
  const dates = r.ok
    ? { from: ymdText(ymdOf(r.from)), to: ymdText(ymdOf(r.to - 1)) }
    : { from: sel.from ?? '', to: sel.to ?? '' };
  return { key, ...dates, imports: sel.imports, error: null };
}

/** 下書きを変えた（誤りは消す） */
export function editDraft(
  d: PeriodDraft,
  patch: Partial<Pick<PeriodDraft, 'key' | 'from' | 'to' | 'imports'>>,
): PeriodDraft {
  return { ...d, ...patch, error: null };
}

/** 下書き → 選択（日付を指定は日付を付ける） */
export function draftSelection(d: PeriodDraft): PeriodSelection {
  if (d.key !== 'custom') return { key: d.key, imports: d.imports };
  return {
    key: 'custom',
    ...(d.from ? { from: d.from } : {}),
    ...(d.to ? { to: d.to } : {}),
    imports: d.imports,
  };
}

export type ApplyResult =
  | { readonly ok: true; readonly selection: PeriodSelection }
  | { readonly ok: false; readonly draft: PeriodDraft };

/** ［適用］（日付を指定の誤りはシートの中に出して閉じない。R3） */
export function applyDraft(d: PeriodDraft, now: number): ApplyResult {
  const selection = draftSelection(d);
  const r = periodRange(selection, now);
  if (!r.ok) return { ok: false, draft: { ...d, error: r.error } };
  return { ok: true, selection };
}

export interface SheetOption {
  readonly value: PeriodKey;
  readonly label: string;
  /** 範囲の文字（「11/13〜11/19」。日付を指定は「1 年以内」） */
  readonly range: string;
}

/** シートの 6 つの選択肢（範囲の文字つき。取り込みの有無は範囲に関係しない） */
export function sheetOptions(now: number): readonly SheetOption[] {
  return PERIOD_KEYS.map((k) => {
    if (k === 'custom') return { value: k, label: SHEET_LABEL[k], range: '1 年以内' };
    const r = periodRange({ key: k, imports: false }, now);
    return { value: k, label: SHEET_LABEL[k], range: r.ok ? r.label : '' };
  });
}
