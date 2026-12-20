"""足を付ける道具（Issue #366）の書き込み: 保存先 2 つ（記憶 / エミュレーターの Firestore）で同じテストを回す。

AC-5（付けた足と要約が足の入口と同じ書き込みで入り、読み出しの入口で同じ値と並び）・E6（要約のある取引は対象外）・
KEEP-2（足の要約と更新の時刻の外は変わらない）・切り戻し（detach）・二重に流す・書き込みが断られた数え方。
値・時刻・記号はすべて架空（日時は日本時間）。
"""

import copy

from helpers.bars import bars_body, jst, stored_bars
from helpers.ohlcv import NIKKEI_FUTURE, continuous, page
from helpers.records import same_typed

from loss_note_api import bars, bars_write
from loss_note_api.bars_attach import attach, plan

A = "attachUserA"
SYM = "OSE:NK225MH2027"
M5 = 5 * 60_000
ENTRY = jst(2027, 1, 25, 10, 5)
EXIT = jst(2027, 1, 25, 11, 20)
RUN_AT = jst(2027, 2, 1, 9, 0)


class Clock:
    def __init__(self):
        self.now = RUN_AT

    def __call__(self) -> int:
        self.now += 1
        return self.now


def pending_body(iid: str, entry: int = ENTRY, exit_: int = EXIT, price: int = 50_000) -> dict:
    # 架空の足（groups）は 49,980〜50,000 の間なので、イン・決済の価格はその 0.1% の内側
    return {"status": "closed", "source": "statement", "pendingReview": True, "instrumentId": iid, "side": "L",
            "contractMonth": "2027-03", "lcBasis": "chart", "stopOrderPlaced": "unanswered",
            "entries": [{"price": price, "quantity": 1, "time": entry}],
            "exit": {"time": exit_, "price": price - 10, "orderType": "unknown", "reason": "other",
                     "gapSlip": "unanswered"},
            "statementPnlYen": -10_000, "fees": []}  # fmt: skip


def setup(api, n: int = 1) -> tuple[str, list[str]]:
    iid = api.instrument(A, **NIKKEI_FUTURE)["id"]
    tids = []
    for i in range(n):
        res = api.post("/api/trades", A, pending_body(iid, ENTRY + i * M5, EXIT + i * M5))
        assert res.status_code == 201, res.get_json()
        tids.append(res.get_json()["id"])
    return iid, tids


def groups(rows=None) -> dict:
    rows = rows if rows is not None else continuous(ENTRY - 300 * M5, "5m", 500, seed=7, lo=49_980, hi=50_000)
    return plan.build_groups([page(SYM, "5m", rows, RUN_AT)])


def run(api, *, dry_run=False, replace=frozenset(), g=None):
    trades = api.store.list_trades(A)
    instruments = dict(api.store.list_instruments(A))
    found = plan.targets(trades, replace)
    return attach.attach_all(api.store, A, found, instruments, g or groups(), {}, Clock(), dry_run=dry_run,
                             replace=replace)  # fmt: skip


def raw_trade(api, tid: str) -> dict:
    return copy.deepcopy(api.store.get_trade(A, tid))


def set_raw(api, tid: str, extra: dict) -> None:
    if api.kind == "memory":
        api.store.users[A]["trades"][tid].update(copy.deepcopy(extra))
    else:
        api.store._db().collection("users").document(A).collection("trades").document(tid).update(extra)


def test_attach_writes_bars_and_summary(api):
    _, (tid,) = setup(api)
    g = groups()
    expected = attach.decide(raw_trade(api, tid), NIKKEI_FUTURE, g, {})
    assert isinstance(expected, attach.Attach)
    report, written = run(api, dry_run=True, g=g)
    assert (report.targets, report.attached) == (1, 1) and written == []
    assert api.get(f"/api/trades/{tid}/bars", A).status_code == 404  # dry-run は書かない
    report, written = run(api, g=g)
    assert report.as_dict()["sumOk"] and report.attached == 1
    rows = expected.body["bars"]
    # 要約（本数・最初と最後の足の時刻）
    summary = api.get(f"/api/trades/{tid}", A).get_json()["bars"]
    assert summary == {"timeframe": "5m", "count": len(rows), "firstTime": rows[0]["time"],
                       "lastTime": rows[-1]["time"]}  # fmt: skip
    assert written == [{"tradeId": tid, "summary": summary, "replaced": False}]
    # 読み出しの入口で、切り出したとおりの値・型・並び
    got = api.get(f"/api/trades/{tid}/bars", A).get_json()
    assert same_typed(got, {"timeframe": "5m", "symbol": SYM, "source": "TradingView", "bars": rows})


def test_attach_skips_trade_with_bars_e6(api):
    _, (tid, other) = setup(api, 2)
    # E6: 先に足の入口で付けた取引（要約あり）
    pre = bars_body(continuous(ENTRY - 10 * M5, "5m", 40, seed=9))
    assert api.put(f"/api/trades/{tid}/bars", A, pre).status_code == 200
    before_doc, before_bars = raw_trade(api, tid), copy.deepcopy(stored_bars(api, A, tid))
    report, written = run(api)
    assert report.targets == 1 and report.excluded["hasBars"] == 1 and report.attached == 1
    assert [w["tradeId"] for w in written] == [other]
    assert raw_trade(api, tid) == before_doc
    assert stored_bars(api, A, tid) == before_bars
    # 二重に流す: 2 回目は対象 0（付いた取引は要約があるので対象外）
    report, written = run(api)
    assert (report.targets, report.attached, written) == (0, 0, [])
    assert report.excluded["hasBars"] == 2
    # 明示の付け直し（replace）だけは置き換わる
    report, written = run(api, replace=frozenset({tid}))
    assert report.targets == 1 and written[0]["tradeId"] == tid and written[0]["replaced"] is True


def test_attach_keeps_other_keys(api):
    _, (tid,) = setup(api)
    assert api.put("/api/trade-emotions", A, {"tradeIds": [tid], "tags": ["calm"]}).status_code == 200
    refl = {"tradeIds": [tid], "good": {"topics": [], "notes": ["架空の一言"]}, "more": {"topics": [], "notes": []}}
    assert api.put("/api/trade-reflections", A, refl).status_code == 200
    # チャートの要約・両建ての逆参照は形だけ置く（足を付ける書き込みが触らないことを見る）
    set_raw(api, tid, {"positionGroupId": "groupX", "charts": {"entry": {"contentType": "image/png", "size": 10}}})
    before = raw_trade(api, tid)
    assert before.get("emotionTags") and before.get("reflection")
    report, _ = run(api)
    assert report.attached == 1
    after = raw_trade(api, tid)
    strip = lambda d: {k: v for k, v in d.items() if k not in ("bars", "updatedAt")}  # noqa: E731
    assert strip(after) == strip(before)
    assert after["updatedAt"] > before["updatedAt"]


def test_detach_removes_only_manifest_trades(api):
    _, (tid, other) = setup(api, 2)
    before = {t: raw_trade(api, t) for t in (tid, other)}
    _, written = run(api)
    assert {w["tradeId"] for w in written} == {tid, other}
    # 書いた順は保存先の一覧の順で決まる（エミュレーターでは作った順と限らない）ので ID で引く
    summary = {w["tradeId"]: w["summary"] for w in written}
    clock = Clock()
    clock.now += 10_000
    # 要約が manifest と違う取引は触らない
    changed = {**summary[other], "count": summary[other]["count"] + 1}
    assert bars_write.remove(api.store, A, other, changed, clock) == "changed"
    assert bars_write.remove(api.store, A, tid, summary[tid], clock) == "removed"
    assert bars_write.remove(api.store, A, "noSuchTrade000000000", summary[tid], clock) == "missing"
    assert api.get(f"/api/trades/{tid}/bars", A).status_code == 404
    assert stored_bars(api, A, tid) is None
    after = raw_trade(api, tid)
    assert bars.KEY not in after
    assert {k: v for k, v in after.items() if k != "updatedAt"} == {
        k: v for k, v in before[tid].items() if k != "updatedAt"}
    assert api.get(f"/api/trades/{other}/bars", A).status_code == 200
    # 外した取引はもう一度流せば対象に戻る
    report, written = run(api)
    assert report.targets == 1 and written[0]["tradeId"] == tid


def test_write_rejected_counts_and_sum(api):
    _, (tid, gone) = setup(api, 2)
    found = plan.targets(api.store.list_trades(A))
    assert api.delete(f"/api/trades/{gone}", A).status_code in (200, 204)
    report, written = attach.attach_all(api.store, A, found, dict(api.store.list_instruments(A)), groups(), {},
                                        Clock(), dry_run=False)  # fmt: skip
    assert report.attached == 1 and report.reasons["writeRejected"] == 1
    assert report.as_dict()["sumOk"]
    # 範囲の外の取引（足がエントリーを含まない）は付けない（理由で数える）
    _, (late,) = setup_late(api)
    report, _ = run(api, g=groups(continuous(ENTRY - 300 * M5, "5m", 500, seed=7, lo=49_980, hi=50_000)))
    assert report.attached == 0 and report.targets == 1 and report.as_dict()["sumOk"]
    assert sum(report.reasons.values()) == 1


def setup_late(api):
    iid = dict(api.store.list_instruments(A))
    res = api.post("/api/trades", A, pending_body(next(iter(iid)), jst(2027, 1, 30, 10, 0), jst(2027, 1, 30, 10, 30)))
    assert res.status_code == 201, res.get_json()
    return None, [res.get_json()["id"]]


def test_recheck_in_transaction(api):
    """読んだ後に答えが入った・別の回が足を付けた取引は、書く直前のトランザクションの中で見直して書かない"""
    _, (answered, attached, ok) = setup(api, 3)
    found = plan.targets(api.store.list_trades(A))
    set_raw(api, answered, {"record.pendingReview": False} if api.kind == "firestore" else {})
    if api.kind == "memory":
        api.store.users[A]["trades"][answered]["record"]["pendingReview"] = False
    pre = bars_body(continuous(ENTRY - 10 * M5, "5m", 40, seed=9))
    assert api.put(f"/api/trades/{attached}/bars", A, pre).status_code == 200
    before = copy.deepcopy(stored_bars(api, A, attached))
    report, written = attach.attach_all(api.store, A, found, dict(api.store.list_instruments(A)), groups(), {},
                                        Clock(), dry_run=False)  # fmt: skip
    assert report.reasons["changedSinceRead"] == 2 and report.attached == 1
    assert report.as_dict()["sumOk"]
    assert [w["tradeId"] for w in written] == [ok]
    assert stored_bars(api, A, attached) == before
    assert stored_bars(api, A, answered) is None


def test_attach_stops_while_not_fetched(api):
    """取り込みが済んでいない取引がある間は、何も書かずに止める（「足が取れない」と数えない）"""
    _, (tid,) = setup(api)
    found = plan.targets(api.store.list_trades(A))
    try:
        attach.attach_all(api.store, A, found, dict(api.store.list_instruments(A)), {}, {}, Clock(), dry_run=False)
    except attach.NotFetched as e:
        assert e.count == 1
    else:
        raise AssertionError("止まらなかった")
    assert stored_bars(api, A, tid) is None
