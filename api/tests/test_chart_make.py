"""［チャートを作る］ でその場で足を取って付ける（Issue #431・設計書 C128・ADR-0036）。

通信はしない: 公開 API の応答は架空の値で作り、urllib の ``open`` の代わりを差し込む。値・時刻・取引はすべて架空。
"""

import contextlib
import io
import json
import urllib.error

import pytest
from conftest import ApiClient
from helpers.bars import bars_count, jst
from helpers.emulator import PROJECT
from helpers.memory_store import MemoryStore
from helpers.records import load_fixture, t1

from loss_note_api import bars, bars_request, chart_make, chart_source, date_only
from loss_note_api.app import create_app
from loss_note_api.bars_attach.plan import targets
from loss_note_api.chart_source import HYPERLIQUID_URL, HyperliquidSource, SourceUnavailable, parse_candles
from loss_note_api.runtime import AUTH_EMULATOR, FIRESTORE_EMULATOR
from loss_note_api.schema import PENDING_ANSWER_FIELDS

A = "chartMakeUserA"
MIN = 60_000
HOUR = 60 * MIN
DAY = 24 * HOUR
M5 = 5 * MIN


class Res(io.BytesIO):
    def __init__(self, body: bytes, status: int = 200):
        super().__init__(body)
        self.status = status


class Upstream:
    """公開 API の代わり。頼まれた記号・時間足・期間の足を返す（値の中心 price・欠ける時刻 gaps）"""

    def __init__(self, price: float = 50_000.0, half: float = 20.0):
        self.price, self.half = price, half
        self.requests: list = []
        self.first = 0  # これより前の足は無い
        self.gaps: set[int] = set()
        self.reply = None  # 決まった応答か例外
        self.on_call = None

    @property
    def bodies(self) -> list[dict]:
        return [json.loads(r.data) for r in self.requests]

    def open(self, req, timeout):
        assert 0 < timeout <= chart_source.TIMEOUT_SECONDS
        self.requests.append(req)
        if self.on_call:
            self.on_call()
        if isinstance(self.reply, Exception):
            raise self.reply
        if self.reply is not None:
            return self.reply
        q = json.loads(req.data)["req"]
        step = bars.TIMEFRAME_MS[q["interval"]]
        t = max(q["startTime"], self.first)
        t += -t % step
        out = []
        while t <= q["endTime"]:
            if t not in self.gaps:
                out.append(candle(q["coin"], q["interval"], t, self.price, self.half))
            t += step
        return Res(json.dumps(out).encode())


def candle(coin, tf, t, price=50_000.0, half=20.0) -> dict:
    return {"t": t, "T": t + bars.TIMEFRAME_MS[tf] - 1, "s": coin, "i": tf, "o": str(price), "c": str(price),
            "h": str(price + half), "l": str(price - half), "v": "0.5", "n": 3}  # fmt: skip


@pytest.fixture
def up():
    return Upstream()


@pytest.fixture
def chart_api(monkeypatch, clock, up):
    monkeypatch.setenv(AUTH_EMULATOR, "127.0.0.1:9099")
    monkeypatch.setenv(FIRESTORE_EMULATOR, "127.0.0.1:8080")
    env = {AUTH_EMULATOR: "127.0.0.1:9099", FIRESTORE_EMULATOR: "127.0.0.1:8080", "GOOGLE_CLOUD_PROJECT": PROJECT}
    store = MemoryStore()
    app = create_app(env, store=store, clock=clock, chart_sources=(HyperliquidSource(open_fn=up.open),))
    return ApiClient(app, store, "memory")


def make(api, now: int, *, ago: int = 2 * DAY, hold: int = HOUR, price: float = 50_000.0, name: str = "日本225",
         inst: dict | None = None, **over) -> tuple[str, int]:  # fmt: skip
    """now の ago 前に決済した取引（イン = 決済 = price）。(取引の ID, エントリーの時刻)"""
    iid = api.instrument(A, name, **{"priceCurrency": "JPY", "productForm": "spotCfd", **(inst or {})})["id"]
    exit_t = now - ago
    entry = exit_t - hold
    res = api.post("/api/trades", A, t1(iid, lc=price - 100, entries=[{"price": price, "quantity": 1, "time": entry}],
                                        exit={"time": exit_t, "price": price, "reason": "lc"}, **over))  # fmt: skip
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"], entry


def mid_bar(clock) -> int:
    """いつ流しても同じになるよう、時計を 4 時間足の区切りの 2 時間後まで戻す（進めるとトークンの期限が切れる）"""
    clock.advance(-((clock() - 2 * HOUR) % (4 * HOUR)))
    now = clock()
    assert 2 * HOUR <= now % (4 * HOUR) < 2 * HOUR + MIN
    return now


def press(api, tid: str) -> dict:
    res = api.put(f"/api/trades/{tid}/bars-request", A)
    assert res.status_code == 200, res.get_json()
    return res.get_json()


def assert_tried(api, tid: str, res: dict, reason: str) -> None:
    mark = res["barsRequest"]
    assert set(mark) == {"requestedAt", "tried"}
    assert mark["tried"]["reason"] == reason and mark["tried"]["at"] >= mark["requestedAt"]
    assert "bars" not in res and bars_count(api, A) == 0
    assert api.get(f"/api/trades/{tid}", A).get_json()["barsRequest"] == mark


# ── できた（AC-1・AC-5）──


def test_makes_chart_in_the_same_request(chart_api, clock, up):
    now = clock()
    tid, entry = make(chart_api, now)
    res = press(chart_api, tid)
    assert "barsRequest" not in res
    assert res["bars"]["timeframe"] == "4h"  # 開いたときの時間足（#441）
    got = chart_api.get(f"/api/trades/{tid}/bars", A).get_json()
    assert (got["symbol"], got["source"]) == ("xyz:JP225", "Hyperliquid")
    rows = got["bars"]
    i = max(k for k, r in enumerate(rows) if r["time"] <= entry)
    # 前 450 本・後は今あるだけ（決済は 2 日前 = 最大 12 本。形成中の足は入れない）
    assert i == 450 and 450 + 10 < len(rows) <= 450 + 1 + 13
    assert rows[-1]["time"] + 4 * HOUR <= now + MIN
    assert len(up.requests) == 1


def test_sends_only_symbol_timeframe_and_period(chart_api, clock, up):
    tid, entry = make(chart_api, clock(), price=50_001.0)
    press(chart_api, tid)
    (req,), (body,) = up.requests, up.bodies
    assert req.full_url == HYPERLIQUID_URL and req.get_method() == "POST"
    assert set(req.headers) == {"Content-type", "User-agent"} and req.headers["User-agent"] == "loss-note"
    assert set(body) == {"type", "req"} and body["type"] == "candleSnapshot"
    assert set(body["req"]) == {"coin", "interval", "startTime", "endTime"}
    # 期間は足の区切りに丸める（エントリー・決済の時刻そのものを送らない）
    assert body["req"]["startTime"] % (4 * HOUR) == 0 and body["req"]["endTime"] % (4 * HOUR) == 0
    assert "50001" not in req.data.decode()


def test_very_old_trade_uses_days(chart_api, clock, up):
    """E6: 3 年前 → 4 時間足は 5,000 本（約 830 日）の外なので、要求を送らずに日足"""
    tid, _ = make(chart_api, clock(), ago=3 * 365 * DAY)
    assert press(chart_api, tid)["bars"]["timeframe"] == "1d"
    assert [b["req"]["interval"] for b in up.bodies] == ["1d"]


@pytest.mark.parametrize("ago", [30 * DAY, 2 * DAY])
def test_four_hours_come_first(chart_api, clock, up, ago):
    """取引の時間足によらず 4 時間足（#441・C131）"""
    tid, _ = make(chart_api, clock(), ago=ago, timeframe="1h")
    assert press(chart_api, tid)["bars"]["timeframe"] == "4h"
    assert [b["req"]["interval"] for b in up.bodies] == ["4h"]


def test_just_closed_trade_uses_the_short_bars(chart_api, clock, up):
    """E7: 決済の 4 時間足がまだ途中 → 短い足で作る（待たせない）"""
    now = mid_bar(clock)
    tid, _ = make(chart_api, now, ago=HOUR)
    assert press(chart_api, tid)["bars"]["timeframe"] == "5m"


def test_listing_gap_steps_to_another_timeframe(chart_api, clock, up):
    """エントリーの時刻の 4 時間足だけ欠けた: 時刻を含む足がある時間足で作る"""
    tid, entry = make(chart_api, mid_bar(clock))
    up.gaps = {entry - entry % (4 * HOUR)}
    assert press(chart_api, tid)["bars"]["timeframe"] == "5m"


def test_exit_date_only_is_not_forming(chart_api, clock, up):
    """決済が日付だけ（時刻 = その日の終わり）の今日の取引は、途中の足で止めない"""
    now = clock()
    day = date_only.day_end_ms(date_only.jst_day_of(now))
    iid = chart_api.instrument(A, "日本225", productForm="spotCfd")["id"]
    body = {**t1(iid), "entries": [{"price": 50_000.0, "quantity": 1, "time": now - 30 * HOUR}],
            "exit": {"time": day, "price": 50_000.0, "dateOnly": True}}  # fmt: skip
    res = chart_api.post("/api/trades", A, body)
    assert res.status_code == 201, res.get_json()
    assert "bars" in press(chart_api, res.get_json()["id"])


# ── 作れなかった（AC-2・AC-3）──


@pytest.mark.parametrize("name,inst,over", [
    ("TOPIX先物", {"productForm": "future"}, {"contractMonth": "2027-03"}),
    ("日経平均VI", {"underlying": "日経平均VI"}, {}),
    ("VIX先物", {"productForm": "future", "underlying": "VIX"}, {}),
    ("日経平均VI先物", {"productForm": "future", "underlying": "日経225"}, {}),
    ("S&P500先物", {"productForm": "future"}, {}),
    ("TOPIX先物", {"productForm": "future", "underlying": "日経225"}, {}),
    ("日経225先物", {}, {}),
    ("NYダウ", {}, {}),
    ("VIX", {}, {}),
    ("架空指数X", {}, {}),
    ("日経225", {"underlying": "TOPIX"}, {}),
    ("日経225", {"underlying": "日経225mini"}, {}),
])  # fmt: skip
def test_unsupported_symbol_sends_nothing(chart_api, clock, up, name, inst, over):
    tid, _ = make(chart_api, clock(), name=name, inst=inst, **over)
    assert_tried(chart_api, tid, press(chart_api, tid), "noSymbol")
    assert up.requests == []


# ── 日経 225 の先物・オプション（#443・設計書 C137）──


def option_position(api, now: int, *, name="日経225オプション", underlying="日経225", price=None, pending=False) -> str:
    """足を持つポジション。price = 原資産の価格（None なら無し = C108 の振り返り待ち）"""
    iid = api.instrument(A, name, priceCurrency="JPY", productForm="option", underlying=underlying)["id"]
    entry, exit_t = now - 3 * DAY, now - 2 * DAY
    record = load_fixture("option-legs.json")["items"][0]["record"]
    legs = [{**leg, "entry": {**leg["entry"], "time": entry}, "exit": {**leg["exit"], "time": exit_t}}
            for leg in record["legs"]]  # fmt: skip
    record = {**record, "instrumentId": iid, "legs": legs, "exit": {**record["exit"], "time": exit_t, "price": price},
              "entries": [{"time": entry, "price": price, "quantity": 1}]}  # fmt: skip
    if price is not None:
        record |= {"lc": price - 500, "tp": price + 500}
    if pending:
        record = {k: v for k, v in record.items() if k not in PENDING_ANSWER_FIELDS} | {"pendingReview": True}
        record["exit"] = {"time": exit_t, "orderType": "market", "reason": "other", "gapSlip": "unanswered"}
    if price is None:
        record.pop("side", None)
        record["entries"] = [{"time": entry, "quantity": 1}]
    res = api.post("/api/trades", A, record)
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


FUTURE = {"productForm": "future"}


@pytest.mark.parametrize("name,inst,over", [
    ("日経225mini 27/03", {"underlying": "日経225"}, {"contractMonth": "2027-03"}),
    ("日経225先物", {}, {}),
    ("日経225マイクロ先物", {"underlying": "日経225"}, {}),
    ("日経225", {}, {}),
])  # fmt: skip
def test_nikkei_futures_use_the_index(chart_api, clock, up, name, inst, over):
    tid, _ = make(chart_api, clock(), name=name, inst={**FUTURE, **inst}, **over)
    assert press(chart_api, tid)["bars"]["timeframe"] == "4h"
    assert chart_api.get(f"/api/trades/{tid}/bars", A).get_json()["symbol"] == "xyz:JP225"


@pytest.mark.parametrize("price,ok", [(50_300.0, True), (50_770.0, True), (50_790.0, False), (49_250.0, True),
                                      (49_220.0, False)])  # fmt: skip
def test_nikkei_future_tolerance(chart_api, clock, price, ok):
    """E1・E2。高値 50,020・安値 49,980 からの外れ: 750 / 50,770 = 1.48%・770 / 50,790 = 1.52%・730 / 49,250 = 1.48%・
    760 / 49,220 = 1.54%"""
    tid, _ = make(chart_api, clock(), price=price, name="日経225先物", inst=FUTURE)
    res = press(chart_api, tid)
    assert ("bars" in res) is ok
    if not ok:
        assert res["barsRequest"]["tried"]["reason"] == "priceMismatch"


def test_nikkei_future_other_frames_keep_the_tolerance(chart_api, clock):
    tid, _ = make(chart_api, clock(), price=50_500.0, name="日経225先物", inst=FUTURE)
    press(chart_api, tid)
    got = chart_api.put(f"/api/trades/{tid}/bars-frames?timeframe=5m", A).get_json()
    assert got["timeframe"] == "5m"


@pytest.mark.parametrize("price,pending", [(50_000.0, False), (45_000.0, False), (None, True)])
def test_option_position_uses_the_index_without_price_check(chart_api, clock, price, pending):
    """E4・E5: 足を持つポジション。原資産の価格があってもなくても、時刻の足があれば付く"""
    tid = option_position(chart_api, clock(), price=price, pending=pending)
    assert press(chart_api, tid)["bars"]["timeframe"] == "4h"
    got = chart_api.put(f"/api/trades/{tid}/bars-frames?timeframe=5m", A).get_json()
    assert got["timeframe"] == "5m"


def test_option_premium_is_not_compared(chart_api, clock):
    """E6: 足を持たないオプション。値はプレミアム"""
    tid, _ = make(chart_api, clock(), price=150.0, name="日経225オプション", inst={"productForm": "option"})
    assert "bars" in press(chart_api, tid)


def test_option_without_underlying_price_needs_the_entry_bar(chart_api, clock, up):
    """価格が無くても、エントリーの時刻を含む足が無ければ付けない"""
    now = mid_bar(clock)
    tid = option_position(chart_api, now, pending=True)
    entry = now - 3 * DAY
    up.gaps = {t for tf in bars.TIMEFRAME_MS if tf not in ("1w", "1M") for t in [entry - entry % bars.TIMEFRAME_MS[tf]]}
    res = press(chart_api, tid)
    assert res["barsRequest"]["tried"]["reason"] == "noBarAtTime"


@pytest.mark.parametrize("price,pending", [(50_000.0, False), (None, True)])
def test_option_exit_without_a_bar_is_still_made(chart_api, clock, up, price, pending):
    """満期など、決済の時刻が取引時間の外: 原資産の価格の有無によらず作る（先物は今のまま）"""
    now = mid_bar(clock)
    exit_t = now - 2 * DAY
    up.gaps = {exit_t - exit_t % (4 * HOUR)}
    tid = option_position(chart_api, now, price=price, pending=pending)
    assert press(chart_api, tid)["bars"]["timeframe"] == "4h"
    future, _ = make(chart_api, now, hold=DAY, name="日経225先物", inst=FUTURE)
    assert press(chart_api, future)["bars"]["timeframe"] != "4h"


# ── 日経平均VI の先物（#469・設計書 C143）──

VI = {**FUTURE, "underlying": "日経平均VI", "multiplier": 10_000}


@pytest.mark.parametrize("name,inst", [
    ("日経平均VI先物", VI), ("VI先物27年01月限", VI), ("VI先物", {**FUTURE, "underlying": ""}),
])  # fmt: skip
def test_vi_futures_use_the_nikkei_bars(chart_api, clock, up, name, inst):
    """E1〜E3: 価格を照らさない。応答の印は 1 件の取引だけで、保存も書き出しもしない"""
    tid, _ = make(chart_api, clock(), price=24.5, name=name, inst=inst)
    assert view(chart_api, tid)["chartProxy"] == "nikkeivi"  # 作る前から
    res = press(chart_api, tid)
    assert res["bars"]["timeframe"] == "4h" and res["chartProxy"] == "nikkeivi"
    assert chart_api.get(f"/api/trades/{tid}/bars", A).get_json()["symbol"] == "xyz:JP225"
    assert chart_api.put(f"/api/trades/{tid}/bars-frames?timeframe=5m", A).get_json()["timeframe"] == "5m"
    assert "chartProxy" not in listed(chart_api, tid)
    assert "chartProxy" not in chart_api.store.users[A]["trades"][tid]
    assert "chartProxy" not in chart_api.get("/api/export", A).get_json()["trades"][0]


@pytest.mark.parametrize("name,inst,price", [
    ("日経225先物", FUTURE, 50_000.0), ("VIX", {}, 18.0), ("日経平均VI", {}, 24.5),
])  # fmt: skip
def test_other_trades_have_no_proxy_mark(chart_api, clock, name, inst, price):
    tid, _ = make(chart_api, clock(), price=price, name=name, inst=inst)
    assert "chartProxy" not in view(chart_api, tid)


def test_vi_needs_the_entry_bar_only(chart_api, clock, up):
    now = mid_bar(clock)
    exit_t = now - 2 * DAY
    up.gaps = {exit_t - exit_t % (4 * HOUR)}
    tid, _ = make(chart_api, now, hold=DAY, price=24.5, name="日経平均VI先物", inst=VI)
    assert press(chart_api, tid)["bars"]["timeframe"] == "4h"


def test_vi_prices_are_never_filled_from_the_bars(chart_api, clock, up):
    """AC-8: 日経 225 の値をイン・決済・LC に入れない"""
    tid = make_pending(chart_api, clock(), "日経平均VI先物", inst=VI)
    before = chart_api.store.users[A]["trades"][tid]["record"]
    res = press(chart_api, tid)
    assert "bars" in res and res["record"] == before and "chartPrices" not in res
    chart_api.put(f"/api/trades/{tid}/bars-frames?timeframe=5m", A)
    after = chart_api.store.users[A]["trades"][tid]
    assert after["record"] == before and "chartPrices" not in after


@pytest.mark.parametrize("mark", [
    {"tried": {"reason": "noSymbol", "at": 2}},
    {"tried": {"reason": "noBars", "at": 2, "sources": ["Dukascopy"]}},
    {"failure": {"reason": "noSymbol", "at": 2}},  # 手元の道具が付けられなかった依頼
])  # fmt: skip
def test_old_vi_marks_are_made_once(chart_api, clock, up, mark):
    """E8・AC-9"""
    tid = make_pending(chart_api, clock(), "日経平均VI先物", inst=VI)
    chart_api.store.users[A]["trades"][tid]["barsRequest"] = {"requestedAt": 1, **mark}
    assert listed(chart_api, tid)["chartNow"] is True
    assert view(chart_api, tid)["chartNow"] is True and view(chart_api, tid)["chartAuto"] is True
    assert "bars" in auto(chart_api, tid).get_json()
    sent = len(up.requests)
    auto(chart_api, tid)
    assert len(up.requests) == sent and "chartAuto" not in view(chart_api, tid)


def listed(api, tid: str) -> dict:
    (item,) = [t for t in api.get("/api/trades?limit=20", A).get_json()["items"] if t["id"] == tid]
    return item


def old_mark(api, tid: str, reason: str, **over) -> None:
    """対象になる前に試した印を置く"""
    api.store.users[A]["trades"][tid]["barsRequest"] = {"requestedAt": 1, "tried": {"reason": reason, "at": 2, **over}}


@pytest.mark.parametrize("mark,again", [
    ({"reason": "noSymbol"}, True),
    ({"reason": "noBars", "sources": ["Dukascopy"]}, True),
    ({"reason": "noBars", "sources": ["Hyperliquid"]}, False),
    ({"reason": "priceMismatch"}, False),
    ({"reason": "upstream"}, False),
])  # fmt: skip
def test_old_marks_are_renewed(chart_api, clock, up, mark, again):
    """E10: 一覧の印・1 件の応答・自動（1 回だけ）"""
    tid = option_position(chart_api, clock(), pending=True)
    old_mark(chart_api, tid, **mark)
    assert listed(chart_api, tid).get("chartNow") is (True if again else None)
    assert view(chart_api, tid).get("chartAuto") is (True if again else None)
    assert view(chart_api, tid).get("chartNow") is (True if again else None)
    res = auto(chart_api, tid)
    assert res.status_code == 200
    assert ("bars" in res.get_json()) is again and bool(up.requests) is again


def test_old_mark_is_tried_only_once_automatically(chart_api, clock, up):
    up.price = 40_000.0
    tid = make_pending(chart_api, clock(), "日経225先物", inst=FUTURE)
    old_mark(chart_api, tid, "noSymbol")
    assert view(chart_api, tid)["chartAuto"] is True
    assert auto(chart_api, tid).get_json()["barsRequest"]["tried"]["reason"] == "priceMismatch"
    sent = len(up.requests)
    assert "chartAuto" not in view(chart_api, tid) and "chartNow" not in listed(chart_api, tid)
    auto(chart_api, tid)
    assert len(up.requests) == sent


def test_old_mark_of_a_cancelled_trade_is_not_retried(chart_api, clock, up):
    tid = option_position(chart_api, clock(), pending=True)
    old_mark(chart_api, tid, "noSymbol")
    chart_api.store.users[A]["trades"][tid]["chartAutoOff"] = True
    assert "chartAuto" not in view(chart_api, tid) and view(chart_api, tid)["chartNow"] is True
    auto(chart_api, tid)
    assert up.requests == []


def test_other_products_keep_the_old_mark(chart_api, clock, up):
    tid = option_position(chart_api, clock(), name="架空指数Xオプション", underlying="架空指数X", pending=True)
    old_mark(chart_api, tid, "noSymbol")
    assert "chartNow" not in listed(chart_api, tid) and "chartNow" not in view(chart_api, tid)


def test_price_mismatch(chart_api, clock, up):
    up.price = 40_000.0
    tid, _ = make(chart_api, clock())
    assert_tried(chart_api, tid, press(chart_api, tid), "priceMismatch")


@pytest.mark.parametrize("price,ok", [(50_270.0, True), (50_273.0, False)])
def test_price_tolerance_is_half_percent(chart_api, clock, price, ok):
    """高値 50,020 からの外れ: 250 / 50,270 = 0.497%・253 / 50,273 = 0.503%"""
    tid, _ = make(chart_api, clock(), price=price)
    assert ("bars" in press(chart_api, tid)) is ok


def test_currency_mismatch_sends_nothing(chart_api, clock, up):
    tid, _ = make(chart_api, clock(), inst={"priceCurrency": "USD"})
    assert_tried(chart_api, tid, press(chart_api, tid), "currencyMismatch")
    assert up.requests == []


def test_too_old_or_not_listed_yet(chart_api, clock, up):
    now = clock()
    up.first = now - 100 * DAY
    tid, _ = make(chart_api, now, ago=3 * 365 * DAY)
    assert_tried(chart_api, tid, press(chart_api, tid), "noBars")
    assert 1 <= len(up.requests) <= chart_make.MAX_FETCHES


def test_forming_exit_bar_sends_nothing(chart_api, clock, up):
    tid, _ = make(chart_api, clock(), ago=0)
    assert_tried(chart_api, tid, press(chart_api, tid), "forming")
    assert up.requests == []


def _http_error(code: int):
    return urllib.error.HTTPError(HYPERLIQUID_URL, code, "架空の文言", {}, io.BytesIO(b"null"))


@pytest.mark.parametrize("reply", [
    TimeoutError("架空"), urllib.error.URLError("架空"), _http_error(500), _http_error(429), _http_error(302),
    Res(b"null"), Res(b"{}"), Res(b"not json"), Res(b"[" * 100_000), Res(b"[]", 204),
    Res(b" " * (chart_source.MAX_RESPONSE_BYTES + 1)),
])  # fmt: skip
def test_upstream_failures(chart_api, clock, up, reply, capsys):
    up.reply = reply
    tid, _ = make(chart_api, clock())
    before = chart_api.get(f"/api/trades/{tid}", A).get_json()
    res = press(chart_api, tid)
    assert_tried(chart_api, tid, res, "unavailable")
    assert {k: res[k] for k in ("record", "snapshot")} == {k: before[k] for k in ("record", "snapshot")}
    assert len(up.requests) == 1  # 自動の再試行なし
    err = capsys.readouterr().err
    assert '"reason":"unavailable"' in err and "架空" not in err and tid not in err


def test_presses_in_a_minute(chart_api, clock, up):
    up.price = 40_000.0
    tid, _ = make(chart_api, clock())
    reasons = [press(chart_api, tid)["barsRequest"]["tried"]["reason"] for _ in range(25)]
    assert reasons == ["priceMismatch"] * 24 + ["busy"]
    assert len(up.requests) == 24


def test_sixty_trades_three_seconds_apart_never_hit_the_limit():
    """#439 の AC-5: 取り込みの後の自動は 3 秒ごと。60 件続けても歯止めに当たらず、手で押す分も残る"""
    now = [0.0]
    lim = chart_make.Limiter(lambda: now[0])
    for i in range(60):
        now[0] = i * 3.0
        assert lim.enter("a"), i
        lim.leave()
    for _ in range(4):
        assert lim.enter("a")
        lim.leave()
    assert not lim.enter("a")


def test_limiter_window_other_user_and_concurrency():
    now = [0.0]
    lim = chart_make.Limiter(lambda: now[0])
    for _ in range(chart_make.USER_LIMIT):
        assert lim.enter("a")
        lim.leave()
    assert not lim.enter("a")
    assert lim.enter("b") and lim.enter("c")
    assert not lim.enter("d")  # 同時に 2 本まで
    lim.leave()
    now[0] = chart_make.USER_WINDOW_SECONDS
    assert lim.enter("a")
    assert set(lim._used) == {"a"}  # 使い終わった利用者を残さない


# ── 印と手元の道具（AC-6）・途中で変わった（AC-7）──


def test_tried_mark_stays_target_of_the_tool(chart_api, clock, up):
    up.price = 40_000.0
    tid, _ = make(chart_api, clock())
    press(chart_api, tid)
    doc = chart_api.store.get_trade(A, tid)
    assert bars_request.kind_of(doc) == "open"
    found = targets(chart_api.store.list_trades(A))
    assert [t for t, _ in found.items] == [tid] and found.requested == 1


def test_chart_now_only_for_waiting_trades_that_can_be_made(chart_api, clock, up):
    """取り出し元を使う前に出した印: 1 件の取引に chartNow。要求は送らず保存もしない"""
    def waiting(name):
        tid, _ = make(chart_api, clock(), name=name)
        doc = chart_api.store.users[A]["trades"][tid]
        chart_api.store.users[A]["trades"][tid] = {**doc, "barsRequest": {"requestedAt": clock()}}
        return tid

    get = lambda tid: chart_api.get(f"/api/trades/{tid}", A).get_json()  # noqa: E731
    can, cannot = waiting("日本225"), waiting("NYダウ")
    assert get(can)["chartNow"] is True and "chartNow" not in get(cannot)
    assert up.requests == [] and "chartNow" not in chart_api.store.get_trade(A, can)
    up.reply = TimeoutError()
    assert "chartNow" not in press(chart_api, can) and "chartNow" not in get(can)  # 試した後は理由が出る
    plain, _ = make(chart_api, clock(), name="US500", inst={"priceCurrency": "USD"})
    assert "chartNow" not in get(plain)


def test_fixing_the_price_clears_the_reason(chart_api, clock, up):
    """価格が合わない → イン・決済を直して保存すると、理由が外れてその場で作れる（依頼は残る）。ほかの欄では外れない"""
    up.price = 40_000.0
    tid, _ = make(chart_api, clock())
    assert_tried(chart_api, tid, press(chart_api, tid), "priceMismatch")
    record = chart_api.get(f"/api/trades/{tid}", A).get_json()["record"]
    url = f"/api/trades/{tid}"
    other = chart_api.put(url, A, {**record, "brokenCondition": "架空の条件"}).get_json()
    assert other["barsRequest"]["tried"]["reason"] == "priceMismatch" and "chartNow" not in other
    fixed = {**record, "lc": 39_900, "entries": [{**record["entries"][0], "price": 40_000}],
             "exit": {**record["exit"], "price": 40_000}}  # fmt: skip
    res = chart_api.put(url, A, fixed)
    assert res.status_code == 200, res.get_json()
    assert set(res.get_json()["barsRequest"]) == {"requestedAt"} and res.get_json()["chartNow"] is True
    assert "bars" in press(chart_api, tid)


def test_retry_clears_reason(chart_api, clock, up):
    up.reply = TimeoutError()
    tid, _ = make(chart_api, clock())
    press(chart_api, tid)
    up.reply = None
    res = press(chart_api, tid)
    assert "bars" in res and "barsRequest" not in res


@pytest.mark.parametrize("price", [50_000.0, 40_000.0])
def test_cancel_while_fetching(chart_api, clock, up, price, capsys):
    up.price = price
    tid, _ = make(chart_api, clock())
    up.on_call = lambda: chart_api.delete(f"/api/trades/{tid}/bars-request", A)
    res = press(chart_api, tid)
    assert "bars" not in res and "barsRequest" not in res
    assert bars_count(chart_api, A) == 0
    out = capsys.readouterr()
    assert '"made"' not in out.out + out.err
    if price == 50_000.0:
        assert '"changed"' in out.out + out.err


def test_second_press_while_fetching_does_not_fetch(chart_api, clock, up):
    """再レビュー RN3: 作っている間の 2 本目は取らず、保存もしない（1 本目が付く）。応答だけ busy"""
    tid, _ = make(chart_api, clock())
    inner = []

    def again():
        up.on_call = None
        before = raw(chart_api, tid)
        inner.append(press(chart_api, tid))
        assert raw(chart_api, tid) == before

    up.on_call = again
    assert "bars" in press(chart_api, tid)
    assert inner[0]["barsRequest"]["tried"]["reason"] == "busy" and len(up.requests) == 1
    assert chart_api.put(f"/api/trades/{tid}/bars-request", A).status_code == 409  # hasBars


def test_cancel_and_press_again_while_fetching(chart_api, clock, up):
    """取り消して押し直した印は残り、1 本目の足は付かない。もう一度押せば作れる"""
    tid, _ = make(chart_api, clock())

    def again():
        up.on_call = None
        chart_api.delete(f"/api/trades/{tid}/bars-request", A)
        # 依頼の見分けは時刻（ミリ秒）。同じミリ秒の中で押し直すと 1 本目と区別が付かないので、時計を進める
        clock.advance(1)
        press(chart_api, tid)

    up.on_call = again
    res = press(chart_api, tid)
    assert "bars" not in res and set(res["barsRequest"]) == {"requestedAt"}
    assert "bars" in press(chart_api, tid)


def test_job_is_released_after_an_error(chart_api, clock, up, monkeypatch):
    tid, _ = make(chart_api, clock())
    with monkeypatch.context() as m, contextlib.suppress(ZeroDivisionError):
        m.setattr(chart_make, "collect", lambda *_a, **_k: 1 / 0)
        chart_api.put(f"/api/trades/{tid}/bars-request", A)
    assert "bars" in press(chart_api, tid)
    assert chart_api.put("/api/trades/nothing/bars-request", A).status_code == 404


def test_edit_while_fetching(chart_api, clock, up):
    tid, _ = make(chart_api, clock())

    def edit():
        doc = chart_api.store.users[A]["trades"][tid]
        rec = doc["record"]
        chart_api.store.users[A]["trades"][tid] = {**doc, "record": {**rec, "exit": {**rec["exit"], "price": 49_000.0}}}

    up.on_call = edit
    res = press(chart_api, tid)
    assert "bars" not in res and res["record"]["exit"]["price"] == 49_000.0
    assert set(res["barsRequest"]) == {"requestedAt"}


def test_delete_while_fetching_is_404(chart_api, clock, up):
    tid, _ = make(chart_api, clock())
    up.on_call = lambda: chart_api.delete(f"/api/trades/{tid}", A)
    assert chart_api.put(f"/api/trades/{tid}/bars-request", A).status_code == 404


# ── 取り出し元の順と設定 ──


class Fixed:
    available_bars = 4_990
    bundles = False

    def __init__(self, name, sym, rows=None):
        self.name, self.sym, self.rows, self.calls = name, sym, rows, 0

    def symbol_for(self, trade, instrument):
        return self.sym

    def session(self):
        return self

    def available_until(self, now):
        return now

    def fetch(self, coin, timeframe, start, end, deadline, need=None):
        self.calls += 1
        if self.rows is None:
            raise SourceUnavailable("unreachable")
        return parse_candles(json.dumps([candle(coin, timeframe, t) for t in
                                         range(start, end + 1, bars.TIMEFRAME_MS[timeframe])]).encode(),
                             coin, timeframe, start, end)  # fmt: skip


def test_sources_are_tried_in_order(chart_api, clock):
    from loss_note_api.chart_symbols import Symbol

    tid, _ = make(chart_api, clock())
    doc = {**chart_api.store.get_trade(A, tid)}
    doc[bars_request.KEY] = {"requestedAt": 1}
    chart_api.store.users[A]["trades"][tid] = doc
    none, down = Fixed("無い", None), Fixed("失敗", Symbol("X1", "JPY", "index"))
    ok, after = Fixed("二つ目", Symbol("X2", "JPY", "index"), []), Fixed("後", Symbol("X3", "JPY", "index"), [])
    got = chart_make.make_chart(chart_api.store, (none, down, ok, after), chart_make.Limiter(), A, tid, doc, clock)
    assert bars.KEY in got and chart_api.store.get_bars(A, tid)["source"] == "二つ目"
    assert (none.calls, down.calls, ok.calls, after.calls) == (0, 1, 1, 0)


@pytest.mark.parametrize("value,names", [
    (None, []), ("", []), ("off", []), ("hyperliquid", ["Hyperliquid"]),
    (" Hyperliquid , unknown,hyperliquid", ["Hyperliquid"]),
])  # fmt: skip
def test_sources_from_env(value, names):
    env = {} if value is None else {chart_source.SOURCES_VAR: value}
    assert [s.name for s in chart_source.sources_from_env(env)] == names


# ── 応答の検査 ──

T0 = jst(2027, 1, 25, 10, 0)


def _parse(*candles, tf="5m"):
    return parse_candles(json.dumps(list(candles)).encode(), "BTC", tf, T0, T0 + HOUR)


def test_parse_candles():
    assert _parse(candle("BTC", "5m", T0, 100.5, 0.25)) == [
        {"time": T0, "open": 100.5, "high": 100.75, "low": 100.25, "close": 100.5, "volume": 0.5}]  # fmt: skip
    assert _parse() == []


@pytest.mark.parametrize("over", [
    {"s": "ETH"}, {"i": "1h"}, {"t": T0 + 2 * HOUR}, {"t": T0 - DAY}, {"t": str(T0)}, {"t": True}, {"o": 100.5},
    {"o": "NaN"}, {"o": "1e5"}, {"o": "-1"}, {"o": "１００"}, {"h": "1"}, {"l": "60000"}, {"l": "0"}, {"v": None},
    {"o": "1" * 40},
])  # fmt: skip
def test_parse_candles_rejects(over):
    with pytest.raises(SourceUnavailable):
        _parse({**candle("BTC", "5m", T0), **over})


def test_parse_candles_rejects_order_and_count():
    c = candle("BTC", "5m", T0)
    with pytest.raises(SourceUnavailable):
        _parse(c, c)
    with pytest.raises(SourceUnavailable):
        _parse(*[candle("BTC", "5m", T0)] * (bars.MAX_BARS + 2))


def test_slow_drip_stops_at_deadline():
    now = [0.0]

    class Drip(Res):
        def read1(self, n=-1):
            now[0] += 4
            return b"["

    src = HyperliquidSource(open_fn=lambda req, timeout: Drip(b""), monotonic=lambda: now[0])
    with pytest.raises(SourceUnavailable) as e:
        src.fetch("BTC", "5m", T0, T0 + HOUR, 12.0)
    assert e.value.args == ("timeout",) and now[0] <= 16


def test_slow_headers_stop_at_deadline(monkeypatch):
    """本物の opener: ヘッダが少しずつ届いて 1 回の待ちが時間切れにならなくても、全体の締め切りで返る"""
    import socket
    import threading
    import time

    server = socket.create_server(("127.0.0.1", 0))
    stop = threading.Event()

    def drip():
        conn, _ = server.accept()
        with conn:
            conn.recv(4096)
            conn.sendall(b"HTTP/1.1 200 OK\r\n")
            for i in range(200):
                if stop.wait(0.05):
                    return
                conn.sendall(f"X-{i}: 1\r\n".encode())

    threading.Thread(target=drip, daemon=True).start()
    monkeypatch.setattr(chart_source, "HYPERLIQUID_URL", f"http://127.0.0.1:{server.getsockname()[1]}/info")
    started = time.monotonic()
    try:
        with pytest.raises(SourceUnavailable) as e:
            HyperliquidSource().fetch("BTC", "5m", T0, T0 + HOUR, started + 0.4)
        assert e.value.args == ("timeout",) and time.monotonic() - started < 2
    finally:
        stop.set()
        server.close()


def test_abandoned_receives_are_bounded():
    import threading

    gate = threading.Event()

    def hang(req, timeout):
        gate.wait(10)
        return Res(b"[]")

    src = HyperliquidSource(open_fn=hang, monotonic=lambda: 0.0)
    try:
        for want in ["timeout"] * chart_source.MAX_RUNNING + ["busy"]:
            with pytest.raises(SourceUnavailable) as e:
                src.fetch("BTC", "5m", T0, T0 + HOUR, 0.02)
            assert e.value.args == (want,)
    finally:
        gate.set()


def test_redirect_and_proxy_are_not_followed(monkeypatch):
    """本物の opener: 転送を追わない・環境のプロキシを使わない（127.0.0.1 の偽の相手だけ）"""
    import http.server
    import threading
    import urllib.request

    hits = []

    class H(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            hits.append(self.path)
            self.send_response(302)
            self.send_header("Location", "/other")
            self.end_headers()

        do_GET = do_POST

        def log_message(self, *a):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        monkeypatch.setenv("http_proxy", "http://127.0.0.1:1")
        req = urllib.request.Request(f"http://127.0.0.1:{server.server_port}/info", data=b"{}", method="POST")
        with pytest.raises(urllib.error.HTTPError) as e:
            chart_source._default_open(req, 2)
        assert e.value.code == 302 and hits == ["/info"]
    finally:
        server.shutdown()
        server.server_close()


# ── 自動で作る（#439・C130）──


def make_pending(api, now: int, name: str = "日本225", inst: dict | None = None, **over) -> str:
    iid = api.instrument(A, name, **{"priceCurrency": "JPY", "productForm": "spotCfd", **(inst or {})})["id"]
    body = pending_body(iid, now - 2 * DAY - HOUR, now - 2 * DAY, 50_000.0)
    res = api.post("/api/trades", A, {**body, **over})
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


def pending_body(iid: str, entry: int, exit_t: int, price: float) -> dict:
    body = t1(iid, lc=price - 100, entries=[{"price": price, "quantity": 1, "time": entry}],
              exit={"time": exit_t, "price": price, "reason": "lc"})  # fmt: skip
    return {**{k: v for k, v in body.items() if k not in PENDING_ANSWER_FIELDS}, "pendingReview": True,
            "exit": {"time": exit_t, "price": price}}  # fmt: skip


def auto(api, tid: str):
    return api.put(f"/api/trades/{tid}/bars-request?auto=true", A)


def view(api, tid: str) -> dict:
    return api.get(f"/api/trades/{tid}", A).get_json()


def raw(api, tid: str) -> dict:
    return api.store.users[A]["trades"][tid]


def test_auto_flag_only_for_untried_pending_trades(chart_api, clock, up):
    """AC-6: 自動の対象は R4 のすべてを満たす取引だけ。調べる読み取りは外へ要求せず保存もしない"""
    can = make_pending(chart_api, clock())
    answered, _ = make(chart_api, clock(), name="US500", inst={"priceCurrency": "USD"})
    no_symbol = make_pending(chart_api, clock(), name="NYダウ")
    assert view(chart_api, can)["chartAuto"] is True
    assert "chartAuto" not in view(chart_api, answered) and "chartAuto" not in view(chart_api, no_symbol)
    assert up.requests == [] and "chartAuto" not in raw(chart_api, can)
    listed = chart_api.get("/api/trades", A).get_json()["items"]
    assert not any("chartAuto" in t for t in listed)
    assert "bars" in auto(chart_api, can).get_json() and "chartAuto" not in view(chart_api, can)


def test_cancelled_pending_is_never_made_automatically(chart_api, clock, up):
    """例 6: 取り消した振り返り待ちは自動で作らない。押せば作れて、取り消した印は外れる"""
    up.price = 40_000.0
    tid = make_pending(chart_api, clock())
    assert auto(chart_api, tid).get_json()["barsRequest"]["tried"]["reason"] == "priceMismatch"
    assert chart_api.delete(f"/api/trades/{tid}/bars-request", A).status_code == 200
    got = view(chart_api, tid)
    assert not {"chartAuto", "chartAutoOff", "barsRequest"} & set(got)
    before, sent = raw(chart_api, tid), len(up.requests)
    assert "barsRequest" not in auto(chart_api, tid).get_json()
    assert raw(chart_api, tid) == before and len(up.requests) == sent
    up.price = 50_000.0
    assert "bars" in press(chart_api, tid) and "chartAutoOff" not in raw(chart_api, tid)


def test_auto_does_not_repeat_a_result_but_repeats_busy(chart_api, clock, up):
    up.price = 40_000.0
    tid = make_pending(chart_api, clock())
    auto(chart_api, tid)
    assert auto(chart_api, tid).get_json()["barsRequest"]["tried"]["reason"] == "priceMismatch"
    assert len(up.requests) == 1
    doc = raw(chart_api, tid)
    chart_api.store.users[A]["trades"][tid] = {
        **doc, "barsRequest": {"requestedAt": clock(), "tried": {"reason": "busy", "at": clock()}}}  # fmt: skip
    up.price = 50_000.0
    assert "bars" in auto(chart_api, tid).get_json()
    assert auto(chart_api, tid).status_code == 409  # hasBars


@pytest.mark.parametrize("query", ["auto=false", "auto=1", "auto=true&auto=true", "auto="])
def test_auto_value_is_checked(chart_api, clock, up, query):
    tid = make_pending(chart_api, clock())
    assert chart_api.put(f"/api/trades/{tid}/bars-request?{query}", A).status_code == 400
    assert "barsRequest" not in raw(chart_api, tid) and up.requests == []


def test_auto_without_sources_writes_nothing(api, clock):
    """例 9: 取り出し元の無い環境では印も付けない（手で押す依頼は今のまま）"""
    tid = make_pending(api, clock())
    before = api.store.get_trade(A, tid)
    res = auto(api, tid)
    assert res.status_code == 200 and not {"barsRequest", "chartAuto"} & set(res.get_json())
    assert api.store.get_trade(A, tid) == before
    assert "barsRequest" in press(api, tid)


def test_create_tells_that_charts_can_be_made(chart_api, api, clock):
    """取り込みの画面が続けて作るかを決める印: 取り出し元のある環境の作成の応答だけ。保存しない"""
    for a, want in ((chart_api, True), (api, None)):
        iid = a.instrument(A, "日本225", priceCurrency="JPY", productForm="spotCfd")["id"]
        body = pending_body(iid, clock() - 2 * DAY - HOUR, clock() - 2 * DAY, 50_000.0)
        res = a.post("/api/trades", A, body).get_json()
        assert res.get("chartSources") is want
        assert "chartSources" not in a.store.get_trade(A, res["id"]) and "chartSources" not in view(a, res["id"])


def test_unmade_mark_tells_whether_there_is_a_source(chart_api, api, clock):
    """#463: まだ試していない印のある取引は、取り出し元が無いのか、この銘柄が作れないのかを分ける"""
    now = mid_bar(clock)
    off, _ = make(api, now, name="架空の会社XYZ")
    press(api, off)
    assert not {"chartNow", "chartSources"} & set(view(api, off))
    # 取り出し元の無いときに付いた印が、取り出し元のある環境に残っている
    on, _ = make(chart_api, now, name="架空の会社XYZ")
    chart_api.store.users[A]["trades"][on][bars_request.KEY] = {"requestedAt": 1}
    got = view(chart_api, on)
    assert "tried" not in got["barsRequest"] and "chartNow" not in got and got["chartSources"] is True


def test_free_tries_match_the_screen(monkeypatch):
    """歯止めに数えない理由は、画面が次の取引まで間を空けない理由（fixture の freeTries）と同じ"""

    class Counting(chart_make.Limiter):
        entered = 0

        def enter(self, uid):
            type(self).entered += 1
            return super().enter(uid)

    class Source:
        name = "架空"

        def __init__(self, symbol):
            self.symbol = symbol

        def symbol_for(self, _doc, _instrument):
            return self.symbol

    monkeypatch.setattr(chart_make, "covers", lambda *_a: True)
    free = []
    for reason in bars_request.TRY_REASONS:
        monkeypatch.setattr(chart_make, "collect", lambda *_a, _r=reason, **_k: chart_make.NotMade(_r))
        lim = Counting(lambda: 0.0)
        Counting.entered = 0
        source = Source(None if reason == "noSymbol" else object())
        if reason == "busy":
            lim.enter = lambda _uid, _l=lim: Counting.enter(_l, "x") and False
        got = chart_make._collect_limited((source,), lim, A, {}, None, 0, 0.0, lambda: 0.0)
        assert got.reason == reason
        if Counting.entered == 0:
            free.append(reason)
    assert free == load_fixture("bars-request.json")["freeTries"]
