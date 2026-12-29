// 約定の履歴のオプションの約定をポジションにまとめて取り込む（ui/src/lib/fill-import-option.ts・fill-import.ts の buildImport。
// Issue #377 の AC-2・AC-4〜AC-7・例 E1〜E19）。値はすべて架空（原資産 XYZ〔架空の指数〕・銘柄「XYZオプション」= 商品の形 オプション・
// 乗数 1,000・価格の通貨 JPY・口座 JPY。限月 2027-01 の SQ = 2027-01-08、2027-02 の SQ = 2027-02-12。時刻は日本時間）
import { describe, expect, it } from 'vitest';
import { sqEndOf } from '../../core/contract-month';
import { ANSWER_KEYS, type StoredTrade } from '../../core/record';
import {
  type BuildInput,
  buildImport,
  type ImportModel,
  importList,
  selectedCandidates,
} from '../../ui/src/lib/fill-import';
import type { PositionCandidate, PositionEdit } from '../../ui/src/lib/fill-import-option';
import { recordedCounts } from '../../ui/src/lib/fill-recorded';
import { account, defaultAccount } from './helpers/accounts';
import {
  type FillSpec,
  E1 as FUT_E1,
  fill,
  OPT_E1,
  OPT_INSTRUMENTS,
  OPT_XYZ,
  type OptSpec,
  optSpec,
} from './helpers/fill-rows';

const ACC = [defaultAccount(1_000_000)];
const jst = (y: number, mo: number, d: number, h = 10, mi = 0) =>
  Date.UTC(y, mo - 1, d, h, mi) - 9 * 3_600_000;

function build(rows: readonly (OptSpec | FillSpec)[], over: Partial<BuildInput> = {}): ImportModel {
  const specs = rows.map((r) => ('strike' in r ? optSpec(r) : r));
  return buildImport({
    images: [{ rows: specs.map(fill) }],
    zone: 'jst',
    instruments: OPT_INSTRUMENTS,
    accounts: ACC,
    accountId: 'default',
    saved: [],
    ...over,
  });
}

const skipOf = (m: ImportModel) => Object.fromEntries(m.skipped.map((s) => [s.kind, s.count]));
const only = (m: ImportModel): PositionCandidate => {
  expect(m.positions).toHaveLength(1);
  return m.positions[0] as PositionCandidate;
};
/** 範囲の終わりを決める先物の行（2027-01-15 10:00 に建てて決済。取引 1 件として取り込まれる） */
const RANGE_0115: readonly FillSpec[] = [
  { kind: 'openBuy', at: '09:00', date: '2027-01-15', price: 100, qty: 1 },
  { kind: 'closeSell', at: '10:00', date: '2027-01-15', price: 101, qty: 1 },
];
const legsOf = (c: PositionCandidate) =>
  (c.body.legs ?? []).map((l) => [
    l.id,
    l.side,
    l.optionType,
    l.strike,
    l.quantity,
    l.entry.price,
    l.exit.price,
    l.exit.kind,
  ]);

const E2: readonly OptSpec[] = [
  ...OPT_E1,
  { at: '2026-12-05 11:00', kind: 'openSell', pc: 'call', strike: 38000, qty: 1, price: 80 },
  { at: '2026-12-10 14:00', kind: 'closeBuy', pc: 'call', strike: 38000, qty: 1, price: 30 },
];

describe('AC-2・AC-7: 足とポジションと本文（例 E1〜E8）', () => {
  it('E1: 1 件・足 2 本・エントリー 12/01 10:00・決済 12/10 14:00・明細の損益 +58,000・手数料 2,000・向きと原資産の価格なし', () => {
    const m = build(OPT_E1);
    expect(m.candidates).toEqual([]);
    expect(m.skipped).toEqual([]);
    const c = only(m);
    expect(c.body).toEqual({
      status: 'closed',
      source: 'statement',
      pendingReview: true,
      instrumentId: 'i-xyzop',
      lcBasis: 'chart',
      stopOrderPlaced: 'unanswered',
      entries: [{ quantity: 1, time: jst(2026, 12, 1) }],
      exit: {
        time: jst(2026, 12, 10, 14),
        orderType: 'limit',
        reason: 'other',
        gapSlip: 'unanswered',
      },
      statementPnlYen: 58_000,
      fees: [{ amountYen: 2_000 }],
      legs: [
        {
          id: 'l1',
          optionType: 'P',
          contractMonth: '2027-01',
          strike: 36000,
          side: 'sell',
          quantity: 2,
          entry: { price: 120, time: jst(2026, 12, 1) },
          exit: { price: 50, time: jst(2026, 12, 10, 14), kind: 'closed' },
        },
        {
          id: 'l2',
          optionType: 'P',
          contractMonth: '2027-01',
          strike: 35000,
          side: 'buy',
          quantity: 2,
          entry: { price: 60, time: jst(2026, 12, 1) },
          exit: { price: 20, time: jst(2026, 12, 10, 14), kind: 'closed' },
        },
      ],
    });
    // AC-7: 向き・エントリーの価格・決済の価格の鍵が無い・答えの欄が無い
    expect(c.body).not.toHaveProperty('side');
    expect(c.body.entries[0]).not.toHaveProperty('price');
    expect(c.body.exit).not.toHaveProperty('price');
    for (const k of ANSWER_KEYS) expect(c.body).not.toHaveProperty(k);
    expect(c.view.pnl).toBe(58_000);
    expect(c.id).toBe('opt-0-0');
    expect(importList(m).map((x) => x.id)).toEqual(['opt-0-0']);
  });

  it('E2: 調整の足を足しても 1 件・足 3 本（l3 = 12/05 の C38000）', () => {
    const c = only(build(E2));
    expect(legsOf(c).map((l) => [l[0], l[2], l[3]])).toEqual([
      ['l1', 'P', 36000],
      ['l2', 'P', 35000],
      ['l3', 'C', 38000],
    ]);
  });

  it('E3: 1 本の新規を 2 回に分けて決済 → 足 2 本・決済 12/08', () => {
    const c = only(
      build([
        { at: '2026-12-01 10:00', kind: 'openSell', strike: 36000, qty: 2, price: 120 },
        { at: '2026-12-03 10:00', kind: 'closeBuy', strike: 36000, qty: 1, price: 60 },
        { at: '2026-12-08 10:00', kind: 'closeBuy', strike: 36000, qty: 1, price: 40 },
      ]),
    );
    expect(legsOf(c)).toEqual([
      ['l1', 'sell', 'P', 36000, 1, 120, 60, 'closed'],
      ['l2', 'sell', 'P', 36000, 1, 120, 40, 'closed'],
    ]);
    expect(c.body.exit.time).toBe(jst(2026, 12, 8));
    expect(c.body.legs?.map((l) => l.exit.time)).toEqual([jst(2026, 12, 3), jst(2026, 12, 8)]);
  });

  it('E4: 同じ分のロールは 1 件・足 2 本・決済 01/20', () => {
    const c = only(
      build([
        { at: '2026-12-01 10:00', kind: 'openSell', strike: 36000, qty: 1, price: 100 },
        { at: '2026-12-28 10:00', kind: 'closeBuy', strike: 36000, qty: 1, price: 40 },
        {
          at: '2026-12-28 10:00',
          kind: 'openSell',
          strike: 35500,
          month: '2027-02',
          qty: 1,
          price: 90,
        },
        {
          at: '2027-01-20 10:00',
          kind: 'closeBuy',
          strike: 35500,
          month: '2027-02',
          qty: 1,
          price: 30,
        },
      ]),
    );
    expect(c.body.legs).toHaveLength(2);
    expect(c.body.exit.time).toBe(jst(2027, 1, 20));
  });

  it('E5: 建玉 0 の後に建て直す → 2 件・E6: 別の日に足した足は 1 件', () => {
    const e5 = build([
      { at: '2026-12-01 10:00', kind: 'openSell', strike: 36000, qty: 1, price: 100 },
      { at: '2026-12-03 13:00', kind: 'closeBuy', strike: 36000, qty: 1, price: 60 },
      { at: '2026-12-03 14:00', kind: 'openSell', strike: 36000, qty: 1, price: 70 },
      { at: '2026-12-05 10:00', kind: 'closeBuy', strike: 36000, qty: 1, price: 50 },
    ]);
    expect(e5.positions.map((p) => p.body.legs?.length)).toEqual([1, 1]);
    const e6 = build([
      { at: '2026-12-01 10:00', kind: 'openSell', strike: 36000, qty: 1, price: 100 },
      { at: '2026-12-02 10:00', kind: 'openBuy', strike: 35000, qty: 1, price: 40 },
      { at: '2026-12-05 10:00', kind: 'closeBuy', strike: 36000, qty: 1, price: 50 },
      { at: '2026-12-05 10:00', kind: 'closeSell', strike: 35000, qty: 1, price: 10 },
    ]);
    expect(only(e6).body.legs).toHaveLength(2);
  });

  it('E7: 決済の無い足は満期で消滅（決済値 0・SQ の日の終わり）・決済の時点 = SQ・満期（SQ）・損益 +50,000（足の合計）', () => {
    const m = build([
      { at: '2026-12-20 10:00', kind: 'openSell', strike: 34000, qty: 1, price: 50 },
      ...RANGE_0115,
    ]);
    expect(m.candidates).toHaveLength(1);
    const c = only(m);
    expect(c.body.legs).toEqual([
      {
        id: 'l1',
        optionType: 'P',
        contractMonth: '2027-01',
        strike: 34000,
        side: 'sell',
        quantity: 1,
        entry: { price: 50, time: jst(2026, 12, 20) },
        exit: { price: 0, time: sqEndOf('2027-01'), kind: 'expired' },
      },
    ]);
    expect(c.body.exit).toEqual({
      time: sqEndOf('2027-01'),
      orderType: 'expiry',
      reason: 'other',
      gapSlip: 'unanswered',
    });
    expect(c.body).not.toHaveProperty('statementPnlYen');
    expect(c.body.fees).toEqual([]);
    expect(c.view.pnl).toBe(50_000);
    expect(c.view.expiry).toBe(true);
  });

  it('E8: 満期で消えた買いは決済の時点に数えない → 01/05・損益 +20,000（足の合計）', () => {
    const c = only(
      build([
        { at: '2026-12-20 10:00', kind: 'openBuy', strike: 34000, qty: 1, price: 30 },
        { at: '2026-12-20 10:00', kind: 'openSell', strike: 35000, qty: 1, price: 70 },
        { at: '2027-01-05 10:00', kind: 'closeBuy', strike: 35000, qty: 1, price: 20 },
        ...RANGE_0115,
      ]),
    );
    expect(c.body.exit.time).toBe(jst(2027, 1, 5));
    expect(c.body.exit.orderType).toBe('limit');
    expect(c.body.legs?.map((l) => l.exit.kind)).toEqual(['expired', 'closed']);
    expect(c.view.pnl).toBe(20_000);
  });

  it('逆指値の決済の行が決済の時点なら 逆指値を入れた・決済の理由 LC', () => {
    const rows = OPT_E1.map((r) =>
      r.kind === 'closeBuy' ? { ...r, orderType: 'stop' as const } : r,
    );
    const c = only(build(rows));
    // 同じ時刻の決済の足が 2 本 → 決済の時点は先の足（l1 = 決済買の行。C54 の positionExitPoint）
    expect(c.body.exit.orderType).toBe('stop');
    expect(c.body.exit.reason).toBe('lc');
    expect(c.body.stopOrderPlaced).toBe('placed');
  });
});

describe('AC-4: 取り込まないポジション（例 E9〜E15）', () => {
  it('E9: SQ が範囲の終わりより後の決済の無い足 → 保有中 1', () => {
    const m = build([
      {
        at: '2027-01-10 10:00',
        kind: 'openSell',
        strike: 34000,
        month: '2027-02',
        qty: 1,
        price: 50,
      },
      ...RANGE_0115,
    ]);
    expect(m.positions).toEqual([]);
    expect(skipOf(m)).toEqual({ optionHeld: 1 });
  });

  it('E10: 足 2 本のうち 1 本が保有中 → ポジションごと保有中 1', () => {
    const m = build([
      { at: '2027-01-05 10:00', kind: 'openSell', strike: 36000, qty: 1, price: 50 },
      { at: '2027-01-06 10:00', kind: 'closeBuy', strike: 36000, qty: 1, price: 20 },
      {
        at: '2027-01-05 10:00',
        kind: 'openBuy',
        strike: 34000,
        month: '2027-02',
        qty: 1,
        price: 30,
      },
      ...RANGE_0115,
    ]);
    expect(m.positions).toEqual([]);
    expect(skipOf(m)).toEqual({ optionHeld: 1 });
  });

  const C38: readonly OptSpec[] = [
    { at: '2026-12-03 10:00', kind: 'openSell', pc: 'call', strike: 38000, qty: 1, price: 80 },
    { at: '2026-12-10 10:00', kind: 'closeBuy', pc: 'call', strike: 38000, qty: 1, price: 30 },
  ];

  it('E11: ポジションの間の新規の無い決済 → 足が欠けているかもしれない 1（その行は数えない）', () => {
    const m = build([
      ...C38,
      { at: '2026-12-05 10:00', kind: 'closeBuy', strike: 36000, qty: 1, price: 40 },
    ]);
    expect(m.positions).toEqual([]);
    expect(skipOf(m)).toEqual({ optionGap: 1 });
  });

  it('E12: 新規の無い決済がポジションを建てる前 → ポジションは取り込む・その行は「新規の約定が見つからない決済 1」', () => {
    const m = build([
      ...C38,
      { at: '2026-12-01 09:00', kind: 'closeBuy', strike: 36000, qty: 1, price: 40 },
    ]);
    expect(m.positions).toHaveLength(1);
    expect(skipOf(m)).toEqual({ orphanClose: 1 });
  });

  it('時刻・限月の読めない行: 時刻の読めない行は同じ銘柄のポジションをすべて欠けにする / 期間の外の限月の読めない行は行で数える', () => {
    const noTime = {
      ...fill(
        optSpec({ at: '2026-12-20 10:00', kind: 'closeBuy', strike: 36000, qty: 1, price: 40 }),
      ),
      time: null,
    };
    const m = buildImport({
      images: [{ rows: [...C38.map((r) => fill(optSpec(r))), noTime] }],
      zone: 'jst',
      instruments: OPT_INSTRUMENTS,
      accounts: ACC,
      accountId: 'default',
      saved: [],
    });
    expect(skipOf(m)).toEqual({ optionGap: 1 });
    const noStrike = fill(
      optSpec({ at: '2026-12-20 10:00', kind: 'closeBuy', strike: 36000, qty: 1, price: 40 }),
    );
    const out = buildImport({
      images: [
        {
          rows: [
            ...C38.map((r) => fill(optSpec(r))),
            {
              ...noStrike,
              option: { ...(noStrike.option as NonNullable<typeof noStrike.option>), strike: null },
            },
          ],
        },
      ],
      zone: 'jst',
      instruments: OPT_INSTRUMENTS,
      accounts: ACC,
      accountId: 'default',
      saved: [],
    });
    expect(out.positions).toHaveLength(1);
    expect(skipOf(out)).toEqual({ optionUnreadable: 1 });
  });

  it('E13: 足が 11 本に組めるポジション → 足が 11 本以上 1', () => {
    const rows: OptSpec[] = [];
    for (let i = 0; i < 11; i++) {
      rows.push({
        at: '2026-12-01 10:00',
        kind: 'openSell',
        strike: 30000 + i * 500,
        qty: 1,
        price: 50,
      });
      rows.push({
        at: '2026-12-10 10:00',
        kind: 'closeBuy',
        strike: 30000 + i * 500,
        qty: 1,
        price: 20,
      });
    }
    const m = build(rows);
    expect(m.positions).toEqual([]);
    expect(skipOf(m)).toEqual({ optionTooMany: 1 });
    // 10 本なら取り込む
    expect(build(rows.slice(0, 20)).positions[0]?.body.legs).toHaveLength(10);
  });

  it('E14: オプションの形の銘柄に当たらない原資産 ABC → #390 から「ABCオプション」を足す乗数待ちのポジション 1。その名前がオプションでない形で一覧にあれば銘柄が一覧に無い 1（ABC）', () => {
    const m = build(OPT_E1.map((r) => ({ ...r, underlying: 'ABC' })));
    expect(only(m)).toMatchObject({ instrumentId: 'new:abcオプション', awaiting: 'multiplier' });
    expect(m.skipped).toEqual([]);
    const cfd = {
      ...OPT_XYZ,
      id: 'i-abc',
      name: 'ABCオプション',
      productForm: 'spotCfd' as const,
    };
    const listed = build(
      OPT_E1.map((r) => ({ ...r, underlying: 'ABC' })),
      { instruments: [...OPT_INSTRUMENTS, cfd] },
    );
    expect(listed.positions).toEqual([]);
    expect(listed.additions).toEqual([]);
    expect(listed.skipped).toEqual([{ kind: 'unlisted', count: 1, names: ['ABC'] }]);
  });

  it('銘柄の当て方は明細と同じ（原資産 +「オプション」・末尾の OP の印）。先物の銘柄には当てない', () => {
    expect(only(build(OPT_E1.map((r) => ({ ...r, underlying: 'XYZOP' })))).instrumentId).toBe(
      'i-xyzop',
    );
    // 原資産が無ければ銘柄の名前で当てる（「先物A」はオプションの形でないので当てず、#390 から「先物Aオプション」を足す）
    const m = build(OPT_E1.map((r) => ({ ...r, underlying: '先物A' })));
    expect(only(m).instrumentId).toBe('new:先物aオプション');
    expect(m.additions.map((a) => [a.name, a.create.productForm])).toEqual([
      ['先物Aオプション', 'option'],
    ]);
  });

  it('E15: 同じ足の集合の取引が保存済み → 記録済み 1。保存済みの足にエントリーの時刻が無くても、ほかが同じなら記録済み（#450）', () => {
    const first = only(build(OPT_E1));
    const saved = [{ record: first.body }] as unknown as Pick<StoredTrade, 'record'>[];
    const again = build(OPT_E1, { saved });
    expect(again.positions).toEqual([]);
    expect(skipOf(again)).toEqual({ recorded: 1 });
    const noTime = {
      record: {
        ...first.body,
        legs: first.body.legs?.map((l) => ({ ...l, entry: { price: l.entry.price } })),
      },
    } as unknown as Pick<StoredTrade, 'record'>;
    expect(skipOf(build(OPT_E1, { saved: [noTime] }))).toEqual({ recorded: 1 });
    // 足の鍵は足を持たない取引の鍵と形が違う（混ざらない）
    expect([...recordedCounts([noTime]).keys()].every((k) => k.startsWith('leg:'))).toBe(true);
  });

  it('取引の欄の誤り: 足の価格が読めない → 取引の欄の誤り（足）1', () => {
    const m = build(OPT_E1.map((r, i) => (i === 2 ? { ...r, price: null } : r)));
    expect(m.positions).toEqual([]);
    expect(m.skipped).toEqual([{ kind: 'invalid', count: 1, fields: ['legs'] }]);
  });
});

describe('AC-5: 先物とオプションの混ざった画像（例 E16）', () => {
  it('E16: 先物の取引 1 件（#364 の規則）とポジション 1 件。オプションの約定の件数は無い', () => {
    const m = build([...FUT_E1, ...OPT_E1]);
    expect(m.candidates).toHaveLength(1);
    expect(m.candidates[0]?.body.instrumentId).toBe('i-a');
    expect(m.positions).toHaveLength(1);
    expect(m.skipped).toEqual([]);
    // 一覧は決済の古い順（先物 12/01 11:00 → ポジション 12/10 14:00）
    expect(importList(m).map((c) => c.kind)).toEqual(['trade', 'position']);
  });

  it('同じ時刻・価格・数量の別の行使価格の行を重なりとして消さない・違う画像の同じ行は 1 行', () => {
    const rows = [
      { at: '2026-12-01 10:00', kind: 'openSell', strike: 36000, qty: 1, price: 50 },
      { at: '2026-12-01 10:00', kind: 'openSell', strike: 35000, qty: 1, price: 50 },
      { at: '2026-12-05 10:00', kind: 'closeBuy', strike: 36000, qty: 1, price: 20 },
      { at: '2026-12-05 10:00', kind: 'closeBuy', strike: 35000, qty: 1, price: 20 },
    ] as const satisfies readonly OptSpec[];
    const img = { rows: rows.map((r) => fill(optSpec(r))) };
    const m = buildImport({
      images: [img, img],
      zone: 'jst',
      instruments: OPT_INSTRUMENTS,
      accounts: ACC,
      accountId: 'default',
      saved: [],
    });
    expect(only(m).body.legs).toHaveLength(2);
  });

  it('時間帯の読めないオプションの行があれば時間帯の選択を出し、選んだ時間帯で読む', () => {
    const rows = OPT_E1.map((r) => ({ ...r, zone: 'unknown' as const }));
    const jstM = build(rows);
    expect(jstM.needsZone).toBe(true);
    const gmt = build(rows, { zone: 'gmt' });
    expect(only(gmt).body.entries[0].time).toBe(
      (only(jstM).body.entries[0].time as number) + 9 * 3_600_000,
    );
  });
});

describe('AC-6: まとめ方を直す（例 E17・E18）', () => {
  it('E17: l3 を別のポジションにする → 2 件（足 2 本と 1 本）。値を組み直し、1 本の側は分けられない', () => {
    const base = only(build(E2));
    const l3 = base.view.legs[2]?.key as string;
    expect(base.view.canSplit).toBe(true);
    const edits: PositionEdit[] = [{ kind: 'split', position: base.id, leg: l3 }];
    const m = build(E2, { edits });
    expect(m.positions.map((p) => p.body.legs?.length)).toEqual([2, 1]);
    const [a, b] = m.positions as [PositionCandidate, PositionCandidate];
    expect(b.id).toBe(`${base.id}~${l3}`);
    expect(b.body.entries[0].time).toBe(jst(2026, 12, 5, 11));
    expect(b.body.exit.time).toBe(jst(2026, 12, 10, 14));
    expect(b.view.canSplit).toBe(false);
    expect(a.body.legs?.map((l) => l.strike)).toEqual([36000, 35000]);
    // 決済の行がそのまま残る側（足がすべて同じポジション）だけ明細の損益を持つ。C38000 の行には損益が無い = 足の合計
    expect(a.body.statementPnlYen).toBe(58_000);
    expect(b.body).not.toHaveProperty('statementPnlYen');
    expect(b.view.pnl).toBe(50_000);
    // 分けたポジションは元のすぐ後に並ぶ
    expect(importList(m).map((c) => c.id)).toEqual([base.id, b.id]);
    expect(a.view.next).toEqual({ id: b.id, start: jst(2026, 12, 5, 11), legs: 1, tooMany: false });
  });

  it('どの足の ［分ける］ も、押した行と同じ値の足だけを分ける（足の行の値と鍵は同じ並び。コードレビュー 2）', () => {
    const base = only(build(E2));
    const sig = (l: { strike: number; entry: number; exit: number; entryTime: number }) =>
      JSON.stringify([l.strike, l.entry, l.exit, l.entryTime]);
    base.view.legs.forEach((leg, n) => {
      // 足の行の値は本文の足と同じ並び
      expect(leg.strike).toBe(base.body.legs?.[n]?.strike);
      expect(leg.entryTime).toBe(base.body.legs?.[n]?.entry.time);
      const m = build(E2, { edits: [{ kind: 'split', position: base.id, leg: leg.key }] });
      const split = m.positions.find((p) => p.id === `${base.id}~${leg.key}`);
      expect(split?.view.legs.map(sig)).toEqual([sig(leg)]);
    });
  });

  it('E18: 前の件の ［このポジションに入れる］ で足 3 本の 1 件に戻る。11 本以上の組は押せない', () => {
    const base = only(build(E2));
    const l3 = base.view.legs[2]?.key as string;
    const back = build(E2, {
      edits: [
        { kind: 'split', position: base.id, leg: l3 },
        { kind: 'merge', position: base.id },
      ],
    });
    const c = only(back);
    expect(c.id).toBe(base.id);
    expect(c.body).toEqual(base.body);
    // 合わせて 11 本以上: 6 本 + 5 本の 2 件
    const rows: OptSpec[] = [];
    for (let i = 0; i < 11; i++) {
      const day = i < 6 ? '01' : '15';
      const close = i < 6 ? '05' : '20';
      rows.push({
        at: `2026-12-${day} 10:00`,
        kind: 'openSell',
        strike: 30000 + i * 500,
        qty: 1,
        price: 50,
      });
      rows.push({
        at: `2026-12-${close} 10:00`,
        kind: 'closeBuy',
        strike: 30000 + i * 500,
        qty: 1,
        price: 20,
      });
    }
    const two = build(rows);
    expect(two.positions.map((p) => p.body.legs?.length)).toEqual([6, 5]);
    const first = two.positions[0] as PositionCandidate;
    expect(first.view.next?.tooMany).toBe(true);
    const tried = build(rows, { edits: [{ kind: 'merge', position: first.id }] });
    expect(tried.positions.map((p) => p.body.legs?.length)).toEqual([6, 5]);
  });

  it('分けた後に入れ直す先は同じ銘柄の次の候補だけ・指す先の無い操作は飛ばす', () => {
    const m = build(E2, {
      edits: [
        { kind: 'split', position: 'nothing', leg: 'x' },
        { kind: 'merge', position: 'opt-0-0' },
      ],
    });
    expect(only(m).body.legs).toHaveLength(3);
  });
});

describe('AC-7: 口座の通貨（例 E19）', () => {
  it('E19: 口座が USD・価格の通貨が JPY → 明細の損益・手数料を入れない・損益は為替が無いので「—」', () => {
    const usd = [account('usd', '口座 USD', 10_000, 1, { currency: 'USD' })];
    const c = only(build(OPT_E1, { accounts: usd, accountId: 'usd' }));
    expect(c.body).not.toHaveProperty('statementPnlYen');
    expect(c.body.fees).toEqual([]);
    expect(c.body).not.toHaveProperty('accountId');
    expect(c.view.pnl).toBeNull();
    expect(c.view.currency).toBe('USD');
  });

  it('口座が 2 つ以上なら口座を持つ・手数料が 1 つでも読めなければ損益も手数料も入れない', () => {
    const two = [defaultAccount(1_000_000), account('acc-b', '口座 B', 3_000_000, 2)];
    expect(only(build(OPT_E1, { accounts: two, accountId: 'acc-b' })).body.accountId).toBe('acc-b');
    const noFee = only(build(OPT_E1.map((r, i) => (i === 0 ? { ...r, fee: null } : r))));
    expect(noFee.body).not.toHaveProperty('statementPnlYen');
    expect(noFee.body.fees).toEqual([]);
  });
});

describe('#390 の E7: どのオプションの銘柄にも当たらない原資産（銘柄の一覧は空）', () => {
  const rows: OptSpec[] = [
    { at: '2026-12-01 10:00', kind: 'openBuy', underlying: '指数Z', strike: 100, qty: 1, price: 5 },
    {
      at: '2026-12-02 10:00',
      kind: 'closeSell',
      underlying: '指数Z',
      strike: 100,
      qty: 1,
      price: 7,
      pnl: 2000,
    },
  ];

  it('乗数が空の間は乗数待ち（取り込む数に入れない・損益を出さない）。追加する銘柄「指数Zオプション」（オプション）', () => {
    const m = build(rows, { instruments: [] });
    const p = only(m);
    expect(p.awaiting).toBe('multiplier');
    expect(p.instrumentId).toBe('new:指数zオプション');
    expect(p.view.pnl).toBeNull();
    expect(p.view.name).toBe('指数Zオプション');
    expect(m.additions).toEqual([
      {
        id: 'new:指数zオプション',
        name: '指数Zオプション',
        create: { underlying: '指数Z', underlyingKind: 'other', productForm: 'option' },
        sendCreate: true,
        candidates: [p.id],
      },
    ]);
    expect(selectedCandidates(m, new Set())).toEqual([]);
    expect(m.skipped).toEqual([]);
  });

  it('乗数 1000 を入れると数に入り、本文は乗数待ちのときと同じ', () => {
    const waiting = only(build(rows, { instruments: [] }));
    const m = build(rows, {
      instruments: [],
      additionValues: { 'new:指数zオプション': { multiplier: 1000, priceCurrency: null } },
    });
    const p = only(m);
    expect(p.awaiting).toBeUndefined();
    expect(p.view.pnl).toBe(2000);
    expect(p.body).toEqual(waiting.body);
    expect(selectedCandidates(m, new Set()).map((c) => c.id)).toEqual([p.id]);
  });
});
