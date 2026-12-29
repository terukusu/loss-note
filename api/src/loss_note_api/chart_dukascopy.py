"""Dukascopy の公式の S3（Requester Pays）の 1 分足から当時の足を作る取り出し元（Issue #432・設計書 C129・ADR-0037）。

- 使うのは出来合いの 1 分足（Bid）。日のファイル ``記号/年/月/日/BID_candles_min_1.bi5`` と、月のファイル
  ``記号/年/月_candles_min_1.bi5``（どちらも月は 0 始まり・UTC・raw LZMA）。ティック（1 日で数百 KB）は読まない
- 1 分足のファイルは公式の説明に載っていない。形は ``minutes_of`` で厳しく見て、違えば作らない
- 価格の整数を割る数（point）は、公開の値と照らして確かめた記号か、公式の説明に書いてある記号だけを ``FEEDS`` に持つ。
  表に無い物には要求を送らない
- 費用は使う人の AWS アカウントに付く。送る前に ``plan_files`` が 1 回の上限を、``reserve`` が 1 日の上限を見る。
  予約はファイルの種類ごとの大きさの上界で数え、実際の大きさに直さない（多めに数える側）
- 一度取ったファイルは ``FileCache``（プロセスの記憶の中・大きさの上限つき）に置き、続けて作る同じ物・近い日の取引で
  使い回す。上限に数えるのは実際に取った分だけ。置くのは配り終わった日・月の、形を確かめたファイルだけ（#441）
- 平日のファイルが欠けていたら、取引のある日（イン 〜 決済）なら ``missing``、ほかの日は穴のまま作る（#441）
- 外へ出すのは記号と日付だけ。接続先は固定の 1 ホスト・転送を追わない・環境のプロキシを使わない・再試行しない
- 配られたデータは再配布しない（本人の取引の足として保存するだけ）
"""

import copy
import http.client
import lzma
import math
import queue
import struct
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

from loss_note_api import chart_symbols
from loss_note_api.aws_web_identity import Credentials, CredentialsUnavailable, signed_headers
from loss_note_api.bars import TIMEFRAME_MS
from loss_note_api.chart_source import SourceOverBudget, SourceTooWide, SourceUnavailable, within
from loss_note_api.chart_symbols import Symbol

REGION = "eu-west-1"
HOST = f"cfg-public-proper-wallaby.s3.{REGION}.amazonaws.com"
# ID トークンの audience（AWS のロールの信頼の条件 ``accounts.google.com:oaud`` と同じ文字）
AUDIENCE = "loss-note-dukascopy"

MINUTE_MS = 60_000
DAY_MS = 86_400_000
DAY_MINUTES = 1_440
# 大きさの上界（実物は日 18 KB・月 570 KB まで。予約と受信の打ち切りに使う）
DAY_BYTES = 64 * 1024
MONTH_BYTES = 1024 * 1024
# 1 回の要求の上限
MAX_FILES = 48
MAX_BYTES = 16 * 1024 * 1024
# 1 日（UTC）の上限（全利用者の合計。0.09 USD/GB で約 0.02 USD）
DAILY_FILES = 2_000
DAILY_BYTES = 200 * 1024 * 1024
WORKERS = 8
TIMEOUT_SECONDS = 5.0
# 日のファイルは翌日の 0 時台に置かれる
DAY_READY_MS = 60 * MINUTE_MS
# 月のファイルは翌月の 1 日の終わりごろに置かれる。余裕を見て 3 日たった月だけ使う
MONTH_READY_DAYS = 3
# 月の中で必要な日がこれより多ければ月のファイル（大きさはほぼ同じで、要求の数が減る）
MONTH_FROM_DAYS = 10
# 解凍の記憶の上限（辞書の大きさを書いたヘッダを信じない）
LZMA_MEMORY = 64 * 1024 * 1024
# 取ったファイル（圧縮のまま）を置く記憶の上限。実物の日のファイル 18 KB で約 900 日分・Cloud Run の 1 GiB の 1.6%
CACHE_BYTES = 16 * 1024 * 1024


@dataclass(frozen=True)
class Feed:
    symbol: Symbol
    point: int


def _jpy(pair: str) -> Feed:
    return Feed(Symbol(pair, "JPY", "fx"), 1_000)


# 同じ物の ID（chart_symbols）→ 記号と割る数。2026-12 の日のファイルを同じ時刻の公開の値と照らした（EURJPY 以下の
# 対円は公式の説明に 1000 と書いてある）
FEEDS: dict[str, Feed] = {
    "dow": Feed(Symbol("USA30IDXUSD", "USD", "index"), 1_000),
    # VIX 指数そのものではなく、期近の VIX 先物に近い値。足は売値だけで、買値との差が 1% 近くあるので許容を広げる
    "vix": Feed(Symbol("VOLIDXUSD", "USD", "index", tolerance=0.015), 100),
    "dax": Feed(Symbol("DEUIDXEUR", "EUR", "index"), 1_000),
    "nikkei225": Feed(Symbol("JPNIDXJPY", "JPY", "index"), 1_000),
    "sp500": Feed(Symbol("USA500IDXUSD", "USD", "index"), 1_000),
    "nasdaq100": Feed(Symbol("USATECHIDXUSD", "USD", "index"), 1_000),
    "gold": Feed(Symbol("XAUUSD", "USD", "commodity"), 1_000),
    "silver": Feed(Symbol("XAGUSD", "USD", "commodity"), 1_000),
    "wti": Feed(Symbol("LIGHTCMDUSD", "USD", "commodity"), 1_000),
    "brent": Feed(Symbol("BRENTCMDUSD", "USD", "commodity"), 1_000),
    "fx:EURUSD": Feed(Symbol("EURUSD", "USD", "fx"), 100_000),
    "fx:GBPUSD": Feed(Symbol("GBPUSD", "USD", "fx"), 100_000),
    "fx:USDJPY": _jpy("USDJPY"),
    "fx:EURJPY": _jpy("EURJPY"),
    "fx:GBPJPY": _jpy("GBPJPY"),
    "fx:AUDJPY": _jpy("AUDJPY"),
    "fx:NZDJPY": _jpy("NZDJPY"),
    "fx:CADJPY": _jpy("CADJPY"),
    "fx:CHFJPY": _jpy("CHFJPY"),
}
SYMBOLS = {thing: f.symbol for thing, f in FEEDS.items()}
_POINTS = {f.symbol.coin: f.point for f in FEEDS.values()}


@dataclass(frozen=True)
class File:
    path: str
    first: date
    days: int
    monthly: bool

    @property
    def max_bytes(self) -> int:
        return MONTH_BYTES if self.monthly else DAY_BYTES


class FileCache:
    """取ったファイルの本文の、プロセスの中の入れ物。鍵はパス（記号と日・月）。上限を超えたら使われていない順に捨てる"""

    def __init__(self, max_bytes: int = CACHE_BYTES):
        self._max = max_bytes
        self._lock = threading.Lock()
        self._files: OrderedDict[str, bytes] = OrderedDict()
        self.size = 0

    def get(self, path: str) -> bytes | None:
        with self._lock:
            raw = self._files.get(path)
            if raw is not None:
                self._files.move_to_end(path)
            return raw

    def put(self, path: str, raw: bytes) -> None:
        with self._lock:
            self.size -= len(self._files.pop(path, b""))
            self._files[path] = raw
            self.size += len(raw)
            while self.size > self._max:
                self.size -= len(self._files.popitem(last=False)[1])


def _start_of(d: date) -> int:
    return int(datetime(d.year, d.month, d.day, tzinfo=UTC).timestamp()) * 1000


def _day_of(ms: int) -> date:
    return datetime.fromtimestamp(ms // 1000, UTC).date()


def _next_month(d: date) -> date:
    return date(d.year + d.month // 12, d.month % 12 + 1, 1)


def plan_files(coin: str, start: int, last: int, now: int) -> list[File]:
    """start〜last（epoch ミリ秒・両端を含む）を覆うファイル（古い順）。1 回の上限を超えれば SourceTooWide。
    始まりが土・日・月曜なら前の金曜まで広げる（週末をはさむとエントリーの前の足が足りなくなる）"""
    first, end, today = _day_of(start), _day_of(last), _day_of(now)
    first -= timedelta(days={5: 1, 6: 2, 0: 3}.get(first.weekday(), 0))
    # 月ごとに少なくとも 1 ファイル。広すぎる期間を 1 日ずつ数えない
    if (end - first).days > 31 * MAX_FILES:
        raise SourceTooWide("tooWide")
    out: list[File] = []
    d = first
    while d <= end:
        month, following = d.replace(day=1), _next_month(d)
        stop = min(end + timedelta(days=1), following)
        prefix = f"/{coin}/{d.year:04d}/{d.month - 1:02d}"
        if (stop - d).days > MONTH_FROM_DAYS and following + timedelta(days=MONTH_READY_DAYS) <= today:
            out.append(File(f"{prefix}_candles_min_1.bi5", month, (following - month).days, True))
        else:
            out += [File(f"{prefix}/{x.day:02d}/BID_candles_min_1.bi5", x, 1, False)
                    for x in (d + timedelta(days=i) for i in range((stop - d).days))]  # fmt: skip
        d = stop
    if len(out) > MAX_FILES or sum(f.max_bytes for f in out) > MAX_BYTES:
        raise SourceTooWide("tooWide")
    return out


def _unpack(raw: bytes, size: int) -> bytes:
    try:
        data = lzma.LZMADecompressor(lzma.FORMAT_ALONE, memlimit=LZMA_MEMORY).decompress(raw, max_length=size + 1)
    except (lzma.LZMAError, EOFError, MemoryError):
        raise SourceUnavailable("shape") from None
    if len(data) != size:
        raise SourceUnavailable("shape")
    return data


def minutes_of(file: File, raw: bytes) -> Iterator[tuple[int, int, int, int, int, float]]:
    """ファイルの本文 → 値動きのあった分 ``(開始の epoch ミリ秒, 始, 高, 安, 終, 出来高)``（価格は整数のまま）。
    1 行でも形が違えば SourceUnavailable。

    日は 24 バイト × 1440 行（秒・始・終・安・高・出来高）、月は 40 バイト × 月の全分（時刻なし。Ask の 5 つ・Bid の
    5 つ）。値動きの無い分は出来高 0 の行で埋まっている"""
    t = _start_of(file.first)
    count = file.days * DAY_MINUTES
    if file.monthly:
        rows = struct.iter_unpack(">20x4If", _unpack(raw, count * 40))
    else:
        data = _unpack(raw, count * 24)
        if any(s != i * 60 for i, (s,) in enumerate(struct.iter_unpack(">I20x", data))):
            raise SourceUnavailable("shape")
        rows = struct.iter_unpack(">4x4If", data)
    for o, c, low, h, v in rows:
        if v != 0:
            if not (0 < v < math.inf and 0 < low <= o <= h and low <= c <= h):
                raise SourceUnavailable("shape")
            yield t, o, h, low, c, v
        t += MINUTE_MS


class Bars:
    """1 分足を時間足（UTC の区切り）にまとめる。1 分足は時刻の順に渡す"""

    def __init__(self, timeframe: str, point: int):
        self._step = TIMEFRAME_MS[timeframe]
        self._point = point
        self._bars: dict[int, list] = {}

    def add(self, minutes) -> int:
        """まとめた 1 分足の数を返す"""
        step, out, n = self._step, self._bars, 0
        for t, o, h, low, c, v in minutes:
            n += 1
            key = t - t % step
            b = out.get(key)
            if b is None:
                out[key] = [o, h, low, c, v]
                continue
            if h > b[1]:
                b[1] = h
            if low < b[2]:
                b[2] = low
            b[3] = c
            b[4] += v
        return n

    def rows(self) -> list[dict]:
        p = self._point
        return [{"time": t, "open": o / p, "high": h / p, "low": low / p, "close": c / p, "volume": round(v, 6)}
                for t, (o, h, low, c, v) in self._bars.items()]  # fmt: skip


def _connect(host: str, timeout: float) -> http.client.HTTPSConnection:
    # http.client は転送を追わず、環境のプロキシも使わない
    return http.client.HTTPSConnection(host, timeout=timeout)


class DukascopySource:
    name = "Dukascopy"
    # さかのぼれる本数で止めない（記号ごとの始まりより前は、ファイルが無い = 足なし）
    available_bars = 10_000_000
    bundles = True

    def __init__(self, credentials, reserve: Callable[[int, int], bool], *, connect: Callable = _connect,
                 clock: Callable[[], float] = time.time, monotonic: Callable[[], float] = time.monotonic):  # fmt: skip
        """credentials は ``get()``・``forget()`` を持つもの（WebIdentityCredentials）。reserve(ファイル数, バイト数) は
        1 日の上限の内側なら計上して True。connect(host, timeout) はテスト用（http.client の接続と同じ形）"""
        self._credentials = credentials
        self._reserve = reserve
        self._connect = connect
        self._clock = clock
        self._now = monotonic
        self._cache = FileCache()  # session の写しも同じ入れ物を使う
        self._sent: list[int] | None = None  # この 1 回で送ったファイル数・バイト数（session だけが持つ）

    def session(self) -> "DukascopySource":
        """1 回押す間だけ使う写し。1 回の上限（``MAX_FILES``・``MAX_BYTES``）を、長い足での取り直しも合わせて数える"""
        one = copy.copy(self)
        one._sent = [0, 0]
        return one

    def symbol_for(self, trade: dict, instrument: dict | None) -> Symbol | None:
        return chart_symbols.symbol_for(trade, instrument, SYMBOLS)

    def available_until(self, now: int) -> int:
        """足のある終わり（この時刻より前まで）。今日（UTC）の分は翌日にならないと無い"""
        ready = now - DAY_READY_MS
        return ready - ready % DAY_MS

    def fetch(self, coin: str, timeframe: str, start: int, end: int, deadline: float,
              need: tuple[int, int] | None = None) -> list[dict]:  # fmt: skip
        step = TIMEFRAME_MS[timeframe]
        if step > DAY_MS:
            raise SourceTooWide("timeframe")
        now = int(self._clock() * 1000)
        until = self.available_until(now)
        last = min(end + step, until) - 1
        if last < start:
            return []
        files = plan_files(coin, start, last, now)
        have = {f.path: raw for f in files if (raw := self._cache.get(f.path)) is not None}
        lack = [f for f in files if f.path not in have]
        size = sum(f.max_bytes for f in lack)
        if self._sent is not None:
            if self._sent[0] + len(lack) > MAX_FILES or self._sent[1] + size > MAX_BYTES:
                raise SourceTooWide("tooWide")
            self._sent = [self._sent[0] + len(lack), self._sent[1] + size]
        left = deadline - self._now()
        if left <= 0:
            raise SourceUnavailable("timeout")
        got = within(left, lambda: self._download(lack, deadline)) if lack else []
        bodies = have | dict(zip((f.path for f in lack), got, strict=True))
        out = Bars(timeframe, _POINTS[coin])
        seen = False
        for file in files:
            raw = bodies[file.path]
            begin = _start_of(file.first)
            finish = begin + file.days * DAY_MS
            if raw is None:
                # 記号の始まりより前と土日は「足なし」。取引のある日が欠けていれば作らない。ほかの日は穴のまま
                # （祝日などで配られない日があっても、ほかの日の足は正しい。#441）
                inside = need is None or (begin <= need[1] and need[0] < finish)
                if seen and inside and (file.monthly or file.first.weekday() < 5):
                    raise SourceUnavailable("missing")
                continue
            seen = out.add(minutes_of(file, raw)) > 0 or seen
            if file.path not in have and finish <= until:
                self._cache.put(file.path, raw)
            if self._now() > deadline:
                raise SourceUnavailable("timeout")
        return out.rows()

    def _download(self, files: list[File], deadline: float) -> list[bytes | None]:
        try:
            creds = self._credentials.get()
        except CredentialsUnavailable as e:
            raise SourceUnavailable(e.args[0]) from None
        if self._now() > deadline:
            raise SourceUnavailable("timeout")
        if not self._reserve(len(files), sum(f.max_bytes for f in files)):
            raise SourceOverBudget("budget")
        todo: queue.SimpleQueue = queue.SimpleQueue()
        for i in range(len(files)):
            todo.put(i)
        done: queue.SimpleQueue = queue.SimpleQueue()
        stop = threading.Event()

        def run():
            try:
                self._work(files, todo, done, stop, creds, deadline)
            except SourceUnavailable as e:
                stop.set()
                done.put((None, e))
            except Exception:
                # 接続・時間切れ・壊れた応答。文言は持ち出さない
                stop.set()
                done.put((None, SourceUnavailable("unreachable")))

        for _ in range(min(WORKERS, len(files))):
            try:
                threading.Thread(target=run, name="dukascopy", daemon=True).start()
            except RuntimeError:
                stop.set()
                raise SourceUnavailable("busy") from None
        out: list[bytes | None] = [None] * len(files)
        for _ in files:
            try:
                i, value = done.get(timeout=max(0.0, deadline - self._now()))
            except queue.Empty:
                stop.set()
                raise SourceUnavailable("timeout") from None
            if i is None:
                raise value
            out[i] = value
        return out

    def _work(self, files, todo, done, stop, creds: Credentials, deadline: float) -> None:
        conn = None
        try:
            while not stop.is_set():
                try:
                    i = todo.get_nowait()
                except queue.Empty:
                    return
                left = deadline - self._now()
                if left <= 0:
                    raise SourceUnavailable("timeout")
                if conn is None:
                    conn = self._connect(HOST, min(TIMEOUT_SECONDS, left))
                done.put((i, self._get(conn, files[i], creds, deadline)))
        finally:
            if conn is not None:
                conn.close()

    def _get(self, conn, file: File, creds: Credentials, deadline: float) -> bytes | None:
        conn.request("GET", file.path, headers=signed_headers(
            HOST, file.path, REGION, creds, self._clock(), {"x-amz-request-payer": "requester"}))  # fmt: skip
        res = conn.getresponse()
        if res.status not in (200, 404):
            # 期限切れ・壊れたトークンは 400 で返る。次に押したときに取り直す
            if res.status in (400, 403):
                self._credentials.forget()
            raise SourceUnavailable("denied" if res.status == 403 else "status")
        limit = file.max_bytes
        size = res.getheader("Content-Length")
        # 大きさは受け取る前にも見る（届いた分にも費用が付く）
        if size is not None and size.isascii() and size.isdigit() and int(size) > limit:
            raise SourceUnavailable("tooLarge")
        buf = bytearray()
        while chunk := res.read1(64 * 1024):
            buf += chunk
            if len(buf) > limit:
                raise SourceUnavailable("tooLarge")
            if self._now() > deadline:
                raise SourceUnavailable("timeout")
        return bytes(buf) if res.status == 200 else None
