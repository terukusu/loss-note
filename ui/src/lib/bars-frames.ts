// 当時の足のチャートの時間足の切り替え（#441・設計書 C131・ADR-0038）の純関数。DOM・通信なし。
// - 並びは 5分・15分・1時間・4時間・日足。開いたときは 4 時間足（取引の時間足・前に選んだ時間足によらない。オーナー 2026-12-29）
// - 状態は API が決める（GET …/bars?timeframe= の frames）: saved = 保存してある / ready = 選ぶと取りに行く / none = 取れない（理由つき）
import { TIMEFRAMES, type Timeframe } from '../../../core/trade';
import { TIMEFRAME_NAME } from './reasons';

export const FRAMES = ['5m', '15m', '1h', '4h', '1d'] as const;
export type Frame = (typeof FRAMES)[number];
export const DEFAULT_FRAME: Frame = '4h';

/** 切り替えの文字（幅 360px で 5 つが 1 行に入る短い形。読み上げは TIMEFRAME_NAME） */
export const FRAME_LABEL: Readonly<Record<Frame, string>> = {
  '5m': '5分',
  '15m': '15分',
  '1h': '1時間',
  '4h': '4時間',
  '1d': '日足',
};

export type FrameReason =
  | 'noSymbol'
  | 'noBars'
  | 'priceMismatch'
  | 'noBarAtTime'
  | 'forming'
  | 'unavailable'
  | 'busy'
  | 'budget';
const REASONS: readonly FrameReason[] = [
  'noSymbol',
  'noBars',
  'priceMismatch',
  'noBarAtTime',
  'forming',
  'unavailable',
  'busy',
  'budget',
];

export interface FrameState {
  readonly state: 'saved' | 'ready' | 'none';
  readonly reason?: FrameReason;
}
export type FrameStates = Readonly<Record<Frame, FrameState>>;

export const isFrame = (v: unknown): v is Frame =>
  typeof v === 'string' && (FRAMES as readonly string[]).includes(v);
const isTimeframe = (v: unknown): v is Timeframe =>
  typeof v === 'string' && (TIMEFRAMES as readonly string[]).includes(v);

/** 応答の frames の検査（無い・形が違えば null = 切り替えを出さない。知らない理由は noBars の文で言う） */
export function parseFrames(json: unknown): FrameStates | null {
  const src = (json as { frames?: unknown } | null)?.frames;
  if (typeof src !== 'object' || src === null) return null;
  const out: Partial<Record<Frame, FrameState>> = {};
  for (const tf of FRAMES) {
    const f = (src as Record<string, unknown>)[tf] as
      | { state?: unknown; reason?: unknown }
      | undefined;
    if (f?.state === 'saved' || f?.state === 'ready') out[tf] = { state: f.state };
    else if (f?.state === 'none') {
      out[tf] = { state: 'none', reason: REASONS.find((r) => r === f.reason) ?? 'noBars' };
    } else return null;
  }
  return out as FrameStates;
}

/** 応答の tried（今取れなかった一時の理由。無ければ null） */
export function parseTried(json: unknown): FrameReason | null {
  const t = (json as { tried?: unknown } | null)?.tried;
  return t === undefined ? null : (REASONS.find((r) => r === t) ?? 'unavailable');
}

/** 選べない・取れなかった理由の 1 行（図の時刻の帯に重ねる = 足を隠さない。幅 360 で 1 行に収まる 21 字まで） */
export function frameNoteText(tf: Timeframe, reason: FrameReason): string {
  const name = TIMEFRAME_NAME[tf];
  switch (reason) {
    case 'noSymbol':
      return 'ほかの時間足は取れません';
    case 'noBars':
      // 短い時間足ほど、さかのぼれる期間が短い
      return tf === '4h' || tf === '1d'
        ? `${name}のデータがありません`
        : `${name}は、古い取引では取れません`;
    case 'priceMismatch':
      return `${name}の価格が、取引と合いません`;
    case 'noBarAtTime':
      return `取引の時刻の${name}がありません`;
    case 'forming':
      return `決済の${name}は、まだ途中です`;
    case 'budget':
      return '今日の上限です。次の朝 9 時から選べます';
    case 'busy':
      return '少し待つと、また選べます';
    case 'unavailable':
      return `取れませんでした。もう一度選べます`;
  }
}

/** 切り替えの 1 つ */
export interface FrameTab {
  readonly tf: Timeframe;
  readonly label: string;
  readonly name: string;
  readonly current: boolean;
  /** 取れない（押すと理由。disabled にしない = 理由を読む道を残す） */
  readonly off: boolean;
}

/**
 * 切り替えの並び。states が null（読み込み中・時間足を返さない API）なら全部を選べる形で出す。初めの 1 枚が 5 つの外の時間足
 * （30 分足・週足などの前からのチャート）のときだけ、戻れるように先頭に足す
 */
export function frameTabs(
  states: FrameStates | null,
  current: Timeframe,
  base: Timeframe | null,
): readonly FrameTab[] {
  const tab = (tf: Timeframe, label: string, off: boolean): FrameTab => ({
    tf,
    label,
    name: TIMEFRAME_NAME[tf],
    current: tf === current,
    off,
  });
  const extra = base !== null && !isFrame(base) ? [tab(base, shortName(base), false)] : [];
  return [
    ...extra,
    ...FRAMES.map((tf) =>
      tab(tf, FRAME_LABEL[tf], states?.[tf].state === 'none' && tf !== current),
    ),
  ];
}

/** 取れないと確定した理由（取引か取得元が変わらない限り、選んでも同じ） */
const SETTLED: ReadonlySet<FrameReason> = new Set([
  'noSymbol',
  'noBars',
  'priceMismatch',
  'noBarAtTime',
]);

/** 見せられる時間足が今の 1 つだけで、ほかは取れないと確定しているか（切り替えの列を出さず、時間足の名前だけを書く） */
export const onlyFrame = (states: FrameStates | null, current: Timeframe): boolean =>
  states !== null &&
  FRAMES.every((tf) => {
    const s = states[tf];
    return (
      tf === current || (s.state === 'none' && s.reason !== undefined && SETTLED.has(s.reason))
    );
  });

const shortName = (tf: Timeframe) => TIMEFRAME_NAME[tf].replace(/ /g, '').replace(/足$/, '');

export const asTimeframe = (v: unknown): Timeframe | null => (isTimeframe(v) ? v : null);
