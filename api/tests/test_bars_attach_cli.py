"""足を付ける道具の CLI（Issue #366・ADR-0035）: 環境の守り・応答のファイルの取り込み・通しの手順・
アプリから import されないこと。

保存先は記憶の保存先を差し込む（環境の変数は架空の値。エミュレーター・本番に触れない）。値・記号はすべて架空。
"""

import json
import os
import subprocess
import sys

import pytest
from helpers.bars import jst
from helpers.memory_store import MemoryStore
from helpers.ohlcv import NIKKEI_FUTURE, continuous, response_columns, response_rows

from loss_note_api.bars_attach.__main__ import Deps, main

A = "cliUserA"
SYM = "OSE:NK225MH2027"
M5 = 5 * 60_000
ENTRY = jst(2027, 1, 25, 10, 5)
EXIT = jst(2027, 1, 25, 11, 20)
EMU_ENV = {"FIRESTORE_EMULATOR_HOST": "127.0.0.1:1", "GOOGLE_CLOUD_PROJECT": "demo-example"}
PROD_ENV = {"GOOGLE_CLOUD_PROJECT": "example-project"}


class Out:
    def __init__(self):
        self.lines: list[str] = []

    def __call__(self, line: str) -> None:
        self.lines.append(line)

    @property
    def text(self) -> str:
        return "\n".join(self.lines)


def make_deps(store, tmp_path, **kw) -> tuple[Deps, Out]:
    out = Out()
    made = []

    def make_store(target, project):
        made.append(target)
        return store

    deps = Deps(make_store=make_store, tool_results_root=tmp_path / "projects", clock=lambda: jst(2027, 2, 1, 9),
                out=out, **kw)  # fmt: skip
    deps.made = made  # type: ignore[attr-defined]
    return deps, out


def seed_store() -> tuple[MemoryStore, str]:
    store = MemoryStore()
    store.users[A] = {"instruments": {"I1": {**NIKKEI_FUTURE, "nameKey": "日経225mini"}}, "trades": {
        "T1": {"record": {"status": "closed", "source": "statement", "pendingReview": True, "instrumentId": "I1",
                          "side": "L", "contractMonth": "2027-03",
                          "entries": [{"price": 49_990, "quantity": 1, "time": ENTRY}],
                          "exit": {"time": EXIT, "price": 49_990}},
               "snapshot": {"instrument": {"priceCurrency": "JPY", "productForm": "future"}},
               "schemaVersion": 3, "createdAt": 1, "updatedAt": 1}}}  # fmt: skip
    return store, "T1"


def tool_file(tmp_path, name: str, obj) -> str:
    d = tmp_path / "projects" / "proj" / "session" / "tool-results"
    d.mkdir(parents=True, exist_ok=True)
    p = d / f"mcp-claude_ai_TradingView-mcp-tv-get-ohlcv-{name}.txt"
    p.write_text(json.dumps(obj), encoding="utf-8")
    # 取った時刻 = ファイルの更新時刻（架空の実行日 2027-02-01。足より後）
    t = jst(2027, 2, 1, 9) / 1000
    os.utime(p, (t, t))
    return str(p)


def test_target_is_required(tmp_path):
    deps, _ = make_deps(MemoryStore(), tmp_path)
    assert main(["plan", "--dir", str(tmp_path / "w")], EMU_ENV, deps) == 2
    assert main(["plan", "--target", "staging", "--dir", str(tmp_path / "w")], EMU_ENV, deps) == 2
    assert deps.made == []


@pytest.mark.parametrize("argv,env,needle", [
    (["plan", "--target", "prod"], {**PROD_ENV, "FIRESTORE_EMULATOR_HOST": "127.0.0.1:1"}, "FIRESTORE_EMULATOR_HOST"),
    (["plan", "--target", "prod"], {"GOOGLE_CLOUD_PROJECT": "demo-example"}, "GOOGLE_CLOUD_PROJECT"),
    (["plan", "--target", "prod"], {}, "GOOGLE_CLOUD_PROJECT"),
    (["plan", "--target", "prod", "--uid", A], PROD_ENV, "--uid"),
    (["plan", "--target", "emulator"], EMU_ENV, "--uid"),
    (["plan", "--target", "emulator", "--uid", A], {"GOOGLE_CLOUD_PROJECT": "demo-example"}, "FIRESTORE_EMULATOR_HOST"),
    (["plan", "--target", "emulator", "--uid", A], {**EMU_ENV, "GOOGLE_CLOUD_PROJECT": "example-project"}, "demo-"),
    (["import-source", "--target", "prod"], PROD_ENV, "emulator だけ"),
    (["export-source", "--target", "emulator", "--uid", A, "--exit-from", "2027-01-01", "--exit-to", "2027-02-01"],
     EMU_ENV, "prod だけ"),
    (["check-uid", "--target", "emulator", "--uid", A], EMU_ENV, "prod だけ"),
])  # fmt: skip
def test_env_guards_stop_before_store(tmp_path, argv, env, needle):
    deps, out = make_deps(MemoryStore(), tmp_path)
    assert main([*argv, "--dir", str(tmp_path / "w")], env, deps) == 2
    assert needle in out.text
    assert deps.made == []


def test_prod_uid_stop_is_exit_3(tmp_path):
    from loss_note_api.bars_attach.identity import Stop

    def stop(store, project):
        raise Stop("許可リストのメールが 1 件でない（2 件）")

    store, _ = seed_store()
    deps, out = make_deps(store, tmp_path, prod_uid=stop)
    assert main(["plan", "--target", "prod", "--dir", str(tmp_path / "w")], PROD_ENV, deps) == 3
    assert "1 件でない" in out.text
    deps, out = make_deps(store, tmp_path, prod_uid=lambda s, p: A)
    assert main(["check-uid", "--target", "prod", "--dir", str(tmp_path / "w")], PROD_ENV, deps) == 0


def test_ingest_refuses_outside_tool_results_and_other_symbol(tmp_path):
    store, _ = seed_store()
    deps, out = make_deps(store, tmp_path)
    w = str(tmp_path / "w")
    base = ["--target", "emulator", "--uid", A, "--dir", w]
    # plan の前は取り込まない
    assert main(["ingest", *base, tool_file(tmp_path, "a", {})], EMU_ENV, deps) == 2
    assert main(["plan", *base], EMU_ENV, deps) == 0
    reqs = json.loads((tmp_path / "w" / "requests.json").read_text())
    assert [(r["symbol"], r["timeframe"]) for r in reqs] == [(SYM, "5m")]
    rows = continuous(ENTRY - 300 * M5, "5m", 500, seed=4, lo=49_980, hi=50_000)
    outside = tmp_path / "elsewhere-get-ohlcv.txt"
    outside.write_text(json.dumps(response_columns(SYM, "5m", rows)))
    other_symbol = tool_file(tmp_path, "b", response_columns("OSE:NK225MM2027", "5m", rows))
    other_tf = tool_file(tmp_path, "c", response_columns(SYM, "15m", rows))
    not_json = tool_file(tmp_path, "d", None)
    assert main(["ingest", *base, str(outside), other_symbol, other_tf], EMU_ENV, deps) == 0
    assert "取り込んだ応答 0 件・読まなかった 3 件" in out.text
    good = tool_file(tmp_path, "e", response_rows(SYM.lower(), "5m", rows))  # 大文字小文字の違いは同じ記号
    assert main(["ingest", *base, good, good, not_json], EMU_ENV, deps) == 0
    pages = json.loads((tmp_path / "w" / "pages.json").read_text())
    assert len(pages) == 1 and pages[0]["symbol"] == SYM.lower() and pages[0]["bars"] == 500


def test_cli_end_to_end(tmp_path):
    """plan → ingest → attach --dry-run → attach → readback → plan（対象 0）→ detach"""
    store, tid = seed_store()
    deps, out = make_deps(store, tmp_path)
    w = tmp_path / "w"
    base = ["--target", "emulator", "--uid", A, "--dir", str(w)]
    assert main(["plan", *base], EMU_ENV, deps) == 0
    rows = continuous(ENTRY - 300 * M5, "5m", 500, seed=4, lo=49_980, hi=50_000)
    assert main(["ingest", *base, tool_file(tmp_path, "a", response_columns(SYM, "5m", rows))], EMU_ENV, deps) == 0
    assert main(["plan", *base], EMU_ENV, deps) == 0
    assert json.loads((w / "requests.json").read_text()) == []
    assert main(["attach", *base, "--dry-run"], EMU_ENV, deps) == 0
    assert store.users[A].get("bars") in (None, {})
    assert main(["attach", *base], EMU_ENV, deps) == 0
    assert "付ける 1 件" in out.text and "和の検算 合う" in out.text
    manifest = json.loads((w / "manifest.json").read_text())
    assert [m["tradeId"] for m in manifest] == [tid]
    assert store.users[A]["trades"][tid]["bars"]["count"] == 366  # 取れていた前の 300 本を残す
    assert main(["readback", *base], EMU_ENV, deps) == 0
    assert "合う 1 件・合わない 0 件" in out.text
    assert main(["attach", *base, "--dry-run"], EMU_ENV, deps) == 0
    assert "対象 0 件" in out.lines[-2]
    assert main(["detach", *base, "--manifest", str(w / "manifest.json")], EMU_ENV, deps) == 0
    assert "bars" not in store.users[A]["trades"][tid] and tid not in store.users[A]["bars"]
    assert json.loads((w / "manifest.json").read_text()) == []
    # 付け直し: もう一度付けると manifest は同じ取引の 1 行
    assert main(["attach", *base], EMU_ENV, deps) == 0
    assert main(["attach", *base, "--replace", tid], EMU_ENV, deps) == 0
    assert [m["tradeId"] for m in json.loads((w / "manifest.json").read_text())] == [tid]
    assert main(["readback", *base], EMU_ENV, deps) == 0
    # 画面に出すのは件数だけ（価格・記号・取引の ID を出さない）
    assert tid not in out.text and "49990" not in out.text and SYM not in out.text


def test_reuse_copies_previous_pages(tmp_path):
    store, _ = seed_store()
    deps, out = make_deps(store, tmp_path)
    first = ["--target", "emulator", "--uid", A, "--dir", str(tmp_path / "w1")]
    assert main(["plan", *first], EMU_ENV, deps) == 0
    rows = continuous(ENTRY - 300 * M5, "5m", 500, seed=4, lo=49_980, hi=50_000)
    assert main(["ingest", *first, tool_file(tmp_path, "a", response_columns(SYM, "5m", rows))], EMU_ENV, deps) == 0
    second = ["--target", "emulator", "--uid", A, "--dir", str(tmp_path / "w2")]
    assert main(["plan", *second], EMU_ENV, deps) == 0
    assert main(["ingest", *second, "--reuse", str(tmp_path / "w1")], EMU_ENV, deps) == 0
    assert main(["plan", *second], EMU_ENV, deps) == 0
    assert json.loads((tmp_path / "w2" / "requests.json").read_text()) == []
    assert oct((tmp_path / "w2").stat().st_mode & 0o777) == "0o700"


def test_app_does_not_import_bars_attach():
    """アプリが使ってよいのは I/O の無い規則の 4 つだけ（#431・ADR-0036）"""
    code = ("import sys\nfrom loss_note_api import app, routes, web, store, bars_write\n"
            "p = 'loss_note_api.bars_attach'\n"
            "assert {m for m in sys.modules if m.startswith(p)} == "
            "{p, *(p + '.' + x for x in ('symbols', 'timeframes', 'slicing', 'checks'))}\n")  # fmt: skip
    subprocess.run([sys.executable, "-c", code], check=True)


def test_attach_before_ingest_stops(tmp_path):
    store, tid = seed_store()
    deps, out = make_deps(store, tmp_path)
    base = ["--target", "emulator", "--uid", A, "--dir", str(tmp_path / "w")]
    assert main(["plan", *base], EMU_ENV, deps) == 0
    assert main(["attach", *base, "--dry-run"], EMU_ENV, deps) == 2
    assert main(["attach", *base], EMU_ENV, deps) == 2
    assert "取り込みが済んでいない取引が 1 件" in out.text
    assert "bars" not in store.users[A]["trades"][tid]


def test_exceptions_show_type_name_only(tmp_path):
    from google.api_core import exceptions as gexc

    secret = "users/secretUid0001/trades/x projects/example-project"

    def boom_google(target, project):
        raise gexc.Unauthenticated(secret)

    def boom_other(target, project):
        raise ValueError(secret)

    for make, code, name in ((boom_google, 5, "Unauthenticated"), (boom_other, 1, "ValueError")):
        out = Out()
        deps = Deps(make_store=make, tool_results_root=tmp_path, out=out)
        assert main(["plan", "--target", "emulator", "--uid", A, "--dir", str(tmp_path / "w")], EMU_ENV, deps) == code
        assert name in out.text
        assert "secretUid0001" not in out.text and "example-project" not in out.text
