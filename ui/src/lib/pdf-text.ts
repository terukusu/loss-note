// PDF の文字の層を、ページごとの字の塊（位置・大きさ・文字）にする純関数（#391・ADR-0033 の「#391 の追記」）。DOM・通信なし。
// - ページの木（継いだ /Resources）→ 内容のストリーム（配列も）→ 文字の操作（q / Q / cm・BT / ET・Tf・Tm・Td・TD・T*・TL・
//   Tc・Tw・Tz・Ts・Tj・TJ・'・"）と Form XObject の Do（8 段まで）→ 字 1 つずつの位置（ページの座標。y は上ほど大）
// - フォント: Type0（Identity-H / V は 2 バイトの code・ほかは ToUnicode の codespacerange）と単純なフォント（1 バイト）。
//   文字は ToUnicode の CMap（bfchar・bfrange の 2 つの形）から。無ければ 1 バイトの code を Latin-1 で。字の送りは /W・/DW
//   （Type0）か /FirstChar・/Widths（単純なフォント）
// - 字の塊: 同じ基線（字の大きさの 0.25 以内）で、前の字の終わりとの隙間が字の大きさの 0.3 未満の字を 1 つにつなぐ。空白だけの
//   塊は捨てる
// - 上限（悪意のある PDF・長すぎる PDF で仕事が増えすぎないように。数えるのはどれも「回した回数」で、入れた数ではない）:
//   大きさ（超えたら tooLarge = 大きすぎて読めない）: 字は文書で合わせて 200,000・解釈するバイト数（内容のストリームと ToUnicode）
//   は文書で合わせて 8 MiB（ページごと・Form XObject・フォントを読むたびに圧縮の有無によらず足す。同じ内容を共有するページ・Form
//   も呼ぶたびに数える）。作り（超えたら unsupported = 読めない PDF）: Form XObject の呼び出しは文書で合わせて 1,000 回・
//   ToUnicode の bfchar / bfrange と /W を回す回数は文書で合わせて 1,000,000 回。1 つの CMap・1 つのフォントでは 65,536 回で
//   打ち切る（超えた分は読まない）。配列の形の bfrange は範囲を配列の長さまでに縮める。codespacerange は 1 つの CMap で 64 個
//   まで。ページの木で見る節は 100,000 回まで（同じ節を並べた /Kids も 1 回ずつ数える）
// - 仕事の予算（pdf-budget.ts。文書の budget）: 字句・CMap と /W の 1 回・code の 1 バイト・字・内容の操作・ページの節・
//   内容をつなぐ 1 バイト・字の塊の並べ替えと 1 字ごとに進める（上限・締め切りを超えたら tooLarge）
import { type WorkBudget, workBudget } from './pdf-budget';
import {
  dictOf,
  isArray,
  isDict,
  isName,
  isOp,
  isStr,
  isStream,
  Lexer,
  type PdfDict,
  type PdfDocument,
  PdfError,
  type PdfObj,
  parseObject,
} from './pdf-parse';

/** 字の塊（ページの座標。y は基線で上ほど大・w は幅） */
export interface TextItem {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly size: number;
  readonly text: string;
}

interface Glyph {
  readonly x: number;
  readonly y: number;
  readonly end: number;
  readonly size: number;
  readonly text: string;
}

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

const mul = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];

const MAX_GLYPHS = 200_000;
const MAX_FORM_DEPTH = 8;
const MAX_PAGES = 1_000;
export const MAX_CONTENT_BYTES = 8 * 1024 * 1024;
export const MAX_FORM_CALLS = 1_000;
/** 1 つの CMap・1 つのフォントで回す回数（超えた分は読まない） */
export const MAX_FONT_STEPS = 65_536;
/** 1 つの CMap の codespacerange の数（超えた分は読まない） */
const MAX_CODESPACE = 64;
/** ページの木で見る節の数（超えたら unsupported） */
const MAX_PAGE_NODES = 100_000;
/** 文書で合わせて回す回数（超えたら unsupported） */
export const MAX_DOC_FONT_STEPS = 1_000_000;

/** 文書で合わせた残りの回数 */
export interface StepBudget {
  left: number;
}

/** 1 つの CMap・フォントの回数（打ち切れば false・文書の残りが尽きれば unsupported） */
function stepper(budget: StepBudget): () => boolean {
  let used = 0;
  return () => {
    if (used >= MAX_FONT_STEPS) return false;
    used++;
    if (--budget.left < 0) throw new PdfError('unsupported');
    return true;
  };
}

// --- CMap（ToUnicode） ---

interface CMap {
  readonly codespace: readonly { lo: Uint8Array; hi: Uint8Array }[];
  /** code（バイト数と値）→ 文字（bfrange も 1 つずつに広げる） */
  readonly chars: ReadonlyMap<string, string>;
}

const codeOf = (b: Uint8Array, budget: WorkBudget): number => {
  let v = 0;
  for (const x of b) {
    budget.tick('codes');
    v = v * 256 + x;
  }
  return v;
};
const keyOf = (len: number, code: number) => `${len}:${code}`;

/** UTF-16BE のバイト列 → 文字 */
function utf16(b: Uint8Array, budget: WorkBudget): string {
  let s = '';
  for (let i = 0; i + 1 < b.length; i += 2) {
    budget.tick('cmap');
    s += String.fromCharCode(((b[i] as number) << 8) | (b[i + 1] as number));
  }
  if (b.length % 2 === 1) s += String.fromCharCode(b[b.length - 1] as number);
  return s;
}

/** 文字の最後の code unit を n 進める（bfrange の先頭の値から） */
const shift = (s: string, n: number): string =>
  s.length === 0 ? s : s.slice(0, -1) + String.fromCharCode(s.charCodeAt(s.length - 1) + n);

export function parseCMap(
  bytes: Uint8Array,
  work: WorkBudget = workBudget(),
  budget: StepBudget = { left: MAX_DOC_FONT_STEPS },
): CMap {
  const lex = new Lexer(bytes, work);
  const codespace: { lo: Uint8Array; hi: Uint8Array }[] = [];
  const chars = new Map<string, string>();
  const step = stepper(budget);
  const put = (len: number, code: number, text: string | undefined) => {
    // 文字の長さの分も数える（長い文字を範囲の数だけ写すのを止める）
    work.tick('cmap', 1 + (text?.length ?? 0));
    if (text !== undefined) chars.set(keyOf(len, code), text);
  };
  const codeOfB = (b: Uint8Array) => codeOf(b, work);
  const utf16B = (b: Uint8Array) => utf16(b, work);
  const obj = () => parseObject(lex, true);
  for (let guard = 0; guard < 1_000_000; guard++) {
    work.tick('cmap');
    const t = obj();
    if (t === undefined) break;
    if (!isOp(t)) continue;
    if (t.v === 'begincodespacerange') {
      for (;;) {
        work.tick('cmap');
        const a = obj();
        if (a === undefined || !isStr(a)) break;
        const b = obj();
        if (!isStr(b)) break;
        if (!step()) return { codespace, chars };
        // 字ごとに codespace を順に当てるので、数を小さく保つ（ふつうの CMap は 1〜数個）
        if (codespace.length < MAX_CODESPACE) codespace.push({ lo: a.v, hi: b.v });
      }
    } else if (t.v === 'beginbfchar') {
      for (;;) {
        work.tick('cmap');
        const a = obj();
        if (a === undefined || !isStr(a)) break;
        const b = obj();
        if (!step()) return { codespace, chars };
        if (isStr(b)) put(a.v.length, codeOfB(a.v), utf16B(b.v));
        else if (isName(b)) put(a.v.length, codeOfB(a.v), b.v);
        else break;
      }
    } else if (t.v === 'beginbfrange') {
      for (;;) {
        work.tick('cmap');
        const a = obj();
        if (a === undefined || !isStr(a)) break;
        const b = obj();
        const c = obj();
        if (!isStr(b)) break;
        const lo = codeOfB(a.v);
        if (!isStr(c) && !isArray(c)) break;
        // 配列の形は配列の長さまで（空の配列は 1 つも回さない）
        const hi = isArray(c) ? Math.min(codeOfB(b.v), lo + c.length - 1) : codeOfB(b.v);
        if (hi < lo) continue;
        const first = isStr(c) ? utf16B(c.v) : '';
        for (let code = lo; code <= hi; code++) {
          work.tick('cmap');
          if (!step()) return { codespace, chars };
          if (isStr(c)) put(a.v.length, code, shift(first, code - lo));
          else {
            const x = c[code - lo];
            put(a.v.length, code, isStr(x) ? utf16B(x.v) : undefined);
          }
        }
      }
    }
  }
  return { codespace, chars };
}

const cmapText = (cmap: CMap, len: number, code: number): string | undefined =>
  cmap.chars.get(keyOf(len, code));

// --- フォント ---

interface Font {
  /** code の並び（code の値とバイト数） */
  codes(bytes: Uint8Array): { code: number; len: number }[];
  text(code: number, len: number): string;
  /** 字の送り（1/1000 em） */
  width(code: number): number;
}

function codespaceLen(
  cmap: CMap | null,
  bytes: Uint8Array,
  at: number,
  budget: WorkBudget,
): number {
  if (cmap === null || cmap.codespace.length === 0) return 2;
  // 予算の外（4 段。中の codespace の 1 つごとに数える）
  for (let len = 1; len <= 4; len++) {
    for (const r of cmap.codespace) {
      budget.tick('codespace');
      if (r.lo.length !== len || at + len > bytes.length) continue;
      let ok = true;
      // 予算の外（4 バイトまで）
      for (let i = 0; i < len; i++) {
        const b = bytes[at + i] as number;
        if (b < (r.lo[i] as number) || b > (r.hi[i] as number)) ok = false;
      }
      if (ok) return len;
    }
  }
  return 1;
}

/** 文書ごと読めない誤り（展開の部品が無い・大きすぎる）か。作りの誤りはその部分だけ読まない */
const isFatal = (e: unknown) => e instanceof PdfError && e.kind !== 'unsupported';

/** 解釈するバイト数を足す（文書の上限を超えたら tooLarge） */
function charge(ctx: Ctx, n: number): void {
  ctx.bytes += n;
  if (ctx.bytes > MAX_CONTENT_BYTES) throw new PdfError('tooLarge');
}

async function loadFont(ctx: Ctx, fontObj: PdfObj | undefined): Promise<Font | null> {
  const { doc } = ctx;
  const font = doc.resolve(fontObj);
  if (!isDict(font)) return null;
  const d = font.v;
  const tu = doc.resolve(d.get('ToUnicode'));
  let cmap: CMap | null = null;
  if (isStream(tu)) {
    let data: Uint8Array | null;
    try {
      data = await doc.streamBytes(tu);
    } catch (e) {
      if (isFatal(e)) throw e;
      data = null;
    }
    if (data !== null) {
      charge(ctx, data.length);
      // 文書の回数が尽きた unsupported は文書ごと読まない（parseCMap が投げるのはそれだけ）
      cmap = parseCMap(data, doc.budget, ctx.steps);
    }
  }
  if (isName(doc.resolve(d.get('Subtype')), 'Type0')) {
    const enc = doc.resolve(d.get('Encoding'));
    const identity = isName(enc, 'Identity-H') || isName(enc, 'Identity-V');
    const descendants = doc.resolve(d.get('DescendantFonts'));
    const cid = isArray(descendants) ? doc.resolve(descendants[0]) : undefined;
    const cd = isDict(cid) ? cid.v : new Map<string, PdfObj>();
    const dwObj = doc.resolve(cd.get('DW'));
    const dw = typeof dwObj === 'number' ? dwObj : 1000;
    const widths = new Map<number, number>();
    const wObj = doc.resolve(cd.get('W'));
    const step = stepper(ctx.steps);
    if (isArray(wObj)) {
      readW: for (let i = 0; i < wObj.length; ) {
        doc.budget.tick('widths');
        const first = doc.resolve(wObj[i]);
        const second = doc.resolve(wObj[i + 1]);
        if (typeof first !== 'number' || !step()) break;
        if (isArray(second)) {
          for (const [k, w] of second.entries()) {
            doc.budget.tick('widths');
            if (!step()) break readW;
            const v = doc.resolve(w);
            if (typeof v === 'number') widths.set(first + k, v);
          }
          i += 2;
        } else {
          const last = second;
          const w = doc.resolve(wObj[i + 2]);
          if (typeof last !== 'number' || typeof w !== 'number') break;
          for (let c = first; c <= last; c++) {
            doc.budget.tick('widths');
            if (!step()) break readW;
            widths.set(c, w);
          }
          i += 3;
        }
      }
    }
    return {
      codes(bytes) {
        const out: { code: number; len: number }[] = [];
        for (let i = 0; i < bytes.length; ) {
          doc.budget.tick('codes');
          const len = identity ? 2 : codespaceLen(cmap, bytes, i, doc.budget);
          out.push({ code: codeOf(bytes.subarray(i, i + len), doc.budget), len });
          i += len;
        }
        return out;
      },
      text(code, len) {
        return (cmap && cmapText(cmap, len, code)) ?? '';
      },
      width(code) {
        return widths.get(code) ?? dw;
      },
    };
  }
  const fc = doc.resolve(d.get('FirstChar'));
  const ws = doc.resolve(d.get('Widths'));
  const first = typeof fc === 'number' ? fc : 0;
  return {
    codes(bytes) {
      const out: { code: number; len: number }[] = [];
      for (const b of bytes) {
        doc.budget.tick('codes');
        out.push({ code: b, len: 1 });
      }
      return out;
    },
    text(code, len) {
      return (cmap && cmapText(cmap, len, code)) ?? String.fromCharCode(code);
    },
    width(code) {
      const w = isArray(ws) ? doc.resolve(ws[code - first]) : undefined;
      return typeof w === 'number' ? w : 500;
    },
  };
}

// --- 内容のストリーム ---

interface TextState {
  font: Font | null;
  size: number;
  tc: number;
  tw: number;
  th: number;
  tl: number;
  rise: number;
}

interface Ctx {
  readonly doc: PdfDocument;
  readonly glyphs: Glyph[];
  readonly fonts: Map<PdfObj, Font | null>;
  count: number;
  /** 解釈した内容のバイト数の合計 */
  bytes: number;
  /** Form XObject の呼び出しの回数 */
  forms: number;
  /** ToUnicode・/W を回す回数の文書の残り */
  readonly steps: StepBudget;
}

const num = (o: PdfObj | undefined): number =>
  typeof o === 'number' && Number.isFinite(o) ? o : 0;

/** 内容のストリームの後の BI … ID … EI（インラインの画像）を読み飛ばす位置 */
function skipInlineImage(bytes: Uint8Array, from: number, budget: WorkBudget): number {
  for (let i = from; i + 1 < bytes.length; i++) {
    budget.tick('inline');
    if (bytes[i] !== 0x45 || bytes[i + 1] !== 0x49) continue;
    const before = bytes[i - 1];
    const after = bytes[i + 2];
    const white = (c: number | undefined) =>
      c === undefined || c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
    if (white(before) && white(after)) return i + 2;
  }
  return bytes.length;
}

/** 内容を読む（バイト数は呼ぶ側が charge で先に数える） */
async function runContent(
  ctx: Ctx,
  bytes: Uint8Array,
  resources: PdfDict | null,
  ctm0: Matrix,
  depth: number,
  forms: ReadonlySet<PdfObj>,
): Promise<void> {
  const { doc } = ctx;
  const budget = doc.budget;
  // 内容のストリームの長すぎる語は読み捨てる（文書ごと止めない）
  const lex = new Lexer(bytes, budget, 0, 'skip');
  let ctm = ctm0;
  let ts: TextState = { font: null, size: 0, tc: 0, tw: 0, th: 1, tl: 0, rise: 0 };
  let tm: Matrix = IDENTITY;
  let tlm: Matrix = IDENTITY;
  const stack: { ctm: Matrix; ts: TextState }[] = [];
  let args: PdfObj[] = [];

  const resource = (kind: string, name: string): PdfObj | undefined => {
    if (resources === null) return undefined;
    const group = doc.resolve(resources.v.get(kind));
    return isDict(group) ? group.v.get(name) : undefined;
  };

  const show = (bytesOrArr: PdfObj | undefined) => {
    const font = ts.font;
    if (font === null) return;
    const items = isArray(bytesOrArr) ? bytesOrArr : [bytesOrArr];
    for (const it of items) {
      budget.tick('glyph');
      if (typeof it === 'number') {
        tm = mul([1, 0, 0, 1, (-it / 1000) * ts.size * ts.th, 0], tm);
        continue;
      }
      if (!isStr(it)) continue;
      for (const { code, len } of font.codes(it.v)) {
        budget.tick('glyph');
        if (++ctx.count > MAX_GLYPHS) throw new PdfError('tooLarge');
        const trm = mul([ts.size * ts.th, 0, 0, ts.size, 0, ts.rise], mul(tm, ctm));
        const size = Math.hypot(trm[2], trm[3]);
        const space = len === 1 && code === 32 ? ts.tw : 0;
        const tx = ((font.width(code) / 1000) * ts.size + ts.tc + space) * ts.th;
        tm = mul([1, 0, 0, 1, tx, 0], tm);
        const next = mul([ts.size * ts.th, 0, 0, ts.size, 0, ts.rise], mul(tm, ctm));
        ctx.glyphs.push({ x: trm[4], y: trm[5], end: next[4], size, text: font.text(code, len) });
      }
    }
  };

  for (;;) {
    budget.tick('content');
    const o = parseObject(lex, true);
    if (o === undefined) break;
    if (!isOp(o)) {
      args.push(o);
      if (args.length > 64) args = args.slice(-16);
      continue;
    }
    const a = args;
    args = [];
    switch (o.v) {
      case 'q':
        stack.push({ ctm, ts: { ...ts } });
        break;
      case 'Q': {
        const s = stack.pop();
        if (s) {
          ctm = s.ctm;
          ts = s.ts;
        }
        break;
      }
      case 'cm':
        // 予算の外（6 個まで）
        ctm = mul(a.slice(-6).map(num) as unknown as Matrix, ctm);
        break;
      case 'BT':
        tm = IDENTITY;
        tlm = IDENTITY;
        break;
      case 'Tf': {
        const name = a[a.length - 2];
        ts.size = num(a[a.length - 1]);
        if (isName(name)) {
          const ref = resource('Font', name.v);
          const key = ref ?? null;
          if (!ctx.fonts.has(key)) ctx.fonts.set(key, await loadFont(ctx, ref));
          ts.font = ctx.fonts.get(key) ?? null;
        } else ts.font = null;
        break;
      }
      case 'Tc':
        ts.tc = num(a[a.length - 1]);
        break;
      case 'Tw':
        ts.tw = num(a[a.length - 1]);
        break;
      case 'Tz':
        ts.th = num(a[a.length - 1]) / 100;
        break;
      case 'TL':
        ts.tl = num(a[a.length - 1]);
        break;
      case 'Ts':
        ts.rise = num(a[a.length - 1]);
        break;
      case 'Td':
      case 'TD': {
        const tx = num(a[a.length - 2]);
        const ty = num(a[a.length - 1]);
        if (o.v === 'TD') ts.tl = -ty;
        tlm = mul([1, 0, 0, 1, tx, ty], tlm);
        tm = tlm;
        break;
      }
      case 'Tm':
        // 予算の外（6 個まで）
        tlm = a.slice(-6).map(num) as unknown as Matrix;
        tm = tlm;
        break;
      case 'T*':
        tlm = mul([1, 0, 0, 1, 0, -ts.tl], tlm);
        tm = tlm;
        break;
      case 'Tj':
      case 'TJ':
        show(a[a.length - 1]);
        break;
      case "'":
        tlm = mul([1, 0, 0, 1, 0, -ts.tl], tlm);
        tm = tlm;
        show(a[a.length - 1]);
        break;
      case '"':
        ts.tw = num(a[a.length - 3]);
        ts.tc = num(a[a.length - 2]);
        tlm = mul([1, 0, 0, 1, 0, -ts.tl], tlm);
        tm = tlm;
        show(a[a.length - 1]);
        break;
      case 'BI': {
        // ID まで辞書を読み、画像のバイト列を飛ばす
        for (let i = 0; i < 256; i++) {
          budget.tick('inline');
          const t = parseObject(lex, true);
          if (t === undefined) break;
          if (isOp(t, 'ID')) break;
        }
        lex.pos = skipInlineImage(bytes, lex.pos + 1, budget);
        break;
      }
      case 'Do': {
        const name = a[a.length - 1];
        if (!isName(name) || depth >= MAX_FORM_DEPTH) break;
        const ref = resource('XObject', name.v);
        const xo = doc.resolve(ref);
        if (
          !isStream(xo) ||
          forms.has(xo) ||
          !isName(doc.resolve(xo.dict.v.get('Subtype')), 'Form')
        )
          break;
        if (++ctx.forms > MAX_FORM_CALLS) throw new PdfError('unsupported');
        let data: Uint8Array;
        try {
          data = await doc.streamBytes(xo);
        } catch (e) {
          if (isFatal(e)) throw e;
          break;
        }
        const m = doc.resolve(xo.dict.v.get('Matrix'));
        const matrix: Matrix =
          isArray(m) && m.length === 6
            ? // 予算の外（6 個）
              (m.map((x) => num(doc.resolve(x))) as unknown as Matrix)
            : IDENTITY;
        const res = dictOf(doc.resolve(xo.dict.v.get('Resources'))) ?? resources;
        charge(ctx, data.length);
        // 予算の外（呼び出しの段は 8 段まで）
        await runContent(ctx, data, res, mul(matrix, ctm), depth + 1, new Set([...forms, xo]));
        break;
      }
      default:
        break;
    }
  }
}

// --- ページ ---

/** ページの木 → ページの辞書と継いだ /Resources（並びは木の順） */
function pagesOf(doc: PdfDocument): { page: PdfDict; resources: PdfDict | null }[] {
  const root = doc.resolve(doc.trailer.v.get('Root'));
  if (!isDict(root)) throw new PdfError('unsupported');
  const out: { page: PdfDict; resources: PdfDict | null }[] = [];
  const seen = new Set<PdfObj>();
  let visits = 0;
  const walk = (node: PdfObj | undefined, inherited: PdfDict | null, depth: number) => {
    // 見た回数で数える（同じ節を並べた /Kids も 1 回ずつ）
    doc.budget.tick('pages');
    if (++visits > MAX_PAGE_NODES) throw new PdfError('unsupported');
    const n = doc.resolve(node);
    if (!isDict(n) || seen.has(n) || depth > 64 || out.length >= MAX_PAGES) return;
    seen.add(n);
    const res = dictOf(doc.resolve(n.v.get('Resources'))) ?? inherited;
    const kids = doc.resolve(n.v.get('Kids'));
    // 予算の外（節ごとに walk が数える）
    if (isArray(kids)) for (const k of kids) walk(k, res, depth + 1);
    else out.push({ page: n, resources: res });
  };
  walk(root.v.get('Pages'), null, 0);
  return out;
}

/** 字 → 字の塊（同じ基線で隙間が字の大きさの 0.3 未満をつなぐ） */
/** 並べ替えの仕事（n log n）を数える */
export const sortWork = (n: number): number => n * Math.ceil(Math.log2(n + 2));

export function groupGlyphs(
  glyphs: readonly Glyph[],
  budget: WorkBudget = workBudget(),
): TextItem[] {
  budget.tick('group', glyphs.length);
  const kept = glyphs.filter((g) => g.size > 0 && Number.isFinite(g.x) && Number.isFinite(g.y));
  budget.tick('group', sortWork(kept.length));
  const sorted = kept.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Glyph[][] = [];
  for (const g of sorted) {
    budget.tick('group');
    const line = lines[lines.length - 1];
    const head = line?.[0];
    if (line && head && Math.abs(head.y - g.y) <= 0.25 * Math.max(head.size, g.size)) line.push(g);
    else lines.push([g]);
  }
  const out: TextItem[] = [];
  for (const line of lines) {
    budget.tick('group', sortWork(line.length));
    line.sort((a, b) => a.x - b.x);
    let run: Glyph[] = [];
    const flush = () => {
      const first = run[0];
      const last = run[run.length - 1];
      if (first && last) {
        // 字の文字の長さの分も数える（長い文字の字を並べてつなぐ仕事）
        budget.tick(
          'group',
          run.reduce((n, g) => n + 1 + g.text.length, 0),
        );
        // 予算の外（上の tick が字の数と文字の長さを数えた）
        const text = run
          .map((g) => g.text)
          .join('')
          .trim();
        if (text !== '')
          out.push({
            x: first.x,
            y: first.y,
            w: Math.max(0, last.end - first.x),
            // 予算の外（同じ）
            size: run.reduce((m, g) => Math.max(m, g.size), 0),
            text,
          });
      }
      run = [];
    };
    for (const g of line) {
      budget.tick('group');
      const prev = run[run.length - 1];
      if (prev) {
        const gap = g.x - prev.end;
        const size = Math.max(prev.size, g.size);
        if (gap >= 0.3 * size || gap < -0.5 * size) flush();
      }
      run.push(g);
    }
    flush();
  }
  return out;
}

/** 文書 → ページごとの字の塊（読めない作りは PdfError） */
export async function pdfText(doc: PdfDocument): Promise<TextItem[][]> {
  const ctx: Ctx = {
    doc,
    glyphs: [],
    fonts: new Map(),
    count: 0,
    bytes: 0,
    forms: 0,
    steps: { left: MAX_DOC_FONT_STEPS },
  };
  const pages: TextItem[][] = [];
  const budget = doc.budget;
  for (const { page, resources } of pagesOf(doc)) {
    budget.tick('pages');
    ctx.glyphs.length = 0;
    const contents = doc.resolve(page.v.get('Contents'));
    const list = isArray(contents) ? contents : contents === undefined ? [] : [contents];
    const parts: Uint8Array[] = [];
    for (const c of list) {
      budget.tick('join');
      const s = doc.resolve(c);
      if (!isStream(s)) continue;
      const part = await doc.streamBytes(s);
      // 確保する前に数える（同じ内容を並べた /Contents で大きな記憶を取らない）
      charge(ctx, part.length + 1);
      parts.push(part);
    }
    const total = parts.reduce((n, p) => n + p.length + 1, 0);
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const p of parts) {
      budget.tick('join', p.length + 1);
      bytes.set(p, at);
      at += p.length;
      bytes[at++] = 10;
    }
    await runContent(ctx, bytes, resources, IDENTITY, 0, new Set());
    pages.push(groupGlyphs(ctx.glyphs, budget));
  }
  return pages;
}
