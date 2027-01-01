// 約定の履歴から取り込む（/record/import。#364・設計書 7.5・9.2・C107）: 記録する画面の 1 段目の ［約定の履歴から取り込む］
// から開く全画面のシート。約定の履歴の CSV・決済済み取引の PDF を選ぶ（#392・#391。画面の中で読み、送らない。パスワード付きの
// PDF は下のシートでパスワードを 1 回だけ聞く）→ 確かめ（読めなかったファイル・取り込まないもの・口座・時間帯・取り込む取引の
// 一覧）→ ［取り込む（N 件）］ → 保存の後（振り返り待ちで保存した数と ［答えを入れる］）。
// 一覧に無い名前から足す銘柄（#390）は設定のカードの行「追加する銘柄 N ›」と下のシート（乗数・価格の通貨の欄）。
// 通信と状態は lib/fill-import-controller.ts、組み方は lib/fill-import.ts（純関数）、文は lib/fill-import-view.ts。
// RecordImportView は hook を持たない（controller は書きかけの置き場 = drafts.ts の種類 import に預ける）
import '../styles/record.css';
import '../styles/import.css';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api, signOutActive } from '../auth/session';
import { AccountField } from '../components/AccountField';
import { SheetBar } from '../components/AppBar';
import { Button } from '../components/Button';
import { CHART_PROGRESS_TITLE_ID, ChartProgress } from '../components/ChartProgress';
import { EmptyArt } from '../components/EmptyArt';
import { Icon } from '../components/Icon';
import { InfoTip } from '../components/InfoTip';
import { MoneyNum, SplitNum } from '../components/Num';
import { NumberField } from '../components/NumberField';
import { CsvArt } from '../components/RecordArt';
import { Sheet } from '../components/Sheet';
import type { ChartQueueState } from '../lib/chart-queue';
import { useChartQueue } from '../lib/chart-queue-context';
import { IMPORT_KEY } from '../lib/drafts';
import { DraftsContext } from '../lib/drafts-context';
import { enterChain, enterPropsOf } from '../lib/enter-chain';
import type { AnyCandidate } from '../lib/fill-import';
import {
  importAccountCurrency,
  importList,
  isAwaiting,
  selectedCandidates,
} from '../lib/fill-import';
import { ADDITION_MSG, type AdditionText, textOf } from '../lib/fill-import-additions';
import {
  createImportController,
  type ImportController,
  type ImportState,
  importDraftStatus,
} from '../lib/fill-import-controller';
import type { PositionCandidate } from '../lib/fill-import-option';
import {
  ADDITION_FIELD,
  ADDITION_REQUIRED_BADGE,
  ADDITIONS_INFO,
  type AdditionsStatus,
  ASK_MULTIPLIER,
  additionHints,
  additionKindLine,
  additionPlaceholders,
  additionSuggestion,
  additionsBadge,
  additionsRowNote,
  additionsRowText,
  additionsSheetTitle,
  additionsStatus,
  askMultiplierLabel,
  candidateCount,
  candidateLines,
  confirmSummary,
  currencyField,
  elsewhereText,
  emptyAsksPassword,
  emptyReasonText,
  emptyShowsSkipRow,
  failedText,
  fixableCount,
  fixableText,
  heldBackOf,
  IMPORT_DRAFT_NOTE,
  IMPORT_EMPTY,
  IMPORT_PASSWORD,
  IMPORT_PICK,
  IMPORT_PICK_INFO,
  IMPORT_TITLE,
  importAccountSelect,
  importDays,
  LEG_RECORDED,
  legsSheetTitle,
  mergeLabel,
  nextPositionLine,
  overlapText,
  PASSWORD_REASONS,
  PNL_UNKNOWN,
  PNL_UNREAD_BADGE,
  PNL_UNREAD_DETAIL,
  POSITION_ACTIONS,
  passwordDismiss,
  pnlUnreadText,
  positionEditText,
  positionLegLine,
  positionLines,
  primaryOf,
  recordedText,
  restoredText,
  retryText,
  SAVE_FAILURE_TEXT,
  SAVED_ACTIONS,
  SAVED_DESC,
  SAVED_TITLE_TEXT,
  type SaveFailure,
  SKIP_SHEET_TITLE,
  SUGGEST_FILL,
  savedPartText,
  savingText,
  showSplit,
  skipLine,
  skipTotalOf,
  splitLabel,
  suggestFillLabel,
  suggestText,
  toggleAllLabel,
  unreadLine,
} from '../lib/fill-import-view';
import { NavigatorContext } from '../lib/router';
import { TZ_CHOICES, type TzId } from '../lib/statement-tz';
import { deviceZoneMemory } from '../lib/zone-memory';

/** 主のボタンの ID（広い形の ⌘ / Ctrl + Enter が押す = lib/shortcuts.ts の SHORTCUT_TARGET.submit） */
export const IMPORT_SUBMIT_ID = 'import-submit';
const IMPORT_FILE_ID = 'import-file';
const IMPORT_HINT_ID = 'import-hint';
const IMPORT_TZ_ID = 'import-tz';
const IMPORT_SAVED_ID = 'import-saved-title';
const IMPORT_CONFIRM_ID = 'import-confirm-title';
const IMPORT_PICK_TITLE_ID = 'import-pick-title';
const IMPORT_SKIP_ID = 'import-skip';
export const IMPORT_SKIP_SHEET_ID = 'import-skip-sheet';
/** パスワード付きの PDF のパスワードを聞くシートと欄（#391 の R2） */
export const IMPORT_PASSWORD_SHEET_ID = 'import-password-sheet';
export const IMPORT_PASSWORD_INPUT_ID = 'import-password';
const IMPORT_PASSWORD_ERROR_ID = 'import-password-error';
/** 取り込まないもののシートの ［パスワードを入れる］ */
export const IMPORT_ASK_ID = 'import-ask-password';
/** オプションのポジションの足のシート（#377 の R7） */
export const IMPORT_LEGS_SHEET_ID = 'import-legs-sheet';
/** 追加する銘柄の行とシート（#390） */
export const IMPORT_ADDITIONS_ID = 'import-additions';
export const IMPORT_ADDITIONS_SHEET_ID = 'import-additions-sheet';
/** 追加する銘柄の欄の ID（i 番目の銘柄・欄） */
export const additionInputId = (i: number, field: keyof AdditionText) =>
  `import-add-${i}-${field === 'multiplier' ? 'mult' : 'cur'}`;
/** 足のシートを開くボタンの ID（閉じたら戻す先） */
const legsButtonId = (id: string) => `${id}-legs`;

/**
 * ファイルの欄が受ける種類（CSV と PDF。#392・#391 の R1）。Android の Chrome は accept を MIME に直して絞り込み、端末によっては
 * CSV が text/comma-separated-values・application/vnd.ms-excel になるので足す（読む側は拡張子 .csv / .pdf で確かめる =
 * readFillFile の notCsv）
 */
export const IMPORT_ACCEPT =
  '.csv,text/csv,text/comma-separated-values,application/vnd.ms-excel,.pdf,application/pdf';

function focusLater(id: string) {
  requestAnimationFrame(() => document.getElementById(id)?.focus());
}

/** 押したボタンが無くなってフォーカスが body に落ちたときだけ移す */
function focusIfLost(id: string) {
  requestAnimationFrame(() => {
    const a = document.activeElement;
    // 閉じたシートの中の見出しは、ブラウザが次の描画で body に落とすまで activeElement のまま
    if (a === null || a === document.body || a.closest('dialog:not([open])') !== null)
      document.getElementById(id)?.focus();
  });
}

export function RecordImport() {
  const drafts = useContext(DraftsContext);
  const nav = useContext(NavigatorContext);
  const store = drafts?.drafts;
  // 保存できた取引のチャートを裏で作る列（#439）
  const charts = useChartQueue();
  const { controller, restored } = useMemo(() => {
    const create = () =>
      createImportController({
        api,
        zoneMemory: deviceZoneMemory(),
        onSaved: (trades, retry) => charts?.add(trades, retry),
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
        label: () => IMPORT_DRAFT_NOTE(c.getState().files),
        stop: () => c.cancelRead(),
        dispose: () => c.dispose(),
      };
    });
  }, [store]);
  const [state, setState] = useState<ImportState>(controller.getState());
  const [problemsOpen, setProblemsOpen] = useState(false);
  /** 足のシートを開いているポジションの ID（#377） */
  const [legsOf, setLegsOf] = useState<string | null>(null);
  /** 追加する銘柄のシートが開いているか（#390） */
  const [additionsOpen, setAdditionsOpen] = useState(false);
  /** 開いたときにフォーカスする欄（乗数待ちの乗数の欄。無ければシートの見出し。#390 のデザインレビュー 2・3） */
  const [additionsFocus, setAdditionsFocus] = useState<{ id: string } | null>(null);
  useEffect(() => {
    // シートが開いて見出しへフォーカスを移した後（部品の layout effect の後）に欄へ
    if (additionsOpen && additionsFocus) focusLater(additionsFocus.id);
  }, [additionsOpen, additionsFocus]);
  // 取り込まないもの・足・追加する銘柄のシートは確認の間だけ（保存・選び替えで閉じる）
  useEffect(() => {
    if (state.phase !== 'confirm') {
      setProblemsOpen(false);
      setLegsOf(null);
      setAdditionsOpen(false);
    }
  }, [state.phase]);
  // 組み直して開いていたポジションが無くなったら閉じる（時間帯を替えた・入れた）
  const legsShown =
    legsOf !== null && state.model?.positions.some((c) => c.id === legsOf) ? legsOf : null;
  // パスワードを聞く間は欄へ（開いたとき・違うパスワードで聞き直したとき。開き直している間は欄を押せない）
  const pwReady = state.phase === 'password' && state.password?.busy === false;
  useEffect(() => {
    if (pwReady) focusLater(IMPORT_PASSWORD_INPUT_ID);
  }, [pwReady]);
  /** 聞き直しをどこから開いたか（読まないで戻るフォーカスの先） */
  const askedFrom = useRef<'empty' | 'problems' | null>(null);
  /** パスワードの欄を文字で見せているか（シートを閉じたら伏せに戻す。値は欄の DOM だけ） */
  const [pwShown, setPwShown] = useState(false);
  useEffect(() => {
    if (state.phase !== 'password') setPwShown(false);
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
      charts={charts?.getRound() ?? null}
      {...(charts
        ? {
            onResumeCharts: () => {
              charts.resume();
              // 押したボタンは消えるので、フォーカスをカードの題へ
              focusLater(CHART_PROGRESS_TITLE_ID);
            },
          }
        : {})}
      onPick={(files) => {
        // 確認・0 件の画面の ［別のファイルを選ぶ］ から選び直すと、読む間は選ぶ画面に替わり押したボタンが消える。フォーカスを
        // 選ぶ画面の見出しへ移して body に落とさない（#392 のレビュー N7）
        const from = controller.getState().phase;
        const done = controller.pick(files);
        if (from !== 'pick' && controller.getState().phase === 'reading')
          focusLater(IMPORT_PICK_TITLE_ID);
        void done.then(() => focusLater(IMPORT_CONFIRM_ID));
      }}
      onPassword={(pw) => {
        askedFrom.current = null;
        void controller.submitPassword(pw).then(() => {
          if (controller.getState().phase === 'confirm') focusLater(IMPORT_CONFIRM_ID);
        });
      }}
      onSkipPassword={() => {
        // 0 件の画面の ［パスワードを入れる］ から聞き直して読まないなら、その主のボタンへ戻す（続けて押せる。再レビュー R3）
        const back = askedFrom.current === 'empty' ? IMPORT_SUBMIT_ID : IMPORT_CONFIRM_ID;
        askedFrom.current = null;
        void controller.skipPassword().then(() => focusLater(back));
      }}
      onAskPassword={(from) => {
        askedFrom.current = from;
        // 取り込まないもののシートから押したら、そのシートを閉じてからパスワードのシートを開く（重ねない）
        setProblemsOpen(false);
        controller.askPassword();
      }}
      pwShown={pwShown}
      onPwShown={setPwShown}
      onZone={(id) => void controller.setZone(id)}
      onAccount={(id) => {
        controller.setAccount(id);
        // 0 件の画面と一覧が入れ替わると口座の欄が作り直される。フォーカスが落ちたら見出しへ（結果を読ませる。#456）
        focusIfLost(IMPORT_CONFIRM_ID);
      }}
      onToggle={(id) => controller.toggle(id)}
      onToggleAll={(on) => controller.setAll(on)}
      problemsOpen={problemsOpen && state.phase === 'confirm'}
      onProblems={setProblemsOpen}
      legsOpen={state.phase === 'confirm' ? legsShown : null}
      onLegs={(id) => {
        // 分けた・入れたの知らせと ［元に戻す］ は開いているシートの間だけ（閉じる・別の行を開いたら忘れる）
        controller.dismissEdit();
        setLegsOf(id);
        // 分けた・戻したで開いた行が作り直されていると戻る先が無いので、いま見せていたポジションの足のボタンへ
        if (id === null && legsShown !== null) focusIfLost(legsButtonId(legsShown));
      }}
      additionsOpen={additionsOpen && state.phase === 'confirm'}
      onAdditions={(open, focus) => {
        setAdditionsFocus(open && focus ? { id: focus } : null);
        setAdditionsOpen(open);
      }}
      onAddition={(id, field, text) => controller.setAddition(id, field, text)}
      onSplit={(position, leg) => {
        controller.split(position, leg);
        // 残りの足が記録済みで一覧から外れたら、分けた側を見せる（知らせと ［元に戻す］ を消さない。C134）
        const last = controller.getState().lastEdit;
        if (last?.origin === position) setLegsOf(last.position);
      }}
      onMerge={(position) => controller.merge(position)}
      onUndoEdit={() => {
        const origin = controller.getState().lastEdit?.origin;
        controller.undoEdit();
        if (origin !== undefined) setLegsOf(origin);
      }}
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
  /** チャートを裏で作る列の状態（保存の後のカード。#439） */
  readonly charts?: ChartQueueState | null;
  /** ［続きを作る］（止まった列を続きから） */
  readonly onResumeCharts?: () => void;
  readonly onPick: (files: File[]) => void;
  /** パスワードのシートの ［読む］（欄の値。#391） */
  readonly onPassword?: (password: string) => void;
  /** パスワードのシートの ［読まない］・✕・Esc・戻る */
  readonly onSkipPassword?: () => void;
  /** 確認の段・0 件の空の状態の ［パスワードを入れる］（読まなかった PDF を聞き直す） */
  readonly onAskPassword?: (from: 'empty' | 'problems') => void;
  /** パスワードの欄を文字で見せているか（hook の層が持つ）と切り替え */
  readonly pwShown?: boolean;
  readonly onPwShown?: (shown: boolean) => void;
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
  /** 足のシートを開いているポジションの ID（hook の層が持つ。#377） */
  readonly legsOpen?: string | null;
  readonly onLegs?: (id: string | null) => void;
  readonly onSplit?: (position: string, leg: string) => void;
  readonly onMerge?: (position: string) => void;
  /** 直前の分ける・入れるを取り消す */
  readonly onUndoEdit?: () => void;
  /** 追加する銘柄のシートが開いているか（hook の層が持つ。#390）と開閉・欄の入力 */
  readonly additionsOpen?: boolean;
  /** focus = 開いた後にフォーカスする欄の ID（省けば見出し） */
  readonly onAdditions?: (open: boolean, focus?: string) => void;
  readonly onAddition?: (id: string, field: keyof AdditionText, text: string) => void;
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
      {/* パスワードのシートは段によらず同じ所に置き、開閉は open だけで決める */}
      <PasswordSheet {...p} />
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
    case 'password':
      // 1 周目は選ぶ画面の上、確認の段から聞き直すときは確認の画面の上に開く
      return state.model === null ? <ImportPick {...p} /> : <ImportConfirm {...p} />;
    case 'saved':
      return <ImportSaved {...p} />;
    default:
      return <ImportConfirm {...p} />;
  }
}

function ImportPick(p: RecordImportViewProps) {
  const asking = p.state.phase === 'password';
  const reading = p.state.phase === 'reading' || asking;
  const status = asking
    ? p.state.password?.busy
      ? IMPORT_PICK.reading
      : IMPORT_PICK.password
    : reading
      ? IMPORT_PICK.reading
      : '';
  return (
    <div class="record record--one fimport">
      <section class="rin fimport__pick" aria-labelledby="import-pick-title" aria-busy={reading}>
        <div class="rin__card">
          <div class="rin__body">
            <div class="rin__artwrap" aria-hidden="true">
              <div class="rin__art">
                <CsvArt />
              </div>
            </div>
            <div class="rin__text">
              <h2 class="rin__name fimport__picktitle" id="import-pick-title" tabIndex={-1}>
                {IMPORT_PICK.titleHead}
                <span class="fimport__nowrap">{IMPORT_PICK.titleTail}</span>
              </h2>
              <p class="rin__desc">
                <span id={IMPORT_HINT_ID}>{IMPORT_PICK.hint}</span>
                <InfoTip label="約定の履歴の取り込み方" body={IMPORT_PICK_INFO} id="import-info" />
              </p>
              <div class="rin__acts">
                <label class="btn btn--primary rin__btn statement__file" for={IMPORT_FILE_ID}>
                  <Icon name="file" />
                  <span>{IMPORT_PICK.button}</span>
                  <input
                    id={IMPORT_FILE_ID}
                    class="statement__input"
                    type="file"
                    accept={IMPORT_ACCEPT}
                    multiple
                    disabled={reading}
                    aria-describedby={IMPORT_HINT_ID}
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
              {/* 読み上げの領域は先に置く（読み込み中だけ見える 1 行） */}
              <p class={reading ? 'fimport__status' : 'fimport__status sr-only'} role="status">
                {status}
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

/**
 * パスワード付きの PDF のパスワードを聞く下のシート（#391 の R2）。欄は uncontrolled（値は欄の DOM だけ。Preact の状態にも
 * 持たない）で、送ったら空にする。✕・Esc・戻る = ［読まない］。後ろの暗い面を押しても閉じない（誤って触ってパスワード付きの
 * PDF を読まないにしない。レビュー N2）。違えば誤りの 1 行を欄のすぐ下に出す（フォーカスは hook の層が欄へ）。欄の右の目の
 * ボタンで文字を見せる（打ち違いを確かめる。デザインレビュー 4）
 */
function PasswordSheet(p: RecordImportViewProps) {
  const pw = p.state.phase === 'password' ? p.state.password : undefined;
  const busy = pw?.busy === true;
  const wrong = pw?.wrong === true;
  return (
    <Sheet
      id={IMPORT_PASSWORD_SHEET_ID}
      open={pw !== undefined}
      kind="form"
      title={IMPORT_PASSWORD.title}
      onDismiss={(reason) => {
        if (passwordDismiss(reason) === 'skip') p.onSkipPassword?.();
      }}
    >
      {pw ? (
        <form
          class="fimport__pwform"
          noValidate
          aria-label={IMPORT_PASSWORD.title}
          onSubmit={(ev) => {
            ev.preventDefault();
            if (busy) return;
            const input = ev.currentTarget.elements.namedItem(
              IMPORT_PASSWORD_INPUT_ID,
            ) as HTMLInputElement | null;
            if (input === null || typeof input.value !== 'string') return;
            const value = input.value;
            input.value = '';
            p.onPassword?.(value);
          }}
        >
          <p class="fimport__pwlead">{IMPORT_PASSWORD.lead(pw.names)}</p>
          <div class={wrong ? 'field field--error' : 'field'}>
            <div class="field__head">
              <label class="field__label" for={IMPORT_PASSWORD_INPUT_ID}>
                {IMPORT_PASSWORD.label}
              </label>
            </div>
            <div class="numfield textfield fimport__pwfield">
              <input
                id={IMPORT_PASSWORD_INPUT_ID}
                name={IMPORT_PASSWORD_INPUT_ID}
                class="numfield__input textfield__input"
                type={p.pwShown ? 'text' : 'password'}
                autoComplete="off"
                autoCapitalize="off"
                spellcheck={false}
                // 文字で見せる間も、キーボードの直しと学習の候補に入れない（#391 の再レビュー R2）
                autoCorrect="off"
                enterKeyHint="go"
                disabled={busy}
                aria-invalid={wrong ? 'true' : undefined}
                aria-describedby={wrong ? IMPORT_PASSWORD_ERROR_ID : undefined}
              />
              <button
                type="button"
                class="iconbtn fimport__pwshow"
                aria-label={IMPORT_PASSWORD.show}
                aria-pressed={p.pwShown === true}
                aria-controls={IMPORT_PASSWORD_INPUT_ID}
                disabled={busy}
                onClick={() => p.onPwShown?.(p.pwShown !== true)}
              >
                <Icon name={p.pwShown ? 'eyeOff' : 'eye'} />
              </button>
            </div>
            {wrong ? (
              <p id={IMPORT_PASSWORD_ERROR_ID} class="field__error" role="alert">
                {IMPORT_PASSWORD.wrong}
              </p>
            ) : null}
          </div>
          <div class="fimport__pwactions">
            <Button type="submit" block disabled={busy}>
              {busy ? IMPORT_PASSWORD.busy : IMPORT_PASSWORD.submit}
            </Button>
            <Button variant="secondary" block disabled={busy} onClick={() => p.onSkipPassword?.()}>
              {IMPORT_PASSWORD.skip}
            </Button>
          </div>
        </form>
      ) : null}
    </Sheet>
  );
}

function ImportConfirm(p: RecordImportViewProps) {
  const { state } = p;
  const model = state.model;
  const candidates: readonly AnyCandidate[] = importList(model);
  // 取り込む数は乗数を待っている候補を数えない（#390 の R4）
  const selected = selectedCandidates(model, state.excluded).length;
  const selectable = candidates.filter((c) => !isAwaiting(c)).length;
  const saving = state.phase === 'saving';
  const accountCurrency = importAccountCurrency(state.accounts, state.accountId);
  const adds = additionsStatus(model, state.excluded, state.additionTexts, accountCurrency);
  const primary = primaryOf({ model, selected, checking: state.checking, additions: adds });
  const blockedId = 'import-blocked';
  const skipTotal = skipTotalOf(state);
  const summary = confirmSummary(selected, skipTotal);
  const empty = model !== null && candidateCount(model) === 0 && !state.checking;
  // 直せる理由（銘柄が一覧に無い）があるときだけ札を付けて重さを上げる（#392 のデザインレビュー 5）
  const fixable = fixableCount(model);
  // 決済済み取引の PDF で差損益を読めなかった取引（#391。明細の損益なしで取り込む。選んでいる候補だけ = 取り込む件数と合わせる）
  const restored = restoredText(state.restored);
  const pnlUnread = pnlUnreadText(
    (model?.candidates ?? []).filter((c) => !state.excluded.has(c.id)),
  );
  const overlap = overlapText(model?.positions ?? []);
  const elsewhere = elsewhereText(model ? importList(model) : []);
  const skipRow = summary.skip ? (
    <button
      type="button"
      class={`fimport__skiprow${fixable > 0 ? ' fimport__skiprow--fixable' : ''}`}
      id={IMPORT_SKIP_ID}
      aria-haspopup="dialog"
      onClick={() => p.onProblems?.(true)}
    >
      <span class="fimport__skiptext">{summary.skip}</span>
      {fixable > 0 ? (
        <span class="badge badge--neutral fimport__fixable">{fixableText(fixable)}</span>
      ) : null}
      <Icon name="chevron" />
    </button>
  ) : null;
  const addBadge = additionsBadge(adds);
  const addNote = additionsRowNote(adds, state.additionTexts);
  /** 乗数待ちの銘柄の乗数の欄（シートを開いたら最初のその欄へ） */
  const askIdOf = (instrumentId: string): string | undefined => {
    const i = adds.readings.findIndex((r) => r.addition.id === instrumentId);
    return i >= 0 && adds.readings[i]?.reading.awaiting
      ? additionInputId(i, 'multiplier')
      : undefined;
  };
  const firstAsk = adds.readings.findIndex((r) => r.reading.awaiting);
  const accountRow =
    state.accounts.length >= 2 ? (
      <div class="fimport__setrow">
        <AccountField
          accounts={state.accounts}
          value={state.accountId}
          onChange={p.onAccount}
          even
          select={importAccountSelect(state.accounts)}
        />
      </div>
    ) : null;
  const settings =
    state.accounts.length >= 2 || model?.needsZone || adds.readings.length > 0 ? (
      <section class="fimport__settings" aria-label="取り込みの設定">
        {adds.readings.length > 0 ? (
          <div class="fimport__setrow">
            <button
              type="button"
              class="fimport__addrow"
              id={IMPORT_ADDITIONS_ID}
              aria-haspopup="dialog"
              disabled={saving}
              onClick={() =>
                p.onAdditions?.(
                  true,
                  firstAsk >= 0 ? additionInputId(firstAsk, 'multiplier') : undefined,
                )
              }
            >
              <span class="fimport__addtext">
                {additionsRowText(adds.readings.length)}
                {addNote ? <span class="fimport__addnote">{addNote}</span> : null}
              </span>
              {addBadge ? (
                <span class="badge badge--neutral fimport__fixable">{addBadge}</span>
              ) : null}
              <Icon name="chevron" />
            </button>
          </div>
        ) : null}
        {accountRow}
        {model?.needsZone ? (
          <div class="fimport__setrow fimport__setrow--inline">
            <label class="field__label" for={IMPORT_TZ_ID}>
              約定の時刻のタイムゾーン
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
      <Problems {...p} />
    </Sheet>
  );
  const additionsSheet =
    adds.readings.length > 0 ? (
      <Sheet
        id={IMPORT_ADDITIONS_SHEET_ID}
        open={p.additionsOpen === true}
        kind="form"
        title={additionsSheetTitle(adds.readings.length)}
        onDismiss={() => p.onAdditions?.(false)}
      >
        <AdditionsBody {...p} status={adds} accountCurrency={accountCurrency} />
      </Sheet>
    ) : null;
  const legsPosition = model?.positions.find((c) => c.id === p.legsOpen) ?? null;
  const legsSheet = (
    <Sheet
      id={IMPORT_LEGS_SHEET_ID}
      open={legsPosition !== null}
      kind="form"
      title={legsSheetTitle(legsPosition?.view.legs.length ?? 0)}
      // 分ける・入れる・元に戻すで押したボタンが消えても、見出し（「足（N 本）」）へフォーカスを戻して結果を読ませる
      {...(legsPosition
        ? {
            focusKey: `${legsPosition.view.legs.map((l) => l.key).join(',')}|${legsPosition.view.next?.id ?? ''}`,
          }
        : {})}
      onDismiss={() => p.onLegs?.(null)}
    >
      {legsPosition ? <PositionLegs {...p} position={legsPosition} /> : null}
    </Sheet>
  );
  if (empty) {
    const reason = emptyReasonText(state);
    // 取り込めない理由がパスワードの PDF だけなら、主のボタンは聞き直し（別のファイルを選ぶは 2 番目。デザインレビュー 1）
    const asks = emptyAsksPassword(state) && p.onAskPassword !== undefined;
    return (
      <div class="record record--one fimport">
        <div class="record__fields fimport__body">
          {/* すべてが選んだ口座の記録済みで 0 件なら、別の口座に替えられるように口座の欄を残す（#456） */}
          {accountRow && model?.skipped.some((x) => x.kind === 'recorded') ? (
            <section class="fimport__settings" aria-label="取り込みの設定">
              {accountRow}
            </section>
          ) : null}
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
            {reason ? <p class="fimport__donedesc">{nowrapParens(reason)}</p> : null}
            {state.error ? (
              <p class="fimport__error" role="alert">
                {state.error}
              </p>
            ) : null}
            {emptyShowsSkipRow(state) ? skipRow : null}
          </div>
        </div>
        <div class="record__submit record__submit--bar fimport__savedbar">
          {asks ? (
            <Button
              id={IMPORT_SUBMIT_ID}
              block
              icon="lock"
              onClick={() => p.onAskPassword?.('empty')}
            >
              {IMPORT_PASSWORD.again}
            </Button>
          ) : null}
          <PickButton
            {...p}
            id={asks ? 'import-pick-again' : IMPORT_SUBMIT_ID}
            label={IMPORT_EMPTY.pickAgain}
            {...(asks ? { variant: 'secondary' as const } : {})}
          />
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
  const allOn = selectable > 0 && selected === selectable;
  return (
    <div class="record record--one fimport fimport--confirm">
      <div class="record__fields fimport__body">
        <div class="fimport__top">
          <section class="fimport__summary" aria-labelledby={IMPORT_CONFIRM_ID}>
            <h2 class="fimport__title" id={IMPORT_CONFIRM_ID} tabIndex={-1}>
              <SplitNum value={String(selected)} unit="件" tier="title" />
              <span class="fimport__titletext">を取り込みます</span>
            </h2>
            {skipRow}
            {pnlUnread ? <p class="fimport__note">{pnlUnread}</p> : null}
            {overlap ? <p class="fimport__note">{overlap}</p> : null}
            {elsewhere ? <p class="fimport__note">{elsewhere}</p> : null}
            {/* 聞き直しで保てなかった印・直しの知らせ（#391 の再レビュー R1）。読み上げの領域は常に置く */}
            <p class={restored ? 'fimport__restored' : 'fimport__restored sr-only'} role="status">
              {restored ?? ''}
            </p>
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
              取り込む <span class="num">{candidates.length}</span> 件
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
          {importDays(candidates).map((day) => (
            <section key={day.key} class="fimport__day" aria-labelledby={`import-day-${day.key}`}>
              <div class="fimport__dayhead">
                <h4 class="fimport__daytitle num" id={`import-day-${day.key}`}>
                  {day.title}
                </h4>
                <p class="fimport__daysum num">{day.summary}</p>
              </div>
              <ul class="fimport__rows">
                {day.items.map((c) => {
                  if (c.kind === 'position') {
                    return (
                      <PositionRow
                        key={c.id}
                        {...p}
                        c={c}
                        saving={saving}
                        askId={askIdOf(c.instrumentId)}
                      />
                    );
                  }
                  const v = candidateLines(c.view);
                  const held = heldBackOf(c);
                  const on = !state.excluded.has(c.id);
                  return (
                    <li key={c.id} {...(held ? { class: 'fimport__pos--overlap' } : {})}>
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
                          <rect
                            class="fimport__box-frame"
                            x="1"
                            y="1"
                            width="18"
                            height="18"
                            rx="6"
                          />
                          {on ? <path class="fimport__box-check" d="M5.5 10.5l3 3L14.8 7" /> : null}
                        </svg>
                        <span class="sr-only" id={`${c.id}-detail`}>
                          {[v.detail, held, c.pnlUnread ? PNL_UNREAD_DETAIL : null]
                            .filter((x) => x !== null)
                            .join(' · ')}
                        </span>
                        <span class="fimport__rowtext" aria-hidden="true">
                          <span class="fimport__rowhead">
                            <span class="fimport__clock num">{v.clock}</span>
                            <span class="fimport__name">{v.head}</span>
                            {v.entries ? <span class="fimport__tag">{v.entries}</span> : null}
                            {held ? <span class="fimport__tag">{held}</span> : null}
                          </span>
                          <span class="fimport__rowsub num">{v.sub}</span>
                        </span>
                        <span class="fimport__pnl" aria-hidden="true">
                          {c.pnlUnread ? (
                            // 差損益を読めなかった行は「—」（判定なしと読み違える）でなく札（要約の 1 行と結ぶ。デザインレビュー 2）
                            <span class="badge badge--pending fimport__pnlbadge">
                              {PNL_UNREAD_BADGE}
                            </span>
                          ) : c.view.pnl === null ? (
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
          ))}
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
      {legsSheet}
      {additionsSheet}
    </div>
  );
}

/**
 * 追加する銘柄のシートの中身（#390）: 添えの「i」・1 銘柄 1 塊（名前・当てた値・乗数 | 価格の通貨の欄と欄の下の誤り・オプションの
 * 乗数待ちの 1 行）・下の ［閉じる］。打った値・選んだ値はそのまま controller へ（保存のボタンは無い。閉じても値は残る）。
 * 価格の通貨は決まった選択肢の選ぶ欄（select。携帯でキーボードを出さず OS の選択の画面。datalist は自由に打てる欄の補助だけ =
 * ui-guidelines P1。#428）。決定キーの並びは乗数の欄だけ（選ぶ欄は飛ばす = 10 章）
 */
function AdditionsBody(
  p: RecordImportViewProps & { readonly status: AdditionsStatus; readonly accountCurrency: string },
) {
  const { readings } = p.status;
  const chain = enterChain(readings.map((_, i) => additionInputId(i, 'multiplier')));
  return (
    <div class="fimport__adds">
      <p class="fimport__addlead">
        <span>取り込むときに銘柄の一覧へ追加します</span>
        <InfoTip label="追加する銘柄" body={ADDITIONS_INFO} id="import-add-info" />
      </p>
      <ul class="fimport__addlist">
        {readings.map(({ addition: a, reading: r }, i) => {
          const text = textOf(p.state.additionTexts, a.id);
          const nameId = `import-add-${i}-name`;
          const hints = additionHints(a, r);
          const holders = additionPlaceholders(a);
          const cur = currencyField(a, text, p.accountCurrency, p.state.instruments);
          const curId = additionInputId(i, 'priceCurrency');
          const curError = r.errors.priceCurrency;
          const suggest = additionSuggestion(p.state.model, a, r, p.accountCurrency);
          return (
            <li key={a.id} class="fimport__add">
              <fieldset class="fimport__addset" aria-labelledby={nameId}>
                <p class="fimport__addhead">
                  <span class="fimport__addname" id={nameId}>
                    {a.name}
                  </span>
                  {r.awaiting ? (
                    <span class="badge badge--neutral fimport__addreq">
                      {ADDITION_REQUIRED_BADGE}
                    </span>
                  ) : null}
                  <span class="fimport__addkind">{additionKindLine(a)}</span>
                </p>
                <div class="fimport__addfields">
                  <NumberField
                    id={additionInputId(i, 'multiplier')}
                    label={ADDITION_FIELD.multiplier}
                    value={text.multiplier}
                    inputMode="decimal"
                    describedBy={nameId}
                    {...(holders.multiplier ? { placeholder: holders.multiplier } : {})}
                    {...(r.errors.multiplier
                      ? { error: r.errors.multiplier }
                      : hints.multiplier
                        ? { hint: hints.multiplier }
                        : {})}
                    {...enterPropsOf(chain, additionInputId(i, 'multiplier'))}
                    onInput={(v) => p.onAddition?.(a.id, 'multiplier', v)}
                  />
                  <div class={curError ? 'field field--error' : 'field'}>
                    <div class="field__head">
                      <label class="field__label" for={curId}>
                        {ADDITION_FIELD.priceCurrency}
                      </label>
                    </div>
                    <select
                      id={curId}
                      class={cur.value === '' ? 'select select--unset' : 'select'}
                      value={cur.value}
                      aria-describedby={curError ? `${nameId} ${curId}-error` : nameId}
                      {...(curError ? { 'aria-invalid': 'true' as const } : {})}
                      onChange={(ev) =>
                        p.onAddition?.(a.id, 'priceCurrency', ev.currentTarget.value)
                      }
                    >
                      {cur.options.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    {curError ? (
                      <p id={`${curId}-error`} class="field__error">
                        {curError}
                      </p>
                    ) : null}
                  </div>
                </div>
                {suggest !== null ? (
                  <p class="fimport__addsuggest" id={`import-add-${i}-suggest`}>
                    <span>{suggestText(suggest)}</span>
                    <Button
                      variant="tonal"
                      size="sm"
                      label={suggestFillLabel(a.name, suggest)}
                      onClick={() => p.onAddition?.(a.id, 'multiplier', String(suggest))}
                    >
                      {SUGGEST_FILL}
                    </Button>
                  </p>
                ) : null}
              </fieldset>
            </li>
          );
        })}
      </ul>
      <div class="fimport__addbar">
        <Button variant="secondary" block onClick={() => p.onAdditions?.(false)}>
          完了
        </Button>
      </div>
    </div>
  );
}

/** 選ぶ印の四角（取引の行と同じ形） */
function CheckBox({ on }: { readonly on: boolean }) {
  return (
    <svg class="fimport__box" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <rect class="fimport__box-frame" x="1" y="1" width="18" height="18" rx="6" />
      {on ? <path class="fimport__box-check" d="M5.5 10.5l3 3L14.8 7" /> : null}
    </svg>
  );
}

/**
 * オプションのポジションの行（#377 の R7）: 行全体が選ぶ印。1 行目 = 時刻 + 名前・右に損益、2 行目 = 足の一覧を開くボタン（label の
 * 外）。取引の行と同じ骨（#392 の PR-2 のデザインレビュー 1）
 */
function PositionRow(
  p: RecordImportViewProps & {
    readonly c: PositionCandidate;
    readonly saving: boolean;
    /** 乗数待ちのとき、追加する銘柄のシートで入れる乗数の欄の ID（#390 のデザインレビュー 3） */
    readonly askId?: string | undefined;
  },
) {
  const { c } = p;
  const v = positionLines(c.view);
  const held = heldBackOf(c);
  // 足すオプションの銘柄の乗数を待っている間は選ぶ印を外した形で押せない（#390 の R4。取り込まないの印はそのまま保つ）
  const awaiting = isAwaiting(c);
  const on = !p.state.excluded.has(c.id) && !awaiting;
  const legsButton = (
    <button
      type="button"
      class="fimport__legs"
      id={legsButtonId(c.id)}
      aria-haspopup="dialog"
      aria-label={v.legsLabel}
      disabled={p.saving}
      onClick={() => p.onLegs?.(c.id)}
    >
      <span>{v.legsButton}</span>
      <Icon name="chevron" />
    </button>
  );
  return (
    <li
      class={`fimport__item fimport__pos${on ? '' : ' fimport__pos--off'}${held ? ' fimport__pos--overlap' : ''}`}
    >
      <label class={`fimport__row fimport__row--pos${on ? '' : ' fimport__row--off'}`}>
        <input
          type="checkbox"
          class="fimport__check"
          checked={on}
          disabled={p.saving || awaiting}
          aria-label={v.label}
          aria-describedby={`${c.id}-detail`}
          onChange={() => p.onToggle(c.id)}
        />
        <CheckBox on={on} />
        <span class="sr-only" id={`${c.id}-detail`}>
          {[v.detail, held, awaiting ? ADDITION_MSG.awaiting : null]
            .filter((x) => x !== null)
            .join(' · ')}
        </span>
        <span class="fimport__rowtext" aria-hidden="true">
          <span class="fimport__rowhead">
            <span class="fimport__clock num">{v.clock}</span>
            <span class="fimport__name">{v.head}</span>
            {held ? <span class="fimport__tag">{held}</span> : null}
          </span>
        </span>
        <span class="fimport__pnl" aria-hidden="true">
          {c.view.pnl === null ? '—' : <MoneyNum value={c.view.pnl} currency={c.view.currency} />}
        </span>
      </label>
      {/* 2 行目 = 細目の口: 足の一覧を開くボタン（label の外・当たり 44px。文字の始まりにそろえる。取引の行の 2 行目と同じ場所） */}
      {awaiting && p.askId ? (
        // 乗数待ちは 2 行目に押せる口「乗数を入力 ›」を足す（追加する銘柄のシートのその乗数の欄へ。理由の文は読み上げの説明に
        // 残す。同じ行に並べて当たりを重ねない。#390 のデザインレビュー 3）
        <div class="fimport__posacts">
          {legsButton}
          <button
            type="button"
            class="fimport__legs fimport__askmult"
            aria-haspopup="dialog"
            aria-label={askMultiplierLabel(v.head)}
            disabled={p.saving}
            onClick={() => p.onAdditions?.(true, p.askId)}
          >
            <span>{ASK_MULTIPLIER}</span>
            <Icon name="chevron" />
          </button>
        </div>
      ) : (
        legsButton
      )}
    </li>
  );
}

/**
 * 足のシートの中身（どのポジションかの 1 行・分けた / 入れた後の知らせと ［元に戻す］・足ごとの 2 行と 2 本目からの ［分ける］・
 * 下の帯の次のポジションの 1 行と ［次のポジションをここに入れる］）
 */
function PositionLegs(p: RecordImportViewProps & { readonly position: PositionCandidate }) {
  const { view, id } = p.position;
  const next = view.next;
  const blockedId = `${id}-merge-blocked`;
  const last = p.state.lastEdit?.position === id ? p.state.lastEdit : undefined;
  return (
    <div class="fimport__legsheet">
      {/* どのポジションか: 名前と期間の 2 つの塊（区切りの文字を置かず、狭ければ期間が次の行へ。PR-2 のデザインレビュー 2） */}
      <p class="fimport__legpos">
        <span class="fimport__legposname">{view.name}</span>
        <span class="fimport__legposspan num">{positionLines(view).sub}</span>
      </p>
      {/* 知らせの領域は空でも置いておく（中身が替わったときに読み上げる）。一覧の上 = 足が多くても・横の形でも、
          見出しへ戻ったときに ［元に戻す］ まで見える（下だと貼り付きの帯に隠れる。#450） */}
      <div class="fimport__legnote">
        <span role="status">{last ? positionEditText(last) : ''}</span>
        {last ? (
          <Button variant="tonal" size="sm" onClick={p.onUndoEdit}>
            {POSITION_ACTIONS.undo}
          </Button>
        ) : null}
      </div>
      <ol class="fimport__leglist">
        {view.legs.map((l, n) => {
          const v = positionLegLine(l);
          return (
            <li key={l.key} class="fimport__leg">
              <span class="fimport__legtext">
                <span class="fimport__leghead">
                  <span class="num">{v.head}</span>
                  {l.recorded ? (
                    <>
                      {' '}
                      <span class="fimport__tag">{LEG_RECORDED}</span>
                    </>
                  ) : null}
                </span>
                {/* 時刻と価格の間で折れる（どちらの塊も中では折らない） */}
                <span class="fimport__legsub">
                  <span class="num">{v.times}</span> · <span class="num">{v.prices}</span>
                </span>
              </span>
              {showSplit(view.canSplit, n) ? (
                <Button
                  variant="secondary"
                  size="sm"
                  class="fimport__split"
                  label={splitLabel(l)}
                  onClick={() => p.onSplit?.(id, l.key)}
                >
                  {POSITION_ACTIONS.split}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ol>
      {next ? (
        <div class="fimport__legactions">
          <p class="fimport__legnext num">{nextPositionLine(next)}</p>
          {next.tooMany ? (
            <p class="fimport__blocked" id={blockedId}>
              {POSITION_ACTIONS.mergeTooMany}
            </p>
          ) : null}
          <Button
            variant="secondary"
            block
            disabled={next.tooMany}
            label={mergeLabel(next.start)}
            {...(next.tooMany ? { describedBy: blockedId } : {})}
            onClick={() => p.onMerge?.(id)}
          >
            {POSITION_ACTIONS.merge}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** 選ぶボタン（ファイルの選択を包んだ label。0 件の画面の ［別のファイルを選ぶ］） */
function PickButton(
  p: RecordImportViewProps & {
    readonly id: string;
    readonly label: string;
    readonly variant?: 'primary' | 'secondary';
  },
) {
  const inputId = `${p.id}-file`;
  return (
    <label
      class={`btn btn--${p.variant ?? 'primary'} btn--block statement__file`}
      id={p.id}
      for={inputId}
    >
      <Icon name="file" />
      <span>{p.label}</span>
      <input
        id={inputId}
        class="statement__input"
        type="file"
        accept={IMPORT_ACCEPT}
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

/** 括弧の塊（「（決済の約定が無い新規）」）を折らない塊にする（360 で括弧の中で折れない。デザインレビュー 6） */
function nowrapParens(text: string) {
  return text.split(/(（[^）]*）)/).map((part, i) =>
    part.startsWith('（') ? (
      <span key={i} class="fimport__nowrap">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

/** 読めなかったファイル・取り込まないもの（下のシートの中身） */
function Problems(p: RecordImportViewProps) {
  const { state } = p;
  const skipped = state.model?.skipped ?? [];
  // パスワードの PDF の最初の行にだけ ［パスワードを入れる］（同じ PDF の聞き直し。デザインレビュー 1）
  const askAt =
    (state.askAgain ?? 0) > 0 && p.onAskPassword
      ? state.unread.findIndex((g) => PASSWORD_REASONS.includes(g.reason))
      : -1;
  return (
    <ul class="fimport__reasons">
      {state.unread.map((g, i) => {
        // 取り込まない理由の行と同じ形（名前・括弧の中 = ファイルの名前・右の数。#392 のデザインレビュー 6）
        const v = unreadLine(g);
        return (
          <li key={`u-${g.reason}`} class="fimport__reason">
            <span class="fimport__reasonname">
              {v.name}
              {v.detail ? <span class="fimport__reasondetail">（{v.detail}）</span> : null}
            </span>
            <span class="fimport__reasoncount num">{v.count}</span>
            {i === askAt ? (
              <Button
                variant="tonal"
                class="fimport__reasonact"
                id={IMPORT_ASK_ID}
                onClick={() => p.onAskPassword?.('problems')}
              >
                {IMPORT_PASSWORD.again}
              </Button>
            ) : null}
          </li>
        );
      })}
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
          {/* 一部が失敗したら見出しは失敗の件数（いま決めること）、保存できた件数は添えへ（#392 のデザインレビュー 3）。
              全部できたら件数を数字の段で大きく、文は 1 段小さく（デザインレビュー 4） */}
          {failed ? (
            <h2 class="fimport__donetitle" id={IMPORT_SAVED_ID} tabIndex={-1}>
              {failedText(s.failed)}
            </h2>
          ) : (
            <h2
              class="fimport__donetitle fimport__donetitle--count"
              id={IMPORT_SAVED_ID}
              tabIndex={-1}
            >
              <SplitNum value={String(s.saved)} unit="件" tier="hero" />
              <span class="fimport__donetext">{SAVED_TITLE_TEXT}</span>
            </h2>
          )}
          {failed && s.saved > 0 ? <p class="fimport__donedesc">{savedPartText(s.saved)}</p> : null}
          {s.recorded > 0 ? <p class="fimport__note">{recordedText(s.recorded)}</p> : null}
          {p.state.error ? <p class="fimport__error">{p.state.error}</p> : null}
          {!failed && s.saved > 0 ? (
            <p class="fimport__donedesc">
              {SAVED_DESC[0]}
              <span class="fimport__keep">{SAVED_DESC[1]}</span>
              {SAVED_DESC[2]}
            </p>
          ) : null}
        </div>
        {failed && s.failedItems.length > 0 ? (
          <section class="fimport__failed" aria-label="保存できなかった取引">
            <ul class="fimport__rows">
              {s.failedItems.map((c) => (
                <FailedRow key={c.id} c={c} reason={s.failedReasons?.[c.id]} />
              ))}
            </ul>
          </section>
        ) : null}
        {/* チャートを作っている間と結果（#439）。欄の最後に置き、文が替わっても上の結果を動かさない */}
        {p.charts ? <ChartProgress state={p.charts} onResume={p.onResumeCharts} /> : null}
      </div>
      {/* 保存できなかった件があれば ［もう一度（N 件）］ を主に、［答えを入れる］ を 2 番目に、［閉じる］ を 3 番目の重さで
          （成功・0 件の画面と同じく帯から閉じられる。#392 のデザインレビュー 3） */}
      <div class="record__submit record__submit--bar fimport__savedbar">
        {failed ? (
          <Button id={IMPORT_SUBMIT_ID} block onClick={p.onSubmit}>
            {retryText(s.failed)}
          </Button>
        ) : null}
        {s.nextHref ? (
          <Button
            {...(failed ? { variant: 'secondary' as const } : { id: IMPORT_SUBMIT_ID })}
            block
            {...(p.onAnswer
              ? { onClick: () => p.onAnswer?.(s.nextHref as string) }
              : { href: s.nextHref })}
          >
            {SAVED_ACTIONS.answer}
          </Button>
        ) : null}
        <Button
          variant={failed && s.nextHref ? 'tonal' : s.nextHref || failed ? 'secondary' : 'primary'}
          block
          {...(p.onClose ? { onClick: p.onClose } : { href: '/' })}
        >
          {SAVED_ACTIONS.close}
        </Button>
      </div>
    </div>
  );
}

/** 保存できなかった取引・ポジションの 1 行（選ぶ印なし。取り込む一覧の行と同じ文） */
function FailedRow({
  c,
  reason,
}: {
  readonly c: AnyCandidate;
  readonly reason?: SaveFailure | undefined;
}) {
  const v =
    c.kind === 'position'
      ? positionLines(c.view)
      : (() => {
          const t = candidateLines(c.view);
          return { head: t.head, sub: t.dated };
        })();
  return (
    <li class="fimport__row fimport__row--plain">
      <span class="fimport__rowtext">
        <span class="fimport__rowhead">
          <span class="fimport__name">{v.head}</span>
        </span>
        <span class="fimport__rowsub num">{v.sub}</span>
        {/* 理由は細目の文につなげず 3 行目に（句の途中で折れない。PR-2 のデザインレビュー 3） */}
        {reason ? <span class="fimport__failwhy">{SAVE_FAILURE_TEXT[reason]}</span> : null}
      </span>
      <span class="fimport__pnl">
        {c.view.pnl === null ? (
          <>
            <span aria-hidden="true">—</span>
            <span class="sr-only">{PNL_UNKNOWN}</span>
          </>
        ) : (
          <MoneyNum value={c.view.pnl} currency={c.view.currency} />
        )}
      </span>
    </li>
  );
}
