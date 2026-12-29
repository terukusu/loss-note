"""足を付ける道具の足の置き場（Issue #410・設計書 4.9 の R6・C119・ADR-0035 の追記）: 作業ディレクトリをまたいで
取った足を使い回す・覆っていない側だけを頼む・確定していない決済の足・食い違い・失敗の応答・壊れた置き場・
エミュレーターと本番で同じ置き場・覆う範囲の性質。例 #1〜#12・AC-1〜AC-7 に対応する。

保存先は記憶の保存先を差し込む（エミュレーター・本番に触れない）。値・時刻・記号はすべて架空（時刻は日本時間、
頼みの窓の日付は UTC）。記号は形だけ（実際の足は使わない）。
"""

import json
import os
import random
from datetime import UTC, datetime

from helpers.bars import jst
from helpers.memory_store import MemoryStore
from helpers.ohlcv import NIKKEI_FUTURE, continuous, page, pending_doc, response_columns

from loss_note_api import bars
from loss_note_api.bars_attach import coverage, plan
from loss_note_api.bars_attach.__main__ import Deps, main

A = "cacheUserA"
SYM = "OSE:NK225MH2027"  # 日経 225 mini・限月 2027-03 の記号（形だけ）
M5 = 5 * 60_000
EMU_ENV = {"FIRESTORE_EMULATOR_HOST": "127.0.0.1:1", "GOOGLE_CLOUD_PROJECT": "demo-example"}
PROD_ENV = {"GOOGLE_CLOUD_PROJECT": "example-project"}
FETCHED = jst(2027, 2, 1, 9, 0)  # 置き場の応答を取った時刻（例 #1）


def utc(y: int, mo: int, d: int, h: int = 0, mi: int = 0) -> int:
    return int(datetime(y, mo, d, h, mi, tzinfo=UTC).timestamp() * 1000)


# 架空の 5 分足（2027-01-08 0 時 〜 01-28 0 時 UTC・切れ目なし）。どの応答もこの切り出し（値が食い違わない）
BASE = continuous(utc(2027, 1, 8), "5m", 20 * 288, seed=4, lo=49_980, hi=50_000)
# 例 #1 の置き場の応答: 2027-01-10 0 時 〜 2027-01-27 0 時（UTC）
CACHE_ROWS = BASE[2 * 288 : 19 * 288]
WINDOW = {"date_from": "2027-01-10", "date_to": "2027-01-27"}

T1 = (jst(2027, 1, 20, 10, 5), jst(2027, 1, 20, 11, 20))  # 例 #1: 置き場が覆う
T2 = (jst(2027, 1, 10, 10, 5), jst(2027, 1, 10, 11, 20))  # 例 #2: 置き場の古い端より前に 200 本が要る
T3 = (jst(2027, 1, 26, 10, 5), jst(2027, 1, 27, 10, 0))  # 例 #3: 置き場の新しい端をまたいで決済


class Out:
    def __init__(self):
        self.lines: list[str] = []

    def __call__(self, line: str) -> None:
        self.lines.append(line)

    @property
    def text(self) -> str:
        return "\n".join(self.lines)


def make_deps(store, tmp_path, *, now: int = jst(2027, 2, 5, 10), **kw) -> tuple[Deps, Out]:
    out = Out()
    deps = Deps(make_store=lambda target, project: store, tool_results_root=tmp_path / "projects",
                clock=lambda: now, out=out, **kw)  # fmt: skip
    return deps, out


def stored_trade(entry: int, exit_: int, **over) -> dict:
    return {"record": {"status": "closed", "source": "statement", "pendingReview": True, "instrumentId": "I1",
                       "side": "L", "contractMonth": "2027-03", "entries": [{"price": 49_990, "quantity": 1,
                                                                             "time": entry}],
                       "exit": {"time": exit_, "price": 49_990}, **over},
            "snapshot": {"instrument": {"priceCurrency": "JPY", "productForm": "future"}},
            "schemaVersion": 3, "createdAt": 1, "updatedAt": 1}  # fmt: skip


def seed(**trades) -> MemoryStore:
    store = MemoryStore()
    store.users[A] = {"instruments": {"I1": {**NIKKEI_FUTURE, "nameKey": "日経225mini"}},
                      "trades": {tid: stored_trade(*t) if isinstance(t, tuple) else t
                                 for tid, t in trades.items()}}  # fmt: skip
    return store


def tool_file(tmp_path, name: str, obj, at: int = FETCHED) -> str:
    d = tmp_path / "projects" / "proj" / "session" / "tool-results"
    d.mkdir(parents=True, exist_ok=True)
    p = d / f"mcp-claude_ai_TradingView-mcp-tv-get-ohlcv-{name}.txt"
    p.write_text(json.dumps(obj), encoding="utf-8")
    os.utime(p, (at / 1000, at / 1000))  # 取った時刻 = ファイルの更新時刻
    return str(p)


def base(tmp_path, w: str, *extra) -> list[str]:
    return ["--target", "emulator", "--uid", A, "--dir", str(tmp_path / w), *extra]


def seed_cache(tmp_path, w: str, rows: list[dict], window: dict, *, at: int = FETCHED, name: str = "a",
               response: dict | None = None) -> None:  # fmt: skip
    """前の回: 作業ディレクトリ w の頼み（window の窓）で応答を取り、--cache を付けて取り込んだ"""
    d = tmp_path / w
    d.mkdir(parents=True, exist_ok=True)
    (d / "requests.json").write_text(json.dumps([{"symbol": SYM, "timeframe": "5m", "interval": "5m", **window,
                                                  "count": 8000, "format": "columns"}]))  # fmt: skip
    deps, _ = make_deps(MemoryStore(), tmp_path)
    obj = response if response is not None else response_columns(SYM, "5m", rows)
    f = tool_file(tmp_path, name, obj, at)
    assert main(["ingest", *base(tmp_path, w, "--cache", str(tmp_path / "cache")), f], EMU_ENV, deps) == 0


def requests_of(tmp_path, w: str) -> list[dict]:
    return json.loads((tmp_path / w / "requests.json").read_text())


def cache_args(tmp_path) -> list[str]:
    return ["--cache", str(tmp_path / "cache")]


# ══ AC-1 例 #1・#4 ══════════════════════════════


def test_cache_reused_across_workdirs_e1(tmp_path):
    seed_cache(tmp_path, "w1", CACHE_ROWS, WINDOW)
    index = json.loads((tmp_path / "cache" / "pages.json").read_text())
    assert len(index) == 1 and (index[0]["dateFrom"], index[0]["dateTo"]) == ("2027-01-10", "2027-01-27")
    # 置き場の置き場所は 700・ファイルは 600
    assert oct((tmp_path / "cache").stat().st_mode & 0o777) == "0o700"
    assert oct((tmp_path / "cache" / "raw" / index[0]["file"]).stat().st_mode & 0o777) == "0o600"
    assert oct((tmp_path / "cache" / "pages.json").stat().st_mode & 0o777) == "0o600"

    store = seed(T1=T1)
    deps, out = make_deps(store, tmp_path)
    assert main(["plan", *base(tmp_path, "w2", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    assert requests_of(tmp_path, "w2") == []
    assert "置き場の応答 1 件・食い違った応答 0 件（使わない）・読めない置き場の応答 0 件" in out.text
    assert main(["attach", *base(tmp_path, "w2", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    assert "付ける 1 件" in out.text and "和の検算 合う" in out.text
    got = store.users[A]["trades"]["T1"]["bars"]

    # 同じ応答をその回で取り込んだ場合（置き場なし）と同じ足
    other = seed(T1=T1)
    deps3, _ = make_deps(other, tmp_path)
    assert main(["plan", *base(tmp_path, "w3")], EMU_ENV, deps3) == 0
    f = tool_file(tmp_path, "same", response_columns(SYM, "5m", CACHE_ROWS))
    assert main(["ingest", *base(tmp_path, "w3"), f], EMU_ENV, deps3) == 0
    assert main(["attach", *base(tmp_path, "w3")], EMU_ENV, deps3) == 0
    want = other.users[A]["trades"]["T1"]["bars"]
    assert (got["count"], got["firstTime"], got["lastTime"], got["timeframe"]) == (
        want["count"], want["firstTime"], want["lastTime"], want["timeframe"])  # fmt: skip
    assert got["count"] == 516  # 前 450 本 + 保有 16 本 + 後 50 本
    # KEEP-4: 出力は件数だけ（取引の ID・記号・価格を出さない）
    assert "T1" not in out.text and SYM not in out.text and "49990" not in out.text and "49,990" not in out.text


def test_cache_partial_e4(tmp_path):
    seed_cache(tmp_path, "w1", CACHE_ROWS, WINDOW)
    deps, out = make_deps(seed(T1=T1, T2=T2), tmp_path)
    assert main(["plan", *base(tmp_path, "w2", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    reqs = requests_of(tmp_path, "w2")
    assert [(r["date_from"], r["date_to"]) for r in reqs] == [("2027-01-08", "2027-01-11")]
    plans = {p["tradeId"]: p["status"] for p in json.loads((tmp_path / "w2" / "plan.json").read_text())}
    assert plans == {"T1": "ready", "T2": "fetch"}


# ══ AC-2 例 #2・#3（純関数）══════════════════════════════


def _doc(entry: int, exit_: int, **over) -> dict:
    return pending_doc(NIKKEI_FUTURE, [{"price": 49_990, "quantity": 1, "time": entry}],
                       {"time": exit_, "price": 49_990}, contractMonth="2027-03", **over)  # fmt: skip


def _cache_groups():
    return plan.build_groups([page(SYM, "5m", CACHE_ROWS, FETCHED, **WINDOW)])


def test_cache_clips_older_e2():
    """例 #2: 取引の窓の古い端（2027-01-10 01:05 UTC − 1,000 分 − 1 日 = 2027-01-08 08:25 UTC → 01-08）〜
    置き場の古い端（01-10 0 時 UTC）の翌日（01-11）"""
    doc = _doc(*T2)
    r = plan.resolve(doc, NIKKEI_FUTURE, {}, _cache_groups(), now=jst(2027, 2, 5))
    assert (r.status, r.date_from, r.date_to) == ("fetch", None, "2027-01-11")
    reqs = plan.requests([("t2", doc)], {"t2": r})
    assert [(q["date_from"], q["date_to"]) for q in reqs] == [("2027-01-08", "2027-01-11")]
    assert (reqs[0]["count"], reqs[0]["format"], reqs[0]["interval"]) == (8000, "columns", "5m")


def test_cache_clips_newer_e3():
    """例 #3: 置き場の新しい端（01-27 0 時 UTC）の前日（01-26）〜 取引の窓の新しい端
    （決済 2027-01-27 01:00 UTC + 250 分 + 1 日 = 2027-01-28 05:10 UTC → 01-28）。時間足は取引の 5m"""
    doc = _doc(*T3, timeframe="5m")
    r = plan.resolve(doc, NIKKEI_FUTURE, {}, _cache_groups(), now=jst(2027, 2, 5))
    assert (r.status, r.date_from, r.date_to) == ("fetch", "2027-01-26", None)
    reqs = plan.requests([("t3", doc)], {"t3": r})
    assert [(q["date_from"], q["date_to"]) for q in reqs] == [("2027-01-26", "2027-01-28")]


def test_clipped_windows_merge_one_request_per_key():
    """同じ (記号, 時間足) の切った窓が 2 つ → 古い端の最小 〜 新しい端の最大の 1 件"""
    d2, d3 = _doc(*T2), _doc(*T3, timeframe="5m")
    g = _cache_groups()
    res = {"t2": plan.resolve(d2, NIKKEI_FUTURE, {}, g), "t3": plan.resolve(d3, NIKKEI_FUTURE, {}, g)}
    reqs = plan.requests([("t2", d2), ("t3", d3)], res)
    assert [(q["date_from"], q["date_to"]) for q in reqs] == [("2027-01-08", "2027-01-28")]


def test_fetched_clip_fills_gap_and_becomes_ready():
    """切った窓で取った応答は置き場の範囲とつながり、取引は ready になる（例 #2・#3 の次の回）"""
    d2, d3 = _doc(*T2), _doc(*T3, timeframe="5m")
    older = page(SYM, "5m", BASE[: 3 * 288], jst(2027, 2, 5, 10), date_from="2027-01-08", date_to="2027-01-11")
    newer = page(SYM, "5m", BASE[18 * 288 :], jst(2027, 2, 5, 10), date_from="2027-01-26", date_to="2027-01-28")
    g = plan.build_groups([page(SYM, "5m", CACHE_ROWS, FETCHED, **WINDOW), older, newer])
    assert len(g[(SYM, "5m")].segments) == 1
    assert plan.resolve(d2, NIKKEI_FUTURE, {}, g).status == "ready"
    assert plan.resolve(d3, NIKKEI_FUTURE, {}, g).status == "ready"


def test_trade_outside_cache_gets_full_window():
    """置き場と重ならない取引は取引の窓のまま（今と同じ頼み）"""
    far = _doc(jst(2027, 3, 1, 10, 5), jst(2027, 3, 1, 11, 20))
    r = plan.resolve(far, NIKKEI_FUTURE, {}, _cache_groups(), now=jst(2027, 3, 5))
    assert (r.status, r.date_from, r.date_to) == ("fetch", None, None)
    assert plan.requests([("f", far)], {"f": r}) == plan.requests([("f", far)], {"f": plan.resolve(
        far, NIKKEI_FUTURE, {}, {})})  # fmt: skip


def test_chain_extends_next_page_to_previous_oldest():
    """次のページ（date_to = 前の応答の next_date_to）の応答は、新しい端を前の応答の古い端まで伸ばす"""
    p_rows = CACHE_ROWS[10 * 288:]  # 01-20 0 時から
    p = page(SYM, "5m", p_rows, FETCHED, has_more=True, next_date_to="2027-01-20", **{"date_from": "2027-01-08",
                                                                                     "date_to": "2027-01-27"})
    q = page(SYM, "5m", CACHE_ROWS[: 10 * 288 + 6], FETCHED + 60_000, date_from="2027-01-08", date_to="2027-01-20")
    segs = coverage.segments([p, q], "5m")
    assert len(segs) == 1 and segs[0].lo == utc(2027, 1, 8) and segs[0].hi == utc(2027, 1, 27)
    # 前の応答より前に取った応答は伸ばさない（鎖にならない）
    q_old = page(SYM, "5m", CACHE_ROWS[: 10 * 288 - 12], FETCHED - 60_000, date_from="2027-01-08",
                 date_to="2027-01-19")  # fmt: skip
    assert len(coverage.segments([p, q_old], "5m")) == 2


# ══ AC-3 例 #5 ══════════════════════════════


def test_unclosed_exit_bar_waits_e5(tmp_path):
    rows = continuous(utc(2027, 1, 30), "5m", 577, seed=4, lo=49_980, hi=50_000)  # 最後の足 = 02-01 09:00 JST
    seed_cache(tmp_path, "w1", rows, {"date_from": "2027-01-30", "date_to": "2027-02-02"}, at=jst(2027, 2, 1, 9, 2))
    trade = (jst(2027, 2, 1, 8, 30), jst(2027, 2, 1, 9, 1))
    store = seed(T5=trade)
    deps, out = make_deps(store, tmp_path, now=jst(2027, 2, 1, 9, 3))
    assert main(["plan", *base(tmp_path, "w2", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    assert requests_of(tmp_path, "w2") == []
    assert "状態: wait 1" in out.text
    assert main(["attach", *base(tmp_path, "w2", "--dry-run", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    report = json.loads((tmp_path / "w2" / "report-dry-run.json").read_text())
    assert report["reasons"]["noBarAtTime"] == 1 and report["attached"] == 0 and report["sumOk"] is True
    # 決済の足が確定した後（09:05 より後）の回では頼む（確定していない側だけ）
    deps, _ = make_deps(store, tmp_path, now=jst(2027, 2, 1, 9, 10))
    assert main(["plan", *base(tmp_path, "w3", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    reqs = requests_of(tmp_path, "w3")
    assert len(reqs) == 1 and reqs[0]["date_from"] == "2027-01-30"


# ══ AC-4 例 #6・#7 ══════════════════════════════


def _changed(rows: list[dict], at: int, **values) -> list[dict]:
    return [{**r, **values} if r["time"] == at else dict(r) for r in rows]


BAR_10 = jst(2027, 1, 20, 10, 0)  # 例 #6・#7 の食い違う足（01-20 10:00）


def test_conflict_drops_older_e6(tmp_path):
    a_rows = CACHE_ROWS
    bar = next(r for r in a_rows if r["time"] == BAR_10)
    new_close = bar["low"] if bar["close"] != bar["low"] else bar["high"]
    b_rows = _changed(a_rows[5 * 288:], BAR_10, close=new_close)  # 01-15 0 時から
    # 純関数: 取った時刻の古い A をまるごと使わない
    pa = page(SYM, "5m", a_rows, FETCHED, **WINDOW)
    pb = page(SYM, "5m", b_rows, jst(2027, 2, 5, 9), date_from="2027-01-15", date_to="2027-01-27")
    kept, dropped = coverage.drop_conflicts([pa, pb], M5)
    assert kept == [pb] and dropped == 1
    # CLI: 2 つの回で置き場に入れ、3 つ目の回で付ける
    seed_cache(tmp_path, "w1", a_rows, WINDOW)
    seed_cache(tmp_path, "w1b", b_rows, {"date_from": "2027-01-15", "date_to": "2027-01-27"}, at=jst(2027, 2, 5, 9),
               name="b")  # fmt: skip
    store = seed(T1=T1)
    deps, out = make_deps(store, tmp_path)
    assert main(["plan", *base(tmp_path, "w2", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    assert requests_of(tmp_path, "w2") == []
    assert "食い違った応答 1 件" in out.text
    assert main(["attach", *base(tmp_path, "w2", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    rows = bars.bars_response(store.get_bars(A, "T1"))["bars"]
    assert next(r for r in rows if r["time"] == BAR_10)["close"] == new_close
    assert "食い違った応答 1 件" in out.text and str(new_close) not in out.text


def test_volume_only_is_not_conflict_e7(tmp_path):
    bar = next(r for r in CACHE_ROWS if r["time"] == BAR_10)
    b_rows = _changed(CACHE_ROWS[5 * 288:], BAR_10, volume=bar.get("volume", 0) + 7)
    pa = page(SYM, "5m", CACHE_ROWS, FETCHED, **WINDOW)
    pb = page(SYM, "5m", b_rows, jst(2027, 2, 5, 9), date_from="2027-01-15", date_to="2027-01-27")
    assert coverage.drop_conflicts([pa, pb], M5)[1] == 0
    seed_cache(tmp_path, "w1", CACHE_ROWS, WINDOW)
    seed_cache(tmp_path, "w1b", b_rows, {"date_from": "2027-01-15", "date_to": "2027-01-27"}, at=jst(2027, 2, 5, 9),
               name="b")  # fmt: skip
    store = seed(T1=T1)
    deps, out = make_deps(store, tmp_path)
    assert main(["plan", *base(tmp_path, "w2", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    assert requests_of(tmp_path, "w2") == []
    assert "置き場の応答 2 件・食い違った応答 0 件" in out.text
    assert main(["attach", *base(tmp_path, "w2", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    rows = bars.bars_response(store.get_bars(A, "T1"))["bars"]
    assert next(r for r in rows if r["time"] == BAR_10)["volume"] == bar.get("volume", 0) + 7


# ══ AC-5 例 #8 ══════════════════════════════


def test_failed_response_not_cached_e8(tmp_path):
    failed = response_columns(SYM, "5m", CACHE_ROWS[:10], success=False)
    seed_cache(tmp_path, "w1", [], WINDOW, response=failed)
    index = tmp_path / "cache" / "pages.json"
    assert not index.exists() or json.loads(index.read_text()) == []
    assert list((tmp_path / "cache" / "raw").iterdir()) == []
    # その回の作業ディレクトリにだけ残る（今どおりその回の判定に使う）
    assert [p["failed"] for p in json.loads((tmp_path / "w1" / "pages.json").read_text())] == [True]
    deps, _ = make_deps(seed(T1=T1), tmp_path)
    assert main(["plan", *base(tmp_path, "w2", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    assert len(requests_of(tmp_path, "w2")) == 1


def test_reuse_pages_are_not_cached(tmp_path):
    """--reuse で来た応答は窓が分からないので置き場に入れない（KEEP-2 の使い回しは今どおり）"""
    store = seed(T1=T1)
    deps, out = make_deps(store, tmp_path)
    assert main(["plan", *base(tmp_path, "w1")], EMU_ENV, deps) == 0
    f = tool_file(tmp_path, "a", response_columns(SYM, "5m", CACHE_ROWS))
    assert main(["ingest", *base(tmp_path, "w1"), f], EMU_ENV, deps) == 0
    assert main(["plan", *base(tmp_path, "w2")], EMU_ENV, deps) == 0
    assert main(["ingest", *base(tmp_path, "w2", "--reuse", str(tmp_path / "w1"), *cache_args(tmp_path))], EMU_ENV,
                deps) == 0  # fmt: skip
    assert "置き場に足した応答 0 件・置き場の合計 0 件" in out.text
    assert main(["plan", *base(tmp_path, "w2")], EMU_ENV, deps) == 0
    assert requests_of(tmp_path, "w2") == []


# ══ AC-6 例 #9・#10 ══════════════════════════════


def test_broken_cache_index_stops_e9(tmp_path):
    seed_cache(tmp_path, "w0", CACHE_ROWS, WINDOW)
    index = tmp_path / "cache" / "pages.json"
    good = json.loads(index.read_text())
    (tmp_path / "cache" / ".lock").unlink()
    store = seed(T1=T1)
    for broken in ("{", json.dumps({"a": 1}), json.dumps([1]),
                   json.dumps([{**good[0], "file": "../../w0/requests.json"}]),
                   json.dumps([{**good[0], "fetchedAt": "x"}]),
                   json.dumps([{**good[0], "dateFrom": None, "dateTo": None}])):  # fmt: skip
        index.write_text(broken)
        for mode, extra in (("plan", []), ("ingest", [tool_file(tmp_path, "x", response_columns(SYM, "5m",
                                                                                                 CACHE_ROWS))]),
                            ("attach", []), ("attach", ["--dry-run"])):  # fmt: skip
            deps, out = make_deps(store, tmp_path)
            assert main([mode, *base(tmp_path, "w", *cache_args(tmp_path)), *extra], EMU_ENV, deps) == 2, (mode, broken)
            assert "置き場の目録が読めない（置き場を別の名前に移せば空から始まる）" in out.text
            assert not (tmp_path / "w").exists()  # 作業ディレクトリ（manifest・requests）に何も書かない
            assert "bars" not in store.users[A]["trades"]["T1"] and not store.users[A].get("bars")
        assert index.read_text() == broken  # 置き場の目録も書き換えない
        assert not (tmp_path / "cache" / ".lock").exists()  # ロックのファイルも作らない


def test_missing_cache_file_skipped_e10(tmp_path):
    seed_cache(tmp_path, "w1", CACHE_ROWS, WINDOW)
    dec = continuous(utc(2026, 12, 1), "5m", 4 * 288, seed=5, lo=49_980, hi=50_000)
    seed_cache(tmp_path, "w1b", dec, {"date_from": "2026-12-01", "date_to": "2026-12-05"}, name="dec")
    index = json.loads((tmp_path / "cache" / "pages.json").read_text())
    assert len(index) == 2
    (tmp_path / "cache" / "raw" / index[1]["file"]).unlink()
    deps, out = make_deps(seed(T1=T1), tmp_path)
    assert main(["plan", *base(tmp_path, "w2", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    assert "置き場の応答 1 件・食い違った応答 0 件（使わない）・読めない置き場の応答 1 件" in out.text
    assert requests_of(tmp_path, "w2") == []
    # 中身のハッシュが目録と違う応答も読み飛ばす
    raw0 = tmp_path / "cache" / "raw" / index[0]["file"]
    raw0.write_bytes(raw0.read_bytes() + b" ")
    deps, out = make_deps(seed(T1=T1), tmp_path)
    assert main(["plan", *base(tmp_path, "w3", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    assert "読めない置き場の応答 2 件" in out.text and len(requests_of(tmp_path, "w3")) == 1


def test_missing_cache_dir_is_empty(tmp_path):
    """置き場を消すと、置き場の無い回と同じ頼み（例 #12・KEEP-5）"""
    deps, out = make_deps(seed(T1=T1, T2=T2), tmp_path)
    assert main(["plan", *base(tmp_path, "w1")], EMU_ENV, deps) == 0
    assert main(["plan", *base(tmp_path, "w2", "--cache", str(tmp_path / "gone"))], EMU_ENV, deps) == 0
    assert requests_of(tmp_path, "w1") == requests_of(tmp_path, "w2") and len(requests_of(tmp_path, "w1")) == 1
    assert not (tmp_path / "gone").exists()


# ══ AC-7 例 #11 ══════════════════════════════


def test_cache_shared_emulator_prod_e11(tmp_path):
    store = seed(T1=T1)
    deps, _ = make_deps(store, tmp_path)
    assert main(["plan", *base(tmp_path, "w1", *cache_args(tmp_path))], EMU_ENV, deps) == 0
    assert [(r["date_from"], r["date_to"]) for r in requests_of(tmp_path, "w1")] == [("2027-01-18", "2027-01-21")]
    # 頼んだ窓（01-18 0 時 〜 01-22 0 時 UTC）の中の足の応答
    f = tool_file(tmp_path, "a", response_columns(SYM, "5m", BASE[10 * 288 : 14 * 288]))
    assert main(["ingest", *base(tmp_path, "w1", *cache_args(tmp_path)), f], EMU_ENV, deps) == 0
    # 本番の回（記憶の保存先と偽の利用者の検算を差し込む）。同じ置き場・別の作業ディレクトリ
    deps, out = make_deps(store, tmp_path, prod_uid=lambda s, p: A)
    prod = ["--target", "prod", "--dir", str(tmp_path / "w2"), *cache_args(tmp_path)]
    assert main(["plan", *prod], PROD_ENV, deps) == 0
    assert requests_of(tmp_path, "w2") == []
    assert main(["attach", *prod, "--dry-run"], PROD_ENV, deps) == 0
    assert "付ける 1 件" in out.text
    files = [p for p in (tmp_path / "cache").rglob("*") if p.is_file()]
    assert len(files) >= 2
    for p in files:
        text = p.read_bytes()
        assert b"T1" not in text and A.encode() not in text and b"prod" not in text and b"emulator" not in text


# ══ 覆う範囲・食い違いの性質 ══════════════════════════════


TRUTH = continuous(utc(2027, 1, 1), "5m", 30 * 288, seed=9, lo=49_980, hi=50_000)


def _day(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=UTC).strftime("%Y-%m-%d")


def _random_pages(rng: random.Random) -> list:
    out = []
    for _ in range(rng.randint(1, 5)):
        start = rng.randrange(0, 25 * 288)
        n = rng.randint(10, 4 * 288)
        rows = [dict(r) for r in TRUTH[start:start + n]]
        if rng.random() < 0.3:
            i = rng.randrange(len(rows))
            rows[i]["close"] = rows[i]["low"] if rows[i]["close"] != rows[i]["low"] else rows[i]["high"]
        fetched = rows[-1]["time"] + rng.choice([0, M5, 2 * M5, 86_400_000 * rng.randint(1, 5)]) + rng.randint(0, 9)
        window = {}
        if rng.random() < 0.8:
            window = {"date_from": _day(rows[0]["time"] - rng.randint(0, 2) * 86_400_000),
                      "date_to": _day(rows[-1]["time"] + rng.randint(0, 2) * 86_400_000)}  # fmt: skip
        more = rng.random() < 0.3
        out.append(page(SYM, "5m", rows, fetched, has_more=more,
                        next_date_to=_day(rows[0]["time"]) if more and rng.random() < 0.7 else None,
                        **window))  # fmt: skip
    return out


def _seg_view(segs):
    return [(s.lo, s.hi, s.rows, s.exhausted, s.next_date_to, s.floor, s.windowed) for s in segs]


def test_coverage_properties():
    rng = random.Random(410)
    for _ in range(200):
        pages = _random_pages(rng)
        for p in pages:
            lo, hi = coverage.page_span(p, M5)
            if coverage.windowed(p):
                assert lo <= p.rows[0]["time"] and hi <= p.fetched_at - M5
        kept, dropped = coverage.drop_conflicts(pages, M5)
        assert len(kept) + dropped == len(pages)
        # 残りのどの 2 つも、確定した同じ開始の足の OHLC が等しい
        for i, a in enumerate(kept):
            for b in kept[i + 1:]:
                assert not coverage._conflict(a, b, M5)
        segs = coverage.segments(kept, "5m")
        assert all(x.hi < y.lo for x, y in zip(segs, segs[1:], strict=False))
        # 入力の並びを入れ替えても同じ
        shuffled = pages[:]
        rng.shuffle(shuffled)
        k2, d2 = coverage.drop_conflicts(shuffled, M5)
        assert d2 == dropped and [coverage.order_key(p) for p in k2] == [coverage.order_key(p) for p in kept]
        assert _seg_view(coverage.segments(list(reversed(kept)), "5m")) == _seg_view(segs)
        # 同じ応答を 2 回入れても同じ
        assert _seg_view(coverage.segments(kept + kept, "5m")) == _seg_view(segs)
        # 足は形成中の足を含まない・開始の昇順
        for s in segs:
            times = [r["time"] for r in s.rows]
            assert times == sorted(set(times))


def test_windowless_pages_keep_old_reading():
    """窓の無い応答（--reuse・今までのテストのページ）は今の読み = 1 つの続きの範囲（−∞ / +∞ の端）"""
    p1 = page(SYM, "5m", CACHE_ROWS[:100], FETCHED)
    p2 = page(SYM, "5m", CACHE_ROWS[500:600], FETCHED, has_more=True, next_date_to="2027-01-11")
    segs = coverage.segments([p1, p2], "5m")
    assert len(segs) == 1 and segs[0].lo == coverage.NEG and segs[0].hi == coverage.POS
    assert segs[0].exhausted is True  # 最も古い足の応答（p1）が has_more でない


# ══ レビューの直し（Phase 4 の B1・B2・N2）══════════════════════════════


B1_P_ROWS = continuous(utc(2027, 1, 15, 3), "5m", 8000, seed=6, lo=49_980, hi=50_000)  # 01-15 12:00 JST から


def _b1_docs():
    t_old = _doc(jst(2027, 1, 15, 13, 0), jst(2027, 1, 15, 13, 30))  # 前 200 本が P に無い → 次のページ
    t_new = _doc(jst(2027, 3, 10, 10, 0), jst(2027, 3, 10, 10, 30))  # P の新しい端より後 → 新しい側の fetch
    return [("old", t_old), ("new", t_new)]


def test_page_is_not_absorbed_by_newer_fetch_b1():
    """同じ (記号, 時間足) に次のページの取引と新しい側の fetch の取引 → その回は次のページだけを頼む
    （date_to = next_date_to のまま）。page_history に残るのは出した頼みだけ。次のページを取り込んだ後、古い側の
    取引は 5m のまま ready（尽きたとみなして 15m に上げない）"""
    p = page(SYM, "5m", B1_P_ROWS, jst(2027, 2, 1, 9), has_more=True, next_date_to="2027-01-15",
             date_from="2027-01-13", date_to="2027-02-02")  # fmt: skip
    docs = _b1_docs()
    g = plan.build_groups([p])
    res = {tid: plan.resolve(doc, NIKKEI_FUTURE, {}, g, now=jst(2027, 3, 20)) for tid, doc in docs}
    assert (res["old"].status, res["old"].date_to) == ("page", "2027-01-15") and res["new"].status == "fetch"
    reqs = plan.requests(docs, res)
    assert [(q["date_from"], q["date_to"]) for q in reqs] == [("2027-01-13", "2027-01-15")]
    history = plan.page_history([], res, 1, reqs)
    assert [h["date_to"] for h in history] == ["2027-01-15"]
    # 出さなかった page は記録しない
    assert plan.page_history([], res, 1, []) == []
    # 次のページ（date_to 01-15・古い側を出し切った）を取り込んだ次の回
    # 足は 01-13 0 時 〜 01-15 0 時（UTC）。鎖で新しい端が P の古い端（01-15 03:00 UTC）まで伸びてつながる
    q = page(SYM, "5m", continuous(utc(2027, 1, 13), "5m", 2 * 288, seed=6, lo=49_980, hi=50_000),
             jst(2027, 2, 1, 9, 5), date_from="2027-01-13", date_to="2027-01-15")  # fmt: skip
    g = plan.build_groups([p, q])
    stuck = plan.stuck_of(history, 2)
    res = {tid: plan.resolve(doc, NIKKEI_FUTURE, {}, g, stuck, now=jst(2027, 3, 20)) for tid, doc in docs}
    assert (res["old"].timeframe, res["old"].status) == ("5m", "ready")
    assert res["new"].status == "fetch"
    reqs = plan.requests(docs, res)
    # 決済 2027-03-10 01:30 UTC + 250 分 + 1 日 = 03-11 05:40 UTC → 03-11
    assert len(reqs) == 1 and reqs[0]["date_to"] == "2027-03-11"


def test_no_cache_run_reads_like_before_b2(tmp_path):
    """--cache を渡さない回は、その回に取り込んだ応答の窓を読まない・wait にしない・食い違いで捨てない
    （#410 より前と同じ判定。KEEP-1・KEEP-5）"""
    # 例 #5 の場面を置き場なしで: wait にならず ready（付ける段は形成中の決済の足が無いので noBarAtTime）
    rows = continuous(utc(2027, 1, 30), "5m", 577, seed=4, lo=49_980, hi=50_000)
    store = seed(T5=(jst(2027, 2, 1, 8, 30), jst(2027, 2, 1, 9, 1)))
    deps, out = make_deps(store, tmp_path, now=jst(2027, 2, 1, 9, 3))
    assert main(["plan", *base(tmp_path, "w")], EMU_ENV, deps) == 0
    f = tool_file(tmp_path, "a", response_columns(SYM, "5m", rows), jst(2027, 2, 1, 9, 2))
    assert main(["ingest", *base(tmp_path, "w"), f], EMU_ENV, deps) == 0
    assert "dateFrom" in json.loads((tmp_path / "w" / "pages.json").read_text())[0]  # 窓は記録だけする
    assert main(["plan", *base(tmp_path, "w")], EMU_ENV, deps) == 0
    assert requests_of(tmp_path, "w") == [] and "状態: ready 1" in out.text
    assert main(["attach", *base(tmp_path, "w"), "--dry-run"], EMU_ENV, deps) == 0
    assert json.loads((tmp_path / "w" / "report-dry-run.json").read_text())["reasons"]["noBarAtTime"] == 1
    # B1 の場面を窓の無い応答で: 古い側は page・新しい側は（今までどおり）ready
    p = page(SYM, "5m", B1_P_ROWS, jst(2027, 2, 1, 9), has_more=True, next_date_to="2027-01-15")
    docs = _b1_docs()
    g = plan.build_groups([p], conflicts=False)
    res = {tid: plan.resolve(doc, NIKKEI_FUTURE, {}, g) for tid, doc in docs}
    assert [res["old"].status, res["new"].status] == ["page", "ready"]
    assert [(q["date_from"], q["date_to"]) for q in plan.requests(docs, res)] == [("2027-01-13", "2027-01-15")]
    # 食い違いでも捨てない（同じ開始は新しい応答の値）
    a = page(SYM, "5m", CACHE_ROWS, FETCHED)
    b = page(SYM, "5m", _changed(CACHE_ROWS, BAR_10, close=1), FETCHED + 1)
    g = plan.build_groups([a, b], conflicts=False)[(SYM, "5m")]
    assert g.dropped == 0 and next(r for r in g.rows if r["time"] == BAR_10)["close"] == 1


def test_rows_outside_requested_window_not_cached_n2(tmp_path):
    """頼んだ窓の外の足を持つ応答（別の頼みの応答の取り違え）は置き場に入れない（作業ディレクトリには入る）"""
    seed_cache(tmp_path, "w1", CACHE_ROWS, {"date_from": "2027-01-18", "date_to": "2027-01-21"})
    index = tmp_path / "cache" / "pages.json"
    assert not index.exists() or json.loads(index.read_text()) == []
    assert len(json.loads((tmp_path / "w1" / "pages.json").read_text())) == 1
