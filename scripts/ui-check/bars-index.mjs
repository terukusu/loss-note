// 先物・オプションの取引を日経225 の値で描いた当時のチャートの手順（#443・設計書 C137）。取引の詳細（D443）と答えの画面（A443）が
// 同じものを使う。先物（価格に印）・足つきのオプションで原資産の価格あり / なし（なし = 時刻の縦線だけ）・足を持たないオプション
// （縦線だけ・LC の線と LC に入れる操作なし）で、見出しに値の出どころを出さず（#462。日経平均VI の先物だけは題で「日経225」と言う）、「i」が取引そのものの値ではないと言い、横 0・当たり 0・
// はみ出し 0。日経平均VI の先物（#469・C143）: 縦線だけ・LC に入れる操作なし・含み損益は値も段も出さず理由の 1 行・短い足を頼まない。
// 日経225 の IV の足（#484・C148）は、題・目盛りと読み出しの %・「i」が違い、ほかは同じ。値は架空。--shots は <画面>-index-future / -future-picked / -option / -nounder / -far / -premium / -vi / -vi-1h / -iv / -iv-1h と -info
import { join } from 'node:path';
import { measure, opts, settle, setupContext, TAP, THEMES } from './base.mjs';
import {
  FAKE_OPT_QRV,
  frameDocOf,
  frameSummaryOf,
  installFakeApi,
  PENDING_NO_UNDERLYING,
  REVIEW_S1,
} from './fixtures.mjs';

const TITLES = {
  future: 'future',
  option: 'option',
  nounder: 'option',
  far: 'option',
  premium: 'option',
  vi: 'future',
  iv: 'future',
};
const VI_REASON = '日経平均VI 先物の価格の取得元が無いため、利用できません';

export async function barsIndexStep(kit, { prefix, trade, url }) {
  const { browser, base, signedIn, expectEq } = kit;
  const SEC = `#${prefix}-bars`;
  const answer = prefix === 'answer';
  const seen = [];
  const doc = { ...frameDocOf('4h'), symbol: 'xyz:JP225' };
  /** 日経225 の IV の足（架空の値。20% 前後） */
  const ivDocOf = (tf) => {
    const d = frameDocOf(tf, { source: 'BigQuery' });
    const mid = d.bars[Math.floor(d.bars.length / 2)].close;
    const iv = (v) => Math.round((22 + (v - mid) * 0.4) * 100) / 100;
    const bars = d.bars.map((b) => ({
      time: b.time,
      open: iv(b.open),
      high: iv(b.high),
      low: iv(b.low),
      close: iv(b.close),
    }));
    return { ...d, symbol: 'N225-IV30', bars };
  };
  const ivDoc = ivDocOf('4h');
  const { bars: _b, ...plain } = trade;
  const rec = plain.record;
  const legs = PENDING_NO_UNDERLYING.record.legs.map((l) => ({
    ...l,
    entry: { ...l.entry, time: rec.entries[0].time },
    exit: { ...l.exit, time: rec.exit.time },
  }));
  const noPrice = ({ price: _p, ...rest }) => rest;
  const records = {
    future: rec,
    option: { ...rec, legs, entries: [{ ...rec.entries[0], quantity: 1 }] },
    nounder: {
      ...rec,
      side: undefined,
      lc: undefined,
      legs,
      entries: [{ ...noPrice(rec.entries[0]), quantity: 1 }],
      exit: noPrice(rec.exit),
    },
    // 原資産の価格の桁違い: 足をつぶさず、縦線だけと 1 行
    far: {
      ...rec,
      legs,
      entries: [{ ...rec.entries[0], price: 1000, quantity: 1 }],
      exit: { ...rec.exit, price: 1010 },
      ...(rec.lc === undefined ? {} : { lc: 990 }),
    },
    premium: {
      ...rec,
      entries: [{ ...rec.entries[0], price: 3 }],
      exit: { ...rec.exit, price: 5 },
      ...(rec.lc === undefined ? {} : { lc: 2 }),
    },
    vi: {
      ...rec,
      entries: [{ ...rec.entries[0], price: 24.5, quantity: 1 }],
      exit: { ...rec.exit, price: 26 },
      ...(rec.lc === undefined ? {} : { lc: 23 }),
    },
  };
  records.iv = records.vi;
  const trades = Object.entries(records)
    // 原資産の価格の無い取引は振り返り待ちだけ（C108）
    .map(([k, record], i) => {
      const pending = k === 'nounder' && !answer;
      const base0 = pending ? PENDING_NO_UNDERLYING : plain;
      const clean = Object.fromEntries(
        Object.entries(
          pending
            ? {
                ...PENDING_NO_UNDERLYING.record,
                legs,
                entries: record.entries,
                exit: { ...PENDING_NO_UNDERLYING.record.exit, time: rec.exit.time },
              }
            : { ...record, ...(record.legs ? { instrumentId: FAKE_OPT_QRV.id } : {}) },
        ).filter(([, v]) => v !== undefined),
      );
      return {
        ...base0,
        id: `ix-${k}`,
        createdAt: plain.createdAt + i,
        snapshot: {
          ...plain.snapshot,
          instrument: { ...plain.snapshot.instrument, productForm: TITLES[k] },
        },
        record: clean,
        bars: frameSummaryOf(k === 'iv' ? ivDoc : doc),
        ...(k === 'vi'
          ? { chartProxy: 'nikkeivi' }
          : k === 'iv'
            ? { chartProxy: 'nikkeiviIv' }
            : {}),
      };
    });

  for (const [w, h] of [
    [360, 780],
    [390, 844],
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
        trades: [...REVIEW_S1, ...trades],
        bars: Object.fromEntries(trades.map((t) => [t.id, t.id === 'ix-iv' ? ivDoc : doc])),
        frames: {
          'ix-vi': {
            docs: {},
            make: (tf) => ({ doc: { ...frameDocOf(tf), symbol: 'xyz:JP225' } }),
          },
          'ix-iv': { docs: {}, make: (tf) => ({ doc: ivDocOf(tf) }) },
        },
      });
      fake.instruments = [...fake.instruments, FAKE_OPT_QRV];
      const p = await c.newPage();
      const errors = [];
      p.on('pageerror', (e) => errors.push(e.message));
      const shot = async (slug) => {
        if (opts.shots)
          await p.screenshot({
            path: join(opts.shots, `${w}x${h}-${theme}-${prefix}-index-${slug}.png`),
          });
      };
      try {
        // 390 は題の長い日経平均VI だけ
        for (const k of Object.keys(records).filter((x) => w !== 390 || x === 'vi' || x === 'iv')) {
          const viFuture = k === 'vi' || k === 'iv';
          const title = k === 'iv' ? 'チャート（日経225 の IV）' : 'チャート（日経225）';
          const tag = `${prefix} ${w}×${h} ${theme} ${k}`;
          await p.goto(`${base}${url(`ix-${k}`)}`);
          await p.locator(`${SEC}-surface`).waitFor({ timeout: 15000 });
          await settle(p);
          expectEq(
            ((await p.locator(`${SEC} .bars__head`).textContent()) ?? '').trim(),
            viFuture ? title : '当時のチャート',
            `${tag} 見出し`,
          );
          if (viFuture) {
            const row = await p.locator(`${SEC} .bars__head`).evaluate((e) => ({
              over: e.scrollWidth - e.clientWidth,
              title: e.querySelector('.bars__title').getClientRects().length,
              h: e.querySelector('.bars__title').getBoundingClientRect().height,
            }));
            if (row.over > 0 || row.h > 30)
              throw new Error(`${tag} 見出しの行: ${JSON.stringify(row)}`);
          }
          const priced = k === 'future' || k === 'option';
          expectEq((await p.locator(`${SEC} .bars__tri`).count()) > 0, priced, `${tag} 価格の印`);
          expectEq((await p.locator(`${SEC} .bars__vline`).count()) > 0, true, `${tag} 縦線`);
          expectEq(
            await p.locator(`${SEC} .bars__lc`).count(),
            priced && !answer ? 1 : 0,
            `${tag} LC の線`,
          );
          expectEq(
            await p.locator(`${SEC}.bars--pick`).count(),
            answer && k !== 'premium' && !viFuture ? 1 : 0,
            `${tag} LC に入れる操作`,
          );
          expectEq(
            ((await p.locator(`${SEC} .bars__card`).textContent()) ?? '').includes(
              '記録した原資産の価格が日経225 の値と離れています',
            ),
            k === 'far',
            `${tag} 離れた価格の 1 行`,
          );
          // 指標は足から計算するので、時刻だけの図・離れた価格の図にも出る（#446）
          for (const name of ['RSI', 'ストキャス', 'MACD'])
            expectEq(
              (
                (await p
                  .locator(`${SEC}-surface`)
                  .locator('xpath=ancestor-or-self::*[contains(@class,"bars__frame")]')
                  .textContent()) ?? ''
              ).includes(name),
              true,
              `${tag} 指標の段 ${name}`,
            );
          // 足がつぶれない: 足の上端から下端までの広がり
          const spread = await p.locator(`${SEC} .bars__wick`).evaluateAll((els) => {
            const r = els.map((e) => e.getBoundingClientRect());
            return Math.max(...r.map((x) => x.bottom)) - Math.min(...r.map((x) => x.top));
          });
          if (spread < 60) throw new Error(`${tag} 足がつぶれた: ${spread}px`);
          if (!priced) expectEq(await p.locator(`${SEC} .bars__band`).count(), 0, `${tag} 帯`);
          const m = await measure(p, w <= 390, TAP);
          const bad = [
            ...(m.h > 0 ? [`横 ${m.h}px`] : []),
            ...m.small.map((x) => `当たり<44 ${x}`),
            ...m.clipped.map((x) => `はみ出し ${x}`),
          ];
          if (bad.length > 0) throw new Error(`${tag}: ${bad.join(' / ')}`);
          await p
            .locator(SEC)
            .evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
          await settle(p);
          await shot(k);
          if (answer && k === 'future') {
            await p.locator(`${SEC}-surface`).focus();
            await p.keyboard.press('Enter');
            await settle(p);
            const said = (await p.locator(`${SEC}-status`).textContent()) ?? '';
            if (!said.includes('（日経225 の値）を LC に入れました'))
              throw new Error(`${tag} 選んだ後の文: ${said}`);
            await shot('future-picked');
          }
          if (viFuture) {
            const units = await p.locator(`${SEC} .bars__price:not(.ind__tick)`).allTextContents();
            expectEq(units.length > 1, true, `${tag} 目盛り`);
            expectEq(
              units.every((x) => x.endsWith('%') === (k === 'iv')),
              true,
              `${tag} 目盛りの単位 ${units}`,
            );
            const noPnl = async (what) => {
              expectEq(
                await p.locator('[data-pnl-pane], [data-pnl-row], [data-pnl]').count(),
                0,
                `${tag} ${what} 含み損益`,
              );
              const text = (await p.locator(SEC).textContent()) ?? '';
              expectEq(
                text.split(VI_REASON).length - 1,
                answer ? 0 : 1,
                `${tag} ${what} 理由の 1 行`,
              );
            };
            const puts = () => fake.framePuts.filter((x) => x.id === `ix-${k}`).length;
            await p.waitForTimeout(700);
            await noPnl('4 時間足');
            expectEq(puts(), 0, `${tag} 含み損益のための足の要求`);
            const lc = answer ? await p.locator('#record-lc').inputValue() : null;
            await p.locator(`${SEC}-surface`).focus();
            await p.keyboard.press('Enter');
            const box = await p.locator(`${SEC}-surface`).boundingBox();
            await p.locator(`${SEC}-surface`).click({ position: { x: box.width / 3, y: 60 } });
            await settle(p);
            if (answer)
              expectEq(await p.locator('#record-lc').inputValue(), lc, `${tag} 押した後の LC`);
            if (k === 'iv' && !answer) {
              const read = (await p.locator(`${SEC} .bars__readout`).textContent()) ?? '';
              expectEq((read.match(/[0-9]%/g) ?? []).length >= 2, true, `${tag} 読み出し ${read}`);
              await shot('iv-picked');
            }
            await p.locator(`${SEC} .bars__frametab[data-frame="1h"]`).click();
            await p.locator(`${SEC}-surface[data-timeframe="1h"]`).waitFor({ timeout: 8000 });
            await settle(p);
            await p.waitForTimeout(400);
            await noPnl('1 時間足');
            expectEq(puts(), 1, `${tag} 選んだ時間足だけの要求`);
            expectEq(
              await p.locator(`${SEC} :is(.bars__tri, .bars__lc, .bars__band)`).count(),
              0,
              `${tag} 1 時間足の価格の印`,
            );
            await shot(`${k}-1h`);
            await p.locator(`${SEC}-full`).click();
            await p.locator(`${SEC}-fullsheet[open]`).waitFor({ timeout: 5000 });
            await settle(p);
            const full = (await p.locator(`${SEC}-fullsheet .sheet__title`).textContent()) ?? '';
            expectEq(full.startsWith(`${title} · `), true, `${tag} 全画面の題 ${full}`);
            await shot(`${k}-full`);
            expectEq(
              await p
                .locator(
                  '.bars--full :is([data-pnl-pane], [data-pnl-row], [data-pnl-note], .bars__tri, .bars__lc)',
                )
                .count(),
              0,
              `${tag} 全画面`,
            );
            await p.keyboard.press('Escape');
            await p.locator(`${SEC}-fullsheet[open]`).waitFor({ state: 'hidden', timeout: 5000 });
            await p.waitForFunction(() => !history.state?.back, null, { timeout: 5000 });
            await settle(p);
          }
          seen.push(tag);
          if (k !== 'future' && k !== 'premium' && !viFuture) continue;
          await p.locator(`${SEC} .bars__head button`).first().click();
          await p.locator('dialog[open]').waitFor({ timeout: 5000 });
          await settle(p);
          const body = (await p.locator('dialog[open]').textContent()) ?? '';
          const want =
            k === 'future'
              ? '先物そのものの値ではない'
              : k === 'iv'
                ? '上がり下がりの向きは近い'
                : k === 'vi'
                  ? '日経平均VI の値ではありません'
                  : 'オプションの価格ではありません';
          if (
            !body.includes(
              k === 'iv'
                ? '日経225 のオプションの価格から計算した IV'
                : k === 'vi'
                  ? '日経225 の値動きで'
                  : '日経225 の値で',
            ) ||
            !body.includes(want)
          )
            throw new Error(`${tag} 「i」: ${body}`);
          await shot(`${k}-info`);
        }
        expectEq(
          errors.length,
          0,
          `${prefix} ${w}×${h} ${theme} ページのエラー ${errors[0] ?? ''}`,
        );
      } finally {
        await c.close();
      }
    }
  return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。見出しは「当時のチャート」だけ・原資産の価格の無い取引と足を持たないオプションは縦線だけ・足を持たないオプションと日経平均VI の先物は LC の線と LC に入れる操作なし・日経平均VI の含み損益は理由だけ`;
}
