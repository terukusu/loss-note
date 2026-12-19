"""取引の文書の版（schemaVersion）の純関数（Issue #115・#116。ADR-0020 の決定 7・設計書 4.7）。

版は本文の形で決める: 足（``record.legs``）を持つ文書だけ 2、足の無い文書（先物・現物・CFD・前からの
オプションの取引）は 1 のまま（#116。直しても 1 のまま。2 にすると、前の版へ戻したときに先物の取引まで (a) の 409 で
直せなくなるため）。振り返り待ち（``record.pendingReview: true``。答えの欄を持たない決済済みの取引。#363・ADR-0032）の
文書は 3。埋めたら本文の形で 1 / 2 に戻る（版 2 までの API は版 3 の文書の直しを (a) の 409 で止めるので、前の版の
直す画面が答えを既定で埋めて保存しない）。

この版の API が知る版は ``SCHEMA_VERSION`` まで。保存済みの版がそれより大きい（新しい版の API が書いた）取引を
直すと、この版の知らない欄を落として上書きしてしまうので、書き込みの入口は 409 で拒む（(a)。#115）。
int（bool を除く）で ``SCHEMA_VERSION`` 以下のときだけ知る版とし、形の崩れた値・無い値も知らない版として扱う
（上書きしない側に倒す）。
"""

# 足の無い文書の版
LEGACY_VERSION = 1
# 足を持つ文書の版（#116）
LEGS_VERSION = 2
# 振り返り待ちの文書の版（#363・ADR-0032）
PENDING_VERSION = 3
# この版の API が知る最大の版
SCHEMA_VERSION = PENDING_VERSION


def is_known(doc: dict) -> bool:
    v = doc.get("schemaVersion")
    return type(v) is int and v <= SCHEMA_VERSION


def version_of(record: dict) -> int:
    """保存する record の形から版を決める（振り返り待ちなら 3、足を持てば 2、無ければ 1）"""
    if record.get("pendingReview") is True:
        return PENDING_VERSION
    return LEGS_VERSION if "legs" in record else LEGACY_VERSION
