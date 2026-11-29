"""テストの補助: 127.0.0.1 だけで待ち受ける偽の Messages API（Anthropic を呼ばない。#302 の本物の CLI の結合のテスト）。

option-simulator（MIT・同じオーナー）の ``api/tests/fake_messages_api.py`` から、会話に要る筋書きだけを移した。

届いた要求を記録し（Authorization・x-api-key は scheme と長さだけ。値は持たない）、決まった SSE を返す。
script: ``"text"``（文だけ）/ ``"thinking"``（考える過程の block（署名つき）の後に文）/ ``"tool"``（最後の user が
本人の文なら文 + 名前が ``probe`` で終わる道具の呼び出し 1 本、
道具の結果の後は文だけ）/ ``"max_tokens"``（毎回 文の途中で最大出力に届いて止まる = CLI の続きの要求を数える）/
``"err429"`` / ``"err401"`` / ``"doc"``（文書の道具 ``mcp__docs__read_doc`` が載っていて、会話に道具の結果がまだ
無ければ read_doc の呼び出し 1 本（``DOC_INPUT``）、あれば文だけ。#304）/ ``"doc_max_tokens"``（``"doc"`` の答えが毎回
最大出力に届いて止まる）/ ``"doc_again"``（毎回 read_doc を呼ぶ）/ ``"mt_then_doc"``（1 回目は文の途中で最大出力、
CLI の続きの要求で read_doc、読みの後は毎回最大出力）/ ``"review"``（``"tool"`` と同じ形で、名前が ``trade_detail`` で
終わる読むだけの道具を ``REVIEW_INPUT`` で呼ぶ。#305）/ ``"fill"``（同じ形で、名前が ``suggest_fields`` で終わる
入力の案の道具を ``FILL_INPUT`` で呼ぶ。#306）。
federation の交換（``/v1/oauth/token``）は決まったトークンを
返す（値は持たない。キーと grant_type・assertion の長さだけ記録）。usage は要求ごとに input 1,234・output 321・
cache の作成 100・読み出し 50。値はすべて架空。
"""

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TEXT_PARTS = ("損失ノートの", "答えの", "架空の文。")
THINKING_TEXT = "架空の考える過程"
SIG = "c2lnLWZha2UtMDAx"  # 偽の署名（base64）
TOOL_INPUT = {"q": "架空の問い"}
REVIEW_INPUT = {"trade_id": "c3"}
FILL_INPUT = {"suggestions": [{"field": "feeYen", "value": "220", "reason": "架空の理由"}]}
DOC_INPUT = {"reads": [{"file": "glossary", "section": "lc"}]}
DOC_TOOL = "mcp__docs__read_doc"
EXCHANGED = "exchanged-access-value-for-tests-00000000"
USAGE_START = {"input_tokens": 1234, "cache_creation_input_tokens": 100, "cache_read_input_tokens": 50,
               "output_tokens": 1}
USAGE_DELTA = {"output_tokens": 321}


def _shape(v: str | None) -> dict | None:
    if v is None:
        return None
    parts = v.split(" ", 1)
    if len(parts) == 2:
        return {"scheme": parts[0], "len": len(parts[1])}
    return {"scheme": None, "len": len(v)}


class FakeMessagesApi:
    def __init__(self, script: str = "text", exchange_status: int = 200):
        self.script = script
        self.exchange_status = exchange_status
        self.requests: list[dict] = []
        self._lock = threading.Lock()
        api = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def _rec(self, body):
                h = {k.lower(): v for k, v in self.headers.items()}
                with api._lock:
                    api.requests.append({"method": self.command, "path": self.path,
                                         "authorization": _shape(h.get("authorization")),
                                         "x_api_key": _shape(h.get("x-api-key")), "body": body})

            def _send(self, code: int, body: bytes = b"", ctype: str = "application/json"):
                self.send_response(code)
                self.send_header("content-type", ctype)
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                if body:
                    self.wfile.write(body)

            def do_GET(self):
                self._rec(None)
                self._send(404)

            def do_HEAD(self):
                self.do_GET()

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("content-length") or 0))
                try:
                    body = json.loads(raw)
                except ValueError:
                    body = {"_raw_len": len(raw)}
                if self.path.startswith("/v1/oauth/token"):
                    self._rec({"keys": sorted(body) if isinstance(body, dict) else None,
                               "grant_type": body.get("grant_type") if isinstance(body, dict) else None,
                               "assertion_len": len(body.get("assertion") or "") if isinstance(body, dict) else 0})
                    if api.exchange_status == 200:
                        b = json.dumps({"access_token": EXCHANGED, "token_type": "bearer", "expires_in": 600})
                    else:
                        b = json.dumps({"type": "error", "error": {"type": "authentication_error", "message": "x"}})
                    return self._send(api.exchange_status, b.encode())
                self._rec(body)
                if not self.path.startswith("/v1/messages") or "count_tokens" in self.path:
                    return self._send(404)
                if api.script in ("err429", "err401"):
                    code, typ = (429, "rate_limit_error") if api.script == "err429" else (401, "authentication_error")
                    b = json.dumps({"type": "error", "error": {"type": typ, "message": "Error"}}).encode()
                    return self._send(code, b)
                if not body.get("stream"):
                    b = json.dumps({"id": "msg_fake_ns", "type": "message", "role": "assistant",
                                    "model": body.get("model"), "content": [{"type": "text", "text": "ok"}],
                                    "stop_reason": "end_turn", "stop_sequence": None,
                                    "usage": {"input_tokens": 1, "output_tokens": 1}}).encode()
                    return self._send(200, b)
                self._stream(body)

            def ev(self, data):
                self.wfile.write(f"event: {data['type']}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode())
                self.wfile.flush()

            def _stream(self, body):
                messages = body.get("messages") or [{}]
                last = messages[-1] if messages[-1].get("role") == "user" else next(
                    (m for m in reversed(messages) if m.get("role") == "user"), {})
                after_tool = isinstance(last.get("content"), list) and any(
                    isinstance(b, dict) and b.get("type") == "tool_result" for b in last["content"])
                suffix = {"review": "trade_detail", "fill": "suggest_fields"}.get(api.script, "probe")
                tname = next((t["name"] for t in body.get("tools") or [] if t["name"].endswith(suffix)), None)
                has_doc = any(t["name"] == DOC_TOOL for t in body.get("tools") or [])
                any_result = any(isinstance(m.get("content"), list) and any(
                    isinstance(b, dict) and b.get("type") == "tool_result" for b in m["content"])
                    for m in messages if m.get("role") == "user")
                # mt_then_doc: 1 回目の要求は文の途中で最大出力（読みの前の turn が max_tokens）→ CLI の続きの要求で
                # read_doc → 読みの後は毎回最大出力（#304 のレビュー S1）
                first = len([r for r in api.requests if isinstance(r.get("body"), dict)
                             and r["body"].get("stream")]) <= 1
                doc_call = has_doc and (api.script == "doc_again" or (
                    api.script in ("doc", "doc_max_tokens") and not any_result) or (
                    api.script == "mt_then_doc" and not any_result and not first))
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.send_header("cache-control", "no-cache")
                self.send_header("connection", "close")
                self.end_headers()
                self.ev({"type": "message_start", "message": {
                    "id": "msg_fake_1", "type": "message", "role": "assistant", "model": body.get("model"),
                    "content": [], "stop_reason": None, "stop_sequence": None, "usage": USAGE_START}})
                i = 0
                if api.script == "thinking":
                    self.ev({"type": "content_block_start", "index": i,
                             "content_block": {"type": "thinking", "thinking": "", "signature": ""}})
                    self.ev({"type": "content_block_delta", "index": i,
                             "delta": {"type": "thinking_delta", "thinking": THINKING_TEXT}})
                    self.ev({"type": "content_block_delta", "index": i,
                             "delta": {"type": "signature_delta", "signature": SIG}})
                    self.ev({"type": "content_block_stop", "index": i})
                    i += 1
                if doc_call:
                    self.ev({"type": "content_block_start", "index": i, "content_block": {
                        "type": "tool_use", "id": f"toolu_doc_{len(messages)}", "name": DOC_TOOL, "input": {}}})
                    self.ev({"type": "content_block_delta", "index": i, "delta": {
                        "type": "input_json_delta", "partial_json": json.dumps(DOC_INPUT, ensure_ascii=False)}})
                    self.ev({"type": "content_block_stop", "index": i})
                    self.ev({"type": "message_delta", "delta": {"stop_reason": "tool_use", "stop_sequence": None},
                             "usage": USAGE_DELTA})
                    self.ev({"type": "message_stop"})
                    self.close_connection = True
                    return
                self.ev({"type": "content_block_start", "index": i, "content_block": {"type": "text", "text": ""}})
                for part in TEXT_PARTS:
                    self.ev({"type": "content_block_delta", "index": i, "delta": {"type": "text_delta", "text": part}})
                self.ev({"type": "content_block_stop", "index": i})
                stop = "max_tokens" if api.script in ("max_tokens", "doc_max_tokens", "mt_then_doc") else "end_turn"
                if api.script in ("tool", "review", "fill") and tname and not after_tool:
                    i += 1
                    self.ev({"type": "content_block_start", "index": i, "content_block": {
                        "type": "tool_use", "id": "toolu_fake_1", "name": tname, "input": {}}})
                    self.ev({"type": "content_block_delta", "index": i, "delta": {
                        "type": "input_json_delta", "partial_json": json.dumps(
                            {"review": REVIEW_INPUT, "fill": FILL_INPUT}.get(api.script, TOOL_INPUT),
                            ensure_ascii=False)}})
                    self.ev({"type": "content_block_stop", "index": i})
                    stop = "tool_use"
                self.ev({"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None},
                         "usage": USAGE_DELTA})
                self.ev({"type": "message_stop"})
                self.close_connection = True

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self._server.server_address[1]}"

    def posts(self) -> list[dict]:
        with self._lock:
            return [r for r in self.requests if r["method"] == "POST" and r["path"].startswith("/v1/messages")
                    and isinstance(r["body"], dict) and r["body"].get("stream")]

    def exchanges(self) -> list[dict]:
        with self._lock:
            return [r for r in self.requests if r["method"] == "POST" and r["path"].startswith("/v1/oauth/token")]

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *exc):
        self._server.shutdown()
        self._server.server_close()
