"""振り返り待ち（Issue #363・設計書 C104・ADR-0032）の保存の形と入口。

- 共有の合成の fixture ``tests/fixtures/records/pending-review.json``（TS のテスト
  ``tests/ui/pending-review-fixture.test.ts`` が記録する画面の本文から作る）を本物の API に通す
- 作成と読み戻し（AC-1）・答えの欄を持つ振り返り待ちの本文の 400（AC-2）・埋める PUT が記録する画面の本文の直接の
  作成と同じ record になる（AC-4）・誤った埋める本文と戻す本文の 400 / 409（AC-5）・両建ての 409（AC-6）・
  事実の直し（例 E11）・ほかの利用者の 404（KEEP-5）・心理のタグ・Good / More・チャート・削除が今と同じに動く

保存先 2 つ（記憶・エミュレーターの Firestore）で同じテストを回す。値・名前・画像はすべて架空。
"""

import copy
import json
import logging

import pytest
from helpers.charts import chart_png
from helpers.records import load_fixture, put_default_account

from loss_note_api import logs, schema, trade_version

A = "pendingUserA"
B = "pendingUserB"
PLACEHOLDER = "INSTRUMENT"
FIXTURE = load_fixture("pending-review.json")
PENDING = {x["name"]: x for x in FIXTURE["pending"]}
DIRECT = {x["name"]: x for x in FIXTURE["direct"]}
PENDING_MISSING = {"error": "conflict", "reason": "pendingReviewMissing"}
# 答えの欄（schema.PENDING_ANSWER_FIELDS と TS の ANSWER_KEYS が同じ）
ANSWER_KEYS = (
    "lc", "riskPlan", "lcDecidedBeforeEntry", "lcMove", "timeframeChange", "brokenCondition", "lcLossPlanYen",
)  # fmt: skip


# ── 道具 ──


def add_instrument(api, uid: str, body: dict) -> str:
    for it in api.get("/api/instruments", uid).get_json()["items"]:
        if it["name"] == body["name"]:
            return it["id"]
    res = api.post("/api/instruments", uid, body)
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


def with_iid(body: dict, iid: str) -> dict:
    sent = copy.deepcopy(body)
    assert sent["instrumentId"] == PLACEHOLDER
    sent["instrumentId"] = iid
    return sent


def setup(api, name: str, uid: str = A) -> str:
    """振り返り待ちの名前の銘柄を足し、既定の口座の資金・許容リスクを入れる。銘柄の ID を返す"""
    put_default_account(api, uid, FIXTURE["settings"])
    return add_instrument(api, uid, PENDING[name]["instrument"])


def post(api, body: dict, uid: str = A) -> dict:
    res = api.post("/api/trades", uid, body)
    assert res.status_code == 201, res.get_json()
    return res.get_json()


def create_pending(api, name: str, uid: str = A) -> tuple[str, str]:
    """振り返り待ちを作る。(取引の ID, 銘柄の ID)"""
    iid = setup(api, name, uid)
    got = post(api, with_iid(PENDING[name]["body"], iid), uid)
    return got["id"], iid


def fill_body(direct: dict, iid: str) -> dict:
    """埋める PUT の本文（記録する画面の本文 + pendingReview: false）"""
    return {**with_iid(direct["body"], iid), "pendingReview": False}


def read(api, tid: str, uid: str = A) -> dict:
    res = api.get(f"/api/trades/{tid}", uid)
    assert res.status_code == 200, res.get_json()
    return res.get_json()


def issues_of(res) -> list[dict]:
    assert res.status_code == 400, res.get_json()
    body = res.get_json()
    assert body["error"] == "invalid"
    return body["issues"]


def raw_trade(api, uid: str, tid: str) -> dict:
    if api.kind == "memory":
        return json.loads(json.dumps(api.store.users[uid]["trades"][tid], sort_keys=True))
    ref = api.store._db().collection("users").document(uid).collection("trades").document(tid)
    return json.loads(json.dumps(ref.get().to_dict(), sort_keys=True, default=str))


# ── 本文の検査（純関数） ──


def test_validate_pending_drops_answers_requirement():
    """振り返り待ちの本文は 3 つのタップを必須にしない。印 true だけを保存し、答えの欄の鍵は無い"""
    body = with_iid(PENDING["E1"]["body"], "inst1")
    out, issues = schema.validate_trade(body)
    assert issues == []
    assert out["pendingReview"] is True
    for k in ANSWER_KEYS:
        assert k not in out
    assert all("lc" not in e for e in out["entries"])
    # 答えの欄の既定ではない欄（LC の根拠・決済の理由・窓・滑り・逆指値）は今どおり既定を埋める
    assert out["lcBasis"] == "chart"
    assert out["stopOrderPlaced"] == "unanswered"
    assert trade_version.version_of(out) == trade_version.PENDING_VERSION


def test_validate_false_is_dropped():
    """埋める本文の印 false は保存しない（出力は印の無い本文と同じ）"""
    body = with_iid(DIRECT["E2"]["body"], "inst1")
    plain, issues = schema.validate_trade(body)
    assert issues == []
    marked, issues = schema.validate_trade({**body, "pendingReview": False})
    assert issues == []
    assert "pendingReview" not in marked
    assert marked == plain


@pytest.mark.parametrize("value", [1, 0, "true", None, [], {}])
def test_validate_pending_type(value):
    body = {**with_iid(DIRECT["E2"]["body"], "inst1"), "pendingReview": value}
    out, issues = schema.validate_trade(body)
    assert out is None
    assert {"field": "pendingReview", "kind": "type"} in issues


def test_schema_answer_fields_match():
    """API の答えの欄の一覧は画面の ANSWER_KEYS と同じ"""
    assert schema.PENDING_ANSWER_FIELDS == ANSWER_KEYS


@pytest.mark.parametrize("item", FIXTURE["invalidCreate"], ids=lambda x: x["name"])
def test_validate_pending_answer(item):
    body = with_iid(item["body"], "inst1")
    out, issues = schema.validate_trade(body)
    assert out is None
    assert item["issue"] in issues


# ── 作成と読み戻し（AC-1） ──


@pytest.mark.parametrize("name", ["E1", "E4", "E12"])
def test_create_and_read_back(api, name):
    tid, iid = create_pending(api, name)
    got = read(api, tid)
    record = got["record"]
    assert got["schemaVersion"] == 3
    assert record["pendingReview"] is True
    for k in ANSWER_KEYS:
        assert k not in record, k
    assert all("lc" not in e for e in record["entries"])
    # 事実の欄は送った値のまま（為替・明細の損益・足・決済の注文の種類も）
    assert record == with_iid(PENDING[name]["body"], iid)
    assert got["snapshot"] == PENDING[name]["snapshot"]
    # 一覧でも同じ形
    items = {t["id"]: t for t in api.trades(A)}
    assert items[tid]["record"] == record
    # 保存の形（文書）にも答えの欄の鍵は無い
    raw = raw_trade(api, A, tid)
    assert raw["schemaVersion"] == 3
    assert raw["record"]["pendingReview"] is True


# ── 答えの欄を持つ振り返り待ちの作成（AC-2） ──


@pytest.mark.parametrize("item", FIXTURE["invalidCreate"], ids=lambda x: x["name"])
def test_create_with_answer_rejected(api, item):
    iid = setup(api, item["of"])
    before = len(api.trades(A))
    res = api.post("/api/trades", A, with_iid(item["body"], iid))
    assert item["issue"] in issues_of(res)
    assert len(api.trades(A)) == before


# ── 埋める（AC-4） ──


@pytest.mark.parametrize("name", ["E2", "E3", "E5", "E6", "E12"])
def test_fill_matches_direct(api, name):
    """埋めた取引の record は、記録する画面の同じ本文で直接作った取引の record と同じ（版も本文の形で 1 / 2 に戻る）"""
    direct = DIRECT[name]
    tid, iid = create_pending(api, direct["of"])
    res = api.put(f"/api/trades/{tid}", A, fill_body(direct, iid))
    assert res.status_code == 200, res.get_json()
    filled = res.get_json()
    assert "pendingReview" not in filled["record"]
    straight = post(api, with_iid(direct["body"], iid))
    assert filled["record"] == straight["record"]
    assert filled["snapshot"] == straight["snapshot"]
    want = 2 if "legs" in direct["body"] else 1
    assert filled["schemaVersion"] == straight["schemaVersion"] == want
    assert read(api, tid)["record"] == straight["record"]


# ── 誤った埋める本文・戻す本文（AC-5） ──


@pytest.mark.parametrize("item", FIXTURE["badFill"], ids=lambda x: x["name"])
def test_bad_fill_rejected(api, item):
    tid, iid = create_pending(api, item["of"])
    before = read(api, tid)
    res = api.put(f"/api/trades/{tid}", A, with_iid(item["body"], iid))
    assert item["issue"] in issues_of(res)
    after = read(api, tid)
    assert after["record"] == before["record"]
    assert after["schemaVersion"] == before["schemaVersion"] == 3


def test_reopen_rejected(api):
    """例 E10: 埋めた取引に振り返り待ちの本文 → 400 reopen・A のまま"""
    tid, iid = create_pending(api, "E1")
    assert api.put(f"/api/trades/{tid}", A, fill_body(DIRECT["E2"], iid)).status_code == 200
    before = read(api, tid)
    res = api.put(f"/api/trades/{tid}", A, with_iid(PENDING["E1"]["body"], iid))
    assert {"field": "pendingReview", "kind": "reopen"} in issues_of(res)
    after = read(api, tid)
    assert after == before
    assert "pendingReview" not in after["record"]


def test_reopen_rejected_for_plain_trade(api):
    """答えのある取引（直接作った取引）にも振り返り待ちの本文は 400"""
    iid = setup(api, "E1")
    tid = post(api, with_iid(DIRECT["E2"]["body"], iid))["id"]
    res = api.put(f"/api/trades/{tid}", A, with_iid(PENDING["E1"]["body"], iid))
    assert {"field": "pendingReview", "kind": "reopen"} in issues_of(res)


def test_no_key_conflict(api, caplog, monkeypatch):
    """振り返り待ちを知らない画面の本文（印の鍵なし）は 409・何も書かない・決まった語だけをログに出す"""
    tid, iid = create_pending(api, "E1")
    before = raw_trade(api, A, tid)
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(logs.logger, "propagate", True)
    res = api.put(f"/api/trades/{tid}", A, with_iid(FIXTURE["noKey"]["body"], iid))
    assert res.status_code == 409
    assert res.get_json() == PENDING_MISSING
    assert raw_trade(api, A, tid) == before
    unique = {(r.created, r.getMessage()) for r in caplog.records}
    events = [json.loads(m) for _c, m in unique if "trade_pending_review_missing" in m]
    assert events == [{"event": "trade_pending_review_missing"}]
    assert tid not in caplog.text


def test_plain_trade_accepts_false(api):
    """答えのある取引への印 false は受けて捨てる（今の本文と同じ）"""
    iid = setup(api, "E1")
    tid = post(api, with_iid(DIRECT["E2"]["body"], iid))["id"]
    res = api.put(f"/api/trades/{tid}", A, fill_body(DIRECT["E2"], iid))
    assert res.status_code == 200, res.get_json()
    assert "pendingReview" not in res.get_json()["record"]


# ── 事実の直し（例 E11） ──


def test_fact_edit_keeps_pending(api):
    tid, iid = create_pending(api, FIXTURE["factEdit"]["of"])
    res = api.put(f"/api/trades/{tid}", A, with_iid(FIXTURE["factEdit"]["body"], iid))
    assert res.status_code == 200, res.get_json()
    got = read(api, tid)
    assert got["record"]["pendingReview"] is True
    assert got["record"]["exit"]["price"] == 99.4
    assert got["schemaVersion"] == 3


# ── 両建て（AC-6） ──


def test_group_rejected(api):
    """振り返り待ちの E1（本玉 L）と判定の出る S の取引（決済の代わり）を結ぶ → 409・まとまりも逆参照も作らない"""
    tid, iid = create_pending(api, "E1")
    hedge = post(api, with_iid(DIRECT["E5"]["body"], iid))["id"]
    mems = [{"tradeId": tid, "role": "main"}, {"tradeId": hedge, "role": "hedge"}]
    res = api.post("/api/position-groups", A, {"members": mems})
    assert res.status_code == 409
    assert res.get_json() == {"error": "conflict", "reason": "pendingReview"}
    assert api.get("/api/position-groups", A).get_json()["items"] == []
    for t in (tid, hedge):
        assert "positionGroupId" not in read(api, t)


def test_group_update_rejected(api):
    """答えのある 2 件のまとまりへ振り返り待ちを足す PUT → 409・まとまりは前のまま"""
    tid, iid = create_pending(api, "E1")
    main = post(api, with_iid(DIRECT["E2"]["body"], iid))["id"]
    hedge = post(api, with_iid(DIRECT["E5"]["body"], iid))["id"]
    res = api.post("/api/position-groups", A, {"members": [{"tradeId": main, "role": "main"},
                                                           {"tradeId": hedge, "role": "hedge"}]})  # fmt: skip
    assert res.status_code == 201, res.get_json()
    group = res.get_json()
    mems = [{"tradeId": main, "role": "main"}, {"tradeId": tid, "role": "main"}, {"tradeId": hedge, "role": "hedge"}]
    res = api.put(f"/api/position-groups/{group['id']}", A, {"members": mems})
    assert res.status_code == 409
    assert res.get_json() == {"error": "conflict", "reason": "pendingReview"}
    assert api.get("/api/position-groups", A).get_json()["items"] == [group]
    assert "positionGroupId" not in read(api, tid)


def test_group_after_fill(api):
    """埋めた取引は結べる"""
    tid, iid = create_pending(api, "E1")
    assert api.put(f"/api/trades/{tid}", A, fill_body(DIRECT["E2"], iid)).status_code == 200
    hedge = post(api, with_iid(DIRECT["E5"]["body"], iid))["id"]
    res = api.post("/api/position-groups", A, {"members": [{"tradeId": tid, "role": "main"},
                                                           {"tradeId": hedge, "role": "hedge"}]})  # fmt: skip
    assert res.status_code == 201, res.get_json()


# ── ほかの利用者（KEEP-5） ──


def test_other_user_404(api):
    tid, iid = create_pending(api, "E1")
    setup(api, "E1", B)
    assert api.get(f"/api/trades/{tid}", B).status_code == 404
    assert api.put(f"/api/trades/{tid}", B, with_iid(FIXTURE["factEdit"]["body"], iid)).status_code == 404
    assert api.put(f"/api/trades/{tid}", B, fill_body(DIRECT["E2"], iid)).status_code == 404
    assert api.put(f"/api/trades/{tid}", B, with_iid(FIXTURE["noKey"]["body"], iid)).status_code == 404
    res = api.call("PUT", f"/api/trades/{tid}/charts/entry", B, raw=chart_png(), content_type="image/png")
    assert res.status_code == 404
    assert api.delete(f"/api/trades/{tid}", B).status_code == 404
    # A の取引は振り返り待ちのまま
    assert read(api, tid)["record"]["pendingReview"] is True


# ── 今と同じに動く入口（ルール 6） ──


def test_side_entries_still_work(api):
    """心理のタグ・Good / More・チャートの差し替えは振り返り待ちでも今と同じ（record を変えない）・削除は 204"""
    tid, _ = create_pending(api, "E1")
    before = read(api, tid)["record"]
    res = api.put("/api/trade-emotions", A, {"tradeIds": [tid], "tags": ["fear"]})
    assert res.status_code == 200, res.get_json()
    res = api.put("/api/trade-reflections", A, {"tradeIds": [tid], "good": {"topics": ["cutEarly"], "notes": []},
                                                 "more": {"topics": [], "notes": []}})  # fmt: skip
    assert res.status_code == 200, res.get_json()
    res = api.call("PUT", f"/api/trades/{tid}/charts/entry", A, raw=chart_png(), content_type="image/png")
    assert res.status_code == 200, res.get_json()
    got = read(api, tid)
    assert got["record"] == before
    assert got["schemaVersion"] == 3
    assert got["emotionTags"] == ["fear"]
    assert got["reflection"]["good"]["topics"] == ["cutEarly"]
    assert set(got["charts"]) == {"entry"}
    assert api.delete(f"/api/trades/{tid}", A).status_code == 204
    assert api.get(f"/api/trades/{tid}", A).status_code == 404


# ── 書き出しの JSON の往復（Issue #369 の AC-9・例 E20・設計書 C105） ──


@pytest.mark.parametrize("name", ["E1", "E4", "E12"])
def test_export_roundtrip(api, name):
    """書き出しの取引に振り返り待ちの印が残り答えの欄が無い。その record をそのまま作成の本文で送ると 201 で、読み戻すと
    同じ record（事実の欄・印・銘柄の ID）"""
    tid, _ = create_pending(api, name)
    res = api.get("/api/export", A)
    assert res.status_code == 200, res.get_json()
    exported = next(t for t in res.get_json()["trades"] if t["id"] == tid)
    record = exported["record"]
    assert record["pendingReview"] is True
    for k in ANSWER_KEYS:
        assert k not in record, k
    assert all("lc" not in e for e in record["entries"])
    again = post(api, copy.deepcopy(record))
    assert again["id"] != tid
    got = read(api, again["id"])
    assert got["record"] == record
    assert got["schemaVersion"] == 3


# ── 原資産の価格の無い足つきの振り返り待ち（Issue #377・設計書 C108。例 E20・E21） ──

NO_UNDERLYING = FIXTURE["noUnderlying"]


def create_no_underlying(api, uid: str = A) -> tuple[str, str]:
    """向き・原資産の価格の無い振り返り待ちを作る。(取引の ID, 銘柄の ID)"""
    put_default_account(api, uid, FIXTURE["settings"])
    iid = add_instrument(api, uid, NO_UNDERLYING["instrument"])
    return post(api, with_iid(NO_UNDERLYING["body"], iid), uid)["id"], iid


def test_validate_no_underlying_accepts_missing_facts():
    """振り返り待ち・足ありは向き・建てたとき / 決済したときの原資産を省ける（保存の本文にも鍵が無い）"""
    out, issues = schema.validate_trade(with_iid(NO_UNDERLYING["body"], "inst1"))
    assert issues == []
    assert "side" not in out
    assert "price" not in out["entries"][0]
    assert "price" not in out["exit"]
    assert trade_version.version_of(out) == trade_version.PENDING_VERSION


@pytest.mark.parametrize("key", ["side", "entry", "exit"])
def test_validate_no_underlying_each_alone(key):
    """3 つは別々に省ける（ほかの 2 つがあってもよい）"""
    body = with_iid(NO_UNDERLYING["body"], "inst1")
    body["side"] = "L"
    body["entries"][0]["price"] = 37000
    body["exit"]["price"] = 36800
    if key == "side":
        del body["side"]
    else:
        target = body["entries"][0] if key == "entry" else body["exit"]
        del target["price"]
    out, issues = schema.validate_trade(body)
    assert issues == []


@pytest.mark.parametrize("item", NO_UNDERLYING["invalid"], ids=lambda x: x["name"])
def test_validate_no_underlying_rejected(item):
    """振り返り待ちでない・足の無い振り返り待ちは今どおり 3 つが必須（KEEP-6）"""
    out, issues = schema.validate_trade(with_iid(item["body"], "inst1"))
    assert out is None
    # 振り返り待ちでない本文は答えの欄も必須（今どおり）。3 つの required が必ず入る
    for issue in item["issues"]:
        assert issue in issues


def test_create_no_underlying(api):
    """例 E20: 201・読み戻しも向き・2 つの価格の鍵が無い・版 3。同じ本文で振り返り待ちでない → 400・足なし → 400"""
    tid, iid = create_no_underlying(api)
    got = read(api, tid)
    assert got["schemaVersion"] == 3
    assert got["record"] == with_iid(NO_UNDERLYING["body"], iid)
    assert got["snapshot"] == NO_UNDERLYING["snapshot"]
    raw = raw_trade(api, A, tid)
    assert "side" not in raw["record"]
    assert "price" not in raw["record"]["entries"][0]
    assert "price" not in raw["record"]["exit"]
    before = len(api.trades(A))
    for item in NO_UNDERLYING["invalid"]:
        res = api.post("/api/trades", A, with_iid(item["body"], iid))
        got = issues_of(res)
        for issue in item["issues"]:
            assert issue in got, item["name"]
    assert len(api.trades(A)) == before


def test_fact_edit_no_underlying(api):
    """例 E21: 振り返り待ちのまま原資産の 2 つの価格を足す PUT → 200・振り返り待ちのまま・判定の欄なし"""
    tid, iid = create_no_underlying(api)
    res = api.put(f"/api/trades/{tid}", A, with_iid(NO_UNDERLYING["factEdit"], iid))
    assert res.status_code == 200, res.get_json()
    assert res.get_json()["record"]["pendingReview"] is True
    got = read(api, tid)
    assert got["record"] == with_iid(NO_UNDERLYING["factEdit"], iid)
    assert got["record"]["entries"][0]["price"] == 37000
    assert got["record"]["exit"]["price"] == 36800
    assert "side" not in got["record"]
    assert got["schemaVersion"] == 3
    for k in ANSWER_KEYS:
        assert k not in got["record"], k
    # 向きも足せる（振り返り待ちのまま）
    with_side = {**with_iid(NO_UNDERLYING["factEdit"], iid), "side": "L"}
    res = api.put(f"/api/trades/{tid}", A, with_side)
    assert res.status_code == 200, res.get_json()
    assert read(api, tid)["record"]["side"] == "L"


def test_answer_no_underlying_requires_facts(api):
    """答えの PUT（pendingReview: false）は向き・2 つの価格が必須 → 400・保存済みの文書は変わらない"""
    tid, iid = create_no_underlying(api)
    before = raw_trade(api, A, tid)
    body = {
        **with_iid(NO_UNDERLYING["body"], iid),
        "pendingReview": False,
        "lc": 36400,
        "lcDecidedBeforeEntry": True,
        "lcMove": {"kind": "none"},
        "timeframeChange": "none",
    }
    issues = issues_of(api.put(f"/api/trades/{tid}", A, body))
    for field in ("side", "entries[0].price", "exit.price"):
        assert {"field": field, "kind": "required"} in issues
    assert raw_trade(api, A, tid) == before


def test_group_no_underlying_rejected(api):
    """KEEP-4: 原資産の価格の無い振り返り待ちも両建てに結べない（409 pendingReview・まとまりを作らない）"""
    tid, _ = create_no_underlying(api)
    iid = setup(api, "E1")
    hedge = post(api, with_iid(DIRECT["E5"]["body"], iid))["id"]
    mems = [{"tradeId": tid, "role": "main"}, {"tradeId": hedge, "role": "hedge"}]
    res = api.post("/api/position-groups", A, {"members": mems})
    assert res.status_code == 409
    assert res.get_json() == {"error": "conflict", "reason": "pendingReview"}
    assert api.get("/api/position-groups", A).get_json()["items"] == []


def test_export_no_underlying(api):
    """KEEP-7: 書き出しの JSON に鍵を省いた record がそのまま入り、そのまま作成の本文で送ると 201・同じ record"""
    tid, _ = create_no_underlying(api)
    res = api.get("/api/export", A)
    assert res.status_code == 200, res.get_json()
    record = next(t for t in res.get_json()["trades"] if t["id"] == tid)["record"]
    assert "side" not in record
    assert "price" not in record["entries"][0]
    assert "price" not in record["exit"]
    again = post(api, copy.deepcopy(record))
    assert read(api, again["id"])["record"] == record


# ── エントリーが 2 つ以上の振り返り待ち（#378・設計書 C106 の改訂） ──

MULTI_ENTRY = FIXTURE["multiEntry"]


def test_answer_multi_entry(api):
    """AC-6: エントリーが 2 つ以上の振り返り待ちに、答えの画面が作る本文で ?expect=pending の PUT → 200・
    振り返り待ちでなく、エントリーは 2 件のまま（LC は取引に 1 つ・エントリーに LC なし）。読み直しも同じ"""
    put_default_account(api, A, FIXTURE["settings"])
    iid = add_instrument(api, A, MULTI_ENTRY["instrument"])
    tid = post(api, with_iid(MULTI_ENTRY["body"], iid))["id"]
    assert read(api, tid)["schemaVersion"] == 3
    res = api.put(f"/api/trades/{tid}?expect=pending", A, with_iid(MULTI_ENTRY["answer"], iid))
    assert res.status_code == 200, res.get_json()
    got = read(api, tid)
    record = got["record"]
    assert "pendingReview" not in record
    assert record["lc"] == 99
    assert record["entries"] == MULTI_ENTRY["body"]["entries"]
    assert len(record["entries"]) == 2
    assert all("lc" not in e for e in record["entries"])
    assert got["snapshot"] == MULTI_ENTRY["snapshot"]
    assert got["schemaVersion"] == 1
    # 2 回目の答え（ほかの画面で先に答えが入った）は 409 notPending で何も書かない
    again = api.put(f"/api/trades/{tid}?expect=pending", A, with_iid(MULTI_ENTRY["answer"], iid))
    assert again.status_code == 409
    assert read(api, tid) == got
