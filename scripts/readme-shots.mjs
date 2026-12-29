// README の画面の画像（`npm run readme:shots`）。Chromium（Playwright）で主な画面を開き、docs/images/ に WebP で書く。
// 画面の検査（scripts/ui-check/）の仕組みを使い回す: 開発サーバー・エミュレーターの架空のアカウントでのログイン・偽の記録の API
// （記憶の中だけ）・例の取引。取引・明細・チャート・AI の答えはすべて架空の値で、本番・実際の API・実際の AI には触れない。
// 決済明細とチャートの画像も、このスクリプトが canvas で描く合成のもの（架空の会社・架空の値・架空のローソク足）。
//
// 前提: `npm ci` の後に一度 `npx playwright install chromium`。Auth のエミュレーター（127.0.0.1:9099。`npm run emulators`）が
// 動いていること（ログインの画面は apis.google.com を読むので、ネットに出られること）。開発サーバーはこのスクリプトが立てて閉じる。
//
//   npm run readme:shots                  全部を撮り直す
//   npm run readme:shots -- --only hero   名前に hero を含むものだけ（カンマ区切りで複数）
//
// 画像は PNG で撮ってからブラウザの canvas で WebP に変える（依存を足さない）。スマホの画面は端末の倍率 2 で撮る。
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AUTH_EMULATOR,
  emulatorUp,
  freePort,
  gotoAcrossUnload,
  loginViaPopup,
  ROOT,
  settle,
  setupContext,
  waitDetail,
  waitReady,
} from './ui-check/base.mjs';
import {
  DAY_MS,
  groupPair,
  groupsOf,
  installFakeApi,
  jstTime,
  READ_DONE,
  REVIEW_REASON,
  reviewExit,
  SNAP,
} from './ui-check/fixtures.mjs';
import { openRecord, seg } from './ui-check/helpers.mjs';

const OUT = join(ROOT, 'docs/images');
const WEBP_QUALITY = 0.8;
const PHONE = [390, 844];
const PC = [1440, 900];

const args = process.argv.slice(2);
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 ? (args[onlyIdx + 1] ?? '').split(',').filter(Boolean) : [];

// ── 架空のデータ ──────────────────────────────────────────────────────────────
/** 資金（架空の値）。許容リスク 1% = 50,000 円 */
const CAPITAL = 5_000_000;
const STAMP = 1700000000000;
/** 架空の銘柄: 指数の先物（乗数 100） */
const MINI = {
  id: 'inst-mini',
  name: '日経225mini',
  underlyingKind: 'index',
  productForm: 'future',
  priceCurrency: 'JPY',
  multiplier: 100,
  quantityStep: 1,
  createdAt: STAMP,
  updatedAt: STAMP,
};
const SNAP_MINI = {
  ...SNAP,
  instrument: { ...SNAP.instrument, productForm: 'future', priceCurrency: 'JPY', multiplier: 100 },
  capitalYen: CAPITAL,
};

/**
 * 画面の検査の振り返りの例（価格 100 前後・数量 10,000）を、指数の先物の形（価格 3 万 8 千台・数量 1〜5）に写す。
 * 価格は 1 次の式で写すので、LC・決済・広げた後の LC の大小と R は元の例と同じ（判定も同じ）
 */
function toMini(t, k) {
  const base = 38800 + (((k * 7) % 9) - 4) * 60;
  const f = (x) => (x == null ? x : Math.round((base + (x - 100) * 240) / 5) * 5);
  const r = structuredClone(t.record);
  r.instrumentId = MINI.id;
  r.lc = f(r.lc);
  r.tp = f(r.tp);
  r.entries = r.entries.map((e) => ({
    ...e,
    price: f(e.price),
    quantity: Math.max(1, Math.round((e.quantity * 2) / 10000)),
  }));
  r.exit = { ...r.exit, price: f(r.exit.price) };
  if (r.lcMove?.after != null) r.lcMove = { ...r.lcMove, after: f(r.lcMove.after) };
  for (const key of Object.keys(r)) if (r[key] === undefined) delete r[key];
  if (r.statementPnlYen !== undefined) {
    const q = r.entries.reduce((s, e) => s + e.quantity, 0);
    const avg = r.entries.reduce((s, e) => s + e.price * e.quantity, 0) / q;
    const sign = r.side === 'L' ? 1 : -1;
    r.statementPnlYen = Math.round((r.exit.price - avg) * sign * q * 100);
  }
  return { ...structuredClone(t), record: r, snapshot: SNAP_MINI };
}

const CHARTS = {
  entry: { contentType: 'image/png', size: 1 },
  exit: { contentType: 'image/png', size: 1 },
};
const REVIEW_DATA = REVIEW_REASON.map(toMini);
/** 詳細で見せる B（LC を広げた）の取引: チャート 2 枚・崩れの条件・総評（架空の文） */
const B_ID = 'rvi-6';
const RISKY_ID = 'rvi-8';
for (const t of REVIEW_DATA) {
  if (t.id === B_ID) {
    t.charts = CHARTS;
    t.record.entryChartTimeframe = '1h';
    t.record.exitChartTimeframe = '1h';
    t.record.brokenCondition = '押し目の安値を割ったら';
    t.record.exit.review =
      '押し目の安値を割ったのに、戻ると思って LC を広げた。根拠が崩れたら切る、を守る。';
  }
  if (t.id === RISKY_ID) {
    t.charts = { entry: CHARTS.entry };
    t.record.entryChartTimeframe = '15m';
  }
}
/** 両建てのまとまり（本玉 L と決済の代わり S。架空の値） */
const GROUP_DATA = groupPair('g', reviewExit(1)).map((t, i) => toMini(t, 20 + i));
const GROUP_ID = 'g-g';

/** オプションのポジション（合成の fixture option-legs.json の P1。時刻は 2 日前の決済に寄せる） */
const P1 = JSON.parse(
  readFileSync(join(ROOT, 'tests/fixtures/records/option-legs.json'), 'utf8'),
).items.find((x) => x.name === 'P1');
const OPT_INST = {
  id: 'inst-opt',
  ...P1.instrument,
  name: '日経225OP',
  createdAt: STAMP,
  updatedAt: STAMP,
};
delete OPT_INST.underlying;
const OPT_ID = 'x-opt';
const OPT_TRADE = (() => {
  const shift = P1.record.exit.time - (reviewExit(2) + 4 * 3600_000);
  const s = (o) => (o && typeof o.time === 'number' ? { ...o, time: o.time - shift } : o);
  const r = structuredClone(P1.record);
  r.instrumentId = OPT_INST.id;
  r.entries = r.entries.map(s);
  r.exit = s(r.exit);
  r.exit.review = '原資産が LC を割ったところで、足をまとめて決済した。';
  r.legs = r.legs.map((l) => ({ ...l, entry: s(l.entry), exit: s(l.exit) }));
  return {
    id: OPT_ID,
    schemaVersion: 2,
    createdAt: STAMP + 50,
    updatedAt: STAMP + 50,
    record: r,
    snapshot: P1.snapshot,
  };
})();

const TRADES = [...REVIEW_DATA, ...GROUP_DATA, OPT_TRADE];
const GROUPS = groupsOf(TRADES);

/** 明細の日付: ほかの例の取引と同じ頃（端末の今日の 2 日前。日本時間） */
const READ_DAY = (() => {
  const d = new Date(Date.now() + 9 * 3600_000 - 2 * DAY_MS);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
})();
/** 明細の読み取りの偽の答え（このスクリプトが描く合成の明細と同じ値。架空） */
const READ_ROW = {
  symbol: '日経225mini',
  side: 'L',
  entryPrice: 37850,
  exitPrice: 37760,
  quantity: 1,
  pnl: -9082,
  pnlCurrency: 'JPY',
  entryTime: jstTime(...READ_DAY, 9, 45),
  exitTime: jstTime(...READ_DAY, 10, 20),
  timeZoneNeedsCheck: false,
  fees: [82],
  feesTotal: 82,
  exitOrderType: 'stop',
};

/** AI に聞くの偽の答え（架空の文。数は振り返りの例の取引から） */
const CHAT_TEXT =
  'この 1 週間でいちばん多い崩れ方は **LC を広げた** です（5 件・余計に失った分 −3.2R）。\n\n- 5 件のうち 3 件に「取り戻したい」のタグが付いています\n- 決めた LC で切っていれば、どれも −1R 前後で済んでいました\n\n次は、LC を広げたくなった時点で「根拠が崩れたか」を確かめ、崩れていれば広げずに決済する、を決まりにしてみてください（関係する言葉: [[lcMove]]）。';
const CHAT_EVENTS = [
  ['accepted', { counted: true }],
  ['progress', { phase: 'thinking' }],
  ['text', { text: CHAT_TEXT }],
  [
    'done',
    {
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: CHAT_TEXT }],
    },
  ],
];

// ── 道具 ──────────────────────────────────────────────────────────────────────
let browser;
let base;
let signedIn;
let encoder;

/** 架空のローソク足のチャート（PNG のバイト列）。押し目の安値の水平線と、架空の価格の目盛り */
async function chartPng(seed, trend) {
  if (!encoder) encoder = await (await browser.newContext()).newPage();
  const bytes = await encoder.evaluate(
    async ({ seed, trend }) => {
      const w = 1280;
      const h = 720;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = '#131722';
      g.fillRect(0, 0, w, h);
      let s = seed;
      const rnd = () => {
        s = (s * 1103515245 + 12345) & 0x7fffffff;
        return s / 0x7fffffff;
      };
      const n = 70;
      const bars = [];
      let p = 38900;
      for (let i = 0; i < n; i++) {
        const o = p;
        const drift = trend[Math.floor((i / n) * trend.length)];
        p = o + drift + (rnd() - 0.5) * 70;
        const hi = Math.max(o, p) + rnd() * 30;
        const lo = Math.min(o, p) - rnd() * 30;
        bars.push({ o, c: p, hi, lo });
      }
      const max = Math.max(...bars.map((b) => b.hi)) + 40;
      const min = Math.min(...bars.map((b) => b.lo)) - 40;
      const plotW = w - 110;
      const y = (v) => ((max - v) / (max - min)) * (h - 40) + 20;
      g.strokeStyle = '#232837';
      g.lineWidth = 1;
      g.fillStyle = '#787b86';
      g.font = '20px sans-serif';
      const step = 100;
      for (let v = Math.ceil(min / step) * step; v < max; v += step) {
        g.beginPath();
        g.moveTo(0, y(v));
        g.lineTo(plotW, y(v));
        g.stroke();
        g.fillText(v.toLocaleString('en-US'), plotW + 14, y(v) + 7);
      }
      const bw = plotW / n;
      bars.forEach((b, i) => {
        const x = i * bw + bw / 2;
        const up = b.c >= b.o;
        g.strokeStyle = g.fillStyle = up ? '#26a69a' : '#ef5350';
        g.beginPath();
        g.moveTo(x, y(b.hi));
        g.lineTo(x, y(b.lo));
        g.stroke();
        g.fillRect(
          x - bw * 0.35,
          y(Math.max(b.o, b.c)),
          bw * 0.7,
          Math.max(2, Math.abs(y(b.o) - y(b.c))),
        );
      });
      // 押し目の安値（前半の安値）の水平線
      const support = Math.min(...bars.slice(10, 40).map((b) => b.lo));
      g.setLineDash([10, 8]);
      g.strokeStyle = '#f0b90b';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(0, y(support));
      g.lineTo(plotW, y(support));
      g.stroke();
      const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    },
    { seed, trend },
  );
  return Buffer.from(bytes);
}

/** 合成の決済明細（PNG のバイト列）。架空の会社・架空の値で、READ_ROW と同じ行 */
async function statementPng() {
  if (!encoder) encoder = await (await browser.newContext()).newPage();
  const [y, mo, d] = READ_DAY;
  const day = `${y}/${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
  const bytes = await encoder.evaluate(
    async ({ day }) => {
      const cols = [
        ['銘柄', 150],
        ['売買', 90],
        ['数量', 70],
        ['建単価', 100],
        ['建約定日時', 180],
        ['決済単価', 100],
        ['決済約定日時', 180],
        ['手数料', 90],
        ['損益（円）', 120],
      ];
      const row = [
        '日経225mini',
        '買→売',
        '1',
        '37,850',
        `${day} 09:45`,
        '37,760',
        `${day} 10:20`,
        '82',
        '−9,082',
      ];
      const w = 1120;
      const h = 260;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#222';
      g.font = '22px sans-serif';
      g.fillText('架空証券（合成・架空の値）', 20, 40);
      g.font = 'bold 28px sans-serif';
      g.fillText('約定明細（決済済み）', 20, 84);
      let x = 20;
      const top = 120;
      g.font = '18px sans-serif';
      for (let i = 0; i < cols.length; i++) {
        const [name, cw] = cols[i];
        g.fillStyle = '#eef0f3';
        g.fillRect(x, top, cw, 44);
        g.strokeStyle = '#c8ccd2';
        g.strokeRect(x, top, cw, 44);
        g.strokeRect(x, top + 44, cw, 56);
        g.fillStyle = '#333';
        g.fillText(name, x + 8, top + 28);
        const v = row[i];
        if (i === 4 || i === 6) {
          const [dd, tt] = v.split(' ');
          g.fillText(dd, x + 8, top + 68);
          g.fillText(tt, x + 8, top + 90);
        } else {
          g.fillText(v, x + 8, top + 80);
        }
        x += cw;
      }
      const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    },
    { day },
  );
  return Buffer.from(bytes);
}

/** 画像（PNG）をページの要素へ貼り付ける（target が無ければ document.body） */
async function pastePng(page, png, target = null) {
  await page.evaluate(
    ({ bytes, target }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png' }));
      const el = target ? document.querySelector(target) : document.body;
      (el ?? document.body).dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
      );
    },
    { bytes: Array.from(png), target },
  );
}

/** ログイン済みの文脈と偽の記録の API を用意してページを開く */
async function session({ size = PHONE, theme = 'dark', dpr = 2 } = {}) {
  const [w, h] = size;
  const c = await browser.newContext({
    viewport: { width: w, height: h },
    deviceScaleFactor: dpr,
    reducedMotion: 'reduce',
    hasTouch: w < 720,
    storageState: signedIn,
  });
  await setupContext(c, theme);
  // 手元のエミュレーターに繋いでいる印（開発のときだけの帯の札）は README の画像に入れない
  await c.addInitScript(() => {
    const add = () => {
      const st = document.createElement('style');
      st.textContent = '.envchip { display: none !important; }';
      document.head.appendChild(st);
    };
    if (document.head) add();
    else document.addEventListener('DOMContentLoaded', add);
  });
  const api = await installFakeApi(c, {
    trades: TRADES,
    groups: GROUPS,
    capitalYen: CAPITAL,
    chatConsented: true,
  });
  api.instruments.splice(0, api.instruments.length, MINI, OPT_INST);
  // 詳細のチャートは架空のローソク足（偽の API の縞の画像の代わり。後から足した経路が先に当たる）
  const entryPng = await chartPng(11, [6, 4, -2, -6, -3, 5, 8]);
  const exitPng = await chartPng(23, [4, 2, -5, -9, -6, -8, -4]);
  await c.route(/\/api\/trades\/[^/]+\/charts\/[^/]+$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: route.request().url().endsWith('/exit') ? exitPng : entryPng,
    }),
  );
  const p = await c.newPage();
  p.on('dialog', (d) => d.accept().catch(() => {}));
  return { c, p, api, entryPng, exitPng };
}

/** 見える範囲を撮る（マウスを外し、動きが落ち着いてから） */
async function shoot(p, opts = {}) {
  await p.mouse.move(0, 0);
  await settle(p);
  return p.screenshot(opts);
}

/** PNG → WebP（ブラウザの canvas で） */
async function toWebp(png) {
  if (!encoder) encoder = await (await browser.newContext()).newPage();
  const b64 = await encoder.evaluate(
    async ({ src, q }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      return c.toDataURL('image/webp', q).split(',')[1];
    },
    { src: `data:image/png;base64,${png.toString('base64')}`, q: WEBP_QUALITY },
  );
  return Buffer.from(b64, 'base64');
}

const written = [];
async function save(name, png) {
  const path = join(OUT, `${name}.webp`);
  writeFileSync(path, await toWebp(png));
  const size = statSync(path).size;
  written.push([name, size]);
  console.log(`${name}.webp ${(size / 1024).toFixed(0)} KB`);
}

/** スマホの画面を横に並べた 1 枚 */
async function composite(list, theme) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  const bg = theme === 'dark' ? '#0b0d12' : '#e8ebf0';
  const imgs = list
    .map((b) => `<img src="data:image/png;base64,${b.toString('base64')}">`)
    .join('');
  await page.setContent(
    `<!doctype html><html><body style="margin:0;background:${bg}">
     <div id="row" style="display:inline-flex;gap:32px;padding:32px;background:${bg}">${imgs}</div>
     <style>img{width:390px;height:auto;border-radius:28px;box-shadow:0 12px 32px rgba(0,0,0,.4)}</style>
     </body></html>`,
  );
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  const png = await page.locator('#row').screenshot();
  await ctx.close();
  return png;
}

// ── 画面を開く手順 ────────────────────────────────────────────────────────────
async function home(theme, size = PHONE) {
  const s = await session({ theme, size, dpr: size === PC ? 1 : 2 });
  await s.p.goto(`${base}/`);
  await waitReady(s.p, 'ホーム');
  await s.p.locator('.homerow').first().waitFor();
  await s.p.locator('.streak__item').first().waitFor();
  await s.p.locator('.homemonth').first().waitFor();
  const png = await shoot(s.p);
  await s.c.close();
  return png;
}

/** 記録する画面: 合成の明細を貼って読み取り、チャート 2 枚を入れる。lc があれば LC・崩れの条件・2 つのタップまで入れる */
async function recordSession(theme, { judged = true, size = PHONE } = {}) {
  const s = await session({ theme, size, dpr: size === PC ? 1 : 2 });
  const { p, api } = s;
  api.read = { status: 200, rows: [READ_ROW], holdMs: 0 };
  api.chartTimeframes = ['1h', '1h'];
  await openRecord(p, base);
  await pastePng(p, await statementPng());
  await p.locator('#record-lc').waitFor({ state: 'visible', timeout: 15000 });
  await p.locator(READ_DONE).first().waitFor({ timeout: 10000 });
  for (const [slot, png] of [
    ['entry', await chartPng(31, [5, 3, -1, 4, 6, -3, -5])],
    ['exit', await chartPng(47, [3, 4, -4, -8, -7, -5, -6])],
  ]) {
    const mini = `#record-mini-${slot}`;
    const full = (await p.locator(`button${mini}`).count()) > 0;
    await pastePng(p, png, full ? mini : `${mini}-file`);
    await p.locator(`${mini} canvas`).waitFor({ timeout: 10000 });
  }
  if (judged) {
    await p.locator('#record-lc').fill('37765');
    await p.locator('#record-broken').fill('押し目の安値を割ったら');
    await seg(p, 'LC を動かしたか', 'そのまま').click();
    await seg(p, '時間足を変えたか', 'そのまま').click();
    await p.locator('.vline .badge').waitFor();
    await p.locator('#record-lc').blur();
    // 読み取りの後に LC へ寄せたスクロールを先頭へ戻す（窓とシートの中の両方）
    await p.evaluate(() => {
      window.scrollTo(0, 0);
      for (const el of document.querySelectorAll('*')) if (el.scrollTop > 0) el.scrollTop = 0;
    });
  }
  return s;
}

async function recordJudged(theme, size = PHONE) {
  const s = await recordSession(theme, { size });
  const png = await shoot(s.p);
  await s.c.close();
  return png;
}

async function recordStage1(theme) {
  const s = await recordSession(theme, { judged: false });
  await s.p.locator('#record-to-input').click();
  await s.p.locator('#record-proceed').waitFor();
  const png = await shoot(s.p);
  await s.c.close();
  return png;
}

async function recordSaved(theme) {
  const s = await recordSession(theme);
  const { p } = s;
  await p.locator('button[type="submit"]').click();
  const sheet = p.locator('#record-emotion-sheet[open]');
  await sheet.waitFor();
  for (const name of ['平常心']) {
    await sheet.getByRole('button', { name, exact: true }).click();
    await sheet.locator('.chip--toggle[aria-pressed="true"]', { hasText: name }).waitFor();
  }
  const png = await shoot(p);
  await s.c.close();
  return png;
}

async function detail(id, theme, size = PHONE, prep = null) {
  const s = await session({ theme, size, dpr: size === PC ? 1 : 2 });
  await s.p.goto(`${base}/trades/${id}`);
  await waitDetail(s.p);
  if ((await s.p.locator('canvas.chartview__canvas').count()) > 0)
    await s.p.locator('canvas.chartview__canvas').first().waitFor();
  if (prep) await prep(s.p);
  const png = await shoot(s.p);
  await s.c.close();
  return png;
}

async function page(path, theme, wait, { size = PHONE, h1 = null, scrollTo = null } = {}) {
  const s = await session({ theme, size, dpr: size === PC ? 1 : 2 });
  await gotoAcrossUnload(s.p, `${base}${path}`);
  if (h1) await waitReady(s.p, h1);
  await s.p.locator(wait).first().waitFor({ timeout: 15000 });
  if (scrollTo) {
    await s.p.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 64);
    }, scrollTo);
  }
  const png = await shoot(s.p);
  await s.c.close();
  return png;
}

async function chat(theme) {
  const s = await session({ theme });
  const { p, api } = s;
  api.chats.push({ events: CHAT_EVENTS });
  await p.goto(`${base}/review?period=7d`);
  await waitReady(p, '振り返り');
  await p.locator('.curve').first().waitFor();
  await p.locator('#chat-open').click();
  const sheet = p.locator('dialog#chat-sheet[open]');
  await sheet.waitFor();
  await sheet.locator('textarea').fill('この 1 週間、何で崩れることが多いですか');
  await sheet.locator('.chat__send').click();
  await sheet.locator('.chat__msg--ai .chat__answer').first().waitFor({ timeout: 10000 });
  await p.waitForFunction(() => !document.querySelector('dialog#chat-sheet .chat__progress'));
  const png = await shoot(p);
  await s.c.close();
  return png;
}

// ── 撮るもの ─────────────────────────────────────────────────────────────────
const SHOTS = {
  async hero() {
    const list = [await home('dark'), await recordJudged('dark'), await detail(B_ID, 'dark')];
    await save('hero', await composite(list, 'dark'));
  },
  async 'record-stage1'() {
    await save('record-stage1', await recordStage1('light'));
  },
  async 'record-stage2'() {
    await save('record-stage2', await recordJudged('light'));
  },
  async 'record-saved'() {
    await save('record-saved', await recordSaved('dark'));
  },
  async 'detail-pc'() {
    await save('detail-pc', await detail(B_ID, 'dark', PC));
  },
  async 'detail-risky'() {
    await save('detail-risky', await detail(RISKY_ID, 'light'));
  },
  async 'detail-why'() {
    await save(
      'detail-why',
      await detail(B_ID, 'light', PHONE, async (p) => {
        await p.evaluate(() => {
          const el = document.querySelector('.dwhy');
          if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 64);
        });
      }),
    );
  },
  async option() {
    await save('option', await detail(OPT_ID, 'dark'));
  },
  async group() {
    await save('group', await page(`/trades/groups/${GROUP_ID}`, 'light', 'main h1', { h1: null }));
  },
  async trades() {
    await save('trades', await page('/trades', 'light', '.traderow', { h1: '取引' }));
  },
  async 'review-top'() {
    await save(
      'review-top',
      await page('/review?period=7d', 'light', '.curve', { h1: '振り返り' }),
    );
  },
  async 'review-why'() {
    await save(
      'review-why',
      await page('/review?period=7d&why=reason', 'dark', '.why .insight__row', {
        h1: '振り返り',
        scrollTo: '.why',
      }),
    );
  },
  async 'review-trades'() {
    await save(
      'review-trades',
      await page('/review/trades?period=7d&reason=lcWidened', 'light', '.traderow'),
    );
  },
  async 'review-pc'() {
    await save(
      'review-pc',
      await page('/review?period=7d', 'dark', '.curve', { size: PC, h1: '振り返り' }),
    );
  },
  async chat() {
    await save('chat', await chat('dark'));
  },
  // PC（幅 720 以上はタブが上の帯に並ぶ）
  async 'home-pc'() {
    await save('home-pc', await home('light', PC));
  },
  async 'record-pc'() {
    await save('record-pc', await recordJudged('light', PC));
  },
  // ダーク / ライトの見比べ（README の 2 列の表）
  async 'theme-home'() {
    await save('theme-home-dark', await home('dark'));
    await save('theme-home-light', await home('light'));
  },
  async 'theme-detail'() {
    await save('theme-detail-dark', await detail(B_ID, 'dark'));
    await save('theme-detail-light', await detail(B_ID, 'light'));
  },
};

async function main() {
  const names = Object.keys(SHOTS).filter(
    (n) => only.length === 0 || only.some((o) => n.includes(o)),
  );
  if (names.length === 0) {
    console.error(`撮るものがありません（名前: ${Object.keys(SHOTS).join(', ')}）`);
    process.exit(2);
  }
  if (!(await emulatorUp())) {
    console.error(
      `Auth のエミュレーター（${AUTH_EMULATOR}）に繋がりません。別の端末で \`npm run emulators\` を起動してください。`,
    );
    process.exit(2);
  }
  let chromium;
  let createServer;
  try {
    ({ chromium } = await import('playwright'));
    ({ createServer } = await import('vite'));
  } catch (e) {
    console.error(
      `読み込めません（npm ci を済ませてください）: ${e instanceof Error ? e.message : e}`,
    );
    process.exit(2);
  }
  process.chdir(ROOT);
  mkdirSync(OUT, { recursive: true });
  const port = await freePort();
  const server = await createServer({
    configFile: join(ROOT, 'vite.config.ts'),
    logLevel: 'error',
    server: { host: '127.0.0.1', port, strictPort: true, hmr: false },
  });
  await server.listen();
  base = `http://127.0.0.1:${port}`;
  let failed = 0;
  try {
    browser = await chromium.launch();
    // ログインした状態（エミュレーターの架空のアカウント）を 1 回作り、撮るたびの文脈で使い回す
    const c = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const p = await c.newPage();
    await p.goto(`${base}/login`);
    await waitReady(p, 'ログイン');
    await loginViaPopup(p);
    await waitReady(p, 'ホーム');
    signedIn = await c.storageState({ indexedDB: true });
    await c.close();
    for (const name of names) {
      try {
        await SHOTS[name]();
      } catch (e) {
        failed++;
        console.error(`${name}: 撮れません: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
      }
    }
  } finally {
    await browser?.close();
    await server.close();
  }
  const total = written.reduce((s, [, n]) => s + n, 0);
  console.log(`${written.length} 枚・合計 ${(total / 1024).toFixed(0)} KB（${OUT}）`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
