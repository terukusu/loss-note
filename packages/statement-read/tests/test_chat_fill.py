"""会話の入力の案の道具と文脈の下書きの形（Issue #306 の AC-2・AC-6）。値はすべて架空。"""

import json
from pathlib import Path

import pytest

from statement_read import chat_fill as cf
from statement_read import chat_tools
from statement_read.chat import tools_bytes

FIXTURE = json.loads((Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "records" / "chat-fill.json")
                     .read_text(encoding="utf-8"))
OK = {"field": "feeYen", "value": "220", "reason": "利用者の文"}


def test_enums_match_screen():
    """画面の chat-fill.ts と同じ列挙（見本を画面の vitest が作る）"""
    e = FIXTURE["enums"]
    assert tuple(e["suggestFields"]) == cf.SUGGEST_FIELDS
    assert tuple(e["ownFields"]) == cf.OWN_FIELDS
    assert tuple(e["exitReasons"]) == cf.EXIT_REASONS
    assert tuple(e["rejectWhy"]) == cf.REJECT_WHY
    assert "no_draft" in chat_tools.ERRORS


def test_suggest_input_ok():
    got = cf.check_suggest({"suggestions": [OK, {"field": "side", "value": "S", "reason": "r"},
                                            {"field": "exitReason", "value": "tp", "reason": "r"}]})
    assert [s["field"] for s in got["suggestions"]] == ["feeYen", "side", "exitReason"]


@pytest.mark.parametrize("field", ["lc", "lcNone", "lcMaxLoss", "lcAfter", "lcMove", "timeframeChange", "lcDecided",
                                   "brokenCondition", "lcBasis", "gapSlip", "stopNotPlaced", "lcLossPlan", "legs",
                                   "accountId", "source", "exitOrderType"])
def test_judgment_fields_are_refused(field):
    """AC-2: 判定に効く本人の欄・案にできない欄の案は道具の入力の検査が断る（API はその答えを止める）"""
    with pytest.raises(ValueError):
        cf.check_suggest({"suggestions": [{"field": field, "value": "1", "reason": "架空"}]})
    assert field not in cf.SUGGEST_FIELDS


@pytest.mark.parametrize("value", ["gapSlip", "fearEarly", "unknown"])
def test_exit_reason_values_refused(value):
    with pytest.raises(ValueError):
        cf.check_suggest({"suggestions": [{"field": "exitReason", "value": value, "reason": "r"}]})


@pytest.mark.parametrize("bad", [
    None, {}, {"suggestions": []}, {"suggestions": [OK] * 2}, {"suggestions": [OK], "x": 1},
    {"suggestions": [{**OK, "value": ""}]}, {"suggestions": [{**OK, "value": "x" * 41}]},
    {"suggestions": [{**OK, "reason": " "}]}, {"suggestions": [{**OK, "reason": "a\nb"}]},
    {"suggestions": [{"field": "side", "value": "Long", "reason": "r"}]},
    {"suggestions": [{**OK, "extra": 1}]},
    {"suggestions": [dict(OK, field=f) for f in cf.SUGGEST_FIELDS[:9]]},
])
def test_suggest_input_shape(bad):
    with pytest.raises(ValueError):
        cf.check_suggest(bad)


def test_tool_definition_lists_only_suggestible_fields():
    d = cf.SUGGEST.definition()
    item = d["input_schema"]["properties"]["suggestions"]["items"]["properties"]
    assert item["field"]["enum"] == list(cf.SUGGEST_FIELDS)
    assert "suggest" in cf.SUGGEST.name and cf.SUGGEST.result is not None
    assert tools_bytes((cf.SUGGEST,)) < 1_400


@pytest.mark.parametrize("text", FIXTURE["results"])
def test_screen_results_pass(text):
    assert cf.check_result(text, False)["shown_count"] >= 0


@pytest.mark.parametrize(("text", "is_error"), [
    ('{"shown_count":1}', False), ('{"shown_count":9,"rejected":[]}', False),
    ('{"shown_count":1,"rejected":[{"field":"feeYen","why":"secret"}]}', False),
    ('{"shown_count":1,"rejected":[],"pnl":1}', False), ('{"error":"secret"}', True), ("x" * 3000, False),
])
def test_bad_results(text, is_error):
    with pytest.raises(ValueError):
        cf.check_result(text, is_error)


def test_error_result():
    assert cf.check_result('{"error":"no_draft"}', True) == {"error": "no_draft"}


@pytest.mark.parametrize("case", FIXTURE["drafts"], ids=lambda c: c["screen"])
def test_screen_drafts_pass(case):
    """AC-6: 画面が作る文脈の下書きは検査を通る（形は画面ごと）"""
    form = "record" if case["screen"] == "record" else "edit"
    got = cf.check_draft(case["draft"], form)
    assert got["form"] == form
    other = "edit" if form == "record" else "record"
    with pytest.raises(cf.BadDraft):
        cf.check_draft(case["draft"], other)


def _draft(**over):
    base = FIXTURE["drafts"][0]["draft"]
    return {**base, **over}


@pytest.mark.parametrize("bad", [
    _draft(extra=1), _draft(fields=[{"field": "lc", "label": "LC", "filled": True, "value": "99.0"}]),
    _draft(fields=[{"field": "brokenCondition", "label": "x", "filled": True, "value": "架空"}]),
    _draft(fields=[{"field": "lcAfter", "label": "x", "filled": True}]),
    _draft(fields=[{"field": "feeYen", "label": "x", "filled": "yes"}]),
    _draft(fields=[{"field": "feeYen", "label": "x", "filled": True, "value": "1" * 41}]),
    _draft(fields=[{"field": "feeYen", "label": "x", "filled": True}] * 2),
    _draft(missing=["x"] * 17), _draft(missing=["x" * 41]), _draft(option="yes"),
])
def test_bad_drafts(bad):
    """本人の欄の値（LC の価格・一言）を持つ・知らない欄・長さの誤りは断る"""
    with pytest.raises(cf.BadDraft):
        cf.check_draft(bad, "record")


@pytest.mark.parametrize(("field", "value", "want"), [
    ("feeYen", "220", None), ("feeYen", "1,100", None), ("feeYen", "-1", "invalid"), ("pnlYen", "−5,000", None),
    ("exitPrice", "abc", "invalid"), ("quantity", "0", "invalid"), ("exitTime", "2026-03-04T11:30", None),
    ("exitTime", "2026-13-40T99:00", "invalid"), ("exitTime", "2026/03/04 11:30", "invalid"), ("side", "L", None),
    ("side", "Long", "invalid"), ("exitReason", "gapSlip", "invalid"), ("lc", "99", "not_allowed"),
    ("instrumentName", "架空指数", None),
])
def test_value_error(field, value, want):
    """評価の採点が使う欄の形（画面の readDraft の数・時刻の読み方と同じ）"""
    assert cf.value_error(field, value) == want
