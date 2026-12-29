// 約定の履歴から取り込む取引の組み方（ui/src/lib/fill-import.ts。Issue #364 の AC-1〜AC-4・AC-7・AC-12・KEEP-5）。
// 値はすべて架空（銘柄 先物A・先物B・先物Z、2026-12-01 の日本時間）
import { describe, expect, it } from 'vitest';
import { ANSWER_KEYS, type StoredTrade } from '../../core/record';
import { toLocalInput } from '../../ui/src/lib/datetime';
import {
  type BuildInput,
  buildImport,
  type ImportModel,
  importList,
  savedRangesOf,
} from '../../ui/src/lib/fill-import';
import { recordedKeyOf } from '../../ui/src/lib/fill-recorded';
import { applyDraft, type DraftField, EMPTY_DRAFT, readDraft } from '../../ui/src/lib/record-form';
import { forAll } from '../core/helpers/prng';
import { account, defaultAccount } from './helpers/accounts';
import { E1, E2, E3, FILL_INSTRUMENTS, type FillSpec, fill, jstAt } from './helpers/fill-rows';

const ACC = [defaultAccount(1_000_000)];

function build(
  images: readonly (readonly FillSpec[])[],
  over: Partial<BuildInput> = {},
): ImportModel {
  return buildImport({
    images: images.map((rows) => ({ rows: rows.map(fill) })),
    zone: 'jst',
    instruments: FILL_INSTRUMENTS,
    accounts: ACC,
    accountId: 'default',
    saved: [],
    ...over,
  });
}

const skipOf = (m: ImportModel) => Object.fromEntries(m.skipped.map((s) => [s.kind, s.count]));

describe('例（AC-1・AC-2）', () => {
  it('E1: L 1 件・本文は振り返り待ち・明細・答えの欄なし・両建ての鍵なし（AC-1・AC-8 の本文・KEEP-5）', () => {
    const m = build([E1]);
    expect(m.candidates).toHaveLength(1);
    const c = m.candidates[0];
    expect(c?.body).toEqual({
      status: 'closed',
      source: 'statement',
      pendingReview: true,
      instrumentId: 'i-a',
      side: 'L',
      lcBasis: 'chart',
      stopOrderPlaced: 'unanswered',
      entries: [{ price: 100, quantity: 100, time: jstAt('10:00') }],
      exit: {
        time: jstAt('11:00'),
        price: 99.5,
        orderType: 'market',
        reason: 'other',
        gapSlip: 'unanswered',
      },
      statementPnlYen: -50,
      fees: [],
    });
    for (const k of ANSWER_KEYS) expect(c?.body).not.toHaveProperty(k);
    expect(c?.body).not.toHaveProperty('positionGroupId');
    expect(c?.body.source).not.toBe('import');
    expect(c?.view.pnl).toBe(-50);
    expect(m.skipped).toEqual([]);
  });

  it('E2: S 1 件・200 → 197・数量 10・損益 +30', () => {
    const c = build([E2]).candidates[0];
    expect(c?.body.side).toBe('S');
    expect(c?.body.instrumentId).toBe('i-b');
    expect(c?.body.entries).toEqual([{ price: 200, quantity: 10, time: jstAt('09:00') }]);
    expect(c?.body.exit.price).toBe(197);
    expect(c?.body.statementPnlYen).toBe(30);
  });

  it('E3: 決済の行ごとに 1 取引・決済の古い順', () => {
    const m = build([E3]);
    expect(m.candidates.map((c) => [c.body.entries, c.body.exit.price])).toEqual([
      [[{ price: 100, quantity: 1, time: jstAt('09:00') }], 102],
      [[{ price: 100, quantity: 2, time: jstAt('09:00') }], 99],
    ]);
  });

  it('E4: エントリー 2 つ（100 × 1・98 × 1）・見え方の「エントリー 2」の数', () => {
    const m = build([
      [
        { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
        { kind: 'openBuy', at: '09:30', price: 98, qty: 1 },
        { kind: 'closeSell', at: '10:00', price: 101, qty: 2 },
      ],
    ]);
    expect(m.candidates).toHaveLength(1);
    expect(m.candidates[0]?.body.entries).toEqual([
      { price: 100, quantity: 1, time: jstAt('09:00') },
      { price: 98, quantity: 1, time: jstAt('09:30') },
    ]);
    expect(m.candidates[0]?.view.entryCount).toBe(2);
  });

  it('E5・E6: 古い新規から当てる・両建ては別々の取引', () => {
    const e5 = build([
      [
        { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
        { kind: 'openBuy', at: '09:30', price: 98, qty: 1 },
        { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
        { kind: 'closeSell', at: '11:00', price: 97, qty: 1 },
      ],
    ]);
    expect(e5.candidates.map((c) => [c.body.entries[0].price, c.body.exit.price])).toEqual([
      [100, 101],
      [98, 97],
    ]);
    const e6 = build([
      [
        { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
        { kind: 'openSell', at: '09:10', price: 101, qty: 1 },
        { kind: 'closeSell', at: '10:00', price: 102, qty: 1 },
        { kind: 'closeBuy', at: '10:30', price: 100, qty: 1 },
      ],
    ]);
    expect(
      e6.candidates.map((c) => [c.body.side, c.body.entries[0].price, c.body.exit.price]),
    ).toEqual([
      ['L', 100, 102],
      ['S', 101, 100],
    ]);
    for (const c of e6.candidates) expect(c.body).not.toHaveProperty('positionGroupId');
  });

  it('E11: 同じ画像の同じ新規 2 行は別の約定 → エントリー 2 つ（AC-2）', () => {
    const m = build([
      [
        { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
        { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
        { kind: 'closeSell', at: '10:00', price: 101, qty: 2 },
      ],
    ]);
    expect(m.candidates).toHaveLength(1);
    expect(m.candidates[0]?.body.entries).toEqual([
      { price: 100, quantity: 1, time: jstAt('09:00') },
      { price: 100, quantity: 1, time: jstAt('09:00') },
    ]);
  });
});

describe('取り込まないもの（AC-3・AC-4・AC-7）', () => {
  it('E7: 保有中 1 件・取引 1 件（数量 1）', () => {
    const m = build([
      [
        { kind: 'openBuy', at: '09:00', price: 100, qty: 2 },
        { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
      ],
    ]);
    expect(m.candidates.map((c) => c.view.quantity)).toEqual([1]);
    expect(skipOf(m)).toEqual({ held: 1 });
  });

  it('E8: 決済だけ → 新規の約定が見つからない決済 1 件', () => {
    const m = build([[{ kind: 'closeSell', at: '10:00', price: 101, qty: 1 }]]);
    expect(m.candidates).toEqual([]);
    expect(skipOf(m)).toEqual({ orphanClose: 1 });
  });

  it('E9: 新規だけ → 保有中 1 件', () => {
    const m = build([[{ kind: 'openBuy', at: '09:00', price: 100, qty: 1 }]]);
    expect(m.candidates).toEqual([]);
    expect(skipOf(m)).toEqual({ held: 1 });
  });

  it('E10: 2 枚の重なりの行は 1 行（見つからない決済 0 件。AC-4）', () => {
    const m = build([
      [
        { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
        { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
      ],
      [
        { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
        { kind: 'openBuy', at: '12:00', price: 100, qty: 1 },
        { kind: 'closeSell', at: '13:00', price: 103, qty: 1 },
      ],
    ]);
    expect(m.candidates).toHaveLength(2);
    expect(skipOf(m)).toEqual({});
  });

  it('E13: 一覧に無い銘柄で当て方が足さない名前（読めない限月。#390 から足せる名前は候補）→ 名前つき 1 件', () => {
    const m = build([
      [
        { kind: 'openBuy', at: '09:00', price: 50, qty: 1, symbol: '先物Z 99年13月限' },
        { kind: 'closeSell', at: '10:00', price: 51, qty: 1, symbol: '先物Z 99年13月限' },
      ],
    ]);
    expect(m.candidates).toEqual([]);
    expect(m.additions).toEqual([]);
    expect(m.skipped).toEqual([{ kind: 'unlisted', count: 1, names: ['先物Z 99年13月限'] }]);
  });

  it('E14: オプションの約定 3 行（#377 からはポジションに組む。限月・P / C・行使価格の読めない行として数える）', () => {
    const opt: FillSpec = { kind: 'openBuy', at: '09:00', price: 5, qty: 1, form: 'option' };
    const m = build([[...E1, opt, { ...opt, at: '09:05' }, { ...opt, at: '09:10' }]]);
    expect(m.candidates).toHaveLength(1);
    expect(skipOf(m)).toEqual({ optionUnreadable: 3 });
  });

  it('E15: 新規か決済か読めない行 1 行・見つからない決済 1 件', () => {
    const m = build([
      [
        { kind: 'buy', at: '09:00', price: 100, qty: 1 },
        { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
      ],
    ]);
    expect(m.candidates).toEqual([]);
    expect(skipOf(m)).toEqual({ orphanClose: 1, unreadableAction: 1 });
    expect(m.skipped.map((s) => s.kind)).toEqual(['orphanClose', 'unreadableAction']);
  });

  it('E16: 決済明細の形の行 1 行', () => {
    const m = build([
      [{ kind: 'closeSell', at: '11:00', price: 99.5, qty: 100, form: 'roundTrip' }],
    ]);
    expect(m.candidates).toEqual([]);
    expect(skipOf(m)).toEqual({ roundTrip: 1 });
  });

  it('E26: 決済の価格が読めない → 取引の欄の誤り（決済）1 件', () => {
    const m = build([
      [
        { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
        { kind: 'closeSell', at: '10:00', price: null, qty: 1 },
      ],
    ]);
    expect(m.candidates).toEqual([]);
    expect(m.skipped).toEqual([{ kind: 'invalid', count: 1, fields: ['exitPrice'] }]);
  });

  it('向き・数量・時刻が読めない行は「読めない行」', () => {
    const noTime = { ...fill({ kind: 'openBuy', at: '09:00', price: 100, qty: 1 }), time: null };
    const m = buildImport({
      images: [{ rows: [noTime] }],
      zone: 'jst',
      instruments: FILL_INSTRUMENTS,
      accounts: ACC,
      accountId: 'default',
      saved: [],
    });
    expect(skipOf(m)).toEqual({ unplaceable: 1 });
  });
});

describe('時間帯（AC-12）', () => {
  it('E17: GMT 01:00 / 02:00 → 日本時間 10:00 / 11:00', () => {
    const m = build([
      [
        { kind: 'openBuy', at: '01:00', price: 100, qty: 1, zone: 'GMT' },
        { kind: 'closeSell', at: '02:00', price: 101, qty: 1, zone: 'GMT' },
      ],
    ]);
    expect(m.needsZone).toBe(false);
    expect(m.candidates[0]?.body.entries[0].time).toBe(jstAt('10:00'));
    expect(m.candidates[0]?.body.exit.time).toBe(jstAt('11:00'));
  });

  it('組まない行（オプション・決済明細の形・新規か決済か読めない行）だけが時間帯を持たないときは選択を出さない（N6）', () => {
    const m = build([
      [...E1, { kind: 'openBuy', at: '09:00', price: 5, qty: 1, form: 'option', zone: 'unknown' }],
    ]);
    expect(m.needsZone).toBe(false);
    const n = build([[...E1, { kind: 'openBuy', at: '09:00', price: 5, qty: 1, zone: 'unknown' }]]);
    expect(n.needsZone).toBe(true);
  });

  it('E18: 時間帯が読めない → 選択を出す。JST の後に GMT へ替えると +9 時間・候補の ID は同じ', () => {
    const rows = E1.map((s) => ({ ...s, zone: 'unknown' as const }));
    const jst = build([rows]);
    const gmt = build([rows], { zone: 'gmt' });
    expect(jst.needsZone).toBe(true);
    expect(jst.candidates[0]?.body.exit.time).toBe(jstAt('11:00'));
    expect(gmt.candidates[0]?.body.exit.time).toBe(jstAt('11:00') + 9 * 3_600_000);
    expect(gmt.candidates[0]?.id).toBe(jst.candidates[0]?.id);
  });
});

describe('記録済み（ルール 6）', () => {
  it('候補の本文を保存済みに足すと候補 0・記録済み = 前の候補の数', () => {
    const first = build([E1, E2, E3]);
    const saved = first.candidates.map((c) => ({ record: c.body }) as Pick<StoredTrade, 'record'>);
    const again = build([E1, E2, E3], { saved });
    expect(again.candidates).toEqual([]);
    expect(skipOf(again)).toEqual({ recorded: first.candidates.length });
  });

  it('秒の違い・エントリーの並びの違いでも同じ取引・エントリーに時刻の無い取引は当てない', () => {
    const base = {
      instrumentId: 'i-a',
      side: 'L' as const,
      entries: [
        { time: jstAt('09:30') + 20_000, price: 98, quantity: 1 },
        { time: jstAt('09:00'), price: 100, quantity: 1 },
      ],
      exit: { time: jstAt('10:00') + 59_000, price: 101 },
    };
    const k = recordedKeyOf(base);
    expect(k).toBe(
      recordedKeyOf({
        ...base,
        entries: [
          { time: jstAt('09:00'), price: 100, quantity: 1 },
          { time: jstAt('09:30'), price: 98, quantity: 1 },
        ],
        exit: { time: jstAt('10:00'), price: 101 },
      }),
    );
    expect(recordedKeyOf({ ...base, entries: [{ price: 100, quantity: 1 }] })).toBeNull();
  });

  it('鍵が同じ取引 2 件・保存済みは 1 件 → 1 件だけ記録済み（多重集合。N1）', () => {
    const twice: FillSpec[] = [
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'openBuy', at: '09:00', price: 100, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
      { kind: 'closeSell', at: '10:00', price: 101, qty: 1 },
    ];
    const first = build([twice]);
    expect(first.candidates).toHaveLength(2);
    const one = [{ record: first.candidates[0]?.body } as Pick<StoredTrade, 'record'>];
    const again = build([twice], { saved: one });
    expect(again.candidates).toHaveLength(1);
    expect(skipOf(again)).toEqual({ recorded: 1 });
  });

  it('限月の違う保存済みの取引は記録済みにしない（B1）', () => {
    const rows = E1.map((s) => ({ ...s, symbol: '先物A 2703' }));
    const first = build([rows]);
    const body = first.candidates[0]?.body;
    const other = [
      { record: { ...body, contractMonth: '2026-12' } } as Pick<StoredTrade, 'record'>,
    ];
    expect(build([rows], { saved: other }).candidates).toHaveLength(1);
    const same = [{ record: body } as Pick<StoredTrade, 'record'>];
    expect(build([rows], { saved: same }).candidates).toHaveLength(0);
  });

  it('読む範囲は −1 日 〜 +1 日、367 日を超えたら 366 日ずつ', () => {
    const DAY = 86_400_000;
    expect(savedRangesOf({ min: 10 * DAY, max: 12 * DAY })).toEqual([
      { exitFrom: 9 * DAY, exitTo: 13 * DAY + 1 },
    ]);
    const long = savedRangesOf({ min: DAY, max: 800 * DAY });
    expect(long.length).toBe(3);
    for (const r of long) expect(r.exitTo - r.exitFrom).toBeLessThanOrEqual(366 * DAY);
    expect(long[0]?.exitFrom).toBe(0);
    expect(long.at(-1)?.exitTo).toBe(801 * DAY + 1);
  });
});

describe('本文の欄', () => {
  it('逆指値の決済は exit.reason lc・stopOrderPlaced placed', () => {
    const m = build([[E1[0] as FillSpec, { ...(E1[1] as FillSpec), orderType: 'stop' }]]);
    expect(m.candidates[0]?.body.exit.reason).toBe('lc');
    expect(m.candidates[0]?.body.stopOrderPlaced).toBe('placed');
  });

  it('手数料は割った和（E21）・通貨が口座に合わなければ損益・手数料を入れない（見え方は事実の損益）', () => {
    const e21 = build([
      [
        { kind: 'openBuy', at: '09:00', price: 100, qty: 2, fee: 20 },
        { kind: 'closeSell', at: '10:00', price: 101, qty: 1, fee: 10, pnl: 1 },
        { kind: 'closeSell', at: '11:00', price: 102, qty: 1, fee: 10, pnl: 2 },
      ],
    ]);
    expect(e21.candidates.map((c) => c.body.fees)).toEqual([
      [{ amountYen: 20 }],
      [{ amountYen: 20 }],
    ]);
    // 読めない手数料が 1 つでもあれば取引の手数料は入れない（少なく保存しない。N4）
    const partial = build([
      [
        { kind: 'openBuy', at: '09:00', price: 100, qty: 1, fee: null },
        { kind: 'closeSell', at: '10:00', price: 101, qty: 1, fee: 10, pnl: 1 },
      ],
    ]);
    expect(partial.candidates[0]?.body.fees).toEqual([]);
    const usd = build([
      [E1[0] as FillSpec, { ...(E1[1] as FillSpec), pnlCurrency: 'USD', fee: 5 }],
    ]);
    expect(usd.candidates[0]?.body).not.toHaveProperty('statementPnlYen');
    expect(usd.candidates[0]?.body.fees).toEqual([]);
    expect(usd.candidates[0]?.view.pnl).toBe(-50); // (99.5 − 100) × 100 × 乗数 1
  });

  it('口座が 2 つ以上なら accountId（E25 の本文）・1 つなら持たない', () => {
    const two = [defaultAccount(1_000_000), account('acc-b', '口座 B', 3_000_000, 2)];
    const m = build([E1], { accounts: two, accountId: 'acc-b' });
    expect(m.candidates[0]?.body.accountId).toBe('acc-b');
    expect(build([E1]).candidates[0]?.body).not.toHaveProperty('accountId');
  });

  it('ロール: 限月の違う新規と決済は組まない（B1）', () => {
    // 12 月限の建玉は取り込む範囲の前。範囲の中で 3 月限を先に買い、12 月限を決済、3 月限を決済
    const m = build([
      [
        { kind: 'openBuy', at: '09:30', price: 200, qty: 1, symbol: '先物A 2703' },
        { kind: 'closeSell', at: '09:31', price: 101, qty: 1, symbol: '先物A 2612', pnl: 10 },
        { kind: 'closeSell', at: '11:00', price: 205, qty: 1, symbol: '先物A 2703', pnl: 5 },
      ],
    ]);
    expect(m.candidates).toHaveLength(1);
    const c = m.candidates[0];
    expect(c?.body.contractMonth).toBe('2027-03');
    expect(c?.body.entries.map((e) => e.price)).toEqual([200]);
    expect(c?.body.exit.price).toBe(205);
    expect(skipOf(m)).toEqual({ orphanClose: 1 });
  });

  it('限月を書かない名前と限月つきの名前も別の取引の列（B1）', () => {
    const m = build([
      [
        { kind: 'openBuy', at: '09:00', price: 100, qty: 1, symbol: '先物A 2612' },
        { kind: 'closeSell', at: '10:00', price: 101, qty: 1, symbol: '先物A' },
      ],
    ]);
    expect(m.candidates).toEqual([]);
    expect(skipOf(m)).toEqual({ held: 1, orphanClose: 1 });
  });

  it('末尾の限月を外して当てたら contractMonth', () => {
    const rows = E1.map((s) => ({ ...s, symbol: '先物A 2703' }));
    const m = build([rows]);
    expect(m.candidates[0]?.body.instrumentId).toBe('i-a');
    expect(m.candidates[0]?.body.contractMonth).toBe('2027-03');
  });
});

describe('性質: エントリー 1 つの取引の欄の誤りは記録する画面の readDraft と同じ（細部 8）', () => {
  it('価格・損益・手数料の組み合わせ', () => {
    const LABEL: Record<string, DraftField> = { イン: 'entryPrice', 決済: 'exitPrice' };
    const CHECK: readonly DraftField[] = ['entryPrice', 'exitPrice', 'pnlYen', 'feeYen'];
    const val = (r: { int(a: number, b: number): number; bool(p?: number): boolean }) =>
      r.bool(0.15) ? null : r.int(1, 99_999) / 100;
    forAll(
      36404,
      200,
      (r) => ({
        entry: val(r),
        exit: val(r),
        pnl: r.bool(0.2) ? null : r.int(-99_999, 99_999) / 100,
        fee: r.bool(0.3) ? null : r.int(-500, 500) / 10,
      }),
      ({ entry, exit, pnl, fee }) => {
        const m = build([
          [
            // 新規の行の手数料は 0（読めない手数料が混ざると取引の手数料を入れない = N4。ここは決済の手数料の検査を見る）
            { kind: 'openBuy', at: '09:00', price: entry, qty: 1, fee: fee === null ? null : 0 },
            { kind: 'closeSell', at: '10:00', price: exit, qty: 1, pnl, fee },
          ],
        ]);
        const invalid = m.skipped.find((s) => s.kind === 'invalid')?.fields ?? [];
        const d = applyDraft(EMPTY_DRAFT, {
          type: 'fill',
          values: {
            instrumentName: '先物A',
            side: 'L',
            entryPrice: entry === null ? '' : String(entry),
            exitPrice: exit === null ? '' : String(exit),
            quantity: '1',
            entryTime: toLocalInput(jstAt('09:00')),
            exitTime: toLocalInput(jstAt('10:00')),
            pnlYen: pnl === null ? '' : String(pnl),
            feeYen: fee === null ? '' : String(fee),
          },
        });
        const read = readDraft(d, { instruments: FILL_INSTRUMENTS, accounts: ACC });
        const fromDraft = new Set<DraftField>([
          ...(Object.keys(read.errors) as DraftField[]),
          ...read.missing.map((l) => LABEL[l]).filter((f): f is DraftField => f !== undefined),
        ]);
        expect(invalid).toEqual(CHECK.filter((f) => fromDraft.has(f)));
        expect(m.candidates.length).toBe(invalid.length === 0 ? 1 : 0);
      },
    );
  });
});

// ── 一覧に無い名前から足す銘柄（Issue #390 の AC-1・AC-2・KEEP-1・KEEP-2 と契約の性質）。銘柄の一覧は空・口座は円の口座 1 つ ──

/** 足した銘柄（API が写す値 = 仮の銘柄と同じ値で、ID だけ本当の ID） */
function addedFrom(m: ImportModel, values: BuildInput['additionValues'] = {}) {
  return m.additions.map((a, i) => ({
    id: `real-${i}`,
    name: a.name,
    ...(a.create.underlying === undefined ? {} : { underlying: a.create.underlying }),
    underlyingKind: a.create.underlyingKind,
    productForm: a.create.productForm,
    priceCurrency:
      values?.[a.id]?.priceCurrency ?? (a.create.productForm === 'option' ? 'JPY' : null),
    multiplier: values?.[a.id]?.multiplier ?? 1,
    quantityStep: 1,
    createdAt: 1,
    updatedAt: 1,
  }));
}

/** 先物Z の 1 組（限月 MM。新規売 → 決済買） */
const futZ = (month: string, at: [string, string], pnl: number | null = 10): FillSpec[] => [
  { kind: 'openSell', at: at[0], price: 100, qty: 1, symbol: `先物Z 27年${month}月限` },
  { kind: 'closeBuy', at: at[1], price: 99, qty: 1, symbol: `先物Z 27年${month}月限`, pnl },
];

describe('一覧に無い名前から足す銘柄（#390）', () => {
  it('E1: 候補 1 件・追加する銘柄 1 つ（先物 · その他）・本文の限月 2027-03・「銘柄が一覧に無い」は無い（AC-1）', () => {
    const m = build([futZ('03', ['09:00', '10:00'])], { instruments: [] });
    expect(m.candidates).toHaveLength(1);
    expect(m.skipped).toEqual([]);
    expect(m.additions).toEqual([
      {
        id: 'new:先物z',
        name: '先物Z',
        create: { underlying: 'Z', underlyingKind: 'other', productForm: 'future' },
        sendCreate: true,
        candidates: [m.candidates[0]?.id],
      },
    ]);
    const c = m.candidates[0];
    expect(c?.instrumentId).toBe('new:先物z');
    expect(c?.body.instrumentId).toBe('new:先物z');
    expect(c?.body.contractMonth).toBe('2027-03');
    expect(c?.body.statementPnlYen).toBe(10);
    expect(c?.view.name).toBe('先物Z');
  });

  it('E2: 03 と 06 の 1 組と、03 の新規 → 06 の決済だけ → 追加する銘柄 1 つ・取引は限月ごと（03 の新規と 06 の決済は組まない。AC-2）', () => {
    const rows: FillSpec[] = [
      ...futZ('03', ['09:00', '10:00']),
      ...futZ('06', ['09:10', '10:10']),
      { kind: 'openSell', at: '11:00', price: 100, qty: 1, symbol: '先物Z 27年03月限' },
      { kind: 'closeBuy', at: '12:00', price: 98, qty: 1, symbol: '先物Z 27年06月限' },
    ];
    const m = build([rows], { instruments: [] });
    expect(m.additions).toHaveLength(1);
    expect(m.additions[0]?.candidates).toHaveLength(2);
    expect(m.candidates.map((c) => c.body.contractMonth)).toEqual(['2027-03', '2027-06']);
    // 一覧に「先物Z」がある今の組み方と同じ件数（03 の新規は保有中・06 の決済は新規の約定が見つからない）
    const listed = build([rows], {
      instruments: [{ ...FILL_INSTRUMENTS[0], id: 'i-z', name: '先物Z' } as never],
    });
    expect(skipOf(m)).toEqual(skipOf(listed));
    expect(skipOf(m)).toEqual({ held: 1, orphanClose: 1 });
    expect(m.candidates).toHaveLength(listed.candidates.length);
  });

  it('E11・KEEP-1: 一覧に「先物Z」（先物）がある → その銘柄に当て、追加する銘柄は無い', () => {
    const z = { ...FILL_INSTRUMENTS[0], id: 'i-z', name: '先物Z' } as (typeof FILL_INSTRUMENTS)[0];
    const m = build([futZ('03', ['09:00', '10:00'])], { instruments: [z] });
    expect(m.additions).toEqual([]);
    expect(m.candidates[0]?.instrumentId).toBe('i-z');
    expect(m.candidates[0]?.body.contractMonth).toBe('2027-03');
  });

  it('入れた乗数・価格の通貨は見え方の損益だけに効く（本文は同じ）', () => {
    const rows = futZ('03', ['09:00', '10:00'], null);
    const plain = build([rows], { instruments: [] });
    // 明細の損益が無い: 価格の通貨が未設定なら出さない（C43）。JPY・乗数 1 → (100 − 99) × 1 = 1、JPY・乗数 1000 → 1,000
    expect(plain.candidates[0]?.view.pnl).toBeNull();
    const yen = build([rows], {
      instruments: [],
      additionValues: { 'new:先物z': { multiplier: null, priceCurrency: 'JPY' } },
    });
    expect(yen.candidates[0]?.view.pnl).toBe(1);
    const withValues = build([rows], {
      instruments: [],
      additionValues: { 'new:先物z': { multiplier: 1000, priceCurrency: 'JPY' } },
    });
    expect(withValues.candidates[0]?.view.pnl).toBe(1000);
    expect(withValues.candidates[0]?.body).toEqual(plain.candidates[0]?.body);
  });

  it('足せない名前（41 字）は今と同じ「銘柄が一覧に無い」', () => {
    const name = `先物${'Z'.repeat(39)}`;
    const m = build(
      [
        [
          { kind: 'openBuy', at: '09:00', price: 50, qty: 1, symbol: name },
          { kind: 'closeSell', at: '10:00', price: 51, qty: 1, symbol: name },
        ],
      ],
      { instruments: [] },
    );
    expect(m.additions).toEqual([]);
    expect(m.skipped).toEqual([{ kind: 'unlisted', count: 1, names: [name] }]);
  });

  it('性質: 追加する銘柄を一覧に足して組み直すと、候補の ID・本文（銘柄の ID を除く）・理由の件数が同じで、追加する銘柄は空。candidates の和 = 仮の銘柄を持つ候補の数', () => {
    const names = ['先物Z 27年03月限', '先物Z 27年06月限', '指数CFD-A', '商品CFD-B', '先物A'];
    forAll(
      390,
      120,
      (r) => {
        const rows: FillSpec[] = [];
        const n = r.int(1, 6);
        for (let i = 0; i < n; i++) {
          const symbol = r.pick(names);
          const short = r.bool();
          const h = 9 + i;
          rows.push({
            kind: short ? 'openSell' : 'openBuy',
            at: `${h}:00`,
            price: 100,
            qty: r.int(1, 3),
            symbol,
          });
          if (r.bool(0.8))
            rows.push({
              kind: short ? 'closeBuy' : 'closeSell',
              at: `${h}:30`,
              price: r.int(95, 105),
              qty: r.int(1, 3),
              symbol: r.bool(0.85) ? symbol : r.pick(names),
              pnl: r.bool() ? r.int(-50, 50) : null,
            });
        }
        const multiplier = r.bool() ? r.int(1, 1000) : null;
        return { rows, multiplier };
      },
      ({ rows, multiplier }) => {
        const first = build([rows]);
        const values = Object.fromEntries(
          first.additions.map((a) => [a.id, { multiplier, priceCurrency: null }]),
        );
        const m = build([rows], { additionValues: values });
        const pendingCount = importList(m).filter((c) => c.instrumentId.startsWith('new:')).length;
        expect(m.additions.reduce((s, a) => s + a.candidates.length, 0)).toBe(pendingCount);
        const added = addedFrom(m, values);
        const again = build([rows], {
          instruments: [...FILL_INSTRUMENTS, ...added],
          additionValues: values,
        });
        expect(again.additions).toEqual([]);
        expect(again.skipped).toEqual(m.skipped);
        const strip = (x: ImportModel) =>
          importList(x).map((c) => {
            const { instrumentId: _i, ...body } = c.body;
            return { id: c.id, body, pnl: c.kind === 'trade' ? c.view.pnl : null };
          });
        expect(strip(again)).toEqual(strip(m));
        // 本当の ID は足した銘柄のもの
        for (const c of importList(again)) expect(c.instrumentId.startsWith('new:')).toBe(false);
      },
    );
  });
});
