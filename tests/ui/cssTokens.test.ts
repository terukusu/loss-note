import { describe, expect, it } from 'vitest';
import { DEFAULT_CHART_SETTINGS, IND_COLORS } from '../../core/chart-settings';
import { AXIS_W, LEGEND_H, PANE_MIN, PLOT_TOP, TIME_BAND } from '../../ui/src/lib/bars-chart';
import { PRIMITIVE_NAME, readTokens } from './helpers/css-tokens';

/**
 * 画面の CSS（ui/**\/*.css）の色とテーマ（Issue #3 の AC-1・2・3・4・5。docs/ui-guidelines.md P2・P3・P8・P12）。
 * option-simulator の tests/ui/cssTokens.test.ts の解析（blocks・decls・colorHits・luminance・contrast）を移植した。
 *
 * (a) 色の値（16 進・rgb/rgba・hsl/hsla・色の名前）は tokens.css の原色の層（`:root` の `--c-*` だけの規則）の中だけ。
 *     2 つのテーマの定義（`:root, :root[data-theme="dark"]` と `:root[data-theme="light"]`）は原色の参照で役割を決め、
 *     部品の CSS は役割だけを使う（#229・設計書 C61）。color-mix() もトークン同士。値を比べるときは原色まで解く
 * (b) 2 つの定義の名前の組が同じ
 * (c) var(--x) で使う名前がすべて定義済み
 * (d) 文字 × 面、--on-accent × --accent、バッジ 4 段の文字 × 地のコントラストが両テーマで 4.5:1 以上
 * ほか: prefers-color-scheme を使わない・既定はダーク・段の色が互いに違う・数字の部品は色を持たない・
 *       TSX に色の直書きが無い
 */

/**
 * 一覧は import.meta.glob の鍵だけ（読み込まない）、中身は Node の fs で読む
 * （vitest は CSS を空のモジュールにするので `?raw` では読めない。@types/node を足さないため型はここで最小限に書く）
 */
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, enc: 'utf8'): string } };
  }
).process.getBuiltinModule('node:fs');
const files: Record<string, string> = Object.fromEntries(
  Object.keys(import.meta.glob('../../ui/**/*.css')).map((path) => [
    path,
    fs.readFileSync(new URL(path, import.meta.url), 'utf8'),
  ]),
);
const tsxFiles = import.meta.glob('../../ui/src/**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const TOKENS = '../../ui/src/styles/tokens.css';
const COMPONENTS = '../../ui/src/styles/components.css';
const DARK_SELECTOR = ':root, :root[data-theme="dark"]';
const LIGHT_SELECTOR = ':root[data-theme="light"]';

/** CSS の色の名前（CSS Color 4 の named colors）。transparent・currentColor・inherit は色の値として数えない */
const NAMED = new Set(
  (
    'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown ' +
    'burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan ' +
    'darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid ' +
    'darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet ' +
    'deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ' +
    'ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki ' +
    'lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow ' +
    'lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
    'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine ' +
    'mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen ' +
    'mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace ' +
    'olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred ' +
    'papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue ' +
    'saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey ' +
    'snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow ' +
    'yellowgreen'
  ).split(' '),
);

/** 本文の文字に使うトークンと、文字が載る面 */
const TEXT_TOKENS = ['--ink', '--ink-2', '--ink-3'];
const TEXT_SURFACES = ['--bg', '--s1', '--s2', '--s3'];
/** 判定の 4 段（ui/src/lib/badge.ts の TIERS と同じ） */
const TIERS = ['plan', 'break', 'worst', 'neutral'];

const isHex6 = (c: string) => /^#[0-9a-f]{6}$/i.test(c);

/** WCAG 2.x の相対輝度（#rrggbb） */
function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return Number.NaN;
  const n = Number.parseInt(m[1] ?? '', 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

/** コントラスト比（1〜21。色が #rrggbb でなければ NaN = 検査が落ちる） */
function contrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

interface Block {
  selector: string;
  body: string;
  start: number;
  end: number;
}

/** 宣言を持つ規則（@media の中も含む）を取り出す小さな解析。トークンの定義を探すためだけに使う */
function blocks(css: string): Block[] {
  const out: Block[] = [];
  const stack: { start: number; open: number }[] = [];
  let boundary = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '{') {
      stack.push({ start: boundary, open: i });
      boundary = i + 1;
    } else if (c === '}') {
      const top = stack.pop();
      if (top) {
        const body = css.slice(top.open + 1, i);
        if (!body.includes('{')) {
          out.push({
            selector: css.slice(top.start, top.open).trim(),
            body,
            start: top.start,
            end: i + 1,
          });
        }
      }
      boundary = i + 1;
    } else if (c === ';') {
      boundary = i + 1;
    }
  }
  return out;
}

function decls(body: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const part of body.split(';')) {
    const at = part.indexOf(':');
    if (at < 0) continue;
    const name = part.slice(0, at).trim();
    const value = part
      .slice(at + 1)
      .trim()
      .replace(/\s+/g, ' ');
    if (name) m.set(name, value);
  }
  return m;
}

/** 色の値の出現（16 進・rgb/rgba・hsl/hsla・色の名前）。transparent / currentColor / inherit は数えない */
function colorHits(css: string): string[] {
  const hits: string[] = [];
  for (const m of css.matchAll(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g)) hits.push(m[0]);
  for (const b of blocks(css)) {
    for (const [name, value] of decls(b.body)) {
      const v = value.replace(/"[^"]*"|'[^']*'/g, '').replace(/var\([^)]*\)/g, '');
      for (const w of v.matchAll(/(?<![\w-])[a-zA-Z]+(?![\w-])/g)) {
        if (NAMED.has(w[0].toLowerCase())) hits.push(`${name}: ${w[0]}`);
      }
    }
  }
  return hits;
}

/** color-mix( … ) の中身（括弧の対応を数えて取り出す。入れ子の関数の中にあっても切り出せる） */
function colorMixArgs(css: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/color-mix\(/g)) {
    const start = (m.index ?? 0) + m[0].length;
    let depth = 1;
    let i = start;
    for (; i < css.length && depth > 0; i++) {
      if (css[i] === '(') depth++;
      else if (css[i] === ')') depth--;
    }
    out.push(css.slice(start, i - 1));
  }
  return out;
}

/** 数字の部品のクラス（.num と .num--<大きさ>）を含む選択子か（.num-table などは別の部品） */
const NUM_SELECTOR = /\.num(--[\w-]+)?(?![\w-])/;

/**
 * 段のトークン（--tier-*）を使う規則のうち、選択子が許可の形でないもの（#229 AC-5。ホーム・直近の流れの CSS で、段の色を
 * 印・記号・図の外 = カードや入れ物の面に使わない）。tint（面に敷く色）は tintAllowed の形の選択子だけ
 */
function tierRuleViolations(css: string, allowed: RegExp, tintAllowed: RegExp = allowed): string[] {
  const bad: string[] = [];
  for (const b of blocks(css)) {
    if (!/--tier-/.test(b.body)) continue;
    const tint = /--tier-[a-z]+-tint/.test(b.body);
    for (const sel of b.selector.split(',').map((x) => x.trim())) {
      if (!allowed.test(sel) || (tint && !tintAllowed.test(sel))) bad.push(sel);
    }
  }
  return bad;
}

/** 原色（--c-*）の参照の名前 */
function primitiveRefs(css: string): string[] {
  return [...css.matchAll(/var\(\s*(--c-[\w-]+)/g)].map((m) => m[1] ?? '');
}

const tokensCss = stripComments(files[TOKENS] ?? '');
const tokenBlocks = blocks(tokensCss);
const dark = tokenBlocks.find((b) => b.selector.replace(/\s+/g, ' ') === DARK_SELECTOR);
const light = tokenBlocks.find((b) => b.selector === LIGHT_SELECTOR);
const sheet = readTokens(files[TOKENS] ?? '');
/** テーマの定義を原色まで解いた値（コントラスト・値の比較はこれで見る） */
const darkDecls = sheet.resolved.dark;
const lightDecls = sheet.resolved.light;
/** 原色の層の規則（`:root` の、宣言がすべて `--c-*` の規則） */
const primitiveBlock = tokenBlocks.find(
  (b) =>
    b.selector === ':root' &&
    [...decls(b.body).keys()].length > 0 &&
    [...decls(b.body).keys()].every((k) => k.startsWith('--c-')),
);
const THEMES = [
  ['dark', darkDecls],
  ['light', lightDecls],
] as const;

describe('検査そのものの自己テスト', () => {
  it('colorMixArgs は入れ子の中の color-mix も括弧の対応で切り出す', () => {
    expect(
      colorMixArgs(
        'a { background: linear-gradient(0deg, color-mix(in srgb, var(--a) 5%, var(--b))); }',
      ),
    ).toEqual(['in srgb, var(--a) 5%, var(--b)']);
  });

  it('NUM_SELECTOR は .num と .num--hero に当たり、.num-table・.numfield に当たらない', () => {
    expect(
      ['.num', '.num--hero', '.hero .num', '.num:hover'].map((x) => NUM_SELECTOR.test(x)),
    ).toEqual([true, true, true, true]);
    expect(
      ['.num-table__id', '.numfield__input', '.number'].map((x) => NUM_SELECTOR.test(x)),
    ).toEqual([false, false, false]);
  });

  it('colorHits は 16 進・関数・色の名前を見つけ、transparent / currentColor / inherit / var() は見逃す', () => {
    expect(colorHits('.a { color: #fff; }')).toEqual(['#fff']);
    expect(colorHits('.a { background: rgba(0, 0, 0, 0.5); }')).toEqual(['rgba(']);
    expect(colorHits('.a { color: hsl(0 0% 0%); }')).toEqual(['hsl(']);
    expect(colorHits('.a { border: 1px solid red; }')).toEqual(['border: red']);
    expect(
      colorHits(
        '.a { color: currentColor; background: transparent; fill: inherit; border-color: var(--red); }',
      ),
    ).toEqual([]);
  });

  it('#229 E8: 部品の CSS の原色の参照・テーマの定義の色の値を見つける', () => {
    expect(primitiveRefs('.a { color: var(--c-gray-100); background: var(--s1); }')).toEqual([
      '--c-gray-100',
    ]);
    expect(primitiveRefs('.a { color: var(--ink); }')).toEqual([]);
    const bad = readTokens(
      ':root { --c-gray-1: #000000; }\n:root,\n:root[data-theme="dark"] { --ink: #123456; }\n' +
        ':root[data-theme="light"] { --ink: var(--c-gray-1); }',
    );
    expect(bad.raw.dark.get('--ink')).toBe('#123456');
    expect(colorHits(':root[data-theme="dark"] { --ink: #123456; }')).toEqual(['#123456']);
    expect(bad.resolved.light.get('--ink')).toBe('#000000');
    expect(() =>
      readTokens(
        ':root { --c-gray-1: #000000; }\n:root,\n:root[data-theme="dark"] { --ink: var(--c-nope); }\n' +
          ':root[data-theme="light"] { --ink: var(--c-gray-1); }',
      ),
    ).toThrow(/--c-nope/);
  });

  it('#229 AC-5: tierRuleViolations は許可の外の選択子・許可の外の tint を見つける', () => {
    const allowed = /^\.streak__(dot--|headline--[a-z]+ \.streak__headmark)/;
    const tint = /^\.streak__dot--/;
    expect(
      tierRuleViolations(
        '.streak__dot--plan { background: var(--tier-plan-tint); }',
        allowed,
        tint,
      ),
    ).toEqual([]);
    expect(
      tierRuleViolations(
        '.streak__headline--plan .streak__headmark { color: var(--tier-plan-ink); }',
        allowed,
        tint,
      ),
    ).toEqual([]);
    // 入れ物の面に tint を敷く・記号の選択子に tint を使う・色の無い規則は数えない
    expect(
      tierRuleViolations('.streak { background: var(--tier-plan-tint); }', allowed, tint),
    ).toEqual(['.streak']);
    expect(
      tierRuleViolations(
        '.streak__headline--plan .streak__headmark { background: var(--tier-plan-tint); }',
        allowed,
        tint,
      ),
    ).toEqual(['.streak__headline--plan .streak__headmark']);
    expect(tierRuleViolations('.streak { color: var(--ink); }', allowed, tint)).toEqual([]);
  });

  it('contrast は白黒で 21、#767676 / 白で約 4.54、#rrggbb 以外は NaN', () => {
    expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 5);
    expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
    expect(contrast('red', '#ffffff')).toBeNaN();
  });
});

describe('画面の CSS のトークン（AC-1・2・3・4・5）', () => {
  it('CSS のファイルが読めて、tokens.css に 2 つのテーマの定義がある', () => {
    expect(Object.keys(files)).toContain(TOKENS);
    expect(Object.keys(files)).toContain(COMPONENTS);
    expect(dark, DARK_SELECTOR).toBeDefined();
    expect(light, LIGHT_SELECTOR).toBeDefined();
  });

  it('AC-1: :root の既定はダーク、テーマを prefers-color-scheme で選ばない', () => {
    expect(darkDecls.get('color-scheme')).toBe('dark');
    expect(lightDecls.get('color-scheme')).toBe('light');
    for (const [path, raw] of Object.entries(files)) {
      expect(/prefers-color-scheme/.test(stripComments(raw)), path).toBe(false);
    }
  });

  it('AC-2 (a)・#229 AC-1: 色の値は tokens.css の原色の層の中だけ（テーマの定義にも書かない）', () => {
    expect(primitiveBlock, '原色の層の規則').toBeDefined();
    for (const [path, raw] of Object.entries(files)) {
      let css = stripComments(raw);
      if (path === TOKENS && primitiveBlock) {
        // 原色の層を取り除いた残り（テーマの定義を含む）を調べる
        css = css.slice(0, primitiveBlock.start) + css.slice(primitiveBlock.end);
      }
      expect(colorHits(css), path).toEqual([]);
    }
  });

  it('#229 AC-1: 原色の名前は --c-<色相>-<段> の形。テーマの定義の var() は原色だけを参照する', () => {
    const names = [...decls(primitiveBlock?.body ?? '').keys()];
    expect(names.length).toBeGreaterThan(20);
    expect(names.filter((n) => !PRIMITIVE_NAME.test(n))).toEqual([]);
    for (const b of [dark, light]) {
      for (const [name, value] of decls(b?.body ?? '')) {
        for (const m of value.matchAll(/var\(\s*(--[\w-]+)/g)) {
          expect(m[1] ?? '', `${name}: ${value}`).toMatch(/^--c-/);
        }
      }
    }
  });

  it('#229 AC-1: 部品・枠・画面の CSS（tokens.css の外）は原色を参照しない（役割だけを使う）', () => {
    for (const [path, raw] of Object.entries(files)) {
      if (path === TOKENS) continue;
      expect(primitiveRefs(stripComments(raw)), path).toEqual([]);
    }
  });

  it('AC-2 (a): color-mix() はトークン同士（var() と割合・transparent だけ）', () => {
    for (const [path, raw] of Object.entries(files)) {
      for (const inner of colorMixArgs(stripComments(raw))) {
        const rest = inner
          .replace(/var\(--[\w-]+\)/g, '')
          .replace(/\bin (srgb|oklab|oklch)\b/g, '')
          .replace(/\btransparent\b/g, '')
          .replace(/[\d.]+%/g, '')
          .replace(/[\s,]/g, '');
        expect(rest, `${path}: color-mix(${inner})`).toBe('');
      }
    }
  });

  it('AC-2 (b): ダークとライトは同じ名前の集合（片方だけの色を作らない）', () => {
    expect([...lightDecls.keys()].sort()).toEqual([...darkDecls.keys()].sort());
    expect(darkDecls.size).toBeGreaterThan(10);
  });

  it('AC-2: 画面のソース（ui/src の TS / TSX）に色の直書きが無い', () => {
    expect(Object.keys(tsxFiles).length).toBeGreaterThan(0);
    for (const [path, src] of Object.entries(tsxFiles)) {
      const hits = [...src.matchAll(/["'`(\s:=]#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g)].map(
        (m) => m[0],
      );
      // 例外は Google の G のロゴだけ（ガイドラインが色を変えることを禁じる。公式の 4 色に限る。Issue #52）
      if (path.endsWith('/components/GoogleLogo.tsx')) {
        const official = new Set(['#4285F4', '#EA4335', '#FBBC05', '#34A853']);
        const colors = hits.map((h) => h.slice(1));
        expect(colors.length, path).toBeGreaterThan(0);
        expect(
          colors.filter((c) => !official.has(c)),
          path,
        ).toEqual([]);
        expect(new Set(colors), path).toEqual(official);
        continue;
      }
      expect(hits, path).toEqual([]);
    }
  });

  it('Google でログインするボタン: 配色はガイドラインの値（ダーク / ライト）、1px の枠、14/20・500、余白 12 / 10 / 12、ロゴ 20px、角丸の四角（Issue #52 AC-2・AC-3）', () => {
    const blockOf = (bs: Block[], sel: string) => bs.find((b) => b.selector === sel)?.body ?? '';
    const gsi = (d: Map<string, string>) => [
      d.get('--gsi-bg'),
      d.get('--gsi-line'),
      d.get('--gsi-ink'),
    ];
    expect(gsi(darkDecls)).toEqual(['#131314', '#8e918f', '#e3e3e3']);
    expect(gsi(lightDecls)).toEqual(['#ffffff', '#747775', '#1f1f1f']);
    const css = blocks(stripComments(files[COMPONENTS] ?? ''));
    const btn = decls(blockOf(css, '.gsi'));
    expect(btn.get('border')).toBe('1px solid var(--gsi-line)');
    expect(btn.get('background')).toBe('var(--gsi-bg)');
    expect(btn.get('color')).toBe('var(--gsi-ink)');
    // 14/20（--fs-sm = 14px。文字の拡大に付いていくようトークンから決める。#79）
    expect(btn.get('font-size')).toBe('var(--fs-sm)');
    const rootDecls = decls(
      tokenBlocks.find((b) => b.selector === ':root' && b.body.includes('--fs-sm'))?.body ?? '',
    );
    expect(rootDecls.get('--fs-sm')).toBe('14px');
    expect(btn.get('line-height')).toBe('calc(var(--fs-sm) * 10 / 7)');
    expect(btn.get('font-weight')).toBe('var(--fw-medium)');
    expect(btn.get('font-family')).toMatch(/^"Google Sans"/);
    expect(btn.get('padding')).toBe('0 12px');
    expect(btn.get('min-height')).toBe('var(--tap)');
    expect(btn.get('border-radius')).toBe('var(--radius-md)');
    expect(decls(blockOf(css, '.gsi__contents')).get('gap')).toBe('10px');
    const logo = decls(blockOf(css, '.gsi-logo'));
    expect([logo.get('width'), logo.get('height')]).toEqual(['20px', '20px']);
    // 押している間は中身だけを薄くする（地・枠の宣言は変えない）
    const disabled = decls(blockOf(css, '.gsi:disabled .gsi__contents'));
    expect(disabled.get('opacity')).toBe('0.38');
    expect(decls(blockOf(css, '.gsi:disabled')).has('background')).toBe(false);
  });

  it('(c) var(--x) で使う名前はすべて定義済み', () => {
    const defined = new Set<string>();
    for (const raw of Object.values(files)) {
      for (const m of stripComments(raw).matchAll(/(--[\w-]+)\s*:/g)) defined.add(m[1] ?? '');
    }
    const missing: string[] = [];
    for (const [path, raw] of Object.entries(files)) {
      for (const m of stripComments(raw).matchAll(/var\(\s*(--[\w-]+)/g)) {
        if (!defined.has(m[1] ?? '')) missing.push(`${path}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('AC-3 (d): 文字 × 面、--on-accent × --accent、バッジの文字 × 地が両テーマで 4.5:1 以上', () => {
    const low: string[] = [];
    for (const [theme, d] of THEMES) {
      const pairs = [
        ...TEXT_TOKENS.flatMap((ink) => TEXT_SURFACES.map((surface) => [ink, surface] as const)),
        ['--on-accent', '--accent'] as const,
        ...TIERS.map((t) => [`--tier-${t}-ink`, `--tier-${t}-tint`] as const),
      ];
      for (const [ink, surface] of pairs) {
        const fg = d.get(ink) ?? '';
        const bg = d.get(surface) ?? '';
        const what = `${theme} ${ink}(${fg}) / ${surface}(${bg})`;
        for (const c of [fg, bg]) expect(isHex6(c), `${what}: ${c} が #rrggbb でない`).toBe(true);
        const ratio = contrast(fg, bg);
        if (!(ratio >= 4.5)) low.push(`${what} = ${ratio.toFixed(2)}`);
      }
    }
    expect(low).toEqual([]);
  });

  it('入力の部品の枠（--field-line）とフォーカスの輪（--focus）は面に両テーマで 3:1 以上（WCAG 1.4.11）', () => {
    const low: string[] = [];
    for (const [theme, d] of THEMES) {
      for (const fg of ['--field-line', '--focus']) {
        for (const s of TEXT_SURFACES) {
          const a = d.get(fg) ?? '';
          const b = d.get(s) ?? '';
          const r = contrast(a, b);
          if (!(r >= 3)) low.push(`${theme} ${fg}(${a}) / ${s}(${b}) = ${r.toFixed(2)}`);
        }
      }
    }
    expect(low).toEqual([]);
  });

  it('入力欄とセグメントの枠は --field-line', () => {
    const css = stripComments(files[COMPONENTS] ?? '');
    // セグメントは項目ごとの枠（Issue #33: 入れ子 2 段のため、セグメント全体の枠を項目へ移した）
    for (const sel of ['.numfield', '.seg__item']) {
      const d = decls(blocks(css).find((x) => x.selector === sel)?.body ?? '');
      expect(d.get('border'), sel).toBe('1px solid var(--field-line)');
    }
  });

  it('部品の見本の CSS は本番の部品の CSS に入れない（見本の画面だけが読む parts.css）', () => {
    const css = stripComments(files[COMPONENTS] ?? '');
    for (const cls of ['.parts', '.hero', '.badge-list', '.num-table', '.swatch', '.icons']) {
      expect(css.includes(cls), `components.css に ${cls}`).toBe(false);
    }
    expect(Object.keys(files)).toContain('../../ui/src/pages/dev/parts.css');
  });

  it('入力の誤り（--danger）も文字として面に 4.5:1 以上', () => {
    for (const [theme, d] of THEMES) {
      for (const s of ['--s1', '--s2']) {
        const fg = d.get('--danger') ?? '';
        const bg = d.get(s) ?? '';
        expect(contrast(fg, bg), `${theme} --danger / ${s}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('AC-4: 判定の 4 段の文字の色・地の色は、両テーマで互いに違う', () => {
    for (const [theme, d] of THEMES) {
      for (const part of ['ink', 'tint', 'line', 'solid']) {
        const values = TIERS.map((t) => (d.get(`--tier-${t}-${part}`) ?? '').toLowerCase());
        for (const v of values) expect(v, `${theme} --tier-*-${part}`).not.toBe('');
        expect(new Set(values).size, `${theme} --tier-*-${part}: ${values.join(' ')}`).toBe(
          TIERS.length,
        );
      }
    }
  });

  it('AC-4: バッジの段のクラスは段のトークンだけを使う', () => {
    const css = stripComments(files[COMPONENTS] ?? '');
    for (const t of TIERS) {
      const b = blocks(css).find((x) => x.selector === `.badge--${t}`);
      expect(b, `.badge--${t}`).toBeDefined();
      const d = decls(b?.body ?? '');
      expect(d.get('color')).toBe(`var(--tier-${t}-ink)`);
      expect(d.get('background')).toBe(`var(--tier-${t}-tint)`);
      expect(d.get('border-color')).toBe(`var(--tier-${t}-line)`);
    }
  });

  it('AC-5: 数字の部品（.num）は色を宣言しない（本文の文字の色を継ぐ）', () => {
    let found = 0;
    for (const [path, raw] of Object.entries(files)) {
      for (const b of blocks(stripComments(raw))) {
        if (!NUM_SELECTOR.test(b.selector)) continue;
        found++;
        const d = decls(b.body);
        for (const k of ['color', '-webkit-text-fill-color', 'fill']) {
          expect(d.has(k), `${path} ${b.selector} の ${k}`).toBe(false);
        }
      }
    }
    expect(found).toBeGreaterThan(0);
  });

  it('AC-7・#237 AC-1: 数字の部品（.num・単位の塊・数値の入力欄）は数字の書体 → 本文の書体の並びで桁揃え（tabular-nums）。等幅（--mono）を宣言しない', () => {
    const css = blocks(stripComments(files[COMPONENTS] ?? ''));
    for (const sel of ['.num', '.numfield__input']) {
      const d = decls(css.find((x) => x.selector === sel)?.body ?? '');
      expect(d.get('font-variant-numeric'), sel).toContain('tabular-nums');
      expect(d.get('font-family'), sel).toBe('var(--font-num)');
    }
    // 単位の塊（R・%・通貨の 3 文字は数字の書体、円は本文の書体に代わる。#237）
    expect(decls(css.find((x) => x.selector === '.num-unit')?.body ?? '').get('font-family')).toBe(
      'var(--font-num)',
    );
    // 数字の書体のトークンは同梱の書体を先頭に、今の本文の書体を続ける。本文の書体の値は #237 の前と同じ（日本語・本文は端末の書体）
    const root = decls(tokenBlocks.find((b) => b.selector === ':root')?.body ?? '');
    expect(root.get('--font-num')).toBe('"Inter Num", var(--font)');
    expect(root.get('--font')?.replace(/\s+/g, ' ')).toBe(
      'system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic UI", Meiryo, sans-serif',
    );
    // 文字・日時の欄（.numfield__input も付く TextField）は本文の書体のまま（並び順に頼らず値で固定する。#237 のレビュー 4）
    expect(
      decls(css.find((x) => x.selector === '.textfield__input')?.body ?? '').get('font-family'),
    ).toBe('var(--font)');
    // --font-num を使うのは数字の部品の 3 つの規則だけ（題・本文・バッジに広げない）
    const users = Object.entries(files).flatMap(([path, raw]) =>
      blocks(stripComments(raw))
        .filter((b) => /var\(--font-num\)/.test(b.body))
        .map((b) => `${path.split('/').pop()} ${b.selector}`),
    );
    expect(users.sort()).toEqual(
      ['components.css .num', 'components.css .num-unit', 'components.css .numfield__input'].sort(),
    );
    // どの CSS でも .num・.num--<大きさ>・.numfield の規則に --mono を書かない
    for (const [path, raw] of Object.entries(files)) {
      for (const b of blocks(stripComments(raw))) {
        if (!NUM_SELECTOR.test(b.selector) && !/\.numfield(?![\w-])|\.numfield__/.test(b.selector))
          continue;
        expect(decls(b.body).get('font-family') ?? '', `${path} ${b.selector}`).not.toContain(
          '--mono',
        );
      }
    }
    // 判定の枠の R は数字の段 hero のまま（枠の中で数字の大きさを替える規則を持たない。#131・#236）
    const inVerdict = Object.values(files)
      .flatMap((raw) => blocks(stripComments(raw)))
      .filter((b) => /\.verdict/.test(b.selector) && /\.num(--|\b)/.test(b.selector));
    expect(inVerdict.map((b) => b.selector)).toEqual([]);
  });

  it('#236 C62: 数字の 4 段（display / hero / title / row）は大きさ・650・字間のトークンで、title 以上の単位は数の 0.5 倍・500・2 番目の文字の色', () => {
    const root = decls(tokenBlocks.find((b) => b.selector === ':root')?.body ?? '');
    expect(Object.fromEntries([...root].filter(([k]) => k.startsWith('--ls-num-')))).toEqual({
      '--ls-num-display': '-0.03em',
      '--ls-num-hero': '-0.02em',
      '--ls-num-title': '-0.015em',
      '--ls-num-row': '-0.01em',
    });
    const css = blocks(stripComments(files[COMPONENTS] ?? ''));
    const rule = (sel: string) => decls(css.find((x) => x.selector === sel)?.body ?? '');
    for (const tier of ['display', 'hero', 'title', 'row']) {
      const d = rule(`.num--${tier}`);
      expect(d.get('font-size'), tier).toBe(`var(--fs-num-${tier})`);
      expect(d.get('font-weight'), tier).toBe('var(--fw-bold)');
      expect(d.get('letter-spacing'), tier).toBe(`var(--ls-num-${tier})`);
    }
    for (const tier of ['display', 'hero', 'title']) {
      expect(rule(`.numu--${tier} .num-unit`).get('font-size'), tier).toBe(
        `calc(var(--fs-num-${tier}) * 0.5)`,
      );
    }
    // row は単位を分けない（0.5 倍だと 12px を下回る）
    expect(css.find((x) => x.selector === '.numu--row .num-unit')).toBeUndefined();
    const unit = rule('.num-unit');
    expect(unit.get('font-weight')).toBe('var(--fw-medium)');
    expect(unit.get('color')).toBe('var(--ink-2)');
    expect(rule('.numu').get('white-space')).toBe('nowrap');
    // 単位の大きさ（0.5 倍）が文字のいちばん小さい段（12px）を下回らない
    const px = (k: string) => Number.parseFloat(root.get(k) ?? 'NaN');
    for (const tier of ['display', 'hero', 'title']) {
      expect(px(`--fs-num-${tier}`) * 0.5).toBeGreaterThanOrEqual(px('--fs-xs'));
    }
    // 前の数字の段（.num--xl・.num--lg）はどの CSS にも残っていない
    for (const [path, raw] of Object.entries(files)) {
      expect(stripComments(raw), path).not.toMatch(/\.num--(xl|lg)\b|--fs-num-(xl|lg)\b/);
    }
  });

  it('#127 A7: 文字の大きさのトークンは 6 段（30 / 20 / 17 / 16 / 14 / 12）と数字の 4 段（56 / 40 / 28 / 20。#236・C62）だけ', () => {
    const root = decls(tokenBlocks.find((b) => b.selector === ':root')?.body ?? '');
    const fs = [...root].filter(([k]) => k.startsWith('--fs-'));
    expect(Object.fromEntries(fs)).toEqual({
      '--fs-title': '30px',
      '--fs-lg': '20px',
      '--fs-nav': '17px',
      '--fs-md': '16px',
      '--fs-sm': '14px',
      '--fs-xs': '12px',
      '--fs-num-display': '56px',
      '--fs-num-hero': '40px',
      '--fs-num-title': '28px',
      '--fs-num-row': '20px',
    });
    // 本文の行の高さは 1.5（9.9）
    expect(root.get('--lh-body')).toBe('1.5');
  });

  it('#136 AC-8: 時間のトークンは 120 / 200 / 320ms の 3 つだけ。画面の CSS の有限の動きの時間はトークンか 0 だけ（ms の直書き 0 件。繰り返す読み込み中の印は除く）', () => {
    const root = decls(tokenBlocks.find((b) => b.selector === ':root')?.body ?? '');
    expect(Object.fromEntries([...root].filter(([k]) => k.startsWith('--dur-')))).toEqual({
      '--dur-fast': '120ms',
      '--dur-base': '200ms',
      '--dur-sheet': '320ms',
    });
    const TIME = /(?<![\w-])\d*\.?\d+m?s(?![\w-])/g;
    const bad: string[] = [];
    let seen = 0;
    for (const [path, raw] of Object.entries(files)) {
      if (path === TOKENS) continue;
      for (const b of blocks(stripComments(raw))) {
        for (const [name, value] of decls(b.body)) {
          if (!/^(transition|animation)(-duration|-delay)?$/.test(name)) continue;
          seen++;
          if (name.startsWith('animation') && /\binfinite\b/.test(value)) continue;
          for (const m of value.match(TIME) ?? []) {
            if (!/^0m?s$/.test(m))
              bad.push(`${path.split('/').pop()} ${b.selector} { ${name}: ${value} }`);
          }
        }
      }
    }
    expect(seen).toBeGreaterThan(20);
    expect(bad).toEqual([]);
  });

  it('#136 AC-8 の自己テスト: 時間の直書きを見つけ、var() と 0s は見逃す', () => {
    const TIME = /(?<![\w-])\d*\.?\d+m?s(?![\w-])/g;
    expect('accountadd-in 150ms var(--ease)'.match(TIME)).toEqual(['150ms']);
    expect('opacity var(--dur-fast) var(--ease), display 0.3s allow-discrete'.match(TIME)).toEqual([
      '0.3s',
    ]);
    expect('translate var(--dur-sheet) var(--ease-sheet)'.match(TIME)).toBeNull();
  });

  it('#127 9.6: 安全域は --safe-* のトークンだけが env() を受ける（部品の CSS に env() を書かない）', () => {
    const root = decls(tokenBlocks.find((b) => b.selector === ':root')?.body ?? '');
    for (const side of ['top', 'right', 'bottom', 'left']) {
      expect(root.get(`--safe-${side}`)).toBe(`env(safe-area-inset-${side}, 0px)`);
    }
    for (const [path, raw] of Object.entries(files)) {
      if (path === TOKENS) continue;
      expect(stripComments(raw), path).not.toMatch(/env\(/);
    }
  });

  it('#127 9.9: 主のボタンの面（藍のグラデーションの両端）と白い文字が両テーマで 4.5:1 以上', () => {
    for (const [theme, d] of THEMES) {
      for (const end of ['--primary-from', '--primary-to']) {
        const fg = d.get('--on-primary') ?? '';
        const bg = d.get(end) ?? '';
        expect(
          contrast(fg, bg),
          `${theme} --on-primary(${fg}) / ${end}(${bg})`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('AC-6: 角丸のトークンは 18 / 14 / 10px・シートの 28px（丸は 999px。9.9・#127）。部品の CSS の角丸は var(--radius-*) か 0 だけ（px の直書き 0 件）', () => {
    const root = decls(tokenBlocks.find((b) => b.selector === ':root')?.body ?? '');
    expect(root.get('--radius-lg')).toBe('18px');
    expect(root.get('--radius-md')).toBe('14px');
    expect(root.get('--radius-sm')).toBe('10px');
    expect(root.get('--radius-sheet')).toBe('28px');
    expect(root.get('--radius-pill')).toBe('999px');
    const bad: string[] = [];
    let seen = 0;
    for (const [path, raw] of Object.entries(files)) {
      if (path === TOKENS) continue;
      for (const b of blocks(stripComments(raw))) {
        for (const [name, value] of decls(b.body)) {
          if (!/^border(-[a-z]+)*-radius$/.test(name)) continue;
          seen++;
          const parts = value.replace(/var\(--radius-[a-z]+\)/g, 'TOKEN').split(/[\s/]+/);
          if (!parts.every((x) => x === 'TOKEN' || x === '0')) {
            bad.push(`${path} ${b.selector} { ${name}: ${value} }`);
          }
        }
      }
    }
    expect(seen).toBeGreaterThan(10);
    expect(bad).toEqual([]);
  });

  it('プレミアムの推移の CSS は文字・線・面のトークンだけ。売りだけが破線（Issue #464 AC-4・C142）', () => {
    const css = blocks(stripComments(files['../../ui/src/styles/premium.css'] ?? ''));
    const allowed = /^(var\(--(ink|ink-2|ink-3|line|line-2|s1)\)|none)$/;
    const colors = css.flatMap((b) =>
      [...decls(b.body)].filter(([k]) => ['color', 'fill', 'stroke', 'background'].includes(k)),
    );
    expect(colors.length).toBeGreaterThan(5);
    expect(colors.filter(([, v]) => !allowed.test(v))).toEqual([]);
    const dashed = css.filter((b) => decls(b.body).has('stroke-dasharray'));
    expect(dashed.map((b) => b.selector.trim())).toEqual(['.prem__line--sell']);
    // 作っている間とできた後で高さが同じ: 含み損益とプレミアムの間は、当時のチャートのカードの間と同じ
    const bars = blocks(stripComments(files['../../ui/src/styles/bars.css'] ?? ''));
    const gap = (sel: string) =>
      bars.filter((b) => b.selector.trim() === sel).map((b) => decls(b.body).get('gap'));
    expect(gap('.pnl__stack')).toEqual(['var(--sp-2)']);
    expect(gap('.bars__card')[0]).toBe('var(--sp-2)');
  });

  it('物差しの CSS は文字・線のトークンと、崩れ・極悪の段の塗りだけ（新しい色を足さない。Issue #34 AC-5・#231 C66）', () => {
    const allowed = /^(var\(--(ink|ink-2|ink-3|line|line-2)\)|currentColor|none|transparent)$/;
    let seen = 0;
    let tiered = 0;
    const bad: string[] = [];
    for (const b of blocks(stripComments(files[COMPONENTS] ?? ''))) {
      if (!/\.ruler|\.taps/.test(b.selector)) continue;
      for (const [name, value] of decls(b.body)) {
        if (
          !['color', 'fill', 'stroke', 'background', 'background-color', 'border-color'].includes(
            name,
          )
        ) {
          continue;
        }
        seen++;
        // 段の色は崩れの区間・矢印の線だけで、その段のクラスの下・その段の塗り（solid）に限る（計画どおり・中立は持たない）
        const tier = value.match(/^var\(--tier-([a-z]+)-([a-z]+)\)$/);
        if (tier) {
          const sels = b.selector.split(',').map((x) => x.trim());
          const ok =
            name === 'stroke' &&
            (tier[1] === 'break' || tier[1] === 'worst') &&
            tier[2] === 'solid' &&
            sels.every(
              (x) => x.startsWith(`.ruler--${tier[1]} `) && /\.ruler__(breach|arrow)$/.test(x),
            );
          if (ok) tiered++;
          else bad.push(`${b.selector} { ${name}: ${value} }`);
          continue;
        }
        if (!allowed.test(value)) bad.push(`${b.selector} { ${name}: ${value} }`);
      }
      // 面の色・四辺の線を持たない（枠に数えない。入れ子は判定の枠 → 部品の 2 段）
      for (const k of ['border', 'background', 'box-shadow']) {
        if (/\.ruler(?![\w-])|\.ruler__track|\.ruler__plot/.test(b.selector)) {
          expect(decls(b.body).has(k), `${b.selector} の ${k}`).toBe(false);
        }
      }
    }
    expect(seen).toBeGreaterThan(5);
    expect(tiered).toBe(2);
    expect(bad).toEqual([]);
  });

  it('振り返りの段の CSS は判定の段・文字・線のトークンだけ。数字は無色（Issue #88 AC-11）', () => {
    const allowed =
      /^(var\(--(ink|ink-2|ink-3|line|line-2|tier-(plan|break|worst|neutral)-(ink|line|solid))\)|currentColor|none|transparent)$/;
    const css = stripComments(files['../../ui/src/styles/review.css'] ?? '');
    expect(css).not.toBe('');
    // 強調・誤りの色・面の色を使わない（判定の段の色と混ぜない。P2）
    expect(
      /--accent|--danger|--s[0-9]|--bg\b|color-mix|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(css),
    ).toBe(false);
    let seen = 0;
    const bad: string[] = [];
    for (const b of blocks(css)) {
      for (const [name, value] of decls(b.body)) {
        if (
          ![
            'color',
            'fill',
            'stroke',
            'background',
            'background-color',
            'border-color',
            'outline-color',
            'accent-color',
          ].includes(name) &&
          !/^border(-(top|bottom|left|right))?$/.test(name)
        ) {
          continue;
        }
        seen++;
        const color = /^border/.test(name) ? (value.match(/var\([^)]*\)/)?.[0] ?? 'none') : value;
        if (!allowed.test(color)) bad.push(`${b.selector} { ${name}: ${value} }`);
      }
      // 数字の部品（.num）に色を付けない（P3）
      if (/\.num(?![\w-])/.test(b.selector)) {
        for (const k of ['color', 'fill', 'background', 'background-color']) {
          expect(decls(b.body).has(k), `${b.selector} の ${k}`).toBe(false);
        }
      }
      // 面の色・四辺の線・影を持たない（カードの中に内枠を作らない。P7）
      for (const k of ['background', 'background-color', 'box-shadow', 'border']) {
        expect(decls(b.body).has(k), `${b.selector} の ${k}`).toBe(false);
      }
    }
    expect(seen).toBeGreaterThan(10);
    expect(bad).toEqual([]);
  });

  it('AI の利用状況のカードの CSS は文字・線のトークンだけ（判定の段の色を使わない。Issue #62 AC-7）', () => {
    const allowed = /^(var\(--(ink|ink-2|ink-3|line|line-2)\)|currentColor|none|transparent)$/;
    const css = files['../../ui/src/styles/ai-usage.css'] ?? '';
    expect(css).not.toBe('');
    expect(/--tier-|--accent|--danger/.test(stripComments(css))).toBe(false);
    let seen = 0;
    const bad: string[] = [];
    for (const b of blocks(stripComments(css))) {
      for (const [name, value] of decls(b.body)) {
        if (
          !['color', 'fill', 'stroke', 'background', 'background-color', 'border-color'].includes(
            name,
          )
        ) {
          continue;
        }
        seen++;
        if (!allowed.test(value)) bad.push(`${b.selector} { ${name}: ${value} }`);
      }
    }
    expect(seen).toBeGreaterThan(5);
    expect(bad).toEqual([]);
  });

  it('直近の流れの CSS は判定の段・文字・線のトークンだけ。点の段のクラスは同じ段のトークン（Issue #35 AC-7）', () => {
    const allowed =
      /^(var\(--(ink|ink-2|ink-3|line|line-2|tier-(plan|break|worst|neutral)-(ink|tint|line))\)|currentColor|none|transparent)$/;
    const css = stripComments(files['../../ui/src/styles/streak.css'] ?? '');
    expect(css).not.toBe('');
    expect(
      /--accent|--danger|--s[0-9]|--bg\b|color-mix|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(css),
    ).toBe(false);
    let seen = 0;
    const bad: string[] = [];
    for (const b of blocks(css)) {
      // 段のクラス（streak__dot--plan など）は自分の段のトークンだけ
      const tier = /--(plan|break|worst|neutral)\b/.exec(b.selector)?.[1];
      for (const [name, value] of decls(b.body)) {
        if (
          !['color', 'fill', 'stroke', 'background', 'background-color', 'border-color'].includes(
            name,
          ) &&
          !/^border(-(top|bottom|left|right))?$/.test(name)
        ) {
          continue;
        }
        seen++;
        const color = /^border/.test(name)
          ? (value.match(/var\([^)]*\)/)?.[0] ?? 'transparent')
          : value;
        if (!allowed.test(color)) bad.push(`${b.selector} { ${name}: ${value} }`);
        if (tier && /--tier-/.test(color) && !color.includes(`--tier-${tier}-`)) {
          bad.push(`${b.selector} { ${name}: ${value} }`);
        }
      }
    }
    expect(seen).toBeGreaterThan(10);
    expect(bad).toEqual([]);
  });

  it('CSS は外のものを読まない（url() は数字の書体の @font-face の 1 か所だけ・@import は書かない。#237 AC-3）', () => {
    const urls: string[] = [];
    const faces: { path: string; body: string }[] = [];
    for (const [path, raw] of Object.entries(files)) {
      const css = stripComments(raw);
      expect(/@import\b/.test(css), `${path} に @import`).toBe(false);
      for (const m of css.matchAll(/\burl\(([^)]*)\)/g))
        urls.push(`${path.split('/').pop()} ${m[1]}`);
      for (const b of blocks(css))
        if (b.selector === '@font-face') faces.push({ path, body: b.body });
    }
    expect(urls).toEqual(['base.css "../assets/fonts/inter-num.woff2"']);
    expect(faces).toHaveLength(1);
    const d = decls(faces[0]?.body ?? '');
    expect(d.get('font-family')).toBe('"Inter Num"');
    expect(d.get('font-display')).toBe('swap');
    expect(d.get('font-weight')).toBe('400 700');
    expect(d.get('src')).toBe('url("../assets/fonts/inter-num.woff2") format("woff2")');
  });
});

/**
 * #229 AC-2: 役割のトークンの値（原色まで解いた値）は、2 層にする前（2026-11-25 の main の tokens.css）から 1 つも変えない。
 * 判定の段の `-bg` は `-tint` の名前で比べる。`-solid` は #229 で足したので表の外。表は変更前の tokens.css から機械的に写した。
 * 値を意図して替える Issue は、この表を同じ PR で直す（黙って値が変わらないための表）
 */
const ROLE_VALUES_BEFORE_229: Record<'dark' | 'light', Record<string, string>> = {
  dark: {
    '--bg': '#0a0c10',
    '--s1': '#11141a',
    '--s2': '#171b23',
    '--s3': '#1e232d',
    '--line': '#222834',
    '--line-2': '#323a48',
    '--field-line': '#646f82',
    '--ink': '#eef1f6',
    '--ink-2': '#a8b0bf',
    '--ink-3': '#8d96a7',
    '--accent': '#9aa8ff',
    '--on-accent': '#0a0c10',
    '--focus': '#b8c2ff',
    '--glow': '#6f7dff1f',
    '--glow-2': '#2ec5a00f',
    '--tier-plan-ink': '#6ee7b7',
    '--tier-plan-tint': '#0e2a21',
    '--tier-plan-line': '#1e5a46',
    '--tier-break-ink': '#f7c063',
    '--tier-break-tint': '#2e2310',
    '--tier-break-line': '#6a4d16',
    '--tier-worst-ink': '#ff8fa0',
    '--tier-worst-tint': '#3a121b',
    '--tier-worst-line': '#7a2536',
    '--tier-neutral-ink': '#b3bac7',
    '--tier-neutral-tint': '#232833',
    '--tier-neutral-line': '#3a4252',
    '--danger': '#ff8f8f',
    '--warn-ink': '#f7c063',
    '--warn-bg': '#2e2310',
    '--warn-line': '#6a4d16',
    '--gsi-bg': '#131314',
    '--gsi-line': '#8e918f',
    '--gsi-ink': '#e3e3e3',
    '--mark-from': '#6573f2',
    '--mark-to': '#3d4fd6',
    '--mark-ink': '#ffffff',
    '--mark-edge': '#ffffff2e',
    '--mark-glow': '#6573f224',
    '--shadow-1': '0 1px 0 #ffffff08 inset, 0 1px 2px #00000066',
    '--shadow-2': '0 1px 0 #ffffff0a inset, 0 12px 32px #00000080',
    '--scrim': '#0a0c10cc',
    '--primary-from': '#4f5ee8',
    '--primary-to': '#3d4fd6',
    '--on-primary': '#ffffff',
    '--shadow-card': 'none',
    '--statusbar-bg': '#0a0c1000',
    '--viewer-bg': '#000000',
    '--viewer-ink': '#ffffff',
  },
  light: {
    '--bg': '#f3f4f7',
    '--s1': '#ffffff',
    '--s2': '#f8f9fb',
    '--s3': '#eceef2',
    '--line': '#e2e5eb',
    '--line-2': '#cbd0d9',
    '--field-line': '#7d8696',
    '--ink': '#0f1218',
    '--ink-2': '#485062',
    '--ink-3': '#5c6576',
    '--accent': '#3d4fd6',
    '--on-accent': '#ffffff',
    '--focus': '#3d4fd6',
    '--glow': '#3d4fd614',
    '--glow-2': '#0f9e7a0d',
    '--tier-plan-ink': '#09694a',
    '--tier-plan-tint': '#e0f5ec',
    '--tier-plan-line': '#9fd9c1',
    '--tier-break-ink': '#855400',
    '--tier-break-tint': '#fcefd6',
    '--tier-break-line': '#ecc77f',
    '--tier-worst-ink': '#b01c3b',
    '--tier-worst-tint': '#fde6ea',
    '--tier-worst-line': '#f0a8b6',
    '--tier-neutral-ink': '#4a5263',
    '--tier-neutral-tint': '#e9ebf0',
    '--tier-neutral-line': '#cbd0d9',
    '--danger': '#b4232f',
    '--warn-ink': '#855400',
    '--warn-bg': '#fcefd6',
    '--warn-line': '#ecc77f',
    '--gsi-bg': '#ffffff',
    '--gsi-line': '#747775',
    '--gsi-ink': '#1f1f1f',
    '--mark-from': '#6573f2',
    '--mark-to': '#3d4fd6',
    '--mark-ink': '#ffffff',
    '--mark-edge': '#ffffff00',
    '--mark-glow': '#3d4fd61a',
    '--shadow-1': '0 1px 2px #0f12180f, 0 1px 1px #0f12180a',
    '--shadow-2': '0 2px 4px #0f12180d, 0 16px 40px #0f121814',
    '--scrim': '#0f121866',
    '--primary-from': '#4f5ee8',
    '--primary-to': '#3d4fd6',
    '--on-primary': '#ffffff',
    '--shadow-card': '0 1px 3px #0f121814',
    '--statusbar-bg': '#11141a',
    '--viewer-bg': '#000000',
    '--viewer-ink': '#ffffff',
  },
};

/** 判定の段の図の塗りの選択子（#229 AC-4。帯・面は solid で塗る） */
const SOLID_FILLS: readonly (readonly [string, string, string])[] = [
  ['review.css', '.review__seg--plan', 'var(--tier-plan-solid)'],
  ['review.css', '.review__seg--break', 'var(--tier-break-solid)'],
  ['review.css', '.review__seg--worst', 'var(--tier-worst-solid)'],
  ['review.css', '.review__seg--neutral', 'var(--tier-neutral-solid)'],
  ['review.css', '.curve__gap', 'var(--tier-break-solid)'],
  ['home.css', '.minicurve__gap', 'var(--tier-break-solid)'],
];

describe('指標の線の色（#446・ADR-0039）', () => {
  const lin = (hex: string) =>
    [1, 3, 5].map((i) => {
      const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
  /** 1 型・2 型の色覚の見え方（Machado 2009。強さ 1） */
  const CVD = {
    protan: [
      0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998,
    ],
    deutan: [
      0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881,
    ],
  } as const;
  const lab = ([r, g, b]: readonly [number, number, number]) => {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ] as const;
  };
  /** 色の差（OKLab × 100） */
  const diff = (a: string, b: string, see?: keyof typeof CVD) => {
    const [x, y] = [a, b].map((h) => {
      const v = lin(h);
      if (!see) return lab(v);
      const m = CVD[see];
      const at = (i: number) => {
        const [r = 0, g = 0, b = 0] = m.slice(i, i + 3);
        return Math.min(1, Math.max(0, r * v[0] + g * v[1] + b * v[2]));
      };
      return lab([at(0), at(3), at(6)]);
    }) as unknown as [readonly number[], readonly number[]];
    return 100 * Math.hypot(...x.map((v, i) => v - (y[i] as number)));
  };
  const D = DEFAULT_CHART_SETTINGS.colors;

  it('AC-9: どの色も面に 3:1 以上・判定の段の文字と塗りの色から 10 以上離れる', () => {
    const bad: string[] = [];
    for (const [theme, d] of THEMES)
      for (const c of IND_COLORS) {
        const v = d.get(`--ind-${c}`) ?? '';
        const r = contrast(v, d.get('--s1') ?? '');
        if (!(r >= 3)) bad.push(`${theme} ${c} = ${r.toFixed(2)}:1`);
        for (const t of ['plan', 'break', 'worst'])
          for (const part of ['ink', 'solid']) {
            const e = diff(v, d.get(`--tier-${t}-${part}`) ?? '');
            if (!(e >= 10)) bad.push(`${theme} ${c} / ${t}-${part} = ${e.toFixed(1)}`);
          }
      }
    expect(bad).toEqual([]);
  });

  it('どの色も LC の線の色（--accent）から 10 以上離れる（同じ図に並ぶ）', () => {
    const bad: string[] = [];
    for (const [theme, d] of THEMES)
      for (const c of IND_COLORS) {
        const e = diff(d.get(`--ind-${c}`) ?? '', d.get('--accent') ?? '');
        if (!(e >= 10)) bad.push(`${theme} ${c} = ${e.toFixed(1)}`);
      }
    expect(bad).toEqual([]);
  });

  it('AC-9: 初めの色は、同じ所に並ぶどの 2 本も、色覚の違いでも 8 以上離れる', () => {
    const together = [
      [D.ema1, D.ema2, D.ema3],
      [D.stochK, D.stochD],
      [D.macd, D.macdSignal],
      // 一目均衡表（#477）。色覚の違いでも 8 以上離れる組は 3 色までなので、線の形が同じか近い組だけ（ほかの組は形で分かれる:
      // 基準線 = 太い実線、転換線 = 実線、先行 1 = 細い実線と雲、先行 2・遅行 = 細い破線）
      [D.ichiTenkan, D.ichiKijun],
      [D.ichiTenkan, D.ichiSpanA],
      [D.ichiSpanB, D.ichiLagging],
      [D.ichiSpanA, D.ichiSpanB],
    ];
    const bad: string[] = [];
    for (const [theme, d] of THEMES)
      for (const set of together)
        set.forEach((a, i) => {
          for (const b of set.slice(i + 1))
            for (const see of [undefined, 'protan', 'deutan'] as const) {
              const e = diff(d.get(`--ind-${a}`) ?? '', d.get(`--ind-${b}`) ?? '', see);
              if (!(e >= 8)) bad.push(`${theme} ${a} / ${b} ${see ?? ''} = ${e.toFixed(1)}`);
            }
        });
    // 移動平均も一緒に出したときの転換線・基準線（一般の色覚で）
    for (const [theme, d] of THEMES)
      for (const a of [D.ichiTenkan, D.ichiKijun])
        for (const b of [D.ema1, D.ema2, D.ema3]) {
          const e = diff(d.get(`--ind-${a}`) ?? '', d.get(`--ind-${b}`) ?? '');
          if (!(e >= 8)) bad.push(`${theme} 移動平均 ${a} / ${b} = ${e.toFixed(1)}`);
        }
    expect(bad).toEqual([]);
  });

  it('指標の色は指標の線のクラスだけが使う', () => {
    const bad: string[] = [];
    for (const [path, raw] of Object.entries(files)) {
      if (path === TOKENS) continue;
      for (const b of blocks(stripComments(raw)))
        if (/--ind-/.test(b.body) && !/^\.ind--[a-z]+$/.test(b.selector))
          bad.push(`${path}: ${b.selector}`);
    }
    expect(bad).toEqual([]);
  });
});

describe('トークンの 2 層と判定の段の 4 つの役割（#229・設計書 C61）', () => {
  it('AC-2: 役割の値は 2 層にする前と同じ（両テーマ・全部の役割。-solid だけ新しい）', () => {
    for (const [theme, d] of THEMES) {
      const before = ROLE_VALUES_BEFORE_229[theme];
      const now = Object.fromEntries(
        [...d].filter(([k]) => k.startsWith('--') && !/^--(tier-[a-z]+-solid|ind-[a-z]+)$/.test(k)),
      );
      expect(now, theme).toEqual(before);
    }
  });

  it('AC-3: 判定の 4 段は ink・tint・line・solid を両テーマで持ち、solid は 4 段で違い、カードとシートの面に 3:1 以上', () => {
    const low: string[] = [];
    for (const [theme, d] of THEMES) {
      for (const t of TIERS) {
        for (const part of ['ink', 'tint', 'line', 'solid']) {
          expect(isHex6(d.get(`--tier-${t}-${part}`) ?? ''), `${theme} --tier-${t}-${part}`).toBe(
            true,
          );
        }
        for (const s of ['--s1', '--s2']) {
          const fg = d.get(`--tier-${t}-solid`) ?? '';
          const bg = d.get(s) ?? '';
          const r = contrast(fg, bg);
          if (!(r >= 3))
            low.push(`${theme} --tier-${t}-solid(${fg}) / ${s}(${bg}) = ${r.toFixed(2)}`);
        }
      }
    }
    expect(low).toEqual([]);
  });

  it('AC-4: 塗り（fill・background）に段の ink を使わない。段の -bg の名前は残っていない。図の塗りは solid', () => {
    const bad: string[] = [];
    for (const [path, raw] of Object.entries(files)) {
      const css = stripComments(raw);
      if (/--tier-[a-z]+-bg\b/.test(css)) bad.push(`${path}: --tier-*-bg`);
      for (const b of blocks(css)) {
        for (const [name, value] of decls(b.body)) {
          if (!['fill', 'background', 'background-color'].includes(name)) continue;
          if (/var\(--tier-[a-z]+-ink\)/.test(value))
            bad.push(`${path} ${b.selector} { ${name}: ${value} }`);
        }
      }
    }
    expect(bad).toEqual([]);
    for (const [file, sel, want] of SOLID_FILLS) {
      const css = stripComments(files[`../../ui/src/styles/${file}`] ?? '');
      const b = blocks(css).find((x) => x.selector === sel);
      expect(b, `${file} ${sel}`).toBeDefined();
      expect(decls(b?.body ?? '').get('fill'), `${file} ${sel}`).toBe(want);
    }
  });

  it('AC-5: ホームと直近の流れは段の色を印・記号・図にだけ使い、カードや入れ物の面に敷かない。振り返りの集計の面にも tint を敷かない', () => {
    const home = stripComments(files['../../ui/src/styles/home.css'] ?? '');
    const streak = stripComments(files['../../ui/src/styles/streak.css'] ?? '');
    expect(home).not.toBe('');
    expect(streak).not.toBe('');
    // ホーム: 行の印・小さな曲線だけ（tint は行の印の地だけ）
    expect(
      tierRuleViolations(home, /^\.(homerow__mark|minicurve__)/, /^\.homerow__mark--/),
    ).toEqual([]);
    // 直近の流れ: 点（地は tint）と見出しの記号だけ
    expect(
      tierRuleViolations(
        streak,
        /^\.streak__(dot--|headline--[a-z]+ \.streak__headmark)/,
        /^\.streak__dot--/,
      ),
    ).toEqual([]);
    expect(blocks(home).filter((b) => /--tier-/.test(b.body)).length).toBeGreaterThan(3);
    expect(blocks(streak).filter((b) => /--tier-/.test(b.body)).length).toBeGreaterThan(3);
    for (const f of ['review.css', 'review-tab.css']) {
      const css = stripComments(files[`../../ui/src/styles/${f}`] ?? '');
      expect(css, f).not.toBe('');
      expect(/--tier-[a-z]+-tint/.test(css), `${f} に tint`).toBe(false);
    }
  });
});

describe('#415 当時の足の足（設計書 C123）', () => {
  const barsCss = stripComments(files['../../ui/src/styles/bars.css'] ?? '');
  /** 足（体・髭）を描く規則 */
  const barRules = blocks(barsCss).filter((b) =>
    /\.bars__(bar|body|wick)(?![\w-])|\.bars__bar--/.test(b.selector),
  );

  it('AC-2 足の色は文字の色の役割（--ink・--ink-3）と面（--s1）だけ。判定の段・アクセント・原色・色の値を使わない', () => {
    expect(barRules.length).toBeGreaterThanOrEqual(4);
    const bad: string[] = [];
    for (const b of barRules) {
      for (const [name, value] of decls(b.body)) {
        if (name !== 'fill' && name !== 'stroke') continue;
        if (!['var(--ink)', 'var(--ink-3)', 'var(--s1)'].includes(value))
          bad.push(`${b.selector} ${name}: ${value}`);
      }
      if (/--tier-|--accent|--c-/.test(b.body)) bad.push(`${b.selector}: ${b.body.trim()}`);
      expect(colorHits(`${b.selector}{${b.body}}`), b.selector).toEqual([]);
    }
    expect(bad).toEqual([]);
  });

  it('AC-1 陽線は中抜き（体の塗り = 面）・縁と髭は本文の文字の色、陰線は塗り・縁・髭が 3 番目の文字の色', () => {
    const rule = (sel: string) =>
      decls(barRules.find((b) => b.selector.replace(/\s+/g, ' ') === sel)?.body ?? '');
    expect(rule('.bars__bar--up .bars__body').get('fill')).toBe('var(--s1)');
    expect(rule('.bars__bar--up .bars__body').get('stroke')).toBe('var(--ink)');
    expect(rule('.bars__bar--up .bars__wick').get('stroke')).toBe('var(--ink)');
    expect(rule('.bars__bar--down .bars__body').get('fill')).toBe('var(--ink-3)');
    expect(rule('.bars__bar--down .bars__body').get('stroke')).toBe('var(--ink-3)');
    expect(rule('.bars__bar--down .bars__wick').get('stroke')).toBe('var(--ink-3)');
  });

  it('AC-3 両テーマで 陽線の縁 / 面・陰線の塗り / 面 ≥ 3:1、陽線の縁 / 陰線の塗り ≥ 2:1', () => {
    const low: string[] = [];
    for (const [theme, d] of THEMES) {
      const ink = d.get('--ink') ?? '';
      const ink3 = d.get('--ink-3') ?? '';
      const s1 = d.get('--s1') ?? '';
      for (const c of [ink, ink3, s1]) expect(isHex6(c), `${theme} ${c}`).toBe(true);
      const pairs = [
        ['--ink / --s1', contrast(ink, s1), 3],
        ['--ink-3 / --s1', contrast(ink3, s1), 3],
        ['--ink / --ink-3', contrast(ink, ink3), 2],
      ] as const;
      for (const [what, r, min] of pairs)
        if (!(r >= min)) low.push(`${theme} ${what} = ${r.toFixed(2)}`);
    }
    expect(low).toEqual([]);
  });

  it('#415 R5 AC-12 物差しの帯: 計画の帯は無彩色・越えた帯は本文の色、段の塗りは越えた帯の段の選択子だけ（その段の solid）', () => {
    const bandRules = blocks(barsCss).filter((b) => /\.bars__band/.test(b.selector));
    const hasRule = (sel: string) =>
      bandRules.some((b) => b.selector.split(',').some((x) => x.trim() === sel));
    const rule = (sel: string) =>
      decls(bandRules.find((b) => b.selector.replace(/\s+/g, ' ') === sel)?.body ?? '');
    expect(rule('.bars__band--plan').get('fill')).toBe('var(--line-2)');
    expect(rule('.bars__band--over').get('fill')).toBe('var(--ink)');
    expect(rule('.bars__band--over.bars__band--break').get('fill')).toBe('var(--tier-break-solid)');
    expect(rule('.bars__band--over.bars__band--worst').get('fill')).toBe('var(--tier-worst-solid)');
    const shared = bandRules.find((b) =>
      b.selector.split(',').some((x) => x.trim() === '.bars__band'),
    );
    expect(decls(shared?.body ?? '').get('pointer-events')).toBe('none');
    for (const sel of ['.bars__bandedge', '.bars__bandtag', '.bars__bandmark'])
      expect(hasRule(sel), sel).toBe(true);
    // 札は文字の色だけ（段の色を文字に使わない）
    expect(rule('.bars__bandtag--plan').get('fill')).toBe('var(--ink-3)');
    expect(rule('.bars__bandtag--over').get('fill')).toBe('var(--ink-2)');
    expect(rule('.bars__bandtag').get('font-size')).toBe('var(--fs-xs)');
    // bars.css で段のトークンを使うのは越えた帯・その辺・越えた足の印の段の選択子だけ（足・札・保有の面には使わない）
    const tierSel = /^\.bars__(band|bandedge|bandmark)--over\.bars__\1--(break|worst)$/;
    expect(tierRuleViolations(barsCss, tierSel)).toEqual([]);
    for (const b of blocks(barsCss)) {
      const t = /\.bars__(?:band|bandedge|bandmark)--(break|worst)\b/.exec(b.selector)?.[1];
      for (const m of b.body.matchAll(/--tier-([a-z]+)-([a-z]+)/g)) {
        expect(m[1], b.selector).toBe(t);
        expect(m[2], b.selector).toBe('solid');
      }
    }
    for (const b of bandRules)
      expect(colorHits(`${b.selector}{${b.body}}`), b.selector).toEqual([]);
  });

  it('図の中の読み出しが避ける価格の帯の幅 --bars-axis は AXIS_W と同じ', () => {
    const bars = blocks(barsCss).find((b) => b.selector === '.bars');
    expect(decls(bars?.body ?? '').get('--bars-axis')).toBe(`${AXIS_W}px`);
  });

  it('指標の段の高さは barsLayout と同じ式（#446。足を描く高さが指標の有無で変わらない）', () => {
    const of = (sel: string, name: string) =>
      decls(blocks(barsCss).find((b) => b.selector === sel)?.body ?? '').get(name) ?? '';
    expect(of('.bars--legend', '--bars-legend')).toBe(`${LEGEND_H}px`);
    for (const n of [2, 3])
      expect(of(`.bars--legend${n}`, '--bars-legend')).toBe(`${n * LEGEND_H}px`);
    expect(of('.bars', '--bars-under')).toContain(`${PLOT_TOP + TIME_BAND}px`);
    expect(of('.bars', '--bars-under')).toContain(`${PANE_MIN}px`);
    // 段が 4 つ以上（含み損益 + 指標 3 つ。#445）は、合わせて足を描く高さと同じ
    expect(of('.bars', '--bars-under')).toContain('max(3, var(--bars-panes))');
    for (let n = 1; n <= 4; n++) expect(of(`.bars--panes${n}`, '--bars-panes')).toBe(String(n));
  });
});
