"""足を付ける道具（Issue #366・設計書 4.9・C114・ADR-0035）の純関数: 記号（R2）・時間足（R3）・切り出し（R4）・
検査（R5）・応答の読み（R6）・対象と取得の頼み（R1・R6）。例 E1〜E12・AC-1〜AC-4・AC-6 に対応する。

値・時刻・記号はすべて架空（日時は日本時間・実行日は 2027-02-01 とする）。記号は形だけ（実際の足は使わない）。
"""

import random
import re
from pathlib import Path

import pytest
from helpers.bars import jst
from helpers.ohlcv import (
    CFD_USD,
    NIKKEI_FUTURE,
    NIKKEI_OPTION,
    continuous,
    page,
    pending_doc,
    response_columns,
    response_rows,
)

from loss_note_api import bars, schema
from loss_note_api.bars_attach import checks, ohlcv, plan, slicing, symbols, timeframes
from loss_note_api.bars_attach.attach import Attach, Skip, decide

M5 = 5 * 60_000
M15 = 15 * 60_000
RUN_AT = jst(2027, 2, 1, 9, 0)  # 実行日（取った時刻）
CORE_GUESS = Path(__file__).resolve().parents[2] / "core" / "instrument-guess.ts"

E1_ENTRY = jst(2027, 1, 25, 10, 5)
E1_EXIT = jst(2027, 1, 25, 11, 20)


def e1(**over) -> dict:
    """E1: 先物・日経 225・限月 2027-03・L・イン 10:05 に 50,000・決済 11:20 に 49,900（保有 75 分）"""
    rec = {"contractMonth": "2027-03", **over}
    return pending_doc(NIKKEI_FUTURE, [{"price": 50_000, "quantity": 1, "time": E1_ENTRY}],
                       {"time": E1_EXIT, "price": 49_900}, **rec)  # fmt: skip


def e5() -> dict:
    """E5: オプションのポジション・足の限月 2027-03 と 2027-02・原資産の価格なし（C108）"""
    legs = [
        {"id": "l1", "optionType": "P", "contractMonth": "2027-03", "strike": 49_000, "side": "sell", "quantity": 1,
         "entry": {"price": 300, "time": E1_ENTRY}, "exit": {"price": 200, "time": E1_EXIT, "kind": "closed"}},
        {"id": "l2", "optionType": "P", "contractMonth": "2027-02", "strike": 48_000, "side": "buy", "quantity": 1,
         "entry": {"price": 100, "time": E1_ENTRY}, "exit": {"price": 50, "time": E1_EXIT, "kind": "closed"}},
    ]  # fmt: skip
    return pending_doc(NIKKEI_OPTION, [{"quantity": 1, "time": E1_ENTRY}], {"time": E1_EXIT}, side=None, legs=legs)


def e1_rows(fetched_at: int = RUN_AT) -> list[dict]:
    """E1 の 5 分足: エントリーの足の前 300 本 〜 決済の足の後 100 本（切れ目なし）"""
    start = E1_ENTRY - 300 * M5
    return continuous(start, "5m", 300 + 16 + 100, seed=1)


def groups_of(*pages) -> dict:
    return plan.build_groups(list(pages))


# ══ AC-1 記号（R2）══════════════════════════════


def test_sq_date():
    # 第 2 金曜（手計算: 2027-01-01 は金曜 → 1 日・8 日 / 2027-02-01 は月曜 → 5 日・12 日 /
    # 2026-12-01 は火曜 → 4 日・11 日）
    assert str(symbols.sq_date("2027-01")) == "2027-01-08"
    assert str(symbols.sq_date("2027-02")) == "2027-02-12"
    assert str(symbols.sq_date("2026-12")) == "2026-12-11"
    assert str(symbols.sq_date("2027-02-05")) == "2027-02-05"  # 週次はその日
    assert symbols.sq_date("2027-13") is None
    assert symbols.sq_date("x") is None


def test_nikkei_aliases_match_core():
    text = CORE_GUESS.read_text(encoding="utf-8")
    block = re.search(r"id: 'nikkei225',\s*kind: 'index',\s*aliases: \[(.*?)\]", text, re.S)
    assert block is not None
    aliases = re.findall(r"'([^']*)'", block[1])
    assert sorted(aliases) == sorted(symbols.NIKKEI225_ALIASES)


@pytest.mark.parametrize("case,doc,instrument,table,expected", [
    ("E1", e1(), NIKKEI_FUTURE, {}, ("OSE:NK225MH2027", None)),
    ("E2", e1(contractMonth=None), NIKKEI_FUTURE, {}, ("OSE:NK225MG2027", None)),
    ("E5", e5(), NIKKEI_OPTION, {}, ("OSE:NK225MG2027", None)),
    ("E8", pending_doc(CFD_USD, [{"price": 1, "quantity": 1, "time": E1_ENTRY}], {"time": E1_EXIT, "price": 1}),
     CFD_USD, {}, (None, "noSymbol")),
])  # fmt: skip
def test_symbol_examples(case, doc, instrument, table, expected):
    assert symbols.symbol_of(doc, instrument, table) == expected, case


def test_symbol_table_and_name_rules():
    cfd = pending_doc(CFD_USD, [{"price": 1, "quantity": 1, "time": E1_ENTRY}], {"time": E1_EXIT, "price": 1})
    assert symbols.symbol_of(cfd, CFD_USD, {"I1": "EXAMPLE:IDX1"}) == ("EXAMPLE:IDX1", None)
    # 原資産が空なら名前から（大きさ・限月らしい数字・先物の印を除く）
    assert symbols.is_nikkei225("日経225mini 2703", None)
    assert symbols.is_nikkei225("日経225先物", "")
    assert symbols.is_nikkei225("NK225 Micro", None)
    assert not symbols.is_nikkei225("TOPIX先物", None)
    assert not symbols.is_nikkei225("日経VI", None)
    # 限月が週次（YYYY-MM-DD）のオプションは、その日以後に SQ の日が来る最初の月
    assert symbols.month_of_contract("2027-02-19") == (2027, 3)
    assert symbols.month_of_contract("2027-02-05") == (2027, 2)
    # 限月の無い先物: 最終取引日（SQ の前日 2027-02-11）の日中までは 2 月限、その日の夜間・SQ の日は 3 月限
    assert symbols.first_sq_month_after(jst(2027, 2, 12, 9, 0)) == (2027, 3)
    assert symbols.first_sq_month_after(jst(2027, 2, 11, 10, 0)) == (2027, 2)
    assert symbols.first_sq_month_after(jst(2027, 2, 11, 15, 44)) == (2027, 2)
    assert symbols.first_sq_month_after(jst(2027, 2, 11, 20, 0)) == (2027, 3)
    # 原資産の欄の大きさ・商品の形の印も外して比べる
    assert symbols.is_nikkei225("架空の名前", "日経225mini")
    assert symbols.is_nikkei225(None, "日経225 先物")
    assert not symbols.is_nikkei225("日経225mini", "TOPIX")
    # 12 月の SQ の後は翌年 1 月
    assert symbols.first_sq_month_after(jst(2026, 12, 20)) == (2027, 1)
    # 先物でない日経 225（CFD）は対応表
    nk_cfd = {**NIKKEI_FUTURE, "productForm": "spotCfd"}
    doc = pending_doc(nk_cfd, [{"price": 1, "quantity": 1, "time": E1_ENTRY}], {"time": E1_EXIT, "price": 1})
    assert symbols.symbol_of(doc, nk_cfd, {}) == (None, "noSymbol")


# ══ AC-2 時間足（R3）══════════════════════════════


def test_timeframe_examples():
    assert timeframes.choose(e1()["record"]) == "5m"  # E1: 75 ÷ 5 = 15 本 ≤ 48
    e3 = pending_doc(NIKKEI_FUTURE, [{"price": 50_000, "quantity": 1, "time": jst(2026, 12, 1, 9, 0)}],
                     {"time": jst(2026, 12, 4, 9, 0), "price": 50_100}, contractMonth="2027-03")  # fmt: skip
    # E3: 72 時間 = 5m 864・15m 288・1h 72 本 ＞ 48、4h 18 本
    assert [timeframes.hold_bars(72 * 3_600_000, tf) for tf in timeframes.LADDER[:4]] == [864, 288, 72, 18]
    assert timeframes.choose(e3["record"]) == "4h"
    # 取引の時間足があればそれ
    assert timeframes.choose({**e3["record"], "timeframe": "1h"}) == "1h"
    # 1d でも 48 本を超える保有は 1d
    long = pending_doc(NIKKEI_FUTURE, [{"price": 1, "quantity": 1, "time": 0}], {"time": 100 * 86_400_000, "price": 1})
    assert timeframes.choose(long["record"]) == "1d"
    assert timeframes.step_up("5m") == "15m" and timeframes.step_up("1m") == "5m" and timeframes.step_up("30m") == "1h"
    assert timeframes.step_up("1d") is None and timeframes.step_up("1w") is None
    assert timeframes.tv_interval("1d") == "1D" and timeframes.from_tv_interval("1D") == "1d"
    assert timeframes.from_tv_interval("1M") == "1M" and timeframes.from_tv_interval("1m") == "1m"


def test_timeframe_steps_up_on_short_history():
    """E9: 保有 30 分・イン 2026-11-10。5 分足は前 50 本が無い（古い側が尽きた応答）→ 15m で 50 本あれば 15m"""
    entry, exit_ = jst(2026, 11, 10, 10, 0), jst(2026, 11, 10, 10, 30)
    doc = pending_doc(NIKKEI_FUTURE, [{"price": 50_000, "quantity": 1, "time": entry}],
                      {"time": exit_, "price": 50_000}, contractMonth="2026-12")  # fmt: skip
    sym = "OSE:NK225MZ2026"
    assert timeframes.choose(doc["record"]) == "5m"
    m5 = page(sym, "5m", continuous(entry - 10 * M5, "5m", 100), RUN_AT)  # 前 10 本だけ・has_more なし
    r = plan.resolve(doc, NIKKEI_FUTURE, {}, groups_of(m5))
    assert (r.timeframe, r.status) == ("15m", "fetch")
    m15 = page(sym, "15m", continuous(entry - 60 * M15, "15m", 100), RUN_AT)
    r = plan.resolve(doc, NIKKEI_FUTURE, {}, groups_of(m5, m15))
    assert (r.timeframe, r.status) == ("15m", "ready")
    # 古い側が残っていれば（has_more）次のページを頼む（時間足は上げない）
    more = page(sym, "5m", continuous(entry - 10 * M5, "5m", 100), RUN_AT, has_more=True, next_date_to="2026-11-10")
    r = plan.resolve(doc, NIKKEI_FUTURE, {}, groups_of(more))
    assert (r.timeframe, r.status, r.date_to) == ("5m", "page", "2026-11-10")
    # 1d でも前 50 本が無ければ noBars
    pages = [page(sym, tf, [], RUN_AT, failed=True) for tf in ("5m", "15m", "1h", "4h", "1d")]
    assert plan.resolve(doc, NIKKEI_FUTURE, {}, groups_of(*pages)).status == "noBars"


# ══ AC-3 切り出し（R4）══════════════════════════════


def test_slice_e1():
    rows = e1_rows()
    got = slicing.slice_for(rows, E1_ENTRY, E1_EXIT, "5m")
    # 前に取れていた 300 本 + 保有の足（10:05〜11:20 の 16 本）+ 決済の足の後 50 本 = 366 本
    assert len(got) == 366
    assert got[0]["time"] == E1_ENTRY - 300 * M5
    # 残すのは前 450 本まで
    many = continuous(E1_ENTRY - 600 * M5, "5m", 700, seed=3)
    assert slicing.slice_for(many, E1_ENTRY, E1_EXIT, "5m")[0]["time"] == E1_ENTRY - 450 * M5
    assert got[-1]["time"] == E1_EXIT + 50 * M5
    body = {"timeframe": "5m", "symbol": "OSE:NK225MH2027", "source": "TradingView", "bars": got}
    value, issues = schema.validate_bars(body)
    assert issues == []
    assert bars.range_issues(e1()["record"], value) == []
    # 値はそのまま（int のまま）
    assert all(type(b["open"]) is int for b in got)


def test_slice_drops_forming_bar_e10():
    """E10: 取った時刻 11:42 のとき 11:40 開始の 5 分足は形成中 → 入れない（11:35 開始で終わる）"""
    fetched = jst(2027, 1, 25, 11, 42)
    rows = continuous(E1_ENTRY - 250 * M5, "5m", 250 + 19 + 1, seed=3)  # 〜 11:40 開始の足まで
    assert rows[-1]["time"] == jst(2027, 1, 25, 11, 40)
    kept = slicing.drop_forming(rows, "5m", fetched)
    assert kept[-1]["time"] == jst(2027, 1, 25, 11, 35)
    merged = slicing.merge_pages([(fetched, rows)], "5m")
    assert merged == kept
    got = slicing.slice_for(merged, E1_ENTRY, E1_EXIT, "5m")
    assert got[-1]["time"] == jst(2027, 1, 25, 11, 35)
    # 後で取った新しいページの値が、前のページの同じ開始の足を上書きする（形成中だった足を確定の値で）
    later = jst(2027, 1, 25, 12, 0)
    fixed = [{**rows[-1], "close": rows[-1]["low"]}]
    merged2 = slicing.merge_pages([(later, fixed), (fetched, rows)], "5m")
    assert merged2[-1] == fixed[0]


def test_slice_always_valid():
    """性質: 切れ目のある乱数の並び 200 通りで、切り出しは形の検査と取引に合う範囲の検査に誤り 0"""
    rng = random.Random(366)
    for case in range(200):
        tf = rng.choice(timeframes.LADDER)
        step = bars.TIMEFRAME_MS[tf]
        n = rng.randint(5, 600)
        start = jst(2026, 6, 1) + rng.randint(0, 1000) * step
        full = continuous(start, tf, n, seed=case, ints=rng.random() < 0.5)
        rows = [r for r in full if rng.random() > 0.2] or full[:1]
        entry = rng.randint(rows[0]["time"], rows[-1]["time"] + step - 1)
        exit_ = entry + rng.randint(0, 60) * step
        got = slicing.slice_for(rows, entry, exit_, tf)
        assert got, case
        value, issues = schema.validate_bars({"timeframe": tf, "symbol": "EXAMPLE:IDX1", "bars": got})
        assert issues == [], case
        record = {"entries": [{"time": entry}], "exit": {"time": exit_}}
        assert bars.range_issues(record, value) == [], case
        assert len(got) <= bars.MAX_BARS


# ══ AC-4 価格と通貨の検査（R5）══════════════════════════════


def _bar(t: int, low, high) -> dict:
    return {"time": t, "open": low, "high": high, "low": low, "close": high}


def test_price_check_examples():
    # E4: イン 10:05 を含む足が 50,400〜50,550 → 外れた幅 400 = 50,000 の 0.8% ＞ 0.5%
    rows = [_bar(E1_ENTRY, 50_400, 50_550), _bar(E1_EXIT, 49_850, 49_950)]
    assert checks.trade_issue(rows, e1()["record"], "5m", "JPY", "JPY") == "priceMismatch"
    # 0.5% ちょうどは通る（50,250〜: 外れた幅 250 = 0.5%）・含む足が無ければ noBarAtTime
    assert checks.price_issue([_bar(E1_ENTRY, 50_250, 50_300)], E1_ENTRY, 50_000, "5m") is None
    assert checks.price_issue([_bar(E1_ENTRY, 50_251, 50_300)], E1_ENTRY, 50_000, "5m") == "priceMismatch"
    assert checks.price_issue([_bar(E1_ENTRY - M5, 50_000, 50_000)], E1_ENTRY, 50_000, "5m") == "noBarAtTime"
    # E5: 原資産の価格なし → 価格を見ない
    assert checks.trade_issue([], e5()["record"], "5m", "JPY", "JPY") is None
    # E7: CFD・価格の通貨 USD・応答 USD → 付ける / 応答 JPY → 通貨が合わない
    cfd = pending_doc(CFD_USD, [{"price": 100.0, "quantity": 1, "time": E1_ENTRY}], {"time": E1_EXIT, "price": 100.2})
    rows7 = [_bar(E1_ENTRY, 99.9, 100.1), _bar(E1_EXIT, 100.1, 100.3)]
    assert checks.trade_issue(rows7, cfd["record"], "5m", "USD", "USD") is None
    assert checks.trade_issue(rows7, cfd["record"], "5m", "JPY", "USD") == "currencyMismatch"
    assert checks.trade_issue(rows7, cfd["record"], "5m", None, "USD") == "currencyMismatch"
    assert checks.trade_issue(rows7, cfd["record"], "5m", "JPY", None) is None  # 価格の通貨が未設定なら見ない
    # E11: S・イン 13:00 に 50,000（49,980〜50,040）・決済 13:30 に 50,100（50,050〜50,120）→ 付ける
    t0, t1 = jst(2027, 1, 25, 13, 0), jst(2027, 1, 25, 13, 30)
    s = pending_doc(NIKKEI_FUTURE, [{"price": 50_000, "quantity": 1, "time": t0}], {"time": t1, "price": 50_100},
                    side="S")  # fmt: skip
    assert checks.trade_issue([_bar(t0, 49_980, 50_040), _bar(t1, 50_050, 50_120)], s["record"], "5m", "JPY",
                              "JPY") is None  # fmt: skip


def test_side_does_not_change_check():
    """性質: L / S を入れ替えても検査の結果は同じ"""
    rng = random.Random(11)
    for case in range(200):
        rows = continuous(E1_ENTRY - 10 * M5, "5m", 40, seed=case)
        entry = E1_ENTRY + rng.randint(-5, 20) * M5 + rng.randint(0, M5 - 1)
        exit_ = entry + rng.randint(0, 10) * M5
        p1, p2 = rng.uniform(49_800, 50_200), rng.uniform(49_800, 50_200)
        docs = [pending_doc(NIKKEI_FUTURE, [{"price": p1, "quantity": 1, "time": entry}], {"time": exit_, "price": p2},
                            side=side) for side in ("L", "S")]  # fmt: skip
        got = {checks.trade_issue(rows, d["record"], "5m", "JPY", "JPY") for d in docs}
        assert len(got) == 1, case


# ══ AC-6 応答の読み（R6）══════════════════════════════


def test_ohlcv_columns_and_rows_same():
    rows = e1_rows()
    rows[0]["open"] = 50_000.5  # float も混ぜる
    rows[0]["high"] = max(rows[0]["high"], 50_000.5)
    a = ohlcv.parse_response(response_columns("OSE:NK225MH2027", "5m", rows))
    b = ohlcv.parse_response(response_rows("OSE:NK225MH2027", "5m", rows))
    assert isinstance(a, ohlcv.Parsed) and isinstance(b, ohlcv.Parsed)
    assert a.rows == b.rows
    assert [r["time"] for r in a.rows] == [r["time"] for r in rows]  # 秒 × 1000
    assert type(a.rows[0]["open"]) is float and type(a.rows[1]["open"]) is int
    assert (a.symbol, a.timeframe, a.currency, a.has_more) == ("OSE:NK225MH2027", "5m", "JPY", False)
    d = ohlcv.parse_response(response_columns("OSE:NK225MH2027", "1d", rows[:3]))
    assert d.timeframe == "1d"


def test_ohlcv_failure_no_bars():
    rows = e1_rows()[:5]
    bad = [
        response_columns("OSE:NK225MH2027", "5m", rows, success=False),
        response_columns("OSE:NK225MH2027", "5m", []),
        {**response_columns("OSE:NK225MH2027", "5m", rows), "bars": {"t": [1, 2], "o": [1], "h": [1], "l": [1],
                                                                     "c": [1]}},  # fmt: skip
        {**response_columns("OSE:NK225MH2027", "5m", rows), "bars": {"t": [2, 1], "o": [1, 1], "h": [1, 1],
                                                                     "l": [1, 1], "c": [1, 1]}},  # fmt: skip
        {**response_columns("OSE:NK225MH2027", "5m", rows), "interval": "2h"},
        [],
    ]
    for obj in bad:
        got = ohlcv.parse_response(obj)
        assert isinstance(got, ohlcv.Failure) and got.reason == "noBars"
    # 失敗の応答のページからは足を作らない（付けない理由は noBars）
    doc = e1()
    pages = [page("OSE:NK225MH2027", tf, [], RUN_AT, failed=True) for tf in timeframes.LADDER]
    assert decide(doc, NIKKEI_FUTURE, groups_of(*pages), {}) == Skip("noBars")


# ══ 判定の通し・対象・取得の頼み ══════════════════════════════


def test_decide_e1_attaches_with_response_symbol():
    g = groups_of(page("OSE:NK225MH2027", "5m", e1_rows(), RUN_AT))
    got = decide(e1(), NIKKEI_FUTURE, g, {})
    assert isinstance(got, Attach)
    assert got.body["symbol"] == "OSE:NK225MH2027" and got.body["source"] == "TradingView"
    assert got.body["timeframe"] == "5m" and len(got.body["bars"]) == 366
    # まだ取っていなければ noBars・記号が決まらなければ noSymbol
    assert decide(e1(), NIKKEI_FUTURE, {}, {}) == Skip("noBars")
    cfd = pending_doc(CFD_USD, [{"price": 1, "quantity": 1, "time": E1_ENTRY}], {"time": E1_EXIT, "price": 1})
    assert decide(cfd, CFD_USD, g, {}) == Skip("noSymbol")


def test_targets_r1():
    answered = {**e1(), "record": {**e1()["record"], "pendingReview": False}}
    with_bars = {**e1(), "bars": {"timeframe": "5m", "count": 1, "firstTime": 0, "lastTime": 0}}
    no_time = pending_doc(NIKKEI_FUTURE, [{"price": 1, "quantity": 1}], {"time": E1_EXIT, "price": 1})
    trades = [("a", e1()), ("b", answered), ("c", with_bars), ("d", no_time), ("e", e5())]
    got = plan.targets(trades)
    assert [t for t, _ in got.items] == ["a", "e"]
    assert got.excluded == {"answered": 1, "hasBars": 1, "noEntryTime": 1}
    # replace の ID だけは要約があっても対象（答えのある取引は対象にしない）
    got = plan.targets(trades, frozenset({"c", "b"}))
    assert [t for t, _ in got.items] == ["a", "c", "e"]


def test_requests_one_per_symbol_timeframe_e12():
    """E12: 同じ記号・同じ時間足の取引 5 件 → 取得は 1 回（範囲は 5 件を覆う窓）"""
    docs = []
    for i in range(5):
        t = jst(2027, 1, 18 + i, 10, 0)
        doc = pending_doc(NIKKEI_FUTURE, [{"price": 50_000, "quantity": 1, "time": t}],
                          {"time": t + 30 * 60_000, "price": 50_000}, contractMonth="2027-03")  # fmt: skip
        docs.append((f"t{i}", doc))
    res = {tid: plan.resolve(doc, NIKKEI_FUTURE, {}, {}) for tid, doc in docs}
    reqs = plan.requests(docs, res)
    assert len(reqs) == 1
    r = reqs[0]
    assert (r["symbol"], r["timeframe"], r["interval"], r["count"], r["format"]) == ("OSE:NK225MH2027", "5m", "5m",
                                                                                     8000, "columns")  # fmt: skip
    # 最も早いエントリー − 200 本 − 1 日（2027-01-18 10:00 JST − 1,000 分 − 1 日 = 2027-01-16 UTC）〜
    # 最も遅い決済 + 50 本 + 1 日（2027-01-22 10:30 JST + 250 分 + 1 日 = 2027-01-23 UTC）
    assert (r["date_from"], r["date_to"]) == ("2027-01-16", "2027-01-23")


# ══ レビューの直し（Phase 4 の 5・6）══════════════════════════════


def test_option_checks_time_not_price_width():
    """足を持つ取引は原資産の価格の幅を見ない（現物の指数と mini の基差で弾かない）・時刻を含む足は見る"""
    legs = e5()["record"]["legs"]
    doc = pending_doc(NIKKEI_OPTION, [{"price": 49_000, "quantity": 1, "time": E1_ENTRY}],
                      {"time": E1_EXIT, "price": 49_000}, side=None, legs=legs)  # fmt: skip
    rows = [_bar(E1_ENTRY, 51_000, 51_100), _bar(E1_EXIT, 51_000, 51_100)]  # 4% 外れる
    assert checks.trade_issue(rows, doc["record"], "5m", "JPY", "JPY") is None
    assert checks.trade_issue(rows[:1], doc["record"], "5m", "JPY", "JPY") == "noBarAtTime"
    # 足の無い取引は今までどおり価格の幅で弾く
    assert checks.trade_issue(rows, e1()["record"], "5m", "JPY", "JPY") == "priceMismatch"


def test_expired_month_without_bars_is_counted_by_reason():
    """最終取引日が早まった月など、決めた限月の足がその時刻に無い取引は付けずに noBarAtTime で数える"""
    doc = e1()
    rows = e1_rows()
    gap = [r for r in rows if not E1_ENTRY <= r["time"] < E1_ENTRY + M5]  # エントリーの時刻の足が無い
    g = groups_of(page("OSE:NK225MH2027", "5m", gap, RUN_AT))
    assert decide(doc, NIKKEI_FUTURE, g, {}) == Skip("noBarAtTime")


def test_page_not_advancing_stops_paging():
    """next_date_to が進まない（頼んで取り込んだのに同じ date_to を指す）ときは古い側が尽きたとみなす"""
    sym = "OSE:NK225MH2027"
    rows = continuous(E1_ENTRY - 60 * M5, "5m", 100)  # 前 60 本（200 本に足りない）
    g = groups_of(page(sym, "5m", rows, RUN_AT, has_more=True, next_date_to="2027-01-24"))
    r = plan.resolve(e1(), NIKKEI_FUTURE, {}, g)
    assert (r.status, r.date_to) == ("page", "2027-01-24")
    history = plan.page_history([], {"t": r}, 1)
    assert history == [{"symbol": sym, "timeframe": "5m", "date_to": "2027-01-24", "pages": 1}]
    assert plan.page_history(history, {"t": r}, 2) == history  # 同じ頼みは足さない
    assert plan.stuck_of(history, 1) == frozenset()  # まだ取り込んでいない
    stuck = plan.stuck_of(history, 2)
    assert stuck == frozenset({(sym, "5m", "2027-01-24")})
    # 前 50 本はあるので、尽きたとみなして付ける（前 50 本も無ければ 1 段上へ）
    assert plan.resolve(e1(), NIKKEI_FUTURE, {}, g, stuck).status == "ready"
    short = groups_of(page(sym, "5m", continuous(E1_ENTRY - 10 * M5, "5m", 100), RUN_AT, has_more=True,
                           next_date_to="2027-01-24"))  # fmt: skip
    assert plan.resolve(e1(), NIKKEI_FUTURE, {}, short, stuck).timeframe == "15m"
