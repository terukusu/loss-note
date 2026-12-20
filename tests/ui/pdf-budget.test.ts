// PDF の読みの仕事の予算（#391・pdf-budget.ts）。架空の値の合成の PDF で固定する。
// - 予算と締め切りの動き（偽の時計）
// - 読みのすべての段に tick があること: 合成の正しい PDF の読みで、名前ごとに最初の tick の直前までしか許さない予算にすると、
//   読みがちょうどその名前のループで打ち切られる（= どの段も予算を進めている）。合成の PDF の組で PDF_WORK_SITES のすべての
//   名前を通る
// - ソースの検査: pdf-*.ts・fill-pdf*.ts のループ（for・while と配列を回す関数）は、近くで tick するか「予算の外」の理由を書く
import { describe, expect, it } from 'vitest';
import { readFillPdf } from '../../ui/src/lib/fill-pdf';
import {
  PDF_DEADLINE_MS,
  PDF_WORK_LIMIT,
  PDF_WORK_SITES,
  PdfError,
  type WorkBudgetOptions,
  type WorkSite,
  workBudget,
} from '../../ui/src/lib/pdf-budget';
import { parsePdf } from '../../ui/src/lib/pdf-parse';
import { pdfText } from '../../ui/src/lib/pdf-text';
import { buildPdf, closedDealsPages, deal, handPdf } from './helpers/pdf-builder';
import { countingBudget, readWork } from './helpers/pdf-work';

const proc = (globalThis as { process?: { getBuiltinModule(m: string): unknown } }).process;
const fs = proc?.getBuiltinModule('node:fs') as { readFileSync(p: string, e: string): string };

const PASSWORD = 'fake-user-pw';

/** 合成の決済済み取引の PDF（2 ページ・暗号化・圧縮）。パスワードで開く */
const closedDeals = () =>
  buildPdf(
    closedDealsPages({
      pages: [[deal(), deal({ id: '100000002' })], [deal({ id: '100000003' })]],
    }),
    { encrypt: { user: PASSWORD, owner: `${PASSWORD}-owner` } },
  );

/** xref の表が壊れた PDF（オブジェクトを探して組み直す道） */
const broken = () =>
  buildPdf(closedDealsPages({ pages: [[deal()]] }), { brokenXref: true, plain: true });

const withLength = (body: string) => `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;

/**
 * 手で書いた PDF: /Length の無い内容（endstream を探す道）・インラインの画像・codespacerange の ToUnicode の
 * Identity でない Type0 のフォント
 */
const handMade = () =>
  handPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F0 7 0 R >> >> /Contents 4 0 R >>',
    '<< >>\nstream\nBT /F0 10 Tf 100 700 Td <41> Tj ET BI /W 1 /H 1 /BPC 8 /CS /G ID x EI\nendstream',
    withLength(
      '1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <41> <0041> endbfchar',
    ),
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /X /W [65 [500]] >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Fake-H /DescendantFonts [6 0 R] /ToUnicode 5 0 R >>',
  ]);

type Attempt = 'open' | 'unlock';

/** 読みを最後まで進める（パスワード付きなら開き直す）。予算は attempt ごとに渡す */
async function readAll(bytes: Uint8Array, budget: (a: Attempt) => WorkBudgetOptions) {
  const r = await readFillPdf(bytes, { budget });
  if (r.kind !== 'locked') return r;
  return r.unlock(PASSWORD);
}

const SCENARIOS: readonly { name: string; bytes: () => Promise<Uint8Array> | Uint8Array }[] = [
  { name: '決済済み取引（暗号化・圧縮・2 ページ）', bytes: closedDeals },
  { name: 'xref の表が壊れた', bytes: broken },
  { name: '手で書いた（/Length なし・インラインの画像・codespacerange）', bytes: handMade },
];

/** 予算を限らずに読み、attempt ごとに名前の最初の tick の合計（tick の後の値）を集める */
async function firstTicks(bytes: Uint8Array) {
  const first = new Map<WorkSite, { attempt: Attempt; used: number }>();
  const totals: Record<Attempt, number> = { open: 0, unlock: 0 };
  const result = await readAll(bytes, (attempt) => ({
    onTick(site, used) {
      totals[attempt] = used;
      if (!first.has(site)) first.set(site, { attempt, used });
    },
  }));
  return { first, totals, result };
}

describe('workBudget', () => {
  it('上限を超えたら tooLarge・止めた名前を持つ・止めた後の tick も投げる', () => {
    const b = workBudget({ limit: 10 });
    b.tick('lex', 10);
    expect(b.used).toBe(10);
    expect(() => b.tick('cmap')).toThrow(PdfError);
    expect(b.stoppedAt).toBe('cmap');
    expect(() => b.tick('lex')).toThrow(PdfError);
  });

  it('締め切りを過ぎたら（4,096 回の tick ごとに時計を見る）tooLarge', () => {
    let t = 0;
    const b = workBudget({ deadlineMs: 100, now: () => t });
    for (let i = 0; i < 5_000; i++) b.tick('lex');
    t = 101;
    expect(() => {
      for (let i = 0; i < 5_000; i++) b.tick('glyph');
    }).toThrow(PdfError);
    expect(b.stoppedAt).toBe('glyph');
  });

  it('読みの途中で締め切りを過ぎたら「大きすぎて読めません」（偽の時計）', async () => {
    let t = 0;
    const r = await readAll(await closedDeals(), () => ({ deadlineMs: 1, now: () => t++ }));
    expect(r).toEqual({ kind: 'failed', reason: 'tooLarge' });
  });

  it('既定は 1 億・5 秒', () => {
    expect(PDF_WORK_LIMIT).toBe(100_000_000);
    expect(PDF_DEADLINE_MS).toBe(5_000);
  });
});

describe('読みのすべての段に tick がある', () => {
  for (const sc of SCENARIOS) {
    it(`${sc.name}: 名前ごとに最初の tick の直前までの予算なら、その名前のループで打ち切られる`, async () => {
      const bytes = await sc.bytes();
      const { first } = await firstTicks(bytes);
      for (const [site, at] of first) {
        let stopped: WorkSite | null = null;
        const r = await readAll(bytes, (attempt) => {
          // 打ち切る attempt だけ予算を限る（ほかは限らない）
          const opts: WorkBudgetOptions = attempt === at.attempt ? { limit: at.used - 1 } : {};
          return {
            ...opts,
            onTick(s, used) {
              if (attempt === at.attempt && used > at.used - 1 && stopped === null) stopped = s;
            },
          };
        });
        expect({ site, r }).toEqual({ site, r: { kind: 'failed', reason: 'tooLarge' } });
        expect({ site, stopped }).toEqual({ site, stopped: site });
      }
    });
  }

  it('合成の PDF の組で、すべての名前を通る', async () => {
    const seen = new Set<WorkSite>();
    for (const sc of SCENARIOS)
      for (const s of (await firstTicks(await sc.bytes())).first.keys()) seen.add(s);
    expect([...PDF_WORK_SITES].filter((s) => !seen.has(s))).toEqual([]);
  });

  it('合成の決済済み取引の PDF の仕事は上限の 1/100 より十分に小さい', async () => {
    const { totals, result } = await firstTicks(await closedDeals());
    expect(result !== 'wrong' && result.kind).toBe('fills');
    expect(totals.open + totals.unlock).toBeLessThan(PDF_WORK_LIMIT / 100);
  });
});

describe('大きな記憶・2 乗の仕事を作らない（再レビュー 2 の S1・S2）', () => {
  it('同じ 1 MiB の圧縮しない内容を 200 回並べた /Contents: 確保の前に 1 秒の内に「大きすぎて読めません」', async () => {
    const body = '0 0 m '.repeat(Math.ceil(1_048_576 / 6)).slice(0, 1_048_576);
    const bytes = handPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents [${'4 0 R '.repeat(200)}] >>`,
      withLength(body),
    ]);
    // つなぐ段（内容を新しい記憶に写す）の tick が 1 つも無い = 記憶を確保する前に止まる
    const { result, work } = await readWork(bytes);
    expect(result).toEqual({ kind: 'failed', reason: 'tooLarge' });
    expect(work.copied).toBe(0);
    expect(work.last).toBe('join');
    // 仕事は内容を数えた分だけ（写していれば 2 億バイト）。測った量は約 1 万
    expect(work.used).toBeLessThan(1_000_000);
  });

  it('endstream の無いストリーム 2 万個（末尾にだけ endstream）: どのオブジェクトも二分探索で引く（仕事は個数に比例）', async () => {
    const n = 20_000;
    const objs = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents [${Array.from({ length: n }, (_, i) => `${4 + i} 0 R`).join(' ')}] >>`,
      ...Array.from({ length: n }, (_, i) =>
        i === n - 1 ? '<< >>\nstream\nx\nendstream' : '<< >>\nstream\nx',
      ),
    ];
    const bytes = handPdf(objs);
    const { budget, work } = countingBudget();
    const doc = parsePdf(bytes, budget);
    for (let i = 0; i < n; i++) doc.get(4 + i);
    // endstream を毎回ファイルの先から探せば 2 万 × 2 万 = 4 億。集めるのは 1 回（ファイルの長さ）と、引くのは二分探索
    expect(work.used).toBeLessThan(bytes.length * 20);
    // 読みは、どのストリームもファイルの末尾までの内容になり、内容のバイト数の上限で止まる
    const read = await readWork(bytes);
    expect(read.result).toEqual({ kind: 'failed', reason: 'tooLarge' });
    expect(read.work.used).toBeLessThan(PDF_WORK_LIMIT / 4);
    await expect(pdfText(parsePdf(bytes))).rejects.toThrow(PdfError);
  });
});

describe('ソースの検査: ループには tick か「予算の外」の理由', () => {
  const FILES = [
    'ui/src/lib/pdf-parse.ts',
    'ui/src/lib/pdf-crypto.ts',
    'ui/src/lib/pdf-text.ts',
    'ui/src/lib/fill-pdf.ts',
    'ui/src/lib/fill-pdf-closed-deals.ts',
  ];
  const LOOP =
    /\bfor \(|\bwhile \(|\.(map|filter|forEach|sort|reduce|find|findIndex|some|every|flatMap)\(|Array\.from\(/;
  const WINDOW = 4;

  for (const file of FILES) {
    it(file, () => {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      const bad: number[] = [];
      lines.forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, '');
        if (!LOOP.test(code) || /^\s*\*/.test(line)) return;
        const near = lines.slice(Math.max(0, i - WINDOW), i + WINDOW + 1).join('\n');
        if (!/\.tick\(|予算の外/.test(near)) bad.push(i + 1);
      });
      expect(bad).toEqual([]);
    });
  }

  // 正規表現・文字の native の呼び出しは 1 回で入力の長さに比例する仕事をし、その間は予算も締め切りも見ない。残すものは
  // 「線形」の理由（曖昧さの無い固定の短い正規表現・桁の決まった形 など）を前後 3 行に書く
  const HEAVY = /\.(test|exec|match|matchAll|replace|replaceAll|split|search|normalize)\(/;
  for (const file of FILES) {
    it(`${file}: 正規表現・文字の重い呼び出しには「線形」の理由`, () => {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      const bad: number[] = [];
      lines.forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, '');
        if (!HEAVY.test(code) || /^\s*\*/.test(line)) return;
        const near = lines.slice(Math.max(0, i - 3), i + 4).join('\n');
        if (!/線形/.test(near)) bad.push(i + 1);
      });
      expect(bad).toEqual([]);
    });
  }

  it('tick の名前は PDF_WORK_SITES の中だけ・どの名前もソースのどこかで使う', () => {
    const used = new Set<string>();
    for (const file of FILES)
      for (const m of fs.readFileSync(file, 'utf8').matchAll(/\.tick\(\s*'([a-z0-9]+)'/g))
        used.add(m[1] as string);
    expect([...used].filter((s) => !(PDF_WORK_SITES as readonly string[]).includes(s))).toEqual([]);
    expect(PDF_WORK_SITES.filter((s) => !used.has(s))).toEqual([]);
  });
});
