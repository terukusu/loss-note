"""写真の「共有」から受け取る画像（Issue #78・ADR-0030）。

Android の Chrome でホーム画面に入れたアプリは、manifest の ``share_target`` で共有の行き先に出て、選んだ画像を
``POST /share``（multipart）で送ってくる。サービスワーカーは置かない（ADR-0018）ので、ここで受けて、記録する画面の
index.html に画像を差し込んで同じ応答で返す（折り返し）。画面は描く前に差し込みを読み、記憶の中だけで
記録する画面へ渡す。

- 保存しない（ADR-0005・ADR-0006）: 画像は記憶の中だけで読み、応答に入れて返したら捨てる。Firestore・ディスク・ログに
  書かない。応答は ``no-store``。ログは枚数と理由だけ
- 認証の無い入口なので、記憶を使い切られない形にする（#78 のレビュー B1）:
  - 本文を読む（受け取る・読み捨てる）のはインスタンスごとに ``MAX_CONCURRENT`` 本（``web.py`` のセマフォ）。
    取れなければ本文を読まずに画像なしで ``error: busy``（待たせない）
  - 本文の読みは ``READ_DEADLINE_SECONDS`` で打ち切る（``DeadlineStream``。遅い送信でスレッドを持ち続けられない）。
    受け取らない本文（大きすぎた・形が違う）は締め切りの内側で読み捨ててから返す（``drain``。読まずに返すと
    ブラウザは送り終える前に切られる）
  - 本文はストリームのまま multipart を解き（``read_images``）、上限を超えたらその場で打ち切る。一度に持つのは画像の生の
    バイトだけ（画像でない部分・``MAX_IMAGES`` 枚目より後は数えるだけで持たない）
  - 応答は生成器で送る（``response_chunks``）。base64 は 1 枚ずつ作って送り、送った画像は手放す
  - 上限: 1 枚 ``MAX_IMAGE_BYTES``・合計 ``MAX_TOTAL_BYTES``・``MAX_IMAGES`` 枚。超えたら画像なしで ``error: tooLarge``
- 別のサイトからの送信（ほかのサイトのフォーム）: ``Sec-Fetch-Site`` が cross-site・same-site なら受け取らず、記録する
  画面へ 303 で移す（共有はブラウザが始めるので none。ヘッダの無い古いブラウザは受ける）
- 差し込み: ``<script type="application/json">``（実行されない・CSP の script-src に当たらない）。中身は base64 の文字と
  決まった語・数だけなので、文書の中で要素を閉じない（誤りの語は ``ERRORS`` のほかは null にする）

この節の関数は純関数（Flask を import しない）。入口は ``web.register_static`` が足す。
"""

import base64
import json
import time
from collections.abc import Callable, Iterator
from typing import Any, BinaryIO

from werkzeug.exceptions import RequestEntityTooLarge
from werkzeug.sansio.multipart import Data, Epilogue, Field, File, MultipartDecoder, NeedData

# manifest の share_target の action・files の name と同じ（ui/public/manifest.webmanifest）
SHARE_PATH = "/share"
FILES_PART = "images"
# 画面が読む要素の id（ui/src/lib/share-target.ts の SHARE_PAYLOAD_ID と同じ）
PAYLOAD_ID = "shared-images"
# 受け取らなかったときの移り先（記録する画面）
RECORD_PATH = "/record"

# 1 回に受け取る枚数（明細 1 + チャート 7 = 記録する画面の 1 段目でまとめて選んで入る最大）
MAX_IMAGES = 8
# 1 枚の上限。画面が選んだファイルを受ける上限（ui/src/lib/image-limits.ts の SOURCE_MAX_BYTES = 30 MB）より小さく、
# スマホのスクショ（PNG で多くて数 MB）が収まる大きさ。画面はここから明細・チャートの上限（MAX_BYTES = 500 KB）へ
# 描き直す（選んだときと同じ）。
# tests/ui/share-target.test.ts が SOURCE_MAX_BYTES 以下であることを確かめる
MAX_IMAGE_BYTES = 6 * 1024 * 1024
# 合計の上限（画像の生のバイト）。base64 で 4/3 倍になった応答（16 MiB + index.html）が Cloud Run の 32 MiB に収まる
MAX_TOTAL_BYTES = 12 * 1024 * 1024
# 部分の数（画像の枚数の上限を超えて送られても、数えて dropped にできる分）。超えたら tooLarge
MAX_PARTS = 64
# 本文の上限（画像の合計 + 部分の見出し・境界の分）。Content-Length がこれを超えていれば読まずに断る
MAX_BODY_BYTES = MAX_TOTAL_BYTES + MAX_PARTS * 1024
# 画像でない部分（共有の title・text など）の 1 つの大きさ。持たずに数えるだけ
MAX_FIELD_BYTES = 64 * 1024
# 解析の内側の溜め（MultipartDecoder の max_form_memory_size。読む塊の 2 倍）
CHUNK_BYTES = 64 * 1024
MAX_FORM_MEMORY = 2 * CHUNK_BYTES
# インスタンスごとに本文を読む（受け取る・読み捨てる）本数（web.py のセマフォ）。取れなければ本文を読まずに
# 画像なしで busy を返す（待たせない）。共有の入口が本文の読みで持つスレッドはこの本数まで
MAX_CONCURRENT = 2
# 受け取らない本文（大きすぎた・形が違う）を読み捨てる上限。読まずに返すとブラウザは送り終える前に接続を切られて
# 誤りの画面になるので、持たずに読み捨ててから返す（記憶は塊 1 つ分）。Cloud Run の要求の上限（32 MiB）より少し上
MAX_DRAIN_BYTES = 33 * 1024 * 1024
# 1 要求の本文の読み（受け取る・読み捨てるの合計）の締め切り（秒）。遅い送信でスレッドを持ち続けられないように、
# 過ぎたら読むのをやめて接続を閉じる。12 MiB を 15 秒 = 約 7 Mbps の上り
READ_DEADLINE_SECONDS = 15.0
# 応答を送る間の 1 回の書き込みの待ちの上限（秒）。応答を読まない客にスレッドを持ち続けられないように
SEND_TIMEOUT_SECONDS = 30.0

TOO_LARGE = "tooLarge"
BUSY = "busy"
ERRORS = frozenset({TOO_LARGE, BUSY})

# 受け取らない Sec-Fetch-Site（別のサイトから始まった送信）
_REJECTED_SITES = frozenset({"cross-site", "same-site"})


def accepts_site(sec_fetch_site: str | None) -> bool:
    """共有として受け取ってよい送信か（ブラウザが始めた none・同じオリジン・ヘッダの無い古いブラウザ）"""
    return (sec_fetch_site or "").strip().lower() not in _REJECTED_SITES


def sniff_type(data: bytes | bytearray) -> str:
    """先頭のバイトで決める形式（送ってきた Content-Type は信じない）。知らない形式は application/octet-stream
    （画面の描き直しが読めなければ今の「画像として読めない」の文になる）"""
    head = bytes(data[:12])
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return "application/octet-stream"


class ShareTooLarge(Exception):
    """上限を超えた（解くのをやめる。残りの本文は呼び手が読み捨てる）"""


class ShareTimeout(Exception):
    """本文の読みの締め切りを過ぎた（読むのをやめて接続を閉じる）"""


class DeadlineStream:
    """締め切りつきの本文。読むたびに残りの時間を見て、過ぎていれば ``ShareTimeout``。``sock``（gunicorn の
    ``gunicorn.socket``）があれば、1 回の読みの待ちもその残りの時間で打ち切る（揃うまで待ち続けない）"""

    def __init__(
        self,
        stream: BinaryIO,
        deadline: float,
        sock: Any = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._stream = stream
        self._deadline = deadline
        self._sock = sock
        self._clock = clock

    def read(self, n: int = -1) -> bytes:
        left = self._deadline - self._clock()
        if left <= 0:
            raise ShareTimeout
        if self._sock is not None:
            self._sock.settimeout(left)
        try:
            return self._stream.read(n)
        except TimeoutError:
            raise ShareTimeout from None
        except Exception:
            # Werkzeug は読みの失敗（待ちの打ち切りを含む）を ClientDisconnected に包む。締め切りを過ぎていれば打ち切り
            if self._clock() >= self._deadline:
                raise ShareTimeout from None
            raise


def read_images(stream: Any, boundary: bytes) -> tuple[list[bytearray], int]:
    """multipart の本文をストリームのまま解き、``FILES_PART`` の画像を送られた順に返す（返す画像, 返さなかった枚数）。

    - 持つのは ``MAX_IMAGES`` 枚目までの画像の生のバイトだけ。ほかの部分と 9 枚目からは数えるだけ。
      空のファイルは数えない
    - 1 枚が ``MAX_IMAGE_BYTES``・合計が ``MAX_TOTAL_BYTES``・読んだ本文が ``MAX_BODY_BYTES``・部分が ``MAX_PARTS``・
      画像でない部分が ``MAX_FIELD_BYTES`` を超えたら、その場で ``ShareTooLarge``（残りを読まない）
    - 形の壊れた本文は ``ValueError``"""
    decoder = MultipartDecoder(boundary, MAX_FORM_MEMORY, max_parts=MAX_PARTS)
    kept: list[bytearray] = []
    dropped = 0
    total = 0
    read = 0
    buf: bytearray | None = None
    is_image = False
    size = 0
    while True:
        try:
            event = decoder.next_event()
        except RequestEntityTooLarge:
            raise ShareTooLarge from None
        if isinstance(event, NeedData):
            if decoder.complete:
                raise ValueError("本文が途中で終わった")
            chunk = stream.read(CHUNK_BYTES)
            read += len(chunk)
            if read > MAX_BODY_BYTES:
                raise ShareTooLarge
            try:
                decoder.receive_data(chunk or None)
            except RequestEntityTooLarge:
                raise ShareTooLarge from None
            continue
        if isinstance(event, Epilogue):
            return kept, dropped
        if isinstance(event, (Field, File)):
            is_image = isinstance(event, File) and event.name == FILES_PART
            buf = bytearray() if is_image and len(kept) < MAX_IMAGES else None
            size = 0
            continue
        if isinstance(event, Data):
            size += len(event.data)
            if is_image:
                if size > MAX_IMAGE_BYTES:
                    raise ShareTooLarge
                if buf is not None:
                    total += len(event.data)
                    if total > MAX_TOTAL_BYTES:
                        raise ShareTooLarge
                    buf += event.data
            elif size > MAX_FIELD_BYTES:
                raise ShareTooLarge
            if not event.more_data and is_image:
                if size > 0:
                    if buf is not None:
                        kept.append(buf)
                    else:
                        dropped += 1
                buf = None
                is_image = False


def drain(stream: Any, limit: int = MAX_DRAIN_BYTES) -> bool:
    """本文を持たずに読み捨てる（``limit`` まで）。最後まで読めたら True。上限・締め切り・切断でやめたら False
    （呼び手は接続を閉じる）"""
    read = 0
    while read < limit:
        try:
            chunk = stream.read(min(CHUNK_BYTES, limit - read))
        except Exception:  # noqa: BLE001 - 切れた・上限・締め切りの例外は読み捨てをやめるだけ
            return False
        if not chunk:
            return True
        read += len(chunk)
    return False


def _tail(dropped: int, error: str | None) -> bytes:
    err = "null" if error is None else json.dumps(error if error in ERRORS else None)
    return f'],"dropped":{int(dropped)},"error":{err}}}'.encode("ascii")


def payload_chunks(images: list[bytearray], dropped: int, error: str | None) -> Iterator[bytes]:
    """差し込む JSON を塊で返す。base64 は 1 枚ずつ作り、作った画像は ``images`` の中で手放す（記憶を早く返す）。
    中身は base64 の文字・決まった形式の名前・数・決まった誤りの語だけ（文書の中で要素を閉じない）"""
    yield b'{"images":['
    for i in range(len(images)):
        data = images[i]
        images[i] = bytearray()
        yield (b"," if i else b"") + b'{"type":"' + sniff_type(data).encode("ascii") + b'","data":"'
        encoded = base64.b64encode(data)
        del data
        yield encoded
        del encoded
        yield b'"}'
    yield _tail(dropped, error)


def payload_json(images: list[bytearray], dropped: int, error: str | None) -> str:
    """差し込む JSON の全体（テストと小さな応答用）"""
    return b"".join(payload_chunks(list(images), dropped, error)).decode("ascii")


def split_index(index_html: str) -> tuple[bytes, bytes]:
    """index.html を差し込む所（</body> の前。無ければ末尾）で 2 つに分ける"""
    at = index_html.rfind("</body>")
    if at < 0:
        at = len(index_html)
    return index_html[:at].encode("utf-8"), index_html[at:].encode("utf-8")


def response_chunks(
    index_parts: tuple[bytes, bytes], images: list[bytearray], dropped: int, error: str | None
) -> Iterator[bytes]:
    """応答の本文の塊（index.html の前半 → 差し込み → 後半）"""
    head, tail = index_parts
    yield head + f'<script type="application/json" id="{PAYLOAD_ID}">'.encode("ascii")
    yield from payload_chunks(images, dropped, error)
    yield b"</script>" + tail


def inject(index_html: str, payload: str) -> str:
    """index.html の </body> の前に差し込む（無ければ末尾）"""
    head, tail = split_index(index_html)
    tag = f'<script type="application/json" id="{PAYLOAD_ID}">{payload}</script>'
    return head.decode("utf-8") + tag + tail.decode("utf-8")
