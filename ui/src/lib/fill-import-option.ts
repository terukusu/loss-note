// 約定の履歴のオプションの約定をポジションにまとめて取り込む候補を組む純関数（#377・設計書 7.5・C109）。DOM・通信・今の時刻に
// 触れない。fill-import.ts の buildImport が先物の取引と並べる。
// - 銘柄（R4）: 商品の形がオプションの銘柄の中から、記録する画面の明細のオプションの行と同じ当て方（statement-positions.ts の
//   optionInstrumentName。原資産の名前 → 無ければ銘柄の名前）。当たらなければ、#118 と同じ名前（原資産 +「オプション」など）・
//   原資産の種類（underlyingKindOf）の商品の形 オプションの仮の銘柄で組む（#390 の R3。乗数が入るまでポジションは乗数待ち =
//   awaiting で、日経 225 の通常・ミニだけは取引所の乗数が既定なので待たない = C133。取り込む数に入れず損益を出さない）。その名前の銘柄がオプションでない形で一覧・足す銘柄にあれば「銘柄が一覧に無い」
// - 足とポジション（R2〜R4）: core/fill-match.ts の matchFills（鍵 = 銘柄 + 限月 + P / C + 行使価格・向き = 足の売買）→
//   core/fill-positions.ts の legsOfMatch・groupLegs。約定の履歴の CSV の行（#392）は先物と同じく、新規の行の取引日と決済の行が
//   指す建玉（新規建日・新規建単価・新規建手数料）を渡し、建玉の指定で当てる（csvLotOf。足の新規の分の手数料 = 新規建手数料・
//   消費税、満期で消えた足 = 新規の行の手数料・消費税の残り）
// - 取り込まないポジション（R5。最初に当たった理由 1 つ）: 保有中 → 足が欠けているかもしれない → 足が 11 本以上 → 銘柄が一覧に無い →
//   記録済み → 取引の欄の誤り。足に組めなかった行（新規の見つからない決済・新規 / 決済・売買・数量・時刻・限月・P / C・行使価格の
//   読めない行）が同じ銘柄のポジションの建てた時刻〜最後の足が建玉から出た時刻に入れば、そのポジションを「足が欠けているかもしれない」に
//   して行としては数えない。時刻の読めない行はどこにでも入り得るので、同じ銘柄のポジションをすべてそうする（取り込まない側）
// - 直す操作（R7）: 分ける（その足を新しいポジションにして元のすぐ後）・入れる（同じ銘柄の次のポジションの足を足す。11 本以上は不可）。
//   直したポジションは本文・記録済み・取引の欄の誤りを組み直す
// - 本文（R6）: 出どころ「明細」・振り返り待ち・足（建てた順に l1 から）・エントリー 1 つ（最初の足を建てた時刻・数量 1・価格なし）・
//   決済（C54 の決済の時点の時刻と注文の種類・価格なし）・向きなし。明細の損益 = 決済の行の損益の和、手数料 = 明細の損益があれば
//   決済した足の分（決済の行 + 足の新規の分。満期で消えた・保有中の足の新規の分は入れない = 設計書 4.7）、無ければ組んだ行の
//   手数料の和（すべて読めて、行の通貨が口座に合い、決済の行の足がすべてこのポジションにあるときだけ）
import { type Fill, type FillLot, matchFills } from '../../../core/fill-match';
import {
  bundleLegs,
  bundleQuantity,
  compareLegs,
  type FillLeg,
  type FillPosition,
  groupLegs,
  legsOfMatch,
  type OptionFill,
} from '../../../core/fill-positions';
import {
  fitsListed,
  listedOptionInstrumentOf,
  listedOptionOf,
  listedSpelling,
  underlyingKindOf,
  yearMonthOf,
} from '../../../core/instrument-guess';
import { MAX_LEGS, positionExitOrderType, positionExitPoint } from '../../../core/option';
import { factPnlYen } from '../../../core/pending-facts';
import {
  type AccountRecord,
  accountCurrencyOf,
  type InstrumentRecord,
  type PendingTradeRecord,
} from '../../../core/record';
import type { ExitOrderType, Leg } from '../../../core/trade';
import { toLocalInput } from './datetime';
import {
  type AdditionCreate,
  type AdditionValue,
  addableName,
  isPendingId,
  pendingIdOf,
  pendingInstrumentOf,
} from './fill-import-additions';
import type { FillRow } from './fill-read';
import {
  findRecorded,
  type KeyRecord,
  type Ledger,
  takeElsewhere,
  takeRecorded,
} from './fill-recorded';
import { findInstrument, nameKey } from './instrument-name';
import { type DraftField, MAX_ABS, snapshotOf } from './record-form';
import { pnlFillOf } from './statement-account';
import { optionInstrumentName } from './statement-positions';

/** 直す操作（保存の前だけ。時間帯を替えて組み直すと空に戻る） */
export type PositionEdit =
  | { readonly kind: 'split'; readonly position: string; readonly leg: string }
  | { readonly kind: 'merge'; readonly position: string };

/** オプションの約定の 1 行（重なりを除いた後・選んだ画像の順） */
export interface OptionRowIn {
  readonly row: FillRow;
  readonly image: number;
  readonly index: number;
  /** 時刻（epoch ms。読めなければ null） */
  readonly ms: number | null;
}

/** 確認の画面の足の 1 行 */
export interface PositionLegView {
  /** 足の鍵（［分ける］ で指す） */
  readonly key: string;
  readonly optionType: 'P' | 'C';
  readonly contractMonth: string;
  readonly strike: number;
  readonly side: 'buy' | 'sell';
  readonly quantity: number;
  readonly entry: number;
  /** 決済値（満期で消滅は 0） */
  readonly exit: number;
  readonly expired: boolean;
  /** 建てた時刻（epoch ms） */
  readonly entryTime: number;
  /** 決済の時刻（満期で消滅は SQ の日の終わり） */
  readonly exitTime: number;
  /** 保存済みの取引に同じ足がある（一部だけ重なるポジションの足。C134） */
  readonly recorded?: true;
}

export interface PositionView {
  readonly name: string;
  readonly legs: readonly PositionLegView[];
  /** 最初の足を建てた時刻 */
  readonly start: number;
  /** 決済の時点（C54） */
  readonly exit: number;
  /** 決済の時点が SQ（満期） */
  readonly expiry: boolean;
  /** 損益（口座の通貨。明細の損益 → 足から計算した損益 → null） */
  readonly pnl: number | null;
  readonly currency: string;
  /** 足が 2 本以上（［分ける］ を出す。先頭の足には出さない = fill-import-view.ts の showSplit） */
  readonly canSplit: boolean;
  /** 同じ銘柄の次のポジション（［このポジションに入れる］。無ければ null） */
  readonly next: {
    readonly id: string;
    readonly start: number;
    /** 次のポジションの足の本数 */
    readonly legs: number;
    /** 合わせると足が 11 本以上（押せない） */
    readonly tooMany: boolean;
  } | null;
}

export interface PositionCandidate {
  readonly kind: 'position';
  readonly id: string;
  readonly instrumentId: string;
  readonly body: PendingTradeRecord;
  readonly view: PositionView;
  /** 一覧の並び（元のポジションの決済の時点・分けた枝の順） */
  readonly sort: readonly [number, number];
  /** 足すオプションの銘柄の乗数を待っている（取り込む数に入れない・押せない。#390 の R4） */
  readonly awaiting?: 'multiplier';
  /** 足の一部だけが記録済み（最初は選ばない。C134） */
  readonly overlap?: true;
  /** 足のどれかが別の口座に記録済み（最初は選ばない。#456） */
  readonly elsewhere?: true;
}

/** ポジションの組み立ての結果（理由の件数は fill-import.ts の SkipKind の部分） */
export interface OptionImport {
  readonly candidates: readonly PositionCandidate[];
  readonly counts: {
    readonly optionHeld: number;
    readonly optionGap: number;
    readonly optionTooMany: number;
    readonly unlisted: number;
    readonly recorded: number;
    readonly invalid: number;
    readonly orphanClose: number;
    readonly unreadableAction: number;
    readonly unplaceable: number;
    readonly optionUnreadable: number;
  };
  readonly unlistedNames: readonly string[];
  readonly invalidFields: readonly DraftField[];
  /** 記録済みを読む範囲に入れる時刻（一覧に当たった銘柄のポジション） */
  readonly exitTimes: readonly number[];
  /** 足すオプションの銘柄（#390 の R3。出た順。使う候補の無い銘柄も含む = 呼ぶ側が絞る） */
  readonly additions: readonly {
    readonly id: string;
    readonly name: string;
    readonly create: AdditionCreate;
    readonly sendCreate: boolean;
  }[];
}

export interface OptionBuildInput {
  readonly rows: readonly OptionRowIn[];
  /** 範囲の終わり（読めたすべての約定の行の時刻の最大。無ければ null = 満期を判断しない） */
  readonly rangeEnd: number | null;
  readonly instruments: readonly InstrumentRecord[];
  readonly accounts: readonly AccountRecord[];
  readonly accountId: string;
  /** 記録済みの台帳（使った分を減らす。先物の鍵とは形が違うので混ざらない） */
  readonly recorded: Ledger;
  /** 別の口座の台帳（取り込む口座の鍵で数えたもの。#456） */
  readonly elsewhere: Ledger;
  readonly edits: readonly PositionEdit[];
  /** 足す銘柄に入れた乗数・価格の通貨（#390） */
  readonly additionValues?: Readonly<Record<string, AdditionValue>>;
  /** 口座の通貨（足すオプションの銘柄の価格の通貨の既定。#118 と同じ） */
  readonly accountCurrency?: string;
}

const MINUTE = 60_000;
const minuteOf = (ms: number) => Math.floor(ms / MINUTE);
/** 前のまとめ方で別の足と 1 件になった保存済みの、決済の時点のずれの見込み（四半期 1 つ分） */
const MIXED_EXIT_MARGIN = 92 * 86_400_000;
const rowId = (r: { readonly image: number; readonly index: number }) => `${r.image}-${r.index}`;

interface Group {
  readonly key: string;
  readonly instrument: InstrumentRecord | undefined;
  /** 読んだ名前（一覧に無いときに出す） */
  readonly name: string;
}

/** 組めない行（足にならなかった行）。ポジションの期間に入れば吸われる */
interface Loose {
  readonly group: string;
  readonly ms: number | null;
  readonly reason: 'orphanClose' | 'unreadableAction' | 'unplaceable' | 'optionUnreadable';
}

interface Work {
  id: string;
  group: string;
  legs: FillLeg[];
  /** 元のポジションの決済の時点（並びの鍵） */
  root: number;
}

const PC = { put: 'P', call: 'C' } as const;

/**
 * CSV の行（#392）を matchFills に渡す欄: 新規の行は取引日（day）、決済の行は指す建玉（lot。読めなければ値なしの建玉 = 新規の
 * 約定が見つからない決済）。CSV でない行は無し（FIFO のまま）
 */
export function csvLotOf(row: FillRow): { readonly day?: string; readonly lot?: FillLot } {
  const csv = row.csv;
  if (csv === undefined) return {};
  if (row.action === 'open') return csv.tradeDay === null ? {} : { day: csv.tradeDay };
  return { lot: csv.lot ?? { day: null, price: null, fee: null } };
}

export function buildOptionImport(input: OptionBuildInput): OptionImport {
  const { instruments } = input;
  const counts = {
    optionHeld: 0,
    optionGap: 0,
    optionTooMany: 0,
    unlisted: 0,
    recorded: 0,
    invalid: 0,
    orphanClose: 0,
    unreadableAction: 0,
    unplaceable: 0,
    optionUnreadable: 0,
  };
  const unlistedNames: string[] = [];
  const invalidFields = new Set<DraftField>();

  // 銘柄の当て方（名前の同一視ごとに 1 回）
  const groups = new Map<string, Group>();
  /** 足すオプションの銘柄（仮の銘柄の ID → 仮の銘柄。同じ名前になる原資産の書き方は 1 つの銘柄） */
  const adds = new Map<string, InstrumentRecord>();
  const additions: OptionImport['additions'][number][] = [];
  const groupOf = (name: string, ms: number | null): Group => {
    const nk = nameKey(name);
    const hit = groups.get(nk);
    if (hit) return hit;
    const m = optionInstrumentName(name, instruments);
    let instrument = m.matched
      ? instruments.find((i) => i.productForm === 'option' && nameKey(i.name) === nameKey(m.name))
      : undefined;
    // 当たらなければ明細のポジション（#118）と同じ名前・原資産の種類で足す（その名前がオプションでない形で一覧・足す銘柄にあれば足さない =
    // 足すと 409 で形の違う銘柄に当たる）
    if (
      instrument === undefined &&
      !m.matched &&
      findInstrument(m.name, instruments) === undefined
    ) {
      const id = pendingIdOf(m.name);
      // 書き方の違う名前（225ＯＰ・日経225ＯＰ）がどちらも一覧に無ければ、1 つの銘柄として足す（C134）。足した後の当て方
      // （statement-positions.ts の listedOptionHit）と同じ規則なので、保存の前の組み直しで選んでいない足が混ざらない
      const want = listedOptionOf(name);
      const made =
        adds.get(id) ??
        (want === null
          ? undefined
          : [...adds.values()].find(
              (i) => listedOptionInstrumentOf(i)?.size === want.size && fitsListed(i, want),
            ));
      if (made) instrument = made;
      else {
        const underlying = m.name.replace(/オプション$/u, '').trim();
        const ref = (ms === null ? null : yearMonthOf(toLocalInput(ms))) ?? {
          year: 2000,
          month: 1,
        };
        // 日経 225 の通常・ミニは取引所の乗数を既定にして聞かない（C133）
        const listed = want;
        const create: AdditionCreate =
          listed === null
            ? {
                ...(underlying === '' || underlying === m.name ? {} : { underlying }),
                underlyingKind: underlyingKindOf(underlying, instruments, ref),
                productForm: 'option',
              }
            : {
                underlying: listedSpelling(listed.id, instruments, ref),
                underlyingKind: 'index',
                productForm: 'option',
                defaults: { multiplier: listed.multiplier, priceCurrency: listed.priceCurrency },
              };
        if (addableName(m.name, create.underlying)) {
          instrument = pendingInstrumentOf(
            m.name,
            create,
            input.additionValues?.[id],
            input.accountCurrency ?? 'JPY',
          );
          adds.set(id, instrument);
          additions.push({ id, name: m.name, create, sendCreate: true });
        }
      }
    }
    const g: Group = {
      key: instrument ? `id:${instrument.id}` : `name:${nk}`,
      instrument,
      name,
    };
    groups.set(nk, g);
    return g;
  };
  /** 乗数を待っている銘柄か（足すオプションの銘柄で、乗数が入っていない） */
  const awaitingOf = (i: InstrumentRecord): boolean =>
    isPendingId(i.id) &&
    additions.find((a) => a.id === i.id)?.create.defaults === undefined &&
    (input.additionValues?.[i.id]?.multiplier ?? null) === null;

  const fills: OptionFill[] = [];
  /** fills の ref → 入力の行 */
  const source: OptionRowIn[] = [];
  const loose: Loose[] = [];
  for (const r of input.rows) {
    const row = r.row;
    const name = row.option?.underlying ?? row.symbol;
    if (name === null) {
      counts.unplaceable++;
      continue;
    }
    const g = groupOf(name, r.ms);
    const o = row.option;
    if (row.action === null) {
      loose.push({ group: g.key, ms: r.ms, reason: 'unreadableAction' });
      continue;
    }
    if (row.side === null || row.quantity === null || r.ms === null) {
      loose.push({ group: g.key, ms: r.ms, reason: 'unplaceable' });
      continue;
    }
    if (!o || o.expiry === null || o.putCall === null || o.strike === null) {
      loose.push({ group: g.key, ms: r.ms, reason: 'optionUnreadable' });
      continue;
    }
    const option = { contractMonth: o.expiry, optionType: PC[o.putCall], strike: o.strike };
    const ref = fills.length;
    fills.push({
      ref,
      key: JSON.stringify([g.key, option.contractMonth, option.optionType, option.strike]),
      group: g.key,
      action: row.action,
      side: row.side,
      minute: minuteOf(r.ms),
      ms: r.ms,
      price: row.price,
      quantity: row.quantity,
      fee: row.feesTotal,
      pnl: row.pnl,
      orderType: row.orderType,
      order: [r.image, r.index],
      option,
      ...csvLotOf(row),
    } satisfies OptionFill & Fill);
    source.push(r);
  }

  /** 記録済みの見分けに使う銘柄（足す銘柄も名前から物と大きさが分かる） */
  const known = [...instruments, ...adds.values()];

  const match = matchFills(fills);
  for (const ref of match.orphans) {
    const f = fills[ref] as OptionFill;
    loose.push({ group: f.group, ms: f.ms, reason: 'orphanClose' });
  }
  // 範囲の終わりが無い（時刻の読める行が無い）ときは満期を判断しない = 決済の無い足はすべて保有中
  const legs = legsOfMatch(match, fills, input.rangeEnd ?? Number.NEGATIVE_INFINITY);
  const base = groupLegs(legs);
  /** 決済の行ごとの足の本数（分けた後にその行の足がすべて同じポジションにあるか） */
  const legsPerClose = new Map<number, number>();
  for (const l of legs)
    if (l.close !== null) legsPerClose.set(l.close, (legsPerClose.get(l.close) ?? 0) + 1);

  // 組めない行をポジションに吸わせる（足が欠けているかもしれない）
  const gap = new Set<FillPosition>();
  for (const x of loose) {
    const mates = base.filter((p) => p.group === x.group);
    const hits =
      x.ms === null
        ? mates
        : mates.filter(
            (p) => p.start <= minuteOf(x.ms as number) && minuteOf(x.ms as number) <= p.end,
          );
    if (hits.length === 0) counts[x.reason]++;
    for (const p of hits) gap.add(p);
  }

  const groupByKey = new Map([...groups.values()].map((g) => [g.key, g]));
  const legId = (l: FillLeg) => {
    const open = source[l.open] as OptionRowIn;
    const close = l.close === null ? null : (source[l.close] as OptionRowIn);
    return `${rowId(open)}:${close === null ? 'x' : rowId(close)}`;
  };

  // 取り込める形のポジション（保有中・欠け・11 本以上・一覧に無いを除く）
  const work: Work[] = [];
  for (const p of base) {
    const g = groupByKey.get(p.group) as Group;
    if (p.legs.some((l) => l.kind === 'held')) {
      counts.optionHeld++;
      continue;
    }
    if (gap.has(p)) {
      counts.optionGap++;
      continue;
    }
    if (bundleLegs(p.legs).length > MAX_LEGS) {
      counts.optionTooMany++;
      continue;
    }
    if (g.instrument === undefined) {
      counts.unlisted++;
      if (!unlistedNames.includes(g.name)) unlistedNames.push(g.name);
      continue;
    }
    const first = source[(p.legs[0] as FillLeg).open] as OptionRowIn;
    work.push({
      id: `opt-${rowId(first)}`,
      group: p.group,
      legs: [...p.legs],
      root: exitOf(p.legs),
    });
  }
  work.sort((a, b) => a.root - b.root);

  // 本文は Work ごとに 1 回だけ組む（足を差し替えたら組み直す。入れる先を探すたびに組み直さない）
  const builtOf = new Map<Work, { readonly legs: FillLeg[]; readonly built: Built }>();
  const build = (w: Work): Built => {
    const hit = builtOf.get(w);
    if (hit !== undefined && hit.legs === w.legs) return hit.built;
    const built = bodyOf(
      w.legs,
      groupByKey.get(w.group)?.instrument as InstrumentRecord,
      source,
      legsPerClose,
      input,
    );
    builtOf.set(w, { legs: w.legs, built });
    return built;
  };
  /** 本文ごとの importable の答え（台帳を使い始める前にだけ聞くので、足が変わらなければ同じ。#450 のレビュー F7） */
  const importableOf = new Map<Built, boolean>();
  /** 候補になるか（記録済みでない・取引の欄の誤りが無い）。入れる先の「次のポジション」は候補の中で探す */
  const importable = (w: Work): boolean => {
    const b = build(w);
    const hit = importableOf.get(b);
    if (hit !== undefined) return hit;
    const ok =
      b.errors.length === 0 &&
      findRecorded(input.recorded, b.body as KeyRecord, known).state !== 'all';
    importableOf.set(b, ok);
    return ok;
  };
  const nextOf = (i: number): number => {
    const w = work[i] as Work;
    return work.findIndex((x, k) => k > i && x.group === w.group && importable(x));
  };

  // 直す操作を順に当てる（指す先が無い・できない操作は飛ばす）
  for (const e of input.edits) {
    const i = work.findIndex((w) => w.id === e.position);
    const w = work[i];
    if (w === undefined) continue;
    if (e.kind === 'split') {
      const bundles = bundleLegs(w.legs);
      const leg = bundles.find((b) => legId(b[0] as FillLeg) === e.leg);
      if (leg === undefined || bundles.length < 2) continue;
      w.legs = w.legs.filter((l) => !leg.includes(l));
      work.splice(i + 1, 0, { id: `${w.id}~${e.leg}`, group: w.group, legs: leg, root: w.root });
    } else {
      const j = nextOf(i);
      const next = work[j];
      if (next === undefined || bundleLegs([...w.legs, ...next.legs]).length > MAX_LEGS) continue;
      w.legs = [...w.legs, ...next.legs].sort(compareLegs);
      work.splice(j, 1);
    }
  }

  const candidates: PositionCandidate[] = [];
  const exitTimes: number[] = [];
  // 候補の「次のポジション」は記録済みを使う前に決める（使った後の数で候補を数え直さない）
  const nexts = work.map((_, i) => nextOf(i));
  // 足がすべて記録済みのポジションを先に引く（一部だけ重なるポジションに、先に使わせない）
  const done = new Set<Work>();
  for (const w of work) {
    const { body, bundles } = build(w);
    // 同じ足を含む保存済みのポジションの決済の時点は、この足の決済と違うことがある（別の足と 1 件になっている）ので、広めに読む
    for (const [l] of bundles)
      if (l) exitTimes.push(l.entry.time, (l.exit?.time ?? 0) + MIXED_EXIT_MARGIN);
    const hit = findRecorded(input.recorded, body as KeyRecord, known);
    if (hit.state !== 'all') continue;
    takeRecorded(input.recorded, hit);
    counts.recorded++;
    done.add(w);
  }
  work.forEach((w, seq) => {
    if (done.has(w)) return;
    const instrument = groupByKey.get(w.group)?.instrument as InstrumentRecord;
    const built = build(w);
    if (built.errors.length > 0) {
      counts.invalid++;
      for (const f of built.errors) invalidFields.add(f);
      return;
    }
    const hit = findRecorded(input.recorded, built.body as KeyRecord, known);
    takeRecorded(input.recorded, hit);
    const next = work[nexts[seq] as number];
    const awaiting = awaitingOf(instrument);
    candidates.push({
      kind: 'position',
      id: w.id,
      instrumentId: instrument.id,
      body: built.body,
      sort: [w.root, seq],
      ...(awaiting ? { awaiting: 'multiplier' as const } : {}),
      ...(hit.state === 'part'
        ? { overlap: true as const }
        : takeElsewhere(input.elsewhere, built.body as KeyRecord, known)
          ? { elsewhere: true as const }
          : {}),
      view: {
        name: instrument.name,
        // 足の行の値と鍵は同じ並び（bodyOf がまとめた bundles）から取る
        legs: (built.body.legs ?? []).map((l, n) => ({
          key: legId(built.bundles[n]?.[0] as FillLeg),
          optionType: l.optionType,
          contractMonth: l.contractMonth,
          strike: l.strike,
          side: l.side,
          quantity: l.quantity,
          entry: l.entry.price,
          exit: l.exit.price,
          expired: l.exit.kind === 'expired',
          entryTime: l.entry.time as number,
          exitTime: l.exit.time as number,
          ...(hit.legs[n] ? { recorded: true as const } : {}),
        })),
        start: built.body.entries[0].time as number,
        exit: built.exit,
        expiry: built.body.exit.orderType === 'expiry',
        // 乗数を待っている間は損益を出さない（満期で消えた足の損益が乗数で決まる）
        pnl: awaiting ? null : built.pnl,
        currency: built.currency,
        canSplit: built.bundles.length >= 2,
        next:
          next === undefined
            ? null
            : {
                id: next.id,
                start: (next.legs[0] as FillLeg).entry.time,
                legs: build(next).bundles.length,
                tooMany: bundleLegs([...w.legs, ...next.legs]).length > MAX_LEGS,
              },
      },
    });
  });

  return {
    candidates,
    counts,
    unlistedNames,
    invalidFields: (['legs', 'pnlYen', 'feeYen'] as const).filter((f) => invalidFields.has(f)),
    exitTimes,
    additions,
  };
}

/** 同じ約定の分割をまとめた並び → 保存の形の足（l1 から）。価格の読めない足は価格 NaN（誤りで止める） */
function legsOf(bundles: readonly (readonly FillLeg[])[]): Leg[] {
  const firsts = bundles.map((b) => ({ ...(b[0] as FillLeg), quantity: bundleQuantity(b) }));
  return firsts.map((l, i) => ({
    id: `l${i + 1}`,
    optionType: l.optionType,
    contractMonth: l.contractMonth,
    strike: l.strike,
    side: l.side,
    quantity: l.quantity,
    entry: { price: l.entry.price ?? Number.NaN, time: l.entry.time },
    exit: {
      price: l.exit?.price ?? Number.NaN,
      time: l.exit?.time as number,
      kind: l.kind === 'expired' ? 'expired' : 'closed',
    },
  }));
}

/** 決済の時点（C54。満期で消滅・保有中を除いた足の組でも同じ関数） */
function exitOf(legs: readonly FillLeg[]): number {
  const saved = legsOf(bundleLegs(legs));
  return positionExitPoint(saved)?.time ?? Math.max(...saved.map((l) => l.exit.time ?? 0));
}

const validLegPrice = (p: number) => Number.isFinite(p) && p >= 0 && p <= MAX_ABS;

interface Built {
  readonly body: PendingTradeRecord;
  /** 本文の足（body.legs）と同じ並びの、足ごとの約定の組（足の鍵を取る） */
  readonly bundles: readonly (readonly FillLeg[])[];
  readonly errors: DraftField[];
  readonly exit: number;
  readonly pnl: number | null;
  readonly currency: string;
}

/** ポジション 1 件の本文と見え方の材料 */
function bodyOf(
  legsIn: readonly FillLeg[],
  instrument: InstrumentRecord,
  source: readonly OptionRowIn[],
  legsPerClose: ReadonlyMap<number, number>,
  ctx: Pick<OptionBuildInput, 'instruments' | 'accounts' | 'accountId'>,
): Built {
  const sorted = [...legsIn].sort(compareLegs);
  const bundles = bundleLegs(sorted);
  const legs = legsOf(bundles);
  const errors: DraftField[] = [];
  if (
    legs.some(
      (l) => !validLegPrice(l.entry.price) || !validLegPrice(l.exit.price) || l.strike > MAX_ABS,
    )
  )
    errors.push('legs');
  const point = positionExitPoint(legs);
  const pointLeg =
    point === undefined ? undefined : bundles[legs.findIndex((l) => l.id === point.legId)]?.[0];
  const pointRow =
    pointLeg === undefined || pointLeg.close === null ? undefined : source[pointLeg.close];
  const fromStatement: ExitOrderType | undefined = pointRow?.row.orderType;
  const orderType = positionExitOrderType(legs, fromStatement);
  const exitTime = point?.time ?? Math.max(...legs.map((l) => l.exit.time ?? 0));
  const stop = orderType === 'stop';

  const snapshot = snapshotOf(
    { instruments: ctx.instruments, accounts: ctx.accounts },
    instrument,
    ctx.accountId,
  );
  const currency = accountCurrencyOf(snapshot);
  // 損益と手数料: 組んだ行（新規と決済）の通貨がすべて口座に合い、決済の行の足がすべてこのポジションにあるときだけ
  const closes = [...new Set(sorted.flatMap((l) => (l.close === null ? [] : [l.close])))];
  const opens = [...new Set(sorted.map((l) => l.open))];
  const rows = [...opens, ...closes].map((ref) => (source[ref] as OptionRowIn).row);
  const money = rows.every(
    (r) => pnlFillOf(r.pnlCurrency, currency, '', instrument.priceCurrency).fills,
  );
  const whole = closes.every(
    (ref) => sorted.filter((l) => l.close === ref).length === legsPerClose.get(ref),
  );
  // 決済した足の分（決済の行の手数料 + 足の新規の分）と、満期で消えた・保有中の足の新規の分
  const closedFeeParts = [
    ...closes.map((ref) => (source[ref] as OptionRowIn).row.feesTotal),
    ...sorted.filter((l) => l.close !== null).map((l) => l.entryFee),
  ];
  const otherFeeParts = sorted.filter((l) => l.close === null).map((l) => l.entryFee);
  const read = (xs: readonly (number | null)[]): xs is number[] => xs.every((x) => x !== null);
  const sum = (xs: readonly number[]) => xs.reduce((a, x) => a + x, 0);
  const pnls = closes.map((ref) => (source[ref] as OptionRowIn).row.pnl);
  const pnl =
    money && whole && read(closedFeeParts) && closes.length > 0 && read(pnls) ? sum(pnls) : null;
  // 明細の損益があるポジションの手数料は決済した足の分だけ（設計書 4.7。明細の損益は決済した足の手数料を引いた額で、
  // positionNetYen が手数料を足して戻す。満期で消えた足の新規の手数料を入れると、手数料を除いた損益がその分大きくなる =
  // レビュー B1（#392））。明細の損益が無いポジション（満期だけなど）は、すべての足の手数料（損益 = 足の合計には足さない）
  const feeParts = pnl !== null ? closedFeeParts : [...closedFeeParts, ...otherFeeParts];
  const fee = money && whole && read(feeParts) ? sum(feeParts) : null;
  if (pnl !== null && Math.abs(pnl) > MAX_ABS) errors.push('pnlYen');
  if (fee !== null && (fee < 0 || fee > MAX_ABS)) errors.push('feeYen');

  const body: PendingTradeRecord = {
    status: 'closed',
    source: 'statement',
    pendingReview: true,
    instrumentId: instrument.id,
    ...(ctx.accounts.length >= 2 ? { accountId: ctx.accountId } : {}),
    lcBasis: 'chart',
    stopOrderPlaced: stop ? 'placed' : 'unanswered',
    entries: [{ quantity: 1, time: legs[0]?.entry.time as number }],
    exit: {
      time: exitTime,
      orderType,
      reason: stop ? 'lc' : 'other',
      gapSlip: 'unanswered',
    },
    ...(pnl === null ? {} : { statementPnlYen: pnl }),
    fees: fee === null ? [] : [{ amountYen: fee }],
    legs: legs as unknown as readonly [Leg, ...Leg[]],
  };
  // ポジションの損益（明細の損益 + 満期で消えた足、無ければ足の合計。4.7）。詳細の振り返り待ちのカードと同じ値
  const shown = errors.length > 0 ? null : (factPnlYen({ record: body, snapshot }) ?? null);
  return { body, bundles, errors, exit: exitTime, pnl: shown, currency };
}
