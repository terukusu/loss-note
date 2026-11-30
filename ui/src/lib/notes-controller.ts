// 気づきの画面（#86・設計書 9.2・C96）の通信と状態。DOM を持たない。端末の保存先に触れない。
// - 一覧 GET /api/notes（気づきと、結ぶ取引のうち今あるもの）
// - 書く・直すシートの下書き（開いている間だけ）→ POST / PUT。保存できたら一覧に入れ、裏で一覧を読み直す
// - 消す: DELETE をすぐ送り、消えた位置に「気づきを削除しました ［元に戻す］」（画面にいる間）。［元に戻す］ は同じ本文で POST
//   （結んだ取引のうち今あるものだけ。ID は新しくなる）
// - 失敗は種類だけ（応答の本文・例外の文字を持たない）
import type { StoredTrade } from '../../../core/record';
import {
  draftChanged,
  editDraft,
  NOTES_PATH,
  NOTES_TEXT,
  type NoteBody,
  type NoteDraft,
  type NoteRecord,
  newDraft,
  parseNote,
  parseNoteList,
  readNoteDraft,
  sortNotes,
  toggleTrade,
} from './notes';
import {
  type ApiFn,
  AUTH_EXPIRED,
  createRequest,
  Failed,
  type FailureKind,
  JSON_HEADERS,
  kindOf,
} from './request';

export interface NoteSheet {
  /** 直す気づきの ID（新しく書くなら null） */
  readonly id: string | null;
  readonly draft: NoteDraft;
  readonly initial: NoteDraft;
  readonly saving: boolean;
  /** ［保存］ を押した後（足りない欄の誤りを出す） */
  readonly attempted: boolean;
  /** 欄に結べない失敗の文（通信・見つからない） */
  readonly error: string | null;
  /** 開いたときに外した、消えた取引の件数（直すときだけ） */
  readonly dropped: number;
}

export interface RemovedNote {
  /** 消えた位置（一覧の何番目に「削除しました」を出すか） */
  readonly index: number;
  readonly body: NoteBody;
  readonly sending: boolean;
  readonly failed: boolean;
}

export type NotesState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'failed'; readonly errorKind: FailureKind }
  | {
      readonly phase: 'ready';
      readonly notes: readonly NoteRecord[];
      /** 気づきが結ぶ取引のうち今あるもの */
      readonly trades: readonly StoredTrade[];
      readonly truncated: boolean;
      readonly sheet: NoteSheet | null;
      readonly removed: RemovedNote | null;
    };

export interface NotesController {
  getState(): NotesState;
  subscribe(fn: (s: NotesState) => void): () => void;
  load(): Promise<void>;
  /** 新しく書く（結ぶ取引を先に入れられる） */
  openNew(tradeIds?: readonly string[]): void;
  openEdit(id: string): void;
  edit(patch: { readonly date?: string; readonly text?: string }): void;
  toggleTrade(id: string): void;
  /** シートを閉じる（保存中でも閉じる。届いた応答は一覧に反映する） */
  close(): void;
  /** 下書きを最初の値から変えたか */
  dirty(): boolean;
  save(): Promise<boolean>;
  remove(): Promise<boolean>;
  undo(): Promise<boolean>;
  dismissRemoved(): void;
  dispose(): void;
}

const failText = (kind: FailureKind, fallback: string): string =>
  kind === 'auth' ? AUTH_EXPIRED : fallback;

export function createNotesController(deps: {
  readonly api: ApiFn;
  readonly now: () => number;
  readonly timeoutMs?: number;
}): NotesController {
  const request = createRequest(deps.api, deps.timeoutMs);
  const listeners = new Set<(s: NotesState) => void>();
  let state: NotesState = { phase: 'loading' };
  let disposed = false;
  let loadGen = 0;
  const set = (s: NotesState) => {
    if (disposed) return;
    state = s;
    for (const fn of listeners) fn(state);
  };
  const ready = () => (state.phase === 'ready' ? state : null);
  const patch = (p: Partial<Extract<NotesState, { phase: 'ready' }>>) => {
    const r = ready();
    if (r) set({ ...r, ...p });
  };
  const patchSheet = (p: Partial<NoteSheet>) => {
    const r = ready();
    if (r?.sheet) set({ ...r, sheet: { ...r.sheet, ...p } });
  };
  const existing = (): ReadonlySet<string> => new Set(ready()?.trades.map((t) => t.id) ?? []);

  async function fetchList(): Promise<void> {
    const my = ++loadGen;
    const res = await request(NOTES_PATH);
    if (res.status !== 200) throw new Failed('other');
    const list = parseNoteList(await res.json().catch(() => null));
    if (!list) throw new Failed('other');
    if (my !== loadGen) return;
    const r = ready();
    set({
      phase: 'ready',
      notes: list.notes,
      trades: list.trades,
      truncated: list.truncated,
      sheet: r?.sheet ?? null,
      removed: r?.removed ?? null,
    });
  }

  /** 保存・戻しの後に裏で読み直す（結んだ取引の行を最新にする。失敗しても今の一覧のまま） */
  const refresh = () => {
    fetchList().catch(() => {});
  };

  /** 保存できた気づきを一覧に入れる（同じ ID は置き換え） */
  const upsert = (n: NoteRecord) => {
    const r = ready();
    if (!r) return;
    set({ ...r, notes: sortNotes([...r.notes.filter((x) => x.id !== n.id), n]) });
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
      if (state.phase !== 'ready') set({ phase: 'loading' });
      try {
        await fetchList();
      } catch (e) {
        if (state.phase !== 'ready') set({ phase: 'failed', errorKind: kindOf(e) });
      }
    },
    openNew(tradeIds = []) {
      const draft = newDraft(deps.now(), tradeIds);
      patch({
        sheet: {
          id: null,
          draft,
          initial: draft,
          saving: false,
          attempted: false,
          error: null,
          dropped: 0,
        },
      });
    },
    openEdit(id) {
      const n = ready()?.notes.find((x) => x.id === id);
      if (!n) return;
      const draft = editDraft(n, existing());
      patch({
        sheet: {
          id,
          draft,
          initial: draft,
          saving: false,
          attempted: false,
          error: null,
          dropped: n.tradeIds.length - draft.tradeIds.length,
        },
      });
    },
    edit(p) {
      const s = ready()?.sheet;
      if (!s || s.saving) return;
      patchSheet({ draft: { ...s.draft, ...p }, error: null });
    },
    toggleTrade(id) {
      const s = ready()?.sheet;
      if (!s || s.saving) return;
      patchSheet({ draft: toggleTrade(s.draft, id), error: null });
    },
    close() {
      patch({ sheet: null });
    },
    dirty() {
      const s = ready()?.sheet;
      return s ? draftChanged(s.draft, s.initial) : false;
    },
    async save() {
      const s = ready()?.sheet;
      if (!s || s.saving) return false;
      const reading = readNoteDraft(s.draft);
      if (!reading.body) {
        patchSheet({ attempted: true });
        return false;
      }
      patchSheet({ saving: true, attempted: true, error: null });
      try {
        const res = await request(s.id === null ? NOTES_PATH : `${NOTES_PATH}/${s.id}`, {
          method: s.id === null ? 'POST' : 'PUT',
          headers: JSON_HEADERS,
          body: JSON.stringify(reading.body),
        });
        if (res.status === 404) {
          patchSheet({ saving: false, error: NOTES_TEXT.notFound });
          return false;
        }
        if (res.status !== (s.id === null ? 201 : 200)) throw new Failed('other');
        const saved = parseNote(await res.json().catch(() => null));
        if (!saved) throw new Failed('other');
        upsert(saved);
        // 開いているのが今のシートなら閉じる（閉じた後に届いた応答は一覧に入れるだけ）
        const r = ready();
        if (r?.sheet && r.sheet.id === s.id && r.sheet.saving) patch({ sheet: null });
        refresh();
        return true;
      } catch (e) {
        patchSheet({ saving: false, error: failText(kindOf(e), NOTES_TEXT.saveFailed) });
        return false;
      }
    },
    async remove() {
      const r = ready();
      const s = r?.sheet;
      if (!r || !s || s.id === null || s.saving) return false;
      const id = s.id;
      const note = r.notes.find((n) => n.id === id);
      if (!note) return false;
      patchSheet({ saving: true, error: null });
      try {
        const res = await request(`${NOTES_PATH}/${id}`, { method: 'DELETE' });
        if (res.status !== 204 && res.status !== 404) throw new Failed('other');
        const cur = ready();
        if (!cur) return false;
        const index = Math.max(
          0,
          cur.notes.findIndex((n) => n.id === id),
        );
        const alive = existing();
        set({
          ...cur,
          notes: cur.notes.filter((n) => n.id !== id),
          sheet: null,
          removed: {
            index,
            body: {
              date: note.date,
              text: note.text,
              tradeIds: note.tradeIds.filter((t) => alive.has(t)),
            },
            sending: false,
            failed: false,
          },
        });
        return true;
      } catch (e) {
        patchSheet({ saving: false, error: failText(kindOf(e), NOTES_TEXT.removeFailed) });
        return false;
      }
    },
    async undo() {
      const rm = ready()?.removed;
      if (!rm || rm.sending) return false;
      patch({ removed: { ...rm, sending: true, failed: false } });
      try {
        const res = await request(NOTES_PATH, {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify(rm.body),
        });
        if (res.status !== 201) throw new Failed('other');
        const saved = parseNote(await res.json().catch(() => null));
        if (!saved) throw new Failed('other');
        patch({ removed: null });
        upsert(saved);
        refresh();
        return true;
      } catch {
        patch({ removed: { ...rm, sending: false, failed: true } });
        return false;
      }
    },
    dismissRemoved() {
      patch({ removed: null });
    },
    dispose() {
      disposed = true;
      listeners.clear();
    },
  };
}
