// ［チャートを作る］ の待ちの見せ方の手順（#431・設計書 C128・ui-guidelines 10.7）。取引の詳細（T-D6）と答えの画面（T-A14）が同じものを使う。
// 状態: 作っている間（押した瞬間から波・点・回る印）→ 4 秒超え →（できた: 覆いが外れて現れる・知らせ / 作れない: 影を止めて理由と操作 /
// 作成待ち: 明滅の点だけ）。どの替わりでも下の欄の上端が動かない。開き直した作成待ちは行だけの形で、画面に戻ると読み直して
// チャートに替わる。動きを減らす設定では何も動かず、文は同じ。360×780・844×390・1440×900 × ダーク / ライト。
// 現れる途中は影が動かず（左 = 本物・右 = 影）、何も無いコマが無い。その場で試していない作成待ち（chartNow）は ［今すぐ作る］ 1 回で作れる。
// --shots は <画面>-bars-making / -slow / -made / -after / -unavailable / -mismatch / -waiting / -waiting-row / -now / -polled / -cancelled と、
// 連続の数枚 -press-1〜4（押す前・直後）・-wave-1〜4・-reveal-0〜480（ミリ秒）、動きを減らす設定の -still-making / -still-made / -still-waiting
import { join } from 'node:path';
import { measure, opts, settle, setupContext, TAP, THEMES } from './base.mjs';
import { installFakeApi, PENDING_BARS_DOC, REVIEW_S1 } from './fixtures.mjs';

export async function barsMakingStep(kit, { prefix, trade, withBars, url, below }) {
  const { browser, base, signedIn, expectEq } = kit;
  const SEC = `#${prefix}-bars-request`;
  const LINE = `${SEC}-line`;
  const ACT = `${SEC}-action`;
  const seen = [];
  const doc = { ...PENDING_BARS_DOC, symbol: 'xyz:JP225', source: 'Hyperliquid' };
  // 足の時刻に合う取引（要約だけを外して、まだチャートの無い取引にする）
  const { bars: summary, ...plain } = withBars;
  const id = (k) => `${trade.id}-${k}`;
  const trades = ['made', 'fail', 'wait', 'miss', 'now'].map((k, i) => ({
    ...plain,
    id: id(k),
    createdAt: plain.createdAt + 100 + i,
    ...(k === 'now' ? { barsRequest: { requestedAt: plain.createdAt + 200 }, chartNow: true } : {}),
  }));

  const open = async (w, h, theme, media = 'no-preference') => {
    const c = await browser.newContext({
      viewport: { width: w, height: h },
      storageState: signedIn,
      hasTouch: w < 1024,
      reducedMotion: media,
    });
    await setupContext(c, theme);
    const fake = await installFakeApi(c, { trades: [...REVIEW_S1, ...trades] });
    const p = await c.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const goto = async (k) => {
      await p.goto(`${base}${url(id(k))}`);
      await p.locator(ACT).waitFor({ timeout: 15000 });
      await settle(p);
    };
    return { c, p, fake, errors, goto };
  };
  const text = async (p, q) => ((await p.locator(q).textContent()) ?? '').trim();
  /** 段（できた後は当時の足）の上端から下の欄の上端まで（分割の列の中のスクロールに左右されない） */
  const topOf = (p) =>
    p.evaluate(
      ([q, a, b]) => {
        const top = (s) => document.querySelector(s)?.getBoundingClientRect().top;
        return Math.round(top(q) - (top(a) ?? top(b)));
      },
      [below, SEC, `#${prefix}-bars`],
    );
  const until = (p, fn, arg, what) =>
    p.waitForFunction(fn, arg, { timeout: 8000 }).catch(() => {
      throw new Error(`${what}: 替わらない`);
    });
  const lineIs = (p, want, what) =>
    until(p, ([q, t]) => document.querySelector(q)?.textContent === t, [LINE, want], what);
  /** 動いている動き（名前の一覧） */
  const moving = (p) =>
    p.evaluate(() => [
      ...new Set(
        document
          .getAnimations()
          .filter((a) => a.playState === 'running' && a.animationName)
          .map((a) => a.animationName),
      ),
    ]);

  for (const [w, h] of [
    [360, 780],
    [844, 390],
    [1440, 900],
  ])
    for (const theme of THEMES) {
      const { c, p, fake, errors, goto } = await open(w, h, theme);
      const tag = `${prefix} ${w}×${h} ${theme}`;
      const look = async (what) => {
        await settle(p);
        const m = await measure(p, w <= 390, TAP);
        const bad = [
          ...(m.h > 0 ? [`横 ${m.h}px`] : []),
          ...m.small.map((x) => `当たり<44 ${x}`),
          ...m.clipped.map((x) => `はみ出し ${x}`),
        ];
        // 待ちの枠の中身が枠の高さからはみ出さない（横の形の低い枠）
        const over = await p.evaluate(
          (q) =>
            [...document.querySelectorAll(`${q} .bars__frame--wait`)].some(
              (e) => e.scrollHeight > e.clientHeight + 1,
            ),
          SEC,
        );
        if (over) bad.push('枠の中身が高さからはみ出した');
        if (bad.length > 0) throw new Error(`${what}: ${bad.join(' / ')}`);
        seen.push(what);
      };
      const shot = async (slug, { still = true } = {}) => {
        if (!opts.shots) return;
        if (still) {
          await settle(p);
          await p.evaluate(
            (q) => (document.querySelector(q) ?? document.body).scrollIntoView({ block: 'center' }),
            /made|reveal|after|polled/.test(slug) ? `#${prefix}-bars` : SEC,
          );
        }
        await p.screenshot({
          path: join(opts.shots, `${w}x${h}-${theme}-${prefix}-bars-${slug}.png`),
        });
      };
      try {
        // 作っている間 → 4 秒超え → できた
        let release = () => {};
        fake.chartMake[id('made')] = {
          wait: new Promise((ok) => {
            release = ok;
          }),
          bars: summary,
          doc,
        };
        await goto('made');
        if (opts.shots) {
          await shot('press-1');
          await p.locator(ACT).click();
          for (let k = 2; k <= 4; k++) await shot(`press-${k}`, { still: false });
        } else await p.locator(ACT).click();
        await lineIs(p, 'チャートを作っています', `${tag} 作成中`);
        expectEq(await p.locator(SEC).getAttribute('aria-busy'), 'true', `${tag} aria-busy`);
        expectEq(
          (await moving(p))
            .filter((x) => x.startsWith('wait-'))
            .sort()
            .join(','),
          'wait-dot,wait-spin,wait-wave',
          `${tag} 作成中の動き`,
        );
        const top = await topOf(p);
        await look(`${tag} 作成中`);
        await shot('making');
        if (opts.shots) {
          // 波の 1 周（1.8 秒）の 4 つの時点（動きを止めて時刻を進める = 撮る遅れに左右されない）
          for (let k = 0; k < 4; k++) {
            await p.evaluate((t) => {
              for (const a of document.getAnimations()) {
                if (a.effect?.getComputedTiming().iterations !== Infinity) continue;
                a.pause();
                a.currentTime = 1800 + t;
              }
            }, k * 300);
            await shot(`wave-${k + 1}`, { still: false });
          }
          await p.evaluate(() => {
            for (const a of document.getAnimations()) a.play();
          });
        }
        await lineIs(p, '時間がかかっています。お待ちください', `${tag} 4 秒超え`);
        await look(`${tag} 4 秒超え`);
        await shot('slow');
        expectEq(await topOf(p), top, `${tag} 4 秒超えの下の欄の上端`);
        // 作っている間の影の位置（できたときの影が同じ所にある）
        const shadow = await p.evaluate(() => {
          const r = document.querySelector('.wait__svg').getBoundingClientRect();
          const s = document.querySelector('.bars__frame').getBoundingClientRect();
          return [r.left - s.left, r.top - s.top, r.height].map(Math.round).join(',');
        });
        // 現れる途中: 覆いが付いた時点で動きを止めて、時刻を進めて見る
        await p.evaluate(() => {
          const ob = new MutationObserver(() => {
            const e = document.querySelector('.bars--arriving .bars__reveal');
            if (!e) return;
            ob.disconnect();
            for (const a of e.closest('.bars').getAnimations({ subtree: true })) a.pause();
          });
          ob.observe(document.body, { childList: true, subtree: true });
        });
        release();
        await p.locator(`#${prefix}-bars .bars__arrived`).waitFor({ timeout: 8000 });
        for (let t = 0; t <= 480; t += 80) {
          const at = await p.evaluate((ms) => {
            const sec = document.querySelector('.bars--arriving');
            for (const a of sec.getAnimations({ subtree: true })) {
              if (a.effect?.getComputedTiming().iterations !== Infinity) a.currentTime = ms;
            }
            const box = (q) => sec.querySelector(q).getBoundingClientRect();
            const f = box('.bars__frame');
            const r = box('.bars__reveal .wait__svg');
            return {
              shadow: [r.left - f.left, r.top - f.top, r.height].map(Math.round).join(','),
              cover: Math.round(box('.bars__reveal').left - f.left),
              bars: sec.querySelectorAll('.bars__plot .bars__bar').length,
            };
          }, t);
          // 覆いの左は本物の足・右は動かない影（空のコマが無い）
          if (t < 480) expectEq(at.shadow, shadow, `${tag} ${t}ms の影の位置`);
          if (at.bars === 0 || (t === 0 && at.cover !== 0))
            throw new Error(`${tag} ${t}ms: ${JSON.stringify(at)}`);
          if (opts.shots) await shot(`reveal-${t}`, { still: false });
        }
        await p.evaluate(() => {
          for (const a of document
            .querySelector('.bars--arriving')
            .getAnimations({ subtree: true }))
            a.play();
        });
        await settle(p);
        expectEq(await topOf(p), top, `${tag} できたときの下の欄の上端`);
        expectEq(
          await p.evaluate(() => document.activeElement?.id ?? ''),
          `${prefix}-bars-title`,
          `${tag} できたときのフォーカス`,
        );
        await look(`${tag} できた`);
        await shot('made');
        await until(
          p,
          () => document.querySelector('.bars__arrived') === null,
          null,
          `${tag} 知らせが消える`,
        );
        expectEq(await topOf(p), top, `${tag} 知らせが消えた後の下の欄の上端`);
        await shot('after');

        // 作れない（つながらない）: 影が止まり、理由と ［もう一度作る］・［取り消す］
        fake.chartMake[id('fail')] = { reason: 'unavailable' };
        await goto('fail');
        await p.locator(ACT).click();
        await lineIs(
          p,
          'データを取得できず、作れませんでした［もう一度作る］で、すぐに試せます',
          `${tag} 作れない`,
        );
        expectEq((await moving(p)).join(','), '', `${tag} 作れないの動き`);
        expectEq(await text(p, ACT), 'もう一度作る', `${tag} 作れないの操作`);
        expectEq(await topOf(p), top, `${tag} 作れないの下の欄の上端`);
        await look(`${tag} 作れない`);
        await shot('unavailable');

        // 作れないと確定した（価格が合わない）: 作成待ちの札・理由・［イン・決済を直す］、［取り消す］ は見出しの行。取り消すと行だけに戻る
        fake.chartMake[id('miss')] = { reason: 'priceMismatch' };
        await goto('miss');
        await p.locator(ACT).click();
        await lineIs(
          p,
          '作成待ち、このデータの価格は、イン・決済と合いません別のデータで作り、できたらここに表示します入力違いなら、直すとすぐ試せます',
          `${tag} 価格が合わない`,
        );
        expectEq(await text(p, `${SEC}-fix`), 'イン・決済を直す', `${tag} 直す操作`);
        expectEq(await p.locator(`${SEC}-second`).count(), 0, `${tag} もう一度作るは無い`);
        expectEq(await topOf(p), top, `${tag} 価格が合わないの下の欄の上端`);
        await look(`${tag} 価格が合わない`);
        await shot('mismatch');
        if (prefix === 'answer') {
          await p.locator(`${SEC}-fix`).click();
          await p.locator('#answer-fields-sheet[open]').waitFor({ timeout: 5000 });
          await p.keyboard.press('Escape');
          await until(p, () => !document.querySelector('dialog[open]'), null, `${tag} シート`);
        }
        await p.waitForTimeout(750);
        await p.locator(ACT).click();
        await until(
          p,
          (q) => document.querySelector(q)?.textContent === 'チャートを作る',
          ACT,
          `${tag} 取り消した`,
        );
        await look(`${tag} 取り消した`);
        await shot('cancelled');

        // 作成待ち（すぐに作れない銘柄）: 開き直すと行だけ → 画面に戻ると読み直してチャートに
        fake.chartMake[id('wait')] = { reason: 'noSymbol' };
        await goto('wait');
        const idleTop = await topOf(p);
        await p.locator(ACT).click();
        await lineIs(
          p,
          '作成待ち、この銘柄のチャートは、すぐには作れませんチャートができたら、ここに表示します',
          `${tag} 作成待ち`,
        );
        expectEq((await moving(p)).join(','), 'wait-queue', `${tag} 作成待ちの動き`);
        expectEq(await topOf(p), top, `${tag} 作成待ちの下の欄の上端`);
        await look(`${tag} 作成待ち`);
        await shot('waiting');
        /** 見出しの行の中の、札と ［取り消す］ の位置（枠と行だけの形で同じ） */
        const headAt = () =>
          p.evaluate(
            ([q, a]) => {
              const sec = document.querySelector(q);
              const o = sec.getBoundingClientRect();
              return [sec.querySelector('.bars__reqbadge'), document.querySelector(a)]
                .map((e) => e.getBoundingClientRect())
                .map((r) => `${Math.round(r.left - o.left)},${Math.round(r.top - o.top)}`)
                .join(' / ');
            },
            [SEC, ACT],
          );
        const framedHead = await headAt();
        await goto('wait');
        expectEq(await headAt(), framedHead, `${tag} 札と ［取り消す］ の位置（枠 = 行だけ）`);
        if ((await topOf(p)) - idleTop > 60) throw new Error(`${tag} 開き直した作成待ちが高い`);
        await look(`${tag} 作成待ちの行`);
        await shot('waiting-row');
        if (theme === THEMES[0]) {
          const i = fake.trades.findIndex((t) => t.id === id('wait'));
          const { barsRequest: _r, ...rest } = fake.trades[i];
          fake.trades[i] = { ...rest, bars: summary };
          fake.bars[id('wait')] = doc;
          await p.waitForTimeout(5200);
          await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
          await p.locator(`#${prefix}-bars .bars__arrived`).waitFor({ timeout: 8000 });
          await look(`${tag} 読み直しでできた`);
          await shot('polled');
        }

        // その場で試していない作成待ち: ［今すぐ作る］ 1 回でできる（取り消さなくてよい）
        fake.chartMake[id('now')] = { bars: summary, doc };
        await goto('now');
        expectEq(await text(p, `${SEC}-second`), '今すぐ作る', `${tag} 今すぐ作る`);
        await look(`${tag} 今すぐ作れる作成待ち`);
        await shot('now');
        await p.locator(`${SEC}-second`).click();
        await p.locator(`#${prefix}-bars .bars__arrived`).waitFor({ timeout: 8000 });
        expectEq(
          fake.barsRequests
            .filter((x) => x.id === id('now'))
            .map((x) => x.method)
            .join(','),
          'PUT',
          `${tag} 今すぐ作るの要求`,
        );
        expectEq(errors.length, 0, `${tag} ページのエラー`);
      } finally {
        await c.close();
      }
    }

  // 動きを減らす設定: 何も動かず、文は同じ・チャートは最初から見えている
  for (const [w, h] of [
    [360, 780],
    [844, 390],
    [1440, 900],
  ]) {
    const { c, p, fake, goto } = await open(w, h, THEMES[0], 'reduce');
    const still = async (slug) => {
      if (!opts.shots) return;
      await p.evaluate(
        ([a, b]) =>
          (document.querySelector(a) ?? document.querySelector(b)).scrollIntoView({
            block: 'center',
          }),
        [SEC, `#${prefix}-bars`],
      );
      await p.screenshot({
        path: join(opts.shots, `${w}x${h}-${THEMES[0]}-${prefix}-bars-still-${slug}.png`),
      });
    };
    try {
      let release = () => {};
      fake.chartMake[id('made')] = {
        wait: new Promise((ok) => {
          release = ok;
        }),
        bars: summary,
        doc,
      };
      await goto('made');
      await p.locator(ACT).click();
      await lineIs(p, 'チャートを作っています', '動きを減らす設定 作成中');
      expectEq((await moving(p)).join(','), '', '動きを減らす設定の動き');
      await still('making');
      release();
      await p.locator(`#${prefix}-bars .bars__arrived`).waitFor({ timeout: 8000 });
      expectEq((await moving(p)).join(','), '', '動きを減らす設定の現れ方');
      await still('made');
      fake.chartMake[id('wait')] = { reason: 'noSymbol' };
      await goto('wait');
      await p.locator(ACT).click();
      await p.locator(`${SEC} .wait__candles--outline`).waitFor({ timeout: 8000 });
      expectEq((await moving(p)).join(','), '', '動きを減らす設定の作成待ち');
      await still('waiting');
    } finally {
      await c.close();
    }
  }
  return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。作成中 → 4 秒超え → できた で下の欄の上端が動かない・現れる途中も影が動かず空のコマなし・知らせは消える・作れないは動きなし・作成待ちは点 1 つ・札と ［取り消す］ は枠と行で同じ位置・［今すぐ作る］ は PUT 1 本・画面に戻ると読み直してチャートに・動きを減らす設定で動き 0`;
}
