"""会話（AI チャット）の評価の実行（Issue #304 の AC-10・AC-11。``python -m statement_eval eval-chat``）。

API と同じものを使う: 指示 ``statement_read.chat_prompt.system_prompt``（目次つき）・文脈の包み ``context_block``・
文書の索引と read_doc ``statement_read.chat_docs``（リポジトリの ``docs/user-guide``）・送り口
``statement_read.chat.ChatSender``（子の環境・会話を保存しない指定・組み込みのツールなし・締め切りは API と同じ）・
モデル・effort・最大出力・turn ``statement_read.app_settings`` の会話の値。1 問 = 新しい会話の 1 発言。

出すのは件数・合格の数・種類ごとの合格・落ちた検査の数・問ごとの合否と落ちた検査の名前・秒数・費用だけ（答えの本文・
資格情報の値は出さない）。答えの全文は ``--answers-out``（``data/local/`` の下だけ）を渡したときだけ書く。
費用は ``--max-usd`` を超えたら残りの問を送らずに止める。
"""

import json
import time
from collections import Counter
from collections.abc import Callable
from pathlib import Path

from statement_read import app_settings, chat_docs, chat_prompt, pricing
from statement_read.values import Usage

from . import chat_score
from .chat_cases import CASES, KINDS, ChatCase

REPO_ROOT = Path(__file__).resolve().parents[4]
DOCS_DIR = REPO_ROOT / "docs" / "user-guide"
DEFAULT_MAX_USD = 3.0


def default_sender_factory(credential: str, secret, system: str, docs: chat_docs.Docs, tmp_parent: str | None):
    from statement_read.chat import ChatSender

    return ChatSender(credential, secret, model=app_settings.APP_CHAT_MODEL, effort=app_settings.APP_CHAT_EFFORT,
                      system=system, docs=docs, max_output_tokens=app_settings.APP_CHAT_MAX_OUTPUT_TOKENS,
                      max_turns=app_settings.APP_CHAT_MAX_TURNS, tmp_parent=tmp_parent)


def ask(sender, case: ChatCase) -> dict:
    """1 問を送る → {answer, error, doc_reads, micro_usd, seconds}（answer は最後の発言の見える文）"""
    ctx = chat_prompt.context_block(case.screen)
    messages = [{"role": "user", "content": [ctx, {"type": "text", "text": case.question}]}]
    started = time.monotonic()
    answer, error, reads, cost = None, None, 0, 0
    deadline = started + app_settings.APP_CHAT_DEADLINE_SECONDS
    for ev in sender.stream(messages, deadline, close_seconds=app_settings.APP_CHAT_CLOSE_SECONDS):
        kind = ev.get("type")
        if kind == "meta" and isinstance(ev.get("doc_reads"), int):
            reads = ev["doc_reads"]
        elif kind in ("final", "error"):
            usage = ev.get("usage")
            sdk = ev.get("sdk_cost_usd")
            mine = pricing.cost_micro_usd(app_settings.APP_CHAT_MODEL, usage) if isinstance(usage, Usage) else None
            theirs = pricing.usd_to_micro(sdk) if isinstance(sdk, int | float) else None
            cost = max(x for x in (mine, theirs, 0) if x is not None)
            if kind == "final":
                answer = "".join(b.get("text", "") for b in ev.get("content") or [] if b.get("type") == "text")
                if ev.get("stop_reason") not in (None, "end_turn"):
                    error = str(ev.get("stop_reason"))
            else:
                error = str(ev.get("code") or "unknown")
    return {"answer": answer, "error": error, "doc_reads": reads, "micro_usd": cost,
            "seconds": round(time.monotonic() - started, 1)}


def run(cases: tuple[ChatCase, ...], sender, docs: chat_docs.Docs, system: str, *, max_micro_usd: int) -> dict:
    """問を順に送って採点する。費用の合計が上限を超えたら残りを送らない（skipped）"""
    sources = [system, *(s.body for s in docs.sections.values()), *(s.title for s in docs.sections.values())]
    glossary = {s.id: s.title for s in docs.of("glossary")}
    rows, spent = [], 0
    for case in cases:
        if spent > max_micro_usd:
            rows.append({"id": case.id, "kind": case.kind, "status": "skipped", "failed": []})
            continue
        got = ask(sender, case)
        spent += got["micro_usd"]
        failed = chat_score.score(case, got["answer"], error=got["error"], doc_reads=got["doc_reads"],
                                  sources=sources, glossary=glossary)
        rows.append({"id": case.id, "kind": case.kind, "status": "pass" if not failed else "fail", "failed": failed,
                     "doc_reads": got["doc_reads"], "seconds": got["seconds"], "micro_usd": got["micro_usd"],
                     "answer": got["answer"]})
    return {"rows": rows, "micro_usd": spent}


def summary_markdown(result: dict) -> str:
    """要約（答えの本文を入れない）"""
    rows = result["rows"]
    ran = [r for r in rows if r["status"] != "skipped"]
    passed = [r for r in ran if r["status"] == "pass"]
    out = ["# 会話の評価（合成の質問）", "",
           f"- 件数 {len(rows)}（送った {len(ran)}・送らなかった {len(rows) - len(ran)}）・合格 {len(passed)}",
           f"- 費用（目安） {result['micro_usd'] / 1_000_000:.4f} USD・モデル {app_settings.APP_CHAT_MODEL}・"
           f"effort {app_settings.APP_CHAT_EFFORT}・最大出力 {app_settings.APP_CHAT_MAX_OUTPUT_TOKENS}", ""]
    secs = sorted(r["seconds"] for r in ran)
    if secs:
        out.insert(4, f"- 秒数 中央値 {secs[len(secs) // 2]}・最大 {secs[-1]}")
    out += ["| 種類 | 件数 | 合格 |", "|---|---|---|"]
    for k in KINDS:
        ks = [r for r in ran if r["kind"] == k]
        out.append(f"| {k} | {len(ks)} | {sum(r['status'] == 'pass' for r in ks)} |")
    fails = Counter(f.split(":")[0] for r in ran for f in r["failed"])
    out += ["", "落ちた検査: " + ("・".join(f"{k} {v}" for k, v in sorted(fails.items())) or "なし"), "",
            "| 問 | 種類 | 結果 | 落ちた検査 | 読んだ回数 | 秒 |", "|---|---|---|---|---|---|"]
    for r in rows:
        out.append(f"| {r['id']} | {r['kind']} | {r['status']} | {'・'.join(r['failed']) or '—'} | "
                   f"{r.get('doc_reads', '—')} | {r.get('seconds', '—')} |")
    return "\n".join(out) + "\n"


def run_eval_chat(args, env: dict[str, str], out, *, sender_factory: Callable = default_sender_factory,
                  within: Callable[[Path], bool]) -> int:
    from statement_read.agent_reader import CREDENTIALS, FEDERATION, NoCredential, credential_values

    credential = args.credential or env.get("STATEMENT_READ_CREDENTIAL") or ""
    if credential not in CREDENTIALS or credential == FEDERATION:
        print("資格情報の方式は oauth_token か api_key です（--credential か STATEMENT_READ_CREDENTIAL）。"
              "AI は呼んでいません", file=out)
        return 2
    try:
        secret = credential_values(credential, env)
    except NoCredential:
        print("資格情報がありません（oauth_token なら CLAUDE_CODE_OAUTH_TOKEN、api_key なら ANTHROPIC_API_KEY）。"
              "AI は呼んでいません", file=out)
        return 2
    if args.answers_out and not within(Path(args.answers_out).parent):
        print("--answers-out は data/local/ の下だけを受け付けます", file=out)
        return 2
    docs = chat_docs.load(DOCS_DIR)
    if docs is None:
        print("docs/user-guide の文書を読めません", file=out)
        return 2
    cases = CASES if not args.only else tuple(c for c in CASES if c.id in set(args.only.split(",")))
    if not cases:
        print("--only に当たる問がありません", file=out)
        return 2
    system = chat_prompt.system_prompt(docs)
    sender = sender_factory(credential, secret, system, docs, None)
    result = run(cases, sender, docs, system, max_micro_usd=round(args.max_usd * 1_000_000))
    out.write(summary_markdown(result))
    if args.answers_out:
        Path(args.answers_out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.answers_out).write_text(json.dumps(
            [{**r, "question": next(c.question for c in CASES if c.id == r["id"])} for r in result["rows"]],
            ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0
