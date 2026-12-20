"""足のデータ（OHLCV。Issue #365・ADR-0034）のテストの道具。値はすべて架空。

- ``jst``: 日本時間の日時 → epoch ミリ秒（記録の時刻と同じ整数）
- ``series``: 架空の足の並び（種つき乱数。始値・終値は範囲の中、高値・安値はその外側に開く = 形の検査を通る）
- ``bars_body``: ``PUT /api/trades/{id}/bars`` の本文
- ``bars_count``: その利用者の保存先にある足の文書の数（記憶 = 件数、Firestore = ``users/{uid}/bars`` の文書の数）
- ``stored_bars``: 保存先の足の文書（入口を通さずに置き場の中身を見る）
"""

import random
from datetime import datetime, timedelta, timezone

from loss_note_api.bars import TIMEFRAME_MS

JST = timezone(timedelta(hours=9))
SYMBOL = "EXAMPLE:IDX1!"
SOURCE = "TradingView"


def jst(y: int, mo: int, d: int, h: int = 0, mi: int = 0) -> int:
    return int(datetime(y, mo, d, h, mi, tzinfo=JST).timestamp() * 1000)


def series(start_ms: int, timeframe: str, n: int, *, seed: int = 1, lo: float = 99.0, hi: float = 101.0,
           volume: bool = True, ints: bool = False, digits: int = 2) -> list[dict]:  # fmt: skip
    """start_ms から時間足ごとに n 本。ints = 価格を整数にする足を混ぜる（int / float の区別の往復を見る）"""
    rng = random.Random(seed)
    step = TIMEFRAME_MS[timeframe]
    out = []
    for i in range(n):
        o = round(rng.uniform(lo, hi), digits)
        c = round(rng.uniform(lo, hi), digits)
        h = round(max(o, c) + rng.uniform(0, (hi - lo) / 10), digits)
        low = round(min(o, c) - rng.uniform(0, (hi - lo) / 10), digits)
        if ints and i % 3 == 0:
            o, c = int(o), int(o)
            h, low = int(h) + 1, int(low)
        bar = {"time": start_ms + i * step, "open": o, "high": h, "low": low, "close": c}
        if volume:
            bar["volume"] = rng.randint(0, 9_999)
        out.append(bar)
    return out


def bars_body(rows: list[dict], timeframe: str = "5m", *, symbol: str = SYMBOL, source: str | None = SOURCE) -> dict:
    body = {"timeframe": timeframe, "symbol": symbol, "bars": rows}
    if source is not None:
        body["source"] = source
    return body


def bars_count(api, uid: str) -> int:
    if api.kind == "memory":
        return api.store.count(uid, "bars")
    return len(list(api.store._db().collection("users").document(uid).collection("bars").stream()))


def stored_bars(api, uid: str, trade_id: str) -> dict | None:
    if api.kind == "memory":
        return api.store.users.get(uid, {}).get("bars", {}).get(trade_id)
    snap = api.store._db().collection("users").document(uid).collection("bars").document(trade_id).get()
    return snap.to_dict() if snap.exists else None
