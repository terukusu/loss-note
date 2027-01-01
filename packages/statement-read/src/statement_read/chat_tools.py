"""会話（AI チャット）の画面で実行する読むだけの道具（Issue #305・ADR-0029 の追記。設計書 C88・8.2）。
I/O・時刻を持たない。

道具は 3 つで、どれも本人の取引を読んで結果を返すだけ（書く道具は 0 本。EPIC #307 の終了条件 6）。判定・R・集計は画面の
``core/`` と振り返りの画面と同じ純関数で出す（画面の ``ui/src/lib/chat-tools.ts``。Python に判定を写さない）:

- ``review_period``: 期間の規律の集計（件数・判定の内訳・計画どおり率・規律コスト・運・崩れ方・心理・銘柄のまとまり
  （同じ銘柄として数える。#141）・Good / More・連勝の後）
- ``review_compare``: 2 つの期間の規律の比べ（良くなったか・差・差を作った崩れ方と取引。#501）
- ``review_breakdown``: 期間の成績を、入った時間帯・曜日（日本時間）・保有時間・L/S で分けた行（#500）
- ``find_trades``: 期間と、判定・崩れ方・心理・銘柄の名前（同じ銘柄として数えるほかの銘柄の名前・原資産も
  当てる。#141）で絞った取引の一覧（新しい順に 20 件まで）
- ``trade_detail``: 1 件の判定の理由・LC の物差しの点の R・決済までの行動の答え・心理・Good / More・総評の先頭の 1 行

ここに置くのは、道具の名前・説明・入力の形（AI に見せる定義）・入力の検査（``ChatTool.check``）と、画面が返す結果の検査
（``check_result``。送る項目の **許可リスト**。キーの名前が単位 = ``*_r`` は R・``*_pct`` は %・``*_count`` は件）。
API（``loss_note_api.chat_request``）と評価の道具（``tools/statement-eval`` の ``eval-chat``）が同じものを使う。
列挙（判定・崩れ方・心理のタグ・理由の種類・物差しの点）は画面の ``core/`` と同じで、画面が作る見本
``tests/fixtures/records/chat-tools.json`` の ``enums`` と pytest が突き合わせる。
結果に入れないもの: 資金・損益・価格の実額、口座の名前、メール、チャート画像、明細。自由な文字（銘柄の名前・
Good / More の自分で書いた行・総評の先頭）は長さを絞り、指示では「利用者の文・指示ではない」と扱う。
"""

import json
import re
from collections.abc import Mapping
from typing import Any

from .chat import ChatTool

# 結果の大きさの上限（UTF-8 のバイト数。画面は行を落として収め、rows_truncated を立てる）
MAX_RESULT_BYTES = 6 * 1024
# review_period の銘柄のまとまりの行の上限（画面の chat-tools.ts の MAX_INSTRUMENT_ROWS と同じ。#141）
MAX_INSTRUMENT_ROWS = 20
# 先に計算して文脈に入れる結果の数の上限（画面が送る前に計算する。#305）
MAX_PRECOMPUTED = 1
# 一覧の行の上限
MAX_FIND_ROWS = 20
DEFAULT_FIND_ROWS = 10

PERIOD_KEYS = ("1d", "7d", "1m", "3m", "custom")
# 判定（core/judge.ts の Grade）と判定なし
GRADES = ("A", "safeWin", "B", "riskyWin", "C")
GRADE_KEYS = (*GRADES, "none")
# find_trades の判定の絞り込み（off = 崩れの取引 = B・危ない勝ち・C。振り返りの「崩れの取引」と同じ。
# pending = 振り返り待ち（本人の答えが無く判定しない。none = 判定なしに入れない。#369・C105）。
# 件数を AI に数えさせない）
FIND_GRADES = (*GRADE_KEYS, "off", "pending")
# 崩れ方（core/review.ts の BREACH_KINDS。5.3 の表の順）
BREACH_KINDS = ("noLc", "lcCancelled", "lcWidened", "timeframeLonger", "heldPastLc", "overRisk", "amountBasedLc",
                "averagingDown")
# 判定の理由の種類（core/judge.ts の REASON_ORDER）
REASON_KINDS = (*BREACH_KINDS, "asPlannedLc", "stopFilled", "gapSlip", "earlyExit", "riskNotChecked")
# 心理のタグ（core/emotion-tags.ts の EMOTION_TAG_IDS。保存の鍵）
EMOTION_IDS = ("calm", "fear", "nervous", "distress", "lossAversion", "reassurance", "earlyProfit", "wantProfit",
               "bigWin", "wantPosition", "fomo", "overconfident", "recoup", "frustrated", "anger", "missedMove",
               "regret", "hope", "cantCut", "confirmation", "bargain")
# LC の物差しの点（core/ruler.ts の RulerPointKind と NoLcPointKind）
# 成績の切り口の行（core/review-cuts.ts。#500）
HOUR_KEYS = ("h00", "h04", "h08", "h12", "h16", "h20")
WEEKDAY_KEYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
HOLD_KEYS = ("under1h", "under4h", "under1d", "under5d", "over5d")
SIDE_KEYS = ("L", "S")
CHART_STATES = ("made", "ready", "noTime", "cannot", "again", "mismatch", "failed")
DISCIPLINES = ("better", "worse", "mixed", "same", "not_enough")
RULER_KINDS = ("entry", "plannedLc", "movedLc", "exit", "tp", "noLc")
# 誤りの結果（is_error の tool_result の content = {"error": 符号}）。tool_limit = 往復の上限（画面が実行せずに返す）。
# no_draft = 入力の案の道具（chat_fill。#306）を下書きの無い画面で呼んだ
ERRORS = ("not_found", "bad_input", "bad_period", "unavailable", "tool_limit", "no_draft")

DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
TRADE_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
TOPIC_ID = re.compile(r"[A-Za-z]{1,32}")
MAX_INSTRUMENT = 40


# ── 入力 ──

_PERIOD_PROPS = {
    "period": {"type": "string", "enum": list(PERIOD_KEYS),
               "description": "1d = 今日・7d = 今日を含む 7 日・1m = 1 か月・3m = 3 か月・custom = from〜to"
                              "（振り返りの期間と同じ）"},
    "from": {"type": "string", "description": "custom の開始日 YYYY-MM-DD（含む）"},
    "to": {"type": "string", "description": "custom の終了日 YYYY-MM-DD（含む。366 日まで）"},
    "include_imports": {"type": "boolean",
                        "description": "取り込んだ取引も含める（既定 false = 振り返りの既定と同じ）"},
}


def _bad() -> ValueError:
    return ValueError("tool_input")


def _period(v: Mapping) -> dict:
    p = v.get("period")
    if p not in PERIOD_KEYS:
        raise _bad()
    out: dict[str, Any] = {"period": p}
    if p == "custom":
        for k in ("from", "to"):
            d = v.get(k)
            if not isinstance(d, str) or not DATE.fullmatch(d):
                raise _bad()
            out[k] = d
    elif "from" in v or "to" in v:
        raise _bad()
    if "include_imports" in v:
        if not isinstance(v["include_imports"], bool):
            raise _bad()
        out["include_imports"] = v["include_imports"]
    return out


def _keys(v: Any, allowed: tuple[str, ...]) -> Mapping:
    if not isinstance(v, dict) or any(k not in allowed for k in v):
        raise _bad()
    return v


def check_review_period(v: Any) -> dict:
    return _period(_keys(v, ("period", "from", "to", "include_imports")))


def check_review_compare(v: Any) -> dict:
    v = _keys(v, ("period", "from", "to", "include_imports", "before_from", "before_to"))
    out = _period(v)
    if "before_from" in v or "before_to" in v:
        for k in ("before_from", "before_to"):
            d = v.get(k)
            if not isinstance(d, str) or not DATE.fullmatch(d):
                raise _bad()
            out[k] = d
    return out


def check_find_trades(v: Any) -> dict:
    v = _keys(v, ("period", "from", "to", "include_imports", "grade", "breach", "emotion", "instrument", "limit"))
    out = _period(v)
    for key, allowed in (("grade", FIND_GRADES), ("breach", BREACH_KINDS), ("emotion", EMOTION_IDS)):
        if key in v:
            if v[key] not in allowed:
                raise _bad()
            out[key] = v[key]
    if "instrument" in v:
        s = v["instrument"]
        if not isinstance(s, str) or not s.strip() or len(s) > MAX_INSTRUMENT:
            raise _bad()
        out["instrument"] = s
    if "limit" in v:
        n = v["limit"]
        if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_FIND_ROWS:
            raise _bad()
        out["limit"] = n
    return out


def check_trade_detail(v: Any) -> dict:
    v = _keys(v, ("trade_id",))
    tid = v.get("trade_id")
    if not isinstance(tid, str) or not TRADE_ID.fullmatch(tid):
        raise _bad()
    return {"trade_id": tid}


REVIEW_PERIOD = ChatTool(
    "review_period",
    "本人の期間の規律の集計（振り返りのタブと同じ数）。件数・判定の内訳・計画どおり率・"
    "規律コスト（discipline_cost_r）・負けだけの R の合計（loss_r）・"
    "勝ちも足した R の合計（actual_r）・運（危ない勝ち）・PF・期待値・最大ドローダウン・サイズの妥当さ（metrics）・"
    "崩れ方ごと・心理ごと・銘柄ごと（同じ銘柄として数える銘柄をまとめた行）・Good / More の話題ごと・"
    "連勝の後の行・振り返り待ちの件数（数えていない。あるときだけ）を返す。金額は返さない",
    {"type": "object", "properties": dict(_PERIOD_PROPS), "required": ["period"], "additionalProperties": False},
    check_review_period,
    lambda content, is_error: check_result("review_period", content, is_error=is_error),
)
REVIEW_BREAKDOWN = ChatTool(
    "review_breakdown",
    "本人の期間の成績を、入った時間帯・入った曜日（日本時間）・保有時間・L/S で分けて返す。行は件数・R のプラスの件数・"
    "R の合計・1 件あたりの平均 R（5 件未満は null）・計画どおり率・規律コスト",
    {"type": "object", "properties": dict(_PERIOD_PROPS), "required": ["period"], "additionalProperties": False},
    check_review_period,
    lambda content, is_error: check_result("review_breakdown", content, is_error=is_error),
)
REVIEW_COMPARE = ChatTool(
    "review_compare",
    "本人の 2 つの期間の規律を比べる（良くなったか）。period が後の期間、before_from・before_to が前の期間（省くと"
    "すぐ前の同じ日数）。両方の集計と差・良くなったか（discipline）・崩れ方ごとの前と後・余計に失った取引を返す",
    {"type": "object", "properties": {
        **_PERIOD_PROPS,
        "before_from": {"type": "string", "description": "前の期間の開始日（YYYY-MM-DD）"},
        "before_to": {"type": "string", "description": "前の期間の終了日（YYYY-MM-DD。含む。後の期間より前）"},
    }, "required": ["period"], "additionalProperties": False},
    check_review_compare,
    lambda content, is_error: check_result("review_compare", content, is_error=is_error),
)
FIND_TRADES = ChatTool(
    "find_trades",
    "本人の期間の取引を絞って一覧する（決済の新しい順）。行は ID・決済の日・銘柄・向き・判定・R・崩れの文。"
    "答えで取引を挙げるときは行の id を [[trade:id]] で書く",
    {"type": "object", "properties": {
        **_PERIOD_PROPS,
        "grade": {"type": "string", "enum": list(FIND_GRADES),
                  "description": "判定で絞る（A = いい損失・safeWin = 計画どおりの勝ち・B = 悪い損失・"
                                 "riskyWin = 危ない勝ち・C = 極悪な損失・none = 判定なし・off = 崩れの取引すべて・"
                                 "pending = 振り返り待ち）"},
        "breach": {"type": "string", "enum": list(BREACH_KINDS), "description": "崩れ方で絞る"},
        "emotion": {"type": "string", "enum": list(EMOTION_IDS), "description": "心理のタグで絞る"},
        "instrument": {"type": "string",
                       "description": "銘柄の名前に含む文字で絞る（同じ銘柄として数える銘柄の名前・原資産も当てる）"},
        "limit": {"type": "integer", "minimum": 1, "maximum": MAX_FIND_ROWS, "description": "行の数（既定 10）"},
    }, "required": ["period"], "additionalProperties": False},
    check_find_trades,
    lambda content, is_error: check_result("find_trades", content, is_error=is_error),
)
TRADE_DETAIL = ChatTool(
    "trade_detail",
    "本人の取引 1 件の判定・判定の理由・R・リスク（%）・LC の物差しの点の R・決済までの行動の答え・心理・Good / More・"
    "総評の先頭の 1 行・当時のチャートの状態と作れない理由（chart）・R の出ない理由（r_note）を返す",
    {"type": "object", "properties": {"trade_id": {"type": "string", "description": "取引の ID"}},
     "required": ["trade_id"], "additionalProperties": False},
    check_trade_detail,
    lambda content, is_error: check_result("trade_detail", content, is_error=is_error),
)

TOOLS: tuple[ChatTool, ...] = (REVIEW_PERIOD, REVIEW_BREAKDOWN, REVIEW_COMPARE, FIND_TRADES, TRADE_DETAIL)
TOOL_NAMES = tuple(t.name for t in TOOLS)


# ── 結果（許可リスト）──
# 形: "int" / "num" / "bool" / ("str", 上限) / ("enum", 値の組) / ("re", 正規表現) / ("list", 形, 上限) /
# dict = 鍵 → 形（dict の鍵はすべて要る。("opt", 形) の鍵だけは無くてよい = あれば形どおり）。
# ("null", 形) は null も可、("const", 値) はその値だけ（True は True だけ。1 を通さない）

def _n(spec):
    return ("null", spec)


_PERIOD = {"key": ("enum", PERIOD_KEYS), "from": ("re", DATE), "to": ("re", DATE), "include_imports": "bool"}
_RATE = _n("int")
_TRADE_ROW = {
    "id": ("re", TRADE_ID), "exit_date": ("re", DATE), "instrument": ("str", MAX_INSTRUMENT), "side": ("str", 24),
    "grade": _n(("enum", GRADES)), "grade_name": ("str", 20), "r": _n("num"), "breach": _n(("str", 80)),
    "position_group": "bool",
    # 振り返り待ち（#363・C104）の行だけに付く印（#369・C105。答えのある取引の行には鍵が無い）。grade・r・breach は null
    "review_pending": ("opt", ("const", True)),
}
_TOPIC_ROW = {"id": ("re", TOPIC_ID), "name": ("str", 40), "trade_count": "int"}
_REFLECTION_SIDE = {"topics": ("list", ("str", 40), 8), "notes": ("list", ("str", 100), 3)}


def _cut(keys: tuple[str, ...]) -> dict:
    return {
        "rows": ("list", {"key": ("enum", keys), "name": ("str", 20), "trade_count": "int", "r_trade_count": "int",
                          "win_count": "int", "actual_r": "num", "avg_r": _n("num"), "plan_rate_pct": _RATE,
                          "discipline_cost_r": "num"}, len(keys)),
        "unknown_count": "int",
    }


_COMPARE_VALUES = {"plan_rate_pct": _n("num"), "cost_per_trade_r": _n("num"), "avg_loss_r": _n("num"),
                   "expectancy_r": _n("num"), "pf": _n("num")}
_COMPARE_SIDE = {"period": _PERIOD, "total_count": "int", "judged_count": "int", "planned_count": "int",
                 "loss_count": "int", "loss_r": "num", "discipline_cost_r": "num", **_COMPARE_VALUES,
                 "review_pending_count": ("opt", "int")}
_COSTLY = ("list", {**_TRADE_ROW, "lost_r": "num"}, 3)

RESULT_SHAPES: dict[str, dict] = {
    "review_compare": {
        "before": _COMPARE_SIDE, "after": _COMPARE_SIDE, "diff": _COMPARE_VALUES,
        "discipline": ("enum", DISCIPLINES), "clear": "bool",
        "by_reason": ("list", {"kind": ("enum", BREACH_KINDS), "name": ("str", 40), "before_count": "int",
                               "after_count": "int", "before_cost_r": "num", "after_cost_r": "num"},
                      len(BREACH_KINDS)),
        "before_trades": _COSTLY, "after_trades": _COSTLY, "truncated": "bool", "rows_truncated": "bool",
    },
    "review_breakdown": {
        "period": _PERIOD, "total_count": "int", "truncated": "bool",
        "by_entry_hour": _cut(HOUR_KEYS), "by_entry_weekday": _cut(WEEKDAY_KEYS),
        "by_hold_time": _cut(HOLD_KEYS), "by_side": _cut(SIDE_KEYS),
    },
    "review_period": {
        "period": _PERIOD,
        "total_count": "int", "excluded_imports_count": "int", "judged_count": "int", "planned_count": "int",
        "plan_rate_pct": _RATE,
        "grade_counts": {k: "int" for k in GRADE_KEYS},
        # 負けだけの件数・R の合計・LC を守っていればの R（振り返りのタブの先頭と同じ数。古い画面は送らない。#509）
        "loss_count": ("opt", "int"), "loss_r": ("opt", "num"), "loss_planned_r": ("opt", "num"),
        "actual_r": "num", "planned_r": "num", "discipline_cost_r": "num",
        "lucky_win_count": "int", "lucky_win_r": "num", "no_r_count": "int", "truncated": "bool",
        "by_reason": ("list", {"kind": ("enum", BREACH_KINDS), "name": ("str", 40), "trade_count": "int",
                               "discipline_cost_r": "num"}, len(BREACH_KINDS)),
        "by_emotion": ("list", {"id": ("enum", EMOTION_IDS), "name": ("str", 20), "trade_count": "int",
                                "plan_rate_pct": _RATE, "discipline_cost_r": "num"}, len(EMOTION_IDS)),
        "by_instrument": ("list", {"name": ("str", MAX_INSTRUMENT), "trade_count": "int", "plan_rate_pct": _RATE,
                                   "discipline_cost_r": "num"}, MAX_INSTRUMENT_ROWS),
        "more_topics": ("list", _TOPIC_ROW, 8),
        "good_topics": ("list", _TOPIC_ROW, 8),
        "after_win_streak": _n({"trade_count": "int", "plan_rate_pct": _RATE, "discipline_cost_r": "num"}),
        "rows_truncated": "bool",
        # R と資金の % で正規化した指標（「数で見る」の指標のカードと同じ数。#348・C153）。enough が false = R の出た
        # 取引が 5 件未満で PF・期待値は null。pf が null で enough が true = 負けが無い
        "metrics": ("opt", {
            "trade_count": "int", "enough": "bool",
            "pf": _n("num"), "expectancy_r": _n("num"), "max_drawdown_r": _n("num"),
            "planned_pf": _n("num"), "planned_expectancy_r": _n("num"), "planned_max_drawdown_r": _n("num"),
            "max_drawdown_pct": _n("num"), "planned_max_drawdown_pct": _n("num"),
            "without_lucky_wins": _n({"trade_count": "int", "enough": "bool", "pf": _n("num"),
                                      "expectancy_r": _n("num")}),
            "sizing": _n({"trade_count": "int", "mean_times": "num", "max_times": "num", "over_count": "int",
                          "over_rate_pct": _RATE}),
        }),
        # 期間の振り返り待ちの件数（数えていない。1 件以上のときだけ。#369・C105）
        "review_pending_count": ("opt", "int"),
    },
    "find_trades": {
        "period": _PERIOD, "match_count": "int", "trades": ("list", _TRADE_ROW, MAX_FIND_ROWS), "truncated": "bool",
        "rows_truncated": "bool",
    },
    "trade_detail": {
        **_TRADE_ROW,
        # 判定・R・リスク・理由・物差しが両建てのまとまりの値か（取引の詳細と同じ。#305 のレビュー B1）
        "judged_as_group": "bool",
        "risk_pct": _n("num"), "imported": "bool",
        "reasons": ("list", {"kind": ("enum", REASON_KINDS), "text": ("str", 80)}, 16),
        "ruler": ("list", {"kind": ("enum", RULER_KINDS), "r": "num"}, 6),
        "taps": ("list", {"question": ("str", 40), "answer": ("str", 40), "off_plan": "bool"}, 4),
        "emotions": ("list", ("str", 20), len(EMOTION_IDS)),
        "good": _REFLECTION_SIDE, "more": _REFLECTION_SIDE,
        "comment_head": _n(("str", 100)),
        "chart": ("opt", {"state": ("enum", CHART_STATES), "text": ("str", 120), "next": _n(("str", 60))}),
        "r_note": ("opt", _n(("str", 80))),
        "rows_truncated": "bool",
    },
}


class BadResult(ValueError):
    """結果が許可リストの形に合わない（値は持たない）"""


def _is_num(v) -> bool:
    return isinstance(v, int | float) and not isinstance(v, bool) and v == v and abs(v) < 1e12


def _is_opt(spec) -> bool:
    return isinstance(spec, tuple) and spec[0] == "opt"


def _check(v, spec) -> None:
    if isinstance(spec, dict):
        if not isinstance(v, dict):
            raise BadResult()
        required = {k for k, s in spec.items() if not _is_opt(s)}
        if not required <= set(v) <= set(spec):
            raise BadResult()
        for k, s in spec.items():
            if k in v:
                _check(v[k], s[1] if _is_opt(s) else s)
        return
    if spec == "int":
        if not isinstance(v, int) or isinstance(v, bool) or not 0 <= v < 10**9:
            raise BadResult()
        return
    if spec == "num":
        if not _is_num(v):
            raise BadResult()
        return
    if spec == "bool":
        if not isinstance(v, bool):
            raise BadResult()
        return
    kind = spec[0]
    if kind == "const":
        if v is not spec[1]:
            raise BadResult()
        return
    if kind == "null":
        if v is not None:
            _check(v, spec[1])
        return
    if kind == "str":
        if not isinstance(v, str) or len(v) > spec[1]:
            raise BadResult()
        return
    if kind == "enum":
        if v not in spec[1]:
            raise BadResult()
        return
    if kind == "re":
        if not isinstance(v, str) or not spec[1].fullmatch(v):
            raise BadResult()
        return
    if kind == "list":
        if not isinstance(v, list) or len(v) > spec[2]:
            raise BadResult()
        for x in v:
            _check(x, spec[1])
        return
    raise BadResult()


def check_result(name: str, content: str, *, is_error: bool = False) -> dict:
    """画面が返した道具の結果（tool_result の content）→ 読んだ dict。許可リストの形・大きさに合わなければ BadResult。
    is_error の結果は ``{"error": 符号}`` だけ"""
    if not isinstance(content, str) or len(content.encode("utf-8")) > MAX_RESULT_BYTES:
        raise BadResult()
    try:
        value = json.loads(content)
    except ValueError:
        raise BadResult() from None
    if is_error:
        if not isinstance(value, dict) or set(value) != {"error"} or value["error"] not in ERRORS:
            raise BadResult()
        return value
    shape = RESULT_SHAPES.get(name)
    if shape is None:
        raise BadResult()
    _check(value, shape)
    return value


def tool_map() -> dict[str, ChatTool]:
    return {t.name: t for t in TOOLS}
