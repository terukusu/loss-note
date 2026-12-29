"""当時の足の時間足を増やす（Issue #441・設計書 C131・ADR-0038）。値・時刻・取引はすべて架空。"""

import json
import random

import pytest
from helpers.bars import bars_body, bars_count, jst, series
from test_chart_dukascopy import A as DA
from test_chart_dukascopy import World, env, utc  # noqa: F401
from test_chart_make import DAY, HOUR, MIN, A, chart_api, make, press, up  # noqa: F401

from loss_note_api import bar_frames, bars, chart_make
from loss_note_api.bars_attach.plan import targets

M5 = 5 * MIN


def bar(t, o, h, low, c, v=None):
    return {"time": t, "open": o, "high": h, "low": low, "close": c, **({} if v is None else {"volume": v})}


# ── 組み直し（AC-3）──


def test_hand_calculated_aggregate():
    t = utc(2027, 1, 14, 9)
    rows = [bar(t, 100, 104, 99, 103, 1), bar(t + M5, 103, 105, 101, 102, 2), bar(t + 2 * M5, 102, 103, 98, 99, 3),
            bar(t + 3 * M5, 99, 100, 97, 98, 4)]  # fmt: skip
    assert bar_frames.aggregate(rows, "15m") == [bar(t, 100, 105, 98, 99, 6), bar(t + 3 * M5, 99, 100, 97, 98, 4)]


@pytest.mark.parametrize("seed", range(25))
def test_aggregate_properties(seed):
    """高値 = 最大・安値 = 最小・始値 = 最初・終値 = 最後・出来高 = 和・区切り・本数・段を重ねても同じ"""
    rng = random.Random(seed)
    start = utc(2027, 3, 12) + rng.randrange(0, 600) * M5
    rows = [r for r in series(start, "5m", 1500, seed=seed) if rng.random() > 0.2]
    frames = {"5m": rows}
    for before, tf in zip(bar_frames.TIMEFRAMES, bar_frames.TIMEFRAMES[1:], strict=False):
        frames[tf] = bar_frames.aggregate(frames[before], tf)
        step = bars.TIMEFRAME_MS[tf]
        direct = bar_frames.aggregate(rows, tf)
        groups: dict[int, list[dict]] = {}
        for r in rows:
            groups.setdefault(r["time"] // step * step, []).append(r)
        assert [b["time"] for b in direct] == sorted(groups)
        for b, c in zip(direct, frames[tf], strict=True):
            g = groups[b["time"]]
            assert (b["open"], b["close"]) == (g[0]["open"], g[-1]["close"])
            assert (b["high"], b["low"]) == (max(r["high"] for r in g), min(r["low"] for r in g))
            assert b["volume"] == pytest.approx(sum(r["volume"] for r in g))
            assert c == b


def test_boundaries_do_not_move_with_summer_time():
    """米国の夏時間の切り替え（2027-03-14）をまたいでも 4 時間足は 0・4・8…（UTC）・日足は 0 時（UTC）"""
    rows = series(utc(2027, 3, 12), "5m", 288 * 5)
    assert {b["time"] % (4 * HOUR) for b in bar_frames.aggregate(rows, "4h")} == {0}
    assert [b["time"] for b in bar_frames.aggregate(rows, "1d")] == [utc(2027, 3, d) for d in range(12, 17)]


def test_missing_volume_is_not_a_partial_sum():
    t = utc(2027, 1, 14, 9)
    out = bar_frames.aggregate([bar(t, 1, 1, 1, 1, 5), bar(t + M5, 1, 1, 1, 1)], "15m")
    assert "volume" not in out[0]


# ── 範囲（R2）──


def test_cut_limits():
    entry = utc(2027, 1, 14, 9, 2)
    record = {"entries": [{"time": entry, "price": 100}], "exit": {"time": entry + 60 * DAY, "price": 100}}
    rows = series(entry - 300 * M5 - 2 * MIN, "5m", 20_000)
    got = bar_frames.cut(rows, record, "5m", 0.05)
    assert len(got) == bar_frames.MAX_FRAME_BARS
    assert sum(1 for r in got if r["time"] + M5 <= entry) == 200
    short = [r for r in rows if r["time"] >= entry - 20 * M5]
    assert bar_frames.cut(short, record, "5m", 0.05) == "noBars"  # 前が 19 本
    hole = [r for r in rows if not r["time"] <= entry < r["time"] + M5]
    assert bar_frames.cut(hole, record, "5m", 0.05) == "noBarAtTime"
    assert bar_frames.cut(rows, {**record, "entries": [{"time": entry, "price": 200}]}, "5m", 0.05) == "priceMismatch"


# ── 前の形の取引に足す（AC-1・AC-2・KEEP-1〜3）──


def attached(api, now, *, tf="5m", **kw):
    """前の版が付けた形: 5 分足だけ"""
    tid, entry = make(api, now, **kw)
    step = bars.TIMEFRAME_MS[tf]
    rows = series(entry - entry % step - 200 * step, tf, 263, lo=49_990, hi=50_010)
    assert api.put(f"/api/trades/{tid}/bars", A, bars_body(rows, tf)).status_code == 200
    return tid, entry


def frame(api, tid, tf, method="get"):
    res = getattr(api, method)(f"/api/trades/{tid}/bars{'-frames' if method == 'put' else ''}?timeframe={tf}", A)
    assert res.status_code == 200, res.get_json()
    return res.get_json()


def states(res):
    return {tf: f["state"] for tf, f in res["frames"].items()}


def test_old_document_gets_four_hours(chart_api, clock, up):  # noqa: F811
    tid, _ = attached(chart_api, clock())
    plain = chart_api.get(f"/api/trades/{tid}/bars", A).get_data()
    trade = chart_api.get(f"/api/trades/{tid}", A).get_data()
    export = set(chart_api.get("/api/export", A).get_json()["trades"][0])
    first = frame(chart_api, tid, "4h")
    assert first["timeframe"] == "5m"  # まだ無いので初めの 1 枚
    assert states(first) == {"5m": "saved", "15m": "ready", "1h": "ready", "4h": "ready", "1d": "ready"}
    assert up.requests == []  # 読むだけでは取りに行かない
    made = frame(chart_api, tid, "4h", "put")
    assert made["timeframe"] == "4h" and made["frames"]["4h"] == {"state": "saved"} and "tried" not in made
    assert len(up.requests) == 1
    assert frame(chart_api, tid, "4h") == made
    assert frame(chart_api, tid, "4h", "put") == made
    assert len(up.requests) == 1  # 保存したものは取り直さない
    # KEEP-1・KEEP-2: 時間足を指定しない応答・取引・書き出しは同じ
    assert chart_api.get(f"/api/trades/{tid}/bars", A).get_data() == plain
    assert chart_api.get(f"/api/trades/{tid}", A).get_data() == trade
    assert set(chart_api.get("/api/export", A).get_json()["trades"][0]) == export
    # KEEP-3
    assert chart_api.store.count(A, "barFrames") == 1
    assert chart_api.delete(f"/api/trades/{tid}", A).status_code == 204
    assert chart_api.store.count(A, "barFrames") == bars_count(chart_api, A) == 0


def test_missing_bars_are_remembered(chart_api, clock, up):  # noqa: F811
    """取れないと決まった理由は残し、次からは要求を送らない。取引を直したら取り直せる"""
    tid, entry = attached(chart_api, clock())
    up.reply = None
    up.first = clock()
    got = frame(chart_api, tid, "1h", "put")
    assert got["timeframe"] == "5m" and got["frames"]["1h"] == {"state": "none", "reason": "noBars"}
    frame(chart_api, tid, "1h", "put")
    assert len(up.requests) == 1
    body = chart_api.get(f"/api/trades/{tid}", A).get_json()["record"]
    body["entries"][0]["time"] = entry - MIN
    assert chart_api.put(f"/api/trades/{tid}", A, body).status_code == 200
    assert states(frame(chart_api, tid, "1h"))["1h"] == "ready"


def test_wrong_prices_are_not_saved(chart_api, clock, up):  # noqa: F811
    tid, _ = attached(chart_api, clock())
    up.price = 40_000.0
    assert frame(chart_api, tid, "15m", "put")["frames"]["15m"] == {"state": "none", "reason": "priceMismatch"}
    assert chart_api.store.count(A, "barFrames") == 0


def test_temporary_failure_can_be_tried_again(chart_api, clock, up):  # noqa: F811
    tid, _ = attached(chart_api, clock())
    before = json.dumps(chart_api.store.get_trade(A, tid), sort_keys=True)
    up.reply = TimeoutError()
    got = frame(chart_api, tid, "4h", "put")
    assert got["tried"] == "unavailable" and got["frames"]["4h"] == {"state": "ready"}
    assert json.dumps(chart_api.store.get_trade(A, tid), sort_keys=True) == before
    up.reply = None
    assert frame(chart_api, tid, "4h", "put")["timeframe"] == "4h"


def test_rate_limit_is_shared(chart_api, clock, up):  # noqa: F811
    """AC-10: 時間足の追加も、チャートを作る操作と同じ歯止めに数える"""
    tid, _ = attached(chart_api, clock())
    up.reply = TimeoutError()
    for _ in range(chart_make.USER_LIMIT):
        assert frame(chart_api, tid, "4h", "put")["tried"] == "unavailable"
    sent = len(up.requests)
    assert frame(chart_api, tid, "4h", "put")["tried"] == "busy"
    other, _ = make(chart_api, clock(), name="日経平均")
    assert press(chart_api, other)["barsRequest"]["tried"]["reason"] == "busy"
    assert len(up.requests) == sent


def test_edited_entry_out_of_range_is_not_saved_any_more(chart_api, clock, up):  # noqa: F811
    tid, entry = attached(chart_api, clock())
    frame(chart_api, tid, "15m", "put")
    body = chart_api.get(f"/api/trades/{tid}", A).get_json()["record"]
    body["entries"][0]["time"] = entry - 100 * DAY
    assert chart_api.put(f"/api/trades/{tid}", A, body).status_code == 200
    got = frame(chart_api, tid, "15m")
    assert got["timeframe"] == "5m" and got["frames"]["15m"]["state"] != "saved"


def test_trade_changed_while_fetching(chart_api, clock, up):  # noqa: F811
    tid, _ = attached(chart_api, clock())

    def edit():
        chart_api.store.users[A]["trades"][tid]["record"]["exit"]["price"] = 50_001.0

    up.on_call = edit
    assert frame(chart_api, tid, "4h", "put")["frames"]["4h"]["state"] == "ready"
    assert chart_api.store.count(A, "barFrames") == 0


@pytest.mark.parametrize("path,status", [
    ("bars?timeframe=30m", 400), ("bars?timeframe=4h&timeframe=1h", 400), ("bars?timeframe=", 400),
    ("bars?timeframe=4h", 404),
])  # fmt: skip
def test_bad_requests(chart_api, clock, up, path, status):  # noqa: F811
    tid, _ = make(chart_api, clock())
    assert chart_api.get(f"/api/trades/{tid}/{path}", A).status_code == status
    assert chart_api.put(f"/api/trades/{tid}/{path.replace('bars?', 'bars-frames?')}", A).status_code == status
    assert up.requests == []


def test_other_users_trade_is_not_found(chart_api, clock, up):  # noqa: F811
    tid, _ = attached(chart_api, clock())
    assert chart_api.get(f"/api/trades/{tid}/bars?timeframe=4h", "someoneElse").status_code == 404
    assert chart_api.put(f"/api/trades/{tid}/bars-frames?timeframe=4h", "someoneElse").status_code == 404
    assert up.requests == []


def test_unsupported_symbol_keeps_its_bars(chart_api, clock, up):  # noqa: F811
    """E2: 限月つきの先物。手元の道具で付けた足だけを見せ、ほかは理由"""
    tid, _ = attached(chart_api, clock(), name="日経225mini", inst={"productForm": "future"}, contractMonth="2027-03")
    got = frame(chart_api, tid, "4h", "put")
    assert got["timeframe"] == "5m" and got["frames"]["4h"] == {"state": "none", "reason": "noSymbol"}
    assert states(got)["5m"] == "saved" and up.requests == []


# ── 1 回の取得から組む取り出し元 ──


def test_bundle_fills_the_missing_frames(env):  # noqa: F811
    """前の形（5 分足だけ）の取引で 4 時間足を選ぶと、ほかの時間足も一緒に付く"""
    w = World(env, 40_000_000)
    entry = utc(2027, 1, 14, 14, 2)
    w.press("架空", entry, HOUR, 40_000.0)  # 記号が無い = 足なし
    rows = series(utc(2027, 1, 14, 14) - 200 * M5, "5m", 263, lo=39_999, hi=40_001)
    assert w.api.put(f"/api/trades/{w.tid}/bars", DA, bars_body(rows)).status_code == 200
    iid = w.api.get(f"/api/trades/{w.tid}", DA).get_json()["record"]["instrumentId"]
    w.store.users[DA]["instruments"][iid]["name"] = "NYダウ"
    got = w.api.put(f"/api/trades/{w.tid}/bars-frames?timeframe=4h", DA).get_json()
    assert got["timeframe"] == "4h" and set(states(got).values()) == {"saved"}
    assert w.bars("5m")["bars"] == rows  # 初めの 1 枚はそのまま
    sent = len(w.s3.paths)
    w.api.put(f"/api/trades/{w.tid}/bars-frames?timeframe=1d", DA)
    assert len(w.s3.paths) == sent


def test_unsupported_trades_stay_with_the_hand_tool(chart_api, clock, up):  # noqa: F811
    """KEEP-5: アプリで作れない取引は、手元の道具の対象に残る"""
    tid, _ = make(chart_api, clock(), name="架空指数X")
    press(chart_api, tid)
    assert [t for t, _ in targets(chart_api.store.list_trades(A)).items] == [tid]


def test_failures_are_forgotten_without_an_empty_mark():
    doc = {"record": {"entries": [{"time": jst(2027, 1, 14, 9)}]}, "barFrames": {"1h": {"reason": "noBars"}}}
    assert "barFrames" not in bar_frames.without_failures(doc)
