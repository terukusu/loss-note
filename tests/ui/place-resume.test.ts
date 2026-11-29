// 場所のシートをそろって開き直す（Issue #325）: 場所の登録と、引き取りの持ち合い（全部の場所が開き直した後に 1 回だけ終える）
import { describe, expect, it } from 'vitest';
import { createResumeHolds, parkPlaces, registerPlace } from '../../ui/src/lib/place-resume';

describe('場所の登録（parkPlaces）', () => {
  it('開いている場所だけが同じ札で控え、層の id を返す。外した場所は呼ばない', () => {
    const got: string[] = [];
    const offA = registerPlace({
      park: (t) => {
        got.push(`a:${t}`);
        return 'chat-sheet';
      },
    });
    const offB = registerPlace({ park: () => null });
    expect(parkPlaces('info-1')).toEqual(['chat-sheet']);
    expect(got).toEqual(['a:info-1']);
    offA();
    offB();
    expect(parkPlaces('info-2')).toEqual([]);
    expect(got).toEqual(['a:info-1']);
  });
});

describe('引き取りの持ち合い（createResumeHolds）', () => {
  const setup = () => {
    let done = 0;
    const queue: (() => void)[] = [];
    const h = createResumeHolds(
      () => done++,
      (fn) => queue.push(fn),
    );
    const flush = () => {
      for (const fn of queue.splice(0)) fn();
    };
    return { h, done: () => done, flush };
  };

  it('2 つの場所が開き直す: 先の release では終えず、後の release で 1 回だけ終える', () => {
    const { h, done } = setup();
    h.hold('t');
    h.hold('t');
    h.release('t');
    expect(done()).toBe(0);
    h.release('t');
    expect(done()).toBe(1);
  });

  it('会話は開き直さず説明が開き直す: settle の後で同じ描きの hold があれば、settle では終えない', () => {
    const { h, done, flush } = setup();
    h.settle('t');
    h.hold('t');
    flush();
    expect(done()).toBe(0);
    h.release('t');
    expect(done()).toBe(1);
  });

  it('誰も開き直さない: settle の後で 1 回だけ終える', () => {
    const { h, done, flush } = setup();
    h.settle('t');
    h.settle('t');
    expect(done()).toBe(0);
    flush();
    expect(done()).toBeGreaterThanOrEqual(1);
  });

  it('after: 下の場所（会話）が hold していれば、その release の後に上の場所（説明）を開き、説明の release で終える', () => {
    const { h, done, flush } = setup();
    const order: string[] = [];
    h.hold('t');
    order.push('chat:hold');
    h.after('t', () => {
      order.push('info:open');
      h.hold('t');
    });
    expect(order).toEqual(['chat:hold']);
    h.release('t');
    order.push('chat:released');
    expect(order).toEqual(['chat:hold', 'info:open', 'chat:released']);
    flush();
    expect(done()).toBe(0);
    h.release('t');
    expect(done()).toBe(1);
  });

  it('after: 持ち合いが無ければすぐ run。会話の settle はその後の hold を待つ', () => {
    const { h, done, flush } = setup();
    h.settle('t');
    let ran = false;
    h.after('t', () => {
      ran = true;
      h.hold('t');
    });
    expect(ran).toBe(true);
    flush();
    expect(done()).toBe(0);
    h.release('t');
    expect(done()).toBe(1);
  });

  it('after の run が開かないと決めた（hold しない）: 下の release で終える', () => {
    const { h, done } = setup();
    h.hold('t');
    h.after('t', () => {});
    h.release('t');
    expect(done()).toBe(1);
  });

  it('begin: 同じ札の段へ 2 回目に着いたとき、前の回の残り（release されなかった hold）を持ち越さない', () => {
    const { h, done } = setup();
    h.hold('t');
    // 前の回は開き直しの途中で終わった（release なし）→ 同じ札でもう一度
    h.begin('t');
    h.hold('t');
    h.release('t');
    expect(done()).toBe(1);
  });

  it('別の札（新しい戻る）で数え直す・持っていない release はすぐ終える（#323 の会話だけの道）', () => {
    const { h, done } = setup();
    h.hold('old');
    h.hold('new');
    h.release('new');
    expect(done()).toBe(1);
    h.release('other');
    expect(done()).toBe(2);
  });
});
