// 約定の履歴の取り込みのまとめ方と記録済みの見分け（Issue #450・設計書 C134）。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { InstrumentRecord, PendingTradeRecord, StoredTrade } from '../../core/record';
import type { FileRead, PickedFile } from '../../ui/src/lib/fill-csv';
import { buildImport, type ImportModel } from '../../ui/src/lib/fill-import';
import { createImportController } from '../../ui/src/lib/fill-import-controller';
import {
  elsewhereText,
  heldBackOf,
  overlapText,
  positionEditText,
  SAVE_FAILURE_TEXT,
} from '../../ui/src/lib/fill-import-view';
import { forAll } from '../core/helpers/prng';
import { account, defaultAccount } from './helpers/accounts';
import { createFakeApi, type FakeOptions } from './helpers/fake-api';
import { picked } from './helpers/fill-csv';
import { type FillSpec, fill, OPT_XYZ, type OptSpec, optSpec } from './helpers/fill-rows';

const ACC = [defaultAccount(1_000_000)];
const N225: InstrumentRecord = {
  ...OPT_XYZ,
  id: 'i-225',
  name: '日経225オプション',
  underlying: '日経225',
};
const FEE = 100;

/** 足 1 本の約定（新規と決済。明細の損益 = 手数料を引いた額・乗数 1,000） */
function leg(
  kind: 'buy' | 'sell',
  strike: number,
  open: string,
  close: string,
  over: { qty?: number; entry?: number; exit?: number; underlying?: string } = {},
): OptSpec[] {
  const { qty = 1, entry = 50, exit = 60 } = over;
  const u = over.underlying === undefined ? {} : { underlying: over.underlying };
  const sign = kind === 'buy' ? 1 : -1;
  return [
    {
      at: open,
      kind: kind === 'buy' ? 'openBuy' : 'openSell',
      strike,
      qty,
      price: entry,
      fee: FEE,
      ...u,
    },
    {
      at: close,
      kind: kind === 'buy' ? 'closeSell' : 'closeBuy',
      strike,
      qty,
      price: exit,
      fee: FEE,
      pnl: (exit - entry) * sign * qty * 1000 - 2 * FEE,
      ...u,
    },
  ];
}

/** Issue #450 の E1: 同じ行使価格の買い 3 本と、別の狙いの組み合わせ 2 本 */
const buys = (u?: string) =>
  ['09:00', '10:00', '11:00'].flatMap((t) =>
    leg('buy', 35000, `2026-12-01 ${t}`, '2026-12-08 10:00', u ? { underlying: u } : {}),
  );
const spread = (u?: string) => [
  ...leg('buy', 34000, '2026-12-01 20:00', '2026-12-14 10:00', u ? { underlying: u } : {}),
  ...leg('sell', 33000, '2026-12-01 20:30', '2026-12-14 10:05', {
    qty: 2,
    ...(u ? { underlying: u } : {}),
  }),
];

type Saved = Pick<StoredTrade, 'record'>;
const saved = (...bodies: readonly PendingTradeRecord[]) =>
  bodies.map((record) => ({ record })) as unknown as Saved[];
function build(
  rows: readonly (OptSpec | FillSpec)[],
  instruments: readonly InstrumentRecord[] = [OPT_XYZ],
  past: readonly Saved[] = [],
): ImportModel {
  return buildImport({
    images: [{ rows: rows.map((r) => fill('strike' in r ? optSpec(r) : r)) }],
    zone: 'jst',
    instruments,
    accounts: ACC,
    accountId: 'default',
    saved: past,
  });
}
const strikes = (m: ImportModel) => m.positions.map((p) => p.view.legs.map((l) => l.strike));
const recorded = (m: ImportModel) => m.skipped.find((s) => s.kind === 'recorded')?.count ?? 0;
const bodies = (m: ImportModel) => m.positions.map((p) => p.body);
/** 前のまとめ方（建玉が 0 になるまで 1 件）で保存した 1 件 */
function mixed(m: ImportModel): PendingTradeRecord {
  const list = bodies(m);
  const first = list[0] as PendingTradeRecord;
  const last = list.reduce((a, b) => (b.exit.time > a.exit.time ? b : a));
  const legs = list
    .flatMap((b) => b.legs ?? [])
    .map((l, i) => ({ ...l, id: `l${i + 1}` })) as unknown as NonNullable<
    PendingTradeRecord['legs']
  >;
  return { ...first, exit: last.exit, legs };
}

describe('まとめ方と同じ約定の分割', () => {
  it('E1: 買い 3 本の件と組み合わせの件に分かれ、損益はそれぞれの決済の行の和', () => {
    const m = build([...buys(), ...spread()]);
    expect(strikes(m)).toEqual([
      [35000, 35000, 35000],
      [34000, 33000],
    ]);
    expect(m.positions.map((p) => p.body.statementPnlYen)).toEqual([
      3 * 9_800,
      9_800 + (-20_000 - 200),
    ]);
  });

  it('E10: 同じ分・同じ値の分割は足 1 本・2 枚。損益と手数料は分割の前の和', () => {
    const one = leg('buy', 35000, '2026-12-01 10:00', '2026-12-05 10:00');
    const m = build([...one, ...one.map((r) => ({ ...r }))]);
    // 同じ行が 1 枚の画像に 2 つ = 2 回の約定
    expect(m.positions[0]?.body.legs?.map((l) => l.quantity)).toEqual([2]);
    expect(m.positions[0]?.body.statementPnlYen).toBe(2 * 9_800);
    expect(m.positions[0]?.body.fees).toEqual([{ amountYen: 4 * FEE }]);
    expect(m.positions[0]?.view.canSplit).toBe(false);
  });
});

describe('性質（AC-6）', () => {
  it('決済した足だけの約定は、まとめ方と行の順によらず枚数・損益・手数料の和が約定の行の和と同じ', () => {
    let multi = 0;
    forAll(
      45001,
      200,
      (r) => {
        const rows: OptSpec[] = [];
        // 足の本数は 10 本まで（11 本以上のポジションは取り込まない）。同じ分の行の順で当て方が変わらないよう時刻を散らす
        for (let i = 0; i < r.int(1, 9); i++) {
          const d = r.int(1, 9);
          const hm = `${String(r.int(9, 14)).padStart(2, '0')}:${String(i * 6).padStart(2, '0')}`;
          const close = `2026-12-${d + r.int(1, 9) + 10} ${hm}`;
          rows.push(
            ...leg(
              r.pick(['buy', 'sell'] as const),
              r.pick([34000, 35000, 36000]),
              `2026-12-0${d} ${hm}`,
              close,
              { qty: r.int(1, 3), entry: r.int(10, 90), exit: r.int(0, 90) },
            ),
          );
        }
        const shuffled = [...rows];
        for (let i = shuffled.length - 1; i > 0; i--) {
          const j = r.int(0, i);
          [shuffled[i], shuffled[j]] = [shuffled[j] as OptSpec, shuffled[i] as OptSpec];
        }
        return { rows, shuffled };
      },
      ({ rows, shuffled }) => {
        const total = (list: readonly OptSpec[]) => {
          const m = build(list);
          if (m.positions.length > 1) multi++;
          expect(m.skipped).toEqual([]);
          const sum = (f: (b: PendingTradeRecord) => number) =>
            bodies(m).reduce((n, b) => n + f(b), 0);
          return {
            strikes: strikes(m),
            qty: sum((b) => (b.legs ?? []).reduce((n, l) => n + l.quantity, 0)),
            pnl: sum((b) => b.statementPnlYen ?? Number.NaN),
            fee: sum((b) => b.fees.reduce((n, f) => n + f.amountYen, 0)),
          };
        };
        const got = total(rows);
        const opened = rows.filter((x) => x.kind.startsWith('open'));
        expect(got.qty).toBe(opened.reduce((n, x) => n + x.qty, 0));
        expect(got.pnl).toBe(rows.reduce((n, x) => n + (x.pnl ?? 0), 0));
        expect(got.fee).toBeCloseTo(rows.length * FEE, 6);
        expect(total(shuffled)).toEqual({ ...got, fee: expect.closeTo(got.fee, 6) });
      },
    );
    expect(multi).toBeGreaterThan(50);
  });
});

describe('記録済み（足の単位）', () => {
  const rows = [...buys(), ...spread()];
  const two = bodies(build(rows))[1] as PendingTradeRecord;

  it('E11: 混ざった 1 件が保存済みのまま同じ CSV → 取り込む 0・記録済み 2', () => {
    const m = build(rows, [OPT_XYZ], saved(mixed(build(rows))));
    expect(m.positions).toEqual([]);
    expect(recorded(m)).toBe(2);
  });

  it('混ざった 1 件を消せば、組み合わせの記録だけが当たる（直す手順）', () => {
    const m = build(rows, [OPT_XYZ], saved(two));
    expect(strikes(m)).toEqual([[35000, 35000, 35000]]);
    expect(recorded(m)).toBe(1);
  });

  it('分けて保存済みの 2 件が、まとまった 1 件の候補にも当たる', () => {
    const l = leg('sell', 36000, '2026-12-01 10:00', '2026-12-05 10:00');
    const b = leg('buy', 35000, '2026-12-01 10:00', '2026-12-05 10:00');
    const past = saved(...bodies(build(l)), ...bodies(build(b)));
    const m = build([...l, ...b], [OPT_XYZ], past);
    expect([m.positions.length, recorded(m)]).toEqual([0, 1]);
  });

  it('E13: 足の一部だけ保存済み → 一覧に残し、重なる足に印', () => {
    const l = leg('sell', 36000, '2026-12-01 10:00', '2026-12-03 10:00');
    const b = leg('buy', 35000, '2026-12-01 10:00', '2026-12-08 10:00');
    const m = build([...l, ...b], [OPT_XYZ], saved(...bodies(build(l))));
    expect(m.positions.map((p) => [p.overlap, p.view.legs.map((x) => x.recorded)])).toEqual([
      [true, [true, undefined]],
    ]);
    expect(recorded(m)).toBe(0);
    expect(overlapText(m.positions)).toBe('一部の足が記録済み 1 件 · 最初は選んでいません');
  });

  it('E14: 2 枚の足のうち 1 枚だけ保存済み → 一部記録済み', () => {
    const one = leg('buy', 35000, '2026-12-01 10:00', '2026-12-05 10:00');
    const m = build(
      [...one, ...one.map((r) => ({ ...r }))],
      [OPT_XYZ],
      saved(...bodies(build(one))),
    );
    expect(m.positions.map((p) => p.overlap)).toEqual([true]);
  });

  it('同じポジションを 2 回していて 1 件だけ保存済み → 1 件は取り込む（KEEP-1）', () => {
    const a = leg('buy', 35000, '2026-12-01 10:00', '2026-12-05 10:00');
    const b = leg('buy', 35000, '2026-12-01 10:00', '2026-12-05 10:00', { exit: 61 });
    const c = leg('buy', 35000, '2026-12-20 10:00', '2026-12-22 10:00');
    const past = saved(...bodies(build(a)));
    expect(build([...b], [OPT_XYZ], past).positions.map((p) => p.overlap)).toEqual([undefined]);
    expect(build([...a, ...c], [OPT_XYZ], past).positions).toHaveLength(1);
  });

  it('R7: 手で記録した取引に限月・エントリーの時刻が無くても当たる。決済の時刻が違えば当たらない', () => {
    const fut: FillSpec[] = [
      { kind: 'openBuy', at: '10:00', price: 100, qty: 1, symbol: '先物Z 27年03月限' },
      { kind: 'closeSell', at: '11:00', price: 99, qty: 1, symbol: '先物Z 27年03月限' },
    ];
    const Z: InstrumentRecord = { ...OPT_XYZ, id: 'z', name: '先物Z', productForm: 'future' };
    const body = build(fut, [Z]).candidates[0]?.body as PendingTradeRecord;
    const { contractMonth: _m, ...rest } = body;
    const bare = { ...rest, entries: [{ price: 100, quantity: 1 }] } as unknown as typeof body;
    for (const past of [rest as typeof body, bare]) {
      const m = build(fut, [Z], saved(past));
      expect([m.candidates.length, recorded(m)]).toEqual([0, 1]);
    }
    const later = { ...bare, exit: { ...bare.exit, time: bare.exit.time + 60_000 } };
    expect(build(fut, [Z], saved(later)).candidates).toHaveLength(1);
    // KEEP-1: 同じ取引 2 回・保存済み 1 件（どちらの形の保存済みでも 1 件だけ引く）
    const twice = build([...fut, ...fut.map((f) => ({ ...f }))], [Z], saved(bare));
    expect([twice.candidates.length, recorded(twice)]).toEqual([1, 1]);
  });
});

describe('銘柄の名前・乗数が変わっても同じ取引（R6）', () => {
  const rows = (u: string) => [...buys(u), ...spread(u)];
  const past = (i: InstrumentRecord, u: string) => {
    const m = build(rows(u), [i]);
    expect(m.positions).toHaveLength(2);
    return saved(...bodies(m));
  };

  it('書き方の違う銘柄で保存した後に「日経225オプション」を追加した', () => {
    const op: InstrumentRecord = {
      ...N225,
      id: 'i-op',
      name: '日経225OPオプション',
      underlying: '日経225OP',
    };
    for (const list of [[N225, op], [N225]]) {
      const m = build(
        rows('225ＯＰ'),
        [...list, ...(list.length === 1 ? [op] : [])],
        past(op, '225ＯＰ'),
      );
      expect([m.positions.length, recorded(m)]).toEqual([0, 2]);
    }
  });

  it('当たった銘柄の乗数を後から直した（当て先が無くなり、追加する銘柄になっても記録済み）', () => {
    const old = past(N225, '225ＯＰ');
    const m = build(rows('225ＯＰ'), [{ ...N225, multiplier: 100 }], old);
    expect([m.positions.length, recorded(m)]).toEqual([0, 2]);
    expect(m.additions).toEqual([]);
  });

  it('前の版で「日経225OP」を乗数 1000 でない「日経225オプション」に取り込んだ', () => {
    const wrong = { ...N225, multiplier: 100 };
    // 前の版の保存 = 乗数を比べずに当てた（足の中身は同じ）
    const old = past(wrong, '日経225');
    const m = build(rows('日経225OP'), [wrong], old);
    expect([m.positions.length, recorded(m)]).toEqual([0, 2]);
  });

  it('ミニと通常・別の原資産は別の物', () => {
    const mini = { ...N225, id: 'i-mini', name: '日経225ミニオプション', multiplier: 100 };
    const m = build(rows('225ＯＰ'), [N225, mini], past(mini, '225ミニＯＰ'));
    expect([m.positions.length, recorded(m)]).toEqual([2, 0]);
    const x = build(rows('225ＯＰ'), [N225, OPT_XYZ], past(OPT_XYZ, 'XYZ'));
    expect(x.positions).toHaveLength(2);
  });

  it('E15: 「日経平均VI先物」で保存済みを「VI先物」の CSV から', () => {
    const vi = (symbol: string): FillSpec[] => [
      { kind: 'openBuy', at: '10:00', price: 20, qty: 1, symbol },
      { kind: 'closeSell', at: '11:00', price: 21, qty: 1, symbol },
    ];
    const VI: InstrumentRecord = {
      ...OPT_XYZ,
      id: 'vi',
      name: '日経平均VI先物',
      underlying: '日経平均VI',
      productForm: 'future',
      multiplier: 10_000,
    };
    const body = build(vi('日経平均VI先物'), [VI]).candidates[0]?.body as PendingTradeRecord;
    // 乗数を直した後（当たらず、追加する銘柄になる）でも同じ取引
    for (const i of [VI, { ...VI, multiplier: 1 }]) {
      const m = build(vi('VI先物27年01月限'), [i], saved(body));
      expect([m.candidates.length, recorded(m)]).toEqual([0, 1]);
    }
  });
});

describe('確認の画面の操作と保存', () => {
  async function open(rows: readonly OptSpec[], over: FakeOptions) {
    const fake = createFakeApi({ accounts: ACC, instruments: [OPT_XYZ], ...over });
    const read = async (_f: PickedFile): Promise<FileRead> => ({
      kind: 'fills',
      rows: rows.map((r) => fill(optSpec(r))),
    });
    const c = createImportController({ api: fake.api, read });
    await c.load();
    const pick = () => c.pick([picked('x.csv', new Uint8Array())]);
    await pick();
    return { fake, c, pick };
  }
  const posts = (f: ReturnType<typeof createFakeApi>) =>
    f.calls.filter((x) => x.method === 'POST' && x.path === '/api/trades');
  const sell = leg('sell', 36000, '2026-12-01 10:00', '2026-12-03 10:00');
  const buy = leg('buy', 35000, '2026-12-01 10:00', '2026-12-08 10:00');

  /** sell だけを保存した API の取引 */
  async function savedSell() {
    const { fake, c } = await open(sell, {});
    await c.submit();
    expect(fake.trades).toHaveLength(1);
    return [...fake.trades];
  }

  it('一部記録済みは最初から外れ、重なる足を分けると残りは選んだ状態に戻る。戻せば外れる', async () => {
    const trades = await savedSell();
    const { c, fake } = await open([...sell, ...buy], { trades });
    const id = c.getState().model?.positions[0]?.id as string;
    expect([...c.getState().excluded]).toEqual([id]);
    await c.submit();
    expect(posts(fake)).toHaveLength(0);
    const buyKey = c.getState().model?.positions[0]?.view.legs.find((l) => !l.recorded)?.key;
    c.split(id, buyKey as string);
    const s = c.getState();
    expect(s.model?.positions.map((p) => p.view.legs.map((l) => l.strike))).toEqual([[35000]]);
    expect(recorded(s.model as ImportModel)).toBe(1);
    expect(s.excluded.size).toBe(0);
    c.undoEdit();
    expect([...c.getState().excluded]).toEqual([id]);
    c.split(id, buyKey as string);
    await c.submit();
    expect(posts(fake)).toHaveLength(1);
    expect(c.getState().saved).toMatchObject({ saved: 1, failed: 0 });
  });

  it('別の口座に記録済みの候補は最初から外れ、記録済みの口座に替えると記録済み、戻すとまた外れる（#456）', async () => {
    const accounts = [defaultAccount(1_000_000), account('a2', '口座 2', 1_000_000)];
    const first = await open([...buy], { accounts });
    first.c.setAccount('a2');
    await first.c.submit();
    expect(posts(first.fake)).toHaveLength(1);
    const { c, fake } = await open([...buy], { accounts, trades: [...first.fake.trades] });
    c.setAccount('default');
    const id = c.getState().model?.positions[0]?.id as string;
    expect([...c.getState().excluded]).toEqual([id]);
    c.setAccount('a2');
    expect(recorded(c.getState().model as ImportModel)).toBe(1);
    expect(c.getState().excluded.size).toBe(0);
    c.setAccount('default');
    expect([...c.getState().excluded]).toEqual([id]);
    c.toggle(id);
    await c.submit();
    expect(posts(fake)).toHaveLength(1);
  });

  it('本人が選べば保存される。選んだ印は組み直しても保つ', async () => {
    const accounts = [defaultAccount(1_000_000), account('a2', '口座 2', 1_000_000)];
    const { c, fake } = await open([...sell, ...buy], { trades: await savedSell(), accounts });
    const id = c.getState().model?.positions[0]?.id as string;
    c.toggle(id);
    c.setAccount('a2');
    expect(c.getState().excluded.size).toBe(0);
    await c.submit();
    expect(posts(fake)).toHaveLength(1);
  });

  it('混ざった 1 件を消して選び直すと、消した分だけが候補になる', async () => {
    const all = [...buys(), ...spread()];
    const m = build(all);
    const { c, fake } = await open(all, {});
    await c.submit();
    const [first] = fake.trades;
    if (!first) throw new Error('保存した取引が無い');
    const two = fake.trades[1] as StoredTrade;
    const mix = { ...first, id: 'mix', record: mixed(m) } as unknown as StoredTrade;
    const again = await open(all, { trades: [mix, two] });
    expect(again.c.getState().model?.positions).toEqual([]);
    const after = await open(all, { trades: [two] });
    expect(strikes(after.c.getState().model as ImportModel)).toEqual([[35000, 35000, 35000]]);
  });

  it('混ざった保存済みの決済の時点が離れていても、足の一部だけの CSV から見つける', async () => {
    const all = [...buys(), ...leg('buy', 34000, '2026-12-01 20:00', '2027-02-10 10:00')];
    const { fake } = await (async () => {
      const o = await open(buys(), {});
      await o.c.submit();
      return o;
    })();
    const t = fake.trades[0] as StoredTrade;
    const mix = { ...t, record: mixed(build(all)) } as unknown as StoredTrade;
    const { c } = await open(buys(), { trades: [mix] });
    expect(c.getState().model?.positions).toEqual([]);
    expect(recorded(c.getState().model as ImportModel)).toBe(1);
  });

  it('どちらも一覧に無い 2 つの書き方は 1 つの銘柄で組み、選んでいない件の足は保存しない', async () => {
    // 同じ期間・近い時刻に建てた、書き方の違う 2 つ（確認の画面でも 1 件）と、離れた時刻の 1 件
    const a = leg('buy', 35000, '2026-12-01 10:00', '2026-12-08 10:00', { underlying: '225ＯＰ' });
    const b = leg('buy', 34000, '2026-12-01 10:20', '2026-12-08 10:00', {
      underlying: '日経225ＯＰ',
    });
    const far = leg('buy', 33000, '2026-12-03 10:00', '2026-12-07 10:00', {
      underlying: '日経225ＯＰ',
    });
    const { c, fake } = await open([...a, ...b, ...far], { instruments: [] });
    const s = c.getState();
    expect(s.model?.additions).toHaveLength(1);
    const shown = s.model?.positions ?? [];
    expect(shown.map((p) => p.view.legs.map((l) => l.strike)).sort()).toEqual([
      [33000],
      [35000, 34000],
    ]);
    c.toggle(shown.find((p) => p.view.legs.length === 1)?.id as string);
    await c.submit();
    expect(fake.instruments).toHaveLength(1);
    expect(
      posts(fake).map((x) => (x.body as PendingTradeRecord).legs?.map((l) => l.strike)),
    ).toEqual([[35000, 34000]]);
    expect(c.getState().saved).toMatchObject({ saved: 1, failed: 0 });
  });

  it('打った乗数で 2 つの書き方が別の銘柄になっても、選んだ件の足だけを保存する', async () => {
    const a = leg('buy', 35000, '2026-12-01 10:00', '2026-12-08 10:00', { underlying: '225ＯＰ' });
    const b = leg('buy', 34000, '2026-12-01 10:20', '2026-12-08 10:00', {
      underlying: '日経225ＯＰ',
    });
    const { c, fake } = await open([...a, ...b], { instruments: [] });
    const add = c.getState().model?.additions[0]?.id as string;
    c.setAddition(add, 'multiplier', '100');
    const shown = c.getState().model?.positions ?? [];
    expect(shown.map((p) => p.view.legs.length)).toEqual([1, 1]);
    const other = shown.find((p) => p.view.legs[0]?.strike === 34000)?.id as string;
    c.toggle(other);
    await c.submit();
    expect(
      posts(fake).map((x) => (x.body as PendingTradeRecord).legs?.map((l) => l.strike)),
    ).toEqual([[35000]]);
  });

  /** 書き方の違う 2 つの名前の足 3 本（225ＯＰ の 1 本と日経225ＯＰ の 2 本。近い時刻） */
  const op = { underlying: '225ＯＰ' };
  const nk = { underlying: '日経225ＯＰ' };
  const legA = leg('buy', 35000, '2026-12-01 10:00', '2026-12-08 10:00', op);
  const legB1 = leg('buy', 34000, '2026-12-01 10:20', '2026-12-08 10:00', nk);
  const legB2 = leg('buy', 33000, '2026-12-01 10:30', '2026-12-08 10:00', nk);
  const byStrikes = (m: ImportModel | null, ...want: number[]) =>
    m?.positions.find((p) => p.view.legs.map((l) => l.strike).join() === want.join());

  it('乗数を打って件が分かれたら、一部記録済みの印と選択を決め直す（重なる側は外し、重ならない側は選ぶ）', async () => {
    const wrong = { ...N225, multiplier: 100 };
    const past = await open(legB1, { instruments: [N225] });
    await past.c.submit();
    const { c, fake } = await open([...legA, ...legB1, ...legB2], {
      instruments: [wrong],
      trades: [...past.fake.trades],
    });
    const all = c.getState().model?.positions ?? [];
    expect(all.map((p) => [p.view.legs.length, p.overlap])).toEqual([[3, true]]);
    expect([...c.getState().excluded]).toEqual([all[0]?.id]);
    const add = c.getState().model?.additions[0]?.id as string;
    c.setAddition(add, 'multiplier', '77');
    const s = c.getState();
    expect(byStrikes(s.model, 34000, 33000)?.overlap).toBe(true);
    expect([...s.excluded]).toEqual([byStrikes(s.model, 34000, 33000)?.id]);
    // 打ち直して 1 件に戻れば、また外れる
    c.setAddition(add, 'multiplier', '');
    expect([...c.getState().excluded]).toEqual([all[0]?.id]);
    await c.submit();
    expect(posts(fake)).toHaveLength(0);
  });

  it('片方の乗数を変えて、変えていない側だけを選んでも、確かめた足のまま保存する', async () => {
    const { c, fake } = await open([...legA, ...legB1, ...legB2], { instruments: [] });
    const add = c.getState().model?.additions[0]?.id as string;
    c.setAddition(add, 'multiplier', '77');
    const m = c.getState().model as ImportModel;
    expect(m.additions).toHaveLength(2);
    // 乗数 1000 のままの側だけを選ぶ（足した後は、選んでいない側の足も同じ銘柄に当たる）
    const kept = m.positions.find((p) => p.instrumentId !== add);
    const want = kept?.view.legs.map((l) => l.strike);
    for (const p of m.positions) if (p !== kept) c.toggle(p.id);
    await c.submit();
    expect(c.getState().saved).toMatchObject({ saved: 1, failed: 0 });
    expect(
      posts(fake).map((x) => (x.body as PendingTradeRecord).legs?.map((l) => l.strike)),
    ).toEqual([want]);
    const sent = posts(fake).map((x) => (x.body as PendingTradeRecord).instrumentId);
    expect(sent).toEqual(fake.instruments.map((i) => i.id));
  });

  it('確かめた足のままの保存が通信で失敗しても ［もう一度］ で保存できる', async () => {
    const { c, fake } = await open([...legA, ...legB1, ...legB2], {
      instruments: [],
      failOnce: { 'POST /api/trades': 503 },
    });
    const add = c.getState().model?.additions[0]?.id as string;
    c.setAddition(add, 'multiplier', '77');
    const m = c.getState().model as ImportModel;
    const kept = m.positions.find((p) => p.instrumentId !== add);
    for (const p of m.positions) if (p !== kept) c.toggle(p.id);
    await c.submit();
    expect(c.getState().saved).toMatchObject({ saved: 0, failed: 1 });
    await c.submit();
    expect(c.getState().saved).toMatchObject({ saved: 1, failed: 0 });
    expect(fake.trades).toHaveLength(1);
  });

  it('確かめた後にほかの画面で足の一部が保存されていたら保存せず、内容が変わったと伝える', async () => {
    const trades = await savedSell();
    const { c, fake } = await open([...sell, ...buy], {});
    const id = c.getState().model?.positions[0]?.id as string;
    fake.trades.push(...trades);
    await c.submit();
    expect(posts(fake)).toHaveLength(0);
    expect(c.getState().saved).toMatchObject({
      saved: 0,
      failed: 1,
      failedReasons: { [id]: 'changed' },
    });
    expect(SAVE_FAILURE_TEXT.changed).toBe(
      '取り込む内容が変わりました。ファイルをもう一度選んでください',
    );
  });

  it('足を分けて残りが記録済みになったら、知らせと ［元に戻す］ は分けた側で出す', async () => {
    const { c } = await open([...sell, ...buy], { trades: await savedSell() });
    const p = c.getState().model?.positions[0];
    const id = p?.id as string;
    const key = p?.view.legs.find((l) => !l.recorded)?.key as string;
    c.split(id, key);
    const last = c.getState().lastEdit;
    expect(last).toEqual({
      kind: 'split',
      position: c.getState().model?.positions[0]?.id,
      legs: 1,
      recorded: 'rest',
      origin: id,
    });
    expect(positionEditText(last as NonNullable<typeof last>)).toBe(
      '足 1 本を分けました。残りの足は記録済みなので取り込みません',
    );
    c.undoEdit();
    expect(c.getState().model?.positions.map((x) => x.id)).toEqual([id]);
    expect(c.getState().lastEdit).toBeUndefined();
  });

  it('記録済みの足を分けたら、元のポジションの知らせで記録済みと伝える', async () => {
    const both = [
      ...leg('buy', 35000, '2026-12-01 10:00', '2026-12-03 10:00'),
      ...leg('sell', 36000, '2026-12-01 10:05', '2026-12-03 10:00'),
    ];
    const past = await open(both.slice(2), {});
    await past.c.submit();
    const { c } = await open(both, { trades: [...past.fake.trades] });
    const p = c.getState().model?.positions[0];
    c.split(p?.id as string, p?.view.legs.find((l) => l.recorded)?.key as string);
    expect(c.getState().lastEdit).toEqual({
      kind: 'split',
      position: p?.id,
      legs: 1,
      recorded: 'piece',
    });
    expect(c.getState().model?.positions).toHaveLength(1);
    expect(c.getState().excluded.size).toBe(0);
  });

  it('満期で消えた足の決済値を SQ の値に直した後も記録済み', () => {
    const open1 = leg('buy', 35000, '2026-12-01 10:00', '2026-12-08 10:00').slice(0, 1);
    const late = leg('buy', 30000, '2027-01-20 10:00', '2027-01-21 10:00');
    const m = build([...open1, ...late]);
    const body = bodies(m).find((b) => b.legs?.[0]?.exit.kind === 'expired') as PendingTradeRecord;
    const fixed = {
      ...body,
      legs: body.legs?.map((l) => ({ ...l, exit: { ...l.exit, price: 120 } })),
    } as unknown as PendingTradeRecord;
    const again = build([...open1, ...late], [OPT_XYZ], saved(fixed));
    expect([strikes(again), recorded(again)]).toEqual([[[30000]], 1]);
  });

  it('確認の後にほかの画面で同じポジションが保存されていたら送らない', async () => {
    const trades = await savedSell();
    const { c, fake } = await open(sell, {});
    fake.trades.push(...trades);
    await c.submit();
    expect(posts(fake)).toHaveLength(0);
    expect(c.getState().saved).toMatchObject({ saved: 0, recorded: 1 });
  });
});

describe('別の口座（#456）', () => {
  const TWO = [defaultAccount(1_000_000), account('acc-b', '口座 B', 1_000_000)];
  const at = (
    rows: readonly (OptSpec | FillSpec)[],
    accountId: string,
    past: readonly Saved[] = [],
  ) =>
    buildImport({
      images: [{ rows: rows.map((r) => fill('strike' in r ? optSpec(r) : r)) }],
      zone: 'jst',
      instruments: [OPT_XYZ],
      accounts: TWO,
      accountId,
      saved: past,
    });
  const buy = leg('buy', 35000, '2026-12-01 10:00', '2026-12-05 10:00');

  it('同じ口座なら記録済み・別の口座なら一覧に残して印を付ける', () => {
    const past = saved(...bodies(at(buy, 'acc-b')));
    const same = at(buy, 'acc-b', past);
    expect([same.positions.length, recorded(same)]).toEqual([0, 1]);
    const other = at(buy, 'default', past);
    expect([other.positions.map((p) => p.elsewhere), recorded(other)]).toEqual([[true], 0]);
    expect(elsewhereText(other.positions)).toBe('別の口座に記録済み 1 件 · 最初は選んでいません');
    expect(other.positions.map(heldBackOf)).toEqual(['別の口座に記録済み']);
  });

  it('口座の印の無い保存済みは既定の口座として比べる', () => {
    const past = saved(...bodies(build(buy)));
    expect(recorded(at(buy, 'default', past))).toBe(1);
    expect(at(buy, 'acc-b', past).positions.map((p) => p.elsewhere)).toEqual([true]);
  });

  it('同じ取引が 2 件あって別の口座に 1 件だけなら、印は 1 件だけ', () => {
    const past = saved(...bodies(at(buy, 'acc-b')));
    const later = leg('buy', 35000, '2026-12-10 10:00', '2026-12-12 10:00');
    expect(at([...buy, ...later], 'default', past).positions.map((p) => p.elsewhere)).toEqual([
      true,
      undefined,
    ]);
  });
});
