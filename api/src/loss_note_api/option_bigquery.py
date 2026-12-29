"""オプションの気配を BigQuery の表から読む実装（Issue #445・設計書 C138・ADR-0041）。

- 口は ``option_prices.QuoteSource``（#463・C141・ADR-0042）
- 読む表は環境変数 ``LOSS_NOTE_OPTION_PRICES_TABLE``（``<PROJECT_ID>.<DATASET>.<TABLE>``）と
  ``LOSS_NOTE_OPTION_PRICES_LOCATION`` で渡した 1 つだけ（列の形は infra/README.md「オプションの気配」）。
  表の名前・限月・行使価格・問い合わせの文はログに出さない
- 問い合わせは限月ごとに 1 本。区切りの列（最終取引日）を必ず SQ の日の前の 7 日に絞り、値はすべてパラメータで渡す
- 行は 1 時間ごと。``last_at`` = その時間に最後に気配を見た時刻、``snapshots`` = 見た回数（0 = 約定だけの行）、
  ``mid_close`` = 最後の仲値（買い気配か売り気配が無ければ NULL）。頼んだ足のほかに、行使価格によらず
  気配を見ていた時間の一覧も同じ問い合わせで返す（足の気配の抜けを画面が数える）
- 費用: ジョブごとに ``maximumBytesBilled``、全利用者の 1 日の合計に ``DAILY_BYTES``（保存先の計上
  ``option_price_spend/{UTC の日付}``）。送る前に上限の量で計上し、読めたら課金された量に直す。
  送っていない・課金されないと決まっている失敗は計上を戻し、分からない失敗（時間切れ・途中の切断・形の誤り）は
  上限の量のまま
- BigQuery は REST の ``jobs.query`` を標準の urllib で呼ぶ（依存を足さない）。アクセス トークンは
  メタデータ サーバーから要求ごとに取り、保存しない。転送・プロキシ・再試行なし
"""

import json
import math
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Mapping
from datetime import UTC, datetime

from loss_note_api.chart_source import SourceUnavailable, _default_open, within
from loss_note_api.logs import log_event
from loss_note_api.option_prices import (
    HOUR_MS,
    Keep,
    MonthQuery,
    PricesOverBudget,
    PricesUnavailable,
    Rows,
)
from loss_note_api.store import Store, StoreUnavailable

TABLE_VAR = "LOSS_NOTE_OPTION_PRICES_TABLE"
LOCATION_VAR = "LOSS_NOTE_OPTION_PRICES_LOCATION"
_TABLE = re.compile(r"[a-z][a-z0-9-]{4,28}[a-z0-9]\.[A-Za-z0-9_]{1,1024}\.[A-Za-z0-9_-]{1,1024}", re.ASCII)
_LOCATION = re.compile(r"[A-Za-z]{2}|[a-z]+-[a-z]+[0-9]{1,2}", re.ASCII)
_PROJECT = re.compile(r"[a-z][a-z0-9-]{4,28}[a-z0-9]", re.ASCII)

TOKEN_URL = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"
SCOPE = "https://www.googleapis.com/auth/bigquery.readonly"
QUERY_URL = "https://bigquery.googleapis.com/bigquery/v2/projects/{project}/queries"

MIB = 1024 * 1024
JOB_BYTES = 64 * MIB  # 1 本の問い合わせで課金されてよい量（ひと月ぶんの表の大きさより上）
DAILY_BYTES = 5 * 1024 * MIB  # 1 日の合計（全利用者）
MAX_ROWS = 30_000
MAX_RESPONSE_BYTES = 6 * MIB
MAX_TOKEN_BYTES = 16 * 1024
JOB_SECONDS = 9.0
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
  MAX(mid_close),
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

# ログに出してよい BigQuery の理由（文書にある決まった語）
_REASONS = frozenset({
    "accessDenied", "backendError", "billingNotEnabled", "billingTierLimitExceeded", "bytesBilledLimitExceeded",
    "invalid", "invalidQuery", "notFound", "quotaExceeded", "rateLimitExceeded", "responseTooLarge", "timeout",
})  # fmt: skip
# 課金されないと公式の料金表にある失敗（誤りを返した問い合わせ）のうち、問い合わせの側の誤りと分かるもの
_FREE = frozenset({
    "accessDenied", "billingNotEnabled", "bytesBilledLimitExceeded", "invalid", "invalidQuery", "notFound",
    "quotaExceeded", "rateLimitExceeded",
})  # fmt: skip


def _iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def request_body(q: MonthQuery, table: str, location: str) -> dict:
    """jobs.query の本文"""

    def one(name: str, kind: str, value: str) -> dict:
        return {"name": name, "parameterType": {"type": kind}, "parameterValue": {"value": value}}

    def many(name: str, values: tuple[int, ...]) -> dict:
        return {"name": name, "parameterType": {"type": "ARRAY", "arrayType": {"type": "INT64"}},
                "parameterValue": {"arrayValues": [{"value": str(v)} for v in values]}}  # fmt: skip

    return {
        "query": SQL.replace("{table}", table),
        "useLegacySql": False,
        "location": location,
        "maximumBytesBilled": str(JOB_BYTES),
        "timeoutMs": int(JOB_SECONDS * 1000),
        "jobTimeoutMs": str(int(JOB_SECONDS * 1000)),
        "maxResults": MAX_ROWS,
        "parameterMode": "NAMED",
        "queryParameters": [
            one("first_day", "DATE", q.first_day.isoformat()),
            one("last_day", "DATE", q.last_day.isoformat()),
            many("strikes", q.strikes),
            many("kinds", q.kinds),
            one("start_at", "TIMESTAMP", _iso(q.start)),
            one("end_at", "TIMESTAMP", _iso(q.end)),
        ],
    }


def parse_rows(data: object, q: MonthQuery) -> tuple[Rows, int | None]:
    """jobs.query の応答 → 行と、課金された量（書かれていなければ None）。1 行でも形が違えば全部使わない"""
    if not isinstance(data, dict) or data.get("jobComplete") is not True:
        raise PricesUnavailable("incomplete")
    if data.get("pageToken") or data.get("errors"):
        raise PricesUnavailable("partial")
    raw = data.get("rows", [])
    if not isinstance(raw, list) or len(raw) > MAX_ROWS:
        raise PricesUnavailable("shape")
    points: dict[tuple[int, int], list[tuple[int, float | None]]] = {}
    times: dict[int, int] = {}
    try:
        for row in raw:
            t, strike, kind, at, mid, n = (cell["v"] for cell in row["f"])
            t, at = int(t), int(at)
            if not q.start <= t < q.end or t % HOUR_MS or not t <= at < t + HOUR_MS:
                raise PricesUnavailable("shape")
            times[t] = max(at, times.get(t, at))
            if strike is None and kind is None:
                continue
            key, value = (int(kind), int(strike)), None if mid is None else float(mid)
            if (key[0] not in q.kinds or key[1] not in q.strikes or int(n) != 1
                    or not (value is None or math.isfinite(value) and value > 0)):  # fmt: skip
                raise PricesUnavailable("shape")
            series = points.setdefault(key, [])
            if series and series[-1][0] >= t:
                raise PricesUnavailable("shape")
            series.append((at, value))
        billed = data.get("totalBytesBilled")
        return Rows(points, times, len(raw)), None if billed is None else max(0, int(billed))
    except (KeyError, TypeError, ValueError):
        raise PricesUnavailable("shape") from None


def _error_reason(raw: bytes) -> str:
    try:
        reason = json.loads(raw)["error"]["errors"][0]["reason"]
    except (ValueError, KeyError, IndexError, TypeError, RecursionError):
        return "status"
    return reason if isinstance(reason, str) and reason in _REASONS else "status"


class BigQueryQuotes:
    """価格の表 1 つの読み手"""

    def __init__(self, table: str, location: str, project: str, store: Store, clock: Callable[[], int], *,
                 open_fn: Callable | None = None, monotonic: Callable[[], float] = time.monotonic):  # fmt: skip
        """open_fn はテスト用（urllib の opener.open と同じ形）"""
        self._table, self._location, self._project = table, location, project
        self._store, self._clock = store, clock
        self._open = open_fn or _default_open
        self._now = monotonic

    def fetch(self, queries: list[MonthQuery], deadline: float, keep: Keep) -> None:
        day = datetime.fromtimestamp(self._clock() / 1000, UTC).strftime("%Y-%m-%d")
        reserved = JOB_BYTES * len(queries)
        try:
            ok = self._store.reserve_option_prices(day, len(queries), reserved, DAILY_BYTES)
        except StoreUnavailable:
            raise PricesUnavailable("budgetStore") from None
        if not ok:
            log_event(event="option_prices", reason="budget")
            raise PricesOverBudget("budget")
        started = self._now()
        reason: str | None = "unexpected"
        out: dict[MonthQuery, Rows] = {}
        charged: dict[MonthQuery, int] = {}  # 送った問い合わせ → 課金された（かもしれない）量
        try:
            left = max(0.0, deadline - started)
            within(left, lambda: self._run(queries, deadline, out, charged, keep), _RUNNING)
            reason = None
        except (SourceUnavailable, PricesUnavailable) as e:  # SourceUnavailable = within の見切り・混み合い
            reason = e.args[0]
            raise PricesUnavailable(reason) from None
        except Exception:
            raise PricesUnavailable(reason) from None  # 文言は持ち出さない
        finally:
            billed = sum(list(charged.values()))
            log_event(event="option_prices", ms=round((self._now() - started) * 1000, 1),
                      **({"rows": sum(x.count for x in out.values()), "bytes": billed} if reason is None
                         else {"reason": reason}))  # fmt: skip
            try:
                self._store.settle_option_prices(day, billed - reserved)
            except StoreUnavailable:
                pass  # 多めの計上のまま

    def _run(self, queries: list[MonthQuery], deadline: float, out: dict[MonthQuery, Rows],
             charged: dict[MonthQuery, int], keep: Keep) -> None:  # fmt: skip
        """読めたものから out と keep に渡す。charged は送る直前に上限の量にする（見切られた後は送らない）"""
        token = self._token(deadline)
        for q in queries:
            req = urllib.request.Request(
                QUERY_URL.format(project=self._project), method="POST",
                data=json.dumps(request_body(q, self._table, self._location)).encode(),
                headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})  # fmt: skip
            if self._now() >= deadline:
                raise PricesUnavailable("timeout")
            charged[q] = JOB_BYTES
            try:
                out[q], size = parse_rows(self._json(req, deadline, MAX_RESPONSE_BYTES), q)
            except PricesUnavailable as e:
                if e.args[0] in _FREE:
                    charged[q] = 0
                raise
            charged[q] = JOB_BYTES if size is None else size
            keep(q, out[q])

    def _token(self, deadline: float) -> str:
        url = f"{TOKEN_URL}?{urllib.parse.urlencode({'scopes': SCOPE})}"
        data = self._json(urllib.request.Request(url, headers={"Metadata-Flavor": "Google"}), deadline, MAX_TOKEN_BYTES)
        token = data.get("access_token") if isinstance(data, dict) else None
        if not isinstance(token, str) or not re.fullmatch(r"[\x21-\x7e]+", token):
            raise PricesUnavailable("token")
        return token

    def _json(self, req: urllib.request.Request, deadline: float, limit: int) -> object:
        left = deadline - self._now()
        if left <= 0:
            raise PricesUnavailable("timeout")
        try:
            with self._open(req, left) as res:
                if getattr(res, "status", None) != 200:
                    raise PricesUnavailable("status")
                raw = res.read(limit + 1)
        except urllib.error.HTTPError as e:
            try:
                body = e.read(64 * 1024)
            except Exception:
                body = b""
            raise PricesUnavailable(_error_reason(body)) from None
        except PricesUnavailable:
            raise
        except Exception:
            # 接続・時間切れ・壊れた応答（http.client の例外も）。文言は持ち出さない
            raise PricesUnavailable("unreachable") from None
        if len(raw) > limit:
            raise PricesUnavailable("tooLarge")
        try:
            return json.loads(raw)
        except (ValueError, RecursionError):
            raise PricesUnavailable("shape") from None


def from_env(env: Mapping[str, str], project: str, store: Store, clock: Callable[[], int],
             open_fn: Callable | None = None) -> BigQueryQuotes | None:  # fmt: skip
    """環境変数 → 読み手（未設定・形の誤りは None = 取り出し元なし）"""
    table, location = (env.get(TABLE_VAR) or "").strip(), (env.get(LOCATION_VAR) or "").strip()
    if not table and not location:
        return None
    if not (_TABLE.fullmatch(table) and _LOCATION.fullmatch(location) and _PROJECT.fullmatch(project)):
        log_event(event="option_prices_unconfigured", reason="shape")
        return None
    return BigQueryQuotes(table, location, project, store, clock, open_fn=open_fn)
