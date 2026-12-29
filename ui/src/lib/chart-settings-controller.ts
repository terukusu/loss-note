// 当時のチャートの指標の設定（#446・設計書 C136・ADR-0039）の通信と状態。DOM なし。アプリの殻に 1 つ（App.tsx）で、当時のチャートと
// 設定の画面「チャート」が同じ状態を見る = 設定で変えたら、開いているチャートもすぐ変わる。
// - 使う画面が初めて開いたとき GET /api/settings/chart を 1 回読む。未保存・読めないときは既定。読むのに 3 秒より掛かったら先に既定で描く
// - 表示・色・正しい期間はすぐ見せ、保存は少し待ってまとめて送る（打っている途中の数を 1 文字ずつ送らない）。要求は 1 本ずつで、いつも
//   最新の全体を送る
// - ほかの端末の変更を消さない: 設定の画面を開いた・アプリに戻ったとき（refresh）に読み直す。保存には最後に読んだ設定（base）を添え、
//   保存済みと違って断られたら（409）、こちらで変えた項目だけを今の設定に載せて送り直す
// - 画面を離れる・閉じる・ログアウトの前（flush）は、待っている保存をすぐ送る（keepalive）
// - 期間の文字に誤りがある間は、見せる設定も保存もその前のまま（誤りは欄ごと）
// - 保存できなければ読み直して、実は保存できていれば（応答だけが届かなかった）そのまま、違えば保存済みの値へ戻して知らせる
import {
  type ChartSettings,
  type ColorKey,
  DEFAULT_CHART_SETTINGS,
  type IndColor,
  mergeChartSettings,
  PERIOD_KEYS,
  type PeriodErrorKind,
  type PeriodKey,
  parseChartSettings,
  periodErrors,
  type ShowKey,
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
/** ログアウトの前に保存を待つ上限（超えたら保存を諦めてログアウトする） */
export const CHART_SETTINGS_SIGN_OUT_MS = 5_000;
/** ほかの端末の変更と重なったときに送り直す回数 */
const MAX_REBASE = 3;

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
  show(id: ShowKey, on: boolean): void;
  color(key: ColorKey, color: IndColor): void;
  period(key: PeriodKey, text: string): void;
  /** 初期値に戻す。pnlShown = false は、含み損益の切り替えを出していないシートから（見えない選択は変えない。#462） */
  restoreDefaults(pnlShown?: boolean): void;
  /** ほかの端末の変更を取り込む（待っている変更・保存があれば何もしない。読めていなければ読み直す） */
  refresh(): Promise<void>;
  /** 待っている保存をすぐ送り、送り終えるまで待つ（limitMs = 応答が来なくても、ここまでで待つのをやめる） */
  flush(limitMs?: number): Promise<void>;
  /** 保存できなかった知らせを閉じる */
  dismissError(): void;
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
  /** 保存済みの値（API が返したまま。未保存は null）。保存の前提 base として送る */
  let base: unknown = null;
  let loading: Promise<void> | null = null;
  let timer: unknown = null;
  let sending: Promise<void> | null = null;
  /** 変更・保存のたびに進む（読み直しの間に進んでいたら、その応答は古いので捨てる） */
  let rev = 0;
  /** 最後に送った設定 */
  let lastSent: ChartSettings | null = null;
  /** ログアウトのたびに進む（前の利用者の応答を捨てる） */
  let epoch = 0;

  const set = (patch: Partial<ChartSettingsState>) => {
    state = { ...state, ...patch };
    for (const fn of listeners) fn(state);
  };
  /** 期間の文字 → 誤りと、誤りが無いときの期間 */
  const check = (texts: Texts) => {
    const values = Object.fromEntries(PERIOD_KEYS.map((k) => [k, readPeriod(texts[k])])) as Record<
      PeriodKey,
      number | null
    >;
    const errors = periodErrors(values);
    const ok = Object.keys(errors).length === 0;
    return { errors, periods: ok ? (values as Record<PeriodKey, number>) : null };
  };
  /** 応答 { settings } → 保存済みの値（そのまま）と、描く設定（未保存・知らない形は既定） */
  const read = async (res: Response, ok = 200) => {
    const body = await getJson<{ settings?: unknown }>(res, ok);
    if (!body || body.settings === undefined) throw new Error('shape');
    return {
      raw: body.settings,
      settings: parseChartSettings(body.settings) ?? DEFAULT_CHART_SETTINGS,
    };
  };
  /** 設定だけを替える（打っている途中の期間の文字は残し、誤りは新しい組み合わせで見直す） */
  const adopt = (settings: ChartSettings): Partial<ChartSettingsState> => {
    const before = textsOf(state.settings);
    const texts = { ...textsOf(settings) };
    for (const k of PERIOD_KEYS) if (state.texts[k] !== before[k]) texts[k] = state.texts[k];
    const { errors, periods } = check(texts);
    return { settings: periods ? { ...settings, periods } : settings, texts, errors };
  };

  const run = async () => {
    const at = epoch;
    set({ phase: 'loading', error: null });
    const wait = setTimer(() => {
      if (at === epoch) set({ pending: false });
    }, CHART_SETTINGS_WAIT_MS);
    try {
      const { raw, settings: got } = await read(await deps.request(CHART_SETTINGS_PATH));
      if (at !== epoch) return;
      base = raw;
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

  /** 1 回の保存（409 = ほかの端末が先に変えていた: こちらの変更だけを載せて送り直す） */
  const send = async (at: number): Promise<void> => {
    for (let left = MAX_REBASE; at === epoch; left--) {
      const sent = state.settings;
      if (sameChartSettings(sent, saved)) return;
      lastSent = sent;
      const res = await deps.request(CHART_SETTINGS_PATH, {
        method: 'PUT',
        headers: JSON_HEADERS,
        body: JSON.stringify({ settings: sent, base }),
        keepalive: true,
      });
      const clash = res.status === 409 && left > 0;
      const got = await read(res, clash ? 409 : 200);
      if (at !== epoch) return;
      base = got.raw;
      if (clash) {
        const merged = mergeChartSettings(saved, state.settings, got.settings);
        saved = got.settings;
        set(adopt(merged));
        continue;
      }
      saved = sent;
      rev += 1;
      // 送っている間に変えた分は、待ちのタイマーが送る（無ければここで続ける）
      if (timer !== null) return;
      left = MAX_REBASE + 1;
    }
  };
  const pump = (): Promise<void> => {
    if (sending) return sending;
    const at = epoch;
    const mine = send(at)
      .catch(async (e: unknown) => {
        if (at !== epoch) return;
        const kind = kindOf(e);
        if (kind !== 'auth') {
          // 書けて応答だけが届かなかったかもしれない: 1 回読み直してから決める
          const now = await deps
            .request(CHART_SETTINGS_PATH)
            .then((res) => read(res))
            .catch(() => null);
          if (at !== epoch) return;
          if (now) {
            base = now.raw;
            saved = now.settings;
            rev += 1;
            if (lastSent && sameChartSettings(saved, lastSent)) {
              if (timer === null && !sameChartSettings(state.settings, saved)) save();
              return;
            }
          }
        }
        stop();
        set({
          settings: saved,
          texts: textsOf(saved),
          errors: {},
          error: kind === 'auth' ? AUTH_EXPIRED : CHART_SETTINGS_SAVE_FAILED,
          errorKind: kind,
        });
      })
      .finally(() => {
        if (sending === mine) sending = null;
      });
    sending = mine;
    return mine;
  };

  const stop = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const save = () => {
    stop();
    timer = setTimer(() => {
      timer = null;
      // 送っている間なら、終わってから最新を送る
      void (sending ? sending.then(pump) : pump());
    }, CHART_SETTINGS_SAVE_MS);
  };
  const change = (settings: ChartSettings, patch: Partial<ChartSettingsState> = {}) => {
    rev += 1;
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
      const { errors, periods } = check(texts);
      if (periods) change({ ...state.settings, periods }, { texts, errors });
      else set({ texts, errors });
    },
    restoreDefaults(pnlShown = true) {
      if (state.phase !== 'ready') return;
      const { show } = DEFAULT_CHART_SETTINGS;
      const next = pnlShown
        ? DEFAULT_CHART_SETTINGS
        : { ...DEFAULT_CHART_SETTINGS, show: { ...show, pnl: state.settings.show.pnl } };
      change(next, { texts: textsOf(next), errors: {} });
    },
    async refresh() {
      if (state.phase === 'failed') return this.load(true);
      const still = () =>
        state.phase === 'ready' && !timer && !sending && sameChartSettings(state.settings, saved);
      if (!still()) return;
      const at = epoch;
      const from = rev;
      try {
        const got = await read(await deps.request(CHART_SETTINGS_PATH));
        if (at !== epoch || from !== rev || !still()) return;
        base = got.raw;
        if (sameChartSettings(got.settings, saved)) return;
        saved = got.settings;
        set({ ...adopt(got.settings), error: null });
        // 相手の値で、打ってあった期間が正しい組み合わせになった: それも保存する
        if (!sameChartSettings(state.settings, saved)) save();
      } catch {
        // 読み直せなければ今のまま（保存のときに base で確かめる）
      }
    },
    flush(limitMs) {
      const all = async () => {
        if (timer === null) {
          await sending;
          return;
        }
        stop();
        await sending;
        await pump();
      };
      const done = all();
      if (limitMs === undefined) return done;
      return new Promise((ok) => {
        const limit = setTimer(ok, limitMs);
        void done.finally(() => {
          clearTimer(limit);
          ok();
        });
      });
    },
    dismissError() {
      if (state.phase === 'ready' && state.error !== null) set({ error: null });
    },
    reset() {
      epoch += 1;
      stop();
      sending = null;
      loading = null;
      base = null;
      saved = DEFAULT_CHART_SETTINGS;
      set(start());
    },
  };
}
