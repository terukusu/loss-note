// 当時の足のチャートの全画面の手順（#447・設計書 C135）。取引の詳細（T-D8）・答えの画面（T-A17）・編集（T-E13）が同じものを使う。
// - 見出しの行のボタン → 窓いっぱいの層に図が 1 つ。開く前の時間足・見えている範囲・選んだ足のまま。図の高さは窓を使い切る
// - 中で時間足・時間の範囲・2 本の指（CDP の本物のタッチ）・Ctrl + ホイール・足を押す。答え・編集は LC の線と文が層の中に出て、閉じると欄に
//   同じ値。詳細は読み出しだけ
// - 本人が何も変えていなければ、その幅の初めの見え方で開く（時間足の切り替えと同じ決まり）
// - 向きを変えても見えている範囲が残る。✕・Esc・戻るで全画面だけが閉じ、フォーカスは開いたボタンへ。何も動かさなければ開く前とまったく同じ
// - 作っている間に閉じると、できた図が元の場所に出る。開閉・向きで足の要求は増えない
// - 安全域を差し替えて、押すものが内側にある。次の戻るは画面を移る
// --shots は <画面>-full-initial / -before / -open / -frame / -picked / -turned / -after / -zoom / -making / -safe

import { join } from 'node:path';
import { pickByCross } from './bars-cross.mjs';
import { measure, opts, settle, setupContext, TAP, THEMES, waitBack } from './base.mjs';
import { frameDocOf, frameSummaryOf, installFakeApi, REVIEW_S1 } from './fixtures.mjs';

/** 図の高さ ÷ 窓の高さの下限 */
const TALL = { 375: 0.68, 390: 0.7, 780: 0.75, 844: 0.75, 900: 0.8 };

export async function barsFullStep(kit, { prefix, trade, url, pick }) {
  const { browser, base, signedIn, expectEq } = kit;
  const SEC = `#${prefix}-bars`;
  const SURF = `${SEC}-surface`;
  const OPEN = `${SEC}-full`;
  const FULL = `${SEC}-fullsheet`;
  const ratios = [];
  let states = 0;

  // 667×375 は幅の狭い横の窓（長い出どころが時間足の行と重ならないこと）。1 つのテーマだけ
  for (const [w, h] of [
    [360, 780],
    [390, 844],
    [667, 375],
    [844, 390],
    [1440, 900],
  ])
    for (const theme of w === 667 ? THEMES.slice(0, 1) : THEMES) {
      const touch = w < 1024;
      const tag = `${prefix} 全画面 ${w}×${h} ${theme}`;
      const c = await browser.newContext({
        viewport: { width: w, height: h },
        storageState: signedIn,
        hasTouch: touch,
      });
      await setupContext(c, theme);
      const docOf = (tf) => ({
        ...frameDocOf(tf, w === 667 ? { source: 'TradingView' } : {}),
        ...(w === 667 ? { symbol: 'OANDA:NAS100USD' } : {}),
      });
      const d4 = docOf('4h');
      const now = { ...trade, id: 'fu-now', bars: frameSummaryOf(d4) };
      let wait = null;
      let release = () => {};
      const make = async (tf) => {
        if (wait) await wait;
        return { doc: docOf(tf) };
      };
      await installFakeApi(c, {
        trades: [...REVIEW_S1, now],
        bars: { 'fu-now': d4 },
        frames: { 'fu-now': { docs: { '1h': docOf('1h') }, none: { '5m': 'noBars' }, make } },
      });
      const p = await c.newPage();
      const errors = [];
      let reads = 0;
      const writes = [];
      p.on('pageerror', (e) => errors.push(e.message));
      p.on('request', (r) => {
        if (/\/bars(-frames)?(\?|$)/.test(r.url())) reads++;
        else if (r.url().includes('/api/') && r.method() !== 'GET') writes.push(r.url());
      });
      const shot = async (slug) => {
        if (!opts.shots) return;
        await settle(p);
        await p.screenshot({
          path: join(opts.shots, `${w}x${h}-${theme}-${prefix}-full-${slug}.png`),
        });
      };
      const look = async (what) => {
        await settle(p);
        const m = await measure(p, w <= 390, TAP);
        // 全画面の題・時間足の行・✕ が重ならない
        const lap = await p.evaluate((q) => {
          const root = document.querySelector(`${q}[open]`);
          if (!root) return '';
          const boxes = ['.sheet__title', '.bars__tools', '.sheet__close']
            .map((c) => [c, root.querySelector(c)?.getBoundingClientRect()])
            .filter(([, r]) => r && r.width > 1);
          return boxes
            .flatMap(([a, x], i) =>
              boxes
                .slice(i + 1)
                .filter(
                  ([, y]) =>
                    x.left < y.right - 1 &&
                    y.left < x.right - 1 &&
                    x.top < y.bottom - 1 &&
                    y.top < x.bottom - 1,
                )
                .map(([b]) => `${a} と ${b}`),
            )
            .join();
        }, FULL);
        if (lap) throw new Error(`${tag} ${what}: 重なり ${lap}`);
        const bad = [
          ...(m.h > 0 ? [`横 ${m.h}px`] : []),
          ...m.small.map((x) => `当たり<44 ${x}`),
          ...m.clipped.map((x) => `はみ出し ${x}`),
        ];
        if (bad.length > 0) throw new Error(`${tag} ${what}: ${bad.join(' / ')}`);
        states++;
      };
      /** 今の図: 見えている最初の足・最後の足・幅・位置・選んだ足・高さ */
      const geo = () =>
        p.evaluate((q) => {
          const all = document.querySelectorAll(q);
          const el = all[0];
          const r = el.getBoundingClientRect();
          const pitch = Number(el.getAttribute('data-pitch'));
          const viewW = el.clientWidth - 52;
          return {
            count: all.length,
            pitch,
            scroll: el.scrollLeft,
            from: el.scrollLeft / pitch,
            to: (el.scrollLeft + viewW) / pitch,
            tf: el.getAttribute('data-timeframe'),
            sel: el.querySelector('.bars__sel')?.getAttribute('data-selected') ?? null,
            left: r.left,
            top: r.top,
            w: r.width,
            h: r.height,
            viewW,
            plotH: el.querySelector('.bars__plot').getBoundingClientRect().height,
            inner: el.clientHeight,
          };
        }, SURF);
      const sameRange = (a, b, what, by = 1) => {
        if (!(Math.abs(a.from - b.from) <= by && Math.abs(a.to - b.to) <= by))
          throw new Error(
            `${tag} ${what}: 範囲 ${a.from.toFixed(1)}〜${a.to.toFixed(1)} → ${b.from.toFixed(1)}〜${b.to.toFixed(1)}`,
          );
      };
      const isOpen = (on) =>
        p
          .waitForFunction(
            ([q, want]) => (document.querySelector(`${q}[open]`) !== null) === want,
            [FULL, on],
            { timeout: 5000 },
          )
          .catch(() => {
            throw new Error(`${tag}: 全画面が${on ? '開かない' : '閉じない'}`);
          });
      const open = async () => {
        await p.locator(OPEN).click();
        await isOpen(true);
        await waitBack(p, 1);
        await settle(p);
      };
      const closed = async (how) => {
        await isOpen(false);
        await waitBack(p, 0);
        await settle(p);
        expectEq(
          await p.evaluate(() => `#${document.activeElement?.id}`),
          OPEN,
          `${tag} ${how} で閉じた後のフォーカス`,
        );
        expectEq(new URL(p.url()).pathname + new URL(p.url()).search, url('fu-now'), `${tag} URL`);
      };
      const cross = () => p.locator(`${FULL} .sheet__close`).click();
      const tab = (root, tf) => p.locator(`${root} .bars__frametab[data-frame="${tf}"]`);
      const shown = (tf) =>
        p.waitForFunction(
          ([q, t]) => document.querySelector(q)?.getAttribute('data-timeframe') === t,
          [SURF, tf],
          { timeout: 8000 },
        );
      /** 図の中の x（0〜1）を押す */
      const press = async (at) => {
        const g = await geo();
        await p.mouse.click(g.left + g.viewW * at, g.top + g.h / 2);
        await settle(p);
      };

      try {
        await p.goto(`${base}/trades`);
        await p.locator('h1').first().waitFor({ timeout: 15000 });
        await p.goto(`${base}${url('fu-now')}`);
        await p.locator(SURF).waitFor({ timeout: 15000 });
        await settle(p);
        expectEq(await p.locator(OPEN).count(), 1, `${tag} ボタン`);
        // 何も変えていなければ、その幅の初めの見え方で開き（見える足は減らない）、閉じるとまったく同じ
        const plain = await geo();
        await open();
        const roomy = await geo();
        if (!(roomy.to - roomy.from >= plain.to - plain.from - 1))
          throw new Error(`${tag} 開いたら見える足が減った`);
        await shot('initial');
        await cross();
        await closed('変えずに ✕');
        const kept = await geo();
        expectEq(
          `${kept.pitch} ${Math.round(kept.scroll)}`,
          `${plain.pitch} ${Math.round(plain.scroll)}`,
          `${tag} 変えずに閉じた後`,
        );
        // 初めの所から少しずらして 1 回せばめる（見ている所が引き継がれたと分かる）
        await p.locator(SURF).focus();
        await p.keyboard.press('+');
        await settle(p);
        await p.evaluate((q) => {
          document.querySelector(q).scrollLeft -= 40;
        }, SURF);
        await press(0.6);
        const g0 = await geo();
        await p.evaluate((q) => document.querySelector(q).scrollIntoView({ block: 'center' }), SEC);
        await look('開く前');
        await shot('before');
        const reads0 = reads;

        // 開く
        await open();
        const g1 = await geo();
        expectEq(g1.count, 1, `${tag} 図は 1 つ`);
        expectEq(`${g1.tf} ${g1.sel}`, `${g0.tf} ${g0.sel}`, `${tag} 開いた時間足と選んだ足`);
        sameRange(g0, g1, '開いた');
        const box = await p.locator(FULL).boundingBox();
        expectEq(
          `${Math.round(box.width)}x${Math.round(box.height)}`,
          `${w}x${h}`,
          `${tag} 層は窓いっぱい`,
        );
        const tall = g1.h / h;
        if (!(tall >= TALL[h])) throw new Error(`${tag} 図の高さ ${Math.round(tall * 100)}%`);
        if (Math.abs(g1.plotH - g1.inner) > 1)
          throw new Error(`${tag} 図の下に空き: ${g1.plotH} と ${g1.inner}`);
        if (theme === THEMES[0]) ratios.push(`${w}×${h} ${Math.round(tall * 100)}%`);
        await look('開いた');
        await shot('open');

        // 横の形のいちばん狭い幅（600px）: 出どころ・時間足の行・時間の範囲の操作が重ならない・はみ出さない・当たり 44px
        if (w === 667) {
          await p.setViewportSize({ width: 600, height: 375 });
          for (const pad of [false, true]) {
            if (pad) await p.locator(`${SEC}-zoom`).click();
            await look(pad ? '600px の時間の範囲' : '600px');
            await shot(pad ? 'narrow-zoom' : 'narrow');
            const bad = await p.evaluate((q) => {
              const tools = document.querySelector(`${q} .bars__tools`).getBoundingClientRect();
              return [...document.querySelectorAll(`${q} .bars__tools button`)]
                .map((e) => [
                  e.getAttribute('aria-label') ?? e.textContent,
                  e.getBoundingClientRect(),
                ])
                .filter(
                  ([, r]) => r.width < 43.5 || r.left < tools.left - 1 || r.right > tools.right + 1,
                )
                .map(([n, r]) => `${n} ${Math.round(r.width)}`)
                .join();
            }, FULL);
            expectEq(bad, '', `${tag} 600px の時間足の行`);
          }
          await p.locator(`${SEC}-zoom`).click();
          await p.setViewportSize({ width: w, height: h });
          await settle(p);
        }

        // 何も動かさずに Esc で閉じる = まったく同じ
        await p.keyboard.press('Escape');
        await closed('Esc');
        const same = await geo();
        expectEq(
          `${same.pitch} ${Math.round(same.scroll)}`,
          `${g0.pitch} ${Math.round(g0.scroll)}`,
          `${tag} 動かさずに閉じた後`,
        );
        // 戻るで閉じる
        await open();
        await p.goBack();
        await closed('戻る');

        // 幅の上限で切れる所から閉じても、元の幅に戻る（Issue の E4・E5）
        if (!touch) {
          await p.locator(SURF).focus();
          for (let i = 0; i < 6 && (await geo()).pitch < 18; i++) {
            await p.keyboard.press('+');
            await settle(p);
          }
          const close = await geo();
          await open();
          expectEq((await geo()).pitch, 32, `${tag} 足の幅の上限`);
          await p.keyboard.press('Escape');
          await closed('上限から Esc');
          const same = await geo();
          expectEq(
            `${same.pitch} ${Math.round(same.scroll)}`,
            `${close.pitch} ${Math.round(close.scroll)}`,
            `${tag} 上限から閉じた後`,
          );
          await p.locator(SURF).focus();
          await p.keyboard.press('0');
          await settle(p);
          // 1 回せばめておく（ほかの窓と同じ始まり）
          await p.keyboard.press('+');
          await settle(p);
        }

        // 向きを変える（往復しても元のまま）
        await open();
        if (touch) {
          await p.setViewportSize({ width: h, height: w });
          await settle(p);
          const turned = await geo();
          sameRange(g1, turned, '向きを変えた');
          if (Math.abs(turned.plotH - turned.inner) > 1)
            throw new Error(`${tag} 向きを変えた後の高さ`);
          await look('向きを変えた');
          await shot('turned');
          if (w < h) {
            // 回したまま閉じても、元の図に同じ範囲が残る（詳細は一覧との分割に作り替えない）
            await cross();
            await closed('回したままの ✕');
            sameRange(turned, await geo(), '回したまま閉じた');
            await shot('turned-after');
            // 回したまま開き直しても消えない（#447 レビュー B1）
            await open();
            sameRange(turned, await geo(), '回したまま開き直した');
          }
          await p.setViewportSize({ width: w, height: h });
          await settle(p);
          const again = await geo();
          sameRange(g1, again, '向きを戻した', 0.5);
        }
        expectEq(reads, reads0, `${tag} 開閉と向きで足の要求`);

        // 時間足・時間の範囲
        await tab(FULL, '1h').click();
        await shown('1h');
        await look('1 時間足');
        await shot('frame');
        await p.locator(`${SEC}-zoom`).click();
        await p.locator(`${SEC}-zoompad`).waitFor();
        const before = await geo();
        await p.locator(`${SEC}-zoompad button`).nth(1).click();
        await settle(p);
        const near = await geo();
        if (!(near.pitch > before.pitch * 1.4)) throw new Error(`${tag} ＋ の幅 ${near.pitch}`);
        await look('時間の範囲');
        await shot('zoom');
        await p.locator(`${SEC}-zoom`).click();
        await tab(FULL, '1h').waitFor();
        // 2 本の指 / Ctrl + ホイール: 指（ポインタ）の間の足が残る
        // PC の幅では右の端（決済の後の足は 50 本だけ）に当たって寄るので、窓 1 つ分だけ前へ払ってから広げる
        const slide = async (by) => {
          await p.evaluate(
            ([q, d]) => {
              document.querySelector(q).scrollLeft += d;
            },
            [SURF, by],
          );
          await settle(p);
        };
        if (!touch) await slide(-1300);
        const g = await geo();
        const mid = g.left + g.viewW * 0.4;
        const y = g.top + g.h / 2;
        const at = (z) => (z.scroll + mid - z.left) / z.pitch;
        if (touch) {
          const cdp = await c.newCDPSession(p);
          const send = (type, d) =>
            cdp.send('Input.dispatchTouchEvent', {
              type,
              touchPoints:
                d === null
                  ? []
                  : [
                      { x: mid - d, y, id: 0 },
                      { x: mid + d, y, id: 1 },
                    ],
            });
          await send('touchStart', 70);
          for (let i = 1; i <= 10; i++) await send('touchMove', 70 - i * 3);
          await send('touchEnd', null);
        } else {
          await p.mouse.move(mid, y);
          await p.keyboard.down('Control');
          for (let i = 0; i < 3; i++) await p.mouse.wheel(0, 60);
          await p.keyboard.up('Control');
        }
        await settle(p);
        const wide = await geo();
        if (!(wide.pitch < g.pitch * 0.8)) throw new Error(`${tag} 広げた幅 ${wide.pitch}`);
        if (Math.abs(at(wide) - at(g)) > 1)
          throw new Error(`${tag} 指の間の足 ${at(g)} → ${at(wide)}`);
        if (!touch) await slide(1300);
        await p.waitForTimeout(450);

        // 足を押す
        const lc0 = pick ? await p.locator('#record-lc').inputValue() : null;
        if (pick) {
          const g1 = await geo();
          await pickByCross(p, { surface: SURF, x: g1.viewW * 0.35, y: 90, touch });
        } else await press(0.35);
        const said = (await p.locator(`${SEC}-status`).textContent()) ?? '';
        if (pick) {
          const lc = await p.locator('#record-lc').inputValue();
          if (lc === lc0 || lc === '') throw new Error(`${tag} LC が入らない（${lc}）`);
          if (!(said.includes('LC に入れました') && said.includes(lc.replace(/^(\d+)/, '$1'))))
            throw new Error(`${tag} 文: ${said}（LC ${lc}）`);
          const tagText = await p.locator(`${FULL} .bars__lclabel`).textContent();
          if (!tagText?.includes(lc)) throw new Error(`${tag} LC の札: ${tagText}`);
          // 文が切れない・時間足の行と重ならない
          const fit = await p.evaluate(
            ([q, s]) => {
              const row = document.querySelector(`${q} .bars__pickrow`).getBoundingClientRect();
              const hint = document.querySelector(s);
              const range = document.createRange();
              range.selectNodeContents(hint);
              const t = range.getBoundingClientRect();
              const tools = document.querySelector(`${q} .bars__tools`).getBoundingClientRect();
              const apart =
                row.right <= tools.left + 1 ||
                row.top >= tools.bottom - 1 ||
                row.bottom <= tools.top + 1;
              return `${t.top >= row.top - 1 && t.bottom <= row.bottom + 1} ${apart}`;
            },
            [FULL, `${SEC}-status`],
          );
          expectEq(fit, 'true true', `${tag} 押した後の 1 行`);
        } else {
          expectEq(await p.locator(`${FULL} .bars__readout`).count(), 1, `${tag} 読み出し`);
          expectEq(writes.length, 0, `${tag} 詳細は書かない`);
        }
        await look('足を押した');
        await shot('picked');
        const last = await geo();
        await cross();
        await closed('✕');
        const back = await geo();
        expectEq(`${back.tf} ${back.sel}`, `${last.tf} ${last.sel}`, `${tag} 閉じた後の時間足と足`);
        sameRange(last, back, '閉じた');
        expectEq(await tab(SEC, '1h').getAttribute('aria-pressed'), 'true', `${tag} 元の図の行`);
        await look('閉じた');
        await shot('after');

        // 作っている間に閉じる: できた図は元の場所に
        await open();
        wait = new Promise((ok) => {
          release = ok;
        });
        // 取引の詳細は、開いたときに含み損益の計算で短い時間足まで作り終えている（#445）ので、日足で見る
        const late = pick ? '15m' : '1d';
        await tab(FULL, late).click();
        await p.locator(`${FULL} .wait__candles--moving`).waitFor();
        await look('作っている間');
        await shot('making');
        await cross();
        await closed('作っている間の ✕');
        expectEq(
          await p.locator(`${SEC} .wait__candles--moving`).count(),
          1,
          `${tag} 元の図も待ち`,
        );
        release();
        await shown(late);
        expectEq((await geo()).count, 1, `${tag} できた図`);

        // 安全域: 押すものが内側
        if (touch) {
          const [st, sr, sb, sl] = w < h ? [47, 0, 34, 0] : [0, 47, 21, 47];
          await p.addStyleTag({
            content: `:root:root{--safe-top:${st}px;--safe-right:${sr}px;--safe-bottom:${sb}px;--safe-left:${sl}px}`,
          });
          await open();
          await press(0.5);
          const out = await p.evaluate(
            ([q, t, r, b, l]) =>
              [...document.querySelectorAll(`${q} button, ${q} .bars__scroll`)]
                .map((e) => [
                  e.getAttribute('aria-label') ?? e.className,
                  e.getBoundingClientRect(),
                ])
                .filter(
                  ([, x]) =>
                    x.top < t - 0.5 ||
                    x.left < l - 0.5 ||
                    x.right > innerWidth - r + 0.5 ||
                    x.bottom > innerHeight - b + 0.5,
                )
                .map(([n]) => n)
                .join(),
            [FULL, st, sr, sb, sl],
          );
          expectEq(out, '', `${tag} 安全域の外にある押すもの`);
          const safe = (await geo()).h / h;
          if (!(safe >= (w < h ? 0.68 : w === 667 ? 0.65 : 0.7)))
            throw new Error(`${tag} 安全域つきの図の高さ ${Math.round(safe * 100)}%`);
          await look('安全域つき');
          await shot('safe');
          await cross();
          await closed('安全域つきの ✕');
        }
        // 開いている間に読めなくなったら、閉じた後のフォーカスは題へ（戻るボタンが無い。#447 レビュー N5）
        if (w === 390 && theme === THEMES[0]) {
          const q = await c.newPage();
          let fail = () => {};
          const hold = new Promise((ok) => {
            fail = ok;
          });
          await q.route(/\/api\/trades\/fu-now\/bars\?/, async (r) => {
            await hold;
            await r.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
          });
          await q.goto(`${base}${url('fu-now')}`);
          await q.locator(OPEN).click({ timeout: 15000 });
          await q.locator(`${FULL}[open]`).waitFor();
          fail();
          await q.locator(`${FULL} .bars__message`).waitFor({ timeout: 10000 });
          await q.locator(`${FULL} .sheet__close`).click();
          await q.waitForFunction(
            (id) => document.activeElement?.id === id,
            `${prefix}-bars-title`,
            {
              timeout: 5000,
            },
          );
          await q.close();
        }
        // 次の戻るは画面を移る
        await p.goBack();
        await p.waitForFunction((path) => location.pathname !== path, url('fu-now').split('?')[0], {
          timeout: 5000,
        });
        expectEq(errors.join(), '', `${tag} ページのエラー`);
      } finally {
        release();
        await c.close();
      }
    }
  return `${states} 状態で横 0・当たり 0・はみ出し 0。図の高さは ${ratios.join('・')}。範囲・時間足・選んだ足を引き継ぐ・✕ / Esc / 戻る・向き・要求 0${pick ? '・LC の線と文と欄' : '・読み出しだけ'}`;
}
