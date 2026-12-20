"""株の約定履歴の CSV から取り込む画面（#393・設計書 C117）が作る本文を本物の API に通す。

- 共有の合成の fixture ``tests/fixtures/records/fill-stock.json``（TS のテスト
  ``tests/ui/fill-stock-fixture.test.ts`` が画面の純関数 buildImport から作る）
- 一覧に無い銘柄の追加の本文（原資産 = 銘柄コード・株式・現物・CFD・乗数 1・JPY）が 201 で、同じ値を返す（AC-9）
- 例 #1・#4・#8 の取引の本文が 201・読み戻すと振り返り待ち・エントリーの日付・日付だけの決済が送ったまま（AC-7）

保存先 2 つ（記憶・エミュレーターの Firestore）で同じテストを回す。値・名前はすべて架空。
"""

import copy

from helpers.records import load_fixture, put_default_account

A = "fillStockA"
FIXTURE = load_fixture("fill-stock.json")
MARK = "INSTRUMENT_X"


def add_instrument(api) -> str:
    put_default_account(api, A, FIXTURE["settings"])
    res = api.post("/api/instruments", A, FIXTURE["addition"])
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


def test_addition_body(api):
    """AC-9: 追加の本文を受け、名前・原資産・原資産の種類・商品の形・乗数・価格の通貨が送った値"""
    put_default_account(api, A, FIXTURE["settings"])
    res = api.post("/api/instruments", A, FIXTURE["addition"])
    assert res.status_code == 201, res.get_json()
    got = res.get_json()
    for k, v in FIXTURE["addition"].items():
        assert got[k] == v, k


def test_bodies_created_as_pending(api):
    """AC-7: 3 件とも 201・読み戻すと振り返り待ち・entries[0].day・exit.dateOnly・exit.time が送った値"""
    iid = add_instrument(api)
    assert len(FIXTURE["bodies"]) == 3
    for body in FIXTURE["bodies"]:
        sent = copy.deepcopy(body)
        assert sent["instrumentId"] == MARK
        sent["instrumentId"] = iid
        res = api.post("/api/trades", A, sent)
        assert res.status_code == 201, res.get_json()
        rec = api.get(f"/api/trades/{res.get_json()['id']}", A).get_json()["record"]
        assert rec["pendingReview"] is True
        assert rec["source"] == "statement"
        assert rec["entries"] == body["entries"]
        assert "time" not in rec["entries"][0]
        assert rec["exit"]["dateOnly"] is True
        assert rec["exit"]["time"] == body["exit"]["time"]
        assert rec.get("statementPnlYen") == body.get("statementPnlYen")
        assert rec["fees"] == body["fees"]
