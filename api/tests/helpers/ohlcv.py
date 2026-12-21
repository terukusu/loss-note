"""足を付ける道具（Issue #366）のテストの道具。値はすべて架空（記号は形だけ。価格は種つき乱数の架空の値）。

- ``continuous``: 時間足ごとに切れ目の無い架空の足（``helpers.bars.series`` と同じ形。価格は lo〜hi）
- ``response_columns`` / ``response_rows``: TradingView のコネクタ ``get-ohlcv`` の応答の形（列 / 行）の合成
- ``page``: 道具の ``plan.Page``（``date_from`` / ``date_to`` = 頼んだ窓。省くと窓の無い応答 = 今までの読み。#410）
- ``nikkei_future`` / ``nikkei_option`` / ``cfd``: 銘柄の文書（架空）
- ``pending_doc``: 振り返り待ちの取引の文書の形（保存の形 record・snapshot。純関数のテスト用）
"""

from helpers.bars import series
from loss_note_api.bars_attach.plan import Page
from loss_note_api.bars_attach.timeframes import tv_interval

NIKKEI_FUTURE = {"name": "日経225mini", "underlying": "日経225", "underlyingKind": "index", "productForm": "future",
                 "priceCurrency": "JPY", "multiplier": 100, "quantityStep": 1}  # fmt: skip
NIKKEI_OPTION = {"name": "日経225オプション", "underlying": "日経225", "underlyingKind": "index",
                 "productForm": "option", "priceCurrency": "JPY", "multiplier": 1000, "quantityStep": 1}  # fmt: skip
CFD_USD = {"name": "架空指数CFD", "underlying": "架空指数Z", "underlyingKind": "index", "productForm": "spotCfd",
           "priceCurrency": "USD", "multiplier": 1, "quantityStep": 1}  # fmt: skip


def continuous(start_ms: int, tf: str, n: int, *, seed: int = 1, lo: float = 49_900, hi: float = 50_100,
               ints: bool = True) -> list[dict]:  # fmt: skip
    rows = series(start_ms, tf, n, seed=seed, lo=lo, hi=hi, digits=0)
    if ints:
        for r in rows:
            for k in ("open", "high", "low", "close"):
                r[k] = int(r[k])
    return rows


def response_columns(symbol: str, tf: str, rows: list[dict], *, currency: str = "JPY", has_more: bool = False,
                     next_date_to: str | None = None, success: bool = True) -> dict:  # fmt: skip
    cols = {"t": [r["time"] // 1000 for r in rows], "o": [r["open"] for r in rows], "h": [r["high"] for r in rows],
            "l": [r["low"] for r in rows], "c": [r["close"] for r in rows],
            "v": [r.get("volume", 0) for r in rows]}  # fmt: skip
    out = {"bars": cols, "count": len(rows), "currency": currency, "format": "columns", "has_more": has_more,
           "interval": tv_interval(tf), "session": "regular", "success": success, "symbol": symbol,
           "summary": {}, "window_available": len(rows)}  # fmt: skip
    if next_date_to:
        out["next_date_to"] = next_date_to
    return out


def response_rows(symbol: str, tf: str, rows: list[dict], **kw) -> dict:
    out = response_columns(symbol, tf, rows, **kw)
    out["bars"] = [{"t": r["time"] // 1000, "o": r["open"], "h": r["high"], "l": r["low"], "c": r["close"],
                    "v": r.get("volume", 0)} for r in rows]  # fmt: skip
    out["format"] = "rows"
    return out


def page(symbol: str, tf: str, rows: list[dict], fetched_at: int, *, has_more: bool = False,
         next_date_to: str | None = None, currency: str = "JPY", failed: bool = False, date_from: str | None = None,
         date_to: str | None = None) -> Page:  # fmt: skip
    return Page(symbol, tf, fetched_at, rows, has_more, next_date_to, currency, failed, date_from, date_to)


def pending_doc(instrument: dict, entries: list[dict], exit_: dict, *, side: str | None = "L", iid: str = "I1",
                **record_over) -> dict:  # fmt: skip
    record = {"status": "closed", "source": "statement", "pendingReview": True, "instrumentId": iid,
              "entries": entries, "exit": exit_, **record_over}  # fmt: skip
    if side is not None:
        record["side"] = side
    snap = {k: instrument[k] for k in ("multiplier", "quantityStep", "priceCurrency", "underlyingKind", "productForm")}
    return {"record": record, "snapshot": {"instrument": snap}, "schemaVersion": 3}
