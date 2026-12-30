"""日経 225 の IV の足（Issue #484・設計書 C148・ADR-0043）。日経平均VI の先物の当時のチャートに使う足の取り出し元。

- 読むのは、環境変数 ``LOSS_NOTE_IV_TABLE``（``<PROJECT_ID>.<DATASET>.<TABLE>``）・``LOSS_NOTE_IV_LOCATION`` で渡した
  BigQuery の表 1 つの、時刻（TIMESTAMP）と値（%。残存 30 日にそろえた ATM の IV）の 2 列だけ。列の名前は
  ``LOSS_NOTE_IV_COLUMNS``（``<時刻の列>,<値の列>``。空 = ``time,value``）
- 送り方・費用の上限・1 日の計上・ログの守りは ``bigquery``（オプションの気配と共有）
- 1 分ごとの値を表の側で足に組む（``SQL``）: 始値 = 最初・高値 = 最大・安値 = 最小・終値 = 最後。区切りは UTC で、
  ``bar_frames.aggregate`` と同じ。値の無い（NULL・数でない・範囲の外の）行は使わず、値の無い時間の足は作らない。
  出来高は無い
- 記号が決まるのは日経平均VI の先物だけ（``chart_symbols.chart_proxy``）。日経 225 の先物・オプションには使わない
- 週末・年末年始をまたいでも前の足が残るよう、頼まれた始まりより ``LEAD_MS`` だけ前から読む（切り出しは呼ぶ側）
- 表の最近の行は入れ直されるので、``SETTLE_MS`` より新しい時間は「まだ無い」とする。取引の期間が最近なのに、値がその
  手前で止まっているときは一時の失敗（``late``）にして、日経 225 で決めてしまわない
"""

import math
import re
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass

from loss_note_api import bigquery, chart_symbols
from loss_note_api.bars import TIMEFRAME_MS
from loss_note_api.bigquery import QueryFailed, QueryOverBudget, param
from loss_note_api.chart_source import (
    IV_COLUMNS_VAR,
    IV_LOCATION_VAR,
    IV_TABLE_VAR,
    SourceOverBudget,
    SourceTooWide,
    SourceUnavailable,
)
from loss_note_api.chart_symbols import Symbol
from loss_note_api.logs import log_event
from loss_note_api.store import Store

HOUR_MS = 3_600_000
DAY_MS = 24 * HOUR_MS
COLUMNS = ("time", "value")
_COLUMN = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,299}", re.ASCII)
LEAD_MS = 7 * DAY_MS
SETTLE_MS = 3 * HOUR_MS
# 取引の期間の終わりがこれより最近なら、値がそこまで届いているかを見る（届いていないと言う遅れの幅は LATE_GAP_MS）
LATE_WITHIN_MS = 3 * DAY_MS
LATE_GAP_MS = 4 * HOUR_MS
MAX_ROWS = 8_000
# IV としてあり得る範囲（%）
MIN_VALUE, MAX_VALUE = 0.01, 1_000.0
# 扱う時間足: 1 分の値から組める足（1 分足は点になるので作らない・週足から上は UTC の区切りが 1 日で割り切れない）
TIMEFRAMES = frozenset({"5m", "15m", "30m", "1h", "4h", "1d"})
MAX_RUNNING = 2
_RUNNING = threading.BoundedSemaphore(MAX_RUNNING)

SQL = """
SELECT
  DIV(UNIX_SECONDS(`{time}`), @step) * @step * 1000,
  ARRAY_AGG(`{value}` ORDER BY `{time}` LIMIT 1)[OFFSET(0)],
  MAX(`{value}`),
  MIN(`{value}`),
  ARRAY_AGG(`{value}` ORDER BY `{time}` DESC LIMIT 1)[OFFSET(0)]
FROM `{table}`
WHERE `{time}` >= @start_at
  AND `{time}` < @end_at
  AND `{value}` >= @min_value
  AND `{value}` < @max_value
GROUP BY 1
ORDER BY 1
""".strip()


@dataclass(frozen=True)
class IvQuery:
    step: int  # 足の長さ（ミリ秒）
    start: int  # 最初の足の始まり
    end: int  # この時刻より前まで（足の区切り）


def request_body(q: IvQuery, table: str, location: str, columns: tuple[str, str] = COLUMNS) -> dict:
    sql = SQL.replace("{table}", table).replace("{time}", columns[0]).replace("{value}", columns[1])
    return bigquery.request_body(sql, location, MAX_ROWS, [
        param("step", "INT64", str(q.step // 1000)),
        param("start_at", "TIMESTAMP", bigquery.iso(q.start)),
        param("end_at", "TIMESTAMP", bigquery.iso(q.end)),
        param("min_value", "FLOAT64", str(MIN_VALUE)),
        param("max_value", "FLOAT64", str(MAX_VALUE)),
    ])  # fmt: skip


def parse_rows(data: object, q: IvQuery) -> tuple[list[dict], int | None]:
    """応答 → 足の並び（小数 2 桁）と、課金された量。1 行でも形が違えば全部使わない"""
    raw, billed = bigquery.rows_of(data, MAX_ROWS)
    out: list[dict] = []
    try:
        for row in raw:
            cells = [cell["v"] for cell in row["f"]]
            t, values = int(cells[0]), [float(v) for v in cells[1:]]
            o, high, low, c = values
            if t % q.step or not q.start <= t < q.end or (out and t <= out[-1]["time"]):
                raise QueryFailed("shape")
            if (not all(math.isfinite(v) for v in values)
                    or not MIN_VALUE <= low <= min(o, c) <= max(o, c) <= high < MAX_VALUE):  # fmt: skip
                raise QueryFailed("shape")
            out.append({"time": t, "open": round(o, 2), "high": round(high, 2), "low": round(low, 2),
                        "close": round(c, 2)})  # fmt: skip
        return out, billed
    except (KeyError, IndexError, TypeError, ValueError):
        raise QueryFailed("shape") from None


class IvSource:
    """``chart_source.ChartSource`` の実装"""

    name = "BigQuery"
    available_bars = 10_000_000  # 本数では限らない（表に無い期間は足が無いだけ）
    bundles = False

    def __init__(self, table: str, location: str, project: str, store: Store, clock: Callable[[], int], *,
                 columns: tuple[str, str] = COLUMNS, open_fn: Callable | None = None,
                 monotonic: Callable[[], float] = time.monotonic):  # fmt: skip
        self._clock = clock
        self._table = bigquery.BigQuery[IvQuery, list[dict]](
            project, store, clock, event="chart_iv", body=lambda q: request_body(q, table, location, columns),
            parse=parse_rows, count=len, open_fn=open_fn, monotonic=monotonic)  # fmt: skip

    def symbol_for(self, trade: dict, instrument: dict | None) -> Symbol | None:
        if chart_symbols.chart_proxy(trade, instrument) is None:
            return None
        return chart_symbols.symbol_for(trade, instrument, chart_symbols.IV)

    def session(self) -> "IvSource":
        return self  # 上限は 1 本ごとと 1 日の合計で足りる

    def available_until(self, now: int) -> int:
        return now - SETTLE_MS

    def fetch(self, coin: str, timeframe: str, start: int, end: int, deadline: float,
              need: tuple[int, int] | None = None) -> list[dict]:  # fmt: skip
        if timeframe not in TIMEFRAMES:
            raise SourceTooWide("timeframe")
        step = TIMEFRAME_MS[timeframe]
        first = start - LEAD_MS
        q = IvQuery(step, first - first % step, end - end % step + step)
        got: list[dict] = []
        try:
            self._table.run([q], deadline, lambda _q, rows: got.extend(rows), _RUNNING)
        except QueryOverBudget as e:
            raise SourceOverBudget(e.args[0]) from None
        except QueryFailed as e:
            raise SourceUnavailable(e.args[0]) from None
        self._check_late(got, q, need)
        return got

    def _check_late(self, rows: list[dict], q: IvQuery, need: tuple[int, int] | None) -> None:
        until = min(need[1], q.end) if need else 0
        if self._clock() - until > LATE_WITHIN_MS:
            return
        last = rows[-1]["time"] + q.step if rows else 0
        if last < until - LATE_GAP_MS:
            raise SourceUnavailable("late")


def from_env(env: Mapping[str, str], project: str, store: Store, clock: Callable[[], int],
             open_fn: Callable | None = None) -> IvSource | None:  # fmt: skip
    """環境変数 → 取り出し元（未設定・形の誤りは None = 使わない）"""
    columns = tuple(c.strip() for c in (env.get(IV_COLUMNS_VAR) or ",".join(COLUMNS)).split(","))
    try:
        got = bigquery.table_of(env, IV_TABLE_VAR, IV_LOCATION_VAR, project)
        if got is None or len(columns) != 2 or not all(_COLUMN.fullmatch(c) for c in columns):
            raise ValueError
    except ValueError:
        log_event(event="chart_source_unconfigured", var=IV_TABLE_VAR)
        return None
    return IvSource(*got, project, store, clock, columns=columns, open_fn=open_fn)
