// 取引のタブの一覧と詳細の分割（#135。docs/ui-guidelines.md 9.5・9.7 の 7・設計書 9.2・C99）。純関数だけ（DOM・history に触れない）。
//
// - 分割にするのは形が横（landscape）か広い（wide）で、画面が取引の一覧 `/trades` か詳細 `/trades/{id}` のときだけ
//   （すべての欄・総評・まとまり・編集は 1 列の画面のまま）
// - `/trades` の右は、一覧に見えている行の先頭（決済の新しい順。消した印の取引を除く）。URL は変えない
// - 行を押す: 今が `/trades` なら積む（1 列と同じ並び [/, /trades, /trades/{id}]。縦に替えたときに一覧の段が残る）、
//   `/trades/{id}` なら置き換える（戻るで 1 件ずつたどらない）。どちらも画面の移りの動き・スクロールなし（右だけ替わる）
// - 詳細で取引を消した: `/trades` ならその場（右が次の先頭に替わる）、`/trades/{id}` なら `/trades` へ戻る
import type { FormFactor } from './form-factor';
import { parseRoute, type Route } from './routes';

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

/**
 * stack = 今の項目の積み重ね（history.state の印 appStack。根から今まで）。詳細を分割にするのは、1 つ前が取引の一覧 `/trades`
 * のとき（取引のタブの一覧から開いた・直接開いて組み直した・分割の中で置き換えた）だけ。ホームの直近の行・振り返りの「期間の取引」・
 * まとまりのメンバーなど、ほかの画面から進んだ詳細は 1 列と同じ次の画面（‹ は前の画面の名前・タブもそのまま。#135 レビュー B1）
 */
export function splitOf(
  form: FormFactor | null | undefined,
  route: Route,
  stack: readonly string[] = [],
): SplitScreen | null {
  if (!isSplitForm(form)) return null;
  if (route.name === 'trades') return { id: null };
  if (route.name !== 'trade') return null;
  return stack.at(-2) === '/trades' ? { id: route.id } : null;
}

/**
 * 当時のチャートの全画面を開いたときの形（#447）。端末を回して 1 列 ⇄ 分割に替えると詳細が作り直され、開いている全画面と見ている
 * 範囲が消えるので、その間は形を保つ。href = 開いた画面
 */
export interface SplitHold {
  readonly form: FormFactor | null;
  readonly href: string;
  readonly open: boolean;
}

/**
 * 分割を決める形。全画面が開いている間は開いたときの形のまま。閉じた後は、1 列で開いたならその画面を離れるまで 1 列のまま（1 列の
 * 詳細はどの形でも成り立ち、見ていた範囲が残る）、分割で開いたなら今の形（分割は縦の形では狭すぎる）
 */
export function splitFormOf(
  form: FormFactor | null,
  hold: SplitHold | null,
  href: string,
): FormFactor | null {
  if (!hold || hold.href !== href) return form;
  return hold.open || !isSplitForm(hold.form) ? hold.form : form;
}

export type HoldEvent =
  /** 全画面を開いた（form = 端末の今の形） */
  | { readonly type: 'open'; readonly form: FormFactor | null; readonly href: string }
  /** 全画面を閉じた（画面が外れたときも） */
  | { readonly type: 'close'; readonly form: FormFactor | null }
  /** 端末の形か画面が替わった */
  | { readonly type: 'screen'; readonly form: FormFactor | null; readonly href: string };

/**
 * 覚える形の移り。開いたときに覚えるのは端末の形ではなく、いま描いている形（splitFormOf の結果）: 回したまま閉じた 1 列の詳細で
 * もう一度開いても、分割に作り替えない（#447 レビュー B1）
 */
export function nextHold(hold: SplitHold | null, e: HoldEvent): SplitHold | null {
  if (e.type === 'open')
    return { form: splitFormOf(e.form, hold, e.href), href: e.href, open: true };
  if (hold === null) return null;
  // 分割で開いた・回さずに閉じた（開いたときの形に戻した）なら、閉じた後は今の形（覚えておくものが無い）
  if (e.type === 'close')
    return isSplitForm(hold.form) || hold.form === e.form ? null : { ...hold, open: false };
  if (hold.href !== e.href) return null;
  return !hold.open && hold.form === e.form ? null : hold;
}

/**
 * AI に聞くの文脈に写す画面（#135 レビュー B2）: 分割の `/trades` では右に出している取引の詳細（tradeId・取引の詳細の先の計算・
 * ［この取引を振り返る］ が 1 列の詳細と同じに動く）。ほかは今の画面のまま
 */
export function contextRoute(route: Route, split: boolean, paneId: string | null): Route {
  if (split && route.name === 'trades' && paneId !== null) return { name: 'trade', id: paneId };
  return route;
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

// ---------------------------------------------------------------------------------------------------------------------------
// 設定の分割（#353。設計書 9.2 の設定の行・C103・ui-guidelines 9.5・9.7 の 7）: 広いの形だけ（横は高さ 400px 前後で、口座の編集の
// シートと右の列が窮屈なので 1 列のまま）。左 = 設定の根の一覧、右 = 選んだ項目の画面。取引の分割と同じ規則:
// - 分割にするのは `/settings` と、積み重ねの 1 つ前が `/settings` の項目の画面だけ（入る前の計算の ［口座の資金を設定する］・
//   説明のシートの ［用語集で見る］ など、ほかの画面から進んだ項目の画面は 1 列の次の画面）
// - `/settings` の右は一覧の先頭の項目（口座。URL は変えない）
// - 用語集は右に出さない（長い文書でページの中のリンクの履歴を持つ。1 列の次の画面のまま）
// - 行を押す: `/settings` からは積み、項目の画面からは置き換える。動きなし・窓のスクロールなし・フォーカスは右の見出し

/** 設定の分割の右に出せる項目の画面 */
const SETTINGS_PANES = [
  'settingsAccounts',
  'settingsInstruments',
  'settingsEmotions',
  'settingsChart',
  'settingsAiUsage',
  'settingsExport',
] as const;

export type SettingsPane = (typeof SETTINGS_PANES)[number];

/** 項目の画面か（設定の根の行から開く画面） */
export function isSettingsPane(route: Route): route is { readonly name: SettingsPane } {
  return (SETTINGS_PANES as readonly string[]).includes(route.name);
}

/** `/settings` の右（一覧の先頭の項目） */
export const SETTINGS_FIRST_PANE: SettingsPane = 'settingsAccounts';

/** 設定の分割で描く右の項目（無ければ null = 1 列） */
export function settingsSplitOf(
  form: FormFactor | null | undefined,
  route: Route,
  stack: readonly string[] = [],
): { readonly pane: SettingsPane } | null {
  if (form !== 'wide') return null;
  if (route.name === 'settings') return { pane: SETTINGS_FIRST_PANE };
  if (!isSettingsPane(route)) return null;
  return stack.at(-2) === '/settings' ? { pane: route.name } : null;
}

/** 行き先のパスが右に出す項目の画面か（設定の根の行の置き換えの判定。用語集は積む） */
export function isSettingsPaneHref(href: string): boolean {
  const r = parseRoute(href, { dev: false });
  return r !== null && isSettingsPane(r);
}

/** 設定の分割で行を押したときの履歴の書き方（根からは積む・項目の画面からは置き換える） */
export function settingsRowNav(route: Route): SplitRowNav {
  return isSettingsPane(route) ? 'replace' : 'push';
}

/**
 * 画面の移りが設定の分割の中の右だけの替わりか（前後とも設定の分割）。積み重ねで決める（説明のシートから用語集へ進んだ・
 * 入る前の計算から口座へ進んだなどは 1 列の画面の移り）。stack が分からない（undefined）なら替わりとみなさない
 */
export function isSettingsPaneChange(
  form: FormFactor | null | undefined,
  from: Route,
  to: Route,
  fromStack: readonly string[] | undefined,
  toStack: readonly string[] | undefined,
): boolean {
  if (fromStack === undefined || toStack === undefined) return false;
  return (
    settingsSplitOf(form, from, fromStack) !== null && settingsSplitOf(form, to, toStack) !== null
  );
}
