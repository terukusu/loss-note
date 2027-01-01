"""会話（AI チャット）の本文の検査と、上流へ送る会話の組み立ての純関数（Issue #302・ADR-0029）。I/O・時刻を持たない。

本文 ``{"messages": [...], "context": {"screen": 画面の名前, "tradeId"?, "groupId"?, "today"?, "mode"?,
"precomputed"?}}``（``context`` は任意。ID は #303: 取引の 4 つの画面だけ ``tradeId``・両建てのまとまりの画面だけ
``groupId``。形は画面の経路の ID と同じ。#305: ``today`` = 端末の今日 YYYY-MM-DD・``mode`` = ``interview``（取引の
詳細で tradeId があるときだけ。8.1 の聞き取り）・``precomputed`` = 画面が送る前に計算した読むだけの道具の結果
``[{name, input, result}]`` 1 つまで。名前・入力・結果は道具の呼び出しと同じ検査 = 結果は許可リスト ``chat_tools``。
#306: ``draft`` = 記録する画面（``record``）・編集の画面（``tradeEdit``）だけの今の下書き ``chat_fill.check_draft``）:

- ``messages`` は 1〜``MAX_MESSAGES`` 件。本人（user）から始まり、AI（assistant）と交互で、最後は本人
- 本人の発言は、本人の文 1 つ（``{"type": "text", "text"}``。空白だけは不可・``MAX_USER_TEXT`` 字まで）か、直前の
  AI の発言の道具の呼び出し（tool_use）すべてに 1 つずつ答える道具の結果（``{"type": "tool_result", "tool_use_id",
  "content": 文字, "is_error"?: 真偽}``。``MAX_TOOL_RESULT_TEXT`` 字まで。結果の検査のある道具は許可リストの形・
  UTF-8 で 6 KiB まで = ``toolResult``。#305）。直前の AI が道具を呼んでいなければ本人の文
- AI の発言は 1〜``MAX_ASSISTANT_BLOCKS`` 個の block（文 ``{"type": "text", "text"}`` = ``MAX_ASSISTANT_TEXT`` 字まで、
  道具の呼び出し ``{"type": "tool_use", "id", "name", "input"}`` = 登録の道具の名前・入力は道具の検査を通るもの、
  考える過程 ``{"type": "thinking", "thinking", "signature"}`` / ``{"type": "redacted_thinking", "data"}`` = 送り口が
  done で返したまま。変えずに送る）
- 本人の文の後の続き（道具の結果の発言）は ``MAX_TOOL_ROUNDS`` 往復まで（続きは回数に数えないので、続きで回数の上限を
  外せないように絞る）
- 知らない鍵・知らない型は誤り。誤りは場所と種類だけ返す（値を返さない）

上流の会話（``upstream_messages``）は検査済みの値から決まった形で組み立て直す。最後の本人の **文** の発言の先頭に文脈の
block（``<context>`` で包んだ JSON。``<`` ``>`` は \\u003c・\\u003e に）を足す（新しい発言でも
道具の往復の続きでも同じ位置。
続きの要求でも先に計算した結果・聞き取りの印が上流に残る。画面は続きにも同じ文脈を送る。#305 のレビュー B2。組み立ては
共有の ``chat_prompt.with_context`` = 評価の道具と同じ）。
"""

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from statement_read import chat_docs, chat_fill, chat_tools
from statement_read.chat import ChatTool, tools_bytes
from statement_read.chat_prompt import SCREEN_NAMES, SYSTEM_PROMPT, context_block, with_context  # noqa: F401

# 会話の指示（system）はサーバーの定数で、画面からは受けない。指示と文脈の包みは共有のパッケージ
# statement_read.chat_prompt に置く（評価の道具と同じものを使う。#304）。文書が読める起動の指示（目次つき）は
# chat_prompt.system_prompt を chat.register が起動の 1 回組み立てる。SYSTEM_PROMPT（文書の無い土台）はここからも引ける

# 本文の上限（UTF-8 のバイト数）。文書の読み（#304）の分を含めた予約額が天井（0.75 USD。#362）の内側に収まる値（#302 の
# 48 KiB から下げた。#305 で読むだけの道具の分 28 → 24 KiB、#306 で入力の案の道具と指示の分 24 → 21 KiB、
# #369 で振り返り待ちの道具の説明・指示・文書の目次の分 21 → 20 KiB に下げ、
# #362 で天井を上げて 28 KiB に戻した。ADR-0029・ADR-0032 の追記。上限いっぱいの本文の
# 予約額は test_chat_request.py で固定）。画面の ui/src/lib/chat.ts の MAX_BODY_BYTES と同じ値
MAX_BODY_BYTES = 28 * 1024
MAX_MESSAGES = 40
MAX_USER_TEXT = 2_000
MAX_ASSISTANT_TEXT = 16_000
# 道具の結果の文字数の上限（大きさは道具ごとの結果の検査が UTF-8 で 6 KiB まで = chat_tools.MAX_RESULT_BYTES。#305）
MAX_TOOL_RESULT_TEXT = chat_tools.MAX_RESULT_BYTES
MAX_ASSISTANT_BLOCKS = 8
# 考える過程の block（送り口が返したまま戻す）の文字数の上限。個別には絞らず本文の上限で抑える（AI が返したままの
# 会話が次の要求で 400 にならないように。#302 のレビューの指摘 4）
MAX_THINKING_TEXT = MAX_BODY_BYTES
MAX_SIGNATURE = MAX_BODY_BYTES
MAX_TOOL_ROUNDS = 4
TOOL_USE_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
# 今いる画面の名前（画面の経路 ui/src/lib/routes.ts の Route の name。ログイン・開発の見本は除く）
SCREENS = frozenset(SCREEN_NAMES)
# 取引の ID を添える画面と、まとまりの ID を添える画面（#303。中身の読み方は #305）
TRADE_SCREENS = frozenset({"trade", "tradeEdit", "tradeFields", "tradeComment"})
GROUP_SCREENS = frozenset({"tradeGroup"})
# 取引・まとまりの ID の形（画面の経路 ui/src/lib/routes.ts の TRADE_ID と同じ）
SCREEN_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
# 文脈の今日の日付（端末の時間帯の暦日。#305）・聞き取りの印（取引の詳細だけ。#305・設計書 8.1）
TODAY = re.compile(r"\d{4}-\d{2}-\d{2}")
MODES = frozenset({"interview"})
MODE_SCREENS = frozenset({"trade"})
# 今の下書きを添える画面と、その形（#306。記録する画面 = record・編集の画面 = edit）
DRAFT_FORMS = {"record": "record", "tradeEdit": "edit"}

class Bad(Exception):
    """本文の誤り（場所と種類だけ。値を持たない）"""

    def __init__(self, field: str, kind: str):
        super().__init__(kind)
        self.field = field
        self.kind = kind

    def issue(self) -> dict[str, str]:
        return {"field": self.field, "kind": self.kind}


@dataclass(frozen=True)
class ChatRequest:
    """検査済みの会話。rounds = 最後の本人の文の後の続き（道具の結果の発言）の数（0 = 新しい発言）"""

    messages: tuple[dict, ...]
    screen: str | None
    rounds: int
    user_chars: int
    # 画面に添える ID（#303。tradeId / groupId のどちらか 1 つまで）
    ids: tuple[tuple[str, str], ...] = ()
    # 今日の日付・聞き取りの印・先に計算した道具の結果 {name, input, result}（#305）
    today: str | None = None
    mode: str | None = None
    precomputed: tuple[dict, ...] = ()
    # 記録する・編集の画面の今の下書き（chat_fill.check_draft の形。#306）
    draft: dict | None = None

    @property
    def continuation(self) -> bool:
        return self.rounds > 0


def _keys(value: Any, path: str, required: tuple[str, ...], optional: tuple[str, ...] = ()) -> dict:
    if not isinstance(value, dict):
        raise Bad(path, "type")
    for k in value:
        if k not in required and k not in optional:
            raise Bad(f"{path}.{k}" if path else str(k), "unknownKey")
    for k in required:
        if k not in value:
            raise Bad(f"{path}.{k}" if path else k, "missing")
    return value


def _text(value: Any, path: str, limit: int, *, allow_blank: bool = False) -> str:
    if not isinstance(value, str):
        raise Bad(path, "type")
    if not allow_blank and not value.strip():
        raise Bad(path, "empty")
    if len(value) > limit:
        raise Bad(path, "tooLong")
    return value


def _tool_result(tool: ChatTool | None, content: str, is_error: bool, path: str) -> None:
    """道具の結果の検査（道具に結果の検査があるときだけ。許可リスト・大きさ。#305）。値は返さない"""
    if tool is None or tool.result is None:
        return
    try:
        tool.result(content, is_error)
    except (ValueError, TypeError, KeyError):
        raise Bad(path, "toolResult") from None


def _user(content: list, path: str, expect_ids: Mapping[str, ChatTool | None] | None) -> tuple[dict, int, bool]:
    """本人の発言 → (正規化した発言, 本人の文の字数, 道具の結果か)。expect_ids は直前の AI の tool_use の ID → 道具"""
    if expect_ids:
        if len(content) != len(expect_ids):
            raise Bad(path, "toolPairing")
        out, seen = [], set()
        for j, b in enumerate(content):
            p = f"{path}[{j}]"
            _keys(b, p, ("type", "tool_use_id", "content"), ("is_error",))
            if b["type"] != "tool_result":
                raise Bad(f"{p}.type", "toolPairing")
            tid = b["tool_use_id"]
            if not isinstance(tid, str) or tid not in expect_ids or tid in seen:
                raise Bad(f"{p}.tool_use_id", "toolPairing")
            seen.add(tid)
            block = {"type": "tool_result", "tool_use_id": tid,
                     "content": _text(b["content"], f"{p}.content", MAX_TOOL_RESULT_TEXT, allow_blank=True)}
            if "is_error" in b:
                if not isinstance(b["is_error"], bool):
                    raise Bad(f"{p}.is_error", "type")
                block["is_error"] = b["is_error"]
            _tool_result(expect_ids[tid], block["content"], block.get("is_error", False), f"{p}.content")
            out.append(block)
        return {"role": "user", "content": out}, 0, True
    if len(content) != 1:
        raise Bad(path, "count")
    b = _keys(content[0], f"{path}[0]", ("type", "text"))
    if b["type"] != "text":
        raise Bad(f"{path}[0].type", "toolPairing" if b["type"] == "tool_result" else "type")
    text = _text(b["text"], f"{path}[0].text", MAX_USER_TEXT)
    return {"role": "user", "content": [{"type": "text", "text": text}]}, len(text), False


def _assistant(content: list, path: str, tools: Mapping[str, ChatTool]) -> tuple[dict, dict[str, ChatTool]]:
    if len(content) > MAX_ASSISTANT_BLOCKS:
        raise Bad(path, "count")
    out: list[dict] = []
    ids: dict[str, ChatTool] = {}
    for j, b in enumerate(content):
        p = f"{path}[{j}]"
        if not isinstance(b, dict):
            raise Bad(p, "type")
        kind = b.get("type")
        if kind == "text":
            _keys(b, p, ("type", "text"))
            out.append({"type": "text", "text": _text(b["text"], f"{p}.text", MAX_ASSISTANT_TEXT)})
        elif kind == "thinking":
            # 考える過程（署名つき）は送り口が返したまま戻させる（変えると上流が断る）。形だけ見て、そのまま送る
            _keys(b, p, ("type", "thinking", "signature"))
            out.append({"type": "thinking",
                        "thinking": _text(b["thinking"], f"{p}.thinking", MAX_THINKING_TEXT, allow_blank=True),
                        "signature": _text(b["signature"], f"{p}.signature", MAX_SIGNATURE, allow_blank=True)})
        elif kind == "redacted_thinking":
            _keys(b, p, ("type", "data"))
            out.append({"type": "redacted_thinking", "data": _text(b["data"], f"{p}.data", MAX_SIGNATURE)})
        elif kind == "tool_use":
            _keys(b, p, ("type", "id", "name", "input"))
            tid = b["id"]
            if not isinstance(tid, str) or not TOOL_USE_ID.fullmatch(tid) or tid in ids:
                raise Bad(f"{p}.id", "type")
            tool = tools.get(b["name"]) if isinstance(b["name"], str) else None
            if tool is None:
                raise Bad(f"{p}.name", "unknownTool")
            try:
                checked = tool.check(b["input"])
            except (ValueError, TypeError, KeyError):
                raise Bad(f"{p}.input", "toolInput") from None
            ids[tid] = tool
            out.append({"type": "tool_use", "id": tid, "name": tool.name, "input": checked})
        else:
            raise Bad(f"{p}.type", "type")
    return {"role": "assistant", "content": out}, ids


def _precomputed(value: Any, tools: Mapping[str, ChatTool]) -> tuple[dict, ...]:
    """先に計算した道具の結果（#305）: 1 つまで。名前・入力・結果は道具の呼び出しと同じ検査（結果は読んだ値で持つ）"""
    if not isinstance(value, list) or not 1 <= len(value) <= chat_tools.MAX_PRECOMPUTED:
        raise Bad("context.precomputed", "count" if isinstance(value, list) else "type")
    out = []
    for j, item in enumerate(value):
        p = f"context.precomputed[{j}]"
        _keys(item, p, ("name", "input", "result"))
        tool = tools.get(item["name"]) if isinstance(item["name"], str) else None
        # 先に計算できるのは読むだけの道具だけ（入力の案 suggest_fields は AI が呼ぶもの。#306）
        if tool is None or tool.result is None or tool.name not in chat_tools.TOOL_NAMES:
            raise Bad(f"{p}.name", "unknownTool")
        try:
            checked = tool.check(item["input"])
        except (ValueError, TypeError, KeyError):
            raise Bad(f"{p}.input", "toolInput") from None
        text = _text(item["result"], f"{p}.result", MAX_TOOL_RESULT_TEXT)
        _tool_result(tool, text, False, f"{p}.result")
        out.append({"name": tool.name, "input": checked, "result": json.loads(text)})
    return tuple(out)


def parse_chat(body: Any, tools: Mapping[str, ChatTool]) -> ChatRequest:
    """本文 → 検査済みの会話。誤りは Bad（最初の 1 つ）"""
    _keys(body, "", ("messages",), ("context",))
    screen = None
    ids: list[tuple[str, str]] = []
    today = mode = None
    pre: tuple[dict, ...] = ()
    draft = None
    if "context" in body:
        ctx = _keys(body["context"], "context", ("screen",),
                    ("tradeId", "groupId", "today", "mode", "precomputed", "draft"))
        if not isinstance(ctx["screen"], str) or ctx["screen"] not in SCREENS:
            raise Bad("context.screen", "invalid")
        screen = ctx["screen"]
        for key, allowed in (("tradeId", TRADE_SCREENS), ("groupId", GROUP_SCREENS)):
            if key not in ctx:
                continue
            value = ctx[key]
            if screen not in allowed or not isinstance(value, str) or not SCREEN_ID.fullmatch(value):
                raise Bad(f"context.{key}", "invalid")
            ids.append((key, value))
        if "today" in ctx:
            if not isinstance(ctx["today"], str) or not TODAY.fullmatch(ctx["today"]):
                raise Bad("context.today", "invalid")
            today = ctx["today"]
        if "mode" in ctx:
            if ctx["mode"] not in MODES or screen not in MODE_SCREENS or "tradeId" not in ctx:
                raise Bad("context.mode", "invalid")
            mode = ctx["mode"]
        if "precomputed" in ctx:
            pre = _precomputed(ctx["precomputed"], tools)
        if "draft" in ctx:
            form = DRAFT_FORMS.get(screen)
            if form is None:
                raise Bad("context.draft", "invalid")
            try:
                draft = chat_fill.check_draft(ctx["draft"], form)
            except chat_fill.BadDraft:
                raise Bad("context.draft", "invalid") from None
    msgs = body["messages"]
    if not isinstance(msgs, list):
        raise Bad("messages", "type")
    if not 1 <= len(msgs) <= MAX_MESSAGES:
        raise Bad("messages", "count")
    out: list[dict] = []
    expect: dict[str, ChatTool] = {}
    chars = 0
    rounds = 0
    for i, m in enumerate(msgs):
        p = f"messages[{i}]"
        _keys(m, p, ("role", "content"))
        role = "user" if i % 2 == 0 else "assistant"
        if m["role"] != role:
            raise Bad(f"{p}.role", "order")
        content = m["content"]
        if not isinstance(content, list) or not content:
            raise Bad(f"{p}.content", "type")
        if role == "user":
            msg, n, is_result = _user(content, f"{p}.content", expect)
            chars += n
            rounds = rounds + 1 if is_result else 0
            if rounds > MAX_TOOL_ROUNDS:
                raise Bad(p, "toolRounds")
        else:
            msg, expect = _assistant(content, f"{p}.content", tools)
        out.append(msg)
    if out[-1]["role"] != "user":
        raise Bad("messages", "order")
    return ChatRequest(messages=tuple(out), screen=screen, rounds=rounds, user_chars=chars, ids=tuple(ids),
                       today=today, mode=mode, precomputed=pre, draft=draft)


THINKING_TYPES = ("thinking", "redacted_thinking")


def _last_user_text(messages) -> int:
    """最後の本人の文（道具の結果でない本人の発言）の位置"""
    for i in range(len(messages) - 1, -1, -1):
        m = messages[i]
        if m["role"] == "user" and m["content"][0]["type"] == "text":
            return i
    return 0


def upstream_messages(req: ChatRequest) -> list[dict]:
    """上流へ送る会話（検査済みの値から組み立て直す）。最後の本人の文の発言の先頭に文脈を足す（続きでも。B2）。

    考える過程の block は、最後の本人の文より後の AI の発言（今の発言の道具の往復の途中。上流が変えずに戻すことを
    求める）にだけ残し、それより前の AI の発言からは落とす（上流は前の発言の考える過程を省くことを許す。変えるのは
    断る。本文と予約額を数往復で使い切らないため。#302 のレビューの指摘 4）。落とすと空になる発言は落とさない"""
    keep_from = _last_user_text(req.messages)
    out = []
    for i, m in enumerate(req.messages):
        content = [dict(b) for b in m["content"]]
        if m["role"] == "assistant" and i < keep_from:
            kept = [b for b in content if b["type"] not in THINKING_TYPES]
            content = kept or content
        out.append({"role": m["role"], "content": content})
    ctx = context_block(req.screen, req.ids, today=req.today, mode=req.mode, precomputed=req.precomputed,
                        draft=req.draft)
    return with_context(out, ctx)


def canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def input_bytes(messages: list[dict], system: str, tools: tuple[ChatTool, ...], docs: bool = False) -> int:
    """予約額の入力の上界に使うバイト数: 指示・道具の定義（文書があれば文書の道具の定義も）・上流の会話（決まった
    形の JSON）の UTF-8 のバイト数"""
    return (len(system.encode("utf-8")) + tools_bytes(tools) + (chat_docs.definition_bytes() if docs else 0)
            + len(canonical(messages).encode("utf-8")))


def user_turn_count(req: ChatRequest) -> int:
    """この要求を回数に数えるか（新しい発言 = 1、続き = 0。#302）"""
    return 0 if req.continuation else 1


# 画面で実行する道具の登録（#305 の読むだけの 3 本と、#306 の入力の案 suggest_fields。書く道具は 0 本 = EPIC #307 の
# 終了条件 6。suggest_fields も案を返すだけで下書きを変えない = 終了条件 7。テストは試しの道具を差し込める）
CHAT_TOOLS: tuple[ChatTool, ...] = (*chat_tools.TOOLS, chat_fill.SUGGEST)


def tool_map(tools: tuple[ChatTool, ...]) -> dict[str, ChatTool]:
    return {t.name: t for t in tools}
