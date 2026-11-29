// 振り返りの期間の帯と期間のシート（#142 の AC-3〜AC-7・KEEP-3）。純関数（lib/period-sheet.ts）と、hook を持たない部品の木
// （PeriodSegment・PeriodSheetBody）を関数として展開して見る。URL は本物の navigator と lib/review-nav.ts（hook と同じつなぎ方）。
// 今日 = 2026-11-19（架空）
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import {
  PeriodSegment,
  PeriodSheet,
  PeriodSheetBody,
  type PeriodSheetSlot,
  resetBarNav,
} from '../../ui/src/components/PeriodPicker';
import { Segment } from '../../ui/src/components/Segment';
import { PERIOD_ERROR, type PeriodSelection, parsePeriod } from '../../ui/src/lib/period';
import {
  applyDraft,
  barOptions,
  editDraft,
  IMPORTS_LABEL,
  openDraft,
  type PeriodDraft,
  sheetOptions,
} from '../../ui/src/lib/period-sheet';
import { reviewNavActions } from '../../ui/src/lib/review-nav';
import { reviewTradesHref } from '../../ui/src/lib/review-trades';
import { createNavigator, type NavEnv } from '../../ui/src/lib/router';
import { closedInfoTip } from './helpers/info-tip';

const NOW = new Date(2026, 10, 19, 12, 0).getTime();
const noop = () => {};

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
const text = (n: Node | Node[]): string =>
  Array.isArray(n) ? n.map(text).join('') : typeof n === 'string' ? n : text(n.children);
const inputs = (tree: Node[], type: string) =>
  all(tree, (e) => e.type === 'input' && e.props.type === type);

/** URL を持つ偽の履歴（置き換え・積むを数える） */
class FakeEnv implements NavEnv {
  url: string;
  pushes: string[] = [];
  replaces: string[] = [];
  constructor(url: string) {
    this.url = url;
  }
  location() {
    const i = this.url.indexOf('?');
    return i < 0
      ? { pathname: this.url, search: '' }
      : { pathname: this.url.slice(0, i), search: this.url.slice(i) };
  }
  pushState(url: string) {
    this.pushes.push(url);
    this.url = url;
  }
  replaceState(url: string) {
    this.replaces.push(url);
    this.url = url;
  }
  onPopState() {
    return noop;
  }
}

/** hook の層（pages/Review.tsx の usePeriodSheet）と同じ順: 開く → 変える → ［適用］（誤りなら閉じない）→ URL を置き換える */
function flow(
  url: string,
  opts: { readonly hrefOf?: Parameters<typeof reviewNavActions>[2]['hrefOf'] } = {},
) {
  const env = new FakeEnv(url);
  const nav = createNavigator(env, { dev: false });
  const act = () =>
    reviewNavActions(nav.current.search, nav, {
      now: () => NOW,
      ...(opts.hrefOf ? { hrefOf: opts.hrefOf } : {}),
    });
  let draft: PeriodDraft | null = null;
  return {
    env,
    get draft() {
      return draft;
    },
    open(via: 'slot' | 'change' = 'slot') {
      draft = openDraft(parsePeriod(nav.current.search), NOW, via);
    },
    edit(patch: Parameters<typeof editDraft>[1]) {
      if (draft) draft = editDraft(draft, patch);
    },
    apply() {
      if (!draft) return;
      const r = applyDraft(draft, NOW);
      if (!r.ok) {
        draft = r.draft;
        return;
      }
      draft = null;
      act().onApply(r.selection);
    },
    close() {
      draft = null;
    },
  };
}

describe('AC-3: 期間の帯は 5 つ（5 つ目は今月なら「今月」・ほかは「指定」）', () => {
  it.each([
    ['7d', '指定'],
    ['custom', '指定'],
    ['month', '今月'],
  ] as const)('%s → 5 つ目「%s」', (key, label) => {
    const sel: PeriodSelection =
      key === 'custom'
        ? { key, from: '2026-11-01', to: '2026-11-03', imports: false }
        : { key, imports: false };
    const o = barOptions(sel);
    expect(o.map((x) => x.label)).toEqual(['1日', '7日', '1か月', '3か月', label]);
    const tree = expand(<PeriodSegment selection={sel} onKey={noop} onOpenSheet={noop} />);
    const radios = inputs(tree, 'radio');
    expect(radios).toHaveLength(5);
    expect(radios.find((r) => r.props.checked)?.props.value).toBe(key);
    expect(text(tree)).toContain(label);
    expect(inputs(tree, 'date')).toEqual([]);
    expect(inputs(tree, 'checkbox')).toEqual([]);
  });

  it('閉じている期間のシートは中身を描かない（radio・日付の欄・チェック 0）', () => {
    const tree = expand(<PeriodSheet sheet={slotOf(null)} showImports />);
    expect(all(tree, (e) => e.props['data-open'] === 'false')).toHaveLength(1);
    expect(inputs(tree, 'radio')).toEqual([]);
    expect(inputs(tree, 'date')).toEqual([]);
    expect(inputs(tree, 'checkbox')).toEqual([]);
  });
});

describe('AC-4・KEEP-3: 帯を押す', () => {
  const press = (sel: PeriodSelection, value: string, how: 'change' | 'click') => {
    const keys: string[] = [];
    let opened = 0;
    const tree = expand(
      <PeriodSegment selection={sel} onKey={(k) => keys.push(k)} onOpenSheet={() => opened++} />,
    );
    const r = inputs(tree, 'radio').find((x) => x.props.value === value) as El;
    const fn = r.props[how === 'change' ? 'onChange' : 'onClick'] as (() => void) | undefined;
    fn?.();
    return { keys, opened };
  };

  it('4 つはすぐ onKey（シートを開かない）', () => {
    expect(press({ key: '7d', imports: false }, '1m', 'change')).toEqual({
      keys: ['1m'],
      opened: 0,
    });
  });
  it('5 つ目を選ぶとシートを開く（onKey は呼ばない）', () => {
    expect(press({ key: '7d', imports: false }, 'custom', 'change')).toEqual({
      keys: [],
      opened: 1,
    });
  });
  it('選ばれている 5 つ目をもう一度押しても開く・選ばれていない項目のクリックでは開かない', () => {
    expect(press({ key: 'month', imports: false }, 'month', 'click')).toEqual({
      keys: [],
      opened: 1,
    });
    expect(press({ key: '7d', imports: false }, 'custom', 'click')).toEqual({
      keys: [],
      opened: 0,
    });
    // 選ばれている 4 つのどれかをもう一度押しても何もしない
    expect(press({ key: '7d', imports: false }, '7d', 'click')).toEqual({ keys: [], opened: 0 });
  });
  it('レビュー 2: 矢印キーで 5 つ目へ移っただけでは開かない・Space / Enter で開く・押したら開く', () => {
    resetBarNav();
    const keys: string[] = [];
    let opened = 0;
    const sel: PeriodSelection = { key: '3m', imports: false };
    const tree = expand(
      <PeriodSegment selection={sel} onKey={(k) => keys.push(k)} onOpenSheet={() => opened++} />,
    );
    const box = all(tree, (e) => e.props.class === 'review__period')[0] as El;
    const fifth = inputs(tree, 'radio').find((x) => x.props.value === 'custom') as El;
    const one = inputs(tree, 'radio').find((x) => x.props.value === '1m') as El;
    const key = (k: string) => {
      let prevented = false;
      (box.props.onKeyDown as (e: unknown) => void)({
        key: k,
        target: null,
        preventDefault: () => {
          prevented = true;
        },
      });
      return prevented;
    };
    key('ArrowRight');
    (fifth.props.onChange as () => void)();
    expect(opened).toBe(0);
    // 矢印キーで 4 つのどれかへ移るのは今までどおりすぐ置き換える（KEEP-3）
    key('ArrowLeft');
    (one.props.onChange as () => void)();
    expect(keys).toEqual(['1m']);
    // 押した（ポインタ）→ 開く
    (box.props.onPointerDown as () => void)();
    (fifth.props.onChange as () => void)();
    expect(opened).toBe(1);
    resetBarNav();
  });

  it('レビュー 1: 帯の項目は位置で描き分ける（5 つ目の値が 指定 ↔ 今月 で替わっても同じ要素 = 閉じた後のフォーカスが残る）', () => {
    const keysOf = (sel: PeriodSelection) => {
      const out: unknown[] = [];
      const walk = (v: unknown): void => {
        if (v === null || typeof v !== 'object') return;
        if (Array.isArray(v)) {
          v.forEach(walk);
          return;
        }
        const vn = v as VNode<Record<string, unknown>>;
        if (vn.type === 'label') out.push(vn.key);
        if (typeof vn.type === 'function') {
          walk((vn.type as (p: unknown) => unknown)(vn.props));
          return;
        }
        walk(vn.props?.children);
      };
      walk(<PeriodSegment selection={sel} onKey={noop} onOpenSheet={noop} />);
      return out;
    };
    expect(keysOf({ key: '7d', imports: false })).toEqual([0, 1, 2, 3, 4]);
    expect(keysOf({ key: 'month', imports: false })).toEqual([0, 1, 2, 3, 4]);
  });

  it('Segment の onReselect は渡したときだけ click を付ける', () => {
    const tree = expand(
      <Segment label="x" options={[{ value: 'a', label: 'A' }]} value="a" onChange={noop} />,
    );
    expect(inputs(tree, 'radio')[0]?.props.onClick).toBeUndefined();
  });

  it('例: `?period=7d` で「指定」 → 日付を指定・2026-11-13〜2026-11-19、URL は変わらない', () => {
    const f = flow('/review?period=7d');
    f.open('slot');
    expect(f.draft).toEqual({
      key: 'custom',
      from: '2026-11-13',
      to: '2026-11-19',
      imports: false,
      error: null,
    });
    expect(f.env.url).toBe('/review?period=7d');
    expect(f.env.replaces).toEqual([]);
  });

  it('R4: 今が今月・指定なら 5 つ目からも そのまま。［変更］ からは今の期間', () => {
    expect(openDraft({ key: 'month', imports: true }, NOW, 'slot')).toEqual({
      key: 'month',
      from: '2026-11-01',
      to: '2026-11-19',
      imports: true,
      error: null,
    });
    expect(
      openDraft(
        { key: 'custom', from: '2026-10-01', to: '2026-10-31', imports: false },
        NOW,
        'slot',
      ),
    ).toMatchObject({ key: 'custom', from: '2026-10-01', to: '2026-10-31' });
    expect(openDraft({ key: '3m', imports: true }, NOW, 'change')).toMatchObject({
      key: '3m',
      from: '2026-08-20',
      to: '2026-11-19',
      imports: true,
    });
    // 誤りの指定は書いたままの値
    expect(
      openDraft(
        { key: 'custom', from: '2026-11-19', to: '2026-11-13', imports: false },
        NOW,
        'change',
      ),
    ).toMatchObject({ key: 'custom', from: '2026-11-19', to: '2026-11-13' });
  });
});

describe('期間のシートの中身', () => {
  it('6 つの期間と範囲の文字（今日 11/19）', () => {
    expect(sheetOptions(NOW).map((o) => [o.label, o.range])).toEqual([
      ['1日', '11/19'],
      ['7日', '11/13〜11/19'],
      ['今月', '11/1〜11/19'],
      ['1か月', '10/20〜11/19'],
      ['3か月', '8/20〜11/19'],
      ['日付を指定', '1 年以内'],
    ]);
  });

  it('日付を指定のときだけ開始日・終了日の欄。誤りは終了日の下', () => {
    const base = openDraft({ key: '7d', imports: false }, NOW, 'change');
    const seven = expand(<PeriodSheetBody sheet={slotOf(base)} showImports={false} draft={base} />);
    expect(inputs(seven, 'radio')).toHaveLength(6);
    expect(inputs(seven, 'date')).toEqual([]);
    const bad = { ...editDraft(base, { key: 'custom' }), error: PERIOD_ERROR.order };
    const custom = expand(<PeriodSheetBody sheet={slotOf(bad)} showImports={false} draft={bad} />);
    expect(inputs(custom, 'date').map((e) => e.props.id)).toEqual(['period-from', 'period-to']);
    expect(text(all(custom, (e) => e.props.id === 'period-to-error'))).toBe(PERIOD_ERROR.order);
    // 主の ［適用］ は送信
    const submit = all(custom, (e) => e.type === 'button' && e.props.type === 'submit');
    expect(text(submit)).toBe('適用');
  });
});

describe('AC-5: ［適用］ は URL を置き換え・✕ は変えない', () => {
  it('例: 今月を ［適用］ → `?period=month`・閉じる・履歴を積まない', () => {
    const f = flow('/review?period=7d');
    f.open();
    f.edit({ key: 'month' });
    f.apply();
    expect(f.draft).toBeNull();
    expect(f.env.url).toBe('/review?period=month');
    expect(f.env.pushes).toEqual([]);
    expect(f.env.replaces).toHaveLength(1);
  });

  it('例: `?period=7d&imports=1&why=more` で今月 → `?period=month&imports=1&why=more`', () => {
    const f = flow('/review?period=7d&imports=1&why=more');
    f.open();
    f.edit({ key: 'month' });
    f.apply();
    expect(f.env.url).toBe('/review?period=month&imports=1&why=more');
  });

  it('期間の取引の画面は絞り方を保つ', () => {
    const filter = { kind: 'off' } as const;
    const f = flow('/review/trades?period=7d&tier=off', {
      hrefOf: (sel) => reviewTradesHref(sel, filter),
    });
    f.open();
    f.edit({ key: 'month' });
    f.apply();
    expect(f.env.url).toBe('/review/trades?period=month&tier=off');
  });

  it('今と同じ期間・取り込みなら URL を変えずに閉じる', () => {
    const f = flow('/review?period=month');
    f.open();
    f.apply();
    expect(f.draft).toBeNull();
    expect(f.env.replaces).toEqual([]);
  });

  it('例: ✕ → URL・選択は開く前のまま', () => {
    const f = flow('/review?period=7d');
    f.open();
    f.edit({ key: '3m' });
    f.close();
    expect(f.env.url).toBe('/review?period=7d');
    expect(f.env.replaces).toEqual([]);
  });

  it('日付を指定で正しい日付 → `?period=custom&from&to`', () => {
    const f = flow('/review?period=7d');
    f.open();
    f.edit({ from: '2026-11-01', to: '2026-11-10' });
    f.apply();
    expect(f.env.url).toBe('/review?period=custom&from=2026-11-01&to=2026-11-10');
  });
});

describe('AC-6: 日付の誤りはシートの中（閉じない・URL 不変）', () => {
  it.each([
    [{ from: '2026-11-19', to: '2026-11-13' }, PERIOD_ERROR.order],
    [{ from: '', to: '2026-11-13' }, PERIOD_ERROR.empty],
    [{ from: '2025-01-01', to: '2026-11-13' }, PERIOD_ERROR.tooLong],
  ])('%o → %s', (dates, error) => {
    const f = flow('/review?period=7d');
    f.open();
    f.edit(dates);
    f.apply();
    expect(f.draft?.error).toBe(error);
    expect(f.env.url).toBe('/review?period=7d');
    // 変えたら誤りは消える
    f.edit({ to: '2026-11-19' });
    expect(f.draft?.error).toBeNull();
  });
});

describe('AC-7: 取り込みの切り替えはシートの中（期間に取り込みがあるときだけ）', () => {
  it('showImports のときだけチェックが出る・入れて ［適用］ → `&imports=1`', () => {
    const d = openDraft({ key: '7d', imports: false }, NOW, 'change');
    const on = expand(<PeriodSheetBody sheet={slotOf(d)} showImports draft={d} />);
    const box = inputs(on, 'checkbox');
    expect(box).toHaveLength(1);
    expect(box[0]?.props.checked).toBe(false);
    expect(text(on)).toContain(IMPORTS_LABEL);
    const off = expand(<PeriodSheetBody sheet={slotOf(d)} showImports={false} draft={d} />);
    expect(inputs(off, 'checkbox')).toEqual([]);
    const f = flow('/review?period=7d');
    f.open('change');
    f.edit({ imports: true });
    f.apply();
    expect(f.env.url).toBe('/review?period=7d&imports=1');
  });

  it('チェックを押すと onEdit に imports を渡す', () => {
    const d = openDraft({ key: '7d', imports: false }, NOW, 'change');
    const seen: unknown[] = [];
    const tree = expand(
      <PeriodSheetBody sheet={slotOf(d, (p) => seen.push(p))} showImports draft={d} />,
    );
    const box = inputs(tree, 'checkbox')[0] as El;
    (box.props.onChange as (e: unknown) => void)({ currentTarget: { checked: true } });
    expect(seen).toEqual([{ imports: true }]);
  });
});

function slotOf(
  draft: PeriodDraft | null,
  onEdit: PeriodSheetSlot['onEdit'] = noop,
): PeriodSheetSlot {
  return {
    draft,
    options: sheetOptions(NOW),
    onOpen: noop,
    onEdit,
    onApply: noop,
    onClose: noop,
  };
}
