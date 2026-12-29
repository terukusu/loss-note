"""足のデータ（#365・ADR-0034）を取引に付ける書き込み（API の入口 ``PUT /api/trades/{id}/bars`` と、管理用の道具
``bars_attach``（#366・ADR-0035）が共有する）。

検査を通った値（``schema.validate_bars`` の値）を受け、足の文書と取引の要約・更新の時刻を保存先の
1 トランザクションで書く。取引に合う範囲（``bars.range_issues``）は保存済みのエントリーでトランザクションの
中で見る。書くのは足の文書と、取引の文書の ``bars``・``updatedAt`` だけ（record・snapshot・charts・
schemaVersion・心理のタグ・Good / More・逆参照は変えない）。足の依頼の印（``bars_request``。#404）は同じ書き込みで外す
（付いたので依頼は済み）。切り戻し（``remove``）は既定では印を戻さない（道具の detach だけが ``restore`` で
付ける前の依頼の印を戻す。#404 の PR-C）。付けられなかった依頼に理由を書くのは ``fail_request``（道具だけ。
#404 の PR-C・C122）。
例外は日経 225 のオプションの振り返り待ち（``underlying_prices``。#459・C139）: record の空の原資産の価格と
最上位の印 ``chartPrices`` も同じトランザクションで書く（既に付いている取引は ``fill_prices``）。

例外: ``bars.TooLarge``（保存の形が大きすぎる）・``store.InvalidRecord``（範囲の外・エントリーの時刻なし）・
``store.UnknownSchemaVersion``（知らない版の取引）・``store.StoreUnavailable``。取引が無ければ None。
"""

from collections.abc import Callable

from loss_note_api import bar_frames, bars, bars_request, underlying_prices
from loss_note_api.store import InvalidRecord, Store, UnknownSchemaVersion


def next_updated_at(now: int, prev: int | None) -> int:
    """直した時刻は必ず進める（``routes.next_updated_at`` と同じ）"""
    return now if prev is None else max(now, prev + 1)


class NotTarget(Exception):
    """管理用の道具の前提（expect）がトランザクションの中で外れた（何も書かない）"""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def put(store: Store, uid: str, trade_id: str, value: dict, clock: Callable[[], int],
        expect: Callable[[dict], str | None] | None = None, frames: list[dict] | None = None,
        failures: dict[str, str] | None = None) -> dict | None:  # fmt: skip
    """足を付ける（付け直すと置き換わる）。戻り値は書いた取引の文書（取引が無ければ None）。
    expect（管理用の道具だけ。API の入口は渡さない）: トランザクションの中で読んだ文書を受け、理由を返せば NotTarget で
    何も書かない（読んだ後に答えが入った・別の回が付けた取引を上書きしない。#366）。
    frames・failures = 同じ 1 回の取得から組めた、ほかの時間足と組めなかった理由（#441）"""
    now = clock()
    bars_doc = bars.stored_doc(value, now)
    frame_docs = {v["timeframe"]: bars.stored_doc(v, now) for v in frames or []}
    summary = bars.summary_of(value)

    def mutate(doc: dict) -> dict:
        if expect is not None and (reason := expect(doc)):
            raise NotTarget(reason)
        # 取引に合う範囲（C110）は保存済みのエントリーの時刻で見る。外れたら何も書かない
        issues = bars.range_issues(doc["record"], value)
        if issues:
            raise InvalidRecord(issues)
        # 足の依頼の印（#404・C120）は同じトランザクションで外す（印の無い文書は今と同じ）
        # 前の足から作った、ほかの時間足は値が合わないので残さない（文書は保存先が消す。#441）
        kept = {k: v for k, v in bars_request.without(doc).items() if k != bar_frames.KEY}
        new = {**kept, bars.KEY: summary,
               "updatedAt": next_updated_at(clock(), doc.get("updatedAt"))}  # fmt: skip
        new = underlying_prices.fill(new, [value, *(frames or [])])
        reasons = failures or {}
        tried = dict.fromkeys(reasons, (value.get("source") or "",))
        return bar_frames.with_marks(new, frames or [], reasons, tried, now)

    return store.put_bars(uid, trade_id, bars_doc, mutate, frame_docs)


def put_frames(store: Store, uid: str, trade_id: str, read: dict, values: list[dict], failures: dict[str, str],
               sources: dict[str, tuple[str, ...]], clock: Callable[[], int], *,
               refine: bool = False) -> dict | None:  # fmt: skip
    """チャートのある取引に、ほかの時間足を足す（#441・C131）。書くのは時間足の文書と取引の最上位の ``barFrames`` だけ
    （取引の応答に出ないので ``updatedAt`` も進めない）。取っている間に記録・足が変わっていれば何も書かずに今の文書を
    返す。戻り値は今の取引の文書（無ければ None）。refine（チャートを作った直後だけ。#459）: 足の値で入れた原資産の
    価格を短い足の値に入れ直す。本人が時間足を選んだときは記録を変えない（開いている下書きと食い違わない）"""
    now = clock()
    docs = {v["timeframe"]: bars.stored_doc(v, now) for v in values}

    def mutate(doc: dict) -> dict:
        if doc.get("record") != read.get("record") or doc.get(bars.KEY) != read.get(bars.KEY):
            raise NotTarget("changedSinceRead")
        new = underlying_prices.fill(doc, values, refine=True) if refine else doc
        if new is not doc:
            new = {**new, "updatedAt": next_updated_at(clock(), doc.get("updatedAt"))}
        return bar_frames.with_marks(new, values, failures, sources, now)

    try:
        return store.put_bars(uid, trade_id, None, mutate, docs)
    except (NotTarget, UnknownSchemaVersion):
        return store.get_trade(uid, trade_id)


def remove(store: Store, uid: str, trade_id: str, expected: dict, clock: Callable[[], int],
           restore: dict | None = None) -> str:  # fmt: skip
    """管理用の道具の切り戻し（#366）: 取引の要約が expected と同じときだけ、足の文書（ほかの時間足も）と要約を消す。
    戻り値 ``"removed"`` / ``"changed"``（要約が違う = 触らない）/ ``"missing"``（取引が無い）。
    restore（#404 の PR-C）: 付ける前にあった依頼の印（``{requestedAt}``）。外すときに取引に印が無ければ同じ
    トランザクションで戻す（既定 None = 今と同じ。理由は戻さない）。振り返り待ちの、足の値で入れたままの原資産の価格も
    空に戻す（#459）。API の入口は無い（ADR-0034）"""
    state = {"result": "removed"}

    def mutate(doc: dict) -> dict | None:
        if doc.get(bars.KEY) != expected:
            state["result"] = "changed"
            return None
        new = underlying_prices.unfill({k: v for k, v in doc.items() if k not in (bars.KEY, bar_frames.KEY)})
        if restore is not None and bars_request.KEY not in new:
            new[bars_request.KEY] = {"requestedAt": restore["requestedAt"]}
        new["updatedAt"] = next_updated_at(clock(), doc.get("updatedAt"))
        return new

    if store.remove_bars(uid, trade_id, mutate) is None:
        return "missing"
    return state["result"]


def fill_prices(store: Store, uid: str, trade_id: str, read: dict, values: list[dict],
                clock: Callable[[], int]) -> str:  # fmt: skip
    """管理用の道具（#459・C139）: 既に付いている足の値で原資産の価格を入れる。読んだ後に取引が変わっていれば書かない。
    戻り値 ``"filled"`` / ``"changed"`` / ``"missing"``"""
    def mutate(doc: dict) -> dict:
        if any(doc.get(k) != read.get(k) for k in ("record", bars.KEY, bar_frames.KEY, underlying_prices.KEY)):
            raise NotTarget("changedSinceRead")
        new = underlying_prices.fill(doc, values, refine=True)
        return {**new, "updatedAt": next_updated_at(clock(), doc.get("updatedAt"))}

    try:
        docs = store.set_emotion_tags(uid, [trade_id], mutate)
    except (NotTarget, UnknownSchemaVersion):
        return "changed"
    return "missing" if docs is None else "filled"


def unfill_prices(store: Store, uid: str, trade_id: str, fields: tuple[str, ...], clock: Callable[[], int]) -> str:
    """管理用の道具（``fill_prices`` の切り戻し）: 入れた値のままの欄だけを空に戻す（足は残す）。戻り値 ``"unfilled"`` /
    ``"kept"``（本人が変えた・答えのある取引 = 触らない）/ ``"missing"``"""
    def mutate(doc: dict) -> dict:
        new = underlying_prices.unfill(doc, fields)
        if new is doc:
            raise NotTarget("changedSinceRead")
        return {**new, "updatedAt": next_updated_at(clock(), doc.get("updatedAt"))}

    try:
        docs = store.set_emotion_tags(uid, [trade_id], mutate)
    except (NotTarget, UnknownSchemaVersion):
        return "kept"
    return "missing" if docs is None else "unfilled"


def fail_request(store: Store, uid: str, trade_id: str, read_request: dict, reason: str,
                 clock: Callable[[], int]) -> str:  # fmt: skip
    """管理用の道具（#404 の PR-C・C122）: 依頼の取引に付けられなかった理由を印に書く。
    トランザクションの中で「要約が無く、印が読んだ値（read_request）と同じ」ときだけ書く（本人の取り消し・出し直し・
    別の回の書き込みを上書きしない）。書くのは印と ``updatedAt`` だけ。
    戻り値 ``"marked"`` / ``"changed"``（前提が外れた・知らない版 = 書かない）/ ``"missing"``（取引が無い）。
    ``StoreUnavailable`` などは投げる"""
    def mutate(doc: dict) -> dict:
        if doc.get(bars.KEY) or doc.get(bars_request.KEY) != read_request:
            raise NotTarget("changedSinceRead")
        now = clock()
        return {**doc, bars_request.KEY: bars_request.failure_of(read_request, reason, now),
                "updatedAt": next_updated_at(now, doc.get("updatedAt"))}  # fmt: skip

    try:
        docs = store.set_emotion_tags(uid, [trade_id], mutate)
    except (NotTarget, UnknownSchemaVersion):
        return "changed"
    return "missing" if docs is None else "marked"


def note_try(store: Store, uid: str, trade_id: str, read_request: dict, reason: str,
             clock: Callable[[], int], sources: tuple[str, ...] = ()) -> dict | None:  # fmt: skip
    """その場で作れなかった理由を印に書く（#431・C128。``bars_request.tried_of``）。印が読んだ値のままで
    要約が無いときだけ書き、ほかは何も書かない（取り消し・出し直し・別の回の書き込みを
    上書きしない）。戻り値は今の取引の文書（無ければ None）"""
    def mutate(doc: dict) -> dict:
        if doc.get(bars.KEY) or doc.get(bars_request.KEY) != read_request:
            raise NotTarget("changedSinceRead")
        now = clock()
        return {**doc, bars_request.KEY: bars_request.tried_of(read_request, reason, now, sources),
                "updatedAt": next_updated_at(now, doc.get("updatedAt"))}  # fmt: skip

    try:
        docs = store.set_emotion_tags(uid, [trade_id], mutate)
    except (NotTarget, UnknownSchemaVersion):
        return store.get_trade(uid, trade_id)
    return None if docs is None else docs[0]
