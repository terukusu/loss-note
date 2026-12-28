"""R2 記号の決め方（#366）。純関数。

- 商品の形が先物で原資産が日経 225 の取引は、限月の日経 225 mini の記号 ``OSE:NK225M`` + 月の符号 + 西暦 4 桁。
  限月が無ければ、最終取引日（SQ の日の前日とみなす）の日中の終わり（15:45）が最初のエントリーの時刻より後の最初の月
  （最終取引日の夜間・SQ の日に建てた取引は次の月。SQ の前日が休日で最終取引日が早まる月は足が無く、付けない側に倒れる）
- 足を持つ取引（オプション）で原資産が日経 225 は、足の限月のうち SQ の日が最も早い月の同じ記号（週次の限月
  YYYY-MM-DD は、その日以後に SQ の日が来る最初の月）
- ほかの銘柄は手元の対応表（銘柄の ID → 記号。``data/local/`` にだけ置く）
- 対応表に無い株（原資産の種類が株式・価格の通貨が JPY・原資産が銘柄コード ``[0-9][0-9A-Z]{3}``・商品の形が
  オプションでない）は東証の ``TSE:`` + 銘柄コード（#393・C118。対応表が先 = 自動の記号を手で上書きできる）。
  どれでもなければ ``noSymbol``。株の検査の緩め・広い窓は、この自動の記号に決まった取引だけ（``auto_stock``）
- 期近のつなぎ（``1!``）は使わない（乗り換えで価格が跳ぶ。ADR-0035）
"""

import re
from datetime import UTC, date, datetime, timedelta, timezone

from loss_note_api.schema import name_key

# core/instrument-guess.ts の ALIAS_GROUPS の nikkei225 と同じ（idKey の形。テストで突き合わせる）
NIKKEI225_ALIASES = (
    "日経225",
    "日経平均",
    "日経平均株価",
    "日経",
    "nikkei225",
    "nikkei",
    "nk225",
    "n225",
    "jp225",
    "japan225",
    "jpn225",
    "日本225",
    "日本225円",
    "nky",
)
MONTH_CODES = "FGHJKMNQUVXZ"
MINI_PREFIX = "OSE:NK225M"
TSE_PREFIX = "TSE:"
_TSE_CODE = re.compile(r"^[0-9][0-9A-Z]{3}\Z")
JST = timezone(timedelta(hours=9))
_CONTRACT_MONTH = re.compile(r"^([0-9]{4})-([0-9]{1,2})(?:-([0-9]{1,2}))?$")
_ID_STRIP = re.compile(r"[\s\-_/・.]")
# 名前から原資産を読むときに外す印（大きさ・商品の形・末尾の限月らしい数字）
_NAME_MARKS = re.compile(
    r"(mini|ミニ|micro|マイクロ|large|ラージ|先物|オプション|op|オプ|\(?\d{2}/?\d{2}\)?|\d{4}年\d{1,2}月限?|\d{1,2}月限)$"
)


def id_key(s: str) -> str:
    """同じ物かを比べる鍵（core/instrument-guess.ts の idKey と同じ: 名前の同一視 + 空白と区切りの記号を除く）"""
    return _ID_STRIP.sub("", name_key(s))


def sq_date(contract_month: str) -> date | None:
    """限月 → SQ の日（core/contract-month.ts の sqDateOf と同じ。YYYY-MM = 第 2 金曜・YYYY-MM-DD = その日）"""
    m = _CONTRACT_MONTH.match(contract_month.strip()) if isinstance(contract_month, str) else None
    if m is None:
        return None
    y, mo = int(m[1]), int(m[2])
    if not 1 <= mo <= 12:
        return None
    try:
        if m[3] is not None:
            return date(y, mo, int(m[3]))
        first = date(y, mo, 1)
    except ValueError:
        return None
    # weekday(): 月 = 0 … 金 = 4
    return first + timedelta(days=(4 - first.weekday()) % 7 + 7)


def second_friday(y: int, m: int) -> date:
    return sq_date(f"{y:04d}-{m:02d}")  # type: ignore[return-value]


def _next_month(y: int, m: int) -> tuple[int, int]:
    return (y + 1, 1) if m == 12 else (y, m + 1)


# 最終取引日の日中の終わり = SQ の日の日本時間 0 時の 8 時間 15 分前（前日の 15:45）。この後の夜間は次の限月
_LAST_DAY_SESSION_END_MS = -(8 * 60 + 15) * 60_000


def _sq_start_ms(d: date) -> int:
    return int(datetime(d.year, d.month, d.day, tzinfo=JST).timestamp() * 1000)


def first_sq_month_after(t_ms: int) -> tuple[int, int]:
    """最終取引日の日中の終わりが t より後の最初の月（限月の無い先物）"""
    d = datetime.fromtimestamp(t_ms / 1000, tz=UTC).astimezone(JST)
    y, m = d.year, d.month
    while _sq_start_ms(second_friday(y, m)) + _LAST_DAY_SESSION_END_MS <= t_ms:
        y, m = _next_month(y, m)
    return y, m


def month_of_contract(contract_month: str) -> tuple[int, int] | None:
    """足の限月 → mini の月。月次はその月、週次（YYYY-MM-DD）はその日以後に SQ の日が来る最初の月"""
    m = _CONTRACT_MONTH.match(contract_month.strip()) if isinstance(contract_month, str) else None
    if m is None or sq_date(contract_month) is None:
        return None
    y, mo = int(m[1]), int(m[2])
    if m[3] is None:
        return y, mo
    day = date(y, mo, int(m[3]))
    while second_friday(y, mo) < day:
        y, mo = _next_month(y, mo)
    return y, mo


def mini_symbol(year: int, month: int) -> str:
    return f"{MINI_PREFIX}{MONTH_CODES[month - 1]}{year:04d}"


def is_nikkei225(name: str | None, underlying: str | None) -> bool:
    """原資産（空なら名前）から大きさ・商品の形の印と末尾の限月らしい数字を除いたものが日経 225 の別名に当たるか"""
    key = id_key(underlying if underlying and underlying.strip() else (name or ""))
    while key:
        if key in NIKKEI225_ALIASES:
            return True
        cut = _NAME_MARKS.sub("", key)
        if cut == key:
            return False
        key = cut
    return False


def product_form(trade: dict, instrument: dict | None) -> str | None:
    snap = ((trade.get("snapshot") or {}).get("instrument") or {}).get("productForm")
    return snap or (instrument or {}).get("productForm")


def _snapshot_or_instrument(trade: dict, instrument: dict | None, key: str):
    snap = ((trade.get("snapshot") or {}).get("instrument") or {}).get(key)
    return snap or (instrument or {}).get(key) or None


def price_currency_of(trade: dict, instrument: dict | None) -> str | None:
    """銘柄の価格の通貨（取引の snapshot が先・無ければ銘柄の文書）"""
    return _snapshot_or_instrument(trade, instrument, "priceCurrency")


def underlying_kind_of(trade: dict, instrument: dict | None) -> str | None:
    """原資産の種類（取引の snapshot が先・無ければ銘柄の文書）"""
    return _snapshot_or_instrument(trade, instrument, "underlyingKind")


def is_stock(trade: dict, instrument: dict | None) -> bool:
    """原資産の種類が株式の取引か（#393・C118）"""
    return underlying_kind_of(trade, instrument) == "stock"


def stock_symbol(trade: dict, instrument: dict | None) -> str | None:
    """株の記号 ``TSE:`` + 銘柄コード（原資産の前後の空白を外して大文字）。株式・JPY・銘柄コードの形でなければ None。
    原資産は銘柄の文書にしか無い（snapshot に写さない）ので、銘柄が無ければ None"""
    if instrument is None or not is_stock(trade, instrument) or product_form(trade, instrument) == "option":
        return None
    cur = price_currency_of(trade, instrument)
    if not isinstance(cur, str) or cur.upper() != "JPY":
        return None
    code = instrument.get("underlying")
    code = code.strip().upper() if isinstance(code, str) else ""
    return TSE_PREFIX + code if _TSE_CODE.match(code) else None


def auto_stock(trade: dict, instrument: dict | None, table: dict[str, str]) -> bool:
    """記号が自動の株の記号（``TSE:`` + 銘柄コード）に決まった取引か。対応表から来た記号・ほかの規則の記号は False。
    検査（含む足の無い点を見ない）と取得の窓（立会の時間の分だけ広げる）が同じこの判断を使う（#393・C118）"""
    stock = stock_symbol(trade, instrument)
    if stock is None or _table_symbol(trade, table) is not None:
        return False
    return symbol_of(trade, instrument, table) == (stock, None)


def _table_symbol(trade: dict, table: dict[str, str]) -> str | None:
    sym = table.get((trade.get("record") or {}).get("instrumentId") or "")
    return sym.strip() if isinstance(sym, str) and sym.strip() else None


def symbol_of(trade: dict, instrument: dict | None, table: dict[str, str]) -> tuple[str | None, str | None]:
    """取引の文書（record・snapshot）と銘柄 → (記号, None) か (None, "noSymbol")"""
    record = trade.get("record") or {}
    inst = instrument or {}
    nikkei = is_nikkei225(inst.get("name"), inst.get("underlying"))
    legs = record.get("legs") or []
    if nikkei and legs:
        months = [mm for lg in legs if (mm := month_of_contract(lg.get("contractMonth") or "")) is not None]
        if months:
            return mini_symbol(*min(months)), None
        return None, "noSymbol"
    if nikkei and product_form(trade, instrument) == "future":
        cm = record.get("contractMonth")
        parsed = _CONTRACT_MONTH.match(cm.strip()) if isinstance(cm, str) else None
        if parsed is not None and 1 <= int(parsed[2]) <= 12:
            return mini_symbol(int(parsed[1]), int(parsed[2])), None
        times = [e["time"] for e in record.get("entries") or [] if isinstance(e.get("time"), int)]
        if not times:
            return None, "noSymbol"
        return mini_symbol(*first_sq_month_after(min(times))), None
    sym = _table_symbol(trade, table)
    if sym is not None:
        return sym, None
    stock = stock_symbol(trade, instrument)
    if stock is not None:
        return stock, None
    return None, "noSymbol"
