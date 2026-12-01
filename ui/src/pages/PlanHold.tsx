// 保有中の確認（`/plan/hold`。入る前の計算の次の画面。#7・設計書 7.1・9.2・C102）。保存しない誘惑ガード:
// - 上の帯「‹ 入る前の計算」と題 → 先頭の 1 行（保存しない）→ 入る前に決めたこと（タブの記憶の引用。崩れの条件は「あなたは入る前に
//   こう書きました」）→ 変えたいこと（LC / 時間足 / 買い増し）と変えた後のリスク → 判定の B の理由を足す変更なら誘惑ガードのカード
// - ガード: ［思いとどまる］ はすぐ押せる・［それでも変える］ は 30 秒たってから（残りの秒数）。どちらも保存しない（要求を送らない）
// - 記憶が空（入る前の計算に答えが出ていない・再読み込み・ログアウトの後）なら案内と入る前の計算への行だけ
// PlanHold はタブの記憶と時計を持つ hook の層、描画は hook を持たない PlanHoldView（計算と文字は lib/hold-form.ts）
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { GUARD_WAIT_SECONDS, guardRemaining } from '../../../core/hold-guard';
import { type BackTarget, TopBar } from '../components/AppBar';
import { Button, RowLink } from '../components/Button';
import { JudgeBadge } from '../components/JudgeBadge';
import { NumberField } from '../components/NumberField';
import { Segment } from '../components/Segment';
import { isTimeframe, TIMEFRAME_CHOICES } from '../lib/charts';
import {
  clearedHoldDraft,
  type GuardTimer,
  HOLD_TEXT,
  type HoldDraft,
  type HoldKind,
  type HoldQuote,
  type HoldReading,
  holdQuote,
  holdStatusText,
  initialHoldDraft,
  nextGuardTimer,
  readHold,
  waitingLabel,
} from '../lib/hold-form';
import { type PlanFacts, planFacts } from '../lib/plan-form';
import { PlanMemoryContext } from '../lib/plan-memory';
import { NavigatorContext } from '../lib/router';
import { backTargetOf } from './TradeDetail';
import '../styles/plan.css';

/** 選んだ結果の 1 行（保存しない） */
export type HoldChoice =
  | { readonly kind: 'stayed' }
  | { readonly kind: 'changed'; readonly text: string };

export function PlanHold() {
  const nav = useContext(NavigatorContext);
  const memory = useContext(PlanMemoryContext);
  const memo = memory?.get() ?? null;
  const plan = useMemo(() => (memo ? planFacts(memo.draft, memo.ctx) : undefined), [memo]);
  const [draft, setDraft] = useState<HoldDraft | null>(plan ? initialHoldDraft(plan) : null);
  const [choice, setChoice] = useState<HoldChoice | null>(null);
  const [timer, setTimer] = useState<GuardTimer | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const reading = plan && draft ? readHold(draft, plan) : null;
  const guardKey = choice === null ? (reading?.guard?.key ?? null) : null;
  // 押したボタンはカードごと消えるので、結果の 1 行へフォーカスを移す（#7 のレビュー S2）
  const chose = useRef(false);
  useEffect(() => {
    if (choice === null || !chose.current) return;
    chose.current = false;
    document.getElementById('hold-done')?.focus();
  }, [choice]);

  // ガードの待ちの時計（鍵が替わったら数え直す・無くなったら止める）
  useEffect(() => {
    const t = Date.now();
    setNow(t);
    setTimer((prev) => nextGuardTimer(prev, guardKey, t));
  }, [guardKey]);
  // 時計を置く前の 1 回の描画でも押せない（鍵が替わった直後は待ちの最初）
  const remaining =
    guardKey === null
      ? 0
      : timer?.key === guardKey
        ? guardRemaining(timer.startedAt, now)
        : GUARD_WAIT_SECONDS;
  useEffect(() => {
    if (timer === null || remaining === 0) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [timer, remaining]);

  return (
    <PlanHoldView
      back={backTargetOf(nav, '/plan')}
      plan={plan ?? null}
      at={memo?.at ?? null}
      draft={draft}
      reading={reading}
      remaining={remaining}
      choice={choice}
      onUpdate={(field, value) => {
        setChoice(null);
        setDraft((d) => (d ? { ...d, [field]: value } : d));
      }}
      onStay={() => {
        if (plan && draft) setDraft(clearedHoldDraft(draft, plan));
        chose.current = true;
        setChoice({ kind: 'stayed' });
      }}
      onChange={() => {
        const text = reading?.guard?.afterChange;
        if (!text) return;
        chose.current = true;
        setChoice({ kind: 'changed', text });
      }}
    />
  );
}

export interface PlanHoldViewProps {
  readonly back?: BackTarget;
  /** 引用する計画（無ければ案内だけ） */
  readonly plan: PlanFacts | null;
  /** 計画を最後に変えた時刻（ミリ秒） */
  readonly at: number | null;
  readonly draft: HoldDraft | null;
  readonly reading: HoldReading | null;
  /** ［それでも変える］ を押せるまでの残りの秒数（0 = 押せる） */
  readonly remaining: number;
  readonly choice: HoldChoice | null;
  readonly onUpdate: <K extends keyof HoldDraft>(field: K, value: HoldDraft[K]) => void;
  readonly onStay: () => void;
  readonly onChange: () => void;
}

/** 「HH:mm に入れた計画」（端末の時間帯） */
export function atText(at: number): string {
  const d = new Date(at);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm} に入れた計画`;
}

/** 保有中の確認の画面（hook を持たない） */
export function PlanHoldView(p: PlanHoldViewProps) {
  return (
    <>
      <TopBar back={p.back ?? { label: '入る前の計算', href: '/plan' }} title={HOLD_TEXT.title} />
      <div class="plan hold">
        <p class="plan__lead">{HOLD_TEXT.lead}</p>
        {p.plan && p.draft && p.reading ? (
          <>
            <PlanQuote quote={holdQuote(p.plan)} at={p.at} />
            <ChangeCard draft={p.draft} reading={p.reading} onUpdate={p.onUpdate} />
            <p role="status" class="sr-only" id="hold-status">
              {p.choice ? choiceText(p.choice) : holdStatusText(p.reading)}
            </p>
            {p.choice ? (
              <p class="card section hold__done" id="hold-done" tabIndex={-1}>
                {choiceText(p.choice)}
              </p>
            ) : p.reading.guard ? (
              <GuardCard
                reading={p.reading}
                words={p.plan.brokenCondition || null}
                remaining={p.remaining}
                onStay={p.onStay}
                onChange={p.onChange}
              />
            ) : null}
          </>
        ) : (
          <section class="card section hold__empty" id="hold-empty">
            <p class="plan__empty">{HOLD_TEXT.empty}</p>
            <RowLink href="/plan" id="hold-to-plan">
              {HOLD_TEXT.emptyLink}
            </RowLink>
          </section>
        )}
      </div>
    </>
  );
}

function choiceText(c: HoldChoice): string {
  return c.kind === 'stayed' ? HOLD_TEXT.stayed : c.text;
}

function PlanQuote({ quote, at }: { readonly quote: HoldQuote; readonly at: number | null }) {
  return (
    <section class="card section hold__plan" id="hold-plan" aria-labelledby="hold-plan-title">
      <div class="hold__planhead">
        <h2 class="hold__title" id="hold-plan-title">
          {HOLD_TEXT.planTitle}
        </h2>
        {at === null ? null : <p class="hold__at">{atText(at)}</p>}
      </div>
      <p class="hold__heading">{quote.heading}</p>
      {/* 入る前の計画がすでに過剰リスク（許容リスクが 2% を超える口座の入れた数量など）なら段 B の印（#7 のレビュー B1） */}
      {quote.over ? (
        <p class="plan__warn plan__warn--break plan__over" id="hold-plan-over">
          <JudgeBadge grade="B" />
          <span>{quote.over}</span>
        </p>
      ) : null}
      <dl class="hold__rows">
        {quote.rows.map((r) => (
          <div class="hold__row" key={r.label}>
            <dt>{r.label}</dt>
            <dd>{r.value}</dd>
          </div>
        ))}
      </dl>
      {quote.words ? <Words words={quote.words} /> : null}
    </section>
  );
}

function Words({ words }: { readonly words: string }) {
  return (
    <figure class="hold__words">
      <figcaption>{HOLD_TEXT.quoteLead}</figcaption>
      <blockquote>『{words}』</blockquote>
    </figure>
  );
}

const KIND_OPTIONS: readonly { value: HoldKind; label: string }[] = (
  ['lc', 'timeframe', 'add'] as const
).map((k) => ({ value: k, label: HOLD_TEXT.kinds[k] }));

function TimeframeSelect(p: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (v: HoldDraft['tfTo']) => void;
}) {
  return (
    <div class="field">
      <div class="field__head">
        <label class="field__label" for={p.id}>
          {p.label}
        </label>
      </div>
      <select
        id={p.id}
        class="select"
        value={p.value}
        onChange={(ev) => {
          const v = ev.currentTarget.value;
          p.onChange(isTimeframe(v) ? v : '');
        }}
      >
        <option value="">{HOLD_TEXT.tfNone}</option>
        {TIMEFRAME_CHOICES.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function ChangeCard({
  draft,
  reading,
  onUpdate,
}: {
  readonly draft: HoldDraft;
  readonly reading: HoldReading;
  readonly onUpdate: PlanHoldViewProps['onUpdate'];
}) {
  const e = reading.errors;
  return (
    <section class="card section hold__change" aria-label={HOLD_TEXT.kindLabel}>
      <Segment
        label={HOLD_TEXT.kindLabel}
        id="hold-kind"
        groupId="hold-kind"
        name="hold-kind"
        value={draft.kind}
        onChange={(v) => onUpdate('kind', v)}
        options={KIND_OPTIONS}
      />
      {draft.kind === 'lc' ? (
        <NumberField
          id="hold-lc"
          label={HOLD_TEXT.nextLc}
          size="lg"
          value={draft.lc}
          onInput={(v) => onUpdate('lc', v)}
          placeholder="0.00"
          enterKeyHint="done"
          {...(e.lc ? { error: e.lc } : {})}
        />
      ) : null}
      {draft.kind === 'timeframe' ? (
        <div class="hold__tf">
          <TimeframeSelect
            id="hold-tf-from"
            label={HOLD_TEXT.tfFrom}
            value={draft.tfFrom}
            onChange={(v) => onUpdate('tfFrom', v)}
          />
          <TimeframeSelect
            id="hold-tf-to"
            label={HOLD_TEXT.tfTo}
            value={draft.tfTo}
            onChange={(v) => onUpdate('tfTo', v)}
          />
        </div>
      ) : null}
      {draft.kind === 'add' ? (
        <>
          <NumberField
            id="hold-add-price"
            label={HOLD_TEXT.addPrice}
            size="lg"
            value={draft.addPrice}
            onInput={(v) => onUpdate('addPrice', v)}
            placeholder="0.00"
            enterKeyHint="next"
            {...(e.addPrice ? { error: e.addPrice } : {})}
          />
          <NumberField
            id="hold-add-quantity"
            label={HOLD_TEXT.addQty}
            value={draft.addQuantity}
            onInput={(v) => onUpdate('addQuantity', v)}
            enterKeyHint="done"
            {...(e.addQuantity ? { error: e.addQuantity } : {})}
          />
        </>
      ) : null}
      {reading.risk || reading.note ? (
        <div class="hold__answer" id="hold-answer">
          {reading.risk ? <p class="plan__risk hold__risk">{reading.risk}</p> : null}
          {reading.note ? <p class="plan__note">{reading.note}</p> : null}
        </div>
      ) : null}
    </section>
  );
}

function GuardCard(p: {
  readonly reading: HoldReading;
  readonly words: string | null;
  readonly remaining: number;
  readonly onStay: () => void;
  readonly onChange: () => void;
}) {
  const g = p.reading.guard;
  if (!g) return null;
  return (
    <section class="card section hold__guard" id="hold-guard" aria-labelledby="hold-guard-title">
      <div class="plan__warn plan__warn--break hold__guardhead">
        <JudgeBadge grade="B" />
        <h2 class="hold__title" id="hold-guard-title">
          {HOLD_TEXT.guardTitle}
        </h2>
      </div>
      <ul class="hold__reasons">
        {g.reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
      {g.riskLine ? <p class="hold__riskline">{g.riskLine}</p> : null}
      {p.words ? <Words words={p.words} /> : null}
      <div class="hold__actions">
        <Button variant="primary" block id="hold-stay" onClick={p.onStay}>
          {HOLD_TEXT.stay}
        </Button>
        <Button
          variant="secondary"
          block
          id="hold-change"
          disabled={p.remaining > 0}
          {...(p.remaining > 0 ? { describedBy: 'hold-wait' } : {})}
          onClick={p.onChange}
        >
          {p.remaining > 0 ? waitingLabel(p.remaining) : HOLD_TEXT.change}
        </Button>
        {p.remaining > 0 ? (
          <p class="plan__note" id="hold-wait">
            {HOLD_TEXT.wait}
          </p>
        ) : null}
      </div>
    </section>
  );
}
