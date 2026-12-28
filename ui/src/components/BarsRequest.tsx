// 足の依頼の段（#404・設計書 C121・C125）: 足の要約の無い取引の「当時の足」の置き場に、［チャートを作る］ と依頼の 4 つの状態
// （出せる / 依頼中 / 付けられなかった / 出せない）。置き場は当時の足と同じ所: 取引の詳細 = チャートの並びの後ろ・「なぜ」の前、
// 答えの画面 = チャートの 2 枠の後ろ・LC の枠の前（#417 R1）。編集の画面には出さない。
// - 形は答え・詳細で同じ（#417 R2）: 見出しの行 = 題・「i」・右端に操作 1 つ、その下に状態の行（依頼中は頭に札・付けられなかったは
//   理由（誤りの形）と次にすること（注記の形）を縦に 2 つ）。出せるは見出しの行だけ（状態の行は高さ 0）
// - 作れなかった理由に直す場所があるときは、見出しの行の操作を直す場所のボタンにし、［もう一度作る］ は理由の下へ（直さずに押し直すと
//   同じ失敗になるため、先に目に入るのを直す道にする。次にすることの 1 行はボタンと同じことを言うので出さない。#428 のデザインレビュー 5）
// - 状態は保存した取引だけで決める（lib/bars-request.ts の barsRequestState）。通信は lib/bars-request-controller.ts、印の持ち主は
//   画面の controller（送れたら onSaved で写す）
// - ボタンは 3 つの状態で同じ位置の同じ要素（id = <prefix>-bars-request-action）= 取り消しを送っている間もフォーカスが残る
//   （disabled でなく aria-disabled。押しても controller が 2 本目を送らない）。［チャートを作る］ は枠に替わって無くなるので、見出しへ移す
// - 出せないの操作: 詳細 = 時刻を入れに行くリンク（timeHref）、答えの画面 = 同じ画面の時・分の欄へフォーカスを移すボタン（onEnterTime。
//   要求を送らない・URL を変えない。#417 R3）
// - 状態の行は role="status"（「作成待ち、チャートができたら、ここに表示します」が読み上がる）。送れなかったときは赤の 1 行（role="alert"）
// - 作っている間（#431・C128）: 押した瞬間に、要求を待たずに段を当時の足のカードと同じ組・同じ大きさの枠に替える（framed）。中は波のように
//   ゆらぐ足の影と「チャートを作っています」+ 点 3 つ、押した所（見出しの行の右端）に回る印。4 秒を過ぎたら文を替える。できたら同じ
//   大きさの当時の足に替わる（BarsChart の arriving）。作れなかったら同じ枠のまま影を止めて理由と操作を出す（この画面を開いている間は
//   枠のまま = 下の欄を動かさない。開き直すと行だけの形）
// - 作成待ち（手元の道具の番）は題の横の札（ゆっくり明滅する点 1 つ）と破線の輪郭だけ。画面が見えている間は、戻ってきたときと 1 分ごとに
//   取引を読み直す（取引を開いてから 60 回まで・404 とログイン切れで止める）
// - 裏で作る列（#439・C130）: 列にある取引を開いたら先に作り、作っている間は押したときと同じ枠を出す。答えの画面だけ、API が
//   chartAuto を付けた振り返り待ちは開いたときに作り始める（要求は 1 つの取引で 1 回）。結果は列の応答を onSaved で写す
// BarsRequestView は hook を持たない。購読と controller は useBarsRequest（画面の hook の層）
import '../styles/bars.css';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BarsRequest, BarsSummary, StoredTrade } from '../../../core/record';
import { pendingBadge } from '../lib/badge';
import {
  answerBarsRequestState,
  BARS_REQUEST_FAILED,
  BARS_REQUEST_INFO,
  BARS_REQUEST_SEP,
  BARS_REQUEST_SLOW_MS,
  BARS_REQUEST_TEXT,
  type BarsRequestAction,
  type BarsRequestOp,
  type BarsRequestPrefix,
  type BarsRequestState,
  barsRequestIds,
  barsRequestState,
  barsRequestView,
  type FailureFix,
  type FailureFixTarget,
  failureFixOf,
} from '../lib/bars-request';
import {
  type BarsRequestCtlState,
  createBarsRequestController,
  pollWaiting,
} from '../lib/bars-request-controller';
import { chartMarkWith, withChartResult } from '../lib/chart-mark';
import { useChartQueue } from '../lib/chart-queue-context';
import { type ApiFn, createRequest } from '../lib/request';
import { isEditableTarget } from '../lib/shortcuts';
import { Button, buttonClass } from './Button';
import { InfoTip } from './InfoTip';
import { CandleShadow, QueueDot, WaitDots, WaitSpin } from './Waiting';

export interface BarsRequestViewProps {
  readonly prefix: BarsRequestPrefix;
  readonly state: BarsRequestState;
  /** 送っている操作（無ければ null。別の取引を送っている間も押せない形にする） */
  readonly busy: BarsRequestOp | null;
  readonly error: string | null;
  /** この取引のチャートを作っている間（#431） */
  readonly making?: boolean;
  /** 作り始めて 4 秒を過ぎた */
  readonly slow?: boolean;
  /** 当時の足のカードと同じ大きさの枠で出す（作っている間と、この画面で押した後の結果） */
  readonly framed?: boolean;
  /** 画面の保存中など（押せない） */
  readonly disabled?: boolean;
  /** 出せないときに時刻を入れに行く先（詳細だけ。無ければ文だけ） */
  readonly timeHref?: string | null;
  /** 出せないときに同じ画面の時・分の欄へ移る（答えの画面だけ。#417 R3） */
  readonly onEnterTime?: () => void;
  /** 付けられなかったの直す場所への道（lib/bars-request.ts の failureFixOf。無ければ文だけ） */
  readonly fix?: FailureFix | null;
  readonly onPress: (op: BarsRequestOp) => void;
}

export function BarsRequestView(p: BarsRequestViewProps) {
  const ids = barsRequestIds(p.prefix);
  const v = barsRequestView(p.state, {
    busy: p.busy,
    error: p.error,
    making: p.making === true,
    slow: p.slow === true,
  });
  const a = v.action;
  const badge = pendingBadge();
  // 作れなかった理由に直す場所がある（見出しの行 = 直す場所・理由の下 = ［もう一度作る］）
  const fixFirst = v.tone === 'failed' && p.fix != null;
  // 作成待ちの直す場所は文の下（見出しの行は札と ［取り消す］ のまま。#431 の再レビュー A）
  const waitFix = v.badge !== null && p.fix ? p.fix : null;
  const actionButton = (a: BarsRequestAction, second = false) => (
    <button
      type="button"
      id={second ? ids.second : ids.action}
      class={buttonClass({
        variant: 'secondary',
        size: 'sm',
        class: a.quiet ? 'bars__reqact bars__reqact--quiet' : 'bars__reqact',
      })}
      aria-label={a.name}
      aria-disabled={a.busy ? 'true' : undefined}
      aria-busy={a.busy ? 'true' : undefined}
      disabled={p.disabled}
      onClick={() => {
        if (!a.busy) p.onPress(a.op);
      }}
    >
      <span>{a.label}</span>
    </button>
  );
  const fixButton = (fix: FailureFix, variant: 'secondary' | 'tonal') =>
    'href' in fix ? (
      <Button
        href={fix.href}
        id={ids.fix}
        variant={variant}
        size="sm"
        class={variant === 'secondary' ? 'bars__reqact' : undefined}
      >
        {fix.label}
      </Button>
    ) : (
      <Button
        id={ids.fix}
        variant={variant}
        size="sm"
        class={variant === 'secondary' ? 'bars__reqact' : undefined}
        onClick={fix.press}
      >
        {fix.label}
      </Button>
    );
  // 見出しの行の右端の操作（直す場所 → 状態のボタン → 時刻を入れる道）
  const lead =
    fixFirst && p.fix ? (
      fixButton(p.fix, 'secondary')
    ) : a ? (
      actionButton(a)
    ) : p.making ? null : p.state.kind === 'noTime' && p.onEnterTime ? (
      // 要求を送らずフォーカスを移すだけなので、画面の保存中・時刻の送信中も押せる（disabled を受けない）
      <button
        type="button"
        id={ids.action}
        class={buttonClass({ variant: 'secondary', size: 'sm', class: 'bars__reqact' })}
        onClick={p.onEnterTime}
      >
        <span>{BARS_REQUEST_TEXT.enterTime}</span>
      </button>
    ) : p.state.kind === 'noTime' && p.timeHref ? (
      <Button href={p.timeHref} id={ids.action} variant="secondary" size="sm" class="bars__reqact">
        {BARS_REQUEST_TEXT.enterTime}
      </Button>
    ) : null;
  // 作れなかった理由に直す場所があるとき、理由の下に ［もう一度作る］（見出しの行は直す場所。#428 のデザインレビュー 5）。
  // 作成待ちで今その場で作れるときは、下に ［今すぐ作る］ / ［もう一度作る］（［取り消す］ はいつも見出しの行の右端。#431）
  const below =
    fixFirst && a ? (
      actionButton(a)
    ) : waitFix || v.second ? (
      <>
        {waitFix ? fixButton(waitFix, 'secondary') : null}
        {v.second ? actionButton(v.second, true) : null}
      </>
    ) : null;
  /* 状態の行は空でも置く（読み上げの領域を先に作る = 押した後の文が読み上がる。空のときは高さ 0）。依頼中の破線の札
     （振り返り待ちと同じ中立の札。#404 のデザインレビュー 3）は題の横。付けられなかったは理由を誤りの 1 行の形（失敗と分かる。#404 の
     デザインレビュー 4）・その下に次にすること（注記の形。#417 R5） */
  const line = (
    <p class="field__hint bars__reqline" id={ids.line} role="status">
      {/* 札は題の横（枠でも行だけの形でも同じ位置）。読み上げは状態の行の頭で、間に区切り（1 語に続けない。#417 のコードレビュー 1） */}
      {v.badge ? <span class="sr-only">{`${v.badge}${BARS_REQUEST_SEP}`}</span> : null}
      {v.line === null ? null : v.tone === 'failed' ? (
        <span class="field__error bars__reqreason">{v.line}</span>
      ) : (
        <span class="bars__reqtext">
          {v.line}
          {p.making ? <WaitDots /> : null}
        </span>
      )}
      {v.next && !fixFirst ? <span class="bars__reqnext">{v.next}</span> : null}
      {waitFix ? <span class="bars__reqnext">{BARS_REQUEST_TEXT.fixHint}</span> : null}
    </p>
  );
  const error = v.error ? (
    <p class="field__error bars__reqerror" id={ids.error} role="alert">
      {v.error}
    </p>
  ) : null;
  return (
    <section
      class={
        // 答えの画面のチャートはカードの中の下に「足を押すと…」の行を持つ。待ちの枠はその分も含めた高さ（bars--pick）
        p.framed
          ? `bars bars--request bars--framed${p.prefix === 'answer' ? ' bars--pick' : ''}`
          : 'bars bars--request'
      }
      id={ids.section}
      aria-labelledby={ids.title}
      aria-busy={p.making ? 'true' : undefined}
    >
      <div class={p.framed ? 'bars__card' : 'bars__card bars__reqcard'}>
        <div class="bars__head bars__reqhead">
          <h2 class="bars__title" id={ids.title} tabIndex={-1}>
            {BARS_REQUEST_TEXT.title}
          </h2>
          <InfoTip label={BARS_REQUEST_INFO.label} body={BARS_REQUEST_INFO.body} id={ids.info} />
          {v.badge ? (
            <span class={`${badge.className} bars__reqbadge`} aria-hidden="true">
              <QueueDot />
              <span>{v.badge}</span>
            </span>
          ) : null}
          {p.making ? <WaitSpin /> : lead}
        </div>
        {p.framed ? (
          <div
            class={
              p.making
                ? 'bars__frame bars__frame--wait'
                : 'bars__frame bars__frame--wait bars__frame--said'
            }
            key="frame"
          >
            <CandleShadow look={p.making ? 'moving' : v.badge ? 'outline' : 'still'} />
            <div class="bars__waitbody">
              {line}
              {error}
              {below ? <div class="bars__waitacts">{below}</div> : null}
            </div>
          </div>
        ) : (
          <>
            {line}
            {below ? <div class="bars__reqfix">{below}</div> : null}
            {error}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * 画面の hook の層: 依頼の controller を持ち、保存した取引から段の形を返す（段を出さない取引は null）。
 * onSaved は画面の controller の applyBarsRequest（今開いている取引の応答だけを写す）
 */
export function useBarsRequest(
  trade: StoredTrade | null,
  deps: {
    readonly api: ApiFn;
    readonly prefix: BarsRequestPrefix;
    readonly onSaved: (
      req: BarsRequest | null,
      updatedAt?: number,
      bars?: BarsSummary | null,
      chartNow?: boolean,
    ) => void;
    /** 出せないときに時刻を入れに行く先（詳細だけ） */
    readonly timeHref?: string | null;
    /** 出せないときに同じ画面の時・分の欄へ移る（答えの画面だけ。付けられなかった noBarAtTime の直す道にも使う） */
    readonly onEnterTime?: () => void;
    /** 付けられなかったの直す場所（詳細だけ。lib/bars-request.ts の failureFixHrefs） */
    readonly fixHrefs?: Readonly<Partial<Record<FailureFixTarget, string | null>>>;
    /** 答えの画面: 作成待ちの直す場所（取引の欄のシートを開く） */
    readonly onFixRecord?: () => void;
    /** 答えの画面: 日付だけのエントリーに保存済みと違う時・分を入れた間（date-only-view.ts の entryClockTyped） */
    readonly entryTyped?: boolean;
  },
): Omit<BarsRequestViewProps, 'disabled'> | null {
  const { api, prefix } = deps;
  const tradeId = trade?.id ?? null;
  // 応答が届いた時点の取引と onSaved（描くたびに替わる閉包を controller に渡し直さない）
  const queue = useChartQueue();
  // この画面で押した取引（結果が届いたら、裏で作る列に残った「作れなかった」「まだ作っていない」を消す。#439）
  const pressed = useRef<StoredTrade | null>(null);
  const live = useRef({ tradeId, trade, onSaved: deps.onSaved, queue });
  live.current = { tradeId, trade, onSaved: deps.onSaved, queue };
  const controller = useMemo(
    () =>
      createBarsRequestController({
        request: createRequest(api),
        onSaved: (id, req, updatedAt, bars, now) => {
          const t = pressed.current;
          if (t?.id === id) live.current.queue?.handled(id, chartMarkWith(t, req, bars ?? null));
          if (live.current.tradeId === id) live.current.onSaved(req, updatedAt, bars, now);
        },
        current: (id) => (live.current.tradeId === id ? live.current.trade : null),
      }),
    [api],
  );
  const [ctl, setCtl] = useState<BarsRequestCtlState>(controller.getState());
  useEffect(() => {
    const off = controller.subscribe(setCtl);
    return () => {
      off();
      controller.dispose();
    };
  }, [controller]);
  // 別の取引を開いた: 前の取引の誤りの文を消す
  useEffect(() => {
    controller.clearError();
  }, [controller, tradeId]);

  const state =
    prefix === 'answer'
      ? answerBarsRequestState(trade, deps.entryTyped === true)
      : barsRequestState(trade);
  const mine = ctl.tradeId === tradeId;

  // 裏で作る列（#439）
  const open = state?.kind === 'ready' || state?.kind === 'requested';
  const auto =
    prefix === 'answer' &&
    trade?.chartAuto === true &&
    state?.kind === 'ready' &&
    queue !== null &&
    tradeId !== null &&
    !queue.attempted(tradeId);
  const queued = open && tradeId !== null && (auto || queue?.has(tradeId) === true);
  useEffect(() => {
    if (queue && tradeId !== null && queued) queue.open(tradeId, auto);
  }, [queue, tradeId, queued, auto]);
  // 止まった列の残りの取引を開いたら、その取引から続ける（開いたときの 1 回だけ。また止まれば押せる形に戻る）
  useEffect(() => {
    if (queue && tradeId !== null && queue.unsent(tradeId) === 'left') queue.open(tradeId, false);
  }, [queue, tradeId]);
  const result = tradeId === null ? undefined : queue?.resultOf(tradeId);
  // 描く前に写す（作っている枠 → 結果の間に、押す前の形を 1 回描かない）
  useLayoutEffect(() => {
    if (trade === null || result === undefined || withChartResult(trade, result) === trade) return;
    live.current.onSaved(
      result.barsRequest ?? null,
      result.updatedAt,
      result.bars ?? null,
      result.chartNow === true,
    );
  }, [trade, result]);

  const making = queued || (mine && ctl.busy === 'request');

  // 4 秒を過ぎたら文を替える（動きっぱなしで何も言わない時間を作らない。要求そのものは controller の上限で必ず終わる）
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!making) return;
    const t = setTimeout(() => setSlow(true), BARS_REQUEST_SLOW_MS);
    return () => clearTimeout(t);
  }, [making]);

  // この画面で押した取引は、結果も枠のまま出す（取り消したら行だけの形へ）
  const [framedId, setFramedId] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (queued) setFramedId(tradeId);
  }, [queued, tradeId]);
  // 押した後はボタンが無くなるので、フォーカスを見出しへ（本人がほかへ移したら追わない）。結果が出て 1 回見たら下ろす
  // （その後の描き直しで、押した所から外れたフォーカスを引き戻さない）
  const follow = useRef<'off' | 'on' | 'last'>('off');
  const [, setSettled] = useState(0);
  const shown = state !== null;
  useEffect(() => {
    if (follow.current === 'off') return;
    if (follow.current === 'last') follow.current = 'off';
    const at = document.activeElement;
    const titles = [barsRequestIds(prefix).title, `${prefix}-bars-title`];
    if (at && at !== document.body) {
      if (!titles.includes(at.id)) follow.current = 'off';
      return;
    }
    document.getElementById(titles[shown ? 0 : 1] as string)?.focus({ preventScroll: true });
  });

  // 作成待ちの間の読み直し: 画面に戻ったときと 1 分ごと（見えている間だけ・文字を入れている間は枠を割り込ませない）
  const waiting = state?.kind === 'requested' && !making;
  // 読み直した回数と「もう読まない」（404・ログイン切れ）は取引ごと
  const count = useRef({ id: tradeId, n: 0 });
  if (count.current.id !== tradeId) count.current = { id: tradeId, n: 0 };
  useEffect(() => {
    if (!waiting || tradeId === null) return;
    return pollWaiting({
      count: count.current,
      refresh: () => controller.refresh(tradeId),
      typing: () => {
        const el = document.activeElement as HTMLElement | null;
        return (
          el !== null && isEditableTarget(el.tagName, el.getAttribute('type'), el.isContentEditable)
        );
      },
      page: document,
      now: Date.now,
    });
  }, [controller, waiting, tradeId]);

  if (state === null || tradeId === null) return null;
  return {
    prefix,
    state,
    // 送っている間は取引によらず押せない形（分割で右を替えても、押せる見た目なのに押しても何も起きない、を作らない）
    busy: ctl.busy,
    error:
      (mine ? ctl.error : null) ??
      // 裏で送れないまま終わった取引（#439）。押して送れたら状態が替わって消える
      (state.kind === 'ready' && ctl.busy === null && queue?.unsent(tradeId)
        ? BARS_REQUEST_FAILED.other
        : null),
    making,
    slow: making && slow,
    framed: queued || framedId === tradeId,
    ...(deps.timeHref ? { timeHref: deps.timeHref } : {}),
    ...(deps.onEnterTime ? { onEnterTime: deps.onEnterTime } : {}),
    fix: failureFixOf(state, {
      ...(deps.fixHrefs ? { hrefs: deps.fixHrefs } : {}),
      ...(deps.onEnterTime ? { onTime: deps.onEnterTime } : {}),
      ...(deps.onFixRecord ? { onRecord: deps.onFixRecord } : {}),
    }),
    onPress: (op) => {
      // 送らない押下（送っている間・状態が替わった直後の 2 度押し）では何も替えない
      if (!controller.canSend()) return;
      follow.current = 'on';
      if (op === 'request') setFramedId(tradeId);
      pressed.current = trade;
      void controller.send(tradeId, op).then(() => {
        pressed.current = null;
        if (op === 'cancel' && controller.getState().error === null) setFramedId(null);
        if (follow.current === 'on') follow.current = 'last';
        setSettled((n) => n + 1);
      });
    },
  };
}
