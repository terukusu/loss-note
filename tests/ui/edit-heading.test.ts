// 編集の画面の上の帯の題（#280・設計書 C83）: 題は「どの取引か」、題の下は決済の日時と「編集中」、読み上げは動詞を残す
import { describe, expect, it } from 'vitest';
import {
  EDIT_ELSEWHERE_NOTE,
  EDIT_PART_TITLE,
  EDIT_TITLE_FALLBACK,
  editHeading,
  legSheetTitle,
  openLegIndex,
} from '../../ui/src/lib/edit-screen';
import { detailHeading } from '../../ui/src/lib/trade-view';
import { E1, INSTRUMENTS, stored, T_1110 } from './helpers/trade-examples';

const pad = (n: number) => String(n).padStart(2, '0');
/** 端末の時間帯での MM/DD HH:mm（テストの環境の時間帯に依らない） */
const md = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

describe('editHeading（#280）', () => {
  it('題は詳細の見出しと同じ「銘柄 · L ロング」、題の下は「決済 MM/DD HH:mm · 編集中」、読み上げは「銘柄 L の取引を編集」', () => {
    const h = editHeading(E1, INSTRUMENTS, T_1110);
    expect(h.title).toBe('US30 · L ロング');
    expect(h.title).toBe(detailHeading(E1, 'US30').title);
    expect(h.sub).toBe(`決済 ${md(T_1110)} · 編集中`);
    expect(h.label).toBe('US30 L の取引を編集');
  });

  it('S の取引は S。決済が今年でなければ年も添える', () => {
    const s = stored('s1', { side: 'S', lc: 100.5 });
    const h = editHeading(s, INSTRUMENTS, T_1110 + 400 * 86_400_000);
    expect(h.title).toBe('US30 · S ショート');
    expect(h.label).toBe('US30 S の取引を編集');
    expect(h.sub).toBe(`決済 ${new Date(T_1110).getFullYear()}/${md(T_1110)} · 編集中`);
  });

  it('銘柄が見つからなければ詳細と同じ代わりの名前', () => {
    const h = editHeading(E1, [], T_1110);
    expect(h.title).toBe(detailHeading(E1, h.label.replace(/ L の取引を編集$/, '')).title);
  });

  it('取引がまだ無い（読み込み中など）は題「取引を編集」だけ', () => {
    expect(editHeading(null, INSTRUMENTS)).toEqual({
      title: EDIT_TITLE_FALLBACK,
      sub: null,
      label: EDIT_TITLE_FALLBACK,
    });
    expect(EDIT_TITLE_FALLBACK).toBe('取引を編集');
  });

  it('部分の見出しの言葉と末尾の 1 行', () => {
    expect(EDIT_PART_TITLE).toEqual({
      trade: '取引',
      position: 'ポジション',
      plan: '計画（入る前に決めたこと）',
      action: '実行（決済までの行動）',
    });
    expect(EDIT_ELSEWHERE_NOTE).toBe('心理・Good / More は詳細の画面で直せます');
  });
});

describe('足のシート（#281・C83）: 並列のシート「足 N」', () => {
  it('開いている足の番号は足の並びの中だけ（無い番号・ほかのシート・閉じている = null）', () => {
    expect(openLegIndex({ kind: 'leg', index: 1 }, 2)).toBe(1);
    expect(openLegIndex({ kind: 'leg', index: 0 }, 1)).toBe(0);
    // 足を消した後に残った番号・負の番号・小数はシートを開かない
    expect(openLegIndex({ kind: 'leg', index: 2 }, 2)).toBeNull();
    expect(openLegIndex({ kind: 'leg', index: -1 }, 2)).toBeNull();
    expect(openLegIndex({ kind: 'leg', index: 0.5 }, 2)).toBeNull();
    expect(openLegIndex({ kind: 'fields', step: 'main' }, 2)).toBeNull();
    expect(openLegIndex(null, 2)).toBeNull();
  });

  it('題は 1 から数える「足 N」', () => {
    expect(legSheetTitle(0)).toBe('足 1');
    expect(legSheetTitle(9)).toBe('足 10');
  });
});
