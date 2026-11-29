"""結合: 同梱の本物の Claude Code CLI を、127.0.0.1 の偽の Messages API に向けて会話を送る（Issue #302 の AC-2・AC-3・
AC-11・AC-12・AC-13。ADR-0029 の spike を固定する）。

依存グループ ai（claude_agent_sdk）があるときだけ流れる（確認コマンド・CI は ai を入れないのでスキップ。SDK を上げる
ときに手元で ``uv sync --locked --group ai`` の後に流す）。Anthropic は呼ばない（送り先は 127.0.0.1・資格情報は
架空の値）。
履歴の渡し方（SDK の session_store + resume と ``--no-session-persistence`` の組み合わせ・transcript の形・
``CLAUDE_CODE_RESUME_*``）は文書化されていない CLI の内部に依存するので、版を上げたらここで検出する。
"""

import json
import os
import tempfile
import time
from pathlib import Path

import pytest

claude_agent_sdk = pytest.importorskip("claude_agent_sdk")

from helpers.fake_messages_api import (  # noqa: E402
    DOC_TOOL,
    EXCHANGED,
    FILL_INPUT,
    REVIEW_INPUT,
    SIG,
    TEXT_PARTS,
    THINKING_TEXT,
    TOOL_INPUT,
    FakeMessagesApi,
)
from statement_read import agent_reader, app_settings, chat_docs, pricing  # noqa: E402
from statement_read.chat import DOCS_FALLBACK_TEXT, RESUME_PROMPT, ChatSender, ChatTool, to_cli_name  # noqa: E402

from loss_note_api import chat_request  # noqa: E402

BUNDLED = Path(claude_agent_sdk.__file__).parent / "_bundled" / "claude"
pytestmark = pytest.mark.skipif(not BUNDLED.exists(),
                                reason="同梱の Claude Code CLI が無い（wheel の無いプラットフォーム）")

DUMMY = "dummy-oauth-value-for-tests-0000"  # 32 文字の架空の値
KEY = "dummy-api-key-value-for-tests-000000000"
TOKEN = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl"  # 架空の JWT の形
FED = {"ANTHROPIC_FEDERATION_RULE_ID": "fdrl_example",
       "ANTHROPIC_ORGANIZATION_ID": "00000000-0000-0000-0000-000000000001"}
# 親の環境に置く全方式の資格情報・送り先の変数（架空。入口の scrub_process_env が名前ごと外す）
PARENT_CREDS = {
    "ANTHROPIC_API_KEY": "parent-key-dummy-value-0123456789", "CLAUDE_CODE_OAUTH_TOKEN": "parent-oauth-dummy-0123",
    "ANTHROPIC_AUTH_TOKEN": "parent-auth-dummy", "ANTHROPIC_BASE_URL": "http://elsewhere.example",
    "ANTHROPIC_FEDERATION_RULE_ID": "fdrl_parent", "CLAUDE_CODE_USE_BEDROCK": "1", "AWS_BEARER_TOKEN_BEDROCK": "b",
}
PROBE = ChatTool("probe", "架空の試しの道具", {"type": "object", "properties": {"q": {"type": "string"}},
                                          "required": ["q"]}, lambda v: dict(v))
SYSTEM = "架空の system の指示"
MARK = "SECRET_MARKER_chat_q7"


def live_children() -> list[int]:
    me = os.getpid()
    out = []
    for d in Path("/proc").iterdir():
        if not d.name.isdigit():
            continue
        try:
            fields = (d / "stat").read_text().rsplit(")", 1)[1].split()
        except OSError:
            continue
        if int(fields[1]) == me and fields[0] != "Z":
            out.append(int(d.name))
    return out


@pytest.fixture
def parent(monkeypatch, tmp_path):
    """親の環境に全方式の資格情報を置いてから入口と同じく外す。一時ディレクトリを tmp_path に寄せ、終わった後に子と
    一時ディレクトリ（要求ごとの chat-* と SDK が履歴を書く claude-resume-*）が残らないことを確かめる"""
    env = {**os.environ, **PARENT_CREDS, "CLAUDE_AGENT_SDK_SKIP_VERSION_CHECK": "1"}
    monkeypatch.setattr(os, "environ", env)
    agent_reader.scrub_process_env()
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    yield tmp_path
    deadline = time.monotonic() + 10
    while (live_children() or list(tmp_path.iterdir())) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert live_children() == []
    assert sorted(p.name for p in tmp_path.iterdir()) == []


def sender(api: FakeMessagesApi, credential="oauth_token", secret=DUMMY, tools=(), **kw) -> ChatSender:
    return ChatSender(credential, secret, model=app_settings.APP_CHAT_MODEL, effort=app_settings.APP_CHAT_EFFORT,
                      system=SYSTEM, tools=tools, max_output_tokens=app_settings.APP_CHAT_MAX_OUTPUT_TOKENS,
                      max_turns=app_settings.APP_CHAT_MAX_TURNS, extra_env={"ANTHROPIC_BASE_URL": api.base_url}, **kw)


def strip(messages: list[dict]) -> list[dict]:
    """CLI が足す role=system の message と cache_control を除き、content を block の list にそろえる"""
    out = []
    for m in messages:
        if m["role"] == "system":
            continue
        c = m["content"]
        if isinstance(c, str):
            c = [{"type": "text", "text": c}]
        out.append({"role": m["role"], "content": [{k: v for k, v in b.items() if k != "cache_control"} for b in c]})
    return out


def user(text: str) -> dict:
    return {"role": "user", "content": [{"type": "text", "text": text}]}


def run(s: ChatSender, messages: list[dict]) -> list[dict]:
    return list(s.stream(messages, time.monotonic() + 60))


def assert_input_within_bound(post: dict, messages: list[dict], tools=()) -> None:
    """予約額の入力の上界の前提（レビューの指摘 2）: CLI が上流へ送る本文の UTF-8 のバイト数（トークン数 ≤ バイト数）が
    送った会話・指示・道具の定義のバイト数 + CLI の上乗せ以下"""
    sent = len(json.dumps(post["body"], ensure_ascii=False).encode("utf-8"))
    bound = chat_request.input_bytes(messages, SYSTEM, tuple(tools)) + pricing.CLI_OVERHEAD_TOKENS
    assert sent <= bound, (sent, bound)


def test_history_reaches_upstream_in_order(parent):
    """AC-2: 3 件の会話の前の 2 件が、本人の文・AI の答えの順で上流に届く（履歴は session_store + resume）"""
    msgs = [user("架空の最初の問い"), {"role": "assistant", "content": [{"type": "text", "text": "架空の最初の答え"}]},
            user("架空の次の問い")]
    with FakeMessagesApi("text") as api:
        evs = run(sender(api), msgs)
        posts = api.posts()
    assert evs[-1]["type"] == "final" and evs[-1]["stop_reason"] == "end_turn"
    assert "".join(e["text"] for e in evs if e["type"] == "text") == "".join(TEXT_PARTS)
    assert evs[-1]["content"] == [{"type": "text", "text": "".join(TEXT_PARTS)}]
    assert len(posts) == 1  # 上流は 1 回（再試行しない・道具の往復を CLI がしない）
    body = posts[0]["body"]
    assert strip(body["messages"]) == msgs
    assert_input_within_bound(posts[0], msgs)
    # 送り口が決めた引数: モデル・effort・最大出力・system（CLI が前に足す block の後ろ）・組み込みのツールなし
    assert body["model"] == app_settings.APP_CHAT_MODEL
    assert body["max_tokens"] == app_settings.APP_CHAT_MAX_OUTPUT_TOKENS
    assert body["output_config"]["effort"] == app_settings.APP_CHAT_EFFORT
    assert body["system"][-1]["text"] == SYSTEM
    assert all(not t["name"].startswith(("Bash", "Read", "Write", "Edit", "Glob", "Grep", "Web"))
               for t in body.get("tools") or [])


def test_thinking_block_kept_in_final_and_history(parent):
    """考える過程の block（署名つき）は final の content にそのまま入り、次の要求の履歴で変えずに上流へ届く"""
    with FakeMessagesApi("thinking") as api:
        evs = run(sender(api), [user("架空の問い")])
    final = evs[-1]
    assert final["type"] == "final"
    assert final["content"][0] == {"type": "thinking", "thinking": THINKING_TEXT, "signature": SIG}
    assert {"type": "thinking"} in evs  # 事象は中身の無い印だけ
    msgs = [user("架空の問い"), {"role": "assistant", "content": final["content"]}, user("架空の次の問い")]
    with FakeMessagesApi("text") as api:
        run(sender(api), msgs)
        posts = api.posts()
    assert strip(posts[0]["body"]["messages"]) == msgs


def test_tool_roundtrip_through_real_cli(parent):
    """AC-3: AI の道具の呼び出しはフックが止めて final（tool_use）で返り、続きの要求で道具の結果が上流に届く"""
    first = [user("架空の問い（道具を使う）")]
    with FakeMessagesApi("tool") as api:
        s = sender(api, tools=(PROBE,))
        evs = run(s, first)
        assert len(api.posts()) == 1
        tools_first = sorted(t["name"] for t in api.posts()[0]["body"].get("tools") or [])
    uses = [e for e in evs if e["type"] == "tool_use"]
    assert uses == [{"type": "tool_use", "id": "toolu_fake_1", "name": "probe", "input": TOOL_INPUT}]
    final = evs[-1]
    assert final["type"] == "final" and final["stop_reason"] == "tool_use"
    assert [b["type"] for b in final["content"]] == ["text", "tool_use"]
    assert s.tool_calls == 0  # 道具の関数は呼ばれない（フックが止める）
    assert to_cli_name("probe") in tools_first
    nxt = first + [{"role": "assistant", "content": final["content"]},
                   {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_fake_1",
                                                 "content": '{"answer":"架空の結果 TOOL_MARK"}'}]}]
    with FakeMessagesApi("tool") as api:
        evs2 = run(sender(api, tools=(PROBE,)), nxt)
        posts = api.posts()
    assert evs2[-1]["type"] == "final" and evs2[-1]["stop_reason"] == "end_turn"
    assert len(posts) == 1
    assert_input_within_bound(posts[0], nxt, (PROBE,))
    got = strip(posts[0]["body"]["messages"])
    # 最後の user（道具の結果）の末尾に CLI が RESUME_PROMPT の文を 1 つ足す。それを除けば送った会話と同じ
    assert got[-1]["content"][-1] == {"type": "text", "text": RESUME_PROMPT}
    got[-1]["content"] = got[-1]["content"][:-1]
    want = json.loads(json.dumps(nxt))
    want[1]["content"][1]["name"] = to_cli_name("probe")
    assert got == want
    # 続きの要求にも道具の定義が載る（入力の stream を結果まで開けておく）
    assert to_cli_name("probe") in [t["name"] for t in posts[0]["body"].get("tools") or []]


def test_max_tokens_recovery_requests_are_counted_in_reserve(parent):
    """レビューの指摘 1: 答えが最大出力に届いて止まると、CLI は max_turns = 1 でも「続きを書け」の要求を自分で足す。
    その回数（1 + 3 = 4 回）を予約額の式の turn に入れている（APP_CHAT_RESERVE_TURNS = turn の上限 + 3。#304 で turn の
    上限が 2 になり、読みの turn の後でも続きは 3 回 = test_read_doc_and_max_tokens_stay_within_reserve_turns）。
    終わりは error max_tokens"""
    msgs = [user("架空の長い答えになる問い")]
    with FakeMessagesApi("max_tokens") as api:
        evs = run(sender(api), msgs)
        posts = api.posts()
    assert len(posts) == 1 + 3 and len(posts) <= app_settings.APP_CHAT_RESERVE_TURNS
    assert evs[-1]["type"] == "error" and evs[-1]["code"] == "max_tokens"
    # 続きの要求ごとの本文の伸びは前の出力の分だけ（式の「前の出力 M を書き込みとして数える」の前提）
    sizes = [len(json.dumps(p["body"], ensure_ascii=False).encode()) for p in posts]
    assert sizes == sorted(sizes)
    assert_input_within_bound(posts[0], msgs)


def test_at_path_is_not_read(parent, tmp_path_factory):
    """AC-13: 本人の文の @パス をファイルとして読ませない"""
    marker = tmp_path_factory.mktemp("marker") / "marker.txt"
    marker.write_text(MARK)
    with FakeMessagesApi("text") as api:
        run(sender(api), [user(f"@{marker} を読んで /help")])
        posts = api.posts()
    assert posts and all(MARK not in json.dumps(r["body"], ensure_ascii=False) for r in posts)


def test_upstream_429_not_retried(parent):
    with FakeMessagesApi("err429") as api:
        evs = run(sender(api), [user("架空の問い")])
        posts = api.posts()
    assert evs[-1]["type"] == "error" and evs[-1]["code"] == "upstream_rate_limited"
    assert len(posts) == 1  # CLAUDE_CODE_MAX_RETRIES=0


@pytest.mark.parametrize("method", ["oauth_token", "api_key", "federation"])
def test_credential_reaches_upstream_only_for_method(parent, method):
    """AC-11: 選んだ方式の資格情報だけが上流に届く（親の値は外してあるので届かない）"""
    secret = {"oauth_token": DUMMY, "api_key": KEY, "federation": FED}[method]
    kw = {"identity_token": TOKEN} if method == "federation" else {}
    with FakeMessagesApi("text") as api:
        evs = run(sender(api, method, secret, **kw), [user("架空の問い")])
        posts = api.posts()
        exchanges = api.exchanges()
    assert evs[-1]["type"] == "final"
    req = posts[0]
    if method == "oauth_token":
        assert req["authorization"] == {"scheme": "Bearer", "len": len(DUMMY)} and req["x_api_key"] is None
    elif method == "api_key":
        assert req["x_api_key"] == {"scheme": None, "len": len(KEY)} and req["authorization"] is None
    else:
        assert exchanges and exchanges[0]["body"]["assertion_len"] == len(TOKEN)
        assert req["authorization"] == {"scheme": "Bearer", "len": len(EXCHANGED)} and req["x_api_key"] is None


def test_chat_api_end_to_end_through_real_cli(parent, monkeypatch):
    """AC-1 の本物の CLI 版: 入口から SSE が accepted → progress → text → done の順に届く"""
    from conftest import ApiClient  # noqa: F401 - 土台の読み込み順のため
    from helpers.emulator import PROJECT
    from helpers.memory_store import MemoryStore
    from helpers.tokens import unsigned_token

    from loss_note_api.app import create_app
    from loss_note_api.read_limits import ReadLimits
    from loss_note_api.runtime import AUTH_EMULATOR, FIRESTORE_EMULATOR

    monkeypatch.setitem(os.environ, AUTH_EMULATOR, "127.0.0.1:9099")
    monkeypatch.setitem(os.environ, FIRESTORE_EMULATOR, "127.0.0.1:8080")
    store = MemoryStore()
    env = {AUTH_EMULATOR: "127.0.0.1:9099", FIRESTORE_EMULATOR: "127.0.0.1:8080", "GOOGLE_CLOUD_PROJECT": PROJECT,
           "STATEMENT_READ_CREDENTIAL": "oauth_token", "CLAUDE_CODE_OAUTH_TOKEN": DUMMY}
    with FakeMessagesApi("text") as api:
        app = create_app(env, store=store, read_limits=ReadLimits(),
                         chat_options={"extra_env": {"ANTHROPIC_BASE_URL": api.base_url}})
        c = app.test_client()
        h = {"Authorization": f"Bearer {unsigned_token('chatCliA', PROJECT)}"}
        assert c.put("/api/chat/consent", json={"version": 3}, headers=h).status_code == 200
        res = c.post("/api/chat", json={"messages": [user("架空の問い")], "context": {"screen": "home"}}, headers=h)
        text = res.get_data(as_text=True)
        posts = api.posts()
    assert res.status_code == 200 and res.mimetype == "text/event-stream"
    names = [line[len("event: "):] for line in text.splitlines() if line.startswith("event: ")]
    assert names[0] == "accepted" and names[1] == "progress" and names[-1] == "done"
    assert set(names[2:-1]) == {"text"}
    # 文脈は最後の本人の発言の先頭の block
    assert strip(posts[0]["body"]["messages"])[-1]["content"][0]["text"] == '<context>{"screen":"home"}</context>'


# ---- #304: 文書の道具 read_doc（AC-6）----

DOCS = chat_docs.load(Path(__file__).resolve().parents[2] / "docs" / "user-guide")


def doc_sender(api: FakeMessagesApi) -> ChatSender:
    assert DOCS is not None
    return sender(api, docs=DOCS)


def test_read_doc_through_real_cli(parent):
    """AC-6: 本物の CLI が read_doc を呼ぶと、フックが通して API の中の関数が節を返し、その結果が次の上流の要求に
    届く。上流は 2 回（読み + 答え）。事象・final には read_doc が出ない"""
    with FakeMessagesApi("doc") as api:
        s = doc_sender(api)
        evs = run(s, [user("架空の問い（用語）")])
        posts = api.posts()
    assert len(posts) == 2
    assert DOC_TOOL in [t["name"] for t in posts[0]["body"].get("tools") or []]
    results = [b for m in posts[1]["body"]["messages"] if m["role"] == "user" and isinstance(m["content"], list)
               for b in m["content"] if b.get("type") == "tool_result"]
    assert len(results) == 1
    content = results[0]["content"]
    text = content if isinstance(content, str) else "".join(c.get("text", "") for c in content)
    assert text.startswith("[用語集 lc「LC」]"), text[:200]
    assert {"type": "doc"} in evs and not [e for e in evs if e["type"] == "tool_use"]
    final = evs[-1]
    assert final["type"] == "final" and final["content"] == [{"type": "text", "text": "".join(TEXT_PARTS)}]
    meta = [e for e in evs if e["type"] == "meta" and "doc_reads" in e]
    assert meta and meta[0]["doc_reads"] == 1
    assert s.hooked == [DOC_TOOL] and s.tool_calls == 0
    # 予約額の入力の上界の前提: 読みの後の要求も、本文 + 指示 + 文書の道具の定義 + 読んだ量 + 上乗せ以下
    sent = len(json.dumps(posts[1]["body"], ensure_ascii=False).encode("utf-8"))
    bound = (chat_request.input_bytes([user("架空の問い（用語）")], SYSTEM, (), docs=True)
             + chat_docs.request_tokens_bound() + pricing.CLI_OVERHEAD_TOKENS)
    assert sent <= bound, (sent, bound)


def test_read_doc_and_max_tokens_stay_within_reserve_turns(parent):
    """AC-6: 読みの turn の後に答えが最大出力に届いても、上流の呼び出しの回数は予約額の式の turn 以下"""
    with FakeMessagesApi("doc_max_tokens") as api:
        evs = run(doc_sender(api), [user("架空の長い答えになる問い")])
        posts = api.posts()
    assert len(posts) == 1 + 1 + 3 == app_settings.APP_CHAT_RESERVE_TURNS  # 読み + 答え + CLI の続き 3 回
    assert evs[-1]["type"] == "error" and evs[-1]["code"] == "max_tokens"


def test_read_doc_every_turn_stops_at_max_turns(parent):
    """AC-6: 毎回 read_doc を呼ぶ AI でも、上流の呼び出しは turn の上限（2）で止まる"""
    with FakeMessagesApi("doc_again") as api:
        evs = run(doc_sender(api), [user("架空の問い")])
        posts = api.posts()
    assert len(posts) == app_settings.APP_CHAT_MAX_TURNS
    # 読もうとしたまま終わった答えは、画面が道具を待たないように docs_limit。見える文が無ければ決まった答え（答え
    # られないと言う）を足す（空の答えで終わらせない。#306 の 2 回目の評価の g10）
    assert evs[-1]["type"] == "final" and evs[-1]["stop_reason"] == "docs_limit"
    assert evs[-1]["content"] == [{"type": "text", "text": DOCS_FALLBACK_TEXT}]
    assert {"type": "text", "text": DOCS_FALLBACK_TEXT} in evs
    assert not [e for e in evs if e["type"] == "tool_use"]


def test_max_tokens_before_read_stays_within_reserve_turns(parent):
    """#304 のレビュー S1: 読みの前の turn が最大出力で止まり、CLI の続きの要求で read_doc を呼び、答えがまた最大出力に
    届く筋。同梱の CLI 2.1.316 は続きの 3 回を turn ごとに数える（止めなければ 1 + 1 + 1 + 3 = 6 回を手元で観測）ので、
    フックは最初の上流の message の read_doc だけを通し、続きの後の read_doc は要求を終える。上流は 2 回で、
    予約額の turn（5）の内側"""
    with FakeMessagesApi("mt_then_doc") as api:
        evs = run(doc_sender(api), [user("架空の長い答えになる問い")])
        posts = api.posts()
    assert len(posts) <= app_settings.APP_CHAT_RESERVE_TURNS
    # 続きの要求（2 つ目の message）の read_doc はフックが止める = 読みも答えの turn も無い
    assert len(posts) == 2 and not any(
        b.get("type") == "tool_result" for p in posts for m in p["body"]["messages"] if isinstance(m["content"], list)
        for b in m["content"])
    assert {"type": "doc"} in evs and evs[-1]["type"] in ("final", "error")


FIXTURE = json.loads((Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "records" / "chat-tools.json")
                     .read_text(encoding="utf-8"))


def test_read_only_tools_roundtrip_through_real_cli(parent):
    """#305 の AC-8: 登録の読むだけの 3 本が定義（入力の形）ごと上流に載り、trade_detail の呼び出しはフックが止めて
    final（tool_use）で返る。画面の結果（見本）を付けた続きの要求で結果が上流に届き、入力のバイト数は予約額の上界の内側"""
    tools = chat_request.CHAT_TOOLS
    first = [user("架空の問い（この取引の判定は）")]
    with FakeMessagesApi("review") as api:
        s = sender(api, tools=tools)
        evs = run(s, first)
        posts = api.posts()
    assert len(posts) == 1
    defs = {t["name"]: t for t in posts[0]["body"].get("tools") or []}
    for t in tools:
        assert to_cli_name(t.name) in defs
        assert defs[to_cli_name(t.name)]["input_schema"]["properties"].keys() == t.input_schema["properties"].keys()
    assert not any(n.endswith(("set", "save", "write", "delete")) for n in defs)
    final = evs[-1]
    assert final["type"] == "final" and final["stop_reason"] == "tool_use"
    use = next(b for b in final["content"] if b["type"] == "tool_use")
    assert use["name"] == "trade_detail" and use["input"] == REVIEW_INPUT and s.tool_calls == 0
    result = next(c["content"] for c in FIXTURE["cases"] if c["name"] == "trade_detail")
    nxt = first + [{"role": "assistant", "content": final["content"]},
                   {"role": "user", "content": [{"type": "tool_result", "tool_use_id": use["id"], "content": result}]}]
    with FakeMessagesApi("review") as api:
        evs2 = run(sender(api, tools=tools), nxt)
        posts = api.posts()
    assert evs2[-1]["type"] == "final" and evs2[-1]["stop_reason"] == "end_turn"
    got = strip(posts[0]["body"]["messages"])
    assert got[-1]["content"][0] == {"type": "tool_result", "tool_use_id": use["id"], "content": result}
    assert_input_within_bound(posts[0], nxt, tools)


def test_suggest_fields_roundtrip_through_real_cli(parent):
    """#306 の AC-1・AC-8: 入力の案の道具 suggest_fields が定義（案にできる欄の列挙）ごと上流に載り、呼び出しは
    フックが止めて final（tool_use）で返る（CLI の中で実行しない = 下書きにも保存先にも触れない）。画面の結果を
    付けた続きで答える"""
    tools = chat_request.CHAT_TOOLS
    first = [user("架空の問い（手数料は 220 円）")]
    with FakeMessagesApi("fill") as api:
        s = sender(api, tools=tools)
        evs = run(s, first)
        posts = api.posts()
    defs = {t["name"]: t for t in posts[0]["body"].get("tools") or []}
    sug = defs[to_cli_name("suggest_fields")]["input_schema"]["properties"]["suggestions"]["items"]["properties"]
    assert "lc" not in sug["field"]["enum"] and "lcMove" not in sug["field"]["enum"]
    final = evs[-1]
    assert final["type"] == "final" and final["stop_reason"] == "tool_use"
    use = next(b for b in final["content"] if b["type"] == "tool_use")
    assert use["name"] == "suggest_fields" and use["input"] == FILL_INPUT and s.tool_calls == 0
    result = '{"shown_count":1,"rejected":[]}'
    nxt = first + [{"role": "assistant", "content": final["content"]},
                   {"role": "user", "content": [{"type": "tool_result", "tool_use_id": use["id"], "content": result}]}]
    with FakeMessagesApi("fill") as api:
        evs2 = run(sender(api, tools=tools), nxt)
        posts = api.posts()
    assert evs2[-1]["type"] == "final" and evs2[-1]["stop_reason"] == "end_turn"
    assert strip(posts[0]["body"]["messages"])[-1]["content"][0]["content"] == result
    assert_input_within_bound(posts[0], nxt, tools)
