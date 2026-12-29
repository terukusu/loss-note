// 当時のチャートの指標の設定（#446。chart-settings-controller.ts）をアプリの殻（App.tsx）から画面へ渡す口。無ければ（テストで画面だけを
// 描くとき）指標なし
import { createContext } from 'preact';
import { useContext, useEffect, useState } from 'preact/hooks';
import type { ChartSettingsController, ChartSettingsState } from './chart-settings-controller';

export const ChartSettingsContext = createContext<ChartSettingsController | null>(null);

/** 当時のチャートから「指標の設定」のシートを開く・閉じる口（置き場は殻の ChartTuneHost）。pnl = 含み損益の切り替えも出すか */
export interface ChartTune {
  readonly open: (sheetId: string, pnl: boolean) => void;
  readonly close: () => void;
}
export const ChartTuneContext = createContext<ChartTune | null>(null);

/** 設定を購読し、まだ読んでいなければ読む（on = false の間は読まない = チャートの無い取引）。前に読めなかったら、画面を開いたときに読み直す */
export function useChartSettings(on = true): {
  readonly controller: ChartSettingsController | null;
  readonly state: ChartSettingsState | null;
} {
  const controller = useContext(ChartSettingsContext);
  const [, tick] = useState(0);
  useEffect(() => controller?.subscribe(() => tick((n) => n + 1)), [controller]);
  useEffect(() => {
    if (on && controller?.getState().phase === 'failed') void controller.load(true);
  }, [controller, on]);
  const phase = controller?.getState().phase;
  useEffect(() => {
    if (on && phase === 'idle') void controller?.load();
  }, [controller, on, phase]);
  return { controller, state: controller?.getState() ?? null };
}
