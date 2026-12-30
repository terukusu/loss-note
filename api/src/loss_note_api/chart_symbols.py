"""取引の銘柄 → 公開の相場データの記号（Issue #431・設計書 C128・ADR-0036）。純関数。

- 銘柄はまず「同じ物」の ID（``nikkei225``・``fx:USDJPY``・``stock:NVDA`` など）に読み、取り出し元ごとの表
  （ID → 記号）を引く。``HYPERLIQUID`` は Hyperliquid の公開 API の表。Dukascopy の表は ``chart_dukascopy``（#432）
- 名前と原資産の **両方** を読む。「CFD」「現物」の印を除いたものが、下の表の書き方に **ちょうど** 当たれば「読めた」。
  書き方は ``core/instrument-guess.ts`` の別名の表・FX の組と同じ（共有の fixture ``chart-symbols.json`` で
  突き合わせる）。米国株とソラナ・ドージコインの書き方だけはここで決める（core に別名が無い）
- 決まるのは、少なくとも片方が読めて、もう片方が空・同じ物・別の物の印を含まない文字のときだけ。片方でも別の物
  （対応する別の物も、ダウ・TOPIX・VIX などの足が無い物も）と読めるか、読めない文字の中に別の物の書き方があれば
  決めない。原資産の種類の設定が表の種類と違うときも決めない（「GOLD」という株など）
- 先物・オプション（商品の形が先物・オプション、足（legs）を持つ、限月がある）は、日経 225 だけ指数の足で代用する
  （``_derivative_symbol_for``。#443・C137・ADR-0040）。限月・大きさ・先物 / オプション・取引所の言葉を外した残りが
  日経 225 の書き方に **ちょうど** 当たるときだけで、日経 300・配当指数・ドル建てなどは文字が残って当たらない。
  価格の検査は先物が ``PROXY_TOLERANCE``、オプションは無し（許容 None。値がプレミアムか原資産の価格か決まらない）
- 日経平均VI の先物には、日経 225 の IV の表があればその足（``IV``。#484・C148）、無ければ日経 225 の足を付ける
  （``OTHER_THING_PROXY``。#469・C143）。別の物の値動きなので価格は
  照らさない。画面が価格・損益をこの足から出さないよう、取引の応答に印 ``chart_proxy`` を付ける
- 商品の形が現物・CFD なのに、名前か原資産に先物・オプション・大きさ・限月・取引所の記号の印がある銘柄は決めない
- 元の物に連動する別の商品（ETF・レバレッジ・ベア / ブル・VIXY などの商品名・銘柄コード）の印があれば、もう片方が何でも
  決めない（``_PRODUCT_MARK``）
- 2 つの株に読める書き方（「グーグル」= GOOGL と GOOG・「TSMC」= 米国の TSM と台湾の株）は決めない。ティッカーだけ
- 取り出し元の表に無い物（日本株など）は決めない。外へ出す記号はこの表の値だけ（利用者の打った文字を送らない）
"""

import re
import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass, replace

from loss_note_api.bars_attach.checks import TOLERANCE
from loss_note_api.bars_attach.symbols import id_key, product_form, underlying_kind_of


@dataclass(frozen=True)
class Symbol:
    coin: str  # 公開 API の記号
    currency: str  # 値の通貨（銘柄の価格の通貨と照らす）
    kind: str  # 原資産の種類（schema の underlyingKind の値）
    # 価格の検査の許容（売値と買値の差が広い物・先物だけ広げる）。None = 価格を照らさない（オプション）
    tolerance: float | None = TOLERANCE
    # 何の値か。違うものへは、一時の失敗の間は進まない（chart_make。#484・C148）
    series: str = "price"


# core/instrument-guess.ts の別名の表の写し（id → 書き方。idKey の形）
ALIASES: dict[str, tuple[str, ...]] = {
    "nikkei225": ("日経225", "日経平均", "日経平均株価", "日経", "nikkei225", "nikkei", "nk225", "n225", "jp225",
                  "japan225", "jpn225", "日本225", "日本225円", "nky"),
    "sp500": ("s&p500", "sp500", "us500", "spx", "spx500", "米国500", "米国s&p500"),
    "nasdaq100": ("ナスダック100", "ナスダック", "米国ナスダック100", "nasdaq100", "nasdaq", "nas100", "us100", "ndx",
                  "ustec", "米国100"),
    "gold": ("金", "ゴールド", "金スポット", "gold", "xauusd", "xau"),
    "silver": ("銀", "シルバー", "silver", "xagusd", "xag"),
    "wti": ("wti", "wti原油", "原油", "米国原油", "ny原油", "usoil", "crudeoil", "crude"),
    "brent": ("brent", "ブレント", "ブレント原油", "ukoil"),
    "btc": ("ビットコイン", "bitcoin", "btc", "xbt"),
    "eth": ("イーサリアム", "ethereum", "eth"),
    "xrp": ("リップル", "xrp"),
    "ltc": ("ライトコイン", "litecoin", "ltc"),
    "bch": ("ビットコインキャッシュ", "bch"),
}  # fmt: skip
# Hyperliquid に足が無い物の書き方の写し（core の別名の表の残り）。その記号は決まらないが「別の物」と読むために持つ
UNSUPPORTED: dict[str, tuple[str, ...]] = {
    "topix": ("topix", "東証株価指数"),
    "growth250": ("グロース250", "東証グロース250", "グロース市場250"),
    "jpx400": ("jpx日経400", "jpx400", "jpx日経インデックス400"),
    "nikkeivi": ("日経vi", "日経平均vi", "日経平均ボラティリティーインデックス"),
    "dow": ("nyダウ", "ダウ", "ダウ平均", "ダウ30", "米国30", "us30", "dow", "dow30", "dji", "djia", "ws30",
            "wallstreet30"),
    "russell2000": ("ラッセル2000", "米国ラッセル2000", "russell2000", "us2000", "rty"),
    "vix": ("vix", "vix指数", "米国vi", "米国vix", "usvix", "恐怖指数"),
    "dax": ("dax", "dax40", "ドイツ40", "ドイツ30", "ドイツdax", "ger40", "ger30", "de40", "de30",
            "germany40", "germany30"),
    "ftse100": ("ftse100", "英国100", "イギリス100", "uk100"),
    "eurostoxx50": ("ユーロ50", "ユーロストックス50", "eurostoxx50", "stoxx50", "eu50", "estx50"),
    "cac40": ("cac40", "フランス40", "fra40", "france40"),
    "hangseng": ("ハンセン", "香港ハンセン", "香港50", "hk50", "hsi", "hangseng"),
    "chinaa50": ("中国a50", "china50", "chinaa50", "cn50"),
    "asx200": ("オーストラリア200", "豪州200", "aus200", "asx200"),
    "nifty50": ("インド50", "nifty50", "nifty", "india50"),
    "platinum": ("プラチナ", "白金", "platinum", "xptusd", "xpt"),
    "dubai": ("ドバイ原油", "プラッツドバイ原油"),
    "natgas": ("天然ガス", "米国天然ガス", "naturalgas", "natgas", "ngas"),
    "copper": ("銅", "copper"),
    "corn": ("とうもろこし", "トウモロコシ", "コーン", "corn"),
    "soybean": ("大豆", "soybean", "soybeans"),
}  # fmt: skip
SYMBOLS: dict[str, Symbol] = {
    "nikkei225": Symbol("xyz:JP225", "JPY", "index"),
    "sp500": Symbol("xyz:SP500", "USD", "index"),
    "nasdaq100": Symbol("xyz:XYZ100", "USD", "index"),
    "gold": Symbol("xyz:GOLD", "USD", "commodity"),
    "silver": Symbol("xyz:SILVER", "USD", "commodity"),
    "wti": Symbol("xyz:CL", "USD", "commodity"),
    "brent": Symbol("xyz:BRENTOIL", "USD", "commodity"),
    "btc": Symbol("BTC", "USD", "crypto"),
    "eth": Symbol("ETH", "USD", "crypto"),
    "xrp": Symbol("XRP", "USD", "crypto"),
    "ltc": Symbol("LTC", "USD", "crypto"),
    "bch": Symbol("BCH", "USD", "crypto"),
}
# core に別名の無い仮想通貨（ここだけの書き方）
_MORE_CRYPTO = {"SOL": ("ソラナ", "solana", "sol"), "DOGE": ("ドージコイン", "dogecoin", "doge")}
# 仮想通貨の後ろの決済の通貨（円・ユーロ建ては足の値と通貨が違うので当てない）
_CRYPTO_QUOTES = ("", "usd", "usdt", "ドル")
# 仮想通貨の後ろに付くほかの決済の通貨（別の物と読む）
_CRYPTO_OTHER_QUOTES = ("jpy", "eur", "円")
# FX: core の fxPairOf が同じ組に読む書き方のうち、公開 API に足がある 3 つの組
_FX = {
    "USDJPY": Symbol("xyz:JPY", "JPY", "fx"),
    "EURUSD": Symbol("xyz:EUR", "USD", "fx"),
    "GBPUSD": Symbol("xyz:GBP", "USD", "fx"),
}
# core の CURRENCIES・JP_CURRENCIES の写し（JP は長いものから）
_CURRENCIES = ("usd jpy eur gbp aud nzd cad chf zar mxn try cnh cny hkd sgd nok sek dkk pln huf czk krw inr brl"
               " rub").split()  # fmt: skip
_JP_CURRENCIES = dict(sorted({
    "ニュージーランドドル": "NZD", "オーストラリアドル": "AUD", "シンガポールドル": "SGD", "南アフリカランド": "ZAR",
    "スイスフラン": "CHF", "メキシコペソ": "MXN", "トルコリラ": "TRY", "カナダドル": "CAD", "南アランド": "ZAR",
    "英ポンド": "GBP", "香港ドル": "HKD", "人民元": "CNH", "nzドル": "NZD", "米ドル": "USD", "豪ドル": "AUD",
    "加ドル": "CAD", "ユーロ": "EUR", "ポンド": "GBP", "カナダ": "CAD", "スイス": "CHF", "ランド": "ZAR",
    "ペソ": "MXN", "リラ": "TRY", "ドル": "USD", "円": "JPY",
}.items(), key=lambda kv: -len(kv[0])))  # fmt: skip
# 米国株の大型（公開 API に足がある銘柄だけ。ティッカーと主な書き方）
_STOCKS = {
    "NVDA": ("nvidia", "エヌビディア"),
    "TSLA": ("tesla", "テスラ"),
    "AAPL": ("apple", "アップル"),
    "MSFT": ("microsoft", "マイクロソフト"),
    "GOOGL": (),
    "AMZN": ("amazon", "アマゾン"),
    "META": ("metaplatforms", "メタ", "メタプラットフォームズ"),
    "AMD": (),
    "NFLX": ("netflix", "ネットフリックス"),
    "AVGO": ("broadcom", "ブロードコム"),
    "INTC": ("intel", "インテル"),
    "MU": ("micron", "マイクロン"),
    "PLTR": ("palantir", "パランティア"),
    "ORCL": ("oracle", "オラクル"),
    "COIN": ("coinbase", "コインベース"),
    "MSTR": ("microstrategy", "マイクロストラテジー"),
    "TSM": (),
    "COST": ("costco", "コストコ"),
    "LLY": ("elililly", "イーライリリー"),
}


# 2 つの株に読める書き方・別の種類の株（どの株か決められないので「別の物」）
_AMBIGUOUS_STOCKS = {
    "goog": ("goog", "alphabet", "google", "アルファベット", "グーグル"),
    "tsmc": ("tsmc", "台湾セミコンダクター"),
}
# 仮想通貨の「同じ物」の ID（core に別名のある物は ALIASES の鍵のまま）
_COINS = {**{k: ALIASES[k] for k, s in SYMBOLS.items() if s.kind == "crypto"},
          **{f"crypto:{coin}": names for coin, names in _MORE_CRYPTO.items()}}  # fmt: skip
# Hyperliquid の表（同じ物の ID → 記号）
HYPERLIQUID: dict[str, Symbol] = {
    **SYMBOLS,
    **{f"crypto:{coin}": Symbol(coin, "USD", "crypto") for coin in _MORE_CRYPTO},
    **{f"fx:{pair}": sym for pair, sym in _FX.items()},
    **{f"stock:{ticker}": Symbol(f"xyz:{ticker}", "USD", "stock") for ticker in _STOCKS},
}


def _build() -> dict[str, str]:
    """書き方 → 同じ物の ID（どの取り出し元の表にも無い ID は「別の物」と読むためだけに持つ）"""
    out: dict[str, str] = {}
    for key, names in (UNSUPPORTED | ALIASES).items():
        out |= {id_key(n): key for n in names}
    for key, names in _COINS.items():
        out |= {id_key(n + q): key for n in names for q in _CRYPTO_QUOTES}
        out |= {id_key(n + q): f"other:{key}{q}" for n in names for q in _CRYPTO_OTHER_QUOTES}
    for ticker, names in _STOCKS.items():
        out |= {id_key(n): f"stock:{ticker}" for n in (ticker, *names)}
    for key, names in _AMBIGUOUS_STOCKS.items():
        out |= {id_key(n): f"other:{key}" for n in names}
    return out


TABLE = _build()

_SPOT_MARK = re.compile(r"cfd|現物", re.IGNORECASE)
_EMPTY_PAREN = re.compile(r"\(\s*\)")
# 先物・オプション・大きさ・限月の印（マイクロソフト・マイクロンなどの社名は印とみなさない）
_DERIVATIVE_MARK = re.compile(
    r"先物|限月|月限|月物|期近|当限|オプション|オプ|コール|プット|futures?|(?<![a-z])futs?(?![a-z])"
    r"|(?<![a-z])op(?![a-z])|mini|ミニ|micro(?!n|soft|strategy)|マイクロ(?!ン|ソフト|ストラテジー)|large|ラージ"
    # 先物の取引所と記号（NK225M・ES・ESH27・6E など）・つなぎの足（1!）
    r"|(?<![a-z])(?:comex|nymex|cbot|cme|sgx|ose)(?![a-z])|大阪|大取|大証|[0-9]!"
    r"|(?<![a-z0-9])(?:nk225(?:m|mc)|e[sn]|mes|m?nq|m?ym|m2k|[mq]?gc|si[l]?|m?cl|qm|bz|nkd|niy|6[abcejs])"
    r"(?:[fghjkmnquvxz][0-9]{1,4})?(?![a-z0-9])"
    # 限月の数字（27/03・2027-03・2703・27年3月）
    r"|(?<![0-9])(?:20)?2[0-9][/\-.年](?:0?[1-9]|1[0-2])(?![0-9])|(?<![0-9])(?:20)?2[0-9](?:0[1-9]|1[0-2])(?![0-9])",
    re.IGNORECASE,
)
# 指数・商品に連動する別の商品（ETF・ETN・レバレッジ・ベア / ブル・N 倍・銘柄コード 4 桁）の印。値も
# 値動きも元の物と違い、VIX の ETF のように価格の桁が近い物は価格の検査を偶然通りうる（#432 のレビュー N2）
_PRODUCT_MARK = re.compile(
    r"(?<![a-z])(?:et[fnp]s?|bull|bear|inverse|leveraged?|ultra(?:pro)?|direxion|proshares|ishares)(?![a-z])"
    r"|上場投信|投資信託|投信|レバ|インバース|ベア|ブル|倍|(?<![a-z0-9])[0-9](?:\.[0-9])?x|(?<![a-z])x[0-9]"
    r"|(?<![a-z0-9])(?:vixy|uvxy|vxx|svxy|vixm|vxz|uvix|svix|spy|voo|ivv|upro|spx[lsu]|sso|sds|sh|dia|udow|sdow|dog"
    r"|qqqm?|tqqq|sqqq|qld|qid|psq|ewg|dax[xz]|ewj|dxj|gldm?|iau|sgol|nugt|dust|ugl|gll|slv|sivr|agq|zsl"
    r"|uso|usl|uco|sco|dbo|bno|fx[aebcy]|nvd[aulsx]?[lu]|tsl[lsqz]|ibit|fbtc|gbtc|bito|etha|ethe)(?![a-z0-9])"
    r"|(?<![a-z0-9.,])[1-9][0-9]{2}[0-9a](?![a-z0-9.,])",
    re.IGNORECASE,
)

_SEP = r"[\s\-_/・.]*"
_KATAKANA = "ァ-ヶー"


def _word(key: str) -> str:
    """書き方 → 文字の中で探す形（区切りが挟まってよい。前後が同じ種類の文字で続く途中は当てない）"""
    single = len(key) == 1
    before = after = ""
    if re.match(r"[a-z0-9]", key):
        before = "(?<![a-z0-9])"
    elif single:
        before = "(?<![一-龠ぁ-んァ-ヶー])"
    elif re.match(f"[{_KATAKANA}]", key):
        before = f"(?<![{_KATAKANA}])"
    if re.search(r"[a-z]$", key):
        after = "(?![a-z0-9])"
    elif re.search(r"[0-9]$", key):
        after = "(?![0-9])"
    elif single:
        after = "(?![一-龠ぁ-んァ-ヶー])"
    elif re.search(f"[{_KATAKANA}]$", key):
        after = f"(?![{_KATAKANA}])"
    return before + _SEP.join(re.escape(c) for c in key) + after


_ANY_THING = re.compile("|".join(_word(k) for k in sorted(TABLE, key=len, reverse=True)))
_CODES = "|".join(_CURRENCIES)
_JP = "|".join(_JP_CURRENCIES)
_ANY_PAIR = re.compile(f"(?<![a-z])(?:{_CODES}){_SEP}(?:{_CODES})(?![a-z])|(?:{_JP}){_SEP}(?:{_JP})")


def _pair_of(key: str) -> str | None:
    """FX の通貨の組（core の fxPairOf と同じ読み）→ 同じ物の ID"""
    m = re.fullmatch(f"({_CODES})({_CODES})", key) or re.fullmatch(f"({_JP})({_JP})", key)
    if m is None:
        return None
    a, b = (_JP_CURRENCIES.get(x, x.upper()) for x in m.groups())
    return None if a == b else f"fx:{a}{b}"


def _read(text: str) -> str | None:
    key = id_key(_EMPTY_PAREN.sub(" ", _SPOT_MARK.sub(" ", text)))
    return TABLE.get(key) or _pair_of(key)


def _things_in(text: str) -> set[str]:
    """読めない文字の中にある、物の書き方すべて"""
    low = text.lower()
    found = {TABLE[id_key(m[0])] for m in _ANY_THING.finditer(low)}
    return found | {t for m in _ANY_PAIR.finditer(low) if (t := _pair_of(id_key(m[0])))}


def symbol_of_text(text: str | None, table: Mapping[str, Symbol] = HYPERLIQUID) -> Symbol | None:
    """1 つの文字 → 記号。CFD・現物の印だけを除いて、表の書き方にちょうど当たるときだけ"""
    thing = _read(unicodedata.normalize("NFKC", text)) if isinstance(text, str) else None
    return table.get(thing) if thing is not None else None


# ── 先物・オプション（#443・C137・ADR-0040）──

# 指数の足で代用してよい物と、先物の価格の検査の許容。測った差（Hyperliquid の日経 225 と期近の先物・1 時間足の終値
# 1,082 本）は 95% 点 0.32%・最大 0.85%。先の限月は配当の分だけさらにずれるので余裕を持たせる。ほかの物を足すときは、
# 差を測ってから足す
PROXY_TOLERANCE = {"nikkei225": 0.015}
# 別の物の足で値動きだけを見せる先物（物の ID → 足の物。#469・C143）。値の水準が違うので価格は照らさない
OTHER_THING_PROXY = {"nikkeivi": "nikkei225"}
# 日経 225 の IV の足の記号（取り出し元 chart_iv の表。値は % で、通貨は無い = 取引の通貨と照らす所だけ円とみなす）
IV_SYMBOL = "N225-IV30"
IV = {"nikkei225": Symbol(IV_SYMBOL, "JPY", "index", series="iv")}

_MONTH_NAME = r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*"
# 外す言葉。行使価格 → 日付・限月 → 商品の形・大きさ・取引所の順に、空白に替える（つながった数字は外さない）
_DERIVATIVE_WORDS = tuple(re.compile(p, re.IGNORECASE) for p in (
    # 行使価格: 「プット 40,000円」「P40000」「40000 C」
    r"(?:コール|プット|(?<![a-z])(?:call|put|[cp]))\s*[0-9]{2,3},?[0-9]{3}(?![0-9])円?",
    r"(?<![0-9,])[0-9]{2,3},?[0-9]{3}円?\s*(?:コール|プット|(?:call|put|[cp])(?![a-z]))",
    # 限月・週次の日付: 「27/03」「2027-03-12」「27年3月限」「3月限」「(2703)」「MAR27」「第2週」
    r"(?<![0-9])(?:20)?[1-4][0-9]\s*[/\-.年]\s*(?:1[0-2]|0?[1-9])(?![0-9])"
    r"(?:\s*[/\-.月]\s*(?:3[01]|[12][0-9]|0?[1-9])(?![0-9])日?)?(?:\s*月)?(?:限月?|物)?",
    r"(?<![0-9])(?:1[0-2]|0?[1-9])(?:月(?:限月?|物)?|限月?)",
    r"(?<![0-9])(?:20)?[2-4][0-9](?:1[0-2]|0[1-9])(?![0-9])",
    rf"(?<![a-z]){_MONTH_NAME}\.?[\s\-']?(?:20)?[2-4][0-9](?![0-9])",
    r"第[1-5]週(?:限月?|物)?",
    # 大きさ（「miniOP」のように続くので、商品の形より先）・商品の形・取引所
    r"mini(?=op|[^a-z]|$)|ミニ|micro(?=op|[^a-z]|$)|マイクロ|large(?=op|[^a-z]|$)|ラージ",
    r"先物|限月|期近|期先|当限|(?<![a-z])(?:futures?|futs?)(?![a-z])",
    r"オプション|オプ|コール|プット|ウィークリー|(?<![a-z])(?:options?|op|call|put|weekly)(?![a-z])",
    r"大阪(?:取引所)?|大取|大証|(?<![a-z])ose(?![a-z])",
    r"(?<=[0-9])op(?![a-z])",
))  # fmt: skip
# 取引所の銘柄の記号（NK225・NK225M・NK225MC + 限月の符号）。別名の表の書き方に直す
_NK_CODE = re.compile(r"(?<![a-z0-9])nk225(?:mc|m)?(?:[fghjkmnquvxz](?:20)?[2-4]?[0-9])?(?![a-z0-9])", re.IGNORECASE)
# 日経平均VI の先物は大きさが 1 つだけ（core の listedFutureOf と同じく、印のある名前は当てない）
_SIZE_WORD = re.compile(r"mini|ミニ|micro|マイクロ|large|ラージ", re.IGNORECASE)
_OPTION_WORD = re.compile(r"オプション|オプ|コール|プット|(?<![a-z])(?:options?|op|call|put)(?![a-z])", re.IGNORECASE)
# 「日経 2510」: 限月か、名前に付けた銘柄コードか分からない（先物・大きさの言葉も 225 も無い）
_AMBIGUOUS_CODE = re.compile(r"\s*(?:日経|nikkei)\s*\(?[0-9]{4}\)?\s*", re.IGNORECASE)
# 日経 225 の書き方の無い自由な名前でも、別の物とみなす言葉
_OTHER_PRODUCT = re.compile(r"ボラ|配当|ドル|(?<![a-z])(?:vi|usd|nkd|div|vol)(?![a-z])", re.IGNORECASE)


def _strip_derivative(text: str) -> str:
    if _AMBIGUOUS_CODE.fullmatch(text):
        return text
    out = _NK_CODE.sub(" nk225 ", text)
    for words in _DERIVATIVE_WORDS:
        out = words.sub(" ", out)
    out = _EMPTY_PAREN.sub(" ", out)
    # 「225ミニ」「225先物」（先物・オプションの言葉があるときだけの略した書き方）
    return "日経225" if out.strip() == "225" and out.strip() != text.strip() else out


def derivative_thing_of(text: str) -> str | None:
    """先物・オプションの名前 → 足を当ててよい物の ID。言葉を外した残りがちょうど当たるときだけ。「VI」だけの名前は、
    先物の名前では日経平均VI とみなす（core の listedFutureOf と同じ。米国の VIX は「VIX」「米国VI」と書く）"""
    text = unicodedata.normalize("NFKC", text)
    rest = _strip_derivative(text)
    thing = "nikkeivi" if id_key(rest) == "vi" else _read(rest)
    if thing in OTHER_THING_PROXY:
        return None if _SIZE_WORD.search(text) else thing
    return thing if thing in PROXY_TOLERANCE else None


def is_derivative(trade: dict, instrument: dict | None) -> bool:
    record = trade.get("record") or {}
    return bool(record.get("legs") or record.get("contractMonth")
                or product_form(trade, instrument) in ("future", "option"))  # fmt: skip


def may_be_derivative(trade: dict) -> bool:
    """銘柄の文書を読まずに言えること: 先物・オプションでないと決まった取引だけ False"""
    return product_form(trade, None) is None or is_derivative(trade, None)


def _is_bare_vi(text: str) -> bool:
    """どの市場か書いていない「VI」（先物の言葉などを外した残り）"""
    return id_key(_strip_derivative(text)) == "vi"


def _is_option(trade: dict, instrument: dict | None) -> bool:
    return bool((trade.get("record") or {}).get("legs")) or product_form(trade, instrument) == "option"


def _derivative_thing(trade: dict, instrument: dict | None, texts: list[str]) -> str | None:
    """先物・オプションの取引 → 足を当ててよい物の ID。名前と原資産の少なくとも片方が読めて、もう片方が空・同じ物・
    ほかの物を思わせない文字のときだけ"""
    option = _is_option(trade, instrument)
    things = [derivative_thing_of(t) for t in texts]
    found = {t for t in things if t is not None}
    if len(found) != 1:
        return None
    (thing,) = found
    for text, read in zip(texts, things, strict=True):
        # 形態が先物なのに名前がオプション: 価格が何か分からない
        if not option and _OPTION_WORD.search(text):
            return None
        rest = _strip_derivative(text)
        # 「長期国債先物」「REIT先物」のように、読めない物の名前に先物・オプションの言葉が付く: 別の先物とみなす
        if read is None and rest.strip() and rest != text:
            return None
        if read is None and (_things_in(text) or _DERIVATIVE_MARK.search(rest) or _PRODUCT_MARK.search(rest)
                             or _OTHER_PRODUCT.search(rest)):  # fmt: skip
            return None
    # 「VI先物」+ 原資産「米国」「CBOE」: 「VI」だけの名前は、もう片方に読めない文字があれば当てない
    if any(_is_bare_vi(t) for t in texts) and any(
            read is None and _strip_derivative(t).strip() for t, read in zip(texts, things, strict=True)):
        return None
    # 日経平均VI のオプションは無い
    return None if option and thing in OTHER_THING_PROXY else thing


def _derivative_symbol_for(trade: dict, instrument: dict | None, texts: list[str],
                           table: Mapping[str, Symbol]) -> Symbol | None:  # fmt: skip
    """先物・オプションの取引 → 指数の足の記号"""
    thing = _derivative_thing(trade, instrument, texts)
    if thing is None:
        return None
    sym = table.get(OTHER_THING_PROXY.get(thing, thing))
    if sym is None or underlying_kind_of(trade, instrument) not in (None, "other", sym.kind):
        return None
    compared = thing in PROXY_TOLERANCE and not _is_option(trade, instrument)
    return replace(sym, tolerance=PROXY_TOLERANCE[thing] if compared else None)


def _texts(instrument: dict | None) -> list[str]:
    inst = instrument or {}
    return [unicodedata.normalize("NFKC", t) for t in (inst.get("name"), inst.get("underlying"))
            if isinstance(t, str) and t.strip()]  # fmt: skip


def chart_proxy(trade: dict, instrument: dict | None) -> str | None:
    """別の物の足で値動きだけを見せる取引なら、取引した物の ID（``nikkeivi``。#469・C143）"""
    if not is_derivative(trade, instrument):
        return None
    thing = _derivative_thing(trade, instrument, _texts(instrument))
    return thing if thing in OTHER_THING_PROXY else None


def symbol_for(trade: dict, instrument: dict | None, table: Mapping[str, Symbol] = HYPERLIQUID) -> Symbol | None:
    """取引の文書（record・snapshot）と銘柄の文書 → 取り出し元の表 table の記号（決まらなければ None）"""
    texts = _texts(instrument)
    if is_derivative(trade, instrument):
        return _derivative_symbol_for(trade, instrument, texts, table)
    if any(_DERIVATIVE_MARK.search(t) or _PRODUCT_MARK.search(t) for t in texts):
        return None
    read = [_read(t) for t in texts]
    things = {r for r in read if r is not None}
    if len(things) != 1:
        return None
    (thing,) = things
    for text, r in zip(texts, read, strict=True):
        if r is None and _things_in(text) - {thing}:
            return None
    sym = table.get(thing)
    if sym is None:
        return None
    kind = underlying_kind_of(trade, instrument)
    return sym if kind in (None, "other", sym.kind) else None
