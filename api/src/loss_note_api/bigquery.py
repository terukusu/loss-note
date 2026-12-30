"""BigQuery の表 1 つを読む口（Issue #445・ADR-0041。#484 で共有する形に分けた = ADR-0043）。

使うのはオプションの気配（``option_bigquery``）と日経 225 の IV の足（``chart_iv``）。それぞれが渡すのは
問い合わせの本文と行の読み方だけで、守りはここに 1 つ:

- 読む表は環境変数で渡した ``<PROJECT_ID>.<DATASET>.<TABLE>`` 1 つだけ（``table_of`` で形を見る）。表の名前・
  問い合わせの文・パラメータはログに出さない（理由は決まった短い語だけ）
- 費用: ジョブごとに ``maximumBytesBilled``、全利用者の 1 日の合計に ``DAILY_BYTES``（保存先の計上
  ``option_price_spend/{UTC の日付}``。取り出し元の間で 1 つの上限を共有する）。送る前に上限の量で計上し、読めたら
  課金された量に直す。送っていない・課金されないと決まっている失敗は計上を戻し、分からない失敗（時間切れ・途中の切断・
  形の誤り）は上限の量のまま
- BigQuery は REST の ``jobs.query`` を標準の urllib で呼ぶ（依存を足さない）。アクセス トークンは
  メタデータ サーバーから要求ごとに取り、保存しない。転送・プロキシ・再試行なし
"""

import json
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Hashable, Mapping, Sequence
from datetime import UTC, datetime

from loss_note_api.chart_source import SourceUnavailable, _default_open, within
from loss_note_api.logs import log_event
from loss_note_api.store import Store, StoreUnavailable

_TABLE = re.compile(r"[a-z][a-z0-9-]{4,28}[a-z0-9]\.[A-Za-z0-9_]{1,1024}\.[A-Za-z0-9_-]{1,1024}", re.ASCII)
_LOCATION = re.compile(r"[A-Za-z]{2}|[a-z]+-[a-z]+[0-9]{1,2}", re.ASCII)
_PROJECT = re.compile(r"[a-z][a-z0-9-]{4,28}[a-z0-9]", re.ASCII)

TOKEN_URL = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"
SCOPE = "https://www.googleapis.com/auth/bigquery.readonly"
QUERY_URL = "https://bigquery.googleapis.com/bigquery/v2/projects/{project}/queries"

MIB = 1024 * 1024
JOB_BYTES = 64 * MIB  # 1 本の問い合わせで課金されてよい量（ひと月ぶんの表の大きさより上）
DAILY_BYTES = 5 * 1024 * MIB  # 1 日の合計（全利用者）
MAX_RESPONSE_BYTES = 6 * MIB
MAX_TOKEN_BYTES = 16 * 1024
JOB_SECONDS = 9.0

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


class QueryFailed(RuntimeError):
    """読めなかった。args[0] は理由の短い名前だけ"""


class QueryOverBudget(QueryFailed):
    """1 日の上限に達した（送っていない）"""


def table_of(env: Mapping[str, str], table_var: str, location_var: str, project: str) -> tuple[str, str] | None:
    """環境変数 → (表, 場所)。どちらも空なら None、片方だけ・形の誤りは ValueError"""
    table, location = (env.get(table_var) or "").strip(), (env.get(location_var) or "").strip()
    if not table and not location:
        return None
    if not (_TABLE.fullmatch(table) and _LOCATION.fullmatch(location) and _PROJECT.fullmatch(project)):
        raise ValueError
    return table, location


def iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def param(name: str, kind: str, value: str) -> dict:
    return {"name": name, "parameterType": {"type": kind}, "parameterValue": {"value": value}}


def request_body(sql: str, location: str, max_rows: int, params: list[dict]) -> dict:
    """jobs.query の本文"""
    return {
        "query": sql,
        "useLegacySql": False,
        "location": location,
        "maximumBytesBilled": str(JOB_BYTES),
        "timeoutMs": int(JOB_SECONDS * 1000),
        "jobTimeoutMs": str(int(JOB_SECONDS * 1000)),
        "maxResults": max_rows,
        "parameterMode": "NAMED",
        "queryParameters": params,
    }


def rows_of(data: object, max_rows: int) -> tuple[list, int | None]:
    """jobs.query の応答 → 行（検査の前）と、課金された量（書かれていなければ None）"""
    if not isinstance(data, dict) or data.get("jobComplete") is not True:
        raise QueryFailed("incomplete")
    if data.get("pageToken") or data.get("errors"):
        raise QueryFailed("partial")
    raw = data.get("rows", [])
    if not isinstance(raw, list) or len(raw) > max_rows:
        raise QueryFailed("shape")
    billed = data.get("totalBytesBilled")
    try:
        return raw, None if billed is None else max(0, int(billed))
    except (TypeError, ValueError):
        raise QueryFailed("shape") from None


def _error_reason(raw: bytes) -> str:
    try:
        reason = json.loads(raw)["error"]["errors"][0]["reason"]
    except (ValueError, KeyError, IndexError, TypeError, RecursionError):
        return "status"
    return reason if isinstance(reason, str) and reason in _REASONS else "status"


class BigQuery[Q: Hashable, T]:
    """問い合わせ Q を順に送り、行 T に直して渡す"""

    def __init__(self, project: str, store: Store, clock: Callable[[], int], *, event: str,
                 body: Callable[[Q], dict], parse: Callable[[object, Q], tuple[T, int | None]],
                 count: Callable[[T], int], open_fn: Callable | None = None,
                 monotonic: Callable[[], float] = time.monotonic):  # fmt: skip
        """event = ログの出来事の名前。parse の失敗は QueryFailed。count = ログに出す行の数。
        open_fn はテスト用（urllib の opener.open と同じ形）"""
        self._project, self._store, self._clock = project, store, clock
        self._event, self._body, self._parse, self._count = event, body, parse, count
        self._open = open_fn or _default_open
        self._now = monotonic

    def run(self, queries: Sequence[Q], deadline: float, done: Callable[[Q, T], None],
            slots: threading.BoundedSemaphore) -> None:  # fmt: skip
        """読めたものから done に渡す。失敗は QueryFailed"""
        day = datetime.fromtimestamp(self._clock() / 1000, UTC).strftime("%Y-%m-%d")
        reserved = JOB_BYTES * len(queries)
        try:
            ok = self._store.reserve_option_prices(day, len(queries), reserved, DAILY_BYTES)
        except StoreUnavailable:
            raise QueryFailed("budgetStore") from None
        if not ok:
            log_event(event=self._event, reason="budget")
            raise QueryOverBudget("budget")
        started = self._now()
        reason: str | None = "unexpected"
        counts: list[int] = []
        charged: dict[Q, int] = {}  # 送った問い合わせ → 課金された（かもしれない）量
        try:
            left = max(0.0, deadline - started)
            within(left, lambda: self._send(queries, deadline, counts, charged, done), slots)
            reason = None
        except (SourceUnavailable, QueryFailed) as e:  # SourceUnavailable = within の見切り・混み合い
            reason = e.args[0]
            raise QueryFailed(reason) from None
        except Exception:
            raise QueryFailed(reason) from None  # 文言は持ち出さない
        finally:
            billed = sum(list(charged.values()))
            log_event(event=self._event, ms=round((self._now() - started) * 1000, 1),
                      **({"rows": sum(counts), "bytes": billed} if reason is None else {"reason": reason}))  # fmt: skip
            try:
                self._store.settle_option_prices(day, billed - reserved)
            except StoreUnavailable:
                pass  # 多めの計上のまま

    def _send(self, queries: Sequence[Q], deadline: float, counts: list[int], charged: dict[Q, int],
              done: Callable[[Q, T], None]) -> None:  # fmt: skip
        """charged は送る直前に上限の量にする（見切られた後は送らない）"""
        token = self._token(deadline)
        for q in queries:
            req = urllib.request.Request(
                QUERY_URL.format(project=self._project), method="POST",
                data=json.dumps(self._body(q)).encode(),
                headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})  # fmt: skip
            if self._now() >= deadline:
                raise QueryFailed("timeout")
            charged[q] = JOB_BYTES
            try:
                value, size = self._parse(self._json(req, deadline, MAX_RESPONSE_BYTES), q)
            except QueryFailed as e:
                if e.args[0] in _FREE:
                    charged[q] = 0
                raise
            charged[q] = JOB_BYTES if size is None else size
            counts.append(self._count(value))
            done(q, value)

    def _token(self, deadline: float) -> str:
        url = f"{TOKEN_URL}?{urllib.parse.urlencode({'scopes': SCOPE})}"
        data = self._json(urllib.request.Request(url, headers={"Metadata-Flavor": "Google"}), deadline, MAX_TOKEN_BYTES)
        token = data.get("access_token") if isinstance(data, dict) else None
        if not isinstance(token, str) or not re.fullmatch(r"[\x21-\x7e]+", token):
            raise QueryFailed("token")
        return token

    def _json(self, req: urllib.request.Request, deadline: float, limit: int) -> object:
        left = deadline - self._now()
        if left <= 0:
            raise QueryFailed("timeout")
        try:
            with self._open(req, left) as res:
                if getattr(res, "status", None) != 200:
                    raise QueryFailed("status")
                raw = res.read(limit + 1)
        except urllib.error.HTTPError as e:
            try:
                body = e.read(64 * 1024)
            except Exception:
                body = b""
            raise QueryFailed(_error_reason(body)) from None
        except QueryFailed:
            raise
        except Exception:
            # 接続・時間切れ・壊れた応答（http.client の例外も）。文言は持ち出さない
            raise QueryFailed("unreachable") from None
        if len(raw) > limit:
            raise QueryFailed("tooLarge")
        try:
            return json.loads(raw)
        except (ValueError, RecursionError):
            raise QueryFailed("shape") from None
