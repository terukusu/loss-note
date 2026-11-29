"""会話（AI チャット）の送り口（Issue #302・ADR-0029）。Claude Agent SDK（同梱の CLI）を **送信路としてだけ** 使う。

明細の読み取りの送り口（``agent_reader``）と同じ守りを通す（二重に持たない）:

- 子の環境は ``agent_reader.child_env``（選んだ方式の変数だけ。ほかの資格情報・送り先の系統の名前は子に名前ごと無い）+
  ``isolated_env``（HOME・TMPDIR・XDG を要求ごとの一時ディレクトリの中に）。親の環境に系統の名前が残っていれば送らない
  （``credential_names_in``。fail closed。外すのはプロセスの入口の 1 回 = ``scrub_process_env``）
- 再試行しない（``CLAUDE_CODE_MAX_RETRIES=0``）・会話を保存しない指定（``SESSION_ARGS`` =
  ``--no-session-persistence``）・組み込みのツールなし・設定ファイルを読まない・利用者の文の ``@パス`` を CLI に
  読ませない（``verbatim_prompts``）・
  CLI の標準エラーは捨てる・要求ごとの一時ディレクトリはどの終わり方でも消す
- 締め切り・取り消しは anyio の cancel scope（SDK の後始末 = 子の stdin を閉じ → SIGTERM → SIGKILL を飛ばさない）

会話の形（option-simulator（MIT・同じオーナー）の ``api/src/simulator_api/ai/agent_sdk.py`` から移した。
``Assembler``・``split_last``・``history_entries``・``OneShotStore``・``code_for``・cancel scope の見張り）:

- 1 要求 = CLI 1 つ。API は会話を持たない（画面が毎回全部送る）。履歴は要求ごとのメモリの ``OneShotStore``（SDK の
  ``session_store``）+ ``resume=<新しい uuid>`` で渡す。最後の発言が本人の文なら stream-json の prompt、道具の結果
  （tool_result）なら全部を履歴に入れ prompt なし + ``CLAUDE_CODE_RESUME_INTERRUPTED_TURN=1``（CLI はその user の末尾に
  ``RESUME_PROMPT`` の文を 1 つ足す）。SDK は履歴を ``claude-resume-*`` の一時ディレクトリ（プロセスの一時ディレクトリの
  下）に書き、終わったら（例外・取り消しを含むすべての出口で）消す。``--no-session-persistence`` と同時に効くことを
  本物の CLI 2.1.316 と偽の上流で確かめた（#302 の spike。api/tests/test_chat_cli.py で守る）。transcript の形・
  ``CLAUDE_CODE_RESUME_*`` は文書化されていない CLI の内部に依存するので、SDK の版を固定して結合のテストで守る
- 事象は ``include_partial_messages`` の StreamEvent（生の API の SSE 事象）から組み立てる（``Assembler``）。
  考える過程（thinking）は CLI の既定（同梱の CLI 2.1.316 は ``--thinking disabled`` を渡しても Sonnet 5.5 に
  adaptive を送る = #302 で確かめた）。考える過程の block（署名つき）と redacted_thinking は final の content に
  そのまま入れ、画面は次の要求の履歴にそのまま返す（前の発言の考える過程の block を変えると上流が断るため。
  option-simulator の観測）。途中の事象には中身を出さず ``thinking`` の印（進み具合）だけ返す。final（API の done）の
  content には履歴に戻すために中身ごと入る（画面は表示しない）
- 道具（``ChatTool``）は画面で実行する: SDK MCP のツールとして CLI に見せ、モデルが呼んだら PreToolUse のフックが
  deny + ``continue_=False`` を返し、CLI は実行せずに turn を終える（関数は呼ばれない前提。呼ばれたら数えてエラーを
  返す）。tool_use は事象と final に出し、画面が結果を付けて次の要求を送る

``ChatSender.stream`` は事象の dict を返す: ``meta``（spawn_ms = 子の起動から最初の StreamEvent まで。1 回）/
``thinking``（考える過程の block が始まった印。中身なし）/ ``text`` /
``tool_use`` / ``final``（content・usage・stop_reason・sdk_cost_usd・turns）/ ``error``（code・error_type・status。値・
文言は持たない）。``final`` か ``error`` の後も、子が終わって一時ディレクトリを消すまで読み捨ててから終わる。
"""

import asyncio
import json
import os
import queue
import shutil
import tempfile
import threading
import time
import uuid
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from . import agent_reader as ar
from . import chat_docs
from .values import Usage

SERVER = "chat"  # SDK MCP の server 名（CLI から見たツールの名前は mcp__chat__<名>）
CLI_PREFIX = f"mcp__{SERVER}__"
# 最後の user が tool_result の要求で、CLI がその user の末尾に足す文（空にはできない。option-simulator の ADR-0005）
RESUME_PROMPT = "Continue from the tool results."
RESUME_TURN_ENV = "CLAUDE_CODE_RESUME_INTERRUPTED_TURN"
RESUME_PROMPT_ENV = "CLAUDE_CODE_RESUME_PROMPT"
DENY_REASON = "The app runs this tool and returns tool_result in the next request."
DOC_ALLOW_REASON = "read_doc runs in the API."
DOC_LIMIT_REASON = "read_doc limit reached."
# 文書を読もうとしたまま turn の上限・読みの上限で終わった final の stop_reason（API の done にそのまま出る）
DOCS_STOP = "docs_limit"
# 文書を読もうとしたまま終わり、見える文が無いときの決まった答え（空の答えで終わらせない。#306 の 2 回目の評価の g10）
DOCS_FALLBACK_TEXT = ("使い方の文書を読めなかったため、答えられませんでした。聞きたいことを 1 つに絞って、"
                      "もう一度送ってください。")
CANCEL_POLL_SECONDS = 0.05
# read_doc のフックが、その呼び出しの載った message を事象から探して待つ間隔と回数（合わせて 3 秒まで）
LOCATE_POLL_SECONDS = 0.01
LOCATE_POLLS = 300
# 終わりの事象の後、子の後始末（stdin を閉じ → 待って SIGTERM → SIGKILL）と一時ディレクトリの削除を待つ上限の既定（秒。
# 読み捨てと join の合計。API は app_settings.APP_CHAT_CLOSE_SECONDS を渡す）
CLOSE_GRACE_SECONDS = 10.0
USAGE_KEYS = ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens")
_DONE = object()


@dataclass(frozen=True)
class ChatTool:
    """画面で実行する道具。check はモデルの入力 → 検査済みの dict（外れたら ValueError。値を持たない）。
    result は画面が返した結果（tool_result の content と is_error）の検査（外れたら ValueError。無ければ形を見ない。
    #305）"""

    name: str
    description: str
    input_schema: dict[str, Any]
    check: Callable[[Any], dict]
    result: Callable[[str, bool], Any] | None = None

    def definition(self) -> dict:
        return {"name": self.name, "description": self.description, "input_schema": self.input_schema}


def tools_bytes(tools: Sequence[ChatTool]) -> int:
    """道具の定義（名前・説明・入力の形）の UTF-8 のバイト数（予約額の入力の上界に足す）"""
    return sum(len(json.dumps(t.definition(), ensure_ascii=False).encode("utf-8")) for t in tools)


def to_cli_name(name: str) -> str:
    return CLI_PREFIX + name


def from_cli_name(name) -> str:
    """CLI の名前 → 登録の名前（接頭辞が無ければそのまま。呼ぶ側が登録に無い名前を断る）"""
    return name[len(CLI_PREFIX):] if isinstance(name, str) and name.startswith(CLI_PREFIX) else str(name)


def is_tool_result_turn(message: Mapping) -> bool:
    return message.get("role") == "user" and any(
        isinstance(b, Mapping) and b.get("type") == "tool_result" for b in message.get("content") or [])


def split_last(messages: Sequence[Mapping]) -> tuple[list[dict], list[dict] | None]:
    """会話（最後は user）→ (履歴に入れる発言, prompt の content)。最後の user が道具の結果なら全部を履歴に入れ、
    prompt は None（CLI に turn を続けさせる）"""
    if not messages or messages[-1].get("role") != "user":
        raise ValueError("last message must be user")
    if is_tool_result_turn(messages[-1]):
        return [dict(m) for m in messages], None
    return [dict(m) for m in messages[:-1]], [dict(b) for b in messages[-1]["content"]]


def _cli_blocks(content) -> list[dict]:
    out = []
    for b in content:
        b = dict(b)
        if b.get("type") == "tool_use":
            b["name"] = to_cli_name(b["name"])
        out.append(b)
    return out


def history_entries(messages: Sequence[Mapping], session_id: str, cwd: str, model: str, cli_version: str,
                    now: datetime | None = None) -> list[dict]:
    """履歴 → CLI の transcript の項目（1 発言 = 1 項目。parentUuid で鎖にする。CLI 2.1.316 が受け付けた最小の形）。
    tool_use の name は CLI の名前に付け直す"""
    stamp = (now or datetime.now(UTC)).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    base = {"isSidechain": False, "userType": "external", "entrypoint": "sdk-py", "cwd": cwd, "sessionId": session_id,
            "version": cli_version, "timestamp": stamp}
    out, parent = [], None
    for i, m in enumerate(messages):
        u = str(uuid.uuid4())
        if m["role"] == "user":
            entry = {**base, "parentUuid": parent, "type": "user", "uuid": u,
                     "message": {"role": "user", "content": _cli_blocks(m["content"])}}
        else:
            entry = {**base, "parentUuid": parent, "type": "assistant", "uuid": u,
                     "message": {"id": f"msg_hist_{i}", "type": "message", "role": "assistant", "model": model,
                                 "content": _cli_blocks(m["content"]), "stop_reason": None, "stop_sequence": None,
                                 "usage": {"input_tokens": 0, "output_tokens": 0}}}
        out.append(entry)
        parent = u
    return out


class OneShotStore:
    """要求ごとの SessionStore（メモリだけ）。load は 1 つの session の項目を返す。append（CLI の transcript の鏡。
    ``--no-session-persistence`` では来ない）は数えて捨てる"""

    def __init__(self, session_id: str, entries: list[dict]):
        self.session_id = session_id
        self._entries = entries
        self.appended = 0

    async def append(self, key, entries) -> None:
        self.appended += len(entries or [])

    async def load(self, key):
        if key.get("session_id") != self.session_id or key.get("subpath"):
            return None
        return list(self._entries)


def code_for(status: int | None, assistant_error: str | None) -> str:
    """上流の状態（ResultMessage.api_error_status）・AssistantMessage.error → 失敗の符号"""
    if status in (401, 403) or assistant_error in ("authentication_failed", "billing_error"):
        return "upstream_auth"
    if status == 429 or assistant_error == "rate_limit":
        return "upstream_rate_limited"
    if status == 529:
        return "upstream_overloaded"
    if (isinstance(status, int) and 400 <= status < 500) or assistant_error == "invalid_request":
        return "upstream_bad_request"
    return "upstream_unavailable"


def error_event(code: str, error_type: str | None = None, status: int | None = None) -> dict:
    return {"type": "error", "code": code, "error_type": error_type, "status": status}


def _add_usage(total: dict, part) -> None:
    if not isinstance(part, Mapping):
        return
    for k in USAGE_KEYS:
        v = part.get(k)
        if isinstance(v, int) and not isinstance(v, bool) and v >= 0:
            total[k] = total.get(k, 0) + v


class BadToolJson(Exception):
    """モデルの道具の入力が JSON として読めない"""


class Assembler:
    """StreamEvent.event（生の API の SSE 事象）→ 事象（text / tool_use）と final の content。

    1 要求で上流の message は複数ありうる（API の中で実行する文書の道具 read_doc の turn の後に答えの turn。#304）。
    message ごとに block を作り直し、final の content と stop_reason は最後の message のもの。usage は全 message の
    合計。考える過程の block は content にそのまま入れ（署名ごと）、事象には中身の無い ``thinking`` の印だけ出す。
    read_doc の tool_use は事象（tool_use）にも content にも出さず、始まりに中身の無い ``doc`` の印だけ出す（画面・
    履歴に出さない）。知らない block は事象にも content にも出さない"""

    def __init__(self):
        self.blocks: dict[int, dict] = {}
        self.order: list[int] = []
        self.partial: dict[int, list[str]] = {}
        self.hidden: set[int] = set()  # 事象・content に出さない tool_use（read_doc）
        self.tool_message: dict[str, int] = {}  # tool_use の id → その tool_use が載った上流の message の番号（1 から）
        self.stop_reason: str | None = None
        self.usage: dict = {}
        self.current_usage: dict = {}
        self.messages = 0
        self.stopped = False

    def _close_message(self) -> None:
        if self.current_usage:
            _add_usage(self.usage, self.current_usage)
        self.current_usage = {}

    def feed(self, ev: Mapping) -> list[dict]:
        t = ev.get("type")
        out: list[dict] = []
        if t == "message_start":
            self._close_message()  # message_stop が来ないまま次が始まっても usage は落とさない
            self.messages += 1
            self.blocks, self.order, self.partial, self.hidden = {}, [], {}, set()
            self.stop_reason = None
            self.stopped = False
            self.current_usage = dict((ev.get("message") or {}).get("usage") or {})
        elif t == "content_block_start":
            i = ev.get("index")
            cb = ev.get("content_block") or {}
            if cb.get("type") == "text":
                self.blocks[i] = {"type": "text", "text": cb.get("text") or ""}
                self.order.append(i)
            elif cb.get("type") == "thinking":
                self.blocks[i] = {"type": "thinking", "thinking": cb.get("thinking") or "",
                                  "signature": cb.get("signature") or ""}
                self.order.append(i)
                out.append({"type": "thinking"})
            elif cb.get("type") == "redacted_thinking":
                self.blocks[i] = {"type": "redacted_thinking", "data": cb.get("data") or ""}
                self.order.append(i)
                out.append({"type": "thinking"})
            elif cb.get("type") == "tool_use":
                if isinstance(cb.get("id"), str):
                    self.tool_message[cb["id"]] = self.messages
                if cb.get("name") == chat_docs.CLI_TOOL_NAME:
                    self.hidden.add(i)
                    out.append({"type": "doc"})
                self.blocks[i] = {"type": "tool_use", "id": cb.get("id"), "name": from_cli_name(cb.get("name")),
                                  "input": {}}
                self.partial[i] = []
                self.order.append(i)
        elif t == "content_block_delta":
            i = ev.get("index")
            d = ev.get("delta") or {}
            b = self.blocks.get(i)
            if b is None:
                return out
            if d.get("type") == "text_delta" and b["type"] == "text":
                piece = d.get("text") or ""
                b["text"] += piece
                if piece:
                    out.append({"type": "text", "text": piece})
            elif d.get("type") == "thinking_delta" and b["type"] == "thinking":
                b["thinking"] += d.get("thinking") or ""
            elif d.get("type") == "signature_delta" and b["type"] == "thinking":
                b["signature"] += d.get("signature") or ""
            elif d.get("type") == "input_json_delta" and i in self.partial:
                self.partial[i].append(d.get("partial_json") or "")
        elif t == "content_block_stop":
            i = ev.get("index")
            b = self.blocks.get(i)
            if b is not None and b["type"] == "tool_use":
                raw = "".join(self.partial.pop(i, []))
                try:
                    b["input"] = json.loads(raw) if raw else {}
                except ValueError:
                    if i in self.hidden:
                        return out  # read_doc の入力の誤りは CLI が道具の誤りとして AI に返す（画面には出さない）
                    raise BadToolJson() from None
                if i not in self.hidden:
                    out.append({"type": "tool_use", "id": b["id"], "name": b["name"], "input": b["input"]})
        elif t == "message_delta":
            self.stop_reason = (ev.get("delta") or {}).get("stop_reason") or self.stop_reason
            self.current_usage.update(ev.get("usage") or {})
        elif t == "message_stop":
            self.stopped = True
            self._close_message()
        return out

    def total_usage(self) -> Usage | None:
        if not self.usage:
            return None
        return Usage(**{k: self.usage.get(k, 0) for k in USAGE_KEYS})

    def final_content(self) -> list[dict] | None:
        """最後の message の block（空の文は落とす）。最後の message が終わっていなければ None"""
        if not self.stopped:
            return None
        out = []
        for i in self.order:
            b = self.blocks[i]
            if i in self.hidden or (b["type"] == "text" and not b["text"]):
                continue
            out.append(dict(b))
        return out


def _usage_of(d) -> Usage | None:
    if not isinstance(d, Mapping):
        return None
    total: dict = {}
    _add_usage(total, d)
    return Usage(**{k: total.get(k, 0) for k in USAGE_KEYS}) if total else None


def option_kwargs(*, model: str, effort: str, system: str, credential: str, values: Mapping[str, str], base: str,
                  max_output_tokens: int, max_turns: int, resume_turn: bool,
                  extra_env: Mapping[str, str] | None = None) -> dict:
    """ClaudeAgentOptions の引数のうち SDK の型を要らないもの（テストで中身を確かめる）。子の環境は明細の送り口と同じ
    ``child_env`` + ``isolated_env``。続きの要求（resume_turn）だけ CLI に turn を続けさせる 2 つの変数を足す。
    extra_env はテストだけ（偽の上流の ANTHROPIC_BASE_URL。本番の入口は渡さない）"""
    env = {**ar.child_env(credential, dict(values), base, max_output_tokens=max_output_tokens),
           **ar.isolated_env(base)}
    if resume_turn:
        env[RESUME_TURN_ENV] = "1"
        env[RESUME_PROMPT_ENV] = RESUME_PROMPT
    if extra_env:
        env.update(extra_env)
    return {
        "tools": [],
        "setting_sources": [],
        "strict_mcp_config": True,
        "system_prompt": system,
        "model": model,
        "effort": effort,
        "max_turns": max_turns,
        "verbatim_prompts": True,
        "include_partial_messages": True,
        "cwd": f"{base}/cwd",
        "env": env,
        "stderr": lambda line: None,  # CLI の標準エラーは本文を含みうるので捨てる
        "max_buffer_size": ar.MAX_BUFFER_BYTES,
        "extra_args": dict(ar.SESSION_ARGS),
    }


def make_hook(seen: list, reader: chat_docs.Reader | None = None, locate=None, current=None):
    """PreToolUse: 文書の read_doc（``mcp__docs__read_doc`` ちょうど。reader があるときだけ）は、1 要求の **最初の上流の
    message** の呼び出しで、``DOC_MAX_READS`` 回目までだけ allow（API の中の関数が節を返す。入力の検査は関数の側）。
    それ以外（2 つ目以降の message の呼び出し・回数の超え・message が分からない）は deny + continue_=False（要求を
    終える）。同梱の CLI は最大出力に届いた続きの要求を turn ごとに 3 回まで足すので、最初の message でだけ読ませると
    上流の呼び出しは 読み 1 + 答え 1 + 続き 3 = 5 回（予約額の turn）に収まる（#304 のレビュー S1。続きの要求の後に
    読むと 1 + 3 + 1 + 3 = 8 回になりうる）。locate は tool_use の id → 上流の message の番号（1 から）を返す awaitable
    （送り口の Assembler が事象から数える）。それ以外のツールは deny + continue_=False（画面が実行する。組み込みの
    ツールは無い）。呼ばれた名前だけ seen に残す（入力は持たない）。current は今までに始まった上流の message の数を返す
    関数で、locate が message を見つけられなかった（事象の読みが追いつかない）ときに、まだ 1 つ目の message しか
    始まっていなければ最初の message とみなす（#306 の 2 回目の評価の g10 = 読み 0 回で終わった）"""

    async def pre_tool_use(input_data, tool_use_id, context):
        name = str(input_data.get("tool_name"))
        seen.append(name)
        if name == chat_docs.CLI_TOOL_NAME and reader is not None:
            tid = tool_use_id or input_data.get("tool_use_id")
            where = None if locate is None else await locate(tid)
            first = True if locate is None else where == 1 or (where is None and current is not None
                                                                and current() == 1)
            if first and reader.permit():
                return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "allow",
                                               "permissionDecisionReason": DOC_ALLOW_REASON}}
            return {"continue_": False,
                    "hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                           "permissionDecisionReason": DOC_LIMIT_REASON}}
        return {
            "continue_": False,
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": DENY_REASON,
            },
        }

    return pre_tool_use


class ChatSender:
    """会話を 1 要求ずつ送る。secret は値 1 つ（api_key・oauth_token）か方式の変数の dict（federation）。
    identity_token は federation の ID トークン（この 1 要求の間だけ一時ディレクトリのファイルに置く）。
    query_fn はテスト用（claude_agent_sdk.query と同じ形。渡したときは options に option_kwargs の dict に
    ``hook``・``chat_tools``（道具の定義）・``session_store``・``resume`` を足したものを渡し、SDK を import しない）。
    extra_env はテスト用（偽の上流）。tool_calls は SDK のツールの関数が呼ばれた回数（0 のはず）。
    docs は AI が読める文書の索引（``chat_docs.load``。#304）。あれば文書の道具 read_doc を in-process の SDK MCP の
    ツール（server ``docs``）として CLI に見せ、要求ごとの ``chat_docs.Reader`` が節を返す（フックが回数を守る）。
    read_doc の往復は事象・final の content に出さない（``Assembler``）。終わりの前に ``meta`` で読んだ回数と
    バイト数を返す"""

    def __init__(
        self,
        credential: str,
        secret,
        *,
        model: str,
        effort: str,
        system: str,
        tools: Sequence[ChatTool] = (),
        docs: chat_docs.Docs | None = None,
        max_output_tokens: int,
        max_turns: int = 1,
        identity_token: str | None = None,
        tmp_parent: str | None = None,
        query_fn: Callable | None = None,
        extra_env: Mapping[str, str] | None = None,
        cli_version: str | None = None,
        monotonic: Callable[[], float] = time.monotonic,
    ):
        self._credential = credential
        self._secret = secret
        self._identity_token = identity_token
        self.model = model
        self.effort = effort
        self.system = system
        self.tools = tuple(tools)
        self.docs = docs
        self.max_output_tokens = max_output_tokens
        self.max_turns = max_turns
        self._tmp_parent = tmp_parent
        self._query_fn = query_fn
        self._extra_env = dict(extra_env or {})
        self._cli_version = cli_version
        self._monotonic = monotonic
        self._lock = threading.Lock()
        self.tool_calls = 0
        self.hooked: list[str] = []
        self.thread: threading.Thread | None = None

    def __repr__(self) -> str:  # 資格情報の値を repr に出さない
        return f"ChatSender(model={self.model!r}, credential={self._credential!r})"

    # ---- 送る ----
    def stream(self, messages: Sequence[Mapping], deadline: float | None = None,
               close_seconds: float = CLOSE_GRACE_SECONDS) -> Iterator[dict]:
        """messages は検査済みの会話（最後は user）。deadline は締め切りの時刻（monotonic の値。None = 無し）。
        締め切りを過ぎたら error timeout を返し、子を止めて後始末を待ってから終わる。終わりの事象（final・error・
        timeout）の後に後始末を待つのは、読み捨てと join を合わせて close_seconds まで（終わりの時刻を 1 つにする）"""
        started = self._monotonic()
        q: queue.Queue = queue.Queue()
        stop = threading.Event()
        thread = threading.Thread(target=self._thread, args=(list(messages), stop, q, started), name="chat-sdk",
                                  daemon=True)
        self.thread = thread
        thread.start()
        finished = False
        end: float | None = None
        try:
            while True:
                timeout = None if deadline is None else max(0.0, deadline - self._monotonic())
                try:
                    item = q.get(timeout=timeout)
                except queue.Empty:
                    stop.set()
                    yield error_event("timeout")
                    break
                if item is _DONE:
                    finished = True
                    return
                yield item
                if item["type"] in ("final", "error"):
                    break
            # 終わりの事象の後: 子が終わって一時ディレクトリを消すまで読み捨てる（終わりの時刻まで）
            end = time.monotonic() + close_seconds
            while not finished:
                try:
                    if q.get(timeout=max(0.0, end - time.monotonic())) is _DONE:
                        finished = True
                except queue.Empty:
                    break
        finally:
            stop.set()  # 受け手が止めた（締め切り・切断）: 子を止めて一時ディレクトリを消す
            if not finished:
                limit = close_seconds if end is None else max(0.0, end - time.monotonic())
                thread.join(limit)

    def _thread(self, messages, stop, q, started) -> None:
        if self._tmp_parent is not None:
            os.makedirs(self._tmp_parent, mode=0o700, exist_ok=True)
        base = tempfile.mkdtemp(prefix="chat-", dir=self._tmp_parent)
        try:
            for sub in ar.ISOLATED_SUBDIRS:
                os.mkdir(f"{base}/{sub}", 0o700)
            values = ar.method_values(self._credential, self._secret, base, self._identity_token)
            if values is None:
                q.put(error_event("identity_token"))
                return
            asyncio.run(self._run(messages, values, base, stop, q, started))
        except BaseException as e:  # noqa: BLE001 - 型の名前だけを渡す
            q.put(error_event("upstream_unavailable", type(e).__name__))
        finally:
            shutil.rmtree(base, ignore_errors=True)
            q.put(_DONE)

    def _resolve(self, kwargs: dict, hook, store, session_id, reader: chat_docs.Reader | None = None):
        """送る関数と options。query_fn（テスト用）があれば dict のまま（SDK を import しない。文書があれば
        ``doc_reader`` に要求ごとの Reader を渡す）。無ければ SDK を import し、親の環境に資格情報の系統の名前が
        残っていれば送らない"""
        if self._query_fn is not None:
            opts = {**kwargs, "hook": hook, "chat_tools": [t.definition() for t in self.tools]}
            if reader is not None:
                opts.update(doc_tool=dict(chat_docs.TOOL_DEFINITION), doc_reader=reader)
            if store is not None:
                opts.update(session_store=store, resume=session_id)
            return self._query_fn, opts
        try:
            from claude_agent_sdk import ClaudeAgentOptions, HookMatcher, create_sdk_mcp_server
            from claude_agent_sdk import query as sdk_query
            from claude_agent_sdk import tool as sdk_tool
        except ImportError:
            raise ar.SdkMissing("claude_agent_sdk") from None
        if ar.credential_names_in():
            raise ar.CredentialEnvPresent("credential_env")

        def make(t: ChatTool):
            async def handler(args):  # 呼ばれない前提（フックが止める）。呼ばれたら実行せずにエラーを返す
                with self._lock:
                    self.tool_calls += 1
                return {"content": [{"type": "text", "text": "not available"}], "is_error": True}

            return sdk_tool(t.name, t.description, t.input_schema)(handler)

        servers: dict = {}
        if self.tools:
            servers[SERVER] = create_sdk_mcp_server(name=SERVER, version="1.0.0", tools=[make(t) for t in self.tools])
        if reader is not None:
            d = chat_docs.TOOL_DEFINITION

            async def read_doc(args):  # API の中で実行する（入力の検査と上限は reader）。返すのは文字だけ
                text, is_error = reader(args)
                out = {"content": [{"type": "text", "text": text}]}
                if is_error:
                    out["is_error"] = True
                return out

            servers[chat_docs.SERVER] = create_sdk_mcp_server(
                name=chat_docs.SERVER, version="1.0.0",
                tools=[sdk_tool(d["name"], d["description"], d["input_schema"])(read_doc)])
        extra: dict = {"mcp_servers": servers} if servers else {}
        if store is not None:
            extra.update(session_store=store, resume=session_id)
        opts = ClaudeAgentOptions(**kwargs, hooks={"PreToolUse": [HookMatcher(matcher=None, hooks=[hook])]}, **extra)
        return sdk_query, opts

    def _version(self) -> str:
        if self._cli_version is not None:
            return self._cli_version
        try:
            from claude_agent_sdk._cli_version import __cli_version__

            return str(__cli_version__)
        except ImportError:
            return "0.0.0"

    async def _run(self, messages, values, base, stop, q, started) -> None:
        """取り消しは anyio の cancel scope で（watch が stop を見て scope ごと取り消す = SDK の後始末が走る）"""
        import anyio

        with anyio.CancelScope() as scope:
            async with anyio.create_task_group() as tg:
                async def watch() -> None:
                    while not stop.is_set():
                        await anyio.sleep(CANCEL_POLL_SECONDS)
                    scope.cancel()

                tg.start_soon(watch)
                await self._consume(messages, values, base, q, started)
                tg.cancel_scope.cancel()

    async def _consume(self, messages, values, base, q, started) -> None:
        history, prompt = split_last(messages)
        store = session_id = None
        if history:
            session_id = str(uuid.uuid4())
            store = OneShotStore(session_id, history_entries(history, session_id, f"{base}/cwd", self.model,
                                                             self._version()))
        kwargs = option_kwargs(model=self.model, effort=self.effort, system=self.system, credential=self._credential,
                               values=values, base=base, max_output_tokens=self.max_output_tokens,
                               max_turns=self.max_turns, resume_turn=prompt is None, extra_env=self._extra_env)
        reader = chat_docs.Reader(self.docs) if self.docs is not None else None
        asm = Assembler()

        async def locate(tid) -> int | None:
            """tool_use の id が載った上流の message の番号。フックは CLI がその message の事象を書いた後に呼ばれるが、
            事象を読む側（下の async for）がまだ追いついていないことがあるので、
            少し待つ（見つからなければ None = 断る）"""
            for _ in range(LOCATE_POLLS):
                if tid in asm.tool_message:
                    return asm.tool_message[tid]
                await asyncio.sleep(LOCATE_POLL_SECONDS)
            return None

        hook = make_hook(self.hooked, reader, locate, lambda: asm.messages)
        reported = False

        def report(item: dict) -> None:
            nonlocal reported
            if not reported:
                reported = True
                if reader is not None:  # 読んだ回数とバイト数だけ（ログ用。節の ID・本文は出さない）
                    q.put({"type": "meta", "doc_reads": reader.reads, "doc_calls": reader.calls,
                           "doc_bytes": reader.used_bytes})
                q.put(item)
            input_done.set()

        # 入力の stream は結果か報告まで開けておく（prompt が無い続きの要求で空のまま終えると、SDK が stdin をすぐ閉じ、
        # CLI の制御要求 = SDK MCP・フックに答えられず、上流への要求から道具が落ちる。option-simulator の #209）
        input_done = asyncio.Event()

        async def prompt_stream():
            if prompt is not None:
                yield {"type": "user", "message": {"role": "user", "content": prompt}, "parent_tool_use_id": None,
                       "session_id": "default"}
            await input_done.wait()

        try:
            query_fn, opts = self._resolve(kwargs, hook, store, session_id, reader)
        except ar.SdkMissing:
            report(error_event("sdk_missing"))
            return
        except ar.CredentialEnvPresent:
            report(error_event("credential_env"))
            return

        assistant_error = None
        spawned = False
        # 途中で抜けない: 公開の query() は内側の generator を aclose しないので、抜けると子の後始末が走らない。報告の
        # 後は CLI が終わるまで読み捨てる（取り消しは watch の cancel scope）
        try:
            async for m in query_fn(prompt=prompt_stream(), options=opts):
                if reported:
                    continue
                kind = type(m).__name__
                if kind == "StreamEvent":
                    if getattr(m, "parent_tool_use_id", None) is not None:
                        continue
                    if not spawned:
                        spawned = True
                        q.put({"type": "meta", "spawn_ms": round((self._monotonic() - started) * 1000)})
                    try:
                        for ev in asm.feed(getattr(m, "event", None) or {}):
                            q.put(ev)
                    except BadToolJson:
                        report(error_event("bad_tool_input", "bad_tool_json"))
                elif kind == "AssistantMessage":
                    assistant_error = getattr(m, "error", None) or assistant_error
                elif kind == "ResultMessage":
                    content = asm.final_content()
                    usage = asm.total_usage() or _usage_of(getattr(m, "usage", None))
                    cost = getattr(m, "total_cost_usd", None)
                    cost = float(cost) if isinstance(cost, int | float) and not isinstance(cost, bool) else None
                    status = getattr(m, "api_error_status", None)
                    status = status if isinstance(status, int) and not isinstance(status, bool) else None
                    if content is not None and asm.stop_reason == "max_tokens":
                        # 最大出力に届いて止まった（CLI の続きの要求も使い切った。CLI は is_error を立てる）。途中までの
                        # 答えは事象で届いている
                        report({**error_event("max_tokens", f"result:{getattr(m, 'subtype', '')}"), "usage": usage,
                                "sdk_cost_usd": cost})
                    elif getattr(m, "is_error", False) and not (content is not None and asm.stop_reason == "tool_use"):
                        ev = error_event(code_for(status, assistant_error), f"result:{getattr(m, 'subtype', '')}",
                                         status)
                        report({**ev, "usage": usage, "sdk_cost_usd": cost})
                    elif content is None:
                        report({**error_event("upstream_incomplete"), "usage": usage, "sdk_cost_usd": cost})
                    else:
                        stop = asm.stop_reason
                        if stop == "tool_use" and asm.hidden and not any(b["type"] == "tool_use" for b in content):
                            # 文書を読もうとしたまま turn の上限で終わった（画面で実行する道具は無い）。画面が道具を
                            # 待たないように、道具の終わり方と分ける（見える文が無ければ画面は「答えられませんでした」）
                            stop = DOCS_STOP
                            if not any(b["type"] == "text" and b["text"].strip() for b in content):
                                # 見える文が無い: 決まった答え（答えられないと言う）を足す（空の答えで終わらせない）
                                content = [*content, {"type": "text", "text": DOCS_FALLBACK_TEXT}]
                                q.put({"type": "text", "text": DOCS_FALLBACK_TEXT})
                        report({"type": "final", "content": content, "usage": usage, "stop_reason": stop,
                                "sdk_cost_usd": cost, "turns": asm.messages})
        except Exception as e:  # noqa: BLE001 - 型と状態だけ（例外の文言は CLI の標準エラーを含みうる）
            status = getattr(e, "api_error_status", None)
            status = status if isinstance(status, int) else None
            report(error_event(code_for(status, assistant_error), type(e).__name__, status))
        finally:
            if not reported:
                report({**error_event("upstream_incomplete"), "usage": asm.total_usage()})
            input_done.set()
