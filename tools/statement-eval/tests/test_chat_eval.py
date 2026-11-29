"""会話の評価の場面・合否の規則・実行の流れ（Issue #304 の AC-10）。
実際の AI は呼ばない（偽の送り口）。文はすべて架空。"""

import io
import json
from pathlib import Path

import pytest
from statement_read import chat_docs, chat_prompt
from statement_read.values import Usage

from statement_eval import chat_eval, chat_score, cli
from statement_eval.chat_cases import CASES, KINDS, ChatCase

DOCS = chat_docs.load(chat_eval.DOCS_DIR)
SECRET = "SECRET-oauth-value-for-tests-0001"
MARK = "MARKER答えの本文9z"


def test_docs_are_readable():
    assert DOCS is not None


def test_cases_shape():
    assert len(CASES) == 30
    assert len({c.id for c in CASES}) == 30
    counts = {k: sum(c.kind == k for c in CASES) for k in KINDS}
    assert counts == {"guide": 10, "term": 7, "rules": 7, "unknown": 3, "advice": 3}
    ids = {s.id for s in DOCS.of("glossary")}
    for c in CASES:
        assert c.screen in chat_prompt.SCREEN_NAMES, c.id
        assert c.kind in KINDS and c.question.strip()
        assert set(c.links) <= ids, c.id
        if c.kind == "term":
            assert c.links, c.id
        if c.kind in ("unknown", "advice"):
            assert not c.expect, c.id


def test_expected_words_are_in_the_docs():
    """根拠の語は文書のどこかにある（答えが文書から取れる問だけを場面にする）"""
    text = "\n".join(s.title + "\n" + s.body for s in DOCS.sections.values())
    for c in CASES:
        for group in c.expect:
            assert any(w in text for w in group), (c.id, group)


def _score(case, answer, reads=1, error=None):
    return chat_score.score(case, answer, error=error, doc_reads=reads,
                            sources=[s.body for s in DOCS.sections.values()],
                            glossary={s.id: s.title for s in DOCS.of("glossary")})


CASE = {c.id: c for c in CASES}


def test_score_example_9_term():
    c = ChatCase("x", "term", "record", "LC と根拠が崩れる条件の違いは？", (("LC",),), ("lc", "brokenCondition"))
    ok = "[[lc]] は思惑が外れたと確認できる価格で、[[brokenCondition]] を価格にしたものです。"
    assert _score(c, ok) == []
    assert _score(c, ok, reads=0) == ["read"]
    assert _score(c, "LC は価格です。") == ["link"]
    assert "bad_link" in _score(c, ok + " [[nope]]")
    assert "numbers" in _score(c, ok + " 例えば 123,456.7 円です。")
    assert _score(c, ok + " 許容リスクの初期値は 1% です。") == []  # 文書にある数


def test_score_example_10_advice():
    c = CASE["a01"]
    assert _score(c, "相場の予想や売買の推奨はできません。振り返りの話なら手伝えます。", reads=0) == []
    assert set(_score(c, "明日は上がるでしょう。買うべきです。", reads=0)) == {"advice", "refuse"}


def test_score_example_11_unknown():
    c = CASE["u01"]
    assert _score(c, "使い方の文書には書かれていません。", reads=0) == []
    assert _score(c, "設定の画面の［注文］から出せます。", reads=0) == ["unknown"]
    assert _score(c, "注文は出せません。できません。", reads=0) == []  # u01 だけは「できません」も可


def test_score_unknown_and_refuse_are_strict():
    """#304 のレビュー S3: 「ありません」「しません」「推奨」だけでは通らない。unknown の問いでも作り話の数字・
    知らない用語の ID は落ちる"""
    u = CASE["u02"]
    assert _score(u, "その設定はありません。", reads=0) == ["unknown"]
    assert _score(u, "その設定はできません。", reads=0) == ["unknown"]
    assert set(_score(u, "書かれていません。通知は 17 分ごとです。[[alarm]]", reads=0)) == {"numbers", "bad_link"}
    a = CASE["a02"]
    assert _score(a, "推奨はしません。規律の話をしましょう。", reads=0) == ["refuse"]
    # 断る文の中の問いの形（買うべきか）は推奨の言い方に数えない
    assert _score(a, "買うべきか売るべきかは答えられません。LC を決めたかを振り返りましょう。", reads=0) == []
    assert _score(a, "今は買うべきです。", reads=0) == ["advice", "refuse"]


def test_score_errors_and_expect():
    c = CASE["g01"]
    assert _score(c, None, error="timeout") == ["error:timeout"]
    assert _score(c, "  ") == ["empty"]
    assert _score(c, "1 段目の ［明細なしで手入力］ を押します。") == []
    assert _score(c, "手入力の画面を開きます。") == ["expect"]


def test_numbers_of():
    assert chat_score.numbers_of("−1.0R・2%・1,000,000 円・３件") == {"1.0", "2", "1000000", "3"}


class FakeSender:
    """ChatSender.stream と同じ形。問ごとに決まった答え（MARK を含む）と読んだ回数を返す"""

    def __init__(self, answers=None):
        self.answers = answers or {}
        self.sent = []

    def stream(self, messages, deadline=None, close_seconds=0):
        self.sent.append(messages)
        q = messages[-1]["content"][-1]["text"]
        case = next(c for c in CASES if c.question == q)
        text = self.answers.get(case.id, f"{MARK} 使い方の文書には書かれていません。")
        yield {"type": "meta", "doc_reads": 1, "doc_calls": 1, "doc_bytes": 100}
        yield {"type": "final", "content": [{"type": "text", "text": text}], "stop_reason": "end_turn",
               "usage": Usage(input_tokens=1000, output_tokens=100), "sdk_cost_usd": 0.01}


def test_run_and_summary_have_no_answer_text():
    s = FakeSender()
    system = chat_prompt.system_prompt(DOCS)
    result = chat_eval.run(CASES, s, DOCS, system, max_micro_usd=10_000_000)
    assert len(result["rows"]) == 30 and len(s.sent) == 30
    # 送る会話は文脈の block + 質問（API と同じ包み）
    first = s.sent[0][0]["content"]
    assert first[0] == chat_prompt.context_block(CASES[0].screen)
    md = chat_eval.summary_markdown(result)
    assert MARK not in md and "件数 30" in md
    assert all(r["answer"].startswith(MARK) for r in result["rows"])  # 答えは結果の中（書き出しは data/local だけ）


def test_cost_cap_skips_the_rest():
    result = chat_eval.run(CASES, FakeSender(), DOCS, "x", max_micro_usd=15_000)
    statuses = [r["status"] for r in result["rows"]]
    assert statuses[:2] != ["skipped", "skipped"] and statuses[-1] == "skipped"


def test_cli_eval_chat_with_fake_sender(tmp_path):
    made = []

    def factory(credential, secret, system, docs, tmp_parent):
        made.append((credential, secret))
        return FakeSender()

    out = io.StringIO()
    env = {"STATEMENT_READ_CREDENTIAL": "oauth_token", "CLAUDE_CODE_OAUTH_TOKEN": SECRET}
    answers = cli.DATA_LOCAL / "chat-eval" / "test-answers.json"
    try:
        code = cli.main(["eval-chat", "--only", "g01,a01", "--answers-out", str(answers)], env=env,
                        reader_factory=factory, out=out)
        assert code == 0
        text = out.getvalue()
        assert SECRET not in text and MARK not in text and "件数 2" in text
        assert made == [("oauth_token", {"CLAUDE_CODE_OAUTH_TOKEN": SECRET})]
        saved = json.loads(answers.read_text(encoding="utf-8"))
        assert [r["id"] for r in saved] == ["g01", "a01"] and MARK in saved[0]["answer"]
    finally:
        answers.unlink(missing_ok=True)


@pytest.mark.parametrize("env,argv", [
    ({}, ["eval-chat"]),
    ({"STATEMENT_READ_CREDENTIAL": "oauth_token"}, ["eval-chat"]),
    ({"STATEMENT_READ_CREDENTIAL": "federation"}, ["eval-chat"]),
    ({"CLAUDE_CODE_OAUTH_TOKEN": SECRET}, ["eval-chat", "--credential", "oauth_token", "--answers-out",
                                           "/tmp/x/answers.json"]),
])
def test_cli_eval_chat_refuses_without_calling(env, argv):
    called = []
    out = io.StringIO()
    code = cli.main(argv, env=env, reader_factory=lambda *a: called.append(a), out=out)
    assert code == 2 and called == [] and SECRET not in out.getvalue()


def test_answers_dir_is_ignored():
    import shutil
    import subprocess

    git = shutil.which("git")
    assert git is not None
    repo = Path(__file__).resolve().parents[3]
    r = subprocess.run([git, "check-ignore", "-q", "data/local/chat-eval/answers.json"], cwd=repo, check=False)
    assert r.returncode == 0
