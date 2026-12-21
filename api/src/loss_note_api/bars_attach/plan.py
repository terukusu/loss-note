"""R1 対象と R3・R6 の取得の頼み（#366）。純関数。

- 対象 = 振り返り待ち（``record.pendingReview is True``）で、足の要約が無く、エントリーの時刻のある取引。
  ``replace`` の ID だけは要約があっても対象（付け直す = 置き換わる）。答えのある取引は対象にしない
  （依頼の印のある取引は次）
- 依頼の取引（#404 の PR-C・C122）: 足の依頼の印（``barsRequest``。C120）のある取引は、答えのある取引も対象。
  付けられなかった理由のある印は ``retry_failed``（``--retry-failed``）のときだけ対象（無ければ ``failed`` に数える）。
  振り返り待ちでも印に理由があれば同じ（同じ理由の取引で 1 日の上限を使わない）。印の無い取引は今のまま。
  対象の並びは依頼の取引が先、取得の頼み（``requests`` の ``first``）も依頼の取引を含む組が先
- (記号, 時間足) の組ごとに、対象の全取引の範囲を覆う 1 回の取得（列の形・8,000 本）。窓は
  最も早いエントリー − 200 本 − 1 日 〜 最も遅い決済 + 50 本 + 1 日（日付は UTC）。取り込んだページで
  エントリーの足の前 200 本が無く、古い側が残っていれば ``next_date_to`` で次のページ
- 記号が自動の株の記号（``symbols.auto_stock``。検査と同じ決め方）の取引は、窓を
  エントリー − 200 本 × 5 − 7 日 〜 決済 + 50 本 × 5 + 7 日 に広げる
  （#393・C118。5 = 24 時間 ÷ 東証の立会 5 時間の切り上げ・7 日 = 土日と年末年始の休み）
- 取り込んだページで古い側が尽きてもエントリーの足の前 50 本が無ければ、1 段長い足へ（1d でも無ければ ``noBars``）
- 足の置き場（#410・C119）: ページを (記号, 時間足) ごとの続きの範囲（``coverage.segments``）にまとめ、取引の
  エントリーを含む続きの範囲がエントリー 〜 決済を覆い（決済 ＜ 新しい端）、前 200 本（古い端が取引の窓の古い端
  以前なら 50 本）あれば足りる。足りなければ取引の窓のうち覆っていない側だけを頼む（重なった端を 1 日重ねて切る）。
  決済の足がまだ確定していない（決済 ≥ 今 − 時間足の長さ）取引は頼まない（``wait``。付ける段で ``noBarAtTime``）。
  頼みは (記号, 時間足) ごとに 1 件。窓の無いページだけなら今までと同じ判定
"""

from dataclasses import dataclass, field
from datetime import UTC, datetime

from loss_note_api import bars_request
from loss_note_api.bars import KEY, TIMEFRAME_MS, first_entry_time
from loss_note_api.bars_attach import coverage, slicing, symbols, timeframes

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
    date_from: str | None = None  # 頼んだ窓（UTC の日付。取り込みで頼みと照らせた応答だけ。#410）
    date_to: str | None = None


@dataclass
class Group:
    """(記号, 時間足) ごとに重ねたページ"""

    symbol: str
    timeframe: str
    rows: list[dict]
    currency: str | None
    exhausted: bool
    next_date_to: str | None
    segments: list[coverage.Segment] = field(default_factory=list)  # 続きの範囲（#410）
    dropped: int = 0  # 値が食い違って使わなかった応答の数


@dataclass(frozen=True)
class Resolution:
    symbol: str | None
    timeframe: str | None
    # "ready" / "fetch"（まだ取っていない・覆っていない側）/ "page"（次のページ）/
    # "wait"（決済の足がまだ確定していない。頼まない）/ 理由（noSymbol・noBars）
    status: str
    date_to: str | None = None  # page の次のページ・fetch の切った新しい端（None = 取引の窓のまま）
    stock: bool = False  # 自動の株の記号（symbols.auto_stock。窓を広げる・検査で含む足の無い点を見ない）
    date_from: str | None = None  # fetch の切った古い端（None = 取引の窓のまま。#410）


@dataclass
class Targets:
    items: list[tuple[str, dict]] = field(default_factory=list)
    excluded: dict[str, int] = field(default_factory=lambda: {"answered": 0, "hasBars": 0, "noEntryTime": 0})
    failed: int = 0  # 付けられなかった理由のある依頼で、明示の指定が無いので対象にしない件数（#404 の PR-C）
    requested: int = 0  # 対象のうち依頼の取引の件数（items の先頭 requested 件）
    retried: int = 0  # requested のうち、理由のある依頼（retry_failed で対象にした）の件数
    requests: frozenset[str] = frozenset()  # 対象の依頼の取引の ID


def group_key(symbol: str, tf: str) -> tuple[str, str]:
    return symbol.upper(), tf


def targets(trades: list[tuple[str, dict]], replace: frozenset[str] = frozenset(),
            retry_failed: bool = False) -> Targets:  # fmt: skip
    """R1（印の無い取引は #366 のまま）と依頼の取引（#404 の PR-C）。len(items) + Σexcluded + failed = 入力の件数"""
    out = Targets()
    asked: list[tuple[str, dict]] = []
    rest: list[tuple[str, dict]] = []
    for tid, doc in trades:
        record = doc.get("record") or {}
        kind = bars_request.kind_of(doc)
        if kind is None:
            if record.get("pendingReview") is not True:
                out.excluded["answered"] += 1
            elif doc.get(KEY) and tid not in replace:
                out.excluded["hasBars"] += 1
            elif first_entry_time(record) is None:
                out.excluded["noEntryTime"] += 1
            else:
                rest.append((tid, doc))
        elif doc.get(KEY) and tid not in replace:
            out.excluded["hasBars"] += 1
        elif first_entry_time(record) is None:
            out.excluded["noEntryTime"] += 1
        elif kind == "failed" and not retry_failed:
            out.failed += 1
        else:
            asked.append((tid, doc))
            out.retried += kind == "failed"
    out.items = asked + rest
    out.requested = len(asked)
    out.requests = frozenset(tid for tid, _ in asked)
    return out


def build_groups(pages: list[Page], *, conflicts: bool = True) -> dict[tuple[str, str], Group]:
    """conflicts = 値の食い違った古い応答を使わない（#410。置き場を渡さない回は False = 今までどおり重ねるだけ）"""
    by: dict[tuple[str, str], list[Page]] = {}
    for p in pages:
        by.setdefault(group_key(p.symbol, p.timeframe), []).append(p)
    out = {}
    for key, ps in by.items():
        ok = [p for p in ps if p.rows and not p.failed]
        kept, dropped = coverage.drop_conflicts(ok, TIMEFRAME_MS[key[1]]) if conflicts else (ok, 0)
        rows = slicing.merge_pages([(p.fetched_at, p.rows) for p in kept], key[1])
        oldest = min(kept, key=lambda p: p.rows[0]["time"]) if kept else None
        newest = max(ps, key=lambda p: p.fetched_at)
        exhausted = oldest is None or not oldest.has_more or not oldest.next_date_to
        currency = next((p.currency for p in sorted(ps, key=lambda p: -p.fetched_at) if p.currency), None)
        out[key] = Group(newest.symbol, key[1], rows, currency, exhausted, None if exhausted else oldest.next_date_to,
                         coverage.segments(kept, key[1]), dropped)  # fmt: skip
    return out


def _exit_of(record: dict, entry: int) -> int:
    exit_ = (record.get("exit") or {}).get("time")
    return max(exit_, entry) if isinstance(exit_, int) else entry


def trade_window(doc: dict, stock: bool, tf: str) -> tuple[int, int]:
    """取引の窓（epoch ミリ秒）: エントリー − 200 本 − 1 日 〜 決済 + 50 本 + 1 日（株は × 5 と 7 日。C118）"""
    record = doc.get("record") or {}
    step = TIMEFRAME_MS[tf]
    entry = first_entry_time(record)
    exit_ = _exit_of(record, entry)
    if stock:
        return (entry - slicing.BEFORE * step * STOCK_SESSION_FACTOR - STOCK_MARGIN_MS,
                exit_ + slicing.AFTER * step * STOCK_SESSION_FACTOR + STOCK_MARGIN_MS)  # fmt: skip
    return entry - slicing.BEFORE * step - _DAY_MS, exit_ + slicing.AFTER * step + _DAY_MS


def _clip_from(prev: coverage.Segment | None, wlo: int) -> str | None:
    """古い側に覆う範囲があれば、その新しい端を 1 日重ねた日（無ければ取引の窓のまま = None）"""
    if prev is None or prev.hi <= wlo:
        return None
    return _day(int(max(wlo, prev.hi - _DAY_MS)))


def _clip_to(nxt: coverage.Segment | None, whi: int) -> str | None:
    if nxt is None or nxt.lo >= whi:
        return None
    return _day(int(min(whi, nxt.lo + _DAY_MS)))


def resolve(doc: dict, instrument: dict | None, table: dict[str, str], groups: dict[tuple[str, str], Group],
            stuck: frozenset[tuple[str, str, str]] = frozenset(), now: int | None = None) -> Resolution:  # fmt: skip
    """stuck = 前に頼んで取り込んだのに、まだ同じ ``next_date_to`` を指す (記号, 時間足, date_to)。
    古い側が尽きたとみなす（ページが進まない応答で同じ頼みを出し続けない）。
    now = 今（epoch ミリ秒）。決済の足がまだ確定していない取引を ``wait`` にする（None なら見ない）"""
    record = doc.get("record") or {}
    symbol, reason = symbols.symbol_of(doc, instrument, table)
    if symbol is None:
        return Resolution(None, None, reason or "noSymbol")
    stock = symbols.auto_stock(doc, instrument, table)
    entry = first_entry_time(record)
    exit_ = _exit_of(record, entry)
    tf: str | None = timeframes.choose(record)
    while tf is not None:
        key = group_key(symbol, tf)
        g = groups.get(key)
        if g is None:
            return Resolution(symbol, tf, "fetch", stock=stock)
        step = TIMEFRAME_MS[tf]
        wlo, whi = trade_window(doc, stock, tf)
        unclosed = now is not None and exit_ >= now - step

        def stopped(seg: coverage.Segment, key=key) -> bool:
            return seg.exhausted or (key + (seg.next_date_to,)) in stuck

        segs = g.segments
        seg = coverage.containing(segs, entry)
        if seg is None:
            if not segs:  # 失敗の応答だけ
                tf = timeframes.step_up(tf)
                continue
            if unclosed:
                return Resolution(symbol, tf, "wait", stock=stock)
            nxt = min((s for s in segs if s.lo > entry), key=lambda s: s.lo, default=None)
            prev = max((s for s in segs if s.hi <= entry), key=lambda s: s.hi, default=None)
            if nxt is not None and (not nxt.windowed or nxt.lo < whi):
                if stopped(nxt) and not nxt.floor:
                    tf = timeframes.step_up(tf)
                    continue
                if nxt.next_date_to:
                    return Resolution(symbol, tf, "page", nxt.next_date_to, stock=stock)
            return Resolution(symbol, tf, "fetch", _clip_to(nxt, whi), stock, _clip_from(prev, wlo))
        before = slicing.bars_before(seg.rows, entry)
        floor = stopped(seg) or (seg.floor and seg.lo <= wlo)
        old_ok = before >= slicing.BEFORE or (floor and before >= slicing.MIN_BEFORE)
        if not old_ok and floor:
            tf = timeframes.step_up(tf)
            continue
        new_ok = exit_ < seg.hi
        if not new_ok and unclosed:
            return Resolution(symbol, tf, "wait", stock=stock)
        if old_ok and new_ok:
            return Resolution(symbol, tf, "ready", stock=stock)
        if new_ok and seg.next_date_to:
            return Resolution(symbol, tf, "page", seg.next_date_to, stock=stock)
        i = segs.index(seg)
        prev = segs[i - 1] if i > 0 else None
        nxt = segs[i + 1] if i + 1 < len(segs) else None
        # 覆っていない側だけ（足りている側は覆う範囲の端を 1 日重ねて切る）
        date_from = _clip_from(prev, wlo) if not old_ok else _day(int(max(wlo, seg.hi - _DAY_MS)))
        date_to = _clip_to(nxt, whi) if not new_ok else _day(int(min(whi, seg.lo + _DAY_MS)))
        return Resolution(symbol, tf, "fetch", date_to, stock, date_from)
    return Resolution(symbol, None, "noBars", stock=stock)


def page_history(history: list[dict], resolutions: dict[str, Resolution], pages_count: int,
                 reqs: list[dict] | None = None) -> list[dict]:  # fmt: skip
    """次のページの頼みの記録（初めて出した頼みだけ、そのときの取り込み済みの応答の数と一緒に足す）。
    reqs（実際に出した頼み）があれば、その中にある次のページだけを記録する（出さなかった page を「頼んだのに
    進まない」と数えない。#410）"""
    known = {(h["symbol"].upper(), h["timeframe"], h["date_to"]) for h in history}
    sent = None if reqs is None else {group_key(q["symbol"], q["timeframe"]) + (q["date_to"],) for q in reqs}
    out = list(history)
    for r in resolutions.values():
        if r.status != "page":
            continue
        key = group_key(r.symbol, r.timeframe) + (r.date_to,)
        if key not in known and (sent is None or key in sent):
            known.add(key)
            out.append({"symbol": r.symbol, "timeframe": r.timeframe, "date_to": r.date_to, "pages": pages_count})
    return out


def stuck_of(history: list[dict], pages_count: int) -> frozenset[tuple[str, str, str]]:
    """頼んだ後に応答を取り込んだ（応答の数が増えた）のに、まだ同じ date_to を指す頼み = ページが進まない"""
    return frozenset((h["symbol"].upper(), h["timeframe"], h["date_to"]) for h in history if h["pages"] < pages_count)


def _day(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=UTC).strftime("%Y-%m-%d")


def _page_order(date_to: str) -> tuple:
    ms = coverage.day_ms(date_to)
    return (ms if ms is not None else -1, date_to)


def requests(items: list[tuple[str, dict]], resolutions: dict[str, Resolution],
             first: frozenset[str] = frozenset()) -> list[dict]:  # fmt: skip
    """取得の頼み（(記号, 時間足) ごとに 1 つ）。並びは記号・時間足の順。first（依頼の取引の ID。#404 の PR-C）の
    取引を含む組の頼みを先にする（それぞれの中は記号・時間足の順。頼みの集合は first によらず同じ）。

    - 同じ組に次のページ（page）の取引があれば、その回は次のページだけを頼む（date_to = 前の応答の
      ``next_date_to`` のまま。次のページが 2 つあれば新しい側の 1 つ）。同じ組の fetch の取引は次の回に回す
      （まとめると date_to が新しい側に引っ張られ、古い側を頼まないまま「進まない」とみなすため。#410）
    - fetch だけの組は、窓の古い端の最小 〜 新しい端の最大（切った窓は Resolution の date_from / date_to）
    """
    pages: dict[tuple[str, str], str] = {}
    for tid, _ in items:
        r = resolutions[tid]
        if r.status == "page":
            k = (r.symbol, r.timeframe)
            if k not in pages or _page_order(r.date_to) > _page_order(pages[k]):
                pages[k] = r.date_to
    windows: dict[tuple[str, str], list] = {}
    asked: set[tuple[str, str]] = set()
    for tid, doc in items:
        r = resolutions[tid]
        if r.status not in ("fetch", "page"):
            continue
        k = (r.symbol, r.timeframe)
        if tid in first:
            asked.add(k)
        if k in pages and (r.status != "page" or r.date_to != pages[k]):
            continue
        wlo, whi = trade_window(doc, r.stock, r.timeframe)
        if r.status == "page":
            lo, hi, hi_text = wlo, 0, r.date_to
        else:
            lo = coverage.day_ms(r.date_from) if r.date_from else wlo
            lo = wlo if lo is None else lo
            hi = coverage.day_ms(r.date_to) if r.date_to else None
            hi, hi_text = (whi, _day(whi)) if hi is None else (hi, r.date_to)
        w = windows.setdefault(k, [lo, hi, hi_text])
        w[0] = min(w[0], lo)
        if hi > w[1]:
            w[1], w[2] = hi, hi_text
    out = []
    for (symbol, tf), (lo, _, hi_text) in sorted(windows.items(), key=lambda kv: (kv[0] not in asked, kv[0])):
        out.append({"symbol": symbol, "timeframe": tf, "interval": timeframes.tv_interval(tf), "date_from": _day(lo),
                    "date_to": hi_text, "count": COUNT, "format": FORMAT})  # fmt: skip
    return out
