"""約定の履歴の読み取り（Issue #364）: 結果の検査・直し（時間帯・向き・範囲の外）・予約額の上界。
値はすべて架空。実際の AI は呼ばない"""

import pytest

from statement_read import app_settings, fill_history, pricing
from statement_read.fill_history import FILL_TASK, MAX_ROWS, check_result, normalize_fills
from statement_read.result import Bad


def row(**kw) -> dict:
    base = {
        "symbol": "先物A",
        "action": "open",
        "side_written": "buy",
        "time": "2026-12-01T10:00",
        "time_zone": "JST",
        "price": 100.0,
        "qty": 100,
        "fees": None,
        "pnl": None,
        "pnl_currency": "JPY",
        "order_type": "unknown",
        "form": "fill",
    }
    base.update(kw)
    return base


def result(*rows, kind="fills", truncated=False) -> dict:
    return {"kind": kind, "truncated": truncated, "rows": list(rows)}


def norm(*rows, **kw) -> dict:
    return normalize_fills(check_result(result(*rows, **kw)))


# ---- 検査 ----


def test_unknown_key_is_bad():
    with pytest.raises(Bad):
        check_result({**result(row()), "issuer": "架空証券"})
    with pytest.raises(Bad):
        check_result(result({**row(), "entry_price": 1}))


@pytest.mark.parametrize(
    "bad",
    [
        {"action": "buy"},
        {"side_written": "long"},
        {"time": "2026/12/01 10:00"},
        {"price": "100"},
        {"qty": True},
        {"fees": [1, "2"]},
        {"order_type": "ioc"},
        {"form": "statement"},
        {"time_zone": "EST"},
    ],
)
def test_wrong_type_is_bad(bad):
    with pytest.raises(Bad):
        check_result(result(row(**bad)))


def test_calendar_invalid_time_is_bad():
    # 暦にない日時は直しで結果全体を捨てる（明細の読み取りと同じ）
    with pytest.raises(Bad):
        norm(row(time="2026-02-30T10:00"))


def test_31_rows_is_bad_and_30_is_ok():
    assert len(check_result(result(*[row()] * MAX_ROWS))["rows"]) == MAX_ROWS
    with pytest.raises(Bad):
        check_result(result(*[row()] * (MAX_ROWS + 1)))


def test_truncated_must_be_bool():
    with pytest.raises(Bad):
        check_result({"kind": "fills", "truncated": "yes", "rows": []})
    assert check_result(result(row(), truncated=True))["truncated"] is True


@pytest.mark.parametrize("sym", ["A" * 41, "先物<A>", "   "])
def test_bad_symbol_only_that_field(sym):
    out = check_result(result(row(symbol=sym)))
    assert out["rows"][0]["symbol"] is None and out["rows"][0]["price"] == 100.0


def test_not_fills_drops_rows():
    out = norm(row(), kind="not_fills", truncated=True)
    assert out == {"kind": "notFills", "truncated": False, "rows": []}


def test_unknown_currency_becomes_unknown():
    assert norm(row(pnl_currency="円"))["rows"][0]["pnlCurrency"] == "unknown"


# ---- 直し ----


@pytest.mark.parametrize("tz", ["GMT", "UTC"])
def test_gmt_is_plus_9_hours(tz):
    # 例 E17: 書かれた時刻 01:00（GMT）→ 日本時間 10:00
    t = norm(row(time="2026-12-01T01:00", time_zone=tz))["rows"][0]["time"]
    assert t == {"written": "2026-12-01T01:00", "timeZone": tz, "jst": "2026-12-01T10:00",
                 "epochMs": 1796086800000}


def test_jst_stays():
    t = norm(row())["rows"][0]["time"]
    assert t["jst"] == "2026-12-01T10:00" and t["epochMs"] == 1796086800000


@pytest.mark.parametrize("tz", ["unknown", None])
def test_unknown_zone_has_no_epoch(tz):
    t = norm(row(time_zone=tz))["rows"][0]["time"]
    assert t == {"written": "2026-12-01T10:00", "timeZone": "unknown", "jst": None, "epochMs": None}


def test_no_time_is_null():
    assert norm(row(time=None))["rows"][0]["time"] is None


@pytest.mark.parametrize(
    "action,written,side",
    [("open", "buy", "L"), ("open", "sell", "S"), ("close", "sell", "L"), ("close", "buy", "S"),
     (None, "buy", None), ("open", None, None)],
)
def test_side_of_action(action, written, side):
    r = norm(row(action=action, side_written=written))["rows"][0]
    assert r["side"] == side and r["action"] == action


def test_out_of_range_fields_become_null():
    r = norm(row(price=0, qty=-1, pnl=2e12, fees=[1, 2e12]))["rows"][0]
    assert r["price"] is None and r["quantity"] is None and r["pnl"] is None
    assert r["fees"] is None and r["feesTotal"] is None


def test_fees_total():
    r = norm(row(action="close", side_written="sell", fees=[10, 0.5], pnl=-50))["rows"][0]
    assert r["fees"] == [10, 0.5] and r["feesTotal"] == 10.5 and r["pnl"] == -50


def test_form_values():
    assert [norm(row(form=f))["rows"][0]["form"] for f in fill_history.FORMS] == ["fill", "option", "roundTrip"]


def test_response_keys_are_fixed():
    r = norm(row())["rows"][0]
    assert set(r) == {"symbol", "action", "side", "time", "price", "quantity", "fees", "feesTotal", "pnl",
                      "pnlCurrency", "orderType", "form"}


# ---- 指示・予約額 ----


def test_task_wiring():
    assert FILL_TASK.tool_name == fill_history.TOOL_NAME == "report_fills"
    assert FILL_TASK.check is check_result
    assert FILL_TASK.prompt_bytes() == pricing.prompt_bytes(FILL_TASK)
    # 会社の名前を読まない（明細の特徴の覚えを使わない）
    assert "issuer" not in fill_history.TOOL_INPUT_SCHEMA["properties"]


def test_reserve_is_within_statement_reserve():
    # KEEP-7: 約定の履歴の 1 回の費用の上界は明細の予約額以下（API は明細の予約額で数える）
    fills = pricing.reserve_micro_usd(app_settings.APP_MODEL, app_settings.APP_FILLS_MAX_OUTPUT_TOKENS, FILL_TASK)
    statement = pricing.reserve_micro_usd(app_settings.APP_MODEL, app_settings.APP_MAX_OUTPUT_TOKENS)
    assert fills <= statement


# ---- オプションの約定の行（Issue #377 の AC-1・R1。値はすべて架空）----


def opt(**kw) -> dict:
    base = {"underlying": "XYZOP", "expiry_year": 2027, "expiry_month": 1, "put_call": "put", "strike": 36000}
    base.update(kw)
    return base


def option_row(**kw) -> dict:
    base = {"symbol": "XYZOP 01月 P36000", "form": "option", "price": 120, "qty": 2, "option": opt()}
    base.update(kw)
    return row(**base)


def test_option_row_has_option_fields():
    r = norm(option_row())["rows"][0]
    assert r["form"] == "option"
    assert r["option"] == {"underlying": "XYZOP", "expiry": "2027-01", "expiryYearInferred": False,
                           "putCall": "put", "strike": 36000}
    # 足の売買は建玉の向き（新規買 = L）のまま。プレミアムは価格の欄
    assert r["side"] == "L" and r["price"] == 120 and r["quantity"] == 2


def test_option_year_inferred_from_fill_day():
    # 年が無い限月は、その行の約定の日（日本時間）から補う。限月の月が約定の月より前なら翌年
    no_year = norm(row(form="option", time="2026-12-01T10:00", option=opt(expiry_year=None, expiry_month=1)))
    assert no_year["rows"][0]["option"]["expiry"] == "2027-01"
    assert no_year["rows"][0]["option"]["expiryYearInferred"] is True
    same = norm(row(form="option", time="2026-12-01T10:00", option=opt(expiry_year=None, expiry_month=12)))
    assert same["rows"][0]["option"]["expiry"] == "2026-12"


def test_option_year_uses_jst_day_for_gmt():
    # GMT の 2026-12-31 15:30 = 日本時間 2027-01-01 00:30 → 1 月限は 2027 年（書かれた日の 2026 年ではない）
    r = norm(row(form="option", time="2026-12-31T15:30", time_zone="GMT",
                 option=opt(expiry_year=None, expiry_month=1)))["rows"][0]
    assert r["option"]["expiry"] == "2027-01" and r["option"]["expiryYearInferred"] is True
    # 時間帯が読めなければ書かれた日（2026-12-31）から補う（12 月限 = 2026 年。日本時間の翌日なら 2027 年になる）
    u = norm(row(form="option", time="2026-12-31T15:30", time_zone="unknown",
                 option=opt(expiry_year=None, expiry_month=12)))["rows"][0]
    assert u["option"]["expiry"] == "2026-12"


def test_option_two_digit_year_and_bad_fields():
    r = norm(row(form="option", option=opt(expiry_year=27, put_call="call", strike=0)))["rows"][0]
    # 年が 2 桁なら 2000 年代。行使価格 0 は範囲の外 = null
    assert r["option"]["expiry"] == "2027-01" and r["option"]["putCall"] == "call" and r["option"]["strike"] is None
    bad = norm(row(form="option", option=opt(underlying="XYZ<OP>", expiry_month=13)))["rows"][0]
    assert bad["option"]["underlying"] is None and bad["option"]["expiry"] is None


def test_option_row_without_fields_has_null_option():
    # form = option なのに欄を返さなかった行も同じ鍵をすべて null で持つ（画面が組めない行として数える）
    r = norm(row(form="option", option=None))["rows"][0]
    assert r["option"] == {"underlying": None, "expiry": None, "expiryYearInferred": False, "putCall": None,
                           "strike": None}


def test_option_price_zero_is_kept_only_for_option_rows():
    assert norm(option_row(price=0))["rows"][0]["price"] == 0
    assert norm(row(price=0))["rows"][0]["price"] is None
    assert norm(option_row(price=-1))["rows"][0]["price"] is None


def test_non_option_rows_keep_their_keys():
    # オプションでない行は #364 の鍵の集合のまま（AI が option を埋めても足さない）
    keys = {"symbol", "action", "side", "time", "price", "quantity", "fees", "feesTotal", "pnl", "pnlCurrency",
            "orderType", "form"}
    for form in ("fill", "round_trip"):
        r = norm(row(form=form, option=opt()))["rows"][0]
        assert set(r) == keys
    assert set(norm(option_row())["rows"][0]) == keys | {"option"}


@pytest.mark.parametrize("bad", [{"option": "P36000"}, {"option": {**opt(), "side": "sell"}},
                                 {"option": opt(strike="36000")}, {"option": opt(expiry_year=2027.5)}])
def test_option_wrong_shape_is_bad(bad):
    with pytest.raises(Bad):
        check_result(result(row(form="option", **bad)))


def test_option_schema_is_the_statement_schema():
    from statement_read.result import _OPTION_SCHEMA

    items = fill_history.TOOL_INPUT_SCHEMA["properties"]["rows"]["items"]
    assert items["properties"]["option"] is _OPTION_SCHEMA
    assert "option" in items["required"]
