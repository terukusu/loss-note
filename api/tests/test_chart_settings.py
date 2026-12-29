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


@pytest.mark.parametrize("value", F["valid"])
def test_valid(value):
    assert schema.validate_chart_settings({"settings": value}) == (value, [])


@pytest.mark.parametrize("case", F["invalid"], ids=lambda c: f"{c['field']}-{c['kind']}")
def test_invalid(case):
    value, issues = schema.validate_chart_settings({"settings": case["value"]})
    assert value is None
    assert issues == [{"field": case["field"], "kind": case["kind"]}]


@pytest.mark.parametrize("body", [None, [], {}, {"settings": None}, {"settings": F["valid"][0], "x": 1}])
def test_invalid_body(body):
    assert schema.validate_chart_settings(body)[0] is None


def test_unsaved_is_null_and_saved_per_user(api):
    assert api.get(PATH, A).get_json() == {"settings": None}
    res = api.put(PATH, A, {"settings": F["valid"][1]})
    assert res.status_code == 200, res.get_json()
    assert res.get_json() == {"settings": F["valid"][1]}
    assert api.get(PATH, A).get_json() == {"settings": F["valid"][1]}
    assert api.get(PATH, B).get_json() == {"settings": None}


def test_rejects_and_keeps_saved(api):
    assert api.put(PATH, A, {"settings": F["valid"][1]}).status_code == 200
    for case in F["invalid"]:
        res = api.put(PATH, A, {"settings": case["value"]})
        assert res.status_code == 400
        assert res.get_json()["error"] == "invalid"
    assert api.get(PATH, A).get_json() == {"settings": F["valid"][1]}


def test_needs_login(api):
    assert api.get(PATH).status_code == 401
    assert api.put(PATH, None, {"settings": F["valid"][0]}).status_code == 401


def test_other_settings_stay(api):
    body = {"capitalYen": 1_000_000, "riskTolerancePct": 1, "performanceUnit": "yen"}
    assert api.put("/api/settings", A, body).status_code == 200
    assert api.put("/api/settings/emotion-tags", A, {"hidden": ["fomo"]}).status_code == 200
    assert api.put(PATH, A, {"settings": F["valid"][1]}).status_code == 200
    got = api.get("/api/settings", A).get_json()
    assert {k: got[k] for k in body} == body
    assert api.get("/api/settings/emotion-tags", A).get_json() == {"hidden": ["fomo"]}
    assert api.put("/api/settings", A, body | {"capitalYen": 2_000_000}).status_code == 200
    assert api.get(PATH, A).get_json() == {"settings": F["valid"][1]}
