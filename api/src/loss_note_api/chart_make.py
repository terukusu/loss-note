"""［チャートを作る］ でその場で足を取って付ける（Issue #431・設計書 C128・ADR-0036）。

``make_chart`` は印（``bars_request``）を書いた後に呼ぶ。取り出し元（``chart_source``）を設定の順に試す:
取引 → 記号 → 足を取る →
手元の道具と同じ時間足・切り出し・検査（``bars_attach`` の純関数 ``timeframes``・``slicing``・``checks``）→ 足の入口と
同じ書き込み（``bars_write.put``）。付かなければ印に試した理由（``tried``）を書く = 手元の道具の対象に残る。

- 取り出し元が複数なら、付いた所で終わる。どれも付かなければ、記号のあった最初の取り出し元の理由を残す
- 試す順は設定の並び。ただし取引に合う時間足をさかのぼれる取り出し元を先にする（``covers``。#432・C129）:
  並びのままだと、古い取引が直近だけの取り出し元の長い足で付いて、短い足の取れる次の取り出し元が使われない
- 付いた足は後から作り直せないので、取引に合う時間足を取れるはずの取り出し元が **一時の失敗** で終わったら、次の
  取り出し元には合う時間足だけを頼み、長い足で妥協しない（付かなければその理由を残す）。どの失敗が一時かは ``TEMPORARY``
- 時間足は今の決まりから始め、取れる本数（Hyperliquid は直近 5,000 本）の外・
  エントリーの前に 50 本無い・時刻を含む足が無いときは 1 段長い足へ。
  要求は取り出し元ごとに最大 3 本、全体で ``TOTAL_SECONDS`` 秒まで
- 決済の足がまだ途中・取り出し元にまだ無い（``available_until``）なら要求を送らない（``forming``。後で作れる）。
  日付だけの決済は時刻が日の終わりなのでエントリーの足だけを見る。ただし足が遅れて配られる取り出し元では、決済の日
  （日本時間）の終わりまで配られていなければ ``forming``（決済の日の無いチャートを付けない）
- 1 日の費用の上限に達した取り出し元は ``noBars``（待つ側の理由。押し直しても作れないので）
- 連打の歯止め（``Limiter``）はインスタンスの記憶の中: 利用者ごとに 1 分 24 回、同時に 2 本。超えたら
  待たせずに ``busy``。
  取り込みの後の自動（#439）は画面が 3 秒以上空けて 1 件ずつ送る（1 分 20 回）ので、残りの 4 回が手で押す分。
  取り出し元の規約の上限（Hyperliquid は IP ごとに 1 分 1200 の重み。約 300 本の足の要求 1 本で約 25）の半分ほど
- 取っている間に印・記録が変わった（取り消した・直した）取引には付けず、理由も書かない
"""

import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, replace

from loss_note_api import bars, bars_request, bars_write, schema
from loss_note_api.bars_attach import checks, slicing, timeframes
from loss_note_api.bars_attach.symbols import price_currency_of
from loss_note_api.chart_source import ChartSource, SourceOverBudget, SourceTooWide, SourceUnavailable
from loss_note_api.chart_symbols import Symbol
from loss_note_api.logs import log_event
from loss_note_api.store import InvalidRecord, Store, UnknownSchemaVersion

MAX_FETCHES = 3
# collect の失敗のうち、同じ取引でも後で作れるもの（一時）。値は印に残す理由（TRY_REASONS）。ここに無い失敗
# （noSymbol・noBars・noBarAtTime・priceMismatch・currencyMismatch）は恒久で、次の取り出し元の長い足に進んでよい
TEMPORARY = {
    "unavailable": "unavailable",  # 認証（sts・identityToken）・通信・断られた・形の違い・平日の欠け・時間切れ・混雑
    "budget": "noBars",  # 1 日の費用の上限。押し直しても今日は作れないので、待つ側の理由で残す
    "forming": "forming",  # 決済の足がまだ途中・まだ配られていない
}
# 試した取り出し元の名前を印に残す前（#431）の noBars は、Hyperliquid だけで試したもの
_TRIED_BEFORE = ("Hyperliquid",)
TOTAL_SECONDS = 12.0
USER_LIMIT = 24
USER_WINDOW_SECONDS = 60.0
MAX_CONCURRENT = 2


@dataclass(frozen=True)
class Made:
    body: dict  # PUT /api/trades/{id}/bars と同じ本文


@dataclass(frozen=True)
class NotMade:
    reason: str  # bars_request.TRY_REASONS
    temporary: bool = False  # 後で作れる失敗（TEMPORARY）
    sources: tuple[str, ...] = ()  # 試した取り出し元の名前


def _later(kind: str) -> NotMade:
    return NotMade(TEMPORARY[kind], temporary=True)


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


def covers(source: ChartSource, doc: dict, now: int) -> bool:
    """取引に合う時間足（``timeframes.choose``）の足を、エントリーの前 50 本までさかのぼって取れるか"""
    record = doc.get("record") or {}
    entry = bars.first_entry_time(record)
    if entry is None:
        return True
    step = bars.TIMEFRAME_MS[timeframes.choose(record)]
    return entry - slicing.MIN_BEFORE * step >= now - source.available_bars * step


def collect(source: ChartSource, symbol: Symbol, doc: dict, instrument: dict | None, now: int,
            deadline: float, *, exact: bool = False) -> Made | NotMade:  # fmt: skip
    """足を取って検査を通った本文を返す（保存しない）。exact なら取引に合う時間足だけ（長い足にしない）"""
    source = source.session()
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
    until = source.available_until(now)
    reason = "noBars"
    fetched = 0
    best: str = timeframes.choose(record)
    tf: str | None = best
    while tf is not None and (tf == best or not exact) and fetched < MAX_FETCHES:
        step = bars.TIMEFRAME_MS[tf]
        oldest = now - source.available_bars * step
        if entry - slicing.MIN_BEFORE * step < oldest:
            tf = timeframes.step_up(tf)
            continue
        exit_bar = exit_time - exit_time % step
        # 日付だけの決済は時刻が日の終わり。今までの足がある取り出し元ではエントリーの足だけを見る
        day_only = exit_.get("dateOnly") is True and until >= now
        needed = entry - entry % step if day_only else exit_bar
        if needed + step > until:
            return _later("forming")
        start = max(oldest, entry - entry % step - (slicing.BEFORE + 1) * step)
        end = min(until - until % step, exit_bar + (slicing.AFTER + 1) * step)
        try:
            got = source.fetch(symbol.coin, tf, start, end, deadline)
        except SourceTooWide:
            # 要求は送っていない。長い足なら収まることがある
            tf = timeframes.step_up(tf)
            continue
        except SourceUnavailable as e:
            log_event(event="chart_source_failed", source=source.name, reason=e.args[0])
            return _later("budget" if isinstance(e, SourceOverBudget) else "unavailable")
        fetched += 1
        rows = slicing.drop_forming(got, tf, until)
        if slicing.bars_before(rows, entry) < slicing.MIN_BEFORE:
            reason, tf = "noBars", timeframes.step_up(tf)
            continue
        issue = checks.trade_issue(rows, record, tf, symbol.currency, currency, tolerance=symbol.tolerance)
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
        # 付けられない大きさ・記録（押し直しても同じ結果）: 試した取り出し元を残して ［今すぐ作る］ を出し続けない
        result = replace(saved, sources=tuple(s.name for s in sources))
    log_event(event="chart_make", reason=result.reason, ms=_ms(started, monotonic))
    return bars_write.note_try(store, uid, trade_id, request, result.reason, clock, result.sources)


def can_make_now(sources: tuple[ChartSource, ...], store: Store, uid: str, doc: dict) -> bool:
    """作成待ちの取引が、今その場で作れる銘柄か（要求は送らない）。1 件の取引を返すときに画面の ［今すぐ作る］ を
    出すか決める。見るのは、その場で試していない印と、試した後に取り出し元が増えた ``noSymbol``・``noBars`` の印
    （記号の決まる取り出し元のうち、まだ試していないものがあるとき。同じ結果になるだけのものには出さない）"""
    if not sources or bars_request.kind_of(doc) != "open":
        return False
    tried = doc[bars_request.KEY].get("tried")
    done: tuple | list = ()
    if tried:
        if tried.get("reason") not in ("noSymbol", "noBars"):
            return False
        if tried["reason"] == "noBars":
            done = tried.get("sources") or _TRIED_BEFORE
    if bars_request.issue_of(doc) is not None:
        return False
    instrument = store.get_instrument(uid, (doc.get("record") or {}).get("instrumentId") or "")
    return any(s.name not in done and s.symbol_for(doc, instrument) is not None for s in sources)


def can_make_auto(sources: tuple[ChartSource, ...], store: Store, uid: str, doc: dict) -> bool:
    """答えの画面を開いたときに、押さなくても作り始めてよい取引か（要求は送らない。#439・C130）: 振り返り待ちで、足も
    作成待ちの印も無く、本人が取り消していず、記号の決まる取り出し元がある。1 度作り始めると印か足が付くので 1 回だけ"""
    if not sources or (doc.get("record") or {}).get("pendingReview") is not True:
        return False
    if bars_request.KEY in doc or not bars_request.auto_open(doc) or bars_request.issue_of(doc) is not None:
        return False
    instrument = store.get_instrument(uid, doc["record"].get("instrumentId") or "")
    return any(s.symbol_for(doc, instrument) is not None for s in sources)


def _ms(started: float, monotonic: Callable[[], float]) -> float:
    return round((monotonic() - started) * 1000, 1)


def _collect_limited(sources, limiter, uid, doc, instrument, now, started, monotonic) -> Made | NotMade:
    found = [(s, symbol) for s in sources if (symbol := s.symbol_for(doc, instrument)) is not None]
    if not found:
        return NotMade("noSymbol")
    found.sort(key=lambda x: not covers(x[0], doc, now))  # 安定な並べ替え（同じなら設定の並びのまま）
    if not limiter.enter(uid):
        return NotMade("busy")
    left: NotMade | None = None
    exact = False
    try:
        for source, symbol in found:
            result = collect(source, symbol, doc, instrument, now, started + TOTAL_SECONDS, exact=exact)
            if isinstance(result, Made):
                return result
            exact = exact or (result.temporary and covers(source, doc, now))
            # 残す理由は、後で作れる失敗が先（押し直せば・待てば作れる）。同じなら先に試した方
            if left is None or (result.temporary and not left.temporary):
                left = result
    finally:
        limiter.leave()
    return replace(left, sources=tuple(s.name for s, _ in found))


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
