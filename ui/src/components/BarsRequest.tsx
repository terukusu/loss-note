// 足の依頼の段（#404・設計書 C121）: 足の要約の無い取引の「当時の足」の置き場に、［チャートを作る］ と依頼の 4 つの状態
// （出せる / 依頼中 / 付けられなかった / 出せない）。取引の詳細 = 当時の足と同じ所（チャートの並びの後ろ・「なぜ」の前）、
// 答えの画面 = 2 つのタップと「時刻」の段の後ろ。編集の画面には出さない。
// - 状態は保存した取引だけで決める（lib/bars-request.ts の barsRequestState）。通信は lib/bars-request-controller.ts、印の持ち主は
//   画面の controller（送れたら onSaved で写す）
// - ボタンは 3 つの状態で同じ位置の同じ要素（id = <prefix>-bars-request-action）= 押した後もフォーカスが残る。送っている間は
//   aria-disabled（disabled にするとフォーカスが外れる）で、押しても controller が 2 本目を送らない
// - 状態の文は role="status"（押した後の「チャートを依頼中」が読み上がる）。送れなかったときは赤の 1 行（role="alert"）
// BarsRequestView は hook を持たない。購読と controller は useBarsRequest（画面の hook の層）
import '../styles/bars.css';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BarsRequest, StoredTrade } from '../../../core/record';
import { pendingBadge } from '../lib/badge';
import {
  answerBarsRequestState,
  BARS_REQUEST_INFO,
  BARS_REQUEST_TEXT,
  type BarsRequestOp,
  type BarsRequestPrefix,
  type BarsRequestState,
  barsRequestIds,
  barsRequestState,
  barsRequestView,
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
  readonly onPress: (op: BarsRequestOp) => void;
}

export function BarsRequestView(p: BarsRequestViewProps) {
  const ids = barsRequestIds(p.prefix);
  const v = barsRequestView(p.state, { busy: p.busy, error: p.error });
  const a = v.action;
  const badge = pendingBadge();
  return (
    <section class="bars bars--request" id={ids.section} aria-labelledby={ids.title}>
      <div class="bars__card bars__reqcard">
        <div class="bars__head bars__reqhead">
          <h2 class="bars__title" id={ids.title}>
            {BARS_REQUEST_TEXT.title}
          </h2>
          <InfoTip label={BARS_REQUEST_INFO.label} body={BARS_REQUEST_INFO.body} id={ids.info} />
          {/* 依頼中の札: 振り返り待ちと同じ破線の中立の札（待っている状態の語彙をそろえる。#404 のデザインレビュー 3） */}
          {v.badge ? (
            <span class={`${badge.className} bars__reqbadge`}>
              <Icon name={badge.symbol} class="badge__mark" />
              <span>{v.badge}</span>
            </span>
          ) : null}
          {a ? (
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
        {/* 状態の文は空でも置く（読み上げの領域を先に作る = 押した後の文が読み上がる。空のときは高さ 0）。付けられなかったは
            誤りの 1 行の形（失敗と分かる。#404 のデザインレビュー 4） */}
        <p
          class={
            v.tone === 'failed'
              ? 'field__error bars__reqline bars__reqline--failed'
              : 'field__hint bars__reqline'
          }
          id={ids.line}
          role="status"
        >
          {v.line ?? ''}
        </p>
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

  const state = prefix === 'answer' ? answerBarsRequestState(trade) : barsRequestState(trade);
  if (state === null || tradeId === null) return null;
  const mine = ctl.tradeId === tradeId;
  return {
    prefix,
    state,
    // 送っている間は取引によらず押せない形（分割で右を替えても、押せる見た目なのに押しても何も起きない、を作らない）
    busy: ctl.busy,
    error: mine ? ctl.error : null,
    ...(deps.timeHref ? { timeHref: deps.timeHref } : {}),
    onPress: (op) => void controller.send(tradeId, op),
  };
}
