"""重い SDK（google-cloud-firestore・claude-agent-sdk）の遅れた読み込みの入口（Issue #442）。

起動の段では読み込まない（最初の HTML を遅らせない。#60）ので、最初の読み込みは起動の準備のスレッドと、同時に来た要求の
スレッドが取り合う。Python の import の鍵はモジュールごとで、``google.cloud.firestore_v1.base_query`` を直接 import する
スレッドは「base_query の鍵 → 親パッケージの鍵」、``google.cloud.firestore`` を import するスレッドは「親パッケージの鍵
（``__init__`` の実行中）→ base_query の鍵」の順に取るので、重なると片方が ``_DeadlockError`` になり
（要求なら 500）、読み込みに失敗する。

ここで 1 本の鍵の中で読み込み、読み込んだ後は鍵を取らない。``loss_note_api`` の API の中では、関数の中で
これらの SDK を直接 import しない（``tests/test_lazy_sdk.py`` が検査する）。
"""

import threading
from types import SimpleNamespace

_lock = threading.Lock()
_firestore: SimpleNamespace | None = None


def firestore_sdk() -> SimpleNamespace:
    """``firestore``・``exceptions``（google.api_core）・``FieldFilter``・``FieldPath``。失敗は残さない（次の呼び出しで
    読み直す）"""
    global _firestore
    if _firestore is None:
        with _lock:
            if _firestore is None:
                from google.api_core import exceptions
                from google.cloud import firestore
                from google.cloud.firestore_v1.base_query import FieldFilter
                from google.cloud.firestore_v1.field_path import FieldPath

                _firestore = SimpleNamespace(
                    firestore=firestore, exceptions=exceptions, FieldFilter=FieldFilter, FieldPath=FieldPath
                )
    return _firestore


def load_claude_sdk() -> None:
    """claude_agent_sdk を読み込む（入っていなければ ImportError）。読み取りの部品（``statement_read``）はこの後に
    読み込み済みのものを使う"""
    with _lock:
        import claude_agent_sdk  # noqa: F401
