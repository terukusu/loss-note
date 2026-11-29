// AI の答えの数字の照合（#305。設計書 C88・8.2）。純関数（DOM・通信なし）。
// 答えの R（「−1.2R」「+2R」）・%（「75%」）・件数（「3 件」）を、その会話の道具の結果・先に計算した結果（照らす元）・本人の文・
// 決まりの値と照らし、合わない数に印を付ける（画面は点線と答えの下の 1 行。作り話を本人が見分けられるように）。
// - 照らす元の単位はキーの名前で決める（chat-tools.ts の結果と同じ規則）: `*_r`・`r` → R、`*_pct` → %、`*_count`・
//   `grade_counts` の中 → 件。文字の値（理由の文「過剰リスク（2.5%）」）の中の R・%・件も元に入れる
// - 一致: 元の値をトークンの小数の桁に四捨五入した絶対値がトークンの絶対値と同じ。符号を書いたトークン（+ / − / -）は向きも
//   合うこと。件数は整数で同じ
// - 数えないもの: 日付・時刻・番号・節の番号・単位の無い数（照らすのは R・%・件だけ。やり過ぎない）
// 考え方は option-simulator（MIT・同じオーナー）の ui/view/aiNumbers.ts から（金額・水準の照合は loss-note では送らないので要らない）

export type NumClass = 'r' | 'pct' | 'count';

export interface NumSources {
  readonly r: readonly number[];
  readonly pct: readonly number[];
  readonly count: readonly number[];
}

export const EMPTY_SOURCES: NumSources = { r: [], pct: [], count: [] };

/** 決まりの値（1R・−1R・計画どおり率の 5 件・連勝の 2 件・許容リスクの 1〜2%。判定の決まりの文書の数） */
export const RULE_VALUES: NumSources = { r: [1, -1, 0, 0.1], pct: [1, 2], count: [5, 2] };

/**
 * 数のトークン（R・%・件）。全角の数字・符号も受ける。「1 件ずつ」は数え方の言い方で件数ではないので数えない
 * （#306 の 2 回目の評価の v04）
 */
export const NUM_TOKEN =
  /(^|[^0-9０-９.．A-Za-z])([+＋\-−－]?)([0-9０-９]+(?:[,，][0-9０-９]{3})*(?:[.．][0-9０-９]+)?)\s?(R|%|％|件)(?!\s?ずつ)/g;

const half = (s: string) =>
  s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[．]/g, '.');

export interface NumToken {
  /** 元の文字列の中の位置（符号を含む） */
  readonly start: number;
  readonly end: number;
  readonly raw: string;
  readonly value: number;
  readonly decimals: number;
  readonly cls: NumClass;
  readonly signed: boolean;
}

const clsOf = (unit: string): NumClass => (unit === 'R' ? 'r' : unit === '件' ? 'count' : 'pct');

/** 文 → 数のトークン（R・%・件） */
export function numTokens(text: string): NumToken[] {
  const out: NumToken[] = [];
  for (const m of text.matchAll(NUM_TOKEN)) {
    const lead = m[1] ?? '';
    const sign = m[2] ?? '';
    const digits = half(m[3] ?? '').replace(/[,，]/g, '');
    const unit = m[4] ?? '';
    const start = (m.index ?? 0) + lead.length;
    const end = (m.index ?? 0) + m[0].length;
    const abs = Number(digits);
    if (!Number.isFinite(abs)) continue;
    const dot = digits.indexOf('.');
    const negative = sign !== '' && sign !== '+' && sign !== '＋';
    out.push({
      start,
      end,
      raw: text.slice(start, end),
      value: negative ? -abs : abs,
      decimals: dot < 0 ? 0 : digits.length - dot - 1,
      cls: clsOf(unit),
      signed: sign !== '',
    });
  }
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function keyClass(key: string, parent: string | null): NumClass | null {
  if (parent === 'grade_counts') return 'count';
  if (key === 'r' || key.endsWith('_r')) return 'r';
  if (key.endsWith('_pct')) return 'pct';
  if (key.endsWith('_count')) return 'count';
  return null;
}

/** 照らす元を集める（道具の結果・先に計算した結果の値と、本人の文）。決まりの値を足す */
export function collectSources(
  values: readonly unknown[],
  texts: readonly string[] = [],
): NumSources {
  const r: number[] = [...RULE_VALUES.r];
  const pct: number[] = [...RULE_VALUES.pct];
  const count: number[] = [...RULE_VALUES.count];
  const add = { r, pct, count };
  const fromText = (s: string) => {
    for (const t of numTokens(s)) add[t.cls].push(t.value);
  };
  const walk = (v: unknown, key: string | null, parent: string | null) => {
    if (typeof v === 'number' && Number.isFinite(v) && key !== null) {
      const c = keyClass(key, parent);
      if (c) add[c].push(v);
    } else if (typeof v === 'string') fromText(v);
    else if (Array.isArray(v)) {
      count.push(v.length);
      for (const x of v) walk(x, key, parent);
    } else if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, k, key);
  };
  for (const v of values) walk(v, null, null);
  for (const s of texts) fromText(s);
  return { r, pct, count };
}

const round = (x: number, d: number) => {
  const f = 10 ** d;
  return Math.round(Math.abs(x) * f + 1e-9) / f;
};

/** トークンが照らす元のどれかと合うか */
export function matches(t: NumToken, src: NumSources): boolean {
  const list = src[t.cls];
  return list.some((v) => {
    if (t.cls === 'count') return Number.isInteger(t.value) && v === Math.abs(t.value);
    if (round(v, t.decimals) !== Math.abs(t.value)) return false;
    if (!t.signed || Math.abs(t.value) === 0) return true;
    return Math.sign(v) === Math.sign(t.value) || round(v, t.decimals) === 0;
  });
}

/** 答え → 合わない数のトークン（照らす元が無ければ照らさない = 空） */
export function unmatchedTokens(text: string, src: NumSources | null): NumToken[] {
  if (src === null) return [];
  return numTokens(text).filter((t) => !matches(t, src));
}

/** 印の数字の説明（答えの下の 1 行） */
export const UNVERIFIED_NOTE =
  '点線の数字は、読んだ取引・集計の値と合いませんでした。取引の画面で見直してください。';
/** 印の数字の読み上げの添え */
export const UNVERIFIED_SR = '（読んだ値と合わない数字）';
