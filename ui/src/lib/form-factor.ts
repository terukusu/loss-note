// 画面の形（#134。docs/ui-guidelines.md 9.5・A4・ADR-0021 の決定 5）。純関数だけ（DOM に触れない）。糊は form-factor-watch.ts。
//
// 形は 3 つで、キーボードを除いた窓の幅と高さだけで決める（指かマウスか = pointer は使わない）:
// - 横（landscape）: 高さ 500 未満 かつ 幅 600 以上（スマホの横向き。縦 400px 前後に上下の帯は置けない）
// - 広い（wide）: 幅 1024 以上 かつ 高さ 500 以上（タブレットの横・PC）
// - 縦（compact）: どちらでもない（スマホの縦・タブレットの縦・折りたたみの外の画面）
// ナビの段: 縦 = 下のタブ（tabs）、横 = 左のレール（rail）、広い = 幅 1280 未満はレール・以上はラベルつきのサイドバー（sidebar）。
//
// キーボードの開閉で高さだけが変わった間（幅が同じで、キーボードの印があるか文字の欄にフォーカスがある）は前の形を保つ
// （Android の Chrome は interactive-widget=resizes-content で窓そのものが縮む。形が替わると入力中の欄の並びが動く）。
// 向き・幅が変わったときは入力中でもすぐ決め直す（決め直さないと前の形の並びが新しい幅に残り、横スクロールが出る。P7）。

export type FormFactor = 'compact' | 'landscape' | 'wide';
export type NavKind = 'tabs' | 'rail' | 'sidebar';

/** 横の形の高さの上限（未満）・幅の下限（以上） */
export const LANDSCAPE_MAX_HEIGHT = 500;
export const LANDSCAPE_MIN_WIDTH = 600;
/** 広い形の幅の下限（以上。高さは LANDSCAPE_MAX_HEIGHT 以上） */
export const WIDE_MIN_WIDTH = 1024;
/** 広い形でラベルつきのサイドバーになる幅（以上） */
export const SIDEBAR_MIN_WIDTH = 1280;

export interface ViewSize {
  readonly width: number;
  readonly height: number;
}

/** 窓の大きさ → 形（R1） */
export function formOf(size: ViewSize): FormFactor {
  if (size.height < LANDSCAPE_MAX_HEIGHT && size.width >= LANDSCAPE_MIN_WIDTH) return 'landscape';
  if (size.width >= WIDE_MIN_WIDTH && size.height >= LANDSCAPE_MAX_HEIGHT) return 'wide';
  return 'compact';
}

/** 形と窓の幅 → ナビの段（R2） */
export function navOf(form: FormFactor, width: number): NavKind {
  if (form === 'compact') return 'tabs';
  if (form === 'landscape') return 'rail';
  return width >= SIDEBAR_MIN_WIDTH ? 'sidebar' : 'rail';
}

export interface FormState {
  readonly form: FormFactor;
  readonly nav: NavKind;
  /** 形を決めた窓の大きさ（止めている間は止める前の大きさ） */
  readonly size: ViewSize;
}

export interface FormSample extends ViewSize {
  /** キーボードの印（<html data-keyboard>）があるか、文字の欄にフォーカスがあるか */
  readonly typing: boolean;
  /** 向きが変わった知らせ（orientationchange・screen.orientation の change）から来たか */
  readonly rotated?: boolean;
}

/** 大きさから決めた形 */
export function formStateOf(size: ViewSize): FormState {
  const form = formOf(size);
  return { form, nav: navOf(form, size.width), size: { width: size.width, height: size.height } };
}

/**
 * 次の形（R3）。前があり、向きが変わったのでなく、幅が同じで、入力中なら前のまま（高さだけの変化 = キーボードの開閉とみなす）。
 * それ以外は今の大きさで決め直す
 */
export function nextFormState(prev: FormState | null, sample: FormSample): FormState {
  if (prev && !sample.rotated && sample.typing && sample.width === prev.size.width) return prev;
  return formStateOf(sample);
}

/** 属性が替わるか（同じなら書かない） */
export function sameForm(a: FormState | null, b: FormState): boolean {
  return a !== null && a.form === b.form && a.nav === b.nav;
}
