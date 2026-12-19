// 答えのある取引（振り返り待ちでない取引）の見え方を固定する見本（Issue #369 の KEEP-1・KEEP-3）。値はすべて架空。
// 設計書 5.6 の例の表の全場面（design-table.json）と全項目の取引（full-record.json）の、一覧の行・ホームの詰めた行・月の見出し・
// 書き出しの CSV・詳細の判定のカードの文字を見本 `tests/fixtures/records/answered-views.json` と突き合わせる。
// 見本は #369 でコードを変える前に `UPDATE_FIXTURES=1 npx vitest run tests/ui/answered-views.test.ts` で作った。振り返り待ちの
// 見え方を足しても答えのある取引の見え方が変わらないことの見本なので、作り直すのは答えのある取引の見え方を意図して変えたときだけ。
// 日時の文字は端末の時間帯で変わるので、見本では <date>・<dt> に置き換える
import { h, type VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import type {
  InstrumentBody,
  InstrumentRecord,
  SettingsBody,
  StoredTrade,
  TradeRecord,
  TradeSnapshot,
} from '../../core/record';
import { Verdict } from '../../ui/src/components/Verdict';
import { CSV_COLUMNS, csvDateTime, exportCsv } from '../../ui/src/lib/export-csv';
import { EXPORT_FORMAT } from '../../ui/src/lib/export-data';
import { compactRowModel } from '../../ui/src/lib/home-view';
import { DEFAULT_INSTRUMENT, summarize } from '../../ui/src/lib/record-form';
import { monthGroups } from '../../ui/src/lib/trade-list';
import { tapAnswers, timeframeNote, tradeRow } from '../../ui/src/lib/trade-view';
import { closedInfoTip } from './helpers/info-tip';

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
const FIXTURE = new URL('../fixtures/records/answered-views.json', import.meta.url);
const load = <T>(name: string): T =>
  JSON.parse(fs.readFileSync(new URL(`../fixtures/records/${name}`, import.meta.url), 'utf8')) as T;

interface FixtureItem {
  readonly name?: string;
  readonly scene?: string;
  readonly index?: number;
  readonly instrument: InstrumentBody;
  readonly settings: SettingsBody;
  readonly record: TradeRecord;
  readonly snapshot?: TradeSnapshot;
}

/** 架空の「今」（2026-12-19 12:00 JST）。ホームの詰めた行の年の書き分けだけに使う */
const NOW = Date.UTC(2026, 11, 19, 3, 0);

function asStored(item: FixtureItem, k: number): { trade: StoredTrade; inst: InstrumentRecord } {
  const id = `i-${k}`;
  const body = item.instrument;
  const inst: InstrumentRecord = {
    id,
    name: body.name,
    underlyingKind: body.underlyingKind ?? DEFAULT_INSTRUMENT.underlyingKind,
    productForm: body.productForm ?? DEFAULT_INSTRUMENT.productForm,
    priceCurrency: body.priceCurrency ?? DEFAULT_INSTRUMENT.priceCurrency,
    multiplier: body.multiplier ?? DEFAULT_INSTRUMENT.multiplier,
    quantityStep: body.quantityStep ?? DEFAULT_INSTRUMENT.quantityStep,
    createdAt: 1,
    updatedAt: 1,
  };
  const snapshot: TradeSnapshot = item.snapshot ?? {
    instrument: {
      multiplier: inst.multiplier,
      quantityStep: inst.quantityStep,
      priceCurrency: inst.priceCurrency,
      underlyingKind: inst.underlyingKind,
      productForm: inst.productForm,
    },
    capitalYen: item.settings.capitalYen,
    riskTolerancePct: item.settings.riskTolerancePct,
  };
  return {
    trade: {
      id: `t-${String(k).padStart(3, '0')}`,
      schemaVersion: item.record.legs === undefined ? 1 : 2,
      createdAt: 1_000 + k,
      updatedAt: 1_000 + k,
      snapshot,
      record: { ...item.record, instrumentId: id },
    },
    inst,
  };
}

const items: FixtureItem[] = [
  ...load<FixtureItem[]>('design-table.json'),
  ...load<{ trades: FixtureItem[] }>('full-record.json').trades,
];
const built = items.map((it, k) => ({
  name: it.name ?? `${it.scene}-${it.index}`,
  ...asStored(it, k),
}));
const instruments = built.map((b) => b.inst);
const trades = built.map((b) => b.trade);

// ── 部品の木を関数で展開して文字にする（option-direction.test.tsx と同じ道具） ──
function textOf(v: unknown): string {
  if (v === null || v === undefined || typeof v === 'boolean') return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map(textOf).join('');
  const vn = v as VNode<Record<string, unknown>>;
  const tip = closedInfoTip(vn);
  if (tip) return textOf(tip);
  if (typeof vn.type === 'function') return textOf((vn.type as (p: unknown) => unknown)(vn.props));
  return textOf(vn.props?.children);
}

/** 日時の文字（端末の時間帯で変わる）を置き換える */
function masked(s: string, t: StoredTrade, dateText: string): string {
  let out = s.replaceAll(dateText, '<date>');
  for (const ms of [t.record.exit.time, t.record.entries[0]?.time]) {
    const dt = csvDateTime(ms);
    if (dt !== '') out = out.replaceAll(dt, '<dt>');
  }
  return out;
}

function current() {
  const rows = trades.map((t) => tradeRow(t, instruments));
  const csv = exportCsv({
    format: EXPORT_FORMAT,
    version: 1,
    exportedAt: NOW,
    settings: {},
    emotionTagSettings: { hidden: [] },
    accounts: [],
    instruments,
    trades,
  });
  const csvLines = csv.split('\r\n');
  const byId = new Map(
    csvLines.slice(1).flatMap((l) => {
      const id = l.split(',').at(-1);
      return id ? [[id, l] as const] : [];
    }),
  );
  return {
    csvHeader: csvLines[0],
    rows: built.map((b, k) => {
      const row = rows[k];
      if (row === undefined) throw new Error(b.name);
      const compact = compactRowModel(row, NOW);
      const s = summarize(b.trade);
      const verdict = textOf(
        h(Verdict, {
          summary: s,
          side: b.trade.record.side,
          titleId: 'detail-verdict-title',
          rulerFirst: true,
          taps: { items: tapAnswers(b.trade, s.judgment), note: timeframeNote(b.trade) },
        }),
      );
      const date = row.dateText;
      return {
        name: b.name,
        label: masked(row.label, b.trade, date),
        badge: row.badge.label,
        tier: row.badge.tier,
        rText: row.rText,
        riskText: row.riskText,
        sideText: row.sideText,
        legsText: row.legsText ?? null,
        compactSub: masked(compact.sub, b.trade, compact.date),
        compactRisk: compact.riskText,
        csv: masked(byId.get(b.trade.id) ?? '', b.trade, date),
        verdict,
      };
    }),
    months: {
      done: monthGroups(rows, true).map((g) => g.summary),
      more: monthGroups(rows, false).map((g) => g.summary),
    },
  };
}

describe('KEEP-1・KEEP-3: 答えのある取引の見え方は #369 の前と同じ', () => {
  it('一覧の行・ホームの詰めた行・月の見出し・CSV の行と見出し・判定のカードの文字が見本と同じ', () => {
    const got = current();
    const json = `${JSON.stringify(got, null, 2)}\n`;
    if (node.env.UPDATE_FIXTURES === '1') fs.writeFileSync(FIXTURE, json);
    const want = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    expect(got).toEqual(want);
    expect(got.csvHeader).toBe(CSV_COLUMNS.join(',').replace(/^/, '\uFEFF'));
  });
});
