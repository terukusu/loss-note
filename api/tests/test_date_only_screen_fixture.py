"""日付だけの取引（Issue #393 PR-C・設計書 C116）に、答え・編集の画面が送る PUT の本文を本物の API が受ける。

共有の合成の fixture ``tests/fixtures/records/date-only-screen.json`` は TS のテスト
（``tests/ui/date-only-screen-fixture.test.ts``）が画面の純関数（``timesOnlyRecord``・``answerMergedOf``・``mergedOf`` →
``sentRecord``）から作る。元の記録を POST で作り、画面の本文を PUT して 200・日付だけの欄と振り返り待ちの印が
期待どおり、409 ``dateOnlyMissing`` にならないことを確かめる（AC-12・AC-13・AC-14）。
保存先 2 つ（記憶・エミュレーターの Firestore）で回す。値・名前はすべて架空。
"""

import copy

import pytest
from helpers.records import load_fixture, put_default_account

A = "dateOnlyScreenUserA"
PLACEHOLDER = "INSTRUMENT"
SOURCE = load_fixture("date-only.json")
SCENES = {s["name"]: s for s in load_fixture("date-only-screen.json")["scenes"]}


def _iid(api) -> str:
    put_default_account(api, A, SOURCE["settings"])
    for it in api.get("/api/instruments", A).get_json()["items"]:
        if it["name"] == SOURCE["instrument"]["name"]:
            return it["id"]
    res = api.post("/api/instruments", A, SOURCE["instrument"])
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


def _with_iid(body: dict, iid: str) -> dict:
    sent = copy.deepcopy(body)
    assert sent["instrumentId"] == PLACEHOLDER
    sent["instrumentId"] = iid
    return sent


def _put(api, name: str) -> dict:
    scene = SCENES[name]
    iid = _iid(api)
    res = api.post("/api/trades", A, _with_iid(scene["original"], iid))
    assert res.status_code == 201, res.get_json()
    tid = res.get_json()["id"]
    res = api.put(f"/api/trades/{tid}{scene['query']}", A, _with_iid(scene["body"], iid))
    assert res.status_code == 200, (name, res.get_json())
    got = res.get_json()
    assert api.get(f"/api/trades/{tid}", A).get_json()["record"] == got["record"]
    return got["record"]


def test_scene_names():
    assert list(SCENES) == ["timesOnly", "answer", "editUnchanged", "timesOnlyMulti"]


def test_times_only(api):
    """AC-12: 振り返り待ちのまま・エントリーの時刻 = 日本時間 11/02 10:15・決済は日付だけのまま"""
    got = _put(api, "timesOnly")
    sent = SCENES["timesOnly"]["body"]
    assert got["pendingReview"] is True
    assert got["entries"][0]["time"] == sent["entries"][0]["time"]
    assert "day" not in got["entries"][0]
    assert got["exit"]["dateOnly"] is True
    assert got["exit"]["time"] == SOURCE["pending"]["exit"]["time"]
    assert "lc" not in got


def test_answer_keeps_date_only(api):
    """AC-13: 時・分を空のまま答える → 答えのある取引・日付だけのまま"""
    got = _put(api, "answer")
    assert "pendingReview" not in got
    assert got["entries"][0]["day"] == "2026-11-02"
    assert got["exit"]["dateOnly"] is True
    assert got["lc"] == 980


def test_edit_unchanged(api):
    """AC-14: 何も変えずに保存 → 保存済みの日付だけの値のまま（409 にならない）"""
    got = _put(api, "editUnchanged")
    assert got["entries"] == SOURCE["answered"]["entries"]
    assert got["exit"]["dateOnly"] is True
    assert got["exit"]["time"] == SOURCE["answered"]["exit"]["time"]


def test_times_only_multi(api):
    """2 つのエントリー: 2 つ目だけ時刻・決済の印を外す（dateOnly: false は保存しない）"""
    got = _put(api, "timesOnlyMulti")
    sent = SCENES["timesOnlyMulti"]["body"]
    assert got["pendingReview"] is True
    assert got["entries"][0]["day"] == "2026-11-02"
    assert got["entries"][1]["time"] == sent["entries"][1]["time"]
    assert "day" not in got["entries"][1]
    assert "dateOnly" not in got["exit"]
    assert got["exit"]["time"] == sent["exit"]["time"]


@pytest.mark.parametrize("name", ["timesOnly", "answer", "editUnchanged", "timesOnlyMulti"])
def test_bodies_send_date_only_key(name):
    """画面の本文は決済に dateOnly の鍵を必ず持つ（PR-A の 409 dateOnlyMissing の約束）"""
    assert isinstance(SCENES[name]["body"]["exit"]["dateOnly"], bool)
