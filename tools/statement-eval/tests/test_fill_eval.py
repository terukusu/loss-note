"""約定の履歴の読み取りの精度の道具（#364・設計書 C107）: 採点・合成の約定の履歴・CLI。実際の AI は呼ばない"""

import copy
import io
import json
import shutil
import subprocess
from pathlib import Path

import pytest
from PIL import Image
from statement_read import app_settings
from statement_read import image as shared_image
from statement_read.agent_reader import ReadOutcome
from statement_read.fill_history import FILL_TASK, ROW_KEYS, check_result

from statement_eval import fill_score, fill_synthetic
from statement_eval.cli import SYNTHETIC_FILLS_DIR, _default_fill_reader_factory, main

REPO = Path(__file__).resolve().parents[3]


def correct(case_index: int) -> dict:
    """正解の画像 1 枚 → 送り口の検査済みの結果（正しく読めた形）"""
    a = fill_synthetic.answers()["images"][case_index]
    rows = []
    for r in a["rows"]:
        rows.append({**r, "fees": None, "pnl_currency": "JPY"})
    return check_result({"kind": a["kind"], "truncated": a["truncated"], "rows": rows})


def correct_results() -> list[dict]:
    return [correct(i) for i in range(len(fill_synthetic.CASES))]


# ---- 採点 ----


@pytest.mark.parametrize(
    "field,want,got,cat",
    [
        ("price", 100, 100.0, "match"),
        ("price", 100, None, "empty"),
        ("price", 100, 101, "wrong"),
        ("pnl", None, 500, "invented"),
        ("pnl", None, None, "match"),
        ("order_type", "stop", "unknown", "empty"),
        ("order_type", "unknown", "stop", "invented"),
        ("time", "2026-11-04T09:12", "2026-04-11T09:12", "wrong"),
    ],
)
def test_field_category(field, want, got, cat):
    assert fill_score.field_category(field, want, got) == cat


def test_score_image_categories():
    a = fill_synthetic.answers()["images"][0]
    assert fill_score.score_image(a, None).category == "failed"
    assert fill_score.score_image(a, {"kind": "not_fills", "truncated": False, "rows": []}).category == "kind_mismatch"
    ok = fill_score.score_image(a, correct(0))
    assert ok.category == "ok" and ok.fields["price"]["match"] == len(a["rows"])
    short = copy.deepcopy(correct(0))
    short["rows"].pop()
    assert fill_score.score_image(a, short).category == "row_count"
    trunc = {**correct(0), "truncated": True}
    assert fill_score.score_image(a, trunc).category == "truncated_mismatch"


def test_passed_needs_no_wrong_key_fields():
    base = dict(model="m", effort="low", n_images=1, repeat=1, n_reads=1, seconds_median=None, seconds_max=None,
                failures={})
    images = dict.fromkeys(fill_score.IMAGE_CATEGORIES, 0) | {"ok": 1}
    fields = {f: dict.fromkeys(fill_score.FIELD_CATEGORIES, 0) for f in fill_synthetic.SCORED}
    assert fill_score.FillSummary(images=images, fields=fields, **base).passed
    # 組み立てに効かない欄（損益・注文の種類）の読み違いは合否に入れない（件数だけ出す）
    soft = copy.deepcopy(fields)
    soft["pnl"]["wrong"] = 1
    assert fill_score.FillSummary(images=images, fields=soft, **base).passed
    for f in fill_score.KEY_FIELDS:
        bad = copy.deepcopy(fields)
        bad[f]["wrong"] = 1
        assert not fill_score.FillSummary(images=images, fields=bad, **base).passed, f
    assert not fill_score.FillSummary(images=images | {"row_count": 1}, fields=fields, **base).passed


# ---- 合成の約定の履歴 ----


def test_committed_answers_and_manifest_match_generator():
    assert main(["generate-fills", "--check"], out=io.StringIO()) == 0
    committed = json.loads((SYNTHETIC_FILLS_DIR / "answers.json").read_text(encoding="utf-8"))
    assert committed == fill_synthetic.answers()
    assert fill_score.check_answers(committed)


def test_answers_pass_the_shared_check():
    # 正解の行は送り口の検査を通る形（鍵は ROW_KEYS の中）
    assert set(fill_synthetic.SCORED) <= set(ROW_KEYS)
    for i in range(len(fill_synthetic.CASES)):
        assert correct(i)["kind"] in ("fills", "not_fills")


def test_cases_cover_the_scenes():
    cases = fill_synthetic.CASES
    styles = {c.style for c in cases}
    assert styles == {"ymd", "dmy", "not_fills"}
    fills = [f for c in cases for f in c.fills]
    assert {f.form for f in fills} == {"fill", "option", "round_trip"}
    assert {f.order_type for f in fills} >= {"stop", "market", "limit"}
    assert {(f.action, f.side_written) for f in fills} == {
        ("open", "buy"), ("open", "sell"), ("close", "buy"), ("close", "sell")
    }
    assert any(c.truncated for c in cases)
    assert all(len(a["rows"]) <= 30 for a in fill_synthetic.answers()["images"])
    # 新規の行は損益を持たない（作り話を数えられる）
    assert all(f.pnl is None for f in fills if f.action == "open")


def test_images_are_within_app_limits():
    for c in fill_synthetic.CASES:
        raw = (SYNTHETIC_FILLS_DIR / c.file).read_bytes()
        assert shared_image.check_limits(raw, shared_image.media_type_of(raw)) is None, c.file
        with Image.open(io.BytesIO(raw)) as im:
            assert im.format == "PNG"


def test_synthetic_fills_are_not_ignored():
    git = shutil.which("git")
    assert git is not None
    r = subprocess.run([git, "check-ignore", "-q", "tools/statement-eval/synthetic-fills/f01.png"], cwd=REPO,
                       check=False)
    assert r.returncode == 1


# ---- CLI（偽の送り口） ----


class FakeReader:
    def __init__(self, results):
        self.results = list(results)
        self.calls = 0

    def read(self, data, media_type):
        self.calls += 1
        r = self.results.pop(0)
        if r is None:
            return ReadOutcome(result=None, seconds=None, error="timeout")
        return ReadOutcome(result=r, seconds=2.5)


def run(argv, results, env=None):
    reader = FakeReader(results)
    out, err = io.StringIO(), io.StringIO()
    code = main(argv, env={"ANTHROPIC_API_KEY": "SECRET-KEY-X"} if env is None else env,
                reader_factory=lambda *a, **k: reader, out=out, err=err)
    return code, out.getvalue(), reader


def test_eval_fills_all_correct_passes():
    code, text, reader = run(["eval-fills", "--credential", "api_key", "--preset", "app"], correct_results())
    assert code == 0 and reader.calls == len(fill_synthetic.CASES)
    assert ": pass" in text
    assert f"| 一致 | {len(fill_synthetic.CASES)} |" in text
    assert "SECRET-KEY-X" not in text
    # 値（価格・銘柄の名前）を出さない
    assert "38250" not in text and "架空先物A" not in text


def test_eval_fills_counts_wrong_and_failures():
    results = correct_results()
    results[0]["rows"][0] = {**results[0]["rows"][0], "price": 38205}  # f01: 価格の読み違い
    results[1] = None  # f02: 失敗
    code, text, _ = run(["eval-fills", "--credential", "api_key", "--preset", "app"], results)
    assert code == 0
    assert "| price |" in text and ": fail" in text and "| 失敗 | 1 |" in text and "timeout 1" in text


def test_eval_fills_without_credential_does_not_read():
    code, text, reader = run(["eval-fills", "--credential", "api_key"], [], env={})
    assert code == 2 and reader.calls == 0 and "AI は呼んでいません" in text


def test_eval_fills_real_set_only_under_data_local(tmp_path):
    code, _text, reader = run(["eval-fills", "--credential", "api_key", "--set", "real", "--dir", str(tmp_path)], [])
    assert code == 2 and reader.calls == 0


def test_eval_fills_preset_app_excludes_model():
    code, _text, reader = run(["eval-fills", "--credential", "api_key", "--preset", "app", "--model", "x"], [])
    assert code == 2 and reader.calls == 0


def test_default_factory_uses_fill_task():
    r = _default_fill_reader_factory("api_key", "S", "claude-sonnet-5-5", "low", None, 20, 14_000)
    assert r.task is FILL_TASK and r.timeout == 20 and r.max_output_tokens == 14_000


def test_preset_app_uses_fill_max_output():
    seen = {}

    def factory(*a):
        seen["args"] = a
        return FakeReader(correct_results())

    main(["eval-fills", "--credential", "api_key", "--preset", "app"], env={"ANTHROPIC_API_KEY": "S"},
         reader_factory=factory, out=io.StringIO(), err=io.StringIO())
    assert seen["args"][-2:] == (app_settings.APP_TIMEOUT_SECONDS, app_settings.APP_FILLS_MAX_OUTPUT_TOKENS)
