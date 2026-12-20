// 文字・日時の入力欄（Issue #13 契約 R-4）。NumberField と同じ見た目・誤りの出し方（文言 + aria-invalid + aria-describedby）。
// 打った文字列をそのまま親へ返す（解釈・検査は純関数）。文字 16px 以上・高さ 44px 以上。
// 空の欄は文字を薄くする（日時の欄の「yyyy/mm/dd --:--」が入れた値に見えないように。#58 デザインレビュー 3）
import { isCommandEnter, isEnterCommit } from '../lib/keyboard';
import { FieldLabelText } from './FieldLabelText';

export interface TextFieldProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onInput: (raw: string) => void;
  readonly type?: 'text' | 'datetime-local' | 'date';
  /** 候補（<datalist> の ID） */
  readonly list?: string;
  readonly maxLength?: number;
  readonly hint?: string;
  readonly error?: string;
  /** 欄の印（明細の読み取りの「読み取り」「直した」など。#15）。ラベルの横に文字で出し、読み上げの説明に入れる */
  readonly mark?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  /** スマホのキーボード（限月は数字。#117 のデザインレビュー N4）。省けば文字 */
  readonly inputMode?: 'text' | 'numeric';
  /** スマホのキーボードを大文字で始める（通貨の 3 文字。#390 のデザインレビュー 5）。省けばブラウザの既定 */
  readonly autoCapitalize?: 'characters';
  /** スマホのキーボードの決定キーの表示（LC = 次へ・一言 = 完了。#172） */
  readonly enterKeyHint?: 'next' | 'done';
  /** 決定キー（変換の確定を除く）。渡したときだけ既定の動き（フォームの送信）を止めて呼ぶ（#172） */
  readonly onEnter?: (input: HTMLInputElement) => void;
}

export function TextField(p: TextFieldProps) {
  const hintId = `${p.id}-hint`;
  const errorId = `${p.id}-error`;
  const markId = `${p.id}-mark`;
  const describedBy = [p.mark ? markId : '', p.hint ? hintId : '', p.error ? errorId : '']
    .filter(Boolean)
    .join(' ');
  return (
    <div class={p.error ? 'field field--error' : 'field'}>
      {/* 名前の段は印の有無にかかわらず同じ形（#210。NumberField と同じ直し方）。形を替えると Preact が後ろの input を
          作り直し、打っている間に印が出入りするとフォーカスが外れる */}
      <div class="field__head">
        <label class="field__label" for={p.id}>
          <FieldLabelText text={p.label} />
        </label>
        {p.mark ? (
          <span id={markId} class="field__mark">
            {p.mark}
          </span>
        ) : null}
      </div>
      <div class="numfield textfield">
        <input
          id={p.id}
          class={
            p.value === ''
              ? 'numfield__input textfield__input textfield__input--empty'
              : 'numfield__input textfield__input'
          }
          type={p.type ?? 'text'}
          autoComplete="off"
          spellcheck={false}
          list={p.list}
          maxLength={p.maxLength}
          value={p.value}
          placeholder={p.placeholder}
          disabled={p.disabled}
          {...(p.inputMode ? { inputMode: p.inputMode } : {})}
          {...(p.autoCapitalize ? { autoCapitalize: p.autoCapitalize } : {})}
          aria-invalid={p.error ? 'true' : undefined}
          aria-describedby={describedBy || undefined}
          onInput={(e) => p.onInput(e.currentTarget.value)}
          enterKeyHint={p.enterKeyHint}
          onKeyDown={
            p.onEnter
              ? (e) => {
                  if (!isEnterCommit(e.key, e.isComposing, e.keyCode)) return;
                  // ⌘ / Ctrl + Enter は欄の決定キーにしない（殻の近道の記録する・保存へ素通し。#353）
                  if (isCommandEnter(e.key, e.ctrlKey, e.metaKey)) return;
                  e.preventDefault();
                  p.onEnter?.(e.currentTarget);
                }
              : undefined
          }
        />
      </div>
      {p.hint ? (
        <p id={hintId} class="field__hint">
          {p.hint}
        </p>
      ) : null}
      {p.error ? (
        <p id={errorId} class="field__error">
          {p.error}
        </p>
      ) : null}
    </div>
  );
}

export interface TextAreaFieldProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onInput: (raw: string) => void;
  readonly rows?: number;
  readonly hint?: string;
  readonly error?: string;
  /** 欄の右下の文字数（「12 / 1,000」）。読み上げは説明に入れない（打つたびに読まない） */
  readonly count?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
}

/**
 * 複数行の文字の欄（気づきの内容。#86）。TextField と同じ見た目・誤りの出し方。決定キーは改行（送らない）
 */
export function TextAreaField(p: TextAreaFieldProps) {
  const hintId = `${p.id}-hint`;
  const errorId = `${p.id}-error`;
  const describedBy = [p.hint ? hintId : '', p.error ? errorId : ''].filter(Boolean).join(' ');
  return (
    <div class={p.error ? 'field field--error' : 'field'}>
      <div class="field__head">
        <label class="field__label" for={p.id}>
          <FieldLabelText text={p.label} />
        </label>
        {p.count ? (
          <span class="field__count" aria-hidden="true">
            {p.count}
          </span>
        ) : null}
      </div>
      <div class="numfield textfield textfield--area">
        <textarea
          id={p.id}
          class="numfield__input textfield__input textfield__area"
          rows={p.rows ?? 5}
          autoComplete="off"
          value={p.value}
          placeholder={p.placeholder}
          disabled={p.disabled}
          aria-invalid={p.error ? 'true' : undefined}
          aria-describedby={describedBy || undefined}
          onInput={(e) => p.onInput(e.currentTarget.value)}
        />
      </div>
      {p.hint ? (
        <p id={hintId} class="field__hint">
          {p.hint}
        </p>
      ) : null}
      {p.error ? (
        <p id={errorId} class="field__error">
          {p.error}
        </p>
      ) : null}
    </div>
  );
}
