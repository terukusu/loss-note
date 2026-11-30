// 画面の形（#134。ui/src/lib/form-factor.ts・form-factor-watch.ts）。例は Issue #134 の例の表（窓の大きさは CSS の px）
import { describe, expect, it } from 'vitest';
import {
  type FormState,
  formOf,
  formStateOf,
  LANDSCAPE_MAX_HEIGHT,
  LANDSCAPE_MIN_WIDTH,
  navOf,
  nextFormState,
  SIDEBAR_MIN_WIDTH,
  sameForm,
  WIDE_MIN_WIDTH,
} from '../../ui/src/lib/form-factor';
import { applyForm, BLUR_SETTLE_MS, installFormFactor } from '../../ui/src/lib/form-factor-watch';
import { rng } from '../core/helpers/prng';

describe('formOf・navOf（例の表 #1〜#16）', () => {
  const rows: [number, number, string, string][] = [
    [390, 844, 'compact', 'tabs'],
    [360, 780, 'compact', 'tabs'],
    [768, 1024, 'compact', 'tabs'],
    [844, 390, 'landscape', 'rail'],
    [932, 430, 'landscape', 'rail'],
    [599, 400, 'compact', 'tabs'],
    [600, 499, 'landscape', 'rail'],
    [600, 500, 'compact', 'tabs'],
    [1023, 768, 'compact', 'tabs'],
    [1024, 768, 'wide', 'rail'],
    [1024, 499, 'landscape', 'rail'],
    [1279, 800, 'wide', 'rail'],
    [1280, 800, 'wide', 'sidebar'],
    [1280, 600, 'wide', 'sidebar'],
    [1440, 900, 'wide', 'sidebar'],
    // 1440×900 をページの拡大で 200% にした窓
    [720, 450, 'landscape', 'rail'],
  ];
  it.each(rows)('%i×%i → %s・%s', (width, height, form, nav) => {
    expect(formOf({ width, height })).toBe(form);
    expect(navOf(formOf({ width, height }), width)).toBe(nav);
    expect(formStateOf({ width, height })).toEqual({ form, nav, size: { width, height } });
  });
});

describe('nextFormState（例の表 #17〜#22）', () => {
  const at = (width: number, height: number): FormState => formStateOf({ width, height });

  it('#17 広いで欄にフォーカスしたまま高さだけ縮む → 広いのまま（止める前の大きさを保つ）', () => {
    const prev = at(1280, 800);
    const next = nextFormState(prev, { width: 1280, height: 450, typing: true });
    expect(next).toBe(prev);
    expect(next.form).toBe('wide');
    expect(next.nav).toBe('sidebar');
  });

  it('#18 縦の折りたたみでキーボードの印 → 縦のまま', () => {
    const prev = at(690, 830);
    expect(nextFormState(prev, { width: 690, height: 480, typing: true }).form).toBe('compact');
  });

  it('#19 入力していなければ高さだけの変化でも決め直す', () => {
    const next = nextFormState(at(1280, 800), { width: 1280, height: 450, typing: false });
    expect(next.form).toBe('landscape');
    expect(next.nav).toBe('rail');
  });

  it('#20・#21 向きを変えたら入力中でも決め直す', () => {
    const land = nextFormState(at(390, 844), { width: 844, height: 390, typing: true });
    expect(land.form).toBe('landscape');
    const back = nextFormState(land, { width: 390, height: 844, typing: true });
    expect(back.form).toBe('compact');
  });

  it('#22 幅が変わったら入力中でも決め直す', () => {
    const next = nextFormState(at(1280, 800), { width: 1100, height: 800, typing: true });
    expect(next.form).toBe('wide');
    expect(next.nav).toBe('rail');
  });

  it('向きの知らせ（rotated）は幅が同じでも決め直す', () => {
    const prev = at(800, 800);
    expect(nextFormState(prev, { width: 800, height: 450, typing: true, rotated: true }).form).toBe(
      'landscape',
    );
  });

  it('前が無ければ今の大きさで決める', () => {
    expect(nextFormState(null, { width: 844, height: 390, typing: true }).form).toBe('landscape');
  });

  it('sameForm は形とナビの段だけを比べる', () => {
    expect(sameForm(null, at(390, 844))).toBe(false);
    expect(sameForm(at(390, 844), at(360, 780))).toBe(true);
    expect(sameForm(at(1279, 800), at(1280, 800))).toBe(false);
  });
});

describe('性質', () => {
  const r = rng(134);
  const sizes = Array.from({ length: 2000 }, () => ({
    width: r.int(280, 2600),
    height: r.int(280, 1600),
  }));

  it('境目の前後で R1・R2 のとおりに替わる', () => {
    for (let h = 300; h <= 1400; h += 37) {
      // 高さ 500 未満の幅 599 / 600
      if (h < LANDSCAPE_MAX_HEIGHT) {
        expect(formOf({ width: LANDSCAPE_MIN_WIDTH - 1, height: h })).toBe('compact');
        expect(formOf({ width: LANDSCAPE_MIN_WIDTH, height: h })).toBe('landscape');
      } else {
        expect(formOf({ width: WIDE_MIN_WIDTH - 1, height: h })).toBe('compact');
        expect(formOf({ width: WIDE_MIN_WIDTH, height: h })).toBe('wide');
        expect(navOf('wide', SIDEBAR_MIN_WIDTH - 1)).toBe('rail');
        expect(navOf('wide', SIDEBAR_MIN_WIDTH)).toBe('sidebar');
      }
    }
    for (let w = 600; w <= 2600; w += 53) {
      expect(formOf({ width: w, height: LANDSCAPE_MAX_HEIGHT - 1 })).toBe('landscape');
      expect(formOf({ width: w, height: LANDSCAPE_MAX_HEIGHT })).toBe(
        w >= WIDE_MIN_WIDTH ? 'wide' : 'compact',
      );
    }
  });

  it('形は R1 の式どおり、ナビは形と幅だけで決まる', () => {
    for (const s of sizes) {
      const f = formOf(s);
      const landscape = s.height < 500 && s.width >= 600;
      const wide = !landscape && s.width >= 1024 && s.height >= 500;
      expect(f).toBe(landscape ? 'landscape' : wide ? 'wide' : 'compact');
      const n = navOf(f, s.width);
      expect(n === 'tabs').toBe(f === 'compact');
      expect(n === 'sidebar').toBe(f === 'wide' && s.width >= 1280);
    }
  });

  it('向きを 2 回変えて元の大きさに戻ると、入力中でも形が元に戻る', () => {
    for (const s of sizes) {
      if (s.width === s.height) continue;
      const start = formStateOf(s);
      const turned = nextFormState(start, { width: s.height, height: s.width, typing: true });
      expect(turned).toEqual(formStateOf({ width: s.height, height: s.width }));
      const again = nextFormState(turned, { ...s, typing: true });
      expect(sameForm(again, start)).toBe(true);
    }
  });

  it('入力中に高さだけが変わる間は、何回変わっても最初の形のまま', () => {
    for (const s of sizes.slice(0, 300)) {
      let st = formStateOf(s);
      const first = st;
      for (let i = 0; i < 5; i++) {
        st = nextFormState(st, { width: s.width, height: r.int(150, 1600), typing: true });
      }
      expect(st).toBe(first);
    }
  });
});

/** 糊の検査用の小さな窓（属性・聞き手・rAF・フォーカスだけ） */
function fakeWindow(width: number, height: number) {
  class El {
    tagName = 'INPUT';
    isContentEditable = false;
    getAttribute() {
      return 'text';
    }
  }
  const attrs = new Map<string, string>();
  const listeners = new Map<string, Set<() => void>>();
  const on = (t: string, f: () => void) => {
    if (!listeners.has(t)) listeners.set(t, new Set());
    listeners.get(t)?.add(f);
  };
  const off = (t: string, f: () => void) => listeners.get(t)?.delete(f);
  const frames: (() => void)[] = [];
  const doc = {
    activeElement: null as El | null,
    documentElement: {
      setAttribute: (n: string, v: string) => attrs.set(n, v),
      hasAttribute: (n: string) => attrs.has(n),
    },
    addEventListener: (t: string, f: () => void) => on(`doc:${t}`, f),
    removeEventListener: (t: string, f: () => void) => off(`doc:${t}`, f),
  };
  const win = {
    innerWidth: width,
    innerHeight: height,
    document: doc,
    HTMLElement: El,
    screen: {},
    addEventListener: on,
    removeEventListener: off,
    requestAnimationFrame: (f: () => void) => {
      frames.push(f);
      return frames.length;
    },
    cancelAnimationFrame: () => {},
    visualViewport: undefined as { scale: number } | undefined,
  };
  // レイアウトの viewport（ピンチの拡大で変わらない）。既定は窓と同じ
  Object.defineProperty(doc.documentElement, 'clientWidth', {
    get: () => win.innerWidth,
    configurable: true,
  });
  Object.defineProperty(doc.documentElement, 'clientHeight', {
    get: () => win.innerHeight,
    configurable: true,
  });
  const fire = (t: string) => {
    for (const f of listeners.get(t) ?? []) f();
    for (const f of frames.splice(0)) f();
  };
  return { win: win as unknown as Window, attrs, doc, El, fire, listeners };
}

describe('installFormFactor（糊）', () => {
  it('大きさの変わらない回転（180°）の後でも、入力中の高さだけの変化では形を替えない（レビュー B1 の 1）', () => {
    const w = fakeWindow(1280, 800);
    installFormFactor(w.win);
    w.fire('orientationchange');
    w.doc.activeElement = new w.El();
    Object.assign(w.win, { innerHeight: 450 });
    w.fire('resize');
    expect(w.attrs.get('data-form')).toBe('wide');
  });

  it('resize が向きの知らせより先に届いた回転の後でも、キーボードで形を替えない（レビュー B1 の 2）', () => {
    const w = fakeWindow(830, 690);
    installFormFactor(w.win);
    Object.assign(w.win, { innerWidth: 690, innerHeight: 830 });
    w.fire('resize');
    w.fire('orientationchange');
    expect(w.attrs.get('data-form')).toBe('compact');
    w.doc.activeElement = new w.El();
    Object.assign(w.win, { innerHeight: 480 });
    w.fire('resize');
    expect(w.attrs.get('data-form')).toBe('compact');
  });

  it('ピンチで拡大している間はレイアウトの viewport の大きさで決める（レビュー S1）', () => {
    const w = fakeWindow(1180, 820);
    installFormFactor(w.win);
    expect(w.attrs.get('data-nav')).toBe('rail');
    // iOS の Safari: 拡大すると innerWidth / innerHeight は見えている範囲に縮む。レイアウトの viewport はそのまま
    Object.defineProperty(w.doc.documentElement, 'clientWidth', { get: () => 1180 });
    Object.defineProperty(w.doc.documentElement, 'clientHeight', { get: () => 820 });
    Object.assign(w.win, { innerWidth: 786, innerHeight: 546, visualViewport: { scale: 1.5 } });
    w.fire('resize');
    expect(w.attrs.get('data-form')).toBe('wide');
  });

  it('入れた時点で属性を書き、窓の大きさの変化で書き直す', () => {
    const w = fakeWindow(390, 844);
    const stop = installFormFactor(w.win);
    expect(w.attrs.get('data-form')).toBe('compact');
    expect(w.attrs.get('data-nav')).toBe('tabs');
    Object.assign(w.win, { innerWidth: 1440, innerHeight: 900 });
    w.fire('resize');
    expect(w.attrs.get('data-form')).toBe('wide');
    expect(w.attrs.get('data-nav')).toBe('sidebar');
    stop();
    expect(w.listeners.get('resize')?.size ?? 0).toBe(0);
  });

  it('欄にフォーカスがある間に高さだけが縮んでも替えず、向きを変えたら替える', () => {
    const w = fakeWindow(1280, 800);
    installFormFactor(w.win);
    w.doc.activeElement = new w.El();
    Object.assign(w.win, { innerHeight: 450 });
    w.fire('resize');
    expect(w.attrs.get('data-form')).toBe('wide');
    Object.assign(w.win, { innerWidth: 450, innerHeight: 1280 });
    w.fire('orientationchange');
    expect(w.attrs.get('data-form')).toBe('compact');
  });

  it('キーボードの印があれば入力中とみなす', () => {
    const w = fakeWindow(690, 830);
    installFormFactor(w.win);
    w.attrs.set('data-keyboard', 'resize');
    Object.assign(w.win, { innerHeight: 480 });
    w.fire('resize');
    expect(w.attrs.get('data-form')).toBe('compact');
  });

  it('フォーカスが外れたら少し待って今の大きさで決め直す', async () => {
    const w = fakeWindow(1280, 800);
    installFormFactor(w.win);
    w.doc.activeElement = new w.El();
    Object.assign(w.win, { innerHeight: 450 });
    w.fire('resize');
    expect(w.attrs.get('data-form')).toBe('wide');
    w.doc.activeElement = null;
    w.fire('doc:focusout');
    expect(w.attrs.get('data-form')).toBe('wide');
    await new Promise((res) => setTimeout(res, BLUR_SETTLE_MS + 20));
    w.fire('none');
    expect(w.attrs.get('data-form')).toBe('landscape');
  });

  it('applyForm は 2 つの属性を書く', () => {
    const set: string[] = [];
    applyForm(
      { setAttribute: (n, v) => set.push(`${n}=${v}`) },
      { form: 'landscape', nav: 'rail' },
    );
    expect(set).toEqual(['data-form=landscape', 'data-nav=rail']);
  });
});
