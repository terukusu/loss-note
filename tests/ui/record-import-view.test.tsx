// 約定の履歴から取り込む画面の描画（ui/src/pages/RecordImport.tsx の RecordImportView。Issue #364 の AC-12・AC-14・画面の契約）。
// DOM のライブラリを使わず、hook を持たない View を要素の木に展開して見る。値はすべて架空
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import { buildImport } from '../../ui/src/lib/fill-import';
import type { ImportState } from '../../ui/src/lib/fill-import-controller';
import { Link } from '../../ui/src/lib/router';
import { IMPORT_SUBMIT_ID, RecordImportView } from '../../ui/src/pages/RecordImport';
import { account, defaultAccount } from './helpers/accounts';
import { E1, E3, FILL_INSTRUMENTS, type FillSpec, fill } from './helpers/fill-rows';
import { closedInfoTip } from './helpers/info-tip';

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
  if (typeof vn.type === 'function') return expand((vn.type as (p: unknown) => unknown)(vn.props));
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
function text(n: Node | Node[]): string {
  if (Array.isArray(n)) return n.map(text).join('');
  return typeof n === 'string' ? n : text(n.children);
}

const noop = () => {};
const ACC = [defaultAccount(1_000_000)];

function stateOf(specs: readonly FillSpec[], over: Partial<ImportState> = {}): ImportState {
  const model = buildImport({
    images: [{ rows: specs.map(fill) }],
    zone: 'jst',
    instruments: FILL_INSTRUMENTS,
    accounts: over.accounts ?? ACC,
    accountId: 'default',
    saved: [],
  });
  return {
    phase: 'confirm',
    instruments: FILL_INSTRUMENTS,
    accounts: ACC,
    accountId: 'default',
    zone: 'jst',
    images: 1,
    unread: [],
    truncated: [],
    model,
    excluded: new Set(),
    checking: false,
    error: null,
    ...over,
  };
}

function view(state: ImportState, over: Record<string, unknown> = {}) {
  return expand(
    RecordImportView({
      state,
      onPick: noop,
      onCancelRead: noop,
      onZone: noop,
      onAccount: noop,
      onToggle: noop,
      onSubmit: noop,
      onReload: noop,
      onRelogin: noop,
      ...over,
    }),
  );
}

const submit = (tree: Node[]) => all(tree, (e) => e.props.id === IMPORT_SUBMIT_ID)[0] as El;

describe('確かめの画面', () => {
  it('取り込む取引の行（チェックボックスの読み上げの名前・損益）と主のボタン', () => {
    const tree = view(stateOf(E3));
    const checks = all(tree, (e) => e.type === 'input' && e.props.type === 'checkbox');
    expect(checks.map((c) => c.props['aria-label'])).toEqual([
      '先物A L 12/01 10:00 決済を取り込む',
      '先物A L 12/01 11:00 決済を取り込む',
    ]);
    expect(text(submit(tree))).toBe('取り込む（2 件）');
    expect(submit(tree).props.disabled).toBe(false);
    // 読み上げの説明（価格・数量・損益）は行の中の見えない 1 行を指す（N2）
    for (const c of checks) {
      const id = c.props['aria-describedby'] as string;
      const desc = all(tree, (e) => e.props.id === id)[0] as El;
      expect(text(desc)).toMatch(/→ .* · 損益 /);
    }
  });

  it('記録済みで送らなかった取引があれば 1 行（N5）', () => {
    const tree = view(
      stateOf(E1, { phase: 'saved', saved: { saved: 1, failed: 0, recorded: 2, nextHref: null } }),
      { onClose: noop },
    );
    expect(text(tree)).toContain('2 件は記録済みのため保存しませんでした');
  });

  it('E9: 0 件なら空の状態（見出し・理由の要約）と ［別のスクショを選ぶ］・［閉じる］（デザイン 8）', () => {
    const closed: string[] = [];
    const tree = view(stateOf([{ kind: 'openBuy', at: '09:00', price: 100, qty: 1 }]), {
      onCancel: () => closed.push('x'),
    });
    expect(text(tree)).toContain('取り込める取引はありません');
    expect(text(tree)).toContain('保有中（決済の約定が無い新規）が 1 件ありました');
    // 理由が 1 種類なら「取り込まない N 件」は出さない（説明の 1 行と同じことを言わない。2 回目の 5）
    expect(all(tree, (e) => e.props.id === 'import-skip')).toHaveLength(0);
    const pick = submit(tree);
    expect(pick.type).toBe('label');
    expect(text(pick)).toContain('別のスクショを選ぶ');
    expect(all([pick], (e) => e.type === 'input' && e.props.type === 'file')).toHaveLength(1);
    const close = all(tree, (e) => e.type === 'button' && text(e) === '閉じる')[0] as El;
    (close.props.onClick as () => void)();
    expect(closed).toEqual(['x']);
  });

  it('要約のカード: 選んでいる件数と「取り込まない N 件」・押すと取り込まないもののシート（デザイン 4）', () => {
    const opened: boolean[] = [];
    const specs: FillSpec[] = [...E3, { kind: 'openBuy', at: '11:30', price: 100, qty: 1 }];
    const s = stateOf(specs, { unread: [{ reason: 'limited', images: [2, 3] }] });
    const tree = view(s, { onProblems: (o: boolean) => opened.push(o) });
    const title = all(tree, (e) => e.props.id === 'import-confirm-title')[0] as El;
    expect(text(title)).toBe('2件を取り込みます');
    const row = all(tree, (e) => e.props.id === 'import-skip')[0] as El;
    expect(text(row)).toBe('取り込まない 3 件'); // 保有中 1 件 + 1 日の上限 2 枚
    (row.props.onClick as () => void)();
    expect(opened).toEqual([true]);
    const sheet = all(tree, (e) => e.props['data-sheet'] === 'import-skip-sheet')[0] as El;
    expect(sheet.props['data-open']).toBe('false');
    expect(text(sheet)).toContain('1 日の上限 2 枚（2・3 枚目）');
    expect(text(sheet)).toContain('保有中（決済の約定が無い新規）');
    const open = view(s, { problemsOpen: true });
    expect(
      (all(open, (e) => e.props['data-sheet'] === 'import-skip-sheet')[0] as El).props['data-open'],
    ).toBe('true');
    // 取り込まないものが無ければ行を出さない
    expect(all(view(stateOf(E3)), (e) => e.props.id === 'import-skip')).toHaveLength(0);
  });

  it('すべて選択 / すべて解除（デザイン 5）', () => {
    const calls: boolean[] = [];
    const s = stateOf(E3);
    const btn = (t: Node[]) =>
      all(t, (e) => e.type === 'button' && /^すべて/.test(text(e)))[0] as El;
    const on = view(s, { onToggleAll: (v: boolean) => calls.push(v) });
    expect(text(btn(on))).toBe('すべて解除');
    (btn(on).props.onClick as () => void)();
    const ids = s.model?.candidates.map((c) => c.id) ?? [];
    const off = view(
      { ...s, excluded: new Set([ids[0] as string]) },
      { onToggleAll: (v: boolean) => calls.push(v) },
    );
    expect(text(btn(off))).toBe('すべて選択');
    (btn(off).props.onClick as () => void)();
    expect(calls).toEqual([false, true]);
  });

  it('外した行があれば数が減り、全部外すと「選んでください」', () => {
    const s = stateOf(E3);
    const ids = s.model?.candidates.map((c) => c.id) ?? [];
    expect(text(submit(view({ ...s, excluded: new Set([ids[0] as string]) })))).toBe(
      '取り込む（1 件）',
    );
    const none = view({ ...s, excluded: new Set(ids) });
    expect(text(none)).toContain('取り込む取引を選んでください');
  });

  it('時間帯の選択は読めない行があるときだけ（AC-12）・口座は 2 つ以上のときだけ', () => {
    const tzSelect = (t: Node[]) =>
      all(t, (e) => e.type === 'select' && e.props.id === 'import-tz');
    expect(tzSelect(view(stateOf(E1)))).toHaveLength(0);
    const unknown = view(stateOf(E1.map((x) => ({ ...x, zone: 'unknown' as const }))));
    expect(tzSelect(unknown)).toHaveLength(1);
    expect(tzSelect(unknown)[0]?.props.value).toBe('jst');
    // 長い名前の口座があれば 2〜3 つでも select（名前を切らない。2 回目の 1）
    const long = [defaultAccount(1_000_000), account('acc-l', '架空の長い名前の証券口座', 1, 2)];
    const ls = all(view(stateOf(E1, { accounts: long })), (e) => e.type === 'select');
    expect(ls.map((e) => e.props.id)).toEqual(['record-account']);
    expect(
      all(view(stateOf(E1, { accounts: long })), (e) => e.props.role === 'radiogroup'),
    ).toHaveLength(0);
    const two = [defaultAccount(1_000_000), account('acc-b', '口座 B', 3_000_000, 2)];
    expect(text(view(stateOf(E1, { accounts: two })))).toContain('口座 B');
    expect(text(view(stateOf(E1)))).not.toContain('口座 1');
  });

  it('保存中は主のボタンが進み具合で押せない', () => {
    const tree = view(stateOf(E3, { phase: 'saving', saving: { done: 1, total: 2 } }));
    expect(text(submit(tree))).toBe('保存中… 1 / 2');
    expect(submit(tree).props.disabled).toBe(true);
  });
});

describe('保存の後（AC-14）', () => {
  it('［答えを入れる］ は列の先頭へ・できなかった件があれば ［もう一度］', () => {
    const opened: string[] = [];
    const tree = view(
      stateOf(E1, {
        phase: 'saved',
        saved: { saved: 2, failed: 1, recorded: 0, nextHref: '/trades/t1/answer' },
      }),
      { onAnswer: (h: string) => opened.push(h), onClose: noop },
    );
    expect(text(tree)).toContain('2 件を振り返り待ちで保存しました');
    expect(text(tree)).toContain('1 件を保存できませんでした');
    expect(text(tree)).toContain('もう一度');
    const answer = submit(tree);
    expect(text(answer)).toBe('答えを入れる');
    (answer.props.onClick as () => void)();
    expect(opened).toEqual(['/trades/t1/answer']);
  });

  it('答えられる件が無ければ ［閉じる］ だけ', () => {
    const tree = view(
      stateOf(E1, { phase: 'saved', saved: { saved: 1, failed: 0, recorded: 0, nextHref: null } }),
      { onClose: noop },
    );
    expect(all(tree, (e) => e.props.id === IMPORT_SUBMIT_ID)).toHaveLength(0);
    expect(text(tree)).toContain('閉じる');
  });
});

describe('選ぶ画面', () => {
  it('ファイルの欄は複数選べる画像・送る前の注意', () => {
    const tree = view(stateOf([], { phase: 'pick', model: null }));
    const file = all(tree, (e) => e.type === 'input' && e.props.type === 'file')[0];
    expect(file?.props.multiple).toBe(true);
    expect(text(tree)).toContain('AI の提供元（Anthropic）に送って読み取り、保存しません');
  });
});
