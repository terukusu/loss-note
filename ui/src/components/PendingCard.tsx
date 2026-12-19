// 振り返り待ち（#363・C104）の取引の詳細で、判定のカードの代わりに置くカード（#369・C105。設計書 9.2）。hook を持たない。
// 上から: 名前「振り返り待ち」（中立の段の記号・破線の札。記号は読み上げから隠し、名前は文字で読む = 色だけに頼らない）、
// どの取引だったかの事実の段（イン・決済・数量と損益。#370・C106 で損益を足した。数字は無色）、まだ答えていない欄の札（LC・2 つの
// 質問。原資産の価格の無い足を持つ取引は先頭に「原資産の価格」（#377・C108）。押せない。判定のカードの答えの札と同じ形の破線）、状態の 1 行。R・%・判定の名前は LC が無いので出さない。カードの中に操作は
// 置かない（［答えを入れる］ はカードの直後 = 詳細の画面。#370）。振り返りのタブの「振り返り待ち N 件は数えていません」の 1 行の部品
// PendingLine もここ
import { Fragment } from 'preact';
import type { StoredTrade } from '../../../core/record';
import { PENDING_LABEL, pendingBadge } from '../lib/badge';
import {
  PENDING_ASK_VALUE,
  PENDING_ASKS_LABEL,
  pendingAsksOf,
  pendingCardText,
  pendingFacts,
} from '../lib/detail-view';
import { Icon } from './Icon';

export const PENDING_CARD_TITLE_ID = 'detail-pending-title';

export function PendingCard({ trade }: { readonly trade: StoredTrade }) {
  const b = pendingBadge();
  return (
    <section
      class={`card verdict verdict--${b.tier} pendingcard`}
      aria-labelledby={PENDING_CARD_TITLE_ID}
    >
      <div class="verdict__head">
        <h2 class="verdict__title pendingcard__title" id={PENDING_CARD_TITLE_ID} tabIndex={-1}>
          <span class={`${b.className} badge--lg`}>
            <Icon name={b.symbol} class="badge__mark" />
            <span>{PENDING_LABEL}</span>
          </span>
        </h2>
      </div>
      <dl class="verdict__stats pendingcard__facts">
        {pendingFacts(trade).map((f) => (
          <div key={f.label} class="verdict__stat verdict__stat--quiet">
            <dt class="verdict__label">{f.label}</dt>
            {/* 答えのある判定のカードの静かな数（危ない勝ちの R / リスク / 損益と同じ num--quiet）。待ちの取引の価格を主役にしない。
                買い増しのイン（「100 / 101 / 102」）は「 / 」の後で折れる（区切りの中は折らない。#369 の再レビュー N6） */}
            <dd class="num num--quiet pendingcard__fact">
              {f.value.split(' / ').map((seg, i) => (
                <Fragment key={`${i}-${seg}`}>
                  {i > 0 ? ' / ' : null}
                  {/* 値の無い「未入力」は値と見分ける（3 番目の文字の色・標準の太さ。#377 のデザインレビュー 8） */}
                  <span
                    class={
                      seg === PENDING_ASK_VALUE
                        ? 'pendingcard__seg pendingcard__seg--unfilled'
                        : 'pendingcard__seg'
                    }
                  >
                    {seg}
                  </span>
                </Fragment>
              ))}
            </dd>
          </div>
        ))}
      </dl>
      <div class="taps pendingcard__asks">
        <ul class="taps__list" aria-label={PENDING_ASKS_LABEL}>
          {pendingAsksOf(trade).map((q) => (
            <li key={q} class="taps__item">
              <span class="taps__chip pendingcard__ask">
                <span class="taps__q">{q}</span> <span class="taps__a">{PENDING_ASK_VALUE}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
      {/* 読点の後の「判定が表示されます。」は折らない（「されます。」だけの行を作らない。再確認の指摘 2。日本語は文字ごとに折れるので
          text-wrap: pretty では効かない） */}
      <p class="pendingcard__text">
        {pendingCardText(trade)
          .split('、')
          .map((part, i, all) =>
            i < all.length - 1 ? (
              `${part}、`
            ) : (
              <span key={part} class="pendingcard__nowrap">
                {part}
              </span>
            ),
          )}
      </p>
    </section>
  );
}

/** 振り返りのタブ・「数で見る」の範囲の行の下の 1 行（破線の小さな記号 + 文。押せない。デザインレビュー 4） */
export function PendingLine({ text }: { readonly text: string }) {
  return (
    <p class="review__pending">
      <span class="pendingmark" aria-hidden="true">
        <Icon name="dash" />
      </span>
      <span>{text}</span>
    </p>
  );
}
