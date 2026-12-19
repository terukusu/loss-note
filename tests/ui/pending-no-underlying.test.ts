// 向き・原資産の価格の無い足つきの振り返り待ち（Issue #377 の AC-13・KEEP-4・例 E24・設計書 C108）の見え方。値はすべて架空。
// 例は共有の fixture（pending-review.json の noUnderlying = P 36,000 売り 2 枚 120 → 50・P 35,000 買い 2 枚 60 → 20、乗数 1,000、
// 明細の損益 +58,000）。一覧の行・ホームの行・詳細の題とカード・「すべての欄」・書き出しの CSV で向きの文字を出さず、原資産の価格は
// 「未入力」（CSV は空）、損益は事実の値。振り返り待ちなので集計・直近の流れ・両建ての相手の候補に入らない
import { describe, expect, it } from 'vitest';
import {
  type InstrumentRecord,
  lacksUnderlyingPrice,
  type PendingTradeRecord,
  type StoredTrade,
  type TradeSnapshot,
} from '../../core/record';
import { tradeDetailResult } from '../../ui/src/lib/chat-tools';
import {
  PENDING_ASK_UNDERLYING,
  PENDING_ASKS,
  PENDING_CARD_TEXT,
  PENDING_CARD_TEXT_UNDERLYING,
  pendingAsksOf,
  pendingCardText,
  pendingFacts,
} from '../../ui/src/lib/detail-view';
import { answerHeading, editHeading } from '../../ui/src/lib/edit-screen';
import { BOM, CSV_COLUMNS, exportCsv } from '../../ui/src/lib/export-csv';
import { EXPORT_FORMAT } from '../../ui/src/lib/export-data';
import { compactRowModel } from '../../ui/src/lib/home-view';
import { pickerSections } from '../../ui/src/lib/position-group';
import { summarize } from '../../ui/src/lib/record-form';
import { pendingCountOf, reviewUnits } from '../../ui/src/lib/review-units';
import { streakWindow } from '../../ui/src/lib/streak';
import {
  detailHeading,
  recordFields,
  shortLabel,
  sideTextOf,
  tradeRow,
  withSide,
} from '../../ui/src/lib/trade-view';
import { defaultAccount } from './helpers/accounts';
import { tagged } from './helpers/insight-examples';

const node = (
  globalThis as unknown as {
    process: {
      getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, enc: 'utf8'): string };
    };
  }
).process;
const fs = node.getBuiltinModule('node:fs');
const FIXTURE = JSON.parse(
  fs.readFileSync(new URL('../fixtures/records/pending-review.json', import.meta.url), 'utf8'),
) as {
  readonly pending: readonly {
    readonly name: string;
    readonly body: PendingTradeRecord;
    readonly snapshot: TradeSnapshot;
  }[];
  readonly noUnderlying: {
    readonly instrument: { readonly name: string };
    readonly body: PendingTradeRecord;
    readonly snapshot: TradeSnapshot;
    readonly factEdit: PendingTradeRecord;
    readonly pnlYen: number;
  };
};
const NU = FIXTURE.noUnderlying;

const OPT: InstrumentRecord = {
  id: 'qrv-op',
  name: NU.instrument.name,
  underlying: 'QRV',
  underlyingKind: 'index',
  productForm: 'option',
  priceCurrency: 'JPY',
  multiplier: 1000,
  quantityStep: 1,
  createdAt: 1,
  updatedAt: 1,
};
const INSTRUMENTS = [OPT];
const NAME = OPT.name;

const storedOf = (id: string, record: PendingTradeRecord): StoredTrade => ({
  id,
  schemaVersion: 3,
  createdAt: 1,
  updatedAt: 1,
  snapshot: NU.snapshot,
  record: { ...record, instrumentId: OPT.id },
});
/** 例 E24 = Issue #377 の E1 の振り返り待ち（向き・原資産の価格なし） */
const E24 = storedOf('nu1', NU.body);
/** E21 の後（原資産の価格はあるが向きなし） */
const PRICED = storedOf('nu2', NU.factEdit);

/** RFC 4180 の CSV を行と欄に分ける（テストの道具。export-csv.test.ts と同じ） */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += c;
  }
  return rows;
}

function csvRow(t: StoredTrade): Record<string, string> {
  const csv = exportCsv({
    format: EXPORT_FORMAT,
    version: 1,
    exportedAt: 1,
    settings: { capitalYen: 1_000_000 },
    emotionTagSettings: { hidden: [] },
    accounts: [defaultAccount(1_000_000)],
    instruments: INSTRUMENTS,
    trades: [t],
  });
  const [head, line] = parseCsv(csv.slice(BOM.length));
  expect(head).toEqual([...CSV_COLUMNS]);
  return Object.fromEntries((head ?? []).map((h, i) => [h, line?.[i] ?? '']));
}

/** 文字に空白の重なり・区切りの残りが無い */
const tidy = (s: string) => {
  expect(s, s).not.toMatch(/ {2}/);
  expect(s, s).not.toMatch(/ · $|· ·|^ | $/);
};

describe('AC-13 例 E24: 向き・原資産の価格の無い振り返り待ちの見え方', () => {
  it('原資産の価格が無いと見分ける（足の無い・価格のある・答えのある取引は false）', () => {
    expect(lacksUnderlyingPrice(E24.record)).toBe(true);
    expect(lacksUnderlyingPrice(PRICED.record)).toBe(false);
    for (const p of FIXTURE.pending) expect(lacksUnderlyingPrice(p.body), p.name).toBe(false);
  });

  it('向きの文字は空（Δ・目線も出さない）。つなぎは区切りごと落とす', () => {
    expect(sideTextOf(E24, 'short')).toBe('');
    expect(sideTextOf(E24, 'full')).toBe('');
    // 原資産の価格はあっても向きが無ければ、満期の損益・Δ の向きは出せても保存した向きには戻らない（空か Δ・目線）
    expect(sideTextOf(PRICED, 'full')).not.toContain('undefined');
    expect(withSide('銘柄', '')).toBe('銘柄');
    expect(withSide('銘柄', 'L')).toBe('銘柄 L');
    expect(withSide('銘柄', 'L', ' · ')).toBe('銘柄 · L');
  });

  it('一覧の行・ホームの行: 向きの文字なし・振り返り待ち・足 2・読み上げに空白の重なりが無い', () => {
    const row = tradeRow(E24, INSTRUMENTS);
    expect(row.sideText).toBe('');
    expect(row.reviewPending).toBe(true);
    expect(row.legsText).toBe('足 2');
    expect(row.label).toContain(`${NAME} 足 2`);
    expect(row.label).not.toContain('undefined');
    tidy(row.label);
    const compact = compactRowModel(row, Date.UTC(2026, 11, 20));
    expect(compact.pending).toBe(true);
    expect(JSON.stringify(compact)).not.toContain('undefined');
  });

  it('詳細の題・短い名前・答えの画面と編集の画面の題に向きの文字を出さない', () => {
    expect(detailHeading(E24, NAME).title).toBe(NAME);
    tidy(shortLabel(E24, NAME));
    expect(shortLabel(E24, NAME).startsWith(`${NAME} `)).toBe(true);
    const a = answerHeading(E24, INSTRUMENTS, '1 / 3 件');
    expect(a.title).toBe(NAME);
    expect(a.sub).toBe('1 / 3 件');
    expect(a.label).toBe(`${NAME} の振り返り待ちに答えを入れる`);
    const alone = answerHeading(E24, INSTRUMENTS, null);
    expect(alone.sub).toBeNull();
    const e = editHeading(E24, INSTRUMENTS);
    expect(e.title).toBe(NAME);
    expect(e.label).toBe(`${NAME} の取引を編集`);
  });

  it('詳細のカード: 事実の段は「未入力」× 2・足 2 本・損益 +58,000。1 行と札は原資産の価格も言う', () => {
    expect(pendingFacts(E24)).toEqual([
      { label: 'イン（原資産）', value: '未入力' },
      { label: '決済（原資産）', value: '未入力' },
      { label: '足', value: '2 本' },
      { label: '損益', value: '+58,000円', pnl: 58_000 },
    ]);
    expect(NU.pnlYen).toBe(58_000);
    expect(pendingCardText(E24)).toBe(PENDING_CARD_TEXT_UNDERLYING);
    expect(PENDING_CARD_TEXT_UNDERLYING).toBe(
      '原資産の価格と LC と 2 つの質問の答えがそろうと、判定が表示されます。',
    );
    expect(pendingAsksOf(E24)).toEqual([PENDING_ASK_UNDERLYING, ...PENDING_ASKS]);
    // 価格を足した後と、今の振り返り待ちは今の文と札のまま（KEEP-3）
    expect(pendingCardText(PRICED)).toBe(PENDING_CARD_TEXT);
    expect(pendingAsksOf(PRICED)).toBe(PENDING_ASKS);
    expect(pendingFacts(PRICED).slice(0, 2)).toEqual([
      { label: 'イン（原資産）', value: '37,000' },
      { label: '決済（原資産）', value: '36,800' },
    ]);
  });

  it('「すべての欄」: 向き・原資産のイン / 決済は「未入力」', () => {
    const rows = recordFields(E24, NAME);
    const v = (label: string) => rows.find((r) => r.label === label)?.value;
    expect(v('向き')).toBe('未入力');
    expect(v('エントリー時の原資産')).toBe('未入力');
    expect(v('決済時の原資産')).toBe('未入力');
    expect(JSON.stringify(rows)).not.toContain('undefined');
  });

  it('書き出しの CSV: 向き・イン・決済の列は空、損益 58000・判定は振り返り待ち', () => {
    const r = csvRow(E24);
    expect([r['L / S'], r.イン, r.決済, r.LC]).toEqual(['', '', '', '']);
    expect(r.損益).toBe('58000');
    expect(r.判定).toBe('振り返り待ち');
    expect([r.R, r['リスク（%）']]).toEqual(['', '']);
  });

  it('判定しない（summarize は振り返り待ちの形だけ）', () => {
    expect(summarize(E24)).toEqual({ noLc: false, reviewPending: true, currency: 'JPY' });
  });

  it('AI に聞くの読むだけの道具: 向きは空の文字・例外にならない（find_trades は chat-tools.test.ts の見本）', () => {
    const detail = tradeDetailResult(E24, INSTRUMENTS);
    expect(detail.side).toBe('');
    expect(detail.review_pending).toBe(true);
    expect(JSON.stringify(detail)).not.toContain('undefined');
  });
});

describe('KEEP-4: 価格なしの振り返り待ちも集計・直近の流れ・両建ての相手に入らない', () => {
  const judged = [
    tagged('j1', 0, 'A', -1, []),
    tagged('j2', 1, 'safeWin', 2, []),
    tagged('j3', 2, 'B', -1.4, []),
  ];
  const hidden = new Set<string>();

  it('集計の単位・振り返り待ちの数・直近の流れ', () => {
    const units = reviewUnits([...judged, E24], { hidden });
    expect(units).toEqual(reviewUnits(judged, { hidden }));
    expect(pendingCountOf([...judged, E24], { hidden })).toBe(1);
    expect(streakWindow([...judged, E24], hidden)).toEqual(streakWindow(judged, hidden));
  });

  it('両建ての相手の候補に入らない', () => {
    const base = judged[0] as StoredTrade;
    const withNu = pickerSections(base, [...judged, E24], INSTRUMENTS);
    const without = pickerSections(base, judged, INSTRUMENTS);
    expect(withNu).toEqual(without);
  });
});
