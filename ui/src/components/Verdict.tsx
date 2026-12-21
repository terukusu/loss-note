// 判定・理由・R・リスクの枠（記録する画面 #13・取引の詳細と直す画面 #9 が共有する。Issue #9 で Record.tsx から出した。
// クラス・文言・順は同じ）。枠の色は判定の段だけ、数字は無色（C34）。hook を持たない。
// 判定が出る前（pending）の R は数字の段に入れず静かな形、判定を待つ案内は数の段の前（#416・C124。リスク・損益は変えない）
import { type ComponentChildren, Fragment } from 'preact';
import type { Grade } from '../../../core/judge';
import type { Side } from '../../../core/trade';
import { badgeModel } from '../lib/badge';
import { formatPct } from '../lib/format';
import { optionVerdictLines } from '../lib/option-view';
import { gradePictoOf } from '../lib/pictogram';
import { reasonText } from '../lib/reasons';
import { type Preview, RISK_NOTE, type Summary } from '../lib/record-form';
import { breachView, quietR } from '../lib/risky-win';
import { MISSING, OFF_PLAN_TEXT, TAPS_LABEL, type TapAnswer } from '../lib/trade-view';
import { FX_NOT_CHECKED, sizingLine, verdictNotes } from '../lib/verdict-notes';
import { GradePictoView } from './GradePicto';
import { Icon } from './Icon';
import { InfoTip } from './InfoTip';
import { JudgeBadge } from './JudgeBadge';
import { MoneyNum, RNum, TierNum } from './Num';
import { Ruler } from './Ruler';

export const VERDICT_TITLE_ID = 'record-verdict-title';

/** 判定ごとの添え書き（危ない勝ちは負けと同じくらい目立たせる。設計書 5.4） */
export const GRADE_LEAD: Partial<Record<Grade, string>> = {
  riskyWin: '勝っても、規律は崩れています。',
  C: 'LC を決めずに入った取引です。',
};

export interface VerdictProps {
  readonly summary: Summary | Preview;
  /**
   * 取引の向き。振り返り待ちの足を持つ取引は向きを持たないことがある（#377・C108）。判定の出る取引はいつも持つ
   * （理由の文の向きは判定があるときだけ読む）
   */
  readonly side: Side | undefined;
  /** 保存の後の知らせ（「記録しました」。折らない塊を含めるときは要素） */
  readonly status?: ComponentChildren;
  readonly caption?: string;
  /** 保存の後の添え書き（「チャート 2 枚も保存しました」） */
  readonly note?: string;
  readonly gapSlip?: ComponentChildren;
  /** 判定がまだ出ていない（足りない欄・誤りがある） */
  readonly pending?: boolean;
  /** 入力に誤りがある（案内の文を変える） */
  readonly hasErrors?: boolean;
  /**
   * 押せない理由の案内（記録する画面だけ。欄の名前つきの 1 文。null = 押せる）。渡さなければ、判定を待つ間に
   * 決まった案内を出す（直す画面）
   */
  readonly hint?: string | null;
  /** 案内の要素の id（[記録する] の aria-describedby が指す） */
  readonly hintId?: string;
  /** 見出しの id（既定は記録する画面の id。詳細の画面は別の id を渡す） */
  readonly titleId?: string;
  /** 直す前の判定（直す画面だけ。直す前 → 直した後が分かるように、判定の行の上に出す） */
  readonly before?: Summary;
  /**
   * 3 つ目のタップの答えとチャートの時間足の違いが食い違うときの 1 行（記録する画面だけ。#27）。チャートからの
   * 「時間足を変えた」の理由の 2 行目に、責めずに事実として並べる
   */
  readonly chartConflict?: string | null;
  /** 3 つのタップの答え（取引の詳細だけ。理由の下に札で並べる。#34） */
  readonly taps?: {
    readonly items: readonly TapAnswer[];
    readonly note: string | null;
    /** 札の後ろの操作（取引の詳細の ［編集］ 1 つ。読み上げ「計画と実行を編集」。札と同じ流れで折り返す。#283。省けば出さない） */
    readonly edit?: ComponentChildren;
  };
  /**
   * どの口座の資金で割ったかの 1 行（#47 U10・U17。口座が 2 つ以上のときだけ画面が渡す）。数の段のすぐ下に無色で出す
   */
  readonly account?: string;
  /**
   * 「見ていないもの」の注記のすぐ後に置く操作（編集の画面だけ。写した資金が空で今の口座の資金があるときの
   * [今の値で計算し直す]。#31）。注記が無ければ出さない
   */
  readonly asideAction?: ComponentChildren;
  /** 直す画面で足を編集した（明細の損益を外して足の合計にした 1 行。#117・4.7） */
  readonly legsEdited?: boolean;
  /** そのうち、足は直していないが明細から追加した足の損益を足せなかった（文言を替える。#263） */
  readonly addedNotSummed?: boolean;
  /**
   * LC の物差しを主役にする（取引の詳細だけ。#231・C66）: 物差しを添え書き・崩れの文の直後、数の段の前に置く。
   * 省けば今の順（数の段 → 注記 → 物差し → 理由。記録する画面・編集の画面の判定のシート）
   */
  readonly rulerFirst?: boolean;
}

/**
 * 3 つのタップの答えの札（外れた札は形の印と読み上げの「計画から外れた」）。見せる問いは短く（「LC: 決めていた」）、読み上げは
 * 問いの全文（「LC を入る前に決めていたか: 決めていた」）。札は折り返す流し込みで並べ、札ごとの「i」は置かない（問いの説明は
 * 入力の場所（記録する・編集）の「i」と用語集。#131 のデザインレビュー a1 で #57 のデザインレビュー 8 を取り下げた）
 */
function Taps({ items, note, edit }: NonNullable<VerdictProps['taps']>) {
  return (
    <>
      {/* 札の一覧は名前つきの ul（読み上げ「答え N 項目」）。［編集］ は一覧の外に置き、外の .taps の流れで札の後ろに並べる（ul は
          display: contents。#283 のレビュー 4） */}
      <div class="taps">
        <ul class="taps__list" aria-label={TAPS_LABEL}>
          {items.map((a) => (
            <li key={a.label} class={a.offPlan ? 'taps__item taps__item--off' : 'taps__item'}>
              <span class="taps__chip">
                {/* 「外れ」の字は出さない（何が外れたか読めない。#74 デザインレビュー）。記号と色で示し、読み上げは「計画から外れた」 */}
                {/* 答えの絵（#68・C97。読み上げから隠す。名前は札の文字）。外れた札は外れの印と同じ角の丸い四角の枠に入れる
                    （感嘆の代わりに答えの絵。札の幅を増やさず、1 画面目の行を足さない） */}
                {a.offPlan ? (
                  <Icon name={a.picto} class="taps__picto taps__picto--off" framed />
                ) : (
                  <Icon name={a.picto} class="taps__picto" />
                )}
                {/* 問いと答えを分け、答えは語の途中で折らない（360 で「決めてい / た」と割れない。#58 デザインレビュー 2） */}
                <span class="taps__text" aria-hidden="true">
                  <span class="taps__q">{a.short}:</span> <span class="taps__a">{a.value}</span>
                </span>
                <span class="sr-only">
                  {a.label}: {a.value}
                </span>
                {a.offPlan ? <span class="sr-only">{OFF_PLAN_TEXT}</span> : null}
              </span>
            </li>
          ))}
        </ul>
        {/* 札の後ろに同じ流れで並べる（行を足さずに、空いていれば最後の札の行に入る。#283） */}
        {edit ? <div class="taps__edit">{edit}</div> : null}
      </div>
      {note ? <p class="verdict__aside">{note}</p> : null}
    </>
  );
}

/** 値が出ない場所（「—」。読み上げには「出ません」。理由は枠の下の注記に 1 回だけ） */
function None() {
  return (
    <span class="verdict__none">
      <span aria-hidden="true">{MISSING}</span>
      <span class="sr-only">表示なし</span>
    </span>
  );
}

/** 判定・理由・R・リスクの枠。枠の色は判定の段だけ、数字は無色 */
export function Verdict(v: VerdictProps) {
  const titleId = v.titleId ?? VERDICT_TITLE_ID;
  const j = v.summary.judgment;
  const tier = badgeModel(j?.grade ?? null).tier;
  const lead = j ? GRADE_LEAD[j.grade] : undefined;
  const pending = v.pending === true;
  // 判定のピクトグラム（#68・C97）: 同じカードの物差しと同じ事実（LC の有無・広げた・越えた）から形を決める
  const picto = pending
    ? null
    : gradePictoOf({ judgment: j, side: v.side, ruler: v.summary.ruler, noLc: v.summary.noLc });
  const n = verdictNotes(v.summary, { pending });
  const sizing = sizingLine(v.summary, { pending });
  const option = optionVerdictLines(v.summary.option, v.summary.currency ?? 'JPY', {
    legsEdited: v.legsEdited === true,
    addedNotSummed: v.addedNotSummed === true,
  });
  const maxLossPlan = v.summary.option?.maxLossPlan === true;
  const risky = pending ? null : breachView(j, v.summary.r, v.side);
  // R を静かな形にする（危ない勝ち = C59・判定が出る前 = C124。判定の出ていない R を確定した成績の段に出さない。#416）
  const rQuiet = risky !== null || pending;
  // 理由の文の向き（理由は判定のある取引 = 向きを持つ取引だけに出る）
  const reasonSide: Side = v.side ?? 'L';
  // LC の物差し（#34。判定が出てから）。崩れの区間の色は判定の段（#231・C66）
  const ruler =
    !pending && v.summary.ruler ? (
      <Ruler ruler={v.summary.ruler} underlying={v.summary.option !== undefined} tier={tier} />
    ) : null;
  const rulerFirst = v.rulerFirst === true;
  const hint =
    v.hint !== undefined && v.hint !== null
      ? v.hint
      : pending
        ? v.hasErrors
          ? '誤りのある欄を直すと、判定と理由が表示されます。'
          : '未入力の欄を入力すると、判定と理由が表示されます。'
        : null;
  // 案内の 1 行（1 つの要素。[記録する] の aria-describedby が id で指す）。判定が出る前は数の段の前、出た後は今の位置（#416）
  const hintEl = hint ? (
    <p class="verdict__hint" id={v.hintId}>
      {hint}
    </p>
  ) : null;
  return (
    <section
      class={`card verdict verdict--${tier}${v.status ? ' verdict--saved' : ''}`}
      aria-labelledby={titleId}
    >
      {v.status ? (
        <p class="verdict__status" role="status">
          <Icon name="check" />
          <span>{v.status}</span>
        </p>
      ) : null}
      <div class="verdict__head">
        <h2 class="verdict__title" id={titleId} tabIndex={-1}>
          {v.before ? '編集後の判定' : '判定'}
        </h2>
        {/* 判定の名前の説明（#57。見出しの横・バッジの前。箱は見出しの段の下に開く） */}
        <InfoTip term="judgment" />
        {/* 判定のピクトグラム（#68・C97。バッジの左。余地が無ければ CSS が隠し、行を増やさない） */}
        {picto ? <GradePictoView picto={picto} /> : null}
        <JudgeBadge grade={j?.grade ?? null} size="lg" />
      </div>
      {v.before ? (
        <p class="verdict__before">
          <span class="verdict__label">編集前</span>
          <JudgeBadge grade={v.before.judgment?.grade ?? null} />
          {v.before.r === undefined ? null : quietR(v.before.judgment?.grade) ? (
            // 色は .num に宣言しない（C34 の検査）ので、包みが 2 番目の文字の色にする
            <span class="verdict__before-quiet">
              <RNum value={v.before.r} quiet />
            </span>
          ) : (
            <RNum value={v.before.r} />
          )}
        </p>
      ) : null}
      {lead ? <p class="verdict__lead">{lead}</p> : null}
      {/* 危ない勝ちの主役は崩れの文と反実の 1 行（R は数の段で小さく添える。#227・C59） */}
      {risky ? (
        <div class="verdict__breach">
          <p class="verdict__breach-what">{risky.breach}</p>
          {risky.counterfactual ? <p class="verdict__breach-if">{risky.counterfactual}</p> : null}
        </div>
      ) : null}
      {/* 取引の詳細は物差しが主役（事実 → 判定の数。#231・C66） */}
      {rulerFirst ? ruler : null}
      {pending ? hintEl : null}
      {/* 判定の前（誤りなし = 足りない欄だけ）に R・リスク・損益のどれも値が無ければ、「—」だけの数の段は描かない（案内の 1 行だけ。
          デザインレビュー 4・#416）。誤りがある間は今のまま「—」を出す（例 #7・#416） */}
      {(n.hideRisk && v.summary.pnlYen === undefined) ||
      (pending &&
        v.hasErrors !== true &&
        v.summary.r === undefined &&
        v.summary.riskPct === undefined &&
        v.summary.pnlYen === undefined) ? null : (
        <dl class="verdict__stats">
          {n.hideRisk ? null : (
            <>
              <div class={rQuiet ? 'verdict__stat verdict__stat--quiet' : 'verdict__stat'}>
                <dt class="verdict__label verdict__label--info">
                  R<InfoTip term="r" size="sm" prefer="above" />
                </dt>
                <dd>
                  {v.summary.r !== undefined ? (
                    <RNum value={v.summary.r} tier="hero" quiet={rQuiet} />
                  ) : (
                    <None />
                  )}
                </dd>
              </div>
              <div class={risky !== null ? 'verdict__stat verdict__stat--quiet' : 'verdict__stat'}>
                <dt class="verdict__label">リスク</dt>
                <dd>
                  {v.summary.riskPct !== undefined ? (
                    <TierNum
                      text={formatPct(v.summary.riskPct)}
                      tier="row"
                      quiet={risky !== null}
                    />
                  ) : (
                    <None />
                  )}
                </dd>
              </div>
            </>
          )}
          {v.summary.pnlYen !== undefined ? (
            <div
              class={`${
                (v.summary.currency ?? 'JPY') === 'JPY'
                  ? 'verdict__stat'
                  : 'verdict__stat verdict__stat--pnl-row'
              }${risky !== null ? ' verdict__stat--quiet' : ''}`}
            >
              <dt class="verdict__label">損益</dt>
              <dd>
                {/* 危ない勝ちは金額でも褒めない（静かな形。#227・C59） */}
                <MoneyNum
                  value={v.summary.pnlYen}
                  currency={v.summary.currency ?? 'JPY'}
                  tier="row"
                  quiet={risky !== null}
                />
              </dd>
            </div>
          ) : !n.hideRisk && v.summary.riskNote === RISK_NOTE.noOneRFx ? (
            // 外貨建てで為替も損益も無い: 損益も「—」（注記は「為替か損益を入力すると表示されます」の 1 回。U26・F2）
            <div class="verdict__stat">
              <dt class="verdict__label">損益</dt>
              <dd>
                <None />
              </dd>
            </div>
          ) : null}
        </dl>
      )}
      {/* 数量と提案の数量（#67。数の段のすぐ下・口座の 1 行の前に無色で 1 行。区切りの中では折らず、「·」は後ろの区切りの頭に付けて行末に残さない。#58 デザインレビュー 6） */}
      {sizing !== null ? (
        <p class="verdict__aside verdict__sizing">
          {sizing.map((seg, i) => (
            <Fragment key={seg}>
              {i > 0 ? ' ' : null}
              <span class="verdict__seg">{i > 0 ? `· ${seg}` : seg}</span>
            </Fragment>
          ))}
        </p>
      ) : null}
      {v.account ? <p class="verdict__aside verdict__account">{v.account}</p> : null}
      {/* オプションのポジション（#117。5.7・C47・C49・C50）: 1R の出どころ・最大損失の行と、向きの食い違い・足を編集した警告 */}
      {pending
        ? null
        : option.facts.map((t) => (
            <p key={t} class="verdict__aside verdict__option">
              {t}
              {option.maxLossTip ? <InfoTip term="maxLoss" size="sm" /> : null}
            </p>
          ))}
      {/* 建てたときの Δ・ベガ（C86。#293）: 足の形が何に賭けていたかの数。判定には入らない */}
      {pending || option.greeks === null ? null : (
        <p class="verdict__aside verdict__option verdict__greeks">
          {option.greeks}
          <InfoTip term="delta" size="sm" />
        </p>
      )}
      {option.warnings.map((t) => (
        <p key={t} class="verdict__aside verdict__why">
          {t}
        </p>
      ))}

      {n.notes.map((t) => (
        <p key={t} class="verdict__aside verdict__why">
          {t}
        </p>
      ))}
      {/* LC の物差し（#34。数の後・理由の前に 1 段。判定が出てから。取引の詳細は数の前） */}
      {rulerFirst ? null : ruler}
      {n.reasons.length > 0 ? (
        <ul class="reasons" aria-label="理由">
          {n.reasons.map((r, i) => (
            <li key={`${r.kind}-${i}`} class="reasons__item">
              {reasonText(r, reasonSide, { maxLossPlan })}
              {v.chartConflict && r.kind === 'timeframeLonger' && r.source === 'chart' ? (
                <span class="reasons__sub">{v.chartConflict}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {n.aside.map((r, i) => (
        <p key={`${r.kind}-${i}`} class="verdict__aside">
          {n.fxMissing && r.kind === 'riskNotChecked' && r.cause === 'noOneR'
            ? FX_NOT_CHECKED
            : reasonText(r, reasonSide, { maxLossPlan })}
        </p>
      ))}
      {v.asideAction && n.aside.length > 0 ? (
        <div class="verdict__action">{v.asideAction}</div>
      ) : null}
      {v.taps ? <Taps {...v.taps} /> : null}
      {pending ? null : hintEl}
      {v.gapSlip ? <div class="verdict__ask">{v.gapSlip}</div> : null}
      {v.caption ? <p class="verdict__caption">{v.caption}</p> : null}
      {v.note ? <p class="verdict__caption">{v.note}</p> : null}
    </section>
  );
}
