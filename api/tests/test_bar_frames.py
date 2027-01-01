"""当時の足の時間足を増やす（Issue #441・設計書 C131・ADR-0038）。値・時刻・取引はすべて架空。"""

import json
import random

import pytest
from helpers.bars import bars_body, bars_count, jst, series
from test_chart_dukascopy import A as DA
from test_chart_dukascopy import World, day_file, env, utc  # noqa: F401
from test_chart_make import DAY, HOUR, MIN, A, chart_api, make, press, up  # noqa: F401

from loss_note_api import bar_frames, bars, bars_write, chart_make
from loss_note_api import chart_dukascopy as d
from loss_note_api.bars_attach import slicing
from loss_note_api.bars_attach.plan import targets
from loss_note_api.chart_source import HyperliquidSource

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
    rows = series(entry - 500 * M5 - 2 * MIN, "5m", 20_000)
    got = bar_frames.cut(rows, record, "5m", 0.05)
    assert len(got) == bar_frames.MAX_FRAME_BARS
    assert sum(1 for r in got if r["time"] + M5 <= entry) == slicing.KEEP_BEFORE >= 300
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
    tid, _ = attached(chart_api, clock(), name="TOPIX先物", inst={"productForm": "future"}, contractMonth="2027-03")
    got = frame(chart_api, tid, "4h", "put")
    assert got["timeframe"] == "5m" and got["frames"]["4h"] == {"state": "none", "reason": "noSymbol"}
    assert states(got)["5m"] == "saved" and up.requests == []


def test_own_vi_bars_are_not_mixed_with_the_nikkei(chart_api, clock, up):  # noqa: F811
    """#469 の R5: 手元の道具で日経平均VI そのものの足が付いた取引。印は無く、日経 225 の時間足を足さない"""
    tid, _ = attached(chart_api, clock(), name="日経平均VI先物", inst={"productForm": "future"})
    assert "chartProxy" not in chart_api.get(f"/api/trades/{tid}", A).get_json()
    got = frame(chart_api, tid, "4h", "put")
    assert got["timeframe"] == "5m" and got["frames"]["4h"] == {"state": "none", "reason": "noSymbol"}
    assert frame(chart_api, tid, "4h")["frames"] == got["frames"] and up.requests == []


# ── 1 回の取得から組む取り出し元 ──


def test_bundle_fills_the_missing_frames(env):  # noqa: F811
    """前の形（5 分足だけ）の取引で 4 時間足を選ぶと、短い時間足も一緒に付く。日足は選んだときに別に取る（#482）"""
    w = World(env, 40_000_000)
    entry = utc(2027, 1, 14, 14, 2)
    w.press("架空", entry, HOUR, 40_000.0)  # 記号が無い = 足なし
    rows = series(utc(2027, 1, 14, 14) - 200 * M5, "5m", 263, lo=39_999, hi=40_001)
    assert w.api.put(f"/api/trades/{w.tid}/bars", DA, bars_body(rows)).status_code == 200
    iid = w.api.get(f"/api/trades/{w.tid}", DA).get_json()["record"]["instrumentId"]
    w.store.users[DA]["instruments"][iid]["name"] = "NYダウ"
    got = w.api.put(f"/api/trades/{w.tid}/bars-frames?timeframe=4h", DA).get_json()
    assert got["timeframe"] == "4h"
    assert states(got) == {"5m": "saved", "15m": "saved", "1h": "saved", "4h": "saved", "1d": "ready"}
    assert w.bars("5m")["bars"] == rows  # 初めの 1 枚はそのまま
    sent = len(w.s3.paths)
    assert pick(w, "15m")["timeframe"] == "15m" and len(w.s3.paths) == sent
    assert pick(w, "1d")["timeframe"] == "1d"
    more = w.s3.paths[sent:]
    # 終わった月は 1 時間足、1 月は決済の後のまだ取っていない日だけ（1 分足の月のファイルは取らない）
    hours = [p for p in more if p.endswith("/BID_candles_hour_1.bi5")]
    assert 14 <= len(hours) <= 17 and all("/2027/00/" in p for p in more if p not in hours) and len(more) <= 30
    assert pick(w, "1d")["timeframe"] == "1d" and len(w.s3.paths) == sent + len(more)


def test_unsupported_trades_stay_with_the_hand_tool(chart_api, clock, up):  # noqa: F811
    """KEEP-5: アプリで作れない取引は、手元の道具の対象に残る"""
    tid, _ = make(chart_api, clock(), name="架空指数X")
    press(chart_api, tid)
    assert [t for t, _ in targets(chart_api.store.list_trades(A)).items] == [tid]


def test_failures_are_forgotten_without_an_empty_mark():
    doc = {"record": {"entries": [{"time": jst(2027, 1, 14, 9)}]}, "barFrames": {"1h": {"reason": "noBars"}}}
    assert "barFrames" not in bar_frames.without_failures(doc)


# ── 保存先（記憶とエミュレーターの Firestore の両方）──


def test_frames_in_both_stores(api, clock):
    """時間足の文書: 足す・読む・ほかの利用者から読めない・付け直し・切り戻し・取引の削除で消える（KEEP-1〜3）"""
    now = clock()

    def fresh():
        tid, entry = make(api, now, name=f"架空{random.random()}")
        step = bars.TIMEFRAME_MS["5m"]
        base = bars_body(series(entry - entry % step - 200 * step, "5m", 263, lo=49_990, hi=50_010), "5m")
        assert api.put(f"/api/trades/{tid}/bars", A, base).status_code == 200
        step = bars.TIMEFRAME_MS["4h"]
        more = bars_body(series(entry - entry % step - 60 * step, "4h", 61, lo=49_990, hi=50_010), "4h")
        bars_write.put_frames(api.store, A, tid, api.store.get_trade(A, tid), [more], {"1d": "noBars"},
                              {"1d": ("架空",)}, clock)  # fmt: skip
        return tid, base, more

    def stored(tid):
        return api.store.get_bar_frame(A, tid, "4h")

    tid, base, more = fresh()
    got = frame(api, tid, "4h")
    assert got["timeframe"] == "4h" and got["bars"] == more["bars"]
    assert frame(api, tid, "5m")["bars"] == base["bars"]
    assert api.store.get_trade(A, tid)["barFrames"]["1d"]["sources"] == ["架空"]
    assert api.store.get_bar_frame("someoneElse", tid, "4h") is None
    assert api.get(f"/api/trades/{tid}/bars?timeframe=4h", "someoneElse").status_code == 404
    # 取引の削除
    assert api.delete(f"/api/trades/{tid}", A).status_code == 204
    assert stored(tid) is None and api.store.get_bars(A, tid) is None
    # 付け直し（値の違う足）: 前の足から作った時間足は残らない
    tid, base, _ = fresh()
    assert api.put(f"/api/trades/{tid}/bars", A, base).status_code == 200
    assert stored(tid) is None and "barFrames" not in api.store.get_trade(A, tid)
    # 付け直しと同時に付けた時間足は残る
    tid, base, more = fresh()
    bars_write.put(api.store, A, tid, base, clock, frames=[more])
    assert stored(tid) is not None and set(api.store.get_trade(A, tid)["barFrames"]) == {"4h"}
    # 管理用の道具の切り戻し
    assert bars_write.remove(api.store, A, tid, api.store.get_trade(A, tid)["bars"], clock) == "removed"
    assert stored(tid) is None and "barFrames" not in api.store.get_trade(A, tid)


# ── 取得の数と、取れない理由（#441 のレビュー）──


def test_failure_of_a_saved_frame_is_remembered(chart_api, clock, up):  # noqa: F811
    """N5: 保存した時間足が、取引を直して範囲の外に出た。取り直せなければ理由を覚え、文書は後で消せる"""
    tid, entry = attached(chart_api, clock())
    frame(chart_api, tid, "15m", "put")
    body = chart_api.get(f"/api/trades/{tid}", A).get_json()["record"]
    body["entries"][0]["time"] = entry - 20 * DAY
    assert chart_api.put(f"/api/trades/{tid}", A, body).status_code == 200
    up.price = 40_000.0
    sent = len(up.requests)
    for _ in range(3):
        got = frame(chart_api, tid, "15m", "put")
        assert got["frames"]["15m"] == {"state": "none", "reason": "priceMismatch"}
    assert len(up.requests) == sent + 1
    body["entries"][0]["time"] = entry  # 戻せば、保存したものがそのまま見える
    assert chart_api.put(f"/api/trades/{tid}", A, body).status_code == 200
    assert frame(chart_api, tid, "15m")["timeframe"] == "15m"
    assert chart_api.delete(f"/api/trades/{tid}", A).status_code == 204
    assert chart_api.store.count(A, "barFrames") == 0


def test_same_frame_is_fetched_once(chart_api, clock, up):  # noqa: F811
    """N2: 取っている間の同じ要求は busy で返り、頼み直すと保存したものが返る"""
    tid, _ = attached(chart_api, clock())
    inner = []

    def again():
        up.on_call = None
        inner.append(frame(chart_api, tid, "4h", "put"))

    up.on_call = again
    assert frame(chart_api, tid, "4h", "put")["timeframe"] == "4h"
    assert inner[0]["tried"] == "busy" and len(up.requests) == 1
    assert frame(chart_api, tid, "4h", "put")["timeframe"] == "4h" and len(up.requests) == 1


def test_saved_while_waiting_is_not_fetched_again(chart_api, clock, up):  # noqa: F811
    """N2: 古い文書を持って歯止めを通っても、読み直して取らない"""
    tid, _ = attached(chart_api, clock())
    old = chart_api.store.get_trade(A, tid)
    frame(chart_api, tid, "4h", "put")
    sources = (HyperliquidSource(open_fn=up.open),)
    doc, tried = chart_make.make_frame(chart_api.store, sources, chart_make.Limiter(), A, tid, old, "4h", clock)
    assert tried is None and bar_frames.place_of(doc, "4h") == "frame" and len(up.requests) == 1


def test_limiter_jobs():
    lim = chart_make.Limiter()
    assert lim.enter("u", ("u", "t")) and not lim.enter("u", ("u", "t")) and lim.enter("u", ("u", "x"))
    lim.leave(("u", "t"))
    assert lim.enter("u", ("u", "t"))


def old_dow(w, entry, hold):
    """前の形（初めの 1 枚は足なしの銘柄で付けた 1 時間足）の NY ダウの取引"""
    w.press("架空", entry, hold, 40_000.0)
    rows = series(entry - entry % HOUR - 200 * HOUR, "1h", 263, lo=39_999, hi=40_001)
    assert w.api.put(f"/api/trades/{w.tid}/bars", DA, bars_body(rows, "1h")).status_code == 200
    iid = w.api.get(f"/api/trades/{w.tid}", DA).get_json()["record"]["instrumentId"]
    w.store.users[DA]["instruments"][iid]["name"] = "NYダウ"


def pick(w, tf):
    return w.api.put(f"/api/trades/{w.tid}/bars-frames?timeframe={tf}", DA).get_json()


def test_assembled_frames_are_kept(env):  # noqa: F811
    """N3: エントリーの 5 分足だけ無い日。組めた 15分・1時間・4時間足は保存し、選んでも取り直さない"""
    w = World(env, 40_000_000)
    entry = utc(2027, 1, 14, 14, 2)
    old_dow(w, entry, HOUR)
    first = utc(2027, 1, 14)
    quiet = {i: (i * 60, 40_000_000, 40_000_000, 39_999_980, 40_000_020, 0.0) for i in range(14 * 60, 14 * 60 + 5)}
    w.s3.cache["/USA30IDXUSD/2027/00/14/BID_candles_min_1.bi5"] = day_file(first, 40_000_000, over=quiet)
    got = pick(w, "5m")
    assert got["frames"]["5m"] == {"state": "none", "reason": "noBarAtTime"}
    assert {tf: s for tf, s in states(got).items() if tf != "5m"} == {
        "15m": "saved", "1h": "saved", "4h": "saved", "1d": "ready"}  # fmt: skip
    w.duka._cache = d.FileCache()
    sent = len(w.s3.paths)
    assert pick(w, "15m")["timeframe"] == "15m" and len(w.s3.paths) == sent


def test_wrong_prices_keep_nothing(env):  # noqa: F811
    """値の違う物なら、値幅の広い時間足だけが付くこともない"""
    w = World(env, 30_000_000)
    old_dow(w, utc(2027, 1, 14, 14, 2), HOUR)
    assert pick(w, "1d")["frames"]["1d"] == {"state": "none", "reason": "priceMismatch"}
    assert w.store.count(DA, "barFrames") == 0


@pytest.mark.parametrize("tf,most", [("5m", 10), ("15m", 12)])
def test_long_hold_fetches_only_what_it_uses(env, tf, most):  # noqa: F811
    """N4: 保有 84 日。まとめて取っても組めない時間足は、その範囲だけを取る"""
    w = World(env, 40_000_000)
    old_dow(w, utc(2026, 10, 14, 14, 2), 84 * DAY)
    assert pick(w, tf)["timeframe"] == tf
    assert len(w.s3.paths) <= most


# ── 日足の長さ（#482・C147）──


def before(got, entry) -> int:
    return slicing.bars_before(got["bars"], entry)


@pytest.mark.parametrize("now", [utc(2027, 1, 29, 3), utc(2027, 2, 2, 3), utc(2027, 3, 1, 3)])
def test_daily_bars_reach_the_indicators(env, now):  # noqa: F811
    """日足は 1 年以上前から: 移動平均 75 本・一目均衡表 77 本の線が、イン・決済の所に出る"""
    w = World(env, 40_000_000)
    w.now = now
    entry = utc(2027, 1, 14, 14, 2)
    w.press("NYダウ", entry, HOUR, 40_000.0)
    got = pick(w, "1d")
    assert got["timeframe"] == "1d" and got["source"] == "Dukascopy"
    assert before(got, entry) >= 300
    times = [r["time"] for r in got["bars"]]
    assert times == sorted(set(times)) and {t % DAY for t in times} == {0}
    assert {(r["open"], r["high"], r["low"], r["close"]) for r in got["bars"]} == {
        (40_000.0, 40_000.02, 39_999.98, 40_000.0)}  # fmt: skip


class Young:
    """始まったばかりの記号: 直近 count 本だけ"""

    name, available_bars, bundles = "Hyperliquid", 4_990, False

    def __init__(self, count):
        self.count, self.symbol_for = count, lambda *_: d.SYMBOLS["dow"]

    def session(self):
        return self

    def available_until(self, now):
        return now

    def fetch(self, coin, tf, start, end, deadline, need=None):
        first = need[0] - need[0] % DAY - self.count * DAY
        return series(max(start, first), tf, (end - max(start, first)) // DAY + 1, lo=39_999, hi=40_001)


@pytest.mark.parametrize("count,failing,source", [
    (30, False, "Dukascopy"), (150, False, "Hyperliquid"), (30, True, None)])  # fmt: skip
def test_a_young_symbol_does_not_leave_a_short_daily(env, count, failing, source):  # noqa: F811
    """前の足が足りない取り出し元で決めない。次が一時の失敗なら短い足を残さず、押し直せる"""
    w = World(env, 40_000_000)
    entry = utc(2027, 1, 14, 14, 2)
    old_dow(w, entry, HOUR)
    if failing:
        w.creds.fail = "sts"
    limiter = chart_make.Limiter()

    def go():
        doc = w.store.get_trade(DA, w.tid)
        return chart_make.make_frame(w.store, (Young(count), w.duka), limiter, DA, w.tid, doc, "1d", lambda: w.now)

    doc, tried = go()
    if source is None:
        assert tried == "unavailable" and bar_frames.place_of(doc, "1d") is None
        w.creds.fail = None
        doc, tried = go()
        source = "Dukascopy"
    assert tried is None and w.bars("1d")["source"] == source


def test_a_short_daily_is_kept_when_nothing_longer_exists(env):  # noqa: F811
    w = World(env, 40_000_000)
    old_dow(w, utc(2027, 1, 14, 14, 2), HOUR)
    doc = w.store.get_trade(DA, w.tid)
    doc, tried = chart_make.make_frame(w.store, (Young(30),), chart_make.Limiter(), DA, w.tid, doc, "1d", lambda: w.now)
    assert tried is None and bar_frames.place_of(doc, "1d") == "frame"


def test_the_longer_source_wins_in_either_order(env):  # noqa: F811
    w = World(env, 40_000_000)
    entry = utc(2027, 1, 14, 14, 2)
    old_dow(w, entry, HOUR)
    first, second = Young(60), Young(30)
    second.name = "架空"
    doc = w.store.get_trade(DA, w.tid)
    chart_make.make_frame(w.store, (first, second), chart_make.Limiter(), DA, w.tid, doc, "1d", lambda: w.now)
    assert w.bars("1d")["source"] == "Hyperliquid" and before(w.bars("1d"), entry) >= 60


def wrong_thing(w, entry):
    """エントリーのころは 2.5% 違い、同じ日の夜だけ値の合う物"""
    w.s3.price = 39_000_000
    first = entry - entry % DAY
    late = {i: (i * 60, 40_100_000, 40_100_000, 40_099_980, 40_100_020, 0.5) for i in range(20 * 60, 24 * 60)}
    path = "/USA30IDXUSD/2027/00/14/BID_candles_min_1.bi5"
    w.s3.cache[path] = day_file(first, 39_000_000, over=late)


@pytest.mark.parametrize("hold", [HOUR, 10 * DAY])
def test_a_wide_day_does_not_hide_a_wrong_price(env, hold):  # noqa: F811
    """日足だけを選んでも、短い足で価格を照らす"""
    w = World(env, 40_000_000)
    entry = utc(2027, 1, 14, 14, 2)
    old_dow(w, entry, hold)
    wrong_thing(w, entry)
    assert pick(w, "1d")["frames"]["1d"] == {"state": "none", "reason": "priceMismatch"}
    assert w.store.count(DA, "barFrames") == 0


def test_long_holds_compare_prices_with_four_hours():
    """日足に合う長い保有は、まとめて組んだ中でいちばん長い 4 時間足で見る"""
    t = utc(2026, 12, 1)
    record = {"entries": [{"time": t, "price": 1}], "exit": {"time": t + 40 * DAY, "price": 1}}
    by_tf = {"1h": [], "4h": []}
    assert chart_make._wrong_prices(record, by_tf, {"4h": "priceMismatch"})
    assert not chart_make._wrong_prices(record, by_tf, {"1h": "priceMismatch"})


@pytest.mark.parametrize("hold", [400, 1_500])
def test_daily_for_long_holds(env, hold):  # noqa: F811
    w = World(env, 40_000_000)
    entry = utc(2027, 1, 14, 14, 2) - hold * DAY
    entry -= {5: 1, 6: 2}.get((entry // DAY + 3) % 7, 0) * DAY
    old_dow(w, entry, hold * DAY)
    got = pick(w, "1d")
    assert got["timeframe"] == "1d" and before(got, entry) >= 300
    assert len(w.s3.paths) > d.MAX_FILES


def test_a_quiet_four_hours_falls_back_to_the_day(env):  # noqa: F811
    """インの 4 時間足だけ無い取引も、日足のチャートは付く"""
    w = World(env, 40_000_000)
    quiet = {i: (i * 60, 40_000_000, 40_000_000, 39_999_980, 40_000_020, 0.0) for i in range(12 * 60, 16 * 60)}
    w.s3.cache["/USA30IDXUSD/2027/00/14/BID_candles_min_1.bi5"] = day_file(utc(2027, 1, 14), 40_000_000, over=quiet)
    entry = utc(2027, 1, 14, 14, 2)
    res = w.press("NYダウ", entry, HOUR, 40_000.0)
    assert res["bars"]["timeframe"] == "1d" and before(w.bars(), entry) >= 300


def test_sources_are_kept_for_each_timeframe(env):  # noqa: F811
    """N8: 4 時間足を 2 つの取り出し元で試し、5 分足はまとめて取った側だけが試した"""
    w = World(env, 40_000_000)
    entry = utc(2027, 1, 14, 14, 2)
    old_dow(w, entry, HOUR)
    w.s3.price = 30_000_000
    w.hyper.symbol_for = lambda *_: d.SYMBOLS["dow"]  # 値の合わない足を返す
    pick(w, "4h")
    marks = w.store.get_trade(DA, w.tid)["barFrames"]
    assert marks["4h"]["sources"] == ["Hyperliquid", "Dukascopy"]
    assert marks["5m"]["sources"] == ["Dukascopy"]


@pytest.mark.parametrize("tf", ["30m", "1m", "1w", "1h"])
def test_short_bars_are_compared_for_every_recorded_timeframe(env, tf):  # noqa: F811
    """N10: 記録の時間足が梯子に無くても、短い足で価格を照らす（日の途中だけ値の合う長い足で付けない）"""
    w = World(env, 40_000_000)
    entry = utc(2027, 1, 14, 14, 2)
    wide = {i: (i * 60, 40_000_000, 40_000_000, 39_000_000, 41_000_000, 1.0) for i in range(12 * 60, 13 * 60)}
    w.s3.cache["/USA30IDXUSD/2027/00/14/BID_candles_min_1.bi5"] = day_file(utc(2027, 1, 14), 40_000_000, over=wide)
    res = w.press("NYダウ", entry, HOUR, 39_500.0, timeframe=tf)
    assert res["barsRequest"]["tried"]["reason"] == "priceMismatch"


# ── 消えていく時間足を先に保存する（#507・C161）──


def keep(api, tid, user=A):
    return api.put(f"/api/trades/{tid}/bars-keep", user)


def test_keep_saves_only_the_frames_that_will_fade(chart_api, clock, up):  # noqa: F811
    """10 日前の取引: 5分・15分・1時間は 1 年以内に取れなくなるので保存する。4時間・日足は選んだときに取れる"""
    tid, _ = make(chart_api, clock(), ago=10 * DAY)
    press(chart_api, tid)
    short = ("5m", "15m", "1h")
    first = states(frame(chart_api, tid, "4h"))
    assert first == {**dict.fromkeys(short, "ready"), "4h": "saved", "1d": "ready"}
    before = chart_api.get(f"/api/trades/{tid}", A).get_json()
    res = keep(chart_api, tid)
    assert res.status_code == 200 and res.get_json() == {"more": False}
    assert states(frame(chart_api, tid, "4h")) == {**first, **dict.fromkeys(short, "saved")}
    assert chart_api.get(f"/api/trades/{tid}", A).get_json() == before  # 取引の応答は変わらない（KEEP）


def test_keep_waits_for_the_bars_after_the_exit(chart_api, clock, up):  # noqa: F811
    """決済から 1 日の取引の 1時間足は、決済の後の足がそろうまで保存しない"""
    tid, _ = make(chart_api, clock(), ago=1 * DAY)
    press(chart_api, tid)
    assert keep(chart_api, tid).get_json() == {"more": False}
    got = states(frame(chart_api, tid, "4h"))
    assert (got["5m"], got["15m"], got["1h"]) == ("saved", "saved", "ready")


def test_keep_leaves_room_for_manual_presses(chart_api, clock, up, monkeypatch):  # noqa: F811
    monkeypatch.setattr(chart_make, "KEEP_WITHIN", 2)  # チャートを作った 1 回 + 1 本
    tid, _ = make(chart_api, clock(), ago=10 * DAY)
    press(chart_api, tid)
    assert keep(chart_api, tid).get_json() == {"more": True}
    got = states(frame(chart_api, tid, "4h"))
    assert (got["5m"], got["15m"]) == ("saved", "ready")
    assert frame(chart_api, tid, "15m", "put")["frames"]["15m"]["state"] == "saved"  # 手で選んだ分は通る


def test_keep_without_chart_or_owner(chart_api, clock, up):  # noqa: F811
    tid, _ = make(chart_api, clock(), ago=10 * DAY)
    assert keep(chart_api, tid).status_code == 404  # まだチャートが無い
    press(chart_api, tid)
    assert keep(chart_api, tid, "keepUserB").status_code == 404
    assert states(frame(chart_api, tid, "4h"))["5m"] == "ready"
