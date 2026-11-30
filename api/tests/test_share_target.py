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
import re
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


@pytest.mark.parametrize("site", ["cross-site", "same-site", "Cross-Site"])
def test_share_from_other_site_redirects(client, site):
    res = post_share(client, [PNG], headers={"Sec-Fetch-Site": site})
    assert res.status_code == 303
    assert res.headers["Location"].endswith("/record")
    assert b"SHARE-PNG-MARK" not in res.data


@pytest.mark.parametrize("site", ["none", "same-origin", None])
def test_share_accepts_browser_initiated(client, site):
    headers = {} if site is None else {"Sec-Fetch-Site": site}
    data = {share_target.FILES_PART: [(io.BytesIO(PNG), "a.png")]}
    res = client.post("/share", data=data, content_type="multipart/form-data", headers=headers)
    assert res.status_code == 200
    assert len(payload_of(res)["images"]) == 1


# ── AC-6: 差し込みが要素を閉じない ────────────────────────
def test_payload_json_escapes_markup():
    text = share_target.payload_json([], 0, "</script><b>&")
    assert "<" not in text and ">" not in text and "&" not in text
    assert json.loads(text)["error"] == "</script><b>&"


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
