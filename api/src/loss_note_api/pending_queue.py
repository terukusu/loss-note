"""振り返り待ちの列（Issue #370・設計書 C106・ADR-0032 の #370 の追記）の純関数。

``GET /api/trades?pending=true``: 本人の振り返り待ち（``record.pendingReview == true``）の取引を、1 件ずつ答えを入れる
流れの順に並べた列。返すのは ID・決済の時刻・最も早いエントリーの時刻・エントリーの数だけ（取引の中身・金額は
返さない）。ホームの「振り返り待ち N 件」と、1 件の画面の［次へ］の行き先に使う。

- 並び: 決済の時刻の古い順 → 最も早いエントリーの時刻の早い順（時刻が無いエントリーだけの取引は同じ決済の時刻の
  中で最後）→ ID の昇順
- 値は ``true`` だけ。重ね・ほかの値は誤り。ページ分け（``limit``・``order``・``cursor``）・範囲（``exitFrom``・
  ``exitTo``）の引数と同時は誤り
- 保存先から読むのは ``PENDING_FIELDS`` の欄だけ（決済の時刻・エントリー）
- 件数の上限 ``MAX_PENDING_ITEMS``（500 件）。保存先から上限 + 1 件まで読み、超えたら先頭の上限の件数と
  ``truncated: true``。保存先の読みは順を持たないので、超えたときの先頭は真の最古とは限らない（500 件を超える
  振り返り待ちは想定の外）
"""

from collections.abc import Mapping

from loss_note_api.trade_pages import PageParamError

MAX_PENDING_ITEMS = 500
# 保存先から読む欄（Firestore の select。列の行に要る決済の時刻とエントリーだけを読み、取引の文書の残り
# （チャートの要約・総評など）を転送しない。読みの件数の課金は同じ。#370 のコードレビュー 6）
PENDING_FIELDS = ("record.exit.time", "record.entries")
PARAM = "pending"
_OTHER_ARGS = ("limit", "order", "cursor", "exitFrom", "exitTo")
# エントリーの時刻が無い取引を同じ決済の時刻の中で最後にする鍵の値
_NO_TIME = float("inf")


def parse_pending_param(args) -> bool:
    """クエリ（``getlist`` を持つもの）→ 列を求めているか。誤りは PageParamError（欄 pending）"""
    values = args.getlist(PARAM)
    if not values:
        return False
    if len(values) > 1:
        raise PageParamError(PARAM, "duplicate")
    if values[0] != "true":
        raise PageParamError(PARAM, "invalid")
    if any(args.getlist(name) for name in _OTHER_ARGS):
        raise PageParamError(PARAM, "conflict")
    return True


def entry_time(doc: Mapping) -> int | None:
    """最も早いエントリーの時刻（無ければ None）"""
    times = [e["time"] for e in doc["record"].get("entries", []) if isinstance(e.get("time"), int)]
    return min(times) if times else None


def sort_key(item: tuple[str, Mapping]):
    tid, doc = item
    t = entry_time(doc)
    return (doc["record"]["exit"]["time"], _NO_TIME if t is None else t, tid)


def queue_item(tid: str, doc: Mapping) -> dict:
    return {
        "id": tid,
        "exitTime": doc["record"]["exit"]["time"],
        "entryTime": entry_time(doc),
        "entries": len(doc["record"].get("entries", [])),
    }


def queue_response(items: list[tuple[str, Mapping]]) -> dict:
    """保存先から読んだ振り返り待ち（最大 上限 + 1 件）→ 応答"""
    ordered = sorted(items, key=sort_key)
    return {
        "items": [queue_item(tid, doc) for tid, doc in ordered[:MAX_PENDING_ITEMS]],
        "truncated": len(ordered) > MAX_PENDING_ITEMS,
    }


def is_pending(doc: Mapping | None) -> bool:
    return doc is not None and doc["record"].get("pendingReview") is True
