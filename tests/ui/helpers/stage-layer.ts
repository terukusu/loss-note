// 記録する画面の 2 段目の戻るの層（#327）を、画面と同じ部品（record-stage-layer.ts）で controller に付け、開け閉めを記録する。
// 戻るの層の記録は開け閉めを数えるだけの偽物（履歴の段の数まで見るのは record-stage-layer.test.ts）
import type { RecordController } from '../../../ui/src/lib/record-controller';
import { createStageLayer } from '../../../ui/src/lib/record-stage-layer';

export function trackStageLayer(
  c: RecordController,
  opts: { adopting?: boolean; resumeLayered?: boolean } = {},
) {
  const log: string[] = [];
  const closers = new Map<string, () => void>();
  const layer = createStageLayer(c, {
    layers: () => ({
      open: (id, onClose) => {
        closers.set(id, onClose);
        log.push('open');
      },
      close: (id) => {
        closers.delete(id);
        log.push('close');
      },
      adopting: () => opts.adopting === true,
    }),
    userActive: () => true,
    ...(opts.resumeLayered === undefined ? {} : { resumeLayered: opts.resumeLayered }),
  });
  return {
    log,
    layer,
    reserve: layer.reserve,
    release: layer.release,
    /** 戻るで層を閉じた（back-stack が閉じ方を呼ぶ） */
    back() {
      const f = [...closers.values()].at(-1);
      closers.clear();
      f?.();
    },
  };
}
