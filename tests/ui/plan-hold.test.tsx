// 保有中の確認（Issue #7・設計書 7.1・9.2・C102）。純関数（lib/hold-form.ts・plan-form の planFacts）・タブの記憶
// （lib/plan-memory.ts と plan-controller）・hook を持たない PlanHoldView・入る前の計算の追加の欄と入口・経路。
// 例は Issue #7 の「ルールと例」（値はすべて架空）
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import type { AccountRecord, InstrumentRecord } from '../../core/record';
import { chatContextOf } from '../../ui/src/lib/chat';
import {
  clearedHoldDraft,
  HOLD_TEXT,
  type HoldDraft,
  holdQuote,
  holdStatusText,
  initialHoldDraft,
  nextGuardTimer,
  readHold,
} from '../../ui/src/lib/hold-form';
import { createPlanController } from '../../ui/src/lib/plan-controller';
import {
  PLAN_TEXT,
  type PlanContext,
  type PlanDraft,
  type PlanFacts,
  planFacts,
  readPlan,
} from '../../ui/src/lib/plan-form';
import { createPlanMemory } from '../../ui/src/lib/plan-memory';
import { Link } from '../../ui/src/lib/router';
import { hrefOf, parseRoute, screenKindOf, tabOfRoute, titleOf } from '../../ui/src/lib/routes';
import { bootStack } from '../../ui/src/lib/tab-nav';
import { PlanView } from '../../ui/src/pages/Plan';
import { atText, type HoldChoice, PlanHoldView } from '../../ui/src/pages/PlanHold';
import { closedInfoTip } from './helpers/info-tip';

// ── 架空の口座と銘柄 ──

function account(id: string, capitalYen: number | null, riskTolerancePct = 1): AccountRecord {
  return {
    id,
    name: '口座 1',
    currency: 'JPY',
    capitalYen,
    riskTolerancePct,
    capitalHistory: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

const FX1: InstrumentRecord = {
  id: 'FX1',
  name: 'FX1',
  underlyingKind: 'other',
  productForm: 'spotCfd',
  priceCurrency: 'JPY',
  multiplier: 1,
  quantityStep: 1_000,
  createdAt: 1,
  updatedAt: 1,
};

const ctxOf = (capital: number | null, tol = 1): PlanContext => ({
  accounts: [account('default', capital, tol)],
  instruments: [FX1],
});

/** 例の表の共通の計画: L 100.00 / LC 99.50 / 数量 4,000・4 時間足・崩れの条件 */
const planDraft = (over: Partial<PlanDraft> = {}): PlanDraft => ({
  accountId: 'default',
  instrumentId: 'FX1',
  side: 'L',
  entry: '100',
  lc: '99.5',
  lcNone: false,
  fx: '',
  quantity: '4000',
  timeframe: '4h',
  brokenCondition: '押し目の安値を割ったら',
  ...over,
});

function factsOf(over: Partial<PlanDraft> = {}, capital: number | null = 200_000): PlanFacts {
  const f = planFacts(planDraft(over), ctxOf(capital));
  if (!f) throw new Error('計画が成り立たない');
  return f;
}

const PLAN = factsOf();
const hold = (over: Partial<HoldDraft>, plan = PLAN) =>
  readHold({ ...initialHoldDraft(plan), ...over }, plan);

// ── 入る前の計画の引用 ──

describe('入る前の計画（planFacts・holdQuote）', () => {
  it('数と言葉を写す（入れた数量）', () => {
    expect(PLAN).toMatchObject({
      instrumentName: 'FX1',
      side: 'L',
      entry: 100,
      lc: 99.5,
      fx: 1,
      multiplier: 1,
      quantity: 4_000,
      quantitySource: 'entered',
      capitalYen: 200_000,
      timeframe: '4h',
      brokenCondition: '押し目の安値を割ったら',
    });
  });
  it('数量が空なら適正の数量（2,000 ÷ 0.5 = 4,000）', () => {
    expect(factsOf({ quantity: '' })).toMatchObject({
      quantity: 4_000,
      quantitySource: 'suggested',
    });
  });
  it('答えの出ない計画（イン・LC が無い・LC なし・向きが逆）は無し', () => {
    expect(planFacts(planDraft({ lc: '' }), ctxOf(200_000))).toBeUndefined();
    expect(planFacts(planDraft({ lcNone: true }), ctxOf(200_000))).toBeUndefined();
    expect(planFacts(planDraft({ lc: '101' }), ctxOf(200_000))).toBeUndefined();
  });
  it('引用のカード: 銘柄 · 向き・イン・LC・数量・1R（額 · %）・根拠の足・崩れの条件', () => {
    const q = holdQuote(PLAN);
    expect(q.heading).toBe('FX1 · L');
    expect(q.rows).toEqual([
      { label: 'イン', value: '100' },
      { label: 'LC', value: '99.5' },
      { label: '数量', value: '4,000' },
      { label: '1R', value: '2,000円 · 1.0%' },
      { label: '根拠の足', value: '4 時間足' },
    ]);
    expect(q.words).toBe('押し目の安値を割ったら');
    expect(holdQuote(factsOf({ quantity: '' })).rows[2]?.value).toBe('4,000（適正の数量）');
    expect(holdQuote(factsOf({ timeframe: '', brokenCondition: '  ' })).words).toBeNull();
  });
});

// ── LC を動かす（例の表 #1〜#5・#13。AC-1） ──

describe('LC を動かす', () => {
  it('#1 99.20 へ: 1.6R · 3,200円 · 1.6%・ガード「LC を広げた」と 7.1 の 1 文', () => {
    const r = hold({ lc: '99.2' });
    expect(r.risk).toBe('1.6R · 3,200円 · 1.6%');
    expect(r.note).toBeNull();
    expect(r.guard?.reasons).toEqual(['LC を広げた']);
    expect(r.guard?.riskLine).toBe(
      'LC を 99.2 にすると、この取引のリスクは 1.6R（資金の 1.6%）になります',
    );
    expect(r.guard?.afterChange).toBe(HOLD_TEXT.changedLc);
  });
  it('#2 99.70 へ: 0.6R · 1,200円 · 0.6%・ガードなし「判定には影響しません」', () => {
    const r = hold({ lc: '99.7' });
    expect(r.risk).toBe('0.6R · 1,200円 · 0.6%');
    expect(r.guard).toBeNull();
    expect(r.note).toBe('判定には影響しません');
  });
  it('#3 同じ値: ガードなし', () => {
    const r = hold({ lc: '99.5' });
    expect(r.guard).toBeNull();
    expect(r.note).toBe('判定には影響しません');
  });
  it('#4 S 100.00 / LC 100.50 を 100.80 へ: 1.6R · 3,200円 · 1.6%・ガード', () => {
    const s = factsOf({ side: 'S', lc: '100.5' });
    const r = hold({ lc: '100.8' }, s);
    expect(r.risk).toBe('1.6R · 3,200円 · 1.6%');
    expect(r.guard?.reasons).toEqual(['LC を広げた']);
  });
  it('#5 インを越えて 100.20 へ: 「この LC で切れても損失はありません」・ガードなし', () => {
    const r = hold({ lc: '100.2' });
    expect(r.risk).toBe('この LC で切れても損失はありません');
    expect(r.guard).toBeNull();
  });
  it('#13 数量・資金なし: R だけ・ガード', () => {
    const bare = { ...factsOf({ quantity: '' }, null) };
    expect(bare.quantity).toBeUndefined();
    const r = hold({ lc: '99.2' }, bare);
    expect(r.risk).toBe('1.6R');
    expect(r.guard?.reasons).toEqual(['LC を広げた']);
    expect(r.guard?.riskLine).toBe('LC を 99.2 にすると、この取引のリスクは 1.6Rになります');
  });
  it('空・読めない値は答えなし（誤りは欄に）', () => {
    expect(hold({ lc: '' })).toEqual({ errors: {}, risk: null, note: null, guard: null });
    expect(hold({ lc: 'abc' }).errors.lc).toBeDefined();
    expect(hold({ lc: 'abc' }).guard).toBeNull();
  });
});

// ── 時間足を変える（例の表 #6・#7・#14。AC-2） ──

describe('時間足を変える', () => {
  it('#6 4 時間足 → 日足: ガード「時間足を変えた」（R は出さない）', () => {
    const r = hold({ kind: 'timeframe', tfTo: '1d' });
    expect(r.guard?.reasons).toEqual(['時間足を変えた']);
    expect(r.guard?.riskLine).toBeNull();
    expect(r.guard?.afterChange).toBe(HOLD_TEXT.changedTf);
    expect(r.risk).toBeNull();
  });
  it('#7 4 時間足 → 1 時間足: ガードなし', () => {
    const r = hold({ kind: 'timeframe', tfTo: '1h' });
    expect(r.guard).toBeNull();
    expect(r.note).toBe('判定には影響しません');
  });
  it('#14 根拠の足を選んでいない計画: 入る前の足が空で、選ぶまで答えなし', () => {
    const p = factsOf({ timeframe: '' });
    expect(initialHoldDraft(p).tfFrom).toBe('');
    expect(hold({ kind: 'timeframe', tfTo: '1d' }, p)).toEqual({
      errors: {},
      risk: null,
      note: null,
      guard: null,
    });
    expect(hold({ kind: 'timeframe', tfFrom: '4h', tfTo: '1d' }, p).guard?.reasons).toEqual([
      '時間足を変えた',
    ]);
  });
});

// ── 買い増す（例の表 #8〜#12。AC-3） ──

describe('買い増す', () => {
  it('#8 99.80 × 2,000: 合計 1.3R · 2,600円 · 1.3%・ガード「ナンピン」', () => {
    const r = hold({ kind: 'add', addPrice: '99.8', addQuantity: '2000' });
    expect(r.risk).toBe('1.3R · 2,600円 · 1.3%');
    expect(r.guard?.reasons).toEqual(['ナンピン']);
    expect(r.guard?.riskLine).toBe(
      '99.8 で 2,000 追加すると、この取引のリスクは合計 1.3R（資金の 1.3%）になります',
    );
    expect(r.guard?.afterChange).toBe('負けたら B 悪い損失（ナンピン）です');
  });
  it('#9 100.40 × 2,000: 1.9R · 3,800円 · 1.9%・ガードなし', () => {
    const r = hold({ kind: 'add', addPrice: '100.4', addQuantity: '2000' });
    expect(r.risk).toBe('1.9R · 3,800円 · 1.9%');
    expect(r.guard).toBeNull();
    expect(r.note).toBe('判定には影響しません');
  });
  it('#10 100.40 × 4,000: 2.8R · 5,600円 · 2.8%・ガード「過剰リスク（2.8%）」', () => {
    const r = hold({ kind: 'add', addPrice: '100.4', addQuantity: '4000' });
    expect(r.risk).toBe('2.8R · 5,600円 · 2.8%');
    expect(r.guard?.reasons).toEqual(['過剰リスク（2.8%）']);
  });
  it('#11 LC ちょうど: 誤り「LC より上に」（S は「下に」）・答えなし', () => {
    const r = hold({ kind: 'add', addPrice: '99.5', addQuantity: '1000' });
    expect(r.errors.addPrice).toBe('追加のインは LC より上にしてください');
    expect(r.risk).toBeNull();
    expect(r.guard).toBeNull();
    const s = hold(
      { kind: 'add', addPrice: '100.5', addQuantity: '1000' },
      factsOf({ side: 'S', lc: '100.5' }),
    );
    expect(s.errors.addPrice).toBe('追加のインは LC より下にしてください');
  });
  it('#12 イン と同じ 100.00 × 2,000: 1.5R · 3,000円 · 1.5%・ガードなし', () => {
    const r = hold({ kind: 'add', addPrice: '100', addQuantity: '2000' });
    expect(r.risk).toBe('1.5R · 3,000円 · 1.5%');
    expect(r.guard).toBeNull();
  });
  it('数量が無い計画: ナンピンだけを見て、合計は出さない', () => {
    const bare = factsOf({ quantity: '' }, null);
    const r = hold({ kind: 'add', addPrice: '99.8', addQuantity: '2000' }, bare);
    expect(r.risk).toBe('数量が無いので、合計のリスクは出しません');
    expect(r.guard?.reasons).toEqual(['ナンピン']);
  });
});

// ── ガードの待ち（例の表 #15。AC-5） ──

describe('ガードの待ちの時計', () => {
  it('鍵が同じ間は数え続け、替わったら数え直し、無くなったら止める', () => {
    const t1 = nextGuardTimer(null, 'lc:lcWidened', 1_000);
    expect(t1).toEqual({ key: 'lc:lcWidened', startedAt: 1_000 });
    // 値を打ち直しても理由が同じなら数え続ける
    expect(nextGuardTimer(t1, 'lc:lcWidened', 9_000)).toBe(t1);
    expect(nextGuardTimer(t1, 'add:averagingDown', 9_000)).toEqual({
      key: 'add:averagingDown',
      startedAt: 9_000,
    });
    expect(nextGuardTimer(t1, null, 9_000)).toBeNull();
  });
  it('［思いとどまる］ は変えた値を空に戻し、種類と入る前の足は残す', () => {
    const d: HoldDraft = {
      ...initialHoldDraft(PLAN),
      kind: 'add',
      addPrice: '99.8',
      addQuantity: '1',
    };
    expect(clearedHoldDraft(d, PLAN)).toEqual({ ...initialHoldDraft(PLAN), kind: 'add' });
  });
  it('読み上げの要約: ガードは理由と 1 文、ほかはリスクと知らせ', () => {
    expect(holdStatusText(hold({ lc: '99.2' }))).toBe(
      'B 悪い損失になる変更です: LC を広げた。LC を 99.2 にすると、この取引のリスクは 1.6R（資金の 1.6%）になります',
    );
    expect(holdStatusText(hold({ lc: '99.7' }))).toBe(
      '0.6R · 1,200円 · 0.6%。判定には影響しません',
    );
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

function view(over: Partial<HoldDraft>, remaining: number, choice: HoldChoice | null = null) {
  const draft = { ...initialHoldDraft(PLAN), ...over };
  return expand(
    <PlanHoldView
      plan={PLAN}
      at={new Date(2026, 11, 1, 9, 5).getTime()}
      draft={draft}
      reading={readHold(draft, PLAN)}
      remaining={remaining}
      choice={choice}
      onUpdate={noop}
      onStay={noop}
      onChange={noop}
    />,
  );
}

describe('PlanHoldView', () => {
  it('題・先頭の 1 行・入る前に決めたことの引用（「あなたは入る前にこう書きました」）・入れた時刻', () => {
    const nodes = view({}, 0);
    const t = text(nodes);
    expect(t).toContain('保有中の確認');
    expect(t).toContain(HOLD_TEXT.lead);
    expect(text(byId(nodes, 'hold-plan') as El)).toContain('あなたは入る前にこう書きました');
    expect(text(byId(nodes, 'hold-plan') as El)).toContain('『押し目の安値を割ったら』');
    expect(t).toContain('09:05 に入れた計画');
    expect(byId(nodes, 'hold-guard')).toBeUndefined();
  });
  it('#15 ガードが出た直後: ［思いとどまる］ は押せ、［それでも変える］ は押せず残り 30 秒', () => {
    const nodes = view({ lc: '99.2' }, 30);
    const guard = byId(nodes, 'hold-guard') as El;
    expect(text(guard)).toContain('LC を広げた');
    expect(text(guard)).toContain('『押し目の安値を割ったら』');
    expect(byId(nodes, 'hold-stay')?.props.disabled).toBeFalsy();
    const change = byId(nodes, 'hold-change') as El;
    expect(change.props.disabled).toBe(true);
    expect(text(change)).toBe('それでも変える（あと 30 秒）');
  });
  it('#15 残り 1 秒は押せず、0 秒で押せる', () => {
    expect(byId(view({ lc: '99.2' }, 1), 'hold-change')?.props.disabled).toBe(true);
    const ready = byId(view({ lc: '99.2' }, 0), 'hold-change') as El;
    expect(ready.props.disabled).toBe(false);
    expect(text(ready)).toBe('それでも変える');
  });
  it('選んだ後はガードの代わりに結果の 1 行（保存しない）', () => {
    const stayed = view({}, 0, { kind: 'stayed' });
    expect(byId(stayed, 'hold-guard')).toBeUndefined();
    expect(text(byId(stayed, 'hold-done') as El)).toBe(HOLD_TEXT.stayed);
    // 押したボタンが消えるので、結果の 1 行へフォーカスを移せる（S2）
    expect(byId(stayed, 'hold-done')?.props.tabIndex).toBe(-1);
    const changed = view({ lc: '99.2' }, 0, { kind: 'changed', text: HOLD_TEXT.changedLc });
    expect(byId(changed, 'hold-guard')).toBeUndefined();
    expect(text(byId(changed, 'hold-done') as El)).toBe(HOLD_TEXT.changedLc);
  });
  it('#17 計画が無い: 案内と入る前の計算への行だけ', () => {
    const nodes = expand(
      <PlanHoldView
        plan={null}
        at={null}
        draft={null}
        reading={null}
        remaining={0}
        choice={null}
        onUpdate={noop}
        onStay={noop}
        onChange={noop}
      />,
    );
    expect(text(byId(nodes, 'hold-empty') as El)).toContain(HOLD_TEXT.empty);
    expect(
      all(
        (byId(nodes, 'hold-empty') as El).children,
        (e) => e.type === 'a' && e.props.href === '/plan',
      ),
    ).toHaveLength(1);
    expect(byId(nodes, 'hold-plan')).toBeUndefined();
    expect(byId(nodes, 'hold-kind')).toBeUndefined();
  });
  it('時刻の文字は端末の時間帯の HH:mm', () => {
    expect(atText(new Date(2026, 0, 2, 23, 59).getTime())).toBe('23:59 に入れた計画');
  });
});

// ── 入る前の計算の追加の欄・入口・タブの記憶（AC-6〜AC-8） ──

describe('入る前の計算の追加の欄と入口', () => {
  const render = (draft: PlanDraft) =>
    expand(
      <PlanView
        state={{ phase: 'ready', ctx: ctxOf(200_000), draft }}
        onUpdate={noop}
        onReload={noop}
        onRelogin={noop}
      />,
    );
  it('根拠の足（選ばないが先頭）と崩れの条件の欄がある', () => {
    const nodes = render(planDraft());
    const sel = byId(nodes, 'plan-timeframe') as El;
    expect(sel.props.value).toBe('4h');
    expect(text(all(sel.children, (e) => e.type === 'option')[0] as El)).toBe(
      PLAN_TEXT.timeframeNone,
    );
    expect((byId(nodes, 'plan-broken') as El).props.value).toBe('押し目の安値を割ったら');
  });
  it('答えが出ているときだけ保有中の確認への行', () => {
    const link = (d: PlanDraft) =>
      all(render(d), (e) => e.type === 'a' && e.props.href === '/plan/hold');
    expect(link(planDraft())).toHaveLength(1);
    expect(link(planDraft({ lc: '' }))).toHaveLength(0);
    expect(link(planDraft({ lcNone: true }))).toHaveLength(0);
  });
  it('崩れの条件は記録する画面と同じ規則（201 字・改行は誤り）で、答えは止めない', () => {
    const long = readPlan(planDraft({ brokenCondition: 'あ'.repeat(201) }), ctxOf(200_000));
    expect(long.errors.brokenCondition).toBeDefined();
    expect(long.result.kind).toBe('ok');
    expect(
      readPlan(planDraft({ brokenCondition: 'a\nb' }), ctxOf(200_000)).errors.brokenCondition,
    ).toBeDefined();
    expect(
      readPlan(planDraft({ brokenCondition: 'あ'.repeat(200) }), ctxOf(200_000)).errors,
    ).toEqual({});
    // 誤りの言葉は引用しない
    expect(planFacts(planDraft({ brokenCondition: 'a\nb' }), ctxOf(200_000))?.brokenCondition).toBe(
      '',
    );
  });
});

describe('タブの記憶（plan-memory と plan-controller）', () => {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  const makeApi =
    (calls: { path: string; method: string }[]) => async (path: string, init?: RequestInit) => {
      calls.push({ path, method: init?.method ?? 'GET' });
      if (path.startsWith('/api/trades')) return json({ items: [] });
      if (path === '/api/instruments') return json({ items: [FX1] });
      if (path === '/api/accounts') return json({ items: [account('default', 200_000)] });
      return new Response('', { status: 404 });
    };

  it('#16 打った値を記憶に写し、もう一度開くとその値で開く（GET だけ）', async () => {
    const calls: { path: string; method: string }[] = [];
    const memory = createPlanMemory();
    const a = createPlanController({ api: makeApi(calls), memory, now: () => 5_000 });
    await a.load();
    a.update('entry', '100');
    a.update('lc', '99.5');
    a.update('timeframe', '4h');
    a.update('brokenCondition', '押し目の安値を割ったら');
    a.dispose();
    expect(memory.get()?.at).toBe(5_000);
    expect(memory.get()?.draft).toMatchObject({
      entry: '100',
      lc: '99.5',
      timeframe: '4h',
      brokenCondition: '押し目の安値を割ったら',
    });
    // 画面を離れて戻る = 新しい controller
    const b = createPlanController({ api: makeApi(calls), memory });
    await b.load();
    const s = b.getState();
    expect(s.phase === 'ready' && s.draft.entry).toBe('100');
    expect(s.phase === 'ready' && s.draft.brokenCondition).toBe('押し目の安値を割ったら');
    expect(calls.every((x) => x.method === 'GET')).toBe(true);
    // 引用できる計画になる
    const memo = memory.get();
    expect(memo && planFacts(memo.draft, memo.ctx)).toMatchObject({
      entry: 100,
      lc: 99.5,
      timeframe: '4h',
    });
  });
  it('#17 ログアウト（記憶を空にする）の後は初めの下書き', async () => {
    const memory = createPlanMemory();
    const a = createPlanController({ api: makeApi([]), memory });
    await a.load();
    a.update('entry', '100');
    memory.clear();
    expect(memory.get()).toBeNull();
    const b = createPlanController({ api: makeApi([]), memory });
    await b.load();
    const s = b.getState();
    expect(s.phase === 'ready' && s.draft.entry).toBe('');
  });
  it('記憶を渡さなければ今までどおり（画面を離れたら消える）', async () => {
    const a = createPlanController({ api: makeApi([]) });
    await a.load();
    a.update('entry', '100');
    const b = createPlanController({ api: makeApi([]) });
    await b.load();
    const s = b.getState();
    expect(s.phase === 'ready' && s.draft.entry).toBe('');
  });
});

describe('経路', () => {
  const opts = { dev: false };
  it('/plan/hold はホームのタブの次の画面で、印の無い起動は ホーム → 入る前の計算 の上に積む', () => {
    const r = parseRoute('/plan/hold', opts);
    expect(r).toEqual({ name: 'planHold' });
    if (!r) return;
    expect(hrefOf(r)).toBe('/plan/hold');
    expect(titleOf(r)).toBe('保有中の確認 — 損失ノート');
    expect(tabOfRoute(r)).toBe('home');
    expect(screenKindOf(r)).toBe('push');
    expect(bootStack('/plan/hold', opts)).toEqual(['/', '/plan', '/plan/hold']);
  });
  it('会話の文脈は入る前の計算の画面として送る（画面の名前を足さない）', () => {
    expect(chatContextOf({ name: 'planHold' })).toEqual({ screen: 'plan' });
  });
});

// ── 許容リスクが 2% を超える口座（#7 のレビュー B1。#6 の B1 と同じ境 = core の OVER_RISK_PCT） ──

describe('許容リスク 3% の口座（資金 200,000 円・L 100.00 / 99.50）', () => {
  const facts3 = (over: Partial<PlanDraft>) => {
    const f = planFacts(planDraft(over), ctxOf(200_000, 3));
    if (!f) throw new Error('計画が成り立たない');
    return f;
  };
  it('数量が空: 適正の数量 12,000（3.0%）ではなく、入る前の計算が勧めた 2% に収まる数量 8,000（4,000 円 · 2.0%）を前提にする', () => {
    const f = facts3({ quantity: '' });
    expect(f).toMatchObject({ quantity: 8_000, quantitySource: 'capped' });
    const q = holdQuote(f);
    expect(q.rows[2]).toEqual({ label: '数量', value: '8,000（2% に収まる数量）' });
    expect(q.rows[3]).toEqual({ label: '1R', value: '4,000円 · 2.0%' });
    // ちょうど 2% は過剰でない
    expect(q.over).toBeNull();
  });
  it('8,000 で入って 100.50 × 2,000 買い増す: 4,000 + 1.0 × 2,000 = 6,000 円 = 1.5R · 3.0%・ガード「過剰リスク（3.0%）」', () => {
    const f = facts3({ quantity: '8000' });
    const r = hold({ kind: 'add', addPrice: '100.5', addQuantity: '2000' }, f);
    expect(r.risk).toBe('1.5R · 6,000円 · 3.0%');
    expect(r.guard?.reasons).toEqual(['過剰リスク（3.0%）']);
  });
  it('12,000 で入った計画（6,000 円 · 3.0%）: 引用に段 B の「過剰リスク（3.0%）」、ガードの無い変更は「判定には影響しません」と言わない', () => {
    const f = facts3({ quantity: '12000' });
    expect(holdQuote(f).over).toBe('過剰リスク（3.0%）');
    const add = hold({ kind: 'add', addPrice: '100.4', addQuantity: '1000' }, f);
    expect(add.guard).toBeNull();
    expect(add.note).toBe('入る前の計画がすでに過剰リスク（3.0%）です');
    expect(hold({ lc: '99.7' }, f).note).toBe('入る前の計画がすでに過剰リスク（3.0%）です');
    expect(hold({ kind: 'timeframe', tfTo: '1h' }, f).note).toBe(
      '入る前の計画がすでに過剰リスク（3.0%）です',
    );
    const nodes = view2(f);
    expect(text(byId(nodes, 'hold-plan-over') as El)).toContain('過剰リスク（3.0%）');
  });
  it('提案が 0 で数量が空（最小の数量でも許容を超える）: 買い増しは「過剰リスクは確認できません」（判定には影響しません、と言わない。S1）', () => {
    // 許容 1%・L 100 / 90: 2,000 ÷ 10 = 200 → 刻み 1,000 に満たず 0
    const f = factsOf({ quantity: '', lc: '90' });
    expect(f.quantity).toBeUndefined();
    const r = hold({ kind: 'add', addPrice: '100.4', addQuantity: '5000' }, f);
    expect(r.note).toBe('数量か資金が無いので、過剰リスクは確認できません');
    expect(r.guard).toBeNull();
  });
});

function view2(plan: PlanFacts) {
  const draft = initialHoldDraft(plan);
  return expand(
    <PlanHoldView
      plan={plan}
      at={null}
      draft={draft}
      reading={readHold(draft, plan)}
      remaining={0}
      choice={null}
      onUpdate={noop}
      onStay={noop}
      onChange={noop}
    />,
  );
}
