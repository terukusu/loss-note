// 気づきの画面（#86・設計書 9.2・C96）の通信と状態。DOM を持たない。端末の保存先に触れない。
// - 一覧 GET /api/notes（気づきと、結ぶ取引のうち今あるもの）
// - 書く・直すシートの下書き（開いている間だけ）→ POST / PUT。保存できたら一覧に入れ、裏で一覧を読み直す
// - 「今ある取引」= 一覧の応答の trades と、保存・戻しの応答でサーバーが確かめた取引（その後に始めた読み直しが届くまで）。
//   読み直しの前・失敗の後でも、保存したばかりの結び付きを「消えた取引」として外さない（#86 のレビュー S1）
// - 書きかけのまま閉じた（✕・Esc・戻る）下書きは画面にいる間は覚え、「書きかけの気づきがあります ［続きを書く］ ［破棄］」で戻せる
//   （確認を挟まない。記録・編集の書きかけと同じく、閉じても失わない。#86 のレビュー S4）
// - 消す: DELETE をすぐ送り、消えた位置に「気づきを削除しました ［元に戻す］」（画面にいる間・最後の 1 件）。［元に戻す］ は同じ本文で
//   POST（ID と作った時刻は新しくなる）。その間に結んだ取引が消えて 404 なら、取引を 1 件ずつ読んで今ある取引だけで 1 回だけ送り直す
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
      /** 書きかけのまま閉じた下書き（画面にいる間だけ） */
      readonly stashed: NoteSheet | null;
      readonly removed: RemovedNote | null;
      /** ［元に戻す］ で戻った気づき（画面がそのカードへフォーカスを移す） */
      readonly restoredId: string | null;
    };

export interface NotesController {
  getState(): NotesState;
  subscribe(fn: (s: NotesState) => void): () => void;
  load(): Promise<void>;
  /** 新しく書く（結ぶ取引を先に入れられる）。新しい書きかけを覚えていればそれを開く */
  openNew(tradeIds?: readonly string[]): void;
  /** 直す。同じ気づきの書きかけを覚えていればそれを開く */
  openEdit(id: string): void;
  edit(patch: { readonly date?: string; readonly text?: string }): void;
  toggleTrade(id: string): void;
  /** シートを閉じる（保存中でも閉じる。書きかけなら覚える。届いた応答は一覧に反映する） */
  close(): void;
  /** 覚えた書きかけを開く */
  resume(): void;
  /** 覚えた書きかけを捨てる */
  discard(): void;
  save(): Promise<boolean>;
  remove(): Promise<boolean>;
  undo(): Promise<boolean>;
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
  /** サーバーが保存・戻しで確かめた取引の ID → 確かめた時点の読みの番号（それより後に始めた読み直しが届いたら外す） */
  const confirmed = new Map<string, number>();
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
  /** 今ある取引: 一覧の trades + サーバーが確かめたばかりの取引 */
  const existing = (): ReadonlySet<string> =>
    new Set([...(ready()?.trades.map((t) => t.id) ?? []), ...confirmed.keys()]);
  const confirm = (ids: readonly string[]) => {
    for (const id of ids) confirmed.set(id, loadGen);
  };

  async function fetchList(): Promise<void> {
    const my = ++loadGen;
    const res = await request(NOTES_PATH);
    if (res.status !== 200) throw new Failed('other');
    const list = parseNoteList(await res.json().catch(() => null));
    if (!list) throw new Failed('other');
    if (my !== loadGen) return;
    // この読みより前に確かめた取引は、この読みの trades が正（消えていれば無い）
    for (const [id, gen] of confirmed) if (gen < my) confirmed.delete(id);
    const r = ready();
    set({
      phase: 'ready',
      notes: list.notes,
      trades: list.trades,
      truncated: list.truncated,
      sheet: r?.sheet ?? null,
      stashed: r?.stashed ?? null,
      removed: r?.removed ?? null,
      restoredId: r?.restoredId ?? null,
    });
  }

  /** 保存・戻しの後に裏で読み直す（結んだ取引の行を最新にする。失敗しても今の一覧のまま） */
  const refresh = () => {
    fetchList().catch(() => {});
  };

  /** 保存できた気づきを一覧に入れる（同じ ID は置き換え） */
  const upsert = (n: NoteRecord, extra: Partial<Extract<NotesState, { phase: 'ready' }>> = {}) => {
    const r = ready();
    if (!r) return;
    set({ ...r, ...extra, notes: sortNotes([...r.notes.filter((x) => x.id !== n.id), n]) });
  };

  const sheetOf = (id: string | null, draft: NoteDraft, dropped: number): NoteSheet => ({
    id,
    draft,
    initial: draft,
    saving: false,
    attempted: false,
    error: null,
    dropped,
  });

  async function post(body: NoteBody): Promise<NoteRecord | 'notFound'> {
    const res = await request(NOTES_PATH, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    if (res.status === 404) return 'notFound';
    if (res.status !== 201) throw new Failed('other');
    const saved = parseNote(await res.json().catch(() => null));
    if (!saved) throw new Failed('other');
    return saved;
  }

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
      const st = ready()?.stashed;
      if (st && st.id === null) {
        patch({ sheet: st, stashed: null });
        return;
      }
      patch({ sheet: sheetOf(null, newDraft(deps.now(), tradeIds), 0) });
    },
    openEdit(id) {
      const r = ready();
      const st = r?.stashed;
      if (st && st.id === id) {
        patch({ sheet: st, stashed: null });
        return;
      }
      const n = r?.notes.find((x) => x.id === id);
      if (!n) return;
      const draft = editDraft(n, existing());
      patch({ sheet: sheetOf(id, draft, n.tradeIds.length - draft.tradeIds.length) });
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
      const s = ready()?.sheet;
      if (!s) return;
      // 保存中に閉じたら、届いた応答が一覧に入る（書きかけとして覚えない）
      const keep = !s.saving && draftChanged(s.draft, s.initial);
      patch({ sheet: null, ...(keep ? { stashed: { ...s, error: null } } : {}) });
    },
    resume() {
      const st = ready()?.stashed;
      if (st) patch({ sheet: st, stashed: null });
    },
    discard() {
      patch({ stashed: null });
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
        if (res.status === 400) {
          patchSheet({ saving: false, error: NOTES_TEXT.invalid });
          return false;
        }
        if (res.status !== (s.id === null ? 201 : 200)) throw new Failed('other');
        const saved = parseNote(await res.json().catch(() => null));
        if (!saved) throw new Failed('other');
        // サーバーは結ぶ取引があることを書く同じトランザクションで確かめた
        confirm(saved.tradeIds);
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
          // 前の ［元に戻す］ は置き換わる（最後の 1 件だけ戻せる。ADR-0031 の決定 5）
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
          restoredId: null,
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
        let body = rm.body;
        let got = await post(body);
        if (got === 'notFound') {
          // 結んだ取引がその間に消えた: 1 件ずつ今あるかを読み（20 件まで）、今ある取引だけで 1 回だけ送り直す（内容を失わない）
          const alive: string[] = [];
          for (const t of body.tradeIds) {
            const res = await request(`/api/trades/${encodeURIComponent(t)}`);
            if (res.status === 200) alive.push(t);
            else if (res.status !== 404) throw new Failed('other');
          }
          body = { ...body, tradeIds: alive };
          got = await post(body);
          if (got === 'notFound') throw new Failed('other');
        }
        confirm(got.tradeIds);
        upsert(got, { removed: null, restoredId: got.id });
        refresh();
        return true;
      } catch {
        patch({ removed: { ...rm, sending: false, failed: true } });
        return false;
      }
    },
    dispose() {
      disposed = true;
      listeners.clear();
    },
  };
}
