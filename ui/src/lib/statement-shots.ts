// 明細の画像のプレビューの並び（#339）: 1 枚目の明細と、足に追加した 2 枚目からの明細（LegRead.sheet）の画像を、記憶の中だけで
// 持って並べる。端末・サーバーには保存しない（画像は送るために描き直したもののプレビュー = statement-image.ts の PreviewHandle）。
// 押すと全画面で見る層で 1 枚ずつ（左右に送る）、角の ✕ でその明細を消す（1 枚目 = 明細の ［削除］・2 枚目から = その明細から
// 追加した足を取り除く。どちらも ［元に戻す］ で戻せる）。DOM を持たない純関数と、controller が使う入れ物

import type { LegDraft } from './legs-form';
import type { PreviewHandle } from './statement-image';

/** 足に追加した明細の画像（sheet = LegRead.sheet の通し番号） */
export interface SheetPreview {
  readonly sheet: number;
  readonly preview: PreviewHandle;
}

/** 並びの 1 枚 */
export interface StatementShot {
  /** 描き分けの鍵 */
  readonly key: string;
  /** null = 1 枚目の明細、数 = 足に追加した明細の通し番号 */
  readonly sheet: number | null;
  /** 「明細 1」「明細 2」（1 枚目 = 1、追加した明細 = 通し番号 + 1。消しても番号は詰めない） */
  readonly label: string;
  readonly preview: PreviewHandle;
}

/**
 * 見せる並び: 1 枚目の明細（あれば）と、今の足に足が残っている追加の明細（通し番号の順）。足をすべて消した明細は出さない
 * （足の削除の ［元に戻す］ で足が戻れば、また出す）
 */
export function statementShots(
  main: PreviewHandle | null,
  held: readonly SheetPreview[] | undefined,
  legs: readonly LegDraft[],
): StatementShot[] {
  const live = new Set<number>();
  for (const l of legs) if (l.read?.sheet !== undefined) live.add(l.read.sheet);
  const out: StatementShot[] = [];
  if (main) out.push({ key: 'main', sheet: null, label: '明細 1', preview: main });
  const extra = (held ?? []).filter((h) => live.has(h.sheet)).sort((a, b) => a.sheet - b.sheet);
  for (const h of extra) {
    out.push({
      key: `sheet-${h.sheet}`,
      sheet: h.sheet,
      label: `明細 ${h.sheet + 1}`,
      preview: h.preview,
    });
  }
  return out;
}

/** 並びの読み上げ（押すと大きく見る）: 「明細 1 / 2 を大きく表示」。1 枚だけなら「明細を大きく表示」 */
export function shotOpenLabel(index: number, count: number): string {
  return count >= 2 ? `明細 ${index + 1} / ${count} を大きく表示` : '明細を大きく表示';
}

/** ✕ の読み上げ（「明細 2 を削除」） */
export const shotRemoveLabel = (shot: StatementShot): string => `${shot.label} を削除`;

/** 全画面で見る層の題（「明細 2」。2 枚以上なら「明細 2（2 / 3）」） */
export function shotViewerTitle(shots: readonly StatementShot[], index: number): string {
  const s = shots[index];
  if (!s) return '明細';
  return shots.length >= 2 ? `${s.label}（${index + 1} / ${shots.length}）` : s.label;
}

/** 全画面で見る層の今の番号（並びが縮んだら最後へ寄せる。空なら null = 閉じる） */
export function clampShot(index: number | null, count: number): number | null {
  if (index === null || count === 0) return null;
  return Math.min(Math.max(0, index), count - 1);
}

/** 前・次へ送った番号（端からは反対の端へ回る = ‹ › を押せない状態にしない） */
export function stepShot(index: number, count: number, dir: -1 | 1): number {
  if (count <= 0) return 0;
  return (((index + dir) % count) + count) % count;
}

/** 左右に払う距離の下限（px） */
export const SWIPE_MIN_PX = 48;

/**
 * 1 本の指で払った向き（-1 = 前へ・1 = 次へ・0 = 送らない）。拡大している間（ピンチで scale > 1）は画像を動かすための指なので
 * 送らない。縦の動きが大きいときも送らない
 */
export function swipeOf(dx: number, dy: number, scale = 1): -1 | 0 | 1 {
  if (scale > 1.01) return 0;
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}

/** 追加した明細の足を取り除いた足（同じ通し番号の足だけ） */
export function withoutSheet(legs: readonly LegDraft[], sheet: number): LegDraft[] {
  return legs.filter((l) => l.read?.sheet !== sheet);
}

/** 追加した明細を ✕ で消した知らせ（足の一覧・明細の場所の 1 行） */
export function sheetRemovedNotice(label: string, legs: number): string {
  return `${label} を削除し、その明細から追加した足 ${legs} 本を取り除きました`;
}

/** 追加した明細の画像の入れ物（controller が 1 つ持つ。閉じるのはここだけ） */
export interface SheetPreviews {
  /** 通し番号の画像を持つ（同じ番号の前の画像は閉じる） */
  add(sheet: number, preview: PreviewHandle): void;
  /** 通し番号が max より大きい画像を閉じる（追加の ［元に戻す］ で番号を戻した） */
  trim(max: number): void;
  /** すべて閉じる（次の件・空の下書き・離れた） */
  clear(): void;
  list(): readonly SheetPreview[];
}

export function createSheetPreviews(): SheetPreviews {
  let items: SheetPreview[] = [];
  return {
    add(sheet, preview) {
      for (const h of items) if (h.sheet === sheet && h.preview !== preview) h.preview.close();
      items = [...items.filter((h) => h.sheet !== sheet), { sheet, preview }];
    },
    trim(max) {
      for (const h of items) if (h.sheet > max) h.preview.close();
      items = items.filter((h) => h.sheet <= max);
    },
    clear() {
      for (const h of items) h.preview.close();
      items = [];
    },
    list: () => items,
  };
}
