// 判定のピクトグラムと答えの札の絵（Issue #68・設計書 C97）。例の表 #1〜#17 は Issue の本文。値はすべて架空
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Grade } from '../../core/judge';
import { GradePictoView } from '../../ui/src/components/GradePicto';
import { Icon } from '../../ui/src/components/Icon';
import { Verdict } from '../../ui/src/components/Verdict';
import {
  GRADE_PICTO,
  GRADE_PICTO_SHAPES,
  type GradePictoName,
  gradePictoOf,
} from '../../ui/src/lib/pictogram';
import { summarize } from '../../ui/src/lib/record-form';
import { tapAnswers } from '../../ui/src/lib/trade-view';
import { D1, L1, stored } from './helpers/trade-examples';

/** 開発時の JSX 変換が付ける __self（= this）・__source は循環するので外す */
const json = (v: unknown) =>
  JSON.stringify(v, (k, x) => (k === '__self' || k === '__source' ? undefined : x));

describe('gradePictoOf（例の表 #1〜#7）', () => {
  it.each([
    ['#1', 'A', 'L', 'stopAtLc', 'plan', false],
    ['#2', 'safeWin', 'L', 'planWin', 'plan', false],
    ['#3', 'B', 'L', 'pastLc', 'break', false],
    ['#4', 'riskyWin', 'L', 'dipWin', 'break', false],
    ['#5', 'C', 'L', 'noLc', 'worst', false],
    ['#7', 'A', 'S', 'stopAtLc', 'plan', true],
  ] as const)('%s: %s・%s → %s（%s の段・反転 %s）', (_id, grade, side, name, tier, flip) => {
    expect(gradePictoOf(grade, side)).toEqual({ name, tier, flip });
  });

  it('#6: 判定なし・判定が出ていない間は絵を出さない', () => {
    expect(gradePictoOf(null, 'L')).toBeNull();
    expect(gradePictoOf(undefined, 'S')).toBeNull();
  });

  it('AC-1: 5 判定で絵が 1 対 1、線の中身が互いに違う', () => {
    const grades: Grade[] = ['A', 'safeWin', 'B', 'riskyWin', 'C'];
    const names = grades.map((g) => GRADE_PICTO[g]);
    expect(new Set(names).size).toBe(5);
    const bodies = names.map((n) => json(GRADE_PICTO_SHAPES[n]));
    expect(new Set(bodies).size).toBe(5);
  });

  it('AC-2・C59: 危ない勝ち・B・C は崩れの区間を持ち、計画どおりの勝ち・A は持たない', () => {
    const has = (n: GradePictoName) => GRADE_PICTO_SHAPES[n].breach !== undefined;
    expect(has('dipWin')).toBe(true);
    expect(has('pastLc')).toBe(true);
    expect(has('noLc')).toBe(true);
    expect(has('planWin')).toBe(false);
    expect(has('stopAtLc')).toBe(false);
    // 危ない勝ちは計画どおりの勝ちと違う形（LC を越えて戻る）
    expect(json(GRADE_PICTO_SHAPES.dipWin)).not.toBe(json(GRADE_PICTO_SHAPES.planWin));
    // C は LC の線を持たない（LC を決めずに入った）、ほかは持つ
    expect(GRADE_PICTO_SHAPES.noLc.lc).toBeUndefined();
    for (const n of ['stopAtLc', 'planWin', 'pastLc', 'dipWin'] as const) {
      expect(GRADE_PICTO_SHAPES[n].lc).toBeDefined();
    }
  });

  it('線はすべて箱（48 × 32）の中', () => {
    for (const s of Object.values(GRADE_PICTO_SHAPES)) {
      const d = [s.lc ?? '', ...s.path, s.breach ?? '', s.arrow ?? ''].join(' ');
      const nums = [...d.matchAll(/-?\d+(\.\d+)?/g)].map((m) => Number(m[0]));
      for (let i = 0; i + 1 < nums.length; i += 2) {
        expect(nums[i]).toBeGreaterThanOrEqual(0);
        expect(nums[i]).toBeLessThanOrEqual(48);
      }
    }
  });
});

describe('GradePictoView（AC-3・AC-4）', () => {
  it('AC-3: S のときだけ上下を反転する変形が付く', () => {
    const l = json(GradePictoView({ picto: { name: 'dipWin', tier: 'break', flip: false } }));
    const s = json(GradePictoView({ picto: { name: 'dipWin', tier: 'break', flip: true } }));
    expect(l).not.toContain('matrix(1 0 0 -1 0 32)');
    expect(s).toContain('matrix(1 0 0 -1 0 32)');
  });

  it('AC-4: 図は aria-hidden の SVG で、文字を持たない。段のクラスと崩れの区間のクラス', () => {
    const tree = json(GradePictoView({ picto: { name: 'dipWin', tier: 'break', flip: false } }));
    expect(tree).toContain('"aria-hidden":"true"');
    expect(tree).toContain('gpicto gpicto--break');
    expect(tree).toContain('"class":"gpicto__breach"');
    // 文字のノード（日本語の文・名前）を持たない
    expect(/"children":"[^"]*[぀-ヿ一-鿿]/.test(tree)).toBe(false);
  });

  it('判定のカードは判定が出ていれば見出しの行に絵を置き、入力の途中（pending）は置かない', () => {
    const base = summarize(L1);
    if (!base.judgment) throw new Error('L1 に判定が無い');
    const risky = { ...base, judgment: { ...base.judgment, grade: 'riskyWin' as const } };
    const shown = json(Verdict({ summary: risky, side: 'L' }));
    expect(shown).toContain('"name":"dipWin"');
    const pending = json(Verdict({ summary: risky, side: 'L', pending: true }));
    expect(pending).not.toContain('"name":"dipWin"');
    // 読み上げの名前はバッジのまま（JudgeBadge に判定を渡す）
    expect(shown).toContain('"grade":"riskyWin"');
  });
});

describe('答えの札の絵（例の表 #8〜#17・AC-7）', () => {
  const pictoOf = (t: Parameters<typeof tapAnswers>[0], label: string) =>
    tapAnswers(t, summarize(t).judgment).find((a) => a.label === label);

  it.each([
    ['#8', { lcDecidedBeforeEntry: true }, 'LC を入る前に決めていたか', 'lcSet', false],
    ['#9', { lcDecidedBeforeEntry: false }, 'LC を入る前に決めていたか', 'lcUnset', true],
    ['#10', { lcMove: { kind: 'none' } }, 'LC を動かしたか', 'lcKeep', false],
    ['#11', { lcMove: { kind: 'tightened' } }, 'LC を動かしたか', 'lcTighten', false],
    ['#12', { lcMove: { kind: 'widened' } }, 'LC を動かしたか', 'lcWiden', true],
    ['#13', { lcMove: { kind: 'cancelled' } }, 'LC を動かしたか', 'lcCancel', true],
    ['#14', { stopOrderPlaced: 'notPlaced' }, '逆指値', 'stopUnset', false],
    ['#15', { timeframeChange: 'none' }, '時間足を変えたか', 'tfKeep', false],
    ['#16', { timeframeChange: 'longer' }, '時間足を変えたか', 'tfLonger', true],
    ['#17', { timeframeChange: 'shorter' }, '時間足を変えたか', 'tfShorter', false],
  ] as const)('%s: %s → %s の札は %s（外れ %s）', (id, rec, label, picto, off) => {
    const a = pictoOf(stored(`p${id}`, rec), label);
    expect(a?.picto).toBe(picto);
    expect(a?.offPlan).toBe(off);
  });

  it('#16: チャートから判定に効いた長い足（4 時間足 → 日足）も「長い足へ」の絵', () => {
    const a = pictoOf(D1, '時間足を変えたか');
    expect(a?.value).toBe('4 時間足 → 日足');
    expect(a?.picto).toBe('tfLonger');
  });

  it('札の絵は Icon の形（aria-hidden・currentColor）。10 個の形が互いに違う', () => {
    const names = [
      'lcSet',
      'lcUnset',
      'lcKeep',
      'lcTighten',
      'lcWiden',
      'lcCancel',
      'stopUnset',
      'tfKeep',
      'tfLonger',
      'tfShorter',
    ] as const;
    const trees = names.map((n) => json(Icon({ name: n })));
    for (const t of trees) {
      expect(t).toContain('"aria-hidden":"true"');
      expect(t).toContain('"stroke":"currentColor"');
    }
    // 外れた札の枠つき: 外れの印と同じ角の丸い四角の枠に、縮めた答えの絵（感嘆の代わり）
    const framed = json(Icon({ name: 'lcWiden', framed: true }));
    expect(framed).toContain('"type":"rect"');
    expect(framed).toContain('scale(0.6)');
    expect(json(Icon({ name: 'offPlan' }))).toContain('"rx":"4"');
    // 形（子の中身）が互いに違う
    expect(new Set(trees.map((t) => t.replace(/"class":"[^"]*"/g, ''))).size).toBe(names.length);
  });
});

describe('絵の CSS（AC-8・P2）', () => {
  const css = readFileSync('ui/src/styles/components.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => ({ sel: (m[1] ?? '').trim(), body: m[2] ?? '' }))
    .filter((b) => /gpicto|taps__picto/.test(b.sel));

  it('色は文字・線のトークンと currentColor、段の色は崩れ・極悪の崩れの区間の塗りだけ', () => {
    expect(blocks.length).toBeGreaterThan(5);
    const bad: string[] = [];
    let tiered = 0;
    for (const b of blocks) {
      for (const m of b.body.matchAll(
        /(?:^|;)\s*(color|fill|stroke|background|border-color)\s*:\s*([^;]+)/g,
      )) {
        const value = (m[2] ?? '').trim();
        const tier = value.match(/^var\(--tier-([a-z]+)-([a-z]+)\)$/);
        if (tier) {
          if (
            m[1] === 'stroke' &&
            tier[2] === 'solid' &&
            b.sel === `.gpicto--${tier[1]} .gpicto__breach` &&
            (tier[1] === 'break' || tier[1] === 'worst')
          ) {
            tiered++;
          } else bad.push(`${b.sel} { ${m[1]}: ${value} }`);
          continue;
        }
        if (!/^(var\(--(ink|ink-2|ink-3|line|line-2)\)|currentColor|none|transparent)$/.test(value))
          bad.push(`${b.sel} { ${m[1]}: ${value} }`);
      }
    }
    expect(bad).toEqual([]);
    expect(tiered).toBe(2);
  });
});
