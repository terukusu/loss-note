// 記録する画面の 1 画面の形の純関数（#130。lib/record-screen.ts）。値はすべて架空
import { describe, expect, it } from 'vitest';
import { totalQuantity } from '../../ui/src/lib/format';
import { EMPTY_LEG } from '../../ui/src/lib/legs-form';
import {
  POSITION_MERGED,
  POSITION_SPLIT,
  rowSaved,
  rowSkipped,
} from '../../ui/src/lib/record-controller';
import { type Draft, EMPTY_DRAFT, readDraft } from '../../ui/src/lib/record-form';
import {
  chartSlotLine,
  chartSlotParts,
  editingStageOf,
  fixedEntriesTitle,
  fixedEntryRows,
  focusLcAfterRead,
  joinParts,
  NAMED_LEAD,
  namedLabel,
  optionStatement,
  PNL_LEGS_EDITED_SPOKEN,
  READ_CANCELLED,
  REVERTED_TAIL,
  readFinished,
  revertedMessage,
  sentencesOf,
  showProceed,
  stage1Statement,
  stageLayerNext,
  stageOf,
  statementArea,
  statementRow,
  statementStatus,
  TZ_PENDING,
  timeText,
  timeZoneNeed,
  tradeSummary,
  verdictLine,
} from '../../ui/src/lib/record-screen';
import { gateReading } from '../../ui/src/lib/statement-fill';
import { CAPITAL_1M, draft, E1, E2, E3, E10 } from './helpers/record-drafts';

describe('明細の場所の 3 つの状態（AC-2・AC-3）', () => {
  it('明細が無い → 選ぶ前、読み取り中（preparing / reading）→ 読み取り中、読めた → 読み取りの後', () => {
    expect(statementArea({})).toBe('pick');
    expect(statementArea({ statement: { phase: 'preparing' } })).toBe('reading');
    expect(statementArea({ statement: { phase: 'reading' } })).toBe('reading');
    expect(statementArea({ statement: { phase: 'ready' } })).toBe('summary');
  });
  it('失敗・最後の行を飛ばして終わった → 選ぶ前。［明細なしで手入力］ の後は読み取りの後（要約）', () => {
    expect(statementArea({ statement: { phase: 'failed' } })).toBe('pick');
    expect(statementArea({ statement: { phase: 'done' } })).toBe('pick');
    expect(statementArea({ manual: true })).toBe('summary');
    expect(statementArea({ statement: { phase: 'failed' }, manual: true })).toBe('summary');
    // 読み取り中は手入力の後でも読み取り中（骨組みとキャンセル）
    expect(statementArea({ statement: { phase: 'reading' }, manual: true })).toBe('reading');
  });
});

describe('#378 保存済みのエントリー（2 つ以上）の要約と読むだけの行', () => {
  const T10 = new Date(2026, 2, 4, 10, 0).getTime();
  const fixed = [
    { price: 100, quantity: 100, time: T10 },
    { price: 102, quantity: 100, time: T10 + 20 * 60_000 },
  ];
  it('2 行目のインは「100 / 102」を価格ごとの塊（区切りは塊の前）・数量は合計・札「エントリー 2」。数量・イン は名指さない', () => {
    // 下書きのイン・数量は 1 つ目の値（factsDraftOf）でも、空でも、要約は保存済みのエントリーから
    const d = draft({ side: 'L', entryPrice: '', quantity: '', exitPrice: '103' });
    const s = tradeSummary(d, {}, {}, undefined, 'JPY', 'record', undefined, undefined, fixed);
    expect(s.line2Parts).toEqual(['L ·', '数量 200 ·', 'イン 100', '/ 102', '→ 決済 103']);
    expect(s.line2).toBe('L · 数量 200 · イン 100 / 102 → 決済 103');
    // 札は向きの後（2 つ目の塊の前）。line2 の文字には入れず、読み上げは「エントリー 2 つ」
    expect(s.line2Mark).toEqual({ text: 'エントリー 2', at: 1 });
    expect(s.spoken).toContain('L、エントリー 2 つ、数量 200');
    expect(s.spoken).toContain('イン 100 / 102');
    // L / S が空でも、札は数量の塊の前
    const noSide = tradeSummary(
      draft({ side: null, exitPrice: '103' }),
      {},
      {},
      undefined,
      'JPY',
      'record',
      undefined,
      undefined,
      fixed,
    );
    expect(noSide.line2Mark?.at).toBe(noSide.line2Parts.findIndex((t) => t.startsWith('数量')));
    expect(s.named.map((n) => n.field)).not.toContain('quantity');
    expect(s.named.map((n) => n.field)).not.toContain('entryPrice');
  });
  it('3 つのエントリーは「イン 100」「/ 101」「/ 99.5」「→ 決済 100.5」（折れた行の頭が区切り・行末に残らない）', () => {
    const three = [
      ...fixed.slice(0, 1),
      { price: 101, quantity: 50 },
      { price: 99.5, quantity: 30 },
    ];
    const s = tradeSummary(
      draft({ side: 'L', exitPrice: '100.5' }),
      {},
      {},
      undefined,
      'JPY',
      'record',
      undefined,
      undefined,
      three,
    );
    expect(s.line2Parts).toEqual([
      'L ·',
      '数量 180 ·',
      'イン 100',
      '/ 101',
      '/ 99.5',
      '→ 決済 100.5',
    ]);
  });
  it('読むだけの行: 番号・イン・数量・時刻（時刻の無いエントリーは時刻なし）', () => {
    expect(fixedEntriesTitle(fixed)).toBe('エントリー（2 つ）');
    expect(fixedEntryRows([...fixed, { price: 10_000, quantity: 0.5 }])).toEqual([
      { label: '1 つ目', parts: ['イン 100', '数量 100', '3/4 10:00'] },
      { label: '2 つ目', parts: ['イン 102', '数量 100', '3/4 10:20'] },
      { label: '3 つ目', parts: ['イン 10,000', '数量 0.5'] },
    ]);
  });
  it('数量の合計は 15 桁に丸める（0.1 + 0.2 = 0.3）', () => {
    expect(totalQuantity([{ quantity: 0.1 }, { quantity: 0.2 }])).toBe(0.3);
  });
});

describe('要約の 3 行と名指し（AC-4・#164）', () => {
  it('例 3: 全部ある → 「US30」「L · 数量 10,000 · イン 100 → 決済 99.2」「3/4 10:00 決済」、名指し 0', () => {
    const s = tradeSummary(E1, readDraft(E1, CAPITAL_1M).errors, {});
    expect(s.name).toBe('US30');
    expect(s.line2).toBe('L · 数量 10,000 · イン 100 → 決済 99.2');
    // 区切りは塊の末尾（折り返した行の頭に「·」「→」が来ない。#164 のレビュー）
    expect(s.line2Parts).toEqual(['L ·', '数量 10,000 ·', 'イン 100 →', '決済 99.2']);
    expect(s.line3).toBe('3/4 10:00 決済');
    expect(s.pnl).toBeUndefined();
    expect(s.spoken).toBe('L、数量 10,000、イン 100、決済 99.2、3/4 10:00 決済');
    expect(s.named).toEqual([]);
    expect(s.read).toBe(false);
  });
  it('例 4: 決済が読めなかった → 「読み取れませんでした: 決済」を名指し、2 行目の決済は「未入力」', () => {
    const d = draft({ side: 'L', entryPrice: '100', exitPrice: '' });
    const s = tradeSummary(d, readDraft(d, CAPITAL_1M).errors, {
      instrumentName: 'read',
      exitPrice: 'unread',
    });
    expect(s.line2).toBe('L · 数量 10,000 · イン 100 → 決済 未入力');
    expect(s.line3).toBe('3/4 10:00 決済');
    expect(s.spoken).toBe('L、数量 10,000、イン 100、決済 未入力、3/4 10:00 決済');
    expect(s.named).toEqual([{ field: 'exitPrice', label: '決済', kind: 'unread' }]);
    expect(s.read).toBe(true);
    expect(namedLabel(s.named[0] as never)).toBe('読み取れませんでした: 決済（取引の欄を開く）');
  });
  it('空の下書き → 6 欄を画面の順に「未入力」で名指し。要約の値も「—」でなく何が未入力か（オーナー「これってなにを意味しているの？」）', () => {
    const s = tradeSummary(EMPTY_DRAFT, {}, {});
    expect(s.name).toBe('銘柄 未入力');
    expect(s.line2).toBe('L / S 未入力 · 数量 未入力 · イン 未入力 → 決済 未入力');
    expect(s.line3).toBe('決済の時刻 未入力');
    expect(s.spoken).toBe('L / S 未入力、数量 未入力、イン 未入力、決済 未入力、決済の時刻 未入力');
    expect(`${s.name}${s.line2}${s.line3}`).not.toContain('—');
    expect(s.named.map((n) => n.label)).toEqual([
      '銘柄',
      'L / S',
      '数量',
      'イン',
      '決済',
      '決済の時刻',
    ]);
    expect(new Set(s.named.map((n) => n.kind))).toEqual(new Set(['missing']));
  });
  it('誤りのある欄は「誤り」で名指し、要約の値は「—」（誤りの値をそのまま出さない。デザインレビュー a5）', () => {
    const d = draft({ side: 'S', entryPrice: '100', exitPrice: 'x' });
    const r = readDraft(d, CAPITAL_1M);
    const s = tradeSummary(d, r.errors, {});
    expect(s.line2).toBe('S · 数量 10,000 · イン 100 → 決済 —');
    expect(s.named).toEqual([{ field: 'exitPrice', label: '決済', kind: 'error' }]);
    expect(NAMED_LEAD.error).toBe('誤り');
  });
  it('#164: 長い名前は切らずにそのまま 1 行目に。L / S と数量は 2 行目の先頭', () => {
    const d = draft({
      instrumentName: '架空ミニ指数先物 26/12 長い名前の銘柄',
      side: 'L',
      quantity: '1',
    });
    const s = tradeSummary(d, {}, {});
    expect(s.name).toBe('架空ミニ指数先物 26/12 長い名前の銘柄');
    expect(s.line2Parts[0]).toBe('L ·');
    expect(s.line2Parts[1]).toBe('数量 1 ·');
  });
  it('#164: 明細の損益が読めていれば 3 行目に口座の通貨の書き方で添える（無い・誤りなら出さない）', () => {
    const d = draft({ side: 'L', entryPrice: '100', exitPrice: '99.2', pnlYen: '-8000' });
    const s = tradeSummary(d, {}, {});
    expect(s.line3).toBe('3/4 10:00 決済 · 明細の損益 −8,000円');
    expect(s.line3Parts).toEqual(['3/4 10:00 決済 ·', '明細の損益 −8,000円']);
    expect(s.pnl).toBe('−8,000円');
    expect(s.spoken).toBe(
      'L、数量 10,000、イン 100、決済 99.2、3/4 10:00 決済、明細の損益 −8,000円',
    );
    expect(tradeSummary(d, {}, {}, undefined, 'USD').line3).toBe(
      '3/4 10:00 決済 · 明細の損益 −8,000.00 USD',
    );
    expect(tradeSummary(d, { pnlYen: '数値を入力してください' }, {}).line3).toBe('3/4 10:00 決済');
    expect(tradeSummary(draft({ pnlYen: '' }), {}, {}).line3).toBe('3/4 10:00 決済');
  });
  it('#164: オプションの形は足の本数と原資産のイン / 決済。足を直した（legsEdited）ときは明細の損益を出さない', () => {
    const d = draft({
      side: null,
      entryPrice: '30000',
      exitPrice: '29500.5',
      pnlYen: '+98000',
      legs: [EMPTY_LEG, EMPTY_LEG],
    });
    const option = {
      legErrors: [],
      autoSide: 'S' as const,
      askSide: false,
      maxLossSelectable: false,
      lossPlanUp: false,
      legsEdited: false,
    };
    const s = tradeSummary(d, {}, {}, option);
    // 向きは Δ・ベガ（判定の枠のプレビューが出る前は目線。L / S の 1 文字を出さない。C86）
    expect(s.line2).toBe('目線 下 · 足 2 · 原資産 イン 30,000 → 決済 29,500.5');
    expect(s.line3).toBe('3/4 10:00 決済 · 明細の損益 +98,000円');
    expect(s.spoken).toBe(
      '目線 下、足 2、原資産 イン 30,000、決済 29,500.5、3/4 10:00 決済、明細の損益 +98,000円',
    );
    const edited = tradeSummary(d, {}, {}, { ...option, legsEdited: true });
    expect(edited.line3).toBe('3/4 10:00 決済');
    expect(edited.pnl).toBeUndefined();
  });
  it('オプションの形で向き（Δ・目線）が出ない・原資産のイン / 決済・決済の時刻が空 → 向きの塊を出さず「未入力」と書く', () => {
    const d = draft({
      instrumentName: '架空225OP',
      side: null,
      entryPrice: '',
      exitPrice: '',
      exitTime: '',
      legs: [EMPTY_LEG, EMPTY_LEG],
    });
    const option = {
      legErrors: [],
      askSide: false,
      maxLossSelectable: false,
      lossPlanUp: false,
      legsEdited: false,
    };
    const s = tradeSummary(d, {}, {}, option);
    expect(s.name).toBe('架空225OP');
    expect(s.line2).toBe('足 2 · 原資産 イン 未入力 → 決済 未入力');
    expect(s.line2Parts).toEqual(['足 2 ·', '原資産 イン 未入力 →', '決済 未入力']);
    expect(s.line3).toBe('決済の時刻 未入力');
    expect(s.spoken).toBe('足 2、原資産 イン 未入力、決済 未入力、決済の時刻 未入力');
    // 名指しのチップは今のまま（数量・L / S は聞かない）
    expect(s.named.map((n) => n.field)).toEqual(['entryPrice', 'exitPrice', 'exitTime']);
    // 編集の形: エントリーの時刻があって決済の時刻が空 → 「3/3 09:00 → 決済の時刻 未入力」
    const e = tradeSummary({ ...d, entryTime: '2026-03-03T09:00' }, {}, {}, option, 'JPY', 'edit');
    expect(e.line3).toBe('3/3 09:00 → 決済の時刻 未入力');
    expect(tradeSummary(d, {}, {}, option, 'JPY', 'edit').line3).toBe('決済の時刻 未入力');
  });
  it('誤りの欄は今のまま「—」（誤りの値を出さず、名指しのチップに任せる）。銘柄・決済の時刻の誤りも', () => {
    const d = draft({ side: 'L', entryPrice: '100', exitPrice: 'x', instrumentName: '?' });
    const s = tradeSummary(
      d,
      { exitPrice: '数値を入力してください', instrumentName: 'x', exitTime: 'x' },
      {},
    );
    expect(s.name).toBe('—');
    expect(s.line2).toBe('L · 数量 10,000 · イン 100 → 決済 —');
    expect(s.line3).toBe('— 決済');
  });
  it('時刻: 端末の時刻の欄は「M/D HH:mm」、タイムゾーンの無い書かれた時刻はそのまま、空は「—」', () => {
    expect(timeText('2026-11-19T14:05')).toBe('11/19 14:05');
    expect(timeText('2026/11/19 05:05')).toBe('2026/11/19 05:05');
    expect(timeText(' ')).toBe('—');
  });
});

describe('#130 のレビュー: 要約の外の欄の誤り（N4）・選ぶ前に戻らない（B1）・中立の文（N5）', () => {
  it('N4: エントリーの時刻・為替の誤りも「誤り」で名指す（押すとその欄へ）', () => {
    const d = draft({
      side: 'L',
      entryPrice: '100',
      exitPrice: '99',
      entryTime: '2026-03-04T11:00',
    });
    const r = readDraft(d, CAPITAL_1M);
    const s = tradeSummary(d, r.errors, {});
    expect(s.named).toEqual([{ field: 'entryTime', label: 'エントリーの時刻', kind: 'error' }]);
    const fx = tradeSummary(draft({}), { fxRate: '0 より大きい数値を入力してください' }, {});
    expect(fx.named.at(-1)).toEqual({ field: 'fxRate', label: '為替', kind: 'error' });
  });
  it('B1: 読み取りが失敗・終わった・無くても、L / S・イン・決済のどれかに値があれば要約（既定の銘柄・数量・時刻だけなら選ぶ前）', () => {
    const filled = draft({ side: 'L', entryPrice: '100', exitPrice: '99' });
    expect(statementArea({ statement: { phase: 'failed' }, draft: filled })).toBe('summary');
    expect(statementArea({ draft: filled })).toBe('summary');
    expect(statementArea({ statement: { phase: 'done' }, draft: draft({ exitPrice: '99' }) })).toBe(
      'summary',
    );
    expect(statementArea({ draft: draft({ side: 'S' }) })).toBe('summary');
    expect(statementArea({ draft: draft({}) })).toBe('pick');
    expect(statementArea({ statement: { phase: 'reading' }, draft: filled })).toBe('reading');
  });
  it('N5: 欄がそろって判定が出ないときは「あと 0 欄」ではなく中立の文', () => {
    const r = readDraft(E1, CAPITAL_1M);
    const { judgment: _j, ...preview } = r.preview;
    const none = { ...r, preview };
    expect(verdictLine(none, [], false)).toEqual({ kind: 'status', text: '判定を見る' });
  });
});

describe('タイムゾーン（AC-5）', () => {
  const tz = { fields: ['exitTime'] as const, choice: null, remembered: false, gap: null };
  it('例 5: 印 tz の欄があれば未選択（choose）、選んで read になれば chosen、欄を直せば出さない', () => {
    expect(timeZoneNeed(tz, { exitTime: 'tz' })).toBe('choose');
    expect(timeZoneNeed({ ...tz, choice: 'GMT' }, { exitTime: 'read' })).toBe('chosen');
    expect(timeZoneNeed(tz, { exitTime: 'edited' })).toBeNull();
    expect(timeZoneNeed(undefined, { exitTime: 'tz' })).toBeNull();
  });
  it('未選択の間、判定の 1 行は「タイムゾーンが未選択」（保存の門で判定が出ていても）', () => {
    const r = gateReading(readDraft(E3, CAPITAL_1M), { reading: false, marks: { exitTime: 'tz' } });
    expect(r.canSave).toBe(false);
    expect(verdictLine(r, [], true)).toEqual({ kind: 'status', text: TZ_PENDING.line });
  });
});

describe('判定の 1 行（AC-9）', () => {
  it('そろえば判定のバッジの段・R・リスク', () => {
    const r = readDraft(E1, CAPITAL_1M);
    const v = verdictLine(r, [], false);
    expect(v.kind).toBe('judged');
    if (v.kind === 'judged') {
      expect(v.grade).toBe(r.preview.judgment?.grade);
      expect(v.r).toBe(r.preview.r);
      expect(v.riskPct).toBe(r.preview.riskPct);
    }
  });
  it('足りない欄は名前（「未入力: 時間足を変えたか」。#290）、読み取り中は「明細を読み取っています」が先', () => {
    const r = readDraft(E10, CAPITAL_1M);
    expect(verdictLine(r, [], false)).toEqual({ kind: 'status', text: '未入力: 時間足を変えたか' });
    const g = gateReading(readDraft(E1, CAPITAL_1M), { reading: true, marks: {} });
    expect(verdictLine(g, [], true)).toEqual({ kind: 'status', text: '明細を読み取っています' });
  });
});

describe('読み取りの後のフォーカス（AC-10）', () => {
  it('読み取り中 → 読めた、で欄にフォーカスが無いときだけ LC へ', () => {
    expect(focusLcAfterRead('reading', 'ready', 'none')).toBe(true);
    expect(focusLcAfterRead('preparing', 'ready', 'none')).toBe(true);
    expect(focusLcAfterRead('reading', 'ready', 'field')).toBe(false);
    expect(focusLcAfterRead('reading', 'failed', 'none')).toBe(false);
    expect(focusLcAfterRead('ready', 'ready', 'none')).toBe(false);
    expect(focusLcAfterRead(undefined, 'ready', 'none')).toBe(false);
  });
});

describe('小さなチャートの枠の 2 行目（AC-7）', () => {
  const base = {
    hasChart: true,
    preparing: false,
    reading: false,
    failed: false,
    timeframe: null,
    suggest: null,
  };
  it('空は「チャートを選ぶ」、読み取り中、案、時間足、指定なし', () => {
    expect(chartSlotLine({ ...base, hasChart: false })).toBe('チャートを選ぶ');
    expect(chartSlotLine({ ...base, reading: true })).toBe('時間足を読み取り中…');
    expect(chartSlotLine({ ...base, suggest: '日足' })).toBe('チャートからは 日足');
    expect(chartSlotLine({ ...base, timeframe: '4 時間足' })).toBe('4 時間足');
    expect(chartSlotLine(base)).toBe('時間足 指定なし');
    expect(chartSlotLine({ ...base, preparing: true })).toBe('準備しています…');
  });
});

describe('2 段（入れる → 振り返る。設計書 K17・2026-11-21）', () => {
  it('段は state の値。省けば振り返る段（状態だけを描くテスト）', () => {
    expect(stageOf({ stage: 'input' })).toBe('input');
    expect(stageOf({ stage: 'review' })).toBe('review');
    expect(stageOf({})).toBe('review');
  });

  it('2 段目の明細の行: 読み取り中・要約・やり直し（失敗・キャンセルで取引の値が無い。選ぶ枠は 1 段目だけ）', () => {
    expect(statementRow({ statement: { phase: 'reading' } })).toBe('reading');
    expect(statementRow({ statement: { phase: 'ready' } })).toBe('summary');
    expect(statementRow({ manual: true })).toBe('summary');
    expect(statementRow({ statement: { phase: 'failed' } })).toBe('retry');
    expect(statementRow({})).toBe('retry');
  });

  it('1 段目の明細の枠: 空・読み取り中・読めた（行の数）。失敗・終わった明細は空の枠（選び直す）', () => {
    expect(stage1Statement(undefined)).toEqual({ kind: 'empty' });
    expect(stage1Statement({ phase: 'done', rows: [] })).toEqual({ kind: 'empty' });
    expect(stage1Statement({ phase: 'failed', rows: [] })).toEqual({ kind: 'empty' });
    expect(stage1Statement({ phase: 'preparing', rows: [] })).toEqual({
      kind: 'filled',
      text: '読み取り中…',
    });
    expect(stage1Statement({ phase: 'ready', rows: [1] })).toEqual({
      kind: 'filled',
      text: '読み取りました',
    });
    expect(stage1Statement({ phase: 'ready', rows: [1, 2] })).toEqual({
      kind: 'filled',
      text: '2 行を読み取りました',
    });
  });

  it('［振り返りへ進む］ は 2 段目に見せるものがあるときだけ（無ければ ［明細なしで手入力］）', () => {
    expect(showProceed({})).toBe(false);
    expect(showProceed({ statement: { phase: 'failed' } })).toBe(false);
    expect(showProceed({ statement: { phase: 'reading' } })).toBe(true);
    expect(showProceed({ manual: true })).toBe(true);
  });

  it('2 段目で入れたものがあれば、読み取りの失敗の後・L / S とインと決済が空でも ［振り返りへ進む］', () => {
    const base = EMPTY_DRAFT;
    const lc = { ...EMPTY_DRAFT, lc: '37500' };
    const legs = { ...EMPTY_DRAFT, legs: [{ ...EMPTY_LEG, strike: '36000' }] };
    expect(showProceed({ statement: { phase: 'failed' }, draft: lc })).toBe(true);
    expect(showProceed({ draft: legs })).toBe(true);
    // 何も入れていなければ今のまま ［明細なしで手入力］
    expect(showProceed({ statement: { phase: 'failed' }, draft: base })).toBe(false);
    // 銘柄の名前だけ（削除の後に残る既定など）は入れたものに数えない
    const named: Draft = { ...base, instrumentName: '架空指数' };
    expect(showProceed({ draft: named })).toBe(false);
  });
});

describe('チャートの枠の 1 行の塊（#212 AC-3・AC-6。ui-guidelines 10.3）', () => {
  const none = {
    hasChart: false,
    preparing: false,
    reading: false,
    failed: false,
    timeframe: null,
    suggest: null,
  };
  const has = { ...none, hasChart: true };

  it('例 1: 読めた値の案は「チャートからは」と時間足の塊（時間足は中で折らない）', () => {
    const parts = chartSlotParts({ ...has, timeframe: '4 時間足', suggest: '15 分足' });
    expect(parts).toEqual([
      { text: 'チャートからは', atom: false },
      { text: '15 分足', atom: true },
    ]);
    expect(joinParts(parts)).toBe('チャートからは 15 分足');
  });

  it('時間足は atom・文（読み取り中・指定なし・印）は atom でない', () => {
    expect(chartSlotParts({ ...has, timeframe: '日足' })).toEqual([{ text: '日足', atom: true }]);
    for (const c of [
      { ...has, reading: true },
      has,
      { ...has, change: '差し替え済み' },
      { ...none, preparing: true },
      { ...none, failed: true },
      none,
    ]) {
      expect(chartSlotParts(c).every((p) => !p.atom)).toBe(true);
    }
  });
});

describe('2 段目の明細の行の状態の文（#166 R1・R4・R5。例は Issue の表）', () => {
  const ready = (
    rows: number,
    extra: { raw?: number; index?: number; notice?: string | null } = {},
  ) => ({
    phase: 'ready' as const,
    rows: Array.from({ length: rows }, (_, i) => i),
    ...(extra.raw === undefined ? {} : { raw: Array.from({ length: extra.raw }, (_, i) => i) }),
    index: extra.index ?? 0,
    notice: extra.notice ?? null,
  });

  it('#1: 1 行の明細、全欄読めた → 「読み取りました」', () => {
    expect(statementStatus(ready(1), 0)).toEqual({ kind: 'done', text: '読み取りました', need: 0 });
  });
  it('#2: 2 行の明細 → 「2 行を読み取りました」（1 段目と同じ言い方）', () => {
    expect(statementStatus(ready(2), 0)).toEqual({
      kind: 'done',
      text: '2 行を読み取りました',
      need: 0,
    });
    expect(stage1Statement(ready(2))).toEqual({ kind: 'filled', text: '2 行を読み取りました' });
  });
  it('#3: オプションの 3 行が 2 件にまとまる → 「2 件（明細の 3 行）を読み取りました」', () => {
    expect(statementStatus(ready(2, { raw: 3 }), 0)).toEqual({
      kind: 'done',
      text: '2 件（明細の 3 行）を読み取りました',
      need: 0,
    });
  });
  it('#4: 名指す欄が 2 つ → 後ろに「 · 入力が必要な欄 2」。1 つなら 1、0 なら付けない', () => {
    expect(statementStatus(ready(1), 2)?.text).toBe('読み取りました · 入力が必要な欄 2');
    expect(statementStatus(ready(1), 1)?.text).toBe('読み取りました · 入力が必要な欄 1');
    expect(statementStatus(ready(2), 1)?.text).toBe('2 行を読み取りました · 入力が必要な欄 1');
    expect(statementStatus(ready(1), 0)?.text).toBe('読み取りました');
  });
  it('#9・#10: 読み取り中にキャンセルした（statement は無い）→ 「読み取りをキャンセルしました」', () => {
    expect(statementStatus(undefined, 0, true)).toEqual({
      kind: 'cancelled',
      text: '読み取りをキャンセルしました',
    });
    expect(READ_CANCELLED).toBe('読み取りをキャンセルしました');
    // 値の有無（#9 / #10）で文は変わらない（名指しの数も付けない）
    expect(statementStatus(undefined, 3, true)?.text).toBe('読み取りをキャンセルしました');
  });
  it('読み取り中 → 「読み取り中…」（読み上げの領域は読み取り中から同じ要素。R2）', () => {
    for (const phase of ['preparing', 'reading'] as const) {
      expect(statementStatus({ phase, rows: [], index: 0, notice: null }, 0)).toEqual({
        kind: 'reading',
        text: '読み取り中…',
      });
      // 新しい読み取りを始めたらキャンセルの文より読み取り中（R4）
      expect(statementStatus({ phase, rows: [], index: 0, notice: null }, 0, true)?.kind).toBe(
        'reading',
      );
    }
  });
  it('#14: 次の行へ進んで知らせが出ている → 完了の文の代わりに知らせ（同じ 1 行。2 つ並べない。R5・#180 の R1）', () => {
    expect(
      statementStatus(
        ready(2, { index: 1, notice: '1 / 2 行目を記録しました。次の行（2 / 2）です' }),
        0,
      ),
    ).toEqual({ kind: 'notice', text: '1 / 2 行目を記録しました。次の行（2 / 2）です' });
    // 知らせの無い 2 行目以降は出さない
    expect(statementStatus(ready(2, { index: 1 }), 0)).toBeNull();
  });
});

describe('次の行の知らせを名前の上の 1 行へ（#180 の例 #1〜#4）', () => {
  const ready = (rows: number, index: number, notice: string | null) => ({
    phase: 'ready' as const,
    rows: Array.from({ length: rows }, (_, i) => i),
    index,
    notice,
  });
  it('#1〜#4: 記録した・スキップした・ポジションを分けた / まとめた → その文（入力が必要な欄の数は足さない）', () => {
    const cases: [number, number, string][] = [
      [2, 1, rowSaved(0, 2)],
      [3, 1, rowSaved(0, 3)],
      [3, 2, rowSaved(1, 3)],
      [2, 1, rowSkipped(0, 2)],
      [3, 1, rowSaved(0, 3, '件目')],
      [3, 0, POSITION_SPLIT(2, 3)],
      [2, 0, POSITION_MERGED(2)],
    ];
    for (const [rows, index, notice] of cases) {
      expect(statementStatus(ready(rows, index, notice), 3)).toEqual({
        kind: 'notice',
        text: notice,
      });
    }
    expect(rowSaved(0, 2)).toBe('1 / 2 行目を記録しました。次の行（2 / 2）です');
    expect(rowSaved(1, 3)).toBe('2 / 3 行目を記録しました。次の行（3 / 3）です');
    expect(rowSkipped(0, 2)).toBe('1 / 2 行目をスキップしました。次の行（2 / 2）です');
    expect(POSITION_SPLIT(2, 3)).toBe(
      '足を別のポジションにしました。次の取引（2 / 3）で記録します',
    );
  });
  it('#5: 知らせの無い最初の行は完了の文のまま。キャンセル・読み取り中が先（知らせを持ったまま読み直しても「読み取り中…」）', () => {
    expect(statementStatus(ready(2, 0, null), 0)?.kind).toBe('done');
    expect(
      statementStatus({ phase: 'reading', rows: [], index: 1, notice: rowSaved(0, 2) }, 0)?.kind,
    ).toBe('reading');
    expect(
      statementStatus({ ...ready(2, 1, rowSaved(0, 2)), reverted: { kind: 'cancelled' } }, 0, true),
    ).toEqual({ kind: 'cancelled', text: '読み取りをキャンセルしました' });
  });
  it('知らせを文ごとに分ける（画面は文の間で折る）。つなげると元の文', () => {
    expect(sentencesOf(rowSaved(0, 2))).toEqual([
      '1 / 2 行目を記録しました。',
      '次の行（2 / 2）です',
    ]);
    expect(sentencesOf(POSITION_MERGED(2))).toEqual(['次のポジションの足 2 本を入れました']);
    for (const t of [rowSaved(1, 3), rowSkipped(0, 2), POSITION_SPLIT(2, 3), 'A。B。', '']) {
      expect(sentencesOf(t).join('')).toBe(t);
    }
    // 端: 空・「。」だけ・連続・末尾の「。」・同じ文の繰り返し（空の文を作らない）
    expect(sentencesOf('')).toEqual([]);
    expect(sentencesOf('。')).toEqual(['。']);
    expect(sentencesOf('A。。B')).toEqual(['A。', '。', 'B']);
    expect(sentencesOf('A。B。')).toEqual(['A。', 'B。']);
    expect(sentencesOf('A。A。')).toEqual(['A。', 'A。']);
  });
  it('画面と core のソースに後読みの正規表現が無い（古い Safari で画面のスクリプト全体が読めなくなる。#180 のコードレビュー 3）', () => {
    const src = import.meta.glob(['../../ui/src/**/*.{ts,tsx}', '../../core/**/*.ts'], {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>;
    expect(Object.keys(src).length).toBeGreaterThan(50);
    const hits = Object.entries(src)
      .filter(([, body]) => /\(\?<[=!]/.test(body))
      .map(([path]) => path);
    expect(hits).toEqual([]);
  });
  it('#8: 行を見終えた（1 段目の知らせ）・失敗 → 出さない', () => {
    expect(
      statementStatus(
        { phase: 'done', rows: [], index: 0, notice: '明細のすべての行を確認しました' },
        0,
      ),
    ).toBeNull();
    expect(
      statementStatus({ phase: 'failed', rows: [], index: 0, notice: rowSaved(0, 2) }, 0),
    ).toBeNull();
  });
  it('失敗（決まった文言の警告のまま）・行を見終えた・#15 手入力（明細なし）→ 出さない', () => {
    expect(statementStatus({ phase: 'failed', rows: [], index: 0, notice: null }, 0)).toBeNull();
    expect(
      statementStatus(
        { phase: 'done', rows: [], index: 0, notice: '明細のすべての行を確認しました' },
        0,
      ),
    ).toBeNull();
    expect(statementStatus(undefined, 0)).toBeNull();
    expect(statementStatus(undefined, 2, false)).toBeNull();
  });
});

describe('明細の行の 1 回だけの動き（#166 R3）', () => {
  it('読み取り中から読めた・失敗したへ移ったときだけ', () => {
    for (const before of ['preparing', 'reading'] as const) {
      expect(readFinished(before, 'ready')).toBe(true);
      expect(readFinished(before, 'failed')).toBe(true);
      // キャンセル（statement が消える）は動かさない
      expect(readFinished(before, undefined)).toBe(false);
      expect(readFinished(before, 'reading')).toBe(false);
    }
    expect(readFinished('preparing', 'reading')).toBe(false);
    // 次の行へ進む・読めた後の描き直し・手入力は動かさない
    expect(readFinished('ready', 'ready')).toBe(false);
    expect(readFinished(undefined, 'ready')).toBe(false);
    expect(readFinished('ready', 'done')).toBe(false);
    expect(readFinished('failed', 'failed')).toBe(false);
  });
});

describe('読み直しをやめて前の明細に戻した文（#184 R6）', () => {
  const st = (reverted: { kind: 'failed' | 'cancelled' }) => ({
    phase: 'ready' as const,
    rows: [0],
    index: 0,
    notice: null,
    reverted,
  });

  it('キャンセルで戻した → キャンセルの文、失敗で戻した → 状態の文なし（決まった文言の警告を別に出す）', () => {
    expect(statementStatus(st({ kind: 'cancelled' }), 0, true)).toEqual({
      kind: 'cancelled',
      text: '読み取りをキャンセルしました',
    });
    expect(statementStatus(st({ kind: 'failed' }), 2)).toBeNull();
  });
});

describe('読み直しの文（#184 のデザインレビュー 1・5）', () => {
  it('失敗で前の明細に戻した文 = 決まった文言の 1 文目 +「前の明細に戻しました。」（次にすることの文は付けない）', () => {
    expect(revertedMessage('今は読み取りを使えません。手入力してください。')).toBe(
      '今は読み取りを使えません。前の明細に戻しました。',
    );
    expect(
      revertedMessage('読み取れませんでした。もう一度貼り付けるか、手入力してください。'),
    ).toBe(`読み取れませんでした。${REVERTED_TAIL}`);
    expect(revertedMessage('句点の無い文')).toBe(`句点の無い文${REVERTED_TAIL}`);
  });

  it('読み直しの途中は「別の明細を読み取り中…」（1 枚目は今の「読み取り中…」）', () => {
    const reading = { phase: 'reading' as const, rows: [], index: 0, notice: null };
    expect(statementStatus({ ...reading, rereading: true }, 0)?.text).toBe('別の明細を読み取り中…');
    expect(statementStatus(reading, 0)?.text).toBe('読み取り中…');
  });
});

describe('今の件がオプションのポジションの明細か（#288）', () => {
  it('読めた明細の今の件が足のまとまりなら true、先物の行・読み取り中・明細なしは false', () => {
    const opt = { legs: [{}] };
    expect(optionStatement({ phase: 'ready', index: 0, rows: [opt] })).toBe(true);
    expect(optionStatement({ phase: 'ready', index: 1, rows: [opt, {}] })).toBe(false);
    expect(optionStatement({ phase: 'reading', index: 0, rows: [opt] })).toBe(false);
    expect(optionStatement(undefined)).toBe(false);
  });
});

describe('#282 編集の画面の要約の 4 行（AC-4・AC-5。例の番号は Issue の表）', () => {
  const ex1 = {
    ...E2,
    entryTime: '2026-03-03T09:00',
    pnlYen: '-8000',
    feeYen: '120',
  } as Draft;
  it('例 1: 3 行目が時刻の行「エントリー → 決済」、4 行目が「損益 −8,000円 · 手数料 120円」', () => {
    const s = tradeSummary(ex1, readDraft(ex1, CAPITAL_1M).errors, {}, undefined, 'JPY', 'edit');
    expect(s.line2).toBe('L · 数量 10,000 · イン 100 → 決済 99.5');
    expect(s.line3).toBe('3/3 09:00 → 3/4 10:00');
    expect(s.line3Parts).toEqual(['3/3 09:00 →', '3/4 10:00']);
    expect(s.line4).toBe('損益 −8,000円 · 手数料 120円');
    expect(s.line4Parts).toEqual(['損益 −8,000円 ·', '手数料 120円']);
    expect(s.pnl).toBe('−8,000円');
    expect(s.spoken).toContain(
      'エントリーの時刻 3/3 09:00、決済の時刻 3/4 10:00、損益 −8,000円、手数料 120円',
    );
    expect(s.named).toEqual([]);
  });
  it('例 2: エントリーの時刻・手数料が空 → 「3/4 10:00 決済」「損益 −8,000円 · 手数料 未入力」', () => {
    const d = { ...ex1, entryTime: '', feeYen: '' } as Draft;
    const s = tradeSummary(d, readDraft(d, CAPITAL_1M).errors, {}, undefined, 'JPY', 'edit');
    expect(s.line3).toBe('3/4 10:00 決済');
    expect(s.line4).toBe('損益 −8,000円 · 手数料 未入力');
    expect(s.spoken).toContain('手数料 未入力');
    expect(s.spoken).not.toContain('エントリーの時刻');
  });
  it('損益も無い取引は「損益 未入力 · 手数料 未入力」（行は常に出す）', () => {
    const d = { ...ex1, pnlYen: '', feeYen: '' } as Draft;
    const s = tradeSummary(d, readDraft(d, CAPITAL_1M).errors, {}, undefined, 'JPY', 'edit');
    expect(s.line4).toBe('損益 未入力 · 手数料 未入力');
    expect(s.pnl).toBeUndefined();
  });
  it('例 4: 手数料・損益の誤りは「—」にして名指す（記録する画面の 3 行の形は名指さない = 今のまま）', () => {
    const d = { ...ex1, feeYen: 'abc', pnlYen: 'x' } as Draft;
    const errors = readDraft(d, CAPITAL_1M).errors;
    expect(errors.feeYen).toBeDefined();
    const s = tradeSummary(d, errors, {}, undefined, 'JPY', 'edit');
    expect(s.line4).toBe('損益 — · 手数料 —');
    expect(s.named.map((n) => [n.field, n.kind])).toEqual([
      ['pnlYen', 'error'],
      ['feeYen', 'error'],
    ]);
    const rec = tradeSummary(d, errors, {});
    expect(rec.named).toEqual([]);
    expect(rec.line4).toBeUndefined();
  });
  it('例 10・KEEP-3: 記録する画面の形（省いた）は 3 行のまま（3 行目 = 決済の時刻・明細の損益）', () => {
    const s = tradeSummary(ex1, readDraft(ex1, CAPITAL_1M).errors, {});
    expect(s.line3).toBe('3/4 10:00 決済 · 明細の損益 −8,000円');
    expect(s.line4).toBeUndefined();
    expect(s.line4Parts).toBeUndefined();
  });
});

describe('#282 のレビュー F1・F2: 足を持つ取引の 4 行目', () => {
  const base = { ...E2, pnlYen: '-8000', feeYen: '120' } as Draft;
  const opt = (o: Record<string, unknown>) =>
    ({ legsEdited: false, ...o }) as unknown as NonNullable<Parameters<typeof tradeSummary>[3]>;
  it('F1: 明細から追加した足の手数料は手数料に加えた合計「手数料（合計）」で出す（保存の本文と同じ値）', () => {
    const s = tradeSummary(base, {}, {}, opt({ addedFees: 30, summedPnl: -7000 }), 'JPY', 'edit');
    expect(s.line4).toBe('損益（合計） −7,000円 · 手数料（合計） 150円');
    expect(s.spoken).toContain('手数料（合計） 150円');
    // 手数料の欄が空でも加えた分だけ
    const empty = tradeSummary(
      { ...base, feeYen: '' } as Draft,
      {},
      {},
      opt({ addedFees: 30 }),
      'JPY',
      'edit',
    );
    expect(empty.line4).toBe('損益 −8,000円 · 手数料（合計） 30円');
  });
  it('F2: 足を編集して明細の損益を外したときは「—」で、読み上げは「未入力」ではなく外した理由', () => {
    const s = tradeSummary(base, {}, {}, opt({ legsEdited: true }), 'JPY', 'edit');
    expect(s.line4).toBe('損益 — · 手数料 120円');
    expect(s.spoken).toContain(`損益 ${PNL_LEGS_EDITED_SPOKEN}`);
    expect(s.spoken).not.toContain('損益 未入力');
  });
});

describe('2 段目の戻るの層（#327・規則 B3）', () => {
  it('1 段目から 2 段目へ進んだら積む（例 #1・#2）', () => {
    expect(stageLayerNext(false, 'input', 'review')).toBe(true);
  });
  it('開いたときに 2 段目・保存の失敗で 2 段目へ戻ったときは積まない（例 #4）', () => {
    expect(stageLayerNext(false, 'review', 'review')).toBe(false);
    expect(stageLayerNext(false, null, 'review')).toBe(false);
  });
  it('2 段目の中の移り（読み取り・次の行）は今のまま', () => {
    expect(stageLayerNext(true, 'review', 'review')).toBe(true);
  });
  it('1 段目へ戻った・保存を押した（入力中でない）は外す（例 #5・#7）', () => {
    expect(stageLayerNext(true, 'review', 'input')).toBe(false);
    expect(stageLayerNext(true, 'review', null)).toBe(false);
  });
  it('1 段目のまま・読み込み中は積まない（例 #9）', () => {
    expect(stageLayerNext(false, 'input', 'input')).toBe(false);
    expect(stageLayerNext(false, null, 'input')).toBe(false);
    expect(stageLayerNext(false, null, null)).toBe(false);
  });
  it('選ぶ画面の予約: 1 段目のまま保つ間（hold）だけ残し、終われば外す。2 段目へ進めばそのまま', () => {
    expect(stageLayerNext(true, 'input', 'input', true)).toBe(true);
    expect(stageLayerNext(true, 'input', 'input', false)).toBe(false);
    expect(stageLayerNext(true, 'input', 'review', false)).toBe(true);
    // 予約していなければ hold だけでは積まない・入力中でなければ外す
    expect(stageLayerNext(false, 'input', 'input', true)).toBe(false);
    // 保存の予約: 保存中・保存の後（入力中でない）も hold の間は保つ
    expect(stageLayerNext(true, 'review', null, true)).toBe(true);
    expect(stageLayerNext(false, 'review', null, true)).toBe(false);
  });
  it('入力中の段は editing のときだけ', () => {
    expect(editingStageOf({ phase: 'editing', stage: 'input' })).toBe('input');
    expect(editingStageOf({ phase: 'editing' })).toBe('review');
    for (const phase of ['loading', 'saving', 'saved', 'error'])
      expect(editingStageOf({ phase, stage: 'review' })).toBeNull();
  });
});
