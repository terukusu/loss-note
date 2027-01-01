"""会話の評価の合成の道具（Issue #305 の AC-12）。I/O は見本を読むだけ。

画面が合成の取引（c1〜c7。値はすべて架空）から画面の道具で作った見本 ``tests/fixtures/records/chat-tools.json`` を、
AI の道具の呼び出しの結果として返す（画面の ``core/`` を Python に写さない。見本の結果を絞るだけ）:

- ``trade_detail``: 見本の取引なら、その結果。無ければ ``not_found``
- ``find_trades``: 見本の 7 日の一覧を、判定・崩れ方（見本の 1 件ごとの理由の種類）・心理（見本の 1 件ごとの心理の
  名前）・銘柄の名前・件数で絞る（期間は見本の 7 日だけ = どの期間でも同じ取引）
- ``review_period``・``review_breakdown``・``review_compare``: 見本の 7 日の集計（どの期間でも同じ）
- 入力が道具の検査を通らなければ ``bad_input``・往復の上限は呼ぶ側が ``tool_limit``

結果は API と同じ許可リスト（``statement_read.chat_tools.check_result``）を通る形のまま返す。

入力の案の道具 ``suggest_fields``（#306）は ``suggest``: 入力を API と同じ検査（``chat_fill.check_suggest``）に通し、
通らなければ ``None``（API は答えを止める = bad_tool_input）。通れば案ごとに欄の形（``chat_fill.value_error``）と
下書きの今の値を照らし、画面と同じ形の結果（出した案の数・出せなかった案）を返す。下書きは変えない
"""

import json
from pathlib import Path

from statement_read import chat_fill, chat_tools

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURE = REPO_ROOT / "tests" / "fixtures" / "records" / "chat-tools.json"


class Synthetic:
    def __init__(self, data: dict):
        self.data = data
        self.today: str = data["today"]
        cases = data["cases"]
        self.details = {c["input"]["trade_id"]: c["content"] for c in cases if c["name"] == "trade_detail"}
        self.week = next(c["content"] for c in cases if c["name"] == "review_period")
        self.breakdown = next(c["content"] for c in cases if c["name"] == "review_breakdown")
        self.compare = next(c["content"] for c in cases if c["name"] == "review_compare")
        self.listing = next(json.loads(c["content"]) for c in cases
                            if c["name"] == "find_trades" and c["input"] == {"period": "7d"})
        self.emotion_names: dict[str, str] = data["names"]["emotions"]

    @classmethod
    def load(cls, path: Path = FIXTURE) -> "Synthetic":
        return cls(json.loads(path.read_text(encoding="utf-8")))

    def precompute(self, name: str, inp: dict) -> str | None:
        content, is_error = self.run(name, inp)
        return None if is_error else content

    def run(self, name: str, inp) -> tuple[str, bool]:
        """道具の呼び出し → (tool_result の content, is_error)"""
        tool = chat_tools.tool_map().get(name)
        if tool is None:
            return json.dumps({"error": "bad_input"}), True
        try:
            checked = tool.check(inp)
        except (ValueError, TypeError, KeyError):
            return json.dumps({"error": "bad_input"}), True
        if name == "trade_detail":
            text = self.details.get(checked["trade_id"])
            return (text, False) if text is not None else (json.dumps({"error": "not_found"}), True)
        if name == "review_period":
            return self.week, False
        if name == "review_breakdown":
            return self.breakdown, False
        if name == "review_compare":
            return self.compare, False
        return self._find(checked), False

    def _find(self, q: dict) -> str:
        rows = []
        for row in self.listing["trades"]:
            detail = json.loads(self.details[row["id"]])
            if q.get("grade") == "off":
                if row["grade"] not in ("B", "riskyWin", "C"):
                    continue
            elif "grade" in q and (row["grade"] or "none") != q["grade"]:
                continue
            if "breach" in q and q["breach"] not in {r["kind"] for r in detail["reasons"]}:
                continue
            if "emotion" in q and self.emotion_names.get(q["emotion"]) not in detail["emotions"]:
                continue
            if "instrument" in q and q["instrument"].lower() not in row["instrument"].lower():
                continue
            rows.append(row)
        out = {**self.listing, "match_count": len(rows),
               "trades": rows[: q.get("limit", chat_tools.DEFAULT_FIND_ROWS)]}
        return json.dumps(out, ensure_ascii=False, separators=(",", ":"))


def suggest(inp, draft: dict) -> str | None:
    """入力の案の道具の結果（tool_result の content）。入力が API の検査を通らなければ None"""
    try:
        checked = chat_fill.check_suggest(inp)
    except (ValueError, TypeError, KeyError):
        return None
    now = {f["field"]: f.get("value") for f in draft.get("fields", [])}
    shown, rejected = 0, []
    for s in checked["suggestions"]:
        field, value = s["field"], s["value"].strip()
        if field not in now:
            rejected.append({"field": field, "why": "not_applicable"})
        elif chat_fill.value_error(field, value):
            rejected.append({"field": field, "why": "invalid"})
        elif now[field] == value:
            rejected.append({"field": field, "why": "same"})
        else:
            shown += 1
    return json.dumps({"shown_count": shown, "rejected": rejected}, ensure_ascii=False, separators=(",", ":"))
