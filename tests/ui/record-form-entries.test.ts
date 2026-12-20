// readDraft の保存済みのエントリーの道（#378・設計書 C106 の改訂・C11）: DraftContext.entries（2 つ以上）があると、下書きのイン・数量・
// エントリーの時刻を読まず、本文のエントリーはその値のまま。LC の向きはエントリーごと・決済の時刻はいちばん遅いエントリー（分まで）より前なら誤り。
// 1 つ以下・無いときは今と同じ読み。値はすべて架空
import { describe, expect, it } from 'vitest';
import type { Entry } from '../../core/trade';
import { fromLocalInput } from '../../ui/src/lib/datetime';
import { type DraftContext, MISSING_LABEL, MSG, readDraft } from '../../ui/src/lib/record-form';
import { CAPITAL_1M, draft, PLANNED } from './helpers/record-drafts';

const T10 = fromLocalInput('2026-03-04T10:00') as number;
const T1020 = fromLocalInput('2026-03-04T10:20') as number;

/** L・100 × 2,000（10:00）→ 102 × 3,000（10:20） */
const ENTRIES: readonly Entry[] = [
  { price: 100, quantity: 2_000, time: T10 },
  { price: 102, quantity: 3_000, time: T1020 },
];
const ctx = (entries?: readonly Entry[]): DraftContext => ({
  ...CAPITAL_1M,
  ...(entries === undefined ? {} : { entries }),
});

describe('#378 readDraft: 保存済みのエントリー（2 つ以上）', () => {
  it('イン・数量・エントリーの時刻の欄が空でも足りない欄にしない・本文のエントリーは保存済みの値のまま', () => {
    const d = draft({
      side: 'L',
      entryPrice: '',
      quantity: '',
      exitPrice: '103',
      exitTime: '2026-03-04T11:00',
      lc: '99',
      ...PLANNED,
    });
    const r = readDraft(d, ctx(ENTRIES));
    expect(r.missing).not.toContain(MISSING_LABEL.entryPrice);
    expect(r.missing).not.toContain(MISSING_LABEL.quantity);
    expect(r.errors).toEqual({});
    expect(r.canSave).toBe(true);
    expect(r.body?.entries).toEqual(ENTRIES);
    expect(r.fixedEntries).toEqual(ENTRIES);
    // 下書きに 1 つ目と違う値が残っていても読まない（文字を経由しない）
    const r2 = readDraft(
      { ...d, entryPrice: '50', quantity: 'x', entryTime: '2026-03-04T12:00' },
      ctx(ENTRIES),
    );
    expect(r2.errors).toEqual({});
    expect(r2.body?.entries).toEqual(ENTRIES);
    // R は価格から: ((103 − 100) × 2,000 + (103 − 102) × 3,000) ÷ ((100 − 99) × 2,000 + (102 − 99) × 3,000) = 9,000 ÷ 11,000
    // （価格の通貨が未設定の銘柄なので 1R（円）は明細の損益が無いと出ない）
    expect(r.preview.r).toBeCloseTo(9_000 / 11_000, 12);
  });

  it('L: どれかのインの値以上の LC は、その番号を名指して保存しない', () => {
    const d = draft({
      side: 'L',
      exitPrice: '103',
      exitTime: '2026-03-04T11:00',
      lc: '101',
      ...PLANNED,
    });
    const r = readDraft(d, ctx(ENTRIES));
    expect(r.canSave).toBe(false);
    expect(r.errors.lc).toBe('ロングの LC は 1 つ目のイン 100 より下にしてください');
    // インと同じ値も逆側
    const eq = readDraft({ ...d, lc: '100' }, ctx(ENTRIES));
    expect(eq.errors.lc).toBe(MSG.lcDirectionAt('L', 0, 100));
  });

  it('S: どれかのインの値以下の LC は、その番号を名指す（上にしてください）', () => {
    const s: readonly Entry[] = [
      { price: 200, quantity: 100, time: T10 },
      { price: 201.5, quantity: 100, time: T1020 },
    ];
    const d = draft({
      side: 'S',
      exitPrice: '196',
      exitTime: '2026-03-04T11:00',
      lc: '201',
      ...PLANNED,
    });
    const r = readDraft(d, ctx(s));
    expect(r.errors.lc).toBe('ショートの LC は 2 つ目のイン 201.5 より上にしてください');
    expect(readDraft({ ...d, lc: '202' }, ctx(s)).canSave).toBe(true);
  });

  it('「LC なし」は向きを見ずに保存できる（C）', () => {
    const d = draft({
      side: 'L',
      exitPrice: '98',
      exitTime: '2026-03-04T11:00',
      lcNone: true,
      timeframeChange: 'none',
    });
    const r = readDraft(d, ctx(ENTRIES));
    expect(r.canSave).toBe(true);
    expect(r.errors.lc).toBeUndefined();
    expect(r.preview.judgment?.grade).toBe('C');
  });

  it('決済の時刻がどれかのエントリーの時刻より前なら、決済の時刻の誤り', () => {
    const d = draft({
      side: 'L',
      exitPrice: '103',
      exitTime: '2026-03-04T10:10',
      lc: '99',
      ...PLANNED,
    });
    const r = readDraft(d, ctx(ENTRIES));
    expect(r.errors.exitTime).toBe(MSG.exitBeforeEntry);
    expect(r.errors.entryTime).toBeUndefined();
    expect(r.canSave).toBe(false);
    // 最後のエントリーと同じ時刻は受ける
    expect(readDraft({ ...d, exitTime: '2026-03-04T10:20' }, ctx(ENTRIES)).canSave).toBe(true);
  });

  it('比べる相手はいちばん遅いエントリー（時刻の順に並んでいなくても）', () => {
    const unordered: readonly Entry[] = [
      { price: 102, quantity: 3_000, time: T1020 },
      { price: 100, quantity: 2_000, time: T10 },
    ];
    const d = draft({
      side: 'L',
      exitPrice: '103',
      exitTime: '2026-03-04T10:10',
      lc: '99',
      ...PLANNED,
    });
    expect(readDraft(d, ctx(unordered)).errors.exitTime).toBe(MSG.exitBeforeEntry);
  });

  it('秒を持つエントリー: 決済の時刻が同じ分なら誤りにせず、本文の決済の時刻をそのエントリーの時刻にそろえる（レビュー 3）', () => {
    const t104520 = (fromLocalInput('2026-03-04T10:45') as number) + 20_000;
    const sec: readonly Entry[] = [
      { price: 100, quantity: 2_000, time: T10 },
      { price: 102, quantity: 3_000, time: t104520 },
    ];
    const d = draft({
      side: 'L',
      exitPrice: '103',
      exitTime: '2026-03-04T10:45',
      lc: '99',
      ...PLANNED,
    });
    const same = readDraft(d, ctx(sec));
    expect(same.errors).toEqual({});
    expect(same.canSave).toBe(true);
    // 10:45:00 のままでは 10:45:20 のエントリーより前になる。記録の時刻の順を逆にしない
    expect(same.body?.exit.time).toBe(t104520);
    // 1 分前は誤り・1 分後はそのまま
    expect(readDraft({ ...d, exitTime: '2026-03-04T10:44' }, ctx(sec)).errors.exitTime).toBe(
      MSG.exitBeforeEntry,
    );
    const later = readDraft({ ...d, exitTime: '2026-03-04T10:46' }, ctx(sec));
    expect(later.body?.exit.time).toBe(fromLocalInput('2026-03-04T10:46'));
  });

  it('エントリーが 1 つ・無いときは今と同じ読み（下書きの欄）', () => {
    const d = draft({
      side: 'L',
      entryPrice: '100',
      exitPrice: '103',
      exitTime: '2026-03-04T11:00',
      lc: '99',
      ...PLANNED,
    });
    const none = readDraft(d, ctx());
    const one = readDraft(d, ctx([ENTRIES[0] as Entry]));
    expect(one).toEqual(none);
    expect(none.fixedEntries).toBeUndefined();
    expect(none.body?.entries).toEqual([{ price: 100, quantity: 10_000 }]);
    // 下書きの欄を読む: 数量が空なら足りない欄
    expect(readDraft({ ...d, quantity: '' }, ctx()).missing).toContain(MISSING_LABEL.quantity);
  });
});
