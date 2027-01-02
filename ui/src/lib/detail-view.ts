// 取引の詳細の 1 画面の形（#131。設計書 9.2 の取引の詳細の行・9.3・docs/ui-guidelines.md 9.3・9.12）の純関数。DOM なし。
// - 上の帯の「…」から操作のシート（今の値と比べる・削除）。比較のシートは見るだけ（#31 の P4）
// - チャートは 2 枠を横に並べ、押すと全画面で見る層。追加のチャート（#89）は 2 枠の下に同じ形で並べる
// - 「すべての欄」「総評」は次の画面（その場で開かない）
// - チャートの下に「なぜ」のカード 1 枚（心理 → Good / More → 総評。題と Good / More の並びは判定の段。#248・C69）
import { hasDateOnly } from '../../../core/date-only';
import type { Grade, Judgment } from '../../../core/judge';
import { factPnlYen } from '../../../core/pending-facts';
import {
  type ChartPriceField,
  isPendingReview,
  lacksUnderlyingPrice,
  type StoredTrade,
  type TradeRecord,
} from '../../../core/record';
import { badgeModel, type Tier } from './badge';
import { type BarsBands, barsBandsOf } from './bars-chart';
import { priceText } from './chart-price';
import type { AnySlot } from './charts';
import { DRAFT_DOT_TEXT } from './drafts';
import { EDIT_PART_PARAM, type EditPart } from './edit-screen';
import { formatQuantity, totalQuantity } from './format';
import { type OpenPnlView, openPnlStart } from './open-pnl-view';
import type { DetailState, GroupDetail } from './trade-detail-controller';
import { type ChartSlotView, factPnlText } from './trade-view';

/** 開いているシート（TradeDetailScreen が持つ。View は受けて描くだけ） */
export type DetailSheet =
  | { readonly kind: 'actions' }
  | { readonly kind: 'compare' }
  | { readonly kind: 'chart'; readonly slot: AnySlot }
  /** 心理のタグを付ける・外す（#156。保存の後のシートと同じ中身） */
  | { readonly kind: 'emotion' }
  /** Good / More を付ける・外す・書く（#123） */
  | { readonly kind: 'reflection' }
  /** 両建ての相手を選ぶ（#267・7.7） */
  | { readonly kind: 'link' };

/** シートの ID（dialog の id。開いたボタンの aria-controls） */
export const DETAIL_SHEET_ID = {
  actions: 'detail-actions-sheet',
  compare: 'detail-compare-sheet',
  chart: 'detail-chart-viewer',
  emotion: 'detail-emotion-sheet',
  reflection: 'detail-reflection-sheet',
  link: 'detail-link-sheet',
} as const;

/** 上の帯の「…」の読み上げの名前と、操作のシートの題 */
export const ACTIONS_LABEL = '操作';

/** 操作のシートの行（押せる行。9.12） */
export type DetailAction = 'compare' | 'link' | 'openGroup' | 'delete';

/** 両建ての行（#267・7.7）: link = ［両建てに結ぶ］ / open = ［まとまりを見る］ / null = 出さない */
export type GroupAction = 'link' | 'open' | null;

/**
 * 操作のシートの行: 今の値と比べる（違う値があり、直せる取引のときだけ。#31 の「違わなければ何も出さない」）→ 両建て
 * （#267）→ 削除。消すは確認を挟まない（[元に戻す] はトースト。ADR-0007）
 */
export function detailActions(
  hasOffer: boolean,
  group: GroupAction = null,
): readonly DetailAction[] {
  return [
    ...(hasOffer ? (['compare'] as const) : []),
    ...(group === 'link' ? (['link'] as const) : group === 'open' ? (['openGroup'] as const) : []),
    'delete',
  ];
}

/**
 * 両建ての行の出し方（7.7）: 足を持つ取引・振り返り待ちの取引（#369）は出さない。まとまりが ok ならまとまりを見る、メンバーでない（逆参照が無い・
 * 指す先が無い）なら結ぶ。読み込み中・読めなかった・崩れたまとまり（判定のカードの上の ［解く］）は出さない
 */
export function groupActionOf(
  t: Pick<StoredTrade, 'record'>,
  group: { readonly phase: string; readonly state?: { readonly kind: string } } | undefined,
): GroupAction {
  if (t.record.legs !== undefined) return null;
  // 振り返り待ち（#369・C105）は両建てに結べない（ADR-0032 の決定 10）ので入口を出さない
  if (isPendingReview(t.record)) return null;
  // 日付だけの時刻（#393・C115）の取引も結べない（API は 400）ので入口を出さない
  if (hasDateOnly(t.record)) return null;
  const phase = group?.phase ?? 'none';
  if (phase === 'none') return 'link';
  if (phase === 'ready') return group?.state?.kind === 'ok' ? 'open' : null;
  return null;
}

/**
 * 振り返り待ち（#363・C104）の取引の詳細のカードの 1 行（#369・C105）。振り返り待ちを説明する文は詳細の 1 画面目でここ 1 か所
 * （編集できない理由の 1 行 EDIT_PENDING は詳細に出さない）
 */
export const PENDING_CARD_TEXT = 'LC と 2 つの質問の答えがそろうと、判定が表示されます。';

/** 振り返り待ちのカードの「まだ答えていない欄」の札（#369 のデザインレビュー 1）。名前は記録する画面の欄の名前 */
export const PENDING_ASKS: readonly string[] = ['LC', 'LC を動かしたか', '時間足を変えたか'];
/** 札の値（空の欄の言い方。記録する画面の帯の「未入力: …」と同じ言葉） */
export const PENDING_ASK_VALUE = '未入力';
/** 札の一覧の読み上げの名前 */
export const PENDING_ASKS_LABEL = 'まだ答えていない欄';
/** 原資産の価格の無い振り返り待ち（#377・C108）のカードの 1 行 */
export const PENDING_CARD_TEXT_UNDERLYING =
  '原資産の価格と LC と 2 つの質問の答えがそろうと、判定が表示されます。';
/** 原資産の価格の無い振り返り待ちの札の先頭（答えの画面の 2 欄をまとめた名前） */
export const PENDING_ASK_UNDERLYING = '原資産の価格';

/** 振り返り待ちのカードの 1 行（原資産の価格の無い足を持つ取引は、原資産の価格も答えに要ることを言う。#377・C108） */
export function pendingCardText(t: Pick<StoredTrade, 'record'>): string {
  return lacksUnderlyingPrice(t.record) ? PENDING_CARD_TEXT_UNDERLYING : PENDING_CARD_TEXT;
}

/** 振り返り待ちのカードの「まだ答えていない欄」の札（原資産の価格の無い取引は先頭に「原資産の価格」。#377・C108） */
export function pendingAsksOf(t: Pick<StoredTrade, 'record'>): readonly string[] {
  return lacksUnderlyingPrice(t.record) ? [PENDING_ASK_UNDERLYING, ...PENDING_ASKS] : PENDING_ASKS;
}

/** 事実の段の出ない値 */
const DASH = '—';

/**
 * 振り返り待ちのカードの事実の段（#369 のデザインレビュー 2・#370・C106）: どの取引だったかを思い出せるよう、イン・決済・数量（足を
 * 持つ取引は原資産のイン・決済と足の本数）と、最後に損益（答えに依らない事実の値 = core/pending-facts の factPnlYen。明細の損益が
 * あればその値。「すべての欄」・埋めた後と同じ値。為替が要るのに無ければ「—」）。R・リスクは LC が無いので出せない。買い増し
 * （エントリーが 2 つ以上）のインは「 / 」でつなぎ、数量は合計（15 桁に丸める）。pnl は損益の行の数（出ないときは無い）
 */
export function pendingFacts(
  t: StoredTrade,
): readonly { label: string; value: string; pnl?: number }[] {
  const r = t.record;
  // 原資産の価格の無い足を持つ振り返り待ち（#377・C108）は「未入力」（答えの画面で入れる）
  // 足（レッグ）を持つ取引のエントリーは 1 つ。チャートの値で入れた価格は「約」（#459）
  const text = (f: ChartPriceField, p: number | undefined) =>
    p === undefined ? PENDING_ASK_VALUE : priceText(t, f, p);
  const entry = r.entries.map((e) => text('entry', e.price)).join(' / ');
  const exit = text('exit', r.exit.price);
  const pnl = factPnlYen(t);
  // 文字は一覧・ホームの振り返り待ちの行と同じ出どころ（#380。factPnlText は pnl が無いときだけ無い）
  const pnlRow =
    pnl === undefined
      ? { label: '損益', value: DASH }
      : { label: '損益', value: factPnlText(t) ?? DASH, pnl };
  if (r.legs) {
    return [
      { label: 'イン（原資産）', value: entry },
      { label: '決済（原資産）', value: exit },
      { label: '足', value: `${r.legs.length} 本` },
      pnlRow,
    ];
  }
  const quantity = totalQuantity(r.entries);
  return [
    { label: 'イン', value: entry },
    { label: '決済', value: exit },
    { label: '数量', value: formatQuantity(quantity) },
    pnlRow,
  ];
}

/**
 * 保存の後の判定のカードの添えのイン・決済・数量（#378）: 買い増し（エントリーが 2 つ以上）のインは「 / 」でつなぎ、数量は合計
 * （事実の段 pendingFacts と同じ書き方）。足を持つ取引は数量を出さない。エントリーが 1 つなら今の「イン 100 → 決済 103 · 数量 100」
 */
export function entriesText(
  r: Pick<TradeRecord, 'entries' | 'exit' | 'legs'>,
  chartPrices?: StoredTrade['chartPrices'],
): string {
  const t = { record: r as TradeRecord, ...(chartPrices ? { chartPrices } : {}) };
  const entry = r.entries.map((e) => priceText(t, 'entry', e.price)).join(' / ');
  return `イン ${entry} → 決済 ${priceText(t, 'exit', r.exit.price)}${r.legs ? '' : ` · 数量 ${formatQuantity(totalQuantity(r.entries))}`}`;
}

/** 削除の行の文字 */
export const DELETE_LABEL = '削除';
/** 削除の行の右の添え（確認を挟まずにすぐ消えるので、押す前に戻せることを言う。#131 のデザインレビュー a3） */
export const DELETE_NOTE = '8 秒は元に戻せます';

/**
 * チャートの枠の名前の 2 つの塊（名前と「 · 時間足」。追加のチャートは一言があれば一言。時間足が無ければ null）。
 * 札は 2 つを別の要素にし、名前が長いときは時間足の塊の前で折る（時間足を切らない・途中で折らない。#176）
 */
export function chartCaptionParts(c: ChartSlotView): {
  readonly name: string;
  readonly timeframe: string | null;
} {
  return { name: c.note ?? c.name, timeframe: c.timeframe ? ` · ${c.timeframe}` : null };
}

/** チャートの枠の名前（「エントリー時 · 4 時間足」。時間足が無ければ名前だけ） */
export function chartCaption(c: ChartSlotView): string {
  const p = chartCaptionParts(c);
  return p.name + (p.timeframe ?? '');
}

/** 総評（取り込んだ取引の「【取り込み】元の判定 X」など。空なら null = 行を出さない） */
export function commentOf(t: StoredTrade): string | null {
  const v = t.record.exit.review?.trim();
  return v ? v : null;
}

/**
 * 詳細に見せる判定（「なぜ」のカードの題・時間足の行の「判定に使用」。#267・C78）: まとまりにいない・崩れたまとまり = その取引の
 * 判定、まとまりが ok = まとまりの判定（メンバー単独の判定を出さない）、まとまりを読んでいる間・読めなかった = 無し（中立）
 */
export function shownJudgment(
  own: Judgment | undefined,
  group: GroupDetail | undefined,
): Judgment | undefined {
  const g = group ?? { phase: 'none' as const };
  if (g.phase === 'none') return own;
  if (g.phase !== 'ready') return undefined;
  if (g.state.kind === 'broken') return own;
  return g.state.ev.ok ? g.state.ev.judgment : undefined;
}

/**
 * 単独の判定のカード（LC の物差しを含む）を出すか（両建てのまとまりのメンバーは出さない。崩れたまとまりは出す = 画面の分け方と同じ。
 * 当時の足の物差しの帯（#415 R5）が同じ条件で出す）
 */
export function singleVerdictShown(group: GroupDetail | undefined): boolean {
  const g = group ?? { phase: 'none' as const };
  return g.phase === 'none' || (g.phase === 'ready' && g.state.kind === 'broken');
}

/**
 * 取引の詳細の当時の足に重ねる物差しの帯（#415 R5）: 判定のカードを出す取引だけ（振り返り待ちのカード・両建てのまとまりへの 1 行の
 * 取引は出さない）。読めていなければ null
 */
export function detailBarsBands(state: DetailState): BarsBands | null {
  if (state.phase !== 'ready' || isPendingReview(state.trade.record)) return null;
  return barsBandsOf(state.summary, singleVerdictShown(state.group));
}

/**
 * 保有中の含み損益（#445・C138）を足を読む前の形で。両建てのまとまりのメンバーには出さない（固定した後の片方だけの含み損は意味が無い。
 * まとまりを読めるまでも出さない。崩れたまとまりは単独の取引と同じ）
 */
export function detailOpenPnl(state: DetailState): OpenPnlView | null {
  if (state.phase !== 'ready') return null;
  return openPnlStart(state.trade, singleVerdictShown(state.group));
}

/** 詳細の次の画面の URL（#131。「すべての欄」「総評」） */
export const fieldsHref = (id: string) => `/trades/${id}/fields`;
export const commentHref = (id: string) => `/trades/${id}/comment`;

/** 「なぜ」のカードの題（判定の段ごと。#248・C69）。振り返りの「規律が崩れた要因」と同じ問いの形 */
export const WHY_TITLE: Readonly<Record<Tier, string>> = {
  plan: '規律を守れた要因',
  break: '規律が崩れた要因',
  worst: '規律が崩れた要因',
  neutral: '心理と振り返り',
};

/** 崩れ・極悪の取引で心理も Good / More も無いときだけ、題の横の「i」の中に置く文（残すと何に効くか。C70・#254） */
export const WHY_HINT = '心理と More を残すと、振り返りの「規律が崩れた要因」に数えられます。';
/** その「i」の説明のシートの ID */
export const WHY_INFO_ID = 'detail-why-info';

/** 「なぜ」のカードの見出しの id */
export const WHY_TITLE_ID = 'detail-why-title';

/** 「なぜ」のカードの形（DOM なし） */
export interface WhyCardModel {
  readonly title: string;
  /** Good / More の段を More → Good の順にする（崩れ・極悪。C59） */
  readonly moreFirst: boolean;
  /** 題の横の「i」の中の文（null = 「i」を出さない） */
  readonly hint: string | null;
  /** 総評の行の添え（総評の先頭の 1 行。総評が無ければ null = 行を出さない） */
  readonly comment: { readonly preview: string } | null;
}

/** 総評の添え: 空の行を飛ばした最初の行（前後の空白を除く。空なら null） */
export function commentPreview(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const v = line.trim();
    if (v) return v;
  }
  return null;
}

/**
 * 「なぜ」のカードの形（#248・C69）: 題と Good / More の並びは判定の段で決める。案内の 1 行は崩れ・極悪で、心理のタグも
 * Good / More も無く、取り込んだ取引でない（振り返りは既定で取り込みを数えない）ときだけ。判定・R には触れない
 */
export function whyCardModel(
  t: StoredTrade,
  grade: Grade | null,
  have: { readonly emotions: number; readonly reflection: boolean },
): WhyCardModel {
  const tier = badgeModel(grade).tier;
  const off = tier === 'break' || tier === 'worst';
  const empty = have.emotions === 0 && !have.reflection;
  const comment = commentOf(t);
  const preview = comment === null ? null : commentPreview(comment);
  return {
    title: WHY_TITLE[tier],
    moreFirst: off,
    hint: off && empty && t.record.source !== 'import' ? WHY_HINT : null,
    comment: preview === null ? null : { preview },
  };
}

/** 詳細の部分の ［編集］ の行き先（#283・C83 の段階 E）: 編集の画面をその部分で開く */
export function editPartHref(id: string, part: EditPart): string {
  return `/trades/${id}/edit?${EDIT_PART_PARAM}=${part}`;
}

/**
 * 詳細の部分の ［編集］（#283・C83 の段階 E。見える文字はどれも「編集」）: 行き先の部分と読み上げの名前。答えの札（計画の LC を入る前に
 * 決めていたか・実行の LC を動かしたか・時間足）の後ろは 1 つにまとめ、行き先は計画のカード（実行のカードはそのすぐ下）。1 画面目に
 * 判定とチャートを収める（#131 の D131）ため、札の下に 2 つの行を足さない。`?part=action` は URL で開ける
 */
export const DETAIL_PART_EDIT = {
  legs: { part: 'legs', label: '足を編集' },
  taps: { part: 'plan', label: '計画と実行を編集' },
  charts: { part: 'charts', label: 'チャートを編集' },
} as const satisfies Readonly<Record<string, { readonly part: EditPart; readonly label: string }>>;

/**
 * 詳細のチャートの並びを 1 行「スクショなし」に縮めた行の操作（#417 の R6）: 行き先・重さ・書きかけの点は部分の ［編集］ と同じで、
 * 見える中身は ＋ のアイコンと「スクショ」（［＋ 足］ と同じ形）、読み上げは「スクショを追加」。スクショを足す道だと文字から分かる
 */
export const DETAIL_CHARTS_ADD = {
  part: 'charts',
  label: 'スクショを追加',
  text: 'スクショ',
} as const satisfies { readonly part: EditPart; readonly label: string; readonly text: string };

/** 部分の ［編集］ の読み上げの名前（書きかけがあれば、上の帯の ［編集］ の点と同じ文を足す。#75） */
export function partEditLabel(label: string, draft: boolean): string {
  return draft ? `${label}（${DRAFT_DOT_TEXT}）` : label;
}

/** 詳細のチャートの並びを 1 行に縮めたときの文（#387 のデザインレビュー） */
export const CHARTS_NONE_TEXT = 'スクショなし';

/**
 * 詳細のチャートの並びを 1 行「スクショなし」に縮めるか（#387 のデザインレビュー）: 当時の足を描く取引で、スクショが 1 枚も無いとき
 * だけ。空の枠 2 枚が 1 画面目を占めて、見る物のある当時の足を押し下げない。スクショが 1 枚でもあれば今のまま（2 枠）
 */
export function chartsCompact(slots: readonly ChartSlotView[], hasBars: boolean): boolean {
  return hasBars && slots.every((c) => !c.has);
}
