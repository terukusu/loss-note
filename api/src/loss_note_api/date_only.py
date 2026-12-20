"""日付だけの時刻（Issue #393・設計書 C115・4.2）の純関数。

時刻の無い約定の履歴（株の約定履歴の CSV など）から取り込んだ取引は、エントリーに ``time`` の代わりに日付
``day``（``YYYY-MM-DD``。日本時間の暦日・2000〜2099 年）を持ち、決済は印 ``dateOnly: true`` と、その日の日本時間の
終わり（翌日 0 時の 1 ms 前。満期の足の SQ の日の終わり = ``core/contract-month.ts`` の ``sqEndOf`` と同じ書き方）の
``time`` を持つ。画面の ``core/date-only.ts`` が同じ式を写す（共有の fixture ``date-only.json`` の ``dayEnds`` で
突き合わせる）。I/O・時刻・乱数なし
"""

import datetime
import re

# 末尾は \Z（$ は末尾の改行の前でも当たる）
DAY = re.compile(r"^([0-9]{4})-([0-9]{2})-([0-9]{2})\Z")
MIN_YEAR = 2000
MAX_YEAR = 2099
_DAY_MS = 86_400_000
_JST_MS = 9 * 3_600_000
_EPOCH = datetime.date(1970, 1, 1)


def _date_of(day: object) -> datetime.date | None:
    """形の合う暦にある日（年は問わない）。合わなければ None"""
    m = DAY.match(day) if isinstance(day, str) else None
    if m is None:
        return None
    try:
        return datetime.date(int(m[1]), int(m[2]), int(m[3]))
    except ValueError:
        return None


def is_day_format(day: object) -> bool:
    """``YYYY-MM-DD`` の形で暦にある日か（年の範囲は見ない）"""
    return _date_of(day) is not None


def is_day(day: object) -> bool:
    """保存できる日付か（形・暦にある日・2000〜2099 年）"""
    d = _date_of(day)
    return d is not None and MIN_YEAR <= d.year <= MAX_YEAR


def day_end_ms(day: object) -> int | None:
    """その日の日本時間の終わり（翌日 0 時の 1 ms 前）のエポックのミリ秒。保存できない日付は None"""
    if not is_day(day):
        return None
    d = _date_of(day)
    assert d is not None
    return ((d - _EPOCH).days + 1) * _DAY_MS - _JST_MS - 1


def jst_day_of(ms: int) -> str:
    """エポックのミリ秒 → 日本時間の日付 ``YYYY-MM-DD``（``read_limits.jst_day`` と同じ値。上限のモジュールに
    依存しない）"""
    return (_EPOCH + datetime.timedelta(days=(ms + _JST_MS) // _DAY_MS)).isoformat()


def is_day_end(ms: int) -> bool:
    """日本時間の日の終わり（翌日 0 時の 1 ms 前）か"""
    return (ms + 1 + _JST_MS) % _DAY_MS == 0


def has_date_only(record: dict) -> bool:
    """日付だけの時刻を持つ取引か（決済の印 ``dateOnly: true`` か、``day`` を持つエントリーがある）"""
    exit_ = record.get("exit")
    if isinstance(exit_, dict) and exit_.get("dateOnly") is True:
        return True
    return any(isinstance(e, dict) and "day" in e for e in record.get("entries") or [])
