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
  clampPitch,
  fitPitch,
  glyphXs,
  markTagsOf,
  markTagWidth,
  minPitch,
  PITCH_FIT_MAX,
  PITCH_MAX,
  PITCH_MIN,
  pinchOf,
  pinchZoom,
  rescale,
  scrollForBar,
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
    expect(minPitch(65, W)).toBe(4);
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

// 全画面を開く・閉じる・向きを変える（#447・設計書 C135 の R1〜R3）
describe('見えている範囲を保って窓に合わせる', () => {
  const range = (z: BarsZoom, viewW: number) => [z.scroll / z.pitch, (z.scroll + viewW) / z.pitch];
  const look = (pitch: number, scroll: number, viewW: number): BarsLook => ({
    at: { pitch, scroll },
    viewW,
  });

  it('E1: 幅 256px に見えている足 101〜195（95 本）は、幅 1280px でも同じ 95 本（1 本の幅は 5 倍）', () => {
    const pitch = 256 / 95;
    const z = rescale(look(pitch, 101 * pitch, 256), 400, 1280);
    expect(z.pitch).toBeCloseTo(pitch * 5, 9);
    expect(range(z, 1280)[0]).toBeCloseTo(101, 6);
    expect(range(z, 1280)[1]).toBeCloseTo(196, 6);
  });

  it('E2: 大きさが同じなら、見え方はそのまま（同じ値）', () => {
    const from = look(3.7, 123.4, 300);
    expect(rescale(from, 400, 300)).toBe(from.at);
  });

  it('E4・E5: 幅の上限で切れるときは真ん中の足が真ん中に残り、元の見え方から計算し直すので戻せば元のまま', () => {
    // 1 本 20px・見える幅 300px = 15 本（足 100〜114。真ん中は 107.5）→ 80px は上限を越える
    const from = look(20, 2000, 300);
    const wide = rescale(from, 400, 1200);
    expect(wide.pitch).toBe(PITCH_MAX);
    expect((wide.scroll + 600) / wide.pitch).toBeCloseTo(107.5, 9);
    expect(rescale(from, 400, 300)).toEqual({ pitch: 20, scroll: 2000 });
  });

  it('右端を見ていたら右端のまま・足が少なければ窓を埋めて左の端から', () => {
    const at = { pitch: 4, scroll: 400 * 4 - 300 };
    const z = rescale({ at, viewW: 300 }, 400, 900);
    expect(z.scroll + 900).toBeCloseTo(plotWidthOf(400, z.pitch), 6);
    // 日足 24 本
    expect(rescale(look(11, 0, 300), 24, 1200)).toEqual({ pitch: PITCH_MAX, scroll: 0 });
  });

  it('幅 0・壊れた幅では動かさない（NaN を出さない）', () => {
    const from = look(5, 100, 300);
    expect(rescale(from, 400, 0)).toBe(from.at);
    expect(rescale(look(5, 100, 0), 400, 300)).toEqual({ pitch: 5, scroll: 100 });
    expect(rescale(from, 0, 600).scroll).toBe(0);
  });

  it('性質: 幅の上限・下限にも端にも掛からなければ、見えている最初と最後の足が同じ', () => {
    const next = rng(447);
    let kept = 0;
    for (let k = 0; k < 500; k++) {
      const n = 100 + Math.floor(next() * 900);
      const [a, b] = [200 + next() * 800, 200 + next() * 1600];
      const pitch = clampPitch(2 + next() * 20, n, a);
      const scroll = Math.max(0, plotWidthOf(n, pitch) - a) * next();
      const z = rescale({ at: { pitch, scroll }, viewW: a }, n, b);
      expect(Number.isFinite(z.pitch) && Number.isFinite(z.scroll)).toBe(true);
      expect(z.pitch).toBeLessThanOrEqual(PITCH_MAX);
      expect(z.scroll).toBeGreaterThanOrEqual(0);
      const free = (pitch * b) / a;
      if (free > PITCH_MAX || free < minPitch(n, b) || n * pitch < a) continue;
      kept++;
      const [r0, r1] = [range({ pitch, scroll }, a), range(z, b)];
      expect(r1[0]).toBeCloseTo(r0[0] as number, 6);
      expect(r1[1]).toBeCloseTo(r0[1] as number, 6);
    }
    expect(kept).toBeGreaterThan(200);
  });
});
