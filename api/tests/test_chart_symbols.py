"""銘柄 → 公開の相場データの記号（Issue #431・設計書 C128）。core の読み（C93）と fixture で突き合わせる。"""

import pytest
from helpers.records import load_fixture

from loss_note_api import chart_symbols
from loss_note_api.chart_symbols import ALIASES, SYMBOLS, UNSUPPORTED, symbol_for, symbol_of_text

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
    ({}, {"underlyingKind": "stock"}),
])  # fmt: skip
def test_futures_options_and_other_kinds_are_not_replaced(record, inst):
    assert symbol_for(trade(**record), {"name": "日経225", **inst}) is None


def test_kind_of_stock_and_commodity_with_same_word():
    assert symbol_for(trade(), {"name": "GOLD", "underlyingKind": "stock"}) is None
    assert symbol_for(trade(), {"name": "GOLD", "underlyingKind": "commodity"}).coin == "xyz:GOLD"


def test_missing_instrument():
    assert symbol_for(trade(), None) is None
