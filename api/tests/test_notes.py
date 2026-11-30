"""気づき（Issue #86・設計書 C96・4.4・ADR-0031）の保存と入口。

``users/{uid}/notes/{id}``。作る・一覧・直す・消す、本文の検査、ほかの利用者の分離、並び、結んだ取引が消えた後、
書き出し。AC-1〜AC-4・AC-8・KEEP-5。保存先 2 つ（記憶・エミュレーターの Firestore）で回す。値はすべて架空。
"""

import copy
import json

import pytest
from helpers.records import t1

from loss_note_api import notes, schema

A = "noteUserA"
B = "noteUserB"
PATH = "/api/notes"


def raw_notes(api, uid: str) -> dict[str, dict]:
    if api.kind == "memory":
        return copy.deepcopy(api.store.users.get(uid, {}).get("notes", {}))
    col = api.store._db().collection("users").document(uid).collection("notes")
    return {s.id: s.to_dict() for s in col.stream()}


def raw_trades(api, uid: str) -> str:
    if api.kind == "memory":
        docs = api.store.users.get(uid, {}).get("trades", {})
    else:
        col = api.store._db().collection("users").document(uid).collection("trades")
        docs = {s.id: s.to_dict() for s in col.stream()}
    return json.dumps(docs, sort_keys=True, ensure_ascii=False)


def new_trade(api, uid: str, exit_time: int = 1_700_000_000_000) -> str:
    inst = api.instrument(uid, f"INST{exit_time}")
    res = api.post("/api/trades", uid, t1(inst["id"], exit={"time": exit_time, "price": 101}))
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


def items(api, uid: str) -> list[dict]:
    res = api.get(PATH, uid)
    assert res.status_code == 200, res.get_json()
    return res.get_json()["items"]


def post(api, uid: str, **body):
    base = {"date": "2026-11-20", "text": "押し目買いは上位足の流れの向きだけ", "tradeIds": []}
    return api.post(PATH, uid, {**base, **body})


# ── AC-1: 往復 ──


def test_ac1_create_list_update_delete(api):
    """E1・E2: 作る → 一覧 → 直す → 一覧 → 消す → 一覧"""
    t_a, t_b = new_trade(api, A, 1_700_000_000_000), new_trade(api, A, 1_700_000_100_000)
    e1 = post(api, A)
    assert e1.status_code == 201, e1.get_json()
    n1 = e1.get_json()
    assert n1["date"] == "2026-11-20" and n1["text"] == "押し目買いは上位足の流れの向きだけ" and n1["tradeIds"] == []
    assert n1["schemaVersion"] == 1 and n1["createdAt"] == n1["updatedAt"]
    e2 = post(api, A, date="2026-11-21", text="指標の前に入ると\nLC が滑る", tradeIds=[t_a, t_b])
    assert e2.status_code == 201
    n2 = e2.get_json()
    body = api.get(PATH, A).get_json()
    assert [n["id"] for n in body["items"]] == [n2["id"], n1["id"]]
    assert body["items"][0]["text"] == "指標の前に入ると\nLC が滑る"
    assert body["items"][0]["tradeIds"] == [t_a, t_b]
    assert {t["id"] for t in body["trades"]} == {t_a, t_b}
    assert body["truncated"] is False
    # 一覧の取引は取引の一覧の API と同じ形
    listed = {t["id"]: t for t in api.trades(A)}
    for t in body["trades"]:
        assert t == listed[t["id"]]
    # 直す: 取引を外し、内容を変える（作った時刻は保ち、直した時刻は進む）
    put = api.put(f"{PATH}/{n2['id']}", A, {"date": "2026-11-19", "text": "  直した  ", "tradeIds": [t_b]})
    assert put.status_code == 200, put.get_json()
    p = put.get_json()
    assert p["text"] == "直した" and p["date"] == "2026-11-19" and p["tradeIds"] == [t_b]
    assert p["createdAt"] == n2["createdAt"] and p["updatedAt"] > n2["updatedAt"]
    assert [n["id"] for n in items(api, A)] == [n1["id"], n2["id"]]
    # 消す
    assert api.delete(f"{PATH}/{n1['id']}", A).status_code == 204
    assert [n["id"] for n in items(api, A)] == [n2["id"]]
    assert api.delete(f"{PATH}/{n1['id']}", A).status_code == 404


def test_ac1_trade_ids_optional_and_crlf(api):
    res = api.post(PATH, A, {"date": "2026-11-20", "text": "1 行目\r\n2 行目\r3 行目"})
    assert res.status_code == 201, res.get_json()
    assert res.get_json()["tradeIds"] == [] and res.get_json()["text"] == "1 行目\n2 行目\n3 行目"


def test_ac1_trades_untouched(api):
    """KEEP-5: 結んでも取引の文書は変わらない"""
    tid = new_trade(api, A)
    before = raw_trades(api, A)
    assert post(api, A, tradeIds=[tid]).status_code == 201
    assert raw_trades(api, A) == before


# ── AC-2: 本文の検査 ──


@pytest.mark.parametrize(
    ("body", "kind"),
    [
        ({"date": "2026-11-20", "text": "   "}, "required"),  # E4
        ({"date": "2026-11-20", "text": "あ" * (notes.MAX_TEXT + 1)}, "length"),  # E5
        ({"date": "2026-11-20", "text": "x", "tradeIds": [f"t{i}" for i in range(21)]}, "count"),  # E6
        ({"date": "2026-11-20", "text": "x", "tradeIds": ["t1", "t1"]}, "duplicate"),
        ({"date": "2026-02-30", "text": "x"}, "format"),
        ({"date": "2026/11/20", "text": "x"}, "format"),
        ({"date": "1999-12-31", "text": "x"}, "range"),
        ({"text": "x"}, "required"),
        ({"date": "2026-11-20", "text": "a‮b"}, "control"),
        ({"date": "2026-11-20", "text": "a b"}, "control"),
        ({"date": "2026-11-20", "text": 1}, "type"),
    ],
)
def test_ac2_invalid_bodies(api, body, kind):
    res = api.post(PATH, A, body)
    assert res.status_code == 400, res.get_json()
    assert kind in {i["kind"] for i in res.get_json()["issues"]}
    assert raw_notes(api, A) == {}


def test_ac2_max_text_ok(api):
    res = api.post(PATH, A, {"date": "2026-11-20", "text": "あ" * notes.MAX_TEXT})
    assert res.status_code == 201


def test_ac2_missing_or_others_trade_404(api):
    """E7: 無い取引・ほかの利用者の取引・形の崩れた ID は 404 で何も書かない"""
    mine = new_trade(api, A)
    theirs = new_trade(api, B)
    for ids in (["noSuchTrade1"], [mine, theirs], ["bad-id!"]):
        res = post(api, A, tradeIds=ids)
        assert res.status_code == 404, ids
    assert raw_notes(api, A) == {}
    n = post(api, A, tradeIds=[mine]).get_json()
    res = api.put(f"{PATH}/{n['id']}", A, {"date": "2026-11-20", "text": "x", "tradeIds": [theirs]})
    assert res.status_code == 404
    assert items(api, A)[0]["tradeIds"] == [mine]


# ── AC-3: ほかの利用者 ──


def test_ac3_other_user(api):
    """E10: B は A の気づきを読めない・直せない・消せない"""
    n = post(api, A).get_json()
    assert items(api, B) == []
    assert api.put(f"{PATH}/{n['id']}", B, {"date": "2026-11-20", "text": "x"}).status_code == 404
    assert api.delete(f"{PATH}/{n['id']}", B).status_code == 404
    assert items(api, A)[0]["text"] == n["text"]
    assert api.get(PATH).status_code == 401


def test_ac3_bad_path_id(api):
    assert api.put(f"{PATH}/bad-id!", A, {"date": "2026-11-20", "text": "x"}).status_code == 404
    assert api.delete(f"{PATH}/bad-id!", A).status_code == 404


# ── AC-4: 並び ──


def test_ac4_order(api, clock):
    """E3: 11/18 に A、11/20 に B、11/20 に後から C → C・B・A"""
    a = post(api, A, date="2026-11-18", text="A").get_json()
    clock.advance(10)
    b = post(api, A, date="2026-11-20", text="B").get_json()
    clock.advance(10)
    c = post(api, A, date="2026-11-20", text="C").get_json()
    assert [n["id"] for n in items(api, A)] == [c["id"], b["id"], a["id"]]


def test_sort_key_pure():
    rows = [("b", {"date": "2026-11-20", "createdAt": 1}), ("a", {"date": "2026-11-20", "createdAt": 1}),
            ("c", {"date": "2026-12-01", "createdAt": 0}), ("d", {"date": "2025-01-01", "createdAt": 9})]  # fmt: skip
    assert [r[0] for r in sorted(rows, key=notes.sort_key)] == ["c", "a", "b", "d"]


# ── 結んだ取引が消えた（AC-5 の API の側・KEEP-5）──


def test_deleted_trade_kept_in_note(api):
    """E8: 取引を消しても気づきは残り、ID も残る。一覧の trades には今ある取引だけ"""
    t1_, t2_ = new_trade(api, A, 1_700_000_000_000), new_trade(api, A, 1_700_000_100_000)
    n = post(api, A, tradeIds=[t1_, t2_]).get_json()
    assert api.delete(f"/api/trades/{t2_}", A).status_code == 204
    body = api.get(PATH, A).get_json()
    assert body["items"][0]["tradeIds"] == [t1_, t2_]
    assert [t["id"] for t in body["trades"]] == [t1_]
    # 消えた取引の ID のまま直すと 404、外せば保存できる
    put = {"date": "2026-11-20", "text": "x"}
    assert api.put(f"{PATH}/{n['id']}", A, {**put, "tradeIds": [t1_, t2_]}).status_code == 404
    assert api.put(f"{PATH}/{n['id']}", A, {**put, "tradeIds": [t1_]}).status_code == 200


def test_unknown_version_conflict(api):
    n = post(api, A).get_json()
    if api.kind == "memory":
        api.store.users[A]["notes"][n["id"]]["schemaVersion"] = 2
    else:
        api.store._db().collection("users").document(A).collection("notes").document(n["id"]).update(
            {"schemaVersion": 2})  # fmt: skip
    res = api.put(f"{PATH}/{n['id']}", A, {"date": "2026-11-20", "text": "x"})
    assert res.status_code == 409 and res.get_json()["reason"] == "unknownSchemaVersion"
    assert api.delete(f"{PATH}/{n['id']}", A).status_code == 409


# ── AC-8: 書き出し ──


def test_ac8_export_has_notes(api):
    tid = new_trade(api, A)
    post(api, A, tradeIds=[tid])
    post(api, B, text="B だけの気づき")
    body = api.get("/api/export", A).get_json()
    assert body["notes"] == items(api, A)
    assert "B だけの気づき" not in json.dumps(body, ensure_ascii=False)


def test_validate_note_pure():
    value, issues, bad = schema.validate_note({"date": "2026-11-20", "text": " a\tb "})
    assert value == {"date": "2026-11-20", "text": "a\tb", "tradeIds": []} and issues == [] and bad is False
    _, _, bad = schema.validate_note({"date": "2026-11-20", "text": "a", "tradeIds": ["../x"]})
    assert bad is True
    _, issues, _ = schema.validate_note({"date": "2026-11-20", "text": "a", "extra": 1})
    assert {"field": "", "kind": "unknownField"} in issues
