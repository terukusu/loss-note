// 広い形のキーボードのショートカット（#353。ui/src/lib/shortcuts.ts）。例は Issue #353 の例の表 11〜17
import { describe, expect, it } from 'vitest';
import type { FormFactor } from '../../ui/src/lib/form-factor';
import { isCommandEnter } from '../../ui/src/lib/keyboard';
import {
  GO_WAIT_MS,
  isEditableTarget,
  type KeyContext,
  type KeyInput,
  nextGoAt,
  readSingleKeys,
  SHORTCUT_ROWS,
  SINGLE_KEYS_KEY,
  shortcutOf,
  stepRow,
  writeSingleKeys,
} from '../../ui/src/lib/shortcuts';
import { rng } from '../core/helpers/prng';

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  isComposing: false,
  keyCode: 0,
  ...extra,
});

const NOW = 1_000_000;
const ctx = (extra: Partial<KeyContext> = {}): KeyContext => ({
  form: 'wide',
  editable: false,
  dialogOpen: false,
  singleKeys: true,
  goAt: null,
  now: NOW,
  ...extra,
});

describe('shortcutOf（R5・R6）', () => {
  it('1 文字のキー: ? = 一覧・N = 記録する・G = 次のキーを待つ・J / K = 次 / 前・E = 編集（大文字も同じ）', () => {
    expect(shortcutOf(key('?'), ctx())).toEqual({ kind: 'help' });
    expect(shortcutOf(key('n'), ctx())).toEqual({ kind: 'record' });
    expect(shortcutOf(key('N'), ctx())).toEqual({ kind: 'record' });
    expect(shortcutOf(key('g'), ctx())).toEqual({ kind: 'goPending' });
    expect(shortcutOf(key('j'), ctx())).toEqual({ kind: 'next' });
    expect(shortcutOf(key('k'), ctx())).toEqual({ kind: 'prev' });
    expect(shortcutOf(key('e'), ctx())).toEqual({ kind: 'edit' });
    expect(shortcutOf(key('x'), ctx())).toBeNull();
    expect(shortcutOf(key('Enter'), ctx())).toBeNull();
  });

  it('例 11: G の後の H / T / R / S は各タブ（1.5 秒まで）', () => {
    const goThen = (k: string, ms: number) => shortcutOf(key(k), ctx({ goAt: NOW - ms }));
    expect(goThen('h', 100)).toEqual({ kind: 'tab', tab: 'home' });
    expect(goThen('t', 100)).toEqual({ kind: 'tab', tab: 'trades' });
    expect(goThen('r', 100)).toEqual({ kind: 'tab', tab: 'review' });
    expect(goThen('S', GO_WAIT_MS)).toEqual({ kind: 'tab', tab: 'settings' });
    expect(goThen('r', GO_WAIT_MS + 1)).toBeNull();
    // G の後のほかのキーは何もしない（N で記録する画面へ飛ばない）
    expect(goThen('n', 100)).toBeNull();
  });

  it('例 12: 文字の欄の中の 1 文字は欄の入力（奪わない）', () => {
    for (const k of ['n', '?', 'g', 'j', 'k', 'e'])
      expect(shortcutOf(key(k), ctx({ editable: true }))).toBeNull();
  });

  it('例 13: 変換中の Enter・⌘ + Enter は何もしない', () => {
    expect(shortcutOf(key('Enter', { isComposing: true }), ctx({ editable: true }))).toBeNull();
    expect(
      shortcutOf(key('Enter', { metaKey: true, isComposing: true }), ctx({ editable: true })),
    ).toBeNull();
    expect(shortcutOf(key('Enter', { ctrlKey: true, keyCode: 229 }), ctx())).toBeNull();
  });

  it('例 14: ⌘ / Ctrl + Enter は欄の中でも記録する・保存（シートが開いている間・Alt つきは何もしない）', () => {
    expect(shortcutOf(key('Enter', { metaKey: true }), ctx({ editable: true }))).toEqual({
      kind: 'submit',
    });
    expect(shortcutOf(key('Enter', { ctrlKey: true }), ctx())).toEqual({ kind: 'submit' });
    expect(shortcutOf(key('Enter', { ctrlKey: true }), ctx({ dialogOpen: true }))).toBeNull();
    expect(shortcutOf(key('Enter', { ctrlKey: true, altKey: true }), ctx())).toBeNull();
  });

  it('例 15: 1 文字のキーを切ると ? も N も何もしない（⌘ + Enter は残る）', () => {
    const off = ctx({ singleKeys: false });
    expect(shortcutOf(key('n'), off)).toBeNull();
    expect(shortcutOf(key('?'), off)).toBeNull();
    expect(shortcutOf(key('g'), off)).toBeNull();
    expect(shortcutOf(key('Enter', { metaKey: true }), off)).toEqual({ kind: 'submit' });
  });

  it('例 17: 縦・横・描く前は何もしない', () => {
    for (const form of ['compact', 'landscape', null, undefined] as const) {
      expect(shortcutOf(key('n'), ctx({ form }))).toBeNull();
      expect(shortcutOf(key('Enter', { metaKey: true }), ctx({ form }))).toBeNull();
    }
  });

  it('シートが開いている間・押しっぱなしの繰り返しは何もしない（Esc はシートの側）', () => {
    expect(shortcutOf(key('n'), ctx({ dialogOpen: true }))).toBeNull();
    expect(shortcutOf(key('j', { repeat: true }), ctx())).toBeNull();
    expect(shortcutOf(key('Escape'), ctx())).toBeNull();
  });

  it('性質: 修飾キー（Ctrl・⌘・Alt）・欄のフォーカス・変換中・シート・切った設定・縦 / 横のどれか 1 つでもあれば、1 文字のキーは何もしない', () => {
    const r = rng(353);
    const singles = ['?', 'n', 'N', 'g', 'j', 'k', 'e', 'h', 't', 'r', 's', 'a', '1'];
    const forms: (FormFactor | null)[] = ['compact', 'landscape', 'wide', null];
    for (let i = 0; i < 2000; i += 1) {
      const k = key(r.pick(singles), {
        ctrlKey: r.bool(0.15),
        metaKey: r.bool(0.15),
        altKey: r.bool(0.15),
        isComposing: r.bool(0.15),
        keyCode: r.bool(0.1) ? 229 : 0,
      });
      const c = ctx({
        form: r.pick(forms),
        editable: r.bool(0.2),
        dialogOpen: r.bool(0.2),
        singleKeys: r.bool(0.8),
        goAt: r.bool(0.3) ? NOW - r.int(0, 3000) : null,
      });
      const blocked =
        k.ctrlKey ||
        k.metaKey ||
        k.altKey ||
        k.isComposing ||
        k.keyCode === 229 ||
        c.editable ||
        c.dialogOpen ||
        !c.singleKeys ||
        c.form !== 'wide';
      if (blocked) expect(shortcutOf(k, c), JSON.stringify({ k, c })).toBeNull();
    }
  });
});

describe('isEditableTarget', () => {
  it('文字を打つ欄だけ（ボタン・チェック・ラジオは欄ではない）', () => {
    expect(isEditableTarget('INPUT', null, false)).toBe(true);
    expect(isEditableTarget('input', 'text', false)).toBe(true);
    expect(isEditableTarget('input', 'number', false)).toBe(true);
    expect(isEditableTarget('input', 'datetime-local', false)).toBe(true);
    expect(isEditableTarget('TEXTAREA', null, false)).toBe(true);
    expect(isEditableTarget('SELECT', null, false)).toBe(true);
    expect(isEditableTarget('DIV', null, true)).toBe(true);
    for (const t of ['radio', 'checkbox', 'button', 'submit'])
      expect(isEditableTarget('input', t, false), t).toBe(false);
    expect(isEditableTarget('A', null, false)).toBe(false);
    expect(isEditableTarget('BUTTON', null, false)).toBe(false);
  });
});

describe('stepRow（例 16）', () => {
  it('今の行から 1 つ次 / 前。端では止まる・今の行が無ければ何もしない', () => {
    expect(stepRow(5, 1, 'next')).toBe(2);
    expect(stepRow(5, 1, 'prev')).toBe(0);
    expect(stepRow(5, 4, 'next')).toBeNull();
    expect(stepRow(5, 0, 'prev')).toBeNull();
    expect(stepRow(5, -1, 'next')).toBeNull();
    expect(stepRow(0, 0, 'next')).toBeNull();
  });
});

describe('1 文字のキーの設定（端末に覚える。R6）', () => {
  const mem = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => {
        m.set(k, v);
      },
      m,
    };
  };
  it('既定は使う。切ったら off を覚え、読み直しても切ったまま。保存できない端末は既定のまま', () => {
    const s = mem();
    expect(readSingleKeys(s)).toBe(true);
    expect(writeSingleKeys(s, false)).toBe(true);
    expect(s.m.get(SINGLE_KEYS_KEY)).toBe('off');
    expect(readSingleKeys(s)).toBe(false);
    expect(writeSingleKeys(s, true)).toBe(true);
    expect(readSingleKeys(s)).toBe(true);
    expect(readSingleKeys(null)).toBe(true);
    expect(writeSingleKeys(null, false)).toBe(false);
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readSingleKeys(broken)).toBe(true);
    expect(writeSingleKeys(broken, false)).toBe(false);
  });
});

describe('一覧の行', () => {
  it('9.5 の表のキーを全部持ち、⌘ / Ctrl + Enter と Esc だけが 1 文字でない', () => {
    expect(SHORTCUT_ROWS.map((r) => r.keys.join(' '))).toEqual([
      'N',
      'G H',
      'G T',
      'G R',
      'G S',
      'J',
      'K',
      'E',
      '⌘ / Ctrl Enter',
      'Esc',
      '?',
    ]);
    expect(SHORTCUT_ROWS.filter((r) => !r.single).map((r) => r.keys[0])).toEqual([
      '⌘ / Ctrl',
      'Esc',
    ]);
  });
});

describe('nextGoAt（G の後の状態。レビュー N2）', () => {
  const k = (key: string, extra: Partial<KeyInput> = {}) => ({
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...extra,
  });
  it('G を押す = 今・Shift だけ / 修飾キーつき = そのまま・ほかのキー = 取り消し（当たっても外れても）', () => {
    expect(nextGoAt(null, k('g'), { kind: 'goPending' }, NOW)).toBe(NOW);
    expect(nextGoAt(NOW - 10, k('Shift'), null, NOW)).toBe(NOW - 10);
    expect(nextGoAt(NOW - 10, k('c', { metaKey: true }), null, NOW)).toBe(NOW - 10);
    expect(nextGoAt(NOW - 10, k('r'), { kind: 'tab', tab: 'review' }, NOW)).toBeNull();
    expect(nextGoAt(NOW - 10, k('x'), null, NOW)).toBeNull();
    expect(nextGoAt(null, k('x'), null, NOW)).toBeNull();
  });
});

describe('isCommandEnter（レビュー B1。欄の決定キーにしない）', () => {
  it('⌘ / Ctrl + Enter だけ', () => {
    expect(isCommandEnter('Enter', true, false)).toBe(true);
    expect(isCommandEnter('Enter', false, true)).toBe(true);
    expect(isCommandEnter('Enter', false, false)).toBe(false);
    expect(isCommandEnter('a', true, false)).toBe(false);
  });
});
