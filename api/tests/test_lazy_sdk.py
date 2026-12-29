"""重い SDK の遅れた読み込みが、同時の要求で行き詰まらない（Issue #442）。値はすべて架空。ネットワークには出ない"""

import ast
import subprocess
import sys
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src" / "loss_note_api"

# 新しいプロセスで、行き詰まりの順をわざと作る: 1 本目が親パッケージ google.cloud.firestore_v1 の import の鍵を
# 持った所で止まり、その間に 2 本目が FieldFilter を使う読み（base_query）を始める。直接 import していると
# _DeadlockError になる（待ちが足りないときは見逃すだけで、直した後のコードが落ちることは無い）
RACE = """
import sys, threading, time
from unittest.mock import MagicMock
from loss_note_api.store import FirestoreStore

PARENT = "google.cloud.firestore_v1"
assert PARENT not in sys.modules
parent_held, second_started = threading.Event(), threading.Event()

class Pause:
    def find_spec(self, name, path=None, target=None):
        if name == PARENT and not parent_held.is_set():
            parent_held.set()
            second_started.wait(10)
            time.sleep(0.5)  # 2 本目が鍵を待つ所まで進む時間
        return None

sys.meta_path.insert(0, Pause())
store = FirestoreStore("demo-loss-note", client=MagicMock())
failed = []

def call(read):
    try:
        read()
    except BaseException as e:
        failed.append(type(e).__name__)

def second():
    parent_held.wait(10)
    second_started.set()
    call(lambda: store.list_pending_trades("u1", 10))

threads = [threading.Thread(target=call, args=(lambda: store.list_position_groups("u1", 5),)),
           threading.Thread(target=second)]
for t in threads: t.start()
for t in threads: t.join(30)
assert parent_held.is_set() and not any(t.is_alive() for t in threads)
print("failed:", failed)
sys.exit(1 if failed else 0)
"""


def test_concurrent_first_reads_do_not_deadlock_on_import():
    res = subprocess.run([sys.executable, "-c", RACE], capture_output=True, text=True, timeout=90)
    assert res.returncode == 0, res.stdout + res.stderr


def test_sdks_are_imported_only_through_the_lock():
    # 関数の中の直接の import が 1 つでも戻ると、鍵の外で取り合う。管理用の道具 bars_attach（1 本のスレッド）は対象外
    found = []
    for path in sorted(SRC.glob("*.py")):
        if path.name == "lazy_sdk.py":
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                names = [a.name for a in node.names]
            elif isinstance(node, ast.ImportFrom):
                names = [f"{node.module}.{a.name}" for a in node.names]
            else:
                continue
            found += [f"{path.name}:{node.lineno} {n}" for n in names
                      if n.startswith(("google.cloud", "google.api_core", "claude_agent_sdk"))]
    assert found == []


def test_app_import_does_not_load_the_sdks():
    # 起動の段で読み込むと、眠っていたインスタンスの最初の HTML が遅れる（#60）
    code = ("import sys, loss_note_api.app; "
            "sys.exit(any(m in sys.modules for m in ('google.cloud.firestore_v1', 'claude_agent_sdk')))")
    assert subprocess.run([sys.executable, "-c", code], timeout=90).returncode == 0
