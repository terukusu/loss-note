// 記録する画面の 2 段目の戻るの層（#327）を、画面の hook の層（pages/Record.tsx）と同じつなぎ方で controller に付け、開け閉めを
// 記録する。reserve = 明細のスクショを選ぶ画面を開いた（押した操作の中で先に積む）・release = 選ぶ画面が閉じた（選んだ後・cancel）
import type { RecordController } from '../../../ui/src/lib/record-controller';
import { editingStageOf, stageLayerNext } from '../../../ui/src/lib/record-screen';

export function trackStageLayer(c: RecordController) {
  const log: string[] = [];
  const at = { layered: false, picking: false, stage: editingStageOf(c.getState()) };
  const apply = (next: boolean) => {
    if (next === at.layered) return;
    at.layered = next;
    log.push(next ? 'open' : 'close');
  };
  const sync = () => {
    const s = c.getState();
    const after = editingStageOf(s);
    const next = stageLayerNext(at.layered, at.stage, after, at.picking || s.batch !== undefined);
    at.stage = after;
    apply(next);
  };
  c.subscribe(sync);
  return {
    log,
    layered: () => at.layered,
    reserve() {
      if (editingStageOf(c.getState()) !== 'input') return;
      at.picking = true;
      apply(true);
    },
    release() {
      if (!at.picking) return;
      at.picking = false;
      sync();
    },
  };
}
