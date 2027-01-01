// 約定の履歴から取り込む画面の描画（ui/src/pages/RecordImport.tsx の RecordImportView。Issue #364 の AC-12・AC-14・画面の契約）。
// DOM のライブラリを使わず、hook を持たない View を要素の木に展開して見る。値はすべて架空
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import { type BuildInput, buildImport } from '../../ui/src/lib/fill-import';
import { ADDITION_MSG, additionValuesOf } from '../../ui/src/lib/fill-import-additions';
import type { ImportState } from '../../ui/src/lib/fill-import-controller';
import { passwordDismiss, restoredText } from '../../ui/src/lib/fill-import-view';
import { Link } from '../../ui/src/lib/router';
import {
  additionInputId,
  IMPORT_ACCEPT,
  IMPORT_ADDITIONS_ID,
  IMPORT_ADDITIONS_SHEET_ID,
  IMPORT_ASK_ID,
  IMPORT_SUBMIT_ID,
  RecordImportView,
} from '../../ui/src/pages/RecordImport';
import { account, defaultAccount } from './helpers/accounts';
import {
  E1,
  E3,
  FILL_INSTRUMENTS,
  type FillSpec,
  fill,
  OPT_E1,
  OPT_INSTRUMENTS,
  type OptSpec,
  optSpec,
} from './helpers/fill-rows';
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
    files: 1,
    unread: [],
    model,
    excluded: new Set(),
    checking: false,
    additionTexts: {},
    error: null,
    ...over,
  };
}

function view(state: ImportState, over: Record<string, unknown> = {}) {
  return expand(
    RecordImportView({
      state,
      onPick: noop,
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
      stateOf(E1, {
        phase: 'saved',
        saved: { saved: 1, failed: 0, recorded: 2, nextHref: null, failedItems: [] },
      }),
      { onClose: noop },
    );
    expect(text(tree)).toContain('2 件は記録済みのため保存しませんでした');
  });

  it('すべて記録済みで 0 件でも、口座が 2 つ以上なら口座を替えられる（#456）', () => {
    const two = [...ACC, account('b', '口座 B', 1_000_000)];
    const base = stateOf(E1, { accounts: two });
    if (!base.model) throw new Error('model が無い');
    const zero = (kind: 'recorded' | 'open', accounts = two) => {
      const model = { ...base.model, candidates: [], positions: [], skipped: [{ kind, count: 1 }] };
      return view({ ...base, accounts, model } as ImportState);
    };
    const fields = (t: Node[]) => all(t, (e) => e.props.role === 'radiogroup').length;
    expect(text(zero('recorded'))).toContain('口座 B');
    expect(fields(zero('recorded'))).toBe(1);
    // 口座を替えても変わらない理由・口座が 1 つなら出さない
    expect(fields(zero('open'))).toBe(0);
    expect(fields(zero('recorded', ACC))).toBe(0);
  });

  it('E9: 0 件なら空の状態（見出し・理由の要約）と ［別のファイルを選ぶ］・［閉じる］（デザイン 8）', () => {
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
    expect(text(pick)).toContain('別のファイルを選ぶ');
    const files = all([pick], (e) => e.type === 'input' && e.props.type === 'file');
    expect(files).toHaveLength(1);
    // 0 件の画面の選び直しも選ぶ画面と同じ種類（#392 の AC-1・#391 の R1）
    expect(files[0]?.props.accept).toBe(IMPORT_ACCEPT);
    const close = all(tree, (e) => e.type === 'button' && text(e) === '閉じる')[0] as El;
    (close.props.onClick as () => void)();
    expect(closed).toEqual(['x']);
  });

  it('要約のカード: 選んでいる件数と「取り込まない N 件」・押すと取り込まないもののシート（デザイン 4）', () => {
    const opened: boolean[] = [];
    const specs: FillSpec[] = [...E3, { kind: 'openBuy', at: '11:30', price: 100, qty: 1 }];
    const s = stateOf(specs, {
      unread: [{ reason: 'notFillCsv', files: [2, 3], names: ['b.csv', 'c.csv'] }],
    });
    const tree = view(s, { onProblems: (o: boolean) => opened.push(o) });
    const title = all(tree, (e) => e.props.id === 'import-confirm-title')[0] as El;
    expect(text(title)).toBe('2件を取り込みます');
    const row = all(tree, (e) => e.props.id === 'import-skip')[0] as El;
    expect(text(row)).toBe('取り込まない 3 件'); // 保有中 1 件 + 読めない CSV 2 件
    (row.props.onClick as () => void)();
    expect(opened).toEqual([true]);
    const sheet = all(tree, (e) => e.props['data-sheet'] === 'import-skip-sheet')[0] as El;
    expect(sheet.props['data-open']).toBe('false');
    // 読めなかったファイルも取り込まない理由の行と同じ形（括弧にファイルの名前・右の列に数。#392 のデザインレビュー 6）
    expect(text(sheet)).toContain('約定の履歴の CSV として読めません（b.csv・c.csv）2 件');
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
  it('［答えを入れる］ は列の先頭へ（保存できた件だけのとき主のボタン）', () => {
    const opened: string[] = [];
    const tree = view(
      stateOf(E1, {
        phase: 'saved',
        saved: {
          saved: 2,
          failed: 0,
          recorded: 0,
          nextHref: '/trades/t1/answer',
          failedItems: [],
        },
      }),
      { onAnswer: (h: string) => opened.push(h), onClose: noop },
    );
    // 件数は数字の段（hero）で前に、文は 1 段小さく（#392 のデザインレビュー 4）
    const title = all(tree, (e) => e.props.id === 'import-saved-title')[0] as El;
    expect(text(title)).toBe('2件を振り返り待ちに保存しました');
    expect(String(title.props.class)).toContain('fimport__donetitle--count');
    const answer = submit(tree);
    expect(text(answer)).toBe('答えを入れる');
    (answer.props.onClick as () => void)();
    expect(opened).toEqual(['/trades/t1/answer']);
  });

  it('できなかった件があれば、その取引の行と下の帯の主の ［もう一度（N 件）］・2 番目の ［答えを入れる］（#377 のデザインレビュー 8）', () => {
    const opened: string[] = [];
    let retried = 0;
    const base = stateOf(E1);
    const failedItem = base.model?.candidates[0];
    const tree = view(
      {
        ...base,
        phase: 'saved',
        saved: {
          saved: 2,
          failed: 1,
          recorded: 0,
          nextHref: '/trades/t1/answer',
          failedItems: failedItem ? [failedItem] : [],
          failedReasons: failedItem ? { [failedItem.id]: 'network' as const } : {},
        },
      },
      {
        onAnswer: (h: string) => opened.push(h),
        onClose: noop,
        onSubmit: () => {
          retried++;
        },
      },
    );
    // 見出しは失敗の件数（いま決めること）・保存できた件数は添え（#392 のデザインレビュー 3）
    const title = all(tree, (e) => e.props.id === 'import-saved-title')[0] as El;
    expect(text(title)).toBe('1 件を保存できませんでした');
    expect(text(tree)).toContain('2 件は振り返り待ちに保存しました');
    const failedList = all(tree, (e) => e.props.class === 'fimport__failed')[0] as El;
    expect(all(failedList.children, (e) => e.props.class === 'fimport__name').map(text)).toEqual([
      '先物A · L',
    ]);
    expect(all(failedList.children, (e) => e.type === 'input')).toEqual([]);
    // 失敗の行の理由は細目の文につなげず 3 行目に（#392 のデザインレビュー 3・PR-2 のデザインレビュー 3）
    expect(all(failedList.children, (e) => e.props.class === 'fimport__failwhy').map(text)).toEqual(
      ['通信できませんでした'],
    );
    const retry = submit(tree);
    expect(text(retry)).toBe('もう一度（1 件）');
    (retry.props.onClick as () => void)();
    expect(retried).toBe(1);
    const bar = all(tree, (e) => String(e.props.class).includes('fimport__savedbar'))[0] as El;
    const buttons = all(bar.children, (e) => e.type === 'button');
    // ［閉じる］ も帯に（3 番目の重さ。#392 のデザインレビュー 3）
    expect(buttons.map(text)).toEqual(['もう一度（1 件）', '答えを入れる', '閉じる']);
    expect(String(buttons[2]?.props.class)).toContain('btn--tonal');
    ((buttons[1] as El).props.onClick as () => void)();
    expect(opened).toEqual(['/trades/t1/answer']);
  });

  it('答えられる件が無ければ ［閉じる］ だけ', () => {
    const tree = view(
      stateOf(E1, {
        phase: 'saved',
        saved: { saved: 1, failed: 0, recorded: 0, nextHref: null, failedItems: [] },
      }),
      { onClose: noop },
    );
    expect(all(tree, (e) => e.props.id === IMPORT_SUBMIT_ID)).toHaveLength(0);
    expect(text(tree)).toContain('閉じる');
  });
});

describe('選ぶ画面（#392 の AC-1）', () => {
  const NO_IMAGE_WORDS = /スクショ|AI の提供元|Anthropic|画像/;

  it('CSV と PDF: ファイルの欄は複数選べる CSV（.csv と CSV の MIME 3 つ）と PDF（.pdf と MIME。画像を受けない）・題とボタン', () => {
    const tree = view(stateOf([], { phase: 'pick', model: null }));
    const file = all(tree, (e) => e.type === 'input' && e.props.type === 'file')[0];
    expect(file?.props.multiple).toBe(true);
    expect(file?.props.accept).toBe(IMPORT_ACCEPT);
    // Android の Chrome で CSV が別の MIME になる端末でも選べる（読む側は拡張子で確かめる。レビュー N5）
    expect(String(IMPORT_ACCEPT).split(',')).toEqual([
      '.csv',
      'text/csv',
      'text/comma-separated-values',
      'application/vnd.ms-excel',
      '.pdf',
      'application/pdf',
    ]);
    expect(String(file?.props.accept)).not.toMatch(/image/);
    expect(file?.props.disabled).toBe(false);
    expect(text(tree)).toContain('約定の履歴を選ぶ');
    expect(text(tree)).toContain('約定の履歴の CSV か、決済済み取引の PDF');
    expect(text(tree)).toContain('ファイルを選ぶ');
    expect(text(tree)).not.toMatch(NO_IMAGE_WORDS);
    // 読み上げの領域は先に置き、読み込み中だけ 1 行を出す
    const status = all(tree, (e) => e.props.role === 'status')[0] as El;
    expect(text(status)).toBe('');
  });

  it('読み込み中は ［ファイルを選ぶ］ を押せない・「ファイルを読んでいます…」', () => {
    const tree = view(stateOf([], { phase: 'reading', model: null }));
    const file = all(tree, (e) => e.type === 'input' && e.props.type === 'file')[0];
    expect(file?.props.disabled).toBe(true);
    const status = all(tree, (e) => e.props.role === 'status')[0] as El;
    expect(text(status)).toBe('ファイルを読んでいます…');
  });

  it('確認・保存の後の画面の文字に「スクショ」と AI の提供元の注意が無い', () => {
    const states = [
      stateOf(E3),
      stateOf([{ kind: 'openBuy', at: '09:00', price: 100, qty: 1 }]),
      stateOf(E1, {
        phase: 'saved',
        saved: { saved: 1, failed: 0, recorded: 0, nextHref: '/trades/x/answer', failedItems: [] },
      }),
    ];
    for (const st of states) expect(text(view(st, { onClose: noop }))).not.toMatch(NO_IMAGE_WORDS);
  });
});

// ── オプションのポジション（#377 の R7・AC-6）。値はすべて架空 ──
describe('オプションのポジションの行と足のシート', () => {
  const E2: readonly OptSpec[] = [
    ...OPT_E1,
    { at: '2026-12-05 11:00', kind: 'openSell', pc: 'call', strike: 38000, qty: 1, price: 80 },
    { at: '2026-12-10 14:00', kind: 'closeBuy', pc: 'call', strike: 38000, qty: 1, price: 30 },
  ];
  function optState(specs: readonly (OptSpec | FillSpec)[]): ImportState {
    const model = buildImport({
      images: [{ rows: specs.map((r) => fill('strike' in r ? optSpec(r) : r)) }],
      zone: 'jst',
      instruments: OPT_INSTRUMENTS,
      accounts: ACC,
      accountId: 'default',
      saved: [],
    });
    return { ...stateOf(E1), instruments: OPT_INSTRUMENTS, model };
  }

  it('先物の取引とポジションを決済の順に並べ、ポジションは「足 N」・向きと原資産の価格を出さない・足のボタンは選ぶ行の外', () => {
    const tree = view(optState([...E1, ...E2]));
    const checks = all(tree, (e) => e.type === 'input' && e.props.type === 'checkbox');
    expect(checks.map((c) => c.props['aria-label'])).toEqual([
      '先物A L 12/01 11:00 決済を取り込む',
      'XYZオプション 足 3 12/10 14:00 決済を取り込む',
    ]);
    expect(text(submit(tree))).toBe('取り込む（2 件）');
    const desc = all(tree, (e) => e.props.id === checks[1]?.props['aria-describedby'])[0] as El;
    expect(text(desc)).toBe('エントリー 12/01 10:00 → 決済 12/10 14:00 · 損益 +110,000円');
    const legs = all(tree, (e) => e.type === 'button' && e.props.class === 'fimport__legs');
    expect(legs).toHaveLength(1);
    expect(text(legs[0] as El)).toBe('足 3 本');
    // 題は銘柄の名前だけ（足の本数は 2 行目のボタン。#377 のデザインレビュー 3）
    expect(all(tree, (e) => e.props.class === 'fimport__name').map(text)).toEqual([
      '先物A · L',
      'XYZオプション',
    ]);
    // 取引の行と同じ骨: 1 行目の頭に時刻（日の束の中なので日をまたぐときだけ日付）。日付つきの期間の行は置かない
    // （#392 の PR-2 のデザインレビュー 1）
    expect(
      all(tree, (e) => String(e.props.class).includes('fimport__clock')).map(text),
    ).toHaveLength(2);
    expect(all(tree, (e) => String(e.props.class).includes('fimport__possub'))).toEqual([]);
    expect(legs[0]?.props['aria-label']).toBe('XYZオプション の足 3 本を見る');
    // ボタンは label の外（当たりを分ける）
    const labels = all(
      tree,
      (e) => e.type === 'label' && String(e.props.class).startsWith('fimport__row'),
    );
    expect(
      labels.some((l) => all(l.children, (e) => e.props.class === 'fimport__legs').length > 0),
    ).toBe(false);
    expect(text(tree)).not.toMatch(/XYZオプション · [LS]/);
  });

  it('足の一部だけ記録済み: 行に札・読み上げの添え・要約の 1 行・足のシートの重なる足に「記録済み」（#450）', () => {
    const input = (rows: readonly OptSpec[], saved: BuildInput['saved']) =>
      buildImport({
        images: [{ rows: rows.map((r) => fill(optSpec(r))) }],
        zone: 'jst',
        instruments: OPT_INSTRUMENTS,
        accounts: ACC,
        accountId: 'default',
        saved,
      });
    const call = E2.slice(-2);
    const saved = input(call, []).positions.map((p) => ({
      record: p.body,
    })) as unknown as BuildInput['saved'];
    const model = input(E2, saved);
    const id = model.positions[0]?.id as string;
    const state = { ...optState(E2), model, excluded: new Set([id]) };
    const tree = view(state, { legsOpen: id });
    const tags = all(tree, (e) => e.props.class === 'fimport__tag').map(text);
    expect(tags).toEqual(['一部記録済み', '記録済み']);
    expect(text(tree)).toContain('一部の足が記録済み 1 件 · 最初は選んでいません');
    const desc = all(tree, (e) => e.props.id === `${id}-detail`)[0] as El;
    expect(text(desc)).toMatch(/ · 一部記録済み$/);
  });

  it('足を押すと足の一覧のシート: 足の 2 行・足ごとの ［別のポジションにする］・入れる先が無ければ帯なし', () => {
    let split: [string, string] | null = null;
    const state = optState(E2);
    const id = state.model?.positions[0]?.id as string;
    const tree = view(state, {
      legsOpen: id,
      onSplit: (a: string, b: string) => {
        split = [a, b];
      },
    });
    const sheet = all(
      tree,
      (e) => e.type === 'dialog' && e.props.id === 'import-legs-sheet',
    )[0] as El;
    expect(text(all(sheet.children, (e) => e.type === 'h2')[0] as El)).toBe('足（3 本）');
    expect(
      all(sheet.children, (e) => String(e.props.class).split(' ').includes('fimport__leghead')).map(
        text,
      ),
    ).toEqual([
      '売り 2 · P 36,000 · 2027-01',
      '買い 2 · P 35,000 · 2027-01',
      '売り 1 · C 38,000 · 2027-01',
    ]);
    expect(
      all(sheet.children, (e) => String(e.props.class).split(' ').includes('fimport__legsub')).map(
        text,
      ),
    ).toEqual([
      '12/01 10:00 → 12/10 14:00 · 120 → 50',
      '12/01 10:00 → 12/10 14:00 · 60 → 20',
      '12/05 11:00 → 12/10 14:00 · 80 → 30',
    ]);
    // 題の下にどのポジションか（名前と期間の 2 つの塊。区切りの「·」は置かない = PR-2 のデザインレビュー 2）
    const legpos = all(sheet.children, (e) => e.props.class === 'fimport__legpos')[0] as El;
    expect(all(legpos.children, (e) => typeof e.props.class === 'string').map(text)).toEqual([
      'XYZオプション',
      '12/01 10:00 → 12/10 14:00',
    ]);
    // ［分ける］ は 2 本目から（先頭の足には出さない）
    const buttons = all(sheet.children, (e) => e.type === 'button' && text(e) === '分ける');
    expect(buttons).toHaveLength(2);
    expect(buttons[1]?.props['aria-label']).toBe(
      '売り 1 · C 38,000 · 2027-01 · 80 → 30 の足を別のポジションに分ける',
    );
    ((buttons[1] as El).props.onClick as () => void)();
    expect(split).toEqual([id, state.model?.positions[0]?.view.legs[2]?.key]);
    expect(all(sheet.children, (e) => e.props.class === 'fimport__legactions')).toEqual([]);
    // 知らせの領域は空のまま置いてある（role=status）
    const status = all(sheet.children, (e) => e.props.role === 'status');
    expect(status.map(text)).toEqual(['']);
  });

  it('分けた後: 知らせの 1 行と ［元に戻す］（開いているポジションの操作だけ）', () => {
    const state = optState(E2);
    const id = state.model?.positions[0]?.id as string;
    let undone = 0;
    const tree = view(
      { ...state, lastEdit: { kind: 'split', position: id, legs: 1 } },
      {
        legsOpen: id,
        onUndoEdit: () => {
          undone++;
        },
      },
    );
    const sheet = all(
      tree,
      (e) => e.type === 'dialog' && e.props.id === 'import-legs-sheet',
    )[0] as El;
    expect(all(sheet.children, (e) => e.props.role === 'status').map(text)).toEqual([
      '足 1 本を別のポジションにしました',
    ]);
    const undo = all(sheet.children, (e) => e.type === 'button' && text(e) === '元に戻す');
    expect(undo).toHaveLength(1);
    ((undo[0] as El).props.onClick as () => void)();
    expect(undone).toBe(1);
    // ほかのポジションの操作の知らせは出さない
    const other = view(
      { ...state, lastEdit: { kind: 'merge', position: 'other', legs: 2 } },
      { legsOpen: id },
    );
    const sheet2 = all(
      other,
      (e) => e.type === 'dialog' && e.props.id === 'import-legs-sheet',
    )[0] as El;
    expect(all(sheet2.children, (e) => e.type === 'button' && text(e) === '元に戻す')).toEqual([]);
  });

  it('分けた後: 1 本の側は ［分ける］ なし・元の側の帯に ［次のポジションをここに入れる］（読み上げに時刻）', () => {
    const base = optState(E2);
    const first = base.model?.positions[0];
    const model = buildImport({
      images: [{ rows: E2.map((r) => fill(optSpec(r))) }],
      zone: 'jst',
      instruments: OPT_INSTRUMENTS,
      accounts: ACC,
      accountId: 'default',
      saved: [],
      edits: [
        { kind: 'split', position: first?.id as string, leg: first?.view.legs[2]?.key as string },
      ],
    });
    const state = { ...base, model };
    let merged: string | null = null;
    const tree = view(state, {
      legsOpen: first?.id,
      onMerge: (x: string) => {
        merged = x;
      },
    });
    const band = all(tree, (e) => e.props.class === 'fimport__legactions')[0] as El;
    const btn = all(band.children, (e) => e.type === 'button')[0] as El;
    expect(text(btn)).toBe('次のポジションをここに入れる');
    expect(
      text(all(band.children, (e) => String(e.props.class).includes('fimport__legnext'))[0] as El),
    ).toBe('次のポジション 12/05 11:00 · 足 1');
    expect(btn.props['aria-label']).toBe(
      '12/05 11:00 にエントリーした次のポジションをここに入れる',
    );
    (btn.props.onClick as () => void)();
    expect(merged).toBe(first?.id);
    const child = model.positions[1]?.id as string;
    const one = view(state, { legsOpen: child });
    const sheet = all(
      one,
      (e) => e.type === 'dialog' && e.props.id === 'import-legs-sheet',
    )[0] as El;
    expect(all(sheet.children, (e) => e.type === 'button' && text(e) === '分ける')).toEqual([]);
  });
});

// ── パスワード付きの PDF（#391 の R2・AC-7・AC-13 の契約）。値はすべて架空 ──
describe('パスワードのシート', () => {
  const asking = (password: ImportState['password']): ImportState =>
    stateOf([], { phase: 'password', model: null, files: 3, ...(password ? { password } : {}) });
  const sheetOf = (tree: Node[]) =>
    all(tree, (e) => e.props['data-sheet'] === 'import-password-sheet')[0] as El;

  it('選ぶ画面・読み込み中はシートを閉じている', () => {
    for (const phase of ['pick', 'reading'] as const) {
      const sheet = sheetOf(view(stateOf([], { phase, model: null })));
      expect(sheet.props['data-open']).toBe('false');
    }
  });

  it('聞く段: 題・添え（PDF の数）・パスワードの欄（type=password・覚えない・値を持たない）・［読む］ / ［読まない］', () => {
    const tree = view(asking({ files: 2, names: ['a.pdf', 'b.pdf'], wrong: false, busy: false }));
    const sheet = sheetOf(tree);
    expect(sheet.props['data-open']).toBe('true');
    expect(text(sheet)).toContain('PDF のパスワード');
    // どの PDF か（先頭の名前と「ほか N 件」。数え方はほかの文と同じ「件」。デザインレビュー 3）
    expect(text(sheet)).toContain(
      '「a.pdf」ほか 1 件にパスワードがかかっています。この回の読みにだけ使い、保存・送信しません。',
    );
    expect(
      text(sheetOf(view(asking({ files: 1, names: ['one.pdf'], wrong: false, busy: false })))),
    ).toContain('「one.pdf」にパスワードがかかっています。');
    const input = all([sheet], (e) => e.type === 'input')[0] as El;
    expect(input.props.type).toBe('password');
    expect(input.props.autoComplete).toBe('off');
    expect(input.props.enterKeyHint).toBe('go');
    expect('value' in input.props).toBe(false);
    expect(input.props['aria-invalid']).toBeUndefined();
    const label = all([sheet], (e) => e.type === 'label' && e.props.for === input.props.id)[0];
    expect(text(label as El)).toBe('パスワード');
    expect(all([sheet], (e) => e.type === 'button').map(text)).toEqual(
      expect.arrayContaining(['読む', '読まない']),
    );
    // 後ろの選ぶ画面の 1 行は「パスワードを待っています」
    const status = all(tree, (e) => e.props.role === 'status')[0] as El;
    expect(text(status)).toBe('パスワードを待っています');
  });

  it('違うパスワード: 誤りの 1 行を欄のすぐ下に出し、欄の説明と aria-invalid で指す', () => {
    const sheet = sheetOf(view(asking({ files: 1, names: ['a.pdf'], wrong: true, busy: false })));
    const input = all([sheet], (e) => e.type === 'input')[0] as El;
    expect(input.props['aria-invalid']).toBe('true');
    const err = all([sheet], (e) => e.props.id === input.props['aria-describedby'])[0] as El;
    expect(text(err)).toBe('パスワードが違います');
  });

  it('送ると欄の値を渡して欄を空にする・［読まない］ と ✕ は onSkipPassword', () => {
    const got: string[] = [];
    let skipped = 0;
    const tree = view(asking({ files: 1, names: ['a.pdf'], wrong: false, busy: false }), {
      onPassword: (pw: string) => got.push(pw),
      onSkipPassword: () => {
        skipped++;
      },
    });
    const sheet = sheetOf(tree);
    const form = all([sheet], (e) => e.type === 'form')[0] as El;
    const input = { value: 'fake-typed-pw' };
    (form.props.onSubmit as (ev: unknown) => void)({
      preventDefault: noop,
      currentTarget: { elements: { namedItem: () => input } },
    });
    expect(got).toEqual(['fake-typed-pw']);
    expect(input.value).toBe('');
    const skip = all([sheet], (e) => e.type === 'button' && text(e) === '読まない')[0] as El;
    (skip.props.onClick as () => void)();
    const close = all(
      [sheet],
      (e) => e.type === 'button' && String(e.props.class).includes('sheet__close'),
    )[0] as El;
    (close.props.onClick as () => void)();
    expect(skipped).toBe(2);
  });

  it('開き直している間は欄と 2 つのボタンを押せず、送っても渡さない・後ろの 1 行は「ファイルを読んでいます…」', () => {
    const got: string[] = [];
    const tree = view(asking({ files: 1, names: ['a.pdf'], wrong: false, busy: true }), {
      onPassword: (pw: string) => got.push(pw),
    });
    const sheet = sheetOf(tree);
    expect((all([sheet], (e) => e.type === 'input')[0] as El).props.disabled).toBe(true);
    const buttons = all(
      [sheet],
      (e) => e.type === 'button' && /読んでいます…|読まない/.test(text(e)),
    );
    expect(buttons.map((b) => [text(b), b.props.disabled])).toEqual([
      ['読んでいます…', true],
      ['読まない', true],
    ]);
    const form = all([sheet], (e) => e.type === 'form')[0] as El;
    (form.props.onSubmit as (ev: unknown) => void)({
      preventDefault: noop,
      currentTarget: { elements: { namedItem: () => ({ value: 'x' }) } },
    });
    expect(got).toEqual([]);
    const status = all(tree, (e) => e.props.role === 'status')[0] as El;
    expect(text(status)).toBe('ファイルを読んでいます…');
  });

  it('後ろの暗い面を押しても閉じない（読まないにしない）・✕・Esc・戻る・close watcher は ［読まない］（レビュー N2）', () => {
    expect(passwordDismiss('backdrop')).toBe('stay');
    for (const r of ['button', 'escape', 'back', 'native'] as const) {
      expect(passwordDismiss(r)).toBe('skip');
    }
  });

  it('欄の右の目のボタンで文字を見せる・伏せる（aria-pressed。値は欄の DOM のまま。デザインレビュー 4）', () => {
    const shown: boolean[] = [];
    const pw = { files: 1, names: ['a.pdf'], wrong: false, busy: false };
    const hidden = sheetOf(view(asking(pw), { onPwShown: (v: boolean) => shown.push(v) }));
    const input = all([hidden], (e) => e.type === 'input')[0] as El;
    expect(input.props.type).toBe('password');
    const eye = all(
      [hidden],
      (e) => e.type === 'button' && e.props['aria-label'] === 'パスワードを表示',
    )[0] as El;
    expect(eye.props['aria-pressed']).toBe(false);
    expect(eye.props.type).toBe('button');
    (eye.props.onClick as () => void)();
    const open = sheetOf(
      view(asking(pw), { pwShown: true, onPwShown: (v: boolean) => shown.push(v) }),
    );
    expect((all([open], (e) => e.type === 'input')[0] as El).props.type).toBe('text');
    const eye2 = all(
      [open],
      (e) => e.type === 'button' && e.props['aria-label'] === 'パスワードを表示',
    )[0] as El;
    expect(eye2.props['aria-pressed']).toBe(true);
    (eye2.props.onClick as () => void)();
    expect(shown).toEqual([true, false]);
  });

  it('確認の段から聞き直すときは確認の画面の上に開く（選ぶ画面に替えない）', () => {
    const s = stateOf(E3, {
      phase: 'password',
      password: { files: 1, names: ['a.pdf'], wrong: false, busy: false },
    });
    const tree = view(s);
    expect(sheetOf(tree).props['data-open']).toBe('true');
    expect(all(tree, (e) => e.props.id === 'import-confirm-title')).toHaveLength(1);
    expect(all(tree, (e) => e.props.id === 'import-pick-title')).toHaveLength(0);
  });
});

describe('パスワードを入れなかった PDF の聞き直し（#391 のデザインレビュー 1）', () => {
  const noPw = { reason: 'pdfNoPassword' as const, files: [1], names: ['a.pdf'] };
  it('0 件で理由がパスワードの PDF だけなら主のボタンは ［パスワードを入れる］・選び直しは 2 番目', () => {
    let asked = 0;
    const s = stateOf([], { unread: [noPw], askAgain: 1 });
    const tree = view(s, {
      onAskPassword: () => {
        asked++;
      },
    });
    expect(text(tree)).toContain('パスワードを入れていない PDF が 1 件ありました');
    const main = all(tree, (e) => e.props.id === IMPORT_SUBMIT_ID)[0] as El;
    expect(text(main)).toBe('パスワードを入れる');
    (main.props.onClick as () => void)();
    expect(asked).toBe(1);
    const pick = all(tree, (e) => e.type === 'label' && text(e) === '別のファイルを選ぶ')[0] as El;
    expect(String(pick.props.class)).toContain('btn--secondary');
    // 聞き直せない（読みが残っていない）・ほかの理由もあるときは今のまま（選び直しが主）
    for (const st of [
      stateOf([], { unread: [noPw] }),
      stateOf([], {
        unread: [noPw, { reason: 'notFillCsv', files: [2], names: ['b.csv'] }],
        askAgain: 1,
      }),
    ]) {
      const t = view(st, { onAskPassword: noop });
      expect(text(all(t, (e) => e.props.id === IMPORT_SUBMIT_ID)[0] as El)).toBe(
        '別のファイルを選ぶ',
      );
    }
  });

  it('取り込まないもののシートのパスワードの PDF の行に ［パスワードを入れる］（聞き直せるときだけ）', () => {
    let asked = 0;
    const s = stateOf(E3, { unread: [noPw], askAgain: 1 });
    const tree = view(s, {
      onAskPassword: () => {
        asked++;
      },
    });
    const sheet = all(tree, (e) => e.props['data-sheet'] === 'import-skip-sheet')[0] as El;
    const btn = all([sheet], (e) => e.props.id === IMPORT_ASK_ID)[0] as El;
    expect(text(btn)).toBe('パスワードを入れる');
    (btn.props.onClick as () => void)();
    expect(asked).toBe(1);
    const none = view(stateOf(E3, { unread: [noPw] }), { onAskPassword: noop });
    expect(all(none, (e) => e.props.id === IMPORT_ASK_ID)).toHaveLength(0);
  });

  it('空の状態の文: 英字の後を空け、括弧の塊は折らない（デザインレビュー 6）', () => {
    const tree = view(stateOf([], { unread: [noPw], askAgain: 1 }), { onAskPassword: noop });
    expect(text(tree)).toContain('PDF が 1 件ありました');
    const held = view(stateOf([{ kind: 'openBuy', at: '11:30', price: 100, qty: 1 }]));
    const nowrap = all(held, (e) => String(e.props.class) === 'fimport__nowrap').map(text);
    expect(nowrap).toContain('（決済の約定が無い新規）');
  });
});

describe('差損益を読めなかった取引の 1 行（#391）', () => {
  it('印のある候補があれば要約のカードに 1 行・無ければ出さない', () => {
    const base = stateOf(E3);
    expect(text(view(base))).not.toContain('差損益を読めなかった');
    const model = base.model;
    if (!model) throw new Error('model');
    const marked = {
      ...model,
      candidates: model.candidates.map((c, i) =>
        i === 0 ? { ...c, pnlUnread: true as const } : c,
      ),
    };
    const tree = view({ ...base, model: marked });
    expect(text(tree)).toContain('差損益を読めなかった取引 1 件 · 明細の損益なしで取り込みます');
    // 行の右は「—」でなく札「損益なし」・読み上げの説明に差損益を読めなかったこと（デザインレビュー 2）
    const first = marked.candidates[0];
    if (!first) throw new Error('candidate');
    const badges = all(tree, (e) => String(e.props.class).includes('fimport__pnlbadge'));
    expect(badges.map(text)).toEqual(['損益なし']);
    expect(String(badges[0]?.props.class)).toContain('badge--pending');
    const detail = all(tree, (e) => e.props.id === `${first.id}-detail`)[0] as El;
    expect(text(detail)).toContain('差損益を読めませんでした');
    // 取り込まないに外した候補は数えない（取り込む件数と合わせる。レビュー N6）
    expect(text(view({ ...base, model: marked, excluded: new Set([first.id]) }))).not.toContain(
      '差損益を読めなかった',
    );
  });
});

describe('聞き直しで保てなかった印の知らせ（#391 の再レビュー R1）', () => {
  it('数があれば要約のカードに role=status の 1 行・無ければ空の読み上げの領域だけ', () => {
    expect(restoredText(undefined)).toBeNull();
    expect(restoredText({ excluded: 0, edits: 0 })).toBeNull();
    expect(restoredText({ excluded: 2, edits: 0 })).toBe(
      'PDF を読んだので、取り込まないにした取引 2 件の選択を元に戻しました',
    );
    expect(restoredText({ excluded: 1, edits: 1 })).toBe(
      'PDF を読んだので、取り込まないにした取引 1 件の選択とポジションの分け方 1 件を元に戻しました',
    );
    const tree = view(stateOf(E3, { restored: { excluded: 1, edits: 0 } }));
    const st = all(
      tree,
      (e) => e.props.role === 'status' && String(e.props.class).includes('fimport__restored'),
    );
    expect(st.map(text)).toEqual([
      'PDF を読んだので、取り込まないにした取引 1 件の選択を元に戻しました',
    ]);
    const quiet = all(
      view(stateOf(E3)),
      (e) => e.props.role === 'status' && String(e.props.class).includes('fimport__restored'),
    );
    expect(quiet.map(text)).toEqual(['']);
  });

  it('パスワードの欄は文字で見せる間もキーボードの直し・大文字・綴りの確かめを切る（再レビュー R2）', () => {
    const s = stateOf([], {
      phase: 'password',
      model: null,
      password: { files: 1, names: ['a.pdf'], wrong: false, busy: false },
    });
    for (const shown of [false, true]) {
      const input = all(
        view(s, { pwShown: shown }),
        (e) => e.props.id === 'import-password',
      )[0] as El;
      expect(input.props.autoCorrect).toBe('off');
      expect(input.props.autoCapitalize).toBe('off');
      expect(input.props.spellcheck).toBe(false);
    }
  });
});

// ── 一覧に無い名前から足す銘柄（#390 の AC-4・AC-5・画面の契約）。銘柄の一覧は空・値はすべて架空 ──
describe('追加する銘柄の行とシート（#390）', () => {
  const futZ: FillSpec[] = [
    { kind: 'openSell', at: '09:00', price: 100, qty: 1, symbol: '先物Z 27年03月限' },
    { kind: 'closeBuy', at: '10:00', price: 99, qty: 1, symbol: '先物Z 27年03月限', pnl: 10 },
  ];
  const optZ: OptSpec[] = [
    { at: '2026-12-01 10:00', kind: 'openBuy', underlying: '指数Z', strike: 100, qty: 1, price: 5 },
    {
      at: '2026-12-02 10:00',
      kind: 'closeSell',
      underlying: '指数Z',
      strike: 100,
      qty: 1,
      price: 7,
      pnl: 2000,
    },
  ];
  function addState(
    specs: readonly (OptSpec | FillSpec)[],
    texts: ImportState['additionTexts'] = {},
  ): ImportState {
    const model = buildImport({
      images: [{ rows: specs.map((r) => fill('strike' in r ? optSpec(r) : r)) }],
      zone: 'jst',
      instruments: [],
      accounts: ACC,
      accountId: 'default',
      saved: [],
      additionValues: additionValuesOf(texts),
    });
    return { ...stateOf(E1), instruments: [], model, additionTexts: texts };
  }
  const row = (tree: Node[]) => all(tree, (e) => e.props.id === IMPORT_ADDITIONS_ID)[0];

  it('設定のカードの先頭に「追加する銘柄 2 ›」（札「乗数の入力 1」）・シートに 1 銘柄 1 塊（必須のオプションが先・乗数の既定値の置き文字と「空なら」の添え・価格の通貨の選ぶ欄）', () => {
    const calls: unknown[][] = [];
    const tree = view(addState([...futZ, ...optZ]), {
      additionsOpen: true,
      onAdditions: (...a: unknown[]) => calls.push(a),
    });
    const r = row(tree) as El;
    expect(r.props['aria-haspopup']).toBe('dialog');
    expect(text(r)).toBe('追加する銘柄 2乗数の入力 1');
    // 押すと最初の乗数待ちの乗数の欄へ（デザインレビュー 2）
    (r.props.onClick as () => void)();
    expect(calls).toEqual([[true, additionInputId(0, 'multiplier')]]);
    const sheet = all(tree, (e) => e.props['data-sheet'] === IMPORT_ADDITIONS_SHEET_ID)[0] as El;
    expect(sheet.props['data-open']).toBe('true');
    expect(all(sheet.children, (e) => e.props.class === 'sheet__title').map(text)).toEqual([
      '追加する銘柄（2）',
    ]);
    expect(all(sheet.children, (e) => e.props.class === 'fimport__addname').map(text)).toEqual([
      '指数Zオプション',
      '先物Z',
    ]);
    expect(all(sheet.children, (e) => e.props.class === 'fimport__addkind').map(text)).toEqual([
      'オプション · その他',
      '先物 · その他',
    ]);
    expect(
      all(sheet.children, (e) => String(e.props.class).includes('fimport__addreq')).map(text),
    ).toEqual(['必須']);
    // 乗数は数の欄、価格の通貨は決まった選択肢の選ぶ欄（#428。文字の欄 + datalist にしない）
    const inputs = all(sheet.children, (e) => e.type === 'input');
    expect(inputs.map((i) => i.props.id)).toEqual([
      additionInputId(0, 'multiplier'),
      additionInputId(1, 'multiplier'),
    ]);
    const selects = all(sheet.children, (e) => e.type === 'select');
    expect(selects.map((i) => i.props.id)).toEqual([
      additionInputId(0, 'priceCurrency'),
      additionInputId(1, 'priceCurrency'),
    ]);
    expect(all(sheet.children, (e) => e.type === 'datalist')).toEqual([]);
    // 置き文字を値の代わりに使わず、欄の下の添えで「空なら」（デザインレビュー 1・6）。空のまま使う既定値が決まっている欄だけ
    // 置き文字にも見せる（先物の乗数 = 1。添えは残す。#393 の PR-B のデザインレビュー 4）。価格の通貨は選ぶ欄が値を表示するので
    // 添えを置かない（#428）
    expect(inputs.map((i) => i.props.placeholder)).toEqual([undefined, '1']);
    expect(all(sheet.children, (e) => e.props.class === 'field__hint').map(text)).toEqual([
      '価格が 1 動いたときの 1 枚の損益',
      '空なら 1（倍率のある先物は入力）',
    ]);
    // オプション = 口座の通貨（JPY）を表示し空の選択肢なし・先物 = 先頭「未設定」（例 #5・#1）
    const opts = (el: El) => all(el.children, (e) => e.type === 'option');
    expect(selects.map((x) => x.props.value)).toEqual(['JPY', '']);
    expect(opts(selects[0] as El).map((o) => o.props.value)).toEqual([
      'JPY',
      'USD',
      'EUR',
      'GBP',
      'AUD',
      'NZD',
      'CAD',
      'CHF',
      'CNH',
      'HKD',
    ]);
    expect(opts(selects[1] as El).map(text)).toEqual([
      '未設定',
      'JPY',
      'USD',
      'EUR',
      'GBP',
      'AUD',
      'NZD',
      'CAD',
      'CHF',
      'CNH',
      'HKD',
    ]);
    // 選ぶと controller へ同じ 3 文字（R3）
    const picked: unknown[][] = [];
    const t2 = view(addState([...futZ, ...optZ]), {
      additionsOpen: true,
      onAddition: (...a: unknown[]) => picked.push(a),
    });
    const sel = all(t2, (e) => e.props.id === additionInputId(1, 'priceCurrency'))[0] as El;
    (sel.props.onChange as (ev: unknown) => void)({ currentTarget: { value: 'USD' } });
    expect(picked).toEqual([['new:先物z', 'priceCurrency', 'USD']]);
    // 何も選んでいない「未設定」は置き文字の色（#428 のデザインレビュー 2）
    expect(selects.map((x) => x.props.class)).toEqual(['select', 'select select--unset']);
    // シートの下のボタンは ［完了］（#428 のデザインレビュー 8）
    expect(all(sheet.children, (e) => e.type === 'button' && text(e) === '完了').length).toBe(1);
  });

  it('#428 のレビュー F1: 明細の損益から乗数が分かる先物は欄の下に「明細の損益からは N」と ［入れる］（押すまで入れない）', () => {
    const picked: unknown[][] = [];
    const tree = view(addState(futZ), {
      additionsOpen: true,
      onAddition: (...a: unknown[]) => picked.push(a),
    });
    // S・100 → 99・数量 1・明細の損益 10 → 10 ÷ 1 = 10
    const line = all(tree, (e) => e.props.class === 'fimport__addsuggest')[0] as El;
    expect(line.props.id).toBe('import-add-0-suggest');
    const btn = all([line], (e) => e.type === 'button')[0] as El;
    expect(text(line)).toBe('明細の損益からは 10入れる');
    expect(btn.props['aria-label']).toBe('先物Zの乗数に 10 を入れる');
    expect(picked).toEqual([]);
    (btn.props.onClick as () => void)();
    expect(picked).toEqual([['new:先物z', 'multiplier', '10']]);
    // 入れた後（同じ値）は出さない
    const after = view(addState(futZ, { 'new:先物z': { multiplier: '10', priceCurrency: '' } }), {
      additionsOpen: true,
    });
    expect(all(after, (e) => e.props.class === 'fimport__addsuggest')).toEqual([]);
    // オプションには出さない
    const opt = view(addState(optZ), { additionsOpen: true });
    expect(all(opt, (e) => e.props.class === 'fimport__addsuggest')).toEqual([]);
  });

  it('E7: 乗数待ちのポジションの行は押せず・数に入らず「乗数を入力すると取り込めます」。選んでいる件が乗数待ちだけなら主のボタンの理由も同じ文', () => {
    const tree = view(addState(optZ));
    const check = all(tree, (e) => e.type === 'input' && e.props.type === 'checkbox')[0] as El;
    expect(check.props.disabled).toBe(true);
    expect(check.props.checked).toBe(false);
    // 2 行目の押せる口「乗数を入力 ›」→ 追加する銘柄のシートのその乗数の欄へ（デザインレビュー 3）。理由は読み上げの説明に
    const desc = all(tree, (e) => e.props.id === check.props['aria-describedby'])[0] as El;
    expect(text(desc)).toContain(ADDITION_MSG.awaiting);
    const calls: unknown[][] = [];
    const t2 = view(addState(optZ), { onAdditions: (...a: unknown[]) => calls.push(a) });
    const ask = all(t2, (e) => String(e.props.class).includes('fimport__askmult'))[0] as El;
    expect(text(ask)).toBe('乗数を入力');
    expect(ask.props['aria-label']).toBe('指数Zオプションの乗数を入力');
    (ask.props.onClick as () => void)();
    expect(calls).toEqual([[true, additionInputId(0, 'multiplier')]]);
    expect(text(submit(tree))).toBe('取り込む（0 件）');
    expect(submit(tree).props.disabled).toBe(true);
    expect(all(tree, (e) => e.props.class === 'fimport__blocked').map(text)).toEqual([
      ADDITION_MSG.multiplierRequired,
    ]);
    // 乗数を入れると数に入る
    const id = 'new:指数zオプション';
    const after = view(addState(optZ, { [id]: { multiplier: '1000', priceCurrency: '' } }));
    expect(text(submit(after))).toBe('取り込む（1 件）');
    expect(submit(after).props.disabled).toBe(false);
  });

  it('#428（#390 の E5 を上書き）: 先物で価格の通貨だけ選び乗数は空 → 誤りなし・主のボタンは押せる・札なし（例 #3）', () => {
    const id = 'new:先物z';
    const tree = view(addState(futZ, { [id]: { multiplier: '', priceCurrency: 'USD' } }), {
      additionsOpen: true,
    });
    expect(submit(tree).props.disabled).toBe(false);
    expect(all(tree, (e) => e.props.class === 'fimport__blocked')).toEqual([]);
    expect(text(row(tree) as El)).not.toContain('直す');
    const mult = all(tree, (e) => e.props.id === additionInputId(0, 'multiplier'))[0] as El;
    expect(mult.props['aria-invalid']).toBeUndefined();
    expect(all(tree, (e) => e.props.class === 'field__error')).toEqual([]);
    const cur = all(tree, (e) => e.props.id === additionInputId(0, 'priceCurrency'))[0] as El;
    expect(cur.props.value).toBe('USD');
  });

  it('例 #4: 乗数「0」は今どおり欄の誤りと「追加する銘柄の欄を直してください」', () => {
    const id = 'new:先物z';
    const tree = view(addState(futZ, { [id]: { multiplier: '0', priceCurrency: 'USD' } }), {
      additionsOpen: true,
    });
    expect(submit(tree).props.disabled).toBe(true);
    expect(all(tree, (e) => e.props.class === 'fimport__blocked').map(text)).toEqual([
      '追加する銘柄の欄を直してください',
    ]);
    expect(text(row(tree) as El)).toBe('追加する銘柄 1直す 1');
    const mult = all(tree, (e) => e.props.id === additionInputId(0, 'multiplier'))[0] as El;
    expect(mult.props['aria-invalid']).toBe('true');
  });

  it('一覧にある銘柄だけなら行もシートも無い（KEEP-1）', () => {
    const tree = view(stateOf(E1));
    expect(row(tree)).toBeUndefined();
    expect(all(tree, (e) => e.props['data-sheet'] === IMPORT_ADDITIONS_SHEET_ID)).toEqual([]);
  });
});
