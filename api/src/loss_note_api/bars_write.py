"""足のデータ（#365・ADR-0034）を取引に付ける書き込み（API の入口 ``PUT /api/trades/{id}/bars`` と、管理用の道具
``bars_attach``（#366・ADR-0035）が共有する）。

検査を通った値（``schema.validate_bars`` の値）を受け、足の文書と取引の要約・更新の時刻を保存先の
1 トランザクションで書く。取引に合う範囲（``bars.range_issues``）は保存済みのエントリーでトランザクションの
中で見る。書くのは足の文書と、取引の文書の ``bars``・``updatedAt`` だけ（record・snapshot・charts・
schemaVersion・心理のタグ・Good / More・逆参照は変えない）。足の依頼の印（``bars_request``。#404）は同じ書き込みで外す
（付いたので依頼は済み）。切り戻し（``remove``）は印を戻さない。

例外: ``bars.TooLarge``（保存の形が大きすぎる）・``store.InvalidRecord``（範囲の外・エントリーの時刻なし）・
``store.UnknownSchemaVersion``（知らない版の取引）・``store.StoreUnavailable``。取引が無ければ None。
"""

from collections.abc import Callable

from loss_note_api import bars, bars_request
from loss_note_api.store import InvalidRecord, Store


def next_updated_at(now: int, prev: int | None) -> int:
    """直した時刻は必ず進める（``routes.next_updated_at`` と同じ）"""
    return now if prev is None else max(now, prev + 1)


class NotTarget(Exception):
    """管理用の道具の前提（expect）がトランザクションの中で外れた（何も書かない）"""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def put(store: Store, uid: str, trade_id: str, value: dict, clock: Callable[[], int],
        expect: Callable[[dict], str | None] | None = None) -> dict | None:  # fmt: skip
    """足を付ける（付け直すと置き換わる）。戻り値は書いた取引の文書（取引が無ければ None）。
    expect（管理用の道具だけ。API の入口は渡さない）: トランザクションの中で読んだ文書を受け、理由を返せば NotTarget で
    何も書かない（読んだ後に答えが入った・別の回が付けた取引を上書きしない。#366）"""
    bars_doc = bars.stored_doc(value, clock())
    summary = bars.summary_of(value)

    def mutate(doc: dict) -> dict:
        if expect is not None and (reason := expect(doc)):
            raise NotTarget(reason)
        # 取引に合う範囲（C110）は保存済みのエントリーの時刻で見る。外れたら何も書かない
        issues = bars.range_issues(doc["record"], value)
        if issues:
            raise InvalidRecord(issues)
        # 足の依頼の印（#404・C120）は同じトランザクションで外す（印の無い文書は今と同じ）
        return {**bars_request.without(doc), bars.KEY: summary,
                "updatedAt": next_updated_at(clock(), doc.get("updatedAt"))}  # fmt: skip

    return store.put_bars(uid, trade_id, bars_doc, mutate)


def remove(store: Store, uid: str, trade_id: str, expected: dict, clock: Callable[[], int]) -> str:
    """管理用の道具の切り戻し（#366）: 取引の要約が expected と同じときだけ、足の文書を消し要約の鍵を外す。
    戻り値 ``"removed"`` / ``"changed"``（要約が違う = 触らない）/ ``"missing"``（取引が無い）。
    API の入口は無い（ADR-0034）"""
    state = {"result": "removed"}

    def mutate(doc: dict) -> dict | None:
        if doc.get(bars.KEY) != expected:
            state["result"] = "changed"
            return None
        new = {k: v for k, v in doc.items() if k != bars.KEY}
        new["updatedAt"] = next_updated_at(clock(), doc.get("updatedAt"))
        return new

    if store.remove_bars(uid, trade_id, mutate) is None:
        return "missing"
    return state["result"]
