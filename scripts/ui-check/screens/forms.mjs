import { join } from 'node:path';
import {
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
import { installFakeApi } from '../fixtures.mjs';
import { sheetBox, toReview } from '../helpers.mjs';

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
  await installFakeApi(c);
  const p = await c.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  return { c, p, errors };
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

export async function flows(kit) {
  const { browser, base, signedIn, check, expectEq } = kit;
  base_ = base;

  // FF1（AC-4・5・6・7・14）: 9 つの窓 × タブの根 4 つで、形の属性・ナビがちょうど 1 つ・名前「メイン」・現在の印が今のタブ
  // 1 つ・縦は下の端・横と広いは左の列の幅・上に貼り付く帯なし。記録する画面は縦と横でナビ 0・広いで 1（［＋ 記録する］ が選択中）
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
}
