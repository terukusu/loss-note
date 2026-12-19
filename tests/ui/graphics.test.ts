// ナビのアイコン・空の状態の絵・記録する画面のタップの絵（Issue #351・設計書 C101）。AC の番号は Issue の本文
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EMPTY_ART_BOX, EmptyArt, type EmptyArtName } from '../../ui/src/components/EmptyArt';
import { EmptyState } from '../../ui/src/components/EmptyState';
import { Icon } from '../../ui/src/components/Icon';
import { Segment } from '../../ui/src/components/Segment';
import { MOVE_OPTIONS, TIMEFRAME_OPTIONS } from '../../ui/src/components/TradeFields';
import { lcMovePicto, timeframePicto } from '../../ui/src/lib/pictogram';
import { TAB_ITEMS } from '../../ui/src/lib/routes';

/** 開発時の JSX 変換が付ける __self（= this）・__source は循環するので外す */
const json = (v: unknown) =>
  JSON.stringify(v, (k, x) => (k === '__self' || k === '__source' ? undefined : x));

/** CSS の規則（注釈を外す）。選択子の文字で絞る */
function cssBlocks(file: string, pick: RegExp) {
  const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => ({ sel: (m[1] ?? '').trim(), body: m[2] ?? '' }))
    .filter((b) => pick.test(b.sel));
}

/** 色の宣言がトークン（文字・線・面・アクセント）と currentColor だけか。外れた宣言を返す */
function badColors(blocks: readonly { sel: string; body: string }[]): string[] {
  const bad: string[] = [];
  for (const b of blocks) {
    for (const m of b.body.matchAll(
      /(?:^|;)\s*(color|fill|stroke|background|border-color)\s*:\s*([^;]+)/g,
    )) {
      const value = (m[2] ?? '').trim();
      if (
        !/^(var\(--(ink|ink-2|ink-3|line|line-2|s1|s2|s3|accent)\)|currentColor|none|transparent)$/.test(
          value,
        )
      )
        bad.push(`${b.sel} { ${m[1]}: ${value} }`);
    }
  }
  return bad;
}

describe('行き先のタブのアイコン（AC-1・R1）', () => {
  const names = TAB_ITEMS.map((t) => t.icon);

  it('4 つのタブは互いに違う形で、どれも開いているタブで塗る面（icon__solid）かつまみ（icon__dot）を持つ', () => {
    expect(names).toEqual(['home', 'trades', 'review', 'settings']);
    const trees = names.map((n) => json(Icon({ name: n })));
    expect(new Set(trees).size).toBe(4);
    for (const t of trees) {
      expect(t).toContain('"aria-hidden":"true"');
      expect(t).toMatch(/icon__(solid|dot)/);
      // 塗りは CSS だけが決める（線だけの形 = svg の fill="none" を継ぐ。要素に塗りの属性を書かない）
      expect(t).not.toMatch(/"fill":"(?!none)/);
    }
    // 面の要素は線を持たない（線は別の要素。塗ったときに線が二重にならない）
    for (const n of ['home', 'trades', 'review'] as const) {
      expect(json(Icon({ name: n }))).toMatch(/"class":"icon__solid","stroke":"none"/);
    }
  });

  it('開いているタブ（aria-current="page"）だけ面を塗る規則が 1 つ。置き場（レール・サイドバー）で塗りを替えない', () => {
    const blocks = cssBlocks('ui/src/styles/layout.css', /icon__(solid|dot)/);
    const solid = blocks.filter((b) => b.sel.includes('icon__solid'));
    const dot = blocks.filter((b) => b.sel.includes('icon__dot'));
    expect(solid).toHaveLength(1);
    expect(dot).toHaveLength(1);
    expect(solid[0]?.sel).toContain('.appnav__link[aria-current="page"] .icon__solid');
    expect(solid[0]?.body).toMatch(/fill:\s*currentColor/);
    expect(solid[0]?.body).toMatch(/fill-opacity:\s*0\.24/);
    expect(dot[0]?.sel).toContain('.appnav__link[aria-current="page"] .icon__dot');
    // 置き場の規則（data-nav）で塗りに触れない
    expect(blocks.some((b) => b.sel.includes('data-nav'))).toBe(false);
  });
});

describe('空の状態の絵（AC-2・R4）', () => {
  const arts: readonly EmptyArtName[] = [
    'firstRecord',
    'noTrades',
    'noReview',
    'notFound',
    'imported',
  ];

  it('5 つの場面（取り込みの保存の後 #364 を含む）は互いに違う形で、絵は aria-hidden の SVG・文字を持たない', () => {
    const trees = arts.map((a) => json(EmptyArt({ name: a })));
    expect(new Set(trees.map((t) => t.replace(/"data-art":"[^"]*"/, ''))).size).toBe(5);
    for (const t of trees) {
      expect(t).toContain('"aria-hidden":"true"');
      expect(t).toContain('"focusable":"false"');
      expect(t).not.toMatch(/"type":"(text|title)"/);
    }
  });

  it('箱は 96 × 56（今までのアイコンの枠と同じ高さ）で、CSS の大きさと同じ', () => {
    expect(EMPTY_ART_BOX).toEqual({ width: 96, height: 56 });
    const eart = cssBlocks('ui/src/styles/components.css', /^\.eart$/)[0]?.body ?? '';
    expect(eart).toMatch(/width:\s*96px/);
    expect(eart).toMatch(/height:\s*56px/);
  });

  it('空の状態の部品は場面の絵・見出し・説明を描く（文言は渡したまま。KEEP-4）', () => {
    const t = json(
      EmptyState({ art: 'noTrades', title: 'まだ取引がありません', description: '説明' }),
    );
    expect(t).toContain('"class":"empty__art"');
    expect(t).toContain('まだ取引がありません');
    expect(t).toContain('説明');
  });
});

describe('記録する画面のタップの絵（AC-4・R5）', () => {
  it('LC を動かしたか・時間足を変えたかの選択肢の絵は、取引の詳細の答えの札と同じ選び方', () => {
    // 対応は文字で固定する（例の表 #7・#8。詳細の札の表 = pictogram.test.ts の例の表 #8〜#17 と同じ。#351 のレビュー N1）
    const want = [
      ['none', 'lcKeep'],
      ['tightened', 'lcTighten'],
      ['widened', 'lcWiden'],
      ['cancelled', 'lcCancel'],
    ];
    expect(MOVE_OPTIONS.map((o) => [o.value, o.icon])).toEqual(want);
    expect(want.map(([k]) => [k, lcMovePicto(k as 'none')])).toEqual(want);
    const tf = [
      ['none', 'そのまま', 'tfKeep'],
      ['longer', '長い足へ', 'tfLonger'],
      ['shorter', '短い足へ', 'tfShorter'],
    ];
    expect(TIMEFRAME_OPTIONS.map((o) => [o.value, o.label, o.icon])).toEqual(tf);
    expect(tf.map(([k, l]) => [k, l, timeframePicto(k as 'none')])).toEqual(tf);
  });

  it('積む形（stack）は絵を文字の上の段に置くクラスを付け、選んだ項目のチェックは残す（KEEP-2）', () => {
    const t = json(
      Segment({
        label: '時間足を変えたか',
        options: TIMEFRAME_OPTIONS,
        value: 'longer',
        onChange: () => {},
        stack: true,
      }),
    );
    expect(t).toContain('seg seg--stack');
    expect(t.match(/seg__picto/g)).toHaveLength(3);
    expect(t.match(/seg__label/g)).toHaveLength(3);
    expect(t).toContain('seg__check');
    // 積まない形（ほかのセグメント）は今のまま
    const plain = json(
      Segment({
        label: 'テーマ',
        options: [{ value: 'a', label: 'A', icon: 'moon' }],
        value: 'a',
        onChange: () => {},
      }),
    );
    expect(plain).not.toMatch(/seg--stack|seg__picto|seg__label/);
  });
});

describe('タップの絵の大きさ（R5・#351 のレビュー S1）', () => {
  it('絵の大きさは文字の大きさから決め、1em が 18px 以上（文字の拡大）なら 0 = 項目を高くしない', () => {
    const b = cssBlocks('ui/src/styles/components.css', /seg__picto\.icon$/).find((x) =>
      x.sel.startsWith('.seg--stack'),
    );
    const size = 'clamp(0px, calc((18px - 1em) * 64), 16px)';
    expect(b?.body).toContain(`width: ${size}`);
    expect(b?.body).toContain(`height: ${size}`);
    // 計算: 14px（等倍）→ 16px、28px（200%）→ 0。絵 16 + 1.5em が 44px（--tap）以下
    const px = (em: number) => Math.min(16, Math.max(0, (18 - em) * 64));
    expect([px(14), px(17.75), px(18), px(28)]).toEqual([16, 16, 0, 0]);
    expect(16 + 1.5 * 17.75).toBeLessThanOrEqual(44);
    // 積む形は行の高さを替えない（文字の拡大で折れた項目がほかの 2〜3 択より詰まらない。レビュー S2）
    const item =
      cssBlocks('ui/src/styles/components.css', /^\.seg--stack \.seg__item$/)[0]?.body ?? '';
    expect(item).not.toMatch(/line-height/);
    expect(item).toMatch(/gap:\s*0;/);
  });
});

describe('絵の CSS（AC-7・R3）', () => {
  it('空の状態の絵とタップの絵の色はトークンと currentColor だけ（判定の段の色・直書きの色なし）', () => {
    const blocks = cssBlocks('ui/src/styles/components.css', /eart|empty__art|seg--stack/);
    expect(blocks.length).toBeGreaterThan(6);
    expect(badColors(blocks)).toEqual([]);
    for (const b of blocks) expect(b.body).not.toMatch(/--tier-/);
  });

  it('行き先のアイコンの塗りは currentColor（タブの文字の色）だけ', () => {
    const blocks = cssBlocks('ui/src/styles/layout.css', /icon__(solid|dot)/);
    expect(badColors(blocks)).toEqual([]);
  });
});
