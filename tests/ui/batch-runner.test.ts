// まとめて読む読み取りの送り方（#299）: 同時の本数・先に頼んだ順・止める・やめる
import { describe, expect, it } from 'vitest';
import { createBatchRunner, STOPPED } from '../../ui/src/lib/batch-runner';

function deferred<T>() {
  let ok: (v: T) => void = () => {};
  const p = new Promise<T>((r) => {
    ok = r;
  });
  return { p, ok };
}
const tick = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('batch-runner', () => {
  it('同時は上限まで・先に頼んだ順に送る', async () => {
    const r = createBatchRunner(2);
    const started: number[] = [];
    const gates = [0, 1, 2, 3].map(() => deferred<number>());
    const runs = gates.map((g, i) =>
      r.run(() => {
        started.push(i);
        return g.p;
      }),
    );
    await tick();
    expect(started).toEqual([0, 1]);
    gates[1]?.ok(1);
    await tick();
    expect(started).toEqual([0, 1, 2]);
    gates[0]?.ok(0);
    gates[2]?.ok(2);
    gates[3]?.ok(3);
    expect(await Promise.all(runs)).toEqual([0, 1, 2, 3]);
  });

  it('fatal な結果なら、空きを渡す前に止める（待っている要求は送らない）', async () => {
    const r = createBatchRunner(1);
    const started: number[] = [];
    const a = r.run(
      async () => {
        started.push(0);
        return 'limited';
      },
      (out) => out === 'limited',
    );
    const b = r.run(async () => {
      started.push(1);
      return 'ok';
    });
    expect(await a).toBe('limited');
    expect(await b).toBe(STOPPED);
    expect(started).toEqual([0]);
    expect(r.stopped()).toBe(true);
  });

  it('cancel は送っている要求を止め、結果を STOPPED にする', async () => {
    const r = createBatchRunner(2);
    let aborted = false;
    const g = deferred<string>();
    const a = r.run((ctl) => {
      ctl.signal.addEventListener('abort', () => {
        aborted = true;
      });
      return g.p;
    });
    await tick();
    r.cancel();
    g.ok('late');
    expect(await a).toBe(STOPPED);
    expect(aborted).toBe(true);
    expect(await r.run(async () => 'x')).toBe(STOPPED);
    expect(r.cancelled()).toBe(true);
  });
});
