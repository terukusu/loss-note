// AI に聞くの取引の札から戻ったら会話を開き直す控え（#323。lib/chat-resume.ts）
import { describe, expect, it } from 'vitest';
import {
  addParked,
  type ChatParked,
  conversationOf,
  isHereTrade,
  MAX_PARKED,
  newBootId,
  parkedFor,
  parkToken,
  tradeHref,
} from '../../ui/src/lib/chat-resume';

const p = (n: number, conversation: number | null = 1): ChatParked => ({
  token: parkToken('b', n),
  scrollTop: n * 10,
  card: n,
  conversation,
});

describe('札の控え（#323）', () => {
  it('札と今の会話が合う控えだけ返す（会話が替わった・札が無い・知らない札 = null）', () => {
    const list = [p(1), p(2)];
    expect(parkedFor(list, parkToken('b', 2), 1)).toEqual(p(2));
    expect(parkedFor(list, parkToken('b', 2), 9)).toBeNull();
    expect(parkedFor(list, null, 1)).toBeNull();
    expect(parkedFor(list, parkToken('b', 3), 1)).toBeNull();
    expect(parkedFor([p(1, null)], parkToken('b', 1), null)).toBeNull();
  });

  it('控えは最大 8 組（古い方から捨てる）・同じ札は置き換える', () => {
    let list: ChatParked[] = [];
    for (let i = 1; i <= MAX_PARKED + 2; i++) list = addParked(list, p(i));
    expect(list).toHaveLength(MAX_PARKED);
    expect(list[0]?.token).toBe(parkToken('b', 3));
    list = addParked(list, { ...p(5), scrollTop: 999 });
    expect(list).toHaveLength(MAX_PARKED);
    expect(list.at(-1)?.scrollTop).toBe(999);
  });

  it('会話の見分けは最初の発言の ID（発言なし = null）', () => {
    expect(conversationOf({ entries: [] })).toBeNull();
    expect(
      conversationOf({
        entries: [
          { id: 7, message: { role: 'user', content: [{ type: 'text', text: 'x' }] }, text: 'x' },
        ],
      }),
    ).toBe(7);
  });

  it('札の頭は起動ごとの 8 文字の乱数（起動が違えば同じ連番でも札が違う）', () => {
    expect(newBootId(() => 0)).toBe('00000000');
    expect(newBootId(() => 0.5)).toMatch(/^[0-9a-z]{8}$/);
    expect(parkToken('aaaaaaaa', 1)).not.toBe(parkToken('bbbbbbbb', 1));
    expect(parkToken(newBootId(), 1).length).toBeLessThanOrEqual(64);
  });

  it('今いる取引の札（行き先 = 今の画面）', () => {
    expect(tradeHref('a1')).toBe('/trades/a1');
    expect(isHereTrade('a1', '/trades/a1')).toBe(true);
    expect(isHereTrade('a1', '/trades')).toBe(false);
    expect(isHereTrade('a1', undefined)).toBe(false);
  });
});
