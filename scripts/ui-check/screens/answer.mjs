import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { crossByTouch, pickByCross } from '../bars-cross.mjs';
import { barsFramesStep } from '../bars-frames.mjs';
import { barsFullStep } from '../bars-full.mjs';
import { barsIndexStep } from '../bars-index.mjs';
import { barsTuneStep } from '../bars-indicators.mjs';
import { barsMakingStep } from '../bars-making.mjs';
import {
  expectPollAsync,
  measure,
  opts,
  ROOT,
  settle,
  setupContext,
  TAP,
  THEMES,
  waitDetail,
  waitReady,
} from '../base.mjs';
import {
  ACCOUNTS_3_LONG,
  DAY_ONLY_EXIT_END,
  DAY_ONLY_PENDING,
  DAY_ONLY_PENDING_TWO,
  FAKE_OPT_QRV,
  installFakeApi,
  PENDING_BARS_DOC,
  PENDING_BARS_ENTRY_INDEX,
  PENDING_MANY_ENTRIES,
  PENDING_NO_UNDERLYING,
  PENDING_TRADES,
  PENDING_TWO_ENTRIES,
  PENDING_WITH_BARS,
  PX_BARS_FAILED,
  PX_BARS_READY,
  PX_BARS_REQUESTED,
  REVIEW_S1,
} from '../fixtures.mjs';
import { backOutOfRecord, seg, toReview } from '../helpers.mjs';

/**
 * 画面の検査の単位「振り返り待ちに答えを入れる」（#370・設計書 C106・9.2）: ホームの「振り返り待ち N 件」の行 → 1 件の画面
 * （空の LC・損益の行・判定の 1 行・［保存］）→ 保存の後の心理のシート（下のボタン = 流れの主のボタン「次へ（残り N 件）」/
 * 「完了」）→ 次の件 → 最後の件の後にホーム。答えの入った取引・ほかの画面で答えが入った取引の 1 行、編集の画面からの付け替え、
 * 読み込み中・読み込めない状態、保存の後の ✕。幅 360 / 390・横 844×390・広い 1440×900 × ダーク / ライトで横スクロール 0・当たり
 * 44px 未満 0・はみ出し 0・ページのエラー 0（横・広いの 2 列は形の単位の FF16 も測る）。--shots は 4 つの窓のダークとライトを
 * 撮る（answer-*。移りの動きが落ち着いてから）
 */
export const id = 'answer';
export const title = '振り返り待ちに答えを入れる';

const SUBMIT = '#answer-submit';
const NEXT = '#answer-next';
const SHEET = '#answer-emotion-sheet';

/** 手順（T-A1〜T-A13） */
export async function flows(kit) {
  const { browser, base, signedIn, check, expectEq, path } = kit;

  /** 振り返り待ち 2 件（px-1 = L・今日、px-2 = S・昨日）+ 答えの入った取引。窓の大きさ・テーマを決めた文脈 */
  const context = async (w, h, theme, extra = {}) => {
    const c = await browser.newContext({
      viewport: { width: w, height: h },
      storageState: signedIn,
      hasTouch: w < 1024,
    });
    await setupContext(c, theme);
    const fake = await installFakeApi(c, {
      trades: [...REVIEW_S1, ...PENDING_TRADES],
      ...extra,
    });
    const p = await c.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    return { c, p, fake, errors };
  };
  const lookOf = (p, seen) => async (what, w) => {
    await settle(p);
    const m = await measure(p, w <= 390, TAP);
    const bad = [
      ...(m.h > 0 ? [`横 ${m.h}px`] : []),
      ...m.small.map((x) => `当たり<44 ${x}`),
      ...m.clipped.map((x) => `はみ出し ${x}`),
    ];
    if (bad.length > 0) throw new Error(`${what}: ${bad.join(' / ')}`);
    seen.push(what);
  };
  const shotOf = (p) => async (slug, w, h, theme) => {
    if (!opts.shots) return;
    // 移りの動き（View Transitions）とスクロールが落ち着いてから撮る（途中の絵を撮らない）
    await settle(p);
    await p.screenshot({
      path: join(opts.shots, `${w}x${h}-${theme}-${slug}.png`),
      fullPage: w < 1024 && w < h,
    });
  };
  /** 横・広いの 2 列: 判定のカードと ［保存］ が欄の右（下の帯が欄に重ならない）・ボタンが窓の中・縦の判定の 1 行を出さない */
  const twoCol = async (p, tag) => {
    const g = await p.evaluate(() => {
      const r = (q) => {
        const e = document.querySelector(q);
        if (!e) return null;
        const b = e.getBoundingClientRect();
        if (b.width === 0 || b.height === 0 || getComputedStyle(e).display === 'none') return null;
        return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
      };
      return {
        fields: r('form.record--answer > .record__fields'),
        bar: r('form.record--answer > .record__submit--bar'),
        card: r('.record__aside .verdict'),
        submit: r('#answer-submit'),
        line: r('#answer-verdict-line'),
        vh: window.innerHeight,
      };
    });
    if (!g.fields || !g.bar || !g.card || !g.submit) throw new Error(`${tag}: 2 列でない`);
    if (g.bar.left < g.fields.right - 0.5) throw new Error(`${tag}: 下の帯が欄に重なる`);
    if (g.submit.bottom > g.vh + 0.5) throw new Error(`${tag}: ［保存］ が窓の外`);
    if (g.line) throw new Error(`${tag}: 縦の判定の 1 行が見える`);
  };
  const text = async (p, sel) => ((await p.locator(sel).first().textContent()) ?? '').trim();
  /** LC・一言・2 つのタップを入れる（S は LC が上） */
  const answer = async (p, side) => {
    await p.locator('#record-lc').fill(side === 'S' ? '150.5' : '99.5');
    await p.locator('#record-broken').fill('架空の崩れの条件');
    await seg(p, 'LC を動かしたか', 'そのまま').click();
    await seg(p, '時間足を変えたか', 'そのまま').click();
  };

  // T-A1（AC-1・AC-2・AC-3・AC-5・AC-6・AC-7・AC-8・AC-9）: ホームの行 → 昨日の px-2（S）→ 保存 → 心理のシート「次へ（残り 1 件）」→
  // 今日の px-1（2 / 2 件）→ 保存 →「完了」→ ホーム（行が消える）。PUT は ?expect=pending・本文 pendingReview: false
  await check('T-A1', async () => {
    const seen = [];
    const out = [];
    for (const [w, h] of [
      [360, 780],
      [390, 844],
      [844, 390],
      [1440, 900],
    ]) {
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme);
        const look = lookOf(p, seen);
        const shot = shotOf(p);
        const tag = `${w} ${theme}`;
        const cols = w > h;
        // 最後の件の ［完了］ は、ダークは心理のシートの下のボタンから（AC-7 の主な使い方。コードレビュー 3）、ライトは Escape で
        // シートを閉じてから画面の ［完了］（最後の件の 1 行とフォーカスを見る）
        const viaEscape = theme === 'light';
        try {
          await p.goto(`${base}/`);
          await waitReady(p, 'ホーム');
          const row = p.locator('.homepending a.rowlink');
          await row.waitFor({ timeout: 15000 });
          // 流れを開く前の履歴（［完了］ の後に同じ段へ戻る = 1 件の画面の段を残さない）
          const before = await p.evaluate(() => ({
            len: history.length,
            depth: history.state?.appDepth ?? 0,
          }));
          expectEq(
            await text(p, '.homepending .rowlink__text'),
            '振り返り待ち 2 件',
            `${tag} ホームの行`,
          );
          expectEq(await text(p, '.homepending .rowlink__meta'), '答えを入れる', `${tag} 行の添え`);
          expectEq(await p.locator('.homepending .homepending__mark').count(), 1, `${tag} 行の札`);
          {
            // 添えは › のすぐ左（行の右の端から › の幅 + 余白 + --sp-2 の内側。行の真ん中に浮かせない。見直し 2）
            const gap = await row.evaluate((a) => {
              const meta = a.querySelector('.rowlink__meta').getBoundingClientRect();
              const pad = Number.parseFloat(getComputedStyle(a).paddingRight);
              const arrow = Number.parseFloat(getComputedStyle(a, '::after').width) || 0;
              return Math.round(a.getBoundingClientRect().right - pad - arrow - meta.right);
            });
            if (gap < 6 || gap > 10)
              throw new Error(`${tag}: 添えと › の間 ${gap}px（--sp-2 でない）`);
          }
          if (cols)
            expectEq(
              await p.locator('.home__main > .homepending:first-child').count(),
              1,
              `${tag} 2 列のホームの行は左の列の先頭`,
            );
          expectEq(await row.getAttribute('href'), '/trades/px-2/answer', `${tag} 行の行き先`);
          await look(`${tag} ホーム`, w);
          await shot('answer-home', w, h, theme);
          const started = Date.now();
          let ops = 1;
          await row.click();
          await p.locator(SUBMIT).waitFor({ timeout: 15000 });
          expectEq(path(p), '/trades/px-2/answer', `${tag} 1 件目の URL`);
          expectEq(await text(p, '.appbar__sub'), '1 / 2 件', `${tag} 1 件目の進み具合`);
          expectEq(
            await p.locator('.appbar__progressbar').getAttribute('width'),
            '0',
            `${tag} 1 件目の進み具合の線`,
          );
          expectEq(await text(p, SUBMIT), '保存', `${tag} 主のボタン`);
          expectEq(await p.locator('#record-lc').inputValue(), '', `${tag} 空の LC`);
          // 損益の行（明細の損益なし = 事実から +5,000 円。オーナーの指示で普通に出す）
          const sum = await text(p, '.rsum__text');
          if (!sum.includes('+5,000')) throw new Error(`${tag} 要約に損益が無い: ${sum}`);
          await look(`${tag} 1 件目を開いた`, w);
          if (cols) await twoCol(p, `${tag} 1 件目を開いた`);
          await shot('answer-open', w, h, theme);
          await answer(p, 'S');
          ops += 4;
          const line = await text(p, cols ? '.record__aside .verdict' : '#answer-verdict-line');
          if (!/R/.test(line)) throw new Error(`${tag} 判定: ${line}`);
          await look(`${tag} 答えを入れた`, w);
          if (cols) await twoCol(p, `${tag} 答えを入れた`);
          await shot('answer-typed', w, h, theme);
          if (!cols) {
            // 下の帯の判定の 1 行は 1 行（360 でも札・R・リスク・› が折れない。見直し 6）
            const v = await p.locator('#answer-verdict-line').evaluate((b) => {
              const kids = [...b.children].filter((k) => k.getBoundingClientRect().width > 0);
              const tops = kids.map((k) =>
                Math.round(k.getBoundingClientRect().top + k.getBoundingClientRect().height / 2),
              );
              return {
                rows: new Set(tops.map((t) => Math.round(t / 12))).size,
                spread: Math.max(...tops) - Math.min(...tops),
                widths: kids.map(
                  (k) =>
                    `${k.className.baseVal ?? k.className}:${Math.round(k.getBoundingClientRect().width)}`,
                ),
                box: Math.round(b.clientWidth),
              };
            });
            if (v.spread > 12)
              throw new Error(`${tag}: 判定の 1 行が折れる（${v.box}px: ${v.widths.join(' ')}）`);
          }
          await p.locator(SUBMIT).click();
          ops += 1;
          await p.locator(`${SHEET}[open]`).waitFor({ timeout: 15000 });
          expectEq(await text(p, `${SHEET} h2`), '保存しました', `${tag} 心理のシートの題`);
          const put = fake.puts.at(-1);
          expectEq(put?.query, '?expect=pending', `${tag} PUT の検索部分`);
          expectEq(put?.body.pendingReview, false, `${tag} PUT の pendingReview`);
          // AC-6: 短い形（平常心 + 候補 3 + ［ほかの心理（N）］）。2 つ目の候補を押すとその取引のタグになる
          const short = p.locator(`${SHEET} .emotions__short`);
          expectEq(
            await short.locator('.chip:not(.emotions__more)').count(),
            4,
            `${tag} 平常心 + 候補 3`,
          );
          expectEq(await short.locator('.emotions__more').count(), 1, `${tag} ほかの心理`);
          await short.locator('.chip:not(.emotions__more)').nth(1).click();
          ops += 1;
          await expectPollAsync(
            async () => (fake.trades.find((t) => t.id === 'px-2')?.emotionTags?.length ?? 0) === 1,
            `${tag} 心理のタグの保存`,
          );
          const close = p.locator(`${SHEET} .emotions__actions button`).last();
          expectEq(
            ((await close.textContent()) ?? '').trim(),
            '次へ（残り 1 件）',
            `${tag} シートのボタン`,
          );
          await look(`${tag} 保存の後のシート`, w);
          await shot('answer-saved-sheet', w, h, theme);
          await close.click();
          ops += 1;
          const firstMs = Date.now() - started;
          await p.locator(SUBMIT).waitFor({ timeout: 15000 });
          expectEq(path(p), '/trades/px-1/answer', `${tag} 2 件目の URL`);
          expectEq(new URL(p.url()).search, '?done=1', `${tag} 2 件目の done`);
          expectEq(await text(p, '.appbar__sub'), '2 / 2 件', `${tag} 2 件目の進み具合`);
          await answer(p, 'L');
          await p.locator(SUBMIT).click();
          await p.locator(`${SHEET}[open]`).waitFor({ timeout: 15000 });
          const last = p.locator(`${SHEET} .emotions__actions button`).first();
          await expectPollAsync(
            async () => ((await last.textContent()) ?? '').trim() === '完了',
            `${tag} 最後の件のシートのボタン`,
          );
          await shot('answer-last-sheet', w, h, theme);
          if (viaEscape) {
            // シートを閉じる（戻るの段）→ 判定のカードの見出しへフォーカス・片づいた 1 行・画面の主のボタン「完了」
            await p.keyboard.press('Escape');
            await p.locator(`${SHEET}[open]`).waitFor({ state: 'detached', timeout: 5000 });
            expectEq(await text(p, NEXT), '完了', `${tag} 最後の件の主のボタン`);
            await expectPollAsync(
              async () =>
                (await p.evaluate(() => document.activeElement?.id)) === 'answer-saved-title',
              `${tag} 閉じた後のフォーカス（見出し）`,
            );
            const card = await text(p, '.answer__saved .verdict');
            expectEq(await p.locator('#answer-review').count(), 1, `${tag} 振り返りで見る`);
            if (!card.includes('振り返り待ちにすべて答えを入れました（2 件）'))
              throw new Error(`${tag} 最後の件の 1 行: ${card}`);
            await look(`${tag} 最後の件の保存の後`, w);
            await shot('answer-last', w, h, theme);
            await p.locator(NEXT).click();
          } else if (w === 360) {
            // ［振り返りで見る］（#418）: シートから振り返りのタブへ
            await p.locator('#answer-review-sheet').click();
            await p.waitForURL((u) => u.pathname === '/review', { timeout: 8000 });
            return;
          } else {
            await last.click();
          }
          await waitReady(p, 'ホーム');
          expectEq(path(p), '/', `${tag} ［完了］ の後`);
          await p.locator('.homerow').first().waitFor({ timeout: 15000 });
          await settle(p);
          expectEq(await p.locator('.homepending').count(), 0, `${tag} 最後の後のホームの行`);
          await shot('answer-home-done', w, h, theme);
          // ［完了］ は流れを開いた画面へ戻る（積まない）: 開く前と同じ段（深さ）に戻る（1 件の画面・詳細を積まない）
          const after = await p.evaluate(() => ({
            len: history.length,
            depth: history.state?.appDepth ?? 0,
          }));
          expectEq(after.depth, before.depth, `${tag} ［完了］ の後の段の深さ`);
          expectEq(
            fake.trades.filter((t) => t.record.pendingReview === true).length,
            0,
            `${tag} 振り返り待ちの残り`,
          );
          expectEq(errors.length, 0, `${tag} ページのエラー`);
          if (w === 390 && theme === 'dark')
            out.push(
              `1 件の操作 ${ops} 回（行 1・LC と一言 2・タップ 2・保存 1・心理 1・次へ 1）・自動の操作で ${firstMs}ms`,
            );
        } finally {
          await c.close();
        }
      }
    }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。${out.join('')}`;
  });

  // T-A2（AC-10・AC-5 の詳細）: 詳細のカードの直後の ［答えを入れる］ → 1 件の画面。✕ で詳細へ戻る（書きかけなし）
  await check('T-A2', async () => {
    const seen = [];
    for (const [w, h] of [
      [360, 780],
      [390, 844],
    ]) {
      for (const theme of THEMES) {
        const { c, p, errors } = await context(w, h, theme);
        const tag = `${w} ${theme}`;
        try {
          await p.goto(`${base}/trades/px-1`);
          await waitDetail(p);
          await p.locator('main .pendingcard').waitFor({ timeout: 15000 });
          const facts = await text(p, 'main .pendingcard__facts');
          if (!facts.includes('−3,000円')) throw new Error(`${tag} 事実の段の損益: ${facts}`);
          await lookOf(p, seen)(`${tag} 詳細`, w);
          await shotOf(p)('answer-detail', w, h, theme);
          await p.locator('#detail-answer').click();
          await p.locator(SUBMIT).waitFor({ timeout: 15000 });
          expectEq(path(p), '/trades/px-1/answer', `${tag} 行き先`);
          await p.locator('.appbar__close').click();
          await waitDetail(p);
          expectEq(path(p), '/trades/px-1', `${tag} ✕ の後`);
          expectEq(await p.locator('.toast').count(), 0, `${tag} 書きかけの知らせ`);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。詳細 → 1 件の画面 → ✕ で詳細`;
  });

  // T-A3（AC-12・AC-13）: 開いている間にほかで答えが入った（409 notPending）→ 書かずに 1 行と ［次へ］。答えの入った取引を直接開く
  // → 同じ 1 行。エントリーが 3 つの取引も答えの欄が開き、要約のインが 3 つとも読める（#378）
  await check('T-A3', async () => {
    const seen = [];
    for (const theme of THEMES) {
      const { c, p, fake, errors } = await context(390, 844, theme, {
        trades: [...REVIEW_S1, ...PENDING_TRADES, PENDING_MANY_ENTRIES],
      });
      try {
        await p.goto(`${base}/trades/px-1/answer`);
        await p.locator(SUBMIT).waitFor({ timeout: 15000 });
        await answer(p, 'L');
        // ほかの画面で答えが入った（共有の fixture の取引を書き換えず、偽の API の配列の中だけを置き換える）
        const at = fake.trades.findIndex((x) => x.id === 'px-1');
        const { pendingReview: _p, ...rest } = fake.trades[at].record;
        const t = { ...fake.trades[at] };
        fake.trades[at] = t;
        t.record = {
          ...rest,
          lc: 99.5,
          lcDecidedBeforeEntry: true,
          lcMove: { kind: 'none' },
          timeframeChange: 'none',
        };
        const before = JSON.stringify(t);
        await p.locator(SUBMIT).click();
        await p.locator('.answer__blocked').waitFor({ timeout: 15000 });
        expectEq(
          await text(p, '.answer__blocked [role="status"]'),
          'この取引はほかの画面で答えが入りました',
          `${theme} 409 の 1 行`,
        );
        expectEq(
          JSON.stringify(fake.trades.find((x) => x.id === 'px-1')),
          before,
          `${theme} 書かない`,
        );
        await p.locator(NEXT).waitFor();
        // 主のボタンは下の帯（ほかの画面と同じ）
        expectEq(
          await p.locator('.answer__blocked > .record__submit--bar #answer-next').count(),
          1,
          `${theme} 409 の主のボタンの置き場`,
        );
        await lookOf(p, seen)(`${theme} 409`, 390);
        await shotOf(p)('answer-taken-409', 390, 844, theme);
        await p.goto(`${base}/trades/rv-1/answer`);
        await p.locator('.answer__blocked').waitFor({ timeout: 15000 });
        expectEq(
          await text(p, '.answer__blocked [role="status"]'),
          'この取引はほかの画面で答えが入りました',
          `${theme} 答えの入った取引`,
        );
        await p.goto(`${base}/trades/px-3/answer`);
        await p.locator(SUBMIT).waitFor({ timeout: 15000 });
        expectEq(
          await p.locator('.answer__blocked').count(),
          0,
          `${theme} エントリー 3 つの空の状態`,
        );
        const three = await text(p, '.rsum__l2');
        for (const want of ['12,345.5', '12,360', '12,380.25'])
          if (!three.includes(want)) throw new Error(`${theme} エントリー 3 つの要約: ${three}`);
        await lookOf(p, seen)(`${theme} エントリーが 3 つ`, 390);
        await shotOf(p)('answer-multi-three', 390, 844, theme);
        expectEq(errors.length, 0, `${theme} ページのエラー`);
      } finally {
        await c.close();
      }
    }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。409 は書かずに 1 行と ［次へ］・答えの入った取引・エントリーが 3 つの答えの欄`;
  });

  // T-A10（#378 の AC-7）: エントリーが 2 つの振り返り待ち（例 E1）。要約に札「エントリー 2」・「イン 100」「/ 102」「→ 決済 103」・数量の合計、取引の欄のシートは読むだけの
  // エントリーの一覧、逆側の LC は LC の欄の赤の 1 行がエントリーを名指して保存しない、LC 99 と 2 つのタップで判定の 1 行が
  // 「計画どおりの勝ち」→ 保存。360×780・390×844・1440×900 × ダーク / ライトで横 0・当たり 0・はみ出し 0
  await check('T-A10', async () => {
    const seen = [];
    for (const [w, h] of [
      [360, 780],
      [390, 844],
      [1440, 900],
    ]) {
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme, {
          trades: [...REVIEW_S1, ...PENDING_TRADES, PENDING_TWO_ENTRIES],
        });
        const tag = `${w} ${theme}`;
        const cols = w > h;
        const look = lookOf(p, seen);
        const shot = shotOf(p);
        try {
          await p.goto(`${base}/trades/px-4/answer`);
          await p.locator(SUBMIT).waitFor({ timeout: 15000 });
          const l2 = await text(p, '.rsum__l2');
          for (const want of ['エントリー 2', '数量 200', 'イン 100', '/ 102', '→ 決済 103'])
            if (!l2.includes(want)) throw new Error(`${tag} 要約: ${l2}`);
          // 2 行目の塊は区切りが前（折れた行の末尾に「/」が残らない。デザインレビュー 1）
          const l2Parts = (await p.locator('.rsum__l2 .rsum__part').allTextContents()).map((t) =>
            t.trim(),
          );
          if (l2Parts.some((t) => t.endsWith('/'))) throw new Error(`${tag} 要約の塊: ${l2Parts}`);
          await look(`${tag} 開いた`, w);
          await shot('answer-multi', w, h, theme);
          // 取引の欄のシート: イン・数量・エントリーの時刻の欄が無く、読むだけの一覧
          await p.locator('#answer-edit-fields').click();
          await p.locator('#record-fixed-entries').waitFor({ timeout: 15000 });
          expectEq(await p.locator('#record-entry').count(), 0, `${tag} イン の欄`);
          expectEq(await p.locator('#record-quantity').count(), 0, `${tag} 数量の欄`);
          expectEq(await p.locator('#record-entry-time').count(), 0, `${tag} エントリーの時刻の欄`);
          expectEq(await p.locator('.record__fixedrow').count(), 2, `${tag} 読むだけの行`);
          // 並び: エントリーの一覧 → 決済 | 決済の時刻（同じ段。デザインレビュー 3）。シートの開く動きの間の位置に依らないよう、
          // 文書の中の順で見る
          const exitAfter = await p.locator('#record-fixed-entries').evaluate((el) => {
            const exit = document.getElementById('record-exit');
            return (
              exit !== null &&
              (el.compareDocumentPosition(exit) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
            );
          });
          if (!exitAfter) throw new Error(`${tag} 決済がエントリーの一覧より上`);
          expectEq(
            await p.locator('.record__pair--exit #record-exit-time').count(),
            1,
            `${tag} 決済の時刻が決済の隣`,
          );
          await look(`${tag} 取引の欄のシート`, w);
          await shot('answer-multi-fields', w, h, theme);
          await p.keyboard.press('Escape');
          await p.locator('#record-fixed-entries').waitFor({ state: 'hidden', timeout: 15000 });
          // 逆側の LC（1 つ目のイン 100 より上）→ 押しても保存しない・LC の欄の赤の 1 行が名指す
          await p.locator('#record-lc').fill('101');
          await p.locator('#record-broken').fill('架空の崩れの条件');
          await seg(p, 'LC を動かしたか', 'そのまま').click();
          await seg(p, '時間足を変えたか', 'そのまま').click();
          await p.locator(SUBMIT).click();
          const err = p.locator('#record-lc-error');
          await err.waitFor({ timeout: 15000 });
          const errText = ((await err.textContent()) ?? '').trim();
          if (!errText.includes('1 つ目のイン 100'))
            throw new Error(`${tag} LC の誤り: ${errText}`);
          // 誤りの間は「入る前に」の添えを出さず、誤りが欄のすぐ下（デザインレビュー 2）
          expectEq(await p.locator('#record-lc-late').count(), 0, `${tag} 誤りの間の添え`);
          const lcBottom = await p
            .locator('#record-lc')
            .evaluate((el) => el.getBoundingClientRect().bottom);
          const errTop = await err.evaluate((el) => el.getBoundingClientRect().top);
          if (errTop - lcBottom > 16) throw new Error(`${tag} LC の誤りが欄から離れている`);
          expectEq(fake.puts.length, 0, `${tag} 逆側の LC で PUT`);
          await look(`${tag} 逆側の LC`, w);
          await shot('answer-multi-lc-error', w, h, theme);
          await p.locator('#record-lc').fill('99');
          const line = await text(p, cols ? '.record__aside .verdict' : '#answer-verdict-line');
          if (!line.includes('計画どおりの勝ち')) throw new Error(`${tag} 判定: ${line}`);
          await look(`${tag} 答えを入れた`, w);
          await shot('answer-multi-typed', w, h, theme);
          await p.locator(SUBMIT).click();
          await p.locator(`${SHEET}[open]`).waitFor({ timeout: 15000 });
          const put = fake.puts.filter((x) => x.id === 'px-4');
          expectEq(put.length, 1, `${tag} PUT の数`);
          expectEq(put[0].query, '?expect=pending', `${tag} PUT の検索部分`);
          expectEq(
            JSON.stringify(put[0].body.entries),
            JSON.stringify(PENDING_TWO_ENTRIES.record.entries),
            `${tag} 本文のエントリー`,
          );
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。エントリー 2 つの要約・読むだけの一覧・逆側の LC の名指し・判定の 1 行`;
  });

  // T-A4（AC-11）: 振り返り待ちの編集の画面の URL を開くと 1 件の画面に付け替える
  await check('T-A4', async () => {
    const { c, p, errors } = await context(390, 844, 'dark');
    try {
      await p.goto(`${base}/trades/px-2/edit`);
      await p.locator(SUBMIT).waitFor({ timeout: 15000 });
      expectEq(path(p), '/trades/px-2/answer', '付け替えの後の URL');
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '/trades/px-2/edit → /trades/px-2/answer';
  });

  // T-A5（AC-13）: 390×844・360×780 で振り返り待ちの行だけ・記録の書きかけの行と両方のどちらも、ホームは縦横のスクロール 0
  await check('T-A5', async () => {
    const out = [];
    const scroll = (p) =>
      p.evaluate(() => ({
        v: document.scrollingElement.scrollHeight - window.innerHeight,
        x: document.documentElement.scrollWidth - window.innerWidth,
      }));
    for (const [w, h] of [
      [390, 844],
      [360, 780],
      [844, 390],
    ])
      for (const theme of THEMES) {
        const { c, p, errors } = await context(w, h, theme);
        const tag = `${w}×${h} ${theme}`;
        // 横（2 列）は高さ 390 で縦に送る形（9.4 の 1 画面の約束は縦の窓だけ）: 横 0・当たり・はみ出しと縦の px を記録する
        const landscape = w > h;
        const seen = [];
        try {
          await p.goto(`${base}/`);
          await waitReady(p, 'ホーム');
          await p.locator('.homepending a.rowlink').waitFor({ timeout: 15000 });
          // 月の初めは今月の数字がまだ無い
          await p.locator('.homemonth').first().waitFor({ timeout: 15000 });
          await settle(p);
          let m = await scroll(p);
          if ((!landscape && m.v > 0) || m.x > 0)
            throw new Error(`${tag} 行だけ: 縦 ${m.v}px・横 ${m.x}px`);
          out.push(`${tag} 行だけ 縦 ${m.v}px`);
          await p.locator('#appnav-record').click();
          await toReview(p);
          await p.locator('#record-lc').fill('99.5');
          await backOutOfRecord(p);
          await p.locator('.homedraft a.rowlink[href="/record"]').waitFor({ timeout: 15000 });
          await p.locator('.homepending a.rowlink').waitFor({ timeout: 15000 });
          await settle(p);
          m = await scroll(p);
          if ((!landscape && m.v > 0) || m.x > 0)
            throw new Error(`${tag} 両方: 縦 ${m.v}px・横 ${m.x}px`);
          if (landscape) {
            await lookOf(p, seen)(`${tag} 両方`, w);
            expectEq(
              await p.locator('.home__main > .homepending:first-child').count(),
              1,
              `${tag} 振り返り待ちの行は左の列の先頭`,
            );
          }
          out.push(`${tag} 両方 縦 ${m.v}px`);
          await shotOf(p)('answer-home-draft', w, h, theme);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return out.join(' / ');
  });

  // T-A6（AC-14）: 1 件の画面は縦の 390×844（安全域 0 と 上 47・下 34）で縦のスクロール 0px、幅 360 で横 0px。口座 3 つの取引と
  // 足を持つ取引（合成の option-legs.json の P4 = 買いの 2 本から答えの欄を外した振り返り待ち）を含む。P1（売りの裸を含む = LC の
  // 枠に「LC での損失の見込み」が上がる。記録する画面の 2 段目と同じ並び）は縦の px を記録するだけ（横は 0px を見る）
  await check('T-A6', async () => {
    const out = [];
    const items = JSON.parse(
      readFileSync(join(ROOT, 'tests/fixtures/records/option-legs.json'), 'utf8'),
    ).items;
    const insts = [];
    const legTradeOf = (name, id, n) => {
      const fx = items.find((x) => x.name === name);
      const inst = {
        id: `inst-opt-${name}`,
        ...fx.instrument,
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      };
      delete inst.underlying;
      insts.push(inst);
      const record = { ...fx.record, instrumentId: inst.id, pendingReview: true };
      for (const k of [
        'lc',
        'riskPlan',
        'lcDecidedBeforeEntry',
        'lcMove',
        'timeframeChange',
        'brokenCondition',
        'lcLossPlanYen',
      ])
        delete record[k];
      record.entries = record.entries.map(({ lc: _lc, ...e }) => e);
      return {
        id,
        schemaVersion: 3,
        createdAt: 1700000004009 + n,
        updatedAt: 1700000004009 + n,
        record,
        snapshot: fx.snapshot,
      };
    };
    const legTrades = [legTradeOf('P4', 'px-opt', 0), legTradeOf('P1', 'px-opt-naked', 1)];
    for (const [w, h] of [
      [390, 844],
      [360, 780],
    ])
      for (const safe of w === 390 ? [false, true] : [false])
        for (const [name, tid, extra] of [
          ['口座 3 つ', 'px-1', { accounts: ACCOUNTS_3_LONG }],
          ['足を持つ取引', 'px-opt', {}],
          ['足を持つ取引（売りの裸を含む・参考）', 'px-opt-naked', {}],
        ]) {
          const { c, p, fake, errors } = await context(w, h, 'dark', extra);
          try {
            fake.instruments.push(...insts);
            fake.trades.push(...legTrades);
            if (safe)
              await c.addInitScript(() => {
                const put = () => {
                  const st = document.createElement('style');
                  st.textContent =
                    ':root:root{--safe-top:47px;--safe-bottom:34px;--safe-left:0px;--safe-right:0px}';
                  document.head.append(st);
                };
                if (document.head) put();
                else document.addEventListener('DOMContentLoaded', put);
              });
            await p.goto(`${base}/trades/${tid}/answer`);
            await p.locator(SUBMIT).waitFor({ timeout: 15000 });
            await settle(p);
            const m = await p.evaluate(() => ({
              v: document.scrollingElement.scrollHeight - window.innerHeight,
              x: document.documentElement.scrollWidth - window.innerWidth,
            }));
            const where = `${w}×${h}${safe ? '（安全域 47 / 34）' : ''} ${name}`;
            if (m.x > 0) throw new Error(`${where}: 横スクロール ${m.x}px`);
            if (w === 390 && m.v > 0 && tid !== 'px-opt-naked')
              throw new Error(`${where}: 縦スクロール ${m.v}px`);
            out.push(`${where} 縦 ${m.v}px`);
            if (!safe && w === 390) await shotOf(p)(`answer-${tid}`, w, h, 'dark');
            expectEq(errors.length, 0, `${where} ページのエラー`);
          } finally {
            await c.close();
          }
        }
    return out.join(' / ');
  });
  // T-A7（コードレビュー 1・設計書 C106）: ホームの行から開いた流れで、保存の後に ✕ を押すと流れを開いた画面（ホーム）へ戻る
  // （埋めた取引の詳細へ進まない = 開く前と同じ段の深さ）
  await check('T-A7', async () => {
    const out = [];
    for (const [w, h, theme] of [
      [390, 844, 'dark'],
      [1440, 900, 'light'],
    ]) {
      const { c, p, errors } = await context(w, h, theme);
      const tag = `${w} ${theme}`;
      try {
        await p.goto(`${base}/`);
        await waitReady(p, 'ホーム');
        await p.locator('.homepending a.rowlink').waitFor({ timeout: 15000 });
        const before = await p.evaluate(() => ({
          len: history.length,
          depth: history.state?.appDepth ?? 0,
        }));
        await p.locator('.homepending a.rowlink').click();
        await p.locator(SUBMIT).waitFor({ timeout: 15000 });
        await answer(p, 'S');
        await p.locator(SUBMIT).click();
        await p.locator(`${SHEET}[open]`).waitFor({ timeout: 15000 });
        await p.keyboard.press('Escape');
        await p.locator(`${SHEET}[open]`).waitFor({ state: 'detached', timeout: 5000 });
        await p.locator('.appbar__close').click();
        await waitReady(p, 'ホーム');
        expectEq(path(p), '/', `${tag} 保存の後の ✕`);
        // 進まずに戻った（埋めた取引の詳細を積まない）: 開く前と同じ段
        const after = await p.evaluate(() => ({
          len: history.length,
          depth: history.state?.appDepth ?? 0,
        }));
        expectEq(after.depth, before.depth, `${tag} ✕ の後の段の深さ`);
        expectEq(errors.length, 0, `${tag} ページのエラー`);
        out.push(`${tag} ホーム → 保存 → ✕ でホーム`);
      } finally {
        await c.close();
      }
    }
    return out.join(' / ');
  });

  // T-A8（撮影と測り）: 読み込み中・読み込めない・答えの入った取引（taken）の 1 件の画面を、4 つの窓 × ダーク / ライトで測って撮る
  await check('T-A8', async () => {
    const seen = [];
    for (const [w, h] of [
      [360, 780],
      [390, 844],
      [844, 390],
      [1440, 900],
    ])
      for (const theme of THEMES) {
        const { c, p, errors } = await context(w, h, theme);
        const tag = `${w} ${theme}`;
        try {
          // 読み込み中: 取引の GET を返さない（このページの経路が文脈の偽の API より先に当たる）
          let release = () => {};
          const held = new Promise((r) => {
            release = r;
          });
          await p.route('**/api/trades/px-1', async (r) => {
            await held;
            await r.fallback();
          });
          await p.goto(`${base}/trades/px-1/answer`);
          await p.locator('main .loading[role="status"]').waitFor({ timeout: 15000 });
          await lookOf(p, seen)(`${tag} 読み込み中`, w);
          await shotOf(p)('answer-loading', w, h, theme);
          // 読み込み中の面は要約のカードと同じ位置・高さ（読み終えても段がずれない。見直し 5）
          const rectOf = (q) =>
            p
              .locator(q)
              .first()
              .evaluate((e) => {
                const b = e.getBoundingClientRect();
                return { top: Math.round(b.top), height: Math.round(b.height) };
              });
          const skel = await rectOf('.answer__skel');
          release();
          await p.locator(SUBMIT).waitFor({ timeout: 15000 });
          await settle(p);
          const card = await rectOf('form.record--answer .rstmt__card--sum');
          if (Math.abs(skel.top - card.top) > 2 || Math.abs(skel.height - card.height) > 2)
            throw new Error(
              `${tag}: 読み込み中の面 ${skel.top}/${skel.height}px と要約のカード ${card.top}/${card.height}px がずれる`,
            );
          await p.unroute('**/api/trades/px-1');
          // 読み込めない（503）: 知らせと ［再読み込み］
          await p.route('**/api/trades/px-2', (r) =>
            r.fulfill({
              status: 503,
              contentType: 'application/json',
              body: '{"error":"unavailable"}',
            }),
          );
          await p.goto(`${base}/trades/px-2/answer`);
          await p.locator('main .notice--error[role="alert"]').waitFor({ timeout: 15000 });
          await lookOf(p, seen)(`${tag} 読み込めない`, w);
          await shotOf(p)('answer-failed', w, h, theme);
          // 答えの入った取引（taken）: 空の状態の形と下の帯の ［次へ］
          await p.goto(`${base}/trades/rv-1/answer`);
          await p.locator('.answer__blocked .empty').waitFor({ timeout: 15000 });
          await p.locator(NEXT).waitFor();
          await lookOf(p, seen)(`${tag} taken`, w);
          await shotOf(p)('answer-taken', w, h, theme);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（読み込み中・読み込めない・taken）`;
  });

  /**
   * 横・広いの 2 列: 右の列の状態の 1 行（.record__asidestatus）が判定のカードのスクロール（.record__aside）の外にあり、文字が
   * あって、窓の中・右の列（.record__submit--bar）の中・［保存］ の上に見える（PR-1 のデザインレビュー 1。844×390 で押し出されて
   * 見えなかった）
   */
  async function statusShown(p, tag) {
    const m = await p.evaluate(() => {
      const el = document.querySelector('.record__asidestatus');
      if (!el) return { missing: true };
      const r = el.getBoundingClientRect();
      const col = el.closest('.record__submit--bar')?.getBoundingClientRect();
      const btn = document
        .querySelector('.record__submit--bar button[type="submit"]')
        ?.getBoundingClientRect();
      const vh = window.visualViewport?.height ?? window.innerHeight;
      return {
        missing: false,
        inScroll: el.closest('.record__aside') !== null,
        text: (el.textContent ?? '').trim(),
        height: Math.round(r.height),
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        vh: Math.round(vh),
        inCol: col ? r.top >= col.top - 0.5 && r.bottom <= col.bottom + 0.5 : false,
        aboveBtn: btn ? r.bottom <= btn.top + 0.5 : false,
      };
    });
    const bad =
      m.missing ||
      m.inScroll ||
      m.text === '' ||
      m.height <= 0 ||
      m.top < 0 ||
      m.bottom > m.vh + 0.5 ||
      !m.inCol ||
      !m.aboveBtn;
    if (bad) throw new Error(`${tag}: 右の列の状態の 1 行が見えない ${JSON.stringify(m)}`);
  }

  // T-A9（#377・設計書 C108・AC-12・AC-14 の PR-1 分）: 向き・原資産の価格の無い足つきの振り返り待ち（px-nu）の 1 件の画面。
  // 原資産の 2 欄は LC の枠の LC の上（取引の欄のシートに無い）・360×640 と 844×390 で 2 欄と LC が最初の画面に入る・空のまま
  // ［保存］ で要求を送らずイン（原資産）へフォーカスと 2 欄の 1 行・入れて保存すると PUT の本文に向き L と 2 つの価格。欄の名前は
  // 詳細と同じ「イン（原資産）」「決済（原資産）」。横・広いの 2 列では右の列の状態の 1 行が判定のカードのスクロールの外で、
  // 窓と右の列の中・［保存］ の上に見える（PR-1 のデザインレビュー 1）。
  // 4 つの窓（と 360×640）× ダーク / ライトで横 0・当たり 0・はみ出し 0。--shots は answer-no-underlying（空）・
  // answer-no-underlying-attempted（押した後）
  await check('T-A9', async () => {
    const seen = [];
    for (const [w, h] of [
      [360, 640],
      [360, 780],
      [390, 844],
      [844, 390],
      [1440, 900],
    ])
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme, {
          trades: [...REVIEW_S1, PENDING_NO_UNDERLYING],
        });
        fake.instruments.push(FAKE_OPT_QRV);
        const tag = `${w}×${h} ${theme}`;
        try {
          await p.goto(`${base}/trades/px-nu/answer`);
          await p.locator(SUBMIT).waitFor({ timeout: 15000 });
          await settle(p);
          // 2 欄は LC の枠の中に 1 回だけ・空
          for (const sel of ['#record-entry', '#record-exit']) {
            expectEq(await p.locator(sel).count(), 1, `${tag} ${sel} の数`);
            expectEq(await p.locator(`.record__lc ${sel}`).count(), 1, `${tag} ${sel} の置き場`);
            expectEq(await p.locator(sel).inputValue(), '', `${tag} ${sel} は空`);
          }
          // 欄の名前は詳細の事実の段と同じ（デザインレビュー 3）
          expectEq(
            await text(p, 'label[for="record-entry"]'),
            'イン（原資産）',
            `${tag} イン（原資産）の名前`,
          );
          expectEq(
            await text(p, 'label[for="record-exit"]'),
            '決済（原資産）',
            `${tag} 決済（原資産）の名前`,
          );
          // 題に向きの文字が出ない
          expectEq(await text(p, '.appbar__title'), FAKE_OPT_QRV.name, `${tag} 題`);
          // 最初の画面（スクロールの前）に 2 欄と LC（縦の 360×640・横 844×390。AC-14）
          if ((w === 360 && h === 640) || (w === 844 && h === 390)) {
            const fit = await p.evaluate(() => {
              const vh = window.visualViewport?.height ?? window.innerHeight;
              // 下に貼り付いた帯が欄と横に重なるとき（縦の形）だけ、帯の上端までを最初の画面とする（横・広いの 2 列は帯が右の列）
              const bar = document.querySelector('form.record--answer > .record__submit--bar');
              const b = bar?.getBoundingClientRect();
              const sticky = bar && getComputedStyle(bar).position !== 'static';
              return ['#record-entry', '#record-exit', '#record-lc'].map((q) => {
                const r = document.querySelector(q)?.getBoundingClientRect();
                const over = sticky && b && r && b.left < r.right && b.right > r.left;
                const limit = over ? Math.min(vh, b.top) : vh;
                return {
                  q,
                  ok: r !== undefined && r.top >= 0 && r.bottom <= limit + 0.5,
                  bottom: Math.round(r?.bottom ?? -1),
                  limit: Math.round(limit),
                };
              });
            });
            const out = fit.filter((x) => !x.ok);
            if (out.length > 0)
              throw new Error(
                `${tag}: 最初の画面に入らない ${out.map((x) => `${x.q} ${x.bottom}/${x.limit}`).join(' ')}`,
              );
          }
          if (w >= 844) await statusShown(p, `${tag} 空`);
          await lookOf(p, seen)(`${tag} 空`, w);
          await shotOf(p)('answer-no-underlying', w, h, theme);
          // 空のまま押す: 要求なし・イン（原資産）へ・2 欄に 1 行
          await p.locator('#record-lc').fill('36400');
          await seg(p, 'LC を動かしたか', 'そのまま').click();
          await seg(p, '時間足を変えたか', 'そのまま').click();
          const before = fake.puts.length;
          await p.locator(SUBMIT).click();
          await expectPollAsync(
            async () => p.evaluate(() => document.activeElement?.id === 'record-entry'),
            `${tag} イン（原資産）へフォーカス`,
          );
          expectEq(fake.puts.length, before, `${tag} 要求なし`);
          expectEq(
            (await p
              .locator('.record__lc .field__error, .record__lc [role="alert"]')
              .filter({ hasText: '入力してください' })
              .count()) >= 2,
            true,
            `${tag} 2 欄の 1 行`,
          );
          if (w >= 844) await statusShown(p, `${tag} 押した後`);
          await lookOf(p, seen)(`${tag} 押した後`, w);
          await shotOf(p)('answer-no-underlying-attempted', w, h, theme);
          // 入れて保存: 向き L（LC が下）と 2 つの価格
          await p.locator('#record-entry').fill('37000');
          await p.locator('#record-exit').fill('36800');
          await p.locator(SUBMIT).click();
          await p.locator(`${SHEET}[open]`).waitFor({ timeout: 15000 });
          const put = fake.puts.at(-1);
          expectEq(put?.query, '?expect=pending', `${tag} PUT の検索部分`);
          expectEq(put?.body.side, 'L', `${tag} 向き`);
          expectEq(put?.body.entries?.[0]?.price, 37000, `${tag} 建てたときの原資産`);
          expectEq(put?.body.exit?.price, 36800, `${tag} 決済したときの原資産`);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。原資産の 2 欄は LC の枠・名前は詳細と同じ・最初の画面に 2 欄と LC・右の列の状態の 1 行は列の見える所・空で押すと要求なしでイン（原資産）へ・保存の本文に向き L と 2 つの価格`;
  });

  // T-A19（#459・設計書 C139）: チャートの値で原資産の価格が入った振り返り待ち。答えの画面は 2 欄が値つきで LC の上・名前の横に「約」・
  // 2 欄の下に「チャートの値（おおよそ）」と「i」。イン（原資産）を直すとその欄の「約」だけ消え、両方直しても LC の位置が動かない。
  // 直した値と残した値で保存でき、保存の後は残した側だけ「約」。詳細のカードと、答えのある取引の編集の画面も「約」。
  // --shots は answer-chart-price（開いた所）・answer-chart-price-detail・answer-chart-price-edit
  await check('T-A19', async () => {
    const seen = [];
    const rec = PENDING_NO_UNDERLYING.record;
    const chartPrices = {
      entry: { price: 37020, timeframe: '5m' },
      exit: { price: 36880, timeframe: '5m' },
    };
    const record = {
      ...rec,
      entries: [{ ...rec.entries[0], price: 37020 }],
      exit: { ...rec.exit, price: 36880 },
    };
    const priced = { ...PENDING_NO_UNDERLYING, id: 'px-cp', chartPrices, record };
    const { pendingReview: _p, ...facts } = record;
    const answered = {
      ...priced,
      id: 'cp-done',
      schemaVersion: 2,
      record: {
        ...facts,
        side: 'L',
        lc: 36400,
        lcBasis: 'chart',
        stopOrderPlaced: 'unanswered',
        lcDecidedBeforeEntry: true,
        lcMove: { kind: 'none' },
        timeframeChange: 'none',
      },
    };
    for (const [w, h] of [
      [360, 640],
      [390, 844],
      [844, 390],
      [1440, 900],
    ])
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme, {
          trades: [...REVIEW_S1, priced, answered],
        });
        fake.instruments.push(FAKE_OPT_QRV);
        const tag = `${w}×${h} ${theme}`;
        const marks = () =>
          p
            .locator('#record-entry-mark, #record-exit-mark')
            .evaluateAll((els) => els.map((e) => e.textContent));
        const lcTop = () =>
          p.evaluate(() => {
            const y = (q) => document.querySelector(q).getBoundingClientRect().top;
            return Math.round(y('#record-lc') - y('.record__lc'));
          });
        try {
          await p.goto(`${base}/trades/px-cp`);
          await p.locator('.pendingcard').waitFor({ timeout: 15000 });
          await settle(p);
          const card = await text(p, '.pendingcard');
          for (const s of ['約 37,020', '約 36,880'])
            expectEq(card.includes(s), true, `${tag} 詳細の ${s}`);
          await lookOf(p, seen)(`${tag} 詳細`, w);
          await shotOf(p)('answer-chart-price-detail', w, h, theme);

          await p.goto(`${base}/trades/cp-done/edit`);
          await p.locator('.appbar__title').waitFor({ timeout: 15000 });
          await p.getByText('約 37,020').first().waitFor({ timeout: 15000 });
          await settle(p);
          await lookOf(p, seen)(`${tag} 編集`, w);
          await shotOf(p)('answer-chart-price-edit', w, h, theme);

          await p.goto(`${base}/trades/px-cp/answer`);
          await p.locator(SUBMIT).waitFor({ timeout: 15000 });
          await settle(p);
          expectEq(await p.locator('.record__lc #record-entry').inputValue(), '37020', `${tag} 値`);
          expectEq((await marks()).join(), '約,約', `${tag} 印`);
          const note = p.locator('.record__chartnote');
          expectEq(
            ((await note.textContent()) ?? '').includes('チャートの値（おおよそ）'),
            true,
            `${tag} 2 欄の下の 1 行`,
          );
          await lookOf(p, seen)(`${tag} 答え`, w);
          await shotOf(p)('answer-chart-price', w, h, theme);
          const top = await lcTop();
          await p.locator('#record-entry').fill('37100');
          expectEq((await marks()).join(), '約', `${tag} 直した後の印`);
          await p.locator('#record-exit').fill('36900');
          expectEq((await marks()).length, 0, `${tag} 両方直した後の印`);
          expectEq(await note.isVisible(), false, `${tag} 両方直した後の 1 行`);
          expectEq(await lcTop(), top, `${tag} LC の欄の位置`);
          await p.locator('#record-exit').fill('36880');
          await p.locator('#record-lc').fill('36400');
          await seg(p, 'LC を動かしたか', 'そのまま').click();
          await seg(p, '時間足を変えたか', 'そのまま').click();
          await p.locator(SUBMIT).click();
          await p.locator(`${SHEET}[open]`).waitFor({ timeout: 15000 });
          const put = fake.puts.at(-1);
          expectEq(put?.body.entries?.[0]?.price, 37100, `${tag} 直したイン`);
          expectEq(put?.body.exit?.price, 36880, `${tag} 残した決済`);
          expectEq('chartPrices' in (put?.body ?? {}), false, `${tag} 本文に印が無い`);
          expectEq(
            (await p.locator('.answer__saved').textContent())?.includes(
              'イン 37,100 → 決済 約 36,880',
            ),
            true,
            `${tag} 保存の後の文`,
          );
          expectEq(errors.length, 0, `${tag} ページのエラー ${errors[0] ?? ''}`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。チャートの値の 2 欄に「約」と「チャートの値（おおよそ）」・直した欄だけ消える・LC の欄は動かない・詳細と編集も「約」`;
  });

  // T-A11（#386・設計書 C112・AC-8 の自動の部分・KEEP-6）: 足のデータ（5 分足 120 本）を付けた振り返り待ち（px-bars）の 1 件の画面。
  // LC の枠の前に当時の足（見出し「当時のチャート」・記号 · 出どころ・押せることの 1 行）・窓の横スクロール 0・
  // 初めの見え方にイン・決済（イン + 12 本）の両方の印の足と、エントリーの前の 3 本以上が入る（#415・C123 の AC-6）・
  // エントリーより前の足を押すと LC の欄にその安値・選んだ足の安値と LC の破線の高さが 1px 以内・› で隣の足の安値・
  // 押す前・押した後・› の後で LC の欄の位置（当時の足の section の上端から）の差が 1px 以下（AC-7）・見出しの行に記号と出どころが
  // 残る（AC-8）・広い形はマウスで足を指しても見出しの行の高さの差 1px 以下で、読み出しは図の枠の中（AC-9）・広い形は高さ 280・
  // 入れ物を右端まで動かすと最後の足が見える・足の入口へ書かない・物差しの帯は 2 つのタップの前は無く、答えると計画の帯（#415 R5）・
  // 押した後（判定の前）の横・広いの右の列の判定の枠の R は本文以下の大きさ・2 番目の文字の色・hero の段なし（#416 の AC-6・C124）。
  // 360×800・844×390・1440×900 × ダーク / ライト。
  // --shots は answer-bars（開いた所）・answer-bars-picked（押した後）・answer-bars-end（右端）
  await check('T-A11', async () => {
    const seen = [];
    const bars = PENDING_BARS_DOC.bars;
    for (const [w, h] of [
      [360, 800],
      [844, 390],
      [1440, 900],
    ])
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme, {
          trades: [...REVIEW_S1, PENDING_WITH_BARS],
          bars: { 'px-bars': PENDING_BARS_DOC },
        });
        const tag = `${w}×${h} ${theme}`;
        try {
          await p.goto(`${base}/trades/px-bars/answer`);
          await p.locator('#answer-bars-surface').waitFor({ timeout: 15000 });
          await settle(p);
          expectEq(await text(p, '#answer-bars-title'), '当時のチャート', `${tag} 見出し`);
          const head = await text(p, '#answer-bars .bars__head');
          expectEq(head, '当時のチャート', `${tag} 見出しの行（出どころは「i」だけ。#462）`);
          expectEq(
            (await text(p, '#answer-bars-status')).startsWith('長押しで十字線'),
            true,
            `${tag} 押せることの 1 行`,
          );
          // 初めの 1 枚が 5 分足だけの前からの取引（ほかの時間足のデータなし）: 列の代わりに名前（#441）
          expectEq(await text(p, '#answer-bars-frames'), '5分足', `${tag} 今の時間足`);
          const frameH = await p.evaluate(
            () =>
              document.querySelector('#answer-bars .bars__frame').getBoundingClientRect().height,
          );
          // 横の形（高さ 500 未満・幅 600 以上）は窓の高さ − 252px（時間足の行 52px を含む。#441）を
          // 120〜200px に（#415 のデザインレビュー 6）
          const wantH =
            w >= 1024 ? 280 : h < 500 && w >= 600 ? Math.min(200, Math.max(120, h - 252)) : 200;
          // 指標（#446）の分: 移動平均の名前の行 20px と 3 つの段（1 つ = 足を描く高さ wantH − 36px の 1/3・下限 54px。足を描く高さは変わらない）
          expectEq(
            Math.round(frameH),
            Math.round(wantH + 20 + 3 * Math.max(54, (wantH - 36) / 3)),
            `${tag} 図の高さ`,
          );
          // 並び: スクショの 2 枠 → 当時の足 → LC の枠（見てから選ぶ順）
          const order = await p.evaluate(() =>
            [...document.querySelectorAll('.rcharts, .record__lc, #answer-bars')]
              .filter((e) => !e.closest('dialog'))
              .map((e) =>
                e.id === 'answer-bars' ? 'bars' : e.classList.contains('rcharts') ? 'shots' : 'lc',
              ),
          );
          expectEq(order.join(','), 'shots,bars,lc', `${tag} 並び`);
          await lookOf(p, seen)(`${tag} 開いた所`, w);
          // 初めの見え方: 最初のエントリーの足が見え、その前の足 > 後ろの足
          const geo = () =>
            p.evaluate(() => {
              const el = document.getElementById('answer-bars-surface');
              const viewW = el.clientWidth - 52;
              const vis = [...el.querySelectorAll('g[data-bar]')]
                .map((g) => Number(g.getAttribute('data-bar')))
                .filter((i) => {
                  const x = (i + 0.5) * Number(el.dataset.pitch) - el.scrollLeft;
                  return x >= 0 && x <= viewW;
                });
              const entry = Number(
                el.querySelector('[data-mark="entry"]')?.getAttribute('data-index') ?? -1,
              );
              const exit = Number(
                el.querySelector('[data-mark="exit"]')?.getAttribute('data-index') ?? -1,
              );
              return {
                vis,
                entry,
                exit,
                left: el.scrollLeft,
                max: el.scrollWidth - el.clientWidth,
                viewW,
                pitch: Number(el.dataset.pitch),
              };
            });
          const g0 = await geo();
          expectEq(g0.entry, PENDING_BARS_ENTRY_INDEX, `${tag} エントリーの印の足`);
          expectEq(g0.exit, PENDING_BARS_ENTRY_INDEX + 12, `${tag} 決済の印の足`);
          expectEq(g0.vis.includes(g0.entry), true, `${tag} 最初のエントリーの足が見える`);
          // イン〜決済（左右 3 本の余白）が窓に収まる窓では、決済の印も初めから見える（#415 の AC-6。360×800 は必ず収まる）
          const fits = (g0.exit + 4 - (g0.entry - 3)) * g0.pitch <= g0.viewW;
          if (w === 360 && !fits)
            throw new Error(`${tag}: 区間が窓に収まらない（見える幅 ${g0.viewW}）`);
          if (fits) expectEq(g0.vis.includes(g0.exit), true, `${tag} 決済の足が見える`);
          const before = g0.vis.filter((i) => i < g0.entry).length;
          if (!(before >= 3)) throw new Error(`${tag}: エントリーの前に ${before} 本`);
          // LC の欄の位置（当時の足の section の上端から）と見出しの行の高さ（押す・指す前後で変わらない。#415 の AC-7・AC-9）
          const layout = () =>
            p.evaluate(() => {
              const sec = document.getElementById('answer-bars').getBoundingClientRect();
              const lc = document.getElementById('record-lc').getBoundingClientRect();
              const head = document
                .querySelector('#answer-bars .bars__head')
                .getBoundingClientRect();
              const frame = document
                .querySelector('#answer-bars .bars__frame')
                .getBoundingClientRect();
              const ro = document.querySelector('#answer-bars .bars__readout');
              const r = ro ? ro.getBoundingClientRect() : null;
              return {
                lcTop: lc.top - sec.top,
                headH: head.height,
                readout: r
                  ? {
                      inFrame:
                        r.left >= frame.left - 0.5 &&
                        r.right <= frame.right + 0.5 &&
                        r.top >= frame.top - 0.5 &&
                        r.bottom <= frame.bottom + 0.5,
                      inHead: !!ro.closest('.bars__head'),
                    }
                  : null,
              };
            });
          const l0 = await layout();
          const sameLayout = async (when) => {
            const l = await layout();
            const d = Math.abs(l.lcTop - l0.lcTop);
            if (!(d <= 1)) throw new Error(`${tag} ${when}: LC の欄が ${d}px 動く`);
            const dh = Math.abs(l.headH - l0.headH);
            if (!(dh <= 1)) throw new Error(`${tag} ${when}: 見出しの行の高さが ${dh}px 変わる`);
            const hd = await text(p, '#answer-bars .bars__head');
            expectEq(hd, head, `${tag} ${when} 見出しの行`);
            if (l.readout) {
              expectEq(l.readout.inFrame, true, `${tag} ${when} 読み出しは図の枠の中`);
              expectEq(l.readout.inHead, false, `${tag} ${when} 読み出しは見出しの行の外`);
            }
            return l;
          };
          await shotOf(p)('answer-bars', w, h, theme);
          // エントリーより前の見えている足のうち安値のいちばん低い足（端の足を除く）を押す → LC の欄にその安値
          const k = g0.vis
            .filter((i) => i > g0.vis[0] + 1 && i < g0.entry - 4)
            .reduce((a, i) => (a === undefined || bars[i].low < bars[a].low ? i : a), undefined);
          if (k === undefined) throw new Error(`${tag}: 押す足が見つからない`);
          // 長押し（マウスは指す）で十字線 → 離した（クリックした）高さの価格が LC に。足の値には吸い付かない（#492）
          const touch = w < 1024;
          const crossX = (k + 0.5) * g0.pitch - g0.left;
          // 横の低い窓では図の下の側が下の帯に隠れるので、図を画面の中ほどへ送ってから押す
          await p
            .locator('#answer-bars-surface')
            .evaluate((e) => e.scrollIntoView({ block: 'center' }));
          await settle(p);
          // 押す高さ = その足の安値の 3px 下（イン より下 = L の LC。図の高さは形で変わるので決め打ちにしない）
          const crossY = await p.evaluate((x) => {
            const top = document.getElementById('answer-bars-surface').getBoundingClientRect();
            const near = [...document.querySelectorAll('#answer-bars .bars__wick')]
              .map((e) => e.getBoundingClientRect())
              .sort((a, b) => Math.abs(a.x - top.x - x) - Math.abs(b.x - top.x - x))[0];
            return Math.round(near.bottom - top.top) + 3;
          }, crossX);
          const picked = await pickByCross(p, {
            surface: '#answer-bars-surface',
            x: crossX,
            y: crossY,
            touch,
            drag: touch ? 40 : 0,
            during: async () => {
              await sameLayout('十字線の間');
              await lookOf(p, seen)(`${tag} 十字線`, w);
              await shotOf(p)('answer-bars-cross', w, h, theme);
            },
          });
          expectEq(
            await p.locator(`#answer-bars [data-${touch ? 'hover' : 'selected'}="${k}"]`).count(),
            1,
            `${tag} 押した足の印`,
          );
          expectEq(await p.locator('#answer-bars .bars__lc').count(), 1, `${tag} LC の横線`);
          // 指の高さと LC の破線の高さがそろう
          const gap = await p.evaluate((y) => {
            const s = document.getElementById('answer-bars-surface').getBoundingClientRect();
            const lc = document.querySelector('#answer-bars .bars__lc').getBoundingClientRect();
            return Math.abs(lc.top + lc.height / 2 - s.top - y);
          }, crossY);
          if (!(gap <= 1.5)) throw new Error(`${tag}: 指の高さと LC の破線が ${gap}px ずれる`);
          await sameLayout('押した後');
          // 判定が出る前の R（#416 の AC-6・C124）: 2 つのタップの前は判定が出ないので、横・広いの右の列の判定の枠の R は
          // 本文以下の大きさ・2 番目の文字の色で、数字の段 hero を使わない（縦は判定のシートの中で見えないので測らない）
          if (w >= 600) {
            const rq = await p.evaluate(() => {
              const v = document.querySelector('.record__aside .verdict');
              if (!v) return null;
              const probe = document.createElement('span');
              probe.style.color = getComputedStyle(document.documentElement)
                .getPropertyValue('--ink-2')
                .trim();
              document.body.append(probe);
              const ink2 = getComputedStyle(probe).color;
              probe.remove();
              const body = Number.parseFloat(
                getComputedStyle(document.documentElement).getPropertyValue('--fs-sm'),
              );
              // R の段（dt「R」の行）の中の静かな数（ほかの数の静かな形と取り違えない）
              const rStat = [...v.querySelectorAll('.verdict__stats .verdict__stat')].find(
                (e) => e.querySelector('dt')?.textContent.trim() === 'R',
              );
              const r = rStat ? rStat.querySelector('.num--quiet') : null;
              return {
                hero: v.querySelectorAll('.num--hero, .numu--hero').length,
                text: r ? r.textContent : null,
                size: r ? Number.parseFloat(getComputedStyle(r).fontSize) : Number.NaN,
                color: r ? getComputedStyle(r).color : '',
                ink2,
                body,
              };
            });
            if (!rq) throw new Error(`${tag}: 右の列に判定の枠が無い`);
            expectEq(rq.hero, 0, `${tag} 判定の前の判定の枠に hero の段が無い`);
            // 期待の R = (決済 − イン) ÷ (イン − LC)（L。LC は十字線の価格）を formatR と同じ規則（0 から遠い側へ 0.1 単位）で
            const rec = PENDING_WITH_BARS.record;
            const rv = (rec.exit.price - rec.entries[0].price) / (rec.entries[0].price - picked);
            const n = Math.round(Math.abs(rv) * 10 + 1e-9);
            const wantR = `${rv > 0 ? '+' : rv < 0 ? '−' : '±'}${Math.floor(n / 10)}.${n % 10}R`;
            expectEq(rq.text, wantR, `${tag} 判定の前の R は R の段の静かな形`);
            if (!(rq.size <= rq.body))
              throw new Error(
                `${tag}: 判定の前の R が ${rq.size}px（本文 ${rq.body}px より大きい）`,
              );
            expectEq(rq.color, rq.ink2, `${tag} 判定の前の R は 2 番目の文字の色`);
          }
          await lookOf(p, seen)(`${tag} 押した後`, w);
          await shotOf(p)('answer-bars-picked', w, h, theme);
          // 残した十字線: 軽く押すと消え、LC は残る。もう一度の一巡では、動かして離した所の価格が LC に（C164）
          if (touch) {
            const lcNow = () => p.locator('#record-lc').inputValue();
            await p.locator('#answer-bars-surface').tap({ position: { x: crossX, y: crossY } });
            expectEq(await lcNow(), String(picked), `${tag} 十字線を消した後の LC`);
            await crossByTouch(p, {
              surface: '#answer-bars-surface',
              line: '#answer-bars .bars__cross--on',
              x: crossX,
              y: crossY,
              value: lcNow,
              tag,
            });
            expectEq(
              await p.locator('#answer-bars [data-selected], #answer-bars .bars__readout').count(),
              0,
              `${tag} 十字線を消した後の足の印と読み出し`,
            );
            await sameLayout('十字線を消した後');
          }
          // 物差しの帯（#415 R5 の B7）: LC を足から入れても 2 つのタップの前は判定が出ない = 帯なし
          expectEq(
            await p.locator('#answer-bars .bars__band').count(),
            0,
            `${tag} タップの前は帯なし`,
          );
          // 広い形: マウスで足を指す → 図の中の左上に読み出し（見出しの行は変わらない。#415 の AC-9 #3）
          if (w >= 1024) {
            const sb = await p.locator('#answer-bars-surface').boundingBox();
            await p.mouse.move(sb.x + 40, sb.y + 100);
            await expectPollAsync(
              async () => (await p.locator('#answer-bars .bars__readout').count()) === 1,
              `${tag} 指した足の読み出し`,
            );
            const lh = await sameLayout('指した後');
            expectEq(lh.readout !== null, true, `${tag} 指した後の読み出し`);
            await p.mouse.move(0, 0);
          }
          // 入れ物を右端まで動かす → 最後の足が見える（窓の横スクロールは 0 のまま）
          await p.evaluate(() => {
            const el = document.getElementById('answer-bars-surface');
            el.scrollLeft = el.scrollWidth;
          });
          await expectPollAsync(
            async () => (await geo()).vis.includes(bars.length - 1),
            `${tag} 右端で最後の足が見える`,
          );
          await lookOf(p, seen)(`${tag} 右端`, w);
          await shotOf(p)('answer-bars-end', w, h, theme);
          // 2 つのタップを答えると判定が出て、物差しと同じ計画の帯（決めた LC〜イン）。px-bars は勝ち = 越えた帯なし（#415 R5）。
          // 十字線の価格はインより上のことがある（L の LC の向きの誤り = 判定が出ない）ので、LC はインより下の値を打ち直す（架空の値）
          const lcBelow = String(
            Math.round((PENDING_WITH_BARS.record.entries[0].price - 0.12) * 100) / 100,
          );
          await p.locator('#record-lc').fill(lcBelow);
          await seg(p, 'LC を動かしたか', 'そのまま').click();
          await seg(p, '時間足を変えたか', 'そのまま').click();
          await expectPollAsync(
            async () => (await p.locator('#answer-bars .bars__band--plan').count()) === 1,
            `${tag} 答えた後に計画の帯`,
          );
          expectEq(
            await p.locator('#answer-bars .bars__band--plan').getAttribute('data-lo'),
            lcBelow,
            `${tag} 計画の帯の下の端 = LC`,
          );
          expectEq(
            await p.locator('#answer-bars .bars__band--over').count(),
            0,
            `${tag} 越えた帯なし`,
          );
          expectEq(fake.barsGets.includes('px-bars'), true, `${tag} 足を読んだ`);
          expectEq(fake.barsWrites.length, 0, `${tag} 足の入口へ書かない`);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。当時の足は LC の枠の前・見出しと添えと押せることの 1 行・広い形は高さ 280・初めの見え方にイン・決済の両方の印とエントリーの前の 3 本以上・押す・› ・指す前後で LC の欄と見出しの行が動かない（記号と出どころが残る・読み出しは図の中）・押した足の安値が LC の欄に（ひげと破線のずれ 1px 以内）・› で隣の足・右端で最後の足・足の入口へ書かない・帯はタップの前に無く答えると計画の帯`;
  });

  // T-A12（#393 PR-C・設計書 C116・AC-12・AC-13・KEEP-6）: 日付だけの振り返り待ち（px-day）の 1 件の画面。要約の下に「時刻（任意）」の段
  // （日付の文字・時・分の欄）、時・分を入れると ［時刻だけ先に保存］ → PUT 1 本（?expect=pending・振り返り待ちのまま・答えの欄なし・
  // エントリーは日本時間 10:15・決済は日付だけ）→「時刻を保存しました」とボタンが消える → 答えを入れて ［保存］ = 日付だけの決済のまま。
  // エントリーが 2 つ（px-day2）はエントリーごとの欄、日付だけを持たない振り返り待ち（px-1）は段が無い。
  // 360×780・844×390・1440×900 × ダーク / ライトで横 0・当たり 0・はみ出し 0。--shots は answer-dayonly・-dirty・-saved
  await check('T-A12', async () => {
    const seen = [];
    for (const [w, h] of [
      [360, 780],
      [390, 844],
      [844, 390],
      [1440, 900],
    ])
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme, {
          trades: [...REVIEW_S1, ...PENDING_TRADES, DAY_ONLY_PENDING, DAY_ONLY_PENDING_TWO],
        });
        const tag = `${w}×${h} ${theme}`;
        const look = lookOf(p, seen);
        const shot = shotOf(p);
        try {
          await p.goto(`${base}/trades/px-day/answer`);
          await p.locator(SUBMIT).waitFor({ timeout: 15000 });
          await p.locator('#answer-times').waitFor({ timeout: 15000 });
          const sec = await text(p, '#answer-times');
          for (const want of ['時刻（任意）', '2026/11/02', '2026/11/05'])
            if (!sec.includes(want)) throw new Error(`${tag} 時刻の段: ${sec}`);
          expectEq(
            await p.locator('#answer-times input[type="time"]').count(),
            2,
            `${tag} 時・分の欄`,
          );
          expectEq(await p.locator('#answer-times-save').count(), 0, `${tag} 入れる前のボタン`);
          // 段は LC の枠と 2 つのタップの後ろ（主の入力を先に。#393 のデザインレビュー 1）
          const order = await p.evaluate(() =>
            [...document.querySelectorAll('.record__lc, .record__taps, #answer-times')]
              .filter((e) => !e.closest('dialog'))
              .map((e) => (e.id === 'answer-times' ? 'times' : e.className)),
          );
          expectEq(order.join(','), 'record__lc,record__taps,times', `${tag} 並び`);
          const l1 = await text(p, '.rsum__text');
          if (!l1.includes('11/5')) throw new Error(`${tag} 要約: ${l1}`);
          // 時・分の欄の隣に日付の文字（AC-15・D11）: 行ごとに日付と欄の矩形が重ならず、どちらも窓の中
          const rows = await p.evaluate(() =>
            [...document.querySelectorAll('#answer-times .dayclock__row')].map((r) => {
              const d =
                r.querySelector('.dayclock__day [aria-hidden="true"]') ??
                r.querySelector('.dayclock__day');
              const f = r.querySelector('input[type="time"]');
              const a = d.getBoundingClientRect();
              const b = f.getBoundingClientRect();
              const inWin = (x) => x.left >= 0 && x.right <= window.innerWidth + 0.5 && x.width > 0;
              const overlap =
                a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
              return { text: d.textContent.trim(), ok: inWin(a) && inWin(b) && !overlap };
            }),
          );
          expectEq(rows.length, 2, `${tag} 日付と欄の行`);
          for (const r of rows) if (!r.ok) throw new Error(`${tag} 日付と欄: ${r.text}`);
          await look(`${tag} 開いた`, w);
          await shot('answer-dayonly', w, h, theme);
          await p.locator('#record-entry-time').fill('10:15');
          await p.locator('#answer-times-save').waitFor({ timeout: 15000 });
          await look(`${tag} 時刻を入れた`, w);
          await shot('answer-dayonly-dirty', w, h, theme);
          await p.locator('#answer-times-save').click();
          await expectPollAsync(
            // エントリーが日付だけだった取引に時刻を入れて依頼の段が出せるに替わった = 上の段を指す 1 行（#417 R4）
            async () =>
              (await text(p, '.record__timesnote')) ===
              '時刻を保存しました。上の「当時のチャート」からチャートを作れます',
            `${tag} 保存の知らせ`,
          );
          expectEq(await p.locator('#answer-times-save').count(), 0, `${tag} 保存の後のボタン`);
          const put = fake.puts.filter((x) => x.id === 'px-day');
          expectEq(put.length, 1, `${tag} 時刻だけの PUT の数`);
          expectEq(put[0].query, '?expect=pending', `${tag} 検索部分`);
          expectEq(put[0].body.pendingReview, true, `${tag} 振り返り待ちのまま`);
          for (const k of ['lc', 'lcMove', 'timeframeChange', 'brokenCondition'])
            expectEq(k in put[0].body, false, `${tag} 答えの欄 ${k}`);
          expectEq(put[0].body.entries[0].time, Date.UTC(2026, 10, 2, 1, 15), `${tag} 10:15`);
          expectEq('day' in put[0].body.entries[0], false, `${tag} エントリーの日付`);
          expectEq(put[0].body.exit.dateOnly, true, `${tag} 決済は日付だけ`);
          expectEq(put[0].body.exit.time, DAY_ONLY_EXIT_END, `${tag} 決済の時刻`);
          expectEq(path(p), '/trades/px-day/answer', `${tag} 同じ画面のまま`);
          await look(`${tag} 時刻を保存した`, w);
          await shot('answer-dayonly-saved', w, h, theme);
          // 答えを入れて保存: 決済は日付だけのまま・エントリーは保存した時刻
          await p.locator('#record-lc').fill('99');
          await p.locator('#record-broken').fill('架空の崩れの条件');
          await seg(p, 'LC を動かしたか', 'そのまま').click();
          await seg(p, '時間足を変えたか', 'そのまま').click();
          await p.locator(SUBMIT).click();
          await p.locator(`${SHEET}[open]`).waitFor({ timeout: 15000 });
          const put2 = fake.puts.filter((x) => x.id === 'px-day');
          expectEq(put2.length, 2, `${tag} PUT の数`);
          expectEq(put2[1].body.pendingReview, false, `${tag} 答えの PUT`);
          expectEq(put2[1].body.exit.dateOnly, true, `${tag} 答えの後も決済は日付だけ`);
          expectEq(
            put2[1].body.entries[0].time,
            Date.UTC(2026, 10, 2, 1, 15),
            `${tag} 答えの後の 10:15`,
          );
          // エントリーが 2 つ: エントリーごとの欄と決済の欄
          await p.goto(`${base}/trades/px-day2/answer`);
          await p.locator('#answer-times').waitFor({ timeout: 15000 });
          const ids = await p
            .locator('#answer-times input[type="time"]')
            .evaluateAll((els) => els.map((e) => e.id));
          expectEq(
            ids.join(','),
            'record-entry-time,record-entry-time-1,record-exit-time',
            `${tag} 2 つのエントリーの欄`,
          );
          await look(`${tag} エントリー 2 つ`, w);
          // KEEP-6: 日付だけを持たない振り返り待ちには段が無い
          await p.goto(`${base}/trades/px-1/answer`);
          await p.locator(SUBMIT).waitFor({ timeout: 15000 });
          await settle(p);
          expectEq(
            await p.locator('#answer-times, #answer-times-save').count(),
            0,
            `${tag} KEEP-6`,
          );
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。時刻の段（日付・時・分の欄）・［時刻だけ先に保存］ の PUT 1 本（振り返り待ちのまま・答えの欄なし・10:15 = 01:15Z・決済は日付だけ）・知らせとボタンが消える・答えの後も日付だけの決済・2 つのエントリーの欄・KEEP-6`;
  });

  // T-A14（#431・C128）: ［チャートを作る］ の待ちの見せ方（作成中・4 秒超え・できた・一時の失敗・アプリでは作れない。中身は bars-making.mjs）
  await check('T-A14', () =>
    barsMakingStep(kit, {
      prefix: 'answer',
      trade: PX_BARS_READY,
      withBars: PENDING_WITH_BARS,
      url: (id) => `/trades/${id}/answer`,
      below: '.record__lc',
    }),
  );

  // T-A15（#439・C130 の AC-6）: 取得元のある環境で、まだチャートの無い振り返り待ちの答えの画面を開く → 押さなくても作っている形から
  // 始まり（要求は 1 本）、できたらチャートに替わる。LC の欄は動かず、打ちかけも消えない。取り消した取引は開いても作らない
  await check('T-A15', async () => {
    const SEC = '#answer-bars-request';
    const { bars: summary, ...plain } = PENDING_WITH_BARS;
    let n = 0;
    for (const [w, h] of [
      [360, 780],
      [1440, 900],
    ])
      for (const theme of THEMES) {
        const c = await browser.newContext({
          viewport: { width: w, height: h },
          storageState: signedIn,
        });
        await setupContext(c, theme);
        const fake = await installFakeApi(c, { trades: [plain] });
        fake.chartSources = true;
        let release = () => {};
        fake.chartMake[plain.id] = {
          wait: new Promise((ok) => {
            release = ok;
          }),
          bars: summary,
          doc: { ...PENDING_BARS_DOC, symbol: 'xyz:JP225', source: 'Hyperliquid' },
        };
        const p = await c.newPage();
        const errors = [];
        p.on('pageerror', (e) => errors.push(e.message));
        const tag = `${w} ${theme}`;
        const lcTop = () =>
          p.evaluate(() =>
            Math.round(document.querySelector('.record__lc').getBoundingClientRect().top),
          );
        const open = () => p.goto(`${base}/trades/${plain.id}/answer`);
        try {
          await open();
          await p.locator(`${SEC}[aria-busy="true"]`).waitFor({ timeout: 15000 });
          await settle(p);
          await p.locator('#record-lc').fill('99.5');
          const top = await lcTop();
          if (opts.shots) {
            await p.screenshot({
              path: join(opts.shots, `${w}x${h}-${theme}-answer-auto-making.png`),
            });
          }
          release();
          await p.locator('#answer-bars .bars__arrived').waitFor({ timeout: 10000 });
          await settle(p);
          expectEq(await lcTop(), top, `${tag} LC の欄の位置`);
          expectEq(await p.locator('#record-lc').inputValue(), '99.5', `${tag} 打ちかけの LC`);
          expectEq(
            JSON.stringify(fake.barsRequests),
            JSON.stringify([{ method: 'PUT', id: plain.id, auto: true }]),
            `${tag} 要求は 1 本`,
          );
          // 取り消した取引: 開いても作らず、押せる形のまま
          fake.trades[fake.trades.findIndex((t) => t.id === plain.id)] = plain;
          fake.autoOff.add(plain.id);
          await open();
          await p.locator(`${SEC}-action`).waitFor({ timeout: 15000 });
          await settle(p);
          expectEq(fake.barsRequests.length, 1, `${tag} 取り消した取引は作らない`);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
          n++;
        } finally {
          await c.close();
        }
      }
    return `${n} とおりで、開いただけで 1 本だけ送ってチャートに替わる・LC の欄が動かない・取り消した取引は作らない`;
  });

  // T-A16（#441・C131）: 当時のチャートの時間足の切り替えと時間の範囲（本物の 2 本指まで。中身は bars-frames.mjs）
  await check('T-A16', () =>
    barsFramesStep(kit, {
      prefix: 'answer',
      trade: PENDING_WITH_BARS,
      url: (id) => `/trades/${id}/answer`,
      below: '.record__lc',
      pick: true,
    }),
  );

  // T-A17（#447・C135）: 当時のチャートの全画面（中身は bars-full.mjs）
  await check('T-A17', () =>
    barsFullStep(kit, {
      prefix: 'answer',
      trade: PENDING_WITH_BARS,
      url: (id) => `/trades/${id}/answer`,
      pick: true,
    }),
  );

  // T-A18（#446・C136）: 全画面から開く「指標の設定」で Enter を押しても取引を保存しない（中身は bars-indicators.mjs）
  await check('T-A18', () =>
    barsTuneStep(kit, {
      prefix: 'answer',
      trade: PENDING_WITH_BARS,
      url: (id) => `/trades/${id}/answer`,
    }),
  );

  // A443（#443・C137）: 先物・オプションの取引を日経225 の値で描いたチャート（中身は bars-index.mjs）
  await check('A443', () =>
    barsIndexStep(kit, {
      prefix: 'answer',
      trade: PENDING_WITH_BARS,
      url: (id) => `/trades/${id}/answer`,
    }),
  );

  // T-A13（#404・設計書 C121・AC-5 の E3・E4・AC-6。#417 の C125・AC-1・AC-3〜AC-6）: 足の要約の無い振り返り待ちの答えの画面の
  // 足の依頼の段。置き場はチャートの 2 枠の後ろ・LC の枠の前（当時の足と同じ所）。日付だけ（px-day）: 文「エントリーの時刻を入れると
  // チャートを作れます」と ［時刻を入れる］ → 押すと同じ画面の時・分の欄へフォーカス（要求 0・URL 同じ）→ 決済 15:00 だけを
  // ［時刻だけ先に保存］ →「時刻を保存しました」・出せないのまま → エントリー 10:15 を保存 → 上の段を指す 1 行と ［チャートを作る］
  // → 押すと PUT 1 本 → アプリでは作れない。時刻あり（px-req）: ［チャートを作る］。アプリでは作れない（px-reqd）・付けられなかった（px-reqf）: 理由と
  // 次にすること。どの状態も見出しの行が 1 行（操作の上端 < 題の下端）。360×780 では LC の欄の下端 ≤ 下の帯の上端（px-req・
  // px-day。作れない・付けられなかったは値を記録するだけ）。要約あり（px-bars）: 依頼の段 0。360×780・844×390・1440×900 ×
  // ダーク / ライトで横 0・当たり 0・はみ出し 0。--shots は answer-bars-request-notime / -ready / -cannot / -failed
  await check('T-A13', async () => {
    const seen = [];
    const lcRoom = [];
    const SEC = '#answer-bars-request';
    const ACT = '#answer-bars-request-action';
    const LINE = '#answer-bars-request-line';
    const NOTE = '#answer-times .record__timesnote';
    const SHOT = '#answer-bars-request-shot';
    const CANNOT_LINE = 'チャートの作成は、利用できません相場データの取得元がありません';
    for (const [w, h] of [
      [360, 780],
      [844, 390],
      [1440, 900],
    ])
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme, {
          trades: [
            ...REVIEW_S1,
            ...PENDING_TRADES,
            DAY_ONLY_PENDING,
            PX_BARS_READY,
            PX_BARS_REQUESTED,
            PX_BARS_FAILED,
            PENDING_WITH_BARS,
          ],
          bars: { 'px-bars': PENDING_BARS_DOC },
        });
        const tag = `${w}×${h} ${theme}`;
        const look = lookOf(p, seen);
        const shot = async (slug) => {
          if (!opts.shots) return;
          await settle(p);
          await p.locator(SEC).scrollIntoViewIfNeeded();
          await p.screenshot({ path: join(opts.shots, `${w}x${h}-${theme}-${slug}.png`) });
        };
        const orderOf = () =>
          p.evaluate(() =>
            [
              ...document.querySelectorAll(
                '.rcharts, .record__lc, .record__taps, #answer-times, #answer-bars-request',
              ),
            ]
              .filter((e) => !e.closest('dialog'))
              .map((e) =>
                e.id === 'answer-times'
                  ? 'times'
                  : e.id === 'answer-bars-request'
                    ? 'request'
                    : e.classList.contains('rcharts')
                      ? 'charts'
                      : e.classList.contains('record__lc')
                        ? 'lc'
                        : 'taps',
              ),
          );
        // AC-3: 見出しの行が 1 行（右端の操作の上端が題の下端より上）
        const headOneLine = async (what, sel = ACT) => {
          const g = await p.evaluate((q) => {
            const t = document.querySelector('#answer-bars-request-title')?.getBoundingClientRect();
            const a = document.querySelector(q)?.getBoundingClientRect();
            return t && a ? { top: Math.round(a.top), bottom: Math.round(t.bottom) } : null;
          }, sel);
          if (g === null) throw new Error(`${what}: 題か操作が無い`);
          if (!(g.top < g.bottom))
            throw new Error(
              `${what}: 見出しの行が折れた（操作の上端 ${g.top} ≥ 題の下端 ${g.bottom}）`,
            );
        };
        // AC-4: LC の欄の下端と下の帯の上端（360×780 だけ。2 列の形は下の帯が右の列）
        const lcGap = () =>
          p.evaluate(() => {
            const lc = document.querySelector('#record-lc')?.getBoundingClientRect();
            const bar = document
              .querySelector('form.record--answer > .record__submit--bar')
              ?.getBoundingClientRect();
            return lc && bar ? Math.round(bar.top - lc.bottom) : null;
          });
        const lcOnFirst = async (what, strict) => {
          if (w !== 360) return;
          await settle(p);
          const g = await lcGap();
          lcRoom.push(`${what} ${g}px`);
          if (strict && (g === null || g < 0))
            throw new Error(`${what}: LC の欄が下の帯の裏（${g}px）`);
        };
        try {
          // 日付だけ: 出せない → ［時刻を入れる］ → 決済だけ保存 → エントリーを保存 → 出せる → 作れない
          await p.goto(`${base}/trades/px-day/answer`);
          await p.locator(SEC).waitFor({ timeout: 15000 });
          expectEq(await text(p, LINE), '時刻を入れるとチャートを作れます', `${tag} 出せないの文`);
          expectEq(await text(p, ACT), '時刻を入れる', `${tag} 出せないの操作`);
          expectEq(
            await p.locator(`${SEC} button:not(.info)`).count(),
            1,
            `${tag} 出せないのボタン`,
          );
          expectEq(
            (await orderOf()).join(','),
            'charts,request,lc,taps,times',
            `${tag} 日付だけの並び`,
          );
          await headOneLine(`${tag} 出せない`);
          await lcOnFirst(`${tag} 出せない`, true);
          await look(`${tag} 出せない`, w);
          await shot('answer-bars-request-notime');
          // AC-5 の 3-1: 同じ画面の時・分の欄へ（要求 0 本・URL 同じ）
          const urlBefore = new URL(p.url()).pathname;
          const apiCalls = [];
          const onReq = (r) => {
            if (new URL(r.url()).pathname.startsWith('/api/')) apiCalls.push(r.url());
          };
          p.on('request', onReq);
          await p.locator(ACT).click();
          await expectPollAsync(
            async () =>
              (await p.evaluate(() => document.activeElement?.id ?? '')) === 'record-entry-time',
            `${tag} ［時刻を入れる］ の後のフォーカス`,
          );
          await settle(p);
          p.off('request', onReq);
          expectEq(apiCalls.length, 0, `${tag} ［時刻を入れる］ の要求`);
          expectEq(new URL(p.url()).pathname, urlBefore, `${tag} ［時刻を入れる］ の URL`);
          const inView = await p.evaluate(() => {
            const r = document.getElementById('record-entry-time')?.getBoundingClientRect();
            return r ? r.top >= 0 && r.bottom <= window.innerHeight : false;
          });
          if (!inView) throw new Error(`${tag} 時・分の欄が見える所に無い`);
          // AC-6 の 4-2: 決済 15:00 だけ → 「時刻を保存しました」・出せないのまま
          await p.locator('#answer-times #record-exit-time').fill('15:00');
          await p.locator('#answer-times-save').click();
          await expectPollAsync(
            async () => (await text(p, NOTE)) === '時刻を保存しました',
            `${tag} 決済だけ保存した後の 1 行`,
          );
          expectEq(await text(p, ACT), '時刻を入れる', `${tag} 決済だけ保存した後の操作`);
          // AC-6 の 4-1: エントリー 10:15 → 保存する前は「時刻を保存すると」・操作なし（#417 のデザインレビュー 1）→ 保存すると
          // 上の段を指す 1 行・［チャートを作る］
          await p.locator('#record-entry-time').fill('10:15');
          await expectPollAsync(
            async () => (await text(p, LINE)) === '時刻を保存するとチャートを作れます',
            `${tag} 保存する前の文`,
          );
          expectEq(await p.locator(ACT).count(), 0, `${tag} 保存する前の操作`);
          await look(`${tag} 保存する前`, w);
          await shot('answer-bars-request-unsaved');
          await p.locator('#answer-times-save').click();
          await expectPollAsync(
            async () => (await text(p, ACT)) === 'チャートを作る',
            `${tag} 時刻を保存した後のボタン`,
          );
          expectEq(
            await text(p, NOTE),
            '時刻を保存しました。上の「当時のチャート」からチャートを作れます',
            `${tag} エントリーを保存した後の 1 行`,
          );
          await p.locator(ACT).click();
          await expectPollAsync(
            async () => (await text(p, LINE)) === CANNOT_LINE,
            `${tag} 作れない`,
          );
          expectEq(
            fake.barsRequests.filter((r) => r.method === 'PUT' && r.id === 'px-day').length,
            1,
            `${tag} 依頼の PUT`,
          );
          expectEq(fake.puts.filter((x) => x.id === 'px-day').length, 2, `${tag} 取引の PUT`);
          await look(`${tag} 作れない`, w);
          // 時刻あり: 出せる・2 枠の後ろ・LC の枠の前
          await p.goto(`${base}/trades/px-req/answer`);
          await p.locator(SEC).waitFor({ timeout: 15000 });
          expectEq(await text(p, ACT), 'チャートを作る', `${tag} 出せるのボタン`);
          expectEq(await text(p, LINE), '', `${tag} 出せるの状態の行`);
          expectEq((await orderOf()).join(','), 'charts,request,lc,taps', `${tag} 並び`);
          await headOneLine(`${tag} 出せる`);
          await lcOnFirst(`${tag} 出せる`, true);
          await look(`${tag} 出せる`, w);
          await shot('answer-bars-request-ready');
          // アプリでは作れない: 言い切る文と理由・［スクショを入れる］。札・もう一度作るは無い（#441）
          await p.goto(`${base}/trades/px-reqd/answer`);
          await p.locator(SEC).waitFor({ timeout: 15000 });
          expectEq(await text(p, LINE), CANNOT_LINE, `${tag} 作れない取引の行`);
          expectEq(await text(p, SHOT), 'スクショを入れる', `${tag} 作れない取引の操作`);
          expectEq(await p.locator(ACT).count(), 0, `${tag} もう一度作るは無い`);
          expectEq(await p.locator(`${SEC} .badge--pending`).count(), 0, `${tag} 札は無い`);
          await headOneLine(`${tag} 作れない`, SHOT);
          await lcOnFirst(`${tag} 作れない`, false);
          await look(`${tag} 作れない取引`, w);
          await shot('answer-bars-request-cannot');
          // 付けられなかった: 理由と次にすること
          await p.goto(`${base}/trades/px-reqf/answer`);
          await p.locator(SEC).waitFor({ timeout: 15000 });
          expectEq(await text(p, ACT), 'もう一度作る', `${tag} 付けられなかったの操作`);
          expectEq(
            await text(p, `${LINE} .bars__reqreason`),
            'チャートの価格がイン・決済と合いませんでした',
            `${tag} 理由`,
          );
          expectEq(
            await text(p, `${LINE} .bars__reqnext`),
            'イン・決済を確認してから、もう一度作れます',
            `${tag} 次にすること`,
          );
          // 答えの画面は価格の食い違いの直す道を置かない（時刻だけ同じ画面の欄へ。#417 のデザインレビュー 2）
          expectEq(await p.locator('#answer-bars-request-fix').count(), 0, `${tag} 直す道`);
          await headOneLine(`${tag} 付けられなかった`);
          await lcOnFirst(`${tag} 付けられなかった`, false);
          await look(`${tag} 付けられなかった`, w);
          await shot('answer-bars-request-failed');
          // 要約あり: 当時の足のまま・依頼の段なし
          await p.goto(`${base}/trades/px-bars/answer`);
          await p.locator('#answer-bars').waitFor({ timeout: 15000 });
          expectEq(await p.locator(SEC).count(), 0, `${tag} 要約ありに依頼の段`);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0・見出しの行は 1 行。並びは 2 枠 → 依頼の段 → LC。［時刻を入れる］ は時・分の欄へ（要求 0）・決済だけ / エントリーの保存の 1 行・PUT 1 本で「アプリでは作れません」・要約ありは段なし。360 の LC の欄と下の帯の間: ${lcRoom.join(' / ')}`;
  });
}
