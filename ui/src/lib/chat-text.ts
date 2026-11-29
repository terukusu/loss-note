// AI の答えの文 → 段落・箇条書きと、行の中の強調・用語集のリンクの並び（#303）。純関数。画面（components/Chat.tsx）は
// テキストのノードと部品だけで組む（HTML として入れない・外へのリンクを作らない。CSP・P11）。
// 扱う記法は 3 つだけ: 箇条書き（行頭の `- ` `* ` `・` と `1. `）・強調（`**…**`。閉じていない `**` は文字のまま）・
// 用語集へのリンク（`[[id]]`・`[[id|見せる文字]]`。知らない ID は文字のまま = lib/glossary-text.ts の linkSegments）。
// 見出しの行（`#` で始まる）は印を外した強調の 1 行にする。それ以外の記号（表・コード・HTML のタグ）はそのままの文字。
// 空行で段落を分け、段落の中の改行は改行のまま
// 移した元: option-simulator（MIT・同じオーナー）の ui/view/aiText.ts の inlineOf（表・見出しの段は移さない）
import type { GlossaryId } from './glossary';
import { linkSegments } from './glossary-text';

export type Inline =
  | { readonly kind: 'text'; readonly text: string; readonly bold: boolean }
  | {
      readonly kind: 'link';
      readonly id: GlossaryId;
      readonly text: string;
      readonly bold: boolean;
    };

export type TextBlock =
  /** 段落（行ごとの並び。行の間は改行） */
  | { readonly kind: 'p'; readonly lines: readonly (readonly Inline[])[] }
  | { readonly kind: 'ul' | 'ol'; readonly items: readonly (readonly Inline[])[] };

/** `**太字**` を分け、それぞれの中の用語集のリンクを分ける */
export function inlineOf(text: string, bold = false): Inline[] {
  const out: Inline[] = [];
  const push = (t: string, b: boolean) => {
    for (const s of linkSegments(t)) {
      if (s.text === '') continue;
      out.push(
        s.kind === 'link'
          ? { kind: 'link', id: s.id, text: s.text, bold: b }
          : { kind: 'text', text: s.text, bold: b },
      );
    }
  };
  let rest = text;
  for (;;) {
    const a = rest.indexOf('**');
    const b = a < 0 ? -1 : rest.indexOf('**', a + 2);
    if (a < 0 || b < 0) {
      if (rest !== '') push(rest, bold);
      return out;
    }
    if (a > 0) push(rest.slice(0, a), bold);
    if (b > a + 2) push(rest.slice(a + 2, b), true);
    rest = rest.slice(b + 2);
  }
}

const UL = /^\s*(?:[-*]|・)\s+(.*)$/;
const OL = /^\s*\d{1,3}[.．)）]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;

/** 答えの文 → 段落と箇条書きの並び */
export function chatBlocks(text: string): TextBlock[] {
  const out: TextBlock[] = [];
  let para: Inline[][] = [];
  let list: { kind: 'ul' | 'ol'; items: Inline[][] } | null = null;
  const flushPara = () => {
    if (para.length > 0) out.push({ kind: 'p', lines: para });
    para = [];
  };
  const flushList = () => {
    if (list) out.push(list);
    list = null;
  };
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (line.trim() === '') {
      flushPara();
      flushList();
      continue;
    }
    const ul = UL.exec(line);
    const ol = ul ? null : OL.exec(line);
    if (ul || ol) {
      const kind = ul ? 'ul' : 'ol';
      flushPara();
      if (list && list.kind !== kind) flushList();
      if (!list) list = { kind, items: [] };
      list.items.push(inlineOf((ul ?? ol)?.[1] ?? ''));
      continue;
    }
    flushList();
    const h = HEADING.exec(line);
    para.push(h ? inlineOf(h[1] ?? '', true) : inlineOf(line));
  }
  flushPara();
  flushList();
  return out;
}

/** 読み上げに渡す見える文字（強調・リンクの印を外す。段落・行は空白でつなぐ） */
export function chatPlainText(text: string): string {
  return chatBlocks(text)
    .map((b) =>
      (b.kind === 'p' ? b.lines : b.items).map((l) => l.map((x) => x.text).join('')).join(' '),
    )
    .join(' ')
    .trim();
}
