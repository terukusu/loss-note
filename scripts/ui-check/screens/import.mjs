import { join } from 'node:path';
import { measure, opts, settle, setupContext, TAP, THEMES, waitReady } from '../base.mjs';
import { ACCOUNTS_3_LONG, FAKE_OPT_QRV, installFakeApi, setAccounts } from '../fixtures.mjs';

/**
 * 画面の検査の単位「約定の履歴から取り込む」（#364・設計書 7.5・9.2・C107）: 記録する画面の 1 段目の ［約定の履歴から取り込む］ →
 * /record/import の選ぶ画面（約定の履歴の CSV。#392）→ 確かめ（取り込む 25 件・取り込まない理由 5 種類と読めなかったファイル・
 * 口座 3 つ・タイムゾーンの選択なし）→ 0 件で押せない → 一部の保存の失敗と ［もう一度］ → 保存の後。幅 360 / 390・横 844×390・
 * 広い 1440×900 × ダーク / ライトで横スクロール 0・当たり 44px 未満 0・はみ出し 0・主のボタンが窓の中・ページのエラー 0・
 * AI の読み取りの要求 0 本。--shots は撮る（import-*）。
 * オプションのポジション（#377・C109・#392。IM5）: 先物とオプションの混ざった CSV 2 つ → ポジションの行「足 N」・足のシート・
 * ［分ける］ / ［元に戻す］ / ［次のポジションをここに入れる］ → ［取り込む］ 1 回で確認の件数を保存。
 * CSV は合成の UTF-8 の文字（銘柄 US30・架空先物Z・架空指数QRV）。値はすべて架空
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
/** 約定の履歴の CSV（#392。先物・オプションの約定の履歴の形: 条件の行 5 行 → 見出し 19 列 → 1 行 = 1 約定・末尾に空の列） */
const HEADERS = [
  '約定番号',
  '約定日時',
  '市場',
  '銘柄',
  '取引',
  '約定価格',
  '約定数量',
  '手数料',
  '消費税',
  '約定金額',
  '取引日',
  '受渡金額',
  '受渡日',
  '新規建日',
  '新規建単価',
  '新規建手数料',
  '新規建消費税',
  '決済損益',
  'SQ日',
];
const PREAMBLE = [
  ['約定履歴'],
  ['商品種別', '全て'],
  ['注文種別', '全て'],
  ['取引区分', '全て'],
  ['対象', '期間指定', '2026-12-01', '-', '2026-12-31'],
];
const pad = (n) => String(n).padStart(2, '0');
/** 2026-12-01 の日本時間 h 時（24 以上は翌日以降）の「YYYY/MM/DD HH:MM」と日付 */
const at = (h, m = 0) => {
  const day = `2026/12/${pad(Math.floor(h / 24) + 1)}`;
  return { at: `${day} ${pad(h % 24)}:${pad(m)}`, day };
};
let seq = 500000001;
/** 1 行（kind = 新規買 / 決済売 など。決済の行は lot = 新規の時と価格） */
const row = (kind, h, price, qty, over = {}) => {
  const t = at(h);
  const close = kind.startsWith('決済');
  const lot = over.lot ? at(over.lot.h) : null;
  const cells = {
    約定番号: String(seq++),
    約定日時: t.at,
    市場: '大阪/立会',
    銘柄: over.symbol ?? 'US30',
    取引: kind,
    約定価格: String(price),
    約定数量: String(qty),
    手数料: '11',
    消費税: '1',
    約定金額: String(price * qty),
    取引日: t.day,
    受渡金額: close ? String(over.pnl ?? 0) : '--',
    受渡日: t.day,
    新規建日: close ? (lot?.day ?? '--') : '--',
    新規建単価: close ? (over.lot ? String(over.lot.price) : '--') : '--',
    新規建手数料: close ? '11' : '--',
    新規建消費税: close ? '1' : '--',
    決済損益: close ? String(over.pnl ?? 0) : '--',
    SQ日: '2027/03/12',
  };
  return [...HEADERS.map((n) => cells[n]), ''];
};
const q = (c) => `"${String(c).replace(/"/g, '""')}"`;
/** 行 → 選ぶファイル（UTF-8 の CSV） */
const csv = (name, rows) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(
    `${[...PREAMBLE, HEADERS, ...rows].map((r) => r.map(q).join(',')).join('\n')}\n`,
    'utf8',
  ),
});

/** 取引 n 件分の行（新規買 → 決済売。1 件ごとに 2 時間ずらす。start = 最初の時） */
const pairs = (n, start) =>
  Array.from({ length: n }, (_, i) => {
    const h = start + i * 2;
    const exit = 100 + ((i % 5) - 2) * 0.5;
    return [
      row('新規買', h, 100, 2),
      row('決済売', h + 1, exit, 2, { lot: { h, price: 100 }, pnl: (exit - 100) * 2 * 10 - 24 }),
    ];
  }).flat();
/** オプションの約定の行（#392 の PR-2。原資産 架空指数QRV・限月 27年01月。pc = プット / コール。決済の行は over.lot に新規の時と価格） */
const optName = (strike, pc = 'プット', month = '01') =>
  `架空指数QRV27年${month}月限${pc}${strike.toLocaleString('en-US')}円`;
const optRow = (kind, h, price, qty, strike, over = {}) =>
  row(kind, h, price, qty, { ...over, symbol: optName(strike, over.pc, over.month) });
/** 2 ファイル: 1 つ目 = 先物 2 件とポジション（足 3 本: P36000 売り・P35000 買い・C38000 売りの調整）、2 つ目 = 後のポジション（足 2 本） */
const FILES_OPT = () => [
  csv('mixed.csv', [
    ...pairs(2, 0),
    optRow('新規売', 10, 120, 2, 36000),
    optRow('新規買', 10, 60, 2, 35000),
    optRow('新規売', 34, 80, 1, 38000, { pc: 'コール' }),
    optRow('決済買', 82, 50, 2, 36000, { lot: { h: 10, price: 120 }, pnl: 140000 }),
    optRow('決済売', 82, 20, 2, 35000, { lot: { h: 10, price: 60 }, pnl: -80000 }),
    optRow('決済買', 82, 30, 1, 38000, { pc: 'コール', lot: { h: 34, price: 80 }, pnl: 50000 }),
  ]),
  csv('later.csv', [
    optRow('新規売', 106, 90, 1, 35500),
    optRow('新規買', 106, 40, 1, 34500),
    optRow('決済買', 130, 30, 1, 35500, { lot: { h: 106, price: 90 }, pnl: 60000 }),
    optRow('決済売', 130, 10, 1, 34500, { lot: { h: 106, price: 40 }, pnl: -30000 }),
  ]),
];
/**
 * 25 件（3 ファイル）+ 取り込まない理由 5 種類（保有中・新規の約定が見つからない決済・新規か決済か読めない行・オプションの限月・
 * P / C・行使価格が読めない行・一覧に無い銘柄）+ 読めなかったファイル 1 件（画像）
 */
const FILES_25 = () => [
  csv('fills-1.csv', pairs(13, 0)),
  csv('fills-2.csv', pairs(11, 26)),
  csv('fills-3.csv', [
    ...pairs(1, 70),
    optRow('新規買', 10, 120, 1, 36000, { month: '13' }),
    row('現引', 61, 101, 1),
    row('新規買', 62, 50, 1, { symbol: '架空先物Z27年03月限' }),
    row('決済売', 63, 51, 1, { symbol: '架空先物Z27年03月限', lot: { h: 62, price: 50 } }),
    row('決済売', 66, 103, 5, { lot: { h: 66, price: 90 } }),
    row('新規買', 67, 99, 1),
  ]),
  { name: 'chart.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
];

/** 手順（IM1〜IM4） */
export async function flows(kit) {
  const { browser, base, signedIn, check, expectEq } = kit;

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
  const pickFiles = (p, files, sel = '#import-file') => p.locator(sel).setInputFiles(files);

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

  // IM2（AC-16）: 選ぶ画面・確かめ（25 件・理由 5 種類と読めなかったファイル・口座 3 つ・タイムゾーンなし）を 4 つの窓 × ダーク /
  // ライトで測って撮る。CSV は画面の中で読み、AI の読み取りの要求は 0 本（#392 の AC-1・AC-2・AC-14・AC-16）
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
          expectEq(
            await p.locator('#import-file').getAttribute('accept'),
            '.csv,text/csv,text/comma-separated-values,application/vnd.ms-excel',
            `${tag} 選べる種類`,
          );
          const pickText = (await p.locator('.fimport').textContent()) ?? '';
          if (/スクショ|AI の提供元|Anthropic/.test(pickText))
            throw new Error(`${tag}: 選ぶ画面にスクショ・AI の提供元の文がある`);
          await look(p, `${tag} 選ぶ`, w, seen);
          await shot(p, 'import-pick', w, h, theme);
          await pickFiles(p, FILES_25());
          await p.locator(SUBMIT).waitFor({ timeout: 20000 });
          expectEq(fake.fillReadCount, 0, `${tag} AI の読み取りの要求`);
          const label = ((await p.locator(SUBMIT).textContent()) ?? '').trim();
          expectEq(label, '取り込む（25 件）', `${tag} 主のボタン`);
          expectEq(await p.locator('#import-tz').count(), 0, `${tag} タイムゾーンの選択なし`);
          // 日の束（#392 のデザインレビュー 2）: FILES_25 は 12/01〜12/03 の 3 日
          expectEq(await p.locator('.fimport__dayhead').count(), 3, `${tag} 日の束`);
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
          // 取り込まないもの: 要約のカードの行から下のシート（理由 5 種類 + 読めなかったファイルの行）
          const skip = ((await p.locator('#import-skip').textContent()) ?? '').trim();
          // 直せるもの（一覧に無い銘柄 1 件）があるので札「直せる 1 件」も付く（#392 のデザインレビュー 5）
          if (!/^取り込まない \d+ 件直せる 1 件$/.test(skip))
            throw new Error(`${tag}: 要約の行「${skip}」`);
          await p.locator('#import-skip').click();
          await p.locator('dialog#import-skip-sheet[open]').waitFor({ timeout: 10000 });
          expectEq(
            await p.locator('dialog#import-skip-sheet .fimport__reason').count(),
            6,
            `${tag} 理由の行`,
          );
          const reasons = (await p.locator('dialog#import-skip-sheet').textContent()) ?? '';
          for (const want of [
            '対応していない形式のファイル（chart.png）',
            'オプションの限月・P / C・行使価格が読めない行',
            '新規か決済か読めない行',
          ])
            if (!reasons.includes(want)) throw new Error(`${tag}: 理由に「${want}」が無い`);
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
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（選ぶ・25 件・最初の画面に 1 行目・取り込まないもののシートの理由 5 種類と読めなかったファイル・タイムゾーンなし・口座 3 つ・AI の読み取り 0 本）`;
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
          await pickFiles(p, [csv('held.csv', [row('新規買', 9, 100, 1)])]);
          await p.locator('.fimport__done').waitFor({ timeout: 20000 });
          await p.getByText('取り込める取引はありません').first().waitFor();
          const again = ((await p.locator(SUBMIT).textContent()) ?? '').trim();
          expectEq(again, '別の CSV を選ぶ', `${tag} 0 件の主のボタン`);
          expectEq(fake.fillReadCount, 0, `${tag} AI の読み取りの要求`);
          await buttonInWindow(p, tag);
          await look(p, `${tag} 0 件`, w, seen);
          await shot(p, 'import-confirm-0', w, h, theme);
          // 0 件の画面の ［別の CSV を選ぶ］ から選び直す → 押したボタンが消えてもフォーカスは body に落ちず、読み終えたら確認の
          // 見出し（#392 のレビュー N7）
          await pickFiles(p, [csv('three.csv', pairs(3, 9))], `${SUBMIT} input[type=file]`);
          await p.getByText('取り込む（3 件）').first().waitFor({ timeout: 20000 });
          await settle(p);
          expectEq(
            await p.evaluate(() => document.activeElement?.id ?? ''),
            'import-confirm-title',
            `${tag} 選び直した後のフォーカス`,
          );
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（0 件の空の状態・［別の CSV を選ぶ］）`;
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
          await pickFiles(p, [csv('three.csv', pairs(3, 9))]);
          await p.locator(SUBMIT).waitFor({ timeout: 20000 });
          await p.locator(SUBMIT).click();
          await p.locator('.fimport__done').waitFor({ timeout: 20000 });
          await p
            .locator('#import-saved-title', { hasText: '1 件を保存できませんでした' })
            .waitFor();
          // 失敗の行の理由・帯の ［閉じる］（#392 のデザインレビュー 3）
          expectEq(await p.locator('.fimport__failwhy').count(), 1, `${tag} 失敗の理由`);
          expectEq(
            await p.locator('.fimport__savedbar .btn', { hasText: '閉じる' }).count(),
            1,
            `${tag} 帯の閉じる`,
          );
          await look(p, `${tag} 一部の失敗`, w, seen);
          await shot(p, 'import-saved-failed', w, h, theme);
          await p.getByRole('button', { name: 'もう一度' }).click();
          await p
            .locator('#import-saved-title', { hasText: /3\s*件を振り返り待ちに保存しました/ })
            .waitFor({ timeout: 20000 });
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

  // IM5（#377 の AC-14・AC-15・#392 の KEEP-1）: 先物とオプションの混ざった CSV 2 つ → 取引 2 件 + ポジション 2 件。ポジションの行・
  // 足のシート・分ける・入れる を測って撮り、［取り込む］ 1 回で確認の件数を振り返り待ちで保存（ポジションの本文は向き・原資産の価格なし）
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
          await pickFiles(p, FILES_OPT());
          await p.locator(SUBMIT).waitFor({ timeout: 20000 });
          expectEq(
            ((await p.locator(SUBMIT).textContent()) ?? '').trim(),
            '取り込む（4 件）',
            `${tag} 主のボタン`,
          );
          expectEq(await p.locator('.fimport__legs').count(), 2, `${tag} 足のボタン`);
          expectEq(await p.locator('#import-skip').count(), 0, `${tag} 取り込まないものなし`);
          const heads = await p.locator('.fimport__name').allTextContents();
          if (!heads.some((x) => x.includes(FAKE_OPT_QRV.name)))
            throw new Error(`${tag}: ポジションの行の名前（${heads.join(' / ')}）`);
          await look(p, `${tag} ポジションの行`, w, seen);
          await buttonInWindow(p, tag);
          await shot(p, 'import-positions', w, h, theme);
          // 足のシート（足 3 本）→ 3 本目を別のポジションにする → 帯の ［次のポジションをここに入れる］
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
          // 押した足だけを分け、知らせの 1 行と ［元に戻す］。押したボタンが消えてもフォーカスは見出しへ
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
          await sheet.getByRole('button', { name: /次のポジションをここに入れる/ }).click();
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
          await p
            .locator('#import-saved-title', { hasText: /4\s*件を振り返り待ちに保存しました/ })
            .waitFor({ timeout: 20000 });
          const saved = fake.trades.filter((t) => t.record.pendingReview === true);
          expectEq(saved.length, 4, `${tag} 保存した数`);
          const legs = saved.filter((t) => Array.isArray(t.record.legs));
          expectEq(
            legs
              .map((t) => t.record.legs.length)
              .sort()
              .join(','),
            '2,3',
            `${tag} 足の本数`,
          );
          for (const t of legs) {
            if ('side' in t.record || 'price' in t.record.entries[0] || 'price' in t.record.exit)
              throw new Error(`${tag}: ポジションの本文に向き・原資産の価格がある`);
          }
          expectEq(fake.fillReadCount, 0, `${tag} AI の読み取りの要求`);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（ポジションの行・足のシート・分けた後の帯）と ［取り込む］ 1 回で 4 件（足 3・2 本・向きと原資産の価格なし）`;
  });
}
