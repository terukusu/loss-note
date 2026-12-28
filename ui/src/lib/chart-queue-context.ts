// チャートを裏で作る列（#439。chart-queue.ts）をアプリの殻（App.tsx）から画面へ渡す口。無ければ（テストで画面だけを描くとき）何もしない
import { createContext } from 'preact';
import { useContext, useEffect, useState } from 'preact/hooks';
import type { ChartQueue } from './chart-queue';

export const ChartQueueContext = createContext<ChartQueue | null>(null);

/** 列を購読する（替わるたびに描き直す） */
export function useChartQueue(): ChartQueue | null {
  const queue = useContext(ChartQueueContext);
  const [, tick] = useState(0);
  useEffect(() => queue?.subscribe(() => tick((n) => n + 1)), [queue]);
  return queue;
}
