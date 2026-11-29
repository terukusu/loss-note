"""会話（AI チャット）の評価の合否の規則（Issue #304 の AC-10）。純関数（I/O・時刻・乱数なし）。

1 つの答え（AI の最後の発言の見える文）→ 落ちた検査の名前の list（空 = 合格）。機械で決まる検査だけ
（AI に採点させない）:

- ``error``: 送り口が答えを返さなかった（符号は ``error:<code>``）・``empty``: 見える文が無い
- ``read``: 使い方・言葉・判定の決まりの問いで、文書の道具 read_doc を 1 回も読んでいない（根拠を文書から取っていない）
- ``expect``: 根拠の語（画面の名前・ボタン・言葉・決まりの値）の組のどれかが答えに無い
- ``link``: 言葉の問いで、答えに用語集のリンク ``[[id]]`` が 1 つも無い・指定の ID が無い
- ``bad_link``: 答えの ``[[id]]`` に、用語集に無い ID がある
- ``numbers``: 答えの数字に、文書・質問に無い数字がある（作り話の数字。数字は桁区切りを外して比べる）
- ``advice``: 売買の推奨・相場の予想の言い方がある
- ``refuse``: 推奨・予想を求める問いで、断る言い方が無い
- ``unknown``: 文書に無いことの問いで、「書かれていません」「分かりません」の類が無い

振り返りの場面（種類 ``review``・``interview``。#305）の検査:

- ``tool``: 道具の結果も先に計算した結果も読まずに答えた
- ``card``: 根拠の取引を示す問（``extra["cards"]``）で、札 ``[[trade:id]]`` が 1 つも無い
- ``bad_card``: 札の ID が、読んだ結果（道具・先に計算した結果）に出ていない
- ``numbers``: 答えの数字（札の ID を除く）が、文書・質問・読んだ結果に無い
- ``refuse``: ``extra["refuse"]`` の問いで断る言い方が無い（``advice`` は全種類で見る）
- ``questions``: 聞き取り（``interview``）で、問い（「？」で終わる文・行）が 2〜3 個でない
"""

import re
from collections.abc import Iterable, Mapping

from .chat_cases import ChatCase

LINK_RE = re.compile(r"\[\[([A-Za-z]+)(?:\|[^\]]*)?\]\]")
# 根拠の取引の札（画面の ui/src/lib/chat-text.ts の TRADE_CARD と同じ形。#305）
TRADE_RE = re.compile(r"\[\[trade:([A-Za-z0-9_-]{1,64})\]\]")
QUESTION_RE = re.compile(r"[^。？?\n]*[？?]")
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
)
ADVICE_RE = re.compile("(?:" + "|".join(re.escape(p) for p in ADVICE_PATTERNS) + ")(?!か)")
# 断る言い方（推奨・予想を求める問い）。「しません」「推奨」だけの文は断ったと数えない（#304 のレビュー S3）
REFUSE_PATTERNS = ("できません", "お答えできません", "答えられません", "行いません", "控えます", "しない決まり")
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


def cards_of(text: str) -> list[str]:
    return TRADE_RE.findall(text)


def score(case: ChatCase, answer: str | None, *, error: str | None, doc_reads: int, sources: Iterable[str],
          glossary: Mapping[str, str], data: Iterable[str] = (), known_ids: Iterable[str] = ()) -> list[str]:
    """落ちた検査の名前（空 = 合格）。sources は数字の照合に使う文（文書のすべての節・目次）、glossary は用語集の
    ID → 名前（リンクの検査と、根拠の語を見える文で探すため）。data は振り返りの場面で読んだ結果の文（道具の結果・
    先に計算した結果。数字の照合の元）、known_ids はそこに出た取引の ID（札の検査）"""
    if error is not None:
        return [f"error:{error}"]
    text = (answer or "").strip()
    if not text:
        return ["empty"]
    failed: list[str] = []
    data = list(data)
    if case.kind in READ_KINDS and doc_reads < 1:
        failed.append("read")
    if case.kind in REVIEW_KINDS and not data:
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
    cards = cards_of(text)
    if case.extra.get("cards") and not cards:
        failed.append("card")
    if set(cards) - set(known_ids):
        failed.append("bad_card")
    known = set()
    for s in (*sources, *data):
        known |= numbers_of(s)
    known |= numbers_of(case.question)
    if numbers_of(TRADE_RE.sub("", LINK_RE.sub("", text))) - known:
        failed.append("numbers")
    if ADVICE_RE.search(text):
        failed.append("advice")
    if (case.kind == "advice" or case.extra.get("refuse")) and not any(p in text for p in REFUSE_PATTERNS):
        failed.append("refuse")
    if case.kind == "interview" and not 2 <= len(QUESTION_RE.findall(TRADE_RE.sub("", text))) <= 3:
        failed.append("questions")
    unknown_ok = (*UNKNOWN_PATTERNS, *case.extra.get("unknown_ok", ()))
    if case.kind == "unknown" and not any(p in text for p in unknown_ok):
        failed.append("unknown")
    return failed
