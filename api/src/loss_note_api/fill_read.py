"""約定の履歴の読み取りの入口 ``POST /api/fill-reads``（Issue #364・ADR-0033。設計書 7.5・8.2・C107）。

本文は約定の履歴（新規と決済の約定が別の行に並ぶ画面）の画像の生のバイト（``Content-Type: image/png`` か
``image/jpeg``）。チャートの時間足の読み取りの入口（``chart_read.py``）と同じ守りと順番で、違うのは読み取りの種類
（``statement_read.fill_history.FILL_TASK``）・最大出力（``APP_FILLS_MAX_OUTPUT_TOKENS``）・予約額・応答だけ:

認証（blueprint）→ 資格情報と SDK（503）→ 上限の値の形（503）→ 本文の長さ・形式・寸法（400）→ 資格情報の系統の
名前（502）→ ``federation`` の ID トークン（502。数えない）→ 1 日の上限の予約（429 / 503。**明細の読み取りと同じ財布・
同じ予約額**: 利用者ごとの回数 1・全体の費用を同じ日の文書で合わせて数え、予約額は明細の
``ReadLimits.reserve_micro_usd``。約定の履歴の 1 回の費用の上界はそれ以下 = ``tests/test_fill_read.py``）→
送る → 精算 → 形の検査（502）→ 直し（``fill_history.normalize_fills``）→
200 ``{"kind": "fills" | "notFills", "truncated", "rows": [...]}``。

先立ての CLI（#65）は使わず、要求ごとにその場で立てる（ログ ``cli`` = ``cold``。チャートと同じ理由。ADR-0015）。
画像も結果も保存しない（取引は画面が確かめた後に ``POST /api/trades`` で 1 件ずつ作る）。書かれた銘柄の名前・価格は
ログに出さない（ログは読めた行の数 ``rows`` だけ）。会社の名前は読まない（明細の特徴の覚えを使わない）。
"""

import math
import time
from collections.abc import Callable

from flask import Blueprint, Response, g, jsonify, request
from statement_read import app_settings, image
from statement_read.agent_reader import FEDERATION, Reader, credential_names_in
from statement_read.fill_history import FILL_TASK, normalize_fills
from statement_read.result import Bad
from werkzeug.exceptions import RequestEntityTooLarge

from loss_note_api import read_limits
from loss_note_api.logs import log_event
from loss_note_api.statement_read import ReadConfig, failure_of, sdk_available
from loss_note_api.store import Store

PATH = "/fill-reads"


def register(
    bp: Blueprint,
    config: ReadConfig,
    store: Store,
    clock: Callable[[], int],
    limits: read_limits.ReadLimits,
) -> None:
    """記録の API の blueprint（認証済み）に約定の履歴の読み取りの入口を足す。設定・計上の置き場・時刻・上限は
    明細の読み取りと同じものを受ける（同じ財布・同じ予約額）"""

    @bp.post(PATH)
    def read_fills():
        started = time.perf_counter()
        timings: dict[str, float] = {}
        tags: dict[str, str] = {"cli": "cold"}  # 先立ては使わない（#65。上の説明）

        def ms_since(t: float) -> float:
            return round((time.perf_counter() - t) * 1000, 1)

        def reply(status: int, body: dict, reason: str, rows: int = 0) -> Response:
            log_event(event="fill_read", reason=reason, rows=rows, ms=ms_since(started), **tags, **timings)
            res = jsonify(body)
            res.status_code = status
            return res

        if not config.usable or not sdk_available():
            return reply(503, {"error": "read_unavailable"}, "unavailable")
        # 上限の値の形の誤り（#51）: 明細と同じく閉じる側（AI を呼ばない・数えない。ログは変数の名前だけ）
        if limits.config_error is not None:
            tags["var"] = limits.config_error
            return reply(503, {"error": "read_unavailable"}, "limit_config")

        # 本文の上限は画像の上限（明細の入口と同じ。分割の本文は上限 + 1 B まで読んで「大きすぎる」を見分ける）
        request.max_content_length = image.MAX_BYTES + 1
        if request.content_length is not None and request.content_length > image.MAX_BYTES:
            return reply(400, {"error": "image_rejected", "reason": "bytes"}, "image_bytes")
        try:
            data = request.get_data(cache=False)
        except RequestEntityTooLarge:
            return reply(400, {"error": "image_rejected", "reason": "bytes"}, "image_bytes")
        reason = image.check_limits(data, request.headers.get("Content-Type"))
        if reason is not None:
            return reply(400, {"error": "image_rejected", "reason": reason}, f"image_{reason}")

        if credential_names_in():
            return reply(502, {"error": "read_failed"}, "credential_env")

        token = None
        if config.credential == FEDERATION and config.identity_token is not None:
            t = time.perf_counter()
            try:
                token = config.identity_token()
            except Exception:  # noqa: BLE001 - 理由の文言・トークンを出さない
                timings["token_ms"] = ms_since(t)
                return reply(502, {"error": "read_failed"}, "identity_token")
            timings["token_ms"] = ms_since(t)

        # 1 日の上限（明細の読み取りと同じ日の文書・同じ判定・同じバイパス・同じ予約額。#44・#51・ADR-0010・ADR-0014・
        # ADR-0033。KEEP-7: 1 枚 = 明細の読み取り 1 回と同じ回数・予約額）
        day = read_limits.jst_day(clock())
        reserve = limits.reserve_micro_usd
        bypass = read_limits.is_bypass(g.get("claims"), limits)

        def decide(count: int, user_spent: int, spent: int) -> str:
            return read_limits.decide(count, spent, limits, user_spent_micro=user_spent, bypass=bypass)

        t = time.perf_counter()
        try:
            decision = store.reserve_read(g.uid, day, decide, reserve)
        except Exception:  # noqa: BLE001 - 閉じる側（例外の文言は出さない）
            timings["limit_ms"] = ms_since(t)
            return reply(503, {"error": "read_unavailable"}, "limit_unavailable")
        timings["limit_ms"] = ms_since(t)
        if decision != "ok":
            return reply(429, {"error": "read_limited"}, f"limited_{decision}")

        reader = Reader(config.credential, config.values, app_settings.APP_MODEL, app_settings.APP_EFFORT,
                        timeout=config.timeout, max_output_tokens=app_settings.APP_FILLS_MAX_OUTPUT_TOKENS,
                        identity_token=token, task=FILL_TASK)
        del token
        t = time.perf_counter()
        outcome = reader.read(data, image.media_type_of(data))
        timings["read_ms"] = ms_since(t)
        api_seconds = outcome.api_seconds
        if isinstance(api_seconds, int | float) and not isinstance(api_seconds, bool) and math.isfinite(api_seconds) \
                and api_seconds >= 0:
            timings["api_ms"] = round(api_seconds * 1000, 1)
        del data
        settled = read_limits.settled_micro(outcome.usage, outcome.sdk_cost_usd, reserve, limits.model)
        try:
            store.settle_read(g.uid, day, settled - reserve)
        except Exception:  # noqa: BLE001 - 応答は変えない（予約額が残る）
            log_event(event="fill_read_settle", reason="unavailable", rows=0, ms=ms_since(started))
        if outcome.result is None or outcome.error is not None:
            status, code, why = failure_of(outcome.error or "no_tool_call")
            return reply(status, {"error": code}, why)
        try:
            body = normalize_fills(outcome.result)
        except (Bad, KeyError):
            return reply(502, {"error": "read_invalid_result"}, "invalid_result")
        return reply(200, body, "ok", rows=len(body["rows"]))
