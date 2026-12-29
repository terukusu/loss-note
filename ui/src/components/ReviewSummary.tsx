// 振り返りのタブ（`/review`）の規律の振り返り（Issue #88 契約 U-1。#128 でホームから移して作り直した。設計書 6.1・6.2・6.3・
// 9.2 の振り返りの行・C44・ui-guidelines 9.3・9.11）。hook を持たない。
// 1 本の流れ（#228・C60。前の 規律 / 気づき のセグメントはやめた）: 期間（上に貼り付く）→ 範囲と件数（・取り込みの切り替え）→
// いくら = 1 枚目（見出し = 規律コスト（画面の名前は COST_NAME。#470・C144。0 なら数字でなく文）・期間の合計・R が出ない件数 →
// 規律コストの曲線と凡例。いちばん大きい数字の段はここだけ）→
// 2 枚目（計画どおり率（2 番目の大きさの数字）・判定の内訳の帯と凡例・運）→ なぜ =「何で崩れたか」（WhyCard）・
// 連勝の後（StreakCard）→ どの取引 =「崩れの取引を見る ›」（期間の取引 `&tier=off`）・「数で見る ›」（次の画面 `/review/table`。表）→
// 次は =「次はこうする」（NextCard）。期間の指定（日付）と取り込みの切り替えは期間のシート（#142。帯の 5 つ目・［変更］ で開く）の中で、
// 画面には取り込みの状態の 1 行と ［変更］・URL で開いた誤りの指定の期間の 1 行だけ。
// 成績は R だけ（円を出さない）。R・% は無色の .num（P3）。色は判定の段（内訳の帯・凡例の記号・差の面・崩れの印）と文字・線だけ（P2）。
// 図（内訳の帯・曲線）は読み上げから外し、同じ中身を文字（見出しの文・凡例・「数で見る」の表）で読ませる（P5）。
// 表示の形（model）は hook の層が作って渡す（描画のたびに集計しない。読み終えた範囲が今の期間と違えば null = 読み込み中）
import type { ComponentChildren } from 'preact';
import type { InsightModel } from '../lib/insight-view';
import type { PeriodKey, PeriodRange, PeriodSelection, WhyKey } from '../lib/period';
import type { ReviewState } from '../lib/review-controller';
import { OFF_LINK, type TrailFilter } from '../lib/review-trades';
import { COST_NAME, NO_CURVE, type ReviewModel, ROWS_CAPTION } from '../lib/review-view';
import '../styles/review.css';
import { CHANGE_CLASS, PERIOD_CHANGE, PERIOD_ERROR_ID } from '../lib/period-sheet';
import { DENSE_NARROW, DENSE_WIDE } from '../lib/review-chart';
import { Button, RowLink } from './Button';
import { CurveLegend, DisciplineCurve } from './DisciplineCurve';
import { Icon } from './Icon';
import { InfoTip } from './InfoTip';
import { TierNum } from './Num';
import { PendingLine } from './PendingCard';
import { PeriodSegment, PeriodSheet, type PeriodSheetSlot } from './PeriodPicker';
import { StreakCard } from './StreakCard';
import { NextCard, WhyCard } from './WhyCard';

export interface ReviewSlot {
  /** 流れの最後に置くもの（振り返りのタブの「気づき ›」。#86） */
  readonly tail?: ComponentChildren;
  readonly selection: PeriodSelection;
  readonly range: PeriodRange;
  readonly state: ReviewState;
  /** 表示の形（`reviewModelFor`。読み込み中・期間の誤り・範囲の食い違いは null） */
  readonly model: ReviewModel | null;
  /**
   * 期間を切り替えて読んでいる間に残す前の期間の表示の形（薄くして aria-busy。カードの高さを跳ばさない。#88 再レビュー 4）。
   * 範囲の行の件数には使わない（新しい範囲に前の件数を出さない）
   */
  readonly previous?: ReviewModel | null;
  /** 「数で見る ›」の行き先（同じ期間の `/review/table?…`） */
  readonly tableHref: string;
  readonly onKey: (key: PeriodKey) => void;
  /** 期間のシート（#142） */
  readonly period: PeriodSheetSlot;
  readonly onReload: () => void;
  readonly onRelogin: () => void;
  /** 「何で崩れたか」の切り替え（#228。`&why=`）。無ければ心理 */
  readonly why?: WhyKey;
  /**
   * なぜ・次はの表示の形（`insightModelFor`。読み込み中は null）。無ければ（undefined）なぜ・次はの段を出さない
   * （規律だけの組み立て）
   */
  readonly insight?: InsightModel | null;
  /** 期間を切り替えて読んでいる間に残す前の期間のなぜ・次は（previous と同じ扱い） */
  readonly previousInsight?: InsightModel | null;
  /** 切り替えを押した（URL を置き換える。期間はそのまま）。無ければ切り替えを出さない（振り返りのタブの hook は必ず渡す） */
  readonly onWhy?: (why: WhyKey) => void;
  /**
   * なぜの行・連勝の後・崩れの取引・次はの行き先（同じ期間の「期間の取引」。#185・#228）。無ければ行を押せない形のまま
   * （振り返りのタブの hook は必ず渡す）
   */
  readonly trailHref?: (filter: TrailFilter) => string;
  /**
   * 2 列（#353。横・広いの振り返りのタブ。review-view.ts の reviewCols）: 左 = いくらと「数で見る」の表（開いたまま）、右 = 率と
   * 内訳・なぜ・次は。「数で見る ›」の行は出さない。無ければ 1 列（列の箱は display: contents）
   */
  readonly cols?: boolean;
}

/** 件数が多いか（曲線の描く位置と同じ境。凡例の見本の線種をそろえる） */
function curveDense(n: number) {
  return { narrow: n > DENSE_NARROW, wide: n > DENSE_WIDE };
}

export const TABLE_ID = 'review-table';

export function ReviewSection(p: ReviewSlot) {
  const m = p.model;
  return (
    <div class={p.cols ? 'review review--cols' : 'review'}>
      {/* 貼り付くのは 5 つの選択肢の行だけ */}
      <div class="review__period-bar">
        <PeriodSegment
          selection={p.selection}
          onKey={p.onKey}
          onOpenSheet={() => p.period.onOpen('slot')}
        />
      </div>
      {p.range.ok ? (
        <p class="review__meta" aria-live="polite">
          {p.range.label}
          {m ? ` · ${m.countText}` : ''}
        </p>
      ) : (
        <PeriodErrorLine error={p.range.error} onChange={() => p.period.onOpen('change')} />
      )}
      {m?.imports ? (
        <ChangeLine text={m.imports.stateText} onChange={() => p.period.onOpen('change')} />
      ) : null}
      {/* 数えていない振り返り待ちの件数（#369・C105。押せない 1 行。埋める入口はホームに置く） */}
      {m?.pendingNote ? <PendingLine text={m.pendingNote} /> : null}
      {m?.truncatedText ? <p class="review__note">{m.truncatedText}</p> : null}
      <ReviewBody {...p} />
      {p.tail}
      <PeriodSheet sheet={p.period} showImports={m?.imports != null || p.selection.imports} />
    </div>
  );
}

/** 範囲の行の下の今の状態の 1 行と ［変更］（期間のシートを開く。#142） */
function ChangeLine({ text, onChange }: { readonly text: string; readonly onChange: () => void }) {
  return (
    <div class={CHANGE_CLASS}>
      <p class="review__sub">{text}</p>
      <Button variant="tonal" size="sm" onClick={onChange} label={`期間を${PERIOD_CHANGE}`}>
        {PERIOD_CHANGE}
      </Button>
    </div>
  );
}

/** URL で開いた誤りの指定の期間（集計しない。#142 の R3）: 誤りの 1 行と ［変更］ */
export function PeriodErrorLine({
  error,
  onChange,
}: {
  readonly error: string;
  readonly onChange: () => void;
}) {
  return (
    <div class={CHANGE_CLASS}>
      <p class="notice notice--error" id={PERIOD_ERROR_ID}>
        {error}
      </p>
      <Button variant="tonal" size="sm" onClick={onChange} label={`期間を${PERIOD_CHANGE}`}>
        {PERIOD_CHANGE}
      </Button>
    </div>
  );
}

function ReviewBody(p: ReviewSlot) {
  const s = p.state;
  if (!p.range.ok || s.phase === 'idle') return null;
  if (s.phase === 'failed') {
    return (
      <section class="card section review__card">
        <p class="notice notice--error" role="alert">
          {s.error}
        </p>
        <div>
          {s.errorKind === 'auth' ? (
            <Button variant="secondary" icon="logout" onClick={p.onRelogin}>
              もう一度ログイン
            </Button>
          ) : (
            <Button variant="secondary" onClick={p.onReload}>
              再読み込み
            </Button>
          )}
        </div>
      </section>
    );
  }
  // なぜ・次はの形を渡す組み立て（振り返りのタブ）は、規律と両方がそろうまで読み込み中（片方だけを出さない）
  const wantsInsight = p.insight !== undefined;
  const current: Shown | null =
    p.model && (!wantsInsight || p.insight) ? { m: p.model, insight: p.insight ?? null } : null;
  const loading = s.phase === 'loading' || !current;
  const prev: Shown | null = p.previous
    ? { m: p.previous, insight: p.previousInsight ?? null }
    : null;
  const shown = loading ? prev : current;
  if (loading && (!shown || shown.m.empty)) {
    // 最初の読み込み: 中身の形の高さを先に取る骨組み（読み終えて中身が出てもカードの高さが大きく跳ばない）
    return (
      <div class="card review__skeleton" aria-busy="true">
        <p class="loading" role="status">
          読み込んでいます…
        </p>
      </div>
    );
  }
  if (!shown) return null;
  if (loading) {
    // 期間の切り替えの途中: 前の図を薄く残す（読み上げは「読み込んでいます」だけ）
    return (
      <div class="review__body review__body--busy" aria-busy="true">
        <p class="sr-only" role="status">
          読み込んでいます…
        </p>
        <div class="review__cards" aria-hidden="true" inert>
          <FlowContent {...p} shown={shown} />
        </div>
      </div>
    );
  }
  return (
    <div class="review__cards">
      <FlowContent {...p} shown={shown} />
    </div>
  );
}

/** 表示する形の組（規律 + なぜ・次は。なぜ・次はを作らない組み立ては null） */
interface Shown {
  readonly m: ReviewModel;
  readonly insight: InsightModel | null;
}

/** 崩れ（B・危ない勝ち・C）の件数（「崩れの取引を見る ›」を出すか。#228） */
function offCount(m: ReviewModel): number {
  const c = m.review.counts;
  return c.B + c.riskyWin + c.C;
}

/** 1 本の流れ: いくら → なぜ → どの取引 → 次は（#228）。対象が 0 件なら空の箱だけ */
function FlowContent(p: ReviewSlot & { readonly shown: Shown }) {
  const { m, insight } = p.shown;
  if (m.empty) return <ReviewContent {...p} m={m} />;
  const off = offCount(m);
  // 2 列の間は表が左に見えているので「数で見る ›」を出さない（#353）
  const tableRow = m.rows.length > 0 && !p.cols;
  return (
    // 列の箱（#353）: 縦の形は display: contents（並びは今の 1 本の流れのまま）
    <>
      <div class="review__main">
        <ReviewContent {...p} m={m} which="cost" />
        {p.cols && m.rows.length > 0 ? (
          <section
            class="card section review__card review__tablecard"
            aria-labelledby={`${TABLE_ID}-title`}
          >
            <h2 class="review__label" id={`${TABLE_ID}-title`}>
              数で見る
            </h2>
            <ReviewTable m={m} />
          </section>
        ) : null}
      </div>
      <div class="review__side">
        <ReviewContent {...p} m={m} which="rate" />
        {insight && !insight.empty ? (
          <>
            <WhyCard m={insight} why={p.why ?? 'emotion'} onWhy={p.onWhy} trailHref={p.trailHref} />
            {insight.streak ? <StreakCard s={insight.streak} trailHref={p.trailHref} /> : null}
          </>
        ) : null}
        {(p.trailHref && off > 0) || tableRow ? (
          <div class="review__more review__which">
            {p.trailHref && off > 0 ? (
              <RowLink href={p.trailHref({ kind: 'off' })} meta={`${off} 件`}>
                {OFF_LINK}
              </RowLink>
            ) : null}
            {tableRow ? <RowLink href={p.tableHref}>数で見る</RowLink> : null}
          </div>
        ) : null}
        {insight && !insight.empty && insight.next ? (
          <NextCard n={insight.next} trailHref={p.trailHref} />
        ) : null}
      </div>
    </>
  );
}

/** 語の塊の並び（塊の間でだけ折る。塊が行より広いときだけ中で折る） */
function Phrases({ items }: { readonly items: readonly string[] }) {
  return (
    <>
      {items.map((t) => (
        <span key={t} class="review__phrase">
          {t}
        </span>
      ))}
    </>
  );
}

/** which = 描くカード（いくら = cost・率と内訳 = rate。無ければ両方。#353 の 2 列で左右に分ける） */
function ReviewContent(
  p: ReviewSlot & { readonly m: ReviewModel; readonly which?: 'cost' | 'rate' },
) {
  const m = p.m;
  if (m.empty) {
    return (
      <section class="card section review__card review__empty-box">
        <p class="review__empty">{m.emptyText}</p>
        {p.selection.key !== '3m' && p.selection.key !== 'custom' && !m.imports ? (
          <div>
            <Button variant="secondary" onClick={() => p.onKey('3m')}>
              3か月で見る
            </Button>
          </div>
        ) : null}
      </section>
    );
  }
  const gap = m.review.cost < 0;
  const h = m.headline;
  const zero = h !== null && h.kind !== 'gap' ? h : null;
  const dense = curveDense(m.curve.length);
  const cost = p.which !== 'rate';
  const rate = p.which !== 'cost';
  return (
    <>
      {cost ? (
        <section
          class="card section review__card review__costcard"
          aria-labelledby="review-cost-title"
        >
          <div class="review__head">
            {/* 0 のときは文が名前を含むので、見出しは読み上げだけ（同じ言葉を 2 回見せない） */}
            {zero ? (
              <h2 class="sr-only" id="review-cost-title">
                {COST_NAME}
              </h2>
            ) : (
              <h2 class="review__label" id="review-cost-title">
                {COST_NAME}
                <InfoTip term="disciplineCost" size="sm" />
              </h2>
            )}
            {h?.kind === 'gap' ? (
              // 主役は規律コスト。数は無色、状態は前の △ と段の色で。数字の段 display（56px）は振り返りのここだけ（#228・C60・#236・C62）
              <p class="review__headline">
                <Icon name="triangle" class="review__headmark" />
                <TierNum text={h.value} tier="display" />
              </p>
            ) : null}
            {zero ? (
              // 0 は大きい数字にせず文で出す。祝う色・記号も付けない（#470・C144）
              <p class="review__zero">
                <Phrases items={zero.phrases} />
                <InfoTip term="disciplineCost" size="sm" />
              </p>
            ) : null}
            {m.totals.length > 0 ? (
              <p class="review__subline">
                <Phrases items={m.totals} />
              </p>
            ) : null}
            {m.noRText ? <p class="review__note">{m.noRText}</p> : null}
          </div>
          <div class="review__curve">
            {m.curve.length === 0 || !m.curveDates ? (
              <p class="review__note">{NO_CURVE}</p>
            ) : (
              <>
                <DisciplineCurve
                  curve={m.curve}
                  firstDate={m.curveDates.first}
                  lastDate={m.curveDates.last}
                />
                <div aria-hidden="true">
                  <CurveLegend gap={gap} dense={dense} />
                </div>
              </>
            )}
            {m.noGapText ? <p class="review__note">{m.noGapText}</p> : null}
          </div>
        </section>
      ) : null}
      {rate ? (
        <section
          class="card section review__card review__ratecard"
          aria-labelledby="review-rate-title"
        >
          <div class="review__ratehead">
            <h2 class="review__label" id="review-rate-title">
              計画どおり率
              <InfoTip term="planRate" size="sm" />
            </h2>
            {m.rateText === null ? null : (
              <p class="review__sub review__nowrap">{m.rateCountText}</p>
            )}
          </div>
          <p class="review__value">
            {m.rateText === null ? (
              <span class="review__missing">{m.rateMissingText}</span>
            ) : (
              <TierNum text={m.rateText} tier="title" />
            )}
          </p>
          {m.rateText === null ? <p class="review__sub">{m.rateCountText}</p> : null}
          <div class="review__mix">
            <h3 class="sr-only">判定の内訳</h3>
            <svg class="review__bar" aria-hidden="true" focusable="false">
              {m.bar.map((b) => (
                <rect
                  key={b.key}
                  class={`review__seg review__seg--${b.tier}`}
                  x={`${(b.x * 100).toFixed(3)}%`}
                  width={`${Math.max(0, b.width * 100 - 0.8).toFixed(3)}%`}
                  y="0"
                  height="100%"
                  rx="3"
                />
              ))}
            </svg>
            <ul class="review__legend" aria-label="判定の内訳">
              {m.legend.map((l) => (
                <li key={l.key} class={`review__legend-item review__legend-item--${l.tier}`}>
                  <Icon name={l.symbol} class="review__mark" />
                  <span>{l.label}</span>
                  <span class="review__count">{l.count}</span>
                </li>
              ))}
            </ul>
          </div>
          {m.luckText ? (
            <ul class="review__notes">
              <li>{m.luckText}</li>
            </ul>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

/** 「数で見る」の表（取引ごとの R と累積。決済の古い順）。狭い幅は累積の 2 列を外す（CSS） */
export function ReviewTable({ m }: { readonly m: ReviewModel }) {
  return (
    <div class="review__table">
      {/* 狭い幅では表を横に送る。キーボード（Safari）でも送れるよう、名前つきの区切り（section）にフォーカスを置ける */}
      <section
        class="review__scroll"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 横に送る箱をキーボードで送れるようにする（WCAG 2.1.1。Safari は自動でフォーカスしない）
        tabIndex={0}
        aria-labelledby={`${TABLE_ID}-caption`}
      >
        <table>
          <caption class="sr-only" id={`${TABLE_ID}-caption`}>
            {ROWS_CAPTION}
          </caption>
          <thead>
            <tr>
              <th scope="col">日付</th>
              <th scope="col">銘柄</th>
              <th scope="col">判定</th>
              <th scope="col" class="num">
                R
              </th>
              <th scope="col" class="num">
                実際の累積
              </th>
              <th scope="col" class="num">
                計画どおりの累積
              </th>
              <th scope="col" class="num">
                差
              </th>
            </tr>
          </thead>
          <tbody>
            {m.rows.map((r) => (
              <tr key={r.id}>
                <td>{r.dateText}</td>
                <td>{r.instrumentName}</td>
                <td>{r.gradeLabel}</td>
                <td class="num">{r.rText}</td>
                <td class="num">{r.actualCumText}</td>
                <td class="num">{r.plannedCumText}</td>
                <td class="num">{r.gapText}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
