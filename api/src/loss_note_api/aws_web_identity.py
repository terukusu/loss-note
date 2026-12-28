"""鍵を置かずに AWS の短い資格情報を得て、S3 の GET に署名する（Issue #432・設計書 C129・ADR-0037）。依存は標準だけ。

- Cloud Run の実行用 SA の ID トークン（``identity_token``）を STS の ``AssumeRoleWithWebIdentity`` と交換する。
  長く残る AWS の鍵は持たない。環境変数・設定ファイルの AWS の資格情報は読まない（別のアカウントを拾わない）
- 得た資格情報（15 分）はインスタンスの記憶の中だけに、切れる 5 分前まで持つ
- 失敗は ``CredentialsUnavailable``（理由の短い名前だけ）。トークン・鍵・署名・ロールの識別子・応答の本文・例外の文言を
  例外・repr・ログに出さない
"""

import hashlib
import hmac
import re
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime

from loss_note_api.identity_token import IdentityTokenUnavailable

ROLE_ARN = re.compile(r"arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9+=,.@_/-]{1,256}", re.ASCII)
DURATION_SECONDS = 900
RENEW_BEFORE_SECONDS = 300
MAX_STS_BYTES = 64 * 1024
TIMEOUT_SECONDS = 3.0
EMPTY_SHA256 = hashlib.sha256(b"").hexdigest()
_NS = "{https://sts.amazonaws.com/doc/2011-06-15/}"


class CredentialsUnavailable(RuntimeError):
    """資格情報を得られない。args[0] は理由の短い名前だけ"""


@dataclass(frozen=True)
class Credentials:
    key_id: str = field(repr=False)
    secret: str = field(repr=False)
    token: str | None = field(repr=False)
    expires_at: float  # epoch 秒


def _hmac(key: bytes, text: str) -> bytes:
    return hmac.new(key, text.encode(), hashlib.sha256).digest()


def signed_headers(host: str, path: str, region: str, creds: Credentials, now: float,
                   extra: Mapping[str, str] | None = None) -> dict[str, str]:  # fmt: skip
    """S3 の GET（クエリなし・本文なし）の署名つきのヘッダ（Signature Version 4）。host は返さない（接続が付ける）"""
    stamp = datetime.fromtimestamp(now, UTC).strftime("%Y%m%dT%H%M%SZ")
    day = stamp[:8]
    headers = {"host": host, "x-amz-content-sha256": EMPTY_SHA256, "x-amz-date": stamp, **(extra or {})}
    if creds.token:
        headers["x-amz-security-token"] = creds.token
    names = sorted(headers)
    signed = ";".join(names)
    canonical = "\n".join(["GET", urllib.parse.quote(path, safe="/-_.~"), "",
                           *(f"{n}:{headers[n].strip()}" for n in names), "", signed, EMPTY_SHA256])  # fmt: skip
    scope = f"{day}/{region}/s3/aws4_request"
    to_sign = "\n".join(["AWS4-HMAC-SHA256", stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    key = _hmac(_hmac(_hmac(_hmac(f"AWS4{creds.secret}".encode(), day), region), "s3"), "aws4_request")
    signature = hmac.new(key, to_sign.encode(), hashlib.sha256).hexdigest()
    del headers["host"]
    headers["Authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={creds.key_id}/{scope}, SignedHeaders={signed}, Signature={signature}"
    )
    return headers


def parse_sts(raw: bytes) -> Credentials:
    """AssumeRoleWithWebIdentity の応答（XML）→ 資格情報"""
    # DTD・実体の宣言は使わない応答なので、あれば読まない（実体の展開をさせない）
    if len(raw) > MAX_STS_BYTES or b"<!" in raw:
        raise CredentialsUnavailable("stsShape")
    try:
        found = ET.fromstring(raw).find(f"./{_NS}AssumeRoleWithWebIdentityResult/{_NS}Credentials")
        if found is None:
            raise CredentialsUnavailable("stsShape")
        key_id, secret, token, expires = (
            (found.findtext(_NS + n) or "").strip()
            for n in ("AccessKeyId", "SecretAccessKey", "SessionToken", "Expiration")
        )
        expires_at = datetime.fromisoformat(expires).timestamp()
    except (ET.ParseError, ValueError):
        raise CredentialsUnavailable("stsShape") from None
    # ヘッダに入れるので、見える ASCII だけを受ける（改行などを入れさせない）
    if not all(re.fullmatch(r"[!-~]{1,8192}", v) for v in (key_id, secret, token)):
        raise CredentialsUnavailable("stsShape")
    return Credentials(key_id, secret, token, expires_at)


class WebIdentityCredentials:
    def __init__(self, role_arn: str, region: str, token_fn: Callable[[], str], open_fn: Callable, *,
                 clock: Callable[[], float] = time.time):  # fmt: skip
        """token_fn は ID トークンの取り方、open_fn は urllib の opener.open と同じ形（転送を追わない・プロキシなし）"""
        self._role_arn = role_arn
        self._url = f"https://sts.{region}.amazonaws.com/"
        self._token = token_fn
        self._open = open_fn
        self._clock = clock
        self._lock = threading.Lock()
        self._cached: Credentials | None = None

    def get(self) -> Credentials:
        with self._lock:
            cached = self._cached
            if cached is None or cached.expires_at - self._clock() <= RENEW_BEFORE_SECONDS:
                self._cached = None
                cached = self._cached = self._assume()
            return cached

    def forget(self) -> None:
        """断られた資格情報を捨てる（次は交換し直す）"""
        with self._lock:
            self._cached = None

    def _assume(self) -> Credentials:
        try:
            token = self._token()
        except IdentityTokenUnavailable:
            raise CredentialsUnavailable("identityToken") from None
        form = urllib.parse.urlencode({
            "Action": "AssumeRoleWithWebIdentity", "Version": "2011-06-15", "RoleArn": self._role_arn,
            "RoleSessionName": "loss-note", "DurationSeconds": DURATION_SECONDS, "WebIdentityToken": token,
        })  # fmt: skip
        req = urllib.request.Request(self._url, method="POST", data=form.encode("ascii"),
                                     headers={"Content-Type": "application/x-www-form-urlencoded"})  # fmt: skip
        try:
            with self._open(req, TIMEOUT_SECONDS) as res:
                if getattr(res, "status", None) != 200:
                    raise CredentialsUnavailable("sts")
                raw = res.read(MAX_STS_BYTES + 1)
        except CredentialsUnavailable:
            raise
        except Exception:
            # 断られた・つながらない。HTTPError の本文と文言にはロールの識別子が入りうるので持ち出さない
            raise CredentialsUnavailable("sts") from None
        return parse_sts(raw)
