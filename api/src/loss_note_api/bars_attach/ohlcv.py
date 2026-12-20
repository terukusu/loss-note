"""R6 道具の応答（TradingView のコネクタ ``get-ohlcv`` を Claude Code がファイルに保存した JSON）の読み
（#366）。純関数。

- 列の形 ``bars: {t, o, h, l, c, v?}`` と行の形 ``bars: [{t, o, h, l, c, v?}, …]`` の両方から同じ足の並び
  ``[{time: t × 1000, open, high, low, close, volume?}, …]`` を作る（値は応答のまま。丸めない・int / float を保つ）
- ``success`` が true でない・足 0 本・列の長さがそろわない・``t`` が昇順の整数でない・価格が数でない →
  失敗（``noBars``）
- 応答の記号・時間足・通貨・``has_more``・``next_date_to`` を返す（頼んだ記号・時間足と照らすのは呼ぶ側）
"""

from dataclasses import dataclass

from loss_note_api.bars_attach.timeframes import from_tv_interval

_KEYS = ("t", "o", "h", "l", "c")
_NAMES = {"t": "time", "o": "open", "h": "high", "l": "low", "c": "close", "v": "volume"}


@dataclass(frozen=True)
class Parsed:
    symbol: str
    timeframe: str
    currency: str | None
    rows: list[dict]
    has_more: bool
    next_date_to: str | None


@dataclass(frozen=True)
class Failure:
    reason: str  # "noBars"
    symbol: str | None
    timeframe: str | None


def _num(v) -> bool:
    return isinstance(v, int | float) and not isinstance(v, bool) and v == v and v not in (float("inf"), float("-inf"))


def _rows_of(bars) -> list[dict] | None:
    if isinstance(bars, dict):
        cols = {k: bars.get(k) for k in (*_KEYS, "v")}
        if not all(isinstance(cols[k], list) for k in _KEYS):
            return None
        n = len(cols["t"])
        if any(len(cols[k]) != n for k in _KEYS) or (isinstance(cols["v"], list) and len(cols["v"]) != n):
            return None
        items = [{k: cols[k][i] for k in (*_KEYS, "v") if isinstance(cols[k], list)} for i in range(n)]
    elif isinstance(bars, list):
        if not all(isinstance(b, dict) for b in bars):
            return None
        items = bars
    else:
        return None
    out = []
    prev = None
    for item in items:
        t = item.get("t")
        if type(t) is not int or t < 0 or (prev is not None and t <= prev):
            return None
        prev = t
        if not all(_num(item.get(k)) for k in _KEYS[1:]):
            return None
        row = {"time": t * 1000, **{_NAMES[k]: item[k] for k in _KEYS[1:]}}
        v = item.get("v")
        if _num(v) and v >= 0:
            row["volume"] = v
        out.append(row)
    return out


def parse_response(obj) -> Parsed | Failure:
    if not isinstance(obj, dict):
        return Failure("noBars", None, None)
    symbol = obj.get("symbol") if isinstance(obj.get("symbol"), str) else None
    tf = from_tv_interval(obj.get("interval"))
    if obj.get("success") is not True or symbol is None or tf is None:
        return Failure("noBars", symbol, tf)
    rows = _rows_of(obj.get("bars"))
    if not rows:
        return Failure("noBars", symbol, tf)
    currency = obj.get("currency") if isinstance(obj.get("currency"), str) else None
    nxt = obj.get("next_date_to") if isinstance(obj.get("next_date_to"), str) else None
    return Parsed(symbol, tf, currency, rows, obj.get("has_more") is True, nxt)
