// 編集の全画面のシート（#131。設計書 9.2 の編集の行・9.3・C83）の純関数。DOM なし。
// - 要約（4 行の形 = 時刻の行と損益・手数料の行。#282）+ ［編集］（取引のシート。段なし）・足を持つ取引は足のカード（行を押すと足のシート。#281）・LC（前からの「価格あり・決めていなかった」の
//   取引は行の下に決めていたかの問い。#202）・一言・決済までの行動のタップ・チャートの小さな 2 枠（チャートのシート）・
//   下の帯に判定の 1 行と ［保存］。比較（#31）はシートの中の 1 行「今の値と比べる」→ 比較のシート
// - 判定の 1 行は記録する画面と同じ規則（record-screen.ts の verdictLine）で、編集のプレビュー（写した値・今の値）で出す
import { type InstrumentRecord, isPendingReview, type StoredTrade } from '../../../core/record';
import { answerHref } from './answer-queue';
import { exitDayOf, padDay } from './date-only-view';
import type { DraftField, DraftReading, Preview } from './record-form';
import { type VerdictLine, verdictLine } from './record-screen';
import { detailHeading, instrumentNameOf, sideTextOf, withSide } from './trade-view';

/** 開いているシート（TradeEditScreen が持つ。View は受けて描くだけ） */
export type EditSheet =
  /**
   * 取引のシート（段なし。損益・手数料は決済の時刻の後。「ほかの欄（任意）」の段は無い = 戻るの層はシートの 1 段だけ。設計書
   * C83・#282）
   */
  | { readonly kind: 'fields'; readonly focus?: DraftField }
  /**
   * 足 1 本の欄（#281・設計書 C83・7.6）: 画面の足のカードの行・［＋ 足］ から開く並列のシート「足 N」（段なし。戻るの層は
   * シートの 1 段だけ）。同時に開くのは 1 本。記録する画面は取引の欄のシートの段 leg のまま（RecordSheet）
   */
  | { readonly kind: 'leg'; readonly index: number }
  | { readonly kind: 'chart' }
  | { readonly kind: 'verdict' }
  | { readonly kind: 'compare' };

/** シートの ID（dialog の id） */
export const EDIT_SHEET_ID = {
  fields: 'edit-fields-sheet',
  leg: 'edit-leg-sheet',
  chart: 'edit-chart-sheet',
  verdict: 'edit-verdict-sheet',
  compare: 'edit-compare-sheet',
} as const;

/** 開いている足のシートの足の番号（無い番号 = 足を消した後などは null = シートを開かない） */
export function openLegIndex(sheet: EditSheet | null, legs: number): number | null {
  if (sheet?.kind !== 'leg') return null;
  return Number.isInteger(sheet.index) && sheet.index >= 0 && sheet.index < legs
    ? sheet.index
    : null;
}

/** 足のシートの題（「足 2」） */
export const legSheetTitle = (index: number) => `足 ${index + 1}`;

/** 判定の 1 行: 記録する画面と同じ規則で、判定・R・リスクは編集のプレビュー（写した値か、選んだ今の値）から */
export function editVerdictLine(
  read: DraftReading,
  preview: Preview,
  errorLabels: readonly string[],
): VerdictLine {
  return verdictLine({ ...read, preview }, errorLabels, false);
}

/** 判定のシートの下の 1 行（どの値で計算しているか。今の値を選んでいれば、保存で写し直すこと） */
export function editValuesNote(refresh: boolean): string {
  return refresh
    ? '資金・許容リスクと銘柄の値は、今の値で計算しています。保存すると、この取引の値が今の値に更新されます。'
    : '資金・許容リスクと銘柄の値は、記録したときの値で計算します。';
}

/** 取引がまだ読めていない間の上の帯の題（読み込み中・読めない・直せない取引） */
export const EDIT_TITLE_FALLBACK = '取引を編集';

/**
 * 画面に見える部分の見出し（#280・設計書 C83。詳細と同じ名詞。チャートの見出しは部品 MiniCharts の visibleTitle、足を持つ取引の
 * 足のカードの見出し「足」は部品 LegList の partTitle。#281）
 */
export const EDIT_PART_TITLE = {
  trade: '取引',
  /** 足を持つ取引（オプションのポジション） */
  position: 'ポジション',
  plan: '計画（入る前に決めたこと）',
  action: '実行（決済までの行動）',
} as const;

/** 編集の画面の末尾の 1 行（心理・Good / More は編集の画面では直さない。ADR-0022・0024） */
export const EDIT_ELSEWHERE_NOTE = '心理・Good / More は詳細の画面で直せます';

const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * 編集の画面の上の帯（#280・設計書 C83）: 題は動詞ではなく「どの取引か」（詳細の見出し detailHeading と同じ題）、
 * 題の下は「決済 MM/DD HH:mm · 編集中」（決済が今年でなければ年も）。読み上げの名前は動詞を残す「US30 L の取引を編集」。
 * 取引がまだ無ければ（読み込み中など）題「取引を編集」だけ
 */
export function editHeading(
  trade: StoredTrade | null,
  instruments: readonly InstrumentRecord[],
  now: number = Date.now(),
): { readonly title: string; readonly sub: string | null; readonly label: string } {
  if (trade === null) return { title: EDIT_TITLE_FALLBACK, sub: null, label: EDIT_TITLE_FALLBACK };
  const name = instrumentNameOf(trade, instruments);
  const d = new Date(trade.record.exit.time);
  const year = d.getFullYear() === new Date(now).getFullYear() ? '' : `${d.getFullYear()}/`;
  // 日付だけの決済（#393・C116）は保存した日本時間の日付だけ（「11/05」）
  const day = exitDayOf(trade.record);
  const when =
    day !== undefined
      ? padDay(day, now)
      : `${year}${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return {
    title: detailHeading(trade, name).title,
    sub: `決済 ${when} · 編集中`,
    label: `${withSide(name, sideTextOf(trade, 'short'))} の取引を編集`,
  };
}

/**
 * 振り返り待ちに答えを入れる画面の上の帯（#370・C106）: 題は詳細と同じ「どの取引か」（「US30 · L」）、下の行は進み具合
 * （「1 / 5 件」。列が読めていなければ無し）、読み上げ「〈銘柄〉 L の振り返り待ちに答えを入れる」。足を持つ取引は題を銘柄の名前だけ
 * にし、向き（「ΔL νS」）は下の行の後ろ（「1 / 4 件 · ΔL νS」）
 */
export function answerHeading(
  trade: StoredTrade | null,
  instruments: readonly InstrumentRecord[],
  progress: string | null,
): { readonly title: string; readonly sub: string | null; readonly label: string } {
  if (trade === null)
    return { title: ANSWER_TITLE_FALLBACK, sub: progress, label: ANSWER_TITLE_FALLBACK };
  const name = instrumentNameOf(trade, instruments);
  const side = sideTextOf(trade, 'short');
  // 足を持つ取引の向き（「ΔL νS」）は題を切らないよう下の行へ（#370 のデザインレビュー 8）
  if (trade.record.legs !== undefined) {
    return {
      title: name,
      // 向きの無い取引（原資産の価格がまだ無い。#377・C108）は向きを出さない
      sub: progress ? withSide(progress, side, ' · ') : side === '' ? null : side,
      label: `${withSide(name, side)} の振り返り待ちに答えを入れる`,
    };
  }
  return {
    title: detailHeading(trade, name).title,
    sub: progress,
    label: `${name} ${side} の振り返り待ちに答えを入れる`,
  };
}

/** 取引がまだ読めていない間の 1 件の画面の題 */
export const ANSWER_TITLE_FALLBACK = '答えを入れる';

/**
 * 詳細の部分から入る編集の部分（#283・設計書 C83 の段階 E・9.2）: 足・計画・実行・チャート。編集の URL の検索部分 `?part=` で
 * 渡し、編集の画面は読み込んだ後にその部分のカードへスクロールして見出しへフォーカスする（`?values=current` と同じく、開いた
 * 後の位置だけ。URL・戻るの規則は変えない）
 */
export const EDIT_PARTS = ['legs', 'plan', 'action', 'charts'] as const;
export type EditPart = (typeof EDIT_PARTS)[number];
export const EDIT_PART_PARAM = 'part';

/** 編集の URL の検索部分から入る部分（無い・知らない値・空は null = 今の開き方） */
export function editPartOf(search: string): EditPart | null {
  let v: string | null;
  try {
    v = new URLSearchParams(search).get(EDIT_PART_PARAM);
  } catch {
    return null;
  }
  return (EDIT_PARTS as readonly string[]).includes(v ?? '') ? (v as EditPart) : null;
}

/**
 * 編集の画面の守りの置き換え（#370・C106・ADR-0032 の決定 9・#370 の追記）: 振り返り待ちの取引の編集の画面は、controller が
 * blocked（EDIT_PENDING）になった時点で、履歴を置き換えてその取引の 1 件ずつ答えを入れる画面へ（戻るで詳細）。置き換える先の URL
 * （置き換えないなら null）。既定の答えで埋めた欄はどの時点でも描かない（blocked は下書きを作らない）
 */
export function pendingRedirectOf(state: {
  readonly phase: string;
  readonly trade: StoredTrade | null;
}): string | null {
  const t = state.trade;
  if (state.phase !== 'blocked' || t === null || !isPendingReview(t.record)) return null;
  return answerHref(t.id);
}
