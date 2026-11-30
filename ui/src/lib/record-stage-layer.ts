// 記録する画面の 2 段目の戻るの層の開け閉め（#327・ui-guidelines 9.4・9.7 の 4・設計書 K17・ADR-0019 の追記）。DOM を持たない。
// 画面の hook の層（pages/Record.tsx）が controller と戻るの層の記録（back-layers.ts）を渡して使い、テストも同じものを使う。
// - 1 段目から 2 段目へ進んだら層を 1 段積み、戻る = 1 段目へ（判定は record-screen.ts の stageLayerNext）。controller の購読の
//   中で開け閉めする = 段を進めた操作の中で積む（back-stack は利用者の操作の外で開いた層を履歴に積まない）
// - 予約 reserve / release: 明細のスクショを選ぶ画面は、選ぶ（change）が操作の外になりうる（スマホで選ぶのに 5 秒以上かかる。Chrome の
//   操作の一時的な有効は約 5 秒）ので、画面を開く押した操作の中で先に積む。選ばずに閉じた・1 段目のまま（まとめて読む間は保つ）なら外す
// - 保存の予約 reserveSave / savedSheetClosed: 保存の後の心理のシートは保存の応答の後に開くので、保存が遅いと操作の外になり段を持たない。
//   ［記録する］ を押した操作の中で層を持ち（2 段目の層があればそのまま）、保存中・保存の後のシートを閉じるまで保つ。シートが段を
//   持たなくても、戻るはこの層の段でシートごと閉じ（画面を離れない）、段を持てば先にシート・閉じた後にこの層を戻して数を合わせる
// - 引き取り: AI に聞くの札で会話の段と一緒に残して進み（#323 の park）、戻るで引き取りの途中なら、離れたときに層を持っていて 2 段目
//   のときだけ開き直す（会話より先 = 下の段）
import type { RecordController, RecordState } from './record-controller';
import { editingStageOf, RECORD_STAGE_LAYER, stageLayerNext } from './record-screen';

/** 戻るの層の記録のうち使うもの（back-layers.ts の BackLayers） */
export interface StageBackLayers {
  open(id: string, onClose: () => void): void;
  close(id: string): void;
  adopting(): boolean;
}

export interface StageLayerDeps {
  readonly layers: () => StageBackLayers | null;
  /** 利用者の操作の中か（印を立てるかだけに使う。back-layers の BackEnv.userActive と同じ見方） */
  readonly userActive: () => boolean;
  /** 層を履歴に積んでいる印（画面の検査が段の数を待つ。data-stage-layer） */
  readonly onMarker?: (on: boolean) => void;
  /** 離れたときに層を持っていた（引き取りの途中なら開き直す） */
  readonly resumeLayered?: boolean;
}

export interface StageLayer {
  /** 明細のスクショを選ぶ画面を開いた（押した操作の中） */
  reserve(): void;
  /** 選ぶ画面が閉じた（選んだ後・cancel） */
  release(): void;
  /** ［記録する］ を押して保存を始める直前（押した操作の中） */
  reserveSave(): void;
  /** 保存の後の心理のシートが閉じた */
  savedSheetClosed(): void;
  layered(): boolean;
  /** やめる（画面を離れた）。離れたときに層を持っていたかを返す */
  dispose(): boolean;
}

export function createStageLayer(c: RecordController, deps: StageLayerDeps): StageLayer {
  const at = {
    layered: false,
    picking: false,
    saving: false,
    stage: editingStageOf(c.getState()),
  };
  const toInput = () => {
    at.layered = false;
    at.picking = false;
    at.saving = false;
    deps.onMarker?.(false);
    // 保存中・保存の後は段を替えない（setStage は入力中だけ。保存の後のシートは同じ戻るで閉じる）
    c.setStage('input');
  };
  const apply = (next: boolean) => {
    if (next === at.layered) return;
    at.layered = next;
    deps.onMarker?.(next && deps.userActive());
    const layers = deps.layers();
    if (next) layers?.open(RECORD_STAGE_LAYER, toInput);
    else layers?.close(RECORD_STAGE_LAYER);
  };
  const holdOf = (s: RecordState) => {
    if (s.phase !== 'saving' && s.phase !== 'saved') at.saving = false;
    return at.picking || s.batch !== undefined || at.saving;
  };
  const sync = (s: RecordState) => {
    const after = editingStageOf(s);
    const next = stageLayerNext(at.layered, at.stage, after, holdOf(s));
    at.stage = after;
    apply(next);
  };
  const off = c.subscribe(sync);
  {
    const layers = deps.layers();
    if (deps.resumeLayered && layers?.adopting() && at.stage === 'review') {
      at.layered = true;
      deps.onMarker?.(true);
      layers.open(RECORD_STAGE_LAYER, toInput);
    }
  }
  return {
    reserve() {
      if (editingStageOf(c.getState()) !== 'input') return;
      at.picking = true;
      apply(true);
    },
    release() {
      if (!at.picking) return;
      at.picking = false;
      sync(c.getState());
    },
    reserveSave() {
      if (c.getState().phase !== 'editing') return;
      at.saving = true;
      apply(true);
    },
    savedSheetClosed() {
      if (!at.saving) return;
      at.saving = false;
      sync(c.getState());
    },
    layered: () => at.layered,
    dispose() {
      off();
      const was = at.layered;
      // 画面を離れた（戻る・タブ・✕）: router が層の記録を捨てた後なので、閉じても履歴は動かない
      if (was) deps.layers()?.close(RECORD_STAGE_LAYER);
      at.layered = false;
      return was;
    },
  };
}
