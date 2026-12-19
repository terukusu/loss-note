// 空の状態の小さな絵（#351・設計書 C101）。場面ごとに、次に起きること（スクショを貼る・取引が並ぶ・曲線が出る・探しても無い）を
// 線で描く。色は持たず、CSS（components.css の .eart__*）がトークンで決める: 線 = 薄い文字の色、主の線 = アクセント、面 = 面の色。
// 判定の段の色は使わない（段の色は判定だけの意味。P2）。絵は読み上げから隠す（名前は空の状態の見出しが持つ）。hook を持たない。
// 箱は 96 × 56（今までのアイコンの枠と同じ高さ = 空の状態の部品の高さを変えない）。線は #68 の決まり（線 1.8・丸い端と角）
import type { JSX } from 'preact';

export type EmptyArtName = 'firstRecord' | 'noTrades' | 'noReview' | 'notFound' | 'imported';

/** 絵の箱（SVG の viewBox。CSS の大きさと同じ 1:1） */
export const EMPTY_ART_BOX = { width: 96, height: 56 } as const;

/** 破線（点線の枠・まだ無い行・まだ無い曲線） */
const DASH = '3 3.5';

const ARTS: Readonly<Record<EmptyArtName, () => JSX.Element>> = {
  // ホームの最初の記録: 決済明細とチャートの 2 枚のスクショと、足す印（記録する画面の 1 段目の 2 つの枠と同じ並び）
  firstRecord: () => (
    <>
      <rect class="eart__face" x="13" y="7" width="30" height="40" rx="5" />
      <path class="eart__line" d="M19 16h18M19 23h12M19 30h18M19 37h9" />
      <rect class="eart__face" x="49" y="7" width="30" height="40" rx="5" />
      <path class="eart__line" d="M54 39h20" stroke-dasharray={DASH} />
      <path class="eart__focus" d="M54 33l5-6 4 3 9-11" />
      <circle class="eart__badge eart__focus" cx="79" cy="45" r="7.5" />
      <path class="eart__focus" d="M79 41.5v7M75.5 45h7" />
    </>
  ),
  // 取引 0 件: 月の見出しの 1 行と、まだ無い行（破線）の一覧
  noTrades: () => (
    <>
      <rect class="eart__face" x="20" y="5" width="56" height="46" rx="6" />
      <path class="eart__focus" d="M28 14h18" />
      <circle class="eart__line" cx="31" cy="25" r="3" />
      <path class="eart__line" d="M38 25h28" stroke-dasharray={DASH} />
      <circle class="eart__line" cx="31" cy="38" r="3" />
      <path class="eart__line" d="M38 38h20" stroke-dasharray={DASH} />
    </>
  ),
  // 振り返り 0 件: 軸と、まだ点の無い曲線（破線）。始まりの点だけアクセント
  noReview: () => (
    <>
      <path class="eart__line" d="M16 7v40h66" />
      <path class="eart__line" d="M24 33c10 0 14-8 24-8s16 6 28-6" stroke-dasharray={DASH} />
      <circle class="eart__dot" cx="24" cy="33" r="3" />
    </>
  ),
  // 見つからない（消した取引・解いたまとまり）: 点線の枠の 1 件と、虫めがね
  notFound: () => (
    <>
      <rect class="eart__line" x="16" y="8" width="44" height="40" rx="6" stroke-dasharray={DASH} />
      <path class="eart__line" d="M24 20h22M24 28h14" stroke-dasharray={DASH} />
      <circle class="eart__badge eart__focus" cx="62" cy="30" r="10" />
      <path class="eart__focus" d="M69.5 37.5l8 8" />
    </>
  ),
  // 取り込みの保存の後（#364）: 約定の行の並んだ 1 枚と、済んだ印（丸の中のチェック）
  imported: () => (
    <>
      <rect class="eart__face" x="22" y="5" width="40" height="46" rx="6" />
      <path class="eart__line" d="M30 16h24M30 24h18M30 32h24M30 40h12" />
      <circle class="eart__badge eart__focus" cx="66" cy="40" r="10" />
      <path class="eart__focus" d="M61.5 40.5l3.2 3.2 6-6.4" />
    </>
  ),
};

export function EmptyArt({ name }: { readonly name: EmptyArtName }) {
  const { width, height } = EMPTY_ART_BOX;
  return (
    <svg
      class="eart"
      data-art={name}
      viewBox={`0 0 ${width} ${height}`}
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ARTS[name]()}
    </svg>
  );
}
