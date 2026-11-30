// 広い形のキーボードのショートカット（#353。ui-guidelines 9.5・設計書 C103）: 殻に 1 つの ShortcutsHost が keydown を聞き
// （キーの判定は lib/shortcuts.ts の純関数）、操作は殻・画面にある同じボタンを押す（行き先・記録・保存・編集の経路を 2 本にしない）。
// `?` と設定の行（広いだけ）で一覧のシート（題「キーボードのショートカット」）を開き、シートの中で 1 文字のキーを切れる
// （端末に覚える。WCAG 2.1.4）。ShortcutsView・ShortcutsSheetBody は hook を持たない
import type { ComponentChildren } from 'preact';
import { createContext } from 'preact';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { FormContext } from '../lib/form-context';
import {
  isEditableTarget,
  readSingleKeys,
  SHORTCUT_ROWS,
  SHORTCUT_TARGET,
  SHORTCUT_TEXT,
  type ShortcutAction,
  shortcutOf,
  stepRow,
  writeSingleKeys,
} from '../lib/shortcuts';
import type { StorageLike } from '../lib/theme';
import '../styles/shortcuts.css';
import { RowLink } from './Button';
import { Segment } from './Segment';
import { Sheet } from './Sheet';

export const SHORTCUTS_SHEET_ID = 'shortcuts-sheet';

interface ShortcutsValue {
  readonly singleKeys: boolean;
  readonly open: () => void;
}

const ShortcutsContext = createContext<ShortcutsValue | null>(null);

/** 文字の欄にフォーカスがあるか */
function editableFocus(): boolean {
  const a = document.activeElement;
  if (!(a instanceof HTMLElement)) return false;
  return isEditableTarget(a.tagName, a.getAttribute('type'), a.isContentEditable);
}

/** 操作を同じボタンを押して行う。押せたら true */
function perform(a: ShortcutAction): boolean {
  const click = (el: Element | null | undefined) => {
    if (!(el instanceof HTMLElement)) return false;
    el.click();
    return true;
  };
  switch (a.kind) {
    case 'record':
      return click(document.getElementById(SHORTCUT_TARGET.record));
    case 'tab':
      return click(document.getElementById(SHORTCUT_TARGET.tab(a.tab)));
    case 'submit':
      return click(
        SHORTCUT_TARGET.submit.map((id) => document.getElementById(id)).find((el) => el !== null),
      );
    case 'edit':
      return click(document.getElementById(SHORTCUT_TARGET.edit));
    case 'next':
    case 'prev': {
      // 分割の左の一覧の行（右に出している行 = aria-current）。分割でなければ今の行が無いので何もしない
      const rows = Array.from(document.querySelectorAll<HTMLElement>('main a.traderow'));
      const to = stepRow(
        rows.length,
        rows.findIndex((r) => r.getAttribute('aria-current') === 'true'),
        a.kind,
      );
      if (to === null) return false;
      rows[to]?.scrollIntoView?.({ block: 'nearest' });
      return click(rows[to]);
    }
    default:
      return false;
  }
}

export function ShortcutsHost({
  storage,
  children,
}: {
  readonly storage: StorageLike | null;
  readonly children: ComponentChildren;
}) {
  const form = useContext(FormContext);
  const [singleKeys, setSingleKeys] = useState(() => readSingleKeys(storage));
  const [open, setOpen] = useState(false);
  const goAt = useRef<number | null>(null);
  const now = useRef({ form, singleKeys });
  now.current = { form, singleKeys };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const action = shortcutOf(e, {
        form: now.current.form,
        editable: editableFocus(),
        dialogOpen: document.querySelector('dialog[open]') !== null,
        singleKeys: now.current.singleKeys,
        goAt: goAt.current,
        now: Date.now(),
      });
      // G の後のキーは 1 回で使い切る（当たらなくても取り消す）
      if (goAt.current !== null && !(e.ctrlKey || e.metaKey || e.altKey) && e.key !== 'Shift')
        goAt.current = null;
      if (action === null) return;
      if (action.kind === 'goPending') {
        goAt.current = Date.now();
        e.preventDefault();
        return;
      }
      if (action.kind === 'help') {
        e.preventDefault();
        setOpen(true);
        return;
      }
      if (perform(action)) e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const value = useMemo<ShortcutsValue>(
    () => ({ singleKeys, open: () => setOpen(true) }),
    [singleKeys],
  );
  return (
    <ShortcutsContext.Provider value={value}>
      {children}
      <Sheet
        id={SHORTCUTS_SHEET_ID}
        open={open}
        kind="form"
        title={SHORTCUT_TEXT.title}
        onDismiss={() => setOpen(false)}
      >
        {open ? (
          <ShortcutsSheetBody
            singleKeys={singleKeys}
            onSingleKeys={(on) => {
              setSingleKeys(on);
              writeSingleKeys(storage, on);
            }}
          />
        ) : null}
      </Sheet>
    </ShortcutsContext.Provider>
  );
}

/** 一覧のシートの中身（hook を持たない） */
export function ShortcutsSheetBody({
  singleKeys,
  onSingleKeys,
}: {
  readonly singleKeys: boolean;
  readonly onSingleKeys: (on: boolean) => void;
}) {
  return (
    <div class="shortcuts">
      <p class="shortcuts__lead">{SHORTCUT_TEXT.lead}</p>
      <Segment
        label={SHORTCUT_TEXT.toggle}
        value={singleKeys ? 'on' : 'off'}
        onChange={(v) => onSingleKeys(v === 'on')}
        options={[
          { value: 'on', label: SHORTCUT_TEXT.on },
          { value: 'off', label: SHORTCUT_TEXT.off },
        ]}
      />
      <dl class="shortcuts__list">
        {SHORTCUT_ROWS.map((r) => (
          <div
            key={r.text}
            class={
              r.single && !singleKeys ? 'shortcuts__row shortcuts__row--off' : 'shortcuts__row'
            }
          >
            <dt class="shortcuts__keys">
              {r.keys.map((k, i) => (
                <span key={k}>
                  {i > 0 ? (
                    <span class="shortcuts__then">{r.keys[0] === 'G' ? 'の後に' : '+'}</span>
                  ) : null}
                  <kbd>{k}</kbd>
                </span>
              ))}
            </dt>
            <dd class="shortcuts__text">{r.text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** 設定の「表示」の区切りの行（広い形だけ。押すと一覧のシート。添えは オン / オフ）。殻の外（テスト）では出さない */
export function ShortcutsRow() {
  const form = useContext(FormContext);
  const ctx = useContext(ShortcutsContext);
  if (form !== 'wide' || ctx === null) return null;
  return <ShortcutsRowView singleKeys={ctx.singleKeys} onOpen={ctx.open} />;
}

export function ShortcutsRowView({
  singleKeys,
  onOpen,
}: {
  readonly singleKeys: boolean;
  readonly onOpen: () => void;
}) {
  return (
    <div class="setlist setshortcuts">
      <RowLink
        id="settings-shortcuts"
        onClick={onOpen}
        meta={singleKeys ? SHORTCUT_TEXT.metaOn : SHORTCUT_TEXT.metaOff}
      >
        {SHORTCUT_TEXT.title}
      </RowLink>
    </div>
  );
}
