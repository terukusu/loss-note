"""足を付ける道具の CLI（#366・ADR-0035）。手順は ``.claude/skills/attach-bars/SKILL.md``。

    python -m loss_note_api.bars_attach <mode> --target emulator|prod --dir <作業ディレクトリ> [...]

モード:
- ``check-uid``（prod・読むだけ）: 書く先の利用者の検算だけ（``identity.resolve_uid``）
- ``plan``（読むだけ）: 対象・対象外の数・記号の決まらない銘柄（``unmapped.json``）・取得の頼み（``requests.json``）
- ``ingest <応答のファイル>…``（読むだけ）: Claude Code が保存した ``get-ohlcv`` の応答（``~/.claude/projects/*/…/
  tool-results/`` の下だけ）を ``raw/`` に写し、取った時刻（元のファイルの更新時刻）と一緒に ``pages.json`` に残す。
  頼んだ記号・時間足と合わない応答は読まない。``--reuse <前の作業ディレクトリ>`` で前の回の ``raw/`` を使い回す
- ``attach [--dry-run] [--replace <取引の ID>…]``: 判定して書く（``manifest.json`` に書いた取引と要約）
- ``readback``（読むだけ）: manifest の取引の要約と足の文書を読み戻して数える
- ``detach --manifest <manifest.json>``（書く）: manifest の取引だけ、足の文書を消し要約を外す（要約が違えば触らない）
- ``export-source --exit-from <YYYY-MM-DD> --exit-to <YYYY-MM-DD>``（prod・読むだけ）: リハーサル用に、
  決済の日（日本時間）が範囲の振り返り待ちと、銘柄・口座・設定を ``source.json`` に写す
- ``import-source``（emulator だけ・書く）: ``source.json`` を同じ ID でエミュレーターの利用者に入れる

画面に出すのは件数だけ（メール・uid・プロジェクト ID・トークン・価格を出さない）。明細は作業ディレクトリの JSON にだけ。
終了コード: 0 = 済み / 2 = 使い方・環境の誤りで止めた / 3 = 利用者の検算で止めた / 4 = 和の検算が合わない /
5 = 保存先が使えない・Google の API の誤り（書いた分は manifest に残る）/ 1 = そのほかの例外（型の名前だけを出す）
"""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from loss_note_api import bars, bars_write
from loss_note_api.bars_attach import attach, ohlcv, plan
from loss_note_api.bars_attach.identity import Stop, resolve_uid
from loss_note_api.bars_attach.symbols import JST
from loss_note_api.runtime import FIRESTORE_EMULATOR
from loss_note_api.store import StoreUnavailable

ALLOWLIST_SECRET = "loss-note-allowed-emails"
PROJECT_VAR = "GOOGLE_CLOUD_PROJECT"
EMULATOR_PREFIX = "demo-"
MAX_RESPONSE_BYTES = 32 * 1024 * 1024
SOURCE_FILE = "source.json"


class Usage(Exception):
    """使い方・環境の誤り（exit 2）"""


@dataclass
class Deps:
    """差し込み（テストは記憶の保存先・偽の利用者を渡す）"""

    make_store: Callable[[str, str], object] | None = None
    prod_uid: Callable[[object, str], str] | None = None
    tool_results_root: Path = field(default_factory=lambda: Path.home() / ".claude" / "projects")
    clock: Callable[[], int] = field(default_factory=lambda: lambda: int(time.time() * 1000))
    out: Callable[[str], None] = print


# ── 本番の I/O（資格情報は運用の gcloud の設定のログイン。表示しない）──


def _gcloud(args: list[str]) -> str:
    r = subprocess.run(["gcloud", *args], capture_output=True, text=True, check=False)
    if r.returncode != 0 or not r.stdout.strip():
        raise Stop(f"gcloud {args[0]} {args[1]} が失敗した（ログインを確かめる）")
    return r.stdout.strip()


def _prod_store(project: str):
    from google.cloud import firestore
    from google.oauth2.credentials import Credentials

    from loss_note_api.store import FirestoreStore

    token = _gcloud(["auth", "print-access-token"])
    client = firestore.Client(project=project, credentials=Credentials(token, quota_project_id=project))
    return FirestoreStore(project, client=client)


def _prod_uid(store, project: str) -> str:
    raw = _gcloud(["secrets", "versions", "access", "latest", f"--secret={ALLOWLIST_SECRET}", f"--project={project}"])
    token = _gcloud(["auth", "print-access-token"])

    def lookup(emails: list[str]) -> list[dict]:
        url = f"https://identitytoolkit.googleapis.com/v1/projects/{project}/accounts:lookup"
        req = urllib.request.Request(url, data=json.dumps({"email": emails}).encode("utf-8"), method="POST",
                                     headers={"Authorization": f"Bearer {token}", "x-goog-user-project": project,
                                              "Content-Type": "application/json"})  # fmt: skip
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                return (json.loads(res.read()) or {}).get("users", [])
        except OSError:
            raise Stop("Authentication の利用者を読めない") from None

    def user_ids() -> list[str]:
        return sorted(ref.id for ref in store._db().collection("users").list_documents())

    return resolve_uid(raw, lookup, user_ids)


def _default_store(target: str, project: str):
    if target == "prod":
        return _prod_store(project)
    from loss_note_api.store import FirestoreStore

    return FirestoreStore(project)


# ── ファイル ──


def _write_json(path: Path, value) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=1, allow_nan=False) + "\n", encoding="utf-8")
    os.chmod(path, 0o600)


def _read_json(path: Path, default=None):
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def _workdir(path: str) -> Path:
    d = Path(path)
    d.mkdir(parents=True, exist_ok=True)
    os.chmod(d, 0o700)
    (d / "raw").mkdir(exist_ok=True)
    os.chmod(d / "raw", 0o700)
    return d


def _load_table(path: str | None) -> dict[str, str]:
    if not path:
        return {}
    value = _read_json(Path(path), {})
    if not isinstance(value, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in value.items()):
        raise Usage('対応表は {"<銘柄の ID>": "EXCHANGE:TICKER"} の形')
    return value


def _page_of(entry: dict, obj) -> plan.Page | None:
    parsed = ohlcv.parse_response(obj)
    if isinstance(parsed, ohlcv.Failure):
        if parsed.symbol is None or parsed.timeframe is None:
            return None
        return plan.Page(parsed.symbol, parsed.timeframe, entry["fetchedAt"], [], False, None, None, failed=True)
    return plan.Page(parsed.symbol, parsed.timeframe, entry["fetchedAt"], parsed.rows, parsed.has_more,
                     parsed.next_date_to, parsed.currency)  # fmt: skip


def load_pages(d: Path) -> list[plan.Page]:
    out = []
    for entry in _read_json(d / "pages.json", []):
        page = _page_of(entry, _read_json(d / "raw" / entry["file"]))
        if page is not None:
            out.append(page)
    return out


def _allowed_response_path(p: Path, root: Path) -> bool:
    try:
        real = p.resolve(strict=True)
        root_real = root.resolve(strict=True)
    except OSError:
        return False
    return (real.is_relative_to(root_real) and real.parent.name == "tool-results" and "get-ohlcv" in real.name
            and real.is_file())  # fmt: skip


# ── モード ──


def _trades_and_instruments(store, uid: str):
    trades = store.list_trades(uid)
    instruments = dict(store.list_instruments(uid))
    return trades, instruments


def cmd_plan(a, store, uid, deps: Deps) -> int:
    d = _workdir(a.dir)
    table = _load_table(a.table)
    trades, instruments = _trades_and_instruments(store, uid)
    found = plan.targets(trades, frozenset(a.replace or ()))
    pages = load_pages(d)
    groups = plan.build_groups(pages)
    history = _read_json(d / "page-history.json", [])
    stuck = plan.stuck_of(history, len(pages))
    res = {tid: plan.resolve(doc, instruments.get((doc.get("record") or {}).get("instrumentId") or ""), table, groups,
                             stuck) for tid, doc in found.items}  # fmt: skip
    reqs = plan.requests(found.items, res)
    _write_json(d / "page-history.json", plan.page_history(history, res, len(pages)))
    unmapped = sorted({(doc.get("record") or {}).get("instrumentId") or "" for tid, doc in found.items
                       if res[tid].status == "noSymbol"})  # fmt: skip
    _write_json(d / "requests.json", reqs)
    _write_json(d / "unmapped.json", [{"instrumentId": i, "name": (instruments.get(i) or {}).get("name")}
                                      for i in unmapped])  # fmt: skip
    _write_json(d / "plan.json", [{"tradeId": tid, "symbol": r.symbol, "timeframe": r.timeframe, "status": r.status}
                                  for tid, r in res.items()])  # fmt: skip
    status = {}
    for r in res.values():
        status[r.status] = status.get(r.status, 0) + 1
    ex = found.excluded
    deps.out(f"対象 {len(found.items)} 件（対象外: 答えあり {ex['answered']}・足の要約あり {ex['hasBars']}・"
             f"エントリーの時刻なし {ex['noEntryTime']}）")  # fmt: skip
    deps.out("状態: " + "・".join(f"{k} {v}" for k, v in sorted(status.items())))
    deps.out(f"記号が決まらない銘柄 {len(unmapped)} 個（unmapped.json）・取得の頼み {len(reqs)} 件（requests.json）")
    if stuck:
        deps.out(f"ページが進まない頼み {len(stuck)} 件（古い側が尽きたとみなした）")
    return 0


def cmd_ingest(a, deps: Deps) -> int:
    d = _workdir(a.dir)
    reqs = _read_json(d / "requests.json")
    if reqs is None and not a.reuse:
        raise Usage("requests.json が無い（先に plan）")
    wanted = {plan.group_key(r["symbol"], r["timeframe"]) for r in reqs or []}
    pages = _read_json(d / "pages.json", [])
    seen = {p["sha256"] for p in pages}
    added = refused = 0

    def add(raw: bytes, fetched_at: int, check: bool) -> bool:
        nonlocal added
        digest = hashlib.sha256(raw).hexdigest()
        if digest in seen:
            return True
        try:
            obj = json.loads(raw)
        except ValueError:
            return False
        entry = {"file": f"{len(pages) + 1:04d}.json", "sha256": digest, "fetchedAt": fetched_at}
        page = _page_of(entry, obj)
        if page is None or (check and plan.group_key(page.symbol, page.timeframe) not in wanted):
            return False
        (d / "raw" / entry["file"]).write_bytes(raw)
        os.chmod(d / "raw" / entry["file"], 0o600)
        entry.update({"symbol": page.symbol, "timeframe": page.timeframe, "bars": len(page.rows),
                      "hasMore": page.has_more, "failed": page.failed})  # fmt: skip
        pages.append(entry)
        seen.add(digest)
        added += 1
        return True

    if a.reuse:
        prev = Path(a.reuse)
        for entry in _read_json(prev / "pages.json", []):
            src = prev / "raw" / entry["file"]
            if src.is_file() and not add(src.read_bytes(), entry["fetchedAt"], False):
                refused += 1
    for f in a.files:
        p = Path(f)
        if not _allowed_response_path(p, deps.tool_results_root):
            deps.out("読まない: 道具の応答のファイル（tool-results の get-ohlcv）でない 1 件")
            refused += 1
            continue
        if p.stat().st_size > MAX_RESPONSE_BYTES:
            deps.out("読まない: 大きすぎる応答 1 件")
            refused += 1
            continue
        if not add(p.read_bytes(), int(p.stat().st_mtime * 1000), True):
            deps.out("読まない: 読めない応答か、頼んだ記号・時間足と合わない応答 1 件")
            refused += 1
    _write_json(d / "pages.json", pages)
    deps.out(f"取り込んだ応答 {added} 件・読まなかった {refused} 件・合計 {len(pages)} 件")
    return 0


def _print_report(deps: Deps, report: dict, dry_run: bool) -> None:
    head = "dry-run" if dry_run else "書いた"
    reasons = "・".join(f"{k} {v}" for k, v in report["reasons"].items())
    # 照らした点が 0 = 通貨のほかは照らさずに付ける取引（#393・C118）
    deps.out(f"{head}: 対象 {report['targets']} 件・付ける {report['attached']} 件・付けない（{reasons}）"
             f"・うち照らした点が 0 の取引 {report.get('unchecked', 0)} 件")  # fmt: skip
    tfs = "・".join(f"{k} {v}" for k, v in report["timeframes"].items()) or "なし"
    deps.out(f"時間足: {tfs}・和の検算 {'合う' if report['sumOk'] else '合わない'}")


def merge_manifest(old: list[dict], new: list[dict]) -> list[dict]:
    """同じ取引の行は新しい書き込みの行で置き換える（付け直し = --replace）"""
    ids = {m["tradeId"] for m in new}
    return [m for m in old if m["tradeId"] not in ids] + new


def cmd_attach(a, store, uid, deps: Deps) -> int:
    d = _workdir(a.dir)
    table = _load_table(a.table)
    trades, instruments = _trades_and_instruments(store, uid)
    found = plan.targets(trades, frozenset(a.replace or ()))
    pages = load_pages(d)
    groups = plan.build_groups(pages)
    stuck = plan.stuck_of(_read_json(d / "page-history.json", []), len(pages))
    manifest = _read_json(d / "manifest.json", [])
    try:
        report, written = attach.attach_all(store, uid, found, instruments, groups, table, deps.clock,
                                            dry_run=a.dry_run, replace=frozenset(a.replace or ()),
                                            stuck=stuck)  # fmt: skip
    except attach.NotFetched as e:
        raise Usage(f"取り込みが済んでいない取引が {e.count} 件ある"
                    "（plan の取得の頼みが 0 になるまで取ってから）") from None
    except Exception as e:
        written = getattr(e, "written", None)
        if written is not None:
            _write_json(d / "manifest.json", merge_manifest(manifest, written))
            deps.out(f"途中で止まった。書いた {len(written)} 件は manifest.json に残した"
                     "（もう一度流せば残りだけが対象）")
        if isinstance(e, StoreUnavailable):
            deps.out("止めた: 保存先が使えない")
            return 5
        raise
    out = report.as_dict()
    if not a.dry_run:
        _write_json(d / "manifest.json", merge_manifest(manifest, written))
    _write_json(d / ("report-dry-run.json" if a.dry_run else "report.json"), out)
    _print_report(deps, out, a.dry_run)
    return 0 if out["sumOk"] else 4


def cmd_readback(a, store, uid, deps: Deps) -> int:
    d = Path(a.dir)
    manifest = _read_json(d / "manifest.json", [])
    ok = bad = 0
    for m in manifest:
        doc = store.get_trade(uid, m["tradeId"])
        stored = store.get_bars(uid, m["tradeId"])
        summary = (doc or {}).get(bars.KEY)
        good = summary == m["summary"] and stored is not None
        if good:
            resp = bars.bars_response(stored)
            rows = resp["bars"]
            good = (len(rows) == summary["count"] and rows[0]["time"] == summary["firstTime"]
                    and rows[-1]["time"] == summary["lastTime"]
                    and resp["timeframe"] == summary["timeframe"])  # fmt: skip
        ok, bad = (ok + 1, bad) if good else (ok, bad + 1)
    deps.out(f"読み戻し: manifest {len(manifest)} 件・合う {ok} 件・合わない {bad} 件")
    return 0 if bad == 0 else 4


def cmd_detach(a, store, uid, deps: Deps) -> int:
    manifest = _read_json(Path(a.manifest), [])
    counts = {"removed": 0, "changed": 0, "missing": 0}
    kept = []
    for m in manifest:
        result = bars_write.remove(store, uid, m["tradeId"], m["summary"], deps.clock)
        counts[result] += 1
        if result == "changed":
            kept.append(m)
    # 外した取引は manifest から除く（readback・もう一度の detach の対象にしない）
    _write_json(Path(a.manifest), kept)
    deps.out(f"外した {counts['removed']} 件・要約が違うので触らない {counts['changed']} 件・"
             f"取引が無い {counts['missing']} 件")  # fmt: skip
    return 0


def _jst_ms(day: str) -> int:
    try:
        return int(datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=JST).timestamp() * 1000)
    except ValueError:
        raise Usage("日付は YYYY-MM-DD") from None


def cmd_export(a, store, uid, deps: Deps) -> int:
    d = _workdir(a.dir)
    lo, hi = _jst_ms(a.exit_from), _jst_ms(a.exit_to)
    if not lo < hi:
        raise Usage("--exit-from ＜ --exit-to")
    trades, instruments = _trades_and_instruments(store, uid)
    picked = {tid: doc for tid, doc in trades if (doc.get("record") or {}).get("pendingReview") is True
              and lo <= ((doc.get("record") or {}).get("exit") or {}).get("time", -1) < hi}  # fmt: skip
    inst_ids = {(doc.get("record") or {}).get("instrumentId") for doc in picked.values()}
    user = store._db().collection("users").document(uid)
    accounts = {s.id: s.to_dict() for s in user.collection("accounts").stream()}
    settings = user.collection("settings").document("current").get()
    picked_instruments = {i: instruments[i] for i in inst_ids if i in instruments}
    _write_json(d / SOURCE_FILE, {"trades": picked, "instruments": picked_instruments, "accounts": accounts,
                                  "settings": settings.to_dict() if settings.exists else None})  # fmt: skip
    deps.out(f"写した: 振り返り待ち {len(picked)} 件・銘柄 {len(inst_ids)} 個・口座 {len(accounts)} 個")
    return 0


def cmd_import(a, store, uid, deps: Deps) -> int:
    d = Path(a.dir)
    src = _read_json(d / SOURCE_FILE)
    if src is None:
        raise Usage(f"{SOURCE_FILE} が無い（先に export-source）")
    user = store._db().collection("users").document(uid)
    user.set({}, merge=True)
    for name in ("trades", "instruments", "accounts"):
        for i, doc in (src.get(name) or {}).items():
            user.collection(name).document(i).set(doc)
    if src.get("settings") is not None:
        user.collection("settings").document("current").set(src["settings"])
    deps.out(f"入れた: 取引 {len(src.get('trades') or {})} 件・銘柄 {len(src.get('instruments') or {})} 個・"
             f"口座 {len(src.get('accounts') or {})} 個")  # fmt: skip
    return 0


# ── 入口 ──


def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="python -m loss_note_api.bars_attach")
    sub = p.add_subparsers(dest="mode", required=True)

    def mode(name: str):
        s = sub.add_parser(name)
        s.add_argument("--target", required=True, choices=("emulator", "prod"))
        s.add_argument("--dir", required=True)
        s.add_argument("--uid", help="emulator だけ（必須）")
        return s

    mode("check-uid")
    s = mode("plan")
    s.add_argument("--table")
    s.add_argument("--replace", nargs="*")
    s = mode("ingest")
    s.add_argument("--reuse")
    s.add_argument("files", nargs="*")
    s = mode("attach")
    s.add_argument("--table")
    s.add_argument("--dry-run", action="store_true")
    s.add_argument("--replace", nargs="*")
    mode("readback")
    s = mode("detach")
    s.add_argument("--manifest", required=True)
    s = mode("export-source")
    s.add_argument("--exit-from", required=True)
    s.add_argument("--exit-to", required=True)
    mode("import-source")
    return p


def _check_env(a, env: Mapping[str, str]) -> str:
    project = env.get(PROJECT_VAR, "")
    if a.mode == "import-source" and a.target != "emulator":
        raise Usage("import-source は emulator だけ")
    if a.mode in ("export-source", "check-uid") and a.target != "prod":
        raise Usage(f"{a.mode} は prod だけ")
    if a.target == "prod":
        if env.get(FIRESTORE_EMULATOR):
            raise Usage(f"prod なのに {FIRESTORE_EMULATOR} がある")
        if not project or project.startswith(EMULATOR_PREFIX):
            raise Usage(f"prod の {PROJECT_VAR} が無いか、エミュレーターの形")
        if a.uid:
            raise Usage("prod では --uid を受け付けない（許可リストから検算する）")
    else:
        if not env.get(FIRESTORE_EMULATOR):
            raise Usage(f"emulator なのに {FIRESTORE_EMULATOR} が無い")
        if not project.startswith(EMULATOR_PREFIX):
            raise Usage(f"emulator の {PROJECT_VAR} は {EMULATOR_PREFIX} で始める")
        if not a.uid or "/" in a.uid:
            raise Usage("emulator では --uid が要る")
    return project


def main(argv: list[str], env: Mapping[str, str], deps: Deps | None = None) -> int:
    deps = deps or Deps()
    try:
        a = _parser().parse_args(argv)
    except SystemExit as e:
        return 2 if e.code else 0
    try:
        project = _check_env(a, env)
        if a.mode == "ingest":
            return cmd_ingest(a, deps)
        store = (deps.make_store or _default_store)(a.target, project)
        if a.target == "prod":
            uid = (deps.prod_uid or _prod_uid)(store, project)
            if a.mode == "check-uid":
                deps.out("利用者の検算: 許可リストのメール 1 件・Authentication の利用者 1 人（確かめ済み）・"
                         "users の下 1 人で一致")
                return 0
        else:
            uid = a.uid
        run = {"plan": cmd_plan, "attach": cmd_attach, "readback": cmd_readback, "detach": cmd_detach,
               "export-source": cmd_export, "import-source": cmd_import}[a.mode]  # fmt: skip
        return run(a, store, uid, deps)
    except Usage as e:
        deps.out(f"止めた: {e}")
        return 2
    except Stop as e:
        deps.out(f"止めた: {e}")
        return 3
    except StoreUnavailable:
        deps.out("止めた: 保存先が使えない")
        return 5
    except Exception as e:
        # Google の例外（トークン切れの Unauthenticated・PermissionDenied など）やファイルの例外の文言には、文書のパス
        # （uid）・プロジェクト ID・ファイルのパスが入りうる。型の名前だけを出す（トレースバックを出さない）
        deps.out(f"止めた: {type(e).__name__}（文言は出さない）")
        return 5 if _is_google_error(e) else 1


def _is_google_error(e: Exception) -> bool:
    mod = type(e).__module__ or ""
    return mod.startswith(("google.api_core", "google.auth", "google.cloud"))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:], os.environ))
