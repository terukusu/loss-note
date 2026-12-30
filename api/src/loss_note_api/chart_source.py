"""公開の相場データの取り出し元（Issue #431・設計書 C128・ADR-0036）。Hyperliquid の公開 API と、Dukascopy の公式の
S3（``chart_dukascopy``。#432・C129・ADR-0037）、日経平均VI の先物だけに使う日経 225 の IV の表（``chart_iv``。#484・
C148・ADR-0043）。

- 取り出し元の口は ``ChartSource``: 取引 → 記号（``symbol_for``）と、記号・時間足・期間 → 足か失敗（``fetch``）、
  さかのぼれる本数（``available_bars``）、足のある終わり（``available_until``）。足すときは
  この口を実装して ``SOURCES`` に名前を足す。試す順は設定の並びのまま（直近 = Hyperliquid が先。ADR-0036）
- 使うものは環境変数 ``LOSS_NOTE_CHART_SOURCES``（コンマ区切り・試す順。空 = 使わない = 既定）。知らない名前は使わない
  （ログに残す）。IV の表は ``LOSS_NOTE_IV_TABLE`` があれば使い、いつも先頭（対象が日経平均VI の先物だけなので、
  ほかの取引の順は変わらない）
- 外へ出すのは記号・時間足・開始・終わりの 4 つだけ（``request_body``）。利用者・取引の識別子・価格・数量は送らない
- 接続先は固定の 1 つの URL。転送（3xx）を追わない・環境のプロキシを使わない・再試行しない（もう一度押すのは本人）
- 1 本 5 秒・呼ぶ側の締め切りまで（別のスレッドで受け取り、名前解決・接続・ヘッダが遅くても締め切りで見切る。
  ``within``）・応答 2 MiB まで。応答は ``parse_candles`` で頼んだ記号・時間足・期間・形を厳しく見る
- 失敗はすべて ``SourceUnavailable``（理由の短い名前だけ。応答の本文・例外の文言を持たない）。要求を送らずに断るのは
  ``SourceTooWide``（1 回の上限より広い期間）と ``SourceOverBudget``（1 日の上限）
"""

import json
import queue
import re
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Protocol

from loss_note_api import chart_symbols
from loss_note_api.bars import MAX_BARS, TIMEFRAME_MS
from loss_note_api.chart_symbols import Symbol
from loss_note_api.logs import log_event
from loss_note_api.store import Store

SOURCES_VAR = "LOSS_NOTE_CHART_SOURCES"
DUKASCOPY_ROLE_VAR = "LOSS_NOTE_DUKASCOPY_ROLE_ARN"
IV_TABLE_VAR = "LOSS_NOTE_IV_TABLE"
IV_LOCATION_VAR = "LOSS_NOTE_IV_LOCATION"
IV_COLUMNS_VAR = "LOSS_NOTE_IV_COLUMNS"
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


class SourceTooWide(SourceUnavailable):
    """1 回の上限より広い期間・扱わない時間足（要求を送っていない。長い足なら収まることがある）"""


class SourceOverBudget(SourceUnavailable):
    """1 日の上限に達した（要求を送っていない）"""


class ChartSource(Protocol):
    """足の取り出し元の口（足す手順は docs/data-sources.md。どの実装も tests/test_price_sources.py の同じ検査を通る）。

    ``fetch`` は頼んだ期間の足 ``{time, open, high, low, close, volume}`` を時刻の順に返す（出来高は無くてもよい。前の
    余分は呼ぶ側が切り出すので付いてよい。後ろの余分は ``bundles`` だけ）。``deadline``（``time.monotonic`` の秒）を
    過ぎていたら送らない。同時の本数・応答の大きさ・形の検査・費用は実装が守り、失敗は ``SourceUnavailable``（短い
    理由だけ。応答の本文・接続先を入れない）
    """

    name: str  # 足の文書の source（画面の見出しに出る）
    available_bars: int  # 今からさかのぼって取れる本数
    bundles: bool  # 1 回の取得から短い足〜長い足を組めるか（1 分足のファイル。#441）

    def symbol_for(self, trade: dict, instrument: dict | None) -> Symbol | None: ...

    def session(self) -> "ChartSource": ...  # 1 回押す間だけ使う口（1 回の費用の上限を数える）

    def available_until(self, now: int) -> int: ...  # 足のある終わり（epoch ミリ秒。この時刻より前まで）

    # need = 取引のある期間（epoch ミリ秒・両端を含む）。その外の欠けは穴のまま返してよい（None = 欠けを許さない）
    def fetch(self, coin: str, timeframe: str, start: int, end: int, deadline: float,
              need: tuple[int, int] | None = None) -> list[dict]: ...  # fmt: skip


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


def within[T](seconds: float, fn: Callable[[], T], slots: threading.BoundedSemaphore = _RUNNING) -> T:
    """fn を別のスレッドで動かし、seconds 秒で見切る。ソケットの時間切れは 1 回の待ちごとなので、少しずつ届く
    ヘッダでは終わらない。見切ったスレッドは相手が切れるまで残るので、数を ``slots`` で抑える"""
    if not slots.acquire(blocking=False):
        raise SourceUnavailable("busy")
    out: queue.SimpleQueue = queue.SimpleQueue()

    def run():
        try:
            out.put((fn(), None))
        except BaseException as e:
            out.put((None, e))
        finally:
            slots.release()

    try:
        threading.Thread(target=run, name="chart-source", daemon=True).start()
    except RuntimeError:
        slots.release()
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
    bundles = False

    def __init__(self, *, open_fn: Callable | None = None, monotonic: Callable[[], float] = time.monotonic):
        """open_fn はテスト用（urllib の opener.open と同じ形）"""
        self._open = open_fn or _default_open
        self._now = monotonic

    def symbol_for(self, trade: dict, instrument: dict | None) -> Symbol | None:
        return chart_symbols.symbol_for(trade, instrument)

    def session(self) -> "HyperliquidSource":
        return self  # 費用が付かないので数えない

    def available_until(self, now: int) -> int:
        return now

    def fetch(self, coin: str, timeframe: str, start: int, end: int, deadline: float,
              need: tuple[int, int] | None = None) -> list[dict]:  # fmt: skip
        left = deadline - self._now()
        if left <= 0:
            raise SourceUnavailable("timeout")
        req = urllib.request.Request(
            HYPERLIQUID_URL, method="POST",
            data=json.dumps(request_body(coin, timeframe, start, end)).encode("ascii"),
            headers={"Content-Type": "application/json", "User-Agent": "loss-note"})  # fmt: skip
        raw = within(left, lambda: self._receive(req, min(TIMEOUT_SECONDS, left), deadline))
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


@dataclass(frozen=True)
class Setup:
    """取り出し元を作るのに要るもの"""

    env: Mapping[str, str]
    reserve: Callable[[int, int], bool]  # Dukascopy の 1 日の上限（ファイル数, バイト数）
    project: str = ""
    store: Store | None = None
    clock: Callable[[], int] = lambda: int(time.time() * 1000)
    bigquery_open: Callable | None = None  # テスト用


def _dukascopy(s: Setup) -> ChartSource | None:
    """Dukascopy（ロールの識別子が無い・形が違えば使わない = None）"""
    from loss_note_api import aws_web_identity, chart_dukascopy, identity_token

    arn = (s.env.get(DUKASCOPY_ROLE_VAR) or "").strip()
    if not aws_web_identity.ROLE_ARN.fullmatch(arn):
        log_event(event="chart_source_unconfigured", var=DUKASCOPY_ROLE_VAR)
        return None
    credentials = aws_web_identity.WebIdentityCredentials(
        arn, chart_dukascopy.REGION,
        lambda: identity_token.fetch_gcp_identity_token(chart_dukascopy.AUDIENCE), _default_open)  # fmt: skip
    return chart_dukascopy.DukascopySource(credentials, s.reserve)


def _iv(s: Setup) -> ChartSource | None:
    """日経 225 の IV の表（表・場所が無い・形が違えば使わない = None）"""
    from loss_note_api import chart_iv

    if s.store is None:
        return None
    return chart_iv.from_env(s.env, s.project, s.store, s.clock, s.bigquery_open)


# 設定の名前 → 取り出し元（設定が足りなければ None）
SOURCES: dict[str, Callable[[Setup], ChartSource | None]] = {
    "iv": _iv,
    "hyperliquid": lambda _s: HyperliquidSource(),
    "dukascopy": _dukascopy,
}


def _never(_files: int, _bytes: int) -> bool:
    return False


def sources_from_env(env: Mapping[str, str], reserve: Callable[[int, int], bool] = _never,
                     **shared) -> tuple[ChartSource, ...]:  # fmt: skip
    """設定の並びのままの取り出し元（空 = 使わない）。知らない名前・同じ名前の 2 つ目・設定の足りないものは飛ばす。
    reserve(ファイル数, バイト数) は費用の付く取り出し元の 1 日の上限（既定は送らない）。shared は ``Setup`` の残り"""
    names = [n for n in (x.strip().lower() for x in (env.get(SOURCES_VAR) or "").split(",")) if n]
    if any(n not in SOURCES for n in names):
        log_event(event="chart_source_unknown", var=SOURCES_VAR)
    if any((env.get(v) or "").strip() for v in (IV_TABLE_VAR, IV_LOCATION_VAR)):
        names = ["iv", *names]
    setup = Setup(env, reserve, **shared)
    made = (SOURCES[n](setup) for n in dict.fromkeys(names) if n in SOURCES)
    return tuple(s for s in made if s is not None)
