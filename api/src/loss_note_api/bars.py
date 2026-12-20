"""取引に付ける足のデータ（OHLCV。Issue #365・設計書 4.9・C110・ADR-0034）の純関数。I/O なし。

- 1 取引に足 1 本（時間足 1 つ）。置き場は ``users/{uid}/bars/{tradeId}``（``store.py``）の 1 文書 =
  ``{schemaVersion, timeframe, symbol, source?, count, rows, updatedAt}``。``rows`` は足の並びを 1 つの JSON の文字
  （``[[time, open, high, low, close(, volume)], …]``）にして持つ（Firestore は配列の中の配列を持てず、地図・列の配列は
  要素ごとに索引の項目ができる。JSON の文字は int / float の区別と値をそのまま往復する。ADR-0034）
- 取引の文書の最上位（``record`` の外）に要約 ``bars = {timeframe, count, firstTime, lastTime}`` を持ち、足の文書と
  同じトランザクションで書く。取引の版は変えない
- 範囲の検査: 最初の足の開始 ≤ 取引の最初のエントリーの時刻 ＜ 最後の足の開始 + 時間足の長さ（1w = 7 日・1M = 31 日）。
  決済の時刻は見ない。エントリーの時刻が無ければ断る（``noEntryTime``）
- 判定・R・集計は足を使わない。書き出しは要約だけ（足の並びを入れない）
- 本文の検査は ``schema.validate_bars``
"""

import json

# 取引の文書の最上位の要約の鍵と、足の文書のコレクション
KEY = "bars"
COLLECTION = "bars"
# 足の文書の版（この版の API が知る値）
VERSION = 1
MAX_BARS = 5000
# この入口だけの本文の上限（字下げつきの JSON の 5,000 本でも入る大きさ。ほかの入口は 64 KiB のまま）
MAX_BODY_BYTES = 2 * 1024 * 1024
# 保存の形の rows（UTF-8 のバイト数）の上限。Firestore の文字の欄（1,048,487 B）と文書（1 MiB）に入る
MAX_STORED_BYTES = 1_000_000
# 記号・出どころの字数の上限
TEXT_MAX = 64

_DAY_MS = 86_400_000
# schema.TIMEFRAMES と同じ並び（短い順）。1w = 7 日・1M = 31 日
TIMEFRAME_MS = {
    "1m": 60_000,
    "5m": 5 * 60_000,
    "15m": 15 * 60_000,
    "30m": 30 * 60_000,
    "1h": 3_600_000,
    "4h": 4 * 3_600_000,
    "1d": _DAY_MS,
    "1w": 7 * _DAY_MS,
    "1M": 31 * _DAY_MS,
}
# 足の 1 本の欄（rows の列の並び）
PRICE_FIELDS = ("open", "high", "low", "close")
BAR_FIELDS = ("time", *PRICE_FIELDS, "volume")


class TooLarge(Exception):
    """保存の形の rows が MAX_STORED_BYTES を超える（400）"""


class UnknownBarsVersion(Exception):
    """保存済みの足の文書の版がこの版の知る値と違う（409）"""


def first_entry_time(record: dict) -> int | None:
    """時刻のあるエントリーのうち最も早い時刻（無ければ None）"""
    times = [e["time"] for e in record.get("entries") or [] if isinstance(e, dict) and "time" in e]
    return min(times) if times else None


def range_issues(record: dict, value: dict) -> list[dict]:
    """足の範囲が取引の最初のエントリーの時刻を含むか（R2）。含まなければ issues（道筋と種類だけ）"""
    entry = first_entry_time(record)
    if entry is None:
        return [{"field": KEY, "kind": "noEntryTime"}]
    rows = value["bars"]
    first, last = rows[0]["time"], rows[-1]["time"]
    if not first <= entry < last + TIMEFRAME_MS[value["timeframe"]]:
        return [{"field": KEY, "kind": "outOfTrade"}]
    return []


def summary_of(value: dict) -> dict:
    rows = value["bars"]
    return {"timeframe": value["timeframe"], "count": len(rows), "firstTime": rows[0]["time"],
            "lastTime": rows[-1]["time"]}  # fmt: skip


def stored_doc(value: dict, now: int) -> dict:
    """検査を通った値 → 足の文書。rows が MAX_STORED_BYTES を超えたら TooLarge"""
    rows = [[b[k] for k in BAR_FIELDS if k in b] for b in value["bars"]]
    text = json.dumps(rows, separators=(",", ":"), allow_nan=False)
    if len(text.encode("utf-8")) > MAX_STORED_BYTES:
        raise TooLarge()
    doc = {"schemaVersion": VERSION, "timeframe": value["timeframe"], "symbol": value["symbol"]}
    if "source" in value:
        doc["source"] = value["source"]
    doc.update({"count": len(rows), "rows": text, "updatedAt": now})
    return doc


def bars_response(doc: dict) -> dict:
    """足の文書 → 読み出しの応答 ``{timeframe, symbol, source?, bars}``（保存したとおりの値と並び）"""
    v = doc.get("schemaVersion")
    if type(v) is not int or v != VERSION:
        raise UnknownBarsVersion()
    out = {"timeframe": doc["timeframe"], "symbol": doc["symbol"]}
    if "source" in doc:
        out["source"] = doc["source"]
    out["bars"] = [dict(zip(BAR_FIELDS, row, strict=False)) for row in json.loads(doc["rows"])]
    return out
