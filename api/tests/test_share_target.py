"""写真の「共有」の受け口（Issue #78・ADR-0030）: POST /share が index.html に画像を差し込んで同じ応答で返す。

- AC-2: 送ったバイト列がそのまま（base64）返り、no-store・保存しない（記憶の保存先に何も書かない）
- AC-3: 9 枚目からを数えて返す（例 #3）・全体の上限を超えたら画像なしで tooLarge（例 #4）・別のサイトからは 303（例 #6）
- AC-6: 差し込んだ JSON が文書の中で要素を閉じない
- KEEP-3: GET /share は今までどおり index.html（画面の URL）、STATIC_DIR が無ければ受け口は無い
画像は合成の印（PNG・JPEG の頭 + 架空の印）
"""

import base64
import io
import json
import logging
import re
import threading
import tracemalloc
from pathlib import Path

import pytest
from helpers.memory_store import MemoryStore

from loss_note_api import share_target
from loss_note_api.app import create_app
from loss_note_api.runtime import AUTH_EMULATOR, FIRESTORE_EMULATOR

INDEX = "<!doctype html><html><head><title>t</title></head><body><div id=app></div>INDEX-MARK-3a1</body></html>\n"
PNG = b"\x89PNG\r\n\x1a\nSHARE-PNG-MARK-1"
JPEG = b"\xff\xd8\xffSHARE-JPEG-MARK-2"
PAYLOAD_RE = re.compile(r'<script type="application/json" id="shared-images">(.*?)</script>', re.S)


@pytest.fixture
def prod_env(monkeypatch):
    for name in (AUTH_EMULATOR, FIRESTORE_EMULATOR, "FIREBASE_STORAGE_EMULATOR_HOST", "STORAGE_EMULATOR_HOST"):
        monkeypatch.delenv(name, raising=False)
    return {"GOOGLE_CLOUD_PROJECT": "example-prod"}


@pytest.fixture
def store():
    return MemoryStore()


@pytest.fixture
def client(prod_env, tmp_path: Path, store):
    root = tmp_path / "static"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text(INDEX, encoding="utf-8")
    app = create_app({**prod_env, "STATIC_DIR": str(root)}, store=store)
    return app.test_client()


def post_share(client, files, headers=None):
    data = {share_target.FILES_PART: [(io.BytesIO(b), f"s{i}.png") for i, b in enumerate(files)]}
    return client.post(
        "/share",
        data=data,
        content_type="multipart/form-data",
        headers={"Sec-Fetch-Site": "none", **(headers or {})},
    )


class CountingStream(io.RawIOBase):
    """読まれた回数を数える本文（読まないことを確かめる）"""

    def __init__(self, data: bytes):
        self._data = io.BytesIO(data)
        self.reads = 0

    def readable(self):
        return True

    def seekable(self):
        return True

    def seek(self, pos, whence=0):
        return self._data.seek(pos, whence)

    def tell(self):
        return self._data.tell()

    def readinto(self, b):
        self.reads += 1
        chunk = self._data.read(len(b))
        b[: len(chunk)] = chunk
        return len(chunk)


class GateStream(CountingStream):
    """最初の読みで止まる本文（同時に処理している状態を作る）"""

    def __init__(self, data: bytes):
        super().__init__(data)
        self.started = threading.Event()
        self.go = threading.Event()

    def readinto(self, b):
        self.started.set()
        assert self.go.wait(10)
        return super().readinto(b)


def multipart_body(files: list[bytes], boundary: str = "share-boundary-7f") -> tuple[bytes, str]:
    out = bytearray()
    for i, data in enumerate(files):
        out += f"--{boundary}\r\n".encode()
        out += f'Content-Disposition: form-data; name="images"; filename="s{i}.png"\r\n'.encode()
        out += b"Content-Type: image/png\r\n\r\n"
        out += data
        out += b"\r\n"
    out += f"--{boundary}--\r\n".encode()
    return bytes(out), f"multipart/form-data; boundary={boundary}"


def post_stream(client, stream, content_type: str):
    return client.post(
        "/share",
        input_stream=stream,
        content_type=content_type,
        headers={"Sec-Fetch-Site": "none"},
        buffered=False,
    )


def payload_of(res) -> dict:
    m = PAYLOAD_RE.search(res.get_data(as_text=True))
    assert m, "差し込みが無い"
    return json.loads(m.group(1))


# ── AC-2: 送ったバイト列がそのまま返る・保存しない ───────────────
def test_share_returns_index_with_images(client, store):
    res = post_share(client, [PNG, JPEG])
    assert res.status_code == 200
    assert res.mimetype == "text/html"
    assert res.headers["Cache-Control"] == "no-store"
    text = res.get_data(as_text=True)
    assert "INDEX-MARK-3a1" in text
    # 差し込みは </body> の前
    assert text.index('id="shared-images"') < text.index("</body>")
    body = payload_of(res)
    assert [base64.b64decode(i["data"]) for i in body["images"]] == [PNG, JPEG]
    assert [i["type"] for i in body["images"]] == ["image/png", "image/jpeg"]
    assert body["dropped"] == 0
    assert body["error"] is None
    # 保存先に何も書いていない（記憶の保存先の文書が空のまま）
    assert not store.users and not store.read_days and not store.spend


def test_share_keeps_csp(client):
    res = post_share(client, [PNG])
    assert "default-src 'none'" in res.headers["Content-Security-Policy"]
    assert "worker-src" not in res.headers["Content-Security-Policy"]


def test_share_ignores_other_parts_and_empty_files(client):
    data = {
        "title": "t",
        "text": "x",
        share_target.FILES_PART: [(io.BytesIO(b""), "empty.png"), (io.BytesIO(PNG), "a.png")],
        "other": (io.BytesIO(JPEG), "b.jpg"),
    }
    res = client.post("/share", data=data, content_type="multipart/form-data", headers={"Sec-Fetch-Site": "none"})
    body = payload_of(res)
    assert [base64.b64decode(i["data"]) for i in body["images"]] == [PNG]
    assert body["dropped"] == 0


def test_share_without_files(client):
    res = client.post("/share", data={}, content_type="multipart/form-data")
    body = payload_of(res)
    assert body == {"images": [], "dropped": 0, "error": None}


# ── AC-3: 例 #3・#4・#6 ─────────────────────────────
def test_share_counts_over_limit(client):
    files = [PNG + bytes([i]) for i in range(10)]
    body = payload_of(post_share(client, files))
    assert len(body["images"]) == share_target.MAX_IMAGES == 8
    assert [base64.b64decode(i["data"]) for i in body["images"]] == files[:8]
    assert body["dropped"] == 2


def test_share_too_large_returns_no_images(client, monkeypatch):
    monkeypatch.setattr(share_target, "MAX_TOTAL_BYTES", 1024)
    res = post_share(client, [PNG + b"x" * 2048])
    assert res.status_code == 200
    body = payload_of(res)
    assert body == {"images": [], "dropped": 0, "error": "tooLarge"}


def test_share_one_image_over_limit_returns_no_images(client, monkeypatch):
    monkeypatch.setattr(share_target, "MAX_IMAGE_BYTES", 1024)
    body = payload_of(post_share(client, [PNG, PNG + b"x" * 2048]))
    assert body == {"images": [], "dropped": 0, "error": "tooLarge"}


def test_share_content_length_over_limit_is_drained_not_held(client):
    stream = CountingStream(b"x" * 16)
    res = client.post(
        "/share",
        input_stream=stream,
        content_type="multipart/form-data; boundary=b0",
        environ_overrides={"CONTENT_LENGTH": str(share_target.MAX_BODY_BYTES + 1)},
        headers={"Sec-Fetch-Site": "none"},
    )
    assert payload_of(res) == {"images": [], "dropped": 0, "error": "tooLarge"}
    # 読まずに返すとブラウザは送り終える前に接続を切られるので、読み捨ててから返す（持たない）
    assert stream.reads >= 1


def test_share_broken_body_returns_no_images(client):
    res = client.post(
        "/share",
        data=b"--b0\r\nno-headers",
        content_type="multipart/form-data; boundary=b0",
        headers={"Sec-Fetch-Site": "none"},
    )
    assert res.status_code == 200
    assert payload_of(res) == {"images": [], "dropped": 0, "error": None}


@pytest.mark.parametrize("site", ["cross-site", "same-site", "Cross-Site"])
def test_share_from_other_site_redirects(client, site, caplog):
    caplog.set_level(logging.INFO)
    res = post_share(client, [PNG], headers={"Sec-Fetch-Site": site})
    assert res.status_code == 303
    assert res.headers["Location"].endswith("/record")
    assert b"SHARE-PNG-MARK" not in res.data
    # 303 の側もログに理由の種類だけ（中身は出さない）
    assert '"reason":"crossSite"' in caplog.text.replace(" ", "")
    assert "SHARE-PNG-MARK" not in caplog.text


@pytest.mark.parametrize("site", ["none", "same-origin", None])
def test_share_accepts_browser_initiated(client, site):
    headers = {} if site is None else {"Sec-Fetch-Site": site}
    data = {share_target.FILES_PART: [(io.BytesIO(PNG), "a.png")]}
    res = client.post("/share", data=data, content_type="multipart/form-data", headers=headers)
    assert res.status_code == 200
    assert len(payload_of(res)["images"]) == 1


# ── AC-6: 差し込みが要素を閉じない ────────────────────────
def test_payload_json_has_no_markup():
    # 誤りの語は決まった語だけ（ほかは null）。画像は base64 の文字だけなので要素を閉じない
    text = share_target.payload_json([bytearray(b"</script><b>&")], 0, "</script><b>&")
    assert "<" not in text and ">" not in text and "&" not in text
    body = json.loads(text)
    assert body["error"] is None
    assert base64.b64decode(body["images"][0]["data"]) == b"</script><b>&"
    assert json.loads(share_target.payload_json([], 3, share_target.BUSY)) == {
        "images": [],
        "dropped": 3,
        "error": "busy",
    }


def test_inject_without_body_appends():
    assert share_target.inject("<p>x", "{}").endswith('<script type="application/json" id="shared-images">{}</script>')


@pytest.mark.parametrize(
    "data,expected",
    [
        (PNG, "image/png"),
        (JPEG, "image/jpeg"),
        (b"RIFF\x00\x00\x00\x00WEBPVP8 ", "image/webp"),
        (b"GIF89a....", "image/gif"),
        (b"<svg></svg>", "application/octet-stream"),
        (b"", "application/octet-stream"),
    ],
)
def test_sniff_type(data, expected):
    assert share_target.sniff_type(data) == expected


# ── KEEP-3 ─────────────────────────────────────────
def test_get_share_is_spa_index(client):
    res = client.get("/share")
    assert res.status_code == 200
    assert "INDEX-MARK-3a1" in res.get_data(as_text=True)
    assert "shared-images" not in res.get_data(as_text=True)


def test_no_share_route_without_static(prod_env):
    app = create_app(prod_env, store=MemoryStore())
    res = app.test_client().post("/share", data={}, content_type="multipart/form-data")
    assert res.status_code == 404


# ── レビュー B1: 認証の無い入口で記憶を使い切られない ─────────────
def test_share_busy_does_not_hold_body(client):
    """同時に MAX_CONCURRENT 本を処理している間は、次の要求の本文を持たずに（読み捨てて）
    画像なしで busy。終われば受ける"""
    body, ctype = multipart_body([PNG])
    gates = [GateStream(body) for _ in range(share_target.MAX_CONCURRENT)]
    results: list = [None] * len(gates)

    def run(i):
        res = post_stream(client, gates[i], ctype)
        results[i] = payload_of(res)
        res.close()

    threads = [threading.Thread(target=run, args=(i,)) for i in range(len(gates))]
    for t in threads:
        t.start()
    for g in gates:
        assert g.started.wait(10)
    extra = CountingStream(body)
    res = post_stream(client, extra, ctype)
    assert payload_of(res) == {"images": [], "dropped": 0, "error": "busy"}
    # 読み捨てた（画像を返さない）。ほかの 2 本はまだ最初の読みで止まっている
    assert extra.reads >= 1
    assert all(not g.go.is_set() for g in gates)
    res.close()
    for g in gates:
        g.go.set()
    for t in threads:
        t.join(10)
    assert all(r is not None and len(r["images"]) == 1 for r in results)
    # 応答を閉じたらセマフォを返している
    again = post_share(client, [PNG])
    assert len(payload_of(again)["images"]) == 1


def test_drain_reads_until_limit_without_holding():
    stream = CountingStream(b"x" * (3 * share_target.CHUNK_BYTES + 5))
    share_target.drain(stream, limit=2 * share_target.CHUNK_BYTES)
    assert stream.tell() == 2 * share_target.CHUNK_BYTES
    share_target.drain(stream)
    assert stream.tell() == 3 * share_target.CHUNK_BYTES + 5


def test_share_many_at_once_keeps_memory_bounded(client):
    """上限いっぱいの本文を 8 本同時に送っても、処理するのは 2 本だけで、記憶の増え（tracemalloc の peak）が
    2 本分の上限に収まる。本文は送る前に作り、応答は塊のまま読み捨てる（測るのはサーバーの側）"""
    per = share_target.MAX_TOTAL_BYTES // share_target.MAX_IMAGES
    files = [PNG + bytes([i]) * (per - len(PNG) - 1) for i in range(share_target.MAX_IMAGES)]
    body, ctype = multipart_body(files)
    assert len(body) <= share_target.MAX_BODY_BYTES
    n = 8
    streams = [GateStream(body) for _ in range(n)]
    sizes: list[int | None] = [None] * n
    errors: list = [None] * n

    def run(i):
        res = post_stream(client, streams[i], ctype)
        got = 0
        head = b""
        for chunk in res.response:
            if len(head) < 1 << 16:
                head += chunk[:4096]
            got += len(chunk)
        res.close()
        sizes[i] = got
        errors[i] = b'"error":"busy"' in head or b'"error":"busy"' in chunk

    tracemalloc.start()
    try:
        threads = [threading.Thread(target=run, args=(i,)) for i in range(n)]
        for t in threads:
            t.start()
        # 2 本が読み始めた後に放す（ほかは busy で返っている）
        for t in threads:
            t.join(0.5)
        for s in streams:
            s.go.set()
        for t in threads:
            t.join(60)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert all(s is not None for s in sizes)
    served = [i for i in range(n) if not errors[i]]
    assert len(served) <= share_target.MAX_CONCURRENT
    assert len(served) >= 1
    # 1 本の上限: 画像の生のバイト（MAX_TOTAL_BYTES）+ base64 の 1 枚分 + 解析の溜め。2 本で 2 倍
    per_request = share_target.MAX_TOTAL_BYTES + 2 * share_target.MAX_IMAGE_BYTES
    assert peak < share_target.MAX_CONCURRENT * per_request, f"peak {peak / 2**20:.1f} MiB"
