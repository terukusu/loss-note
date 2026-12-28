// 取引の一覧（Issue #9 契約 U-1。#132 で作り直した。設計書 9.2・9.3）。記録した取引を決済の時刻の新しい順に、決済の月ごとの
// 区切り（スクロールしても上に残る見出し「2026年11月」と「13 件 · 計画どおり 8」。数の数え方は lib/trade-list.ts）で並べる。
// 行は押せる行（判定の記号の札・銘柄と L / S・判定の名前と決済の時刻・R とリスク・›）。判定・R・リスクは保存した記録から計算する
// （記録したときの資金・銘柄の値。C36）。題「取引」の右に件数、「—」の理由は題の行の「i」（説明のシート。設計書 9.3）。
// ページ分け（Issue #87・ADR-0016）: 最初に 50 件、末尾の印が見えそうになったら（IntersectionObserver）次の 50 件。
// [続きを読み込む] でも読める。読み込み中・失敗（[もう一度読み込む]）・最後まで（「全 N 件」）。戻るで開いたときは
// 読み込み済みの分と位置を殻の入れ物（trades-cache.ts）から戻し、裏で読み直す。
// 3 層: 純関数（lib/trade-view.ts・lib/trade-list.ts）→ 通信と状態（lib/trades-controller.ts）→ この画面。Trades は hook を
// 持たない（App のテストが 1 段だけ呼ぶ）。空の状態は Trades が作って渡す。消した印（[元に戻す] を待つ取引）は隠す
// 直近の流れ（Issue #35）はホームだけに置く（#128。設計書 9.2・9.3）
import type { JSX } from 'preact';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api, signOutActive } from '../auth/session';
import { Button, buttonClass } from '../components/Button';
import { CHART_LINE_ID, ChartStatusLine } from '../components/ChartProgress';
import { EmptyState } from '../components/EmptyState';
import { InfoTip } from '../components/InfoTip';
import { PageHeader } from '../components/PageHeader';
import { TradeMonth } from '../components/TradeRow';
import { chartCounts, withChartResult } from '../lib/chart-mark';
import type { ChartQueueState } from '../lib/chart-queue';
import { useChartQueue } from '../lib/chart-queue-context';
import { DeletionsContext, NO_HIDDEN } from '../lib/deletions-context';
import { SplitPaneContext } from '../lib/form-context';
import { groupRowInfo } from '../lib/position-group';
import { NavigatorContext } from '../lib/router';
import { splitRowNav, splitSelection } from '../lib/split-view';
import { missingInfo, monthGroups } from '../lib/trade-list';
import { countText, endText, LIST_PAGE, notesWhileLoading } from '../lib/trade-pages';
import {
  missingNotes,
  sortTrades,
  tradeRow,
  visibleTrades,
  withChartMark,
} from '../lib/trade-view';
import { TradesCacheContext } from '../lib/trades-cache';
import '../styles/trades.css';
import {
  createTradesController,
  type TradesController,
  type TradesState,
} from '../lib/trades-controller';

function tradesEmpty() {
  return (
    <EmptyState
      art="noTrades"
      title="まだ取引がありません"
      description="記録した取引がここに並びます。[記録] を押すと記録できます。"
    />
  );
}

export function Trades() {
  return <TradesScreen empty={tradesEmpty()} />;
}

/**
 * 取引のタブの一覧と詳細の分割（#135。横・広いの形の `/trades` と `/trades/{id}`。split-view.ts・ui-guidelines 9.5・9.7 の 7）。
 * 一覧は 1 列のときと同じ部品（読み込み済みの分・窓のスクロールの位置・続きの読み込み）で、右に詳細を置く。`/trades` と
 * `/trades/{id}` で同じ部品を描くので、行を押して URL が替わっても一覧は作り直さない（右だけ替わる）
 */
export function TradesSplit(p: SplitProps) {
  return <TradesScreen empty={tradesEmpty()} split={p} />;
}

/** 分割の指定（#135）。詳細は App が渡す（この画面から詳細の画面を import しない = 循環させない） */
export interface SplitProps {
  /** URL で選んだ取引（`/trades` では null = 一覧の先頭） */
  readonly id: string | null;
  /** 右に描く詳細 */
  readonly detail: (id: string) => JSX.Element;
}

/** 一覧・ホームの controller を作って購読する（開くたびに読む。keep = 一覧: 戻るで開いたら読み込み済みの分を戻す） */
export function useTrades(opts: { readonly pageSize: number; readonly keep?: boolean }): {
  readonly state: TradesState;
  readonly controller: TradesController;
  readonly hidden: ReadonlySet<string>;
  /** 読み込み済みの分を戻して開いた */
  readonly restored: boolean;
} {
  const cacheCtx = useContext(TradesCacheContext);
  const nav = useContext(NavigatorContext);
  const cache = opts.keep ? cacheCtx : null;
  const restored = useMemo(
    () =>
      cache !== null &&
      (nav?.current.via === 'pop' || nav?.current.via === 'tab') &&
      cache.get() !== null,
    [],
  );
  const controller = useMemo(
    () => createTradesController({ api, pageSize: opts.pageSize, cache, restore: restored }),
    [],
  );
  const [state, setState] = useState<TradesState>(controller.getState());
  const del = useContext(DeletionsContext);
  useEffect(() => {
    const off = controller.subscribe(setState);
    void controller.load();
    return () => {
      off();
      controller.dispose();
    };
  }, [controller]);
  // 開いているタブの根でタブを押した（retap）: 出している分のまま裏で読み直す（9.7 の 3）
  useEffect(
    () =>
      nav?.subscribe(() => {
        if (nav.current.via === 'retap') void controller.reload();
      }),
    [nav, controller],
  );
  return { state, controller, hidden: del?.state.hidden ?? NO_HIDDEN, restored };
}

/** 末尾の印が見えそうになったら（画面の下 600px の手前）続きを読む */
const MORE_MARGIN = '0px 0px 600px 0px';

function TradesScreen({
  empty,
  split,
}: {
  readonly empty: JSX.Element;
  readonly split?: SplitProps;
}) {
  const { state, controller, hidden, restored } = useTrades({ pageSize: LIST_PAGE, keep: true });
  const cache = useContext(TradesCacheContext);
  const observer = useMemo(
    () =>
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(
            (entries) => {
              if (entries.some((e) => e.isIntersecting)) void controller.loadMore();
            },
            { rootMargin: MORE_MARGIN },
          ),
    [controller],
  );
  useEffect(() => () => observer?.disconnect(), [observer]);
  // 位置を覚える（離れるときの戻る・進むでブラウザが位置を変える前の値を持つため、スクロールのたびに）
  useEffect(() => {
    if (!cache) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        cache.setScrollY(window.scrollY);
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [cache]);
  // 戻るで開いたら、読み込み済みの分を描いた直後に覚えていた位置へ戻す
  const pendingScroll = useRef(restored);
  useLayoutEffect(() => {
    if (!pendingScroll.current || state.phase !== 'ready') return;
    pendingScroll.current = false;
    window.scrollTo(0, cache?.scrollY() ?? 0);
  }, [state.phase]);
  // [続きを読み込む] にフォーカスがあったまま最後まで読んでボタンが消えたら、読み足した最初の行（無ければ末尾の文）へ
  // フォーカスを移す（body に落とさない）。読み込み中・失敗の間は同じボタンが残るのでフォーカスはそのまま
  const more = state.phase === 'ready' ? state.more : null;
  const focusAfter = useRef<number | null>(null);
  // 最後にフォーカスを受けたのが [続きを読み込む] か（押す前に末尾の検知で読み込みが始まっていても分かるように）
  const moreFocused = useRef(false);
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      moreFocused.current = (e.target as Element | null)?.id === TRADES_MORE_ID;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);
  useLayoutEffect(() => {
    if (more === 'loading') {
      focusAfter.current = document.querySelectorAll('a.traderow').length;
      return;
    }
    const from = focusAfter.current;
    focusAfter.current = null;
    if (from === null || more !== 'done' || !moreFocused.current) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    moreFocused.current = false;
    const target =
      document.querySelectorAll<HTMLElement>('a.traderow')[from] ??
      document.querySelector<HTMLElement>('.tradelist-end');
    target?.focus({ preventScroll: true });
  }, [more]);
  // 分割（#135）: 右に出す取引 = URL で選んだ取引、無ければ一覧に見えている行の先頭（split-view.ts の splitSelection）
  const ids =
    split && state.phase === 'ready'
      ? sortTrades(visibleTrades(state.trades, hidden)).map((t) => t.id)
      : [];
  const selected = split ? splitSelection(split.id, ids) : null;
  // 右の取引を殻へ知らせる（AI に聞くの文脈。#135 レビュー B2）。分割を離れたら null
  const report = useContext(SplitPaneContext);
  const splitOn = split !== undefined;
  useEffect(() => {
    if (splitOn) report?.(selected);
  }, [selected, splitOn, report]);
  useEffect(() => () => report?.(null), [report]);
  // 右の取引が替わったら、右の列（自分でスクロールする）を先頭へ戻す（一覧の窓の位置は動かさない）
  const pane = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    pane.current?.scrollTo?.(0, 0);
  }, [selected]);
  // チャートを裏で作っている間（#439）: できた分を読み込み済みの行に写す
  const charts = useChartQueue();
  const lastFailed = useRef<string | null>(null);
  const shown =
    charts && state.phase === 'ready'
      ? { ...state, trades: state.trades.map((t) => withChartResult(t, charts.resultOf(t.id))) }
      : state;
  const view = (
    <TradesView
      state={shown}
      charts={charts?.getState() ?? null}
      {...(charts
        ? {
            unsent: (id: string) => charts.unsent(id) === 'lost',
            onResumeCharts: () => {
              charts.resume();
              // 押したボタンは消えるので、フォーカスを進み具合の 1 行へ
              requestAnimationFrame(() => document.getElementById(CHART_LINE_ID)?.focus());
            },
          }
        : {})}
      onFailedChart={(mark) => {
        lastFailed.current = goToFailedChart(mark, lastFailed.current);
      }}
      hidden={hidden}
      empty={empty}
      {...(split
        ? {
            selected,
            // `/trades` から押すと積み、`/trades/{id}` から押すと置き換える（9.7 の 7）
            replaceRows:
              splitRowNav(
                split.id === null ? { name: 'trades' } : { name: 'trade', id: split.id },
              ) === 'replace',
          }
        : {})}
      onReload={() => {
        void controller.load();
      }}
      onRelogin={() => {
        void signOutActive();
      }}
      onMore={() => {
        void controller.loadMore();
      }}
      sentinelRef={(el) => {
        // 描くたびに付け直す（読み足した後も印が見えたままなら、すぐに次を読む）
        observer?.disconnect();
        if (el) observer?.observe(el);
      }}
    />
  );
  if (!split) return view;
  // 取引が 0 件（最後まで読んで空）なら分割しない（右の空の列を置かない。#135 の例 12）
  if (split.id === null && state.phase === 'ready' && ids.length === 0 && state.more === 'done')
    return view;
  return (
    <div class="split">
      <div class="split__list">{view}</div>
      {/* 一覧と詳細の 2 つの h1 を領域の名前でたどれるように（#135 レビュー N3） */}
      <section class="split__detail" data-pane="detail" aria-label="選んだ取引" ref={pane}>
        {selected !== null ? split.detail(selected) : null}
      </section>
    </div>
  );
}

/** チャートのデータが取引と合わない・作れなかった行へ移る（一覧の順。続けて押すと次の該当の行、最後の次は最初）。移った行の href を返す */
function goToFailedChart(mark: 'mismatch' | 'failed', last: string | null): string | null {
  const rows = Array.from(
    document.querySelectorAll(`.tradelist-card .traderow__chart--${mark}`),
  ).flatMap((x) => x.closest<HTMLElement>('a.traderow') ?? []);
  const next = rows[rows.findIndex((r) => r.getAttribute('href') === last) + 1] ?? rows[0];
  if (next === undefined) return null;
  // 押した後のフォーカスは輪が出ないことがあるので、離れるまで印を付ける
  next.dataset.found = 'true';
  next.addEventListener('blur', () => delete next.dataset.found, { once: true });
  next.scrollIntoView({ block: 'center' });
  next.focus({ preventScroll: true });
  return next.getAttribute('href');
}

export interface TradesViewProps {
  readonly state: TradesState;
  readonly hidden: ReadonlySet<string>;
  readonly empty: JSX.Element;
  /** チャートを裏で作る列の状態（#439。無ければ件数だけ） */
  readonly charts?: ChartQueueState | null;
  /** 送れないまま終わった取引か（取引に印が無くても「作れなかった」に数える） */
  readonly unsent?: (id: string) => boolean;
  /** ［続きを作る］ */
  readonly onResumeCharts?: () => void;
  /** ［取引と合わない N 件］・［作れなかった N 件］（該当の行へ） */
  readonly onFailedChart?: (mark: 'mismatch' | 'failed') => void;
  readonly onReload: () => void;
  readonly onRelogin: () => void;
  /** [続きを読み込む]・[もう一度読み込む]（続きの読みの失敗の後） */
  readonly onMore?: () => void;
  /** 末尾の印（続きがあって読んでいないときだけ描く。見えそうになったら続きを読む） */
  readonly sentinelRef?: (el: HTMLDivElement | null) => void;
  /** 取引のタブの分割で右に出している取引（#135。行に現在の印） */
  readonly selected?: string | null;
  /** 行を押すと置き換える（分割で詳細を開いている間。#135） */
  readonly replaceRows?: boolean;
}

/** [続きを読み込む] の ID（読み込み中・失敗の後も同じボタンを残し、フォーカスを保つ） */
export const TRADES_MORE_ID = 'trades-more';

/** 題「取引」と右の件数・「—」の理由の「i」。どの状態でも同じ位置に置く（見出しへのフォーカスを作り直さない） */
function TradesHead({
  count,
  info,
}: {
  readonly count: string | null;
  readonly info: ReturnType<typeof missingInfo>;
}) {
  return (
    <PageHeader
      title="取引"
      actions={
        count === null ? null : (
          <div class="tradeshead">
            <p class="tradeshead__count" id="trades-count">
              {count}
            </p>
            {info !== null ? <InfoTip label={info.label} body={info.body} id={info.id} /> : null}
          </div>
        )
      }
    />
  );
}

/** 題・読み込み中・読めない・空・月の束・続きの段（hook を持たない） */
export function TradesView(p: TradesViewProps) {
  const { state } = p;
  if (state.phase !== 'ready') {
    return (
      <>
        <TradesHead count={null} info={null} />
        <LoadState {...p} />
      </>
    );
  }
  const trades = sortTrades(visibleTrades(state.trades, p.hidden));
  if (trades.length === 0 && state.more === 'done') {
    return (
      <>
        <TradesHead count={null} info={null} />
        {p.empty}
      </>
    );
  }
  // 両建てのまとまりのメンバー（#267・6.5）: 判定の札と R は最初の本玉の行だけ
  const rows = trades.map((t) =>
    withChartMark(
      tradeRow(t, state.instruments, state.accounts, groupRowInfo(t, state.groups)),
      t,
      p.unsent?.(t.id),
    ),
  );
  const done = state.more === 'done';
  // 「—」の理由は題の行の「i」に 1 回。続きがある間は件数を出さない（読み込んだ分だけの数になるため）
  const notes = done ? missingNotes(rows) : notesWhileLoading(missingNotes(rows));
  const end = done && rows.length > LIST_PAGE ? endText(rows.length) : null;
  const status =
    state.more === 'loading'
      ? '続きを読み込んでいます'
      : state.more === 'failed'
        ? ''
        : done
          ? endText(rows.length)
          : countText(rows.length, false);
  return (
    <>
      <TradesHead count={countText(rows.length, done)} info={missingInfo(notes)} />
      <section class="tradelist-card" aria-labelledby="trades-count">
        <ChartStatusLine
          queue={p.charts ?? null}
          counts={chartCounts(
            rows.map((r) => r.chart),
            !done,
          )}
          onResume={p.onResumeCharts}
          onFailed={p.onFailedChart}
        />
        {monthGroups(rows, done).map((g) => (
          <TradeMonth key={g.key} group={g} selected={p.selected} replace={p.replaceRows} />
        ))}
        <MoreState {...p} />
        {end !== null ? (
          <p class="tradelist-end" tabIndex={-1}>
            {end}
          </p>
        ) : null}
        {/* 読み込みの始まりと終わり・件数を伝える（常に置いておき、中身だけを入れ替える） */}
        <p class="sr-only" role="status">
          {status}
        </p>
      </section>
    </>
  );
}

/** 一覧の末尾の段: 続きがある（印と [続きを読み込む]）・読み込み中（同じボタンを押せない形で）・失敗。最後まで読んだら出さない */
function MoreState(p: TradesViewProps) {
  const { state } = p;
  if (state.phase !== 'ready' || state.more === 'done') return null;
  const onMore = p.onMore ?? (() => {});
  const loading = state.more === 'loading';
  const failed = state.more === 'failed';
  if (failed && state.moreErrorKind === 'auth') {
    return (
      <div class="tradelist-more tradelist-more--failed">
        <p key="notice" class="notice notice--error" role="alert">
          {state.moreError}
        </p>
        <Button variant="secondary" icon="logout" onClick={p.onRelogin}>
          もう一度ログイン
        </Button>
      </div>
    );
  }
  return (
    <div class={`tradelist-more${failed ? ' tradelist-more--failed' : ''}`}>
      {failed ? (
        <p key="notice" class="notice notice--error" role="alert">
          {state.moreError}
        </p>
      ) : null}
      {state.more === 'idle' ? (
        <div
          key="sentinel"
          class="tradelist-more__sentinel"
          ref={p.sentinelRef ?? null}
          aria-hidden="true"
        />
      ) : null}
      <button
        key="more"
        id={TRADES_MORE_ID}
        type="button"
        class={buttonClass({ variant: 'secondary' })}
        aria-disabled={loading ? 'true' : undefined}
        aria-busy={loading ? 'true' : undefined}
        onClick={() => {
          if (!loading) onMore();
        }}
      >
        <span>{loading ? '続きを読み込み中…' : failed ? '再読み込み' : '続きを読み込む'}</span>
      </button>
    </div>
  );
}

/** 読み込み中・読めない（一覧・ホーム・詳細・直すで同じ形） */
export function LoadState(p: {
  readonly state: {
    readonly phase: string;
    readonly error?: string | null;
    readonly errorKind?: string | undefined;
  };
  readonly onReload: () => void;
  readonly onRelogin: () => void;
}) {
  if (p.state.phase === 'loadFailed') {
    return (
      <section class="card section">
        <p class="notice notice--error" role="alert">
          {p.state.error}
        </p>
        <div>
          {p.state.errorKind === 'auth' ? (
            <Button variant="secondary" icon="logout" onClick={p.onRelogin}>
              もう一度ログイン
            </Button>
          ) : (
            <Button variant="secondary" onClick={p.onReload}>
              再読み込み
            </Button>
          )}
        </div>
      </section>
    );
  }
  return (
    <p class="loading" role="status">
      読み込んでいます…
    </p>
  );
}
