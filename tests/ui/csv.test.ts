// CSV を読む汎用の純関数（ui/src/lib/csv.ts。Issue #392 の R2・AC-8）。値はすべて架空
import { describe, expect, it } from 'vitest';
import { decodeCsvText, parseCsv } from '../../ui/src/lib/csv';
import { sjis, utf8 } from './helpers/fill-csv';
import { pngBytes } from './helpers/statement-rows';

describe('decodeCsvText（文字コード）', () => {
  const text = '"約定番号","銘柄","取引"\n"1","架空マイクロ先物27年03月限","新規買"\n';

  it('UTF-8（BOM あり・なし）と Shift_JIS の同じ中身は同じ文字', () => {
    expect(decodeCsvText(utf8(text))).toBe(text);
    expect(decodeCsvText(utf8(text, true))).toBe(text);
    expect(decodeCsvText(sjis(text))).toBe(text);
  });

  it('全角の英数字・半角のカナも Shift_JIS で読める', () => {
    const s = '225ＯＰ27年01月限プット36,000円 ｱｲｳ';
    expect(decodeCsvText(sjis(s))).toBe(s);
  });

  it('どちらの文字コードでも読めないバイト列（画像のバイト列）は null', () => {
    expect(decodeCsvText(pngBytes(10, 10, 64, 0xff))).toBeNull();
    expect(decodeCsvText(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xfd, 0xfe, 0xff]))).toBeNull();
  });
});

describe('parseCsv（RFC 4180）', () => {
  it('引用符で囲んだセルの「,」・改行・"" を 1 つのセルに戻す', () => {
    expect(parseCsv('"a,b","c\nd","e""f"\n')).toEqual([['a,b', 'c\nd', 'e"f']]);
  });

  it('改行は CRLF / LF / CR・最後の改行の後に空の行を作らない', () => {
    expect(parseCsv('a,b\r\nc,d\re,f\ng,h')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
      ['e', 'f'],
      ['g', 'h'],
    ]);
    expect(parseCsv('a\n')).toEqual([['a']]);
    expect(parseCsv('')).toEqual([]);
  });

  it('空のセル・空の行・末尾の空の列を残す', () => {
    expect(parseCsv('a,,\n\n"",b\n')).toEqual([['a', '', ''], [''], ['', 'b']]);
  });

  it('閉じない引用符は終わりまでをセルにする（落とさない）', () => {
    expect(parseCsv('a,"b,c\nd')).toEqual([['a', 'b,c\nd']]);
  });
});
