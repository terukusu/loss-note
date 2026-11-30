// 入る前の計算の入力を、このタブを開いている間だけ覚える入れ物（#7・設計書 7.1・C102）。保有中の確認が「入る前に決めたこと」を
// 引用するためのもの。記憶の中だけの 1 件で、サーバーにも端末の保存先にも書かない（保存の形を新しく決めない。保存は Issue 355）。
// 殻（App.tsx）に 1 つ置き、ログアウト・ログインしていない状態で空にする（次の利用者に前の利用者の計画を見せない）
import { createContext } from 'preact';
import type { PlanContext, PlanDraft } from './plan-form';

export interface PlanMemo {
  readonly draft: PlanDraft;
  /** 入れたときの口座と銘柄（保有中の確認は読み直さない） */
  readonly ctx: PlanContext;
  /** 最後に値を変えた時刻（ミリ秒。「HH:mm に入れた計画」） */
  readonly at: number;
}

export interface PlanMemory {
  get(): PlanMemo | null;
  set(memo: PlanMemo): void;
  clear(): void;
}

export function createPlanMemory(): PlanMemory {
  let memo: PlanMemo | null = null;
  return {
    get: () => memo,
    set(m) {
      memo = m;
    },
    clear() {
      memo = null;
    },
  };
}

export const PlanMemoryContext = createContext<PlanMemory | null>(null);
