import { join } from 'node:path';
import { measure, opts, settle, setupContext, TAP, THEMES, waitReady } from '../base.mjs';
import { ACCOUNTS_3_LONG, FAKE_OPT_QRV, installFakeApi, setAccounts } from '../fixtures.mjs';

/**
 * 画面の検査の単位「約定の履歴から取り込む」（#364・設計書 7.5・9.2・C107）: 記録する画面の 1 段目の ［約定の履歴から取り込む］ →
 * /record/import の選ぶ画面 → 読み取り中（下のシート）→ 確かめ（取り込む 25 件・取り込まない理由 5 種類・タイムゾーンの選択・
 * 口座 3 つ）→ 0 件で押せない → 一部の保存の失敗と ［もう一度］ → 保存の後。幅 360 / 390・横 844×390・広い 1440×900 × ダーク /
 * ライトで横スクロール 0・当たり 44px 未満 0・はみ出し 0・主のボタンが窓の中・ページのエラー 0。--shots は撮る（import-*）。
 * オプションのポジション（#377・C109。IM5）: 先物とオプションの混ざった 2 枚 → ポジションの行「足 N」・足のシート・
 * ［分ける］ / ［元に戻す］ / ［次のポジションをこのポジションに入れる］ → ［取り込む］ 1 回で確認の件数を保存。
 * 読み取りは偽の API（fixtures.mjs の fillReads）。値はすべて架空
 */
export const id = 'import';
export const title = '約定の履歴から取り込む';

const SUBMIT = '#import-submit';
const SIZES = [
  [360, 780],
  [390, 844],
  [844, 390],
  [1440, 900],
];
const HOUR = 3600000;
/** 2026-12-01 の日本時間 h 時（+ m 分）の書かれた時刻と epoch */
const at = (h, m = 0, zone = 'JST') => {
  const d = Math.floor(h / 24) + 1;
  const hh = h % 24;
  const written = `2026-12-${String(d).padStart(2, '0')}T${String(hh).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  const epochMs = Date.UTC(2026, 11, d, hh, m) - 9 * HOUR;
  return { written, timeZone: zone, jst: null, epochMs: zone === 'unknown' ? null : epochMs };
};
const row = (action, side, h, price, qty, over = {}) => ({
  symbol: 'US30',
  action,
  side,
  time: at(h, over.m ?? 0, over.zone ?? 'JST'),
  price,
  quantity: qty,
  fees: [],
  feesTotal: null,
  pnl: over.pnl ?? null,
  pnlCurrency: 'JPY',
  orderType: over.orderType ?? 'market',
  form: over.form ?? 'fill',
  ...(over.symbol ? { symbol: over.symbol } : {}),
});
/** オプションの約定の行（#377。原資産 架空指数QRV・限月 2027-01・指値。side は建玉の向き） */
const optRow = (action, side, h, price, qty, strike, pc = 'put', over = {}) => ({
  ...row(action, side, h, price, qty, {
    ...over,
    form: 'option',
    orderType: 'limit',
    symbol: `架空指数QRV 01月 ${pc === 'put' ? 'P' : 'C'}${strike}`,
  }),
  orderType: 'limit',
  fees: [250],
  feesTotal: 250,
  option: {
    underlying: '架空指数QRV',
    expiry: '2027-01',
    expiryYearInferred: false,
    putCall: pc,
    strike,
  },
});
/** 2 枚: 1 枚目 = 先物 2 件とポジション（足 3 本: P36000 売り・P35000 買い・C38000 売りの調整）、2 枚目 = 後のポジション（足 2 本） */
const READS_OPT = () => [
  fills([
    ...pairs(2, 0),
    optRow('open', 'S', 10, 120, 2, 36000),
    optRow('open', 'L', 10, 60, 2, 35000),
    optRow('open', 'S', 34, 80, 1, 38000, 'call'),
    optRow('close', 'S', 82, 50, 2, 36000, 'put', { pnl: 140000 }),
    optRow('close', 'L', 82, 20, 2, 35000, 'put', { pnl: -80000 }),
    optRow('close', 'S', 82, 30, 1, 38000, 'call', { pnl: 50000 }),
  ]),
  fills([
    optRow('open', 'S', 106, 90, 1, 35500),
    optRow('open', 'L', 106, 40, 1, 34500),
    optRow('close', 'S', 130, 30, 1, 35500, 'put', { pnl: 60000 }),
    optRow('close', 'L', 130, 10, 1, 34500, 'put', { pnl: -30000 }),
  ]),
];

/** 取引 n 件分の行（新規買 → 決済売。1 件ごとに 2 時間ずらす。start = 最初の時） */
const pairs = (n, start) =>
  Array.from({ length: n }, (_, i) => {
    const h = start + i * 2;
    const exit = 100 + ((i % 5) - 2) * 0.5;
    return [
      row('open', 'L', h, 100, 2),
      row('close', 'L', h + 1, exit, 2, {
        pnl: (exit - 100) * 2,
        orderType: i % 3 === 0 ? 'stop' : 'market',
      }),
    ];
  }).flat();
const fills = (rows, truncated = false) => ({
  status: 200,
  body: { kind: 'fills', truncated, rows },
});
/** 25 件（うち 1 件はタイムゾーンの書かれていない行）+ 取り込まない理由 5 種類（保有中・新規の約定が見つからない決済・オプションの限月などが読めない行・決済明細の形・一覧に無い銘柄）+ 時間帯の無い行 */
const READS_25 = () => [
  fills(pairs(13, 0)),
  fills(pairs(11, 26)),
  fills([
    row('open', 'L', 60, 100, 1, { form: 'option' }),
    row('close', 'L', 61, 101, 1, { form: 'roundTrip' }),
    row('open', 'L', 62, 50, 1, { symbol: '架空先物Z' }),
    row('close', 'L', 63, 51, 1, { symbol: '架空先物Z' }),
    row('open', 'L', 64, 100, 1, { zone: 'unknown' }),
    row('close', 'L', 65, 102, 1, { zone: 'unknown' }),
    row('close', 'L', 66, 103, 5),
    row('open', 'L', 67, 99, 1),
  ]),
];

/** 手順（IM1〜IM4） */
export async function flows(kit) {
  const { browser, base, signedIn, check, expectEq, synthetic } = kit;

  const context = async (w, h, theme, fakeOpts = {}) => {
    const c = await browser.newContext({
      viewport: { width: w, height: h },
      storageState: signedIn,
      hasTouch: w < 1024,
    });
    await setupContext(c, theme);
    const fake = await installFakeApi(c, { trades: [], ...fakeOpts });
    const p = await c.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    return { c, p, fake, errors };
  };
  const look = async (p, what, w, seen) => {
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
  const shot = async (p, slug, w, h, theme) => {
    if (!opts.shots) return;
    await settle(p);
    await p.screenshot({
      path: join(opts.shots, `${w}x${h}-${theme}-${slug}.png`),
      fullPage: w < 1024 && w < h,
    });
  };
  /** 主のボタンが窓の中（下の帯に貼り付く。広い・横も） */
  const buttonInWindow = async (p, tag) => {
    const g = await p.evaluate((sel) => {
      const b = document.querySelector(sel)?.getBoundingClientRect();
      return b ? { top: b.top, bottom: b.bottom, vh: window.innerHeight } : null;
    }, SUBMIT);
    if (!g) throw new Error(`${tag}: 主のボタンが無い`);
    if (g.bottom > g.vh + 0.5 || g.top < 0)
      throw new Error(`${tag}: 主のボタンが窓の外（${Math.round(g.bottom)}/${g.vh}）`);
  };
  const pickFiles = (p, n) =>
    p.locator('#import-file').setInputFiles(
      Array.from({ length: n }, (_, i) => ({
        name: `fills-${i + 1}.png`,
        mimeType: 'image/png',
        buffer: synthetic,
      })),
    );

  // IM1: 記録する画面の 1 段目の入口 → /record/import（選ぶ画面）。✕ で記録する画面へ戻る
  await check('IM1', async () => {
    const { c, p, errors } = await context(390, 844, 'dark');
    try {
      await p.goto(`${base}/record`);
      await p.locator('#record-import-entry').waitFor({ timeout: 15000 });
      await p.locator('#record-import-entry').click();
      await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
      expectEq(new URL(p.url()).pathname, '/record/import', '入口の後のパス');
      await p.locator('.appbar__close').click();
      await p.waitForURL((u) => u.pathname === '/record', { timeout: 10000 });
      expectEq(errors.length, 0, 'ページのエラー');
      return '1 段目の ［約定の履歴から］ → 選ぶ画面 → ✕ で記録する画面';
    } finally {
      await c.close();
    }
  });

  // IM2（AC-16）: 選ぶ画面・読み取り中・確かめ（25 件・理由 5 種類・タイムゾーン・口座 3 つ）を 4 つの窓 × ダーク / ライトで測って撮る
  await check('IM2', async () => {
    const seen = [];
    for (const [w, h] of SIZES)
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme);
        const tag = `${w} ${theme}`;
        try {
          setAccounts(fake, ACCOUNTS_3_LONG);
          await p.goto(`${base}/record/import`);
          await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
          await waitReady(p, '約定の履歴から取り込む');
          await look(p, `${tag} 選ぶ`, w, seen);
          await shot(p, 'import-pick', w, h, theme);
          // 読み取り中（1 枚目の応答を待たせる）
          fake.fillReads.push(...READS_25().map((r, i) => (i === 0 ? { ...r, holdMs: 1500 } : r)));
          await pickFiles(p, 3);
          await p.locator('dialog#import-batch-sheet[open]').waitFor({ timeout: 10000 });
          await look(p, `${tag} 読み取り中`, w, seen);
          await shot(p, 'import-reading', w, h, theme);
          await p.locator(SUBMIT).waitFor({ timeout: 20000 });
          expectEq(fake.fillReadCount, 3, `${tag} 読み取りの要求`);
          const label = ((await p.locator(SUBMIT).textContent()) ?? '').trim();
          expectEq(label, '取り込む（25 件）', `${tag} 主のボタン`);
          expectEq(await p.locator('#import-tz').count(), 1, `${tag} タイムゾーンの選択`);
          expectEq(await p.locator('.fimport .accountfield').count(), 1, `${tag} 口座の欄`);
          await look(p, `${tag} 確かめ 25 件`, w, seen);
          await buttonInWindow(p, tag);
          // 最初の画面に取り込む取引の 1 行目が下の帯より上に見える（横 844×390 も。デザインレビュー 3）
          const first = await p.evaluate(() => {
            const r = document.querySelector('.fimport__row')?.getBoundingClientRect();
            const bar = document
              .querySelector('.fimport .record__submit--bar')
              ?.getBoundingClientRect();
            return r && bar
              ? { bottom: r.bottom, barTop: Math.min(bar.top, window.innerHeight) }
              : null;
          });
          await shot(p, 'import-confirm-25', w, h, theme);
          if (!first || first.bottom > first.barTop + 0.5)
            throw new Error(`${tag}: 最初の画面に取引の行が見えない（${JSON.stringify(first)}）`);
          // 取り込まないもの: 要約のカードの行から下のシート（理由 5 種類 + 読めなかった画像の行）
          const skip = ((await p.locator('#import-skip').textContent()) ?? '').trim();
          if (!/^取り込まない \d+ 件$/.test(skip)) throw new Error(`${tag}: 要約の行「${skip}」`);
          await p.locator('#import-skip').click();
          await p.locator('dialog#import-skip-sheet[open]').waitFor({ timeout: 10000 });
          expectEq(
            await p.locator('dialog#import-skip-sheet .fimport__reason').count(),
            5,
            `${tag} 理由の行`,
          );
          await look(p, `${tag} 取り込まないもの`, w, seen);
          await shot(p, 'import-skip', w, h, theme);
          await p.keyboard.press('Escape');
          await p
            .locator('dialog#import-skip-sheet[open]')
            .waitFor({ state: 'detached', timeout: 10000 });
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（選ぶ・読み取り中・25 件・最初の画面に 1 行目・取り込まないもののシートの理由 5 種類・タイムゾーン・口座 3 つ）`;
  });

  // IM3: 取り込む取引が 0 件（保有中だけ）→ 押せない理由の 1 行
  await check('IM3', async () => {
    const seen = [];
    for (const [w, h] of SIZES)
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme);
        const tag = `${w} ${theme}`;
        try {
          await p.goto(`${base}/record/import`);
          await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
          fake.fillReads.push(fills([row('open', 'L', 9, 100, 1)]));
          await pickFiles(p, 1);
          await p.locator('.fimport__done').waitFor({ timeout: 20000 });
          await p.getByText('取り込める取引はありません').first().waitFor();
          const again = ((await p.locator(SUBMIT).textContent()) ?? '').trim();
          expectEq(again, '別のスクショを選ぶ', `${tag} 0 件の主のボタン`);
          await buttonInWindow(p, tag);
          await look(p, `${tag} 0 件`, w, seen);
          await shot(p, 'import-confirm-0', w, h, theme);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（0 件の空の状態・［別のスクショを選ぶ］）`;
  });

  // IM4（AC-11・AC-14）: 3 件のうち 2 件目の保存が失敗 → 「1 件を保存できませんでした」・［もう一度］ → 3 件・［答えを入れる］ で 1 件の画面
  await check('IM4', async () => {
    const seen = [];
    for (const [w, h] of SIZES)
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme);
        const tag = `${w} ${theme}`;
        try {
          fake.tradePostFail = (n) => (n === 2 ? 503 : null);
          await p.goto(`${base}/record/import`);
          await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
          fake.fillReads.push(fills(pairs(3, 9)));
          await pickFiles(p, 1);
          await p.locator(SUBMIT).waitFor({ timeout: 20000 });
          await p.locator(SUBMIT).click();
          await p.locator('.fimport__done').waitFor({ timeout: 20000 });
          await p.getByText('1 件を保存できませんでした').first().waitFor();
          await look(p, `${tag} 一部の失敗`, w, seen);
          await shot(p, 'import-saved-failed', w, h, theme);
          await p.getByRole('button', { name: 'もう一度' }).click();
          await p.getByText('3 件を振り返り待ちで保存しました').first().waitFor({ timeout: 20000 });
          expectEq(
            fake.trades.filter((t) => t.record.pendingReview === true).length,
            3,
            `${tag} 保存した数`,
          );
          await look(p, `${tag} 保存の後`, w, seen);
          await shot(p, 'import-saved', w, h, theme);
          await p.locator(SUBMIT).click();
          await p.waitForURL((u) => /^\/trades\/[^/]+\/answer$/.test(u.pathname), {
            timeout: 15000,
          });
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（一部の失敗・［もう一度］・保存の後 → 1 件の画面）`;
  });

  // IM5（#377 の AC-14・AC-15）: 先物とオプションの混ざった 2 枚 → 取引 2 件 + ポジション 2 件。ポジションの行・足のシート・
  // 分ける・入れる を測って撮り、［取り込む］ 1 回で確認の件数を振り返り待ちで保存（ポジションの本文は向き・原資産の価格なし）
  await check('IM5', async () => {
    const seen = [];
    for (const [w, h] of SIZES)
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme);
        const tag = `${w} ${theme}`;
        try {
          fake.instruments.push(FAKE_OPT_QRV);
          await p.goto(`${base}/record/import`);
          await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
          fake.fillReads.push(...READS_OPT());
          await pickFiles(p, 2);
          await p.locator(SUBMIT).waitFor({ timeout: 20000 });
          expectEq(
            ((await p.locator(SUBMIT).textContent()) ?? '').trim(),
            '取り込む（4 件）',
            `${tag} 主のボタン`,
          );
          expectEq(await p.locator('.fimport__legs').count(), 2, `${tag} 足のボタン`);
          expectEq(await p.locator('#import-skip').count(), 0, `${tag} 取り込まないものなし`);
          const heads = await p.locator('.fimport__name').allTextContents();
          if (!heads.includes(FAKE_OPT_QRV.name))
            throw new Error(`${tag}: ポジションの行の名前（${heads.join(' / ')}）`);
          await look(p, `${tag} ポジションの行`, w, seen);
          await buttonInWindow(p, tag);
          await shot(p, 'import-positions', w, h, theme);
          // 足のシート（足 3 本）→ 3 本目を別のポジションにする → 帯の ［このポジションに入れる］
          await p.locator('.fimport__legs').first().click();
          const sheet = p.locator('dialog#import-legs-sheet[open]');
          await sheet.waitFor({ timeout: 10000 });
          expectEq(await sheet.locator('.fimport__leg').count(), 3, `${tag} 足の行`);
          await look(p, `${tag} 足のシート`, w, seen);
          await shot(p, 'import-legs', w, h, theme);
          // 先頭の足には ［分ける］ を出さない
          expectEq(
            await sheet.getByRole('button', { name: /別のポジションに分ける/ }).count(),
            2,
            `${tag} ［分ける］ の数`,
          );
          const splitC = sheet.getByRole('button', { name: /C 38,000 .*別のポジションに分ける/ });
          await splitC.click();
          await sheet.locator('.fimport__legactions').waitFor({ timeout: 10000 });
          expectEq(await sheet.locator('.fimport__leg').count(), 2, `${tag} 分けた後の足の行`);
          // 押した足だけを分け、知らせの 1 行と ［元に戻す］。押したボタンが消えてもフォーカスは見出しへ（コードレビュー 1）
          expectEq(
            ((await sheet.locator('[role="status"]').textContent()) ?? '').trim(),
            '足 1 本を別のポジションにしました',
            `${tag} 分けた後の知らせ`,
          );
          const focusedTitle = () =>
            p.waitForFunction(
              () => document.activeElement?.id === 'import-legs-sheet-title',
              null,
              { timeout: 5000 },
            );
          await focusedTitle();
          expectEq(
            ((await p.locator(SUBMIT).textContent()) ?? '').trim(),
            '取り込む（5 件）',
            `${tag} 分けた後の主のボタン`,
          );
          await look(p, `${tag} 分けた後の足のシート`, w, seen);
          await shot(p, 'import-legs-split', w, h, theme);
          // ［元に戻す］ → 足 3 本に戻り、フォーカスは見出し。もう一度分けてから入れる
          await sheet.getByRole('button', { name: '元に戻す' }).click();
          await p.waitForFunction(
            () =>
              document.querySelectorAll('dialog#import-legs-sheet[open] .fimport__leg').length ===
              3,
            null,
            { timeout: 10000 },
          );
          await focusedTitle();
          expectEq(
            ((await p.locator(SUBMIT).textContent()) ?? '').trim(),
            '取り込む（4 件）',
            `${tag} 元に戻した後の主のボタン`,
          );
          await splitC.click();
          await sheet.locator('.fimport__legactions').waitFor({ timeout: 10000 });
          await sheet
            .getByRole('button', { name: /次のポジションをこのポジションに入れる/ })
            .click();
          await p.waitForFunction(
            () =>
              document.querySelectorAll('dialog#import-legs-sheet[open] .fimport__leg').length ===
              3,
            null,
            { timeout: 10000 },
          );
          await focusedTitle();
          await p.keyboard.press('Escape');
          await sheet.waitFor({ state: 'detached', timeout: 10000 });
          await p.locator(SUBMIT).click();
          await p.getByText('4 件を振り返り待ちで保存しました').first().waitFor({ timeout: 20000 });
          const saved = fake.trades.filter((t) => t.record.pendingReview === true);
          expectEq(saved.length, 4, `${tag} 保存した数`);
          const legs = saved.filter((t) => Array.isArray(t.record.legs));
          expectEq(legs.map((t) => t.record.legs.length).join(','), '3,2', `${tag} 足の本数`);
          for (const t of legs) {
            if ('side' in t.record || 'price' in t.record.entries[0] || 'price' in t.record.exit)
              throw new Error(`${tag}: ポジションの本文に向き・原資産の価格がある`);
          }
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（ポジションの行・足のシート・分けた後の帯）と ［取り込む］ 1 回で 4 件（足 3・2 本・向きと原資産の価格なし）`;
  });
}
