// 入る前の計算（`/plan`。ホームのタブの次の画面。#6・設計書 7.4・9.2・C100）。保存しない計算機:
// - 上の帯「‹ ホーム」と題 → 先頭の 1 行（保存しない）→ 答えのカード → 条件のカード（口座 = 2 つ以上のときだけ・銘柄・向き・イン・LC と「LC なし」・
//   為替 = 外貨建てのときだけ・数量（任意））。答えのカード（適正の数量・そのリスク・入れた数量のリスク・知らせ）は条件の上に置く
// - 打つたびにその場で答えが変わる（読み上げは短い要約の 1 文 = role="status"）。書く要求は送らない（plan-controller.ts）
// - 根拠の足・崩れの条件（任意）と、答えの下の「保有中に変えたくなったら ›」（保有中の確認。#7）。入力はタブの記憶（plan-memory.ts）に
//   写し、画面を離れて戻っても残る
// - 「LC なし」は判定の段 C（極悪）の見た目で「極悪な損失の候補」、2% を超えた数量は段 B（崩れ）の見た目で「過剰リスク」
// Plan は controller を持つ hook の層、描画は hook を持たない PlanView（計算と文字は lib/plan-form.ts）
import { useContext, useEffect, useMemo, useState } from 'preact/hooks';
import type { AccountRecord } from '../../../core/record';
import { api, signOutActive } from '../auth/session';
import { AccountField } from '../components/AccountField';
import { type BackTarget, TopBar } from '../components/AppBar';
import { RowLink } from '../components/Button';
import { Icon } from '../components/Icon';
import { JudgeBadge } from '../components/JudgeBadge';
import { TierNum } from '../components/Num';
import { NumberField } from '../components/NumberField';
import { Segment } from '../components/Segment';
import { TextField } from '../components/TextField';
import { isTimeframe, TIMEFRAME_CHOICES } from '../lib/charts';
import { createPlanController, type PlanState } from '../lib/plan-controller';
import {
  PLAN_TEXT,
  type PlanDraft,
  type PlanView as PlanReading,
  planStatusText,
  type RiskLine,
  readPlan,
} from '../lib/plan-form';
import { PlanMemoryContext } from '../lib/plan-memory';
import { NavigatorContext } from '../lib/router';
import { backTargetOf } from './TradeDetail';
import { LoadState } from './Trades';
import '../styles/plan.css';

export function Plan() {
  const nav = useContext(NavigatorContext);
  const memory = useContext(PlanMemoryContext);
  const controller = useMemo(
    () => createPlanController({ api, ...(memory ? { memory } : {}) }),
    [memory],
  );
  const [state, setState] = useState<PlanState>(controller.getState());
  useEffect(() => {
    const off = controller.subscribe(setState);
    void controller.load();
    return () => {
      off();
      controller.dispose();
    };
  }, [controller]);
  return (
    <PlanView
      back={backTargetOf(nav, '/')}
      state={state}
      onUpdate={(field, value) => controller.update(field, value)}
      onReload={() => void controller.load()}
      onRelogin={() => void signOutActive()}
    />
  );
}

export interface PlanViewProps {
  readonly back?: BackTarget;
  readonly state: PlanState;
  readonly onUpdate: <K extends keyof PlanDraft>(field: K, value: PlanDraft[K]) => void;
  readonly onReload: () => void;
  readonly onRelogin: () => void;
}

/** 入る前の計算の画面（hook を持たない） */
export function PlanView(p: PlanViewProps) {
  const { state } = p;
  return (
    <>
      <TopBar back={p.back ?? { label: 'ホーム', href: '/' }} title={PLAN_TEXT.title} />
      <div class="plan">
        <p class="plan__lead">{PLAN_TEXT.lead}</p>
        {state.phase === 'ready' ? (
          <PlanBody
            draft={state.draft}
            accounts={state.ctx.accounts}
            reading={readPlan(state.draft, state.ctx)}
            onUpdate={p.onUpdate}
          />
        ) : (
          <LoadState
            state={
              state.phase === 'failed'
                ? {
                    phase: 'loadFailed',
                    error: state.text,
                    errorKind: state.auth ? 'auth' : 'other',
                  }
                : { phase: 'loading' }
            }
            onReload={p.onReload}
            onRelogin={p.onRelogin}
          />
        )}
      </div>
    </>
  );
}

function PlanBody({
  draft,
  accounts,
  reading,
  onUpdate,
}: {
  readonly draft: PlanDraft;
  readonly accounts: readonly AccountRecord[];
  readonly reading: PlanReading;
  readonly onUpdate: PlanViewProps['onUpdate'];
}) {
  const e = reading.errors;
  return (
    <>
      {/* 答えを条件の上に置く（縦の形で開いたときに答えが先に見える）。横・広い形は CSS で右の列 */}
      <PlanAnswer reading={reading} />
      <section class="card section plan__form" aria-label="条件">
        <AccountField
          accounts={accounts}
          value={reading.accountId}
          onChange={(id) => onUpdate('accountId', id)}
        />
        {reading.instruments.length > 0 ? (
          <div class="field">
            <div class="field__head">
              <label class="field__label" for="plan-instrument">
                {PLAN_TEXT.instrumentLabel}
              </label>
            </div>
            <select
              id="plan-instrument"
              class="select"
              aria-describedby={reading.currencyNote ? 'plan-instrument-hint' : undefined}
              value={draft.instrumentId}
              onChange={(ev) => onUpdate('instrumentId', ev.currentTarget.value)}
            >
              {reading.instruments.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
            {reading.currencyNote ? (
              <p class="field__hint" id="plan-instrument-hint">
                {reading.currencyNote}
              </p>
            ) : null}
          </div>
        ) : null}
        <Segment
          label={PLAN_TEXT.sideLabel}
          id="plan-side"
          name="plan-side"
          value={draft.side}
          onChange={(v) => onUpdate('side', v)}
          options={[
            { value: 'L', label: 'L' },
            { value: 'S', label: 'S' },
          ]}
        />
        <NumberField
          id="plan-entry"
          label={PLAN_TEXT.entryLabel}
          size="lg"
          value={draft.entry}
          onInput={(v) => onUpdate('entry', v)}
          placeholder="0.00"
          enterKeyHint="next"
          {...(e.entry ? { error: e.entry } : {})}
        />
        <div class="lcrow">
          <NumberField
            id="plan-lc"
            label={PLAN_TEXT.lcLabel}
            size="lg"
            value={draft.lcNone ? '' : draft.lc}
            onInput={(v) => {
              if (draft.lcNone) onUpdate('lcNone', false);
              onUpdate('lc', v);
            }}
            placeholder={draft.lcNone ? 'なし' : '0.00'}
            hint={PLAN_TEXT.lcHint}
            enterKeyHint="next"
            {...(e.lc ? { error: e.lc } : {})}
          />
          <button
            type="button"
            class="lcnone"
            id="plan-lc-none"
            aria-pressed={draft.lcNone ? 'true' : 'false'}
            aria-label="LC なし（LC を決めずに入る）"
            onClick={() => onUpdate('lcNone', !draft.lcNone)}
          >
            {draft.lcNone ? <Icon name="check" /> : null}
            <span>LC なし</span>
          </button>
        </div>
        {reading.fxShown ? (
          <NumberField
            id="plan-fx"
            label={reading.fxLabel}
            value={draft.fx}
            onInput={(v) => onUpdate('fx', v)}
            unit={reading.currency === 'JPY' ? '円' : reading.currency}
            {...(e.fx ? { error: e.fx } : {})}
          />
        ) : null}
        <NumberField
          id="plan-quantity"
          label={PLAN_TEXT.quantityLabel}
          value={draft.quantity}
          onInput={(v) => onUpdate('quantity', v)}
          hint={PLAN_TEXT.quantityHint}
          enterKeyHint="next"
          {...(e.quantity ? { error: e.quantity } : {})}
        />
        {/* 根拠の足と崩れの条件（任意。保有中の確認が「入る前に決めたこと」として引用する。#7） */}
        <div class="field">
          <div class="field__head">
            <label class="field__label" for="plan-timeframe">
              {PLAN_TEXT.timeframeLabel}
            </label>
          </div>
          <select
            id="plan-timeframe"
            class="select"
            value={draft.timeframe}
            onChange={(ev) => {
              const v = ev.currentTarget.value;
              onUpdate('timeframe', isTimeframe(v) ? v : '');
            }}
          >
            <option value="">{PLAN_TEXT.timeframeNone}</option>
            {TIMEFRAME_CHOICES.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <TextField
          id="plan-broken"
          label={PLAN_TEXT.brokenLabel}
          value={draft.brokenCondition}
          onInput={(v) => onUpdate('brokenCondition', v)}
          placeholder={PLAN_TEXT.brokenPlaceholder}
          enterKeyHint="done"
          {...(e.brokenCondition ? { error: e.brokenCondition } : {})}
        />
      </section>
    </>
  );
}

/** 答えのカード（打つたびに変わる。読み上げは短い要約の 1 文だけを領域にする = カードの押せる行を読み上げ直さない） */
function PlanAnswer({ reading }: { readonly reading: PlanReading }) {
  const r = reading.result;
  return (
    <section class="card section plan__answer" id="plan-answer" aria-label="計算の結果">
      <p class="plan__account">{reading.accountText}</p>
      <p role="status" class="sr-only" id="plan-status">
        {planStatusText(r)}
      </p>
      <div class="plan__status">
        {r.kind === 'noInstrument' ? <p class="plan__empty">{PLAN_TEXT.noInstrument}</p> : null}
        {/* 欄に誤りがある間は、誤りの文（欄の下）だけにして答えを出さない */}
        {r.kind === 'empty' ? <p class="plan__empty">{PLAN_TEXT.empty}</p> : null}
        {r.kind === 'needFx' ? <p class="plan__empty">{PLAN_TEXT.needFx}</p> : null}
        {r.kind === 'noLc' ? (
          <div class="plan__warn plan__warn--worst" id="plan-no-lc">
            <JudgeBadge grade="C" />
            <p>{PLAN_TEXT.noLc}</p>
          </div>
        ) : null}
        {r.kind === 'ok' ? (
          <>
            {r.suggested ? (
              <div class="plan__suggest" id="plan-suggested">
                <p class="plan__label">{PLAN_TEXT.suggestedLabel}</p>
                <p class="plan__qty">
                  <TierNum text={r.suggested.quantity} tier="hero" />
                </p>
                {/* 0 のときは意味の無い「リスク 0円」を出さず、下の最小の数量の行に任せる（N1） */}
                {r.suggested.quantity === '0' ? null : (
                  <p class="plan__risk">リスク {r.suggested.risk}</p>
                )}
                {r.suggested.over ? (
                  <>
                    <p class="plan__warn plan__warn--break plan__over">
                      <JudgeBadge grade="B" />
                      <span>{PLAN_TEXT.over}</span>
                    </p>
                    <p class="plan__note">{PLAN_TEXT.overTolerance}</p>
                  </>
                ) : null}
              </div>
            ) : null}
            {r.capped ? (
              <div class="plan__line" id="plan-capped">
                {r.capped.quantity === '0' ? (
                  <p>{PLAN_TEXT.cappedNone}</p>
                ) : (
                  <p class="plan__risk">
                    {PLAN_TEXT.capped} {r.capped.quantity}（リスク {r.capped.risk}）
                  </p>
                )}
              </div>
            ) : null}
            {r.minimum ? (
              <div class="plan__line" id="plan-too-small">
                <p>{PLAN_TEXT.tooSmall}</p>
                <RiskRow line={r.minimum} />
              </div>
            ) : null}
            {r.noCapital ? (
              <div class="plan__nocap" id="plan-no-capital">
                <p>{PLAN_TEXT.noCapital}</p>
                <RowLink href="/settings/accounts">{PLAN_TEXT.noCapitalLink}</RowLink>
              </div>
            ) : null}
            {r.entered ? (
              <div class="plan__line" id="plan-entered">
                <RiskRow line={r.entered} />
              </div>
            ) : null}
            {/* 保有中の確認（#7）。入る前の計算の値を引用して、LC・時間足の変更と買い増しを確かめる */}
            <div class="plan__hold">
              <RowLink href="/plan/hold" id="plan-hold">
                {PLAN_TEXT.holdLink}
              </RowLink>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}

/** ある数量のリスクの 1 行。2% を超えたら段 B（崩れ）の見た目で「過剰リスク」を添える */
function RiskRow({ line }: { readonly line: RiskLine }) {
  return (
    <>
      <p class="plan__risk">
        数量 {line.quantity} のリスク {line.risk}
      </p>
      {line.over ? (
        <p class="plan__warn plan__warn--break plan__over">
          <JudgeBadge grade="B" />
          <span>{PLAN_TEXT.over}</span>
        </p>
      ) : null}
    </>
  );
}
