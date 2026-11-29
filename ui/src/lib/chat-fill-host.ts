// AI チャットの入力の案（#306）の置き場。殻に 1 つ（App が作る）。DOM・通信を持たない。端末の保存先に触れない（記憶の中だけ）。
// - 記録する・編集の画面（hook の層）が、開いている間だけ自分の controller を登録する（register）。会話の controller はここから
//   今の下書きを読み（文脈の draft・案の検査）、押したときだけ controller の update で下書きへ入れる
// - 下書きごとの番号（controller ごと。同じ controller を登録し直しても同じ番号 = 書きかけの置き場から戻っても案を入れられる）
// - 入れた値（下書きごと）: 画面は印「AI の案」を、欄の値が入れた値のままの間だけ出す（chat-fill.ts の aiMarksOf）。
//   ログアウトで捨てる（reset）

import { aiMarksOf, type FillForm, type SuggestField } from './chat-fill';
import type { Draft, DraftAction, DraftReading } from './record-form';
import type { Marks } from './statement-fill';

/** 案を入れる先（記録する画面・編集の画面の controller。どちらもこの形を持つ） */
export interface FillTarget {
  getState(): { readonly phase: string; readonly draft: Draft; readonly read: DraftReading };
  update(action: DraftAction): void;
  readAfter(action: DraftAction): DraftReading;
}

export interface CurrentTarget {
  readonly id: number;
  readonly form: FillForm;
  readonly target: FillTarget;
}

export interface FillHost {
  /** 画面が開いている間だけ登録する。やめる関数を返す */
  register(target: FillTarget, form: FillForm): () => void;
  /** 今開いている下書き（無ければ null） */
  current(): CurrentTarget | null;
  /**
   * 下書きを作り直した（記録する画面で保存した = 次の取引は別の下書き）: 番号を替え、前の下書きに出した案のカードを押せなくする
   */
  renew(target: FillTarget): void;
  /** 今開いている下書きが替わったら知らせる */
  subscribe(fn: () => void): () => void;
  /** 入れた値を覚える / 忘れる（印のため） */
  remember(id: number, field: SuggestField, value: string): void;
  forget(id: number, field: SuggestField): void;
  /** 下書きの印「AI の案」 */
  marksFor(target: FillTarget, draft: Draft): Marks;
  reset(): void;
}

export function createFillHost(): FillHost {
  const ids = new WeakMap<FillTarget, number>();
  let next = 0;
  let now: CurrentTarget | null = null;
  const filled = new Map<number, Map<SuggestField, string>>();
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
    renew(target) {
      next += 1;
      ids.set(target, next);
      if (now && now.target === target) {
        now = { ...now, id: next };
        notify();
      }
    },
    current: () => now,
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    remember(id, field, value) {
      let m = filled.get(id);
      if (!m) {
        m = new Map();
        filled.set(id, m);
      }
      m.set(field, value);
    },
    forget(id, field) {
      filled.get(id)?.delete(field);
    },
    marksFor(target, draft) {
      const id = ids.get(target);
      const m = id === undefined ? undefined : filled.get(id);
      return m ? aiMarksOf(draft, m) : {};
    },
    reset() {
      filled.clear();
    },
  };
}
