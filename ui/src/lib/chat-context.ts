// 殻の入口のボタン（components/Chat.tsx の ChatButton）と、アプリに 1 つの会話のシート（ChatHost）をつなぐ文脈（#303）。
// ボタンは開いてほしいことだけを頼み、シートの開閉・戻るの層・会話は ChatHost が持つ
import { createContext } from 'preact';
import type { FillHost } from './chat-fill-host';

export interface ChatHostValue {
  /** 会話のシートが開いているか（入口のボタンの aria-expanded） */
  readonly isOpen: boolean;
  open(): void;
  /**
   * 会話のシートを開いて、今の取引の詳細の聞き取り（8.1。#305）の決まった発言を送る（同意がまだなら同意の後に送る）。
   * 取引の詳細でなければ開くだけ
   */
  interview(): void;
  /** 会話のシートを開いて、決まった質問を今の画面の文脈で送る（#502。同意がまだなら同意の後に送る） */
  ask(question: string): void;
  /**
   * 戻るで会話の残した段に着いたとき、この札で会話を開き直せるか（#323。控えがあり、会話が替わっていない）。詳細の上の帯の ‹ の
   * 名前を「AI に聞く」にするかに使う
   */
  canReturn(token: string): boolean;
}

/** 無い = テスト・部品だけの描画（押しても何もしない） */
export const ChatContext = createContext<ChatHostValue | null>(null);

/**
 * 入力の案の置き場（#306。殻に 1 つ）。記録する・編集の画面の hook の層が開いている間だけ controller を登録し、欄の印
 * 「AI の案」を読む。無い = テスト・部品だけの描画（登録しない・印なし）
 */
export const FillHostContext = createContext<FillHost | null>(null);
