// AI の答えの文 → 段落・箇条書きと、行の中の強調・用語集のリンクの並び（#303）。純関数。画面（components/Chat.tsx）は
// テキストのノードと部品だけで組む（HTML として入れない・外へのリンクを作らない。CSP・P11）。
// 扱う記法は 4 つだけ: 箇条書き（行頭の `- ` `* ` `・` と `1. `）・強調（`**…**`。閉じていない `**` は文字のまま）・
// 用語集へのリンク（`[[id]]`・`[[id|見せる文字]]`。知らない ID は文字のまま = lib/glossary-text.ts の linkSegments）・
// 根拠の取引の札（`[[trade:ID]]`。#305。この会話の道具の結果に出た取引の ID だけ札にし、ほかは記法を外した ID の文字）。
// 数字の照合（#305。chat-numbers.ts）の照らす元を渡すと、合わない R・%・件数の文字に印（unverified）を付ける。
// 見出しの行（`#` で始まる）は印を外した強調の 1 行にする。それ以外の記号（表・コード・HTML のタグ）はそのままの文字。
// 空行で段落を分け、段落の中の改行は改行のまま
// 移した元: option-simulator（MIT・同じオーナー）の ui/view/aiText.ts の inlineOf（表・見出しの段は移さない）
import { matches, type NumSources, numTokens } from './chat-numbers';
import { withoutOpens } from './chat-open';
import type { TradeRef } from './chat-tools';
import type { GlossaryId } from './glossary';
import { linkSegments } from './glossary-text';

export type Inline =
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly bold: boolean;
      /** 照らす元と合わない数字（#305） */
      readonly unverified?: true;
    }
  | {
      readonly kind: 'link';
      readonly id: GlossaryId;
      readonly text: string;
      readonly bold: boolean;
    }
  | {
      readonly kind: 'trade';
      readonly ref: TradeRef;
      readonly text: string;
      readonly bold: boolean;
    };

/** 答えを組むときの材料（#305。無ければ札も印も作らない） */
export interface AnswerMarks {
  /** この会話の道具の結果に出た取引（ID → 札の中身） */
  readonly refs?: ReadonlyMap<string, TradeRef>;
  /** 数字の照らす元（null = 照らさない） */
  readonly numbers?: NumSources | null;
}

export const TRADE_CARD = /\[\[trade:([A-Za-z0-9_-]{1,64})\]\]/g;

/** 札の見える文字（「11/26 銘柄 L · 悪い損失」。読み上げも同じ） */
export function tradeRefText(r: TradeRef): string {
  const [, m, d] = r.date.split('-');
  const day = m && d ? `${Number(m)}/${Number(d)}` : r.date;
  return `${[day, r.instrument, r.side].filter((x) => x !== '').join(' ')} · ${r.gradeName}`;
}

/** 札の印を外した文字（数字の照合の前。札の ID の数字を数えない） */
export function withoutCards(text: string): string {
  return text.replace(TRADE_CARD, '');
}

function marksOf(text: string, bold: boolean, marks: AnswerMarks): Inline[] {
  const out: Inline[] = [];
  const nums = (t: string) => {
    if (t === '') return;
    const src = marks.numbers;
    if (!src) {
      out.push({ kind: 'text', text: t, bold });
      return;
    }
    let at = 0;
    for (const tok of numTokens(t)) {
      if (matches(tok, src)) continue;
      if (tok.start > at) out.push({ kind: 'text', text: t.slice(at, tok.start), bold });
      out.push({ kind: 'text', text: tok.raw, bold, unverified: true });
      at = tok.end;
    }
    if (at < t.length) out.push({ kind: 'text', text: t.slice(at), bold });
  };
  let at = 0;
  for (const m of text.matchAll(TRADE_CARD)) {
    const start = m.index ?? 0;
    const ref = marks.refs?.get(m[1] ?? '');
    if (!ref && !marks.refs) continue;
    nums(text.slice(at, start));
    // 知らない ID（この会話の結果に出ていない）は札にせず、記法を外した ID の文字だけ（#305 のレビュー 指摘 10）
    if (ref) out.push({ kind: 'trade', ref, text: tradeRefText(ref), bold });
    else out.push({ kind: 'text', text: m[1] ?? '', bold });
    at = start + m[0].length;
  }
  nums(text.slice(at));
  return out;
}

export type TextBlock =
  /** 段落（行ごとの並び。行の間は改行） */
  | { readonly kind: 'p'; readonly lines: readonly (readonly Inline[])[] }
  | { readonly kind: 'ul' | 'ol'; readonly items: readonly (readonly Inline[])[] };

/** `**太字**` を分け、それぞれの中の用語集のリンク（と札・数字の印。#305）を分ける */
export function inlineOf(text: string, bold = false, marks: AnswerMarks = {}): Inline[] {
  const out: Inline[] = [];
  const push = (t: string, b: boolean) => {
    for (const s of linkSegments(t)) {
      if (s.text === '') continue;
      if (s.kind === 'link') out.push({ kind: 'link', id: s.id, text: s.text, bold: b });
      else out.push(...marksOf(s.text, b, marks));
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

/** 答えの文 → 段落と箇条書きの並び（marks があれば札・数字の印も。#305） */
export function chatBlocks(text: string, marks: AnswerMarks = {}): TextBlock[] {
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
  for (const raw of withoutOpens(text.replace(/\r\n?/g, '\n')).split('\n')) {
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
      list.items.push(inlineOf((ul ?? ol)?.[1] ?? '', false, marks));
      continue;
    }
    flushList();
    const h = HEADING.exec(line);
    para.push(h ? inlineOf(h[1] ?? '', true, marks) : inlineOf(line, false, marks));
  }
  flushPara();
  flushList();
  return out;
}

/** 読み上げに渡す見える文字（強調・リンクの印を外す。札は札の文字。段落・行は空白でつなぐ） */
export function chatPlainText(text: string, marks: AnswerMarks = {}): string {
  return chatBlocks(text, { refs: marks.refs ?? new Map() })
    .map((b) =>
      (b.kind === 'p' ? b.lines : b.items).map((l) => l.map((x) => x.text).join('')).join(' '),
    )
    .join(' ')
    .trim();
}
