// README の画像を撮る日付。月初に撮ると、ホームの「今月の規律」が「件数が少ない」になり、画面の中身が伝わらない。
// 月の 15 日までは前の月の 28 日にずらす（例の取引は撮る日からさかのぼって作るので、そのまま付いてくる）。
// 例の値を作る ui-check/fixtures.mjs より先に読み込む（Node の側の Date をここで替える）。
const now = new Date();
const target =
  now.getDate() <= 15
    ? new Date(now.getFullYear(), now.getMonth() - 1, 28, 20, 0).getTime()
    : now.getTime();

/** 今との差（ミリ秒。0 以下） */
export const SHIFT_MS = target - now.getTime();

/** Date の「今」を shift だけずらす（Node とブラウザの両方で使う。中だけで完結させる） */
export function shiftDate(shift) {
  if (shift === 0) return;
  const Real = Date;
  globalThis.Date = class extends Real {
    constructor(...a) {
      if (a.length === 0) super(Real.now() + shift);
      else super(...a);
    }
    static now() {
      return Real.now() + shift;
    }
  };
}

shiftDate(SHIFT_MS);
