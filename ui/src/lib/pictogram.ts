// 判定のピクトグラムと、決済までの行動の答えの札の絵の選び方（#68・設計書 C97）。
// 判定の絵は損益ではなく「値動きと LC の関係」を描く（決めた LC で止まった / LC を越えた / LC が無かった）。勝ちを上向きの良い絵に
// しない: 危ない勝ちは LC を越えた区間（崩れの区間）を必ず描き、計画どおりの勝ちと形を分ける（C59）。
// 色は持たない（線は文字の色、崩れの区間だけ判定の段の塗り。CSS が段のクラスで決める。P2・C66 の物差しと同じ）。
// 形は L（買い）で描き、S（売り）は上下を反転する（チャートで見た値動きの向きと合わせる）
import type { Grade } from '../../../core/judge';
import type { LcMove, Side, TimeframeChange } from '../../../core/trade';
import { badgeModel, type Tier } from './badge';

/** 判定の絵の名前（5 判定で 1 対 1） */
export type GradePictoName = 'stopAtLc' | 'planWin' | 'pastLc' | 'dipWin' | 'noLc';

export const GRADE_PICTO: Readonly<Record<Grade, GradePictoName>> = {
  A: 'stopAtLc',
  safeWin: 'planWin',
  B: 'pastLc',
  riskyWin: 'dipWin',
  C: 'noLc',
};

/** 判定の絵の箱（幅 × 高さ。SVG の viewBox） */
export const GRADE_PICTO_BOX = { width: 48, height: 32 } as const;

/**
 * 判定の絵の線（viewBox 48 × 32・L の向き = 上が値上がり）。
 * lc = LC の線（無い = LC を決めていない）、path = 値動きの線（文字の色）、breach = LC を越えた区間（段の塗り）、
 * end = 終わりの点（決済）、arrow = 終わりの矢印の先（下げ続けた。C だけ）
 */
export interface GradePictoShape {
  readonly lc?: string;
  readonly path: readonly string[];
  readonly breach?: string;
  readonly end?: readonly [number, number];
  readonly arrow?: string;
}

export const GRADE_PICTO_SHAPES: Readonly<Record<GradePictoName, GradePictoShape>> = {
  // A: 下げて、決めた LC の線でちょうど止まる
  stopAtLc: {
    lc: 'M3 24H45',
    path: ['M4 9 11 13 17 10 27 18 33 15.5 40 24'],
    end: [40, 24],
  },
  // 計画どおりの勝ち: LC の線に触れずに上げて終わる
  planWin: {
    lc: 'M3 27H45',
    path: ['M4 19 11 21 19 13.5 26 16 35 8 43 5'],
    end: [43, 5],
  },
  // B: 下げて LC の線を越え、その下で終わる（越えた区間が崩れ）
  pastLc: {
    lc: 'M3 19H45',
    path: ['M4 6 11 10 17 8 25 15 28 19'],
    breach: 'M28 19 33 25 40 28',
    end: [40, 28],
  },
  // 危ない勝ち: 一度 LC の線を越えて下げ（崩れ）、戻って上で終わる。越えた区間を必ず描く（C59）
  dipWin: {
    lc: 'M3 17H45',
    path: ['M4 8 10 11 14 17', 'M30 17 36 11 43 5'],
    breach: 'M14 17 17 21.5 22 26 30 17',
    end: [43, 5],
  },
  // C: LC の線が無く、下の端まで下げ続ける（全体が崩れの区間）
  noLc: {
    path: [],
    breach: 'M4 5 11 9 17 7 26 17 32 15 43 28',
    arrow: 'M38.4 27.2 43 28 43.1 23.3',
  },
};

export interface GradePicto {
  readonly name: GradePictoName;
  /** 判定の段（崩れの区間の色のクラス） */
  readonly tier: Tier;
  /** S（売り）は上下を反転する */
  readonly flip: boolean;
}

/** 判定 → 絵（判定なし・判定が出ていない間は null = 出さない） */
export function gradePictoOf(grade: Grade | null | undefined, side: Side): GradePicto | null {
  if (grade === null || grade === undefined) return null;
  return { name: GRADE_PICTO[grade], tier: badgeModel(grade).tier, flip: side === 'S' };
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
