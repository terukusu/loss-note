// まとめて選んだスクショを一度に読む（#299・設計書 C87）。進み具合のシートの行・文と、終わった後の 1 行の純関数（DOM・通信なし）。
// - 1 段目でまとめて選んだ（2 枚以上）・［スクショを変更］ で 2 枚以上・［明細を追加］ / ［明細から追加］ で 2 枚以上・チャートの枠で
//   2 枚以上（#301。chart-batch.ts）選んだとき、
//   全部の読み取りが終わるまで画面に反映しない（controller が読み取りの結果を記憶の中に持ち、終わったら一度に反映する）
// - 読み取りの間は下のシート「読み取り中」を開き、1 枚ずつの行（何枚目 · 種類 · 結果）を出す
// - 同時に送る読み取りは BATCH_PARALLEL 本まで（batch-runner.ts。本番の 1 インスタンスは 1Gi・CPU 1 で、読み取りの CLI は 1 つ
//   約 165 MB。ADR-0013）
import type { Timeframe } from '../../../core/trade';
import { tfName } from './chart-read';
import { ADD_LEGS_MSG } from './statement-add-legs';
import { READ_MSG } from './statement-fill';

/** 同時に送る読み取りの本数（#299。上げるのは本番のメモリ・CPU を測ってから） */
export const BATCH_PARALLEL = 2;

/**
 * 行の種類: 明細 / チャート / チャートでないと分かり、1 枚目が明細として読めるのを待っている（判定中…）/ 約定の履歴（一括の
 * 取り込み。#364）
 */
export type BatchKind = 'statement' | 'chart' | 'judging' | 'fills';

/** 行の段階: 待っている / 読み取り中 / 読めた / 読めなかった / 送っていない（キャンセル・上限・ログイン切れで止めた） */
export type BatchPhase = 'waiting' | 'reading' | 'done' | 'failed' | 'skipped';

export interface BatchRow {
  readonly kind: BatchKind;
  readonly phase: BatchPhase;
  /** 結果の短い文（読めた・読めなかったとき。「足 2 本」「4 時間足」「上限に達しました」など） */
  readonly result: string | null;
}

/** 進み具合のシートの状態（controller の状態。開いている間だけある） */
export interface BatchState {
  /**
   * pick = 1 段目でまとめて選んだ・［スクショを変更］（明細とチャート）/ legs = ［明細を追加］・［明細から追加］（足だけ）/
   * charts = チャートの枠の選び直し・追加（チャートだけ。#301）/ import = 約定の履歴の一括の取り込み（#364）
   */
  readonly source: 'pick' | 'legs' | 'charts' | 'import';
  /** 送り始める前に、ほかの読み取りが終わるのを待っている（シートの先頭の 1 行。#301 の再レビュー R2） */
  readonly wait?: BatchWait;
  readonly rows: readonly BatchRow[];
}

/** 待っている先: 明細の読み取り / 足の明細の読み取り（［明細を追加］・［明細から追加］ の 1 枚）/ チャートの 1 枚の読み取り */
export type BatchWait = 'statement' | 'legs' | 'chart';

/** 待っている間の先頭の 1 行（読み上げの領域にも入れる = 待ち始めと終わりの変わり目だけ知らせる） */
export function batchWaitText(wait: BatchWait): string {
  if (wait === 'statement') return '明細の読み取りが終わってから読みます（明細を読み取り中…）';
  if (wait === 'legs') return '足の明細の読み取りが終わってから読みます（明細を読み取り中…）';
  return '読み取り中のチャートが終わってから読みます（チャートを読み取り中…）';
}

/** シートの題（ui-guidelines 9.3） */
export const BATCH_TITLE = '読み取り中';
/** シートの ID（戻るの層・dialog の id） */
export const BATCH_SHEET_ID = 'record-batch-sheet';

export const BATCH_KIND_NAME: Readonly<Record<BatchKind, string>> = {
  statement: '明細',
  chart: 'チャート',
  judging: '判定中…',
  fills: '約定の履歴',
};

/** 行の結果の短い文 */
export const BATCH_RESULT = {
  waiting: '待っています',
  reading: '読み取り中…',
  skipped: '送っていません',
  notStatement: '明細として読めません',
  notChart: 'チャートではありません',
  notFills: '約定の履歴として読めません',
  noTimeframe: '時間足なし',
  failed: '読み取れませんでした',
  notImage: '画像を読み込めません',
  limited: '上限に達しました',
  unavailable: '今は使えません',
  auth: 'ログインが切れました',
  noLegs: '足に入れる行がありません',
} as const;

/** 約定の履歴の 1 枚が読めたときの行の短い文（「12 行」。#364） */
export function fillsDoneText(rows: number): string {
  return `${rows} 行`;
}

/** 読んでいる間の保存の帯の文（シートの後ろ。まだ何も反映していない） */
export const BATCH_SAVE_NOTICE = 'スクショを読み取っています';

/** 先頭の 1 行（「3 枚を読み取っています」） */
export function batchLead(n: number): string {
  return `${n} 枚を読み取っています`;
}

/** 読み上げの 1 行（読めた・読めなかった枚数が変わったときだけ替わる = うるさくしない） */
export function batchProgress(rows: readonly BatchRow[]): string {
  const finished = rows.filter((r) => r.phase === 'done' || r.phase === 'failed').length;
  return `${finished} / ${rows.length} 枚が終わりました`;
}

/** 1 枚の行の 3 つの文（何枚目 · 種類 · 結果） */
export function batchRowView(
  row: BatchRow,
  index: number,
): { readonly no: string; readonly kind: string; readonly result: string } {
  const result =
    row.phase === 'waiting'
      ? BATCH_RESULT.waiting
      : row.phase === 'reading'
        ? BATCH_RESULT.reading
        : row.phase === 'skipped'
          ? BATCH_RESULT.skipped
          : (row.result ?? (row.phase === 'failed' ? BATCH_RESULT.failed : ''));
  return { no: `${index + 1} 枚目`, kind: BATCH_KIND_NAME[row.kind], result };
}

/** 明細の読み取りの失敗の決まった文言 → 行の短い文 */
export function statementFailText(message: string | null): string {
  if (message === null) return BATCH_RESULT.auth;
  if (message === READ_MSG.notStatement) return BATCH_RESULT.notStatement;
  if (message === READ_MSG.limited) return BATCH_RESULT.limited;
  if (message === READ_MSG.unavailable) return BATCH_RESULT.unavailable;
  if (message === READ_MSG.notImage || message === READ_MSG.rejected) return BATCH_RESULT.notImage;
  return BATCH_RESULT.failed;
}

/** 明細が読めた行の短い文（「2 行」。オプションのポジションなら足の本数「足 2 本」） */
export function statementDoneText(p: {
  readonly rows: number;
  readonly legs: number | null;
}): string {
  return p.legs !== null ? `足 ${p.legs} 本` : `${p.rows} 行`;
}

/** チャートが読めた行の短い文（「4 時間足」・時間足が無ければ「時間足なし」） */
export function chartDoneText(tf: Timeframe | null): string {
  return tf === null ? BATCH_RESULT.noTimeframe : tfName(tf);
}

/**
 * まとめて読み終えた結果の枚数（明細の状態に持つ。足の本数は持たない = 表示するときに今の足から数える。#299 のレビュー B1）
 */
export interface BatchSummary {
  /** 下書きに入れた明細（1 枚目）と、足に入れた明細の枚数 */
  readonly statements: number;
  /** 明細として読めたが足に入れなかった枚数（別の原資産・すべて重複・10 本を超える。#299 のレビュー N5） */
  readonly notAdded: number;
  /** 時間足まで読めて枠に入れたチャートの枚数 */
  readonly charts: number;
  /** 読めなかった・送らなかった画像の枚数 */
  readonly failed: number;
}

/**
 * まとめて選んだ明細・チャートを読み終えた 1 行（2 段目の明細の行の状態の文。#299 の例 #1・#2）:
 * 「明細 2 枚・チャート 1 枚を読み取りました · 足 3 本」。足は今の足の本数（legs。オプションのポジションでなければ null）。
 * 足に入れなかった明細があれば「 · 追加できなかった明細 1 枚」、読めなかった画像があれば「 · 読めなかった画像 1 枚」を足す
 */
export function batchDoneText(p: BatchSummary & { readonly legs: number | null }): string {
  const parts = [`明細 ${p.statements} 枚`, ...(p.charts > 0 ? [`チャート ${p.charts} 枚`] : [])];
  const tail = [
    ...(p.legs !== null ? [`足 ${p.legs} 本`] : []),
    ...(p.notAdded > 0 ? [`追加できなかった明細 ${p.notAdded} 枚`] : []),
    ...(p.failed > 0 ? [`読めなかった画像 ${p.failed} 枚`] : []),
  ];
  return [`${parts.join('・')}を読み取りました`, ...tail].join(' · ');
}

/** ［明細から追加］・［明細を追加］ を複数枚で読んだ結果の 1 枚分（足に入れた本数か、入れなかった理由の文） */
export type LegSheetOutcome =
  | { readonly kind: 'added'; readonly added: number; readonly notice: string }
  | { readonly kind: 'none'; readonly notice: string };

/**
 * 複数枚の明細から足を追加した知らせ（#299 の例 #8・#9）: 「明細 2 枚から足を 3 本追加しました」。入れなかった明細があれば
 * 「。N 枚からは追加していません」。1 枚だけなら 1 枚ずつのときと同じ文。1 本も入らなければ、理由が 1 種類ならその文、ばらばらなら決まった文
 */
export function batchLegsNotice(outcomes: readonly LegSheetOutcome[]): string {
  // 1 枚なら 1 枚ずつ追加したときと同じ文（重なり・別の原資産の行の数も添える）
  const [one] = outcomes;
  if (outcomes.length === 1 && one) return one.notice;
  const added = outcomes.filter(
    (o): o is Extract<LegSheetOutcome, { kind: 'added' }> => o.kind === 'added',
  );
  const none = outcomes.filter(
    (o): o is Extract<LegSheetOutcome, { kind: 'none' }> => o.kind === 'none',
  );
  if (added.length > 0) {
    const total = added.reduce((s, o) => s + o.added, 0);
    const head = `明細 ${added.length} 枚から足を ${total} 本追加しました`;
    return none.length > 0 ? `${head}。${none.length} 枚からは追加していません` : head;
  }
  const notices = new Set(none.map((o) => o.notice));
  const [only] = notices;
  if (notices.size === 1 && only !== undefined) return only;
  return `選んだ ${outcomes.length} 枚から追加できる足はありませんでした。${ADD_LEGS_MSG.unchanged}`;
}
