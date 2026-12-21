// 足の依頼の段（#404・設計書 C121・C125）: 足の要約の無い取引の「当時の足」の置き場に、［チャートを作る］ と依頼の 4 つの状態
// （出せる / 依頼中 / 付けられなかった / 出せない）。置き場は当時の足と同じ所: 取引の詳細 = チャートの並びの後ろ・「なぜ」の前、
// 答えの画面 = チャートの 2 枠の後ろ・LC の枠の前（#417 R1）。編集の画面には出さない。
// - 形は答え・詳細で同じ（#417 R2）: 見出しの行 = 題・「i」・右端に操作 1 つ、その下に状態の行（依頼中は頭に札・付けられなかったは
//   理由（誤りの形）と次にすること（注記の形）を縦に 2 つ）。出せるは見出しの行だけ（状態の行は高さ 0）
// - 作れなかった理由に直す場所があるときは、見出しの行の操作を直す場所のボタンにし、［もう一度作る］ は理由の下へ（直さずに押し直すと
//   同じ失敗になるため、先に目に入るのを直す道にする。次にすることの 1 行はボタンと同じことを言うので出さない。#428 のデザインレビュー 5）
// - 状態は保存した取引だけで決める（lib/bars-request.ts の barsRequestState）。通信は lib/bars-request-controller.ts、印の持ち主は
//   画面の controller（送れたら onSaved で写す）
// - ボタンは 3 つの状態で同じ位置の同じ要素（id = <prefix>-bars-request-action）= 押した後もフォーカスが残る。送っている間は
//   aria-disabled（disabled にするとフォーカスが外れる）で、押しても controller が 2 本目を送らない
// - 出せないの操作: 詳細 = 時刻を入れに行くリンク（timeHref）、答えの画面 = 同じ画面の時・分の欄へフォーカスを移すボタン（onEnterTime。
//   要求を送らない・URL を変えない。#417 R3）
// - 状態の行は role="status"（押した後の「作成待ち、できたら、ここに表示します」が読み上がる）。送れなかったときは赤の 1 行（role="alert"）
// BarsRequestView は hook を持たない。購読と controller は useBarsRequest（画面の hook の層）
import '../styles/bars.css';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BarsRequest, StoredTrade } from '../../../core/record';
import { pendingBadge } from '../lib/badge';
import {
  answerBarsRequestState,
  BARS_REQUEST_INFO,
  BARS_REQUEST_SEP,
  BARS_REQUEST_TEXT,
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
} from '../lib/bars-request-controller';
import { type ApiFn, createRequest } from '../lib/request';
import { Button, buttonClass } from './Button';
import { Icon } from './Icon';
import { InfoTip } from './InfoTip';

export interface BarsRequestViewProps {
  readonly prefix: BarsRequestPrefix;
  readonly state: BarsRequestState;
  /** 送っている操作（無ければ null。別の取引を送っている間も押せない形にする） */
  readonly busy: BarsRequestOp | null;
  readonly error: string | null;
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
  const v = barsRequestView(p.state, { busy: p.busy, error: p.error });
  const a = v.action;
  const badge = pendingBadge();
  // 作れなかった理由に直す場所がある（見出しの行 = 直す場所・理由の下 = ［もう一度作る］）
  const fixFirst = v.tone === 'failed' && p.fix != null;
  const actionButton = (a: NonNullable<typeof v.action>) => (
    <button
      type="button"
      id={ids.action}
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
  return (
    <section class="bars bars--request" id={ids.section} aria-labelledby={ids.title}>
      <div class="bars__card bars__reqcard">
        <div class="bars__head bars__reqhead">
          <h2 class="bars__title" id={ids.title}>
            {BARS_REQUEST_TEXT.title}
          </h2>
          <InfoTip label={BARS_REQUEST_INFO.label} body={BARS_REQUEST_INFO.body} id={ids.info} />
          {fixFirst && p.fix ? (
            fixButton(p.fix, 'secondary')
          ) : a ? (
            actionButton(a)
          ) : p.state.kind === 'noTime' && p.onEnterTime ? (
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
            <Button
              href={p.timeHref}
              id={ids.action}
              variant="secondary"
              size="sm"
              class="bars__reqact"
            >
              {BARS_REQUEST_TEXT.enterTime}
            </Button>
          ) : null}
        </div>
        {/* 状態の行は空でも置く（読み上げの領域を先に作る = 押した後の文が読み上がる。空のときは高さ 0）。依頼中は頭に破線の札
            （振り返り待ちと同じ中立の札。#404 のデザインレビュー 3）。付けられなかったは理由を誤りの 1 行の形（失敗と分かる。#404 の
            デザインレビュー 4）・その下に次にすること（注記の形。#417 R5） */}
        <p class="field__hint bars__reqline" id={ids.line} role="status">
          {v.badge ? (
            // 札と文は 1 つの行の中で縦の中央をそろえ、間に見えない区切り（読み上げで 1 語に続けない。#417 のコードレビュー 1）
            <span class="bars__reqstate">
              <span class={`${badge.className} bars__reqbadge`}>
                <Icon name={badge.symbol} class="badge__mark" />
                <span>{v.badge}</span>
              </span>
              <span class="sr-only">{BARS_REQUEST_SEP}</span>
              <span class="bars__reqtext">{v.line}</span>
            </span>
          ) : v.line === null ? null : v.tone === 'failed' ? (
            <span class="field__error bars__reqreason">{v.line}</span>
          ) : (
            <span class="bars__reqtext">{v.line}</span>
          )}
          {v.next && !fixFirst ? <span class="bars__reqnext">{v.next}</span> : null}
        </p>
        {/* 作れなかった理由に直す場所があるとき、理由の下に ［もう一度作る］（見出しの行は直す場所。#428 のデザインレビュー 5） */}
        {fixFirst && a ? <div class="bars__reqfix">{actionButton(a)}</div> : null}
        {v.error ? (
          <p class="field__error bars__reqerror" id={ids.error} role="alert">
            {v.error}
          </p>
        ) : null}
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
    readonly onSaved: (req: BarsRequest | null, updatedAt?: number) => void;
    /** 出せないときに時刻を入れに行く先（詳細だけ） */
    readonly timeHref?: string | null;
    /** 出せないときに同じ画面の時・分の欄へ移る（答えの画面だけ。付けられなかった noBarAtTime の直す道にも使う） */
    readonly onEnterTime?: () => void;
    /** 付けられなかったの直す場所（詳細だけ。lib/bars-request.ts の failureFixHrefs） */
    readonly fixHrefs?: Readonly<Partial<Record<FailureFixTarget, string | null>>>;
    /** 答えの画面: 日付だけのエントリーに保存済みと違う時・分を入れた間（date-only-view.ts の entryClockTyped） */
    readonly entryTyped?: boolean;
  },
): Omit<BarsRequestViewProps, 'disabled'> | null {
  const { api, prefix } = deps;
  const tradeId = trade?.id ?? null;
  // 応答が届いた時点の取引と onSaved（描くたびに替わる閉包を controller に渡し直さない）
  const live = useRef({ tradeId, onSaved: deps.onSaved });
  live.current = { tradeId, onSaved: deps.onSaved };
  const controller = useMemo(
    () =>
      createBarsRequestController({
        request: createRequest(api),
        onSaved: (id, req, updatedAt) => {
          if (live.current.tradeId === id) live.current.onSaved(req, updatedAt);
        },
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
  if (state === null || tradeId === null) return null;
  const mine = ctl.tradeId === tradeId;
  return {
    prefix,
    state,
    // 送っている間は取引によらず押せない形（分割で右を替えても、押せる見た目なのに押しても何も起きない、を作らない）
    busy: ctl.busy,
    error: mine ? ctl.error : null,
    ...(deps.timeHref ? { timeHref: deps.timeHref } : {}),
    ...(deps.onEnterTime ? { onEnterTime: deps.onEnterTime } : {}),
    fix: failureFixOf(state, {
      ...(deps.fixHrefs ? { hrefs: deps.fixHrefs } : {}),
      ...(deps.onEnterTime ? { onTime: deps.onEnterTime } : {}),
    }),
    onPress: (op) => void controller.send(tradeId, op),
  };
}
