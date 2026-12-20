"""本番の書く先の利用者（uid）の検算（#366・ADR-0035。#29 の前例と同じ規則）。HTTP・保存先は差し込み。

許可リスト（``loss-note-allowed-emails`` の最新の版。``allowlist.parse_allowlist`` で読む）のメールが 1 件だけ →
Authentication の ``accounts:lookup`` で利用者が 1 人だけ・メールが確かめ済み → Firestore の ``users`` の下の利用者が
1 人だけでそれと一致、のときだけ uid を返す。違えば ``Stop``（文に値を入れない = メール・uid を表示しない）。
"""

from collections.abc import Callable

from loss_note_api.allowlist import parse_allowlist


class Stop(Exception):
    """手順を止める（文は値を含まない）"""


def resolve_uid(allowlist_raw: str, lookup: Callable[[list[str]], list[dict]],
                user_ids: Callable[[], list[str]]) -> str:  # fmt: skip
    emails = sorted(parse_allowlist(allowlist_raw))
    if len(emails) != 1:
        raise Stop(f"許可リストのメールが 1 件でない（{len(emails)} 件）")
    users = lookup(emails)
    if len(users) != 1:
        raise Stop(f"Authentication の利用者が 1 人でない（{len(users)} 人）")
    if users[0].get("emailVerified") is not True:
        raise Stop("メールが確かめ済みでない")
    uid = users[0].get("localId")
    if not isinstance(uid, str) or not uid or "/" in uid:
        raise Stop("Authentication の利用者の ID の形でない")
    in_store = user_ids()
    if in_store != [uid]:
        raise Stop(f"Firestore の users の下の利用者が、許可リストの利用者 1 人だけでない（{len(in_store)} 人）")
    return uid
