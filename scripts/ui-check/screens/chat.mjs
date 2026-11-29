import { join } from 'node:path';
import {
  gotoAcrossUnload,
  measure,
  opts,
  settle,
  settleLayers,
  setupContext,
  TAP,
  waitLayerPushed,
  waitReady,
} from '../base.mjs';
import { installFakeApi } from '../fixtures.mjs';

/**
 * 画面の検査の単位「AI に聞く」（#303・設計書 C88）: 会話のシートの同意の段・答えの出た会話の段を幅 × テーマで測る状態と、
 * 入口 AI1・同意 AI2・答えと読み上げ AI3・戻る AI4・文脈 AI5・同意なしの 403 AI6・広い形 AI7・入口と帯の操作の重なり AI8・発言の欄の打鍵と変換 AI9・
 * 入力の案のカード AI10（#306）。
 * 実際の AI は呼ばない（偽の API が SSE を返す）
 */
export const id = 'chat';
export const title = 'AI に聞く';

const OPEN = '#chat-open';
const SHEET = 'dialog#chat-sheet';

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

/** 手順（AI1〜AI10） */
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
      await p.locator(`${SHEET} .chat__answer a.glink`).first().click();
      await waitReady(p, '用語集');
      expectEq(await isOpen(p), false, '用語集へ移った後のシート');
      await openChat(p);
      expectEq(await p.locator(`${SHEET} .chat__msg--ai`).count(), 1, '用語集で開いた答え');
    } finally {
      await c.close();
    }
    return '戻るで閉じる・会話が残る・用語のリンクで用語集へ（シートは閉じる）';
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

  // AI7（例 #14 の広い形）: 幅 1440 は入口が上の帯の中・シートは右のパネル（幅 420px 以下・右端そろえ）・横スクロール 0
  await check('AI7', async () => {
    const { c, p } = await open({}, [1440, 900]);
    try {
      await p.goto(`${base}/`);
      await waitReady(p, 'ホーム');
      const inHead = await p.evaluate(
        (sel) => !!document.querySelector(sel)?.closest('.apphead__inner'),
        OPEN,
      );
      expectEq(inHead, true, '入口が上の帯の中');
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

  // AI8（KEEP-5）: 幅 360 / 390 / 768 / 1440 で、固定の入口が画面ごとの上の帯の操作・題・ホームの日付・殻の行き先と重ならない
  await check('AI8', async () => {
    const hits = [];
    for (const size of [
      [360, 780],
      [390, 844],
      [768, 1024],
      [1440, 900],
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
    return '幅 360・390・768・1440 の 7 画面で入口と帯の操作・題・行き先の重なり 0';
  });
}
