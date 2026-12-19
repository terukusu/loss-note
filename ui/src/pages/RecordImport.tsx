// 約定の履歴から取り込む（/record/import。#364・設計書 7.5・9.2・C107）: 記録する画面の 1 段目の ［約定の履歴から取り込む］
// から開く全画面のシート。約定の履歴のスクショを選ぶ → 読み取り中（下のシート）→ 確かめ（読めなかった画像・取り込まないもの・
// 口座・時間帯・取り込む取引の一覧）→ ［取り込む（N 件）］ → 保存の後（振り返り待ちで保存した数と ［答えを入れる］）。
// 通信と状態は lib/fill-import-controller.ts、組み方は lib/fill-import.ts（純関数）、文は lib/fill-import-view.ts。
// RecordImportView は hook を持たない（controller は書きかけの置き場 = drafts.ts の種類 import に預ける）
import '../styles/record.css';
import '../styles/import.css';
import { useContext, useEffect, useMemo, useState } from 'preact/hooks';
import { api, signOutActive } from '../auth/session';
import { AccountField } from '../components/AccountField';
import { SheetBar } from '../components/AppBar';
import { BatchReadSheet } from '../components/BatchRead';
import { Button } from '../components/Button';
import { EmptyArt } from '../components/EmptyArt';
import { Icon } from '../components/Icon';
import { InfoTip } from '../components/InfoTip';
import { MoneyNum, SplitNum } from '../components/Num';
import { StatementArt } from '../components/RecordArt';
import { Sheet } from '../components/Sheet';
import { IMPORT_KEY } from '../lib/drafts';
import { DraftsContext } from '../lib/drafts-context';
import {
  createImportController,
  type ImportController,
  type ImportState,
  importDraftStatus,
} from '../lib/fill-import-controller';
import {
  candidateLines,
  confirmSummary,
  emptyReasonText,
  emptyShowsSkipRow,
  failedText,
  IMPORT_DRAFT_NOTE,
  IMPORT_EMPTY,
  IMPORT_PICK,
  IMPORT_TITLE,
  importAccountSelect,
  primaryOf,
  recordedText,
  SAVED_ACTIONS,
  SAVED_DESC,
  SKIP_SHEET_TITLE,
  savedText,
  savingText,
  skipLine,
  skipTotalOf,
  toggleAllLabel,
  truncatedText,
  unreadText,
} from '../lib/fill-import-view';
import { NavigatorContext } from '../lib/router';
import { browserCodec, prepareImage } from '../lib/statement-image';
import { TZ_CHOICES, type TzId } from '../lib/statement-tz';
import { deviceZoneMemory } from '../lib/zone-memory';

/** 主のボタンの ID（広い形の ⌘ / Ctrl + Enter が押す = lib/shortcuts.ts の SHORTCUT_TARGET.submit） */
export const IMPORT_SUBMIT_ID = 'import-submit';
export const IMPORT_SHEET_ID = 'import-batch-sheet';
const IMPORT_FILE_ID = 'import-file';
const IMPORT_NOTICE_ID = 'import-notice';
const IMPORT_TZ_ID = 'import-tz';
const IMPORT_SAVED_ID = 'import-saved-title';
const IMPORT_CONFIRM_ID = 'import-confirm-title';
const IMPORT_SKIP_ID = 'import-skip';
export const IMPORT_SKIP_SHEET_ID = 'import-skip-sheet';

/** 送る前の注意（記録する画面の明細の注意と同じ 2 文。畳まない） */
export const IMPORT_NOTICE = [
  '約定の履歴の画像は AI の提供元（Anthropic）に送って読み取り、保存しません。',
  '口座番号・氏名は切り取ってから選んでください。',
] as const;
const IMPORT_NOTICE_MORE =
  '1 枚ずつ読み、新規と決済の約定を古い新規から当てて取引に組みます。取り込んだ取引は振り返り待ちで保存し、LC・一言・2 つのタップは後から 1 件ずつ入れます。';

function focusLater(id: string) {
  requestAnimationFrame(() => document.getElementById(id)?.focus());
}

export function RecordImport() {
  const drafts = useContext(DraftsContext);
  const nav = useContext(NavigatorContext);
  const store = drafts?.drafts;
  const { controller, restored } = useMemo(() => {
    const create = () =>
      createImportController({
        api,
        prepare: (file) => prepareImage(file, browserCodec),
        zoneMemory: deviceZoneMemory(),
      });
    if (!store) return { controller: create(), restored: false };
    return store.acquire<ImportController>(IMPORT_KEY, () => {
      const c = create();
      return {
        controller: c,
        kind: 'import',
        href: '/record/import',
        status: () => importDraftStatus(c.getState(), c.hasInput()),
        subscribe: (fn) => c.subscribe(() => fn()),
        label: () => IMPORT_DRAFT_NOTE(c.getState().images),
        stop: () => c.cancelRead(),
        dispose: () => c.dispose(),
      };
    });
  }, [store]);
  const [state, setState] = useState<ImportState>(controller.getState());
  const [problemsOpen, setProblemsOpen] = useState(false);
  // 取り込まないもののシートは確認の間だけ（保存・選び替えで閉じる）
  useEffect(() => {
    if (state.phase !== 'confirm') setProblemsOpen(false);
  }, [state.phase]);
  useEffect(() => {
    const off = controller.subscribe(setState);
    if (!restored) void controller.load();
    return () => {
      off();
      if (store) store.release(IMPORT_KEY, controller);
      else controller.dispose();
    };
  }, [controller, restored, store]);

  return (
    <RecordImportView
      state={state}
      onPick={(files) => {
        void controller.pick(files).then(() => focusLater(IMPORT_CONFIRM_ID));
      }}
      onCancelRead={() => controller.cancelRead()}
      onZone={(id) => void controller.setZone(id)}
      onAccount={(id) => controller.setAccount(id)}
      onToggle={(id) => controller.toggle(id)}
      onToggleAll={(on) => controller.setAll(on)}
      problemsOpen={problemsOpen && state.phase === 'confirm'}
      onProblems={setProblemsOpen}
      onSubmit={() => {
        void controller.submit().then(() => focusLater(IMPORT_SAVED_ID));
      }}
      onReload={() => void controller.load()}
      onRelogin={() => void signOutActive()}
      {...(drafts ? { onCancel: () => drafts.cancel(IMPORT_KEY, '/record') } : {})}
      {...(nav
        ? {
            onAnswer: (href: string) => nav.replace(href),
            onClose: () => nav.back('/'),
          }
        : {})}
    />
  );
}

export interface RecordImportViewProps {
  readonly state: ImportState;
  readonly onPick: (files: File[]) => void;
  readonly onCancelRead: () => void;
  readonly onZone: (id: TzId) => void;
  readonly onAccount: (id: string) => void;
  readonly onToggle: (id: string) => void;
  readonly onSubmit: () => void;
  readonly onReload: () => void;
  readonly onRelogin: () => void;
  /** ✕（書きかけの規則で破棄して前の画面へ）。省けば記録する画面へのリンク */
  readonly onCancel?: () => void;
  readonly onAnswer?: (href: string) => void;
  readonly onClose?: () => void;
  /** 取り込まないものの下のシートが開いているか（hook の層が持つ） */
  readonly problemsOpen?: boolean;
  readonly onProblems?: (open: boolean) => void;
  readonly onToggleAll?: (on: boolean) => void;
}

/** 取り込む画面（hook を持たない） */
export function RecordImportView(p: RecordImportViewProps) {
  const saving = p.state.phase === 'saving';
  const after = p.state.phase === 'saved';
  return (
    <>
      <SheetBar
        title={IMPORT_TITLE}
        {...(after && p.onClose
          ? { onCancel: p.onClose }
          : p.onCancel
            ? { onCancel: p.onCancel, cancelDisabled: saving }
            : { cancelHref: '/record' })}
      />
      <ImportBody {...p} />
      <BatchReadSheet id={IMPORT_SHEET_ID} batch={p.state.batch} onCancel={p.onCancelRead} />
    </>
  );
}

function ImportBody(p: RecordImportViewProps) {
  const { state } = p;
  switch (state.phase) {
    case 'loading':
      return (
        <div class="record record--one fimport">
          <p class="fimport__status" role="status">
            読み込んでいます…
          </p>
        </div>
      );
    case 'loadFailed':
      return (
        <div class="record record--one fimport">
          <p class="fimport__error" role="alert">
            {state.error}
          </p>
          <Button
            variant="secondary"
            onClick={state.errorKind === 'auth' ? p.onRelogin : p.onReload}
          >
            {state.errorKind === 'auth' ? 'もう一度ログイン' : '再読み込み'}
          </Button>
        </div>
      );
    case 'pick':
    case 'reading':
      return <ImportPick {...p} />;
    case 'saved':
      return <ImportSaved {...p} />;
    default:
      return <ImportConfirm {...p} />;
  }
}

function ImportPick(p: RecordImportViewProps) {
  return (
    <div class="record record--one fimport">
      <section class="rin" aria-labelledby="import-pick-title">
        <div class="rin__card">
          <div class="rin__body">
            <div class="rin__artwrap" aria-hidden="true">
              <div class="rin__art">
                <StatementArt />
              </div>
            </div>
            <div class="rin__text">
              <h2 class="rin__name" id="import-pick-title" tabIndex={-1}>
                {IMPORT_PICK.title}
              </h2>
              <p class="rin__desc">{IMPORT_PICK.hint}</p>
              <div class="rin__acts">
                <label class="btn btn--primary rin__btn statement__file" for={IMPORT_FILE_ID}>
                  <Icon name="image" />
                  <span>{IMPORT_PICK.button}</span>
                  <input
                    id={IMPORT_FILE_ID}
                    class="statement__input"
                    type="file"
                    accept="image/png,image/jpeg,image/*"
                    multiple
                    aria-describedby={IMPORT_NOTICE_ID}
                    onChange={(ev) => {
                      const input = ev.currentTarget;
                      // 選んだ順のまま（同じファイルを選び直しても届くように空に戻す）
                      const files = Array.from(input.files ?? []);
                      input.value = '';
                      if (files.length > 0) p.onPick(files);
                    }}
                  />
                </label>
              </div>
            </div>
          </div>
          <p class="statement__notice rin__notice">
            <span id={IMPORT_NOTICE_ID}>{IMPORT_NOTICE.join('')}</span>
            <InfoTip label="約定の履歴の取り込み方" body={IMPORT_NOTICE_MORE} id="import-info" />
          </p>
        </div>
      </section>
    </div>
  );
}

function ImportConfirm(p: RecordImportViewProps) {
  const { state } = p;
  const model = state.model;
  const candidates = model?.candidates ?? [];
  const selected = candidates.filter((c) => !state.excluded.has(c.id)).length;
  const saving = state.phase === 'saving';
  const primary = primaryOf({ model, selected, checking: state.checking });
  const blockedId = 'import-blocked';
  const skipTotal = skipTotalOf(state);
  const summary = confirmSummary(selected, skipTotal);
  const empty = model !== null && candidates.length === 0 && !state.checking;
  const skipRow = summary.skip ? (
    <button
      type="button"
      class="fimport__skiprow"
      id={IMPORT_SKIP_ID}
      aria-haspopup="dialog"
      onClick={() => p.onProblems?.(true)}
    >
      <span>{summary.skip}</span>
      <Icon name="chevron" />
    </button>
  ) : null;
  const settings =
    state.accounts.length >= 2 || model?.needsZone ? (
      <section class="fimport__settings" aria-label="取り込みの設定">
        {state.accounts.length >= 2 ? (
          <div class="fimport__setrow">
            <AccountField
              accounts={state.accounts}
              value={state.accountId}
              onChange={p.onAccount}
              even
              select={importAccountSelect(state.accounts)}
            />
          </div>
        ) : null}
        {model?.needsZone ? (
          <div class="fimport__setrow fimport__setrow--inline">
            <label class="field__label" for={IMPORT_TZ_ID}>
              画像の時刻のタイムゾーン
            </label>
            <select
              id={IMPORT_TZ_ID}
              class="select"
              value={state.zone}
              disabled={saving}
              onChange={(ev) => p.onZone(ev.currentTarget.value as TzId)}
            >
              {TZ_CHOICES.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </section>
    ) : null;
  const sheet = (
    <Sheet
      id={IMPORT_SKIP_SHEET_ID}
      open={p.problemsOpen === true}
      kind="form"
      title={SKIP_SHEET_TITLE}
      onDismiss={() => p.onProblems?.(false)}
    >
      <Problems state={state} />
    </Sheet>
  );
  if (empty) {
    const reason = emptyReasonText(state);
    return (
      <div class="record record--one fimport">
        <div class="record__fields fimport__body">
          <div class="fimport__done">
            <div class="empty__art">
              <EmptyArt name="noTrades" />
            </div>
            <h2
              class="fimport__donetitle fimport__donetitle--keep"
              id={IMPORT_CONFIRM_ID}
              tabIndex={-1}
            >
              {IMPORT_EMPTY.titleHead}
              <wbr />
              {IMPORT_EMPTY.titleTail}
            </h2>
            {reason ? <p class="fimport__donedesc">{reason}</p> : null}
            {state.error ? (
              <p class="fimport__error" role="alert">
                {state.error}
              </p>
            ) : null}
            {emptyShowsSkipRow(state) ? skipRow : null}
          </div>
        </div>
        <div class="record__submit record__submit--bar fimport__savedbar">
          <PickButton {...p} id={IMPORT_SUBMIT_ID} label={IMPORT_EMPTY.pickAgain} />
          <Button
            variant="secondary"
            block
            {...(p.onCancel ? { onClick: p.onCancel } : { href: '/record' })}
          >
            {IMPORT_EMPTY.close}
          </Button>
        </div>
        {sheet}
      </div>
    );
  }
  const allOn = selected === candidates.length;
  return (
    <div class="record record--one fimport">
      <div class="record__fields fimport__body">
        <div class="fimport__top">
          <section class="fimport__summary" aria-labelledby={IMPORT_CONFIRM_ID}>
            <h2 class="fimport__title" id={IMPORT_CONFIRM_ID} tabIndex={-1}>
              <SplitNum value={String(selected)} unit="件" tier="title" />
              <span class="fimport__titletext">を取り込みます</span>
            </h2>
            {skipRow}
          </section>
          {settings}
        </div>
        {state.error ? (
          <p class="fimport__error" role="alert">
            {state.error}
          </p>
        ) : null}
        <section class="fimport__list" aria-labelledby="import-list-title">
          <div class="fimport__listhead">
            <h3 class="fimport__subtitle" id="import-list-title">
              取り込む取引 <span class="num">{candidates.length}</span> 件
            </h3>
            {candidates.length > 0 ? (
              <Button
                variant="tonal"
                class="fimport__all"
                disabled={saving}
                onClick={() => p.onToggleAll?.(!allOn)}
              >
                {toggleAllLabel(allOn)}
              </Button>
            ) : null}
          </div>
          <ul class="fimport__rows">
            {candidates.map((c) => {
              const v = candidateLines(c.view);
              const on = !state.excluded.has(c.id);
              return (
                <li key={c.id}>
                  <label class={`fimport__row${on ? '' : ' fimport__row--off'}`}>
                    <input
                      type="checkbox"
                      class="fimport__check"
                      checked={on}
                      disabled={saving}
                      aria-label={v.label}
                      aria-describedby={`${c.id}-detail`}
                      onChange={() => p.onToggle(c.id)}
                    />
                    <svg
                      class="fimport__box"
                      viewBox="0 0 20 20"
                      aria-hidden="true"
                      focusable="false"
                    >
                      <rect class="fimport__box-frame" x="1" y="1" width="18" height="18" rx="6" />
                      {on ? <path class="fimport__box-check" d="M5.5 10.5l3 3L14.8 7" /> : null}
                    </svg>
                    <span class="sr-only" id={`${c.id}-detail`}>
                      {v.detail}
                    </span>
                    <span class="fimport__rowtext" aria-hidden="true">
                      <span class="fimport__rowhead">
                        <span class="fimport__name">{v.head}</span>
                        {v.entries ? <span class="fimport__tag">{v.entries}</span> : null}
                      </span>
                      <span class="fimport__rowsub num">{v.sub}</span>
                    </span>
                    <span class="fimport__pnl" aria-hidden="true">
                      {c.view.pnl === null ? (
                        '—'
                      ) : (
                        <MoneyNum value={c.view.pnl} currency={c.view.currency} />
                      )}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
      <div class="record__submit record__submit--bar">
        {primary.blocked && !saving ? (
          <p class="fimport__blocked" id={blockedId}>
            {primary.blocked}
          </p>
        ) : null}
        <Button
          id={IMPORT_SUBMIT_ID}
          block
          disabled={saving || primary.blocked !== null}
          {...(primary.blocked && !saving ? { describedBy: blockedId } : {})}
          onClick={p.onSubmit}
        >
          {saving && state.saving
            ? savingText(state.saving.done, state.saving.total)
            : primary.label}
        </Button>
      </div>
      {sheet}
    </div>
  );
}

/** 選ぶボタン（ファイルの選択を包んだ label。選ぶ画面と 0 件の画面の ［別のスクショを選ぶ］） */
function PickButton(p: RecordImportViewProps & { readonly id: string; readonly label: string }) {
  const inputId = `${p.id}-file`;
  return (
    <label class="btn btn--primary btn--block statement__file" id={p.id} for={inputId}>
      <Icon name="image" />
      <span>{p.label}</span>
      <input
        id={inputId}
        class="statement__input"
        type="file"
        accept="image/png,image/jpeg,image/*"
        multiple
        onChange={(ev) => {
          const input = ev.currentTarget;
          const files = Array.from(input.files ?? []);
          input.value = '';
          if (files.length > 0) p.onPick(files);
        }}
      />
    </label>
  );
}

/** 読めなかった画像・上から 30 行・取り込まないもの（下のシートの中身） */
function Problems({ state }: { readonly state: ImportState }) {
  const skipped = state.model?.skipped ?? [];
  return (
    <ul class="fimport__reasons">
      {state.unread.map((g) => (
        <li key={`u-${g.reason}`} class="fimport__reason">
          {unreadText(g)}
        </li>
      ))}
      {state.truncated.length > 0 ? (
        <li class="fimport__reason">{truncatedText(state.truncated)}</li>
      ) : null}
      {skipped.map((s) => {
        const v = skipLine(s);
        return (
          <li key={s.kind} class="fimport__reason">
            <span class="fimport__reasonname">
              {v.name}
              {v.detail ? <span class="fimport__reasondetail">（{v.detail}）</span> : null}
            </span>
            <span class="fimport__reasoncount num">{v.count}</span>
          </li>
        );
      })}
    </ul>
  );
}

function ImportSaved(p: RecordImportViewProps) {
  const s = p.state.saved;
  if (!s) return null;
  const failed = s.failed > 0;
  return (
    <div class="record record--one fimport">
      <div class="record__fields fimport__body">
        <div class="fimport__done" role="status">
          {failed ? (
            <span class="fimport__warn" aria-hidden="true">
              !
            </span>
          ) : (
            <div class="empty__art">
              <EmptyArt name="imported" />
            </div>
          )}
          <h2 class="fimport__donetitle" id={IMPORT_SAVED_ID} tabIndex={-1}>
            {savedText(s.saved)}
          </h2>
          {failed ? <p class="fimport__error">{failedText(s.failed)}</p> : null}
          {s.recorded > 0 ? <p class="fimport__note">{recordedText(s.recorded)}</p> : null}
          {p.state.error ? <p class="fimport__error">{p.state.error}</p> : null}
          {!failed && s.saved > 0 ? <p class="fimport__donedesc">{SAVED_DESC}</p> : null}
          {failed ? (
            <Button variant="secondary" class="fimport__retry" onClick={p.onSubmit}>
              {SAVED_ACTIONS.retry}
            </Button>
          ) : null}
        </div>
      </div>
      <div class="record__submit record__submit--bar fimport__savedbar">
        {s.nextHref ? (
          <Button
            id={IMPORT_SUBMIT_ID}
            block
            {...(p.onAnswer
              ? { onClick: () => p.onAnswer?.(s.nextHref as string) }
              : { href: s.nextHref })}
          >
            {SAVED_ACTIONS.answer}
          </Button>
        ) : null}
        <Button
          variant={s.nextHref ? 'secondary' : 'primary'}
          block
          {...(p.onClose ? { onClick: p.onClose } : { href: '/' })}
        >
          {SAVED_ACTIONS.close}
        </Button>
      </div>
    </div>
  );
}
