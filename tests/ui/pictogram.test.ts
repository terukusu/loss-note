// 判定のピクトグラムと答えの札の絵（Issue #68・設計書 C97）。例の表 #1〜#17 は Issue の本文。値はすべて架空
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GradePictoView } from '../../ui/src/components/GradePicto';
import { Icon } from '../../ui/src/components/Icon';
import { Verdict } from '../../ui/src/components/Verdict';
import { GRADE_PICTO_SHAPES, gradePictoOf } from '../../ui/src/lib/pictogram';
import { summarize } from '../../ui/src/lib/record-form';
import { rulerSegments, widenArrow } from '../../ui/src/lib/ruler-view';
import { tapAnswers } from '../../ui/src/lib/trade-view';
import { D1, L1, stored } from './helpers/trade-examples';

/** 開発時の JSX 変換が付ける __self（= this）・__source は循環するので外す */
const json = (v: unknown) =>
  JSON.stringify(v, (k, x) => (k === '__self' || k === '__source' ? undefined : x));

/** 保存した取引 → 判定のカードと同じ入力で絵を選ぶ */
function pictoOfTrade(t: Parameters<typeof summarize>[0]) {
  const s = summarize(t);
  return gradePictoOf({
    judgment: s.judgment,
    side: t.record.side,
    ruler: s.ruler,
    noLc: s.noLc,
  });
}

describe('gradePictoOf（例の表 #1〜#7・C97 の表）', () => {
  // 架空の取引（L・イン 100・LC 99.5・数量 10,000・資金 1,000,000 円が基準）
  const WIN = { exit: { ...L1.record.exit, price: 101 } };
  it.each([
    ['#1 A（LC で止まる）', {}, 'stopAtLc', 'plan', 'A'],
    ['#2 計画どおりの勝ち', WIN, 'planWin', 'plan', 'safeWin'],
    [
      '#3 B（LC を越えて決済）',
      { exit: { ...L1.record.exit, price: 99.2 } },
      'pastLc',
      'break',
      'B',
    ],
    [
      '#3b B（LC を広げて負け）',
      { lcMove: { kind: 'widened', after: 99.2 }, exit: { ...L1.record.exit, price: 99.2 } },
      'widenLoss',
      'break',
      'B',
    ],
    [
      '#4 危ない勝ち（LC を広げた）',
      { ...WIN, lcMove: { kind: 'widened', after: 99.2 } },
      'widenWin',
      'break',
      'riskyWin',
    ],
    [
      '#4b 危ない勝ち（時間足だけ）',
      { ...WIN, timeframeChange: 'longer' },
      'keptLcWin',
      'break',
      'riskyWin',
    ],
    [
      '#4c 危ない勝ち（LC なし）',
      { ...WIN, lc: undefined, lcDecidedBeforeEntry: false },
      'noLcWin',
      'break',
      'riskyWin',
    ],
    [
      '#5 C（LC なし）',
      { lc: undefined, lcDecidedBeforeEntry: false, exit: { ...L1.record.exit, price: 99 } },
      'noLcLoss',
      'worst',
      'C',
    ],
  ] as const)('%s → %s（%s の段）', (_id, rec, name, tier, grade) => {
    const t = stored('pg', rec);
    expect(summarize(t).judgment?.grade).toBe(grade);
    const p = pictoOfTrade(t);
    expect(p?.name).toBe(name);
    expect(p?.tier).toBe(tier);
    expect(p?.flip).toBe(false);
  });

  it('#7: S の取引は上下を反転する（形は L と同じ）', () => {
    const t = stored('ps', {
      side: 'S',
      lc: 150.5,
      entries: [{ price: 150, quantity: 10_000 }],
      exit: { ...L1.record.exit, price: 150.5 },
    });
    expect(pictoOfTrade(t)).toMatchObject({ name: 'stopAtLc', flip: true });
  });

  it('#6: 判定なし・判定が出ていない間は絵を出さない', () => {
    expect(gradePictoOf({ judgment: null, side: 'L' })).toBeNull();
    expect(gradePictoOf({ judgment: undefined, side: 'S' })).toBeNull();
  });

  it('AC-1: 形は互いに違い、計画どおりの勝ちと危ない勝ちの形（widenWin・keptLcWin・noLcWin）は別（C59）', () => {
    const bodies = Object.values(GRADE_PICTO_SHAPES).map((x) => json(x));
    expect(new Set(bodies).size).toBe(bodies.length);
    for (const n of ['widenWin', 'keptLcWin', 'noLcWin'] as const) {
      const sh = GRADE_PICTO_SHAPES[n];
      // 段の塗りの線（崩れ・破線・矢印）を必ず持つ
      expect(sh.breach ?? sh.offPath ?? sh.arrow, n).toBeDefined();
    }
    const plan = GRADE_PICTO_SHAPES.planWin;
    expect(plan.breach ?? plan.offPath ?? plan.arrow).toBeUndefined();
  });

  it('線の数はすべて箱（48 × 32）の大きさの内', () => {
    for (const sh of Object.values(GRADE_PICTO_SHAPES)) {
      const d = [sh.lc, sh.plannedLc, ...sh.path, sh.breach, sh.offPath, sh.arrow].join(' ');
      for (const m of d.matchAll(/-?\d+(\.\d+)?/g))
        expect(Math.abs(Number(m[0]))).toBeLessThanOrEqual(48);
    }
  });
});

/** 設計書 5.6 の例の表の全場面（保存の形の fixture） */
const DESIGN = JSON.parse(
  readFileSync('tests/fixtures/records/design-table.json', 'utf8'),
) as (Parameters<typeof summarize>[0] & { scene: string; index: number })[];

describe('性質: 絵は同じ判定のカードの物差しと食い違わない（設計書 5.6 の全場面・F1）', () => {
  it('全場面で、LC の有無・広げた・越えた・崩れの区間・後から決めた LC が物差しと一致する', () => {
    let withRuler = 0;
    for (const item of DESIGN) {
      const where = `#${item.scene}-${item.index}`;
      const s = summarize(item);
      const p = pictoOfTrade(item);
      if (!s.judgment) {
        expect(p, where).toBeNull();
        continue;
      }
      expect(p, where).not.toBeNull();
      if (p === null) continue;
      const sh = GRADE_PICTO_SHAPES[p.name];
      const win = s.judgment.grade === 'safeWin' || s.judgment.grade === 'riskyWin';
      // 越えた形は負けだけ（勝ちに LC を越えた値動きを描かない）
      if (win) expect(p.name, where).not.toBe('pastLc');
      // 計画どおりの段は段の塗りの破線（LC の内の崩れ）・広げた形を持たない（窓・滑りの A の越えた区間は CSS が段の色にしない）
      if (p.tier === 'plan') {
        expect(sh.offPath, where).toBeUndefined();
        expect(p.name.startsWith('widen'), where).toBe(false);
      }
      const r = s.ruler;
      if (r === undefined) continue;
      withRuler++;
      // LC の線 ⇔ R の物差し（LC なしは価格の図・LC の線を描かない）
      expect(sh.lc !== undefined, where).toBe(r.basis === 'r');
      expect(p.name.startsWith('noLc'), where).toBe(r.basis === 'price');
      // 広げた形 ⇔ 物差しの広げた向きの矢印
      expect(p.name.startsWith('widen'), where).toBe(widenArrow(r) !== null);
      if (r.basis !== 'r') continue;
      // 越えた形 ⇒ 物差しに越えた区間（広げていなければ ⇔）
      if (p.name === 'pastLc') expect(r.overshootR, where).toBeDefined();
      if (widenArrow(r) === null)
        expect(p.name === 'pastLc', where).toBe(r.overshootR !== undefined);
      // 段の塗りの実線の崩れ（越えた区間）⇒ 物差しに崩れの区間
      if (sh.breach !== undefined)
        expect(
          rulerSegments(r).some((g) => g.breach),
          where,
        ).toBe(true);
      // 後から決めた LC ⇔ 物差しの「−1R（後から）」
      expect(p.lcLate, where).toBe(!r.lcDecidedBeforeEntry);
    }
    expect(withRuler).toBeGreaterThan(20);
  });
});

describe('LC を越えていない崩れ（設計書 5.6 の場面・F1）', () => {
  const PRICE_BREACH = new Set(['lcWidened', 'heldPastLc', 'lcCancelled', 'noLc']);
  it('B・危ない勝ちで理由に LC の崩れが無い場面（過剰リスク・時間足・ナンピン・金額ありきの LC）は LC の内の形', () => {
    let n = 0;
    for (const item of DESIGN) {
      const s = summarize(item);
      const g = s.judgment?.grade;
      if (g !== 'B' && g !== 'riskyWin') continue;
      const kinds = (s.judgment?.reasons ?? []).map((r) => r.kind);
      if (kinds.some((k) => PRICE_BREACH.has(k))) continue;
      if (s.ruler?.basis === 'r' && s.ruler.overshootR !== undefined) continue;
      n++;
      expect(pictoOfTrade(item)?.name, `#${item.scene}`).toMatch(/^keptLc/);
    }
    expect(n).toBeGreaterThan(0);
  });
});

describe('GradePictoView（AC-3・AC-4）', () => {
  const pic = (flip: boolean, lcLate = false) =>
    json(GradePictoView({ picto: { name: 'widenWin', tier: 'break', flip, lcLate } }));

  it('AC-3: S のときだけ上下を反転する変形が付く', () => {
    expect(pic(false)).not.toContain('matrix(1 0 0 -1 0 32)');
    expect(pic(true)).toContain('matrix(1 0 0 -1 0 32)');
  });

  it('後から決めた LC は LC の線を破線にする', () => {
    const solid = json(
      GradePictoView({ picto: { name: 'stopAtLc', tier: 'worst', flip: false, lcLate: false } }),
    );
    const late = json(
      GradePictoView({ picto: { name: 'stopAtLc', tier: 'worst', flip: false, lcLate: true } }),
    );
    expect(solid).not.toContain('stroke-dasharray');
    expect(late).toContain('stroke-dasharray');
  });

  it('AC-4: 図は aria-hidden の SVG で、文字を持たない。段のクラスと崩れの線のクラス', () => {
    const tree = pic(false);
    expect(tree).toContain('"aria-hidden":"true"');
    expect(tree).toContain('gpicto gpicto--break');
    expect(tree).toContain('"class":"gpicto__breach"');
    expect(/"children":"[^"]*[぀-ヿ一-鿿]/.test(tree)).toBe(false);
  });

  it('判定のカードは判定が出ていれば見出しの行に絵を置き、入力の途中（pending）は置かない', () => {
    const base = summarize(L1);
    if (!base.judgment) throw new Error('L1 に判定が無い');
    const risky = { ...base, judgment: { ...base.judgment, grade: 'riskyWin' as const } };
    const shown = json(Verdict({ summary: risky, side: 'L' }));
    expect(shown).toContain('"name":"keptLcWin"');
    const pending = json(Verdict({ summary: risky, side: 'L', pending: true }));
    expect(pending).not.toContain('"name":"keptLcWin"');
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

  // 外れた札の枠（Icon の framed の rect）は CSS の色を持たず、親の .taps__picto--off の color（--ink）を継ぐ。枠だけ別の色に
  // するなら、ここの検査の対象（gpicto|taps__picto の選択子）に入る形にする（#68 のレビュー F8）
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
