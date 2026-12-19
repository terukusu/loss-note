// 振り返り待ちの取引の詳細（Issue #369 の AC-4・例 E2・E3・E10・設計書 C105・9.2）。値はすべて架空。
// 判定のカードの代わりに「振り返り待ち」のカード（名前 + 1 行）。判定のバッジ・ピクトグラム・LC の物差し・R・リスク・損益・
// 口座の 1 行・答えの札・理由・1R の出どころ・最大損失・Δ・ベガ・「なぜ」のカード・編集できない理由の 1 行を出さない。
// チャートの並び・足の表・「すべての欄」の行は今どおり
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import type { PendingTradeRecord, StoredTrade, TradeSnapshot } from '../../core/record';
import {
  PENDING_ASK_VALUE,
  PENDING_ASKS,
  PENDING_ASKS_LABEL,
  PENDING_CARD_TEXT,
  pendingFacts,
} from '../../ui/src/lib/detail-view';
import { EDIT_PENDING } from '../../ui/src/lib/edit-form';
import { summarize } from '../../ui/src/lib/record-form';
import { Link } from '../../ui/src/lib/router';
import type { PreviewHandle } from '../../ui/src/lib/statement-image';
import type { DetailState } from '../../ui/src/lib/trade-detail-controller';
import { notFoundState, TradeDetailView } from '../../ui/src/pages/TradeDetail';
import { account, defaultAccount } from './helpers/accounts';
import { closedInfoTip } from './helpers/info-tip';
import { INSTRUMENTS } from './helpers/trade-examples';

const node = (
  globalThis as unknown as {
    process: {
      getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, enc: 'utf8'): string };
    };
  }
).process;
const fs = node.getBuiltinModule('node:fs');
const FIXTURE = JSON.parse(
  fs.readFileSync(new URL('../fixtures/records/pending-review.json', import.meta.url), 'utf8'),
) as {
  readonly pending: readonly {
    readonly name: string;
    readonly body: PendingTradeRecord;
    readonly snapshot: TradeSnapshot;
  }[];
};
function fixture(name: string, id: string): StoredTrade {
  const p = FIXTURE.pending.find((x) => x.name === name);
  if (!p) throw new Error(name);
  return {
    id,
    schemaVersion: 3,
    createdAt: 1,
    updatedAt: 1,
    snapshot: p.snapshot,
    record: { ...p.body, instrumentId: 'US30' },
    charts: { entry: { contentType: 'image/png', size: 10 } },
  };
}
/** 例 E10 = #363 の E1（L・明細の損益 −50）・E2 = #363 の E4（S・+30・明細の損益なし）・E3 = #363 の E12（足 2 本） */
const E10 = fixture('E1', 'e10');
const E2 = fixture('E4', 'e2');
const E3 = fixture('E12', 'e3');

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
const classes = (e: El) => String(e.props.class ?? '').split(' ');
const hasClass = (c: string) => (e: El) => classes(e).includes(c);
const classPrefix = (p: string) => (e: El) =>
  classes(e).some((c) => c === p || c.startsWith(`${p}__`));
const noop = () => {};

const handle: PreviewHandle = { width: 320, height: 200, draw: noop, close: noop };
// 口座が 2 つ（口座の 1 行が出る条件）でも、振り返り待ちでは出さない
const ACCOUNTS = [defaultAccount(1_000_000), account('a2', 'サブ口座', 500_000)];

function detail(t: StoredTrade): Node[] {
  const state: DetailState = {
    phase: 'ready',
    trade: t,
    instruments: INSTRUMENTS,
    accounts: ACCOUNTS,
    instrumentName: 'US30',
    summary: summarize(t),
    charts: { entry: { phase: 'ready', preview: handle }, exit: { phase: 'none' } },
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
    />,
  );
}

const body = (tree: Node[]) => all(tree, hasClass('detail'))[0] as El;

describe.each([
  ['E10', E10],
  ['E2', E2],
  ['E3', E3],
] as const)('AC-4: %s の詳細', (_name, t) => {
  const tree = detail(t);
  const d = body(tree);

  it('「振り返り待ち」のカード（名前と 1 行）がある', () => {
    const cards = all([d], hasClass('pendingcard'));
    expect(cards).toHaveLength(1);
    const card = cards[0] as El;
    expect(card.type).toBe('section');
    const title = all([card], (e) => e.type === 'h2')[0] as El;
    expect(card.props['aria-labelledby']).toBe(title.props.id);
    expect(text(title)).toBe('振り返り待ち');
    expect(all([card], (e) => e.type === 'p').map(text)).toEqual([PENDING_CARD_TEXT]);
    // 名前の札は破線の形（「判定なし」と形で分ける。デザインレビュー 3）
    expect(all([card], hasClass('badge--pending'))).toHaveLength(1);
    // 事実の段（イン・決済・数量 / 足を持つ取引は原資産と足）。損益・R・リスクは無い
    const facts = all([card], hasClass('pendingcard__facts'))[0] as El;
    expect(all([facts], (e) => e.type === 'dt').map(text)).toEqual(
      pendingFacts(t).map((f) => f.label),
    );
    expect(all([facts], (e) => e.type === 'dd').map(text)).toEqual(
      pendingFacts(t).map((f) => f.value),
    );
    // まだ答えていない欄の札（LC・2 つの質問。押せない = a・button が無い）
    const asks = all([card], (e) => e.type === 'ul')[0] as El;
    expect(asks.props['aria-label']).toBe(PENDING_ASKS_LABEL);
    expect(all([asks], (e) => e.type === 'li').map(text)).toEqual(
      PENDING_ASKS.map((q) => `${q} ${PENDING_ASK_VALUE}`),
    );
    expect(all([card], (e) => e.type === 'a' || e.type === 'button')).toEqual([]);
    // 記号は読み上げから隠す（名前は文字で読む。P5）
    expect(
      all([card], (e) => e.type === 'svg').every((s) => s.props['aria-hidden'] === 'true'),
    ).toBe(true);
  });

  it('判定のバッジ・ピクトグラム・物差し・R・リスク・損益・口座の 1 行・答えの札・理由・オプションの行・「なぜ」のカードが無い', () => {
    // 足の表（足ごとの損益の事実の表）の外を見る
    const outside: Node[] = d.children.filter(
      (n) => typeof n === 'string' || !hasClass('legtable')(n),
    );
    // 事実の段（数字の .num）と答えていない欄の札（.taps）は振り返り待ちのカードの部品。判定のカードの札・数は無い
    const card = all([d], hasClass('pendingcard'))[0] as El;
    expect(all(outside, classPrefix('num')).every((e) => hasClass('pendingcard__fact')(e))).toBe(
      true,
    );
    expect(all(outside, hasClass('taps__chip')).every((e) => hasClass('pendingcard__ask')(e))).toBe(
      true,
    );
    expect(all([card], hasClass('taps__picto'))).toEqual([]);
    for (const p of ['gpicto', 'ruler', 'reasons', 'dwhy', 'numu'])
      expect(all(outside, classPrefix(p)), p).toEqual([]);
    for (const c of [
      'verdict__account',
      'verdict__option',
      'verdict__greeks',
      'verdict__lead',
      'verdict__breach',
      'verdict__sizing',
    ])
      expect(all([d], hasClass(c)), c).toEqual([]);
    const s = text(outside);
    for (const w of [
      '判定なし',
      'A いい損失',
      '1R',
      'リスク',
      'サブ口座',
      'Δ',
      'ν',
      '最大損失',
      'この取引を振り返る',
    ])
      expect(s, w).not.toContain(w);
    // 説明は 1 か所（編集できない理由の 1 行を重ねない）
    expect(s).not.toContain(EDIT_PENDING);
    expect(s.split(PENDING_CARD_TEXT)).toHaveLength(2);
  });

  it('チャートの並び・「すべての欄」の行は今どおり', () => {
    expect(text(d)).toContain('エントリー時');
    const links = all([d], (e) => e.type === 'a' && e.props.href === `/trades/${t.id}/fields`);
    expect(links.map(text)).toEqual(['すべての欄']);
  });
});

describe('AC-4: 例ごとの残り', () => {
  it('事実の段: E10 は イン 100・決済 99.5・数量 100、E3 は原資産のイン・決済と「足 2 本」', () => {
    // 損益の行（#370・C106。オーナーの指示 2026-12-19「損益は普通に見せてください」）: 明細の損益 −50
    expect(pendingFacts(E10)).toEqual([
      { label: 'イン', value: '100' },
      { label: '決済', value: '99.5' },
      { label: '数量', value: '100' },
      { label: '損益', value: '−50円', pnl: -50 },
    ]);
    expect(pendingFacts(E3).map((f) => f.label)).toEqual([
      'イン（原資産）',
      '決済（原資産）',
      '足',
      '損益',
    ]);
    expect(pendingFacts(E3)[2]?.value).toBe('2 本');
    // 買い増しのインは「 / 」でつなぎ、数量は合計（0.1 + 0.2 = 0.3）
    const many: StoredTrade = {
      ...E10,
      record: {
        ...E10.record,
        entries: [
          { price: 100, quantity: 0.1 },
          { price: 101, quantity: 0.2 },
        ],
      } as StoredTrade['record'],
    };
    expect(pendingFacts(many).map((f) => f.value)).toEqual(['100 / 101', '99.5', '0.3', '−50円']);
    // 描画: インは区切りごとの塊（「 / 」の後で折れる。再レビュー N6）・数は答えのある判定のカードの静かな数と同じ形
    const facts = all([body(detail(many))], hasClass('pendingcard__fact'));
    expect(facts.map(text)).toEqual(['100 / 101', '99.5', '0.3', '−50円']);
    expect(all([facts[0] as El], hasClass('pendingcard__seg')).map(text)).toEqual(['100', '101']);
    expect(facts.every((e) => hasClass('num--quiet')(e) && !hasClass('num--row')(e))).toBe(true);
  });
  it('E2（勝ちの側）: 事実の段に損益 +30 が出る（#370・C106。オーナーの指示で損益を出す）', () => {
    const card = all([body(detail(E2))], hasClass('pendingcard__facts'))[0] as El;
    const rows = all([card], hasClass('verdict__stat')).map((e) => [
      text(all([e], (x) => x.type === 'dt')),
      text(all([e], (x) => x.type === 'dd')),
    ]);
    expect(rows.at(-1)).toEqual(['損益', '+30円']);
  });
  it('E3: 足の表は今どおり（足ごとの損益を含む事実の表）', () => {
    const d = body(detail(E3));
    expect(all([d], hasClass('legtable'))).toHaveLength(1);
    expect(all([d], hasClass('legtable__card'))).toHaveLength(2);
  });
  it('E10: 足の無い取引に足の表は無い', () => {
    expect(all([body(detail(E10))], hasClass('legtable'))).toEqual([]);
  });
});

// ── 向き・原資産の価格の無い振り返り待ち（Issue #377 の AC-13・例 E24・設計書 C108）。共有の fixture の noUnderlying ──
describe('#377 例 E24 の詳細', () => {
  const NU = (
    JSON.parse(
      fs.readFileSync(new URL('../fixtures/records/pending-review.json', import.meta.url), 'utf8'),
    ) as { noUnderlying: { body: PendingTradeRecord; snapshot: TradeSnapshot } }
  ).noUnderlying;
  const t: StoredTrade = {
    id: 'nu1',
    schemaVersion: 3,
    createdAt: 1,
    updatedAt: 1,
    snapshot: NU.snapshot,
    record: { ...NU.body, instrumentId: 'US30' },
  };
  const card = all([body(detail(t))], hasClass('pendingcard'))[0] as El;

  it('事実の段は「未入力」× 2・足 2 本・損益 +58,000円', () => {
    const facts = all([card], hasClass('pendingcard__facts'))[0] as El;
    expect(all([facts], (e) => e.type === 'dd').map(text)).toEqual([
      '未入力',
      '未入力',
      '2 本',
      '+58,000円',
    ]);
  });

  it('札の先頭に「原資産の価格」・1 行は原資産の価格も答えに要ると言う', () => {
    const asks = all([card], (e) => e.type === 'ul')[0] as El;
    expect(all([asks], (e) => e.type === 'li').map(text)).toEqual(
      ['原資産の価格', ...PENDING_ASKS].map((q) => `${q} ${PENDING_ASK_VALUE}`),
    );
    expect(all([card], (e) => e.type === 'p').map(text)).toEqual([
      '原資産の価格と LC と 2 つの質問の答えがそろうと、判定が表示されます。',
    ]);
  });

  it('詳細に「undefined」の文字が出ない', () => {
    expect(text(detail(t))).not.toContain('undefined');
  });
});
