// 約定の履歴から取り込む画面の文（ui/src/lib/fill-import-view.ts。Issue #364）。値はすべて架空
import { describe, expect, it } from 'vitest';
import { buildImport, type ImportModel } from '../../ui/src/lib/fill-import';
import type { InstrumentAddition } from '../../ui/src/lib/fill-import-additions';
import {
  additionHints,
  additionKindLine,
  additionSuggestion,
  additionsBadge,
  additionsRowNote,
  additionsRowText,
  additionsSheetTitle,
  additionsStatus,
  COMMON_CURRENCIES,
  candidateLines,
  clockSpan,
  confirmSummary,
  currencyChoices,
  currencyField,
  emptyReasonText,
  emptyShowsSkipRow,
  FUTURE_MULTIPLIER_HINT,
  failedText,
  fixableCount,
  fixableText,
  importAccountSelect,
  importDays,
  legsSheetTitle,
  mergeLabel,
  middleEllipsis,
  PNL_UNKNOWN,
  POSITION_ACTIONS,
  positionEditText,
  positionLegLine,
  positionLines,
  primaryOf,
  retryText,
  SAVE_FAILURE_TEXT,
  savedText,
  savingText,
  showSplit,
  skipText,
  skipTotalOf,
  splitLabel,
  toggleAllLabel,
  unreadLine,
  unreadText,
} from '../../ui/src/lib/fill-import-view';
import { defaultAccount } from './helpers/accounts';
import {
  E1,
  FILL_INSTRUMENTS,
  type FillSpec,
  fill,
  OPT_E1,
  OPT_INSTRUMENTS,
  type OptSpec,
  optSpec,
} from './helpers/fill-rows';

const model = (specs = E1) =>
  buildImport({
    images: [{ rows: specs.map(fill) }],
    zone: 'jst',
    instruments: FILL_INSTRUMENTS,
    accounts: [defaultAccount(1_000_000)],
    accountId: 'default',
    saved: [],
  });

describe('fill-import-view', () => {
  it('取り込まない理由の 1 行（行 / 件・名前・欄）', () => {
    expect(skipText({ kind: 'unlisted', count: 1, names: ['先物Z'] })).toBe(
      '銘柄が一覧に無い（先物Z） 1 件',
    );
    expect(skipText({ kind: 'invalid', count: 1, fields: ['exitPrice'] })).toBe(
      '取引の欄の誤り（決済） 1 件',
    );
    // #377: オプションの約定はポジションに組む（組めない行だけを数える）
    expect(skipText({ kind: 'optionUnreadable', count: 3 })).toBe(
      'オプションの限月・P / C・行使価格が読めない行 3 行',
    );
    expect(skipText({ kind: 'optionHeld', count: 1 })).toBe('保有中のポジション 1 件');
    expect(skipText({ kind: 'held', count: 1 })).toBe('保有中（決済の約定が無い新規） 1 件');
  });

  it('読めなかったファイル（#392 の AC-9・例 #14・#16・#17）', () => {
    // 数は右の列（取り込まない理由の行と同じ形）、括弧の中はファイルの名前（#392 のデザインレビュー 6）
    expect(unreadLine({ reason: 'notFillCsv', files: [1], names: ['a.csv'] })).toEqual({
      name: '約定の履歴の CSV として読めません',
      detail: 'a.csv',
      count: '1 件',
    });
    expect(unreadText({ reason: 'notCsv', files: [1], names: ['chart.png'] })).toBe(
      '対応していない形式のファイル（chart.png） 1 件',
    );
    expect(unreadText({ reason: 'tooLarge', files: [2], names: ['big.csv'] })).toBe(
      '大きすぎて読めません（big.csv） 1 件',
    );
    expect(
      unreadText({
        reason: 'overCap',
        files: [31, 32, 33, 34],
        names: ['f31.csv', 'f32.csv', 'f33.csv', 'f34.csv'],
      }),
    ).toBe('1 回に 30 ファイルまで（f31.csv・f32.csv・f33.csv ほか 1） 4 件');
    expect(unreadText({ reason: 'unreadable', files: [3], names: ['x.csv'] })).toBe(
      'ファイルを読み込めません（x.csv） 1 件',
    );
    // 長い名前は中央を省く（頭と拡張子が残る）
    const long = 'fills-2026-12-01-to-2026-12-31-account-main.csv';
    const cut = middleEllipsis(long);
    expect(Array.from(cut)).toHaveLength(24);
    expect(cut.startsWith('fills-2026-')).toBe(true);
    expect(cut.endsWith('-main.csv')).toBe(true);
    expect(cut).toContain('…');
    expect(middleEllipsis('short.csv')).toBe('short.csv');
  });

  it('取り込む取引の 1 行（E1・E4 の札）', () => {
    const c = model().candidates[0];
    const v = candidateLines(c?.view as never);
    // 行の頭は時刻（エントリー → 決済）、2 行目は価格と単位つきの数量（日付は日の束の見出し。#392 のデザインレビュー 2）
    expect(v).toEqual({
      clock: '10:00 → 11:00',
      head: '先物A · L',
      entries: null,
      time: '決済 12/01 11:00',
      prices: '100 → 99.5 · 数量 100',
      sub: '100 → 99.5 · 数量 100',
      dated: '12/01 11:00 · 100 → 99.5 · 数量 100',
      label: '先物A L 12/01 11:00 決済を取り込む',
      detail: '100 → 99.5 · 数量 100 · 損益 −50円',
    });
    const two = model([
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'openBuy', at: '09:30', price: 98, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 2 },
    ]).candidates[0];
    expect(candidateLines(two?.view as never).entries).toBe('エントリー 2');
    expect(candidateLines(two?.view as never).prices).toBe('100 / 98 → 101 · 数量 2');
    expect(candidateLines(two?.view as never).clock).toBe('09:00 → 10:00');
    // 読み上げの説明は見える行と同じ中身（エントリーの数・価格と数量・損益。N2）
    expect(candidateLines(two?.view as never).detail).toMatch(
      /^エントリー 2 · 100 \/ 98 → 101 · 数量 2 · 損益 /,
    );
  });

  it('日の束・時刻・直せる件数（#392 のデザインレビュー 2・5）', () => {
    const H = 3_600_000;
    // 日本時間 2026-12-01 23:00 と 2026-12-02 01:00
    const d1 = Date.UTC(2026, 11, 1, 14);
    const d2 = d1 + 2 * H;
    expect(clockSpan(d1 - H, d1)).toBe('22:00 → 23:00');
    expect(clockSpan(d1, d2)).toBe('12/01 23:00 → 01:00');
    const m = model([
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
      { kind: 'openBuy', at: '10:30', price: 100, qty: 1 },
      { kind: 'closeSell', at: '11:00', price: 101, qty: 1 },
    ]);
    const days = importDays(m?.candidates ?? []);
    expect(days.map((d) => [d.key, d.title, d.summary, d.items.length])).toEqual([
      ['2026-12-01', '12/01（火）', '2 件', 2],
    ]);
    expect(importDays([])).toEqual([]);
    expect(fixableCount(null)).toBe(0);
    expect(fixableCount(m)).toBe(0);
    expect(
      fixableCount({
        ...m,
        skipped: [
          { kind: 'unlisted', count: 2, names: ['先物Z'] },
          { kind: 'held', count: 1 },
        ],
      }),
    ).toBe(2);
    expect(fixableText(2)).toBe('直せる 2 件');
  });

  it('主のボタンと押せない理由（E9）', () => {
    expect(primaryOf({ model: model(), selected: 1, checking: false })).toEqual({
      label: '取り込む（1 件）',
      blocked: null,
    });
    const held = model([{ kind: 'openBuy', at: '09:00', price: 100, qty: 1 }]);
    expect(primaryOf({ model: held, selected: 0, checking: false })).toEqual({
      label: '取り込む（0 件）',
      blocked: '取り込む取引がありません',
    });
    expect(primaryOf({ model: model(), selected: 0, checking: false }).blocked).toBe(
      '取り込む取引を選んでください',
    );
  });

  it('保存の文', () => {
    expect(savingText(3, 10)).toBe('保存中… 3 / 10');
    expect(savedText(2)).toBe('2 件を振り返り待ちに保存しました');
    expect(failedText(1)).toBe('1 件を保存できませんでした');
  });

  it('損益が出せない行の読み上げは 0 と取り違えない文（R2-1）', () => {
    const v = model().candidates[0]?.view as NonNullable<
      ReturnType<typeof model>['candidates'][0]
    >['view'];
    const detail = candidateLines({ ...v, pnl: null }).detail;
    expect(detail.endsWith(PNL_UNKNOWN)).toBe(true);
    expect(PNL_UNKNOWN).toBe('損益は出せません');
  });

  it('要約のカード・取り込まないものの数・0 件の理由の要約・すべて選択の文（デザイン 4・5・8）', () => {
    const m = model([
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 5 },
      { kind: 'openBuy', at: '09:00', price: 5, qty: 1, form: 'option' },
      { kind: 'openBuy', at: '09:00', price: 5, qty: 1, form: 'option' },
    ]);
    const unread = [{ reason: 'notFillCsv' as const, files: [3, 4], names: ['c.csv', 'd.csv'] }];
    // 保有中 1 + 見つからない決済 1 + オプションの読めない行 2 行（#377）+ 読めない CSV 2 件
    expect(skipTotalOf({ model: m, unread })).toBe(6);
    expect(confirmSummary(3, 6)).toEqual({
      title: '3 件を取り込みます',
      skip: '取り込まない 6 件',
    });
    expect(confirmSummary(3, 0).skip).toBeNull();
    expect(emptyReasonText({ model: m, unread })).toBe(
      'オプションの限月・P / C・行使価格が読めない行 2 行・約定の履歴の CSV として読めません 2 件 ほか 2',
    );
    expect(emptyReasonText({ model: null, unread: [] })).toBeNull();
    // 理由が 1 種類: 説明の 1 行・件数の行は出さない
    const held = model([{ kind: 'openBuy', at: '09:00', price: 100, qty: 1 }]);
    expect(emptyReasonText({ model: held, unread: [] })).toBe(
      '保有中（決済の約定が無い新規）が 1 件ありました',
    );
    expect(emptyShowsSkipRow({ model: held, unread: [] })).toBe(false);
    expect(
      emptyShowsSkipRow({
        model: held,
        unread: [{ reason: 'notCsv', files: [1], names: ['a.png'] }],
      }),
    ).toBe(true);
    expect(emptyShowsSkipRow({ model: m, unread })).toBe(true);
    expect([toggleAllLabel(true), toggleAllLabel(false)]).toEqual(['すべて解除', 'すべて選択']);
  });

  it('取り込みの画面の口座の欄: 2〜3 つで長い名前があれば select（2 回目の 1）', () => {
    expect(importAccountSelect([{ name: '口座 1' }, { name: '口座 C' }])).toBe(false);
    expect(importAccountSelect([{ name: '口座 1' }, { name: '架空の長い名前の口座' }])).toBe(true);
    expect(importAccountSelect([{ name: '架空の長い名前の口座' }])).toBe(false);
    const four = ['a', 'b', 'c', '架空の長い名前の口座'].map((name) => ({ name }));
    expect(importAccountSelect(four)).toBe(false); // 4 つ以上はもとから select
  });
});

// ── オプションのポジションの文（#377 の R7）──
describe('オプションのポジションの文', () => {
  const opt = (specs: readonly OptSpec[], extra: readonly FillSpec[] = []) =>
    buildImport({
      images: [{ rows: [...specs.map(optSpec), ...extra].map(fill) }],
      zone: 'jst',
      instruments: OPT_INSTRUMENTS,
      accounts: [defaultAccount(1_000_000)],
      accountId: 'default',
      saved: [],
    });

  it('行の文（向き・原資産の価格なし）と足の 1 行', () => {
    const m = opt(OPT_E1);
    const v = m.positions[0]?.view;
    if (!v) throw new Error('ポジションが無い');
    expect(positionLines(v)).toEqual({
      // 取引の行と同じ頭の時刻（日をまたぐので建てた日つき。#392 の PR-2 のデザインレビュー 1）
      clock: '12/01 10:00 → 14:00',
      head: 'XYZオプション',
      sub: '12/01 10:00 → 12/10 14:00',
      label: 'XYZオプション 足 2 12/10 14:00 決済を取り込む',
      detail: 'エントリー 12/01 10:00 → 決済 12/10 14:00 · 損益 +58,000円',
      legsButton: '足 2 本',
      legsLabel: 'XYZオプション の足 2 本を見る',
    });
    expect(v.legs.map(positionLegLine)).toEqual([
      {
        head: '売り 2 · P 36,000 · 2027-01',
        times: '12/01 10:00 → 12/10 14:00',
        prices: '120 → 50',
        sub: '12/01 10:00 → 12/10 14:00 · 120 → 50',
      },
      {
        head: '買い 2 · P 35,000 · 2027-01',
        times: '12/01 10:00 → 12/10 14:00',
        prices: '60 → 20',
        sub: '12/01 10:00 → 12/10 14:00 · 60 → 20',
      },
    ]);
    expect(legsSheetTitle(2)).toBe('足（2 本）');
    // 同じ限月・P / C・行使価格・売買・枚数の足を価格で見分ける（見える文字「分ける」を含む）
    expect(splitLabel(v.legs[1] as never)).toBe(
      '買い 2 · P 35,000 · 2027-01 · 60 → 20 の足を別のポジションに分ける',
    );
    // 先頭の足・足 1 本のポジションには出さない
    expect([0, 1].map((i) => showSplit(true, i))).toEqual([false, true]);
    expect(showSplit(false, 1)).toBe(false);
    expect(positionEditText({ kind: 'split', legs: 1 })).toBe('足 1 本を別のポジションにしました');
    expect(positionEditText({ kind: 'merge', legs: 2 })).toBe(
      '次のポジションの足 2 本を入れました',
    );
    expect(retryText(1)).toBe('もう一度（1 件）');
  });

  it('満期で消えた足: 決済は「満期 MM/DD」（SQ の日の終わりの時刻は出さない）・足は「→ 0 満期で消滅（決済値 0）」・損益が出なければ「—」の文', () => {
    const m = opt(
      [{ at: '2026-12-20 10:00', kind: 'openSell', strike: 34000, qty: 1, price: 50 }],
      [
        { kind: 'openBuy', at: '09:00', date: '2027-01-15', price: 100, qty: 1 },
        { kind: 'closeSell', at: '10:00', date: '2027-01-15', price: 101, qty: 1 },
      ],
    );
    const v = m.positions[0]?.view;
    if (!v) throw new Error('ポジションが無い');
    expect(positionLines(v).sub).toBe('12/20 10:00 → 満期 01/08');
    expect(positionLines(v).clock).toBe('12/20 10:00 → 満期');
    expect(positionLines(v).label).toBe('XYZオプション 足 1 満期 01/08 決済を取り込む');
    expect(positionLines(v).detail).toContain('エントリー 12/20 10:00 → 決済 満期 01/08');
    expect(positionLegLine(v.legs[0] as never).sub).toBe(
      '12/20 10:00 → 01/08 · 50 → 0 満期で消滅（決済値 0）',
    );
    expect(positionLines({ ...v, pnl: null }).detail).toContain(PNL_UNKNOWN);
  });

  it('ポジションだけでも主のボタンを押せる・入れる操作の読み上げに時刻', () => {
    const m = opt(OPT_E1);
    expect(m.candidates).toEqual([]);
    expect(primaryOf({ model: m, selected: 1, checking: false })).toEqual({
      label: '取り込む（1 件）',
      blocked: null,
    });
    expect(mergeLabel(Date.UTC(2026, 11, 5, 2))).toBe(
      '12/05 11:00 にエントリーした次のポジションをここに入れる',
    );
    expect(POSITION_ACTIONS).toEqual({
      split: '分ける',
      merge: '次のポジションをここに入れる',
      mergeTooMany: '合わせると足が 11 本以上になります',
      undo: '元に戻す',
    });
  });
});

describe('追加する銘柄の様子と主のボタン（#390 の E5・E7）', () => {
  const pair = (sym: string, h: number) => [
    { kind: 'openBuy' as const, at: `${h}:00`, price: 100, qty: 1, symbol: sym },
    { kind: 'closeSell' as const, at: `${h}:30`, price: 101, qty: 1, symbol: sym, pnl: 1 },
  ];
  const model = buildImport({
    images: [{ rows: [...pair('先物Z', 9), ...pair('指数CFD-A', 10)].map(fill) }],
    zone: 'jst',
    instruments: [],
    accounts: [defaultAccount(1_000_000)],
    accountId: 'default',
    saved: [],
  });
  const [z, cfd] = model.additions;
  const t = (multiplier: string, priceCurrency: string) => ({ multiplier, priceCurrency });

  it('誤りなし → 止めない・札なし', () => {
    const s = additionsStatus(model, new Set(), {}, 'JPY');
    expect(s.blocked).toBeNull();
    expect(additionsBadge(s)).toBeNull();
    expect(primaryOf({ model, selected: 2, checking: false, additions: s }).blocked).toBeNull();
  });

  it('#428: 先物・現物・CFD は価格の通貨を選んでも乗数の空を誤りにしない（止めない・札なし）。形の誤りは「追加する銘柄の欄を直してください」・札「直す N」', () => {
    const one = additionsStatus(model, new Set(), { [z?.id as string]: t('', 'USD') }, 'JPY');
    expect(one.blocked).toBeNull();
    expect(one.readings.every((r) => r.reading.errors.multiplier === undefined)).toBe(true);
    expect(additionsBadge(one)).toBeNull();
    expect(primaryOf({ model, selected: 2, checking: false, additions: one }).blocked).toBeNull();
    const bad = additionsStatus(model, new Set(), { [z?.id as string]: t('0', 'USD') }, 'JPY');
    expect(bad.blocked).toBe('追加する銘柄の欄を直してください');
    expect(additionsBadge(bad)).toBe('直す 1');
    expect(primaryOf({ model, selected: 2, checking: false, additions: bad }).blocked).toBe(
      '追加する銘柄の欄を直してください',
    );
    const two = additionsStatus(
      model,
      new Set(),
      { [z?.id as string]: t('0', 'USD'), [cfd?.id as string]: t('x', '') },
      'JPY',
    );
    expect(two.blocked).toBe('追加する銘柄の欄を直してください');
    expect(additionsBadge(two)).toBe('直す 2');
  });

  it('F3: 候補をすべて取り込まないにした銘柄は数えない（行の N・シート・札・押せない理由のどれにも入れない）', () => {
    const s = additionsStatus(
      model,
      new Set(z?.candidates ?? []),
      { [z?.id as string]: t('x', '') },
      'JPY',
    );
    expect(s.readings.map((r) => r.addition.name)).toEqual([cfd?.name]);
    expect(s.blocked).toBeNull();
    expect(additionsBadge(s)).toBeNull();
  });

  it('行の文・シートの題・当てた値の 1 行', () => {
    expect(additionsRowText(2)).toBe('追加する銘柄 2');
    expect(additionsSheetTitle(2)).toBe('追加する銘柄（2）');
    expect(z && additionKindLine(z)).toBe('先物 · その他');
    expect(cfd && additionKindLine(cfd)).toBe('現物・CFD · その他');
    expect(SAVE_FAILURE_TEXT.instrument).toBe('銘柄を追加できませんでした');
  });
});

describe('追加する銘柄の欄の添えと通貨の選ぶ欄（#390 のデザインレビュー 1・6・#428）', () => {
  const fut = { create: { productForm: 'future' as const, underlyingKind: 'other' as const } };
  const opt = { create: { productForm: 'option' as const, underlyingKind: 'other' as const } };
  const stock = {
    create: {
      productForm: 'spotCfd' as const,
      underlyingKind: 'stock' as const,
      defaults: { multiplier: 1, priceCurrency: 'JPY' },
    },
  };
  const COMMON = ['GBP', 'AUD', 'NZD', 'CAD', 'CHF', 'CNH', 'HKD'];
  it('乗数の空ならどうなるかを添えに。オプションの乗数は待つ間だけ乗数が何かの 1 行。価格の通貨は添えを置かない', () => {
    // 先物は倍率のある先物を入れることを添える（#428 のレビュー F1）。現物・CFD は「空なら 1」のまま
    expect(additionHints(fut, { awaiting: false })).toEqual({
      multiplier: '空なら 1（倍率のある先物は入力）',
    });
    expect(FUTURE_MULTIPLIER_HINT).toBe('空なら 1（倍率のある先物は入力）');
    expect(
      additionHints(
        { create: { productForm: 'spotCfd', underlyingKind: 'other' } },
        { awaiting: false },
      ),
    ).toEqual({ multiplier: '空なら 1' });
    expect(additionHints(stock, { awaiting: false })).toEqual({ multiplier: '空なら 1' });
    expect(additionHints(opt, { awaiting: true })).toEqual({
      multiplier: '価格が 1 動いたときの 1 枚の損益',
    });
    expect(additionHints(opt, { awaiting: false }).multiplier).toBeNull();
  });
  it('通貨の選択肢は口座の通貨・一覧の価格の通貨・よく使う通貨を重ねずに出た順', () => {
    expect(
      currencyChoices('USD', [
        { priceCurrency: 'EUR' },
        { priceCurrency: null },
        {},
        { priceCurrency: 'USD' },
      ]),
    ).toEqual(['USD', 'EUR', 'JPY', ...COMMON]);
    expect(COMMON_CURRENCIES).toEqual(['JPY', 'USD', 'EUR', ...COMMON]);
  });
  it('例 #1: 口座 JPY・登録済み USD・EUR の先物 → 先頭「未設定」（空）+ JPY / USD / EUR / …', () => {
    const f = currencyField(fut, { priceCurrency: '' }, 'JPY', [
      { priceCurrency: 'USD' },
      { priceCurrency: 'EUR' },
    ]);
    expect(f.value).toBe('');
    expect(f.options.map((o) => o.label)).toEqual(['未設定', 'JPY', 'USD', 'EUR', ...COMMON]);
    expect(f.options[0]?.value).toBe('');
  });
  it('例 #2: 口座 USD・登録済みなし → 未設定 / USD / JPY / EUR / …（USD を重ねない）', () => {
    const f = currencyField(fut, { priceCurrency: '' }, 'USD', []);
    expect(f.options.map((o) => o.label)).toEqual(['未設定', 'USD', 'JPY', 'EUR', ...COMMON]);
  });
  it('例 #5・#6: オプション = 口座の通貨・株 = JPY を表示し、空の選択肢を置かない', () => {
    const o = currencyField(opt, { priceCurrency: '' }, 'JPY', []);
    expect(o.value).toBe('JPY');
    expect(o.options.some((x) => x.value === '')).toBe(false);
    const s = currencyField(stock, { priceCurrency: '' }, 'USD', []);
    expect(s.value).toBe('JPY');
    expect(s.options.map((x) => x.value)).toEqual(['USD', 'JPY', 'EUR', ...COMMON]);
  });
  it('選んだ値を表示する。選択肢に無い前の値は先頭の後に足す', () => {
    expect(currencyField(fut, { priceCurrency: 'USD' }, 'JPY', []).value).toBe('USD');
    const f = currencyField(fut, { priceCurrency: 'sgd' }, 'JPY', []);
    expect(f.value).toBe('SGD');
    expect(f.options.slice(0, 3).map((o) => o.value)).toEqual(['', 'SGD', 'JPY']);
  });
});

// #428 のレビュー F1・デザイン 1・3（値はすべて架空）
describe('明細の損益から逆算した乗数の案と行の添え', () => {
  const add = (productForm: 'future' | 'option', candidates: string[]): InstrumentAddition =>
    ({
      id: 'new:先物z',
      name: '先物Z',
      create: { productForm, underlyingKind: 'other' },
      candidates,
    }) as unknown as InstrumentAddition;
  const body = (pnl: number, exit = 105) => ({
    side: 'L',
    entries: [{ price: 100, quantity: 1, time: 0 }],
    exit: { price: exit, time: 1 },
    statementPnlYen: pnl,
    fees: [],
  });
  const model = (bodies: Record<string, ReturnType<typeof body>>): ImportModel =>
    ({
      candidates: Object.entries(bodies).map(([id, b]) => ({ id, body: b })),
    }) as unknown as ImportModel;
  const none = { multiplier: null, priceCurrency: null };
  it('この銘柄を使う取引から 1 つの値が出れば案にする（ほかの銘柄の取引は見ない）', () => {
    const m = model({ a: body(5000), b: body(5000), other: body(50) });
    expect(additionSuggestion(m, add('future', ['a', 'b']), none, 'JPY')).toBe(1000);
  });
  it('出さない: 取引ごとに違う・今の値と同じ・オプション・価格の通貨が口座と違う・組み方が無い', () => {
    const m = model({ a: body(5000), b: body(500) });
    expect(additionSuggestion(m, add('future', ['a', 'b']), none, 'JPY')).toBeNull();
    expect(
      additionSuggestion(m, add('future', ['a']), { ...none, multiplier: 1000 }, 'JPY'),
    ).toBeNull();
    expect(additionSuggestion(m, add('option', ['a']), none, 'JPY')).toBeNull();
    expect(
      additionSuggestion(m, add('future', ['a']), { ...none, priceCurrency: 'USD' }, 'JPY'),
    ).toBeNull();
    expect(additionSuggestion(null, add('future', ['a']), none, 'JPY')).toBeNull();
    // 逆算して 1 = 空のまま（既定 1）と同じなので言わない
    expect(additionSuggestion(model({ a: body(5) }), add('future', ['a']), none, 'JPY')).toBeNull();
  });
  it('行の添え: どの銘柄にも何も入れていなければ「そのまま追加」・入れた銘柄があれば名前だけ', () => {
    const s = {
      readings: [
        { addition: { id: 'x', name: '先物X' } },
        { addition: { id: 'y', name: '先物Y' } },
      ],
      errors: 0,
      waiting: 0,
    } as unknown as Parameters<typeof additionsRowNote>[0];
    expect(additionsRowNote(s)).toBe('先物X・先物Y · そのまま追加');
    expect(additionsRowNote(s, { y: { multiplier: '1000', priceCurrency: '' } })).toBe(
      '先物X・先物Y',
    );
    expect(additionsRowNote(s, { x: { multiplier: '', priceCurrency: 'USD' } })).toBe(
      '先物X・先物Y',
    );
    expect(additionsRowNote(s, { x: { multiplier: ' ', priceCurrency: '' } })).toBe(
      '先物X・先物Y · そのまま追加',
    );
  });
});
