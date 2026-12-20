// PDF の文字の層 → 字の塊（#391）。合成の PDF（helpers/pdf-builder.ts。架空の値）の字の置き方（Tj・TJ・字ごとの Tm・
// Form XObject）を変えても同じ塊になる。
import { describe, expect, it } from 'vitest';
import { workBudget } from '../../ui/src/lib/pdf-budget';
import { PdfError, parsePdf } from '../../ui/src/lib/pdf-parse';
import {
  groupGlyphs,
  MAX_CONTENT_BYTES,
  MAX_DOC_FONT_STEPS,
  MAX_FONT_STEPS,
  MAX_FORM_CALLS,
  parseCMap,
  pdfText,
} from '../../ui/src/lib/pdf-text';
import { buildPdf, type CellMode, type PdfCell } from './helpers/pdf-builder';
import { countingBudget, readWork } from './helpers/pdf-work';

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

/**
 * 仕事の量の上限（予算の tick の合計。時計でなく決まった量で、止まることを固定する）。値は測った量の数倍で、上限で
 * 止めなかったときの量（コメントの数）よりずっと小さい
 */
const BOUND = {
  /** 測った量 約 20 万（打ち切らなければ 43 億回） */
  cmap: 1_000_000,
  /** 約 13 万（Form の呼び出しの上限が無ければ 10^8 回の解釈） */
  fanOut: 1_000_000,
  /** 約 3,300 */
  fanOutSmall: 50_000,
  /** 約 3,200 万（8 ページ分の解釈。9 ページ目は数えた所で止める） */
  shared: 40_000_000,
  /** 約 10〜30 万（/W の範囲 200 個は打ち切らなければ 1,300 万回） */
  font: 1_500_000,
  /** 約 490 万（ページの木の上限 10 万で止める） */
  kids: 10_000_000,
  /** 約 300 万（文書の上限 100 万回で止める） */
  fonts: 6_000_000,
};

const CELLS: readonly Omit<PdfCell, 'mode'>[] = [
  { x: 20, y: 760, text: '取引番号' },
  { x: 100, y: 760, text: '注文日時 (GMT)' },
  { x: 20, y: 735, text: '100000001' },
  { x: 100, y: 739, text: '03/12/26' },
  { x: 100, y: 730, text: '01:15:42' },
  { x: 200, y: 735, text: '-12,345.6' },
];

describe('pdfText', () => {
  it.each(['tj', 'TJ', 'glyphs'] as CellMode[])('字の置き方 %s', async (mode) => {
    const variants: readonly (readonly [boolean, boolean])[] = [
      [false, false],
      [true, false],
      [false, true],
    ];
    for (const [form, flipped] of variants) {
      const bytes = await buildPdf([{ cells: CELLS.map((c) => ({ ...c, mode })), form }], {
        flipped,
      });
      const pages = await pdfText(parsePdf(bytes));
      expect(pages).toHaveLength(1);
      const items = pages[0] ?? [];
      expect(items.map((t) => t.text)).toEqual([
        '取引番号',
        '注文日時 (GMT)',
        '03/12/26',
        '100000001',
        '-12,345.6',
        '01:15:42',
      ]);
      const id = items.find((t) => t.text === '100000001');
      expect(id?.x).toBeCloseTo(20, 3);
      expect(id?.y).toBeCloseTo(735, 3);
      expect(id?.size).toBeCloseTo(7, 3);
      // 半角 9 字 × 3.5（TJ は字の間の詰め 8 か所 × 0.07 だけ広い）
      expect(Math.abs((id?.w ?? 0) - 31.5)).toBeLessThan(0.6);
    }
  });

  it('2 ページ', async () => {
    const bytes = await buildPdf([
      { cells: [CELLS[0] as PdfCell] },
      { cells: [CELLS[2] as PdfCell] },
    ]);
    const pages = await pdfText(parsePdf(bytes));
    expect(pages.map((p) => p.map((t) => t.text))).toEqual([['取引番号'], ['100000001']]);
  });
});

describe('groupGlyphs', () => {
  const g = (x: number, text: string, y = 0, size = 10) => ({ x, y, end: x + 5, size, text });
  it('隙間が字の大きさの 0.3 未満ならつなぐ・以上なら分ける・空白だけは捨てる', () => {
    const items = groupGlyphs([g(0, 'a'), g(5, 'b'), g(14, 'c'), g(30, ' '), g(50, 'd', 1)]);
    expect(items.map((t) => t.text)).toEqual(['ab', 'c', 'd']);
  });
  it('基線が違えば別の行（上から）', () => {
    const items = groupGlyphs([g(0, 'low', 0), g(0, 'high', 20)]);
    expect(items.map((t) => t.text)).toEqual(['high', 'low']);
  });
});

describe('parseCMap', () => {
  it('bfchar・bfrange（先頭の値・配列）・codespacerange', () => {
    const cm = parseCMap(
      ascii(
        '1 begincodespacerange <0000> <FFFF> endcodespacerange\n' +
          '2 beginbfchar <0001> <0041> <0002> <D83DDE00> endbfchar\n' +
          '2 beginbfrange <0010> <0012> <0061> <0020> <0021> [<0058> <00590059>] endbfrange',
      ),
    );
    expect(cm.codespace).toHaveLength(1);
    expect(cm.chars.get('2:1')).toBe('A');
    expect(cm.chars.get('2:2')).toBe('😀');
    // bfrange は 1 つずつに広げる（先頭の値の形は最後の code unit を進める・配列の形は順に）
    expect([16, 17, 18].map((c) => cm.chars.get(`2:${c}`))).toEqual(['a', 'b', 'c']);
    expect([32, 33].map((c) => cm.chars.get(`2:${c}`))).toEqual(['X', 'YY']);
  });

  it('広すぎる bfrange は 65,536 回までで止める', () => {
    const cm = parseCMap(ascii('1 beginbfrange <00000000> <7FFFFFFF> <0041> endbfrange'));
    expect(cm.chars.size).toBe(65_536);
  });

  it('回した回数で数える（空の配列・4 バイトの全範囲・重なる範囲 200 個）: 仕事は決まった量の内', () => {
    const { budget, work } = countingBudget();
    // 配列の形は配列の長さまで（空なら 1 回も回さない・短ければその分だけ）
    expect(
      parseCMap(ascii('1 beginbfrange <00000000> <FFFFFFFF> [] endbfrange'), budget).chars.size,
    ).toBe(0);
    const short = parseCMap(
      ascii('1 beginbfrange <00000000> <FFFFFFFF> [<0041> <0042>] endbfrange'),
    );
    expect([...short.chars.values()]).toEqual(['A', 'B']);
    expect(
      parseCMap(ascii('1 beginbfrange <00000000> <FFFFFFFF> <0041> endbfrange')).chars.size,
    ).toBe(MAX_FONT_STEPS);
    // 同じ code を覆う範囲を重ねても、上書きの回も数える（1 つ目の 65,535 回 + 1 回で打ち切る）
    const overlap = parseCMap(
      ascii(`200 beginbfrange ${'<0000> <FFFE> <0041> '.repeat(200)}endbfrange`),
      budget,
    );
    expect(overlap.chars.size).toBe(65_535);
    expect(overlap.chars.get('2:0')).toBe('A');
    // 空の配列と重なる範囲の仕事（回した回数で打ち切らなければ 43 億回・1,300 万回）
    expect(work.used).toBeLessThan(BOUND.cmap);
  });

  it('codespacerange は 64 個まで', () => {
    const many = '<00> <01> '.repeat(1000);
    const cm = parseCMap(ascii(`1000 begincodespacerange ${many}endcodespacerange`));
    expect(cm.codespace).toHaveLength(64);
  });

  it('文書の残りの回数が尽きたら unsupported', () => {
    expect(() =>
      parseCMap(ascii('1 beginbfrange <0000> <FFFF> <0041> endbfrange'), workBudget(), {
        left: 10,
      }),
    ).toThrow(PdfError);
  });
});

// --- 仕事の量の上限（#391 のレビュー B1）---

/** 手で書いた PDF（オブジェクトの本文の配列 → 古い形の xref の表つき）。ストリームは圧縮しない */
function handPdf(objs: readonly string[]): Uint8Array {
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
  return ascii(out);
}

const stream = (dict: string, body: string) =>
  `<< ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream`;

/** 8 段の Form XObject で、各段が次の段を fan 回 Do する（字 0・ファイル 1 KB 前後。上限が無ければ fan^8 回の解釈） */
function fanOutPdf(fan: number, levels = 8): Uint8Array {
  // 1 Catalog・2 Pages・3 Page・4 ページの内容・5.. Form の段
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /X 5 0 R >> >> /Contents 4 0 R >>',
    stream('', '/X Do'),
  ];
  for (let k = 0; k < levels; k++) {
    const next = k + 1 < levels ? ` /Resources << /XObject << /X ${6 + k} 0 R >> >>` : '';
    objs.push(
      stream(
        `/Type /XObject /Subtype /Form /BBox [0 0 1 1]${next}`,
        Array(fan).fill('/X Do').join(' '),
      ),
    );
  }
  return handPdf(objs);
}

/** 1 つの圧縮しない内容（size バイト・字 0）を pages ページが共有する PDF */
function sharedContentPdf(size: number, pages: number): Uint8Array {
  const kids = Array.from({ length: pages }, (_, i) => `${4 + i} 0 R`).join(' ');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`,
    stream('', '0 0 m '.repeat(Math.ceil(size / 6)).slice(0, size)),
    ...Array.from(
      { length: pages },
      () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 3 0 R >>',
    ),
  ];
  return handPdf(objs);
}

describe('仕事の量の上限', () => {
  it('8 段 × 10 回の Form XObject は Form の呼び出しの上限で「決済済み取引の PDF として読めません」・仕事は決まった量の内', async () => {
    const bytes = fanOutPdf(10);
    expect(bytes.length).toBeLessThan(4096);
    // 上限で止まる（読みの層が PdfError を投げる）
    await expect(pdfText(parsePdf(bytes))).rejects.toThrow(PdfError);
    const { result, work } = await readWork(bytes);
    expect(result).toEqual({ kind: 'failed', reason: 'notClosedDealsPdf' });
    // 上限が無ければ 10^8 回の解釈。止めたのは予算ではなく Form の呼び出しの上限（仕事は小さいまま）
    expect(work.used).toBeLessThan(BOUND.fanOut);
  });

  it('Form の呼び出しが上限の内なら読み終える（字 0 = 見出しが無い）', async () => {
    // 3 段 × 10 回 = 1,110 回は上限を超える・2 段 × 10 回 = 110 回は内
    expect(MAX_FORM_CALLS).toBeGreaterThan(110);
    const { budget, work } = countingBudget();
    const pages = await pdfText(parsePdf(fanOutPdf(10, 2), budget));
    expect(pages).toEqual([[]]);
    expect(work.used).toBeLessThan(BOUND.fanOutSmall);
  });

  it('同じ内容を共有する多ページ（1 MiB × 9 ページ = 8 MiB を超える最小）は内容の上限で「大きすぎて読めません」', async () => {
    const bytes = sharedContentPdf(1024 * 1024, 9);
    expect(9 * 1024 * 1024).toBeGreaterThan(MAX_CONTENT_BYTES);
    expect(8 * 1024 * 1024).toBeLessThanOrEqual(MAX_CONTENT_BYTES);
    await expect(pdfText(parsePdf(bytes))).rejects.toThrow(PdfError);
    const { result, work } = await readWork(bytes);
    expect(result).toEqual({ kind: 'failed', reason: 'tooLarge' });
    // 9 ページ目の内容を数えた所（写す前・解釈の前）で止まる。写したのは 8 ページ分まで
    expect(work.last).toBe('join');
    expect(work.copied).toBeLessThanOrEqual(MAX_CONTENT_BYTES);
    expect(work.used).toBeLessThan(BOUND.shared);
  });

  // ToUnicode・/W の形の合成の PDF（Type0・Identity-H のフォントを fonts 個。どのフォントも 1 つの ToUnicode と /W を共有する）
  function fontPdf(cmap: string, w: string, fonts = 1, before = ''): Uint8Array {
    // 1 Catalog・2 Pages・3 Page・4 内容・5 ToUnicode・6 CID フォント・7.. フォント
    const names = Array.from({ length: fonts }, (_, i) => `/F${i} ${7 + i} 0 R`).join(' ');
    const shows = Array.from({ length: fonts }, (_, i) => `/F${i} 10 Tf <0000> Tj`).join(' ');
    return handPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << ${names} >> >> /Contents 4 0 R >>`,
      stream('', `${before}BT 100 700 Td ${shows} ET`),
      stream('', cmap),
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /X /W [${w}] >>`,
      ...Array.from(
        { length: fonts },
        () =>
          '<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 5 0 R >>',
      ),
    ]);
  }

  it('ToUnicode（空の配列・4 バイトの全範囲・重なる範囲 200 個）と /W の範囲 200 個の PDF を決まった量の仕事で読み終える', async () => {
    const w = '0 65534 500 '.repeat(200);
    const cmaps = [
      '1 beginbfrange <00000000> <FFFFFFFF> [] endbfrange',
      '1 beginbfrange <00000000> <FFFFFFFF> <0041> endbfrange',
      `200 beginbfrange ${'<0000> <FFFE> <0041> '.repeat(200)}endbfrange`,
    ];
    for (const cmap of cmaps) {
      const pages = await pdfText(parsePdf(fontPdf(cmap, w)));
      expect(pages).toHaveLength(1);
      // 見出しが無いので決済済み取引としては読めない側
      const { result, work } = await readWork(fontPdf(cmap, w));
      expect(result).toEqual({ kind: 'failed', reason: 'notClosedDealsPdf' });
      // /W の範囲 200 個は 1,300 万回・CMap は上の数（打ち切らなければ）
      expect(work.used).toBeLessThan(BOUND.font);
    }
    // 重なる範囲の CMap でも 1 つ目の範囲は読む（code 0 = A）
    const pages = await pdfText(parsePdf(fontPdf(cmaps[2] as string, w)));
    expect(pages[0]?.map((t) => t.text)).toEqual(['A']);
  });

  it('内容のストリームの長すぎる語は読み捨て、続きの字を読む（インラインの画像のデータの中の「EI」の後のバイナリ）', async () => {
    const cmap = '1 beginbfchar <0000> <0041> endbfchar';
    // 先の「 EI 」で画像を終えたと読み、残りのデータ（4 KiB 超えの語・64 字超えの数）を字句として読む
    const before = `BI /W 1 /H 1 /BPC 8 /CS /G ID\n\x01 EI ${'z'.repeat(5_000)} ${'9'.repeat(100)} EI\n`;
    const { budget, work } = countingBudget();
    const pages = await pdfText(parsePdf(fontPdf(cmap, '', 1, before), budget));
    expect(pages[0]?.map((t) => t.text)).toEqual(['A']);
    // 読み捨てた語の分も予算は進む
    expect(work.used).toBeGreaterThan(5_000);
    // 長すぎる語の無い同じ形も同じ字
    const plain = await pdfText(parsePdf(fontPdf(cmap, '', 1)));
    expect(plain[0]?.map((t) => t.text)).toEqual(['A']);
  });

  it('同じページを並べた /Kids（20 万）はページの木の上限で読めない側', async () => {
    const bytes = handPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      `<< /Type /Pages /Kids [${'3 0 R '.repeat(200_000)}] /Count 1 >>`,
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>',
    ]);
    const { result, work } = await readWork(bytes);
    expect(result).toEqual({ kind: 'failed', reason: 'notClosedDealsPdf' });
    expect(work.last).toBe('pages');
    expect(work.used).toBeLessThan(BOUND.kids);
  });

  it('フォントが多く、回す回数が文書で合わせて上限を超えたら読めない側', async () => {
    const fonts = Math.ceil(MAX_DOC_FONT_STEPS / MAX_FONT_STEPS) + 1;
    const bytes = fontPdf('1 beginbfrange <0000> <FFFF> <0041> endbfrange', '', fonts);
    await expect(pdfText(parsePdf(bytes))).rejects.toThrow(PdfError);
    const { result, work } = await readWork(bytes);
    expect(result).toEqual({ kind: 'failed', reason: 'notClosedDealsPdf' });
    expect(work.last).toBe('cmap');
    expect(work.used).toBeLessThan(BOUND.fonts);
  });
});
