"""日付だけの時刻（Issue #393・設計書 C115・4.2）の保存の形と入口（PR-A）。

- 共有の合成の fixture ``tests/fixtures/records/date-only.json``（TS のテスト
  ``tests/core/date-only-fixture.test.ts`` が ``core/date-only.ts`` で作る）を本物の API に通す
- 保存と読み戻し（1 件・一覧・決済の時刻の範囲・書き出し。AC-1）・断る本文（AC-2）・日付だけを知らない画面の PUT の 409
  （AC-3）・印を外す PUT（AC-4）・足の PUT の 400 ``noEntryTime``（AC-5）・両建ての 400（AC-18）・日付だけを
  持たない取引の形が変わらないこと（KEEP-2）

保存先 2 つ（記憶・エミュレーターの Firestore）で同じテストを回す。値・名前はすべて架空。
"""

import copy
import json
import logging

import pytest
from helpers.bars import bars_body, bars_count, jst, series
from helpers.records import load_fixture, put_default_account, t1

from loss_note_api import date_only, logs, position_groups, schema, trade_version

A = "dateOnlyUserA"
PLACEHOLDER = "INSTRUMENT"
FIXTURE = load_fixture("date-only.json")
INVALID = {x["name"]: x for x in FIXTURE["invalid"]}
DATE_ONLY_MISSING = {"error": "conflict", "reason": "dateOnlyMissing"}


# ── 道具 ──


def add_instrument(api, body: dict, uid: str = A) -> str:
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


def setup(api, uid: str = A) -> str:
    put_default_account(api, uid, FIXTURE["settings"])
    return add_instrument(api, FIXTURE["instrument"], uid)


def post(api, body: dict, uid: str = A) -> dict:
    res = api.post("/api/trades", uid, body)
    assert res.status_code == 201, res.get_json()
    return res.get_json()


def create(api, name: str = "pending", uid: str = A) -> tuple[str, str]:
    """fixture の本文（pending / answered）で取引を作る。(取引の ID, 銘柄の ID)"""
    iid = setup(api, uid)
    return post(api, with_iid(FIXTURE[name], iid), uid)["id"], iid


def read(api, tid: str, uid: str = A) -> dict:
    res = api.get(f"/api/trades/{tid}", uid)
    assert res.status_code == 200, res.get_json()
    return res.get_json()


def ranged(api, rng: dict, uid: str = A) -> list[dict]:
    res = api.get(f"/api/trades?exitFrom={rng['exitFrom']}&exitTo={rng['exitTo']}", uid)
    assert res.status_code == 200, res.get_json()
    return res.get_json()["items"]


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


def assert_date_only(record: dict, sent: dict) -> None:
    """日付だけの欄が送った値のまま（AC-1）"""
    assert record["entries"][0]["day"] == sent["entries"][0]["day"]
    assert "time" not in record["entries"][0]
    assert record["exit"]["dateOnly"] is True
    assert record["exit"]["time"] == sent["exit"]["time"]


# ── 純関数（date_only.py。TS の core/date-only.ts と同じ値） ──


def test_day_ends_match_fixture():
    """日の終わりの表は TS の dayEndOf と同じ（保存できない日付は None）"""
    for day, want in FIXTURE["dayEnds"].items():
        assert date_only.day_end_ms(day) == want, day


def test_day_end_hand_example():
    # 2026-11-05 の日本時間の終わり = 2026-11-06 0:00 JST の 1 ms 前 = 2026-11-05T14:59:59.999Z
    assert date_only.day_end_ms("2026-11-05") == jst(2026, 11, 6) - 1
    assert date_only.jst_day_of(jst(2026, 11, 6) - 1) == "2026-11-05"
    assert date_only.jst_day_of(jst(2026, 11, 6)) == "2026-11-06"
    assert date_only.is_day_end(jst(2026, 11, 6) - 1)
    assert not date_only.is_day_end(jst(2026, 11, 6))
    assert not date_only.is_day_end(jst(2026, 11, 6) - 2)


def test_day_end_property():
    """任意の日 d（2000〜2099）で日の終わりの日付は d・1 ms 後は翌日・日の終わりの判定が当たる"""
    import datetime
    import random

    rng = random.Random(393)
    start = datetime.date(2000, 1, 1)
    for _ in range(2000):
        d = start + datetime.timedelta(days=rng.randint(0, 36_524))
        end = date_only.day_end_ms(d.isoformat())
        assert end is not None
        assert date_only.jst_day_of(end) == d.isoformat()
        assert date_only.jst_day_of(end + 1) == (d + datetime.timedelta(days=1)).isoformat()
        assert date_only.is_day_end(end)
        assert not date_only.is_day_end(end + 1) and not date_only.is_day_end(end - 1)


def test_jst_day_of_matches_read_limits():
    from loss_note_api import read_limits

    for ms in (0, jst(2026, 11, 5, 23, 59), jst(2026, 11, 6), jst(2099, 12, 31, 23, 59)):
        assert date_only.jst_day_of(ms) == read_limits.jst_day(ms)


def test_has_date_only():
    assert date_only.has_date_only(FIXTURE["pending"])
    assert date_only.has_date_only({**FIXTURE["pending"], "exit": {"time": 1}})
    assert date_only.has_date_only({"entries": [{"quantity": 1}], "exit": {"time": 1, "dateOnly": True}})
    assert not date_only.has_date_only(FIXTURE["legacyPut"])
    for t in load_fixture("full-record.json")["trades"]:
        assert not date_only.has_date_only(t["record"])


# ── 本文の検査（純関数） ──


def test_validate_keeps_date_only_fields():
    out, issues = schema.validate_trade(with_iid(FIXTURE["pending"], "inst1"))
    assert issues == []
    assert out["entries"][0] == {"day": "2026-11-02", "price": 1000, "quantity": 100}
    assert out["exit"]["dateOnly"] is True
    assert out["exit"]["time"] == FIXTURE["pending"]["exit"]["time"]
    # 版は上げない（振り返り待ちの 3 のまま。答えのある取引は 1）
    assert trade_version.version_of(out) == trade_version.PENDING_VERSION
    out, issues = schema.validate_trade(with_iid(FIXTURE["answered"], "inst1"))
    assert issues == []
    assert trade_version.version_of(out) == trade_version.LEGACY_VERSION


def test_validate_date_only_false_is_dropped():
    """dateOnly: false は保存しない（鍵の無い本文と同じ出力）"""
    body = with_iid(FIXTURE["timed"], "inst1")
    out, issues = schema.validate_trade(body)
    assert issues == []
    assert "dateOnly" not in out["exit"]
    plain = copy.deepcopy(body)
    del plain["exit"]["dateOnly"]
    assert schema.validate_trade(plain)[0] == out


@pytest.mark.parametrize("item", FIXTURE["invalid"], ids=lambda x: x["name"])
def test_validate_rejects_fixture(item):
    out, issues = schema.validate_trade(with_iid(item["body"], "inst1"))
    assert out is None
    assert item["issue"] in issues


# ── AC-1: 保存と読み戻し ──


@pytest.mark.parametrize("name", ["pending", "answered"])
def test_roundtrip_one_list_range_export(api, name):
    """1 件・一覧・決済の時刻の範囲・書き出しで日付だけの欄が送った値のまま。範囲は日本時間の決済の日にだけ入る"""
    iid = setup(api)
    sent = with_iid(FIXTURE[name], iid)
    created = post(api, sent)
    tid = created["id"]
    assert_date_only(created["record"], sent)
    assert_date_only(read(api, tid)["record"], sent)
    listed = next(t for t in api.trades(A) if t["id"] == tid)
    assert_date_only(listed["record"], sent)
    in_day = ranged(api, FIXTURE["range"]["day"])
    assert [t["id"] for t in in_day] == [tid]
    assert_date_only(in_day[0]["record"], sent)
    assert ranged(api, FIXTURE["range"]["next"]) == []
    res = api.get("/api/export", A)
    assert res.status_code == 200, res.get_json()
    exported = next(t for t in res.get_json()["trades"] if t["id"] == tid)
    assert_date_only(exported["record"], sent)
    # 書き出しの record をそのまま作成の本文にしても通る（往復）
    again = post(api, copy.deepcopy(exported["record"]))
    assert read(api, again["id"])["record"] == exported["record"]


# ── AC-2: 断る本文 ──


@pytest.mark.parametrize("item", FIXTURE["invalid"], ids=lambda x: x["name"])
def test_rejects_invalid(api, item):
    iid = setup(api)
    if item.get("instrument") == "option":
        iid = add_instrument(api, FIXTURE["optionInstrument"])
    res = api.post("/api/trades", A, with_iid(item["body"], iid))
    assert item["issue"] in issues_of(res)
    assert api.trades(A) == []


@pytest.mark.parametrize(
    ("entry", "issue"),
    [
        ({"day": "2026/11/02"}, {"field": "entries[0].day", "kind": "format"}),
        ({"day": "2026-02-29"}, {"field": "entries[0].day", "kind": "format"}),
        ({"day": "2026-11-02\n"}, {"field": "entries[0].day", "kind": "format"}),
        ({"day": 20261102}, {"field": "entries[0].day", "kind": "format"}),
        ({"day": "1999-12-31"}, {"field": "entries[0].day", "kind": "range"}),
        ({"day": "2100-01-01"}, {"field": "entries[0].day", "kind": "range"}),
    ],
)
def test_schema_day_format_and_range(entry, issue):
    body = with_iid(FIXTURE["pending"], "inst1")
    body["entries"][0] = {"price": 1000, "quantity": 100, **entry}
    out, issues = schema.validate_trade(body)
    assert out is None
    assert issues == [issue]


@pytest.mark.parametrize("value", [1, "true", None, [], {}])
def test_schema_date_only_type(value):
    body = with_iid(FIXTURE["pending"], "inst1")
    body["exit"]["dateOnly"] = value
    out, issues = schema.validate_trade(body)
    assert out is None
    assert issues == [{"field": "exit.dateOnly", "kind": "type"}]


@pytest.mark.parametrize(("delta", "ok"), [(-1, False), (0, True), (1, False)])
def test_schema_day_end_edges(delta, ok):
    """日の終わりの ±1 ms（+1 ms は翌日の 0 時 = 日の終わりでない）"""
    body = with_iid(FIXTURE["pending"], "inst1")
    body["exit"]["time"] += delta
    out, issues = schema.validate_trade(body)
    if ok:
        assert issues == []
    else:
        assert {"field": "exit.time", "kind": "dayEnd"} in issues


def test_schema_day_same_as_exit_day_and_timed_exit():
    """エントリーの日と決済の日が同じなら通る。決済が日付だけでなくても日の順は見る"""
    body = with_iid(FIXTURE["pending"], "inst1")
    body["entries"][0]["day"] = "2026-11-05"
    assert schema.validate_trade(body)[1] == []
    timed_exit = with_iid(FIXTURE["pending"], "inst1")
    timed_exit["exit"] = {**timed_exit["exit"], "time": jst(2026, 11, 5, 14, 0)}
    del timed_exit["exit"]["dateOnly"]
    assert schema.validate_trade(timed_exit)[1] == []
    timed_exit["entries"][0]["day"] = "2026-11-06"
    assert schema.validate_trade(timed_exit)[1] == [{"field": "entries[0].day", "kind": "afterExit"}]


def test_schema_with_legs_both_fields():
    out, issues = schema.validate_trade(with_iid(INVALID["withLegs"]["body"], "inst1"))
    assert out is None
    assert {"field": "entries[0].day", "kind": "withLegs"} in issues
    assert {"field": "exit.dateOnly", "kind": "withLegs"} in issues


# ── AC-3・AC-4: 直し ──


def test_put_without_date_only_key_409(api, caplog, monkeypatch):
    """日付だけを知らない画面の本文（day と dateOnly を落とした埋める PUT）→ 409・文書は変わらない（updatedAt も）・
    決まった語だけをログに出す"""
    tid, iid = create(api)
    before = raw_trade(api, A, tid)
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(logs.logger, "propagate", True)
    res = api.put(f"/api/trades/{tid}", A, with_iid(FIXTURE["legacyPut"], iid))
    assert res.status_code == 409
    assert res.get_json() == DATE_ONLY_MISSING
    assert raw_trade(api, A, tid) == before
    unique = {(r.created, r.getMessage()) for r in caplog.records}
    events = [json.loads(m) for _c, m in unique if "trade_date_only_missing" in m]
    assert events == [{"event": "trade_date_only_missing"}]
    assert tid not in caplog.text


def test_put_without_key_409_for_entry_day_only(api):
    """D3: 決済に時刻があり、エントリーだけが日付の保存済みでも、鍵の無い本文は 409"""
    iid = setup(api)
    body = with_iid(FIXTURE["pending"], iid)
    body["exit"] = {**body["exit"], "time": jst(2026, 11, 5, 14, 0)}
    del body["exit"]["dateOnly"]
    tid = post(api, body)["id"]
    before = raw_trade(api, A, tid)
    sent = copy.deepcopy(body)
    sent["entries"][0] = {"price": 1000, "quantity": 100}
    res = api.put(f"/api/trades/{tid}", A, sent)
    assert res.status_code == 409
    assert res.get_json() == DATE_ONLY_MISSING
    assert raw_trade(api, A, tid) == before
    # 鍵（false）を付ければ通る
    sent["exit"]["dateOnly"] = False
    assert api.put(f"/api/trades/{tid}", A, sent).status_code == 200


def test_put_with_key_keeps_date_only(api):
    """日付だけを知る画面の本文（鍵 true）は日付だけのまま直せる（振り返り待ちのまま事実を直す）"""
    tid, iid = create(api)
    sent = with_iid(FIXTURE["pending"], iid)
    sent["exit"]["price"] = 940
    res = api.put(f"/api/trades/{tid}", A, sent)
    assert res.status_code == 200, res.get_json()
    got = res.get_json()["record"]
    assert_date_only(got, sent)
    assert got["exit"]["price"] == 940
    assert got["pendingReview"] is True


def test_put_clears_date_only(api):
    """AC-4: dateOnly: false と本物の時刻 → 応答に日付だけの欄が無く、時刻が送った値"""
    tid, iid = create(api)
    sent = with_iid(FIXTURE["timed"], iid)
    res = api.put(f"/api/trades/{tid}", A, sent)
    assert res.status_code == 200, res.get_json()
    got = res.get_json()["record"]
    assert "dateOnly" not in got["exit"]
    assert "day" not in got["entries"][0]
    assert got["entries"][0]["time"] == sent["entries"][0]["time"]
    assert got["exit"]["time"] == sent["exit"]["time"]
    assert read(api, tid)["record"] == got
    # 印が外れた後は鍵の無い本文も通る（日付だけを持たない取引の今の形）
    plain = copy.deepcopy(sent)
    del plain["exit"]["dateOnly"]
    assert api.put(f"/api/trades/{tid}", A, plain).status_code == 200


def test_put_answer_keeps_date_only(api):
    """例 21: 時刻を入れずに答える埋める PUT（鍵 true）→ 答えのある日付だけの取引"""
    tid, iid = create(api)
    sent = {**with_iid(FIXTURE["answered"], iid), "pendingReview": False}
    res = api.put(f"/api/trades/{tid}", A, sent)
    assert res.status_code == 200, res.get_json()
    got = res.get_json()
    assert "pendingReview" not in got["record"]
    assert got["schemaVersion"] == trade_version.LEGACY_VERSION
    assert_date_only(got["record"], sent)


# ── AC-5: 足の入口 ──


def test_bars_put_no_entry_time(api):
    """日付だけのエントリーは時刻の無いエントリーと同じ（範囲は 11/02 を含む足でも 400 noEntryTime）"""
    tid, _ = create(api)
    body = bars_body(series(jst(2026, 11, 2, 9, 0), "5m", 60, seed=393))
    res = api.put(f"/api/trades/{tid}/bars", A, body)
    assert issues_of(res) == [{"field": "bars", "kind": "noEntryTime"}]
    assert "bars" not in read(api, tid)
    assert api.get(f"/api/trades/{tid}/bars", A).status_code == 404
    assert bars_count(api, A) == 0


# ── AC-18・D5: 両建て ──


def _hedge(api, iid: str) -> str:
    """決済の代わり（S・時刻つき・答えのある取引）"""
    body = t1(iid, side="S", lc=1100, entries=[{"price": 1000, "quantity": 100, "time": jst(2026, 11, 2, 10)}],
              exit={"time": jst(2026, 11, 5, 14), "price": 950, "reason": "lc"})  # fmt: skip
    return post(api, body)["id"]


@pytest.mark.parametrize("name", ["pending", "answered"])
def test_group_rejects_date_only(api, name):
    """日付だけの取引（振り返り待ちも答えのある取引も）をメンバーにする → 400（振り返り待ちの 409 より先）・
    何も書かない"""
    tid, iid = create(api, name)
    hedge = _hedge(api, iid)
    mems = [{"tradeId": tid, "role": "main"}, {"tradeId": hedge, "role": "hedge"}]
    res = api.post("/api/position-groups", A, {"members": mems})
    assert issues_of(res) == [{"field": "members[0].tradeId", "kind": "dateOnly"}]
    assert api.get("/api/position-groups", A).get_json()["items"] == []
    for t in (tid, hedge):
        assert "positionGroupId" not in read(api, t)


def test_member_to_date_only_409(api):
    """D5: まとまりのメンバーの取引を日付だけにする PUT → 409 inPositionGroup・まとまりも取引も変わらない"""
    iid = setup(api)
    main_body = t1(iid, lc=900, entries=[{"price": 1000, "quantity": 100, "time": jst(2026, 11, 2, 10)}],
                   exit={"time": jst(2026, 11, 5, 14), "price": 950, "reason": "other"})  # fmt: skip
    main = post(api, main_body)["id"]
    hedge = _hedge(api, iid)
    mems = [{"tradeId": main, "role": "main"}, {"tradeId": hedge, "role": "hedge"}]
    res = api.post("/api/position-groups", A, {"members": mems})
    assert res.status_code == 201, res.get_json()
    groups = api.get("/api/position-groups", A).get_json()["items"]
    before = raw_trade(api, A, main)
    sent = copy.deepcopy(main_body)
    sent["entries"][0] = {"day": "2026-11-02", "price": 1000, "quantity": 100}
    res = api.put(f"/api/trades/{main}", A, sent)
    assert res.status_code == 409
    assert res.get_json() == {"error": "conflict", "reason": position_groups.IN_POSITION_GROUP}
    assert raw_trade(api, A, main) == before
    assert api.get("/api/position-groups", A).get_json()["items"] == groups


# ── KEEP-2: 日付だけを持たない取引の形 ──


def test_other_records_have_no_date_only(api):
    """全項目の取引・振り返り待ちの本文・dateOnly: false の取引の応答に day・dateOnly が出ず、保存の形も鍵を持たない"""
    iid = setup(api)
    bodies = [*(t["record"] for t in load_fixture("full-record.json")["trades"]),
              *(p["body"] for p in load_fixture("pending-review.json")["pending"] if "legs" not in p["body"]),
              FIXTURE["timed"]]  # fmt: skip
    for body in bodies:
        sent = copy.deepcopy(body)
        sent["instrumentId"] = iid
        # チャートの無い作成なので、チャートの時間足と付属の並びを外す（日付だけの欄と関係しない）
        for k in ("accountId", "entryChartTimeframe", "exitChartTimeframe", "extraCharts"):
            sent.pop(k, None)
        created = post(api, sent)
        for rec in (created["record"], raw_trade(api, A, created["id"])["record"]):
            assert "dateOnly" not in rec["exit"]
            assert all("day" not in e for e in rec["entries"])
