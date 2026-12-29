// 当時のチャートの指標（#446・設計書 C136）の描く形の純関数。計算は core/technicals.ts、期間・色・表示は core/chart-settings.ts。
// - 移動平均は価格の図に重ね、値幅は広げない（足が潰れない）。見えている所がすべて図の外なら名前に ↑ / ↓
// - 一目均衡表（#477・C145）も価格の図に重ね、値幅は広げない。足・移動平均・印・LC の線より後ろ。最後の足より先は描かない。雲は先行 1 と 2 の
//   間の薄い面で、下降の雲だけ斜線を入れ、名前の行と読み上げでも「上昇の雲」「下降の雲」と言う
// - RSI・ストキャスティクスは 10〜90（見えている値がはみ出すときだけ 0・100 の側へ広げる）、MACD は見えている範囲の値に合わせて 0 を含める
// - 計算の始まりの近くは、始まる前の足が無い分だけ本来の値から大きくずれる（RSI 14 の最初の値で平均 6・最大 27）。ずれが読み違えない
//   大きさ（RSI で平均 1 未満）に収まるまでの足は描かない・値も出さない（SETTLE）
// - 値の無い所は描かない。見えている所に 1 つも無ければ、名前の後ろに理由（足不足 52/75本・75本目から）
// - 名前の行は「線の見本 + 名前 + 値」。文字は文字の色で、色は見本の線だけ（%D とシグナルは破線）
import type { ChartSettings, ColorKey, IndColor } from '../../../core/chart-settings';
import { ema, ichimoku, macd, rsi, type Series, stochastic } from '../../../core/technicals';
import { type Bar, type BarsShape, legendRowsIn, type PriceScale } from './bars-chart';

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
  /** 値の出る最後の足（何本目か。遅行スパンだけ = 後ろの足の終値が要る） */
  readonly last?: number;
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
  /** 目盛りの範囲（null = 見えている範囲の値に合わせる。0〜100 の指標は、はみ出す値が見えているときだけ広げる） */
  readonly fixed: PriceScale | null;
}

export interface IchimokuLines {
  /** 名前と期間 */
  readonly name: string;
  /** 名前の行の 1 行目（転換線・基準線・遅行スパン）と 2 行目（先行スパン 1・2。間が雲） */
  readonly main: readonly IndLine[];
  readonly spans: readonly [IndLine, IndLine];
}

export interface Indicators {
  readonly emas: readonly IndLine[];
  readonly ichimoku: IchimokuLines | null;
  readonly panes: readonly IndPane[];
  /** 足の本数 */
  readonly count: number;
}

/** 設定 → 縦の割り付けの形（足を読む前から決まる = 読み込み中も同じ高さ） */
export function shapeOf(s: ChartSettings): BarsShape {
  const panes = [s.show.rsi, s.show.stoch, s.show.macd].filter(Boolean).length;
  return { legend: s.show.ema, ...(s.show.ichimoku ? { ichimoku: 2 } : {}), panes };
}

/** 図の高さを決めるクラス（bars.css） */
export function shapeClass(shape: BarsShape | undefined): string {
  if (!shape) return '';
  const rows = legendRowsIn(shape);
  return `${rows > 0 ? ` bars--legend${rows > 1 ? rows : ''}` : ''}${shape.panes > 0 ? ` bars--panes${shape.panes}` : ''}`;
}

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
  ): IndLine => ({
    key,
    color: colors[key],
    dash,
    label,
    values: from(values, need),
    need,
    digits: d,
  });
  const ichimokuOf = (): IchimokuLines => {
    const [t, k, b, shift] = [p.ichiTenkan, p.ichiKijun, p.ichiSpan, p.ichiShift];
    const v = ichimoku(bars, t, k, b, shift);
    const by = shift - 1;
    return {
      name: `一目 ${t}/${k}/${b}/${shift}`,
      main: [
        line('ichiTenkan', '転換', v.tenkan, t, digits),
        line('ichiKijun', '基準', v.kijun, k, digits),
        {
          ...line('ichiLagging', '遅行', v.lagging, 1, digits, true),
          need: shift,
          last: bars.length - by,
        },
      ],
      spans: [
        line('ichiSpanA', '先行1', v.spanA, Math.max(t, k) + by, digits),
        line('ichiSpanB', '先行2', v.spanB, b + by, digits, true),
      ],
    };
  };
  const panes: IndPane[] = [];
  if (show.rsi) {
    panes.push({
      id: 'rsi',
      name: `RSI ${p.rsi}`,
      spoken: 'RSI',
      lines: [line('rsi', '', rsi(closes, p.rsi), SETTLE.rsi(p.rsi), 1)],
      hist: null,
      guides: [70, 30],
      fixed: { min: 10, max: 90 },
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
      fixed: { min: 10, max: 90 },
    });
  }
  if (show.macd) {
    const v = macd(closes, p.macdFast, p.macdSlow, p.macdSignal);
    const signal = SETTLE.signal(p.macdSlow, p.macdSignal);
    panes.push({
      id: 'macd',
      name: `MACD ${p.macdFast}/${p.macdSlow}/${p.macdSignal}`,
      spoken: 'MACD',
      lines: [
        line('macd', '', v.macd, SETTLE.macd(p.macdSlow), digits),
        line('macdSignal', 'シグナル', v.signal, signal, digits, true),
      ],
      hist: from(v.hist, signal),
      guides: [0],
      fixed: null,
    });
  }
  const keys = ['ema1', 'ema2', 'ema3'] as const;
  return {
    emas: show.ema ? keys.map((k) => line(k, String(p[k]), ema(closes, p[k]), p[k], digits)) : [],
    ichimoku: show.ichimoku ? ichimokuOf() : null,
    panes,
    count: bars.length,
  };
}

/**
 * 描き始める足（何本目か）。始まりの平均の名残が消えるまで待つ。合成の足 1,500 通り（1 本の値動き ±1%）で、十分に長い足で計算した値と
 * 比べて決めた: RSI は 3 × 期間 + 1 本目でずれの平均が 0.8（95% が 2.0 未満）、MACD は 1.75 × 長期・シグナルは 2 × 長期 + 1 本目で
 * ずれの平均が MACD の普段の大きさの約 1 割。移動平均もずれる（EMA 75 の描き始めで価格の平均 0.5% 前後）が、一般のチャートと同じく期間の本数から描く
 */
export const SETTLE = {
  rsi: (n: number) => 3 * n + 1,
  macd: (slow: number) => Math.ceil(1.75 * slow),
  signal: (slow: number, n: number) => Math.max(slow + n - 1, 2 * slow + 1),
} as const;

const from = (values: Series, need: number): Series =>
  values.map((v, i) => (i < need - 1 ? null : v));

const visible = (values: Series, range: Range): readonly number[] =>
  values.slice(Math.max(0, range.from), range.to + 1).filter((v): v is number => v !== null);

/** 段の目盛りの範囲 */
export function paneScale(pane: IndPane, range: Range): PriceScale {
  const all = [...pane.lines.map((l) => l.values), ...(pane.hist ? [pane.hist] : [])];
  let { min, max } = pane.fixed ?? { min: 0, max: 0 };
  for (const s of all)
    for (const v of visible(s, range)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  if (pane.fixed) return { min, max };
  // 全く動かない足の計算の誤差（価格の 1e-9 倍）に目盛りを合わせない
  if (max - min <= 10 ** -((pane.lines[0]?.digits ?? 0) + 4)) return { min: -1, max: 1 };
  const pad = (max - min) * 0.05;
  return { min: min - pad, max: max + pad };
}

/** 段の上の、名前の行のために空ける高さ（線が名前と値の文字に重ならない。低すぎる段では線を優先して狭める） */
export const paneTop = (h: number): number => (h >= 32 ? 18 : h * 0.3);

/** 値の高さ（下の端は 2px 空けて、線が段の境に接しない） */
export const paneY = (s: PriceScale, v: number, h: number): number => {
  const top = paneTop(h);
  return top + ((s.max - v) / (s.max - s.min)) * Math.max(1, h - top - 2);
};

/** 目盛りの数字を置く値（数字どうしが接する低い段では上の 1 つだけ。横の線はどれも描く） */
export function paneTicks(
  pane: IndPane,
  scale: PriceScale,
  h: number,
): readonly { readonly value: number; readonly y: number }[] {
  const out: { value: number; y: number }[] = [];
  for (const value of pane.guides) {
    const y = paneY(scale, value, h);
    if (out.every((t) => Math.abs(t.y - y) >= 13)) out.push({ value, y });
  }
  return out;
}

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

// ── 雲 ──

export interface CloudPaths {
  readonly up: string;
  readonly down: string;
}

/** 先行スパン 1（a）と 2（b）の間の面。a が上 = 上昇の雲、下 = 下降の雲（交わる所で分ける。どちらかの値の無い所は描かない） */
export function cloudPaths(
  a: Series,
  b: Series,
  from: number,
  to: number,
  x: (i: number) => number,
  y: (v: number) => number,
): CloudPaths {
  type Pt = readonly [at: number, a: number, b: number];
  const out = { up: '', down: '' };
  let run: Pt[] = [];
  let side = 0;
  const flush = (next: Pt[] = []) => {
    if (run.length > 1 && side !== 0) {
      const at = (i: number, v: number) => `${r2(x(i))} ${r2(y(v))}`;
      const top = run.map(([i, v]) => at(i, v));
      const bottom = run.map(([i, , v]) => at(i, v)).reverse();
      out[side > 0 ? 'up' : 'down'] += `M${[...top, ...bottom].join('L')}Z`;
    }
    run = next;
    side = 0;
  };
  for (let i = Math.max(0, from); i <= Math.min(a.length - 1, to); i++) {
    const [va, vb] = [a[i], b[i]];
    if (typeof va !== 'number' || typeof vb !== 'number') {
      flush();
      continue;
    }
    const now = Math.sign(va - vb);
    const last = run.at(-1);
    if (last && now !== 0 && side !== 0 && now !== side) {
      const d = last[1] - last[2];
      const t = d / (d - (va - vb));
      const v = last[1] + (va - last[1]) * t;
      const cross: Pt = [i - 1 + t, v, v];
      run.push(cross);
      flush([cross]);
    }
    run.push([i, va, vb]);
    if (now === 0) flush([[i, va, vb]]);
    else side = now;
  }
  flush();
  return out;
}

/** その足の雲（先行スパン 1・2 のどちらかの値が無い・同じ値なら空） */
export function cloudName(c: IchimokuLines, index: number | null): string {
  const [a, b] = index === null ? [] : c.spans.map((l) => l.values[index]);
  if (typeof a !== 'number' || typeof b !== 'number' || a === b) return '';
  return a > b ? '上昇の雲' : '下降の雲';
}

/** 見えている所の線（移動平均・一目均衡表）がすべて図の外なら、その側 */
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
  if (visible(line.values, range).length > 0) return '';
  return line.last !== undefined && range.from >= line.last
    ? `${line.last}本目まで`
    : `${line.need}本目から`;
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
 * 名前の行の部品と幅（index = 選んだ・指した足。null は値なし）。幅に入らなければ順に短くする（線の形と並び・読み上げは残る）:
 * 段は線の名前を省く。移動平均は値の小数を 1 桁 → 名前「EMA」→ 小数をもう 1 桁・「足不足」の 3 文字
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
): { readonly parts: readonly RowPart[]; readonly width: number } {
  const ema = a.scale !== undefined;
  const row = (level: number) =>
    placeRow(
      ema && level >= 2 ? '' : name,
      lines.map((line) => {
        const note = missingText(line, a.count, a.range, level > 0);
        const v = a.index === null ? undefined : line.values[a.index];
        const away = a.scale ? emaAway(line.values, a.range, a.scale) : '';
        const cut = ema ? Math.min(level, 1) + (level >= 3 ? 1 : 0) : 0;
        return {
          line,
          label: `${!ema && level > 0 ? '' : line.label}${away}`,
          value:
            note !== '' || v === undefined
              ? ''
              : v === null
                ? '–'
                : formatInd(v, Math.max(0, line.digits - cut)),
          note,
        };
      }),
    );
  let got = row(0);
  for (let level = 1; level <= (ema ? 3 : 1) && got.width > a.width; level++) got = row(level);
  return got;
}

type RowAt = Parameters<typeof indicatorRow>[2] & { readonly scale: PriceScale };
export interface LegendRow {
  readonly id: string;
  readonly parts: readonly RowPart[];
  readonly width: number;
}

/**
 * 一目均衡表の名前の行（1 行にまとめるか 2 行）。幅に入らなければ順に短くする: 期間 → 小数を 1 桁 → 名前 → 線の名前を 1 文字ずつ →
 * 小数をもう 1 桁と線の名前（線の見本と並び・読み上げは残る）
 */
function ichimokuRows(c: IchimokuLines, a: RowAt, rows: 1 | 2): readonly LegendRow[] {
  const SHORT: Readonly<Record<string, string>> = {
    転換: '転',
    基準: '基',
    遅行: '遅',
    先行1: '先1',
    先行2: '先2',
  };
  const cloud = cloudName(c, a.index);
  const row = (id: string, names: readonly string[], lines: readonly IndLine[]): LegendRow => {
    const at = (level: number) =>
      placeRow(
        names[Math.min(level, names.length - 1)] ?? '',
        lines.map((line) => {
          const note = missingText(line, a.count, a.range, level > 1);
          const v = a.index === null ? undefined : line.values[a.index];
          const label = level >= 5 ? '' : level >= 4 ? (SHORT[line.label] ?? '') : line.label;
          const digits = Math.max(0, line.digits - (level >= 5 ? 2 : level >= 2 ? 1 : 0));
          return {
            line,
            label: `${label}${emaAway(line.values, a.range, a.scale)}`,
            value: note !== '' || v === undefined ? '' : v === null ? '–' : formatInd(v, digits),
            note,
          };
        }),
      );
    let got = at(0);
    for (let level = 1; level <= 5 && got.width > a.width; level++) got = at(level);
    return { id, ...got };
  };
  const names = [c.name, '一目', '一目', ''];
  if (rows === 1) {
    const with1 = cloud ? [`${c.name} ${cloud}`, cloud, cloud, ''] : names;
    return [row('ichimoku', with1, [...c.main, ...c.spans])];
  }
  return [
    row('ichimoku', names, c.main),
    // 雲の向きは、値を縮めても残す（面の見分けを文字でも言う）
    row('cloud', cloud ? [cloud] : ['雲', '雲', '雲', ''], c.spans),
  ];
}

/** 価格の図の左上の名前の行（上から。移動平均・一目均衡表） */
export function legendRowsOf(ind: Indicators, a: RowAt, shape: BarsShape): readonly LegendRow[] {
  return [
    ...(ind.emas.length > 0 ? [{ id: 'ema', ...indicatorRow('EMA', ind.emas, a) }] : []),
    ...(ind.ichimoku ? ichimokuRows(ind.ichimoku, a, shape.ichimoku ?? 2) : []),
  ];
}

const ICHIMOKU_SPOKEN: Partial<Record<ColorKey, string>> = {
  ichiTenkan: '転換線',
  ichiKijun: '基準線',
  ichiLagging: '遅行スパン',
  ichiSpanA: '先行スパン1',
  ichiSpanB: '先行スパン2',
};

/** 選んだ足の値の読み上げ（選んでいなければ、足りなくて出ていない指標だけ） */
export function indicatorSpeech(ind: Indicators, index: number | null): string {
  const say = (name: string, line: IndLine): string => {
    const head = [name, line.label].filter(Boolean).join(' ');
    if (ind.count < line.need) {
      return `${head} は足が足りません（${line.need}本要るところ ${ind.count}本）`;
    }
    if (index === null) return '';
    const v = line.values[index];
    if (v !== null && v !== undefined) return `${head} ${formatInd(v, line.digits)}`;
    // 遅行スパンは後ろの足に値が無い（「まだ」ではない）
    return line.last !== undefined && index >= line.last
      ? `${head} はこの足には値がありません（${line.last}本目まで）`
      : `${head} はこの足ではまだ値がありません`;
  };
  return [
    ...ind.emas.map((l) => say('EMA', l)),
    ...(ind.ichimoku
      ? [...ind.ichimoku.main, ...ind.ichimoku.spans].map((l) =>
          say('', { ...l, label: ICHIMOKU_SPOKEN[l.key] ?? l.label }),
        )
      : []),
    ind.ichimoku ? cloudName(ind.ichimoku, index) : '',
    ...ind.panes.flatMap((p) => p.lines.map((l) => say(p.spoken, l))),
  ]
    .filter((t) => t !== '')
    .join('、');
}
