"""偽の claude_agent_sdk（会話の入口のテスト用。Issue #302。実際の AI は呼ばない）。

``install(monkeypatch)`` で ``sys.modules["claude_agent_sdk"]``（と ``claude_agent_sdk._cli_version``）に差し込む。
送り口は親の環境に資格情報の系統の名前が残っていると送らないので、``os.environ`` はテストの間だけ写しの dict に
差し替え、入口と同じく系統の名前を外す（テストの process の環境を変えない）。

``query`` は受けた options・最初の user の発言（新しい発言のとき）・session_store から読んだ履歴の項目・SDK と同じ
重ね方で
作った子の環境を ``calls`` に記録し、``script`` の筋書きで生の SSE 事象（StreamEvent）と ResultMessage を返す:

- ``"text"``: 文（``text_parts``）だけ / ``"thinking"``: 考える過程の block（署名つき）の後に文
- ``"tool"``: 文の後に、登録の最初の道具の呼び出し（入力 ``tool_input``）。フックを本物と同じ経路で呼ぶ
- ``"tool_named"``: 名前 ``tool_name`` の道具の呼び出し（登録に無い名前の試験）/ ``"bad_json"``: 道具の入力が
  JSON でない
- ``"raise"``: 送り先の失敗（例外。文言に ``raise_text``）/ ``"is_error"``: 送り先のエラーの結果
  （状態 ``error_status``）
- ``"no_final"``: message_stop の前に結果が来る（終わらない答え）
- ``"doc"``: 1 つ目の message で文書の道具 read_doc（入力 ``doc_input``）を呼び（フック → 登録の server ``docs`` の
  関数。返りを ``doc_results`` に残す）、2 つ目の message で文を返す（#304）
- ``"hang"``: 締め切りまで返さない（取り消されたら shield の中で後始末をして ``cleaned`` を数える）

``hold`` が Event なら、事象を返す前にそれが立つまで待つ（同時の要求の試験）。ResultMessage の使用量と合計額は
``result_usage``・``result_cost``。値はすべて架空。
"""

import os
import sys
import threading
import types

import anyio
from statement_read.agent_reader import scrub_process_env, spawn_env
from statement_read.chat import RESUME_TURN_ENV

from helpers.fake_agent_sdk import ClaudeAgentOptions, HookMatcher, create_sdk_mcp_server, tool

TEXT_PARTS = ("架空の", "答えの文。")
SIG = "c2lnLWZha2UtY2hhdA=="


class StreamEvent:
    def __init__(self, event: dict):
        self.event = event
        self.parent_tool_use_id = None


class AssistantMessage:
    def __init__(self, content=None, error=None):
        self.content = content or []
        self.error = error


class ResultMessage:
    def __init__(self, is_error=False, usage=None, cost=None, status=None, subtype="success"):
        self.is_error = is_error
        self.usage = usage
        self.total_cost_usd = cost
        self.api_error_status = status
        self.subtype = subtype
        self.duration_ms = 1300
        self.duration_api_ms = 1200


def _text_events(index: int, parts) -> list[dict]:
    out = [{"type": "content_block_start", "index": index, "content_block": {"type": "text", "text": ""}}]
    out += [{"type": "content_block_delta", "index": index, "delta": {"type": "text_delta", "text": p}} for p in parts]
    out.append({"type": "content_block_stop", "index": index})
    return out


class FakeChatSdk(types.ModuleType):
    def __init__(self):
        super().__init__("claude_agent_sdk")
        self.ClaudeAgentOptions = ClaudeAgentOptions
        self.HookMatcher = HookMatcher
        self.create_sdk_mcp_server = create_sdk_mcp_server
        self.tool = tool
        self.query = self._query
        self.calls: list[dict] = []
        self.script = "text"
        self.text_parts = TEXT_PARTS
        self.tool_input: object = {"q": "架空の問い"}
        self.tool_name = "unknown"
        self.raise_text = "upstream failed"
        self.error_status: int | None = 429
        self.result_usage: dict | None = {"input_tokens": 1500, "output_tokens": 300}
        self.result_cost: float | None = 0.01
        self.hold: threading.Event | None = None
        self.cleaned = 0
        self.hook_results: list[dict] = []
        self.doc_input: object = {"reads": [{"file": "glossary", "section": "lc"}]}
        self.doc_results: list[dict] = []
        self._lock = threading.Lock()

    async def _query(self, *, prompt, options):
        call = {"options": options, "prompt": None, "history": None,
                "child_env": spawn_env(os.environ, options.env)}
        with self._lock:
            self.calls.append(call)
        store = getattr(options, "session_store", None)
        if store is not None:
            call["history"] = await store.load({"project_key": "fake", "session_id": options.resume})
        if options.env.get(RESUME_TURN_ENV) != "1":
            async for m in prompt:
                call["prompt"] = m
                break
        if self.hold is not None:
            await anyio.to_thread.run_sync(self.hold.wait)
        async for m in self._run(options):
            yield m

    async def _run(self, options):
        # 生の事象の usage も ResultMessage の使用量に合わせる（None = 使用量を返さない = 精算できない）
        u = self.result_usage or {}
        start_usage = {"input_tokens": u["input_tokens"], "output_tokens": 1} if u else {}
        delta_usage = {"output_tokens": u["output_tokens"]} if u else {}
        start = {"type": "message_start", "message": {"id": "msg_fake", "type": "message", "role": "assistant",
                                                       "content": [], "usage": start_usage}}
        if self.script == "raise":
            raise ConnectionError(self.raise_text)
        if self.script == "hang":
            try:
                await anyio.sleep(60)
            finally:
                with anyio.CancelScope(shield=True):
                    await anyio.sleep(0.01)
                    self.cleaned += 1
        if self.script == "is_error":
            yield AssistantMessage([], error="rate_limit")
            yield ResultMessage(is_error=True, usage=self.result_usage, cost=self.result_cost,
                                status=self.error_status, subtype="error_during_execution")
            return
        if self.script == "doc":
            import json

            servers = getattr(options, "mcp_servers", None) or {}
            hook = options.hooks["PreToolUse"][0].hooks[0]
            cli = "mcp__docs__read_doc"
            # 本物の CLI と同じ順: 読みの message の事象を書いてから、フック → API の中の関数
            yield StreamEvent(start)
            for ev in ({"type": "content_block_start", "index": 0,
                        "content_block": {"type": "tool_use", "id": "toolu_doc", "name": cli, "input": {}}},
                       {"type": "content_block_delta", "index": 0, "delta": {
                           "type": "input_json_delta", "partial_json": json.dumps(self.doc_input, ensure_ascii=False)}},
                       {"type": "content_block_stop", "index": 0},
                       {"type": "message_delta", "delta": {"stop_reason": "tool_use"}, "usage": delta_usage},
                       {"type": "message_stop"}):
                yield StreamEvent(ev)
            self.hook_results.append(await hook({"tool_name": cli, "tool_input": self.doc_input}, "toolu_doc", None))
            if "docs" in servers and self.hook_results[-1]["hookSpecificOutput"]["permissionDecision"] == "allow":
                self.doc_results.append(await servers["docs"]["tools"][0].handler(self.doc_input))
        yield StreamEvent(start)
        i = 0
        if self.script == "thinking":
            for ev in ({"type": "content_block_start", "index": 0,
                        "content_block": {"type": "thinking", "thinking": "", "signature": ""}},
                       {"type": "content_block_delta", "index": 0,
                        "delta": {"type": "thinking_delta", "thinking": "架空の考える過程"}},
                       {"type": "content_block_delta", "index": 0,
                        "delta": {"type": "signature_delta", "signature": SIG}},
                       {"type": "content_block_stop", "index": 0}):
                yield StreamEvent(ev)
            i = 1
        for ev in _text_events(i, self.text_parts):
            yield StreamEvent(ev)
        stop = "end_turn"
        if self.script in ("tool", "tool_named", "bad_json"):
            servers = getattr(options, "mcp_servers", None) or {}
            registered = [t.name for t in (servers.get("chat") or {"tools": []})["tools"]]
            name = registered[0] if self.script != "tool_named" and registered else self.tool_name
            cli = f"mcp__chat__{name}"
            hook = options.hooks["PreToolUse"][0].hooks[0]
            self.hook_results.append(await hook({"tool_name": cli, "tool_input": self.tool_input}, "toolu_1", None))
            import json

            raw = "{not json" if self.script == "bad_json" else json.dumps(self.tool_input, ensure_ascii=False)
            for ev in ({"type": "content_block_start", "index": i + 1,
                        "content_block": {"type": "tool_use", "id": "toolu_fake_1", "name": cli, "input": {}}},
                       {"type": "content_block_delta", "index": i + 1,
                        "delta": {"type": "input_json_delta", "partial_json": raw}},
                       {"type": "content_block_stop", "index": i + 1}):
                yield StreamEvent(ev)
            stop = "tool_use"
        yield StreamEvent({"type": "message_delta", "delta": {"stop_reason": stop}, "usage": delta_usage})
        if self.script != "no_final":
            yield StreamEvent({"type": "message_stop"})
        yield ResultMessage(usage=self.result_usage, cost=self.result_cost)


def install(monkeypatch) -> FakeChatSdk:
    fake = FakeChatSdk()
    monkeypatch.setitem(sys.modules, "claude_agent_sdk", fake)
    version = types.ModuleType("claude_agent_sdk._cli_version")
    version.__cli_version__ = "0.0.0-fake"
    monkeypatch.setitem(sys.modules, "claude_agent_sdk._cli_version", version)
    env = os.environ.copy()
    scrub_process_env(env)
    monkeypatch.setattr(os, "environ", env)
    return fake
