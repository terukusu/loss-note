// 画面の形の糊（#134。docs/ui-guidelines.md 9.5）。規則は form-factor.ts の純関数。
// - 描く前に main.tsx が 1 回入れ、<html data-form="compact|landscape|wide"> と data-nav="tabs|rail|sidebar" を書く
//   （テーマと同じく描く前。CSS は形とナビの段を窓の幅のメディアクエリでなく、この 2 つの属性で切り替える）
// - 窓の resize・orientationchange・screen.orientation の change を聞き、rAF で 1 フレーム 1 回にまとめて決め直す
// - キーボードの開閉で高さだけが変わった間（幅が同じで、キーボードの印か文字の欄のフォーカスがある）は形を替えない。
//   フォーカスが外れたら、キーボードが下がり終わる頃に今の大きさで決め直す（PC で入力中に窓の高さだけを変えた後も追いつく）
// - 属性は替わったときだけ書く（同じ値を書き直してスタイルを計算し直させない）
import {
  type FormFactor,
  type FormState,
  formStateOf,
  type NavKind,
  nextFormState,
  sameForm,
} from './form-factor';
import { isTextEntry } from './keyboard';

/** フォーカスが外れてから決め直すまで（ms。キーボードが下がりきって窓が戻る頃） */
export const BLUR_SETTLE_MS = 600;

interface AttrRoot {
  setAttribute(name: string, value: string): void;
}

/** 形とナビの段を属性に書く */
export function applyForm(root: AttrRoot, state: { form: FormFactor; nav: NavKind }): void {
  root.setAttribute('data-form', state.form);
  root.setAttribute('data-nav', state.nav);
}

/** ピンチの拡大とみなす visualViewport の倍率の差 */
const PINCH_EPSILON = 0.01;

/**
 * 窓の大きさ（CSS の px）。ふだんはメディアクエリと同じ innerWidth / innerHeight（縦のスクロールバーを含む。ページの拡大では
 * 小さくなる）。ピンチで拡大している間は、iOS の Safari の innerWidth / innerHeight が見えている範囲に縮むので、レイアウトの
 * viewport（documentElement の clientWidth / clientHeight。ピンチで変わらない）を使う（拡大しただけで形を替えない。#134 レビュー S1）
 */
function sizeOf(win: Window) {
  const scale = win.visualViewport?.scale ?? 1;
  if (Math.abs(scale - 1) > PINCH_EPSILON) {
    const d = win.document.documentElement;
    return { width: d.clientWidth, height: d.clientHeight };
  }
  return { width: win.innerWidth, height: win.innerHeight };
}

export function installFormFactor(win: Window): () => void {
  const doc = win.document;
  const root = doc.documentElement;
  let state: FormState = formStateOf(sizeOf(win));
  applyForm(root, state);
  let frame: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /**
   * 向きが変わった知らせを受けた（次の 1 回の run で使い、必ず下ろす。#134 レビュー B1: 大きさの変わらない 180° の回転・resize が
   * 知らせより先に届いた回転で印が残り、後のキーボードの開閉で形を替えないように）。知らせが resize より先に届いたときは、この
   * run では前の大きさのまま決め直し、続く resize は幅が変わるので nextFormState が入力中でも決め直す
   */
  let rotated = false;

  const typing = (): boolean => {
    if (root.hasAttribute('data-keyboard')) return true;
    const a = doc.activeElement as HTMLElement | null;
    if (!a || typeof a.getAttribute !== 'function') return false;
    return isTextEntry(a.tagName, a.getAttribute('type'), a.isContentEditable === true);
  };

  const run = () => {
    frame = undefined;
    const size = sizeOf(win);
    const next = nextFormState(state, { ...size, typing: typing(), rotated });
    rotated = false;
    if (!sameForm(state, next)) applyForm(root, next);
    state = next;
  };
  const schedule = () => {
    if (frame === undefined) frame = win.requestAnimationFrame(run);
  };
  const onRotate = () => {
    rotated = true;
    schedule();
  };
  const onBlur = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      schedule();
    }, BLUR_SETTLE_MS);
  };

  win.addEventListener('resize', schedule);
  win.addEventListener('orientationchange', onRotate);
  const orientation = win.screen?.orientation;
  orientation?.addEventListener?.('change', onRotate);
  doc.addEventListener('focusout', onBlur);
  return () => {
    win.removeEventListener('resize', schedule);
    win.removeEventListener('orientationchange', onRotate);
    orientation?.removeEventListener?.('change', onRotate);
    doc.removeEventListener('focusout', onBlur);
    if (frame !== undefined) win.cancelAnimationFrame(frame);
    if (timer !== undefined) clearTimeout(timer);
  };
}

/** 今の形（<html data-form>。無い・知らない値は null = 縦として扱う） */
export function readForm(root: { getAttribute(name: string): string | null }): FormFactor | null {
  const v = root.getAttribute('data-form');
  return v === 'compact' || v === 'landscape' || v === 'wide' ? v : null;
}

/**
 * 形の属性が替わったら知らせる（取引のタブの分割など、殻が DOM を替える所が使う。#135）。属性は installFormFactor が書く。
 * MutationObserver の無い所（テスト）では何もしない。止める関数を返す
 */
export function watchForm(root: HTMLElement, fn: (form: FormFactor | null) => void): () => void {
  if (typeof MutationObserver === 'undefined') return () => {};
  let last = readForm(root);
  const mo = new MutationObserver(() => {
    const next = readForm(root);
    if (next === last) return;
    last = next;
    fn(next);
  });
  mo.observe(root, { attributes: true, attributeFilter: ['data-form'] });
  return () => mo.disconnect();
}
