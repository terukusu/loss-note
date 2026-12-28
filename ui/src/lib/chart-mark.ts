// 取引のチャート（足のデータから描くもの。C110）の状態の印と、裏で作る列の文（#439・設計書 C130）の純関数。DOM・通信なし。
// 印は 4 つ: made = ある / waiting = 作成待ち（いま作れるデータが無い）/ mismatch = 取ったデータが取引と合わない（価格・通貨・時刻。
// 入力違いなら直せば作れる）/ failed = 作れなかった（取引を開くと理由と次にすることが分かる）。
// 頼んでいない取引・作れない取引（エントリーの時刻が無い）は印なし。判定・R・集計に入らない
import type { BarsRequest, BarsRequestFailureReason, StoredTrade } from '../../../core/record';
import { barsRequestState, FAILURE_FIX, TRY_PRESS } from './bars-request';
import { type ChartQueueState, chartsLeft } from './chart-queue';

export type ChartMark = 'made' | 'waiting' | 'mismatch' | 'failed';

export function chartMarkOf(t: StoredTrade): ChartMark | null {
  if (t.bars !== undefined) return 'made';
  const s = barsRequestState(t);
  if (s?.kind !== 'failed' && s?.kind !== 'requested') return null;
  const reason = s.kind === 'failed' ? s.reason : s.tried;
  // 直す場所のある理由（bars-request.ts の FAILURE_FIX）は、データが無いものとも作れなかったものとも分ける
  if (reason && FAILURE_FIX[reason as BarsRequestFailureReason] !== undefined) return 'mismatch';
  if (s.kind === 'failed') return 'failed';
  // 待っても替わらず、本人が押せば作れるもの（取得の失敗・決済の足が確定していない・歯止め）は作れなかったに数える
  return s.tried !== undefined && TRY_PRESS[s.tried] !== undefined ? 'failed' : 'waiting';
}

/** 行の読み上げの名前に足す文字 */
export const CHART_MARK_NAME: Readonly<Record<ChartMark, string>> = {
  made: 'チャートあり',
  waiting: 'チャート作成待ち',
  mismatch: 'チャートのデータが取引と合いません',
  failed: 'チャートを作れませんでした',
};

/** 裏で作った結果を、読み込み済みの取引に写す（結果のほうが新しいときだけ） */
export function withChartResult(t: StoredTrade, result: StoredTrade | undefined): StoredTrade {
  if (result === undefined || t.bars !== undefined || result.updatedAt <= t.updatedAt) return t;
  const { barsRequest: _r, chartNow: _n, chartAuto: _a, ...rest } = t;
  return {
    ...rest,
    updatedAt: result.updatedAt,
    ...(result.bars ? { bars: result.bars } : {}),
    ...(result.barsRequest ? { barsRequest: result.barsRequest } : {}),
    ...(result.chartNow ? { chartNow: true } : {}),
  };
}

/** 応答の印と足の要約を写した後の印（画面で押した結果を列に知らせる） */
export function chartMarkWith(
  t: StoredTrade,
  req: BarsRequest | null,
  bars: StoredTrade['bars'] | null,
): ChartMark | null {
  const { barsRequest: _r, bars: _b, ...rest } = t;
  return chartMarkOf({
    ...rest,
    ...(req ? { barsRequest: req } : {}),
    ...(bars ? { bars } : {}),
  });
}

/** 一覧の印。送れないまま終わった取引は、印が無くても、理由の無い作成待ちでも、作れなかった（カードの件数と同じ） */
export function listMarkOf(t: StoredTrade, unsent: boolean): ChartMark | null {
  const mark = chartMarkOf(t);
  const open = mark === null || (mark === 'waiting' && t.barsRequest?.tried?.reason === undefined);
  return unsent && open ? 'failed' : mark;
}

export interface ChartCount {
  readonly mark: Exclude<ChartMark, 'made'>;
  readonly text: string;
}

/** 一覧の上の件数（作成待ち・取引と合わない・作れなかった。0 件は出さない）。more = 続きがある（読み込んだ分だけの数なので「以上」） */
export function chartCounts(
  marks: readonly (ChartMark | undefined)[],
  more: boolean,
): readonly ChartCount[] {
  const item = (mark: ChartCount['mark'], name: string) => {
    const n = marks.filter((m) => m === mark).length;
    return n === 0 ? [] : [{ mark, text: `${name} ${n} 件${more ? '以上' : ''}` }];
  };
  return [
    ...item('waiting', '作成待ち'),
    ...item('mismatch', '取引と合わない'),
    ...item('failed', '作れなかった'),
  ];
}

/** 作っている間の文「チャートを作っています 3 / 20 件」（今が何件目か） */
export function chartProgressText(s: ChartQueueState): string {
  const done = s.total - chartsLeft(s);
  return `チャートを作っています ${Math.min(done + 1, s.total)} / ${s.total} 件`;
}

/** 作っている間の添え（2 行。それぞれ幅 360 で 1 行に収まる長さ） */
export function chartProgressNotes(s: ChartQueueState): readonly string[] {
  if (s.paused === 'network') return ['通信できません。つながると続けます', CHART_GO_ON];
  if (s.paused === 'busy') return ['少し間を空けて、続きを作ります', CHART_GO_ON];
  return [CHART_GO_ON, 'アプリを開いている間、続けて作ります'];
}
const CHART_GO_ON = '待たずに先へ進めます';

export const CHART_RESUME = '続きを作る';
export const chartsLeftText = (n: number) => `${n} 件はまだ作っていません`;

/** 保存の後のカードの「i」（常に見える文は 2 行まで。閉じたときと結果の見方はここ） */
export const CHART_PROGRESS_INFO = {
  id: 'info-charts-progress',
  label: 'チャートの自動作成',
  body: [
    'アプリを開いている間、答えを入れる順に 1 件ずつ作ります。ほかの画面へ移っても続き、開いた取引は先に作ります。',
    'アプリを閉じると止まります。残りは、取引を開くと作れます。',
    '「いま作れるデータがありません」は、対応するデータの無い銘柄や時期の取引です。取引を開くと理由が分かります。',
    '「取引と合いません」は、取ったデータの価格・通貨・時刻がその取引と違うものです。入力や銘柄の設定の違いなら、開いて直すと作れます。',
  ],
} as const;

/** 一覧の件数の行の「i」（印の見方） */
export const CHART_MARKS_INFO = {
  id: 'info-charts-marks',
  label: 'チャートの印',
  body: [
    '塗ったローソク足: チャートがあります。',
    '輪郭だけのローソク足: 作成待ちです。いま作れるデータがありません。',
    '斜線の入ったローソク足: 作れなかったか、データの価格・通貨・時刻が取引と合いません。取引を開くと理由と、次にすることが分かります。',
  ],
} as const;

/** 終わった・止まった後の文（見出しと、状態ごとに 1 行）。事実だけを言い、いつ作るかは約束しない */
export function chartResultText(s: ChartQueueState): {
  readonly title: string;
  readonly rest: readonly string[];
} {
  const left = chartsLeft(s);
  return {
    title:
      s.made > 0
        ? `チャート ${s.made} 件できました`
        : left > 0
          ? 'チャートの作成が止まりました'
          : 'チャートは作れませんでした',
    rest: [
      ...(s.waiting > 0 ? [`${s.waiting} 件はいま作れるデータがありません`] : []),
      ...(s.mismatch > 0 ? [`${s.mismatch} 件は取引と合いません（開くと直せます）`] : []),
      ...(s.failed > 0 ? [`${s.failed} 件は取引を開くと作り直せます`] : []),
      ...(left > 0 ? [chartsLeftText(left)] : []),
    ],
  };
}
