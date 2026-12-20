"""足を付ける道具の書く先の利用者の検算（Issue #366・ADR-0035）。HTTP・保存先は偽の差し込み。値はすべて架空。"""

import pytest

from loss_note_api.bars_attach.identity import Stop, resolve_uid

OWNER = "owner@example.com"
UID = "ownerUid0001"


def ok_lookup(emails):
    assert emails == [OWNER]
    return [{"localId": UID, "emailVerified": True}]


def test_resolves_single_verified_user():
    assert resolve_uid(f" {OWNER} ", ok_lookup, lambda: [UID]) == UID


@pytest.mark.parametrize("raw,lookup,ids,needle", [
    (f"{OWNER},other@example.com", ok_lookup, lambda: [UID], "メールが 1 件でない（2 件）"),
    ("", ok_lookup, lambda: [UID], "メールが 1 件でない（0 件）"),
    (OWNER, lambda e: [], lambda: [UID], "利用者が 1 人でない（0 人）"),
    (OWNER, lambda e: [{"localId": "a", "emailVerified": True}, {"localId": "b", "emailVerified": True}],
     lambda: [UID], "利用者が 1 人でない（2 人）"),
    (OWNER, lambda e: [{"localId": UID, "emailVerified": False}], lambda: [UID], "確かめ済みでない"),
    (OWNER, ok_lookup, lambda: [UID, "otherUid"], "users の下の利用者"),
    (OWNER, ok_lookup, lambda: ["otherUid"], "users の下の利用者"),
    (OWNER, ok_lookup, lambda: [], "users の下の利用者"),
])  # fmt: skip
def test_stops(raw, lookup, ids, needle):
    with pytest.raises(Stop) as e:
        resolve_uid(raw, lookup, ids)
    assert needle in str(e.value)
    # 止めた文にメール・uid を入れない
    assert OWNER not in str(e.value) and UID not in str(e.value)
