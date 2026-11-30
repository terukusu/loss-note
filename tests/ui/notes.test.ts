// 気づき（Issue #86 の AC-4・AC-5・AC-6・E1〜E8・E11）の純関数と画面の形。値はすべて架空
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import {
  charCount,
  draftChanged,
  editDraft,
  missingText,
  NOTE_ERRORS,
  NOTE_MAX_TEXT,
  NOTE_MAX_TRADES,
  type NoteRecord,
  newDraft,
  normalizeText,
  noteCardModel,
  noteDateText,
  parseNoteList,
  pickCountText,
  pickRows,
  readNoteDraft,
  sortNotes,
  todayOf,
  toggleTrade,
} from '../../ui/src/lib/notes';
import type { NotesState } from '../../ui/src/lib/notes-controller';
import { Link } from '../../ui/src/lib/router';
import type { TradesState } from '../../ui/src/lib/trades-controller';
import { ReviewView } from '../../ui/src/pages/Review';
import { ReviewNotesView } from '../../ui/src/pages/ReviewNotes';
import { closedInfoTip } from './helpers/info-tip';
import { INSTRUMENTS, L1, L2, L3 } from './helpers/trade-examples';

const NOW = Date.UTC(2026, 10, 25, 3, 0); // 2026-11-25 12:00 JST

function note(
  id: string,
  date: string,
  createdAt: number,
  over: Partial<NoteRecord> = {},
): NoteRecord {
  return { id, date, text: `気づき ${id}`, tradeIds: [], createdAt, updatedAt: createdAt, ...over };
}

const byIdOf = (ts: readonly StoredTrade[]) => new Map(ts.map((t) => [t.id, t]));

describe('並び（AC-4・E3）', () => {
  it('日付の新しい順 → 作った時刻の新しい順 → ID', () => {
    const a = note('a', '2026-11-18', 1);
    const b = note('b', '2026-11-20', 2);
    const c = note('c', '2026-11-20', 3);
    const d = note('d', '2026-11-20', 3);
    expect(sortNotes([a, b, c, d]).map((n) => n.id)).toEqual(['c', 'd', 'b', 'a']);
  });
  it('一覧の応答の検査は並べ直し、形の違う応答は null', () => {
    const body = {
      items: [note('a', '2026-11-18', 1), note('b', '2026-11-20', 2)],
      trades: [L1],
      truncated: false,
    };
    const got = parseNoteList(body);
    expect(got?.notes.map((n) => n.id)).toEqual(['b', 'a']);
    expect(got?.trades.map((t) => t.id)).toEqual([L1.id]);
    expect(parseNoteList({ items: [{ id: 1 }], trades: [] })).toBeNull();
    expect(parseNoteList({ items: [] })).toBeNull();
    expect(parseNoteList(null)).toBeNull();
  });
});

describe('下書きの検査（AC-6・E4〜E6）', () => {
  it('日付の既定は端末の時間帯の今日（TZ=UTC でも同じ式で今日）', () => {
    const d = new Date(NOW);
    const want = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    expect(todayOf(NOW)).toBe(want);
    expect(newDraft(NOW).date).toBe(want);
    expect(newDraft(NOW).text).toBe('');
  });
  it('E1: 通常は本文を作る（前後の空白を除き、改行を \\n に）', () => {
    const r = readNoteDraft({
      date: '2026-11-20',
      text: '  押し目買いは\r\n上位足の向きだけ ',
      tradeIds: [],
    });
    expect(r.errors).toEqual({});
    expect(r.body).toEqual({
      date: '2026-11-20',
      text: '押し目買いは\n上位足の向きだけ',
      tradeIds: [],
    });
  });
  it('E4: 空白だけは内容の誤り', () => {
    const r = readNoteDraft({ date: '2026-11-20', text: '   \n ', tradeIds: [] });
    expect(r.errors.text).toBe(NOTE_ERRORS.textRequired);
    expect(r.body).toBeNull();
  });
  it('E5: 1,001 字は誤り・1,000 字は通る（コードポイントで数える）', () => {
    expect(
      readNoteDraft({ date: '2026-11-20', text: 'あ'.repeat(NOTE_MAX_TEXT), tradeIds: [] }).body,
    ).not.toBeNull();
    const r = readNoteDraft({
      date: '2026-11-20',
      text: 'あ'.repeat(NOTE_MAX_TEXT + 1),
      tradeIds: [],
    });
    expect(r.errors.text).toBe(NOTE_ERRORS.textLong(1001));
    expect(charCount('😀')).toBe(1);
    expect(
      readNoteDraft({ date: '2026-11-20', text: '😀'.repeat(NOTE_MAX_TEXT), tradeIds: [] }).body,
    ).not.toBeNull();
  });
  it('E6: 21 件目は付けられない・21 件の下書きは誤り', () => {
    let d = newDraft(NOW);
    for (let i = 0; i < 21; i += 1) d = toggleTrade(d, `t${i}`);
    expect(d.tradeIds).toHaveLength(NOTE_MAX_TRADES);
    expect(toggleTrade(d, 't0').tradeIds).toHaveLength(NOTE_MAX_TRADES - 1);
    const many = { ...d, text: 'x', tradeIds: Array.from({ length: 21 }, (_, i) => `t${i}`) };
    expect(readNoteDraft(many).errors.trades).toBe(NOTE_ERRORS.tradesMany);
  });
  it('日付: 空・暦に無い日・範囲の外は誤り', () => {
    expect(readNoteDraft({ date: '', text: 'x', tradeIds: [] }).errors.date).toBe(
      NOTE_ERRORS.dateRequired,
    );
    expect(readNoteDraft({ date: '2026-02-30', text: 'x', tradeIds: [] }).errors.date).toBe(
      NOTE_ERRORS.dateFormat,
    );
    expect(readNoteDraft({ date: '1999-12-31', text: 'x', tradeIds: [] }).errors.date).toBe(
      NOTE_ERRORS.dateFormat,
    );
    expect(
      readNoteDraft({ date: '2024-02-29', text: 'x', tradeIds: [] }).errors.date,
    ).toBeUndefined();
  });
  it('直す下書きは消えた取引を外し、変えたかが分かる', () => {
    const n = note('n', '2026-11-20', 1, { tradeIds: ['l1', 'gone'] });
    const d = editDraft(n, new Set(['l1']));
    expect(d.tradeIds).toEqual(['l1']);
    expect(draftChanged(d, d)).toBe(false);
    expect(draftChanged(d, { ...d, text: 'y' })).toBe(true);
    expect(normalizeText('a\rb')).toBe('a\nb');
  });
  it('S2: 見えない書式文字・制御文字は除き（ZWJ は残す）、行の区切りは改行に', () => {
    expect(normalizeText('\ufeff押し目\u200b買い\u00ad\u202e\u0007')).toBe('押し目買い');
    expect(normalizeText('a\u2028b\u2029c\td')).toBe('a\nb\nc\td');
    expect(normalizeText('👨\u200d👩')).toBe('👨\u200d👩');
    expect(
      readNoteDraft({ date: '2026-11-20', text: '\u200b\u200b', tradeIds: [] }).errors.text,
    ).toBe(NOTE_ERRORS.textRequired);
  });
});

describe('カードの形（AC-5・E2・E8）', () => {
  it('E2: 結んだ順に取引の行（行き先は取引の詳細）', () => {
    const n = note('n', '2026-11-20', 1, {
      text: '指標の前に入ると\nLC が滑る',
      tradeIds: [L2.id, L1.id],
    });
    const m = noteCardModel(n, byIdOf([L1, L2]), INSTRUMENTS, [], NOW);
    expect(m.rows.map((r) => r.href)).toEqual([`/trades/${L2.id}`, `/trades/${L1.id}`]);
    expect(m.text).toBe('指標の前に入ると\nLC が滑る');
    expect(m.missingText).toBeNull();
    expect(m.dateText).toBe('11月20日');
    expect(m.dateIso).toBe('2026-11-20');
  });
  it('E8: 消えた取引は件数の文', () => {
    const n = note('n', '2026-11-20', 1, { tradeIds: [L1.id, 'gone'] });
    const m = noteCardModel(n, byIdOf([L1]), INSTRUMENTS, [], NOW);
    expect(m.rows).toHaveLength(1);
    expect(m.missingText).toBe('削除した取引 1 件');
    expect(missingText(0)).toBeNull();
  });
  it('今年でない日付は年つき', () => {
    expect(noteDateText('2025-03-04', NOW)).toBe('2025年3月4日');
  });
  it('両建てのメンバーは単独の判定を出さない', () => {
    const member = { ...L1, positionGroupId: 'g1' } as StoredTrade;
    const m = noteCardModel(
      note('n', '2026-11-20', 1, { tradeIds: [L1.id] }),
      byIdOf([member]),
      INSTRUMENTS,
      [],
      NOW,
    );
    expect(m.rows[0]?.groupMark).toBeDefined();
  });
});

describe('関係する取引の候補', () => {
  it('選んだ取引（候補に無くても）→ 候補。上限で残りは押せない', () => {
    const d = { ...newDraft(NOW), tradeIds: [L3.id] };
    const rows = pickRows(d, [L1, L2], byIdOf([L3]), INSTRUMENTS, []);
    expect(rows.map((r) => [r.id, r.checked, r.disabled])).toEqual([
      [L3.id, true, false],
      [L1.id, false, false],
      [L2.id, false, false],
    ]);
    const full = { ...d, tradeIds: Array.from({ length: NOTE_MAX_TRADES }, (_, i) => `x${i}`) };
    expect(pickRows(full, [L1], new Map(), INSTRUMENTS, []).every((r) => r.disabled)).toBe(true);
    expect(
      pickRows(d, [L1, L2], byIdOf([L3]), INSTRUMENTS, [], new Set([L1.id])).map((r) => r.id),
    ).toEqual([L3.id, L2.id]);
    expect(pickCountText(2)).toBe('2 / 20 件');
  });
});

// ── 画面（関数として展開。DOM を使わない）──

interface El {
  readonly type: string;
  readonly props: Record<string, unknown>;
  readonly children: Node[];
}
type Node = El | string;

function expand(v: unknown): Node[] {
  if (v === null || v === undefined || typeof v === 'boolean') return [];
  if (typeof v === 'string' || typeof v === 'number') return [String(v)];
  if (Array.isArray(v)) return v.flatMap(expand);
  const vn = v as VNode<Record<string, unknown>>;
  const tip = closedInfoTip(vn);
  if (tip) return expand(tip);
  if (vn.type === (Link as unknown)) {
    const { children, ...props } = vn.props ?? {};
    return [{ type: 'a', props, children: expand(children) }];
  }
  if (typeof vn.type === 'function') {
    const name = (vn.type as { name?: string }).name;
    // 下のシートの部品は hook を持つので、開いているときの中身だけを展開する
    if (name === 'Sheet') {
      const p = vn.props as { open?: boolean; children?: unknown };
      return p.open ? [{ type: 'dialog', props: {}, children: expand(p.children) }] : [];
    }
    return expand((vn.type as (p: unknown) => unknown)(vn.props));
  }
  const { children, ...props } = vn.props ?? {};
  return [{ type: String(vn.type), props, children: expand(children) }];
}

function all(nodes: Node[], pred: (e: El) => boolean, out: El[] = []): El[] {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (pred(n)) out.push(n);
    all(n.children, pred, out);
  }
  return out;
}

function text(nodes: Node[]): string {
  return nodes.map((n) => (typeof n === 'string' ? n : text(n.children))).join('');
}

const noop = () => {};
const CONTROLLER = {
  openNew: noop,
  openEdit: noop,
  edit: noop,
  toggleTrade: noop,
  close: noop,
  save: async () => true,
  remove: async () => true,
  undo: async () => true,
  resume: noop,
  discard: noop,
};
const TRADES: TradesState = {
  phase: 'ready',
  trades: [L1, L2],
  instruments: INSTRUMENTS,
  accounts: [],
  more: 'done',
};

function view(state: NotesState) {
  return expand(
    ReviewNotesView({
      state,
      trades: TRADES,
      hidden: new Set(),
      now: NOW,
      controller: CONTROLLER,
      onReload: noop,
      onRelogin: noop,
      onMore: noop,
    }),
  );
}

describe('気づきの画面（AC-5・AC-9 の形）', () => {
  const ready = (over: Partial<Extract<NotesState, { phase: 'ready' }>> = {}): NotesState => ({
    phase: 'ready',
    notes: [],
    trades: [],
    truncated: false,
    sheet: null,
    stashed: null,
    removed: null,
    restoredId: null,
    ...over,
  });
  it('0 件は案内と ［気づきを書く］', () => {
    const t = text(view(ready()));
    expect(t).toContain('まだ気づきはありません');
    expect(t).toContain('気づきを書く');
  });
  it('E2・E8: 内容（文字のノード）と取引の行・消えた件数', () => {
    const n = note('n', '2026-11-20', 1, {
      text: '<b>太字</b>\n2 行目',
      tradeIds: [L1.id, 'gone'],
    });
    const nodes = view(ready({ notes: [n], trades: [L1] }));
    const p = all(nodes, (e) => e.props.class === 'notes__text')[0];
    expect(p?.children).toEqual(['<b>太字</b>\n2 行目']);
    expect(all(nodes, (e) => e.type === 'b')).toHaveLength(0);
    const links = all(nodes, (e) => e.type === 'a').map((a) => a.props.href);
    expect(links).toContain(`/trades/${L1.id}`);
    expect(text(nodes)).toContain('削除した取引 1 件');
  });
  it('S4: 書きかけのまま閉じたら ［続きを書く］ ［破棄］', () => {
    const draft = { date: '2026-11-25', text: '書きかけ', tradeIds: [] };
    const stashed = {
      id: null,
      draft,
      initial: { ...draft, text: '' },
      saving: false,
      attempted: false,
      error: null,
      dropped: 0,
    };
    const t = text(view(ready({ notes: [note('a', '2026-11-20', 1)], stashed })));
    expect(t).toContain('書きかけの気づきがあります');
    expect(t).toContain('続きを書く');
    expect(t).toContain('破棄');
    expect(text(view(ready({ stashed })))).toContain('続きを書く');
  });
  it('消した位置に「気づきを削除しました」と ［元に戻す］', () => {
    const nodes = view(
      ready({
        notes: [note('a', '2026-11-20', 1)],
        removed: {
          index: 0,
          body: { date: '2026-11-21', text: 'x', tradeIds: [] },
          sending: false,
          failed: false,
        },
      }),
    );
    const t = text(nodes);
    expect(t.indexOf('気づきを削除しました')).toBeLessThan(t.indexOf('気づき a'));
    expect(t).toContain('元に戻す');
  });
  it('シート: 日付・内容・候補。保存を押した後だけ足りない欄の誤り', () => {
    const draft = { date: '2026-11-25', text: '', tradeIds: [L2.id] };
    const sheet = {
      id: null,
      draft,
      initial: draft,
      saving: false,
      attempted: false,
      error: null,
      dropped: 0,
    };
    const before = view(ready({ sheet }));
    expect(text(before)).not.toContain(NOTE_ERRORS.textRequired);
    const checks = all(before, (e) => e.type === 'input' && e.props.type === 'checkbox');
    expect(checks.map((c) => c.props.checked)).toEqual([true, false]);
    const after = view(ready({ sheet: { ...sheet, attempted: true } }));
    expect(text(after)).toContain(NOTE_ERRORS.textRequired);
    expect(text(after)).not.toContain('削除');
    const edit = view(
      ready({ notes: [note('n', '2026-11-20', 1)], sheet: { ...sheet, id: 'n', dropped: 1 } }),
    );
    expect(text(edit)).toContain('削除した取引 1 件は、保存すると外れます。');
    expect(text(edit)).toContain('削除');
  });
});

describe('振り返りの流れの最後の「気づき ›」', () => {
  it('取引が 0 件でも出す', () => {
    const nodes = expand(
      ReviewView({
        state: { ...TRADES, trades: [] },
        hidden: new Set(),
        empty: { type: 'p', props: { children: '空' } } as unknown as VNode,
        review: {} as never,
        onReload: noop,
        onRelogin: noop,
      }),
    );
    expect(all(nodes, (e) => e.type === 'a').map((a) => a.props.href)).toEqual(['/review/notes']);
  });
});
