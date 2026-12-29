// 先物・オプションの取引を日経225 の値で描いた当時のチャートの手順（#443・設計書 C137）。取引の詳細（D443）と答えの画面（A443）が
// 同じものを使う。先物（価格に印）・足つきのオプションで原資産の価格あり / なし（なし = 時刻の縦線だけ）・足を持たないオプション
// （縦線だけ・LC の線と LC に入れる操作なし）で、見出しに値の出どころを出さず（#462）、「i」が取引そのものの値ではないと言い、横 0・当たり 0・
// はみ出し 0。値は架空。--shots は <画面>-index-future / -future-picked / -option / -nounder / -far / -premium と -info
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
};

export async function barsIndexStep(kit, { prefix, trade, url }) {
  const { browser, base, signedIn, expectEq } = kit;
  const SEC = `#${prefix}-bars`;
  const answer = prefix === 'answer';
  const seen = [];
  const doc = { ...frameDocOf('4h'), symbol: 'xyz:JP225' };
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
  };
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
        bars: frameSummaryOf(doc),
      };
    });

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
        trades: [...REVIEW_S1, ...trades],
        bars: Object.fromEntries(trades.map((t) => [t.id, doc])),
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
        for (const k of Object.keys(records)) {
          const tag = `${prefix} ${w}×${h} ${theme} ${k}`;
          await p.goto(`${base}${url(`ix-${k}`)}`);
          await p.locator(`${SEC}-surface`).waitFor({ timeout: 15000 });
          await settle(p);
          expectEq(
            ((await p.locator(`${SEC} .bars__head`).textContent()) ?? '').trim(),
            '当時のチャート',
            `${tag} 見出し`,
          );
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
            answer && k !== 'premium' ? 1 : 0,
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
          seen.push(tag);
          if (k !== 'future' && k !== 'premium') continue;
          await p.locator(`${SEC} .bars__head button`).first().click();
          await p.locator('dialog[open]').waitFor({ timeout: 5000 });
          await settle(p);
          const body = (await p.locator('dialog[open]').textContent()) ?? '';
          const want =
            k === 'future' ? '先物そのものの値ではない' : 'オプションの価格ではありません';
          if (!body.includes('日経225 の値で') || !body.includes(want))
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
  return `${seen.length} 状態で横 0・当たり 0・はみ出し 0。見出しは「当時のチャート」だけ・原資産の価格の無い取引と足を持たないオプションは縦線だけ・足を持たないオプションは LC の線と LC に入れる操作なし`;
}
