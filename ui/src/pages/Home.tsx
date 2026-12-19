// ホーム（タブ 1。`/`。#128。設計書 0.4 の K18・9.2 のホーム・ui-guidelines 9.4）: スクロールしない 1 画面。
// 上から 小さな見出し（印 + 「損失ノート」と今日の日付）→（書きかけがあれば「記録の書きかけがあります ›」）→ 直近の流れ（主役。
// 押すと取引のタブ。#35）→ 今月の規律（計画どおり率と規律コストの 2 つの数字と小さな曲線。期間は今月に固定・取り込みを外す。
// 押すと振り返りのタブを今月で。#88・C44）→ 直近の取引 3 件（詰めた行）と「すべての取引 ›」。期間の選択・内訳・表・注記は
// 振り返りのタブ（`/review`）へ移した。［記録する］ は下のタブの ［＋ 記録］ だけ（#127）。
// 読むのは決済の新しい順の先頭 10 件（直近の流れと直近の取引。#87）と、今月の範囲の取引（今月の規律。直近とは別に読む =
// 失敗を巻き込まない。#88 KEEP-4）。Home・HomeView は hook を持たない（App のテストが 1 段だけ呼ぶ）。等倍の文字で窓に入らない
// 高さでは 3 件目の行から CSS で隠し、文字の拡大では縦に伸びる（切らない。9.4）
// 両建て（#268・6.5）: 直近の流れの 10 行に両建てのまとまりのメンバー（逆参照 positionGroupId）があるときだけ、その行の決済の時刻の
// 範囲を範囲の入口で読み、まとまりと範囲の外のメンバーで 1 点にまとめる（無ければ要求を増やさない。読めなければ今の並び）
// 振り返り待ち（#370・C106）: 振り返り待ちの列（`GET /api/trades?pending=true`。全件の ID と時刻だけ）を別に 1 回読み、1 件以上なら
// 書きかけの行の下に「振り返り待ち N 件 ›」（押すと古い順の 1 件目の画面）。読めなければ行を出さない（ほかを巻き込まない）
import type { JSX } from 'preact';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { InstrumentRecord, StoredTrade } from '../../../core/record';
import { api, signOutActive } from '../auth/session';
import { EmptyState } from '../components/EmptyState';
import { DraftRow, HomeHead, HomeRecent, MonthCard, PendingRow } from '../components/HomeCards';
import { StreakSection } from '../components/StreakStrip';
import { answerHref, firstOf, pendingCount, pendingRowText } from '../lib/answer-queue';
import { createQueueController, type QueueState } from '../lib/answer-queue-controller';
import { recordKey } from '../lib/drafts';
import { DraftsKeptContext } from '../lib/drafts-context';
import { FormContext } from '../lib/form-context';
import type { FormFactor } from '../lib/form-factor';
import { homeDate, homeLayoutOf, type MonthSlot, monthCard, monthHrefAt } from '../lib/home-view';
import { monthSelection, periodRange, reviewHref, ymdOf, ymdText } from '../lib/period';
import { groupRowInfo } from '../lib/position-group';
import { createReviewController, type ExitRange, type ReviewState } from '../lib/review-controller';
import { type GroupSource, positionGroupIdOf } from '../lib/review-units';
import { reviewModelFor } from '../lib/review-view';
import { NavigatorContext } from '../lib/router';
import { streakModel, streakWindow } from '../lib/streak';
import { fillStreakWindow } from '../lib/streak-fill';
import { HOME_LIMIT } from '../lib/trade-pages';
import { recentRows, visibleTrades } from '../lib/trade-view';
import type { TradesController, TradesState } from '../lib/trades-controller';
import { LoadState, useTrades } from './Trades';

export function Home() {
  return (
    <HomeScreen
      empty={
        <EmptyState
          art="firstRecord"
          title="最初の取引を記録しましょう"
          description="決済したら、その場で 30 秒。[記録] を押して、決済明細とチャートのスクショを貼り付け、LC と 2 つの質問に答えると判定が表示されます。"
        />
      }
    />
  );
}

const NO_INSTRUMENTS: readonly InstrumentRecord[] = [];

/** 今月の規律（今月 1 日〜今日の範囲を読む。「今」は開いたとき・タブを押し直したときに読む） */
function useMonth(instruments: readonly InstrumentRecord[], hidden: ReadonlySet<string>) {
  const nav = useContext(NavigatorContext);
  const [now, setNow] = useState(() => Date.now());
  const sel = useMemo(() => monthSelection(), []);
  const range = useMemo(() => periodRange(sel, now), [sel, now]);
  const controller = useMemo(() => createReviewController({ api }), []);
  const [state, setState] = useState<ReviewState>(controller.getState());
  useEffect(() => {
    const off = controller.subscribe(setState);
    return () => {
      off();
      controller.dispose();
    };
  }, [controller]);
  const from = range.ok ? range.from : null;
  const to = range.ok ? range.to : null;
  useEffect(() => {
    void controller.load(from === null || to === null ? null : { from, to });
  }, [controller, from, to]);
  // ホームの根でタブを押した（retap）: 日をまたいでいれば今日に合わせ、裏で読み直す（9.7 の 3）
  useEffect(
    () =>
      nav?.subscribe(() => {
        if (nav.current.via !== 'retap') return;
        const t = Date.now();
        if (ymdText(ymdOf(t)) !== ymdText(ymdOf(now))) setNow(t);
        else void controller.reload();
      }),
    [nav, controller, now],
  );
  const model = useMemo(
    () => reviewModelFor(state, range, { hidden, includeImports: false, instruments, now }),
    [state, range, hidden, instruments, now],
  );
  const slot: MonthSlot = {
    state,
    card: model ? monthCard(model, range, sel) : null,
    onReload: () => {
      void controller.reload();
    },
    onRelogin: () => {
      void signOutActive();
    },
  };
  return { slot, now, href: reviewHref(sel), hrefAtClick: () => monthHrefAt(now, Date.now()) };
}

/** 範囲の入口の長さの上限（API の 367 日より 1 日短く。端の丸めの余裕） */
const MAX_STREAK_SPAN_MS = 366 * 86_400_000;

/**
 * 直近の流れの 10 行にまとまりのメンバーがあれば、その行の決済の時刻の範囲（[最も古い決済, 最も新しい決済 + 1ms)。長さは 366 日まで）。
 * 無ければ null（読まない）
 */
export function streakGroupRange(
  trades: readonly StoredTrade[],
  hidden: ReadonlySet<string>,
): ExitRange | null {
  const window = streakWindow(trades, hidden);
  if (!window.some((t) => positionGroupIdOf(t) !== undefined)) return null;
  const times = window.map((t) => t.record.exit.time);
  const to = Math.max(...times) + 1;
  return { from: Math.max(Math.min(...times), to - MAX_STREAK_SPAN_MS), to };
}

/** 直近の流れのまとまり（要るときだけ読む。読み終えるまで・失敗は undefined = 今の並び） */
function useStreakGroups(state: TradesState, hidden: ReadonlySet<string>): GroupSource | undefined {
  const range = state.phase === 'ready' ? streakGroupRange(state.trades, hidden) : null;
  const from = range?.from ?? null;
  const to = range?.to ?? null;
  const controller = useMemo(() => createReviewController({ api }), []);
  const [groups, setGroups] = useState<ReviewState>(controller.getState());
  useEffect(() => {
    const off = controller.subscribe(setGroups);
    return () => {
      off();
      controller.dispose();
    };
  }, [controller]);
  useEffect(() => {
    void controller.load(from === null || to === null ? null : { from, to });
  }, [controller, from, to]);
  if (groups.phase !== 'ready' || from === null) return undefined;
  return {
    groups: groups.groups,
    groupMembers: [...groups.trades, ...(groups.groupMembers ?? [])],
  };
}

/**
 * 直近の流れの窓を振り返り待ち（#363）を除いた新しい 10 件にそろえる。読み込むたび（最初と ［再読み込み］）に 1 回、足りず続きが
 * ある間だけ続きのページを読む（上限は streak-fill.ts の STREAK_FILL_PAGES）。まとまりの範囲（streakGroupRange）は読み足した後の
 * state.trades の窓で決まる
 */
function useStreakFill(
  state: TradesState,
  controller: TradesController,
  hidden: ReadonlySet<string>,
) {
  const ready = state.phase === 'ready';
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  useEffect(() => {
    if (ready) void fillStreakWindow(controller, hiddenRef.current);
  }, [controller, ready]);
}

/** 振り返り待ちの列（開いたとき・タブの押し直しで 1 回読む。#370） */
function usePendingQueue(): QueueState {
  const nav = useContext(NavigatorContext);
  const controller = useMemo(() => createQueueController({ api }), []);
  const [state, setState] = useState<QueueState>(controller.getState());
  useEffect(() => {
    const off = controller.subscribe(setState);
    void controller.load();
    return () => {
      off();
      controller.dispose();
    };
  }, [controller]);
  useEffect(
    () =>
      nav?.subscribe(() => {
        if (nav.current.via === 'retap') void controller.load();
      }),
    [nav, controller],
  );
  return state;
}

/** ホームの振り返り待ちの行の形（行を出さないなら null） */
export function pendingRowOf(q: QueueState, hidden: ReadonlySet<string>): PendingRowModel | null {
  if (q.phase !== 'ready') return null;
  const count = pendingCount(q.items, hidden, q.truncated);
  const first = firstOf(q.items, hidden);
  if (count.n === 0 || first === null) return null;
  return { text: pendingRowText(count), n: count.n, more: count.more, href: answerHref(first) };
}

/** ホームの振り返り待ちの行の形（text = 読み上げ・検査の文字「振り返り待ち N 件」） */
export interface PendingRowModel {
  readonly text: string;
  readonly n: number;
  readonly more: boolean;
  readonly href: string;
}

function HomeScreen({ empty }: { readonly empty: JSX.Element }) {
  const { state, controller, hidden } = useTrades({ pageSize: HOME_LIMIT });
  useStreakFill(state, controller, hidden);
  const month = useMonth(state.phase === 'ready' ? state.instruments : NO_INSTRUMENTS, hidden);
  const streakGroups = useStreakGroups(state, hidden);
  const kept = useContext(DraftsKeptContext);
  const form = useContext(FormContext);
  const queue = usePendingQueue();
  const pending = pendingRowOf(queue, hidden);
  return (
    <HomeView
      state={state}
      form={form}
      hidden={hidden}
      empty={empty}
      today={homeDate(month.now)}
      now={month.now}
      month={month.slot}
      monthHref={month.href}
      monthHrefAtClick={month.hrefAtClick}
      draft={kept.has(recordKey())}
      {...(pending ? { pending } : {})}
      {...(streakGroups === undefined ? {} : { streakGroups })}
      onReload={() => {
        void controller.load();
      }}
      onRelogin={() => {
        void signOutActive();
      }}
    />
  );
}

export interface HomeViewProps {
  readonly state: TradesState;
  readonly hidden: ReadonlySet<string>;
  readonly empty: JSX.Element;
  readonly onReload: () => void;
  readonly onRelogin: () => void;
  /** 見出しの今日の日付（「11月19日（木）」） */
  readonly today?: string;
  /** 今（詰めた行の日付の年を出すか。無ければ描くとき） */
  readonly now?: number;
  /** 今月の規律（無ければ出さない） */
  readonly month?: MonthSlot;
  /** 今月の規律のカードを押した先（無ければ month.card.href） */
  readonly monthHref?: string;
  /** 押した時点の行き先（描いた日と日をまたいでいれば、カードと同じ範囲の指定の期間。#142 のレビュー 3） */
  readonly monthHrefAtClick?: () => string;
  /** 記録する画面の書きかけを残している（「記録の書きかけがあります ›」） */
  readonly draft?: boolean;
  /** 振り返り待ちの行（#370。無ければ出さない） */
  readonly pending?: PendingRowModel;
  /** 直近の流れのまとまり（#268。無ければまとまりを組まない） */
  readonly streakGroups?: GroupSource;
  /** 画面の形（#353。横・広いは 2 列。無ければ縦） */
  readonly form?: FormFactor | null;
}

/** ホームの 1 画面（hook を持たない）。取引が 0 件なら見出しの下に空の状態（［＋ 記録］ を指す一言。ボタンは足さない） */
export function HomeView(p: HomeViewProps) {
  const { state } = p;
  const head = <HomeHead today={p.today ?? ''} />;
  const pendingRow = p.pending ? (
    <PendingRow n={p.pending.n} more={p.pending.more} href={p.pending.href} />
  ) : null;
  const draft = (
    <>
      {p.draft ? <DraftRow /> : null}
      {pendingRow}
    </>
  );
  if (state.phase !== 'ready') {
    return (
      <div class="home">
        {head}
        {draft}
        <LoadState {...p} />
      </div>
    );
  }
  const visible = visibleTrades(state.trades, p.hidden);
  if (visible.length === 0) {
    return (
      <div class="home">
        {head}
        {draft}
        {p.empty}
      </div>
    );
  }
  const layout = homeLayoutOf(p.form);
  const rows = recentRows(visible, state.instruments, layout.recent, state.accounts, (t) =>
    groupRowInfo(t, state.groups),
  );
  const streak = streakModel(state.trades, p.hidden, p.streakGroups);
  const href = p.monthHref ?? p.month?.card?.href ?? '/review';
  // 2 列（#353。横・広い）: 左 = 直近の流れと今月の規律、右 = 直近の取引。列の箱は縦の形では display: contents（並びは今の 1 列）
  return (
    <div class={layout.cols ? 'home home--cols' : 'home'}>
      {head}
      {p.draft ? <DraftRow /> : null}
      <div class="home__cols">
        <div class="home__main">
          {/* 振り返り待ちの行: 縦は書きかけの行の直下（列の箱は display: contents）、横・広いは左の列の先頭（全幅にしない。#370 の
              デザインレビュー 3） */}
          {pendingRow}
          {streak ? <StreakSection model={streak} id="home-streak" /> : null}
          {p.month ? (
            <MonthCard
              {...p.month}
              href={href}
              curve={layout.curve}
              {...(p.monthHrefAtClick ? { hrefAtClick: p.monthHrefAtClick } : {})}
            />
          ) : null}
        </div>
        <div class="home__side">
          <HomeRecent rows={rows} now={p.now ?? Date.now()} />
        </div>
      </div>
    </div>
  );
}
