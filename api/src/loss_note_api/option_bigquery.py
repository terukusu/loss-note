"""オプションの気配を BigQuery の表から読む実装（Issue #445・設計書 C138・ADR-0041）。

- 口は ``option_prices.QuoteSource``（#463・C141・ADR-0042）
- 読む表は環境変数 ``LOSS_NOTE_OPTION_PRICES_TABLE``（``<PROJECT_ID>.<DATASET>.<TABLE>``）と
  ``LOSS_NOTE_OPTION_PRICES_LOCATION`` で渡した 1 つだけ（列の形は infra/README.md「オプションの気配」）。
  表の名前・限月・行使価格・問い合わせの文はログに出さない
- 問い合わせは限月ごとに 1 本。区切りの列（最終取引日）を必ず SQ の日の前の 7 日に絞り、値はすべてパラメータで渡す
- 行は 1 時間ごと。``last_at`` = その時間に最後に気配を見た時刻、``snapshots`` = 見た回数（0 = 約定だけの行）、
  ``bid_close``・``ask_close`` = 最後の買い気配・売り気配（どちらかが無ければ NULL）。仲値は
  ``option_prices.mid_of`` で作る（幅の開きすぎた気配は使わない）。頼んだ足のほかに、行使価格によらず
  気配を見ていた時間の一覧も同じ問い合わせで返す（足の気配の抜けを画面が数える）
- 送り方・費用の上限・計上・ログの守りは ``bigquery``（IV の足と共有。#484）
"""

import math
import threading
import time
from collections.abc import Callable, Mapping

from loss_note_api import bigquery
from loss_note_api.bigquery import QueryFailed, QueryOverBudget, param
from loss_note_api.logs import log_event
from loss_note_api.option_prices import (
    HOUR_MS,
    Keep,
    MonthQuery,
    PricesOverBudget,
    PricesUnavailable,
    Rows,
    mid_of,
)
from loss_note_api.store import Store

TABLE_VAR = "LOSS_NOTE_OPTION_PRICES_TABLE"
LOCATION_VAR = "LOSS_NOTE_OPTION_PRICES_LOCATION"
MAX_ROWS = 30_000
# 同時に走らせる数（インスタンスごと。足の取り出し元とは別の枠 = 片方が遅くても、もう片方を断らない）
MAX_RUNNING = 2
_RUNNING = threading.BoundedSemaphore(MAX_RUNNING)

# 区切りの列 last_trading_day の絞り込みが無いと表が受け付けない。表は 1 回だけ読み、頼んだ足はそのまま、
# ほかの行使価格は 1 時間に 1 行（行使価格・種類が NULL）にまとめる
SQL = """
SELECT
  UNIX_MILLIS(started_at),
  IF(target_price IN UNNEST(@strikes) AND type IN UNNEST(@kinds), target_price, NULL),
  IF(target_price IN UNNEST(@strikes) AND type IN UNNEST(@kinds), type, NULL),
  UNIX_MILLIS(MAX(last_at)),
  MAX(bid_close),
  MAX(ask_close),
  COUNT(*)
FROM `{table}`
WHERE last_trading_day >= @first_day
  AND last_trading_day <= @last_day
  AND started_at >= @start_at
  AND started_at < @end_at
  AND snapshots > 0
GROUP BY 1, 2, 3
ORDER BY 1, 2, 3
""".strip()

def request_body(q: MonthQuery, table: str, location: str) -> dict:
    """jobs.query の本文"""

    def many(name: str, values: tuple[int, ...]) -> dict:
        return {"name": name, "parameterType": {"type": "ARRAY", "arrayType": {"type": "INT64"}},
                "parameterValue": {"arrayValues": [{"value": str(v)} for v in values]}}  # fmt: skip

    return bigquery.request_body(SQL.replace("{table}", table), location, MAX_ROWS, [
        param("first_day", "DATE", q.first_day.isoformat()),
        param("last_day", "DATE", q.last_day.isoformat()),
        many("strikes", q.strikes),
        many("kinds", q.kinds),
        param("start_at", "TIMESTAMP", bigquery.iso(q.start)),
        param("end_at", "TIMESTAMP", bigquery.iso(q.end)),
    ])  # fmt: skip


def parse_rows(data: object, q: MonthQuery) -> tuple[Rows, int | None]:
    """jobs.query の応答 → 行と、課金された量（書かれていなければ None）。1 行でも形が違えば全部使わない"""
    raw, billed = bigquery.rows_of(data, MAX_ROWS)
    points: dict[tuple[int, int], list[tuple[int, float | None]]] = {}
    times: dict[int, int] = {}
    try:
        for row in raw:
            t, strike, kind, at, bid, ask, n = (cell["v"] for cell in row["f"])
            t, at = int(t), int(at)
            if not q.start <= t < q.end or t % HOUR_MS or not t <= at < t + HOUR_MS:
                raise QueryFailed("shape")
            times[t] = max(at, times.get(t, at))
            if strike is None and kind is None:
                continue
            key = (int(kind), int(strike))
            sides = [None if v is None else float(v) for v in (bid, ask)]
            if (key[0] not in q.kinds or key[1] not in q.strikes or int(n) != 1
                    or not all(v is None or math.isfinite(v) and v >= 0 for v in sides)):  # fmt: skip
                raise QueryFailed("shape")
            series = points.setdefault(key, [])
            if series and series[-1][0] >= t:
                raise QueryFailed("shape")
            series.append((at, mid_of(*sides)))
        return Rows(points, times, len(raw)), billed
    except (KeyError, TypeError, ValueError):
        raise QueryFailed("shape") from None


class BigQueryQuotes:
    """価格の表 1 つの読み手"""

    def __init__(self, table: str, location: str, project: str, store: Store, clock: Callable[[], int], *,
                 open_fn: Callable | None = None, monotonic: Callable[[], float] = time.monotonic):  # fmt: skip
        self._table = bigquery.BigQuery[MonthQuery, Rows](
            project, store, clock, event="option_prices", body=lambda q: request_body(q, table, location),
            parse=lambda data, q: parse_rows(data, q), count=lambda rows: rows.count,
            open_fn=open_fn, monotonic=monotonic)  # fmt: skip

    def fetch(self, queries: list[MonthQuery], deadline: float, keep: Keep) -> None:
        def done(q: MonthQuery, rows: Rows) -> None:
            try:
                keep(q, rows)
            except PricesUnavailable as e:
                raise QueryFailed(e.args[0]) from None

        try:
            self._table.run(queries, deadline, done, _RUNNING)
        except QueryOverBudget as e:
            raise PricesOverBudget(e.args[0]) from None
        except QueryFailed as e:
            raise PricesUnavailable(e.args[0]) from None


def from_env(env: Mapping[str, str], project: str, store: Store, clock: Callable[[], int],
             open_fn: Callable | None = None) -> BigQueryQuotes | None:  # fmt: skip
    """環境変数 → 読み手（未設定・形の誤りは None = 取り出し元なし）"""
    try:
        got = bigquery.table_of(env, TABLE_VAR, LOCATION_VAR, project)
    except ValueError:
        log_event(event="option_prices_unconfigured", reason="shape")
        return None
    return BigQueryQuotes(*got, project, store, clock, open_fn=open_fn) if got else None
