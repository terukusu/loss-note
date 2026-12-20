// PDF のファイルの作りを読む純関数（#391）。合成の PDF（helpers/pdf-builder.ts。架空の値）と手で書いた小さな PDF で固定する。
import { describe, expect, it } from 'vitest';
import { workBudget } from '../../ui/src/lib/pdf-budget';
import {
  inflate,
  isDict,
  isName,
  isNumberWord,
  isRef,
  isStr,
  isStream,
  Lexer,
  MAX_NUMBER_WORD,
  MAX_WORD,
  PdfError,
  parseObject,
  parsePdf,
  wordNumber,
} from '../../ui/src/lib/pdf-parse';
import { forAll } from '../core/helpers/prng';
import { buildPdf, closedDealsPages, deal, deflate } from './helpers/pdf-builder';
import { countingBudget, readWork } from './helpers/pdf-work';

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const text = (b: Uint8Array) => String.fromCharCode(...b);
const parse = (s: string) => parseObject(new Lexer(ascii(s), workBudget()));

/** 手で書いた PDF（オブジェクトの本文の配列 → 古い形の xref の表つき） */
function handPdf(objs: readonly string[], trailerExtra = '', xrefHead = 'xref'): Uint8Array {
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const at = out.length;
  out += `${xrefHead}\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R${trailerExtra} >>\nstartxref\n${at}\n%%EOF\n`;
  return ascii(out);
}

describe('字句とオブジェクト', () => {
  it('literal の escape・括弧の入れ子・8 進・行の継ぎ', () => {
    const o = parse('(a\\(b\\)c (d) \\101\\0612 \\\nX\\n)');
    expect(isStr(o) ? text(o.v) : null).toBe('a(b)c (d) A12 X\n');
  });

  it('16 進の文字列（空白を飛ばす・奇数は 0 を足す）', () => {
    const o = parse('<48 65 6C6C 6f7>');
    expect(isStr(o) ? Array.from(o.v) : null).toEqual([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x70]);
  });

  it('名前の #xx・辞書・配列・参照・真偽・null・注釈', () => {
    const o = parse(
      '<< /A#20B 1 /R 12 0 R /Arr [1 -2.5 .5 true null /N] % 注釈\n /D << /E (x) >> >>',
    );
    if (!isDict(o)) throw new Error('dict');
    expect(o.v.get('A B')).toBe(1);
    const r = o.v.get('R');
    expect(isRef(r) && r.num === 12 && r.gen === 0).toBe(true);
    expect(o.v.get('Arr')).toEqual([1, -2.5, 0.5, true, null, { t: 'name', v: 'N' }]);
    expect(isDict(o.v.get('D'))).toBe(true);
  });

  it('深すぎる入れ子は unsupported', () => {
    expect(() => parse(`${'['.repeat(100)}${']'.repeat(100)}`)).toThrow(PdfError);
  });
});

describe('parsePdf', () => {
  it('組み立ての PDF（圧縮あり・なし）を読む', async () => {
    for (const plain of [false, true]) {
      const doc = parsePdf(await buildPdf(closedDealsPages({ pages: [[deal()]] }), { plain }));
      expect(doc.encryption).toBeNull();
      const root = doc.resolve(doc.trailer.v.get('Root'));
      expect(isDict(root) && isName(root.v.get('Type'), 'Catalog')).toBe(true);
    }
  });

  it('xref の表が壊れていればオブジェクトを探して組み直す', async () => {
    const doc = parsePdf(
      await buildPdf(closedDealsPages({ pages: [[deal()]] }), { brokenXref: true }),
    );
    const root = doc.resolve(doc.trailer.v.get('Root'));
    expect(isDict(root) && isName(root.v.get('Type'), 'Catalog')).toBe(true);
  });

  it('/Length が間接の参照・合わない長さは endstream を探す', async () => {
    const data = 'BT ET';
    const bytes = handPdf([
      '<< /Type /Catalog >>',
      `<< /Length 3 0 R >>\nstream\n${data}\nendstream`,
      `${data.length}`,
      '<< /Length 999 >>\nstream\nabc\nendstream',
    ]);
    const doc = parsePdf(bytes);
    const s = doc.get(2);
    const t = doc.get(4);
    if (!isStream(s) || !isStream(t)) throw new Error('stream');
    expect(text(await doc.streamBytes(s))).toBe(data);
    expect(text(await doc.streamBytes(t))).toBe('abc');
  });

  it('参照の循環で止まらない', () => {
    const doc = parsePdf(handPdf(['<< /Type /Catalog /A 2 0 R >>', '3 0 R', '2 0 R']));
    expect(doc.resolve({ t: 'ref', num: 2, gen: 0 })).toBeNull();
  });

  it('PDF でない・xref のストリーム・trailer の無い作りは unsupported', () => {
    expect(() => parsePdf(ascii('hello'))).toThrow(PdfError);
    expect(() =>
      parsePdf(ascii('%PDF-1.5\n1 0 obj\n<< /Type /XRef >>\nendobj\nstartxref\n9\n%%EOF')),
    ).toThrow(PdfError);
  });

  it('AES（V 4）・ほかの暗号化は encryption = unsupported', () => {
    const o = '0'.repeat(64);
    const aes = parsePdf(
      handPdf(
        [
          '<< /Type /Catalog >>',
          `<< /Filter /Standard /V 4 /R 4 /Length 128 /P -4 /O <${o}> /U <${o}> >>`,
        ],
        ' /Encrypt 2 0 R /ID [<00> <00>]',
      ),
    );
    expect(aes.encryption).toBe('unsupported');
    const other = parsePdf(
      handPdf(['<< /Type /Catalog >>', '<< /Filter /Other >>'], ' /Encrypt 2 0 R'),
    );
    expect(other.encryption).toBe('unsupported');
  });

  it('知らない filter・Predictor は unsupported', async () => {
    const doc = parsePdf(
      handPdf([
        '<< /Type /Catalog >>',
        '<< /Length 3 /Filter /LZWDecode >>\nstream\nabc\nendstream',
        '<< /Length 3 /Filter /FlateDecode /DecodeParms << /Predictor 12 >> >>\nstream\nabc\nendstream',
      ]),
    );
    for (const n of [2, 3]) {
      const s = doc.get(n);
      if (!isStream(s)) throw new Error('stream');
      await expect(doc.streamBytes(s)).rejects.toThrow(PdfError);
    }
  });
});

describe('inflate', () => {
  it('展開する・上限を超えたら tooLarge（展開の爆弾）', async () => {
    const big = new Uint8Array(1_000_000);
    const packed = await deflate(big);
    expect(packed.length).toBeLessThan(10_000);
    expect(await inflate(packed, 2_000_000)).toHaveLength(1_000_000);
    await expect(inflate(packed, 999_999)).rejects.toThrow(PdfError);
    await expect(inflate(packed, 999_999)).rejects.toMatchObject({ kind: 'tooLarge' });
  });

  it('終わりの欠けた圧縮は読めた所まで・中身の無い崩れは unsupported', async () => {
    const packed = await deflate(ascii('x'.repeat(5000)));
    const cut = await inflate(packed.subarray(0, packed.length - 4), 10_000);
    expect(cut.length).toBeGreaterThan(0);
    await expect(inflate(ascii('not zlib'), 10_000)).rejects.toThrow(PdfError);
  });
});

describe('数の語（再レビュー 3 の T1）', () => {
  // 直す前の判定（正規表現）。短い語だけに当てて、同じ答えになることを固定する
  const OLD_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
  const oldValue = (word: string): number | null => {
    if (OLD_NUMBER.test(word)) return Number(word);
    if (/^[+-]+\d/.test(word)) return Number(word.replace(/^[+-]+/, '-')) || 0;
    return null;
  };

  it('短い語（12 字まで・字は + - . 数字 x e 空白でない 1 字）で前の正規表現と同じ答え（性質テスト 5,000 回）', () => {
    const chars = ['+', '-', '.', '0', '1', '5', '9', 'x', 'e', 'E', '#'];
    forAll(
      391,
      5_000,
      (r) => Array.from({ length: r.int(0, 12) }, () => r.pick(chars)).join(''),
      (word) => {
        expect(isNumberWord(word)).toBe(OLD_NUMBER.test(word));
        expect(wordNumber(word)).toEqual(oldValue(word));
      },
    );
  });

  it('決まった例', () => {
    for (const [w, v] of [
      ['12', 12],
      ['-3.5', -3.5],
      ['+.5', 0.5],
      ['5.', 5],
      ['--5', -5],
      ['+-5x', 0],
      ['.', null],
      ['+', null],
      ['1x', null],
      ['', null],
      ['obj', null],
    ] as const)
      expect([w, wordNumber(w)]).toEqual([w, v]);
  });

  it('数として長すぎる語（64 字超え）と長すぎる語（4 KiB 超え）は読めない作り', () => {
    expect(wordNumber('1'.repeat(MAX_NUMBER_WORD))).toBe(Number('1'.repeat(MAX_NUMBER_WORD)));
    expect(() => wordNumber('1'.repeat(MAX_NUMBER_WORD + 1))).toThrow(PdfError);
    expect(() => wordNumber(`--${'1'.repeat(MAX_NUMBER_WORD)}`)).toThrow(PdfError);
    // 数でない語は 64 字を超えても語のまま
    expect(wordNumber(`${'1'.repeat(100)}x`)).toBeNull();
    expect(() => parse(`[${'a'.repeat(MAX_WORD + 1)}]`)).toThrow(PdfError);
    expect(isStr(parse(`(${'a'.repeat(MAX_WORD + 1)})`))).toBe(true);
  });

  it('内容のストリームの字句（skip）は長すぎる語を意味の無い操作として読み捨てる・予算は進む', () => {
    const { budget, work } = countingBudget();
    const lex = new Lexer(
      ascii(`${'a'.repeat(MAX_WORD + 10)} 12 ${'1'.repeat(MAX_NUMBER_WORD + 1)} x`),
      budget,
      0,
      'skip',
    );
    const words = [lex.next(), lex.next(), lex.next(), lex.next(), lex.next()];
    expect(words).toEqual([
      { k: 'kw', v: '' },
      { k: 'num', v: 12 },
      { k: 'kw', v: '' },
      { k: 'kw', v: 'x' },
      null,
    ]);
    expect(work.used).toBeGreaterThan(MAX_WORD);
    // オブジェクトの字句（既定）は読めない作りのまま
    expect(() => new Lexer(ascii('a'.repeat(MAX_WORD + 1)), workBudget()).next()).toThrow(PdfError);
  });

  it('推測の位置の長すぎる語は文書ごと止めない（壊れた startxref の後・組み直した位置の値）', () => {
    const objs = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [] /Count 0 >>',
      '<< /A 1 >>',
    ];
    const text = (b: Uint8Array) => String.fromCharCode(...b);
    const good = text(handPdf(objs));
    // (a) startxref の後が長すぎる語 → xref の表を読まずに組み直す
    const a = good.replace(/startxref\n\d+/, `startxref\n${'a'.repeat(MAX_WORD + 1)}`);
    const docA = parsePdf(ascii(a));
    expect(docA.get(3)).toEqual(parse('<< /A 1 >>'));
    // (b) xref の表が壊れ、後に出た偶然の「3 0 obj」の値が長すぎる語 → 3 は見つからない・ほかは読める
    const b = good
      .replace(/startxref\n\d+/, 'startxref\n9')
      .replace('%%EOF', `3 0 obj\n${'b'.repeat(MAX_WORD + 1)}\nendobj\n%%EOF`);
    const docB = parsePdf(ascii(b));
    expect(docB.get(3)).toBeNull();
    expect(docB.get(1)).toEqual(parse('<< /Type /Catalog /Pages 2 0 R >>'));
  });

  it('内容に 15 万桁の数字の後に字の語を置いた PDF: 長すぎる語を読み捨てて読み終える（仕事は桁の数に比例）', async () => {
    const body = `BT ${'1'.repeat(150_000)}x ET`;
    const bytes = handPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>',
      `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    ]);
    const { result, work } = await readWork(bytes);
    expect(result).toEqual({ kind: 'failed', reason: 'notClosedDealsPdf' });
    // 1 字ずつ見る（2 乗なら 100 億）。測った量は約 30 万
    expect(work.used).toBeLessThan(body.length * 10);
    // 語の長さの上限の内（4,000 桁 + x）でも 1 字ずつ見る: 数の判定の仕事は字の数まで
    const { budget, work: w } = countingBudget();
    expect(isNumberWord(`${'1'.repeat(4_000)}x`, budget)).toBe(false);
    expect(w.used).toBeLessThanOrEqual(4_001);
  });
});
