"""取引の銘柄 → 公開の相場データ（Hyperliquid の公開 API）の記号（Issue #431・設計書 C128・ADR-0036）。純関数。

- 名前と原資産の **両方** を読む。「CFD」「現物」の印を除いたものが、下の表の書き方に **ちょうど** 当たれば「読めた」。
  書き方は ``core/instrument-guess.ts`` の別名の表・FX の組と同じ（共有の fixture ``chart-symbols.json`` で
  突き合わせる）。米国株とソラナ・ドージコインの書き方だけはここで決める（core に別名が無い）
- 決まるのは、少なくとも片方が読めて、もう片方が空・同じ物・別の物の印を含まない文字のときだけ。片方でも別の物
  （対応する別の物も、ダウ・TOPIX・VIX などの足が無い物も）と読めるか、読めない文字の中に別の物の書き方があれば
  決めない。原資産の種類の設定が表の種類と違うときも決めない（「GOLD」という株など）
- 先物・オプションは決めない（無期限先物で代用しない）: 商品の形が先物・オプション、足（legs）を持つ、限月がある、名前か
  原資産に先物・オプション・大きさ・限月・取引所の記号の印がある。限月の先物とは基差があり、オプションは価格の検査を
  しないので取り違えを弾けない
- 2 つの株に読める書き方（「グーグル」= GOOGL と GOOG・「TSMC」= 米国の TSM と台湾の株）は決めない。ティッカーだけ
- 表に無い物（ダウ・VIX・DAX・日本株など）は決めない。外へ出す記号はこの表の値だけ（利用者の打った文字を送らない）
"""

import re
import unicodedata
from dataclasses import dataclass

from loss_note_api.bars_attach.symbols import id_key, product_form, underlying_kind_of


@dataclass(frozen=True)
class Symbol:
    coin: str  # 公開 API の記号
    currency: str  # 値の通貨（銘柄の価格の通貨と照らす）
    kind: str  # 原資産の種類（schema の underlyingKind の値）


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
# 公開 API に足が無い物の書き方の写し（core の別名の表の残り）。記号は決まらないが「別の物」と読むために持つ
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
# 読めたもの: 記号のある物は Symbol、足の無い物・決められない物は名前（文字）
Thing = Symbol | str


def _build() -> dict[str, Thing]:
    out: dict[str, Thing] = {}
    for key, names in UNSUPPORTED.items():
        out |= {id_key(n): f"other:{key}" for n in names}
    coins = [(SYMBOLS[k], names) for k, names in ALIASES.items() if SYMBOLS[k].kind == "crypto"]
    coins += [(Symbol(coin, "USD", "crypto"), names) for coin, names in _MORE_CRYPTO.items()]
    for key, names in ALIASES.items():
        out |= {id_key(n): SYMBOLS[key] for n in names}
    for sym, names in coins:
        out |= {id_key(n + q): sym for n in names for q in _CRYPTO_QUOTES}
        out |= {id_key(n + q): f"other:{sym.coin}{q}" for n in names for q in _CRYPTO_OTHER_QUOTES}
    for ticker, names in _STOCKS.items():
        out |= {id_key(n): Symbol(f"xyz:{ticker}", "USD", "stock") for n in (ticker, *names)}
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


def _pair_of(key: str) -> Thing | None:
    """FX の通貨の組（core の fxPairOf と同じ読み）。足の無い組は「別の物」"""
    m = re.fullmatch(f"({_CODES})({_CODES})", key) or re.fullmatch(f"({_JP})({_JP})", key)
    if m is None:
        return None
    a, b = (_JP_CURRENCIES.get(x, x.upper()) for x in m.groups())
    return None if a == b else _FX.get(a + b, f"other:{a}{b}")


def _read(text: str) -> Thing | None:
    key = id_key(_EMPTY_PAREN.sub(" ", _SPOT_MARK.sub(" ", text)))
    return TABLE.get(key) or _pair_of(key)


def _things_in(text: str) -> set[Thing]:
    """読めない文字の中にある、物の書き方すべて"""
    low = text.lower()
    found = {TABLE[id_key(m[0])] for m in _ANY_THING.finditer(low)}
    return found | {t for m in _ANY_PAIR.finditer(low) if (t := _pair_of(id_key(m[0])))}


def symbol_of_text(text: str | None) -> Symbol | None:
    """1 つの文字 → 記号。CFD・現物の印だけを除いて、表の書き方にちょうど当たるときだけ"""
    thing = _read(unicodedata.normalize("NFKC", text)) if isinstance(text, str) else None
    return thing if isinstance(thing, Symbol) else None


def symbol_for(trade: dict, instrument: dict | None) -> Symbol | None:
    """取引の文書（record・snapshot）と銘柄の文書 → 記号（決まらなければ None）"""
    record = trade.get("record") or {}
    inst = instrument or {}
    if record.get("legs") or record.get("contractMonth") or product_form(trade, instrument) in ("future", "option"):
        return None
    texts = [unicodedata.normalize("NFKC", t) for t in (inst.get("name"), inst.get("underlying"))
             if isinstance(t, str) and t.strip()]  # fmt: skip
    if any(_DERIVATIVE_MARK.search(t) for t in texts):
        return None
    read = [_read(t) for t in texts]
    things = {r for r in read if r is not None}
    if len(things) != 1:
        return None
    (sym,) = things
    for text, r in zip(texts, read, strict=True):
        if r is None and _things_in(text) - {sym}:
            return None
    if not isinstance(sym, Symbol):
        return None
    kind = underlying_kind_of(trade, instrument)
    return sym if kind in (None, "other", sym.kind) else None
