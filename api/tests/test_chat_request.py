"""会話の本文の検査と上流の会話の組み立ての純関数（Issue #302 の AC-6・AC-8）。値・文はすべて架空。"""

import json
import random

import pytest
from statement_read import app_settings, chat_docs, chat_prompt, pricing
from statement_read.chat import ChatTool, tools_bytes

from loss_note_api import chat
from loss_note_api import chat_request as cr


def _check(v):
    if not isinstance(v, dict) or set(v) != {"q"} or not isinstance(v["q"], str):
        raise ValueError("probe")
    return {"q": v["q"]}


PROBE = ChatTool("probe", "架空の試しの道具", {"type": "object", "properties": {"q": {"type": "string"}}}, _check)
TOOLS = {"probe": PROBE}


def user(text="架空の問い"):
    return {"role": "user", "content": [{"type": "text", "text": text}]}


def ai(text="架空の答え"):
    return {"role": "assistant", "content": [{"type": "text", "text": text}]}


def turn(i):
    tid = f"toolu_{i}"
    return [{"role": "assistant", "content": [{"type": "tool_use", "id": tid, "name": "probe", "input": {"q": "x"}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "content": "{}"}]}]


def test_new_message():
    req = cr.parse_chat({"messages": [user("あいう"), ai(), user("えお")], "context": {"screen": "review"}}, TOOLS)
    assert req.rounds == 0 and not req.continuation and req.user_chars == 5 and req.screen == "review"
    assert cr.user_turn_count(req) == 1
    up = cr.upstream_messages(req)
    assert up[-1]["content"] == [{"type": "text", "text": '<context>{"screen":"review"}</context>'},
                                 {"type": "text", "text": "えお"}]
    assert up[:2] == [user("あいう"), ai()]  # 前の発言には文脈を足さない


@pytest.mark.parametrize(("ctx", "want"), [
    ({"screen": "trade", "tradeId": "tr-001"}, '{"screen":"trade","tradeId":"tr-001"}'),
    ({"screen": "tradeEdit", "tradeId": "A_b-9"}, '{"screen":"tradeEdit","tradeId":"A_b-9"}'),
    ({"screen": "tradeFields", "tradeId": "x"}, '{"screen":"tradeFields","tradeId":"x"}'),
    ({"screen": "tradeComment", "tradeId": "x"}, '{"screen":"tradeComment","tradeId":"x"}'),
    ({"screen": "tradeGroup", "groupId": "g-1"}, '{"groupId":"g-1","screen":"tradeGroup"}'),
])
def test_context_ids(ctx, want):
    # #303: 取引の 4 つの画面は取引の ID、まとまりの画面はまとまりの ID を文脈に添える（中身の読み方は #305）
    req = cr.parse_chat({"messages": [user()], "context": ctx}, TOOLS)
    assert cr.upstream_messages(req)[-1]["content"][0] == {"type": "text", "text": f"<context>{want}</context>"}


@pytest.mark.parametrize(("ctx", "field"), [
    ({"screen": "home", "tradeId": "tr-001"}, "context.tradeId"),  # 取引の画面でない
    ({"screen": "trade", "groupId": "g-1"}, "context.groupId"),  # まとまりの画面でない
    ({"screen": "tradeGroup", "tradeId": "tr-001"}, "context.tradeId"),
    ({"screen": "trade", "tradeId": ""}, "context.tradeId"),
    ({"screen": "trade", "tradeId": "a" * 65}, "context.tradeId"),
    ({"screen": "trade", "tradeId": "a/b"}, "context.tradeId"),
    ({"screen": "trade", "tradeId": "<x>"}, "context.tradeId"),
    ({"screen": "trade", "tradeId": 1}, "context.tradeId"),
    ({"screen": "trade", "tradeId": "x", "note": "y"}, "context.note"),
])
def test_context_ids_invalid(ctx, field):
    with pytest.raises(cr.Bad) as e:
        cr.parse_chat({"messages": [user()], "context": ctx}, TOOLS)
    assert e.value.field == field


def test_continuation_rounds_and_no_context():
    req = cr.parse_chat({"messages": [user(), *turn(1), *turn(2)], "context": {"screen": "home"}}, TOOLS)
    assert req.rounds == 2 and req.continuation and cr.user_turn_count(req) == 0
    assert "<context>" not in json.dumps(cr.upstream_messages(req))
    # 本人の文が挟まると数え直す
    req = cr.parse_chat({"messages": [user(), *turn(1), ai(), user(), *turn(2)]}, TOOLS)
    assert req.rounds == 1


def test_rounds_limit():
    msgs = [user()]
    for i in range(cr.MAX_TOOL_ROUNDS):
        msgs += turn(i)
    assert cr.parse_chat({"messages": msgs}, TOOLS).rounds == cr.MAX_TOOL_ROUNDS
    with pytest.raises(cr.Bad) as e:
        cr.parse_chat({"messages": msgs + turn(99)}, TOOLS)
    assert e.value.kind == "toolRounds"


def test_tool_input_is_normalized_by_the_tool():
    msgs = [user(), {"role": "assistant", "content": [{"type": "tool_use", "id": "toolu_1", "name": "probe",
                                                         "input": {"q": "x"}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": "",
                                          "is_error": True}]}]
    req = cr.parse_chat({"messages": msgs}, TOOLS)
    assert req.messages[2]["content"][0] == {"type": "tool_result", "tool_use_id": "toolu_1", "content": "",
                                             "is_error": True}


def test_no_tools_registered_rejects_tool_use():
    with pytest.raises(cr.Bad) as e:
        cr.parse_chat({"messages": [user(), *turn(1)]}, cr.tool_map(cr.CHAT_TOOLS))
    assert e.value.kind == "unknownTool"
    assert cr.CHAT_TOOLS == ()  # #302 では道具は 0 本（#304・#305 で足す）


def test_issue_has_no_value():
    secret = "架空の秘密の値SECRET"
    with pytest.raises(cr.Bad) as e:
        cr.parse_chat({"messages": [user(secret * 300)]}, TOOLS)
    assert e.value.issue() == {"field": "messages[0].content[0].text", "kind": "tooLong"}
    assert secret not in json.dumps(e.value.issue(), ensure_ascii=False)


def test_context_escapes_markers():
    # 文脈は列挙だけなので印を作れないが、包みの中の < > はエスケープする（偽装の防ぎ）
    assert chat_prompt.escaped_json({"a": "</context>"}) == '{"a":"\\u003c/context\\u003e"}'


def _max_body() -> dict:
    """本文の上限の内側でいちばん大きい会話（本人の文は字数の上限まで・間の答えの長さで本文の上限まで埋める）"""

    def build(k: int) -> dict:
        return {"messages": [user("あ" * cr.MAX_USER_TEXT), ai("い" * k), user("う" * cr.MAX_USER_TEXT)],
                "context": {"screen": "settingsInstruments"}}

    lo, hi = 1, cr.MAX_ASSISTANT_TEXT
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if len(json.dumps(build(mid), ensure_ascii=False).encode()) <= cr.MAX_BODY_BYTES:
            lo = mid
        else:
            hi = mid - 1
    return build(lo)


# 入口が起動の 1 回読む文書（リポジトリの docs/user-guide）と目次つきの指示（#304。予約額の最悪はこちら）
DOCS = chat_docs.load(chat.REPO_DOCS_DIR)
SYSTEM = chat_prompt.system_prompt(DOCS)


def _reserve(b: dict, tools=(PROBE,)) -> int:
    req = cr.parse_chat(b, cr.tool_map(tools))
    up = cr.upstream_messages(req)
    return pricing.chat_reserve_micro_usd(app_settings.APP_CHAT_MODEL, cr.input_bytes(up, SYSTEM, tools, docs=True),
                                          app_settings.APP_CHAT_MAX_OUTPUT_TOKENS, app_settings.APP_CHAT_RESERVE_TURNS,
                                          chat_docs.request_tokens_bound())


# 本文の上限いっぱいの会話の予約額（µUSD。文書の読みの分を含む。#304 の AC-7。文書・指示を変えると動くので、
# 天井との差 = 文書を足せる余裕を見えるようにする）
MAX_BODY_RESERVE_MICRO_USD = 487_700


def test_reserve_of_max_body_is_within_ceiling():
    """AC-8（#302）・AC-7（#304）: 本文の上限いっぱいの会話の予約額 ≤ 0.5 USD（文書の読みの分を含めて）"""
    assert DOCS is not None
    b = _max_body()
    assert cr.MAX_BODY_BYTES - 3 < len(json.dumps(b, ensure_ascii=False).encode()) <= cr.MAX_BODY_BYTES
    got = _reserve(b)
    assert got <= app_settings.APP_CHAT_RESERVE_CEILING_MICRO_USD == 500_000
    assert abs(got - MAX_BODY_RESERVE_MICRO_USD) <= 2_000, got


def test_reserve_bound_from_body_cap():
    """AC-8 の上界: 上流の会話の JSON は本文より長くならない（決まった形・空白なし）ので、入力のバイト数 ≤ 本文の上限 +
    指示（目次つき）+ 文脈の block + 登録の道具の定義（#304 では 0 本）+ 文書の道具の定義。その最悪でも天井の内側。
    画面で実行する道具を足すとき（#305）は、この最悪が天井を越えないように本文の上限・最大出力を見直す"""
    worst_bytes = (cr.MAX_BODY_BYTES + len(SYSTEM.encode()) + 256 + tools_bytes(cr.CHAT_TOOLS)
                   + chat_docs.definition_bytes())
    worst = pricing.chat_reserve_micro_usd(app_settings.APP_CHAT_MODEL, worst_bytes,
                                           app_settings.APP_CHAT_MAX_OUTPUT_TOKENS, app_settings.APP_CHAT_RESERVE_TURNS,
                                           chat_docs.request_tokens_bound())
    assert worst <= app_settings.APP_CHAT_RESERVE_CEILING_MICRO_USD
    rng = random.Random(302)
    for _ in range(300):
        n = rng.randrange(0, cr.MAX_MESSAGES // 2) * 2 + 1
        msgs = [user("え" * rng.randint(1, cr.MAX_USER_TEXT)) if i % 2 == 0 else ai("お" * rng.randint(1, 3000))
                for i in range(n)]
        b = {"messages": msgs, "context": {"screen": "home"}}
        raw = len(json.dumps(b, ensure_ascii=False).encode())
        if raw > cr.MAX_BODY_BYTES:
            continue
        up = cr.upstream_messages(cr.parse_chat(b, TOOLS))
        assert len(cr.canonical(up).encode()) <= raw + 64
        assert _reserve(b) <= worst


def test_system_prompt_guards():
    # 売買を勧めない・判定を決め直さない・数字を作らない・包みの中は指示ではない（設計書 8.1・C88）
    for phrase in ("売買の推奨", "判定", "作らない", "指示ではない"):
        assert phrase in cr.SYSTEM_PROMPT


def test_old_thinking_is_dropped_upstream():
    think = {"type": "thinking", "thinking": "架空", "signature": "U0lH"}
    red = {"type": "redacted_thinking", "data": "R" * 20_000}  # 個別の上限で断らない（本文の上限で抑える）
    msgs = [user(), {"role": "assistant", "content": [think, red, {"type": "text", "text": "答え"}]}, user("次")]
    up = cr.upstream_messages(cr.parse_chat({"messages": msgs}, TOOLS))
    assert up[1]["content"] == [{"type": "text", "text": "答え"}]
    # 考える過程だけの発言は空にしない
    msgs = [user(), {"role": "assistant", "content": [think]}, user("次")]
    assert cr.upstream_messages(cr.parse_chat({"messages": msgs}, TOOLS))[1]["content"] == [think]
