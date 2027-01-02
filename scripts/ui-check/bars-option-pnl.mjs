// オプションのポジションの保有中の含み損益（#445・設計書 C138・AC-7〜AC-9）の手順。取引の詳細の単位の T-D11 が使う。値は架空。
// - API の印 optionPrices のある取引だけに段と行が出る。気配を頼むのは 1 回。おおよその印は付けず「i」で言う（#479）
// - 計算の前後・時間足の切り替えで、カードの高さと最大が変わらない
// - 取得元の無い環境・対象外の銘柄（#463）は、段なしで理由の 1 行だけ・要求 0 回。1 日の上限・週次の限月も理由の 1 行
// - 足ごとのプレミアムの推移（#464・C142）: 足 2 本・4 本（限月 2 つ）・同じ契約 5 本で、はみ出しと札の重なり 0・押す / ← → で値・読む前後で高さが同じ・
//   出せないときの理由は 1 回だけ
// --shots は detail-optpnl-open / -full / -budget / -nosource / -premium / -premium-picked / -premium4 / -premium-split
import { join } from 'node:path';
import { crossByTouch } from './bars-cross.mjs';
import { measure, opts, settle, setupContext, TAP } from './base.mjs';
import {
  FAKE_OPT_QRV,
  frameDocOf,
  frameSummaryOf,
  installFakeApi,
  REVIEW_S1,
} from './fixtures.mjs';

const HOUR = 3600000;

export async function barsOptionPnlStep(kit, { trade }) {
  const { browser, base, signedIn, expectEq } = kit;
  const ROW = '#detail-bars-pnl';
  const entry = trade.record.entries[0].time;
  const exit = entry + 30 * HOUR + 60000;
  // SQ が決済の後になる月（翌々月）
  const d = new Date(entry);
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 2, 1));
  const month = next.toISOString().slice(0, 7);
  const leg = (id, strike, side, a, b, contractMonth) => ({
    id,
    optionType: 'P',
    contractMonth,
    strike,
    side,
    quantity: 1,
    entry: { price: a, time: entry },
    exit: { price: b, time: exit, kind: 'closed' },
  });
  const make = (id, over = {}, m = month) => ({
    ...trade,
    id,
    bars: frameSummaryOf(frameDocOf('4h')),
    optionPrices: true,
    record: {
      ...trade.record,
      instrumentId: FAKE_OPT_QRV.id,
      statementPnlYen: undefined,
      fees: [],
      lcLossPlanYen: 50000,
      exit: { ...trade.record.exit, time: exit },
      legs: [leg('l1', 37000, 'buy', 260, 210, m), leg('l2', 36000, 'sell', 130, 100, m)],
    },
    snapshot: {
      ...trade.snapshot,
      instrument: { ...trade.snapshot.instrument, multiplier: 1000, productForm: 'option' },
    },
    ...over,
  });
  const first = Math.ceil(entry / HOUR) * HOUR;
  // 10〜13 時間目は片方の気配が無い（線が切れる）
  const times = Array.from({ length: 30 }, (_, i) => first + i * HOUR - 1000);
  const points = (at, skip = false) =>
    times.map((time, i) => ({ time, mid: at(i) })).filter((_, i) => !(skip && i >= 10 && i < 13));
  const body = {
    times,
    legs: [
      { id: 'l1', points: points((i) => 260 + 90 * Math.sin(i / 4)) },
      { id: 'l2', points: points((i) => 130 + 30 * Math.sin(i / 4), true) },
    ],
  };
  // 4 本: 限月 2 つ・売りと買い・P と C
  const nextMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 3, 1))
    .toISOString()
    .slice(0, 7);
  const four = [
    leg('l1', 37000, 'buy', 260, 210, month),
    leg('l2', 36000, 'sell', 130, 100, month),
    leg('l3', 36000, 'buy', 145, 120, nextMonth),
    { ...leg('l4', 41000, 'sell', 12, 6, month), optionType: 'C' },
  ];
  const fourBody = {
    times,
    legs: [
      ...body.legs,
      { id: 'l3', points: points((i) => 145 + 25 * Math.sin(i / 4)) },
      { id: 'l4', points: points((i) => 12 - i * 0.2) },
    ],
  };
  // 同じ契約の分割の約定 5 本（値段がすべて違う）→ 線 1 本・平均の 1 行
  const split = [130, 150, 142, 160, 155].map((a, i) =>
    leg(`l${i + 1}`, 36000, 'sell', a, 100 - 5 * i, month),
  );
  const splitBody = { times, legs: split.map((l) => ({ ...body.legs[1], id: l.id })) };
  let states = 0;
  for (const [w, h, theme] of [
    [360, 780, 'light'],
    [390, 844, 'dark'],
    [844, 390, 'dark'],
    [1440, 900, 'light'],
  ]) {
    const touch = w < 1024;
    const tag = `オプションの含み損益 ${w}×${h} ${theme}`;
    const c = await browser.newContext({
      viewport: { width: w, height: h },
      storageState: signedIn,
      hasTouch: touch,
    });
    await setupContext(c, theme);
    let release = () => {};
    const held = new Promise((r) => {
      release = r;
    });
    const trades = [
      make('opt-now'),
      make('opt-four', { record: { ...make('x').record, legs: four } }),
      make('opt-split', { record: { ...make('x').record, legs: split } }),
      make('opt-nosource', { optionPrices: 'noSource' }),
      make('opt-nottarget', { optionPrices: 'notTarget' }),
      make('opt-budget'),
      make('opt-week', {}, `${month}-28`),
    ];
    const fake = await installFakeApi(c, {
      trades: [...REVIEW_S1, ...trades],
      bars: Object.fromEntries(trades.map((t) => [t.id, frameDocOf('4h')])),
      frames: Object.fromEntries(trades.map((t) => [t.id, { docs: { '1h': frameDocOf('1h') } }])),
      optionPrices: {
        'opt-now': async () => {
          await held;
          return { status: 200, body };
        },
        'opt-four': () => ({ status: 200, body: fourBody }),
        'opt-split': () => ({ status: 200, body: splitBody }),
        'opt-budget': () => ({ status: 429, body: { error: 'budget' } }),
      },
    });
    const p = await c.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const shot = async (slug) => {
      if (opts.shots)
        await p.screenshot({
          path: join(opts.shots, `${w}x${h}-${theme}-detail-optpnl-${slug}.png`),
        });
    };
    const look = async (what) => {
      await settle(p);
      const m = await measure(p, w <= 390, TAP);
      const cut = await p.evaluate(() =>
        [...document.querySelectorAll('#detail-bars-pnl .pnl__item')]
          .filter((x) => x.scrollWidth > x.clientWidth + 1)
          .map((x) => x.textContent ?? ''),
      );
      const bad = [
        ...(m.h > 0 ? [`横 ${m.h}px`] : []),
        ...m.small.map((x) => `当たり<44 ${x}`),
        ...[...m.clipped, ...cut].map((x) => `はみ出し ${x}`),
      ];
      if (bad.length > 0) throw new Error(`${tag} ${what}: ${bad.join(' / ')}`);
      states++;
    };
    const open = async (id) => {
      await p.goto(`${base}/trades/${id}`);
      await p.locator('#detail-bars-surface').waitFor({ timeout: 15000 });
      await settle(p);
    };
    const rowText = () => p.locator(ROW).evaluate((e) => e.textContent ?? '');
    const PREM = '#detail-bars-pnl-premium';
    /** 図の札・時刻・行の重なりとはみ出し */
    const premium = async (what, lines) => {
      await p.locator(PREM).evaluate((e) => e.scrollIntoView({ block: 'end' }));
      await look(what);
      const m = await p.evaluate((sel) => {
        const root = document.querySelector(sel);
        const box = root.getBoundingClientRect();
        const texts = [
          ...root.querySelectorAll(
            '.prem__tag, .prem__tick, .prem__ends span, .prem__name, .prem__value',
          ),
        ].map((e) => ({ t: e.textContent, r: e.getBoundingClientRect() }));
        const hit = (a, b) =>
          a.left < b.right - 0.5 &&
          b.left < a.right - 0.5 &&
          a.top < b.bottom - 0.5 &&
          b.top < a.bottom - 0.5;
        // 札の文字は 12px・間は 16px。枠の高さは書体の行の高さなので、縦は 2px ずつ縮めて比べる
        const slim = (r) => ({
          left: r.left,
          right: r.right,
          top: r.top + 2,
          bottom: r.bottom - 2,
        });
        return {
          lines: root.querySelectorAll('[data-premium-line]').length,
          title: root.querySelector('.pnl__title').getBoundingClientRect().height,
          out: texts
            .filter((x) => x.r.left < box.left - 0.5 || x.r.right > box.right + 0.5)
            .map((x) => x.t),
          over: texts.flatMap((a, i) =>
            texts
              .slice(i + 1)
              .filter((b) => hit(slim(a.r), slim(b.r)))
              .map((b) => `${a.t}×${b.t}`),
          ),
        };
      }, PREM);
      if (m.title > 30) throw new Error(`${tag}: ${what} の題が 1 行でない（${m.title}）`);
      expectEq(m.lines, lines, `${tag} ${what} の線`);
      expectEq([...m.out, ...m.over].join(), '', `${tag} ${what} のはみ出し・重なり`);
    };
    const cardH = () =>
      p.locator('#detail-bars').evaluate((e) => Math.round(e.getBoundingClientRect().height));
    try {
      await open('opt-now');
      await p.locator(ROW).evaluate((e) => e.scrollIntoView({ block: 'end' }));
      await look('読む前');
      const before = await cardH();
      release();
      await p.locator(`${ROW} [data-pnl="loss"] .num`).first().waitFor({ timeout: 10000 });
      await look('読んだ後');
      // 読む前は値の下の行（金額・時刻）が無くても、場所を取ってある
      expectEq(await cardH(), before, `${tag} 高さ`);
      const text = await rowText();
      if (!/最大の含み損.*R.*最大の含み益.*決済.*−0\.4R/.test(text))
        throw new Error(`${tag}: 値の行（${text}）`);
      const name = await p.evaluate(
        () => document.querySelector('[data-pnl-row]')?.textContent ?? '',
      );
      if (!name.includes('含み損益（プレミアム）') || /約|おおよそ/.test(name))
        throw new Error(`${tag}: 名前の行（${name}）`);
      if (!text.includes('保有中の含み損益（プレミアムから計算）'))
        throw new Error(`${tag}: 題（${text}）`);
      // 題は 1 行・段の名前の行は目盛りに重ならない
      const fit = await p.evaluate(() => {
        const t = document.querySelector('#detail-bars-pnl .pnl__title');
        const row = document.querySelector('#detail-bars [data-pnl-row]');
        const right = Math.max(
          ...[...row.querySelectorAll('text:not(.ind__tick)')].map(
            (e) => e.getBoundingClientRect().right,
          ),
        );
        const ticks = [...row.querySelectorAll('.ind__tick')].map(
          (e) => e.getBoundingClientRect().left,
        );
        return { title: t.getBoundingClientRect().height, right, tick: Math.min(...ticks) };
      });
      if (fit.title > 30 || fit.right > fit.tick)
        throw new Error(`${tag}: 題か段の名前の行が収まらない（${JSON.stringify(fit)}）`);
      await shot('open');
      await premium('プレミアム 2 本', 2);
      await shot('premium');
      const rows = () =>
        p
          .locator(`${PREM} .prem__value`)
          .evaluateAll((all) => all.map((e) => e.textContent).join());
      expectEq(await rows(), '260 → 210,130 → 100', `${tag} プレミアムの行`);
      const boxNow = await p.locator(`${PREM}-surface`).boundingBox();
      const spot = { x: boxNow.width * 0.6, y: 40 };
      if (touch) {
        await p.locator(`${PREM}-surface`).scrollIntoViewIfNeeded();
        await crossByTouch(p, {
          surface: `${PREM}-surface`,
          line: `${PREM} .prem__cross`,
          ...spot,
          value: () => p.locator(`${PREM} .prem__when`).textContent(),
          tag,
        });
      }
      await p.locator(`${PREM}-surface`).click({ position: spot });
      await premium('プレミアムを押した', 2);
      if (!/^[\d.,]+,[\d.,]+$/.test(await rows()))
        throw new Error(`${tag}: 押した値（${await rows()}）`);
      await shot('premium-picked');
      const said = () => p.locator(`${PREM}-status`).textContent();
      const first = await said();
      await p.keyboard.press('ArrowRight');
      await p.waitForFunction(
        ([sel, was]) => document.querySelector(sel)?.textContent !== was,
        [`${PREM}-status`, first],
        { timeout: 3000 },
      );
      if (!(await said()).includes('買い 1 · P 37,000 '))
        throw new Error(`${tag}: 読み上げ（${await said()}）`);
      expectEq(await cardH(), before, `${tag} 選んだ後の高さ`);
      // 時間足を替えても最大は同じ・頼み直さない。1 時間足では気配の無い所で線が切れる
      await p.locator('#detail-bars .bars__frametab[data-frame="1h"]').click();
      await p.waitForFunction(
        () =>
          document.querySelector('#detail-bars-surface')?.getAttribute('data-timeframe') === '1h',
        null,
        { timeout: 8000 },
      );
      await look('1 時間足');
      expectEq(await rowText(), text, `${tag} 1 時間足の最大`);
      const parts = await p.evaluate(
        () => (document.querySelector('.pnl__line')?.getAttribute('d') ?? '').split('M').length - 1,
      );
      expectEq(parts, 2, `${tag} 線の切れ目`);
      expectEq(fake.priceGets.join(), 'opt-now', `${tag} 気配の要求`);
      expectEq(fake.framePuts.length, 0, `${tag} 足の要求`);
      await p.locator('#detail-bars-full').click();
      await p.locator('#detail-bars-fullsheet[open]').waitFor({ timeout: 5000 });
      await look('全画面');
      const full = await p.evaluate(() => ({
        panes: document.querySelectorAll('.bars--full [data-pnl-pane]').length,
        t: document.querySelector('.bars--full :is([data-pnl-note], [data-pnl-row])')?.textContent,
      }));
      expectEq(full.panes, h < 500 ? 0 : 1, `${tag} 全画面の段`);
      if (!full.t?.includes('含み損益（プレミアム）') || /約|おおよそ/.test(full.t))
        throw new Error(`${tag}: 全画面の 1 行（${full.t}）`);
      await shot('full');
      await p.keyboard.press('Escape');
      await p.locator('#detail-bars-fullsheet[open]').waitFor({ state: 'hidden', timeout: 5000 });
      // 閉じるときの「戻る」が終わってから次を開く（途中だと移動が取り消される）
      await p.waitForFunction(() => !history.state?.back, null, { timeout: 5000 });
      await p.waitForTimeout(300);
      await open('opt-four');
      await p.locator(`${PREM} .prem__plot`).waitFor({ timeout: 8000 });
      await premium('プレミアム 4 本', 4);
      await shot('premium4');
      await open('opt-split');
      await p.locator(`${PREM} .prem__plot`).waitFor({ timeout: 8000 });
      await premium('プレミアム 同じ契約 5 本', 1);
      expectEq(await rows(), '平均 147.4 → 90', `${tag} 同じ契約の行`);
      const table = await p.locator('#detail-legs, .legtable').first().textContent();
      for (const l of split)
        if (!table.includes(String(l.entry.price)) || !table.includes(String(l.exit.price)))
          throw new Error(`${tag}: 足の表に ${l.entry.price} → ${l.exit.price} が無い`);
      await shot('premium-split');
      // 取得元の無い環境・対象外の銘柄（#463）: 段なし・理由の 1 行・頼まない
      for (const [id, want] of [
        ['opt-nosource', 'オプション価格の取得元が無いため、利用できません'],
        ['opt-nottarget', 'この銘柄のオプション価格には対応していません'],
      ]) {
        await open(id);
        await p.locator(`${ROW} .pnl__reason`).waitFor({ timeout: 8000 });
        await p.waitForTimeout(700);
        await p.locator(ROW).evaluate((e) => e.scrollIntoView({ block: 'end' }));
        await look(id);
        expectEq(await p.locator('[data-pnl-pane]').count(), 0, `${tag} ${id} の段`);
        expectEq(await p.locator(PREM).count(), 0, `${tag} ${id} のプレミアムの図`);
        expectEq((await rowText()).split(want).length - 1, 1, `${tag} ${id} の理由の回数`);
        if (!(await rowText()).includes(want))
          throw new Error(`${tag}: ${id} の理由（${await rowText()}）`);
        if (id === 'opt-nosource') await shot('nosource');
      }
      // 週次: 頼まずに理由
      await open('opt-week');
      await p.waitForTimeout(700);
      await look('週次');
      if (!(await rowText()).includes('この限月のオプション価格がありません'))
        throw new Error(`${tag}: 週次の理由（${await rowText()}）`);
      expectEq(fake.priceGets.length, 3, `${tag} 取得元なし・対象外・週次の要求`);
      // 1 日の上限
      await open('opt-budget');
      await p.locator(`${ROW} .pnl__reason`).waitFor({ timeout: 8000 });
      await look('1 日の上限');
      if (
        !(await rowText()).includes(
          '今日のデータの上限に達しました。次の朝 9 時（日本時間）から読めます',
        )
      )
        throw new Error(`${tag}: 上限の理由（${await rowText()}）`);
      await shot('budget');
      expectEq(errors.join(), '', `${tag} ページのエラー`);
    } finally {
      release();
      await c.close();
    }
  }
  return `オプションの含み損益（4 通り・${states} 状態）: 気配の要求 1 取引 1 回・プレミアム 2 本・4 本・同じ契約 5 本・取得元なしと対象外は 0 回・約 / おおよその印なし・線の切れ目・理由の 1 行`;
}
