// 保有中の含み損益（#445・設計書 C138）の計算に使う時間足を選ぶ純関数。DOM・通信なし。
// - 決済まで届く、いちばん短い時間足。見ている時間足には依らない = 切り替えても最大が変わらない
// - 保存してある足は、届くかを読んだ後に確かめる。まだ保存していない足は、取れる範囲（1 つの時間足で 2,000 本・エントリーの前 450 本から。
//   API の bar_frames.window と同じ式）が決済まで届くときだけ候補にする
import type { Hold } from '../../../core/open-pnl';
import type { Timeframe } from '../../../core/trade';
import { BAR_MS, type BarsData } from './bars-chart';
import { FRAMES, type FrameStates, isFrame } from './bars-frames';

/** 使う足（bars-controller.ts の finest の結果）。missed = それより短い足が、通信・混雑などで今は読めなかった（データが無いのとは違う） */
export interface Finest {
  readonly data: BarsData | null;
  readonly missed: boolean;
}

/** API の bar_frames.MAX_FRAME_BARS と、エントリーの前に取る本数 slicing.KEEP_BEFORE */
const MAX_FRAME_BARS = 2000;
const KEEP_BEFORE = 450;

/** 新しく取る足が決済まで届くか */
export function reachesExit(tf: Timeframe, hold: Hold): boolean {
  const step = BAR_MS[tf];
  const start = hold.entry - (hold.entry % step) - (KEEP_BEFORE + 1) * step;
  return hold.exit < start + MAX_FRAME_BARS * step;
}

export interface FrameChoice {
  readonly tf: Timeframe;
  /** saved = 読むだけ / ready = 相場データから取る */
  readonly how: 'saved' | 'ready';
}

/** 試す順（短い順）。states が無い API では初めの 1 枚だけ */
export function pnlFrames(
  states: FrameStates | null,
  base: Timeframe,
  hold: Hold,
): readonly FrameChoice[] {
  const out: FrameChoice[] = isFrame(base) && states ? [] : [{ tf: base, how: 'saved' }];
  if (states) {
    for (const tf of FRAMES) {
      const { state } = states[tf];
      if (state === 'saved' || (state === 'ready' && reachesExit(tf, hold)))
        out.push({ tf, how: state });
    }
  }
  return out.sort((a, b) => BAR_MS[a.tf] - BAR_MS[b.tf]);
}
