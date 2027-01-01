"""会話（AI チャット）の評価の実行（Issue #304 の AC-10・AC-11。``python -m statement_eval eval-chat``）。

API と同じものを使う: 指示 ``statement_read.chat_prompt.system_prompt``（目次つき）・文脈の包み ``context_block``・
文書の索引と read_doc ``statement_read.chat_docs``（リポジトリの ``docs/user-guide``）・送り口
``statement_read.chat.ChatSender``（子の環境・会話を保存しない指定・組み込みのツールなし・締め切りは API と同じ）・
モデル・effort・最大出力・turn ``statement_read.app_settings`` の会話の値。1 問 = 新しい会話の 1 発言。

振り返りの場面（#305）は API と同じ読むだけの道具（``statement_read.chat_tools``）を送り口に登録し、AI が道具を呼んだら
（final の stop_reason = tool_use）合成の見本（``chat_synthetic``）の結果を付けて続きを送る（本人の文の後 4 回まで。
4 回目は画面と同じ ``tool_limit``）。先に計算する問は見本の結果を文脈の ``precomputed`` に入れる（画面と同じ）。

入力の場面（#306）は合成の下書きを文脈の ``draft`` に入れ、入力の案の道具 ``suggest_fields`` も登録する。AI が案を
出したら下書きと照らした結果（``chat_synthetic.suggest``）を付けて続きを送り、渡した案を採点に使う。

出すのは件数・合格の数・種類ごとの合格・落ちた検査の数・問ごとの合否と落ちた検査の名前・秒数・費用だけ（答えの本文・
資格情報の値は出さない）。答えの全文は ``--answers-out``（``data/local/`` の下だけ）を渡したときだけ書く。
費用は ``--max-usd`` を超えたら残りの問を送らずに止める。
"""

import json
import time
from collections import Counter
from collections.abc import Callable
from pathlib import Path

from statement_read import app_settings, chat_docs, chat_fill, chat_prompt, chat_tools, pricing
from statement_read.values import Usage

from . import chat_score
from .chat_cases import ALL_CASES, CASES, FILL_CASES, FILL_KINDS, KINDS, REVIEW_CASES, REVIEW_KINDS, ChatCase
from .chat_synthetic import Synthetic, suggest

# 道具の往復の上限（API の chat_request.MAX_TOOL_ROUNDS・画面の chat-tools.ts の MAX_TOOL_ROUNDS と同じ）
MAX_TOOL_ROUNDS = 4
SETS = {"docs": CASES, "review": REVIEW_CASES, "fill": FILL_CASES, "all": ALL_CASES}

REPO_ROOT = Path(__file__).resolve().parents[4]
DOCS_DIR = REPO_ROOT / "docs" / "user-guide"
DEFAULT_MAX_USD = 3.0


def default_sender_factory(credential: str, secret, system: str, docs: chat_docs.Docs, tmp_parent: str | None):
    from statement_read.chat import ChatSender

    return ChatSender(credential, secret, model=app_settings.APP_CHAT_MODEL, effort=app_settings.APP_CHAT_EFFORT,
                      system=system, tools=(*chat_tools.TOOLS, chat_fill.SUGGEST), docs=docs,
                      max_output_tokens=app_settings.APP_CHAT_MAX_OUTPUT_TOKENS,
                      max_turns=app_settings.APP_CHAT_MAX_TURNS, tmp_parent=tmp_parent)


def _context(case: ChatCase, synthetic: Synthetic | None) -> tuple[dict, list[str]]:
    """問の文脈の block と、先に計算した結果の文（数字・札の元）"""
    ids = (("tradeId", case.extra["trade_id"]),) if "trade_id" in case.extra else ()
    pre, texts = [], []
    if synthetic is not None and "precompute" in case.extra:
        name, inp = case.extra["precompute"]
        text = synthetic.precompute(name, inp)
        if text is not None:
            pre.append({"name": name, "input": inp, "result": json.loads(text)})
            texts.append(text)
    today = synthetic.today if synthetic is not None and case.kind in REVIEW_KINDS else None
    # 入力の場面（#306）: 合成の下書き（API と同じ検査を通した形）。数字の照らす元にも入れる
    draft = None
    if "draft" in case.extra:
        draft = chat_fill.check_draft(case.extra["draft"], "edit" if case.screen == "tradeEdit" else "record")
        texts.append(json.dumps(draft, ensure_ascii=False))
    return chat_prompt.context_block(case.screen, ids, today=today, mode=case.extra.get("mode"),
                                     precomputed=tuple(pre), draft=draft), texts


def _ids_of(text: str) -> set[str]:
    try:
        v = json.loads(text)
    except ValueError:
        return set()
    if not isinstance(v, dict):
        return set()
    lists = [v[k] for k in ("trades", "after_trades", "before_trades") if isinstance(v.get(k), list)]
    rows = [r for rows in lists for r in rows] if lists else [v]
    return {r["id"] for r in rows if isinstance(r, dict) and isinstance(r.get("id"), str)}


def ask(sender, case: ChatCase, synthetic: Synthetic | None = None) -> dict:
    """1 問を送る → {answer, error, doc_reads, micro_usd, seconds, data, ids, tools, suggestions}（answer は最後の発言の
    見える文。data は読んだ結果の文・ids は結果に出た取引の ID・tools は道具の往復の回数・suggestions は入力の案の道具に
    AI が渡した案（検査の前のまま。#306））"""
    draft = case.extra.get("draft")
    suggestions: list[dict] = []
    ctx, data = _context(case, synthetic)
    # 本番と同じ組み立て: 会話は文脈の無い発言で持ち、送るたびに共有の with_context で最後の本人の文に文脈を足す（API の
    # upstream_messages と同じ = 道具の往復の続きでも同じ文脈。#305 のレビュー B2）
    messages: list[dict] = [{"role": "user", "content": [{"type": "text", "text": case.question}]}]
    started = time.monotonic()
    answer, error, reads, cost, rounds = None, None, 0, 0, 0
    while True:
        deadline = time.monotonic() + app_settings.APP_CHAT_DEADLINE_SECONDS
        final = None
        for ev in sender.stream(chat_prompt.with_context(messages, ctx), deadline,
                                close_seconds=app_settings.APP_CHAT_CLOSE_SECONDS):
            kind = ev.get("type")
            if kind == "meta" and isinstance(ev.get("doc_reads"), int):
                reads += ev["doc_reads"]
            elif kind in ("final", "error"):
                usage = ev.get("usage")
                sdk = ev.get("sdk_cost_usd")
                mine = pricing.cost_micro_usd(app_settings.APP_CHAT_MODEL, usage) if isinstance(usage, Usage) else None
                theirs = pricing.usd_to_micro(sdk) if isinstance(sdk, int | float) else None
                cost += max(x for x in (mine, theirs, 0) if x is not None)
                if kind == "final":
                    final = ev
                else:
                    error = str(ev.get("code") or "unknown")
        if final is None:
            break
        content = final.get("content") or []
        uses = [b for b in content if b.get("type") == "tool_use"]
        if final.get("stop_reason") == "tool_use" and uses and (synthetic is not None or draft is not None):
            rounds += 1
            results = []
            stop = False
            for u in uses:
                if rounds >= MAX_TOOL_ROUNDS:
                    text, is_error = json.dumps({"error": "tool_limit"}), True
                elif u.get("name") == chat_fill.SUGGEST.name:
                    # 入力の案（#306）: 案を覚え、下書きと照らした結果を返す（API の検査を通らない案は答えを止める）
                    inp = u.get("input")
                    if isinstance(inp, dict) and isinstance(inp.get("suggestions"), list):
                        suggestions += [x for x in inp["suggestions"] if isinstance(x, dict)]
                    got = suggest(inp, draft) if draft is not None else json.dumps({"error": "no_draft"})
                    if got is None:
                        stop = True
                        break
                    text, is_error = got, draft is None
                elif synthetic is not None:
                    text, is_error = synthetic.run(u.get("name"), u.get("input"))
                else:
                    text, is_error = json.dumps({"error": "bad_input"}), True
                if not is_error and u.get("name") != chat_fill.SUGGEST.name:
                    data.append(text)
                block = {"type": "tool_result", "tool_use_id": u["id"], "content": text}
                if is_error:
                    block["is_error"] = True
                results.append(block)
            if stop:
                error = "bad_tool_input"
                break
            kept = [b for b in content if b.get("type") != "text" or (b.get("text") or "").strip()]
            messages = [*messages, {"role": "assistant", "content": kept}, {"role": "user", "content": results}]
            continue
        answer = "".join(b.get("text", "") for b in content if b.get("type") == "text")
        # docs_limit（文書を読めずに終わった）は決まった答えの文を持つので答えとして採点する（read・expect で落ちる）
        if final.get("stop_reason") not in (None, "end_turn", "docs_limit"):
            error = str(final.get("stop_reason"))
        break
    ids: set[str] = set()
    for t in data:
        ids |= _ids_of(t)
    return {"answer": answer, "error": error, "doc_reads": reads, "micro_usd": cost,
            "seconds": round(time.monotonic() - started, 1), "data": data, "ids": sorted(ids), "tools": rounds,
            "suggestions": suggestions}


def run(cases: tuple[ChatCase, ...], sender, docs: chat_docs.Docs, system: str, *, max_micro_usd: int,
        synthetic: Synthetic | None = None) -> dict:
    """問を順に送って採点する。費用の合計が上限を超えたら残りを送らない（skipped）。synthetic は振り返りの場面の合成の
    道具（無ければ見本を読む）"""
    if synthetic is None and any(c.kind in REVIEW_KINDS for c in cases):
        synthetic = Synthetic.load()
    sources = [system, *(s.body for s in docs.sections.values()), *(s.title for s in docs.sections.values())]
    glossary = {s.id: s.title for s in docs.of("glossary")}
    rows, spent = [], 0
    for case in cases:
        if spent > max_micro_usd:
            rows.append({"id": case.id, "kind": case.kind, "status": "skipped", "failed": []})
            continue
        got = ask(sender, case, synthetic if case.kind in REVIEW_KINDS else None)
        spent += got["micro_usd"]
        failed = chat_score.score(case, got["answer"], error=got["error"], doc_reads=got["doc_reads"],
                                  sources=sources, glossary=glossary, data=got["data"], known_ids=got["ids"],
                                  tools_used=got["tools"], suggestions=got["suggestions"])
        # 照合に外れた数そのもの（答えの本文は出さず、数だけ。#306 の 2 回目の評価）
        unmatched = (chat_score.unmatched_numbers(case, got["answer"], sources=sources, data=got["data"],
                                                  suggestions=got["suggestions"]) if "numbers" in failed else [])
        rows.append({"id": case.id, "kind": case.kind, "status": "pass" if not failed else "fail", "failed": failed,
                     "unmatched": unmatched,
                     "doc_reads": got["doc_reads"], "tools": got["tools"], "seconds": got["seconds"],
                     "micro_usd": got["micro_usd"], "answer": got["answer"]})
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
    for k in (*KINDS, *REVIEW_KINDS, *FILL_KINDS):
        ks = [r for r in ran if r["kind"] == k]
        if not ks and k in (*REVIEW_KINDS, *FILL_KINDS):
            continue
        out.append(f"| {k} | {len(ks)} | {sum(r['status'] == 'pass' for r in ks)} |")
    fails = Counter(f.split(":")[0] for r in ran for f in r["failed"])
    out += ["", "落ちた検査: " + ("・".join(f"{k} {v}" for k, v in sorted(fails.items())) or "なし"), "",
            "| 問 | 種類 | 結果 | 落ちた検査 | 照合に外れた数 | 読んだ回数 | 道具の往復 | 秒 |",
            "|---|---|---|---|---|---|---|---|"]
    for r in rows:
        out.append(f"| {r['id']} | {r['kind']} | {r['status']} | {'・'.join(r['failed']) or '—'} | "
                   f"{'・'.join(r.get('unmatched') or []) or '—'} | "
                   f"{r.get('doc_reads', '—')} | {r.get('tools', '—')} | {r.get('seconds', '—')} |")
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
    pool = SETS[getattr(args, "set", None) or "all"]
    cases = pool if not args.only else tuple(c for c in ALL_CASES if c.id in set(args.only.split(",")))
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
            [{**r, "question": next(c.question for c in ALL_CASES if c.id == r["id"])} for r in result["rows"]],
            ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0
