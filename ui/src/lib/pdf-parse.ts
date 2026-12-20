// PDF のファイルの作り（字句・オブジェクト・古い形の xref の表・ストリーム）を読む純関数（#391・ADR-0033 の「#391 の追記」）。
// DOM・通信なし（展開はブラウザの DecompressionStream だけ）。eval・ワーカー・wasm を使わない。
// - 読む作り: 古い形の xref の表（/Prev もたどる）・間接のオブジェクト・ストリーム（/Length は直接か間接）・FlateDecode
//   （/DecodeParms の Predictor なし）。xref の表が壊れていればファイルの中の「N G obj」を探して組み直す
// - 読まない作り（PdfError の unsupported）: xref のストリーム・オブジェクトのストリーム・ほかの filter・Predictor
// - 暗号化: trailer の /Encrypt が標準の RC4（V 1・2 / R 2・3）なら encryption、ほかは 'unsupported'。鍵を渡した写し
//   （withKey）がオブジェクトの文字列とストリームを解く（/Encrypt の辞書は解かない）
// - 上限: /Prev は 32 段・入れ子は 64 段・オブジェクトの番号は 1,000,000 未満・展開は 1 本 16 MiB・文書で合わせて 64 MiB
//   （超えたら tooLarge = 展開の爆弾・長すぎる文書を止める）。参照の循環は読み込み中の印で止める
// - 仕事の予算（pdf-budget.ts）: 字句の 1 バイト・オブジェクトの 1 要素・探しの 1 バイト・xref の 1 行・復号の 1 バイト・展開の
//   1 バイトごとに文書の予算を進める（超えたら tooLarge）。endstream の位置は 1 回だけ集めて二分探索で引く
// - 例外の文にファイルの中身・パスワード・鍵を入れない
import { PdfError, type WorkBudget, workBudget } from './pdf-budget';
import type { StandardEncryption } from './pdf-crypto';
import { objectKey, rc4 } from './pdf-crypto';

export { PdfError } from './pdf-budget';

export interface PdfName {
  readonly t: 'name';
  readonly v: string;
}
export interface PdfStr {
  readonly t: 'str';
  readonly v: Uint8Array;
}
export interface PdfRef {
  readonly t: 'ref';
  readonly num: number;
  readonly gen: number;
}
export interface PdfDict {
  readonly t: 'dict';
  readonly v: ReadonlyMap<string, PdfObj>;
}
export interface PdfStream {
  readonly t: 'stream';
  readonly dict: PdfDict;
  readonly raw: Uint8Array;
}
/** 内容のストリームの操作（Tj・Tm など。オブジェクトの中には現れない） */
export interface PdfOp {
  readonly t: 'op';
  readonly v: string;
}
export type PdfObj =
  | null
  | boolean
  | number
  | PdfName
  | PdfStr
  | PdfRef
  | PdfDict
  | PdfStream
  | PdfOp
  | readonly PdfObj[];

const unsupported = (): never => {
  throw new PdfError('unsupported');
};

/**
 * ファイルの中の位置を当てて読む試し（xref の表・オブジェクトの頭・endstream の確かめ）。当てた位置がバイナリの中で長すぎる語に
 * なっても、試しが外れたことにする（読めない作り unsupported だけを受け、予算の tooLarge などはそのまま投げる）
 */
function probe<T>(f: () => T, missed: T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof PdfError && e.kind === 'unsupported') return missed;
    throw e;
  }
}

export const MAX_STREAM_BYTES = 16 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_DEPTH = 64;
const MAX_PREV = 32;
const MAX_OBJECT_NUM = 1_000_000;

// --- 字句 ---

const isWhite = (c: number) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDelim = (c: number) =>
  c === 0x28 || // (
  c === 0x29 || // )
  c === 0x3c || // <
  c === 0x3e || // >
  c === 0x5b || // [
  c === 0x5d || // ]
  c === 0x7b || // {
  c === 0x7d || // }
  c === 0x2f || // /
  c === 0x25; // %
const isRegular = (c: number) => !isWhite(c) && !isDelim(c);

const hexVal = (c: number): number => {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  return -1;
};

const latin1 = (bytes: Uint8Array, from: number, to: number, budget: WorkBudget): string => {
  let s = '';
  for (let i = from; i < to; i++) {
    budget.tick('latin1');
    s += String.fromCharCode(bytes[i] as number);
  }
  return s;
};

/** 語の長さの上限（超えたら unsupported） */
export const MAX_WORD = 4_096;
/** 数として読む語の長さの上限（超えたら unsupported） */
export const MAX_NUMBER_WORD = 64;

const isDigit = (c: number) => c >= 0x30 && c <= 0x39;

/**
 * 語が数の形か（「[+-]? (数字 1 つ以上 [. 数字 0 以上] | . 数字 1 つ以上)」）。正規表現を使わず 1 字ずつ 1 回だけ見る
 * （数字の後に「.」があってもなくてもよい形を正規表現で書くと、数字の長い語で桁の分け方を試し直して 2 乗の仕事になる）
 */
export function isNumberWord(word: string, budget?: WorkBudget): boolean {
  let i = 0;
  const n = word.length;
  if (i < n && (word.charCodeAt(i) === 0x2b || word.charCodeAt(i) === 0x2d)) i++;
  let digits = 0;
  while (i < n && isDigit(word.charCodeAt(i))) {
    budget?.tick('lex');
    i++;
    digits++;
  }
  if (i < n && word.charCodeAt(i) === 0x2e) {
    i++;
    let frac = 0;
    while (i < n && isDigit(word.charCodeAt(i))) {
      budget?.tick('lex');
      i++;
      frac++;
    }
    if (digits === 0 && frac === 0) return false;
  } else if (digits === 0) return false;
  return i === n;
}

/**
 * 語 → 数（数でなければ null）。数の形はそのまま Number、「--5」のような崩れた数（符号が 1 つ以上の後に数字）は先頭の符号を
 * 「-」1 つにして Number（読めなければ 0。PDF の読み手の慣わし）。数として長すぎる語は unsupported
 */
export function wordNumber(word: string, budget?: WorkBudget): number | null {
  if (isNumberWord(word, budget)) {
    if (word.length > MAX_NUMBER_WORD) unsupported();
    return Number(word);
  }
  let k = 0;
  while (k < word.length && (word.charCodeAt(k) === 0x2b || word.charCodeAt(k) === 0x2d)) {
    budget?.tick('lex');
    k++;
  }
  if (k === 0 || k >= word.length || !isDigit(word.charCodeAt(k))) return null;
  if (word.length > MAX_NUMBER_WORD) unsupported();
  // 予算の外（線形: Number は 64 字までの語だけ）
  return Number(`-${word.slice(k)}`) || 0;
}

export type Token =
  | { readonly k: 'num'; readonly v: number }
  | { readonly k: 'name'; readonly v: string }
  | { readonly k: 'str'; readonly v: Uint8Array }
  | { readonly k: 'kw'; readonly v: string }
  | { readonly k: 'punct'; readonly v: '[' | ']' | '<<' | '>>' | '{' | '}' };

/**
 * 字句を 1 つずつ読む（位置を戻せる）。longWords = 長すぎる語（4 KiB 超え・64 字超えの数）の扱い: fail = 読めない作り
 * （xref・trailer・オブジェクト）/ skip = 語の終わりまで読み捨てて意味の無い操作（空の語）にする（内容のストリーム。インラインの
 * 画像の読み違いで残ったバイナリなどで文書ごと止めない。読み捨てる 1 バイトごとに予算は進める）
 */
export class Lexer {
  pos: number;
  constructor(
    readonly bytes: Uint8Array,
    readonly budget: WorkBudget,
    pos = 0,
    readonly longWords: 'fail' | 'skip' = 'fail',
  ) {
    this.pos = pos;
  }

  skipWhite(): void {
    const b = this.bytes;
    while (this.pos < b.length) {
      this.budget.tick('lex');
      const c = b[this.pos] as number;
      if (isWhite(c)) this.pos++;
      else if (c === 0x25) {
        while (this.pos < b.length && b[this.pos] !== 10 && b[this.pos] !== 13) {
          this.budget.tick('lex');
          this.pos++;
        }
      } else break;
    }
  }

  next(): Token | null {
    this.budget.tick('lex');
    this.skipWhite();
    const b = this.bytes;
    if (this.pos >= b.length) return null;
    const c = b[this.pos] as number;
    if (c === 0x2f) return this.name();
    if (c === 0x28) return this.literal();
    if (c === 0x3c) {
      if (b[this.pos + 1] === 0x3c) {
        this.pos += 2;
        return { k: 'punct', v: '<<' };
      }
      return this.hex();
    }
    if (c === 0x3e) {
      if (b[this.pos + 1] === 0x3e) {
        this.pos += 2;
        return { k: 'punct', v: '>>' };
      }
      this.pos++;
      return this.next();
    }
    if (c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d) {
      this.pos++;
      return { k: 'punct', v: String.fromCharCode(c) as '[' | ']' | '{' | '}' };
    }
    if (c === 0x29) {
      this.pos++;
      return this.next();
    }
    const start = this.pos;
    let long = false;
    while (this.pos < b.length && isRegular(b[this.pos] as number)) {
      this.budget.tick('lex');
      this.pos++;
      // 長すぎる語（ふつうの PDF の語は数十字まで）: fail は読めない作り・skip は終わりまで読み捨てる（文字を作らない）
      if (this.pos - start > MAX_WORD) {
        if (this.longWords === 'fail') unsupported();
        long = true;
      }
    }
    if (long) return { k: 'kw', v: '' };
    const word = latin1(b, start, this.pos, this.budget);
    // 数として長すぎる語（64 字超え）: skip なら意味の無い操作
    const v =
      this.longWords === 'skip'
        ? probe(() => wordNumber(word, this.budget), undefined)
        : wordNumber(word, this.budget);
    if (v === undefined) return { k: 'kw', v: '' };
    return v === null ? { k: 'kw', v: word } : { k: 'num', v };
  }

  private name(): Token {
    const b = this.bytes;
    this.pos++;
    let s = '';
    while (this.pos < b.length && isRegular(b[this.pos] as number)) {
      this.budget.tick('lex');
      const c = b[this.pos] as number;
      if (c === 0x23) {
        const h1 = hexVal(b[this.pos + 1] ?? 0);
        const h2 = hexVal(b[this.pos + 2] ?? 0);
        if (h1 >= 0 && h2 >= 0) {
          s += String.fromCharCode(h1 * 16 + h2);
          this.pos += 3;
          continue;
        }
      }
      s += String.fromCharCode(c);
      this.pos++;
    }
    return { k: 'name', v: s };
  }

  private literal(): Token {
    const b = this.bytes;
    this.pos++;
    const out: number[] = [];
    let depth = 1;
    while (this.pos < b.length) {
      this.budget.tick('lex');
      const c = b[this.pos++] as number;
      if (c === 0x5c) {
        const e = b[this.pos++];
        if (e === undefined) break;
        if (e === 0x6e) out.push(10);
        else if (e === 0x72) out.push(13);
        else if (e === 0x74) out.push(9);
        else if (e === 0x62) out.push(8);
        else if (e === 0x66) out.push(12);
        else if (e === 0x0d) {
          if (b[this.pos] === 0x0a) this.pos++;
        } else if (e === 0x0a) {
          // 行の継ぎ
        } else if (e >= 0x30 && e <= 0x37) {
          let v = e - 0x30;
          // 予算の外（8 進の続きの 2 桁まで）
          for (let i = 0; i < 2; i++) {
            const d = b[this.pos];
            if (d === undefined || d < 0x30 || d > 0x37) break;
            v = v * 8 + (d - 0x30);
            this.pos++;
          }
          out.push(v & 0xff);
        } else out.push(e);
        continue;
      }
      if (c === 0x28) depth++;
      else if (c === 0x29) {
        depth--;
        if (depth === 0) break;
      } else if (c === 0x0d) {
        if (b[this.pos] === 0x0a) this.pos++;
        out.push(10);
        continue;
      }
      out.push(c);
    }
    // 予算の外（上のループが 1 バイトずつ数えた並びを写すだけ）
    return { k: 'str', v: Uint8Array.from(out) };
  }

  private hex(): Token {
    const b = this.bytes;
    this.pos++;
    const out: number[] = [];
    let hi = -1;
    while (this.pos < b.length) {
      this.budget.tick('lex');
      const c = b[this.pos++] as number;
      if (c === 0x3e) break;
      const v = hexVal(c);
      if (v < 0) continue;
      if (hi < 0) hi = v;
      else {
        out.push(hi * 16 + v);
        hi = -1;
      }
    }
    if (hi >= 0) out.push(hi * 16);
    // 予算の外（上のループが 1 バイトずつ数えた並びを写すだけ）
    return { k: 'str', v: Uint8Array.from(out) };
  }
}

// --- オブジェクト ---

/**
 * 字句 → オブジェクト。知らない語は操作（PdfOp）として返す。ops = 内容のストリーム（「N G R」を参照に読まない・
 * 閉じの記号も操作として返す）
 */
export function parseObject(lex: Lexer, ops = false, depth = 0): PdfObj | undefined {
  if (depth > MAX_DEPTH) unsupported();
  const tok = lex.next();
  if (tok === null) return undefined;
  switch (tok.k) {
    case 'num': {
      if (ops || !Number.isInteger(tok.v) || tok.v < 0) return tok.v;
      const save = lex.pos;
      const t2 = lex.next();
      if (t2?.k === 'num' && Number.isInteger(t2.v) && t2.v >= 0) {
        const t3 = lex.next();
        if (t3?.k === 'kw' && t3.v === 'R') return { t: 'ref', num: tok.v, gen: t2.v };
      }
      lex.pos = save;
      return tok.v;
    }
    case 'name':
      return { t: 'name', v: tok.v };
    case 'str':
      return { t: 'str', v: tok.v };
    case 'kw':
      if (tok.v === 'true') return true;
      if (tok.v === 'false') return false;
      if (tok.v === 'null') return null;
      return { t: 'op', v: tok.v };
    case 'punct': {
      if (tok.v === '[') {
        const arr: PdfObj[] = [];
        for (;;) {
          lex.budget.tick('object');
          const save = lex.pos;
          const t = lex.next();
          if (t === null) return arr;
          if (t.k === 'punct' && t.v === ']') return arr;
          lex.pos = save;
          const o = parseObject(lex, ops, depth + 1);
          if (o === undefined) return arr;
          arr.push(o);
        }
      }
      if (tok.v === '<<') {
        const map = new Map<string, PdfObj>();
        for (;;) {
          lex.budget.tick('object');
          const t = lex.next();
          if (t === null) return { t: 'dict', v: map };
          if (t.k === 'punct' && t.v === '>>') return { t: 'dict', v: map };
          if (t.k !== 'name') continue;
          const save = lex.pos;
          const vt = lex.next();
          if (vt === null) return { t: 'dict', v: map };
          if (vt.k === 'punct' && vt.v === '>>') {
            map.set(t.v, null);
            return { t: 'dict', v: map };
          }
          lex.pos = save;
          const v = parseObject(lex, ops, depth + 1);
          if (v === undefined) return { t: 'dict', v: map };
          map.set(t.v, v);
        }
      }
      // 閉じの記号・{ } は読み飛ばす（内容のストリームの崩れに強くする）
      return ops ? { t: 'op', v: tok.v } : null;
    }
  }
}

// --- 文書 ---

export const isDict = (o: PdfObj | undefined): o is PdfDict =>
  typeof o === 'object' && o !== null && !Array.isArray(o) && (o as PdfDict).t === 'dict';
export const isStream = (o: PdfObj | undefined): o is PdfStream =>
  typeof o === 'object' && o !== null && !Array.isArray(o) && (o as PdfStream).t === 'stream';
export const isName = (o: PdfObj | undefined, v?: string): o is PdfName =>
  typeof o === 'object' &&
  o !== null &&
  !Array.isArray(o) &&
  (o as PdfName).t === 'name' &&
  (v === undefined || (o as PdfName).v === v);
export const isStr = (o: PdfObj | undefined): o is PdfStr =>
  typeof o === 'object' && o !== null && !Array.isArray(o) && (o as PdfStr).t === 'str';
export const isRef = (o: PdfObj | undefined): o is PdfRef =>
  typeof o === 'object' && o !== null && !Array.isArray(o) && (o as PdfRef).t === 'ref';
export const isArray = (o: PdfObj | undefined): o is readonly PdfObj[] => Array.isArray(o);
export const isOp = (o: PdfObj | undefined, v?: string): o is PdfOp =>
  typeof o === 'object' &&
  o !== null &&
  !Array.isArray(o) &&
  (o as PdfOp).t === 'op' &&
  (v === undefined || (o as PdfOp).v === v);

/** 辞書かストリームの辞書 */
export const dictOf = (o: PdfObj | undefined): PdfDict | null =>
  isDict(o) ? o : isStream(o) ? o.dict : null;

interface XrefEntry {
  readonly offset: number;
  readonly gen: number;
}

// 予算の外（語は決まった短い文字だけ）
const codesOf = (word: string): number[] => Array.from(word, (c) => c.charCodeAt(0));

const indexOfBytes = (bytes: Uint8Array, word: string, budget: WorkBudget, from = 0): number => {
  const w = codesOf(word);
  outer: for (let i = from; i <= bytes.length - w.length; i++) {
    budget.tick('search');
    // 予算の外（語の長さまで）
    for (let j = 0; j < w.length; j++) if (bytes[i + j] !== w[j]) continue outer;
    return i;
  }
  return -1;
};

const lastIndexOfBytes = (bytes: Uint8Array, word: string, budget: WorkBudget): number => {
  const w = codesOf(word);
  outer: for (let i = bytes.length - w.length; i >= 0; i--) {
    budget.tick('search');
    // 予算の外（語の長さまで）
    for (let j = 0; j < w.length; j++) if (bytes[i + j] !== w[j]) continue outer;
    return i;
  }
  return -1;
};

/** ファイルの中のすべての「endstream」の位置（小さい順。1 回だけ集める） */
function endstreamsOf(bytes: Uint8Array, budget: WorkBudget): number[] {
  const out: number[] = [];
  for (let at = indexOfBytes(bytes, 'endstream', budget); at >= 0; ) {
    budget.tick('endstream');
    out.push(at);
    at = indexOfBytes(bytes, 'endstream', budget, at + 9);
  }
  return out;
}

/** 小さい順の並びで from 以上の最初の値（無ければ -1） */
function firstAtOrAfter(sorted: readonly number[], from: number, budget: WorkBudget): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    budget.tick('endstream');
    const mid = (lo + hi) >> 1;
    if ((sorted[mid] as number) < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length ? (sorted[lo] as number) : -1;
}

/** 1 つの xref の表と trailer（xref のストリームなら null） */
function readXrefTable(
  bytes: Uint8Array,
  offset: number,
  budget: WorkBudget,
): { readonly entries: Map<number, XrefEntry>; readonly trailer: PdfDict } | null {
  if (!Number.isInteger(offset) || offset < 0 || offset >= bytes.length) return null;
  const lex = new Lexer(bytes, budget, offset);
  const head = lex.next();
  if (head?.k !== 'kw' || head.v !== 'xref') return null;
  const entries = new Map<number, XrefEntry>();
  for (;;) {
    budget.tick('xref');
    const save = lex.pos;
    const t = lex.next();
    if (t === null) return null;
    if (t.k === 'kw' && t.v === 'trailer') {
      const trailer = parseObject(lex);
      return isDict(trailer) ? { entries, trailer } : null;
    }
    lex.pos = save;
    const start = lex.next();
    const count = lex.next();
    if (start?.k !== 'num' || count?.k !== 'num') return null;
    if (start.v < 0 || count.v < 0 || start.v + count.v > MAX_OBJECT_NUM) return null;
    for (let i = 0; i < count.v; i++) {
      budget.tick('xref');
      const off = lex.next();
      const gen = lex.next();
      const kind = lex.next();
      if (off?.k !== 'num' || gen?.k !== 'num' || kind?.k !== 'kw') return null;
      if (kind.v === 'n' && !entries.has(start.v + i))
        entries.set(start.v + i, { offset: off.v, gen: gen.v });
    }
  }
}

/** ファイルの中の「N G obj」を探して xref を組み直す（後に出たものが勝つ） */
function scanObjects(bytes: Uint8Array, budget: WorkBudget): Map<number, XrefEntry> {
  const out = new Map<number, XrefEntry>();
  let at = 0;
  const back = (j: number, ok: (c: number) => boolean): number => {
    let k = j;
    while (k >= 0 && ok(bytes[k] as number)) {
      budget.tick('scan');
      k--;
    }
    return k;
  };
  const digit = (c: number) => c >= 0x30 && c <= 0x39;
  for (;;) {
    budget.tick('scan');
    const i = indexOfBytes(bytes, 'obj', budget, at);
    if (i < 0) return out;
    at = i + 3;
    // 「obj」の前の「N G 」を読む
    let j = back(i - 1, isWhite);
    const genEnd = j + 1;
    j = back(j, digit);
    const genStart = j + 1;
    if (genStart === genEnd) continue;
    j = back(j, isWhite);
    const numEnd = j + 1;
    j = back(j, digit);
    const numStart = j + 1;
    if (numStart === numEnd || numEnd === genStart) continue;
    if (numStart > 0 && isRegular(bytes[numStart - 1] as number)) continue;
    const next = bytes[i + 3];
    if (next !== undefined && isRegular(next)) continue;
    const num = Number(latin1(bytes, numStart, numEnd, budget));
    const gen = Number(latin1(bytes, genStart, genEnd, budget));
    if (num < MAX_OBJECT_NUM) out.set(num, { offset: numStart, gen });
  }
}

/** trailer の /Encrypt の辞書 → 標準の RC4 の値（ほかは 'unsupported'） */
function encryptionOf(encrypt: PdfDict, trailer: PdfDict): StandardEncryption | 'unsupported' {
  const d = encrypt.v;
  if (!isName(d.get('Filter'), 'Standard')) return 'unsupported';
  const v = d.get('V') ?? 0;
  const r = d.get('R');
  if ((v !== 1 && v !== 2) || (r !== 2 && r !== 3)) return 'unsupported';
  const bits = v === 1 ? 40 : (d.get('Length') ?? 40);
  if (typeof bits !== 'number' || bits % 8 !== 0 || bits < 40 || bits > 128) return 'unsupported';
  const o = d.get('O');
  const u = d.get('U');
  const p = d.get('P');
  if (!isStr(o) || !isStr(u) || typeof p !== 'number') return 'unsupported';
  if (o.v.length < 32 || u.v.length < 32) return 'unsupported';
  const ids = trailer.v.get('ID');
  const id0 = isArray(ids) && isStr(ids[0]) ? ids[0].v : new Uint8Array(0);
  return {
    revision: r,
    keyLength: r === 2 ? 5 : bits / 8,
    owner: o.v,
    user: u.v,
    permissions: p,
    id: id0,
  };
}

/** 文書（オブジェクトを読む・ストリームを展開する） */
export interface PdfDocument {
  readonly trailer: PdfDict;
  /** 暗号化なし = null・標準の RC4 = 値・ほか = 'unsupported' */
  readonly encryption: StandardEncryption | 'unsupported' | null;
  /** この読みの仕事の予算 */
  readonly budget: WorkBudget;
  /** 鍵で解く写し（同じ xref。読んだオブジェクトの記憶は分ける。budget を渡せばその読みの予算にする） */
  withKey(key: Uint8Array, budget?: WorkBudget): PdfDocument;
  get(num: number): PdfObj;
  /** 参照なら先を読む（参照でなければそのまま） */
  resolve(o: PdfObj | undefined): PdfObj | undefined;
  /** ストリームの中身（filter を通した後） */
  streamBytes(s: PdfStream): Promise<Uint8Array>;
}

interface Shared {
  readonly bytes: Uint8Array;
  readonly entries: Map<number, XrefEntry>;
  scanned: Map<number, XrefEntry> | null;
  /** entries がファイルの中を探して組み直したもの（推測の位置。値の読みも試しにする） */
  readonly guessed: boolean;
  /** ファイルの中の endstream の位置（/Length の合わないストリームを読むときに 1 回だけ集める） */
  endstreams: number[] | null;
  readonly encryptNum: number | null;
}

/** PDF のバイト列 → 文書（読めない作りは PdfError） */
export function parsePdf(bytes: Uint8Array, budget: WorkBudget = workBudget()): PdfDocument {
  if (indexOfBytes(bytes.subarray(0, 1024), '%PDF-', budget) < 0) unsupported();
  let entries = new Map<number, XrefEntry>();
  let trailer: PdfDict | null = null;
  let guessed = false;
  const sx = lastIndexOfBytes(bytes, 'startxref', budget);
  if (sx >= 0) {
    const lex = new Lexer(bytes, budget, sx + 9);
    // 推測の位置（壊れた末尾）: 長すぎる語なら数でない = 組み直しへ
    const t = probe(() => lex.next(), null);
    let offset = t?.k === 'num' ? t.v : -1;
    const seen = new Set<number>();
    for (let n = 0; n < MAX_PREV && offset >= 0 && !seen.has(offset); n++) {
      budget.tick('xref');
      seen.add(offset);
      const part = probe(() => readXrefTable(bytes, offset, budget), null);
      if (part === null) {
        // xref のストリーム（trailer の無い作り）は読まない
        if (n === 0) entries = new Map();
        break;
      }
      for (const [k, e] of part.entries) {
        budget.tick('xref');
        if (!entries.has(k)) entries.set(k, e);
      }
      if (trailer === null) trailer = part.trailer;
      const prev = part.trailer.v.get('Prev');
      offset = typeof prev === 'number' ? prev : -1;
    }
  }
  if (trailer === null) {
    // xref の表が壊れている: 最後の trailer の辞書を読み、オブジェクトを探して組み直す
    const ti = lastIndexOfBytes(bytes, 'trailer', budget);
    if (ti < 0) unsupported();
    const t = probe(() => parseObject(new Lexer(bytes, budget, ti + 7)), undefined);
    if (!isDict(t)) unsupported();
    trailer = t as PdfDict;
    entries = scanObjects(bytes, budget);
    guessed = true;
  }
  const tr = trailer as PdfDict;
  const encRaw = tr.v.get('Encrypt');
  const shared: Shared = {
    bytes,
    entries,
    scanned: null,
    guessed,
    endstreams: null,
    encryptNum: isRef(encRaw) ? encRaw.num : null,
  };
  const plain = makeDocument(shared, tr, null, null, budget);
  let encryption: StandardEncryption | 'unsupported' | null = null;
  if (encRaw !== undefined && encRaw !== null) {
    const enc = plain.resolve(encRaw);
    encryption = isDict(enc) ? encryptionOf(enc, tr) : 'unsupported';
  }
  return makeDocument(shared, tr, encryption, null, budget);
}

function makeDocument(
  shared: Shared,
  trailer: PdfDict,
  encryption: StandardEncryption | 'unsupported' | null,
  key: Uint8Array | null,
  budget: WorkBudget,
): PdfDocument {
  const cache = new Map<number, PdfObj>();
  const loading = new Set<number>();
  let inflated = 0;

  const decrypt = (o: PdfObj, k: Uint8Array): PdfObj => {
    budget.tick('decrypt');
    if (isStr(o)) return { t: 'str', v: rc4(k, o.v, budget) };
    if (isArray(o)) {
      const out: PdfObj[] = [];
      for (const x of o) {
        budget.tick('decrypt');
        out.push(decrypt(x, k));
      }
      return out;
    }
    if (isDict(o)) {
      const m = new Map<string, PdfObj>();
      for (const [n, v] of o.v) {
        budget.tick('decrypt');
        m.set(n, decrypt(v, k));
      }
      return { t: 'dict', v: m };
    }
    if (isStream(o))
      return { t: 'stream', dict: decrypt(o.dict, k) as PdfDict, raw: rc4(k, o.raw, budget) };
    return o;
  };

  const readAt = (entry: XrefEntry, num: number): PdfObj | undefined => {
    const lex = new Lexer(shared.bytes, budget, entry.offset);
    const [n, g, o] = probe(() => [lex.next(), lex.next(), lex.next()], [null, null, null]);
    if (n?.k !== 'num' || n.v !== num || g?.k !== 'num' || o?.k !== 'kw' || o.v !== 'obj')
      return undefined;
    const value = parseObject(lex);
    if (value === undefined) return null;
    if (!isDict(value)) return value;
    const save = lex.pos;
    const s = lex.next();
    if (s?.k !== 'kw' || s.v !== 'stream') {
      lex.pos = save;
      return value;
    }
    const b = shared.bytes;
    let start = lex.pos;
    if (b[start] === 0x0d && b[start + 1] === 0x0a) start += 2;
    else if (b[start] === 0x0a || b[start] === 0x0d) start += 1;
    const lenObj = doc.resolve(value.v.get('Length'));
    let end = -1;
    if (typeof lenObj === 'number' && Number.isInteger(lenObj) && lenObj >= 0) {
      const at = start + lenObj;
      const after = new Lexer(b, budget, at);
      const t = probe(() => after.next(), null);
      if (at <= b.length && t?.k === 'kw' && t.v.startsWith('endstream')) end = at;
    }
    if (end < 0) {
      // ファイルの中の endstream の位置を 1 回だけ集め、start 以後の最初を二分探索で引く（読むたびに後ろへ探さない）
      shared.endstreams ??= endstreamsOf(b, budget);
      const es = firstAtOrAfter(shared.endstreams, start, budget);
      if (es < 0) unsupported();
      end = es;
      if (b[end - 1] === 0x0a) end--;
      if (b[end - 1] === 0x0d) end--;
    }
    return { t: 'stream', dict: value, raw: b.subarray(start, end) };
  };

  const doc: PdfDocument = {
    trailer,
    encryption,
    budget,
    withKey(k, b) {
      return makeDocument(shared, trailer, encryption, k, b ?? budget);
    },
    get(num) {
      const hit = cache.get(num);
      if (hit !== undefined) return hit;
      if (loading.has(num)) return null;
      loading.add(num);
      try {
        let value: PdfObj | undefined;
        const entry = shared.entries.get(num);
        // 組み直した位置（圧縮したストリームの中の偶然の「N G obj」もありうる）は値の読みも試し: 長すぎる語なら見つからない
        if (entry !== undefined)
          value = shared.guessed ? probe(() => readAt(entry, num), undefined) : readAt(entry, num);
        // 組み直した表は探した結果そのもの（探し直さない）
        if (value === undefined && !shared.guessed) {
          shared.scanned ??= scanObjects(shared.bytes, budget);
          const s = shared.scanned.get(num);
          if (s !== undefined) value = probe(() => readAt(s, num), undefined);
        }
        let out: PdfObj = value ?? null;
        if (key !== null && num !== shared.encryptNum && out !== null) {
          const gen = entry?.gen ?? shared.scanned?.get(num)?.gen ?? 0;
          out = decrypt(out, objectKey(key, num, gen, budget));
        }
        cache.set(num, out);
        return out;
      } finally {
        loading.delete(num);
      }
    },
    resolve(o) {
      let cur = o;
      // 予算の外（64 段まで。読む先は get が数える）
      for (let i = 0; i < MAX_DEPTH && isRef(cur); i++) cur = doc.get(cur.num);
      return isRef(cur) ? null : cur;
    },
    async streamBytes(s) {
      const d = s.dict.v;
      const f = doc.resolve(d.get('Filter'));
      const filters = f === undefined || f === null ? [] : isArray(f) ? f : [f];
      const parms = doc.resolve(d.get('DecodeParms'));
      let data = s.raw;
      for (const [i, name] of filters.entries()) {
        budget.tick('filter');
        const n = doc.resolve(name);
        if (!isName(n) || (n.v !== 'FlateDecode' && n.v !== 'Fl')) unsupported();
        const p = isArray(parms) ? doc.resolve(parms[i]) : parms;
        if (isDict(p)) {
          const pred = doc.resolve(p.v.get('Predictor'));
          if (typeof pred === 'number' && pred > 1) unsupported();
        }
        data = await inflate(data, Math.min(MAX_STREAM_BYTES, MAX_TOTAL_BYTES - inflated), budget);
        inflated += data.length;
      }
      return data;
    },
  };
  return doc;
}

/** zlib の展開（上限を超えたら tooLarge。終わりの崩れた圧縮は読めた所まで） */
export async function inflate(
  data: Uint8Array,
  limit: number,
  budget: WorkBudget = workBudget(),
): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new PdfError('unavailable');
  if (limit <= 0) throw new PdfError('tooLarge');
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  writer.write(new Uint8Array(data)).catch(() => {});
  writer.close().catch(() => {});
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      budget.tick('inflate', value.length);
      total += value.length;
      if (total > limit) {
        reader.cancel().catch(() => {});
        throw new PdfError('tooLarge');
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof PdfError) throw e;
    if (total === 0) unsupported();
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    budget.tick('inflate');
    out.set(c, at);
    at += c.length;
  }
  return out;
}
