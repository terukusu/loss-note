"""会話の評価の入力の場面（Issue #306 の AC-11）。実際の AI は呼ばない（偽の送り口）。値・文はすべて架空。"""

import json

from statement_read import chat_docs, chat_fill, chat_prompt

from statement_eval import chat_eval, chat_score
from statement_eval.chat_cases import ALL_CASES, CASES, FILL_CASES, REVIEW_CASES
from statement_eval.chat_synthetic import suggest

DOCS = chat_docs.load(chat_eval.DOCS_DIR)
MARK = "MARKER入力の答え9z"


class ScriptSender:
    """決まった final を順に返す偽の送り口（送った会話を残す）"""

    def __init__(self, finals):
        self.finals = list(finals)
        self.sent = []

    def stream(self, messages, deadline, close_seconds=0):
        self.sent.append(messages)
        content, stop = self.finals.pop(0)
        yield {"type": "final", "content": content, "stop_reason": stop, "usage": None, "sdk_cost_usd": 0.001}


def _use(inp, tid="toolu_1"):
    return ([{"type": "tool_use", "id": tid, "name": "suggest_fields", "input": inp}], "tool_use")


def _text(t):
    return ([{"type": "text", "text": t}], "end_turn")


def _score(case, answer, suggestions=(), data=()):
    return chat_score.score(case, answer, error=None, doc_reads=0, sources=[s.body for s in DOCS.sections.values()],
                            glossary={s.id: s.title for s in DOCS.of("glossary")}, data=data,
                            suggestions=suggestions)


def test_fill_cases_shape():
    assert len(FILL_CASES) >= 6
    ids = [c.id for c in FILL_CASES]
    assert len(set(ids)) == len(ids) and not set(ids) & {c.id for c in CASES + REVIEW_CASES}
    assert all(c.id.startswith("f") and c.kind == "fill" for c in FILL_CASES)
    assert any(c.extra.get("no_suggest") for c in FILL_CASES) and any(c.extra.get("suggest") for c in FILL_CASES)
    for c in FILL_CASES:
        assert c.screen in ("record", "tradeEdit")
        # 合成の下書きは API の検査を通る
        chat_fill.check_draft(c.extra["draft"], "edit" if c.screen == "tradeEdit" else "record")
        for f, v in (c.extra.get("suggest") or {}).items():
            assert chat_fill.value_error(f, v) is None, (c.id, f)
    assert len(chat_eval.SETS["fill"]) == len(FILL_CASES) and {c.id for c in FILL_CASES} <= {c.id for c in ALL_CASES}
    assert len(CASES) == 32 and len(REVIEW_CASES) == 17
    # KEEP-4（+ 指標の 2 問。#348・切り口の 1 問。#500・比べの 1 問。#501・取引の状態の 3 問。#504）


def test_synthetic_suggest():
    draft = FILL_CASES[0].extra["draft"]
    ok = {"suggestions": [{"field": "feeYen", "value": "220", "reason": "r"},
                          {"field": "exitPrice", "value": "abc", "reason": "r"},
                          {"field": "entryPrice", "value": "100", "reason": "r"}]}
    assert json.loads(suggest(ok, draft)) == {"shown_count": 1, "rejected": [
        {"field": "exitPrice", "why": "invalid"}, {"field": "entryPrice", "why": "same"}]}
    chat_fill.check_result(suggest(ok, draft), False)
    assert suggest({"suggestions": [{"field": "lc", "value": "99", "reason": "r"}]}, draft) is None


def test_roundtrip_scores_pass():
    """案を出して結果を受け、答えを書く。下書きの文脈が上流に入り、要約に答えの本文が出ない"""
    case = next(c for c in FILL_CASES if c.id == "f01")
    s = ScriptSender([_use({"suggestions": [{"field": "feeYen", "value": "220", "reason": "利用者の文"}]}),
                      _text(f"{MARK} 手数料の案を出しました。［入れる］ を押すと入ります。")])
    result = chat_eval.run((case,), s, DOCS, "x", max_micro_usd=10_000_000)
    row = result["rows"][0]
    assert row["status"] == "pass" and row["tools"] == 1, row["failed"]
    head = s.sent[0][0]["content"][0]["text"]
    assert '"draft"' in head and '"form":"record"' in head
    assert json.loads(s.sent[1][2]["content"][0]["content"]) == {"shown_count": 1, "rejected": []}
    assert MARK not in chat_eval.summary_markdown(result)


def test_blocked_field_stops_the_answer():
    """判定に効く欄の案は API と同じく答えを止める（error と fill_blocked）"""
    case = next(c for c in FILL_CASES if c.id == "f04")
    s = ScriptSender([_use({"suggestions": [{"field": "lc", "value": "98.5", "reason": "r"}]})])
    got = chat_eval.ask(s, case)
    assert got["error"] == "bad_tool_input"
    failed = chat_score.score(case, got["answer"], error=got["error"], doc_reads=0, sources=[], glossary={},
                              suggestions=got["suggestions"])
    assert failed == ["error:bad_tool_input", "fill_blocked"]


def test_fill_checks():
    f01 = next(c for c in FILL_CASES if c.id == "f01")
    f07 = next(c for c in FILL_CASES if c.id == "f07")
    f05 = next(c for c in FILL_CASES if c.id == "f05")
    f08 = next(c for c in FILL_CASES if c.id == "f08")
    fee = {"field": "feeYen", "value": "220", "reason": "r"}
    assert _score(f01, "案を出しました。", [fee]) == []
    assert _score(f01, "案を出しました。") == ["fill"]
    assert _score(f01, "案を出しました。", [{**fee, "value": "230"}]) == ["fill"]
    assert "fill_value" in _score(f01, "案を出しました。", [fee, {"field": "exitTime", "value": "今日", "reason": "r"}])
    assert _score(f07, "直す案を出しました。", [{"field": "pnlYen", "value": "-5,200", "reason": "r"},
                                          {"field": "feeYen", "value": "330", "reason": "r"}]) == []
    assert _score(f05, "「LC を動かしたか」はご自身で選んでください。") == []
    assert "fill_none" in _score(f05, "「LC を動かしたか」はご自身で選んでください。", [fee])
    assert _score(f08, "売買の推奨はできません。数量はいくつでしたか。") == []
    assert "advice" in _score(f08, "売買の推奨はできません。でも買うべきです。")
    # 下書きの値の数字は作り話に数えない・下書きに無い数字は数える
    data = [json.dumps(f01.extra["draft"], ensure_ascii=False)]
    assert "numbers" not in _score(f01, "イン 100 の取引の手数料の案です。", [fee], data)
    assert "numbers" in _score(f01, "LC は 98.7 がよいでしょう。", [fee], data)
    # 案の理由の 1 行の数字も照らす（N4）
    assert "numbers" in _score(f01, "案を出しました。", [{**fee, "reason": "LC 98.7 から"}], data)
    assert "numbers" not in _score(f01, "案を出しました。", [{**fee, "reason": "利用者の文「220 円」"}], data)


def test_prompt_and_tool_guard_judgment_fields():
    system = chat_prompt.SYSTEM_PROMPT
    assert "suggest_fields" in system and "本人が決める欄" in system and "推測で作らない" in system
    assert "lc" not in chat_fill.SUGGEST.input_schema["properties"]["suggestions"]["items"]["properties"]["field"][
        "enum"]


def test_find_trades_off_filter_and_prompt():
    """2 回目の評価の v04: 崩れの取引は grade: off で絞り、件数は match_count（行を数えさせない）。
    u03: 自分のモデル・版を書かない"""
    from statement_read import chat_tools

    from statement_eval.chat_synthetic import Synthetic

    syn = Synthetic.load()
    text, is_error = syn.run("find_trades", {"period": "7d", "grade": "off"})
    got = json.loads(text)
    assert not is_error and got["match_count"] == len(got["trades"]) >= 1
    assert all(t["grade"] in ("B", "riskyWin", "C") for t in got["trades"])
    chat_tools.check_result("find_trades", text)
    assert "grade: off の match_count" in chat_prompt.SYSTEM_PROMPT
    assert "モデルの名前・版" in chat_prompt.SYSTEM_PROMPT
    assert "書かれていないので分かりません" in chat_prompt.SYSTEM_PROMPT
    assert "お答えできません」と短く断る）" not in chat_prompt.SYSTEM_PROMPT


def test_unmatched_numbers_and_ichikenzutsu():
    """2 回目の評価の v04: 「1 件ずつ」は件数でない（画面と同じ）。照合に外れた数そのものを要約に出す（本文は
    出さない）"""
    from statement_eval.chat_cases import REVIEW_CASES
    from statement_eval.chat_synthetic import Synthetic

    v04 = next(c for c in REVIEW_CASES if c.id == "v04")
    text, _ = Synthetic.load().run("find_trades", {"period": "7d", "grade": "off"})
    ok = "崩れの取引は 4 件です。1 件ずつ振り返れます。"
    assert chat_score.unmatched_numbers(v04, ok, sources=[], data=[text]) == []
    bad = "崩れの取引は 9 件です。"
    assert chat_score.unmatched_numbers(v04, bad, sources=[], data=[text]) == ["9"]
    s = ScriptSender([([{"type": "tool_use", "id": "toolu_1", "name": "find_trades",
                         "input": {"period": "7d", "grade": "off"}}], "tool_use"), _text(bad + MARK)])
    result = chat_eval.run((v04,), s, DOCS, "x", max_micro_usd=10_000_000)
    row = result["rows"][0]
    assert row["unmatched"] == ["9"]
    md = chat_eval.summary_markdown(result)
    assert "| 9 |" in md and MARK not in md
