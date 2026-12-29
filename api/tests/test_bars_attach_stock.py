"""足を付ける道具の株の取引と日付だけの決済（Issue #393 の PR-D・設計書 4.9・C118・ADR-0035 の追記）。

AC-16（例 22・23）と、株の記号（R2 の足し）・日付だけの決済の時間足（R3 の足し）・決済の点と立会の外の点の検査（R5 の
足し）・株の取得の窓（R6 の足し）。値・時刻・記号・銘柄コードはすべて架空（日時は日本時間）。足は東証の立会
（9:00〜11:30・12:30〜15:30。土日と指定の休日を除く）だけの合成の 5 分足。
"""

import random
from datetime import date, timedelta

from helpers.bars import jst
from helpers.ohlcv import CFD_USD, NIKKEI_FUTURE, continuous, page, pending_doc

from loss_note_api import bars, date_only
from loss_note_api.bars_attach import attach, checks, plan, slicing, symbols, timeframes
from loss_note_api.bars_attach.attach import Attach, Skip, decide

M5 = 5 * 60_000
DAY = 86_400_000
RUN_AT = jst(2026, 12, 1, 9, 0)
STOCK = {"name": "架空株X", "underlying": "9999", "underlyingKind": "stock", "productForm": "spotCfd",
         "priceCurrency": "JPY", "multiplier": 1, "quantityStep": 1}  # fmt: skip
SYM = "TSE:9999"
HOLIDAYS = frozenset({date(2026, 11, 3)})  # 架空の休日（足の並びから抜く）
EX22_ENTRY = jst(2026, 11, 2, 10, 15)
EX22_EXIT = date_only.day_end_ms("2026-11-05")


def tse_rows(first: date, last: date, *, seed: int = 1, lo: int = 990, hi: int = 1010) -> list[dict]:
    """first〜last の立会の 5 分足（9:00〜11:25・12:30〜15:25 開始）。価格は lo〜hi の整数（高値・安値は外へ 0〜3）"""
    rng = random.Random(seed)
    out = []
    d = first
    while d <= last:
        if d.weekday() < 5 and d not in HOLIDAYS:
            starts = [(9, m) for m in range(0, 150, 5)] + [(12, 30 + m) for m in range(0, 180, 5)]
            for h, m in starts:
                o, c = rng.randint(lo, hi), rng.randint(lo, hi)
                out.append({"time": jst(d.year, d.month, d.day, h + m // 60, m % 60), "open": o,
                            "high": max(o, c) + rng.randint(0, 3), "low": min(o, c) - rng.randint(0, 3), "close": c,
                            "volume": rng.randint(0, 9_999)})  # fmt: skip
        d += timedelta(days=1)
    return out


ROWS = tse_rows(date(2026, 10, 19), date(2026, 11, 20))


def bar_at(t: int) -> dict:
    return next(r for r in ROWS if r["time"] == t)


def stock_doc(entries: list[dict], exit_: dict, instrument: dict = STOCK, **over) -> dict:
    return pending_doc(instrument, entries, exit_, **over)


def ex22(**over) -> dict:
    """例 22: 株・エントリー 11/02 10:15 に時刻・決済は日付だけ（11/05 の日の終わり）で価格は足の幅から 10% 外す"""
    entry_price = bar_at(EX22_ENTRY)["close"]
    exit_price = round(max(r["high"] for r in ROWS) * 1.1)
    rec = {"timeframe": "5m", **over}
    return stock_doc([{"price": entry_price, "quantity": 100, "time": EX22_ENTRY}],
                     {"time": EX22_EXIT, "dateOnly": True, "price": exit_price}, **rec)  # fmt: skip


def groups(rows=ROWS, symbol=SYM, tf="5m") -> dict:
    return plan.build_groups([page(symbol, tf, rows, RUN_AT)])


# ══ AC-16 例 22・23 ══════════════════════════════


def test_ac16_example22_symbol_check_range():
    doc = ex22()
    assert symbols.symbol_of(doc, STOCK, {}) == (SYM, None)
    g = groups()
    r = plan.resolve(doc, STOCK, {}, g)
    assert (r.symbol, r.timeframe, r.status) == (SYM, "5m", "ready")
    d = decide(doc, STOCK, g, {})
    assert isinstance(d, Attach), d
    assert d.body["symbol"] == SYM and d.body["timeframe"] == "5m"
    times = [x["time"] for x in ROWS]
    # 決済の足 = 11/05 の最後の足（15:25 開始。日の終わりの 23:59:59.999 以前で最も遅い足）
    last_bar = times.index(jst(2026, 11, 5, 15, 25))
    assert slicing.index_at_or_before(ROWS, EX22_EXIT) == last_bar
    entry_bar = times.index(EX22_ENTRY)
    keep = min(entry_bar, slicing.KEEP_BEFORE)
    assert keep >= 200  # 足の並びは前 200 本を持つ
    assert d.body["bars"][0]["time"] == times[entry_bar - keep]
    assert d.body["bars"][-1]["time"] == times[last_bar + 50]
    assert len(d.body["bars"]) == last_bar + 50 - (entry_bar - keep) + 1
    # 休日（11/03）の足は無い = 足の並びのまま切り出す
    assert all(date_only.jst_day_of(x["time"]) != "2026-11-03" for x in d.body["bars"])
    assert bars.range_issues(doc["record"], d.body) == []


def test_ac16_example23_no_entry_time():
    doc = stock_doc([{"price": 1000, "quantity": 100, "day": "2026-11-02"}],
                    {"time": EX22_EXIT, "dateOnly": True, "price": 950})  # fmt: skip
    found = plan.targets([("t1", doc)])
    assert found.items == []
    assert found.excluded["noEntryTime"] == 1


# ══ 株の記号（R2 の足し）══════════════════════════


def test_stock_symbol_rules():
    def sym(underlying, **inst_over):
        inst = {**STOCK, "underlying": underlying, **inst_over}
        doc = stock_doc([{"price": 1000, "quantity": 100, "time": EX22_ENTRY}], {"time": EX22_EXIT, "price": 990},
                        instrument=inst)  # fmt: skip
        return symbols.symbol_of(doc, inst, {})

    assert sym("9999") == ("TSE:9999", None)
    assert sym("130A") == ("TSE:130A", None)
    assert sym("130a") == ("TSE:130A", None)
    assert sym("  9999 ") == ("TSE:9999", None)
    for bad in ("99999", "999", "A999", "", None, "99-9"):
        assert sym(bad) == (None, "noSymbol"), bad
    assert sym("9999", priceCurrency="USD") == (None, "noSymbol")
    assert sym("9999", priceCurrency="jpy") == ("TSE:9999", None)
    assert sym("9999", underlyingKind="index") == (None, "noSymbol")

    # snapshot の種類が銘柄の文書より先
    doc = stock_doc([{"price": 1000, "quantity": 100, "time": EX22_ENTRY}], {"time": EX22_EXIT, "price": 990})
    assert symbols.symbol_of(doc, {**STOCK, "underlyingKind": "index"}, {}) == (SYM, None)
    doc_idx = stock_doc([{"price": 1000, "quantity": 100, "time": EX22_ENTRY}], {"time": EX22_EXIT, "price": 990},
                        instrument={**STOCK, "underlyingKind": "index"})  # fmt: skip
    assert symbols.symbol_of(doc_idx, STOCK, {}) == (None, "noSymbol")
    # 銘柄の文書が無ければ原資産が分からない
    assert symbols.symbol_of(doc, None, {}) == (None, "noSymbol")
    # 対応表が株の記号より先（手で上書きできる）
    assert symbols.symbol_of(doc, STOCK, {"I1": "TSE:8888"}) == ("TSE:8888", None)
    assert symbols.symbol_of(doc, STOCK, {"I1": "  "}) == (SYM, None)


def test_non_stock_symbols_unchanged():
    fut = pending_doc(NIKKEI_FUTURE, [{"price": 50_000, "quantity": 1, "time": jst(2027, 1, 25, 10, 5)}],
                      {"time": jst(2027, 1, 25, 11, 20), "price": 49_900}, contractMonth="2027-03")  # fmt: skip
    assert symbols.symbol_of(fut, NIKKEI_FUTURE, {}) == ("OSE:NK225MH2027", None)
    cfd = pending_doc(CFD_USD, [{"price": 100, "quantity": 1, "time": EX22_ENTRY}], {"time": EX22_EXIT, "price": 99})
    assert symbols.symbol_of(cfd, CFD_USD, {}) == (None, "noSymbol")
    assert not symbols.is_stock(fut, NIKKEI_FUTURE)


# ══ 日付だけの決済の時間足（R3 の足し）══════════════════


def _tf(entry: int, exit_day: str) -> str:
    doc = stock_doc([{"price": 1000, "quantity": 100, "time": entry}],
                    {"time": date_only.day_end_ms(exit_day), "dateOnly": True, "price": 990})  # fmt: skip
    return timeframes.base_timeframe(doc["record"])


def test_date_only_exit_timeframe():
    # 同じ日 10:15 → 15:30 = 5 時間 15 分 = 15 分足で 21 本（日の終わりで測ると 13.75 時間 = 1 時間足）
    assert _tf(jst(2026, 11, 2, 10, 15), "2026-11-02") == "15m"
    # 11/02 10:15 → 11/05 15:30 = 77.25 時間 → 4 時間足で 20 本（1 時間足は 78 本）
    assert _tf(EX22_ENTRY, "2026-11-05") == "4h"
    # エントリーがその日の 15:30 より後 → 保有 0 → 5 分足
    assert _tf(jst(2026, 11, 2, 20, 0), "2026-11-02") == "5m"
    # 日の終わりの 0 時台・23 時台を当てても日本時間の日付で測る（UTC の日付の境を取り違えない）
    assert timeframes.hold_end({"exit": {"time": date_only.day_end_ms("2026-11-02"), "dateOnly": True}}) == jst(
        2026, 11, 2, 15, 30
    )
    # 取引の時間足があればそれ
    doc = ex22()
    assert timeframes.base_timeframe(doc["record"]) == "5m"


def _old_base_timeframe(record: dict) -> str:
    """変更前の式（決済の時刻で保有を測る）"""
    tf = record.get("timeframe")
    if tf in bars.TIMEFRAME_MS:
        return tf
    entry = bars.first_entry_time(record)
    exit_ = (record.get("exit") or {}).get("time")
    hold = max(0, exit_ - entry) if isinstance(entry, int) and isinstance(exit_, int) else 0
    for cand in timeframes.LADDER:
        if timeframes.hold_bars(hold, cand) <= timeframes.MAX_HOLD_BARS:
            return cand
    return timeframes.LADDER[-1]


def test_timeframe_unchanged_without_date_only():
    rng = random.Random(393)
    base = jst(2026, 1, 1)
    for _ in range(2_000):
        entry = base + rng.randint(0, 300 * DAY)
        exit_ = entry + rng.randint(-DAY, 40 * DAY)
        ex = {"time": exit_, "price": 1}
        if rng.random() < 0.3:
            ex["dateOnly"] = False
        record = {"entries": [{"time": entry, "price": 1, "quantity": 1}], "exit": ex}
        assert timeframes.base_timeframe(record) == _old_base_timeframe(record)
        # 日付だけの決済の保有は 0 以上で、日の終わりで測った保有以下
        day_end = date_only.day_end_ms(date_only.jst_day_of(exit_))
        end = timeframes.hold_end({"exit": {"time": day_end, "dateOnly": True}})
        assert end is not None and end <= day_end


# ══ 検査（R5 の足し）═══════════════════════════════


def test_date_only_exit_not_checked():
    """R12 は株に限らない: 足を持たない先物の取引でも決済が日付だけなら決済の点を見ない"""
    entry = jst(2027, 1, 25, 10, 5)
    rows = continuous(entry - 300 * M5, "5m", 400, seed=3)
    bar = slicing.containing(rows, entry, "5m")
    exit_end = date_only.day_end_ms("2027-01-25")
    doc = pending_doc(NIKKEI_FUTURE, [{"price": bar["close"], "quantity": 1, "time": entry}],
                      {"time": exit_end, "dateOnly": True, "price": 1}, contractMonth="2027-03")  # fmt: skip
    assert checks.points_of(doc["record"]) == [(entry, bar["close"])]
    assert checks.trade_issue(rows, doc["record"], "5m", "JPY", "JPY") is None
    # 同じ時刻・価格で日付だけでない決済は今どおり見る（含む足が無い → noBarAtTime）
    doc["record"]["exit"].pop("dateOnly")
    assert checks.trade_issue(rows, doc["record"], "5m", "JPY", "JPY") == "noBarAtTime"


def test_stock_points_without_bar_skipped():
    in_bar = bar_at(jst(2026, 11, 2, 10, 15))

    def record(entry_t, entry_p, exit_=None, instrument=STOCK):
        ex = exit_ or {"time": EX22_EXIT, "dateOnly": True, "price": 1}
        return stock_doc([{"price": entry_p, "quantity": 100, "time": entry_t}], ex, instrument=instrument)

    def issue(doc):
        return checks.trade_issue(ROWS, doc["record"], "5m", "JPY", "JPY",
                                  stock=symbols.is_stock(doc, STOCK))  # fmt: skip

    # 昼休み・PTS の夜間のエントリー → 見ない（付ける）
    assert issue(record(jst(2026, 11, 2, 12, 0), 1)) is None
    assert issue(record(jst(2026, 11, 2, 20, 0), 1)) is None
    # 立会の中の点は 0.5%: 高値から 1% 外れる → priceMismatch
    assert issue(record(in_bar["time"], round(in_bar["high"] * 1.01, 1))) == "priceMismatch"
    assert issue(record(in_bar["time"], in_bar["close"])) is None
    # 決済の時刻を入れた取引（日付だけでない）で決済が 20:00 → 見ない
    timed = record(in_bar["time"], in_bar["close"], {"time": jst(2026, 11, 5, 20, 0), "price": 1})
    assert issue(timed) is None
    # 株でない種類なら今どおり noBarAtTime
    idx = {**STOCK, "underlyingKind": "index"}
    noon = record(jst(2026, 11, 2, 12, 0), 1, instrument=idx)
    assert checks.trade_issue(ROWS, noon["record"], "5m", "JPY", "JPY",
                              stock=symbols.is_stock(noon, idx)) == "noBarAtTime"  # fmt: skip
    # 通貨の検査は残る
    assert checks.trade_issue(ROWS, timed["record"], "5m", "USD", "JPY", stock=True) == "currencyMismatch"


def test_stock_check_never_no_bar_at_time():
    rng = random.Random(118)
    lo, hi = ROWS[0]["time"] - 3 * DAY, ROWS[-1]["time"] + 3 * DAY
    for _ in range(2_000):
        t = rng.randint(lo, hi)
        side = rng.choice(["L", "S"])
        doc = stock_doc([{"price": rng.uniform(900, 1100), "quantity": 100, "time": t}],
                        {"time": t + rng.randint(0, 5 * DAY), "price": rng.uniform(900, 1100)}, side=side)  # fmt: skip
        got = checks.trade_issue(ROWS, doc["record"], "5m", "JPY", "JPY", stock=True)
        assert got in (None, "priceMismatch")
        # L / S で同じ
        doc["record"]["side"] = "S" if side == "L" else "L"
        assert checks.trade_issue(ROWS, doc["record"], "5m", "JPY", "JPY", stock=True) == got


# ══ 株の取得の窓（R6 の足し）═══════════════════════════


def test_stock_request_window():
    doc = ex22()
    fut_entry = jst(2027, 1, 25, 10, 5)
    fut = pending_doc(NIKKEI_FUTURE, [{"price": 50_000, "quantity": 1, "time": fut_entry}],
                      {"time": jst(2027, 1, 25, 11, 20), "price": 49_900}, contractMonth="2027-03",
                      timeframe="5m")  # fmt: skip
    items = [("s", doc), ("f", fut)]
    res = {tid: plan.resolve(d, inst, {}, {}) for (tid, d), inst in zip(items, (STOCK, NIKKEI_FUTURE), strict=True)}
    reqs = {r["symbol"]: r for r in plan.requests(items, res)}
    # 株: 11/02 10:15 JST = 01:15 UTC − 200 × 5 分 × 5（83 時間 20 分）= 10/29 13:55 UTC − 7 日 = 10/22
    #     11/05 の日の終わり = 14:59:59.999 UTC + 50 × 5 分 × 5（20 時間 50 分）= 11/06 11:49 UTC + 7 日 = 11/13
    assert (reqs[SYM]["date_from"], reqs[SYM]["date_to"]) == ("2026-10-22", "2026-11-13")
    # 先物: 今の式のまま（01:05 UTC − 200 × 5 分 − 1 日 = 1/23 / 02:20 UTC + 50 × 5 分 + 1 日 = 1/26）
    assert (reqs["OSE:NK225MH2027"]["date_from"], reqs["OSE:NK225MH2027"]["date_to"]) == ("2027-01-23", "2027-01-26")
    # 株の窓は株でない場合の窓を含む
    # 対応表から来た記号（自動の株の記号でない）は今の窓 = 株の窓に含まれる
    tabled = plan.resolve(doc, STOCK, {"I1": SYM}, {})
    assert tabled.symbol == SYM and not tabled.stock
    p = plan.requests([("s", doc)], {"s": tabled})[0]
    assert p["date_from"] >= reqs[SYM]["date_from"] and p["date_to"] <= reqs[SYM]["date_to"]
    assert (p["date_from"], p["date_to"]) != (reqs[SYM]["date_from"], reqs[SYM]["date_to"])
    # snapshot に原資産の種類が無く銘柄の文書が株でも、記号・検査と同じ決め方で窓を広げる
    bare = {**doc, "snapshot": {"instrument": {k: v for k, v in doc["snapshot"]["instrument"].items()
                                               if k != "underlyingKind"}}}  # fmt: skip
    r = plan.resolve(bare, STOCK, {}, {})
    assert r.symbol == SYM and r.stock
    q = plan.requests([("s", bare)], {"s": r})[0]
    assert (q["date_from"], q["date_to"]) == (reqs[SYM]["date_from"], reqs[SYM]["date_to"])


def test_stock_rules_only_for_auto_symbol():
    """含む足の無い点を見ないのは自動の TSE: の記号の取引だけ（対応表から来た記号は今どおり noBarAtTime）"""
    doc = stock_doc([{"price": 1, "quantity": 100, "time": jst(2026, 11, 2, 12, 0)}],
                    {"time": EX22_EXIT, "dateOnly": True, "price": 1}, timeframe="5m")  # fmt: skip
    assert symbols.auto_stock(doc, STOCK, {})
    assert not symbols.auto_stock(doc, STOCK, {"I1": SYM})
    assert not symbols.auto_stock(doc, STOCK, {"I1": "TSE:8888"})
    ok = decide(doc, STOCK, groups(), {})
    assert isinstance(ok, Attach) and ok.checked == 0
    g = plan.build_groups([page(SYM, "5m", ROWS, RUN_AT)])
    tabled = decide(doc, STOCK, g, {"I1": SYM})
    assert isinstance(tabled, Skip) and tabled.reason == "noBarAtTime"
    # 例 22 はエントリーの点を照らす
    assert decide(ex22(), STOCK, groups(), {}).checked == 1


def test_stock_option_gets_no_stock_symbol():
    opt = {**STOCK, "name": "架空株Xオプション", "productForm": "option"}
    doc = stock_doc([{"price": 1000, "quantity": 1, "time": EX22_ENTRY}], {"time": EX22_EXIT, "price": 990},
                    instrument=opt)  # fmt: skip
    assert symbols.stock_symbol(doc, opt) is None
    assert symbols.symbol_of(doc, opt, {}) == (None, "noSymbol")
    assert not symbols.auto_stock(doc, opt, {})


# ══ 保存先を通した件数 ═══════════════════════════════


class Clock:
    def __init__(self):
        self.now = RUN_AT

    def __call__(self) -> int:
        self.now += 1
        return self.now


def _body(iid: str, entries: list[dict], exit_: dict, timeframe: str | None = "5m") -> dict:
    out = {"status": "closed", "source": "statement", "pendingReview": True, "instrumentId": iid, "side": "L",
           "lcBasis": "chart", "stopOrderPlaced": "unanswered", "entries": entries,
           "exit": {"orderType": "unknown", "reason": "other", "gapSlip": "unanswered", **exit_},
           "statementPnlYen": -5_000, "fees": []}  # fmt: skip
    if timeframe:
        out["timeframe"] = timeframe
    return out


def test_stock_attach_all_counts(api):
    uid = "stockUserA"
    iid = api.instrument(uid, **STOCK)["id"]
    ex22_doc = ex22()["record"]
    bodies = [
        _body(iid, ex22_doc["entries"], {"time": EX22_EXIT, "dateOnly": True, "price": ex22_doc["exit"]["price"]}),
        _body(iid, [{"price": 1000, "quantity": 100, "day": "2026-11-02"}],
              {"time": EX22_EXIT, "dateOnly": True, "price": 950}),
        _body(iid, [{"price": 1000, "quantity": 100, "time": jst(2026, 11, 4, 12, 0)}],
              {"time": EX22_EXIT, "dateOnly": True, "price": 950}),
    ]  # fmt: skip
    for b in bodies:
        res = api.post("/api/trades", uid, b)
        assert res.status_code == 201, res.get_json()
    trades = api.store.list_trades(uid)
    instruments = dict(api.store.list_instruments(uid))
    found = plan.targets(trades)
    assert len(found.items) == 2 and found.excluded["noEntryTime"] == 1
    report, _ = attach.attach_all(api.store, uid, found, instruments, groups(), {}, Clock(), dry_run=True)
    d = report.as_dict()
    assert (d["targets"], d["attached"], d["sumOk"]) == (2, 2, True)
    # 昼休みのエントリー + 日付だけの決済 = 照らした点が 0 で付ける 1 件（dry-run でも見える）
    assert d["unchecked"] == 1
    report, written = attach.attach_all(api.store, uid, found, instruments, groups(), {}, Clock(), dry_run=False)
    assert report.as_dict()["attached"] == 2 and len(written) == 2
    assert report.as_dict()["unchecked"] == 1
    for w in written:
        assert w["summary"]["timeframe"] == "5m"


def test_decide_skips_unknown_stock_code():
    inst = {**STOCK, "underlying": "架空"}
    doc = ex22()
    assert isinstance(decide(doc, inst, groups(), {}), Skip)
    assert decide(doc, inst, groups(), {}).reason == "noSymbol"
