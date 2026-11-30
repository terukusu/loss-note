// 場所のシート（AI に聞く・説明のシート）を重ねたまま画面へ進み、戻ったらそろって開き直す（#325。#323 の仕組みに乗る。
// ui-guidelines P6・9.3・9.7）。DOM に触らない（引き取りを終えるのは back-layers の resumeDone だけ）。
// - 場所の登録（registerPlace）: 進む側の場所（説明のシートの ［用語集で見る］）が、下に開いているほかの場所にも同じ札で控えを
//   取らせ、残してよい層の id を集める（parkPlaces）。例: 会話の上の説明から用語集へ = 会話と説明の 2 段を残す
// - 引き取りの持ち合い（createResumeHolds）: 戻るで残した段に着くと、開き直す場所はそれぞれ hold し、開き直した後に release する。
//   上に重なっていた場所（説明）は after で、下の場所（会話）が開いた後に開く（層の段の順と dialog の重なりの順を下 → 上に保つ。
//   描きの順は木の深さで決まり、説明の殻が会話の殻より先に描き直されるため）。
//   全部の場所が開き直した後（または誰も開き直さないと決まった後 = settle）に 1 回だけ引き取りを終える（back-layers の
//   resumeDone）。先に開き直した場所が終えると、まだ開いていない場所の段が戻されてしまうため（会話は説明より先に開く）

import { backLayers } from './back-layers';

/** 進む前に控えを取る場所。開いていれば残してよい層の id を返す（開いていなければ null） */
export interface Place {
  park(token: string): string | null;
}

const places = new Set<Place>();

/** 場所を登録する（戻り値で外す） */
export function registerPlace(p: Place): () => void {
  places.add(p);
  return () => {
    places.delete(p);
  };
}

/** 登録した場所に札 token で控えを取らせ、開いている場所の層の id を集める */
export function parkPlaces(token: string): string[] {
  const ids: string[] = [];
  for (const p of places) {
    const id = p.park(token);
    if (id !== null) ids.push(id);
  }
  return ids;
}

export interface ResumeHolds {
  /**
   * 戻るで残した段に着いた（新しい引き取りの始まり）: 数え直す。同じ札の段へ 2 回目に着いたとき、前の回の残りの数を持ち越さない
   * （#325 のレビュー N3）。最初に効果が走る場所（会話の殻 = 説明の殻の子）が hold・settle の前に呼ぶ
   */
  begin(token: string): void;
  /** この札で開き直す（開き直した後に release） */
  hold(token: string): void;
  /**
   * 先に開き直す場所（下に重なっていた会話）が開いた後に run する（上に重なっていた説明を上に開くため。持ち合いが無ければすぐ）。
   * run の中で hold する
   */
  after(token: string, run: () => void): void;
  /** 開き直した。持ち合いが 0 になれば引き取りを終える */
  release(token: string): void;
  /** この札では開き直さない。同じ描きの中でほかの場所が hold しなければ、後で引き取りを終える */
  settle(token: string): void;
}

/**
 * 引き取りの持ち合い。done = 引き取りを終える（back-layers の resumeDone）、later = 後で 1 回呼ぶ（既定は microtask。同じ描きの
 * 中の hold を待つ）
 */
export function createResumeHolds(
  done: () => void,
  later: (fn: () => void) => void = (fn) => queueMicrotask(fn),
): ResumeHolds {
  let token: string | null = null;
  let holds = 0;
  /** 先の場所が開くのを待っている run */
  let waiters: (() => void)[] = [];
  /** 別の札（新しい戻る）なら数え直す */
  const at = (t: string) => {
    if (token === t) return;
    token = t;
    holds = 0;
    waiters = [];
  };
  return {
    begin(t) {
      token = t;
      holds = 0;
      waiters = [];
    },
    hold(t) {
      at(t);
      holds++;
    },
    after(t, run) {
      at(t);
      if (holds === 0) run();
      else waiters.push(run);
    },
    release(t) {
      if (token !== t || holds === 0) {
        done();
        return;
      }
      holds--;
      if (holds > 0) return;
      // 待っていた場所を開く（その場所が hold するので、終えるのはその場所の release）
      const run = waiters;
      waiters = [];
      for (const fn of run) fn();
      if (holds === 0) done();
    },
    settle(t) {
      at(t);
      later(() => {
        if (token === t && holds === 0 && waiters.length === 0) done();
      });
    },
  };
}

let shared: ResumeHolds | null = null;
/** アプリに 1 つの持ち合い（会話と説明のシートが共有する。終えるのは back-layers の resumeDone） */
export function appResumeHolds(): ResumeHolds {
  shared ??= createResumeHolds(() => backLayers()?.resumeDone());
  return shared;
}
