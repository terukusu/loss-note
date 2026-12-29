// 保有中の含み損益（#445・設計書 C138・AC-3〜AC-5）の手順。取引の詳細の単位の T-D10 が使う。
// - 開くと、価格のすぐ下に段「含み損益」・カードの下に最大の含み損 / 含み益 / 決済。計算の前と後でカードの高さが同じ
// - 短い時間足を取りに行くのは 1 回だけ。見ている時間足は 4 時間足のまま。切り替えても最大は同じ
// - 足を押すと名前の行がその足の値になり、カードの高さは変わらない
// - 全画面でも価格 → 含み損益 → 指標の順で、価格の図が主役（高さが半分以上。横向きのスマートフォンは含み損益の段を外して 1 行にし、指標はそのまま）
// - 決済が日付だけの取引は、段なしで理由の 1 行
// - 図の見出しの「指標の設定」で含み損益を消すと段だけが消え、3 つの値は残る（#462・C140）
// --shots は detail-pnl-wait / -open / -picked / -full / -hidden / -none
import { join } from 'node:path';
import { measure, opts, settle, setupContext, TAP, THEMES } from './base.mjs';
import { frameDocOf, frameSummaryOf, installFakeApi, REVIEW_S1 } from './fixtures.mjs';

export async function barsOpenPnlStep(kit, { trade }) {
  const { browser, base, signedIn, expectEq } = kit;
  const S = '#detail-bars-surface';
  const ROW = '#detail-bars-pnl';
  const ratios = [];
  let states = 0;
  for (const [w, h] of [
    [360, 780],
    [390, 844],
    [844, 390],
    [915, 420],
    [1440, 900],
  ])
    for (const theme of THEMES) {
      const tag = `含み損益 ${w}×${h} ${theme}`;
      const c = await browser.newContext({
        viewport: { width: w, height: h },
        storageState: signedIn,
      });
      await setupContext(c, theme);
      const bars = frameSummaryOf(frameDocOf('4h'));
      const now = { ...trade, id: 'pnl-now', bars };
      const day = {
        ...trade,
        id: 'pnl-day',
        bars,
        record: { ...trade.record, exit: { ...trade.record.exit, dateOnly: true } },
      };
      let release = () => {};
      const held = new Promise((r) => {
        release = r;
      });
      const make = async (tf) => {
        await held;
        return { doc: frameDocOf(tf) };
      };
      const fake = await installFakeApi(c, {
        trades: [...REVIEW_S1, now, day],
        bars: { 'pnl-now': frameDocOf('4h'), 'pnl-day': frameDocOf('4h') },
        frames: { 'pnl-now': { docs: { '1h': frameDocOf('1h') }, make } },
      });
      const p = await c.newPage();
      const errors = [];
      p.on('pageerror', (e) => errors.push(e.message));
      const shot = async (slug) => {
        await settle(p);
        if (opts.shots)
          await p.screenshot({
            path: join(opts.shots, `${w}x${h}-${theme}-detail-pnl-${slug}.png`),
          });
      };
      const open = async (id) => {
        await p.goto(`${base}/trades/${id}`);
        await p.locator(S).waitFor({ timeout: 15000 });
        await settle(p);
        await p.locator(ROW).evaluate((e) => e.scrollIntoView({ block: 'end' }));
      };
      const rowText = () =>
        p
          .locator('.bars__over [data-pnl-row]')
          .last()
          .evaluate((e) =>
            [...e.querySelectorAll('text:not(.bars__price)')].map((t) => t.textContent).join(' '),
          );
      const values = () => p.locator(`${ROW} dl`).evaluate((e) => e.textContent);
      const cardH = () =>
        p.locator('#detail-bars').evaluate((e) => Math.round(e.getBoundingClientRect().height));
      /** 横のはみ出し・当たり・文字のはみ出し・段の並び */
      const look = async (what) => {
        await settle(p);
        const m = await measure(p, w <= 390, TAP);
        const r = await p.evaluate((s) => {
          const el = document.querySelector(s);
          const frame = el.closest('.bars__frame').getBoundingClientRect();
          const box = (q) => [...el.querySelectorAll(q)].map((g) => Number(g.getAttribute('y')));
          const over = el.closest('.bars__frame').querySelector('[data-pnl-row]');
          const right = over
            ? Math.max(
                ...[...over.querySelectorAll('text:not(.bars__price)')].map(
                  (t) => t.getBoundingClientRect().right,
                ),
              )
            : 0;
          const cells = [...document.querySelectorAll('#detail-bars-pnl .pnl__item')];
          return {
            pnl: box('[data-pnl-pane]'),
            ind: box('[data-pane]'),
            legend: el.closest('.bars__frame').querySelector('[data-ind-row="ema"]') ? 20 : 0,
            h: frame.height,
            tooWide: right > frame.right - 51,
            cut: cells
              .filter((x) => x.scrollWidth > x.clientWidth + 1)
              .map((x) => x.textContent ?? ''),
          };
        }, S);
        const bad = [
          ...(m.h > 0 ? [`横 ${m.h}px`] : []),
          ...m.small.map((x) => `当たり<44 ${x}`),
          ...m.clipped.map((x) => `はみ出し ${x}`),
          ...(r.tooWide ? ['名前の行が目盛りに掛かる'] : []),
          ...r.cut.map((x) => `値のはみ出し ${x}`),
          ...(r.pnl.length > 0 && r.ind.some((y) => y <= r.pnl[0]) ? ['段の並び'] : []),
        ];
        if (bad.length > 0) throw new Error(`${tag} ${what}: ${bad.join(' / ')}`);
        states++;
        return r;
      };
      try {
        await open('pnl-now');
        await p.waitForFunction(
          () => /計算しています/.test(document.querySelector('[data-pnl-row]')?.textContent ?? ''),
          null,
          { timeout: 8000 },
        );
        await look('計算の前');
        const before = await cardH();
        await shot('wait');
        release();
        await p.locator(`${ROW} [data-pnl="loss"] .num`).first().waitFor({ timeout: 10000 });
        const a = await look('計算の後');
        expectEq(await cardH(), before, `${tag} 計算の前後のカードの高さ`);
        expectEq([a.pnl.length, a.ind.length].join(), '1,3', `${tag} 段の数`);
        const text = await values();
        if (!/最大の含み損[\s\S]*最大の含み益[\s\S]*決済/.test(text) || !/R/.test(text))
          throw new Error(`${tag}: 値の行（${text}）`);
        expectEq(fake.framePuts.map((x) => x.tf).join(), '5m', `${tag} 取りに行った時間足`);
        expectEq(await p.locator(S).getAttribute('data-timeframe'), '4h', `${tag} 見ている時間足`);
        const whole = await rowText();
        if (!/最大|\//.test(whole)) throw new Error(`${tag}: 名前の行（${whole}）`);
        await shot('open');
        // 足を選ぶ
        await p.locator(S).focus();
        await p.keyboard.press('ArrowLeft');
        await look('足を選んだ後');
        if ((await rowText()) === whole) throw new Error(`${tag}: 選んでも名前の行が変わらない`);
        expectEq(await cardH(), before, `${tag} 選んだ後のカードの高さ`);
        await shot('picked');
        // 全画面
        await p.locator('#detail-bars-full').click();
        await p.locator('#detail-bars-fullsheet[open]').waitFor({ timeout: 5000 });
        const f = await look('全画面');
        // 低い窓は含み損益の段を外し、指標 3 つのまま・移動平均の行の右に 1 行（#446 の割り付け）
        const low = h < 500;
        expectEq([f.pnl.length, f.ind.length].join(), low ? '0,3' : '1,3', `${tag} 全画面の段`);
        const top = low ? f.ind[0] : f.pnl[0];
        const share = (top - 8 - f.legend) / (f.h - 36 - f.legend);
        if (share < (low ? 0.4 : 0.49))
          throw new Error(`${tag}: 全画面の価格の図が ${Math.round(share * 100)}%`);
        if (low) {
          const note = await p.evaluate(() => {
            const g = document.querySelector('.bars--full [data-pnl-note]');
            const ema = document.querySelector('.bars--full [data-ind-row="ema"]');
            const l = g?.getBoundingClientRect().left ?? 0;
            return { t: g?.textContent ?? '', over: (ema?.getBoundingClientRect().right ?? 0) > l };
          });
          // 前に選んだ足（保有の外なら「–」）の値が出る
          if (!/含み損益.*(R|–)/.test(note.t) || note.over)
            throw new Error(`${tag}: 全画面の 1 行（${JSON.stringify(note)}）`);
        }
        if (theme === 'dark') ratios.push(`${w}×${h}: ${Math.round(share * 100)}%`);
        await shot('full');
        await p.keyboard.press('Escape');
        await p.locator('#detail-bars-fullsheet[open]').waitFor({ state: 'hidden', timeout: 5000 });
        // 時間足を替えても最大は同じ
        for (const tf of ['1h', '5m']) {
          await p.locator(`#detail-bars .bars__frametab[data-frame="${tf}"]`).click();
          await p.waitForFunction(
            ([q, t]) => document.querySelector(q)?.getAttribute('data-timeframe') === t,
            [S, tf],
            { timeout: 8000 },
          );
          await look(tf);
          expectEq(await values(), text, `${tag} ${tf} の最大`);
          if (tf === '5m') await shot('5m');
        }
        expectEq(fake.framePuts.length, 1, `${tag} 要求の数`);
        // 図の見出しから含み損益を消すと、段だけが消えて 3 つの値は残る（#462・C140）。開き直しても同じ。元に戻す
        const toggle = async () => {
          await p.locator('#detail-bars-tune-here').click();
          await p.locator('#detail-bars-tunesheet[open]').waitFor({ timeout: 5000 });
          await p.locator('#detail-bars-tunesheet .chips button', { hasText: '含み損益' }).click();
          await p.keyboard.press('Escape');
          await p
            .locator('#detail-bars-tunesheet[open]')
            .waitFor({ state: 'hidden', timeout: 5000 });
        };
        await toggle();
        const off = await look('含み損益を消した後');
        expectEq([off.pnl.length, off.ind.length].join(), '0,3', `${tag} 消した後の段`);
        expectEq(await values(), text, `${tag} 消した後の 3 つの値`);
        await shot('hidden');
        for (let i = 0; i < 50 && fake.chartSettings?.show.pnl !== false; i++)
          await p.waitForTimeout(100);
        await open('pnl-now');
        await p.locator(`${ROW} [data-pnl="loss"] .num`).first().waitFor({ timeout: 10000 });
        expectEq((await look('開き直した後')).pnl.length, 0, `${tag} 開き直した後の段`);
        expectEq(await values(), text, `${tag} 開き直した後の 3 つの値`);
        await toggle();
        expectEq((await look('戻した後')).pnl.length, 1, `${tag} 戻した後の段`);
        // 決済が日付だけ
        await open('pnl-day');
        const d = await look('日付だけ');
        expectEq(d.pnl.length, 0, `${tag} 日付だけの段`);
        const why = await p.locator(ROW).evaluate((e) => e.textContent ?? '');
        if (!why.includes('決済の時刻が無いため、計算できません'))
          throw new Error(`${tag}: 理由（${why}）`);
        await shot('none');
        expectEq(errors.join(), '', `${tag} ページのエラー`);
      } finally {
        release();
        await c.close();
      }
    }
  return `${states} 状態で横 0・当たり 0・はみ出し 0。計算の前後と選んだ後でカードの高さが同じ・要求 1 本・時間足を替えても最大は同じ・日付だけは理由。全画面の価格の図 ${ratios.join('・')}`;
}
