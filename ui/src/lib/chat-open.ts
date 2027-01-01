// AI の答えの最後に出す「画面を開く」の札（#503・設計書 C159）。AI は答えの文に印 `[[open:画面の名前]]` を書き、画面は印を文から外して、
// 決まった画面だけを札にする（知らない名前・タブの根・今いる画面は札にしない）。行き先はこの表だけ = AI の文から URL を作らない
export const OPEN_SCREENS = {
  recordImport: { href: '/record/import', label: '約定の履歴から取り込む画面を開く' },
  plan: { href: '/plan', label: '入る前の計算を開く' },
  reviewTable: { href: '/review/table', label: '数で見るを開く' },
  reviewNotes: { href: '/review/notes', label: '気づきを開く' },
  settingsAccounts: { href: '/settings/accounts', label: '口座を開く' },
  settingsInstruments: { href: '/settings/instruments', label: '銘柄を開く' },
  settingsEmotions: { href: '/settings/emotions', label: '心理のタグを開く' },
  settingsChart: { href: '/settings/chart', label: 'チャートの設定を開く' },
  settingsAiUsage: { href: '/settings/ai-usage', label: 'AI の利用状況を開く' },
  settingsExport: { href: '/settings/export', label: 'データの書き出しを開く' },
  glossary: { href: '/glossary', label: '用語集を開く' },
} as const;
export type OpenScreen = keyof typeof OPEN_SCREENS;

/** 1 つの答えに出す札の数 */
export const MAX_OPENS = 2;

const OPEN_MARK = /[ \t]*\[\[open:([A-Za-z]{1,40})\]\]/g;
/** 流れの途中で、まだ閉じていない印（最後の 1 つ） */
const OPEN_TAIL = /[ \t]*\[\[o(?:p(?:e(?:n(?::[A-Za-z]{0,40}\]?)?)?)?)?$/;

const isOpenScreen = (s: string): s is OpenScreen => Object.hasOwn(OPEN_SCREENS, s);

/** 答えの文の印 → 札にする画面（出た順・重なりなし・今いる画面は除く） */
export function openScreensOf(text: string, here?: string): OpenScreen[] {
  const out: OpenScreen[] = [];
  for (const m of text.matchAll(OPEN_MARK)) {
    const s = m[1] ?? '';
    if (isOpenScreen(s) && !out.includes(s) && OPEN_SCREENS[s].href !== here) out.push(s);
  }
  return out.slice(0, MAX_OPENS);
}

/** 印を外した文（印だけの行・印だけの箇条書きは行ごと落とす） */
export function withoutOpens(text: string): string {
  if (!text.includes('[[o')) return text;
  return text
    .split('\n')
    .flatMap((line) => {
      const rest = line.replace(OPEN_MARK, '');
      return rest !== line && /^\s*(?:[-*・]|\d{1,3}[.．)）])?\s*$/.test(rest) ? [] : [rest];
    })
    .join('\n')
    .replace(OPEN_TAIL, '');
}
