"""約定の履歴の読み取りの入口 POST /api/fill-reads（Issue #364 の KEEP-7・AC-12・AC-13 の API の側）。

実際の AI は呼ばない（偽の claude_agent_sdk）。画像は合成のバイト列、銘柄・価格はすべて架空。上限は保存先 2 つ
（記憶 / エミュレーターの Firestore）で回す。
"""

import copy
import json
from datetime import UTC, datetime

import pytest
from helpers import fake_agent_sdk
from helpers.charts import png
from helpers.emulator import PROJECT, clear_firestore, emulator_hosts, require_emulator
from helpers.memory_store import MemoryStore
from helpers.tokens import unsigned_token
from statement_read import app_settings, fill_history, pricing

from loss_note_api.app import create_app
from loss_note_api.read_limits import BYPASS_EMAILS_VAR, USER_USD_VAR, ReadLimits
from loss_note_api.runtime import AUTH_EMULATOR, FIRESTORE_EMULATOR
from loss_note_api.store import READ_DAYS, READ_SPEND, FirestoreStore

A = "fillReaderA"
PATH = "/api/fill-reads"
STATEMENT_PATH = "/api/statement-reads"
CHART_PATH = "/api/chart-reads"
CRED_MARKER = "CRED-MARKER-約定の資格情報-7c21"
# 書かれた銘柄の名前の目印（許した文字だけ。ログに出ないこと）
SYMBOL_MARKER = "架空先物QZX"
NOON_1201 = int(datetime(2026, 12, 1, 3, 0, tzinfo=UTC).timestamp() * 1000)  # 日本時間 12-01 の 12:00
D1201 = "2026-12-01"
LIMITS = ReadLimits(per_user=30, daily_micro_usd=2_000_000, reserve_micro_usd=50_000,
                    chart_reserve_micro_usd=20_000)
IMAGE = png(1200, 1600, size=30_000)


def fill(**kw) -> dict:
    base = {"symbol": "先物A", "action": "open", "side_written": "buy", "time": "2026-12-01T10:00",
            "time_zone": "JST", "price": 100.0, "qty": 100, "fees": None, "pnl": None, "pnl_currency": "JPY",
            "order_type": "unknown", "form": "fill"}
    base.update(kw)
    return base


def fills(*rows, kind="fills", truncated=False) -> dict:
    return {"kind": kind, "truncated": truncated, "rows": list(rows)}


def _hosts() -> tuple[str, str]:
    return emulator_hosts() or ("127.0.0.1:9099", "127.0.0.1:8080")


def base_env(**extra) -> dict:
    auth_host, fs_host = _hosts()
    return {AUTH_EMULATOR: auth_host, FIRESTORE_EMULATOR: fs_host, "GOOGLE_CLOUD_PROJECT": PROJECT, **extra}


class FixedClock:
    def __init__(self, now: int):
        self.now = now

    def __call__(self) -> int:
        return self.now


class Client:
    def __init__(self, app, store):
        self.app = app
        self.store = store

    def post(self, data: bytes, path: str = PATH, uid: str | None = A, content_type: str = "image/png", **kw):
        h = {}
        if uid is not None:
            h["Authorization"] = f"Bearer {unsigned_token(uid, PROJECT, exp_offset=10**9, **kw)}"
        return self.app.test_client().post(path, data=data, headers=h, content_type=content_type)


@pytest.fixture
def sdk(monkeypatch):
    fake = fake_agent_sdk.install(monkeypatch)
    fake.tool_input = fills(fill())
    return fake


@pytest.fixture
def make_client(monkeypatch):
    auth_host, fs_host = _hosts()
    monkeypatch.setenv(AUTH_EMULATOR, auth_host)
    monkeypatch.setenv(FIRESTORE_EMULATOR, fs_host)

    def make(env=None, store=None, limits: ReadLimits | None = LIMITS):
        store = store or MemoryStore()
        env = base_env(ANTHROPIC_API_KEY=CRED_MARKER) if env is None else env
        app = create_app(env, store=store, clock=FixedClock(NOON_1201), read_limits=limits)
        return Client(app, store)

    return make


@pytest.fixture
def client(make_client):
    return make_client()


# ---- 応答の形 ----


def test_response_rows(client, sdk):
    sdk.tool_input = fills(
        fill(),
        fill(action="close", side_written="sell", time="2026-12-01T11:00", price=99.5, pnl=-50, fees=[10]),
    )
    res = client.post(IMAGE)
    assert res.status_code == 200
    body = res.get_json()
    assert set(body) == {"kind", "truncated", "rows"}
    assert body["kind"] == "fills" and body["truncated"] is False
    first, second = body["rows"]
    assert first["action"] == "open" and first["side"] == "L" and first["price"] == 100.0
    assert first["time"]["jst"] == "2026-12-01T10:00"
    assert second["side"] == "L" and second["pnl"] == -50 and second["feesTotal"] == 10


def test_gmt_rows_are_jst(client, sdk):
    # 例 E17: GMT 01:00 / 02:00 → 日本時間 10:00 / 11:00
    sdk.tool_input = fills(fill(time="2026-12-01T01:00", time_zone="GMT"),
                           fill(action="close", side_written="sell", time="2026-12-01T02:00", time_zone="GMT"))
    rows = client.post(IMAGE).get_json()["rows"]
    assert [r["time"]["jst"] for r in rows] == ["2026-12-01T10:00", "2026-12-01T11:00"]


def test_option_rows_have_option_fields(client, sdk):
    # #377 の AC-1: オプションの約定の行にだけ option（原資産・限月・P / C・行使価格）。
    # 年の無い限月は約定の日本時間の日から補う。先物の行の鍵の集合は #364 のまま。値は架空
    opt = {"underlying": "XYZOP", "expiry_year": None, "expiry_month": 1, "put_call": "put", "strike": 36000}
    sdk.tool_input = fills(
        fill(),
        fill(symbol="XYZOP 1月 P36000", side_written="sell", form="option", price=120, qty=2, option=opt),
        fill(symbol="XYZOP 1月 P36000", action="close", side_written="buy", form="option", price=0, qty=2,
             time="2026-12-10T14:00", option=opt),
    )
    res = client.post(IMAGE)
    assert res.status_code == 200
    fut, opened, closed = res.get_json()["rows"]
    assert "option" not in fut
    assert opened["option"] == {"underlying": "XYZOP", "expiry": "2027-01", "expiryYearInferred": True,
                                "putCall": "put", "strike": 36000}
    assert opened["side"] == "S" and opened["price"] == 120
    # 決済買 = 売りの足を閉じる（建玉の向き S）。プレミアム 0 を受ける
    assert closed["side"] == "S" and closed["price"] == 0 and closed["option"]["expiry"] == "2027-01"


def test_not_fills(client, sdk):
    sdk.tool_input = fills(fill(), kind="not_fills")
    assert client.post(IMAGE).get_json() == {"kind": "notFills", "truncated": False, "rows": []}


def test_truncated_is_passed(client, sdk):
    sdk.tool_input = fills(*[fill()] * fill_history.MAX_ROWS, truncated=True)
    body = client.post(IMAGE).get_json()
    assert body["truncated"] is True and len(body["rows"]) == fill_history.MAX_ROWS


def test_request_uses_fill_task(client, sdk):
    client.post(IMAGE)
    call = sdk.calls[0]
    opts = call["options"]
    assert opts.system_prompt is fill_history.FILL_SYSTEM
    assert [t.name for t in opts.mcp_servers["eval"]["tools"]] == [fill_history.TOOL_NAME]
    content = call["message"]["message"]["content"]
    assert content[1]["text"] == fill_history.FILL_USER_TEXT
    assert opts.tools == [] and opts.setting_sources == [] and opts.max_turns == 1
    assert opts.env["CLAUDE_CODE_MAX_OUTPUT_TOKENS"] == str(app_settings.APP_FILLS_MAX_OUTPUT_TOKENS)


@pytest.mark.parametrize(
    "script,tool_input",
    [("tool", {**fills(fill()), "issuer": "架空証券"}), ("tool", fills(*[fill()] * 31)),
     ("tool", fills(fill(time="2026-02-30T10:00"))), ("text", None)],
    ids=["未知の鍵", "31 行", "暦にない日時", "ツールを呼ばない"],
)
def test_invalid_result_is_502(client, sdk, script, tool_input):
    sdk.script, sdk.tool_input = script, tool_input
    res = client.post(IMAGE)
    assert res.status_code == 502 and res.get_json() == {"error": "read_invalid_result"}


# ---- 失敗の符号は明細と同じ ----


def test_unauthenticated_is_401(client, sdk):
    res = client.post(IMAGE, uid=None)
    assert res.status_code == 401 and sdk.calls == []


@pytest.mark.parametrize(
    "data,ct,reason",
    [(png(2001, 900, size=10_000), "image/png", "dimensions"), (png(800, 600, size=500_001), "image/png", "bytes"),
     (b"GIF89a" + b"\x00" * 64, "image/gif", "format")],
)
def test_image_limits_without_calling(client, sdk, data, ct, reason):
    res = client.post(data, content_type=ct)
    assert res.status_code == 400 and res.get_json() == {"error": "image_rejected", "reason": reason}
    assert sdk.calls == [] and client.store.read_days == {}


def test_unavailable_without_credential(make_client, sdk):
    c = make_client(env=base_env())
    res = c.post(IMAGE)
    assert res.status_code == 503 and res.get_json() == {"error": "read_unavailable"} and sdk.calls == []


def test_unavailable_when_unconfigured(sdk):
    res = create_app({}).test_client().post(PATH, data=IMAGE, content_type="image/png")
    assert res.status_code == 503 and res.get_json() == {"error": "unavailable"} and sdk.calls == []


@pytest.mark.parametrize("script", ["raise", "is_error", "no_result"])
def test_upstream_failure_is_read_failed(client, sdk, script):
    sdk.script = script
    res = client.post(IMAGE)
    assert res.status_code == 502 and res.get_json() == {"error": "read_failed"}


def test_bad_limit_env_is_503(make_client, sdk, capfd):
    store = MemoryStore()
    c = make_client(env=base_env(ANTHROPIC_API_KEY=CRED_MARKER, **{USER_USD_VAR: "abc"}), store=store, limits=None)
    res = c.post(IMAGE)
    assert res.status_code == 503 and sdk.calls == [] and store.read_days == {}


# ---- KEEP-7: 明細の読み取りと同じ財布・同じ予約額 ----


class Ledger:
    def __init__(self, store):
        self.store = store

    def seed_count(self, uid: str, day: str, count: int, micro: int = 0) -> None:
        doc = {"count": count, "microUsd": micro}
        if isinstance(self.store, MemoryStore):
            self.store.read_days.setdefault(uid, {})[day] = doc
            return
        self.store._db().collection("users").document(uid).collection(READ_DAYS).document(day).set(doc)

    def doc(self, uid: str, day: str) -> dict:
        if isinstance(self.store, MemoryStore):
            return self.store.read_days.get(uid, {}).get(day, {})
        snap = self.store._db().collection("users").document(uid).collection(READ_DAYS).document(day).get()
        return (snap.to_dict() or {}) if snap.exists else {}

    def spend(self, day: str) -> dict:
        if isinstance(self.store, MemoryStore):
            return self.store.spend.get(day, {})
        snap = self.store._db().collection(READ_SPEND).document(day).get()
        return snap.to_dict() if snap.exists else {}


@pytest.fixture
def wallet(store_kind, make_client):
    if store_kind == "firestore":
        _auth, fs_host = require_emulator()
        clear_firestore(fs_host)
        store = FirestoreStore(PROJECT)
    else:
        store = MemoryStore()
    return make_client(store=store), Ledger(store)


def test_one_image_counts_as_one_read(wallet, sdk):
    c, ledger = wallet
    assert c.post(IMAGE).status_code == 200
    assert ledger.doc(A, D1201)["count"] == 1
    sdk.tool_input = {"kind": "statement", "issuer": None, "rows": []}
    assert c.post(IMAGE, path=STATEMENT_PATH).status_code == 200
    assert ledger.doc(A, D1201)["count"] == 2
    assert ledger.spend(D1201)["count"] == 2


@pytest.mark.parametrize("path", [PATH, STATEMENT_PATH, CHART_PATH], ids=["約定の履歴", "明細", "チャート"])
def test_after_limit_no_ai_call(wallet, sdk, path):
    # 30 回の後は約定の履歴も明細もチャートも 429・AI を呼ばない（同じ財布）
    c, ledger = wallet
    ledger.seed_count(A, D1201, 30)
    res = c.post(IMAGE, path=path)
    assert res.status_code == 429 and res.get_json() == {"error": "read_limited"}
    assert sdk.calls == [] and ledger.doc(A, D1201)["count"] == 30


def test_reserve_is_statement_reserve(make_client, sdk):
    # 予約額 = 明細の予約額（50,000）で判定する: 計上額 + 50,000 が 2.00 USD を超えれば 429、ちょうどなら送る
    store = MemoryStore()
    c = make_client(store=store)
    store.spend[D1201] = {"count": 5, "microUsd": 2_000_000 - 49_999}
    assert c.post(IMAGE).status_code == 429 and sdk.calls == []
    store.spend[D1201] = {"count": 5, "microUsd": 2_000_000 - 50_000}
    assert c.post(IMAGE).status_code == 200


def test_real_reserve_bounds_fill_cost():
    # 本物の値: 約定の履歴の 1 回の費用の上界 ≤ 明細の予約額（予約額は明細と同じ値で数える）
    real = ReadLimits()
    fills_bound = pricing.reserve_micro_usd(app_settings.APP_MODEL, app_settings.APP_FILLS_MAX_OUTPUT_TOKENS,
                                            fill_history.FILL_TASK)
    assert fills_bound <= real.reserve_micro_usd


BYPASS = "fictional.fill.bypass@example.com"


@pytest.mark.parametrize("email,status", [(BYPASS, 200), ("fictional.fill.normal@example.com", 429)])
def test_bypass_skips_user_limits(make_client, sdk, email, status):
    store = MemoryStore()
    c = make_client(env=base_env(ANTHROPIC_API_KEY=CRED_MARKER, **{BYPASS_EMAILS_VAR: BYPASS}), store=store,
                    limits=None)
    store.read_days[A] = {D1201: {"count": 30, "microUsd": 0}}
    assert c.post(IMAGE, email=email, email_verified=True).status_code == status


# ---- 保存しない・ログに値を出さない ----


def test_nothing_saved_and_log_has_counts_only(make_client, sdk, capfd):
    store = MemoryStore()
    c = make_client(store=store)
    users_before = copy.deepcopy(store.users)
    sdk.tool_input = fills(fill(symbol=SYMBOL_MARKER, price=123.25), fill(symbol=SYMBOL_MARKER))
    res = c.post(IMAGE)
    assert res.status_code == 200
    assert store.users == users_before
    _out, err = capfd.readouterr()
    lines = [json.loads(ln) for ln in err.splitlines() if ln.startswith("{")]
    reads = [ln for ln in lines if ln.get("event") == "fill_read"]
    assert [(ln["reason"], ln["rows"], ln["cli"]) for ln in reads] == [("ok", 2, "cold")]
    assert SYMBOL_MARKER not in err and "123.25" not in err and CRED_MARKER not in err
