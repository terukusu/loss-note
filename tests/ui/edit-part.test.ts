// 詳細の部分から編集のその部分へ入る（#283・設計書 C83 の段階 E・9.2）の純関数。値はすべて架空
import { describe, expect, it } from 'vitest';
import { EDIT_PART_LABEL, editPartHref, TAPS_EDIT } from '../../ui/src/lib/detail-view';
import { EDIT_PARTS, editPartOf } from '../../ui/src/lib/edit-screen';
import { editCurrentHref, wantsCurrentValues } from '../../ui/src/lib/resnapshot';

describe('#283: 部分の ［編集］ の行き先と ?part= の読み取り', () => {
  it('AC-2 例 4・6・7: 行き先は /trades/<id>/edit?part=<部分>', () => {
    expect(editPartHref('x1', 'plan')).toBe('/trades/x1/edit?part=plan');
    expect(editPartHref('x1', 'legs')).toBe('/trades/x1/edit?part=legs');
    expect(editPartHref('x1', 'action')).toBe('/trades/x1/edit?part=action');
    expect(editPartHref('x1', 'charts')).toBe('/trades/x1/edit?part=charts');
  });

  it('AC-2: 行き先を読み戻すと同じ部分（4 つすべて）', () => {
    for (const part of EDIT_PARTS) {
      expect(editPartOf(new URL(`https://example.com${editPartHref('x1', part)}`).search)).toBe(
        part,
      );
    }
  });

  it('AC-2 例 8: 知らない値・空・無しは null（今の開き方）', () => {
    expect(editPartOf('?part=foo')).toBeNull();
    expect(editPartOf('?part=')).toBeNull();
    expect(editPartOf('')).toBeNull();
    expect(editPartOf('?values=current')).toBeNull();
    expect(editPartOf('?part=PLAN')).toBeNull();
    expect(editPartOf('part=action')).toBe('action');
  });

  it('?values=current と並べても互いに邪魔しない（KEEP-1）', () => {
    expect(editPartOf('?values=current&part=charts')).toBe('charts');
    expect(wantsCurrentValues('?values=current&part=charts')).toBe(true);
    expect(editCurrentHref('x1')).toBe('/trades/x1/edit?values=current');
  });

  it('読み上げの名前は部分の名前つき', () => {
    expect(EDIT_PART_LABEL).toEqual({
      legs: '足を編集',
      plan: '計画を編集',
      action: '実行を編集',
      charts: 'チャートを編集',
    });
  });

  it('答えの札の後ろの ［編集］ は 1 つで、計画のカードへ（読み上げは計画と実行）', () => {
    expect(TAPS_EDIT).toEqual({ part: 'plan', label: '計画と実行を編集' });
  });
});
