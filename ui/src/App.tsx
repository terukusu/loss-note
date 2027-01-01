// アプリの殻: ログインの門を通し、今の画面を枠（Shell）に入れて描く。URL・テーマ・ログインは main.tsx が実物を渡す
import type { ComponentType, JSX } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { errorCode, loginErrorMessage, SIGN_OUT_FAILED } from './auth/errors';
import { onAuthKind } from './auth/forbidden';
import { type AuthState, gate } from './auth/gate';
import { type AuthSession, api, forbiddenFlag } from './auth/session';
import { ChartTuneHost } from './components/ChartSettings';
import { ChatButton, ChatHost } from './components/Chat';
import { InfoHost } from './components/InfoSheet';
import { ShortcutsHost, ShortcutsRow } from './components/Shortcuts';
import { DRAFT_UNDO_ID, TOAST_UNDO_ID, Toast, UNLINK_UNDO_ID } from './components/Toast';
import { loadParts } from './devPages';
import { RootTitleBar, Shell, tabLabel } from './layout/Shell';
import { createChartQueue } from './lib/chart-queue';
import { ChartQueueContext } from './lib/chart-queue-context';
import { ChartSettingsContext } from './lib/chart-settings-context';
import {
  CHART_SETTINGS_SIGN_OUT_MS,
  createChartSettingsController,
} from './lib/chart-settings-controller';
import { chatContextOf } from './lib/chat';
import { FillHostContext } from './lib/chat-context';
import { createChatController } from './lib/chat-controller';
import { createFillHost } from './lib/chat-fill-host';
import { createDeletions, type DeletionsState } from './lib/deletions';
import { DeletionsContext } from './lib/deletions-context';
import { createDrafts, type DraftsState, editKey, recordKey } from './lib/drafts';
import { DraftsContext, DraftsKeptContext, type DraftsValue } from './lib/drafts-context';
import { ChartFullContext, FormContext, SplitPaneContext } from './lib/form-context';
import type { FormFactor } from './lib/form-factor';
import { readForm, watchForm } from './lib/form-factor-watch';
import { createFrameKeeper } from './lib/frame-keeper';
import { createPlanMemory, PlanMemoryContext } from './lib/plan-memory';
import { groupHref } from './lib/position-group';
import { createRequest } from './lib/request';
import { type Navigator, NavigatorContext, useCurrent } from './lib/router';
import { hrefOf, type Route, titleOf } from './lib/routes';
import { shareInbox } from './lib/share-inbox';
import { createSheetsHost, SheetsContext } from './lib/sheets-context';
import {
  contextRoute,
  isPaneChange,
  isSettingsPaneChange,
  nextHold,
  type SettingsPane,
  type SplitHold,
  settingsRowNav,
  settingsSplitOf,
  splitFormOf,
  splitOf,
} from './lib/split-view';
import { applyTheme, type StorageLike, type Theme, writeTheme } from './lib/theme';
import { createTradesCache, TradesCacheContext } from './lib/trades-cache';
import { createUnlinks, type UnlinksState } from './lib/unlinks';
import { UnlinksContext } from './lib/unlinks-context';
import type { ScreenMotion } from './lib/view-transition';
import { Forbidden } from './pages/Forbidden';
import { Glossary } from './pages/Glossary';
import { Home } from './pages/Home';
import { Login } from './pages/Login';
import { Plan } from './pages/Plan';
import { PlanHold } from './pages/PlanHold';
import { Record } from './pages/Record';
import { RecordImport } from './pages/RecordImport';
import { Review, ReviewTablePage } from './pages/Review';
import { ReviewNotesPage } from './pages/ReviewNotes';
import { ReviewTradesPage } from './pages/ReviewTrades';
import {
  Settings,
  SettingsAiUsage,
  SettingsChart,
  SettingsEmotions,
  SettingsSplit,
} from './pages/Settings';
import { SettingsAccounts } from './pages/SettingsAccounts';
import { SettingsExport } from './pages/SettingsExport';
import { SettingsInstruments } from './pages/SettingsInstruments';
import { TradeAnswer } from './pages/TradeAnswer';
import { TradeDetail } from './pages/TradeDetail';
import { TradeEdit } from './pages/TradeEdit';
import { TradeGroup } from './pages/TradeGroup';
import { TradeCommentPage, TradeFieldsPage } from './pages/TradeNotes';
import { Trades, TradesSplit } from './pages/Trades';

export { APP_NAME } from './lib/app-name';

export interface AppProps {
  readonly nav: Navigator;
  /** 画面の移りの動き（#136。無ければ描き終わりを知らせない = テスト） */
  readonly motion?: Pick<ScreenMotion, 'rendered' | 'held'>;
  readonly session: AuthSession;
  readonly initialTheme: Theme;
  readonly storage: StorageLike | null;
  readonly root: { setAttribute(name: string, value: string): void };
  readonly dev: boolean;
  readonly emulator: boolean;
  /** 起動時のログインの失敗の案内（Firebase の初期化が失敗したとき） */
  readonly initialLoginError?: string | null;
}

export interface PageProps {
  readonly route: Route;
  readonly theme: Theme;
  readonly onTheme: (t: Theme) => void;
  readonly onSignOut: () => void;
  readonly signOutBusy?: boolean;
  readonly signOutError?: string | null;
  /** ログイン中のアカウントのメール（設定の「アカウント」に出すだけ。#167） */
  readonly accountEmail?: string | null;
  readonly Parts: ComponentType | null;
  /** 取引のタブを一覧と詳細の分割で描く（#135。横・広いの形。split-view.ts の splitOf） */
  readonly split?: boolean;
  /** 設定の分割の右の項目（#353。広いの形。split-view.ts の settingsSplitOf）。無ければ 1 列 */
  readonly settingsPane?: SettingsPane | null;
  /** 設定の「表示」の区切りに足す行（広い形のキーボードのショートカット。#353） */
  readonly settingsExtra?: JSX.Element | null;
}

/** 設定の分割の右の項目の画面（#353） */
function settingsPaneOf(pane: SettingsPane): JSX.Element {
  switch (pane) {
    case 'settingsAccounts':
      return <SettingsAccounts />;
    case 'settingsInstruments':
      return <SettingsInstruments />;
    case 'settingsEmotions':
      return <SettingsEmotions />;
    case 'settingsChart':
      return <SettingsChart />;
    case 'settingsAiUsage':
      return <SettingsAiUsage />;
    case 'settingsExport':
      return <SettingsExport />;
  }
}

/** 分割の右の詳細（#135。取引ごとに作り直す） */
function paneDetail(id: string) {
  return <TradeDetail key={id} id={id} pane />;
}

/** 門を通った後の画面の中身（hooks を持たない。テストで直接呼べる） */
export function Page(p: PageProps) {
  const { route, theme, onTheme, onSignOut, Parts } = p;
  const settingsRoot = (pane?: { readonly href: string; readonly replace: boolean }) => (
    <Settings
      theme={theme}
      onTheme={onTheme}
      onSignOut={onSignOut}
      signOutBusy={p.signOutBusy ?? false}
      signOutError={p.signOutError ?? null}
      accountEmail={p.accountEmail ?? null}
      displayExtra={p.settingsExtra ?? null}
      {...(pane ? { paneHref: pane.href, replaceRows: pane.replace } : {})}
    />
  );
  // 設定の分割（#353）: `/settings` と設定の根から開いた項目の画面で同じ部品を描く（URL が替わっても左の一覧を作り直さない）
  if (p.settingsPane) {
    const href = hrefOf({ name: p.settingsPane });
    return (
      <SettingsSplit
        root={settingsRoot({ href, replace: settingsRowNav(route) === 'replace' })}
        pane={settingsPaneOf(p.settingsPane)}
        paneKey={p.settingsPane}
      />
    );
  }
  switch (route.name) {
    case 'login':
      // 門がログイン画面を描くので、ここには来ない（ログイン済みは next へ置き換える）
      return <Loading />;
    case 'home':
      return <Home />;
    case 'record':
      return <Record />;
    case 'recordImport':
      return <RecordImport />;
    case 'plan':
      return <Plan />;
    case 'planHold':
      return <PlanHold />;
    case 'trades':
      return p.split ? <TradesSplit id={null} detail={paneDetail} /> : <Trades />;
    case 'review':
      return <Review />;
    case 'reviewTable':
      return <ReviewTablePage />;
    case 'reviewTrades':
      return <ReviewTradesPage />;
    case 'reviewNotes':
      return <ReviewNotesPage />;
    case 'trade':
      // 分割（#135）: 一覧の `/trades` と同じ部品を描く（行を押して URL が替わっても一覧を作り直さない）
      return p.split ? (
        <TradesSplit id={route.id} detail={paneDetail} />
      ) : (
        <TradeDetail id={route.id} />
      );
    case 'tradeEdit':
      return <TradeEdit id={route.id} />;
    case 'tradeAnswer':
      // 取引ごとに作り直す（［次へ］ で同じ画面のまま次の件へ置き換えるので、開いているシート・押した後の印を持ち越さない）
      return <TradeAnswer key={route.id} id={route.id} />;
    case 'tradeFields':
      return <TradeFieldsPage id={route.id} />;
    case 'tradeComment':
      return <TradeCommentPage id={route.id} />;
    case 'tradeGroup':
      return <TradeGroup id={route.id} />;
    case 'settings':
      return settingsRoot();
    case 'settingsAccounts':
      return <SettingsAccounts />;
    case 'settingsInstruments':
      return <SettingsInstruments />;
    case 'settingsAiUsage':
      return <SettingsAiUsage />;
    case 'settingsEmotions':
      return <SettingsEmotions />;
    case 'settingsChart':
      return <SettingsChart />;
    case 'settingsExport':
      return <SettingsExport />;
    case 'glossary':
      return <Glossary />;
    case 'parts':
      return Parts ? <Parts /> : <Loading />;
  }
}

/** 覚えていた位置へ戻す（届くまで毎フレーム試し、1 秒か利用者の操作でやめる）。やめる関数を返す */
export function restoreScroll(win: Window, y: number): () => void {
  if (y <= 0) {
    win.scrollTo(0, 0);
    return () => {};
  }
  let frame = 0;
  const until = Date.now() + 1000;
  const stop = () => {
    if (frame) win.cancelAnimationFrame(frame);
    frame = 0;
    win.removeEventListener('wheel', stop);
    win.removeEventListener('touchstart', stop);
    win.removeEventListener('keydown', stop);
  };
  const step = () => {
    win.scrollTo(0, y);
    if (Math.abs(win.scrollY - y) <= 1 || Date.now() > until) {
      frame = 0;
      stop();
      return;
    }
    frame = win.requestAnimationFrame(step);
  };
  win.addEventListener('wheel', stop, { passive: true });
  win.addEventListener('touchstart', stop, { passive: true });
  win.addEventListener('keydown', stop);
  step();
  return stop;
}

/** ログインの状態が分かるまでの面（中身もログイン画面も出さない） */
export function Loading() {
  return (
    <p class="loading" role="status">
      読み込んでいます…
    </p>
  );
}

export function App(props: AppProps) {
  const { nav, session, initialTheme, storage, root, dev, emulator } = props;
  const cur = useCurrent(nav);
  const { route, search, via, mark, scroll } = cur;
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [auth, setAuth] = useState<AuthState>({ kind: 'unknown' });
  const [forbidden, setForbidden] = useState(forbiddenFlag.isSet());
  const [busy, setBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(props.initialLoginError ?? null);
  const [signOutBusy, setSignOutBusy] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [Parts, setParts] = useState<ComponentType | null>(null);
  const first = useRef(true);
  /** 前の画面のパス（同じ画面の検索部分だけの置き換え = 振り返りの期間（#88・#128）ではフォーカスを動かさない） */
  const lastHref = useRef(hrefOf(route));
  /** 前の画面（取引のタブの分割の右だけの替わりを見分ける。#135） */
  const lastRoute = useRef(route);
  // 画面の形（<html data-form>。#134 の form-factor-watch.ts が書く）。取引のタブの分割を描くかに使う（#135）
  const [form, setForm] = useState<FormFactor | null>(() =>
    typeof document === 'undefined' ? null : readForm(document.documentElement),
  );
  useEffect(
    () =>
      typeof document === 'undefined' ? undefined : watchForm(document.documentElement, setForm),
    [],
  );
  // 当時のチャートの全画面の間は、端末を回しても 1 列 ⇄ 分割を替えない（詳細を作り直すと全画面が消える。#447）
  const [hold, setHold] = useState<SplitHold | null>(null);
  const href = hrefOf(route);
  const holdNow = useRef({ form, href });
  holdNow.current = { form, href };
  const chartFull = useCallback(
    (open: boolean) =>
      setHold((h) => nextHold(h, { type: open ? 'open' : 'close', ...holdNow.current })),
    [],
  );
  useEffect(() => setHold((h) => nextHold(h, { type: 'screen', form, href })), [form, href]);
  const splitForm = splitFormOf(form, hold, href);
  const tradesSplit = splitOf(splitForm, route, mark.stack) !== null;
  // 設定の分割（#353。広いの形だけ）
  const settingsSplit = settingsSplitOf(form, route, mark.stack);
  const split = tradesSplit || settingsSplit !== null;
  /** 前の画面の積み重ね（右だけの替わりを、前の画面の分割を今の形で決め直して見分ける。#135 レビュー S5・#353） */
  const lastStack = useRef(mark.stack);
  // 分割の `/trades` の右に出している取引（AI に聞くの文脈に写す。#135 レビュー B2）。TradesSplit が知らせる
  const [paneTrade, setPaneTrade] = useState<string | null>(null);
  // 取引を消す + [元に戻す]（Issue #9。ADR-0007）: アプリの殻に 1 つ。画面を移っても取り消せる
  // 書きかけの置き場（Issue #75。ADR-0019）: 記録する画面・編集の画面の書きかけを、画面を移っても同じタブの記憶に残す
  const drafts = useMemo(
    () =>
      createDrafts({
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
        // AI に聞くの段を残して進んだ（#323）: 戻るで書きかけへそのまま戻れるので「残っています」を出さない
        quiet: () => nav.current.via === 'push' && nav.current.mark.from !== undefined,
      }),
    [nav],
  );
  const deletions = useMemo(
    () =>
      createDeletions({
        api,
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
        // 削除が確定した取引の編集の書きかけは捨てる（開けない画面の書きかけでタブを閉じる確認を出し続けない。#75 N1）
        onDeleted: (id) => drafts.drop(editKey(id)),
      }),
    [drafts],
  );
  // 両建てを解く + [元に戻す]（#267）: アプリの殻に 1 つ。解いた後に前の画面へ戻っても結び直せる
  const unlinks = useMemo(
    () =>
      createUnlinks({
        api,
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      }),
    [],
  );
  // AI に聞く（#303）: アプリの殻に 1 つ。会話は記憶の中だけで、閉じても画面を移っても残し、ログアウトで捨てる
  // 読むだけの道具（#305）は消した印の取引を集計から外す（一覧・振り返りと同じ）
  // 入力の案（#306）: 記録する・編集の画面の下書きの置き場（会話の controller が読み、押したときだけ下書きへ入れる）
  const fillHost = useMemo(() => createFillHost(), []);
  const chat = useMemo(
    () => createChatController({ api, hidden: () => deletions.getState().hidden, fill: fillHost }),
    [deletions, fillHost],
  );
  // 取り込んだ取引のチャートを裏で 1 件ずつ作る列（#439）: アプリの殻に 1 つ。画面を移っても続き、ログアウトで止めて空にする
  const chartQueue = useMemo(() => {
    const hidden = () => deletions.getState().hidden;
    // 消えていく短い時間足の保存（#507）は、チャートを作る列が空いている間だけ
    const keeper = createFrameKeeper({ api, hidden, busy: () => queue.getState().running });
    const queue = createChartQueue({ api, hidden, keeper });
    return queue;
  }, [deletions]);
  // 当時のチャートの指標の設定（#446）: アプリの殻に 1 つ。設定の画面で変えたら、チャートにもすぐ効く。ログアウトで捨てる
  const chartSettings = useMemo(
    () => createChartSettingsController({ request: createRequest(api) }),
    [],
  );
  // 通信が戻った・画面に戻ったら、待っている・止まった列を続ける
  useEffect(() => {
    const onBack = () => {
      if (document.visibilityState !== 'visible') return;
      chartQueue.nudge();
      // 指標の設定（#446）: ほかの端末で変えた分を取り込む・読めていなければ読み直す
      void chartSettings.refresh();
    };
    window.addEventListener('online', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      window.removeEventListener('online', onBack);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, [chartQueue, chartSettings]);
  const [unlinkState, setUnlinkState] = useState<UnlinksState>(unlinks.getState());
  useEffect(() => unlinks.subscribe(setUnlinkState), [unlinks]);
  // 下のシート（#129。9.3）: 1 つでも開いている間は、トーストの取り消しの時間（削除の [元に戻す]・書きかけの知らせ）を止める
  const sheets = useMemo(
    () =>
      createSheetsHost({
        onHold: () => {
          deletions.hold('sheet');
          drafts.hold('sheet');
          unlinks.hold('sheet');
        },
        onResume: () => {
          deletions.resume('sheet');
          drafts.resume('sheet');
          unlinks.resume('sheet');
        },
      }),
    [deletions, drafts, unlinks],
  );
  const [delState, setDelState] = useState<DeletionsState>(deletions.getState());
  // 取引の一覧の読み込み済みの分と位置（Issue #87）: 戻るで一覧に戻ったときに使う。ログインしていなければ空にする
  const tradesCache = useMemo(() => createTradesCache(), []);
  // 入る前の計算の入力（タブの記憶だけ。保有中の確認が引用する。#7）
  const planMemory = useMemo(() => createPlanMemory(), []);
  useEffect(() => deletions.subscribe(setDelState), [deletions]);
  const [draftState, setDraftState] = useState<DraftsState>(drafts.getState());
  useEffect(() => drafts.subscribe(setDraftState), [drafts]);
  /**
   * [消す]・書きかけの破棄の直後の画面の移りでは、見出しではなく [元に戻す] へフォーカスを移す（8 秒の間にキーで届くように）。
   * 値は移す先の要素の id
   */
  const focusUndo = useRef<string | null>(null);
  const removeTrade = (id: string, label: string, opts?: { readonly stay?: boolean }) => {
    deletions.remove(id, label);
    // 画面を移らずに消した（取引のタブの分割の `/trades`。#135 レビュー S1）: 画面の移りを待たず、描いた後にその場で ［元に戻す］ へ
    if (opts?.stay) {
      setTimeout(() => document.getElementById(TOAST_UNDO_ID)?.focus({ preventScroll: true }), 0);
      return;
    }
    focusUndo.current = TOAST_UNDO_ID;
  };
  const draftsValue = useMemo<DraftsValue>(
    () => ({
      drafts,
      cancel: (key, fallback) => {
        const r = drafts.cancel(key);
        if (r === 'busy') return;
        if (r === 'discarded') focusUndo.current = DRAFT_UNDO_ID;
        nav.back(fallback);
      },
    }),
    [drafts, nav],
  );
  // 書きかけがある間だけ、タブを閉じる・再読み込みにブラウザの確認を出す（書きかけは記憶の中だけで、閉じると消えるため。R8）
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!drafts.hasInput()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [drafts]);
  /** トーストが閉じた後は、見出しへフォーカスを戻す（body に落とさない） */
  const focusHeading = () => {
    setTimeout(
      () => document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true }),
      0,
    );
  };
  // タブが隠れた・ページを離れるときは、待っている削除と指標の設定の保存をすぐ送る（届かなければ取引・前の設定が残る側に倒れる）
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') onPageHide();
    };
    const onPageHide = () => {
      void deletions.flush();
      void chartSettings.flush();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [deletions, chartSettings]);

  useEffect(() => session.subscribe(setAuth), [session]);
  useEffect(() => {
    if (auth.kind !== 'signedIn') {
      tradesCache.clear();
      planMemory.clear();
    }
    // ログアウトした（ログインが切れたを含む）: 書きかけを全部捨てる（次の利用者に見せない。R7）
    if (auth.kind === 'signedOut') {
      drafts.reset();
      unlinks.reset();
      chat.reset();
      chartQueue.reset();
      chartSettings.reset();
    }
  }, [auth.kind, tradesCache, planMemory, drafts, unlinks, chat, chartQueue, chartSettings]);
  useEffect(() => forbiddenFlag.subscribe(setForbidden), []);
  // 使えないアカウント（#43）: ログイン・ログアウトで旗を下ろし、ログインしたら 1 度だけ読んで確かめる
  // （ホームは /api を読まないので、403 をすぐ受けて「このアカウントでは使えません」を出す。forbidden.ts）
  useEffect(() => onAuthKind(auth.kind, forbiddenFlag, () => api('/api/settings')), [auth.kind]);

  // 会話の文脈（#303。#305 で今日の日付と、振り返りの画面の今の期間 = URL の検索部分を足した）
  // 分割の `/trades` では右に出している取引の詳細を文脈にする（#135 レビュー B2。split-view.ts の contextRoute）
  const chatContext = useMemo(
    () => chatContextOf(contextRoute(route, split, paneTrade), search, Date.now()),
    [route, search, split, paneTrade],
  );
  const g = gate(auth, route, hrefOf(route), search, { dev }, forbidden);
  useEffect(() => {
    if (g.replace !== undefined) nav.replace(g.replace);
  }, [g.replace, nav]);

  const onTheme = (t: Theme) => {
    // その場で効かせ、保存は試すだけ（失敗しても画面にエラーを出さない。T4）
    applyTheme(root, t);
    writeTheme(storage, t);
    setTheme(t);
  };

  const onSignIn = () => {
    setBusy(true);
    setLoginError(null);
    session
      .signIn()
      .catch((e: unknown) => setLoginError(loginErrorMessage(errorCode(e))))
      .finally(() => setBusy(false));
  };

  const onSignOut = () => {
    // 状態が signedOut になると門がログイン画面へ置き換える。戻り先は付けない
    setSignOutBusy(true);
    setSignOutError(null);
    // 待っている削除と指標の設定の保存は、ログアウトの前に送る（ID トークンがあるうちに）
    Promise.all([deletions.flush(), chartSettings.flush(CHART_SETTINGS_SIGN_OUT_MS)])
      .then(() => session.signOut())
      .then(() => {
        deletions.reset();
        drafts.reset();
        unlinks.reset();
        chat.reset();
        chartQueue.reset();
        chartSettings.reset();
        tradesCache.clear();
        planMemory.clear();
        // 写真の「共有」で受け取ってまだ記録する画面に入れていない画像も捨てる（#78。ログインの前に受け取った画像は、
        // ログインの後に入れるので、門の signedOut では捨てない）
        shareInbox.clear();
      })
      .then(() => nav.replace('/login'))
      .catch(() => setSignOutError(SIGN_OUT_FAILED))
      .finally(() => setSignOutBusy(false));
  };

  useEffect(() => {
    if (route.name !== 'parts' || Parts || !loadParts) return;
    let alive = true;
    loadParts().then((C) => {
      if (alive) setParts(() => C);
    });
    return () => {
      alive = false;
    };
  }, [route.name, Parts]);

  useEffect(() => {
    document.title = titleOf(route);
    if (g.render === 'loading') return;
    // 画面が変わったら見出しへフォーカスを移す（最初の表示では動かさない。フォーカスでスクロールさせない）。
    // 先頭へ戻すのは新しい画面へ進んだときだけで、戻る・進むではブラウザが元の位置を戻す（P6）
    const href = hrefOf(route);
    const samePage = href === lastHref.current;
    lastHref.current = href;
    const prevRoute = lastRoute.current;
    lastRoute.current = route;
    const prevStack = lastStack.current;
    lastStack.current = mark.stack;
    if (first.current) {
      first.current = false;
      return;
    }
    // 同じ画面の中で検索部分だけを置き換えた（振り返りの期間を選んだ。#88・#128）: 押した部品にフォーカスを残し、スクロールもしない
    if (via === 'replace' && samePage) return;
    const undo = focusUndo.current ? document.getElementById(focusUndo.current) : null;
    focusUndo.current = null;
    // 取引のタブの分割で右だけが替わった（#135。行を押した・消して戻った）: 一覧の位置は動かさず、フォーカスは右の詳細の見出しへ
    // 全画面の後に 1 列のまま保っていた詳細は分割ではない（#447 レビュー N1）
    const prevForm = splitFormOf(form, hold, hrefOf(prevRoute));
    // 前の画面の分割は、前の画面と積み重ねを今の形で決め直す（形だけが替わった直後の 1 回目の押下でも合う。#135 レビュー S5）
    const pane =
      via !== 'tab' &&
      via !== 'retap' &&
      ((tradesSplit &&
        splitOf(prevForm, prevRoute, prevStack) !== null &&
        isPaneChange(form, prevRoute, route)) ||
        isSettingsPaneChange(form, prevRoute, route, prevStack, mark.stack));
    if (undo) undo.focus({ preventScroll: true });
    else if (pane)
      (
        document.querySelector<HTMLElement>('[data-pane="detail"] h1') ??
        document.querySelector<HTMLElement>('main h1')
      )?.focus({ preventScroll: true });
    else document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
    if (pane) return;
    if (via === 'push' || via === 'retap') window.scrollTo(0, 0);
    // タブを替えて記憶の画面を積み直した: 積み直した項目はブラウザが位置を戻さないので、覚えていた位置へ殻が戻す
    // （中身が読み込まれて高さが足りるまで、1 秒の間だけ毎フレーム試す。利用者がスクロールしたらやめる。9.7 の 2）
    if (via === 'tab') return restoreScroll(window, scroll);
    // 積み直した段へ戻った（router が覚えていた位置を渡す。ブラウザは積み直した段の位置を正しく覚えていない。#127 N1）
    if (via === 'pop' && scroll > 0) return restoreScroll(window, scroll);
  }, [route, via, g.render, mark]);
  // 描き終えた（見出しへのフォーカス・スクロールの位置を決めた上の効果の後）: 画面の移りの動きの新しい画面の撮影へ進める
  // （#136。startViewTransition の callback の Promise を解く。view-transition.ts）
  const { motion } = props;
  useEffect(() => motion?.held(hold), [motion, hold]);
  useEffect(() => {
    motion?.rendered(cur);
  }, [cur, motion]);

  let body: JSX.Element;
  if (g.render === 'forbidden') {
    body = (
      <Shell route={route} bare>
        <Forbidden onSignOut={onSignOut} signOutBusy={signOutBusy} signOutError={signOutError} />
      </Shell>
    );
  } else if (g.render === 'login') {
    body = (
      <Shell route={route}>
        <Login onSignIn={onSignIn} busy={busy} error={loginError} emulator={emulator} />
      </Shell>
    );
  } else if (g.render === 'loading') {
    body = (
      <Shell route={route} bare>
        <Loading />
      </Shell>
    );
  } else {
    body = (
      <Shell
        route={route}
        split={split}
        form={form}
        tab={mark.tab}
        rootbar={<RootTitleBar title={tabLabel(mark.tab)} />}
        ai={<ChatButton />}
        emulator={emulator}
        recordDraft={draftState.kept.has(recordKey())}
        toast={
          <Toast
            toast={delState.toast}
            failed={delState.failed}
            onUndo={() => {
              deletions.undo();
              focusHeading();
            }}
            onDismiss={() => {
              deletions.dismiss();
              focusHeading();
            }}
            onDismissFailed={() => {
              deletions.dismissFailed();
              focusHeading();
            }}
            onHold={deletions.hold}
            onResume={deletions.resume}
            draft={draftState.toast}
            onDraftAction={() => {
              // [元に戻す] = 捨てた書きかけを戻してその画面へ / [記録に戻る]・[編集に戻る] = 残した書きかけの画面へ
              const href = draftState.toast?.type === 'discarded' ? drafts.undo() : drafts.back();
              if (href) nav.push(href);
              else focusHeading();
            }}
            onDraftDismiss={() => {
              drafts.dismiss();
              focusHeading();
            }}
            onDraftHold={drafts.hold}
            onDraftResume={drafts.resume}
            unlink={unlinkState.toast}
            unlinkSending={unlinkState.sending}
            unlinkFailed={unlinkState.failed}
            onUnlinkUndo={() => {
              void unlinks.undo().then((gid) => {
                if (gid) nav.push(groupHref(gid));
                else focusHeading();
              });
            }}
            onUnlinkDismiss={() => {
              unlinks.dismiss();
              focusHeading();
            }}
            onUnlinkDismissFailed={() => {
              unlinks.dismissFailed();
              focusHeading();
            }}
            onUnlinkHold={unlinks.hold}
            onUnlinkResume={unlinks.resume}
          />
        }
      >
        <Page
          route={route}
          theme={theme}
          onTheme={onTheme}
          onSignOut={onSignOut}
          signOutBusy={signOutBusy}
          signOutError={signOutError}
          accountEmail={auth.kind === 'signedIn' ? (auth.email ?? null) : null}
          Parts={Parts}
          split={tradesSplit}
          settingsPane={settingsSplit?.pane ?? null}
          settingsExtra={<ShortcutsRow />}
        />
      </Shell>
    );
  }
  return (
    <NavigatorContext.Provider value={nav}>
      <FormContext.Provider value={form}>
        <SplitPaneContext.Provider value={setPaneTrade}>
          <DeletionsContext.Provider value={{ state: delState, deletions, remove: removeTrade }}>
            <DraftsContext.Provider value={draftsValue}>
              <DraftsKeptContext.Provider value={draftState.kept}>
                <TradesCacheContext.Provider value={tradesCache}>
                  <PlanMemoryContext.Provider value={planMemory}>
                    <SheetsContext.Provider value={sheets}>
                      {/* 広い形のキーボードのショートカット（アプリに 1 つ。#353） */}
                      <ShortcutsHost storage={storage}>
                        <UnlinksContext.Provider
                          value={{
                            done: (label, b) => {
                              focusUndo.current = UNLINK_UNDO_ID;
                              unlinks.done(label, b);
                            },
                          }}
                        >
                          {/* 「i」の説明のシート（アプリに 1 つ。画面が替わったら閉じる。#129） */}
                          <InfoHost pathKey={hrefOf(route)} resume={cur.resume}>
                            {/* AI に聞くの会話のシート（アプリに 1 つ。画面が替わったら閉じる。#303） */}
                            <ChatHost
                              controller={chat}
                              context={chatContext}
                              pathKey={hrefOf(route)}
                              resume={cur.resume}
                            >
                              <FillHostContext.Provider value={fillHost}>
                                <ChartQueueContext.Provider value={chartQueue}>
                                  <ChartSettingsContext.Provider value={chartSettings}>
                                    <ChartFullContext.Provider value={chartFull}>
                                      {/* 全画面のチャートから開く「指標の設定」（取引の form の外に置く。#446） */}
                                      <ChartTuneHost pathKey={hrefOf(route)}>{body}</ChartTuneHost>
                                    </ChartFullContext.Provider>
                                  </ChartSettingsContext.Provider>
                                </ChartQueueContext.Provider>
                              </FillHostContext.Provider>
                            </ChatHost>
                          </InfoHost>
                        </UnlinksContext.Provider>
                      </ShortcutsHost>
                    </SheetsContext.Provider>
                  </PlanMemoryContext.Provider>
                </TradesCacheContext.Provider>
              </DraftsKeptContext.Provider>
            </DraftsContext.Provider>
          </DeletionsContext.Provider>
        </SplitPaneContext.Provider>
      </FormContext.Provider>
    </NavigatorContext.Provider>
  );
}
