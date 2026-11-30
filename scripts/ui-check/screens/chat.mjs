import { join } from 'node:path';
import {
  gotoAcrossUnload,
  measure,
  opts,
  settle,
  settleLayers,
  setupContext,
  TAP,
  waitBack,
  waitLayerPushed,
  waitReady,
} from '../base.mjs';
import { installFakeApi } from '../fixtures.mjs';
import { toReview } from '../helpers.mjs';

/**
 * 画面の検査の単位「AI に聞く」（#303・設計書 C88）: 会話のシートの同意の段・答えの出た会話の段を幅 × テーマで測る状態と、
 * 入口 AI1・同意 AI2・答えと読み上げ AI3・戻る AI4・文脈 AI5・同意なしの 403 AI6・広い形 AI7・入口と帯の操作の重なり AI8・発言の欄の打鍵と変換 AI9・
 * 入力の案のカード AI10（#306）・用語のリンクは会話の上に説明のシート AI-B1（#324）・取引の札から戻ると会話に戻る AI-B2〜B6（#323）・説明の ［用語集で見る］ から戻ると説明（と会話）に戻る IG1・AI-B7（#325）。
 * 実際の AI は呼ばない（偽の API が SSE を返す）
 */
export const id = 'chat';
export const title = 'AI に聞く';

const OPEN = '#chat-open';
const SHEET = 'dialog#chat-sheet';
/** 説明のシート（「i」と同じもの。#324） */
const INFO = 'dialog.sheet--info';

async function openChat(p) {
  await p.locator(OPEN).click();
  await p.locator(`${SHEET}[open]`).waitFor({ timeout: 10000 });
  await waitLayerPushed(p);
  await settle(p);
}

/** 質問の例の 1 つ目を押し、答えが終わるまで待つ */
async function askPreset(p) {
  await p.locator(`${SHEET} .chat__preset`).first().click();
  await p.locator(`${SHEET} .chat__msg--ai .chat__answer`).first().waitFor({ timeout: 10000 });
  await p.waitForFunction((sel) => !document.querySelector(`${sel} .chat__progress`), SHEET, {
    timeout: 10000,
  });
  await settle(p);
}

/** シートの中と文書の横のはみ出し（px） */
const overflowOf = (p) =>
  p.evaluate((sel) => {
    const d = document.querySelector(sel);
    const inner = [d, d?.querySelector('.sheet__panel'), d?.querySelector('.sheet__body')]
      .filter(Boolean)
      .map((e) => e.scrollWidth - e.clientWidth);
    return Math.max(
      document.documentElement.scrollWidth - window.innerWidth,
      ...inner.map((n) => Math.max(n, 0)),
    );
  }, SHEET);

/** 画面 × 幅 × テーマで測る状態（同意の段・答えの出た会話の段） */
export async function states(vp) {
  const { w, hgt, theme, pageFor, errors, base, recApi, T } = vp;
  const { problems } = T;
  const page = pageFor.get(false);
  for (const [slug, consented] of [
    ['chat-consent', false],
    ['chat-answer', true],
  ]) {
    const label = `${w}x${hgt} ${theme.padEnd(5)} ${slug.padEnd(22)}`;
    try {
      recApi.chatConsented = consented;
      await gotoAcrossUnload(page, `${base}/`);
      await waitReady(page, 'ホーム');
      await openChat(page);
      if (consented) await askPreset(page);
      else await page.getByText('同意して始める').waitFor();
      const m = await measure(page, w === 360, TAP);
      const over = await overflowOf(page);
      T.states++;
      const ng = over > 0 || m.small.length > 0 || m.clipped.length > 0 || errors.length > 0;
      console.log(`${label} 横 ${over}px${ng ? '  NG' : ''}`);
      if (over > 0) problems.push(`${label}: 横スクロール ${over}px`);
      for (const s of m.small) problems.push(`${label}: 当たり<44 ${s}`);
      for (const s of m.clipped) problems.push(`${label}: はみ出し ${s}`);
      for (const e of errors.splice(0)) problems.push(`${label}: ページのエラー ${e}`);
      if (opts.shots) {
        await page.screenshot({ path: join(opts.shots, `${w}x${hgt}-${theme}-${slug}.png`) });
      }
      await page.keyboard.press('Escape');
      await page
        .locator(`${SHEET}[open]`)
        .waitFor({ state: 'detached', timeout: 5000 })
        .catch(() => {});
    } catch (e) {
      const msg = e instanceof Error ? e.message.split('\n')[0] : String(e);
      console.log(`${label} 開けない  NG`);
      problems.push(`${label}: 開けない ${msg}`);
    }
  }
}

/**
 * 取引の札の出る答えの台本（#323）: 道具 trade_detail の往復の後に、長い答え（会話の枠がスクロールする）の途中に札を 1 つ。
 * 値は架空
 */
function cardChats(id = 'x-d1') {
  const tool = [
    ['accepted', { counted: true }],
    [
      'done',
      {
        stop_reason: 'tool_use',
        content: [
          { type: 'tool_use', id: 'toolu_t1', name: 'trade_detail', input: { trade_id: id } },
        ],
      },
    ],
  ];
  const paras = Array.from(
    { length: 24 },
    (_, i) => `架空の段落 ${i + 1} です。計画と実行を比べると、同じ置き方の癖が見えます。`,
  );
  paras.splice(12, 0, `根拠の取引: [[trade:${id}]]`);
  const text = paras.join('\n\n');
  const answer = [
    ['accepted', { counted: false }],
    ['text', { text }],
    ['done', { stop_reason: 'end_turn', content: [{ type: 'text', text }] }],
  ];
  return [{ events: tool }, { events: answer }];
}

const CARD = `${SHEET} .chat__trade`;

/** 用語のリンクの出る長い答えの台本（#324。会話の枠がスクロールする答えの途中に [[lc]]）。値は架空 */
function termChats() {
  const paras = Array.from(
    { length: 24 },
    (_, i) => `架空の段落 ${i + 1} です。計画と実行を比べると、同じ置き方の癖が見えます。`,
  );
  paras.splice(12, 0, '置き方の基準は [[lc]] です。');
  const text = paras.join('\n\n');
  const answer = [
    ['accepted', { counted: true }],
    ['text', { text }],
    ['done', { stop_reason: 'end_turn', content: [{ type: 'text', text }] }],
  ];
  return [{ events: answer }];
}

const TERM = `${SHEET} .chat__answer a.glink`;
/** 開いている説明のシートの題 */
const infoTitle = (p) =>
  p.evaluate(
    (sel) => document.querySelector(`${sel}[open] .sheet__title`)?.textContent ?? '',
    INFO,
  );

/** 会話の枠（.sheet__body）の scrollTop */
const bodyTop = (p) =>
  p.evaluate((sel) => document.querySelector(`${sel} .sheet__body`)?.scrollTop ?? -1, SHEET);

/**
 * 窓を下までスクロール（Y0）→ 会話 → 札の出る答え → 札を枠の真ん中へ（Y1）。札は押さない
 */
async function toCard(p) {
  await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await settle(p);
  const y0 = await p.evaluate(() => window.scrollY);
  await openChat(p);
  await askPreset(p);
  await p.locator(CARD).first().waitFor({ timeout: 10000 });
  await p.evaluate((sel) => {
    document.querySelector(sel)?.scrollIntoView({ block: 'center' });
  }, CARD);
  await settle(p);
  const y1 = await bodyTop(p);
  if (!(y1 > 0)) throw new Error(`会話の枠がスクロールしていない（scrollTop ${y1}）`);
  return { y0, y1 };
}

/** 札を押して詳細へ（会話は見えない・層の段なし） */
async function pressCard(p, expectEq, isOpen) {
  await p.locator(CARD).first().click();
  await waitReady(p, 'US30 · L');
  await waitBack(p, 0);
  expectEq(await isOpen(p), false, '詳細での会話');
}

/** 戻って会話が開き直したこと（URL・枠の位置 ±1px・フォーカスは押した札・段 1） */
async function expectReopened(p, y1, want, expectEq, path, depth = 1) {
  await p.locator(`${SHEET}[open]`).waitFor({ timeout: 5000 });
  await waitBack(p, depth);
  await settle(p);
  expectEq(path(p), want, '戻った先の URL');
  const top = await bodyTop(p);
  if (Math.abs(top - y1) > 1) throw new Error(`会話の枠の位置 ${top}（期待 ${y1} ±1）`);
  const focused = await p.evaluate(
    (sel) => document.activeElement === document.querySelector(sel),
    CARD,
  );
  expectEq(focused, true, 'フォーカスが押した札');
}

/** 手順（AI1〜AI10・AI-B1〜B7・IG1） */
export async function flows(kit) {
  const { browser, base, signedIn, check, expectEq, path } = kit;
  const open = async (o = {}, size = [390, 844]) => {
    const c = await browser.newContext({
      viewport: { width: size[0], height: size[1] },
      storageState: signedIn,
      reducedMotion: 'reduce',
      hasTouch: size[0] < 720,
    });
    await setupContext(c, 'dark');
    const fake = await installFakeApi(c, { chatConsented: true, ...o });
    const p = await c.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    return { c, p, fake, errors };
  };
  const isOpen = (p) => p.evaluate((sel) => document.querySelector(sel)?.open === true, SHEET);

  // AI1（AC-1）: タブの根・次の画面・記録する・編集の画面に入口が 1 つ。押すと会話のシート、Esc で閉じて入口へフォーカスが
  // 戻る。ログイン画面には無い
  await check('AI1', async () => {
    const { c, p, errors } = await open();
    try {
      const screens = [
        ['/', 'ホーム'],
        ['/trades', '取引'],
        ['/trades/x-d1', 'US30 · L'],
        ['/record', '記録する'],
        ['/trades/x-e1/edit', '取引を編集'],
      ];
      for (const [href, h1] of screens) {
        await p.goto(`${base}${href}`);
        await waitReady(p, h1);
        expectEq(await p.locator(OPEN).count(), 1, `${href} の入口の数`);
        expectEq(await p.locator(OPEN).getAttribute('aria-label'), 'AI に聞く', `${href} の名前`);
        await openChat(p);
        expectEq(await isOpen(p), true, `${href} で開く`);
        await p.keyboard.press('Escape');
        await p.waitForFunction((sel) => !document.querySelector(sel)?.open, SHEET);
        await settleLayers(p);
        const focused = await p.evaluate(() => document.activeElement?.id);
        expectEq(focused, 'chat-open', `${href} の閉じた後のフォーカス`);
        expectEq(path(p), href.split('?')[0], `${href} の URL`);
      }
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    const login = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const lp = await login.newPage();
      await lp.goto(`${base}/login`);
      await waitReady(lp, 'ログイン');
      expectEq(await lp.locator(OPEN).count(), 0, 'ログイン画面の入口');
    } finally {
      await login.close();
    }
    return 'ホーム・取引・詳細・記録する・編集で 1 つ・開く・Esc で閉じて入口へ・ログイン画面には無い';
  });

  // AI2（AC-2）: 同意の段 → ［同意して始める］ で同意の入口へ 1 回送り、会話の段（質問の例 3 つ）。会話の要求は同意の後だけ
  await check('AI2', async () => {
    const { c, p, fake } = await open({ chatConsented: false });
    try {
      await p.goto(`${base}/`);
      await waitReady(p, 'ホーム');
      await openChat(p);
      await p.getByText('同意して始める').waitFor();
      expectEq(await p.locator(`${SHEET} textarea`).count(), 0, '同意の前の欄');
      await p.getByRole('button', { name: '同意して始める' }).click();
      await p.locator(`${SHEET} .chat__preset`).first().waitFor();
      expectEq(await p.locator(`${SHEET} .chat__preset`).count(), 3, '質問の例');
      expectEq(fake.consentPuts, 1, '同意の送信');
      expectEq(fake.chatBodies.length, 0, '同意の前後の会話の要求');
    } finally {
      await c.close();
    }
    return '同意の段 → 同意の入口へ 1 回 → 質問の例 3 つ';
  });

  // AI3（AC-3・AC-12・例 #3・#14）: 幅 360 で質問の例を押すと答えが表示され、読み上げの領域の文は答えが終わったときに 1 回だけ
  // 替わる。強調・箇条書き・用語のリンクを組み、横のはみ出し 0
  await check('AI3', async () => {
    const { c, p, errors } = await open({}, [360, 780]);
    try {
      await p.goto(`${base}/record`);
      await waitReady(p, '記録する');
      await openChat(p);
      await p.evaluate((sel) => {
        window.__announces = [];
        const st = document.querySelector(`${sel} [role="status"]`);
        new MutationObserver(() => window.__announces.push(st.textContent)).observe(st, {
          childList: true,
          characterData: true,
          subtree: true,
        });
      }, SHEET);
      await askPreset(p);
      const r = await p.evaluate((sel) => {
        const d = document.querySelector(sel);
        return {
          announces: window.__announces.filter((t) => t),
          strong: d.querySelectorAll('.chat__answer strong').length,
          li: d.querySelectorAll('.chat__answer li').length,
          link: d.querySelectorAll('.chat__answer a.glink').length,
          log: d.querySelector('[role="log"]')?.getAttribute('aria-live'),
        };
      }, SHEET);
      expectEq(r.announces.length, 1, '読み上げの領域の替わった回数');
      if (!r.announces[0].startsWith('AI の答え: ')) throw new Error('読み上げの文が答えでない');
      expectEq(r.log, 'off', '会話の枠の aria-live');
      expectEq(r.strong, 1, '強調');
      expectEq(r.li, 3, '箇条書き');
      expectEq(r.link, 1, '用語のリンク');
      expectEq(await overflowOf(p), 0, '横スクロール');
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '幅 360 で答えを表示・読み上げは終わりの 1 回・強調 1・箇条書き 3・用語のリンク 1・横スクロール 0';
  });

  // AI4（AC-6・AC-12・例 #8）: 戻るでシートを閉じ（画面は替わらない）、開き直すと会話が残る。用語のリンクで用語集へ移ると閉じる
  await check('AI4', async () => {
    const { c, p } = await open();
    try {
      await p.goto(`${base}/trades`);
      await waitReady(p, '取引');
      await openChat(p);
      await askPreset(p);
      await p.goBack();
      await p.waitForFunction((sel) => !document.querySelector(sel)?.open, SHEET);
      expectEq(path(p), '/trades', '戻った後の URL');
      await openChat(p);
      expectEq(await p.locator(`${SHEET} .chat__msg--ai`).count(), 1, '開き直した後の答え');
      // 用語のリンクは会話の上に説明のシート（#324）。説明の ［用語集で見る］ は会話も説明も閉じて用語集へ（#325 までの動き）
      await p.locator(`${SHEET} .chat__answer a.glink`).first().click();
      await p.locator(`${INFO}[open]`).waitFor({ timeout: 5000 });
      await p.locator(`${INFO} .info__glossary`).click();
      await waitReady(p, '用語集');
      expectEq(await isOpen(p), false, '用語集へ移った後の会話');
      expectEq(await p.locator(`${INFO}[open]`).count(), 0, '用語集へ移った後の説明');
      await openChat(p);
      expectEq(await p.locator(`${SHEET} .chat__msg--ai`).count(), 1, '用語集で開いた答え');
    } finally {
      await c.close();
    }
    return '戻るで閉じる・会話が残る・用語 → 説明 → ［用語集で見る］ で用語集へ（会話も説明も閉じる）';
  });

  // AI5（AC-7・例 #10）: 取引の詳細で送った要求の文脈は画面の名前と取引の ID
  await check('AI5', async () => {
    const { c, p, fake } = await open();
    try {
      await p.goto(`${base}/trades/x-d1`);
      await waitReady(p, 'US30 · L');
      await openChat(p);
      await askPreset(p);
      const body = fake.chatBodies.at(-1);
      // #305: 今日の日付と、送る前に計算した trade_detail（判定の要約。金額のキーなし）を添える
      const ctx = body.context ?? {};
      expectEq(`${ctx.screen}/${ctx.tradeId}`, 'trade/x-d1', '文脈');
      expectEq(/^\d{4}-\d{2}-\d{2}$/.test(String(ctx.today)), true, '今日の日付');
      const pre = ctx.precomputed?.[0];
      expectEq(pre?.name, 'trade_detail', '先に計算した道具');
      const detail = JSON.parse(pre?.result ?? '{}');
      expectEq(detail.id, 'x-d1', '先に計算した取引');
      expectEq(/yen|price|capital/i.test(pre?.result ?? ''), false, '金額のキーなし');
      expectEq(body.messages.length, 1, '発言の数');
    } finally {
      await c.close();
    }
    return '文脈 = trade・x-d1';
  });

  // AI6（AC-5・例 #6）: 会話の要求が 403 consent_required なら同意の段（使えないアカウントの画面にならない）
  await check('AI6', async () => {
    const { c, p, fake } = await open();
    try {
      await p.goto(`${base}/`);
      await waitReady(p, 'ホーム');
      await openChat(p);
      fake.chatConsented = false;
      await p.locator(`${SHEET} .chat__preset`).first().click();
      await p.getByText('同意して始める').waitFor();
      expectEq(
        await p.getByText('このアカウントでは使えません').count(),
        0,
        '使えないアカウントの画面',
      );
      await p.getByRole('button', { name: '同意して始める' }).click();
      await p.getByRole('button', { name: 'もう一度' }).click();
      await p.locator(`${SHEET} .chat__msg--ai .chat__answer`).first().waitFor();
    } finally {
      await c.close();
    }
    return '403 consent_required → 同意の段 → 同意 → もう一度で答え';
  });

  // AI7（例 #14 の広い形）: 幅 1440 は入口が左のサイドバーの中（#134）・シートは右のパネル（幅 420px 以下・右端そろえ）・横スクロール 0
  await check('AI7', async () => {
    const { c, p } = await open({}, [1440, 900]);
    try {
      await p.goto(`${base}/`);
      await waitReady(p, 'ホーム');
      const inHead = await p.evaluate(
        (sel) => !!document.querySelector(sel)?.closest('.apphead__inner'),
        OPEN,
      );
      expectEq(inHead, true, '入口がサイドバーの中');
      await openChat(p);
      await askPreset(p);
      const r = await p.evaluate((sel) => {
        const b = document.querySelector(sel).getBoundingClientRect();
        return { w: Math.round(b.width), right: Math.round(window.innerWidth - b.right) };
      }, SHEET);
      if (r.w > 421) throw new Error(`パネルの幅 ${r.w}px`);
      expectEq(r.right, 0, 'パネルの右端');
      expectEq(await overflowOf(p), 0, '横スクロール');
    } finally {
      await c.close();
    }
    return '入口は上の帯の中・右のパネル（幅 420 以下）・横スクロール 0';
  });

  // AI9（N1）: 押した後の理由が出ている状態で打ち始めても、打った文字が戻らず、IME の変換（CDP の imeSetComposition）が
  // 切れない。打った直後の Enter で、打った文字のまま送り、欄が空になる
  await check('AI9', async () => {
    const { c, p, fake } = await open({}, [360, 780]);
    try {
      await p.goto(`${base}/`);
      await waitReady(p, 'ホーム');
      await openChat(p);
      const input = p.locator('#chat-input');
      await p.getByRole('button', { name: '送る' }).click();
      await p.locator('#chat-reason').waitFor();
      await input.focus();
      await p.keyboard.type('LC to', { delay: 0 });
      const cdp = await c.newCDPSession(p);
      await cdp.send('Input.imeSetComposition', { text: 'は', selectionStart: 1, selectionEnd: 1 });
      await p.waitForTimeout(50);
      await cdp.send('Input.imeSetComposition', {
        text: 'はな',
        selectionStart: 2,
        selectionEnd: 2,
      });
      await p.waitForTimeout(50);
      const mid = await input.inputValue();
      if (!mid.startsWith('LC to')) throw new Error(`変換中の値 ${mid}`);
      await cdp.send('Input.insertText', { text: '話' });
      await p.waitForTimeout(50);
      expectEq(await input.inputValue(), 'LC to話', '確定した値');
      expectEq(await p.locator('#chat-reason').count(), 0, '打った後の理由');
      await p.keyboard.type('X', { delay: 0 });
      await p.keyboard.press('Enter');
      await p.locator(`${SHEET} .chat__msg--ai .chat__answer`).first().waitFor();
      expectEq(fake.chatBodies.at(-1).messages[0].content[0].text, 'LC to話X', '送った文');
      expectEq(await input.inputValue(), '', '送った後の欄');
    } finally {
      await c.close();
    }
    return '理由の後に打っても戻らない・IME の変換が続く・打った直後の Enter で打った文のまま送る';
  });

  // AI10（#306 の AC-1・AC-6・AC-7）: 記録する画面（幅 360）で聞くと文脈に下書き（LC の価格・一言の値なし）。AI の案は答えの下の
  // カードになり、押すまで下書きは変わらない。［入れる］ で「入れました」と ［元に戻す］、［元に戻す］ で ［入れる］ に戻る。
  // 当たり 44px・横スクロール 0。ホームで聞いた要求には下書きが無い
  await check('AI10', async () => {
    const fee = { field: 'feeYen', value: '220', reason: '架空の理由: 手数料は 220 円' };
    const suggest = [
      ['accepted', { counted: true }],
      [
        'done',
        {
          stop_reason: 'tool_use',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_f1',
              name: 'suggest_fields',
              input: { suggestions: [fee] },
            },
          ],
        },
      ],
    ];
    const said = '手数料の案を出しました。';
    const after = [
      ['accepted', { counted: false }],
      ['text', { text: said }],
      ['done', { stop_reason: 'end_turn', content: [{ type: 'text', text: said }] }],
    ];
    const { c, p, fake, errors } = await open(
      { chats: [{ events: suggest }, { events: after }] },
      [360, 780],
    );
    try {
      await p.goto(`${base}/record`);
      await waitReady(p, '記録する');
      await openChat(p);
      await p.locator(`#chat-input`).fill('手数料は 220 円でした');
      await p.locator(`${SHEET} .chat__send`).click();
      const card = p.locator(`${SHEET} .chat__fill-item`);
      await card.first().waitFor({ timeout: 10000 });
      await settle(p);
      const ctx = fake.chatBodies[0]?.context ?? {};
      expectEq(ctx.screen, 'record', '文脈の画面');
      expectEq(ctx.draft?.form, 'record', '文脈の下書きの形');
      const own = (ctx.draft?.fields ?? []).filter((f) =>
        ['lc', 'brokenCondition', 'lcMove', 'timeframeChange'].includes(f.field),
      );
      expectEq(own.length, 4, '本人の欄の数');
      expectEq(
        own.some((f) => 'value' in f),
        false,
        '本人の欄の値',
      );
      const second = fake.chatBodies[1]?.messages?.[2]?.content?.[0];
      expectEq(JSON.parse(second?.content ?? '{}').shown_count, 1, '道具の結果の案の数');
      expectEq(await card.count(), 1, 'カードの数');
      const m = await measure(p, true, TAP);
      expectEq(m.small.length, 0, '当たり<44');
      expectEq(await overflowOf(p), 0, '横スクロール');
      if (opts.shots) await p.screenshot({ path: join(opts.shots, '360x780-dark-chat-fill.png') });
      await p.getByRole('button', { name: '手数料 に 220 を入れる' }).click();
      await p.locator(`${SHEET} .chat__fill-done`).waitFor({ timeout: 5000 });
      const undo = p.locator(`${SHEET} .chat__fill-actions button`, { hasText: '元に戻す' });
      expectEq(await undo.count(), 1, '［元に戻す］');
      await undo.click();
      await p.getByRole('button', { name: '手数料 に 220 を入れる' }).waitFor({ timeout: 5000 });
      // ホームで聞いた要求には下書きを添えない
      await p.keyboard.press('Escape');
      await p.waitForFunction((sel) => !document.querySelector(sel)?.open, SHEET);
      await gotoAcrossUnload(p, `${base}/`);
      await waitReady(p, 'ホーム');
      await openChat(p);
      await p.locator(`#chat-input`).fill('こんにちは');
      await p.locator(`${SHEET} .chat__send`).click();
      await p.locator(`${SHEET} .chat__msg--ai .chat__answer`).last().waitFor({ timeout: 10000 });
      expectEq('draft' in (fake.chatBodies.at(-1)?.context ?? {}), false, 'ホームの文脈の下書き');
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '幅 360 の記録する画面: 文脈に下書き（本人の欄は値なし）・案のカード 1・押すと入れました と ［元に戻す］・戻すと ［入れる］・当たり 44・横スクロール 0・ホームは下書きなし';
  });

  // AI-B1（#324 の AC-1・AC-2・AC-5・例 1〜5・8）: 取引 → 会話（枠を途中まで）→ 用語「LC」→ 会話の上に説明（URL は同じ・段 2）→
  // （戻るの形だけ: 説明の中の言葉をたどる → 戻るで LC）→ 戻る / Esc / ✕ で説明だけ閉じる・会話の枠の位置 ±1px・フォーカスは押した
  // 用語のリンク・段 1 → 戻るで会話が閉じる・段 0 → 戻るでホーム。幅 1280 は説明の枠が窓の内側
  await check('AI-B1', async () => {
    const done = [];
    for (const size of [
      [390, 844],
      [1280, 800],
    ]) {
      for (const how of ['back', 'escape', 'close']) {
        const { c, p, errors } = await open({ chats: termChats() }, size);
        let anchored = '';
        try {
          await p.goto(`${base}/trades`);
          await waitReady(p, '取引');
          await openChat(p);
          await askPreset(p);
          await p.locator(TERM).first().waitFor({ timeout: 10000 });
          await p.evaluate((sel) => {
            document.querySelector(sel)?.scrollIntoView({ block: 'center' });
          }, TERM);
          await settle(p);
          const y1 = await bodyTop(p);
          if (!(y1 > 0)) throw new Error(`会話の枠がスクロールしていない（scrollTop ${y1}）`);
          await p.locator(TERM).first().click();
          await p.locator(`${INFO}[open]`).waitFor({ timeout: 5000 });
          await waitBack(p, 2);
          await settle(p);
          expectEq(await isOpen(p), true, '説明を開いた後の会話');
          expectEq(path(p), '/trades', '説明を開いた後の URL');
          expectEq(await infoTitle(p), 'LC', '説明の題');
          if (size[0] >= 1280) {
            const r = await p.evaluate(
              ([sel, term]) => {
                const b = document.querySelector(`${sel}[open]`)?.getBoundingClientRect();
                const a = document.querySelector(term)?.getBoundingClientRect();
                if (!b || !a) return null;
                // 吹き出しが押したリンクに付いたか（リンクの上下 16px 以内に枠の端がある）
                const near = Math.min(Math.abs(b.top - a.bottom), Math.abs(b.bottom - a.top)) <= 16;
                return {
                  l: b.left,
                  t: b.top,
                  r: b.right,
                  b: b.bottom,
                  w: innerWidth,
                  h: innerHeight,
                  near,
                };
              },
              [INFO, TERM],
            );
            if (!r || r.l < 0 || r.t < 0 || r.r > r.w || r.b > r.h)
              throw new Error(`説明の枠が窓の外 ${JSON.stringify(r)}`);
            // 広い形の吹き出し（data-form = wide。#134）か、下のシート・中央か
            anchored = r.near ? 'リンクの吹き出し' : '下のシート / 中央';
          }
          if (how === 'back') {
            // 説明の中の言葉をたどる → 戻るで LC（「i」と同じ規則。例 5）
            await p.locator(`${INFO}[open] .info__content a.glink`).first().click();
            await waitBack(p, 3);
            await settle(p);
            if ((await infoTitle(p)) === 'LC') throw new Error('たどった後の題が LC のまま');
            await p.goBack();
            await waitBack(p, 2);
            await settle(p);
            expectEq(await infoTitle(p), 'LC', 'たどって戻った後の題');
            await p.goBack();
          } else if (how === 'escape') await p.keyboard.press('Escape');
          else await p.locator(`${INFO}[open] .sheet__close`).click();
          await p.waitForFunction((sel) => !document.querySelector(`${sel}[open]`), INFO);
          await waitBack(p, 1);
          await settle(p);
          expectEq(await isOpen(p), true, '説明を閉じた後の会話');
          expectEq(path(p), '/trades', '説明を閉じた後の URL');
          const top = await bodyTop(p);
          if (Math.abs(top - y1) > 1) throw new Error(`会話の枠の位置 ${top}（期待 ${y1} ±1）`);
          const focused = await p.evaluate(
            (sel) => document.activeElement === document.querySelector(sel),
            TERM,
          );
          expectEq(focused, true, 'フォーカスが押した用語のリンク');
          await p.goBack();
          await p.waitForFunction((sel) => !document.querySelector(sel)?.open, SHEET);
          await waitBack(p, 0);
          expectEq(path(p), '/trades', '会話を閉じた後の URL');
          await p.goBack();
          await waitReady(p, 'ホーム');
          expectEq(path(p), '/', 'もう 1 回の戻る');
          expectEq(errors.length, 0, 'ページのエラー');
          done.push(`${size[0]}/${how}${anchored ? `（${anchored}）` : ''}`);
        } catch (e) {
          throw new Error(
            `${size[0]} ${how}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`,
          );
        } finally {
          await c.close();
        }
      }
    }
    return `用語 → 会話の上に説明（段 2・URL 同じ）→ 閉じると会話の位置 ±1px・リンクにフォーカス → 会話 → ホーム（${done.join('・')}）`;
  });

  // IG1（#325 の例 1〜3）: 取引の詳細の「i」→ 説明の中の言葉を 1 つたどる → 本文を下まで → ［用語集で見る］ → 用語集（‹ は
  // 「用語の説明」）→ 戻る / ‹ で説明が開き直す（たどった言葉・本文の位置 ±1px・［用語集で見る］ にフォーカス・段 2）→ 戻るで 1 つ前の
  // 言葉 → 戻るで閉じる（段 0・URL は詳細のまま）
  await check('IG1', async () => {
    const done = [];
    for (const size of [
      [390, 844],
      [1280, 800],
    ]) {
      for (const how of ['back', 'bar']) {
        const { c, p, errors } = await open({}, size);
        try {
          await p.goto(`${base}/trades/x-d1`);
          await waitReady(p, 'US30 · L');
          // 広い形は取引のタブの分割（#135）: 一覧の題の「i」でなく右の詳細の「i」
          const scope =
            (await p.locator('[data-pane="detail"]').count()) > 0 ? '[data-pane="detail"]' : 'main';
          const tip = p.locator(`${scope} button.info`).first();
          const tipName = await tip.getAttribute('aria-label');
          await tip.scrollIntoViewIfNeeded();
          await tip.click();
          await p.locator(`${INFO}[open]`).waitFor({ timeout: 5000 });
          await waitBack(p, 1);
          await settle(p);
          const t1 = await infoTitle(p);
          const link = p.locator(`${INFO}[open] .info__content a.glink`).first();
          if ((await link.count()) === 0) throw new Error(`「${t1}」の説明にたどる言葉が無い`);
          await link.click();
          await waitBack(p, 2);
          await settle(p);
          const t2 = await infoTitle(p);
          if (t2 === t1) throw new Error('たどった後の題が同じ');
          const s1 = await p.evaluate((sel) => {
            const b = document.querySelector(`${sel}[open] .sheet__body`);
            if (!b) return -1;
            b.scrollTop = b.scrollHeight;
            return b.scrollTop;
          }, INFO);
          await p.locator(`${INFO}[open] .info__glossary`).click();
          await waitReady(p, '用語集');
          expectEq(await p.locator(`${INFO}[open]`).count(), 0, '用語集での説明');
          expectEq(
            (await p.locator('.appbar__back .appbar__backlabel').first().textContent())?.trim(),
            '用語の説明',
            '用語集の ‹ の名前',
          );
          if (how === 'bar') await p.locator('.appbar__back').first().click();
          else await p.goBack();
          await waitReady(p, 'US30 · L');
          await p.locator(`${INFO}[open]`).waitFor({ timeout: 5000 });
          await waitBack(p, 2);
          await settle(p);
          expectEq(path(p), '/trades/x-d1', '戻った先の URL');
          expectEq(await infoTitle(p), t2, '開き直した説明（たどった言葉）');
          const top = await p.evaluate(
            (sel) => document.querySelector(`${sel}[open] .sheet__body`)?.scrollTop ?? -1,
            INFO,
          );
          if (Math.abs(top - s1) > 1) throw new Error(`説明の本文の位置 ${top}（期待 ${s1} ±1）`);
          const focused = await p.evaluate(
            (sel) =>
              document.activeElement === document.querySelector(`${sel}[open] .info__glossary`),
            INFO,
          );
          expectEq(focused, true, 'フォーカスが ［用語集で見る］');
          await p.goBack();
          await waitBack(p, 1);
          await settle(p);
          expectEq(await infoTitle(p), t1, '戻るで 1 つ前の言葉');
          await p.goBack();
          await p.waitForFunction((sel) => !document.querySelector(`${sel}[open]`), INFO);
          await waitBack(p, 0);
          expectEq(path(p), '/trades/x-d1', '説明を閉じた後の URL');
          // 開き直した説明を閉じたら、開いた「i」へ（body に落とさない。レビュー N2）
          const back = await p.evaluate(
            (name) =>
              document.activeElement?.matches('main button.info') === true &&
              document.activeElement.getAttribute('aria-label') === name,
            tipName,
          );
          expectEq(back, true, '閉じた後のフォーカスが開いた「i」');
          expectEq(errors.length, 0, 'ページのエラー');
          done.push(`${size[0]}/${how}`);
        } catch (e) {
          throw new Error(
            `${size[0]} ${how}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`,
          );
        } finally {
          await c.close();
        }
      }
    }
    return `「i」→ たどる → ［用語集で見る］（‹ 用語の説明）→ 戻ると説明（たどった言葉・位置 ±1px・ボタンにフォーカス）→ 前の言葉 → 閉じる（${done.join('・')}）`;
  });

  // IG1-R（#325 の R4・レビュー N5）: 詳細の「i」→ ［用語集で見る］ → 用語集で再読み込み → ‹ は来た画面の名前（開き直せない）→
  // 戻る 1 回で詳細（説明は開かない・段 0。空振りしない）
  await check('IG1-R', async () => {
    const { c, p, errors } = await open();
    try {
      await p.goto(`${base}/trades/x-d1`);
      await waitReady(p, 'US30 · L');
      const tip = p.locator('main button.info').first();
      await tip.scrollIntoViewIfNeeded();
      await tip.click();
      await p.locator(`${INFO}[open]`).waitFor({ timeout: 5000 });
      await waitBack(p, 1);
      await p.locator(`${INFO}[open] .info__glossary`).click();
      await waitReady(p, '用語集');
      await p.reload();
      await waitReady(p, '用語集');
      const label = (
        await p.locator('.appbar__back .appbar__backlabel').first().textContent()
      )?.trim();
      if (label === '用語の説明') throw new Error('再読み込みの後も ‹ が「用語の説明」');
      await p.goBack();
      await waitReady(p, 'US30 · L');
      await waitBack(p, 0);
      await settle(p);
      expectEq(await p.locator(`${INFO}[open]`).count(), 0, '再読み込みの後に戻った説明');
      expectEq(path(p), '/trades/x-d1', '戻った先の URL');
      expectEq(errors.length, 0, 'ページのエラー');
      return `再読み込みの後の ‹ は「${label}」・戻る 1 回で詳細（説明なし・段 0）`;
    } finally {
      await c.close();
    }
  });

  // AI-B7（#325 の例 4・5）: 会話 → 用語（説明を重ねる）→ 説明の中でたどる → ［用語集で見る］ → 用語集（会話も説明も見えない）→
  // 戻る → 会話と説明の 2 枚が開き直す（段 3・会話の枠の位置 ±1px）→ 戻るで 1 つ前の言葉 → 戻るで説明が閉じ、会話（押した用語の
  // リンクにフォーカス）→ 戻るで会話が閉じる → 戻るでホーム
  await check('AI-B7', async () => {
    const done = [];
    for (const size of [
      [390, 844],
      [1280, 800],
    ]) {
      const { c, p, errors } = await open({ chats: termChats() }, size);
      try {
        await p.goto(`${base}/trades`);
        await waitReady(p, '取引');
        await openChat(p);
        await askPreset(p);
        await p.locator(TERM).first().waitFor({ timeout: 10000 });
        await p.evaluate((sel) => {
          document.querySelector(sel)?.scrollIntoView({ block: 'center' });
        }, TERM);
        await settle(p);
        const y1 = await bodyTop(p);
        await p.locator(TERM).first().click();
        await p.locator(`${INFO}[open]`).waitFor({ timeout: 5000 });
        await waitBack(p, 2);
        await p.locator(`${INFO}[open] .info__content a.glink`).first().click();
        await waitBack(p, 3);
        await settle(p);
        const t2 = await infoTitle(p);
        await p.locator(`${INFO}[open] .info__glossary`).click();
        await waitReady(p, '用語集');
        expectEq(await isOpen(p), false, '用語集での会話');
        expectEq(await p.locator(`${INFO}[open]`).count(), 0, '用語集での説明');
        await p.goBack();
        await waitReady(p, '取引');
        await p.locator(`${INFO}[open]`).waitFor({ timeout: 5000 });
        await waitBack(p, 3);
        await settle(p);
        expectEq(await isOpen(p), true, '戻った後の会話');
        expectEq(path(p), '/trades', '戻った先の URL');
        expectEq(await infoTitle(p), t2, '開き直した説明（たどった言葉）');
        // 説明が会話の上（重なりの順も下 → 上）
        const onTop = await p.evaluate((sel) => {
          const d = document.querySelector(`${sel}[open]`);
          const r = d?.querySelector('.sheet__title')?.getBoundingClientRect();
          if (!d || !r) return false;
          return (
            document
              .elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
              ?.closest('dialog') === d
          );
        }, INFO);
        expectEq(onTop, true, '説明が会話の上');
        const top = await bodyTop(p);
        if (Math.abs(top - y1) > 1) throw new Error(`会話の枠の位置 ${top}（期待 ${y1} ±1）`);
        await p.goBack();
        await waitBack(p, 2);
        await settle(p);
        expectEq(await infoTitle(p), 'LC', '戻るで 1 つ前の言葉');
        await p.goBack();
        await p.waitForFunction((sel) => !document.querySelector(`${sel}[open]`), INFO);
        await waitBack(p, 1);
        await settle(p);
        expectEq(await isOpen(p), true, '説明を閉じた後の会話');
        const focused = await p.evaluate(
          (sel) => document.activeElement === document.querySelector(sel),
          TERM,
        );
        expectEq(focused, true, 'フォーカスが押した用語のリンク');
        await p.goBack();
        await p.waitForFunction((sel) => !document.querySelector(sel)?.open, SHEET);
        await waitBack(p, 0);
        await p.goBack();
        await waitReady(p, 'ホーム');
        expectEq(path(p), '/', 'もう 1 回の戻る');
        expectEq(errors.length, 0, 'ページのエラー');
        done.push(String(size[0]));
      } catch (e) {
        throw new Error(`${size[0]}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
      } finally {
        await c.close();
      }
    }
    return `会話 → 用語 → たどる → ［用語集で見る］ → 戻ると会話と説明が開き直す（段 3・位置 ±1px）→ 1 つずつ閉じる → ホーム（${done.join('・')}）`;
  });

  // AI-B2（#323 の AC-1・例 1〜4）: 取引（窓を下まで）→ 会話（枠を途中まで）→ 札 → 詳細（上の帯の ‹ は「AI に聞く」）→ 戻る / ‹ で
  // 会話が開いたまま・枠の位置 ±1px・フォーカスは押した札 → 戻る（または ✕）で会話が閉じ、窓の位置 ±1px・段 0 → 戻るでホーム
  await check('AI-B2', async () => {
    const done = [];
    for (const size of [
      [390, 844],
      [1280, 800],
    ]) {
      for (const how of ['back', 'bar', 'close']) {
        const { c, p, errors } = await open({ chats: cardChats() }, size);
        try {
          await p.goto(`${base}/trades`);
          await waitReady(p, '取引');
          const { y0, y1 } = await toCard(p);
          await pressCard(p, expectEq, isOpen);
          expectEq(
            (await p.locator('.appbar__back .appbar__backlabel').first().textContent())?.trim(),
            'AI に聞く',
            '上の帯の ‹ の名前',
          );
          if (how === 'bar') await p.locator('.appbar__back').first().click();
          else await p.goBack();
          await expectReopened(p, y1, '/trades', expectEq, path);
          if (how === 'close') await p.locator(`${SHEET} .sheet__close`).click();
          else await p.goBack();
          await p.waitForFunction((sel) => !document.querySelector(sel)?.open, SHEET);
          await waitBack(p, 0);
          await settle(p);
          expectEq(path(p), '/trades', '会話を閉じた後の URL');
          const y = await p.evaluate(() => window.scrollY);
          if (Math.abs(y - y0) > 1) throw new Error(`窓の位置 ${y}（期待 ${y0} ±1）`);
          await p.goBack();
          await waitReady(p, 'ホーム');
          expectEq(path(p), '/', 'もう 1 回の戻る');
          expectEq(errors.length, 0, 'ページのエラー');
          done.push(`${size[0]}/${how}`);
        } catch (e) {
          throw new Error(
            `${size[0]} ${how}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`,
          );
        } finally {
          await c.close();
        }
      }
    }
    return `札 → 詳細（‹ AI に聞く）→ 戻ると会話・位置 ±1px・札にフォーカス → 閉じると窓の位置 ±1px → ホーム（${done.join('・')}）`;
  });

  // AI-B3（#323 の AC-2・例 5）: 記録する画面（書きかけあり）の上の会話 → 札 → 「残っています」が出ない → 戻る → /record・欄の値が残る・
  // 会話が開いている
  await check('AI-B3', async () => {
    const { c, p } = await open({ chats: cardChats() }, [390, 844]);
    try {
      await p.goto(`${base}/record`);
      await waitReady(p, '記録する');
      await toReview(p);
      await p.locator('#record-lc').fill('100.5');
      await settle(p);
      const { y1 } = await toCard(p);
      await pressCard(p, expectEq, isOpen);
      await settle(p);
      expectEq(
        await p.locator('.toast', { hasText: '記録の入力は残っています' }).count(),
        0,
        '「残っています」の知らせ',
      );
      await p.goBack();
      // 1 段目から進んだ 2 段目の戻るの層（#327）も会話の下に戻る（段 2）
      await expectReopened(p, y1, '/record', expectEq, path, 2);
      expectEq(await p.locator('#record-lc').inputValue(), '100.5', '書きかけの LC');
      // 戻るは 会話 → 1 段目 の順
      await p.goBack();
      await p.locator(`${SHEET}[open]`).waitFor({ state: 'detached', timeout: 5000 });
      await waitBack(p, 1);
      expectEq(await p.locator('#record-lc').isVisible(), true, '会話を閉じた後は 2 段目');
      await p.goBack();
      await p.locator('form.record[data-stage="input"]').waitFor({ timeout: 5000 });
      await waitBack(p, 0);
      expectEq(path(p), '/record', '次の戻るで 1 段目');
    } finally {
      await c.close();
    }
    return '記録する画面の上の会話 → 札 → 知らせなし → 戻ると /record・書きかけ・会話 → 戻る = 会話を閉じる → 戻る = 1 段目（#327）';
  });

  // AI-B4（#323 の AC-3・例 6）: 札 → 詳細で再読み込み → 戻る 1 回で /trades・会話は閉じている・段なし
  await check('AI-B4', async () => {
    const { c, p } = await open({ chats: cardChats() }, [390, 844]);
    try {
      await p.goto(`${base}/trades`);
      await waitReady(p, '取引');
      await toCard(p);
      await pressCard(p, expectEq, isOpen);
      await p.reload();
      await waitReady(p, 'US30 · L');
      await p.goBack();
      await waitReady(p, '取引');
      await waitBack(p, 0);
      await settle(p);
      expectEq(path(p), '/trades', '戻った先');
      expectEq(await isOpen(p), false, '会話');
      expectEq(await p.evaluate(() => history.state?.back ?? null), null, 'history.state.back');
      await p.goBack();
      await waitReady(p, 'ホーム');
    } finally {
      await c.close();
    }
    return '再読み込みの後の戻る 1 回で /trades（会話なし・段なし）→ ホーム';
  });

  // AI-B5（#323 の AC-4・例 7）: 札 → 詳細 → 設定のタブ → 取引のタブ（詳細）→ 戻る → /trades（会話なし）→ 戻る → ホーム
  await check('AI-B5', async () => {
    const { c, p } = await open({ chats: cardChats() }, [390, 844]);
    try {
      await p.goto(`${base}/trades`);
      await waitReady(p, '取引');
      await toCard(p);
      await pressCard(p, expectEq, isOpen);
      await p.locator('nav a[href="/settings"]').click();
      await waitReady(p, '設定');
      await p.locator('nav a[href="/trades"]').click();
      await waitReady(p, 'US30 · L');
      await p.goBack();
      await waitReady(p, '取引');
      await waitBack(p, 0);
      await settle(p);
      expectEq(await isOpen(p), false, '会話');
      await p.goBack();
      await waitReady(p, 'ホーム');
      expectEq(path(p), '/', 'もう 1 回の戻る');
    } finally {
      await c.close();
    }
    return '詳細 → 設定 → 取引（詳細）→ 戻る /trades（会話なし）→ ホーム';
  });

  // AI-B6（#323 の AC-5・例 8。レビュー N6）: about:blank → アプリの取引 → 詳細から about:blank に着くまでの戻るの回数が、会話の札で
  // 来たときは会話を使わない道（一覧の行で来た）よりちょうど 1 回多い（会話の段に着いて会話が開く 1 回だけ。履歴に余分な段が
  // 残らない）。途中の各段で、画面の印の深さ + 層の段 = 履歴の位置
  await check('AI-B6', async () => {
    const backsToBlank = async (p) => {
      const off = [];
      for (let i = 1; i <= 10; i++) {
        await p.goBack();
        if (p.url() === 'about:blank') return { n: i, off };
        await settle(p);
        const d = await p.evaluate(() => {
          const s = history.state ?? {};
          return {
            depth: typeof s.appDepth === 'number' ? s.appDepth : -1,
            back: typeof s.back === 'number' ? s.back : 0,
            len: history.length,
          };
        });
        off.push(d);
      }
      return { n: Number.POSITIVE_INFINITY, off };
    };
    const counts = [];
    for (const withChat of [true, false]) {
      const { c, p } = await open({ chats: cardChats() }, [390, 844]);
      try {
        await p.goto('about:blank');
        await p.goto(`${base}/trades`);
        await waitReady(p, '取引');
        if (withChat) {
          await toCard(p);
          await pressCard(p, expectEq, isOpen);
        } else {
          await p.locator('main a[href="/trades/x-d1"]').first().click();
          await waitReady(p, 'US30 · L');
        }
        await settle(p);
        const r = await backsToBlank(p);
        // 各段の (深さ + 層の段) は、戻るたびにちょうど 1 つずつ減る（飛ばす・同じ所に留まる段が無い）
        const pos = r.off.map((d) => d.depth + d.back);
        for (let i = 1; i < pos.length; i++) {
          if (pos[i] !== pos[i - 1] - 1)
            throw new Error(`${withChat ? '会話あり' : '会話なし'}: 段の並び ${pos.join(',')}`);
        }
        counts.push(r.n);
      } finally {
        await c.close();
      }
    }
    expectEq(
      counts[0],
      counts[1] + 1,
      '詳細から about:blank までの戻るの回数（会話あり = なし + 1）',
    );
    return `詳細から about:blank まで 会話あり ${counts[0]} 回・なし ${counts[1]} 回（会話の段の 1 回だけ多い）`;
  });

  // AI8（KEEP-5）: 幅 360 / 390 / 768 / 1440 と横の 844×390・広いのレールの 1024×768（#134）で、入口が画面ごとの上の帯の
  // 操作・題・ホームの日付・殻の行き先と重ならない
  await check('AI8', async () => {
    const hits = [];
    for (const size of [
      [360, 780],
      [390, 844],
      [768, 1024],
      [1440, 900],
      [844, 390],
      [1024, 768],
    ]) {
      const { c, p } = await open({}, size);
      try {
        for (const [href, h1] of [
          ['/', 'ホーム'],
          ['/trades', '取引'],
          ['/trades/x-d1', 'US30 · L'],
          ['/record', '記録する'],
          ['/trades/x-e1/edit', '取引を編集'],
          ['/settings', '設定'],
          ['/settings/accounts', '口座'],
        ]) {
          await p.goto(`${base}${href}`);
          await waitReady(p, h1);
          await settle(p);
          const over = await p.evaluate((sel) => {
            const a = document.querySelector(sel).getBoundingClientRect();
            const out = [];
            for (const el of document.querySelectorAll(
              '.appbar a, .appbar button, .appbar h1, .appbar__sub, .pagehead__title, .pagehead__actions *, .homehead__date, .homehead__title, .appnav__link, .apphead__brand *',
            )) {
              if (el.closest('.apphead__ai')) continue;
              const r = el.getBoundingClientRect();
              if (r.width === 0 || r.height === 0 || getComputedStyle(el).visibility === 'hidden')
                continue;
              const x = Math.min(a.right, r.right) - Math.max(a.left, r.left);
              const y = Math.min(a.bottom, r.bottom) - Math.max(a.top, r.top);
              if (x > 0.5 && y > 0.5) out.push(`${el.tagName.toLowerCase()}.${el.className}`);
            }
            return out;
          }, OPEN);
          for (const o of over) hits.push(`${size[0]} ${href} ${o}`);
        }
      } finally {
        await c.close();
      }
    }
    if (hits.length > 0) throw new Error(`重なり: ${hits.slice(0, 4).join(' / ')}`);
    return '幅 360・390・768・1440・844×390・1024×768 の 7 画面で入口と帯の操作・題・行き先の重なり 0';
  });
}
