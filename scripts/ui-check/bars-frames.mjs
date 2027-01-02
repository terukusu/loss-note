// 当時の足のチャートの時間足の切り替えと時間の範囲の手順（#441・設計書 C131）。取引の詳細（T-D7）・答えの画面（T-A16）・編集（T-E12）が
// 同じものを使う（3 つの画面で操作が同じ）。
// - 開いたときは 4 時間足（短い取引 = イン・決済が同じ足 → 札は 1 枚「イン・決済」）。切り替えの 5 つが 1 行・当たり 44px
// - 初めての時間足: 影の動き → 同じ大きさの図に替わる（下の欄の上端が動かない・イン の横の位置が残る）。取れない時間足は理由の 1 行
// - 前からの取引（5 分足だけ）は、開くと 4 時間足を作って替わる
// - 時間の範囲: − ＋ 戻すのボタン・キー・Ctrl + ホイール・本物の 2 本指（CDP の Input.dispatchTouchEvent）。指の間の時刻が指の間に
//   残る・ページは拡大しない・LC は変わらない。1 本の指の横は図だけ・縦はページだけが動く。長押し・クリックで LC（詳細は押すと読み出し）
// - 入れた LC は時間足を替えても変わらない（答え・編集）
// - 時間の範囲のボタンは図に重ねず、時間足の行と入れ替わる（高さは同じ・右端で閉じる）。広げた端でも日付が 1 つ以上・取引が窓の外に
//   出たら ［取引 ›］ で戻る・狭い所に「−1R」を出さない・知らせは時刻の帯の 1 行・読み出しは図の中（デザインレビューの直し）
// - 日足が数本しか無い取引は足を広げて窓を埋める。取れる時間足が 1 つだけの取引は列の代わりに「5分足」
// --shots は <画面>-frames-4h / -making / -15m / -1h / -1d / -none / -zoom / -wide / -narrow / -away / -lc / -few / -few5 / -one と、
// ピンチの途中の連番 -pinch-0〜5

import { join } from 'node:path';
import { crossByTouch, pickByCross } from './bars-cross.mjs';
import { measure, opts, settle, setupContext, TAP, THEMES } from './base.mjs';
import { frameDocOf, frameSummaryOf, installFakeApi, REVIEW_S1 } from './fixtures.mjs';

export async function barsFramesStep(kit, { prefix, trade, url, below, pick }) {
  const { browser, base, signedIn, expectEq } = kit;
  const SEC = `#${prefix}-bars`;
  const SURF = `${SEC}-surface`;
  const seen = [];
  const notes = [];
  const near = (a, b, by, what) => {
    if (!(Math.abs(a - b) <= by)) throw new Error(`${what}: ${a} と ${b} の差が ${by} を超える`);
  };

  for (const [w, h] of [
    [360, 780],
    [390, 844],
    [844, 390],
    [1440, 900],
  ])
    for (const theme of THEMES) {
      const touch = w < 1024;
      const tag = `${prefix} ${w}×${h} ${theme}`;
      const c = await browser.newContext({
        viewport: { width: w, height: h },
        storageState: signedIn,
        hasTouch: touch,
      });
      await setupContext(c, theme);
      const [d4, d1h] = [frameDocOf('4h'), frameDocOf('1h')];
      const old = frameDocOf('5m', { source: 'TradingView' });
      const now = { ...trade, id: 'fr-now', bars: frameSummaryOf(d4) };
      const before = {
        ...trade,
        id: 'fr-old',
        createdAt: trade.createdAt + 1,
        bars: frameSummaryOf(old),
      };
      const [few, few5] = [
        frameDocOf('1d', { before: 20, after: 1 }),
        frameDocOf('1d', { before: 3, after: 1 }),
      ];
      const plain = (id, doc, k) => ({
        ...trade,
        id,
        createdAt: trade.createdAt + k,
        bars: frameSummaryOf(doc),
      });
      const gone = { '15m': 'noSymbol', '1h': 'noSymbol', '4h': 'noSymbol', '1d': 'noSymbol' };
      let release = () => {};
      let wait = null;
      const make = async (tf) => {
        if (wait) await wait;
        return { doc: frameDocOf(tf) };
      };
      const fake = await installFakeApi(c, {
        trades: [
          ...REVIEW_S1,
          now,
          before,
          plain('fr-few', d4, 2),
          plain('fr-few5', d4, 3),
          plain('fr-one', old, 4),
        ],
        bars: { 'fr-now': d4, 'fr-old': old, 'fr-few': d4, 'fr-few5': d4, 'fr-one': old },
        frames: {
          'fr-now': { docs: { '1h': d1h }, none: { '5m': 'noBars' }, make },
          'fr-old': { docs: {}, none: {}, make },
          'fr-few': { docs: { '1d': few }, none: {}, make },
          'fr-few5': { docs: { '1d': few5 }, none: {}, make },
          'fr-one': { docs: {}, none: gone, make },
        },
      });
      const p = await c.newPage();
      const errors = [];
      p.on('pageerror', (e) => errors.push(e.message));
      const tab = (tf) => p.locator(`${SEC} .bars__frametab[data-frame="${tf}"]`);
      const look = async (what) => {
        await settle(p);
        const m = await measure(p, w <= 390, TAP);
        const bad = [
          ...(m.h > 0 ? [`横 ${m.h}px`] : []),
          ...m.small.map((x) => `当たり<44 ${x}`),
          ...m.clipped.map((x) => `はみ出し ${x}`),
        ];
        if (bad.length > 0) throw new Error(`${tag} ${what}: ${bad.join(' / ')}`);
        seen.push(what);
      };
      const center = () =>
        p.evaluate((q) => document.querySelector(q).scrollIntoView({ block: 'center' }), SEC);
      const shot = async (slug, still = true) => {
        if (!opts.shots) return;
        if (still) {
          await settle(p);
          await center();
        }
        await p.screenshot({
          path: join(opts.shots, `${w}x${h}-${theme}-${prefix}-frames-${slug}.png`),
        });
      };
      const until = (fn, arg, what) =>
        p.waitForFunction(fn, arg, { timeout: 8000 }).catch(() => {
          throw new Error(`${tag} ${what}: 替わらない`);
        });
      /** 図の今の形: 1 本の幅・スクロール・見える幅・イン の足と横の位置・札・三角 */
      const geo = () =>
        p.evaluate((q) => {
          const el = document.querySelector(q);
          const r = el.getBoundingClientRect();
          const plot = el.querySelector('.bars__plot');
          const n = Number(el.getAttribute('data-count'));
          const pitch = Number(el.getAttribute('data-pitch'));
          const e = el.querySelector('[data-mark="entry"]');
          const i = e ? Number(e.getAttribute('data-index')) : null;
          return {
            left: r.left,
            top: r.top,
            h: r.height,
            viewW: el.clientWidth - 52,
            scroll: el.scrollLeft,
            pitch,
            n,
            entry: i,
            entryX: i === null ? null : (i + 0.5) * pitch - el.scrollLeft,
            drawn: plot ? plot.querySelectorAll('.bars__bar').length : 0,
            times: [...el.querySelectorAll('.bars__time')].map((t) => t.textContent),
            // 図の外へ出た・互いに重なった文字（時刻の目盛りとイン / 決済の札・［取引 ›］）
            crowd: (() => {
              const box = [
                ...el.parentElement.querySelectorAll(
                  '.bars__time, .bars__mtag rect, .bars__backpill',
                ),
              ].map((t) => t.getBoundingClientRect());
              return box.filter((a, i) =>
                box.some((b, j) => i < j && a.left < b.right - 1 && b.left < a.right - 1),
              ).length;
            })(),
            tags: [...el.querySelectorAll('.bars__mtag')].map((t) => t.textContent),
          };
        }, SURF);
      const topOf = () =>
        p.evaluate(
          ([a, b]) =>
            Math.round(
              document.querySelector(a).getBoundingClientRect().top -
                document.querySelector(b).getBoundingClientRect().top,
            ),
          [below, SEC],
        );
      const shown = (tf) =>
        until(
          ([q, t]) =>
            document.querySelector(
              `${q} .bars__frametab[data-frame="${t}"][aria-pressed="true"]`,
            ) && document.querySelector(`${q}-surface`),
          [SEC, tf],
          `${tf} を表示`,
        );
      /** 時刻の帯: 日付が 1 つ以上・文字どうしが重ならない */
      const dated = (g, what) => {
        if (!g.times.some((t) => t.includes('/')))
          throw new Error(`${tag} ${what}: 日付の目盛りが無い（${g.times.join(' ')}）`);
        expectEq(g.crowd, 0, `${tag} ${what}: 時刻の帯の重なり（${JSON.stringify(g)}）`);
      };
      /** 図の中の読み出しが枠に収まり、LC に入る値が 1 つ太い。フォーカスの枠は四辺が見える */
      const readoutIn = async () => {
        const r = await p.evaluate((q) => {
          const e = document.querySelector(`${q} .bars__readout`);
          if (!e) return null;
          const a = e.getBoundingClientRect();
          const f = document.querySelector(`${q} .bars__frame`).getBoundingClientRect();
          return {
            ok: a.left >= f.left && a.right <= f.right && e.scrollWidth <= e.clientWidth + 1,
            lc: e.querySelectorAll('.bars__readlc').length,
          };
        }, SEC);
        if (r) expectEq(`${r.ok} ${r.lc}`, 'true 1', `${tag} 読み出しが図の中・LC の値`);
      };
      const lc = () => (pick ? p.locator('#record-lc').inputValue() : null);

      try {
        // 作る返事は、開く前から止めておく（取引の詳細は、含み損益の計算が開いてすぐ 15 分足を作り始める。#445）
        wait = new Promise((ok) => {
          release = ok;
        });
        await p.goto(`${base}${url('fr-now')}`);
        await p.locator(SURF).waitFor({ timeout: 15000 });
        await settle(p);
        // 開いた所: 4 時間足・切り替えは 5 つで 1 行・同じ足のイン・決済は札 1 枚
        const tabs = await p.locator(`${SEC} .bars__frametab`).evaluateAll((es) =>
          es.map((e) => {
            const r = e.getBoundingClientRect();
            return {
              t: e.textContent,
              on: e.getAttribute('aria-pressed') === 'true',
              top: Math.round(r.top),
              ok: r.height >= 43.5 && r.left >= 0 && r.right <= innerWidth,
            };
          }),
        );
        expectEq(tabs.map((t) => t.t).join(), '5分,15分,1時間,4時間,日足', `${tag} 切り替え`);
        expectEq(
          tabs
            .filter((t) => t.on)
            .map((t) => t.t)
            .join(),
          '4時間',
          `${tag} 初めの時間足`,
        );
        expectEq(new Set(tabs.map((t) => t.top)).size, 1, `${tag} 切り替えは 1 行`);
        expectEq(
          tabs.every((t) => t.ok),
          true,
          `${tag} 切り替えの高さと窓の中`,
        );
        const g0 = await geo();
        expectEq(g0.tags.join(), 'イン・決済', `${tag} 同じ足の札`);
        // 初めの範囲: 流れが分かる本数（狭い図は 90〜100 本・広い図はもっと）・取引が窓の中・前に指標の助走の足
        const count = g0.viewW / g0.pitch;
        if (!(count >= 90 && (g0.viewW > 285 || count <= 100)))
          throw new Error(`${tag} 初めに見える本数 ${count}`);
        if (!(g0.entryX > g0.viewW * 0.3 && g0.entryX < g0.viewW && g0.entry >= 300))
          throw new Error(`${tag} 初めの位置: ${JSON.stringify(g0)}`);
        if (theme === THEMES[0]) notes.push(`${w}×${h} は初めに ${Math.round(count)} 本`);
        const top = await topOf();
        await look('4 時間足');
        await shot('4h');

        // 保有の区間が狭い所に「−1R」を出さない（LC の札が言う）・選んだ時間足の列と拡大のボタンは離れている
        expectEq(await p.locator(`${SEC} .bars__bandtag`).count(), 0, `${tag} 狭い帯の札`);
        const apart = await p.evaluate((q) => {
          const r = (s) => document.querySelector(s).getBoundingClientRect();
          return r(`${q}-zoom`).left - r(`${q}-frames`).right;
        }, SEC);
        if (!(apart >= 8)) throw new Error(`${tag} 時間足の列とボタンの間 ${apart}px`);

        // 初めての時間足: 動く影 → 図。下の欄は動かず、イン の横の位置が残る
        await tab('15m').click();
        await until((q) => document.querySelector(`${q} .wait__candles--moving`), SEC, '影の動き');
        expectEq(await topOf(), top, `${tag} 取っている間の下の欄`);
        await look('取っている間');
        await shot('making');
        release();
        wait = null;
        await shown('15m');
        await settle(p);
        const g15 = await geo();
        near(g15.entryX, g0.entryX, 1, `${tag} 15 分足に替えた後のイン の横の位置`);
        expectEq(await topOf(), top, `${tag} 15 分足の下の欄`);
        dated(g15, '15 分足');
        await look('15 分足');
        await shot('15m');
        for (const tf of ['1h', '1d']) {
          await tab(tf).click();
          await shown(tf);
          await settle(p);
          near((await geo()).entryX, g0.entryX, 1, `${tag} ${tf} のイン の横の位置`);
          dated(await geo(), tf);
          await look(tf);
          await shot(tf);
        }
        expectEq(
          fake.framePuts.map((x) => x.tf).join(),
          '15m,1d',
          `${tag} 作る要求（保存してある 1 時間足は送らない）`,
        );
        // 取れない時間足: 理由の 1 行・図は今のまま
        await tab('5m').click();
        await until((q) => document.querySelector(`${q} .bars__note`), SEC, '理由');
        expectEq(await tab('1d').getAttribute('aria-pressed'), 'true', `${tag} 図は今のまま`);
        expectEq(await topOf(), top, `${tag} 理由を出した下の欄`);
        // 知らせは時刻の帯の 1 行（足を隠さない）
        const note = await p.evaluate((q) => {
          const n = document.querySelector(`${q} .bars__note span`).getBoundingClientRect();
          const s = document.querySelector(`${q}-surface`).getBoundingClientRect();
          return { h: n.height, up: s.bottom - n.top, over: n.right - s.right };
        }, SEC);
        if (!(note.h <= 28 && note.up <= 30 && note.over <= 0))
          throw new Error(`${tag} 知らせの位置: ${JSON.stringify(note)}`);
        await look('取れない時間足');
        await shot('none');
        await tab('4h').click();
        await shown('4h');
        await settle(p);

        // 時間の範囲のボタン
        await p.locator(`${SEC}-zoom`).click();
        await p.locator(`${SEC}-zoompad`).waitFor();
        expectEq(await p.locator(`${SEC} .bars__frametab`).count(), 0, `${tag} 行の入れ替わり`);
        expectEq(await topOf(), top, `${tag} 時間の範囲を開いた下の欄`);
        const over = await p.evaluate((q) => {
          // 見えるもの（アイコン）で比べる。広い形の当たりの 44px は、図の上の余白に数 px かかる
          const a = document.querySelector(`${q}-zoompad svg`).getBoundingClientRect();
          const b = document.querySelector(`${q}-surface`).getBoundingClientRect();
          return a.top < b.bottom - 1 && b.top < a.bottom - 1;
        }, SEC);
        expectEq(over, false, `${tag} ボタンが図に重ならない`);
        await shot('zoom');
        const pad = p.locator(`${SEC}-zoompad button`);
        await look('時間の範囲のボタン');
        await pad.nth(0).click();
        await pad.nth(0).click();
        await settle(p);
        const wide = await geo();
        if (!(wide.pitch < g0.pitch && wide.drawn > g0.drawn))
          throw new Error(`${tag} 広げた: ${JSON.stringify(wide)}`);
        dated(wide, '広げた');
        await look('広げた');
        await shot('wide');
        await pad.nth(2).click();
        for (let i = 0; i < 2; i++) await pad.nth(1).click();
        await settle(p);
        const zoomed = await geo();
        near(zoomed.pitch, g0.pitch * 2.25, 0.01, `${tag} ＋ 2 回の幅`);
        await look('せばめた');
        await shot('narrow');
        await pad.nth(2).click();
        await settle(p);
        const reset = await geo();
        near(reset.pitch, g0.pitch, 0.001, `${tag} 初めの範囲の幅`);
        near(reset.scroll, g0.scroll, 1, `${tag} 初めの範囲の位置`);
        await p.locator(`${SEC}-zoom`).click();
        await tab('4h').waitFor();
        // 取引が窓の外へ出たら ［取引 ›］。押すと戻る
        expectEq(await p.locator(`${SEC}-back`).count(), 0, `${tag} 見えている間は出さない`);
        await p.evaluate((q) => {
          document.querySelector(q).scrollLeft = 0;
        }, SURF);
        await p.locator(`${SEC}-back`).waitFor();
        await settle(p);
        const off = await geo();
        dated(off, '取引が窓の外');
        await look('取引が窓の外');
        await shot('away');
        await p.locator(`${SEC}-back`).click();
        await settle(p);
        const home = await geo();
        if (!(home.entryX > 0 && home.entryX < home.viewW))
          throw new Error(`${tag} 取引の所へ戻る: ${JSON.stringify(home)}`);
        expectEq(await p.locator(`${SEC}-back`).count(), 0, `${tag} 戻った後`);
        // キー
        await p.locator(SURF).focus();
        await p.keyboard.press('+');
        await until(
          ([q, v]) => Number(document.querySelector(q).getAttribute('data-pitch')) > v + 0.1,
          [SURF, g0.pitch],
          '＋ のキー',
        );
        await p.keyboard.press('0');
        await until(
          ([q, v]) =>
            Math.abs(Number(document.querySelector(q).getAttribute('data-pitch')) - v) < 0.01,
          [SURF, g0.pitch],
          '0 のキー',
        );

        const lc0 = await lc();
        if (!touch) {
          // Ctrl + ホイール: ポインタの下の時刻が残る。Ctrl なしは図の大きさを変えない
          await center();
          const g = await geo();
          const x = 180;
          await p.mouse.move(g.left + x, g.top + 90);
          const at = (z) => (z.scroll + x) / z.pitch;
          await p.keyboard.down('Control');
          for (let i = 0; i < 4; i++) await p.mouse.wheel(0, -100);
          await p.keyboard.up('Control');
          await settle(p);
          const z = await geo();
          if (!(z.pitch > g.pitch * 1.5)) throw new Error(`${tag} ホイール: 幅 ${z.pitch}`);
          near(at(z), at(g), 0.5, `${tag} ホイールの中心の足`);
          await p.mouse.wheel(0, 60);
          await settle(p);
          near((await geo()).pitch, z.pitch, 0.001, `${tag} Ctrl なしのホイール`);
          await p.locator(SURF).focus();
          await p.keyboard.press('0');
          await settle(p);
        } else {
          const cdp = await c.newCDPSession(p);
          const send = (type, pts) =>
            cdp.send('Input.dispatchTouchEvent', {
              type,
              touchPoints: pts.map(([x, y], id) => ({ x, y, id })),
            });
          await center();
          await settle(p);
          const g = await geo();
          const y = g.top + g.h / 2 - 10;
          const mid = g.left + g.viewW * 0.45;
          const at = (z, x) => (z.scroll + x - z.left) / z.pitch;
          const page0 = await p.evaluate(() => scrollY);
          // 2 本の指で広げる: 途中のコマごとに、指の間の足が指の間に残る
          await send('touchStart', [
            [mid - 30, y],
            [mid + 30, y],
          ]);
          const N = 24;
          let slip = 0;
          for (let i = 1; i <= N; i++) {
            const d = 30 + (60 * i) / N;
            await send('touchMove', [
              [mid - d, y],
              [mid + d, y],
            ]);
            if (i % 4 === 0) {
              await p.evaluate(
                () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))),
              );
              const z = await geo();
              slip = Math.max(slip, Math.abs(at(z, mid) - at(g, mid)) * z.pitch);
              if (theme === THEMES[0] && w <= 390) await shot(`pinch-${i / 4 - 1}`, false);
            }
          }
          await send('touchEnd', []);
          await settle(p);
          const z = await geo();
          near(z.pitch, g.pitch * 3, 0.2, `${tag} 指の間隔 3 倍の幅`);
          if (!(slip <= 2)) throw new Error(`${tag} 途中で指の間の足が ${slip}px ずれる`);
          expectEq(await p.evaluate(() => visualViewport.scale), 1, `${tag} ページは拡大しない`);
          expectEq(await p.evaluate(() => scrollY), page0, `${tag} ピンチでページは動かない`);
          expectEq(await lc(), lc0, `${tag} ピンチで LC は変わらない`);
          await look('ピンチの後');
          // 縮める（端まで縮めても足が窓から消えない）
          await send('touchStart', [
            [mid - 90, y],
            [mid + 90, y],
          ]);
          for (let i = 1; i <= 12; i++)
            await send('touchMove', [
              [mid - 90 + 6 * i, y],
              [mid + 90 - 6 * i, y],
            ]);
          await send('touchEnd', []);
          await settle(p);
          const s = await geo();
          if (!(s.pitch < z.pitch && s.drawn > 0))
            throw new Error(`${tag} 縮めた: ${JSON.stringify(s)}`);
          // 1 本の指: 横は図だけ・縦はページだけ
          const drag = async (dx, dy) => {
            await center();
            await settle(p);
            const a = await geo();
            const [x0, y0] = [a.left + a.viewW * 0.5, a.top + a.h / 2 - 10];
            const from = { chart: a.scroll, page: await p.evaluate(() => scrollerTop()) };
            await send('touchStart', [[x0, y0]]);
            for (let i = 1; i <= 10; i++)
              await send('touchMove', [[x0 + (dx * i) / 10, y0 + (dy * i) / 10]]);
            await send('touchEnd', []);
            await p.waitForTimeout(300);
            await settle(p);
            const b = await geo();
            return {
              chart: b.scroll - from.chart,
              page: (await p.evaluate(() => scrollerTop())) - from.page,
              pitch: b.pitch - a.pitch,
            };
          };
          // 縦に動くのは窓か、分割の右の列
          await p.evaluate((q) => {
            window.scrollerTop = () => {
              let t = scrollY;
              for (let e = document.querySelector(q)?.parentElement; e; e = e.parentElement)
                t += e.scrollTop;
              return t;
            };
          }, SEC);
          await p.locator(SURF).focus();
          await p.keyboard.press('0');
          await settle(p);
          const hx = await drag(70, 0);
          if (!(Math.abs(hx.chart) > 30 && hx.page === 0 && hx.pitch === 0))
            throw new Error(`${tag} 横に動かす: ${JSON.stringify(hx)}`);
          const vy = await drag(0, -60);
          if (!(vy.page > 20 && vy.chart === 0 && vy.pitch === 0))
            throw new Error(`${tag} 縦に動かす: ${JSON.stringify(vy)}`);
          expectEq(await lc(), lc0, `${tag} 動かしても LC は変わらない`);
          await p.locator(SURF).focus();
          await p.keyboard.press('0');
          await settle(p);
          // 重い端末: CPU を 4 倍遅くして、5 分足に近い本数（15 分足 250 本）をいちばん広げた所から動かす
          if (theme === THEMES[0] && w === 360) {
            await tab('15m').click();
            await shown('15m');
            await settle(p);
            await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
            await center();
            const q = await geo();
            const yy = q.top + q.h / 2 - 10;
            await p.evaluate(() => {
              window.__t = [];
              const tick = (t) => {
                window.__t?.push(t);
                if (window.__t) requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
            });
            await send('touchStart', [
              [mid - 80, yy],
              [mid + 80, yy],
            ]);
            for (let i = 1; i <= 40; i++)
              await send('touchMove', [
                [mid - 80 + 1.5 * i, yy],
                [mid + 80 - 1.5 * i, yy],
              ]);
            await send('touchEnd', []);
            const ts = await p
              .evaluate(() => {
                const t = window.__t;
                window.__t = null;
                return t
                  .slice(1)
                  .map((x, i) => x - t[i])
                  .sort((a, b) => a - b);
              })
              .catch(() => []);
            await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
            const median = ts[Math.floor(ts.length / 2)] ?? 0;
            const p95 = ts[Math.floor(ts.length * 0.95)] ?? 0;
            notes.push(
              `CPU 4 倍遅いときの 1 コマ 中央 ${Math.round(median)}ms・95% ${Math.round(p95)}ms`,
            );
            if (!(median <= 50)) throw new Error(`${tag} ピンチの 1 コマが ${median}ms`);
            await tab('4h').click();
            await shown('4h');
            await p.locator(SURF).focus();
            await p.keyboard.press('0');
            await settle(p);
          }
          await cdp.detach();
        }

        // 十字線の価格が LC に。時間足を替えても LC は同じ
        const g = await geo();
        const k = g.entry - 3;
        const spot = { x: (k + 0.5) * g.pitch - g.scroll, y: 80 };
        // 見るだけの画面も、指は長押しの十字線（C164）
        if (!pick && touch)
          await crossByTouch(p, {
            surface: SURF,
            line: `${SEC} .bars__cross--on`,
            ...spot,
            value: () => p.locator(`${SEC} .bars__readout`).textContent(),
            during: () => shot('cross'),
            tag,
          });
        if (!pick) await p.locator(SURF).click({ position: spot });
        if (pick) {
          const want = String(await pickByCross(p, { surface: SURF, ...spot, touch }));
          await readoutIn();
          await look('押して LC');
          await shot('lc');
          await tab('1h').click();
          await shown('1h');
          await settle(p);
          expectEq(await lc(), want, `${tag} 時間足を替えた後の LC`);
          expectEq(await p.locator(`${SEC} [data-selected]`).count(), 0, `${tag} 選んだ足は外れる`);
        } else {
          await until((q) => document.querySelector(`${q} .bars__readout`), SEC, '読み出し');
          await readoutIn();
          await look('押した足の読み出し');
          await shot('lc');
        }

        // 前からの取引（5 分足だけ）: 開くと 4 時間足を作って替わる。前の足へも戻れる
        fake.framePuts.length = 0;
        await p.goto(`${base}${url('fr-old')}`);
        await shown('4h');
        await settle(p);
        expectEq(fake.framePuts.map((x) => x.tf).join(), '4h', `${tag} 前からの取引の要求`);
        await tab('5m').click();
        await shown('5m');
        await look('前からの 5 分足');
        // 日足が数本しか無い取引: 足を広げて窓を埋める・イン・決済が見える・日付がある
        for (const [id, slug, doc] of [
          ['fr-few', 'few', few],
          ['fr-few5', 'few5', few5],
        ]) {
          await p.goto(`${base}${url(id)}`);
          await shown('4h');
          await tab('1d').click();
          await shown('1d');
          await settle(p);
          const f = await geo();
          expectEq(f.drawn, doc.bars.length, `${tag} ${slug} 足がすべて見える`);
          if (!(f.pitch >= 8 && f.pitch <= 20 && f.entryX > 0 && f.entryX < f.viewW))
            throw new Error(`${tag} ${slug}: ${JSON.stringify(f)}`);
          dated(f, slug);
          await look(`日足 ${doc.bars.length} 本`);
          await shot(slug);
        }
        // 取れる時間足が 1 つだけ: 列の代わりに名前
        await p.goto(`${base}${url('fr-one')}`);
        await p.locator(SURF).waitFor();
        await settle(p);
        expectEq(await p.locator(`${SEC} .bars__frametab`).count(), 0, `${tag} 1 つだけの列`);
        expectEq(await p.locator(`${SEC}-frames`).textContent(), '5分足', `${tag} 1 つだけの名前`);
        await look('時間足が 1 つだけ');
        await shot('one');
        expectEq(fake.barsWrites.length, 0, `${tag} 足の入口へ書かない`);
        expectEq(errors.join(), '', `${tag} ページのエラー`);
      } finally {
        await c.close();
      }
    }
  return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。開くと 4 時間足・5 つが 1 行・同じ足は「イン・決済」・替えてもインの横の位置と下の欄が動かない・取れない理由・ボタンとキーとホイール・本物の 2 本指（指の間の足のずれ 2px 以内・ページの拡大 0・LC は不変）・1 本指の横は図だけ、縦はページだけ・前からの取引は 4 時間足を作る・範囲のボタンは図に重ならず行の高さも同じ・日付が 1 つ以上・取引へ戻る・初めの範囲は狭い図で 90〜100 本・日足 5 本 / 22 本・時間足が 1 つだけ。${notes.join(' / ')}`;
}
