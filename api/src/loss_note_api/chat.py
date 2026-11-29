"""会話（AI チャット）の入口（Issue #302・ADR-0029。設計書 C88・8.2）。

- ``POST /api/chat``: 本文は画面が持つ会話と今の画面の名前（``chat_request.parse_chat``）。応答は SSE
  （``text/event-stream``）: ``accepted {counted}`` を AI を呼ぶ前に書き、``progress {phase}``（thinking / writing /
  tool の切り替わり）・``text {text}``・
  ``tool_use {id, name, input}`` の後に ``done {stop_reason, content}`` か ``error {code}`` で終わる。API は会話を
  保存しない（画面が毎回全部送る）
- ``GET`` / ``PUT /api/chat/consent``: 初めて使うときの同意（版と時刻）を本人の設定 ``users/{uid}/settings/aiChat`` に
  残す。今の版の同意が無い会話は 403 ``consent_required``

守りの順（ここまでの失敗は AI を呼ばず、数えない）: 認証・許可リスト（blueprint の門）→ 資格情報と SDK（503
``chat_unavailable``）→ 上限の値の形（503）→ 本文の長さ・形（400 ``invalid``）→ 同意（403）→ 親の環境の資格情報の
名前（502 ``chat_failed``）→ 同時の本数（インスタンスごと。429 ``chat_busy``）→ federation の ID トークン（502）→
1 日の上限の予約（明細・チャートの読み取りと同じ財布。429 ``chat_limited`` / 503 ``chat_unavailable``）→ SSE。

数え方（#302）: 回数は会話だけの鍵 ``chatCount``（利用者ごとに 1 日 50 回。明細・チャートの読み取りの 30 回とは別）で、
費用（利用者 3.00 USD・全体 5.00 USD）は読み取りと共有する。最後の発言が本人の文なら回数 1、画面で実行した道具の
結果の続きなら回数 0（回数の上限でも止めない）。
費用はどちらも予約額を予約し、終わったら実額に直す（取れなかった回は予約額のまま = 多めに数える）。予約額は本文の
大きさから式で出す（``pricing.chat_reserve_micro_usd``。天井 ``APP_CHAT_RESERVE_CEILING_MICRO_USD`` を越える本文は
400）。
資格情報の方式は明細の読み取りと同じ ``STATEMENT_READ_CREDENTIAL``（``ReadConfig`` を共有。子の環境は
``agent_reader.child_env``）。方式によらず同じ額で数える（ADR-0014）。

締め切りは要求を受けてから ``APP_CHAT_DEADLINE_SECONDS``（40 秒）。その後の後始末の待ちは読み捨てと join を合わせて
``APP_CHAT_CLOSE_SECONDS``（8 秒）まで。精算を足しても Cloud Run の 60 秒の内側。流し始める前に
切断されたら（生成器の finally が走らない）``call_on_close`` で同時の本数を戻し、予約額のまま残す。

ログ（``event=chat``）: 理由・時間・``turn``（new / continue）・``messages``（発言の数）・``chars``（本人の文の字数の
合計）・``rounds``・``tool_uses``・``stop``・``accepted_ms``・``spawn_ms``・``first_text_ms``・``limit_ms``・``token_ms``・
``read_ms``・``doc_reads``・``doc_calls``・``doc_bytes`` だけ。会話の本文・道具の入出力・節の ID・uid・メールは
出さない。同意は ``event=chat_consent``・``reason``。

文書（#304）: AI が読める使い方・判定の決まり・用語集（``statement_read.chat_docs``）の索引を ``register`` の 1 回だけ
受け取り（``create_app`` が置き場 ``LOSS_NOTE_DOCS_DIR`` から読む）、読めれば指示に目次を足し、文書の道具 read_doc を
送り口に渡す。read_doc は API の中で実行し、呼び出しと結果は SSE・done に出さない（進み具合 ``progress {phase: tool}``
だけ）。予約額は 1 要求で読む文書の上界（``chat_docs.request_tokens_bound``）を足して数える。読めない起動では目次も
道具も出さない（会話は答える）。起動のログ ``event=chat_docs``・``docs``（ok / unavailable）。
"""

import json
import threading
import time
from collections.abc import Callable, Mapping
from pathlib import Path

from flask import Blueprint, Response, g, jsonify, request
from statement_read import app_settings, chat_docs, pricing
from statement_read.agent_reader import FEDERATION, credential_names_in
from statement_read.chat import ChatSender, ChatTool
from statement_read.chat_prompt import system_prompt

from loss_note_api import chat_request, read_limits, schema
from loss_note_api.logs import log_event
from loss_note_api.statement_read import ReadConfig, sdk_available
from loss_note_api.store import Store

PATH = "/chat"
CONSENT_PATH = "/chat/consent"
# 同意の版（同意の画面の文言を変えたら上げる = 前の版の同意では会話できない）。#305 で送るものに取引の判定・R・
# リスク（%）・心理・Good / More・総評の先頭・銘柄の名前が加わり 2 に、#306 で記録する・編集の画面の下書きの欄の値
# （価格・損益・手数料を含む）が加わり 3 に上げた
CONSENT_VERSION = 3
# 同時に流す会話の本数（インスタンスごと。gunicorn の 8 スレッドのうち、明細の読み取りと記録の API の分を残す）
MAX_CONCURRENT = 2
SSE_TYPE = "text/event-stream; charset=utf-8"
# 日の文書の会話の回数の鍵（明細・チャートの読み取りは count。#302 の決定 = 回数は種類ごと・費用は共有）
CHAT_COUNTER = "chatCount"
# AI が読める文書の置き場（#304）。イメージは Dockerfile が /app/docs に置いて渡す。無ければリポジトリの docs/user-guide
DOCS_DIR_ENV = "LOSS_NOTE_DOCS_DIR"
REPO_DOCS_DIR = Path(__file__).resolve().parents[3] / "docs" / "user-guide"
# ログに出す stop_reason（決まった語だけ。ほかは other）
STOP_REASONS = frozenset({"end_turn", "tool_use", "max_tokens", "refusal", "stop_sequence", "pause_turn",
                          "docs_limit"})


def sse(event: str, data: Mapping) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False, separators=(',', ':'))}\n\n"


def final_content(content, tools: Mapping[str, ChatTool]) -> list[dict] | None:
    """送り口の final の content → done の content（文と、登録の道具の検査を通った tool_use だけ）。道具の名前・入力が
    外れていたら None（打ち切る）"""
    out = []
    for b in content or []:
        if b.get("type") == "text":
            out.append({"type": "text", "text": b.get("text") or ""})
        elif b.get("type") == "thinking":
            out.append({"type": "thinking", "thinking": b.get("thinking") or "", "signature": b.get("signature") or ""})
        elif b.get("type") == "redacted_thinking":
            out.append({"type": "redacted_thinking", "data": b.get("data") or ""})
        elif b.get("type") == "tool_use":
            tool = tools.get(b.get("name"))
            if tool is None:
                return None
            try:
                checked = tool.check(b.get("input"))
            except (ValueError, TypeError, KeyError):
                return None
            out.append({"type": "tool_use", "id": b.get("id"), "name": tool.name, "input": checked})
    return out


def _invalid(issues: list[dict]) -> Response:
    """記録の API と同じ 400 の形（routes.invalid と同じ本文）"""
    res = jsonify({"error": "invalid", "issues": issues})
    res.status_code = 400
    return res


def docs_from_env(env: Mapping[str, str]) -> chat_docs.Docs | None:
    """起動の 1 回: 文書の索引を読む（読めなければ None。理由の文言・パスはログに出さない）"""
    docs = chat_docs.load(env.get(DOCS_DIR_ENV) or REPO_DOCS_DIR)
    log_event(event="chat_docs", docs="ok" if docs is not None else "unavailable")
    return docs


def consent_of(doc: Mapping | None) -> bool:
    """本人の設定の文書 → 今の版の同意があるか"""
    return isinstance(doc, Mapping) and doc.get("consentVersion") == CONSENT_VERSION


def register(
    bp: Blueprint,
    config: ReadConfig,
    store: Store,
    clock: Callable[[], int],
    limits: read_limits.ReadLimits,
    *,
    tools: tuple[ChatTool, ...] = chat_request.CHAT_TOOLS,
    extra_env: Mapping[str, str] | None = None,
    deadline_seconds: float = app_settings.APP_CHAT_DEADLINE_SECONDS,
    max_concurrent: int = MAX_CONCURRENT,
    docs: chat_docs.Docs | None = None,
) -> None:
    """記録の API の blueprint（認証済み）に会話の入口を足す。tools は画面で実行する道具の登録（テストは試しの道具を
    渡す）。extra_env はテストだけ（偽の上流。本番の create_app は渡さない）。docs は AI が読める文書の索引（None =
    読めない起動。目次も道具も出さない。#304）"""
    tool_by_name = chat_request.tool_map(tools)
    gate = threading.BoundedSemaphore(max_concurrent)
    system = system_prompt(docs)
    doc_tokens = chat_docs.request_tokens_bound() if docs is not None else 0

    # ── 同意 ──
    @bp.get(CONSENT_PATH)
    def get_chat_consent():
        return {"version": CONSENT_VERSION, "consented": consent_of(store.get_chat_settings(g.uid))}

    @bp.put(CONSENT_PATH)
    def put_chat_consent():
        try:
            body = schema.parse_json_body(request.get_data(cache=False), request.headers.get("Content-Type"))
        except schema.BodyError as e:
            return _invalid([{"field": "", "kind": e.kind}])
        if not isinstance(body, dict) or set(body) != {"version"}:
            return _invalid([{"field": "", "kind": "invalid"}])
        if body["version"] != CONSENT_VERSION or isinstance(body["version"], bool):
            return _invalid([{"field": "version", "kind": "invalid"}])
        store.put_chat_settings(g.uid, {"consentVersion": CONSENT_VERSION, "consentedAt": clock()})
        log_event(event="chat_consent", reason="ok")
        return {"version": CONSENT_VERSION, "consented": True}

    # ── 会話 ──
    @bp.post(PATH)
    def chat():
        invalid = _invalid
        started = time.perf_counter()
        deadline = time.monotonic() + deadline_seconds
        rec: dict[str, object] = {}

        def ms_since(t: float) -> float:
            return round((time.perf_counter() - t) * 1000, 1)

        def reject(res: Response, reason: str) -> Response:
            log_event(event="chat", reason=reason, ms=ms_since(started), **rec)
            return res

        def fail(status: int, code: str, reason: str) -> Response:
            res = jsonify({"error": code})
            res.status_code = status
            return reject(res, reason)

        if not config.usable or not sdk_available():
            return fail(503, "chat_unavailable", "unavailable")
        if limits.config_error is not None:
            rec["var"] = limits.config_error
            return fail(503, "chat_unavailable", "limit_config")

        # 本文: アプリ全体の 64 KiB より小さい会話の上限。分割の本文は上限 + 1 B まで読んで見分ける
        if request.content_length is not None and request.content_length > chat_request.MAX_BODY_BYTES:
            return reject(invalid([{"field": "", "kind": "tooLarge"}]), "body_size")
        raw = request.stream.read(chat_request.MAX_BODY_BYTES + 1)
        if len(raw) > chat_request.MAX_BODY_BYTES:
            return reject(invalid([{"field": "", "kind": "tooLarge"}]), "body_size")
        try:
            body = schema.parse_json_body(raw, request.headers.get("Content-Type"))
        except schema.BodyError as e:
            return reject(invalid([{"field": "", "kind": e.kind}]), "body")
        del raw
        try:
            req = chat_request.parse_chat(body, tool_by_name)
        except chat_request.Bad as e:
            return reject(invalid([e.issue()]), "body")
        del body
        rec.update(turn="continue" if req.continuation else "new", messages=len(req.messages), chars=req.user_chars,
                   rounds=req.rounds)
        upstream = chat_request.upstream_messages(req)
        model = app_settings.APP_CHAT_MODEL
        reserve = pricing.chat_reserve_micro_usd(
            model, chat_request.input_bytes(upstream, system, tools, docs=docs is not None),
            app_settings.APP_CHAT_MAX_OUTPUT_TOKENS, app_settings.APP_CHAT_RESERVE_TURNS, doc_tokens)
        if reserve > app_settings.APP_CHAT_RESERVE_CEILING_MICRO_USD:
            return reject(invalid([{"field": "", "kind": "tooLarge"}]), "reserve_ceiling")

        # 同意（#302）: 今の版の同意が無ければ AI を呼ばない（読めなければ blueprint の 503 unavailable）
        if not consent_of(store.get_chat_settings(g.uid)):
            return fail(403, "consent_required", "consent")
        # 親の環境に資格情報の系統の名前が残っていたら送らない（入口で外していない起動。数えない）
        if credential_names_in():
            return fail(502, "chat_failed", "credential_env")
        if not gate.acquire(blocking=False):
            return fail(429, "chat_busy", "busy")
        released = False

        def release() -> None:
            nonlocal released
            if not released:
                released = True
                gate.release()

        try:
            token = None
            if config.credential == FEDERATION and config.identity_token is not None:
                t = time.perf_counter()
                try:
                    token = config.identity_token()
                except Exception:  # noqa: BLE001 - 理由の文言・トークンを出さない
                    rec["token_ms"] = ms_since(t)
                    release()
                    return fail(502, "chat_failed", "identity_token")
                rec["token_ms"] = ms_since(t)

            day = read_limits.jst_day(clock())
            count = chat_request.user_turn_count(req)
            chat_limits = limits.with_reserve(reserve)
            bypass = read_limits.is_bypass(g.get("claims"), limits)

            def decide(n: int, user_spent: int, spent: int) -> str:
                return read_limits.decide(n, spent, chat_limits, user_spent_micro=user_spent, bypass=bypass,
                                          count_turn=count == 1, count_limit=limits.per_user_chat)

            t = time.perf_counter()
            try:
                # 回数は会話の鍵 chatCount（明細・チャートの読み取りの count とは別。費用は共有。#302 の決定）
                decision = store.reserve_read(g.uid, day, decide, reserve, count=count, counter=CHAT_COUNTER)
            except Exception:  # noqa: BLE001 - 閉じる側（例外の文言は出さない）
                rec["limit_ms"] = ms_since(t)
                release()
                return fail(503, "chat_unavailable", "limit_unavailable")
            rec["limit_ms"] = ms_since(t)
            if decision != "ok":
                release()
                return fail(429, "chat_limited", f"limited_{decision}")

            sender = ChatSender(config.credential, config.values, model=model, effort=app_settings.APP_CHAT_EFFORT,
                                system=system, tools=tools, docs=docs,
                                max_output_tokens=app_settings.APP_CHAT_MAX_OUTPUT_TOKENS,
                                max_turns=app_settings.APP_CHAT_MAX_TURNS, identity_token=token,
                                extra_env=extra_env)
            del token
        except BaseException:
            release()
            raise

        state = {"started": False}
        uid = g.uid

        def settle(usage, sdk_cost) -> None:
            settled = read_limits.settled_micro(usage, sdk_cost, reserve, model)
            try:
                store.settle_read(uid, day, settled - reserve)
            except Exception:  # noqa: BLE001 - 応答は変えない（予約額が残る）。例外の文言は出さない
                log_event(event="chat_settle", reason="unavailable", ms=ms_since(started))

        def events():
            if state["started"]:
                return
            state["started"] = True
            reason = "client_closed"
            settled = False
            first_text = None
            tool_uses = 0
            stream = None
            try:
                rec["accepted_ms"] = ms_since(started)
                yield sse("accepted", {"counted": count == 1})
                t_read = time.perf_counter()
                stream = sender.stream(upstream, deadline, close_seconds=app_settings.APP_CHAT_CLOSE_SECONDS)
                phase = None
                for ev in stream:
                    kind = ev["type"]
                    if kind == "meta":
                        for key in ("spawn_ms", "doc_reads", "doc_calls", "doc_bytes"):
                            if isinstance(ev.get(key), int):
                                rec[key] = ev[key]
                        continue
                    if kind == "doc":
                        # 文書の道具 read_doc の呼び出し（中身は出さない。画面には「調べています」）
                        if phase != "tool":
                            phase = "tool"
                            yield sse("progress", {"phase": "tool"})
                        continue
                    if kind == "thinking":
                        if phase != "thinking":
                            phase = "thinking"
                            yield sse("progress", {"phase": "thinking"})
                        continue
                    if kind == "text":
                        if first_text is None:
                            first_text = ms_since(started)
                        if phase != "writing":
                            phase = "writing"
                            yield sse("progress", {"phase": "writing"})
                        yield sse("text", {"text": ev["text"]})
                    elif kind == "tool_use":
                        tool = tool_by_name.get(ev.get("name"))
                        try:
                            if tool is None:
                                raise ValueError("unknown_tool")
                            checked = tool.check(ev.get("input"))
                        except (ValueError, TypeError, KeyError):
                            reason = "bad_tool_input"
                            yield sse("error", {"code": "bad_tool_input"})
                            break
                        tool_uses += 1
                        if phase != "tool":
                            phase = "tool"
                            yield sse("progress", {"phase": "tool"})
                        yield sse("tool_use", {"id": ev.get("id"), "name": tool.name, "input": checked})
                    elif kind == "final":
                        rec["read_ms"] = ms_since(t_read)
                        settle(ev.get("usage"), ev.get("sdk_cost_usd"))
                        settled = True
                        stop = ev.get("stop_reason")
                        rec["stop"] = stop if stop in STOP_REASONS else "other"
                        content = final_content(ev.get("content"), tool_by_name)
                        if content is None:
                            reason = "bad_tool_input"
                            yield sse("error", {"code": "bad_tool_input"})
                        else:
                            reason = "ok"
                            yield sse("done", {"stop_reason": stop, "content": content})
                    elif kind == "error":
                        rec["read_ms"] = ms_since(t_read)
                        code = ev.get("code") or "upstream_unavailable"
                        if code in ("identity_token", "credential_env", "sdk_missing"):
                            code = "upstream_unavailable"
                        reason = str(ev.get("code") or "upstream_unavailable")
                        if isinstance(ev.get("error_type"), str):
                            rec["exc"] = ev["error_type"]
                        # 送った後の失敗: 使用量が取れていれば実額、無ければ予約額のまま（多めに数える側）
                        if ev.get("usage") is not None or ev.get("sdk_cost_usd") is not None:
                            settle(ev.get("usage"), ev.get("sdk_cost_usd"))
                            settled = True
                        yield sse("error", {"code": code})
            except GeneratorExit:
                reason = "client_closed"
                raise
            finally:
                if stream is not None:
                    stream.close()  # 子を止めて後始末を待つ（済んでいれば何もしない）
                release()
                if first_text is not None:
                    rec["first_text_ms"] = first_text
                rec["tool_uses"] = tool_uses
                if not settled:
                    rec["settled"] = "reserve"
                log_event(event="chat", reason=reason, ms=ms_since(started), **rec)

        res = Response(events(), status=200, content_type=SSE_TYPE)
        res.headers["Cache-Control"] = "no-store"
        res.headers["X-Accel-Buffering"] = "no"

        def closed() -> None:
            # 流し始める前に閉じられた（切断）ときは生成器の finally が走らないので、ここで戻してログ（予約額のまま）
            if not state["started"]:
                state["started"] = True
                release()
                log_event(event="chat", reason="client_closed", ms=ms_since(started), **rec)

        res.call_on_close(closed)
        return res


