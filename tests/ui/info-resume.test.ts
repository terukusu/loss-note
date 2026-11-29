// 説明のシートの ［用語集で見る］ から戻ったら開き直す控え（Issue #325）。値は架空
import { describe, expect, it } from 'vitest';
import {
  addInfoParked,
  type InfoParked,
  infoParkedFor,
  infoParkToken,
  MAX_INFO_PARKED,
} from '../../ui/src/lib/info-resume';

const entry = (token: string, scrollTop = 0): InfoParked => ({
  token,
  req: { source: { term: 'lc' }, owner: {}, from: '/trades' },
  trail: ['oneR'],
  scrollTop,
});

describe('説明の控え', () => {
  it('札は info- で始まり、会話の札と重ならない', () => {
    expect(infoParkToken('abcd1234', 3)).toBe('info-abcd1234-3');
  });
  it('同じ札は置き換え、上限を超えたら古い方から捨てる', () => {
    let list: InfoParked[] = [];
    list = addInfoParked(list, entry('a', 1));
    list = addInfoParked(list, entry('a', 2));
    expect(list).toHaveLength(1);
    expect(list[0]?.scrollTop).toBe(2);
    for (let i = 0; i < MAX_INFO_PARKED + 2; i++) list = addInfoParked(list, entry(`t${i}`));
    expect(list).toHaveLength(MAX_INFO_PARKED);
    expect(infoParkedFor(list, 't0')).toBeNull();
    expect(infoParkedFor(list, `t${MAX_INFO_PARKED + 1}`)?.trail).toEqual(['oneR']);
  });
  it('札が無い・知らない札は null', () => {
    const list = [entry('a')];
    expect(infoParkedFor(list, null)).toBeNull();
    expect(infoParkedFor(list, 'zzz')).toBeNull();
  });
});
