// 当時のチャートの指標（#446・設計書 C136）の描く形の純関数。計算は core/technicals.ts、期間・色・表示は core/chart-settings.ts。
// - 移動平均は価格の図に重ね、値幅は広げない（足が潰れない）。見えている所がすべて図の外なら名前に ↑ / ↓
// - RSI・ストキャスティクスは 0〜100 で固定、MACD は見えている範囲の値に合わせて 0 を含める
// - 値の無い所は描かない。見えている所に 1 つも無ければ、名前の後ろに理由（足不足 52/75本・75本目から）
// - 名前の行は「線の見本 + 名前 + 値」。文字は文字の色で、色は見本の線だけ（%D とシグナルは破線）
import type { ChartSettings, ColorKey, IndColor } from '../../../core/chart-settings';
import { ema, macd, rsi, type Series, stochastic } from '../../../core/technicals';
import type { Bar, BarsShape, PriceScale } from './bars-chart';

type Range = { readonly from: number; readonly to: number };

export interface IndLine {
  readonly key: ColorKey;
  readonly color: IndColor;
  readonly dash: boolean;
  /** 名前の行の線の名前（期間・%K など。無ければ空） */
  readonly label: string;
  readonly values: Series;
  /** 最初の値が出る足（何本目か） */
  readonly need: number;
  readonly digits: number;
}

export interface IndPane {
  readonly id: 'rsi' | 'stoch' | 'macd';
  readonly name: string;
  /** 読み上げの名前 */
  readonly spoken: string;
  readonly lines: readonly IndLine[];
  /** 棒（MACD − シグナル） */
  readonly hist: Series | null;
  /** 横の細い線の値 */
  readonly guides: readonly number[];
  /** 目盛りの範囲（null = 見えている範囲の値に合わせる） */
  readonly fixed: PriceScale | null;
}

export interface Indicators {
  readonly emas: readonly IndLine[];
  readonly panes: readonly IndPane[];
  /** 足の本数 */
  readonly count: number;
}

/** 設定 → 縦の割り付けの形（足を読む前から決まる = 読み込み中も同じ高さ） */
export function shapeOf(s: ChartSettings): BarsShape {
  const panes = [s.show.rsi, s.show.stoch, s.show.macd].filter(Boolean).length;
  return { legend: s.show.ema, panes: panes as BarsShape['panes'] };
}

/** 図の高さを決めるクラス（bars.css） */
export const shapeClass = (shape: BarsShape | undefined): string =>
  !shape
    ? ''
    : `${shape.legend ? ' bars--legend' : ''}${shape.panes > 0 ? ` bars--panes${shape.panes}` : ''}`;

/** 価格の指標の小数の桁（整数の桁と合わせて 6 桁。名前の行の幅をそろえる） */
export function digitsOf(price: number): number {
  const v = Math.abs(price);
  if (!(v > 0) || !Number.isFinite(v)) return 2;
  return Math.min(8, Math.max(0, 5 - Math.floor(Math.log10(v))));
}

export function indicatorsOf(bars: readonly Bar[], s: ChartSettings): Indicators {
  const closes = bars.map((b) => b.close);
  const { periods: p, colors, show } = s;
  const digits = digitsOf(closes.at(-1) ?? 0);
  const line = (
    key: ColorKey,
    label: string,
    values: Series,
    need: number,
    d: number,
    dash = false,
  ): IndLine => ({ key, color: colors[key], dash, label, values, need, digits: d });
  const panes: IndPane[] = [];
  if (show.rsi) {
    panes.push({
      id: 'rsi',
      name: `RSI ${p.rsi}`,
      spoken: 'RSI',
      lines: [line('rsi', '', rsi(closes, p.rsi), p.rsi + 1, 1)],
      hist: null,
      guides: [70, 30],
      fixed: { min: 0, max: 100 },
    });
  }
  if (show.stoch) {
    const v = stochastic(bars, p.stochK, p.stochSmooth, p.stochD);
    const need = p.stochK + p.stochSmooth - 1;
    panes.push({
      id: 'stoch',
      name: `ストキャス ${p.stochK}/${p.stochSmooth}/${p.stochD}`,
      spoken: 'ストキャスティクス',
      lines: [
        line('stochK', '%K', v.k, need, 1),
        line('stochD', '%D', v.d, need + p.stochD - 1, 1, true),
      ],
      hist: null,
      guides: [80, 20],
      fixed: { min: 0, max: 100 },
    });
  }
  if (show.macd) {
    const v = macd(closes, p.macdFast, p.macdSlow, p.macdSignal);
    panes.push({
      id: 'macd',
      name: `MACD ${p.macdFast}/${p.macdSlow}/${p.macdSignal}`,
      spoken: 'MACD',
      lines: [
        line('macd', '', v.macd, p.macdSlow, digits),
        line('macdSignal', 'シグナル', v.signal, p.macdSlow + p.macdSignal - 1, digits, true),
      ],
      hist: v.hist,
      guides: [0],
      fixed: null,
    });
  }
  const keys = ['ema1', 'ema2', 'ema3'] as const;
  return {
    emas: show.ema ? keys.map((k) => line(k, String(p[k]), ema(closes, p[k]), p[k], digits)) : [],
    panes,
    count: bars.length,
  };
}

const visible = (values: Series, range: Range): readonly number[] =>
  values.slice(Math.max(0, range.from), range.to + 1).filter((v): v is number => v !== null);

/** 段の目盛りの範囲 */
export function paneScale(pane: IndPane, range: Range): PriceScale {
  if (pane.fixed) return pane.fixed;
  const all = [...pane.lines.map((l) => l.values), ...(pane.hist ? [pane.hist] : [])];
  let min = 0;
  let max = 0;
  for (const s of all)
    for (const v of visible(s, range)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  if (max - min <= 0) return { min: -1, max: 1 };
  const pad = (max - min) * 0.05;
  return { min: min - pad, max: max + pad };
}

/** 段の上の、名前の行のために空ける高さ（線が名前と値の文字に重ならない。低い段では線を優先して狭める） */
export const paneTop = (h: number): number => (h >= 36 ? 15 : h * 0.3);

/** 値の高さ（下の端は 2px 空けて、線が段の境に接しない） */
export const paneY = (s: PriceScale, v: number, h: number): number => {
  const top = paneTop(h);
  return top + ((s.max - v) / (s.max - s.min)) * Math.max(1, h - top - 2);
};

const r2 = (n: number) => Math.round(n * 100) / 100;

/** 値の並び → 折れ線（値の無い所で切る。from〜to の足だけ） */
export function linePath(
  values: Series,
  from: number,
  to: number,
  x: (i: number) => number,
  y: (v: number) => number,
): string {
  let d = '';
  let pen = false;
  for (let i = Math.max(0, from); i <= Math.min(values.length - 1, to); i++) {
    const v = values[i];
    if (v === null || v === undefined || !Number.isFinite(v)) {
      pen = false;
      continue;
    }
    d += `${pen ? 'L' : 'M'}${r2(x(i))} ${r2(y(v))}`;
    pen = true;
  }
  return d;
}

/** 見えている所の移動平均がすべて図の外なら、その側 */
export function emaAway(values: Series, range: Range, scale: PriceScale): '↑' | '↓' | '' {
  const v = visible(values, range);
  if (v.length === 0) return '';
  if (v.every((x) => x > scale.max)) return '↑';
  return v.every((x) => x < scale.min) ? '↓' : '';
}

export const formatInd = (v: number, digits: number): string => {
  const s = Math.abs(v).toFixed(digits);
  return v < 0 && Number(s) !== 0 ? `−${s}` : s;
};

/** 見えている所に値が 1 つも無い理由（あれば空） */
export function missingText(line: IndLine, count: number, range: Range, short = false): string {
  if (count < line.need) return `${short ? '' : '足不足 '}${count}/${line.need}本`;
  return visible(line.values, range).length === 0 ? `${line.need}本目から` : '';
}

// ── 名前の行 ──

export type RowPart =
  | {
      readonly kind: 'text';
      readonly x: number;
      readonly text: string;
      readonly tone: 'name' | 'value' | 'note';
    }
  | {
      readonly kind: 'swatch';
      readonly x: number;
      readonly color: IndColor;
      readonly dash: boolean;
    };

export const SWATCH_W = 11;

/** 12px の文字の幅の見積もり（桁をそろえた数字 7.6px・区切り 4.5px・かな漢字 12px） */
export function textW(text: string): number {
  let w = 0;
  for (const c of text)
    w += /[. ]/.test(c) ? 4 : c === '/' ? 6 : c === '%' ? 10 : c.charCodeAt(0) > 0x2fff ? 12 : 7.6;
  return w;
}

interface RowItem {
  readonly line: IndLine;
  readonly label: string;
  readonly value: string;
  readonly note: string;
}

function placeRow(name: string, items: readonly RowItem[]): { parts: RowPart[]; width: number } {
  const parts: RowPart[] = [];
  let x = 4;
  const text = (t: string, tone: 'name' | 'value' | 'note') => {
    if (t === '') return;
    parts.push({ kind: 'text', x, text: t, tone });
    x += textW(t) + 4;
  };
  text(name, 'name');
  for (const it of items) {
    x += 3;
    parts.push({ kind: 'swatch', x, color: it.line.color, dash: it.line.dash });
    x += SWATCH_W + 3;
    text(it.label, 'name');
    text(it.value, 'value');
    text(it.note, 'note');
  }
  return { parts, width: x };
}

/**
 * 名前の行の部品（index = 選んだ・指した足。null は値なし）。幅に入らなければ、段は線の名前を、移動平均は「足不足」の 3 文字を省く
 * （線の形と並び・読み上げは残る）
 */
export function indicatorRow(
  name: string,
  lines: readonly IndLine[],
  a: {
    readonly count: number;
    readonly range: Range;
    readonly index: number | null;
    readonly width: number;
    readonly scale?: PriceScale;
  },
): readonly RowPart[] {
  const items = (compact: boolean): RowItem[] =>
    lines.map((line) => {
      const note = missingText(line, a.count, a.range, compact);
      const v = a.index === null ? undefined : line.values[a.index];
      const away = a.scale ? emaAway(line.values, a.range, a.scale) : '';
      return {
        line,
        label: `${compact && !a.scale ? '' : line.label}${away}`,
        value: note !== '' || v === undefined ? '' : v === null ? '–' : formatInd(v, line.digits),
        note,
      };
    });
  const full = placeRow(name, items(false));
  return full.width <= a.width ? full.parts : placeRow(name, items(true)).parts;
}

/** 選んだ足の値の読み上げ（選んでいなければ、足りなくて出ていない指標だけ） */
export function indicatorSpeech(ind: Indicators, index: number | null): string {
  const say = (name: string, line: IndLine): string => {
    const head = [name, line.label].filter(Boolean).join(' ');
    if (ind.count < line.need) {
      return `${head} は足が足りません（${line.need}本要るところ ${ind.count}本）`;
    }
    if (index === null) return '';
    const v = line.values[index];
    return v === null || v === undefined
      ? `${head} はこの足ではまだ値がありません`
      : `${head} ${formatInd(v, line.digits)}`;
  };
  return [
    ...ind.emas.map((l) => say('EMA', l)),
    ...ind.panes.flatMap((p) => p.lines.map((l) => say(p.spoken, l))),
  ]
    .filter((t) => t !== '')
    .join('、');
}
