// ホームの「振り返り待ち N 件 ›」の行（#370・設計書 C106・ui-guidelines 9.4。AC-1 の描画）。値はすべて架空。
// 行の有無と件数の決め方は answer-queue.test.ts（例 H1〜H4）。ここは並び（書きかけの行の下・直近の流れの上）と行き先
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import { PENDING_ROW_META } from '../../ui/src/components/HomeCards';
import { Link } from '../../ui/src/lib/router';
import type { TradesState } from '../../ui/src/lib/trades-controller';
import { HomeView } from '../../ui/src/pages/Home';
import { closedInfoTip } from './helpers/info-tip';
import { H1, INSTRUMENTS } from './helpers/trade-examples';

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
const ready: TradesState = {
  phase: 'ready',
  trades: H1,
  instruments: INSTRUMENTS,
  accounts: [],
  more: 'done',
};
const PENDING = { text: '振り返り待ち 3 件', n: 3, more: false, href: '/trades/p2/answer' };

function home(extra: { draft?: boolean; pending?: typeof PENDING }) {
  return expand(
    <HomeView
      state={ready}
      hidden={new Set()}
      empty={<p>空</p>}
      onReload={noop}
      onRelogin={noop}
      today="12月19日（土）"
      draft={extra.draft ?? false}
      {...(extra.pending ? { pending: extra.pending } : {})}
    />,
  );
}

describe('AC-1: ホームの振り返り待ちの行', () => {
  it('行は押せる行で、押すと列の先頭の 1 件の画面', () => {
    const tree = home({ pending: PENDING });
    const row = all(tree, hasClass('homepending'))[0] as El;
    const a = all([row], (e) => e.type === 'a')[0] as El;
    expect(a.props.href).toBe('/trades/p2/answer');
    expect(text(a)).toContain('振り返り待ち 3 件');
  });
  it('先頭に一覧の行と同じ破線の札（読み上げから隠す）・件数は数字の書体・右に「答えを入れる」（デザインレビュー 3）', () => {
    const row = all(home({ pending: PENDING }), hasClass('homepending'))[0] as El;
    const mark = all([row], hasClass('homepending__mark'))[0] as El;
    expect(mark.props['aria-hidden']).toBe('true');
    expect(text(all([row], hasClass('homepending__num'))[0] as El)).toBe('3');
    expect(text(all([row], hasClass('rowlink__meta'))[0] as El)).toBe(PENDING_ROW_META);
    const more = all(
      home({ pending: { ...PENDING, n: 500, more: true } }),
      hasClass('homepending'),
    );
    expect(text(more)).toContain('振り返り待ち 500 件以上');
  });
  it('書きかけの行と両方あるときは書きかけの行の下・直近の流れの上（縦は列の箱が display: contents。横・広いは左の列の先頭）', () => {
    const tree = home({ draft: true, pending: PENDING });
    const home0 = all(tree, hasClass('home'))[0] as El;
    const kids = home0.children.filter((n): n is El => typeof n !== 'string');
    const names = kids.map((e) => String(e.props.class ?? ''));
    const iDraft = names.indexOf('homedraft');
    const iCols = names.indexOf('home__cols');
    expect(iDraft).toBeGreaterThanOrEqual(0);
    expect(iCols).toBe(iDraft + 1);
    const main = all(tree, hasClass('home__main'))[0] as El;
    const first = main.children.filter((n): n is El => typeof n !== 'string')[0] as El;
    expect(hasClass('homepending')(first)).toBe(true);
  });
  it('列が無ければ行を出さない', () => {
    expect(all(home({}), hasClass('homepending'))).toEqual([]);
  });
});
