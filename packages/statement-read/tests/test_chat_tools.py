"""会話の読むだけの道具（Issue #305 の AC-1・AC-2）。画面が合成の取引から作った見本
tests/fixtures/records/chat-tools.json（tests/ui/chat-tools.test.ts が作る）を、
結果の検査（許可リスト）に通す。値はすべて架空。"""

import json
from pathlib import Path

import pytest

from statement_read import chat_tools as ct
from statement_read.chat import tools_bytes

FIXTURE = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "records" / "chat-tools.json"
DATA = json.loads(FIXTURE.read_text(encoding="utf-8"))


def test_tools_are_read_only_three():
    """AC-1: 道具は読むだけの 3 本（書く道具は 0 本）。どれも結果の検査を持つ"""
    assert ct.TOOL_NAMES == ("review_period", "find_trades", "trade_detail")
    assert all(t.result is not None for t in ct.TOOLS)
    for t in ct.TOOLS:
        d = t.definition()
        assert set(d) == {"name", "description", "input_schema"}
        assert d["input_schema"]["additionalProperties"] is False
    # 予約額の入力の上界に入る定義の大きさ（道具の説明を足すときは test_chat_request.py の予約額も見直す）
    assert tools_bytes(ct.TOOLS) < 4_000


def test_enums_match_the_screen():
    """列挙は画面の core/ と同じ（見本の enums と突き合わせる）"""
    e = DATA["enums"]
    assert tuple(e["periods"]) == ct.PERIOD_KEYS
    assert tuple(e["grades"]) == ct.GRADES
    assert tuple(e["breachKinds"]) == ct.BREACH_KINDS
    assert tuple(e["reasonKinds"]) == ct.REASON_KINDS
    assert tuple(e["emotionIds"]) == ct.EMOTION_IDS
    assert tuple(e["rulerKinds"]) == ct.RULER_KINDS
    assert tuple(e["errors"]) == ct.ERRORS


@pytest.mark.parametrize("case", DATA["cases"], ids=lambda c: f"{c['name']}:{json.dumps(c['input'])}")
def test_screen_results_pass_the_allowlist(case):
    """AC-2: 画面が作った結果は許可リストを通り、入力も道具の検査を通る"""
    tool = ct.tool_map()[case["name"]]
    assert tool.check(case["input"]) == case["input"]
    value = ct.check_result(case["name"], case["content"])
    assert len(case["content"].encode("utf-8")) <= ct.MAX_RESULT_BYTES
    text = json.dumps(value, ensure_ascii=False)
    for word in ("yen", "Yen", "price", "capital", "pnl", "account", "@"):
        assert word not in text


@pytest.mark.parametrize("case", DATA["bad"], ids=lambda c: c["name"])
def test_off_list_results_are_rejected(case):
    """例 #4: 許可リストに無いキー（金額）・知らない誤り・大きすぎる結果は断る"""
    with pytest.raises(ct.BadResult):
        ct.check_result(case["name"], case["content"])


@pytest.mark.parametrize("code", ct.ERRORS)
def test_error_results(code):
    assert ct.check_result("trade_detail", json.dumps({"error": code}), is_error=True) == {"error": code}


@pytest.mark.parametrize("content", ['{"error":"x"}', '{"error":"not_found","detail":1}', "[]", "not json"])
def test_bad_error_results(content):
    with pytest.raises(ct.BadResult):
        ct.check_result("trade_detail", content, is_error=True)


@pytest.mark.parametrize("name,value", [
    ("review_period", {"period": "7d", "x": 1}),
    ("review_period", {"period": "custom", "from": "2026-11-01"}),
    ("review_period", {"period": "1m", "include_imports": "yes"}),
    ("find_trades", {"period": "7d", "limit": 0}),
    ("find_trades", {"period": "7d", "limit": True}),
    ("find_trades", {"period": "7d", "grade": "D"}),
    ("find_trades", {"period": "7d", "instrument": " "}),
    ("trade_detail", {"trade_id": "a/b"}),
    ("trade_detail", {}),
])
def test_bad_inputs(name, value):
    with pytest.raises(ValueError):
        ct.tool_map()[name].check(value)


def test_with_context_goes_to_the_last_user_text():
    """#305 のレビュー B2: 文脈は最後の本人の文の先頭（道具の往復の続きでも同じ位置）。入力は変えない"""
    from statement_read import chat_prompt

    block = chat_prompt.context_block("review", today="2026-11-19")
    msgs = [{"role": "user", "content": [{"type": "text", "text": "q"}]},
            {"role": "assistant", "content": [{"type": "tool_use", "id": "t", "name": "x", "input": {}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t", "content": "{}"}]}]
    out = chat_prompt.with_context(msgs, block)
    assert out[0]["content"] == [block, {"type": "text", "text": "q"}] and out[2] == msgs[2]
    assert msgs[0]["content"] == [{"type": "text", "text": "q"}]
    assert chat_prompt.with_context(msgs, None) == msgs
