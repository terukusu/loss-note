import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { barsFramesStep } from '../bars-frames.mjs';
import { barsFullStep } from '../bars-full.mjs';
import { barsIndexStep } from '../bars-index.mjs';
import { barsIndicatorsStep } from '../bars-indicators.mjs';
import { barsMakingStep } from '../bars-making.mjs';
import { barsOpenPnlStep } from '../bars-open-pnl.mjs';
import { barsOptionPnlStep } from '../bars-option-pnl.mjs';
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
  ANSWERED_BARS_BREAK,
  ANSWERED_BARS_GAP,
  ANSWERED_BARS_NOLC,
  ANSWERED_WITH_BARS,
  DAY_ONLY_ANSWERED,
  DAY_ONLY_HALF,
  DAY_ONLY_PENDING,
  exampleTrade,
  FAKE_OPT_QRV,
  FAKE_US30,
  fakeTrade,
  GROUP_TRADES,
  GROUP_X_G2,
  installFakeApi,
  PENDING_BARS_DOC,
  PENDING_BARS_ENTRY_INDEX,
  PENDING_MANY_ENTRIES,
  PENDING_NO_UNDERLYING,
  PENDING_TRADES,
  REVIEW_S1,
  TX_BARS_FAILED,
  TX_BARS_READY,
  waitSaved,
} from '../fixtures.mjs';
import { accountsGroup, chartsGroup, fxGroup, pagesGroup, zoomPagesGroup } from '../groups.mjs';
import {
  closeSheet,
  closeSheets,
  deleteFromDetail,
  EX_E1,
  expectSheetInWindow,
  fillRecord,
  openFields,
  openFieldsScreen,
  openInfo,
  openRecord,
  settleSheet,
  sheetBox,
} from '../helpers.mjs';

/**
 * 画面の検査の単位「取引の詳細」: 詳細（物差し・口座 2 つ・外貨建て・心理・Good / More・チャート 7 枚）と、
 * 置き換え RP1・詳細と編集の「i」DI1・T-D1〜T-D3・H58・判定のピクトグラム D68・D131・物差しを主役に R231・1 つ下と同じ行き先へ戻る BK326・
 * 当時の足（見るだけ）T-D4・足の依頼 T-D5
 */
/** 当時の足の 1 本の幅（px） */
const pitchOf = (p) =>
  p.evaluate(() => Number(document.getElementById('detail-bars-surface').dataset.pitch));

export const id = 'detail';
export const title = '取引の詳細';

/** 画面 × 幅 × テーマで測る状態 */
export async function states(vp) {
  await pagesGroup(vp, id);
  await accountsGroup(vp, id);
  await fxGroup(vp, id);
  await chartsGroup(vp, id);
}

/** 文字の拡大 200% で測る状態 */
export async function zoom(vp) {
  await zoomPagesGroup(vp, id);
}

/** 手順（RP1・DI1・T-D1・H58・T-D2・T-D3・D68・D131・R231・BK326・T-D4・D393・T-D5） */
export async function flows(kit) {
  const {
    browser,
    signedIn,
    base,
    check,
    expectEq,
    recordContext,
    popCount,
    verdictOf,
    drawn,
    OWNER_ACCOUNTS,
    resnapTrade,
  } = kit;
  // RP1（#57 再レビュー 3 の B3・N14）: 「i」を開いて閉じた直後（積んだ段を戻している途中）に画面を置き換える操作（[消す] = 一覧へ・
  // [保存] = 詳細へ）で移っても、戻るで消した取引・保存し終えた編集の画面へ戻らない（積んだ段を戻してから置き換える）。説明のシートは
  // モーダルで、開いている間は後ろを押せない（#129）ので、Esc で閉じてキーで押す・✕ で閉じて速くクリックするの両方
  await check('RP1', async () => {
    const out = [];
    for (const how of ['key', 'click']) {
      const { c, p, errors } = await recordContext();
      try {
        await p.setViewportSize({ width: 360, height: 780 });
        await openRecord(p, base);
        await fillRecord(p, EX_E1);
        await p.locator('#record-submit').click();
        await waitSaved(p, '記録しました');
        await p.goto(`${base}/trades`);
        await waitReady(p, '取引');
        await p.locator('main a[href^="/trades/"]').first().click();
        await p.locator('.verdict').first().waitFor({ timeout: 15000 });
        const detail = new URL(p.url()).pathname;
        // 保存: 詳細 → 編集 →「i」を開いたまま [保存] → 詳細 → 戻る → 詳細（編集の画面ではない）
        await p.locator(`main a[href="${detail}/edit"]`).first().click();
        await waitReady(p, '取引を編集');
        await openInfo(p, '「LC を動かしたか」の説明');
        const save = p.locator('#edit-submit');
        if (how === 'key') {
          await p.keyboard.press('Escape');
          await expectPollAsync(async () => (await popCount(p)) === 0, 'Esc で閉じる');
          await save.focus();
          await p.keyboard.press('Enter');
        } else {
          await closeSheet(p);
          await save.click();
        }
        // 詳細の見出しは取引の名前（読み込み中だけ「取引の詳細」）なので、URL と判定の枠で着いたことを見る
        await expectPollAsync(async () => new URL(p.url()).pathname === detail, '保存の後に詳細へ');
        await p.locator('.verdict').first().waitFor({ timeout: 15000 });
        // 保存の後は前の画面（詳細）へ戻る（9.7 の 6・#127。置き換えではないので、次の戻るは詳細の前 = 一覧。編集の画面へ戻らない）
        await p.goBack();
        await p.waitForTimeout(500);
        expectEq(
          new URL(p.url()).pathname,
          '/trades',
          `${how}: 保存の後の戻る（編集の画面へ戻らない）`,
        );
        // 削除: 詳細で「i」を開いたまま [消す] → 一覧 → 戻る → 一覧より前（消した取引の詳細ではない）
        await p.goto(`${base}${detail}`);
        await p.locator('.verdict').first().waitFor({ timeout: 15000 });
        await openInfo(p, '「判定」の説明');
        if (how === 'key') {
          await p.keyboard.press('Escape');
          await expectPollAsync(async () => (await popCount(p)) === 0, 'Esc で閉じる');
          await deleteFromDetail(p, 'key');
        } else {
          await closeSheet(p);
          await deleteFromDetail(p);
        }
        await waitReady(p, '取引');
        await p.goBack();
        await p.waitForTimeout(500);
        const back = new URL(p.url()).pathname;
        if (back === detail)
          throw new Error(`${how}: 削除の後の戻るで消した取引（${back}）へ戻った`);
        expectEq(errors.length, 0, 'ページのエラー');
        out.push(`${how}: 保存の後の戻る = 一覧（編集へ戻らない）・削除の後の戻る = ${back}`);
      } finally {
        await c.close();
      }
    }
    return `「i」を開いて閉じた直後に置き換える（${out.join(' / ')}）`;
  });

  // DI1（#57 デザインレビューの撮れていなかった状態・レビュー N4）: 取引の詳細（物差し・タップの答えの札の「i」）と編集の画面の
  // 「i」を開き、説明のシートが窓に収まる。幅 320 の物差しの「i」のシートが縦長にならない（幅 200px 以上）
  await check('DI1', async () => {
    const out = [];
    for (const theme of THEMES)
      for (const [w, h] of [
        [320, 700],
        [360, 780],
        [1440, 900],
      ]) {
        const { c, p, errors } = await recordContext();
        try {
          await setupContext(c, theme);
          await p.setViewportSize({ width: w, height: h });
          await openRecord(p, base);
          await fillRecord(p, EX_E1);
          await p.locator('#record-submit').click();
          await waitSaved(p, '記録しました');
          await p.goto(`${base}/trades`);
          await waitReady(p, '取引');
          await p.locator('main a[href^="/trades/"]').first().click();
          await waitDetail(p);
          const rr = await openInfo(p, '「LC の物差し」の説明');
          const width = Math.round(rr.right - rr.left);
          if (width < 200) throw new Error(`${theme} ${w}: 物差しの説明のシートの幅 ${width}px`);
          if (opts.shots && w !== 320)
            await p.screenshot({
              path: join(opts.shots, `${w}x${h}-${theme}-detail-info-ruler.png`),
            });
          // 開いている間は後ろを押せないので、閉じてから次の「i」を押す
          await p.keyboard.press('Escape');
          // 詳細の答えの札には「i」を置かない（#131 のデザインレビュー a1）。問いの説明は編集の画面の同じ問いの「i」で見る
          expectEq(
            await p.locator('.verdict ul.taps__list button.info').count(),
            0,
            `${theme} ${w}: 詳細の札の「i」`,
          );
          await p.locator('main a[href$="/edit"]').first().click();
          await waitReady(p, '取引を編集');
          await openInfo(p, '「時間足を変えたか」の説明');
          if (opts.shots && w !== 320)
            await p.screenshot({
              path: join(opts.shots, `${w}x${h}-${theme}-edit-info-tap.png`),
            });
          await p.keyboard.press('Escape');
          if (w !== 320) {
            await openInfo(p, '「LC を動かしたか」の説明');
            if (opts.shots)
              await p.screenshot({ path: join(opts.shots, `${w}x${h}-${theme}-edit-info.png`) });
          }
          expectEq(errors.length, 0, 'ページのエラー');
          out.push(`${theme} ${w}${w === 320 ? `（物差しのシート ${width}px）` : ''}`);
        } finally {
          await c.close();
        }
      }
    return `詳細の物差し・編集の画面の 3 つのタップの「i」が窓に収まる・詳細の札に「i」なし（${out.join(' / ')}）`;
  });

  await check('T-D1', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await p.goto(`${base}/trades/x-d1`);
      await waitReady(p, 'US30 · L');
      await p.locator('canvas.chartview__canvas').nth(1).waitFor();
      const v = await verdictOf(p);
      expectEq(v.badge, 'B 悪い損失', '判定');
      if (!v.text.includes('−1.6R') || !v.text.includes('0.5%'))
        throw new Error(`判定の枠: ${v.text}`);
      for (const want of [
        'LC を広げた（99.5 → 99.2）',
        '時間足を変えた（4 時間足 → 日足・チャートから）',
      ]) {
        if (!v.reasons.includes(want)) throw new Error(`理由に「${want}」が無い`);
      }
      await expectPollAsync(async () => (await drawn(p)).every((d) => d.alpha > 0), '2 枚が描ける');
      const d = await drawn(p);
      expectEq(
        d.map((x) => x.label).join(' / '),
        'エントリー時のチャート（4 時間足）を大きく見る / 決済時のチャート（日足）を大きく見る',
        'チャートの名前',
      );
      const tfs = await p.locator('.dchart__cap').allTextContents();
      expectEq(tfs.join(' / '), 'エントリー時 · 4 時間足 / 決済時 · 日足', '時間足');
      // 2 枠は横に並ぶ（#131 AC-5。上端が揃い、左右に分かれる）
      const boxes = await p.locator('.dchart').evaluateAll((es) =>
        es.map((e) => {
          const r = e.getBoundingClientRect();
          return { top: Math.round(r.top), left: Math.round(r.left) };
        }),
      );
      if (boxes.length !== 2 || boxes[0].top !== boxes[1].top || boxes[0].left >= boxes[1].left)
        throw new Error(`2 枠が横に並ばない: ${JSON.stringify(boxes)}`);
      // 押すと全画面で見る層（黒い面・✕）。窓いっぱい・canvas が描ける・Esc で閉じて枠へフォーカスが戻る
      await p.locator('#detail-chart-exit').click();
      const viewer = p.locator('#detail-chart-viewer[open]');
      await viewer.waitFor({ state: 'visible', timeout: 5000 });
      await settle(p);
      const vr = await viewer.evaluate((e) => {
        const r = e.getBoundingClientRect();
        const c = e.querySelector('canvas');
        const px = c?.getContext('2d')?.getImageData(c.width >> 1, c.height >> 1, 1, 1).data;
        return {
          w: Math.round(r.width),
          h: Math.round(r.height),
          vw: window.innerWidth,
          vh: window.innerHeight,
          title: e.querySelector('h2')?.textContent ?? '',
          label: c?.getAttribute('aria-label') ?? '',
          alpha: px ? px[3] : 0,
        };
      });
      if (vr.w !== vr.vw || vr.h !== vr.vh)
        throw new Error(`層が窓いっぱいでない: ${JSON.stringify(vr)}`);
      expectEq(vr.title, '決済時 · 日足', '層の題');
      expectEq(vr.label, '決済時のチャート（日足）', '層の画像の名前');
      if (vr.alpha === 0) throw new Error('層の canvas が描けていない');
      await p.keyboard.press('Escape');
      await expectPollAsync(
        async () => (await p.locator('#detail-chart-viewer[open]').count()) === 0,
        'Esc で層を閉じる',
      );
      await expectPollAsync(
        async () => (await p.evaluate(() => document.activeElement?.id)) === 'detail-chart-exit',
        '閉じたら枠へフォーカス',
      );
      expectEq(new URL(p.url()).pathname, '/trades/x-d1', '層を閉じても詳細のまま');
      expectEq(fake.chartGets.join(' '), 'x-d1-entry x-d1-exit', 'チャートの GET');
      // 横の形でも窓いっぱい（前は右の 400px のパネルになっていた。#447・ui-guidelines 9.3）
      const size = p.viewportSize();
      await p.setViewportSize({ width: 844, height: 390 });
      await settle(p);
      await p.locator('#detail-chart-exit').click();
      await viewer.waitFor({ state: 'visible', timeout: 5000 });
      await settle(p);
      const wide = await viewer.boundingBox();
      expectEq(`${Math.round(wide.width)}x${Math.round(wide.height)}`, '844x390', '横の形の層');
      await p.keyboard.press('Escape');
      await p.setViewportSize(size);
      await settle(p);
      expectEq(await p.locator('img').count(), 0, 'img の数');
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return 'B・−1.6R・0.5%・2 つの理由、2 枚のチャート（API のバイト列を canvas に描く）を横に並べ名前 · 時間足、押すと窓いっぱいの層（Esc で閉じて枠へ）';
  });

  // Issue #58: 詳細の見出しの下の行に保有時間（エントリーの時刻のある取引だけ）と、記録する画面の「取引」の枠の
  // エントリーの時刻（決済の時刻と並ぶ・「ほかの欄」に無い）。幅 360 で見出しの下の行がはみ出さない
  await check('H58', async () => {
    const { c, p, errors } = await recordContext();
    const out = [];
    try {
      await p.setViewportSize({ width: 360, height: 780 });
      await p.goto(`${base}/trades/x-r3`);
      await waitReady(p, 'US30 · S');
      const when = (await p.locator('.detail__when').textContent()) ?? '';
      if (!when.includes('· 保有 2 日 4 時間')) throw new Error(`x-r3 の見出しの下: ${when}`);
      const over = await p.evaluate(() => {
        const e = document.querySelector('.detail__when');
        const r = e?.getBoundingClientRect();
        return r ? r.right - document.documentElement.clientWidth : 0;
      });
      if (over > 0.5) throw new Error(`見出しの下の行が ${over}px はみ出す`);
      // 360 はエントリーの時刻を頭に出さない・1440 は出す（デザインレビュー 5）
      if (await p.locator('.detail__entry').isVisible())
        throw new Error('360 でエントリーの時刻が見える');
      await p.setViewportSize({ width: 1440, height: 900 });
      // 1440 は取引のタブの分割（#135）で詳細を描き直すので、読み込み終わるまで待つ
      await p
        .locator('.split__detail .detail__entry')
        .waitFor({ state: 'visible', timeout: 15000 });
      const wide = (await p.locator('.detail__entry').textContent()) ?? '';
      if (!(await p.locator('.detail__entry').isVisible()) || !wide.startsWith('エントリー 2026/'))
        throw new Error(`1440 のエントリーの時刻: ${wide}`);
      await p.setViewportSize({ width: 360, height: 780 });
      out.push(`x-r3「${when}」（1440 は頭に「${wide.trim()}」）`);
      await p.goto(`${base}/trades/x-r1`);
      await waitReady(p, 'US30 · L');
      const none = (await p.locator('.detail__when').textContent()) ?? '';
      if (none.includes('保有')) throw new Error(`エントリーの時刻の無い x-r1 に保有: ${none}`);
      out.push(`x-r1「${none}」（保有なし）`);
      await openRecord(p, base);
      // 取引の欄は取引の欄のシートの中（#130）
      await openFields(p);
      const m = await p.evaluate(() => {
        const sec = document.querySelector('#record-fields-sheet');
        const ids = [...(sec?.querySelectorAll('input') ?? [])].map((i) => i.id);
        const more = document.querySelector('details.more');
        const label = document.querySelector('label[for="record-entry-time"]')?.textContent ?? '';
        const entry = document.querySelector('#record-entry-time')?.getBoundingClientRect();
        const exit = document.querySelector('#record-exit-time')?.getBoundingClientRect();
        return {
          ids,
          inMore: !!more?.querySelector('#record-entry-time'),
          label,
          below: entry && exit ? exit.top - entry.top : null,
        };
      });
      const iEntry = m.ids.indexOf('record-entry-time');
      if (iEntry < 0 || iEntry > m.ids.indexOf('record-exit-time'))
        throw new Error(`「取引」の欄の並び: ${m.ids.join(' ')}`);
      if (m.inMore) throw new Error('「ほかの欄」にエントリーの時刻がある');
      if (!m.label.includes('エントリーの時刻（任意）')) throw new Error(`欄の名前: ${m.label}`);
      out.push(
        `記録する画面の「取引」: ${m.ids.join(' ')}（360 でエントリー → 決済の縦の差 ${m.below}px）`,
      );
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return out.join(' / ');
  });

  await check('T-D2', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await p.goto(`${base}/trades/x-d2`);
      await waitReady(p, 'US30 · L');
      await p.locator('canvas.chartview__canvas').first().waitFor();
      const figs = await p.locator('.dchart').allTextContents();
      if (!figs[1]?.includes('チャートなし')) throw new Error(`決済時の枠: ${figs[1]}`);
      expectEq(await p.locator('canvas.chartview__canvas').count(), 1, 'canvas の数');
      expectEq(fake.chartGets.join(' '), 'x-d2-entry', 'チャートの GET');
      const v = await verdictOf(p);
      if (v.reasons.some((r) => r.startsWith('時間足を変えた')))
        throw new Error('時間足を変えたが出た');
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '決済時の枠は「チャートなし」（GET を送らない）、理由に時間足を変えたは出ない';
  });

  // Issue #34: LC の物差し（AC-4）・決済までの行動の答え（AC-7）・「すべての欄」の畳み（AC-8）。x-d1 は例の表 E2 と同じ形
  // （広げた後 99.2・決済 99.2）で、チャートからの時間足（4 時間足 → 日足）が判定に効く
  await check('T-D3', async () => {
    const { c, p, errors } = await recordContext();
    try {
      await p.setViewportSize({ width: 360, height: 780 });
      await p.goto(`${base}/trades/x-d1`);
      await waitReady(p, 'US30 · L');
      const list = p.locator('ul[aria-label="LC の物差し"]');
      await list.waitFor();
      expectEq(
        (await list.locator('li').allTextContents()).join(' / '),
        '広げた後の LC 99.2（−1.6R） / 決済 99.2（−1.6R） / 決めた LC 99.5（−1.0R） / イン 100 / LC を 0.6R 超えて決済',
        '物差しの一覧',
      );
      expectEq(
        await p.locator('.verdict svg.ruler__plot').getAttribute('aria-hidden'),
        'true',
        '物差しの図の aria-hidden',
      );
      // 判定の枠の中で、詳細は物差しが数の段の前（主役。#231・C66）・理由の前
      const order = await p.locator('.verdict').evaluate((v) =>
        [...v.children]
          // 物差しは段のクラスを持つ（ruler ruler--break ruler--r。#231）ので先頭の名前で見る
          .map((e) => (e.className.startsWith('ruler ') ? 'ruler' : e.className))
          .filter((c) => /verdict__stats|^ruler$|^reasons$|^taps$/.test(c)),
      );
      expectEq(order.join(' '), 'ruler verdict__stats reasons taps', '判定の枠の中の順');
      // 広げた後の LC〜決めた LC の破線の太線と、越えた区間の実線の太線。目盛りは −1R・0・+1R
      expectEq(await p.locator('.verdict .ruler__widen').count(), 1, '広げた区間');
      expectEq(await p.locator('.verdict .ruler__over').count(), 1, '越えた区間');
      expectEq(await p.locator('.verdict .ruler__arrow').count(), 1, '広げた向きの矢印');
      expectEq(
        (await p.locator('.verdict .ruler__tick').allTextContents()).join(' '),
        '−1R 0 +1R',
        '目盛り',
      );
      const rulerH = await p
        .locator('.verdict .ruler')
        .evaluate((e) => e.getBoundingClientRect().height);
      if (rulerH > 120) throw new Error(`物差しの段の高さ ${rulerH}px（120px 以下）`);
      // 判定の枠の中、理由の下に 決済までの行動の答えの札
      expectEq(
        await p.locator('.verdict ul.taps__list').getAttribute('aria-label'),
        '決済までの行動の答え',
        '札の一覧の名前',
      );
      // 一覧の中は札の 3 項目だけ（札の後ろの ［編集］ は一覧の外 = 読み上げ「答え 3 項目」。#312）
      expectEq(await p.locator('.verdict ul.taps__list > li').count(), 3, '札の一覧の項目の数');
      expectEq(
        await p.locator('.verdict ul.taps__list .taps__edit').count(),
        0,
        '札の一覧の中の ［編集］',
      );
      // 札は短い問い（見える文字）、読み上げは問いの全文（#131 のデザインレビュー a1）
      const off = await p
        .locator('.verdict ul.taps__list li.taps__item--off .taps__text')
        .allTextContents();
      expectEq(off.join(' / '), 'LC: 広げた（99.2） / 時間足: 4 時間足 → 日足', '外れた答え');
      const offSpoken = await p
        .locator('.verdict ul.taps__list li.taps__item--off')
        .evaluateAll((es) =>
          es.map((e) => [...e.querySelectorAll('.sr-only')].map((x) => x.textContent).join('')),
        );
      expectEq(
        offSpoken.join(' / '),
        'LC を動かしたか: 広げた（99.2）計画から外れた / 時間足を変えたか: 4 時間足 → 日足計画から外れた',
        '外れた答えの読み上げ',
      );
      const note = await p.locator('.verdict').textContent();
      // 食い違いの 1 行はあなたの答えだけ（チャートの足は札が言う。#131 のデザインレビュー a2）
      if (!note?.includes('あなたの答え: そのまま') || note.includes('／ チャート:'))
        throw new Error('時間足の食い違いの 1 行が「あなたの答え: そのまま」でない');
      // 「すべての欄」は次の画面（#131 AC-6。その場で開かない）。上の帯は「‹ 取引の詳細」、戻ると詳細
      expectEq(await p.locator('main details').count(), 0, '詳細の折りたたみ');
      await openFieldsScreen(p);
      expectEq(new URL(p.url()).pathname, '/trades/x-d1/fields', '「すべての欄」の URL');
      expectEq(
        (await p.locator('.appbar__back').getAttribute('aria-label')) ?? '',
        '取引の詳細へ戻る',
        '次の画面の戻る',
      );
      const labels = await p.locator('.fields__label').allTextContents();
      // 先頭は口座の 3 行（口座の数によらない。#47 U18）、その後に記録する画面の欄の順
      if (
        labels.slice(0, 4).join(' / ') !==
          '口座 / 口座の資金（記録したとき） / 許容リスク（記録したとき） / 銘柄' ||
        !labels.includes('時間足を変えたか')
      )
        throw new Error(`すべての欄: ${labels.join(' / ')}`);
      await p.goBack();
      await waitDetail(p);
      expectEq(errors.length, 0, 'ページのエラー');
      return `物差しの一覧 5 行・図は読み上げから外す・物差し → 数の段 → 理由 → 札、広げた区間・越えた区間・目盛り、札の外れは 2 つ、「すべての欄」は次の画面（物差しの段の高さ ${Math.round(rulerH)}px @360）`;
    } finally {
      await c.close();
    }
  });

  // #68 AC-5（設計書 C97・レビュー F2・F3）: 判定のピクトグラムは見出しの行の余った幅だけを取り、行を増やさない。
  // ダーク / ライト × 360 / 390 / 1440 で、A（x-l1）・計画どおりの勝ち（x-p68）・B（x-d1）・危ない勝ち（x-r1）・LC なし（x-l3）・
  // S（x-r3）の詳細を開き、(1) 窓のままの見出しの行の高さが絵を消したときと同じ（1px 以内）・横スクロール 0、(2) 見出しの行の幅を
  // 180〜420px に 2px 刻みで掃き、題「判定」/「編集後の判定」のどちらでも、どの幅でも絵の有無で高さが同じ（狭い帯 248〜250px を含む）。
  // 1440 では 6 件とも絵が見える（隠れたまま = 置いていないのと同じ、を見逃さない）
  await check('D68', async () => {
    const out = [];
    const ids = ['x-l1', 'x-p68', 'x-d1', 'x-r1', 'x-l3', 'x-r3'];
    for (const theme of THEMES) {
      const { c, p, fake, errors } = await recordContext();
      try {
        await setupContext(c, theme);
        fake.trades.push(
          exampleTrade('x-p68', 1700000000068, {
            exit: {
              time: 1700000000000,
              price: 101,
              orderType: 'limit',
              reason: 'tp',
              gapSlip: 'unanswered',
            },
            statementPnlYen: 10000,
          }),
        );
        let swept = 0;
        for (const [w, h] of [
          [360, 780],
          [390, 844],
          [1440, 900],
        ]) {
          await p.setViewportSize({ width: w, height: h });
          let shown = 0;
          for (const tid of ids) {
            await p.goto(`${base}/trades/${tid}`);
            await waitDetail(p);
            const m = await p.evaluate((sweep) => {
              const head = document.querySelector('.verdict__head');
              const title = head?.querySelector('.verdict__title');
              const svg = head?.querySelector('.gpicto__svg');
              const hide = document.createElement('style');
              hide.textContent = '.verdict__head > .gpicto { display: none !important; }';
              const pair = () => {
                const a = head.getBoundingClientRect().height;
                document.head.append(hide);
                const b = head.getBoundingClientRect().height;
                hide.remove();
                return [a, b];
              };
              if (!head || !title) return { has: false };
              const [withPicto, without] = pair();
              const visible = !!svg && getComputedStyle(svg).display !== 'none';
              const bad = [];
              let n = 0;
              if (sweep) {
                const text = title.textContent;
                for (const t of ['判定', '編集後の判定']) {
                  title.textContent = t;
                  for (let px = 180; px <= 420; px += 2) {
                    head.style.width = `${px}px`;
                    const [a, b] = pair();
                    n++;
                    if (Math.abs(a - b) > 1) bad.push(`${t} ${px}px: ${a}px（絵なし ${b}px）`);
                  }
                }
                head.style.width = '';
                title.textContent = text;
              }
              return {
                has: !!svg,
                withPicto,
                without,
                visible,
                bad,
                n,
                overflow: Math.max(document.documentElement.scrollWidth - window.innerWidth, 0),
              };
            }, w === 1440);
            if (!m.has) throw new Error(`${theme} ${w}: ${tid} に判定のピクトグラムが無い`);
            if (Math.abs(m.withPicto - m.without) > 1)
              throw new Error(
                `${theme} ${w}: ${tid} の見出しの行 ${m.withPicto}px（絵なし ${m.without}px）`,
              );
            if (m.bad.length > 0)
              throw new Error(
                `${theme} ${tid} の幅の掃き出しで行が増える: ${m.bad.slice(0, 3).join(' / ')}`,
              );
            swept += m.n;
            expectEq(m.overflow, 0, `${theme} ${w} ${tid}: 横スクロール`);
            if (w === 1440 && !m.visible) throw new Error(`${theme} 1440: ${tid} の絵が隠れている`);
            if (m.visible) shown++;
          }
          if (opts.shots && w === 390) {
            for (const tid of ['x-r1', 'x-d1', 'x-l3']) {
              await p.goto(`${base}/trades/${tid}`);
              await waitDetail(p);
              await p.mouse.move(0, 0);
              await p.screenshot({
                path: join(opts.shots, `390x844-${theme}-detail-picto-${tid}.png`),
              });
            }
          }
          out.push(`${theme} ${w}: 見える ${shown}/${ids.length}`);
        }
        out.push(`${theme} 掃き出し ${swept} 回`);
        expectEq(errors.length, 0, 'ページのエラー');
      } finally {
        await c.close();
      }
    }
    return `判定のピクトグラムで見出しの行が増えない・横スクロール 0（${out.join(' / ')}）`;
  });

  // #131 AC-4・AC-7（ui-guidelines 9.2・設計書 9.2）: 等倍の文字の 390×844 × ダーク / ライトで、詳細の 1 画面目に判定のカードと
  // チャートの 2 枠（下端が下のタブより上）。測る取引はモックと同じ形の x-m1（決めた LC で決済した A・理由 2 つ・答えは計画どおり・
  // チャート 2 枚）。理由・外れた答え・食い違いの 1 行が多い取引（x-d1 = B・理由 2 つ・外れ 2 つ・食い違い）は中身を畳まないので
  // 1 画面を越えてよいが、チャートの枠が下のタブの上に 60px 以上のぞく（#131 のデザインレビュー）。R は数字の段 hero 40px（#236・C62）。撮るのはレビューに要る状態だけ（詳細・…のシート・比較・編集・
  // 編集の比較）
  await check('D131', async () => {
    const out = [];
    for (const theme of THEMES) {
      const { c, p, fake, errors } = await recordContext({ accounts: OWNER_ACCOUNTS() });
      try {
        await setupContext(c, theme);
        fake.trades.push(resnapTrade('x-e6', 1700000000011, 1000000, 33));
        fake.trades.push(
          exampleTrade(
            'x-m1',
            1700000000012,
            { entryChartTimeframe: '4h', exitChartTimeframe: '4h' },
            {
              charts: {
                entry: { contentType: 'image/png', size: 1 },
                exit: { contentType: 'image/png', size: 1 },
              },
            },
          ),
        );
        await p.setViewportSize({ width: 390, height: 844 });
        const shot = async (slug) => {
          if (!opts.shots) return;
          await p.mouse.move(0, 0);
          await p.screenshot({ path: join(opts.shots, `390x844-${theme}-${slug}.png`) });
        };
        const chartsBottom = () =>
          p.evaluate(() =>
            Math.round(
              document.querySelector('.dcharts__grid')?.getBoundingClientRect().bottom ?? 0,
            ),
          );
        await p.goto(`${base}/trades/x-d1`);
        await waitDetail(p);
        await p.locator('canvas.chartview__canvas').nth(1).waitFor({ timeout: 15000 });
        const d1Bottom = await chartsBottom();
        // 理由・外れた札の多い取引は丸ごと入らなくてよいが、チャートの枠が下のタブの上に 60px 以上のぞく（続きがあると分かる。
        // #131 のデザインレビュー: 悪い損失ほどチャートを見返す）
        const d1 = await p.evaluate(() => ({
          top: Math.round(
            document.querySelector('.dcharts__grid')?.getBoundingClientRect().top ?? 1e9,
          ),
          nav: Math.round(document.querySelector('.appnav')?.getBoundingClientRect().top ?? 0),
        }));
        if (d1.top > d1.nav - 60)
          throw new Error(
            `${theme}: x-d1 のチャートの上端 ${d1.top}px が下のタブ（${d1.nav}px）の 60px 上より下`,
          );
        await shot('detail-d1');
        await p.goto(`${base}/trades/x-m1`);
        await waitDetail(p);
        await p.locator('canvas.chartview__canvas').nth(1).waitFor({ timeout: 15000 });
        const m = await p.evaluate(() => {
          const grid = document.querySelector('.dcharts__grid')?.getBoundingClientRect();
          const nav = document.querySelector('.appnav')?.getBoundingClientRect();
          const r = document.querySelector('.verdict__stats .num--hero');
          const u = document.querySelector('.verdict__stats .numu--hero .num-unit');
          return {
            chartsBottom: grid ? Math.round(grid.bottom) : null,
            navTop: nav ? Math.round(nav.top) : window.innerHeight,
            rSize: r ? getComputedStyle(r).fontSize : '',
            uSize: u ? getComputedStyle(u).fontSize : '',
            rowSizes: [...document.querySelectorAll('.verdict__stats .num--row')].map(
              (e) => getComputedStyle(e).fontSize,
            ),
            statsRows: (() => {
              const tops = [...document.querySelectorAll('.verdict__stats .verdict__stat')].map(
                (e) => Math.round(e.getBoundingClientRect().top),
              );
              return new Set(tops).size;
            })(),
            details: document.querySelectorAll('main details').length,
            overflow: Math.max(document.documentElement.scrollWidth - window.innerWidth, 0),
          };
        });
        if (m.chartsBottom === null || m.chartsBottom > m.navTop)
          throw new Error(
            `${theme}: チャートの 2 枠の下端 ${m.chartsBottom}px が下のタブ（${m.navTop}px）より下`,
          );
        // 判定の枠の R は数字の段 hero（40px）+ 単位 20px、リスク・損益は row（20px）（#236・C62）
        expectEq(m.rSize, '40px', `${theme}: 判定の R の大きさ`);
        expectEq(m.uSize, '20px', `${theme}: 判定の R の単位の大きさ`);
        if (m.rowSizes.length === 0 || m.rowSizes.some((s) => s !== '20px'))
          throw new Error(`${theme}: リスク・損益の大きさ ${m.rowSizes.join(',')}`);
        expectEq(m.statsRows, 1, `${theme}: R・リスク・損益の行の数`);
        expectEq(m.details, 0, `${theme}: 詳細の折りたたみ`);
        expectEq(m.overflow, 0, `${theme}: 横スクロール`);
        await shot('detail');
        // 操作のシート・比較のシート（違う値のある取引）
        await p.goto(`${base}/trades/x-e6`);
        await waitDetail(p);
        await p.locator('#detail-more').click();
        await p.locator('#detail-actions-sheet[open]').waitFor({ state: 'visible', timeout: 5000 });
        await settleSheet(p);
        expectSheetInWindow(await sheetBox(p), `${theme} 操作のシート`);
        await shot('detail-actions');
        await p.locator('#detail-action-compare').click();
        await p.locator('#detail-compare-sheet[open]').waitFor({ state: 'visible', timeout: 5000 });
        await settleSheet(p);
        expectSheetInWindow(await sheetBox(p), `${theme} 比較のシート`);
        await shot('detail-compare');
        await closeSheets(p);
        // 編集（全画面のシート。下のタブを隠す）と比較のシート
        await p.locator('#detail-edit').click();
        await waitReady(p, '取引を編集');
        await p.locator('#edit-submit').waitFor();
        expectEq(await p.locator('.appnav').isVisible(), false, `${theme}: 編集の下のタブ`);
        expectEq(await p.locator('main details').count(), 0, `${theme}: 編集の折りたたみ`);
        await shot('edit');
        await p.locator('#edit-compare').click();
        await p.locator('#edit-compare-sheet[open]').waitFor({ state: 'visible', timeout: 5000 });
        await settleSheet(p);
        expectSheetInWindow(await sheetBox(p), `${theme} 編集の比較のシート`);
        await shot('edit-compare');
        expectEq(errors.length, 0, 'ページのエラー');
        out.push(
          `${theme} チャートの下端 ${m.chartsBottom}px / 下のタブ ${m.navTop}px（x-d1 はチャートの上端 ${d1.top}px・下端 ${d1Bottom}px）`,
        );
      } finally {
        await c.close();
      }
    }
    return `詳細の 1 画面目に判定とチャート 2 枠・R 40px・リスク / 損益 20px・R / リスク / 損益が 1 行・折りたたみ 0、操作・比較のシートが窓の中（${out.join(' / ')}）`;
  });

  // #231（設計書 C66）: 物差しを主役に。崩れの区間（広げた・越えた・LC なしのイン〜決済）と矢印だけが判定の段（崩れ・極悪）の
  // 塗りの色、計画どおりの段（決めた LC の A・窓・滑りの A）は段の色を使わない（AC-2・AC-3。ダーク・ライト）。LC なしは価格の
  // 位置の図（AC-5）、「最大損失まで」のオプションは −1R に「最大損失」（AC-6）。幅 360 で横 0（AC-8）。値はすべて架空
  await check('R231', async () => {
    const out = [];
    const fx = JSON.parse(
      readFileSync(join(ROOT, 'tests/fixtures/records/option-legs.json'), 'utf8'),
    ).items.find((x) => x.name === 'P3');
    for (const theme of THEMES) {
      const { c, p, fake, errors } = await recordContext();
      try {
        await setupContext(c, theme);
        const inst = {
          id: 'inst-xyzopt3',
          ...fx.instrument,
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
        };
        delete inst.underlying;
        fake.instruments.push(inst);
        fake.trades.push(
          exampleTrade('x-r231-a', 1700000000041),
          exampleTrade('x-r231-gap', 1700000000042, {
            exit: {
              time: 1700000000000,
              price: 99.2,
              orderType: 'unknown',
              reason: 'gapSlip',
              gapSlip: 'yes',
            },
            statementPnlYen: -8000,
          }),
          exampleTrade('x-r231-nolc', 1700000000043, {
            lc: undefined,
            lcDecidedBeforeEntry: false,
            exit: {
              time: 1700000000000,
              price: 98.75,
              orderType: 'unknown',
              reason: 'other',
              gapSlip: 'unanswered',
            },
            statementPnlYen: -12500,
          }),
          {
            id: 'x-r231-opt',
            schemaVersion: 2,
            createdAt: 1700000000044,
            updatedAt: 1700000000044,
            record: { ...fx.record, instrumentId: inst.id },
            snapshot: fx.snapshot,
          },
        );
        await p.setViewportSize({ width: 360, height: 780 });
        /** 物差しの線の計算後の色と、段の塗りの色（同じ要素の種類で解いた値） */
        const colors = () =>
          p.evaluate(() => {
            const plot = document.querySelector('.verdict .ruler__plot');
            const probe = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            plot?.appendChild(probe);
            const tiers = {};
            // 色のある段だけ（中立の段の線の色は無彩色のトークンと同じ値になりうる）
            for (const t of ['plan', 'break', 'worst']) {
              for (const r of ['solid', 'ink', 'line']) {
                probe.style.stroke = `var(--tier-${t}-${r})`;
                tiers[`${t}-${r}`] = getComputedStyle(probe).stroke;
              }
            }
            probe.remove();
            const strokes = [
              ...document.querySelectorAll('.verdict .ruler__seg, .verdict .ruler__arrow'),
            ].map((e) => [e.getAttribute('class'), getComputedStyle(e).stroke]);
            return {
              tiers,
              strokes,
              overflow: Math.max(document.documentElement.scrollWidth - window.innerWidth, 0),
            };
          });
        const tierOf = (m, stroke) =>
          Object.entries(m.tiers)
            .filter(([, v]) => v === stroke)
            .map(([k]) => k);
        const shot = async (slug) => {
          if (!opts.shots) return;
          await p.mouse.move(0, 0);
          await p.screenshot({ path: join(opts.shots, `360x780-${theme}-${slug}.png`) });
        };
        // AC-2: x-d1（B・広げて越えた）と x-r1（危ない勝ち・広げた）の崩れの区間と矢印は崩れの段の塗り
        for (const [tid, h1, want] of [
          ['x-d1', 'US30 · L', ['widen', 'over', 'arrow']],
          ['x-r1', 'US30 · L', ['widen', 'arrow']],
          ['x-r3', 'US30 · S', ['widen', 'over', 'arrow']],
        ]) {
          await p.goto(`${base}/trades/${tid}`);
          await waitReady(p, h1);
          await p.locator('.verdict .ruler__plot').waitFor();
          const m = await colors();
          const breach = m.strokes.filter(([k]) => /ruler__breach|ruler__arrow/.test(k ?? ''));
          const kinds = breach.map(([k]) => (k ?? '').match(/ruler__(widen|over|arrow)/)?.[1]);
          expectEq(kinds.join(' '), want.join(' '), `${theme} ${tid} の崩れの区間`);
          for (const [k, stroke] of breach) {
            if (stroke !== m.tiers['break-solid'])
              throw new Error(
                `${theme} ${tid} ${k}: ${stroke}（崩れの段の塗り ${m.tiers['break-solid']}）`,
              );
          }
          expectEq(m.overflow, 0, `${theme} ${tid} の横`);
          await shot(`r231-${tid}`);
        }
        // AC-3: x-r231-a（決めた LC の A）と x-r231-gap（窓・滑りの A・越えた）は、どの線にも段の色を使わない
        for (const tid of ['x-r231-a', 'x-r231-gap']) {
          await p.goto(`${base}/trades/${tid}`);
          await waitReady(p, 'US30 · L');
          await p.locator('.verdict .ruler__plot').waitFor();
          const m = await colors();
          const tinted = m.strokes.filter(([, s]) => tierOf(m, s).length > 0);
          expectEq(tinted.length, 0, `${theme} ${tid} の段の色の線（${JSON.stringify(tinted)}）`);
          if (tid === 'x-r231-gap')
            expectEq(await p.locator('.verdict .ruler__over').count(), 1, `${theme} 越えた区間`);
        }
        // AC-5: LC なし（C）は価格の位置の図。「LC なし」の印・R の目盛りなし・イン〜決済は極悪の段の塗り
        await p.goto(`${base}/trades/x-r231-nolc`);
        await waitReady(p, 'US30 · L');
        await p.locator('.verdict .ruler__plot').waitFor();
        expectEq(
          (await p.locator('ul[aria-label="LC の物差し"] li').allTextContents()).join(' / '),
          'LC なし / 決済 98.75 / イン 100',
          `${theme} LC なしの一覧`,
        );
        expectEq(
          (await p.locator('.verdict .ruler__tick').allTextContents()).join(' '),
          'LC なし',
          `${theme} LC なしの目盛り`,
        );
        const n = await colors();
        const free = n.strokes.filter(([k]) => /ruler__free/.test(k ?? ''));
        expectEq(free.length, 1, `${theme} LC なしのイン〜決済`);
        expectEq(free[0]?.[1], n.tiers['worst-solid'], `${theme} LC なしの区間の色`);
        expectEq(n.overflow, 0, `${theme} LC なしの横`);
        await shot('r231-nolc');
        // AC-6: 「最大損失まで」のオプションのポジション
        await p.goto(`${base}/trades/x-r231-opt`);
        await waitDetail(p);
        await p.locator('.verdict .ruler__plot').waitFor();
        const items = await p
          .locator('ul[aria-label="LC の物差し（原資産）"] li')
          .allTextContents();
        expectEq(items[0], '最大損失（−1.0R）', `${theme} 最大損失の行`);
        const o = await colors();
        expectEq(o.overflow, 0, `${theme} オプションの横`);
        await shot('r231-opt');
        expectEq(errors.length, 0, 'ページのエラー');
        out.push(`${theme} 崩れの段 ${n.tiers['break-solid']}`);
      } finally {
        await c.close();
      }
    }
    return `崩れの区間と矢印は崩れの段の塗り（x-d1・x-r1・x-r3）・A と窓・滑りの A は段の色なし・LC なしは「LC なし」の印と極悪の段の塗り・「最大損失（−1.0R）」・幅 360 で横 0（${out.join(' / ')}）`;
  });

  // G267（#267・設計書 7.7・9.2）: 両建て。取引の詳細の「…」→ ［両建てに結ぶ］ → 相手を選ぶシート（候補を選ぶ・量の比べ・判定の 1 行）
  // → ［結ぶ］ → まとまりの画面（判定のカード・固定の 1 行・メンバー・なぜ）、メンバーの詳細（判定のカードの代わりの 1 行）、
  // 固定の価格などを直すシート、取引の一覧のメンバーの行（「両建て」・役割の文字）。幅 360 / 390 × ダーク / ライトで、横スクロール 0・
  // 当たり 44px 未満 0・はみ出し 0・ページのエラー 0。390×844 のダークを撮る
  await check('G267', async () => {
    const seen = [];
    const { c, p, errors } = await recordContext({
      trades: [fakeTrade('t-last', FAKE_US30.id, 2, 1700000100000), ...GROUP_TRADES],
      groups: [GROUP_X_G2],
    });
    const look = async (what, w) => {
      await settle(p);
      const m = await measure(p, w === 360, TAP);
      const bad = [
        ...(m.h > 0 ? [`横 ${m.h}px`] : []),
        ...m.small.map((x) => `当たり<44 ${x}`),
        ...m.clipped.map((x) => `はみ出し ${x}`),
      ];
      if (bad.length > 0) throw new Error(`${what}: ${bad.join(' / ')}`);
      seen.push(what);
    };
    const shot = async (slug, w, h, theme) => {
      if (!opts.shots || w !== 390 || theme !== 'dark') return;
      await p.screenshot({
        path: join(opts.shots, `${w}x${h}-${theme}-${slug}.png`),
        fullPage: true,
      });
    };
    const openPicker = async () => {
      await p.locator('#detail-more').click();
      await p.locator('#detail-actions-sheet[open]').waitFor({ state: 'visible', timeout: 5000 });
      await settleSheet(p);
      await p.locator('#detail-action-link').click();
      await p.locator('#detail-link-sheet[open] .gpick__cand').first().waitFor({ timeout: 15000 });
      await settleSheet(p);
    };
    try {
      for (const [w, h] of [
        [360, 780],
        [390, 844],
      ]) {
        for (const theme of THEMES) {
          await p.setViewportSize({ width: w, height: h });
          const setTheme = () =>
            p.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
          const tag = `${w} ${theme}`;
          // 結ぶ前の詳細と相手を選ぶシート（選んだ後: 量の比べと判定の 1 行）
          await p.goto(`${base}/trades/x-gf1`);
          await waitDetail(p);
          await setTheme();
          await openPicker();
          await p.locator('#detail-link-sheet .gpick__cand').first().click();
          await p
            .locator('#detail-link-sheet .gpick__volume', { hasText: '揃っています' })
            .waitFor({ timeout: 5000 });
          expectEq(
            ((await p.locator('#detail-link-sheet .gpick__vline').textContent()) ?? '').includes(
              '計画どおりの勝ち',
            ),
            true,
            `${tag} 判定の 1 行`,
          );
          await look(`${tag} 相手を選ぶシート`, w);
          await shot('g267-picker', w, h, theme);
          await closeSheets(p);
          // まとまりの画面（結んである x-g2 = B）と直すシート
          await p.goto(`${base}/trades/groups/x-g2`);
          await waitReady(p, '両建て · US30 L');
          await setTheme();
          await p.locator('main .verdict', { hasText: 'B 悪い損失' }).waitFor({ timeout: 15000 });
          await p.locator('main .gfix__line').waitFor();
          expectEq(await p.locator('main .gmembers a').count(), 2, `${tag} メンバーの行`);
          await look(`${tag} まとまりの画面`, w);
          await shot('g267-group', w, h, theme);
          await p.locator('#group-more').click();
          await p
            .locator('#group-actions-sheet[open]')
            .waitFor({ state: 'visible', timeout: 5000 });
          await settleSheet(p);
          await p.locator('#group-action-exit').click();
          await p.locator('#group-exit-sheet[open] #group-fix-price').waitFor({ timeout: 5000 });
          await settleSheet(p);
          await look(`${tag} 直すシート`, w);
          await shot('g267-exit-sheet', w, h, theme);
          await closeSheets(p);
          // メンバーの詳細（判定のカードの代わりの 1 行）
          await p.goto(`${base}/trades/x-gc2`);
          await p.locator('#detail-group-line').waitFor({ timeout: 15000 });
          await setTheme();
          expectEq(
            await p.locator('main .verdict').count(),
            0,
            `${tag} メンバーの詳細の判定のカード`,
          );
          expectEq(
            ((await p.locator('#detail-group-line').textContent()) ?? '').trim(),
            '両建て（決済の代わり）· まとまりの判定 B 悪い損失',
            `${tag} メンバーの 1 行`,
          );
          await look(`${tag} メンバーの詳細`, w);
          await shot('g267-member', w, h, theme);
          // 取引の一覧のメンバーの行
          await p.goto(`${base}/trades`);
          await waitReady(p, '取引');
          await setTheme();
          await p
            .locator('a.traderow[href="/trades/x-gc2"]', { hasText: '決済の代わり' })
            .waitFor({ timeout: 15000 });
          expectEq(
            await p.locator('a.traderow[href="/trades/x-gc2"] .traderow__nums').count(),
            0,
            `${tag} 決済の代わりの行の R`,
          );
          await look(`${tag} 一覧`, w);
          await shot('g267-list', w, h, theme);
        }
      }
      // 結ぶ（1 回だけ。保存して、まとまりの画面へ）
      await p.setViewportSize({ width: 390, height: 844 });
      await p.goto(`${base}/trades/x-gf1`);
      await waitDetail(p);
      await openPicker();
      await p.locator('#detail-link-sheet .gpick__cand').first().click();
      await p.locator('#detail-link-sheet button', { hasText: '結ぶ' }).click();
      await waitReady(p, '両建て · US30 L');
      await p.locator('main .verdict', { hasText: '計画どおりの勝ち' }).waitFor({ timeout: 15000 });
      // 画面の移りが終わってから撮る
      await settle(p);
      await shot('g267-linked', 390, 844, 'dark');
      // 解く → 前の画面（詳細）に「両建てを解きました」と [元に戻す] → 押すと上書きごと結び直してまとまりの画面
      await p.locator('#group-more').click();
      await p.locator('#group-actions-sheet[open]').waitFor({ state: 'visible', timeout: 5000 });
      await settleSheet(p);
      await p.locator('#group-action-unlink').click();
      await waitDetail(p);
      await p.locator('#toast-unlink-undo').waitFor({ timeout: 15000 });
      await settle(p);
      await shot('g267-unlinked', 390, 844, 'dark');
      await p.locator('#toast-unlink-undo').click();
      await waitReady(p, '両建て · US30 L');
      await p.locator('main .verdict', { hasText: '計画どおりの勝ち' }).waitFor({ timeout: 15000 });
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（相手を選ぶシート・まとまりの画面・直すシート・メンバーの詳細・一覧）・結ぶとまとまりの画面・解いて [元に戻す] で結び直す`;
  });

  // PR369（#369・設計書 C105・9.2）: 振り返り待ちの見え方。取引の一覧の行（判定の名前の場所に「振り返り待ち」・R とリスクの段が無く、
  // 右の列の 1 段目に事実の損益（#380。px-1 = −3,000円・px-3 = 長い金額 −1,234,567円 = 例 E10）・月の見出しの「振り返り待ち N」）、詳細（判定のカードの代わりの「振り返り待ち」のカード・R / 物差し / 答えの札 / 「なぜ」の
  // カードが無い。#370 で事実の段に損益・カードの直後に ［答えを入れる］）、ホームの直近の取引（「振り返り待ち · 日付」・右に事実の損益。#380）、振り返りのタブの 1 行「振り返り待ち 2 件は数えていません」。
  // 幅 360 / 390 × ダーク / ライトで横スクロール 0・当たり 44px 未満 0・はみ出し 0・ページのエラー 0。--shots は 390×844 のダークと
  // ライトを撮る（pr369-list・pr369-detail・pr369-home・pr369-review）
  await check('PR369', async () => {
    const seen = [];
    const { c, p, errors } = await recordContext({
      trades: [...REVIEW_S1, ...PENDING_TRADES, PENDING_MANY_ENTRIES],
    });
    const look = async (what, w) => {
      await settle(p);
      const m = await measure(p, w === 360, TAP);
      const bad = [
        ...(m.h > 0 ? [`横 ${m.h}px`] : []),
        ...m.small.map((x) => `当たり<44 ${x}`),
        ...m.clipped.map((x) => `はみ出し ${x}`),
      ];
      if (bad.length > 0) throw new Error(`${what}: ${bad.join(' / ')}`);
      seen.push(what);
    };
    const shot = async (slug, w, h, theme) => {
      if (!opts.shots || w !== 390) return;
      await p.screenshot({
        path: join(opts.shots, `${w}x${h}-${theme}-${slug}.png`),
        fullPage: true,
      });
    };
    const text = async (sel) => ((await p.locator(sel).first().textContent()) ?? '').trim();
    const titleX = [];
    const titleCenter = () =>
      p.evaluate(() => {
        const r = document
          .querySelector('main .appbar__title, .appbar__title')
          ?.getBoundingClientRect();
        if (!r) return -1;
        // 題の文字の幅（中央寄せの文字の真ん中）を Range で測る
        const el = document.querySelector('main .appbar__title, .appbar__title');
        const range = document.createRange();
        range.selectNodeContents(el);
        const t = range.getBoundingClientRect();
        return Math.round(t.left + t.width / 2);
      });
    try {
      for (const [w, h] of [
        [360, 780],
        [390, 844],
      ]) {
        for (const theme of THEMES) {
          await p.setViewportSize({ width: w, height: h });
          const setTheme = () =>
            p.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
          const tag = `${w} ${theme}`;
          // 取引の一覧
          await p.goto(`${base}/trades`);
          await waitReady(p, '取引');
          await setTheme();
          const row = p.locator('a.traderow[href="/trades/px-1"]');
          await row.waitFor({ timeout: 15000 });
          expectEq(
            (await row.textContent())?.includes('振り返り待ち'),
            true,
            `${tag} 一覧の行の名前`,
          );
          // 右の列は事実の損益の 1 段だけ（R・リスクの段は無い。#380・C105）
          for (const [tid, want] of [
            ['px-1', '−3,000円'],
            // 明細の損益なし = 事実から計算（S・150 → 149.5 × 10,000）
            ['px-2', '+5,000円'],
            ['px-3', '−1,234,567円'],
          ]) {
            const r = p.locator(`a.traderow[href="/trades/${tid}"]`);
            expectEq(
              (await r.locator('.traderow__nums--pending .traderow__r').allTextContents())
                .map((x) => x.trim())
                .join('|'),
              want,
              `${tag} 一覧の行 ${tid} の損益`,
            );
            expectEq(
              await r.locator('.traderow__risk').count(),
              0,
              `${tag} 一覧の行 ${tid} のリスク`,
            );
            expectEq(
              (await r.getAttribute('aria-label'))?.endsWith(`振り返り待ち 損益 ${want}`),
              true,
              `${tag} 一覧の行 ${tid} の読み上げの名前`,
            );
            // 長い金額でも 1 行（行の高さ = 1 行の字の高さの 1.5 倍未満）・「振り返り待ち」の文字を切らない（はみ出しは look が測る）
            const lines = await r
              .locator('.traderow__nums--pending .traderow__r')
              .evaluate((el) => {
                const lh =
                  Number.parseFloat(getComputedStyle(el).lineHeight) ||
                  el.getBoundingClientRect().height;
                return el.getBoundingClientRect().height < lh * 1.5;
              });
            expectEq(lines, true, `${tag} 一覧の行 ${tid} の損益が 1 行`);
            // 金額は名前の行に置き、2 行目（振り返り待ち · 時刻）は 1 行（金額の下まで伸ばす。#380 のデザインレビュー 2）
            const sub = await r.locator('.traderow__sub').evaluate((el) => {
              const lh = Number.parseFloat(getComputedStyle(el).lineHeight);
              return el.getBoundingClientRect().height < lh * 1.5;
            });
            expectEq(sub, true, `${tag} 一覧の行 ${tid} の 2 行目が 1 行`);
          }
          // 月の見出しの数（今日が 1 日なら 2 件が 2 つの月に分かれるので、月ごとの数の合計で見る）
          const sums = await p.locator('.tradelist-month__sum').allTextContents();
          const pend = sums.reduce((n, t) => n + Number(/振り返り待ち (\d+)/.exec(t)?.[1] ?? 0), 0);
          expectEq(pend, 3, `${tag} 月の見出しの振り返り待ち`);
          await look(`${tag} 一覧`, w);
          await shot('pr369-list', w, h, theme);
          // 詳細（明細の損益なしの S = 勝ちの側。1 画面目に損益が出ない）
          for (const tid of ['px-1', 'px-2', 'px-3']) {
            await p.goto(`${base}/trades/${tid}`);
            await waitDetail(p);
            await setTheme();
            await p.locator('main .pendingcard').waitFor({ timeout: 15000 });
            expectEq(
              await text('main .pendingcard h2'),
              '振り返り待ち',
              `${tag} ${tid} カードの名前`,
            );
            for (const sel of [
              '.gpicto',
              '.ruler',
              '.taps__picto',
              '.dwhy',
              '.verdict__stats:not(.pendingcard__facts)',
              '.verdict__account',
            ])
              expectEq(await p.locator(`main ${sel}`).count(), 0, `${tag} ${tid} ${sel}`);
            // 事実の段の最後に損益（#370・C106。明細の損益か事実の計算の値。オーナーの指示で損益を出す）
            const pnlWant = { 'px-1': '−3,000円', 'px-2': '+5,000円' }[tid];
            if (pnlWant !== undefined)
              expectEq(
                (await p.locator('main .pendingcard__facts').first().textContent())?.includes(
                  pnlWant,
                ),
                true,
                `${tag} ${tid} 損益`,
              );
            // ［答えを入れる］ はカードの直後（カードの外）。押すとその取引の 1 件の画面（#370・AC-10）
            expectEq(
              await p
                .locator(`main .pendingcard + .pendingcard__act a[href="/trades/${tid}/answer"]`)
                .count(),
              1,
              `${tag} ${tid} ［答えを入れる］`,
            );
            expectEq(
              await p.locator('main .pendingcard .pendingcard__ask').count(),
              3,
              `${tag} ${tid} まだ答えていない欄の札`,
            );
            // 上の帯の題の位置（デザインレビュー 6）: ［編集］ の無い振り返り待ちでも、答えのある詳細と同じ真ん中（左右の列は同じ幅）
            titleX.push(await titleCenter());
            await look(`${tag} 詳細 ${tid}`, w);
            if (tid === 'px-2') await shot('pr369-detail', w, h, theme);
            if (tid === 'px-3') await shot('pr369-detail-many', w, h, theme);
          }
          await p.goto(`${base}/trades/rv-1`);
          await waitDetail(p);
          const answeredX = await titleCenter();
          for (const x of titleX.splice(0))
            expectEq(
              Math.abs(x - answeredX) <= 1,
              true,
              `${tag} 上の帯の題の真ん中 ${x} / ${answeredX}`,
            );
          // ホームの直近の取引
          await p.goto(`${base}/`);
          await waitReady(p, 'ホーム');
          await setTheme();
          // 360×780 は振り返り待ちの行（#370）があると直近の取引を 1 行まで隠す（今日の 10:00 の rv-7 が先頭で、px-1 は 2 行目 =
          // 隠れる）。行の文字は 390 で見えること、360 では描いてあることを見る
          await p
            .locator('.homerow', { hasText: '振り返り待ち · ' })
            .first()
            .waitFor({ state: w >= 390 ? 'visible' : 'attached', timeout: 15000 });
          // 振り返り待ちの行の右の列は事実の損益（#380）。390 では見えること
          const homePx1 = p.locator(
            'a.homerow[href="/trades/px-1"] .homerow__nums--pending .homerow__r',
          );
          expectEq(
            ((await homePx1.textContent()) ?? '').trim(),
            '−3,000円',
            `${tag} ホームの行の損益`,
          );
          if (w >= 390)
            expectEq(await homePx1.isVisible(), true, `${tag} ホームの行の損益が見える`);
          expectEq(
            await p.locator('a.homerow[href="/trades/px-1"] .homerow__risk').count(),
            0,
            `${tag} ホームの行のリスク`,
          );
          await look(`${tag} ホーム`, w);
          await shot('pr369-home', w, h, theme);
          // 振り返りのタブ（直近 7 日）
          await p.goto(`${base}/review?period=7d`);
          await p.locator('main .review__pending').waitFor({ timeout: 15000 });
          await setTheme();
          expectEq(
            await text('main .review__pending'),
            '振り返り待ち 2 件は数えていません',
            `${tag} 振り返りの 1 行`,
          );
          await look(`${tag} 振り返り`, w);
          await shot('pr369-review', w, h, theme);
        }
      }
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    // ホームの長い金額（例 E10 をホームの直近の先頭に置く）: 金額が 1 行・2 行目が 1 行・横 0・はみ出し 0（#380 のコードレビュー 2）
    {
      // 直近の先頭（rv-7 = 今日の 10:00 の 1 分後）。360×780 でも隠れない
      const latest = Math.max(...REVIEW_S1.map((t) => t.record.exit.time)) + 60000;
      const homeLong = {
        ...PENDING_MANY_ENTRIES,
        record: {
          ...PENDING_MANY_ENTRIES.record,
          exit: { ...PENDING_MANY_ENTRIES.record.exit, time: latest },
        },
      };
      const h2 = await recordContext({ trades: [...REVIEW_S1, homeLong] });
      try {
        for (const [w, h] of [
          [360, 780],
          [390, 844],
        ]) {
          for (const theme of THEMES) {
            const tag = `${w} ${theme} ホームの長い金額`;
            await h2.p.setViewportSize({ width: w, height: h });
            await h2.p.goto(`${base}/`);
            await waitReady(h2.p, 'ホーム');
            await h2.p.evaluate(
              (t) => document.documentElement.setAttribute('data-theme', t),
              theme,
            );
            const row = h2.p.locator('a.homerow[href="/trades/px-3"]');
            await row.waitFor({ state: 'attached', timeout: 15000 });
            expectEq(
              (
                (await row.locator('.homerow__nums--pending .homerow__r').textContent()) ?? ''
              ).trim(),
              '−1,234,567円',
              `${tag} の文字`,
            );
            for (const sel of ['.homerow__nums--pending .homerow__r', '.homerow__sub']) {
              const one = await row.locator(sel).evaluate((el) => {
                const lh = Number.parseFloat(getComputedStyle(el).lineHeight);
                return Number.isNaN(lh) || el.getBoundingClientRect().height < lh * 1.5;
              });
              expectEq(one, true, `${tag} ${sel} が 1 行`);
            }
            await settle(h2.p);
            const m = await measure(h2.p, w === 360, TAP);
            const bad = [
              ...(m.h > 0 ? [`横 ${m.h}px`] : []),
              ...m.small.map((x) => `当たり<44 ${x}`),
              ...m.clipped.map((x) => `はみ出し ${x}`),
            ];
            if (bad.length > 0) throw new Error(`${tag}: ${bad.join(' / ')}`);
            seen.push(tag);
            if (opts.shots && w === 360)
              await h2.p.screenshot({
                path: join(opts.shots, `${w}x${h}-${theme}-pr380-home-long.png`),
                fullPage: true,
              });
          }
        }
        expectEq(h2.errors.length, 0, 'ホームの長い金額 ページのエラー');
      } finally {
        await h2.c.close();
      }
    }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（一覧の行と月の見出し・詳細のカード（R・物差し・答えの札・なぜのカードなし）・ホームの行・ホームの長い金額・振り返りの 1 行）`;
  });

  // PR377（#377・設計書 C108・AC-13・AC-14 の PR-1 分）: 向き・原資産の価格の無い足つきの振り返り待ち（px-nu）の見え方。取引の一覧の
  // 行（向きの文字なし・「足 2」・振り返り待ち）、詳細（題は銘柄の名前だけ・事実の段「未入力」× 2 と損益 +58,000円・札の先頭に
  // 「原資産の価格」・1 行）、ホームの直近の取引。幅 360 / 390・横 844×390・広い 1440×900 × ダーク / ライトで横 0・当たり 0・
  // はみ出し 0・ページのエラー 0。--shots は pr377-list・pr377-detail・pr377-home
  await check('PR377', async () => {
    const seen = [];
    const { c, p, fake, errors } = await recordContext({
      trades: [...REVIEW_S1, PENDING_NO_UNDERLYING],
    });
    fake.instruments.push(FAKE_OPT_QRV);
    const look = async (what, w) => {
      await settle(p);
      const m = await measure(p, w === 360, TAP);
      const bad = [
        ...(m.h > 0 ? [`横 ${m.h}px`] : []),
        ...m.small.map((x) => `当たり<44 ${x}`),
        ...m.clipped.map((x) => `はみ出し ${x}`),
      ];
      if (bad.length > 0) throw new Error(`${what}: ${bad.join(' / ')}`);
      seen.push(what);
    };
    const shot = async (slug, w, h, theme) => {
      if (!opts.shots) return;
      await settle(p);
      await p.screenshot({
        path: join(opts.shots, `${w}x${h}-${theme}-${slug}.png`),
        fullPage: w < 1024 && w < h,
      });
    };
    const text = async (sel) => ((await p.locator(sel).first().textContent()) ?? '').trim();
    try {
      for (const [w, h] of [
        [360, 780],
        [390, 844],
        [844, 390],
        [1440, 900],
      ]) {
        for (const theme of THEMES) {
          await p.setViewportSize({ width: w, height: h });
          const setTheme = () =>
            p.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
          const tag = `${w} ${theme}`;
          // 取引の一覧の行
          await p.goto(`${base}/trades`);
          await waitReady(p, '取引');
          await setTheme();
          const row = p.locator('a.traderow[href="/trades/px-nu"]');
          await row.waitFor({ timeout: 15000 });
          const rowText = (await row.textContent()) ?? '';
          for (const want of [FAKE_OPT_QRV.name, '足 2', '振り返り待ち'])
            expectEq(rowText.includes(want), true, `${tag} 一覧の行 ${want}`);
          expectEq(rowText.includes('undefined'), false, `${tag} 一覧の行 undefined`);
          // 向きの文字の塊は 1 つだけ（「足 2」。空の向きの塊を描かない）
          expectEq(
            JSON.stringify(
              (await row.locator('.traderow__side').allTextContents()).map((x) => x.trim()),
            ),
            JSON.stringify(['足 2']),
            `${tag} 一覧の行の向きの塊`,
          );
          await look(`${tag} 一覧`, w);
          await shot('pr377-list', w, h, theme);
          // 詳細
          await p.goto(`${base}/trades/px-nu`);
          await waitDetail(p);
          await setTheme();
          await p.locator('main .pendingcard').waitFor({ timeout: 15000 });
          expectEq(await text('.appbar__title'), FAKE_OPT_QRV.name, `${tag} 詳細の題`);
          const facts = await p.locator('main .pendingcard__facts dd').allTextContents();
          expectEq(
            JSON.stringify(facts.map((x) => x.trim())),
            JSON.stringify(['未入力', '未入力', '2 本', '+58,000円']),
            `${tag} 事実の段`,
          );
          expectEq(
            (await p.locator('main .pendingcard .pendingcard__ask .taps__q').allTextContents())[0],
            '原資産の価格',
            `${tag} 札の先頭`,
          );
          expectEq(
            (await text('main .pendingcard__text')).startsWith('原資産の価格と LC と'),
            true,
            `${tag} 1 行`,
          );
          expectEq(
            (await p.locator('main').textContent())?.includes('undefined'),
            false,
            `${tag} 詳細 undefined`,
          );
          await look(`${tag} 詳細`, w);
          await shot('pr377-detail', w, h, theme);
          // ホームの直近の取引
          await p.goto(`${base}/`);
          await waitReady(p, 'ホーム');
          await setTheme();
          await p
            .locator('.homerow', { hasText: FAKE_OPT_QRV.name })
            .first()
            .waitFor({ state: 'attached', timeout: 15000 });
          const home =
            (await p.locator('.homerow', { hasText: FAKE_OPT_QRV.name }).first().textContent()) ??
            '';
          expectEq(home.includes('undefined'), false, `${tag} ホームの行 undefined`);
          await look(`${tag} ホーム`, w);
          await shot('pr377-home', w, h, theme);
        }
      }
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0（一覧の行・詳細のカード（未入力 × 2・損益・札・1 行）・ホームの行）`;
  });

  // BK326（#326・規則 B2。ui-guidelines 9.7 の 4）: 1 つ下と同じ行き先へは積まずに戻る。一覧 → メンバーの取引 a → まとまり g →
  // メンバーの行 a で a に戻り（history.length が増えない・a の窓の位置が戻る）、g → 別のメンバー b →「…」→ ［まとまりを見る］ で
  // 操作のシートが閉じて g に戻る。戻るを続けると a → 一覧
  await check('BK326', async () => {
    const { c, p, errors } = await recordContext({
      trades: [fakeTrade('t-last', FAKE_US30.id, 2, 1700000100000), ...GROUP_TRADES],
      groups: [GROUP_X_G2],
    });
    const A = '/trades/x-gc2';
    const B = '/trades/x-gf2';
    const G = '/trades/groups/x-g2';
    const path = () => new URL(p.url()).pathname;
    const len = () => p.evaluate(() => history.length);
    const depth = () => p.evaluate(() => history.state?.appDepth ?? -1);
    const waitMember = async (href) => {
      await expectPollAsync(async () => path() === href, `${href} に着く`);
      await p.locator('#detail-group-line').waitFor({ state: 'visible', timeout: 15000 });
      await settle(p);
    };
    const waitGroup = async () => {
      await expectPollAsync(async () => path() === G, 'まとまりの画面に着く');
      await waitReady(p, '両建て · US30 L');
      await p.locator('main .gmembers a').first().waitFor({ timeout: 15000 });
      await settle(p);
    };
    try {
      await p.setViewportSize({ width: 390, height: 844 });
      await p.goto(`${base}/trades`);
      await waitReady(p, '取引');
      await p.locator(`a.traderow[href="${A}"]`).click();
      await waitMember(A);
      // a の窓を下へ（届く範囲で）。戻ったときにこの位置に戻る
      await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await settle(p);
      const y0 = await p.evaluate(() => window.scrollY);
      const l0 = await len();
      await p.locator('#detail-group-line').click();
      await waitGroup();
      expectEq(await len(), l0 + 1, 'g へは積む');
      await p.locator(`main .gmembers a[href="${A}"]`).click();
      await waitMember(A);
      expectEq(await len(), l0 + 1, 'メンバーの行 a: 積まない（history.length が増えない）');
      expectEq(
        Math.abs((await p.evaluate(() => window.scrollY)) - y0) <= 1,
        true,
        `a の窓の位置（${y0}）`,
      );
      // a → g → b →「…」→ ［まとまりを見る］: 操作のシートが閉じて g に戻る
      await p.locator('#detail-group-line').click();
      await waitGroup();
      await p.locator(`main .gmembers a[href="${B}"]`).click();
      await waitMember(B);
      // 操作のシートの層の段は「進む」側に残るので、history.length ではなく印の深さで見る（b = 4・g = 3）
      const d1 = await depth();
      await p.locator('#detail-more').click();
      await p.locator('#detail-actions-sheet[open]').waitFor({ state: 'visible', timeout: 5000 });
      await settleSheet(p);
      await p.locator('#detail-action-group').click();
      await waitGroup();
      expectEq(await p.locator('dialog[open]').count(), 0, '操作のシートが閉じている');
      expectEq(await depth(), d1 - 1, '［まとまりを見る］: 積まずに戻る（印の深さが 1 つ浅い）');
      // 戻るを続けると a → 一覧
      await p.goBack();
      await waitMember(A);
      await p.goBack();
      await expectPollAsync(async () => path() === '/trades', '一覧へ戻る');
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return 'a → g → a で積まない・a の窓の位置が戻る、b の ［まとまりを見る］ で操作のシートを閉じて g に戻る、戻る 2 回で一覧';
  });

  // T-D4（#387・設計書 C113・AC-8 の自動の部分・KEEP-7）: 足のデータ（5 分足 120 本）を付けた答えのある取引（tx-bars）の詳細。
  // 当時の足はチャートの並びの後ろ・「なぜ」の前、押せることの 1 行・‹ › なし、押すとその足を選んで図の枠の中の左上に時刻と OHLC
  // （見出しの行の高さの差 1px 以下・記号と出どころが残る。#415・C123 の AC-8・AC-9 #4）（LC・
  // 取引は変わらない・書く要求 0 件）、Enter で何も起きない（URL は詳細のまま）、窓の横スクロール 0・入れ物を右端まで動かすと最後の
  // 足、縦 360 は 1 画面目に当時の足の見出しの行が下のタブより上・スクショの無い取引はチャートの並びが 1 行「スクショなし」・初めの見え方にイン と
  // 決済・価格の帯の札（LC・イン・決済）が重ならない・時刻の帯の札が図の中（#387 のデザインレビュー）。360×780・844×390（分割の右）・1440×900 × ダーク / ライト。
  // 物差しの帯（#415 R5）: tx-bars は計画の帯だけ、崩れの取引（tx-bars-b。S・LC 越え・B）は計画の帯と越えた帯（崩れの塗り）。
  // 足のある取引はこの手順の文脈だけに入れる（ほかの手順の件数を変えない）。--shots は detail-bars・detail-bars-picked（押した後）・
  // detail-bars-break（崩れの帯）・detail-bars-break-picked（帯の中の足を選んだ）・detail-bars-gap（窓・滑りの A）・detail-bars-nolc（LC なしの C）
  await check('T-D4', async () => {
    const seen = [];
    const bars = PENDING_BARS_DOC.bars;
    const lookOf = (p, out) => async (what, w) => {
      await settle(p);
      const m = await measure(p, w <= 390, TAP);
      const bad = [
        ...(m.h > 0 ? [`横 ${m.h}px`] : []),
        ...m.small.map((x) => `当たり<44 ${x}`),
        ...m.clipped.map((x) => `はみ出し ${x}`),
      ];
      if (bad.length > 0) throw new Error(`${what}: ${bad.join(' / ')}`);
      out.push(what);
    };
    const shotOf = (p) => async (slug, w, h, theme) => {
      if (!opts.shots) return;
      await settle(p);
      await p.screenshot({
        path: join(opts.shots, `${w}x${h}-${theme}-${slug}.png`),
        fullPage: w < 1024 && w < h,
      });
    };
    for (const [w, h] of [
      [360, 780],
      [844, 390],
      [1440, 900],
    ])
      for (const theme of THEMES) {
        const c = await browser.newContext({
          viewport: { width: w, height: h },
          storageState: signedIn,
          hasTouch: w < 1024,
        });
        await setupContext(c, theme);
        const fake = await installFakeApi(c, {
          trades: [
            ...REVIEW_S1,
            ANSWERED_WITH_BARS,
            ANSWERED_BARS_BREAK,
            ANSWERED_BARS_GAP,
            ANSWERED_BARS_NOLC,
          ],
          bars: {
            'tx-bars': PENDING_BARS_DOC,
            'tx-bars-b': PENDING_BARS_DOC,
            'tx-bars-g': PENDING_BARS_DOC,
            'tx-bars-n': PENDING_BARS_DOC,
          },
        });
        const p = await c.newPage();
        const errors = [];
        const writes = [];
        p.on('pageerror', (e) => errors.push(e.message));
        p.on('request', (r) => {
          if (r.url().includes('/api/') && r.method() !== 'GET') writes.push(r.method());
        });
        const tag = `${w}×${h} ${theme}`;
        try {
          await p.goto(`${base}/trades/tx-bars`);
          await waitDetail(p);
          await p.locator('#detail-bars-surface').waitFor({ timeout: 15000 });
          await settle(p);
          // 並び: チャートの並び → 当時の足 → 「なぜ」のカード（判定のカードとチャートの間には無い）
          const order = await p.evaluate(() =>
            [...document.querySelectorAll('main .verdict, main .dcharts, #detail-bars, main .dwhy')]
              .map((e) =>
                e.id === 'detail-bars'
                  ? 'bars'
                  : e.classList.contains('dcharts')
                    ? 'charts'
                    : e.classList.contains('dwhy')
                      ? 'why'
                      : 'verdict',
              )
              .filter((x, i, a) => a.indexOf(x) === i),
          );
          expectEq(order.join(','), 'verdict,charts,bars,why', `${tag} 並び`);
          expectEq(
            await p.locator('#detail-bars .bars__pickrow').count(),
            0,
            `${tag} 押せる 1 行なし`,
          );
          expectEq(
            await p.locator('#detail-bars-prev, #detail-bars-next').count(),
            0,
            `${tag} ‹ › なし`,
          );
          const label = (await p.locator('#detail-bars-surface').getAttribute('aria-label')) ?? '';
          expectEq(label.includes('LC'), false, `${tag} 名前に LC を言わない`);
          // スクショの無い取引: チャートの並びは 1 行「スクショなし」（空の 2 枠を描かない。#387 のデザインレビュー）
          expectEq(
            await p.locator('main .dcharts__nonerow').count(),
            1,
            `${tag} スクショなしの 1 行`,
          );
          expectEq(
            await p.locator('main .dcharts__nonerow a[aria-label="スクショを追加"]').count(),
            1,
            `${tag} ＋ スクショ（#417 R6）`,
          );
          expectEq(await p.locator('main .dchart--none').count(), 0, `${tag} 空の枠なし`);
          if (w < 600) {
            // 縦: 1 画面目（スクロールの前）に当時の足の見出しの行が下のタブより上
            const g = await p.evaluate(() => ({
              bars: Math.round(
                document.querySelector('#detail-bars .bars__head')?.getBoundingClientRect()
                  .bottom ?? 1e9,
              ),
              nav: Math.round(
                document.querySelector('.appnav')?.getBoundingClientRect().top ??
                  window.innerHeight,
              ),
            }));
            if (g.bars > g.nav)
              throw new Error(
                `${tag}: 当時の足の見出しの行の下端 ${g.bars}px が下のタブ ${g.nav}px より下`,
              );
          }
          // 初めの見え方: イン と決済の足が両方とも窓の中・価格の帯の札（LC・イン・決済）が重ならない・時刻の帯の札が図の中
          const look = await p.evaluate(() => {
            const el = document.getElementById('detail-bars-surface');
            const box = el.getBoundingClientRect();
            const viewW = el.clientWidth - 52;
            const seenAt = (i) => {
              const x = (i + 0.5) * Number(el.dataset.pitch) - el.scrollLeft;
              return x >= 0 && x <= viewW;
            };
            const idx = (k) =>
              Number(
                document
                  .querySelector(`#detail-bars [data-mark="${k}"]`)
                  ?.getAttribute('data-index'),
              );
            const ys = [...document.querySelectorAll('#detail-bars .bars__tag')]
              .map((g) => Number(g.getAttribute('data-tag-y')))
              .sort((a, b) => a - b);
            const gaps = ys.slice(1).map((y, i) => y - ys[i]);
            const out = [...document.querySelectorAll('#detail-bars .bars__mtagbg')].filter((r) => {
              const b = r.getBoundingClientRect();
              return b.left < box.left - 0.5 || b.right > box.left + viewW + 0.5;
            }).length;
            return {
              entry: seenAt(idx('entry')),
              exit: seenAt(idx('exit')),
              tags: ys.length,
              minGap: gaps.length ? Math.min(...gaps) : 99,
              exitTag: document.querySelectorAll('#detail-bars .bars__tag--exit').length,
              out,
            };
          });
          expectEq(look.entry && look.exit, true, `${tag} 初めの見え方にイン と決済`);
          expectEq(look.exitTag, 1, `${tag} 決済の札`);
          expectEq(look.tags, 3, `${tag} 価格の帯の札 3 枚`);
          if (look.minGap < 18)
            throw new Error(`${tag}: 価格の帯の札が重なる（間 ${look.minGap}px）`);
          expectEq(look.out, 0, `${tag} 時刻の帯の札が図の外`);
          // 物差しの帯（#415 R5）: tx-bars は勝ち = 計画の帯だけ
          expectEq(await p.locator('#detail-bars .bars__band--plan').count(), 1, `${tag} 計画の帯`);
          expectEq(
            await p.locator('#detail-bars .bars__band--over').count(),
            0,
            `${tag} 越えた帯なし`,
          );
          await p.locator('#detail-bars').scrollIntoViewIfNeeded();
          await lookOf(p, seen)(`${tag} 開いた所`, w);
          await shotOf(p)('detail-bars', w, h, theme);
          // 押す: エントリーの 5 本前の足を選んで図の中の左上に時刻と OHLC（LC は保存した値のまま・書く要求なし）
          const headH = () =>
            p.evaluate(
              () =>
                document.querySelector('#detail-bars .bars__head').getBoundingClientRect().height,
            );
          const h0 = await headH();
          const left = await p.evaluate(
            () => document.getElementById('detail-bars-surface').scrollLeft,
          );
          const k = PENDING_BARS_ENTRY_INDEX - 5;
          await p
            .locator('#detail-bars-surface')
            .click({ position: { x: (k + 0.5) * (await pitchOf(p)) - left, y: 100 } });
          await expectPollAsync(
            async () => (await p.locator(`#detail-bars [data-selected="${k}"]`).count()) === 1,
            `${tag} 押した足を選ぶ`,
          );
          await shotOf(p)('detail-bars-picked', w, h, theme);
          const readout = await p.locator('#detail-bars .bars__readout').textContent();
          expectEq(
            /(安|L) /.test(readout ?? '') && (readout ?? '').includes(`${bars[k].low}`),
            true,
            `${tag} 図の中の読み出し（${readout}）`,
          );
          const dh = Math.abs((await headH()) - h0);
          if (!(dh <= 1)) throw new Error(`${tag}: 押した後に見出しの行の高さが ${dh}px 変わる`);
          const hd = (await p.locator('#detail-bars .bars__head').textContent()) ?? '';
          for (const s of ['EXAMPLE:IDX1!', 'TradingView'])
            expectEq(hd.includes(s), true, `${tag} 押した後も見出しの行に ${s}`);
          const ro = await p.evaluate(() => {
            const r = document.querySelector('#detail-bars .bars__readout');
            const a = r.getBoundingClientRect();
            const f = document.querySelector('#detail-bars .bars__frame').getBoundingClientRect();
            return {
              inFrame:
                a.left >= f.left - 0.5 &&
                a.right <= f.right + 0.5 &&
                a.top >= f.top - 0.5 &&
                a.bottom <= f.bottom + 0.5,
              inHead: !!r.closest('.bars__head'),
            };
          });
          expectEq(ro.inFrame && !ro.inHead, true, `${tag} 読み出しは図の枠の中`);
          expectEq(
            (await p.locator('#detail-bars .bars__lc, #detail-bars .bars__lclabel').count()) > 0,
            true,
            `${tag} 保存した LC`,
          );
          // Enter で何も起きない（詳細のまま・書く要求なし）
          await p.locator('#detail-bars-surface').focus();
          await p.keyboard.press('Enter');
          await settle(p);
          expectEq(new URL(p.url()).pathname, '/trades/tx-bars', `${tag} Enter の後も詳細`);
          // 右端まで動かす → 最後の足が見える（窓の横スクロールは 0 のまま）
          await p.evaluate(() => {
            const el = document.getElementById('detail-bars-surface');
            el.scrollLeft = el.scrollWidth;
          });
          await expectPollAsync(
            async () =>
              (await p.locator(`#detail-bars g[data-bar="${bars.length - 1}"]`).count()) === 1,
            `${tag} 右端で最後の足`,
          );
          await lookOf(p, seen)(`${tag} 右端`, w);
          // 崩れの形（#415 R5・AC-14）: S で決済が LC を越えた B → 計画の帯と越えた帯（崩れの塗り）。帯は 1 画面目の判定のカードの
          // 物差しと同じ区間（横スクロールは 0 のまま）
          await p.goto(`${base}/trades/tx-bars-b`);
          await waitDetail(p);
          await p.locator('#detail-bars-surface').waitFor({ timeout: 15000 });
          await settle(p);
          expectEq(
            await p.locator('main .verdict .ruler__over').count(),
            1,
            `${tag} 崩れ: 物差しの越えた区間`,
          );
          expectEq(
            await p.locator('#detail-bars .bars__band--plan').count(),
            1,
            `${tag} 崩れ: 計画の帯`,
          );
          expectEq(
            await p.locator('#detail-bars .bars__band--over.bars__band--break').count(),
            1,
            `${tag} 崩れ: 越えた帯（崩れの塗り）`,
          );
          await p.locator('#detail-bars').scrollIntoViewIfNeeded();
          await lookOf(p, seen)(`${tag} 崩れの帯`, w);
          await shotOf(p)('detail-bars-break', w, h, theme);
          // 札（物差しの言葉）と LC を初めて越えた足の印
          // 札は保有の区間が 40px 以上のときだけ（狭いとイン・決済の足に重なる。#441）。狭ければ ＋ で広げると出る
          const LABELS = '−1R,1.2R 超え';
          const labels = async () =>
            (await p.locator('#detail-bars .bars__bandtag').allTextContents()).join(',');
          const bandW = async () =>
            Number(await p.locator('#detail-bars .bars__band--plan').getAttribute('width'));
          const w0 = await bandW();
          expectEq(await labels(), w0 >= 40 ? LABELS : '', `${tag} 崩れ: 帯の札（幅 ${w0}px）`);
          await p.locator('#detail-bars-zoom').click();
          const pad = p.locator('#detail-bars-zoompad button');
          for (let i = 0; i < 6 && (await bandW()) < 40; i++) {
            await pad.nth(1).click();
            await settle(p);
          }
          expectEq(await labels(), LABELS, `${tag} 崩れ: 広げた後の帯の札`);
          await pad.nth(2).click();
          await p.locator('#detail-bars-zoom').click();
          await settle(p);
          expectEq(
            await p.locator('#detail-bars .bars__bandmark').count(),
            1,
            `${tag} 崩れ: 越えた足の印`,
          );
          // 選んだ足が帯の中（保有の区間のまん中の足を押す）: 選んだ足の柱は帯の上に描く
          {
            const k = PENDING_BARS_ENTRY_INDEX + 3;
            const left = await p.evaluate(
              () => document.getElementById('detail-bars-surface').scrollLeft,
            );
            await p
              .locator('#detail-bars-surface')
              .click({ position: { x: (k + 0.5) * (await pitchOf(p)) - left, y: 100 } });
            await expectPollAsync(
              async () =>
                (await p.locator(`#detail-bars .bars__sel[data-selected="${k}"]`).count()) === 1,
              `${tag} 崩れ: 帯の中の足を選ぶ`,
            );
            const above = await p.evaluate(() => {
              const sel = document.querySelector('#detail-bars .bars__sel');
              const band = document.querySelector('#detail-bars .bars__bandset');
              return sel && band
                ? (band.compareDocumentPosition(sel) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
                : false;
            });
            expectEq(above, true, `${tag} 崩れ: 選んだ足の柱は帯の上`);
            await lookOf(p, seen)(`${tag} 帯の中の足を選んだ`, w);
            await shotOf(p)('detail-bars-break-picked', w, h, theme);
          }
          // 窓・滑りで LC を越えた計画どおり（A）: 越えた帯は本文の色（段の塗りなし）
          await p.goto(`${base}/trades/tx-bars-g`);
          await waitDetail(p);
          await p.locator('#detail-bars-surface').waitFor({ timeout: 15000 });
          await settle(p);
          expectEq(
            await p.locator('#detail-bars .bars__band--over').count(),
            1,
            `${tag} 窓・滑り: 越えた帯`,
          );
          expectEq(
            await p
              .locator(
                '#detail-bars .bars__band--over.bars__band--break, #detail-bars .bars__band--over.bars__band--worst',
              )
              .count(),
            0,
            `${tag} 窓・滑り: 段の塗りなし`,
          );
          await p.locator('#detail-bars').scrollIntoViewIfNeeded();
          await lookOf(p, seen)(`${tag} 窓・滑りの帯`, w);
          await shotOf(p)('detail-bars-gap', w, h, theme);
          // LC なしの極悪（C）: 物差しは価格の位置の図・当時の足に帯なし
          await p.goto(`${base}/trades/tx-bars-n`);
          await waitDetail(p);
          await p.locator('#detail-bars-surface').waitFor({ timeout: 15000 });
          await settle(p);
          expectEq(
            await p.locator('#detail-bars .bars__band').count(),
            0,
            `${tag} LC なし: 帯なし`,
          );
          await p.locator('#detail-bars').scrollIntoViewIfNeeded();
          await lookOf(p, seen)(`${tag} LC なし`, w);
          await shotOf(p)('detail-bars-nolc', w, h, theme);
          expectEq(writes.length, 0, `${tag} 書く要求`);
          expectEq(fake.barsGets.includes('tx-bars'), true, `${tag} 足を読んだ`);
          expectEq(fake.barsWrites.length, 0, `${tag} 足の入口へ書かない`);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。当時の足はチャートの並びの後ろ・「なぜ」の前・押せる 1 行と ‹ › なし・押すと足を選んで図の中に読み出し（見出しの行は変わらない）・Enter で何も起きない・書く要求 0・右端で最後の足・スクショなしの 1 行・初めの見え方にイン と決済・価格の帯の札 3 枚が重ならない・時刻の札が図の中・縦は 1 画面目に当時の足の見出し・物差しの帯（計画 / 崩れの越えた帯）`;
  });

  // D393（#393 PR-C・設計書 C116・AC-11）: 日付だけの取引の詳細。上の帯は「決済 2026/11/05」だけ（保有の時間・時・分なし）、
  // 「すべての欄」の時刻は「2026/11/05 · 時刻なし」、振り返り待ち（px-day）も同じ上の帯。
  // 360×780・844×390・1440×900 × ダーク / ライトで横 0・当たり 0・はみ出し 0。--shots は detail-dayonly・detail-dayonly-fields
  await check('D393', async () => {
    const seen = [];
    for (const [w, h] of [
      [360, 780],
      [844, 390],
      [1440, 900],
    ])
      for (const theme of THEMES) {
        const c = await browser.newContext({
          viewport: { width: w, height: h },
          storageState: signedIn,
          hasTouch: w < 1024,
        });
        await setupContext(c, theme);
        const fake = await installFakeApi(c, {
          trades: [...REVIEW_S1, DAY_ONLY_ANSWERED, DAY_ONLY_PENDING, DAY_ONLY_HALF],
        });
        const p = await c.newPage();
        const errors = [];
        p.on('pageerror', (e) => errors.push(e.message));
        const tag = `${w}×${h} ${theme}`;
        const look = async (what) => {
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
        const shot = async (slug) => {
          if (!opts.shots) return;
          await settle(p);
          await p.screenshot({
            path: join(opts.shots, `${w}x${h}-${theme}-${slug}.png`),
            fullPage: w < 1024 && w < h,
          });
        };
        try {
          for (const id of ['t-day', 'px-day', 'px-dayh']) {
            await p.goto(`${base}/trades/${id}`);
            await waitDetail(p);
            const sub = ((await p.locator('.detail__when').first().textContent()) ?? '').trim();
            expectEq(sub, '決済 2026/11/05', `${tag} ${id} の上の帯`);
            await look(`${tag} ${id} 詳細`);
            await shot(`detail-dayonly-${id}`);
          }
          await p.goto(`${base}/trades/t-day/fields`);
          await p.locator('.fields__row').first().waitFor({ timeout: 15000 });
          const rows = (await p.locator('main').textContent()) ?? '';
          for (const want of ['2026/11/05 · 時刻なし', '2026/11/02 · 時刻なし'])
            if (!rows.includes(want)) throw new Error(`${tag} すべての欄: ${want}`);
          await look(`${tag} すべての欄`);
          await shot('detail-dayonly-fields');
          expectEq(errors.length, 0, `${tag} ページのエラー`);
          void fake;
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。上の帯は「決済 2026/11/05」だけ・すべての欄は「· 時刻なし」`;
  });

  // T-D6（#431・C128）: ［チャートを作る］ の待ちの見せ方（作成中・4 秒超え・できた・一時の失敗・アプリでは作れない。中身は bars-making.mjs）
  await check('T-D6', () =>
    barsMakingStep(kit, {
      prefix: 'detail',
      trade: TX_BARS_READY,
      withBars: ANSWERED_WITH_BARS,
      url: (id) => `/trades/${id}`,
      below: 'main .dwhy',
    }),
  );

  // T-D7（#441・C131）: 当時のチャートの時間足の切り替えと時間の範囲（本物の 2 本指まで。中身は bars-frames.mjs）
  await check('T-D7', () =>
    barsFramesStep(kit, {
      prefix: 'detail',
      trade: ANSWERED_WITH_BARS,
      url: (id) => `/trades/${id}`,
      below: 'main .dwhy',
      pick: false,
    }),
  );

  // T-D8（#447・C135）: 当時のチャートの全画面（中身は bars-full.mjs）
  await check('T-D8', () =>
    barsFullStep(kit, {
      prefix: 'detail',
      trade: ANSWERED_WITH_BARS,
      url: (id) => `/trades/${id}`,
      pick: false,
    }),
  );

  // T-D9（#446・C136）: 当時のチャートの指標（中身は bars-indicators.mjs）
  await check('T-D9', () => barsIndicatorsStep(kit, { trade: ANSWERED_WITH_BARS }));

  // T-D10（#445・C138）: 保有中の含み損益（中身は bars-open-pnl.mjs）
  await check('T-D10', () => barsOpenPnlStep(kit, { trade: ANSWERED_WITH_BARS }));

  // T-D11（#445・C138）: オプションのポジションの含み損益（中身は bars-option-pnl.mjs）
  await check('T-D11', () => barsOptionPnlStep(kit, { trade: ANSWERED_WITH_BARS }));

  // D443（#443・C137）: 先物・オプションの取引を日経225 の値で描いたチャート（中身は bars-index.mjs）
  await check('D443', () =>
    barsIndexStep(kit, {
      prefix: 'detail',
      trade: ANSWERED_WITH_BARS,
      url: (id) => `/trades/${id}`,
    }),
  );

  // T-D5（#404・設計書 C121・AC-6）: 足の要約の無い取引の詳細の足の依頼の段。(a) 時刻のある取引（tx-req）: 並び
  // verdict,charts,request,why・段の上端がチャートの並びの下端より下・［チャートを作る］ を押すと PUT 1 本・「アプリでは作れません」・
  // フォーカスは見出しへ・再読み込みしても同じ文・［スクショを入れる］ は編集の画面のチャートへ（#441）。(b) 付けられなかった
  // （tx-reqf）: 理由の文・見出しの行に ［イン・決済を直す］・理由の下に ［もう一度作る］（#428）。(c) 日付だけ（t-day）: 文だけ・ボタン 0。(d) 要約のある取引（tx-bars）: 依頼の段 0。
  // (e) 編集の画面に .bars--request が 0。360×780・844×390・1440×900 × ダーク / ライトで横 0・当たり 0・はみ出し 0。
  // --shots は detail-bars-request-ready / -requested / -failed / -notime。#417（C125・AC-2・AC-3）:
  // 付けられなかったは理由の下に次にすること・どの状態も見出しの行が 1 行（操作の上端 < 題の下端）
  await check('T-D5', async () => {
    const seen = [];
    const SEC = '#detail-bars-request';
    const ACT = '#detail-bars-request-action';
    const LINE = '#detail-bars-request-line';
    const CANNOT_LINE =
      'この取引のチャートは、アプリでは作れませんアプリから使える相場データがありません';
    const SHOT = '#detail-bars-request-shot';
    const firstScreen = [];
    for (const [w, h] of [
      [360, 780],
      [844, 390],
      [1440, 900],
    ])
      for (const theme of THEMES) {
        const c = await browser.newContext({
          viewport: { width: w, height: h },
          storageState: signedIn,
          hasTouch: w < 1024,
        });
        await setupContext(c, theme);
        const fake = await installFakeApi(c, {
          trades: [
            ...REVIEW_S1,
            TX_BARS_READY,
            TX_BARS_FAILED,
            DAY_ONLY_ANSWERED,
            ANSWERED_WITH_BARS,
          ],
          bars: { 'tx-bars': PENDING_BARS_DOC },
        });
        const p = await c.newPage();
        const errors = [];
        p.on('pageerror', (e) => errors.push(e.message));
        const tag = `${w}×${h} ${theme}`;
        const look = async (what) => {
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
        const shot = async (slug) => {
          if (!opts.shots) return;
          await settle(p);
          await p.locator(SEC).scrollIntoViewIfNeeded();
          await p.screenshot({ path: join(opts.shots, `${w}x${h}-${theme}-${slug}.png`) });
        };
        const lineText = async () => ((await p.locator(LINE).textContent()) ?? '').trim();
        const actText = async () => ((await p.locator(ACT).textContent()) ?? '').trim();
        const reqs = (m) => fake.barsRequests.filter((r) => r.method === m).length;
        // #417 AC-3: 見出しの行が 1 行（右端の操作の上端が題の下端より上）
        // 見出しの行の操作（既定 = ［チャートを作る］ などの操作。直す場所のある理由は直す場所のボタン = #428）
        const headOneLine = async (what, sel = '#detail-bars-request-action') => {
          const g = await p.evaluate((s) => {
            const t = document.querySelector('#detail-bars-request-title')?.getBoundingClientRect();
            const a = document.querySelector(s)?.getBoundingClientRect();
            return t && a ? { top: Math.round(a.top), bottom: Math.round(t.bottom) } : null;
          }, sel);
          if (g === null) throw new Error(`${what}: 題か操作が無い`);
          if (!(g.top < g.bottom))
            throw new Error(
              `${what}: 見出しの行が折れた（操作の上端 ${g.top} ≥ 題の下端 ${g.bottom}）`,
            );
        };
        try {
          // (a) 作れる → アプリでは作れない
          await p.goto(`${base}/trades/tx-req`);
          await waitDetail(p);
          await p.locator(SEC).waitFor({ timeout: 15000 });
          const order = await p.evaluate(() =>
            [
              ...document.querySelectorAll(
                'main .verdict, main .dcharts, #detail-bars-request, main .dwhy',
              ),
            ]
              .map((e) =>
                e.id === 'detail-bars-request'
                  ? 'request'
                  : e.classList.contains('dcharts')
                    ? 'charts'
                    : e.classList.contains('dwhy')
                      ? 'why'
                      : 'verdict',
              )
              .filter((x, i, a) => a.indexOf(x) === i),
          );
          expectEq(order.join(','), 'verdict,charts,request,why', `${tag} 並び`);
          const below = await p.evaluate(() => {
            const r = document.querySelector('#detail-bars-request')?.getBoundingClientRect();
            const ch = document.querySelector('main .dcharts')?.getBoundingClientRect();
            return r && ch ? Math.round(r.top - ch.bottom) : null;
          });
          if (below === null || below < 0)
            throw new Error(`${tag} 段がチャートの並びより上（${below}）`);
          // スクショの無い取引はチャートの並びが 1 行「スクショなし」（依頼の段を 1 画面目へ寄せる。#404 のデザインレビュー 2）
          expectEq(await p.locator('main .dcharts--none').count(), 1, `${tag} スクショなしの 1 行`);
          // #417 R6（AC-8 6-1）: スクショなしの行の操作は「＋ スクショ」（読み上げ「スクショを追加」・行き先はチャートの部分）で、
          // 「スクショなし」と同じ行
          const add = await p.evaluate(() => {
            const a = document.querySelector('main .dcharts__nonerow a');
            const t = document.querySelector('main .dcharts__nonetext')?.getBoundingClientRect();
            if (!a || !t) return null;
            const r = a.getBoundingClientRect();
            return {
              name: a.getAttribute('aria-label'),
              href: a.getAttribute('href'),
              text: (a.textContent ?? '').trim(),
              icon: a.querySelectorAll('svg.icon').length,
              oneLine: r.top < t.bottom && t.top < r.bottom,
            };
          });
          expectEq(
            JSON.stringify(add),
            JSON.stringify({
              name: 'スクショを追加',
              href: '/trades/tx-req/edit?part=charts',
              text: 'スクショ',
              icon: 1,
              oneLine: true,
            }),
            `${tag} ＋ スクショ`,
          );
          const top = await p.evaluate(() =>
            Math.round(document.querySelector('#detail-bars-request').getBoundingClientRect().top),
          );
          firstScreen.push(`${w}×${h} ${top}px`);
          if (w === 360 && top >= h)
            throw new Error(`${tag} 依頼の段が 1 画面目の外（上端 ${top}px）`);
          expectEq(await actText(), 'チャートを作る', `${tag} 出せるのボタン`);
          expectEq(await lineText(), '', `${tag} 出せるの文`);
          await headOneLine(`${tag} 出せる`);
          await look(`${tag} 出せる`);
          await shot('detail-bars-request-ready');
          await p.locator(ACT).click();
          await expectPollAsync(async () => (await lineText()) === CANNOT_LINE, `${tag} 作れない`);
          expectEq(reqs('PUT'), 1, `${tag} PUT`);
          expectEq(await p.locator(ACT).count(), 0, `${tag} 作れない取引の操作`);
          expectEq(await p.locator(`${SEC} .badge--pending`).count(), 0, `${tag} 札は無い`);
          expectEq(
            await p.locator(SHOT).getAttribute('href'),
            '/trades/tx-req/edit?part=charts',
            `${tag} スクショを入れる道`,
          );
          expectEq(await p.locator(`${SEC} .bars__frame--wait`).count(), 1, `${tag} 結果も同じ枠`);
          expectEq(
            await p.evaluate(() => document.activeElement?.id ?? ''),
            'detail-bars-request-title',
            `${tag} フォーカス（押したボタンは枠に替わる。#431）`,
          );
          await look(`${tag} 作れない`);
          await shot('detail-bars-request-cannot');
          await p.reload();
          await waitDetail(p);
          await p.locator(SEC).waitFor({ timeout: 15000 });
          expectEq(await lineText(), CANNOT_LINE, `${tag} 開き直しても同じ文`);
          expectEq(
            await p.locator(`${SEC} .bars__frame--wait`).count(),
            0,
            `${tag} 開き直したら行だけ`,
          );
          await headOneLine(`${tag} 作れない`, SHOT);
          expectEq(reqs('DELETE'), 0, `${tag} DELETE`);
          expectEq(reqs('PUT'), 1, `${tag} PUT は 1 本のまま`);
          // (b) 付けられなかった
          await p.goto(`${base}/trades/tx-reqf`);
          await waitDetail(p);
          await p.locator(SEC).waitFor({ timeout: 15000 });
          expectEq(
            ((await p.locator(`${LINE} .bars__reqreason`).textContent()) ?? '').trim(),
            'チャートの価格がイン・決済と合いませんでした',
            `${tag} 理由の文`,
          );
          // 直す場所のある理由（#428 のデザインレビュー 5）: 見出しの行の操作 = 直す場所（編集の画面へのリンク・2 番目の重さ）、
          // ［もう一度作る］ は理由の下。次にすることの 1 行はボタンと同じことを言うので出さない
          expectEq(await p.locator(`${LINE} .bars__reqnext`).count(), 0, `${tag} 次にすること`);
          const fix = p.locator('#detail-bars-request-fix');
          expectEq(((await fix.textContent()) ?? '').trim(), 'イン・決済を直す', `${tag} 直す道`);
          expectEq(await fix.getAttribute('href'), '/trades/tx-reqf/edit', `${tag} 直す道の行き先`);
          expectEq(
            await p.locator(`${SEC} .bars__reqhead #detail-bars-request-fix`).count(),
            1,
            `${tag} 直す道が見出しの行に無い`,
          );
          expectEq(
            (
              (await p.locator(`${SEC} .bars__reqfix #detail-bars-request-action`).textContent()) ??
              ''
            ).trim(),
            'もう一度作る',
            `${tag} 理由の下の ［もう一度作る］`,
          );
          await headOneLine(`${tag} 付けられなかった`, '#detail-bars-request-fix');
          await look(`${tag} 付けられなかった`);
          await shot('detail-bars-request-failed');
          // (c) 日付だけ: 文だけ
          await p.goto(`${base}/trades/t-day`);
          await waitDetail(p);
          await p.locator(SEC).waitFor({ timeout: 15000 });
          expectEq(await lineText(), '時刻を入れるとチャートを作れます', `${tag} 出せないの文`);
          expectEq(
            await p.locator(`${SEC} button:not(.info)`).count(),
            0,
            `${tag} 出せないのボタン`,
          );
          // 時刻を入れに行く道（#404 のデザインレビュー 5。振り返り待ちは答えの画面・答えのある取引は編集の画面）
          const toTime = await p
            .locator(`${SEC} a#detail-bars-request-action`)
            .getAttribute('href');
          if (!toTime || !/^\/trades\/t-day\/(edit|answer)$/.test(toTime))
            throw new Error(`${tag} 出せないの ［時刻を入れる］ の行き先（${toTime}）`);
          await headOneLine(`${tag} 出せない`);
          await look(`${tag} 出せない`);
          await shot('detail-bars-request-notime');
          // (d) 要約のある取引: 当時の足のまま・依頼の段なし
          await p.goto(`${base}/trades/tx-bars`);
          await waitDetail(p);
          await p.locator('#detail-bars').waitFor({ timeout: 15000 });
          expectEq(await p.locator(SEC).count(), 0, `${tag} 要約ありに依頼の段`);
          // (e) 編集の画面には出さない
          await p.goto(`${base}/trades/tx-req/edit`);
          await waitReady(p, '取引を編集');
          expectEq(await p.locator('.bars--request').count(), 0, `${tag} 編集の画面に依頼の段`);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。並び verdict,charts,request,why・押すと PUT 1 本で「アプリでは作れません」（フォーカスは見出し・開き直しても同じ・スクショを入れる道）・理由の文・日付だけは文と ［時刻を入れる］・要約ありと編集の画面に段なし・依頼の段の上端（${[...new Set(firstScreen)].join(' / ')}）`;
  });
}
