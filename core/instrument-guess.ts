// 銘柄の名前から原資産・原資産の種類・商品の形・限月を当てる（Issue #23・設計書 C92・4.1・C21・C28）。規則だけで当て、AI を
// 使わない。当てるのは数に効かない欄だけ（乗数・数量の刻み・価格の通貨は当てない。外れると 1R・リスク（%）・数量の提案が黙って
// 狂うので本人が決める。5.1・C43）。副作用の無い純関数（DOM・通信を import しない）。
// - R1: 一覧に同じ名前（4.1 の同一視）があれば、その銘柄（何も当てない）
// - R2: 名前の末尾の限月を読んで外す（年は決済の年の前 1 年〜後 6 年だけ）。外した名前が一覧にあればその銘柄
// - R3: 商品の形 =「先物」「FUT」の印か限月 → 先物 /「CFD」「現物」→ 現物・CFD / ほか → 現物・CFD
// - R4: 原資産 = 限月・商品の形の印・大きさの印を除いた名前。別名の表・FX の通貨の組で同じ物の銘柄が一覧にあればその書き方
// - R5: 原資産の種類 = 一覧の同じ物の銘柄の種類（その他 以外）→ 別名の表 → FX の組 → 証券コードの形 → その他
// - R6: 決済の月が無い間・オプションの印がある名前は当てない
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

/** 限月とみなす年の範囲（基準の年の前 1 年〜後 6 年。証券コード「7203」を 2072-03 に読まない） */
const YEAR_BEFORE = 1;
const YEAR_AFTER = 6;

const MONTH_ABBR: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const pad2 = (n: number) => String(n).padStart(2, '0');

function contractMonthText(year: number, month: number, ref: YearMonth): string | null {
  if (month < 1 || month > 12) return null;
  if (year < ref.year - YEAR_BEFORE || year > ref.year + YEAR_AFTER) return null;
  return `${year}-${pad2(month)}`;
}

/** 前後の空白を除き、続く空白を 1 つにする（NFKC で全角の空白・数字・英字を半角に） */
function normalizeText(name: string): string {
  return name.normalize('NFKC').replace(/\s+/gu, ' ').trim();
}

/** 末尾の区切り（空白・-・/・・・_・.）を除く */
const trimSeparators = (s: string) => s.replace(/^[\s\-/・_.]+|[\s\-/・_.]+$/gu, '');

interface MonthCut {
  readonly base: string;
  readonly contractMonth: string;
}

/** 名前の末尾の限月（R2）。読めなければ null */
function cutContractMonth(s: string, ref: YearMonth): MonthCut | null {
  const done = (base: string, cm: string | null): MonthCut | null => {
    const b = trimSeparators(base);
    return cm === null || b === '' ? null : { base: b, contractMonth: cm };
  };
  // YYYY-MM・YYYY/MM・YYYY.MM・YYYY年M月（限・物）
  let m = /^(|.*[^0-9])(\d{4})\s*[-/.年]\s*(\d{1,2})\s*(?:月\s*(?:限|物)?)?$/u.exec(s);
  if (m) return done(m[1] ?? '', contractMonthText(Number(m[2]), Number(m[3]), ref));
  // YY年M月（限・物）
  m = /^(|.*[^0-9])(\d{2})\s*年\s*(\d{1,2})\s*月\s*(?:限|物)?$/u.exec(s);
  if (m) return done(m[1] ?? '', contractMonthText(2000 + Number(m[2]), Number(m[3]), ref));
  // M月限・M月物（年は基準の月から次に来る月）
  m = /^(|.*[^0-9])(\d{1,2})\s*月\s*(?:限|物)$/u.exec(s);
  if (m) {
    const month = Number(m[2]);
    const year = month >= ref.month ? ref.year : ref.year + 1;
    return done(m[1] ?? '', contractMonthText(year, month, ref));
  }
  // 英語の月の略 + 年（MAR27・Mar 2027・Mar-27）
  m =
    /^(.*\S)\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[\s\-']?(\d{4}|\d{2})$/iu.exec(
      s,
    );
  if (m) {
    const month = MONTH_ABBR[(m[2] ?? '').toLowerCase()] ?? 0;
    const y = m[3] ?? '';
    const year = y.length === 2 ? 2000 + Number(y) : Number(y);
    return done(m[1] ?? '', contractMonthText(year, month, ref));
  }
  // YYMM の 4 桁（前が空白か日本語の文字のときだけ。「US2703」のような英数字の続きは読まない）
  m = /^(.*(?:\s|\P{ASCII}))(\d{2})(\d{2})$/u.exec(s);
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
const FUTURE_MARK = /先物|(^|[\s\-_/(])(?:futures?|futs?)(?=$|[\s\-_/)])/giu;
const SPOT_MARK = /cfd|現物/giu;
const SIZE_TOKEN = /(^|\s)(?:mini|micro|large|ミニ|マイクロ|ラージ)(?=\s|$)/giu;
/** 数字・日本語の文字に続く大きさの印（「日経225mini」。英字に続く「Gemini」は外さない） */
const SIZE_SUFFIX = /([0-9]|\P{ASCII})(?:mini|micro|large|ミニ|マイクロ|ラージ)$/iu;

function stripMarks(s: string): string {
  const t = s
    .replace(FUTURE_MARK, '$1 ')
    .replace(SPOT_MARK, ' ')
    .replace(SIZE_TOKEN, '$1 ')
    .replace(/\(\s*\)/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return trimSeparators(trimSeparators(t).replace(SIZE_SUFFIX, '$1'));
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
const ALIAS_GROUPS: readonly AliasGroup[] = [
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
const CRYPTO_GROUPS: readonly AliasGroup[] = [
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

function identityOf(core: string): Identity | null {
  const key = idKey(core);
  if (key === '') return null;
  const alias = ALIAS_GROUPS.find((g) => g.aliases.includes(key));
  if (alias) return { id: `alias:${alias.id}`, kind: alias.kind };
  const fx = fxPairOf(key);
  if (fx !== null) return { id: `fx:${fx}`, kind: 'fx' };
  const crypto = cryptoOf(key);
  if (crypto) return { id: `alias:${crypto.id}`, kind: 'crypto' };
  return { id: `name:${key}`, kind: STOCK_CODE.test(core) ? 'stock' : null };
}

/** 名前を読んだもの（R2〜R4） */
export interface NameReading {
  /** 限月を外した名前（NFKC・空白をそろえた形）。限月が無ければ null */
  readonly cut: string | null;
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
  const cut = option ? null : cutContractMonth(s, ref);
  const base = cut?.base ?? (option ? optionBase(s) : s);
  const future = new RegExp(FUTURE_MARK.source, 'iu').test(base);
  const spot = new RegExp(SPOT_MARK.source, 'iu').test(base);
  const form = future ? 'future' : spot ? 'spotCfd' : cut ? 'future' : null;
  const core = stripMarks(base);
  return {
    cut: cut?.base ?? null,
    ...(cut ? { contractMonth: cut.contractMonth } : {}),
    form,
    option,
    core,
    identity: core === '' ? null : identityOf(core),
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
  readonly spelling: string;
}

/** 一覧の中の同じ物の銘柄（一覧の並び。原資産があればその書き方、無ければ名前から印を除いた書き方） */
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
    out.push({ instrument: i, spelling: own !== '' ? own : r.core });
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
 * オプションの印）は null（今と同じく名前だけで足す）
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
  if (r.option) return null;
  if (r.cut !== null && r.contractMonth !== undefined) {
    const hit = findByName(r.cut, instruments);
    if (hit) return { kind: 'month', instrument: hit, contractMonth: r.contractMonth };
  }
  const saveName = r.cut ?? name.trim();
  const peers = r.identity === null ? [] : peersOf(r.identity.id, instruments, ref);
  const peer = peers[0];
  const spelling = peer?.spelling ?? r.core;
  const underlyingKind =
    peers.find((p) => p.instrument.underlyingKind !== 'other')?.instrument.underlyingKind ??
    r.identity?.kind ??
    'other';
  const underlying =
    spelling !== '' && nameKey(spelling) !== nameKey(saveName) ? spelling : undefined;
  const create: GuessCreate = {
    ...(underlying === undefined ? {} : { underlying }),
    underlyingKind,
    productForm: r.form ?? 'spotCfd',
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
