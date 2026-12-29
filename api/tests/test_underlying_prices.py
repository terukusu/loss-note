"""日経 225 のオプションの振り返り待ちに、足の値で原資産の価格を入れる（Issue #459・設計書 C139）。値はすべて架空。"""

import json
from copy import deepcopy

import pytest
from helpers.bars import bars_body, jst, series
from helpers.records import load_fixture
from test_bars_attach_cli import EMU_ENV, make_deps
from test_chart_make import A, chart_api, up  # noqa: F401

from loss_note_api import bar_frames, bars, bars_write, chart_dukascopy, chart_make, chart_symbols, underlying_prices
from loss_note_api import chart_source as cs
from loss_note_api.bars_attach.__main__ import main
from loss_note_api.schema import PENDING_ANSWER_FIELDS

MIN = 60_000
HOUR = 60 * MIN
DAY = 24 * HOUR
SYM = "xyz:JP225"
ENTRY = jst(2027, 1, 25, 10, 2)
EXIT = jst(2027, 1, 26, 14, 0)
SQ = jst(2027, 2, 12) + DAY - 1  # 2027-02 の SQ の日（第 2 金曜）の終わり


def bar(t, o, c):
    return {"time": t, "open": o, "high": max(o, c) + 5, "low": min(o, c) - 5, "close": c}


def rows_of(tf: str, start: int, n: int, price: float = 50_000, **at) -> list[dict]:
    step = bars.TIMEFRAME_MS[tf]
    start -= start % step
    special = {b["time"]: b for b in at.get("bars", ())}
    return [special.get(t, bar(t, price, price)) for t in range(start, start + n * step, step)]


def value(tf: str, rows: list[dict], symbol: str = SYM) -> dict:
    return {"timeframe": tf, "symbol": symbol, "source": "Hyperliquid", "bars": rows}


def body(iid: str = "I1", *, entry=ENTRY, exit_=EXIT, expired=False, pending=True, prices=(None, None), legs=True):
    record = deepcopy(load_fixture("option-legs.json")["items"][0]["record"])
    kind = {"kind": "expired", "price": 0, "time": SQ} if expired else {"kind": "closed", "price": 90, "time": exit_}
    record["legs"] = [{**record["legs"][0], "side": "buy", "contractMonth": "2027-02",
                       "entry": {"price": 100, "time": entry}, "exit": kind}]  # fmt: skip
    record |= {"instrumentId": iid, "statementPnlYen": -1_000,
               "entries": [{"time": entry, "quantity": 1}],
               "exit": {"time": SQ if expired else exit_, "orderType": "expiry" if expired else "market",
                        "reason": "other", "gapSlip": "unanswered"}}  # fmt: skip
    if prices[0] is not None:
        record["entries"][0]["price"] = prices[0]
    if prices[1] is not None:
        record["exit"]["price"] = prices[1]
    for key in ("side", "tp"):
        record.pop(key, None)
    if pending:
        record = {k: v for k, v in record.items() if k not in PENDING_ANSWER_FIELDS} | {"pendingReview": True}
    if not legs:
        record.pop("legs")
    return record


def got(doc: dict) -> tuple:
    r = doc["record"]
    return r["entries"][0].get("price"), r["exit"].get("price")


# ── 値の決め方（AC-1）──


def test_example_table():
    t5 = jst(2027, 1, 25, 10, 0)
    e1 = rows_of("5m", t5 - HOUR, 30, bars=[bar(t5, 50_000, 50_050)])
    assert got(underlying_prices.fill({"record": body()}, [value("5m", e1)])) == (50_020, None)  # E1・E5
    t4 = jst(2027, 1, 25, 9, 0)
    e2 = rows_of("4h", t4 - 2 * DAY, 30, bars=[bar(t4, 50_000, 50_400)])
    doc = underlying_prices.fill({"record": body(entry=jst(2027, 1, 25, 10, 0))}, [value("4h", e2)])
    assert got(doc) == (50_100, 50_000)  # E2
    assert underlying_prices.active(doc)["entry"] == {"price": 50_100, "timeframe": "4h"}


@pytest.mark.parametrize("tf", bar_frames.TIMEFRAMES)
def test_sq_uses_the_open_at_nine(tf):
    """E3: どの時間足でも SQ の日の 9 時の始値"""
    nine = jst(2027, 2, 12, 9, 0)
    rows = rows_of(tf, nine - 30 * bars.TIMEFRAME_MS[tf], 60, bars=[bar(nine, 49_876, 48_000)])
    doc = underlying_prices.fill({"record": body(expired=True)}, [value(tf, rows)])
    assert got(doc)[1] == 49_880


def test_shortest_bar_that_has_the_time():
    """欄ごとに、その時刻を含むいちばん短い足"""
    five = rows_of("5m", ENTRY - HOUR, 24, 50_000)
    four = rows_of("4h", ENTRY - 5 * DAY, 60, 51_000)
    week = rows_of("1w", ENTRY - 30 * DAY, 10, 52_000)
    doc = underlying_prices.fill({"record": body()}, [value("4h", four), value("5m", five), value("1w", week)])
    assert got(doc) == (50_000, 51_000)
    assert {f: m["timeframe"] for f, m in underlying_prices.active(doc).items()} == {"entry": "5m", "exit": "4h"}
    assert got(underlying_prices.fill({"record": body()}, [value("1w", week)])) == (None, None)


def test_value_stays_between_open_and_close():
    for r in series(jst(2027, 1, 25), "5m", 300, lo=49_000, hi=51_000):
        for at in (0, MIN, 5 * MIN - 1):
            v = underlying_prices.value_at([r], r["time"] + at, "5m")
            assert v % 10 == 0 and min(r["open"], r["close"]) - 5 <= v <= max(r["open"], r["close"]) + 5


def test_index_symbols_match_the_tables():
    assert set(underlying_prices.INDEX_SYMBOLS) == {
        chart_symbols.HYPERLIQUID["nikkei225"].coin, chart_dukascopy.SYMBOLS["nikkei225"].coin}  # fmt: skip
    assert underlying_prices.is_index_symbol("OSE:NK225MH2027")
    assert not underlying_prices.is_index_symbol("TSE:1321") and not underlying_prices.is_index_symbol(None)


# ── 上書きしない（AC-2）──

FOUR = value("4h", rows_of("4h", ENTRY - 10 * DAY, 300))


@pytest.mark.parametrize("doc", [
    {"record": body(prices=(50_500, 50_600))},
    {"record": body(pending=False)},
    {"record": body(legs=False)},
    {"record": body(), "chartPrices": {"entry": {"done": True}, "exit": {"done": True}}},
])  # fmt: skip
def test_untouched(doc):
    before = deepcopy(doc)
    assert underlying_prices.fill(doc, [FOUR], refine=True) is doc and doc == before


def test_other_symbols_are_ignored():
    doc = {"record": body()}
    assert underlying_prices.fill(doc, [{**FOUR, "symbol": "xyz:SP500"}]) is doc


def test_only_the_empty_field():
    doc = underlying_prices.fill({"record": body(prices=(50_500, None))}, [FOUR])
    assert got(doc) == (50_500, 50_000) and set(doc["chartPrices"]) == {"exit"}
    assert "side" not in doc["record"]


# ── 保存先を通す（記憶とエミュレーター）──


def add(api, record: dict) -> str:
    res = api.post("/api/trades", A, record)
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


def option(api) -> str:
    return api.instrument(A, "日経225オプション", priceCurrency="JPY", productForm="option", underlying="日経225")["id"]


def put_bars(api, tid: str, tf="4h", price=50_000.0) -> dict:
    rows = rows_of(tf, ENTRY - 100 * bars.TIMEFRAME_MS[tf], 200 + int(2 * DAY / bars.TIMEFRAME_MS[tf]), price)
    res = api.put(f"/api/trades/{tid}/bars", A, bars_body(rows, tf, symbol=SYM))
    assert res.status_code == 200, res.get_json()
    return res.get_json()


def view(api, tid: str) -> dict:
    return api.get(f"/api/trades/{tid}", A).get_json()


def test_put_bars_fills_in_one_write(api, clock):
    tid = add(api, body(option(api)))
    before = view(api, tid)
    res = put_bars(api, tid)
    mark = {"price": 50_000, "timeframe": "4h"}
    assert got(res) == (50_000, 50_000) and res["chartPrices"] == {"entry": mark, "exit": mark}
    now = view(api, tid)
    assert now.pop("optionPrices") == "noSource"  # 1 件の応答だけの印（#463）
    assert res == now and res["schemaVersion"] == before["schemaVersion"]
    assert res["updatedAt"] > before["updatedAt"]
    (item,) = api.get("/api/export", A).get_json()["trades"]
    assert item["chartPrices"] == res["chartPrices"]


def test_user_changes_remove_the_mark_for_good(api, clock):
    """E6: 直した欄・消した欄は、足を付け直しても入らない"""
    tid = add(api, body(option(api)))
    record = put_bars(api, tid)["record"]
    edited = deepcopy(record)
    edited["entries"][0]["price"] = 50_010
    del edited["exit"]["price"]
    res = api.put(f"/api/trades/{tid}", A, edited).get_json()
    assert "chartPrices" not in res and got(res) == (50_010, None)
    assert got(put_bars(api, tid, price=51_000.0)) == (50_010, None)
    # 同じ値を打ち直しても印は戻らない
    assert "chartPrices" not in api.put(f"/api/trades/{tid}", A, record).get_json()


def test_removing_an_own_value_is_respected(api, clock):
    """印の無い、本人が入れた値を消した・変えた欄にも入れない"""
    tid = add(api, body(option(api), prices=(50_500, None)))
    record = view(api, tid)["record"]
    del record["entries"][0]["price"]
    assert api.put(f"/api/trades/{tid}", A, record).status_code == 200
    assert got(put_bars(api, tid)) == (None, 50_000)


def test_answer_keeps_the_mark_and_value(api, clock):
    """E7: 値を変えずに答えを保存すると印が残り、足を付け直しても値は同じ"""
    iid = option(api)
    tid = add(api, body(iid))
    put_bars(api, tid)
    answered = body(iid, pending=False, prices=(50_000, 50_400)) | {"pendingReview": False, "side": "L", "lc": 49_500}
    res = api.put(f"/api/trades/{tid}?expect=pending", A, answered)
    assert res.status_code == 200, res.get_json()
    assert set(res.get_json()["chartPrices"]) == {"entry"}  # 決済だけ直した
    again = put_bars(api, tid, price=52_000.0)
    assert got(again) == (50_000, 50_400) and set(again["chartPrices"]) == {"entry"}


def test_save_by_an_older_version_does_not_leave_a_wrong_mark(api, clock):
    """印を知らない版の API の保存（最上位の鍵はそのまま・record だけ替わる）の後も、違う値に印を出さない"""
    tid = add(api, body(option(api)))
    put_bars(api, tid)

    def old_put(doc):
        return {**doc, "record": underlying_prices._with_price(doc["record"], "entry", 50_010)}

    api.store.set_emotion_tags(A, [tid], old_put)
    assert set(view(api, tid)["chartPrices"]) == {"exit"}


def test_detach_restores_the_empty_fields(api, clock):
    tid = add(api, body(option(api), prices=(None, 50_600)))
    res = put_bars(api, tid)
    assert bars_write.remove(api.store, A, tid, res["bars"], clock) == "removed"
    after = view(api, tid)
    assert got(after) == (None, 50_600) and "chartPrices" not in after and "bars" not in after
    assert got(put_bars(api, tid)) == (50_000, 50_600)  # 付け直せばまた入る


def test_own_facts_leave_out_the_filled_prices():
    doc = underlying_prices.fill({"record": body(prices=(50_500, None))}, [FOUR])
    assert got({"record": underlying_prices.own_facts(doc)}) == (50_500, None)


# ── その場で作る（AC-4）──


def make_option(api, now: int, ago: int = 2 * DAY, hold: int = DAY) -> str:
    return add(api, body(option(api), entry=now - ago - hold, exit_=now - ago))


def by_timeframe(up, prices: dict[str, float]):  # noqa: F811
    """時間足ごとに値を変えて、どの足から入ったかを見分ける"""
    def on_call():
        up.price = prices[json.loads(up.requests[-1].data)["req"]["interval"]]

    up.on_call = on_call


def press(api, tid, query=""):
    res = api.put(f"/api/trades/{tid}/bars-request{query}", A)
    assert res.status_code == 200, res.get_json()
    return res.get_json()


@pytest.mark.parametrize("query", ["", "?auto=true"])
@pytest.mark.parametrize("ago,tf", [(2 * DAY, "5m"), (30 * DAY, "15m"), (100 * DAY, "1h"), (400 * DAY, "4h")])
def test_refines_with_the_shortest_bars(chart_api, clock, up, ago, tf, query):  # noqa: F811
    prices = {"5m": 50_010.0, "15m": 50_020.0, "1h": 50_030.0, "4h": 50_040.0}
    by_timeframe(up, prices)
    tid = make_option(chart_api, clock(), ago)
    res = press(chart_api, tid, query)
    assert res["bars"]["timeframe"] == "4h" and got(res) == (prices[tf], prices[tf])
    assert {m["timeframe"] for m in res["chartPrices"].values()} == {tf}
    assert [b["req"]["interval"] for b in up.bodies] == (["4h"] if tf == "4h" else ["4h", tf])
    assert view(chart_api, tid)["record"] == res["record"]


def test_long_holding_uses_bars_that_reach_the_exit(chart_api, clock, up):  # noqa: F811
    """保有が長く 5 分足 1 回では決済に届かない: 両方の時刻が入る 15 分足を 1 本だけ"""
    tid = make_option(chart_api, clock(), DAY, 9 * DAY)
    res = press(chart_api, tid)
    assert {m["timeframe"] for m in res["chartPrices"].values()} == {"15m"} and len(up.requests) == 2


def test_chart_stays_when_refining_fails(chart_api, clock, up):  # noqa: F811
    """E9"""
    def on_call():
        if len(up.requests) == 2:
            up.reply = cs.SourceUnavailable("unreachable")

    up.on_call = on_call
    res = press(chart_api, make_option(chart_api, clock()))
    assert "bars" in res and "barsRequest" not in res
    assert {m["timeframe"] for m in res["chartPrices"].values()} == {"4h"}


def test_chart_stays_on_an_unexpected_error(chart_api, clock, up, monkeypatch, capsys):  # noqa: F811
    def boom(*_a, **_k):
        raise RuntimeError("中身は出さない")

    monkeypatch.setattr(chart_make, "make_frame", boom)
    res = press(chart_api, make_option(chart_api, clock()))
    assert "bars" in res and got(res) != (None, None)
    err = capsys.readouterr().err
    assert '"exc":"RuntimeError"' in err.replace(" ", "") and "中身は出さない" not in err


def test_refining_leaves_room_for_charts():
    """取り込みの後の自動（3 秒に 1 件）は、入れ直しを足しても 1 分の上限に当たらない"""
    now = [0.0]
    limiter = chart_make.Limiter(lambda: now[0])
    refined = 0
    for _ in range(60):
        assert limiter.enter("u")
        limiter.leave()
        if limiter.enter("u", ("j",), chart_make.REFINE_WITHIN):
            limiter.leave(("j",))
            refined += 1
        now[0] += 3
    assert refined > 0


def test_choosing_a_timeframe_does_not_change_the_record(chart_api, clock, up, monkeypatch):  # noqa: F811
    monkeypatch.setattr(chart_make, "REFINE_WITHIN", 0)
    tid = make_option(chart_api, clock())
    res = press(chart_api, tid)
    assert len(up.requests) == 1
    by_timeframe(up, {"5m": 49_000.0})
    assert chart_api.put(f"/api/trades/{tid}/bars-frames?timeframe=5m", A).status_code == 200
    assert view(chart_api, tid) == res


def test_edit_while_refining_wins(chart_api, clock, up):  # noqa: F811
    tid = make_option(chart_api, clock())

    def on_call():
        if len(up.requests) == 2:
            record = view(chart_api, tid)["record"]
            record["entries"][0]["price"] = 47_770
            assert chart_api.put(f"/api/trades/{tid}", A, record).status_code == 200

    up.on_call = on_call
    res = press(chart_api, tid)
    assert got(res)[0] == 47_770 and set(res["chartPrices"]) == {"exit"}


# ── 管理用の道具（AC-8）──


def test_tool_fills_saved_charts_once(api, clock, tmp_path):
    iid = option(api)
    tid = add(api, body(iid))
    done = add(api, body(iid, prices=(50_500, 50_600)))
    put_bars(api, tid)
    put_bars(api, done)

    # 前の版で付いた足の形に戻す（価格も印も無い）
    def older(doc):
        return underlying_prices.unfill(doc)

    api.store.set_emotion_tags(A, [tid], older)
    before = view(api, tid)
    assert got(before) == (None, None)
    deps, out = make_deps(api.store, tmp_path)
    args = ["fill-underlying", "--target", "emulator", "--uid", A, "--dir", str(tmp_path / "w")]
    assert main([*args, "--dry-run"], EMU_ENV, deps) == 0
    assert out.lines == ["対象 2 件・入れる（試し） 1 件（イン 1 欄・決済 1 欄）・変わらない 1 件"]
    assert view(api, tid) == before
    assert main(args, EMU_ENV, deps) == 0
    first = view(api, tid)
    assert got(first) == (50_000, 50_000) and first["updatedAt"] > before["updatedAt"]
    out.lines.clear()
    assert main(args, EMU_ENV, deps) == 0
    assert out.lines == ["対象 2 件・入れた 0 件（イン 0 欄・決済 0 欄）・変わらない 2 件"]
    assert view(api, tid) == first and tid not in out.text and "50000" not in out.text
    # 2 回目の後も記録が残り、--undo は入れた値のままの欄だけを空に戻す
    path = tmp_path / "w" / "fill-underlying.json"
    assert json.loads(path.read_text()) == [{"tradeId": tid, "fields": ["entry", "exit"]}]
    record = deepcopy(first["record"])
    record["entries"][0]["price"] = 50_010
    assert api.put(f"/api/trades/{tid}", A, record).status_code == 200
    out.lines.clear()
    assert main([*args, "--undo", "--dry-run"], EMU_ENV, deps) == 0
    assert got(view(api, tid)) == (50_010, 50_000)
    assert main([*args, "--undo"], EMU_ENV, deps) == 0
    assert out.lines == ["空に戻す（試し） 1 件・そのまま（変えた・答えあり） 0 件・取引が無い 0 件",
                         "空に戻した 1 件・そのまま（変えた・答えあり） 0 件・取引が無い 0 件"]  # fmt: skip
    after = view(api, tid)
    assert got(after) == (50_010, None) and "bars" in after and json.loads(path.read_text()) == []
    assert got(view(api, done)) == (50_500, 50_600)


def test_tool_keeps_the_record_when_it_stops(api, clock, tmp_path, monkeypatch):
    iid = option(api)
    tids = [add(api, body(iid)) for _ in range(2)]
    for tid in tids:
        put_bars(api, tid)
        api.store.set_emotion_tags(A, [tid], underlying_prices.unfill)
    real, calls = bars_write.fill_prices, []

    def stops(*args):
        calls.append(args)
        if len(calls) == 2:
            raise RuntimeError("止まった")
        return real(*args)

    monkeypatch.setattr(bars_write, "fill_prices", stops)
    deps, _out = make_deps(api.store, tmp_path)
    args = ["fill-underlying", "--target", "emulator", "--uid", A, "--dir", str(tmp_path / "w")]
    assert main(args, EMU_ENV, deps) != 0
    written = {m["tradeId"] for m in json.loads((tmp_path / "w" / "fill-underlying.json").read_text())}
    assert written == set(tids)  # 書けたか分からない 2 件目も残す（--undo は印のある欄だけを外す）
