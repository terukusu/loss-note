"""鍵を置かない AWS の資格情報と署名（Issue #432・ADR-0037）。通信はしない。値はすべて架空か AWS の文書の例。"""

import io
import urllib.error
import urllib.parse
from datetime import UTC, datetime

import pytest

from loss_note_api import aws_web_identity as w
from loss_note_api.aws_web_identity import Credentials, CredentialsUnavailable, WebIdentityCredentials
from loss_note_api.identity_token import IdentityTokenUnavailable

ROLE = "arn:aws:iam::" + "0" * 12 + ":role/example"
NOW = datetime(2027, 1, 29, 3, 0, tzinfo=UTC).timestamp()


def xml(expires="2027-01-29T03:15:00Z", key="EXAMPLEKEY", token="EXAMPLETOKEN") -> bytes:
    return (f'<AssumeRoleWithWebIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">'
            f"<AssumeRoleWithWebIdentityResult><Credentials><AccessKeyId>{key}</AccessKeyId>"
            f"<SecretAccessKey>EXAMPLESECRET</SecretAccessKey><SessionToken>{token}</SessionToken>"
            f"<Expiration>{expires}</Expiration></Credentials></AssumeRoleWithWebIdentityResult>"
            f"</AssumeRoleWithWebIdentityResponse>").encode()  # fmt: skip


class Sts:
    def __init__(self, reply=None):
        self.reply, self.requests = reply, []

    def open(self, req, timeout):
        self.requests.append(req)
        if isinstance(self.reply, Exception):
            raise self.reply
        res = io.BytesIO(xml() if self.reply is None else self.reply)
        res.status = 200
        return res


def test_signature_matches_the_published_example():
    """AWS の文書「Signature Calculations for the Authorization Header」の GET Object の例"""
    creds = Credentials("AKIAIOSFODNN7" + "EXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCY" + "EXAMPLEKEY", None, 0)
    got = w.signed_headers("examplebucket.s3.amazonaws.com", "/test.txt", "us-east-1", creds,
                           datetime(2013, 5, 24, tzinfo=UTC).timestamp(), {"range": "bytes=0-9"})  # fmt: skip
    assert got["Authorization"].endswith(
        "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, "
        "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41")
    assert "host" not in got


def test_session_token_and_payer_are_signed():
    creds = w.parse_sts(xml())
    got = w.signed_headers("h.example", "/a", "eu-west-1", creds, NOW, {"x-amz-request-payer": "requester"})
    assert got["x-amz-security-token"] == "EXAMPLETOKEN"
    assert "x-amz-request-payer;x-amz-security-token" in got["Authorization"]


def test_exchange_and_cache():
    sts, now = Sts(), [NOW]
    c = WebIdentityCredentials(ROLE, "eu-west-1", lambda: "a.b.c", sts.open, clock=lambda: now[0])
    assert c.get().key_id == "EXAMPLEKEY"
    req = sts.requests[0]
    assert req.full_url == "https://sts.eu-west-1.amazonaws.com/"
    form = dict(urllib.parse.parse_qsl(req.data.decode()))
    assert form == {"Action": "AssumeRoleWithWebIdentity", "Version": "2011-06-15", "RoleArn": ROLE,
                    "RoleSessionName": "loss-note", "DurationSeconds": "900", "WebIdentityToken": "a.b.c"}  # fmt: skip
    now[0] += 599
    c.get()
    assert len(sts.requests) == 1
    now[0] += 1  # 残り 5 分で取り直す
    c.get()
    assert len(sts.requests) == 2
    c.forget()
    now[0] = NOW
    c.get()
    assert len(sts.requests) == 3


@pytest.mark.parametrize("reply,reason", [
    (urllib.error.HTTPError("https://example.com", 403, ROLE, {}, io.BytesIO(ROLE.encode())), "sts"),
    (TimeoutError(ROLE), "sts"),
    (b"not xml", "stsShape"),
    (b"<a/>", "stsShape"),
    (b'<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>', "stsShape"),
    (xml(expires="?"), "stsShape"),
    (xml(key="A\nB"), "stsShape"),
    (xml(token=""), "stsShape"),
    (b" " * (w.MAX_STS_BYTES + 1), "stsShape"),
])  # fmt: skip
def test_failures_carry_only_a_short_reason(reply, reason):
    c = WebIdentityCredentials(ROLE, "eu-west-1", lambda: "a.b.c", Sts(reply).open, clock=lambda: NOW)
    with pytest.raises(CredentialsUnavailable) as e:
        c.get()
    assert e.value.args == (reason,) and e.value.__cause__ is None


def test_no_identity_token_sends_nothing():
    def token():
        raise IdentityTokenUnavailable("unreachable")

    sts = Sts()
    with pytest.raises(CredentialsUnavailable, match="^identityToken$"):
        WebIdentityCredentials(ROLE, "eu-west-1", token, sts.open).get()
    assert sts.requests == []


def test_repr_hides_the_values():
    assert "EXAMPLE" not in repr(w.parse_sts(xml()))


@pytest.mark.parametrize("arn,ok", [
    (ROLE, True), (ROLE + "\n", False), ("", False), (ROLE.replace(":role/", ":user/"), False),
    ("arn:aws:iam::1:role/example", False),
])  # fmt: skip
def test_role_arn_shape(arn, ok):
    assert bool(w.ROLE_ARN.fullmatch(arn)) is ok
