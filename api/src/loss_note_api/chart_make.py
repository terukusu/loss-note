"""［チャートを作る］ でその場で足を取って付ける（Issue #431・設計書 C128・ADR-0036）。

``make_chart`` は印（``bars_request``）を書いた後に呼ぶ。取り出し元（``chart_source``）を設定の順に試す:
取引 → 記号 → 足を取る →
手元の道具と同じ時間足・切り出し・検査（``bars_attach`` の純関数 ``timeframes``・``slicing``・``checks``）→ 足の入口と
同じ書き込み（``bars_write.put``）。付かなければ印に試した理由（``tried``）を書く = 手元の道具の対象に残る。

- 取り出し元が複数なら、付いた所で終わる。どれも付かなければ、記号のあった最初の取り出し元の理由を残す
- 時間足は今の決まりから始め、取れる本数（Hyperliquid は直近 5,000 本）の外・
  エントリーの前に 50 本無い・時刻を含む足が無いときは 1 段長い足へ。
  要求は取り出し元ごとに最大 3 本、全体で ``TOTAL_SECONDS`` 秒まで
- 決済の足がまだ途中なら要求を送らない（``forming``。少し後で作れる）
- 連打の歯止め（``Limiter``）はインスタンスの記憶の中: 利用者ごとに 1 分 6 回、同時に 2 本。超えたら待たせずに ``busy``
- 取っている間に印・記録が変わった（取り消した・直した）取引には付けず、理由も書かない
"""

import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass

from loss_note_api import bars, bars_request, bars_write, schema
from loss_note_api.bars_attach import checks, slicing, timeframes
from loss_note_api.bars_attach.symbols import price_currency_of
from loss_note_api.chart_source import ChartSource, SourceUnavailable
from loss_note_api.chart_symbols import Symbol
from loss_note_api.logs import log_event
from loss_note_api.store import InvalidRecord, Store, UnknownSchemaVersion

MAX_FETCHES = 3
TOTAL_SECONDS = 12.0
USER_LIMIT = 6
USER_WINDOW_SECONDS = 60.0
MAX_CONCURRENT = 2


@dataclass(frozen=True)
class Made:
    body: dict  # PUT /api/trades/{id}/bars と同じ本文


@dataclass(frozen=True)
class NotMade:
    reason: str  # bars_request.TRY_REASONS


class Limiter:
    """利用者ごとの回数と同時の本数（インスタンスの記憶の中。再起動で空になる）"""

    def __init__(self, monotonic: Callable[[], float] = time.monotonic):
        self._now = monotonic
        self._lock = threading.Lock()
        self._used: dict[str, deque[float]] = {}
        self._running = 0

    def enter(self, uid: str) -> bool:
        now = self._now()
        with self._lock:
            for key in list(self._used):
                q = self._used[key]
                while q and now - q[0] >= USER_WINDOW_SECONDS:
                    q.popleft()
                if not q:
                    del self._used[key]
            q = self._used.get(uid)
            if self._running >= MAX_CONCURRENT or (q is not None and len(q) >= USER_LIMIT):
                return False
            self._used.setdefault(uid, deque()).append(now)
            self._running += 1
            return True

    def leave(self) -> None:
        with self._lock:
            self._running -= 1


def collect(source: ChartSource, symbol: Symbol, doc: dict, instrument: dict | None, now: int,
            deadline: float) -> Made | NotMade:  # fmt: skip
    """足を取って検査を通った本文を返す（保存しない）"""
    record = doc.get("record") or {}
    entry = bars.first_entry_time(record)
    if entry is None:
        return NotMade("noBarAtTime")
    exit_ = record.get("exit") or {}
    exit_time = exit_.get("time") if isinstance(exit_.get("time"), int) else entry
    currency = price_currency_of(doc, instrument)
    # 通貨は応答を待たずに分かる（合わなければ要求を送らない）
    if issue := checks.currency_issue(symbol.currency, currency):
        return NotMade(issue)
    reason = "noBars"
    fetched = 0
    tf: str | None = timeframes.choose(record)
    while tf is not None and fetched < MAX_FETCHES:
        step = bars.TIMEFRAME_MS[tf]
        oldest = now - source.available_bars * step
        if entry - slicing.MIN_BEFORE * step < oldest:
            tf = timeframes.step_up(tf)
            continue
        exit_bar = exit_time - exit_time % step
        if exit_.get("dateOnly") is not True and exit_bar + step > now:
            return NotMade("forming")
        start = max(oldest, entry - entry % step - (slicing.BEFORE + 1) * step)
        end = min(now - now % step, exit_bar + (slicing.AFTER + 1) * step)
        fetched += 1
        try:
            got = source.fetch(symbol.coin, tf, start, end, deadline)
        except SourceUnavailable:
            return NotMade("unavailable")
        rows = slicing.drop_forming(got, tf, now)
        if slicing.bars_before(rows, entry) < slicing.MIN_BEFORE:
            reason, tf = "noBars", timeframes.step_up(tf)
            continue
        issue = checks.trade_issue(rows, record, tf, symbol.currency, currency)
        if issue == "noBarAtTime":
            reason, tf = issue, timeframes.step_up(tf)
            continue
        if issue:
            return NotMade(issue)
        body = {"timeframe": tf, "symbol": symbol.coin, "source": source.name,
                "bars": slicing.slice_for(rows, entry, exit_time, tf)}  # fmt: skip
        return Made(body)
    return NotMade(reason)


def make_chart(store: Store, sources: tuple[ChartSource, ...], limiter: Limiter, uid: str, trade_id: str, doc: dict,
               clock: Callable[[], int], monotonic: Callable[[], float] = time.monotonic) -> dict | None:  # fmt: skip
    """印を書いた直後の文書 doc を受け、足を付けるか試した理由を印に書く。
    戻り値は今の取引の文書（無くなっていれば None）"""
    started = monotonic()
    request = doc[bars_request.KEY]
    instrument = store.get_instrument(uid, (doc.get("record") or {}).get("instrumentId") or "")
    result = _collect_limited(sources, limiter, uid, doc, instrument, clock(), started, monotonic)
    if isinstance(result, Made):
        try:
            saved = _attach(store, uid, trade_id, doc, request, result, clock)
        except (bars_write.NotTarget, UnknownSchemaVersion):
            # 取っている間に取り消した・直した: 付けずに今の取引を返す（できた数に入れない）
            log_event(event="chart_make", reason="changed", ms=_ms(started, monotonic))
            return store.get_trade(uid, trade_id)
        if not isinstance(saved, NotMade):
            reason = "changed" if saved is None else "made"  # None = 取っている間に消えた
            log_event(event="chart_make", reason=reason, ms=_ms(started, monotonic))
            return saved
        result = saved
    log_event(event="chart_make", reason=result.reason, ms=_ms(started, monotonic))
    return bars_write.note_try(store, uid, trade_id, request, result.reason, clock)


def can_make_now(sources: tuple[ChartSource, ...], store: Store, uid: str, doc: dict) -> bool:
    """作成待ちの取引が、今その場で作れる銘柄か（要求は送らない）。その場で試していない印（取り出し元を
    使う前に出したもの）だけを見る。1 件の取引を返すときに画面の ［今すぐ作る］ を出すか決める"""
    if not sources or bars_request.kind_of(doc) != "open" or doc[bars_request.KEY].get("tried"):
        return False
    if bars_request.issue_of(doc) is not None:
        return False
    instrument = store.get_instrument(uid, (doc.get("record") or {}).get("instrumentId") or "")
    return any(s.symbol_for(doc, instrument) is not None for s in sources)


def _ms(started: float, monotonic: Callable[[], float]) -> float:
    return round((monotonic() - started) * 1000, 1)


def _collect_limited(sources, limiter, uid, doc, instrument, now, started, monotonic) -> Made | NotMade:
    found = [(s, symbol) for s in sources if (symbol := s.symbol_for(doc, instrument)) is not None]
    if not found:
        return NotMade("noSymbol")
    if not limiter.enter(uid):
        return NotMade("busy")
    first: NotMade | None = None
    try:
        for source, symbol in found:
            result = collect(source, symbol, doc, instrument, now, started + TOTAL_SECONDS)
            if isinstance(result, Made):
                return result
            first = first or result
    finally:
        limiter.leave()
    return first


def _attach(store, uid, trade_id, doc, request, made: Made, clock) -> dict | None | NotMade:
    value, issues = schema.validate_bars(made.body)
    if value is None or issues:
        return NotMade("unavailable")

    def expect(cur: dict) -> str | None:
        same = cur.get(bars_request.KEY) == request and not cur.get(bars.KEY) and cur.get("record") == doc["record"]
        return None if same else "changedSinceRead"

    try:
        return bars_write.put(store, uid, trade_id, value, clock, expect)
    except (bars.TooLarge, InvalidRecord):
        return NotMade("noBars")
