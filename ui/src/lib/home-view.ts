// ホームの表示の形（#128。設計書 0.4 の K18・9.2 のホーム・ui-guidelines 9.4）。DOM・通信に触れない（「今」は引数で受ける）。
// ホームはスクロールしない 1 画面: 小さな見出し（印 + 「損失ノート」+ 今日の日付）→ 直近の流れ（主役）→ 今月の規律（計画どおり率と
// 規律コストの 2 つの数字と小さな曲線。期間は今月に固定・取り込みを外す）→ 直近の取引 3 件の詰めた行。
// 数は振り返りのタブと同じ表示の形（review-view.ts の reviewModel = core/review.ts の集計）から取り、ここでは並べ方だけを決める。
// 成績は R と % だけ（円を出さない。P2・P3）
import { jstDayOf } from '../../../core/date-only';
import { type CurvePoint, MIN_JUDGED_FOR_RATE } from '../../../core/review';
import type { Tier, TierSymbol } from './badge';
import type { FormFactor } from './form-factor';
import { splitNumUnit } from './num-tier';
import type { PeriodRange, PeriodSelection } from './period';
import { monthSelection, reviewHref, ymdOf, ymdText } from './period';
import type { ReviewState } from './review-controller';
import { NO_COST, NO_CURVE, NO_LOSS, type ReviewModel } from './review-view';
import { quietR } from './risky-win';
import type { TradeRow } from './trade-view';

/** ホームに並べる直近の取引の件数（入らない高さでは 3 件目から CSS で隠す。9.4） */
export const HOME_RECENT = 3;

/** 今月の規律の曲線の出し方: 縦 = 小さな曲線・横 = 出さない（高さ 400px 前後に 2 つの数字だけ）・広い = 大きな曲線 */
export type HomeCurve = 'mini' | 'none' | 'large';

/** 形ごとのホームの並び（#353・設計書 9.2 のホーム・C103）。cols = 2 列（左 = 直近の流れと今月の規律・右 = 直近の取引） */
export interface HomeLayout {
  readonly cols: boolean;
  readonly recent: number;
  readonly curve: HomeCurve;
}

/** 形 → ホームの並び（無い = 描く前・テストは縦）。読むのは先頭 HOME_LIMIT（10）件なので、件数はそれ以下 */
export function homeLayoutOf(form: FormFactor | null | undefined): HomeLayout {
  if (form === 'landscape') return { cols: true, recent: 4, curve: 'none' };
  if (form === 'wide') return { cols: true, recent: 8, curve: 'large' };
  return { cols: false, recent: HOME_RECENT, curve: 'mini' };
}

export const MONTH_TITLE = '今月の規律';
export const MONTH_EMPTY = '今月の取引はまだありません';
export const MONTH_ONLY_IMPORTS = '今月の取引は取り込んだものだけです';
export const DRAFT_ROW = '記録の書きかけがあります';
export const RECENT_TITLE = '直近の取引';

const WEEKDAY = ['日', '月', '火', '水', '木', '金', '土'] as const;

/** 見出しの今日の日付「11月19日（木）」（端末の時間帯の暦日） */
export function homeDate(now: number): string {
  const d = new Date(now);
  return `${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAY[d.getDay()]}）`;
}

/** 今月の規律の数字（数と単位を分ける。単位は数の外の別の塊。数字の段 title。#236・C62） */
export interface BigNumber {
  readonly value: string;
  readonly unit: string;
}

/** 「57%」→ 57 と %、「−0.6R」→ −0.6 と R（分け方は数字の段の 1 か所 = num-tier.ts の splitNumUnit） */
export function splitUnit(text: string): BigNumber {
  return splitNumUnit(text);
}

export interface MonthCard {
  readonly title: string;
  /** 「11/1〜11/19 · 7 件」（0 件なら範囲だけ） */
  readonly meta: string;
  /** meta の範囲（「11/1〜11/19」）と件数（「7 件」。0 件なら null）。狭いカードでは範囲を外す（今月と分かるため） */
  readonly range: string;
  readonly count: string | null;
  /** 押すと振り返りのタブを今月で（`/review?period=month`。#142） */
  readonly href: string;
  /** 今月の取引が無い（取り込みだけを含む）ときの文。あれば数を出さない */
  readonly empty: string | null;
  /** 計画どおり率（判定の出た取引が 5 件未満なら null） */
  readonly rate: BigNumber | null;
  /** 率の下の 1 行（「4 / 7 件」・率が出ないときは「あと 2 件で表示」） */
  readonly rateSub: string;
  /** 規律コスト（0・R が出る取引が無ければ null） */
  readonly cost: BigNumber | null;
  /** 規律コストの数の代わりの文（0 は「なし」、R が出る取引が無ければ「—」。数があれば null。#470・C144） */
  readonly costText: string | null;
  /**
   * 規律コストの下の行（語の塊ごとに 1 行。語の途中で折らない。#128 デザイン a3・#470）: 負けの合計を先に「負け 3 件 −3.4R」（勝ちは足さない。#509）、失った分が
   * あれば「守っていれば −2.8R」、0 で R の出ない取引があれば「R なし 1 件」（守れたと読めないように）。曲線が無ければ
   * 「R が出る取引がありません」
   */
  readonly costLines: readonly string[];
  /** 小さな曲線の点（無ければ空） */
  readonly curve: readonly CurvePoint[];
}

/** 振り返りの表示の形（今月の範囲・取り込みを外す）→ ホームの今月の規律のカード */
/**
 * 今月の規律のカードを押した先（押した時点で決める。#142 のレビュー 3）。カードを描いた日と押した日が同じなら今月
 * （`/review?period=month`）。日をまたいでいれば（月末の夜に開いたまま翌月に押したなど）、カードと同じ範囲の指定の期間
 * （描いた日の月の 1 日〜描いた日）で開き、ホームで見た数字と同じ期間を見せる
 */
export function monthHrefAt(shownAt: number, clickAt: number): string {
  const shown = ymdOf(shownAt);
  if (ymdText(shown) === ymdText(ymdOf(clickAt))) return reviewHref(monthSelection());
  return reviewHref({
    key: 'custom',
    from: ymdText({ y: shown.y, m: shown.m, d: 1 }),
    to: ymdText(shown),
    imports: false,
  });
}

export function monthCard(model: ReviewModel, range: PeriodRange, sel: PeriodSelection): MonthCard {
  const v = model.review;
  const label = range.ok ? range.label : '';
  const base = { title: MONTH_TITLE, href: reviewHref(sel) };
  if (model.empty) {
    return {
      ...base,
      meta: label,
      range: label,
      count: null,
      empty: v.excludedImports > 0 ? MONTH_ONLY_IMPORTS : MONTH_EMPTY,
      rate: null,
      rateSub: '',
      cost: null,
      costText: null,
      costLines: [],
      curve: [],
    };
  }
  const curve = model.curve;
  return {
    ...base,
    meta: `${label} · ${model.countText}`,
    range: label,
    count: model.countText,
    empty: null,
    rate: model.rateText === null ? null : splitUnit(model.rateText),
    rateSub:
      model.rateText === null
        ? `あと ${Math.max(0, MIN_JUDGED_FOR_RATE - v.judged)} 件で表示`
        : model.rateCountText,
    cost: v.cost < 0 ? splitUnit(model.costText) : null,
    costText: v.curve.length === 0 ? '—' : v.cost < 0 ? null : NO_COST,
    costLines:
      v.curve.length === 0
        ? [NO_CURVE]
        : [
            curve.length === 0 ? NO_LOSS : `負け ${curve.length} 件 ${model.actualText}`,
            ...(v.cost < 0
              ? [`守っていれば ${model.plannedText}`]
              : v.noR > 0
                ? [`R なし ${v.noR} 件`]
                : []),
          ],
    curve,
  };
}

/** 今月の規律の段（hook の層が作る。card は読み終えて今の範囲と同じときだけ） */
export interface MonthSlot {
  readonly state: ReviewState;
  readonly card: MonthCard | null;
  readonly onReload: () => void;
  readonly onRelogin: () => void;
}

/**
 * 詰めた 1 行の行の形（左の記号の札・2 行目の「判定の名前 · 月 / 日 [· 口座]」・右の R と「リスク 0.5%」）。#128 デザイン a4:
 * 日付は月 / 日（今年でない日だけ年つき。直近の 3 件に年は要らない）、% は何の % かを「リスク」と書き、R が出ない行は「—」を
 * 1 つだけ（リスクの段を出さない）、リスクだけが出ない行は 2 段目を出さない。
 * 2 行目は判定の名前と日付を切らず、口座の名前（利用者が付けた名前）だけを末尾で省略する（ui-guidelines 10.3。#176）ので、
 * 口座を最後に置く。画面は gradeLabel・date・accountName を別の要素にする（sub はそれをつないだ文字）
 */
export interface CompactRow {
  readonly tier: Tier;
  readonly symbol: TierSymbol;
  readonly gradeLabel: string;
  /** 決済の日付（「11/19」、今年でなければ「2025/11/19」） */
  readonly date: string;
  /** 口座の名前（口座が 2 つ以上のときだけ。無ければ null） */
  readonly accountName: string | null;
  /** 2 行目の文字（「判定の名前 · 日付 [· 口座]」） */
  readonly sub: string;
  /** R（出ないときは「—」） */
  readonly rText: string;
  readonly rMissing: boolean;
  /** R を静かな形で出す（危ない勝ちの出る R。主役の段に出さない。#227・C59）。ほかの行には無い */
  readonly rQuiet?: true;
  /** 「リスク 0.5%」（R が出ない・リスクが出ないときは null） */
  readonly riskText: string | null;
  /** R・リスクの段を出さない（両建てのまとまりの最初の本玉でないメンバー。#267・6.5） */
  readonly noNums?: true;
  /** 振り返り待ちの行（#369）: 段の札を破線の形にし、数字の列の幅を空けておく（デザインレビュー 3・5） */
  readonly pending?: true;
  /** 振り返り待ちの行の右の列の事実の損益（#380・C105。出るときだけ。TradeRow の pnlText） */
  readonly pnlText?: string;
}

/** 決済の日付（dateIso = 端末の時間帯の YYYY-MM-DD）→「11/19」（今年でなければ「2025/11/19」） */
function shortDate(dateIso: string, now: number, dateOnly = false): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const md = `${m}/${d}`;
  // 日付だけの決済（#393・C116）の日付は日本時間なので、今年も日本時間の今日の年で見る
  const thisYear = dateOnly ? Number(jstDayOf(now).slice(0, 4)) : new Date(now).getFullYear();
  return y === thisYear ? md : `${y}/${md}`;
}

export function compactRowModel(row: TradeRow, now: number): CompactRow {
  const rMissing = row.rNote !== null && row.noNums !== true;
  const date = shortDate(row.dateIso, now, row.exitDateOnly === true);
  const accountName = row.accountName ?? null;
  return {
    tier: row.badge.tier,
    symbol: row.badge.symbol,
    gradeLabel: row.badge.label,
    date,
    accountName,
    sub: [row.badge.label, date, ...(accountName === null ? [] : [accountName])].join(' · '),
    rText: row.rText,
    rMissing,
    ...(!rMissing && quietR(row.grade) ? { rQuiet: true as const } : {}),
    riskText: rMissing || row.riskNote !== null || row.noNums ? null : `リスク ${row.riskText}`,
    ...(row.noNums ? { noNums: true as const } : {}),
    ...(row.reviewPending ? { pending: true as const } : {}),
    ...(row.reviewPending && row.pnlText !== undefined ? { pnlText: row.pnlText } : {}),
  };
}
