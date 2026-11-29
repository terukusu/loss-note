// 殻の入口のボタン（components/Chat.tsx の ChatButton）と、アプリに 1 つの会話のシート（ChatHost）をつなぐ文脈（#303）。
// ボタンは開いてほしいことだけを頼み、シートの開閉・戻るの層・会話は ChatHost が持つ
import { createContext } from 'preact';

export interface ChatHostValue {
  /** 会話のシートが開いているか（入口のボタンの aria-expanded） */
  readonly isOpen: boolean;
  open(): void;
  /**
   * 会話のシートを開いて、今の取引の詳細の聞き取り（8.1。#305）の決まった発言を送る（同意がまだなら同意の後に送る）。
   * 取引の詳細でなければ開くだけ
   */
  interview(): void;
}

/** 無い = テスト・部品だけの描画（押しても何もしない） */
export const ChatContext = createContext<ChatHostValue | null>(null);
