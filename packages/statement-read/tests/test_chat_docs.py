"""会話で AI が読む文書と read_doc（Issue #304 の AC-3・AC-4）。実際の AI も SDK も使わない。文はすべて架空か、
リポジトリの docs/user-guide/ の文書そのもの。"""

import json
from pathlib import Path

import pytest

from statement_read import chat_docs, chat_prompt

REPO_DOCS = Path(__file__).resolve().parents[3] / "docs" / "user-guide"

MD = """# 題（節にしない）

前書き（どの節にも入らない）。

## 1. はじめに

章の頭の文。

### 1.1 一つ目

一つ目の本文。

```
## 9. コードの中の見出し（節にしない）
```

### 1.2 二つ目

二つ目の本文。

#### 番号の無い見出し

番号の無い見出しの中身。

## 2. 次の章

### 2.1.5 番号の段が合わない（節にしない）
"""

GLOSSARY = {"version": 1, "groups": [{"id": "plan", "name": "計画の言葉"}],
            "terms": [{"id": "lc", "term": "LC", "label": "LC", "group": "plan", "summary": "架空の要約。",
                       "body": ["架空の続き [[tp]]。"], "example": "例（架空の値）: 100"},
                      {"id": "judgment", "term": "判定", "label": "判定", "group": "plan", "summary": "架空。",
                       "body": [], "items": [{"name": "A いい損失", "text": "架空の文。"}]}]}


def small_docs() -> chat_docs.Docs:
    return chat_docs.build({"guide.md": MD, "rules.md": "## 1. 決まり\n\n架空の決まり。\n",
                            "glossary.json": json.dumps(GLOSSARY, ensure_ascii=False)})


def test_parse_markdown_sections_and_children():
    secs = {s.id: s for s in chat_docs.parse_markdown("guide", MD)}
    assert list(secs) == ["1", "1.1", "1.2", "2"]
    assert secs["1"].title == "はじめに" and secs["1"].level == 2
    # 子の本文ごとで 1 回の読みに収まる章は、子の本文も返す（2 回目の読みを要らなくする）
    assert secs["1"].body.startswith("章の頭の文。\n\n### 1.1 一つ目\n一つ目の本文。")
    assert "### 1.2 二つ目\n二つ目の本文。" in secs["1"].body
    assert "コードの中の見出し" in secs["1.1"].body  # コードブロックの中は本文のまま（節にしない）
    assert secs["1.2"].body == "二つ目の本文。\n"  # 番号の無い見出しで切る
    assert "前書き" not in "".join(s.body for s in secs.values())


def test_big_chapter_lists_children(monkeypatch):
    monkeypatch.setattr(chat_docs, "INLINE_MAX_BYTES", 40)
    secs = {s.id: s for s in chat_docs.parse_markdown("guide", MD)}
    assert secs["1"].body == "章の頭の文。\n\n小節:\n- 1.1 一つ目\n- 1.2 二つ目\n"


def test_reader_reads_many_in_one_call():
    """#304 のレビュー: 1 回の呼び出しで文書をまたいで複数の節を読む。誤りの節は決まった文で、
    全部が誤りのときだけ誤り"""
    r = chat_docs.Reader(small_docs())
    text, err = r({"reads": [{"file": "guide", "section": "1.1"}, {"file": "glossary", "section": "lc"},
                             {"file": "guide", "section": "9.9"}]})
    assert not err and r.calls == 1 and r.reads == 2
    assert text.startswith("[使い方 1.1「一つ目」]") and "[用語集 lc「LC」]" in text and chat_docs.ERR_MISSING in text
    text, err = r({"reads": [{"file": "x", "section": "1"}]})
    assert err and text == chat_docs.ERR_FILE
    for bad in ({"reads": []}, {"reads": [{"file": "guide", "section": "1"}] * 7}, {"reads": "x"},
                {"reads": [], "file": "guide"}):
        assert chat_docs.Reader(small_docs())(bad) == (chat_docs.ERR_SHAPE, True)


def test_parse_glossary_and_bad_shape():
    secs = chat_docs.parse_glossary(GLOSSARY)
    assert [s.id for s in secs] == ["lc", "judgment"]
    assert secs[0].body == "区切り: 計画の言葉\n架空の要約。\n架空の続き [[tp]]。\n例（架空の値）: 100\n"
    assert "- A いい損失: 架空の文。" in secs[1].body
    for bad in ([], {"terms": "x"}, {"terms": [{"id": "../x"}]}, {"terms": [{"id": "lc", "items": ["x"]}]}):
        with pytest.raises(ValueError):
            chat_docs.parse_glossary(bad)


def test_reader_examples_1_to_3():
    r = chat_docs.Reader(small_docs())
    text, err = r({"file": "glossary", "section": "lc"})
    assert not err and text.startswith("[用語集 lc「LC」]\n区切り: 計画の言葉")
    text, err = r({"file": "guide", "section": "1.1"})
    assert not err and text.startswith("[使い方 1.1「一つ目」]\n一つ目の本文。")
    assert r.reads == 2 and r.used_bytes == sum(
        chat_docs.nbytes(s.framed(chat_docs.label_of(s.file)))
        for s in (small_docs().get("glossary", "lc"), small_docs().get("guide", "1.1")))


@pytest.mark.parametrize("args,msg", [
    ({"file": "guide", "section": "../etc"}, chat_docs.ERR_SECTION),
    ({"file": "guide", "section": "lc"}, chat_docs.ERR_SECTION),
    ({"file": "glossary", "section": "1.1"}, chat_docs.ERR_SECTION),
    ({"file": "x", "section": "1"}, chat_docs.ERR_FILE),
    ({"file": "guide", "section": "9.9"}, chat_docs.ERR_MISSING),
    ({"file": "guide", "section": "1", "part": 2}, chat_docs.ERR_SHAPE),
    ("guide", chat_docs.ERR_SHAPE),
    ({"file": "guide", "section": 1}, chat_docs.ERR_SECTION),
])
def test_reader_errors_are_fixed_texts(args, msg):
    r = chat_docs.Reader(small_docs())
    text, err = r(args)
    assert err and text == msg and r.reads == 0 and r.used_bytes == 0


def test_reader_limits_calls_and_bytes(monkeypatch):
    r = chat_docs.Reader(small_docs())
    for _ in range(chat_docs.DOC_MAX_READS):
        assert r({"file": "guide", "section": "1.1"})[1] is False
    assert r({"file": "guide", "section": "1.1"}) == (chat_docs.ERR_TOO_MANY, True)
    # 例 #4: フックの許可は DOC_MAX_READS 回まで
    r2 = chat_docs.Reader(small_docs())
    assert [r2.permit() for _ in range(chat_docs.DOC_MAX_READS + 1)] == [True] * chat_docs.DOC_MAX_READS + [False]
    # 例 #5: 合計の上限を超える読みは本文を返さない
    docs = small_docs()
    one = chat_docs.nbytes(docs.get("guide", "1.1").framed("使い方"))
    monkeypatch.setattr(chat_docs, "DOC_REQUEST_MAX_BYTES", one + 1)
    r3 = chat_docs.Reader(docs)
    first = r3({"file": "guide", "section": "1.1"})
    assert first[1] is False
    assert r3({"file": "guide", "section": "1.2"}) == (chat_docs.ERR_TOO_MUCH, True)


def test_load_missing_or_broken_is_none(tmp_path):
    assert chat_docs.load(tmp_path / "none") is None
    for f in chat_docs.FILES:
        (tmp_path / f.name).write_text("## 1. 架空\n\n本文。\n", encoding="utf-8")
    assert chat_docs.load(tmp_path) is None  # glossary.json が JSON でない
    (tmp_path / "glossary.json").write_text(json.dumps(GLOSSARY), encoding="utf-8")
    assert chat_docs.load(tmp_path) is not None


# ---- リポジトリの文書（AC-3・AC-4）----


@pytest.fixture(scope="module")
def repo_docs() -> chat_docs.Docs:
    docs = chat_docs.load(REPO_DOCS)
    assert docs is not None, "docs/user-guide/ の文書が読めない"
    return docs


def test_repo_every_section_fits_one_read(repo_docs):
    for s in repo_docs.sections.values():
        n = chat_docs.nbytes(s.framed(chat_docs.label_of(s.file)))
        assert n <= chat_docs.DOC_READ_MAX_BYTES, (s.file, s.id, n)


def test_repo_glossary_and_guides(repo_docs):
    terms = repo_docs.of("glossary")
    assert len(terms) == 26
    assert {"lc", "brokenCondition", "judgment", "gapSlip", "fixPoint"} <= {s.id for s in terms}
    assert len(repo_docs.of("guide")) >= 40 and len(repo_docs.of("rules")) >= 15


def test_repo_returns_have_no_paths(repo_docs):
    r = chat_docs.Reader(repo_docs)
    for s in list(repo_docs.sections.values())[: chat_docs.DOC_MAX_READS]:
        text, _ = r({"file": s.file, "section": s.id})
        assert str(REPO_DOCS) not in text and "docs/user-guide" not in text and ".md" not in text.split("\n")[0]


def test_system_prompt_has_toc_not_bodies(repo_docs):
    sp = chat_prompt.system_prompt(repo_docs)
    assert sp.startswith(chat_prompt.SYSTEM_PROMPT) and chat_prompt.DOCS_PROMPT in sp
    for s in repo_docs.sections.values():
        if s.file == "glossary":
            assert f"- {s.id}: {s.title}" in sp
        else:
            assert f"- {s.id} {s.title}" in sp
    # 節の本文（長めの行）は入っていない
    bodies = [ln for s in repo_docs.sections.values() for ln in s.body.splitlines() if len(ln) >= 40]
    assert bodies and all(ln not in sp for ln in bodies)
    assert str(REPO_DOCS) not in sp
    # 例 #7: 文書が無ければ土台だけ
    assert chat_prompt.system_prompt(None) == chat_prompt.SYSTEM_PROMPT


def test_tool_definition_and_bounds():
    d = chat_docs.TOOL_DEFINITION
    assert d["name"] == chat_docs.TOOL_NAME and chat_docs.CLI_TOOL_NAME == "mcp__docs__read_doc"
    item = d["input_schema"]["properties"]["reads"]["items"]
    assert item["properties"]["file"]["enum"] == ["guide", "rules", "glossary"]
    assert d["input_schema"]["properties"]["reads"]["maxItems"] == chat_docs.DOC_MAX_ITEMS
    assert chat_docs.definition_bytes() > 300
    assert chat_docs.request_tokens_bound() == chat_docs.DOC_REQUEST_MAX_BYTES + chat_docs.DOC_OVERHEAD_TOKENS


def test_context_block_escapes():
    assert chat_prompt.context_block(None) is None
    b = chat_prompt.context_block("home", (("tradeId", "t1"),))
    assert b == {"type": "text", "text": '<context>{"screen":"home","tradeId":"t1"}</context>'}
    assert chat_prompt.escaped_json({"a": "</context>"}) == '{"a":"\\u003c/context\\u003e"}'
