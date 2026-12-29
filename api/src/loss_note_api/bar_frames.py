"""当時の足の時間足を増やす（Issue #441・設計書 C131・ADR-0038）の純関数。I/O なし。

- 初めの 1 枚（``bars/{tradeId}`` と要約 ``bars``。C110）は形も意味も変えない。ほかの時間足は
  ``users/{uid}/barFrames/{tradeId}-{時間足}`` に同じ形の文書を 1 つずつ置き、取引の文書の最上位（``record`` の外）の
  ``barFrames`` に時間足ごとの要約 ``{count, firstTime, lastTime}`` か、取れなかった理由
  ``{reason, at, sources}`` を持つ（取引を直して範囲の外に出た時間足は、
  両方を持つことがある）。取引の応答・一覧・書き出しには出さない（使うのは足の読み出し
  ``GET …/bars?timeframe=`` の ``frames`` だけ）
- 範囲: エントリーの足の前 450 本分の時間 〜 決済の足の後 50 本。平日だけの市場でも 4 時間足が前に 300 本以上残る
  （見える範囲 約 100〜170 本の前に、移動平均などの助走の足を置く。後から足し直さない）。
  1 つの時間足は ``MAX_FRAME_BARS`` 本まで（保有の長い取引の
  短い足はイン付近だけになる）。前が ``MIN_FRAME_BEFORE`` 本に満たない・エントリーを含む足が無いものは作らない
- 組み直し ``aggregate``: 区切りは UTC（4 時間足 = 0・4・8・12・16・20 時、日足 = 0 時）。取り出し元の時間足も
  UTC の区切りなので、混ざっても足の始まりがそろう。夏時間で動かない。値動きの無い区間の足は作らない
"""

from loss_note_api import bars
from loss_note_api.bars import TIMEFRAME_MS
from loss_note_api.bars_attach import checks, slicing
from loss_note_api.bars_attach.timeframes import LADDER

KEY = "barFrames"
COLLECTION = "barFrames"
# 開いたときの時間足（オーナー 2026-12-29）。チャートを作るときも最初に試す
DEFAULT = "4h"
TIMEFRAMES = LADDER
MIN_FRAME_BEFORE = 20
MAX_FRAME_BARS = 2_000


def doc_id(trade_id: str, timeframe: str) -> str:
    return f"{trade_id}-{timeframe}"


def marks_of(doc: dict) -> dict:
    marks = doc.get(KEY)
    return marks if isinstance(marks, dict) else {}


def saved_timeframes(doc: dict) -> list[str]:
    """足の文書を持つ時間足（消すときに使う。範囲は見ない）"""
    return [tf for tf, m in marks_of(doc).items() if isinstance(m, dict) and "count" in m]


def _covers(mark: dict, timeframe: str, entry: int | None) -> bool:
    if entry is None:
        return False
    return mark["firstTime"] <= entry < mark["lastTime"] + TIMEFRAME_MS[timeframe]


def place_of(doc: dict, timeframe: str) -> str | None:
    """その時間足の置き場: ``"base"`` / ``"frame"`` / None（無い・取引を直してエントリーが範囲の外に出た）"""
    entry = bars.first_entry_time(doc.get("record") or {})
    base = doc.get(bars.KEY)
    if base and base["timeframe"] == timeframe and _covers(base, timeframe, entry):
        return "base"
    mark = marks_of(doc).get(timeframe)
    if isinstance(mark, dict) and "count" in mark and _covers(mark, timeframe, entry):
        return "frame"
    return None


# 足の文書を持つ時間足の印の鍵。取れなかった理由（reason・at・sources）と両方持つこともある: 取引を直してエントリーが
# 範囲の外に出た時間足を取り直せなかったとき（文書を消せるように、要約は残す）
_SAVED = ("count", "firstTime", "lastTime")


def _saved_part(mark: dict) -> dict:
    return {k: mark[k] for k in _SAVED if k in mark}


def mark_of(value: dict) -> dict:
    s = bars.summary_of(value)
    return {k: s[k] for k in _SAVED}


def with_marks(doc: dict, values: list[dict], failures: dict[str, str], sources: dict[str, tuple[str, ...]],
               now: int) -> dict:  # fmt: skip
    """付けた時間足の要約と、取れなかった理由を足した取引の文書（見せられる時間足に理由を付けない）。
    sources = 時間足 → その時間足を実際に試した取り出し元（前に試したものに足す）"""
    marks = dict(marks_of(doc))
    for tf, reason in failures.items():
        if place_of(doc, tf) is None:
            old = marks.get(tf) or {}
            names = dict.fromkeys([*(old.get("sources") or ()), *sources.get(tf, ())])
            marks[tf] = {**_saved_part(old), "reason": reason, "at": now, "sources": list(names)}
    for v in values:
        marks[v["timeframe"]] = mark_of(v)
    return {**doc, KEY: marks} if marks else doc


def without_failures(doc: dict) -> dict:
    """取れなかった理由を外した文書（取引の事実を直した後。直した値で取り直せるようにする）"""
    marks = marks_of(doc)
    kept = {tf: saved for tf, m in marks.items() if (saved := _saved_part(m))}
    if kept == marks:
        return doc
    rest = {k: v for k, v in doc.items() if k != KEY}
    return {**rest, KEY: kept} if kept else rest


def aggregate(rows: list[dict], timeframe: str) -> list[dict]:
    """時刻の順の足を長い足へ: 始値 = 最初・高値 = 最大・安値 = 最小・終値 = 最後・出来高 = 和（全部にあるときだけ）"""
    step = TIMEFRAME_MS[timeframe]
    out: list[dict] = []
    for r in rows:
        t = r["time"] - r["time"] % step
        if out and out[-1]["time"] == t:
            b = out[-1]
            b["high"] = max(b["high"], r["high"])
            b["low"] = min(b["low"], r["low"])
            b["close"] = r["close"]
            if "volume" in b:
                if "volume" in r:
                    b["volume"] = round(b["volume"] + r["volume"], 6)
                else:
                    del b["volume"]
        else:
            out.append({**r, "time": t})
    return out


def window(entry: int, exit_: int, timeframe: str, limit: int = MAX_FRAME_BARS) -> tuple[int, int]:
    """頼む期間（前 450 本 + 1 〜 後 50 本 + 1。``limit`` 本まで）。両端は時間足の区切り"""
    step = TIMEFRAME_MS[timeframe]
    start = entry - entry % step - (slicing.KEEP_BEFORE + 1) * step
    end = max(entry, exit_)
    end = end - end % step + (slicing.AFTER + 1) * step
    return start, min(end, start + limit * step)


def cut(rows: list[dict], record: dict, timeframe: str, tolerance: float | None) -> list[dict] | str:
    """形成中の足を除いた並び → この取引の時間足の足か、作らない理由。決済は、範囲に入っていて足があるときだけ照らす。
    tolerance が None なら価格を照らさない（オプション。決済の時刻に足が無くても断らない。#443）"""
    entry = bars.first_entry_time(record)
    if entry is None:
        return "noBarAtTime"
    if slicing.bars_before(rows, entry) < MIN_FRAME_BEFORE:
        return "noBars"
    if slicing.containing(rows, entry, timeframe) is None:
        return "noBarAtTime"
    exit_ = (record.get("exit") or {}).get("time")
    out = slicing.slice_for(rows, entry, exit_ if isinstance(exit_, int) else entry, timeframe)[:MAX_FRAME_BARS]
    for t, price in checks.points_of(record) if tolerance is not None else ():
        if slicing.containing(out, t, timeframe) and checks.price_issue(out, t, price, timeframe, tolerance):
            return "priceMismatch"
    return out
