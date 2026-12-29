// 当時の足のチャートの時間足の切り替え（#441・設計書 C131）: 応答の検査・並び・理由の文と、controller の通信（初めの 4 時間足・選ぶ・
// 取れない理由・取り直し・古い応答を捨てる）。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { Timeframe } from '../../core/trade';
import { createBarsController, FRAME_BUSY_TRIES } from '../../ui/src/lib/bars-controller';
import {
  FRAME_LABEL,
  FRAMES,
  type Frame,
  type FrameReason,
  type FrameState,
  type FrameStates,
  frameNoteText,
  frameTabs,
  onlyFrame,
  parseFrames,
  parseTried,
} from '../../ui/src/lib/bars-frames';
import { createRequest } from '../../ui/src/lib/request';
import { BARS_DOC, plainPending } from './helpers/bars-examples';
import { createFakeApi, type FakeFrames, type FakeOptions } from './helpers/fake-api';

const doc = (timeframe: string) => ({ ...BARS_DOC, timeframe, bars: BARS_DOC.bars.slice(1, 5) });
const D4H = { d1: { ...BARS_DOC, timeframe: '4h' } };

function setup(frames: FakeFrames, over: Partial<FakeOptions> = {}) {
  const fake = createFakeApi({
    trades: [plainPending('d1'), plainPending('d2')],
    bars: D4H,
    frames: { d1: frames },
    ...over,
  });
  const waits: number[] = [];
  const c = createBarsController({
    request: createRequest(fake.api),
    wait: async (ms) => void waits.push(ms),
  });
  const calls = () => fake.calls.map((x) => `${x.method} ${x.path.replace('/api/trades/', '')}`);
  const at = () => {
    const s = c.getState();
    if (s.phase !== 'ready' || !s.switcher) throw new Error(`ready でない: ${s.phase}`);
    return { shown: s.data.timeframe, ...s.switcher };
  };
  return { fake, c, calls, waits, at };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('応答の検査と並び', () => {
  const states = { '5m': { state: 'none', reason: 'noBars' }, '15m': { state: 'ready' } };
  const full = {
    ...states,
    '1h': { state: 'saved' },
    '4h': { state: 'saved' },
    '1d': { state: 'ready' },
  };

  it('frames が無い・欠けている → null（切り替えを出さない）。知らない理由は noBars', () => {
    expect(parseFrames({})).toBeNull();
    expect(parseFrames(null)).toBeNull();
    expect(parseFrames({ frames: states })).toBeNull();
    expect(
      parseFrames({ frames: { ...full, '5m': { state: 'none', reason: 'zzz' } } })?.['5m'],
    ).toEqual({ state: 'none', reason: 'noBars' });
    expect(parseTried({})).toBeNull();
    expect(parseTried({ tried: 'budget' })).toBe('budget');
    expect(parseTried({ tried: 'zzz' })).toBe('unavailable');
  });

  it('並びは 5分・15分・1時間・4時間・日足。取れないものは off。5 つの外の初めの 1 枚は先頭に', () => {
    const s = parseFrames({ frames: full });
    const tabs = frameTabs(s, '4h', '4h');
    expect(tabs.map((t) => t.label)).toEqual(['5分', '15分', '1時間', '4時間', '日足']);
    expect(tabs.filter((t) => t.off).map((t) => t.tf)).toEqual(['5m']);
    expect(tabs.filter((t) => t.current).map((t) => t.tf)).toEqual(['4h']);
    expect(frameTabs(s, '30m', '30m')[0]).toMatchObject({
      tf: '30m',
      current: true,
      label: '30分',
    });
    expect(Object.keys(FRAME_LABEL)).toEqual([...FRAMES]);
  });

  it('理由の文は理由ごとに違い、幅 360px で 1 行（21 字）まで', () => {
    const reasons: FrameReason[] = [
      'noSymbol',
      'noBars',
      'priceMismatch',
      'noBarAtTime',
      'forming',
      'unavailable',
      'busy',
      'budget',
    ];
    for (const tf of FRAMES) {
      const texts = reasons.map((r) => frameNoteText(tf, r));
      expect(new Set(texts).size).toBe(reasons.length);
      for (const t of texts) expect([...t].length, t).toBeLessThanOrEqual(21);
    }
    expect(frameNoteText('5m', 'noBars')).toContain('古い取引');
    expect(frameNoteText('1d', 'noBars')).not.toContain('古い');
  });
  it('切り替えの列を出さないのは、今の足のほかが全部「取れない」と確定したときだけ', () => {
    const states = (over: Partial<Record<Frame, FrameState>> = {}): FrameStates => {
      const none = { state: 'none', reason: 'noSymbol' } as const;
      const base = { '5m': { state: 'saved' }, '15m': none, '1h': none, '4h': none, '1d': none };
      return { ...base, ...over } as FrameStates;
    };
    expect(onlyFrame(states(), '5m')).toBe(true);
    expect(onlyFrame(states({ '4h': { state: 'none', reason: 'noBars' } }), '5m')).toBe(true);
    expect(onlyFrame(states({ '1h': { state: 'ready' } }), '5m')).toBe(false);
    expect(onlyFrame(states({ '1h': { state: 'saved' } }), '5m')).toBe(false);
    // 待てば取れるようになる理由は確定ではない
    for (const reason of ['forming', 'unavailable', 'busy', 'budget'] as const) {
      expect(onlyFrame(states({ '1h': { state: 'none', reason } }), '5m')).toBe(false);
    }
    expect(onlyFrame(null, '5m')).toBe(false);
  });
});

describe('開いたとき（AC-1・AC-2）', () => {
  it('4 時間足が保存してあれば、それを 1 回で読み、作る要求は送らない。ほかの保存した足は先に読む', async () => {
    const { c, calls, at } = setup({ docs: { '1h': doc('1h') } });
    await c.load('d1');
    expect(at()).toMatchObject({ shown: '4h', current: '4h', busy: null, note: null });
    await flush();
    await flush();
    expect(calls()).toEqual(['GET d1/bars?timeframe=4h', 'GET d1/bars?timeframe=1h']);
    // 先に読んだ足は、要求なしですぐ替わる
    await c.pick('1h');
    expect(at()).toMatchObject({ shown: '1h', current: '1h' });
    expect(calls()).toHaveLength(2);
  });

  it('前からの取引（5 分足だけ）: 少しとどまった後に 4 時間足を作って替わる。初めの 1 枚へも戻れる', async () => {
    const { c, calls, waits, at } = setup(
      { docs: {}, make: (tf) => ({ doc: doc(tf) }) },
      { bars: { d1: BARS_DOC } },
    );
    const seen: string[] = [];
    c.subscribe((s) => {
      if (s.phase === 'ready' && s.switcher) seen.push(`${s.switcher.current}:${s.switcher.busy}`);
    });
    await c.load('d1');
    expect(waits).toEqual([450]);
    expect(calls().slice(0, 2)).toEqual([
      'GET d1/bars?timeframe=4h',
      'PUT d1/bars-frames?timeframe=4h',
    ]);
    // 5 分足を一度見せてから替えない（初めから 4 時間足を取っている形）
    expect(seen[0]).toBe('4h:make');
    expect(at()).toMatchObject({ shown: '4h', base: '5m', busy: null, fresh: true });
    await c.pick('5m');
    expect(at()).toMatchObject({ shown: '5m', fresh: false });
  });

  it('とどまる前に閉じた → 作る要求を送らない', async () => {
    const { fake, calls } = setup({ docs: {} }, { bars: { d1: BARS_DOC } });
    const c = createBarsController({
      request: createRequest(fake.api),
      wait: async () => c.dispose(),
    });
    await c.load('d1');
    expect(calls()).toEqual(['GET d1/bars?timeframe=4h']);
  });

  it('4 時間足を取れなければ、今ある足を見せて理由。もう取れないと分かっていれば要求しない', async () => {
    const none = setup(
      { docs: {}, make: () => ({ reason: 'noBars' }) },
      { bars: { d1: BARS_DOC } },
    );
    await none.c.load('d1');
    expect(none.at()).toMatchObject({
      shown: '5m',
      current: '5m',
      note: { tf: '4h', reason: 'noBars' },
    });
    const known = setup({ docs: {}, none: { '4h': 'noSymbol' } }, { bars: { d1: BARS_DOC } });
    await known.c.load('d1');
    expect(known.at()).toMatchObject({ shown: '5m', busy: null, note: null });
    expect(known.calls().filter((x) => x.startsWith('PUT'))).toEqual([]);
  });

  it('時間足を知らない API の応答（frames なし）→ 切り替えなしで、その足を描く', async () => {
    const { c } = setup({ docs: {} }, { bars: { d1: BARS_DOC }, frames: {} });
    await c.load('d1');
    const s = c.getState();
    expect(s.phase === 'ready' && s.switcher).toBeUndefined();
  });
});

describe('選ぶ（AC-2・AC-10）', () => {
  it('取れる時間足 → PUT 1 本。2 度目は要求なし', async () => {
    const { c, calls, at } = setup({ docs: {}, make: (tf) => ({ doc: doc(tf) }) });
    await c.load('d1');
    await c.pick('1d');
    expect(at()).toMatchObject({ shown: '1d', fresh: true });
    await c.pick('4h');
    await c.pick('1d');
    expect(calls().filter((x) => x.startsWith('PUT'))).toEqual(['PUT d1/bars-frames?timeframe=1d']);
  });

  it('取れない時間足 → 要求せずに理由・今の足のまま。ほかの足を選ぶと理由は消える', async () => {
    const { c, calls, at } = setup({ docs: { '1h': doc('1h') }, none: { '5m': 'noBars' } });
    await c.load('d1');
    await c.pick('5m');
    expect(at()).toMatchObject({
      shown: '4h',
      current: '4h',
      note: { tf: '5m', reason: 'noBars' },
    });
    expect(calls().filter((x) => x.startsWith('PUT'))).toEqual([]);
    await c.pick('1h');
    expect(at().note).toBeNull();
    await c.pick('5m');
    c.dismissNote();
    expect(at().note).toBeNull();
  });

  it('一時の失敗は理由を出して元の足へ戻り、もう一度選ぶと取り直す', async () => {
    let ok = false;
    const { c, at } = setup({
      docs: {},
      make: (tf) => (ok ? { doc: doc(tf) } : { reason: 'unavailable' }),
    });
    await c.load('d1');
    await c.pick('1h');
    expect(at()).toMatchObject({ shown: '4h', current: '4h', note: { reason: 'unavailable' } });
    ok = true;
    await c.pick('1h');
    expect(at()).toMatchObject({ shown: '1h', note: null });
  });

  it('混んでいる（busy）→ 間を空けて決まった回数だけ取り直す。1 日の上限（budget）は取り直さない', async () => {
    const busy = setup({ docs: {}, make: () => ({ reason: 'busy' }) });
    await busy.c.load('d1');
    await busy.c.pick('1h');
    expect(busy.calls().filter((x) => x.startsWith('PUT'))).toHaveLength(FRAME_BUSY_TRIES);
    expect(busy.at().note).toEqual({ tf: '1h', reason: 'busy' });
    const cap = setup({ docs: {}, make: () => ({ reason: 'budget' }) });
    await cap.c.load('d1');
    await cap.c.pick('1h');
    expect(cap.calls().filter((x) => x.startsWith('PUT'))).toHaveLength(1);
    expect(cap.at().note).toEqual({ tf: '1h', reason: 'budget' });
  });

  it('続けて別の時間足を選ぶ: 最後に選んだ足だけが出る。先の答えは捨てずに次に使う。同じ足の 2 度押しは 1 本', async () => {
    const { fake, c, calls, at } = setup({ docs: {}, make: (tf) => ({ doc: doc(tf) }) });
    await c.load('d1');
    fake.hold();
    const a = c.pick('1h');
    const a2 = c.pick('1h');
    const b = c.pick('1d');
    fake.release();
    await Promise.all([a, a2, b]);
    expect(at()).toMatchObject({ shown: '1d', current: '1d', busy: null });
    const puts = calls().filter((x) => x.startsWith('PUT'));
    expect(puts).toHaveLength(2);
    await c.pick('1h');
    expect(at().shown).toBe('1h');
    expect(calls().filter((x) => x.startsWith('PUT'))).toHaveLength(2);
  });

  it('行き来して同じ時間足を何度選んでも、作る要求は 1 本ずつ（#441 のレビュー N2）', async () => {
    const { fake, c, calls, at } = setup({ docs: {}, make: (tf) => ({ doc: doc(tf) }) });
    await c.load('d1');
    fake.hold();
    const picks = Array.from({ length: 5 }, () => [c.pick('5m'), c.pick('15m')]).flat();
    expect(calls().filter((x) => x.startsWith('PUT'))).toEqual([
      'PUT d1/bars-frames?timeframe=5m',
      'PUT d1/bars-frames?timeframe=15m',
    ]);
    fake.release();
    await Promise.all(picks);
    expect(at()).toMatchObject({ shown: '15m', current: '15m', busy: null });
    await c.pick('5m');
    expect(calls().filter((x) => x.startsWith('PUT'))).toHaveLength(2);
  });

  it('混んでいる間にほかの時間足へ移ったら、取り直しをやめる', async () => {
    const box: { c?: ReturnType<typeof setup>['c'] } = {};
    const made: string[] = [];
    const s = setup({
      docs: {},
      make: (tf) => {
        made.push(tf);
        if (tf === '5m') void box.c?.pick('4h');
        return { reason: 'busy' };
      },
    });
    box.c = s.c;
    await s.c.load('d1');
    await s.c.pick('5m');
    expect(made).toEqual(['5m']);
    expect(s.at()).toMatchObject({ shown: '4h', busy: null, note: null });
  });

  it('取っている間に保存してある足へ戻れる・別の取引を開いたら前の答えは写さない', async () => {
    const { fake, c, at } = setup({ docs: {}, make: (tf) => ({ doc: doc(tf) }) });
    await c.load('d1');
    fake.hold();
    const p = c.pick('1h');
    expect(at()).toMatchObject({ current: '1h', busy: 'make' });
    await c.pick('4h');
    expect(at()).toMatchObject({ shown: '4h', current: '4h', busy: null });
    c.dispose();
    fake.release();
    await p;
    expect(at().shown).toBe('4h');
  });

  it('通信の失敗も理由つきで元の足へ', async () => {
    const { c, at } = setup({ docs: {} }, { fail: { 'PUT /api/trades/bars-frames': 'throw' } });
    await c.load('d1');
    for (const tf of ['1h', '1d'] as Timeframe[]) {
      await c.pick(tf);
      expect(at()).toMatchObject({ shown: '4h', note: { tf, reason: 'unavailable' } });
    }
  });
});
