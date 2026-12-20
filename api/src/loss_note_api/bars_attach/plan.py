"""R1 対象と R3・R6 の取得の頼み（#366）。純関数。

- 対象 = 振り返り待ち（``record.pendingReview is True``）で、足の要約が無く、エントリーの時刻のある取引。
  ``replace`` の ID だけは要約があっても対象（付け直す = 置き換わる）。答えのある取引は対象にしない
- (記号, 時間足) の組ごとに、対象の全取引の範囲を覆う 1 回の取得（列の形・8,000 本）。窓は
  最も早いエントリー − 200 本 − 1 日 〜 最も遅い決済 + 50 本 + 1 日（日付は UTC）。取り込んだページで
  エントリーの足の前 200 本が無く、古い側が残っていれば ``next_date_to`` で次のページ
- 記号が自動の株の記号（``symbols.auto_stock``。検査と同じ決め方）の取引は、窓を
  エントリー − 200 本 × 5 − 7 日 〜 決済 + 50 本 × 5 + 7 日 に広げる
  （#393・C118。5 = 24 時間 ÷ 東証の立会 5 時間の切り上げ・7 日 = 土日と年末年始の休み）
- 取り込んだページで古い側が尽きてもエントリーの足の前 50 本が無ければ、1 段長い足へ（1d でも無ければ ``noBars``）
"""

from dataclasses import dataclass, field
from datetime import UTC, datetime

from loss_note_api.bars import KEY, TIMEFRAME_MS, first_entry_time
from loss_note_api.bars_attach import slicing, symbols, timeframes

COUNT = 8000
FORMAT = "columns"
_DAY_MS = 86_400_000
STOCK_SESSION_FACTOR = 5
STOCK_MARGIN_MS = 7 * _DAY_MS


@dataclass(frozen=True)
class Page:
    """取り込んだ応答 1 つ（rows は形成中の足を含む応答のまま。fetched_at = 取った時刻の epoch ミリ秒）"""

    symbol: str
    timeframe: str
    fetched_at: int
    rows: list[dict]
    has_more: bool
    next_date_to: str | None
    currency: str | None
    failed: bool = False


@dataclass
class Group:
    """(記号, 時間足) ごとに重ねたページ"""

    symbol: str
    timeframe: str
    rows: list[dict]
    currency: str | None
    exhausted: bool
    next_date_to: str | None


@dataclass(frozen=True)
class Resolution:
    symbol: str | None
    timeframe: str | None
    status: str  # "ready" / "fetch"（まだ取っていない）/ "page"（次のページ）/ 理由（noSymbol・noBars）
    date_to: str | None = None
    stock: bool = False  # 自動の株の記号（symbols.auto_stock。窓を広げる・検査で含む足の無い点を見ない）


@dataclass
class Targets:
    items: list[tuple[str, dict]] = field(default_factory=list)
    excluded: dict[str, int] = field(default_factory=lambda: {"answered": 0, "hasBars": 0, "noEntryTime": 0})


def group_key(symbol: str, tf: str) -> tuple[str, str]:
    return symbol.upper(), tf


def targets(trades: list[tuple[str, dict]], replace: frozenset[str] = frozenset()) -> Targets:
    out = Targets()
    for tid, doc in trades:
        record = doc.get("record") or {}
        if record.get("pendingReview") is not True:
            out.excluded["answered"] += 1
        elif doc.get(KEY) and tid not in replace:
            out.excluded["hasBars"] += 1
        elif first_entry_time(record) is None:
            out.excluded["noEntryTime"] += 1
        else:
            out.items.append((tid, doc))
    return out


def build_groups(pages: list[Page]) -> dict[tuple[str, str], Group]:
    by: dict[tuple[str, str], list[Page]] = {}
    for p in pages:
        by.setdefault(group_key(p.symbol, p.timeframe), []).append(p)
    out = {}
    for key, ps in by.items():
        rows = slicing.merge_pages([(p.fetched_at, p.rows) for p in ps if not p.failed], key[1])
        with_rows = [p for p in ps if p.rows and not p.failed]
        oldest = min(with_rows, key=lambda p: p.rows[0]["time"]) if with_rows else None
        newest = max(ps, key=lambda p: p.fetched_at)
        exhausted = oldest is None or not oldest.has_more or not oldest.next_date_to
        currency = next((p.currency for p in sorted(ps, key=lambda p: -p.fetched_at) if p.currency), None)
        out[key] = Group(newest.symbol, key[1], rows, currency, exhausted, None if exhausted else oldest.next_date_to)
    return out


def resolve(doc: dict, instrument: dict | None, table: dict[str, str], groups: dict[tuple[str, str], Group],
            stuck: frozenset[tuple[str, str, str]] = frozenset()) -> Resolution:  # fmt: skip
    """stuck = 前に頼んで取り込んだのに、まだ同じ ``next_date_to`` を指す (記号, 時間足, date_to)。
    古い側が尽きたとみなす（ページが進まない応答で同じ頼みを出し続けない）"""
    record = doc.get("record") or {}
    symbol, reason = symbols.symbol_of(doc, instrument, table)
    if symbol is None:
        return Resolution(None, None, reason or "noSymbol")
    stock = symbols.auto_stock(doc, instrument, table)
    entry = first_entry_time(record)
    tf: str | None = timeframes.choose(record)
    while tf is not None:
        g = groups.get(group_key(symbol, tf))
        if g is None:
            return Resolution(symbol, tf, "fetch", stock=stock)
        before = slicing.bars_before(g.rows, entry) if g.rows else 0
        exhausted = g.exhausted or (group_key(symbol, tf) + (g.next_date_to,)) in stuck
        if g.rows and slicing.index_at_or_before(g.rows, entry) is not None and (
            before >= slicing.BEFORE or (exhausted and before >= slicing.MIN_BEFORE)
        ):
            return Resolution(symbol, tf, "ready", stock=stock)
        if not exhausted:
            return Resolution(symbol, tf, "page", g.next_date_to, stock=stock)
        tf = timeframes.step_up(tf)
    return Resolution(symbol, None, "noBars", stock=stock)


def page_history(history: list[dict], resolutions: dict[str, Resolution], pages_count: int) -> list[dict]:
    """次のページの頼みの記録（初めて出した頼みだけ、そのときの取り込み済みの応答の数と一緒に足す）"""
    known = {(h["symbol"].upper(), h["timeframe"], h["date_to"]) for h in history}
    out = list(history)
    for r in resolutions.values():
        if r.status != "page":
            continue
        key = group_key(r.symbol, r.timeframe) + (r.date_to,)
        if key not in known:
            known.add(key)
            out.append({"symbol": r.symbol, "timeframe": r.timeframe, "date_to": r.date_to, "pages": pages_count})
    return out


def stuck_of(history: list[dict], pages_count: int) -> frozenset[tuple[str, str, str]]:
    """頼んだ後に応答を取り込んだ（応答の数が増えた）のに、まだ同じ date_to を指す頼み = ページが進まない"""
    return frozenset((h["symbol"].upper(), h["timeframe"], h["date_to"]) for h in history if h["pages"] < pages_count)


def _day(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=UTC).strftime("%Y-%m-%d")


def requests(items: list[tuple[str, dict]], resolutions: dict[str, Resolution]) -> list[dict]:
    """取得の頼み（(記号, 時間足, 頁) ごとに 1 つ）。並びは記号・時間足の順"""
    windows: dict[tuple[str, str, str | None], list[int]] = {}
    for tid, doc in items:
        r = resolutions[tid]
        if r.status not in ("fetch", "page"):
            continue
        record = doc.get("record") or {}
        step = TIMEFRAME_MS[r.timeframe]
        entry = first_entry_time(record)
        exit_ = (record.get("exit") or {}).get("time")
        exit_ = exit_ if isinstance(exit_, int) else entry
        if r.stock:
            lo = entry - slicing.BEFORE * step * STOCK_SESSION_FACTOR - STOCK_MARGIN_MS
            hi = max(exit_, entry) + slicing.AFTER * step * STOCK_SESSION_FACTOR + STOCK_MARGIN_MS
        else:
            lo = entry - slicing.BEFORE * step - _DAY_MS
            hi = max(exit_, entry) + slicing.AFTER * step + _DAY_MS
        key = (r.symbol, r.timeframe, r.date_to if r.status == "page" else None)
        w = windows.setdefault(key, [lo, hi])
        w[0], w[1] = min(w[0], lo), max(w[1], hi)
    out = []
    for (symbol, tf, page_to), (lo, hi) in sorted(windows.items(), key=lambda kv: (kv[0][0], kv[0][1], kv[0][2] or "")):
        out.append({"symbol": symbol, "timeframe": tf, "interval": timeframes.tv_interval(tf), "date_from": _day(lo),
                    "date_to": page_to or _day(hi), "count": COUNT, "format": FORMAT})  # fmt: skip
    return out
