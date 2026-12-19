// 広い形のキーボードのショートカット（#353。docs/ui-guidelines.md 9.5「広い形のキーボード」・設計書 C103・WCAG 2.1.4）。
// 純関数だけ（DOM・history に触れない）。糊と一覧のシートは components/Shortcuts.tsx。
//
// - 効くのは広いの形だけ（縦・横は触る操作が主。キーを足さない）
// - 1 文字のキー（? N G→H/T/R/S J K E）は、文字の欄にフォーカスがある・日本語の変換中・シート（<dialog>）が開いている・
//   Ctrl / ⌘ / Alt を押している間は奪わない（読み上げ・入力の利用者の操作を先にする）。設定で切れる（端末に覚える）
// - ⌘ / Ctrl + Enter（記録する・保存）は文字の欄の中でも効く（変換中・シートが開いている間は効かない）。切っても残る（修飾キーつき）
// - G の後のキーは 1.5 秒まで（過ぎたら、または H / T / R / S 以外なら何もしない）
// - Esc はシートの側（Sheet.tsx）が閉じる。ここでは扱わない
import type { FormFactor } from './form-factor';
import type { Tab } from './routes';
import type { StorageLike } from './theme';

export type ShortcutAction =
  | { readonly kind: 'help' }
  | { readonly kind: 'record' }
  | { readonly kind: 'goPending' }
  | { readonly kind: 'tab'; readonly tab: Tab }
  | { readonly kind: 'next' }
  | { readonly kind: 'prev' }
  | { readonly kind: 'edit' }
  | { readonly kind: 'submit' };

/** keydown の中身（KeyboardEvent と同じ名前） */
export interface KeyInput {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly isComposing: boolean;
  readonly keyCode: number;
  /** 押しっぱなしの繰り返し（行を飛ばし続けない） */
  readonly repeat?: boolean;
}

/** 押した時点の状態 */
export interface KeyContext {
  readonly form: FormFactor | null | undefined;
  /** 文字の欄（input・textarea・select・contenteditable）にフォーカスがある */
  readonly editable: boolean;
  /** シート（<dialog>）が開いている */
  readonly dialogOpen: boolean;
  /** 1 文字のキーを使う（設定。既定は使う） */
  readonly singleKeys: boolean;
  /** G を押した時刻（無ければ null） */
  readonly goAt: number | null;
  readonly now: number;
}

/** G の後のキーを待つ時間 */
export const GO_WAIT_MS = 1500;

const GO_KEYS: Readonly<Record<string, Tab>> = {
  h: 'home',
  t: 'trades',
  r: 'review',
  s: 'settings',
};

/** 日本語の変換中か（keyboard.ts の isImeKey と同じ） */
function composing(k: KeyInput): boolean {
  return k.isComposing || k.keyCode === 229;
}

/** キー → 操作（無ければ null = 何もしない・ブラウザに任せる） */
export function shortcutOf(k: KeyInput, c: KeyContext): ShortcutAction | null {
  if (c.form !== 'wide' || composing(k) || k.repeat === true) return null;
  // ⌘ / Ctrl + Enter: 欄の中でも効く（シートが開いている間は、シートの中の操作を先にする）
  if (k.key === 'Enter' && (k.ctrlKey || k.metaKey) && !k.altKey)
    return c.dialogOpen ? null : { kind: 'submit' };
  if (k.ctrlKey || k.metaKey || k.altKey) return null;
  if (c.editable || c.dialogOpen || !c.singleKeys) return null;
  const key = k.key.length === 1 ? k.key.toLowerCase() : k.key;
  if (c.goAt !== null) {
    // G の後: 1.5 秒の内の H / T / R / S だけ。ほかのキーは G を取り消して何もしない
    const tab = GO_KEYS[key];
    return c.now - c.goAt <= GO_WAIT_MS && tab !== undefined ? { kind: 'tab', tab } : null;
  }
  switch (key) {
    case '?':
      return { kind: 'help' };
    case 'n':
      return { kind: 'record' };
    case 'g':
      return { kind: 'goPending' };
    case 'j':
      return { kind: 'next' };
    case 'k':
      return { kind: 'prev' };
    case 'e':
      return { kind: 'edit' };
    default:
      return null;
  }
}

/**
 * G を押した時刻の次の値（糊の状態。#353 レビュー N2）: G を押した = 今、修飾キーだけ（Shift・Ctrl・⌘・Alt の単独）・修飾キーつき
 * = そのまま、それ以外のキー = 取り消し（当たっても外れても 1 回で使い切る）
 */
export function nextGoAt(
  goAt: number | null,
  k: Pick<KeyInput, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>,
  action: ShortcutAction | null,
  now: number,
): number | null {
  if (action?.kind === 'goPending') return now;
  if (goAt === null) return null;
  if (['Shift', 'Control', 'Meta', 'Alt'].includes(k.key) || k.ctrlKey || k.metaKey || k.altKey)
    return goAt;
  return null;
}

/** 文字の欄か（input は文字を打つ種類だけ。ボタン・チェックボックス・ラジオは欄ではない） */
export function isEditableTarget(
  tag: string,
  type: string | null,
  contentEditable: boolean,
): boolean {
  if (contentEditable) return true;
  const t = tag.toLowerCase();
  if (t === 'textarea' || t === 'select') return true;
  if (t !== 'input') return false;
  return ![
    'button',
    'submit',
    'reset',
    'checkbox',
    'radio',
    'range',
    'color',
    'file',
    'image',
  ].includes((type ?? 'text').toLowerCase());
}

/** 一覧のシートに出す行（キー・何をするか）。シートと使い方の文書が同じ表を使う */
export interface ShortcutRow {
  readonly keys: readonly string[];
  readonly text: string;
  /** 1 文字のキーか（切ったら効かない） */
  readonly single: boolean;
}

export const SHORTCUT_ROWS: readonly ShortcutRow[] = [
  { keys: ['N'], text: '記録する', single: true },
  { keys: ['G', 'H'], text: 'ホーム', single: true },
  { keys: ['G', 'T'], text: '取引', single: true },
  { keys: ['G', 'R'], text: '振り返り', single: true },
  { keys: ['G', 'S'], text: '設定', single: true },
  { keys: ['J'], text: '取引の一覧の次の取引', single: true },
  { keys: ['K'], text: '取引の一覧の前の取引', single: true },
  { keys: ['E'], text: '取引の詳細を編集', single: true },
  { keys: ['⌘ / Ctrl', 'Enter'], text: '記録する・保存', single: false },
  { keys: ['Esc'], text: 'シートを閉じる', single: false },
  { keys: ['?'], text: 'この一覧', single: true },
];

export const SHORTCUT_TEXT = {
  title: 'キーボードのショートカット',
  lead: '広い画面で使えます。文字の欄に入力している間は、1 文字のキーは入力になります。',
  toggle: '1 文字のキー',
  on: '使う',
  off: '使わない',
  /** 設定の行の添え */
  metaOn: 'オン',
  metaOff: 'オフ',
} as const;

/** 1 文字のキーを使うかを覚える鍵（端末の好み。ログアウトでは消さない = テーマと同じ） */
export const SINGLE_KEYS_KEY = 'loss-note.shortcutKeys';

/** 覚えた設定（無い・読めない = 使う） */
export function readSingleKeys(storage: StorageLike | null | undefined): boolean {
  try {
    return storage?.getItem(SINGLE_KEYS_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** 保存できたら true。例外は握って false（その場だけ効かせる） */
export function writeSingleKeys(storage: StorageLike | null | undefined, on: boolean): boolean {
  if (!storage) return false;
  try {
    storage.setItem(SINGLE_KEYS_KEY, on ? 'on' : 'off');
    return true;
  } catch {
    return false;
  }
}

/** 操作が押す要素の ID（殻のナビ・記録する / 編集の ［記録する］ / ［保存］・詳細の ［編集］） */
export const SHORTCUT_TARGET = {
  record: 'appnav-record',
  tab: (tab: Tab) => `appnav-${tab}`,
  submit: ['record-submit', 'edit-submit', 'answer-submit', 'import-submit'],
  edit: 'detail-edit',
} as const;

/**
 * J / K で次に出す行（行の並びの中の今の行 = 分割の右に出している行の位置 → 押す行の位置。無ければ null）。今の行が無い
 * （分割でない・一覧の外）なら何もしない。端では止まる（回り込まない）
 */
export function stepRow(count: number, current: number, dir: 'next' | 'prev'): number | null {
  if (current < 0 || current >= count) return null;
  const to = dir === 'next' ? current + 1 : current - 1;
  return to >= 0 && to < count ? to : null;
}
