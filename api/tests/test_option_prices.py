"""オプションの 1 時間ごとの気配の入口（Issue #445・設計書 C138・ADR-0041。AC-8・AC-9）。

通信はしない: メタデータ サーバーと BigQuery の応答は架空の値で作り、urllib の ``open`` の代わりを差し込む。
表・プロジェクトの名前・値・取引はすべて架空。
"""

import copy
import http.client
import io
import json
import logging
import threading
import time
import urllib.error
import urllib.parse
from datetime import UTC, date, datetime

import pytest
from conftest import ApiClient
from helpers.emulator import PROJECT
from helpers.memory_store import MemoryStore
from helpers.records import load_fixture, put_default_account, t1

from loss_note_api import bigquery, chart_source, logs
from loss_note_api import option_bigquery as bq
from loss_note_api import option_prices as op
from loss_note_api.app import create_app
from loss_note_api.runtime import AUTH_EMULATOR, FIRESTORE_EMULATOR

A, B = "optionPricesUserA", "optionPricesUserB"
TABLE = "demo-quotes.example_set.example_table"
LOCATION = "asia-northeast1"
ITEM = load_fixture("option-legs.json")["items"][0]
HOUR = op.HOUR_MS
T0 = 1_799_020_800_000  # P1 の建てた時刻（UTC の時ちょうど）
T1 = 1_799_209_920_000  # P1 の決済
SPENT = 11 * bigquery.MIB
SEC = 1000


def row(strike, kind, start, mid, at=None, n=1):
    """表の 1 行（始まり・行使価格・種類・気配を見た時刻・買い気配・売り気配・行の数）。mid は仲値か (買い, 売り)。
    strike が None = ほかの行使価格のまとめ"""
    sides = mid if isinstance(mid, tuple) else (mid, mid)
    return [start, strike, kind, start + HOUR - SEC if at is None else at, *sides, n]


class Res(io.BytesIO):
    status = 200


class Upstream:
    """メタデータ サーバーと BigQuery の代わり"""

    def __init__(self):
        self.tokens, self.queries, self.timeouts = [], [], []
        self.rows = [
            row(None, None, T0, 9.0, T0 + HOUR - 1, 80), row(36_000, 2, T0, 125.0), row(37_000, 2, T0, 310.0),
            row(37_000, 2, T0 + HOUR, None), row(None, None, T0 + 2 * HOUR, None, n=70),
        ]
        self.over: dict = {}
        self.reply = None
        self.token_reply = None
        self.gate: threading.Event | None = None

    def open(self, req, timeout):
        self.timeouts.append(timeout)
        if req.full_url.startswith("http://metadata.google.internal/"):
            self.tokens.append(req)
            if self.token_reply is not None:
                raise self.token_reply
            return Res(json.dumps({"access_token": "EXAMPLE.TOKEN", "expires_in": 60, "token_type": "Bearer"}).encode())
        self.queries.append(req)
        if self.gate:
            self.gate.wait(5)
        if isinstance(self.reply, Exception):
            raise self.reply
        if self.reply is not None:
            return Res(self.reply)
        rows = [{"f": [{"v": None if v is None else str(v)} for v in r]} for r in self.rows]
        body = {"jobComplete": True, "rows": rows, "totalBytesBilled": str(SPENT), **self.over}
        return Res(json.dumps(body).encode())

    @property
    def bodies(self) -> list[dict]:
        return [json.loads(r.data) for r in self.queries]


@pytest.fixture
def up():
    return Upstream()


@pytest.fixture
def make_api(monkeypatch, clock, up):
    monkeypatch.setenv(AUTH_EMULATOR, "127.0.0.1:9099")
    monkeypatch.setenv(FIRESTORE_EMULATOR, "127.0.0.1:8080")

    def make(**env) -> ApiClient:
        base = {AUTH_EMULATOR: "127.0.0.1:9099", FIRESTORE_EMULATOR: "127.0.0.1:8080", "GOOGLE_CLOUD_PROJECT": PROJECT}
        store = MemoryStore()
        return ApiClient(create_app({**base, **env}, store=store, clock=clock, option_open=up.open), store, "memory")

    return make


@pytest.fixture
def api(make_api):
    return make_api(**{bq.TABLE_VAR: TABLE, bq.LOCATION_VAR: LOCATION})


def reader_of(table, location, project, store, clock, **kw) -> op.OptionPrices:
    mono = {k: kw[k] for k in ("monotonic",) if k in kw}
    return op.OptionPrices(bq.BigQueryQuotes(table, location, project, store, clock, **kw), clock, **mono)


def created(res) -> str:
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


def add(api, uid=A, *, inst: dict | None = None, legs=None, record: dict | None = None) -> str:
    put_default_account(api, uid, ITEM["settings"])
    body = {**ITEM["instrument"], "name": "日経225オプション", "underlying": "日経225", **(inst or {})}
    iid = created(api.post("/api/instruments", uid, body))
    rec = {**copy.deepcopy(ITEM["record"]), "instrumentId": iid, **(record or {})}
    if legs is not None:
        rec["legs"] = legs(rec["legs"])
    return created(api.post("/api/trades", uid, rec))


def prices(api, tid, uid=A):
    return api.get(f"/api/trades/{tid}/option-prices", uid)


def params(body: dict) -> dict:
    return {p["name"]: p["parameterValue"].get("value") or [v["value"] for v in p["parameterValue"]["arrayValues"]]
            for p in body["queryParameters"]}  # fmt: skip


def spent(api) -> list[dict]:
    return list(api.store.option_spend.values())


# ── 読めた ──


def test_reads_each_leg(api, up):
    tid = add(api)
    assert api.get(f"/api/trades/{tid}", A).get_json()["optionPrices"] is True
    res = prices(api, tid)
    assert res.status_code == 200 and res.headers["Cache-Control"] == "no-store"
    assert res.get_json() == {"legs": [
        {"id": "l1", "points": [{"time": T0 + HOUR - SEC, "mid": 310.0}, {"time": T0 + 2 * HOUR - SEC, "mid": None}]},
        {"id": "l2", "points": [{"time": T0 + HOUR - SEC, "mid": 125.0}]},
        {"id": "l3", "points": []},
    ], "times": [T0 + HOUR - 1, T0 + 2 * HOUR - SEC, T0 + 3 * HOUR - SEC]}  # fmt: skip
    # 課金された量だけを数える
    assert spent(api) == [{"queries": 1, "bytes": SPENT}]


def test_request_is_bounded_and_parameterized(api, up):
    prices(api, add(api))
    (token,), (req,), (body,) = up.tokens, up.queries, up.bodies
    assert token.headers == {"Metadata-flavor": "Google"}
    assert urllib.parse.parse_qs(urllib.parse.urlsplit(token.full_url).query) == {"scopes": [bigquery.SCOPE]}
    assert req.get_method() == "POST" and req.headers["Authorization"] == "Bearer EXAMPLE.TOKEN"
    assert req.full_url == bigquery.QUERY_URL.format(project=PROJECT)
    assert body["maximumBytesBilled"] == str(64 * 1024 * 1024)
    assert (body["useLegacySql"], body["location"], body["parameterMode"]) == (False, LOCATION, "NAMED")
    # 2027 年 1 月の第 2 金曜 = 8 日 → 最終取引日は 1〜7 日の中
    assert params(body) == {
        "first_day": "2027-01-01", "last_day": "2027-01-07", "strikes": ["36000", "37000", "40000"],
        "kinds": ["1", "2"], "start_at": iso(T0), "end_at": iso(T1 + -T1 % HOUR)}  # fmt: skip
    assert all(0 < t <= op.DEADLINE_SECONDS for t in up.timeouts)
    # 取引の値・利用者は送らない
    sent = req.data.decode()
    assert A not in sent and "38500" not in sent


def iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def test_sql_always_limits_the_partition():
    sql = " ".join(bq.SQL.split())
    assert "WHERE last_trading_day >= @first_day AND last_trading_day <= @last_day AND" in sql
    assert "*" not in sql.replace("COUNT(*)", "") and "CURRENT_" not in sql and " OR " not in sql
    # 表は 1 回だけ読む（量が増えない）。約定だけの行は気配を見た時間に数えない
    assert sql.count("{table}") == sql.count("SELECT") == 1 and "AND snapshots > 0" in sql


@pytest.mark.parametrize("month", [f"{y}-{m:02d}" for y in (2024, 2026, 2027) for m in range(1, 13)])
def test_window_stays_in_one_month(month):
    leg = {"contractMonth": month, "strike": 30_000, "optionType": "C", "entry": {"time": 0},
           "exit": {"time": HOUR * 9, "kind": "closed"}}  # fmt: skip
    trade = {"record": {"legs": [leg]}, "snapshot": {"instrument": {"multiplier": 1000}}}
    (q,) = op.queries_of(trade)
    sq = op.sq_day(month)
    assert sq.weekday() == 4 and 8 <= sq.day <= 14 and f"{sq:%Y-%m}" == month
    assert (sq - q.last_day).days == 1 and (sq - q.first_day).days == 7
    assert f"{q.first_day:%Y-%m}" == f"{q.last_day:%Y-%m}" == month


def test_same_request_is_kept_in_memory(api, up):
    tid = add(api)
    first = prices(api, tid).get_json()
    assert prices(api, tid).get_json() == first
    assert len(up.queries) == 1


def test_two_months_are_two_queries(api, up):
    def legs(ls):
        return [ls[0], {**ls[2], "contractMonth": "2027-02"}]

    up.rows = []
    assert prices(api, add(api, legs=legs)).status_code == 200
    got = [params(b) for b in up.bodies]
    assert [(g["first_day"], g["strikes"], g["kinds"]) for g in got] == [
        ("2027-01-01", ["37000"], ["2"]), ("2027-02-05", ["40000"], ["1"])]  # fmt: skip
    assert spent(api) == [{"queries": 2, "bytes": 2 * SPENT}]


def test_expired_leg_reads_until_the_final_settlement(api, up):
    end = int(datetime(2027, 1, 8, 15, tzinfo=UTC).timestamp() * 1000) - 1  # SQ の日の日本時間の終わり
    leg = {**ITEM["record"]["legs"][0], "exit": {"price": 0, "time": end, "kind": "expired"}}
    body = {"legs": lambda _ls: [leg],
            "record": {"exit": {"time": end, "price": 38_000, "orderType": "expiry", "reason": "other",
                                "gapSlip": "unanswered"}}}  # fmt: skip
    up.rows = []
    assert prices(api, add(api, **body)).status_code == 200
    assert params(up.bodies[0])["end_at"] == "2027-01-08T00:00:00Z"


# ── 表に無い・対象でない（問い合わせを送らない）──


@pytest.mark.parametrize("over", [
    {"legs": lambda ls: [{**ls[0], "contractMonth": "2027-01-15"}]},  # 週次
    {"legs": lambda ls: [{**ls[0], "strike": 37_000.5}]},
    {"inst": {"multiplier": 100}},  # ミニ
    {"legs": lambda ls: [{**ls[0], "contractMonth": m, "id": f"l{i}"} for i, m in
                         enumerate(("2027-01", "2027-02", "2027-03"), 1)]},
    {"legs": lambda ls: [{**ls[0], "entry": {"price": 300}}]},  # 時刻なし
])  # fmt: skip
def test_nothing_to_read_sends_nothing(api, up, over):
    res = prices(api, add(api, **over))
    assert res.status_code == 200 and all(x["points"] == [] for x in res.get_json()["legs"])
    assert (up.tokens, up.queries, spent(api)) == ([], [], [])


@pytest.mark.parametrize("over", [
    {"inst": {"name": "TOPIXオプション", "underlying": "TOPIX"}},
    {"inst": {"priceCurrency": "USD"},
     "record": {"planFxRate": 150, "exit": {**ITEM["record"]["exit"], "fxRate": 150}}},
    {"inst": {"name": "架空指数XYZオプション", "underlying": "XYZ"}},
])  # fmt: skip
def test_other_trades_are_not_the_target(api, make_api, up, over):
    """#463: 対象外は、取り出し元の有無によらず同じ印"""
    other = make_api()
    assert other.get(f"/api/trades/{add(other, **over)}", A).get_json()["optionPrices"] == "notTarget"
    tid = add(api, **over)
    assert api.get(f"/api/trades/{tid}", A).get_json()["optionPrices"] == "notTarget"
    res = prices(api, tid)
    assert (res.status_code, res.get_json()) == (400, {"error": "notOption"})
    assert up.queries == []


def test_other_user_and_unknown_trade(api, up):
    tid = add(api)
    assert prices(api, tid, B).status_code == 404
    assert prices(api, "none").status_code == 404
    assert api.get(f"/api/trades/{tid}/option-prices").status_code == 401
    assert up.queries == []


@pytest.mark.parametrize("env", [
    {}, {bq.TABLE_VAR: TABLE}, {bq.LOCATION_VAR: LOCATION},
    {bq.TABLE_VAR: TABLE + "` WHERE TRUE --", bq.LOCATION_VAR: LOCATION},
    {bq.TABLE_VAR: "example_set.example_table", bq.LOCATION_VAR: LOCATION},
    {bq.TABLE_VAR: TABLE, bq.LOCATION_VAR: "x y"},
    {bq.TABLE_VAR: TABLE, bq.LOCATION_VAR: LOCATION, op.SOURCE_VAR: "example"},
])  # fmt: skip
def test_without_the_setting_nothing_is_sent(make_api, up, env):
    """AC-8（#463 で、黙って消えずに「取り出し元が無い」の印を返す）"""
    api = make_api(**env)
    tid = add(api)
    res = api.get(f"/api/trades/{tid}", A).get_json()
    assert res["optionPrices"] == "noSource"
    assert prices(api, tid).status_code == 404
    assert (up.tokens, up.queries) == ([], [])


@pytest.mark.parametrize("name", ["bigquery", " BigQuery "])
def test_the_source_can_be_named(make_api, up, name):
    api = make_api(**{bq.TABLE_VAR: TABLE, bq.LOCATION_VAR: LOCATION, op.SOURCE_VAR: name})
    assert prices(api, add(api)).status_code == 200 and len(up.queries) == 1


def test_unknown_source_is_logged_at_startup(make_api, caplog):
    """知らない名前は起動のログで分かる（値は出さない）。ほかの機能は止めない"""
    with caplog.at_level(logging.INFO, logger=logs.logger.name):
        api = make_api(**{bq.TABLE_VAR: TABLE, bq.LOCATION_VAR: LOCATION, op.SOURCE_VAR: "examplesource"})
    (event,) = [json.loads(r.message) for r in caplog.records if "option_prices" in r.message]
    assert event == {"event": "option_prices_unknown", "var": op.SOURCE_VAR}
    assert "examplesource" not in caplog.text and api.get("/api/trades", A).status_code == 200


def test_trades_without_legs_have_no_mark(make_api):
    api = make_api()
    put_default_account(api, A, ITEM["settings"])
    iid = api.instrument(A, "日本225", priceCurrency="JPY", productForm="spotCfd")["id"]
    res = api.get(f"/api/trades/{created(api.post('/api/trades', A, t1(iid)))}", A).get_json()
    assert "optionPrices" not in res


# ── 費用と失敗（AC-9）──


def test_daily_limit_stops_before_sending(api, up, clock):
    tid = add(api)
    day = datetime.fromtimestamp(clock() / 1000, UTC).strftime("%Y-%m-%d")
    api.store.option_spend[day] = {"queries": 9, "bytes": bigquery.DAILY_BYTES - bigquery.JOB_BYTES + 1}
    res = prices(api, tid)
    assert (res.status_code, res.get_json()) == (429, {"error": "budget"})
    assert (up.tokens, up.queries) == ([], []) and spent(api)[0]["queries"] == 9
    # ちょうど収まるときは送る
    api.store.option_spend[day]["bytes"] -= 1
    assert prices(api, tid).status_code == 200


def http_error(reason: str, code=400):
    body = json.dumps({"error": {"errors": [{"reason": reason, "message": TABLE}]}}).encode()
    return urllib.error.HTTPError("https://example.com", code, TABLE, {}, io.BytesIO(body))


@pytest.mark.parametrize(("bid", "ask", "mid"), [
    (290, 310, 300), (260, 370, 315),
    (195, 2000, None),  # 買い手の気配のまわりに、形だけの売り気配しか無い
    (150, 250, 200), (149, 250, None),  # 境目: 幅 = 仲値の 5 割
    (1, 26, 13.5), (1, 27, None),  # 安いオプションは幅 25 円まで
    (0, 5, None), (None, 5, None), (5, None, None), (6, 5, None),
])  # fmt: skip
def test_mid_of(bid, ask, mid):
    assert op.mid_of(bid, ask) == mid


def test_wide_quotes_are_not_a_price(api, up):
    """幅の開きすぎた時間は「気配を見ていたが値段は分からない」= mid が null。時間の一覧には残る"""
    tid = add(api)
    up.rows = [row(36_000, 2, T0, 125.0), row(37_000, 2, T0, (195, 2000)), row(37_000, 2, T0 + HOUR, (300, 320))]
    body = prices(api, tid).get_json()
    assert [p["mid"] for p in body["legs"][0]["points"]] == [None, 310.0]
    assert body["times"] == [T0 + HOUR - SEC, T0 + 2 * HOUR - SEC]


@pytest.mark.parametrize(("reply", "over", "reason"), [
    (http_error("somethingElse", 500), {}, "status"),
    (TimeoutError(TABLE), {}, "unreachable"),
    (b"<html>", {}, "shape"),
    (b"1" * (bigquery.MAX_RESPONSE_BYTES + 1), {}, "tooLarge"),
    (None, {"jobComplete": False}, "incomplete"),
    (None, {"pageToken": "x"}, "partial"),
    (None, {"rows": [{"f": [{"v": "1"}]}]}, "shape"),
    (None, {"rows": [{"f": [{"v": v} for v in (str(T0 + 1), "37000", "2", str(T0 + 2), "1", "1", "1")]}]}, "shape"),
    (None, {"rows": [{"f": [{"v": v} for v in (str(T0), "37000", "2", str(T0 + 1), "NaN", "NaN", "1")]}]}, "shape"),
    (None, {"rows": [{"f": [{"v": v} for v in (str(T0), "99999", "2", str(T0 + 1), "1", "1", "1")]}]}, "shape"),
    (None, {"rows": [{"f": [{"v": v} for v in (str(T0), "37000", "2", str(T0 + 1), "1", "1", "1")]}] * 2}, "shape"),
    (None, {"rows": [{"f": [{"v": v} for v in (str(T0), "37000", "2", str(T0 + 1), "1", "1", "2")]}]}, "shape"),
    (None, {"rows": [{"f": [{"v": v} for v in (str(T0), "37000", "2", str(T0 + HOUR), "1", "1", "1")]}]}, "shape"),
    (None, {"rows": [{"f": [{"v": v} for v in (str(T0), "37000", "2", None, "1", "1", "1")]}]}, "shape"),
    (http.client.IncompleteRead(TABLE.encode()), {}, "unreachable"),
    (http.client.BadStatusLine(TABLE), {}, "unreachable"),
])  # fmt: skip
def test_failures_are_unavailable_and_keep_the_reservation(api, up, caplog, reply, over, reason):
    tid = add(api)
    up.reply, up.over = reply, over
    with caplog.at_level(logging.INFO, logger=logs.logger.name):
        res = prices(api, tid)
    assert (res.status_code, res.get_json()) == (503, {"error": "unavailable"})
    assert len(up.queries) == 1  # 再試行しない
    assert spent(api) == [{"queries": 1, "bytes": bigquery.JOB_BYTES}]
    (event,) = [json.loads(r.message) for r in caplog.records if '"option_prices"' in r.message]
    assert set(event) == {"event", "ms", "reason"} and event["reason"] == reason


@pytest.mark.parametrize("reason", ["bytesBilledLimitExceeded", "accessDenied", "notFound"])
def test_free_failures_give_the_reservation_back(api, up, reason):
    """課金されないと決まっている失敗は計上を残さない（権限を付ける前に何度も開いても、その日の分が無くならない）"""
    tid = add(api)
    up.reply = http_error(reason, 403)
    assert prices(api, tid).status_code == 503
    assert len(up.queries) == 1 and spent(api)[0]["bytes"] == 0


def test_failures_before_sending_give_the_reservation_back(api, up, monkeypatch):
    tid = add(api)
    up.token_reply = TimeoutError()
    assert prices(api, tid).status_code == 503
    up.token_reply = None
    # 気配の枠が埋まっている
    slots = threading.BoundedSemaphore(1)
    slots.acquire()
    monkeypatch.setattr(bq, "_RUNNING", slots)
    assert prices(api, tid).status_code == 503
    assert up.queries == [] and spent(api)[0]["bytes"] == 0


def test_slots_are_apart_from_the_chart_sources(api, up, monkeypatch):
    full = threading.BoundedSemaphore(1)
    full.acquire()
    monkeypatch.setattr(chart_source, "_RUNNING", full)
    assert prices(api, add(api)).status_code == 200
    assert bq._RUNNING is not full and bq.MAX_RUNNING == 2


def test_unexpected_error_is_logged_with_a_reason(api, up, caplog, monkeypatch):
    tid = add(api)

    def broken(*_a):
        raise RuntimeError(TABLE)

    monkeypatch.setattr(bq, "parse_rows", broken)
    with caplog.at_level(logging.INFO, logger=logs.logger.name):
        assert prices(api, tid).status_code == 503
    assert '"reason":"unexpected"' in caplog.text and TABLE not in caplog.text
    assert spent(api)[0]["bytes"] == bigquery.JOB_BYTES


def test_one_month_that_was_read_is_kept_when_the_other_fails(api, up):
    tid = add(api, legs=lambda ls: [ls[0], {**ls[2], "contractMonth": "2027-02"}])
    up.rows = []
    real, up_open = up.open, []

    def second_fails(req, timeout):
        if req.full_url.startswith("https://bigquery."):
            up_open.append(req)
            if len(up_open) == 2:
                raise TimeoutError
        return real(req, timeout)

    up.open = second_fails
    reader = reader_of(TABLE, LOCATION, PROJECT, api.store, lambda: T1, open_fn=lambda *a: up.open(*a))
    trade = api.store.get_trade(A, tid)
    with pytest.raises(op.PricesUnavailable):
        reader.read(trade)
    assert spent(api)[0]["bytes"] == SPENT + bigquery.JOB_BYTES
    reader.read(trade)
    # 読めた 1 月は読み直さない
    assert [params(json.loads(r.data))["first_day"] for r in up_open] == ["2027-01-01", "2027-02-05", "2027-02-05"]


def test_same_request_at_the_same_time_is_sent_once(api, up):
    trade = api.store.get_trade(A, add(api))
    reader = reader_of(TABLE, LOCATION, PROJECT, api.store, lambda: T1, open_fn=up.open)
    up.gate = threading.Event()
    got: list = []

    def run():
        try:
            got.append(reader.read(trade))
        except op.PricesUnavailable as e:
            got.append(e.args[0])

    def together():
        got.clear()
        threads = [threading.Thread(target=run) for _ in range(3)]
        for t in threads:
            t.start()
        while not up.queries:
            time.sleep(0.01)
        time.sleep(0.1)
        up.gate.set()
        for t in threads:
            t.join(5)

    up.reply = TimeoutError()
    together()
    assert len(up.queries) == 1 and sorted(got) == ["joined", "joined", "unreachable"]
    up.reply, up.gate = None, threading.Event()
    up.queries.clear()
    together()
    assert len(up.queries) == 1 and len(got) == 3 and got[0] == got[1] == got[2] != "joined"


@pytest.mark.parametrize(("days", "again"), [(1, True), (3, False)])
def test_recent_holdings_are_kept_shorter(api, up, days, again):
    """表の最近の行は入れ直される"""
    trade = api.store.get_trade(A, add(api))
    now = [0.0]
    reader = reader_of(TABLE, LOCATION, PROJECT, api.store, lambda: T1 + days * 86_400_000,
                             open_fn=up.open, monotonic=lambda: now[0])  # fmt: skip
    reader.read(trade)
    now[0] = op.FRESH_SECONDS + 1
    reader.read(trade)
    assert len(up.queries) == (2 if again else 1)


def test_logs_have_no_names(api, up, caplog):
    tid = add(api)
    with caplog.at_level(logging.INFO, logger=logs.logger.name):
        prices(api, tid)
        up.reply = http_error("notFound", 404)
        assert prices(api, add(api, B, legs=lambda ls: ls[:1]), B).status_code == 503
    assert '"reason":"notFound"' in caplog.text
    text = caplog.text
    assert '"rows":5' in text and f'"bytes":{SPENT}' in text
    for word in ("demo-quotes", "example_set", "example_table", "37000", "2027-01", "TOKEN", tid):
        assert word not in text


def test_counting_failure_does_not_send(api, up):
    tid = add(api)
    api.store.fail_limits = True
    assert prices(api, tid).status_code == 503 and up.queries == []


def test_settling_failure_still_answers(api, up):
    tid = add(api)
    api.store.fail_settle = True
    assert prices(api, tid).status_code == 200
    assert spent(api) == [{"queries": 1, "bytes": bigquery.JOB_BYTES}]


def test_slow_metadata_is_cut_off(clock):
    now = [0.0]

    def slow(req, timeout):
        now[0] += op.DEADLINE_SECONDS
        return Res(b'{"access_token":"x"}')

    store = MemoryStore()
    reader = reader_of(TABLE, LOCATION, PROJECT, store, clock, open_fn=slow, monotonic=lambda: now[0])
    q = op.MonthQuery(date(2027, 1, 1), date(2027, 1, 7), (1,), (1,), 0, HOUR)
    with pytest.raises(op.PricesUnavailable, match="timeout"):
        reader._fetch([q])


# ── 計上（2 つの保存先）──


def test_daily_total_in_both_stores(store_kind, request):
    api = request.getfixturevalue("both")
    day = "2027-01-05"
    assert api.store.reserve_option_prices(day, 1, 60, 100)
    assert not api.store.reserve_option_prices(day, 1, 41, 100)
    api.store.settle_option_prices(day, -20)
    assert api.store.reserve_option_prices(day, 1, 60, 100)
    assert not api.store.reserve_option_prices(day, 1, 1, 100)
    assert api.store.reserve_option_prices("2027-01-06", 1, 100, 100)


@pytest.fixture
def both(store_kind, monkeypatch):
    class Box:
        pass

    box = Box()
    if store_kind == "memory":
        box.store = MemoryStore()
    else:
        from helpers.emulator import clear_firestore, require_emulator

        from loss_note_api.store import FirestoreStore

        _, host = require_emulator()
        clear_firestore(host)
        monkeypatch.setenv(FIRESTORE_EMULATOR, host)
        box.store = FirestoreStore(PROJECT)
    return box




# ── 取引と一緒に保存する（#508・C162）──


@pytest.fixture
def later(monkeypatch, clock, up):
    """settled = 保有の終わりから日がたった（店は共有できる。時計は認証と同じなので、しきい値のほうを替える）"""
    monkeypatch.setenv(AUTH_EMULATOR, "127.0.0.1:9099")
    monkeypatch.setenv(FIRESTORE_EMULATOR, "127.0.0.1:8080")

    def make(settled=True, store=None, **env) -> ApiClient:
        up.rows.insert(3, row(40_000, 1, T0, 60.0)) if len(up.rows) == 5 else None  # どの足にも値がある
        monkeypatch.setattr(op, "SETTLED_MS", -(10**13) if settled else 2 * 86_400_000)
        base = {AUTH_EMULATOR: "127.0.0.1:9099", FIRESTORE_EMULATOR: "127.0.0.1:8080", "GOOGLE_CLOUD_PROJECT": PROJECT}
        store = store or MemoryStore()
        return ApiClient(create_app({**base, **env}, store=store, clock=clock, option_open=up.open), store, "memory")

    return make


SETTING = {bq.TABLE_VAR: TABLE, bq.LOCATION_VAR: LOCATION}


def saved_of(api):
    return api.store.users.get(A, {}).get("optionPrices", {})


def test_saved_prices_outlive_the_source(later, up):
    api = later(**SETTING)
    tid = add(api)
    first = prices(api, tid).get_json()
    assert list(saved_of(api)) == [tid] and len(up.queries) == 1
    # 別のインスタンス・取り出し元の設定が無い環境でも、同じ応答を問い合わせなしで返す
    for env in (SETTING, {}):
        again = later(store=api.store, **env)
        assert prices(again, tid).get_json() == first
        assert again.get(f"/api/trades/{tid}", A).get_json()["optionPrices"] is True
        assert prices(again, tid, B).status_code == 404
    assert len(up.queries) == 1
    assert api.delete(f"/api/trades/{tid}", A).status_code in (200, 204)
    assert saved_of(api) == {}


def test_recent_or_empty_prices_are_not_saved(later, up):
    api = later(settled=False, **SETTING)
    assert prices(api, add(api)).status_code == 200
    assert saved_of(api) == {}
    up.rows = up.rows[:2]  # 1 本の足にしか値が無い
    api = later(**SETTING)
    assert prices(api, add(api)).status_code == 200
    assert saved_of(api) == {}


def test_changed_legs_are_read_again(later, up):
    api = later(**SETTING)
    tid = add(api)
    prices(api, tid)
    doc = api.store.users[A]["trades"][tid]
    doc["record"]["legs"][2]["exit"]["time"] += 2 * HOUR
    prices(api, tid)
    assert len(up.queries) == 2
    key = saved_of(api)[tid]["key"]
    prices(api, tid)
    assert len(up.queries) == 2 and saved_of(api)[tid]["key"] == key


def test_saved_only_while_the_record_is_the_same_in_both_stores(store_kind, request):
    store = request.getfixturevalue("both").store
    store.put_saved_prices(A, "t1", {"x": 1}, {"other": True})  # 取引が無い
    assert store.get_saved_prices(A, "t1") is None
