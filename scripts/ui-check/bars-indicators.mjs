// 当時のチャートの指標（#446・設計書 C136・AC-2〜AC-8）の手順。取引の詳細の単位の T-D9 が使う。
// - 何も押さずに移動平均 3 本と 3 つの段。段の名前の行・値の行が図の中に収まり、隣の文字と重ならない。足を描く高さは指標を
//   出さない設定と同じ
// - 段の所を押しても足を選び、縦線が全部の段を通り、値が出る。時間足を替えると計算し直す。足が足りない日足は理由の文
// - 全画面では段が高くなる。保存した設定（期間・色・出さない段）で描く
// - 全画面の題はどの取引か。指標の設定を図を閉じずに開いて変えられる
// - ページの中の図の見出しのボタンから指標の設定を開き、表示を切り替える（#462・C140。3 画面で共有の barsShowStep）。含み損益も消せる
// - 一目均衡表（#477・C145）: 初めは出ない。シートで押すと 5 本の線と雲が足の後ろに出て、段の数・足を描く高さは同じ。名前の行（移動平均と
//   合わせて 3 行）が幅 360 で収まる。選んだ足の値・雲の向き・全画面・日足の「足不足」・一目だけの図
// --shots は detail-ind-open / -picked / -1d / -full / -tune / -off / -bare / -ichi* と <画面>-show・-ichimoku
import { join } from 'node:path';
import { measure, opts, settle, setupContext, TAP, THEMES } from './base.mjs';
import { frameDocOf, frameSummaryOf, installFakeApi, REVIEW_S1 } from './fixtures.mjs';

const MINE = {
  show: { ema: true, rsi: false, stoch: true, macd: false },
  periods: {
    ema1: 10,
    ema2: 25,
    ema3: 75,
    rsi: 14,
    stochK: 9,
    stochSmooth: 3,
    stochD: 3,
    macdFast: 12,
    macdSlow: 26,
    macdSignal: 9,
  },
  colors: {
    ema1: 'pink',
    ema2: 'blue',
    ema3: 'gray',
    rsi: 'purple',
    stochK: 'purple',
    stochD: 'pink',
    macd: 'sky',
    macdSignal: 'magenta',
  },
};
const BARE = {
  ...MINE,
  show: { ema: false, rsi: false, stoch: false, macd: false, pnl: false },
};
/** 一目均衡表を出した設定（前からの鍵だけの文書に、出すことだけを足した形。期間・色は初めの値） */
const ICHI = { show: { ema: true, ichimoku: true, rsi: true, stoch: true, macd: true } };
const OFF = { ...MINE, show: { ema: false, rsi: false, stoch: false, macd: false } };

/**
 * ページの中の図の見出しの行のボタン → シートのいちばん上の切り替え（#462・C140）。見出しは 1 行・提供元の名前なし、RSI と
 * （詳細だけ）含み損益を消すと図の段が 1 つずつ減る。閉じるとフォーカスがボタンへ戻る。最後に元へ戻す
 */
async function barsShowStep(p, { prefix, tag, expectEq, look, shot }) {
  const SEC = `#${prefix}-bars`;
  const names = ['移動平均', '一目均衡表', 'RSI', 'ストキャスティクス', 'MACD'];
  if (prefix === 'detail') names.push('含み損益');
  const head = await p.evaluate((q) => {
    const row = document.querySelector(`${q} .bars__head`);
    const box = (e) => e.getBoundingClientRect();
    const title = row.querySelector('.bars__title');
    // 重なりは見える形（題の文字・「i」の丸・ボタン）と、押せるものどうし（「i」の当たりは余白へはみ出すので、題とは比べない）
    const acts = [...document.querySelectorAll(`${q} .bars__acts button`)];
    const apart = (list) =>
      list.map(box).every((r, k, all) => k === 0 || all[k - 1].right <= r.left + 0.5);
    const lap =
      !apart([title, row.querySelector('.info__icon'), ...acts]) ||
      !apart([row.querySelector('.info'), ...acts]);
    // 右端の 2 つのボタンの丸がくっつかない
    const [a, b] = acts.map(box);
    const gap = Math.round(b.left - a.right);
    return {
      gap,
      text: (row.textContent ?? '').trim(),
      lines: Math.round(box(title).height / Number.parseFloat(getComputedStyle(title).lineHeight)),
      wrap: title.scrollWidth > title.clientWidth + 1,
      lap,
    };
  }, SEC);
  expectEq(
    JSON.stringify(head),
    JSON.stringify({ gap: 8, text: '当時のチャート', lines: 1, wrap: false, lap: false }),
    `${tag} 見出しの行`,
  );
  const panes = () => p.locator(`${SEC}-surface :is([data-pane], [data-pnl-pane])`).count();
  const start = await panes();
  const under = () => p.evaluate((q) => document.querySelector(q)?.textContent ?? '', `${SEC}-pnl`);
  await p.waitForFunction(
    (q) => !/計算しています/.test(document.querySelector(q)?.textContent ?? ''),
    `${SEC}-pnl`,
    { timeout: 10000 },
  );
  const row = await under();
  await p.locator(`${SEC}-tune-here`).click();
  await p.locator(`${SEC}-tunesheet[open]`).waitFor({ timeout: 5000 });
  const chip = (name) => p.locator(`${SEC}-tunesheet .chips button`, { hasText: name });
  expectEq(
    (await p.locator(`${SEC}-tunesheet .chips button`).allTextContents()).join(),
    names.join(),
    `${tag} 切り替えの並び`,
  );
  await look(`${prefix} 図からの指標の設定`);
  const offs = prefix === 'detail' ? ['RSI', '含み損益'] : ['RSI'];
  for (const [i, name] of offs.entries()) {
    await chip(name).click();
    expectEq(await chip(name).getAttribute('aria-pressed'), 'false', `${tag} ${name} を消す`);
    expectEq(await panes(), start - i - 1, `${tag} ${name} を消した後の段`);
  }
  await shot('show');
  // 一目均衡表（#477）: 1 回で 5 本の線と雲。段は増えない
  const ichi = () => p.locator(`${SEC}-surface [data-ind^="ichi"]`).count();
  expectEq(await ichi(), 0, `${tag} 初めは一目均衡表なし`);
  const before = await panes();
  await chip('一目均衡表').click();
  expectEq(await ichi(), 5, `${tag} 一目均衡表の線`);
  expectEq(await panes(), before, `${tag} 一目均衡表で段は増えない`);
  await look(`${prefix} 一目均衡表を出したシート`);
  await shot('ichimoku');
  await chip('一目均衡表').click();
  expectEq(await ichi(), 0, `${tag} 一目均衡表を消す`);
  await p.keyboard.press('Escape');
  await p.locator(`${SEC}-tunesheet[open]`).waitFor({ state: 'hidden', timeout: 5000 });
  expectEq(
    await p.evaluate(() => document.activeElement?.id),
    `${prefix}-bars-tune-here`,
    `${tag} 見出しのボタンへフォーカスが戻る`,
  );
  await look(`${prefix} 消した後の図`);
  if (prefix === 'detail')
    expectEq(
      [await p.locator(`${SEC}-pnl dt`).count(), await under()].join(),
      `3,${row}`,
      `${tag} 3 つの値は残る（C140）`,
    );
  await p.locator(`${SEC}-tune-here`).click();
  await p.locator(`${SEC}-tunesheet[open]`).waitFor({ timeout: 5000 });
  for (const name of offs) await chip(name).click();
  await p.keyboard.press('Escape');
  await p.locator(`${SEC}-tunesheet[open]`).waitFor({ state: 'hidden', timeout: 5000 });
  expectEq(await panes(), start, `${tag} 戻した後の段`);
}

export async function barsIndicatorsStep(kit, { trade }) {
  const { browser, base, signedIn, expectEq } = kit;
  const S = '#detail-bars-surface';
  const heights = [];
  let states = 0;
  for (const [w, h] of [
    [360, 780],
    [390, 844],
    [844, 390],
    [1440, 900],
  ])
    for (const theme of THEMES) {
      const tag = `指標 ${w}×${h} ${theme}`;
      const c = await browser.newContext({
        viewport: { width: w, height: h },
        storageState: signedIn,
      });
      await setupContext(c, theme);
      const now = { ...trade, id: 'ind-now', bars: frameSummaryOf(frameDocOf('4h')) };
      const fake = await installFakeApi(c, {
        trades: [...REVIEW_S1, now],
        bars: { 'ind-now': frameDocOf('4h') },
        frames: {
          'ind-now': {
            docs: { '1h': frameDocOf('1h'), '1d': frameDocOf('1d', { before: 45, after: 3 }) },
            // 含み損益の 3 つの値が出る取引にする（いちばん短い時間足を取りに行ける。#462）
            make: async (tf) => ({ doc: frameDocOf(tf) }),
          },
        },
      });
      const p = await c.newPage();
      const errors = [];
      p.on('pageerror', (e) => errors.push(e.message));
      const shot = async (slug) => {
        await settle(p);
        if (opts.shots)
          await p.screenshot({
            path: join(opts.shots, `${w}x${h}-${theme}-detail-ind-${slug}.png`),
          });
      };
      const open = async () => {
        await p.goto(`${base}/trades/ind-now`);
        await p.locator(S).waitFor({ timeout: 15000 });
        await settle(p);
        await p.locator('#detail-bars').evaluate((e) => e.scrollIntoView({ block: 'center' }));
        await settle(p);
      };
      /** 図の中: 行の文字・段の高さ・文字のはみ出しと重なり・足を描く高さ */
      const read = () =>
        p.evaluate((s) => {
          const el = document.querySelector(s);
          const frame = el.closest('.bars__frame');
          const f = frame.getBoundingClientRect();
          const rows = [...frame.querySelectorAll('[data-ind-row]')];
          const bad = [];
          for (const g of rows) {
            const boxes = [...g.querySelectorAll('text:not(.bars__price)')].map((t) => {
              const r = t.getBoundingClientRect();
              return { t: t.textContent, l: r.left, r: r.right };
            });
            boxes.sort((a, b) => a.l - b.l);
            boxes.forEach((b, i) => {
              if (b.r > f.right - (g.dataset.indRow === 'ema' ? 0 : 52) + 1)
                bad.push(`はみ出し ${b.t}`);
              if (i > 0 && boxes[i - 1].r > b.l + 0.5) bad.push(`重なり ${boxes[i - 1].t}/${b.t}`);
            });
          }
          const panes = [...el.querySelectorAll('[data-pane]')].map((g) =>
            g.getBoundingClientRect(),
          );
          const lc = el.querySelector('.bars__sel')?.getBoundingClientRect();
          return {
            rows: rows.map((g) =>
              [...g.querySelectorAll('text:not(.bars__price)')].map((t) => t.textContent).join(' '),
            ),
            ids: rows.map((g) => g.getAttribute('data-ind-row')).join(),
            lines: [...el.querySelectorAll('[data-ind]')].map((e) => e.getAttribute('data-ind')),
            drawn: [...el.querySelectorAll('[data-ind]')].filter((e) => e.getAttribute('d')).length,
            paneH: [...el.querySelectorAll('[data-pane]')].map((g) =>
              Math.round(Number(g.getAttribute('height'))),
            ),
            left: f.left,
            top: f.top,
            bottom: f.bottom,
            firstPane: panes[0]?.top ?? null,
            sel: lc ? { top: lc.top, bottom: lc.bottom } : null,
            h: f.height,
            bad,
          };
        }, S);
      const text = (q) => p.locator(q).evaluate((e) => e.textContent ?? '');
      const look = async (what) => {
        await settle(p);
        const m = await measure(p, w <= 390, TAP);
        const r = await read();
        const bad = [
          ...(m.h > 0 ? [`横 ${m.h}px`] : []),
          ...m.small.map((x) => `当たり<44 ${x}`),
          ...m.clipped.map((x) => `はみ出し ${x}`),
          ...r.bad,
        ];
        if (bad.length > 0) throw new Error(`${tag} ${what}: ${bad.join(' / ')}`);
        states++;
        return r;
      };
      try {
        await open();
        let a = await look('開いた所');
        expectEq(a.ids, 'ema,rsi,stoch,macd', `${tag} 名前の行`);
        expectEq(a.drawn, 8, `${tag} 線の数`);
        await shot('open');
        await barsShowStep(p, { prefix: 'detail', tag, expectEq, look, shot });
        await p.locator('#detail-bars').evaluate((e) => e.scrollIntoView({ block: 'center' }));
        await settle(p);
        a = await look('切り替えを戻した所');
        // 段の所（2 つ目の段の中ほど）を押す
        await p.mouse.click(a.left + 120, a.bottom - 28 - (a.bottom - 28 - a.firstPane) / 2);
        await p.locator('#detail-bars .bars__sel').waitFor({ timeout: 5000 });
        const b = await look('段を押した後');
        if (!(b.sel.bottom >= a.bottom - 30)) throw new Error(`${tag}: 縦線が下の段まで届かない`);
        for (const [i, re] of [
          [0, /5 ?[\d.]+.*25 ?[\d.]+.*75 ?[\d.]+/],
          [1, /RSI 14 ?[\d.]+/],
        ])
          if (!re.test(b.rows[i])) throw new Error(`${tag}: 値が出ない（${b.rows[i]}）`);
        expectEq(
          /RSI [\d.]+、/.test((await p.locator('#detail-bars-indicators').textContent()) ?? ''),
          true,
          `${tag} 読み上げ`,
        );
        await shot('picked');
        // 全画面
        await p.locator('#detail-bars-full').click();
        await p.locator('#detail-bars-fullsheet[open]').waitFor({ timeout: 5000 });
        const full = await look('全画面');
        if (!(full.paneH[0] >= a.paneH[0] && (w === 844 || full.paneH[0] > a.paneH[0])))
          throw new Error(`${tag}: 全画面の段が高くならない（${a.paneH[0]} → ${full.paneH[0]}）`);
        // AC-3: 全画面の 1 段の高さの下限（含み損益の段と合わせて 4 段。#445）
        const least = w === 844 ? 54 : w === 1440 ? 80 : w === 390 ? 70 : 60;
        if (full.paneH[0] < least)
          throw new Error(`${tag}: 全画面の段が ${full.paneH[0]}px（下限 ${least}）`);
        if (theme === 'dark') heights.push(`${w}: ${a.paneH[0]}→${full.paneH[0]}`);
        await shot('full');
        // 全画面の題はどの取引か。指標の設定を図を閉じずに変えられる（色のシートを閉じても設定のシートは開いたまま）
        const title = await text('#detail-bars-fullsheet .sheet__title');
        if (!/ · [LS] の当時のチャート$/.test(title)) throw new Error(`${tag}: 題（${title}）`);
        await p.locator('#detail-bars-tune').click();
        await p.locator('#detail-bars-tunesheet[open]').waitFor({ timeout: 5000 });
        await look('全画面の設定');
        await shot('tune');
        await p.locator('#settings-chart-color-ema1').click();
        await p.locator('#settings-chart-colors[open]').waitFor({ timeout: 5000 });
        await p.keyboard.press('Escape');
        await p.locator('#settings-chart-colors[open]').waitFor({ state: 'hidden', timeout: 5000 });
        expectEq(
          await p.locator('#detail-bars-tunesheet[open]').count(),
          1,
          `${tag} 設定のシートは残る`,
        );
        await p.locator('#settings-chart-ema1').fill('7');
        await p.waitForFunction(
          () =>
            /EMA.*7/.test(
              document.querySelector('#detail-bars-fullsheet [data-ind-row="ema"]')?.textContent ??
                '',
            ),
          null,
          { timeout: 5000 },
        );
        await p.locator('#settings-chart-ema1').fill('5');
        await p.keyboard.press('Escape');
        await p.locator('#detail-bars-tunesheet[open]').waitFor({ state: 'hidden', timeout: 5000 });
        expectEq(
          await p.evaluate(() => document.activeElement?.id),
          'detail-bars-tune',
          `${tag} 設定のボタンへフォーカスが戻る`,
        );
        await p.keyboard.press('Escape');
        await p.locator('#detail-bars-fullsheet[open]').waitFor({ state: 'hidden', timeout: 5000 });
        await settle(p);
        // 時間足の切り替えで計算し直す・足の足りない日足は理由
        const before = await read();
        const tab = (tf) => p.locator(`#detail-bars .bars__frametab[data-frame="${tf}"]`);
        const shown = (tf) =>
          p.waitForFunction(
            ([q, t]) => document.querySelector(q)?.getAttribute('data-timeframe') === t,
            [S, tf],
            { timeout: 8000 },
          );
        await tab('1h').click();
        await shown('1h');
        const hour = await look('1 時間足');
        if (hour.rows.join() === before.rows.join())
          throw new Error(`${tag}: 時間足を替えても値が同じ`);
        await tab('1d').click();
        await shown('1d');
        const day = await look('日足');
        if (!/足不足 \d+\/75本/.test(day.rows[0]))
          throw new Error(`${tag}: 足の足りない理由が無い（${day.rows[0]}）`);
        expectEq(day.drawn, 6, `${tag} 日足の線の数`);
        await shot('1d');
        // 保存した設定で描く
        fake.chartSettings = MINE;
        await open();
        const mine = await look('保存した設定');
        expectEq(mine.ids, 'ema,stoch', `${tag} 出す段`);
        if (!/9\/3\/3/.test(mine.rows[1])) throw new Error(`${tag}: 期間（${mine.rows[1]}）`);
        expectEq(
          await p.locator(`${S} [data-ind="ema1"].ind--pink`).count(),
          1,
          `${tag} 保存した色`,
        );
        // 一目均衡表（#477）
        fake.chartSettings = { ...ICHI, periods: MINE.periods, colors: MINE.colors };
        await open();
        const cloud = await look('一目均衡表');
        expectEq(cloud.ids, 'ema,ichimoku,cloud,rsi,stoch,macd', `${tag} 一目の名前の行`);
        expectEq(cloud.drawn, 13, `${tag} 一目を足した線の数`);
        expectEq(cloud.paneH.join(), a.paneH.join(), `${tag} 一目を出しても段の高さは同じ`);
        if (Math.abs(cloud.h - a.h - 40) > 1.5)
          throw new Error(`${tag}: 一目の名前の行 2 行の分だけ高くない（${a.h} → ${cloud.h}）`);
        const order = await p.evaluate((q) => {
          const el = document.querySelector(q);
          const last = [...el.querySelectorAll('[data-ind^="ichi"], [data-cloud]')].at(-1);
          const after = (sel) =>
            [...el.querySelectorAll(sel)].every(
              (e) => last.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING,
            );
          return ['[data-bar]', '[data-ind="ema1"]', '[data-mark]', '.bars__vline'].map(after);
        }, S);
        expectEq(order.join(), 'true,true,true,true', `${tag} 一目は足・移動平均・印の後ろ`);
        await shot('ichi-open');
        await p.mouse.click(cloud.left + 120, cloud.firstPane - 40);
        await p.locator('#detail-bars .bars__sel').waitFor({ timeout: 5000 });
        const values = await look('一目の足を選んだ所');
        if (
          !/([\d.]+.*){3}/.test(values.rows[1]) ||
          !/^(上昇|下降)の雲.*1.*[\d.]+.*2.*[\d.]+/.test(values.rows[2])
        )
          throw new Error(`${tag}: 一目の値（${values.rows[1]} / ${values.rows[2]}）`);
        expectEq(
          /転換線 [\d.]+、基準線 [\d.]+、.*の雲/.test(
            (await p.locator('#detail-bars-indicators').textContent()) ?? '',
          ),
          true,
          `${tag} 一目の読み上げ`,
        );
        await shot('ichi-picked');
        await p.locator('#detail-bars-full').click();
        await p.locator('#detail-bars-fullsheet[open]').waitFor({ timeout: 5000 });
        const wide = await look('一目の全画面');
        expectEq(
          wide.ids,
          w >= 600 ? 'ema,ichimoku,rsi,stoch,macd' : 'ema,ichimoku,cloud,rsi,stoch,macd',
          `${tag} 全画面の名前の行`,
        );
        await shot('ichi-full');
        await p.keyboard.press('Escape');
        await p.locator('#detail-bars-fullsheet[open]').waitFor({ state: 'hidden', timeout: 5000 });
        await tab('1d').click();
        await shown('1d');
        const dayIchi = await look('一目の日足');
        if (!/足不足|\d+\/77本/.test(dayIchi.rows[2]))
          throw new Error(`${tag}: 先行スパン 2 の足不足（${dayIchi.rows[2]}）`);
        await shot('ichi-1d');
        fake.chartSettings = {
          ...ICHI,
          show: { ...OFF.show, ichimoku: true },
          periods: MINE.periods,
          colors: MINE.colors,
        };
        await open();
        expectEq((await look('一目だけ')).ids, 'ichimoku,cloud', `${tag} 一目だけ`);
        await shot('ichi-only');
        fake.chartSettings = OFF;
        await open();
        const off = await look('すべて出さない');
        expectEq(off.ids, '', `${tag} 出さない`);
        // 足を描く高さは同じ（指標の分だけ図が高い）
        // どちらにも含み損益の段がある（#445）ので、出さない形の高さから価格の高さを戻して比べる
        const price = Math.min(off.h - 54, (off.h * 3 + 36) / 4);
        const plus = 20 + 4 * Math.max(54, (price - 36) / 4) - (off.h - price);
        if (Math.abs(a.h - off.h - plus) > 1.5)
          throw new Error(`${tag}: 図の高さ ${off.h} → ${a.h}（足す分 ${plus}）`);
        await shot('off');
        // 5 つとも消す（#462）: 足・印・LC の線・時刻の帯だけ。3 つの数は残る
        fake.chartSettings = BARE;
        await open();
        const bare = await look('5 つとも消す');
        expectEq([bare.ids, bare.paneH.length].join(), ',0', `${tag} 段が無い`);
        expectEq(await p.locator('[data-pnl-pane], [data-pnl-note]').count(), 0, `${tag} 含み損益`);
        await p
          .locator('#detail-bars-pnl [data-pnl="loss"] .num')
          .first()
          .waitFor({ timeout: 10000 });
        expectEq(await p.locator('#detail-bars-pnl dt').count(), 3, `${tag} 3 つの値`);
        if (Math.abs(bare.h - price) > 1.5)
          throw new Error(`${tag}: 段の無い図の高さ ${bare.h}（足の図 ${price}）`);
        await shot('bare');
        await p.locator('#detail-bars-full').click();
        await p.locator('#detail-bars-fullsheet[open]').waitFor({ timeout: 5000 });
        await look('5 つとも消した全画面');
        expectEq(
          await p
            .locator('.bars__frame :is([data-pnl-pane], [data-pnl-note], [data-pane])')
            .count(),
          0,
          `${tag} 全画面の段`,
        );
        await shot('bare-full');
        expectEq(errors.join(), '', `${tag} ページのエラー`);
      } finally {
        await c.close();
      }
    }
  return `${states} 状態で横 0・当たり 0・はみ出し 0・文字の重なり 0。段の高さ（ページの中 → 全画面）${heights.join('・')}。段を押して選ぶ・縦線・値・時間足・足不足・保存した設定`;
}

/**
 * 答え（T-A18）・編集（T-E14）の全画面から開く「指標の設定」: 期間を打って Enter を押しても取引を保存しない（取引への要求 0・画面と
 * シートはそのまま・奥の欄を「足りない」にしない）。設定は保存され、奥の図も変わる。ブラウザの戻るは設定のシートだけを閉じる。
 * キーボードの印の無い PC の幅も見る。--shots は <画面>-tune
 */
export async function barsTuneStep(kit, { prefix, trade, url }) {
  const { browser, base, signedIn, expectEq } = kit;
  const FULL = `#${prefix}-bars-fullsheet`;
  const TUNE = `#${prefix}-bars-tunesheet`;
  let n = 0;
  for (const [w, h, theme] of [
    [360, 780, 'dark'],
    [360, 780, 'light'],
    [740, 360, 'dark'],
    [844, 390, 'dark'],
    [1440, 900, 'dark'],
  ]) {
    const tag = `${prefix} 指標の設定 ${w}×${h} ${theme}`;
    const c = await browser.newContext({
      viewport: { width: w, height: h },
      storageState: signedIn,
    });
    await setupContext(c, theme);
    const now = { ...trade, id: 'tune-now', bars: frameSummaryOf(frameDocOf('4h')) };
    const fake = await installFakeApi(c, {
      trades: [...REVIEW_S1, now],
      bars: { 'tune-now': frameDocOf('4h') },
    });
    const p = await c.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const open = (q) => p.locator(`${q}[open]`).waitFor({ timeout: 8000 });
    try {
      await p.goto(`${base}${url('tune-now')}`);
      await p.locator(`#${prefix}-bars-surface`).waitFor({ timeout: 15000 });
      const noPnl = async (what) =>
        expectEq(
          await p.locator(`[data-pnl-pane], #${prefix}-bars-pnl`).count(),
          0,
          `${tag} ${what}に含み損益を出さない（#445）`,
        );
      await noPnl('画面');
      await settle(p);
      const look = async (what) => {
        await settle(p);
        const m = await measure(p, w <= 390, TAP);
        const bad = [
          ...(m.h > 0 ? [`横 ${m.h}px`] : []),
          ...m.small.map((x) => `当たり<44 ${x}`),
          ...m.clipped.map((x) => `はみ出し ${x}`),
        ];
        if (bad.length > 0) throw new Error(`${tag} ${what}: ${bad.join(' / ')}`);
      };
      const shot = async (slug) => {
        await settle(p);
        if (opts.shots)
          await p.screenshot({
            path: join(opts.shots, `${w}x${h}-${theme}-${prefix}-${slug}.png`),
          });
      };
      await p.locator(`#${prefix}-bars`).evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await shot('head');
      await barsShowStep(p, { prefix, tag, expectEq, look, shot });
      await p.locator(`#${prefix}-bars-full`).click();
      await open(FULL);
      await settle(p);
      await noPnl('全画面');
      if (opts.shots)
        await p.screenshot({
          path: join(opts.shots, `${w}x${h}-${theme}-${prefix}-tune-under.png`),
        });
      await p.locator(`#${prefix}-bars-tune`).click();
      await open(TUNE);
      const at = p.url();
      const invalid = await p.locator('form [aria-invalid="true"]').count();
      const field = p.locator('#settings-chart-rsi');
      await field.fill('9');
      await field.press('Enter');
      await p.waitForFunction(
        (q) => /RSI 9/.test(document.querySelector(`${q} [data-ind-row="rsi"]`)?.textContent ?? ''),
        FULL,
        { timeout: 5000 },
      );
      for (let i = 0; i < 50 && fake.chartSettings?.periods.rsi !== 9; i++)
        await p.waitForTimeout(100);
      expectEq(fake.chartSettings?.periods.rsi, 9, `${tag} 設定の保存`);
      expectEq(
        fake.writes.map((x) => x.key).filter((k) => k !== 'PUT /api/settings/chart').length,
        0,
        `${tag} Enter で取引を保存しない`,
      );
      expectEq(p.url(), at, `${tag} 画面はそのまま`);
      expectEq(
        await p.locator('form [aria-invalid="true"]').count(),
        invalid,
        `${tag} 奥の欄を足りないにしない`,
      );
      await look('全画面の設定');
      await shot('tune');
      await p.goBack();
      await p.locator(`${TUNE}[open]`).waitFor({ state: 'hidden', timeout: 5000 });
      expectEq(await p.locator(`${FULL}[open]`).count(), 1, `${tag} 戻るは設定だけを閉じる`);
      expectEq(errors.join(), '', `${tag} ページのエラー`);
      n++;
    } finally {
      await c.close();
    }
  }
  return `${n} 幅で、期間を打って Enter → 取引への要求 0・設定は保存・戻るで設定のシートだけ閉じる`;
}
