"""Dukascopy の 1 分足から当時の足を作る（Issue #432・設計書 C129・ADR-0037）。

通信はしない: S3 の応答は架空の値の 1 分足を同じ形（raw LZMA）に固めて返す。値・時刻・取引はすべて架空。
"""

import http.client
import lzma
import random
import socket
import struct
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta

import pytest
from conftest import ApiClient
from helpers.emulator import PROJECT
from helpers.memory_store import MemoryStore
from helpers.records import t1

from loss_note_api import (
    aws_web_identity,
    bars,
    bars_request,
    chart_budget,
    chart_make,
    chart_source,
    chart_symbols,
    date_only,
)
from loss_note_api import chart_dukascopy as d
from loss_note_api.app import create_app
from loss_note_api.aws_web_identity import Credentials, CredentialsUnavailable
from loss_note_api.bars_attach.plan import targets
from loss_note_api.chart_dukascopy import DAY_MS, FEEDS, DukascopySource, File, minutes_of, plan_files
from loss_note_api.chart_source import HyperliquidSource, SourceTooWide, SourceUnavailable
from loss_note_api.runtime import AUTH_EMULATOR, FIRESTORE_EMULATOR
from loss_note_api.store import StoreUnavailable

A = "dukascopyUserA"
MIN, HOUR = 60_000, 3_600_000


def utc(y, mo, dd, h=0, mi=0) -> int:
    return int(datetime(y, mo, dd, h, mi, tzinfo=UTC).timestamp() * 1000)


# 2027-01-29 は金曜
NOW = utc(2027, 1, 29, 3, 0)


def pack(raw: bytes) -> bytes:
    return lzma.compress(raw, format=lzma.FORMAT_ALONE)


def is_open(t: int) -> bool:
    """架空の市場: 土曜と、日曜の 23:00 UTC より前は閉まっている"""
    x = datetime.fromtimestamp(t / 1000, UTC)
    return x.weekday() != 5 and (x.weekday() != 6 or x.hour >= 23)


def day_file(first: int, price: int, half: int = 20, **row) -> bytes:
    rows = []
    for i in range(1440):
        v = 0.5 if is_open(first + i * MIN) else 0.0
        rows.append(struct.pack(">5If", i * 60, price, price, price - half, price + half, v))
    for i, r in row.get("over", {}).items():
        rows[i] = struct.pack(">5If", *r)
    return pack(b"".join(rows))


def month_file(first: int, days: int, price: int, half: int = 20) -> bytes:
    ask = struct.pack(">4If", 9, 9, 9, 9, 1.0)  # Ask の側は使わない
    return pack(b"".join(
        ask + struct.pack(">4If", price, price, price - half, price + half, 0.5 if is_open(first + i * MIN) else 0.0)
        for i in range(days * 1440)))  # fmt: skip


def hour_file(first: int, days: int, price: int, half: int = 20) -> bytes:
    return pack(b"".join(
        struct.pack(">5If", h * 3600, price, price, price - half, price + half,
                    30.0 if is_open(first + h * HOUR) else 0.0)
        for h in range(days * 24)))  # fmt: skip


class Res:
    def __init__(self, status=200, body=b"", headers=None):
        self.status, self._body = status, body
        self._headers = {"Content-Length": str(len(body))} if headers is None else headers

    def getheader(self, name):
        return self._headers.get(name)

    def read1(self, n):
        out, self._body = self._body[:n], self._body[n:]
        return out


class S3:
    """公式の S3 の代わり。price は割る前の整数"""

    def __init__(self, price: int):
        self.price, self.paths, self.headers = price, [], []
        self.missing: set[str] = set()
        self.reply = None
        self.cache: dict = {}
        self.lock = threading.Lock()
        self.closed = 0

    def connect(self, host, timeout):
        assert host == d.HOST and 0 < timeout <= d.TIMEOUT_SECONDS
        return Conn(self)

    def answer(self, path):
        if isinstance(self.reply, Exception):
            raise self.reply
        if self.reply is not None:
            return self.reply()
        if path in self.missing:
            return Res(404, b"<Error/>")
        with self.lock:
            if path not in self.cache:
                p = path.strip("/").split("/")
                y, mo = int(p[1]), int(p[2][:2]) + 1
                days = (date(y + mo // 12, mo % 12 + 1, 1) - date(y, mo, 1)).days
                if len(p) == 3:
                    self.cache[path] = month_file(utc(y, mo, 1), days, self.price)
                elif p[3] == "BID_candles_hour_1.bi5":
                    self.cache[path] = hour_file(utc(y, mo, 1), days, self.price)
                else:
                    self.cache[path] = day_file(utc(y, mo, int(p[3])), self.price)
            return Res(200, self.cache[path])


class Conn:
    def __init__(self, s3):
        self.s3 = s3

    def request(self, method, path, headers):
        assert method == "GET"
        with self.s3.lock:
            self.s3.paths.append(path)
            self.s3.headers.append(headers)
        self.path = path

    def getresponse(self):
        return self.s3.answer(self.path)

    def close(self):
        self.s3.closed += 1


class Creds:
    def __init__(self):
        self.forgotten, self.fail = 0, None

    def get(self):
        if self.fail:
            raise CredentialsUnavailable(self.fail)
        return Credentials("EXAMPLEKEY", "EXAMPLESECRET", "EXAMPLETOKEN", 0)

    def forget(self):
        self.forgotten += 1


class Hyper:
    """直近だけの取り出し元（要求は数えるだけ・足は出さない）"""

    name = "Hyperliquid"
    available_bars = 4_990
    bundles = False
    symbol_for = staticmethod(HyperliquidSource().symbol_for)

    def __init__(self):
        self.calls = []

    def session(self):
        return self

    def available_until(self, now):
        return now

    def fetch(self, coin, timeframe, start, end, deadline, need=None):
        self.calls.append(timeframe)
        step = bars.TIMEFRAME_MS[timeframe]
        return [{"time": t, "open": 150.0, "high": 150.1, "low": 149.9, "close": 150.0, "volume": 1.0}
                for t in range(start, end + 1, step)]  # fmt: skip


@pytest.fixture
def env(monkeypatch):
    monkeypatch.setenv(AUTH_EMULATOR, "127.0.0.1:9099")
    monkeypatch.setenv(FIRESTORE_EMULATOR, "127.0.0.1:8080")
    return {AUTH_EMULATOR: "127.0.0.1:9099", FIRESTORE_EMULATOR: "127.0.0.1:8080", "GOOGLE_CLOUD_PROJECT": PROJECT}


class Client(ApiClient):
    """トークンの期限を架空の今より後にする"""

    @staticmethod
    def headers(uid, **kw):
        return ApiClient.headers(uid, exp_offset=10**9, **kw)


class World:
    def __init__(self, env, price):
        self.env, self.price, self.now, self.iids = env, price, NOW, {}
        self.store, self.s3, self.creds, self.hyper = MemoryStore(), S3(price), Creds(), Hyper()

        def clock():
            self.now += 1
            return self.now

        self.duka = DukascopySource(self.creds, chart_budget.reserve_fn(self.store, clock),
                                    connect=self.s3.connect, clock=lambda: self.now / 1000)  # fmt: skip
        self.api = Client(create_app(env, store=self.store, clock=clock, chart_sources=(self.hyper, self.duka)),
                          self.store, "memory")  # fmt: skip

    def press(self, name, entry, hold, price, *, side="L", currency="USD", form="spotCfd", **over) -> dict:
        if name not in self.iids:
            self.iids[name] = self.api.instrument(A, name, priceCurrency=currency, productForm=form)["id"]
        iid = self.iids[name]
        lc = price * (0.99 if side == "L" else 1.01)
        body = t1(iid, side=side, lc=lc, entries=[{"price": price, "quantity": 1, "time": entry}],
                  **{"exit": {"time": entry + hold, "price": price, "reason": "lc"}, **over})  # fmt: skip
        res = self.api.post("/api/trades", A, body)
        assert res.status_code == 201, res.get_json()
        self.tid = res.get_json()["id"]
        res = self.api.put(f"/api/trades/{self.tid}/bars-request", A)
        assert res.status_code == 200, res.get_json()
        return res.get_json()

    def bars(self, tf=None) -> dict:
        q = f"?timeframe={tf}" if tf else ""
        return self.api.get(f"/api/trades/{self.tid}/bars{q}", A).get_json()


def reason(res: dict) -> str:
    assert "bars" not in res
    return res["barsRequest"]["tried"]["reason"]


@pytest.fixture
def dow(env):
    return World(env, 40_000_000)


# ── 足が付く（AC-1）──


def test_dow_makes_every_timeframe_at_once(dow):
    """1 回の取得（4 時間足の範囲の 1 分足）から 5 分〜4 時間足を組む（C131）。日足は選んだときに別に取る（#482）"""
    entry = utc(2027, 1, 14, 14, 2)  # 木曜
    res = dow.press("NYダウ", entry, 2 * HOUR, 40_000.0)
    assert res["bars"]["timeframe"] == "4h" and "barsRequest" not in res
    got = dow.bars()
    assert (got["symbol"], got["source"]) == ("USA30IDXUSD", "Dukascopy")
    assert max(k for k, r in enumerate(got["bars"]) if r["time"] <= entry) >= 300  # 週末の足は無い・指標の助走
    sent = list(dow.s3.paths)
    assert len(sent) == len(set(sent)) <= d.MAX_FILES
    five = dow.bars("5m")
    assert five["timeframe"] == "5m"
    assert {tf: f["state"] for tf, f in five["frames"].items()} == {
        "5m": "saved", "15m": "saved", "1h": "saved", "4h": "saved", "1d": "ready"}  # fmt: skip
    i = max(k for k, r in enumerate(five["bars"]) if r["time"] <= entry)
    assert i == 450 and len(five["bars"]) == 450 + 1 + 24 + 50
    assert five["bars"][i] == {"time": utc(2027, 1, 14, 14, 0), "open": 40_000.0, "high": 40_000.02,
                               "low": 39_999.98, "close": 40_000.0, "volume": 2.5}  # fmt: skip
    for tf in ("15m", "1h"):
        assert dow.bars(tf)["timeframe"] == tf
    assert dow.s3.paths == sent and dow.hyper.calls == [] and dow.s3.closed > 0
    assert dow.store.chart_spend["2027-01-29"]["files"] == len(sent)


def test_vix_four_hours(env):
    w = World(env, 2_000)
    res = w.press("VIX", utc(2027, 1, 5, 9), 6 * 24 * HOUR, 20.0, side="S")
    assert res["bars"]["timeframe"] == "4h"
    assert w.bars()["symbol"] == "VOLIDXUSD"
    # 12 月は月のファイル 1 個、1 月は日のファイル
    assert "/VOLIDXUSD/2026/11_candles_min_1.bi5" in w.s3.paths
    assert all(p.startswith("/VOLIDXUSD/2027/00/") for p in w.s3.paths if "candles_min_1.bi5" in p and "2027" in p)


def test_old_trade_keeps_its_timeframe(env):
    """R2: 直近だけの取り出し元の日足で妥協しない"""
    w = World(env, 150_000)
    res = w.press("ドル円", OLD, 2 * HOUR, 150.0, currency="JPY")
    assert res["bars"]["timeframe"] == "4h" and w.bars()["source"] == "Dukascopy"
    assert w.hyper.calls == []


def test_recent_trade_uses_the_first_source(env):
    w = World(env, 150_000)
    w.press("ドル円", utc(2027, 1, 26, 5), 2 * HOUR, 150.0, currency="JPY")
    assert w.bars()["source"] == "Hyperliquid"
    assert w.s3.paths == []


def test_monday_reaches_back_to_friday(dow):
    res = dow.press("米国30", utc(2027, 1, 18, 0, 30), HOUR, 40_000.0)
    assert res["bars"]["timeframe"] == "4h"
    assert "/USA30IDXUSD/2027/00/15/BID_candles_min_1.bi5" in dow.s3.paths
    times = [r["time"] for tf in ("5m", "4h") for r in dow.bars(tf)["bars"]]
    assert not any(utc(2027, 1, 16) <= t < utc(2027, 1, 17, 20) for t in times)  # 閉まっている間の足は無い


def test_date_only_exit_waits_for_the_whole_day(dow):
    """B1: 決済の日（日本時間）の終わりまで配られていなければ付けない。配られた後は決済の日まで入る"""
    end = date_only.day_end_ms("2027-01-28")  # 14:59:59.999Z
    entry = utc(2027, 1, 26, 14)
    dow.now = utc(2027, 1, 28, 20)  # 配られているのは 27 日まで
    exit_ = {"time": end, "price": 40_000.0, "reason": "lc", "dateOnly": True}
    assert reason(dow.press("ダウ", entry, HOUR, 40_000.0, exit=exit_)) == "forming"
    assert dow.s3.paths == []
    dow.now = NOW
    res = dow.api.put(f"/api/trades/{dow.tid}/bars-request", A).get_json()
    assert dow.bars()["bars"][-1]["time"] + bars.TIMEFRAME_MS[res["bars"]["timeframe"]] > end


# ── 一時の失敗で長い足に妥協しない（B2）──

OLD = utc(2024, 9, 25, 5)  # 直近だけの取り出し元には 4 時間足が無い（日足はある）


@pytest.mark.parametrize("reply,cred,spend,want", [
    (None, "sts", None, "unavailable"), (None, "identityToken", None, "unavailable"),
    (lambda: Res(403), None, None, "unavailable"), (lambda: Res(503), None, None, "unavailable"),
    (TimeoutError(), None, None, "unavailable"), (lambda: Res(200, b"x"), None, None, "unavailable"),
    (None, None, {"files": d.DAILY_FILES, "bytes": 0}, "budget"),
])  # fmt: skip
def test_temporary_failure_never_settles_for_longer_bars(env, reply, cred, spend, want):
    w = World(env, 150_000)
    w.s3.reply, w.creds.fail = reply, cred
    if spend:
        w.store.chart_spend["2027-01-29"] = spend
    assert reason(w.press("ドル円", OLD, 2 * HOUR, 150.0, currency="JPY")) == want
    assert w.hyper.calls == []
    w.s3.reply = w.creds.fail = None  # 直った後は合う時間足で付く
    w.store.chart_spend.clear()
    assert w.api.put(f"/api/trades/{w.tid}/bars-request", A).get_json()["bars"]["timeframe"] == "4h"


@pytest.mark.parametrize("why", ["busy", "missing", "timeout"])
def test_temporary_busy_and_missing_are_unavailable(env, monkeypatch, why):
    def fail(*_a):
        raise SourceUnavailable(why)

    w = World(env, 150_000)
    monkeypatch.setattr(DukascopySource, "fetch", fail)
    assert reason(w.press("ドル円", OLD, 2 * HOUR, 150.0, currency="JPY")) == "unavailable"
    assert w.hyper.calls == []


@pytest.mark.parametrize("name,reply,price", [
    ("ドル円", lambda: Res(404), 150_000),  # 足が無い（noBars）
    ("ドル円", None, 160_000),  # 価格が合わない
    ("ビットコイン", None, 150_000),  # 記号が無い
])  # fmt: skip
def test_permanent_failure_goes_on_to_the_next_source(env, name, reply, price):
    w = World(env, price)
    w.s3.reply = reply
    currency = "USD" if name == "ビットコイン" else "JPY"
    res = w.press(name, OLD, 2 * HOUR, 150.0, currency=currency)
    assert res["bars"]["timeframe"] == "1d" and w.bars()["source"] == "Hyperliquid"


def test_temporary_failure_of_the_first_source_may_use_the_same_timeframe(env):
    w = World(env, 150_000)

    def down(*_a):
        raise SourceUnavailable("unreachable")

    w.hyper.fetch = down
    res = w.press("ドル円", utc(2027, 1, 26, 5), 2 * HOUR, 150.0, currency="JPY")
    assert res["bars"]["timeframe"] == "4h" and w.bars()["source"] == "Dukascopy"


def test_every_reason_is_either_temporary_or_permanent():
    later = set(chart_make.TEMPORARY.values())
    permanent = {"noSymbol", "noBars", "noBarAtTime", "priceMismatch", "currencyMismatch"}
    assert later == {"unavailable", "forming", "budget"}
    assert later | permanent | {"busy"} == set(bars_request.TRY_REASONS)  # busy は取り出し元に行く前の連打の歯止め
    assert set(chart_make.TEMPORARY) == {"unavailable", "budget", "forming"}


# ── 試した後に取り出し元が増えた（N1）──


@pytest.mark.parametrize("tried,sources,can", [
    ({"reason": "noSymbol"}, "HD", True), ({"reason": "noSymbol"}, "H", False),
    ({"reason": "noBars"}, "HD", True), ({"reason": "noBars", "sources": ["Hyperliquid"]}, "HD", True),
    ({"reason": "noBars", "sources": ["Hyperliquid", "Dukascopy"]}, "HD", False),
    ({"reason": "priceMismatch"}, "HD", False), ({"reason": "unavailable"}, "HD", False),
])  # fmt: skip
def test_chart_now_after_a_source_is_added(dow, tried, sources, can):
    dow.press("ダウ", utc(2027, 1, 29), HOUR, 40_000.0)  # forming
    doc = dow.store.get_trade(A, dow.tid)
    doc = {**doc, "barsRequest": {"requestedAt": 1, "tried": {**tried, "at": 2}}}
    chosen = tuple({"H": dow.hyper, "D": dow.duka}[c] for c in sources)
    assert chart_make.can_make_now(chosen, lambda iid: dow.store.get_instrument(A, iid), doc) is can


def test_no_bars_remembers_the_sources(env):
    w = World(env, 150_000)
    w.hyper.fetch = lambda *_a: []
    w.s3.reply = lambda: Res(404)
    w.press("ドル円", OLD, HOUR, 150.0, currency="JPY")
    tried = w.api.get(f"/api/trades/{w.tid}", A).get_json()
    assert set(tried["barsRequest"]["tried"]["sources"]) == {"Hyperliquid", "Dukascopy"}
    assert "chartNow" not in tried


def test_one_press_shares_the_file_limit(dow):
    """N6: 1 回押す間の取り直しも合わせて 48 ファイル・16 MiB"""
    one = dow.duka.session()
    span = (utc(2027, 1, 4), utc(2027, 1, 27))
    began = time.monotonic()
    one.fetch("USA30IDXUSD", "5m", *span, began + 30)
    sent = len(dow.s3.paths)
    assert d.MAX_FILES / 2 < sent <= d.MAX_FILES
    assert one.fetch("USA30IDXUSD", "15m", *span, began + 30) and len(dow.s3.paths) == sent  # 取ったものは数えない
    dow.duka._cache = one._cache = d.FileCache()
    with pytest.raises(SourceTooWide):
        one.fetch("USA30IDXUSD", "15m", *span, began + 30)
    assert len(dow.s3.paths) == sent
    assert dow.duka.session().fetch("USA30IDXUSD", "15m", *span, began + 30)  # 次に押すと 0 から


@pytest.mark.parametrize("status", [400, 403])
def test_rejected_credentials_are_dropped(dow, status):
    dow.s3.reply = lambda: Res(status)
    assert reason(dow.press("ダウ", utc(2027, 1, 14, 14), HOUR, 40_000.0)) == "unavailable"
    assert dow.creds.forgotten > 0


# ── 要求しない（AC-2）──


@pytest.mark.parametrize("name,entry,form,want", [
    ("NYダウ", utc(2027, 1, 29, 0, 0), "spotCfd", "forming"),  # 今日の決済
    ("TOPIX", utc(2027, 1, 14, 14), "spotCfd", "noSymbol"),
    ("NYダウ先物", utc(2027, 1, 14, 14), "spotCfd", "noSymbol"),
    ("NYダウ", utc(2027, 1, 14, 14), "future", "noSymbol"),
])  # fmt: skip
def test_sends_nothing(dow, name, entry, form, want):
    assert reason(dow.press(name, entry, HOUR, 40_000.0, form=form)) == want
    assert dow.s3.paths == [] and dow.store.chart_spend == {}


def test_yesterday_is_not_ready_until_one_o_clock(dow):
    entry = utc(2027, 1, 28, 14)
    dow.now = utc(2027, 1, 29, 0, 59)
    assert reason(dow.press("ダウ", entry, HOUR, 40_000.0)) == "forming"
    dow.now = utc(2027, 1, 29, 1, 0)
    res = dow.api.put(f"/api/trades/{dow.tid}/bars-request", A).get_json()
    assert res["bars"]["timeframe"] == "4h"


def test_daily_budget(dow):
    entry = utc(2027, 1, 14, 14)
    assert "bars" in dow.press("ダウ", entry, HOUR, 40_000.0)
    used = dict(dow.store.chart_spend["2027-01-29"])
    sent = len(dow.s3.paths)
    dow.duka._cache = d.FileCache()  # 取ったファイルの使い回しなし
    room = {"files": d.DAILY_FILES - used["files"], "bytes": d.DAILY_BYTES - used["bytes"]}
    for name, key in (("US30", "files"), ("米国30", "bytes")):
        over = {**room, key: room[key] + 1}
        dow.store.chart_spend["2027-01-29"] = dict(over)
        assert reason(dow.press(name, entry, HOUR, 40_000.0)) == "budget"
        assert dow.store.chart_spend["2027-01-29"] == over
    assert len(dow.s3.paths) == sent
    dow.store.chart_spend["2027-01-29"] = dict(room)  # ちょうどは送る
    assert "bars" in dow.api.put(f"/api/trades/{dow.tid}/bars-request", A).get_json()


def test_budget_store_down_sends_nothing(dow):
    dow.store.fail_limits = True
    assert reason(dow.press("ダウ", utc(2027, 1, 14, 14), HOUR, 40_000.0)) == "unavailable"
    assert dow.s3.paths == []


def test_budget_is_shared_between_instances(api, clock):
    """2 つのインスタンス（同じ保存先）から同時に来ても上限を超えない（記憶とエミュレーターの両方）"""
    day = f"2027-02-{random.randrange(10, 28)}"
    with ThreadPoolExecutor(6) as pool:
        def one(_):
            try:
                return api.store.reserve_chart_source(day, 10, 100, 35, 10_000)
            except StoreUnavailable:
                return False

        got = list(pool.map(one, range(6)))
    assert 1 <= sum(got) <= 3
    while api.store.reserve_chart_source(day, 10, 100, 35, 10_000):
        pass
    assert api.store.reserve_chart_source(day, 5, 100, 35, 10_000)
    assert not api.store.reserve_chart_source(day, 1, 0, 35, 10_000)


# ── 失敗（AC-4・AC-6）──

BAD_ROW = {600: (600 * 60, 40_000_000, 40_000_000, 40_000_001, 40_000_020, 0.5)}  # 安値 > 始値
BAD_TIME = {600: (601 * 60, 40_000_000, 40_000_000, 39_999_980, 40_000_020, 0.5)}
NAN = {600: (600 * 60, 40_000_000, 40_000_000, 39_999_980, 40_000_020, float("nan"))}
T = utc(2027, 1, 14)


@pytest.mark.parametrize("reply,why", [
    (lambda: Res(403, b"<Error>EXAMPLEKEY</Error>"), "denied"),
    (lambda: Res(301), "status"), (lambda: Res(503), "status"), (lambda: Res(204), "status"),
    (TimeoutError("EXAMPLEKEY"), "unreachable"),
    (lambda: Res(200, b"", {"Content-Length": str(d.DAY_BYTES + 1)}), "tooLarge"),
    (lambda: Res(200, b"x" * (d.DAY_BYTES + 1), {}), "tooLarge"),
    (lambda: Res(200, b""), "shape"),
    (lambda: Res(200, b"not lzma"), "shape"),
    (lambda: Res(200, day_file(T, 40_000_000)[:-40]), "shape"),
    (lambda: Res(200, pack(b"\0" * 24 * 1439)), "shape"),
    (lambda: Res(200, pack(b"\0" * 24 * 1441)), "shape"),
    (lambda: Res(200, day_file(T, 40_000_000, over=BAD_ROW)), "shape"),
    (lambda: Res(200, day_file(T, 40_000_000, over=BAD_TIME)), "shape"),
    (lambda: Res(200, day_file(T, 40_000_000, over=NAN)), "shape"),
])  # fmt: skip
def test_failures_leave_the_request(dow, capsys, reply, why):
    dow.s3.reply = reply
    res = dow.press("ダウ", utc(2027, 1, 14, 14), HOUR, 40_000.0)
    assert reason(res) == "unavailable"
    assert len(dow.s3.paths) == len(set(dow.s3.paths))  # 再試行なし
    assert (dow.creds.forgotten > 0) is (why == "denied")
    doc = dow.store.get_trade(A, dow.tid)
    assert bars_request.kind_of(doc) == "open"
    assert [t for t, _ in targets(dow.store.list_trades(A)).items] == [dow.tid]  # 手元の道具の対象に残る
    err = capsys.readouterr().err
    assert f'"source":"Dukascopy","reason":"{why}"' in err
    assert "EXAMPLE" not in err and "AWS4" not in err and "EXAMPLE" not in str(res)


@pytest.mark.parametrize("why", ["identityToken", "sts", "stsShape"])
def test_no_credentials(dow, capsys, why):
    dow.creds.fail = why
    assert reason(dow.press("ダウ", utc(2027, 1, 14, 14), HOUR, 40_000.0)) == "unavailable"
    assert dow.s3.paths == [] and dow.store.chart_spend == {}
    assert f'"reason":"{why}"' in capsys.readouterr().err


def test_missing_weekday_is_not_a_hole(dow):
    dow.s3.missing = {"/USA30IDXUSD/2027/00/14/BID_candles_min_1.bi5"}
    assert reason(dow.press("ダウ", utc(2027, 1, 14, 14), HOUR, 40_000.0)) == "unavailable"


def test_missing_day_away_from_the_trade_is_left_out(dow):
    """取引の無い平日の欠け（祝日など）は穴のまま作る。値と時刻の照らしは変わらない（#441 のレビュー N1）"""
    dow.s3.missing = {"/USA30IDXUSD/2027/00/01/BID_candles_min_1.bi5"}
    entry = utc(2027, 1, 14, 14)
    assert dow.press("ダウ", entry, HOUR, 40_000.0)["bars"]["timeframe"] == "4h"
    days = {r["time"] // DAY_MS for r in dow.bars("5m")["bars"]} | {r["time"] // DAY_MS for r in dow.bars()["bars"]}
    assert utc(2027, 1, 1) // DAY_MS not in days and {utc(2026, 12, 31) // DAY_MS, entry // DAY_MS} <= days
    assert reason(dow.press("NYダウ", entry, HOUR, 39_000.0)) == "priceMismatch"


DEC, NOV = "/USA30IDXUSD/2026/11_candles_min_1.bi5", "/USA30IDXUSD/2026/10_candles_min_1.bi5"


@pytest.mark.parametrize("path", [DEC, NOV])
def test_missing_month_is_never_saved(dow, path):
    """月のファイルの欠け（途中の月・始まりの月）は一時の理由で断り、後で押せば作れる（再レビュー RN1）"""
    dow.s3.missing = {path}
    entry = utc(2027, 1, 20, 14)
    assert reason(dow.press("ダウ", entry, HOUR, 40_000.0)) == "unavailable"
    assert dow.store.count(A, "bars") == 0
    dow.s3.missing = set()
    assert "bars" in dow.api.put(f"/api/trades/{dow.tid}/bars-request", A).get_json()
    times = [r["time"] for r in dow.bars("4h")["bars"]]
    assert max(b - a for a, b in zip(times, times[1:], strict=False)) <= 52 * HOUR  # 週末だけ


@pytest.mark.parametrize("days,ok", [
    ((4, 5, 6), True), ((4, 5, 6, 7), False), ((1, 2, 3, 4, 5), True), ((1, 2, 3, 4, 5, 6), False),
])  # fmt: skip
def test_hole_of_three_weekdays_is_the_most(dow, days, ok):
    """祝日で続けて休む長さ（平日 3 日）までは穴のまま作る。週末は数えない（2027-01-01 は金曜）"""
    dow.s3.missing = {f"/USA30IDXUSD/2027/00/{x:02d}/BID_candles_min_1.bi5" for x in days}
    assert ("bars" in dow.press("ダウ", utc(2027, 1, 14, 14), HOUR, 40_000.0)) is ok


def test_has_hole():
    def times(*spans):
        return [utc(2026, 11, 1) + x * DAY_MS for a, b in spans for x in range(a, b)]

    files = plan_files("X", utc(2026, 10, 5), utc(2026, 11, 30), NOW)
    last = utc(2026, 11, 30, 23)
    assert not d.has_hole([], files, last)
    assert d.has_hole(times((0, 30)), files, last)  # 10 月が丸ごと無く、11 月の初めから始まる = 欠け
    assert not d.has_hole(times((11, 30)), files, last)  # 11 月の途中から始まる = 記号の始まり
    assert d.has_hole(times((11, 20)), files, last)  # 終わりの側の欠け


@pytest.mark.parametrize("day", [14, 15, 18])
def test_missing_day_of_a_held_trade(dow, day):
    """イン（木曜）〜 決済（月曜）に掛かる平日が欠けたら作らない"""
    dow.s3.missing = {f"/USA30IDXUSD/2027/00/{day}/BID_candles_min_1.bi5"}
    assert reason(dow.press("ダウ", utc(2027, 1, 14, 14), 4 * 24 * HOUR, 40_000.0)) == "unavailable"


# ── 取ったファイルの入れ物（#441 のレビュー N7）──


def trade_times(n: int) -> list[int]:
    """直近 3 週間の平日に 1 日 1〜2 件（取り込みの形）。今日は 2027-01-29"""
    days = [utc(2027, 1, x) for x in range(8, 28) if date(2027, 1, x).weekday() < 5]
    return [days[i * len(days) // n] + 14 * HOUR + i * MIN for i in range(n)]


def test_near_trades_share_the_files(dow):
    """同じ物・近い日の 20 件の取り込み: 取ったファイルは取り直さず、上限に数えるのも取った分だけ"""
    counts, alone = [], 0
    for entry in trade_times(20):
        before = len(dow.s3.paths)
        assert dow.press("ダウ", entry, HOUR, 40_000.0)["bars"]["timeframe"] == "4h"
        counts.append(len(dow.s3.paths) - before)
        one = World(dow.env, dow.price)  # 入れ物の空のインスタンス
        one.press("ダウ", entry, HOUR, 40_000.0)
        assert one.bars("5m")["bars"] == dow.bars("5m")["bars"]  # 入れ物から作っても同じ足
        alone += len(one.s3.paths)
    assert counts[0] > 10 and sum(counts[1:]) < 40
    assert len(dow.s3.paths) == len(set(dow.s3.paths)) == dow.store.chart_spend["2027-01-29"]["files"]
    assert len(dow.s3.paths) * 5 < alone


def test_file_cache_is_small():
    box = d.FileCache(max_bytes=100)
    for k in "abc":
        box.put(k, b"x" * 40)
    assert box.get("a") is None and box.size == 80  # 古い順に捨てる
    assert box.get("b")
    box.put("d", b"x" * 40)
    assert box.get("c") is None and box.get("b") and box.get("d")
    box.put("b", b"y" * 10)
    assert box.size == 50 and box.get("b") == b"y" * 10
    box.put("e", b"x" * 101)
    assert box.get("e") is None and box.size <= 100


def test_broken_or_missing_files_are_not_kept(dow):
    """形の違う応答・無かったファイルは入れ物に置かない = 次に押すと取り直す"""
    entry = utc(2027, 1, 14, 14)
    bad = "/USA30IDXUSD/2027/00/14/BID_candles_min_1.bi5"
    dow.s3.cache[bad] = b"broken"
    assert reason(dow.press("ダウ", entry, HOUR, 40_000.0)) == "unavailable"
    del dow.s3.cache[bad]
    dow.s3.missing = {bad}
    assert reason(dow.api.put(f"/api/trades/{dow.tid}/bars-request", A).get_json()) == "unavailable"
    dow.s3.missing = set()
    assert "bars" in dow.api.put(f"/api/trades/{dow.tid}/bars-request", A).get_json()
    assert dow.s3.paths.count(bad) == 3


def test_missing_weekend_is_closed(dow):
    dow.s3.missing = {f"/USA30IDXUSD/2027/00/{x}/BID_candles_min_1.bi5" for x in (16, 17)}
    assert "bars" in dow.press("ダウ", utc(2027, 1, 18, 14), HOUR, 40_000.0)


def test_before_the_first_file_there_are_no_bars(dow):
    dow.s3.reply = lambda: Res(404)
    assert reason(dow.press("ダウ", utc(2027, 1, 14, 14), HOUR, 40_000.0)) == "noBars"


@pytest.mark.parametrize("price,ok", [(39_801.0, True), (39_799.0, False)])
def test_price_check(dow, price, ok):
    res = dow.press("ダウ", utc(2027, 1, 14, 14), HOUR, price)
    assert ("bars" in res) is ok
    assert ok or reason(res) == "priceMismatch"


@pytest.mark.parametrize("price,ok", [(20.5, True), (20.52, False)])
def test_vix_allows_the_wide_spread(env, price, ok):
    """VIX の足は売値だけで、買値との差が 1% 近くある。許容は VIX だけ 1.5%（#437）"""
    res = World(env, 2_000).press("VIX", utc(2027, 1, 14, 14), HOUR, price, side="S")
    assert ("bars" in res) is ok
    assert ok or reason(res) == "priceMismatch"


def test_only_vix_has_a_wider_tolerance():
    assert {k for k, f in d.FEEDS.items() if f.symbol.tolerance != 0.005} == {"vix"}


def test_only_symbol_and_date_go_out(dow):
    dow.press("ダウ", utc(2027, 1, 14, 14), HOUR, 40_000.0)
    for h in dow.s3.headers:
        assert set(h) == {"x-amz-content-sha256", "x-amz-date", "x-amz-request-payer", "x-amz-security-token",
                          "Authorization"}  # fmt: skip
        assert h["x-amz-request-payer"] == "requester"
        assert dow.tid not in str(h) and A not in str(h)


def test_slow_server_stops_at_the_deadline():
    server = socket.create_server(("127.0.0.1", 0))
    server.settimeout(5)
    held = []

    def serve():
        try:
            while True:
                held.append(server.accept()[0])
        except OSError:
            pass

    threading.Thread(target=serve, daemon=True).start()
    port = server.getsockname()[1]
    src = DukascopySource(Creds(), lambda *_: True, clock=lambda: NOW / 1000,
                          connect=lambda _h, t: http.client.HTTPConnection("127.0.0.1", port, timeout=t))  # fmt: skip
    began = time.monotonic()
    with pytest.raises(SourceUnavailable):
        src.fetch("USA30IDXUSD", "5m", utc(2027, 1, 13, 20), utc(2027, 1, 14, 20), began + 0.4)
    assert time.monotonic() - began < 2
    server.close()
    for s in held:
        s.close()


def test_slow_body_does_not_leave_the_threads():
    """N3: 少しずつ届く本文でも、締め切りの後に受け取りのスレッドが残らない"""
    server = socket.create_server(("127.0.0.1", 0))
    over = threading.Event()

    def drip(s):
        try:
            s.recv(65536)
            s.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 60000\r\n\r\n")
            while not over.wait(0.05):
                s.sendall(b"x")
        except OSError:
            pass
        finally:
            s.close()

    def serve():
        try:
            while True:
                threading.Thread(target=drip, args=(server.accept()[0],), daemon=True).start()
        except OSError:
            pass

    threading.Thread(target=serve, daemon=True).start()
    port = server.getsockname()[1]
    src = DukascopySource(Creds(), lambda *_: True, clock=lambda: NOW / 1000,
                          connect=lambda _h, t: http.client.HTTPConnection("127.0.0.1", port, timeout=t))  # fmt: skip
    with pytest.raises(SourceUnavailable):
        src.fetch("USA30IDXUSD", "5m", utc(2027, 1, 13, 20), utc(2027, 1, 14, 20), time.monotonic() + 0.4)
    until = time.monotonic() + 3
    while (left := [t for t in threading.enumerate() if t.name == "dukascopy"]) and time.monotonic() < until:
        time.sleep(0.05)
    over.set()
    server.close()
    assert left == []


# ── ファイルの選び方（AC-5 の 1 回の上限）──


def test_plan_covers_every_day_once():
    rng = random.Random(432)
    for _ in range(300):
        start = utc(2025, 1, 1) + rng.randrange(700 * 24 * 60) * MIN
        last = start + rng.randrange(1, 200 * 24 * 60) * MIN
        try:
            files = plan_files("X", start, last, NOW)
        except SourceTooWide:
            continue
        assert len(files) <= d.MAX_FILES and sum(f.max_bytes for f in files) <= d.MAX_BYTES
        days = [f.first + timedelta(days=i) for f in files for i in range(f.days)]
        assert days == sorted(set(days))  # 重ならず、時刻の順
        want = datetime.fromtimestamp(start / 1000, UTC).date()
        while want <= datetime.fromtimestamp(last / 1000, UTC).date():
            assert want in days
            want += timedelta(days=1)


def test_plan_limits():
    # 月のファイル 16 個（16 MiB）ちょうどは送り、17 個は送らない
    assert len(plan_files("X", utc(2025, 1, 1), utc(2026, 4, 30), NOW)) == 16
    with pytest.raises(SourceTooWide):
        plan_files("X", utc(2025, 1, 1), utc(2026, 5, 31), NOW)
    with pytest.raises(SourceTooWide):
        plan_files("X", 0, NOW, NOW)


def test_long_holds_fit_in_one_fetch():
    """保有 1 年まで、押した日によらず 1 回の上限に収まる（端の月も月のファイルにする）"""
    from loss_note_api import bar_frames

    over = 0
    for month in range(1, 13):
        for day in (1, 3, 4, 28):
            now = utc(2027, month, day, 3)
            for hold in range(1, 341):
                start, end = bar_frames.window(now - (hold + 2) * DAY_MS, now - 2 * DAY_MS, "4h", 5_000)
                last = min(end, now - now % DAY_MS) - 1
                assert len(plan_files("X", start, last, now)) <= d.MAX_FILES
                span = (d._day_of(start), d._day_of(last), d._day_of(now))
                over += len(d._files_of("X", *span, d.MONTH_FROM_DAYS)) > d.MAX_FILES
    assert over > 0  # 端の月を日のファイルのままにすると超える場面が入っている


def test_month_file_is_used_three_days_after_the_month():
    span = (utc(2027, 1, 1), utc(2027, 1, 31, 23, 59))
    assert not any(f.monthly for f in plan_files("X", *span, utc(2027, 2, 3, 23)))
    month = File("/X/2027/00_candles_min_1.bi5", date(2027, 1, 1), 31, True)
    assert plan_files("X", *span, utc(2027, 2, 4))[-1] == month


def test_weekly_trade_gets_four_hours(dow):
    """記録の時間足が週足でも、開いたときの 4 時間足で作る（#441）"""
    assert dow.press("ダウ", utc(2027, 1, 14, 14), HOUR, 40_000.0, timeframe="1w")["bars"]["timeframe"] == "4h"


# ── 1 分足 → 時間足（AC-3）──


def test_hand_calculated_bars():
    f = File("/X", date(2027, 1, 14), 1, False)
    o = {  # 秒, 始, 終, 安, 高, 出来高
        0: (0, 100, 104, 99, 105, 1.0),
        3: (180, 104, 101, 97, 104, 2.0),
        4: (240, 500, 500, 500, 500, 0.0),  # 値動きなし（使わない）
        5: (300, 102, 103, 102, 110, 0.25),
    }
    raw = pack(b"".join(struct.pack(">5If", *o.get(i, (i * 60, 1, 1, 1, 1, 0.0))) for i in range(1440)))
    b5, b4h, b1d = (d.Bars(tf, 10) for tf in ("5m", "4h", "1d"))
    for b in (b5, b4h, b1d):
        assert b.add(minutes_of(f, raw)) == 3
    assert b5.rows() == [
        {"time": T, "open": 10.0, "high": 10.5, "low": 9.7, "close": 10.1, "volume": 3.0},
        {"time": T + 5 * MIN, "open": 10.2, "high": 11.0, "low": 10.2, "close": 10.3, "volume": 0.25},
    ]
    whole = [{"time": T, "open": 10.0, "high": 11.0, "low": 9.7, "close": 10.3, "volume": 3.25}]
    assert b4h.rows() == b1d.rows() == whole


def test_day_and_month_files_make_the_same_bars():
    rng = random.Random(7)
    first, rows = date(2026, 2, 1), []
    for _ in range(28 * 1440):
        o, c = rng.randrange(900, 1100), rng.randrange(900, 1100)
        rows.append((o, c, min(o, c) - rng.randrange(5), max(o, c) + rng.randrange(5), rng.choice((0.0, 0.5, 1.25))))
    month = pack(b"".join(struct.pack(">4If4If", 1, 1, 1, 1, 1.0, *r) for r in rows))
    for tf in ("1m", "15m", "1h", "4h", "1d"):
        a, b = d.Bars(tf, 100), d.Bars(tf, 100)
        a.add(minutes_of(File("/m", first, 28, True), month))
        for i in range(28):
            part = rows[i * 1440:(i + 1) * 1440]
            raw = pack(b"".join(struct.pack(">5If", k * 60, *r) for k, r in enumerate(part)))
            b.add(minutes_of(File("/d", first + timedelta(days=i), 1, False), raw))
        got = a.rows()
        assert got == b.rows() and [r["time"] for r in got] == sorted({r["time"] for r in got})
        assert all(r["low"] <= min(r["open"], r["close"]) and max(r["open"], r["close"]) <= r["high"] for r in got)
        assert sum(r["volume"] for r in got) == sum(r[4] for r in rows)


def test_hourly_month_files():
    """日足のファイルの選び方と形（#482）"""
    from loss_note_api import bar_frames

    for month in range(1, 13):
        for day in range(1, 29):
            now = utc(2027, month, day, 3)
            for ago in (2, 40, 400):
                entry = now - ago * DAY_MS
                start, end = bar_frames.window(entry, entry, "1d")
                last = min(end + DAY_MS, now - now % DAY_MS) - 1
                files = plan_files("X", start, last, now, True)
                assert len(files) <= d.MAX_HOURLY_FILES and sum(f.max_bytes for f in files) <= 7 * 1024 * 1024
                days = [f.first + timedelta(days=i) for f in files for i in range(f.days)]
                assert days == sorted(set(days)) and all(f.hourly == f.monthly for f in files)
    f = File("/h", date(2026, 2, 1), 28, True, True)
    first = utc(2026, 2, 1)
    rows = list(minutes_of(f, hour_file(first, 28, 1000)))
    assert rows[0] == (first + 23 * HOUR, 1000, 1020, 980, 1000, 30.0)  # 日曜 23 時から
    assert len(rows) == sum(is_open(first + h * HOUR) for h in range(28 * 24))
    for bad in (hour_file(first, 27, 1000), day_file(first, 1000), b"x"):
        with pytest.raises(SourceUnavailable):
            list(minutes_of(f, bad))


# ── 銘柄と設定（AC-7）──


@pytest.mark.parametrize("name,coin", [
    ("VIX", "VOLIDXUSD"), ("恐怖指数", "VOLIDXUSD"), ("米国VI", "VOLIDXUSD"),
    ("US30", "USA30IDXUSD"), ("米国30", "USA30IDXUSD"), ("ダウ", "USA30IDXUSD"), ("dow", "USA30IDXUSD"),
    ("NYダウ CFD", "USA30IDXUSD"), ("dax", "DEUIDXEUR"), ("ドイツ40", "DEUIDXEUR"),
    ("日本225円", "JPNIDXJPY"), ("nky", "JPNIDXJPY"), ("米国500", "USA500IDXUSD"), ("US100", "USATECHIDXUSD"),
    ("金", "XAUUSD"), ("銀", "XAGUSD"), ("WTI原油", "LIGHTCMDUSD"), ("ブレント", "BRENTCMDUSD"),
    ("ユーロ/米ドル", "EURUSD"), ("GBPUSD", "GBPUSD"), ("ドル円", "USDJPY"), ("ポンド円", "GBPJPY"),
    ("豪ドル/円", "AUDJPY"),
    ("日本225ドル", None), ("TOPIX", None), ("豪ドル/米ドル", None), ("円ドル", None), ("NVDA", None), ("BTC", None),
    ("VIX先物", None), ("US30 mini", None),
])  # fmt: skip
def test_names_without_underlying(name, coin):
    sym = DukascopySource(None, None).symbol_for({"record": {}}, {"name": name, "underlying": None})
    assert (sym.coin if sym else None) == coin


@pytest.mark.parametrize("name,under", [
    ("VIXY", "VIX"), ("UVXY", "VIX"), ("VXX", "VIX"), ("SVXY", "VIX"), ("VIX", "UVXY"), ("VIXブル2倍", "VIX"),
    ("VIX ETF", "VIX"), ("ダウ ETF", "ダウ"), ("NYダウ・ダブル・ブル", "ダウ"), ("NYダウベア上場投信", "ダウ"),
    ("日経レバ", "日経225"), ("日経平均インバース", "日経225"), ("1321", "日経225"), ("1570 日経", "日経225"),
    ("SPY", "S&P500"), ("TQQQ", "ナスダック100"), ("2x NASDAQ", "ナスダック100"), ("GLD", "金"), ("USO", "WTI"),
])  # fmt: skip
def test_products_on_an_index_are_never_the_index(name, under):
    inst = {"name": name, "underlying": under}
    for table in (chart_symbols.HYPERLIQUID, d.SYMBOLS):
        assert chart_symbols.symbol_for({"record": {}}, inst, table) is None


def test_no_known_name_is_a_product():
    known = {k for k, thing in chart_symbols.TABLE.items() if thing in chart_symbols.HYPERLIQUID or thing in d.SYMBOLS}
    assert [k for k in known if chart_symbols._PRODUCT_MARK.search(k)] == []


def test_feeds():
    coins = [f.symbol.coin for f in FEEDS.values()]
    assert len(set(coins)) == len(coins)
    for f in FEEDS.values():
        assert f.symbol.coin.isalnum() and f.symbol.coin.isascii()
        assert f.symbol.coin.endswith(f.symbol.currency)


ROLE = "arn:aws:iam::" + "0" * 12 + ":role/example"


@pytest.mark.parametrize("value,arn,names", [
    ("", ROLE, []),
    ("dukascopy", ROLE, ["Dukascopy"]),
    ("hyperliquid,dukascopy", ROLE, ["Hyperliquid", "Dukascopy"]),
    ("hyperliquid,dukascopy", "", ["Hyperliquid"]),
    ("dukascopy", "架空", []),
])  # fmt: skip
def test_sources_from_env(monkeypatch, capsys, value, arn, names):
    def never(*_a, **_k):
        raise AssertionError("要求を送らない")

    monkeypatch.setattr(chart_source, "_default_open", never)
    monkeypatch.setattr(aws_web_identity.WebIdentityCredentials, "_assume", never)
    env = {chart_source.SOURCES_VAR: value, chart_source.DUKASCOPY_ROLE_VAR: arn}
    assert [s.name for s in chart_source.sources_from_env(env)] == names
    assert "arn:" not in capsys.readouterr().err


def test_covers_prefers_the_source_that_reaches(dow):
    doc = {"record": {"entries": [{"time": NOW - 90 * DAY_MS}], "exit": {"time": NOW - 90 * DAY_MS + HOUR}}}
    assert not chart_make.covers(dow.hyper, doc, NOW, "5m") and chart_make.covers(dow.duka, doc, NOW, "5m")
    assert chart_make.covers(dow.hyper, doc, NOW)  # 4 時間足は約 830 日さかのぼれる
