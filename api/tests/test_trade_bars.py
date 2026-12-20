"""取引に足のデータ（OHLCV）を付けて保存し読み出す入口（Issue #365・設計書 4.9・C110・ADR-0034）。

``PUT`` / ``GET /api/trades/{id}/bars``。例の表 B1〜B21・AC-1〜AC-8・KEEP-1〜KEEP-6 に対応する。API の節は保存先 2 つ
（記憶 / エミュレーターの Firestore）で同じテストを回す。値・時刻・記号はすべて架空（時刻は日本時間で書く）。
"""

import copy
import json
import random

import pytest
from helpers.bars import SOURCE, SYMBOL, bars_body, bars_count, jst, series, stored_bars
from helpers.charts import chart_png, post_with_charts
from helpers.records import load_fixture, put_default_account, same_typed, t1

from loss_note_api import bars, schema, trade_version

A = "barsUserA"
B = "barsUserB"
NOT_FOUND = {"error": "not_found"}
M5 = 5 * 60_000
PENDING_FIXTURE = load_fixture("pending-review.json")

# T1 = 架空指数X・L・エントリー 2026-05-11 10:00・イン 100.0・決済 10:45
T1_ENTRY = jst(2026, 5, 11, 10, 0)
T1_EXIT = jst(2026, 5, 11, 10, 45)


def t1_body(iid: str, **over) -> dict:
    base = {"entries": [{"price": 100.0, "quantity": 10000, "time": T1_ENTRY}],
            "exit": {"time": T1_EXIT, "price": 99.5, "reason": "lc"}}
    return t1(iid, **{**base, **over})


def b1() -> dict:
    """B1: 5m・09:00〜11:30 の 31 本"""
    return bars_body(series(jst(2026, 5, 11, 9, 0), "5m", 31, seed=1, ints=True))


def b17() -> dict:
    """B17: 15m・08:00〜12:00 の 17 本"""
    return bars_body(series(jst(2026, 5, 11, 8, 0), "15m", 17, seed=17), "15m")


def b2() -> dict:
    """B2: 5m・5,000 本（2026-04-25 09:00 から。価格は有効数字 8 桁・出来高は 10 桁）"""
    rng = random.Random(2)
    rows = []
    start = jst(2026, 4, 25, 9, 0)
    for i in range(5000):
        o = round(rng.uniform(10000, 99999), 3)
        c = round(rng.uniform(10000, 99999), 3)
        rows.append({"time": start + i * M5, "open": o, "high": round(max(o, c) + 1.25, 3),
                     "low": round(min(o, c) - 1.25, 3), "close": c,
                     "volume": rng.randint(1_000_000_000, 9_999_999_999)})  # fmt: skip
    return bars_body(rows)


@pytest.fixture
def iid(api):
    return api.instrument(A, "架空指数X")["id"]


@pytest.fixture
def tid(api, iid):
    res = api.post("/api/trades", A, t1_body(iid))
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


def put(api, tid: str, body, uid: str = A):
    return api.put(f"/api/trades/{tid}/bars", uid, body)


def get_bars(api, tid: str, uid: str = A):
    return api.get(f"/api/trades/{tid}/bars", uid)


def trade(api, tid: str, uid: str = A) -> dict:
    res = api.get(f"/api/trades/{tid}", uid)
    assert res.status_code == 200, res.get_json()
    return res.get_json()


def assert_bars(api, tid: str, body: dict) -> None:
    """読み出しが送った足と同じ値・型・並び。時間足・記号・出どころも同じ"""
    res = get_bars(api, tid)
    assert res.status_code == 200, res.get_json()
    got = res.get_json()
    expected = {k: body[k] for k in ("timeframe", "symbol", "source", "bars") if k in body}
    assert same_typed(got, expected)


def issues_of(res) -> list[dict]:
    assert res.status_code == 400, res.get_json()
    body = res.get_json()
    assert body["error"] == "invalid"
    return body["issues"]


# ══ 純関数 ══════════════════════════════════════


def test_timeframe_ms_matches_schema():
    assert tuple(bars.TIMEFRAME_MS) == schema.TIMEFRAMES
    assert bars.TIMEFRAME_MS["5m"] == 300_000
    assert bars.TIMEFRAME_MS["1h"] == 3_600_000
    assert bars.TIMEFRAME_MS["1w"] == 7 * 86_400_000
    assert bars.TIMEFRAME_MS["1M"] == 2_678_400_000  # 31 日


def test_first_entry_time():
    assert bars.first_entry_time({"entries": [{"time": 20}, {"time": 10}]}) == 10
    assert bars.first_entry_time({"entries": [{"price": 1}, {"time": 30}]}) == 30
    assert bars.first_entry_time({"entries": [{"price": 1}]}) is None
    assert bars.first_entry_time({}) is None


def test_validate_bars_accepts_b1_and_keeps_types():
    body = b1()
    before = copy.deepcopy(body)
    value, issues = schema.validate_bars(body)
    assert issues == []
    assert same_typed(value, body)
    assert body == before  # 入力を変えない
    # 出どころは任意（無ければ鍵なし）・空も受ける
    value, issues = schema.validate_bars(bars_body(body["bars"], source=None))
    assert issues == [] and "source" not in value
    value, issues = schema.validate_bars(bars_body(body["bars"], source=""))
    assert issues == [] and value["source"] == ""


def _one(rows_over: dict | None = None, **over) -> dict:
    rows = series(jst(2026, 5, 11, 9, 0), "5m", 3, seed=5)
    if rows_over:
        rows[1] = {**rows[1], **rows_over}
    return {**bars_body(rows), **over}


@pytest.mark.parametrize("case,body,expected", [
    ("B3", None, [{"field": "bars", "kind": "count"}]),
    ("B4", "dup", [{"field": "bars[1].time", "kind": "order"}]),
    ("B5", _one({"open": 99.2, "high": 99.0, "low": 98.8, "close": 99.5}), [{"field": "bars[1].high", "kind": "ohlc"}]),
    ("B6", _one({"open": 100.5, "high": 100.9, "low": 100.6, "close": 100.7}),
     [{"field": "bars[1].low", "kind": "ohlc"}]),
    ("B7", _one(timeframe="2h"), [{"field": "timeframe", "kind": "enum"}]),
    ("B8", _one({"volume": -1}), [{"field": "bars[1].volume", "kind": "range"}]),
    ("B11-empty", {**bars_body([])}, [{"field": "bars", "kind": "count"}]),
    ("B11-symbol-empty", _one(symbol=""), [{"field": "symbol", "kind": "length"}]),
    ("B11-symbol-65", _one(symbol="X" * 65), [{"field": "symbol", "kind": "length"}]),
])  # fmt: skip
def test_validate_bars_rejects_examples(case, body, expected):
    if case == "B3":
        body = b2()
        body["bars"].append({**body["bars"][-1], "time": body["bars"][-1]["time"] + M5})
    elif case == "B4":
        body = _one()
        body["bars"][1]["time"] = body["bars"][0]["time"]
    value, issues = schema.validate_bars(body)
    assert value is None
    assert issues == expected, case


@pytest.mark.parametrize("over,expected", [
    ({"symbol": 1}, [{"field": "symbol", "kind": "type"}]),
    ({"symbol": "A\u202eB"}, [{"field": "symbol", "kind": "control"}]),
    ({"source": "S" * 65}, [{"field": "source", "kind": "length"}]),
    ({"source": "a\nb"}, [{"field": "source", "kind": "control"}]),
    ({"extra": 1}, [{"field": "", "kind": "unknownField"}]),
    ({"bars": "x"}, [{"field": "bars", "kind": "type"}]),
])  # fmt: skip
def test_validate_bars_top_level(over, expected):
    value, issues = schema.validate_bars({**_one(), **over})
    assert value is None and issues == expected


def test_validate_bars_missing_and_not_object():
    _, issues = schema.validate_bars([])
    assert issues == [{"field": "", "kind": "type"}]
    _, issues = schema.validate_bars({})
    assert issues == [{"field": "timeframe", "kind": "required"}, {"field": "symbol", "kind": "required"},
                      {"field": "bars", "kind": "required"}]  # fmt: skip


@pytest.mark.parametrize("bar,expected", [
    ({"time": 1.5}, [{"field": "bars[1].time", "kind": "type"}]),
    ({"time": True}, [{"field": "bars[1].time", "kind": "type"}]),
    ({"time": -1}, [{"field": "bars[1].time", "kind": "range"}]),
    ({"open": "1"}, [{"field": "bars[1].open", "kind": "type"}]),
    ({"close": True}, [{"field": "bars[1].close", "kind": "type"}]),
    ({"high": 10**400}, [{"field": "bars[1].high", "kind": "range"}]),
    ({"volume": "1"}, [{"field": "bars[1].volume", "kind": "type"}]),
    ({"foo": 1}, [{"field": "bars[1]", "kind": "unknownField"}]),
])  # fmt: skip
def test_validate_bars_bar_fields(bar, expected):
    value, issues = schema.validate_bars(_one(bar))
    assert value is None
    assert issues[0] == expected[0]


def test_validate_bars_required_bar_fields_and_not_object():
    body = _one()
    del body["bars"][1]["low"]
    body["bars"][2] = 3
    _, issues = schema.validate_bars(body)
    assert issues == [{"field": "bars[1].low", "kind": "required"}, {"field": "bars[2]", "kind": "type"}]


def test_validate_bars_no_record_limit_and_negative_prices():
    """価格・出来高に記録の上限（1e12）を掛けない・正負を見ない（B10）"""
    rows = [
        {"time": 0, "open": -5.0, "high": -4.0, "low": -6.0, "close": -4.5},
        {"time": 1, "open": 2e15, "high": 3e15, "low": 1e15, "close": 2e15, "volume": 10**15},
        {"time": 2, "open": -0.0, "high": 0, "low": -0.0, "close": 0.0, "volume": 0},
    ]
    value, issues = schema.validate_bars(bars_body(rows))
    assert issues == []
    assert same_typed(value["bars"], rows)


def test_validate_bars_issues_are_capped():
    rows = series(0, "1m", 200, seed=3)
    for r in rows:
        r["volume"] = -1
    _, issues = schema.validate_bars(bars_body(rows, "1m"))
    assert len(issues) == schema.MAX_ISSUES


def test_validate_bars_property_round_trip():
    """性質: 種つき乱数の 200 件（int / float / 負 / 出来高あり・なし）で、検査を通った値を保存の形にして読み出すと
    送った足と同じ値・型・並び（丸めない）。検査は入力を変えない"""
    rng = random.Random(365)
    for _ in range(200):
        n = rng.randint(1, 60)
        t = rng.randint(0, 4_000_000_000_000)
        rows = []
        for _ in range(n):
            t += rng.randint(1, 10**7)
            base = rng.choice([rng.uniform(-1e6, 1e6), rng.randint(-10**9, 10**9), rng.uniform(-1, 1) * 1e-300])
            o = base + rng.choice([0, 1, 0.5, rng.random()])
            c = base - rng.choice([0, 2, 0.25, rng.random()])
            bar = {"time": t, "open": o, "high": max(o, c) + rng.choice([0, 1, 0.125]),
                   "low": min(o, c) - rng.choice([0, 3, 0.75]), "close": c}  # fmt: skip
            if rng.random() < 0.5:
                bar["volume"] = rng.choice([rng.randint(0, 10**18), rng.uniform(0, 1e20), 0])
            rows.append(bar)
        if t > schema.MAX_TIME_MS:
            continue
        body = bars_body(rows, rng.choice(schema.TIMEFRAMES))
        before = copy.deepcopy(body)
        value, issues = schema.validate_bars(body)
        assert issues == [], issues
        assert body == before
        doc = bars.stored_doc(value, 1)
        assert isinstance(doc["rows"], str)
        assert same_typed(bars.bars_response(doc)["bars"], rows)


def test_range_issues_examples_and_edges():
    rec = {"entries": [{"time": T1_ENTRY}]}

    def value(start, n, tf="5m"):
        return {"timeframe": tf, "bars": series(start, tf, n, seed=9)}

    ok = []
    out = [{"field": "bars", "kind": "outOfTrade"}]
    assert bars.range_issues(rec, value(jst(2026, 5, 11, 9, 0), 31)) == ok  # B1
    assert bars.range_issues(rec, value(jst(2026, 5, 11, 10, 5), 18)) == out  # B12
    assert bars.range_issues(rec, value(jst(2026, 5, 11, 8, 0), 24)) == out  # B13: 08:00〜09:55
    assert bars.range_issues(rec, value(jst(2026, 5, 11, 8, 0), 25)) == ok  # B14: 08:00〜10:00
    # 境目: 最初の足の開始 = エントリーは通す / 最後の足の開始 + 長さ = エントリーは断る
    assert bars.range_issues(rec, value(T1_ENTRY, 1)) == ok
    assert bars.range_issues(rec, value(T1_ENTRY - M5, 1)) == out
    assert bars.range_issues(rec, value(T1_ENTRY - M5 + 1, 1)) == ok
    # B15: エントリー 2 つ（10:00・10:20）は最初のエントリーで見る
    rec2 = {"entries": [{"time": jst(2026, 5, 11, 10, 20)}, {"time": T1_ENTRY}]}
    assert bars.range_issues(rec2, value(jst(2026, 5, 11, 10, 5), 18)) == out
    # 1M = 31 日・1w = 7 日
    assert bars.range_issues(rec, value(T1_ENTRY - 31 * 86_400_000 + 1, 1, "1M")) == ok
    assert bars.range_issues(rec, value(T1_ENTRY - 31 * 86_400_000, 1, "1M")) == out
    assert bars.range_issues(rec, value(T1_ENTRY - 7 * 86_400_000 + 1, 1, "1w")) == ok
    # エントリーの時刻の無い取引（D7）
    assert bars.range_issues({"entries": [{"price": 1}]}, value(0, 1)) == [{"field": "bars", "kind": "noEntryTime"}]


def test_summary_of():
    v = {"timeframe": "5m", "symbol": SYMBOL, "bars": series(jst(2026, 5, 11, 9, 0), "5m", 31)}
    assert bars.summary_of(v) == {"timeframe": "5m", "count": 31, "firstTime": jst(2026, 5, 11, 9, 0),
                                  "lastTime": jst(2026, 5, 11, 11, 30)}  # fmt: skip


def test_stored_doc_shape_and_limits():
    v, _ = schema.validate_bars(b1())
    doc = bars.stored_doc(v, 123)
    assert doc["schemaVersion"] == 1 and doc["count"] == 31 and doc["updatedAt"] == 123
    assert doc["timeframe"] == "5m" and doc["symbol"] == SYMBOL and doc["source"] == SOURCE
    assert json.loads(doc["rows"])[0] == [v["bars"][0][k] for k in ("time", "open", "high", "low", "close", "volume")]
    v2, _ = schema.validate_bars(bars_body(v["bars"], source=None))
    assert "source" not in bars.stored_doc(v2, 1) and "source" not in bars.bars_response(bars.stored_doc(v2, 1))
    # 保存の形の上限（1,000,000 B）を超えたら TooLarge
    big = {"timeframe": "1m", "symbol": "X", "bars": [
        {"time": i, "open": -1.2345678901234567e-300, "high": -1.2345678901234567e-300,
         "low": -1.2345678901234567e-300, "close": -1.2345678901234567e-300, "volume": 1.2345678901234567e-300}
        for i in range(bars.MAX_BARS)]}  # fmt: skip
    assert len(bars.stored_doc(big, 1)["rows"].encode()) <= bars.MAX_STORED_BYTES
    with pytest.raises(bars.TooLarge):
        bars.stored_doc({**big, "bars": big["bars"] * 2}, 1)


def test_bars_response_unknown_version():
    v, _ = schema.validate_bars(b1())
    doc = {**bars.stored_doc(v, 1), "schemaVersion": 2}
    with pytest.raises(bars.UnknownBarsVersion):
        bars.bars_response(doc)


# ══ API ═════════════════════════════════════════


# AC-1: B1・B9・B10・B14・B16・B18
def test_b1_save_and_read(api, tid):
    body = b1()
    res = put(api, tid, body)
    assert res.status_code == 200, res.get_json()
    assert res.get_json()["bars"]["count"] == 31
    assert_bars(api, tid, body)


def test_b9_no_volume(api, tid):
    body = bars_body(series(jst(2026, 5, 11, 9, 0), "5m", 31, seed=9, volume=False))
    assert put(api, tid, body).status_code == 200
    assert_bars(api, tid, body)
    assert all("volume" not in b for b in get_bars(api, tid).get_json()["bars"])


def test_b10_negative_prices(api, tid):
    rows = series(jst(2026, 5, 11, 9, 0), "5m", 31, seed=10)
    rows[3] = {"time": rows[3]["time"], "open": -5.0, "high": -4.0, "low": -6.0, "close": -4.5}
    body = bars_body(rows)
    assert put(api, tid, body).status_code == 200
    assert_bars(api, tid, body)


def test_b14_exit_not_covered(api, tid):
    body = bars_body(series(jst(2026, 5, 11, 8, 0), "5m", 25, seed=14))  # 08:00〜10:00
    assert body["bars"][-1]["time"] == T1_ENTRY
    assert put(api, tid, body).status_code == 200
    assert_bars(api, tid, body)


def create_t3(api, uid: str = A) -> str:
    """T3 = 足を持つ振り返り待ち（向き・原資産の価格なし。C108）・エントリー 2026-06-12 09:00・決済 14:00"""
    fx = PENDING_FIXTURE["noUnderlying"]
    put_default_account(api, uid, PENDING_FIXTURE["settings"])
    res = api.post("/api/instruments", uid, fx["instrument"])
    assert res.status_code == 201, res.get_json()
    entry, exit_ = jst(2026, 6, 12, 9, 0), jst(2026, 6, 12, 14, 0)
    body = copy.deepcopy(fx["body"])
    body["instrumentId"] = res.get_json()["id"]
    for e in body["entries"]:
        e["time"] = entry
    body["exit"]["time"] = exit_
    for leg in body["legs"]:
        leg["entry"]["time"] = entry
        leg["exit"]["time"] = exit_
    res = api.post("/api/trades", uid, body)
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


def test_b16_pending_without_underlying(api):
    t3 = create_t3(api)
    before = trade(api, t3)
    assert before["schemaVersion"] == 3 and "side" not in before["record"]
    body = bars_body(series(jst(2026, 6, 12, 8, 0), "15m", 29, seed=16, lo=34000, hi=36000), "15m")  # 08:00〜15:00
    assert put(api, t3, body).status_code == 200
    assert_bars(api, t3, body)


def test_b18_answered_trade(api, tid):
    assert "pendingReview" not in trade(api, tid)["record"]
    body = b1()
    assert put(api, tid, body).status_code == 200
    assert_bars(api, tid, body)


# AC-2: B2（5,000 本）
def test_b2_5000_bars_round_trip(api, tid):
    body = b2()
    assert len(body["bars"]) == 5000
    res = put(api, tid, body)
    assert res.status_code == 200, res.get_json()
    assert_bars(api, tid, body)
    assert trade(api, tid)["bars"]["count"] == 5000


def test_longest_numbers_5000_bars_fit(api, tid):
    """最も長い数の形（各価格・出来高が 24 字）の 5,000 本も保存先（エミュレーターの Firestore を含む）に書ける"""
    v = -1.2345678901234567e-300
    rows = [{"time": T1_ENTRY - 4999 * 60_000 + i * 60_000, "open": v, "high": v, "low": v, "close": v,
             "volume": 1.2345678901234567e-300} for i in range(5000)]  # fmt: skip
    body = bars_body(rows, "1m", symbol="S" * 64, source="T" * 64)
    res = put(api, tid, body)
    assert res.status_code == 200, res.get_json()
    assert_bars(api, tid, body)


# AC-3: B3〜B8・B11 は 400 で何も書かない
def test_shape_errors_keep_previous_bars(api, tid):
    assert put(api, tid, b1()).status_code == 200
    before_trade = trade(api, tid)
    before_bars = get_bars(api, tid).get_json()
    start = jst(2026, 5, 11, 9, 0)
    cases = {}
    b3 = b2()
    b3["bars"].append({**b3["bars"][-1], "time": b3["bars"][-1]["time"] + M5})
    cases["B3"] = b3
    b4 = bars_body(series(start, "5m", 31, seed=4))
    b4["bars"][1]["time"] = b4["bars"][0]["time"]
    cases["B4"] = b4
    b5 = bars_body(series(start, "5m", 31, seed=5))
    b5["bars"][2].update({"open": 99.2, "high": 99.0, "low": 98.8, "close": 99.5})
    cases["B5"] = b5
    b6 = bars_body(series(start, "5m", 31, seed=6))
    b6["bars"][2].update({"open": 100.5, "high": 100.9, "low": 100.6, "close": 100.7})
    cases["B6"] = b6
    cases["B7"] = {**bars_body(series(start, "5m", 31, seed=7)), "timeframe": "2h"}
    b8 = bars_body(series(start, "5m", 31, seed=8))
    b8["bars"][4]["volume"] = -1
    cases["B8"] = b8
    cases["B11-empty"] = bars_body([])
    cases["B11-symbol-empty"] = bars_body(series(start, "5m", 31), symbol="")
    cases["B11-symbol-65"] = bars_body(series(start, "5m", 31), symbol="X" * 65)
    for name, body in cases.items():
        res = put(api, tid, body)
        assert res.status_code == 400, name
        assert res.get_json()["error"] == "invalid", name
        assert get_bars(api, tid).get_json() == before_bars, name
        assert trade(api, tid) == before_trade, name


# AC-4: B12・B13・B15 は 400 で何も書かない
def test_out_of_trade_range_is_rejected(api, iid, tid):
    t2 = api.post("/api/trades", A, t1_body(iid, entries=[
        {"price": 100.0, "quantity": 5000, "time": T1_ENTRY},
        {"price": 100.2, "quantity": 5000, "time": jst(2026, 5, 11, 10, 20)},
    ])).get_json()["id"]  # fmt: skip
    cases = [
        ("B12", tid, bars_body(series(jst(2026, 5, 11, 10, 5), "5m", 18))),  # 10:05〜11:30
        ("B13", tid, bars_body(series(jst(2026, 5, 11, 8, 0), "5m", 24))),  # 08:00〜09:55
        ("B15", t2, bars_body(series(jst(2026, 5, 11, 10, 5), "5m", 18))),
    ]
    for name, target, body in cases:
        before = trade(api, target)
        assert issues_of(put(api, target, body)) == [{"field": "bars", "kind": "outOfTrade"}], name
        assert get_bars(api, target).status_code == 404, name
        after = trade(api, target)
        assert "bars" not in after and after == before, name
    assert bars_count(api, A) == 0


def test_no_entry_time_is_rejected(api, iid):
    """D7: エントリーの時刻の無い取引は最初のエントリーが決まらないので 400 noEntryTime"""
    res = api.post("/api/trades", A, t1(iid))
    tid = res.get_json()["id"]
    assert issues_of(put(api, tid, b1())) == [{"field": "bars", "kind": "noEntryTime"}]
    assert bars_count(api, A) == 0


# AC-5: B17 は置き換わる
def test_b17_replaces(api, tid):
    assert put(api, tid, b1()).status_code == 200
    body = b17()
    assert put(api, tid, body).status_code == 200
    assert_bars(api, tid, body)
    got = get_bars(api, tid).get_json()["bars"]
    assert len(got) == 17 and {b["time"] for b in got} == {b["time"] for b in body["bars"]}
    assert bars_count(api, A) == 1


# AC-6: B19 ほかの利用者の取引・無い ID は 404
def test_b19_other_user_and_missing_are_404(api):
    iid_b = api.instrument(B, "架空指数X")["id"]
    tid_b = api.post("/api/trades", B, t1_body(iid_b)).get_json()["id"]
    before_b = trade(api, tid_b, B)
    for target in (tid_b, "missingTrade0001", "bad-id", "a" * 41):
        res = put(api, target, b1(), A)
        assert res.status_code == 404 and res.get_json() == NOT_FOUND, target
        res = get_bars(api, target, A)
        assert res.status_code == 404 and res.get_json() == NOT_FOUND, target
    assert bars_count(api, B) == 0
    assert bars_count(api, A) == 0
    assert trade(api, tid_b, B) == before_b
    # B が自分の取引に付けたものは A から読めない
    assert put(api, tid_b, b1(), B).status_code == 200
    assert get_bars(api, tid_b, A).status_code == 404
    assert bars_count(api, A) == 0


# AC-7: B20 取引を消すと足も消える
def test_b20_delete_trade_removes_bars(api, tid):
    assert put(api, tid, b1()).status_code == 200
    assert bars_count(api, A) == 1
    assert api.delete(f"/api/trades/{tid}", A).status_code == 204
    assert get_bars(api, tid).status_code == 404
    assert bars_count(api, A) == 0
    assert stored_bars(api, A, tid) is None


def test_delete_on_bars_path_does_not_delete_trade(api, tid):
    """足だけを外す入口は無い: DELETE …/bars は取引の DELETE の経路に落ち、ID の形で 404（取引も足も消さない）"""
    assert put(api, tid, b1()).status_code == 200
    res = api.delete(f"/api/trades/{tid}/bars", A)
    assert res.status_code == 404
    assert trade(api, tid)["bars"]["count"] == 31
    assert get_bars(api, tid).status_code == 200


# AC-8: 要約
def test_summary_b1_b17_b21(api, iid, tid):
    assert put(api, tid, b1()).status_code == 200
    assert trade(api, tid)["bars"] == {"timeframe": "5m", "count": 31, "firstTime": jst(2026, 5, 11, 9, 0),
                                       "lastTime": jst(2026, 5, 11, 11, 30)}  # fmt: skip
    assert put(api, tid, b17()).status_code == 200
    assert trade(api, tid)["bars"] == {"timeframe": "15m", "count": 17, "firstTime": jst(2026, 5, 11, 8, 0),
                                       "lastTime": jst(2026, 5, 11, 12, 0)}  # fmt: skip
    # B21: 足の無い取引は鍵 bars が無い（一覧も）
    other = api.post("/api/trades", A, t1_body(iid)).get_json()["id"]
    assert "bars" not in trade(api, other)
    items = {it["id"]: it for it in api.trades(A)}
    assert "bars" not in items[other]
    assert items[tid]["bars"]["count"] == 17


# ── 守り ──


def test_unknown_trade_version_is_409(api, tid):
    newer = trade_version.SCHEMA_VERSION + 1
    if api.kind == "memory":
        api.store.users[A]["trades"][tid]["schemaVersion"] = newer
    else:
        api.store._db().collection("users").document(A).collection("trades").document(tid).update(
            {"schemaVersion": newer})
    res = put(api, tid, b1())
    assert res.status_code == 409
    assert res.get_json() == {"error": "conflict", "reason": "unknownSchemaVersion"}
    assert bars_count(api, A) == 0


def test_unknown_bars_version_is_409(api, tid):
    assert put(api, tid, b1()).status_code == 200
    if api.kind == "memory":
        api.store.users[A]["bars"][tid]["schemaVersion"] = 2
    else:
        api.store._db().collection("users").document(A).collection("bars").document(tid).update({"schemaVersion": 2})
    res = get_bars(api, tid)
    assert res.status_code == 409
    assert res.get_json() == {"error": "conflict", "reason": "unknownSchemaVersion"}


def test_body_limits_and_content_type(api, tid):
    raw = json.dumps(b1()).encode()
    res = api.put(f"/api/trades/{tid}/bars", A, raw=raw, content_type="text/plain")
    assert issues_of(res) == [{"field": "", "kind": "contentType"}]
    res = api.put(f"/api/trades/{tid}/bars", A, raw=b"{", content_type="application/json")
    assert issues_of(res) == [{"field": "", "kind": "json"}]
    # 2 MiB を超える本文は 400 tooLarge（字下げつきの 5,000 本は入る）
    indented = json.dumps(b2(), indent=2).encode()
    assert 64 * 1024 < len(indented) <= bars.MAX_BODY_BYTES
    assert api.put(f"/api/trades/{tid}/bars", A, raw=indented).status_code == 200
    over = b" " * (bars.MAX_BODY_BYTES + 1 - len(raw)) + raw
    assert issues_of(api.put(f"/api/trades/{tid}/bars", A, raw=over)) == [{"field": "", "kind": "tooLarge"}]
    assert trade(api, tid)["bars"]["count"] == 5000


def test_stored_rows_too_large_is_400(api, tid, monkeypatch):
    monkeypatch.setattr(bars, "MAX_STORED_BYTES", 100)
    assert issues_of(put(api, tid, b1())) == [{"field": "bars", "kind": "tooLarge"}]
    assert bars_count(api, A) == 0
    assert "bars" not in trade(api, tid)


def test_unauthenticated_is_401(api, tid):
    assert api.put(f"/api/trades/{tid}/bars", None, b1()).status_code == 401
    assert api.get(f"/api/trades/{tid}/bars").status_code == 401
    assert bars_count(api, A) == 0


def test_stored_doc_is_json_text(api, tid):
    assert put(api, tid, b1()).status_code == 200
    doc = stored_bars(api, A, tid)
    assert doc["schemaVersion"] == 1 and doc["count"] == 31 and isinstance(doc["rows"], str)
    assert set(doc) == {"schemaVersion", "timeframe", "symbol", "source", "count", "rows", "updatedAt"}


# ── 変えないこと ──


# KEEP-3: 答えを入れる保存・編集の保存の後も足が残る
def test_keep3_answer_and_edit_keep_bars(api):
    fx = PENDING_FIXTURE["multiEntry"]
    put_default_account(api, A, PENDING_FIXTURE["settings"])
    res = api.post("/api/instruments", A, fx["instrument"])
    iid = res.get_json()["id"]
    body = {**copy.deepcopy(fx["body"]), "instrumentId": iid}
    tid = api.post("/api/trades", A, body).get_json()["id"]
    entry = min(e["time"] for e in body["entries"])
    rows = series(entry - 12 * M5, "5m", 40, seed=33)
    sent = bars_body(rows)
    assert put(api, tid, sent).status_code == 200
    summary = trade(api, tid)["bars"]
    answer = {**copy.deepcopy(fx["answer"]), "instrumentId": iid}
    res = api.put(f"/api/trades/{tid}?expect=pending", A, answer)
    assert res.status_code == 200, res.get_json()
    assert res.get_json()["bars"] == summary
    assert_bars(api, tid, sent)
    edit = {**answer, "brokenCondition": "98.5 を割る"}
    res = api.put(f"/api/trades/{tid}", A, edit)
    assert res.status_code == 200, res.get_json()
    assert trade(api, tid)["bars"] == summary
    assert_bars(api, tid, sent)


# KEEP-4: 足を付けても版が変わらない
def test_keep4_schema_version_unchanged(api, tid):
    t3 = create_t3(api)
    before1, before3 = trade(api, tid), trade(api, t3)
    assert (before1["schemaVersion"], before3["schemaVersion"]) == (1, 3)
    assert put(api, tid, b1()).status_code == 200
    assert put(api, t3, bars_body(series(jst(2026, 6, 12, 8, 0), "15m", 29), "15m")).status_code == 200
    for before, target in ((before1, tid), (before3, t3)):
        after = trade(api, target)
        assert after["schemaVersion"] == before["schemaVersion"]
        # 足の要約と直した時刻のほかは変わらない（record・snapshot・作った時刻）
        assert {k: v for k, v in after.items() if k not in ("bars", "updatedAt")} == \
            {k: v for k, v in before.items() if k != "updatedAt"}
        assert after["updatedAt"] > before["updatedAt"]


# KEEP-5: スクショの時間足・要約・読み戻しが変わらない
def test_keep5_screenshots_unchanged(api, iid):
    body = t1_body(iid, entryChartTimeframe="5m", exitChartTimeframe="15m")
    entry_png, exit_png = chart_png(), chart_png(filler=b"EXITMARK")
    res = post_with_charts(api, A, body, {"entry": (entry_png, "image/png"), "exit": (exit_png, "image/png")})
    assert res.status_code == 201, res.get_json()
    tid = res.get_json()["id"]
    before = trade(api, tid)
    assert put(api, tid, b1()).status_code == 200
    after = trade(api, tid)
    assert after["record"] == before["record"]
    assert after["record"]["entryChartTimeframe"] == "5m" and after["record"]["exitChartTimeframe"] == "15m"
    assert after["charts"] == before["charts"]
    assert api.get(f"/api/trades/{tid}/charts/entry", A).data == entry_png
    assert api.get(f"/api/trades/{tid}/charts/exit", A).data == exit_png
    # チャートの差し替えの後も足が残る
    assert api.put(f"/api/trades/{tid}/charts/entry", A, raw=chart_png(filler=b"NEW1"),
                   content_type="image/png").status_code == 200  # fmt: skip
    assert trade(api, tid)["bars"]["count"] == 31


# KEEP-6: 書き出しに足の並びを入れない
def test_keep6_export_has_no_bar_rows(api, iid, tid):
    plain = api.post("/api/trades", A, t1_body(iid)).get_json()["id"]
    before = {it["id"]: it for it in api.get("/api/export", A).get_json()["trades"]}
    assert put(api, tid, b1()).status_code == 200
    res = api.get("/api/export", A)
    assert res.status_code == 200
    text = res.get_data(as_text=True)
    assert '"rows"' not in text
    items = {it["id"]: it for it in res.get_json()["trades"]}
    assert items[tid]["bars"] == {"timeframe": "5m", "count": 31, "firstTime": jst(2026, 5, 11, 9, 0),
                                  "lastTime": jst(2026, 5, 11, 11, 30)}  # fmt: skip
    assert items[plain] == before[plain]
    assert "bars" not in items[plain]
