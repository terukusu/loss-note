// 約定の履歴から一括で取り込む画面（/record/import。#364・設計書 7.5・C107）の通信と状態。DOM を持たない。
// 段: loading → pick（ファイルを選ぶ）→ reading（読んでいる間。選ぶ画面のまま）→（password = パスワード付きの PDF のパスワードを
// 聞く。#391）→ confirm（確かめ）→ saving → saved
// - 開いたら銘柄・口座・最後に記録した取引（既定の口座 = 記録する画面と同じ defaultAccountId）を読む
// - 選んだファイルは 30 まで（超えた分は読まずに「1 回に 30 ファイルまで」）。CSV は画面の中で読み（fill-csv.ts の readFillFile）、
//   AI・サーバーへ送らない（#392。AI の読み取りの入口は画面から呼ばない）。読めなかったファイルは理由と何番目か
// - 組み方は純関数（fill-import.ts の buildImport）。読み終えた後と時間帯を替えた後に、組んだ取引の決済の範囲の保存済みの取引を
//   GET /api/trades?exitFrom&exitTo で読み、記録済みを見分ける（覆っていなければ読み直す）
// - 保存は既存の POST /api/trades を 1 件ずつ（同時 2 本）。送る前に記録済みを読み直す（時間切れ・通信の失敗で届いたか
//   分からない作成を 2 件にしない）。保存できた取引は記録済みに足し、できなかった取引は ［もう一度］ で送り直す
// - 保存できた取引は onSaved で渡し、チャートを裏で作り始める（#439・C130。保存の結果の表示・［答えを入れる］ は待たせない）
// - 保存の後は振り返り待ちの列（GET /api/trades?pending=true）を読み、ホームの行と同じ最初の件（answer-queue.ts の firstOf）
// - CSV の値は記憶の中だけ（端末の保存先・URL・履歴に書かない）。端末に書くのは時間帯の覚え（zoneMemory）だけ（CSV の行は
//   日本時間で時間帯を選ばせないので、時間帯の選択は時刻に時間帯の無い行を渡したときだけ出る）
// - オプションのポジション（#377 の R7）: ［分ける］ split（押した足だけ）・［次のポジションをここに入れる］ merge は直す操作の列（edits）に
//   足して組み直す。保存の前だけの操作で、時間帯を替えて組み直す・選び直すと空に戻る。取り込まないの印は残る候補の分だけ保ち、
//   取り込まないにしたポジションを分けたら分けた側にも付ける。直前の 1 回は ［元に戻す］ undoEdit（列の最後を外す）で戻せる
// - パスワード付きの PDF（#391 の R2）: 1 周目で全部を読み、鍵の要る PDF が 1 つ以上あれば password の段で 1 回だけ聞く。
//   submitPassword はそのパスワードで鍵の要る PDF すべてを開き直し、1 つも開かなければ wrong のまま聞き直す。1 つ以上開けば
//   開かない分を「パスワードが違います」にして確認へ。skipPassword（［読まない］・閉じる）は鍵の要る PDF を「パスワードを
//   入れていない PDF」に。パスワードは submitPassword の引数（局所変数）だけで持ち、状態・閉包・ログ・端末の保存先に残さない。
//   段を出たら鍵の要る PDF の列（閉包のバイト列）を捨てる
// - 一覧に無い名前から足す銘柄（#390・C111）: 打った乗数・価格の通貨は状態の additionTexts（記憶の中だけ）。値が変わったときだけ
//   組み直す。保存（submit）は、送る候補が使う仮の銘柄だけを取引より先に 1 つずつ POST /api/instruments で足し（instrument-resolve.ts。
//   409 は一覧を取り直して名前で当てる）、一覧を足した後の値にして組み直してから（候補の ID は変わらない）、本当の ID の候補を送る。
//   組み直して消えた候補（409 の先の銘柄に同じ取引が記録済み）は記録済みに数え、足せなかった銘柄の候補は送らずに保存できなかった件
//   （instrument。ログイン切れは auth と、残りは stopped）。［もう一度］ は銘柄から送り直す
import type { AccountRecord, InstrumentRecord, StoredTrade } from '../../../core/record';
import { defaultAccountId, sortAccounts } from './accounts';
import { answerHref, firstOf, parseQueue, QUEUE_PATH } from './answer-queue';
import { createBatchRunner, STOPPED } from './batch-runner';
import type { DraftStatus } from './draft-status';
import { type FileRead, type FileReadFailure, type PickedFile, readFillFile } from './fill-csv';
import {
  type AnyCandidate,
  buildImport,
  FILL_IMPORT_MAX,
  type FillImageRead,
  type ImportModel,
  importAccountCurrency,
  importList,
  isAwaiting,
  savedRangesOf,
  selectedCandidates,
} from './fill-import';
import {
  type AdditionText,
  additionBody,
  additionValuesOf,
  isPendingId,
  readAddition,
  sameValues,
  textOf,
} from './fill-import-additions';
import type { PositionEdit } from './fill-import-option';
import { heldBackOf, type SaveFailure, type UnreadGroup } from './fill-import-view';
import {
  extraRecorded,
  findRecorded,
  type KeyRecord,
  recordedCounts,
  takeRecorded,
} from './fill-recorded';
import { resolveInstrument } from './instrument-resolve';
import type { ZoneMemory } from './record-controller';
import {
  type ApiFn,
  AUTH_EXPIRED,
  createRequest,
  Failed,
  type FailureKind,
  getJson,
  JSON_HEADERS,
  kindOf,
  REQUEST_TIMEOUT_MS,
} from './request';
import type { TzId } from './statement-tz';
import { tradesPath } from './trade-pages';

type LockedRead = Extract<FileRead, { readonly kind: 'locked' }>;

/** 読めなかったファイルの枠（行なし。ファイルの番号をそろえる） */
const EMPTY_READ: FillImageRead = { rows: [] };

/**
 * パスワードを聞く読み: results = ファイルの順の読めた行（null = 読めない・鍵が要る）・reasons = 読めなかった理由・locked = 鍵の
 * 要る PDF（何番目かと開き直す口）・again = 確認の段からの聞き直し（読まないなら確認へそのまま戻る）
 */
interface Pending {
  readonly names: readonly string[];
  readonly results: readonly (FillImageRead | null)[];
  readonly reasons: readonly (FileReadFailure | null)[];
  readonly locked: readonly { readonly index: number; readonly unlock: LockedRead['unlock'] }[];
  readonly again?: boolean;
}

/**
 * 書きかけの置き場に見せる状態。保存できなかった取引が残っている間は「入力中」（閉じたら書きかけの知らせ = ［もう一度］ を
 * 押せる画面へ戻れる。#364 のレビュー N3）
 */
export function importDraftStatus(state: ImportState, hasInput: boolean): DraftStatus {
  if (state.phase === 'saving') return 'saving';
  if (state.phase === 'saved') return (state.saved?.failed ?? 0) > 0 ? 'input' : 'done';
  return hasInput ? 'input' : 'empty';
}

export const IMPORT_LOAD_FAILED =
  '取り込みの準備ができませんでした。通信状況を確認して、再読み込みしてください。';
export const IMPORT_CHECK_FAILED =
  '記録済みの取引を確認できませんでした。もう一度 ［取り込む］ を押してください。';

export type ImportPhase =
  | 'loading'
  | 'loadFailed'
  | 'pick'
  | 'reading'
  | 'password'
  | 'confirm'
  | 'saving'
  | 'saved';

export interface ImportSaved {
  /** この取り込みで保存できた取引の数（［もう一度］ の分も足す） */
  readonly saved: number;
  /** 保存できなかった取引の数 */
  readonly failed: number;
  /** 確認の後にほかの画面で保存されていて、送らなかった取引の数（最初の ［取り込む］ の分。#364 のレビュー N5） */
  readonly recorded: number;
  /** 1 件ずつ答えを入れる流れの最初の件（無ければ null） */
  readonly nextHref: string | null;
  /** 保存できなかった候補（画面に 1 件ずつ出す。［もう一度］ で送るもの） */
  readonly failedItems: readonly AnyCandidate[];
  /** 保存できなかった理由（候補の ID → 理由。行の 2 行目の末尾に出す。#392 のデザインレビュー 3。無い ID は出さない） */
  readonly failedReasons?: Readonly<Record<string, SaveFailure>>;
}

/** 直前の分ける・入れる（足のシートの知らせと ［元に戻す］。#377 のデザインレビュー 4） */
export interface LastPositionEdit {
  readonly kind: 'split' | 'merge';
  /** 操作したポジション（元の側の ID。分けても入れても残る） */
  readonly position: string;
  /** 分けた・入れた足の本数 */
  readonly legs: number;
  /**
   * 分けたら記録済みになって一覧から外れた側（C134）。rest = 残りの足（足のシートは分けた側 = position を見せる）・
   * piece = 分けた足
   */
  readonly recorded?: 'rest' | 'piece';
  /** recorded が rest のとき、分ける前のポジション（［元に戻す］ で戻る先） */
  readonly origin?: string;
}

export interface ImportState {
  readonly phase: ImportPhase;
  readonly instruments: readonly InstrumentRecord[];
  readonly accounts: readonly AccountRecord[];
  readonly accountId: string;
  readonly zone: TzId;
  /** 選んだファイルの数（30 を超えた分も数える） */
  readonly files: number;
  readonly unread: readonly UnreadGroup[];
  readonly model: ImportModel | null;
  /** 取り込まないに切り替えた候補の ID */
  readonly excluded: ReadonlySet<string>;
  /** 記録済みの取引を読んでいる */
  readonly checking: boolean;
  readonly saving?: { readonly done: number; readonly total: number };
  readonly saved?: ImportSaved;
  /** 直前の分ける・入れる（取り消せる間だけ。時間帯を替える・選び直す・シートを閉じると無し） */
  readonly lastEdit?: LastPositionEdit;
  /**
   * パスワードを聞いている間（password の段だけ。#391）。files = パスワード付きの PDF の数・wrong = 前に入れたパスワードで
   * 1 つも開かなかった（開き直している間は false = 次の誤りを読み上げ直す）・busy = 開き直している・names = その PDF の
   * ファイルの名前（選んだ順）。パスワードそのものは持たない
   */
  readonly password?: {
    readonly files: number;
    readonly names: readonly string[];
    readonly wrong: boolean;
    readonly busy: boolean;
  };
  /**
   * 確認の段で、パスワードを入れずに進んだ・開かなかった PDF をもう一度聞けるときの数（［パスワードを入れる］。#391 の
   * デザインレビュー 1）。無ければ鍵ごと無い
   */
  readonly askAgain?: number;
  /**
   * 聞き直して開けた PDF を足して組み直したときに、保てなかった取り込まないの印・まとめ方の直しの数（どちらかが 1 以上のとき
   * だけ。確認の画面の知らせの 1 行。#391 の再レビュー R1）
   */
  readonly restored?: { readonly excluded: number; readonly edits: number };
  /** 追加する銘柄に打った乗数・価格の通貨（仮の銘柄の ID → 打った文字。#390。選び直すと空） */
  readonly additionTexts: Readonly<Record<string, AdditionText>>;
  /** 決まった文言の失敗（応答の本文・例外の文字を持たない） */
  readonly error: string | null;
  readonly errorKind?: FailureKind;
}

export interface ImportController {
  getState(): ImportState;
  subscribe(fn: (s: ImportState) => void): () => void;
  load(): Promise<void>;
  /** 選んだ CSV を読む（読み終えるまで待つ） */
  pick(files: readonly PickedFile[]): Promise<void>;
  /** パスワード付きの PDF をこのパスワードで開いて読む（password の段だけ。読み終えるまで待つ。#391） */
  submitPassword(password: string): Promise<void>;
  /** パスワードを入れずに進む（パスワード付きの PDF は読まない。password の段だけ） */
  skipPassword(): Promise<void>;
  /** 確認の段から、読まなかったパスワード付きの PDF のパスワードをもう一度聞く（askAgain がある間だけ） */
  askPassword(): void;
  /** 読むのをやめて選ぶ前に戻る（書きかけの stop。password の段でも） */
  cancelRead(): void;
  setZone(id: TzId): Promise<void>;
  setAccount(id: string): void;
  toggle(id: string): void;
  /** 取り込む取引をすべて選ぶ（true）・すべて解除する（false） */
  setAll(on: boolean): void;
  /** オプションのポジションの足（押した 1 本だけ）を別のポジションにする（#377 の R7） */
  split(position: string, leg: string): void;
  /** 同じ銘柄の次のポジションの足をこのポジションに入れる（#377 の R7） */
  merge(position: string): void;
  /** 直前の分ける・入れるを取り消す（lastEdit がある間だけ） */
  undoEdit(): void;
  /** 直前の操作の知らせを閉じる（足のシートを閉じた） */
  dismissEdit(): void;
  /** 追加する銘柄の乗数・価格の通貨を打つ（確認の段だけ。#390） */
  setAddition(id: string, field: keyof AdditionText, text: string): void;
  /** ［取り込む］ と ［もう一度］（できなかった取引だけを送る） */
  submit(): Promise<void>;
  /** 書きかけがあるか（読み取りの後から保存の前まで） */
  hasInput(): boolean;
  /** 保存できた取引（テスト・書きかけの判断に使う） */
  savedTrades(): readonly StoredTrade[];
  dispose(): void;
}

const EMPTY: ImportState = {
  phase: 'loading',
  instruments: [],
  accounts: [],
  accountId: '',
  zone: 'jst',
  files: 0,
  unread: [],
  model: null,
  excluded: new Set(),
  checking: false,
  additionTexts: {},
  error: null,
};

/** 候補の約定の中身（銘柄を足した後の組み直しで変わっていないか） */
const factsKey = (c: AnyCandidate): string =>
  JSON.stringify([c.body.entries, c.body.exit, c.body.legs ?? null]);

/** 分けた結果: 記録済みになって一覧から外れた側があれば、残った側を足のシートに見せる（C134） */
function splitResult(model: ImportModel, position: string, splitId: string): LastPositionEdit {
  const has = (id: string) => model.positions.some((c) => c.id === id);
  if (!has(position) && has(splitId))
    return { kind: 'split', position: splitId, legs: 1, recorded: 'rest', origin: position };
  return {
    kind: 'split',
    position,
    legs: 1,
    ...(has(splitId) ? {} : { recorded: 'piece' as const }),
  };
}

export function createImportController(deps: {
  readonly api: ApiFn;
  readonly zoneMemory?: ZoneMemory;
  readonly timeoutMs?: number;
  /** この回で保存できた取引（チャートを裏で作る列へ積む。#439）。結果を待たない。0 件でも呼ぶ（前の取り込みの件数を出し続けない）。
   *  retry = 同じ取り込みの ［もう一度］ */
  readonly onSaved?: (trades: readonly StoredTrade[], retry: boolean) => void;
  /** ファイル 1 つを読む（既定 = fill-csv.ts の readFillFile。テストが行を直に渡すときだけ差し替える） */
  readonly read?: (file: PickedFile) => Promise<FileRead>;
}): ImportController {
  const request = createRequest(deps.api, deps.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const readFile = deps.read ?? readFillFile;
  const listeners = new Set<(s: ImportState) => void>();
  let state: ImportState = { ...EMPTY, zone: deps.zoneMemory?.read() ?? 'jst' };
  let disposed = false;
  /** 読めたファイルの行（記憶の中だけ） */
  let reads: FillImageRead[] = [];
  /** 読めたファイルの数（reads は読めなかったファイルの空の枠も持つ） */
  let readCount = 0;
  /** 保存済みの取引（記録済みの見分けの入力。読んだ範囲の分と、この取り込みで保存した分） */
  let saved: StoredTrade[] = [];
  let savedHere: StoredTrade[] = [];
  /** 読んだ保存済みの範囲（覆っていなければ読み直す） */
  let covered: { min: number; max: number } | null = null;
  /** 保存に失敗した候補（［もう一度］ で送る） */
  let failedCands: AnyCandidate[] = [];
  /** オプションのポジションのまとめ方を直す操作（時間帯を替える・選び直すと空） */
  let edits: PositionEdit[] = [];
  /** lastEdit が指す操作の後の edits の長さ（取り消すのはこの長さのときだけ = 間に別の操作・組み直しがあれば戻さない） */
  let lastEditAt = -1;
  /** 最初の ［取り込む］ で送る直前の保存済みの取引（［もう一度］ で届いていた作成を見分ける。多重集合。N1） */
  let baseAtSave: StoredTrade[] = [];
  /** 足した銘柄（仮の銘柄の ID → 本当の ID）。確かめた画面と同じ形・乗数・価格の通貨で足せたオプションの銘柄だけ（C134） */
  let addedIds = new Map<string, string>();
  /** 「一部記録済み」で最初から外した候補（重なりが無くなれば選んだ状態に戻す）と、外すかを 1 度決めた候補（C134） */
  let autoOff = new Set<string>();
  let overlapSeen = new Set<string>();
  let readGen = 0;
  /**
   * password の段で待っている読み（1 周目の結果）。results = ファイルの順の読めた行（null = 読めない・鍵が要る）・reasons =
   * 読めなかった理由・locked = 鍵の要る PDF（何番目かと開き直す口）。段を出たら null（バイト列を閉包に残さない）
   */
  let pending: Pending | null = null;
  /**
   * 確認の段で聞き直せる読み（パスワードを入れずに進んだ・開かなかった PDF が残った回の結果。#391 のデザインレビュー 1）。
   * 開き直す口（PDF のバイト列）は持つが、パスワードは持たない。選び直す・やめる・保存する・dispose で null
   */
  let again: Pending | null = null;
  /** password の段の操作の世代（読まない・やめるで、開き直しの途中の結果を捨てる） */
  let passwordGen = 0;

  const set = (patch: Partial<ImportState>) => {
    state = { ...state, ...patch };
    if (disposed) return;
    for (const fn of listeners) fn(state);
  };

  /** 直前の操作の知らせを外す（state から鍵ごと。set は呼ぶ側） */
  const dropLastEdit = () => {
    lastEditAt = -1;
    if (state.lastEdit === undefined) return;
    const { lastEdit: _l, ...rest } = state;
    state = rest as ImportState;
  };

  const rebuild = (): ImportModel =>
    buildImport({
      images: reads,
      zone: state.zone,
      instruments: state.instruments,
      accounts: state.accounts,
      accountId: state.accountId,
      saved,
      edits,
      additionValues: additionValuesOf(state.additionTexts),
    });

  /** 組み直した後に、取り込まないの印を残る候補の分だけ保つ */
  const pruneExcluded = (model: ImportModel): ReadonlySet<string> => {
    const ids = new Set(importList(model).map((c) => c.id));
    return new Set([...state.excluded].filter((id) => ids.has(id)));
  };

  /**
   * 足の一部だけが記録済みのポジションと、別の口座に記録済みの候補（#456）を、最初の 1 回だけ「取り込まない」にする（C134）。本人が選び直した印は保ち、分けて重なりが
   * 無くなったら選んだ状態に戻す
   */
  const withOverlap = (model: ImportModel, base: ReadonlySet<string>): ReadonlySet<string> => {
    const out = new Set(base);
    // 組み直して無くなった候補は決め直す（分けて記録済みになった候補が ［元に戻す］ で戻ったら、また外す）
    const list = importList(model);
    const ids = new Set(list.map((c) => c.id));
    for (const id of [...overlapSeen]) {
      if (ids.has(id)) continue;
      overlapSeen.delete(id);
      if (autoOff.delete(id)) out.delete(id);
    }
    for (const c of list) {
      if (heldBackOf(c) !== null) {
        if (overlapSeen.has(c.id)) continue;
        overlapSeen.add(c.id);
        if (out.has(c.id)) continue;
        autoOff.add(c.id);
        out.add(c.id);
      } else {
        overlapSeen.delete(c.id);
        if (autoOff.delete(c.id)) out.delete(c.id);
      }
    }
    return out;
  };
  const resetOverlap = () => {
    autoOff = new Set();
    overlapSeen = new Set();
  };

  /** 組んだ取引の範囲の保存済みの取引を読む（覆っていれば読まない。force = 必ず読み直す） */
  const loadSaved = async (model: ImportModel, force: boolean): Promise<boolean> => {
    const span = model.exitSpan;
    if (span === null) return true;
    if (!force && covered !== null && covered.min <= span.min && covered.max >= span.max)
      return true;
    set({ checking: true });
    try {
      const items: StoredTrade[] = [];
      for (const r of savedRangesOf(span)) {
        const page = await getJson<{ items: StoredTrade[] }>(await request(tradesPath(r)), 200);
        if (!Array.isArray(page.items)) throw new Failed('other');
        items.push(...page.items);
      }
      // この取り込みで保存した取引は、読んだ範囲に入っていれば 1 件として数える（ID で重ねない = 記録済みの件数を保つ）
      const ids = new Set(items.map((t) => t.id));
      saved = [...items, ...savedHere.filter((t) => !ids.has(t.id))];
      covered = { min: span.min, max: span.max };
      set({ checking: false });
      return true;
    } catch (e) {
      const kind = kindOf(e);
      set({
        checking: false,
        error: kind === 'auth' ? AUTH_EXPIRED : IMPORT_CHECK_FAILED,
        errorKind: kind,
      });
      return false;
    }
  };

  /** 組み直して、範囲を覆うまで保存済みを読む */
  const refresh = async (force = false) => {
    let model = rebuild();
    set({ model, excluded: withOverlap(model, state.excluded) });
    const ok = await loadSaved(model, force);
    if (!ok) return false;
    model = rebuild();
    set({ model, excluded: withOverlap(model, state.excluded), error: null });
    return true;
  };

  const groupUnread = (
    byFile: (FileReadFailure | null)[],
    names: readonly string[],
  ): UnreadGroup[] => {
    const order: FileReadFailure[] = [];
    const map = new Map<FileReadFailure, { files: number[]; names: string[] }>();
    byFile.forEach((r, i) => {
      if (r === null) return;
      if (!map.has(r)) {
        map.set(r, { files: [], names: [] });
        order.push(r);
      }
      map.get(r)?.files.push(i + 1);
      map.get(r)?.names.push(names[i] ?? '');
    });
    return order.map((reason) => ({
      reason,
      files: map.get(reason)?.files ?? [],
      names: map.get(reason)?.names ?? [],
    }));
  };

  /** 状態から password・askAgain の鍵を外す（set は呼ぶ側） */
  const dropPasswordKeys = () => {
    const { password: _p, askAgain: _a, ...rest } = state;
    state = rest as ImportState;
  };

  /**
   * 読み終えた（1 周目・パスワードの後）: 行を持ち、確認へ進んで記録済みを読む。開かなかった PDF が残れば聞き直せる読みに
   * 残す。行はファイルの順のまま持ち、読めなかったファイルは空の行の枠にする（候補の ID = ファイルの番号 + 行の番号が、後から
   * 聞き直して開けた PDF でずれない）。keep = 確認の段からの聞き直し: 取り込まないの印とまとめ方の直しを保ち、保てなかった
   * ものがあれば数を知らせる（#391 の再レビュー R1）
   */
  const finishRead = async (
    results: readonly (FillImageRead | null)[],
    reasons: readonly (FileReadFailure | null)[],
    names: readonly string[],
    locked: Pending['locked'],
    keep = false,
  ) => {
    pending = null;
    const before = keep
      ? {
          // 自動で外した印は本人の選択ではないので、保てなかった数に入れない
          excluded: new Set([...state.excluded].filter((id) => !autoOff.has(id))),
          marks: state.excluded,
          positions: new Set((state.model?.positions ?? []).map((c) => c.id)),
        }
      : null;
    const left = locked.filter(
      (l) => reasons[l.index] === 'pdfNoPassword' || reasons[l.index] === 'pdfWrongPassword',
    );
    again =
      left.length > 0
        ? { names, results: [...results], reasons: [...reasons], locked: left }
        : null;
    reads = results.map((r) => r ?? EMPTY_READ);
    readCount = results.filter((r) => r !== null).length;
    if (!keep) {
      edits = [];
      resetOverlap();
    }
    dropLastEdit();
    dropPasswordKeys();
    dropRestored();
    set({
      phase: 'confirm',
      unread: groupUnread([...reasons], names),
      excluded: before ? before.marks : new Set(),
      ...(again ? { askAgain: again.locked.length } : {}),
    });
    await refresh(true);
    if (before === null || state.model === null) return;
    // 組み直した後に残らない印・直しを数える（同じ取引番号の行が前のファイルと開けた PDF の両方にあって、代表の行が替わった
    // ときなど）。残る印はそのまま
    const model = state.model;
    const excluded = pruneExcluded(model);
    const lostExcluded = [...before.excluded].filter((id) => !excluded.has(id)).length;
    const ids = new Set(model.positions.map((c) => c.id));
    const lostEdits = edits.filter(
      (e) => before.positions.has(e.position) && !ids.has(e.position),
    ).length;
    set({
      excluded,
      ...(lostExcluded > 0 || lostEdits > 0
        ? { restored: { excluded: lostExcluded, edits: lostEdits } }
        : {}),
    });
  };

  /** 状態から restored の鍵を外す（set は呼ぶ側） */
  function dropRestored() {
    if (state.restored === undefined) return;
    const { restored: _r, ...rest } = state;
    state = rest as ImportState;
  }

  /** password の段を開く（1 周目・聞き直し） */
  const openPassword = (p: Pending) => {
    pending = p;
    passwordGen++;
    set({
      phase: 'password',
      password: {
        files: p.locked.length,
        names: p.locked.map((l) => p.names[l.index] ?? ''),
        wrong: false,
        busy: false,
      },
    });
  };

  return {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      fn(state);
      return () => {
        listeners.delete(fn);
      };
    },

    async load() {
      set({ phase: 'loading', error: null });
      try {
        const [t, i, a] = await Promise.all([
          request(tradesPath({ order: 'created', limit: 1 })).then((r) =>
            getJson<{ items: StoredTrade[] }>(r, 200),
          ),
          request('/api/instruments').then((r) => getJson<{ items: InstrumentRecord[] }>(r, 200)),
          request('/api/accounts').then((r) => getJson<{ items: AccountRecord[] }>(r, 200)),
        ]);
        if (!Array.isArray(t.items) || !Array.isArray(i.items) || !Array.isArray(a.items)) {
          throw new Failed('other');
        }
        const accounts = sortAccounts(a.items);
        set({
          phase: 'pick',
          instruments: i.items,
          accounts,
          accountId: defaultAccountId(t.items, accounts),
          error: null,
        });
      } catch (e) {
        const kind = kindOf(e);
        set({
          phase: 'loadFailed',
          error: kind === 'auth' ? AUTH_EXPIRED : IMPORT_LOAD_FAILED,
          errorKind: kind,
        });
      }
    },

    async pick(files) {
      if (state.phase !== 'pick' && state.phase !== 'confirm') return;
      const my = ++readGen;
      const taken = files.slice(0, FILL_IMPORT_MAX);
      const reasons: (FileReadFailure | null)[] = files.map((_, i) =>
        i < FILL_IMPORT_MAX ? null : 'overCap',
      );
      reads = [];
      readCount = 0;
      dropRestored();
      saved = [];
      covered = null;
      failedCands = [];
      edits = [];
      again = null;
      dropLastEdit();
      dropPasswordKeys();
      baseAtSave = [];
      addedIds = new Map();
      resetOverlap();
      set({
        phase: 'reading',
        files: files.length,
        unread: [],
        model: null,
        excluded: new Set(),
        additionTexts: {},
        error: null,
      });
      // 画面の中で 1 つずつ読む（送らない）。読めないファイルは理由を残し、ほかは取り込める
      const results: (FillImageRead | null)[] = [];
      const locked: { index: number; unlock: LockedRead['unlock'] }[] = [];
      for (const [i, file] of taken.entries()) {
        let out: FileRead;
        try {
          out = await readFile(file);
        } catch {
          out = { kind: 'failed', reason: 'unreadable' };
        }
        if (my !== readGen || disposed) return;
        if (out.kind === 'failed') {
          reasons[i] = out.reason;
          results.push(null);
        } else if (out.kind === 'locked') {
          // パスワード付きの PDF（#391）: 全部を読んだ後に 1 回だけパスワードを聞く
          locked.push({ index: i, unlock: out.unlock });
          results.push(null);
        } else results.push({ rows: out.rows });
      }
      const names = files.map((f) => f.name);
      if (locked.length > 0) {
        openPassword({ names, results, reasons, locked, again: false });
        return;
      }
      await finishRead(results, reasons, names, []);
    },

    async submitPassword(password) {
      const p = pending;
      if (state.phase !== 'password' || p === null || state.password?.busy) return;
      const my = ++passwordGen;
      const shown = state.password;
      if (shown === undefined) return;
      // 開き直している間は誤りの 1 行を外す（次も違えば alert を作り直して読み上げ直す。レビュー N3）
      set({ password: { ...shown, wrong: false, busy: true } });
      const opened: { index: number; out: FileRead | 'wrong' }[] = [];
      for (const l of p.locked) {
        let out: FileRead | 'wrong';
        try {
          out = await l.unlock(password);
        } catch {
          out = { kind: 'failed', reason: 'unreadable' };
        }
        if (my !== passwordGen || p !== pending || disposed) return;
        opened.push({ index: l.index, out });
      }
      // 1 つも開かなければ聞き直す（R2）
      if (opened.every((o) => o.out === 'wrong')) {
        set({ password: { ...shown, wrong: true, busy: false } });
        return;
      }
      const results = [...p.results];
      const reasons = [...p.reasons];
      for (const { index, out } of opened) {
        if (out === 'wrong' || out.kind === 'locked') reasons[index] = 'pdfWrongPassword';
        else if (out.kind === 'failed') reasons[index] = out.reason;
        else {
          results[index] = { rows: out.rows };
          // 聞き直しで開いた PDF は前の理由（パスワードを入れていない・違う）を外す
          reasons[index] = null;
        }
      }
      await finishRead(results, reasons, p.names, p.locked, p.again === true);
    },

    async skipPassword() {
      const p = pending;
      if (state.phase !== 'password' || p === null) return;
      passwordGen++;
      if (p.again) {
        // 聞き直しで読まない: 確認の段へそのまま戻る（行も理由も前のまま。聞き直せる読みも残す）
        pending = null;
        again = p;
        dropPasswordKeys();
        set({ phase: 'confirm', askAgain: p.locked.length });
        return;
      }
      const reasons = [...p.reasons];
      for (const l of p.locked) reasons[l.index] = 'pdfNoPassword';
      await finishRead(p.results, reasons, p.names, p.locked);
    },

    askPassword() {
      const a = again;
      if (state.phase !== 'confirm' || a === null || state.checking) return;
      again = null;
      dropPasswordKeys();
      dropRestored();
      openPassword({ ...a, again: true });
    },

    cancelRead() {
      if (state.phase !== 'reading' && state.phase !== 'password') return;
      readGen++;
      passwordGen++;
      pending = null;
      again = null;
      reads = [];
      readCount = 0;
      dropRestored();
      dropPasswordKeys();
      set({ phase: 'pick', files: 0, unread: [], model: null });
    },

    async setZone(id) {
      if (state.zone === id) return;
      deps.zoneMemory?.write(id);
      // 時間帯を替えて組み直すと、まとめ方を直した操作は元に戻る（R7）
      edits = [];
      dropLastEdit();
      set({ zone: id });
      if (state.phase === 'confirm') {
        await refresh(false);
        if (state.model) set({ excluded: pruneExcluded(state.model) });
      }
    },

    setAccount(id) {
      if (state.accountId === id || !state.accounts.some((a) => a.id === id)) return;
      set({ accountId: id });
      if (state.phase !== 'confirm') return;
      const model = rebuild();
      set({ model, excluded: withOverlap(model, state.excluded) });
    },

    toggle(id) {
      if (state.phase !== 'confirm') return;
      const next = new Set(state.excluded);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      autoOff.delete(id);
      set({ excluded: next });
    },

    setAll(on) {
      if (state.phase !== 'confirm') return;
      autoOff = new Set();
      set({
        // 乗数待ちの候補には印を付けない（押せない行なので、乗数を入れた後は選んだ状態で数に入る。#390 のレビュー F4）
        excluded: on
          ? new Set()
          : new Set(
              importList(state.model)
                .filter((c) => !isAwaiting(c))
                .map((c) => c.id),
            ),
      });
    },

    split(position, leg) {
      if (state.phase !== 'confirm' || state.checking) return;
      const p = state.model?.positions.find((c) => c.id === position);
      if (!p?.view.canSplit || !p.view.legs.some((l) => l.key === leg)) return;
      edits = [...edits, { kind: 'split', position, leg }];
      lastEditAt = edits.length;
      const model = rebuild();
      // 取り込まないにした行を分けたら、分けた側も取り込まないのまま（外したはずの足を保存しない）
      const excluded = new Set(pruneExcluded(model));
      const splitId = `${position}~${leg}`;
      if (
        state.excluded.has(position) &&
        !autoOff.has(position) &&
        model.positions.some((c) => c.id === splitId)
      )
        excluded.add(splitId);
      set({
        model,
        excluded: withOverlap(model, excluded),
        lastEdit: splitResult(model, position, splitId),
      });
    },

    merge(position) {
      if (state.phase !== 'confirm' || state.checking) return;
      const p = state.model?.positions.find((c) => c.id === position);
      if (!p?.view.next || p.view.next.tooMany) return;
      edits = [...edits, { kind: 'merge', position }];
      lastEditAt = edits.length;
      const model = rebuild();
      set({
        model,
        excluded: withOverlap(model, pruneExcluded(model)),
        lastEdit: { kind: 'merge', position, legs: p.view.next.legs },
      });
    },

    undoEdit() {
      if (state.phase !== 'confirm' || state.checking || state.lastEdit === undefined) return;
      if (edits.length !== lastEditAt) return;
      edits = edits.slice(0, -1);
      dropLastEdit();
      const model = rebuild();
      set({ model, excluded: withOverlap(model, pruneExcluded(model)) });
    },

    dismissEdit() {
      if (state.lastEdit === undefined) return;
      dropLastEdit();
      set({});
    },

    setAddition(id, field, text) {
      if (state.phase !== 'confirm') return;
      if (!state.model?.additions.some((a) => a.id === id)) return;
      const prev = textOf(state.additionTexts, id);
      if (prev[field] === text) return;
      const before = additionValuesOf(state.additionTexts);
      const additionTexts = { ...state.additionTexts, [id]: { ...prev, [field]: text } };
      set({ additionTexts });
      // 値が変わったときだけ組み直す（打った文字が同じ数なら組み直さない）。乗数待ちが入れば候補の数が変わる
      // （書き方の違う名前が別の銘柄に分かれて、ポジションの中身も変わり得る = 一部記録済みの印も決め直す。C134）
      if (!sameValues(before, additionValuesOf(additionTexts))) {
        const model = rebuild();
        set({ model, excluded: withOverlap(model, state.excluded) });
      }
    },

    async submit() {
      if (state.phase !== 'confirm' && state.phase !== 'saved') return;
      const retry = state.phase === 'saved';
      if (state.checking) return;
      const asked: AnyCandidate[] = retry
        ? failedCands
        : selectedCandidates(state.model, state.excluded);
      if (asked.length === 0) return;
      if (!retry) {
        // 保存に進んだら聞き直しは終わり（PDF のバイト列を閉包に残さない）
        again = null;
        dropPasswordKeys();
        dropRestored();
      }
      const prevSaved = state.saved;
      const before = saved;
      // 組んだときの保存済み（最初の ［取り込む］ で、その後にほかの画面で保存された分を見分ける）
      const total = asked.length;
      set({ phase: 'saving', saving: { done: 0, total }, error: null });
      // 送る候補が使う銘柄を取引より先に 1 つずつ足す（#390 の R5。409 は一覧を取り直して名前で当てる）
      const instFail = new Map<string, SaveFailure>();
      let authStop = false;
      const accountCurrency = importAccountCurrency(state.accounts, state.accountId);
      for (const a of state.model?.additions ?? []) {
        if (!asked.some((c) => c.instrumentId === a.id)) continue;
        if (authStop) {
          instFail.set(a.id, 'stopped');
          continue;
        }
        const reading = readAddition(a, textOf(state.additionTexts, a.id), accountCurrency);
        if (!reading.ready) {
          instFail.set(a.id, 'instrument');
          continue;
        }
        const { name: _n, ...create } = additionBody(a, reading);
        try {
          const out = await resolveInstrument(
            request,
            a.name,
            undefined,
            state.instruments,
            create,
          );
          if (disposed) return;
          if (out.instruments !== state.instruments) set({ instruments: out.instruments });
          const real = out.instruments.find((i) => i.id === out.id);
          if (
            real?.productForm === 'option' &&
            real.multiplier === reading.multiplier &&
            real.priceCurrency === reading.priceCurrency
          )
            addedIds.set(a.id, real.id);
        } catch (e) {
          if (disposed) return;
          if (kindOf(e) === 'auth') {
            authStop = true;
            instFail.set(a.id, 'auth');
          } else instFail.set(a.id, 'instrument');
        }
      }
      // 送る前に記録済みを読み直す（届いたか分からない作成を 2 件にしない）。足した銘柄の一覧で組み直す
      const recordedOf = () => state.model?.skipped.find((x) => x.kind === 'recorded')?.count ?? 0;
      const recordedBefore = recordedOf();
      const ok = authStop ? true : await refresh(true);
      if (!ok) {
        set({ phase: retry ? 'saved' : 'confirm' });
        return;
      }
      // 仮の銘柄の候補を組み直した候補に当て直す（候補の ID は変わらない）。足せなかった銘柄の候補は送らない。組み直して消えた
      // 候補は、記録済みの件数が増えた分だけを記録済み（409 の先の銘柄にすでにあった）とし、残り（409 の先が形の違う銘柄・刻みの
      // 違いで取引の欄の誤りなど）は「銘柄を追加できませんでした」（#390 のレビュー F1）
      const byId = new Map(importList(state.model).map((c) => [c.id, c]));
      const wanted: AnyCandidate[] = [];
      const failed: AnyCandidate[] = [];
      const reasons: Record<string, SaveFailure> = {};
      // 増えた記録済みのうち、一覧の銘柄の候補（仮の ID でない）が消えた分はほかの画面での保存（下の extra が扱う）
      const plainGone = asked.filter((c) => !isPendingId(c.instrumentId) && !byId.has(c.id)).length;
      let recordable = authStop ? 0 : Math.max(0, recordedOf() - recordedBefore - plainGone);
      let vanished = 0;
      const ledger = recordedCounts(saved, state.instruments);
      for (const c of asked) {
        if (authStop) {
          failed.push(c);
          reasons[c.id] = instFail.get(c.instrumentId) === 'auth' ? 'auth' : 'stopped';
          continue;
        }
        if (!isPendingId(c.instrumentId)) {
          wanted.push(c);
          continue;
        }
        const f = instFail.get(c.instrumentId);
        const now = byId.get(c.id);
        if (f !== undefined) {
          failed.push(c);
          reasons[c.id] = f;
          continue;
        }
        if (now !== undefined && !isPendingId(now.instrumentId) && factsKey(now) === factsKey(c)) {
          wanted.push(now);
          continue;
        }
        if (now === undefined && recordable > 0) {
          recordable--;
          vanished++;
          continue;
        }
        // 足した銘柄に、選んでいない別の書き方の足も当たって組み方が変わった（C134）: 確かめた画面の中身のまま、足した銘柄で送る。
        // 確かめた後に同じ足が保存されていた・足した銘柄が画面と違うなら保存しない
        const real = addedIds.get(c.instrumentId);
        if (real !== undefined && c.body.legs !== undefined) {
          const confirmed = {
            ...c,
            instrumentId: real,
            body: { ...c.body, instrumentId: real },
          } as AnyCandidate;
          const hit = findRecorded(ledger, confirmed.body as KeyRecord, state.instruments);
          if (hit.state === 'none') {
            wanted.push(confirmed);
            continue;
          }
        }
        // 409 の先の銘柄が形の違う銘柄で当たらなかったときは「銘柄を追加できませんでした」、中身が変わったときは「変わった」
        failed.push(c);
        reasons[c.id] =
          real !== undefined || (now !== undefined && !isPendingId(now.instrumentId))
            ? 'changed'
            : 'instrument';
      }
      if (!retry) baseAtSave = saved;
      // 台帳の鍵ごとに、あるはずの数（最初 = 組んだときの保存済み、［もう一度］ = 送る直前の保存済み + この取り込みで保存できた分）より
      // 多く保存済みにある分は送らない（多重集合。同じ取引が 2 件あっても欠けず、2 件にもならない）。どれも今の銘柄の一覧で数える
      const count = (ts: readonly StoredTrade[]) => recordedCounts(ts, state.instruments);
      const extra = extraRecorded(
        count(saved),
        ...(retry ? [count(baseAtSave), count(savedHere)] : [count(before)]),
      );
      const targets: AnyCandidate[] = [];
      let skipped = 0;
      for (const c of wanted) {
        const hit = findRecorded(extra, c.body as KeyRecord, state.instruments);
        if (hit.state === 'all') {
          takeRecorded(extra, hit);
          skipped++;
        } else if (hit.state === 'part') {
          // 確かめた後に、足の一部だけがほかの画面で保存された（そのまま送ると同じ足が 2 件になる。C134）
          failed.push(c);
          reasons[c.id] = 'changed';
        } else targets.push(c);
      }
      // 送らなかった分: 最初は「記録済み」（ほかの画面で保存された）、［もう一度］ は前の要求が届いていた = 保存できた数。
      // 組み直して消えた候補のうち記録済みの件数が増えた分（409 の先の銘柄に記録済み）はどちらも記録済み
      const already = retry ? skipped : 0;
      const recordedNow = (prevSaved?.recorded ?? 0) + (retry ? 0 : skipped) + vanished;
      let progress = skipped + vanished + failed.length;
      set({ saving: { done: progress, total } });
      const run = createBatchRunner();
      let done = already;
      let auth = authStop;
      const fresh: StoredTrade[] = [];
      await Promise.all(
        targets.map(async (c) => {
          // 仮の銘柄の ID の取引は送らない（守り。組み直しで本当の ID に当たっていなければ銘柄を足せていない）
          if (isPendingId(c.instrumentId)) {
            failed.push(c);
            reasons[c.id] = 'instrument';
            return;
          }
          const out = await run.run(
            async () => {
              try {
                const res = await request('/api/trades', {
                  method: 'POST',
                  headers: JSON_HEADERS,
                  body: JSON.stringify(c.body),
                });
                const trade = await getJson<StoredTrade>(res, 201);
                return { ok: true as const, trade };
              } catch (e) {
                return { ok: false as const, kind: kindOf(e) };
              }
            },
            (r) => !r.ok && r.kind === 'auth',
          );
          if (out === STOPPED || !out.ok) {
            if (out !== STOPPED && out.kind === 'auth') auth = true;
            failed.push(c);
            reasons[c.id] = out === STOPPED ? 'stopped' : out.kind;
            return;
          }
          savedHere = [...savedHere, out.trade];
          fresh.push(out.trade);
          saved = [...saved, out.trade];
          done++;
          progress++;
          set({ saving: { done: progress, total } });
        }),
      );
      // 画面を離れていても、保存できた取引のチャートは作る
      deps.onSaved?.(auth ? [] : fresh, retry);
      if (disposed) return;
      failedCands = failed;
      const savedTotal = (prevSaved?.saved ?? 0) + done;
      let nextHref: string | null = prevSaved?.nextHref ?? null;
      if (done > 0) {
        try {
          const q = parseQueue(await getJson<unknown>(await request(QUEUE_PATH), 200));
          const first = q === null ? null : firstOf(q.items, new Set());
          nextHref = first === null ? null : answerHref(first, 0);
        } catch {
          nextHref = null;
        }
      }
      const { saving: _s, ...rest } = state;
      state = rest as ImportState;
      set({
        phase: 'saved',
        model: rebuild(),
        saved: {
          saved: savedTotal,
          failed: failed.length,
          recorded: recordedNow,
          nextHref,
          failedItems: failed,
          failedReasons: reasons,
        },
        ...(auth ? { error: AUTH_EXPIRED, errorKind: 'auth' as const } : { error: null }),
      });
    },

    hasInput: () =>
      state.phase === 'password' ||
      (readCount > 0 && (state.phase === 'confirm' || state.phase === 'reading')),
    savedTrades: () => savedHere,

    dispose() {
      disposed = true;
      readGen++;
      passwordGen++;
      pending = null;
      again = null;
      listeners.clear();
    },
  };
}
