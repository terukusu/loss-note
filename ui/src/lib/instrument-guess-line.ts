// 記録する画面の銘柄の欄の下の 1 行（#23・設計書 C92）: 名前から当てた銘柄の値を、結果が変わったときの知らせとして出す
// （ui-guidelines P1。当てた値は設定の銘柄で直せる）
import type { InstrumentGuess } from '../../../core/instrument-guess';
import { PRODUCT_FORM_LABEL, UNDERLYING_KIND_LABEL } from './instrument-labels';

/**
 * 限月を外して一覧の銘柄に当てた →「「日経225先物」に記録 · 限月 2027-03」/ 当てた値で足す →「「日経225先物」を追加: 先物 ·
 * 株価指数 · 限月 2027-03」（名前を変えないときは「追加: …」。原資産は一覧のほかの銘柄から取ったときだけ）/ ほか → 無し
 */
export function guessLine(guess: InstrumentGuess | null, typed: string): string | undefined {
  if (guess === null || guess.kind === 'exact') return undefined;
  if (guess.kind === 'month') {
    return `「${guess.instrument.name}」に記録 · 限月 ${guess.contractMonth}`;
  }
  if (!guess.guessed) return undefined;
  const c = guess.create;
  const parts = [
    PRODUCT_FORM_LABEL[c.productForm],
    ...(c.underlyingKind === 'other' ? [] : [UNDERLYING_KIND_LABEL[c.underlyingKind]]),
    ...(guess.underlyingFromList && c.underlying !== undefined ? [`原資産 ${c.underlying}`] : []),
    ...(guess.contractMonth === undefined ? [] : [`限月 ${guess.contractMonth}`]),
  ];
  const head = guess.name === typed.trim() ? '追加' : `「${guess.name}」を追加`;
  return `${head}: ${parts.join(' · ')}`;
}
