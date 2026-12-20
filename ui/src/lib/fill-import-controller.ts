// 約定の履歴から一括で取り込む画面（/record/import。#364・設計書 7.5・C107）の通信と状態。DOM を持たない。
// 段: loading → pick（CSV を選ぶ）→ reading（CSV を読んでいる間。選ぶ画面のまま）→ confirm（確かめ）→ saving → saved
// - 開いたら銘柄・口座・最後に記録した取引（既定の口座 = 記録する画面と同じ defaultAccountId）を読む
// - 選んだファイルは 30 まで（超えた分は読まずに「1 回に 30 ファイルまで」）。CSV は画面の中で読み（fill-csv.ts の readFillFile）、
//   AI・サーバーへ送らない（#392。AI の読み取りの入口は画面から呼ばない）。読めなかったファイルは理由と何番目か
// - 組み方は純関数（fill-import.ts の buildImport）。読み終えた後と時間帯を替えた後に、組んだ取引の決済の範囲の保存済みの取引を
//   GET /api/trades?exitFrom&exitTo で読み、記録済みを見分ける（覆っていなければ読み直す）
// - 保存は既存の POST /api/trades を 1 件ずつ（同時 2 本）。送る前に記録済みを読み直す（時間切れ・通信の失敗で届いたか
//   分からない作成を 2 件にしない）。保存できた取引は記録済みに足し、できなかった取引は ［もう一度］ で送り直す
// - 保存の後は振り返り待ちの列（GET /api/trades?pending=true）を読み、ホームの行と同じ最初の件（answer-queue.ts の firstOf）
// - CSV の値は記憶の中だけ（端末の保存先・URL・履歴に書かない）。端末に書くのは時間帯の覚え（zoneMemory）だけ（CSV の行は
//   日本時間で時間帯を選ばせないので、時間帯の選択は時刻に時間帯の無い行を渡したときだけ出る）
// - オプションのポジション（#377 の R7）: ［分ける］ split（押した足だけ）・［次のポジションをここに入れる］ merge は直す操作の列（edits）に
//   足して組み直す。保存の前だけの操作で、時間帯を替えて組み直す・選び直すと空に戻る。取り込まないの印は残る候補の分だけ保ち、
//   取り込まないにしたポジションを分けたら分けた側にも付ける。直前の 1 回は ［元に戻す］ undoEdit（列の最後を外す）で戻せる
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
  importList,
  recordedCounts,
  recordedKeyOf,
  savedRangesOf,
} from './fill-import';
import type { PositionEdit } from './fill-import-option';
import type { SaveFailure, UnreadGroup } from './fill-import-view';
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
  /** 読むのをやめて選ぶ前に戻る（書きかけの stop） */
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
  error: null,
};

export function createImportController(deps: {
  readonly api: ApiFn;
  readonly zoneMemory?: ZoneMemory;
  readonly timeoutMs?: number;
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
  /** 最初の ［取り込む］ で送る直前の保存済みの鍵ごとの件数（［もう一度］ で届いていた作成を見分ける。多重集合。N1） */
  let baseAtSave = new Map<string, number>();
  let readGen = 0;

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
    });

  /** 組み直した後に、取り込まないの印を残る候補の分だけ保つ */
  const pruneExcluded = (model: ImportModel): ReadonlySet<string> => {
    const ids = new Set(importList(model).map((c) => c.id));
    return new Set([...state.excluded].filter((id) => ids.has(id)));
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
    set({ model });
    const ok = await loadSaved(model, force);
    if (!ok) return false;
    model = rebuild();
    set({ model, error: null });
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
      saved = [];
      covered = null;
      failedCands = [];
      edits = [];
      dropLastEdit();
      baseAtSave = new Map();
      set({
        phase: 'reading',
        files: files.length,
        unread: [],
        model: null,
        excluded: new Set(),
        error: null,
      });
      // 画面の中で 1 つずつ読む（送らない）。読めないファイルは理由を残し、ほかは取り込める
      const results: (FillImageRead | null)[] = [];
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
          // パスワード付きの PDF（#391）。パスワードを聞く段を画面に足すまでは、読まずに「パスワードを入れていない PDF」
          reasons[i] = 'pdfNoPassword';
          results.push(null);
        } else results.push({ rows: out.rows });
      }
      reads = results.filter((r): r is FillImageRead => r !== null);
      set({
        phase: 'confirm',
        unread: groupUnread(
          reasons,
          files.map((f) => f.name),
        ),
      });
      await refresh(true);
    },

    cancelRead() {
      if (state.phase !== 'reading') return;
      readGen++;
      reads = [];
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
      if (state.phase === 'confirm') set({ model: rebuild() });
    },

    toggle(id) {
      if (state.phase !== 'confirm') return;
      const next = new Set(state.excluded);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      set({ excluded: next });
    },

    setAll(on) {
      if (state.phase !== 'confirm') return;
      set({
        excluded: on ? new Set() : new Set(importList(state.model).map((c) => c.id)),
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
      if (state.excluded.has(position) && model.positions.some((c) => c.id === splitId))
        excluded.add(splitId);
      set({ model, excluded, lastEdit: { kind: 'split', position, legs: 1 } });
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
        excluded: pruneExcluded(model),
        lastEdit: { kind: 'merge', position, legs: p.view.next.legs },
      });
    },

    undoEdit() {
      if (state.phase !== 'confirm' || state.checking || state.lastEdit === undefined) return;
      if (edits.length !== lastEditAt) return;
      edits = edits.slice(0, -1);
      dropLastEdit();
      const model = rebuild();
      set({ model, excluded: pruneExcluded(model) });
    },

    dismissEdit() {
      if (state.lastEdit === undefined) return;
      dropLastEdit();
      set({});
    },

    async submit() {
      if (state.phase !== 'confirm' && state.phase !== 'saved') return;
      const retry = state.phase === 'saved';
      if (state.checking) return;
      const wanted: AnyCandidate[] = retry
        ? failedCands
        : importList(state.model).filter((c) => !state.excluded.has(c.id));
      if (wanted.length === 0) return;
      const prevSaved = state.saved;
      // 組んだときの保存済みの件数（最初の ［取り込む］ で、その後にほかの画面で保存された分を見分ける）
      const before = recordedCounts(saved);
      set({ phase: 'saving', saving: { done: 0, total: wanted.length }, error: null });
      // 送る前に記録済みを読み直す（届いたか分からない作成を 2 件にしない）
      const ok = await refresh(true);
      if (!ok) {
        set({ phase: retry ? 'saved' : 'confirm' });
        return;
      }
      const now = recordedCounts(saved);
      if (!retry) baseAtSave = now;
      // 鍵ごとに、あるはずの件数（最初 = 組んだときの件数、［もう一度］ = 送る直前の件数 + この取り込みで保存できた件数）より
      // 多く保存済みにある分は送らない（多重集合。同じ鍵の取引が 2 件あっても欠けず、2 件にもならない）
      const savedHereCounts = recordedCounts(retry ? savedHere : []);
      const extra = new Map<string, number>();
      for (const [k, n] of now) {
        const expected = retry
          ? (baseAtSave.get(k) ?? 0) + (savedHereCounts.get(k) ?? 0)
          : (before.get(k) ?? 0);
        if (n > expected) extra.set(k, n - expected);
      }
      const targets: AnyCandidate[] = [];
      for (const c of wanted) {
        const k = recordedKeyOf(c.body as Parameters<typeof recordedKeyOf>[0]);
        const left = k === null ? 0 : (extra.get(k) ?? 0);
        if (k !== null && left > 0) extra.set(k, left - 1);
        else targets.push(c);
      }
      // 送らなかった分: 最初は「記録済み」（ほかの画面で保存された）、［もう一度］ は前の要求が届いていた = 保存できた数
      const skipped = wanted.length - targets.length;
      const already = retry ? skipped : 0;
      const recordedNow = (prevSaved?.recorded ?? 0) + (retry ? 0 : skipped);
      set({ saving: { done: skipped, total: wanted.length } });
      const run = createBatchRunner();
      let done = already;
      let progress = skipped;
      let auth = false;
      const failed: AnyCandidate[] = [];
      const reasons: Record<string, SaveFailure> = {};
      await Promise.all(
        targets.map(async (c) => {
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
          saved = [...saved, out.trade];
          done++;
          progress++;
          set({ saving: { done: progress, total: wanted.length } });
        }),
      );
      if (disposed) return;
      failedCands = failed;
      const total = (prevSaved?.saved ?? 0) + done;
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
          saved: total,
          failed: failed.length,
          recorded: recordedNow,
          nextHref,
          failedItems: failed,
          failedReasons: reasons,
        },
        ...(auth ? { error: AUTH_EXPIRED, errorKind: 'auth' as const } : { error: null }),
      });
    },

    hasInput: () => reads.length > 0 && (state.phase === 'confirm' || state.phase === 'reading'),
    savedTrades: () => savedHere,

    dispose() {
      disposed = true;
      readGen++;
      listeners.clear();
    },
  };
}
