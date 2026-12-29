// 保有中の含み損益（#445・設計書 C138）の見せ方の純関数。計算は core/open-pnl.ts。取引の詳細の当時のチャートの段と、カードの下の行が使う。
// - 対象でない取引（両建てのまとまりのメンバー・足の無いオプション）は null = 段も行も無い
// - オプションのポジションは、API が気配を読める印（optionPrices）を付けた取引だけ計算する。アプリに取得元が無い・対応していない
//   銘柄は、段を作らず理由の 1 行だけ（#463・C141。取引の記録の不備より先に言う = 直しても使えるようにならない）。計算は core/option-open-pnl.ts で、値はすべて
//   「おおよそ」（1 時間ごとの気配の仲値なので、時間の途中の値が入らない）
// - 取引の記録だけで計算できないと分かる取引は、段を作らず理由の 1 行だけ。足を見て分かった理由は、段の場所を保ったまま理由を出す
// - 日経平均VI の先物を日経225 の足で描いた取引（#469・C143）は、足から計算しない。理由の 1 行だけ・足も頼まない
// - 値は R と金額。1R の無い取引（LC なし・振り返り待ち）は金額だけ、為替の分からない取引は R だけ
// - 最大の値と時刻は、見ている時間足によらず 1 つの足（いちばん短い時間足）から。線と足ごとの幅は、見ている時間足の足から描く

import type { ChartSettings } from '../../../core/chart-settings';
import {
  type OpenPnl,
  type OpenPnlPeak,
  type OpenPnlReason,
  type OpenPnlTrade,
  openPnl,
  openPnlLine,
  openPnlTradeOf,
  shiftsOf,
} from '../../../core/open-pnl';
import {
  type OptionPosition,
  type OptionQuotes,
  optionOpenPnl,
  optionOpenPnlLine,
  optionPositionOf,
  type PositionPoint,
  type PositionReason,
  type QuotesReason,
} from '../../../core/option-open-pnl';
import { accountCurrencyOf, type StoredTrade } from '../../../core/record';
import type { Timeframe } from '../../../core/trade';
import {
  BAR_MS,
  type BarsData,
  type BarsShape,
  barIndexAt,
  type Derivative,
  derivativeOf,
  indexNameOf,
  type PriceScale,
} from './bars-chart';
import { shapeOf, textW } from './bars-indicators';
import { formatMoney, formatR } from './format';
import type { Finest } from './open-pnl-frame';
import { type PremiumView, premiumDone, premiumStart } from './premium-view';
import {
  NO_SOURCE_INFO,
  NOT_TARGET_INFO,
  OPTION_PRICES_TEXT,
  VI_PRICES_INFO,
  VI_PRICES_TEXT,
} from './price-data';
import { TIMEFRAME_NAME } from './reasons';

/** カードの下の行の ID（作っている間の枠と、できたチャートで同じ） */
export const openPnlId = (prefix: string) => `${prefix}-bars-pnl`;

export const OPEN_PNL_TITLE = '保有中の含み損益';
/** 含み損益もプレミアムの推移も出せないときの見出し（同じ理由を 2 回並べない。C142） */
export const OPTION_NONE_TITLE = `${OPEN_PNL_TITLE}・プレミアムの推移`;
/** 段の名前 */
export const OPEN_PNL_PANE = '含み損益';
/** オプションのポジション: 上の図は原資産の値動きなので、そこから出した値に見えないよう、何から計算したかを題と段の名前で言う（#463） */
export const PREMIUM_NOTE = '（プレミアムから計算）';
export const OPTION_PNL_PANE = `${OPEN_PNL_PANE}（プレミアム）`;
export const OPEN_PNL_WAIT = '計算しています';
export const OPEN_PNL_NONE = '計算できません';
export const APPROX = 'おおよそ';
/** 段の名前の行の短い形 */
const ABOUT = '約 ';

/** 気配を読めなかった理由（option-prices.ts）。budget = 1 日の上限 */
export type PricesFailure = 'budget' | 'pricesUnread';
/** 気配を使えない取引（API の印） */
export type PricesBlock = 'noSource' | 'notTarget';
/** unread = 今は足を読めなかった（通信・混雑。もう一度開けば出ることがある） */
export type PnlReason =
  | OpenPnlReason
  | PositionReason
  | QuotesReason
  | PricesFailure
  | PricesBlock
  | 'noViSource'
  | 'unread';

const REASON: Readonly<Record<PnlReason, string>> = {
  exitTime: '決済の時刻が無いため、計算できません',
  entryTime: 'エントリーの時刻が無いため、計算できません',
  noUnit: 'LC と為替が無いため、計算できません',
  tooShort: '保有が短く、足からは計算できません',
  notCovered: '決済までの足が無いため、計算できません',
  farPrice: '足の価格が記録と離れているため、計算できません',
  unread: 'チャートのデータを読めませんでした',
  mini: 'ミニのオプション価格が無いため、計算できません',
  manyMonths: '限月が 3 つ以上あるため、計算できません',
  noFx: '為替が無いため、計算できません',
  shortHours: '保有が短く、1 時間ごとの価格では計算できません',
  noQuotes: 'この限月のオプション価格がありません',
  fewQuotes: '気配の無い時間が多く、計算できません',
  noViSource: VI_PRICES_TEXT,
  ...OPTION_PRICES_TEXT,
};
export const openPnlReasonText = (r: PnlReason): string => REASON[r];

/** 計算の元（取引と、口座の通貨） */
interface BarsSource {
  readonly trade: OpenPnlTrade;
  readonly currency: string;
  readonly position?: undefined;
}
/** オプションのポジション（値は初めから口座の通貨 = unit は 1） */
interface QuotesSource {
  readonly trade: Pick<OpenPnlTrade, 'risk' | 'unit'> & {
    readonly exit: { readonly time: number };
  };
  readonly currency: string;
  readonly position: OptionPosition;
  /** 足ごとのプレミアムの推移（#464・C142）。気配を読む前は図なし（場所だけ） */
  readonly premium: PremiumView;
}
type Source = BarsSource | QuotesSource;
type Peaks = Pick<Extract<OpenPnl, { readonly ok: true }>, 'loss' | 'profit' | 'exit'>;

export type OpenPnlView =
  /** 記録だけで計算できないと分かった（段なし） */
  | {
      readonly phase: 'blocked';
      readonly reason: OpenPnlReason | PositionReason | PricesBlock | 'noViSource';
      /** オプションのポジションか（「i」の文） */
      readonly option?: true;
    }
  | ({ readonly phase: 'wait' } & Source)
  /** 足を見て計算できなかった（段の場所は保つ） */
  | ({ readonly phase: 'none'; readonly reason: PnlReason } & Source)
  | ({
      readonly phase: 'ready';
      readonly result: Extract<OpenPnl, { readonly ok: true }>;
      /** 計算に使った足 */
      readonly timeframe: Timeframe;
      readonly symbol: string;
      /** 取引した物と物差しの違う値（指数）で描いた足なら、その名前 */
      readonly index: string | null;
    } & BarsSource)
  | ({
      readonly phase: 'ready';
      readonly result: Peaks & { readonly points: readonly PositionPoint[] };
      readonly index?: undefined;
    } & QuotesSource);

/** 足を読む前の形（shown = 単独の取引として見せる画面か。対象でなければ null） */
export function openPnlStart(trade: StoredTrade | null, shown: boolean): OpenPnlView | null {
  if (trade === null || !shown) return null;
  if (trade.record.legs !== undefined) return optionStart(trade);
  const got = openPnlTradeOf(trade);
  if (got === null) return null;
  // 記録の不備より先に言う（直しても使えるようにならない。C141 と同じ順）
  if (derivativeOf(trade) === 'vi') return { phase: 'blocked', reason: 'noViSource' };
  return got.ok
    ? { phase: 'wait', trade: got.trade, currency: accountCurrencyOf(trade.snapshot) }
    : { phase: 'blocked', reason: got.reason };
}

const NEVER: ReadonlySet<PositionReason> = new Set(['mini', 'noQuotes', 'manyMonths']);

/** オプションのポジション（API の印が無ければ null = 何も出さない。気配を頼むのは印が true のときだけ） */
function optionStart(trade: StoredTrade): OpenPnlView | null {
  const mark = trade.optionPrices;
  if (mark === undefined) return null;
  const got = optionPositionOf(trade);
  if (got === null) return null;
  if (mark === 'notTarget') return { phase: 'blocked', reason: mark, option: true };
  // ミニ・週次・限月 3 つ以上は、取得元があっても出ない = 取得元の有無によらず同じ文
  if (mark === 'noSource' && (got.ok || !NEVER.has(got.reason))) {
    return { phase: 'blocked', reason: mark, option: true };
  }
  if (!got.ok) return { phase: 'blocked', reason: got.reason, option: true };
  const { exit, risk } = got.position;
  return {
    phase: 'wait',
    position: got.position,
    premium: premiumStart(got.position, trade.record.legs ?? []),
    trade: { exit: { time: exit }, unit: 1, ...(risk === undefined ? {} : { risk }) },
    currency: accountCurrencyOf(trade.snapshot),
  };
}

/** 気配を読んだ後の形（got = 足ごとの気配か、読めなかった理由） */
export function openPnlFromQuotes(
  start: Extract<OpenPnlView, QuotesSource>,
  got: OptionQuotes | PricesFailure,
): OpenPnlView {
  const { position, premium, trade, currency } = start;
  if (typeof got === 'string')
    return { phase: 'none', reason: got, position, premium, trade, currency };
  // 合計は計算できなくても（気配の無い時間が多いなど）、足ごとの線は切れ目がそのまま見えるので出す（C142）
  const source = { position, premium: premiumDone(position, premium, got), trade, currency };
  const r = optionOpenPnl(position, got);
  return r.ok
    ? { phase: 'ready', result: r, ...source }
    : { phase: 'none', reason: r.reason, ...source };
}

/** カードの下の行の題（値の出ないときは何から計算したかを言わない。プレミアムの推移の図も出せなければ、題を合わせて理由を 1 回だけ言う） */
export function openPnlTitle(v: OpenPnlView): string {
  const isOption = v.phase === 'blocked' ? v.option === true : v.position !== undefined;
  if (!isOption) return OPEN_PNL_TITLE;
  if (v.phase === 'wait' || v.phase === 'ready') return `${OPEN_PNL_TITLE}${PREMIUM_NOTE}`;
  return premiumOf(v) === null ? OPTION_NONE_TITLE : OPEN_PNL_TITLE;
}

/** 段の名前（全画面の 1 行も） */
export const openPnlPaneName = (v: Extract<OpenPnlView, Source>): string =>
  v.position !== undefined ? OPTION_PNL_PANE : OPEN_PNL_PANE;

/** 選んだ足の値もおおよそか（指数の値で描いた先物・オプションの仲値） */
const isRough = (v: Extract<OpenPnlView, Source>): boolean =>
  v.position !== undefined || (v.phase === 'ready' && v.index !== null);

/**
 * 足が決まった後の形（bars-controller.ts の finest の結果）。短い足を今は読めなかったせいで計算できないときは、「足が無い」
 * 「保有が短い」と言わない
 */
export function openPnlDone(
  start: OpenPnlView | null,
  { data, missed }: Finest,
  derivative: Derivative | null,
): OpenPnlView | null {
  if (start === null || start.phase === 'blocked' || start.position !== undefined) return start;
  const { trade, currency } = start;
  if (data === null)
    return { phase: 'none', reason: missed ? 'unread' : 'notCovered', trade, currency };
  const index = indexNameOf(data, derivative);
  const r = openPnl(trade, data.bars, BAR_MS[data.timeframe], index !== null);
  if (!r.ok) {
    const reason = missed && r.reason === 'tooShort' ? 'unread' : r.reason;
    return { phase: 'none', reason, trade, currency };
  }
  return {
    phase: 'ready',
    trade,
    currency,
    result: r,
    timeframe: data.timeframe,
    symbol: data.symbol,
    index,
  };
}

/** 含み損益の行の下に出すプレミアムの推移（読む前は場所だけ。出せないとき・オプションでない取引は null） */
export function premiumOf(v: OpenPnlView): PremiumView | null {
  if (v.phase === 'blocked' || v.position === undefined) return null;
  return v.phase === 'wait' || v.premium.chart !== null ? v.premium : null;
}

export const hasPnlPane = (v: OpenPnlView | null): boolean => v !== null && v.phase !== 'blocked';

/** 指標の形に、含み損益の段を足す */
export const withPnlPane = <T extends BarsShape | undefined>(
  shape: T,
  v: OpenPnlView | null,
): T | BarsShape =>
  hasPnlPane(v)
    ? { ...(shape ?? { legend: false, panes: 0 }), panes: (shape?.panes ?? 0) + 1, pnl: true }
    : shape;

/** 設定（読めなければ null）と含み損益 → 図の下に足す段の形。含み損益の段も設定で外せる（#462・C140。下の 3 つの数は残る） */
export const chartShape = (s: ChartSettings | null, v: OpenPnlView | null): BarsShape | undefined =>
  withPnlPane(s ? shapeOf(s) : undefined, s?.show.pnl === false ? null : v);

// ── 値の文字 ──

export interface PnlText {
  readonly r: string | null;
  readonly money: string | null;
}

export function pnlText({ trade, currency }: Source, move: number): PnlText {
  return {
    r: trade.risk === undefined ? null : formatR(move / trade.risk),
    money: trade.unit === undefined ? null : formatMoney(move * trade.unit, currency),
  };
}

const mainText = (t: PnlText): string => t.r ?? t.money ?? '';

/** カードの下の行の 1 つ */
export interface PnlItem {
  readonly key: 'loss' | 'profit' | 'exit';
  readonly name: string;
  /** 計算の途中は null */
  readonly value: {
    readonly main: string;
    /** main が金額か（1R の無い取引） */
    readonly isMoney: boolean;
    readonly money: string | null;
    readonly time: string | null;
    readonly approx: boolean;
  } | null;
}

/** 「11/10 10:05」（端末の時間帯。年は取引の題にあるので出さない） */
export function whenText(time: number): string {
  const d = new Date(time);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** 確かな最大が 0 でも、約定の足ではあったかもしれないとき（大きさは分からないので「ほぼ」とは言わない） */
export const SURE = '確かな';

const NAMES = { loss: '最大の含み損', profit: '最大の含み益', exit: '決済' } as const;

export function openPnlItems(v: Extract<OpenPnlView, Source>): readonly PnlItem[] {
  const keys = ['loss', 'profit', 'exit'] as const;
  if (v.phase !== 'ready') return keys.map((key) => ({ key, name: NAMES[key], value: null }));
  const value = (move: number, time: number, approx: boolean) => {
    const t = pnlText(v, move);
    return {
      main: mainText(t),
      isMoney: t.r === null,
      money: t.r === null ? null : t.money,
      time: whenText(time),
      approx,
    };
  };
  const peak = (key: 'loss' | 'profit', p: OpenPnlPeak): PnlItem => ({
    key,
    name: NAMES[key],
    value:
      p.move === 0
        ? {
            // 約定の足ではあったかもしれないとき（おおよそ）は、無いと言い切らない
            main: `${p.approx ? SURE : ''}${key === 'loss' ? '含み損なし' : '含み益なし'}`,
            isMoney: true,
            money: null,
            time: null,
            approx: p.approx,
          }
        : value(p.move, p.time, p.approx),
  });
  return [
    peak('loss', v.result.loss),
    peak('profit', v.result.profit),
    { key: 'exit', name: NAMES.exit, value: value(v.result.exit, v.trade.exit.time, false) },
  ];
}

const OPTION_INFO = `プレミアム（オプション価格）から計算した、ポジションの損益です。上のチャートは原資産の値動きで、含み損益はそこからは計算していません。使うのは 1 時間ごとの気配の仲値（売値と買値の真ん中）です。手数料は入りません。すべての足に気配のあった時間だけで計算します。1 時間の途中の値と、時ちょうどをまたがずに決済した足の途中の含み損は入らないので、値は「${APPROX}」です。買い手のいない時間は、ごく安い足だけ、買いの足は 0・売りの足は直前の値で数えます。気配の無い平日は、1 日までは休みの日とみなします。決済の値だけは記録した損益です。判定と集計には使いません。`;

/** 「i」の文 */
export function openPnlInfo(v: OpenPnlView): string {
  if (v.phase === 'blocked' && v.reason === 'noSource') return NO_SOURCE_INFO;
  if (v.phase === 'blocked' && v.reason === 'notTarget') return NOT_TARGET_INFO;
  if (v.phase === 'blocked' && v.reason === 'noViSource') return VI_PRICES_INFO;
  if (v.phase === 'blocked' ? v.option : v.position !== undefined) return OPTION_INFO;
  const head = '当時の足の高値・安値から計算した、保有中の損益です。手数料とスワップは入りません。';
  const tail = '判定と集計には使いません。';
  if (v.phase !== 'ready' || v.position !== undefined) return `${head}${tail}`;
  const { loss, profit, shifts } = v.result;
  const parts = [
    head,
    `最大は${TIMEFRAME_NAME[v.timeframe].replace(' ', '')}で計算し、見る時間足を替えても変わりません。`,
  ];
  if (v.trade.entries.length > 1) parts.push('買い増しの前後で、そのときの数量で数えます。');
  if (v.index !== null) {
    parts.push(
      `足は${v.index} の値で、取引した先物そのものの値ではありません。記録したイン・決済との差を直していますが、間の値は「${APPROX}」です。`,
    );
  } else if (shifts.some((s) => s.shift !== 0)) {
    parts.push('足の値と記録した価格の差は、イン・決済に合わせて直しています。');
  }
  // あり得た最大は、表示が変わるときだけ
  const may = (
    [
      ['含み損', loss],
      ['含み益', profit],
    ] as const
  ).flatMap(([name, p]) => {
    const text = mainText(pnlText(v, p.possible));
    return p.approx && text !== mainText(pnlText(v, p.move)) ? [`最大の${name}は ${text}`] : [];
  });
  if (may.length > 0) {
    parts.push(
      `約定の時刻を含む足には、入る前や出た後の値も混ざるので使っていません。入れると、${may.join('、')} です。`,
    );
  }
  return [...parts, tail].join('');
}

// ── 段 ──

/** 段に描く形（値の単位は R。1R が無ければ金額） */
export interface PnlPane {
  readonly points: readonly ({
    readonly close: number;
    readonly range: { readonly lo: number; readonly hi: number } | null;
  } | null)[];
  readonly marks: readonly {
    readonly kind: 'loss' | 'profit' | 'exit';
    readonly index: number;
    readonly value: number;
  }[];
  readonly scale: PriceScale;
  /** −1R の線を引くか */
  readonly risk: boolean;
}

function lineOf(v: Extract<OpenPnlView, { readonly phase: 'ready' }>, data: BarsData, ms: number) {
  if (v.position !== undefined)
    return optionOpenPnlLine(v.position, v.result.points, data.bars, ms);
  const shifts = data.symbol === v.symbol ? v.result.shifts : shiftsOf(v.trade, data.bars, ms);
  return openPnlLine(v.trade, data.bars, ms, shifts);
}

/**
 * 見ている時間足の足 → 段の形。目盛りは保有の全体（最大・決済・0・−1R）で決める = 横に動かしても上下に揺れない。
 * 足の値のずれは、最大と同じ出どころならその値を、違う出どころなら見ている足から出す
 */
export function pnlPane(v: OpenPnlView | null, data: BarsData): PnlPane | null {
  if (v?.phase !== 'ready') return null;
  const { trade, result } = v;
  const barMs = BAR_MS[data.timeframe];
  const k = trade.risk !== undefined ? 1 / trade.risk : (trade.unit as number);
  const points = lineOf(v, data, barMs).map((p) =>
    p === null
      ? null
      : { close: p.close * k, range: p.range && { lo: p.range.lo * k, hi: p.range.hi * k } },
  );
  const risk = trade.risk !== undefined;
  const values = [
    0,
    ...(risk ? [-1] : []),
    result.loss.move * k,
    result.profit.move * k,
    result.exit * k,
  ];
  let min = Math.min(...values);
  let max = Math.max(...values);
  for (const p of points) {
    if (!p) continue;
    min = Math.min(min, p.close, p.range?.lo ?? p.close);
    max = Math.max(max, p.close, p.range?.hi ?? p.close);
  }
  const pad = (max - min) * 0.06 || 1;
  const mark = (kind: PnlPane['marks'][number]['kind'], time: number, move: number) => {
    // 気配の時刻は 1 時間の終わりなので、その値で終わる足に付ける
    const at = v.position !== undefined && time !== trade.exit.time ? time - 1 : time;
    const index = barIndexAt(data.bars, data.timeframe, at);
    return index === null ? [] : [{ kind, index, value: move * k }];
  };
  return {
    points,
    marks: [
      ...(result.loss.move < 0 ? mark('loss', result.loss.time, result.loss.move) : []),
      ...(result.profit.move > 0 ? mark('profit', result.profit.time, result.profit.move) : []),
      ...mark('exit', trade.exit.time, result.exit),
    ],
    scale: { min: min - pad, max: max + pad },
    risk,
  };
}

/** 選んだ足の含み損益の文字（保有していない足は「–」） */
function pointText(v: Extract<OpenPnlView, Source>, pane: PnlPane | null, index: number): string[] {
  const p = pane?.points[index];
  if (!p) return ['–'];
  const k = v.trade.risk ?? 1 / (v.trade.unit as number);
  const t = pnlText(v, p.close * k);
  return [t.r, t.money].filter((x): x is string => x !== null);
}

/**
 * 段の名前の行の値: 足を選んでいればその足の終わりの値、いなければ最大。幅に入る所まで。おおよその値には「約」を付ける（全画面では
 * カードの下の行が見えないので、ここだけが印。どの幅でも省かない）。指数の値で描いた先物は、選んだ足の値もおおよそ
 */
export function pnlRow(
  v: Extract<OpenPnlView, Source>,
  pane: PnlPane | null,
  index: number | null,
  width: number,
): string {
  const room = width - 12 - textW(openPnlPaneName(v));
  const longest = (texts: readonly string[]) => texts.find((t) => textW(t) <= room) ?? '';
  if (v.phase === 'wait') return longest([OPEN_PNL_WAIT]);
  if (v.phase === 'none') return longest([OPEN_PNL_NONE]);
  if (index !== null) {
    const parts = pointText(v, pane, index);
    const about = isRough(v) && pane?.points[index] ? ABOUT : '';
    return longest([about + parts.join(' '), about + (parts[0] as string)]);
  }
  const { loss, profit } = v.result;
  // 確かな最大が 0 で、約定の足ではあったかもしれないとき: 「約 ±0.0R」は小さいと読めるので、数を出さない（下の行と「i」に書く）
  const text = (p: OpenPnlPeak) =>
    p.approx && p.move === 0 ? '–' : (p.approx ? ABOUT : '') + mainText(pnlText(v, p.move));
  const [a, b] = [text(loss), text(profit)];
  // オプションは段の名前が長いので、金額が並ばない幅では含み損だけにする（空にしない。両方はカードの下の行にある）
  const lossOnly = v.position !== undefined ? [`含み損 ${a}`, a] : [];
  return longest([`最大 ${a} / ${b}`, `${a} / ${b}`, ...lossOnly]);
}

/** 選んだ足の読み上げ */
export function pnlSpeech(
  v: OpenPnlView | null,
  pane: PnlPane | null,
  index: number | null,
): string {
  if (v?.phase !== 'ready' || index === null) return '';
  return pane?.points[index]
    ? `足の終わりの含み損益${v.position !== undefined ? PREMIUM_NOTE : ''} ${isRough(v) ? `${APPROX} ` : ''}${pointText(v, pane, index).join('、')}`
    : 'この足では保有していません';
}
