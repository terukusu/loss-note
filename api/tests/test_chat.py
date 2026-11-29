"""会話の入口 POST /api/chat・同意の入口 GET / PUT /api/chat/consent（Issue #302 の AC-1・AC-3〜AC-11・AC-15・KEEP-2）。

実際の AI は呼ばない（偽の claude_agent_sdk = ``helpers.fake_chat_sdk``）。本物の CLI を偽の上流に向けた結合は
``test_chat_cli.py``（依存グループ ai があるときだけ）。上限・同時の要求（AC-7）は保存先 2 つ（記憶 / エミュレーターの
Firestore）で回す。文・値はすべて架空。
"""

import json
import threading
import time

import pytest
from helpers import fake_chat_sdk
from helpers.emulator import PROJECT, clear_firestore, emulator_hosts, require_emulator
from helpers.memory_store import MemoryStore
from helpers.tokens import unsigned_token
from statement_read import agent_reader, app_settings, chat_docs, pricing
from statement_read.chat import RESUME_PROMPT, RESUME_PROMPT_ENV, RESUME_TURN_ENV, ChatTool
from statement_read.chat_prompt import system_prompt

from loss_note_api import chat, chat_request
from loss_note_api.app import create_app
from loss_note_api.read_limits import (
    PER_USER_MICRO_USD_DEFAULT,
    USER_USD_VAR,
    ReadLimits,
)
from loss_note_api.runtime import AUTH_EMULATOR, FIRESTORE_EMULATOR
from loss_note_api.store import CHAT_SETTINGS_DOC, READ_DAYS, READ_SPEND, FirestoreStore

A = "chatUserA"
B = "chatUserB"
PATH = "/api/chat"
CONSENT = "/api/chat/consent"
KEY_MARKER = "KEY-MARKER-会話の資格情報-302a"
MARK_USER = "MARKER本人の文7q2"
MARK_AI = "MARKER答えの文3k9"
MARK_TOOL = "MARKER道具の結果5x1"
NOON_1118 = 1_794_970_800_000  # 2026-11-18 03:00 UTC = 日本時間 11-18 の 12:00
D1118 = "2026-11-18"
SETTLED = 10_000  # 偽の SDK の既定の精算の額（料金表 6,000 と SDK の合計 10,000 の大きい方）
# 入口が起動の 1 回読む文書（リポジトリの docs/user-guide。#304）と、それを足した指示
DOCS = chat_docs.load(chat.REPO_DOCS_DIR)
SYSTEM = system_prompt(DOCS)


def _check_probe(v):
    if not isinstance(v, dict) or set(v) != {"q"} or not isinstance(v["q"], str):
        raise ValueError("probe")
    return {"q": v["q"]}


PROBE = ChatTool("probe", "架空の試しの道具", {"type": "object", "properties": {"q": {"type": "string"}},
                                          "required": ["q"]}, _check_probe)


def user(text: str = "LC の決め方は") -> dict:
    return {"role": "user", "content": [{"type": "text", "text": text}]}


def ai(text: str = "架空の答え") -> dict:
    return {"role": "assistant", "content": [{"type": "text", "text": text}]}


def tool_turn(i: int = 1) -> list[dict]:
    """AI の道具の呼び出しと、その結果の本人の発言（1 往復）"""
    tid = f"toolu_{i}"
    return [{"role": "assistant", "content": [{"type": "text", "text": "調べます"},
                                              {"type": "tool_use", "id": tid, "name": "probe", "input": {"q": "x"}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "content": '{"n":1}'}]}]


def body(messages=None, screen: str | None = "home") -> dict:
    out = {"messages": messages if messages is not None else [user()]}
    if screen is not None:
        out["context"] = {"screen": screen}
    return out


def events(text: str) -> list[tuple[str, dict]]:
    out = []
    for chunk in text.split("\n\n"):
        lines = chunk.strip().splitlines()
        if len(lines) == 2 and lines[0].startswith("event: ") and lines[1].startswith("data: "):
            out.append((lines[0][7:], json.loads(lines[1][6:])))
    return out


def reserve_of(b: dict) -> int:
    req = chat_request.parse_chat(b, {"probe": PROBE})
    up = chat_request.upstream_messages(req)
    return pricing.chat_reserve_micro_usd(
        app_settings.APP_CHAT_MODEL, chat_request.input_bytes(up, SYSTEM, (PROBE,), docs=True),
        app_settings.APP_CHAT_MAX_OUTPUT_TOKENS, app_settings.APP_CHAT_RESERVE_TURNS, chat_docs.request_tokens_bound())


class Ledger:
    def __init__(self, store):
        self.store = store

    def user(self, uid: str) -> dict | None:
        if isinstance(self.store, MemoryStore):
            return self.store.read_days.get(uid, {}).get(D1118)
        snap = self.store._db().collection("users").document(uid).collection(READ_DAYS).document(D1118).get()
        return snap.to_dict() if snap.exists else None

    def spend(self) -> dict | None:
        if isinstance(self.store, MemoryStore):
            return self.store.spend.get(D1118)
        snap = self.store._db().collection(READ_SPEND).document(D1118).get()
        return snap.to_dict() if snap.exists else None

    def seed(self, uid: str, doc: dict) -> None:
        if isinstance(self.store, MemoryStore):
            self.store.read_days.setdefault(uid, {})[D1118] = dict(doc)
            return
        self.store._db().collection("users").document(uid).collection(READ_DAYS).document(D1118).set(dict(doc))

    def dump(self, uid: str) -> str:
        """本人の文書と全体の日の文書の全文（会話の本文が無いことの確かめ。AC-10）"""
        if isinstance(self.store, MemoryStore):
            return json.dumps([self.store.users, self.store.read_days, self.store.spend], ensure_ascii=False)
        out = []

        def walk(ref):
            for col in ref.collections():
                for snap in col.stream():
                    out.append(snap.to_dict())
                    walk(snap.reference)

        db = self.store._db()
        walk(db.collection("users").document(uid))
        out += [s.to_dict() for s in db.collection(READ_SPEND).stream()]
        return json.dumps(out, ensure_ascii=False)


class Client:
    def __init__(self, app, store):
        self.app = app
        self.store = store
        self.ledger = Ledger(store)

    def h(self, uid: str | None, **kw) -> dict:
        if uid is None:
            return {}
        return {"Authorization": f"Bearer {unsigned_token(uid, PROJECT, exp_offset=10**9, **kw)}"}

    def consent(self, uid: str = A, version=3):
        return self.app.test_client().put(CONSENT, json={"version": version}, headers=self.h(uid))

    def post(self, b=None, uid: str | None = A, raw: bytes | None = None, content_type="application/json", **kw):
        data = raw if raw is not None else json.dumps(body() if b is None else b, ensure_ascii=False).encode()
        return self.app.test_client().post(PATH, data=data, content_type=content_type, headers=self.h(uid, **kw))

    def chat(self, b=None, uid: str = A) -> tuple[int, list[tuple[str, dict]]]:
        res = self.post(b, uid)
        return res.status_code, events(res.get_data(as_text=True))


@pytest.fixture
def sdk(monkeypatch):
    return fake_chat_sdk.install(monkeypatch)


def _hosts():
    return emulator_hosts() or ("127.0.0.1:9099", "127.0.0.1:8080")


@pytest.fixture
def make(monkeypatch):
    """記憶の保存先の会話の API（env・上限・会話の入口の引数を足せる）"""
    auth_host, fs_host = _hosts()
    monkeypatch.setenv(AUTH_EMULATOR, auth_host)
    monkeypatch.setenv(FIRESTORE_EMULATOR, fs_host)

    def build(env: dict | None = None, store=None, limits: ReadLimits | None = None, **chat) -> Client:
        store = store or MemoryStore()
        base = {AUTH_EMULATOR: auth_host, FIRESTORE_EMULATOR: fs_host, "GOOGLE_CLOUD_PROJECT": PROJECT,
                "ANTHROPIC_API_KEY": KEY_MARKER}
        options = {"tools": (PROBE,), **chat}
        app = create_app({**base, **(env or {})}, store=store, clock=lambda: NOON_1118, read_limits=limits,
                         chat_options=options)
        return Client(app, store)

    return build


@pytest.fixture
def client(make, sdk):
    c = make()
    assert c.consent().status_code == 200
    return c


@pytest.fixture
def make_any(store_kind, monkeypatch, make):
    """保存先 2 つ（記憶 / エミュレーターの Firestore）で回す"""

    def build(**kw) -> Client:
        if store_kind == "firestore":
            _auth, fs_host = require_emulator()
            clear_firestore(fs_host)
            return make(store=FirestoreStore(PROJECT), **kw)
        return make(**kw)

    return build


# ---- AC-1: 事象の順。accepted は AI を呼ぶ前 ----


def test_events_in_order_and_accepted_before_ai(client, sdk):
    res = client.app.test_client().post(PATH, json=body(), headers=client.h(A), buffered=False)
    assert res.status_code == 200 and res.mimetype == "text/event-stream"
    assert res.headers["Cache-Control"] == "no-store" and res.headers["X-Accel-Buffering"] == "no"
    it = iter(res.response)
    first = next(it)
    first = first.decode() if isinstance(first, bytes) else first
    assert first.startswith("event: accepted")
    assert sdk.calls == []  # accepted を書いた時点で AI はまだ呼ばれていない
    rest = "".join(c.decode() if isinstance(c, bytes) else c for c in it)
    res.close()
    evs = events(first + rest)
    names = [e for e, _ in evs]
    assert names == ["accepted", "progress", "text", "text", "done"]
    assert evs[0][1] == {"counted": True}
    assert evs[1][1] == {"phase": "writing"}
    assert "".join(d["text"] for e, d in evs if e == "text") == "".join(fake_chat_sdk.TEXT_PARTS)
    assert evs[-1][1] == {"stop_reason": "end_turn",
                          "content": [{"type": "text", "text": "".join(fake_chat_sdk.TEXT_PARTS)}]}
    assert len(sdk.calls) == 1


def test_sender_options_and_context(client, sdk):
    status, _ = client.chat(body([user("架空の最初の問い"), ai(), user("架空の次の問い")], screen="trade"))
    assert status == 200
    call = sdk.calls[0]
    opts = call["options"]
    # 送り口の守り: 組み込みのツールなし・設定を読まない・verbatim・会話を保存しない指定・会話のモデル
    assert opts.tools == [] and opts.setting_sources == [] and opts.strict_mcp_config is True
    assert opts.verbatim_prompts is True and opts.include_partial_messages is True
    assert opts.extra_args == {"no-session-persistence": None}
    assert opts.model == app_settings.APP_CHAT_MODEL and opts.effort == app_settings.APP_CHAT_EFFORT
    assert opts.max_turns == app_settings.APP_CHAT_MAX_TURNS
    assert DOCS is not None and opts.system_prompt == SYSTEM  # 文書が読める起動は目次つきの指示（#304）
    assert opts.env["CLAUDE_CODE_MAX_RETRIES"] == "0"
    assert opts.env[agent_reader.MAX_OUTPUT_ENV] == str(app_settings.APP_CHAT_MAX_OUTPUT_TOKENS)
    assert RESUME_TURN_ENV not in opts.env
    # 履歴: 前の 2 件が transcript の項目（本人の文 → AI の答えの鎖）、今の文は prompt（先頭に文脈の block）
    hist = call["history"]
    assert [e["type"] for e in hist] == ["user", "assistant"]
    assert hist[1]["parentUuid"] == hist[0]["uuid"] and hist[0]["parentUuid"] is None
    assert hist[0]["message"]["content"] == [{"type": "text", "text": "架空の最初の問い"}]
    assert call["prompt"]["message"]["content"] == [
        {"type": "text", "text": '<context>{"screen":"trade"}</context>'},
        {"type": "text", "text": "架空の次の問い"}]


# ---- AC-3: 道具の往復（画面で実行する） ----


def test_tool_use_then_continuation(client, sdk):
    sdk.script = "tool"
    status, evs = client.chat(body([user("架空の問い（道具）")]))
    assert status == 200
    names = [e for e, _ in evs]
    assert names == ["accepted", "progress", "text", "text", "progress", "tool_use", "done"]
    assert dict(evs)["tool_use"] == {"id": "toolu_fake_1", "name": "probe", "input": {"q": "架空の問い"}}
    done = dict(evs)["done"]
    assert done["stop_reason"] == "tool_use"
    assert [b["type"] for b in done["content"]] == ["text", "tool_use"]
    # フックは deny + continue_=False（API は道具を実行しない）
    hr = sdk.hook_results[0]
    assert hr["continue_"] is False and hr["hookSpecificOutput"]["permissionDecision"] == "deny"
    assert client.ledger.user(A)["chatCount"] == 1
    # 続き: done の content と道具の結果を足して送る → 回数に数えない・AI に道具の結果が届く
    sdk.script = "text"
    nxt = [user("架空の問い（道具）"), {"role": "assistant", "content": done["content"]},
           {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_fake_1", "content": '{"n":2}'}]}]
    status, evs2 = client.chat(body(nxt))
    assert status == 200 and evs2[0] == ("accepted", {"counted": False}) and evs2[-1][0] == "done"
    call = sdk.calls[1]
    assert call["prompt"] is None
    assert [e["type"] for e in call["history"]] == ["user", "assistant", "user"]
    assert call["history"][1]["message"]["content"][1]["name"] == "mcp__chat__probe"
    assert call["history"][2]["message"]["content"][0]["tool_use_id"] == "toolu_fake_1"
    assert call["options"].env[RESUME_TURN_ENV] == "1" and call["options"].env[RESUME_PROMPT_ENV] == RESUME_PROMPT
    # 続きでも文脈は最後の本人の文の先頭に 1 つだけ（#305 のレビュー B2）
    assert json.dumps(call["history"], ensure_ascii=False).count("<context>") == 1
    assert call["history"][0]["message"]["content"][0]["text"].startswith("<context>")
    assert client.ledger.user(A)["chatCount"] == 1  # 続きは +0


@pytest.mark.parametrize("script", ["tool_named", "bad_json"])
def test_bad_tool_call_ends_with_error(client, sdk, script):
    sdk.script = script
    status, evs = client.chat()
    assert status == 200 and evs[-1] == ("error", {"code": "bad_tool_input"})
    assert "done" not in [e for e, _ in evs]


def test_tool_input_outside_shape_is_error(client, sdk):
    sdk.script = "tool"
    sdk.tool_input = {"q": 3, "extra": "x"}
    status, evs = client.chat()
    assert evs[-1] == ("error", {"code": "bad_tool_input"})


def test_thinking_block_is_returned_and_accepted_back(client, sdk):
    sdk.script = "thinking"
    status, evs = client.chat()
    assert [e for e, _ in evs][:3] == ["accepted", "progress", "progress"]
    assert evs[1][1] == {"phase": "thinking"}
    content = dict(evs)["done"]["content"]
    assert content[0] == {"type": "thinking", "thinking": "架空の考える過程", "signature": fake_chat_sdk.SIG}
    sdk.script = "text"
    status, _ = client.chat(body([user(), {"role": "assistant", "content": content}, user("次")]))
    assert status == 200
    # 前の発言の考える過程は上流へ送らない（本文と予約額を数往復で使い切らない。レビューの指摘 4）
    assert sdk.calls[1]["history"][1]["message"]["content"] == [
        {"type": "text", "text": "".join(fake_chat_sdk.TEXT_PARTS)}]


def test_thinking_kept_in_tool_loop(client, sdk):
    # 今の発言の道具の往復の途中の AI の発言は、考える過程を変えずに上流へ戻す
    think = {"type": "thinking", "thinking": "架空の考え", "signature": "U0lHLTE="}
    old = {"role": "assistant", "content": [{"type": "thinking", "thinking": "古い", "signature": "T0xE"},
                                            {"type": "text", "text": "前の答え"}]}
    turn = [{"role": "assistant", "content": [think, {"type": "tool_use", "id": "toolu_1", "name": "probe",
                                                       "input": {"q": "x"}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": "{}"}]}]
    status, _ = client.chat(body([user("前"), old, user("今"), *turn]))
    assert status == 200
    hist = sdk.calls[0]["history"]
    assert hist[1]["message"]["content"] == [{"type": "text", "text": "前の答え"}]
    assert hist[3]["message"]["content"][0] == think


# ---- AC-4・AC-15: 同意 ----


def test_consent_required_then_ok(make, sdk, capfd):
    c = make()
    assert c.app.test_client().get(CONSENT, headers=c.h(A)).get_json() == {"version": 3, "consented": False}
    res = c.post()
    assert res.status_code == 403 and res.get_json() == {"error": "consent_required"}
    assert sdk.calls == [] and c.ledger.user(A) is None
    assert c.consent().get_json() == {"version": 3, "consented": True}
    assert c.app.test_client().get(CONSENT, headers=c.h(A)).get_json() == {"version": 3, "consented": True}
    assert c.store.users[A]["settings"][CHAT_SETTINGS_DOC] == {"consentVersion": 3, "consentedAt": NOON_1118}
    status, evs = c.chat()
    assert status == 200 and evs[-1][0] == "done"


@pytest.mark.parametrize("payload", [{"version": 2}, {"version": 4}, {"version": True}, {"version": "3"}, {},
                                     {"version": 3, "x": 1}, [3]])
def test_consent_bad_body_is_400(make, sdk, payload):
    c = make()
    res = c.app.test_client().put(CONSENT, json=payload, headers=c.h(A))
    assert res.status_code == 400 and res.get_json()["error"] == "invalid"
    assert c.app.test_client().get(CONSENT, headers=c.h(A)).get_json()["consented"] is False


def test_old_consent_version_is_not_enough(make, sdk):
    c = make()
    # #305: 送るものが増えて版を 2 に上げた。版 1 の同意では会話できない（AC-10）。#306 で下書きの欄の値が加わり 3 に
    # 上げた。版 2 の同意でも会話できない（#306 の AC-9）
    for old in (0, 1, 2):
        c.store.users.setdefault(A, {}).setdefault("settings", {})[CHAT_SETTINGS_DOC] = {"consentVersion": old}
        assert c.post().status_code == 403


def test_other_users_consent_does_not_count(make, sdk):
    c = make()
    assert c.consent(A).status_code == 200
    res = c.post(uid=B)
    assert res.status_code == 403 and res.get_json() == {"error": "consent_required"} and sdk.calls == []


def test_consent_needs_auth(make, sdk):
    c = make()
    assert c.app.test_client().put(CONSENT, json={"version": 2}).status_code == 401
    assert c.post(uid=None).status_code == 401 and sdk.calls == []


# ---- AC-5: 回数と費用の数え方 ----


def test_new_message_counts_one_and_settles(client, sdk):
    status, _ = client.chat()
    assert status == 200
    assert client.ledger.user(A) == {"chatCount": 1, "microUsd": SETTLED}
    assert client.ledger.spend() == {"chatCount": 1, "microUsd": SETTLED}


def test_continuation_counts_zero_but_money(client, sdk):
    b = body([user(), *tool_turn()])
    status, evs = client.chat(b)
    assert status == 200 and evs[0][1] == {"counted": False}
    assert client.ledger.user(A) == {"chatCount": 0, "microUsd": SETTLED}
    assert client.ledger.spend() == {"chatCount": 0, "microUsd": SETTLED}


def test_count_limit_blocks_new_but_not_continuation(client, sdk):
    client.ledger.seed(A, {"count": 3, "chatCount": 50, "microUsd": 100_000})
    res = client.post()
    assert res.status_code == 429 and res.get_json() == {"error": "chat_limited"} and sdk.calls == []
    status, evs = client.chat(body([user(), *tool_turn()]))
    assert status == 200 and evs[-1][0] == "done"
    assert client.ledger.user(A)["chatCount"] == 50 and client.ledger.user(A)["count"] == 3


def test_chat_count_is_separate_from_reads(client, sdk):
    # #302 の決定: 回数は種類ごと。読み取りの 30 回を使い切っていても会話は送れ、会話は読み取りの回数を増やさない
    client.ledger.seed(A, {"count": 30, "microUsd": 100_000})
    status, evs = client.chat()
    assert status == 200 and evs[-1][0] == "done"
    assert client.ledger.user(A) == {"count": 30, "chatCount": 1, "microUsd": 100_000 + SETTLED}


def test_user_spend_limit_blocks_continuation(client, sdk):
    b = body([user(), *tool_turn()])
    client.ledger.seed(A, {"chatCount": 1, "microUsd": PER_USER_MICRO_USD_DEFAULT - reserve_of(b) + 1})
    res = client.post(b)
    assert res.status_code == 429 and sdk.calls == []


def test_ai_usage_includes_chat(client, sdk):
    # KEEP-2: AI の利用状況は同じ日の文書から。金額には会話の分が入り、回数は読み取りの回数のまま（会話の回数は別の鍵。
    # #302 の決定）
    client.chat()
    got = client.app.test_client().get("/api/ai-usage", headers=client.h(A)).get_json()
    assert got["today"] == {"date": D1118, "count": 0, "microUsd": SETTLED}


def test_upstream_failure_after_send_settles(client, sdk):
    sdk.script = "is_error"
    status, evs = client.chat()
    assert status == 200 and evs[-1] == ("error", {"code": "upstream_rate_limited"})
    assert client.ledger.user(A) == {"chatCount": 1, "microUsd": SETTLED}


def test_raise_keeps_reserve_and_hides_text(client, sdk, capfd):
    sdk.script = "raise"
    sdk.raise_text = "SECRET 送り先の文言"
    capfd.readouterr()
    status, evs = client.chat()
    out, err = capfd.readouterr()
    assert evs[-1] == ("error", {"code": "upstream_unavailable"})
    assert client.ledger.user(A) == {"chatCount": 1, "microUsd": reserve_of(body())}
    assert "SECRET" not in out + err


def test_no_final_is_incomplete(client, sdk):
    sdk.script = "no_final"
    _, evs = client.chat()
    assert evs[-1] == ("error", {"code": "upstream_incomplete"})


# ---- AC-6: AI を呼ばずに断る ----


def _long(n: int) -> str:
    return "あ" * n


BAD_BODIES = [
    ("件数 0", {"messages": []}),
    ("件数 41", {"messages": [user(), ai()] * 20 + [user()]}),
    ("知らない鍵", {"messages": [user()], "extra": 1}),
    ("発言の知らない鍵", {"messages": [{**user(), "name": "x"}]}),
    ("AI から始まる", {"messages": [ai(), user()]}),
    ("最後が AI", {"messages": [user(), ai()]}),
    ("同じ役が続く", {"messages": [user(), user()]}),
    ("本人の文が長い", {"messages": [user(_long(2001))]}),
    ("空白だけ", {"messages": [user("   ")]}),
    ("本人の文 2 つ", {"messages": [{"role": "user", "content": [{"type": "text", "text": "a"},
                                                               {"type": "text", "text": "b"}]}]}),
    ("呼び出しの無い道具の結果", {"messages": [user(), ai(), {"role": "user", "content": [
        {"type": "tool_result", "tool_use_id": "toolu_1", "content": "x"}]}]}),
    ("答えの無い呼び出し", {"messages": [user(), tool_turn()[0], user()]}),
    ("違う ID の結果", {"messages": [user(), tool_turn()[0], {"role": "user", "content": [
        {"type": "tool_result", "tool_use_id": "toolu_9", "content": "x"}]}]}),
    ("登録に無い道具", {"messages": [user(), {"role": "assistant", "content": [
        {"type": "tool_use", "id": "toolu_1", "name": "write_trade", "input": {}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": "x"}]}]}),
    ("道具の入力の誤り", {"messages": [user(), {"role": "assistant", "content": [
        {"type": "tool_use", "id": "toolu_1", "name": "probe", "input": {"q": 1}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": "x"}]}]}),
    ("続きが 5 往復", {"messages": [user(), *tool_turn(1), *tool_turn(2), *tool_turn(3), *tool_turn(4),
                                   *tool_turn(5)]}),
    ("知らない画面", {"messages": [user()], "context": {"screen": "admin"}}),
    ("文脈の知らない鍵", {"messages": [user()], "context": {"screen": "home", "tradeId": "x"}}),
    ("知らない block", {"messages": [{"role": "user", "content": [{"type": "image", "source": {}}]}]}),
]


@pytest.mark.parametrize("name,b", BAD_BODIES, ids=[n for n, _ in BAD_BODIES])
def test_bad_body_is_400_without_calling(client, sdk, name, b):
    res = client.post(b)
    assert res.status_code == 400, name
    got = res.get_json()
    assert got["error"] == "invalid" and set(got["issues"][0]) == {"field", "kind"}
    assert sdk.calls == [] and client.ledger.user(A) is None


def test_four_rounds_is_ok(client, sdk):
    status, _ = client.chat(body([user(), *tool_turn(1), *tool_turn(2), *tool_turn(3), *tool_turn(4)]))
    assert status == 200


@pytest.mark.parametrize("raw,ct,kind", [(b"{", "application/json", "json"), (b"{}", "text/plain", "contentType"),
                                         (b'{"messages":[' + b'"x",' * 30_000 + b'"x"]}', "application/json",
                                          "tooLarge")])
def test_unreadable_body_is_400(client, sdk, raw, ct, kind):
    res = client.post(raw=raw, content_type=ct)
    assert res.status_code == 400 and res.get_json()["issues"] == [{"field": "", "kind": kind}]
    assert sdk.calls == []


def test_concurrency_limit(make, sdk):
    c = make(max_concurrent=2)
    assert c.consent().status_code == 200
    sdk.hold = threading.Event()
    results: list[int] = []

    def one():
        res = c.post()
        res.get_data()
        results.append(res.status_code)

    threads = [threading.Thread(target=one) for _ in range(2)]
    for t in threads:
        t.start()
    deadline = time.monotonic() + 10
    while len(sdk.calls) < 2 and time.monotonic() < deadline:
        time.sleep(0.01)
    res = c.post()
    assert res.status_code == 429 and res.get_json() == {"error": "chat_busy"}
    sdk.hold.set()
    for t in threads:
        t.join(timeout=30)
    assert results == [200, 200] and len(sdk.calls) == 2
    # 終われば戻る
    assert c.post().status_code == 200
    assert c.ledger.user(A)["chatCount"] == 3  # 断った 1 本は数えない


def test_unauthenticated_is_401(make, sdk):
    assert make().post(uid=None).status_code == 401 and sdk.calls == []


def test_unavailable_without_credential(make, sdk):
    c = make(env={"ANTHROPIC_API_KEY": ""})
    res = c.post()
    assert res.status_code == 503 and res.get_json() == {"error": "chat_unavailable"}


def test_bad_limit_env_is_503(make, sdk, capfd):
    c = make(env={USER_USD_VAR: "abc"})
    assert c.consent().status_code == 200
    capfd.readouterr()
    res = c.post()
    _, err = capfd.readouterr()
    assert res.status_code == 503 and res.get_json() == {"error": "chat_unavailable"} and sdk.calls == []
    assert '"var":"LOSS_NOTE_AI_USER_DAILY_USD"' in err and "abc" not in err


def test_parent_credential_env_is_502(client, sdk):
    import os

    os.environ["ANTHROPIC_API_KEY"] = "leftover"
    res = client.post()
    assert res.status_code == 502 and res.get_json() == {"error": "chat_failed"} and sdk.calls == []
    assert client.ledger.user(A) is None


def test_limit_store_failure_is_503(make, sdk):
    store = MemoryStore()
    c = make(store=store)
    assert c.consent().status_code == 200
    store.fail_limits = True
    res = c.post()
    assert res.status_code == 503 and res.get_json() == {"error": "chat_unavailable"} and sdk.calls == []


# ---- AC-7: 同時の要求でも費用の上限を越えて送らない（保存先 2 つ） ----


def test_concurrent_requests_do_not_exceed_user_spend(make_any, sdk):
    c = make_any(max_concurrent=4)
    assert c.consent().status_code == 200
    r = reserve_of(body())
    seeded = PER_USER_MICRO_USD_DEFAULT - r - 1_000  # 予約額 1 回分だけ入る
    c.ledger.seed(A, {"chatCount": 1, "microUsd": seeded})
    sdk.result_usage, sdk.result_cost = None, None  # 精算しない（予約額のまま）
    start = threading.Event()
    codes: list[int] = []
    lock = threading.Lock()

    def one():
        start.wait()
        res = c.post()
        res.get_data()
        with lock:
            codes.append(res.status_code)

    threads = [threading.Thread(target=one) for _ in range(2)]
    for t in threads:
        t.start()
    start.set()
    for t in threads:
        t.join(timeout=60)
    sent = codes.count(200)
    assert len(sdk.calls) == sent <= 1
    assert c.ledger.user(A)["microUsd"] == seeded + sent * r
    assert set(codes) <= {200, 429, 503}
    if isinstance(c.store, MemoryStore):
        assert sent == 1 and codes.count(429) == 1


# ---- AC-9: 締め切り ----


def test_deadline_is_timeout_and_keeps_reserve(make, sdk):
    c = make(deadline_seconds=0.3)
    assert c.consent().status_code == 200
    sdk.script = "hang"
    status, evs = c.chat()
    assert status == 200 and evs[-1] == ("error", {"code": "timeout"})
    assert c.ledger.user(A) == {"chatCount": 1, "microUsd": reserve_of(body())}
    deadline = time.monotonic() + 5
    while sdk.cleaned == 0 and time.monotonic() < deadline:
        time.sleep(0.01)
    assert sdk.cleaned == 1  # 取り消しで SDK の後始末が走った


# ---- AC-10: 会話の本文・道具の入出力はログにも保存先にも出ない ----


def test_no_conversation_text_in_logs_or_store(make_any, sdk, capfd):
    c = make_any()
    assert c.consent().status_code == 200
    sdk.text_parts = (MARK_AI,)
    sdk.script = "tool"
    sdk.tool_input = {"q": MARK_TOOL}
    capfd.readouterr()
    status, evs = c.chat(body([user(MARK_USER)]))
    assert status == 200
    done = dict(evs)["done"]
    sdk.script = "text"
    nxt = [user(MARK_USER), {"role": "assistant", "content": done["content"]},
           {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_fake_1", "content": MARK_TOOL}]}]
    assert c.chat(body(nxt))[0] == 200
    out, err = capfd.readouterr()
    dump = c.ledger.dump(A)
    for mark in (MARK_USER, MARK_AI, MARK_TOOL, A):
        assert mark not in out and mark not in err
    for mark in (MARK_USER, MARK_AI, MARK_TOOL):
        assert mark not in dump
    lines = [json.loads(ln) for ln in err.splitlines() if ln.startswith("{") and '"event":"chat"' in ln]
    assert [ln["reason"] for ln in lines] == ["ok", "ok"]
    assert lines[0]["turn"] == "new" and lines[1]["turn"] == "continue"
    assert lines[0]["chars"] == len(MARK_USER) and lines[0]["tool_uses"] == 1 and lines[0]["stop"] == "tool_use"
    assert set(lines[0]) <= {"event", "reason", "ms", "turn", "messages", "chars", "rounds", "tool_uses", "stop",
                             "accepted_ms", "spawn_ms", "first_text_ms", "limit_ms", "token_ms", "read_ms",
                             "settled", "exc", "doc_reads", "doc_calls", "doc_bytes"}


# ---- AC-11: 子の環境の資格情報は選んだ方式の変数だけ（偽の SDK の重ね方） ----

FED = {"ANTHROPIC_FEDERATION_RULE_ID": "fdrl_example",
       "ANTHROPIC_ORGANIZATION_ID": "00000000-0000-0000-0000-000000000001"}
ALL_CREDS = {"ANTHROPIC_API_KEY": "KEY-x", "CLAUDE_CODE_OAUTH_TOKEN": "TOK-x", **FED,
             "ANTHROPIC_AUTH_TOKEN": "AUTH-x", "ANTHROPIC_BASE_URL": "http://elsewhere.example"}
CLI_SETTINGS = {"CLAUDE_CONFIG_DIR", "CLAUDE_CODE_TMPDIR", "CLAUDE_CODE_MAX_RETRIES",
                "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
                agent_reader.MAX_OUTPUT_ENV}


@pytest.mark.parametrize("method,names", [
    ("api_key", {"ANTHROPIC_API_KEY"}),
    ("oauth_token", {"CLAUDE_CODE_OAUTH_TOKEN"}),
    ("federation", set(FED) | {"ANTHROPIC_IDENTITY_TOKEN_FILE"}),
])
def test_child_env_has_only_method_credentials(make, sdk, monkeypatch, method, names):
    import os

    from loss_note_api import identity_token

    # 親（API のプロセス）に全方式の資格情報があっても、入口（create_app）が外し、子には選んだ方式だけ
    for k, v in ALL_CREDS.items():
        os.environ[k] = v
    monkeypatch.setattr(identity_token, "fetch_gcp_identity_token", lambda: "eyJ.fake.token")
    c = make(env={**ALL_CREDS, "STATEMENT_READ_CREDENTIAL": method})
    agent_reader.scrub_process_env()  # 入口（create_app に env を渡さない起動）と同じく外す
    assert c.consent().status_code == 200
    status, evs = c.chat()
    assert status == 200, evs
    env = sdk.calls[0]["child_env"]
    creds = {k for k in env if agent_reader.is_credential_name(k)} - CLI_SETTINGS
    assert creds == names
    assert all(env[k] for k in names)


def test_federation_token_failure_is_502_not_counted(make, sdk, monkeypatch):
    from loss_note_api import identity_token

    def broken():
        raise RuntimeError("SECRET メタデータ サーバーの文言")

    monkeypatch.setattr(identity_token, "fetch_gcp_identity_token", broken)
    c = make(env={**FED, "STATEMENT_READ_CREDENTIAL": "federation"})
    assert c.consent().status_code == 200
    res = c.post()
    assert res.status_code == 502 and res.get_json() == {"error": "chat_failed"} and sdk.calls == []
    assert c.ledger.user(A) is None


# ---- 予約額（AC-8 の入口の側） ----


def test_reserve_is_counted_from_body(client, sdk):
    sdk.result_usage, sdk.result_cost = None, None
    b = body([user(_long(2000))])
    status, _ = client.chat(b)
    assert status == 200
    assert client.ledger.user(A) == {"chatCount": 1, "microUsd": reserve_of(b)}
    assert reserve_of(b) <= app_settings.APP_CHAT_RESERVE_CEILING_MICRO_USD


def test_bypass_skips_user_limits(make, sdk):
    from loss_note_api.read_limits import BYPASS_EMAILS_VAR

    c = make(env={BYPASS_EMAILS_VAR: "fictional.chat.bypass@example.com"})
    assert c.consent().status_code == 200
    c.ledger.seed(A, {"chatCount": 50, "microUsd": PER_USER_MICRO_USD_DEFAULT})
    res = c.post(email="fictional.chat.bypass@example.com", email_verified=True)
    assert res.status_code == 200


# ---- #304: 文書の道具 read_doc（AC-3・AC-5）----


def test_read_doc_runs_in_api_and_is_hidden(client, sdk, capfd):
    """例 #6: read_doc は API の中で節を返し、SSE は progress tool だけ（tool_use なし）・done は答えの文だけ。ログは
    読んだ回数とバイト数だけで、節の ID・本文は出さない"""
    capfd.readouterr()
    sdk.script = "doc"
    status, evs = client.chat(body([user("LC とは何ですか")]))
    assert status == 200
    names = [n for n, _ in evs]
    assert ("progress", {"phase": "tool"}) in evs and "tool_use" not in names
    assert names[-1] == "done"
    assert evs[-1][1]["content"] == [{"type": "text", "text": "".join(fake_chat_sdk.TEXT_PARTS)}]
    assert sdk.hook_results[0]["hookSpecificOutput"]["permissionDecision"] == "allow"
    text = sdk.doc_results[0]["content"][0]["text"]
    assert text.startswith("[用語集 lc「LC」]") and "is_error" not in sdk.doc_results[0]
    opts = sdk.calls[0]["options"]
    assert set(opts.mcp_servers) == {"chat", "docs"}
    assert opts.max_turns == app_settings.APP_CHAT_MAX_TURNS == 2
    _out, err = capfd.readouterr()
    line = next(json.loads(ln) for ln in err.splitlines() if '"event":"chat"' in ln)
    assert line["doc_reads"] == 1 and line["doc_calls"] == 1 and line["doc_bytes"] == len(text.encode())
    body_line = text.splitlines()[2]
    assert body_line and body_line not in err and "「LC」" not in err and '"lc"' not in err


def test_read_doc_bad_input_is_fixed_error(client, sdk):
    sdk.script = "doc"
    sdk.doc_input = {"reads": [{"file": "guide", "section": "../../etc/passwd"}]}
    status, evs = client.chat(body())
    assert status == 200 and evs[-1][0] == "done"
    assert sdk.doc_results[0] == {"content": [{"type": "text", "text": chat_docs.ERR_SECTION}], "is_error": True}


def test_docs_unavailable_has_no_toc_and_no_tool(make, sdk, tmp_path, capfd):
    """例 #7: 文書の置き場が読めない起動は、指示に目次が無く道具も無い。会話は答える。起動のログは unavailable"""
    capfd.readouterr()
    c = make(env={chat.DOCS_DIR_ENV: str(tmp_path / "none")})
    _out, err = capfd.readouterr()
    assert '"event":"chat_docs","docs":"unavailable"' in err and str(tmp_path) not in err
    assert c.consent().status_code == 200
    sdk.script = "doc"
    status, evs = c.chat(body())
    assert status == 200 and evs[-1][0] == "done"
    opts = sdk.calls[0]["options"]
    assert opts.system_prompt == chat_request.SYSTEM_PROMPT
    assert "docs" not in (getattr(opts, "mcp_servers", None) or {})
    # 文書の無い送り口のフックは read_doc もほかの道具と同じく止める
    assert sdk.hook_results[0]["continue_"] is False and sdk.doc_results == []


def test_docs_from_env_reads_the_dir(tmp_path):
    assert chat.docs_from_env({}) is not None  # リポジトリの docs/user-guide
    for f in chat_docs.FILES:
        src = chat.REPO_DOCS_DIR / f.name
        (tmp_path / f.name).write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
    assert chat.docs_from_env({chat.DOCS_DIR_ENV: str(tmp_path)}) is not None
