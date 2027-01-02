// 足のデータ（OHLCV。#365・設計書 4.9・C110）から描くチャートの純関数（振り返り待ちの答えの画面。#386・設計書 C112）。DOM・通信なし。
// - 応答の検査（GET /api/trades/{id}/bars）と取引の要約の検査
// - 今の下書きから描くのに要る事実（エントリー・決済の時刻と価格・向き・LC の線）と、描くか（範囲の式は API の bars.range_issues と同じ）
// - 印の足（開始がその時刻以前で最も遅い足）・押した足の安値 / 高値（R4）・見え方（1 本 8px・初めの位置・縦の目盛り・時刻の目盛り）
// - 読み上げの文と文言
// 価格は足の価格のまま（換算・丸めをしない）、時刻はエポックからのミリ秒、位置は CSS の px。時刻の表示は端末の時間帯（datetime.ts と同じ）
import { jstTimeOf } from '../../../core/date-only';
import { type BarsSummary, isPendingReview, type StoredTrade } from '../../../core/record';
import { type Side, TIMEFRAMES, type Timeframe } from '../../../core/trade';
import { badgeModel, type Tier } from './badge';
import type { FrameReason, FrameStates } from './bars-frames';
import { fromLocalInput } from './datetime';
import { formatPlain } from './format';
import { TIMEFRAME_NAME } from './reasons';
import type { Draft, DraftAction, DraftReading, Summary } from './record-form';
import { parseNum } from './record-form';
import { type RulerBand, rulerBands } from './ruler-view';

/** 足 1 本（応答の形。volume は任意で描かない） */
export interface Bar {
  readonly time: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume?: number;
}

/** 読み出した足のデータ（応答の検査を通った形） */
export interface BarsData {
  readonly timeframe: Timeframe;
  readonly symbol: string;
  readonly source?: string;
  readonly bars: readonly Bar[];
}

/** 足の本数の上限（API の bars.MAX_BARS と同じ） */
export const MAX_BARS = 5000;

const DAY_MS = 86_400_000;
/** 時間足の長さ（API の bars.TIMEFRAME_MS と同じ値。1w = 7 日・1M = 31 日） */
export const BAR_MS: Readonly<Record<Timeframe, number>> = {
  '1m': 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 3_600_000,
  '4h': 4 * 3_600_000,
  '1d': DAY_MS,
  '1w': 7 * DAY_MS,
  '1M': 31 * DAY_MS,
};

// ── 文言 ──

export const BARS_TITLE = '当時のチャート';
export const BARS_OUT_OF_RANGE =
  '足のデータがこの取引のエントリーの時刻を含まないため、チャートを描けません';
export const BARS_FAILED = '足のデータを読めませんでした';
export const BARS_LOADING = '足のデータを読み込んでいます…';
/** 画面を開いている間にチャートができたときの知らせ（読み上げに 1 回。#431） */
export const BARS_ARRIVED = 'チャートができました';
/** 見える知らせ（見出しの行の右端 = 回る印のあった所） */
export const BARS_ARRIVED_SHORT = 'できました';
/** 知らせを出しておく時間（ミリ秒） */
export const BARS_ARRIVED_MS = 2_600;
/** 値の出どころの「i」の題（#431・C128。出どころの名前と記号はここだけで言う = 見出しに出さない。#462・C140） */
export const BARS_SOURCE_LABEL = 'このチャートの値';
/** 手元の道具で付けた足の出どころ */
const ATTACHED = 'TradingView';
/** 取得元（足の source）ごとの説明。API に登録した取得元が抜けていないことは price-sources.json で突き合わせる（#463） */
const SOURCE_BODY: ReadonlyMap<string, string> = new Map([
  ['Hyperliquid', '暗号資産の取引所 Hyperliquid の、期限の無い先物の値で描いています。'],
  ['Dukascopy', 'スイスの銀行 Dukascopy が公開している値（売値）で描いています。'],
  ['BigQuery', 'BigQuery の表に保存した値で描いています。'],
]);
/** 値の意味が名前から分からない記号の 1 文（#432。VIX は指数そのものではない） */
const SYMBOL_NOTE: ReadonlyMap<string, string> = new Map([
  ['VOLIDXUSD', 'VIX 指数そのものではなく、期近の VIX 先物に近い値です。'],
]);
/** 先物・オプションの取引に、元の指数の値を当てる記号 → 画面の名前（API の chart_symbols.PROXY_TOLERANCE の物。#443・C137） */
const INDEX_NAME: ReadonlyMap<string, string> = new Map([
  ['xyz:JP225', '日経225'],
  ['JPNIDXJPY', '日経225'],
]);
/** 日経225 のオプションの IV の足の記号（API の chart_symbols.IV_SYMBOL。#484・C148） */
export const IV_SYMBOL = 'N225-IV30';
/**
 * 指数の値を当てる取引の種類: premium = 足を持たないオプション（記録の価格はプレミアムかもしれない）・vi = 日経平均VI の先物
 * （日経225 の足で値動きだけを見せる。#469・C143）・iv = 日経平均VI の先物（日経225 の IV の足。#484・C148）
 */
export type Derivative = 'future' | 'option' | 'premium' | 'vi' | 'iv';
/** 記録の価格を足の値と比べられない = イン・決済の時刻だけを示す */
const TIMES_ONLY: ReadonlySet<Derivative | null> = new Set(['premium', 'vi', 'iv']);

/**
 * 取引の種類（先物・オプションでなければ null。商品の形は記録したときの値）。日経平均VI の先物は、銘柄の名前を読む API の印で決める
 * （そのものの足が付いた取引には印が無い = ふつうの先物と同じ）
 */
export function derivativeOf(
  t: Pick<StoredTrade, 'record' | 'snapshot' | 'chartProxy'> | null,
): Derivative | null {
  if (t === null) return null;
  const form = t.snapshot?.instrument?.productForm;
  if (t.record.legs !== undefined) return 'option';
  if (form === 'option') return 'premium';
  if (t.chartProxy === 'nikkeivi') return 'vi';
  if (t.chartProxy === 'nikkeiviIv') return 'iv';
  return form === 'future' || t.record.contractMonth !== undefined ? 'future' : null;
}

/** 応答の chartProxy（知らない値は無いものとみなす） */
export const chartProxyOf = (v: unknown): StoredTrade['chartProxy'] =>
  v === 'nikkeivi' || v === 'nikkeiviIv' ? v : undefined;

/**
 * 図の題（無ければ BARS_TITLE）。日経平均VI の先物は、何の値動きかを「i」を開かなくても分かるように題で言う（C143。幅 360 の見出しの行に収まる短い形）。
 * 日経225 の先物・オプションは原資産そのものなので言わない
 */
export const barsTitle = (derivative: Derivative | null): string | undefined =>
  derivative === 'vi'
    ? 'チャート（日経225）'
    : derivative === 'iv'
      ? 'チャート（日経225 の IV）'
      : undefined;

/**
 * 見出しの行の題を、狭い列（幅 360〜390px）で見せない所と見せる所に分ける。IV の題だけは 1 行に収まらないので「日経225 の IV」だけを見せる
 * （読み上げは題の全体。#484）
 */
export function barsTitleParts(title: string): readonly { text: string; wide: boolean }[] {
  const m = title === barsTitle('iv') ? /^(.*（)(.*)(）)$/.exec(title) : null;
  if (!m) return [{ text: title, wide: false }];
  return m.slice(1).map((text, i) => ({ text, wide: i !== 1 }));
}

/** 足の値で決まる種類: IV の足は、取引の側の印によらず IV として描く（銘柄を後から直した取引でも、価格の目盛りにしない） */
const kindOf = (
  data: Pick<BarsData, 'symbol'>,
  derivative: Derivative | null,
): Derivative | null => (data.symbol === IV_SYMBOL ? 'iv' : derivative);

/** 足の値の単位（目盛り・読み出し・読み上げの数の後ろに付ける） */
export const barsUnit = (data: Pick<BarsData, 'symbol'>): string =>
  data.symbol === IV_SYMBOL ? '%' : '';

/** 取引した先物・オプションそのものではなく、指数の値で描いた足か。その指数の名前（違えば null） */
export function indexNameOf(
  data: Pick<BarsData, 'symbol' | 'source'>,
  given: Derivative | null,
): string | null {
  const derivative = kindOf(data, given);
  if (derivative === 'iv') return '日経225 の IV';
  // 日経平均VI の先物の印（API）は、日経225 の足が付いた取引だけ。手元の道具の先物の足（mini など）でも同じに扱う
  if (derivative === 'vi') return '日経225';
  if (derivative === null || !SOURCE_BODY.has(data.source ?? '')) return null;
  return INDEX_NAME.get(data.symbol) ?? null;
}

const DERIVATIVE_NOTE: Readonly<Record<Derivative, (name: string) => string>> = {
  future: (n) => `${n} の値で、取引した先物そのものの値ではないので、少しずれます。`,
  option: (n) =>
    `${n} の値で、オプションの価格ではありません。原資産の価格を入れていない取引は、イン・決済の時刻だけを線で示します。`,
  premium: (n) =>
    `${n} の値で、オプションの価格ではありません。記録した価格とは比べられないので、イン・決済の時刻だけを線で示します。`,
  vi: (n) =>
    `${n} の値動きで、日経平均VI の値ではありません。日経平均VI は、日経平均が下がると上がりやすい指数です。記録した価格とは比べられないので、イン・決済の時刻だけを線で示します。`,
  iv: () =>
    '日経225 のオプションの価格から計算した IV（残り 30 日・年率 %）の推移です。日経平均VI の先物の値段とは水準が少し違いますが、上がり下がりの向きは近いです。\n記録した価格とは比べられないので、イン・決済の時刻だけを線で示します。',
};

/** 「i」の文。公開の相場データなら、どこの何の値か・証券会社の値との違い。ほかは出どころと記号だけ */
export function barsSourceBody(
  data: Pick<BarsData, 'symbol' | 'source'>,
  given: Derivative | null = null,
  /** 足を押して LC に入れられる画面か（入る値も指数の値だと言う） */
  pick = false,
): string {
  const derivative = kindOf(data, given);
  const body = SOURCE_BODY.get(data.source ?? '');
  const index = indexNameOf(data, derivative);
  const note = derivative !== null && index !== null ? DERIVATIVE_NOTE[derivative](index) : '';
  if (body === undefined) {
    const from = data.source === ATTACHED ? `${ATTACHED} のデータ` : '取り込んだ足のデータ';
    return `${note}${from}で描いています。記録した損益と判定には使いません。データの記号は ${data.symbol} です。`;
  }
  if (derivative === 'iv') {
    return `${note}\n${body}記録した損益と判定には使いません。データの記号は ${data.symbol} です。`;
  }
  const lc =
    pick && note !== ''
      ? `チャートから LC に入る値も${index} の値です。取引した価格に合わせて直せます。`
      : '';
  return `${note}${lc}${body}${SYMBOL_NOTE.get(data.symbol) ?? ''}証券会社の値とは少し違うことがあります。記録した損益と判定には使いません。データの記号は ${data.symbol} です。`;
}

/** 「i」の中の、十字線の使い方（どの画面の図も同じ。C164） */
export const BARS_CROSS_INFO =
  '長押しすると十字線が表示され、その足の値を読めます。指を離しても残り、線をつかむと動かせます。もう一度タップすると消えます。マウスでは、指した所に表示されます。';

/** 押す面の読み上げの名前 */
export const BARS_SURFACE_LABEL =
  '当時のチャート。← → で足を選び、Enter で安値か高値を LC に入れます。＋ と − で時間の範囲を変えます';
/** 見るだけの押す面の読み上げの名前（取引の詳細。LC に入れることを言わない。#387・C113） */
export const barsViewSurfaceLabel = (title: string) =>
  `${title}。← → で足を選ぶと、その足の時刻と高値・安値を読み上げます。＋ と − で時間の範囲を変えます`;
/** 全画面で開くボタン（#447） */
export const barsFullLabel = (title: string) => `${title}を全画面で見る`;
export const BARS_FULL_LABEL = barsFullLabel(BARS_TITLE);
/** 印の札（時刻の帯と価格の帯） */
export const MARK_TAG = { entry: 'イン', exit: '決済' } as const;

/**
 * 見える 1 行（LC を選ぶ操作の案内。ui-guidelines P1 の「いま決める 1 行」）: 指 = 長押しの十字線・マウス = クリック（#492・C152）。
 * どちらを出すかは CSS（hover のできる端末か）
 */
export const BARS_HINT = {
  touch: '長押しの十字線の価格が LC に入ります。線は動かせ、タップで消えます',
  mouse: 'クリックした所の価格が LC に入ります',
} as const;

const isTimeframe = (v: unknown): v is Timeframe =>
  typeof v === 'string' && (TIMEFRAMES as readonly string[]).includes(v);
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isTime = (v: unknown): v is number => isFiniteNum(v) && Number.isInteger(v);

/** 取引の要約 bars の形を確かめる（形が違えば null = 要約なしと同じ。描かない） */
export function parseBarsSummary(t: Pick<StoredTrade, 'bars'> | null): BarsSummary | null {
  const b = t?.bars as unknown;
  if (typeof b !== 'object' || b === null) return null;
  const s = b as Record<string, unknown>;
  if (!isTimeframe(s.timeframe) || !isTime(s.firstTime) || !isTime(s.lastTime)) return null;
  if (!isTime(s.count) || (s.count as number) < 1) return null;
  return {
    timeframe: s.timeframe,
    count: s.count as number,
    firstTime: s.firstTime as number,
    lastTime: s.lastTime as number,
  };
}

/**
 * 足の読み出しの応答の検査（API の bars.bars_response の形）: 時間足は 9 つ・記号は文字・出どころは任意の文字・足は 1〜5,000 本・
 * 時刻は整数で昇順・価格は有限・高値 ≥ 始値・終値・安値 ≤ 始値・終値。外れたら null（= 読めなかった）
 */
export function parseBarsResponse(json: unknown): BarsData | null {
  if (typeof json !== 'object' || json === null) return null;
  const o = json as Record<string, unknown>;
  if (!isTimeframe(o.timeframe) || typeof o.symbol !== 'string') return null;
  if (o.source !== undefined && typeof o.source !== 'string') return null;
  const rows = o.bars;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > MAX_BARS) return null;
  const bars: Bar[] = [];
  let prev = Number.NEGATIVE_INFINITY;
  for (const r of rows) {
    if (typeof r !== 'object' || r === null) return null;
    const b = r as Record<string, unknown>;
    const { time, open, high, low, close } = b;
    if (!isTime(time) || time <= prev) return null;
    if (!isFiniteNum(open) || !isFiniteNum(high) || !isFiniteNum(low) || !isFiniteNum(close))
      return null;
    const [op, hi, lo, cl] = [open, high, low, close];
    if (hi < Math.max(op, cl) || lo > Math.min(op, cl)) return null;
    if (b.volume !== undefined && !isFiniteNum(b.volume)) return null;
    prev = time;
    bars.push({ time, open: op, high: hi, low: lo, close: cl });
  }
  return {
    timeframe: o.timeframe,
    symbol: o.symbol,
    ...(typeof o.source === 'string' && o.source !== '' ? { source: o.source } : {}),
    bars,
  };
}

// ── 今の下書きの事実 ──

/** 描くのに要る今の下書きの事実（時刻はミリ秒・価格は読めたときだけ） */
export interface DraftFacts {
  readonly entries: readonly { readonly time?: number; readonly price?: number }[];
  readonly exit: { readonly time?: number; readonly price?: number };
  readonly side: Side | null;
  /** 足を持つ取引（オプションのポジション。向きは LC の側で決まる = C47） */
  readonly option: boolean;
  /** LC の横線の値（空・「LC なし」・「最大損失まで」・読めない値なら null） */
  readonly lc: number | null;
}

const numOf = (raw: string): number | undefined => {
  const r = parseNum(raw);
  return r.ok ? r.value : undefined;
};

/**
 * 今の下書き → 描くのに要る事実。エントリーは保存済みのエントリー（#378 の read.fixedEntries）があればそれ、1 つなら欄が開いたときの
 * ままで保存済みの時刻があれば保存済みの時刻（秒を保つ = edit-form.ts の mergeRecord と同じ見方）、直していれば欄の時刻。決済も同じ
 */
export function draftFacts(s: {
  readonly draft: Draft;
  readonly initial: Draft;
  readonly read: Pick<DraftReading, 'fixedEntries' | 'option' | 'dayFields'>;
  readonly trade: Pick<StoredTrade, 'record'> | null;
}): DraftFacts {
  const { draft: d, initial, read, trade } = s;
  const saved = trade?.record;
  const e0 = saved?.entries[0];
  const entries = read.fixedEntries
    ? read.fixedEntries.map((e) => ({
        ...(e.time === undefined ? {} : { time: e.time }),
        price: e.price,
      }))
    : [
        (() => {
          const time =
            d.entryTime === initial.entryTime && e0?.time !== undefined
              ? e0.time
              : fromLocalInput(d.entryTime);
          const price = numOf(d.entryPrice);
          return {
            ...(time === undefined ? {} : { time }),
            ...(price === undefined ? {} : { price }),
          };
        })(),
      ];
  // 日付だけの決済（#393・C118）: 時・分が空なら決済の印を描かない（日の終わりは作った時刻）。入れたらその日付の日本時間の時刻
  const exitDay = read.dayFields?.exit;
  const exitTime =
    exitDay !== undefined
      ? jstTimeOf(exitDay, (d.exitClock ?? '').trim())
      : d.exitTime === initial.exitTime && saved !== undefined
        ? saved.exit.dateOnly === true
          ? undefined
          : saved.exit.time
        : fromLocalInput(d.exitTime);
  const exitPrice = numOf(d.exitPrice);
  const lc = d.lcNone || d.lcMaxLoss ? undefined : numOf(d.lc);
  return {
    entries,
    exit: {
      ...(exitTime === undefined ? {} : { time: exitTime }),
      ...(exitPrice === undefined ? {} : { price: exitPrice }),
    },
    side: d.side,
    option: read.option !== undefined,
    lc: lc ?? null,
  };
}

/**
 * 保存した記録 → 描くのに要る事実（取引の詳細。#387・C113）: エントリー・決済は保存した時刻と価格（価格の無い振り返り待ち = C108
 * は価格なし）、向きは保存した向き（無ければ null）、LC の線は保存した LC の価格だけ（振り返り待ち・「LC なし」= 鍵なし・
 * 「最大損失まで」は null。LC を広げた後の値 lcMove.after は描かない）
 */
export function storedFacts(trade: Pick<StoredTrade, 'record'>): DraftFacts {
  const r = trade.record;
  const lc = isPendingReview(r) || r.riskPlan === 'maxLoss' ? undefined : r.lc;
  const finite = (v: number | undefined) => (v !== undefined && Number.isFinite(v) ? v : undefined);
  const pointOf = (p: { readonly time?: number; readonly price?: number }) => {
    const time = p.time;
    const price = finite(p.price);
    return {
      ...(time === undefined || !Number.isFinite(time) ? {} : { time }),
      ...(price === undefined ? {} : { price }),
    };
  };
  return {
    entries: r.entries.map(pointOf),
    // 日付だけの決済（#393・C118）は時刻を持たない = 決済の印を描かない（日の終わりは作った時刻。価格の札も出さない）
    exit: r.exit.dateOnly === true ? {} : pointOf(r.exit),
    side: r.side ?? null,
    option: r.legs !== undefined,
    lc: finite(lc) ?? null,
  };
}

/** 足を読むか（取引の詳細・編集・答えの画面の hook の層）: 要約の形が正しい取引だけ、その ID。無ければ null（足の入口へ要求しない） */
export function barsLoadTarget(trade: Pick<StoredTrade, 'id' | 'bars'> | null): string | null {
  return trade !== null && parseBarsSummary(trade) !== null ? trade.id : null;
}

/** 取引の詳細で当時の足に渡す取引（読めた取引だけ。読み込み中・見つからない = null = 読まない） */
export function detailBarsTrade<T>(state: {
  readonly phase: string;
  readonly trade?: T;
}): T | null {
  return state.phase === 'ready' && state.trade !== undefined ? state.trade : null;
}

/**
 * 編集の画面で当時の足に渡す取引: 直せない取引（blocked = 振り返り待ちは答えの画面へ置き換える・ほかは理由の 1 行の画面）は
 * null（足を読まない）
 */
export function editBarsTrade<T>(state: {
  readonly phase: string;
  readonly trade: T | null;
}): T | null {
  return state.phase === 'blocked' ? null : state.trade;
}

/** 最初のエントリーの時刻（時刻のあるエントリーの最小。無ければ undefined） */
export function firstEntryTime(f: Pick<DraftFacts, 'entries'>): number | undefined {
  let min: number | undefined;
  for (const e of f.entries)
    if (e.time !== undefined && (min === undefined || e.time < min)) min = e.time;
  return min;
}

/**
 * 描くか（R1）: 最初の足の開始 ≤ 最初のエントリー ＜ 最後の足の開始 + 時間足の長さ（API の bars.range_issues と同じ式）。
 * 時刻が無い・読めないときも outOfRange
 */
export function barsAvailability(
  bars: readonly Bar[],
  timeframe: Timeframe,
  facts: Pick<DraftFacts, 'entries'>,
): 'draw' | 'outOfRange' {
  const t = firstEntryTime(facts);
  const first = bars[0];
  const last = bars[bars.length - 1];
  if (t === undefined || !first || !last) return 'outOfRange';
  return first.time <= t && t < last.time + BAR_MS[timeframe] ? 'draw' : 'outOfRange';
}

/**
 * その時刻を含む足（開始がその時刻以前で最も遅い足）の位置。最初の足より前・最後の足の終わり以後は null（二分探索）
 */
export function barIndexAt(
  bars: readonly Bar[],
  timeframe: Timeframe,
  time: number,
): number | null {
  const first = bars[0];
  const last = bars[bars.length - 1];
  if (!first || !last || time < first.time || time >= last.time + BAR_MS[timeframe]) return null;
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((bars[mid] as Bar).time <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * 当時の足に重ねる物差しの帯（#415 R5・設計書 C123）: 帯の区間（ruler-view.ts の rulerBands）と判定の段（越えた帯の色。判定のカードと
 * 同じ badgeModel の段）
 */
export interface BarsBands {
  readonly items: readonly RulerBand[];
  readonly tier: Tier;
}

/**
 * 帯を描くか（R5）: その画面の判定のカードが LC の物差しを出しているとき（shown）だけ、物差しの区間と 1 対 1 の帯。shown は画面ごとに
 * 判定のカードと同じ式（答え・編集 = 判定が出ている = 答えがそろった後。詳細 = 単独の判定のカードを出す取引）。帯が 0 本なら null
 */
export function barsBandsOf(
  summary: Pick<Summary, 'ruler' | 'judgment'>,
  shown: boolean,
): BarsBands | null {
  if (!shown) return null;
  const items = rulerBands(summary.ruler);
  if (items.length === 0) return null;
  return { items, tier: badgeModel(summary.judgment?.grade ?? null).tier };
}

/** 帯の rect のクラス（越えた帯は判定の段が崩れ・極悪のときだけ段の塗り = `bars__band--<段>`。計画の帯はいつも無彩色） */
export function bandClass(kind: RulerBand['kind'], tier: Tier): string {
  const t = kind === 'over' && (tier === 'break' || tier === 'worst') ? ` bars__band--${tier}` : '';
  return `bars__band bars__band--${kind}${t}`;
}

/**
 * 保有した区間の横の範囲（px。スクロールの svg の中）: 足の番号 from〜to の足の外の辺（from の左〜to の右）。保有の面と物差しの帯が
 * 同じ座標から出す（#415 のデザインレビュー 6。辺が 1 本にそろう）
 */
export function spanX(
  from: number,
  to: number,
  pitch: number = BAR_PITCH,
): { readonly x: number; readonly width: number } {
  return { x: from * pitch, width: (Math.max(from, to) - from + 1) * pitch };
}

/**
 * LC を初めて越えた足（from〜to の中で、below = 安値が LC より下・above = 高値が LC より上の最初の足。無ければ null）。
 * 越えた帯の左の辺と「切るはずだった足」の印（#415 のデザインレビュー 2）
 */
export function firstCrossIndex(
  bars: readonly Bar[],
  from: number,
  to: number,
  lc: number,
  dir: 'below' | 'above',
): number | null {
  for (let i = Math.max(0, from); i <= Math.min(bars.length - 1, to); i++) {
    const b = bars[i] as Bar;
    if (dir === 'below' ? b.low < lc : b.high > lc) return i;
  }
  return null;
}

/** 帯の札を帯の中に置くのに要る高さ（px。--fs-xs の 1 行 + 上下の余白） */
export const BAND_LABEL_ROOM = 14;
/** 札の左の余白（px） */
const BAND_LABEL_INSET = 4;
/** 保有の区間がこれより狭い（px）か、足 2 本までなら札を出さない（イン・決済の足に重なって読めない） */
const BAND_LABEL_NARROW = 40;

export interface BandGeometry {
  /** 面（図の中で切った矩形。最低 1px の高さ） */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** 辺の線（計画 = 上下の辺・越えた = 外側 = 決済の辺。図の外で切られた辺は描かない） */
  readonly edges: readonly number[];
  /** 札「−1R」/「1.2R 超え」の位置（文字の縦の中心）。保有の区間が狭ければ無し（足に重なる。LC の札と判定のカードが言う。#441） */
  readonly label?: { readonly x: number; readonly y: number; readonly text: string };
  /** 越えた帯の LC を初めて越えた足の印（LC の線の上。図の外なら無し） */
  readonly mark?: { readonly x: number; readonly y: number };
}

/**
 * 帯の形（px。スクロールの svg の中）: 横 = 保有の区間（最初のエントリーの足〜決済の足。決済の印が無ければ最後の足まで。越えた帯は LC を
 * 初めて越えた足から）、縦 = 価格の区間を図の中（top〜bottom）で切る。エントリーの足が無い・決済 ＜ エントリー・区間が全部図の外なら null
 * （値幅は帯で広げない = LC と同じ）。札は計画 = LC の辺・越えた = 外側の辺の内側に置き、帯が低くて入らなければその辺の外（計画はインの辺の外）
 */
export function bandGeometry(
  band: RulerBand,
  model: Pick<BarsChartModel, 'entryIndex' | 'exit'>,
  bars: readonly Bar[],
  yOfPrice: (price: number) => number,
  top: number,
  bottom: number,
  pitch: number = BAR_PITCH,
): BandGeometry | null {
  const n = bars.length;
  const from = model.entryIndex;
  if (from === null || n <= 0) return null;
  const to = model.exit ? model.exit.index : n - 1;
  if (to < from) return null;
  const cross =
    band.kind === 'over'
      ? (firstCrossIndex(bars, from, to, band.lc, band.far < band.lc ? 'below' : 'above') ?? to)
      : from;
  const start = band.kind === 'over' ? cross : from;
  const { x, width } = spanX(start, to, pitch);
  const rawTop = yOfPrice(band.hi);
  const rawBottom = yOfPrice(band.lo);
  if (!(rawBottom >= top && rawTop <= bottom)) return null;
  const clamp = (v: number) => Math.min(bottom, Math.max(top, v));
  const y1 = clamp(rawTop);
  const height = Math.max(1, clamp(rawBottom) - y1);
  const inPlot = (v: number) => v >= top && v <= bottom;
  const lcY = yOfPrice(band.lc);
  const farY = yOfPrice(band.far);
  const edges = (band.kind === 'plan' ? [rawTop, rawBottom] : [farY]).filter(inPlot);
  // 札: 計画は LC の辺・越えた帯は外側（決済）の辺。toward = 帯の内側へ向かう符号（+ = 下）
  const edgeY = band.kind === 'plan' ? lcY : farY;
  const otherY = band.kind === 'plan' ? farY : lcY;
  const toward = otherY > edgeY ? 1 : -1;
  const half = BAND_LABEL_ROOM / 2;
  const fits = Math.abs(rawBottom - rawTop) >= BAND_LABEL_ROOM;
  const ly = fits
    ? edgeY + toward * half
    : band.kind === 'plan'
      ? otherY + toward * half
      : edgeY - toward * half;
  const label = {
    x: x + BAND_LABEL_INSET,
    y: Math.min(bottom - half, Math.max(top + half, ly)),
    text: band.label,
  };
  const roomy = to - from >= 2 && spanX(from, to, pitch).width >= BAND_LABEL_NARROW;
  const markX = (cross + 0.5) * pitch;
  return {
    x,
    y: y1,
    width,
    height,
    edges,
    ...(roomy ? { label } : {}),
    ...(band.kind === 'over' && inPlot(lcY) ? { mark: { x: markX, y: lcY } } : {}),
  };
}

/** 印（足の位置と、価格が読めればその価格） */
export interface BarMark {
  readonly index: number;
  readonly price?: number;
}

export interface BarsChartModel {
  /** エントリーごとの印（時刻が無い・範囲の外のエントリーは除く） */
  readonly entries: readonly BarMark[];
  /** 決済の印（決済の時刻が最後の足の終わり以後・読めなければ null） */
  readonly exit: BarMark | null;
  /** LC の横線の値 */
  readonly lc: number | null;
  /** 最初のエントリーの足の位置（初めの見え方・キーで選ぶ最初の足） */
  readonly entryIndex: number | null;
}

const markOf = (
  bars: readonly Bar[],
  tf: Timeframe,
  p: { readonly time?: number; readonly price?: number },
): BarMark | null => {
  if (p.time === undefined) return null;
  const index = barIndexAt(bars, tf, p.time);
  if (index === null) return null;
  return p.price === undefined ? { index } : { index, price: p.price };
};

/** 描く印（R3） */
export function barsChartModel(
  bars: readonly Bar[],
  timeframe: Timeframe,
  facts: DraftFacts,
): BarsChartModel {
  const entries = facts.entries
    .map((e) => markOf(bars, timeframe, e))
    .filter((m): m is BarMark => m !== null);
  const t = firstEntryTime(facts);
  return {
    entries,
    exit: markOf(bars, timeframe, facts.exit),
    lc: facts.lc,
    entryIndex: t === undefined ? null : barIndexAt(bars, timeframe, t),
  };
}

/**
 * 押した足の LC に入れる値（R4）: 足を持たない取引は L = 安値・S = 高値。足を持つ取引（と向きの無い取引）は、押した足の終値が
 * 基準の価格（読める「イン（原資産）」、無ければ最初のエントリーの足の終値）以下なら安値、上なら高値。基準も無ければ安値。
 * 値は足の値そのまま（丸めない）
 */
export function pickLcValue(
  bar: Bar,
  facts: Pick<DraftFacts, 'side' | 'option' | 'entries'>,
  entryBar: Bar | null,
): { readonly value: number; readonly which: 'low' | 'high' } {
  if (!facts.option && facts.side !== null) {
    return facts.side === 'S'
      ? { value: bar.high, which: 'high' }
      : { value: bar.low, which: 'low' };
  }
  const base = facts.entries[0]?.price ?? entryBar?.close;
  if (base === undefined || bar.close <= base) return { value: bar.low, which: 'low' };
  return { value: bar.high, which: 'high' };
}

/** 押した足 → LC の欄を書き換える操作（手で打ったのと同じ道 = record-form.ts の applyDraft。「LC なし」「最大損失まで」が外れる） */
export function lcActionOf(
  data: Pick<BarsData, 'bars' | 'timeframe'>,
  index: number,
  facts: DraftFacts,
): { readonly action: DraftAction; readonly value: number; readonly which: 'low' | 'high' } | null {
  const bar = data.bars[index];
  if (!bar) return null;
  const entryAt = barsChartModel(data.bars, data.timeframe, facts).entryIndex;
  const entryBar = entryAt === null ? null : (data.bars[entryAt] ?? null);
  const { value, which } = pickLcValue(bar, facts, entryBar);
  return { action: { type: 'set', field: 'lc', value: formatPlain(value) }, value, which };
}

// ── 見え方（1 本 8px。横に動くのはチャートの入れ物の中だけ） ──

/** 足 1 本の幅の初めの値（px。体は 5px）。広げる・縮めると 2〜32px（bars-zoom.ts。#441） */
export const BAR_PITCH = 8;
export const BAR_BODY = 5;
/** 足 1 本の幅 → 体の幅（1〜20px） */
export const bodyWidthOf = (pitch: number) =>
  // 細い足は縁（1px）を含めて間が空くように、縁の分を引く
  pitch < 5
    ? Math.max(0.5, Math.round((pitch * 0.75 - 1) * 4) / 4)
    : Math.min(20, Math.round(pitch * 0.62));
/** 図の高さ（px。既定 = 縦・横の形。広い形は CSS の --bars-h = 280px を部品が測る）・足を描く上の余白・足を描く高さ・下の時刻の帯 */
export const CHART_H = 200;
export const PLOT_TOP = 8;
/** 下の時刻の帯の高さ（px） */
export const TIME_BAND = 28;
export const PLOT_H = CHART_H - PLOT_TOP - TIME_BAND;
/** 図の高さ → 足を描く高さ */
export const plotHOf = (chartH: number) => Math.max(40, chartH - PLOT_TOP - TIME_BAND);
/** 右の価格の目盛りの帯の幅（px。足はこの帯の下に入らないよう、入れ物の中身をこの分だけ広げる） */
export const AXIS_W = 52;
/** 描くのは見えている範囲 ± この本数だけ */
export const DRAW_MARGIN = 20;

/** 足の並びの横の長さ（px） */
export const plotWidthOf = (n: number, pitch: number = BAR_PITCH) => n * pitch;
/**
 * 初めの足 1 本の幅（オーナー「チャートの流れがわかる程度には」広く。#441）: 狭い図（見える幅 285px まで）は 95 本 = 4 時間足で
 * 2 週間強。広い図は幅 1px ごとに 0.12 本ずつ増やし、足も少しずつ太くする（560px で約 128 本・900px で約 169 本）
 */
export const startPitch = (viewW: number) =>
  viewW > 0 ? viewW / (95 + Math.max(0, viewW - 285) * 0.12) : BAR_PITCH;
/** 足の見える幅（入れ物の幅 − 価格の目盛りの帯） */
export const viewWidthOf = (width: number) => Math.max(0, width - AXIS_W);

/**
 * 初めのスクロールの位置: 最初のエントリーの足を窓の左から 70% の所に置き（前の足を後ろの足より多く見せる）、端で切る。
 * width は足の見える幅
 */
export function initialScroll(
  entryIndex: number,
  n: number,
  width: number,
  pitch: number = BAR_PITCH,
): number {
  const max = Math.max(0, plotWidthOf(n, pitch) - width);
  const s = Math.round(entryIndex * pitch + pitch / 2 - width * 0.7);
  return Math.min(max, Math.max(0, s));
}

/**
 * 見るだけ（取引の詳細。#387 のデザインレビュー）の初めのスクロールの位置: イン〜決済の区間と左右 3 本の余白が窓に収まれば区間の
 * 中心を窓の中心へ、収まらなければ決済の足（と右の余白 3 本）を窓の右端へ寄せる。決済が無ければ initialScroll（エントリーを左から
 * 70%）。端で切る
 */
export const SPAN_MARGIN_BARS = 3;
export function initialScrollSpan(
  entryIndex: number,
  exitIndex: number | null,
  n: number,
  width: number,
  pitch: number = BAR_PITCH,
): number {
  if (exitIndex === null || exitIndex < entryIndex)
    return initialScroll(entryIndex, n, width, pitch);
  const from = entryIndex - SPAN_MARGIN_BARS;
  const to = exitIndex + SPAN_MARGIN_BARS + 1;
  const max = Math.max(0, plotWidthOf(n, pitch) - width);
  const s =
    (to - from) * pitch > width
      ? to * pitch - width
      : Math.round(((from + to) / 2) * pitch - width / 2);
  return Math.min(max, Math.max(0, s));
}

/**
 * 押して LC の画面（答え・編集。#415・設計書 C123）の初めのスクロールの位置: イン〜決済の区間と左右 3 本の余白が窓に収まれば、
 * 決済の足と右の余白 3 本が窓の右端に入るまでエントリーを左から 70%（initialScroll）より右へずらす（70% のままで見えていればそのまま。
 * 収まるので、エントリーの前の 3 本はいつも見える）。収まらない・決済の印が無い・決済がエントリーより前なら initialScroll。端で切る。
 * 区間を中央にしない = 崩れの足はイン前後にあるので、エントリーの前の足を減らしすぎない
 */
export function initialScrollPick(
  entryIndex: number,
  exitIndex: number | null,
  n: number,
  width: number,
  pitch: number = BAR_PITCH,
): number {
  const base = initialScroll(entryIndex, n, width, pitch);
  if (exitIndex === null || exitIndex < entryIndex) return base;
  const from = entryIndex - SPAN_MARGIN_BARS;
  const to = exitIndex + SPAN_MARGIN_BARS + 1;
  if ((to - from) * pitch > width) return base;
  const max = Math.max(0, plotWidthOf(n, pitch) - width);
  return Math.min(max, Math.max(0, base, to * pitch - width));
}

/** 部品の初めのスクロールの位置: 押して LC（答え・編集）は initialScrollPick、見るだけ（取引の詳細）は initialScrollSpan（#415） */
export function barsStartScroll(
  mode: 'pick' | 'view',
  entryIndex: number,
  exitIndex: number | null,
  n: number,
  width: number,
  pitch: number = BAR_PITCH,
): number {
  return mode === 'view'
    ? initialScrollSpan(entryIndex, exitIndex, n, width, pitch)
    : initialScrollPick(entryIndex, exitIndex, n, width, pitch);
}

/**
 * 時刻の帯の札の x（入れ物の中身の座標）: 見えている印の札を、見える幅 [scroll + 半分, scroll + width − 半分] に収める（端で切れない）。
 * 見えていない印はそのまま
 */
export function clampTagX(x: number, halfW: number, scroll: number, width: number): number {
  if (x < scroll || x > scroll + width) return x;
  const lo = scroll + halfW;
  const hi = scroll + width - halfW;
  if (lo > hi) return x;
  return Math.min(hi, Math.max(lo, x));
}

/** 価格の帯の札の 1 枚（fixed = 動かさない札 = LC。動かすのはイン・決済） */
export interface AxisTagPos {
  readonly key: string;
  readonly y: number;
  readonly fixed?: boolean;
}

/** 札どうしの最小の間（px。札の高さ + 2） */
export const TAG_GAP = 18; // AXIS_TAG_HALF（8）× 2 + 2（定義が後ろにあるので値で持つ。テストが突き合わせる）

/**
 * 価格の帯の札を重ならないようにずらす（#387 のデザインレビュー）: 札は y の順のまま、隣との差が gap 以上になるよう動かせる札
 * （イン・決済）を離す方向へ押す。動かさない札（fixed = LC。1 枚まで）は線の位置のままで、その上の札は上へ・下の札は下へ押す。
 * [lo, hi] を越えた札は反対の端の側（いちばん上 / 下の札の外）へ回す。返すのは key → ずらした後の y
 */
export function stackTagYs(
  tags: readonly AxisTagPos[],
  lo: number,
  hi: number,
  gap: number = TAG_GAP,
): ReadonlyMap<string, number> {
  const clamp = (y: number) => Math.min(hi, Math.max(lo, y));
  const order = [...tags]
    .map((t) => ({ ...t, y: clamp(t.y) }))
    .sort((a, b) => a.y - b.y || (a.fixed ? -1 : b.fixed ? 1 : 0));
  const f = order.findIndex((t) => t.fixed === true);
  const ys = order.map((t) => t.y);
  const at = (i: number) => ys[i] as number;
  if (f >= 0) {
    for (let i = f - 1; i >= 0; i--) ys[i] = Math.min(at(i), at(i + 1) - gap);
    for (let i = f + 1; i < ys.length; i++) ys[i] = Math.max(at(i), at(i - 1) + gap);
    // 端を越えた動かせる札は、反対の側の外へ回す（LC が端の札のとき）
    for (let i = ys.length - 1; i > f; i--) if (at(i) > hi) ys[i] = Math.min(...ys) - gap;
    for (let i = 0; i < f; i++) if (at(i) < lo) ys[i] = Math.max(...ys) + gap;
    return new Map(order.map((t, i) => [t.key, clamp(at(i))]));
  }
  for (let i = 1; i < ys.length; i++) ys[i] = Math.max(at(i), at(i - 1) + gap);
  const last = ys.length - 1;
  if (last >= 0 && at(last) > hi) {
    ys[last] = hi;
    for (let i = last - 1; i >= 0; i--) ys[i] = Math.min(at(i), at(i + 1) - gap);
  }
  return new Map(order.map((t, i) => [t.key, at(i)]));
}

/** 見えている足の範囲（両端を含む。width は足の見える幅） */
export function visibleRange(
  scrollLeft: number,
  width: number,
  n: number,
  pitch: number = BAR_PITCH,
): { readonly from: number; readonly to: number } {
  if (n <= 0) return { from: 0, to: -1 };
  const from = Math.min(n - 1, Math.max(0, Math.floor(scrollLeft / pitch)));
  const to = Math.min(n - 1, Math.max(from, Math.ceil((scrollLeft + width) / pitch) - 1));
  return { from, to };
}

/**
 * 縦の目盛り（見えている足の高値・安値の範囲 + 上下 8%。幅 0 なら値の 0.1%（0 なら 1）に広げる）。extra は値幅に含める価格
 * （見えているエントリー・決済の印の価格。有限でない値は無視）。LC は含めない（打っている途中の値で縮まないよう、外なら端に寄せる = lcPlacement）
 */
export interface PriceScale {
  readonly min: number;
  readonly max: number;
}

export function priceScale(
  bars: readonly Bar[],
  range: { readonly from: number; readonly to: number },
  extra: readonly number[] = [],
): PriceScale {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (let i = Math.max(0, range.from); i <= Math.min(bars.length - 1, range.to); i++) {
    const b = bars[i] as Bar;
    if (b.low < lo) lo = b.low;
    if (b.high > hi) hi = b.high;
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { min: 0, max: 1 };
  for (const v of extra) {
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (hi - lo <= 0) {
    const w = lo === 0 ? 1 : Math.abs(lo) * 0.001;
    return { min: lo - w, max: hi + w };
  }
  const pad = (hi - lo) * 0.08;
  return { min: lo - pad, max: hi + pad };
}

/** 図の上の端に空ける高さ（px。読み出し「時刻 O H L C」の 1 行と決済の ▽ が足・見出しに接しない。#415 のデザインレビュー） */
export const TOP_ROOM = 20;

/**
 * 値幅の上を広げて、図の上の端から room px に足を描かない（読み出しの帯。#415）。広げるのは上だけ（下の時刻の帯・LC の端の札はそのまま）。
 * plotH ≤ room なら広げない
 */
export function withTopRoom(s: PriceScale, plotH: number, room: number = TOP_ROOM): PriceScale {
  if (!(plotH > room) || !(s.max > s.min)) return s;
  return { min: s.min, max: s.max + ((s.max - s.min) * room) / (plotH - room) };
}

/** 価格 → 図の y（px） */
export const yOf = (s: PriceScale, price: number, plotH: number = PLOT_H) =>
  PLOT_TOP + ((s.max - price) / (s.max - s.min)) * plotH;

/** 図の中の y（px）→ 価格（yOf の逆） */
export const priceAtY = (s: PriceScale, at: number, plotH: number = PLOT_H) =>
  s.max - ((at - PLOT_TOP) / plotH) * (s.max - s.min);

/** 十字線（#492・C152）: 縦 = 足・横 = 価格（下の段では null = 縦線だけ。C164） */
export interface BarsCross {
  readonly index: number;
  readonly price: number | null;
}
/** 十字線の位置を決める、描いている図の形 */
export interface CrossGeo {
  readonly scale: PriceScale;
  readonly plotH: number;
  /** 価格の図の下の端・下の段まで含めた図の下の端・右の価格の帯の左の端（px） */
  readonly priceY: number;
  readonly baseY: number;
  readonly bandX: number;
  readonly scroll: number;
  readonly pitch: number;
  readonly n: number;
}

/**
 * 図の中の位置（見えている図の左上からの px）→ 十字線。足の値には吸い付かない。価格は 1px の値幅より 1 つ細かい桁まで
 * （1px = 9.1 なら 1 の位・0.02 なら小数 2 桁）。下の段（指標・含み損益）と 0 以下の価格は足だけ（price = null。C164）。
 * 時刻の帯・右の価格の帯は null
 */
export function crossAt(g: CrossGeo, x: number, at: number): BarsCross | null {
  if (g.n <= 0 || x < 0 || x > g.bandX || at < 0 || at > g.baseY) return null;
  const index = barAtX(x + g.scroll, g.n, g.pitch);
  if (at < PLOT_TOP || at > g.priceY) return { index, price: null };
  const perPx = (g.scale.max - g.scale.min) / g.plotH;
  const k = Math.floor(Math.log10(perPx));
  const raw = priceAtY(g.scale, at, g.plotH);
  const price = k < 0 ? Number(raw.toFixed(Math.min(10, -k))) : Math.round(raw / 10 ** k) * 10 ** k;
  return { index, price: price > 0 ? price : null };
}

/** 残っている十字線の、見えている図の中の位置（掴むため。横線が値幅の外なら y は null。C164） */
export function crossSpot(
  g: CrossGeo,
  c: BarsCross,
): { readonly x: number; readonly y: number | null } {
  const x = (c.index + 0.5) * g.pitch - g.scroll;
  if (c.price === null) return { x, y: null };
  const y = PLOT_TOP + ((g.scale.max - c.price) / (g.scale.max - g.scale.min)) * g.plotH;
  return { x, y: y < PLOT_TOP || y > g.priceY ? null : y };
}

/** 値幅に含める印の価格（見えている足の範囲にある、価格のある印だけ） */
export function markPricesIn(
  model: Pick<BarsChartModel, 'entries' | 'exit'>,
  range: { readonly from: number; readonly to: number },
): readonly number[] {
  const marks = model.exit ? [...model.entries, model.exit] : model.entries;
  return marks
    .filter((m) => m.index >= range.from && m.index <= range.to && m.price !== undefined)
    .map((m) => m.price as number);
}

/** LC の端の印の縦の余白（px。端に寄せたラベルの中心） */
const LC_EDGE_INSET = 8;

/**
 * LC の描き方: 値幅の中なら横線（line）、外なら線を引かずに上 / 下の端にラベルと向きの矢印（edge）。無い・有限でなければ null
 */
export function lcPlacement(
  lc: number | null,
  scale: PriceScale,
  plotH: number = PLOT_H,
):
  | { readonly kind: 'line'; readonly y: number }
  | { readonly kind: 'edge'; readonly side: 'above' | 'below'; readonly y: number }
  | null {
  if (lc === null || !Number.isFinite(lc)) return null;
  if (lc > scale.max) return { kind: 'edge', side: 'above', y: PLOT_TOP + LC_EDGE_INSET };
  if (lc < scale.min) return { kind: 'edge', side: 'below', y: PLOT_TOP + plotH - LC_EDGE_INSET };
  return { kind: 'line', y: yOf(scale, lc, plotH) };
}

/** 価格の帯の札の幅（px。数字の書体 12px の 1 字 ≒ 7px + 左右の余白） */
export const axisTagWidth = (text: string) => text.length * 7 + 10;

/** 札の高さの半分（px）。価格の目盛りの文字はこの 2 倍より札に近ければ描かない（重ならない） */
/** ずらした札の元の高さの短い横の目盛りの長さ（px。#415） */
export const TAG_TICK = 8;

/**
 * 価格の帯の左の端（入れ物の中の x。px）: 目盛りの帯（AXIS_W）と、いちばん広い札（右の端から 2px・左に 2px の余白）の左の大きいほうの
 * 幅を帯にする。足は帯の手前まで見え、押す・指すのも帯の手前まで（足が札の下に潜らない。#415 のデザインレビュー 5）
 */
export function axisBandX(width: number, tagTexts: readonly string[]): number {
  const widest = tagTexts.reduce((m, t) => Math.max(m, axisTagWidth(t)), 0);
  return Math.max(0, Math.min(viewWidthOf(width), width - 4 - widest));
}

export const AXIS_TAG_HALF = 8;

/** 描く価格の目盛り: 札（LC・イン）の y から AXIS_TAG_HALF × 2 より近い目盛りを除く */
export function shownPriceTicks(
  ticks: readonly number[],
  yOfTick: (t: number) => number,
  tagYs: readonly number[],
): readonly number[] {
  return ticks.filter((t) => tagYs.every((y) => Math.abs(yOfTick(t) - y) >= AXIS_TAG_HALF * 2));
}

/**
 * 印の価格の三角の向き: エントリーは L = ▲（下から価格を指す）・S = ▼、決済は逆（L の決済 = 売り = ▼）。向きの無い取引はエントリー ▲・
 * 決済 ▼
 */
export function markGlyphDir(kind: 'entry' | 'exit', side: 'L' | 'S' | null): 'up' | 'down' {
  const up = side === 'S' ? kind === 'exit' : kind === 'entry';
  return up ? 'up' : 'down';
}

/** 価格のある印の三角の幅・高さ（px。#415・C123。先は価格から 2px 離す） */
export const MARK_TRI_W = 12;
export const MARK_TRI_H = 10;

/** 読み出しの 1 つ（lc = 押すと LC に入る値。太く見せる） */
export interface ReadoutPart {
  readonly text: string;
  readonly lc: boolean;
}
/** これより狭い図の読み出しは、LC に使う高値と安値だけにする（px） */
export const READOUT_FULL_W = 480;

/**
 * 図の中の左上の読み出し（指した足・見るだけで選んだ足）: 広い図は「05:45 O 99.92 H 99.95 L 99.78 C 99.8」、狭い図は
 * 「05:45 高 99.95 安 99.78」（4 つの値は枠に収まらない）。which = 押すと LC に入る側（太く見せる）
 */
export function barsReadout(
  bar: Bar,
  label: string,
  which: 'low' | 'high' = 'low',
  width: number = READOUT_FULL_W,
  /** 値の単位（barsUnit） */
  unit = '',
): readonly ReadoutPart[] {
  const num = (v: number) => `${formatPlain(v)}${unit}`;
  if (width < READOUT_FULL_W) {
    return [
      { text: label, lc: false },
      { text: `高 ${num(bar.high)}`, lc: which === 'high' },
      { text: `安 ${num(bar.low)}`, lc: which === 'low' },
    ];
  }
  return [
    { text: `${label} O ${num(bar.open)}`, lc: false },
    { text: `H ${num(bar.high)}`, lc: which === 'high' },
    { text: `L ${num(bar.low)}`, lc: which === 'low' },
    { text: `C ${num(bar.close)}`, lc: false },
  ];
}

const decimalsOf = (step: number) => Math.max(0, -Math.floor(Math.log10(step) + 1e-9) + 1);

/** 価格の目盛りの本数の上限: ページの中の図は 5 本、全画面の高い図は 72px に 1 本まで増やす（#447） */
export const priceTickMax = (plotH: number) => Math.max(5, Math.floor(plotH / 72));

/** 価格の目盛り（1・2・2.5・5 × 10^k の刻みのうち most 本以下になる最も細かい刻み。既定は 2〜5 本） */
export function priceTicks(min: number, max: number, most = 5): readonly number[] {
  const range = max - min;
  if (!(range > 0) || !Number.isFinite(range)) return [];
  const k0 = Math.floor(Math.log10(range)) - 2;
  for (let k = k0; k <= k0 + 4; k++) {
    for (const m of [1, 2, 2.5, 5]) {
      const step = m * 10 ** k;
      const a = Math.ceil(min / step - 1e-9);
      const b = Math.floor(max / step + 1e-9);
      const count = b - a + 1;
      if (count <= most) {
        const dec = decimalsOf(step);
        return Array.from({ length: Math.max(0, count) }, (_, i) =>
          Number(((a + i) * step).toFixed(dec)),
        );
      }
    }
  }
  return [];
}

/** 時刻の目盛りの間隔（本。80px 以上になる最も細かい 1・2・5・10… 本ごと） */
export const TIME_TICK_EVERY = 10;
const TICK_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500];
export const tickEveryOf = (pitch: number) =>
  TICK_STEPS.find((k) => k * pitch >= TIME_TICK_EVERY * BAR_PITCH) ?? 500;

/** 時刻の目盛りを置く足（位置が間隔の倍数の足。払っても目盛りが揺れない） */
export function timeTicks(
  range: { readonly from: number; readonly to: number },
  pitch: number = BAR_PITCH,
): readonly number[] {
  const every = tickEveryOf(pitch);
  const out: number[] = [];
  const start = Math.ceil(range.from / every) * every;
  for (let i = start; i <= range.to; i += every) out.push(i);
  return out;
}

/** 時刻の目盛りの文字の半分の幅の下限（px。「07:00」の幅の半分 + 余白。端で切れる目盛りを描かない） */
export const TIME_LABEL_HALF = 18;
/** 文字から見た半分の幅（「11/14 23:00」は「07:00」の 2 倍ある） */
export const timeLabelHalf = (text: string) => Math.max(TIME_LABEL_HALF, text.length * 3.3 + 1);

/** 時刻の目盛りの文字: 目盛りどうしが 1 日以上離れていれば日付だけ（4 時間足など。時刻を添えても読む助けにならない） */
export function tickLabel(time: number, timeframe: Timeframe, pitch: number, ref?: number): string {
  const apart = tickEveryOf(pitch) * BAR_MS[timeframe];
  return barTimeLabel(time, apart >= DAY_MS ? '1d' : timeframe, ref);
}

/**
 * 描く時刻の目盛り: timeTicks のうち、文字が見える幅（左端 0 〜 価格の目盛りの帯の手前 width）に収まるものだけ
 * （端で半分切れた文字・価格の帯の下に隠れる文字を描かない）
 */
export function shownTimeTicks(
  range: { readonly from: number; readonly to: number },
  scrollLeft: number,
  width: number,
  /** 印の札（入れ物の中身の x の範囲）。重なる目盛りは描かない */
  avoid: readonly { readonly lo: number; readonly hi: number }[] = [],
  pitch: number = BAR_PITCH,
  /** 足の位置 → 文字の半分の幅 */
  halfOf: (i: number) => number = () => TIME_LABEL_HALF,
): readonly number[] {
  return timeTicks(range, pitch).filter((i) => {
    const at = (i + 0.5) * pitch;
    const half = halfOf(i);
    if (avoid.some((a) => at + half + 2 > a.lo && at - half - 2 < a.hi)) return false;
    return at - scrollLeft - half >= 0 && at - scrollLeft + half <= width;
  });
}

/** 時刻の帯に置く日付（取引の外へ動かしても、いつの足かが読める） */
export interface DateMark {
  /** 文字の中心（入れ物の中身の x）と、その所の足 */
  readonly x: number;
  readonly index: number;
  readonly text: string;
}

/**
 * 日付の目盛りが 1 つも無いときに足す日付: 左の端 → 印の札・ボタン（avoid）のすぐ右の順に、入る所へ 1 つ。入らなければ null。
 * textOf は足の位置 → 日付の文字
 */
export function dateMark(
  scrollLeft: number,
  width: number,
  avoid: readonly { readonly lo: number; readonly hi: number }[],
  n: number,
  pitch: number,
  textOf: (i: number) => string,
): DateMark | null {
  if (n <= 0) return null;
  const starts = [scrollLeft, ...avoid.map((a) => a.hi).sort((a, b) => a - b)];
  for (const at of starts) {
    if (at < scrollLeft) continue;
    const index = barAtX(at + 2, n, pitch);
    const text = textOf(index);
    const half = timeLabelHalf(text);
    const x = at + half + 2;
    if (x + half > scrollLeft + width) continue;
    if (avoid.some((a) => x + half + 2 > a.lo && x - half - 2 < a.hi)) continue;
    return { x, index, text };
  }
  return null;
}

/** 取引へ戻るボタンの場所（px。時刻の帯の端。印の札・目盛りを置かない幅） */
export const TRADE_BACK_W = 60;

/** 取引（最初のエントリー 〜 決済）が窓の外にあるなら、その側（見えていれば null） */
export function tradeAway(
  model: Pick<BarsChartModel, 'entryIndex' | 'exit'>,
  scrollLeft: number,
  width: number,
  pitch: number,
): 'left' | 'right' | null {
  if (model.entryIndex === null) return null;
  const to = Math.max(model.entryIndex, model.exit?.index ?? model.entryIndex);
  if ((to + 0.5) * pitch < scrollLeft) return 'left';
  return (model.entryIndex + 0.5) * pitch > scrollLeft + width ? 'right' : null;
}

/** 押せる高さ（図の下の端 = 時刻の目盛りの帯の上まで。帯を押しても足を選ばない） */
export const PICK_BOTTOM = PLOT_TOP + PLOT_H;

/** 図に足すもの（#446・C136）: 移動平均の名前の行と、指標の段の数 */
export interface BarsShape {
  readonly legend: boolean;
  /** 一目均衡表の名前の行の数（#477・C145。移動平均の行の下。省く = 出さない） */
  readonly ichimoku?: 1 | 2;
  /** 段の数（含み損益の段も数える） */
  readonly panes: number;
  /** 一番上の段が含み損益（取引の詳細。#445・C138） */
  readonly pnl?: boolean;
}
export const NO_SHAPE: BarsShape = { legend: false, panes: 0 };
/** 移動平均の名前の行の高さ（px。価格の図の上の端、読み出し「時刻 O H L C」の行の下。bars.css の --bars-legend と同じ値） */
export const LEGEND_H = 20;
/** 価格の図の上の端に並ぶ名前の行の数（移動平均・一目均衡表） */
export const legendRowsIn = (s: BarsShape): number => (s.legend ? 1 : 0) + (s.ichimoku ?? 0);
/** 一目均衡表の名前を 1 行にまとめられる図の幅（px。5 つの値が入る） */
export const ICHIMOKU_ROW_W = 600;
/** 段 1 つの高さの下限（px。名前の行 18px + 線を描く所 36px。bars.css の --bars-under と同じ値） */
export const PANE_MIN = 54;
/**
 * ページの中の図のいちばん低い形（足を描く高さ 84px = bars.css の --bars-price 120px）より低い入れ物 = 幅の狭いスマホを横にした全画面では、
 * 段の下限より価格の図を優先する: 段は合わせてここまで
 */
const PAGE_MIN = 84;
const PANES_MAX = 0.6;

/** 段が n 個のときに、段の合計が使う割合（足を描く高さの 1/3 ずつ。4 つ以上は合わせて半分 = 価格の図が主役） */
const underOf = (n: number): number => n / Math.max(n + 3, 2 * n);

/**
 * 全画面の図に足すもの（#445・C138）: 含み損益の段は、足しても価格の図が半分を保てる高さでだけ足す（足を描く高さと段の合計が
 * 段の下限 × 段の数 × 2 から。指標 3 つなら 432px）。足りなければ含み損益の段を外す = 指標の割り付けは含み損益の無い図と同じ。
 * 一目均衡表の名前の行は、幅があれば 1 行にまとめる（#477。低い窓で足の高さを取らない）
 */
export function fullShape(chartH: number, given: BarsShape, width = 0): BarsShape {
  const shape: BarsShape =
    given.ichimoku === 2 && width >= ICHIMOKU_ROW_W ? { ...given, ichimoku: 1 } : given;
  if (!shape.pnl) return shape;
  const n = shape.panes;
  const room = plotHOf(chartH - legendRowsIn(shape) * LEGEND_H);
  return room >= Math.max(2 * n * PANE_MIN, PAGE_MIN + n * PANE_MIN)
    ? shape
    : {
        legend: shape.legend,
        ...(shape.ichimoku ? { ichimoku: shape.ichimoku } : {}),
        panes: n - 1,
      };
}

/** 図の縦の割り付け（px。上の端から） */
export interface BarsLayout {
  /** 価格の図の高さと、その下の端 */
  readonly plotH: number;
  readonly priceY: number;
  /** 価格の図の上の端で、足を描かずに空ける高さ（読み出しの行 + 移動平均・一目均衡表の名前の行） */
  readonly topRoom: number;
  /** 価格の図の名前の行の、1 行目の文字の中心（無ければ null。次の行は LEGEND_H ずつ下） */
  readonly legendY: number | null;
  /** 指標の段（上から） */
  readonly panes: readonly { readonly y: number; readonly h: number }[];
  /** 図の下の端 = 時刻の帯の上（縦の点線・保有の面・選んだ足・十字線・押せる範囲はここまで） */
  readonly baseY: number;
  /** 時刻の文字の中心 */
  readonly timeY: number;
}

/**
 * 図の高さ → 縦の割り付け（ページの中の図も全画面も・段の有無もここだけで決める）。段 1 つ = 足を描く高さの 1/3（段が 4 つ以上なら、
 * 合わせて足を描く高さと同じ = 価格の図が半分。下限 PANE_MIN）で、段の種類がいくつでも同じ式（bars.css の --bars-under がページの中の
 * 図の高さを同じ式で足すので、足を描く高さは指標の有無で変わらない）
 */
export function barsLayout(chartH: number, shape: BarsShape = NO_SHAPE): BarsLayout {
  const legendH = legendRowsIn(shape) * LEGEND_H;
  const room = plotHOf(chartH - legendH);
  const n = shape.panes;
  const low = room < PAGE_MIN + n * PANE_MIN - 1;
  const paneH =
    n === 0 ? 0 : low ? (room * PANES_MAX) / n : Math.max(PANE_MIN, (room * underOf(n)) / n);
  const plotH = Math.max(40, room - n * paneH) + legendH;
  const priceY = PLOT_TOP + plotH;
  const baseY = n === 0 ? priceY : Math.max(priceY, chartH - TIME_BAND);
  const h = n === 0 ? 0 : (baseY - priceY) / n;
  return {
    plotH,
    priceY,
    topRoom: TOP_ROOM + legendH,
    legendY: legendH > 0 ? PLOT_TOP + TOP_ROOM + 1 : null,
    panes: Array.from({ length: n }, (_, i) => ({ y: priceY + i * h, h })),
    baseY,
    timeY: baseY + (chartH - baseY) / 2,
  };
}

/** 押した x（入れ物の中身の左端からの px）→ 足の位置 */
export function barAtX(x: number, n: number, pitch: number = BAR_PITCH): number {
  if (n <= 0) return 0;
  return Math.min(n - 1, Math.max(0, Math.floor(x / pitch)));
}

/** ← / → で選ぶ足を 1 本ずつ（端で止まる）。ほかのキーはそのまま */
export function stepSelection(i: number, key: string, n: number): number {
  if (key === 'ArrowLeft') return Math.max(0, i - 1);
  if (key === 'ArrowRight') return Math.min(n - 1, i + 1);
  return i;
}

/** 選んだ足が見えるスクロールの位置（見えていれば今のまま。width は足の見える幅） */
export function scrollToShow(
  i: number,
  scrollLeft: number,
  width: number,
  pitch: number = BAR_PITCH,
): number {
  const left = i * pitch;
  const right = left + pitch;
  if (left < scrollLeft) return left;
  if (right > scrollLeft + width) return Math.max(0, right - width);
  return scrollLeft;
}

// ── 時刻の表示と読み上げ ──

const pad = (n: number) => String(n).padStart(2, '0');
const INTRADAY: ReadonlySet<Timeframe> = new Set(['1m', '5m', '15m', '30m', '1h', '4h']);

/**
 * 足の時刻の表示（端末の時間帯）: 日中の足は ref（最初のエントリー）と同じ日なら HH:mm・違えば M/D HH:mm、日足以上は M/D
 * （年が違えば YYYY/M/D）
 */
export function barTimeLabel(time: number, timeframe: Timeframe, ref?: number): string {
  const d = new Date(time);
  const r = new Date(ref ?? time);
  const sameYear = d.getFullYear() === r.getFullYear();
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  if (!INTRADAY.has(timeframe)) return sameYear ? md : `${d.getFullYear()}/${md}`;
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = sameYear && d.getMonth() === r.getMonth() && d.getDate() === r.getDate();
  return sameDay ? hm : `${md} ${hm}`;
}

export const barsAnnounce = {
  /** 足を動かした: 「09:00 · 高値 100.4 · 安値 99.8」 */
  move: (bar: Bar, label: string, unit = '') =>
    `${label} · 高値 ${formatPlain(bar.high)}${unit} · 安値 ${formatPlain(bar.low)}${unit}`,
  /**
   * LC に入れた: 「09:00 の足の安値 99.8 を LC に入れました」。先物・オプションの取引を指数の値で描いたときは、値の後ろに
   * 「（日経225 の値）」（#443。行の高さの 2 行に収めるため「の足」を省く）
   */
  pick: (label: string, which: 'low' | 'high', value: number, index: string | null = null) => {
    const name = which === 'low' ? '安値' : '高値';
    return index === null
      ? `${label} の足の${name} ${formatPlain(value)} を LC に入れました`
      : `${label} の${name} ${formatPlain(value)}（${index} の値）を LC に入れました`;
  },
  /** 十字線で選んだ価格を LC に入れた（#492） */
  price: (value: number, index: string | null = null) =>
    `${formatPlain(value)}${index === null ? ' ' : `（${index} の値）`}を LC に入れました`,
};

// ── 描き分け ──

/** 時間足の切り替えの状態（bars-controller.ts。#441・C131） */
export interface FrameSwitcher {
  readonly states: FrameStates;
  /** 選んでいる時間足（取っている間はその時間足） */
  readonly current: Timeframe;
  /** 初めの 1 枚の時間足（5 つの外なら切り替えの先頭に足す） */
  readonly base: Timeframe;
  /** 取っている間: make = 相場データから作る / read = 保存したものを読む */
  readonly busy: 'make' | 'read' | null;
  /** 選べない・取れなかった時間足と理由（1 行で知らせる） */
  readonly note: { readonly tf: Timeframe; readonly reason: FrameReason } | null;
  /** 今見せている足を、この画面で作った（左から右へ現れる） */
  readonly fresh?: boolean;
}

/** 足の controller の状態（bars-controller.ts と同じ形） */
export type BarsLoad =
  | { readonly phase: 'idle' }
  | { readonly phase: 'loading'; readonly id: string }
  | {
      readonly phase: 'ready';
      readonly id: string;
      readonly data: BarsData;
      /** 時間足の切り替え（#441。API が frames を返したときだけ） */
      readonly switcher?: FrameSwitcher;
    }
  | { readonly phase: 'failed'; readonly id: string };

/** 描くもの: 読み込み中 / 1 行（範囲外・読めなかった）/ チャート */
export type BarsView =
  /** frame = 見ている時間足の名前（「4 時間足」） */
  | { readonly kind: 'loading'; readonly frame: string }
  | { readonly kind: 'message'; readonly text: string; readonly frame: string }
  | {
      readonly kind: 'chart';
      readonly frame: string;
      readonly data: BarsData;
      readonly model: BarsChartModel;
      /** 描いた事実（指数の値に価格を重ねられない取引では、価格と LC を落としたもの） */
      readonly facts: DraftFacts;
      /** 先物・オプションの取引か（「i」の文。#443） */
      readonly derivative?: Derivative | null;
      /** イン・決済の時刻だけを示す（足を持たないオプション・日経平均VI の先物。LC の線・帯・LC に入れる操作なし） */
      readonly timesOnly?: true;
      /** 記録した原資産の価格が指数の値と離れている（価格の印・帯を描かない。#443） */
      readonly farPrice?: string;
    };

/** 記録した価格（オプションは原資産の価格）が指数の値と離れているときの 1 行 */
export const farPriceText = (index: string, derivative: Derivative | null = 'option') =>
  `記録した${derivative === 'future' ? '' : '原資産の'}価格が${index} の値と離れています`;

/**
 * 原資産の価格を描かない境（その時刻の足の高値・安値から外れた幅 ÷ 終値）。先の限月・配当の差（1.5% まで = 先物の照合の許容）の 3 倍
 * 余り。オプションは価格を照らさずに足を付けるので、桁の誤り・プレミアムの打ち間違いがここへ来る。
 * 先物は、足を付けた後に銘柄や価格を直した取引だけ。値幅に入れると足がつぶれる
 */
export const FAR_PRICE = 0.05;

/** 時刻の足（無ければ直前の足）から離れた価格か */
function isFar(bars: readonly Bar[], time: number | undefined, price: number | undefined): boolean {
  if (time === undefined || price === undefined) return false;
  let at: Bar | undefined;
  for (const b of bars) {
    if (b.time > time) break;
    at = b;
  }
  if (at === undefined) return false;
  return Math.max(at.low - price, price - at.high, 0) > Math.abs(at.close) * FAR_PRICE;
}

/**
 * 離れた価格を落とした事実（離れていなければ同じもの）。離れた印は時刻の縦線だけにし、LC は離れているときだけ線を描かない（足を押して
 * 入れた LC は指数の値なので残る）
 */
export function withoutFarPrices(bars: readonly Bar[], f: DraftFacts): DraftFacts {
  const near = <T extends { readonly time?: number; readonly price?: number }>(p: T) =>
    isFar(bars, p.time, p.price) ? { ...(p.time === undefined ? {} : { time: p.time }) } : p;
  const entries = f.entries.map(near);
  const exit = near(f.exit);
  if (exit === f.exit && entries.every((e, i) => e === f.entries[i])) return f;
  const lcFar = f.lc !== null && isFar(bars, firstEntryTime(f), f.lc);
  return { ...f, entries, exit, lc: lcFar ? null : f.lc };
}

/** 時間足 1 つの足の本数の上限（API の bar_frames.MAX_FRAME_BARS）。この本数なら後ろが切れているので、最後の足は決済の直前と限らない */
const MAX_FRAME_BARS = 2000;
/** 最後の足の後の決済を、その足に付ける間（週末と祝日） */
const SNAP_MS = 4 * DAY_MS;

/** オプション・日経平均VI の先物の決済（満期など）が最後の足より後のとき、直前の足 = 最後の足に印を付ける */
function snapExit(
  model: BarsChartModel,
  bars: readonly Bar[],
  timeframe: Timeframe,
  exit: DraftFacts['exit'],
): BarsChartModel {
  const last = bars[bars.length - 1];
  if (model.exit !== null || !last || exit.time === undefined) return model;
  const after = exit.time - (last.time + BAR_MS[timeframe]);
  if (after < 0 || after > SNAP_MS || bars.length >= MAX_FRAME_BARS) return model;
  const price = exit.price === undefined ? {} : { price: exit.price };
  return { ...model, exit: { index: bars.length - 1, ...price } };
}

/**
 * 画面の形（hook の層が使う）: 足を持たないオプション・日経平均VI の先物を指数の値で描いたときは見るだけで帯なし（読んでいる間も同じ形 = 押せる行の場所を
 * 取らない）。価格の離れた取引は帯なし。オプションは LC に入れる操作を残し（LC も指数の値）、先物は外す（別の物の足とみなす。#469）
 */
export function barsLook(
  view: BarsView,
  derivative: Derivative | null,
  canPick: boolean,
  bands: BarsBands | null,
): { readonly mode: 'pick' | 'view'; readonly bands: BarsBands | null } {
  const timesOnly = view.kind === 'chart' ? view.timesOnly === true : TIMES_ONLY.has(derivative);
  const far = view.kind === 'chart' && view.farPrice !== undefined;
  return {
    mode: canPick && !timesOnly && !(far && derivative === 'future') ? 'pick' : 'view',
    bands: timesOnly || far ? null : bands,
  };
}

/** 価格と LC を落とした事実（プレミアム・日経平均VI の値を日経225・IV の目盛りに置かない。#443・#469・#484） */
export function timesOnlyFacts(f: DraftFacts): DraftFacts {
  const timeOf = (p: { readonly time?: number }) => (p.time === undefined ? {} : { time: p.time });
  return { ...f, entries: f.entries.map(timeOf), exit: timeOf(f.exit), lc: null };
}

/**
 * 取引の要約・足の読み込みの状態・今の下書きの事実 → 描くもの（要約が無ければ null = 部品ごと無い）。範囲は読み出した足の
 * 最初と最後で見る（要約で見ない）。読み込み中は判定しない
 */
export function barsViewOf(
  summary: BarsSummary | null,
  load: BarsLoad,
  given: DraftFacts,
  tradeKind: Derivative | null = null,
): BarsView | null {
  if (summary === null) return null;
  if (load.phase === 'failed') {
    return { kind: 'message', text: BARS_FAILED, frame: TIMEFRAME_NAME[summary.timeframe] };
  }
  if (load.phase !== 'ready') return { kind: 'loading', frame: TIMEFRAME_NAME[summary.timeframe] };
  const { data } = load;
  if (load.switcher?.busy) return { kind: 'loading', frame: TIMEFRAME_NAME[load.switcher.current] };
  const frame = TIMEFRAME_NAME[data.timeframe];
  const derivative = kindOf(data, tradeKind);
  const index = indexNameOf(data, derivative);
  const timesOnly = TIMES_ONLY.has(derivative) && index !== null;
  const near =
    (derivative === 'option' || derivative === 'future') && index !== null
      ? withoutFarPrices(data.bars, given)
      : given;
  const facts = timesOnly ? timesOnlyFacts(given) : near;
  if (barsAvailability(data.bars, data.timeframe, facts) === 'outOfRange') {
    return { kind: 'message', text: BARS_OUT_OF_RANGE, frame };
  }
  const model = barsChartModel(data.bars, data.timeframe, facts);
  return {
    kind: 'chart',
    frame,
    data,
    model:
      index !== null && derivative !== 'future'
        ? snapExit(model, data.bars, data.timeframe, facts.exit)
        : model,
    facts,
    derivative,
    ...(timesOnly ? { timesOnly } : {}),
    ...(index !== null && near !== given ? { farPrice: farPriceText(index, derivative) } : {}),
  };
}

// ── 選ぶ足と読み上げ（画面の hook の層が持つ状態の移り。指・キー・フォーカス） ──

export interface BarsUi {
  /** 選んでいる足（押した足・キーで選んだ足。初めは null = フォーカスで最初のエントリーの足） */
  readonly selected: number | null;
  /** 読み上げの文（role="status"） */
  readonly announce: string;
}

export const BARS_UI_START: BarsUi = { selected: null, announce: '' };

/**
 * 読み上げの文を替える（同じ文が続くと読み上げない環境があるため、前と同じ文なら末尾にノーブレークスペースを 1 つ足す。
 * 次にまた同じ文なら外す = 毎回 status の中身が変わる）
 */
export function freshAnnounce(prev: string, next: string): string {
  return prev === next ? `${next}\u00a0` : next;
}

export type BarsInput =
  | { readonly type: 'focus' }
  | { readonly type: 'key'; readonly key: 'ArrowLeft' | 'ArrowRight' | 'Enter' }
  /** 長押しを離した・クリックした足を選んで読むだけ（見るだけの画面・下の段。LC は変えない。C164） */
  | { readonly type: 'pick'; readonly index: number }
  /** 十字線を消した: 選んだ足も外す（入れた LC は残す。C164） */
  | { readonly type: 'clear' }
  /** 十字線を離した・クリックした: その価格を LC に入れる（#492・C152） */
  | { readonly type: 'price'; readonly index: number; readonly price: number };

/**
 * 選ぶ足の移り（R4・R5）: フォーカスで最初のエントリーの足を選ぶ（読み上げない）、← / → で 1 本ずつ動かして「時刻 · 高値 · 安値」を
 * 読み上げる（LC は変えない）、Enter（と Space）で LC の欄に入れて「〈時刻〉 の足の安値 99.8 を LC に入れました」。押すはその足を選んで
 * 「時刻 · 高値 · 安値」（LC は変えない）、十字線の価格（price）は吸い付かずにそのまま LC の欄へ「99.72 を LC に入れました」（#492・C152）。
 * action は LC の欄を書き換える操作（無ければ null）。
 * opts.pick = false（見るだけ = 取引の詳細。#387・C113）: action はいつも null。price と Enter（と Space）は何もしない
 * （ui も変えない）。focus・押す・← → は同じ
 */
export function barsStep(
  ui: BarsUi,
  input: BarsInput,
  view: Extract<BarsView, { readonly kind: 'chart' }>,
  opts: { readonly pick?: boolean } = {},
): { readonly ui: BarsUi; readonly action: DraftAction | null } {
  const { data, model, facts } = view;
  const n = data.bars.length;
  const unit = barsUnit(data);
  const start = ui.selected ?? model.entryIndex ?? 0;
  const label = (i: number) =>
    barTimeLabel((data.bars[i] as Bar).time, data.timeframe, firstEntryTime(facts));
  if (input.type === 'focus') {
    return { ui: ui.selected === null ? { ...ui, selected: start } : ui, action: null };
  }
  const read = (at: number) => {
    const bar = data.bars[at];
    if (!bar) return { ui, action: null };
    return {
      ui: {
        selected: at,
        announce: freshAnnounce(ui.announce, barsAnnounce.move(bar, label(at), unit)),
      },
      action: null,
    };
  };
  if (input.type === 'clear') return { ui: BARS_UI_START, action: null };
  if (input.type === 'pick') return read(Math.min(n - 1, Math.max(0, input.index)));
  const index = indexNameOf(data, view.derivative ?? null);
  if (input.type === 'price') {
    if (opts.pick === false) return { ui, action: null };
    return {
      ui: {
        selected: Math.min(n - 1, Math.max(0, input.index)),
        announce: freshAnnounce(ui.announce, barsAnnounce.price(input.price, index)),
      },
      action: { type: 'set', field: 'lc', value: formatPlain(input.price) },
    };
  }
  if (input.key !== 'Enter') return read(stepSelection(start, input.key, n));
  if (opts.pick === false) return { ui, action: null };
  const hit = lcActionOf(data, start, facts);
  if (!hit) return { ui, action: null };
  return {
    ui: {
      selected: start,
      announce: freshAnnounce(
        ui.announce,
        barsAnnounce.pick(label(start), hit.which, hit.value, index),
      ),
    },
    action: hit.action,
  };
}
