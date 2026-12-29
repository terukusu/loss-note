// 当時の足のチャートの時間の範囲（#441・設計書 C131）の純関数: 中心が動かない・端・下限と上限・ピンチ・印の重なり。値はすべて架空
import { describe, expect, it } from 'vitest';
import {
  BAR_PITCH,
  barsStartScroll,
  bodyWidthOf,
  MARK_TRI_W,
  plotWidthOf,
  startPitch,
} from '../../ui/src/lib/bars-chart';
import {
  type BarsLook,
  type BarsZoom,
  carriedView,
  clampPitch,
  fitPitch,
  glyphXs,
  type KeptView,
  keptAfter,
  markTagsOf,
  markTagWidth,
  minPitch,
  PITCH_FIT_MAX,
  PITCH_MAX,
  PITCH_MIN,
  pinchOf,
  pinchZoom,
  refit,
  scrollForBar,
  startView,
  wheelFactor,
  ZOOM_STEP,
  zoomAnchor,
  zoomAt,
} from '../../ui/src/lib/bars-zoom';

const N = 251;
const W = 260;
/** 決まった並びの乱数（落ちた例を同じ形でやり直せる） */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}
/** 窓の x にある時刻（足の本数の単位） */
const timeAt = (z: BarsZoom, x: number) => (z.scroll + x) / z.pitch;

describe('幅の下限と上限', () => {
  it('全部の足が収まるところまで・2px 〜 32px・足が少なければ初めの 8px が下限', () => {
    expect(minPitch(59, W)).toBe(4); // 右の札がかぶさる 24px を除く
    expect(minPitch(1000, W)).toBe(PITCH_MIN);
    expect(minPitch(6, W)).toBe(BAR_PITCH);
    expect(minPitch(0, W)).toBe(PITCH_MIN);
    expect(clampPitch(100, N, W)).toBe(PITCH_MAX);
    expect(clampPitch(0.1, N, W)).toBe(PITCH_MIN);
    expect(clampPitch(Number.NaN, N, W)).toBe(BAR_PITCH);
  });
});

describe('初めの範囲（オーナー「チャートの流れがわかる程度には」）', () => {
  it('狭い図は 90〜100 本・広い図は見える本数も足の幅も増える・途中で跳ばない', () => {
    for (const w of [252, 282, 285]) {
      const seen = w / startPitch(w);
      expect(seen).toBeGreaterThanOrEqual(90);
      expect(seen).toBeLessThanOrEqual(100);
    }
    let [seen, pitch] = [0, 0];
    for (let w = 200; w <= 1600; w += 20) {
      const p = startPitch(w);
      expect(p).toBeGreaterThan(pitch);
      expect(w / p).toBeGreaterThanOrEqual(seen - 1e-9);
      expect(p).toBeGreaterThanOrEqual(PITCH_MIN);
      [seen, pitch] = [w / p, p];
    }
    expect(1000 / startPitch(1000)).toBeGreaterThan(150);
    expect(startPitch(0)).toBe(BAR_PITCH);
  });
  it('細い足でも隣と間が空く（縁 1px を含めた幅が足の幅より狭い）', () => {
    for (let p = 2; p <= 32; p += 0.25) expect(bodyWidthOf(p) + 1, `${p}`).toBeLessThan(p);
  });
  it('初めの位置: 取引が見え、答え・編集は前の足を多く・詳細は中央（450 本前 + 後 50 本の足）', () => {
    for (const w of [252, 282, 600, 1000]) {
      const pitch = startPitch(w);
      for (const hold of [0, 5, 20]) {
        const n = 450 + 1 + hold + 50;
        const at = (mode: 'pick' | 'view') =>
          (450.5 * pitch - barsStartScroll(mode, 450, 450 + hold, n, w, pitch)) / w;
        for (const mode of ['pick', 'view'] as const) {
          expect(at(mode)).toBeGreaterThan(0);
          expect(at(mode) + (hold * pitch) / w).toBeLessThan(1);
        }
        expect(at('pick')).toBeGreaterThan(0.5);
      }
    }
    const p = startPitch(282);
    expect((450.5 * p - barsStartScroll('view', 450, 450, 501, 282, p)) / 282).toBeCloseTo(0.5, 1);
  });
});

describe('足が少ない（日足が数本しか無い取引。#441 のデザインレビュー）', () => {
  it('窓が余る間だけ、足が窓を埋める幅まで（20px まで）広げる', () => {
    expect(fitPitch(8, 250, 252)).toBe(8);
    expect(fitPitch(8, 19, 252)).toBe(12);
    expect(fitPitch(8, 5, 252)).toBe(PITCH_FIT_MAX);
    expect(fitPitch(24, 5, 252)).toBe(24);
    expect(fitPitch(8, 0, 252)).toBe(8);
  });
});

describe('時間足を行き来した後の範囲（#441 の再レビュー RN2）', () => {
  /** 時間足: エントリーの足の位置と本数（日足は少ない・4 時間足は 450 本前 + 後 50 本） */
  const H4 = { entry: 450, n: 501 };
  type Tf = typeof H4;
  /** 画面と同じ順: 引き継いだものがあれば引き継ぎ、無ければ初めの見え方。離れるときに次へ渡すものを決める */
  const walk = (
    viewW: number,
    mode: 'pick' | 'view',
    steps: readonly { tf: Tf; touch?: (z: BarsZoom, tf: Tf) => BarsZoom }[],
  ) => {
    let kept: KeptView | null = null;
    const seen: BarsZoom[] = [];
    for (const { tf, touch } of steps) {
      const at: BarsZoom = kept
        ? carriedView(kept, tf.entry, tf.n, viewW)
        : startView(mode, tf.entry, tf.entry, tf.n, viewW);
      const now = touch ? touch(at, tf) : at;
      const x = (tf.entry + 0.5) * now.pitch - now.scroll;
      kept = keptAfter(kept, at, now, { time: 0, x });
      seen.push(at);
    }
    return seen;
  };
  const same = (a?: BarsZoom, b?: BarsZoom) => {
    expect(a?.pitch).toBeCloseTo(b?.pitch ?? Number.NaN, 9);
    expect(a?.scroll).toBeCloseTo(b?.scroll ?? Number.NaN, 6);
  };
  const DAYS: Tf[] = [
    { entry: 53, n: 60 },
    { entry: 18, n: 22 },
    { entry: 3, n: 5 },
    { entry: 53, n: 103 },
  ];

  it('本人が変えていなければ、日足を何度通っても 4 時間足は初めの範囲と位置', () => {
    for (const w of [252, 285, 560, 900, 1200])
      for (const mode of ['pick', 'view'] as const)
        for (const d of DAYS) {
          const z = walk(w, mode, [{ tf: H4 }, { tf: d }, { tf: H4 }, { tf: d }, { tf: H4 }]);
          same(z[0], startView(mode, H4.entry, H4.entry, H4.n, w));
          same(z[2], z[0]);
          same(z[4], z[0]);
          // 日足は窓が余れば埋める
          expect(z[1]?.pitch).toBeCloseTo(fitPitch(startPitch(w), d.n, w), 9);
        }
  });

  it('4 時間足が無くて日足から始まっても、4 時間足は初めの幅', () => {
    for (const w of [285, 900])
      for (const d of DAYS)
        expect(walk(w, 'view', [{ tf: d }, { tf: H4 }])[1]?.pitch).toBeCloseTo(startPitch(w), 9);
  });

  it('本人が変えた幅は引き継ぎ、日足の窓を埋めた幅では上書きしない', () => {
    const to = (pitch: number) => (z: BarsZoom, tf: Tf) => zoomAt(z, pitch, 100, tf.n, 285);
    const d = DAYS[1] as Tf;
    const z = walk(285, 'view', [{ tf: H4, touch: to(6) }, { tf: d }, { tf: H4 }]);
    expect(z[1]?.pitch).toBeCloseTo((285 - 24) / 22, 9);
    expect(z[2]?.pitch).toBeCloseTo(6, 9);
    // 日足で変えた幅は、4 時間足へ
    const y = walk(285, 'view', [{ tf: H4 }, { tf: d, touch: to(16) }, { tf: H4 }]);
    expect(y[2]?.pitch).toBeCloseTo(16, 9);
  });

  it('日足で横へ動かしただけなら、幅は初めのまま・位置は動かした所', () => {
    const pan = (z: BarsZoom): BarsZoom => ({ ...z, scroll: z.scroll - 40 });
    const d = { entry: 100, n: 200 };
    const z = walk(285, 'view', [{ tf: H4 }, { tf: d, touch: pan }, { tf: H4 }]);
    expect(z[2]?.pitch).toBeCloseTo(startPitch(285), 9);
    expect(z[2]?.scroll).toBeCloseTo((z[0]?.scroll ?? 0) - 40, 6);
  });

  it('初めの範囲は「−」の下限より狭くならない（足が窓よりわずかに多いとき）', () => {
    for (let n = 1; n <= 400; n++)
      for (const w of [252, 285, 560, 900])
        expect(startView('view', 0, 0, n, w).pitch).toBeGreaterThanOrEqual(minPitch(n, w) - 1e-9);
  });
});

describe('広げる・縮める（AC-4・AC-5）', () => {
  it('手計算の例: 8px・位置 800・x 100 を 2 倍 → 16px・位置 1700（足 112.5 が同じ所）', () => {
    expect(zoomAt({ pitch: 8, scroll: 800 }, 16, 100, N, W)).toEqual({ pitch: 16, scroll: 1700 });
  });

  it('性質: 端に当たらない限り、中心の時刻は動かない。範囲の外へは出ない', () => {
    const r = rng(441);
    let free = 0;
    for (let i = 0; i < 2000; i++) {
      const n = 5 + Math.floor(r() * 400);
      const pitch = clampPitch(2 + r() * 30, n, W);
      const max = Math.max(0, plotWidthOf(n, pitch) - W);
      const z = { pitch, scroll: r() * max };
      const x = r() * W;
      const next = zoomAt(z, pitch * (0.3 + r() * 3), x, n, W);
      const nextMax = Math.max(0, plotWidthOf(n, next.pitch) - W);
      expect(next.scroll).toBeGreaterThanOrEqual(0);
      expect(next.scroll).toBeLessThanOrEqual(nextMax + 1e-9);
      expect(next.pitch).toBeGreaterThanOrEqual(minPitch(n, W));
      expect(next.pitch).toBeLessThanOrEqual(PITCH_MAX);
      if (next.scroll > 0 && next.scroll < nextMax) {
        free++;
        expect(timeAt(next, x)).toBeCloseTo(timeAt(z, x), 6);
      }
    }
    expect(free).toBeGreaterThan(500);
  });

  it('＋ の後に − で元に戻る（端に当たらないとき）', () => {
    const z = { pitch: 8, scroll: 900 };
    const back = zoomAt(zoomAt(z, 8 * ZOOM_STEP, 130, N, W), 8, 130, N, W);
    expect(back.pitch).toBeCloseTo(8, 9);
    expect(back.scroll).toBeCloseTo(900, 9);
  });

  it('ボタンの中心: 見えている選んだ足 → 見えているエントリー → 窓の中央', () => {
    const z = { pitch: 8, scroll: 800 };
    expect(zoomAnchor(z, W, [105, 110])).toBe(44);
    expect(zoomAnchor(z, W, [3, 110])).toBe(84);
    expect(zoomAnchor(z, W, [null, 3])).toBe(W / 2);
  });

  it('時間足を替えた後: 同じ時刻の足を同じ横の位置へ', () => {
    const s = scrollForBar(120, 90, N, W, 8);
    expect(120.5 * 8 - s).toBe(90);
    expect(scrollForBar(0, 90, N, W, 8)).toBe(0);
  });
});

describe('ピンチとホイール', () => {
  const t = (clientX: number, clientY = 0) => ({ clientX, clientY });
  it('始めたときに指の間にあった時刻が、今の指の間に来る（2 本のまま動かすと図も動く）', () => {
    const start = { pitch: 8, scroll: 800 };
    const from = pinchOf(t(100), t(160), 10);
    expect(from).toEqual({ gap: 60, x: 120 });
    const now = pinchOf(t(90), t(210), 10);
    const z = pinchZoom(start, from, now, N, W);
    expect(z.pitch).toBe(16);
    expect(timeAt(z, now.x)).toBeCloseTo(timeAt(start, from.x), 9);
  });

  it('途中のコマの細かさによらず、最後の形は指の位置だけで決まる', () => {
    const start = { pitch: 8, scroll: 800 };
    const from = pinchOf(t(100), t(200), 0);
    const last = pinchOf(t(60), t(240), 0);
    let z = start;
    for (let i = 1; i <= 30; i++)
      z = pinchZoom(start, from, pinchOf(t(100 - (40 * i) / 30), t(200 + (40 * i) / 30), 0), N, W);
    expect(z.pitch).toBeCloseTo(pinchZoom(start, from, last, N, W).pitch, 9);
  });

  it('重なった指でも倍率は飛ばない', () => {
    expect(pinchOf(t(100), t(100), 0).gap).toBe(24);
  });

  it('ホイール: 上 = 広げる・下 = 縮める・1 回の量を抑える・行の単位も同じ向き', () => {
    expect(wheelFactor(-10, 0)).toBeGreaterThan(1);
    expect(wheelFactor(10, 0)).toBeLessThan(1);
    expect(wheelFactor(5000, 0)).toBe(wheelFactor(120, 0));
    expect(wheelFactor(3, 1)).toBeLessThan(1);
    expect(wheelFactor(7, 0) * wheelFactor(-7, 0)).toBeCloseTo(1, 12);
  });
});

describe('印の重なり（4 時間足でイン・決済が同じ足）', () => {
  it('同じ足は 1 枚「イン・決済」・離れていれば 2 枚', () => {
    expect(
      markTagsOf([
        { kind: 'exit', x: 100 },
        { kind: 'entry', x: 100 },
      ]).map((g) => g.text),
    ).toEqual(['イン・決済']);
    expect(
      markTagsOf([
        { kind: 'entry', x: 40 },
        { kind: 'exit', x: 200 },
      ]).map((g) => [g.text, g.x]),
    ).toEqual([
      ['イン', 40],
      ['決済', 200],
    ]);
  });

  it('性質: 札は重ならず、印の種類は 1 つも消えない', () => {
    const r = rng(7);
    for (let i = 0; i < 500; i++) {
      const marks = Array.from({ length: 1 + Math.floor(r() * 6) }, (_, k) => ({
        kind: k === 0 ? ('exit' as const) : ('entry' as const),
        x: r() * 300,
      }));
      const tags = markTagsOf(marks);
      for (let k = 1; k < tags.length; k++) {
        const [a, b] = [tags[k - 1], tags[k]];
        if (!a || !b) continue;
        expect(b.x - b.width / 2).toBeGreaterThanOrEqual(a.x + a.width / 2);
      }
      expect(new Set(tags.flatMap((g) => g.kinds))).toEqual(new Set(marks.map((m) => m.kind)));
      for (const g of tags) expect(g.width).toBe(markTagWidth(g.text));
    }
  });

  it('三角: 縦にも横にも重なるときだけ、イン = 左・決済 = 右へずらす', () => {
    const e = { kind: 'entry' as const, x: 100, top: 50, bottom: 60 };
    const x = { kind: 'exit' as const, x: 100, top: 52, bottom: 62 };
    const [a, b] = glyphXs([e, x]) as [number, number];
    expect(b - a).toBeGreaterThanOrEqual(MARK_TRI_W);
    expect((a + b) / 2).toBe(100);
    expect(glyphXs([e, { ...x, top: 90, bottom: 100 }])).toEqual([100, 100]);
    expect(glyphXs([e])).toEqual([100]);
  });
});

// 全画面を開く・閉じる・向きを変える（#447・設計書 C135 の R1〜R3。E の番号は Issue の例の表）。時間足の切り替え（keptAfter）と同じ「本人が変えたものだけを引き継ぐ」
describe('見える幅が変わったときの見え方', () => {
  const N1 = 400;
  const ENTRY = 180;
  const EXIT = 190;
  const start = (viewW: number) => startView('pick', ENTRY, EXIT, N1, viewW);
  const first = (viewW: number): BarsLook => {
    const at = start(viewW);
    return { viewW, kept: null, shown: at, at };
  };
  /** 時刻 = 足の番号。基準は見えていればエントリー、無ければ窓の中央の足 */
  const anchor = (l: BarsLook) => {
    const x = (ENTRY + 0.5) * l.at.pitch - l.at.scroll;
    const i = x >= 0 && x <= l.viewW ? ENTRY : Math.floor((l.at.scroll + l.viewW / 2) / l.at.pitch);
    return { time: i, x: (i + 0.5) * l.at.pitch - l.at.scroll };
  };
  const to = (l: BarsLook, viewW: number, n = N1, from = start) =>
    refit(l, viewW, n, { at: anchor(l), indexOf: (t) => (t < n ? t : null), start: from });
  const moved = (l: BarsLook, at: BarsZoom): BarsLook => ({ ...l, at });
  const range = (l: BarsLook) => [l.at.scroll / l.at.pitch, (l.at.scroll + l.viewW) / l.at.pitch];

  it('E1・E2: 何も変えていなければ、その幅の初めの見え方で開き、閉じると開く前とまったく同じ', () => {
    const page = first(260);
    const wide = to(page, 1280);
    expect(wide.at).toEqual(start(1280));
    expect(wide.kept).toBeNull();
    expect(to(page, 260)).toBe(page);
    expect(to(wide, 260).at).toEqual(page.at);
  });

  it('E3: 範囲を変えていれば（足 170〜199 の 30 本）、広い幅でも同じ 30 本。閉じると元のまま', () => {
    const pitch = 260 / 30;
    const page = moved(first(260), { pitch, scroll: 170 * pitch });
    const wide = to(page, 780);
    expect(wide.at.pitch).toBeCloseTo(pitch * 3, 9);
    expect(range(wide)[0]).toBeCloseTo(170, 6);
    expect(range(wide)[1]).toBeCloseTo(200, 6);
    const back = to(wide, 260);
    expect(back.at.pitch).toBeCloseTo(page.at.pitch, 9);
    expect(back.at.scroll).toBeCloseTo(page.at.scroll, 6);
  });

  it('横へ動かしただけなら、幅はその幅の初めの幅で、基準の足が同じ割合の位置', () => {
    const base = first(260);
    const page = moved(base, { ...base.at, scroll: base.at.scroll + 40 });
    const wide = to(page, 1300);
    expect(wide.at.pitch).toBe(start(1300).pitch);
    expect(anchor(wide).time).toBe(ENTRY);
    expect(anchor(wide).x).toBeCloseTo(anchor(page).x * 5, 6);
  });

  it('E4・E5: 幅の上限で切れるときは基準の足が同じ割合の位置に残り、元の見え方から計算し直すので戻せば元のまま', () => {
    const page = moved(first(300), { pitch: 20, scroll: 173 * 20 });
    const wide = to(page, 1200);
    expect(wide.at.pitch).toBe(PITCH_MAX);
    expect(anchor(wide).x / 1200).toBeCloseTo(anchor(page).x / 300, 9);
    expect(to(page, 300).at).toEqual({ pitch: 20, scroll: 173 * 20 });
    // 切れた 32px からでも、引き継ぐ幅（80px）は切らずに持っているので 20px に戻る
    expect(to(wide, 300).at.pitch).toBeCloseTo(20, 9);
    expect(to(wide, 300).at.scroll).toBeCloseTo(173 * 20, 6);
  });

  it('足の少ない日足で窓を埋めた幅は、行き来しても引き継がない', () => {
    // 時間足の切り替えで引き継いだもの（幅は変えていない）を持って、24 本の日足を開いた
    const kept: KeptView = { time: 12, x: 100, pitch: null };
    const at = carriedView(kept, 12, 24, 300);
    const page: BarsLook = { viewW: 300, kept, shown: at, at };
    const wide = to(page, 900, 24);
    expect(wide.kept).toEqual({ time: 12, x: 300, pitch: null });
    expect(to(wide, 300, 24).kept).toEqual(kept);
  });

  it('引き継ぐ時刻が足の並びに無ければ初めの見え方・幅 0 では動かさない', () => {
    const page = moved(first(260), { pitch: 9, scroll: 1500 });
    const lost = refit(page, 600, N1, { at: anchor(page), indexOf: () => null, start });
    expect([lost.at, lost.kept]).toEqual([start(600), null]);
    expect(to(page, 0)).toBe(page);
  });

  it('性質: 範囲を変えた後は、上限・下限にも端にも掛からなければ、見えている最初と最後の足が同じ', () => {
    const next = rng(447);
    let checked = 0;
    for (let k = 0; k < 500; k++) {
      const [a, b] = [200 + next() * 800, 200 + next() * 1600];
      const pitch = clampPitch(2 + next() * 20, N1, a);
      const scroll = Math.max(0, plotWidthOf(N1, pitch) - a) * next();
      const page = moved(first(a), { pitch, scroll });
      const wide = to(page, b);
      expect(Number.isFinite(wide.at.pitch) && Number.isFinite(wide.at.scroll)).toBe(true);
      expect(wide.at.scroll).toBeGreaterThanOrEqual(0);
      const free = (pitch * b) / a;
      if (free > PITCH_MAX || free < minPitch(N1, b) || N1 * pitch < a) continue;
      if (Math.abs(wide.at.pitch - free) > 1e-9) continue;
      checked++;
      // 右端の余白（EDGE）の分だけ寄ることがある
      expect(Math.abs((range(wide)[0] as number) - (range(page)[0] as number))).toBeLessThan(3);
    }
    expect(checked).toBeGreaterThan(200);
  });
});
