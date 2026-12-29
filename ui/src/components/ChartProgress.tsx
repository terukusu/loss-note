// 取り込んだ取引のチャートを裏で作っている間と結果（#439・設計書 C130・ui-guidelines 10.7）。hook を持たない。
// - ChartProgress: 取り込みの保存の後のカード。足の列が左から 1 件ずつ埋まり（できた = 塗り・アプリで作れない = 輪郭・作れなかった =
//   斜線。一覧の印と同じ形）、残りは薄い波。文は「チャートを作っています 3 / 20 件」→「チャート 17 件できました」と状態ごとの 1 行。
//   止まったら残りの件数と ［続きを作る］
// - ChartStatusLine: 取引の一覧の上の 1 行。作っている間 = 進み具合と細い線 / 止まった = 残りと ［続きを作る］ / ほか = アプリで作れない件数と、押すと
//   該当の行へ移る、取引と合わない・もう一度作れる件数。何も無ければ出さない
// 読み上げは始まりと終わりだけ（件数が替わるたびに読まない）
import '../styles/chart-progress.css';
import {
  CHART_MARKS_INFO,
  CHART_PROGRESS_INFO,
  CHART_RESUME,
  type ChartCount,
  type ChartMark,
  chartProgressNotes,
  chartProgressText,
  chartResultText,
  chartsLeftText,
} from '../lib/chart-mark';
import { type ChartQueueState, chartsLeft } from '../lib/chart-queue';
import { Button } from './Button';
import { Icon, type IconName } from './Icon';
import { InfoTip } from './InfoTip';
import { WaitDots, WaitSpin } from './Waiting';

export const CHART_MARK_ICON: Readonly<Record<ChartMark, IconName>> = {
  made: 'candle',
  cannot: 'candleWait',
  mismatch: 'candleNone',
  failed: 'candleNone',
};

/** 影の足（始値・終値・高値・安値。0〜100。架空の形） */
const SHAPE: readonly (readonly [number, number, number, number])[] = [
  [16, 40, 48, 8],
  [40, 24, 52, 14],
  [24, 52, 62, 18],
  [52, 76, 86, 44],
  [76, 56, 84, 46],
  [56, 82, 94, 48],
  [82, 60, 90, 50],
  [60, 38, 68, 28],
  [38, 58, 68, 30],
  [58, 32, 66, 22],
  [32, 50, 60, 24],
  [50, 74, 84, 42],
];
const PITCH = 12;
const BODY = 7;
/** 足の列の本数の上限（件数が多いときは割合で埋める） */
export const PROGRESS_CANDLES = 24;

/** i 本目の足の見え方（取引と合わない = 一覧の印と同じ斜線。件数が少なければ 1 本 = 1 件、多ければ割合） */
export function candleLooks(
  s: ChartQueueState,
): readonly (Exclude<ChartMark, 'mismatch'> | 'moving')[] {
  const n = Math.min(Math.max(s.total, 1), PROGRESS_CANDLES);
  const at = (k: number) => Math.round((k / Math.max(s.total, 1)) * n);
  const made = at(s.made);
  const cannot = at(s.made + s.cannot);
  const failed = at(s.made + s.cannot + s.mismatch + s.failed);
  return Array.from({ length: n }, (_, i) =>
    i < made ? 'made' : i < cannot ? 'cannot' : i < failed ? 'failed' : 'moving',
  );
}

export function ChartProgress({
  state: s,
  onResume,
}: {
  readonly state: ChartQueueState;
  readonly onResume?: (() => void) | undefined;
}) {
  if (s.total === 0) return null;
  const looks = candleLooks(s);
  const width = looks.length * PITCH;
  const result = chartResultText(s);
  const notes = s.running ? chartProgressNotes(s) : result.rest;
  // 通信が届かない間・止まった後は波を止める（進んでいるように見せない）
  const still = !s.running || s.paused === 'network';
  return (
    <section
      class={still ? 'chartprog chartprog--still' : 'chartprog'}
      aria-label="チャートの作成"
      aria-busy={s.running ? 'true' : undefined}
    >
      <svg
        class="chartprog__art"
        viewBox={`0 0 ${width} 100`}
        width={width}
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        {looks.map((look, i) => {
          const [o, c, h, l] = SHAPE[i % SHAPE.length] as (typeof SHAPE)[number];
          const x = i * PITCH + PITCH / 2;
          const top = 100 - Math.max(o, c);
          const tall = Math.abs(o - c);
          return (
            <g key={i} class={`chartprog__candle chartprog__candle--${look}`}>
              <path
                class="chartprog__wick"
                d={`M${x} ${100 - h}V${top}M${x} ${top + tall}V${100 - l}`}
              />
              <rect x={x - BODY / 2} y={top} width={BODY} height={tall} />
              {look === 'failed' ? (
                <path d={`M${x - BODY / 2 - 1.5} ${100 - l}L${x + BODY / 2 + 1.5} ${100 - h}`} />
              ) : null}
            </g>
          );
        })}
      </svg>
      <div class="chartprog__text">
        <div class="chartprog__head">
          <p class="chartprog__title num" id={CHART_PROGRESS_TITLE_ID} tabIndex={-1}>
            {s.running ? (
              <>
                {chartProgressText(s)}
                {still ? null : <WaitDots />}
              </>
            ) : (
              result.title
            )}
          </p>
          <InfoTip {...CHART_PROGRESS_INFO} />
        </div>
        {notes.map((t) => (
          <p key={t} class="chartprog__note num">
            {t}
          </p>
        ))}
        {s.halted && onResume ? (
          <Button id={CHART_RESUME_ID} variant="secondary" onClick={onResume}>
            {CHART_RESUME}
          </Button>
        ) : null}
      </div>
      <p class="sr-only" role="status">
        {s.running ? 'チャートを作っています' : [result.title, ...result.rest].join('、')}
      </p>
    </section>
  );
}

export const CHART_RESUME_ID = 'charts-resume';
/** ［続きを作る］ を押すとボタンが消えるので、フォーカスを移す状態の文（カードの題・一覧の 1 行） */
export const CHART_PROGRESS_TITLE_ID = 'charts-progress-title';
export const CHART_LINE_ID = 'trades-charts';

export function ChartStatusLine({
  queue,
  counts,
  onResume,
  onFailed,
}: {
  readonly queue: ChartQueueState | null;
  readonly counts: readonly ChartCount[];
  readonly onResume?: (() => void) | undefined;
  readonly onFailed?: ((mark: 'mismatch' | 'failed') => void) | undefined;
}) {
  if (queue?.running) {
    return (
      <div class="chartline chartline--making num" id={CHART_LINE_ID} tabIndex={-1}>
        <span class="chartline__item">
          {queue.paused === 'network' ? null : <WaitSpin />}
          {chartProgressText(queue)}
        </span>
        {queue.paused === 'network' ? <span>{chartProgressNotes(queue)[0]}</span> : null}
        <svg
          class="chartline__bar"
          viewBox="0 0 100 2"
          preserveAspectRatio="none"
          aria-hidden="true"
          focusable="false"
        >
          <rect
            class="chartline__barfill"
            width={Math.round((1 - chartsLeft(queue) / queue.total) * 100)}
            height="2"
          />
        </svg>
      </div>
    );
  }
  const halted = queue?.halted === true;
  if (!halted && counts.length === 0) return null;
  return (
    <div class="chartline num" id={CHART_LINE_ID} tabIndex={-1}>
      <span class="chartline__item">
        チャート
        <InfoTip {...CHART_MARKS_INFO} />
      </span>
      {halted ? (
        <span class="chartline__item">
          {chartsLeftText(chartsLeft(queue))}
          <button type="button" class="chartline__go" id={CHART_RESUME_ID} onClick={onResume}>
            {CHART_RESUME}
          </button>
        </span>
      ) : null}
      {counts.map((c) =>
        c.mark !== 'cannot' && onFailed ? (
          <button
            key={c.mark}
            type="button"
            class="chartline__item chartline__go"
            id={`trades-charts-${c.mark}`}
            onClick={() => onFailed(c.mark as 'mismatch' | 'failed')}
          >
            <Icon name={CHART_MARK_ICON[c.mark]} class="chartmark" />
            {c.text}
            <Icon name="chevron" />
          </button>
        ) : (
          <span key={c.mark} class="chartline__item">
            <Icon name={CHART_MARK_ICON[c.mark]} class="chartmark" />
            {c.text}
          </span>
        ),
      )}
    </div>
  );
}
