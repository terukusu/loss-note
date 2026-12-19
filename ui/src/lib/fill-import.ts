// 約定の履歴から一括で取り込む取引を組む純関数（#364・設計書 7.5・C107）。DOM・通信・今の時刻に触れない。
// 読めた画像の行 → 時間帯を当てる → 重なりを除く（core/fill-match.ts の dedupeFills）→ 組めない行を理由へ → 銘柄を当てて
// 鍵を決める（記録する画面と同じ listedInstrumentOf の当て方）→ 新規と決済を突き合わせる（matchFills）→ 取引ごとに
// 一覧に無い銘柄・取引の欄の誤り・記録済みを除く → 取り込む候補（振り返り待ちの作成の本文）。
// - 本文: 出どころ「明細」・振り返り待ち（答えの欄を持たない。C104）・損益と手数料は行の通貨が口座に合うときだけ
//   （記録する画面の fillFromRow と同じ pnlFillOf）・口座は 2 つ以上のときだけ（readDraft と同じ）
// - 記録済み: 銘柄・向き・エントリー（時刻（分）・価格・数量）の並び・決済（時刻（分）・価格）がすべて同じ保存済みの取引
import { dedupeFills, type Fill, type MatchedTrade, matchFills } from '../../../core/fill-match';
import { guessInstrument, yearMonthOf } from '../../../core/instrument-guess';
import { factPnlYen } from '../../../core/pending-facts';
import {
  type AccountRecord,
  accountCurrencyOf,
  type InstrumentRecord,
  type PendingTradeRecord,
  type StoredTrade,
} from '../../../core/record';
import type { Side } from '../../../core/trade';
import { toLocalInput } from './datetime';
import type { FillRow } from './fill-read';
import { nameKey } from './instrument-name';
import { type DraftField, MAX_ABS, snapshotOf } from './record-form';
import { pnlFillOf } from './statement-account';
import { type TzId, wallToEpoch } from './statement-tz';

/** 1 回に選べる枚数（利用者ごとの 1 日の読み取りの回数の既定と同じ） */
export const FILL_IMPORT_MAX = 30;

/** 読めた 1 枚の行（並びは選んだ画像の順 = 配列の順） */
export interface FillImageRead {
  readonly rows: readonly FillRow[];
}

/** 取り込まない理由（画面の並びの順） */
export const SKIP_KINDS = [
  'held',
  'orphanClose',
  'unreadableAction',
  'unplaceable',
  'option',
  'roundTrip',
  'unlisted',
  'recorded',
  'invalid',
] as const;
export type SkipKind = (typeof SKIP_KINDS)[number];

export interface SkipItem {
  readonly kind: SkipKind;
  readonly count: number;
  /** 一覧に無い銘柄の名前（unlisted。出た順・重ねない） */
  readonly names?: readonly string[];
  /** 誤りのある欄（invalid。欄の並びの順） */
  readonly fields?: readonly DraftField[];
}

export interface CandidateView {
  readonly name: string;
  readonly side: Side;
  readonly entries: readonly {
    readonly price: number;
    readonly quantity: number;
    readonly time: number;
  }[];
  readonly exit: { readonly price: number; readonly time: number };
  readonly quantity: number;
  /** 損益（口座の通貨。明細の損益 → 事実から計算した損益 → null） */
  readonly pnl: number | null;
  readonly currency: string;
  readonly entryCount: number;
}

export interface ImportCandidate {
  /** 決済の行から作る決まった鍵（時間帯を替えても同じ） */
  readonly id: string;
  readonly instrumentId: string;
  readonly body: PendingTradeRecord;
  readonly view: CandidateView;
}

export interface ImportModel {
  /** 決済の古い順 */
  readonly candidates: readonly ImportCandidate[];
  readonly skipped: readonly SkipItem[];
  /** 時間帯の読めない時刻の行がある（時間帯の選択を出す） */
  readonly needsZone: boolean;
  /** 組んだ取引（記録済みを含む）の決済の時刻の範囲（記録済みを読む範囲。無ければ null） */
  readonly exitSpan: { readonly min: number; readonly max: number } | null;
}

export interface BuildInput {
  readonly images: readonly FillImageRead[];
  readonly zone: TzId;
  readonly instruments: readonly InstrumentRecord[];
  readonly accounts: readonly AccountRecord[];
  readonly accountId: string;
  readonly saved: readonly Pick<StoredTrade, 'record'>[];
}

const MINUTE = 60_000;
const minuteOf = (ms: number) => Math.floor(ms / MINUTE);

/** 行の時刻（epoch ms）。時間帯が読めなければ選んだ時間帯で読む。夏時間の切り替えで無い・暦に無い時刻は null */
export function rowEpoch(row: FillRow, zone: TzId): number | null {
  const t = row.time;
  if (t === null) return null;
  if (t.epochMs !== null) return t.epochMs;
  const r = wallToEpoch(t.written, zone);
  return r.kind === 'ok' ? r.ms : null;
}

/** 重なりの鍵（銘柄の名前の同一視・形・新規 / 決済・向き・時刻（分）・価格・数量） */
function overlapKey(row: FillRow, ms: number | null): string {
  return JSON.stringify([
    row.form,
    row.symbol === null ? null : nameKey(row.symbol),
    row.action,
    row.side,
    ms === null ? (row.time?.written ?? null) : minuteOf(ms),
    row.price,
    row.quantity,
  ]);
}

/** 保存済みの取引の記録済みの鍵（銘柄・限月・向き・エントリーの列・決済。エントリーに時刻の無い取引は当てない = null） */
export function recordedKeyOf(record: {
  readonly instrumentId: string;
  readonly contractMonth?: string;
  readonly side: Side;
  readonly entries: readonly {
    readonly time?: number;
    readonly price: number;
    readonly quantity: number;
  }[];
  readonly exit: { readonly time: number; readonly price: number };
}): string | null {
  if (record.entries.some((e) => e.time === undefined)) return null;
  const entries = record.entries
    .map((e) => [minuteOf(e.time as number), e.price, e.quantity] as const)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return JSON.stringify([
    record.instrumentId,
    record.contractMonth ?? null,
    record.side,
    entries,
    minuteOf(record.exit.time),
    record.exit.price,
  ]);
}

/** 記録済みを読む決済の時刻の範囲（最小 −1 日 〜 最大 +1 日。API の 367 日の上限に合わせて 366 日ずつに分ける） */
export function savedRangesOf(span: {
  readonly min: number;
  readonly max: number;
}): { readonly exitFrom: number; readonly exitTo: number }[] {
  const DAY = 86_400_000;
  const from = Math.max(0, span.min - DAY);
  const to = span.max + DAY + 1;
  const out: { exitFrom: number; exitTo: number }[] = [];
  for (let a = from; a < to; a += 366 * DAY)
    out.push({ exitFrom: a, exitTo: Math.min(to, a + 366 * DAY) });
  return out;
}

/** 保存済みの取引の記録済みの鍵ごとの件数 */
export function recordedCounts(saved: readonly Pick<StoredTrade, 'record'>[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of saved) {
    const k = recordedKeyOf(t.record as Parameters<typeof recordedKeyOf>[0]);
    if (k !== null) out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

interface Placed {
  readonly row: FillRow;
  readonly image: number;
  readonly index: number;
  readonly ms: number;
  readonly instrument: InstrumentRecord | undefined;
  readonly contractMonth?: string;
}

/** 誤りを確かめる欄（取引の欄の検査。LC と 2 つのタップを除く。並びは画面の順） */
const CHECK_FIELDS: readonly DraftField[] = ['entryPrice', 'exitPrice', 'pnlYen', 'feeYen'];

export function buildImport(input: BuildInput): ImportModel {
  const { zone, instruments, accounts, accountId } = input;
  // 時刻を当て、重なりを除く
  const timed = input.images.map((img) =>
    img.rows.map((row) => ({ row, ms: rowEpoch(row, zone) })),
  );
  // 時間帯の選択は組む行（ふつうの約定・新規 / 決済・銘柄・向き・数量が読めた行）の時刻が読めないときだけ出す
  const needsZone = input.images.some((img) =>
    img.rows.some(
      (r) =>
        r.time !== null &&
        r.time.epochMs === null &&
        r.form === 'fill' &&
        r.action !== null &&
        r.symbol !== null &&
        r.side !== null &&
        r.quantity !== null,
    ),
  );
  const rows = dedupeFills(timed, (x) => overlapKey(x.row, x.ms));

  const counts: Record<SkipKind, number> = {
    held: 0,
    orphanClose: 0,
    unreadableAction: 0,
    unplaceable: 0,
    option: 0,
    roundTrip: 0,
    unlisted: 0,
    recorded: 0,
    invalid: 0,
  };
  const unlistedNames: string[] = [];
  const invalidFields = new Set<DraftField>();

  const placed: Placed[] = [];
  for (const { row: x, image, index } of rows) {
    const row = x.row;
    if (row.form === 'option') counts.option++;
    else if (row.form === 'roundTrip') counts.roundTrip++;
    else if (row.action === null) counts.unreadableAction++;
    else if (row.symbol === null || row.side === null || row.quantity === null || x.ms === null)
      counts.unplaceable++;
    else {
      // 銘柄の当て方は記録する画面と同じ（同じ名前か、末尾の限月を外した名前。限月の年は約定の月から）
      const g = guessInstrument(row.symbol, instruments, yearMonthOf(toLocalInput(x.ms)));
      const instrument = g?.kind === 'exact' || g?.kind === 'month' ? g.instrument : undefined;
      placed.push({
        row,
        image,
        index,
        ms: x.ms,
        instrument,
        ...(g?.kind === 'month' ? { contractMonth: g.contractMonth } : {}),
      });
    }
  }

  const fills: Fill[] = placed.map((p, ref) => ({
    ref,
    // 銘柄（一覧の ID か名前の同一視）と限月ごとの列（限月を外して当てた行は限月で分ける = ロールの新規と決済を組まない）
    key: p.instrument
      ? `id:${p.instrument.id}|${p.contractMonth ?? ''}`
      : `name:${nameKey(p.row.symbol ?? '')}`,
    action: p.row.action as 'open' | 'close',
    side: p.row.side as Side,
    minute: minuteOf(p.ms),
    price: p.row.price,
    quantity: p.row.quantity as number,
    fee: p.row.feesTotal,
    pnl: p.row.pnl,
    orderType: p.row.orderType,
    order: [p.image, p.index],
  }));
  const match = matchFills(fills);
  counts.held = match.held.length;
  counts.orphanClose = match.orphans.length;

  // 記録済みは鍵ごとの件数で持つ（多重集合。同じ鍵の取引が 2 件あって保存済みが 1 件なら、1 件だけ記録済み）
  const recorded = recordedCounts(input.saved);

  const candidates: ImportCandidate[] = [];
  let min: number | null = null;
  let max: number | null = null;
  for (const t of match.trades) {
    const close = placed[t.close] as Placed;
    if (close.instrument === undefined) {
      counts.unlisted++;
      const name = close.row.symbol ?? '';
      if (!unlistedNames.includes(name)) unlistedNames.push(name);
      continue;
    }
    min = min === null ? close.ms : Math.min(min, close.ms);
    max = max === null ? close.ms : Math.max(max, close.ms);
    const built = bodyOf(t, close, placed, { instruments, accounts, accountId });
    if (built.errors.length > 0) {
      counts.invalid++;
      for (const f of built.errors) invalidFields.add(f);
      continue;
    }
    const body = built.body as PendingTradeRecord;
    const key = recordedKeyOf(body as Parameters<typeof recordedKeyOf>[0]);
    const left = key === null ? 0 : (recorded.get(key) ?? 0);
    if (key !== null && left > 0) {
      recorded.set(key, left - 1);
      counts.recorded++;
      continue;
    }
    candidates.push({
      id: `fill-${close.image}-${close.index}`,
      instrumentId: close.instrument.id,
      body,
      view: built.view as CandidateView,
    });
  }
  candidates.sort((a, b) => a.body.exit.time - b.body.exit.time);

  const skipped: SkipItem[] = [];
  for (const kind of SKIP_KINDS) {
    const count = counts[kind];
    if (count === 0) continue;
    if (kind === 'unlisted') skipped.push({ kind, count, names: unlistedNames });
    else if (kind === 'invalid')
      skipped.push({ kind, count, fields: CHECK_FIELDS.filter((f) => invalidFields.has(f)) });
    else skipped.push({ kind, count });
  }
  return {
    candidates,
    skipped,
    needsZone,
    exitSpan: min === null || max === null ? null : { min, max },
  };
}

/**
 * 取引 1 件の本文と見え方。欄の検査は記録する画面の readDraft と同じ規則（価格 > 0・|x| ≤ 1e12・手数料 ≥ 0。数量・時刻は
 * 組めない行で除いてある）。誤りがあれば errors（欄）だけ
 */
function bodyOf(
  t: MatchedTrade,
  close: Placed,
  placed: readonly Placed[],
  ctx: {
    readonly instruments: readonly InstrumentRecord[];
    readonly accounts: readonly AccountRecord[];
    readonly accountId: string;
  },
): {
  readonly errors: DraftField[];
  readonly body?: PendingTradeRecord;
  readonly view?: CandidateView;
} {
  const instrument = close.instrument as InstrumentRecord;
  const errors: DraftField[] = [];
  const entries = t.entries.map((e) => {
    const p = placed[e.ref] as Placed;
    return { price: p.row.price, quantity: e.quantity, time: p.ms };
  });
  if (entries.some((e) => !validPrice(e.price))) errors.push('entryPrice');
  const exitPrice = close.row.price;
  if (!validPrice(exitPrice)) errors.push('exitPrice');
  const snapshot = snapshotOf(
    { instruments: ctx.instruments, accounts: ctx.accounts },
    instrument,
    ctx.accountId,
  );
  const accountCurrency = accountCurrencyOf(snapshot);
  const money = pnlFillOf(
    close.row.pnlCurrency,
    accountCurrency,
    '',
    instrument.priceCurrency,
  ).fills;
  const pnl = money ? close.row.pnl : null;
  const fee = money ? t.fee : null;
  if (pnl !== null && Math.abs(pnl) > MAX_ABS) errors.push('pnlYen');
  if (fee !== null && (fee < 0 || fee > MAX_ABS)) errors.push('feeYen');
  if (errors.length > 0) return { errors };
  const stop = close.row.orderType === 'stop';
  const body: PendingTradeRecord = {
    status: 'closed',
    source: 'statement',
    pendingReview: true,
    instrumentId: instrument.id,
    ...(ctx.accounts.length >= 2 ? { accountId: ctx.accountId } : {}),
    side: t.side,
    ...(close.contractMonth === undefined ? {} : { contractMonth: close.contractMonth }),
    lcBasis: 'chart',
    stopOrderPlaced: stop ? 'placed' : 'unanswered',
    entries: entries.map((e) => ({
      price: e.price as number,
      quantity: e.quantity,
      time: e.time,
    })) as [
      { price: number; quantity: number; time: number },
      ...{ price: number; quantity: number; time: number }[],
    ],
    exit: {
      time: close.ms,
      price: exitPrice as number,
      orderType: close.row.orderType,
      reason: stop ? 'lc' : 'other',
      gapSlip: 'unanswered',
    },
    ...(pnl === null ? {} : { statementPnlYen: pnl }),
    fees: fee === null ? [] : [{ amountYen: fee }],
  };
  const shown = pnl ?? factPnlYen({ record: body, snapshot }) ?? null;
  return {
    errors,
    body,
    view: {
      name: instrument.name,
      side: t.side,
      // 先物の取引の本文は価格を必ず持つ（足を持つ振り返り待ちだけが省ける。#377）
      entries: body.entries.map((e) => ({
        price: e.price as number,
        quantity: e.quantity,
        time: e.time as number,
      })),
      exit: { price: exitPrice as number, time: body.exit.time },
      quantity: t.quantity,
      pnl: shown,
      currency: accountCurrency,
      entryCount: body.entries.length,
    },
  };
}

const validPrice = (p: number | null): boolean => p !== null && p > 0 && p <= MAX_ABS;
