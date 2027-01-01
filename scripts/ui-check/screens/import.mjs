import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { measure, opts, settle, setupContext, TAP, THEMES, waitReady } from '../base.mjs';
import {
  ACCOUNTS_2,
  ACCOUNTS_3_LONG,
  FAKE_OPT_QRV,
  installFakeApi,
  PENDING_NO_UNDERLYING,
  setAccounts,
} from '../fixtures.mjs';

/**
 * 画面の検査の単位「約定の履歴から取り込む」（#364・設計書 7.5・9.2・C107）: 記録する画面の 1 段目の ［約定の履歴から取り込む］ →
 * /record/import の選ぶ画面（約定の履歴の CSV。#392）→ 確かめ（取り込む 25 件・取り込まない理由 5 種類と読めなかったファイル・
 * 口座 3 つ・タイムゾーンの選択なし）→ 0 件で押せない → 一部の保存の失敗と ［もう一度］ → 保存の後。幅 360 / 390・横 844×390・
 * 広い 1440×900 × ダーク / ライトで横スクロール 0・当たり 44px 未満 0・はみ出し 0・主のボタンが窓の中・ページのエラー 0・
 * AI の読み取りの要求 0 本。--shots は撮る（import-*）。
 * オプションのポジション（#377・C109・#392。IM5）: 先物とオプションの混ざった CSV 2 つ → ポジションの行「足 N」・足のシート・
 * ［分ける］ / ［元に戻す］ / ［次のポジションをここに入れる］ → ［取り込む］ 1 回で確認の件数を保存。
 * 決済済み取引の PDF（#391・IM6・IM7）: パスワード付きの PDF と鍵の無い PDF と CSV → パスワードのシート（欄と ［読む］ が最初の
 * 画面・違うパスワードの 1 行）→ 確認（差損益を読めなかった取引の 1 行）/ ［読まない］ → 「パスワードを入れていない PDF」。
 * 一覧に無い名前から足す銘柄（#390・C111。IM8）: 一覧に無い先物とオプションの名前 → 「追加する銘柄 N ›」とシート・乗数待ちの
 * ポジション → 乗数を入れて ［取り込む］ で銘柄を先に追加してから取引を保存。11 銘柄のシート（IM9）。
 * 株の約定履歴の CSV（#393・C117。IM10）: 時刻の無い CSV → 行の時刻の欄は日付だけ「11/2 → 11/5」（時・分なし・同じ日は 1 つ・月の束）・追加する銘柄の
 * シートの価格の通貨の JPY（#428 で選ぶ欄）→ ［取り込む］ で日付だけの振り返り待ちを保存。
 * 記録済みと重なるポジション（#450・C134。IM14・IM15）: 足の一部だけ保存済み → 札「一部記録済み」・要約の 1 行・足の札「記録済み」と
 * ［分ける］・分けた後 / 足がすべて保存済み → 取り込む 0 件。
 * CSV は合成の UTF-8 の文字（銘柄 US30・架空先物Z・架空先物W・架空指数QRV・架空指数VQ・架空株X）。PDF は合成のファイル tests/fixtures/pdf/ui-check-*.pdf
 * （tests/ui/ui-check-pdf-fixture.test.ts が作る。パスワード fake-ui-pw）。値はすべて架空
 */
export const id = 'import';
export const title = '約定の履歴から取り込む';

const SUBMIT = '#import-submit';
/** 合成の決済済み取引の PDF（#391） */
const PDF_DIR = new URL('../../../tests/fixtures/pdf/', import.meta.url);
const pdfFile = (name) => ({
  name,
  mimeType: 'application/pdf',
  buffer: readFileSync(new URL(name, PDF_DIR)),
});
const PDF_PASSWORD = 'fake-ui-pw';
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
const FILES_OPT = (futures = 2) => [
  csv('mixed.csv', [
    ...pairs(futures, 0),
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
/** 2026-12-01 の日本時間 h 時の時刻（ms） */
const msAt = (h) => Date.UTC(2026, 11, 1, h - 9);
/** FILES_OPT の足（保存済みの形。[P / C, 行使価格, 向き, 枚数, 新規の時, 価格, 決済の時, 価格]） */
const OPT_LEGS = {
  p36000: ['P', 36000, 'sell', 2, 10, 120, 82, 50],
  p35000: ['P', 35000, 'buy', 2, 10, 60, 82, 20],
  c38000: ['C', 38000, 'sell', 1, 34, 80, 82, 30],
  p35500: ['P', 35500, 'sell', 1, 106, 90, 130, 30],
  p34500: ['P', 34500, 'buy', 1, 106, 40, 130, 10],
};
/** 先に取り込んで保存したポジション（#450。振り返り待ち・足は OPT_LEGS の名前で選ぶ） */
const savedPosition = (id, names) => {
  const legs = names.map((n, i) => {
    const [optionType, strike, side, quantity, h0, p0, h1, p1] = OPT_LEGS[n];
    return {
      id: `l${i + 1}`,
      optionType,
      contractMonth: '2027-01',
      strike,
      side,
      quantity,
      entry: { price: p0, time: msAt(h0) },
      exit: { price: p1, time: msAt(h1), kind: 'closed' },
    };
  });
  const { record } = PENDING_NO_UNDERLYING;
  return {
    ...PENDING_NO_UNDERLYING,
    id,
    record: {
      ...record,
      entries: [{ quantity: 1, time: Math.min(...legs.map((l) => l.entry.time)) }],
      exit: { ...record.exit, time: Math.max(...legs.map((l) => l.exit.time)) },
      legs,
    },
  };
};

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
    row('新規買', 62, 50, 1, { symbol: '架空先物Z27年13月限' }),
    row('決済売', 63, 51, 1, { symbol: '架空先物Z27年13月限', lot: { h: 62, price: 50 } }),
    row('決済売', 66, 103, 5, { lot: { h: 66, price: 90 } }),
    row('新規買', 67, 99, 1),
  ]),
  { name: 'chart.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
];

/**
 * 一覧に無い名前（#390）: US30 の取引 1 件・一覧に無い先物（架空先物W・限月 27 年 3 月）の取引 1 件・一覧に無い原資産のオプションの
 * ポジション（架空指数VQ。足 1 本）
 */
const FILES_ADD = () => {
  const vq = '架空指数VQ27年01月限プット36,000円';
  return [
    ...pairs(1, 9),
    row('新規買', 12, 50, 1, { symbol: '架空先物W27年03月限' }),
    row('決済売', 13, 51, 1, {
      symbol: '架空先物W27年03月限',
      lot: { h: 12, price: 50 },
      pnl: 1000,
    }),
    row('新規買', 14, 60, 1, { symbol: vq }),
    row('決済売', 15, 80, 1, { symbol: vq, lot: { h: 14, price: 60 }, pnl: 20000 }),
  ];
};

/** 一覧に無い名前 11 銘柄（#390 のデザインレビュー）: 先物 10 銘柄（架空先物KA〜KJ）の取引 1 件ずつとオプション 1 銘柄（架空指数VQ） */
const FILES_ADD_11 = () => {
  const vq = '架空指数VQ27年01月限プット36,000円';
  const futs = 'ABCDEFGHIJ'.split('').flatMap((x, i) => {
    const sym = `架空先物K${x}27年03月限`;
    return [
      row('新規買', 9 + i, 50, 1, { symbol: sym }),
      row('決済売', 30 + i, 51, 1, { symbol: sym, lot: { h: 9 + i, price: 50 }, pnl: 1000 }),
    ];
  });
  return [
    ...futs,
    row('新規買', 14, 60, 1, { symbol: vq }),
    row('決済売', 15, 80, 1, { symbol: vq, lot: { h: 14, price: 60 }, pnl: 20000 }),
  ];
};

/** 株の約定履歴の CSV（#393・C117。条件の行 → 見出し 14 列 → 1 行 = 1 約定・時刻なし。銘柄 架空株X・コード 9999。値は架空） */
const STOCK_HEADERS = [
  '約定日',
  '銘柄',
  '銘柄コード',
  '市場',
  '取引',
  '期限',
  '預り',
  '課税',
  '約定数量',
  '約定単価',
  '手数料/諸経費等',
  '税額',
  '受渡日',
  '受渡金額/決済損益',
];
const stockRow = (day, kind, qty, price, fee = '--', amount = '--') => [
  `2026/11/${day}`,
  '架空株X',
  '9999',
  '東証',
  kind,
  '--',
  '特定',
  '--',
  String(qty),
  price.toLocaleString('en-US'),
  fee,
  '--',
  `2026/11/${day}`,
  amount,
];
const stockCsvFile = () => ({
  name: 'stock.csv',
  mimeType: 'text/csv',
  buffer: Buffer.from(
    `${[
      ['約定履歴照会'],
      ['対象期間', '2026/11/01', '～', '2026/11/30'],
      STOCK_HEADERS,
      stockRow('02', '信用新規買', 100, 1000, '-'),
      stockRow('05', '信用返済売', 100, 950, '120', '-5,120'),
      stockRow('10', '信用返済売', 100, 520, '50', '1,950'),
      stockRow('10', '信用新規買', 100, 500, '-'),
      stockRow('12', '信用新規買', 200, 1000, '-'),
      stockRow('16', '現引', 200, 1000, '300', '-200,300'),
      stockRow('24', '株式現物売', 200, 1100, '200', '219,800'),
      stockRow('12', '投信金額買付', 1000, 10000, '0', '1,000'),
    ]
      .map((r) => r.map(q).join(','))
      .join('\r\n')}\r\n`,
    'utf8',
  ),
});

/** 手順（IM1〜IM15） */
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
            '.csv,text/csv,text/comma-separated-values,application/vnd.ms-excel,.pdf,application/pdf',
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
          expectEq(again, '別のファイルを選ぶ', `${tag} 0 件の主のボタン`);
          expectEq(fake.fillReadCount, 0, `${tag} AI の読み取りの要求`);
          await buttonInWindow(p, tag);
          await look(p, `${tag} 0 件`, w, seen);
          await shot(p, 'import-confirm-0', w, h, theme);
          // 0 件の画面の ［別のファイルを選ぶ］ から選び直す → 押したボタンが消えてもフォーカスは body に落ちず、読み終えたら確認の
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
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（0 件の空の状態・［別のファイルを選ぶ］）`;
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

  /** パスワードの欄と ［読む］ が最初の画面（窓の中）にあるか（#391 の AC-13） */
  const passwordInWindow = async (p, tag) => {
    const g = await p.evaluate(() => {
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const box = (el) => el?.getBoundingClientRect() ?? null;
      const input = box(document.querySelector('#import-password'));
      const read = box(
        [
          ...document.querySelectorAll(
            'dialog#import-password-sheet[open] .fimport__pwactions .btn',
          ),
        ].find((b) => b.textContent?.trim() === '読む'),
      );
      return { input, read, vh };
    });
    for (const [what, b] of [
      ['パスワードの欄', g.input],
      ['［読む］', g.read],
    ]) {
      if (!b) throw new Error(`${tag}: ${what}が無い`);
      if (b.top < 0 || b.bottom > g.vh + 0.5)
        throw new Error(
          `${tag}: ${what}が窓の外（${Math.round(b.top)}〜${Math.round(b.bottom)}/${g.vh}）`,
        );
    }
  };
  const sheetOpen = (p) => p.locator('dialog#import-password-sheet[open]');

  // IM6（#391 の AC-7・AC-13・R2）: パスワード付きの PDF・鍵の無い PDF・CSV を選ぶ → パスワードのシート（欄へフォーカス・欄と ［読む］ が
  // 最初の画面）→ 違うパスワード（誤りの 1 行・欄へフォーカス）→ 正しいパスワード → 確認（4 件・差損益を読めなかった取引の 1 行）→
  // 保存。要求は記録済みの GET と保存の POST だけで、パスワードは要求・端末の保存先に出ない
  await check('IM6', async () => {
    const seen = [];
    for (const [w, h] of SIZES)
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme);
        const tag = `${w} ${theme}`;
        /** 選んだ後の /api への要求（方法・パス・本文） */
        const sent = [];
        let tracking = false;
        p.on('request', (r) => {
          const u = new URL(r.url());
          if (tracking && u.pathname.startsWith('/api/'))
            sent.push({
              kind: `${r.method()} ${u.pathname}`,
              all: `${u.search} ${r.postData() ?? ''}`,
            });
        });
        try {
          await p.goto(`${base}/record/import`);
          await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
          // 利用者はファイルの欄を押して選ぶ（setInputFiles は操作に数えない。最初の操作で履歴の並びを組み直す = router.tsx の
          // runBoot が、シートの段を積んだ後に走らないように、選ぶ前に 1 回押す）
          await p.locator('#import-pick-title').click();
          tracking = true;
          await pickFiles(p, [
            pdfFile('ui-check-locked.pdf'),
            pdfFile('ui-check-open.pdf'),
            csv('three.csv', pairs(1, 30)),
          ]);
          await sheetOpen(p).waitFor({ timeout: 20000 });
          await p.waitForFunction(() => document.activeElement?.id === 'import-password', null, {
            timeout: 5000,
          });
          const lead = ((await p.locator('.fimport__pwlead').textContent()) ?? '').trim();
          expectEq(
            lead,
            '「ui-check-locked.pdf」にパスワードがかかっています。この回の読みにだけ使い、保存・送信しません。',
            `${tag} 添え`,
          );
          expectEq(
            ((await p.locator('.fimport__pick [role="status"]').textContent()) ?? '').trim(),
            'パスワードを待っています',
            `${tag} 選ぶ画面の 1 行`,
          );
          await look(p, `${tag} パスワード`, w, seen);
          await passwordInWindow(p, tag);
          await shot(p, 'import-password', w, h, theme);
          // 違うパスワード → 段のまま・誤りの 1 行・欄は空でフォーカス
          await p.locator('#import-password').fill('fake-wrong');
          await p.keyboard.press('Enter');
          await p.locator('#import-password-error').waitFor({ timeout: 20000 });
          await p.waitForFunction(
            () => {
              const el = document.querySelector('#import-password');
              return document.activeElement === el && el.value === '' && !el.disabled;
            },
            null,
            { timeout: 5000 },
          );
          expectEq(
            await p.locator('#import-password').getAttribute('aria-describedby'),
            'import-password-error',
            `${tag} 誤りの説明`,
          );
          await look(p, `${tag} 違うパスワード`, w, seen);
          await passwordInWindow(p, tag);
          await shot(p, 'import-password-wrong', w, h, theme);
          // 後ろの暗い面を押しても閉じない（読まないにしない。レビュー N2）
          await p.mouse.click(4, 4);
          await settle(p);
          expectEq(await sheetOpen(p).count(), 1, `${tag} 暗い面を押した後もシート`);
          // 目のボタンで文字を見せる・伏せる（値は欄のまま。デザインレビュー 4）
          await p.locator('#import-password').fill(PDF_PASSWORD);
          const eye = sheetOpen(p).locator('.fimport__pwshow');
          await eye.click();
          expectEq(
            await p.locator('#import-password').getAttribute('type'),
            'text',
            `${tag} 見せる`,
          );
          expectEq(await eye.getAttribute('aria-pressed'), 'true', `${tag} 押した状態`);
          expectEq(await p.locator('#import-password').inputValue(), PDF_PASSWORD, `${tag} 値`);
          await look(p, `${tag} パスワードを見せる`, w, seen);
          await shot(p, 'import-password-shown', w, h, theme);
          await eye.click();
          expectEq(
            await p.locator('#import-password').getAttribute('type'),
            'password',
            `${tag} 伏せる`,
          );
          await sheetOpen(p).getByRole('button', { name: '読む', exact: true }).click();
          await p.locator(SUBMIT).waitFor({ timeout: 20000 });
          await sheetOpen(p).waitFor({ state: 'detached', timeout: 10000 });
          expectEq(
            ((await p.locator(SUBMIT).textContent()) ?? '').trim(),
            '取り込む（5 件）',
            `${tag} 主のボタン`,
          );
          expectEq(await p.locator('#import-skip').count(), 0, `${tag} 取り込まないものなし`);
          expectEq(
            ((await p.locator('.fimport__summary .fimport__note').textContent()) ?? '').trim(),
            '差損益を読めなかった取引 1 件 · 明細の損益なしで取り込みます',
            `${tag} 差損益の 1 行`,
          );
          // その行の右は札「損益なし」（デザインレビュー 2）
          expectEq(
            (await p.locator('.fimport__pnlbadge').allTextContents())
              .map((t) => t.trim())
              .join(','),
            '損益なし',
            `${tag} 損益なしの札`,
          );
          await look(p, `${tag} PDF の確認`, w, seen);
          await buttonInWindow(p, tag);
          await shot(p, 'import-confirm-pdf', w, h, theme);
          await p.locator(SUBMIT).click();
          await p
            .locator('#import-saved-title', { hasText: /5\s*件を振り返り待ちに保存しました/ })
            .waitFor({ timeout: 20000 });
          // 選んでから保存の後までの要求は、記録済み・振り返り待ちを読む GET と保存の POST だけ（AC-11）
          const kinds = [...new Set(sent.map((x) => x.kind))].sort();
          expectEq(
            kinds.join(' / '),
            'GET /api/trades / POST /api/trades',
            `${tag} 取り込みの間の要求`,
          );
          const leaked = sent.filter(
            (x) =>
              x.all.includes(PDF_PASSWORD) ||
              x.all.includes('fake-wrong') ||
              x.all.includes('87654321'),
          );
          expectEq(leaked.length, 0, `${tag} パスワード・口座番号を送った要求`);
          const stored = await p.evaluate(() =>
            JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
          );
          if (stored.includes(PDF_PASSWORD)) throw new Error(`${tag}: 端末の保存先にパスワード`);
          expectEq(fake.fillReadCount, 0, `${tag} AI の読み取りの要求`);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（パスワードのシート・違うパスワード・PDF の確認と差損益の 1 行）・欄と ［読む］ が窓の中・パスワードを送らない・残さない`;
  });

  // IM7（#391 の例 #15・R2・デザインレビュー 1）: パスワード付きの PDF だけ → Esc（［読まない］ と同じ）→ 0 件の画面（主のボタンは
  // ［パスワードを入れる］）→ 押すとシートを開き直す → Esc → ［別のファイルを選ぶ］ で CSV とパスワード付きの PDF → ［読まない］ →
  // CSV の取引と「パスワードを入れていない PDF」（ファイルの名前つき）→ 理由の行の ［パスワードを入れる］ → 読んで候補に足す
  await check('IM7', async () => {
    const seen = [];
    for (const [w, h] of SIZES)
      for (const theme of THEMES) {
        const { c, p, errors } = await context(w, h, theme);
        const tag = `${w} ${theme}`;
        try {
          await p.goto(`${base}/record/import`);
          await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
          await p.locator('#import-pick-title').click();
          await pickFiles(p, [pdfFile('ui-check-locked.pdf')]);
          await sheetOpen(p).waitFor({ timeout: 20000 });
          await p.keyboard.press('Escape');
          await p.locator('.fimport__done').waitFor({ timeout: 20000 });
          await p.getByText('取り込める取引はありません').first().waitFor();
          const reason = ((await p.locator('.fimport__donedesc').textContent()) ?? '').trim();
          expectEq(reason, 'パスワードを入れていない PDF が 1 件ありました', `${tag} 0 件の説明`);
          expectEq(
            ((await p.locator(SUBMIT).textContent()) ?? '').trim(),
            'パスワードを入れる',
            `${tag} 0 件の主のボタン`,
          );
          await look(p, `${tag} Esc で読まない`, w, seen);
          await buttonInWindow(p, tag);
          await shot(p, 'import-confirm-0-nopassword', w, h, theme);
          // 主のボタンで同じ PDF のシートを開き直す（後ろは 0 件の画面のまま）→ Esc で戻る
          await p.locator(SUBMIT).click();
          await sheetOpen(p).waitFor({ timeout: 10000 });
          expectEq(await p.locator('.fimport__done').count(), 1, `${tag} 聞き直しの後ろ`);
          await p.keyboard.press('Escape');
          await sheetOpen(p).waitFor({ state: 'detached', timeout: 10000 });
          await p.locator('.fimport__done').waitFor({ timeout: 10000 });
          // 読まないで戻ったら、押した主のボタンへフォーカス（続けて押せる。再レビュー R3）
          await p.waitForFunction(() => document.activeElement?.id === 'import-submit', null, {
            timeout: 5000,
          });
          expectEq(new URL(p.url()).pathname, '/record/import', `${tag} 聞き直しを閉じた後のパス`);
          await pickFiles(
            p,
            [csv('three.csv', pairs(3, 9)), pdfFile('ui-check-locked.pdf')],
            '#import-pick-again-file',
          );
          await sheetOpen(p).waitFor({ timeout: 20000 });
          await sheetOpen(p).getByRole('button', { name: '読まない', exact: true }).click();
          await p.getByText('取り込む（3 件）').first().waitFor({ timeout: 20000 });
          expectEq(
            ((await p.locator('#import-skip').textContent()) ?? '').trim(),
            '取り込まない 1 件',
            `${tag} 要約の行`,
          );
          await look(p, `${tag} 読まなかった PDF の確認`, w, seen);
          // 1 件を取り込まないにしておく（聞き直して開けても印を保つ。再レビュー R1）
          await p.locator('.fimport__row').first().click();
          await p.getByText('取り込む（2 件）').first().waitFor({ timeout: 10000 });
          await p.locator('#import-skip').click();
          await p.locator('dialog#import-skip-sheet[open]').waitFor({ timeout: 10000 });
          const reasons = (
            (await p.locator('dialog#import-skip-sheet .fimport__reason').textContent()) ?? ''
          ).trim();
          if (!reasons.includes('パスワードを入れていない PDF（ui-check-locked.pdf）'))
            throw new Error(`${tag}: 理由「${reasons}」`);
          await look(p, `${tag} 読まなかった PDF の理由`, w, seen);
          await shot(p, 'import-skip-nopassword', w, h, theme);
          // 理由の行の ［パスワードを入れる］ → 取り込まないもののシートを閉じてパスワードのシート → 読むと候補に足す
          await p.locator('#import-ask-password').click();
          await sheetOpen(p).waitFor({ timeout: 10000 });
          await p.waitForFunction(() => document.activeElement?.id === 'import-password', null, {
            timeout: 5000,
          });
          expectEq(
            await p.locator('dialog#import-skip-sheet[open]').count(),
            0,
            `${tag} 取り込まないもののシートを閉じた`,
          );
          await look(p, `${tag} 聞き直し`, w, seen);
          await shot(p, 'import-password-again', w, h, theme);
          await p.locator('#import-password').fill(PDF_PASSWORD);
          await p.keyboard.press('Enter');
          // 6 件のうち取り込まないにした 1 件は外れたまま・知らせなし
          await p.getByText('取り込む（5 件）').first().waitFor({ timeout: 20000 });
          expectEq(
            await p.locator('.fimport__row--off').count(),
            1,
            `${tag} 聞き直しの後も取り込まないの印`,
          );
          expectEq(
            ((await p.locator('.fimport__summary .fimport__restored').textContent()) ?? '').trim(),
            '',
            `${tag} 聞き直しの後の知らせ`,
          );
          await sheetOpen(p).waitFor({ state: 'detached', timeout: 10000 });
          expectEq(await p.locator('#import-skip').count(), 0, `${tag} 聞き直しの後の取り込まない`);
          expectEq(new URL(p.url()).pathname, '/record/import', `${tag} 聞き直しの後のパス`);
          await look(p, `${tag} 聞き直しの後の確認`, w, seen);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（Esc・［読まない］ → 「パスワードを入れていない PDF」→ 0 件の画面と理由の行から聞き直す）`;
  });

  // IM8（#390 の AC-1・AC-4・AC-6・AC-7・画面の契約）: 一覧に無い先物の名前とオプションの名前 → 設定のカードの「追加する銘柄 2 ›」
  // （札「乗数の入力 1」）・乗数待ちのポジションの行は押せず数に入らない → シートで乗数を入れると数に入る → ［取り込む］ で銘柄を
  // 先に 2 件追加してから取引 3 件を保存（仮の ID を送らない）。#428: 価格の通貨は選ぶ欄（datalist なし）・先物は価格の通貨を
  // 選んでも乗数の空で誤りを出さない（本文に乗数を入れない）。4 つの窓 × ダーク / ライトで測って撮る
  await check('IM8', async () => {
    const seen = [];
    for (const [w, h] of SIZES)
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme);
        const tag = `${w} ${theme}`;
        try {
          await p.goto(`${base}/record/import`);
          await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
          await pickFiles(p, [csv('adds.csv', FILES_ADD())]);
          await p.locator(SUBMIT).waitFor({ timeout: 20000 });
          const label = async () => ((await p.locator(SUBMIT).textContent()) ?? '').trim();
          expectEq(await label(), '取り込む（2 件）', `${tag} 乗数待ちを数えない`);
          expectEq(
            ((await p.locator('#import-additions').textContent()) ?? '').trim(),
            '追加する銘柄 2乗数の入力 1',
            `${tag} 追加する銘柄の行`,
          );
          expectEq(await p.locator('.fimport__askmult').count(), 1, `${tag} 乗数を入力の口`);
          expectEq(
            await p.locator('.fimport__check[disabled]').count(),
            1,
            `${tag} 乗数待ちの行は押せない`,
          );
          await look(p, `${tag} 追加する銘柄のある確認`, w, seen);
          await buttonInWindow(p, tag);
          const first = await p.evaluate(() => {
            const r = document.querySelector('.fimport__row')?.getBoundingClientRect();
            const bar = document
              .querySelector('.fimport .record__submit--bar')
              ?.getBoundingClientRect();
            return r && bar
              ? { bottom: r.bottom, barTop: Math.min(bar.top, window.innerHeight) }
              : null;
          });
          await shot(p, 'import-additions-confirm', w, h, theme);
          if (!first || first.bottom > first.barTop + 0.5)
            throw new Error(`${tag}: 最初の画面に取引の行が見えない（${JSON.stringify(first)}）`);
          await p.locator('#import-additions').click();
          const sheet = p.locator('dialog#import-additions-sheet[open]');
          await sheet.waitFor({ timeout: 10000 });
          expectEq(await sheet.locator('.fimport__add').count(), 2, `${tag} 銘柄の塊`);
          // 開いたら乗数待ちの乗数の欄へ（必須のオプションが先頭。デザインレビュー 2）
          await p.waitForFunction(() => document.activeElement?.id === 'import-add-0-mult', null, {
            timeout: 5000,
          });
          await look(p, `${tag} 追加する銘柄のシート`, w, seen);
          await shot(p, 'import-additions-sheet', w, h, theme);
          // #428 の AC-1・AC-3: 価格の通貨は選ぶ欄（文字の欄 + datalist にしない）。オプション = 口座の通貨を表示し空の選択肢なし・
          // 先物 = 先頭「未設定」
          expectEq(await sheet.locator('datalist').count(), 0, `${tag} シートに datalist が無い`);
          expectEq(
            await sheet.locator('select#import-add-0-cur, select#import-add-1-cur').count(),
            2,
            `${tag} 価格の通貨は選ぶ欄`,
          );
          expectEq(
            JSON.stringify(
              await sheet
                .locator('#import-add-0-cur, #import-add-1-cur')
                .evaluateAll((els) =>
                  els.map((e) => [
                    /** @type {HTMLSelectElement} */ (e).value,
                    /** @type {HTMLSelectElement} */ (e).options[0]?.textContent ?? '',
                  ]),
                ),
            ),
            JSON.stringify([
              ['JPY', 'JPY'],
              ['', '未設定'],
            ]),
            `${tag} 価格の通貨の既定の表示`,
          );
          // 「未設定」は置き文字の色（決めた値と見分ける）・シートの下は ［完了］（#428 のデザインレビュー 2・8）
          {
            const [set, unset] = await sheet
              .locator('#import-add-0-cur, #import-add-1-cur')
              .evaluateAll((els) => els.map((e) => getComputedStyle(e).color));
            if (set === unset) throw new Error(`${tag} 「未設定」の色が決めた値と同じ`);
            expectEq(
              await sheet.locator('.btn', { hasText: '完了' }).count(),
              1,
              `${tag} シートの下の ［完了］`,
            );
          }
          await sheet
            .locator('.fimport__add', { hasText: 'オプション' })
            .locator('input')
            .first()
            .fill('1000');
          await p.getByText('取り込む（3 件）').first().waitFor({ timeout: 10000 });
          // #428 の AC-4（#390 の E5 を上書き）: 先物は価格の通貨を選んでも乗数の空で誤りを出さない・主のボタンを止めない
          await sheet.locator('#import-add-1-cur').selectOption('USD');
          await p.waitForFunction(
            () =>
              /** @type {HTMLSelectElement | null} */ (document.querySelector('#import-add-1-cur'))
                ?.value === 'USD',
            null,
            { timeout: 5000 },
          );
          expectEq(
            await sheet.locator('.field__error').count(),
            0,
            `${tag} 乗数の空で誤りが出ない`,
          );
          expectEq(
            await p.locator(`${SUBMIT}[disabled]`).count(),
            0,
            `${tag} 乗数の空で主のボタンを止めない`,
          );
          await look(p, `${tag} 乗数を入れた後のシート`, w, seen);
          await shot(p, 'import-additions-currency', w, h, theme);
          await p.keyboard.press('Escape');
          await sheet.waitFor({ state: 'detached', timeout: 10000 });
          expectEq(await p.locator('.fimport__askmult').count(), 0, `${tag} 乗数を入れた後`);
          await p.locator(SUBMIT).click();
          await p
            .locator('#import-saved-title', { hasText: /3\s*件を振り返り待ちに保存しました/ })
            .waitFor({ timeout: 20000 });
          const adds = fake.writes.filter((x) => x.key === 'POST /api/instruments');
          expectEq(adds.length, 2, `${tag} 銘柄の追加`);
          const opt = adds.find((x) => x.body.productForm === 'option');
          expectEq(opt?.body.multiplier, 1000, `${tag} オプションの乗数`);
          const fut = adds.find((x) => x.body.productForm === 'future');
          expectEq(
            JSON.stringify([fut?.body.priceCurrency, 'multiplier' in (fut?.body ?? {})]),
            JSON.stringify(['USD', false]),
            `${tag} 先物は価格の通貨だけ（乗数は既定 1）`,
          );
          const ids = new Set(fake.instruments.map((i) => i.id));
          expectEq(
            fake.posts.filter((b) => !ids.has(b.instrumentId)).length,
            0,
            `${tag} 一覧に無い ID を送らない`,
          );
          expectEq(
            fake.trades.filter((t) => t.record.pendingReview === true).length,
            3,
            `${tag} 保存した数`,
          );
          await look(p, `${tag} 追加して保存した後`, w, seen);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（追加する銘柄の行・シート・乗数待ちのポジション・乗数を入れて数に入る・銘柄 2 件を追加してから取引 3 件を保存）`;
  });

  // IM9（#390 のデザインレビュー 3・4・未解決の 11 銘柄）: 一覧に無い先物 10 銘柄とオプション 1 銘柄 → 行の「乗数を入力 ›」で
  // シートのその乗数の欄へ・11 銘柄のシートを 4 つの窓 × ダーク / ライトで測って撮る（1 銘柄の塊の高さを要約に出す）
  await check('IM9', async () => {
    const seen = [];
    const heights = [];
    for (const [w, h] of SIZES)
      for (const theme of THEMES) {
        const { c, p, errors } = await context(w, h, theme);
        const tag = `${w} ${theme}`;
        try {
          await p.goto(`${base}/record/import`);
          await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
          await pickFiles(p, [csv('adds-11.csv', FILES_ADD_11())]);
          await p.locator(SUBMIT).waitFor({ timeout: 20000 });
          expectEq(
            ((await p.locator('#import-additions').textContent()) ?? '').trim(),
            '追加する銘柄 11乗数の入力 1',
            `${tag} 追加する銘柄の行`,
          );
          await look(p, `${tag} 11 銘柄の確認`, w, seen);
          await buttonInWindow(p, tag);
          await p.locator('.fimport__askmult').click();
          const sheet = p.locator('dialog#import-additions-sheet[open]');
          await sheet.waitFor({ timeout: 10000 });
          await p.waitForFunction(() => document.activeElement?.id === 'import-add-0-mult', null, {
            timeout: 5000,
          });
          expectEq(await sheet.locator('.fimport__add').count(), 11, `${tag} 銘柄の塊`);
          const first = await sheet.locator('.fimport__add').nth(1).boundingBox();
          if (first) heights.push(`${w}:${Math.round(first.height)}`);
          await look(p, `${tag} 11 銘柄のシート`, w, seen);
          await shot(p, 'import-additions-sheet-11', w, h, theme);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（11 銘柄の行とシート・「乗数を入力 ›」から乗数の欄へ）・先物の 1 銘柄の塊の高さ ${[...new Set(heights)].join(' / ')}px`;
  });

  // IM10（#393 の AC-11 の取り込みの確認の行・AC-9・画面の契約）: 株の約定履歴の CSV（一覧に無い 架空株X）→ 取引 3 件の行の時刻の欄は
  // 日付だけ（「11/2 → 11/5」・同じ日の「11/10」・月の束「2026年11月」・行のどの文字にも時・分なし）・投信の行は数えない・追加する銘柄のシートの
  // 価格の通貨の JPY（#428 で選ぶ欄）→ ［取り込む］ で銘柄を足してから日付だけの振り返り待ち 3 件を保存。4 つの窓 × ダーク / ライトで測って撮る
  await check('IM10', async () => {
    const seen = [];
    for (const [w, h] of SIZES)
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme);
        const tag = `${w} ${theme}`;
        try {
          await p.goto(`${base}/record/import`);
          await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
          await pickFiles(p, [stockCsvFile()]);
          await p.locator(SUBMIT).waitFor({ timeout: 20000 });
          expectEq(
            ((await p.locator(SUBMIT).textContent()) ?? '').trim(),
            '取り込む（3 件）',
            `${tag} 取り込む数`,
          );
          const clocks = await p.locator('.fimport__clock').allTextContents();
          expectEq(
            clocks.map((x) => x.trim()).join(' | '),
            '11/2 → 11/5 | 11/10 | 11/12 → 11/24',
            `${tag} 行の時刻の欄は日付だけ（短い形・同じ日は 1 つ）`,
          );
          const titles = await p.locator('.fimport__daytitle').allTextContents();
          expectEq(
            titles.map((x) => x.trim()).join(' | '),
            '2026年11月',
            `${tag} 日付だけの取引は月の束`,
          );
          const note = ((await p.locator('.fimport__addnote').textContent()) ?? '').trim();
          expectEq(note, '架空株X · そのまま追加', `${tag} 追加する銘柄の行の添え`);
          const texts = await p
            .locator('.fimport__row')
            .evaluateAll((els) =>
              els.map((e) => [
                e.textContent ?? '',
                e.querySelector('input')?.getAttribute('aria-label') ?? '',
              ]),
            );
          const timed = texts.flat().filter((t) => /\d{1,2}:\d{2}/.test(t));
          expectEq(timed.length, 0, `${tag} 行に時・分が無い（${timed.join(' / ')}）`);
          expectEq(
            await p.locator('#import-skip').count(),
            0,
            `${tag} 投信を取り込まないに数えない`,
          );
          await look(p, `${tag} 株の確認`, w, seen);
          await buttonInWindow(p, tag);
          await shot(p, 'import-stock-confirm', w, h, theme);
          await p.locator('#import-additions').click();
          const sheet = p.locator('dialog#import-additions-sheet[open]');
          await sheet.waitFor({ timeout: 10000 });
          const sheetText = (await sheet.textContent()) ?? '';
          if (!sheetText.includes('空なら 1'))
            throw new Error(`${tag}: 追加する銘柄の添えが株の既定でない`);
          // 価格の通貨は選ぶ欄が既定の JPY を表示し、空の選択肢「未設定」を置かない（#428）
          expectEq(
            JSON.stringify([
              await sheet.locator('#import-add-0-mult').getAttribute('placeholder'),
              await sheet
                .locator('select#import-add-0-cur')
                .evaluate((e) => /** @type {HTMLSelectElement} */ (e).value),
              await sheet.locator('#import-add-0-cur option', { hasText: '未設定' }).count(),
            ]),
            JSON.stringify(['1', 'JPY', 0]),
            `${tag} 乗数の置き文字と価格の通貨の既定`,
          );
          await look(p, `${tag} 株の追加する銘柄のシート`, w, seen);
          await shot(p, 'import-stock-additions', w, h, theme);
          await p.keyboard.press('Escape');
          await sheet.waitFor({ state: 'detached', timeout: 10000 });
          await p.locator(SUBMIT).click();
          await p
            .locator('#import-saved-title', { hasText: /3\s*件を振り返り待ちに保存しました/ })
            .waitFor({ timeout: 20000 });
          const adds = fake.writes.filter((x) => x.key === 'POST /api/instruments');
          expectEq(adds.length, 1, `${tag} 銘柄の追加`);
          expectEq(
            JSON.stringify([adds[0]?.body.priceCurrency, adds[0]?.body.multiplier]),
            JSON.stringify(['JPY', 1]),
            `${tag} 株の既定で足す`,
          );
          expectEq(
            fake.posts.filter((b) => b.exit?.dateOnly === true && b.entries?.[0]?.day).length,
            3,
            `${tag} 日付だけの本文`,
          );
          await look(p, `${tag} 株を保存した後`, w, seen);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（株の約定履歴の日付だけの行・時・分なし・投信を数えない・追加する銘柄のシートの株の既定・日付だけの振り返り待ち 3 件を保存）`;
  });

  /** チャートの進み具合の題が窓の中で、下の帯に隠れていない（横の形でも最初の画面で気づける） */
  const cardInWindow = async (p, tag, h) => {
    const g = await p.evaluate(() => {
      const t = document.querySelector('.chartprog__title').getBoundingClientRect();
      const bar = document.querySelector('.fimport__savedbar').getBoundingClientRect();
      return { top: t.top, bottom: t.bottom, bar: bar.top };
    });
    if (h < 500 && (g.top < 0 || g.bottom > g.bar))
      throw new Error(`${tag}: 進み具合が下の帯に隠れる ${JSON.stringify(g)}`);
  };

  // IM11（#439・C130。AC-1〜AC-4・AC-7）: 取得元のある環境で 20 件を取り込む → 保存の後の画面でチャートを裏で作り始める（送るのは
  // ?auto=true で 1 本ずつ）。作っている間も ［答えを入れる］ は押せる・足の波が動く・動きを減らす設定では止まる → 画面を離れて
  // 一覧へ移っても続き、一覧の上の 1 行に進み具合・できた行から印が替わる → 終わると件数。幅 4 つ × ダーク / ライト
  await check('IM11', async () => {
    const seen = [];
    const made = {
      bars: { timeframe: '5m', count: 100, firstTime: 1, lastTime: 2 },
      doc: {},
    };
    for (const [w, h] of SIZES)
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme);
        const tag = `${w} ${theme}`;
        const puts = () => fake.barsRequests.filter((r) => r.method === 'PUT');
        const title = () => p.locator('.chartprog__title').textContent();
        const cardHeight = () =>
          p.evaluate(() =>
            Math.round(document.querySelector('.chartprog').getBoundingClientRect().height),
          );
        const waves = () =>
          p.evaluate(
            () =>
              document.getAnimations().filter((a) => a.animationName === 'chartprog-wave').length,
          );
        // n 件目の結果: 1・2 = 対応する銘柄が無い、3 = 待たせてからできる、4 = 取得の失敗、ほか = 対応する銘柄が無い
        const run = async () => {
          let release = () => {};
          const wait = new Promise((ok) => {
            release = ok;
          });
          const seenIds = [];
          fake.chartSources = true;
          fake.chartMakeFor = (id) => {
            if (!seenIds.includes(id)) seenIds.push(id);
            const n = seenIds.indexOf(id) + 1;
            if (n === 3) return { wait, ...made };
            return { reason: n === 4 ? 'unavailable' : 'noSymbol' };
          };
          await p.goto(`${base}/record/import`);
          await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
          await pickFiles(p, [csv('twenty.csv', pairs(20, 0))]);
          await p.locator(SUBMIT).waitFor({ timeout: 20000 });
          await p.locator(SUBMIT).click();
          await p.locator('.chartprog').waitFor({ timeout: 20000 });
          await p
            .locator('.chartprog__title', { hasText: '3 / 20 件' })
            .waitFor({ timeout: 10000 });
          return release;
        };
        try {
          let release = await run();
          expectEq(await title(), 'チャートを作っています 3 / 20 件', `${tag} 作っている間`);
          expectEq(puts().length, 3, `${tag} 1 本ずつ`);
          await settle(p);
          const high = await cardHeight();
          expectEq(
            puts().every((r) => r.auto === true),
            true,
            `${tag} 自動の印`,
          );
          expectEq(await p.locator(SUBMIT).isEnabled(), true, `${tag} 答えを入れるを押せる`);
          expectEq(
            await p.evaluate(() => document.activeElement?.id),
            'import-saved-title',
            `${tag} 保存の後のフォーカスは結果の見出し`,
          );
          await cardInWindow(p, tag, h);
          expectEq((await waves()) > 0, true, `${tag} 波`);
          await look(p, `${tag} チャートを作っている間`, w, seen);
          await shot(p, 'import-charts-making', w, h, theme);
          // 動きを止めて撮る前に確かめる（JS で止めた動きは CSS の animation: none でも残るため）
          await p.emulateMedia({ reducedMotion: 'reduce' });
          await p
            .waitForFunction(
              () => !document.getAnimations().some((a) => a.animationName === 'chartprog-wave'),
              null,
              { timeout: 5000 },
            )
            .catch(() => {
              throw new Error(`${tag}: 動きを減らす設定でも波が止まらない`);
            });
          await p.emulateMedia({ reducedMotion: 'no-preference' });
          release();
          await p
            .locator('.chartprog__title', { hasText: 'チャート 1 件できました' })
            .waitFor({ timeout: 20000 });
          expectEq(puts().length, 20, `${tag} 全件`);
          expectEq(await cardHeight(), high, `${tag} カードの高さ`);
          expectEq(
            ((await p.locator('.chartprog__text').textContent()) ?? '').replace(
              /^.*できました/,
              '',
            ),
            '18 件はアプリでは作れません1 件は取引を開くと作り直せます',
            `${tag} 内訳`,
          );
          await look(p, `${tag} チャートの結果`, w, seen);
          await shot(p, 'import-charts-done', w, h, theme);
          if (w === 360 || w === 1440) {
            // もう 1 回取り込み、作っている間に一覧へ移る
            fake.trades.length = 0;
            fake.barsRequests.length = 0;
            release = await run();
            // 動きのコマ（JS で止めた動きは残るので、この後の撮影に使わない回で撮る）
            if (opts.shots && w === 360) {
              for (let k = 0; k < 4; k++) {
                await p.evaluate((t) => {
                  for (const a of document.getAnimations()) {
                    if (a.effect?.getComputedTiming().iterations !== Infinity) continue;
                    a.pause();
                    a.currentTime = 1800 + t;
                  }
                }, k * 300);
                await p.screenshot({
                  path: join(opts.shots, `${w}x${h}-${theme}-import-charts-wave-${k + 1}.png`),
                });
              }
            }
            await p.locator('.fimport__savedbar .btn', { hasText: '閉じる' }).click();
            await p.waitForURL((u) => u.pathname !== '/record/import', { timeout: 10000 });
            await settle(p);
            if (await p.locator('.appbar__close').isVisible()) {
              await p.locator('.appbar__close').click();
              await settle(p);
            }
            await p.locator('.appnav__link[href="/trades"]').click();
            await p.locator('.chartline', { hasText: '3 / 20 件' }).waitFor({ timeout: 15000 });
            const marks = () => p.locator('.traderow__chart').count();
            const before = await marks();
            const line = await p
              .locator('.chartline__barfill')
              .evaluate((x) => x.getAttribute('width'));
            expectEq(line, '10', `${tag} 進み具合の線（2 / 20 件）`);
            await look(p, `${tag} 作っている間の一覧`, w, seen);
            await shot(p, 'trades-charts-making', w, h, theme);
            release();
            await p
              .locator('.chartline', { hasText: 'アプリで作れない 18 件' })
              .waitFor({ timeout: 20000 });
            expectEq((await marks()) > before, true, `${tag} できた行から印が付く`);
            await look(p, `${tag} 終わった後の一覧`, w, seen);
            await shot(p, 'trades-charts-done', w, h, theme);
            // 作れなかった件数を押すと、該当の行へ
            await p.locator('#trades-charts-failed').click();
            await settle(p);
            const at = await p.evaluate(() => {
              const el = document.activeElement;
              const b = el?.getBoundingClientRect();
              return {
                failed: el?.querySelector('.traderow__chart--failed') !== null,
                inside: b !== undefined && b.top >= 0 && b.bottom <= window.innerHeight,
              };
            });
            expectEq(JSON.stringify(at), '{"failed":true,"inside":true}', `${tag} 該当の行へ`);
            if (opts.shots) {
              await p.screenshot({
                path: join(opts.shots, `${w}x${h}-${theme}-trades-charts-found.png`),
              });
            }
          }
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（20 件を 1 本ずつ・波・動きを減らす設定・画面を移っても続く・一覧の進み具合と印・終わりの件数）`;
  });

  // IM12（#439・C130 の状態の一覧）: 全件できた・全件できなかった・間を空けて待っている・通信が切れて待っている・止まった →
  // ［続きを作る］ で同じ件数の続きから。時計は進めて待たない
  await check('IM12', async () => {
    const seen = [];
    const made = { bars: { timeframe: '5m', count: 100, firstTime: 1, lastTime: 2 }, doc: {} };
    for (const [w, h] of SIZES.filter(([x]) => x !== 390))
      for (const theme of THEMES)
        for (const kind of ['all', 'none', 'busy', 'offline']) {
          const { c, p, fake, errors } = await context(w, h, theme);
          const tag = `${w} ${theme} ${kind}`;
          const puts = () => fake.barsRequests.length;
          try {
            await p.clock.install();
            fake.chartSources = true;
            let n = 0;
            fake.chartMakeFor = () => {
              n++;
              if (kind === 'none') return { reason: 'unavailable' };
              return kind === 'busy' && n === 3 ? { reason: 'busy' } : made;
            };
            /** 時計を進めて、題か添えが text になるまで */
            const until = async (text) => {
              for (let i = 0; i < 40; i++) {
                if ((await p.locator('.chartprog__text', { hasText: text }).count()) > 0) return;
                await p.clock.runFor(3_000);
                await p.waitForTimeout(80);
              }
              throw new Error(
                `${tag}: 「${text}」にならない（${await p.locator('.chartprog__text').textContent()}）`,
              );
            };
            await p.goto(`${base}/record/import`);
            await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
            await pickFiles(p, [csv('five.csv', pairs(5, 9))]);
            await p.locator(SUBMIT).waitFor({ timeout: 20000 });
            await p.locator(SUBMIT).click();
            await p.locator('.chartprog').waitFor({ timeout: 20000 });
            if (kind === 'all') await until('チャート 5 件できました');
            if (kind === 'none') {
              await until('チャートは作れませんでした');
              await until('5 件は取引を開くと作り直せます');
            }
            if (kind === 'busy') await until('少し間を空けて、続きを作ります');
            if (kind === 'offline') {
              await until('2 / 5 件');
              fake.chartDown = true;
              await until('通信できません。つながると続けます');
            }
            await cardInWindow(p, tag, h);
            await look(p, tag, w, seen);
            await shot(p, `import-charts-${kind}`, w, h, theme);
            if (kind === 'busy') {
              await until('チャート 5 件できました');
              expectEq(puts(), 6, `${tag} 同じ取引をもう一度`);
            }
            if (kind === 'offline') {
              for (let i = 0; i < 12; i++) {
                await p.clock.runFor(30_000);
                await p.waitForTimeout(80);
              }
              await until('件はまだ作っていません');
              await look(p, `${tag} 止まった`, w, seen);
              await shot(p, 'import-charts-halted', w, h, theme);
              const before = puts();
              await p.clock.runFor(120_000);
              expectEq(puts(), before, `${tag} 止まったら送らない`);
              if (w === 360) {
                // 一覧からも続けられる
                await p.locator('.fimport__savedbar .btn', { hasText: '閉じる' }).click();
                await p.waitForURL((u) => u.pathname !== '/record/import', { timeout: 10000 });
                // 記録する画面が下にあれば閉じる（画面の移りの途中で押さない）
                for (let i = 0; i < 20; i++) {
                  await p.clock.runFor(500);
                  await p.waitForTimeout(100);
                  if (await p.locator('.appnav__link[href="/trades"]').isVisible()) break;
                  await p
                    .locator('.appbar__close')
                    .click({ timeout: 1000 })
                    .catch(() => {});
                }
                await p.locator('.appnav__link[href="/trades"]').click();
                await p.locator('#charts-resume').waitFor({ timeout: 15000 });
                await look(p, `${tag} 止まった一覧`, w, seen);
                await shot(p, 'trades-charts-halted', w, h, theme);
              }
              fake.chartDown = false;
              await p.locator('#charts-resume').click();
              if (w === 360) {
                for (let i = 0; i < 10; i++) {
                  await p.clock.runFor(3_000);
                  await p.waitForTimeout(80);
                  if (i === 0)
                    expectEq(
                      await p.evaluate(() => document.activeElement?.id),
                      'trades-charts',
                      `${tag} 続きを作るの後のフォーカス`,
                    );
                }
                expectEq(
                  await p.locator('.traderow__chart--made').count(),
                  5,
                  `${tag} 続きから全部`,
                );
              } else {
                await until('チャート 5 件できました');
                expectEq(
                  await p.evaluate(() => document.activeElement?.id),
                  'charts-progress-title',
                  `${tag} 続きを作るの後のフォーカス`,
                );
              }
            }
            expectEq(errors.length, 0, `${tag} ページのエラー`);
          } finally {
            await c.close();
          }
        }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（全件できた・全件できなかった・間を空ける・通信が切れた・止まった → 続きを作る）`;
  });

  // IM13（#439 の AC-2・AC-3）: 1 件目を作っている間に ［答えを入れる］ → 答えの画面は作っている枠（要求は増えない）→ 一覧から 4 件目を
  // 開くと作っている枠 → 1 件目が終わったら 4 件目を先に作る
  await check('IM13', async () => {
    const { c, p, fake, errors } = await context(390, 844, 'dark');
    try {
      const made = { bars: { timeframe: '5m', count: 100, firstTime: 1, lastTime: 2 }, doc: {} };
      const gates = [];
      fake.chartSources = true;
      fake.chartMakeFor = () => ({ wait: new Promise((ok) => gates.push(ok)), ...made });
      await p.goto(`${base}/record/import`);
      await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
      await pickFiles(p, [csv('five.csv', pairs(5, 9))]);
      await p.locator(SUBMIT).waitFor({ timeout: 20000 });
      await p.locator(SUBMIT).click();
      await p.locator('.chartprog').waitFor({ timeout: 20000 });
      const order = [...fake.trades]
        .sort((a, b) => a.record.exit.time - b.record.exit.time)
        .map((t) => t.id);
      const frame = '#answer-bars-request[aria-busy="true"]';
      await p.locator(SUBMIT).click();
      await p.waitForURL(`**/trades/${order[0]}/answer*`, { timeout: 10000 });
      await p.locator(frame).waitFor({ timeout: 10000 });
      expectEq(fake.barsRequests.length, 1, '1 件目は送り直さない');
      await p.locator('.appbar__close').click();
      await p.waitForURL((u) => !u.pathname.endsWith('/answer'), { timeout: 10000 });
      await settle(p);
      if (await p.locator('.appbar__close').isVisible()) {
        await p.locator('.appbar__close').click();
        await settle(p);
      }
      await p.locator('.appnav__link[href="/trades"]').click();
      await p.locator(`a.traderow[href="/trades/${order[3]}"]`).click();
      await p.locator('a', { hasText: '答えを入れる' }).first().click();
      await p.waitForURL(`**/trades/${order[3]}/answer*`, { timeout: 10000 });
      await p.locator(frame).waitFor({ timeout: 10000 });
      gates[0]();
      await p.waitForTimeout(500);
      expectEq(
        fake.barsRequests.map((r) => order.indexOf(r.id) + 1).join(),
        '1,4',
        '開いた取引を先に作る',
      );
      gates[1]();
      await p.locator('#answer-bars').waitFor({ timeout: 10000 });
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '作っている間に答えの画面へ進める・4 件目を開くと作っている枠が出て 1 → 4 の順に作る';
  });

  /** 足のシートの知らせと ［元に戻す］ が、スクロールせずに下の帯より上に見えるか（#450） */
  const undoInWindow = async (p, tag) => {
    const g = await p.evaluate(() => {
      const sheet = document.querySelector('dialog#import-legs-sheet[open]');
      const undo = sheet?.querySelector('.fimport__legnote button')?.getBoundingClientRect();
      const bar = sheet?.querySelector('.fimport__legactions')?.getBoundingClientRect();
      return undo
        ? { top: undo.top, bottom: undo.bottom, limit: Math.min(bar?.top ?? Infinity, innerHeight) }
        : null;
    });
    if (!g || g.top < 0 || g.bottom > g.limit + 0.5)
      throw new Error(`${tag}: ［元に戻す］ が見えない（${JSON.stringify(g)}）`);
  };

  // IM14（#450 の AC-4・E13）: 先に売りの足 2 本だけ保存したポジションの CSV → 札「一部記録済み」・最初は選んでいない・要約の 1 行 →
  // 足の札「記録済み」と ［分ける］ → 記録済みの足を分ける / 元に戻す / 記録の無い足を分けると、その足だけが選んだ状態で残る → 保存
  await check('IM14', async () => {
    const seen = [];
    const rows = new Set();
    const focus = new Set();
    for (const [w, h] of SIZES)
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme, {
          trades: [savedPosition('saved-sells', ['p36000', 'c38000'])],
        });
        const tag = `${w} ${theme}`;
        const submitText = async () => ((await p.locator(SUBMIT).textContent()) ?? '').trim();
        try {
          fake.instruments.push(FAKE_OPT_QRV);
          await p.goto(`${base}/record/import`);
          await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
          await pickFiles(p, FILES_OPT());
          // 記録済みの取引を読み終えるまでは、重なりがまだ分からない（主のボタンは押せない）
          await p.locator(`${SUBMIT}:not([disabled])`).waitFor({ timeout: 20000 });
          await p.locator('.fimport__summary .fimport__note').waitFor({ timeout: 20000 });
          expectEq(await submitText(), '取り込む（3 件）', `${tag} 主のボタン`);
          expectEq(
            ((await p.locator('.fimport__summary .fimport__note').textContent()) ?? '').trim(),
            '一部の足が記録済み 1 件 · 最初は選んでいません',
            `${tag} 要約の 1 行`,
          );
          const off = p.locator('.fimport__pos--off');
          expectEq(await off.count(), 1, `${tag} 選んでいないポジション`);
          expectEq(await off.locator('.fimport__check').isChecked(), false, `${tag} 選んだ印`);
          expectEq(
            (await p.locator('.fimport__pos .fimport__tag').allTextContents()).join(','),
            '一部記録済み',
            `${tag} 札`,
          );
          await look(p, `${tag} 一部記録済み`, w, seen);
          await buttonInWindow(p, tag);
          // 札は 1 行のまま行の中に収まり、名前・損益に重ならない（名前と同じ行か、次の行へ折れる）
          const g = await p.evaluate(() => {
            const row = document.querySelector('.fimport__pos--off');
            const box = (sel) => {
              const b = row.querySelector(sel).getBoundingClientRect();
              return { l: b.left, r: b.right, t: b.top, b: b.bottom };
            };
            const tagEl = row.querySelector('.fimport__tag');
            return {
              tag: box('.fimport__tag'),
              tagLines: tagEl.getClientRects().length,
              tagHeight: tagEl.getBoundingClientRect().height,
              line: Number.parseFloat(getComputedStyle(tagEl).lineHeight),
              name: box('.fimport__name'),
              pnl: box('.fimport__pnl'),
            };
          });
          const hit = (a, b) =>
            a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
          if (hit(g.tag, g.name) || hit(g.tag, g.pnl) || hit(g.name, g.pnl))
            throw new Error(`${tag}: 札・名前・損益が重なる（${JSON.stringify(g)}）`);
          if (g.tagLines !== 1 || g.tagHeight > g.line * 1.8)
            throw new Error(`${tag}: 札が中で折れる（${JSON.stringify(g)}）`);
          rows.add(`${w} ${g.tag.t < g.name.b ? '名前の横' : '名前の下'}`);
          await shot(p, 'import-overlap', w, h, theme);
          // 足のシート: 記録済みの札は売りの 2 本だけ・［分ける］ は 2 本目から
          await off.locator('.fimport__legs').click();
          const sheet = p.locator('dialog#import-legs-sheet[open]');
          await sheet.waitFor({ timeout: 10000 });
          expectEq(await sheet.locator('.fimport__leg').count(), 3, `${tag} 足の行`);
          const marks = () =>
            sheet
              .locator('.fimport__leg')
              .evaluateAll((els) =>
                els.map((e) => e.querySelector('.fimport__tag')?.textContent ?? '-').join(','),
              );
          expectEq(await marks(), '記録済み,-,記録済み', `${tag} 足の札`);
          expectEq(await sheet.locator('.fimport__split').count(), 2, `${tag} ［分ける］ の数`);
          await look(p, `${tag} 足のシート（記録済み）`, w, seen);
          await shot(p, 'import-overlap-legs', w, h, theme);
          // 記録済みの足を分ける → その足は記録済みで外れ、残りは一部記録済みのまま
          await sheet.getByRole('button', { name: /C 38,000 .*別のポジションに分ける/ }).click();
          await sheet
            .getByText('足 1 本を分けました。記録済みなので取り込みません')
            .waitFor({ timeout: 10000 });
          expectEq(await marks(), '記録済み,-', `${tag} 分けた後の足の札`);
          expectEq(await submitText(), '取り込む（3 件）', `${tag} 分けた後の主のボタン`);
          await undoInWindow(p, tag);
          await look(p, `${tag} 記録済みの足を分けた後`, w, seen);
          await shot(p, 'import-overlap-split', w, h, theme);
          await sheet.getByRole('button', { name: '元に戻す' }).click();
          await p.waitForFunction(
            () =>
              document.querySelectorAll('dialog#import-legs-sheet[open] .fimport__leg').length ===
              3,
            null,
            { timeout: 10000 },
          );
          // 記録の無い足を分ける → 残りの 2 本は記録済みで外れ、分けた足だけが選んだ状態で残る
          await sheet.getByRole('button', { name: /P 35,000 .*別のポジションに分ける/ }).click();
          await p.getByText('取り込む（4 件）').first().waitFor({ timeout: 10000 });
          await settle(p);
          // シートは分けた側を見せ、知らせと ［元に戻す］ が残る。フォーカスは見出し
          const note = '足 1 本を分けました。残りの足は記録済みなので取り込みません';
          const kept = async (what) => {
            expectEq(await sheet.locator('.fimport__leg').count(), 1, `${tag} ${what}の足の行`);
            expectEq(
              ((await sheet.locator('[role="status"]').textContent()) ?? '').trim(),
              note,
              `${tag} ${what}の知らせ`,
            );
            expectEq(
              await p.evaluate(() => document.activeElement?.id ?? ''),
              'import-legs-sheet-title',
              `${tag} ${what}のフォーカス`,
            );
          };
          await kept('残りが記録済み');
          await undoInWindow(p, tag);
          await look(p, `${tag} 残りが記録済みの足のシート`, w, seen);
          await shot(p, 'import-overlap-rest', w, h, theme);
          // ［元に戻す］ → 元のポジション（足 3 本）のシートに戻る。もう一度分けて閉じる
          await sheet.getByRole('button', { name: '元に戻す' }).click();
          await p.getByText('取り込む（3 件）').first().waitFor({ timeout: 10000 });
          await settle(p);
          expectEq(await marks(), '記録済み,-,記録済み', `${tag} 元に戻した後の足の札`);
          await sheet.getByRole('button', { name: /P 35,000 .*別のポジションに分ける/ }).click();
          await p.getByText('取り込む（4 件）').first().waitFor({ timeout: 10000 });
          await settle(p);
          await kept('もう一度分けた後');
          await p.keyboard.press('Escape');
          await sheet.waitFor({ state: 'detached', timeout: 10000 });
          await settle(p);
          expectEq(await p.locator('.fimport__pos .fimport__tag').count(), 0, `${tag} 札なし`);
          expectEq(await p.locator('.fimport__pos--off').count(), 0, `${tag} すべて選んだ状態`);
          focus.add(
            await p.evaluate(() => {
              const a = document.activeElement;
              return a?.classList.contains('fimport__legs') ? '足のボタン' : a?.tagName;
            }),
          );
          expectEq([...focus].join(), '足のボタン', `${tag} シートを閉じた後のフォーカス`);
          await look(p, `${tag} 記録の無い足を分けた後`, w, seen);
          await shot(p, 'import-overlap-kept', w, h, theme);
          await p.locator(SUBMIT).click();
          await p
            .locator('#import-saved-title', { hasText: /4\s*件を振り返り待ちに保存しました/ })
            .waitFor({ timeout: 20000 });
          expectEq(
            fake.trades
              .filter((t) => t.id !== 'saved-sells' && Array.isArray(t.record.legs))
              .map((t) => t.record.legs.map((l) => l.strike).join('+'))
              .sort()
              .join(','),
            '35000,35500+34500',
            `${tag} 保存した足`,
          );
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（一部記録済みの行・足のシート・分けた後）。札は ${[...rows].join(' / ')}。記録の無い足を分けた後もシート・知らせ・［元に戻す］ が残り、閉じると足のボタンへ`;
  });

  // IM16（#456）: 口座 B に取り込んだ CSV を、口座 1 でもう一度選ぶ → 一覧に残り、札「別の口座に記録済み」・どれも最初は選んでいない
  await check('IM16', async () => {
    const seen = [];
    for (const [w, h] of SIZES)
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme, {});
        const tag = `${w} ${theme}`;
        try {
          fake.instruments.push(FAKE_OPT_QRV);
          setAccounts(fake, ACCOUNTS_2);
          const open = async (name) => {
            await p.goto(`${base}/record/import`);
            await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
            await pickFiles(p, FILES_OPT());
            await p.locator('#import-submit').waitFor({ timeout: 20000 });
            // 項目の全面に透明の radio が重なる（文字は押せない）
            await p.getByRole('radio', { name, exact: true }).click();
            await settle(p);
          };
          await open('口座 B');
          await p.locator(`${SUBMIT}:not([disabled])`).click();
          await p.locator('#import-saved-title').waitFor({ timeout: 20000 });
          const n = fake.trades.filter((t) => t.record.accountId === 'acc-b').length;
          // 最後に使った口座 B が選ばれていて 0 件 → その画面にも口座の欄があり、口座 1 に替えると一覧が出る
          await open('口座 B');
          expectEq(await p.locator('.fimport__day').count(), 0, `${tag} 口座 B は 0 件`);
          await look(p, `${tag} 0 件と口座の欄`, w, seen);
          await shot(p, 'import-elsewhere-empty', w, h, theme);
          await p.getByRole('radio', { name: '口座 1', exact: true }).click();
          await settle(p);
          expectEq(
            await p.evaluate(() => document.activeElement?.tagName !== 'BODY'),
            true,
            `${tag} フォーカスが残る`,
          );
          await p.locator('.fimport__summary .fimport__note').waitFor({ timeout: 20000 });
          expectEq(
            ((await p.locator('.fimport__summary .fimport__note').textContent()) ?? '').trim(),
            `別の口座に記録済み ${n} 件 · 最初は選んでいません`,
            `${tag} 要約の 1 行`,
          );
          const tags = await p.locator('.fimport__rowhead .fimport__tag').allTextContents();
          expectEq(tags.filter((x) => x === '別の口座に記録済み').length, n, `${tag} 札の数`);
          expectEq(await p.locator('.fimport__check:checked').count(), 0, `${tag} 選んだ数`);
          await look(p, `${tag} 別の口座に記録済み`, w, seen);
          await shot(p, 'import-elsewhere', w, h, theme);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（別の口座に記録済み。取引とポジションの行）`;
  });

  // IM15（#450）: 前のまとめ方（足 5 本を 1 件）で保存済みの CSV をもう一度選ぶ → すべて記録済みで取り込む 0 件
  await check('IM15', async () => {
    const seen = [];
    for (const [w, h] of SIZES)
      for (const theme of THEMES) {
        const { c, p, fake, errors } = await context(w, h, theme, {
          trades: [savedPosition('saved-all', Object.keys(OPT_LEGS))],
        });
        const tag = `${w} ${theme}`;
        try {
          fake.instruments.push(FAKE_OPT_QRV);
          await p.goto(`${base}/record/import`);
          await p.locator('#import-file').waitFor({ state: 'attached', timeout: 15000 });
          const [mixed, later] = FILES_OPT(0);
          await pickFiles(p, [mixed, later]);
          await p.locator('.fimport__done').waitFor({ timeout: 20000 });
          await p.getByText('取り込める取引はありません').first().waitFor();
          const text = (await p.locator('.fimport__done').textContent()) ?? '';
          if (!text.includes('記録済み')) throw new Error(`${tag}: 0 件の理由「${text}」`);
          expectEq(await p.locator('.fimport__pos').count(), 0, `${tag} ポジションの行`);
          await buttonInWindow(p, tag);
          await look(p, `${tag} すべて記録済み`, w, seen);
          await shot(p, 'import-all-recorded', w, h, theme);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（すべて記録済みの 0 件）`;
  });
}
