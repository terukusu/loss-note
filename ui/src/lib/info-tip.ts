// 「i」の説明（Issue #57 契約 UI-57。#129 で吹き出しから説明のシートへ）の中身とたどり。DOM なし。部品は「i」のボタン
// components/InfoTip.tsx と、アプリに 1 つの説明のシート components/InfoSheet.tsx。規則はここ: たどった言葉 = infoTrail（文の中の
// 用語集のリンクで積む・戻る / Esc / [‹ 前の言葉] で 1 つずつ外す）、中身 = infoContent。シートは同時に 1 つ。
// 開閉・閉じ方・フォーカスの規則は下のシートの部品と同じ lib/sheet.ts。広い形の吹き出しの置き方（優先の向き・入らなければ
// 反対・窓の端に揃える）は CSS の anchor positioning（components.css の .sheet--info）
import { type GlossaryId, type GlossaryItem, type GlossaryTerm, glossaryTerm } from './glossary';
import { linkSegments, relatedIds } from './glossary-text';

/** たどった言葉の並び（説明のシートの中で用語集のリンクを押すたびに 1 つ積む）の次の状態 */
export type TrailEvent =
  | { readonly type: 'link'; readonly id: GlossaryId }
  | { readonly type: 'up'; readonly depth: number }
  | { readonly type: 'clear' };

/**
 * link = 末尾に積む（今見ている言葉と同じなら積まない）、up = depth 段目まで戻す（0 = 「i」の言葉そのもの。戻る・Esc・
 * [‹ 前の言葉] は今の段数 − 1）、clear = 空に（開き直した）
 */
export function infoTrail(trail: readonly GlossaryId[], ev: TrailEvent): readonly GlossaryId[] {
  if (ev.type === 'clear') return [];
  if (ev.type === 'up') return trail.slice(0, Math.max(0, Math.min(trail.length, ev.depth)));
  if (trail.at(-1) === ev.id) return trail;
  return [...trail, ev.id];
}

/** 説明の出どころ: 用語のデータの ID か、言葉と文（明細の枠の補足・一覧の「—」の理由。文は段落ごとの配列か、改行で段落を分ける。#132。名前と説明の
 * 並び（心理のタグなど）は items に分けて渡す。#478） */
export type InfoSource =
  | { readonly term: GlossaryId; readonly id?: string }
  | {
      readonly label: string;
      readonly body: string | readonly string[];
      readonly items?: readonly GlossaryItem[];
      readonly id: string;
    };

export interface InfoContent {
  /** ボタンの名前「「〈言葉〉」の説明」（「i」の言葉。たどっても変えない） */
  readonly name: string;
  /** 説明の箱の要素の ID（ボタンの aria-controls） */
  readonly panelId: string;
  /** シートの見出し（今見ている言葉。「i」の言葉そのもの・たどった先の言葉・明細の補足の言葉） */
  readonly title: string;
  /** 1 つ前の説明の言葉（戻るボタンの「‹ 〈言葉〉」。たどっていなければ null） */
  readonly back: string | null;
  /** 先頭の短い説明（用語のデータの summary。リンクの印つき。明細の補足は null） */
  readonly lead: string | null;
  /** 続きの文（リンクの印つき） */
  readonly body: readonly string[];
  readonly items: readonly GlossaryItem[];
  readonly example: string | null;
  /** 用語集の画面のその項目（末尾の「用語集で見る」。明細の補足は null） */
  readonly glossary: GlossaryId | null;
  /**
   * 関係する言葉の札（用語集の画面と同じ relatedIds = 文の中のリンク先。押すとたどる。#144）。短い説明と続きの文の中で既に
   * リンクになっている言葉は除く（同じ言葉を 2 回出さない）。用語集に無い説明（欄の説明だけの「i」）は空
   */
  readonly related: readonly GlossaryId[];
  /** 今の段数（0 = 「i」の言葉そのもの） */
  readonly depth: number;
}

/** 説明のシートの札: 関係する言葉から、短い説明と続きの文の中のリンク先を除く（#144） */
export function sheetRelated(t: GlossaryTerm): readonly GlossaryId[] {
  const inText = new Set(
    [t.summary, ...t.body].flatMap((s) =>
      linkSegments(s).flatMap((x) => (x.kind === 'link' ? [x.id] : [])),
    ),
  );
  return relatedIds(t).filter((id) => !inText.has(id));
}

export function infoName(label: string): string {
  return `「${label}」の説明`;
}

/** 出どころとたどった言葉から、ボタンの名前と箱の中身を作る（見せるのはたどった言葉の末尾） */
export function infoContent(src: InfoSource, trail: readonly GlossaryId[] = []): InfoContent {
  const name = 'term' in src ? infoName(glossaryTerm(src.term).term) : infoName(src.label);
  const panelId = 'term' in src ? (src.id ?? `info-${src.term}`) : src.id;
  const top = trail.at(-1);
  const baseName = 'term' in src ? glossaryTerm(src.term).term : src.label;
  const prev = trail.at(-2);
  const back = top === undefined ? null : prev === undefined ? baseName : glossaryTerm(prev).term;
  if (top !== undefined || 'term' in src) {
    const id = top ?? (src as { term: GlossaryId }).term;
    const t = glossaryTerm(id);
    return {
      name,
      panelId,
      title: t.term,
      back,
      lead: t.summary,
      body: t.body,
      items: t.items ?? [],
      example: t.example ?? null,
      glossary: t.id,
      related: sheetRelated(t),
      depth: trail.length,
    };
  }
  return {
    name,
    panelId,
    title: src.label,
    back: null,
    lead: null,
    body: typeof src.body === 'string' ? src.body.split('\n') : [...src.body],
    items: src.items ?? [],
    example: null,
    glossary: null,
    related: [],
    depth: 0,
  };
}
