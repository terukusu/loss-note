"""R4 切り出し（#366）。純関数。時刻は epoch ミリ秒・足の並びは開始の昇順。

- エントリーの足 = 開始がエントリーの時刻以前で最も遅い足。決済の足も同じ
- エントリーの足の前 200 本から、決済の足の後 50 本までを頼む。取れた足が前に多くあれば KEEP_BEFORE 本まで残す（指標の
  助走に使う。#441）。5,000 本（足の入口の上限）を超えたら後ろを切る
- 形成中の足（開始 + 時間足の長さが、その足を出したページを取った時刻より後）は入れない
- 複数のページを重ねたら、同じ開始の足は取った時刻の新しいページの値
"""

from bisect import bisect_right

from loss_note_api.bars import MAX_BARS, TIMEFRAME_MS

BEFORE = 200
KEEP_BEFORE = 450
AFTER = 50
MIN_BEFORE = 50


def index_at_or_before(rows: list[dict], t: int) -> int | None:
    """開始 ≤ t の最も遅い足の位置（無ければ None）"""
    i = bisect_right([r["time"] for r in rows], t) - 1
    return i if i >= 0 else None


def containing(rows: list[dict], t: int, tf: str) -> dict | None:
    """t を含む足（開始 ≤ t ＜ 開始 + 時間足の長さ）"""
    i = index_at_or_before(rows, t)
    if i is None or rows[i]["time"] + TIMEFRAME_MS[tf] <= t:
        return None
    return rows[i]


def bars_before(rows: list[dict], t: int) -> int:
    """エントリーの足より前にある本数（エントリーの足が無ければ 0）"""
    i = index_at_or_before(rows, t)
    return 0 if i is None else i


def merge_pages(pages: list[tuple[int, list[dict]]], tf: str) -> list[dict]:
    """(取った時刻, 足の並び) のページ → 1 つの並び。同じ開始は取った時刻の新しいページの値・形成中の足は除く"""
    step = TIMEFRAME_MS[tf]
    by_time: dict[int, tuple[int, dict]] = {}
    for fetched_at, rows in sorted(pages, key=lambda p: p[0]):
        for r in rows:
            by_time[r["time"]] = (fetched_at, r)
    return [r for t, (fetched_at, r) in sorted(by_time.items()) if t + step <= fetched_at]


def drop_forming(rows: list[dict], tf: str, fetched_at: int) -> list[dict]:
    step = TIMEFRAME_MS[tf]
    return [r for r in rows if r["time"] + step <= fetched_at]


def slice_for(rows: list[dict], entry_ms: int, exit_ms: int, tf: str) -> list[dict]:
    """エントリーの足の前 KEEP_BEFORE 本 〜 決済の足の後 50 本（取れた分だけ）。エントリーの足が無ければ空"""
    i = index_at_or_before(rows, entry_ms)
    if i is None:
        return []
    j = index_at_or_before(rows, exit_ms)
    j = i if j is None or j < i else j
    start = max(0, i - KEEP_BEFORE)
    end = min(len(rows), j + AFTER + 1)
    end = min(end, start + MAX_BARS)
    return [dict(r) for r in rows[start:end]]
