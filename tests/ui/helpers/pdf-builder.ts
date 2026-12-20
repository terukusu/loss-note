// 合成の PDF を組む道具（#391）。値はすべて架空。実物の作り（PDF-1.4・古い形の xref の表・Type0 + CIDFontType2 + Identity-H +
// ToUnicode（bfchar と bfrange の 2 つの形）・/W・内容は Flate・字は Tm / Td + Tj / TJ）に合わせ、任意で標準の暗号化（RC4。
// R 2・3）をかける。暗号化の O・U と文書の鍵はここで組み直す（本番の pdf-crypto.ts の md5・rc4・objectKey だけを使う）。
// - closedDealsPages: 決済済み取引の表の形（先頭の生成の日時・口座番号・期間、表の見出し（差損益は 2 段）、日時の 2 段、
//   差損益の折れ、下の注記とページ番号）をページの字の並びにする
import { md5, objectKey, padPassword, rc4 } from '../../../ui/src/lib/pdf-crypto';

/** 字の並べ方（tj = 1 回の Tj / TJ = 字の間に詰めの数 / glyphs = 字ごとに Tm） */
export type CellMode = 'tj' | 'TJ' | 'glyphs';

export interface PdfCell {
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly size?: number;
  readonly mode?: CellMode;
}

export interface PdfPageSpec {
  readonly cells: readonly PdfCell[];
  /** 内容を Form XObject に入れて Do で描く */
  readonly form?: boolean;
}

export interface EncryptSpec {
  readonly user: string;
  readonly owner: string;
  readonly revision?: 2 | 3;
  /** 鍵の長さ（ビット。R3 だけ。既定 128） */
  readonly bits?: number;
}

export interface BuildOptions {
  readonly encrypt?: EncryptSpec;
  /** 内容のストリームを圧縮しない */
  readonly plain?: boolean;
  /** xref の表の位置を壊す（組み直しの道を見る） */
  readonly brokenXref?: boolean;
  /** ブラウザの印刷の形（ページを .75 倍して上下を返す cm・字は上下を返した Tm・マーク付きの内容 BDC / EMC） */
  readonly flipped?: boolean;
}

const enc = new TextEncoder();
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

export async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const w = cs.writable.getWriter();
  w.write(new Uint8Array(data));
  w.close();
  const chunks: Uint8Array[] = [];
  const r = cs.readable.getReader();
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    chunks.push(value);
  }
  return concat(chunks);
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const hex4 = (n: number) => n.toString(16).padStart(4, '0');

/** 字の送り（1/1000 em）: ASCII と半角の記号は 500・ほかは 1000 */
export const glyphWidth = (ch: string) => ((ch.codePointAt(0) as number) < 0x100 ? 500 : 1000);
/** 文字の幅（ページの座標） */
export const textWidth = (text: string, size: number) =>
  [...text].reduce((w, ch) => w + (glyphWidth(ch) * size) / 1000, 0);

/** UTF-16BE の 16 進 */
const utf16hex = (s: string) => {
  let out = '';
  for (let i = 0; i < s.length; i++) out += hex4(s.charCodeAt(i));
  return out;
};

/** 架空の値の標準の暗号化（Algorithm 3 の O・Algorithm 2 の鍵・Algorithm 4 / 5 の U） */
function standardEncryption(e: EncryptSpec, id: Uint8Array) {
  const revision = e.revision ?? 3;
  const n = revision === 2 ? 5 : (e.bits ?? 128) / 8;
  const userPad = padPassword(e.user) as Uint8Array;
  const ownerPad = padPassword(e.owner) as Uint8Array;
  let oh = md5(ownerPad);
  if (revision === 3) for (let i = 0; i < 50; i++) oh = md5(oh);
  const okey = oh.slice(0, n);
  let o = rc4(okey, userPad);
  if (revision === 3)
    for (let i = 1; i <= 19; i++)
      o = rc4(
        okey.map((b) => b ^ i),
        o,
      );
  const permissions = -4;
  const p = new Uint8Array(4);
  new DataView(p.buffer).setInt32(0, permissions, true);
  let kh = md5(concat([userPad, o, p, id]));
  if (revision === 3) for (let i = 0; i < 50; i++) kh = md5(kh.slice(0, n));
  const key = kh.slice(0, n);
  const pad = padPassword('') as Uint8Array;
  let u: Uint8Array;
  if (revision === 2) u = rc4(key, pad);
  else {
    let x = rc4(key, md5(concat([pad, id])));
    for (let i = 1; i <= 19; i++)
      x = rc4(
        key.map((b) => b ^ i),
        x,
      );
    u = concat([x, new Uint8Array(16)]);
  }
  return { revision, n, o, u, permissions, key };
}

interface Obj {
  readonly dict: string;
  readonly stream?: Uint8Array;
}

/** ページの字の並び → PDF のバイト列 */
export async function buildPdf(
  pages: readonly PdfPageSpec[],
  opts: BuildOptions = {},
): Promise<Uint8Array> {
  // 字 → CID（出た順に 1 から）
  const cids = new Map<string, number>();
  for (const p of pages)
    for (const c of p.cells)
      for (const ch of c.text) if (!cids.has(ch)) cids.set(ch, cids.size + 1);
  const encode = (s: string) => [...s].map((ch) => hex4(cids.get(ch) as number)).join('');

  const objs: Obj[] = [];
  const add = (o: Obj) => {
    objs.push(o);
    return objs.length;
  };
  const compress = async (b: Uint8Array) => (opts.plain ? b : await deflate(b));
  const filter = opts.plain ? '' : ' /Filter /FlateDecode';

  // ToUnicode: 前半は bfchar・後半は bfrange（16 進の先頭の値の形と配列の形）
  const entries = [...cids.entries()].map(([ch, cid]) => ({ ch, cid }));
  const half = Math.floor(entries.length / 2);
  const chars = entries.slice(0, half);
  const rest = entries.slice(half);
  const lines: string[] = [];
  lines.push('/CIDInit /ProcSet findresource begin 12 dict begin begincmap');
  lines.push('/CMapName /Adobe-Identity-UCS def /CMapType 2 def');
  lines.push('1 begincodespacerange <0000> <FFFF> endcodespacerange');
  if (chars.length > 0) {
    lines.push(`${chars.length} beginbfchar`);
    for (const { ch, cid } of chars) lines.push(`<${hex4(cid)}> <${utf16hex(ch)}>`);
    lines.push('endbfchar');
  }
  if (rest.length > 0) {
    // 1 つ目は配列の形・残りは 1 字ずつの範囲（先頭の値の形）
    const [head, ...tail] = rest;
    lines.push(`${1 + tail.length} beginbfrange`);
    if (head) lines.push(`<${hex4(head.cid)}> <${hex4(head.cid)}> [<${utf16hex(head.ch)}>]`);
    for (const { ch, cid } of tail) lines.push(`<${hex4(cid)}> <${hex4(cid)}> <${utf16hex(ch)}>`);
    lines.push('endbfrange');
  }
  lines.push('endcmap CMapName currentdict /CMap defineresource pop end end');
  const tuData = await compress(enc.encode(lines.join('\n')));
  const tu = add({ dict: `<< /Length ${tuData.length}${filter} >>`, stream: tuData });
  const widths = entries.map(({ ch }) => glyphWidth(ch)).join(' ');
  const cidFont = add({
    dict: `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AAAAAA+FakeSans /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 /W [1 [${widths}]] >>`,
  });
  const font = add({
    dict: `<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+FakeSans /Encoding /Identity-H /DescendantFonts [${cidFont} 0 R] /ToUnicode ${tu} 0 R >>`,
  });
  const gs = add({ dict: '<< /Type /ExtGState /ca 1 /BM /Normal >>' });

  const pagesNum = objs.length + 1;
  add({ dict: '' }); // 後で埋める
  const pageNums: number[] = [];
  for (const p of pages) {
    const flip = opts.flipped === true;
    const k = 0.75;
    const ops: string[] = [
      'q',
      flip ? `${k} 0 0 -${k} 0 842 cm` : '1 0 0 1 0 0 cm',
      '/G1 gs',
      '0 g',
    ];
    /** 字の行列（ページの座標の x・y → 内容の座標） */
    const tmAt = (x: number, y: number) =>
      flip
        ? `1 0 0 -1 ${(x / k).toFixed(3)} ${((842 - y) / k).toFixed(3)} Tm`
        : `1 0 0 1 ${x.toFixed(3)} ${y} Tm`;
    for (const c of p.cells) {
      const size = c.size ?? 7;
      const fs = flip ? Number((size / k).toFixed(6)) : size;
      const mode = c.mode ?? 'tj';
      if (flip) ops.push('/Span << /MCID 0 >> BDC');
      if (mode === 'tj') ops.push(`BT /F1 ${fs} Tf ${tmAt(c.x, c.y)} <${encode(c.text)}> Tj ET`);
      else if (mode === 'TJ') {
        const parts = [...c.text].map((ch) => `<${encode(ch)}>`).join(' -10 ');
        ops.push(
          flip
            ? `BT /F1 ${fs} Tf ${tmAt(c.x, c.y)} [${parts}] TJ ET`
            : `BT /F1 ${size} Tf ${c.x} ${c.y} Td [${parts}] TJ ET`,
        );
      } else {
        let x = c.x;
        const g: string[] = [];
        for (const ch of c.text) {
          g.push(`${tmAt(x, c.y)} <${encode(ch)}> Tj`);
          x += (glyphWidth(ch) * size) / 1000;
        }
        ops.push(`BT /F1 ${fs} Tf ${g.join(' ')} ET`);
      }
      if (flip) ops.push('EMC');
    }
    ops.push('Q');
    const content = enc.encode(ops.join('\n'));
    const resources = `<< /Font << /F1 ${font} 0 R >> /ExtGState << /G1 ${gs} 0 R >> >>`;
    let contentNum: number;
    let pageRes = resources;
    if (p.form) {
      const formData = await compress(content);
      const form = add({
        dict: `<< /Type /XObject /Subtype /Form /BBox [0 0 595 842] /Matrix [1 0 0 1 0 0] /Resources ${resources} /Length ${formData.length}${filter} >>`,
        stream: formData,
      });
      const outer = await compress(enc.encode('q /X1 Do Q'));
      contentNum = add({ dict: `<< /Length ${outer.length}${filter} >>`, stream: outer });
      pageRes = `<< /XObject << /X1 ${form} 0 R >> >>`;
    } else {
      const data = await compress(content);
      contentNum = add({ dict: `<< /Length ${data.length}${filter} >>`, stream: data });
    }
    pageNums.push(
      add({
        dict: `<< /Type /Page /Parent ${pagesNum} 0 R /MediaBox [0 0 595 842] /Resources ${pageRes} /Contents ${contentNum} 0 R >>`,
      }),
    );
  }
  objs[pagesNum - 1] = {
    dict: `<< /Type /Pages /Kids [${pageNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageNums.length} >>`,
  };
  const catalog = add({ dict: `<< /Type /Catalog /Pages ${pagesNum} 0 R >>` });
  // 文字列を持つ辞書（暗号化のとき文字列も解けるか）
  const titleBytes = enc.encode('架空の決済済み取引');
  const info = add({ dict: '' });
  const id = md5(enc.encode(`fake-id-${pages.length}`));

  let encryptNum: number | null = null;
  let crypt: ReturnType<typeof standardEncryption> | null = null;
  if (opts.encrypt) {
    crypt = standardEncryption(opts.encrypt, id);
    encryptNum = add({
      dict: `<< /Filter /Standard /V 2 /R ${crypt.revision} /Length ${crypt.n * 8} /P ${crypt.permissions} /O <${hex(crypt.o)}> /U <${hex(crypt.u)}> >>`,
    });
  }
  const titleOf = (num: number) =>
    crypt ? rc4(objectKey(crypt.key, num, 0), titleBytes) : titleBytes;
  objs[info - 1] = { dict: `<< /Title <${hex(titleOf(info))}> /Producer (FakeWriter) >>` };

  const parts: Uint8Array[] = [ascii('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')];
  let at = parts[0]?.length as number;
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    const num = i + 1;
    offsets.push(at);
    let stream = o.stream;
    if (stream && crypt && num !== encryptNum) stream = rc4(objectKey(crypt.key, num, 0), stream);
    const chunk = stream
      ? concat([ascii(`${num} 0 obj\n${o.dict}\nstream\n`), stream, ascii('\nendstream\nendobj\n')])
      : ascii(`${num} 0 obj\n${o.dict}\nendobj\n`);
    parts.push(chunk);
    at += chunk.length;
  });
  const xrefAt = at;
  const xref = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`];
  for (const off of offsets)
    xref.push(`${String(opts.brokenXref ? off + 7 : off).padStart(10, '0')} 00000 n \n`);
  const idHex = `<${hex(id)}>`;
  xref.push(
    `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R /ID [${idHex} ${idHex}]${encryptNum === null ? '' : ` /Encrypt ${encryptNum} 0 R`} >>\nstartxref\n${opts.brokenXref ? xrefAt + 3 : xrefAt}\n%%EOF\n`,
  );
  parts.push(ascii(xref.join('')));
  return concat(parts);
}

// --- 決済済み取引の表 ---

/** 1 取引の行（書かれたままの文字。空 = セルが空） */
export interface DealSpec {
  readonly id: string;
  readonly symbol: string;
  readonly side: string;
  readonly quantity: string;
  readonly entryPrice: string;
  /** 「DD/MM/YY」と「HH:MM:SS」 */
  readonly entryAt: readonly [string, string];
  readonly exitPrice: string;
  readonly exitAt: readonly [string, string];
  /** 差損益（2 つなら 2 行に折れた値） */
  readonly pnl: string | readonly [string, string];
}

export interface ClosedDealsSpec {
  /** ページごとの行 */
  readonly pages: readonly (readonly DealSpec[])[];
  readonly currency?: string;
  /** ページごとに列の x をずらす量 */
  readonly shift?: readonly number[];
  readonly mode?: CellMode;
  /** 日時の 2 段の順（time-first = 時刻を上に） */
  readonly dateOrder?: 'date-first' | 'time-first';
  /** 「注文日時 (GMT)」を 2 段に分ける */
  readonly splitGmt?: boolean;
  /** 見出しの名前を差し替える（見出しのそろわない PDF） */
  readonly headerOverride?: Readonly<Record<string, string>>;
  readonly form?: boolean;
}

/** 架空の口座番号・期間・注記（取り込みに出てはいけない文字） */
export const FAKE_ACCOUNT = '口座番号：87654321';
export const FAKE_ACCOUNT_DIGITS = '87654321';
export const FAKE_PERIOD = '01/11/2026 から 31/12/2026 まで';
export const FAKE_NOTE = '本書は架空の会社が出す架空の書類の注記です。';

const COLS = [
  { key: 'id', name: '取引番号', left: 20, width: 60, align: 'left' },
  { key: 'symbol', name: '銘柄', left: 80, width: 90, align: 'left' },
  { key: 'side', name: '方向', left: 170, width: 30, align: 'left' },
  { key: 'quantity', name: '数量', left: 200, width: 50, align: 'right' },
  { key: 'entryPrice', name: '成立値', left: 250, width: 55, align: 'right' },
  { key: 'entryAt', name: '注文日時 (GMT)', left: 305, width: 60, align: 'left' },
  { key: 'exitPrice', name: '決済レート', left: 365, width: 60, align: 'right' },
  { key: 'exitAt', name: '決済日時 (GMT)', left: 425, width: 60, align: 'left' },
  { key: 'pnl', name: '差損益', left: 485, width: 70, align: 'right' },
] as const;

export function closedDealsPages(spec: ClosedDealsSpec): PdfPageSpec[] {
  const size = 7;
  const mode = spec.mode ?? 'tj';
  return spec.pages.map((rows, pageIndex) => {
    const dx = spec.shift?.[pageIndex] ?? 0;
    const cells: PdfCell[] = [];
    const put = (x: number, y: number, text: string, s = size) => {
      if (text !== '') cells.push({ x, y, text, size: s, mode });
    };
    const inCol = (c: (typeof COLS)[number], y: number, text: string) => {
      const left = c.left + dx + 2;
      const x = c.align === 'right' ? c.left + dx + c.width - 2 - textWidth(text, size) : left;
      put(x, y, text);
    };
    if (pageIndex === 0) {
      put(20, 815, '生成日時 01/01/27 00:00:00 GMT', 6);
      put(20, 800, `決済済み取引（${FAKE_ACCOUNT}）`, 9);
      put(20, 788, FAKE_PERIOD, 7);
      // 口座番号の数字だけの塊を取引番号の列の上に置く（見出しより上は行にしない）
      put(22, 776, FAKE_ACCOUNT_DIGITS, 7);
    }
    // 見出し（1 段の見出しは 2 段の中ほど）
    const hy = 760;
    for (const c of COLS) {
      const name = spec.headerOverride?.[c.name] ?? c.name;
      const center = c.left + dx + c.width / 2;
      const head = (text: string, y: number) => put(center - textWidth(text, size) / 2, y, text);
      if (c.key === 'pnl') {
        head(name, hy + 4);
        head(`(${spec.currency ?? 'JPY'})`, hy - 5);
      } else if (spec.splitGmt && name.endsWith(' (GMT)')) {
        head(name.replace(' (GMT)', ''), hy + 4);
        head('(GMT)', hy - 5);
      } else head(name, hy);
    }
    rows.forEach((r, i) => {
      const y = 735 - i * 22;
      for (const c of COLS) {
        if (c.key === 'entryAt' || c.key === 'exitAt') {
          const [d, t] = r[c.key];
          const [top, bottom] = spec.dateOrder === 'time-first' ? [t, d] : [d, t];
          inCol(c, y + 4, top);
          inCol(c, y - 5, bottom);
        } else if (c.key === 'pnl') {
          if (typeof r.pnl === 'string') inCol(c, y, r.pnl);
          else {
            inCol(c, y + 4, r.pnl[0]);
            inCol(c, y - 5, r.pnl[1]);
          }
        } else inCol(c, y, r[c.key]);
      }
    });
    put(20, 40, FAKE_NOTE, 6);
    put(290, 25, `${pageIndex + 1}`, 7);
    return { cells, ...(spec.form ? { form: true } : {}) };
  });
}

/** 例の行（架空指数A・買・2・30,000 → 30,100・03/12/26 01:15:42 → 02:40:05・200.00） */
export const deal = (o: Partial<DealSpec> = {}): DealSpec => ({
  id: '100000001',
  symbol: '架空指数A',
  side: '買',
  quantity: '2',
  entryPrice: '30,000',
  entryAt: ['03/12/26', '01:15:42'],
  exitPrice: '30,100',
  exitAt: ['03/12/26', '02:40:05'],
  pnl: '200.00',
  ...o,
});

/** 手で書いた PDF（オブジェクトの本文の配列 → 古い形の xref の表つき。1 つ目が Catalog）。ストリームは書いたまま */
export function handPdf(objs: readonly string[]): Uint8Array {
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const at = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`;
  return Uint8Array.from(out, (c) => c.charCodeAt(0));
}
