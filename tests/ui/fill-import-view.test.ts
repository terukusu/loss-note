// 約定の履歴から取り込む画面の文（ui/src/lib/fill-import-view.ts。Issue #364）。値はすべて架空
import { describe, expect, it } from 'vitest';
import { buildImport } from '../../ui/src/lib/fill-import';
import {
  candidateLines,
  confirmSummary,
  emptyReasonText,
  emptyShowsSkipRow,
  failedText,
  importAccountSelect,
  legsSheetTitle,
  mergeLabel,
  PNL_UNKNOWN,
  POSITION_ACTIONS,
  positionEditText,
  positionLegLine,
  positionLines,
  primaryOf,
  retryText,
  savedText,
  savingText,
  showSplit,
  skipText,
  skipTotalOf,
  splitLabel,
  toggleAllLabel,
  truncatedText,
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

  it('読めなかった画像・上から 30 行', () => {
    expect(unreadText({ reason: 'limited', images: [4, 5] })).toBe('1 日の上限 2 枚（4・5 枚目）');
    expect(unreadText({ reason: 'overCap', images: [31, 32] })).toBe(
      '1 回に 30 枚まで 2 枚（31・32 枚目）',
    );
    expect(truncatedText([2])).toBe('上から 30 行だけ読みました（2 枚目）');
  });

  it('取り込む取引の 1 行（E1・E4 の札）', () => {
    const c = model().candidates[0];
    const v = candidateLines(c?.view as never);
    expect(v).toEqual({
      head: '先物A · L',
      entries: null,
      time: '決済 12/01 11:00',
      prices: '100 → 99.5 · 100',
      sub: '12/01 11:00 · 100 → 99.5 · 100',
      label: '先物A L 12/01 11:00 決済を取り込む',
      detail: '100 → 99.5 · 100 · 損益 −50円',
    });
    const two = model([
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'openBuy', at: '09:30', price: 98, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 2 },
    ]).candidates[0];
    expect(candidateLines(two?.view as never).entries).toBe('エントリー 2');
    expect(candidateLines(two?.view as never).prices).toBe('100 / 98 → 101 · 2');
    // 読み上げの説明は見える行と同じ中身（エントリーの数・価格と数量・損益。N2）
    expect(candidateLines(two?.view as never).detail).toMatch(
      /^エントリー 2 · 100 \/ 98 → 101 · 2 · 損益 /,
    );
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
    expect(savedText(2)).toBe('2 件を振り返り待ちで保存しました');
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
    const unread = [{ reason: 'limited' as const, images: [3, 4] }];
    // 保有中 1 + 見つからない決済 1 + オプションの読めない行 2 行（#377）+ 1 日の上限 2 枚 + 上から 30 行 1 枚
    expect(skipTotalOf({ model: m, unread, truncated: [2] })).toBe(7);
    expect(confirmSummary(3, 7)).toEqual({
      title: '3 件を取り込みます',
      skip: '取り込まない 7 件',
    });
    expect(confirmSummary(3, 0).skip).toBeNull();
    expect(emptyReasonText({ model: m, unread })).toBe(
      'オプションの限月・P / C・行使価格が読めない行 2 行・1 日の上限 2 枚 ほか 2',
    );
    expect(emptyReasonText({ model: null, unread: [] })).toBeNull();
    // 理由が 1 種類: 説明の 1 行・件数の行は出さない
    const held = model([{ kind: 'openBuy', at: '09:00', price: 100, qty: 1 }]);
    expect(emptyReasonText({ model: held, unread: [] })).toBe(
      '保有中（決済の約定が無い新規）が 1 件ありました',
    );
    expect(emptyShowsSkipRow({ model: held, unread: [], truncated: [] })).toBe(false);
    expect(emptyShowsSkipRow({ model: held, unread: [], truncated: [1] })).toBe(true);
    expect(emptyShowsSkipRow({ model: m, unread, truncated: [] })).toBe(true);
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
      head: 'XYZオプション',
      sub: '12/01 10:00 → 12/10 14:00',
      sheetSub: 'XYZオプション · 12/01 10:00 → 12/10 14:00',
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
      '12/05 11:00 にエントリーした次のポジションをこのポジションに入れる',
    );
    expect(POSITION_ACTIONS).toEqual({
      split: '分ける',
      merge: 'このポジションに入れる',
      mergeTooMany: '合わせると足が 11 本以上になります',
      undo: '元に戻す',
    });
  });
});
