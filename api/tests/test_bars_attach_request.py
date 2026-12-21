"""足を付ける道具（#366）が足の依頼の印（#404 の PR-C・設計書 C122・ADR-0035 の追記）のある取引も拾い、付けられなかった
理由を印に書く。

AC-7（対象・数え・明示の指定・取得の頼みの並び）・AC-8（印を消す・理由を書く・書かない場面・検算）・KEEP-5（書くのは
印と更新の時刻だけ）・切り戻しで印を戻す（D9）・リハーサルに写す取引（D11）。純関数の節と、保存先 2 つ（記憶 /
エミュレーターの Firestore）で同じテストを回す節と、CLI の節（記憶の保存先）。値・時刻・記号はすべて架空
（日時は日本時間）。
"""

import copy
import json
import random

import pytest
from helpers.bars import jst, stored_bars
from helpers.memory_store import MemoryStore
from helpers.ohlcv import CFD_USD, NIKKEI_FUTURE, NIKKEI_OPTION, continuous, page, pending_doc

from loss_note_api import bars, bars_request, bars_write
from loss_note_api.bars_attach import REASONS, attach, plan
from loss_note_api.bars_attach import __main__ as cli

A = "attachReqUserA"
SYM = "OSE:NK225MH2027"
SYM_FEB = "OSE:NK225MG2027"  # 足の限月 2027-02 の mini
M5 = 5 * 60_000
ENTRY = jst(2027, 1, 25, 10, 5)
EXIT = jst(2027, 1, 25, 11, 20)
RUN_AT = jst(2027, 2, 1, 9, 0)
KEY = bars_request.KEY
EMU_ENV = {"FIRESTORE_EMULATOR_HOST": "127.0.0.1:1", "GOOGLE_CLOUD_PROJECT": "demo-example"}


class Clock:
    def __init__(self):
        self.now = RUN_AT

    def __call__(self) -> int:
        self.now += 1
        return self.now


def fixed_clock() -> int:
    return RUN_AT


def rows_of(seed: int = 7) -> list[dict]:
    # 架空の足は 49,980〜50,000 の間（イン 50,000・決済 49,990 はその 0.1% の内側）
    return continuous(ENTRY - 300 * M5, "5m", 500, seed=seed, lo=49_980, hi=50_000)


def groups(symbol: str = SYM, currency: str = "JPY") -> dict:
    return plan.build_groups([page(symbol, "5m", rows_of(), RUN_AT, currency=currency)])


# ── 純関数 ──


def doc_of(*, pending: bool = True, mark: dict | None = None, has_bars: bool = False, time: bool = True) -> dict:
    entry = {"price": 50_000, "quantity": 1}
    if time:
        entry["time"] = ENTRY
    doc = pending_doc(NIKKEI_FUTURE, [entry], {"time": EXIT, "price": 49_990}, contractMonth="2027-03")
    if not pending:
        doc["record"].pop("pendingReview")
    if mark is not None:
        doc[KEY] = copy.deepcopy(mark)
    if has_bars:
        doc[bars.KEY] = {"timeframe": "5m", "count": 1, "firstTime": ENTRY, "lastTime": ENTRY}
    return doc


OPEN = {"requestedAt": jst(2027, 1, 30, 9)}
FAILED = {"requestedAt": jst(2027, 1, 30, 9), "failure": {"reason": "priceMismatch", "at": jst(2027, 1, 31, 9)}}


def test_kind_and_failure_of():
    assert bars_request.kind_of({}) is None
    assert bars_request.kind_of({KEY: "x"}) is None  # 形が崩れた印は印なしとみなす
    assert bars_request.kind_of({KEY: OPEN}) == "open"
    assert bars_request.kind_of({KEY: FAILED}) == "failed"
    got = bars_request.failure_of(FAILED, "noBars", 123)
    assert got == {"requestedAt": FAILED["requestedAt"], "failure": {"reason": "noBars", "at": 123}}
    for bad in ("changedSinceRead", "other"):
        with pytest.raises(ValueError):
            bars_request.failure_of(OPEN, bad, 1)


def test_tool_reasons_match_request_failures():
    # 道具の理由から changedSinceRead（書かない理由）を除いた並び = 印に書ける理由（PR-A の FAILURE_REASONS）
    assert tuple(r for r in REASONS if r != "changedSinceRead") == bars_request.FAILURE_REASONS


def test_targets_answered_without_request_excluded():
    """E13: 印も要約も無い答えのある取引は今どおり対象外"""
    got = plan.targets([("T1", doc_of(pending=False))])
    assert got.items == [] and got.excluded["answered"] == 1
    assert (got.requested, got.retried, got.failed, got.requests) == (0, 0, 0, frozenset())


def test_targets_counts_requests_e14():
    """E14: 振り返り待ち 3 件（印なし）+ 答えのある取引 2 件（印あり）→ 対象 5・依頼 2 が先"""
    trades = [(f"P{i}", doc_of()) for i in range(3)]
    trades.insert(1, ("R1", doc_of(pending=False, mark=OPEN)))
    trades.append(("R2", doc_of(pending=False, mark=OPEN)))
    got = plan.targets(trades)
    assert len(got.items) == 5 and (got.requested, got.retried, got.failed) == (2, 0, 0)
    assert [t for t, _ in got.items] == ["R1", "R2", "P0", "P1", "P2"]
    assert got.requests == {"R1", "R2"}
    assert got.excluded == {"answered": 0, "hasBars": 0, "noEntryTime": 0}


@pytest.mark.parametrize("pending", [False, True], ids=["answered", "pending"])
def test_targets_failed_request_excluded_e8(pending):
    """E8: 理由のある依頼は、振り返り待ちでも明示の指定までは対象にしない（D1）"""
    got = plan.targets([("R1", doc_of(pending=pending, mark=FAILED))])
    assert got.items == [] and got.failed == 1 and got.requested == 0
    assert sum(got.excluded.values()) == 0


def test_targets_retry_failed():
    trades = [("R1", doc_of(pending=False, mark=FAILED)), ("R2", doc_of(pending=False, mark=OPEN))]
    got = plan.targets(trades, retry_failed=True)
    assert [t for t, _ in got.items] == ["R1", "R2"] and (got.requested, got.retried, got.failed) == (2, 1, 0)


def test_targets_request_with_bars_or_no_time():
    trades = [("R1", doc_of(pending=False, mark=OPEN, has_bars=True)), ("R2", doc_of(pending=False, mark=OPEN,
                                                                                         time=False))]  # fmt: skip
    got = plan.targets(trades)
    assert got.items == [] and got.excluded == {"answered": 0, "hasBars": 1, "noEntryTime": 1}
    got = plan.targets(trades, replace=frozenset({"R1"}))
    assert [t for t, _ in got.items] == ["R1"] and got.requested == 1


def _old_targets(trades, replace):
    """#366 の対象の分け方（印の無い取引の参照）"""
    items, ex = [], {"answered": 0, "hasBars": 0, "noEntryTime": 0}
    for tid, doc in trades:
        record = doc.get("record") or {}
        if record.get("pendingReview") is not True:
            ex["answered"] += 1
        elif doc.get(bars.KEY) and tid not in replace:
            ex["hasBars"] += 1
        elif bars.first_entry_time(record) is None:
            ex["noEntryTime"] += 1
        else:
            items.append((tid, doc))
    return items, ex


def test_targets_property():
    """性質: 印の無い取引だけなら今と同じ（指定によらない）。印が混ざっても件数の和が入力と同じ・依頼が先"""
    rng = random.Random(404)
    for _ in range(200):
        n = rng.randint(0, 12)
        plain = [(f"T{i}", doc_of(pending=rng.random() < 0.6, has_bars=rng.random() < 0.3, time=rng.random() < 0.8))
                 for i in range(n)]  # fmt: skip
        replace = frozenset(t for t, _ in plain if rng.random() < 0.3)
        for retry in (False, True):
            got = plan.targets(plain, replace, retry)
            assert (got.items, got.excluded) == _old_targets(plain, replace)
            assert (got.requested, got.failed, got.requests) == (0, 0, frozenset())
        mixed = [(t, {**d, KEY: rng.choice([OPEN, FAILED, "broken"])} if rng.random() < 0.5 else d) for t, d in plain]
        for retry in (False, True):
            got = plan.targets(mixed, replace, retry)
            assert len(got.items) + sum(got.excluded.values()) + got.failed == len(mixed)
            assert got.requests <= {t for t, _ in got.items} and got.retried <= got.requested
            assert {t for t, _ in got.items[:got.requested]} == got.requests
            if retry:
                assert got.failed == 0


def test_requests_put_request_groups_first():
    """依頼の取引を含む (記号, 時間足) の頼みを先に（記号の字の順では後になる記号で組む）。集合は同じ"""
    a = ("P1", doc_of())
    z = ("R1", doc_of(pending=False, mark=OPEN))
    res = {"P1": plan.Resolution("AAA:IDX1", "5m", "fetch"), "R1": plan.Resolution("ZZZ:CFD1", "5m", "fetch")}
    base = plan.requests([a, z], res)
    assert [r["symbol"] for r in base] == ["AAA:IDX1", "ZZZ:CFD1"]
    assert plan.requests([a, z], res, frozenset()) == base
    first = plan.requests([a, z], res, frozenset({"R1"}))
    assert [r["symbol"] for r in first] == ["ZZZ:CFD1", "AAA:IDX1"]
    key = lambda r: json.dumps(r, sort_keys=True)  # noqa: E731
    assert sorted(map(key, first)) == sorted(map(key, base))


def test_source_trades():
    """D11: リハーサルに写すのは範囲の振り返り待ち ∪ 依頼の印のある取引（決済の日・理由によらない）"""
    lo, hi = jst(2027, 1, 1), jst(2027, 2, 1)
    old = doc_of(pending=False, mark=FAILED)
    old["record"]["exit"]["time"] = jst(2026, 6, 1)
    trades = [("P1", doc_of()), ("A1", doc_of(pending=False)), ("R1", doc_of(pending=False, mark=OPEN)),
              ("R2", old)]  # fmt: skip
    picked, asked = cli.source_trades(trades, lo, hi)
    assert set(picked) == {"P1", "R1", "R2"} and asked == 2


# ── 保存先 2 つ ──


def pending_body(iid: str, price: int = 50_000) -> dict:
    return {"status": "closed", "source": "statement", "pendingReview": True, "instrumentId": iid, "side": "L",
            "contractMonth": "2027-03", "lcBasis": "chart", "stopOrderPlaced": "unanswered",
            "entries": [{"price": price, "quantity": 1, "time": ENTRY}],
            "exit": {"time": EXIT, "price": price - 10, "orderType": "unknown", "reason": "other",
                     "gapSlip": "unanswered"},
            "statementPnlYen": -10_000, "fees": []}  # fmt: skip


def answer_body(iid: str, price: int = 50_000) -> dict:
    body = pending_body(iid, price)
    body.update({"pendingReview": False, "lc": price - 50, "brokenCondition": "架空の崩れの条件",
                 "lcDecidedBeforeEntry": True, "lcMove": {"kind": "none"}, "timeframeChange": "none"})  # fmt: skip
    return body


def created(res) -> str:
    assert res.status_code == 201, res.get_json()
    return res.get_json()["id"]


def iid_of(api, inst: dict) -> str:
    found = [i["id"] for i in api.get("/api/instruments", A).get_json()["items"] if i["name"] == inst["name"]]
    return found[0] if found else api.instrument(A, **inst)["id"]


def make_pending(api, price: int = 50_000, inst: dict = NIKKEI_FUTURE) -> str:
    return created(api.post("/api/trades", A, pending_body(iid_of(api, inst), price)))


def make_answered(api, price: int = 50_000, inst: dict = NIKKEI_FUTURE, *, request: bool = True) -> str:
    """答えのある取引（振り返り待ちに答えの PUT で答えを入れる）。request = 依頼を出す"""
    iid = iid_of(api, inst)
    tid = created(api.post("/api/trades", A, pending_body(iid, price)))
    res = api.put(f"/api/trades/{tid}?expect=pending", A, answer_body(iid, price))
    assert res.status_code == 200, res.get_json()
    if request:
        assert api.put(f"/api/trades/{tid}/bars-request", A).status_code == 200
    return tid


def make_option(api) -> str:
    """答えのある日経 225 のオプションのポジション（足 2 本・限月 2027-02）。原資産の価格は足の外（30,000）"""
    iid = iid_of(api, NIKKEI_OPTION)
    legs = [{"id": "l1", "optionType": "P", "contractMonth": "2027-02", "strike": 29_000, "side": "buy", "quantity": 1,
             "entry": {"price": 100, "time": ENTRY}, "exit": {"price": 150, "time": EXIT, "kind": "closed"}},
            {"id": "l2", "optionType": "P", "contractMonth": "2027-02", "strike": 28_000, "side": "sell", "quantity": 1,
             "entry": {"price": 40, "time": ENTRY}, "exit": {"price": 60, "time": EXIT, "kind": "closed"}}]  # fmt: skip
    body = {"status": "closed", "source": "manual", "instrumentId": iid, "side": "L", "lc": 29_500,
            "brokenCondition": "架空の崩れの条件", "lcBasis": "chart", "stopOrderPlaced": "placed",
            "lcDecidedBeforeEntry": True, "lcMove": {"kind": "none"}, "timeframeChange": "none",
            "entries": [{"price": 30_000, "quantity": 1, "time": ENTRY}],
            "exit": {"time": EXIT, "price": 30_100, "orderType": "limit", "reason": "tp", "gapSlip": "no"},
            "statementPnlYen": 3_000, "fees": [], "legs": legs}  # fmt: skip
    tid = created(api.post("/api/trades", A, body))
    assert api.put(f"/api/trades/{tid}/bars-request", A).status_code == 200
    return tid


def raw(api, tid: str) -> dict:
    return copy.deepcopy(api.store.get_trade(A, tid))


def set_raw(api, tid: str, extra: dict) -> None:
    if api.kind == "memory":
        api.store.users[A]["trades"][tid].update(copy.deepcopy(extra))
    else:
        api.store._db().collection("users").document(A).collection("trades").document(tid).update(extra)


def run(api, *, dry_run=False, g=None, clock=None, retry_failed=False, found=None, table=None):
    instruments = dict(api.store.list_instruments(A))
    found = found or plan.targets(api.store.list_trades(A), retry_failed=retry_failed)
    return attach.attach_all(api.store, A, found, instruments, g or groups(), table or {}, clock or Clock(),
                             dry_run=dry_run, retry_failed=retry_failed)  # fmt: skip


def sums_ok(report) -> None:
    out = report.as_dict()
    assert out["sumOk"] and out["requests"]["sumOk"], out


def test_attach_request_clears_mark_e6(api):
    """E6: 依頼中の答えのある取引に足が付き、印が消える。manifest の行に依頼の時刻"""
    tid = make_answered(api)
    requested_at = raw(api, tid)[KEY]["requestedAt"]
    report, written = run(api, dry_run=True)
    assert report.requests.attached == 1 and written == [] and KEY in raw(api, tid)
    report, written = run(api)
    sums_ok(report)
    assert (report.targets, report.attached, report.requests.targets, report.requests.attached) == (1, 1, 1, 1)
    doc = raw(api, tid)
    assert KEY not in doc and doc[bars.KEY]["timeframe"] == "5m" and stored_bars(api, A, tid) is not None
    assert written == [{"tradeId": tid, "summary": doc[bars.KEY], "replaced": False,
                        "request": {"requestedAt": requested_at}}]  # fmt: skip
    assert "barsRequest" not in api.get(f"/api/trades/{tid}", A).get_json()


def test_attach_request_option_e10(api):
    """E10: 依頼中の答えのある日経 225 のオプションのポジション → 記号は足の限月の mini、価格を足の外にしても付く"""
    tid = make_option(api)
    report, written = run(api, g=groups(SYM_FEB))
    sums_ok(report)
    assert report.requests.attached == 1 and [w["tradeId"] for w in written] == [tid]
    assert KEY not in raw(api, tid)
    assert api.get(f"/api/trades/{tid}/bars", A).get_json()["symbol"] == SYM_FEB


def test_attach_request_failure_marks_e7(api):
    """E7: 足の価格が記録のインから 0.1% を超えて外れる → 足を付けず、理由を印に書く（印と更新の時刻だけ）"""
    tid = make_answered(api, price=50_100)
    before = raw(api, tid)
    report, written = run(api, clock=fixed_clock)
    sums_ok(report)
    assert written == [] and report.reasons["priceMismatch"] == 1
    assert report.requests.marked["priceMismatch"] == 1 and report.requests.unmarked == 0
    after = raw(api, tid)
    assert after[KEY] == {"requestedAt": before[KEY]["requestedAt"],
                          "failure": {"reason": "priceMismatch", "at": RUN_AT}}  # fmt: skip
    assert stored_bars(api, A, tid) is None and bars.KEY not in after
    strip = lambda d: {k: v for k, v in d.items() if k not in (KEY, "updatedAt")}  # noqa: E731
    assert strip(after) == strip(before)
    assert after["updatedAt"] > before["updatedAt"]
    # 画面に返る印（PR-A の応答の形）
    assert api.get(f"/api/trades/{tid}", A).get_json()["barsRequest"]["failure"]["reason"] == "priceMismatch"
    # 理由のある依頼は次の回の対象にしない（明示の指定まで）
    found = plan.targets(api.store.list_trades(A))
    assert found.items == [] and found.failed == 1


def test_dry_run_writes_no_mark(api):
    tid = make_answered(api, price=50_100)
    before = raw(api, tid)
    report, _ = run(api, dry_run=True)
    sums_ok(report)
    assert report.requests.marked["priceMismatch"] == 1
    assert raw(api, tid) == before


def test_failure_mark_touches_only_mark(api):
    """KEEP-5: 理由を書いた後の文書から印と更新の時刻を除くと前と同じ（心理のタグ・Good / More・逆参照も保つ）"""
    tid = make_answered(api, price=50_100)
    assert api.put("/api/trade-emotions", A, {"tradeIds": [tid], "tags": ["calm"]}).status_code == 200
    set_raw(api, tid, {"positionGroupId": "groupX"})
    before = raw(api, tid)
    run(api)
    after = raw(api, tid)
    strip = lambda d: {k: v for k, v in d.items() if k not in (KEY, "updatedAt")}  # noqa: E731
    assert strip(after) == strip(before) and after[KEY]["failure"]["reason"] == "priceMismatch"


def test_rerequest_returns_to_targets_e9(api):
    """E9: 理由が書かれた後に本人が依頼し直す（理由が消える）→ 対象に戻る"""
    tid = make_answered(api, price=50_100)
    run(api)
    assert plan.targets(api.store.list_trades(A)).failed == 1
    assert api.put(f"/api/trades/{tid}/bars-request", A).status_code == 200
    found = plan.targets(api.store.list_trades(A))
    assert (found.requested, found.failed, found.retried) == (1, 0, 0)
    # 明示の指定なら出し直さなくても対象（retried に数える）
    run(api)
    found = plan.targets(api.store.list_trades(A), retry_failed=True)
    assert (found.requested, found.retried) == (1, 1)
    report, _ = run(api, retry_failed=True, clock=Clock())
    sums_ok(report)
    assert report.requests.retried == 1 and report.requests.marked["priceMismatch"] == 1


def test_changed_since_read_writes_nothing(api):
    """読んだ後に本人が取り消した答えのある依頼 → 書かない・changedSinceRead・印は無いまま"""
    tid = make_answered(api)
    found = plan.targets(api.store.list_trades(A))
    assert found.requested == 1
    assert api.delete(f"/api/trades/{tid}/bars-request", A).status_code == 200
    before = raw(api, tid)
    report, written = run(api, found=found)
    sums_ok(report)
    assert written == [] and report.reasons["changedSinceRead"] == 1 and report.requests.unmarked == 1
    assert raw(api, tid) == before and KEY not in before and stored_bars(api, A, tid) is None


def test_mark_changed_before_failure_write(api):
    """理由を書く直前に本人が取り消した → 理由を書かない（書かないに数える）"""
    tid = make_answered(api, price=50_100)
    found = plan.targets(api.store.list_trades(A))
    assert api.delete(f"/api/trades/{tid}/bars-request", A).status_code == 200
    report, _ = run(api, found=found)
    sums_ok(report)
    assert report.reasons["priceMismatch"] == 1 and report.requests.unmarked == 1
    assert KEY not in raw(api, tid)


def test_pending_without_request_gets_no_mark(api):
    """印の無い振り返り待ちが価格で弾かれても、印の鍵は作らない（今のまま）"""
    tid = make_pending(api, price=50_100)
    report, _ = run(api)
    sums_ok(report)
    assert report.reasons["priceMismatch"] == 1 and report.requests.targets == 0
    assert KEY not in raw(api, tid)


def test_pending_with_request_attaches_and_clears(api):
    """依頼中の振り返り待ちも付けば印が消える（依頼の数に入る）"""
    tid = make_pending(api)
    assert api.put(f"/api/trades/{tid}/bars-request", A).status_code == 200
    report, _ = run(api)
    sums_ok(report)
    assert report.requests.attached == 1 and KEY not in raw(api, tid)


def test_attach_request_group_member(api):
    """両建てのメンバー（逆参照あり）も同じ規則で付く。逆参照は残る"""
    tid = make_answered(api)
    set_raw(api, tid, {"positionGroupId": "groupX"})
    report, _ = run(api)
    sums_ok(report)
    doc = raw(api, tid)
    assert report.requests.attached == 1 and doc["positionGroupId"] == "groupX" and KEY not in doc


def test_detach_restores_request(api):
    """D9: 切り戻しは付ける前の依頼の印（理由なし）を戻し、次の回にまた対象"""
    tid = make_answered(api)
    requested_at = raw(api, tid)[KEY]["requestedAt"]
    _, written = run(api)
    clock = Clock()
    clock.now += 10_000
    (row,) = written
    assert bars_write.remove(api.store, A, tid, row["summary"], clock, row["request"]) == "removed"
    doc = raw(api, tid)
    assert doc[KEY] == {"requestedAt": requested_at} and bars.KEY not in doc
    assert plan.targets(api.store.list_trades(A)).requested == 1


# ── 理由ごと（記憶の保存先）──


@pytest.mark.parametrize("reason", bars_request.FAILURE_REASONS)
def test_attach_request_each_reason(memory_api, monkeypatch, reason):
    """R6 の 6 つの理由それぞれが、その名前で印に書かれる"""
    api = memory_api
    g = groups()
    if reason == "noSymbol":
        tid = make_answered(api, inst=CFD_USD)  # 対応表に無い CFD
    elif reason == "currencyMismatch":
        tid = make_answered(api)
        g = groups(currency="USD")
    elif reason == "priceMismatch":
        tid = make_answered(api, price=50_100)
    else:
        tid = make_answered(api)
        if reason == "writeRejected":
            def refuse(*a, **kw):
                raise bars.TooLarge()

            monkeypatch.setattr(bars_write, "put", refuse)
        else:
            monkeypatch.setattr(attach, "decide", lambda *a, **kw: attach.Skip(reason))
    report, written = run(api, g=g)
    sums_ok(report)
    assert written == [] and report.reasons[reason] == 1 and report.requests.marked[reason] == 1
    assert raw(api, tid)[KEY]["failure"]["reason"] == reason


# ── CLI（記憶の保存先）──


class Out:
    def __init__(self):
        self.lines: list[str] = []

    def __call__(self, line: str) -> None:
        self.lines.append(line)

    @property
    def text(self) -> str:
        return "\n".join(self.lines)


def cli_store() -> MemoryStore:
    """振り返り待ち 1 件（印なし）・答えのある取引 2 件（理由なしの依頼 R1・理由のある依頼 R2）"""
    def trade(pending: bool, mark: dict | None = None) -> dict:
        record = {"status": "closed", "source": "statement", "instrumentId": "I1", "side": "L",
                  "contractMonth": "2027-03", "entries": [{"price": 49_990, "quantity": 1, "time": ENTRY}],
                  "exit": {"time": EXIT, "price": 49_990}}  # fmt: skip
        if pending:
            record["pendingReview"] = True
        doc = {"record": record, "snapshot": {"instrument": {"priceCurrency": "JPY", "productForm": "future"}},
               "schemaVersion": 3 if pending else 1, "createdAt": 1, "updatedAt": 1}  # fmt: skip
        if mark is not None:
            doc[KEY] = copy.deepcopy(mark)
        return doc

    store = MemoryStore()
    store.users[A] = {"instruments": {"I1": {**NIKKEI_FUTURE, "nameKey": "日経225mini"}},
                      "trades": {"T1": trade(True), "R1": trade(False, OPEN), "R2": trade(False, FAILED)}}  # fmt: skip
    return store


def cli_run(store, tmp_path, argv, out):
    deps = cli.Deps(make_store=lambda t, p: store, tool_results_root=tmp_path / "projects", clock=fixed_clock,
                    out=out)  # fmt: skip
    return cli.main(argv, EMU_ENV, deps)


def ingest_rows(store, tmp_path, base, out):
    from helpers.ohlcv import response_columns

    d = tmp_path / "projects" / "proj" / "session" / "tool-results"
    d.mkdir(parents=True, exist_ok=True)
    p = d / "mcp-claude_ai_TradingView-mcp-tv-get-ohlcv-a.txt"
    p.write_text(json.dumps(response_columns(SYM, "5m", rows_of(4))), encoding="utf-8")
    import os

    t = RUN_AT / 1000
    os.utime(p, (t, t))
    assert cli_run(store, tmp_path, ["ingest", *base, str(p)], out) == 0


def test_cli_requests_report(tmp_path):
    store = cli_store()
    w = tmp_path / "w"
    base = ["--target", "emulator", "--uid", A, "--dir", str(w)]
    out = Out()
    assert cli_run(store, tmp_path, ["plan", *base], out) == 0
    assert "対象 2 件" in out.lines[0]
    assert out.lines[1] == "依頼: 対象のうち 1 件・付けられなかった依頼 1 件（--retry-failed で対象）"
    out = Out()
    assert cli_run(store, tmp_path, ["plan", *base, "--retry-failed"], out) == 0
    assert out.lines[1] == "依頼: 対象のうち 2 件（うち前回付けられなかった依頼 1 件）"
    ingest_rows(store, tmp_path, base, Out())
    out = Out()
    assert cli_run(store, tmp_path, ["attach", *base, "--dry-run"], out) == 0
    assert out.lines[-3].startswith("依頼: 対象 1 件・付ける 1 件・理由を書く 0 件")
    assert "付けられなかった依頼 1 件は対象外" in out.lines[-3] and "検算 合う" in out.lines[-3]
    assert "付ける 2 件" in out.lines[-2]
    out = Out()
    assert cli_run(store, tmp_path, ["attach", *base, "--retry-failed"], out) == 0
    head = "依頼: 対象 2 件（うち前回付けられなかった依頼 1 件）・付ける 2 件・理由を書いた 0 件"
    assert out.lines[-3].startswith(head)
    trades = store.users[A]["trades"]
    assert all(KEY not in trades[t] and bars.KEY in trades[t] for t in ("T1", "R1", "R2"))
    manifest = json.loads((w / "manifest.json").read_text())
    assert {m["tradeId"]: "request" in m for m in manifest} == {"T1": False, "R1": True, "R2": True}
    report = json.loads((w / "report.json").read_text())
    assert report["requests"]["sumOk"] and report["requests"]["attached"] == 2
    out = Out()
    assert cli_run(store, tmp_path, ["readback", *base], out) == 0
    assert "合う 3 件・合わない 0 件" in out.text
    # 切り戻し: 依頼の取引は印（理由なし）が戻る・振り返り待ちは印なしのまま
    out = Out()
    assert cli_run(store, tmp_path, ["detach", *base, "--manifest", str(w / "manifest.json")], out) == 0
    assert out.lines[-1] == "依頼の印を戻した 2 件（次の回にまた対象）"
    assert trades["R1"][KEY] == OPEN and trades["R2"][KEY] == {"requestedAt": FAILED["requestedAt"]}
    assert KEY not in trades["T1"]
    # 画面に出すのは件数だけ
    assert "R1" not in out.text and SYM not in out.text


def test_cli_no_requests_lines_unchanged(tmp_path):
    """依頼の無い回の出力の行は今と同じ（依頼の行を出さない）"""
    store = cli_store()
    for t in ("R1", "R2"):
        del store.users[A]["trades"][t]
    w = tmp_path / "w"
    base = ["--target", "emulator", "--uid", A, "--dir", str(w)]
    out = Out()
    assert cli_run(store, tmp_path, ["plan", *base], out) == 0
    assert not any(line.startswith("依頼") for line in out.lines) and len(out.lines) == 3
    ingest_rows(store, tmp_path, base, Out())
    out = Out()
    assert cli_run(store, tmp_path, ["attach", *base, "--dry-run"], out) == 0
    assert not any(line.startswith("依頼") for line in out.lines) and len(out.lines) == 2


def test_requests_sum_mismatch_exits_4(tmp_path, monkeypatch):
    store = cli_store()
    base = ["--target", "emulator", "--uid", A, "--dir", str(tmp_path / "w")]

    def broken(*a, **kw):
        report = attach.Report(targets=1, attached=1)
        report.requests.targets = 1  # 付けた 0・書いた 0・書かない 0 = 合わない
        return report, []

    monkeypatch.setattr(attach, "attach_all", broken)
    out = Out()
    assert cli_run(store, tmp_path, ["attach", *base, "--dry-run"], out) == 4
    assert "検算 合わない" in out.text


def wait_groups() -> dict:
    """決済の直後に取った応答だけ（決済の足がまだ確定していない = plan の wait。#410・C119）"""
    rows = continuous(ENTRY - 300 * M5, "5m", 314, seed=7, lo=49_980, hi=50_000)
    p = page(SYM, "5m", rows, EXIT + 2 * 60_000, date_from="2027-01-20", date_to="2027-01-26")
    return plan.build_groups([p])


def test_wait_request_writes_no_mark(api):
    """B1: 決済の直後に依頼した取引（決済の足が未確定）は、全体の報告は noBarAtTime・依頼の印には書かない
    （次の回も対象）"""
    tid = make_answered(api)
    before = raw(api, tid)
    now = EXIT + 3 * 60_000
    found = plan.targets(api.store.list_trades(A))
    d = attach.decide(before, NIKKEI_FUTURE, wait_groups(), {}, now=now)
    assert d == attach.Skip("noBarAtTime", transient=True)
    for dry_run in (True, False):
        report, written = attach.attach_all(api.store, A, found, dict(api.store.list_instruments(A)), wait_groups(), {},
                                            Clock(), dry_run=dry_run, now=now)  # fmt: skip
        sums_ok(report)
        assert written == [] and report.reasons["noBarAtTime"] == 1
        assert report.requests.unmarked == 1 and sum(report.requests.marked.values()) == 0
        assert raw(api, tid) == before
    assert plan.targets(api.store.list_trades(A)).requested == 1


def test_replace_keeps_manifest_request():
    """N1: 付け直しの新しい行に、古い行の付ける前の依頼の印を引き継ぐ"""
    old = [{"tradeId": "R1", "summary": {"count": 1}, "replaced": False, "request": OPEN},
           {"tradeId": "P1", "summary": {"count": 1}, "replaced": False}]  # fmt: skip
    new = [{"tradeId": "R1", "summary": {"count": 2}, "replaced": True},
           {"tradeId": "P1", "summary": {"count": 2}, "replaced": True}]  # fmt: skip
    got = {m["tradeId"]: m for m in cli.merge_manifest(old, new)}
    assert got["R1"] == {**new[0], "request": OPEN} and got["P1"] == new[1]


def test_detach_skips_unreadable_request(tmp_path):
    """N4: manifest の行の request に requestedAt が無くても止まらない（印は戻さず件数を出す）"""
    store = cli_store()
    w = tmp_path / "w"
    base = ["--target", "emulator", "--uid", A, "--dir", str(w)]
    assert cli_run(store, tmp_path, ["plan", *base], Out()) == 0
    ingest_rows(store, tmp_path, base, Out())
    assert cli_run(store, tmp_path, ["attach", *base], Out()) == 0
    manifest = json.loads((w / "manifest.json").read_text())
    for m in manifest:
        if "request" in m:
            m["request"] = {"other": 1}
    (w / "manifest.json").write_text(json.dumps(manifest))
    out = Out()
    assert cli_run(store, tmp_path, ["detach", *base, "--manifest", str(w / "manifest.json")], out) == 0
    assert out.lines[-1] == "依頼の時刻が読めない manifest の行 1 件（印は戻さない）"
    assert all(KEY not in d and bars.KEY not in d for t, d in store.users[A]["trades"].items() if t != "R2")


def test_source_trades_counts_pending_with_request():
    """N3: 印のある振り返り待ちは写す取引にも依頼の数にも入る（export-source の行の振り返り待ちの数にも数える）"""
    lo, hi = jst(2027, 1, 1), jst(2027, 2, 1)
    picked, asked = cli.source_trades([("P1", doc_of()), ("P2", doc_of(mark=OPEN))], lo, hi)
    assert set(picked) == {"P1", "P2"} and asked == 1
