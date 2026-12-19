// 振り返り待ちの取引の詳細の ［答えを入れる］（#370・設計書 C106・AC-10）と、編集の画面の守りの置き換え（AC-11）。値はすべて架空
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import type { StoredTrade } from '../../core/record';
import { DRAFT_DOT_TEXT } from '../../ui/src/lib/drafts';
import { createEditController } from '../../ui/src/lib/edit-controller';
import { pendingRedirectOf } from '../../ui/src/lib/edit-screen';
import { summarize } from '../../ui/src/lib/record-form';
import { Link } from '../../ui/src/lib/router';
import type { DetailState } from '../../ui/src/lib/trade-detail-controller';
import {
  ANSWER_LABEL,
  DETAIL_ANSWER_ID,
  notFoundState,
  TradeDetailView,
} from '../../ui/src/pages/TradeDetail';
import { createFakeApi } from './helpers/fake-api';
import { closedInfoTip } from './helpers/info-tip';
import { INSTRUMENTS, L1, pendingOf, US30 } from './helpers/trade-examples';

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
const text = (n: Node | Node[]): string =>
  Array.isArray(n) ? n.map(text).join('') : typeof n === 'string' ? n : text(n.children);
const hasClass = (c: string) => (e: El) =>
  String(e.props.class ?? '')
    .split(' ')
    .includes(c);
const noop = () => {};

const P3 = pendingOf(L1, 'p3');

function detail(t: StoredTrade, answerDraft = false): Node[] {
  const state: DetailState = {
    phase: 'ready',
    trade: t,
    instruments: INSTRUMENTS,
    accounts: [],
    instrumentName: 'US30',
    summary: summarize(t),
    charts: { entry: { phase: 'none' }, exit: { phase: 'none' } },
  };
  return expand(
    <TradeDetailView
      id={t.id}
      state={state}
      hidden={new Set()}
      notFound={notFoundState()}
      onDelete={noop}
      onReloadChart={noop}
      onReload={noop}
      onRelogin={noop}
      onInterview={noop}
      answerDraft={answerDraft}
    />,
  );
}

describe('AC-10: 詳細の ［答えを入れる］', () => {
  it('振り返り待ちのカードの直後に主の重さ・幅いっぱいのボタン（カードと 1 枚の包みの中・#369 のカードの section の外）。押すとその取引の 1 件の画面', () => {
    const tree = detail(P3);
    const a = all(tree, (e) => e.props.id === DETAIL_ANSWER_ID)[0] as El;
    expect(a.type).toBe('a');
    expect(a.props.href).toBe('/trades/p3/answer');
    expect(text(a)).toContain(ANSWER_LABEL);
    expect(String(a.props.class)).toContain('btn--primary');
    expect(String(a.props.class)).toContain('btn--block');
    // 振り返り待ちのカード（section）の中には操作を置かない（KEEP-5）
    const card = all(tree, hasClass('pendingcard'))[0] as El;
    expect(all([card], (e) => e.type === 'a' || e.type === 'button')).toEqual([]);
    // カードの直後・カードと同じ包み（1 枚の面）
    const parent = all(tree, (e) => e.children.includes(card))[0] as El;
    expect(hasClass('pendingcard__group')(parent)).toBe(true);
    expect(hasClass('card')(parent)).toBe(true);
    const kids = parent.children.filter((n): n is El => typeof n !== 'string');
    const i = kids.indexOf(card);
    expect(hasClass('pendingcard__act')(kids[i + 1] as El)).toBe(true);
  });
  it('書きかけを残していれば書きかけの点', () => {
    const a = all(detail(P3, true), (e) => e.props.id === DETAIL_ANSWER_ID)[0] as El;
    expect(all([a], hasClass('draftdot'))).toHaveLength(1);
    expect(text(a)).toContain(DRAFT_DOT_TEXT);
    const plain = all(detail(P3), (e) => e.props.id === DETAIL_ANSWER_ID)[0] as El;
    expect(all([plain], hasClass('draftdot'))).toEqual([]);
  });
  it('答えのある取引には出さない', () => {
    expect(all(detail(L1), (e) => e.props.id === DETAIL_ANSWER_ID)).toEqual([]);
  });
});

describe('AC-11: 振り返り待ちの編集の画面は 1 件の画面へ置き換える', () => {
  it('blocked かつ振り返り待ち → その取引の 1 件の画面。答えのある取引・読み込み中は置き換えない', async () => {
    const fake = createFakeApi({ trades: [P3, L1], instruments: [US30] });
    const mk = (id: string) =>
      createEditController({
        api: fake.api,
        id,
        prepare: async () => ({ ok: false, reason: 'decode' }) as never,
        preview: async () => {
          throw new Error('使わない');
        },
      });
    const c = mk('p3');
    expect(pendingRedirectOf(c.getState())).toBeNull();
    await c.load();
    // 既定の答えで埋めた下書きは作らない（blocked）
    expect(c.getState().phase).toBe('blocked');
    expect(pendingRedirectOf(c.getState())).toBe('/trades/p3/answer');
    const d = mk('l1');
    await d.load();
    expect(d.getState().phase).toBe('editing');
    expect(pendingRedirectOf(d.getState())).toBeNull();
  });
});
