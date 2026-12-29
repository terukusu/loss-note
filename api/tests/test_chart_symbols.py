"""銘柄 → 公開の相場データの記号（Issue #431・設計書 C128）。core の読み（C93）と fixture で突き合わせる。"""

import pytest
from helpers.records import load_fixture

from loss_note_api import chart_dukascopy, chart_symbols
from loss_note_api.chart_symbols import (
    ALIASES,
    SYMBOLS,
    UNSUPPORTED,
    derivative_thing_of,
    symbol_for,
    symbol_of_text,
)

FX = load_fixture("chart-symbols.json")
# core の同じ物の鍵 → 記号
BY_ID = {**{f"alias:{k}": s for k, s in SYMBOLS.items()}, **{f"fx:{k}": v for k, v in chart_symbols._FX.items()}}
# 同じ物でも足の値と通貨が違うので当てない（円建ての仮想通貨）・大きさの印だけの名前（取引所の先物とみなす）
NOT_USED = {"BTC/JPY", "BTC円", "日経225mini"}


def trade(**record) -> dict:
    return {"record": {"instrumentId": "I1", **record}, "snapshot": {}}


def test_aliases_are_the_same_as_core():
    assert set(ALIASES) == set(SYMBOLS)
    assert set(ALIASES) | set(UNSUPPORTED) == set(FX["groups"])
    for key, names in UNSUPPORTED.items():
        assert list(names) == FX["groups"][key]["names"], key
    for key, names in ALIASES.items():
        assert list(names) == FX["groups"][key]["names"], key
        assert SYMBOLS[key].kind == FX["groups"][key]["kind"], key


@pytest.mark.parametrize("case", FX["cases"], ids=lambda c: c["name"] or "空")
def test_cases_match_core(case):
    want = None if case["derivative"] or case["name"] in NOT_USED else BY_ID.get(case["id"])
    assert symbol_of_text(case["name"]) == want


def test_no_symbol_for_unsupported_things():
    for key in UNSUPPORTED:
        for name in FX["groups"][key]["names"]:
            assert symbol_of_text(name) is None, name


@pytest.mark.parametrize("name,underlying,want", [
    ("日本225", None, "xyz:JP225"),
    ("日本225円", None, "xyz:JP225"),
    ("NKY", None, "xyz:JP225"),
    # ドル建ての日経平均・レバレッジ商品は値が違うので決めない
    ("日本225ドル", None, None),
    ("日経ドル", None, None),
    ("日経レバ", None, None),
    ("架空の口座の名前", "日経平均", "xyz:JP225"),
    # 片方でも別の物・足の無い物と読めたら決めない（両方の向き）
    ("日本225", "TOPIX", None),
    ("NYダウ", "日経225", None),
    ("日経225", "ダウ", None),
    ("ダウ", "S&P500", None),
    ("プラチナ", "金", None),
    ("ドイツ40", "日経225", None),
    ("VIX", "S&P500", None),
    ("ユーロ/円", "ドル円", None),
    ("BTC/JPY", "ビットコイン", None),
    # 読めない文字の中に別の物の書き方がある
    ("米国30 ミリオン口座", "日経225", None),
    ("TOPIX連動", "日経225", None),
    ("架空 US 30 cash", "S&P500", None),
    ("豪ドル/円 ラッキー", "ドル円", None),
    ("日経225（架空口座）", "日経225", "xyz:JP225"),
    ("ダウンタウン口座", "日経225", "xyz:JP225"),
    ("架空資金 A", "日経225", "xyz:JP225"),
    ("日経225", "日経平均株価", "xyz:JP225"),
    ("日経225", "  ", "xyz:JP225"),
    # 先物・大きさ・限月の印は原資産の側でも見る
    ("日経225", "日経225mini", None),
    ("日経225", "日経225先物", None),
    ("日経225", "日経225 2703", None),
    ("日経225", "日経225 27/03", None),
    ("NK225M", "日経225", None),
    ("NK225MH2027", "日経225", None),
    ("ES", "S&P500", None),
    ("ESH27", "S&P500", None),
    ("COMEX金", "金", None),
    ("金", "GCZ6", None),
    # 2 つの株に読める書き方
    ("GOOGL", None, "xyz:GOOGL"),
    ("グーグル", None, None),
    ("Alphabet", None, None),
    ("GOOG", None, None),
    ("GOOG", "GOOGL", None),
    ("アルファベット", "GOOGL", None),
    ("TSMC", None, None),
    ("TSM", None, "xyz:TSM"),
    ("米国500", "日経225", None),  # 違う物
    ("日経225mini 2703", "日経225", None),  # 名前に大きさの印
    ("日経225 先物", "日経225", None),
    ("マイクロソフト", None, "xyz:MSFT"),
    ("マイクロソフト株", "MSFT", "xyz:MSFT"),
    ("Micron Technology", "MU", "xyz:MU"),
    ("NVDA", None, "xyz:NVDA"),
    ("CHWY", None, None),
    (None, None, None),
])  # fmt: skip
def test_name_and_underlying(name, underlying, want):
    sym = symbol_for(trade(), {"name": name, "underlying": underlying})
    assert (sym.coin if sym else None) == want


@pytest.mark.parametrize("record,inst", [
    ({}, {"productForm": "future"}),
    ({}, {"productForm": "option"}),
    ({"legs": [{"contractMonth": "2027-03"}]}, {}),
    ({"contractMonth": "2027-03"}, {}),
])  # fmt: skip
def test_other_futures_and_options_are_not_replaced(record, inst):
    """日経 225 のほかの先物・オプションは、指数の足があっても代用しない（限月とのずれを測っていない）"""
    for name in ("S&P500", "ナスダック100", "金", "WTI原油", "ビットコイン", "ドル円", "NVDA", "TOPIX", "VIX",
                 "NYダウ"):  # fmt: skip
        assert symbol_for(trade(**record), {"name": name, **inst}) is None, name
        assert symbol_for(trade(**record), {"name": name, **inst}, chart_dukascopy.SYMBOLS) is None, name


def test_kind_other_than_the_table_is_not_used():
    assert symbol_for(trade(), {"name": "日経225", "underlyingKind": "stock"}) is None


# ── 日経 225 の先物・オプション（#443・C137）──

@pytest.mark.parametrize("case", FX["derivatives"], ids=lambda c: c["name"])
def test_derivative_names_match_core(case):
    """core が日経 225 と読む名前だけが当たる"""
    thing = derivative_thing_of(case["name"])
    assert thing == {"alias:nikkei225": "nikkei225", "alias:nikkeivi": "nikkeivi"}.get(case["id"])
    ours = thing is not None
    form = "option" if case["option"] else "future"
    for table, coin in ((chart_symbols.HYPERLIQUID, "xyz:JP225"), (chart_dukascopy.SYMBOLS, "JPNIDXJPY")):
        got = symbol_for(trade(), {"name": case["name"], "productForm": form}, table)
        assert (got.coin if got else None) == (coin if ours else None)
        if got:
            assert got.currency == "JPY" and got.tolerance == (
                None if case["option"] or thing == "nikkeivi" else 0.015)


@pytest.mark.parametrize("name,underlying,want", [
    ("NK225M", "日経225", True),
    ("NK225MH2027", None, True),
    ("OSE NK225MCH27", None, True),
    ("大阪 日経225先物", None, True),
    ("日経225先物 27/03/12", None, True),
    ("架空の口座の取引", "日経225", True),
    ("225先物", None, True),
    ("225ミニ 27/03", "日経225", True),
    ("日経225mini 12限月", None, True),
    ("日経225先物 18/12", None, True),
    # 読めない物の名前に先物の言葉が付く = 別の先物
    ("長期国債先物", "日経225", False),
    ("REIT先物", "日経225", False),
    ("CORE30先物", "日経225", False),
    ("架空の銀行業先物", "日経225", False),
    ("架空の気候変動指数先物 27/03", "日経225", False),
    ("225", None, False),
    ("日経 2510", None, False),
    ("日経先物 2703", None, True),
    ("先物", "日経平均", True),
    ("日経225mini 2703", "日経225", True),
    ("日経225先物", "日経225mini", True),
    (None, "日経225", True),
    # もう片方が別の物・別の物を思わせる
    ("TOPIX先物", "日経225", False),
    ("日経225先物", "TOPIX", False),
    ("日経VI先物", "日経225", False),
    ("日経300先物", "日経225", False),
    ("架空VI先物", "日経225", False),
    ("架空の配当先物", "日経225", False),
    ("NKD", "日経225", False),
    ("ESH27", "日経225", False),
    ("日経225先物ベア", "日経225", False),
    ("日経225 1570", "日経225", False),
    ("日経2252703", None, False),
    # 形態は先物なのに、名前がオプション
    ("日経225オプション", "日経225", False),
    ("日経225 C40000", "日経225", True),
    (None, None, False),
])  # fmt: skip
def test_nikkei_future_names(name, underlying, want):
    sym = symbol_for(trade(), {"name": name, "underlying": underlying, "productForm": "future"})
    assert (sym is not None) is want


@pytest.mark.parametrize("name", [
    "日経225オプション 27年3月限 プット 40,000円", "日経225 C40000 2703", "日経225 27-03 P38500",
    "日経225ウィークリーオプション 27/03/05", "日経225 40000 コール 27/03", "日経225",
    "日経225miniOP", "225オプション", "日経225オプション 27年3月第2週限 C52000",
])  # fmt: skip
def test_nikkei_option_names(name):
    for over, inst in (({}, {"productForm": "option"}), ({"legs": [{"contractMonth": "2027-03"}]}, {})):
        sym = symbol_for(trade(**over), {"name": name, **inst})
        assert sym is not None and sym.tolerance is None


def test_contract_month_alone_is_a_future():
    assert symbol_for(trade(contractMonth="2027-03"), {"name": "日経225"}).tolerance == 0.015
    assert symbol_for(trade(), {"name": "日経225"}).tolerance == 0.005
    assert symbol_for(trade(), {"name": "日経225先物", "productForm": "spotCfd"}) is None
    assert symbol_for(trade(), {"name": "日経225先物", "productForm": "future", "underlyingKind": "stock"}) is None


def test_kind_of_stock_and_commodity_with_same_word():
    assert symbol_for(trade(), {"name": "GOLD", "underlyingKind": "stock"}) is None
    assert symbol_for(trade(), {"name": "GOLD", "underlyingKind": "commodity"}).coin == "xyz:GOLD"


def test_missing_instrument():
    assert symbol_for(trade(), None) is None


# ── 日経平均VI の先物（#469・C143）──


@pytest.mark.parametrize("name,underlying,want", [
    ("日経平均VI先物", "日経平均VI", True),
    ("VI先物27年01月限", "日経平均VI", True),
    ("VI先物", None, True),
    ("ＶＩ先物 2701", None, True),
    ("VI先物", "VI", True),
    ("日経平均ボラティリティー・インデックス先物", None, True),
    ("架空の口座の取引", "日経平均VI", True),
    # 米国の VIX・2 つの物に読める・取引所に無い商品・別の物を思わせる
    ("VIX先物", "VIX", False),
    ("VIX先物", None, False),
    ("米国VI先物", None, False),
    ("VI先物", "VIX", False),
    ("VI先物", "S&P500", False),
    ("日経平均VI先物", "日経225", False),
    ("日経225先物", "VI", False),
    ("VIミニ先物", None, False),
    ("日経平均VI先物", "VIミニ", False),
    ("日経平均VIオプション", "日経平均VI", False),
    ("架空VI先物", None, False),
    ("架空のボラ先物", "日経平均VI", False),
])  # fmt: skip
def test_nikkei_vi_futures(name, underlying, want):
    inst = {"name": name, "underlying": underlying, "productForm": "future"}
    for table, coin in ((chart_symbols.HYPERLIQUID, "xyz:JP225"), (chart_dukascopy.SYMBOLS, "JPNIDXJPY")):
        sym = symbol_for(trade(), inst, table)
        assert (sym and (sym.coin, sym.tolerance)) == ((coin, None) if want else None)
    assert chart_symbols.chart_proxy(trade(), inst) == ("nikkeivi" if want else None)


@pytest.mark.parametrize("record,form", [
    ({}, "spotCfd"), ({}, "option"), ({"legs": [{"contractMonth": "2027-03"}]}, "future"),
])  # fmt: skip
def test_nikkei_vi_other_forms_are_not_replaced(record, form):
    inst = {"name": "日経平均VI", "underlying": "日経平均VI", "productForm": form}
    assert symbol_for(trade(**record), inst) is None and chart_symbols.chart_proxy(trade(**record), inst) is None


def test_chart_proxy_is_only_for_another_thing():
    assert chart_symbols.chart_proxy(trade(), {"name": "日経225先物", "productForm": "future"}) is None
    assert chart_symbols.chart_proxy(trade(contractMonth="2027-01"), {"name": "日経平均VI"}) == "nikkeivi"
    assert chart_symbols.chart_proxy(trade(), None) is None


@pytest.mark.parametrize("name,underlying,want", [
    ("VI先物", "米国", False),
    ("VI先物", "CBOE", False),
    ("VI先物 27/01", "シカゴ", False),
    ("VI先物", "指数", False),
    ("米国", "VI", False),
    ("VI先物", None, True),
    ("VI先物", "先物", True),
    ("VI先物", "VI", True),
    ("VI先物", "日経平均VI", True),
    ("日経平均VI先物", "VI", True),
])  # fmt: skip
def test_bare_vi_needs_a_readable_other_text(name, underlying, want):
    inst = {"name": name, "underlying": underlying, "productForm": "future"}
    assert (symbol_for(trade(), inst) is not None) == want
    assert chart_symbols.chart_proxy(trade(), inst) == ("nikkeivi" if want else None)
