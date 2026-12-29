// 銘柄の名前から原資産・原資産の種類・商品の形・限月を当てる（Issue #23・設計書 C93・4.1・C21・C28）。規則だけで当て、AI を
// 使わない。当てるのは数に効かない欄だけ（乗数・数量の刻み・価格の通貨は当てない。外れると 1R・リスク（%）・数量の提案が黙って
// 狂うので本人が決める。5.1・C43）。副作用の無い純関数（DOM・通信を import しない）。
// - R1: 一覧に同じ名前（4.1 の同一視）があれば、その銘柄（何も当てない）
// - R2: 名前の末尾の限月を読んで外す（決済の月〜後 6 年だけ。裸の 4 桁・YY/MM は先物の印があるときだけ）。外した名前が
//   一覧にあり、商品の形も同じならその銘柄（日経 225 のラージ・ミニ・マイクロと日経平均VI の先物は書き方が違っても当てる = C133）。読めない限月（決済より前など）は当てない
// - R3: 商品の形 =「先物」「FUT」の印か限月 → 先物 /「CFD」「現物」→ 現物・CFD / ほか → 現物・CFD
// - R4: 原資産 = 限月・商品の形の印・大きさの印を除いた名前。別名の表・FX の通貨の組で同じ物の銘柄が一覧にあればその書き方
// - R5: 原資産の種類 = 一覧の同じ物の銘柄の種類（その他 以外）→ 別名の表 → FX の組 → 証券コードの形 → その他
// - R6: 決済の月が無い間・オプションの印がある名前・限月の形なのに限月にならない名前は当てない
import { compareInstruments, nameKey } from './instrument-name';
import type { InstrumentRecord, ProductForm, UnderlyingKind } from './record';

/** 限月の年を決める基準の月（決済の時刻の年と月） */
export interface YearMonth {
  readonly year: number;
  readonly month: number;
}

/** 'YYYY-MM-DD…'（画面の日時の欄の値）の年と月。読めなければ null（時間帯に依らない） */
export function yearMonthOf(localDateTime: string): YearMonth | null {
  const m = /^(\d{4})-(\d{2})-\d{2}/.exec(localDateTime.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? { year, month } : null;
}

/** 限月とみなす範囲（決済の月〜後 6 年。決済の後に満期が来る限月は無い） */
const YEAR_AFTER = 6;

/** 英語の月の名前（略と完全な名前だけ。「Junior」「Market」のような語を月に読まない） */
const MONTH_NAMES: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};
const MONTH_WORD = new RegExp(
  `^(.*\\S)\\s+(${Object.keys(MONTH_NAMES).join('|')})\\.?[\\s\\-']?(\\d{4}|\\d{2})$`,
  'iu',
);

const pad2 = (n: number) => String(n).padStart(2, '0');

function contractMonthText(year: number, month: number, ref: YearMonth): string | null {
  if (month < 1 || month > 12) return null;
  if (year * 12 + month < ref.year * 12 + ref.month || year > ref.year + YEAR_AFTER) return null;
  return `${year}-${pad2(month)}`;
}

/** 前後の空白を除き、続く空白を 1 つにする（NFKC で全角の空白・数字・英字を半角に） */
function normalizeText(name: string): string {
  return name.normalize('NFKC').replace(/\s+/gu, ' ').trim();
}

/** 前後の区切り（空白・-・/・・・_・.・括弧）を除く */
const trimSeparators = (s: string) => s.replace(/^[\s\-/・_.)]+|[\s\-/・_.(]+$/gu, '');

/** 限月を外した名前と限月 / 限月の形なのに限月にならない（決済より前・月が 1〜12 の外・6 年より先） */
type MonthCut =
  | { readonly kind: 'cut'; readonly base: string; readonly contractMonth: string }
  | { readonly kind: 'rejected' };

/**
 * 名前の末尾の限月（R2）。限月の形が無ければ null。裸の 4 桁（YYMM）と YY/MM は先物の印（future）があるときだけ読む
 * （「アサヒ 2502」のような証券コードを限月に読まない）
 */
function cutContractMonth(s: string, ref: YearMonth, future: boolean): MonthCut | null {
  const done = (base: string, cm: string | null): MonthCut | null => {
    const b = trimSeparators(base);
    if (b === '') return null;
    return cm === null ? { kind: 'rejected' } : { kind: 'cut', base: b, contractMonth: cm };
  };
  // YYYY-MM・YYYY/MM・YYYY.MM・YYYY年M月（限・物）
  let m = /^(|.*[^0-9])(\d{4})\s*[-/.年]\s*(\d{1,2})\s*(?:月\s*(?:限|物)?)?\)?$/u.exec(s);
  if (m) return done(m[1] ?? '', contractMonthText(Number(m[2]), Number(m[3]), ref));
  // YY年M月（限・物）
  m = /^(|.*[^0-9])(\d{2})\s*年\s*(\d{1,2})\s*月\s*(?:限|物)?\)?$/u.exec(s);
  if (m) return done(m[1] ?? '', contractMonthText(2000 + Number(m[2]), Number(m[3]), ref));
  // M月限・M月物（年は基準の月から次に来る月）
  m = /^(|.*[^0-9])(\d{1,2})\s*月\s*(?:限|物)\)?$/u.exec(s);
  if (m) {
    const month = Number(m[2]);
    const year = month >= ref.month ? ref.year : ref.year + 1;
    return done(m[1] ?? '', contractMonthText(year, month, ref));
  }
  // 英語の月の名前 + 年（MAR27・Mar 2027・March-27）
  m = MONTH_WORD.exec(s);
  if (m) {
    const month = MONTH_NAMES[(m[2] ?? '').toLowerCase()] ?? 0;
    const y = m[3] ?? '';
    const year = y.length === 2 ? 2000 + Number(y) : Number(y);
    return done(m[1] ?? '', contractMonthText(year, month, ref));
  }
  if (!future) return null;
  // YY/MM（「日経225先物 27/03」）
  m = /^(.*(?:[\s\-_(]|\P{ASCII}))(\d{2})\/(\d{1,2})\)?$/u.exec(s);
  if (m) return done(m[1] ?? '', contractMonthText(2000 + Number(m[2]), Number(m[3]), ref));
  // YYMM の 4 桁（前が区切りか日本語の文字のときだけ。「US2703」のような英数字の続きは読まない。括弧の「(2703)」も）
  m = /^(.*(?:[\s\-_/(]|\P{ASCII}))(\d{2})(\d{2})\)?$/u.exec(s);
  if (m) return done(m[1] ?? '', contractMonthText(2000 + Number(m[2]), Number(m[3]), ref));
  return null;
}

/** オプションの印（R6。明細のポジションの経路 #118 に任せる） */
function isOptionLike(s: string): boolean {
  if (/オプション|コール|プット/u.test(s)) return true;
  if (/(?:オプ|op)$/iu.test(s)) return true;
  if (/(?:^|\s)(?:op|call|put)(?:\s|$)/iu.test(s)) return true;
  // 「C 40000」「P38000」のような P / C + 行使価格
  return /(?:^|\s)[pc]\s?\d{3,}(?:\.\d+)?(?:\s|$)/iu.test(s);
}

/** 末尾のオプションの印を除いた名前（一覧のオプションの銘柄の原資産を読むため。statement-positions の optionBaseOf と同じ印） */
function optionBase(s: string): string {
  return s.replace(/\s*(?:オプション|オプ|op)$/iu, '').trim();
}

/** 先物の印（前の区切りを $1 に取る。古い Safari のために後読みを使わない） */
const FUTURE_MARK = /先物|限月|(^|[\s\-_/(])(?:futures?|futs?)(?=$|[\s\-_/)])/giu;
const SPOT_MARK = /cfd|現物/giu;
const SIZE_WORDS = 'mini|micro|large|ミニ|マイクロ|ラージ';
const SIZE_TOKEN = new RegExp(`(^|\\s)(?:${SIZE_WORDS})(?=\\s|$)`, 'giu');
/** 数字・日本語の文字に続く大きさの印（「日経225mini」。英字に続く「Gemini」は外さない） */
const SIZE_SUFFIX = new RegExp(`([0-9]|\\P{ASCII})(?:${SIZE_WORDS})$`, 'iu');
/** 前に付いた大きさの印（「マイクロ日経225」）。残りが別名の表に当たるときだけ印とみなす */
const SIZE_PREFIX = new RegExp(`^(?:${SIZE_WORDS})\\s*`, 'iu');

/** 原資産に残った限月らしい数（YYMM・YY/MM。月は 01〜12）。先物の印があるときだけ見る */
const LEFT_MONTH = /(?:^|[\s\-_/(]|\P{ASCII})\d{2}\/?(?:0[1-9]|1[0-2])\)?(?:$|[\s\-_/)])/u;

function stripBase(s: string): string {
  const t = s
    .replace(FUTURE_MARK, '$1 ')
    .replace(SPOT_MARK, ' ')
    .replace(SIZE_TOKEN, '$1 ')
    .replace(/\(\s*\)/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return trimSeparators(trimSeparators(t).replace(SIZE_SUFFIX, '$1'));
}

/** 前に付いた大きさの印を除いた残り（別名の表に当たるときだけ）。当たらなければ null */
function sizePrefixRest(core: string): string | null {
  if (!SIZE_PREFIX.test(core)) return null;
  const rest = trimSeparators(core.replace(SIZE_PREFIX, ''));
  return rest !== '' && aliasOf(idKey(rest)) !== undefined ? rest : null;
}

function stripMarks(s: string): string {
  const core = stripBase(s);
  return sizePrefixRest(core) ?? core;
}

/** 先物の印（先物・限月・FUT・大きさの印）があるか（R2 の裸の 4 桁・YY/MM を読む条件） */
function hasFutureMark(s: string): boolean {
  if (new RegExp(FUTURE_MARK.source, 'iu').test(s)) return true;
  if (new RegExp(SIZE_TOKEN.source, 'iu').test(s)) return true;
  // 大きさの印の続き（「日経225mini 2703」）は、限月らしい末尾を除いてから見る
  const head = s.replace(/[\s\-_/(]*\(?\d{2}\/?\d{2}\)?$/u, '');
  if (SIZE_SUFFIX.test(head)) return true;
  return sizePrefixRest(stripBase(head)) !== null;
}

/** 同じ物かを比べる鍵（名前の同一視に、空白と区切りの記号の違いを足して無視する） */
function idKey(s: string): string {
  return nameKey(s).replace(/[\s\-_/・.]/gu, '');
}

interface AliasGroup {
  readonly id: string;
  readonly kind: UnderlyingKind;
  /** idKey の形 */
  readonly aliases: readonly string[];
}

/**
 * 別名の表（R4・R5）: 主な株価指数・商品・仮想通貨。同じ物を指す日本語と英語の略称（会社ごとの CFD の書き方を含む）。
 * 表に無い名前は印を除いた名前のまま
 */
export const ALIAS_GROUPS: readonly AliasGroup[] = [
  // 株価指数
  {
    id: 'nikkei225',
    kind: 'index',
    aliases: [
      '日経225',
      '日経平均',
      '日経平均株価',
      '日経',
      'nikkei225',
      'nikkei',
      'nk225',
      'n225',
      'jp225',
      'japan225',
      'jpn225',
      '日本225',
      '日本225円',
      'nky',
    ],
  },
  { id: 'topix', kind: 'index', aliases: ['topix', '東証株価指数'] },
  {
    id: 'growth250',
    kind: 'index',
    aliases: ['グロース250', '東証グロース250', 'グロース市場250'],
  },
  { id: 'jpx400', kind: 'index', aliases: ['jpx日経400', 'jpx400', 'jpx日経インデックス400'] },
  {
    id: 'nikkeivi',
    kind: 'index',
    aliases: ['日経vi', '日経平均vi', '日経平均ボラティリティーインデックス'],
  },
  {
    id: 'dow',
    kind: 'index',
    aliases: [
      'nyダウ',
      'ダウ',
      'ダウ平均',
      'ダウ30',
      '米国30',
      'us30',
      'dow',
      'dow30',
      'dji',
      'djia',
      'ws30',
      'wallstreet30',
    ],
  },
  {
    id: 'sp500',
    kind: 'index',
    aliases: ['s&p500', 'sp500', 'us500', 'spx', 'spx500', '米国500', '米国s&p500'],
  },
  {
    id: 'nasdaq100',
    kind: 'index',
    aliases: [
      'ナスダック100',
      'ナスダック',
      '米国ナスダック100',
      'nasdaq100',
      'nasdaq',
      'nas100',
      'us100',
      'ndx',
      'ustec',
      '米国100',
    ],
  },
  {
    id: 'russell2000',
    kind: 'index',
    aliases: ['ラッセル2000', '米国ラッセル2000', 'russell2000', 'us2000', 'rty'],
  },
  {
    id: 'vix',
    kind: 'index',
    aliases: ['vix', 'vix指数', '米国vi', '米国vix', 'usvix', '恐怖指数'],
  },
  {
    id: 'dax',
    kind: 'index',
    aliases: [
      'dax',
      'dax40',
      'ドイツ40',
      'ドイツ30',
      'ドイツdax',
      'ger40',
      'ger30',
      'de40',
      'de30',
      'germany40',
      'germany30',
    ],
  },
  { id: 'ftse100', kind: 'index', aliases: ['ftse100', '英国100', 'イギリス100', 'uk100'] },
  {
    id: 'eurostoxx50',
    kind: 'index',
    aliases: ['ユーロ50', 'ユーロストックス50', 'eurostoxx50', 'stoxx50', 'eu50', 'estx50'],
  },
  { id: 'cac40', kind: 'index', aliases: ['cac40', 'フランス40', 'fra40', 'france40'] },
  {
    id: 'hangseng',
    kind: 'index',
    aliases: ['ハンセン', '香港ハンセン', '香港50', 'hk50', 'hsi', 'hangseng'],
  },
  { id: 'chinaa50', kind: 'index', aliases: ['中国a50', 'china50', 'chinaa50', 'cn50'] },
  { id: 'asx200', kind: 'index', aliases: ['オーストラリア200', '豪州200', 'aus200', 'asx200'] },
  { id: 'nifty50', kind: 'index', aliases: ['インド50', 'nifty50', 'nifty', 'india50'] },
  // 商品
  {
    id: 'gold',
    kind: 'commodity',
    aliases: ['金', 'ゴールド', '金スポット', 'gold', 'xauusd', 'xau'],
  },
  { id: 'silver', kind: 'commodity', aliases: ['銀', 'シルバー', 'silver', 'xagusd', 'xag'] },
  { id: 'platinum', kind: 'commodity', aliases: ['プラチナ', '白金', 'platinum', 'xptusd', 'xpt'] },
  {
    id: 'wti',
    kind: 'commodity',
    aliases: ['wti', 'wti原油', '原油', '米国原油', 'ny原油', 'usoil', 'crudeoil', 'crude'],
  },
  { id: 'brent', kind: 'commodity', aliases: ['brent', 'ブレント', 'ブレント原油', 'ukoil'] },
  { id: 'dubai', kind: 'commodity', aliases: ['ドバイ原油', 'プラッツドバイ原油'] },
  {
    id: 'natgas',
    kind: 'commodity',
    aliases: ['天然ガス', '米国天然ガス', 'naturalgas', 'natgas', 'ngas'],
  },
  { id: 'copper', kind: 'commodity', aliases: ['銅', 'copper'] },
  { id: 'corn', kind: 'commodity', aliases: ['とうもろこし', 'トウモロコシ', 'コーン', 'corn'] },
  { id: 'soybean', kind: 'commodity', aliases: ['大豆', 'soybean', 'soybeans'] },
];

/** 仮想通貨（後ろに決済の通貨が付いた形「BTCUSD」「BTC/JPY」も同じ物） */
export const CRYPTO_GROUPS: readonly AliasGroup[] = [
  { id: 'btc', kind: 'crypto', aliases: ['ビットコイン', 'bitcoin', 'btc', 'xbt'] },
  { id: 'eth', kind: 'crypto', aliases: ['イーサリアム', 'ethereum', 'eth'] },
  { id: 'xrp', kind: 'crypto', aliases: ['リップル', 'xrp'] },
  { id: 'ltc', kind: 'crypto', aliases: ['ライトコイン', 'litecoin', 'ltc'] },
  { id: 'bch', kind: 'crypto', aliases: ['ビットコインキャッシュ', 'bch'] },
];
const CRYPTO_QUOTES = ['usdt', 'usd', 'jpy', 'eur', '円', 'ドル'];

/** FX の通貨の組を作る通貨（ISO 4217） */
const CURRENCIES = new Set([
  'usd',
  'jpy',
  'eur',
  'gbp',
  'aud',
  'nzd',
  'cad',
  'chf',
  'zar',
  'mxn',
  'try',
  'cnh',
  'cny',
  'hkd',
  'sgd',
  'nok',
  'sek',
  'dkk',
  'pln',
  'huf',
  'czk',
  'krw',
  'inr',
  'brl',
  'rub',
]);

/** 日本語の通貨の名前（長いものから当てる） */
const JP_CURRENCIES: readonly (readonly [string, string])[] = (
  [
    ['ニュージーランドドル', 'NZD'],
    ['オーストラリアドル', 'AUD'],
    ['シンガポールドル', 'SGD'],
    ['南アフリカランド', 'ZAR'],
    ['スイスフラン', 'CHF'],
    ['メキシコペソ', 'MXN'],
    ['トルコリラ', 'TRY'],
    ['カナダドル', 'CAD'],
    ['南アランド', 'ZAR'],
    ['英ポンド', 'GBP'],
    ['香港ドル', 'HKD'],
    ['人民元', 'CNH'],
    ['nzドル', 'NZD'],
    ['米ドル', 'USD'],
    ['豪ドル', 'AUD'],
    ['加ドル', 'CAD'],
    ['ユーロ', 'EUR'],
    ['ポンド', 'GBP'],
    ['カナダ', 'CAD'],
    ['スイス', 'CHF'],
    ['ランド', 'ZAR'],
    ['ペソ', 'MXN'],
    ['リラ', 'TRY'],
    ['ドル', 'USD'],
    ['円', 'JPY'],
  ] as const
)
  .slice()
  .sort((a, b) => b[0].length - a[0].length);

/** FX の通貨の組（「USDJPY」「USD/JPY」「ドル円」「豪ドル/円」）。組でなければ null */
function fxPairOf(key: string): string | null {
  const code = /^([a-z]{3})([a-z]{3})$/u.exec(key);
  if (code) {
    const [a, b] = [code[1] ?? '', code[2] ?? ''];
    return a !== b && CURRENCIES.has(a) && CURRENCIES.has(b) ? `${a}${b}`.toUpperCase() : null;
  }
  const parts: string[] = [];
  let rest = key;
  while (rest !== '' && parts.length < 3) {
    const hit = JP_CURRENCIES.find(([jp]) => rest.startsWith(jp));
    if (!hit) return null;
    parts.push(hit[1]);
    rest = rest.slice(hit[0].length);
  }
  return parts.length === 2 && parts[0] !== parts[1] && rest === '' ? parts.join('') : null;
}

function cryptoOf(key: string): AliasGroup | null {
  for (const g of CRYPTO_GROUPS) {
    for (const a of g.aliases) {
      if (key === a) return g;
      if (key.startsWith(a) && CRYPTO_QUOTES.includes(key.slice(a.length))) return g;
    }
  }
  return null;
}

/** 先頭が 4 桁の証券コード（「7203 架空商事」）か、末尾の括弧の中が証券コード（「架空商事(7203)」） */
const STOCK_CODE = /^\d{3}[0-9a-z]\s+\S|\(\d{3}[0-9a-z]\)$/iu;

interface Identity {
  /** 同じ物の鍵 */
  readonly id: string;
  /** 表・形から決まる種類（決まらなければ null） */
  readonly kind: UnderlyingKind | null;
}

function aliasOf(key: string): AliasGroup | undefined {
  return ALIAS_GROUPS.find((g) => g.aliases.includes(key));
}

/** 同じ物の鍵と種類。future = 先物の印がある（証券コードの括弧の形を株式に読まない） */
function identityOf(core: string, future = false): Identity | null {
  const key = idKey(core);
  if (key === '') return null;
  const alias = aliasOf(key);
  if (alias) return { id: `alias:${alias.id}`, kind: alias.kind };
  const fx = fxPairOf(key);
  if (fx !== null) return { id: `fx:${fx}`, kind: 'fx' };
  const crypto = cryptoOf(key);
  if (crypto) return { id: `alias:${crypto.id}`, kind: 'crypto' };
  return { id: `name:${key}`, kind: !future && STOCK_CODE.test(core) ? 'stock' : null };
}

/** 名前を読んだもの（R2〜R4） */
export interface NameReading {
  /** 限月を外した名前（NFKC・空白をそろえた形）。限月が無ければ null */
  readonly cut: string | null;
  /** 限月の形なのに限月にならない（決済より前・月が 1〜12 の外・6 年より先）。当てない（R6） */
  readonly rejected: boolean;
  readonly contractMonth?: string;
  /** 印から決まる商品の形（印も限月も無ければ null） */
  readonly form: Exclude<ProductForm, 'option'> | null;
  /** オプションの印がある */
  readonly option: boolean;
  /** 原資産の書き方（限月・商品の形の印・大きさの印を除いた名前） */
  readonly core: string;
  readonly identity: Identity | null;
}

export function readInstrumentName(name: string, ref: YearMonth): NameReading {
  const s = normalizeText(name);
  const option = isOptionLike(s);
  const marked = hasFutureMark(s);
  // 限月の後ろに離れて付いた大きさの印（「… 2026年12月限 ラージ」）は、限月を読んだ後に名前へ戻す
  const tail = new RegExp(`^(.*\\S)\\s+(${SIZE_WORDS})$`, 'iu').exec(s);
  const head = tail?.[1] ?? s;
  const read0 = option ? null : cutContractMonth(head, ref, marked);
  const read =
    read0?.kind === 'cut' && tail ? { ...read0, base: `${read0.base} ${tail[2] ?? ''}` } : read0;
  const cut = read?.kind === 'cut' ? read : null;
  const base = cut?.base ?? (option ? optionBase(s) : s);
  const future = new RegExp(FUTURE_MARK.source, 'iu').test(base);
  const spot = new RegExp(SPOT_MARK.source, 'iu').test(base);
  const form = future ? 'future' : spot ? 'spotCfd' : cut ? 'future' : null;
  // 読めない位置の限月（「日経225 2703 先物」）が原資産に残るなら、原資産は当てない（まとまりの鍵を汚さない。F4）
  const stripped = stripMarks(base);
  const core = marked && LEFT_MONTH.test(stripped) ? '' : stripped;
  return {
    cut: cut?.base ?? null,
    rejected: read?.kind === 'rejected',
    ...(cut ? { contractMonth: cut.contractMonth } : {}),
    form,
    option,
    core,
    identity: core === '' ? null : identityOf(core, marked || cut !== null),
  };
}

/** 銘柄の追加の要求に足す欄（R3〜R5。乗数・数量の刻み・価格の通貨は当てない） */
export interface GuessCreate {
  readonly underlying?: string;
  readonly underlyingKind: UnderlyingKind;
  readonly productForm: Exclude<ProductForm, 'option'>;
}

export type InstrumentGuess =
  /** R1: 一覧に同じ名前 */
  | { readonly kind: 'exact'; readonly instrument: InstrumentRecord }
  /** R2: 限月を外した名前が一覧にある */
  | {
      readonly kind: 'month';
      readonly instrument: InstrumentRecord;
      readonly contractMonth: string;
    }
  /** 足す（guessed = 名前だけで足す今の形から変わる値がある） */
  | {
      readonly kind: 'new';
      readonly name: string;
      readonly contractMonth?: string;
      readonly create: GuessCreate;
      /** 原資産の書き方を一覧のほかの銘柄から取った */
      readonly underlyingFromList: boolean;
      readonly guessed: boolean;
    };

interface Peer {
  readonly instrument: InstrumentRecord;
  /** 借りる原資産の書き方（原資産か、印の無い名前。借りても #140 のまとまりの鍵が合わない銘柄は null） */
  readonly spelling: string | null;
}

/** 一覧の中の同じ物の銘柄（一覧の並び） */
function peersOf(
  id: string,
  instruments: readonly InstrumentRecord[],
  ref: YearMonth,
): readonly Peer[] {
  const out: Peer[] = [];
  for (const i of [...instruments].sort(compareInstruments)) {
    const own = (i.underlying ?? '').trim();
    const r = readInstrumentName(own !== '' ? own : i.name, ref);
    if (r.identity?.id !== id) continue;
    // 原資産が空の銘柄は、名前がそのまま原資産の書き方（印を除いても同じ）のときだけ名前を借りる（#140 の鍵 = 原資産か名前と
    // そろう。「日経225先物」の名前を「日経225」として借りても鍵は合わない。F6）
    const name = i.name.trim();
    const plain = own === '' && nameKey(r.core) === nameKey(name);
    out.push({ instrument: i, spelling: own !== '' ? own : plain ? name : null });
  }
  return out;
}

/**
 * 一覧の同じ物の銘柄の種類（その他 以外）→ 表・形の種類 → その他（R5）。明細のポジションでオプションの銘柄を足すとき（#118）も
 * 原資産の名前からこれで決める
 */
export function underlyingKindOf(
  underlying: string,
  instruments: readonly InstrumentRecord[],
  ref: YearMonth,
): UnderlyingKind {
  const core = stripMarks(optionBase(normalizeText(underlying)));
  const identity = core === '' ? null : identityOf(core);
  if (identity === null) return 'other';
  const peer = peersOf(identity.id, instruments, ref).find(
    (p) => p.instrument.underlyingKind !== 'other',
  );
  return peer?.instrument.underlyingKind ?? identity.kind ?? 'other';
}

function findByName(
  name: string,
  instruments: readonly InstrumentRecord[],
): InstrumentRecord | undefined {
  const key = nameKey(name);
  return key === '' ? undefined : instruments.find((i) => nameKey(i.name) === key);
}

/**
 * 銘柄の名前から、記録する銘柄（一覧の銘柄か足す銘柄）と限月を決める（R1〜R6）。当てないとき（名前が空・決済の月が無い・
 * オプションの印・読めない限月）は null（今と同じく名前だけで足す）
 */
export function guessInstrument(
  name: string,
  instruments: readonly InstrumentRecord[],
  ref: YearMonth | null,
): InstrumentGuess | null {
  const exact = findByName(name, instruments);
  if (exact) return { kind: 'exact', instrument: exact };
  if (ref === null || name.trim() === '') return null;
  const r = readInstrumentName(name, ref);
  if (r.option || r.rejected) return null;
  const productForm = r.form ?? 'spotCfd';
  // 限月を外した名前の銘柄が一覧にあっても、商品の形が違えば当てない（乗数が違い 1R・リスク・損益が黙ってずれる）。
  // その名前で足すと同じ名前になるので、足す名前は外す前の名前のまま
  let saveName = r.cut ?? name.trim();
  if (r.cut !== null && r.contractMonth !== undefined) {
    const hit = findByName(r.cut, instruments);
    if (hit && hit.productForm === productForm) {
      return { kind: 'month', instrument: hit, contractMonth: r.contractMonth };
    }
    // 名前の書き方だけが違う国内の取引所の先物（「VI先物」と「日経平均VI先物」。限月が「…月（限）」の名前だけ = 「MAR27」と書く
    // CFD の会社の先物は乗数が違う。C133）
    const listed = name.normalize('NFKC').includes('月')
      ? listedFutureHit(r.cut, instruments)
      : undefined;
    if (listed) {
      return { kind: 'month', instrument: listed, contractMonth: r.contractMonth };
    }
    if (hit) saveName = name.trim();
  }
  const peers = r.identity === null ? [] : peersOf(r.identity.id, instruments, ref);
  const peer = peers.find((p) => p.spelling !== null);
  const spelling = peer?.spelling ?? r.core;
  const underlyingKind =
    peers.find((p) => p.instrument.underlyingKind !== 'other')?.instrument.underlyingKind ??
    r.identity?.kind ??
    'other';
  const underlying =
    spelling !== '' && nameKey(normalizeText(spelling)) !== nameKey(normalizeText(saveName))
      ? spelling
      : undefined;
  const create: GuessCreate = {
    ...(underlying === undefined ? {} : { underlying }),
    underlyingKind,
    productForm,
  };
  const guessed =
    r.contractMonth !== undefined ||
    underlying !== undefined ||
    underlyingKind !== 'other' ||
    create.productForm !== 'spotCfd';
  return {
    kind: 'new',
    name: saveName,
    ...(r.contractMonth === undefined ? {} : { contractMonth: r.contractMonth }),
    create,
    underlyingFromList: peer !== undefined && underlying !== undefined,
    guessed,
  };
}

/** 上場商品の大きさ（regular = オプションの通常・先物のラージ・大きさが 1 つだけの商品） */
export type ListedSize = 'regular' | 'mini' | 'micro';

/** 1 枚の乗数を取引所の資料で確かめた上場商品（設計書 C133） */
export interface ListedProduct {
  readonly id: 'nikkei225' | 'nikkeivi';
  readonly size: ListedSize;
  readonly multiplier: number;
  readonly priceCurrency: string;
}

/**
 * 1 枚の乗数（日本取引所グループの「制度概要」の取引単位）。無い大きさ（オプションのマイクロ）は確かめられていないので置かない
 * = 当てず、乗数を本人に聞く
 */
const NIKKEI225_MULTIPLIER = {
  option: { regular: 1000, mini: 100 },
  future: { regular: 1000, mini: 100, micro: 10 },
} as const satisfies Record<string, Partial<Record<ListedSize, number>>>;
const NIKKEI_VI_MULTIPLIER = 10_000;

const NIKKEI225_ID = 'nikkei225';
const isNikkei225 = (key: string): boolean => aliasOf(key)?.id === NIKKEI225_ID;

/** 名前に書かれた大きさの印（none = 印なし・mixed = 2 種類以上で決められない） */
type SizeMark = 'none' | 'mini' | 'micro' | 'large' | 'mixed';
const SIZE_MARKS: readonly (readonly [SizeMark, RegExp])[] = [
  ['mini', /ミニ|mini/gu],
  ['micro', /マイクロ|micro/gu],
  ['large', /ラージ|large/gu],
];

/** 名前 → 比べる鍵から大きさの印を外した残りと、外した印 */
function takeSize(name: string): { readonly rest: string; readonly size: SizeMark } {
  let rest = idKey(name).replace(/[()]/gu, '');
  let size: SizeMark = 'none';
  for (const [mark, pattern] of SIZE_MARKS) {
    const next = rest.replace(pattern, '');
    if (next !== rest) size = size === 'none' ? mark : 'mixed';
    rest = next;
  }
  return { rest, size };
}

/** オプションの名前を大きさと「日経 225 か」に読む。オプションの文脈だけで使う（「225」だけでも日経 225 とみなす） */
function readOptionName(name: string) {
  const { rest, size } = takeSize(name);
  const base = rest.replace(/オプション|オプ/gu, '').replace(/op$/u, '');
  return { nikkei: base === '225' || isNikkei225(base), size };
}

function listedOption(mark: SizeMark): ListedProduct | null {
  if (mark !== 'none' && mark !== 'mini') return null;
  const size = mark === 'none' ? 'regular' : mark;
  return {
    id: NIKKEI225_ID,
    size,
    multiplier: NIKKEI225_MULTIPLIER.option[size],
    priceCurrency: 'JPY',
  };
}

/**
 * オプションの行の原資産の名前（「225OP」「日経225ミニOP」）→ 乗数の分かる上場のオプション。ほかの物・大きさの分からない名前
 * （マイクロなど）は null。オプションの行・オプションの形の銘柄の名前だけに使う
 */
export function listedOptionOf(name: string): ListedProduct | null {
  const r = readOptionName(name);
  return r.nikkei ? listedOption(r.size) : null;
}

/**
 * 銘柄の一覧のオプションの形の銘柄 → 同じ見分け（名前で決まらなければ原資産で。大きさの印は名前と原資産のどちらにあっても数える）。
 * 銘柄の乗数は見ない（当てるときは呼ぶ側が比べる）
 */
export function listedOptionInstrumentOf(
  i: Pick<InstrumentRecord, 'name' | 'underlying' | 'productForm'>,
): ListedProduct | null {
  if (i.productForm !== 'option') return null;
  const n = readOptionName(i.name);
  const u = readOptionName(i.underlying ?? '');
  if (!n.nikkei && !u.nikkei) return null;
  if (n.size !== 'none' && u.size !== 'none' && n.size !== u.size) return null;
  return listedOption(n.size === 'none' ? u.size : n.size);
}

/**
 * 国内の取引所の先物の名前（「日経225mini」「VI先物」）→ 上場の先物。先物と分かっている名前だけに使う（「VI」だけでも日経平均VI と
 * みなす）。日経 225 は大きさの印（ラージ・ミニ・マイクロ）のある名前だけ（印の無い「日経225先物」はどれか推測しない）
 */
export function listedFutureOf(name: string): ListedProduct | null {
  const { rest, size: mark } = takeSize(name);
  const base = rest.replace(/先物|futures?|fut$/gu, '');
  if (mark === 'none' && (base === 'vi' || aliasOf(base)?.id === 'nikkeivi')) {
    return {
      id: 'nikkeivi',
      size: 'regular',
      multiplier: NIKKEI_VI_MULTIPLIER,
      priceCurrency: 'JPY',
    };
  }
  if (!isNikkei225(base) || mark === 'none' || mark === 'mixed') return null;
  const size = mark === 'large' ? 'regular' : mark;
  return {
    id: NIKKEI225_ID,
    size,
    multiplier: NIKKEI225_MULTIPLIER.future[size],
    priceCurrency: 'JPY',
  };
}

/**
 * 銘柄の乗数・価格の通貨が上場商品の値と同じか（C133）。書き方の違う名前を当てる所（取り込み・記録する画面・明細から足を追加）は
 * すべてこれを通す。違う銘柄に黙って当てると、1R・リスクの桁が狂うため。価格の通貨の未設定は JPY とみなす
 */
export function fitsListed(
  i: Pick<InstrumentRecord, 'multiplier' | 'priceCurrency'>,
  p: ListedProduct,
): boolean {
  return i.multiplier === p.multiplier && (i.priceCurrency ?? p.priceCurrency) === p.priceCurrency;
}

/** 限月を外した先物の名前に、一覧の同じ上場の先物（同じ物・大きさ・乗数・先物の形）を当てる（C133） */
function listedFutureHit(
  name: string,
  instruments: readonly InstrumentRecord[],
): InstrumentRecord | undefined {
  const want = listedFutureOf(name);
  if (want === null) return undefined;
  return [...instruments].sort(compareInstruments).find((i) => {
    if (i.productForm !== 'future') return false;
    const own = listedFutureOf(i.name);
    return own?.id === want.id && own.size === want.size && fitsListed(i, want);
  });
}

/**
 * 追加する上場商品の原資産の書き方（一覧の同じ物の銘柄の書き方 → 「日経225」「日経平均VI」。#140 のまとまりの鍵をそろえる）
 */
export function listedSpelling(
  id: ListedProduct['id'],
  instruments: readonly InstrumentRecord[],
  ref: YearMonth,
): string {
  const hit = peersOf(`alias:${id}`, instruments, ref).find(
    (p) => p.spelling !== null && aliasOf(idKey(p.spelling))?.id === id,
  );
  return hit?.spelling ?? (id === NIKKEI225_ID ? '日経225' : '日経平均VI');
}
