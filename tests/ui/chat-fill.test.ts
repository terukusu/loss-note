// AI チャットの入力の案（Issue #306 の AC-1〜AC-7）。値はすべて架空。
// 見本 tests/fixtures/records/chat-fill.json は API の pytest（列挙・文脈の下書きの形・結果の形の突き合わせ）と評価の道具が
// 使う。作り直しは `UPDATE_FIXTURES=1 npx vitest run tests/ui/chat-fill.test.ts`
import { describe, expect, it } from 'vitest';
import type { InstrumentRecord } from '../../core/record';
import { createChatController } from '../../ui/src/lib/chat-controller';
import {
  aiMarksOf,
  checkSuggestion,
  displayOf,
  type FillView,
  fillAction,
  fillItemOf,
  mergeItems,
  OWN_FIELDS,
  parseSuggestInput,
  REJECT_WHY,
  rejectText,
  SUGGEST_EXIT_REASONS,
  SUGGEST_FIELDS,
  SUGGEST_TOOL,
  suggestResultText,
  unavailableText,
  undoable,
  wireDraftOf,
} from '../../ui/src/lib/chat-fill';
import { createFillHost, type FillTarget } from '../../ui/src/lib/chat-fill-host';
import { createEditController } from '../../ui/src/lib/edit-controller';
import { createRecordController } from '../../ui/src/lib/record-controller';
import {
  applyDraft,
  type Draft,
  type DraftAction,
  type DraftContext,
  EMPTY_DRAFT,
  readDraft,
} from '../../ui/src/lib/record-form';
import { MARK_LABEL } from '../../ui/src/lib/statement-fill';
import { defaultAccount } from './helpers/accounts';
import { type ChatScript, createFakeApi } from './helpers/fake-api';
import { CAPITAL_1M, draft, PLANNED, US30 } from './helpers/record-drafts';
import { E1 as STORED_E1 } from './helpers/trade-examples';

const node = (
  globalThis as unknown as {
    process: {
      env: Record<string, string | undefined>;
      getBuiltinModule(id: 'node:fs'): {
        readFileSync(p: URL, enc: 'utf8'): string;
        writeFileSync(p: URL, data: string): void;
      };
    };
  }
).process;
const fs = node.getBuiltinModule('node:fs');
const FIXTURE = new URL('../fixtures/records/chat-fill.json', import.meta.url);

const flush = async (n = 30) => {
  for (let i = 0; i < n; i++) await new Promise((ok) => setTimeout(ok, 0));
};

/** 架空の下書き: US30 L 100 → 99.5・LC 99.0・数量 10000・決済の時刻あり・手数料と損益は空 */
const BASE = draft({
  side: 'L',
  entryPrice: '100',
  exitPrice: '99.5',
  lc: '99.0',
  brokenCondition: '架空の崩れの条件',
  ...PLANNED,
});

const viewOf = (d: Draft, ctx: DraftContext = CAPITAL_1M): FillView => ({
  draft: d,
  read: readDraft(d, ctx),
  readAfter: (a) => readDraft(applyDraft(d, a), ctx),
});

/** 偽の入れ先（readDraft はそのまま。update を数える） */
function fakeTarget(d0: Draft, ctx: DraftContext = CAPITAL_1M) {
  let d = d0;
  let key = 0;
  let phase = 'editing';
  const updates: DraftAction[] = [];
  const target: FillTarget = {
    getState: () => ({ phase, draft: d, read: readDraft(d, ctx) }),
    update(a) {
      updates.push(a);
      d = applyDraft(d, a);
    },
    readAfter: (a) => readDraft(applyDraft(d, a), ctx),
    draftKey: () => String(key),
    fillMemo: (fields) => ({
      draft: Object.fromEntries(fields.map((f) => [f, d[f]])),
      marks: null,
      touched: [],
      manualTouched: [],
      gapSlip: d.gapSlip,
    }),
    restoreFill(memo, fields) {
      for (const f of fields)
        target.update({ type: 'set', field: f, value: memo.draft[f] } as DraftAction);
    },
  };
  return {
    target,
    updates,
    draft: () => d,
    nextDraft: () => {
      key += 1;
    },
    setPhase: (p: string) => {
      phase = p;
    },
  };
}

const OPTION_INST: InstrumentRecord = {
  ...US30,
  id: 'inst-opt',
  name: '架空指数オプション',
  productForm: 'option',
  multiplier: 1000,
};
const OPTION_CTX: DraftContext = {
  instruments: [OPTION_INST],
  accounts: [defaultAccount(1_000_000)],
};
const USD_INST: InstrumentRecord = {
  ...US30,
  id: 'inst-usd',
  name: '架空米株',
  priceCurrency: 'USD',
};
const USD_CTX: DraftContext = { instruments: [USD_INST], accounts: [defaultAccount(1_000_000)] };

// ── 文脈の下書き（AC-6）──

describe('文脈の下書き wireDraftOf（AC-6）', () => {
  it('案にできる欄は値、本人の欄は入っているかだけ。LC の価格・一言・タップの値は入らない', () => {
    const w = wireDraftOf('record', BASE, readDraft(BASE, CAPITAL_1M));
    expect(w.form).toBe('record');
    const by = new Map(w.fields.map((f) => [f.field, f]));
    expect(by.get('entryPrice')).toMatchObject({ value: '100', filled: true, label: 'イン' });
    expect(by.get('feeYen')).toMatchObject({ value: '', filled: false });
    for (const f of OWN_FIELDS) {
      expect(by.get(f)?.filled).toBe(true);
      expect(by.get(f)).not.toHaveProperty('value');
    }
    const text = JSON.stringify(w);
    expect(text).not.toContain('99.0');
    expect(text).not.toContain('架空の崩れの条件');
    expect(text).not.toContain('"none"');
    // 為替は欄が出ているときだけ
    expect(by.has('fxRate')).toBe(false);
  });

  it('足りない欄と誤りの文を添える', () => {
    const d = applyDraft(BASE, {
      type: 'fill',
      values: { exitTime: '', lcMove: null, entryPrice: 'abc' },
    });
    const w = wireDraftOf('edit', d, readDraft(d, CAPITAL_1M));
    expect(w.missing).toEqual(expect.arrayContaining(['決済の時刻', 'LC を動かしたか']));
    expect(w.fields.find((f) => f.field === 'entryPrice')?.error).toBe(
      '数値を入力してください（例: 100.5）',
    );
    expect(w.fields.find((f) => f.field === 'lcMove')?.filled).toBe(false);
  });

  it('オプションの形は L / S・数量を送らず option、外貨の銘柄は為替を送る', () => {
    const d = applyDraft(EMPTY_DRAFT, {
      type: 'set',
      field: 'instrumentName',
      value: OPTION_INST.name,
    });
    const w = wireDraftOf('record', d, readDraft(d, OPTION_CTX));
    expect(w.option).toBe(true);
    expect(w.fields.map((f) => f.field)).not.toContain('side');
    expect(w.fields.map((f) => f.field)).not.toContain('quantity');
    const u = applyDraft(BASE, { type: 'set', field: 'instrumentName', value: USD_INST.name });
    expect(wireDraftOf('record', u, readDraft(u, USD_CTX)).fields.map((f) => f.field)).toContain(
      'fxRate',
    );
  });
});

describe('#378 エントリーが 2 つ以上の振り返り待ち（保存済みのエントリーで読む）', () => {
  const ctx: DraftContext = {
    ...CAPITAL_1M,
    entries: [
      { price: 100, quantity: 100 },
      { price: 102, quantity: 100 },
    ],
  };
  it('文脈の下書きにイン・数量・エントリーの時刻を入れず、案は not_applicable', () => {
    const read = readDraft(BASE, ctx);
    expect(read.fixedEntries).toHaveLength(2);
    const fields = wireDraftOf('edit', BASE, read).fields.map((f) => f.field);
    for (const f of ['entryPrice', 'quantity', 'entryTime'] as const) {
      expect(fields).not.toContain(f);
      expect(checkSuggestion({ field: f, value: '101' }, viewOf(BASE, ctx))).toBe('not_applicable');
    }
    // 決済・時刻・損益・手数料などは今どおり案にできる
    expect(fields).toEqual(expect.arrayContaining(['exitPrice', 'exitTime', 'feeYen']));
  });
});

// ── 案の検査（AC-2・AC-3）──

describe('案の道具の入力 parseSuggestInput', () => {
  it('形の誤りは null（bad_input）', () => {
    for (const bad of [
      null,
      {},
      { suggestions: [] },
      { suggestions: 'x' },
      { suggestions: [{ field: 'feeYen', value: '1' }] },
      { suggestions: [{ field: 'feeYen', value: '', reason: 'r' }] },
      { suggestions: [{ field: 'feeYen', value: '1', reason: 'r' }], extra: 1 },
      {
        suggestions: [
          { field: 'feeYen', value: '1', reason: 'r' },
          { field: 'feeYen', value: '2', reason: 'r' },
        ],
      },
      {
        suggestions: Array.from({ length: 9 }, (_, i) => ({
          field: `f${i}`,
          value: '1',
          reason: 'r',
        })),
      },
    ]) {
      expect(parseSuggestInput(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it.each([
    'lc',
    'lcNone',
    'lcMaxLoss',
    'lcAfter',
    'lcMove',
    'timeframeChange',
    'lcDecided',
    'brokenCondition',
    'lcBasis',
    'gapSlip',
    'stopNotPlaced',
    'lcLossPlan',
    'legs',
    'accountId',
  ])('判定に効く本人の欄 %s は出せなかった案（not_allowed）でカードにしない（AC-2）', (field) => {
    const p = parseSuggestInput({ suggestions: [{ field, value: '1', reason: '架空' }] });
    expect(p?.suggestions).toEqual([]);
    expect(p?.rejected).toEqual([{ field, why: 'not_allowed' }]);
    expect(checkSuggestion({ field, value: '1' }, viewOf(BASE))).toBe('not_allowed');
  });

  it('決済の理由の「窓・滑り」「崩れる前に怖くなって」は出せない（AC-2）', () => {
    expect(SUGGEST_EXIT_REASONS).not.toContain('gapSlip');
    expect(SUGGEST_EXIT_REASONS).not.toContain('fearEarly');
    for (const v of ['gapSlip', 'fearEarly'])
      expect(checkSuggestion({ field: 'exitReason', value: v }, viewOf(BASE))).toBe('not_allowed');
    expect(checkSuggestion({ field: 'exitReason', value: 'tp' }, viewOf(BASE))).toBeNull();
  });
});

describe('案の検査 checkSuggestion（AC-3・例 #7〜#9）', () => {
  const v = viewOf(BASE);
  it.each([
    [{ field: 'feeYen', value: '220' }, null],
    [{ field: 'feeYen', value: '1,100' }, null],
    [{ field: 'pnlYen', value: '−5,000' }, null],
    [{ field: 'exitTime', value: '2026-03-04 11:30' }, null],
    [{ field: 'entryTime', value: '2026-03-04T09:15' }, null],
    [{ field: 'side', value: 'S' }, null],
    [{ field: 'exitPrice', value: 'abc' }, 'invalid'],
    [{ field: 'entryTime', value: '2026-13-40T99:00' }, 'invalid'],
    [{ field: 'entryTime', value: '2026-03-04T12:00' }, 'invalid'],
    [{ field: 'feeYen', value: '-1' }, 'invalid'],
    [{ field: 'quantity', value: '0' }, 'invalid'],
    [{ field: 'side', value: 'Long' }, 'invalid'],
    [{ field: 'exitReason', value: 'unknown' }, 'invalid'],
    [{ field: 'entryPrice', value: '100' }, 'same'],
    [{ field: 'feeYen', value: '   ' }, 'empty'],
    [{ field: 'fxRate', value: '150' }, 'not_applicable'],
  ])('%j → %s', (s, want) => {
    expect(checkSuggestion(s, v)).toBe(want);
  });

  it('オプションの形の L / S・数量は not_applicable（例 #9）', () => {
    const d = applyDraft(EMPTY_DRAFT, {
      type: 'set',
      field: 'instrumentName',
      value: OPTION_INST.name,
    });
    const ov = viewOf(d, OPTION_CTX);
    expect(checkSuggestion({ field: 'side', value: 'L' }, ov)).toBe('not_applicable');
    expect(checkSuggestion({ field: 'quantity', value: '1' }, ov)).toBe('not_applicable');
  });

  it('ほかの欄の誤りでは止めない（イン が 0 でも数量は入る・例 #8）', () => {
    const d = applyDraft(BASE, { type: 'set', field: 'entryPrice', value: '0' });
    expect(checkSuggestion({ field: 'quantity', value: '2' }, viewOf(d))).toBeNull();
    expect(checkSuggestion({ field: 'entryPrice', value: '-5' }, viewOf(d))).toBe('invalid');
  });

  it('案の検査は下書きを変えない', () => {
    const before = JSON.stringify(BASE);
    checkSuggestion({ field: 'feeYen', value: '220' }, v);
    expect(JSON.stringify(BASE)).toBe(before);
  });

  it('理由の 1 行', () => {
    for (const w of REJECT_WHY) expect(rejectText(w).length).toBeGreaterThan(0);
    expect(rejectText('invalid', '数値を入力してください')).toContain('数値を入力してください');
  });
});

describe('カード・戻し・印（AC-4・AC-5）', () => {
  it('カードの見せ方: 空は —・決済の理由は名前・時刻は 年/月/日', () => {
    const v = viewOf(BASE);
    expect(fillItemOf({ field: 'feeYen', value: ' 220 ', reason: ' 架空 ' }, v)).toMatchObject({
      label: '手数料',
      value: '220',
      before: '—',
      after: '220',
      reason: '架空',
      status: 'pending',
    });
    expect(displayOf('exitReason', 'tp')).toBe('TP');
    expect(displayOf('exitTime', '2026-03-04T10:00')).toBe('2026/03/04 10:00');
    expect(fillItemOf({ field: 'exitTime', value: '2026-03-04 11:30', reason: 'r' }, v).value).toBe(
      '2026-03-04T11:30',
    );
  });

  it('同じ欄の案は後のものに替える', () => {
    const v = viewOf(BASE);
    const a = fillItemOf({ field: 'feeYen', value: '1', reason: 'r' }, v);
    const b = fillItemOf({ field: 'feeYen', value: '2', reason: 'r' }, v);
    const c = fillItemOf({ field: 'pnlYen', value: '3', reason: 'r' }, v);
    expect(mergeItems([a, c], [b]).map((i) => [i.field, i.value])).toEqual([
      ['pnlYen', '3'],
      ['feeYen', '2'],
    ]);
  });

  it('［元に戻す］ は入れた値のままの欄だけ・入れた順の逆に戻す（例 #3・#4）', () => {
    const undo = [
      { field: 'feeYen', before: '', value: '220' },
      { field: 'pnlYen', before: '-100', value: '-5000' },
      { field: 'side', before: '', value: 'S' },
    ] as const;
    const d = applyDraft(BASE, {
      type: 'fill',
      values: { feeYen: '220', pnlYen: '-4999', side: 'S' },
    });
    expect(undoable(d, undo).map((u) => u.field)).toEqual(['side', 'feeYen']);
  });

  it('印「AI の案」は入れた値のままの欄だけ（AC-5）', () => {
    expect(MARK_LABEL.ai).toBe('AI の案');
    const d = applyDraft(BASE, { type: 'fill', values: { feeYen: '220', pnlYen: '-4999' } });
    const m = new Map([
      ['feeYen', '220'],
      ['pnlYen', '-5000'],
    ] as const);
    expect(aiMarksOf(d, m)).toEqual({ feeYen: 'ai' });
  });

  it('押せないときの 1 行', () => {
    expect(unavailableText('record')).toBe('記録する画面で入れられます');
    expect(unavailableText('edit')).toContain('編集の画面');
  });

  it('入れる更新は欄の型に合う値だけ', () => {
    expect(fillAction('side', 'L')).toEqual({ type: 'set', field: 'side', value: 'L' });
    expect(fillAction('side', 'X')).toBeNull();
    expect(fillAction('exitReason', 'gapSlip')).toBeNull();
  });
});

// ── 会話の controller（AC-1・AC-4・AC-6・AC-7）──

const toolUse = (id: string, input: unknown, name = SUGGEST_TOOL): ChatScript => ({
  events: [
    ['accepted', { counted: true }],
    ['done', { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] }],
  ],
});
const answer = (text: string): ChatScript => ({
  events: [
    ['accepted', { counted: false }],
    ['text', { text }],
    ['done', { stop_reason: 'end_turn', content: [{ type: 'text', text }] }],
  ],
});

type Body = {
  messages: { role: string; content: { type: string; [k: string]: unknown }[] }[];
  context?: Record<string, unknown> & { draft?: { fields: { field: string }[] } };
};

const FEE = { field: 'feeYen', value: '220', reason: '利用者の文「手数料は 220 円」' };
const EXIT = { field: 'exitReason', value: 'tp', reason: '利用者の文「TP で決済」' };

function setup(chats: ChatScript[], d0: Draft = BASE) {
  const fake = createFakeApi({ chatConsented: true, chats });
  const host = createFillHost();
  const t = fakeTarget(d0);
  const off = host.register(t.target, 'record');
  const c = createChatController({ api: fake.api, now: () => 1_800_000_000_000, fill: host });
  return { fake, host, t, c, off };
}

describe('会話の controller の入力の案', () => {
  it('案を出しても下書きは変わらず、［入れる］ で 1 つだけ入り、［元に戻す］ で戻る（AC-1・AC-4・例 #1〜#3）', async () => {
    const { fake, t, c, host } = setup([
      toolUse('toolu_1', { suggestions: [FEE, EXIT] }),
      answer('手数料と決済の理由の案を出しました。'),
    ]);
    c.open();
    await flush();
    c.send('未入力の欄を埋めるのを手伝って。手数料は 220 円、TP で決済', { screen: 'record' });
    await flush(80);
    const bodies = fake.chatBodies as Body[];
    expect(bodies).toHaveLength(2);
    // 文脈の下書き（AC-6）: 1 本目・続きの両方に入る
    expect(bodies[0]?.context?.draft?.fields.map((f) => f.field)).toContain('feeYen');
    expect(bodies[1]?.context?.draft).toEqual(bodies[0]?.context?.draft);
    // 道具の結果は出した案の数だけ（下書きは変えない）
    const result = bodies[1]?.messages[2]?.content[0];
    expect(JSON.parse(String(result?.content))).toEqual({ shown_count: 2, rejected: [] });
    expect(t.updates).toEqual([]);
    expect(t.draft()).toBe(BASE);
    const entry = c.getState().entries.find((e) => e.fill);
    expect(entry?.fill?.items.map((i) => [i.field, i.status])).toEqual([
      ['feeYen', 'pending'],
      ['exitReason', 'pending'],
    ]);
    expect(c.getState().fillTarget).toBe(entry?.fill?.target);

    c.applyFill(entry?.id ?? -1, ['feeYen']);
    expect(t.updates).toEqual([{ type: 'set', field: 'feeYen', value: '220' }]);
    expect(t.draft().feeYen).toBe('220');
    expect(t.draft().exitReason).toBe('other');
    expect(host.marksFor(t.target, t.draft())).toEqual({ feeYen: 'ai' });
    const after = c.getState().entries.find((e) => e.fill)?.fill;
    expect(after?.items.map((i) => i.status)).toEqual(['applied', 'pending']);
    expect(after?.undo).toMatchObject([{ field: 'feeYen', before: '', value: '220' }]);
    expect(c.getState().announce?.text).toContain('手数料 に AI の案を入れました');

    c.undoFill(entry?.id ?? -1);
    expect(t.draft().feeYen).toBe('');
    expect(host.marksFor(t.target, t.draft())).toEqual({});
    expect(c.getState().entries.find((e) => e.fill)?.fill?.items[0]?.status).toBe('pending');
  });

  it('［全部入れる］: 押した時点で検査に通らない案は入れずに 1 行（例 #8）', async () => {
    const { t, c } = setup([
      toolUse('toolu_1', {
        suggestions: [FEE, { field: 'entryPrice', value: '101', reason: '架空' }],
      }),
      answer('案です'),
    ]);
    c.open();
    await flush();
    c.send('手伝って', { screen: 'record' });
    await flush(80);
    const id = c.getState().entries.find((e) => e.fill)?.id ?? -1;
    // 案を出した後に本人が欄を変えた（イン を同じ値に = 今と同じ → 入れない）
    t.target.update({ type: 'set', field: 'entryPrice', value: '101' });
    c.applyFill(id);
    const items = c.getState().entries.find((e) => e.fill)?.fill?.items ?? [];
    expect(items.map((i) => i.status)).toEqual(['applied', 'failed']);
    expect(items[1]?.note).toBe('今の値と同じです');
  });

  it('本人が後で直した欄は ［元に戻す］ で戻さない（例 #4）', async () => {
    const { t, c } = setup([toolUse('toolu_1', { suggestions: [FEE] }), answer('案です')]);
    c.open();
    await flush();
    c.send('手伝って', { screen: 'record' });
    await flush(80);
    const id = c.getState().entries.find((e) => e.fill)?.id ?? -1;
    c.applyFill(id);
    t.target.update({ type: 'set', field: 'feeYen', value: '230' });
    c.undoFill(id);
    expect(t.draft().feeYen).toBe('230');
  });

  it('細工した出せない欄の案は出せなかった案として返し、カードにしない（AC-2・例 #6）', async () => {
    const { fake, t, c } = setup([
      toolUse('toolu_1', {
        suggestions: [{ field: 'lcMove', value: 'none', reason: '架空' }, FEE],
      }),
      answer('案です'),
    ]);
    c.open();
    await flush();
    c.send('手伝って', { screen: 'record' });
    await flush(80);
    const res = (fake.chatBodies as Body[])[1]?.messages[2]?.content[0];
    expect(JSON.parse(String(res?.content))).toEqual({
      shown_count: 1,
      rejected: [{ field: 'lcMove', why: 'not_allowed' }],
    });
    expect(
      c
        .getState()
        .entries.find((e) => e.fill)
        ?.fill?.items.map((i) => i.field),
    ).toEqual(['feeYen']);
    expect(t.updates).toEqual([]);
  });

  it('下書きの無い画面では文脈に下書きを入れず、案の道具は no_draft（AC-6・AC-7・例 #11）', async () => {
    const { fake, c } = setup([
      toolUse('toolu_1', { suggestions: [FEE] }),
      answer('ここでは入れられません'),
    ]);
    c.open();
    await flush();
    c.send('手伝って', { screen: 'home' });
    await flush(80);
    const bodies = fake.chatBodies as Body[];
    expect(bodies[0]?.context).not.toHaveProperty('draft');
    const res = bodies[1]?.messages[2]?.content[0];
    expect(res).toMatchObject({ is_error: true, content: '{"error":"no_draft"}' });
    expect(c.getState().entries.some((e) => e.fill)).toBe(false);
  });

  it('案を出した下書きの画面を離れたら押しても入らない（例 #10）', async () => {
    const { t, c, off } = setup([toolUse('toolu_1', { suggestions: [FEE] }), answer('案です')]);
    c.open();
    await flush();
    c.send('手伝って', { screen: 'record' });
    await flush(80);
    const id = c.getState().entries.find((e) => e.fill)?.id ?? -1;
    off();
    expect(c.getState().fillTarget).toBeNull();
    c.applyFill(id);
    expect(t.updates).toEqual([]);
  });

  it('下書きの鍵が替わったら（明細の次の行・保存）前の案は押しても入らない・保存中も押せない（B1・N2）', async () => {
    const { t, c, host } = setup([toolUse('toolu_1', { suggestions: [FEE] }), answer('案です')]);
    c.open();
    await flush();
    c.send('手伝って', { screen: 'record' });
    await flush(80);
    const id = c.getState().entries.find((e) => e.fill)?.id ?? -1;
    const slot = c.getState().entries.find((e) => e.fill)?.fill?.target;
    t.setPhase('saving');
    host.refresh();
    expect(c.getState().fillTarget).toBeNull();
    c.applyFill(id);
    expect(t.updates).toEqual([]);
    t.setPhase('editing');
    t.nextDraft();
    host.refresh();
    expect(c.getState().fillTarget).not.toBe(slot);
    c.applyFill(id);
    expect(t.updates).toEqual([]);
  });

  it('編集の画面の下書きは編集の画面の文脈だけに添える', async () => {
    const fake = createFakeApi({ chatConsented: true, chats: [answer('a'), answer('b')] });
    const host = createFillHost();
    const t = fakeTarget(BASE);
    host.register(t.target, 'edit');
    const c = createChatController({ api: fake.api, now: () => 1_800_000_000_000, fill: host });
    c.open();
    await flush();
    c.send('手伝って', { screen: 'record' });
    await flush(40);
    c.send('手伝って', { screen: 'tradeEdit', tradeId: 'e1' });
    await flush(40);
    const bodies = fake.chatBodies as Body[];
    expect(bodies[0]?.context).not.toHaveProperty('draft');
    expect((bodies[1]?.context?.draft as { form?: string } | undefined)?.form).toBe('edit');
  });
});

// ── 本物の controller（readAfter は下書きを変えない）──

describe('記録する・編集の画面の controller の readAfter', () => {
  it('記録する画面: 読むだけで下書きは変わらない・誤りは readDraft と同じ', async () => {
    const fake = createFakeApi({ instruments: [US30] });
    const c = createRecordController({ api: fake.api, now: () => 1_800_000_000_000 });
    await c.load();
    c.update({ type: 'set', field: 'feeYen', value: '10' });
    const before = c.getState();
    const r = c.readAfter({ type: 'set', field: 'feeYen', value: 'abc' });
    expect(r.errors.feeYen).toBe('数値を入力してください（例: 100.5）');
    expect(c.getState()).toBe(before);
    expect(
      c.readAfter({ type: 'set', field: 'feeYen', value: '220' }).errors.feeYen,
    ).toBeUndefined();
  });

  it('記録する画面: 案を入れた本文は、同じ値を打った本文と同じ。印は入れた値のままの欄だけ（AC-5）', async () => {
    const make = async () => {
      const fake = createFakeApi({
        instruments: [US30],
        chatConsented: true,
        chats: [toolUse('toolu_1', { suggestions: [FEE] }), answer('案です')],
      });
      const c = createRecordController({ api: fake.api, now: () => 1_800_000_000_000 });
      await c.load();
      c.update({ type: 'fill', values: { ...BASE, feeYen: '' } });
      return { fake, c };
    };
    const typed = await make();
    typed.c.update({ type: 'set', field: 'feeYen', value: '220' });
    const viaAi = await make();
    const host = createFillHost();
    host.register(viaAi.c, 'record');
    const chat = createChatController({
      api: viaAi.fake.api,
      now: () => 1_800_000_000_000,
      fill: host,
    });
    chat.open();
    await flush();
    chat.send('手数料は 220 円', { screen: 'record' });
    await flush(80);
    expect(viaAi.c.getState().draft.feeYen).toBe('');
    const id = chat.getState().entries.find((e) => e.fill)?.id ?? -1;
    chat.applyFill(id);
    expect(viaAi.c.getState().read.body).toEqual(typed.c.getState().read.body);
    expect(host.marksFor(viaAi.c, viaAi.c.getState().draft)).toEqual({ feeYen: 'ai' });
    expect(JSON.stringify(viaAi.c.getState().read.body)).not.toContain('"ai"');
    viaAi.c.update({ type: 'set', field: 'feeYen', value: '230' });
    expect(host.marksFor(viaAi.c, viaAi.c.getState().draft)).toEqual({});
  });

  it('編集の画面: 案を入れて ［元に戻す］ と、本文・判定が入れる前と同じ（B2）', async () => {
    const fake = createFakeApi({
      trades: [STORED_E1],
      instruments: [US30],
      chatConsented: true,
      chats: [toolUse('toolu_1', { suggestions: [{ ...FEE, value: '330' }] }), answer('案です')],
    });
    const c = createEditController({ api: fake.api, id: STORED_E1.id });
    await c.load();
    const before = c.getState();
    const host = createFillHost();
    host.register(c, 'edit');
    const chat = createChatController({ api: fake.api, now: () => 1_800_000_000_000, fill: host });
    chat.open();
    await flush();
    chat.send('手数料は 330 円', { screen: 'tradeEdit', tradeId: STORED_E1.id });
    await flush(80);
    const id = chat.getState().entries.find((e) => e.fill)?.id ?? -1;
    chat.applyFill(id);
    expect(c.getState().draft.feeYen).toBe('330');
    chat.undoFill(id);
    expect(c.getState().draft.feeYen).toBe(before.draft.feeYen);
    expect(c.getState().read.body).toEqual(before.read.body);
    expect(c.getState().preview).toEqual(before.preview);
  });

  it('編集の画面: 読むだけで下書きは変わらない', async () => {
    const fake = createFakeApi({ trades: [STORED_E1], instruments: [US30] });
    const c = createEditController({ api: fake.api, id: STORED_E1.id });
    await c.load();
    expect(c.getState().phase).toBe('editing');
    const before = c.getState();
    expect(c.readAfter({ type: 'set', field: 'exitPrice', value: 'x' }).errors.exitPrice).toBe(
      '数値を入力してください（例: 100.5）',
    );
    expect(c.getState()).toBe(before);
  });
});

// ── 見本（API の pytest と評価の道具が使う）──

describe('見本 chat-fill.json', () => {
  it('見本は今の形と同じ（ずれたら UPDATE_FIXTURES=1 で書き直す）', () => {
    const v = viewOf(BASE);
    const missing = applyDraft(BASE, {
      type: 'fill',
      values: { exitTime: '', feeYen: '', lcMove: null, entryPrice: 'abc' },
    });
    const built = {
      enums: {
        suggestFields: SUGGEST_FIELDS,
        ownFields: OWN_FIELDS,
        exitReasons: SUGGEST_EXIT_REASONS,
        rejectWhy: REJECT_WHY,
      },
      drafts: [
        { screen: 'record', draft: wireDraftOf('record', BASE, v.read) },
        {
          screen: 'tradeEdit',
          draft: wireDraftOf('edit', missing, readDraft(missing, CAPITAL_1M)),
        },
      ],
      results: [
        suggestResultText(2, []),
        suggestResultText(1, [
          { field: 'lcMove', why: 'not_allowed' },
          { field: 'exitPrice', why: 'invalid' },
        ]),
      ],
    };
    const json = `${JSON.stringify(built, null, 2)}\n`;
    if (node.env.UPDATE_FIXTURES === '1') fs.writeFileSync(FIXTURE, json);
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(JSON.parse(json));
  });
});
