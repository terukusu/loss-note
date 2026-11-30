// 説明のシートの ［用語集で見る］ から進んで、戻ったら説明を開き直す（#325。#323 の chat-resume.ts と同じ形。ui-guidelines 9.3・
// 9.7）。純関数（DOM・履歴に触らない）。押したときの頼み（言葉・頼んだ「i」）・たどった言葉・本文のスクロールの位置を控えて札
// （token）を作り、戻るで説明の段に着いたら札に合う控えを返す。控えは記憶の中だけ（端末の保存先・URL に書かない）。最大 8 組

import type { GlossaryId } from './glossary';
import type { InfoRequest } from './info-context';

/** ［用語集で見る］ を押したときの控え */
export interface InfoParked {
  /** 開き直しの札（history.state の resume。back-layers.ts） */
  readonly token: string;
  /** 開いていた説明の頼み（?from= の画面のパスも） */
  readonly req: InfoRequest & { readonly from: string };
  /** たどった言葉（「i」の言葉から順に） */
  readonly trail: readonly GlossaryId[];
  /** 説明の本文（.sheet__body）の scrollTop */
  readonly scrollTop: number;
}

/** 控えの上限（1 回の進みごとに 1 組） */
export const MAX_INFO_PARKED = 8;

/** 開き直しの札（boot = 起動ごとの乱数、seq は InfoHost が数える。会話の札 chat-… と重ならない） */
export function infoParkToken(boot: string, seq: number): string {
  return `info-${boot}-${seq}`;
}

/** 控えを足す（同じ札は置き換え、古い方から捨てて上限を守る） */
export function addInfoParked(list: readonly InfoParked[], p: InfoParked): InfoParked[] {
  return [...list.filter((x) => x.token !== p.token), p].slice(-MAX_INFO_PARKED);
}

/** 戻るで着いた段の札に合う控え（札が無い・知らない = null） */
export function infoParkedFor(
  list: readonly InfoParked[],
  token: string | null,
): InfoParked | null {
  if (token === null) return null;
  return list.find((x) => x.token === token) ?? null;
}
