import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectPollAsync, opts, ROOT, setupContext, waitDetail, waitReady } from '../base.mjs';
import { jstTime, READ_DONE } from '../fixtures.mjs';
import {
  closeSheets,
  expectSheetInWindow,
  makeImage,
  openEditFields,
  openFields,
  openRecord,
  STATEMENT_SPEC,
  settleSheet,
  sheetBox,
  summaryCuts,
} from '../helpers.mjs';

/**
 * 画面の検査の単位「オプションのポジション」: 足の記録・詳細・編集 OPT117 と、明細のオプションの行 OPT118・OPT118N、
 * 2 枚目の明細から足を追加する OPT260、1 段目でオプションの明細を複数受け取る OPT288、編集の画面で明細から足を追加する OPT263、
 * 詳細の足の表の ［編集］ から編集の足のカードへ入る OPT283
 */
export const id = 'option';
export const title = 'オプションのポジション';

/** 手順（OPT117・OPT118・OPT118N・OPT260・OPT288・OPT263・OPT283） */
export async function flows(kit) {
  const { base, check, expectEq, recordContext } = kit;
  // OPT117（#117）: オプションのポジションの足。架空の銘柄（商品の形 = オプション）と、合成の fixture（option-legs.json の P1）の
  // 取引で、記録する画面の 2 段目の取引の欄のシートの段 leg（［＋ 足］）・詳細の足の表・編集の足のカードと足のシート（#281）を開き、シートが窓の中・
  // 横のスクロール 0 を見る。編集は何も変えずに保存し、PUT の本文に足が載る（#116 の 409 legsMissing を避ける）。
  // --shots なら 4 つ（記録の段 leg・詳細・編集の足のカード・編集の足のシート）だけ撮る（ダーク）
  await check('OPT117', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await setupContext(c, 'dark');
      const fx = JSON.parse(
        readFileSync(join(ROOT, 'tests/fixtures/records/option-legs.json'), 'utf8'),
      ).items.find((x) => x.name === 'P1');
      const inst = {
        id: 'inst-xyzopt',
        ...fx.instrument,
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      };
      delete inst.underlying;
      fake.instruments.push(inst);
      // 10 本（架空。P1 の 3 本を写して行使価格をずらす）
      const ten = Array.from({ length: 10 }, (_, i) => {
        const b = fx.record.legs[i % fx.record.legs.length];
        return { ...b, id: `l${i + 1}`, strike: b.strike + 100 * i };
      });
      fake.trades.push({
        id: 'x-opt10',
        schemaVersion: 2,
        createdAt: 1700000000021,
        updatedAt: 1700000000021,
        record: { ...fx.record, instrumentId: inst.id, legs: ten },
        snapshot: fx.snapshot,
      });
      fake.trades.push({
        id: 'x-opt1',
        schemaVersion: 2,
        createdAt: 1700000000020,
        updatedAt: 1700000000020,
        record: { ...fx.record, instrumentId: inst.id },
        snapshot: fx.snapshot,
      });
      const shot = async (slug) => {
        if (!opts.shots) return;
        await p.mouse.move(0, 0);
        await p.screenshot({ path: join(opts.shots, `390x844-dark-${slug}.png`) });
      };
      // 記録する・編集の取引の欄のシート（OPEN_SHEET は record-*-sheet を除くので、id で見る）
      const titleOf = async (id) =>
        ((await p.locator(`#${id}[open] .sheet__title`).textContent()) ?? '').trim();
      const hscroll = () =>
        p.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
      // 記録する画面: ［明細なしで手入力］ → 銘柄をオプションに → 足の一覧 → ［＋ 足］ で段 leg
      await openRecord(p, base);
      await openFields(p);
      await p.locator('#record-instrument').fill(inst.name);
      await p.locator('#record-legs-add').waitFor({ state: 'visible', timeout: 5000 });
      expectEq(
        await p.locator('#record-fields-sheet[open] #record-quantity').count(),
        0,
        '数量の欄',
      );
      await p.locator('#record-legs-add').click();
      await expectPollAsync(
        async () => (await titleOf('record-fields-sheet')) === '足 1',
        '段 leg の題',
      );
      await settleSheet(p);
      expectSheetInWindow(await sheetBox(p, '#record-fields-sheet[open]'), '記録の段 leg');
      expectEq(await hscroll(), 0, '記録の横のスクロール');
      // 1 本の欄は幅 390 でも 2 列で、決済と ［満期で消滅］ まで 1 画面に入る（デザインレビュー N1）
      const below = await p.evaluate(() =>
        ['leg-0-expired', 'leg-0-exit']
          .map((id) => document.getElementById(id)?.getBoundingClientRect())
          .filter((r) => !r || r.bottom > window.innerHeight)
          .map((r) => (r ? Math.round(r.bottom) : 'なし')),
      );
      expectEq(below.length, 0, `決済・満期で消滅が窓の下（${below.join(' / ')}）`);
      await shot('opt-record-leg');
      const toMain = async () => {
        await p.keyboard.press('Escape');
        await expectPollAsync(
          async () => (await titleOf('record-fields-sheet')) === '取引',
          '段 1 へ戻る',
        );
      };
      await toMain();
      // 10 本まで足す（AC-13: 10 本でも横にスクロールしない。11 本目は押せない）
      for (let i = 1; i < 10; i++) {
        await p.locator('#record-legs-add').click();
        await expectPollAsync(
          async () => (await titleOf('record-fields-sheet')) === `足 ${i + 1}`,
          `足 ${i + 1} の段`,
        );
        await toMain();
      }
      expectEq(await p.locator('#record-legs .legs__item').count(), 10, '足の行');
      expectEq(await p.locator('#record-legs-add').isDisabled(), true, '11 本目の ［＋ 足］');
      expectEq(await hscroll(), 0, '10 本の横のスクロール');
      // 消して ［元に戻す］（P4。デザインレビュー B1）
      await p.locator('#record-legs-9').click();
      await expectPollAsync(
        async () => (await titleOf('record-fields-sheet')) === '足 10',
        '足 10 の段',
      );
      await p.locator('#leg-9-remove').click();
      await expectPollAsync(
        async () => (await titleOf('record-fields-sheet')) === '取引',
        '消した後は段 1',
      );
      await p.locator('#record-legs-undo').waitFor({ state: 'visible', timeout: 5000 });
      expectEq(await p.locator('#record-legs .legs__item').count(), 9, '消した後の行');
      await p.locator('#record-legs-undo').scrollIntoViewIfNeeded();
      await settleSheet(p);
      await shot('opt-record-undo');
      await p.locator('#record-legs-undo').click();
      expectEq(await p.locator('#record-legs .legs__item').count(), 10, '戻した後の行');
      // 再レビュー B2: 消してから ［＋ 足］ で 10 本に戻すと、［元に戻す］ は押せず理由を出す（11 本目を作らない）
      await p.locator('#record-legs-9').click();
      await expectPollAsync(
        async () => (await titleOf('record-fields-sheet')) === '足 10',
        '足 10 の段（2 回目）',
      );
      await p.locator('#leg-9-remove').click();
      await p.locator('#record-legs-undo').waitFor({ state: 'visible', timeout: 5000 });
      await p.locator('#record-legs-add').click();
      await toMain();
      expectEq(await p.locator('#record-legs .legs__item').count(), 10, '足し直した後の行');
      expectEq(await p.locator('#record-legs-undo').isDisabled(), true, '10 本の ［元に戻す］');
      await p.locator('#record-legs-undo').scrollIntoViewIfNeeded();
      await settleSheet(p);
      await shot('opt-record-undo-full');
      await closeSheets(p);
      // 10 本の取引の詳細: 幅 390 はカード、1440 は取引のタブの分割の右（列 720px 未満。#135）でもカード（表は列の幅 720 以上の
      // コンテナクエリ）。どちらも横 0
      await p.goto(`${base}/trades/x-opt10`);
      await waitDetail(p);
      await p.locator('.legtable').waitFor({ state: 'visible', timeout: 10000 });
      expectEq(await p.locator('.legtable__card').count(), 10, '10 本のカード');
      expectEq(await hscroll(), 0, '10 本の詳細の横（390）');
      await p.setViewportSize({ width: 1440, height: 900 });
      await p.locator('.split__detail .legtable').waitFor({ state: 'visible', timeout: 10000 });
      await expectPollAsync(
        async () => (await p.locator('.split__detail .legtable__card').count()) === 10,
        '1440 は分割の右でカード',
      );
      expectEq(await hscroll(), 0, '10 本の詳細の横（1440）');
      await p.locator('.legtable').scrollIntoViewIfNeeded();
      if (opts.shots) {
        await p.mouse.move(0, 0);
        await p.screenshot({ path: join(opts.shots, '1440x900-dark-opt-detail-10.png') });
      }
      await p.setViewportSize({ width: 390, height: 844 });
      // 詳細: 判定のカードの下に足の表
      await p.goto(`${base}/trades/x-opt1`);
      await waitDetail(p);
      await p.locator('.legtable').waitFor({ state: 'visible', timeout: 10000 });
      expectEq(await hscroll(), 0, '詳細の横のスクロール');
      await p.locator('.legtable').scrollIntoViewIfNeeded();
      await shot('opt-detail');
      // 編集（#281・C83）: 足は画面の足のカード（シートの外）。見出しは ポジション → 足 → 計画 → 実行 → チャート。足の行 → 並列の
      // シート「足 N」（前の段へ戻るボタンなし）→ ✕・Esc・戻るのどれでも 1 回で閉じ、フォーカスは足の行へ。［＋ 足］ → 足した足の
      // シート → 閉じたら足した行へ。消すとシートが閉じて ［元に戻す］ へ。何も変えない形に戻して保存 → PUT に足
      await p.goto(`${base}/trades/x-opt1/edit`);
      await waitReady(p, '取引を編集');
      await p.locator('#edit-submit').waitFor();
      const nLegs = fx.record.legs.length;
      await p.locator('#record-legs .legs__item').first().waitFor({ timeout: 10000 });
      expectEq(await p.locator('dialog.sheet[open]').count(), 0, '開いたときのシート');
      expectEq(await p.locator('#record-legs .legs__item').count(), nLegs, '画面の足の行');
      expectEq(await p.locator('dialog #record-legs').count(), 0, '足の一覧はシートの外');
      const parts = (await p.locator('.record--edit .part__title').allTextContents()).map((x) =>
        x.trim(),
      );
      expectEq(
        parts.join(' → '),
        'ポジション → 足 → 計画（入る前に決めたこと） → 実行（決済までの行動） → チャートのスクショ',
        '部分の見出しの並び',
      );
      expectEq(await hscroll(), 0, '編集の足のカードの横のスクロール');
      await p.locator('#record-legs').scrollIntoViewIfNeeded();
      await shot('opt-edit-legs');
      const activeId = () => p.evaluate(() => document.activeElement?.id ?? '');
      const legSheetOpen = () => p.locator('#edit-leg-sheet[open]').count();
      const openLegRow = async (i) => {
        await p.locator(`#record-legs-${i}`).click();
        await expectPollAsync(
          async () => (await titleOf('edit-leg-sheet')) === `足 ${i + 1}`,
          `足 ${i + 1} のシートの題`,
        );
        await settleSheet(p);
      };
      const closedTo = async (want, what) => {
        await expectPollAsync(async () => (await legSheetOpen()) === 0, `${what}で閉じる`);
        await settleSheet(p);
        expectEq(await p.locator('dialog.sheet[open]').count(), 0, `${what}の後のシート`);
        await expectPollAsync(async () => (await activeId()) === want, `${what}の後のフォーカス`);
      };
      await openLegRow(1);
      expectEq(
        await p.locator('#edit-leg-sheet[open] .info__up').count(),
        0,
        '足のシートに前の段へ戻るボタンなし',
      );
      expectSheetInWindow(await sheetBox(p, '#edit-leg-sheet[open]'), '編集の足のシート');
      expectEq(await hscroll(), 0, '編集の横のスクロール');
      await shot('opt-edit-leg');
      await p.locator('#edit-leg-sheet[open] .sheet__close').click();
      await closedTo('record-legs-1', '✕');
      await openLegRow(1);
      await p.keyboard.press('Escape');
      await closedTo('record-legs-1', 'Esc');
      await openLegRow(1);
      await p.goBack();
      await closedTo('record-legs-1', '戻る');
      expectEq(new URL(p.url()).pathname, '/trades/x-opt1/edit', '戻るの後も編集の画面');
      // ［＋ 足］ → 足 N+1 のシート → ✕ で足した行へ
      await p.locator('#record-legs-add').click();
      await expectPollAsync(
        async () => (await titleOf('edit-leg-sheet')) === `足 ${nLegs + 1}`,
        '［＋ 足］ で開いたシートの題',
      );
      await settleSheet(p);
      await p.locator('#edit-leg-sheet[open] .sheet__close').click();
      await closedTo(`record-legs-${nLegs}`, '［＋ 足］ の後の ✕');
      expectEq(await p.locator('#record-legs .legs__item').count(), nLegs + 1, '足した後の行');
      // 足した足を消す → シートが閉じて ［元に戻す］ へ（足は元の本数）
      await openLegRow(nLegs);
      await p.locator(`#leg-${nLegs}-remove`).click();
      await closedTo('record-legs-undo', '削除');
      expectEq(await p.locator('#record-legs .legs__item').count(), nLegs, '消した後の行');
      expectEq(
        ((await p.locator('#record-legs .legs__removed').first().textContent()) ?? '').includes(
          `足 ${nLegs + 1} を削除しました`,
        ),
        true,
        '消した知らせは足のカードの中',
      );
      // 押した後（#290・C85）: 足 2 の行使価格を空にして ［保存］ → 送らず、シートを開かずに画面の足 2 の行へ（赤の 1 行が指す先）
      await openLegRow(1);
      const strike = p.locator('#leg-1-strike');
      const strikeWas = await strike.inputValue();
      await strike.fill('');
      await p.locator('#edit-leg-sheet[open] .sheet__close').click();
      await closedTo('record-legs-1', '行使価格を空にした後の ✕');
      await p.locator('#edit-submit').click();
      await p.waitForTimeout(300);
      expectEq(fake.puts.length, 0, '足りない足で押した後の PUT');
      expectEq(await p.locator('dialog.sheet[open]').count(), 0, '足りない足で押した後のシート');
      expectEq(await activeId(), 'record-legs-1', '足りない足で押した後のフォーカス');
      expectEq(
        await p.locator('#record-legs-1').getAttribute('aria-invalid'),
        'true',
        '足 2 の行の aria-invalid',
      );
      await openLegRow(1);
      await strike.fill(strikeWas);
      await p.locator('#edit-leg-sheet[open] .sheet__close').click();
      await closedTo('record-legs-1', '行使価格を戻した後の ✕');
      await p.locator('#edit-submit').click();
      await expectPollAsync(async () => fake.puts.length === 1, 'PUT が届く');
      const legs = fake.puts[0].body?.legs;
      expectEq(Array.isArray(legs) ? legs.length : -1, fx.record.legs.length, 'PUT の足の数');
      // 例 9（#281 AC-7）: 足をすべて消して ［保存］ → 送らず、足のカードは出たまま、シートを開かずに ［＋ 足］ へ
      await waitDetail(p);
      await p.goto(`${base}/trades/x-opt1/edit`);
      await waitReady(p, '取引を編集');
      await p.locator('#edit-submit').waitFor();
      await p.locator('#record-legs .legs__item').first().waitFor({ timeout: 10000 });
      for (let i = nLegs - 1; i >= 0; i--) {
        await openLegRow(i);
        await p.locator(`#leg-${i}-remove`).click();
        await closedTo('record-legs-undo', `足 ${i + 1} の削除`);
      }
      expectEq(await p.locator('#record-legs .legs__item').count(), 0, 'すべて消した後の行');
      await p.locator('#edit-submit').click();
      await p.waitForTimeout(300);
      expectEq(fake.puts.length, 1, '足 0 本で押した後の PUT');
      expectEq(await p.locator('dialog.sheet[open]').count(), 0, '足 0 本で押した後のシート');
      expectEq(await activeId(), 'record-legs-add', '足 0 本で押した後のフォーカス');
      expectEq(
        await p.locator('#record-legs-add').getAttribute('aria-invalid'),
        'true',
        '［＋ 足］ の aria-invalid',
      );
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '記録の段 leg（2 列で決済・満期で消滅まで窓の中）・10 本で横 0 と 11 本目は押せない・消して ［元に戻す］、詳細の足の表（390 カード / 1440 表・10 本で横 0）・編集は足のカード（見出しの並び・シートの外に足の行）→ 足のシート（窓の中・横 0）を ✕ / Esc / 戻るで閉じて足の行へ、［＋ 足］ → 足した行へ、消して ［元に戻す］ へ、保存の PUT に足 3 本';
  });

  // OPT118（#118）: 明細のオプションの行 → ポジションの下書き。偽の読み取りが架空のオプションの行 3 本（同じ日の 2 本 = 1 件、
  // 別の日の 1 本 = 次の件。1 本目は年を補った限月）を返し、2 段目の要約・取引の欄のシートの足の一覧（印「読み取り ·
  // 年を補った」・「明細の次のポジション ［このポジションに入れる］」）を見る。［別のポジションにする］ → ［このポジションに入れる］
  // で 1 件に戻る。シートが窓の中・横 0。--shots なら 2 つ（2 段目・取引の欄のシート。ダーク）だけ撮る
  await check('OPT118', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await setupContext(c, 'dark');
      fake.instruments.push({
        id: 'inst-xyzop',
        name: '架空指数XYZOP',
        underlyingKind: 'index',
        productForm: 'option',
        priceCurrency: 'JPY',
        multiplier: 1000,
        quantityStep: 1,
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      });
      const opt = (o) => ({
        symbol: `架空指数XYZOP ${o.pc === 'put' ? 'P' : 'C'} ${o.strike}`,
        side: o.side === 'sell' ? 'S' : 'L',
        entryPrice: o.entry,
        exitPrice: o.exit,
        quantity: o.qty,
        pnl: o.pnl,
        pnlCurrency: 'JPY',
        entryTime: o.opened,
        exitTime: o.closed,
        timeZoneNeedsCheck: false,
        fees: [o.fee],
        feesTotal: o.fee,
        exitOrderType: o.order ?? 'unknown',
        option: {
          underlying: '架空指数XYZOP',
          expiry: '2027-01',
          expiryYearInferred: o.inferred ?? false,
          putCall: o.pc,
          strike: o.strike,
          side: o.side,
          position: o.position,
        },
      });
      fake.read = {
        status: 200,
        holdMs: 0,
        rows: [
          opt({
            pc: 'put',
            strike: 36000,
            side: 'sell',
            qty: 2,
            entry: 240,
            exit: 110,
            pnl: 259000,
            fee: 1000,
            opened: jstTime(2026, 12, 8, 9, 40),
            closed: jstTime(2026, 12, 22, 13, 15),
            position: 0,
            inferred: true,
          }),
          opt({
            pc: 'put',
            strike: 35500,
            side: 'buy',
            qty: 2,
            entry: 150,
            exit: 70,
            pnl: -161000,
            fee: 1000,
            opened: jstTime(2026, 12, 8, 9, 41),
            closed: jstTime(2026, 12, 22, 13, 16),
            position: 0,
            order: 'stop',
          }),
          opt({
            pc: 'call',
            strike: 41000,
            side: 'buy',
            qty: 1,
            entry: 60,
            exit: 35,
            pnl: -25300,
            fee: 300,
            opened: jstTime(2026, 12, 9, 10, 20),
            closed: jstTime(2026, 12, 18, 14, 5),
            position: 1,
          }),
        ],
      };
      const shot = async (slug) => {
        if (!opts.shots) return;
        await p.mouse.move(0, 0);
        await p.screenshot({ path: join(opts.shots, `390x844-dark-${slug}.png`) });
      };
      const hscroll = () =>
        p.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
      await openRecord(p, base);
      await makeImage(p, STATEMENT_SPEC, 'paste');
      await p.locator('#record-lc').waitFor({ state: 'visible', timeout: 15000 });
      await p.locator(READ_DONE).first().waitFor({ timeout: 10000 });
      // 2 段目: 上の帯に「1 / 2 件目」（取引とポジションを合わせて数える）、要約に「足 2」
      await p.getByText('1 / 2 件目').first().waitFor({ timeout: 5000 });
      expectEq(
        ((await p.locator('#record-summary').textContent()) ?? '').includes('足 2'),
        true,
        '要約の足',
      );
      expectEq(await hscroll(), 0, '2 段目の横のスクロール');
      // 年を補った限月の札（注意の色）が要約に出る。要約の名前・「L · 足 2」は切れない（デザインレビュー 1・5・#164）
      await p.locator('#record-summary .field__mark--warn').waitFor({ timeout: 5000 });
      expectEq((await summaryCuts(p)).join('、'), '', '要約の切れた文字');
      await shot('opt118-review');
      // 取引の欄のシート: 足 2 本の印・次のポジションの行
      await openFields(p);
      await p.locator('#record-legs-merge').scrollIntoViewIfNeeded();
      await settleSheet(p);
      const metas = await p.locator('#record-legs .rowlink__meta').allTextContents();
      expectEq(metas.join(' | '), '読み取り | 読み取り', '足の印');
      expectEq(await p.locator('#record-legs .field__mark--warn').count(), 1, '年の札');
      const nextText = (await p.locator('#record-legs .legs__next').textContent()) ?? '';
      expectEq(
        nextText.includes('エントリー 12/9') && nextText.includes('買い 1 · C 41,000 · 2027-01'),
        true,
        `次のポジションの見出し（${nextText}）`,
      );
      expectSheetInWindow(await sheetBox(p, '#record-fields-sheet[open]'), '取引の欄のシート');
      expectEq(await hscroll(), 0, 'シートの横のスクロール');
      await shot('opt118-legs');
      // ［別のポジションにする］（足 2 の段）→ 1 本に。［このポジションに入れる］ で 2 本に戻る（7.6）
      await p.locator('#record-legs-1').click();
      await p.locator('#leg-1-split').waitFor({ state: 'visible', timeout: 5000 });
      await settleSheet(p);
      expectSheetInWindow(await sheetBox(p, '#record-fields-sheet[open]'), '足 1 本の段');
      expectEq(await hscroll(), 0, '足の段の横のスクロール');
      await shot('opt118-leg');
      await p.locator('#leg-1-split').click();
      await expectPollAsync(
        async () => (await p.locator('#record-legs .legs__item').count()) === 1,
        '分けた後の足',
      );
      await p.getByText('1 / 3 件目').first().waitFor({ timeout: 5000 });
      await expectPollAsync(
        async () =>
          (await p.evaluate(() => document.activeElement?.id ?? '')) === 'record-legs-merge',
        '分けた後のフォーカス',
      );
      await p.locator('.legs__notice').waitFor({ timeout: 5000 });
      await p.locator('#record-legs-merge').click();
      await expectPollAsync(
        async () => (await p.locator('#record-legs .legs__item').count()) === 2,
        '入れた後の足',
      );
      // 2 件目（別の日のポジション 1 本）: 1 件目をスキップして移る
      await p.getByRole('button', { name: 'このポジションをスキップ' }).click();
      await p.getByText('2 / 2 件目').first().waitFor({ timeout: 5000 });
      await closeSheets(p);
      expectEq(
        ((await p.locator('#record-summary').textContent()) ?? '').includes('足 1'),
        true,
        '2 件目の要約',
      );
      expectEq(await hscroll(), 0, '2 件目の横のスクロール');
      await shot('opt118-second');
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '明細のオプションの行 3 本 → 2 件（ポジション 2 本 + 1 本）・「1 / 2 件目」・要約「足 2」（切れない）と年の札・次のポジションの見出し（エントリーの日・足の 1 行）、足の段、［別のポジションにする］ → 3 件・知らせ → ［このポジションに入れる］ で 2 本に戻る、2 件目、シートが窓の中・横 0';
  });

  // OPT118N（#118 の見直し）: オプションの銘柄が一覧に無い明細のポジション。2 段目の要約に「未入力 乗数」、押すと取引の欄の
  // シートの乗数の欄へ（placeholder の例・価格の通貨の 1 行は全幅）。--shots なら 1 枚（シートの乗数の欄。ダーク）
  await check('OPT118N', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await setupContext(c, 'dark');
      const leg = (o) => ({
        symbol: `架空225 ${o.pc === 'put' ? 'P' : 'C'} ${o.strike}`,
        side: o.side === 'sell' ? 'S' : 'L',
        entryPrice: o.entry,
        exitPrice: o.exit,
        quantity: 1,
        pnl: o.pnl,
        pnlCurrency: 'JPY',
        entryTime: jstTime(2026, 12, 8, 9, 40),
        exitTime: jstTime(2026, 12, 22, 13, 15),
        timeZoneNeedsCheck: false,
        fees: [500],
        feesTotal: 500,
        exitOrderType: 'unknown',
        option: {
          underlying: '架空225',
          expiry: '2027-01',
          expiryYearInferred: false,
          putCall: o.pc,
          strike: o.strike,
          side: o.side,
          position: 0,
        },
      });
      fake.read = {
        status: 200,
        holdMs: 0,
        rows: [
          leg({ pc: 'put', strike: 36000, side: 'sell', entry: 240, exit: 110, pnl: 129500 }),
          leg({ pc: 'put', strike: 35500, side: 'buy', entry: 150, exit: 70, pnl: -80500 }),
        ],
      };
      await openRecord(p, base);
      await makeImage(p, STATEMENT_SPEC, 'paste');
      await p.locator('#record-lc').waitFor({ state: 'visible', timeout: 15000 });
      const chip = p.locator('.rsum__named button', { hasText: '乗数' });
      await chip.waitFor({ state: 'visible', timeout: 5000 });
      expectEq(((await chip.textContent()) ?? '').includes('未入力'), true, '「未入力 乗数」');
      await chip.click();
      await p.locator('#record-fields-sheet[open]').waitFor({ state: 'visible', timeout: 5000 });
      await settleSheet(p);
      await expectPollAsync(
        async () =>
          (await p.evaluate(() => document.activeElement?.id ?? '')) === 'record-new-multiplier',
        '乗数の欄へフォーカス',
      );
      expectEq(
        await p.locator('#record-new-multiplier').getAttribute('placeholder'),
        '例: 1000',
        '乗数の例',
      );
      const hint = (await p.locator('#record-new-multiplier-what').textContent()) ?? '';
      expectEq(hint.includes('価格の通貨 JPY'), true, `価格の通貨の 1 行（${hint}）`);
      const wide = await p.evaluate(() => {
        const h = document.getElementById('record-new-multiplier-what')?.getBoundingClientRect();
        const b = document
          .querySelector('#record-fields-sheet[open] .record__sheetbody')
          ?.getBoundingClientRect();
        return h && b ? h.width / b.width : 0;
      });
      expectEq(wide > 0.8, true, `案内の 1 行が全幅（${wide.toFixed(2)}）`);
      expectSheetInWindow(await sheetBox(p, '#record-fields-sheet[open]'), '取引の欄のシート');
      expectEq(
        await p.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
        0,
        '横のスクロール',
      );
      if (opts.shots) {
        await p.mouse.move(0, 0);
        await p.screenshot({ path: join(opts.shots, '390x844-dark-opt118-new-instrument.png') });
      }
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return 'オプションの銘柄が無い明細のポジション: 要約の「未入力 乗数」→ 乗数の欄へフォーカス・例「1000」・「価格の通貨 JPY」の 1 行が全幅、シートが窓の中・横 0';
  });

  // OPT260（#260・C73）: 2 枚目の明細から足を追加する。幅 360 で、1 枚目の明細（架空のオプションの行 2 本）→ 取引の欄のシートの
  // 足の一覧 → ［明細から追加］ → 2 枚目（1 本）を見る。状態: 押せる・読み取り中（押せない・［キャンセル］・［記録する］ は押しても保存しない。#290）・
  // 追加した後の知らせと ［元に戻す］・同じ明細をもう一度（追加しない知らせ）・10 本を超える（追加しない理由）。どれも横 0・
  // シートが窓の中。--shots なら 3 枚（読み取り中・追加した後・10 本を超えた。ダーク）
  await check('OPT260', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await setupContext(c, 'dark');
      await p.setViewportSize({ width: 360, height: 780 });
      fake.instruments.push({
        id: 'inst-xyzop',
        name: '架空指数XYZOP',
        underlyingKind: 'index',
        productForm: 'option',
        priceCurrency: 'JPY',
        multiplier: 1000,
        quantityStep: 1,
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      });
      const opt = (o) => ({
        symbol: `架空指数XYZOP ${o.pc === 'put' ? 'P' : 'C'} ${o.strike}`,
        side: o.side === 'sell' ? 'S' : 'L',
        entryPrice: o.entry,
        exitPrice: o.exit,
        quantity: 1,
        pnl: o.pnl,
        pnlCurrency: 'JPY',
        entryTime: o.opened,
        exitTime: o.closed,
        timeZoneNeedsCheck: false,
        fees: [500],
        feesTotal: 500,
        exitOrderType: o.order ?? 'unknown',
        option: {
          underlying: '架空指数XYZOP',
          expiry: '2027-01',
          expiryYearInferred: false,
          putCall: o.pc,
          strike: o.strike,
          side: o.side,
          position: 0,
        },
      });
      const first = [
        opt({
          pc: 'put',
          strike: 36000,
          side: 'sell',
          entry: 300,
          exit: 120,
          pnl: 179500,
          opened: jstTime(2026, 12, 1, 9, 0),
          closed: jstTime(2026, 12, 9, 10, 0),
          order: 'stop',
        }),
        opt({
          pc: 'put',
          strike: 35000,
          side: 'buy',
          entry: 150,
          exit: 60,
          pnl: -90500,
          opened: jstTime(2026, 12, 1, 9, 1),
          closed: jstTime(2026, 12, 9, 10, 0),
          order: 'stop',
        }),
      ];
      const second = [
        opt({
          pc: 'call',
          strike: 40000,
          side: 'sell',
          entry: 200,
          exit: 260,
          pnl: -60500,
          opened: jstTime(2026, 12, 2, 9, 30),
          closed: jstTime(2026, 12, 10, 14, 0),
          order: 'market',
        }),
      ];
      fake.read = { status: 200, holdMs: 0, rows: first };
      const shot = async (slug) => {
        if (!opts.shots) return;
        await p.mouse.move(0, 0);
        await p.screenshot({ path: join(opts.shots, `360x780-dark-${slug}.png`) });
      };
      const hscroll = () =>
        p.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
      const items = () => p.locator('#record-legs .legs__item').count();
      const from = p.locator('#record-legs-from');
      const status = p.locator('#record-legs .legs__fromstatus');
      const bytes = Buffer.from(await makeImage(p, STATEMENT_SPEC, 'bytes'));
      const pick = () =>
        p
          .locator('#record-legs-from-file')
          .setInputFiles({ name: 'statement-2.png', mimeType: 'image/png', buffer: bytes });
      await openRecord(p, base);
      await makeImage(p, STATEMENT_SPEC, 'paste');
      await p.locator('#record-lc').waitFor({ state: 'visible', timeout: 15000 });
      await p.locator(READ_DONE).first().waitFor({ timeout: 10000 });
      await openFields(p);
      await from.scrollIntoViewIfNeeded();
      // 押せる・［＋ 足］ と同じ行か折り返し（横 0）
      expectEq(await from.isDisabled(), false, '［明細から追加］ が押せる');
      const sameRow = await p.evaluate(() => {
        const a = document.getElementById('record-legs-add')?.getBoundingClientRect();
        const b = document.getElementById('record-legs-from')?.getBoundingClientRect();
        return a && b ? Math.abs(a.top - b.top) < 4 || b.top >= a.bottom : false;
      });
      expectEq(sameRow, true, '［＋ 足］ と同じ行か折り返し');
      expectEq(await hscroll(), 0, '押せる状態の横のスクロール');
      // 読み取り中
      fake.read = { status: 200, holdMs: 1500, rows: second };
      const sent = fake.reads.length;
      await pick();
      await status.getByText('明細の足を読み取っています…').waitFor({ timeout: 5000 });
      expectEq(await from.isDisabled(), true, '読み取り中は押せない');
      await p.locator('#record-legs-from-cancel').waitFor({ state: 'visible', timeout: 5000 });
      await settleSheet(p);
      expectSheetInWindow(await sheetBox(p, '#record-fields-sheet[open]'), '読み取り中のシート');
      expectEq(await hscroll(), 0, '読み取り中の横のスクロール');
      await shot('opt260-reading');
      await closeSheets(p);
      // 読み取り中も ［記録する］ は押せる形のまま。押しても保存せず、欄へも移さない（#290・C85 の R6）
      expectEq(await p.locator('#record-submit').isDisabled(), false, '読み取り中の ［記録する］');
      {
        const before = fake.posts.length;
        await p.locator('#record-submit').click();
        await p.waitForTimeout(300);
        expectEq(fake.posts.length, before, '読み取り中に押した後の保存の要求');
        expectEq(await p.locator('dialog.sheet[open]').count(), 0, '読み取り中に押した後のシート');
        expectEq(await p.locator('.field__error').count(), 0, '読み取り中に押した後の赤の 1 行');
      }
      await openFields(p);
      // 追加した後: 3 本・知らせ・［元に戻す］
      await expectPollAsync(async () => (await items()) === 3, '追加した後の足');
      expectEq(fake.reads.length, sent + 1, 'AI への送信 1 回');
      await status.getByText('明細から足を 1 本追加しました').waitFor({ timeout: 5000 });
      await p.locator('#record-legs-from-undo').scrollIntoViewIfNeeded();
      await settleSheet(p);
      expectSheetInWindow(await sheetBox(p, '#record-fields-sheet[open]'), '追加した後のシート');
      expectEq(await hscroll(), 0, '追加した後の横のスクロール');
      await shot('opt260-added');
      // ［元に戻す］ → 2 本。もう一度追加して、同じ明細をもう一度 → 追加しない知らせ
      await p.locator('#record-legs-from-undo').click();
      await expectPollAsync(async () => (await items()) === 2, '戻した後の足');
      fake.read = { status: 200, holdMs: 0, rows: second };
      await pick();
      await expectPollAsync(async () => (await items()) === 3, 'もう一度追加した足');
      await pick();
      await status.getByText('この明細の足はすべて入っています').waitFor({ timeout: 5000 });
      expectEq(await items(), 3, '同じ明細では足は増えない');
      expectEq(await hscroll(), 0, '追加しない知らせの横のスクロール');
      // 10 本を超える: ［＋ 足］ で 9 本にしてから 2 本読める明細
      const titleOf = async () =>
        ((await p.locator('#record-fields-sheet[open] .sheet__title').textContent()) ?? '').trim();
      for (let n = 3; n < 9; n++) {
        await p.locator('#record-legs-add').click();
        await expectPollAsync(async () => (await titleOf()) === `足 ${n + 1}`, `足 ${n + 1} の段`);
        await p.keyboard.press('Escape');
        await expectPollAsync(async () => (await titleOf()) === '取引', '段 1 へ戻る');
      }
      expectEq(await items(), 9, '9 本');
      fake.read = {
        status: 200,
        holdMs: 0,
        rows: [
          opt({
            pc: 'call',
            strike: 41000,
            side: 'sell',
            entry: 50,
            exit: 20,
            pnl: 29500,
            opened: jstTime(2026, 12, 3, 9, 0),
            closed: jstTime(2026, 12, 11, 9, 0),
          }),
          opt({
            pc: 'call',
            strike: 42000,
            side: 'buy',
            entry: 30,
            exit: 10,
            pnl: -20500,
            opened: jstTime(2026, 12, 3, 9, 1),
            closed: jstTime(2026, 12, 11, 9, 1),
          }),
        ],
      };
      await pick();
      await status
        .getByText('足は 10 本までです（今 9 本 · この明細から 2 本）')
        .waitFor({ timeout: 5000 });
      expectEq(await items(), 9, '10 本を超えるなら追加しない');
      await status.scrollIntoViewIfNeeded();
      await settleSheet(p);
      expectSheetInWindow(await sheetBox(p, '#record-fields-sheet[open]'), '10 本を超えたシート');
      expectEq(await hscroll(), 0, '10 本を超えた横のスクロール');
      await shot('opt260-too-many');
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '幅 360: ［明細から追加］ が ［＋ 足］ と同じ行か折り返し・読み取り中は押せず ［キャンセル］、［記録する］ は押せる形で押しても保存しない、追加した後は 3 本・送信 1 回・知らせと ［元に戻す］、戻して追加し直し、同じ明細は追加しない知らせ、9 本で 2 本の明細は追加しない理由。どれも横 0・シートが窓の中';
  });

  // OPT288（#288・C84）: 1 段目でオプションの明細を複数受け取ったら足に追加する。幅 360 で、(1) まとめて選ぶ [明細 A, 明細 B]
  // → B はチャートの読み取りで「チャートでない」と分かり、明細として読まれて足 3 本・2 段目の入れたもののカードに知らせと
  // ［元に戻す］・エントリー時の枠は空、(2) ［元に戻す］ → 1 段目の明細の枠の ［明細を追加］ で B → 足 3 本・枠の中の知らせ。
  // どれも横 0・1 段目は窓の中。--shots なら 2 枚（2 段目の知らせ・1 段目の ［明細を追加］ の後。ダーク）
  await check('OPT288', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await setupContext(c, 'dark');
      await p.setViewportSize({ width: 360, height: 780 });
      fake.instruments.push({
        id: 'inst-xyzop',
        name: '架空指数XYZOP',
        underlyingKind: 'index',
        productForm: 'option',
        priceCurrency: 'JPY',
        multiplier: 1000,
        quantityStep: 1,
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      });
      const opt = (o) => ({
        symbol: `架空指数XYZOP ${o.pc === 'put' ? 'P' : 'C'} ${o.strike}`,
        side: o.side === 'sell' ? 'S' : 'L',
        entryPrice: o.entry,
        exitPrice: o.exit,
        quantity: 1,
        pnl: o.pnl,
        pnlCurrency: 'JPY',
        entryTime: o.opened,
        exitTime: o.closed,
        timeZoneNeedsCheck: false,
        fees: [500],
        feesTotal: 500,
        exitOrderType: 'unknown',
        option: {
          underlying: '架空指数XYZOP',
          expiry: '2027-01',
          expiryYearInferred: false,
          putCall: o.pc,
          strike: o.strike,
          side: o.side,
          position: 0,
        },
      });
      const first = [
        opt({
          pc: 'put',
          strike: 36000,
          side: 'sell',
          entry: 300,
          exit: 120,
          pnl: 179500,
          opened: jstTime(2026, 12, 1, 9, 0),
          closed: jstTime(2026, 12, 9, 10, 0),
        }),
        opt({
          pc: 'put',
          strike: 35000,
          side: 'buy',
          entry: 150,
          exit: 60,
          pnl: -90500,
          opened: jstTime(2026, 12, 1, 9, 1),
          closed: jstTime(2026, 12, 9, 10, 0),
        }),
      ];
      const second = [
        opt({
          pc: 'call',
          strike: 40000,
          side: 'sell',
          entry: 200,
          exit: 260,
          pnl: -60500,
          opened: jstTime(2026, 12, 2, 9, 30),
          closed: jstTime(2026, 12, 10, 14, 0),
        }),
      ];
      const shot = async (slug) => {
        if (!opts.shots) return;
        await p.mouse.move(0, 0);
        await p.screenshot({ path: join(opts.shots, `360x780-dark-${slug}.png`) });
      };
      const hscroll = () =>
        p.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
      const legsIn = async () => {
        await openFields(p);
        const n = await p.locator('#record-legs .legs__item').count();
        await closeSheets(p);
        return n;
      };
      const a = Buffer.from(await makeImage(p, STATEMENT_SPEC, 'bytes'));
      const b = Buffer.from(
        await makeImage(p, { ...STATEMENT_SPEC, w: STATEMENT_SPEC.w + 2 }, 'bytes'),
      );
      await openRecord(p, base);
      // (1) まとめて選ぶ: 1 枚目 = 明細 A、2 枚目 = チャートの読み取りで「チャートでない」→ 明細 B として読む（#299: 全部読み終える
      // まで進み具合のシート「読み取り中」を開いて 1 段目のまま、終わったら閉じて一度に反映する）
      fake.readQueue = [
        { status: 200, holdMs: 0, rows: first },
        { status: 200, holdMs: 0, rows: second },
      ];
      fake.chartRead = { status: 200, kind: 'not_chart', holdMs: 1500 };
      await p.locator('#record-statement-file').setInputFiles([
        { name: 'statement-1.png', mimeType: 'image/png', buffer: a },
        { name: 'statement-2.png', mimeType: 'image/png', buffer: b },
      ]);
      const batch = p.locator('#record-batch-sheet');
      await batch.waitFor({ state: 'visible', timeout: 5000 });
      expectEq(
        (await batch.locator('.batch__lead').textContent())?.trim(),
        '2 枚を読み取っています',
        '進み具合のシートの先頭の 1 行',
      );
      expectEq(await batch.locator('.batch__row').count(), 2, '進み具合のシートの行');
      expectEq(await hscroll(), 0, '進み具合のシートの横のスクロール');
      // 読んでいる間は反映しない（1 段目のまま・2 段目の明細の行は無い）
      expectEq(await p.locator('.rsum').count(), 0, '読んでいる間の 2 段目の要約');
      await shot('opt299-batch');
      await batch.waitFor({ state: 'hidden', timeout: 15000 });
      // (2) の 1 枚の ［明細を追加］ は 2 枚目の明細の答え
      fake.read = { status: 200, holdMs: 0, rows: second };
      const note = p.locator('.rbulk', { hasText: '明細から足を 1 本追加しました' });
      await note.waitFor({ timeout: 15000 });
      await p
        .locator('.rsum__status--done', { hasText: '明細 2 枚を読み取りました · 足 3 本' })
        .first()
        .waitFor({ timeout: 5000 });
      await p.locator('#record-statement-legs-undo').waitFor({ state: 'visible' });
      expectEq(fake.reads.length, 2, '明細の読み取りは 2 回');
      expectEq(fake.chartReads, 1, 'チャートの読み取りは 1 回');
      expectEq(await p.locator('#record-mini-entry canvas').count(), 0, 'エントリー時の枠は空');
      expectEq(await hscroll(), 0, '2 段目の知らせの横のスクロール');
      await shot('opt288-bulk');
      expectEq(await legsIn(), 3, 'まとめて選んだ後の足');
      // (2) ［元に戻す］ → 2 本。1 段目の ［明細を追加］ で同じ明細 → 3 本
      await p.locator('#record-statement-legs-undo').click();
      expectEq(await legsIn(), 2, '戻した後の足');
      await p.locator('#record-to-input').click();
      const add = p.locator('#record-statement-legs');
      await add.waitFor({ state: 'visible', timeout: 5000 });
      expectEq(await add.isDisabled(), false, '［明細を追加］ が押せる');
      expectEq(await hscroll(), 0, '1 段目の横のスクロール');
      await p
        .locator('#record-statement-legs-file')
        .setInputFiles({ name: 'statement-2.png', mimeType: 'image/png', buffer: b });
      await p
        .locator('.rin__legline', { hasText: '明細から足を 1 本追加しました' })
        .waitFor({ timeout: 10000 });
      await p.locator('#record-statement-legs-undo').waitFor({ state: 'visible' });
      expectEq(await hscroll(), 0, '1 段目の知らせの横のスクロール');
      const inWindow = await p.evaluate(() => {
        const r = document.getElementById('record-statement-legs-undo')?.getBoundingClientRect();
        return r ? r.bottom <= window.innerHeight && r.top >= 0 : false;
      });
      expectEq(inWindow, true, '1 段目の ［元に戻す］ が窓の中');
      await shot('opt288-stage1');
      expectEq(fake.reads.length, 3, '明細の読み取りは 3 回');
      // (3) #299: ［スクショを変更］ で 2 枚 → 進み具合のシートの ［キャンセル］ で閉じ、前の明細のまま（足 3 本 = (2) の後のまま）
      fake.read = { status: 200, holdMs: 4000, rows: first };
      fake.chartRead = { status: 200, kind: 'not_chart', holdMs: 4000 };
      await p.locator('#record-statement-file').setInputFiles([
        { name: 'statement-1.png', mimeType: 'image/png', buffer: a },
        { name: 'statement-2.png', mimeType: 'image/png', buffer: b },
      ]);
      await batch.waitFor({ state: 'visible', timeout: 5000 });
      // 後ろの暗い面を押しても閉じない（#299 のレビュー N1。下のシートの上 = 窓の上の端）
      await p.mouse.click(180, 8);
      await p.waitForTimeout(300);
      expectEq(await batch.isVisible(), true, '後ろの面を押した後も進み具合のシートが開いている');
      await p.locator('#record-batch-sheet-cancel').click();
      await batch.waitFor({ state: 'hidden', timeout: 5000 });
      expectEq(await add.isVisible(), true, 'キャンセルの後も 1 段目の ［明細を追加］');
      // Esc も同じ
      await p.locator('#record-statement-file').setInputFiles([
        { name: 'statement-1.png', mimeType: 'image/png', buffer: a },
        { name: 'statement-2.png', mimeType: 'image/png', buffer: b },
      ]);
      await batch.waitFor({ state: 'visible', timeout: 5000 });
      await p.keyboard.press('Escape');
      await batch.waitFor({ state: 'hidden', timeout: 5000 });
      // (4) 1 段目の ［明細を追加］ で 2 枚 → ［キャンセル］ → フォーカスは押した ［明細を追加］（#299 の再レビュー R2）
      fake.read = { status: 200, holdMs: 4000, rows: second };
      await p.locator('#record-statement-legs-file').setInputFiles([
        { name: 'statement-2.png', mimeType: 'image/png', buffer: b },
        { name: 'statement-1.png', mimeType: 'image/png', buffer: a },
      ]);
      await batch.waitFor({ state: 'visible', timeout: 5000 });
      await p.locator('#record-batch-sheet-cancel').click();
      await batch.waitFor({ state: 'hidden', timeout: 5000 });
      await p.waitForTimeout(300);
      expectEq(
        await p.evaluate(() => document.activeElement?.id ?? ''),
        'record-statement-legs',
        '1 段目の ［明細を追加］ のまとめての ［キャンセル］ の後のフォーカス',
      );
      await p.locator('#record-proceed').click();
      expectEq(await legsIn(), 3, 'キャンセルの後の足（前のまま）');
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '幅 360: まとめて選ぶと進み具合のシート（2 行・横 0・読んでいる間は 2 段目に反映しない）→ 閉じて 2 枚目の明細は足に追加（足 3 本・チャートの枠は空・明細の行に「明細 2 枚を読み取りました · 足 3 本」・知らせと ［元に戻す］・送信は明細 2 回とチャート 1 回）、1 段目の ［明細を追加］ で追加（枠の中の知らせと ［元に戻す］ が窓の中）、［スクショを変更］ で 2 枚 → 後ろの面を押しても閉じず、［キャンセル］・Esc で閉じて前のまま、1 段目の ［明細を追加］ で 2 枚 → ［キャンセル］ でフォーカスは ［明細を追加］。どれも横 0';
  });

  // OPT339（#339・C90）: 読み込んだ明細の画像をすべて並べ、押すと全画面・✕ で消す。幅 360 で、まとめて選ぶ [明細 A, 明細 B]
  // → 取引の欄のシートの先頭に 2 枚（明細 1・明細 2）・横 0 → 明細 2 を押すと全画面で見る層（「2 / 2」・画像は窓の幅いっぱい）
  // → ← で「1 / 2」→ Esc で閉じて押した画像へフォーカス → 明細 2 の ✕ で足 2 本・損益 89,000（追加する前）→ ［元に戻す］ で足 3 本・
  // 28,500 → 1 段目に 2 枚・✕ で枠の中の知らせ。--shots なら 2 枚（シートの並び・全画面。ダーク）
  await check('OPT339', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await setupContext(c, 'dark');
      await p.setViewportSize({ width: 360, height: 780 });
      fake.instruments.push({
        id: 'inst-xyzop',
        name: '架空指数XYZOP',
        underlyingKind: 'index',
        productForm: 'option',
        priceCurrency: 'JPY',
        multiplier: 1000,
        quantityStep: 1,
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      });
      const opt = (o) => ({
        symbol: `架空指数XYZOP ${o.pc === 'put' ? 'P' : 'C'} ${o.strike}`,
        side: o.side === 'sell' ? 'S' : 'L',
        entryPrice: o.entry,
        exitPrice: o.exit,
        quantity: 1,
        pnl: o.pnl,
        pnlCurrency: 'JPY',
        entryTime: o.opened,
        exitTime: o.closed,
        timeZoneNeedsCheck: false,
        fees: [500],
        feesTotal: 500,
        exitOrderType: 'unknown',
        option: {
          underlying: '架空指数XYZOP',
          expiry: '2027-01',
          expiryYearInferred: false,
          putCall: o.pc,
          strike: o.strike,
          side: o.side,
          position: 0,
        },
      });
      const first = [
        opt({
          pc: 'put',
          strike: 36000,
          side: 'sell',
          entry: 300,
          exit: 120,
          pnl: 179500,
          opened: jstTime(2026, 12, 1, 9, 0),
          closed: jstTime(2026, 12, 9, 10, 0),
        }),
        opt({
          pc: 'put',
          strike: 35000,
          side: 'buy',
          entry: 150,
          exit: 60,
          pnl: -90500,
          opened: jstTime(2026, 12, 1, 9, 1),
          closed: jstTime(2026, 12, 9, 10, 0),
        }),
      ];
      const second = [
        opt({
          pc: 'call',
          strike: 40000,
          side: 'sell',
          entry: 200,
          exit: 260,
          pnl: -60500,
          opened: jstTime(2026, 12, 2, 9, 30),
          closed: jstTime(2026, 12, 10, 14, 0),
        }),
      ];
      const shot = async (slug) => {
        if (!opts.shots) return;
        await p.mouse.move(0, 0);
        await p.screenshot({ path: join(opts.shots, `360x780-dark-${slug}.png`) });
      };
      const hscroll = () =>
        p.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
      const focused = () => p.evaluate(() => document.activeElement?.id ?? '');
      const pnlText = async () => (await p.locator('.rsum__l3').first().textContent()) ?? '';
      const legCount = () => p.locator('#record-legs .legs__item').count();
      const a = Buffer.from(await makeImage(p, STATEMENT_SPEC, 'bytes'));
      const b = Buffer.from(
        await makeImage(p, { ...STATEMENT_SPEC, w: STATEMENT_SPEC.w + 2 }, 'bytes'),
      );
      await openRecord(p, base);
      fake.readQueue = [
        { status: 200, holdMs: 0, rows: first },
        { status: 200, holdMs: 0, rows: second },
      ];
      fake.chartRead = { status: 200, kind: 'not_chart', holdMs: 0 };
      await p.locator('#record-statement-file').setInputFiles([
        { name: 'statement-1.png', mimeType: 'image/png', buffer: a },
        { name: 'statement-2.png', mimeType: 'image/png', buffer: b },
      ]);
      await p
        .locator('.rsum__status--done', { hasText: '明細 2 枚を読み取りました · 足 3 本' })
        .first()
        .waitFor({ timeout: 15000 });
      expectEq((await pnlText()).includes('28,500'), true, '追加した後の損益（合計）');
      // 取引の欄のシートの先頭に 2 枚
      await openFields(p);
      const s1 = p.locator('#record-sheet-shot-main');
      const s2 = p.locator('#record-sheet-shot-sheet-1');
      const x2 = p.locator('#record-sheet-shot-sheet-1-remove');
      expectEq(await s1.isVisible(), true, 'シートの明細 1');
      expectEq(await s2.isVisible(), true, 'シートの明細 2');
      expectEq(await s2.getAttribute('aria-label'), '明細 2 / 2 を大きく表示', '明細 2 の読み上げ');
      expectEq(await x2.getAttribute('aria-label'), '明細 2 を削除', '✕ の読み上げ');
      const xBox = await x2.boundingBox();
      expectEq((xBox?.width ?? 0) >= 44 && (xBox?.height ?? 0) >= 44, true, '✕ の押せる大きさ');
      expectEq(await hscroll(), 0, 'シートの並びの横のスクロール');
      // 1 枚目の ✕ は画像の右上の角（画像の右の端から ✕ の中心まで 20px 以内）
      const corner = await p.evaluate(() => {
        const cv = document
          .querySelector('#record-sheet-shot-main canvas')
          ?.getBoundingClientRect();
        const x = document.getElementById('record-sheet-shot-main-remove')?.getBoundingClientRect();
        return cv && x ? Math.abs(x.left + x.width / 2 - cv.right) : 999;
      });
      expectEq(corner <= 20, true, `1 枚目の ✕ が画像の角（${Math.round(corner)}px）`);
      await shot('opt339-sheet');
      // 全画面で見る層
      await s2.click();
      const viewer = p.locator('#record-shot-viewer');
      const count = async () => (await viewer.locator('.shotview__count').textContent())?.trim();
      await viewer.waitFor({ state: 'visible', timeout: 5000 });
      expectEq(await count(), '2 / 2', '全画面の番号');
      const fill = await p.evaluate(() => {
        const cv = document.querySelector('#record-shot-viewer .shotview__canvas');
        return cv ? Math.round(cv.getBoundingClientRect().width) : 0;
      });
      expectEq(fill >= 340, true, `全画面の画像の幅（${fill}px）が窓の幅いっぱい`);
      await shot('opt339-viewer');
      await p.keyboard.press('ArrowLeft');
      await expectPollAsync(async () => (await count()) === '1 / 2', '← で前の明細');
      await p.keyboard.press('Escape');
      await viewer.waitFor({ state: 'hidden', timeout: 5000 });
      await expectPollAsync(
        async () => (await focused()) === 'record-sheet-shot-sheet-1',
        '閉じた後のフォーカス',
      );
      // ✕ で明細 2 を消す → 足 2 本・損益 89,000（追加する前）
      await x2.click();
      await expectPollAsync(async () => (await legCount()) === 2, '✕ の後の足');
      await p
        .getByText('明細 2 を削除し、その明細から追加した足 1 本を取り除きました')
        .waitFor({ timeout: 5000 });
      await expectPollAsync(
        async () => (await focused()) === 'record-legs-from-undo',
        '✕ の後のフォーカス',
      );
      expectEq(await s2.count(), 0, '✕ の後の明細 2 の画像');
      expectEq((await pnlText()).includes('89,000'), true, '✕ の後の損益');
      await p.locator('#record-legs-from-undo').click();
      await expectPollAsync(async () => (await legCount()) === 3, '［元に戻す］ の後の足');
      expectEq((await pnlText()).includes('28,500'), true, '［元に戻す］ の後の損益');
      await closeSheets(p);
      // 1 段目: 枠の絵の所に明細 1、下に明細 2。✕ で枠の中の知らせ
      await p.locator('#record-to-input').click();
      await p.locator('#record-stage1-shot-main').waitFor({ state: 'visible', timeout: 5000 });
      expectEq(await p.locator('#record-stage1-shot-sheet-1').isVisible(), true, '1 段目の明細 2');
      expectEq(await hscroll(), 0, '1 段目の並びの横のスクロール');
      await p.locator('#record-stage1-shot-sheet-1-remove').click();
      await p.locator('.rin__legline', { hasText: '明細 2 を削除し' }).waitFor({ timeout: 5000 });
      await expectPollAsync(
        async () => (await focused()) === 'record-statement-legs-undo',
        '1 段目の ✕ の後のフォーカス',
      );
      expectEq(
        await p.locator('#record-statement-legs-undo').getAttribute('aria-label'),
        '明細の削除を元に戻す',
        '1 段目の ［元に戻す］ の読み上げ',
      );
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '幅 360: まとめて選んだ 2 枚の明細がシートの先頭に並ぶ（読み上げ「明細 2 / 2 を大きく表示」・✕「明細 2 を削除」・押せる所 44px 以上・横 0）、押すと全画面（「2 / 2」・窓の幅いっぱい・← で「1 / 2」・Esc で閉じて押した画像へフォーカス）、✕ で足 2 本・損益 89,000・［元に戻す］ で 3 本・28,500、1 段目にも 2 枚・✕ で枠の中の知らせ';
  });

  // OPT263（#263・C82）: 編集の画面で明細から足を追加する。幅 360 で、保存済みの足 2 本（架空）の取引を編集で開き、画面の足の
  // カード（#281）→ ［明細から追加］ → 明細（1 本）を見る。状態: 押せる・読み取り中（押せない・［キャンセル］・［保存する］ は押しても
  // 送らない。#290）・追加した後の知らせと ［元に戻す］（シートの開け閉めで消えず、画面を離れたら消える。#281）。どれも横 0。保存の PUT の明細の損益 = 89,000 − 60,500 =
  // 28,500・手数料 1,000 + 500。--shots なら 2 枚（読み取り中・追加した後。ダーク）
  await check('OPT263', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await setupContext(c, 'dark');
      await p.setViewportSize({ width: 360, height: 780 });
      const inst = {
        id: 'inst-xyzop',
        name: '架空指数XYZOP',
        underlyingKind: 'index',
        productForm: 'option',
        priceCurrency: 'JPY',
        multiplier: 1000,
        quantityStep: 1,
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      };
      fake.instruments.push(inst);
      const t = (y, mo, d, h, mi) => jstTime(y, mo, d, h, mi).epochMs;
      fake.trades.push({
        id: 'x-opt263',
        schemaVersion: 2,
        createdAt: 1700000000030,
        updatedAt: 1700000000030,
        record: {
          status: 'closed',
          source: 'statement',
          instrumentId: inst.id,
          lcBasis: 'chart',
          stopOrderPlaced: 'placed',
          lcDecidedBeforeEntry: true,
          lcMove: { kind: 'none' },
          timeframeChange: 'none',
          side: 'L',
          lc: 37500,
          brokenCondition: '架空の崩れの一言',
          entries: [{ time: t(2026, 12, 1, 9, 0), price: 38000, quantity: 1 }],
          exit: {
            time: t(2026, 12, 9, 10, 0),
            price: 37400,
            orderType: 'stop',
            reason: 'lc',
            gapSlip: 'no',
          },
          statementPnlYen: 89000,
          fees: [{ label: '手数料', amountYen: 1000 }],
          legs: [
            {
              id: 'l1',
              optionType: 'P',
              contractMonth: '2027-01',
              strike: 36000,
              side: 'sell',
              quantity: 1,
              entry: { price: 300, time: t(2026, 12, 1, 9, 0) },
              exit: { price: 120, time: t(2026, 12, 9, 10, 0), kind: 'closed' },
            },
            {
              id: 'l2',
              optionType: 'P',
              contractMonth: '2027-01',
              strike: 35000,
              side: 'buy',
              quantity: 1,
              entry: { price: 150, time: t(2026, 12, 1, 9, 1) },
              exit: { price: 60, time: t(2026, 12, 9, 10, 0), kind: 'closed' },
            },
          ],
          lcLossPlanYen: 50000,
        },
        snapshot: {
          instrument: {
            multiplier: 1000,
            quantityStep: 1,
            priceCurrency: 'JPY',
            underlyingKind: 'index',
            productForm: 'option',
          },
          capitalYen: 10000000,
          riskTolerancePct: 1,
          accountCurrency: 'JPY',
        },
      });
      fake.read = {
        status: 200,
        holdMs: 1500,
        rows: [
          {
            symbol: '架空指数XYZOP C 40000',
            side: 'S',
            entryPrice: 200,
            exitPrice: 260,
            quantity: 1,
            pnl: -60500,
            pnlCurrency: 'JPY',
            entryTime: jstTime(2026, 12, 2, 9, 30),
            exitTime: jstTime(2026, 12, 10, 14, 0),
            timeZoneNeedsCheck: false,
            fees: [500],
            feesTotal: 500,
            exitOrderType: 'market',
            option: {
              underlying: '架空指数XYZOP',
              expiry: '2027-01',
              expiryYearInferred: false,
              putCall: 'call',
              strike: 40000,
              side: 'sell',
              position: 0,
            },
          },
        ],
      };
      const shot = async (slug) => {
        if (!opts.shots) return;
        await p.mouse.move(0, 0);
        await p.screenshot({ path: join(opts.shots, `360x780-dark-${slug}.png`) });
      };
      const hscroll = () =>
        p.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
      const items = () => p.locator('#record-legs .legs__item').count();
      const from = p.locator('#record-legs-from');
      const status = p.locator('#record-legs .legs__fromstatus');
      const bytes = Buffer.from(await makeImage(p, STATEMENT_SPEC, 'bytes'));
      await p.goto(`${base}/trades/x-opt263/edit`);
      await waitReady(p, '取引を編集');
      await p.locator('#edit-submit').waitFor();
      // 足のカードは画面の上（シートを開かない。#281）
      await from.scrollIntoViewIfNeeded();
      expectEq(await items(), 2, '開いたときの足');
      expectEq(await p.locator('dialog.sheet[open]').count(), 0, '開いたときのシート');
      expectEq(await from.isDisabled(), false, '［明細から追加］ が押せる');
      expectEq(await hscroll(), 0, '押せる状態の横のスクロール');
      const sent = fake.reads.length;
      await p
        .locator('#record-legs-from-file')
        .setInputFiles({ name: 'statement-2.png', mimeType: 'image/png', buffer: bytes });
      await status.getByText('明細の足を読み取っています…').waitFor({ timeout: 5000 });
      expectEq(await from.isDisabled(), true, '読み取り中は押せない');
      await p.locator('#record-legs-from-cancel').waitFor({ state: 'visible', timeout: 5000 });
      expectEq(await hscroll(), 0, '読み取り中の横のスクロール');
      await shot('opt263-reading');
      // 読み取り中も ［保存］ は押せる形のまま。押しても送らず、欄へも移さない（#290・C85 の R6）
      expectEq(await p.locator('#edit-submit').isDisabled(), false, '読み取り中の ［保存する］');
      {
        const before = fake.puts.length;
        await p.locator('#edit-submit').click();
        await p.waitForTimeout(300);
        expectEq(fake.puts.length, before, '読み取り中に押した後の PUT');
        expectEq(await p.locator('dialog.sheet[open]').count(), 0, '読み取り中に押した後のシート');
      }
      await expectPollAsync(async () => (await items()) === 3, '追加した後の足');
      expectEq(fake.reads.length, sent + 1, 'AI への送信 1 回');
      await status.getByText('明細から足を 1 本追加しました').waitFor({ timeout: 5000 });
      await p.locator('#record-legs-from-undo').scrollIntoViewIfNeeded();
      expectEq(await hscroll(), 0, '追加した後の横のスクロール');
      await shot('opt263-added');
      // 知らせと ［元に戻す］ はシートの開け閉めでは消えない（#281）: 取引のシートを開いて閉じても残る
      await openEditFields(p);
      await closeSheets(p);
      await status.getByText('明細から足を 1 本追加しました').waitFor({ timeout: 5000 });
      expectEq(
        await p.locator('#record-legs-from-undo').count(),
        1,
        'シートを閉じた後の ［元に戻す］',
      );
      // 画面を離れたら忘れる: 詳細へ戻って編集を開き直すと知らせは無く、足 3 本は書きかけのまま
      await p.goBack();
      await waitDetail(p);
      await p.locator('a[href="/trades/x-opt263/edit"]').click();
      await waitReady(p, '取引を編集');
      await p.locator('#edit-submit').waitFor();
      await expectPollAsync(async () => (await items()) === 3, '開き直した後の足');
      expectEq(await p.locator('#record-legs-from-undo').count(), 0, '開き直した後の ［元に戻す］');
      expectEq(
        ((await status.textContent()) ?? '').includes('明細から足を'),
        false,
        '開き直した後の知らせ',
      );
      // #339: 読んだ明細の画像が足のカードに並ぶ（書きかけの間は残る）。✕ で足 2 本、［元に戻す］ で 3 本
      const editShot = p.locator('#edit-shot-sheet-1');
      await editShot.scrollIntoViewIfNeeded();
      expectEq(await editShot.isVisible(), true, '編集の画面の明細 2 の画像');
      expectEq(await hscroll(), 0, '画像の並びの横のスクロール');
      await p.locator('#edit-shot-sheet-1-remove').click();
      await expectPollAsync(async () => (await items()) === 2, '✕ の後の足');
      await status
        .getByText('明細 2 を削除し、その明細から追加した足 1 本を取り除きました')
        .waitFor({ timeout: 5000 });
      await expectPollAsync(
        async () =>
          (await p.evaluate(() => document.activeElement?.id ?? '')) === 'record-legs-from-undo',
        '✕ の後のフォーカス',
      );
      await p.locator('#record-legs-from-undo').click();
      await expectPollAsync(async () => (await items()) === 3, '［元に戻す］ の後の足');
      await p.locator('#edit-submit').click();
      await expectPollAsync(async () => fake.puts.length === 1, 'PUT が届く');
      const body = fake.puts[0].body ?? {};
      expectEq(body.legs?.length, 3, 'PUT の足の数');
      expectEq(body.statementPnlYen, 28500, 'PUT の明細の損益');
      expectEq(
        (body.fees ?? []).reduce((a, f) => a + f.amountYen, 0),
        1500,
        'PUT の手数料の合計',
      );
      expectEq(errors.length, 0, 'ページのエラー');
    } finally {
      await c.close();
    }
    return '編集の画面・幅 360: 足のカード（シートの外）の ［明細から追加］ が押せる・読み取り中は押せず ［キャンセル］、［保存する］ は押せる形で押しても PUT しない、追加した後は 3 本・送信 1 回・知らせと ［元に戻す］（シートを開け閉めしても残り、画面を離れて開き直すと消える）、読んだ明細の画像が足のカードに並び ✕ で足 2 本・［元に戻す］ で 3 本、保存の PUT は明細の損益 28,500・手数料 1,500。どれも横 0';
  });

  // OPT283（#283・C83 の段階 E）: 足を持つ取引の詳細の足の表の見出しの行に ［編集］（読み上げ「足を編集」）。押すと編集の画面が
  // 足のカードへスクロールして見出し「足」へフォーカス（上の帯の下に見える）→ 戻るで詳細。幅 360 で横 0。値はすべて架空
  await check('OPT283', async () => {
    const { c, p, fake, errors } = await recordContext();
    try {
      await setupContext(c, 'dark');
      const fx = JSON.parse(
        readFileSync(join(ROOT, 'tests/fixtures/records/option-legs.json'), 'utf8'),
      ).items.find((x) => x.name === 'P1');
      const inst = {
        id: 'inst-xyzopt',
        ...fx.instrument,
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      };
      delete inst.underlying;
      fake.instruments.push(inst);
      fake.trades.push({
        id: 'x-opt283',
        schemaVersion: 2,
        createdAt: 1700000000020,
        updatedAt: 1700000000020,
        record: { ...fx.record, instrumentId: inst.id },
        snapshot: fx.snapshot,
      });
      await p.setViewportSize({ width: 360, height: 780 });
      await p.goto(`${base}/trades/x-opt283`);
      await waitDetail(p);
      const legEdit = p.locator('.legtable a[aria-label="足を編集"]');
      expectEq(await legEdit.count(), 1, '足の表の ［編集］');
      expectEq(await legEdit.getAttribute('href'), '/trades/x-opt283/edit?part=legs', '行き先');
      const h = Math.round((await legEdit.boundingBox())?.height ?? 0);
      if (h < 44) throw new Error(`当たりの高さ ${h}px`);
      const hscroll = () =>
        p.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
      expectEq(await hscroll(), 0, '詳細の 360px の横スクロール');
      await legEdit.click();
      await waitReady(p, '取引を編集');
      await expectPollAsync(
        async () => (await p.evaluate(() => document.activeElement?.id)) === 'record-legs-title',
        '足の見出しのフォーカス',
      );
      const pos = await p.evaluate(() => {
        const r = document.getElementById('record-legs-title')?.getBoundingClientRect();
        const bar = document.querySelector('.appbar')?.getBoundingClientRect();
        return {
          text: document.getElementById('record-legs-title')?.textContent?.trim() ?? '',
          top: Math.round(r?.top ?? -1),
          bottom: Math.round(r?.bottom ?? -1),
          bar: Math.round(bar?.bottom ?? 0),
        };
      });
      expectEq(pos.text, '足', '足の見出し');
      if (pos.top < pos.bar || pos.bottom > 780)
        throw new Error(
          `見出し ${pos.top}〜${pos.bottom}px が上の帯（${pos.bar}px）の下・窓の中に無い`,
        );
      expectEq(await hscroll(), 0, '編集の 360px の横スクロール');
      await p.goBack();
      await waitDetail(p);
      expectEq(new URL(p.url()).pathname, '/trades/x-opt283', '戻るの後の URL');
      expectEq(errors.length, 0, 'ページのエラー');
      return `幅 360: 詳細の足の表の ［編集］（当たり ${h}px・横 0）→ 編集の足の見出しにフォーカス（${pos.top}px・帯 ${pos.bar}px）→ 戻るで詳細`;
    } finally {
      await c.close();
    }
  });
}
