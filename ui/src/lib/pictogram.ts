// 判定のピクトグラムと、決済までの行動の答えの札の絵の選び方（#68・設計書 C97）。
// 判定の絵は損益ではなく「値動きと LC の関係」を、同じ判定のカードの LC の物差し（core/ruler.ts・lib/ruler-view.ts。C66）と同じ
// 事実から描く: LC が無い（価格の図）/ LC を広げた（広げた後の LC の点）/ 決済が LC を越えた（overshootR）/ LC の内で終わった。
// 判定の段は色のクラスだけに使う。LC の内で終わった崩れ（過剰リスク・時間足・ナンピン・金額ありきの LC など）は、値動きを
// 計画どおりと同じ位置に描き、線を段の塗りの破線にする（LC を越えたようには描かない）。勝ちを上向きの良い絵にしない: 危ない勝ちは
// 広げた LC・段の破線・LC の無い線のどれかで、計画どおりの勝ちと形を分ける（C59）。
// 色は持たない（線は文字の色、崩れの線だけ判定の段の塗り。CSS が段のクラスで決める。P2・C66）。
// 形は L（買い）で描き、S（売り）は上下を反転する（チャートで見た値動きの向きと合わせる）
import type { Judgment } from '../../../core/judge';
import type { NoLcRuler, Ruler } from '../../../core/ruler';
import type { LcMove, Side, TimeframeChange } from '../../../core/trade';
import { badgeModel, type Tier } from './badge';

/** 判定の絵の名前（C97 の表） */
export type GradePictoName =
  | 'stopAtLc'
  | 'cutEarly'
  | 'planWin'
  | 'keptLcLoss'
  | 'keptLcCut'
  | 'keptLcWin'
  | 'pastLc'
  | 'widenLoss'
  | 'widenWin'
  | 'noLcLoss'
  | 'noLcWin';

/** 判定の絵の箱（幅 × 高さ。SVG の viewBox） */
export const GRADE_PICTO_BOX = { width: 48, height: 32 } as const;

/**
 * 判定の絵の線（viewBox 48 × 32・L の向き = 上が値上がり）。
 * lc = LC の線（無い = LC なし）、plannedLc = 広げる前の決めた LC（破線）、path = 値動きの線（文字の色）、
 * breach = 崩れの線（段の塗り。LC を越えた区間・LC なしの値動き）、offPath = LC の内で終わった崩れの値動き（段の塗りの破線）、
 * arrow = 段の塗りの矢印（広げた向き・下げ続けた）、end = 終わりの点（決済）
 */
export interface GradePictoShape {
  readonly lc?: string;
  readonly plannedLc?: string;
  readonly path: readonly string[];
  readonly breach?: string;
  readonly offPath?: string;
  readonly arrow?: string;
  readonly end?: readonly [number, number];
}

const LOSS_TO_LC = 'M4 9 11 13 17 10 27 18 33 15.5 40 24';
const LOSS_EARLY = 'M4 9 11 13 17 10 25 16.5 31 14 37 18';
const WIN = 'M4 19 11 21 19 13.5 26 16 35 8 43 5';

export const GRADE_PICTO_SHAPES: Readonly<Record<GradePictoName, GradePictoShape>> = {
  // 決めた LC の線でちょうど止まる（A）
  stopAtLc: { lc: 'M3 24H45', path: [LOSS_TO_LC], end: [40, 24] },
  // LC の手前で切った負け（LC の線の上で終わる）
  cutEarly: { lc: 'M3 24H45', path: [LOSS_EARLY], end: [37, 18] },
  // LC の線に触れずに上げて終わる（計画どおりの勝ち）
  planWin: { lc: 'M3 27H45', path: [WIN], end: [43, 5] },
  // LC の内で終わった崩れの負け（LC でちょうど止まる・手前で切る）: 値動きは計画どおりと同じ位置で、線を段の塗りの破線に
  keptLcLoss: { lc: 'M3 24H45', path: [], offPath: LOSS_TO_LC, end: [40, 24] },
  keptLcCut: { lc: 'M3 24H45', path: [], offPath: LOSS_EARLY, end: [37, 18] },
  // LC の内で終わった崩れの勝ち（危ない勝ち。過剰リスク・時間足・ナンピンなど）: 上げるが線は段の塗りの破線（C59）
  keptLcWin: { lc: 'M3 27H45', path: [], offPath: WIN, end: [43, 5] },
  // 決済が決めた LC を越えた（越えた区間が崩れ）
  pastLc: {
    lc: 'M3 19H45',
    path: ['M4 6 11 10 17 8 25 15 28 19'],
    breach: 'M28 19 33 25 40 28',
    end: [40, 28],
  },
  // LC を広げて負け: 決めた LC（破線）を越え、広げた後の LC で終わる。広げた向きの矢印
  widenLoss: {
    plannedLc: 'M3 15H45',
    lc: 'M3 26H45',
    path: ['M4 5 11 9 17 7 23 13 25 15'],
    breach: 'M25 15 31 21 37 26',
    arrow: 'M44 17.5v6M42 21.5l2 2.5 2-2.5',
    end: [37, 26],
  },
  // LC を広げて勝ち（危ない勝ち）: 決めた LC（破線）と広げた後の LC・広げた向きの矢印。値動きは越えたとは描かない（C59）
  widenWin: {
    plannedLc: 'M3 23H45',
    lc: 'M3 29H45',
    path: ['M4 17 11 19 19 12.5 26 15 35 7 41 4'],
    arrow: 'M44 23.5v3.5M42.2 25.2l1.8 2 1.8-2',
    end: [41, 4],
  },
  // LC なしの負け: LC の線が無く、下の端まで下げ続ける（全体が崩れの線）
  noLcLoss: {
    path: [],
    breach: 'M4 5 11 9 17 7 26 17 32 15 43 28',
    arrow: 'M38.4 27.2 43 28 43.1 23.3',
  },
  // LC なしの勝ち（危ない勝ち）: LC の線が無く、上げた値動きの全体が崩れの線（C59）
  noLcWin: {
    path: [],
    breach: 'M4 22 11 24 19 17 26 19 35 10 43 6',
    end: [43, 6],
  },
};

/** 絵の決め方の入力（判定のカードの要約と同じもの） */
export interface GradePictoInput {
  readonly judgment: Pick<Judgment, 'grade' | 'reasons'> | null | undefined;
  /** 向き（判定の出る取引はいつも持つ。無い = 判定なしの振り返り待ち。#377） */
  readonly side: Side | undefined;
  /** LC の物差し（同じ判定のカードの物差しと同じ事実。無ければ理由から決める） */
  readonly ruler?: Ruler | NoLcRuler | undefined;
  /** LC の価格が無い取引（「最大損失まで」は false。Summary.noLc） */
  readonly noLc?: boolean | undefined;
}

export interface GradePicto {
  readonly name: GradePictoName;
  /** 判定の段（崩れの線の色のクラス） */
  readonly tier: Tier;
  /** S（売り）は上下を反転する */
  readonly flip: boolean;
  /** LC を入る前に決めていない（物差しの「−1R（後から）」と同じ。LC の線を破線にする） */
  readonly lcLate: boolean;
}

/** 決済が LC でちょうど止まったとみなす R（−1R から 0.05R の内。丸めの R の表示 −1.0R と同じ幅） */
const AT_LC_R = -0.95;

/** 判定と物差し → 絵（判定なし・判定が出ていない間は null = 出さない）。C97 の表 */
export function gradePictoOf(x: GradePictoInput): GradePicto | null {
  const grade = x.judgment?.grade;
  if (grade === undefined || grade === null) return null;
  const tier = badgeModel(grade).tier;
  const win = grade === 'safeWin' || grade === 'riskyWin';
  const kinds = new Set((x.judgment?.reasons ?? []).map((r) => r.kind));
  const ruler = x.ruler;
  const at = (name: GradePictoName, lcLate = false): GradePicto => ({
    name,
    tier,
    flip: x.side === 'S',
    lcLate,
  });
  // LC なし（物差しは価格の図）
  if (ruler?.basis === 'price' || (ruler === undefined && x.noLc === true)) {
    return at(win ? 'noLcWin' : 'noLcLoss');
  }
  if (ruler?.basis === 'r') {
    const lcLate = !ruler.lcDecidedBeforeEntry;
    const planned = ruler.points.find((p) => p.kind === 'plannedLc');
    const moved = ruler.points.find((p) => p.kind === 'movedLc');
    const exit = ruler.points.find((p) => p.kind === 'exit');
    // 広げた（物差しの広げた区間・矢印と同じ: 広げた後の LC の点が決めた LC と違う位置）
    if (planned !== undefined && moved !== undefined && moved.pos !== planned.pos) {
      return at(win ? 'widenWin' : 'widenLoss', lcLate);
    }
    if (ruler.overshootR !== undefined) return at('pastLc', lcLate);
    const atLc = exit === undefined || exit.r <= AT_LC_R;
    if (tier === 'plan') return at(win ? 'planWin' : atLc ? 'stopAtLc' : 'cutEarly', lcLate);
    return at(win ? 'keptLcWin' : atLc ? 'keptLcLoss' : 'keptLcCut', lcLate);
  }
  // 物差しが無い（エントリーが 2 つ以上など）: 理由から（広げた → 広げた形・持ち続けた → 越えた形・ほかは LC の内）
  if (kinds.has('lcWidened')) return at(win ? 'widenWin' : 'widenLoss');
  if (kinds.has('heldPastLc') && !win) return at('pastLc');
  if (tier === 'plan') return at(win ? 'planWin' : 'stopAtLc');
  return at(win ? 'keptLcWin' : 'keptLcLoss');
}

/** 答えの札の絵の名前（Icon の形の名前。24 の箱・線だけ。#68） */
export type TapPictoName =
  | 'lcSet'
  | 'lcUnset'
  | 'lcKeep'
  | 'lcTighten'
  | 'lcWiden'
  | 'lcCancel'
  | 'stopUnset'
  | 'tfKeep'
  | 'tfLonger'
  | 'tfShorter';

/** LC を入る前に決めていたか → 絵（決めていた = 線の上のピン / 決めていない = 破線の上のピン） */
export function lcDecidedPicto(decided: boolean): TapPictoName {
  return decided ? 'lcSet' : 'lcUnset';
}

const LC_MOVE_PICTO: Readonly<Record<LcMove['kind'], TapPictoName>> = {
  none: 'lcKeep',
  tightened: 'lcTighten',
  widened: 'lcWiden',
  cancelled: 'lcCancel',
};

/** LC を動かしたか → 絵（幅の両端の線と、内へ / 外へ向く矢印・消す斜線） */
export function lcMovePicto(kind: LcMove['kind']): TapPictoName {
  return LC_MOVE_PICTO[kind];
}

const TIMEFRAME_PICTO: Readonly<Record<TimeframeChange, TapPictoName>> = {
  none: 'tfKeep',
  longer: 'tfLonger',
  shorter: 'tfShorter',
};

/** 時間足を変えたか → 絵（虫めがね。長い足 = 引いて見る −・短い足 = 寄って見る +） */
export function timeframePicto(change: TimeframeChange): TapPictoName {
  return TIMEFRAME_PICTO[change];
}
