"""取り出し元の口の約束（Issue #463・設計書 C141・ADR-0042）。どの実装も同じ検査を通る。

足 = ``chart_source.ChartSource``、オプションの気配 = ``option_prices.QuoteSource``。取り出し元を足したら、
``CHARTS`` か ``QUOTES`` に合成の相手（架空の値を返す代わり）を 1 つ足す。登録した名前に相手が無ければ失敗する。
手順は docs/data-sources.md。通信はしない。値・取引はすべて架空。
"""

import json
import os
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import pytest
import test_chart_dukascopy as duka
import test_chart_iv as iv
import test_chart_make as hyper
import test_option_prices as big
from helpers.memory_store import MemoryStore

from loss_note_api import bars, chart_source, option_bigquery, option_prices, schema, underlying_prices
from loss_note_api.chart_source import ChartSource, SourceUnavailable
from loss_note_api.option_prices import MonthQuery, PricesUnavailable, QuoteSource, Rows

ROOT = Path(__file__).parents[2]
FIXTURE = ROOT / "tests/fixtures/records/price-sources.json"
HOUR = 3_600_000
# 失敗の理由は決まった形の短い語だけ
REASON = re.compile(r"[a-zA-Z]{2,24}", re.ASCII)


# ── 足 ──


@dataclass
class Chart:
    source: ChartSource
    now: int
    sent: Callable[[], int]  # 相手に送った要求の数
    fail: Callable[[], None]  # これから先、相手は落ちる
    # 場面の銘柄（日経225 を扱わない取り出し元は、扱う銘柄の名前と通貨を渡す）
    name: str = "日経225"
    currency: str = "JPY"
    form: str = "spotCfd"


def _hyperliquid() -> Chart:
    up = hyper.Upstream()
    now = duka.utc(2027, 1, 29, 3)
    source = chart_source.HyperliquidSource(open_fn=up.open, monotonic=lambda: 100.0)
    return Chart(source, now, lambda: len(up.requests), lambda: setattr(up, "reply", OSError("https://example.com/x")))


def _dukascopy() -> Chart:
    s3 = duka.S3(50_000_000)
    source = duka.DukascopySource(duka.Creds(), lambda _files, _bytes: True, connect=s3.connect,
                                  clock=lambda: duka.NOW / 1000, monotonic=lambda: 100.0)  # fmt: skip
    return Chart(source, duka.NOW, lambda: len(s3.paths), lambda: setattr(s3, "reply", OSError("example.com/x")))


def _iv() -> Chart:
    table = iv.IvTable()
    return Chart(iv.source_of(table, duka.NOW), duka.NOW, lambda: len(table.queries),
                 lambda: setattr(table, "reply", OSError(iv.TABLE)), name="日経平均VI先物", form="future")  # fmt: skip


CHARTS: dict[str, Callable[[], Chart]] = {"iv": _iv, "hyperliquid": _hyperliquid, "dukascopy": _dukascopy}


def test_every_source_has_a_stand_in():
    assert set(CHARTS) == set(chart_source.SOURCES)
    assert set(QUOTES) == set(option_prices.SOURCES)


def trade(name: str, currency: str = "JPY", form: str = "spotCfd") -> tuple[dict, dict]:
    inst = {"name": name, "priceCurrency": currency, "productForm": form}
    return {"record": {}, "snapshot": {"instrument": inst}}, inst


@pytest.fixture(params=sorted(CHARTS))
def chart(request) -> Chart:
    return CHARTS[request.param]()


def symbol_of(chart: Chart):
    symbol = chart.source.symbol_for(*trade(chart.name, chart.currency, chart.form))
    assert symbol is not None
    return symbol


def test_chart_symbol(chart):
    s = symbol_of(chart)
    assert 1 <= len(s.coin) <= bars.TEXT_MAX and s.currency == chart.currency
    assert 1 <= len(chart.source.name) <= bars.TEXT_MAX
    assert chart.source.symbol_for(*trade("架空の会社XYZ")) is None
    # 銘柄を決めるだけでは送らない
    assert chart.sent() == 0


def test_chart_range(chart):
    assert chart.source.available_bars > 0 and isinstance(chart.source.bundles, bool)
    assert chart.source.available_until(chart.now) <= chart.now


@pytest.mark.parametrize("tf", ["5m", "1h", "4h"])
def test_chart_fetch(chart, tf):
    """頼んだ期間の足を時刻の順に返す。足の文書にそのまま入る形"""
    source, step = chart.source.session(), bars.TIMEFRAME_MS[tf]
    end = duka.utc(2027, 1, 28)
    start = end - 60 * step
    rows = source.fetch(symbol_of(chart).coin, tf, start, end, 110.0, (end - step, end))
    assert len(rows) >= 40 and chart.sent() > 0
    assert all(r["time"] % step == 0 for r in rows)
    times = [r["time"] for r in rows]
    assert times == sorted(set(times)) and times[-1] < source.available_until(chart.now)
    # まとめて取る取り出し元（日・月ごとのファイル）だけは、後ろに余分が付いてよい
    assert chart.source.bundles or times[-1] <= end
    value, issues = schema.validate_bars(
        {"timeframe": tf, "symbol": symbol_of(chart).coin, "source": source.name, "bars": rows})  # fmt: skip
    assert issues == [] and value["bars"] == rows


def test_chart_deadline(chart):
    """締め切りを過ぎていれば、送らずに失敗する"""
    end = duka.utc(2027, 1, 28)
    with pytest.raises(SourceUnavailable) as e:
        chart.source.session().fetch(symbol_of(chart).coin, "1h", end - 60 * HOUR, end, 100.0)
    assert REASON.fullmatch(e.value.args[0]) and chart.sent() == 0


def test_chart_failure_is_a_short_reason(chart):
    chart.fail()
    end = duka.utc(2027, 1, 28)
    with pytest.raises(SourceUnavailable) as e:
        chart.source.session().fetch(symbol_of(chart).coin, "1h", end - 60 * HOUR, end, 110.0)
    assert len(e.value.args) == 1 and REASON.fullmatch(e.value.args[0])
    assert e.value.__suppress_context__ or e.value.__context__ is None


def test_registered_sources_match_the_screen():
    """画面の出どころの説明と、日経225 の値だと分かる記号（画面の側は tests/ui/price-data.test.ts）"""
    got = []
    for name in sorted(CHARTS):
        c = CHARTS[name]()
        index = c.source.symbol_for(*trade("日経225"))
        assert index is None or underlying_prices.is_index_symbol(index.coin)
        got.append({"source": c.source.name, "symbol": symbol_of(c).coin, "nikkei225": index and index.coin})
    if os.environ.get("UPDATE_FIXTURES"):
        FIXTURE.write_text(json.dumps({"charts": got}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    assert json.loads(FIXTURE.read_text(encoding="utf-8")) == {"charts": got}


def test_document_lists_the_settings():
    """docs/data-sources.md の環境変数と名前が、実際のものと同じ"""
    doc = (ROOT / "docs/data-sources.md").read_text(encoding="utf-8")
    names = {chart_source.SOURCES_VAR, chart_source.DUKASCOPY_ROLE_VAR, option_prices.SOURCE_VAR,
             chart_source.IV_TABLE_VAR, chart_source.IV_LOCATION_VAR, chart_source.IV_COLUMNS_VAR,
             option_bigquery.TABLE_VAR, option_bigquery.LOCATION_VAR}  # fmt: skip
    assert set(re.findall(r"LOSS_NOTE_[A-Z_]+", doc)) == names
    assert all(f"`{n}`" in doc for n in (*chart_source.SOURCES, *option_prices.SOURCES))


# ── オプションの気配 ──


@dataclass
class Quote:
    source: QuoteSource
    sent: Callable[[], int]
    fail: Callable[[], None]


T0 = big.T0
# 2027-01（第 2 金曜 = 8 日）のプット 37,000 と 36,000 の 3 時間
QUERY = MonthQuery(date(2027, 1, 1), date(2027, 1, 7), (36_000, 37_000), (2,), T0, T0 + 3 * HOUR)
# どの実装の合成の相手も、この気配を返す
EXPECTED = {(2, 37_000): [(T0 + HOUR - 1000, 310.0), (T0 + 2 * HOUR - 1000, None)],
            (2, 36_000): [(T0 + HOUR - 1000, 125.0)]}  # fmt: skip


def _bigquery() -> Quote:
    up = big.Upstream()
    source = option_bigquery.BigQueryQuotes(
        big.TABLE, big.LOCATION, big.PROJECT, MemoryStore(), lambda: T0,
        open_fn=up.open, monotonic=lambda: 100.0)  # fmt: skip
    return Quote(source, lambda: len(up.queries), lambda: setattr(up, "reply", OSError(big.TABLE)))


QUOTES: dict[str, Callable[[], Quote]] = {"bigquery": _bigquery}


@pytest.fixture(params=sorted(QUOTES))
def quote(request) -> Quote:
    return QUOTES[request.param]()


def test_quote_fetch(quote):
    got: dict[MonthQuery, Rows] = {}
    assert quote.source.fetch([QUERY], 112.0, lambda q, rows: got.update({q: rows})) is None
    assert list(got) == [QUERY] and got[QUERY].points == EXPECTED
    option_prices.check_rows(got[QUERY], QUERY)
    # 行使価格によらず気配を見ていた時間（足の気配の抜けを数える分母）
    assert set(got[QUERY].times) == {T0, T0 + HOUR, T0 + 2 * HOUR}


def test_quote_deadline(quote):
    with pytest.raises(PricesUnavailable) as e:
        quote.source.fetch([QUERY], 100.0, lambda *_: pytest.fail("渡さない"))
    assert REASON.fullmatch(e.value.args[0]) and quote.sent() == 0


def test_quote_failure_is_a_short_reason(quote):
    quote.fail()
    with pytest.raises(PricesUnavailable) as e:
        quote.source.fetch([QUERY], 112.0, lambda *_: pytest.fail("渡さない"))
    assert len(e.value.args) == 1 and REASON.fullmatch(e.value.args[0])


# ── どの実装の結果にも掛かる守り ──


class Fake:
    """足した実装の代わり"""

    def __init__(self, act):
        self.act = act

    def fetch(self, queries, deadline, keep):
        self.act(queries, keep)


def leg_trade() -> dict:
    end = T0 + 3 * HOUR
    legs = [{"id": f"l{k}", "contractMonth": "2027-01", "strike": k, "optionType": "P",
             "entry": {"time": T0, "price": 1},
             "exit": {"kind": "closed", "time": end, "price": 1}} for k in (37_000, 36_000)]  # fmt: skip
    return {"record": {"legs": legs}, "snapshot": {"instrument": {"multiplier": 1000}}}


def good() -> Rows:
    times = {T0 + i * HOUR: T0 + (i + 1) * HOUR - 1000 for i in range(3)}
    return Rows({k: list(v) for k, v in EXPECTED.items()}, times, 4)


def test_another_source_works_without_changes_elsewhere():
    reader = option_prices.OptionPrices(Fake(lambda qs, keep: [keep(q, good()) for q in qs]), lambda: T0)
    res = reader.read(leg_trade())
    assert [len(x["points"]) for x in res["legs"]] == [2, 1] and len(res["times"]) == 3


def bad(**over) -> Rows:
    g = good()
    return Rows(over.get("points", g.points), over.get("times", g.times), 4)


@pytest.mark.parametrize("rows", [
    bad(points={(1, 37_000): EXPECTED[2, 37_000]}),  # 頼んでいない種類
    bad(points={(2, 40_000): EXPECTED[2, 37_000]}),
    bad(points={(2, 37_000): [(T0 + 3 * HOUR, 1.0)]}),  # 期間の外
    bad(points={(2, 37_000): [(T0 + 1, 1.0), (T0 + 2, 1.0)]}),  # 1 時間に 2 つ
    bad(points={(2, 37_000): [(T0 + HOUR, 1.0), (T0, 1.0)]}),
    bad(points={(2, 37_000): [(T0, 0.0)]}),
    bad(points={(2, 37_000): [(T0, float("nan"))]}),
    bad(points={(2, 37_000): [(float(T0), 1.0)]}),
    bad(times={T0: T0 + HOUR}),
    bad(times={}),  # 気配があるのに、見ていた時間に入っていない
])  # fmt: skip
def test_wrong_rows_are_not_used_from_any_source(rows):
    reader = option_prices.OptionPrices(Fake(lambda qs, keep: keep(qs[0], rows)), lambda: T0)
    with pytest.raises(PricesUnavailable, match="shape"):
        reader.read(leg_trade())


def test_unexpected_errors_and_missing_months_are_unavailable(caplog):
    def boom(*_a):
        raise RuntimeError("https://example.com/secret")

    with caplog.at_level("INFO"), pytest.raises(PricesUnavailable, match="^unexpected$"):
        option_prices.OptionPrices(Fake(boom), lambda: T0).read(leg_trade())
    assert "example.com" not in caplog.text
    with pytest.raises(PricesUnavailable, match="^incomplete$"):
        option_prices.OptionPrices(Fake(lambda *_: None), lambda: T0).read(leg_trade())
