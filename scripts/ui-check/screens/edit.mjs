import { join } from 'node:path';
import { pickByCross } from '../bars-cross.mjs';
import { barsFramesStep } from '../bars-frames.mjs';
import { barsFullStep } from '../bars-full.mjs';
import { barsTuneStep } from '../bars-indicators.mjs';
import {
  expectPollAsync,
  measure,
  opts,
  settle,
  setupContext,
  TAP,
  THEMES,
  waitDetail,
  waitReady,
} from '../base.mjs';
import {
  ANSWERED_WITH_BARS,
  DAY_ONLY_ANSWERED,
  DAY_ONLY_EXIT_END,
  installFakeApi,
  PENDING_BARS_DOC,
  PENDING_BARS_ENTRY_INDEX,
  REVIEW_S1,
} from '../fixtures.mjs';
import { accountsGroup, chartsGroup, fxGroup, pagesGroup, zoomPagesGroup } from '../groups.mjs';
import {
  CHART_MARKER,
  closeSheets,
  expectSheetInWindow,
  makeChart,
  makeImage,
  openEditFields,
  openVerdict,
  seg,
  settleSheet,
  sheetBox,
} from '../helpers.mjs';

/**
 * 画面の検査の単位「取引の編集」: 編集の画面（口座 2 つ・外貨建て・チャートの差し替え）と、T-E1〜T-E11（当時の足で LC。#387）
 */
export const id = 'edit';
export const title = '取引の編集';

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

/** 手順（T-E1・T-E2・T-E3・T-E4・T-E5・T-E6・T-E7・T-E8・T-E9・T-E10・T-E11） */
export async function flows(kit) {
  const {
    browser,
    signedIn,
    base,
    check,
    expectEq,
    path,
    recordContext,
    verdictOf,
    OWNER_ACCOUNTS,
    resnapTrade,
    overflowX,
    shootPair,
    openCompare,
  } = kit;
  await check('T-E1', async () => {
    const { c, p, fake, errors } = await recordContext({ capitalYen: 2000000 });
    try {
      await p.goto(`${base}/trades/x-e1`);
      await waitReady(p, 'US30 · L');
      await p.locator('#detail-edit').click();
      await waitReady(p, '取引を編集');
      await p.locator('#edit-submit').waitFor();
      expectEq(await p.locator('#record-lc').inputValue(), '99.5', 'LC の欄');
      expectEq((await verdictOf(p)).badge, '悪い損失', '編集前');
      await seg(p, 'LC を動かしたか', 'そのまま').click();
      expectEq(
        await p.locator('#edit-change').textContent(),
        '判定: 悪い損失 −1.0R → いい損失 −1.0R',
        '保存の帯の直す前 → 直した後',
      );
      const v = await verdictOf(p);
      expectEq(v.badge, 'いい損失', 'プレビュー');
      if (!v.text.includes('−1.0R') || !v.text.includes('0.5%') || v.text.includes('0.3%'))
        throw new Error(`プレビュー: ${v.text}`);
      await p.locator('#edit-submit').click();
      await waitReady(p, 'US30 · L');
      expectEq(path(p), '/trades/x-e1', '保存の後の URL');
      await p.locator('.verdict .badge').first().waitFor();
      const after = await verdictOf(p);
      expectEq(after.badge, 'いい損失', '保存の後');
      if (!after.text.includes('0.5%')) throw new Error(`保存の後: ${after.text}`);
      expectEq(fake.puts.length, 1, 'PUT の数');
      expectEq(JSON.stringify(fake.puts[0].body.lcMove), '{"kind":"none"}', 'LC を動かしたか');
      expectEq(fake.trades.find((t) => t.id === 'x-e1').snapshot.capitalYen, 1000000, '写した資金');
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '直す前 B →「そのまま」でプレビューも保存後も A・−1.0R・0.5%（今の資金 2,000,000 円の 0.3% にならない）';
  });

  await check('T-E2', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await p.goto(`${base}/trades/x-e2`);
      await waitReady(p, 'US30 · L');
      await p.locator('.verdict .badge').first().waitFor();
      const before = await verdictOf(p);
      expectEq(before.badge, '悪い損失', '編集前');
      if (!before.reasons.some((r) => r.includes('チャートから'))) throw new Error('直す前の理由');
      await p.goto(`${base}/trades/x-e2/edit`);
      await waitReady(p, '取引を編集');
      const notice = await p.locator('#edit-orphans').textContent();
      if (
        !notice?.includes('エントリー時: 4 時間足・決済時: 日足') ||
        !notice.includes('保存時に削除されます')
      )
        throw new Error(`外す旨: ${notice}`);
      await p.locator('#edit-submit').click();
      await waitReady(p, 'US30 · L');
      await p.locator('.verdict .badge').first().waitFor();
      expectEq((await verdictOf(p)).badge, 'いい損失', '保存の後');
      const body = fake.puts[0]?.body ?? {};
      expectEq(
        'entryChartTimeframe' in body || 'exitChartTimeframe' in body,
        false,
        '本文の時間足',
      );
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return 'チャートの無い枠の時間足を外す旨を出し、何も変えずに保存 → 200、保存の後 A';
  });

  await check('T-E3', async () => {
    const { c, p, fake, errors } = await recordContext({ accounts: OWNER_ACCOUNTS() });
    try {
      fake.trades.push(resnapTrade('x-e3', 1700000000008, null, 30));
      await p.setViewportSize({ width: 360, height: 780 });
      await p.goto(`${base}/trades/x-e3/edit`);
      await waitReady(p, '取引を編集');
      await p.locator('#edit-submit').waitFor();
      // 比較は 1 行「今の値と比べる」（#131。カード・折りたたみは置かない）
      expectEq(await p.locator('main details, main section.resnap').count(), 0, '画面の中の枠');
      expectEq(
        ((await p.locator('#edit-compare').textContent()) ?? '').trim(),
        '今の値と比べる1 か所違います',
        '比較の行',
      );
      await openCompare(p);
      const panel = p.locator('#edit-compare-sheet .resnap');
      const ptext = (await panel.textContent()) ?? '';
      if (
        !ptext.includes('この取引には資金が保存されていないため、過剰リスクを判定していません。') ||
        !ptext.includes('200,000円') ||
        !ptext.includes('2.5%') ||
        !ptext.includes('「いい損失」から「悪い損失」に変わります') ||
        ptext.includes('写')
      )
        throw new Error(`比較のシート: ${ptext}`);
      expectEq(
        await p.locator('input[name="edit-resnapshot"][value="recorded"]').isChecked(),
        true,
        '2 択の既定',
      );
      await shootPair(p, '#edit-compare-sheet .resnap', 'edit-resnapshot-owner-compare');
      // 判定のシートの注記のそばの ［今の値で再計算］（押すと比較のシートを開いて「今の値」へ）
      await openVerdict(p);
      const v0 = await verdictOf(p);
      expectEq(v0.badge, 'いい損失', '開いたとき');
      if (!v0.text.includes('資金が未設定のため、過剰リスクは判定していません'))
        throw new Error(`注記: ${v0.text}`);
      const near = p.locator('#edit-verdict-sheet .verdict__action button');
      expectEq((await near.textContent())?.trim(), '今の値で再計算', '注記のそばのボタン');
      expectEq(await overflowX(p), 0, '360px の横スクロール（選ぶ前）');
      await shootPair(p, '.verdict__action', 'edit-resnapshot-owner-before');
      await near.focus();
      await p.keyboard.press('Enter');
      await p.locator('#edit-compare-sheet[open]').waitFor({ state: 'visible', timeout: 5000 });
      // N-3: 押したボタンは消えるので、フォーカスは比較のシートの「今の値」へ
      await expectPollAsync(
        () =>
          p.evaluate(() => {
            const a = document.activeElement;
            return (
              a instanceof HTMLInputElement && a.name === 'edit-resnapshot' && a.value === 'current'
            );
          }),
        'フォーカスの行き先',
      );
      await expectPollAsync(
        async () => (await verdictOf(p)).badge === '悪い損失',
        '選んだ後のプレビュー',
      );
      const v1 = await verdictOf(p);
      if (v1.text.includes('資金が未設定') || !v1.text.includes('2.5%'))
        throw new Error(`選んだ後: ${v1.text}`);
      expectEq(
        await p.locator('.verdict .verdict__action').count(),
        0,
        '選んだ後の注記のそばのボタン',
      );
      expectEq(
        await p.locator('#edit-change').textContent(),
        '今の値で再計算 · 判定: いい損失 −1.0R → 悪い損失 −1.0R',
        '保存の帯',
      );
      if (
        !((await p.locator('#edit-resnapshot-status').textContent()) ?? '').includes(
          '戻すには「記録したとき」',
        )
      )
        throw new Error('戻し方の文');
      expectEq(await overflowX(p), 0, '360px の横スクロール（選んだ後）');
      await shootPair(p, '#edit-compare-sheet .resnap', 'edit-resnapshot-owner-after');
      await closeSheets(p);
      expectEq(
        ((await p.locator('#edit-compare').textContent()) ?? '').trim(),
        '今の値と比べる今の値で計算中',
        '選んだ後の比較の行',
      );
      await p.locator('#edit-submit').click();
      await waitReady(p, 'US30 · L');
      expectEq(path(p), '/trades/x-e3', '保存の後の URL');
      expectEq(fake.puts.length, 1, 'PUT の数');
      expectEq(fake.puts[0].query, '?snapshot=current', 'PUT のクエリ');
      expectEq(
        fake.trades.find((t) => t.id === 'x-e3').snapshot.capitalYen,
        200000,
        '保存した資金',
      );
      await p.locator('.verdict .badge').first().waitFor();
      const after = await verdictOf(p);
      expectEq(after.badge, '悪い損失', '保存の後');
      if (!after.text.includes('2.5%') || after.text.includes('資金が未設定'))
        throw new Error(`保存の後: ${after.text}`);
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '口座 2 つ・資金が空の取引: 行「今の値と比べる」→ 比較のシート（未設定 → 200,000円・— → 2.5%・A → B の 1 文）、判定のシートの [今の値で再計算] → Enter で比較のシートの「今の値」へ・B・帯「今の値で再計算 · 判定: A → B」→ 保存で ?snapshot=current・保存した資金 200,000 円・詳細 2.5%（360px 横スクロール 0）';
  });

  await check('T-E4', async () => {
    const { c, p, fake, errors } = await recordContext({ accounts: OWNER_ACCOUNTS() });
    try {
      // 記録したとき 1,000,000 円（0.5% = A）、今 200,000 円（2.5% = B）。勧めない（文で勧めない・ボタンも無い）
      fake.trades.push(resnapTrade('x-e4', 1700000000009, 1000000, 31));
      await p.setViewportSize({ width: 360, height: 780 });
      await p.goto(`${base}/trades/x-e4/edit`);
      await waitReady(p, '取引を編集');
      await p.locator('#edit-submit').waitFor();
      expectEq(await p.locator('main details, main section.resnap').count(), 0, '画面の中の枠');
      expectEq(await p.locator('.verdict .verdict__action').count(), 0, '注記のそばのボタン');
      await openCompare(p);
      const ftext = (await p.locator('#edit-compare-sheet .resnap').textContent()) ?? '';
      if (
        !ftext.includes('1,000,000円') ||
        !ftext.includes('「いい損失」から「悪い損失」に変わります')
      )
        throw new Error(`中身: ${ftext}`);
      await p.locator('input[name="edit-resnapshot"][value="current"]').check();
      expectEq((await verdictOf(p)).badge, '悪い損失', '今の値のプレビュー');
      expectEq(await overflowX(p), 0, '360px の横スクロール');
      await shootPair(p, '#edit-compare-sheet .resnap', 'edit-resnapshot-fold-open');
      await p.locator('input[name="edit-resnapshot"][value="recorded"]').check();
      expectEq((await verdictOf(p)).badge, 'いい損失', '戻した後');
      await closeSheets(p);
      await p.locator('#edit-submit').click();
      await waitReady(p, 'US30 · L');
      expectEq(fake.puts[0].query, '', '戻した後の PUT にクエリなし');
      expectEq(
        fake.trades.find((t) => t.id === 'x-e4').snapshot.capitalYen,
        1000000,
        '資金は記録したときのまま',
      );
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '資金が入っていた取引: 行「今の値と比べる」→ 比較のシート（A → B の 1 文）・注記のそばのボタンなし →「今の値」で B →「記録したとき」で戻して保存はクエリなし・資金はそのまま';
  });

  // #131 AC-2・AC-3: 詳細の「…」→ 操作のシート →「今の値と比べる」→ 比較のシート（見るだけ・2 択なし）→ ［編集で今の値にする］ で
  // 編集が「今の値」を選んだ状態で開く。詳細で比べている間は保存の要求 0（#31 の P4）。保存で ?snapshot=current
  await check('T-E5', async () => {
    const { c, p, fake, errors } = await recordContext({ accounts: OWNER_ACCOUNTS() });
    const out = [];
    try {
      fake.trades.push(resnapTrade('x-e5', 1700000000010, 1000000, 32));
      for (const [w, h] of [
        [390, 844],
        [1440, 900],
      ]) {
        await p.setViewportSize({ width: w, height: h });
        await p.goto(`${base}/trades/x-e5`);
        await waitDetail(p);
        await p.locator('#detail-more').click();
        const actions = p.locator('#detail-actions-sheet[open]');
        await actions.waitFor({ state: 'visible', timeout: 5000 });
        await settleSheet(p);
        expectEq(
          (await actions.locator('.rowlink .rowlink__text').allTextContents()).join(' / '),
          '今の値と比べる / 両建てに結ぶ / 削除',
          '操作のシートの行',
        );
        expectSheetInWindow(await sheetBox(p), `${w} 操作のシート`);
        await p.locator('#detail-action-compare').click();
        const compare = p.locator('#detail-compare-sheet[open]');
        await compare.waitFor({ state: 'visible', timeout: 5000 });
        await settleSheet(p);
        expectSheetInWindow(await sheetBox(p), `${w} 比較のシート`);
        expectEq(await compare.locator('input[type="radio"]').count(), 0, '詳細の比較の 2 択');
        const t = (await compare.textContent()) ?? '';
        if (!t.includes('1,000,000円') || !t.includes('200,000円'))
          throw new Error(`比較のシート: ${t}`);
        expectEq(fake.puts.length, 0, '詳細で比べている間の PUT');
        await compare.getByRole('link', { name: '編集で今の値にする' }).click();
        await waitReady(p, '取引を編集');
        expectEq(`${path(p)}${new URL(p.url()).search}`, '/trades/x-e5/edit?values=current', 'URL');
        await expectPollAsync(
          async () =>
            ((await p.locator('#edit-compare').textContent()) ?? '').includes('今の値で計算中'),
          '「今の値」を選んで開く',
        );
        expectEq((await verdictOf(p)).badge, '悪い損失', '今の値のプレビュー');
        expectEq(fake.puts.length, 0, '開いただけでは PUT しない');
        if (w === 1440) {
          await p.locator('#edit-submit').click();
          await waitDetail(p);
          expectEq(fake.puts.length, 1, 'PUT の数');
          expectEq(fake.puts[0].query, '?snapshot=current', 'PUT のクエリ');
        } else {
          await p.locator('.appbar--sheet button[aria-label="キャンセル"]').click();
          await waitDetail(p);
        }
        out.push(`${w}: 操作 → 比較 → 編集（今の値）`);
      }
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return `詳細の比較は見るだけ（2 択なし・PUT 0）、［編集で今の値にする］ で「今の値」を選んだ編集・保存で ?snapshot=current（${out.join(' / ')}）`;
  });

  // T-E6（#290・C85・例 7 の LC の形）: LC を空にしても ［保存］ は押せる形。押すと送らずに LC へフォーカスし、赤の 1 行と
  // aria-invalid。帯は「未入力: LC」。LC を戻すと赤が消えて保存できる
  await check('T-E6', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await p.setViewportSize({ width: 360, height: 780 });
      await p.goto(`${base}/trades/x-e1/edit`);
      await p.locator('#edit-submit').waitFor({ timeout: 15000 });
      await p.locator('#record-lc').fill('');
      expectEq(await p.locator('#edit-submit').isDisabled(), false, '［保存］ は押せる形');
      expectEq(await p.locator('.field__error').count(), 0, '押す前の赤の 1 行');
      expectEq(
        (await p.locator('#edit-verdict-line .record__status').textContent())?.trim(),
        '未入力: LC',
        '帯の文',
      );
      await p.locator('#edit-submit').click();
      await expectPollAsync(
        async () => (await p.evaluate(() => document.activeElement?.id)) === 'record-lc',
        '押した後のフォーカス（LC）',
      );
      expectEq(
        (await p.locator('#record-lc-error').textContent())?.trim(),
        '価格を入れるか「LC なし」を選んでください',
        'LC の下の 1 行',
      );
      expectEq(
        await p.locator('#record-lc').getAttribute('aria-invalid'),
        'true',
        'LC の aria-invalid',
      );
      expectEq(fake.puts.length, 0, '押した後の PUT');
      await p.locator('#record-lc').fill('99.5');
      await expectPollAsync(
        async () => (await p.locator('#record-lc-error').count()) === 0,
        'LC の赤が消える',
      );
      await p.locator('#edit-submit').click();
      await waitReady(p, 'US30 · L');
      expectEq(fake.puts.length, 1, '戻した後の PUT');
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '幅 360: LC を空にしても ［保存］ は押せる・帯「未入力: LC」、押すと PUT 0 で LC へフォーカス・赤の 1 行・aria-invalid、戻すと赤が消えて PUT 1';
  });

  // T-E7（#282・C83）: 「ほかの欄」の段が無い。要約は 4 行、損益・手数料は取引のシートの決済の時刻の後、LC の根拠は計画・
  // 決済の理由は実行のカード。取引のシートは段なし（Esc・戻るの 1 回で閉じて ［編集］ へ）。手数料の誤りは要約のチップと、
  // ［保存］ を押した後にシートの手数料へ。決済の理由を替えると PUT の本文に入る
  await check('T-E7', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await p.setViewportSize({ width: 360, height: 780 });
      await p.goto(`${base}/trades/x-e1/edit`);
      await p.locator('#edit-submit').waitFor({ timeout: 15000 });
      expectEq(await p.getByText('ほかの欄').count(), 0, '「ほかの欄」の文字');
      expectEq(await p.locator('#edit-more').count(), 0, '「ほかの欄」の行');
      const l3 = ((await p.locator('#edit-summary .rsum__l3').textContent()) ?? '').trim();
      const l4 = ((await p.locator('#edit-summary .rsum__l4').textContent()) ?? '').trim();
      if (!/決済$|^\d+\/\d+ \d\d:\d\d → /.test(l3)) throw new Error(`要約の 3 行目「${l3}」`);
      if (!/^損益 .+ · 手数料 /.test(l4)) throw new Error(`要約の 4 行目「${l4}」`);
      expectEq(
        await p.locator('.record__lc').getByText('LC の根拠').count(),
        1,
        '計画の LC の根拠',
      );
      expectEq(await p.locator('.record__taps #record-exit-reason').count(), 1, '実行の決済の理由');
      expectEq(await overflowX(p), 0, '360px の横スクロール');
      // 取引のシート: 損益・手数料は決済の時刻の後。前の段へ戻るボタンは無い
      await openEditFields(p);
      const sheet = p.locator('#edit-fields-sheet[open]');
      const order = await sheet.evaluate((d) =>
        [...d.querySelectorAll('input:not([type="radio"]), select')].map((e) => e.id),
      );
      expectEq(
        order.slice(-3).join(','),
        'record-exit-time,record-pnl,record-fee',
        'シートの末尾の欄',
      );
      expectEq(await sheet.locator('.info__up').count(), 0, '前の段へ戻るボタン');
      expectEq(await overflowX(p), 0, '360px の横スクロール（シート）');
      await p.keyboard.press('Escape');
      await p.locator('#edit-fields-sheet[open]').waitFor({ state: 'detached', timeout: 5000 });
      await expectPollAsync(
        async () => (await p.evaluate(() => document.activeElement?.id)) === 'edit-edit-fields',
        'Esc の後のフォーカス',
      );
      await openEditFields(p);
      await p.goBack();
      await p.locator('#edit-fields-sheet[open]').waitFor({ state: 'detached', timeout: 5000 });
      expectEq(path(p), '/trades/x-e1/edit', '戻る 1 回の後の URL（シートだけ閉じる）');
      // 手数料の誤り → 要約のチップ → 押すとシートの手数料
      await openEditFields(p);
      await p.locator('#record-fee').fill('abc');
      await closeSheets(p);
      const chip = p.locator('.rsum__chip', { hasText: '手数料' });
      expectEq(await chip.count(), 1, '誤りのチップ');
      await chip.click();
      await p.locator('#edit-fields-sheet[open]').waitFor({ state: 'visible', timeout: 5000 });
      await expectPollAsync(
        async () => (await p.evaluate(() => document.activeElement?.id)) === 'record-fee',
        'チップの後のフォーカス',
      );
      await closeSheets(p);
      // ［保存］ を押すと送らずに、シートを開いて手数料へ（C85）
      await p.locator('#edit-submit').click();
      await p.locator('#edit-fields-sheet[open]').waitFor({ state: 'visible', timeout: 5000 });
      await expectPollAsync(
        async () => (await p.evaluate(() => document.activeElement?.id)) === 'record-fee',
        '押した後のフォーカス（手数料）',
      );
      expectEq(fake.puts.length, 0, '押した後の PUT');
      await p.locator('#record-fee').fill('');
      await closeSheets(p);
      // 決済の理由は実行のカードで替える
      await p.locator('.record__taps #record-exit-reason').selectOption('tp');
      await p.locator('#edit-submit').click();
      await waitReady(p, 'US30 · L');
      expectEq(fake.puts.length, 1, 'PUT の数');
      expectEq(fake.puts[0].body?.exit?.reason, 'tp', 'PUT の決済の理由');
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '幅 360: 「ほかの欄」0・要約 4 行・計画に LC の根拠・実行に決済の理由・横スクロール 0。取引のシートの末尾は 決済の時刻 → 損益 → 手数料・戻るボタン 0、Esc で閉じて ［編集］ へ・戻る 1 回でシートだけ閉じる。手数料の誤りはチップ → シートの手数料、［保存］ で PUT 0・手数料へ。決済の理由 TP は PUT に入る';
  });

  // T-E8（#283・C83 の段階 E）: 詳細の部分の ［編集］（答えの札の後ろ = 計画と実行・チャート）→ 編集の画面がその部分のカードへスクロールし、
  // 見出しへフォーカス（見出しは上の帯の下に見える）→ 戻るで詳細。?part=action を直接開くと実行のカード。知らない ?part=・足を持たない取引の ?part=legs は先頭のまま。幅 360 で横 0・当たり 44px
  // T-E9（#301・C87）: 編集の画面のチャートのカードのエントリー時の枠で 2 枚 → 進み具合のシート（2 行。読んでいる間は保存しない）→
  // 閉じて一度にエントリー時・決済時へ（追加の印）→ 保存は PUT 1 回で 2 枚
  await check('T-E9', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      fake.chartTimeframes = ['4h', '1d'];
      fake.chartRead = { status: 200, kind: 'chart', holdMs: 1200 };
      await p.goto(`${base}/trades/x-e1/edit`);
      await waitReady(p, '取引を編集');
      await p.locator('#edit-submit').waitFor();
      const chart = Buffer.from(await makeChart(p, 'bytes'));
      await p.locator('#edit-mini-entry-file').setInputFiles(
        [1, 2].map((i) => ({
          name: `${CHART_MARKER}-${i}.png`,
          mimeType: 'image/png',
          buffer: chart,
        })),
      );
      const batch = p.locator('#edit-batch-sheet');
      await batch.waitFor({ state: 'visible', timeout: 5000 });
      expectEq(await batch.locator('.batch__row').count(), 2, '進み具合のシートの行');
      expectEq(
        await p.locator('#edit-mini-exit', { hasText: '日足' }).count(),
        0,
        '読んでいる間の決済時',
      );
      await batch.waitFor({ state: 'hidden', timeout: 10000 });
      // 変えた枠は 2 行目が変更の印（追加（未保存））。時間足は保存の本文で見る
      await p.locator('#edit-mini-entry', { hasText: '追加' }).waitFor({ timeout: 10000 });
      await p.locator('#edit-mini-exit', { hasText: '追加' }).waitFor();
      expectEq(fake.chartReads, 2, '時間足の読み取りの要求');
      await expectPollAsync(
        async () => (await p.evaluate(() => document.activeElement?.id)) === 'edit-mini-entry',
        '読み終えた後のフォーカス（押した枠）',
      );
      await p.locator('#edit-submit').click();
      await waitReady(p, 'US30 · L');
      expectEq(fake.puts.length, 1, 'PUT の数');
      // 2 本は同時に送るので、偽の API の答えがどちらの枠に入るかは届いた順で決まる
      const tfs = [fake.puts[0].body.entryChartTimeframe, fake.puts[0].body.exitChartTimeframe];
      expectEq(tfs.sort().join(','), '1d,4h', '保存した時間足');
      expectEq(
        Object.keys(fake.trades.find((t) => t.id === 'x-e1').charts ?? {})
          .sort()
          .join(','),
        'entry,exit',
        '保存したチャート',
      );
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return 'チャートのカードのエントリー時で 2 枚 → シート 2 行 → 閉じてエントリー時・決済時に追加の印 → 保存 PUT 1 回で 2 枚（4 時間足・日足）';
  });

  // T-E10（#343・C94）: 編集の画面のチャートの枠に 6,000 × 8,000（4,800 万画素）の画像を入れると、断られずに縮めて入る
  await check('T-E10', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await p.goto(`${base}/trades/x-e1/edit`);
      await waitReady(p, '取引を編集');
      await p.locator('#edit-submit').waitFor();
      const big = Buffer.from(await makeImage(p, { w: 6000, h: 8000, type: 'image/png' }, 'bytes'));
      await p
        .locator('#edit-mini-entry-file')
        .setInputFiles({ name: `${CHART_MARKER}-big.png`, mimeType: 'image/png', buffer: big });
      await p.locator('#edit-mini-entry', { hasText: '追加' }).waitFor({ timeout: 20000 });
      expectEq(
        await p.getByRole('alert').filter({ hasText: 'この画像は使えません' }).count(),
        0,
        '断りの文',
      );
      await expectPollAsync(async () => fake.chartReads === 1, '時間足の読み取りの要求');
      expectEq(errors.length, 0, 'ページのエラー');
      return `${big.length.toLocaleString('en-US')} B の 6000×8000 → 追加の印・断りの文 0・読み取り 1 件`;
    } finally {
      await c.close();
    }
  });

  await check('T-E8', async () => {
    const { c, p, errors } = await recordContext();
    try {
      await p.setViewportSize({ width: 360, height: 780 });
      await p.goto(`${base}/trades/x-e1`);
      await waitDetail(p);
      const parts = p.locator('main a[href*="/edit?part="]');
      const sizes = await parts.evaluateAll((as) =>
        as.map((a) => {
          const r = a.getBoundingClientRect();
          return { href: a.getAttribute('href'), w: Math.round(r.width), h: Math.round(r.height) };
        }),
      );
      expectEq(
        sizes.map((x) => x.href).join(','),
        '/trades/x-e1/edit?part=plan,/trades/x-e1/edit?part=charts',
        '詳細の部分の ［編集］',
      );
      // 当たりは 44px（見た目 36px の sm でも、::before の当たりではなく箱で測れる高さ）
      const hits = await parts.evaluateAll((as) =>
        as.map((a) => {
          const r = a.getBoundingClientRect();
          const b = getComputedStyle(a, '::before');
          const bh = b.content !== 'none' ? Number.parseFloat(b.height) || 0 : 0;
          return Math.max(Math.round(r.height), Math.round(bh));
        }),
      );
      if (hits.some((h) => h < 44)) throw new Error(`当たりの高さ ${hits.join(',')}`);
      expectEq(await overflowX(p), 0, '詳細の 360px の横スクロール');
      // x-e1 はスクショ 0 枚・依頼の段あり = チャートの並びは 1 行「スクショなし」で、操作は「＋ スクショ」（#417 R6）
      expectEq(
        await p.locator('main .dcharts__nonerow a[aria-label="スクショを追加"]').count(),
        1,
        'スクショなしの行の ［＋ スクショ］ の読み上げ',
      );
      // [名前, 部分, 見出しの id, 見出しの文字]。名前が null は URL を直接開く（実行は答えの札の ［編集］ の行き先の計画の次のカード）
      const want = [
        ['計画と実行を編集', 'plan', 'edit-plan-title', '計画（入る前に決めたこと）'],
        ['スクショを追加', 'charts', 'edit-mini-charts-title', 'チャートのスクショ'],
        [null, 'action', 'edit-action-title', '実行（決済までの行動）'],
      ];
      const seen = [];
      for (const [name, part, headingId, title] of want) {
        if (name) await p.getByRole('link', { name, exact: true }).click();
        else await p.goto(`${base}/trades/x-e1/edit?part=${part}`);
        await waitReady(p, '取引を編集');
        expectEq(
          path(p) + new URL(p.url()).search,
          `/trades/x-e1/edit?part=${part}`,
          `${part} の URL`,
        );
        await expectPollAsync(
          async () => (await p.evaluate(() => document.activeElement?.id)) === headingId,
          `${part} のフォーカス`,
        );
        const pos = await p.evaluate((hid) => {
          const h = document.getElementById(hid);
          const bar = document.querySelector('.appbar')?.getBoundingClientRect();
          const r = h?.getBoundingClientRect();
          return {
            text: h?.textContent?.trim() ?? '',
            top: Math.round(r?.top ?? -1),
            bottom: Math.round(r?.bottom ?? -1),
            bar: Math.round(bar?.bottom ?? 0),
            y: Math.round(window.scrollY),
          };
        }, headingId);
        expectEq(pos.text, title, `${part} の見出し`);
        if (pos.top < pos.bar || pos.bottom > 780)
          throw new Error(
            `${part}: 見出し ${pos.top}〜${pos.bottom}px が上の帯（${pos.bar}px）の下・窓の中に無い`,
          );
        seen.push(`${part} 見出し ${pos.top}px（帯 ${pos.bar}px・scrollY ${pos.y}）`);
        expectEq(await overflowX(p), 0, `${part} の 360px の横スクロール`);
        if (name) {
          await p.goBack();
          await waitDetail(p);
          expectEq(path(p), '/trades/x-e1', `${part} の戻るの後の URL`);
        }
      }
      // 例 8: 知らない値・足を持たない取引の legs は、?part= の無い開き方と同じ（先頭のまま・同じ所へフォーカス。部分の見出しへは
      // 移らない）。殻の最初の表示はフォーカスを動かさないので、?part= の無い開き方を基準にして比べる
      const opened = async (search) => {
        await p.goto(`${base}/trades/x-e1/edit${search}`);
        await waitReady(p, '取引を編集');
        await p.locator('#edit-submit').waitFor();
        await p.waitForTimeout(400);
        return p.evaluate(() => {
          const a = document.activeElement;
          return {
            y: Math.round(window.scrollY),
            focus: a
              ? `${a.tagName.toLowerCase()}#${a.id}${a.matches('main h1') ? ' (題)' : ''}`
              : '',
            part: a?.classList.contains('part__title') ?? false,
          };
        });
      };
      const plain = await opened('');
      for (const search of ['?part=foo', '?part=legs']) {
        const got = await opened(search);
        expectEq(got.y, 0, `${search} の位置`);
        expectEq(got.part, false, `${search} で部分の見出しへ移らない`);
        expectEq(got.focus, plain.focus, `${search} のフォーカス（?part= の無い開き方と同じ）`);
      }
      expectEq(await p.locator('#record-legs-title').count(), 0, '足を持たない取引の足の見出し');
      expectEq(errors.length, 0, 'ページのエラー');
      return `幅 360: 詳細の部分の ［編集］ 2 つ（当たり ${hits.join('/')}px・横 0）→ ${seen.join(' / ')} → 戻るで詳細。?part=foo・足を持たない取引の ?part=legs は先頭のまま・フォーカスは ?part= の無い開き方と同じ（${plain.focus || 'body'}）`;
    } finally {
      await c.close();
    }
  });

  // T-E12（#441・C131）: 当時のチャートの時間足の切り替えと時間の範囲（本物の 2 本指まで。中身は bars-frames.mjs）
  await check('T-E12', () =>
    barsFramesStep(kit, {
      prefix: 'edit',
      trade: ANSWERED_WITH_BARS,
      url: (id) => `/trades/${id}/edit?part=plan`,
      below: '#record-lc',
      pick: true,
    }),
  );

  // T-E13（#447・C135）: 当時のチャートの全画面（中身は bars-full.mjs）
  await check('T-E13', () =>
    barsFullStep(kit, {
      prefix: 'edit',
      trade: ANSWERED_WITH_BARS,
      url: (id) => `/trades/${id}/edit?part=plan`,
      pick: true,
    }),
  );

  // T-E14（#446・C136）: 全画面から開く「指標の設定」で Enter を押しても取引を保存しない（中身は bars-indicators.mjs）
  await check('T-E14', () =>
    barsTuneStep(kit, {
      prefix: 'edit',
      trade: ANSWERED_WITH_BARS,
      url: (id) => `/trades/${id}/edit?part=plan`,
    }),
  );

  // T-E11（#387・設計書 C113・AC-8 の自動の部分・KEEP-7）: 足のデータを付けた答えのある取引（tx-bars）の編集を「計画と実行を編集」
  // （?part=plan）で開く。計画の見出し → 当時の足（押せることの 1 行つき）→ LC の欄の順、足を押すと LC の欄にその安値、押す面に
  // フォーカスして Enter で選んでいる足の安値が入り保存しない（URL は編集のまま・PUT 0 件）、押す前・押した後・Enter の後で LC の欄の
  // 位置（当時の足の section の上端から）の差が 1px 以下（#415・C123 の AC-7 の補い）、物差しの計画の帯が 1 本で押した LC に付いてくる
  // （#415 R5）、窓の横スクロール 0、足の入口へ書かない。
  // 360×780・844×390・1440×900 × ダーク / ライト。足のある取引はこの手順の文脈だけに入れる。--shots は edit-bars
  await check('T-E11', async () => {
    const seen = [];
    const bars = PENDING_BARS_DOC.bars;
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
          trades: [...REVIEW_S1, ANSWERED_WITH_BARS],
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
        try {
          await p.goto(`${base}/trades/tx-bars/edit?part=plan`);
          await p.locator('#edit-submit').waitFor({ timeout: 15000 });
          await p.locator('#edit-bars-surface').waitFor({ timeout: 15000 });
          await settle(p);
          const order = await p.evaluate(() => {
            const sec = document.querySelector('section.record__lc');
            return sec
              ? [...sec.querySelectorAll('#edit-plan-title, #edit-bars, #record-lc')].map(
                  (e) => e.id,
                )
              : [];
          });
          expectEq(order.join(','), 'edit-plan-title,edit-bars,record-lc', `${tag} 並び`);
          expectEq(await p.locator('#edit-bars .bars__pickrow').count(), 1, `${tag} 押せる 1 行`);
          // 物差しの帯（#415 R5）: 判定が出ている = 計画の帯 1（tx-bars は勝ち = 越えた帯なし）
          expectEq(await p.locator('#edit-bars .bars__band--plan').count(), 1, `${tag} 計画の帯`);
          expectEq(
            await p.locator('#edit-bars .bars__band--over').count(),
            0,
            `${tag} 越えた帯なし`,
          );
          await look(`${tag} 開いた所`);
          if (opts.shots) {
            await p.screenshot({
              path: join(opts.shots, `${w}x${h}-${theme}-edit-bars.png`),
              fullPage: w < 1024 && w < h,
            });
          }
          // LC の欄の位置（当時の足の section の上端から。押しても動かない。#415）
          const lcTop = () =>
            p.evaluate(
              () =>
                document.getElementById('record-lc').getBoundingClientRect().top -
                document.getElementById('edit-bars').getBoundingClientRect().top,
            );
          const top0 = await lcTop();
          const sameTop = async (when) => {
            const d = Math.abs((await lcTop()) - top0);
            if (!(d <= 1)) throw new Error(`${tag} ${when}: LC の欄が ${d}px 動く`);
          };
          // 足を選んで Enter: エントリーの 5 本前の足 → LC の欄にその安値（長押し・クリックは下と answer）
          const k = PENDING_BARS_ENTRY_INDEX - 5;
          await p.locator('#edit-bars-surface').focus();
          for (let i = 0; i < 5; i++) await p.keyboard.press('ArrowLeft');
          await p.keyboard.press('Enter');
          await expectPollAsync(
            async () => (await p.locator('#record-lc').inputValue()) === String(bars[k].low),
            `${tag} 選んだ足の安値が LC の欄に`,
          );
          // 帯は今の LC の欄の値に付いてくる（判定のカードの物差しと同じ下書き）。この足の安値はインより上（L の LC の向きの誤り）=
          // 判定が出ない = 帯なし
          const entryPrice = ANSWERED_WITH_BARS.record.entries[0].price;
          if (!(bars[k].low >= entryPrice)) throw new Error(`${tag} 合成の足が前提と違う（${k}）`);
          await expectPollAsync(
            async () => (await p.locator('#edit-bars .bars__band').count()) === 0,
            `${tag} LC の向きの誤りの間は帯なし（LC ${bars[k].low} / イン ${entryPrice}）`,
          );
          await look(`${tag} 押した後`);
          await sameTop('押した後');
          // キー: ← で 1 本前 → Enter でその足の安値（フォームを送らない）
          await p.locator('#edit-bars-surface').focus();
          await p.keyboard.press('ArrowLeft');
          await p.keyboard.press('Enter');
          await expectPollAsync(
            async () => (await p.locator('#record-lc').inputValue()) === String(bars[k - 1].low),
            `${tag} Enter で選んだ足の安値`,
          );
          await settle(p);
          await sameTop('Enter の後');
          expectEq(new URL(p.url()).pathname, '/trades/tx-bars/edit', `${tag} Enter の後も編集`);
          // インより下の高さで十字線を離す → 計画の帯がその価格〜インに付いてくる（#415 R5・#492）
          const entryY = await p.evaluate(() => {
            const t = document.querySelector('#edit-bars .bars__tag--entry .bars__tagleader');
            const y = t
              ? t.getBoundingClientRect().top
              : (() => {
                  const r = document
                    .querySelector('#edit-bars .bars__tag--entry .bars__tagbg')
                    .getBoundingClientRect();
                  return r.top + r.height / 2;
                })();
            return y - document.getElementById('edit-bars-surface').getBoundingClientRect().top;
          });
          const below = await pickByCross(p, {
            surface: '#edit-bars-surface',
            x: 90,
            y: entryY + 9,
            touch: w < 1024,
          });
          if (!(below < entryPrice)) throw new Error(`${tag} インより下でない（${below}）`);
          await expectPollAsync(
            async () =>
              (await p.locator('#edit-bars .bars__band--plan').getAttribute('data-lo')) ===
              String(below),
            `${tag} 計画の帯が LC に付いてくる（LC ${below} / イン ${entryPrice}）`,
          );
          await sameTop('十字線を離した後');
          expectEq(fake.puts.length, 0, `${tag} 保存の要求`);
          expectEq(fake.barsGets.includes('tx-bars'), true, `${tag} 足を読んだ`);
          expectEq(fake.barsWrites.length, 0, `${tag} 足の入口へ書かない`);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。計画の見出し → 当時の足 → LC の欄・押した足の安値が LC の欄に・Enter で選んだ足の安値（保存しない・編集のまま）・押す前後で LC の欄が動かない・足の入口へ書かない`;
  });

  // E393（#393 PR-C・設計書 C116・AC-14・AC-15）: 答えのある日付だけの取引（t-day）の編集。上の帯「決済 11/05 · 編集中」（時・分なし）、
  // 取引の欄のシートの時刻は日付の文字と時・分の欄（type=time）。何も変えずに保存 = エントリーは day・決済は dateOnly: true と保存済みの
  // 時刻のまま。360×780・844×390・1440×900 × ダーク / ライトで横 0・当たり 0・はみ出し 0。--shots は edit-dayonly・edit-dayonly-fields
  await check('E393', async () => {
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
        const fake = await installFakeApi(c, { trades: [...REVIEW_S1, DAY_ONLY_ANSWERED] });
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
          await p.goto(`${base}/trades/t-day/edit`);
          await p.locator('#edit-submit').waitFor({ timeout: 15000 });
          const sub = ((await p.locator('.appbar__sub').first().textContent()) ?? '').trim();
          // 今年でない日付には年が付く
          const year = new Date().getFullYear() === 2026 ? '' : '2026/';
          expectEq(sub, `決済 ${year}11/05 · 編集中`, `${tag} 上の帯`);
          await look(`${tag} 開いた`);
          await shot('edit-dayonly');
          await openEditFields(p);
          const sheet = p.locator('#edit-fields-sheet');
          expectEq(
            await sheet.locator('#record-exit-time').getAttribute('type'),
            'time',
            `${tag} 決済の時刻の欄`,
          );
          expectEq(
            await sheet.locator('#record-entry-time').getAttribute('type'),
            'time',
            `${tag} エントリーの時刻の欄`,
          );
          const st = (await sheet.textContent()) ?? '';
          for (const want of ['2026/11/02', '2026/11/05'])
            if (!st.includes(want)) throw new Error(`${tag} 取引の欄の日付 ${want}`);
          await look(`${tag} 取引の欄`);
          await shot('edit-dayonly-fields');
          await closeSheets(p);
          await p.locator('#edit-submit').click();
          await expectPollAsync(async () => fake.puts.length === 1, `${tag} PUT`);
          const body = fake.puts[0].body;
          expectEq(body.entries[0].day, '2026-11-02', `${tag} エントリーの日付`);
          expectEq('time' in body.entries[0], false, `${tag} エントリーの時刻なし`);
          expectEq(body.exit.dateOnly, true, `${tag} 決済は日付だけ`);
          expectEq(body.exit.time, DAY_ONLY_EXIT_END, `${tag} 決済の時刻`);
          expectEq(errors.length, 0, `${tag} ページのエラー`);
        } finally {
          await c.close();
        }
      }
    return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。上の帯は日付だけ・取引の欄は日付と時・分の欄・何も変えずに保存 = day・dateOnly: true・保存済みの時刻`;
  });
}
