// AI に聞くの取引の札から進んで、戻ったら会話を開き直す（#323。ui-guidelines 9.3・9.7・設計書 C88）。純関数（DOM・履歴に触らない）。
// 札を押したときに、会話の枠のスクロールの位置・押した札の位置・会話を控えて札（token）を作り、戻るで会話の段に着いたら、札と
// 今の会話が合うときだけ控えを返す（会話を新しくした・ログアウトした後は開き直さない = 糊が黙って画面の段へ戻す）。
// 控えは記憶の中だけ（端末の保存先・URL に書かない）。会話 → 札 → 会話 → 札 … と重ねたときのために最大 8 組

import type { ChatState } from './chat-controller';

/** 札を押したときの控え */
export interface ChatParked {
  /** 開き直しの札（history.state の resume。back-layers.ts） */
  readonly token: string;
  /** 会話の枠（.sheet__body）の scrollTop */
  readonly scrollTop: number;
  /** 押した札が会話の中の何番目の札か（0 から。開き直したらそこへフォーカス） */
  readonly card: number;
  /**
   * 説明のシートを重ねたまま進んだ（#325）: 説明を開いた用語のリンクが会話の中の何番目か（0 から）。あればフォーカスは札でなく
   * このリンクへ（開き直す説明のシートが閉じたときの戻り先になる）
   */
  readonly term?: number;
  /** 控えたときの会話（最初の発言の ID。会話を新しくすると替わる） */
  readonly conversation: number | null;
}

/** 控えの上限（1 回の進みごとに 1 組） */
export const MAX_PARKED = 8;

/** 会話の見分け（最初の発言の ID。発言が無ければ null。ID は会話をまたいで増え続ける） */
export function conversationOf(s: Pick<ChatState, 'entries'>): number | null {
  return s.entries[0]?.id ?? null;
}

/** 起動ごとの短い乱数（札の頭。文書をまたいで履歴の段が戻っても、古い段の札が新しい控えに当たらない。#323 のレビュー N3） */
export function newBootId(rand: () => number = Math.random): string {
  return Math.floor(rand() * 36 ** 8)
    .toString(36)
    .padStart(8, '0')
    .slice(-8);
}

/** 開き直しの札（boot = 起動ごとの乱数、seq は ChatHost が数える） */
export function parkToken(boot: string, seq: number): string {
  return `chat-${boot}-${seq}`;
}

/** 控えを足す（同じ札は置き換え、古い方から捨てて上限を守る） */
export function addParked(list: readonly ChatParked[], p: ChatParked): ChatParked[] {
  return [...list.filter((x) => x.token !== p.token), p].slice(-MAX_PARKED);
}

/** 戻るで着いた段の札に合う控え（札が無い・知らない・会話が替わった = null） */
export function parkedFor(
  list: readonly ChatParked[],
  token: string | null,
  conversation: number | null,
): ChatParked | null {
  if (token === null || conversation === null) return null;
  const p = list.find((x) => x.token === token);
  return p && p.conversation === conversation ? p : null;
}

/** 札の行き先 */
export function tradeHref(id: string): string {
  return `/trades/${encodeURIComponent(id)}`;
}

/** 今いる取引の札か（行き先が今の画面 = 会話を閉じるだけ。#323 の A4） */
export function isHereTrade(id: string, here: string | undefined): boolean {
  return here !== undefined && tradeHref(id) === here;
}
