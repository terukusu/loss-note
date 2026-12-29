"""当時のチャートの指標の設定（Issue #446・ADR-0039）。

入口は ``GET`` / ``PUT /api/settings/chart``。AC-8（範囲の外・知らない色・足りない欄は 400 で書かない・利用者ごと）と、
ほかの設定と互いに消さないこと。列挙・範囲・例は画面と共有の fixture。保存先 2 つで回す。値はすべて架空。
"""

import pytest
from helpers.records import load_fixture

from loss_note_api import chart_settings, schema

A = "chartUserA"
B = "chartUserB"
PATH = "/api/settings/chart"
F = load_fixture("chart-settings.json")


def test_lists_match_screen():
    assert list(chart_settings.INDICATORS) == F["indicators"]
    assert list(chart_settings.COLORS) == F["colors"]
    assert list(chart_settings.COLOR_KEYS) == F["colorKeys"]
    assert {k: list(v) for k, v in chart_settings.PERIODS.items()} == F["periods"]
    assert {k: list(v) for k, v in chart_settings.LATER.items()} == F["later"]


@pytest.mark.parametrize("value", F["valid"])
def test_valid(value):
    assert schema.validate_chart_settings({"settings": value, "base": None}) == (value, [])


@pytest.mark.parametrize("case", F["invalid"], ids=lambda c: f"{c['field']}-{c['kind']}")
def test_invalid(case):
    value, issues = schema.validate_chart_settings({"settings": case["value"], "base": None})
    assert value is None
    assert issues == [{"field": case["field"], "kind": case["kind"]}]


@pytest.mark.parametrize("body", [None, [], {}, {"settings": None, "base": None}, {"settings": F["valid"][0]},
                                  {"settings": F["valid"][0], "base": None, "x": 1}])
def test_invalid_body(body):
    assert schema.validate_chart_settings(body)[0] is None


def test_unsaved_is_null_and_saved_per_user(api):
    assert api.get(PATH, A).get_json() == {"settings": None}
    res = api.put(PATH, A, {"settings": F["valid"][1], "base": None})
    assert res.status_code == 200, res.get_json()
    assert res.get_json() == {"settings": F["valid"][1]}
    assert api.get(PATH, A).get_json() == {"settings": F["valid"][1]}
    assert api.get(PATH, B).get_json() == {"settings": None}


def test_rejects_and_keeps_saved(api):
    assert api.put(PATH, A, {"settings": F["valid"][1], "base": None}).status_code == 200
    for case in F["invalid"]:
        res = api.put(PATH, A, {"settings": case["value"], "base": F["valid"][1]})
        assert res.status_code == 400
        assert res.get_json()["error"] == "invalid"
    assert api.get(PATH, A).get_json() == {"settings": F["valid"][1]}


def test_other_device_change_is_kept(api):
    """ほかの端末が先に変えていたら書かずに 409 と今の設定。その値を base にすれば書ける"""
    first, other = F["valid"][0], F["valid"][1]
    assert first != other
    assert api.put(PATH, A, {"settings": other, "base": None}).status_code == 200
    color = next(c for c in F["colors"] if c != other["colors"]["rsi"])
    mine = other | {"colors": other["colors"] | {"rsi": color}}
    for old in (None, first):
        res = api.put(PATH, A, {"settings": mine, "base": old})
        assert (res.status_code, res.get_json()) == (409, {"error": "conflict", "settings": other})
        assert api.get(PATH, A).get_json() == {"settings": other}
    assert api.put(PATH, A, {"settings": mine, "base": other}).status_code == 200
    # 応答が届かずに同じ保存を送り直しても成功（同じ値）
    assert api.put(PATH, A, {"settings": mine, "base": other}).get_json() == {"settings": mine}


def test_base_without_saved_document_is_a_conflict(api):
    """保存した文書が無いのに base がある（文書だけが消えた）: 書けたことにせず 409 と null"""
    mine = F["valid"][0]
    res = api.put(PATH, A, {"settings": mine, "base": F["valid"][1]})
    assert (res.status_code, res.get_json()) == (409, {"error": "conflict", "settings": None})
    assert api.get(PATH, A).get_json() == {"settings": None}
    assert api.put(PATH, A, {"settings": mine, "base": None}).status_code == 200


def test_pnl_choice_survives_older_screen(api):
    """含み損益の鍵（#462）を知らない前の画面が保存しても、選んだ値は消えない。鍵が無い保存は無いまま"""
    old = F["withoutPnl"]
    assert schema.validate_chart_settings({"settings": old, "base": None}) == (old, [])
    assert api.put(PATH, A, {"settings": old, "base": None}).get_json() == {"settings": old}
    hidden = old | {"show": old["show"] | {"pnl": False}}
    assert api.put(PATH, A, {"settings": hidden, "base": old}).get_json() == {"settings": hidden}
    edited = old | {"show": old["show"] | {"rsi": False}}
    kept = edited | {"show": edited["show"] | {"pnl": False}}
    # 前の画面は、読んだ値（鍵つき）をそのまま base に送る
    res = api.put(PATH, A, {"settings": edited, "base": hidden})
    assert (res.status_code, res.get_json()) == (200, {"settings": kept})
    assert api.get(PATH, A).get_json() == {"settings": kept}
    # 応答が届かずに送り直しても成功。鍵を付ける前の base なら今の値を返して書かない
    assert api.put(PATH, A, {"settings": edited, "base": hidden}).get_json() == {"settings": kept}
    res = api.put(PATH, A, {"settings": old, "base": old})
    assert (res.status_code, res.get_json()) == (409, {"error": "conflict", "settings": kept})


def test_ichimoku_choice_survives_older_screen(api):
    """一目均衡表の鍵（#477）を知らない前の画面が RSI を消して保存しても、出すこと・期間・色は消えない（E9）"""
    old, mine = F["withoutIchimoku"], F["valid"][1]
    assert schema.validate_chart_settings({"settings": old, "base": None}) == (old, [])
    assert api.put(PATH, A, {"settings": old, "base": None}).get_json() == {"settings": old}
    assert api.put(PATH, A, {"settings": mine, "base": old}).get_json() == {"settings": mine}
    edited = old | {"show": old["show"] | {"rsi": False}}
    kept = mine | {"show": mine["show"] | {"rsi": False}}
    for _ in range(2):  # 応答が届かずに送り直しても成功
        res = api.put(PATH, A, {"settings": edited, "base": mine})
        assert (res.status_code, res.get_json()) == (200, {"settings": kept})
    assert api.get(PATH, A).get_json() == {"settings": kept}


def test_needs_login(api):
    assert api.get(PATH).status_code == 401
    assert api.put(PATH, None, {"settings": F["valid"][0]}).status_code == 401


def test_other_settings_stay(api):
    body = {"capitalYen": 1_000_000, "riskTolerancePct": 1, "performanceUnit": "yen"}
    assert api.put("/api/settings", A, body).status_code == 200
    assert api.put("/api/settings/emotion-tags", A, {"hidden": ["fomo"]}).status_code == 200
    assert api.put(PATH, A, {"settings": F["valid"][1], "base": None}).status_code == 200
    got = api.get("/api/settings", A).get_json()
    assert {k: got[k] for k in body} == body
    assert api.get("/api/settings/emotion-tags", A).get_json() == {"hidden": ["fomo"]}
    assert api.put("/api/settings", A, body | {"capitalYen": 2_000_000}).status_code == 200
    assert api.get(PATH, A).get_json() == {"settings": F["valid"][1]}
