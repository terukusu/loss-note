// 当時のチャートの指標の設定（#446・設計書 C136・ADR-0039）の通信と状態。DOM なし。アプリの殻に 1 つ（App.tsx）で、当時のチャートと
// 設定の画面「チャート」が同じ状態を見る = 設定で変えたら、開いているチャートもすぐ変わる。
// - 使う画面が初めて開いたとき GET /api/settings/chart を 1 回読む。未保存・読めないときは既定。読むのに 3 秒より掛かったら先に既定で描く
// - 表示・色・正しい期間はすぐ見せ、保存は少し待ってまとめて送る（打っている途中の数を 1 文字ずつ送らない）。要求は 1 本ずつで、いつも
//   最新の全体を送る
// - 期間の文字に誤りがある間は、見せる設定も保存もその前のまま（誤りは欄ごと）
// - 保存できなければ最後に保存できた値へ戻して知らせる
import {
  type ChartSettings,
  type ColorKey,
  DEFAULT_CHART_SETTINGS,
  type IndColor,
  type Indicator,
  PERIOD_KEYS,
  type PeriodErrorKind,
  type PeriodKey,
  parseChartSettings,
  periodErrors,
  sameChartSettings,
} from '../../../core/chart-settings';
import {
  AUTH_EXPIRED,
  type FailureKind,
  getJson,
  JSON_HEADERS,
  kindOf,
  type RequestFn,
} from './request';

export const CHART_SETTINGS_PATH = '/api/settings/chart';
export const CHART_SETTINGS_LOAD_FAILED = '設定を読み込めませんでした。';
export const CHART_SETTINGS_SAVE_FAILED = '保存できませんでした。前の設定に戻しました。';
/** 続けて変えたときに待つ時間と、読み込みを待たずに既定で描くまでの時間 */
export const CHART_SETTINGS_SAVE_MS = 500;
export const CHART_SETTINGS_WAIT_MS = 3_000;

type Texts = Readonly<Record<PeriodKey, string>>;

export interface ChartSettingsState {
  readonly phase: 'idle' | 'loading' | 'ready' | 'failed';
  /** 描く設定（読む前・読めないときは既定） */
  readonly settings: ChartSettings;
  /** まだ描かないで待つ（読み込みの始めの数秒だけ） */
  readonly pending: boolean;
  /** 期間の欄の文字と誤り */
  readonly texts: Texts;
  readonly errors: Partial<Record<PeriodKey, PeriodErrorKind>>;
  /** 読めなかった・保存できなかった */
  readonly error: string | null;
  readonly errorKind?: FailureKind;
}

export interface ChartSettingsController {
  getState(): ChartSettingsState;
  subscribe(fn: (s: ChartSettingsState) => void): () => void;
  /** まだ読んでいなければ読む（again = 読めなかった後の読み直し） */
  load(again?: boolean): Promise<void>;
  show(id: Indicator, on: boolean): void;
  color(key: ColorKey, color: IndColor): void;
  period(key: PeriodKey, text: string): void;
  restoreDefaults(): void;
  /** ログアウト: 捨てる（送っている要求の結果も見ない） */
  reset(): void;
}

const textsOf = (s: ChartSettings): Texts =>
  Object.fromEntries(PERIOD_KEYS.map((k) => [k, String(s.periods[k])])) as Record<
    PeriodKey,
    string
  >;

/** 期間の文字 → 数（全角の数字も受ける。整数でなければ null） */
export function readPeriod(text: string): number | null {
  const t = text.normalize('NFKC').trim();
  return /^\d{1,4}$/.test(t) ? Number(t) : null;
}

const start = (): ChartSettingsState => ({
  phase: 'idle',
  settings: DEFAULT_CHART_SETTINGS,
  pending: true,
  texts: textsOf(DEFAULT_CHART_SETTINGS),
  errors: {},
  error: null,
});

export function createChartSettingsController(deps: {
  readonly request: RequestFn;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (id: unknown) => void;
}): ChartSettingsController {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const listeners = new Set<(s: ChartSettingsState) => void>();
  let state = start();
  let saved: ChartSettings = DEFAULT_CHART_SETTINGS;
  let loading: Promise<void> | null = null;
  let timer: unknown = null;
  let sending = false;
  /** ログアウトのたびに進む（前の利用者の応答を捨てる） */
  let epoch = 0;

  const set = (patch: Partial<ChartSettingsState>) => {
    state = { ...state, ...patch };
    for (const fn of listeners) fn(state);
  };
  const read = async (res: Response) => {
    const body = await getJson<{ settings?: unknown }>(res, 200);
    if (!body || body.settings === undefined) throw new Error('shape');
    return body.settings === null ? null : parseChartSettings(body.settings);
  };

  const run = async () => {
    const at = epoch;
    set({ phase: 'loading', error: null });
    const wait = setTimer(() => {
      if (at === epoch) set({ pending: false });
    }, CHART_SETTINGS_WAIT_MS);
    try {
      const got = (await read(await deps.request(CHART_SETTINGS_PATH))) ?? DEFAULT_CHART_SETTINGS;
      if (at !== epoch) return;
      saved = got;
      set({ phase: 'ready', settings: got, texts: textsOf(got), errors: {}, pending: false });
    } catch (e) {
      if (at !== epoch) return;
      const kind = kindOf(e);
      set({
        phase: 'failed',
        pending: false,
        error: kind === 'auth' ? AUTH_EXPIRED : CHART_SETTINGS_LOAD_FAILED,
        errorKind: kind,
      });
    } finally {
      clearTimer(wait);
    }
  };

  const pump = async (): Promise<void> => {
    if (sending || sameChartSettings(state.settings, saved)) return;
    const at = epoch;
    const sent = state.settings;
    sending = true;
    try {
      const res = await deps.request(CHART_SETTINGS_PATH, {
        method: 'PUT',
        headers: JSON_HEADERS,
        body: JSON.stringify({ settings: sent }),
      });
      await read(res);
      if (at !== epoch) return;
      saved = sent;
      sending = false;
      if (timer === null) void pump();
    } catch (e) {
      if (at !== epoch) return;
      sending = false;
      stop();
      const kind = kindOf(e);
      set({
        settings: saved,
        texts: textsOf(saved),
        errors: {},
        error: kind === 'auth' ? AUTH_EXPIRED : CHART_SETTINGS_SAVE_FAILED,
        errorKind: kind,
      });
    }
  };

  const stop = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const save = () => {
    stop();
    timer = setTimer(() => {
      timer = null;
      void pump();
    }, CHART_SETTINGS_SAVE_MS);
  };
  const change = (settings: ChartSettings, patch: Partial<ChartSettingsState> = {}) => {
    set({ settings, error: null, ...patch });
    save();
  };

  return {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      fn(state);
      return () => {
        listeners.delete(fn);
      };
    },
    load(again = false) {
      if (loading) return loading;
      if (state.phase === 'ready' || (state.phase === 'failed' && !again)) return Promise.resolve();
      const mine = run().finally(() => {
        if (loading === mine) loading = null;
      });
      loading = mine;
      return mine;
    },
    show(id, on) {
      if (state.phase !== 'ready') return;
      change({ ...state.settings, show: { ...state.settings.show, [id]: on } });
    },
    color(key, color) {
      if (state.phase !== 'ready') return;
      change({ ...state.settings, colors: { ...state.settings.colors, [key]: color } });
    },
    period(key, text) {
      if (state.phase !== 'ready') return;
      const texts = { ...state.texts, [key]: text };
      const values = Object.fromEntries(
        PERIOD_KEYS.map((k) => [k, readPeriod(texts[k])]),
      ) as Record<PeriodKey, number | null>;
      const errors = periodErrors(values);
      if (Object.keys(errors).length > 0) set({ texts, errors });
      else {
        const periods = values as Record<PeriodKey, number>;
        change({ ...state.settings, periods }, { texts, errors });
      }
    },
    restoreDefaults() {
      if (state.phase !== 'ready') return;
      change(DEFAULT_CHART_SETTINGS, { texts: textsOf(DEFAULT_CHART_SETTINGS), errors: {} });
    },
    reset() {
      epoch += 1;
      stop();
      sending = false;
      loading = null;
      saved = DEFAULT_CHART_SETTINGS;
      set(start());
    },
  };
}
