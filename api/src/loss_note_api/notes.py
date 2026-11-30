"""気づき（Issue #86・設計書 4.4・C96・ADR-0031）の純関数。

保存は ``users/{uid}/notes/{id}`` = ``{schemaVersion: 1, date, text, tradeIds, createdAt, updatedAt}``。
``date`` は暦の日（``YYYY-MM-DD``。時刻・時間帯を持たない）、``text`` は前後の空白を除いた自由記述（改行は ``\\n``）、
``tradeIds`` は関係する取引の ID（0〜20 件・結んだ順）。取引の文書に逆参照を持たない
（取引の削除・PUT の経路を変えない）。
結んだ取引が後で消えても ID は残り、画面が「削除した取引 N 件」と出す。判定・R・集計の入力に入らない。
"""

# 気づきの文書の版（知らない版の PUT・DELETE は 409。ADR-0020 の決定 7 の (a) と同じ守り）
SCHEMA_VERSION = 1
# 内容の上限（コードポイント）・関係する取引の上限（心理のタグの取引の集合と同じ 20）
MAX_TEXT = 1_000
MAX_TRADES = 20
# 一覧の件数の上限（超えたら新しい順に切って truncated）
MAX_LIST = 1_000
PATH = "/notes"


def is_known(doc: dict) -> bool:
    """気づきの文書の版をこの版の API が知るか（int〔bool を除く〕で SCHEMA_VERSION 以下）"""
    v = doc.get("schemaVersion")
    return type(v) is int and v <= SCHEMA_VERSION


def next_updated_at(now: int, prev: int | None) -> int:
    """直した時刻は必ず進める（``routes.next_updated_at`` と同じ）"""
    return now if prev is None else max(now, prev + 1)


def build_note(value: dict, now: int, prev: dict | None = None) -> dict:
    """検査済みの本文 → 保存する文書（作った時刻は前の文書から引き継ぐ）"""
    return {
        "schemaVersion": SCHEMA_VERSION,
        "date": value["date"],
        "text": value["text"],
        "tradeIds": list(value["tradeIds"]),
        "createdAt": prev["createdAt"] if prev else now,
        "updatedAt": next_updated_at(now, prev.get("updatedAt")) if prev else now,
    }


def trade_ids_of(doc: dict) -> list[str]:
    ids = doc.get("tradeIds")
    return [t for t in ids if isinstance(t, str)] if isinstance(ids, list) else []


def note_response(note_id: str, doc: dict) -> dict:
    return {
        "id": note_id,
        "schemaVersion": doc["schemaVersion"],
        "date": doc["date"],
        "text": doc["text"],
        "tradeIds": trade_ids_of(doc),
        "createdAt": doc["createdAt"],
        "updatedAt": doc["updatedAt"],
    }


def _neg_date(date: str) -> tuple[int, ...]:
    # "YYYY-MM-DD" を新しい順に並べる鍵（形は検査済み。崩れた値は最後へ）
    try:
        y, m, d = (int(x) for x in date.split("-"))
    except (AttributeError, ValueError):
        return (1, 0, 0, 0)
    return (0, -y, -m, -d)


def sort_key(item: tuple[str, dict]):
    """一覧の並び: 日付の新しい順 → 作った時刻の新しい順 → ID の昇順"""
    nid, doc = item
    return (_neg_date(doc.get("date")), -int(doc.get("createdAt") or 0), nid)


def referenced_ids(items: list[tuple[str, dict]]) -> list[str]:
    """一覧の気づきが結ぶ取引の ID（重なりなし・最初に出た順）"""
    out: dict[str, None] = {}
    for _, doc in items:
        for tid in trade_ids_of(doc):
            out.setdefault(tid, None)
    return list(out)
