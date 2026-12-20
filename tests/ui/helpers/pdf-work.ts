// PDF の読みの仕事を、時計でなく決まった量（予算の tick の合計・回数・止めたループ）で測る道具（#391）。
// 時間の上限のテストは CI の速さと並列で揺れるので、止まることは仕事の量で固定する。
import { type ReadFillPdfOptions, readFillPdf } from '../../../ui/src/lib/fill-pdf';
import { type WorkBudget, type WorkSite, workBudget } from '../../../ui/src/lib/pdf-budget';

export interface Work {
  /** 進めた仕事の合計（最後の読みの予算） */
  used: number;
  /** tick を呼んだ回数 */
  calls: number;
  /** 最後に tick したループ（止まったならそのループ） */
  last: WorkSite | null;
  /** 内容をつなぐ（新しい記憶に写す）段で進めた量 */
  copied: number;
}

/** 数える予算（限るなら limit） */
export function countingBudget(limit?: number): { budget: WorkBudget; work: Work } {
  const work: Work = { used: 0, calls: 0, last: null, copied: 0 };
  const budget = workBudget({
    ...(limit === undefined ? {} : { limit }),
    onTick(site, used) {
      if (site === 'join' && used - work.used > 1) work.copied += used - work.used;
      work.used = used;
      work.calls++;
      work.last = site;
    },
  });
  return { budget, work };
}

/** readFillPdf を数えながら読む（パスワード付きは開き直さない） */
export async function readWork(bytes: Uint8Array, limit?: number) {
  const work: Work = { used: 0, calls: 0, last: null, copied: 0 };
  const options: ReadFillPdfOptions = {
    budget: () => ({
      ...(limit === undefined ? {} : { limit }),
      onTick(site, used) {
        if (site === 'join' && used - work.used > 1) work.copied += used - work.used;
        work.used = used;
        work.calls++;
        work.last = site;
      },
    }),
  };
  const result = await readFillPdf(bytes, options);
  return { result, work };
}
