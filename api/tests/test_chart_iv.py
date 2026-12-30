"""日経 225 の IV の足（Issue #484・設計書 C148・ADR-0043）。

通信はしない: 表の代わり ``IvTable`` が、送られた本文のパラメータ（足の長さ・期間）を読み、架空の 1 分ごとの値を
``chart_iv.SQL`` と同じ決まりで束ねて返す。BigQuery そのものでの SQL の動きは、本番で読むときに確かめる。
表・プロジェクトの名前・値・時刻・取引はすべて架空。
"""

import json
import logging
import random
import re
import threading

import pytest
import test_chart_dukascopy as duka
from conftest import ApiClient
from helpers.bars import bars_body, series
from helpers.emulator import PROJECT
from helpers.memory_store import MemoryStore
from test_chart_make import (
    DAY,
    HOUR,
    MIN,
    VI,
    A,
    Upstream,
    auto,
    listed,
    make,
    make_pending,
    mid_bar,
    press,
    view,
)
from test_option_prices import Res, http_error

from loss_note_api import bar_frames, bars, bigquery, chart_iv, chart_source, logs, option_bigquery
from loss_note_api.app import create_app
from loss_note_api.bars_attach import slicing
from loss_note_api.chart_iv import IvQuery, IvSource
from loss_note_api.chart_source import HyperliquidSource, SourceOverBudget, SourceTooWide, SourceUnavailable
from loss_note_api.runtime import AUTH_EMULATOR, FIRESTORE_EMULATOR

TABLE = "demo-series.example_set.example_iv"
LOCATION = "asia-northeast1"
BILLED = 11 * bigquery.MIB
NAME = "日経平均VI先物"
utc = duka.utc


def bundle(points, q: IvQuery) -> list[list]:
    """SQL の決まりの写し: 1 分ごとの値 → [始まり, 始, 高, 安, 終]"""
    groups: dict[int, list[tuple[int, float]]] = {}
    for t, v in points:
        if q.start <= t < q.end and v is not None and chart_iv.MIN_VALUE <= v < chart_iv.MAX_VALUE:
            groups.setdefault(t // q.step * q.step, []).append((t, v))
    out = []
    for t in sorted(groups):
        g = sorted(groups[t])
        values = [v for _, v in g]
        out.append([t, g[0][1], max(values), min(values), g[-1][1]])
    return out


class IvTable:
    """メタデータ サーバーと表の代わり"""

    def __init__(self, value=lambda t: 20 + (t // MIN) % 50 / 10):
        self.value = value  # 1 分ごとの値（None = 値なし）
        self.first, self.last = 0, 1 << 60  # 表にある期間
        self.queries: list[dict] = []
        self.reply = None
        self.over: dict = {}

    def query(self, body: dict) -> IvQuery:
        p = {x["name"]: x["parameterValue"]["value"] for x in body["queryParameters"]}
        at = [duka.datetime.fromisoformat(p[k]).timestamp() for k in ("start_at", "end_at")]
        return IvQuery(int(p["step"]) * 1000, *(int(t * 1000) for t in at))

    def open(self, req, timeout):
        assert 0 < timeout <= 12
        if req.full_url.startswith("http://metadata.google.internal/"):
            return Res(b'{"access_token": "EXAMPLE.TOKEN"}')
        assert req.full_url == bigquery.QUERY_URL.format(project=PROJECT)
        body = json.loads(req.data)
        self.queries.append(body)
        if isinstance(self.reply, Exception):
            raise self.reply
        q = self.query(body)
        rows = []
        # 1 分ごとの値は 5 分おきに間引いて作る（束ね方は test_bundle_matches_aggregate が細かく見る）
        every = min(q.step, 5 * MIN)
        t = max(q.start, self.first)
        t += -t % every
        rows = bundle(((x, self.value(x)) for x in range(t, min(q.end, self.last), every)), q)
        out = {"jobComplete": True, "totalBytesBilled": str(BILLED),
               "rows": [{"f": [{"v": str(v)} for v in r]} for r in rows], **self.over}  # fmt: skip
        return Res(json.dumps(out).encode())


def source_of(table: IvTable, now: int, store=None, **kw) -> IvSource:
    return IvSource(TABLE, LOCATION, PROJECT, store or MemoryStore(), lambda: now, open_fn=table.open,
                    monotonic=lambda: 100.0, **kw)  # fmt: skip


@pytest.fixture
def iv():
    return IvTable()


@pytest.fixture
def up():
    return Upstream()


@pytest.fixture
def make_api(monkeypatch, clock, up, iv):
    """IV の表（環境変数）と、日経 225 の足の代わり"""
    monkeypatch.setenv(AUTH_EMULATOR, "127.0.0.1:9099")
    monkeypatch.setenv(FIRESTORE_EMULATOR, "127.0.0.1:8080")
    monkeypatch.setitem(chart_source.SOURCES, "hyperliquid", lambda _s: HyperliquidSource(open_fn=up.open))

    def build(**env) -> ApiClient:
        base = {AUTH_EMULATOR: "127.0.0.1:9099", FIRESTORE_EMULATOR: "127.0.0.1:8080",
                "GOOGLE_CLOUD_PROJECT": PROJECT, chart_source.SOURCES_VAR: "hyperliquid"}  # fmt: skip
        store = MemoryStore()
        return ApiClient(create_app({**base, **env}, store=store, clock=clock, option_open=iv.open), store, "memory")

    return build


SETTINGS = {chart_source.IV_TABLE_VAR: TABLE, chart_source.IV_LOCATION_VAR: LOCATION}


@pytest.fixture
def api(make_api):
    return make_api(**SETTINGS)


def vi(api, now: int, **kw) -> str:
    return make(api, now, **{"price": 24.5, "name": NAME, "inst": VI, **kw})[0]


def frame(api, tid: str, tf: str, method: str = "get") -> dict:
    path = "bars" if method == "get" else "bars-frames"
    res = getattr(api, method)(f"/api/trades/{tid}/{path}?timeframe={tf}", A)
    assert res.status_code == 200, res.get_json()
    return res.get_json()


def symbols_of(api, tid: str) -> set[str]:
    return {frame(api, tid, tf)["symbol"] for tf in bar_frames.TIMEFRAMES}


# ── 束ね方 ──


def test_hand_calculated_bundle(iv):
    """9:00〜9:04 と 9:05〜9:07（9:06 は値なし）→ 5 分足 2 本。次の 5 分は値が無いので足なし"""
    t = utc(2027, 1, 14, 0)
    values = [(t, 20.1), (t + MIN, 20.4), (t + 2 * MIN, 19.8), (t + 3 * MIN, 20.0), (t + 4 * MIN, 20.2),
              (t + 5 * MIN, 21.0), (t + 6 * MIN, None), (t + 7 * MIN, 20.6)]  # fmt: skip
    q = IvQuery(5 * MIN, t, t + 15 * MIN)
    raw = {"jobComplete": True, "totalBytesBilled": "10485760",
           "rows": [{"f": [{"v": str(v)} for v in r]} for r in bundle(values, q)]}  # fmt: skip
    rows, billed = chart_iv.parse_rows(raw, q)
    assert billed == 10_485_760
    assert rows == [{"time": t, "open": 20.1, "high": 20.4, "low": 19.8, "close": 20.2},
                    {"time": t + 5 * MIN, "open": 21.0, "high": 21.0, "low": 20.6, "close": 20.6}]  # fmt: skip


@pytest.mark.parametrize("seed", range(12))
def test_bundle_matches_aggregate(seed):
    """どの時間足でも、1 分ごとの値を 1 分足とみなして bar_frames.aggregate で組んだ足と同じ（区切り・4 つの値）"""
    rng = random.Random(seed)
    start = utc(2027, 3, 12) + rng.randrange(0, 2000) * MIN
    points = [(start + i * MIN, round(rng.uniform(12, 60), 4)) for i in range(6_000) if rng.random() > 0.3]
    minutes = [{"time": t, "open": v, "high": v, "low": v, "close": v} for t, v in points]
    for tf in bar_frames.TIMEFRAMES:
        step = bars.TIMEFRAME_MS[tf]
        q = IvQuery(step, start - start % step, start + 8 * DAY)
        want = [[b[k] for k in ("time", "open", "high", "low", "close")] for b in bar_frames.aggregate(minutes, tf)]
        assert bundle(points, q) == want


def test_query_text():
    """送る SQL: 値はすべてパラメータ・表と列の名前は設定から・始は時刻の順の最初、終は最後"""
    q = IvQuery(4 * HOUR, utc(2027, 1, 1), utc(2027, 1, 5))
    body = chart_iv.request_body(q, TABLE, LOCATION, ("ts", "iv_pct"))
    sql = body["query"]
    assert sql.count(f"`{TABLE}`") == 1 and "{" not in sql
    assert set(re.findall(r"`([^`]+)`", sql)) == {TABLE, "ts", "iv_pct"}
    first, high, low, last = [x.strip().rstrip(",") for x in sql.splitlines()[2:6]]
    assert first == "ARRAY_AGG(`iv_pct` ORDER BY `ts` LIMIT 1)[OFFSET(0)]"
    assert last == "ARRAY_AGG(`iv_pct` ORDER BY `ts` DESC LIMIT 1)[OFFSET(0)]"
    assert (high, low) == ("MAX(`iv_pct`)", "MIN(`iv_pct`)")
    params = {p["name"]: p["parameterValue"]["value"] for p in body["queryParameters"]}
    assert set(re.findall(r"@(\w+)", sql)) == set(params)
    assert params["step"] == "14400"
    assert (params["start_at"], params["end_at"]) == ("2027-01-01T00:00:00Z", "2027-01-05T00:00:00Z")
    assert body["maximumBytesBilled"] == str(bigquery.JOB_BYTES) and body["location"] == LOCATION
    assert body["useLegacySql"] is False


GOOD = [str(utc(2027, 1, 14)), "20", "22", "19", "21"]


def at(i: int, v) -> list:
    return [v if k == i else x for k, x in enumerate(GOOD)]


@pytest.mark.parametrize("rows", [
    [at(0, str(utc(2027, 1, 14) + 1))],  # 区切りでない
    [at(0, str(utc(2027, 1, 13)))], [at(0, str(utc(2027, 1, 15)))],  # 期間の外
    [GOOD, GOOD],
    [at(2, "20.5")], [at(3, "20.5")],  # 高値が終値の下・安値が始値の上
    [at(1, "NaN")], [at(2, "Infinity")], [at(3, "0")], [at(2, "1000")], [at(1, None)], [GOOD[:4]], [[*GOOD, "1"]],
    ["x"],
])  # fmt: skip
def test_wrong_rows_are_not_used(rows):
    q = IvQuery(HOUR, utc(2027, 1, 14), utc(2027, 1, 15))
    raw = {"jobComplete": True, "rows": [r if isinstance(r, str) else {"f": [{"v": v} for v in r]} for r in rows]}
    with pytest.raises(bigquery.QueryFailed, match="^shape$"):
        chart_iv.parse_rows(raw, q)


# ── 範囲 ──


@pytest.mark.parametrize("tf", bar_frames.TIMEFRAMES)
def test_enough_bars_before_a_monday_entry(tf):
    """週明けの朝のイン: 週末の値が無くても、前の足が 100 本以上ある（指標の線がインの所に出る）"""
    entry = utc(2027, 1, 18, 1)  # 月曜 10:00 JST

    def value(t):
        day = duka.datetime.fromtimestamp((t + 9 * HOUR) / 1000, duka.UTC)
        minute = day.hour * 60 + day.minute
        trading = 525 <= minute < 945 or minute >= 1020 or minute < 360
        weekday = day.weekday() < 5 if minute >= 525 else 1 <= day.weekday() <= 5
        return 20.0 if trading and weekday else None

    table = IvTable(value)
    source = source_of(table, entry + 5 * DAY)
    start, end = bar_frames.window(entry, entry + HOUR, tf)
    rows = source.fetch("N225-IV30", tf, start, end, 110.0, (entry, entry + HOUR))
    assert slicing.bars_before(rows, entry) >= 100
    assert slicing.containing(rows, entry, tf) is not None
    # 前からの余分は、切り出しが 450 本までにする
    cut = slicing.slice_for(rows, entry, entry + HOUR, tf)
    assert slicing.bars_before(cut, entry) == min(slicing.KEEP_BEFORE, slicing.bars_before(rows, entry))
    assert len(table.queries) == 1


def test_recent_values_are_not_ready(iv):
    now = utc(2027, 1, 14, 6)
    assert source_of(iv, now).available_until(now) == now - 3 * HOUR


@pytest.mark.parametrize("tf", ["1m", "1w", "1M"])
def test_other_timeframes_are_not_sent(iv, tf):
    with pytest.raises(SourceTooWide):
        source_of(iv, utc(2027, 1, 14)).fetch("N225-IV30", tf, 0, HOUR, 110.0)
    assert iv.queries == []


@pytest.mark.parametrize("last,exit_ago,late", [
    (6 * HOUR, 2 * HOUR, False),  # 値の終わりが決済より 4 時間以内
    (30 * HOUR, 10 * HOUR, True),  # 決済が最近なのに、表が前の日で止まっている
    (10 * DAY, 5 * DAY, False),  # 前から無い期間 = 待っても増えない
])  # fmt: skip
def test_stopped_table_is_a_temporary_failure(iv, last, exit_ago, late):
    now = utc(2027, 1, 14, 6)
    iv.last = now - last
    need = (now - 6 * DAY, now - exit_ago)
    source = source_of(iv, now)
    if late:
        with pytest.raises(SourceUnavailable, match="^late$"):
            source.fetch("N225-IV30", "1h", need[0], now, 110.0, need)
    else:
        assert source.fetch("N225-IV30", "1h", need[0] - 30 * DAY, now, 110.0, need)


# ── 失敗と費用（オプションの気配と同じ守り）──


@pytest.mark.parametrize("reply,over,reason,spent", [
    (TimeoutError(TABLE), {}, "unreachable", bigquery.JOB_BYTES),
    (http_error("accessDenied", 403), {}, "accessDenied", 0),
    (None, {"jobComplete": False}, "incomplete", bigquery.JOB_BYTES),
    (None, {"rows": [{"f": []}]}, "shape", bigquery.JOB_BYTES),
])  # fmt: skip
def test_failures(iv, caplog, reply, over, reason, spent):
    iv.reply, iv.over = reply, over
    store, now = MemoryStore(), utc(2027, 1, 14)
    with caplog.at_level(logging.INFO, logger=logs.logger.name), pytest.raises(SourceUnavailable) as e:
        source_of(iv, now, store).fetch("N225-IV30", "1h", now - 9 * DAY, now - DAY, 110.0)
    assert e.value.args == (reason,)
    assert len(iv.queries) == 1  # 再試行しない
    assert store.option_spend == {"2027-01-14": {"queries": 1, "bytes": spent}}
    (event,) = [json.loads(r.message) for r in caplog.records]
    assert set(event) == {"event", "ms", "reason"} and event["event"] == "chart_iv" and event["reason"] == reason


def test_daily_total_is_shared_with_the_option_prices(iv):
    store, now = MemoryStore(), utc(2027, 1, 14)
    store.option_spend["2027-01-14"] = {"queries": 9, "bytes": bigquery.DAILY_BYTES - bigquery.JOB_BYTES + 1}
    with pytest.raises(SourceOverBudget, match="^budget$"):
        source_of(iv, now, store).fetch("N225-IV30", "1h", now - 9 * DAY, now - DAY, 110.0)
    assert iv.queries == []


def test_slots_are_apart(iv, monkeypatch):
    full = threading.BoundedSemaphore(1)
    full.acquire()
    monkeypatch.setattr(option_bigquery, "_RUNNING", full)
    monkeypatch.setattr(chart_source, "_RUNNING", full)
    now = utc(2027, 1, 14)
    assert source_of(iv, now).fetch("N225-IV30", "1h", now - 9 * DAY, now - DAY, 110.0)
    monkeypatch.setattr(chart_iv, "_RUNNING", full)
    with pytest.raises(SourceUnavailable, match="^busy$"):
        source_of(iv, now).fetch("N225-IV30", "1h", now - 9 * DAY, now - DAY, 110.0)


# ── 設定 ──


@pytest.mark.parametrize("env,names", [
    ({}, ["Hyperliquid"]),
    (SETTINGS, ["BigQuery", "Hyperliquid"]),  # 一覧に書かなくても先頭
    ({**SETTINGS, chart_source.IV_COLUMNS_VAR: "ts, iv_pct"}, ["BigQuery", "Hyperliquid"]),
    ({**SETTINGS, chart_source.IV_COLUMNS_VAR: "ts"}, ["Hyperliquid"]),
    ({**SETTINGS, chart_source.IV_COLUMNS_VAR: "ts,v` FROM x"}, ["Hyperliquid"]),
    ({**SETTINGS, chart_source.IV_TABLE_VAR: "example_set.example_iv"}, ["Hyperliquid"]),
    ({chart_source.IV_TABLE_VAR: TABLE}, ["Hyperliquid"]),
    ({chart_source.IV_LOCATION_VAR: LOCATION}, ["Hyperliquid"]),
    ({**SETTINGS, chart_source.SOURCES_VAR: "hyperliquid,iv"}, ["BigQuery", "Hyperliquid"]),
    ({**SETTINGS, chart_source.SOURCES_VAR: ""}, ["BigQuery"]),
])  # fmt: skip
def test_settings(caplog, env, names):
    env = {chart_source.SOURCES_VAR: "hyperliquid", **env}
    with caplog.at_level(logging.INFO, logger=logs.logger.name):
        got = chart_source.sources_from_env(env, project=PROJECT, store=MemoryStore())
    assert [s.name for s in got] == names
    wrong = "BigQuery" not in names and len(env) > 1
    assert ("chart_source_unconfigured" in caplog.text) is wrong
    assert "example" not in caplog.text and "chart_source_unknown" not in caplog.text


# ── ［チャートを作る］ ──


def test_vi_futures_use_the_iv(api, clock, up, iv, caplog):
    tid = vi(api, clock())
    assert view(api, tid)["chartProxy"] == "nikkeivi"  # まだ足が無い
    with caplog.at_level(logging.INFO, logger=logs.logger.name):
        res = press(api, tid)
    assert res["bars"]["timeframe"] == "4h" and res["chartProxy"] == "nikkeiviIv"
    got = frame(api, tid, "4h")
    assert (got["symbol"], got["source"]) == ("N225-IV30", "BigQuery")
    assert all(set(b) == {"time", "open", "high", "low", "close"} for b in got["bars"])
    entry = res["record"]["entries"][0]["time"]
    assert slicing.bars_before(got["bars"], entry) == slicing.KEEP_BEFORE
    assert len(iv.queries) == 1 and up.requests == []
    assert "chartProxy" not in listed(api, tid) and "chartProxy" not in api.store.users[A]["trades"][tid]
    # 表の名前・値・時刻をログに出さない。処理時間（"ms":24.5 など）は値と同じ数字になりうるので外して見る
    text = re.sub(r'"(?:\w+_)?ms":[\d.]+', "", caplog.text)
    for word in ("demo-series", "example_iv", "EXAMPLE.TOKEN", tid, "24.5"):
        assert word not in text


@pytest.mark.parametrize("name,inst,price", [
    ("日経225先物", {"productForm": "future"}, 50_000.0), ("日本225", {}, 50_000.0),
])  # fmt: skip
def test_other_trades_never_use_the_iv(api, clock, up, iv, name, inst, price):
    tid, _ = make(api, clock(), price=price, name=name, inst=inst)
    res = press(api, tid)
    assert "bars" in res and "chartProxy" not in res
    for tf in bar_frames.TIMEFRAMES:
        frame(api, tid, tf, "put")
    assert symbols_of(api, tid) == {"xyz:JP225"} and iv.queries == []


def test_without_the_settings_the_nikkei_bars_are_used(make_api, clock, up, iv):
    api = make_api()
    tid = vi(api, clock())
    assert press(api, tid)["chartProxy"] == "nikkeivi" and symbols_of(api, tid) == {"xyz:JP225"} and iv.queries == []


@pytest.mark.parametrize("failure,reason", [
    (OSError(TABLE), "unavailable"), (http_error("accessDenied", 403), "unavailable"), ("budget", "budget"),
    ("stopped", "unavailable"),
])  # fmt: skip
def test_temporary_failure_does_not_fall_back(api, clock, up, iv, failure, reason):
    """一時の失敗: 日経 225 の足で決めない。押し直すと IV で作れる"""
    now = mid_bar(clock)
    tid = vi(api, now)
    day = duka.datetime.fromtimestamp(now / 1000, duka.UTC).strftime("%Y-%m-%d")
    if failure == "budget":
        api.store.option_spend[day] = {"queries": 1, "bytes": bigquery.DAILY_BYTES}
    elif failure == "stopped":
        iv.last = now - 4 * DAY
    else:
        iv.reply = failure
    res = press(api, tid)
    assert "bars" not in res and up.requests == []
    assert res["barsRequest"]["tried"]["reason"] == reason
    api.store.option_spend.clear()
    iv.reply, iv.last = None, 1 << 60
    assert press(api, tid)["chartProxy"] == "nikkeiviIv"


def test_just_closed_trade_waits_for_the_values(api, clock, up, iv):
    tid = vi(api, mid_bar(clock), ago=30 * MIN)
    res = press(api, tid)
    assert res["barsRequest"]["tried"]["reason"] == "forming" and up.requests == [] and iv.queries == []


def test_period_without_values_uses_the_nikkei(api, clock, up, iv):
    """表の始まりより前の取引: 日経 225 の足。その後の時間足も日経 225 だけ"""
    now = clock()
    iv.first = now - 10 * DAY
    tid = vi(api, now, ago=60 * DAY)
    assert press(api, tid)["chartProxy"] == "nikkeivi"
    sent = len(iv.queries)
    iv.first = 0
    for tf in bar_frames.TIMEFRAMES:
        frame(api, tid, tf, "put")
    # 手前 3 日の範囲の外の短い足は、日経 225 の側に無ければ無いまま
    assert symbols_of(api, tid) == {"xyz:JP225"} and len(iv.queries) == sent


def test_frames_of_an_iv_chart_are_all_iv(api, clock, up, iv):
    tid = vi(api, clock(), ago=20 * DAY)
    press(api, tid)
    for tf in bar_frames.TIMEFRAMES:
        got = frame(api, tid, tf, "put")
        assert got["timeframe"] == tf and got["symbol"] == "N225-IV30"
    assert up.requests == [] and len(iv.queries) == len(bar_frames.TIMEFRAMES)
    # 前からの足は、イン・決済の記録を変えない
    assert view(api, tid)["chartProxy"] == "nikkeiviIv" and "chartPrices" not in view(api, tid)


def test_old_nikkei_chart_stays_the_nikkei(make_api, clock, up, iv):
    """設定する前に日経 225 の足が付いた取引"""
    old = make_api()
    tid = vi(old, clock())
    press(old, tid)
    api = make_api(**SETTINGS)
    api.store.users = old.store.users
    assert view(api, tid)["chartProxy"] == "nikkeivi"
    for tf in bar_frames.TIMEFRAMES:
        frame(api, tid, tf, "put")
    assert symbols_of(api, tid) == {"xyz:JP225"} and iv.queries == []


def test_iv_chart_without_the_settings_adds_nothing(make_api, api, clock, up, iv):
    """設定を外した後: 付いた IV の足はそのまま見え、日経 225 の時間足を足さない"""
    tid = vi(api, clock())
    press(api, tid)
    off = make_api()
    off.store.users = api.store.users
    got = frame(off, tid, "15m", "put")
    assert got["symbol"] == "N225-IV30" and got["timeframe"] == "4h" and up.requests == []
    assert got["frames"]["15m"] == {"state": "none", "reason": "noSymbol"}
    assert view(off, tid)["chartProxy"] == "nikkeiviIv"


def test_own_vi_bars_are_not_mixed(api, clock, up, iv):
    tid = vi(api, clock())
    entry = view(api, tid)["record"]["entries"][0]["time"]
    rows = series(entry - entry % (5 * MIN) - 100 * 5 * MIN, "5m", 130)
    assert api.put(f"/api/trades/{tid}/bars", A, bars_body(rows)).status_code == 200
    assert "chartProxy" not in view(api, tid)
    assert frame(api, tid, "4h", "put")["frames"]["4h"]["reason"] == "noSymbol"
    assert iv.queries == [] and up.requests == []


def test_automatic_making(api, clock, up, iv):
    """取り込みの後の自動（振り返り待ち）。記録には何も入れない"""
    tid = make_pending(api, clock(), NAME, inst=VI)
    before = api.store.users[A]["trades"][tid]["record"]
    assert view(api, tid)["chartAuto"] is True
    res = auto(api, tid).get_json()
    assert res["chartProxy"] == "nikkeiviIv" and res["record"] == before and "chartPrices" not in res


@pytest.mark.parametrize("name,inst,price", [
    ("日経225先物", {"productForm": "future"}, 50_000.0), ("日本225", {}, 50_000.0),
])  # fmt: skip
def test_renamed_trade_is_not_mixed(make_api, clock, up, iv, name, inst, price):
    """IV の足が付いた後に、銘柄（と価格）を日経 225 に直した取引: 日経 225 の時間足を足さない"""
    api = make_api(**SETTINGS)
    tid = vi(api, clock(), ago=20 * DAY)
    press(api, tid)
    other = make(api, clock(), ago=20 * DAY, name=name, inst=inst, price=price)[0]
    trades = api.store.users[A]["trades"]
    trades[tid] = {**trades[tid], **{k: trades[other][k] for k in ("record", "snapshot")}}
    assert "chartProxy" not in view(api, tid)
    for tf in bar_frames.TIMEFRAMES:
        frame(api, tid, tf, "put")
    assert symbols_of(api, tid) == {"N225-IV30"} and up.requests == []
    assert frame(api, tid, "1h")["frames"]["1h"]["reason"] == "noSymbol"
    # 同じ銘柄のふつうの取引には、今までどおり足せる
    press(api, other)
    assert "15m" in frame(api, other, "15m", "put")["timeframe"]
