// 約定の履歴の取り込みで、保存済みの取引と同じものを見つける純関数（設計書 C107・C109・C115・C134）。DOM・通信なし。
// - 台帳 = 鍵 → 残り（取引は件数・オプションの足は枚数）。使うたびに引くので、同じ約定を 2 回した取引を消さない
// - 銘柄: 日経 225 のオプション・大きさの印のある日経 225 先物・日経平均VI 先物は、登録の銘柄が違っても「物 + 大きさ」で同じとみなす
//   （書き方の違いで増えた銘柄・当て先が変わった後の取り込み。乗数は比べない = 乗数を直した後も同じ取引）。ほかは銘柄の ID
// - 足を持たない取引: 限月・向き・エントリーの列・決済の時刻（分）・価格。日付だけの取引は日の粒度（C115）
// - オプションのポジション: 足 1 本ずつ照らす（まとめ方が変わっても、混ざった 1 件の中の足に当たる）
// - 口座: 同じ口座の取引だけを記録済みにする（#456）。別の口座に同じ取引があるもの（口座を選び間違えた・後で口座を直した）は
//   elsewhereCounts の台帳で見分け、一覧に残して札「別の口座に記録済み」を付け、最初は選ばない
// - 保存済みにエントリーの時刻・限月が無ければ、その欄を除いたすべてが同じものに当てる（手で記録した取引。決済の時刻は要る）
import { hasDateOnly, jstDayOf } from '../../../core/date-only';
import { listedFutureOf, listedOptionInstrumentOf } from '../../../core/instrument-guess';
import { accountIdOf, type InstrumentRecord, type StoredTrade } from '../../../core/record';
import type { Leg, Side } from '../../../core/trade';

const minuteOf = (ms: number) => Math.floor(ms / 60_000);
/** 枚数の足し引きの誤差の幅 */
const EPS = 1e-9;

/** 照らす記録の形 */
export type KeyRecord = {
  /** 口座（無い = 既定の口座） */
  readonly accountId?: string;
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

type Instruments = readonly Pick<InstrumentRecord, 'id' | 'name' | 'underlying' | 'productForm'>[];
/** 鍵 → 残り（件数・枚数） */
export type Ledger = Map<string, number>;

/** 鍵の頭: 口座と銘柄 */
const headPart = (r: KeyRecord, instruments: Instruments): readonly [string, string] => [
  accountIdOf(r),
  instrumentPart(r.instrumentId, instruments),
];

/** 鍵の銘柄の部分 */
function instrumentPart(id: string, instruments: Instruments): string {
  const i = instruments.find((x) => x.id === id);
  if (i === undefined) return id;
  const p =
    i.productForm === 'option'
      ? listedOptionInstrumentOf(i)
      : i.productForm === 'future'
        ? listedFutureOf(i.name)
        : null;
  return p === null ? id : `listed:${p.id}:${p.size}`;
}

/** 分の粒度の鍵。time = false はエントリーの時刻を除く */
function minuteKey(
  r: KeyRecord,
  part: readonly [string, string],
  month: string | null,
  time: boolean,
): string {
  const entries = r.entries
    .map(
      (e) => [time ? minuteOf(e.time as number) : null, e.price ?? Number.NaN, e.quantity] as const,
    )
    .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0) || a[1] - b[1] || a[2] - b[2]);
  return JSON.stringify([part, month, r.side, entries, minuteOf(r.exit.time), r.exit.price]);
}

/**
 * 日の粒度の鍵（#393・R8）: 銘柄・限月・向き・エントリーの (日付, 価格, 数量) の並び・決済の (日付, 価格)。日付は日付だけの欄なら
 * 保存した日付、時刻の欄なら日本時間の日付。エントリーに時刻も日付も無ければ null。分の鍵と混ざらない頭「day:」
 */
function dayKey(r: KeyRecord, part: readonly [string, string]): string | null {
  if (r.entries.some((e) => e.day === undefined && e.time === undefined)) return null;
  const entries = r.entries
    .map((e) => [e.day ?? jstDayOf(e.time as number), e.price ?? Number.NaN, e.quantity] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) || a[1] - b[1] || a[2] - b[2]);
  return `day:${JSON.stringify([
    part,
    r.contractMonth ?? null,
    r.side,
    entries,
    jstDayOf(r.exit.time),
    r.exit.price,
  ])}`;
}

/** 足の鍵。time = null はエントリーの時刻を除く。満期で消えた足の決済値は約定の値でなく、本人が SQ の値に直すので入れない */
const legKey = (l: Leg, part: readonly [string, string], time: number | null): string =>
  `leg:${JSON.stringify([
    part,
    l.contractMonth,
    l.optionType,
    l.strike,
    l.side,
    l.entry.price,
    l.exit.kind === 'expired' ? null : l.exit.price,
    l.exit.kind,
    time === null ? null : minuteOf(time),
    minuteOf(l.exit.time as number),
  ])}`;

const hasTimes = (r: KeyRecord) => r.entries.every((e) => e.time !== undefined);

/** 足を持たない取引（取り込む側）の鍵。日付だけの取引は日の粒度。エントリーの時刻が無ければ null */
export function recordedKeyOf(r: KeyRecord, instruments: Instruments = []): string | null {
  const part = headPart(r, instruments);
  if (hasDateOnly(r)) return dayKey(r, part);
  return hasTimes(r) ? minuteKey(r, part, r.contractMonth ?? null, true) : null;
}

/**
 * 足を持たない保存済みの取引の鍵の全部: 分の鍵（エントリーの時刻も日付も無い取引は時刻を除いた鍵）と日の粒度の鍵（時刻を
 * 入れた後の保存済みにも、日付だけの候補が当たる。#393・R8）
 */
export function recordedKeysOf(r: KeyRecord, instruments: Instruments = []): string[] {
  const part = headPart(r, instruments);
  const month = r.contractMonth ?? null;
  const out: string[] = [];
  if (hasTimes(r)) out.push(minuteKey(r, part, month, true));
  else if (r.entries.every((e) => e.day === undefined)) out.push(minuteKey(r, part, month, false));
  const day = dayKey(r, part);
  if (day !== null) out.push(day);
  return out;
}

/** 取り込む側が順に探す鍵（そのまま → 保存済みに限月が無い → エントリーの時刻が無い → どちらも無い） */
function lookupsOf(r: KeyRecord, instruments: Instruments): string[] {
  const exact = recordedKeyOf(r, instruments);
  if (exact === null || hasDateOnly(r)) return exact === null ? [] : [exact];
  const part = headPart(r, instruments);
  const month = r.contractMonth ?? null;
  return [
    ...new Set([
      exact,
      minuteKey(r, part, null, true),
      minuteKey(r, part, month, false),
      minuteKey(r, part, null, false),
    ]),
  ];
}

/** 保存済みの取引の台帳（足は枚数・ほかは件数）。決済の時刻の無い足は照らさない */
export function recordedCounts(
  saved: readonly Pick<StoredTrade, 'record'>[],
  instruments: Instruments = [],
): Ledger {
  const out: Ledger = new Map();
  const add = (k: string, n: number) => out.set(k, (out.get(k) ?? 0) + n);
  for (const t of saved) {
    const r = t.record as KeyRecord;
    if (r.legs === undefined) {
      for (const k of recordedKeysOf(r, instruments)) add(k, 1);
      continue;
    }
    const part = headPart(r, instruments);
    for (const l of r.legs)
      if (l.exit.time !== undefined) add(legKey(l, part, l.entry.time ?? null), l.quantity);
  }
  return out;
}

/** 取り込む口座のほかの口座にある保存済みの取引を、取り込む口座の鍵で数えた台帳（#456。口座の印の無い本文 = accountId も無し） */
export function elsewhereCounts(
  saved: readonly Pick<StoredTrade, 'record'>[],
  instruments: Instruments,
  accountId: string | undefined,
): Ledger {
  const here = accountIdOf(accountId === undefined ? {} : { accountId });
  return recordedCounts(
    saved
      .filter((t) => accountIdOf(t.record) !== here)
      .map((t) => ({ record: { ...t.record, accountId: here } })),
    instruments,
  );
}

/** 別の口座の台帳に照らし、重なれば使って true（足は一部だけの重なりも） */
export function takeElsewhere(ledger: Ledger, r: KeyRecord, instruments: Instruments): boolean {
  const hit = findRecorded(ledger, r, instruments);
  if (hit.state === 'none') return false;
  takeRecorded(ledger, hit);
  return true;
}

/** 照らした結果。legs = 足ごとに保存済みと重なるか（足を持たない取引は空） */
export interface RecordedHit {
  /** all = 記録済み・part = 足の一部だけ・none = 無い */
  readonly state: 'all' | 'part' | 'none';
  readonly legs: readonly boolean[];
  /** 重なる分（引く鍵と数） */
  readonly uses: ReadonlyMap<string, number>;
}

/** 取り込む 1 件を台帳に照らす（台帳は変えない） */
export function findRecorded(
  ledger: ReadonlyMap<string, number>,
  r: KeyRecord,
  instruments: Instruments,
): RecordedHit {
  const uses = new Map<string, number>();
  if (r.legs === undefined) {
    const hit = lookupsOf(r, instruments).find((k) => (ledger.get(k) ?? 0) > EPS);
    if (hit !== undefined) uses.set(hit, 1);
    return { state: hit === undefined ? 'none' : 'all', legs: [], uses };
  }
  const part = headPart(r, instruments);
  let whole = r.legs.length > 0;
  const legs = r.legs.map((l) => {
    let need = l.quantity;
    for (const k of l.exit.time === undefined
      ? []
      : [legKey(l, part, l.entry.time ?? null), legKey(l, part, null)]) {
      const take = Math.min(need, (ledger.get(k) ?? 0) - (uses.get(k) ?? 0));
      if (take <= EPS) continue;
      uses.set(k, (uses.get(k) ?? 0) + take);
      need -= take;
    }
    if (need > EPS) whole = false;
    return need < l.quantity;
  });
  return { state: whole ? 'all' : legs.some(Boolean) ? 'part' : 'none', legs, uses };
}

/** 照らした分を台帳から引く */
export function takeRecorded(ledger: Ledger, hit: RecordedHit): void {
  for (const [k, n] of hit.uses) ledger.set(k, (ledger.get(k) ?? 0) - n);
}

/** now のうち expected を超えて保存済みにある分（確認の後にほかの画面で保存された・前の要求が届いていた分） */
export function extraRecorded(now: ReadonlyMap<string, number>, ...expected: Ledger[]): Ledger {
  const out: Ledger = new Map();
  for (const [k, n] of now) {
    const over = n - expected.reduce((s, e) => s + (e.get(k) ?? 0), 0);
    if (over > EPS) out.set(k, over);
  }
  return out;
}
