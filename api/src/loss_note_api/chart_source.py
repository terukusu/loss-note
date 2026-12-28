"""公開の相場データの取り出し元（Issue #431・設計書 C128・ADR-0036）。今あるのは Hyperliquid の公開 API だけ。

- 取り出し元の口は ``ChartSource``: 取引 → 記号（``symbol_for``）と、記号・時間足・期間 → 足か失敗（``fetch``）。
  足すときはこの口を実装して ``SOURCES`` に名前を足す。試す順は設定の並びのまま（直近 = Hyperliquid が先。ADR-0036）
- 使うものは環境変数 ``LOSS_NOTE_CHART_SOURCES``（コンマ区切り・試す順。空 = 使わない = 既定）。知らない名前は使わない
  （ログに残す）
- 外へ出すのは記号・時間足・開始・終わりの 4 つだけ（``request_body``）。利用者・取引の識別子・価格・数量は送らない
- 接続先は固定の 1 つの URL。転送（3xx）を追わない・環境のプロキシを使わない・再試行しない（もう一度押すのは本人）
- 1 本 5 秒・呼ぶ側の締め切りまで（別のスレッドで受け取り、名前解決・接続・ヘッダが遅くても締め切りで見切る。
  ``_within``）・応答 2 MiB まで。応答は ``parse_candles`` で頼んだ記号・時間足・期間・形を厳しく見る
- 失敗はすべて ``SourceUnavailable``（理由の短い名前だけ。応答の本文・例外の文言を持たない）
"""

import json
import queue
import re
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping
from typing import Protocol

from loss_note_api import chart_symbols
from loss_note_api.bars import MAX_BARS, TIMEFRAME_MS
from loss_note_api.chart_symbols import Symbol
from loss_note_api.logs import log_event

SOURCES_VAR = "LOSS_NOTE_CHART_SOURCES"
HYPERLIQUID_URL = "https://api.hyperliquid.xyz/info"
TIMEOUT_SECONDS = 5.0
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
_CHUNK = 64 * 1024
# 締め切りで見切った後も相手を待っている受け取りの上限（インスタンスごと。超えたら新しく始めない）
MAX_RUNNING = 4
_RUNNING = threading.BoundedSemaphore(MAX_RUNNING)
_NUMBER = re.compile(r"[0-9]{1,15}(?:\.[0-9]{1,15})?", re.ASCII)


class SourceUnavailable(RuntimeError):
    """足を取れなかった。args[0] は理由の短い名前だけ"""


class ChartSource(Protocol):
    name: str  # 足の文書の source（画面の見出しに出る）
    available_bars: int  # 今からさかのぼって取れる本数

    def symbol_for(self, trade: dict, instrument: dict | None) -> Symbol | None: ...

    def fetch(self, coin: str, timeframe: str, start: int, end: int, deadline: float) -> list[dict]: ...


def request_body(coin: str, timeframe: str, start: int, end: int) -> dict:
    return {"type": "candleSnapshot",
            "req": {"coin": coin, "interval": timeframe, "startTime": start, "endTime": end}}  # fmt: skip


def _number(v) -> float:
    if not isinstance(v, str) or not _NUMBER.fullmatch(v):
        raise SourceUnavailable("shape")
    return float(v)


def parse_candles(raw: bytes, coin: str, timeframe: str, start: int, end: int) -> list[dict]:
    """応答の本文 → 足の並び ``[{time, open, high, low, close, volume}]``。1 本でも形が違えば全部使わない"""
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        raise SourceUnavailable("shape") from None
    # 上限ちょうどの後ろに形成中の足が 1 本付くことがある
    if not isinstance(data, list) or len(data) > MAX_BARS + 1:
        raise SourceUnavailable("shape")
    step = TIMEFRAME_MS[timeframe]
    out: list[dict] = []
    prev = -1
    for c in data:
        if not isinstance(c, dict) or c.get("s") != coin or c.get("i") != timeframe:
            raise SourceUnavailable("shape")
        t = c.get("t")
        if type(t) is not int or t <= prev or not start - step <= t <= end:
            raise SourceUnavailable("shape")
        prev = t
        o, h, low, close = (_number(c.get(k)) for k in ("o", "h", "l", "c"))
        if not (0 < low <= min(o, close) and max(o, close) <= h):
            raise SourceUnavailable("shape")
        out.append({"time": t, "open": o, "high": h, "low": low, "close": close, "volume": _number(c.get("v"))})
    return out


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None  # 追わない（3xx は HTTPError になる）


def _default_open(req: urllib.request.Request, timeout: float):
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect()).open(req, timeout=timeout)


def _within(seconds: float, fn: Callable[[], bytes]) -> bytes:
    """fn を別のスレッドで動かし、seconds 秒で見切る。ソケットの時間切れは 1 回の待ちごとなので、少しずつ届く
    ヘッダでは終わらない。見切ったスレッドは相手が切れるまで残るので、数を ``MAX_RUNNING`` で抑える"""
    if not _RUNNING.acquire(blocking=False):
        raise SourceUnavailable("busy")
    out: queue.SimpleQueue = queue.SimpleQueue()

    def run():
        try:
            out.put((fn(), None))
        except BaseException as e:
            out.put((None, e))
        finally:
            _RUNNING.release()

    try:
        threading.Thread(target=run, name="chart-source", daemon=True).start()
    except RuntimeError:
        _RUNNING.release()
        raise SourceUnavailable("busy") from None
    try:
        value, failed = out.get(timeout=seconds)
    except queue.Empty:
        raise SourceUnavailable("timeout") from None
    if failed is not None:
        raise failed
    return value


class HyperliquidSource:
    name = "Hyperliquid"
    # 公開 API が返すのは直近 5,000 本（境目の足の分だけ控えめに見る）
    available_bars = 4_990

    def __init__(self, *, open_fn: Callable | None = None, monotonic: Callable[[], float] = time.monotonic):
        """open_fn はテスト用（urllib の opener.open と同じ形）"""
        self._open = open_fn or _default_open
        self._now = monotonic

    def symbol_for(self, trade: dict, instrument: dict | None) -> Symbol | None:
        return chart_symbols.symbol_for(trade, instrument)

    def fetch(self, coin: str, timeframe: str, start: int, end: int, deadline: float) -> list[dict]:
        left = deadline - self._now()
        if left <= 0:
            raise SourceUnavailable("timeout")
        req = urllib.request.Request(
            HYPERLIQUID_URL, method="POST",
            data=json.dumps(request_body(coin, timeframe, start, end)).encode("ascii"),
            headers={"Content-Type": "application/json", "User-Agent": "loss-note"})  # fmt: skip
        raw = _within(left, lambda: self._receive(req, min(TIMEOUT_SECONDS, left), deadline))
        return parse_candles(raw, coin, timeframe, start, end)

    def _receive(self, req: urllib.request.Request, timeout: float, deadline: float) -> bytes:
        try:
            with self._open(req, timeout) as res:
                if getattr(res, "status", None) != 200:
                    raise SourceUnavailable("status")
                return self._read(res, deadline)
        except SourceUnavailable:
            raise
        except urllib.error.HTTPError as e:
            e.close()
            raise SourceUnavailable("status") from None
        except Exception:
            # 接続・時間切れ・壊れた応答（http.client の例外も）。文言は持ち出さない
            raise SourceUnavailable("unreachable") from None

    def _read(self, res, deadline: float) -> bytes:
        # 少しずつ届く応答でも締め切りで止める（1 回の受け取りは timeout まで）
        buf = bytearray()
        while chunk := res.read1(_CHUNK):
            buf += chunk
            if len(buf) > MAX_RESPONSE_BYTES:
                raise SourceUnavailable("tooLarge")
            if self._now() > deadline:
                raise SourceUnavailable("timeout")
        return bytes(buf)


# 設定の名前 → 取り出し元
SOURCES: dict[str, Callable[[], ChartSource]] = {"hyperliquid": HyperliquidSource}


def sources_from_env(env: Mapping[str, str]) -> tuple[ChartSource, ...]:
    """設定の並びのままの取り出し元（空 = 使わない）。知らない名前・同じ名前の 2 つ目は飛ばす"""
    names = [n for n in (x.strip().lower() for x in (env.get(SOURCES_VAR) or "").split(",")) if n]
    if any(n not in SOURCES for n in names):
        log_event(event="chart_source_unknown", var=SOURCES_VAR)
    return tuple(SOURCES[n]() for n in dict.fromkeys(names) if n in SOURCES)
