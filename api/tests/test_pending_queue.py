"""振り返り待ちの列と埋める保存の前提（Issue #370・設計書 C106・ADR-0032 の #370 の追記）。

- ``GET /api/trades?pending=true``: 本人の振り返り待ちを決済の古い順 → エントリーの早い順 → ID の順に、ID と時刻と数だけ
  （例 H1〜H3・F1・F4）。消した取引・答えのある取引・ほかの利用者の取引は入らない。引数の誤りは 400。500 件の上限
- ``PUT /api/trades/<id>?expect=pending``: 保存済みが振り返り待ちのときだけ埋める（例 X1 = ほかの画面で埋めた後は
  409 ``notPending`` で何も書かない・X2 = 消した後は 404）。付けない PUT は今どおり（KEEP-6）

保存先 2 つ（記憶・エミュレーターの Firestore）で同じテストを回す。値・名前はすべて架空。
"""

import copy
import json
import logging

import pytest
from helpers.records import load_fixture, put_default_account

from loss_note_api import logs, pending_queue
from loss_note_api.trade_pages import PageParamError

A = "queueUserA"
B = "queueUserB"
FIXTURE = load_fixture("pending-review.json")
PENDING = {x["name"]: x for x in FIXTURE["pending"]}
DIRECT = {x["name"]: x for x in FIXTURE["direct"]}
NOT_PENDING = {"error": "conflict", "reason": "notPending"}
# 架空の決済の時刻（2026-12-01 15:00 / 12-02 10:00 / 12-03 09:00 の日本時間。値そのものは並びにだけ使う）
T_1201 = 1796104800000
T_1202 = 1796173200000
T_1203 = 1796256000000
HOUR = 3_600_000


def setup(api, uid: str = A) -> str:
    put_default_account(api, uid, FIXTURE["settings"])
    res = api.post("/api/instruments", uid, PENDING["E1"]["instrument"])
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


def pending_body(iid: str, exit_time: int, entry_time: int | None = None, entries: int = 1) -> dict:
    body = copy.deepcopy(PENDING["E1"]["body"])
    body["instrumentId"] = iid
    body["exit"]["time"] = exit_time
    body["entries"] = [
        {"price": 100, "quantity": 100, **({"time": entry_time + i} if entry_time is not None else {})}
        for i in range(entries)
    ]
    if entries > 1:
        body.pop("statementPnlYen", None)
    return body


def post(api, body: dict, uid: str = A) -> str:
    res = api.post("/api/trades", uid, body)
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


def answered_body(iid: str, exit_time: int) -> dict:
    body = copy.deepcopy(DIRECT["E2"]["body"])
    body["instrumentId"] = iid
    body["exit"]["time"] = exit_time
    return body


def fill_body(iid: str, exit_time: int = PENDING["E1"]["body"]["exit"]["time"]) -> dict:
    return {**answered_body(iid, exit_time), "pendingReview": False}


def queue(api, uid: str = A) -> dict:
    res = api.get("/api/trades?pending=true", uid)
    assert res.status_code == 200, res.get_json()
    return res.get_json()


def raw_trade(api, uid: str, tid: str) -> dict:
    if api.kind == "memory":
        return json.loads(json.dumps(api.store.users[uid]["trades"][tid], sort_keys=True))
    ref = api.store._db().collection("users").document(uid).collection("trades").document(tid)
    return json.loads(json.dumps(ref.get().to_dict(), sort_keys=True, default=str))


# ── 純関数 ──


class Args(dict):
    def getlist(self, name):
        v = self.get(name)
        return [] if v is None else (v if isinstance(v, list) else [v])


def test_parse_param():
    assert pending_queue.parse_pending_param(Args()) is False
    assert pending_queue.parse_pending_param(Args(pending="true")) is True
    for args, kind in [
        (Args(pending=["true", "true"]), "duplicate"),
        (Args(pending="1"), "invalid"),
        (Args(pending=""), "invalid"),
        (Args(pending="true", limit="10"), "conflict"),
        (Args(pending="true", exitFrom="0", exitTo="1"), "conflict"),
        (Args(pending="true", order="exit"), "conflict"),
        (Args(pending="true", cursor="x"), "conflict"),
    ]:
        with pytest.raises(PageParamError) as e:
            pending_queue.parse_pending_param(args)
        assert e.value.issues == [{"field": "pending", "kind": kind}]


def doc(exit_time: int, entry_times: list[int | None]) -> dict:
    return {"record": {"exit": {"time": exit_time},
                       "entries": [{} if t is None else {"time": t} for t in entry_times]}}  # fmt: skip


def test_sort_key_order():
    """決済の古い順 → 最も早いエントリーの早い順（時刻なしは最後）→ ID の順（F1・F4）"""
    items = [
        ("p1", doc(T_1202, [T_1202 - HOUR])),
        ("p3", doc(T_1203, [T_1203 - HOUR])),
        ("p2", doc(T_1201, [T_1201 - HOUR])),
        ("p4", doc(T_1201, [T_1201 - 2 * HOUR])),
        ("p6", doc(T_1201, [None])),
        ("p5", doc(T_1201, [T_1201 - HOUR])),
    ]
    got = [tid for tid, _ in sorted(items, key=pending_queue.sort_key)]
    assert got == ["p4", "p2", "p5", "p6", "p1", "p3"]


def test_queue_item_shape():
    item = pending_queue.queue_item("p1", doc(T_1202, [T_1202 - HOUR, T_1202 - 2 * HOUR]))
    assert item == {"id": "p1", "exitTime": T_1202, "entryTime": T_1202 - 2 * HOUR, "entries": 2}
    assert pending_queue.queue_item("p2", doc(T_1202, [None]))["entryTime"] is None


def test_queue_response_truncates():
    items = [(f"t{i:04d}", doc(T_1201 + i, [None])) for i in range(pending_queue.MAX_PENDING_ITEMS + 1)]
    got = pending_queue.queue_response(list(reversed(items)))
    assert got["truncated"] is True
    assert len(got["items"]) == pending_queue.MAX_PENDING_ITEMS
    assert got["items"][0]["id"] == "t0000"
    assert pending_queue.queue_response(items[:3])["truncated"] is False


# ── 列の入口 ──


def test_queue_empty(api):
    """H1: 答えのある取引だけなら空"""
    iid = setup(api)
    for i in range(3):
        post(api, answered_body(iid, T_1201 + i * HOUR))
    assert queue(api) == {"items": [], "truncated": False}


def test_queue_counts_all_and_orders(api):
    """H3: 60 件のうち振り返り待ち 25 件（直近より古い 20 件を含む）を全件・古い順で返す"""
    iid = setup(api)
    pending_ids = []
    for i in range(60):
        t = T_1201 + i * HOUR
        # 古い 20 件と新しい 5 件を振り返り待ちに（直近 10 件には 5 件しか入らない）
        if i < 20 or i >= 55:
            pending_ids.append(post(api, pending_body(iid, t, t - HOUR)))
        else:
            post(api, answered_body(iid, t))
    got = queue(api)
    assert got["truncated"] is False
    assert [x["id"] for x in got["items"]] == pending_ids
    assert got["items"][0] == {"id": pending_ids[0], "exitTime": T_1201, "entryTime": T_1201 - HOUR, "entries": 1}
    # ほかの利用者からは見えない
    setup(api, B)
    assert queue(api, B)["items"] == []


def test_queue_f1_f4(api):
    """F1: P2 → P1 → P3。F4: 同じ決済の時刻はエントリーの早い P4 が先"""
    iid = setup(api)
    p1 = post(api, pending_body(iid, T_1202, T_1202 - HOUR))
    p2 = post(api, pending_body(iid, T_1201, T_1201 - HOUR))
    p3 = post(api, pending_body(iid, T_1203, T_1203 - HOUR))
    p4 = post(api, pending_body(iid, T_1201, T_1201 - 2 * HOUR))
    multi = post(api, pending_body(iid, T_1203 + HOUR, T_1203, entries=2))
    got = queue(api)["items"]
    assert [x["id"] for x in got] == [p4, p2, p1, p3, multi]
    assert got[-1]["entries"] == 2


def test_queue_drops_filled_and_deleted(api):
    """埋めた・消した取引は列から外れる（F3）"""
    iid = setup(api)
    p1 = post(api, pending_body(iid, T_1202, T_1202 - HOUR))
    p2 = post(api, pending_body(iid, T_1201, T_1201 - HOUR))
    p3 = post(api, pending_body(iid, T_1203, T_1203 - HOUR))
    assert api.put(f"/api/trades/{p2}?expect=pending", A, fill_body(iid, T_1201)).status_code == 200
    assert api.delete(f"/api/trades/{p1}", A).status_code == 204
    assert [x["id"] for x in queue(api)["items"]] == [p3]


@pytest.mark.parametrize(
    "query,kind",
    [
        ("pending=yes", "invalid"),
        ("pending=true&pending=true", "duplicate"),
        ("pending=true&limit=10", "conflict"),
        ("pending=true&exitFrom=0&exitTo=1000", "conflict"),
    ],
)
def test_queue_bad_params(api, query, kind):
    setup(api)
    res = api.get(f"/api/trades?{query}", A)
    assert res.status_code == 400
    assert res.get_json() == {"error": "invalid", "issues": [{"field": "pending", "kind": kind}]}


def test_queue_needs_auth(api):
    assert api.get("/api/trades?pending=true").status_code == 401


def test_queue_reads_limited(memory_api, monkeypatch):
    """保存先からは上限 + 1 件だけ読む（ホームを開くたびの要求を有限に保つ）"""
    seen = []
    orig = memory_api.store.list_pending_trades

    def spy(uid, limit):
        seen.append(limit)
        return orig(uid, limit)

    monkeypatch.setattr(memory_api.store, "list_pending_trades", spy)
    setup(memory_api)
    queue(memory_api)
    assert seen == [pending_queue.MAX_PENDING_ITEMS + 1]


# ── 埋める保存の前提 ──


def test_expect_pending_fills(api):
    """振り返り待ち × ?expect=pending = 埋まる（印は保存しない）"""
    iid = setup(api)
    tid = post(api, pending_body(iid, T_1201, T_1201 - HOUR))
    res = api.put(f"/api/trades/{tid}?expect=pending", A, fill_body(iid, T_1201))
    assert res.status_code == 200, res.get_json()
    assert "pendingReview" not in res.get_json()["record"]
    assert res.get_json()["record"]["lc"] == DIRECT["E2"]["body"]["lc"]


def test_expect_pending_conflict(api, caplog, monkeypatch):
    """X1: ほかの画面で埋めた後の ?expect=pending は 409 notPending・何も書かない・決まった語だけをログに出す"""
    iid = setup(api)
    tid = post(api, pending_body(iid, T_1201, T_1201 - HOUR))
    assert api.put(f"/api/trades/{tid}", A, fill_body(iid, T_1201)).status_code == 200
    before = raw_trade(api, A, tid)
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(logs.logger, "propagate", True)
    other = fill_body(iid, T_1201)
    other["lc"] = 99.8
    res = api.put(f"/api/trades/{tid}?expect=pending", A, other)
    assert res.status_code == 409
    assert res.get_json() == NOT_PENDING
    assert raw_trade(api, A, tid) == before
    unique = {(r.created, r.getMessage()) for r in caplog.records}
    events = [json.loads(m) for _c, m in unique if "trade_not_pending" in m]
    assert events == [{"event": "trade_not_pending"}]
    assert tid not in caplog.text


def test_expect_pending_deleted(api):
    """X2: 消した後は 404"""
    iid = setup(api)
    tid = post(api, pending_body(iid, T_1201, T_1201 - HOUR))
    assert api.delete(f"/api/trades/{tid}", A).status_code == 204
    assert api.put(f"/api/trades/{tid}?expect=pending", A, fill_body(iid, T_1201)).status_code == 404


def test_expect_pending_other_user(api):
    iid = setup(api)
    tid = post(api, pending_body(iid, T_1201, T_1201 - HOUR))
    setup(api, B)
    assert api.put(f"/api/trades/{tid}?expect=pending", B, fill_body(iid, T_1201)).status_code == 404
    assert raw_trade(api, A, tid)["record"]["pendingReview"] is True


@pytest.mark.parametrize("query", ["expect=answered", "expect=pending&expect=pending", "expect="])
def test_expect_bad_value(api, query):
    iid = setup(api)
    tid = post(api, pending_body(iid, T_1201, T_1201 - HOUR))
    before = raw_trade(api, A, tid)
    res = api.put(f"/api/trades/{tid}?{query}", A, fill_body(iid, T_1201))
    assert res.status_code == 400
    assert res.get_json() == {"error": "invalid", "issues": [{"field": "expect", "kind": "invalid"}]}
    assert raw_trade(api, A, tid) == before


def test_without_expect_unchanged(api):
    """付けない PUT は今どおり（答えのある取引への埋める本文も受ける = ADR-0032 の決定 4 の表のまま）"""
    iid = setup(api)
    tid = post(api, answered_body(iid, T_1201))
    assert api.put(f"/api/trades/{tid}", A, fill_body(iid, T_1201)).status_code == 200
