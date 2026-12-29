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


def test_continuation_rounds_and_context_stays_on_the_user_text():
    """#305 のレビュー B2: 続きの要求でも、文脈は最後の本人の文の発言の先頭に残る（新しい発言と同じ位置・同じ形）"""
    req = cr.parse_chat({"messages": [user(), *turn(1), *turn(2)], "context": {"screen": "home"}}, TOOLS)
    assert req.rounds == 2 and req.continuation and cr.user_turn_count(req) == 0
    up = cr.upstream_messages(req)
    assert up[0]["content"][0] == {"type": "text", "text": '<context>{"screen":"home"}</context>'}
    assert json.dumps(up).count("<context>") == 1 and up[-1]["content"][0]["type"] == "tool_result"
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


def test_unregistered_tool_is_rejected():
    with pytest.raises(cr.Bad) as e:
        cr.parse_chat({"messages": [user(), *turn(1)]}, cr.tool_map(cr.CHAT_TOOLS))
    assert e.value.kind == "unknownTool"


def test_registered_tools_are_read_only_three_and_suggest():
    """AC-1（#305）: 登録の道具は読むだけの 3 本と、#306 の入力の案 suggest_fields（案を返すだけで下書きを変えない =
    EPIC #307 の終了条件 7）だけ（書く道具は 0 本。終了条件 6）。どれも結果の検査を持つ"""
    assert [t.name for t in cr.CHAT_TOOLS] == ["review_period", "find_trades", "trade_detail", "suggest_fields"]
    assert all(t.result is not None for t in cr.CHAT_TOOLS)
    for t in cr.CHAT_TOOLS:
        assert not any(w in t.name for w in ("set", "save", "write", "update", "delete", "put", "add"))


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


# 本文の上限いっぱいの会話の予約額（µUSD。文書の読みの分を含む。#304 の AC-7。#305 で読むだけの道具の定義と指示の分を
# 足し、本文の上限を 28 → 24 KiB に下げた = AC-9。#306 で入力の案の道具と指示の分を足し 24 → 21 KiB = #306 の AC-8。
# #369 で振り返り待ちの道具の説明・指示・文書の目次の分を足し 21 → 20 KiB。
# #446 でチャートの設定の画面の名前と使い方の分だけ増えた。
# 文書・指示・道具を変えると動くので、天井との差 = 足せる余裕を見えるようにする）
MAX_BODY_RESERVE_MICRO_USD = 497_400


def test_reserve_of_max_body_is_within_ceiling():
    """AC-8（#302）・AC-7（#304）: 本文の上限いっぱいの会話の予約額 ≤ 0.5 USD（文書の読みの分を含めて）"""
    assert DOCS is not None
    b = _max_body()
    assert cr.MAX_BODY_BYTES - 3 < len(json.dumps(b, ensure_ascii=False).encode()) <= cr.MAX_BODY_BYTES
    # 登録の道具（読むだけの 3 本 + 入力の案。#306 から実際の登録で数える）の定義を含めて
    got = _reserve(b, cr.CHAT_TOOLS)
    assert got <= app_settings.APP_CHAT_RESERVE_CEILING_MICRO_USD == 500_000
    assert abs(got - MAX_BODY_RESERVE_MICRO_USD) <= 2_000, got


def test_reserve_bound_from_body_cap():
    """AC-8 の上界: 上流の会話の JSON は本文より長くならない（決まった形・空白なし）ので、入力のバイト数 ≤ 本文の上限 +
    指示（目次つき）+ 文脈の block + 登録の道具の定義（#305 の読むだけの 3 本）+ 文書の道具の定義。その最悪でも
    天井の内側（AC-9。道具・指示を足すときは、この最悪が天井を越えないように本文の上限・最大出力を見直す）。先に計算した結果の中の
    ``<`` ``>`` のエスケープで上流が本文より長くなる細工の本文は、要求ごとの予約額が天井を越えて 400（AI を呼ばない）"""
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


# ── 読むだけの道具（#305）──

FIXTURE = json.loads((chat.REPO_DOCS_DIR.parents[1] / "tests" / "fixtures" / "records" / "chat-tools.json")
                     .read_text(encoding="utf-8"))
REAL = cr.tool_map(cr.CHAT_TOOLS)
DETAIL = next(c for c in FIXTURE["cases"] if c["name"] == "trade_detail")
PERIOD = next(c for c in FIXTURE["cases"] if c["name"] == "review_period")


def _tool_turn(content: str, *, is_error: bool = False, name: str = "trade_detail", inp=None):
    block = {"type": "tool_result", "tool_use_id": "toolu_9", "content": content}
    if is_error:
        block["is_error"] = True
    return [{"role": "assistant", "content": [{"type": "tool_use", "id": "toolu_9", "name": name,
                                               "input": inp or DETAIL["input"]}]},
            {"role": "user", "content": [block]}]


def test_tool_result_passes_allowlist():
    """AC-2・AC-8: 画面の結果は通り、続きの要求（rounds 1）になる"""
    req = cr.parse_chat({"messages": [user(), *_tool_turn(DETAIL["content"])]}, REAL)
    assert req.rounds == 1 and req.messages[-1]["content"][0]["content"] == DETAIL["content"]
    req = cr.parse_chat({"messages": [user(), *_tool_turn('{"error":"not_found"}', is_error=True)]}, REAL)
    assert req.rounds == 1


@pytest.mark.parametrize("bad", FIXTURE["bad"], ids=lambda b: b["name"])
def test_tool_result_off_list_is_400(bad):
    """例 #4: 許可リストを外れた結果（金額のキー・知らない誤り・6 KiB 超え）は 400 toolResult（値は返さない）"""
    inp = next(c["input"] for c in FIXTURE["cases"] if c["name"] == bad["name"])
    with pytest.raises(cr.Bad) as e:
        cr.parse_chat({"messages": [user(), *_tool_turn(bad["content"], name=bad["name"], inp=inp)]}, REAL)
    assert e.value.kind in ("toolResult", "tooLong")
    assert "24000" not in json.dumps(e.value.issue())


def test_precomputed_mode_today_reach_upstream_context():
    """AC-4・例 #1・#7: 先に計算した結果は検査を通って上流の文脈の block に入る（読んだ値で）。道具の往復の続きでも
    同じ文脈が最後の本人の文に残る（#305 のレビュー B2）"""
    ctx = {"screen": "trade", "tradeId": "c3", "today": "2026-11-19", "mode": "interview",
           "precomputed": [{"name": "trade_detail", "input": DETAIL["input"], "result": DETAIL["content"]}]}
    req = cr.parse_chat({"messages": [user()], "context": ctx}, REAL)
    assert req.mode == "interview" and req.today == "2026-11-19" and req.precomputed[0]["name"] == "trade_detail"
    up = cr.upstream_messages(req)
    head = up[-1]["content"][0]["text"]
    assert head.startswith("<context>") and '"mode":"interview"' in head and '"today":"2026-11-19"' in head
    inner = json.loads(head[len("<context>"):-len("</context>")])
    assert inner["precomputed"][0]["result"] == json.loads(DETAIL["content"])
    cont = cr.parse_chat({"messages": [user(), *_tool_turn(DETAIL["content"])], "context": ctx}, REAL)
    up2 = cr.upstream_messages(cont)
    assert up2[0]["content"][0] == up[-1]["content"][0] and json.dumps(up2).count("<context>") == 1


@pytest.mark.parametrize("ctx,field", [
    ({"screen": "home", "mode": "interview"}, "context.mode"),
    ({"screen": "tradeEdit", "tradeId": "c3", "mode": "interview"}, "context.mode"),
    ({"screen": "trade", "mode": "interview"}, "context.mode"),
    ({"screen": "trade", "tradeId": "c3", "mode": "lecture"}, "context.mode"),
    ({"screen": "home", "today": "11/19"}, "context.today"),
    ({"screen": "review", "precomputed": []}, "context.precomputed"),
    ({"screen": "review", "precomputed": "x"}, "context.precomputed"),
    ({"screen": "review", "precomputed": [{"name": "set_tags", "input": {}, "result": "{}"}]},
     "context.precomputed[0].name"),
    ({"screen": "review", "precomputed": [{"name": "review_period", "input": {"period": "2w"}, "result": "{}"}]},
     "context.precomputed[0].input"),
    ({"screen": "review", "precomputed": [{"name": "review_period", "input": {"period": "7d"},
                                           "result": '{"pnl_yen":1}'}]}, "context.precomputed[0].result"),
    ({"screen": "review", "precomputed": [dict(name="review_period", input={"period": "7d"}, result="{}")] * 2},
     "context.precomputed"),
])
def test_context_extras_invalid(ctx, field):
    with pytest.raises(cr.Bad) as e:
        cr.parse_chat({"messages": [user()], "context": ctx}, REAL)
    assert e.value.field == field


def test_reserve_with_precomputed_and_tool_results_is_within_ceiling():
    """AC-9: 先に計算した結果 + 道具の往復 4 回（どれも見本の結果）を載せた本文でも、本文の上限の内側なら天井の内側"""
    msgs = [user("あ" * 200)]
    for _ in range(cr.MAX_TOOL_ROUNDS):
        msgs += _tool_turn(PERIOD["content"], name="review_period", inp=PERIOD["input"])
    b = {"messages": msgs, "context": {"screen": "review", "today": "2026-11-19", "precomputed": [
        {"name": "review_period", "input": PERIOD["input"], "result": PERIOD["content"]}]}}
    # 大きさを先に固定する（見本が育って本文の上限を超えたら、ここで知らせる。空振りさせない。レビュー 指摘 8）
    assert len(json.dumps(b, ensure_ascii=False).encode()) <= cr.MAX_BODY_BYTES
    assert _reserve(b, cr.CHAT_TOOLS) <= app_settings.APP_CHAT_RESERVE_CEILING_MICRO_USD


# ── 入力の案（#306）──

FILL = json.loads((chat.REPO_DOCS_DIR.parents[1] / "tests" / "fixtures" / "records" / "chat-fill.json")
                  .read_text(encoding="utf-8"))
RECORD_DRAFT = next(d["draft"] for d in FILL["drafts"] if d["screen"] == "record")
EDIT_DRAFT = next(d["draft"] for d in FILL["drafts"] if d["screen"] == "tradeEdit")


def test_draft_reaches_upstream_context():
    """AC-6: 記録する・編集の画面の下書きは検査を通って上流の文脈の block に入る。道具の往復の続きでも残る"""
    for ctx in ({"screen": "record", "draft": RECORD_DRAFT},
                {"screen": "tradeEdit", "tradeId": "e1", "draft": EDIT_DRAFT}):
        req = cr.parse_chat({"messages": [user()], "context": ctx}, REAL)
        assert req.draft is not None and req.draft["form"] == ctx["draft"]["form"]
        head = cr.upstream_messages(req)[-1]["content"][0]["text"]
        inner = json.loads(head[len("<context>"):-len("</context>")])
        assert inner["draft"]["fields"] == ctx["draft"]["fields"]
    tool_turn = [{"role": "assistant", "content": [{"type": "tool_use", "id": "toolu_5", "name": "suggest_fields",
                                                    "input": {"suggestions": [
                                                        {"field": "feeYen", "value": "220", "reason": "架空"}]}}]},
                 {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_5",
                                               "content": FILL["results"][0]}]}]
    cont = cr.parse_chat({"messages": [user(), *tool_turn], "context": {"screen": "record", "draft": RECORD_DRAFT}},
                         REAL)
    assert cont.rounds == 1
    up = cr.upstream_messages(cont)
    assert '"draft"' in up[0]["content"][0]["text"] and json.dumps(up).count("<context>") == 1


@pytest.mark.parametrize("ctx", [
    {"screen": "home", "draft": RECORD_DRAFT},
    {"screen": "trade", "tradeId": "c3", "draft": EDIT_DRAFT},
    {"screen": "record", "draft": EDIT_DRAFT},
    {"screen": "tradeEdit", "tradeId": "e1", "draft": RECORD_DRAFT},
    {"screen": "record", "draft": {**RECORD_DRAFT, "fields": [
        {"field": "lc", "label": "LC", "filled": True, "value": "99.0"}]}},
    {"screen": "record", "draft": "x"},
])
def test_draft_invalid(ctx):
    """AC-6: 画面の外れ・形の違い・本人の欄の値（LC の価格）は 400（値は返さない）"""
    with pytest.raises(cr.Bad) as e:
        cr.parse_chat({"messages": [user()], "context": ctx}, REAL)
    assert e.value.issue() == {"field": "context.draft", "kind": "invalid"}


@pytest.mark.parametrize("field", ["lc", "lcMove", "timeframeChange", "lcDecided", "brokenCondition", "lcBasis",
                                   "gapSlip"])
def test_suggest_of_judgment_field_is_refused(field):
    """AC-2: 判定に効く欄の案の tool_use は本文の検査で断る（toolInput）。送り口の答えも bad_tool_input で止まる"""
    msgs = [user(), {"role": "assistant", "content": [{"type": "tool_use", "id": "toolu_6", "name": "suggest_fields",
                                                       "input": {"suggestions": [
                                                           {"field": field, "value": "1", "reason": "架空"}]}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_6", "content": "{}"}]}]
    with pytest.raises(cr.Bad) as e:
        cr.parse_chat({"messages": msgs}, REAL)
    assert e.value.kind == "toolInput"
    assert chat.final_content([{"type": "tool_use", "id": "toolu_6", "name": "suggest_fields",
                                "input": {"suggestions": [{"field": field, "value": "1", "reason": "r"}]}}],
                              REAL) is None


def test_suggest_cannot_be_precomputed():
    with pytest.raises(cr.Bad) as e:
        cr.parse_chat({"messages": [user()], "context": {"screen": "record", "precomputed": [
            {"name": "suggest_fields", "input": {"suggestions": [{"field": "feeYen", "value": "1", "reason": "r"}]},
             "result": FILL["results"][0]}]}}, REAL)
    assert e.value.field == "context.precomputed[0].name"


def test_reserve_with_draft_and_suggest_round_is_within_ceiling():
    """AC-8: 下書きの文脈と案の道具の往復を載せた本文でも、本文の上限の内側なら天井の内側"""
    msgs = [user("あ" * 300), {"role": "assistant", "content": [{"type": "tool_use", "id": "toolu_7",
                                                                "name": "suggest_fields", "input": {"suggestions": [
                                                                    {"field": "feeYen", "value": "220",
                                                                     "reason": "架空"}]}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_7",
                                          "content": FILL["results"][1]}]}]
    b = {"messages": msgs, "context": {"screen": "record", "today": "2026-11-19", "draft": RECORD_DRAFT}}
    assert len(json.dumps(b, ensure_ascii=False).encode()) <= cr.MAX_BODY_BYTES
    assert _reserve(b, cr.CHAT_TOOLS) <= app_settings.APP_CHAT_RESERVE_CEILING_MICRO_USD
