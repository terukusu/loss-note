"""会話の評価の合成の道具（Issue #305 の AC-12）。I/O は見本を読むだけ。

画面が合成の取引（c1〜c7。値はすべて架空）から画面の道具で作った見本 ``tests/fixtures/records/chat-tools.json`` を、
AI の道具の呼び出しの結果として返す（画面の ``core/`` を Python に写さない。見本の結果を絞るだけ）:

- ``trade_detail``: 見本の取引なら、その結果。無ければ ``not_found``
- ``find_trades``: 見本の 7 日の一覧を、判定・崩れ方（見本の 1 件ごとの理由の種類）・心理（見本の 1 件ごとの心理の
  名前）・銘柄の名前・件数で絞る（期間は見本の 7 日だけ = どの期間でも同じ取引）
- ``review_period``: 見本の 7 日の集計（どの期間でも同じ）
- 入力が道具の検査を通らなければ ``bad_input``・往復の上限は呼ぶ側が ``tool_limit``

結果は API と同じ許可リスト（``statement_read.chat_tools.check_result``）を通る形のまま返す。
"""

import json
from pathlib import Path

from statement_read import chat_tools

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURE = REPO_ROOT / "tests" / "fixtures" / "records" / "chat-tools.json"


class Synthetic:
    def __init__(self, data: dict):
        self.data = data
        self.today: str = data["today"]
        cases = data["cases"]
        self.details = {c["input"]["trade_id"]: c["content"] for c in cases if c["name"] == "trade_detail"}
        self.week = next(c["content"] for c in cases if c["name"] == "review_period")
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
        return self._find(checked), False

    def _find(self, q: dict) -> str:
        rows = []
        for row in self.listing["trades"]:
            detail = json.loads(self.details[row["id"]])
            if "grade" in q and (row["grade"] or "none") != q["grade"]:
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
