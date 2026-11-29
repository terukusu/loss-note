// AI チャットの入力の案（#306）の置き場。殻に 1 つ（App が作る）。DOM・通信を持たない。端末の保存先に触れない（記憶の中だけ）。
// - 記録する・編集の画面（hook の層）が、開いている間だけ自分の controller を登録する（register）。会話の controller はここから
//   今の下書きを読み（文脈の draft・案の検査）、押したときだけ controller の update で下書きへ入れる
// - 下書きの場所 slot = controller ごとの番号 + controller の下書きの鍵（明細の行・保存・読み直しで替わる。#306 のレビュー B1）+
//   入力の途中か。案のカードは、案を作ったときの slot と今の slot が同じときだけ押せる（別の取引の下書きに入れない）
// - 入れた値（slot ごと）: 画面は印「AI の案」を、欄の値が入れた値のままの間だけ出す（chat-fill.ts の aiMarksOf）。
//   ログアウトで捨てる（reset）
import { aiMarksOf, type FillForm, type SuggestField } from './chat-fill';
import type { FillMemo } from './record-controller';
import type { Draft, DraftAction, DraftField, DraftReading } from './record-form';
import type { Marks } from './statement-fill';

/** 案を入れる先（記録する画面・編集の画面の controller。どちらもこの形を持つ） */
export interface FillTarget {
  getState(): { readonly phase: string; readonly draft: Draft; readonly read: DraftReading };
  update(action: DraftAction): void;
  readAfter(action: DraftAction): DraftReading;
  draftKey(): string;
  fillMemo(fields: readonly DraftField[]): FillMemo;
  restoreFill(memo: FillMemo, fields: readonly DraftField[]): void;
}

export interface CurrentTarget {
  readonly id: number;
  readonly form: FillForm;
  readonly target: FillTarget;
}

/** 下書きの場所（入力の途中でなければ null = 案を入れない） */
export function slotOf(cur: CurrentTarget | null): string | null {
  const editing = cur?.target.getState().phase === 'editing';
  return cur && editing ? `${cur.id}:${cur.target.draftKey()}` : null;
}

export interface FillHost {
  /** 画面が開いている間だけ登録する。やめる関数を返す */
  register(target: FillTarget, form: FillForm): () => void;
  /** 今開いている下書き（無ければ null） */
  current(): CurrentTarget | null;
  /** 下書きの鍵・入力の途中かが替わったかもしれない（画面の hook の層が知らせる）。購読へ知らせる */
  refresh(): void;
  /** 今開いている下書き・その場所が替わったら知らせる */
  subscribe(fn: () => void): () => void;
  /** 入れた値を覚える / 忘れる（印のため。忘れるのは覚えた値が同じときだけ = 後の案の印を消さない） */
  remember(slot: string, field: SuggestField, value: string): void;
  forget(slot: string, field: SuggestField, value: string): void;
  /** 下書きの印「AI の案」（今の場所の入れた値のままの欄だけ） */
  marksFor(target: FillTarget, draft: Draft): Marks;
  reset(): void;
}

export function createFillHost(): FillHost {
  const ids = new WeakMap<FillTarget, number>();
  let next = 0;
  let now: CurrentTarget | null = null;
  const filled = new Map<string, Map<SuggestField, string>>();
  const subs = new Set<() => void>();
  const notify = () => {
    for (const fn of subs) fn();
  };
  const idOf = (t: FillTarget): number => {
    let id = ids.get(t);
    if (id === undefined) {
      next += 1;
      id = next;
      ids.set(t, id);
    }
    return id;
  };
  return {
    register(target, form) {
      const mine: CurrentTarget = { id: idOf(target), form, target };
      now = mine;
      notify();
      return () => {
        if (now === mine) {
          now = null;
          notify();
        }
      };
    },
    current: () => now,
    refresh: notify,
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    remember(slot, field, value) {
      let m = filled.get(slot);
      if (!m) {
        m = new Map();
        filled.set(slot, m);
      }
      m.set(field, value);
    },
    forget(slot, field, value) {
      const m = filled.get(slot);
      if (m?.get(field) === value) m.delete(field);
    },
    marksFor(target, draft) {
      const id = ids.get(target);
      if (id === undefined) return {};
      const m = filled.get(`${id}:${target.draftKey()}`);
      return m ? aiMarksOf(draft, m) : {};
    },
    reset() {
      filled.clear();
    },
  };
}
