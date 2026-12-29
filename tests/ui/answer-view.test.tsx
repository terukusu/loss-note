// 振り返り待ちに答えを入れる 1 件の画面の描画（#370・設計書 C106 の契約 E・AC-3・AC-5・AC-6・AC-7）。DOM のライブラリを使わず、
// hook を持たない View を要素の木に展開して見る。値はすべて架空
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import { factPnlYen } from '../../core/pending-facts';
import type {
  InstrumentRecord,
  PendingTradeRecord,
  StoredTrade,
  TradeRecord,
} from '../../core/record';
import {
  FIXED_ENTRIES_ID,
  FIXED_ENTRIES_NOTE,
  LC_LATE_ID,
} from '../../ui/src/components/TradeFields';
import { CHART_PRICE_NOTE, CHART_PRICE_NOTE_ID } from '../../ui/src/lib/chart-price';
import {
  ANSWER_DELETED,
  ANSWER_TAKEN,
  createEditController,
  type EditState,
} from '../../ui/src/lib/edit-controller';
import { answerHeading } from '../../ui/src/lib/edit-screen';
import type { EmotionState } from '../../ui/src/lib/emotion-controller';
import { Link } from '../../ui/src/lib/router';
import {
  ANSWER_NEXT_ID,
  ANSWER_SAVED_TEXT,
  ANSWER_SUBMIT_ID,
  type AnswerFlow,
  answerFactPnl,
  blockedView,
  flowOf,
  TradeAnswerView,
  type TradeAnswerViewProps,
} from '../../ui/src/pages/TradeAnswer';
import { notFoundState } from '../../ui/src/pages/TradeDetail';
import { defaultAccount } from './helpers/accounts';
import { createFakeApi } from './helpers/fake-api';
import { closedInfoTip } from './helpers/info-tip';
import { pendingOf, SNAP_1M, stored, T_1110, US30 } from './helpers/trade-examples';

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
const byId = (tree: Node[], id: string) => all(tree, (e) => e.props.id === id)[0];
const noop = () => {};

/** E1（L・イン 100・決済 99・数量 1・明細の損益なし）と E6 相当の勝ち（決済 101・取り込み） */
const exit = (price: number) => ({
  time: T_1110,
  price,
  orderType: 'unknown' as const,
  reason: 'other' as const,
  gapSlip: 'unanswered' as const,
});
/** 価格の通貨が口座と同じ（円）= 価格と数量から損益が出る */
const SNAP_JPY = { ...SNAP_1M, instrument: { ...SNAP_1M.instrument, priceCurrency: 'JPY' } };
const P_LOSS = pendingOf(
  stored(
    'e1',
    { statementPnlYen: undefined, entries: [{ price: 100, quantity: 1 }], exit: exit(99) },
    { snapshot: SNAP_JPY },
  ),
);
const P_WIN = pendingOf(
  stored(
    'e6',
    {
      statementPnlYen: undefined,
      source: 'import',
      entries: [{ price: 100, quantity: 1 }],
      exit: exit(101),
    } as unknown as Partial<TradeRecord>,
    { snapshot: SNAP_JPY },
  ),
);

async function open(t: StoredTrade) {
  const fake = createFakeApi({
    trades: [t],
    instruments: [US30],
    accounts: [defaultAccount(1_000_000)],
  });
  const c = createEditController({
    api: fake.api,
    id: t.id,
    mode: 'answer',
    prepare: async () => ({ ok: false, reason: 'decode' }) as never,
    preview: async () => {
      throw new Error('使わない');
    },
  });
  await c.load();
  return { c, fake };
}

const FLOW: AnswerFlow = { progress: '1 / 3 件', label: '次へ（残り 2 件）', onNext: noop };

function view(state: EditState, over: Partial<TradeAnswerViewProps> = {}): Node[] {
  return expand(
    <TradeAnswerView
      id={state.trade?.id ?? 'x'}
      state={state}
      flow={FLOW}
      hidden={new Set()}
      notFound={notFoundState()}
      onUpdate={noop}
      onSave={noop}
      onReload={noop}
      onRelogin={noop}
      onCancel={noop}
      {...over}
    />,
  );
}

describe('契約 E: 1 件の画面', () => {
  it('上の帯: ✕・題「どの取引か」・進み具合・読み上げ', async () => {
    const { c } = await open(P_LOSS);
    const tree = view(c.getState());
    const h1 = all(tree, (e) => e.type === 'h1')[0] as El;
    expect(text(h1)).toBe('US30 · L');
    expect(h1.props['aria-label']).toBe('US30 L の振り返り待ちに答えを入れる');
    expect(text(all(tree, (e) => String(e.props.class ?? '').includes('appbar__sub')))).toBe(
      '1 / 3 件',
    );
    expect(all(tree, (e) => e.props['aria-label'] === 'キャンセル')).toHaveLength(1);
  });

  it('AC-3: LC の欄は空で、LC を入る前に決めていたかの問いが無い・主のボタンは ［保存］（記録済みの取引に答えを足すだけ。デザインレビュー 6）', async () => {
    const { c } = await open(P_LOSS);
    const tree = view(c.getState());
    const lc = byId(tree, 'record-lc') as El;
    expect(lc.props.value).toBe('');
    const s = text(tree);
    expect(s).not.toContain('入る前に決めていましたか');
    expect(text(byId(tree, ANSWER_SUBMIT_ID) as El)).toBe('保存');
    // LC の根拠・決済の理由・「今の値と比べる」は出さない
    expect(s).not.toContain('今の値と比べる');
    expect(s).not.toContain('LC の根拠');
  });

  it.each([
    ['負け（E1）', P_LOSS, '損益 −1円'],
    ['勝ち（E6）', P_WIN, '損益 +1円'],
  ] as const)('AC-5: %s の要約の 3 行目に損益（答えに依らない計算の値）', async (_n, t, want) => {
    const { c } = await open(t);
    const pnl = answerFactPnl(c);
    expect(pnl).toBe(factPnlYen(t));
    const tree = view(c.getState(), pnl === undefined ? {} : { factPnl: pnl });
    const card = text(all(tree, (e) => String(e.props.class ?? '').includes('rstmt__card--sum')));
    expect(card).toContain(want);
    // 答えを入れても同じ値
    c.update({ type: 'fill', values: { lc: '98.0', lcMove: 'none', timeframeChange: 'none' } });
    expect(answerFactPnl(c)).toBe(pnl);
  });

  it('明細の損益があればその値（「明細の損益」）で、計算の値は出さない', async () => {
    const t = pendingOf(
      stored('s1', {
        statementPnlYen: -50,
        entries: [{ price: 100, quantity: 1 }],
        exit: exit(99),
      }),
    );
    const { c } = await open(t);
    expect(answerFactPnl(c)).toBeUndefined();
    expect(text(view(c.getState()))).toContain('明細の損益');
  });
});

describe('保存の後（AC-6・AC-7）', () => {
  const emotion: EmotionState = {
    selected: [],
    saved: [],
    opened: [],
    sending: false,
    error: null,
  };

  it('判定のカード・主のボタン・心理のシートの下のボタンが流れの主のボタン', async () => {
    const { c } = await open(P_LOSS);
    c.update({ type: 'fill', values: { lc: '99.0', lcMove: 'none', timeframeChange: 'none' } });
    await c.save();
    const s = c.getState();
    expect(s.phase).toBe('saved');
    const tree = view(s, {
      emotion,
      sheet: { kind: 'emotion' },
      emotionShort: { candidates: [], expanded: false, onMore: noop },
    });
    expect(text(byId(tree, ANSWER_NEXT_ID) as El)).toBe('次へ（残り 2 件）');
    expect(text(tree)).toContain(ANSWER_SAVED_TEXT);
    expect(text(tree)).not.toContain('記録しました');
    expect(text(tree)).toContain('A いい損失');
    // 心理のシートの題も「保存しました」
    const sheetTitle = all(
      all(tree, (e) => e.props.id === 'answer-emotion-sheet'),
      (e) => e.type === 'h2',
    ).map(text);
    expect(sheetTitle).toContain(ANSWER_SAVED_TEXT);
    // シートの下のボタン（閉じる）の文字も同じ
    const sheet = all(tree, (e) => e.props.id === 'answer-emotion-sheet')[0] as El;
    const buttons = all([sheet], (e) => e.type === 'button').map(text);
    expect(buttons).toContain('次へ（残り 2 件）');
    // 心理を選んでいなくても流れの主の重さ（見直し 3）
    const close = all(
      [sheet],
      (e) => e.type === 'button' && text(e) === '次へ（残り 2 件）',
    )[0] as El;
    expect(String(close.props.class)).toContain('btn--primary');
    // 保存の後は ［保存］ を描かない
    expect(byId(tree, ANSWER_SUBMIT_ID)).toBeUndefined();
  });

  it('最後の 1 件の後は ［完了］', async () => {
    const { c } = await open(P_LOSS);
    c.update({ type: 'fill', values: { lc: '99.0', lcMove: 'none', timeframeChange: 'none' } });
    await c.save();
    const f = flowOf(
      { phase: 'ready', items: [], truncated: false },
      { id: 'e1', done: 2, hidden: new Set(), saved: true },
    );
    expect(f).toEqual({
      progress: '3 / 3 件',
      ratio: 1,
      label: '完了',
      next: null,
      cleared: '振り返り待ちにすべて答えを入れました（3 件）',
    });
    const tree = view(c.getState(), {
      flow: { progress: f.progress, label: f.label, cleared: f.cleared, onNext: noop },
    });
    expect(text(byId(tree, ANSWER_NEXT_ID) as El)).toBe('完了');
    // 件数の塊「（3 件）」は折らない（見直し 3）
    const keep = all(tree, (e) => e.props.class === 'verdict__nowrap').map(text);
    expect(keep).toEqual(['（3 件）']);
    // 最後のシートの ［完了］ も主の重さ
    const withSheet = view(c.getState(), {
      flow: { progress: f.progress, label: f.label, cleared: f.cleared, onNext: noop },
      emotion,
      sheet: { kind: 'emotion' },
      emotionShort: { candidates: [], expanded: false, onMore: noop },
    });
    const sheet = all(withSheet, (e) => e.props.id === 'answer-emotion-sheet')[0] as El;
    const done = all([sheet], (e) => e.type === 'button' && text(e) === '完了')[0] as El;
    expect(String(done.props.class)).toContain('btn--primary');
    // 最後の件は片づいたことを言葉で（デザインレビュー 4）
    expect(text(tree)).toContain('振り返り待ちにすべて答えを入れました（3 件）');
    expect(text(tree)).not.toContain(ANSWER_SAVED_TEXT);
  });

  it('#378 F2: エントリーが 2 つ以上の件を保存した後も、次の件へ進む（残りに数える）', () => {
    const f = flowOf(
      {
        phase: 'ready',
        items: [
          { id: 'q', exitTime: T_1110 + 1, entryTime: null, entries: 1 },
          { id: 'r', exitTime: T_1110 + 2, entryTime: null, entries: 3 },
        ],
        truncated: false,
      },
      { id: 'p', done: 0, hidden: new Set(), saved: true },
    );
    expect(f.label).toBe('次へ（残り 2 件）');
    expect(f.next).toBe('q');
    expect(f.cleared).toBeNull();
  });

  it('#378 F3: Q だけ残り R（エントリー 3）は削除済み → Q を保存した後は「完了」と片づいた 1 行', () => {
    const f = flowOf(
      {
        phase: 'ready',
        items: [
          { id: 'q', exitTime: T_1110 + 1, entryTime: null, entries: 1 },
          { id: 'r', exitTime: T_1110 + 2, entryTime: null, entries: 3 },
        ],
        truncated: false,
      },
      { id: 'q', done: 1, hidden: new Set(['r']), saved: true },
    );
    expect(f.label).toBe('完了');
    expect(f.cleared).toBe('振り返り待ちにすべて答えを入れました（2 件）');
  });

  it('保存の前は cleared を出さない・進み具合の線の割合 = 済んだ件数 ÷ 全件', () => {
    const items = [
      { id: 'e1', exitTime: T_1110, entryTime: null, entries: 1 },
      { id: 'e2', exitTime: T_1110 + 1, entryTime: null, entries: 1 },
      { id: 'e3', exitTime: T_1110 + 2, entryTime: null, entries: 1 },
    ];
    const q = { phase: 'ready', items, truncated: false } as const;
    const before = flowOf(q, { id: 'e1', done: 1, hidden: new Set(), saved: false });
    expect(before.progress).toBe('2 / 4 件');
    expect(before.ratio).toBe(1 / 4);
    expect(before.cleared).toBeNull();
    const after = flowOf(q, { id: 'e1', done: 1, hidden: new Set(), saved: true });
    expect(after.ratio).toBe(2 / 4);
    expect(
      flowOf(
        { phase: 'loading', items: [], truncated: false },
        { id: 'e1', done: 0, hidden: new Set(), saved: false },
      ).ratio,
    ).toBeNull();
  });

  it('上の帯の下の端の進み具合の線（読み上げから隠す）。列が読めていなければ線なし（デザインレビュー 7）', async () => {
    const { c } = await open(P_LOSS);
    const bar = (flow: AnswerFlow) =>
      all(view(c.getState(), { flow }), (e) => String(e.props.class ?? '') === 'appbar__progress');
    const line = bar({ ...FLOW, ratio: 0.25 });
    expect(line).toHaveLength(1);
    expect(line[0]?.props['aria-hidden']).toBe('true');
    const fill = all(line, (e) => e.type === 'rect')[0] as El;
    expect(fill.props.width).toBe(25);
    expect(bar({ ...FLOW, ratio: null })).toEqual([]);
    expect(bar(FLOW)).toEqual([]);
  });

  it('保存の後の ✕ は流れを開いた画面へ戻る口（onClose。［完了］ と同じ。コードレビュー 1）', async () => {
    const { c } = await open(P_LOSS);
    c.update({ type: 'fill', values: { lc: '99.0', lcMove: 'none', timeframeChange: 'none' } });
    await c.save();
    let closed = 0;
    const tree = view(c.getState(), {
      onClose: () => {
        closed += 1;
      },
    });
    const x = all(tree, (e) => e.props['aria-label'] === 'キャンセル')[0] as El;
    expect(x.type).toBe('button');
    expect(x.props.href).toBeUndefined();
    (x.props.onClick as () => void)();
    expect(closed).toBe(1);
    // onClose を渡さなければ今の形（詳細へのリンク）
    const plain = all(view(c.getState()), (e) => e.props['aria-label'] === 'キャンセル')[0] as El;
    expect(plain.props.href).toBe('/trades/e1');
  });

  it('読み直しの途中は「次へ」・読めなかったら「完了」', () => {
    const o = { id: 'e1', done: 0, hidden: new Set<string>(), saved: true };
    expect(flowOf({ phase: 'loading', items: [], truncated: false }, o).label).toBe('次へ');
    expect(flowOf({ phase: 'failed', items: [], truncated: false }, o).label).toBe('完了');
  });
});

describe('読み込み中', () => {
  it('1 件の画面の形のまま、要約のカードの面と「読み込んでいます…」（読み終えても段がずれない。見直し 5）', () => {
    const fake = createFakeApi({ trades: [P_LOSS], instruments: [US30] });
    const c = createEditController({
      api: fake.api,
      id: P_LOSS.id,
      mode: 'answer',
      prepare: async () => ({ ok: false, reason: 'decode' }) as never,
      preview: async () => {
        throw new Error('使わない');
      },
    });
    expect(c.getState().phase).toBe('loading');
    const tree = view(c.getState());
    const skel = all(tree, (e) => String(e.props.class ?? '').includes('answer__skel'))[0] as El;
    expect(String(skel.props.class)).toContain('rstmt__card--sum');
    expect(skel.props['aria-hidden']).toBe('true');
    const status = all(tree, (e) => e.props.role === 'status').map(text);
    expect(status).toContain('読み込んでいます…');
  });
});

describe('答えられない件', () => {
  it('答えのある取引: 空の状態の形で理由を中央に・［次へ］ は下の帯（主の重さ・幅いっぱい。デザインレビュー 5）', async () => {
    const { c } = await open(stored('a1', {}));
    const tree = view(c.getState());
    const empty = all(tree, (e) =>
      String(e.props.class ?? '')
        .split(' ')
        .includes('empty'),
    )[0] as El;
    expect(text(all([empty], (e) => e.type === 'h2'))).toBe(
      'この取引はほかの画面で答えが入りました',
    );
    const next = byId(tree, ANSWER_NEXT_ID) as El;
    expect(text(next)).toBe('次へ（残り 2 件）');
    expect(String(next.props.class)).toContain('btn--primary');
    expect(String(next.props.class)).toContain('btn--block');
    const bar = all(tree, (e) =>
      String(e.props.class ?? '').includes('record__submit--bar'),
    )[0] as El;
    expect(all([bar], (e) => e.props.id === ANSWER_NEXT_ID)).toHaveLength(1);
  });
  it('blockedView: 最初の文を見出し・残りを説明。削除された件は「見つからない」の絵', () => {
    expect(blockedView(ANSWER_TAKEN)).toEqual({
      art: 'noTrades',
      title: 'この取引はほかの画面で答えが入りました',
      description: null,
    });
    expect(blockedView(ANSWER_DELETED).art).toBe('notFound');
  });
});

describe('上の帯の題（デザインレビュー 8）', () => {
  it('足を持つ取引は題を銘柄の名前だけにして、向きは下の行の後ろ', () => {
    const t = pendingOf(
      stored('o1', {
        legs: [
          {
            id: 'l1',
            optionType: 'C',
            contractMonth: '2027-03',
            strike: 1000,
            side: 'buy',
            quantity: 1,
            entry: { price: 30 },
            exit: { price: 100, kind: 'closed' },
          },
        ],
      } as unknown as Partial<TradeRecord>),
    );
    const h = answerHeading(t, [US30], '1 / 4 件');
    expect(h.title).toBe('US30');
    expect(h.sub).toMatch(/^1 \/ 4 件 · /);
    expect(h.sub?.length).toBeGreaterThan('1 / 4 件 · '.length);
    expect(answerHeading(t, [US30], null).sub).not.toContain('件');
    // 足の無い取引は今のまま
    expect(answerHeading(P_LOSS, [US30], '1 / 4 件')).toMatchObject({
      title: 'US30 · L',
      sub: '1 / 4 件',
    });
  });
});

// ── 原資産の価格の無い振り返り待ち（#377・設計書 C108・AC-12・AC-14 の自動の部分）。共有の fixture の noUnderlying ──

const NU_FIXTURE = (
  JSON.parse(
    (
      globalThis as unknown as {
        process: {
          getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, enc: 'utf8'): string };
        };
      }
    ).process
      .getBuiltinModule('node:fs')
      .readFileSync(new URL('../fixtures/records/pending-review.json', import.meta.url), 'utf8'),
  ) as {
    noUnderlying: { body: PendingTradeRecord; snapshot: StoredTrade['snapshot'] };
  }
).noUnderlying;
const OPT_K: InstrumentRecord = {
  ...US30,
  id: 'inst-qrv',
  name: '架空指数QRVオプション',
  underlying: 'QRV',
  productForm: 'option',
  priceCurrency: 'JPY',
  multiplier: 1000,
};
const nuTrade = (record: PendingTradeRecord): StoredTrade => ({
  id: 'nu',
  schemaVersion: 3,
  createdAt: 1,
  updatedAt: 1,
  snapshot: NU_FIXTURE.snapshot,
  record: { ...record, instrumentId: OPT_K.id },
});

async function openNu(t: StoredTrade) {
  const fake = createFakeApi({
    trades: [t],
    instruments: [OPT_K],
    accounts: [defaultAccount(1_000_000)],
  });
  const c = createEditController({
    api: fake.api,
    id: t.id,
    mode: 'answer',
    prepare: async () => ({ ok: false, reason: 'decode' }) as never,
    preview: async () => {
      throw new Error('使わない');
    },
  });
  await c.load();
  return c;
}

const cls = (e: El) => String(e.props.class ?? '').split(' ');
/** 要素の祖先の並び（木の上から） */
function pathTo(nodes: Node[], id: string, up: El[] = []): El[] | null {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (n.props.id === id) return [...up, n];
    const found = pathTo(n.children, id, [...up, n]);
    if (found) return found;
  }
  return null;
}

describe('#377 原資産の価格の無い振り返り待ちの答えの画面', () => {
  const T = nuTrade(NU_FIXTURE.body);

  it('原資産の 2 欄は LC の枠の LC の上に 1 回だけ（取引の欄のシートの中に無い）・空・ラベルは記録する画面と同じ', async () => {
    const c = await openNu(T);
    const tree = view(c.getState());
    for (const id of ['record-entry', 'record-exit']) {
      expect(
        all(tree, (e) => e.props.id === id),
        id,
      ).toHaveLength(1);
      const path = pathTo(tree, id) ?? [];
      expect(
        path.some((e) => cls(e).includes('record__lc')),
        id,
      ).toBe(true);
      expect(
        path.some((e) => cls(e).includes('record__sheetbody')),
        id,
      ).toBe(false);
      expect((byId(tree, id) as El).props.value).toBe('');
    }
    const lcBox = all(tree, (e) => cls(e).includes('record__lc'))[0] as El;
    const order = all([lcBox], (e) => typeof e.props.id === 'string').map((e) => e.props.id);
    expect(order.indexOf('record-entry')).toBeLessThan(order.indexOf('record-exit'));
    expect(order.indexOf('record-exit')).toBeLessThan(order.indexOf('record-lc'));
    const s = text(lcBox);
    // 欄の名前は詳細の表と同じ「イン（原資産）」「決済（原資産）」（#377 のデザインレビュー 3）
    expect(s).toContain('イン（原資産）');
    expect(s).toContain('決済（原資産）');
    // 決定キー: 原資産（建てた）→ 原資産（決済）→ LC
    expect((byId(tree, 'record-entry') as El).props.enterKeyHint).toBe('next');
    expect((byId(tree, 'record-exit') as El).props.enterKeyHint).toBe('next');
  });

  it('チャートは LC の枠の後ろ（原資産の 2 欄と LC を最初の画面に入れる。価格のある振り返り待ちは今どおり前）', async () => {
    const orderOf = (tree: ReturnType<typeof view>) =>
      all(tree, (e) => {
        const c = cls(e);
        return c.includes('rcharts') || c.includes('record__lc');
      }).map((e) => (cls(e).includes('rcharts') ? 'charts' : 'lc'));
    expect(orderOf(view((await openNu(T)).getState()))).toEqual(['lc', 'charts']);
  });

  it('L / S は原資産の 2 欄の後ろ（LC の前。自動の向きが出ないと後から出るので 2 欄を下へずらさない。コードレビュー 2）', async () => {
    const c = await openNu(T);
    const s = c.getState();
    // 自動の向きが出ない形（askSide）を読み取りの結果に置いて描く
    const opt = s.read.option as NonNullable<typeof s.read.option>;
    const asked = { ...s, read: { ...s.read, option: { ...opt, askSide: true } } } as typeof s;
    const lcBox = all(view(asked), (e) => cls(e).includes('record__lc'))[0] as El;
    const ids = all([lcBox], (e) => typeof e.props.id === 'string').map((e) => e.props.id);
    expect(ids).toContain('record-side');
    expect(ids.indexOf('record-exit')).toBeLessThan(ids.indexOf('record-side'));
    expect(ids.indexOf('record-side')).toBeLessThan(ids.indexOf('record-lc'));
  });

  it('押した後（attempted）: 2 欄に「入力してください」', async () => {
    const c = await openNu(T);
    const tree = view(c.getState(), { attempted: true });
    const lcBox = all(tree, (e) => cls(e).includes('record__lc'))[0] as El;
    expect(text(lcBox).split('入力してください').length - 1).toBeGreaterThanOrEqual(2);
  });

  it('KEEP-3: 原資産の価格のある振り返り待ち（足あり・足なし）は今のまま（LC の枠に原資産の欄が無い）', async () => {
    const priced = nuTrade({
      ...NU_FIXTURE.body,
      side: 'L',
      entries: [{ ...NU_FIXTURE.body.entries[0], price: 37_000 }],
      exit: { ...NU_FIXTURE.body.exit, price: 36_800 },
    });
    for (const t of [priced]) {
      const tree = view((await openNu(t)).getState());
      const lcBox = all(tree, (e) => cls(e).includes('record__lc'))[0] as El;
      expect(all([lcBox], (e) => e.props.id === 'record-entry')).toEqual([]);
    }
    const { c } = await open(P_LOSS);
    const lcBox = all(view(c.getState()), (e) => cls(e).includes('record__lc'))[0] as El;
    expect(all([lcBox], (e) => e.props.id === 'record-entry')).toEqual([]);
  });

  it('明細の損益の無い取引: 原資産が空の間も要約の損益は保存済みの事実の値（足の合計）', async () => {
    const { statementPnlYen: _s, ...noStatement } = NU_FIXTURE.body;
    const t = nuTrade(noStatement as PendingTradeRecord);
    const c = await openNu(t);
    const pnl = answerFactPnl(c);
    expect(pnl).toBe(factPnlYen(t));
    expect(pnl).toBeDefined();
  });

  it('題は銘柄の名前だけ・下の行は進み具合だけ（向きの文字なし）', async () => {
    const c = await openNu(T);
    const h = answerHeading(c.getState().trade, [OPT_K], '1 / 3 件');
    expect([h.title, h.sub]).toEqual(['架空指数QRVオプション', '1 / 3 件']);
  });
});

describe('#378 エントリーが 2 つ以上の振り返り待ち（AC-7 の自動の部分・仮定 A3）', () => {
  // 架空: L・100 × 100 → 102 × 100・決済 103・乗数 1（US30）
  const T = T_1110;
  const MULTI = pendingOf(
    stored(
      'm2',
      {
        statementPnlYen: undefined,
        entries: [
          { price: 100, quantity: 100, time: T - 60 * 60_000 },
          { price: 102, quantity: 100, time: T - 40 * 60_000 },
        ] as unknown as TradeRecord['entries'],
        exit: exit(103),
      },
      { snapshot: SNAP_JPY },
    ),
  );

  it('開くと答えの欄が出て、要約は「イン 100 / 102」・数量の合計', async () => {
    const { c } = await open(MULTI);
    expect(c.getState().phase).toBe('editing');
    const tree = view(c.getState());
    expect(byId(tree, 'record-lc')).toBeDefined();
    const card = text(all(tree, (e) => String(e.props.class ?? '').includes('rstmt__card--sum')));
    expect(card).toContain('イン 100 /');
    expect(card).toContain('102 →');
    expect(card).toContain('数量 200');
    // 2 行目の向きの後に小さな札「エントリー 2」（デザインレビュー 1）
    const marks = all(tree, (e) => String(e.props.class ?? '').includes('rsum__count')).map(text);
    expect(marks).toEqual(['エントリー 2']);
  });

  it('取引の欄のシート: イン・数量・エントリーの時刻の欄を出さず、読むだけのエントリーの一覧', async () => {
    const { c } = await open(MULTI);
    const tree = view(c.getState(), { sheet: { kind: 'fields' } as never });
    expect(byId(tree, 'record-entry')).toBeUndefined();
    expect(byId(tree, 'record-quantity')).toBeUndefined();
    expect(byId(tree, 'record-entry-time')).toBeUndefined();
    // 決済・決済の時刻は今どおり直せる
    expect(byId(tree, 'record-exit')).toBeDefined();
    expect(byId(tree, 'record-exit-time')).toBeDefined();
    expect(text(byId(tree, FIXED_ENTRIES_ID) as El)).toBe('エントリー（2 つ）');
    const rows = all(tree, (e) => e.props.class === 'record__fixedrow').map(text);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('1 つ目');
    expect(rows[0]).toContain('イン 100');
    expect(rows[1]).toContain('イン 102');
    expect(all(tree, (e) => e.type === 'ul' && e.props.class === 'record__fixedlist')).toHaveLength(
      1,
    );
    // 並びは L / S → エントリーの一覧 → 決済 | 決済の時刻（同じ 2 列の段。デザインレビュー 3）
    const order = all(tree, (e) =>
      ['record-side', FIXED_ENTRIES_ID, 'record-exit', 'record-exit-time'].includes(
        String(e.props.id ?? ''),
      ),
    ).map((e) => e.props.id);
    expect(order.filter((id, i) => order.indexOf(id) === i)).toEqual([
      'record-side',
      FIXED_ENTRIES_ID,
      'record-exit',
      'record-exit-time',
    ]);
    const pair = all(tree, (e) => String(e.props.class ?? '').includes('record__pair--exit'));
    expect(pair).toHaveLength(1);
    expect(byId((pair[0] as El).children, 'record-exit')).toBeDefined();
    expect(byId((pair[0] as El).children, 'record-exit-time')).toBeDefined();
    // 見出しの右に直せない理由の添え
    expect(text(tree)).toContain(FIXED_ENTRIES_NOTE);
  });

  it('LC がエントリーの逆側なら、LC の欄の赤の 1 行がそのエントリーを名指す', async () => {
    const { c } = await open(MULTI);
    c.update({ type: 'fill', values: { lc: '101', lcMove: 'none', timeframeChange: 'none' } });
    const want = 'ロングの LC は 1 つ目のイン 100 より下にしてください';
    expect(c.getState().read.errors.lc).toBe(want);
    const tree = view(c.getState(), { attempted: true });
    expect(text(tree)).toContain(want);
    // 誤りの間は LC の行の下の添えを出さない（いま決める 1 行を 1 つに。デザインレビュー 2）
    expect(byId(tree, LC_LATE_ID)).toBeUndefined();
    c.update({ type: 'fill', values: { lc: '99' } });
    expect(byId(view(c.getState(), { attempted: true }), LC_LATE_ID)).toBeDefined();
  });

  it('保存の後の判定のカードの添えは「イン 100 / 102 → 決済 103 · 数量 200」', async () => {
    const { c } = await open(MULTI);
    c.update({ type: 'fill', values: { lc: '99', lcMove: 'none', timeframeChange: 'none' } });
    await c.save();
    expect(c.getState().phase).toBe('saved');
    const tree = view(c.getState());
    expect(text(tree)).toContain('イン 100 / 102 → 決済 103 · 数量 200');
  });
});

describe('#416 判定が出る前の R は静かな形（設計書 C124）', () => {
  // L・イン 100.00・決済 101.48・LC 99.80 → R = (101.48 − 100.00) ÷ (100.00 − 99.80) = +7.4R（架空）
  const P_416 = pendingOf(
    stored(
      'p416',
      { statementPnlYen: undefined, entries: [{ price: 100, quantity: 1 }], exit: exit(101.48) },
      { snapshot: SNAP_JPY },
    ),
  );
  const hasCls = (c: string) => (e: El) =>
    String(e.props.class ?? '')
      .split(/\s+/)
      .includes(c);
  const TIERS = ['display', 'hero', 'title', 'row'];
  const tierR = (t: Node[]) =>
    all(t, (e) => TIERS.some((x) => hasCls(`num--${x}`)(e) || hasCls(`numu--${x}`)(e))).filter(
      (e) => text(e).endsWith('R'),
    );
  const verdictOf = (t: Node[]) => all(t, hasCls('verdict'));
  const hintFirst = (t: Node[]) => {
    const order = all(t, () => true);
    const h = order.findIndex(hasCls('verdict__hint'));
    const s = order.findIndex(hasCls('verdict__stats'));
    return h >= 0 && s >= 0 && h < s;
  };

  it.each([
    ['縦（判定のシート）', false],
    ['横・広い（右の列）', true],
  ] as const)(
    'AC-1・AC-4（例 #1・#2）: %s: R「+7.4R」は静かな形・段の R 0 個・案内が数の段より前',
    async (_n, twoCol) => {
      const { c } = await open(P_416);
      c.update({ type: 'set', field: 'lc', value: '99.80' });
      const s = c.getState();
      expect(s.preview?.judgment).toBeUndefined();
      const v = verdictOf(view(s, { twoCol }));
      expect(v).toHaveLength(1);
      expect(tierR(v)).toEqual([]);
      expect(all(v, hasCls('num--quiet')).map(text)).toEqual(['+7.4R']);
      expect(hintFirst(v)).toBe(true);
    },
  );

  it('AC-4（例 #7）: LC 100.50（L のイン より上 = 誤り）: R は「—」・誤りの案内が数の段より前', async () => {
    const { c } = await open(P_416);
    c.update({ type: 'set', field: 'lc', value: '100.50' });
    const v = verdictOf(view(c.getState()));
    expect(all(v, hasCls('num--quiet'))).toEqual([]);
    expect(text(all(v, hasCls('verdict__none')))).toContain('—');
    expect(hintFirst(v)).toBe(true);
  });

  it('AC-5（例 #5）: 2 つのタップに答えて判定が出たら、R は hero の段の「+7.4R」1 個', async () => {
    const { c } = await open(P_416);
    c.update({ type: 'fill', values: { lc: '99.80', lcMove: 'none', timeframeChange: 'none' } });
    const s = c.getState();
    expect(s.preview?.judgment).toBeDefined();
    const v = verdictOf(view(s));
    expect(all(v, hasCls('numu--hero')).map(text)).toEqual(['+7.4R']);
    expect(all(v, hasCls('num--quiet'))).toEqual([]);
  });
});

// ── チャートの値で入れた原資産の価格（#459・設計書 C139・AC-5） ──
describe('#459 チャートの値が入った振り返り待ちの答えの画面', () => {
  const T: StoredTrade = {
    ...nuTrade({
      ...NU_FIXTURE.body,
      entries: [{ ...NU_FIXTURE.body.entries[0], price: 37_020 }],
      exit: { ...NU_FIXTURE.body.exit, price: 36_880 },
    }),
    chartPrices: {
      entry: { price: 37_020, timeframe: '5m' },
      exit: { price: 36_880, timeframe: '4h' },
    },
  };
  const marks = (tree: Node[]) =>
    ['record-entry', 'record-exit'].map((id) => {
      const m = byId(tree, `${id}-mark`);
      return m ? text(m) : null;
    });
  const note = (tree: Node[]) => all(tree, (e) => cls(e).includes('record__chartnote'))[0] as El;

  it('値の入った 2 欄が LC の上に出て、「約」と「チャートの値（おおよそ）」が付く', async () => {
    const c = await openNu(T);
    const tree = view(c.getState());
    const path = pathTo(tree, 'record-entry') ?? [];
    expect(path.some((e) => cls(e).includes('record__lc'))).toBe(true);
    expect((byId(tree, 'record-entry') as El).props.value).toBe('37020');
    expect(marks(tree)).toEqual(['約', '約']);
    expect(text(note(tree))).toContain(CHART_PRICE_NOTE);
    expect((byId(tree, 'record-entry') as El).props['aria-describedby']).toBe(
      `record-entry-mark ${CHART_PRICE_NOTE_ID}`,
    );
  });

  it('直した欄だけ印が消え、両方直しても 1 行の高さは残る', async () => {
    const c = await openNu(T);
    c.update({ type: 'set', field: 'entryPrice', value: '37000' });
    let tree = view(c.getState());
    expect(marks(tree)).toEqual([null, '約']);
    expect(cls(note(tree))).not.toContain('record__chartnote--off');
    c.update({ type: 'set', field: 'exitPrice', value: '' });
    tree = view(c.getState());
    expect(marks(tree)).toEqual([null, null]);
    expect(cls(note(tree))).toContain('record__chartnote--off');
    expect(byId(tree, 'record-exit')).toBeDefined();
  });

  it('印の無い振り返り待ちには出ない（今のまま）', async () => {
    const c = await openNu(nuTrade(NU_FIXTURE.body));
    const tree = view(c.getState());
    expect(note(tree)).toBeUndefined();
    expect(marks(tree)).toEqual([null, null]);
  });
});
