// 約定の履歴から一括で取り込む取引を組む純関数（#364・設計書 7.5・C107）。DOM・通信・今の時刻に触れない。
// 読めた画像の行 → 時間帯を当てる → 重なりを除く（core/fill-match.ts の dedupeFills）→ 組めない行を理由へ → 銘柄を当てて
// 鍵を決める（記録する画面と同じ listedInstrumentOf の当て方）→ 新規と決済を突き合わせる（matchFills）→ 取引ごとに
// 一覧に無い銘柄・取引の欄の誤り・記録済みを除く → 取り込む候補（振り返り待ちの作成の本文）。
// - 本文: 出どころ「明細」・振り返り待ち（答えの欄を持たない。C104）・損益と手数料は行の通貨が口座に合うときだけ
//   （記録する画面の fillFromRow と同じ pnlFillOf）・口座は 2 つ以上のときだけ（readDraft と同じ）
// - 記録済み: 銘柄・向き・エントリー（時刻（分）・価格・数量）の並び・決済（時刻（分）・価格）がすべて同じ保存済みの取引
// - オプションの約定の行（form = option）は fill-import-option.ts がポジションに組み、先物の取引と同じ一覧に並べる（#377・C109）。
//   記録済みの鍵は足を持つ取引だけ別の形（optionRecordedKeyOf）で、先物の鍵と混ざらない
// - 約定の履歴の CSV の行（row.csv。#392）: 重なりの鍵は形の知っている列すべて（rowKey）。新規の行は取引日、決済の行は指す建玉
//   （新規建日・新規建単価・新規建手数料）を matchFills に渡し、建玉の指定で当てる（C107 の FIFO の例外）。約定番号・約定日時・
//   銘柄・取引・約定価格が同じ先物の決済の行（建玉ごとに分かれた行）は 1 件の取引にまとめる（R7。エントリーは新規の行ごとに
//   合わせて新規の時刻の順・数量 = 和・明細の損益 = 決済損益の和・手数料 = 取引の手数料の和。1 つでも値なしなら入れない）。
//   オプションの CSV の行（form = option）も同じく建玉の指定で足に組む（fill-import-option.ts。足 1 本 = 当てた 1 組）
// - 決済済み取引の PDF の行（row.deal。#391）: 新規と決済の突き合わせに入れず、1 行を 1 件の取引（エントリー 1 つ・決済 1 つ）に
//   する。同じ回の行の中で取引番号が同じ行は 1 件（組める行を優先し、その中で先に出た行）。銘柄・向き・数量・2 つの時刻のどれかが読めなければ組めない行、
//   本文と検査は先物の取引と同じ（tradeBody。決済の時刻（分）がエントリーの時刻（分）より前なら決済の時刻の誤り）
// - 一覧に無い名前（#390・C111）: 記録する画面と同じ当て方（guessInstrument）が「足す」なら、仮の銘柄（fill-import-additions.ts の
//   pendingInstrumentOf。ID = 「new:」+ 名前の同一視）を当てる銘柄の並び（known）に足して組む。後の行は今と同じ当て方でその仮の
//   銘柄に当たる（同じ名前・限月を外した名前 = 限月ごとの列）ので、保存の直前に本当の銘柄を足してから組み直しても、候補の ID・
//   本文（銘柄の ID を除く）・理由の件数が同じ。当てない名前・足せない名前（API の名前の検査に通らない）は今と同じ「銘柄が一覧に無い」。
//   足す銘柄は ImportModel.additions（使う候補のある銘柄だけ・出た順）
// - 株の約定履歴の CSV の行（row.stock。#393・C117）: 先物の道に入れず、行の分岐の先頭で分けて fill-import-stock.ts の列と並びで
//   matchFills に渡す（現引 = 移す）。本文は日付だけ（エントリー day・決済 dateOnly = 決済の日の日本時間の終わり。C115）。銘柄は
//   一覧の同じ名前だけで当て（限月・別名の当て方を使わない = 株の名前の末尾の数字を限月と読まない）、無ければ株の既定の仮の銘柄
//   （stockCreate）。記録済みは日の粒度の鍵（recordedKeyOf）で、保存済みの側は分の鍵と日の鍵の両方を数える（recordedKeysOf。
//   時刻を入れた後の保存済みにも当たる）
import { dayEndOf, entryAfterExit, hasDateOnly, jstDayOf } from '../../../core/date-only';
import { dedupeFills, type Fill, type MatchedTrade, matchFills } from '../../../core/fill-match';
import {
  guessInstrument,
  listedFutureOf,
  listedSpelling,
  yearMonthOf,
} from '../../../core/instrument-guess';
import { factPnlYen } from '../../../core/pending-facts';
import {
  type AccountRecord,
  accountCurrencyOf,
  type InstrumentRecord,
  type PendingTradeRecord,
  type StoredTrade,
} from '../../../core/record';
import type { Leg, Side } from '../../../core/trade';
import { toLocalInput } from './datetime';
import {
  type AdditionCreate,
  type AdditionValue,
  addableName,
  type InstrumentAddition,
  pendingIdOf,
  pendingInstrumentOf,
} from './fill-import-additions';
import {
  buildOptionImport,
  csvLotOf,
  type OptionRowIn,
  optionRecordedKeyOf,
  type PositionCandidate,
  type PositionEdit,
} from './fill-import-option';
import { type StockRowIn, stockCreate, stockFactsOf, stockFillsOf } from './fill-import-stock';
import type { FillOrderType, FillRow } from './fill-read';
import { nameKey } from './instrument-name';
import { type DraftField, MAX_ABS, snapshotOf } from './record-form';
import { pnlFillOf } from './statement-account';
import { type TzId, wallToEpoch } from './statement-tz';

/** 1 回に選べるファイルの数 */
export const FILL_IMPORT_MAX = 30;

/** 読めた 1 ファイルの行（並びは選んだ順 = 配列の順。名前は画像の読み取りのころのまま） */
export interface FillImageRead {
  readonly rows: readonly FillRow[];
}

/**
 * 取り込まない理由（画面の並びの順）。option* はオプションの約定（#377）: 保有中・足が欠けているかもしれない・足が 11 本以上の
 * ポジション（件）と、限月・P / C・行使価格の読めないオプションの行（行）
 */
export const SKIP_KINDS = [
  'held',
  'orphanClose',
  'unreadableAction',
  'unplaceable',
  'optionUnreadable',
  'roundTrip',
  'optionHeld',
  'optionGap',
  'optionTooMany',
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
  /** エントリー（日付だけのエントリーは time の代わりに day = 日本時間の日付。#393） */
  readonly entries: readonly {
    readonly price: number;
    readonly quantity: number;
    readonly time?: number;
    readonly day?: string;
  }[];
  /** 決済（日付だけの決済は dateOnly・time = 決済の日の日本時間の終わり。#393） */
  readonly exit: { readonly price: number; readonly time: number; readonly dateOnly?: true };
  readonly quantity: number;
  /** 損益（口座の通貨。明細の損益 → 事実から計算した損益 → null） */
  readonly pnl: number | null;
  readonly currency: string;
  readonly entryCount: number;
}

export interface ImportCandidate {
  readonly kind: 'trade';
  /** 決済の行から作る決まった鍵（時間帯を替えても同じ） */
  readonly id: string;
  readonly instrumentId: string;
  readonly body: PendingTradeRecord;
  readonly view: CandidateView;
  /** 決済済み取引の PDF の差損益を読めなかった（明細の損益を入れていない。#391） */
  readonly pnlUnread?: true;
}

/** 取り込む候補: 先物などの取引（#364）かオプションのポジション（#377） */
export type AnyCandidate = ImportCandidate | PositionCandidate;

export interface ImportModel {
  /** 取引（足を持たない。#364）。決済の古い順 */
  readonly candidates: readonly ImportCandidate[];
  /** オプションのポジション（#377）。決済の古い順（分けたポジションは元のすぐ後） */
  readonly positions: readonly PositionCandidate[];
  readonly skipped: readonly SkipItem[];
  /** 時間帯の読めない時刻の行がある（時間帯の選択を出す） */
  readonly needsZone: boolean;
  /** 組んだ取引（記録済みを含む）の決済の時刻の範囲（記録済みを読む範囲。無ければ null） */
  readonly exitSpan: { readonly min: number; readonly max: number } | null;
  /** 一覧に無い名前から足す銘柄（使う候補のある銘柄だけ・出た順。#390） */
  readonly additions: readonly InstrumentAddition[];
}

/** 取り込む口座の通貨（記録する画面と同じ snapshotOf の決め方。足すオプションの銘柄の価格の通貨の既定。#390） */
export function importAccountCurrency(
  accounts: readonly AccountRecord[],
  accountId: string,
): string {
  return accountCurrencyOf(snapshotOf({ instruments: [], accounts }, undefined, accountId));
}

/** 乗数を待っている候補か（足すオプションの銘柄の乗数が空。取り込む数に入れず、押せない。#390 の R4） */
export const isAwaiting = (c: AnyCandidate): boolean =>
  c.kind === 'position' && c.awaiting === 'multiplier';

/** 取り込む候補（一覧の並びのうち、取り込まないにしていない・乗数を待っていない候補。画面の件数と保存が共有する） */
export function selectedCandidates(
  model: Pick<ImportModel, 'candidates' | 'positions'> | null,
  excluded: ReadonlySet<string>,
): AnyCandidate[] {
  return importList(model).filter((c) => !excluded.has(c.id) && !isAwaiting(c));
}

/**
 * 確認の画面の一覧の並び: 取引とポジションを決済の古い順に 1 つに（分けたポジションは元のすぐ後 = 元の決済の時点と枝の順。
 * 同じ時刻なら取引が先）
 */
export function importList(
  model: Pick<ImportModel, 'candidates' | 'positions'> | null,
): AnyCandidate[] {
  if (model === null) return [];
  const keyOf = (c: AnyCandidate): readonly [number, number] =>
    c.kind === 'position' ? c.sort : [c.body.exit.time, -1];
  return [...model.candidates, ...model.positions]
    .map((c, i) => ({ c, i, k: keyOf(c) }))
    .sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.i - b.i)
    .map((x) => x.c);
}

export interface BuildInput {
  readonly images: readonly FillImageRead[];
  readonly zone: TzId;
  readonly instruments: readonly InstrumentRecord[];
  readonly accounts: readonly AccountRecord[];
  readonly accountId: string;
  readonly saved: readonly Pick<StoredTrade, 'record'>[];
  /** オプションのポジションのまとめ方を直す操作（#377 の R7。無ければ組んだまま） */
  readonly edits?: readonly PositionEdit[];
  /** 足す銘柄に入れた乗数・価格の通貨（仮の銘柄の ID → 値。無い鍵は空と同じ。#390） */
  readonly additionValues?: Readonly<Record<string, AdditionValue>>;
}

const MINUTE = 60_000;
const minuteOf = (ms: number) => Math.floor(ms / MINUTE);

/** 行の時刻（epoch ms）。時間帯が読めなければ選んだ時間帯で読む。夏時間の切り替えで無い・暦に無い時刻は null */
export function rowEpoch(row: FillRow, zone: TzId): number | null {
  return timeEpoch(row.time, zone);
}

function timeEpoch(t: FillRow['time'], zone: TzId): number | null {
  if (t === null) return null;
  if (t.epochMs !== null) return t.epochMs;
  const r = wallToEpoch(t.written, zone);
  return r.kind === 'ok' ? r.ms : null;
}

/**
 * 重なりの鍵（銘柄の名前の同一視・形・新規 / 決済・向き・時刻（分）・価格・数量と、オプションの行は原資産・限月・P / C・行使価格。
 * 入れないと同じ時刻・価格・数量の別の行使価格の行が重なりとして消える）
 */
function overlapKey(row: FillRow, ms: number | null): string {
  // CSV の行は形の知っている列がすべて同じ行だけを重なりとみなす（#392 の R9）
  if (row.csv !== undefined) return `csv:${row.csv.rowKey}`;
  const o = row.option;
  return JSON.stringify([
    o === undefined
      ? null
      : [o.underlying === null ? null : nameKey(o.underlying), o.expiry, o.putCall, o.strike],
    row.form,
    row.symbol === null ? null : nameKey(row.symbol),
    row.action,
    row.side,
    ms === null ? (row.time?.written ?? null) : minuteOf(ms),
    row.price,
    row.quantity,
  ]);
}

/** 記録済みの鍵を作る記録の形 */
type KeyRecord = {
  readonly instrumentId: string;
  readonly contractMonth?: string;
  readonly side?: Side;
  readonly entries: readonly {
    readonly time?: number;
    readonly day?: string;
    readonly price?: number;
    readonly quantity: number;
  }[];
  readonly exit: { readonly time: number; readonly price?: number; readonly dateOnly?: true };
  readonly legs?: readonly Leg[];
};

/**
 * 保存済みの取引の記録済みの鍵（銘柄・限月・向き・エントリーの列・決済。エントリーに時刻の無い取引は当てない = null）。
 * 足を持つ取引は足の集合の鍵（fill-import-option.ts の optionRecordedKeyOf。先物の鍵とは形が違う。#377）。
 * 日付だけの欄を持つ取引（#393・R8）は日の粒度の鍵（dayRecordedKeyOf）
 */
export function recordedKeyOf(record: KeyRecord): string | null {
  if (record.legs !== undefined) return optionRecordedKeyOf(record);
  if (hasDateOnly(record)) return dayRecordedKeyOf(record);
  return minuteRecordedKeyOf(record);
}

/**
 * 日の粒度の記録済みの鍵（#393・R8）: 銘柄・限月・向き・エントリーの (日付, 価格, 数量) の並び・決済の (日付, 価格)。日付は日付だけの
 * 欄なら保存した日付、時刻の欄なら日本時間の日付。エントリーに時刻も日付も無ければ null。分の鍵と混ざらない頭「day:」
 */
function dayRecordedKeyOf(record: KeyRecord): string | null {
  if (record.entries.some((e) => e.day === undefined && e.time === undefined)) return null;
  const entries = record.entries
    .map((e) => [e.day ?? jstDayOf(e.time as number), e.price ?? Number.NaN, e.quantity] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) || a[1] - b[1] || a[2] - b[2]);
  return `day:${JSON.stringify([
    record.instrumentId,
    record.contractMonth ?? null,
    record.side,
    entries,
    jstDayOf(record.exit.time),
    record.exit.price,
  ])}`;
}

/**
 * 保存済みの取引の記録済みの鍵の全部（#393・R8）: 足を持つ取引は足の集合の鍵だけ、ほかは分の鍵（エントリーがすべて時刻のとき）と
 * 日の粒度の鍵（エントリーに時刻か日付があるとき）。時刻を入れた後の保存済みの取引にも、日付だけの候補が当たる
 */
export function recordedKeysOf(record: KeyRecord): string[] {
  if (record.legs !== undefined) {
    const k = optionRecordedKeyOf(record);
    return k === null ? [] : [k];
  }
  const out: string[] = [];
  const minute = minuteRecordedKeyOf(record);
  if (minute !== null) out.push(minute);
  const day = dayRecordedKeyOf(record);
  if (day !== null) out.push(day);
  return out;
}

/** 分の粒度の記録済みの鍵（エントリーに時刻の無い取引は null） */
function minuteRecordedKeyOf(record: KeyRecord): string | null {
  if (record.entries.some((e) => e.time === undefined)) return null;
  const entries = record.entries
    .map((e) => [minuteOf(e.time as number), e.price ?? Number.NaN, e.quantity] as const)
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
    for (const k of recordedKeysOf(t.record as KeyRecord)) out.set(k, (out.get(k) ?? 0) + 1);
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

/** オプションの行の足の欄（限月・P / C・行使価格）が読めたか（足に組める行。時間帯の選択を出すか） */
const optionLegReadable = (r: FillRow): boolean =>
  r.option !== undefined &&
  r.option.expiry !== null &&
  r.option.putCall !== null &&
  r.option.strike !== null;

/** 誤りを確かめる欄（取引の欄の検査。LC と 2 つのタップを除く。並びは画面の順。足 = オプションのポジション） */
const CHECK_FIELDS: readonly DraftField[] = [
  'legs',
  'entryPrice',
  'exitPrice',
  'exitTime',
  'pnlYen',
  'feeYen',
];

export function buildImport(input: BuildInput): ImportModel {
  const { zone, instruments, accounts, accountId } = input;
  // 決済済み取引の PDF の行（#391）を分ける（同じ取引番号の行は 1 件。組める行（銘柄・向き・数量・2 つの時刻が読めた行）が
  // あればその最初の行、無ければ最初の行。R6）
  const dealGroups = new Map<string, { row: FillRow; image: number; index: number }[]>();
  input.images.forEach((img, image) => {
    img.rows.forEach((row, index) => {
      if (row.deal === undefined) return;
      const g = dealGroups.get(row.deal.id);
      if (g) g.push({ row, image, index });
      else dealGroups.set(row.deal.id, [{ row, image, index }]);
    });
  });
  const dealPlaceable = (row: FillRow) =>
    row.symbol !== null &&
    row.side !== null &&
    row.quantity !== null &&
    timeEpoch(row.time, zone) !== null &&
    timeEpoch(row.deal?.entry.time ?? null, zone) !== null;
  const deals = [...dealGroups.values()].map(
    (g) => g.find((d) => dealPlaceable(d.row)) ?? (g[0] as (typeof g)[number]),
  );
  // 時刻を当て、重なりを除く
  const timed = input.images.map((img) =>
    img.rows
      .filter((row) => row.deal === undefined)
      .map((row) => ({ row, ms: rowEpoch(row, zone) })),
  );
  // 時間帯の選択は組む行（ふつうの約定と、限月・P / C・行使価格の読めたオプションの約定で、新規 / 決済・銘柄・向き・数量が
  // 読めた行）の時刻が読めないときだけ出す
  const needsZone = input.images.some((img) =>
    img.rows.some(
      (r) =>
        r.time !== null &&
        r.time.epochMs === null &&
        (r.form === 'fill' || (r.form === 'option' && optionLegReadable(r))) &&
        r.action !== null &&
        (r.symbol !== null || (r.option?.underlying ?? null) !== null) &&
        r.side !== null &&
        r.quantity !== null,
    ),
  );
  const rows = dedupeFills(timed, (x) => overlapKey(x.row, x.ms));

  // 当てる銘柄の並び（一覧 + 足す仮の銘柄。足した順）。仮の銘柄の当てた欄（#390）
  const values = input.additionValues ?? {};
  const accountCurrency = importAccountCurrency(accounts, accountId);
  const known: InstrumentRecord[] = [...instruments];
  const pending = new Map<
    string,
    { readonly name: string; readonly create: AdditionCreate; readonly sendCreate: boolean }
  >();
  /** 銘柄の当て方（記録する画面と同じ。限月の年は約定の月から）。足すなら仮の銘柄を known に足して当てる */
  const matchOf = (
    symbol: string,
    ms: number,
    exchange = false,
  ): { readonly instrument: InstrumentRecord | undefined; readonly contractMonth?: string } => {
    const ref = yearMonthOf(toLocalInput(ms));
    const g = guessInstrument(symbol, known, ref);
    if (g?.kind === 'exact') return { instrument: g.instrument };
    if (g?.kind === 'month') return { instrument: g.instrument, contractMonth: g.contractMonth };
    if (g?.kind === 'new' && addableName(g.name, g.create.underlying)) {
      // 日経 225（ラージ・ミニ・マイクロの印のある名前）と日経平均VI の先物は取引所の乗数と JPY を既定にする（C133）。取引所の
      // 約定の履歴の CSV だけ（CFD の会社の「先物」は乗数が違う）
      const listed = exchange && g.create.productForm === 'future' ? listedFutureOf(g.name) : null;
      const create: AdditionCreate =
        listed === null
          ? g.create
          : {
              ...g.create,
              // 「VI先物」の原資産を「VI」のまま足すと、後で足す「日経平均VI」と別のまとまりになる
              ...(listed.id === 'nikkeivi' && ref !== null
                ? { underlying: listedSpelling(listed.id, instruments, ref) }
                : {}),
              underlyingKind: 'index',
              defaults: { multiplier: listed.multiplier, priceCurrency: listed.priceCurrency },
            };
      const inst = pendingInstrumentOf(
        g.name,
        create,
        values[pendingIdOf(g.name)],
        accountCurrency,
      );
      known.push(inst);
      pending.set(inst.id, { name: inst.name, create, sendCreate: g.guessed });
      return {
        instrument: inst,
        ...(g.contractMonth === undefined ? {} : { contractMonth: g.contractMonth }),
      };
    }
    return { instrument: undefined };
  };

  const counts: Record<SkipKind, number> = {
    held: 0,
    orphanClose: 0,
    unreadableAction: 0,
    unplaceable: 0,
    optionUnreadable: 0,
    roundTrip: 0,
    optionHeld: 0,
    optionGap: 0,
    optionTooMany: 0,
    unlisted: 0,
    recorded: 0,
    invalid: 0,
  };
  const unlistedNames: string[] = [];
  const invalidFields = new Set<DraftField>();

  const placed: Placed[] = [];
  const optionRows: OptionRowIn[] = [];
  const stockRows: StockRowIn[] = [];
  // 範囲の終わり（読めたすべての約定の行の時刻の最大。満期で消滅か保有中かを決める。今日の日付は使わない。#377 の R3）
  let rangeEnd: number | null = null;
  for (const { row: x } of rows)
    if (x.ms !== null) rangeEnd = rangeEnd === null ? x.ms : Math.max(rangeEnd, x.ms);
  for (const { row: x, image, index } of rows) {
    const row = x.row;
    // 株の約定履歴の行（#393）は形の分岐より先に分ける（日付だけの道）
    if (row.stock !== undefined) stockRows.push({ row, image, index });
    else if (row.form === 'option') optionRows.push({ row, image, index, ms: x.ms });
    else if (row.form === 'roundTrip') counts.roundTrip++;
    else if (row.action === null) counts.unreadableAction++;
    else if (row.symbol === null || row.side === null || row.quantity === null || x.ms === null)
      counts.unplaceable++;
    else {
      // 銘柄の当て方は記録する画面と同じ（同じ名前か、末尾の限月を外した名前。限月の年は約定の月から。足す名前は仮の銘柄）
      const m = matchOf(row.symbol, x.ms, row.csv !== undefined);
      placed.push({
        row,
        image,
        index,
        ms: x.ms,
        instrument: m.instrument,
        ...(m.contractMonth === undefined ? {} : { contractMonth: m.contractMonth }),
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
    ...csvLotOf(p.row),
  }));
  const match = matchFills(fills);
  counts.held = match.held.length;
  // 束（#392 の R7。1 つの約定が建玉ごとに分かれた決済の行）の 1 行でも新規が見つからなければ、束ごと取り込まず 1 件に数える
  // （残りの行だけで組むと、新規を含む期間の CSV を選び直したときに束の全部で組んだ取引と鍵が違い、2 件になる）
  const bundleOf = (ref: number) => (placed[ref] as Placed).row.csv?.bundle ?? null;
  const brokenBundles = new Set(match.orphans.map(bundleOf).filter((k): k is string => k !== null));
  counts.orphanClose =
    match.orphans.filter((ref) => bundleOf(ref) === null).length + brokenBundles.size;
  const matched = match.trades.filter((t) => {
    const k = bundleOf(t.close);
    return k === null || !brokenBundles.has(k);
  });

  // 記録済みは鍵ごとの件数で持つ（多重集合。同じ鍵の取引が 2 件あって保存済みが 1 件なら、1 件だけ記録済み）
  const recorded = recordedCounts(input.saved);

  const candidates: ImportCandidate[] = [];
  let min: number | null = null;
  let max: number | null = null;
  for (const { trade: t, pnl: bundlePnl } of bundleTrades(matched, placed)) {
    const close = placed[t.close] as Placed;
    if (close.instrument === undefined) {
      counts.unlisted++;
      const name = close.row.symbol ?? '';
      if (!unlistedNames.includes(name)) unlistedNames.push(name);
      continue;
    }
    min = min === null ? close.ms : Math.min(min, close.ms);
    max = max === null ? close.ms : Math.max(max, close.ms);
    const built = bodyOf(t, close, placed, { instruments: known, accounts, accountId }, bundlePnl);
    if (built.errors.length > 0) {
      counts.invalid++;
      for (const f of built.errors) invalidFields.add(f);
      continue;
    }
    const body = built.body as PendingTradeRecord;
    const key = recordedKeyOf(body as KeyRecord);
    const left = key === null ? 0 : (recorded.get(key) ?? 0);
    if (key !== null && left > 0) {
      recorded.set(key, left - 1);
      counts.recorded++;
      continue;
    }
    candidates.push({
      kind: 'trade',
      id: `fill-${close.image}-${close.index}`,
      instrumentId: close.instrument.id,
      body,
      view: built.view as CandidateView,
    });
  }
  // 株の約定履歴の行（#393・C117）: 列ごとに日付の順で組む（現引 = 移す）→ 日付だけの本文
  const stock = stockFillsOf(stockRows);
  counts.unreadableAction += stock.unreadableAction;
  counts.unplaceable += stock.unplaceable;
  const stockMatch = matchFills(stock.fills);
  counts.held += stockMatch.held.length;
  counts.orphanClose += stockMatch.orphans.length;
  /** 株の銘柄の当て方: 一覧（と足した仮の銘柄）の同じ名前だけ。無ければ株の既定の仮の銘柄（足せない名前は無し） */
  const stockInstrumentOf = (name: string, code: string): InstrumentRecord | undefined => {
    const g = guessInstrument(name, known, null);
    if (g?.kind === 'exact') return g.instrument;
    if (!addableName(name, code)) return undefined;
    const create = stockCreate(code);
    const inst = pendingInstrumentOf(name, create, values[pendingIdOf(name)], accountCurrency);
    known.push(inst);
    pending.set(inst.id, { name: inst.name, create, sendCreate: true });
    return inst;
  };
  for (const t of stockMatch.trades) {
    const f = stockFactsOf(t, stockRows);
    const close = stockRows[t.close] as StockRowIn;
    const instrument = stockInstrumentOf(f.name, close.row.stock?.code as string);
    if (instrument === undefined) {
      counts.unlisted++;
      if (!unlistedNames.includes(f.name)) unlistedNames.push(f.name);
      continue;
    }
    // 決済の日の日本時間の終わり（約定日は保存できる日付だけ = fill-csv-stock.ts）
    const exitMs = dayEndOf(f.exit.day) as number;
    min = min === null ? exitMs : Math.min(min, exitMs);
    max = max === null ? exitMs : Math.max(max, exitMs);
    const built = tradeBody(
      {
        instrument,
        side: f.side,
        entries: f.entries,
        exit: { time: exitMs, dateOnly: true, price: f.exit.price, orderType: 'unknown' },
        quantity: f.quantity,
        fee: f.fee,
        pnl: f.pnl,
        pnlCurrency: f.pnlCurrency,
      },
      { instruments: known, accounts, accountId },
    );
    if (built.errors.length > 0) {
      counts.invalid++;
      for (const e of built.errors) invalidFields.add(e);
      continue;
    }
    const body = built.body as PendingTradeRecord;
    const key = recordedKeyOf(body as KeyRecord);
    const left = key === null ? 0 : (recorded.get(key) ?? 0);
    if (key !== null && left > 0) {
      recorded.set(key, left - 1);
      counts.recorded++;
      continue;
    }
    candidates.push({
      kind: 'trade',
      id: `fill-${close.image}-${close.index}`,
      instrumentId: instrument.id,
      body,
      view: built.view as CandidateView,
    });
  }
  // 決済済み取引の PDF の行（#391）: 1 行 = 1 取引
  for (const { row, image, index } of deals) {
    const deal = row.deal as NonNullable<FillRow['deal']>;
    const exitMs = timeEpoch(row.time, zone);
    const entryMs = timeEpoch(deal.entry.time, zone);
    if (
      row.symbol === null ||
      row.side === null ||
      row.quantity === null ||
      exitMs === null ||
      entryMs === null
    ) {
      counts.unplaceable++;
      continue;
    }
    const g = matchOf(row.symbol, exitMs);
    const instrument = g.instrument;
    if (instrument === undefined) {
      counts.unlisted++;
      if (!unlistedNames.includes(row.symbol)) unlistedNames.push(row.symbol);
      continue;
    }
    min = min === null ? exitMs : Math.min(min, exitMs);
    max = max === null ? exitMs : Math.max(max, exitMs);
    const built = tradeBody(
      {
        instrument,
        ...(g.contractMonth === undefined ? {} : { contractMonth: g.contractMonth }),
        side: row.side,
        entries: [{ price: deal.entry.price, quantity: row.quantity, time: entryMs }],
        exit: { time: exitMs, price: row.price, orderType: row.orderType },
        quantity: row.quantity,
        fee: row.feesTotal,
        pnl: row.pnl,
        pnlCurrency: row.pnlCurrency,
      },
      { instruments: known, accounts, accountId },
    );
    if (built.errors.length > 0) {
      counts.invalid++;
      for (const f of built.errors) invalidFields.add(f);
      continue;
    }
    const body = built.body as PendingTradeRecord;
    const key = recordedKeyOf(body as KeyRecord);
    const left = key === null ? 0 : (recorded.get(key) ?? 0);
    if (key !== null && left > 0) {
      recorded.set(key, left - 1);
      counts.recorded++;
      continue;
    }
    candidates.push({
      kind: 'trade',
      // CSV の行の ID（deal の行を除いた後の番号）と重ならない印 d
      id: `fill-${image}-d${index}`,
      instrumentId: instrument.id,
      body,
      view: built.view as CandidateView,
      ...(deal.pnlUnread ? { pnlUnread: true as const } : {}),
    });
  }
  // オプションのポジション（記録済みの件数の残りを先物と分け合う。鍵の形が違うので混ざらない）
  const opt = buildOptionImport({
    rows: optionRows,
    rangeEnd,
    instruments: known,
    accounts,
    accountId,
    recorded,
    edits: input.edits ?? [],
    additionValues: values,
    accountCurrency,
  });
  for (const a of opt.additions) pending.set(a.id, a);
  for (const [k, n] of Object.entries(opt.counts)) counts[k as SkipKind] += n;
  for (const name of opt.unlistedNames) if (!unlistedNames.includes(name)) unlistedNames.push(name);
  for (const f of opt.invalidFields) invalidFields.add(f);
  for (const t of opt.exitTimes) {
    min = min === null ? t : Math.min(min, t);
    max = max === null ? t : Math.max(max, t);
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
  // 足す銘柄（使う候補のある銘柄だけ。並びは出た順・候補は一覧の並び）
  const list = importList({ candidates, positions: opt.candidates });
  const additions: InstrumentAddition[] = [];
  for (const [id, a] of pending) {
    const used = list.filter((c) => c.instrumentId === id).map((c) => c.id);
    if (used.length > 0) additions.push({ id, ...a, candidates: used });
  }
  return {
    candidates,
    positions: opt.candidates,
    skipped,
    needsZone,
    exitSpan: min === null || max === null ? null : { min, max },
    additions,
  };
}

/**
 * 組んだ取引を 1 件の取引の並びにする（#392 の R7）。束の鍵（row.csv.bundle）が同じ決済の行の取引は 1 件にまとめ、束の無い取引は
 * そのまま。並びは束の先頭の取引の順。まとめた取引: 決済の行 = 束の先頭・エントリー = 新規の行ごとに合わせて（同じ新規は数量と
 * 手数料を足す）新規の時刻の順・数量 = 和・手数料 = 和（1 つでも null なら null）・明細の損益 = 決済の行の損益の和（1 つでも
 * 値なしなら null）
 */
function bundleTrades(
  trades: readonly MatchedTrade[],
  placed: readonly Placed[],
): { readonly trade: MatchedTrade; readonly pnl: number | null }[] {
  const groups: MatchedTrade[][] = [];
  const byKey = new Map<string, MatchedTrade[]>();
  for (const t of trades) {
    const key = (placed[t.close] as Placed).row.csv?.bundle ?? null;
    if (key === null) {
      groups.push([t]);
      continue;
    }
    const g = byKey.get(key);
    if (g) g.push(t);
    else {
      const list = [t];
      byKey.set(key, list);
      groups.push(list);
    }
  }
  const sumOrNull = (xs: readonly (number | null)[]): number | null =>
    xs.some((x) => x === null) ? null : (xs as number[]).reduce((s, x) => s + x, 0);
  return groups.map((g) => {
    const first = g[0] as MatchedTrade;
    const pnl = sumOrNull(g.map((t) => (placed[t.close] as Placed).row.pnl));
    if (g.length === 1) return { trade: first, pnl };
    const merged = new Map<number, { ref: number; quantity: number; fee: number | null }>();
    for (const t of g)
      for (const e of t.entries) {
        const m = merged.get(e.ref);
        if (m === undefined) merged.set(e.ref, { ...e });
        else {
          m.quantity = Number((m.quantity + e.quantity).toPrecision(15));
          m.fee = m.fee === null || e.fee === null ? null : m.fee + e.fee;
        }
      }
    const entries = [...merged.values()].sort((a, b) => {
      const pa = placed[a.ref] as Placed;
      const pb = placed[b.ref] as Placed;
      return pa.ms - pb.ms || pa.image - pb.image || pa.index - pb.index;
    });
    return {
      trade: {
        ...first,
        entries,
        quantity: Number(g.reduce((s, t) => s + t.quantity, 0).toPrecision(15)),
        fee: sumOrNull(g.map((t) => t.fee)),
      },
      pnl,
    };
  });
}

/** 取引 1 件の素（組んだ取引・決済済み取引の PDF の 1 行から写す） */
interface TradeFacts {
  readonly instrument: InstrumentRecord;
  readonly contractMonth?: string;
  readonly side: Side;
  /** エントリー（株の約定履歴は time の代わりに日付 day。#393） */
  readonly entries: readonly {
    readonly price: number | null;
    readonly quantity: number;
    readonly time?: number;
    readonly day?: string;
  }[];
  readonly exit: {
    /** 日付だけの決済は決済の日の日本時間の終わり */
    readonly time: number;
    readonly dateOnly?: true;
    readonly price: number | null;
    readonly orderType: FillOrderType;
  };
  /** 数量の和 */
  readonly quantity: number;
  /** 手数料（行の通貨） */
  readonly fee: number | null;
  /** 明細の損益（行の通貨） */
  readonly pnl: number | null;
  readonly pnlCurrency: string;
}

interface BodyCtx {
  readonly instruments: readonly InstrumentRecord[];
  readonly accounts: readonly AccountRecord[];
  readonly accountId: string;
}

/** 組んだ取引 → 取引の素 → 本文と見え方 */
function bodyOf(
  t: MatchedTrade,
  close: Placed,
  placed: readonly Placed[],
  ctx: BodyCtx,
  /** 明細の損益（決済の行の損益。まとめた取引は和） */
  rowPnl: number | null,
) {
  return tradeBody(
    {
      instrument: close.instrument as InstrumentRecord,
      ...(close.contractMonth === undefined ? {} : { contractMonth: close.contractMonth }),
      side: t.side,
      entries: t.entries.map((e) => {
        const p = placed[e.ref] as Placed;
        return { price: p.row.price, quantity: e.quantity, time: p.ms };
      }),
      exit: { time: close.ms, price: close.row.price, orderType: close.row.orderType },
      quantity: t.quantity,
      fee: t.fee,
      pnl: rowPnl,
      pnlCurrency: close.row.pnlCurrency,
    },
    ctx,
  );
}

/**
 * 取引 1 件の本文と見え方。欄の検査は記録する画面の readDraft と同じ規則（価格 > 0・|x| ≤ 1e12・手数料 ≥ 0・決済の時刻（分）が
 * いちばん遅いエントリーの時刻（分）より前でない。日付だけの欄があれば日本時間の日の粒度 = core/date-only.ts の entryAfterExit。
 * 数量・時刻は組めない行で除いてある）。誤りがあれば errors（欄）だけ
 */
function tradeBody(
  f: TradeFacts,
  ctx: BodyCtx,
): {
  readonly errors: DraftField[];
  readonly body?: PendingTradeRecord;
  readonly view?: CandidateView;
} {
  const instrument = f.instrument;
  const errors: DraftField[] = [];
  const entries = f.entries;
  if (entries.some((e) => !validPrice(e.price))) errors.push('entryPrice');
  const exitPrice = f.exit.price;
  if (!validPrice(exitPrice)) errors.push('exitPrice');
  const dated = f.exit.dateOnly === true || entries.some((e) => e.day !== undefined);
  if (
    entries.some((e) =>
      dated ? entryAfterExit(e, f.exit) : minuteOf(f.exit.time) < minuteOf(e.time as number),
    )
  )
    errors.push('exitTime');
  const snapshot = snapshotOf(
    { instruments: ctx.instruments, accounts: ctx.accounts },
    instrument,
    ctx.accountId,
  );
  const accountCurrency = accountCurrencyOf(snapshot);
  const money = pnlFillOf(f.pnlCurrency, accountCurrency, '', instrument.priceCurrency).fills;
  const pnl = money ? f.pnl : null;
  const fee = money ? f.fee : null;
  if (pnl !== null && Math.abs(pnl) > MAX_ABS) errors.push('pnlYen');
  if (fee !== null && (fee < 0 || fee > MAX_ABS)) errors.push('feeYen');
  if (errors.length > 0) return { errors };
  const stop = f.exit.orderType === 'stop';
  const body: PendingTradeRecord = {
    status: 'closed',
    source: 'statement',
    pendingReview: true,
    instrumentId: instrument.id,
    ...(ctx.accounts.length >= 2 ? { accountId: ctx.accountId } : {}),
    side: f.side,
    ...(f.contractMonth === undefined ? {} : { contractMonth: f.contractMonth }),
    lcBasis: 'chart',
    stopOrderPlaced: stop ? 'placed' : 'unanswered',
    entries: entries.map((e) =>
      e.day === undefined
        ? { price: e.price as number, quantity: e.quantity, time: e.time as number }
        : { price: e.price as number, quantity: e.quantity, day: e.day },
    ) as unknown as PendingTradeRecord['entries'],
    exit: {
      time: f.exit.time,
      ...(f.exit.dateOnly === true ? { dateOnly: true as const } : {}),
      price: exitPrice as number,
      orderType: f.exit.orderType,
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
      side: f.side,
      // 先物の取引の本文は価格を必ず持つ（足を持つ振り返り待ちだけが省ける。#377）
      entries: body.entries.map((e) => ({
        price: e.price as number,
        quantity: e.quantity,
        ...(e.day === undefined ? { time: e.time as number } : { day: e.day }),
      })),
      exit: {
        price: exitPrice as number,
        time: body.exit.time,
        ...(body.exit.dateOnly === true ? { dateOnly: true as const } : {}),
      },
      quantity: f.quantity,
      pnl: shown,
      currency: accountCurrency,
      entryCount: body.entries.length,
    },
  };
}

const validPrice = (p: number | null): boolean => p !== null && p > 0 && p <= MAX_ABS;
