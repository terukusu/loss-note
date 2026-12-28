"""足の依頼の理由の一覧と印の形が画面と同じ（Issue #404・設計書 C120・C121）。

fixture ``tests/fixtures/records/bars-request.json`` は TS のテスト（``tests/ui/bars-request-fixture.test.ts``）が
画面の理由の文（``ui/src/lib/bars-request.ts`` の ``FAILURE_TEXT``）の鍵から作る。API の列挙
（``bars_request.FAILURE_REASONS``）と理由・順が同じで、出した印の形（``request_of``）が画面の読む形と同じこと。
"""

from helpers.records import load_fixture

from loss_note_api import bars_request


def test_failure_reasons_match_screen():
    fixture = load_fixture("bars-request.json")
    assert list(bars_request.FAILURE_REASONS) == fixture["failureReasons"]


def test_try_reasons_match_screen():
    """その場で作れなかった理由（#431・C128）"""
    fixture = load_fixture("bars-request.json")
    assert list(bars_request.TRY_REASONS) == fixture["tryReasons"]
    tried = fixture["responses"]["tried"]
    assert bars_request.tried_of({"requestedAt": tried["requestedAt"]}, tried["tried"]["reason"],
                                 tried["tried"]["at"]) == tried  # fmt: skip


def test_request_shape_matches_screen():
    fixture = load_fixture("bars-request.json")
    requested = fixture["responses"]["requested"]
    assert bars_request.request_of(requested["requestedAt"]) == requested
    failed = fixture["responses"]["failed"]
    assert failed["failure"]["reason"] in bars_request.FAILURE_REASONS
    assert set(failed) == {"requestedAt", "failure"}
    assert set(failed["failure"]) == {"reason", "at"}
