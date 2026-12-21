"""足の置き場（#410・設計書 4.9 の R6・C119）の覆う範囲・食い違い・続きの範囲。純関数。

時刻はすべて epoch ミリ秒（足の開始・取った時刻）。``date_from`` / ``date_to`` は頼んだ窓の UTC の日付の文字。

- 覆う範囲 ``page_span``: 窓（``date_from`` / ``date_to``）のある応答は、古い端 = ``has_more`` なら最も古い足、
  そうでなければ ``date_from`` の 0 時（UTC）と最も古い足の早いほう。新しい端 = ``date_to`` の 0 時（UTC）と
  「取った時刻 − 時間足の長さ」の早いほう（確定していない足を数えない）。窓の無い応答（``--reuse`` で来た応答・
  窓を持たないテストのページ）は今までの読み = 古い端は ``has_more`` なら最も古い足・そうでなければ −∞、
  新しい端は +∞
- 鎖: 同じ (記号, 時間足) の応答 P が ``has_more`` で ``next_date_to`` = X を指し、後に取った応答 Q の ``date_to``
  が X なら、Q の新しい端を P の古い端まで伸ばす（ただし Q の「取った時刻 − 時間足の長さ」を超えない）
- 食い違い ``drop_conflicts``: 取った時刻の新しい順に見て、残した応答と「両方が確定した足として持つ同じ開始の足」
  の始値・高値・安値・終値が 1 つでも違う応答はまるごと使わない（出来高は見ない）
- 続きの範囲 ``segments``: 範囲が重なる・接する応答をまとめる。足は ``slicing.merge_pages``（同じ開始は取った
  時刻の新しい応答の値・形成中の足を除く）

結果は入力の並びによらない（取った時刻と中身で決まる並びにしてから見る）。
"""

from dataclasses import dataclass
from datetime import UTC, datetime

from loss_note_api.bars import TIMEFRAME_MS
from loss_note_api.bars_attach import slicing

DAY_MS = 86_400_000
NEG = float("-inf")
POS = float("inf")
_PRICES = ("open", "high", "low", "close")


@dataclass(frozen=True)
class Segment:
    """続きの範囲（lo 〜 hi を切れ目なく覆う応答のまとまり）"""

    lo: float
    hi: float
    rows: list[dict]
    pages: int
    exhausted: bool  # 古い側を見終えた（窓の無い応答の今までの読み・次のページの無い has_more の応答）
    next_date_to: str | None  # 古い端の応答の次のページ（has_more のときだけ）
    floor: bool  # 古い端が頼んだ date_from（has_more でない窓のある応答）= その日より前は頼んでいない
    windowed: bool  # 古い端の応答に窓がある


def day_ms(day) -> int | None:
    """UTC の日付の文字（先頭の YYYY-MM-DD）→ その日の 0 時の epoch ミリ秒（読めなければ None）"""
    if not isinstance(day, str):
        return None
    try:
        return int(datetime.strptime(day[:10], "%Y-%m-%d").replace(tzinfo=UTC).timestamp() * 1000)
    except ValueError:
        return None


def windowed(page) -> bool:
    return day_ms(page.date_from) is not None or day_ms(page.date_to) is not None


def order_key(page) -> tuple:
    """取った時刻 → 中身の順（同じ時刻の応答も入力の並びによらず決まる）"""
    rows = tuple((r["time"], *(r[k] for k in _PRICES), r.get("volume", -1)) for r in page.rows)
    return (page.fetched_at, rows, page.has_more, page.next_date_to or "", page.date_from or "", page.date_to or "")


def page_span(page, step: int, chained_lo: int | None = None) -> tuple[float, float]:
    oldest = page.rows[0]["time"]
    if not windowed(page):
        return (oldest if page.has_more else NEG), POS
    frm = day_ms(page.date_from)
    lo = oldest if page.has_more or frm is None else min(frm, oldest)
    cap = page.fetched_at - step
    to = day_ms(page.date_to)
    hi = cap if to is None else min(to, cap)
    if chained_lo is not None:
        hi = max(hi, min(chained_lo, cap))
    return lo, hi


def _confirmed(page, step: int, at: int) -> dict[int, dict]:
    return {r["time"]: r for r in page.rows if r["time"] + step <= at}


def _conflict(a, b, step: int) -> bool:
    at = min(a.fetched_at, b.fetched_at)
    bb = _confirmed(b, step, at)
    for t, r in _confirmed(a, step, at).items():
        other = bb.get(t)
        if other is not None and any(r[k] != other[k] for k in _PRICES):
            return True
    return False


def drop_conflicts(pages: list, step: int) -> tuple[list, int]:
    """(残した応答, 使わなかった応答の数)。残りのどの 2 つも、確定した同じ開始の足の OHLC が等しい"""
    kept: list = []
    dropped = 0
    for p in sorted(pages, key=order_key, reverse=True):
        if any(_conflict(p, k, step) for k in kept):
            dropped += 1
        else:
            kept.append(p)
    return sorted(kept, key=order_key), dropped


def _chained(pages: list) -> list[int | None]:
    out: list[int | None] = []
    for q in pages:
        lo = None
        if day_ms(q.date_to) is not None:
            for p in pages:
                if (p is not q and p.has_more and p.next_date_to and p.next_date_to == q.date_to
                        and p.fetched_at < q.fetched_at):  # fmt: skip
                    lo = p.rows[0]["time"] if lo is None else max(lo, p.rows[0]["time"])
        out.append(lo)
    return out


def _segment(items: list, tf: str) -> Segment:
    ps = sorted((p for _, _, p in items), key=order_key)
    oldest = min(ps, key=lambda p: (p.rows[0]["time"], order_key(p)))
    lo_page = min(items, key=lambda it: (it[0], order_key(it[2])))[2]
    win = windowed(oldest)
    more = oldest.has_more and bool(oldest.next_date_to)
    exhausted = (not more) if not win else (oldest.has_more and not oldest.next_date_to)
    return Segment(
        lo=min(it[0] for it in items),
        hi=max(it[1] for it in items),
        rows=slicing.merge_pages([(p.fetched_at, p.rows) for p in ps], tf),
        pages=len(ps),
        exhausted=exhausted,
        next_date_to=oldest.next_date_to if more else None,
        floor=windowed(lo_page) and not lo_page.has_more and day_ms(lo_page.date_from) is not None,
        windowed=win,
    )


def segments(pages: list, tf: str) -> list[Segment]:
    """続きの範囲（lo の昇順・互いに重ならない）。失敗の応答・足の無い応答は入れない"""
    step = TIMEFRAME_MS[tf]
    ps = sorted((p for p in pages if not p.failed and p.rows), key=order_key)
    spans = [(*page_span(p, step, c), p) for p, c in zip(ps, _chained(ps), strict=True)]
    spans = sorted((s for s in spans if s[0] <= s[1]), key=lambda s: (s[0], s[1], order_key(s[2])))
    out: list[Segment] = []
    cur: list = []
    hi = NEG
    for s in spans:
        if cur and s[0] > hi:
            out.append(_segment(cur, tf))
            cur = []
        cur.append(s)
        hi = max(hi, s[1]) if len(cur) > 1 else s[1]
    if cur:
        out.append(_segment(cur, tf))
    return out


def containing(segs: list[Segment], t: int) -> Segment | None:
    """t を含む続きの範囲（lo ≤ t ＜ hi）"""
    return next((s for s in segs if s.lo <= t < s.hi), None)
