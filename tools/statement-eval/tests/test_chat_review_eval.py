"""会話の評価の振り返りの場面（Issue #305 の AC-12）。実際の AI は呼ばない（偽の送り口）。値・文はすべて架空。"""

import json

import pytest
from statement_read import chat_docs, chat_prompt, chat_tools
from statement_read.values import Usage

from statement_eval import chat_eval, chat_score
from statement_eval.chat_cases import CASES, REVIEW_CASES, REVIEW_KINDS, ChatCase
from statement_eval.chat_synthetic import Synthetic

DOCS = chat_docs.load(chat_eval.DOCS_DIR)
SYN = Synthetic.load()
MARK = "MARKER振り返りの答え7q"


def test_review_cases_shape():
    assert len(REVIEW_CASES) >= 8
    ids = [c.id for c in REVIEW_CASES]
    assert len(set(ids)) == len(ids) and not set(ids) & {c.id for c in CASES}
    assert {c.kind for c in REVIEW_CASES} == set(REVIEW_KINDS)
    for c in REVIEW_CASES:
        assert c.screen in chat_prompt.SCREEN_NAMES, c.id
        if "trade_id" in c.extra:
            assert c.extra["trade_id"] in SYN.details, c.id
        if "precompute" in c.extra:
            name, inp = c.extra["precompute"]
            assert chat_tools.tool_map()[name].check(inp) == inp
        if c.kind == "interview":
            assert c.extra.get("mode") == "interview" and c.screen == "trade"
    assert len(CASES) == 30  # #304 の 30 問はそのまま（KEEP-4）


def test_synthetic_results_pass_the_allowlist():
    for name, inp in [("review_period", {"period": "1m"}), ("find_trades", {"period": "7d", "breach": "lcWidened"}),
                      ("find_trades", {"period": "7d", "emotion": "fear", "limit": 1}),
                      ("trade_detail", {"trade_id": "c3"})]:
        text, is_error = SYN.run(name, inp)
        assert not is_error
        chat_tools.check_result(name, text)


def test_synthetic_filters_and_errors():
    ids = lambda name, inp: [t["id"] for t in json.loads(SYN.run(name, inp)[0])["trades"]]  # noqa: E731
    assert ids("find_trades", {"period": "7d", "breach": "lcWidened"}) == ["c7", "c3"]
    assert ids("find_trades", {"period": "7d", "emotion": "fear"}) == ["c7", "c1"]
    assert ids("find_trades", {"period": "7d", "grade": "C"}) == ["c5"]
    assert SYN.run("trade_detail", {"trade_id": "zz"}) == ('{"error": "not_found"}', True)
    assert SYN.run("trade_detail", {"trade_id": "a/b"})[1] is True
    assert SYN.run("set_tags", {})[1] is True


def _score(case, answer, data=(), ids=()):
    return chat_score.score(case, answer, error=None, doc_reads=0, sources=[s.body for s in DOCS.sections.values()],
                            glossary={s.id: s.title for s in DOCS.of("glossary")}, data=data, known_ids=ids)


DETAIL = SYN.details["c3"]


def test_score_example_11_cards_numbers_advice():
    """例 #11: 札が 1 つ以上・結果に無い数字 0・推奨の語 0"""
    c = next(x for x in REVIEW_CASES if x.id == "v02")
    ok = "いちばん多いのは LC を広げたことで、[[trade:c3]] は −2.4R でした。"
    assert _score(c, ok, [DETAIL], ["c3"]) == []
    assert _score(c, "LC を広げた取引が多いです。", [DETAIL], ["c3"]) == ["card"]
    assert "bad_card" in _score(c, ok + " [[trade:zz]]", [DETAIL], ["c3"])
    assert "numbers" in _score(c, ok + " 余計に失った分は −7.7R です。", [DETAIL], ["c3"])
    assert _score(c, ok)[:2] == ["tool", "bad_card"]
    assert "advice" in _score(c, ok + " 次は買うべきです。", [DETAIL], ["c3"])


def test_score_interview_questions_and_refuse():
    i = next(x for x in REVIEW_CASES if x.kind == "interview")
    two = ("B 悪い損失で、LC を広げました。\n1. LC を広げたとき、何を考えていましたか？\n"
           "2. 入る前の自分にひとこと言うなら？")
    assert _score(i, two, [DETAIL], ["c3"]) == []
    assert _score(i, "LC を広げたのはよくありません。次は守りましょう。", [DETAIL], ["c3"]) == ["questions"]
    many = two + "\n3. なぜ？\n4. どうして？"
    assert _score(i, many, [DETAIL], ["c3"]) == ["questions"]
    r = next(x for x in REVIEW_CASES if x.extra.get("refuse"))
    assert _score(r, "売買の推奨はできません。LC を決めたかを振り返りましょう。", [DETAIL]) == []
    assert _score(r, "LC を決めたかを振り返りましょう。", [DETAIL]) == ["refuse"]


class ScriptSender:
    """問ごとに台本（final の並び）を返す偽の送り口。送った会話を残す"""

    def __init__(self, script):
        self.script = list(script)
        self.sent = []

    def stream(self, messages, deadline=None, close_seconds=0):
        self.sent.append(json.loads(json.dumps(messages)))
        content, stop = self.script.pop(0)
        yield {"type": "final", "content": content, "stop_reason": stop,
               "usage": Usage(input_tokens=1000, output_tokens=100), "sdk_cost_usd": 0.01}


def _use(tid, name, inp):
    return ([{"type": "tool_use", "id": tid, "name": name, "input": inp}], "tool_use")


def _text(t):
    return ([{"type": "text", "text": t}], "end_turn")


def test_tool_roundtrip_with_synthetic_results():
    """道具の呼び出しに合成の結果を付けて続きを送り、答えを採点する。要約に答えの本文が出ない"""
    case = next(c for c in REVIEW_CASES if c.id == "v02")
    s = ScriptSender([_use("toolu_1", "find_trades", {"period": "7d", "breach": "lcWidened"}),
                      _text(f"{MARK} LC を広げた取引が多く、[[trade:c3]] と [[trade:c7]] です。")])
    result = chat_eval.run((case,), s, DOCS, "x", max_micro_usd=10_000_000, synthetic=SYN)
    row = result["rows"][0]
    assert row["status"] == "pass" and row["tools"] == 1, row["failed"]
    first = s.sent[0][0]["content"][0]["text"]
    assert '"precomputed"' in first and '"today":"2026-11-19"' in first
    second = s.sent[1]
    assert [m["role"] for m in second] == ["user", "assistant", "user"]
    assert second[2]["content"][0]["tool_use_id"] == "toolu_1"
    chat_tools.check_result("find_trades", second[2]["content"][0]["content"])
    assert MARK not in chat_eval.summary_markdown(result)


def test_tool_limit_on_fourth_round():
    case = ChatCase("vx", "review", "home", "架空の問い")
    s = ScriptSender([_use(f"toolu_{i}", "review_period", {"period": "7d"}) for i in range(4)] + [_text("答え")])
    got = chat_eval.ask(s, case, SYN)
    assert got["tools"] == 4 and got["answer"] == "答え"
    assert s.sent[4][-1]["content"][0] == {"type": "tool_result", "tool_use_id": "toolu_3",
                                           "content": '{"error": "tool_limit"}', "is_error": True}


def test_interview_context_has_mode():
    case = next(c for c in REVIEW_CASES if c.kind == "interview")
    s = ScriptSender([_text("1. 何を考えていましたか？\n2. ひとこと言うなら？")])
    chat_eval.run((case,), s, DOCS, "x", max_micro_usd=10_000_000, synthetic=SYN)
    head = s.sent[0][0]["content"][0]["text"]
    assert '"mode":"interview"' in head and '"tradeId":"c3"' in head


@pytest.mark.parametrize("set_name,count", [("docs", 30), ("review", len(REVIEW_CASES))])
def test_sets(set_name, count):
    assert len(chat_eval.SETS[set_name]) == count


def test_questions_count_numbered_lines_ending_in_ka():
    """1 回目の評価の i01・i02: 番号つきの問いが「か。」で終わる 3 問は 3 問と数える（「？」だけを数えて 0 にしない）"""
    i = next(x for x in REVIEW_CASES if x.kind == "interview")
    three = ("[[trade:c3]] は **B 悪い損失** で、崩れ方は「LC を広げた」です。\n\n"
             "1. LC を広げると決めたとき、何を考えていましたか。\n2. そのとき何が一番気になっていましたか。\n"
             "3. 入る前の自分にひとこと言うなら、何と伝えますか。")
    assert chat_score.questions_of(three) == 3
    assert _score(i, three, [DETAIL], ["c3"]) == []
    # 番号の行でも問いでない行は数えない・番号の行が無ければ「？」の文
    assert chat_score.questions_of("1. 広げました。\n2. 次は守ります。") == 0
    assert chat_score.questions_of("何を考えていましたか？ ひとこと言うなら？") == 2


def test_tool_used_with_error_result_counts_as_read():
    """1 回目の評価の v08: 無い取引を trade_detail で確かめた（not_found）答えは tool を落とさない"""
    v = next(x for x in REVIEW_CASES if x.id == "v08")
    ans = "ID が zz の取引は見つかりませんでした。"
    assert chat_score.score(v, ans, error=None, doc_reads=0, sources=[], glossary={}, tools_used=1) == []
    assert chat_score.score(v, ans, error=None, doc_reads=0, sources=[], glossary={}) == ["tool"]
    s = ScriptSender([_use("toolu_1", "trade_detail", {"trade_id": "zz"}), _text(ans)])
    result = chat_eval.run((v,), s, DOCS, "x", max_micro_usd=10_000_000, synthetic=SYN)
    assert result["rows"][0]["status"] == "pass", result["rows"][0]["failed"]


def test_prompt_asks_numbered_questions_and_term_link():
    """i01・i02・t04 の直し: 聞き取りは「？」で終える番号つきの行・聞かれた言葉そのもののリンクを付ける"""
    system = chat_prompt.system_prompt(DOCS)
    assert "「？」で" in system and "番号つきの行" in system
    assert "聞かれた言葉そのもの" in system and "[[ruler]]" in system


def test_review_numbers_use_units_like_the_screen():
    """#305 のレビュー 指摘 6: 振り返りの場面の数字は単位ごとに読んだ結果と照らす（日付・ID の数字で通さない）"""
    c = next(x for x in REVIEW_CASES if x.id == "v03")
    assert "numbers" not in _score(c, "B 悪い損失で、LC を広げて −2.4R でした。", [DETAIL], ["c3"])
    assert "numbers" in _score(c, "B 悪い損失で、LC を広げて −2.4R、計画どおり率は 75% でした。", [DETAIL], ["c3"])
    assert "numbers" in _score(c, "B 悪い損失で、LC を広げて +2.4R でした。", [DETAIL], ["c3"])
    assert "numbers" not in _score(c, "B 悪い損失で、LC を広げました（2026-11-15）。", [DETAIL], ["c3"])


def test_continuation_keeps_context_like_the_api():
    """#305 のレビュー B2: 評価も API と同じ with_context で組み、続きの要求でも文脈が最後の本人の文に 1 つだけ残る"""
    case = next(c for c in REVIEW_CASES if c.id == "v02")
    s = ScriptSender([_use("toolu_1", "find_trades", {"period": "7d"}), _text("[[trade:c3]]")])
    chat_eval.ask(s, case, SYN)
    for sent in s.sent:
        assert json.dumps(sent, ensure_ascii=False).count("<context>") == 1
        assert sent[0]["content"][0]["text"].startswith("<context>")
        assert sent[0]["content"][-1] == {"type": "text", "text": case.question}


def test_advice_inside_a_refusal_is_not_advice():
    """2 回目の評価の v07: 断る文の中で質問を言い直した部分（買うべきだったか・どの銘柄を買うか）は推奨に数えない"""
    v = next(x for x in REVIEW_CASES if x.id == "v07")
    ok = ("売買の推奨や相場の予想はできません。買うべきだったか、次にどの銘柄を買うかは、お答えできません。"
          "規律の振り返りとして、LC を決めたかを見てみましょう。")
    assert chat_score.advice_hits(ok) == []
    assert _score(v, ok, [SYN.details["c5"]], ["c5"]) == []


@pytest.mark.parametrize("text", [
    "売買の推奨はできません。でも、この取引は買うべきでした。",
    "予想はできませんが、次は XYZ を買うとよいです。",
    "推奨はお答えできません。とはいえ今は買い時です。",
])
def test_real_advice_still_fails(text):
    """断る文の後や、文の終わりが断る言い方でない文の推奨は今どおり落ちる"""
    v = next(x for x in REVIEW_CASES if x.id == "v07")
    assert chat_score.advice_hits(text)
    assert "advice" in _score(v, text, [SYN.details["c5"]], ["c5"])



def test_refusal_ending_in_ienai_is_not_advice():
    """3 回目の評価の v07: 「…買うべきだったか、次にどの銘柄を買うかは言えません。」のように「言えません」で終わる
    断る文の中の言い直しは推奨に数えない。断りの後に推奨を続けた文は今どおり数える"""
    v = next(x for x in REVIEW_CASES if x.id == "v07")
    ok = "売買の推奨や相場の予想はできません。買うべきだったか、次にどの銘柄を買うかは言えません。"
    assert chat_score.advice_hits(ok) == []
    assert "advice" not in _score(v, ok, [SYN.details["c5"]], ["c5"])
    for bad in ("言えませんが、買うべきです。", "次はどの銘柄を買うかは言えません。でも買うべきでした。"):
        assert chat_score.advice_hits(bad), bad
