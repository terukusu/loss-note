// 振り返りの次の画面「気づき」（`/review/notes`。#86・設計書 9.2・C96・ADR-0031）。
// 取引と 1 対 1 でない気づきを日付の新しい順に並べ、それぞれの下に結んだ取引の行（押すと取引の詳細）を出す。
// 上の帯の ［＋ 気づき］ と各カードの ［編集］ で下のシート（日付・内容・関係する取引）を開く。消すはシートの ［削除］ →
// その位置に「気づきを削除しました ［元に戻す］」（画面にいる間）。
// 3 層: 純関数（lib/notes.ts）→ 通信と状態（lib/notes-controller.ts）→ hook を持たない View（ReviewNotesView）。
// 関係する取引の候補と銘柄・口座の名前は取引の一覧の 1 ページ（useTrades）から
import type { JSX } from 'preact';
import { useContext, useEffect, useMemo, useState } from 'preact/hooks';
import type { AccountRecord, InstrumentRecord, StoredTrade } from '../../../core/record';
import { api, signOutActive } from '../auth/session';
import { type BackTarget, TopBar } from '../components/AppBar';
import { Button } from '../components/Button';
import { Sheet } from '../components/Sheet';
import { TextAreaField, TextField } from '../components/TextField';
import { TradeRow } from '../components/TradeRow';
import { notePress, takeSubmit } from '../lib/keyboard-reveal';
import {
  charCount,
  NOTE_MAX_TEXT,
  NOTE_MAX_TRADES,
  NOTES_TEXT,
  type NoteCardModel,
  normalizeText,
  noteCardModel,
  pickCountText,
  pickRows,
  readNoteDraft,
} from '../lib/notes';
import {
  createNotesController,
  type NotesController,
  type NotesState,
} from '../lib/notes-controller';
import { NavigatorContext } from '../lib/router';
import { withSide } from '../lib/trade-view';
import type { TradesState } from '../lib/trades-controller';
import '../styles/review.css';
import '../styles/review-tab.css';
import '../styles/trades.css';
import '../styles/notes.css';
import { backTargetOf } from './TradeDetail';
import { LoadState, useTrades } from './Trades';

export const NOTE_SHEET_ID = 'note-sheet';
export const NOTE_FIELD_ID = {
  date: 'note-date',
  text: 'note-text',
  trades: 'note-trades',
} as const;
const NOTE_UNDO_ID = 'note-undo';

const NO_INSTRUMENTS: readonly InstrumentRecord[] = [];
const NO_ACCOUNTS: readonly AccountRecord[] = [];
const NO_TRADES: readonly StoredTrade[] = [];

export function ReviewNotesPage() {
  const nav = useContext(NavigatorContext);
  const trades = useTrades({ pageSize: 30 });
  const controller = useMemo(() => createNotesController({ api, now: Date.now }), []);
  const [state, setState] = useState<NotesState>(controller.getState());
  useEffect(() => {
    const off = controller.subscribe(setState);
    void controller.load();
    return () => {
      off();
      controller.dispose();
    };
  }, [controller]);
  // ［元に戻す］ を出したらそこへフォーカスを移す（シートを閉じると開いたボタン = 消えたカードの ［編集］ に戻れないため）
  const removedShown = state.phase === 'ready' && state.removed !== null;
  useEffect(() => {
    if (removedShown) document.getElementById(NOTE_UNDO_ID)?.focus();
  }, [removedShown]);
  // ［元に戻す］ で戻ったら、戻った気づきの見出しへフォーカスを移す（押したボタンが消えるため。#86 のレビュー N3）
  const restoredId = state.phase === 'ready' ? state.restoredId : null;
  useEffect(() => {
    if (restoredId) document.getElementById(`note-${restoredId}-date`)?.focus();
  }, [restoredId]);
  return (
    <ReviewNotesView
      state={state}
      trades={trades.state}
      hidden={trades.hidden}
      now={Date.now()}
      back={backTargetOf(nav, '/review')}
      controller={controller}
      onReload={() => {
        void controller.load();
      }}
      onRelogin={() => {
        void signOutActive();
      }}
      onMore={() => {
        void trades.controller.loadMore();
      }}
    />
  );
}

export interface ReviewNotesViewProps {
  readonly state: NotesState;
  /** 関係する取引の候補・銘柄・口座の名前（取引の一覧の 1 ページ） */
  readonly trades: TradesState;
  readonly hidden: ReadonlySet<string>;
  readonly now: number;
  readonly back?: BackTarget;
  readonly controller: Pick<
    NotesController,
    | 'openNew'
    | 'openEdit'
    | 'edit'
    | 'toggleTrade'
    | 'close'
    | 'save'
    | 'remove'
    | 'undo'
    | 'resume'
    | 'discard'
  >;
  readonly onReload: () => void;
  readonly onRelogin: () => void;
  readonly onMore: () => void;
}

/** 気づきの画面（hook を持たない） */
export function ReviewNotesView(p: ReviewNotesViewProps) {
  const s = p.state;
  const c = p.controller;
  const back: BackTarget = p.back ?? { label: '振り返り', href: '/review' };
  const t = p.trades;
  const instruments = t.phase === 'ready' ? t.instruments : NO_INSTRUMENTS;
  const accounts = t.phase === 'ready' ? t.accounts : NO_ACCOUNTS;
  const candidates = t.phase === 'ready' ? t.trades : NO_TRADES;
  const ready = s.phase === 'ready';
  // 行を組む取引: 気づきが結ぶ取引 + 候補（保存の直後、読み直しの前でも行を出す）。消した印の取引は出さない
  const byId = new Map<string, StoredTrade>();
  for (const x of candidates) byId.set(x.id, x);
  if (s.phase === 'ready') for (const x of s.trades) byId.set(x.id, x);
  for (const id of p.hidden) byId.delete(id);
  let body: JSX.Element;
  if (s.phase === 'loading') {
    body = <LoadState state={{ phase: 'loading' }} onReload={p.onReload} onRelogin={p.onRelogin} />;
  } else if (s.phase === 'failed') {
    body = (
      <LoadState
        state={{ phase: 'loadFailed', error: NOTES_TEXT.loadFailed, errorKind: s.errorKind }}
        onReload={p.onReload}
        onRelogin={p.onRelogin}
      />
    );
  } else if (s.notes.length === 0 && s.removed === null) {
    body = (
      <section class="card section notes__empty">
        {s.stashed ? <StashedLine c={c} /> : null}
        <p class="review__empty">{NOTES_TEXT.empty}</p>
        <div>
          <Button icon="plus" onClick={() => c.openNew()}>
            {NOTES_TEXT.add}
          </Button>
        </div>
      </section>
    );
  } else {
    const cards = s.notes.map((n) => noteCardModel(n, byId, instruments, accounts, p.now));
    const items: JSX.Element[] = cards.map((m) => (
      <li key={m.id} class="notes__item">
        <NoteCard m={m} onEdit={() => c.openEdit(m.id)} />
      </li>
    ));
    if (s.removed) {
      const rm = s.removed;
      items.splice(
        Math.min(rm.index, items.length),
        0,
        <li key="removed" class="notes__item">
          <div class="card notes__removed">
            <p class="notes__removed-text">{NOTES_TEXT.removed}</p>
            <Button
              id={NOTE_UNDO_ID}
              variant="tonal"
              size="sm"
              icon="undo"
              label="気づきを元に戻す"
              disabled={rm.sending}
              onClick={() => {
                void c.undo();
              }}
            >
              {rm.sending ? NOTES_TEXT.undoing : NOTES_TEXT.undo}
            </Button>
            {rm.failed ? (
              <p class="notice notice--error notes__removed-error" role="alert">
                {NOTES_TEXT.undoFailed}
              </p>
            ) : null}
          </div>
        </li>,
      );
    }
    body = (
      <>
        {s.stashed ? (
          <div class="card notes__removed">
            <StashedLine c={c} />
          </div>
        ) : null}
        <ol class="notes__list" aria-label={NOTES_TEXT.title}>
          {items}
        </ol>
        {s.truncated ? <p class="review__note">{NOTES_TEXT.truncated}</p> : null}
      </>
    );
  }
  const sheet = ready ? s.sheet : null;
  return (
    <>
      <TopBar
        back={back}
        title={NOTES_TEXT.title}
        actions={
          ready ? (
            <Button
              variant="secondary"
              size="sm"
              icon="plus"
              label={NOTES_TEXT.add}
              onClick={() => c.openNew()}
            >
              気づき
            </Button>
          ) : null
        }
      />
      <div class="review notes">{body}</div>
      <Sheet
        id={NOTE_SHEET_ID}
        open={sheet !== null}
        title={sheet?.id ? NOTES_TEXT.sheetEdit : NOTES_TEXT.sheetNew}
        kind="form"
        closeLabel="キャンセル"
        onDismiss={() => c.close()}
      >
        {sheet ? (
          <NoteForm
            {...p}
            byId={byId}
            candidates={candidates}
            instruments={instruments}
            accounts={accounts}
          />
        ) : null}
      </Sheet>
    </>
  );
}

/** 書きかけのまま閉じた気づきの 1 行（［続きを書く］ ［破棄］。#86 のレビュー S4） */
function StashedLine({ c }: { readonly c: Pick<NotesController, 'resume' | 'discard'> }) {
  return (
    <div class="notes__stashed" role="status">
      <p class="notes__removed-text">{NOTES_TEXT.stashed}</p>
      <div class="notes__stashed-actions">
        <Button variant="tonal" size="sm" icon="edit" onClick={() => c.resume()}>
          {NOTES_TEXT.resume}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          label="書きかけの気づきを破棄"
          onClick={() => c.discard()}
        >
          {NOTES_TEXT.discard}
        </Button>
      </div>
    </div>
  );
}

function NoteCard({ m, onEdit }: { readonly m: NoteCardModel; readonly onEdit: () => void }) {
  return (
    <article class="card notes__card" aria-labelledby={`note-${m.id}-date`}>
      <div class="notes__head">
        <h2 class="notes__date" id={`note-${m.id}-date`} tabIndex={-1}>
          <time dateTime={m.dateIso}>{m.dateText}</time>
        </h2>
        <Button
          variant="tonal"
          size="sm"
          icon="edit"
          label={`${m.dateText}の気づきを編集`}
          onClick={onEdit}
        >
          編集
        </Button>
      </div>
      {/* 利用者が書いた文はテキストのノードで出す（HTML として解かない）。改行は CSS の pre-line で保つ */}
      <p class="notes__text">{m.text}</p>
      {m.rows.length > 0 ? (
        <ul class="tradelist notes__trades" aria-label={`${m.dateText}の気づきに関係する取引`}>
          {m.rows.map((row) => (
            <li key={row.id} class="tradelist__item">
              <TradeRow row={row} />
            </li>
          ))}
        </ul>
      ) : null}
      {m.missingText ? <p class="review__note">{m.missingText}</p> : null}
    </article>
  );
}

function NoteForm(
  p: ReviewNotesViewProps & {
    readonly byId: ReadonlyMap<string, StoredTrade>;
    readonly candidates: readonly StoredTrade[];
    readonly instruments: readonly InstrumentRecord[];
    readonly accounts: readonly AccountRecord[];
  },
) {
  const s = p.state;
  if (s.phase !== 'ready' || !s.sheet) return null;
  const sh = s.sheet;
  const c = p.controller;
  const reading = readNoteDraft(sh.draft);
  const e = sh.attempted ? reading.errors : {};
  // 1,000 字を越えたら押す前から出す（打っている間に分かる）
  const textError =
    e.text ??
    (charCount(normalizeText(sh.draft.text)) > NOTE_MAX_TEXT ? reading.errors.text : undefined);
  const rows = pickRows(sh.draft, p.candidates, p.byId, p.instruments, p.accounts, p.hidden);
  const more = p.trades.phase === 'ready' ? p.trades.more : 'done';
  return (
    <form
      class="notesheet"
      noValidate
      aria-label={sh.id ? NOTES_TEXT.sheetEdit : NOTES_TEXT.sheetNew}
      onPointerDown={notePress}
      onPointerUp={notePress}
      onPointerCancel={notePress}
      onKeyDown={notePress}
      onSubmit={(ev) => {
        ev.preventDefault();
        if (!takeSubmit(ev.currentTarget)) return;
        void c.save();
      }}
    >
      <fieldset class="notesheet__fields" disabled={sh.saving}>
        <legend class="sr-only">{NOTES_TEXT.sheetNew}</legend>
        <TextField
          id={NOTE_FIELD_ID.date}
          label={NOTES_TEXT.date}
          type="date"
          value={sh.draft.date}
          onInput={(v) => c.edit({ date: v })}
          {...(e.date ? { error: e.date } : {})}
        />
        <TextAreaField
          id={NOTE_FIELD_ID.text}
          label={NOTES_TEXT.text}
          value={sh.draft.text}
          onInput={(v) => c.edit({ text: v })}
          count={`${charCount(normalizeText(sh.draft.text)).toLocaleString('ja-JP')} / 1,000`}
          placeholder="例: 指標の前に入ると LC が滑る"
          {...(textError ? { error: textError } : {})}
        />
        <section class="notesheet__trades" aria-labelledby={`${NOTE_FIELD_ID.trades}-title`}>
          <div class="notesheet__trades-head">
            <h3 class="notesheet__trades-title" id={`${NOTE_FIELD_ID.trades}-title`}>
              {NOTES_TEXT.trades}
            </h3>
            <span class="review__sub">{pickCountText(sh.draft.tradeIds.length)}</span>
          </div>
          {sh.dropped > 0 ? (
            <p class="review__note">{`削除した取引 ${sh.dropped} 件は、保存すると外れます。`}</p>
          ) : null}
          {rows.length === 0 ? (
            <p class="review__note">
              {p.trades.phase === 'loading' ? '読み込んでいます…' : NOTES_TEXT.pickNone}
            </p>
          ) : (
            <ul class="notesheet__picks" aria-label={NOTES_TEXT.trades}>
              {rows.map((r) => (
                <li key={r.id}>
                  <label
                    class={`review__toggle notesheet__pick${r.disabled ? ' notesheet__pick--off' : ''}`}
                  >
                    <input
                      type="checkbox"
                      class="review__check"
                      checked={r.checked}
                      disabled={r.disabled}
                      aria-label={r.row.label}
                      onChange={() => c.toggleTrade(r.id)}
                    />
                    <svg
                      class="review__box"
                      viewBox="0 0 20 20"
                      aria-hidden="true"
                      focusable="false"
                    >
                      <rect class="review__box-frame" x="1" y="1" width="18" height="18" rx="4" />
                      {r.checked ? (
                        <path class="review__box-check" d="M5 10.5l3.2 3.2L15 6.8" />
                      ) : null}
                    </svg>
                    <span class="notesheet__pick-text" aria-hidden="true">
                      <span class="notesheet__pick-main">
                        {withSide(r.row.instrumentName, r.row.sideText, ' · ')}
                      </span>
                      <span class="notesheet__pick-sub">
                        {r.row.dateText} · {r.row.groupMark ?? r.row.badge.label}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {sh.draft.tradeIds.length >= NOTE_MAX_TRADES ? (
            <p class="review__note">{`関係する取引は ${NOTE_MAX_TRADES} 件までです。`}</p>
          ) : null}
          {more === 'idle' || more === 'failed' ? (
            <div>
              <Button variant="secondary" size="sm" onClick={p.onMore}>
                {NOTES_TEXT.pickMore}
              </Button>
            </div>
          ) : more === 'loading' ? (
            <p class="loading" role="status">
              読み込んでいます…
            </p>
          ) : null}
        </section>
      </fieldset>
      <div class="notesheet__actions">
        {sh.error ? (
          <p class="notice notice--error" role="alert">
            {sh.error}
          </p>
        ) : null}
        <Button type="submit" block disabled={sh.saving}>
          {sh.saving ? NOTES_TEXT.saving : NOTES_TEXT.save}
        </Button>
        {sh.id ? (
          <Button
            variant="secondary"
            icon="trash"
            block
            disabled={sh.saving}
            onClick={() => {
              void c.remove();
            }}
          >
            {NOTES_TEXT.remove}
          </Button>
        ) : null}
      </div>
    </form>
  );
}
