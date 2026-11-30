// 明細の画像の並び（#339）: 並べる順・番号・読み上げ・送り・払い・追加した明細の足の取り除き・画像の入れ物（閉じる数）
import { describe, expect, it } from 'vitest';
import { EMPTY_LEG, type LegDraft } from '../../ui/src/lib/legs-form';
import {
  clampShot,
  createSheetPreviews,
  sheetRemovedNotice,
  shotOpenLabel,
  shotRemoveLabel,
  shotViewerTitle,
  statementShots,
  stepShot,
  swipeOf,
  withoutSheet,
} from '../../ui/src/lib/statement-shots';
import { fakePreview } from './helpers/statement-rows';

const leg = (sheet?: number): LegDraft => ({
  ...EMPTY_LEG,
  strike: String(sheet ?? 0),
  ...(sheet === undefined
    ? { read: { raw: 0, unit: [0], yearInferred: false } }
    : { read: { raw: 0, unit: [0], yearInferred: false, sheet } }),
});

describe('並び（statementShots）', () => {
  it('1 枚目 → 追加した明細の通し番号の順。番号は 1 枚目 = 1・追加 = 通し番号 + 1（消しても詰めない）', () => {
    const main = fakePreview();
    const s1 = fakePreview();
    const s2 = fakePreview();
    const legs = [leg(), leg(2), leg(1)];
    const shots = statementShots(
      main,
      [
        { sheet: 2, preview: s2 },
        { sheet: 1, preview: s1 },
      ],
      legs,
    );
    expect(shots.map((x) => [x.label, x.sheet, x.preview])).toEqual([
      ['明細 1', null, main],
      ['明細 2', 1, s1],
      ['明細 3', 2, s2],
    ]);
    // 明細 2 の足をすべて消したら出さない（明細 3 の番号はそのまま）
    const after = statementShots(
      main,
      [
        { sheet: 1, preview: s1 },
        { sheet: 2, preview: s2 },
      ],
      [leg(), leg(2)],
    );
    expect(after.map((x) => x.label)).toEqual(['明細 1', '明細 3']);
  });

  it('1 枚目が無い（削除した・編集の画面）なら追加した明細だけ。何も無ければ空', () => {
    const s1 = fakePreview();
    expect(statementShots(null, [{ sheet: 1, preview: s1 }], [leg(1)]).map((x) => x.label)).toEqual(
      ['明細 2'],
    );
    expect(statementShots(null, undefined, [])).toEqual([]);
  });

  it('読み上げ: 「明細 1 / 2 を大きく表示」（1 枚なら「明細を大きく表示」）・「明細 2 を削除」・題「明細 2（2 / 3）」', () => {
    expect(shotOpenLabel(0, 2)).toBe('明細 1 / 2 を大きく表示');
    expect(shotOpenLabel(0, 1)).toBe('明細を大きく表示');
    const shots = statementShots(fakePreview(), [{ sheet: 1, preview: fakePreview() }], [leg(1)]);
    expect(shots[1] && shotRemoveLabel(shots[1])).toBe('明細 2 を削除');
    expect(shotViewerTitle(shots, 1)).toBe('明細 2（2 / 2）');
    expect(shotViewerTitle(shots.slice(0, 1), 0)).toBe('明細 1');
  });
});

describe('全画面で見る層の送り', () => {
  it('stepShot は端から反対の端へ回る・clampShot は縮んだら最後へ寄せ、空なら閉じる', () => {
    expect(stepShot(0, 3, 1)).toBe(1);
    expect(stepShot(2, 3, 1)).toBe(0);
    expect(stepShot(0, 3, -1)).toBe(2);
    expect(clampShot(2, 2)).toBe(1);
    expect(clampShot(0, 0)).toBeNull();
    expect(clampShot(null, 3)).toBeNull();
  });

  it('swipeOf: 左へ 48px 以上 = 次・右へ = 前。短い・縦が大きい・拡大中は送らない', () => {
    expect(swipeOf(-60, 5)).toBe(1);
    expect(swipeOf(60, 5)).toBe(-1);
    expect(swipeOf(-40, 0)).toBe(0);
    expect(swipeOf(-60, 50)).toBe(0);
    expect(swipeOf(-120, 5, 2)).toBe(0);
  });
});

describe('追加した明細の足の取り除き・画像の入れ物', () => {
  it('withoutSheet は同じ通し番号の足だけを外す（1 枚目・手で足した足は残す）', () => {
    const hand = { ...EMPTY_LEG, strike: 'hand' };
    const out = withoutSheet([leg(), leg(1), hand, leg(2), leg(1)], 1);
    expect(out.map((l) => l.strike)).toEqual(['0', 'hand', '2']);
    expect(sheetRemovedNotice('明細 2', 2)).toBe(
      '明細 2 を削除し、その明細から追加した足 2 本を取り除きました',
    );
  });

  it('入れ物: 同じ番号は前を閉じて差し替え・trim は番号の大きいものを閉じる・clear はすべて閉じる', () => {
    const box = createSheetPreviews();
    const a = fakePreview();
    const b = fakePreview();
    const c = fakePreview();
    box.add(1, a);
    box.add(1, b);
    expect(a.closed()).toBe(true);
    box.add(2, c);
    box.trim(1);
    expect(c.closed()).toBe(true);
    expect(box.list().map((x) => x.sheet)).toEqual([1]);
    box.clear();
    expect(b.closed()).toBe(true);
    expect(box.list()).toEqual([]);
  });
});
