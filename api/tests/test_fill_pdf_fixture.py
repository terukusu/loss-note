"""決済済み取引の PDF（#391・設計書 C107 の「#391 の PDF」）から取り込む画面が作る作成の本文を本物の API に通す。

- 共有の合成の fixture ``tests/fixtures/records/fill-pdf.json``（TS のテスト
  ``tests/ui/fill-pdf-fixture.test.ts`` が合成の PDF を画面の純関数 readFillFile → buildImport で読んで作る）を
  POST /api/trades に送る
- KEEP-2: 本文の検査と取引の版を変えずに 201・読み戻すと振り返り待ち・出どころ「明細」・答えの欄なし・
  送った事実のまま・取引番号を持たない（新しい欄を足さない）

保存先 2 つ（記憶・エミュレーターの Firestore）で同じテストを回す。値・名前はすべて架空。
"""

import copy

from helpers.records import load_fixture, put_default_account

A = "fillPdfA"
FIXTURE = load_fixture("fill-pdf.json")
ANSWER_KEYS = (
    "lc", "riskPlan", "lcDecidedBeforeEntry", "lcMove", "timeframeChange", "brokenCondition", "lcLossPlanYen",
)  # fmt: skip


def setup(api) -> dict[str, str]:
    put_default_account(api, A, FIXTURE["settings"])
    ids: dict[str, str] = {}
    for mark, body in FIXTURE["instruments"].items():
        res = api.post("/api/instruments", A, body)
        assert res.status_code == 201, res.get_json()
        ids[mark] = res.get_json()["id"]
    return ids


def test_pdf_bodies_created_as_pending(api):
    ids = setup(api)
    assert len(FIXTURE["pdf"]) == 5
    for body in FIXTURE["pdf"]:
        sent = copy.deepcopy(body)
        sent["instrumentId"] = ids[sent["instrumentId"]]
        res = api.post("/api/trades", A, sent)
        assert res.status_code == 201, res.get_json()
        got = api.get(f"/api/trades/{res.get_json()['id']}", A).get_json()
        rec = got["record"]
        assert rec["pendingReview"] is True
        assert rec["source"] == "statement"
        for k in ANSWER_KEYS:
            assert k not in rec
        assert rec["side"] == body["side"]
        assert rec["entries"] == body["entries"]
        assert rec["exit"] == body["exit"]
        assert rec["fees"] == []
        assert rec.get("statementPnlYen") == body.get("statementPnlYen")
        assert "deal" not in rec and "dealId" not in rec
    times = [b["exit"]["time"] for b in FIXTURE["pdf"]]
    day = 86_400_000
    res = api.get(f"/api/trades?exitFrom={min(times) - day}&exitTo={max(times) + day + 1}", A)
    assert res.status_code == 200, res.get_json()
    assert len(res.get_json()["items"]) == 5
