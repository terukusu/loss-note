// 記号（SVG）。色は currentColor（文字の色を継ぐ）、読み上げからは隠す（名前は親の文字・aria-label が持つ）
import type { JSX } from 'preact';
import type { TapPictoName } from '../lib/pictogram';

export type IconName =
  | 'home'
  | 'trades'
  | 'record'
  | 'settings'
  | 'circle'
  | 'triangle'
  | 'cross'
  | 'dash'
  | 'back'
  | 'moon'
  | 'sun'
  | 'image'
  | 'file'
  | 'lock'
  | 'eye'
  | 'eyeOff'
  | 'check'
  | 'logout'
  | 'mark'
  | 'edit'
  | 'trash'
  | 'undo'
  | 'offPlan'
  | 'limit'
  | 'info'
  | 'review'
  | 'plus'
  | 'minus'
  | 'timeRange'
  | 'fullscreen'
  | 'close'
  | 'chevron'
  | 'more'
  | 'download'
  | 'sparkle'
  | 'calc'
  | 'candle'
  | 'candleWait'
  | 'candleNone'
  | TapPictoName;

const SHAPES: Readonly<Record<IconName, () => JSX.Element>> = {
  // ── 行き先のタブ（#351・設計書 C101）。下のタブ・レール・サイドバーで同じ形。`icon__solid` は線を持たない面（開いているタブだけ
  // 薄く塗る）、`icon__dot` は線の丸（開いているタブだけ塗りつぶす）。塗りは CSS（.appnav__link[aria-current="page"]）が決める
  // ホーム: 屋根と、戸口のある家
  home: () => (
    <>
      <path class="icon__solid" stroke="none" d="M5.5 8.9 12 3.5l6.5 5.4V20H14v-6h-4v6H5.5z" />
      <path d="M3.5 10.5 12 3.5l8.5 7" />
      <path d="M5.5 9v11h4.5v-6h4v6h4.5V9" />
    </>
  ),
  // 取引: 罫線のあるノート（損失ノートの 1 枚）
  trades: () => (
    <>
      <rect class="icon__solid" stroke="none" x="4.5" y="3.5" width="15" height="17" rx="3" />
      <rect x="4.5" y="3.5" width="15" height="17" rx="3" />
      <path d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4" />
    </>
  ),
  record: () => (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="5" />
      <path d="M12 8v8M8 12h8" />
    </>
  ),
  // 設定: 2 本のつまみ（開いているタブはつまみを塗りつぶす）
  settings: () => (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle class="icon__dot" cx="15" cy="7" r="2" />
      <circle class="icon__dot" cx="9" cy="17" r="2" />
    </>
  ),
  circle: () => <circle cx="12" cy="12" r="7" />,
  triangle: () => <path d="M12 4.5 20 19H4z" />,
  cross: () => <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  dash: () => <path d="M5.5 12h13" />,
  logout: () => (
    <>
      <path d="M14 4.5h3.5a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H14" />
      <path d="M10 8l-4 4 4 4M6 12h9.5" />
    </>
  ),
  check: () => <path d="M5 12.5l4.5 4.5L19 7.5" />,
  back: () => <path d="M14.5 6l-6 6 6 6" />,
  // 押せる行・次の画面の向き（›）
  chevron: () => <path d="M9.5 6l6 6-6 6" />,
  // 振り返りのタブ（軸と折れ線。開いているタブは線の下の面を塗る）
  review: () => (
    <>
      <path class="icon__solid" stroke="none" d="M7.5 14.5 11 10.5l3 2.5 5-6v12.5H7.5z" />
      <path d="M4 4.5v15h16" />
      <path d="M7.5 14.5l3.5-4 3 2.5 5-6" />
    </>
  ),
  // 真ん中の ［＋ 記録］
  plus: () => <path d="M12 5v14M5 12h14" />,
  minus: () => <path d="M5 12h14" />,
  // 横に広げる・縮める（当時のチャートの時間の範囲。#441）
  timeRange: () => <path d="M3 5v14M21 5v14M7 12h10M10 9l-3 3 3 3M14 9l3 3-3 3" />,
  // 全画面で開く（四隅。当時のチャート。#447）
  fullscreen: () => <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />,
  // 全画面のシートのキャンセル・下のシートの閉じる（✕）
  close: () => <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  edit: () => <path d="M4.5 19.5h4l10-10a2.8 2.8 0 0 0-4-4l-10 10v4zM13 7l4 4" />,
  trash: () => <path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7" />,
  undo: () => <path d="M9 7.5 4.5 12 9 16.5M5 12h9.5a5 5 0 0 1 0 10H12" />,
  // データの書き出し（#167。下向きの矢印と受け皿）
  download: () => (
    <>
      <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" />
      <path d="M4.5 15.5v2a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2" />
    </>
  ),
  // 計画から外れた答えの印（角の丸い四角に感嘆の形。判定の記号 ○ △ × − と別の形。#34）
  offPlan: () => (
    <>
      <rect x="4" y="4" width="16" height="16" rx="4" />
      <path d="M12 8v5M12 16.2h.01" />
    </>
  ),
  // 上限に届いた・近い（AI の利用状況。八角形に感嘆の形。判定の記号 ○ △ × − と計画から外れた印の四角と別の形。#62）
  limit: () => (
    <>
      <path d="M8.7 3.5h6.6l5.2 5.2v6.6l-5.2 5.2H8.7l-5.2-5.2V8.7z" />
      <path d="M12 8v5M12 16.2h.01" />
    </>
  ),
  // 言葉の説明の「i」（丸の中の i。#57）
  info: () => (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.5M12 7.8h.01" />
    </>
  ),
  moon: () => <path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z" />,
  sun: () => (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
    </>
  ),
  image: () => (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
      <path d="M3.5 16l5-5 4 4 3-3 5 5" />
      <circle cx="15.5" cy="9" r="1.5" />
    </>
  ),
  /** 書類（約定の履歴の CSV を選ぶ。#392）: 角の折れた紙と行 */
  file: () => (
    <>
      <path d="M6.5 3.5h7l4.5 4.5v12.5h-11.5z" />
      <path d="M13.5 3.5V8H18M9.5 12.5h5M9.5 16h5" />
    </>
  ),
  lock: () => (
    <>
      <rect x="4.5" y="10.5" width="15" height="10" rx="3" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
    </>
  ),
  // パスワードの欄の表示の切り替え（#391）: 目（伏せている = 押すと見せる）と斜線の入った目（見せている = 押すと伏せる）
  eye: () => (
    <>
      <path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  eyeOff: () => (
    <>
      <path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="3" />
      <path d="M4.5 4.5l15 15" />
    </>
  ),
  // 「…」（操作のシート。#131）。点は線の太さの丸（線だけで描く記号と同じ重さ）
  more: () => <path d="M5.5 12h.01M12 12h.01M18.5 12h.01" stroke-width="3" />,
  /** AI に聞く（#303）: 大小 2 つのきらめき */
  sparkle: () => (
    <>
      <path d="M10.5 4 12.3 8.7 17 10.5l-4.7 1.8L10.5 17l-1.8-4.7L4 10.5l4.7-1.8z" />
      <path d="M18 14.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" />
    </>
  ),
  // ── 取引の一覧のチャートの印（#439・設計書 C130）: ある = 塗った足 2 本 / アプリでは作れない = 輪郭だけの足 2 本 / 作れなかった = 輪郭の足 1 本に
  // 斜線（行の中では 18px なので、枠いっぱいに描き、破線・重ねる線にしない）
  candle: () => (
    <>
      <path d="M7 3v19M17 1.5v19" />
      <g fill="currentColor">
        <rect x="3" y="8.5" width="8" height="9" rx="1" />
        <rect x="13" y="5" width="8" height="10.5" rx="1" />
      </g>
    </>
  ),
  candleWait: () => (
    <>
      <path d="M7 3v5.5M7 17.5V22M17 1.5V5M17 15.5v5" />
      <rect x="3" y="8.5" width="8" height="9" rx="1" />
      <rect x="13" y="5" width="8" height="10.5" rx="1" />
    </>
  ),
  candleNone: () => (
    <>
      <path d="M12 1.5V6M12 18v4.5M2.5 20.5l19-17" />
      <rect x="7" y="6" width="10" height="12" rx="1" />
    </>
  ),
  // ── 決済までの行動の答えの札の絵（#68・設計書 C97。選び方は lib/pictogram.ts）。判定の記号 ○ △ × − と別の形
  // LC を入る前に決めていた: 線の上に立てたピン
  lcSet: () => (
    <>
      <path d="M4 18.5h16" />
      <circle cx="12" cy="8" r="2.5" />
      <path d="M12 10.5v8" />
    </>
  ),
  // 決めていない: 破線の上のピン（線が決まっていない）
  lcUnset: () => (
    <>
      <path d="M4 18.5h3M10.5 18.5h3M17 18.5h3" />
      <circle cx="12" cy="8" r="2.5" />
      <path d="M12 10.5v5" />
    </>
  ),
  // LC そのまま: 幅の両端の縦の線と、その間の線（幅が同じ）
  lcKeep: () => <path d="M5 7v10M19 7v10M8.5 12h7" />,
  // 狭めた: 外から内の線へ向く 2 つの矢印
  lcTighten: () => <path d="M10 7v10M14 7v10M3 12h4M5.5 10l2 2-2 2M21 12h-4M18.5 10l-2 2 2 2" />,
  // 広げた: 内から外の線へ向く 2 つの矢印
  lcWiden: () => <path d="M4 7v10M20 7v10M10.5 12h-4M8.5 10l-2 2 2 2M13.5 12h4M15.5 10l2 2-2 2" />,
  // 逆指値の取消: 幅の両端の線の間を斜めに消す
  lcCancel: () => <path d="M5 7v10M19 7v10M8.5 15.5l7-7" />,
  // 逆指値 未設定: 破線だけ
  stopUnset: () => <path d="M4 12h3M10.5 12h3M17 12h3" />,
  // 時間足 そのまま: 虫めがねの中が「=」
  tfKeep: () => (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l5 5M8.5 9.3h4M8.5 11.7h4" />
    </>
  ),
  // 長い足へ: 虫めがねの中が「−」（引いて見る）
  tfLonger: () => (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l5 5M8 10.5h5" />
    </>
  ),
  // 短い足へ: 虫めがねの中が「+」（寄って見る）
  tfShorter: () => (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l5 5M8 10.5h5M10.5 8v5" />
    </>
  ),
  // 入る前の計算（電卓: 角の丸い四角に表示の窓と 4 つのキー。#6）
  calc: () => (
    <>
      <rect x="5" y="3.5" width="14" height="17" rx="2.5" />
      <path d="M8.5 7h7M9 12h.01M15 12h.01M9 16.5h.01M15 16.5h.01" stroke-width="2.6" />
    </>
  ),
  // アプリの印: 下げたあと、決めた所で止まって上を向く線
  mark: () => (
    <>
      <path d="M3.5 6.5 9 13l3.5-3 3 3.5 5-6" />
      <path d="M3.5 18.5h17" />
    </>
  ),
};

export interface IconProps {
  readonly name: IconName;
  readonly class?: string;
  /**
   * 角の丸い四角の枠に入れる（計画から外れた答えの札の絵。#68・C97）。枠は外れの印（offPlan）と同じ形で、中の感嘆の代わりに
   * 答えの絵を縮めて入れる（札の幅を増やさない）。中の線は縮めても枠と同じ太さに見えるよう太くする
   */
  readonly framed?: boolean;
}

/** 枠の中に入れる絵の縮め（24 の箱の 0.6 倍） */
const FRAME_SCALE = 0.6;

export function Icon({ name, class: cls, framed }: IconProps) {
  return (
    <svg
      class={cls ? `icon ${cls}` : 'icon'}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {framed ? (
        <>
          <rect x="3" y="3" width="18" height="18" rx="4.5" />
          <g
            transform={`translate(12 12) scale(${FRAME_SCALE}) translate(-12 -12)`}
            stroke-width={(1.8 / FRAME_SCALE).toFixed(2)}
          >
            {SHAPES[name]()}
          </g>
        </>
      ) : (
        SHAPES[name]()
      )}
    </svg>
  );
}
