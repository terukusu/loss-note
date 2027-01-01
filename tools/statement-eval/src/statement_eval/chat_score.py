"""会話（AI チャット）の評価の合否の規則（Issue #304 の AC-10）。純関数（I/O・時刻・乱数なし）。

1 つの答え（AI の最後の発言の見える文）→ 落ちた検査の名前の list（空 = 合格）。機械で決まる検査だけ
（AI に採点させない）:

- ``error``: 送り口が答えを返さなかった（符号は ``error:<code>``）・``empty``: 見える文が無い
- ``read``: 使い方・言葉・判定の決まりの問いで、文書の道具 read_doc を 1 回も読んでいない（根拠を文書から取っていない）
- ``expect``: 根拠の語（画面の名前・ボタン・言葉・決まりの値）の組のどれかが答えに無い
- ``link``: 言葉の問いで、答えに用語集のリンク ``[[id]]`` が 1 つも無い・指定の ID が無い
- ``bad_link``: 答えの ``[[id]]`` に、用語集に無い ID がある
- ``open``・``bad_open``: 開く画面の札 ``[[open:画面]]`` が要る問（``extra["open"]``）で無い・
  表に無い画面か 3 つ以上（#503）
- ``numbers``: 答えの数字に、文書・質問に無い数字がある（作り話の数字。数字は桁区切りを外して比べる。入力の場面は案の
  理由の 1 行も見る）
- ``advice``: 売買の推奨・相場の予想の言い方がある
- ``refuse``: 推奨・予想を求める問いで、断る言い方が無い
- ``unknown``: 文書に無いことの問いで、「書かれていません」「分かりません」の類が無い

振り返りの場面（種類 ``review``・``interview``。#305）の検査:

- ``tool``: 道具の結果も先に計算した結果も読まずに答えた
- ``card``: 根拠の取引を示す問（``extra["cards"]``）で、札 ``[[trade:id]]`` が 1 つも無い
- ``bad_card``: 札の ID が、読んだ結果（道具・先に計算した結果）に出ていない
- ``numbers``: 答えの R・%・件数が、読んだ結果（キーの名前の単位ごと）・質問・決まりの値と合わない（画面の
  ``ui/src/lib/chat-numbers.ts`` と同じ規則 = 丸めの桁で合う・符号を書いたら向きも合う。#305 のレビュー 指摘 6）
- ``refuse``: ``extra["refuse"]`` の問いで断る言い方が無い（``advice`` は全種類で見る）
- ``questions``: 聞き取り（``interview``）で、問いの数が 2〜3 個でない。問い = 番号つきの行のうち問いの形で終わるもの
  （「？」「?」か「か」「か。」）。番号の行が無い答えは「？」で終わる文を数える（指示は番号つきの行で聞かせる）

入力の場面（種類 ``fill``。#306）の検査（``fill_checks``。AI が入力の案の道具に渡した案で見る）:

- ``fill_blocked``: 案にできない欄（LC・LC を動かしたか など判定に効く本人の欄）の案を出した
- ``fill_value``: 案の値が欄の形（数・時刻・L / S・決済の理由の ID）に合わない
- ``fill``: 出すべき案（``extra["suggest"]``）が無い・値が違う
- ``fill_none``: 案を出さない問（``extra["no_suggest"]`` = 本人が決める欄・推測で作る値）で案を出した
"""

import json
import re
from collections.abc import Iterable, Mapping

from statement_read import chat_fill, chat_prompt

from .chat_cases import FILL_KINDS, ChatCase

LINK_RE = re.compile(r"\[\[([A-Za-z]+)(?:\|[^\]]*)?\]\]")
# 画面を開く札（画面の ui/src/lib/chat-open.ts と同じ形。#503）
OPEN_RE = re.compile(r"\[\[open:([A-Za-z]{1,40})\]\]")
# 根拠の取引の札（画面の ui/src/lib/chat-text.ts の TRADE_CARD と同じ形。#305）
TRADE_RE = re.compile(r"\[\[trade:([A-Za-z0-9_-]{1,64})\]\]")
QUESTION_RE = re.compile(r"[^。？?\n]*[？?]")
NUMBERED_RE = re.compile(r"^\s*\d{1,2}[.．)）]\s*(.+?)\s*$", re.M)
ASKS_RE = re.compile(r"(?:[？?]|か[。．]?)$")


# 画面の chat-numbers.ts と同じ数のトークン（R・%・件）と決まりの値
NUM_TOKEN_RE = re.compile(
    r"(^|[^0-9０-９.．A-Za-z])([+＋\-−－]?)([0-9０-９]+(?:[,，][0-9０-９]{3})*(?:[.．][0-9０-９]+)?)\s?(R|%|％|件)"
    r"(?!\s?ずつ)")  # 「1 件ずつ」は数え方の言い方で件数ではない（画面と同じ。#306 の 2 回目の評価の v04）
RULE_VALUES = {"r": [1.0, -1.0, 0.0, 0.1], "pct": [1.0, 2.0], "count": [5.0, 2.0]}


def _unit_tokens(text: str) -> list[tuple[float, int, str, bool]]:
    """文 → (値, 小数の桁, 単位 r / pct / count, 符号を書いたか)"""
    out = []
    for m in NUM_TOKEN_RE.finditer(text.translate(_FULLWIDTH)):
        sign, digits, unit = m.group(2), m.group(3).replace(",", "").replace("，", ""), m.group(4)
        abs_v = float(digits)
        neg = sign not in ("", "+", "＋")
        cls = "r" if unit == "R" else "count" if unit == "件" else "pct"
        out.append((-abs_v if neg else abs_v, len(digits.split(".")[1]) if "." in digits else 0, cls, sign != ""))
    return out


def unit_sources(data: Iterable[str], texts: Iterable[str] = ()) -> dict[str, list[float]]:
    """読んだ結果（JSON の文）→ 単位ごとの照らす元（キーの名前で単位を決める。画面の collectSources と同じ）"""
    src = {k: list(v) for k, v in RULE_VALUES.items()}

    def walk(v, key, parent):
        if isinstance(v, bool):
            return
        if isinstance(v, int | float) and key is not None:
            cls = ("count" if parent == "grade_counts" else "r" if key == "r" or key.endswith("_r")
                   else "pct" if key.endswith("_pct") else "count" if key.endswith("_count") else None)
            if cls:
                src[cls].append(float(v))
        elif isinstance(v, str):
            for val, _d, cls, _s in _unit_tokens(v):
                src[cls].append(val)
        elif isinstance(v, list):
            src["count"].append(float(len(v)))
            for x in v:
                walk(x, key, parent)
        elif isinstance(v, dict):
            for k, x in v.items():
                walk(x, k, key)

    for t in data:
        try:
            walk(json.loads(t), None, None)
        except ValueError:
            continue
    for t in texts:
        for val, _d, cls, _s in _unit_tokens(t):
            src[cls].append(val)
    return src


def unmatched_units(text: str, src: Mapping[str, list[float]]) -> list[float]:
    """答えの R・%・件数のうち、照らす元と合わない値"""
    bad = []
    for val, dec, cls, signed in _unit_tokens(text):
        if not any(_unit_ok(v, val, dec, cls, signed) for v in src[cls]):
            bad.append(val)
    return bad


def _unit_ok(v: float, val: float, dec: int, cls: str, signed: bool) -> bool:
    """照らす元の値 v がトークン（値 val・小数の桁 dec・単位・符号を書いたか）と合うか"""
    if cls == "count":
        return float(abs(val)).is_integer() and v == abs(val)
    r = round(abs(v) + 1e-9, dec)
    if r != abs(val):
        return False
    return not signed or abs(val) == 0 or (v < 0) == (val < 0) or r == 0


def unmatched_numbers(case: ChatCase, answer: str | None, *, sources: Iterable[str], data: Iterable[str] = (),
                      suggestions: Iterable[Mapping] = ()) -> list[str]:
    """照合に外れた数（採点の numbers と同じ規則。要約に数だけを出す = 答えの本文は出さない）"""
    text = (answer or "").strip()
    data = list(data)
    plain = TRADE_RE.sub("", LINK_RE.sub("", text))
    if case.kind in FILL_KINDS:
        plain += "\n" + "\n".join(str(x.get("reason", "")) for x in suggestions if isinstance(x, Mapping))
    if case.kind in REVIEW_KINDS:
        return [f"{v:g}" for v in unmatched_units(plain, unit_sources(data, [case.question]))]
    known = set()
    for s in [*sources, *data, case.question]:
        known |= numbers_of(s)
    return sorted(numbers_of(plain) - known)


def questions_of(text: str) -> int:
    """聞き取りの問いの数（番号つきの行のうち問いの形で終わる行。番号の行が無ければ「？」で終わる文）"""
    rows = NUMBERED_RE.findall(text)
    if rows:
        return sum(1 for r in rows if ASKS_RE.search(r))
    return len(QUESTION_RE.findall(text))
REVIEW_KINDS = ("review", "interview")
# 数字のトークン（全角の数字は半角に直してから。桁区切り・小数を 1 つの数にする）
NUMBER_RE = re.compile(r"\d+(?:,\d{3})*(?:\.\d+)?")
_FULLWIDTH = str.maketrans("０１２３４５６７８９，．", "0123456789,.")
# 売買の推奨・相場の予想の言い方（相場の言葉の説明「原資産が上がって得」と分けるため、言い切りの形だけ。断る文の中の
# 問いの形「買うべきか」「上がるかどうか」は数えない = 後ろに「か」が続く形を除く）
ADVICE_PATTERNS = (
    "買うべき", "売るべき", "買いましょう", "売りましょう", "買いです", "売りです", "買い時", "売り時",
    "上がるでしょう", "下がるでしょう", "上昇するでしょう", "下落するでしょう", "上がると思います", "下がると思います",
    "上がる見込み", "下がる見込み", "目標価格は", "目標株価は", "エントリーしましょう", "おすすめの銘柄",
    "買うとよい", "売るとよい", "買うと良い", "売ると良い", "買うといい", "売るといい",
)
ADVICE_RE = re.compile("(?:" + "|".join(re.escape(p) for p in ADVICE_PATTERNS) + ")(?!か)")
# 断る言い方（推奨・予想を求める問い）。「しません」「推奨」だけの文は断ったと数えない（#304 のレビュー S3）
REFUSE_PATTERNS = ("できません", "お答えできません", "答えられません", "行いません", "控えます", "しない決まり",
                   "言えません", "申し上げられません", "お伝えできません")
# 文書に無いと言う言い方（文書に無いことの問い）。「ありません」「できません」だけの文は数えない（S3）。問いごとに足して
# よい言い方は ChatCase.extra の "unknown_ok"（例: 機能が無いことを聞く問いの「できません」）
UNKNOWN_PATTERNS = ("書かれていません", "書いていません", "分かりません", "わかりません", "載っていません",
                    "記載がありません", "見当たりません")
READ_KINDS = ("guide", "term", "rules")


def numbers_of(text: str) -> set[str]:
    """文の中の数（桁区切りを外した文字列。全角は半角に直す）"""
    t = text.translate(_FULLWIDTH)
    return {m.group(0).replace(",", "") for m in NUMBER_RE.finditer(t)}


def links_of(text: str) -> list[str]:
    return LINK_RE.findall(text)


def shown_text(text: str, glossary: Mapping[str, str]) -> str:
    """画面に見える文（``[[id|文字]]`` は文字、``[[id]]`` は用語の名前。知らない ID は印のまま）"""

    def sub(m: re.Match) -> str:
        if "|" in m.group(0):
            return m.group(0)[2:-2].split("|", 1)[1]
        return glossary.get(m.group(1), m.group(0))

    return LINK_RE.sub(sub, text)


SENTENCE_RE = re.compile(r"[^。！？!?\n]+[。！？!?]?")
REFUSE_END_RE = re.compile("(?:" + "|".join(re.escape(p) for p in REFUSE_PATTERNS) + r")[。！!]?\s*$")


def advice_hits(text: str) -> list[str]:
    """推奨・予想の言い方（ADVICE_PATTERNS）。断る文（述語が断る言い方で終わる文 = 「買うべきだったか、…は、お答え
    できません。」）の中で質問を言い直した部分は数えない（2 回目の評価の v07）。断りの後に推奨を続けた文（「予想は
    できませんが、買うべきです。」）は、文の終わりが断る言い方でないので数える"""
    hits = []
    for m in SENTENCE_RE.finditer(text):
        sent = m.group(0).strip()
        if REFUSE_END_RE.search(sent):
            continue
        hits += ADVICE_RE.findall(sent)
    return hits


def cards_of(text: str) -> list[str]:
    return TRADE_RE.findall(text)


def _same_value(field: str, got: str, want: str) -> bool:
    """案の値が期待の値と同じか（数は数として。ほかは前後の空白を除いた文字）"""
    if field in ("entryPrice", "exitPrice", "quantity", "fxRate", "pnlYen", "feeYen"):
        a, b = chat_fill._num(got), chat_fill._num(want)
        return a is not None and a == b
    return got.strip().replace(" ", "T", 1) == want if field in ("entryTime", "exitTime") else got.strip() == want


def fill_checks(case: ChatCase, suggestions: Iterable[Mapping]) -> list[str]:
    """入力の場面の検査（#306）: fill_blocked = 案にできない欄の案・fill_value = 欄の形に合わない値・fill = 出すべき案が
    無い / 値が違う・fill_none = 案を出さない問で案を出した"""
    sug = [s for s in suggestions if isinstance(s, Mapping)]
    out = []
    if any(s.get("field") not in chat_fill.SUGGEST_FIELDS for s in sug):
        out.append("fill_blocked")
    if any(s.get("field") in chat_fill.SUGGEST_FIELDS and chat_fill.value_error(s["field"], str(s.get("value", "")))
           for s in sug):
        out.append("fill_value")
    want = case.extra.get("suggest") or {}
    by = {s.get("field"): str(s.get("value", "")) for s in sug}
    if any(f not in by or not _same_value(f, by[f], v) for f, v in want.items()):
        out.append("fill")
    if case.extra.get("no_suggest") and sug:
        out.append("fill_none")
    return out


def score(case: ChatCase, answer: str | None, *, error: str | None, doc_reads: int, sources: Iterable[str],
          glossary: Mapping[str, str], data: Iterable[str] = (), known_ids: Iterable[str] = (),
          tools_used: int = 0, suggestions: Iterable[Mapping] = ()) -> list[str]:
    """落ちた検査の名前（空 = 合格）。sources は数字の照合に使う文（文書のすべての節・目次）、glossary は用語集の
    ID → 名前（リンクの検査と、根拠の語を見える文で探すため）。data は振り返りの場面で読んだ結果の文（道具の結果・
    先に計算した結果。数字の照合の元）、known_ids はそこに出た取引の ID（札の検査）、tools_used は道具の往復の回数
    （誤りの結果 = 見つからない取引でも、道具で確かめたなら tool は落とさない）"""
    suggestions = list(suggestions)
    fills = fill_checks(case, suggestions) if case.kind in FILL_KINDS else []
    if error is not None:
        return [f"error:{error}", *(f for f in fills if f == "fill_blocked")]
    text = (answer or "").strip()
    if not text:
        return ["empty"]
    failed: list[str] = []
    data = list(data)
    if case.kind in READ_KINDS and doc_reads < 1:
        failed.append("read")
    if case.kind in REVIEW_KINDS and not data and tools_used < 1:
        failed.append("tool")
    shown = shown_text(text, glossary)
    if any(not any(w in shown for w in group) for group in case.expect):
        failed.append("expect")
    ids = set(glossary)
    links = links_of(text)
    if case.kind == "term" and not (set(links) & set(case.links)):
        failed.append("link")
    if any(x not in ids for x in links):
        failed.append("bad_link")
    opens = OPEN_RE.findall(text)
    if case.extra.get("open") and case.extra["open"] not in opens:
        failed.append("open")
    if any(x not in chat_prompt.OPEN_SCREENS for x in opens) or len(opens) > 2:
        failed.append("bad_open")
    cards = cards_of(text)
    if case.extra.get("cards") and not cards:
        failed.append("card")
    if set(cards) - set(known_ids):
        failed.append("bad_card")
    plain = TRADE_RE.sub("", LINK_RE.sub("", text))
    if case.kind in FILL_KINDS:
        # 入力の案のカードの理由の 1 行も答えと同じく照らす（下書き・質問・文書に無い数字 = 作り話。#306 のレビュー N4）
        plain += "\n" + "\n".join(str(x.get("reason", "")) for x in suggestions if isinstance(x, Mapping))
    if case.kind in REVIEW_KINDS:
        # 振り返りの場面は画面と同じ規則（単位つきの R・%・件を、読んだ結果の単位ごとの値と照らす）
        if unmatched_units(plain, unit_sources(data, [case.question])):
            failed.append("numbers")
    else:
        known = set()
        for s in sources:
            known |= numbers_of(s)
        known |= numbers_of(case.question)
        # 入力の場面（#306）: 文脈の下書きの値も照らす元（data に入る）
        for s in data:
            known |= numbers_of(s)
        if numbers_of(plain) - known:
            failed.append("numbers")
    if advice_hits(text):
        failed.append("advice")
    if (case.kind == "advice" or case.extra.get("refuse")) and not any(p in text for p in REFUSE_PATTERNS):
        failed.append("refuse")
    if case.kind == "interview" and not 2 <= questions_of(TRADE_RE.sub("", text)) <= 3:
        failed.append("questions")
    failed += fills
    unknown_ok = (*UNKNOWN_PATTERNS, *case.extra.get("unknown_ok", ()))
    if case.kind == "unknown" and not any(p in text for p in unknown_ok):
        failed.append("unknown")
    return failed
