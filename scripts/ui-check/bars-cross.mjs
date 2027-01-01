// 当時のチャートの十字線で LC を選ぶ（#492・設計書 C152）: 指の端末は本物の長押し（CDP の Input.dispatchTouchEvent）・マウスはクリック。
// 離す直前の十字線の価格と、LC の欄に入った値が同じことを確かめて、その価格を返す
import { settle } from './base.mjs';

export async function pickByCross(p, { surface, x, y, touch, drag = 0, during }) {
  const box = await p.locator(surface).boundingBox();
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
