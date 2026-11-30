// 入る前の計算の画面（Issue #6・設計書 7.4・9.2・C100）。純関数（lib/plan-form.ts）・通信と状態（lib/plan-controller.ts）・
// hook を持たない PlanView・経路とホームの入口。例は Issue #6 の「ルールと例」（値はすべて架空）
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import type { AccountRecord, InstrumentRecord, StoredTrade } from '../../core/record';
import { HomeHead } from '../../ui/src/components/HomeCards';
import { createPlanController, type PlanState } from '../../ui/src/lib/plan-controller';
import {
  initialPlanDraft,
  PLAN_TEXT,
  type PlanContext,
  type PlanDraft,
  planInstruments,
  readPlan,
} from '../../ui/src/lib/plan-form';
import { Link } from '../../ui/src/lib/router';
import { hrefOf, parseRoute, screenKindOf, tabOfRoute, titleOf } from '../../ui/src/lib/routes';
import { bootStack } from '../../ui/src/lib/tab-nav';
import { PlanView } from '../../ui/src/pages/Plan';
import { closedInfoTip } from './helpers/info-tip';

// ── 架空の口座と銘柄 ──

function account(id: string, capitalYen: number | null, currency = 'JPY'): AccountRecord {
  return {
    id,
    name: id === 'default' ? '口座 1' : `口座 ${id}`,
    currency,
    capitalYen,
    riskTolerancePct: 1,
    capitalHistory: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

function instrument(
  id: string,
  multiplier: number,
  quantityStep: number,
  priceCurrency: string | null,
  productForm: InstrumentRecord['productForm'] = 'spotCfd',
): InstrumentRecord {
  return {
    id,
    name: id,
    underlyingKind: 'other',
    productForm,
    priceCurrency,
    multiplier,
    quantityStep,
    createdAt: 1,
    updatedAt: 1,
  };
}

const FX1 = instrument('FX1', 1, 1_000, 'JPY');
const USD = instrument('USD-IDX', 1, 0.1, 'USD');
const FUT = instrument('FUT', 100, 1, 'JPY', 'future');
const SMALL = instrument('SMALL', 1_000, 0.1, 'JPY');
const UNSET = instrument('UNSET', 1, 1_000, null);
const OPT = instrument('IDX-OP', 1_000, 1, 'JPY', 'option');

const ctxOf = (capital: number | null, list: readonly InstrumentRecord[] = [FX1]): PlanContext => ({
  accounts: [account('default', capital)],
  instruments: list,
});

const draftOf = (over: Partial<PlanDraft>): PlanDraft => ({
  accountId: 'default',
  instrumentId: 'FX1',
  side: 'L',
  entry: '',
  lc: '',
  lcNone: false,
  fx: '',
  quantity: '',
  timeframe: '',
  brokenCondition: '',
  ...over,
});

const ok = (d: PlanDraft, ctx: PlanContext) => {
  const r = readPlan(d, ctx).result;
  if (r.kind !== 'ok') throw new Error(`ok でない: ${r.kind}`);
  return r;
};

describe('提案の数量とリスク（例の表 #1〜#6・#12。AC-1）', () => {
  it('#1 L 100.00 / 99.50 → 提案 4,000・2,000円 · 1.0%', () => {
    const r = ok(draftOf({ entry: '100.00', lc: '99.50' }), ctxOf(200_000));
    expect(r.suggested).toEqual({ quantity: '4,000', risk: '2,000円 · 1.0%', over: false });
    expect(r.noCapital).toBe(false);
  });
  it('#2 S 100.00 / 100.50 → 提案 4,000', () => {
    const r = ok(draftOf({ side: 'S', entry: '100', lc: '100.5' }), ctxOf(200_000));
    expect(r.suggested?.quantity).toBe('4,000');
    expect(r.suggested?.risk).toBe('2,000円 · 1.0%');
  });
  it('#3 USD 建て・為替 150 → 提案 2・3,000円 · 1.0%', () => {
    const d = draftOf({ instrumentId: USD.id, entry: '5000.0', lc: '4990.0', fx: '150' });
    const ctx = ctxOf(300_000, [USD]);
    expect(readPlan(d, ctx).fxShown).toBe(true);
    expect(readPlan(d, ctx).fxLabel).toBe('為替（1 USD = 円）');
    const r = ok(d, ctx);
    expect(r.suggested).toEqual({ quantity: '2', risk: '3,000円 · 1.0%', over: false });
  });
  it('#4 乗数 100 → 提案 1・10,000円 · 1.0%', () => {
    const d = draftOf({ instrumentId: FUT.id, entry: '38000', lc: '37900' });
    const r = ok(d, ctxOf(1_000_000, [FUT]));
    expect(r.suggested).toEqual({ quantity: '1', risk: '10,000円 · 1.0%', over: false });
  });
  it('#5 刻みに満たない → 提案 0・最小の 1 のリスク 10,000円 · 2.0%（過剰でない）', () => {
    const d = draftOf({ instrumentId: FUT.id, entry: '38000', lc: '37900' });
    const r = ok(d, ctxOf(500_000, [FUT]));
    expect(r.suggested?.quantity).toBe('0');
    expect(r.minimum).toEqual({ quantity: '1', risk: '10,000円 · 2.0%', over: false });
  });
  it('#6 小数の刻み → 提案 0.3', () => {
    const d = draftOf({ instrumentId: SMALL.id, entry: '100', lc: '90' });
    expect(ok(d, ctxOf(300_000, [SMALL])).suggested?.quantity).toBe('0.3');
  });
  it('#12 価格の通貨が未設定 → 為替 1 で #1 と同じ・未設定の 1 行', () => {
    const d = draftOf({ instrumentId: UNSET.id, entry: '100', lc: '99.5' });
    const ctx = ctxOf(200_000, [UNSET]);
    expect(readPlan(d, ctx).fxShown).toBe(false);
    expect(readPlan(d, ctx).currencyNote).toBe(PLAN_TEXT.unsetCurrency);
    expect(ok(d, ctx).suggested?.quantity).toBe('4,000');
  });
});

describe('入れた数量のリスク（例の表 #7・#13。AC-2）', () => {
  it('#7 数量 10,000 → 5,000円 · 2.5%・過剰リスク', () => {
    const r = ok(draftOf({ entry: '100', lc: '99.5', quantity: '10,000' }), ctxOf(200_000));
    expect(r.entered).toEqual({ quantity: '10,000', risk: '5,000円 · 2.5%', over: true });
    expect(r.suggested?.quantity).toBe('4,000');
  });
  it('#13 ちょうど 2% は過剰でない → 20,000円 · 2.0%', () => {
    const d = draftOf({ instrumentId: FUT.id, entry: '38000', lc: '37800', quantity: '1' });
    expect(ok(d, ctxOf(1_000_000, [FUT])).entered).toEqual({
      quantity: '1',
      risk: '20,000円 · 2.0%',
      over: false,
    });
  });
});

describe('許容リスクが 2% を超える口座（レビュー B1・C8）', () => {
  const ctx3: PlanContext = {
    accounts: [{ ...account('default', 200_000), riskTolerancePct: 3 }],
    instruments: [FX1],
  };
  it('3%: 適正の数量 12,000 は 3.0% で過剰・2% に収まる数量 8,000', () => {
    const r = ok(draftOf({ entry: '100', lc: '99.5' }), ctx3);
    expect(r.suggested).toEqual({ quantity: '12,000', risk: '6,000円 · 3.0%', over: true });
    expect(r.capped).toEqual({ quantity: '8,000', risk: '4,000円 · 2.0%', over: false });
  });
  it('画面: 段 B の「過剰リスク」・許容リスクの 1 行・2% に収まる数量', () => {
    const nodes = render(ready(draftOf({ entry: '100', lc: '99.5' }), ctx3));
    const s = byId(nodes, 'plan-suggested');
    expect(s && text(s)).toContain(PLAN_TEXT.over);
    expect(s && text(s)).toContain(PLAN_TEXT.overTolerance);
    expect(s && all([s], (e) => String(e.props.class ?? '').includes('badge--break'))).toHaveLength(
      1,
    );
    const c = byId(nodes, 'plan-capped');
    expect(c && text(c)).toContain('2% に収まる数量 8,000（リスク 4,000円 · 2.0%）');
    expect(text(byId(nodes, 'plan-status') ?? [])).toContain('過剰リスク');
  });
  it('1% の口座では出さない', () => {
    const nodes = render(ready(draftOf({ entry: '100', lc: '99.5' })));
    expect(byId(nodes, 'plan-capped')).toBeUndefined();
    expect(text(byId(nodes, 'plan-suggested') ?? [])).not.toContain(PLAN_TEXT.over);
  });
});

describe('読み上げの要約と 0 の行（レビュー N1・N3）', () => {
  it('適正の数量が 0 なら「リスク 0円」を出さない', () => {
    const d = draftOf({ instrumentId: FUT.id, entry: '38000', lc: '37900' });
    const nodes = render(ready(d, ctxOf(500_000, [FUT])));
    expect(text(byId(nodes, 'plan-suggested') ?? [])).not.toContain('リスク');
    expect(text(byId(nodes, 'plan-too-small') ?? [])).toContain('数量 1 のリスク 10,000円 · 2.0%');
  });
  it('要約は 1 文（押せる行を含めない）', () => {
    const nodes = render(ready(draftOf({ entry: '100', lc: '99.5' }), ctxOf(null)));
    const st = byId(nodes, 'plan-status');
    expect(st?.props.role).toBe('status');
    expect(text(st ?? [])).toBe(PLAN_TEXT.noCapital);
    expect(all(nodes, (e) => e.props.role === 'status')).toHaveLength(1);
  });
});

describe('出さないとき（例の表 #8〜#11。AC-3〜AC-5）', () => {
  it('#8 LC なし → 極悪な損失の候補（値を打ってあっても）', () => {
    const v = readPlan(draftOf({ entry: '100', lc: '99.5', lcNone: true }), ctxOf(200_000));
    expect(v.result).toEqual({ kind: 'noLc' });
    expect(v.errors).toEqual({});
  });
  it('#9 LC の向きが逆 → 提案なし・LC の欄に誤り（L・S）', () => {
    const l = readPlan(draftOf({ entry: '100', lc: '100.5' }), ctxOf(200_000));
    expect(l.result.kind).toBe('invalid');
    expect(l.errors.lc).toBe('ロングの LC はインより下にしてください');
    const s = readPlan(draftOf({ side: 'S', entry: '100', lc: '99.5' }), ctxOf(200_000));
    expect(s.errors.lc).toBe('ショートの LC はインより上にしてください');
    const eq = readPlan(draftOf({ entry: '100', lc: '100' }), ctxOf(200_000));
    expect(eq.errors.lc).toBe('ロングの LC はインより下にしてください');
  });
  it('#10 資金が未設定 → 提案と % なし・1R の額だけ', () => {
    const r = ok(draftOf({ entry: '100', lc: '99.5', quantity: '4000' }), ctxOf(null));
    expect(r.noCapital).toBe(true);
    expect(r.suggested).toBeUndefined();
    expect(r.entered).toEqual({ quantity: '4,000', risk: '2,000円', over: false });
  });
  it('#11 外貨建てで為替が空 → 為替を入れると計算します', () => {
    const d = draftOf({ instrumentId: USD.id, entry: '5000', lc: '4990' });
    expect(readPlan(d, ctxOf(300_000, [USD])).result).toEqual({ kind: 'needFx' });
  });
  it('イン・LC が空 → 何も出さない（誤りも出さない）', () => {
    const v = readPlan(draftOf({ entry: '100' }), ctxOf(200_000));
    expect(v.result).toEqual({ kind: 'empty' });
    expect(v.errors).toEqual({});
  });
  it('読めない・0 以下の値は欄の誤り', () => {
    const v = readPlan(draftOf({ entry: 'abc', lc: '0', quantity: '-1' }), ctxOf(200_000));
    expect(v.result.kind).toBe('invalid');
    expect(v.errors.entry).toBe('数値を入力してください（例: 100.5）');
    expect(v.errors.lc).toBe('0 より大きい数値を入力してください');
    expect(v.errors.quantity).toBe('0 より大きい数値を入力してください');
  });
  it('外貨の口座では金額をその通貨で書く', () => {
    const ctx: PlanContext = { accounts: [account('default', 2_000, 'USD')], instruments: [USD] };
    const r = ok(draftOf({ instrumentId: USD.id, entry: '100', lc: '99.5' }), ctx);
    // 20 USD ÷ 0.5 = 40 → 刻み 0.1 → 40
    expect(r.suggested).toEqual({ quantity: '40', risk: '20.00 USD · 1.0%', over: false });
  });
});

describe('銘柄の選択肢と既定（AC-9）', () => {
  it('オプションの形の銘柄は出さない・名前の順', () => {
    expect(planInstruments([OPT, USD, FX1]).map((i) => i.id)).toEqual(['FX1', 'USD-IDX']);
    const v = readPlan(draftOf({ instrumentId: OPT.id }), ctxOf(200_000, [OPT]));
    expect(v.instruments).toEqual([]);
    expect(v.result).toEqual({ kind: 'noInstrument' });
  });
  it('既定 = 最後に記録した取引の口座と銘柄（オプションなら一覧の先頭）', () => {
    const trade = (id: string, instrumentId: string, createdAt: number, accountId?: string) =>
      ({
        id,
        createdAt,
        record: { instrumentId, ...(accountId ? { accountId } : {}) },
      }) as unknown as StoredTrade;
    const ctx: PlanContext = {
      accounts: [account('default', 1), account('b', 1)],
      instruments: [FX1, USD, OPT],
    };
    const d = initialPlanDraft([trade('t1', USD.id, 5, 'b')], ctx);
    expect(d).toMatchObject({ accountId: 'b', instrumentId: USD.id, side: 'L', entry: '', lc: '' });
    expect(initialPlanDraft([trade('t2', OPT.id, 5)], ctx).instrumentId).toBe(FX1.id);
    expect(initialPlanDraft([], ctx)).toMatchObject({ accountId: 'default', instrumentId: FX1.id });
  });
});

// ── 描画（部品は関数として展開する。DOM を使わない） ──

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
const byId = (nodes: Node[], id: string) => all(nodes, (e) => e.props.id === id)[0];
const noop = () => {};

function render(state: PlanState): Node[] {
  return expand(<PlanView state={state} onUpdate={noop} onReload={noop} onRelogin={noop} />);
}
const ready = (draft: PlanDraft, ctx = ctxOf(200_000)): PlanState => ({
  phase: 'ready',
  ctx,
  draft,
});

describe('PlanView', () => {
  it('題と先頭の 1 行（保存しない）', () => {
    const t = text(render(ready(draftOf({}))));
    expect(t).toContain('入る前の計算');
    expect(t).toContain(PLAN_TEXT.lead);
    expect(t).toContain(PLAN_TEXT.empty);
  });
  it('#1 提案の数量とリスクを出す', () => {
    const nodes = render(ready(draftOf({ entry: '100', lc: '99.5' })));
    const s = byId(nodes, 'plan-suggested');
    expect(s && text(s)).toContain('4,000');
    expect(s && text(s)).toContain('リスク 2,000円 · 1.0%');
  });
  it('#8 LC なし: 段 C のバッジと知らせ、提案の数は無い（AC-3）', () => {
    const nodes = render(ready(draftOf({ entry: '100', lcNone: true })));
    const w = byId(nodes, 'plan-no-lc');
    expect(w && text(w)).toContain(PLAN_TEXT.noLc);
    expect(w && all([w], (e) => String(e.props.class ?? '').includes('badge--worst'))).toHaveLength(
      1,
    );
    expect(byId(nodes, 'plan-suggested')).toBeUndefined();
    const toggle = byId(nodes, 'plan-lc-none');
    expect(toggle?.props['aria-pressed']).toBe('true');
  });
  it('#7 過剰リスク: 段 B のバッジと「過剰リスク」', () => {
    const nodes = render(ready(draftOf({ entry: '100', lc: '99.5', quantity: '10000' })));
    const e = byId(nodes, 'plan-entered');
    expect(e && text(e)).toContain('数量 10,000 のリスク 5,000円 · 2.5%');
    expect(e && text(e)).toContain(PLAN_TEXT.over);
    expect(e && all([e], (x) => String(x.props.class ?? '').includes('badge--break'))).toHaveLength(
      1,
    );
  });
  it('#9 LC の誤りの間は答えを出さない（AC-4）', () => {
    const nodes = render(ready(draftOf({ entry: '100', lc: '101' })));
    expect(text(nodes)).toContain('ロングの LC はインより下にしてください');
    expect(byId(nodes, 'plan-suggested')).toBeUndefined();
    expect(text(nodes)).not.toContain(PLAN_TEXT.empty);
  });
  it('#10 資金が未設定: 知らせと口座の画面への行（AC-5）', () => {
    const nodes = render(ready(draftOf({ entry: '100', lc: '99.5' }), ctxOf(null)));
    const n = byId(nodes, 'plan-no-capital');
    expect(n && text(n)).toContain(PLAN_TEXT.noCapital);
    expect(all(nodes, (e) => e.type === 'a' && e.props.href === '/settings/accounts')).toHaveLength(
      1,
    );
    expect(byId(nodes, 'plan-suggested')).toBeUndefined();
  });
  it('#11 為替の欄（外貨建てだけ）と知らせ', () => {
    const nodes = render(
      ready(draftOf({ instrumentId: USD.id, entry: '5000', lc: '4990' }), ctxOf(300_000, [USD])),
    );
    expect(byId(nodes, 'plan-fx')).toBeDefined();
    expect(text(nodes)).toContain(PLAN_TEXT.needFx);
    expect(byId(render(ready(draftOf({}))), 'plan-fx')).toBeUndefined();
  });
  it('読み込み中・読めない', () => {
    expect(text(render({ phase: 'loading' }))).toContain('読み込んでいます');
    const f = render({ phase: 'failed', text: 'x', auth: false });
    expect(text(f)).toContain('再読み込み');
  });
});

// ── 通信: 読むだけ（AC-8） ──

describe('plan-controller', () => {
  it('読み込み（GET 3 本）だけを送り、打っても要求を送らない', async () => {
    const calls: { path: string; method: string }[] = [];
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    const api = async (path: string, init?: RequestInit) => {
      calls.push({ path, method: init?.method ?? 'GET' });
      if (path.startsWith('/api/trades')) return json({ items: [] });
      if (path === '/api/instruments') return json({ items: [FX1, OPT] });
      if (path === '/api/accounts') return json({ items: [account('default', 200_000)] });
      return new Response('', { status: 404 });
    };
    const c = createPlanController({ api });
    await c.load();
    const s = c.getState();
    expect(s.phase).toBe('ready');
    c.update('entry', '100');
    c.update('lc', '99.5');
    c.update('quantity', '10000');
    c.update('lcNone', true);
    const after = c.getState();
    expect(after.phase === 'ready' && after.draft.entry).toBe('100');
    expect(calls).toHaveLength(3);
    expect(calls.every((x) => x.method === 'GET')).toBe(true);
    expect(calls.map((x) => x.path).sort()).toEqual([
      '/api/accounts',
      '/api/instruments',
      '/api/trades?order=created&limit=1',
    ]);
  });
  it('読めなければ失敗の文（ログインが切れたら auth）', async () => {
    const c = createPlanController({ api: async () => new Response('', { status: 500 }) });
    await c.load();
    expect(c.getState()).toMatchObject({ phase: 'failed', auth: false });
    const d = createPlanController({ api: async () => new Response('', { status: 401 }) });
    await d.load();
    expect(d.getState()).toMatchObject({ phase: 'failed', auth: true });
  });
});

// ── 経路とホームの入口（AC-7・KEEP-3） ──

describe('経路と入口', () => {
  const opts = { dev: false };
  it('/plan はホームのタブの次の画面', () => {
    const r = parseRoute('/plan', opts);
    expect(r).toEqual({ name: 'plan' });
    if (!r) return;
    expect(hrefOf(r)).toBe('/plan');
    expect(titleOf(r)).toBe('入る前の計算 — 損失ノート');
    expect(tabOfRoute(r)).toBe('home');
    expect(screenKindOf(r)).toBe('push');
    // 印の無い起動（URL を直接開いた）はホームの上に積む = 戻るでホーム
    expect(bootStack('/plan', opts)).toEqual(['/', '/plan']);
  });
  it('ホームの見出しの行に入る前の計算へのボタン（読み上げの名前つき）', () => {
    const nodes = expand(<HomeHead today="12月1日（火）" />);
    const a = all(nodes, (e) => e.type === 'a' && e.props.href === '/plan');
    expect(a).toHaveLength(1);
    expect(a[0]?.props['aria-label']).toBe('入る前の計算');
  });
  it('真ん中の ［＋ 記録］ は記録する画面のまま（KEEP-3）', async () => {
    const { RECORD_ENTRY } = await import('../../ui/src/lib/routes');
    expect(RECORD_ENTRY.href).toBe('/record');
  });
});
