"""約定の履歴から取り込む画面（#364・設計書 C107）が作る作成の本文を本物の API に通す。

- 共有の合成の fixture ``tests/fixtures/records/fill-import.json``（TS のテスト
  ``tests/ui/fill-import-fixture.test.ts`` が画面の純関数 buildImport から作る）を POST /api/trades に送る
- 201・読み戻すと振り返り待ち・出どころ「明細」・答えの欄なし（AC-8）、口座 B の資金・許容リスクを写す（AC-15）、
  決済の範囲の一覧に出る（記録済みを読む道）、ほかの利用者の銘柄・口座を指した本文は 400 notFound（KEEP-6）

保存先 2 つ（記憶・エミュレーターの Firestore）で同じテストを回す。値・名前はすべて架空。
"""

import copy

from helpers.records import load_fixture, put_default_account

A = "fillImportA"
B = "fillImportB"
FIXTURE = load_fixture("fill-import.json")
ANSWER_KEYS = (
    "lc", "riskPlan", "lcDecidedBeforeEntry", "lcMove", "timeframeChange", "brokenCondition", "lcLossPlanYen",
)  # fmt: skip


def setup(api, uid: str = A) -> dict[str, str]:
    """既定の口座の資金と 2 つの銘柄を足し、印 → ID の表を返す（口座 B も足す）"""
    put_default_account(api, uid, FIXTURE["settings"])
    ids: dict[str, str] = {}
    for mark, body in FIXTURE["instruments"].items():
        res = api.post("/api/instruments", uid, body)
        assert res.status_code == 201, res.get_json()
        ids[mark] = res.get_json()["id"]
    res = api.post("/api/accounts", uid, FIXTURE["accountB"])
    assert res.status_code == 201, res.get_json()
    ids["ACCOUNT_B"] = res.get_json()["id"]
    return ids


def sent(body: dict, ids: dict[str, str]) -> dict:
    out = copy.deepcopy(body)
    out["instrumentId"] = ids[out["instrumentId"]]
    if "accountId" in out:
        out["accountId"] = ids[out["accountId"]]
    return out


def test_e24_created_as_pending(api):
    """E24: 2 件とも 201・読み戻すと振り返り待ち・出どころ「明細」・答えの欄なし・送った事実のまま"""
    ids = setup(api)
    for body in FIXTURE["e24"]:
        res = api.post("/api/trades", A, sent(body, ids))
        assert res.status_code == 201, res.get_json()
        got = api.get(f"/api/trades/{res.get_json()['id']}", A).get_json()
        rec = got["record"]
        assert rec["pendingReview"] is True
        assert rec["source"] == "statement"
        for k in ANSWER_KEYS:
            assert k not in rec
        assert all("lc" not in e for e in rec["entries"])
        assert rec["entries"] == body["entries"]
        assert rec["exit"] == body["exit"]
        assert rec.get("statementPnlYen") == body.get("statementPnlYen")
        assert "positionGroupId" not in got


def test_e4_two_entries_and_fees(api):
    ids = setup(api)
    body = FIXTURE["e4"][0]
    res = api.post("/api/trades", A, sent(body, ids))
    assert res.status_code == 201, res.get_json()
    rec = res.get_json()["record"]
    assert len(rec["entries"]) == 2
    assert rec["fees"] == body["fees"]
    assert rec["exit"]["reason"] == "lc"
    assert rec["stopOrderPlaced"] == "placed"


def test_e25_account_b_snapshot(api):
    """E25: 口座 B を選んだ本文 → 取引の口座は B・資金と許容リスクは B の値（AC-15）"""
    ids = setup(api)
    res = api.post("/api/trades", A, sent(FIXTURE["e25"][0], ids))
    assert res.status_code == 201, res.get_json()
    got = res.get_json()
    assert got["record"]["accountId"] == ids["ACCOUNT_B"]
    assert got["snapshot"]["capitalYen"] == FIXTURE["accountB"]["capitalYen"]
    assert got["snapshot"]["riskTolerancePct"] == FIXTURE["accountB"]["riskTolerancePct"]


def test_saved_range_lists_imported(api):
    """記録済みを読む道（決済の時刻の範囲の一覧）に取り込んだ取引が出る"""
    ids = setup(api)
    for body in FIXTURE["e24"]:
        assert api.post("/api/trades", A, sent(body, ids)).status_code == 201
    times = [b["exit"]["time"] for b in FIXTURE["e24"]]
    day = 86_400_000
    res = api.get(f"/api/trades?exitFrom={min(times) - day}&exitTo={max(times) + day + 1}", A)
    assert res.status_code == 200, res.get_json()
    assert len(res.get_json()["items"]) == 2


def test_other_users_instrument_and_account_are_not_found(api):
    """KEEP-6: ほかの利用者の銘柄・口座を指した本文は 400 invalid（notFound）で、何も作らない"""
    ids_a = setup(api, A)
    put_default_account(api, B, FIXTURE["settings"])
    res = api.post("/api/trades", B, sent(FIXTURE["e24"][0], ids_a))
    assert res.status_code == 400
    assert res.get_json()["issues"] == [{"field": "instrumentId", "kind": "notFound"}]
    own = api.post("/api/instruments", B, FIXTURE["instruments"]["INSTRUMENT_A"]).get_json()["id"]
    body = {**sent(FIXTURE["e25"][0], ids_a), "instrumentId": own}
    res = api.post("/api/trades", B, body)
    assert res.status_code == 400
    assert res.get_json()["issues"] == [{"field": "accountId", "kind": "notFound"}]
    assert api.get("/api/trades", B).get_json()["items"] == []


def test_option_positions_created_as_pending_without_underlying(api):
    """#377 の AC-7: オプションのポジションの本文（足あり・向きと原資産の価格なし）が 201・
    読み戻すと振り返り待ちのまま、向き・建てたとき / 決済したときの原資産の鍵が無く、
    足・決済の時点・明細の損益・手数料は送ったまま"""
    ids = setup(api)
    for body in FIXTURE["options"]:
        assert "side" not in body and "price" not in body["entries"][0] and "price" not in body["exit"]
        res = api.post("/api/trades", A, sent(body, ids))
        assert res.status_code == 201, res.get_json()
        rec = api.get(f"/api/trades/{res.get_json()['id']}", A).get_json()["record"]
        assert rec["pendingReview"] is True
        assert "side" not in rec
        assert "price" not in rec["entries"][0] and "price" not in rec["exit"]
        for k in ANSWER_KEYS:
            assert k not in rec
        assert rec["legs"] == body["legs"]
        assert rec["exit"] == body["exit"]
        assert rec.get("statementPnlYen") == body.get("statementPnlYen")
        assert rec["fees"] == body["fees"]
    assert [b["exit"]["orderType"] for b in FIXTURE["options"]] == ["limit", "expiry", "limit"]


def test_csv_bodies_created_as_pending(api):
    """#392 の KEEP-2: 約定の履歴の CSV から組んだ本文（建玉ごとの行をまとめたエントリー 2 つ・注文の種類は分からない・
    手数料は決済の行の 4 つの和）が 201・読み戻すと振り返り待ち・出どころ「明細」・答えの欄なし・送った事実のまま"""
    ids = setup(api)
    assert len(FIXTURE["csv"]) == 3
    for body in FIXTURE["csv"]:
        res = api.post("/api/trades", A, sent(body, ids))
        assert res.status_code == 201, res.get_json()
        rec = api.get(f"/api/trades/{res.get_json()['id']}", A).get_json()["record"]
        assert rec["pendingReview"] is True
        assert rec["source"] == "statement"
        for k in ANSWER_KEYS:
            assert k not in rec
        assert rec["side"] == body["side"]
        assert rec["entries"] == body["entries"]
        assert rec["exit"] == body["exit"]
        assert rec["exit"]["orderType"] == "unknown"
        assert rec["fees"] == body["fees"]
        assert rec.get("statementPnlYen") == body.get("statementPnlYen")
    assert len(FIXTURE["csv"][2]["entries"]) == 2


def test_csv_option_positions_created_as_pending(api):
    """#392 の AC-6・KEEP-2: 約定の履歴の CSV のオプションの行から組んだポジションの本文（例 #8 の決済した足・例 #9 の
    満期で消えた足。向きと原資産の価格なし・注文の種類は分からない / 満期）が 201・
    読み戻すと振り返り待ちのまま送った事実"""
    ids = setup(api)
    assert len(FIXTURE["csvOptions"]) == 2
    for body in FIXTURE["csvOptions"]:
        assert "side" not in body and "price" not in body["entries"][0] and "price" not in body["exit"]
        res = api.post("/api/trades", A, sent(body, ids))
        assert res.status_code == 201, res.get_json()
        rec = api.get(f"/api/trades/{res.get_json()['id']}", A).get_json()["record"]
        assert rec["pendingReview"] is True
        assert rec["source"] == "statement"
        assert "side" not in rec
        for k in ANSWER_KEYS:
            assert k not in rec
        assert rec["legs"] == body["legs"]
        assert rec["exit"] == body["exit"]
        assert rec["fees"] == body["fees"]
        assert rec.get("statementPnlYen") == body.get("statementPnlYen")
    assert [b["exit"]["orderType"] for b in FIXTURE["csvOptions"]] == ["unknown", "expiry"]
