"""足の依頼の印（Issue #404 の PR-A・設計書 4.9・C120・ADR-0034 の追記）の入口 ``PUT`` / ``DELETE
/api/trades/{id}/bars-request`` と消え方。

AC-1〜AC-4・KEEP-3 に対応する。API の節は保存先 2 つ（記憶 / エミュレーターの Firestore）で同じテストを回す。値・時刻・
記号はすべて架空（時刻は日本時間で書く）。fixture は既存の合成のもの（読むだけ）。
"""

import copy

import pytest
from helpers.bars import bars_body, bars_count, jst, series
from helpers.charts import chart_png
from helpers.records import load_fixture, put_default_account, t1

from loss_note_api import bars, bars_request, bars_write, schema, trade_version

A = "barsReqUserA"
B = "barsReqUserB"
NOT_FOUND = {"error": "not_found"}
M5 = 5 * 60_000
KEY = bars_request.KEY
PENDING = load_fixture("pending-review.json")
OPTION = load_fixture("option-legs.json")
GROUPS = load_fixture("position-groups.json")
DATE_ONLY = load_fixture("date-only.json")

# T1 = 架空指数X・L・エントリー 2026-05-11 10:00・決済 10:45（test_trade_bars.py と同じ）
T1_ENTRY = jst(2026, 5, 11, 10, 0)
T1_EXIT = jst(2026, 5, 11, 10, 45)


def t1_body(iid: str, **over) -> dict:
    base = {"entries": [{"price": 100.0, "quantity": 10000, "time": T1_ENTRY}],
            "exit": {"time": T1_EXIT, "price": 99.5, "reason": "lc"}}  # fmt: skip
    return t1(iid, **{**base, **over})


def b1() -> dict:
    """5m・09:00〜11:30 の 31 本（T1 のエントリーを含む）"""
    return bars_body(series(jst(2026, 5, 11, 9, 0), "5m", 31, seed=1))


# ── 場面を作る道具 ──


def created(res) -> str:
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


def make_t1(api, uid: str = A) -> str:
    found = [i["id"] for i in api.get("/api/instruments", uid).get_json()["items"] if i["name"] == "架空指数X"]
    iid = found[0] if found else api.instrument(uid, "架空指数X")["id"]
    return created(api.post("/api/trades", uid, t1_body(iid)))


def make_pending(api, uid: str = A) -> tuple[str, str]:
    """振り返り待ち（エントリー 2 つ）。(取引の ID, 銘柄の ID)"""
    fx = PENDING["multiEntry"]
    put_default_account(api, uid, PENDING["settings"])
    iid = created(api.post("/api/instruments", uid, fx["instrument"]))
    return created(api.post("/api/trades", uid, {**copy.deepcopy(fx["body"]), "instrumentId": iid})), iid


def make_option(api, uid: str = A) -> str:
    """足を持つ取引（option-legs.json の P1）"""
    item = OPTION["items"][0]
    put_default_account(api, uid, item["settings"])
    iid = created(api.post("/api/instruments", uid, item["instrument"]))
    return created(api.post("/api/trades", uid, {**copy.deepcopy(item["record"]), "instrumentId": iid}))


def make_group_trades(api, uid: str = A) -> dict[str, str]:
    """両建ての場面 F の取引（本玉 F・決済の代わり C）を作る。名前 → 取引の ID"""
    inst = {i["name"]: created(api.post("/api/instruments", uid, i)) for i in GROUPS["instruments"]}
    ids = {}
    for t in GROUPS["trades"]:
        if t["name"] in ("F", "C"):
            body = {**copy.deepcopy(t["record"]), "instrumentId": inst[t["instrument"]]}
            ids[t["name"]] = created(api.post("/api/trades", uid, body))
    return ids


def group_body(ids: dict[str, str]) -> dict:
    scene = next(s for s in GROUPS["scenes"] if s["name"] == "F")
    body = copy.deepcopy(scene["create"])
    for m in body["members"]:
        m["tradeId"] = ids[m["tradeId"]]
    return body


def make_member(api, uid: str = A) -> str:
    """両建てのまとまりのメンバー（答えのある取引）"""
    ids = make_group_trades(api, uid)
    assert api.post("/api/position-groups", uid, group_body(ids)).status_code == 201
    return ids["F"]


def date_only_iid(api, uid: str) -> str:
    put_default_account(api, uid, DATE_ONLY["settings"])
    return created(api.post("/api/instruments", uid, DATE_ONLY["instrument"]))


def make_exit_date_only(api, uid: str = A) -> str:
    """決済が日付だけ・エントリーに時刻のある答えのある取引（date-only.json の answered のエントリーを時刻に直す）"""
    body = copy.deepcopy(DATE_ONLY["answered"])
    exit_time = body["exit"]["time"]  # その日の日本時間の終わり
    for e in body["entries"]:
        e.pop("day")
        e["time"] = exit_time + 1 - 13 * 3_600_000  # 同じ日の 11:00
    body["instrumentId"] = date_only_iid(api, uid)
    return created(api.post("/api/trades", uid, body))


def make_entry_date_only(api, uid: str = A) -> str:
    """エントリーが日付だけの振り返り待ち（date-only.json の pending）"""
    body = {**copy.deepcopy(DATE_ONLY["pending"]), "instrumentId": date_only_iid(api, uid)}
    return created(api.post("/api/trades", uid, body))


# ── 入口と保存先を見る道具 ──


def request(api, tid: str, uid: str = A):
    return api.put(f"/api/trades/{tid}/bars-request", uid)


def cancel(api, tid: str, uid: str = A):
    return api.delete(f"/api/trades/{tid}/bars-request", uid)


def trade(api, tid: str, uid: str = A) -> dict:
    res = api.get(f"/api/trades/{tid}", uid)
    assert res.status_code == 200, res.get_json()
    return res.get_json()


def raw(api, tid: str, uid: str = A) -> dict | None:
    """保存先の文書（入口を通さない）"""
    doc = api.store.get_trade(uid, tid)
    return copy.deepcopy(doc) if doc is not None else None


def set_raw(api, tid: str, extra: dict, uid: str = A) -> None:
    if api.kind == "memory":
        api.store.users[uid]["trades"][tid].update(copy.deepcopy(extra))
    else:
        api.store._db().collection("users").document(uid).collection("trades").document(tid).update(extra)


def bars_value(body: dict) -> dict:
    value, issues = schema.validate_bars(body)
    assert issues == [], issues
    return value


# ══ 純関数 ══════════════════════════════════════


def test_issue_of_examples():
    t = jst(2026, 5, 11, 10, 0)
    assert bars_request.issue_of({"record": {"entries": [{"time": t}]}}) is None
    assert bars_request.issue_of({"record": {"entries": [{"day": "2026-11-05"}]}}) == "noEntryTime"
    assert bars_request.issue_of({"record": {"entries": [{"day": "2026-11-05"}, {"time": t}]}}) is None
    # 要約があれば時刻の有無によらず hasBars
    summary = {"timeframe": "5m", "count": 1, "firstTime": t, "lastTime": t}
    assert bars_request.issue_of({"record": {"entries": [{"time": t}]}, "bars": summary}) == "hasBars"
    assert bars_request.issue_of({"record": {"entries": [{"day": "2026-11-05"}]}, "bars": summary}) == "hasBars"
    # 振り返り待ち（原資産の価格の無いエントリー。C108）でも時刻があれば出せる
    pending = {"record": {"pendingReview": True, "entries": [{"quantity": 1, "time": t}]}}
    assert bars_request.issue_of(pending) is None
    assert bars_request.issue_of({"record": {}}) == "noEntryTime"


def test_request_of_and_without():
    assert bars_request.request_of(123) == {"requestedAt": 123}
    doc = {"record": {"side": "L"}, KEY: {"requestedAt": 1, "failure": {"reason": "noBars", "at": 2}}, "updatedAt": 5}
    before = copy.deepcopy(doc)
    out = bars_request.without(doc)
    assert out == {"record": {"side": "L"}, "updatedAt": 5}
    assert doc == before  # 入力を書き換えない
    assert bars_request.without(out) == out


def test_failure_reasons():
    assert bars_request.FAILURE_REASONS == ("noSymbol", "noBars", "priceMismatch", "currencyMismatch",
                                            "noBarAtTime", "writeRejected")  # fmt: skip


def test_app_does_not_import_tool():
    """KEEP-5: 依頼の純関数は管理用の道具を import しない"""
    import inspect

    assert "bars_attach" not in inspect.getsource(bars_request)


# ══ AC-1: 出せる取引・断る取引 ══════════════════════════════════════

ACCEPTED = {
    "pending": lambda api: make_pending(api)[0],
    "answered": make_t1,
    "option": make_option,
    "groupMember": make_member,
    "exitDateOnly": make_exit_date_only,
}


@pytest.mark.parametrize("scene", list(ACCEPTED))
def test_request_accepted_scenes(api, clock, scene):
    tid = ACCEPTED[scene](api)
    before = raw(api, tid)
    assert KEY not in before
    clock.advance(1_000)
    now = clock()
    res = request(api, tid)
    assert res.status_code == 200, res.get_json()
    got = res.get_json()[KEY]
    assert set(got) == {"requestedAt"}
    assert now <= got["requestedAt"] <= clock()
    # 保存先にも同じ印。ほかの鍵は updatedAt のほか変わらない
    after = raw(api, tid)
    assert after[KEY] == got
    assert {k: v for k, v in after.items() if k not in (KEY, "updatedAt")} == \
        {k: v for k, v in before.items() if k != "updatedAt"}
    assert after["updatedAt"] > before["updatedAt"]
    assert trade(api, tid)[KEY] == got


def _has_bars(api) -> str:
    tid = make_t1(api)
    assert api.put(f"/api/trades/{tid}/bars", A, b1()).status_code == 200
    return tid


REJECTED = {
    "entryDateOnly": (make_entry_date_only, 400,
                      {"error": "invalid", "issues": [{"field": KEY, "kind": "noEntryTime"}]}),
    "hasBars": (_has_bars, 409, {"error": "conflict", "reason": "hasBars"}),
}


@pytest.mark.parametrize("scene", list(REJECTED))
def test_request_rejected_scenes(api, scene):
    make, status, body = REJECTED[scene]
    tid = make(api)
    other = make_t1(api, B)
    before, other_before = raw(api, tid), raw(api, other, B)
    res = request(api, tid)
    assert res.status_code == status, res.get_json()
    assert res.get_json() == body
    assert raw(api, tid) == before
    assert raw(api, other, B) == other_before


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
def test_missing_other_user_and_bad_id_are_404(api, method):
    tid = make_t1(api)
    set_raw(api, tid, {KEY: {"requestedAt": 1}})
    before = raw(api, tid)
    call = request if method == "PUT" else cancel
    # 無い ID・ほかの利用者の取引・形の崩れた ID
    for target, uid in (("noSuchTrade", A), (tid, B), ("bad id!", A), ("..", A)):
        res = call(api, target, uid)
        assert res.status_code == 404, (target, res.get_json())
        assert res.get_json() == NOT_FOUND
    assert raw(api, tid) == before
    assert raw(api, tid, B) is None


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
def test_unknown_version_is_409(api, method):
    tid = make_t1(api)
    set_raw(api, tid, {"schemaVersion": trade_version.SCHEMA_VERSION + 1, KEY: {"requestedAt": 1}})
    before = raw(api, tid)
    res = (request if method == "PUT" else cancel)(api, tid)
    assert res.status_code == 409
    assert res.get_json() == {"error": "conflict", "reason": "unknownSchemaVersion"}
    assert raw(api, tid) == before


def test_routes_do_not_fall_to_trade(api):
    """GET …/bars-request は取引の GET の経路に落ちて ID の形で 404。DELETE …/bars-request は取引を消さない"""
    tid = make_t1(api)
    assert api.get(f"/api/trades/{tid}/bars-request", A).status_code == 404
    assert cancel(api, tid).status_code == 200
    assert trade(api, tid)["id"] == tid


def test_unauthenticated_is_401(api):
    tid = make_t1(api)
    assert api.put(f"/api/trades/{tid}/bars-request").status_code == 401
    assert api.delete(f"/api/trades/{tid}/bars-request").status_code == 401
    assert KEY not in raw(api, tid)


def test_unconfigured_is_503():
    from loss_note_api.app import create_app

    client = create_app({}).test_client()
    for method in ("PUT", "DELETE"):
        res = client.open("/api/trades/someTrade/bars-request", method=method)
        assert res.status_code == 503 and res.get_json() == {"error": "unavailable"}, method


# ══ AC-2: 出し直し・取り消し ══════════════════════════════════════


def test_rerequest_clears_failure(api, clock):
    tid = make_t1(api)
    old = clock()
    set_raw(api, tid, {KEY: {"requestedAt": old, "failure": {"reason": "noBars", "at": old + 1}}})
    clock.advance(60_000)
    now = clock()
    res = request(api, tid)
    assert res.status_code == 200, res.get_json()
    got = res.get_json()[KEY]
    assert "failure" not in got and got["requestedAt"] >= now > old
    assert raw(api, tid)[KEY] == got


def test_cancel_removes(api, clock):
    tid = make_t1(api)
    assert request(api, tid).status_code == 200
    before = raw(api, tid)
    clock.advance(1_000)
    res = cancel(api, tid)
    assert res.status_code == 200, res.get_json()
    assert KEY not in res.get_json()
    after = raw(api, tid)
    assert KEY not in after
    assert after["updatedAt"] > before["updatedAt"]
    assert {k: v for k, v in after.items() if k != "updatedAt"} == \
        {k: v for k, v in before.items() if k not in (KEY, "updatedAt")}
    # 理由のある印も取り消せる・要約のある取引でも取り消せる
    set_raw(api, tid, {KEY: {"requestedAt": 1, "failure": {"reason": "writeRejected", "at": 2}}})
    assert cancel(api, tid).status_code == 200
    assert KEY not in raw(api, tid)


def test_cancel_without_request_changes_nothing(api, clock):
    tid = make_t1(api)
    before = raw(api, tid)
    clock.advance(1_000)
    res = cancel(api, tid)
    assert res.status_code == 200, res.get_json()
    assert res.get_json() == trade(api, tid)
    assert raw(api, tid) == before  # updatedAt も進めない
    # 時刻のあるエントリーが無い取引でも取り消しは通る
    t2 = make_entry_date_only(api)
    before2 = raw(api, t2)
    assert cancel(api, t2).status_code == 200
    assert raw(api, t2) == before2


def test_response_without_request_unchanged(api):
    """KEEP-3: 印の無い取引の応答の鍵は今と同じ。出して取り消した後も同じ鍵"""
    tid = make_t1(api)
    plain = {"id", "schemaVersion", "createdAt", "updatedAt", "snapshot", "record"}
    assert set(trade(api, tid)) == plain
    assert request(api, tid).status_code == 200
    assert set(trade(api, tid)) == plain | {KEY}
    assert cancel(api, tid).status_code == 200
    assert set(trade(api, tid)) == plain


# ══ AC-3: 消え方と保ち方 ══════════════════════════════════════


def test_bars_put_clears_request(api):
    tid = make_t1(api)
    set_raw(api, tid, {KEY: {"requestedAt": 1, "failure": {"reason": "noBars", "at": 2}}})
    before = raw(api, tid)
    res = api.put(f"/api/trades/{tid}/bars", A, b1())
    assert res.status_code == 200, res.get_json()
    assert KEY not in res.get_json()
    after = raw(api, tid)
    assert KEY not in after and after["bars"]["count"] == 31
    # 要約と更新の時刻のほかは印を外しただけ
    assert {k: v for k, v in after.items() if k not in ("bars", "updatedAt")} == \
        {k: v for k, v in before.items() if k not in (KEY, "updatedAt")}
    # 足の付いた取引には出せない
    assert request(api, tid).status_code == 409


def test_bars_put_rejected_keeps_request(api):
    """範囲の外の足で断られた書き込みは印も残す（同じトランザクション）"""
    tid = make_t1(api)
    assert request(api, tid).status_code == 200
    before = raw(api, tid)
    far = bars_body(series(jst(2026, 6, 1, 9, 0), "5m", 10, seed=3))
    assert api.put(f"/api/trades/{tid}/bars", A, far).status_code == 400
    assert raw(api, tid) == before


def test_bars_write_with_expect_clears_request(api, clock):
    """管理用の道具の経路（expect を渡す bars_write.put）も印を外す"""
    tid, _ = make_pending(api)
    assert request(api, tid).status_code == 200
    entry = min(e["time"] for e in raw(api, tid)["record"]["entries"])
    value = bars_value(bars_body(series(entry - 12 * M5, "5m", 40, seed=33)))
    doc = bars_write.put(api.store, A, tid, value, clock, expect=lambda d: None)
    assert doc is not None and KEY not in doc
    assert KEY not in raw(api, tid) and raw(api, tid)["bars"]["count"] == 40
    assert bars_count(api, A) == 1


def test_bars_write_without_request_is_same(api, clock):
    """KEEP-1: 印の無い取引に足を付けた文書は今と同じ（要約と更新の時刻だけが変わる）"""
    tid = make_t1(api)
    before = raw(api, tid)
    doc = bars_write.put(api.store, A, tid, bars_value(b1()), clock)
    assert set(doc) == set(before) | {bars.KEY}
    assert {k: v for k, v in doc.items() if k not in (bars.KEY, "updatedAt")} == \
        {k: v for k, v in before.items() if k != "updatedAt"}


def _answer(api, tid, iid):
    answer = {**copy.deepcopy(PENDING["multiEntry"]["answer"]), "instrumentId": iid}
    return api.put(f"/api/trades/{tid}?expect=pending", A, answer)


def _edit(api, tid, iid):
    assert _answer(api, tid, iid).status_code == 200
    edit = {**copy.deepcopy(PENDING["multiEntry"]["answer"]), "instrumentId": iid, "brokenCondition": "98.5 を割る"}
    return api.put(f"/api/trades/{tid}", A, edit)


def _chart_put(api, tid, iid):
    return api.put(f"/api/trades/{tid}/charts/entry", A, raw=chart_png(), content_type="image/png")


def _chart_delete(api, tid, iid):
    assert _chart_put(api, tid, iid).status_code == 200
    return api.delete(f"/api/trades/{tid}/charts/entry", A)


def _emotions(api, tid, iid):
    return api.put("/api/trade-emotions", A, {"tradeIds": [tid], "tags": ["calm"]})


def _reflections(api, tid, iid):
    body = {"tradeIds": [tid], "good": {"topics": [], "notes": ["架空の一言"]}, "more": {"topics": [], "notes": []}}
    return api.put("/api/trade-reflections", A, body)


OTHER_WRITES = {
    "answer": _answer,
    "edit": _edit,
    "chartPut": _chart_put,
    "chartDelete": _chart_delete,
    "emotions": _emotions,
    "reflections": _reflections,
}


@pytest.mark.parametrize("name", list(OTHER_WRITES))
def test_other_writes_keep_request(api, name):
    tid, iid = make_pending(api)
    res = request(api, tid)
    assert res.status_code == 200
    mark = res.get_json()[KEY]
    res = OTHER_WRITES[name](api, tid, iid)
    assert res.status_code in (200, 204), (name, res.get_json())
    assert raw(api, tid)[KEY] == mark
    assert trade(api, tid)[KEY] == mark


def test_position_group_writes_keep_request(api):
    ids = make_group_trades(api)
    marks = {}
    for name, tid in ids.items():
        res = request(api, tid)
        assert res.status_code == 200
        marks[name] = res.get_json()[KEY]
    res = api.post("/api/position-groups", A, group_body(ids))
    assert res.status_code == 201, res.get_json()
    gid = res.get_json()["id"]
    for name, tid in ids.items():
        assert raw(api, tid)[KEY] == marks[name] and raw(api, tid)["positionGroupId"] == gid
    assert api.delete(f"/api/position-groups/{gid}", A).status_code == 204
    for name, tid in ids.items():
        assert raw(api, tid)[KEY] == marks[name] and "positionGroupId" not in raw(api, tid)


def test_delete_trade_removes_request(api):
    tid = make_t1(api)
    assert request(api, tid).status_code == 200
    assert api.delete(f"/api/trades/{tid}", A).status_code == 204
    assert raw(api, tid) is None
    assert api.get(f"/api/trades/{tid}", A).status_code == 404
    assert api.get(f"/api/trades/{tid}/bars", A).status_code == 404
    assert request(api, tid).status_code == 404


# ══ AC-4: 判定・版に入らない・一覧と書き出しに乗る ══════════════════════════════════════


def test_request_keeps_record_snapshot_version(api):
    scenes = {"pending": make_pending(api)[0], "answered": make_t1(api), "option": make_option(api)}
    fixed = ("schemaVersion", "record", "snapshot", "createdAt")
    versions = {}
    for name, tid in scenes.items():
        before = trade(api, tid)
        versions[name] = before["schemaVersion"]
        assert request(api, tid).status_code == 200
        mid = trade(api, tid)
        assert cancel(api, tid).status_code == 200
        after = trade(api, tid)
        for k in fixed:
            assert mid[k] == before[k] == after[k], (name, k)
    assert versions == {"pending": 3, "answered": 1, "option": 2}


def test_request_in_lists_and_export(api):
    tid = make_t1(api)
    plain = make_t1(api)
    mark = request(api, tid).get_json()[KEY]
    # 一覧（ページ分けあり / なし）
    for path in ("/api/trades", "/api/trades?limit=10"):
        items = {t["id"]: t for t in api.get(path, A).get_json()["items"]}
        assert items[tid][KEY] == mark and KEY not in items[plain], path
    # 範囲の一覧
    body = api.get(f"/api/trades?exitFrom={T1_EXIT - 1}&exitTo={T1_EXIT + 1}", A).get_json()
    items = {t["id"]: t for t in body["items"]}
    assert items[tid][KEY] == mark and KEY not in items[plain]
    # 書き出し
    exported = {t["id"]: t for t in api.get("/api/export", A).get_json()["trades"]}
    assert exported[tid][KEY] == mark and KEY not in exported[plain]


def test_request_in_group_members(api):
    """範囲の外のメンバー（groupMembers）にも印が乗る"""
    ids = make_group_trades(api)
    mark = request(api, ids["C"]).get_json()[KEY]
    assert api.post("/api/position-groups", A, group_body(ids)).status_code == 201
    f_exit = raw(api, ids["F"])["record"]["exit"]["time"]
    c_exit = raw(api, ids["C"])["record"]["exit"]["time"]
    assert c_exit > f_exit
    body = api.get(f"/api/trades?exitFrom={f_exit}&exitTo={f_exit + 1}", A).get_json()
    members = {t["id"]: t for t in body["groupMembers"]}
    assert members[ids["C"]][KEY] == mark
