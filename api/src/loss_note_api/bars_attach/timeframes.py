"""R3 時間足の選び方（#366）。純関数。

- 取引に時間足（``record.timeframe``）があればそれ
- 無ければ、保有（最初のエントリー → 決済）の本数 ``ceil(保有 / 時間足の長さ)`` が 48 本以内に入る最も短い足
  （5m → 15m → 1h → 4h → 1d の順。1d でも入らなければ 1d）
- エントリーの足の前に 50 本取れなければ 1 段長い足へ（梯子の次。1m・30m は梯子の次の長い足へ・1d・1w・1M は上げない）
"""

from loss_note_api.bars import TIMEFRAME_MS, first_entry_time

LADDER = ("5m", "15m", "1h", "4h", "1d")
MAX_HOLD_BARS = 48
# TradingView の interval の書き方（日足から上は大文字）
_TO_TV = {"1d": "1D", "1w": "1W", "1M": "1M"}
_FROM_TV = {"1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m", "1h": "1h", "4h": "4h", "1D": "1d", "1d": "1d",
            "1W": "1w", "1w": "1w", "1M": "1M"}  # fmt: skip


def hold_bars(hold_ms: int, tf: str) -> int:
    """保有の本数 = ceil(保有 / 時間足の長さ)（保有 0 は 0 本）"""
    step = TIMEFRAME_MS[tf]
    return max(0, -(-hold_ms // step))


def base_timeframe(record: dict) -> str:
    tf = record.get("timeframe")
    if tf in TIMEFRAME_MS:
        return tf
    entry = first_entry_time(record)
    exit_ = (record.get("exit") or {}).get("time")
    hold = max(0, exit_ - entry) if isinstance(entry, int) and isinstance(exit_, int) else 0
    for cand in LADDER:
        if hold_bars(hold, cand) <= MAX_HOLD_BARS:
            return cand
    return LADDER[-1]


def step_up(tf: str) -> str | None:
    """1 段長い足（梯子の次）。日足から上は None"""
    for cand in LADDER:
        if TIMEFRAME_MS[cand] > TIMEFRAME_MS[tf]:
            return cand
    return None


def choose(record: dict, floor: str | None = None) -> str:
    """取引の時間足。floor（前の段で前 50 本が取れなかった足の 1 段上）があれば、それより短い足は選ばない"""
    tf = base_timeframe(record)
    if floor is not None and TIMEFRAME_MS[floor] > TIMEFRAME_MS[tf]:
        return floor
    return tf


def tv_interval(tf: str) -> str:
    return _TO_TV.get(tf, tf)


def from_tv_interval(interval: str) -> str | None:
    return _FROM_TV.get(interval) if isinstance(interval, str) else None
