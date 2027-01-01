"""オプションの 1 時間ごとの気配（Issue #445・設計書 C138・ADR-0041）。保有中の含み損益に使う。

- 取り出し元を差し替えられる形にしたのは #463・C141・ADR-0042
- ここに置くのは、取り出し元によらない処理: 対象の取引（``target_of``）・取引の足 → 限月ごとの問い合わせ
  （``queries_of``）・記憶と待ち合わせ（``OptionPrices``）・返った行の検査（``check_rows``）・応答（``response_of``）
- 取り出し元の口は ``QuoteSource``。足すときはこの口を実装して ``SOURCES`` に名前を足す（手順は docs/data-sources.md。
  足の取り出し元 ``chart_source.ChartSource`` と同じ形）。今あるのは BigQuery の表（``option_bigquery``）だけ
- 使うものは環境変数 ``LOSS_NOTE_OPTION_PRICES_SOURCE``（空 = ``bigquery``）。その取り出し元の設定が無ければ使わない =
  既定。知らない名前も使わず、起動のログ ``option_prices_unknown`` に残す
- 取り出し元が無くても、使えないのはオプションの含み損益だけ。画面には ``mark_of`` の印で理由を渡す
- 対象は日経225 のオプション（乗数 1,000・月次の限月・円）の足を持つ取引
- 読めた限月は記憶の中に置く（最近の行は入れ直されることがあるので、保有の終わりが
  近ければ短く）。同じ問い合わせが走っている間に来た要求は、その結果を待つ
- 読めた気配は取引と一緒に保存する（#508・C162。``saved_doc``・``saved_response``）: 保有の終わりから
  ``SETTLED_MS`` たち、どの足にも値のあるものだけ。次からは
  表を読まずにこれを返す = 表が無くなっても・取り出し元の設定が無くても見られる。足（限月・行使価格・時刻）を直した取引では使わずに読み直す
"""

import json
import math
import re
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Protocol

from loss_note_api import chart_symbols
from loss_note_api.logs import log_event
from loss_note_api.store import Store

SOURCE_VAR = "LOSS_NOTE_OPTION_PRICES_SOURCE"
DEFAULT_SOURCE = "bigquery"
MAX_MONTHS = 2  # 1 件の取引で読む限月の数
DEADLINE_SECONDS = 12.0
FRESH_SECONDS = 600  # 保有の終わりから SETTLED_MS たっていない問い合わせを記憶に置く長さ
CACHE_SECONDS = 6 * 3600
SETTLED_MS = 2 * 86_400_000
CACHE_ENTRIES = 32
SAVED_VERSION = 1
MAX_SAVED_BYTES = 900_000  # Firestore の文書の上限 1 MiB の内側
HOUR_MS = 3_600_000
LARGE_MULTIPLIER = 1000
TYPES = {"C": 1, "P": 2}
# 仲値を値段とみなしてよい、買い気配と売り気配の幅の上限: 仲値に対する割合か、幅そのもの（円）の大きいほう。
# 2026-08〜12 の気配で、幅が仲値を超えた時間の仲値は、約定と平均で 1.5 倍以上ずれていた（5 割以下なら 1 割前後）。
# 安いオプションは幅が仲値の何倍あってもふつうで、ずれは幅の半分 = 12.5 円まで
MAX_SPREAD_RATIO = 0.5
MAX_SPREAD_YEN = 25
# 気配のある物（chart_symbols の「同じ物」の ID）
_TARGET = {"nikkei225": chart_symbols.Symbol("nikkei225", "JPY", "index")}


class PricesUnavailable(RuntimeError):
    """読めなかった。args[0] は理由の短い名前だけ"""


class PricesOverBudget(PricesUnavailable):
    """1 日の上限に達した（問い合わせを送っていない）"""


@dataclass(frozen=True)
class MonthQuery:
    """限月 1 つの問い合わせ（first_day〜last_day = 最終取引日の範囲。start〜end = 時間の始まりの範囲。epoch ミリ秒）"""

    first_day: date
    last_day: date
    strikes: tuple[int, ...]
    kinds: tuple[int, ...]
    start: int
    end: int


@dataclass(frozen=True)
class Rows:
    points: dict[tuple[int, int], list[tuple[int, float | None]]]  # (種類, 行使価格) → [(気配の時刻, 仲値)]
    times: dict[int, int]  # 時間の始まり → 行使価格によらず最後に気配を見た時刻
    count: int


# 読めた限月を渡す先
type Keep = Callable[[MonthQuery, Rows], None]


def mid_of(bid: float | None, ask: float | None) -> float | None:
    """買い気配と売り気配 → 仲値。どちらかが無い・逆転している・幅が開きすぎている（195 / 2,000 など、片側に
    形だけの気配が残った時間）なら、値段が分からないので None"""
    if not bid or not ask or bid > ask:
        return None
    mid = (bid + ask) / 2
    return mid if ask - bid <= max(MAX_SPREAD_YEN, mid * MAX_SPREAD_RATIO) else None


class QuoteSource(Protocol):
    """気配の取り出し元の口。

    ``fetch`` は限月ごとの問い合わせを受け、読めた限月から 1 つずつ ``keep(q, rows)`` に渡す（途中で失敗しても、
    渡した分は次から読み直さない）。``deadline``（``time.monotonic`` の秒）までに、全部を渡して返るか、
    ``PricesUnavailable``（1 日の上限なら ``PricesOverBudget``）を投げる。仲値は ``mid_of`` で作る。
    同時の本数・費用の上限・応答の大きさ・ログは実装が守る。例外の理由は短い名前だけ（応答の本文・接続先・表の名前を入れない）
    """

    def fetch(self, queries: list[MonthQuery], deadline: float, keep: Keep) -> None: ...


# ── 対象の取引と、問い合わせの組み立て ──


def target_of(trade: dict, instrument: dict | None) -> bool:
    """日経225 のオプションの足を持つ円の取引か（この取引だけ気配を読む入口を開く）"""
    snapshot = trade.get("snapshot") or {}
    inst = snapshot.get("instrument") or {}
    if not (trade.get("record") or {}).get("legs") or inst.get("priceCurrency") != "JPY":
        return False
    return chart_symbols.symbol_for(trade, instrument, _TARGET) is not None


def mark_of(prices: "OptionPrices | None", trade: dict, instrument: dict | None) -> bool | str:
    """足を持つ取引の応答に付ける印: True = 読める / ``notTarget`` = 対象でない銘柄（設定によらない） /
    ``noSource`` = この環境に取り出し元が無い"""
    if not target_of(trade, instrument):
        return "notTarget"
    return True if prices is not None else "noSource"


def sq_day(month: object) -> date | None:
    """月次の限月 → SQ の日（第 2 金曜。祝日の繰り上げは見ない）。日付の形（週次）は、第 2 金曜のときだけ"""
    m = re.fullmatch(r"([0-9]{4})-([0-9]{2})(?:-([0-9]{2}))?", month, re.ASCII) if isinstance(month, str) else None
    if m is None or not 1 <= int(m[2]) <= 12 or int(m[1]) < 1:
        return None
    first = date(int(m[1]), int(m[2]), 1)
    day = first + timedelta(days=(4 - first.weekday()) % 7 + 7)
    return day if m[3] is None or int(m[3]) == day.day else None


def _whole(v: object) -> int | None:
    return int(v) if isinstance(v, int | float) and not isinstance(v, bool) and v > 0 and v == int(v) else None


def leg_key(leg: dict) -> tuple[date, int, int] | None:
    """足 → (SQ の日, 種類, 行使価格)。表に無い形（週次・端数の行使価格）は None"""
    day, strike, kind = sq_day(leg.get("contractMonth")), _whole(leg.get("strike")), TYPES.get(leg.get("optionType"))
    return None if day is None or strike is None or kind is None else (day, kind, strike)


def queries_of(trade: dict) -> list[MonthQuery]:
    """取引の足 → 限月ごとの問い合わせ（読むものが無い・時刻が足りない・限月が多すぎれば空）。

    時間の範囲は、建てた時刻のある 1 時間から決済の時刻のある 1 時間まで（始まりの時刻で絞る）
    """
    legs = trade["record"]["legs"]
    if _whole(((trade.get("snapshot") or {}).get("instrument") or {}).get("multiplier")) != LARGE_MULTIPLIER:
        return []
    months: dict[date, list[tuple[int, int, int, int]]] = {}
    for leg in legs:
        key = leg_key(leg)
        opened, closed = (leg.get(k) or {} for k in ("entry", "exit"))
        if key is None or type(opened.get("time")) is not int:
            return []
        day, kind, strike = key
        # 満期で消えた足は SQ の値が決まる時刻（日本時間 9 時 = UTC 0 時）まで
        sq = int(datetime(day.year, day.month, day.day, tzinfo=UTC).timestamp() * 1000)
        end = sq if closed.get("kind") == "expired" else closed.get("time")
        if type(end) is not int:
            return []
        months.setdefault(day, []).append((kind, strike, opened["time"], min(end, sq)))
    if len(months) > MAX_MONTHS:
        return []
    out = []
    for day, rows in sorted(months.items()):
        first, last = min(r[2] for r in rows), max(r[3] for r in rows)
        start, end = first - first % HOUR_MS, last + -last % HOUR_MS
        if start < end:
            out.append(MonthQuery(day - timedelta(days=7), day - timedelta(days=1),
                                  tuple(sorted({r[1] for r in rows})), tuple(sorted({r[0] for r in rows})),
                                  start, end))  # fmt: skip
    return out


def response_of(trade: dict, found: Mapping[date, Rows]) -> dict:
    """応答: 足ごとの仲値（1 時間に 1 つ。time = その時間に最後に気配を見た時刻。mid が null = 買い手がいない・
    幅が開きすぎた）と、行使価格によらず気配を見ていた時刻 times"""
    out = []
    times: dict[int, int] = {}
    for rows in found.values():
        for t, at in rows.times.items():
            times[t] = max(at, times.get(t, at))
    for leg in trade["record"]["legs"]:
        key = leg_key(leg)
        rows = found.get(key[0]) if key else None
        points = rows.points.get(key[1:], []) if rows and key else []
        out.append({"id": leg["id"], "points": [{"time": at, "mid": mid} for at, mid in points]})
    return {"legs": out, "times": [times[t] for t in sorted(times)]}


def check_rows(rows: Rows, q: MonthQuery) -> None:
    """どの取り出し元の行にも掛ける検査。1 つでも形が違えば全部使わない"""

    def hour_of(at: object) -> int:
        if type(at) is not int or not q.start <= at < q.end:
            raise PricesUnavailable("shape")
        return at - at % HOUR_MS

    if any(t != hour_of(at) for t, at in rows.times.items()):
        raise PricesUnavailable("shape")
    for (kind, strike), series in rows.points.items():
        hours = [hour_of(at) for at, _ in series]
        if (kind not in q.kinds or strike not in q.strikes or any(h not in rows.times for h in hours)
                or any(a >= b for a, b in zip(hours, hours[1:], strict=False))
                or not all(mid is None or math.isfinite(mid) and mid > 0 for _, mid in series)):  # fmt: skip
            raise PricesUnavailable("shape")


def _key_of(trade: dict) -> str | None:
    """保存した気配が今の足のものかを見分ける鍵（読むものが無い取引は None）"""
    queries = queries_of(trade)
    if not queries:
        return None
    legs = [[leg["id"], *(str(x) for x in leg_key(leg) or ())] for leg in trade["record"]["legs"]]
    return json.dumps([legs, [[str(q.last_day), q.start, q.end] for q in queries]], separators=(",", ":"))


def can_save(trade: dict, now: int) -> bool:
    """保有の終わりから日がたち、気配の行がもう入れ直されない取引か"""
    queries = queries_of(trade)
    return bool(queries) and all(now - q.end > SETTLED_MS for q in queries)


def saved_doc(trade: dict, response: dict, now: int) -> dict | None:
    """保存の文書（保存しないなら None）: 日がたっていない・値の 1 つも無い足がある・大きすぎるものは保存しない"""
    if not can_save(trade, now) or not all(any(p["mid"] is not None for p in x["points"]) for x in response["legs"]):
        return None
    text = json.dumps(response, separators=(",", ":"))
    if len(text) > MAX_SAVED_BYTES:
        return None
    return {"schemaVersion": SAVED_VERSION, "key": _key_of(trade), "prices": text, "savedAt": now}


def saved_response(trade: dict, doc: dict | None) -> dict | None:
    """保存した気配 → 応答（無い・今の足のものでない・知らない版は None）"""
    if doc is None or doc.get("schemaVersion") != SAVED_VERSION or doc.get("key") != _key_of(trade):
        return None
    return json.loads(doc["prices"])


class OptionPrices:
    """気配の読み手（インスタンスに 1 つ。取り出し元は 1 つ）"""

    def __init__(self, source: QuoteSource, clock: Callable[[], int], *,
                 monotonic: Callable[[], float] = time.monotonic):  # fmt: skip
        self._source, self._clock = source, clock
        self._now = monotonic
        self._lock = threading.Lock()
        self._going: dict[MonthQuery, threading.Event] = {}
        self._cache: OrderedDict[MonthQuery, tuple[float, Rows]] = OrderedDict()

    def read(self, trade: dict) -> dict:
        """取引の足ごとの気配。読むものが無ければ問い合わせを送らない"""
        queries = queries_of(trade)
        found = {q: rows for q in queries if (rows := self._cached(q)) is not None}
        missing = [q for q in queries if q not in found]
        if missing:
            with self._lock:
                others = [self._going[q] for q in missing if q in self._going]
                mine = [q for q in missing if q not in self._going]
                done = threading.Event()
                self._going |= dict.fromkeys(mine, done)
            try:
                # 押さえる直前に終わった同じ問い合わせがあれば、その結果を使う
                found |= {q: rows for q in mine if (rows := self._cached(q)) is not None}
                if send := [q for q in mine if q not in found]:
                    found |= self._fetch(send)
            finally:
                with self._lock:
                    for q in mine:
                        del self._going[q]
                done.set()
            found |= self._joined([q for q in missing if q not in mine], others)
        return response_of(trade, {q.last_day + timedelta(days=1): rows for q, rows in found.items()})

    def _joined(self, queries: list[MonthQuery], others: list[threading.Event]) -> dict[MonthQuery, Rows]:
        """ほかの要求が走らせている同じ問い合わせの結果を待つ（読めなければ、送り直さずに読めなかったとする）"""
        until = self._now() + DEADLINE_SECONDS
        for e in others:
            e.wait(max(0.0, until - self._now()))
        out = {q: rows for q in queries if (rows := self._cached(q)) is not None}
        if len(out) < len(queries):
            log_event(event="option_prices", reason="joined")
            raise PricesUnavailable("joined")
        return out

    def _cached(self, q: MonthQuery) -> Rows | None:
        with self._lock:
            hit = self._cache.get(q)
            keep = CACHE_SECONDS if self._clock() - q.end > SETTLED_MS else FRESH_SECONDS
            if hit is None or self._now() - hit[0] > keep:
                self._cache.pop(q, None)
                return None
            self._cache.move_to_end(q)
            return hit[1]

    def _keep(self, q: MonthQuery, rows: Rows) -> None:
        with self._lock:
            self._cache[q] = (self._now(), rows)
            self._cache.move_to_end(q)
            while len(self._cache) > CACHE_ENTRIES:
                self._cache.popitem(last=False)

    def _fetch(self, queries: list[MonthQuery]) -> dict[MonthQuery, Rows]:
        out: dict[MonthQuery, Rows] = {}

        def keep(q: MonthQuery, rows: Rows) -> None:
            check_rows(rows, q)
            out[q] = rows
            self._keep(q, rows)

        try:
            self._source.fetch(queries, self._now() + DEADLINE_SECONDS, keep)
        except PricesUnavailable:
            raise
        except Exception:
            log_event(event="option_prices", reason="unexpected")
            raise PricesUnavailable("unexpected") from None  # 文言は持ち出さない
        if any(q not in out for q in queries):
            raise PricesUnavailable("incomplete")
        return out


def _bigquery(env, project, store, clock, open_fn) -> QuoteSource | None:
    from loss_note_api import option_bigquery

    return option_bigquery.from_env(env, project, store, clock, open_fn)


# 設定の名前 → 取り出し元（設定が足りなければ None）
SOURCES: dict[str, Callable[..., QuoteSource | None]] = {"bigquery": _bigquery}


def from_env(env: Mapping[str, str], project: str, store: Store, clock: Callable[[], int],
             open_fn: Callable | None = None) -> OptionPrices | None:  # fmt: skip
    """環境変数 → 読み手（取り出し元の設定が無い・知らない名前は None = オプションの含み損益だけ使えない）"""
    make = SOURCES.get((env.get(SOURCE_VAR) or "").strip().lower() or DEFAULT_SOURCE)
    if make is None:
        log_event(event="option_prices_unknown", var=SOURCE_VAR)
        return None
    source = make(env, project, store, clock, open_fn)
    return None if source is None else OptionPrices(source, clock)
