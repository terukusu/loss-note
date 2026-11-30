// 取引のタブの一覧と詳細の分割（#135。docs/ui-guidelines.md 9.5・9.7 の 7・設計書 9.2・C99）。純関数だけ（DOM・history に触れない）。
//
// - 分割にするのは形が横（landscape）か広い（wide）で、画面が取引の一覧 `/trades` か詳細 `/trades/{id}` のときだけ
//   （すべての欄・総評・まとまり・編集は 1 列の画面のまま）
// - `/trades` の右は、一覧に見えている行の先頭（決済の新しい順。消した印の取引を除く）。URL は変えない
// - 行を押す: 今が `/trades` なら積む（1 列と同じ並び [/, /trades, /trades/{id}]。縦に替えたときに一覧の段が残る）、
//   `/trades/{id}` なら置き換える（戻るで 1 件ずつたどらない）。どちらも画面の移りの動き・スクロールなし（右だけ替わる）
// - 詳細で取引を消した: `/trades` ならその場（右が次の先頭に替わる）、`/trades/{id}` なら `/trades` へ戻る
import type { FormFactor } from './form-factor';
import type { Route } from './routes';

/** 分割にする形か（横・広い） */
export function isSplitForm(form: FormFactor | null | undefined): boolean {
  return form === 'landscape' || form === 'wide';
}

/** 分割の対象の画面か（取引の一覧と詳細） */
export function isSplitRoute(route: Route): boolean {
  return route.name === 'trades' || route.name === 'trade';
}

/** 分割で描く画面（無ければ null = 1 列）。id = URL で選んだ取引（`/trades` では null） */
export interface SplitScreen {
  readonly id: string | null;
}

export function splitOf(form: FormFactor | null | undefined, route: Route): SplitScreen | null {
  if (!isSplitForm(form) || !isSplitRoute(route)) return null;
  return { id: route.name === 'trade' ? route.id : null };
}

/** 右に出す取引（URL で選んだ取引。無ければ一覧に見えている行の先頭。一覧が空なら null） */
export function splitSelection(id: string | null, visibleIds: readonly string[]): string | null {
  return id ?? visibleIds[0] ?? null;
}

/** 分割で行を押したときの履歴の書き方 */
export type SplitRowNav = 'push' | 'replace';

export function splitRowNav(route: Route): SplitRowNav {
  return route.name === 'trade' ? 'replace' : 'push';
}

/**
 * 画面の移りが分割の中の右だけの替わりか（前後とも分割の画面で、形が分割のまま）。殻はこのとき動きを付けず、
 * 窓のスクロールを動かさず、フォーカスを詳細の見出しへ移す
 */
export function isPaneChange(form: FormFactor | null | undefined, from: Route, to: Route): boolean {
  return isSplitForm(form) && isSplitRoute(from) && isSplitRoute(to);
}

/** 分割の詳細で取引を消した後: stay = 画面を移らない（右は次の先頭）/ back = 前の画面（`/trades`）へ */
export type SplitDeleteNav = 'stay' | 'back';

export function splitDeleteNav(route: Route): SplitDeleteNav {
  return route.name === 'trades' ? 'stay' : 'back';
}
