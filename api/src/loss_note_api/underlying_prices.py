"""日経 225 のオプションのポジションの原資産の価格を、取引に付いた足から求める（Issue #459・設計書 C139）。純関数。

約定の履歴から取り込んだオプションの振り返り待ちは、建てたとき・決済したときの原資産の価格を持たない（C108）。足が付いた
とき（``bars_write.put``）に、空の欄だけを足の値で埋める。本人の確認は挟まない（オーナー 2026-12-29）。

- 値: 時刻を含む足のうち最も短い時間足（5 分〜日足）で、始値から終値へ足の中の時刻の割合で線形にとり、10 円に丸める。
  含む足が無い欄は空のまま
- 満期（SQ）で決まった決済は時刻が SQ の日の終わりなので、代わりに SQ の日の日本時間 9 時の値。9 時は UTC の 0 時 =
  どの時間足でも足の始まりなので、始値になる
- 印は取引の文書の最上位（``record`` の外）の ``chartPrices`` = ``{entry | exit: {price, timeframe}}``。
  **入れた値と今の値が同じ間だけ** 有効（``active``）: 印を知らない版の保存とも食い違わない。本人が値を変えて保存
  した欄は ``{done: true}`` になり、二度と入れない（``after_record_change``）
- 向き（side）は書かない
"""

from loss_note_api import date_only
from loss_note_api.bars_attach import slicing
from loss_note_api.bars_attach.symbols import MINI_PREFIX, sq_date
from loss_note_api.bars_attach.timeframes import LADDER

KEY = "chartPrices"
FIELDS = ("entry", "exit")
# 値が日経 225 の足（chart_symbols・chart_dukascopy の表の記号。手元の道具は mini の限月 = MINI_PREFIX）
INDEX_SYMBOLS = ("xyz:JP225", "JPNIDXJPY")
STEP = 10
# 日本時間 9 時 〜 日の終わり（翌日 0 時の 1 ms 前）
_SQ_OPEN_BEFORE_END = 15 * 3_600_000 - 1


def is_index_symbol(symbol: object) -> bool:
    return isinstance(symbol, str) and (symbol in INDEX_SYMBOLS or symbol.startswith(MINI_PREFIX))


def is_target(record: dict) -> bool:
    """足（レッグ）を持つ振り返り待ち"""
    return record.get("pendingReview") is True and bool(record.get("legs")) and len(record.get("entries") or []) == 1


def _slot(record: dict, field: str) -> dict:
    return record["entries"][0] if field == "entry" else record["exit"]


def price_of(record: dict, field: str) -> float | None:
    return _slot(record, field).get("price")


def _with_price(record: dict, field: str, price: int | None) -> dict:
    slot = {k: v for k, v in _slot(record, field).items() if k != "price"}
    if price is not None:
        slot["price"] = price
    return {**record, "entries": [slot]} if field == "entry" else {**record, "exit": slot}


def time_of(record: dict, field: str) -> int | None:
    """値を読む時刻"""
    t = _slot(record, field).get("time")
    if not isinstance(t, int):
        return None
    if field == "exit":
        for leg in record["legs"]:
            if leg["exit"]["kind"] != "expired":
                continue
            day = sq_date(leg["contractMonth"])
            if day is not None and date_only.day_end_ms(day.isoformat()) == t:
                return t - _SQ_OPEN_BEFORE_END
    return t


def value_at(rows: list[dict], t: int, timeframe: str) -> int | None:
    bar = slicing.containing(rows, t, timeframe)
    if bar is None:
        return None
    done = (t - bar["time"]) / slicing.TIMEFRAME_MS[timeframe]
    price = int((bar["open"] + (bar["close"] - bar["open"]) * done) / STEP + 0.5) * STEP
    return price if price > 0 else None


def marks_of(doc: dict) -> dict:
    marks = doc.get(KEY)
    return marks if isinstance(marks, dict) else {}


def active(doc: dict) -> dict[str, dict]:
    """有効な印（入れた値のままの欄）。取引の応答に出す形"""
    record = doc["record"]
    return {f: {"price": m["price"], "timeframe": m["timeframe"]} for f in FIELDS
            if (m := marks_of(doc).get(f)) and "price" in m and price_of(record, f) == m["price"]}  # fmt: skip


def fill(doc: dict, values: list[dict], *, refine: bool = False) -> dict:
    """足の本文（``{timeframe, symbol, bars}``）から、空の欄を埋めた取引の文書（変わらなければ同じもの）。
    refine なら、入れた値のままの欄をより短い足の値に入れ直す"""
    if not is_target(doc["record"]):
        return doc
    rows = {v["timeframe"]: v["bars"] for v in values if is_index_symbol(v["symbol"])}
    record, marks, live = doc["record"], dict(marks_of(doc)), active(doc)
    for field in FIELDS:
        t = time_of(record, field)
        if t is None:
            continue
        frames = LADDER
        if field in marks:
            if not refine or field not in live:
                continue
            frames = LADDER[: LADDER.index(live[field]["timeframe"])]
        elif price_of(record, field) is not None:
            continue
        for tf in frames:
            price = value_at(rows[tf], t, tf) if tf in rows else None
            if price is not None:
                record = _with_price(record, field, price)
                marks[field] = {"price": price, "timeframe": tf}
                break
    return doc if record is doc["record"] and marks == marks_of(doc) else {**doc, "record": record, KEY: marks}


def after_record_change(doc: dict, old_record: dict) -> dict:
    """本人の保存の後: 値を変えた・消した欄は済みにする（二度と入れない）。本人が入れた値（印の無い欄）を消した・変えた
    ときも同じ"""
    live = active(doc)
    marks = {f: m if f in live else {"done": True} for f, m in marks_of(doc).items()}
    if is_target(doc["record"]) and is_target(old_record):
        for f in FIELDS:
            old = price_of(old_record, f)
            if f not in marks and old is not None and price_of(doc["record"], f) != old:
                marks[f] = {"done": True}
    return doc if marks == marks_of(doc) else {**doc, KEY: marks}


def unfill(doc: dict, fields: tuple[str, ...] = FIELDS) -> dict:
    """管理用の道具の切り戻し: 振り返り待ちなら、fields のうち入れた値のままの欄を空に戻す"""
    live = [f for f in active(doc) if f in fields]
    if not live or not is_target(doc["record"]):
        return doc
    record = doc["record"]
    for field in live:
        record = _with_price(record, field, None)
    marks = {f: m for f, m in marks_of(doc).items() if f not in live}
    rest = {k: v for k, v in doc.items() if k != KEY}
    return {**rest, "record": record, **({KEY: marks} if marks else {})}


def own_facts(doc: dict) -> dict:
    """足の値で入れた価格を除いた記録（足と記録を照らす検査に、足から来た値を使わない）"""
    record = doc.get("record") or {}
    if KEY in doc:
        for field in active(doc):
            record = _with_price(record, field, None)
    return record
