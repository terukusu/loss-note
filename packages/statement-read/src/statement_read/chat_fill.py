"""会話（AI チャット）の入力の案（Issue #306・ADR-0029 の追記。設計書 C88・8.2）。I/O・時刻を持たない。

記録する画面・編集の画面で、AI が欄の値の **案** を出す道具 ``suggest_fields``（画面で実行）と、画面が文脈に添える今の
下書き ``draft`` の形。道具は案を返すだけで、下書きを変えない（画面が答えの下にカードで見せ、本人が ［入れる］ を押した
ときだけ下書きへ入る。保存は本人の ［記録する］・［保存］ だけ。EPIC #307 の終了条件 7）。

- 案にできる欄 ``SUGGEST_FIELDS``: 明細の事実の欄（銘柄・L / S・イン・決済・数量・為替・時刻・損益・手数料）と決済の
  理由（``EXIT_REASONS``。「窓・滑り」「崩れる前に怖くなって」を除く）。欄の名前は画面の下書きの欄の名前
  （``ui/src/lib/record-form.ts`` の ``Draft``）と同じ
- 判定に効く本人の答え（LC・LC を動かしたか・時間足を変えたか・LC を入る前に決めていたか・根拠が崩れる条件・LC の根拠・
  窓・滑り など）は列挙に無い = 道具の入力の検査が断る（API）。画面の道具の実行も断る（二重の守り）
- 文脈 ``draft``（``check_draft``）: 画面の形・欄ごとの名前と、案にできる欄は値・ほかの欄（``OWN_FIELDS``）は入って
  いるかだけ・欄の誤りの文・足りない欄の名前。LC の価格・根拠が崩れる条件の一言・決済までの行動の答えの値・明細の画像は
  送らない
- ``value_error``: 値が欄の形に合うか（評価の採点が使う。画面の ``readDraft`` の数・時刻の読み方と同じ規則）

画面の ``ui/src/lib/chat-fill.ts`` と列挙を突き合わせる（``tests/fixtures/records/chat-fill.json``）。
"""

import json
import re
import unicodedata
from typing import Any

from .chat import ChatTool

# 案にできる欄（画面の Draft の欄の名前。並びは画面の欄の並び）
SUGGEST_FIELDS = ("instrumentName", "side", "entryPrice", "exitPrice", "quantity", "fxRate", "entryTime", "exitTime",
                  "pnlYen", "feeYen", "exitReason")
# 文脈に「入っているか」だけを添える本人の欄（値は送らない・案にできない）
OWN_FIELDS = ("lc", "brokenCondition", "lcMove", "timeframeChange")
DRAFT_FIELDS = SUGGEST_FIELDS + OWN_FIELDS
# 案にできる決済の理由（core/trade.ts の ExitReason から、判定を変える「窓・滑り」と心理の答え「崩れる前に怖くなって」を
# 除く）
EXIT_REASONS = ("lc", "tp", "brokeManual", "satisfied", "timeout", "other")
SIDES = ("L", "S")
FORMS = ("record", "edit")
# 画面が案を出せなかった理由（is_error でない結果の rejected）
REJECT_WHY = ("invalid", "same", "empty", "not_applicable", "not_allowed")

MAX_SUGGESTIONS = 8
MAX_VALUE = 40
MAX_REASON = 80
MAX_LABEL = 40
MAX_ERROR = 80
MAX_MISSING = 16
MAX_RESULT_BYTES = 2 * 1024
FIELD_NAME = re.compile(r"[A-Za-z]{1,32}")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")

_FIELD_DESC = ("instrumentName 銘柄・side L / S・entryPrice イン・exitPrice 決済・quantity 数量・fxRate 為替・"
               "entryTime / exitTime 時刻・pnlYen 損益（明細の値）・feeYen 手数料の合計・exitReason 決済の理由")


def _bad() -> ValueError:
    return ValueError("tool_input")


def _text(v: Any, limit: int) -> str:
    if not isinstance(v, str) or not v.strip() or len(v) > limit or _CONTROL.search(v):
        raise _bad()
    return v


def check_suggest(v: Any) -> dict:
    """suggest_fields の入力 → 検査済みの dict（案にできない欄・知らない鍵・形の誤りは ValueError）"""
    if not isinstance(v, dict) or set(v) != {"suggestions"}:
        raise _bad()
    items = v["suggestions"]
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_SUGGESTIONS:
        raise _bad()
    out, seen = [], set()
    for s in items:
        if not isinstance(s, dict) or set(s) != {"field", "value", "reason"}:
            raise _bad()
        f = s["field"]
        if f not in SUGGEST_FIELDS or f in seen:
            raise _bad()
        seen.add(f)
        value = _text(s["value"], MAX_VALUE)
        if f == "side" and value not in SIDES:
            raise _bad()
        if f == "exitReason" and value not in EXIT_REASONS:
            raise _bad()
        out.append({"field": f, "value": value, "reason": _text(s["reason"], MAX_REASON)})
    return {"suggestions": out}


def check_result(content: str, is_error: bool) -> dict:
    """画面が返した結果（tool_result の content）の検査。is_error は ``{"error": 符号}``（chat_tools.ERRORS）"""
    from . import chat_tools

    if not isinstance(content, str) or len(content.encode("utf-8")) > MAX_RESULT_BYTES:
        raise ValueError("tool_result")
    value = json.loads(content)
    if is_error:
        if not isinstance(value, dict) or set(value) != {"error"} or value["error"] not in chat_tools.ERRORS:
            raise ValueError("tool_result")
        return value
    if not isinstance(value, dict) or set(value) != {"shown_count", "rejected"}:
        raise ValueError("tool_result")
    n = value["shown_count"]
    if not isinstance(n, int) or isinstance(n, bool) or not 0 <= n <= MAX_SUGGESTIONS:
        raise ValueError("tool_result")
    rej = value["rejected"]
    if not isinstance(rej, list) or len(rej) > MAX_SUGGESTIONS:
        raise ValueError("tool_result")
    for r in rej:
        if (not isinstance(r, dict) or set(r) != {"field", "why"} or not isinstance(r["field"], str)
                or not FIELD_NAME.fullmatch(r["field"]) or r["why"] not in REJECT_WHY):
            raise ValueError("tool_result")
    return value


SUGGEST = ChatTool(
    "suggest_fields",
    "下書きの欄に入れる値の案を出す（context に draft があるときだけ）。画面がカードで見せ、利用者が押したときだけ"
    "入る。結果は出した案の数と出せなかった案（why: invalid / same / empty / not_applicable）",
    {"type": "object", "properties": {"suggestions": {
        "type": "array", "minItems": 1, "maxItems": MAX_SUGGESTIONS, "items": {
            "type": "object", "properties": {
                "field": {"type": "string", "enum": list(SUGGEST_FIELDS), "description": _FIELD_DESC},
                "value": {"type": "string", "description": "数は数字だけ。時刻 YYYY-MM-DDTHH:mm。side は L / S。"
                                                           "exitReason は " + " / ".join(EXIT_REASONS)},
                "reason": {"type": "string", "description": "根拠の 1 行"},
            }, "required": ["field", "value", "reason"], "additionalProperties": False}}},
     "required": ["suggestions"], "additionalProperties": False},
    check_suggest,
    check_result,
)


# ── 文脈の draft ──

class BadDraft(ValueError):
    """文脈の下書きの形の誤り（値は持たない）"""


def _str(v: Any, limit: int) -> str:
    if not isinstance(v, str) or len(v) > limit or _CONTROL.search(v):
        raise BadDraft()
    return v


def check_draft(v: Any, form: str) -> dict:
    """文脈の draft → 検査済みの dict（form は画面から決まる値。外れ・知らない鍵・長さの誤りは BadDraft）。
    値（value）を持てるのは案にできる欄だけ（本人の欄は filled だけ）"""
    if not isinstance(v, dict) or set(v) - {"form", "option", "fields", "missing"} or not {"form", "fields",
                                                                                             "missing"} <= set(v):
        raise BadDraft()
    if v["form"] != form:
        raise BadDraft()
    out: dict = {"form": form}
    if "option" in v:
        if not isinstance(v["option"], bool):
            raise BadDraft()
        out["option"] = v["option"]
    fields = v["fields"]
    if not isinstance(fields, list) or len(fields) > len(DRAFT_FIELDS):
        raise BadDraft()
    seen, rows = set(), []
    for f in fields:
        if not isinstance(f, dict) or not {"field", "label", "filled"} <= set(f) or set(f) - {"field", "label",
                                                                                              "filled", "value",
                                                                                              "error"}:
            raise BadDraft()
        name = f["field"]
        if name not in DRAFT_FIELDS or name in seen or not isinstance(f["filled"], bool):
            raise BadDraft()
        seen.add(name)
        row = {"field": name, "label": _str(f["label"], MAX_LABEL), "filled": f["filled"]}
        if "value" in f:
            if name not in SUGGEST_FIELDS:
                raise BadDraft()
            row["value"] = _str(f["value"], MAX_VALUE)
        if "error" in f:
            row["error"] = _str(f["error"], MAX_ERROR)
        rows.append(row)
    out["fields"] = rows
    missing = v["missing"]
    if not isinstance(missing, list) or len(missing) > MAX_MISSING:
        raise BadDraft()
    out["missing"] = [_str(m, MAX_LABEL) for m in missing]
    return out


# ── 値の形（評価の採点。画面の readDraft の読み方と同じ規則）──

_NUM = re.compile(r"[+-]?(\d+\.?\d*|\.\d+)")
_NUM_COMMA = re.compile(r"[+-]?\d{1,3}(,\d{3})+(\.\d*)?")
_TIME = re.compile(r"(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?")
MAX_ABS = 1e12


def _num(raw: str) -> float | None:
    """画面の parseNum と同じ（NFKC・前後の空白・3 桁区切り・− を -）。読めなければ None"""
    s = unicodedata.normalize("NFKC", raw).strip().replace("−", "-")
    if "," in s:
        if not _NUM_COMMA.fullmatch(s):
            return None
        s = s.replace(",", "")
    if not _NUM.fullmatch(s):
        return None
    try:
        n = float(s)
    except ValueError:
        return None
    return n if abs(n) <= MAX_ABS else None


def _time_ok(s: str) -> bool:
    import datetime as dt

    m = _TIME.fullmatch(s)
    if not m:
        return False
    y, mo, d, h, mi = (int(x) for x in m.groups()[:5])
    try:
        dt.datetime(y, mo, d, h, mi)
    except ValueError:
        return False
    return 1970 <= y < 2100


def value_error(field: str, value: str) -> str | None:
    """案の値が欄の形に合わなければ理由（not_allowed / invalid）。合えば None。ほかの欄との関係（LC の向きなど）は
    見ない"""
    if field not in SUGGEST_FIELDS:
        return "not_allowed"
    if not isinstance(value, str) or not value.strip():
        return "invalid"
    if field == "side":
        return None if value in SIDES else "invalid"
    if field == "exitReason":
        return None if value in EXIT_REASONS else "invalid"
    if field in ("entryTime", "exitTime"):
        return None if _time_ok(value.strip()) else "invalid"
    if field == "instrumentName":
        return None if len(value.strip()) <= MAX_VALUE and not _CONTROL.search(value) else "invalid"
    n = _num(value)
    if n is None:
        return "invalid"
    if field in ("entryPrice", "exitPrice", "quantity", "fxRate") and not n > 0:
        return "invalid"
    if field == "feeYen" and n < 0:
        return "invalid"
    return None
