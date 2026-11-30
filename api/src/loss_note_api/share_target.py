"""写真の「共有」から受け取る画像（Issue #78・ADR-0030）。

Android の Chrome でホーム画面に入れたアプリは、manifest の ``share_target`` で共有の行き先に出て、選んだ画像を
``POST /share``（multipart）で送ってくる。サービスワーカーは置かない（ADR-0018）ので、ここで受けて、記録する画面の
index.html に画像を差し込んで同じ応答で返す（折り返し）。画面は描く前に差し込みを読み、記憶の中だけで
記録する画面へ渡す。

- 保存しない（ADR-0005・ADR-0006）: 画像は記憶の中だけで読み（``app.MemoryOnlyRequest``）、応答に入れて返したら捨てる。
  Firestore・ディスク・ログに書かない。応答は ``no-store``。ログは枚数とバイト数だけ
- 上限: 1 回に ``MAX_IMAGES`` 枚（明細 1 + チャート 7。超えた分は ``dropped`` に数えて返さない）、本文の全体
  ``MAX_TOTAL_BYTES``（超えたら本文を読まずに画像なしで ``error: tooLarge``）
- 別のサイトからの送信（ほかのサイトのフォーム）: ``Sec-Fetch-Site`` が cross-site・same-site なら受け取らず、記録する
  画面へ 303 で移す（共有はブラウザが始めるので none。ヘッダの無い古いブラウザは受ける）
- 差し込み: ``<script type="application/json">``（実行されない・CSP の script-src に当たらない）。JSON の
  ``<`` ``>`` ``&`` は ``\\u003c`` などにして、文書の中で要素を閉じない

この節の関数は純関数（Flask を import しない）。入口は ``web.register_static`` が足す。
"""

import base64
import json
from collections.abc import Iterable

# manifest の share_target の action・files の name と同じ（ui/public/manifest.webmanifest）
SHARE_PATH = "/share"
FILES_PART = "images"
# 画面が読む要素の id（ui/src/lib/share-target.ts の SHARE_PAYLOAD_ID と同じ）
PAYLOAD_ID = "shared-images"
# 受け取らなかったときの移り先（記録する画面）
RECORD_PATH = "/record"

# 1 回に受け取る枚数（明細 1 + チャート 7 = 記録する画面の 1 段目でまとめて選んで入る最大）
MAX_IMAGES = 8
# 本文の全体（base64 で 4/3 倍になった応答が Cloud Run の 32 MiB に収まり、1 GiB の記憶で並んでも足りる大きさ）
MAX_TOTAL_BYTES = 16 * 1024 * 1024
# Werkzeug の max_form_memory_size に渡す値。解析は部分がファイルかを見ずに「解析の残り + 読んだ塊（64 KiB）」と
# 比べるので、塊の 2 倍にする（charts.MAX_FORM_MEMORY と同じ理由。#151）。共有の文字の部分もこれで抑える
MAX_FORM_MEMORY = 2 * 64 * 1024
# 部分の数（画像の枚数の上限を超えて送られても、数えて dropped にできる分）。超えたら tooLarge
MAX_PARTS = 64

TOO_LARGE = "tooLarge"

# 受け取らない Sec-Fetch-Site（別のサイトから始まった送信）
_REJECTED_SITES = frozenset({"cross-site", "same-site"})


def accepts_site(sec_fetch_site: str | None) -> bool:
    """共有として受け取ってよい送信か（ブラウザが始めた none・同じオリジン・ヘッダの無い古いブラウザ）"""
    return (sec_fetch_site or "").strip().lower() not in _REJECTED_SITES


def sniff_type(data: bytes) -> str:
    """先頭のバイトで決める形式（送ってきた Content-Type は信じない）。知らない形式は application/octet-stream
    （画面の描き直しが読めなければ今の「画像として読めない」の文になる）"""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return "application/octet-stream"


def pick_images(files: Iterable[bytes]) -> tuple[list[bytes], int]:
    """送られた順のファイル → (返す画像, 返さなかった枚数)。空のファイルは数えずに捨てる"""
    kept: list[bytes] = []
    dropped = 0
    for data in files:
        if not data:
            continue
        if len(kept) < MAX_IMAGES:
            kept.append(data)
        else:
            dropped += 1
    return kept, dropped


def payload_json(images: Iterable[bytes], dropped: int, error: str | None) -> str:
    """差し込む JSON（文書の中で要素を閉じない形）"""
    body = {
        "images": [{"type": sniff_type(b), "data": base64.b64encode(b).decode("ascii")} for b in images],
        "dropped": dropped,
        "error": error,
    }
    text = json.dumps(body, ensure_ascii=True, separators=(",", ":"))
    return text.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


def inject(index_html: str, payload: str) -> str:
    """index.html の </body> の前に差し込む（無ければ末尾）"""
    tag = f'<script type="application/json" id="{PAYLOAD_ID}">{payload}</script>'
    at = index_html.rfind("</body>")
    if at < 0:
        return index_html + tag
    return index_html[:at] + tag + index_html[at:]
