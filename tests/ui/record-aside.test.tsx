// 横・広いの 2 列の右の列（#135・#38。ui/src/components/RecordParts.tsx の RecordAside）と、キーボードの寄せで横に重ならない帯を
// 覆いに数えない（ui/src/lib/keyboard.ts の overlapsX）・形の属性の読み（form-factor-watch.ts の readForm・watchForm）
import type { VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import { RecordAside } from '../../ui/src/components/RecordParts';
import { readForm, watchForm } from '../../ui/src/lib/form-factor-watch';
import { overlapsX } from '../../ui/src/lib/keyboard';

describe('RecordAside', () => {
  it('判定のカードを包み、状態の 1 行はカードの包みの外（スクロールの外）の読み上げの live region（判定が出ていれば読み上げだけ）', () => {
    // #377 のデザインレビュー 1: 状態の 1 行は判定のカードのスクロールの外（［保存］ の直前）。包み → 状態の 1 行の 2 つを並べる
    type Kids = { children: VNode<{ class: string; children: unknown; 'aria-live'?: string }>[] };
    const verdict = <section class="verdict" />;
    const a = RecordAside({ verdict, status: '未入力: LC ほか 1', judged: false }) as VNode<Kids>;
    const [box, status] = a.props.children;
    expect(box?.props.class).toBe('record__aside');
    expect(box?.props.children).toBe(verdict);
    expect(status?.props.class).toBe('record__asidestatus');
    expect(status?.props['aria-live']).toBe('polite');
    expect(status?.props.children).toBe('未入力: LC ほか 1');
    const judged = RecordAside({
      verdict,
      status: 'B 悪い損失 · −1.6R',
      judged: true,
    }) as VNode<Kids>;
    expect(judged.props.children[1]?.props.class).toBe('record__asidestatus sr-only');
    expect(judged.props.children[1]?.props.children).toBe('B 悪い損失 · −1.6R');
  });
});

describe('overlapsX（例 13: 2 列の右の列の帯は左の列の欄の覆いに数えない）', () => {
  it('手計算の例', () => {
    // 844×390 の横: 左の列の欄 16〜430、右の列 446〜828
    expect(overlapsX({ left: 446, right: 828 }, { left: 16, right: 430 })).toBe(false);
    // 縦の形の下の帯（窓いっぱい）は欄に重なる
    expect(overlapsX({ left: 0, right: 390 }, { left: 16, right: 374 })).toBe(true);
    // 端が接するだけは重ならない
    expect(overlapsX({ left: 0, right: 100 }, { left: 100, right: 200 })).toBe(false);
  });
  it('性質: 対称', () => {
    for (let i = 0; i < 200; i += 1) {
      const a = { left: (i * 37) % 500, right: ((i * 37) % 500) + ((i * 13) % 300) + 1 };
      const b = { left: (i * 71) % 500, right: ((i * 71) % 500) + ((i * 29) % 300) + 1 };
      expect(overlapsX(a, b)).toBe(overlapsX(b, a));
    }
  });
});

describe('readForm・watchForm', () => {
  const root = (v: string | null) => ({ getAttribute: () => v });
  it('知っている形だけ。無い・知らない値は null（縦として扱う）', () => {
    expect(readForm(root('wide'))).toBe('wide');
    expect(readForm(root('landscape'))).toBe('landscape');
    expect(readForm(root('compact'))).toBe('compact');
    expect(readForm(root(null))).toBeNull();
    expect(readForm(root('tablet'))).toBeNull();
  });
  it('MutationObserver の無い所では何もせず、止める関数を返す', () => {
    const stop = watchForm({} as HTMLElement, () => {
      throw new Error('呼ばない');
    });
    expect(typeof stop).toBe('function');
    stop();
  });
});
