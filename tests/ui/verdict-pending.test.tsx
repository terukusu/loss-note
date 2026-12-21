// 判定が出る前の R は確定した成績のように大きく出さない（Issue #416 AC-3・AC-4・KEEP-3。設計書 C124）。値はすべて架空。
// 部品は DOM のライブラリを使わず、関数を呼んで要素の木に展開して見る（risky-win.test.tsx と同じ道具）
// 例: L・イン 100.00・決済 101.48・LC 99.80 → R = (101.48 − 100.00) ÷ (100.00 − 99.80) = 1.48 ÷ 0.20 = +7.4R
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import { Verdict } from '../../ui/src/components/Verdict';
import { createEditController } from '../../ui/src/lib/edit-controller';
import { type Draft, readDraft } from '../../ui/src/lib/record-form';
import { Link } from '../../ui/src/lib/router';
import { notFoundState } from '../../ui/src/pages/TradeDetail';
import { TradeEditView } from '../../ui/src/pages/TradeEdit';
import { createFakeApi } from './helpers/fake-api';
import { closedInfoTip } from './helpers/info-tip';
import { CAPITAL_1M, draft, NO_CAPITAL, PLANNED } from './helpers/record-drafts';
import { CAPITAL_NOW, stored, US30 } from './helpers/trade-examples';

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
const cls = (e: El): string => String(e.props.class ?? '');
const hasClass = (c: string) => (e: El) => cls(e).split(/\s+/).includes(c);
function all(nodes: readonly Node[], pred: (e: El) => boolean): El[] {
  const out: El[] = [];
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (pred(n)) out.push(n);
    out.push(...all(n.children, pred));
  }
  return out;
}
const text = (n: Node | readonly Node[]): string =>
  Array.isArray(n)
    ? (n as readonly Node[]).map(text).join('')
    : typeof n === 'string'
      ? n
      : text((n as El).children);
/** 数字の 4 段（C62）の数と単位の塊のクラス */
const TIERS = ['display', 'hero', 'title', 'row'];
const tierR = (tree: readonly Node[]) =>
  all(tree, (e) => TIERS.some((t) => hasClass(`num--${t}`)(e) || hasClass(`numu--${t}`)(e))).filter(
    (e) => text(e).endsWith('R'),
  );
/** 文書の順（深さ優先）で、案内の 1 行が数の段より前か */
function hintBeforeStats(tree: readonly Node[]): boolean {
  const order = all(tree, () => true);
  const hintAt = order.findIndex(hasClass('verdict__hint'));
  const statsAt = order.findIndex(hasClass('verdict__stats'));
  return hintAt >= 0 && statsAt >= 0 && hintAt < statsAt;
}

const BASE: Partial<Draft> = { side: 'L', entryPrice: '100.00', lc: '99.80', exitPrice: '101.48' };
const tree = (d: Draft, ctx = NO_CAPITAL) => {
  const summary = readDraft(d, ctx).preview;
  return expand(
    Verdict({ summary, side: 'L', pending: summary.judgment === undefined, hasErrors: false }),
  );
};

describe('判定の枠: 判定が出る前の R（#416・C124）', () => {
  it('2 つのタップが未回答: R「+7.4R」は静かな形（段のクラスなし）・包みは 2 番目の文字の色', () => {
    const t = tree(draft(BASE));
    expect(tierR(t)).toEqual([]);
    expect(all(t, hasClass('num--quiet')).map(text)).toEqual(['+7.4R']);
    const wraps = all(t, hasClass('verdict__stat--quiet'));
    expect(wraps).toHaveLength(1);
    expect(text(all(wraps, (e) => e.type === 'dt'))).toBe('R');
  });

  it('AC-4: 案内の 1 行は数の段より前に 1 つだけ（同じ id）', () => {
    const summary = readDraft(draft(BASE), NO_CAPITAL).preview;
    const t = expand(Verdict({ summary, side: 'L', pending: true, hintId: 'h-1' }));
    expect(hintBeforeStats(t)).toBe(true);
    const hints = all(t, hasClass('verdict__hint'));
    expect(hints).toHaveLength(1);
    expect(hints[0]?.props.id).toBe('h-1');
  });

  it('AC-4（例 #7）: LC がイン より上（誤り）: R は「—」のまま・誤りの案内が数の段より前', () => {
    const summary = readDraft(draft({ ...BASE, lc: '100.50' }), NO_CAPITAL).preview;
    const t = expand(Verdict({ summary, side: 'L', pending: true, hasErrors: true }));
    expect(all(t, hasClass('num--quiet'))).toEqual([]);
    expect(text(all(t, hasClass('verdict__none')))).toContain('—');
    expect(hintBeforeStats(t)).toBe(true);
    expect(text(all(t, hasClass('verdict__hint')))).toBe(
      '誤りのある欄を直すと、判定と理由が表示されます。',
    );
  });

  it('KEEP-3（例 #6）: 判定の前でも損益「+7,400円」は row の段・包みに --quiet なし。リスクも row のまま', () => {
    const t = tree(draft({ ...BASE, pnlYen: '+7,400' }), CAPITAL_1M);
    // row の段は数と単位が同じ塊（num--row。#236）
    expect(all(t, hasClass('num--row')).map(text)).toEqual(['0.1%', '+7,400円']);
    const stats = all(t, hasClass('verdict__stat'));
    const pnl = stats.find((e) => text(all([e], (x) => x.type === 'dt')) === '損益') as El;
    expect(hasClass('verdict__stat--quiet')(pnl)).toBe(false);
    const risk = stats.find((e) => text(all([e], (x) => x.type === 'dt')) === 'リスク') as El;
    expect(hasClass('verdict__stat--quiet')(risk)).toBe(false);
    expect(all([risk], hasClass('num--row'))).toHaveLength(1);
  });

  it('R3: 判定が出たら R は hero の段の 1 個・案内は出ない', () => {
    const t = tree(draft({ ...BASE, ...PLANNED }));
    expect(all(t, hasClass('numu--hero')).map(text)).toEqual(['+7.4R']);
    expect(all(t, hasClass('num--quiet'))).toEqual([]);
    expect(all(t, hasClass('verdict__hint'))).toEqual([]);
  });

  it('判定が出た後の押せない理由の案内（記録する画面）は今の位置 = 数の段の後', () => {
    const summary = readDraft(draft({ ...BASE, ...PLANNED }), NO_CAPITAL).preview;
    const t = expand(Verdict({ summary, side: 'L', hint: '口座を選んでください。' }));
    const order = all(t, () => true);
    expect(order.findIndex(hasClass('verdict__hint'))).toBeGreaterThan(
      order.findIndex(hasClass('verdict__stats')),
    );
    expect(all(t, hasClass('numu--hero')).map(text)).toEqual(['+7.4R']);
  });
});

describe('AC-3（例 #4）: 編集の画面で決済の時刻を空にした', () => {
  /** L・イン 100・決済 101.48・LC 99.80・計画どおり（判定の出ている取引。架空） */
  const T: StoredTrade = stored('p416', {
    entries: [{ price: 100, quantity: 1 }],
    lc: 99.8,
    exit: {
      time: 1_700_000_000_000,
      price: 101.48,
      orderType: 'unknown',
      reason: 'other',
      gapSlip: 'unanswered',
    },
    lcMove: { kind: 'none' },
    timeframeChange: 'none',
    statementPnlYen: undefined,
  } as never);

  async function editTree(clear: boolean) {
    const fake = createFakeApi({ trades: [T], instruments: [US30], capitalYen: CAPITAL_NOW });
    const c = createEditController({ api: fake.api, id: T.id });
    await c.load();
    if (clear) c.update({ type: 'set', field: 'exitTime', value: '' });
    const s = c.getState();
    return {
      s,
      tree: expand(
        <TradeEditView
          id={T.id}
          state={s}
          hidden={new Set()}
          notFound={notFoundState()}
          onUpdate={c.update}
          onSave={() => {}}
          onReload={() => {}}
          onRelogin={() => {}}
          sheet={null}
        />,
      ),
    };
  }
  const verdictOf = (t: Node[]) => all(t, hasClass('verdict'));

  it('開いた直後は判定が出て R は hero（今のまま）', async () => {
    const { s, tree: t } = await editTree(false);
    expect(s.preview?.judgment).toBeDefined();
    expect(all(verdictOf(t), hasClass('numu--hero')).map(text)).toEqual(['+7.4R']);
  });

  it('決済の時刻を空にすると判定が外れ、段の R は 0 個・R の文字は同じ「+7.4R」の静かな形・案内が前', async () => {
    const { s, tree: t } = await editTree(true);
    expect(s.preview?.judgment).toBeUndefined();
    const v = verdictOf(t);
    expect(tierR(v)).toEqual([]);
    expect(all(v, hasClass('num--quiet')).map(text)).toEqual(['+7.4R']);
    expect(hintBeforeStats(v)).toBe(true);
  });
});

describe('#416 デザインレビュー 4: 判定の前（誤りなし）に数が 1 つも無ければ数の段を描かない', () => {
  it('LC 未入力（R・リスク・損益なし）: verdict__stats なし・案内は 1 つ', () => {
    const summary = readDraft(draft({ ...BASE, lc: '' }), NO_CAPITAL).preview;
    expect(summary.r).toBeUndefined();
    const t = expand(Verdict({ summary, side: 'L', pending: true }));
    expect(all(t, hasClass('verdict__stats'))).toEqual([]);
    expect(all(t, hasClass('verdict__hint'))).toHaveLength(1);
  });

  it('損益だけあれば数の段は今のまま描く', () => {
    const summary = { ...readDraft(draft({ ...BASE, lc: '' }), NO_CAPITAL).preview, pnlYen: 7_400 };
    const t = expand(Verdict({ summary, side: 'L', pending: true }));
    expect(all(t, hasClass('verdict__stats'))).toHaveLength(1);
  });
});
