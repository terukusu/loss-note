// 当時のチャートの十字線で LC を選ぶ（#492・設計書 C152）: 指の端末は本物の長押し（CDP の Input.dispatchTouchEvent）・マウスはクリック。
// 離す直前の十字線の価格と、LC の欄に入った値が同じことを確かめて、その価格を返す
import { settle } from './base.mjs';

/** 押す所が上の帯・下の帯の下に隠れない位置まで動かして、図の位置を返す（低い窓ではスクロールの残りで変わる） */
async function inView(p, surface, y) {
  const hidden = () =>
    p.evaluate(
      ([q, dy]) => {
        const el = document.querySelector(q);
        const r = el.getBoundingClientRect();
        const at = r.top + dy;
        return at < 64 || at > innerHeight - 90;
      },
      [surface, y],
    );
  if (await hidden()) {
    await p.evaluate(
      ([q, dy]) => {
        const el = document.querySelector(q);
        let box = el.parentElement;
        while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
        const by = el.getBoundingClientRect().top + dy - innerHeight / 2;
        (box ?? window).scrollBy(0, by);
      },
      [surface, y],
    );
    await settle(p);
  }
  return p.locator(surface).boundingBox();
}

export async function pickByCross(p, { surface, x, y, touch, drag = 0, during }) {
  const box = await inView(p, surface, y);
  const at = { x: box.x + x, y: box.y + y };
  const price = async () => {
    const line = p.locator(`${surface} ~ .bars__over [data-cross]`);
    await line.waitFor({ state: 'attached', timeout: 3000 });
    return Number(await line.getAttribute('data-cross'));
  };
  const before = await p.locator('#record-lc').inputValue();
  let want;
  if (touch) {
    const cdp = await p.context().newCDPSession(p);
    const send = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
    const scroll = () =>
      p.evaluate((q) => `${document.querySelector(q).scrollLeft} ${scrollY}`, surface);
    const from = await scroll();
    await send('touchStart', [{ x: at.x - drag, y: at.y, id: 0 }]);
    await p.waitForTimeout(450);
    await price();
    for (let i = 1; i <= 6 && drag; i++)
      await send('touchMove', [{ x: at.x - drag + (drag * i) / 6, y: at.y, id: 0 }]);
    await p.waitForTimeout(60);
    want = await price();
    if ((await p.locator('#record-lc').inputValue()) !== before)
      throw new Error('離す前に LC が変わった');
    if ((await scroll()) !== from) throw new Error('長押しの間に図かページが動いた');
    await during?.();
    await send('touchEnd', []);
    await cdp.detach();
  } else {
    await p.mouse.move(at.x, at.y);
    want = await price();
    await during?.();
    await p.mouse.click(at.x, at.y);
  }
  await settle(p);
  const got = await p.locator('#record-lc').inputValue();
  if (Number(got) !== want) throw new Error(`十字線の価格 ${want} → LC の欄 ${got}`);
  return want;
}

/**
 * 指の長押しの十字線の一巡（C164。上へ動かす = 下の段に入ると価格が無い。当時のチャートとプレミアムの推移）: 軽く押しても出ない → 長押しで出る → 離しても残る → 線をつかむと動く
 * （図もページも動かない）→ 軽く押すと消える。line = 縦線の要素、value = 十字線の値を読む関数（動かすと変わる）
 */
export async function crossByTouch(p, { surface, line, x, y, value, during, tag }) {
  const box = await inView(p, surface, y);
  const cdp = await p.context().newCDPSession(p);
  const at = (dx, dy) => [{ x: box.x + x + dx, y: box.y + y + dy, id: 0 }];
  const send = (type, pts = []) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  const shown = async (want, what) => {
    await p
      .waitForFunction(([q, n]) => document.querySelectorAll(q).length === n, [line, want], {
        timeout: 3000,
      })
      .catch(() => {
        throw new Error(`${tag}: ${what}`);
      });
  };
  const scroll = () =>
    p.evaluate((q) => `${document.querySelector(q).scrollLeft} ${scrollY}`, surface);
  const tap = async () => {
    await send('touchStart', at(0, 0));
    await p.waitForTimeout(40);
    await send('touchEnd');
    await p.waitForTimeout(120);
  };
  await tap();
  await shown(0, '軽く押しただけで十字線が出た');
  await send('touchStart', at(0, 0));
  await p.waitForTimeout(450);
  await shown(1, '長押しで十字線が出ない');
  await send('touchEnd');
  await settle(p);
  await shown(1, '離したら十字線が消えた');
  const was = await value();
  await during?.();
  const from = await scroll();
  await send('touchStart', at(6, 6));
  for (let i = 1; i <= 6; i++) await send('touchMove', at(6 + 10 * i, 6 - 3 * i));
  await p.waitForTimeout(60);
  await send('touchEnd');
  await settle(p);
  if ((await scroll()) !== from) throw new Error(`${tag}: 線を動かす間に図かページが動いた`);
  await shown(1, '線を動かして離したら消えた');
  const moved = await value();
  if (moved === was) throw new Error(`${tag}: 線をつかんでも動かない（${was}）`);
  await tap();
  await shown(0, '軽く押しても十字線が消えない');
  await cdp.detach();
  return moved;
}
