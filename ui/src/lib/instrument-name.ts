// 銘柄の名前の同一視（Issue #13 AC-8。設計書 4.1）。規則は core/instrument-name.ts（銘柄のまとまり（#140）と共有）
import { nameKey } from '../../../core/instrument-name';
import type { InstrumentRecord } from '../../../core/record';

export { nameKey };

/** 一覧から同じ名前の銘柄を探す（空の名前は探さない） */
export function findInstrument(
  name: string,
  list: readonly InstrumentRecord[],
): InstrumentRecord | undefined {
  const key = nameKey(name);
  if (key === '') return undefined;
  return list.find((i) => nameKey(i.name) === key);
}
