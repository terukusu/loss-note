// 画面の URL と行き来の純関数（Issue #3 R4・契約 C-5。ADR-0002）。DOM・history を触らない
import type { IconName } from '../components/Icon';
import { APP_NAME } from './app-name';

export type Route =
  | { readonly name: 'login' }
  | { readonly name: 'home' }
  | { readonly name: 'record' }
  /** 約定の履歴から一括で取り込む画面（全画面のシート。記録する画面の 1 段目から。#364・設計書 7.5・C107） */
  | { readonly name: 'recordImport' }
  /** ホームの次の画面「入る前の計算」（保存しない計算機。#6・設計書 7.4・C100） */
  | { readonly name: 'plan' }
  /** 入る前の計算の次の画面「保有中の確認」（誘惑ガード。保存しない。#7・設計書 7.1・C102） */
  | { readonly name: 'planHold' }
  | { readonly name: 'trades' }
  | { readonly name: 'review' }
  /** 振り返りの次の画面「数で見る」（#128。ui-guidelines 9.3・9.11） */
  | { readonly name: 'reviewTable' }
  /** 振り返りの次の画面「期間の取引」（気づきの心理の行・連勝の後から。#185。設計書 9.2） */
  | { readonly name: 'reviewTrades' }
  /** 振り返りの次の画面「気づき」（取引と別に書いた気づきの一覧。#86・設計書 9.2・C96） */
  | { readonly name: 'reviewNotes' }
  | { readonly name: 'trade'; readonly id: string }
  | { readonly name: 'tradeEdit'; readonly id: string }
  /** 振り返り待ちに 1 件ずつ答えを入れる画面（全画面のシート。#370・設計書 C106・9.2） */
  | { readonly name: 'tradeAnswer'; readonly id: string }
  /** 詳細の次の画面「すべての欄」と「総評」（#131。設計書 9.2・ui-guidelines 9.3） */
  | { readonly name: 'tradeFields'; readonly id: string }
  | { readonly name: 'tradeComment'; readonly id: string }
  /** 両建てのまとまり（取引のタブの次の画面。#267・設計書 7.7・9.2） */
  | { readonly name: 'tradeGroup'; readonly id: string }
  | { readonly name: 'settings' }
  /** 設定の次の画面（#133。ui-guidelines 9.3・9.7）: 口座・銘柄・AI の利用状況 */
  | { readonly name: 'settingsAccounts' }
  | { readonly name: 'settingsInstruments' }
  | { readonly name: 'settingsAiUsage' }
  /** 設定の次の画面「心理のタグ」（選択肢に出すタグ。#163） */
  | { readonly name: 'settingsEmotions' }
  /** 設定の次の画面「チャート」（当時のチャートの指標。#446） */
  | { readonly name: 'settingsChart' }
  /** 設定の次の画面「データの書き出し」（#167） */
  | { readonly name: 'settingsExport' }
  | { readonly name: 'glossary' }
  | { readonly name: 'parts' };

export type RouteName = Route['name'];

export interface RouteOptions {
  /** 開発の時だけの画面（部品の見本）を経路に入れるか */
  readonly dev: boolean;
}

/** 取引の ID の形（外れたら知らない URL） */
const TRADE_ID = /^[A-Za-z0-9_-]{1,64}$/;

const FIXED: Readonly<Record<string, Route>> = {
  '/login': { name: 'login' },
  '/': { name: 'home' },
  '/record': { name: 'record' },
  '/record/import': { name: 'recordImport' },
  '/plan': { name: 'plan' },
  '/plan/hold': { name: 'planHold' },
  '/trades': { name: 'trades' },
  '/review': { name: 'review' },
  '/review/table': { name: 'reviewTable' },
  '/review/trades': { name: 'reviewTrades' },
  '/review/notes': { name: 'reviewNotes' },
  '/settings': { name: 'settings' },
  '/settings/accounts': { name: 'settingsAccounts' },
  '/settings/instruments': { name: 'settingsInstruments' },
  '/settings/ai-usage': { name: 'settingsAiUsage' },
  '/settings/emotions': { name: 'settingsEmotions' },
  '/settings/chart': { name: 'settingsChart' },
  '/settings/export': { name: 'settingsExport' },
  '/glossary': { name: 'glossary' },
};

/** パス（クエリ・ハッシュを含まない）から画面を引く。知らない URL は null */
export function parseRoute(pathname: string, opts: RouteOptions): Route | null {
  if (!pathname.startsWith('/') || pathname.startsWith('//')) return null;
  // 末尾の / は 1 つだけ外す（/trades/ → /trades）。ルートの / はそのまま
  const path = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const fixed = FIXED[path];
  if (fixed) return fixed;
  if (path === '/dev/parts') return opts.dev ? { name: 'parts' } : null;
  // 両建てのまとまり（#267）。取引の ID の経路より先に見る（/trades/groups/<id> を取引の次の画面と取り違えない）
  const g = /^\/trades\/groups\/([^/]+)$/.exec(path);
  if (g) return TRADE_ID.test(g[1] ?? '') ? { name: 'tradeGroup', id: g[1] ?? '' } : null;
  const m = /^\/trades\/([^/]+)$/.exec(path);
  if (m && TRADE_ID.test(m[1] ?? '')) return { name: 'trade', id: m[1] ?? '' };
  // 直す（Issue #9。URL を持つ = 再読み込みで同じ取引の直しが開く。P6）
  const e = /^\/trades\/([^/]+)\/edit$/.exec(path);
  if (e && TRADE_ID.test(e[1] ?? '')) return { name: 'tradeEdit', id: e[1] ?? '' };
  // 振り返り待ちに答えを入れる（#370。流れの進み具合は検索部分の ?done= = answer-queue.ts の doneOf）
  const a = /^\/trades\/([^/]+)\/answer$/.exec(path);
  if (a && TRADE_ID.test(a[1] ?? '')) return { name: 'tradeAnswer', id: a[1] ?? '' };
  // 詳細の次の画面（#131）
  const n = /^\/trades\/([^/]+)\/(fields|comment)$/.exec(path);
  if (n && TRADE_ID.test(n[1] ?? '')) {
    return { name: n[2] === 'fields' ? 'tradeFields' : 'tradeComment', id: n[1] ?? '' };
  }
  return null;
}

export function hrefOf(route: Route): string {
  switch (route.name) {
    case 'login':
      return '/login';
    case 'home':
      return '/';
    case 'record':
      return '/record';
    case 'recordImport':
      return '/record/import';
    case 'plan':
      return '/plan';
    case 'planHold':
      return '/plan/hold';
    case 'trades':
      return '/trades';
    case 'review':
      return '/review';
    case 'reviewTable':
      return '/review/table';
    case 'reviewTrades':
      return '/review/trades';
    case 'reviewNotes':
      return '/review/notes';
    case 'trade':
      return `/trades/${route.id}`;
    case 'tradeEdit':
      return `/trades/${route.id}/edit`;
    case 'tradeAnswer':
      return `/trades/${route.id}/answer`;
    case 'tradeFields':
      return `/trades/${route.id}/fields`;
    case 'tradeComment':
      return `/trades/${route.id}/comment`;
    case 'tradeGroup':
      return `/trades/groups/${route.id}`;
    case 'settings':
      return '/settings';
    case 'settingsAccounts':
      return '/settings/accounts';
    case 'settingsInstruments':
      return '/settings/instruments';
    case 'settingsAiUsage':
      return '/settings/ai-usage';
    case 'settingsEmotions':
      return '/settings/emotions';
    case 'settingsChart':
      return '/settings/chart';
    case 'settingsExport':
      return '/settings/export';
    case 'glossary':
      return '/glossary';
    case 'parts':
      return '/dev/parts';
  }
}

const NAMES: Readonly<Record<RouteName, string>> = {
  login: 'ログイン',
  home: 'ホーム',
  record: '記録する',
  recordImport: '約定の履歴から取り込む',
  plan: '入る前の計算',
  planHold: '保有中の確認',
  trades: '取引',
  review: '振り返り',
  reviewTable: '数で見る',
  reviewTrades: '期間の取引',
  reviewNotes: '気づき',
  trade: '取引の詳細',
  tradeEdit: '取引を編集',
  tradeAnswer: '答えを入れる',
  tradeFields: 'すべての欄',
  tradeComment: '総評',
  tradeGroup: '両建て',
  settings: '設定',
  settingsAccounts: '口座',
  settingsInstruments: '銘柄',
  settingsAiUsage: 'AI の利用状況',
  settingsEmotions: '心理のタグ',
  settingsChart: 'チャート',
  settingsExport: 'データの書き出し',
  glossary: '用語集',
  // 開発の時だけの画面。名前の文字列を本番のビルドに残さないため、見出しは画面の側に持つ
  parts: '開発用',
};

/**
 * 用語集の画面の「‹ 〈来た画面〉」（#57 デザインの再レビュー 3）。?from= の値が自分の画面（用語集・ログインを除く）なら、
 * その画面の名前。それ以外（無い・外の URL・知らない画面）は null（設定へのリンクにする）
 */
export function glossaryBack(
  search: string,
  opts: RouteOptions,
): { readonly label: string; readonly route: Route } | null {
  let from: string | null;
  try {
    from = new URLSearchParams(search).get('from');
  } catch {
    return null;
  }
  if (!from?.startsWith('/') || from.startsWith('//') || from.includes('\\')) return null;
  const route = parseRoute(from.split(/[?#]/)[0] ?? '', opts);
  if (!route || route.name === 'login' || route.name === 'glossary') return null;
  return { label: NAMES[route.name], route };
}

/** document.title（読み上げ・タブ・履歴の一覧に出る） */
export function titleOf(route: Route): string {
  return `${NAMES[route.name]} — ${APP_NAME}`;
}

/** 下のタブ（行き先。ui-guidelines 9.2・設計書 K16）。並びは ホーム・取引・（＋ 記録）・振り返り・設定 */
export type Tab = 'home' | 'trades' | 'review' | 'settings';

export interface TabItem {
  readonly tab: Tab;
  /** タブの根の URL */
  readonly href: string;
  readonly label: string;
  readonly icon: IconName;
}

/** 4 つのタブ（タブの根へ 1 タップ。V6） */
export const TAB_ITEMS: readonly TabItem[] = [
  { tab: 'home', href: '/', label: 'ホーム', icon: 'home' },
  { tab: 'trades', href: '/trades', label: '取引', icon: 'trades' },
  { tab: 'review', href: '/review', label: '振り返り', icon: 'review' },
  { tab: 'settings', href: '/settings', label: '設定', icon: 'settings' },
];

/** 真ん中の ［＋ 記録］（行き先ではなく作業の入口。見える文字は「記録」、読み上げの名前は「記録する」。9.2） */
export const RECORD_ENTRY = { href: '/record', label: '記録', name: '記録する' } as const;

/** タブの根の URL */
export function tabRoot(tab: Tab): string {
  return tab === 'home' ? '/' : `/${tab}`;
}

/**
 * URL から決まるタブ（9.7 の 5: `/trades*` = 取引、`/review*` = 振り返り、`/settings*`（設定の下の画面も。#133）・`/glossary` = 設定、ほか = ホーム）。
 * 印の無い起動の組み直しにだけ使う（アプリの中で進んだ画面のタブは、進んだ元のタブのまま = history.state の印）
 */
export function tabOfRoute(route: Route): Tab {
  switch (route.name) {
    case 'trades':
    case 'trade':
    case 'tradeEdit':
    case 'tradeAnswer':
    case 'tradeFields':
    case 'tradeComment':
    case 'tradeGroup':
      return 'trades';
    case 'review':
    case 'reviewTable':
    case 'reviewTrades':
    case 'reviewNotes':
      return 'review';
    case 'settings':
    case 'settingsAccounts':
    case 'settingsInstruments':
    case 'settingsAiUsage':
    case 'settingsEmotions':
    case 'settingsChart':
    case 'settingsExport':
    case 'glossary':
      return 'settings';
    default:
      return 'home';
  }
}

/** タブの根の画面ならそのタブ（無ければ null） */
export function rootTabOf(route: Route): Tab | null {
  switch (route.name) {
    case 'home':
      return 'home';
    case 'trades':
      return 'trades';
    case 'review':
      return 'review';
    case 'settings':
      return 'settings';
    default:
      return null;
  }
}

/** 全画面のシート（作業）の画面か（記録する・編集。タブを隠し、どのタブの積み重ねにも残さない。9.3） */
export function isSheetRoute(route: Route): boolean {
  return (
    route.name === 'record' ||
    route.name === 'recordImport' ||
    route.name === 'tradeEdit' ||
    route.name === 'tradeAnswer'
  );
}

/** 画面の種類（殻の上の帯と余白の決め方。root = タブの根・push = 次の画面・sheet = 全画面のシート・bare = それ以外） */
export type ScreenKind = 'root' | 'push' | 'sheet' | 'bare';

export function screenKindOf(route: Route): ScreenKind {
  if (route.name === 'login' || route.name === 'parts') return 'bare';
  if (isSheetRoute(route)) return 'sheet';
  return rootTabOf(route) ? 'root' : 'push';
}

/** 「‹ 前の画面の名前」の名前（上の帯の戻るのボタン。知らない URL は null） */
export function screenLabel(href: string, opts: RouteOptions): string | null {
  const route = parseRoute(href.split(/[?#]/)[0] ?? '', opts);
  if (!route || route.name === 'login') return null;
  return NAMES[route.name];
}

/**
 * 場所のシートの段を残して進んだ画面の「‹ 前の画面の名前」（#323。戻ると場所が開き直す。chat = 会話のシートの題と同じ・info =
 * 説明のシートの ［用語集で見る］ から来た用語集（#325））
 */
export const FROM_LABEL = { chat: 'AI に聞く', info: '用語の説明' } as const;

export interface Resolved {
  readonly route: Route;
  /** 知らない URL のとき、履歴を置き換える先 */
  readonly replace?: string;
}

/** 開いた URL の行き先。知らない URL はホームへ置き換える（V5: 戻るで知らない URL に戻らない） */
export function resolveNavigation(pathname: string, opts: RouteOptions): Resolved {
  const route = parseRoute(pathname, opts);
  return route ? { route } : { route: { name: 'home' }, replace: '/' };
}

/**
 * ログイン後の戻り先（?next= の値）。自分の画面だけを通し、外の URL・//・\・javascript:・
 * ログイン画面そのもの・知らない画面はホーム（オープンリダイレクトを作らない）
 */
export function safeNext(raw: string | null | undefined, opts: RouteOptions): Route {
  const home: Route = { name: 'home' };
  if (!raw?.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return home;
  const path = raw.split(/[?#]/)[0] ?? '';
  const route = parseRoute(path, opts);
  if (!route || route.name === 'login') return home;
  return route;
}

export interface ClickLike {
  readonly button: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly defaultPrevented: boolean;
}

/** リンクの押下をアプリの行き来で横取りするか（修飾キー・中クリックは新しいタブなどブラウザに任せる） */
export function shouldInterceptClick(e: ClickLike): boolean {
  return (
    !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
  );
}

/** ナビの並びの項目（行き先のタブか、真ん中の ［＋ 記録］） */
export type NavSlot = Tab | 'record';

/**
 * ナビの DOM の並び = Tab の順（#353・#134 のレビュー N1）: 広い形は ［＋ 記録する］ を行き先の上に置くので、見た目と同じく最初に
 * Tab が届く。縦・横は真ん中（ホーム → 取引 → ［＋ 記録］ → 振り返り → 設定）。無い（描く前・テスト）は縦
 */
export function navOrderOf(
  form: 'compact' | 'landscape' | 'wide' | null | undefined,
): readonly NavSlot[] {
  return form === 'wide'
    ? ['record', 'home', 'trades', 'review', 'settings']
    : ['home', 'trades', 'record', 'review', 'settings'];
}
