import { join } from 'node:path';
import {
  expectPoll,
  expectPollAsync,
  FORM_SIZES,
  measure,
  opts,
  PAGES,
  SHEET_PATHS,
  SIZES,
  settle,
  setupContext,
  TAP,
  waitReady,
} from '../base.mjs';
import { installFakeApi, PENDING_TRADES, REVIEW_STREAK } from '../fixtures.mjs';
import { seg, sheetBox, toReview } from '../helpers.mjs';

/**
 * 画面の検査の単位「画面の形」（#134。ui-guidelines 9.5・9.10）: 形（縦・横・広い）とナビの段（下のタブ・レール・サイドバー）が
 * 窓の大きさで決まり、ナビがちょうど 1 つ・当たり 44px・安全域の内側・横スクロール 0px。キーボードの開閉（高さだけ）で形が
 * 替わらず、向きを変えたら替わる。横と広いの 5 つの窓（FORM_SIZES）は全部の単位に足すと全体の時間が 2 倍になるので、
 * ここで全部の画面を 1 テーマで測る（縦の窓は今までの単位が測る）
 */
export const id = 'forms';
export const title = '画面の形';

/** 窓 → 期待する形とナビの段（Issue #134 の例の表） */
const EXPECT = {
  '360x780': ['compact', 'tabs'],
  '390x844': ['compact', 'tabs'],
  '768x1024': ['compact', 'tabs'],
  '844x390': ['landscape', 'rail'],
  '932x430': ['landscape', 'rail'],
  '1024x768': ['wide', 'rail'],
  '1280x800': ['wide', 'sidebar'],
  '1280x600': ['wide', 'sidebar'],
  '1440x900': ['wide', 'sidebar'],
  // 境目の両側（9.10）
  '1023x768': ['compact', 'tabs'],
  '1279x800': ['wide', 'rail'],
  '844x499': ['landscape', 'rail'],
  '844x500': ['compact', 'tabs'],
  '1024x499': ['landscape', 'rail'],
  '1024x500': ['wide', 'rail'],
};
/** レール・サイドバーの幅（左の安全域 0 のとき） */
const NAV_W = { landscape: { rail: 60 }, wide: { rail: 72, sidebar: 232 } };

const TAB_ROOTS = [
  ['/', 'ホーム', '/'],
  ['/trades', '取引', '/trades'],
  ['/review', '振り返り', '/review'],
  ['/settings', '設定', '/settings'],
];

/** 形の属性・見えているナビ（数・名前・現在の印・左の列の幅） */
function navState(page) {
  return page.evaluate(() => {
    const d = document.documentElement;
    const shown = [...document.querySelectorAll('nav.appnav')].filter((n) => {
      const r = n.getBoundingClientRect();
      const cs = getComputedStyle(n);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && n.checkVisibility();
    });
    const nav = shown[0];
    const head = document.querySelector('.apphead')?.getBoundingClientRect();
    return {
      form: d.getAttribute('data-form'),
      nav: d.getAttribute('data-nav'),
      count: shown.length,
      name: nav?.getAttribute('aria-label') ?? null,
      current: nav
        ? [...nav.querySelectorAll('a[aria-current="page"]')].map((a) => a.getAttribute('href'))
        : [],
      // 面を塗ったタブ（開いているタブの形。#351・設計書 C101）: 面の要素の塗りの濃さが 0 でない・つまみが塗られている
      filled: nav
        ? [...nav.querySelectorAll('a.appnav__link')]
            .filter((a) =>
              [...a.querySelectorAll('.icon__solid, .icon__dot')].some((e) => {
                const cs = getComputedStyle(e);
                return cs.fill !== 'none' && Number(cs.fillOpacity) > 0;
              }),
            )
            .map((a) => a.getAttribute('href'))
        : [],
      headLeft: head ? head.left : null,
      headRight: head ? head.right : null,
      navBottom: nav ? nav.getBoundingClientRect().bottom : null,
      vh: window.innerHeight,
      sticky: [...document.querySelectorAll('.appbar')].some(
        (b) => getComputedStyle(b).position === 'sticky' && b.getBoundingClientRect().height > 0,
      ),
    };
  });
}

async function newPage(browser, signedIn, w, h, theme = 'dark', init) {
  const c = await browser.newContext({
    viewport: { width: w, height: h },
    ...(signedIn ? { storageState: signedIn } : {}),
    reducedMotion: 'reduce',
    hasTouch: w < 720 || h < 500,
  });
  await setupContext(c, theme);
  if (init) await c.addInitScript(init);
  const fake = await installFakeApi(c);
  const p = await c.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  return { c, p, errors, fake };
}

/** 縦・横・広いの左の列（.apphead）の期待の幅（左の安全域 0） */
function expectNav(s, key) {
  const [form, nav] = EXPECT[key];
  const bad = [];
  if (s.form !== form || s.nav !== nav) bad.push(`属性 ${s.form}/${s.nav}（期待 ${form}/${nav}）`);
  if (s.count !== 1) bad.push(`見えるナビ ${s.count} 個`);
  if (s.name !== 'メイン') bad.push(`ナビの名前 ${s.name}`);
  if (form === 'compact') {
    if (s.navBottom === null || Math.abs(s.navBottom - s.vh) > 1)
      bad.push(`下のタブが下の端に無い（${s.navBottom}/${s.vh}）`);
  } else {
    const wd = NAV_W[form][nav];
    if (s.headLeft === null || Math.abs(s.headLeft) > 1 || Math.abs(s.headRight - wd) > 1)
      bad.push(`左の列 ${s.headLeft}〜${s.headRight}（期待 0〜${wd}）`);
    if (s.sticky) bad.push('上に貼り付く帯がある');
  }
  return bad;
}

/** 1 つの画面を測り、外れを bad に足す（測った画面の数 1 を返す） */
async function measurePage(p, pg, w, h, bad) {
  await p.goto(base_ + pg.path);
  await waitReady(p, pg.h1);
  if (pg.wait) await p.locator(pg.wait).first().waitFor({ timeout: 15000 });
  await p.mouse.move(0, 0);
  await settle(p);
  const m = await measure(p, true, TAP);
  const where = `${w}x${h} ${pg.path}`;
  if (m.h > 0) bad.push(`${where}: 横スクロール ${m.h}px`);
  for (const x of m.small) bad.push(`${where}: 当たり ${x}`);
  for (const x of m.clipped) bad.push(`${where}: はみ出し ${x}`);
  // ナビがちょうど 1 つ（全画面のシートの間は横 0・広い 1、入口の画面は 0。AC-5。レビュー S2）
  const s = await navState(p);
  const form = EXPECT[`${w}x${h}`][0];
  const want =
    pg.path === '/login' ? 0 : SHEET_PATHS(pg.path.split('?')[0]) ? (form === 'wide' ? 1 : 0) : 1;
  if (s.count !== want) bad.push(`${where}: 見えるナビ ${s.count} 個（期待 ${want}）`);
  if (want === 1 && s.name !== 'メイン') bad.push(`${where}: ナビの名前 ${s.name}`);
  // 入口の画面は行き先の列が無いので、中身は窓の中央（列の分をずらさない）
  if (pg.path === '/login') {
    const off = await p.evaluate(() => {
      const r = document.querySelector('main')?.getBoundingClientRect();
      return r ? r.left - (document.documentElement.clientWidth - r.right) : 0;
    });
    if (Math.abs(off) > 1) bad.push(`${where}: 中央からずれる ${Math.round(off)}px`);
  }
  if (opts.shots)
    await p.screenshot({
      path: join(
        opts.shots,
        `${w}x${h}-dark-form-${pg.path === '/' ? 'home' : pg.path.slice(1).replace(/\//g, '-')}.png`,
      ),
    });
  return 1;
}

/** 開発サーバーの URL（measurePage が使う） */
let base_ = '';

/** 2 列の右の列と左の列の位置（記録する・編集。#135） */
function twoCols(page, prefix) {
  return page.evaluate((pre) => {
    const r = (q) => {
      const e = document.querySelector(q);
      if (!e) return null;
      const b = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      if (b.width === 0 || b.height === 0 || cs.display === 'none') return null;
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
    };
    return {
      fields: r(`form.record .record__fields`),
      bar: r(`form.record > .record__submit--bar`),
      verdict: r(`#${pre}-aside-verdict-title`),
      card: r(`.record__aside .verdict`),
      submit: r(`#${pre}-submit`),
      line: r(`#${pre}-verdict-line`),
      vh: window.innerHeight,
      vw: document.documentElement.clientWidth,
      over: document.documentElement.scrollWidth - window.innerWidth,
    };
  }, prefix);
}

export async function flows(kit) {
  const { browser, base, signedIn, check, expectEq } = kit;
  base_ = base;

  // FF1（AC-4・5・6・7・14）: 9 つの窓 × タブの根 4 つで、形の属性・ナビがちょうど 1 つ・名前「メイン」・現在の印が今のタブ
  // 1 つ・アイコンの面を塗ったタブが今のタブ 1 つ（#351）・縦は下の端・横と広いは左の列の幅・上に貼り付く帯なし。記録する画面は縦と横でナビ 0・広いで 1（［＋ 記録する］ が選択中）
  await check('FF1', async () => {
    const out = [];
    for (const [w, h] of [...SIZES, ...FORM_SIZES]) {
      const key = `${w}x${h}`;
      const { c, p, errors } = await newPage(browser, signedIn, w, h);
      try {
        for (const [path, h1, href] of TAB_ROOTS) {
          await p.goto(base + path);
          await waitReady(p, h1);
          await settle(p);
          const s = await navState(p);
          const bad = expectNav(s, key);
          if (s.current.length !== 1 || s.current[0] !== href)
            bad.push(`現在の印 ${s.current.join(',')}`);
          // 開いているタブだけアイコンの面を塗る（下のタブ・レール・サイドバーで同じ。#351 の AC-1）
          if (s.filled.length !== 1 || s.filled[0] !== href)
            bad.push(`面を塗ったタブ ${s.filled.join(',') || 'なし'}`);
          if (bad.length > 0) throw new Error(`${key} ${path}: ${bad.join(' / ')}`);
          if (opts.shots && path === '/')
            await p.screenshot({ path: join(opts.shots, `${key}-dark-form-home.png`) });
        }
        await p.goto(`${base}/record`);
        await waitReady(p, '記録する');
        await settle(p);
        const s = await navState(p);
        const want = EXPECT[key][0] === 'wide' ? 1 : 0;
        if (s.count !== want)
          throw new Error(`${key} /record: 見えるナビ ${s.count} 個（期待 ${want}）`);
        // 記録する画面の間は開いているタブが無い = どのタブも塗らない（#351）
        if (s.filled.length !== 0)
          throw new Error(`${key} /record: 面を塗ったタブ ${s.filled.join(',')}`);
        if (want === 1 && !(s.current.length === 1 && s.current[0] === '/record'))
          throw new Error(
            `${key} /record: ［＋ 記録する］ が選択中でない（${s.current.join(',')}）`,
          );
        if (opts.shots)
          await p.screenshot({ path: join(opts.shots, `${key}-dark-form-record.png`) });
        expectEq(errors.length, 0, `${key} のページのエラー`);
        out.push(`${key} ${s.form}/${s.nav}`);
      } finally {
        await c.close();
      }
    }
    return out.join('・');
  });

  // FF2（AC-5・8・9）: 横と広いの 5 つの窓 × 全部の画面で、横スクロール 0px・押せるものの当たり 44px・部品のはみ出し 0・ナビの数
  await check('FF2', async () => {
    const out = [];
    const bad = [];
    for (const [w, h] of FORM_SIZES) {
      const { c, p, errors } = await newPage(browser, signedIn, w, h);
      try {
        let n = 0;
        for (const pg of PAGES) {
          // ログインの画面はログインしていない文脈で開く（ログイン済みは戻り先へ置き換わる）
          const login = pg.path === '/login' ? await newPage(browser, undefined, w, h) : null;
          const q = login ? login.p : p;
          try {
            n += await measurePage(q, pg, w, h, bad);
          } finally {
            await login?.c.close();
          }
        }
        for (const e of errors) bad.push(`${w}x${h}: ページのエラー ${e}`);
        out.push(`${w}x${h} ${n} 画面`);
      } finally {
        await c.close();
      }
    }
    for (const x of bad) console.log(`    ${x}`);
    if (bad.length > 0) throw new Error(`${bad.length} 件: ${bad.slice(0, 8).join(' / ')}`);
    return `${out.join('・')}: 横スクロール 0・当たり 44 未満 0・はみ出し 0`;
  });

  // FF3（AC-10）: 安全域を差し替えた横の窓（左 47・右 47・下 21）で、ナビ・上の題の行・記録する画面の帯の押せるものが安全域の内側
  await check('FF3', async () => {
    const out = [];
    const put = () => {
      const add = () => {
        const st = document.createElement('style');
        st.textContent =
          ':root:root{--safe-top:0px;--safe-bottom:21px;--safe-left:47px;--safe-right:47px}';
        document.head.append(st);
      };
      if (document.head) add();
      else document.addEventListener('DOMContentLoaded', add);
    };
    for (const [w, h] of [
      [844, 390],
      [932, 430],
    ]) {
      const { c, p } = await newPage(browser, signedIn, w, h, 'dark', put);
      try {
        for (const [path, h1] of [
          ['/', 'ホーム'],
          ['/trades', '取引'],
          ['/settings', '設定'],
          ['/trades/x-d1', 'US30 · L'],
          ['/record', '記録する'],
        ]) {
          await p.goto(base + path);
          await waitReady(p, h1);
          if (path === '/record') await toReview(p);
          await settle(p);
          const r = await p.evaluate(() => {
            const vw = document.documentElement.clientWidth;
            const vh = window.innerHeight;
            const bad = [];
            const sel =
              '.appnav a, #chat-open, .appbar a, .appbar button, .record__submit--bar button';
            for (const el of document.querySelectorAll(sel)) {
              const b = el.getBoundingClientRect();
              if (b.width === 0 || b.height === 0) continue;
              if (getComputedStyle(el).visibility === 'hidden') continue;
              if (b.left < 47 - 0.5 || b.right > vw - 47 + 0.5 || b.bottom > vh - 21 + 0.5) {
                const name = (el.getAttribute('aria-label') || el.textContent || '').trim();
                bad.push(
                  `${name.slice(0, 10)} ${Math.round(b.left)},${Math.round(b.top)}〜${Math.round(b.right)},${Math.round(b.bottom)}`,
                );
              }
            }
            const head = document.querySelector('.apphead');
            const hr = head?.getBoundingClientRect();
            const shown = head && getComputedStyle(head).display !== 'contents';
            return { bad, headLeft: shown ? hr.left : 0 };
          });
          if (r.bad.length > 0)
            throw new Error(`${w}x${h} ${path}: 安全域に重なる ${r.bad.join(' / ')}`);
          // 列の面は左の端まで敷く
          if (Math.abs(r.headLeft) > 1)
            throw new Error(`${w}x${h} ${path}: 列が左の端から ${r.headLeft}px`);
          if (opts.shots)
            await p.screenshot({
              path: join(
                opts.shots,
                `${w}x${h}-dark-safe-${path === '/' ? 'home' : path.slice(1).replace(/\//g, '-')}.png`,
              ),
            });
        }
        out.push(`${w}x${h}`);
      } finally {
        await c.close();
      }
    }
    return `${out.join('・')} × 5 画面: 押せるものは安全域（左 47・右 47・下 21）の内側、列の面は左の端から`;
  });

  // FF4（AC-11・9.10）: 欄にフォーカスしたまま高さだけを縮める（キーボードの開閉）と形の属性が替わらず、フォーカスした欄が
  // 同じ要素のまま
  await check('FF4', async () => {
    const out = [];
    for (const [[w, h], h2, form] of [
      [[1280, 800], 450, 'wide'],
      [[690, 830], 480, 'compact'],
    ]) {
      const { c, p } = await newPage(browser, signedIn, w, h);
      try {
        await p.goto(`${base}/record`);
        await waitReady(p, '記録する');
        await toReview(p);
        await p.locator('#record-lc').click();
        await p.locator('#record-lc').fill('100.5');
        await p.evaluate(() => {
          window.__ff4 = document.activeElement;
        });
        expectEq(await navState(p).then((s) => s.form), form, `${w}x${h} の形`);
        await p.setViewportSize({ width: w, height: h2 });
        await settle(p);
        await p.waitForTimeout(300);
        const r = await p.evaluate(() => ({
          form: document.documentElement.getAttribute('data-form'),
          same: document.activeElement === window.__ff4,
          value: document.activeElement?.value,
        }));
        expectEq(r.form, form, `${w}x${h2}（縮めた後）の形`);
        expectEq(r.same, true, `${w}x${h2} のフォーカスした欄が同じ要素`);
        expectEq(r.value, '100.5', `${w}x${h2} の欄の値`);
        out.push(`${w}x${h} → ${w}x${h2} ${form} のまま`);
      } finally {
        await c.close();
      }
    }
    return out.join('・');
  });

  // FF5（AC-12・KEEP-5）: 欄にフォーカスしたまま向きを変える（390×844 → 844×390 → 390×844）と形が替わり、欄の値とフォーカスが残る
  await check('FF5', async () => {
    const { c, p } = await newPage(browser, signedIn, 390, 844);
    try {
      await p.goto(`${base}/record`);
      await waitReady(p, '記録する');
      await toReview(p);
      await p.locator('#record-lc').click();
      await p.locator('#record-lc').fill('100.5');
      await p.evaluate(() => {
        window.__ff5 = document.activeElement;
      });
      const steps = [];
      for (const [w, h, form] of [
        [844, 390, 'landscape'],
        [390, 844, 'compact'],
      ]) {
        await p.setViewportSize({ width: w, height: h });
        await settle(p);
        await p.waitForTimeout(300);
        const r = await p.evaluate(() => ({
          form: document.documentElement.getAttribute('data-form'),
          same: document.activeElement === window.__ff5,
          value: document.activeElement?.value,
          over: document.documentElement.scrollWidth - window.innerWidth,
        }));
        expectEq(r.form, form, `${w}x${h} の形`);
        expectEq(r.same, true, `${w}x${h} のフォーカスした欄が同じ要素`);
        expectEq(r.value, '100.5', `${w}x${h} の欄の値`);
        expectEq(r.over <= 0, true, `${w}x${h} の横スクロール`);
        steps.push(`${w}x${h} ${form}`);
      }
      return `390x844 → ${steps.join(' → ')}（欄の値とフォーカスが残る）`;
    } finally {
      await c.close();
    }
  });

  // FF6（AC-13）: 下のシートの見せ方が形に従う（属性は殻が書く）: 横 = 右のパネル（左端が窓の右半分）、広い = 入力は中央の
  // ダイアログ（左右の空きの差 1px 以内）
  await check('FF6', async () => {
    const out = [];
    for (const [w, h, form] of [
      [844, 390, 'landscape'],
      [1440, 900, 'wide'],
    ]) {
      const { c, p } = await newPage(browser, signedIn, w, h);
      try {
        await p.goto(`${base}/settings/accounts`);
        await waitReady(p, '口座');
        await p.locator('.setrow').first().waitFor({ timeout: 15000 });
        await p.locator('#settings-account-add').click();
        await p.locator('#settings-account-sheet[open]').waitFor({ timeout: 5000 });
        await settle(p);
        const r = await sheetBox(p, '#settings-account-sheet[open]');
        if (!r) throw new Error(`${w}x${h}: シートが無い`);
        expectEq(r.form, form, `${w}x${h} の形`);
        if (form === 'landscape' && r.left < r.vw / 2)
          throw new Error(`${w}x${h}: 右のパネルでない（左端 ${Math.round(r.left)}px）`);
        if (form === 'wide' && Math.abs(r.left - (r.vw - r.right)) > 1)
          throw new Error(
            `${w}x${h}: 中央でない（左 ${Math.round(r.left)}・右 ${Math.round(r.vw - r.right)}）`,
          );
        if (opts.shots)
          await p.screenshot({ path: join(opts.shots, `${w}x${h}-dark-form-sheet.png`) });
        out.push(`${w}x${h} ${form === 'wide' ? '中央' : '右のパネル'} ${Math.round(r.width)}px`);
      } finally {
        await c.close();
      }
    }
    return out.join('・');
  });

  // FF7（9.10）: 境目の両側（幅 1023 / 1024・1279 / 1280、高さ 499 / 500）で形の属性が例の表のとおり・ナビがちょうど 1 つ
  await check('FF7', async () => {
    const out = [];
    for (const key of [
      '1023x768',
      '1024x768',
      '1279x800',
      '1280x800',
      '844x499',
      '844x500',
      '1024x499',
      '1024x500',
    ]) {
      const [w, h] = key.split('x').map(Number);
      const { c, p } = await newPage(browser, signedIn, w, h);
      try {
        await p.goto(`${base}/trades`);
        await waitReady(p, '取引');
        await settle(p);
        const bad = expectNav(await navState(p), key);
        if (bad.length > 0) throw new Error(`${key}: ${bad.join(' / ')}`);
        out.push(`${key} ${EXPECT[key].join('/')}`);
      } finally {
        await c.close();
      }
    }
    return out.join('・');
  });

  // FF8（#135 AC-1・AC-2）: 横・広いの記録する画面の 2 段目と編集の画面は 2 列（判定のカードと ［記録する］ / ［保存］ が欄の右・
  // 開いた直後に窓の中）。縦は右の列が見えず、下の帯の判定の 1 行のまま
  await check('FF8', async () => {
    const out = [];
    const bad = [];
    for (const [w, h] of [
      [844, 390],
      [932, 430],
      [1280, 800],
      [1440, 900],
      [390, 844],
      [768, 1024],
    ]) {
      const { c, p, errors } = await newPage(browser, signedIn, w, h);
      try {
        for (const [path, h1, pre] of [
          ['/record', '記録する', 'record'],
          ['/trades/x-d1/edit', '取引を編集', 'edit'],
        ]) {
          await p.goto(base + path);
          await waitReady(p, h1);
          if (pre === 'record') await toReview(p);
          await settle(p);
          const g = await twoCols(p, pre);
          const where = `${w}x${h} ${path}`;
          if (g.over > 0) bad.push(`${where}: 横スクロール ${g.over}px`);
          const two = w > h;
          if (two) {
            if (!g.card || !g.submit || !g.fields) {
              bad.push(`${where}: 右の列が無い`);
              continue;
            }
            if (g.card.left < g.fields.right - 0.5)
              bad.push(
                `${where}: 判定のカードが欄の右に無い（${g.card.left} < ${g.fields.right}）`,
              );
            if (g.verdict.top < 0 || g.verdict.bottom > g.vh)
              bad.push(`${where}: 判定の見出しが窓の外`);
            if (g.submit.bottom > g.vh + 0.5 || g.submit.top < 0)
              bad.push(`${where}: ボタンが窓の外（${Math.round(g.submit.bottom)}/${g.vh}）`);
            if (g.line) bad.push(`${where}: 判定の 1 行が見える`);
          } else {
            if (g.card) bad.push(`${where}: 縦なのに右の列の判定のカードが見える`);
            if (!g.line) bad.push(`${where}: 縦の判定の 1 行が無い`);
          }
          if (opts.shots)
            await p.screenshot({
              path: join(opts.shots, `${w}x${h}-dark-form-2col-${pre}.png`),
            });
        }
        for (const e of errors) bad.push(`${w}x${h}: ページのエラー ${e}`);
        out.push(`${w}x${h} ${w > h ? '2 列' : '1 列'}`);
      } finally {
        await c.close();
      }
    }
    for (const x of bad) console.log(`    ${x}`);
    if (bad.length > 0) throw new Error(`${bad.length} 件: ${bad.slice(0, 6).join(' / ')}`);
    return out.join('・');
  });

  // FF9（#135 AC-3〜AC-6）: 横・広いの取引のタブは一覧と詳細の分割。/trades の右は先頭の取引、行を押すと右だけ替わり（一覧の
  // 位置・履歴の深さは 1 列と同じ）、フォーカスは詳細の見出し。縦に替えると詳細だけ（‹ 取引）
  await check('FF9', async () => {
    const out = [];
    for (const [w, h] of [
      [1440, 900],
      [844, 390],
    ]) {
      const { c, p, errors } = await newPage(browser, signedIn, w, h);
      try {
        const st = () =>
          p.evaluate(() => {
            const list = document.querySelector('.split__list')?.getBoundingClientRect();
            const pane = document.querySelector('.split__detail');
            const pr = pane?.getBoundingClientRect();
            const cur = [...document.querySelectorAll('a.traderow[aria-current="true"]')].map((a) =>
              a.getAttribute('href'),
            );
            return {
              path: location.pathname,
              len: history.length,
              depth: history.state?.appDepth ?? null,
              y: Math.round(window.scrollY),
              split: !!pane,
              listRight: list?.right ?? null,
              paneLeft: pr?.left ?? null,
              title: pane?.querySelector('h1')?.textContent ?? null,
              back: !!pane?.querySelector('.appbar__back'),
              focus:
                document.activeElement?.closest?.('[data-pane="detail"]') !== null &&
                document.activeElement?.tagName === 'H1',
              cur,
              over: document.documentElement.scrollWidth - window.innerWidth,
            };
          });
        await p.goto(`${base}/`);
        await waitReady(p, 'ホーム');
        await p.locator('#appnav-trades').click();
        await waitReady(p, '取引');
        await p.locator('.split__detail h1').first().waitFor({ timeout: 15000 });
        await settle(p);
        const rows = p.locator('a.traderow');
        const firstHref = await rows.first().getAttribute('href');
        let s0 = await st();
        const where = `${w}x${h}`;
        if (!s0.split) throw new Error(`${where}: /trades が分割でない`);
        if (s0.paneLeft < s0.listRight - 0.5) throw new Error(`${where}: 詳細が一覧の右に無い`);
        if (s0.back) throw new Error(`${where}: 分割の詳細に ‹ 取引 がある`);
        expectEq(s0.cur.join(','), firstHref, `${where} /trades の現在の印 = 先頭の行`);
        if (s0.over > 0) throw new Error(`${where}: 横スクロール ${s0.over}px`);
        await p.evaluate(() => window.scrollTo(0, 120));
        await settle(p);
        s0 = await st();
        const third = await rows.nth(2).getAttribute('href');
        await rows.nth(2).click();
        await p.waitForFunction((h) => location.pathname === h, third);
        await settle(p);
        const s1 = await st();
        expectEq(s1.depth, 2, `${where} 1 つ目の行の後の深さ`);
        expectEq(s1.len, s0.len + 1, `${where} 1 つ目の行で積む`);
        if (Math.abs(s1.y - s0.y) > 1)
          throw new Error(`${where}: 一覧の位置が動いた ${s0.y} → ${s1.y}`);
        expectEq(s1.focus, true, `${where} フォーカスが詳細の見出し`);
        expectEq(s1.cur.join(','), third, `${where} 現在の印`);
        const fourth = await rows.nth(3).getAttribute('href');
        await rows.nth(3).click();
        await p.waitForFunction((h) => location.pathname === h, fourth);
        await settle(p);
        const s2 = await st();
        expectEq(s2.len, s1.len, `${where} 詳細から押すと置き換える`);
        expectEq(s2.depth, 2, `${where} 置き換えの後の深さ`);
        await p.goBack();
        await p.waitForFunction(() => location.pathname === '/trades');
        await settle(p);
        const s3 = await st();
        expectEq(s3.cur.join(','), firstHref, `${where} 戻った /trades の右 = 先頭`);
        // 縦に替える（/trades/{id}）: 詳細だけ・‹ 取引 で一覧へ
        await rows.nth(1).click();
        const second = await rows.nth(1).getAttribute('href');
        await p.waitForFunction((h) => location.pathname === h, second);
        await p.setViewportSize({ width: 390, height: 844 });
        await settle(p);
        await p.waitForTimeout(300);
        const s4 = await st();
        expectEq(s4.split, false, `${where} → 390x844 で分割が外れる`);
        await p.locator('main .appbar__back').first().click();
        await waitReady(p, '取引');
        expectEq(await p.evaluate(() => location.pathname), '/trades', `${where} ‹ で一覧`);
        expectEq(errors.length, 0, `${where} のページのエラー`);
        if (opts.shots)
          await p.screenshot({ path: join(opts.shots, `${where}-dark-form-split.png`) });
        out.push(`${where} 積む → 置き換え → 戻ると先頭・縦で詳細だけ`);
      } finally {
        await c.close();
      }
    }
    return out.join('・');
  });

  // FF10（#135 AC-8・9.6）: 横 844×390 の 2 列の記録するで LC にフォーカスしてキーボードの状態（窓が 844×200 に縮む）にしても、
  // 形は横のまま・右の列は貼り付いたまま ［記録する］ が窓の中・LC の欄も窓の中
  await check('FF10', async () => {
    const { c, p } = await newPage(browser, signedIn, 844, 390);
    try {
      await p.goto(`${base}/record`);
      await waitReady(p, '記録する');
      await toReview(p);
      await p.locator('#record-lc').focus();
      await p.setViewportSize({ width: 844, height: 200 });
      await settle(p);
      await p.waitForTimeout(500);
      const g = await p.evaluate(() => {
        const r = (q) => document.querySelector(q)?.getBoundingClientRect();
        const bar = document.querySelector('.record__submit--bar');
        return {
          form: document.documentElement.getAttribute('data-form'),
          kb: document.documentElement.getAttribute('data-keyboard'),
          pos: bar ? getComputedStyle(bar).position : null,
          lc: r('#record-lc'),
          submit: r('#record-submit'),
          vh: window.innerHeight,
        };
      });
      expectEq(g.form, 'landscape', '844x200 の形');
      expectEq(g.kb, 'resize', 'キーボードの印');
      expectEq(g.pos, 'sticky', '右の列の帯');
      if (g.lc.top < 0 || g.lc.bottom > g.vh)
        throw new Error(`LC の欄が窓の外（${g.lc.top}〜${g.lc.bottom}）`);
      if (g.submit.top < 0 || g.submit.bottom > g.vh + 0.5)
        throw new Error(`［記録する］ が窓の外（${g.submit.top}〜${g.submit.bottom}）`);
      return `844x200: 横のまま・右の列は貼り付き・LC と ［記録する］ が窓の中`;
    } finally {
      await c.close();
    }
  });

  // FF11（#135 レビュー B1・B2・S1）: 広い 1440×900 で、ホームの直近の行から進んだ詳細は分割しない（‹ ホーム・タブはホーム）。
  // 分割の `/trades` で AI に聞くを送ると、文脈は右に出している取引。分割の `/trades` で右の取引を消すと、画面は移らず右が次の
  // 先頭に替わり、フォーカスは ［元に戻す］。`/trades/{id}` で消すと `/trades` へ戻る
  await check('FF11', async () => {
    const c = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      storageState: signedIn,
      reducedMotion: 'reduce',
    });
    try {
      await setupContext(c, 'dark');
      const fake = await installFakeApi(c, { chatConsented: true });
      const p = await c.newPage();
      // B1: ホーム → 直近の行
      await p.goto(`${base}/`);
      await waitReady(p, 'ホーム');
      await p.locator('a.homerow').first().click();
      await p.waitForFunction(() => location.pathname.startsWith('/trades/'));
      await p.locator('main .appbar__back').first().waitFor({ timeout: 15000 });
      expectEq(await p.locator('.split').count(), 0, 'ホームから進んだ詳細の分割');
      expectEq(
        (await p.locator('main .appbar__back .appbar__backlabel').first().textContent())?.trim(),
        'ホーム',
        'ホームから進んだ詳細の ‹',
      );
      expectEq(
        await p.locator('nav.appnav a[aria-current="page"]').getAttribute('href'),
        '/',
        'ホームから進んだ詳細のタブ',
      );
      // B2: 分割の /trades の文脈
      await p.locator('#appnav-trades').click();
      await waitReady(p, '取引');
      await p.locator('.split__detail h1').first().waitFor({ timeout: 15000 });
      const first = (await p.locator('a.traderow').first().getAttribute('href'))?.split('/').at(-1);
      await p.locator('#chat-open').click();
      await p.locator('dialog#chat-sheet[open]').waitFor({ timeout: 10000 });
      await p.locator('#chat-input').fill('この取引について');
      await p.locator('dialog#chat-sheet .chat__send').click();
      await expectPoll(() => fake.chatBodies.length > 0, '会話の要求');
      const ctx = fake.chatBodies.at(-1)?.context ?? {};
      expectEq(ctx.tradeId, first, '分割の /trades の文脈の取引');
      await p.keyboard.press('Escape');
      await p.waitForFunction(() => !document.querySelector('dialog#chat-sheet')?.open);
      await settle(p);
      // S1: /trades で右（先頭）を消す
      await p.locator('#detail-more').click();
      await p.locator('#detail-actions-sheet[open]').waitFor({ timeout: 5000 });
      await p.locator('#detail-action-delete').click();
      await p.locator('#toast-undo').waitFor({ timeout: 5000 });
      await expectPollAsync(
        () => p.evaluate(() => document.activeElement?.id === 'toast-undo'),
        '消した後のフォーカス',
      );
      expectEq(await p.evaluate(() => location.pathname), '/trades', '消した後の URL');
      const cur = await p.locator('a.traderow[aria-current="true"]').getAttribute('href');
      if (cur?.endsWith(`/${first}`)) throw new Error('消した取引が右に残る');
      // /trades/{id} で消す → /trades
      await p.locator('a.traderow').nth(1).click();
      await p.waitForFunction(() => /^\/trades\/[^/]+$/.test(location.pathname));
      await p.locator('.split__detail #detail-more').waitFor({ timeout: 15000 });
      await settle(p);
      await p.locator('#detail-more').click();
      await p.locator('#detail-actions-sheet[open]').waitFor({ timeout: 5000 });
      await p.locator('#detail-action-delete').click();
      await p.waitForFunction(() => location.pathname === '/trades');
      return 'ホームからの詳細は 1 列（‹ ホーム）・分割の /trades の文脈は右の取引・消すと /trades はその場で ［元に戻す］・詳細は /trades へ';
    } finally {
      await c.close();
    }
  });

  /** 広い・横の形の文脈（偽の記録の API の指定つき。#353） */
  const wideContext = async (w, h, fakeOpts = {}) => {
    const c = await browser.newContext({
      viewport: { width: w, height: h },
      storageState: signedIn,
      reducedMotion: 'reduce',
      hasTouch: h < 500,
    });
    await setupContext(c, 'dark');
    const fake = await installFakeApi(c, fakeOpts);
    const p = await c.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    return { c, p, fake, errors };
  };

  // FF12（#353 AC-1・AC-2・AC-3・KEEP-1）: ホームと振り返りの 2 列。取引 15 件で、横 844×390 = 左右の列・直近 4 件・曲線なし、
  // 広い 1440×900・1280×800 = 直近 8 件・小さな曲線なし（曲線は大きい形だけ）・縦のスクロール 0。振り返り（7 日）は左にいくらと
  // 表（15 行）・右に率となぜ・「数で見る ›」なし。縦 390×844 は今のまま（3 件・表なし・「数で見る ›」あり）。どれも横スクロール 0
  await check('FF12', async () => {
    const out = [];
    for (const [w, h, rows, cols] of [
      [844, 390, 4, true],
      [1280, 800, 8, true],
      [1440, 900, 8, true],
      [390, 844, 3, false],
    ]) {
      const { c, p, errors } = await wideContext(w, h, { trades: REVIEW_STREAK });
      const where = `${w}x${h}`;
      try {
        await p.goto(`${base}/`);
        await waitReady(p, 'ホーム');
        await p.locator('a.homerow').first().waitFor({ timeout: 15000 });
        await settle(p);
        const hm = await p.evaluate(() => {
          const r = (q) => document.querySelector(q)?.getBoundingClientRect() ?? null;
          const main = r('.home__main');
          const side = r('.home__side');
          return {
            cols: !!document.querySelector('.home--cols'),
            sideRight: main && side ? side.left >= main.right - 0.5 : false,
            rows: [...document.querySelectorAll('a.homerow')].filter((a) => a.offsetParent !== null)
              .length,
            mini: document.querySelectorAll('.minicurve:not(.minicurve--large)').length,
            over: document.documentElement.scrollWidth - window.innerWidth,
            scroll: document.documentElement.scrollHeight - window.innerHeight,
          };
        });
        expectEq(hm.cols, cols, `${where} ホームの 2 列`);
        if (cols && !hm.sideRight) throw new Error(`${where}: 直近の取引が右の列に無い`);
        expectEq(hm.rows, rows, `${where} ホームの直近の行`);
        if (cols) expectEq(hm.mini, 0, `${where} 小さな曲線`);
        expectEq(hm.over <= 0, true, `${where} ホームの横スクロール ${hm.over}px`);
        if (w >= 1024 && hm.scroll > 0)
          throw new Error(`${where}: ホームの縦のスクロール ${hm.scroll}px`);
        await p.goto(`${base}/review?period=7d`);
        await waitReady(p, '振り返り');
        await p.locator('.review__costcard').first().waitFor({ timeout: 15000 });
        await settle(p);
        const rv = await p.evaluate(() => {
          const r = (q) => document.querySelector(q)?.getBoundingClientRect() ?? null;
          const cost = r('.review__costcard');
          const rate = r('.review__ratecard');
          return {
            cols: !!document.querySelector('.review--cols'),
            rateRight: cost && rate ? rate.left >= cost.right - 0.5 : false,
            tableRows: document.querySelectorAll('.review__tablecard tbody tr').length,
            tableLink: [...document.querySelectorAll('main a.rowlink')].filter((a) =>
              a.textContent?.includes('数で見る'),
            ).length,
            over: document.documentElement.scrollWidth - window.innerWidth,
          };
        });
        expectEq(rv.cols, cols, `${where} 振り返りの 2 列`);
        if (cols && !rv.rateRight) throw new Error(`${where}: 率のカードが右の列に無い`);
        expectEq(rv.tableRows, cols ? REVIEW_STREAK.length : 0, `${where} 左の表の行`);
        expectEq(rv.tableLink, cols ? 0 : 1, `${where} 「数で見る ›」`);
        expectEq(rv.over <= 0, true, `${where} 振り返りの横スクロール ${rv.over}px`);
        expectEq(errors.length, 0, `${where} のページのエラー`);
        if (opts.shots) {
          await p.screenshot({ path: join(opts.shots, `${where}-dark-form-review-cols.png`) });
          await p.goto(`${base}/`);
          await waitReady(p, 'ホーム');
          await p.locator('a.homerow').first().waitFor({ timeout: 15000 });
          await settle(p);
          await p.screenshot({ path: join(opts.shots, `${where}-dark-form-home-cols.png`) });
        }
        out.push(`${where} ${cols ? '2 列' : '1 列'}・直近 ${rows}`);
      } finally {
        await c.close();
      }
    }
    return out.join('・');
  });

  // FF13（#353 AC-4・AC-5・例 7〜10）: 広い 1440×900 の設定は分割（右 = 口座・‹ 設定なし）。「銘柄 ›」で積み・「心理のタグ ›」で
  // 置き換え（窓の位置は動かず・フォーカスは右の見出し）・戻るで /settings。入る前の計算から進んだ口座は 1 列（‹ 入る前の計算）。
  // 横 844×390 の設定は分割しない
  await check('FF13', async () => {
    const { c, p, errors } = await wideContext(1440, 900);
    const st = () =>
      p.evaluate(() => {
        const pane = document.querySelector('.split--settings .split__detail');
        return {
          path: location.pathname,
          len: history.length,
          split: !!pane,
          title: pane?.querySelector('h1')?.textContent?.trim() ?? null,
          back: !!pane?.querySelector('.appbar__back'),
          focus:
            document.activeElement?.closest?.('[data-pane="detail"]') !== null &&
            document.activeElement?.tagName === 'H1',
          cur: [...document.querySelectorAll('.split__list a[aria-current="true"]')].map((a) =>
            a.getAttribute('href'),
          ),
          y: Math.round(window.scrollY),
          over: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
    try {
      await p.goto(`${base}/`);
      await waitReady(p, 'ホーム');
      await p.locator('#appnav-settings').click();
      await waitReady(p, '設定');
      await p.locator('.split--settings .split__detail h1').first().waitFor({ timeout: 15000 });
      await settle(p);
      const s0 = await st();
      expectEq(s0.path, '/settings', '設定のタブの URL');
      expectEq(s0.title, '口座', '/settings の右');
      expectEq(s0.back, false, '右の ‹ 設定');
      expectEq(s0.cur.join(','), '/settings/accounts', '/settings の現在の印');
      expectEq(s0.over <= 0, true, `横スクロール ${s0.over}px`);
      // レビュー S1: 右に出している「口座」の行を押しても履歴を積まない（フォーカスは右の見出し）
      await p.locator('#settings-link-accounts').click();
      await settle(p);
      const sS = await st();
      expectEq(sS.path, '/settings', '口座の行を押した後の URL');
      expectEq(sS.len, s0.len, '口座の行で履歴を積まない');
      expectEq(sS.focus, true, '口座の行でフォーカスが右の見出し');
      // レビュー B2: 右で資金を保存すると、左の口座の行の添えが今の値になる
      const meta = () => p.locator('#settings-link-accounts .rowlink__meta').textContent();
      const before = (await meta())?.trim() ?? '';
      if (!before.includes('未設定')) throw new Error(`左の口座の添え（保存の前）: ${before}`);
      await p.getByRole('button', { name: '口座 1 を編集' }).click();
      await p.locator('dialog#settings-account-sheet[open]').waitFor({ timeout: 5000 });
      await p.locator('#settings-account-capital').fill('1,000,000');
      await p.locator('#settings-account-save').click();
      await expectPollAsync(
        async () => !((await meta()) ?? '').includes('未設定'),
        '右で保存した後の左の口座の添え',
      );
      await p.locator('#settings-link-instruments').waitFor();
      await p.locator('#settings-link-instruments').click();
      await p.waitForFunction(() => location.pathname === '/settings/instruments');
      await settle(p);
      const s1 = await st();
      expectEq(s1.len, s0.len + 1, '根から押すと積む');
      expectEq(s1.title, '銘柄', '右の題');
      expectEq(s1.focus, true, 'フォーカスが右の見出し');
      expectEq(s1.y, s0.y, '窓の位置');
      await p.locator('#settings-link-emotions').click();
      await p.waitForFunction(() => location.pathname === '/settings/emotions');
      await settle(p);
      const s2 = await st();
      expectEq(s2.len, s1.len, '項目の画面から押すと置き換える');
      expectEq(s2.cur.join(','), '/settings/emotions', '現在の印');
      await p.goBack();
      await p.waitForFunction(() => location.pathname === '/settings');
      await settle(p);
      expectEq((await st()).title, '口座', '戻った /settings の右');
      // 用語集は右に出さない 1 列の次の画面（‹ 設定）。設定の根から開いた項目の画面でない画面の例
      await p.locator('#settings-link-glossary').click();
      await waitReady(p, '用語集');
      await settle(p);
      expectEq(await p.locator('.split').count(), 0, '用語集の分割');
      expectEq(
        (await p.locator('main .appbar__back .appbar__backlabel').first().textContent())?.trim(),
        '設定',
        '用語集の ‹',
      );
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    // 例 10: 横の設定
    const l = await wideContext(844, 390);
    try {
      await l.p.goto(`${base}/settings`);
      await waitReady(l.p, '設定');
      await settle(l.p);
      expectEq(await l.p.locator('.split').count(), 0, '844x390 の設定の分割');
    } finally {
      await l.c.close();
    }
    return '1440: /settings の右は口座・積む → 置き換え → 戻ると口座・右に ‹ なし・フォーカスは右の見出し / 844x390 は 1 列';
  });

  // FF14（#353 AC-6・R7）: ナビの中の Tab の順。広い 1440×900 は ［＋ 記録する］ が最初、縦 390×844・横 844×390 は真ん中
  await check('FF14', async () => {
    const out = [];
    for (const [w, h, want] of [
      [1440, 900, 'record,home,trades,review,settings'],
      [1024, 768, 'record,home,trades,review,settings'],
      [844, 390, 'home,trades,record,review,settings'],
      [390, 844, 'home,trades,record,review,settings'],
    ]) {
      const { c, p } = await wideContext(w, h);
      try {
        await p.goto(`${base}/`);
        await waitReady(p, 'ホーム');
        // Tab で届く順（nav の中の a を Tab で 1 つずつ。DOM の順 = Tab の順で、tabindex は付けていない）
        const order = await p.evaluate(() =>
          [...document.querySelectorAll('nav.appnav a')]
            .filter((a) => a.tabIndex >= 0)
            .map((a) => a.id.replace('appnav-', '')),
        );
        const tabbed = await p.evaluate(() =>
          [...document.querySelectorAll('nav.appnav [tabindex]')].map((e) =>
            e.getAttribute('tabindex'),
          ),
        );
        expectEq(order.join(','), want, `${w}x${h} のナビの Tab の順`);
        expectEq(tabbed.length, 0, `${w}x${h} のナビの tabindex`);
        out.push(`${w}x${h} ${order[0]} が最初`);
      } finally {
        await c.close();
      }
    }
    return out.join('・');
  });

  // FF15（#353 AC-8・AC-9・KEEP-3）: 広い 1440×900 のキーの近道。? で一覧のシート・G → R で振り返り・N で記録する・記録する画面の
  // 一言の欄で n を打つと欄に入る・Ctrl + Enter で ［記録する］ と同じ（足りない欄へ）・取引の分割で J で次の取引。1 文字のキーを
  // 切ると N・? は何もしない（再読み込みの後も）・設定の行の添えは「オフ」。縦 390×844 の N は何もしない
  await check('FF15', async () => {
    const { c, p, fake, errors } = await wideContext(1440, 900);
    const path = () => p.evaluate(() => location.pathname);
    try {
      await p.goto(`${base}/`);
      await waitReady(p, 'ホーム');
      await settle(p);
      await p.keyboard.press('?');
      await p.locator('dialog#shortcuts-sheet[open]').waitFor({ timeout: 5000 });
      await p.keyboard.press('Escape');
      await p.waitForFunction(() => !document.querySelector('dialog#shortcuts-sheet')?.open);
      await settle(p);
      await p.keyboard.press('g');
      await p.keyboard.press('r');
      await waitReady(p, '振り返り');
      expectEq(await path(), '/review', 'G → R');
      await p.keyboard.press('g');
      await p.keyboard.press('t');
      await waitReady(p, '取引');
      await p.locator('.split__detail h1').first().waitFor({ timeout: 15000 });
      await settle(p);
      const second = await p.locator('a.traderow').nth(1).getAttribute('href');
      await p.keyboard.press('j');
      await p.waitForFunction((h) => location.pathname === h, second);
      await settle(p);
      await p.keyboard.press('n');
      await waitReady(p, '記録する');
      expectEq(await path(), '/record', 'N');
      await toReview(p);
      await settle(p);
      await p.locator('#record-broken').focus();
      await p.keyboard.type('n');
      expectEq(await path(), '/record', '欄の中の n');
      expectEq(await p.locator('#record-broken').inputValue(), 'n', '欄に入った文字');
      // レビュー B1: 一言の欄の中から Ctrl + Enter = ［記録する］ を押したのと同じ（足りない欄があるので保存せず、押した後の印 =
      // 足りない欄の名指しと、最初に直す欄へのフォーカスかその欄のシート）。欄の「完了」（フォーカスを外すだけ）では通らない
      await p.keyboard.press('Control+Enter');
      await expectPollAsync(
        () =>
          p.evaluate(() => {
            const a = document.activeElement;
            const moved =
              document.querySelector('dialog[open]') !== null ||
              (a !== null && a !== document.body && a.id !== 'record-broken');
            return moved && document.querySelector('[aria-invalid="true"]') !== null;
          }),
        'Ctrl + Enter の後に足りない欄へ（押した後の印）',
      );
      expectEq(await path(), '/record', 'Ctrl + Enter で保存していない（足りない欄がある）');
      // 編集の画面: LC の欄の中から ⌘ + Enter = ［保存］（PUT を送り、詳細へ戻る）
      await p.goto(`${base}/trades/x-e1/edit`);
      await waitReady(p, '取引を編集');
      await p.locator('#edit-submit').waitFor();
      await settle(p);
      await p.locator('#record-lc').focus();
      const puts = fake.puts.length;
      await p.keyboard.press('Meta+Enter');
      await p.waitForFunction(() => location.pathname === '/trades/x-e1', null, { timeout: 15000 });
      expectEq(fake.puts.length, puts + 1, '編集の ⌘ + Enter の PUT');
      // E（取引の詳細の ［編集］）と K（前の取引）: 取引の分割で
      await p.goto(`${base}/trades`);
      await waitReady(p, '取引');
      await p.locator('.split__detail #detail-edit').waitFor({ timeout: 15000 });
      await settle(p);
      const firstRow = await p.locator('a.traderow').first().getAttribute('href');
      await p.locator('main').click({ position: { x: 5, y: 5 } });
      await p.keyboard.press('j');
      await p.waitForFunction(
        (h) => location.pathname !== '/trades' && location.pathname !== h,
        firstRow,
      );
      await settle(p);
      await p.keyboard.press('k');
      await p.waitForFunction((h) => location.pathname === h, firstRow);
      await settle(p);
      await p.keyboard.press('e');
      await p.waitForFunction((h) => location.pathname === `${h}/edit`, firstRow);
      await waitReady(p, '取引を編集');
      // 1 文字のキーを切る（設定の行 → 一覧のシートの切り替え）
      await p.goto(`${base}/settings`);
      await waitReady(p, '設定');
      await settle(p);
      await p.locator('#settings-shortcuts').click();
      await p.locator('dialog#shortcuts-sheet[open]').waitFor({ timeout: 5000 });
      await p.locator('dialog#shortcuts-sheet label', { hasText: '使わない' }).click();
      await p.keyboard.press('Escape');
      await p.waitForFunction(() => !document.querySelector('dialog#shortcuts-sheet')?.open);
      expectEq(
        (await p.locator('#settings-shortcuts .rowlink__meta').textContent())?.trim(),
        'オフ',
        '設定の行の添え',
      );
      // 読み直し（シートを閉じた戻るの層の後始末と重ならないよう、落ち着いてから開き直す）
      await settle(p);
      await p.goto(`${base}/settings`);
      await waitReady(p, '設定');
      await settle(p);
      await p.locator('main').click({ position: { x: 5, y: 5 } });
      await p.keyboard.press('n');
      await p.keyboard.press('?');
      await p.waitForTimeout(400);
      expectEq(await path(), '/settings', '切った後の N');
      expectEq(await p.locator('dialog#shortcuts-sheet[open]').count(), 0, '切った後の ?');
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    const v = await wideContext(390, 844);
    try {
      await v.p.goto(`${base}/`);
      await waitReady(v.p, 'ホーム');
      await settle(v.p);
      await v.p.keyboard.press('n');
      await v.p.waitForTimeout(400);
      expectEq(await v.p.evaluate(() => location.pathname), '/', '390x844 の N');
    } finally {
      await v.c.close();
    }
    return '? で一覧・G → R・G → T・J で次・N で記録する・欄の n は入力・欄の中の Ctrl + Enter で足りない欄へ・編集の欄の中の ⌘ + Enter で保存・J / K / E・切ると N / ? は何もしない（再読み込みの後も）・縦の N は何もしない';
  });
  // FF16（#370 のデザインレビュー 1）: 振り返り待ちに答えを入れる 1 件の画面も、横・広いの 5 つの窓で記録する画面・編集の画面と
  // 同じ 2 列（判定のカードと ［保存］ が欄の右・下の帯が欄に重ならない・ボタンが窓の中・縦の判定の 1 行を出さない = 状態の 1 行は
  // 右の列の 1 つだけ）。開いた直後と答えを入れた後（判定のカードが伸びる）の 2 つの状態で、横スクロール 0・当たり 44・はみ出し 0
  await check('FF16', async () => {
    const out = [];
    const bad = [];
    for (const [w, h] of FORM_SIZES) {
      const { c, p, errors, fake } = await newPage(browser, signedIn, w, h);
      try {
        fake.trades.push(...PENDING_TRADES);
        await p.goto(`${base}/trades/px-1/answer`);
        await p.locator('#answer-submit').waitFor({ timeout: 15000 });
        for (const step of ['開いた', '答えを入れた']) {
          if (step === '答えを入れた') {
            await p.locator('#record-lc').fill('99.5');
            await p.locator('#record-broken').fill('架空の崩れの条件');
            await seg(p, 'LC を動かしたか', 'そのまま').click();
            await seg(p, '時間足を変えたか', 'そのまま').click();
            await p.locator('#record-lc').blur();
          }
          await p.mouse.move(0, 0);
          await settle(p);
          const where = `${w}x${h} ${step}`;
          const m = await measure(p, true, TAP);
          if (m.h > 0) bad.push(`${where}: 横スクロール ${m.h}px`);
          for (const x of m.small) bad.push(`${where}: 当たり ${x}`);
          for (const x of m.clipped) bad.push(`${where}: はみ出し ${x}`);
          const g = await twoCols(p, 'answer');
          if (!g.card || !g.submit || !g.fields || !g.bar) {
            bad.push(`${where}: 右の列が無い`);
            continue;
          }
          if (g.bar.left < g.fields.right - 0.5)
            bad.push(`${where}: 下の帯が欄に重なる（${g.bar.left} < ${g.fields.right}）`);
          if (g.card.left < g.fields.right - 0.5) bad.push(`${where}: 判定のカードが欄の右に無い`);
          if (g.submit.bottom > g.vh + 0.5 || g.submit.top < 0)
            bad.push(`${where}: ボタンが窓の外（${Math.round(g.submit.bottom)}/${g.vh}）`);
          if (g.line) bad.push(`${where}: 判定の 1 行が見える（状態の 1 行が 2 回）`);
          // 進み具合の線は上の帯（題の行）の下の端に付く（横・広いの帯は貼り付けないが線の包み。#370 の見直し 1）
          const pr = await p.evaluate(() => {
            const bar = document.querySelector('.appbar:has(.appbar__progress)');
            const line = bar?.querySelector('.appbar__progress');
            if (!bar || !line) return null;
            const b = bar.getBoundingClientRect();
            const l = line.getBoundingClientRect();
            return {
              top: l.top,
              left: l.left,
              width: l.width,
              barBottom: b.bottom,
              barLeft: b.left,
              barWidth: b.width,
            };
          });
          if (!pr) bad.push(`${where}: 進み具合の線が無い`);
          else if (
            Math.abs(pr.top - pr.barBottom) > 2 ||
            Math.abs(pr.left - pr.barLeft) > 1 ||
            Math.abs(pr.width - pr.barWidth) > 1
          )
            bad.push(
              `${where}: 進み具合の線が帯の下の端に無い（線 ${Math.round(pr.top)}px・帯の下 ${Math.round(pr.barBottom)}px）`,
            );
          if (opts.shots)
            await p.screenshot({
              path: join(
                opts.shots,
                `${w}x${h}-dark-form-answer${step === '開いた' ? '' : '-typed'}.png`,
              ),
            });
        }
        for (const e of errors) bad.push(`${w}x${h}: ページのエラー ${e}`);
        out.push(`${w}x${h} 2 列`);
      } finally {
        await c.close();
      }
    }
    for (const x of bad) console.log(`    ${x}`);
    if (bad.length > 0) throw new Error(`${bad.length} 件: ${bad.slice(0, 6).join(' / ')}`);
    return `${out.join('・')}（開いた直後・答えを入れた後）: 下の帯が欄に重ならない・横 0・当たり 0・はみ出し 0`;
  });
}
