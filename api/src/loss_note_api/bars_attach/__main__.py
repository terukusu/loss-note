"""足を付ける道具の CLI（#366・ADR-0035）。手順は ``.claude/skills/attach-bars/SKILL.md``。

    python -m loss_note_api.bars_attach <mode> --target emulator|prod --dir <作業ディレクトリ> [...]

モード:
- ``check-uid``（prod・読むだけ）: 書く先の利用者の検算だけ（``identity.resolve_uid``）
- ``plan``（読むだけ）: 対象・対象外の数・記号の決まらない銘柄（``unmapped.json``）・取得の頼み（``requests.json``）
- 依頼の取引（#404 の PR-C・C122）: 足の依頼の印のある取引は答えのある取引も対象（頼みは依頼の取引の組が先）。
  付けられなかった依頼（理由のある印）は ``--retry-failed``（plan と attach の両方に付ける）のときだけ対象。attach は
  依頼の取引が付かなければ理由を印に書く（dry-run では書かない）。依頼の無い回の出力の行は今までと同じ
- ``ingest <応答のファイル>…``（読むだけ）: Claude Code が保存した ``get-ohlcv`` の応答（``~/.claude/projects/*/…/
  tool-results/`` の下だけ）を ``raw/`` に写し、取った時刻（元のファイルの更新時刻）と一緒に ``pages.json`` に残す。
  頼んだ記号・時間足と合わない応答は読まない。``--reuse <前の作業ディレクトリ>`` で前の回の ``raw/`` を使い回す
- ``--cache <置き場>``（plan・ingest・attach。#410・C119）: 作業ディレクトリをまたぐ足の置き場。ingest は頼みと
  照らせた成功の応答を置き場にも写し（``raw/<sha256>.json`` と目録 ``pages.json``。頼んだ窓と取った時刻を持つ。
  取引・利用者・target は持たない）、plan・attach は作業ディレクトリの応答と置き場の応答を合わせて判定する。
  目録が読めなければ何も書かずに止める（exit 2）。読めない応答は読み飛ばして件数だけを出す
- ``attach [--dry-run] [--replace <取引の ID>…]``: 判定して書く（``manifest.json`` に書いた取引と要約）
- ``readback``（読むだけ）: manifest の取引の要約と足の文書を読み戻して数える（付けた取引に依頼の印が無いことも見る）
- ``detach --manifest <manifest.json>``（書く）: manifest の取引だけ、足の文書を消し要約を外す（要約が違えば触らない）。
  付ける前に依頼の印があった取引（manifest の行の ``request``）は依頼の印を戻す（理由は戻さない。#404 の PR-C）
- ``export-source --exit-from <YYYY-MM-DD> --exit-to <YYYY-MM-DD>``（prod・読むだけ）: リハーサル用に、
  決済の日（日本時間）が範囲の振り返り待ちと、依頼の印のある取引（決済の日・理由によらない。#404 の PR-C）と、
  銘柄・口座・設定を ``source.json`` に写す
- ``fill-underlying [--dry-run]``（書く。#459・C139）: 足の付いている日経 225 のオプションの振り返り待ちの、空の
  原資産の価格を保存済みの足の値で入れる（足は取りに行かない）。何度流しても同じ結果。入れた取引と欄の名前は
  ``fill-underlying.json`` に足し合わせる（価格は書かない）。``--undo`` = その記録の取引で、入れた値のままの欄だけを
  空に戻す（足は残す）
- ``import-source``（emulator だけ・書く）: ``source.json`` を同じ ID でエミュレーターの利用者に入れる

画面に出すのは件数だけ（メール・uid・プロジェクト ID・トークン・価格を出さない）。明細は作業ディレクトリの JSON にだけ。
終了コード: 0 = 済み / 2 = 使い方・環境の誤りで止めた / 3 = 利用者の検算で止めた / 4 = 和の検算（全体・依頼）が
合わない / 5 = 保存先が使えない・Google の API の誤り（書いた分は manifest に残る）/
1 = そのほかの例外（型の名前だけを出す）
"""

import argparse
import fcntl
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from loss_note_api import bar_frames, bars, bars_request, bars_write, underlying_prices
from loss_note_api.bars_attach import attach, coverage, ohlcv, plan
from loss_note_api.bars_attach.identity import Stop, resolve_uid
from loss_note_api.bars_attach.symbols import JST
from loss_note_api.runtime import FIRESTORE_EMULATOR
from loss_note_api.store import StoreUnavailable

ALLOWLIST_SECRET = "loss-note-allowed-emails"
PROJECT_VAR = "GOOGLE_CLOUD_PROJECT"
EMULATOR_PREFIX = "demo-"
MAX_RESPONSE_BYTES = 32 * 1024 * 1024
SOURCE_FILE = "source.json"
CACHE_INDEX = "pages.json"
CACHE_LOCK = ".lock"
_SHA = re.compile(r"[0-9a-f]{64}")
CACHE_BROKEN = "置き場の目録が読めない（置き場を別の名前に移せば空から始まる）"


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
    window = {"date_from": entry.get("dateFrom"), "date_to": entry.get("dateTo")}
    parsed = ohlcv.parse_response(obj)
    if isinstance(parsed, ohlcv.Failure):
        if parsed.symbol is None or parsed.timeframe is None:
            return None
        return plan.Page(parsed.symbol, parsed.timeframe, entry["fetchedAt"], [], False, None, None, failed=True,
                         **window)  # fmt: skip
    return plan.Page(parsed.symbol, parsed.timeframe, entry["fetchedAt"], parsed.rows, parsed.has_more,
                     parsed.next_date_to, parsed.currency, **window)  # fmt: skip


def _load_entries(d: Path, windows: bool = True) -> list[tuple[str, plan.Page]]:
    """windows = 頼んだ窓を読む（置き場を渡さない回は読まない = 窓の無い応答の今までの読み。#410）"""
    out = []
    for entry in _read_json(d / "pages.json", []):
        if not windows:
            entry = {k: v for k, v in entry.items() if k not in ("dateFrom", "dateTo")}
        page = _page_of(entry, _read_json(d / "raw" / entry["file"]))
        if page is not None:
            out.append((entry["sha256"], page))
    return out


# ── 足の置き場（#410・C119。相場のデータだけ = 取引・利用者・target を持たない）──


@dataclass
class Cache:
    pages: list[tuple[str, plan.Page]]  # (sha256, 応答)
    unreadable: int  # ファイルが無い・ハッシュが違う・読めない・失敗の応答


def _index_row_ok(e) -> bool:
    # 置き場の応答は窓のある応答だけ（窓が無いと −∞〜+∞ を覆う今までの読みになるので、無い行は壊れとみなす）
    return (isinstance(e, dict) and isinstance(e.get("sha256"), str) and _SHA.fullmatch(e["sha256"]) is not None
            and e.get("file") == e["sha256"] + ".json" and type(e.get("fetchedAt")) is int
            and isinstance(e.get("symbol"), str) and isinstance(e.get("timeframe"), str)
            and all(coverage.day_ms(e.get(k)) is not None for k in ("dateFrom", "dateTo")))  # fmt: skip


def _cache_index(c: Path) -> list[dict]:
    """置き場の目録（無ければ空）。JSON でない・配列でない・行の形が違う → Usage（何も書かずに止める）"""
    p = c / CACHE_INDEX
    if not p.exists():
        return []
    try:
        value = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise Usage(CACHE_BROKEN) from None
    if not isinstance(value, list) or not all(_index_row_ok(e) for e in value):
        raise Usage(CACHE_BROKEN)
    return value


def load_cache(path: str | None) -> Cache | None:
    if not path:
        return None
    c = Path(path)
    out: list[tuple[str, plan.Page]] = []
    seen: set[str] = set()
    bad = 0
    for e in _cache_index(c):
        if e["sha256"] in seen:
            continue
        try:
            raw = (c / "raw" / e["file"]).read_bytes()
            obj = json.loads(raw) if hashlib.sha256(raw).hexdigest() == e["sha256"] else None
        except (OSError, ValueError):
            obj = None
        page = _page_of(e, obj) if obj is not None else None
        if page is None or page.failed:
            bad += 1
            continue
        seen.add(e["sha256"])
        out.append((e["sha256"], page))
    return Cache(out, bad)


def _all_pages(d: Path, cache: Cache | None) -> tuple[list[plan.Page], int]:
    """作業ディレクトリの応答 + 置き場の応答（sha256 で重ねない）。戻り値 (応答, 作業ディレクトリの応答の数)。
    置き場を渡さない回は、作業ディレクトリの応答の窓も読まない（今までと同じ判定。#410）"""
    own = _load_entries(d, windows=cache is not None)
    shas = {s for s, _ in own}
    extra = [p for s, p in (cache.pages if cache else []) if s not in shas]
    return [p for _, p in own] + extra, len(own)


def _print_cache(deps: Deps, cache: Cache | None, groups: dict) -> None:
    dropped = sum(g.dropped for g in groups.values())
    if cache is not None:
        deps.out(f"置き場の応答 {len(cache.pages)} 件・食い違った応答 {dropped} 件（使わない）・"
                 f"読めない置き場の応答 {cache.unreadable} 件")  # fmt: skip
    elif dropped:
        deps.out(f"食い違った応答 {dropped} 件（使わない）")


def _cache_dir(path: str) -> Path:
    c = Path(path)
    c.mkdir(parents=True, exist_ok=True)
    os.chmod(c, 0o700)
    (c / "raw").mkdir(exist_ok=True)
    os.chmod(c / "raw", 0o700)
    return c


def _write_index(c: Path, index: list[dict]) -> None:
    tmp = c / (CACHE_INDEX + ".tmp")
    _write_json(tmp, index)
    os.replace(tmp, c / CACHE_INDEX)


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
    cache = load_cache(a.cache)  # 目録が読めなければ何も書かずに止める
    d = _workdir(a.dir)
    table = _load_table(a.table)
    trades, instruments = _trades_and_instruments(store, uid)
    found = plan.targets(trades, frozenset(a.replace or ()), a.retry_failed)
    pages, own = _all_pages(d, cache)
    groups = plan.build_groups(pages, conflicts=cache is not None)
    history = _read_json(d / "page-history.json", [])
    # ページが進まないかは作業ディレクトリの応答の数で見る（置き場の応答は数えない）
    stuck = plan.stuck_of(history, own)
    # 決済の足が確定していない取引を wait にするのは置き場を渡す回だけ（渡さない回は今までどおり）
    now = deps.clock() if cache is not None else None
    res = {tid: plan.resolve(doc, instruments.get((doc.get("record") or {}).get("instrumentId") or ""), table, groups,
                             stuck, now) for tid, doc in found.items}  # fmt: skip
    reqs = plan.requests(found.items, res, found.requests)
    _write_json(d / "page-history.json", plan.page_history(history, res, own, reqs))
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
    if found.requested or found.failed:
        deps.out(_plan_requests_line(found))
    deps.out("状態: " + "・".join(f"{k} {v}" for k, v in sorted(status.items())))
    deps.out(f"記号が決まらない銘柄 {len(unmapped)} 個（unmapped.json）・取得の頼み {len(reqs)} 件（requests.json）")
    _print_cache(deps, cache, groups)
    if stuck:
        deps.out(f"ページが進まない頼み {len(stuck)} 件（古い側が尽きたとみなした）")
    return 0


def _plan_requests_line(found: plan.Targets) -> str:
    """依頼の行（件数だけ。#404 の PR-C）"""
    retried = f"（うち前回付けられなかった依頼 {found.retried} 件）" if found.retried else ""
    failed = f"・付けられなかった依頼 {found.failed} 件（--retry-failed で対象）" if found.failed else ""
    return f"依頼: 対象のうち {found.requested} 件{retried}{failed}"


def cmd_ingest(a, deps: Deps) -> int:
    if not a.cache:
        return _ingest(a, deps, None, None)
    if Path(a.cache).exists():
        _cache_index(Path(a.cache))  # 目録が読めなければ、置き場にも触る前に止める（ロックの後にもう一度読む）
    c = _cache_dir(a.cache)
    # 同時の ingest（リハーサルと本番を並べる）で目録の更新が消えないように、目録の読みから書きまでを 1 本にする
    with open(c / CACHE_LOCK, "a") as lock:
        os.chmod(c / CACHE_LOCK, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            return _ingest(a, deps, c, _cache_index(c))
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def _ingest(a, deps: Deps, cache: Path | None, index: list[dict] | None) -> int:
    reqs = _read_json(Path(a.dir) / "requests.json")
    if reqs is None and not a.reuse:
        raise Usage("requests.json が無い（先に plan）")
    d = _workdir(a.dir)
    wanted = {plan.group_key(r["symbol"], r["timeframe"]): r for r in reqs or []}
    pages = _read_json(d / "pages.json", [])
    by_sha = {p["sha256"]: p for p in pages}
    cached = {e["sha256"] for e in index or []}
    added = refused = stored = 0

    def to_cache(raw: bytes, entry: dict, page: plan.Page) -> None:
        # 置き場に入れるのは、頼みと照らせた（窓が分かる）成功の応答だけ（#410・C119 の R1）
        nonlocal stored
        if cache is None or index is None or page.failed or entry["sha256"] in cached:
            return
        lo, hi = coverage.day_ms(entry.get("dateFrom")), coverage.day_ms(entry.get("dateTo"))
        if lo is None or hi is None:
            return
        # 頼んだ窓（date_from の 0 時 〜 date_to の翌日 0 時）の外の足があれば、別の頼みの応答の取り違えとみなして
        # 置き場に入れない（作業ディレクトリには今どおり入る）
        if page.rows[0]["time"] < lo or page.rows[-1]["time"] >= hi + coverage.DAY_MS:
            return
        name = entry["sha256"] + ".json"
        (cache / "raw" / name).write_bytes(raw)
        os.chmod(cache / "raw" / name, 0o600)
        index.append({"file": name, "sha256": entry["sha256"], "fetchedAt": entry["fetchedAt"],
                      "symbol": page.symbol, "timeframe": page.timeframe, "bars": len(page.rows),
                      "hasMore": page.has_more, "nextDateTo": page.next_date_to, "dateFrom": entry["dateFrom"],
                      "dateTo": entry["dateTo"]})  # fmt: skip
        cached.add(entry["sha256"])
        stored += 1

    def add(raw: bytes, fetched_at: int, check: bool) -> bool:
        nonlocal added
        digest = hashlib.sha256(raw).hexdigest()
        try:
            obj = json.loads(raw)
        except ValueError:
            return False
        if digest in by_sha:
            old = by_sha[digest]
            page = _page_of(old, obj)
            if page is not None:
                to_cache(raw, old, page)
            return True
        entry = {"file": f"{len(pages) + 1:04d}.json", "sha256": digest, "fetchedAt": fetched_at}
        page = _page_of(entry, obj)
        if page is None or (check and plan.group_key(page.symbol, page.timeframe) not in wanted):
            return False
        (d / "raw" / entry["file"]).write_bytes(raw)
        os.chmod(d / "raw" / entry["file"], 0o600)
        entry.update({"symbol": page.symbol, "timeframe": page.timeframe, "bars": len(page.rows),
                      "hasMore": page.has_more, "failed": page.failed})  # fmt: skip
        if check:
            # 頼んだ窓（plan の判定が覆う範囲を見るのに使う。--reuse の応答は窓が分からないので持たない）
            req = wanted[plan.group_key(page.symbol, page.timeframe)]
            entry.update({"dateFrom": req.get("date_from"), "dateTo": req.get("date_to")})
        pages.append(entry)
        by_sha[digest] = entry
        added += 1
        to_cache(raw, entry, page)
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
    if cache is not None and index is not None:
        if stored:
            _write_index(cache, index)
        deps.out(f"置き場に足した応答 {stored} 件・置き場の合計 {len(index)} 件")
    return 0


def _requests_line(report: dict, dry_run: bool) -> str | None:
    """依頼の行（件数だけ。依頼の対象も理由のある依頼の対象外も 0 なら出さない = 今までと同じ行。#404 の PR-C）"""
    r = report["requests"]
    if not r["targets"] and not r["failedExcluded"]:
        return None
    marked = "・".join(f"{k} {v}" for k, v in r["marked"].items())
    verb = "書く" if dry_run else "書いた"
    retried = f"（うち前回付けられなかった依頼 {r['retried']} 件）" if r["retried"] else ""
    n = r["failedExcluded"]
    failed = f"・付けられなかった依頼 {n} 件は対象外（--retry-failed で対象）" if n else ""
    total = sum(r["marked"].values())
    return (f"依頼: 対象 {r['targets']} 件{retried}・付ける {r['attached']} 件・理由を{verb} {total} 件"
            f"（{marked}）・書かない {r['unmarked']} 件・検算 {'合う' if r['sumOk'] else '合わない'}{failed}")


def _print_report(deps: Deps, report: dict, dry_run: bool) -> None:
    head = "dry-run" if dry_run else "書いた"
    # 依頼の行は今の 2 行の前に置く（最後の 2 行の位置を変えない）
    if (line := _requests_line(report, dry_run)) is not None:
        deps.out(line)
    reasons = "・".join(f"{k} {v}" for k, v in report["reasons"].items())
    # 照らした点が 0 = 通貨のほかは照らさずに付ける取引（#393・C118）
    deps.out(f"{head}: 対象 {report['targets']} 件・付ける {report['attached']} 件・付けない（{reasons}）"
             f"・うち照らした点が 0 の取引 {report.get('unchecked', 0)} 件")  # fmt: skip
    tfs = "・".join(f"{k} {v}" for k, v in report["timeframes"].items()) or "なし"
    deps.out(f"時間足: {tfs}・和の検算 {'合う' if report['sumOk'] else '合わない'}")


def merge_manifest(old: list[dict], new: list[dict]) -> list[dict]:
    """同じ取引の行は新しい書き込みの行で置き換える（付け直し = --replace）。古い行の付ける前の依頼の印（``request``）は
    新しい行に無ければ引き継ぐ（付け直した後の detach でも依頼の印が戻る。#404 の PR-C）"""
    prev = {m["tradeId"]: m for m in old}
    rows = []
    for m in new:
        before = prev.get(m["tradeId"]) or {}
        rows.append({**m, "request": before["request"]} if "request" in before and "request" not in m else m)
    ids = {m["tradeId"] for m in new}
    return [m for m in old if m["tradeId"] not in ids] + rows


def cmd_attach(a, store, uid, deps: Deps) -> int:
    cache = load_cache(a.cache)  # 目録が読めなければ何も書かずに止める
    d = _workdir(a.dir)
    table = _load_table(a.table)
    trades, instruments = _trades_and_instruments(store, uid)
    found = plan.targets(trades, frozenset(a.replace or ()), a.retry_failed)
    pages, own = _all_pages(d, cache)
    groups = plan.build_groups(pages, conflicts=cache is not None)
    stuck = plan.stuck_of(_read_json(d / "page-history.json", []), own)
    manifest = _read_json(d / "manifest.json", [])
    _print_cache(deps, cache, groups)
    try:
        report, written = attach.attach_all(store, uid, found, instruments, groups, table, deps.clock,
                                            dry_run=a.dry_run, replace=frozenset(a.replace or ()),
                                            stuck=stuck, retry_failed=a.retry_failed,
                                            now=deps.clock() if cache is not None else None)  # fmt: skip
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
    return 0 if out["sumOk"] and out["requests"]["sumOk"] else 4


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
            # 付けた取引の依頼の印は同じ書き込みで消える（#404 の PR-C）
            good = (len(rows) == summary["count"] and rows[0]["time"] == summary["firstTime"]
                    and rows[-1]["time"] == summary["lastTime"]
                    and resp["timeframe"] == summary["timeframe"]
                    and bars_request.KEY not in doc)  # fmt: skip
        ok, bad = (ok + 1, bad) if good else (ok, bad + 1)
    deps.out(f"読み戻し: manifest {len(manifest)} 件・合う {ok} 件・合わない {bad} 件")
    return 0 if bad == 0 else 4


def cmd_detach(a, store, uid, deps: Deps) -> int:
    manifest = _read_json(Path(a.manifest), [])
    counts = {"removed": 0, "changed": 0, "missing": 0}
    restored = unreadable = 0
    kept = []
    for m in manifest:
        # 付ける前に依頼の印があった取引は、外すときに印（理由なし）を戻す（#404 の PR-C。前の manifest は今と同じ）
        req = m.get("request")
        restore = req if isinstance(req, dict) and type(req.get("requestedAt")) is int else None
        unreadable += "request" in m and restore is None
        result = bars_write.remove(store, uid, m["tradeId"], m["summary"], deps.clock, restore)
        counts[result] += 1
        restored += result == "removed" and restore is not None
        if result == "changed":
            kept.append(m)
    # 外した取引は manifest から除く（readback・もう一度の detach の対象にしない）
    _write_json(Path(a.manifest), kept)
    deps.out(f"外した {counts['removed']} 件・要約が違うので触らない {counts['changed']} 件・"
             f"取引が無い {counts['missing']} 件")  # fmt: skip
    if restored:
        deps.out(f"依頼の印を戻した {restored} 件（次の回にまた対象）")
    if unreadable:
        deps.out(f"依頼の時刻が読めない manifest の行 {unreadable} 件（印は戻さない）")
    return 0


def _jst_ms(day: str) -> int:
    try:
        return int(datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=JST).timestamp() * 1000)
    except ValueError:
        raise Usage("日付は YYYY-MM-DD") from None


def source_trades(trades: list[tuple[str, dict]], lo: int, hi: int) -> tuple[dict[str, dict], int]:
    """リハーサルに写す取引: 決済の日が範囲の振り返り待ち ∪ 依頼の印のある取引（理由の有無・決済の日によらない。
    #404 の PR-C）。戻り値 (ID → 文書, うち依頼の印のある件数)"""
    picked = {}
    for tid, doc in trades:
        record = doc.get("record") or {}
        exit_time = (record.get("exit") or {}).get("time", -1)
        in_range = record.get("pendingReview") is True and isinstance(exit_time, int) and lo <= exit_time < hi
        if in_range or bars_request.kind_of(doc) is not None:
            picked[tid] = doc
    return picked, sum(1 for doc in picked.values() if bars_request.kind_of(doc) is not None)


def cmd_export(a, store, uid, deps: Deps) -> int:
    d = _workdir(a.dir)
    lo, hi = _jst_ms(a.exit_from), _jst_ms(a.exit_to)
    if not lo < hi:
        raise Usage("--exit-from ＜ --exit-to")
    trades, instruments = _trades_and_instruments(store, uid)
    picked, asked = source_trades(trades, lo, hi)
    inst_ids = {(doc.get("record") or {}).get("instrumentId") for doc in picked.values()}
    user = store._db().collection("users").document(uid)
    accounts = {s.id: s.to_dict() for s in user.collection("accounts").stream()}
    settings = user.collection("settings").document("current").get()
    picked_instruments = {i: instruments[i] for i in inst_ids if i in instruments}
    _write_json(d / SOURCE_FILE, {"trades": picked, "instruments": picked_instruments, "accounts": accounts,
                                  "settings": settings.to_dict() if settings.exists else None})  # fmt: skip
    pending = sum(1 for doc in picked.values() if (doc.get("record") or {}).get("pendingReview") is True)
    # 依頼の無い回は今までと同じ行（振り返り待ちには印のある振り返り待ちも数える）
    head = f"振り返り待ち {pending} 件" + (f"・依頼 {asked} 件（うち振り返り待ちでない {len(picked) - pending} 件）"
                                       if asked else "")  # fmt: skip
    deps.out(f"写した: {head}・銘柄 {len(inst_ids)} 個・口座 {len(accounts)} 個")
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


def _write_fills(path: Path, record: dict[str, list[str]]) -> None:
    _write_json(path, [{"tradeId": t, "fields": f} for t, f in record.items()])


def _undo_fill(a, store, uid, deps: Deps, path: Path) -> int:
    """入れた値の切り戻し: 記録にある取引の、入れた値のままの欄だけを空に戻す（足は残す）"""
    record = {m["tradeId"]: m["fields"] for m in _read_json(path, [])}
    counts = {"unfilled": 0, "kept": 0, "missing": 0}
    for tid, names in list(record.items()):
        if a.dry_run:
            doc = store.get_trade(uid, tid)
            same = doc is not None and underlying_prices.unfill(doc, tuple(names)) is doc
            result = "missing" if doc is None else "kept" if same else "unfilled"
        else:
            result = bars_write.unfill_prices(store, uid, tid, tuple(names), deps.clock)
            if result == "unfilled":
                del record[tid]
                _write_fills(path, record)
        counts[result] += 1
    deps.out(f"{'空に戻す（試し）' if a.dry_run else '空に戻した'} {counts['unfilled']} 件・"
             f"そのまま（変えた・答えあり） {counts['kept']} 件・取引が無い {counts['missing']} 件")  # fmt: skip
    return 0


def cmd_fill_underlying(a, store, uid, deps: Deps) -> int:
    """足の付いている振り返り待ちに原資産の価格を入れる（#459・C139）。入れた取引と欄は ``fill-underlying.json`` に足し
    合わせる（書き込みの前に 1 件ずつ残すので、途中で止まっても記録に漏れが無い）"""
    d = _workdir(a.dir)
    path = d / "fill-underlying.json"
    if a.undo:
        return _undo_fill(a, store, uid, deps, path)
    record = {m["tradeId"]: m["fields"] for m in _read_json(path, [])}
    counts = {"filled": 0, "changed": 0, "missing": 0}
    targets = same = unreadable = 0
    fields = {"entry": 0, "exit": 0}
    written = []
    for tid, doc in store.list_trades(uid):
        if not doc.get(bars.KEY) or not underlying_prices.is_target(doc.get("record") or {}):
            continue
        saved = [store.get_bars(uid, tid), *(store.get_bar_frame(uid, tid, tf) for tf in
                                             bar_frames.saved_timeframes(doc))]  # fmt: skip
        try:
            values = [bars.bars_response(x) for x in saved if x is not None]
        except bars.UnknownBarsVersion:
            unreadable += 1
            continue
        if not any(underlying_prices.is_index_symbol(v["symbol"]) for v in values):
            continue
        targets += 1
        new = underlying_prices.fill(doc, values, refine=True)
        if new is doc:
            same += 1
            continue
        before, after = underlying_prices.marks_of(doc), underlying_prices.marks_of(new)
        names = [f for f in fields if after.get(f) != before.get(f)]
        result = "filled"
        if not a.dry_run:
            _write_fills(path, record | {tid: sorted({*record.get(tid, ()), *names})})
            result = bars_write.fill_prices(store, uid, tid, doc, values, deps.clock)
            if result == "filled":
                record[tid] = sorted({*record.get(tid, ()), *names})
            else:
                _write_fills(path, record)
        counts[result] += 1
        if result == "filled":
            written.append({"tradeId": tid, "fields": names})
            for f in names:
                fields[f] += 1
    if a.dry_run:
        _write_json(d / "fill-underlying-dry-run.json", written)
    head = "入れる（試し）" if a.dry_run else "入れた"
    deps.out(f"対象 {targets} 件・{head} {counts['filled']} 件（イン {fields['entry']} 欄・決済 {fields['exit']} 欄）・"
             f"変わらない {same} 件")  # fmt: skip
    if counts["changed"] or counts["missing"] or unreadable:
        deps.out(f"読んだ後に変わった {counts['changed']} 件・取引が無い {counts['missing']} 件・"
                 f"足の版を読めない {unreadable} 件")  # fmt: skip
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
    s.add_argument("--cache")
    s.add_argument("--retry-failed", action="store_true", help="前回付けられなかった依頼も対象にする")
    s = mode("ingest")
    s.add_argument("--reuse")
    s.add_argument("--cache")
    s.add_argument("files", nargs="*")
    s = mode("attach")
    s.add_argument("--table")
    s.add_argument("--cache")
    s.add_argument("--dry-run", action="store_true")
    s.add_argument("--replace", nargs="*")
    s.add_argument("--retry-failed", action="store_true", help="前回付けられなかった依頼も対象にする")
    mode("readback")
    s = mode("detach")
    s.add_argument("--manifest", required=True)
    s = mode("export-source")
    s.add_argument("--exit-from", required=True)
    s.add_argument("--exit-to", required=True)
    s = mode("fill-underlying")
    s.add_argument("--dry-run", action="store_true")
    s.add_argument("--undo", action="store_true")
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
               "export-source": cmd_export, "import-source": cmd_import,
               "fill-underlying": cmd_fill_underlying}[a.mode]  # fmt: skip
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
