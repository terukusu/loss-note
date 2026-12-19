"""約定の履歴の読み取りの採点（#364・設計書 C107）。純関数（I/O なし）。

1 枚の読み取り（送り口の検査済みの結果 = ``fill_history.check_result`` の出力。失敗は None）を、正解と行の順に比べる。

- 画像ごと: 種類（約定の履歴か / でないか）の違い・truncated の違い・行の数の違い・失敗
- 欄ごと（``SCORED``）: ``match``（同じ。どちらも null を含む）/ ``empty``（正解は値なのに null。許す）/
  ``wrong``（別の値。**読み違い**）/ ``invented``（正解は null なのに値。**作り話**）

オプションの行（#377）: 正解に ``option`` がある行だけ、原資産の名前・限月・P / C・行使価格の 4 欄
（``OPTION_SCORED``）を同じ分類で数える（分母 = オプションの正解の行）。限月は読み取りの年・月を
``values.expiry_of``（年が無ければ約定の日 = 日本時間の日から。API と同じ ``normalize.opened_for_expiry``）で
「YYYY-MM」に直して比べる。限月・P / C・行使価格は足を分ける鍵なので、読み違い・作り話を合否に入れる
（``OPTION_KEY_FIELDS``）。

組み立てに効く欄（``KEY_FIELDS`` = 新規 / 決済・向き・日時・価格・数量）の読み違い・作り話は、FIFO の組み立てで
別の取引を
作りうるので合否に入れる。合否は、種類の違い 0・行の数の違い 0・``KEY_FIELDS`` の読み違い 0・作り話 0。
出力は件数・割合・秒数だけ（画像の中身・値を出さない）。
"""

import json
from dataclasses import asdict, dataclass

from statement_read.normalize import opened_for_expiry
from statement_read.values import expiry_of

from .fill_synthetic import OPTION_SCORED, SCORED

FIELD_CATEGORIES = ("match", "empty", "wrong", "invented")
IMAGE_CATEGORIES = ("ok", "kind_mismatch", "truncated_mismatch", "row_count", "failed")
KEY_FIELDS = ("action", "side_written", "time", "price", "qty")
OPTION_KEY_FIELDS = ("option_expiry", "option_put_call", "option_strike")
ALL_SCORED = SCORED + OPTION_SCORED


def _same(a, b) -> bool:
    if isinstance(a, int | float) and isinstance(b, int | float) and not isinstance(a, bool):
        return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))
    return a == b


def _empty(field: str, v) -> bool:
    # 注文の種類は書かれていなければ unknown（null の代わり）
    return v is None or (field == "order_type" and v == "unknown")


def field_category(field: str, want, got) -> str:
    if _same(want, got):
        return "match"
    if _empty(field, got):
        return "empty"
    if _empty(field, want):
        return "invented"
    return "wrong"


def option_values(row: dict) -> dict:
    """行の option → 比べる 4 欄（限月は「YYYY-MM」。年が無ければ約定の日から補う）"""
    opt = row.get("option") or {}
    opened = opened_for_expiry(row.get("time"), row.get("time_zone"))
    expiry, _ = expiry_of(opt.get("expiry_year"), opt.get("expiry_month"), opened)
    return {
        "option_underlying": opt.get("underlying"),
        "option_expiry": expiry,
        "option_put_call": opt.get("put_call"),
        "option_strike": opt.get("strike"),
    }


@dataclass(frozen=True)
class ImageScore:
    category: str
    fields: dict  # 欄 → {分類 → 件数}


def score_image(answer: dict, result: dict | None) -> ImageScore:
    blank = {f: dict.fromkeys(FIELD_CATEGORIES, 0) for f in ALL_SCORED}
    if result is None:
        return ImageScore("failed", blank)
    if result.get("kind") != answer["kind"]:
        return ImageScore("kind_mismatch", blank)
    want_rows, got_rows = answer["rows"], result.get("rows") or []
    for w, g in zip(want_rows, got_rows, strict=False):
        for f in SCORED:
            blank[f][field_category(f, w.get(f), g.get(f))] += 1
        if w.get("option") is not None:
            wo, go = option_values(w), option_values(g)
            for f in OPTION_SCORED:
                blank[f][field_category(f, wo[f], go[f])] += 1
    if len(want_rows) != len(got_rows):
        return ImageScore("row_count", blank)
    if bool(result.get("truncated")) != answer["truncated"]:
        return ImageScore("truncated_mismatch", blank)
    return ImageScore("ok", blank)


@dataclass(frozen=True)
class FillSummary:
    model: str
    effort: str
    n_images: int
    repeat: int
    n_reads: int
    images: dict  # 画像の分類 → 件数
    fields: dict  # 欄 → {分類 → 件数}
    seconds_median: float | None
    seconds_max: float | None
    failures: dict

    @property
    def passed(self) -> bool:
        if self.images.get("kind_mismatch", 0) or self.images.get("row_count", 0) or self.images.get("failed", 0):
            return False
        return all(
            self.fields[f]["wrong"] == 0 and self.fields[f]["invented"] == 0 for f in KEY_FIELDS + OPTION_KEY_FIELDS
        )


def summarize(scores: list[ImageScore]) -> tuple[dict, dict]:
    images = dict.fromkeys(IMAGE_CATEGORIES, 0)
    fields = {f: dict.fromkeys(FIELD_CATEGORIES, 0) for f in ALL_SCORED}
    for s in scores:
        images[s.category] += 1
        for f in ALL_SCORED:
            for k in FIELD_CATEGORIES:
                fields[f][k] += s.fields[f][k]
    return images, fields


IMAGE_NAMES = {"ok": "一致", "kind_mismatch": "種類の違い", "truncated_mismatch": "30 行で切ったかの違い",
               "row_count": "行の数の違い", "failed": "失敗"}


def to_markdown(s: FillSummary) -> str:
    def sec(v):
        return "—" if v is None else f"{v:.1f} 秒"

    lines = [
        "## 約定の履歴の読み取り（合成の約定の履歴）",
        "",
        f"- モデル: {s.model}（effort {s.effort}）・画像 {s.n_images} 枚 × {s.repeat} 回 = {s.n_reads} 回",
        f"- 合否（種類・行の数の違い 0、組み立てに効く欄の読み違い・作り話 0）: {'pass' if s.passed else 'fail'}",
        "",
        "| 画像 | 件数 |",
        "|---|---|",
    ]
    for k in IMAGE_CATEGORIES:
        lines.append(f"| {IMAGE_NAMES[k]} | {s.images.get(k, 0)} |")
    lines += ["", "| 欄 | 一致 | 空（許す） | 読み違い | 作り話 |", "|---|---|---|---|---|"]
    for f in ALL_SCORED:
        c = s.fields[f]
        lines.append(f"| {f} | {c['match']} | {c['empty']} | {c['wrong']} | {c['invented']} |")
    lines += ["", f"- 1 枚の秒数: 中央値 {sec(s.seconds_median)}・最大 {sec(s.seconds_max)}"]
    if s.failures:
        lines.append("- 失敗の種類: " + "・".join(f"{k} {v}" for k, v in sorted(s.failures.items())))
    return "\n".join(lines) + "\n"


def to_json(s: FillSummary) -> str:
    return json.dumps({**asdict(s), "passed": s.passed}, ensure_ascii=False, indent=2) + "\n"


def check_answers(obj) -> list[dict]:
    """answers.json の検査（images の各行に file・kind・truncated・rows）。外れたら ValueError"""
    if not isinstance(obj, dict) or not isinstance(obj.get("images"), list) or not obj["images"]:
        raise ValueError("images")
    out = []
    for i, im in enumerate(obj["images"]):
        if not isinstance(im, dict) or set(im) != {"file", "kind", "truncated", "rows"}:
            raise ValueError(f"images[{i}]")
        f = im["file"]
        if not isinstance(f, str) or "/" in f or "\\" in f or f.startswith(".") or not f:
            raise ValueError(f"images[{i}].file")
        if im["kind"] not in ("fills", "not_fills") or not isinstance(im["truncated"], bool):
            raise ValueError(f"images[{i}]")
        rows = im["rows"]
        if not isinstance(rows, list) or len(rows) > 30:
            raise ValueError(f"images[{i}].rows")
        for j, r in enumerate(rows):
            # オプションの行（#377）は option も持つ（形は result.check_option の出力の 5 鍵）
            extra = set(r) - set(SCORED) if isinstance(r, dict) else set()
            if not isinstance(r, dict) or not set(SCORED) <= set(r) or extra - {"option"}:
                raise ValueError(f"images[{i}].rows[{j}]")
            if "option" in r and (
                not isinstance(r["option"], dict)
                or set(r["option"]) != {"underlying", "expiry_year", "expiry_month", "put_call", "strike"}
            ):
                raise ValueError(f"images[{i}].rows[{j}].option")
        out.append(im)
    return out
