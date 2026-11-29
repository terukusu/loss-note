"""会話の送り口（Issue #302・ADR-0029）。実際の AI も SDK も使わない（query_fn を差し込む）。値・文はすべて架空。

- ``Assembler``（生の SSE 事象 → 事象と final）・``split_last``・``history_entries``・``OneShotStore``・``code_for``
- ``ChatSender``: 送り口の守り（子の環境は方式の変数だけ・一時ディレクトリを消す・会話を保存しない指定・
  締め切りで取り消して後始末を待つ・道具はフックが止める）
"""

import asyncio
import os
import time
from pathlib import Path

import anyio
import pytest

from statement_read import agent_reader, chat
from statement_read.values import Usage

TOKEN = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl"
FED = {"ANTHROPIC_FEDERATION_RULE_ID": "fdrl_example",
       "ANTHROPIC_ORGANIZATION_ID": "00000000-0000-0000-0000-000000000001"}
PARENT = {
    "PATH": "/usr/bin", "LANG": "C.UTF-8", "GH_TOKEN": "GH-parent",
    "ANTHROPIC_API_KEY": "KEY-parent", "CLAUDE_CODE_OAUTH_TOKEN": "TOK-parent", "ANTHROPIC_AUTH_TOKEN": "AUTH",
    "ANTHROPIC_FEDERATION_RULE_ID": "fdrl_parent", "ANTHROPIC_BASE_URL": "http://elsewhere.example",
    "CLAUDE_CODE_USE_BEDROCK": "1", "AWS_BEARER_TOKEN_BEDROCK": "B", "CLAUDECODE": "1",
}
PROBE = chat.ChatTool("probe", "架空の道具", {"type": "object"}, lambda v: dict(v))
CLI_SETTINGS = {"CLAUDE_CONFIG_DIR", "CLAUDE_CODE_TMPDIR", "CLAUDE_CODE_MAX_RETRIES",
                "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
                agent_reader.MAX_OUTPUT_ENV,
                chat.RESUME_TURN_ENV, chat.RESUME_PROMPT_ENV}


class StreamEvent:
    def __init__(self, event):
        self.event = event
        self.parent_tool_use_id = None


class ResultMessage:
    def __init__(self, is_error=False, usage=None, cost=0.01, status=None, subtype="success"):
        self.is_error, self.usage, self.total_cost_usd = is_error, usage, cost
        self.api_error_status, self.subtype = status, subtype


def text_turn(parts=("架空の", "答え"), stop="end_turn", tool=False, thinking=False):
    evs = [{"type": "message_start", "message": {"usage": {"input_tokens": 100, "cache_read_input_tokens": 5}}}]
    i = 0
    if thinking:
        evs += [{"type": "content_block_start", "index": 0, "content_block": {"type": "thinking", "thinking": ""}},
                {"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "考え"}},
                {"type": "content_block_delta", "index": 0, "delta": {"type": "signature_delta", "signature": "U0lH"}},
                {"type": "content_block_stop", "index": 0}]
        i = 1
    evs += [{"type": "content_block_start", "index": i, "content_block": {"type": "text", "text": ""}}]
    evs += [{"type": "content_block_delta", "index": i, "delta": {"type": "text_delta", "text": p}} for p in parts]
    evs += [{"type": "content_block_stop", "index": i}]
    if tool:
        evs += [{"type": "content_block_start", "index": i + 1, "content_block": {
                    "type": "tool_use", "id": "toolu_1", "name": "mcp__chat__probe", "input": {}}},
                {"type": "content_block_delta", "index": i + 1,
                 "delta": {"type": "input_json_delta", "partial_json": '{"q": '}},
                {"type": "content_block_delta", "index": i + 1,
                 "delta": {"type": "input_json_delta", "partial_json": '"x"}'}},
                {"type": "content_block_stop", "index": i + 1}]
    evs += [{"type": "message_delta", "delta": {"stop_reason": stop}, "usage": {"output_tokens": 20}},
            {"type": "message_stop"}]
    return evs


# ---- Assembler ----


def test_assembler_text_and_usage():
    a = chat.Assembler()
    out = [e for ev in text_turn() for e in a.feed(ev)]
    assert out == [{"type": "text", "text": "架空の"}, {"type": "text", "text": "答え"}]
    assert a.final_content() == [{"type": "text", "text": "架空の答え"}]
    assert a.stop_reason == "end_turn"
    assert a.total_usage() == Usage(input_tokens=100, output_tokens=20, cache_read_input_tokens=5)


def test_assembler_tool_use_and_thinking_kept():
    a = chat.Assembler()
    out = [e for ev in text_turn(tool=True, thinking=True, stop="tool_use") for e in a.feed(ev)]
    assert out[0] == {"type": "thinking"}
    assert out[-1] == {"type": "tool_use", "id": "toolu_1", "name": "probe", "input": {"q": "x"}}
    assert a.final_content() == [{"type": "thinking", "thinking": "考え", "signature": "U0lH"},
                                 {"type": "text", "text": "架空の答え"},
                                 {"type": "tool_use", "id": "toolu_1", "name": "probe", "input": {"q": "x"}}]


def test_assembler_not_stopped_is_none_and_bad_json_raises():
    a = chat.Assembler()
    for ev in text_turn()[:-1]:
        a.feed(ev)
    assert a.final_content() is None
    b = chat.Assembler()
    b.feed({"type": "message_start", "message": {}})
    b.feed({"type": "content_block_start", "index": 0, "content_block": {"type": "tool_use", "id": "t", "name": "x"}})
    b.feed({"type": "content_block_delta", "index": 0, "delta": {"type": "input_json_delta", "partial_json": "{"}})
    with pytest.raises(chat.BadToolJson):
        b.feed({"type": "content_block_stop", "index": 0})


def test_assembler_usage_sums_messages_and_drops_unknown_blocks():
    a = chat.Assembler()
    for ev in text_turn() + text_turn(parts=("次",)):
        a.feed(ev)
    a.feed({"type": "content_block_start", "index": 9, "content_block": {"type": "server_tool_use"}})
    assert a.total_usage().input_tokens == 200 and a.total_usage().output_tokens == 40
    assert a.final_content() == [{"type": "text", "text": "次"}]
    assert a.messages == 2


# ---- 履歴 ----


def test_split_last():
    u = {"role": "user", "content": [{"type": "text", "text": "a"}]}
    a = {"role": "assistant", "content": [{"type": "tool_use", "id": "t", "name": "probe", "input": {}}]}
    r = {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t", "content": "x"}]}
    assert chat.split_last([u]) == ([], [{"type": "text", "text": "a"}])
    assert chat.split_last([u, a, r]) == ([u, a, r], None)
    with pytest.raises(ValueError):
        chat.split_last([u, a])


def test_history_entries_chain_and_cli_names():
    msgs = [{"role": "user", "content": [{"type": "text", "text": "a"}]},
            {"role": "assistant", "content": [{"type": "tool_use", "id": "t", "name": "probe", "input": {}}]}]
    es = chat.history_entries(msgs, "sid", "/cwd", "claude-sonnet-5-5", "2.1.316")
    assert [e["type"] for e in es] == ["user", "assistant"]
    assert es[0]["parentUuid"] is None and es[1]["parentUuid"] == es[0]["uuid"]
    assert es[1]["message"]["content"][0]["name"] == "mcp__chat__probe"
    assert msgs[1]["content"][0]["name"] == "probe"  # 元の会話は変えない
    assert all(e["sessionId"] == "sid" and e["version"] == "2.1.316" for e in es)


def test_one_shot_store():
    s = chat.OneShotStore("sid", [{"x": 1}])

    async def go():
        assert await s.load({"session_id": "sid"}) == [{"x": 1}]
        assert await s.load({"session_id": "other"}) is None
        assert await s.load({"session_id": "sid", "subpath": "agents/a"}) is None
        await s.append({}, [{"y": 1}])

    asyncio.run(go())
    assert s.appended == 1


@pytest.mark.parametrize("status,err,code", [
    (401, None, "upstream_auth"), (None, "billing_error", "upstream_auth"), (429, None, "upstream_rate_limited"),
    (None, "rate_limit", "upstream_rate_limited"), (529, None, "upstream_overloaded"),
    (400, None, "upstream_bad_request"), (500, None, "upstream_unavailable"), (None, None, "upstream_unavailable"),
])
def test_code_for(status, err, code):
    assert chat.code_for(status, err) == code


# ---- ChatSender ----


class FakeQuery:
    """claude_agent_sdk.query と同じ形。options（dict）・最初の発言・履歴・子の環境を記録し、筋書きの事象を返す"""

    def __init__(self, script="text", evs=None):
        self.script = script
        self.evs = evs
        self.calls = []
        self.cleaned = 0

    async def __call__(self, *, prompt, options):
        call = {"options": options, "prompt": None, "history": None,
                "child_env": agent_reader.spawn_env(os.environ, options["env"]),
                "dirs": sorted(os.listdir(Path(options["cwd"]).parent))}
        self.calls.append(call)
        store = options.get("session_store")
        if store is not None:
            call["history"] = await store.load({"session_id": options["resume"]})
        if options["env"].get(chat.RESUME_TURN_ENV) != "1":
            async for m in prompt:
                call["prompt"] = m
                break
        if self.script == "hang":
            try:
                await anyio.sleep(60)
            finally:
                with anyio.CancelScope(shield=True):
                    await anyio.sleep(0.01)
                    self.cleaned += 1
        if self.script == "raise":
            raise ConnectionError("SECRET 送り先の文言")
        if self.script == "tool":
            await options["hook"]({"tool_name": "mcp__chat__probe", "tool_input": {"q": "x"}}, "toolu_1", None)
        for ev in self.evs or text_turn(tool=self.script == "tool", stop="tool_use" if self.script == "tool" else
                                        "end_turn"):
            yield StreamEvent(ev)
        if self.script == "is_error":
            yield ResultMessage(is_error=True, status=429, subtype="error_during_execution")
            return
        yield ResultMessage(usage={"input_tokens": 1, "output_tokens": 1})


def sender(q, credential="api_key", secret="KEY-A", tmp=None, **kw):
    return chat.ChatSender(credential, secret, model="claude-sonnet-5-5", effort="low", system="架空の指示",
                           tools=(PROBE,), max_output_tokens=6000, query_fn=q, tmp_parent=tmp, cli_version="x", **kw)


def user(text="架空の問い"):
    return {"role": "user", "content": [{"type": "text", "text": text}]}


@pytest.fixture
def parent(monkeypatch):
    env = dict(PARENT)
    monkeypatch.setattr(os, "environ", env)
    agent_reader.scrub_process_env()
    return env


def test_stream_text_and_options(parent, tmp_path):
    q = FakeQuery()
    s = sender(q, tmp=str(tmp_path))
    evs = list(s.stream([user(), {"role": "assistant", "content": [{"type": "text", "text": "前の答え"}]},
                         user("次")], time.monotonic() + 10))
    kinds = [e["type"] for e in evs]
    assert kinds[0] == "meta" and kinds[-1] == "final"
    assert [e["text"] for e in evs if e["type"] == "text"] == ["架空の", "答え"]
    final = evs[-1]
    assert final["content"] == [{"type": "text", "text": "架空の答え"}] and final["stop_reason"] == "end_turn"
    assert final["usage"].input_tokens == 100 and final["sdk_cost_usd"] == 0.01
    opts = q.calls[0]["options"]
    assert opts["tools"] == [] and opts["setting_sources"] == [] and opts["strict_mcp_config"] is True
    assert opts["verbatim_prompts"] is True and opts["include_partial_messages"] is True
    assert opts["extra_args"] == {"no-session-persistence": None}
    assert opts["max_turns"] == 1 and opts["model"] == "claude-sonnet-5-5"
    assert opts["env"]["CLAUDE_CODE_MAX_RETRIES"] == "0" and opts["env"][agent_reader.MAX_OUTPUT_ENV] == "6000"
    assert chat.RESUME_TURN_ENV not in opts["env"]
    assert [t["name"] for t in opts["chat_tools"]] == ["probe"]
    assert [e["type"] for e in q.calls[0]["history"]] == ["user", "assistant"]
    assert q.calls[0]["prompt"]["message"]["content"] == [{"type": "text", "text": "次"}]
    assert list(tmp_path.iterdir()) == []  # 要求ごとの一時ディレクトリは消える


@pytest.mark.parametrize("method,secret,names,kw", [
    ("api_key", "KEY-A", {"ANTHROPIC_API_KEY"}, {}),
    ("oauth_token", "TOK-O", {"CLAUDE_CODE_OAUTH_TOKEN"}, {}),
    ("federation", FED, set(FED) | {"ANTHROPIC_IDENTITY_TOKEN_FILE"}, {"identity_token": TOKEN}),
])
def test_child_env_only_method_names(parent, tmp_path, method, secret, names, kw):
    """AC-11（送り口）: 親に全方式の資格情報があっても、子の資格情報の名前は選んだ方式の変数だけ"""
    q = FakeQuery()
    evs = list(sender(q, method, secret, str(tmp_path), **kw).stream([user()]))
    assert evs[-1]["type"] == "final"
    env = q.calls[0]["child_env"]
    creds = {k for k in env if agent_reader.is_credential_name(k)} - CLI_SETTINGS
    assert creds == names
    assert all(env[k] for k in names)
    assert env["GH_TOKEN"] == ""
    if method != "api_key":
        assert "ANTHROPIC_API_KEY" not in env


def test_federation_without_token_does_not_send(parent, tmp_path):
    q = FakeQuery()
    evs = list(sender(q, "federation", FED, str(tmp_path)).stream([user()]))
    assert evs == [{"type": "error", "code": "identity_token", "error_type": None, "status": None}]
    assert q.calls == [] and list(tmp_path.iterdir()) == []


def test_continuation_sets_resume_env_and_no_prompt(parent, tmp_path):
    q = FakeQuery()
    msgs = [user(), {"role": "assistant", "content": [{"type": "tool_use", "id": "toolu_1", "name": "probe",
                                                         "input": {"q": "x"}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": "{}"}]}]
    evs = list(sender(q, tmp=str(tmp_path)).stream(msgs))
    assert evs[-1]["type"] == "final"
    call = q.calls[0]
    assert call["prompt"] is None and len(call["history"]) == 3
    assert call["options"]["env"][chat.RESUME_TURN_ENV] == "1"
    assert call["options"]["env"][chat.RESUME_PROMPT_ENV] == chat.RESUME_PROMPT


def test_tool_is_stopped_by_hook(parent, tmp_path):
    q = FakeQuery("tool")
    s = sender(q, tmp=str(tmp_path))
    evs = list(s.stream([user()]))
    assert [e for e in evs if e["type"] == "tool_use"] == [
        {"type": "tool_use", "id": "toolu_1", "name": "probe", "input": {"q": "x"}}]
    assert evs[-1]["stop_reason"] == "tool_use" and s.hooked == ["mcp__chat__probe"] and s.tool_calls == 0


def test_hook_denies_and_stops():
    seen: list = []
    out = asyncio.run(chat.make_hook(seen)({"tool_name": "Bash", "tool_input": {"cmd": "SECRET"}}, "t", None))
    assert out["continue_"] is False and out["hookSpecificOutput"]["permissionDecision"] == "deny"
    assert seen == ["Bash"]  # 入力は持たない


def test_deadline_cancels_and_cleans(parent, tmp_path):
    q = FakeQuery("hang")
    t0 = time.monotonic()
    evs = list(sender(q, tmp=str(tmp_path)).stream([user()], time.monotonic() + 0.2))
    assert evs[-1] == {"type": "error", "code": "timeout", "error_type": None, "status": None}
    assert time.monotonic() - t0 < 5
    assert q.cleaned == 1  # 取り消しで後始末が走った（cancel scope）
    assert list(tmp_path.iterdir()) == []


def test_upstream_errors_have_no_text(parent, tmp_path):
    evs = list(sender(FakeQuery("raise"), tmp=str(tmp_path)).stream([user()]))
    assert evs[-1]["type"] == "error" and evs[-1]["code"] == "upstream_unavailable"
    assert "SECRET" not in repr(evs)
    evs = list(sender(FakeQuery("is_error"), tmp=str(tmp_path)).stream([user()]))
    assert evs[-1]["code"] == "upstream_rate_limited" and evs[-1]["status"] == 429


def test_incomplete_answer(parent, tmp_path):
    evs = list(sender(FakeQuery(evs=text_turn()[:-1]), tmp=str(tmp_path)).stream([user()]))
    assert evs[-1]["type"] == "error" and evs[-1]["code"] == "upstream_incomplete"


def test_parent_credential_env_is_refused(monkeypatch, tmp_path):
    # 実の SDK の経路（query_fn なし）: 親の環境に系統の名前が残っていれば送らない（SDK が無ければ sdk_missing）
    import sys

    env = dict(PARENT)
    monkeypatch.setattr(os, "environ", env)
    monkeypatch.setitem(sys.modules, "claude_agent_sdk", None)
    evs = list(chat.ChatSender("api_key", "KEY-A", model="claude-sonnet-5-5", effort="low", system="x",
                               max_output_tokens=10, tmp_parent=str(tmp_path)).stream([user()]))
    assert evs[-1]["code"] == "sdk_missing"


def test_repr_has_no_secret():
    s = chat.ChatSender("api_key", "KEY-SECRET-VALUE", model="m", effort="low", system="x", max_output_tokens=1)
    assert "KEY-SECRET-VALUE" not in repr(s)


def test_tools_bytes_counts_definitions():
    assert chat.tools_bytes(()) == 0
    assert chat.tools_bytes((PROBE,)) == len(
        '{"name": "probe", "description": "架空の道具", "input_schema": {"type": "object"}}'.encode())


def test_max_tokens_is_its_own_error(parent, tmp_path):
    evs = text_turn(stop="max_tokens")
    q = FakeQuery("is_error", evs=evs)
    out = list(sender(q, tmp=str(tmp_path)).stream([user()]))
    assert out[-1]["type"] == "error" and out[-1]["code"] == "max_tokens"


def test_close_budget_is_shared(parent, tmp_path):
    # 終わりの事象の後の後始末の待ちは読み捨てと join を合わせて close_seconds まで
    q = FakeQuery("hang")
    t0 = time.monotonic()
    out = list(sender(q, tmp=str(tmp_path)).stream([user()], time.monotonic() + 0.1, close_seconds=1.0))
    assert out[-1]["code"] == "timeout"
    assert time.monotonic() - t0 < 0.1 + 1.0 + 0.5
