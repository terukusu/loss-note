// 「i」のボタンと、アプリに 1 つの説明のシート（components/InfoSheet.tsx の InfoHost）をつなぐ文脈（#129）。「i」は
// 開いてほしいことだけを頼み、シートの開閉・たどり・戻るの層は InfoHost が持つ。同時に 1 つ
import { createContext } from 'preact';
import type { InfoSource } from './info-tip';

export interface InfoRequest {
  readonly source: InfoSource;
  /** 広い形の吹き出しで先に試す向き（3 つの質問・物差しは上） */
  readonly prefer?: 'above' | 'below' | undefined;
  /** 頼んだ「i」（開いているかの印。同じ言葉の「i」が 2 つあっても、押した方だけが開いて見える） */
  readonly owner: object;
}

export interface InfoHostValue {
  /** ［用語集で見る］ で残した説明の段の札が、まだ開き直せるか（#325。用語集の上の帯の ‹ の名前） */
  canReturn(token: string): boolean;
  /** 今開いている説明を頼んだ「i」（閉じていれば null） */
  readonly owner: object | null;
  open(req: InfoRequest): void;
  /**
   * 開いている間に頼んだ「i」の中身が替わった（一覧の「—」の理由の件数など）: 開いているのがその「i」なら中身を差し替える（#132 N3）
   */
  refresh(owner: object, source: InfoSource): void;
  /** 頼んだ「i」が画面から消えた: 開いているのがその「i」なら閉じる（古い中身を出し続けない。#132 N3） */
  release(owner: object): void;
}

/** 無い = テスト・部品だけの描画（押しても何もしない） */
export const InfoContext = createContext<InfoHostValue | null>(null);
