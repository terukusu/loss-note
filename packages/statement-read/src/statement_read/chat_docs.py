"""会話（AI チャット）で AI が読む文書と、文書を読む道具 ``read_doc``（Issue #304・ADR-0029 の追記）。
I/O は ``load`` だけ。

読める文書は 3 つだけ（``FILES``。置き場は ``docs/user-guide/``、イメージは環境変数で渡す）:

- ``guide``: 使い方（``guide.md``。画面ごとの節）
- ``rules``: 判定の決まり（``rules.md``。設計書 5 章・6 章の利用者向けの要約）
- ``glossary``: 用語集（``glossary.json``。画面の ``ui/src/lib/glossary.ts`` から作った写し。節 = 用語の ID）

- 目次（節の番号と見出し・用語の ID と名前）だけを会話の指示（system）に常に入れ（``toc_text``）、本文は AI が
  ``read_doc`` で要る節だけを読む（全文を毎回送らない）
- ``read_doc`` は API の中（送り口の子の CLI から見た in-process の SDK MCP のツール ``mcp__docs__read_doc``）で
  実行する。画面で実行する道具（``chat.ChatTool``）とは別の名前・別の扱い（フックが通す）。入力は文書の種類の列挙と
  節の番号・用語の ID の形だけで、入力からパスを作らない。返す文にパスを入れない
- 節の番号は Markdown の見出しの番号（``## 3. 記録する`` = ``3``、``### 3.2 …`` = ``3.2``、``#### 3.2.1 …``）。
  番号の無い見出しとコードブロックの中の ``#`` は節にしない。節の本文は見出しの行から次の見出しの前まで（子の節の
  本文は含まない）で、子がある節は末尾に子の番号と見出しの一覧を付ける
- 大きさ（``app_settings`` の会話の値）: 1 回の読みは ``DOC_READ_MAX_BYTES`` まで（すべての節がこれに収まることを
  テストで固定するので、節を分けて読む仕組みは持たない）、1 回の発言の合計は ``DOC_REQUEST_MAX_BYTES``、呼び出しは
  ``DOC_MAX_READS`` 回まで（``Reader`` が要求ごとに数える。超えた呼び出しはフックが要求を終える = 予約額の上界の前提）
- 移した元: option-simulator（MIT・同じオーナー）の ``api/src/simulator_api/ai/docs.py``（節の分け方・目次・
  ``Reader``。part と大きい節の分け方は移さない）
"""

import json
import re
import threading
from dataclasses import dataclass
from pathlib import Path

SERVER = "docs"  # SDK MCP の server 名（画面で実行する道具の "chat" と分ける）
TOOL_NAME = "read_doc"
CLI_TOOL_NAME = f"mcp__{SERVER}__{TOOL_NAME}"

# 1 回の読みの返り（見出しの行と子の一覧を含む）の上限・1 回の発言の合計の上限・呼び出しの回数の上限
DOC_READ_MAX_BYTES = 6 * 1024
DOC_REQUEST_MAX_BYTES = 12 * 1024
DOC_MAX_READS = 4
# 1 回の呼び出しでまとめて読める節の数（#304 のレビュー: 読みを 1 回の応答で済ませ、turn の上限に当たらないように）
DOC_MAX_ITEMS = 6
# 子のある節（章）は、頭と子の本文を合わせてこの大きさに収まれば子の本文ごと返す（収まらなければ子の一覧）
INLINE_MAX_BYTES = DOC_READ_MAX_BYTES - 512
# 予約額の上界に足す枠（read_doc の tool_use の block・tool_result の枠・誤りの文・上限を越えた呼び出しの deny の文。
# 1 要求に 1 回足す。option-simulator の AI_DOC_OVERHEAD_TOKENS と同じ値）
DOC_OVERHEAD_TOKENS = 3_000


@dataclass(frozen=True)
class DocFile:
    key: str  # read_doc の file
    name: str  # 置き場の中のファイル名
    label: str  # 答えと目次で示す名前


FILES = (
    DocFile("guide", "guide.md", "使い方"),
    DocFile("rules", "rules.md", "判定の決まり"),
    DocFile("glossary", "glossary.json", "用語集"),
)
FILE_KEYS = tuple(f.key for f in FILES)
SECTION_RE = re.compile(r"^[0-9]{1,2}(?:\.[0-9]{1,2}){0,2}$")
TERM_RE = re.compile(r"^[A-Za-z]{1,32}$")
_HEADING_RE = re.compile(r"^(#{2,4}) +(.+?) *#* *$")
_FENCE_RE = re.compile(r"^ {0,3}(```|~~~)")
_NUM_RE = re.compile(r"^([0-9]{1,2}(?:\.[0-9]{1,2}){0,2})\.? +(.+)$")

TOOL_DESCRIPTION = (
    "損失ノートの使い方（file=\"guide\"）・判定の決まり（file=\"rules\"）の節、用語集（file=\"glossary\"）の"
    "項目を読む。reads に読む節を {file, section} で並べ、要る節を 1 回の呼び出しでまとめて読む（6 つまで。"
    "文書をまたいでよい）。section は system の「目次」の番号（例 \"3.2\"）か、用語集の ID（例 \"lc\"）。"
    "読めるのは 1 回の発言の最初の応答だけで、読める量にも上限がある"
)
_ITEM_SCHEMA = {
    "type": "object",
    "properties": {
        "file": {"type": "string", "enum": list(FILE_KEYS)},
        "section": {"type": "string", "maxLength": 32, "description": "目次の節の番号か用語集の ID"},
    },
    "required": ["file", "section"],
    "additionalProperties": False,
}
TOOL_DEFINITION = {
    "name": TOOL_NAME,
    "description": TOOL_DESCRIPTION,
    "input_schema": {
        "type": "object",
        "properties": {"reads": {"type": "array", "items": _ITEM_SCHEMA, "minItems": 1, "maxItems": DOC_MAX_ITEMS}},
        "required": ["reads"],
        "additionalProperties": False,
    },
}

# 誤りの文（決まった文だけ。入力の値・本文・パスを入れない）
ERR_SHAPE = "入力の形が違う（reads に {file, section} を 1〜6 個）。"
ERR_FILE = "file は guide / rules / glossary のどれか。"
ERR_SECTION = "section は目次の節の番号（例 3.2）か用語集の ID（例 lc）。"
ERR_MISSING = "目次にその節は無い。目次の番号・ID を使う。"
ERR_TOO_MANY = "この発言で読める回数の上限に達した。読んだ節だけで答える。"
ERR_TOO_MUCH = "この発言で読める量の上限に達した。読んだ節だけで答える。"


def nbytes(text: str) -> int:
    return len(text.encode("utf-8"))


def definition_bytes() -> int:
    """道具の定義（名前・説明・入力の形）の UTF-8 のバイト数（予約額の入力の上界に足す）"""
    return nbytes(json.dumps(TOOL_DEFINITION, ensure_ascii=False))


def request_tokens_bound() -> int:
    """1 要求で読む文書の上界 D（トークン。トークン数 ≤ バイト数）: 1 回の発言の合計の上限 + 枠"""
    return DOC_REQUEST_MAX_BYTES + DOC_OVERHEAD_TOKENS


@dataclass(frozen=True)
class Section:
    file: str
    id: str
    level: int  # 2 = 章、3 = 節、4 = 小節（用語集は 3）
    title: str
    body: str  # 返す本文（見出しの行を除く。子の一覧を含む）

    def framed(self, label: str) -> str:
        """read_doc の返り（見出しの行 + 本文）"""
        return f"[{label} {self.id}「{self.title}」]\n{self.body}"


def parse_markdown(file: str, text: str) -> list[Section]:
    """Markdown → 節の list（文書の順）。番号のある ``##``〜``####`` の見出しだけが節（番号の段の数が見出しの段と
    合うもの）。本文は見出しの行の次から次の見出し（番号の無い見出しを含む）の前まで、子があれば末尾に
    「- 番号 見出し」の一覧"""
    lines = text.splitlines()
    any_heads: list[int] = []  # コードブロックの外の見出しの行（番号の有無によらない）
    heads: list[tuple[int, int, str, str]] = []  # (行, level, 番号, 見出し)
    fence = False
    for i, line in enumerate(lines):
        if _FENCE_RE.match(line):
            fence = not fence
            continue
        if fence or not line.startswith("#"):
            continue
        any_heads.append(i)
        m = _HEADING_RE.match(line)
        n = _NUM_RE.match(m.group(2)) if m else None
        if m and n and n.group(1).count(".") == len(m.group(1)) - 2:
            heads.append((i, len(m.group(1)), n.group(1), n.group(2).strip()))
    own: dict[str, str] = {}  # 節の番号 → 見出しの次から次の見出しの前まで
    kids: dict[str, list[tuple[str, str]]] = {}
    for j, (i, _level, sid, _title) in enumerate(heads):
        end = next((k for k in any_heads if k > i), len(lines))
        own[sid] = "\n".join(lines[i + 1:end]).strip("\n")
        kids[sid] = [(h[2], h[3]) for h in heads[j + 1:]
                     if h[2].startswith(sid + ".") and h[2].count(".") == sid.count(".") + 1]

    def leaf(sid: str) -> str:
        """子の一覧を付けた節の本文（子の本文は含めない）"""
        body = own[sid]
        if kids[sid]:
            body = (body + "\n\n" if body else "") + "小節:\n" + "\n".join(f"- {c} {t}" for c, t in kids[sid])
        return body

    out: list[Section] = []
    for _i, level, sid, title in heads:
        body = leaf(sid)
        if kids[sid]:
            # 子の本文ごとで 1 回の読みに収まれば子の本文も返す（2 回目の読みを要らなくする）
            whole = (own[sid] + "\n\n" if own[sid] else "") + "\n\n".join(
                f"{'#' * (c.count('.') + 2)} {c} {t}\n{leaf(c)}" for c, t in kids[sid])
            if nbytes(whole) <= INLINE_MAX_BYTES:
                body = whole
        out.append(Section(file, sid, level, title, body + "\n"))
    return out


def parse_glossary(data) -> list[Section]:
    """用語集の JSON（``ui/src/lib/glossary.ts`` から作った写し）→ 用語ごとの節。形が違えば ValueError"""
    if not isinstance(data, dict) or not isinstance(data.get("terms"), list):
        raise ValueError("glossary")
    groups = {g["id"]: g["name"] for g in data.get("groups") or [] if isinstance(g, dict)}
    out: list[Section] = []
    for t in data["terms"]:
        if not isinstance(t, dict) or not isinstance(t.get("id"), str) or not TERM_RE.match(t["id"]):
            raise ValueError("glossary")
        if not all(isinstance(it, dict) for it in t.get("items") or []):
            raise ValueError("glossary")
        lines = [f"区切り: {groups.get(t.get('group'), '')}", str(t.get("summary") or "")]
        lines += [str(b) for b in t.get("body") or []]
        for it in t.get("items") or []:
            lines.append(f"- {it.get('name')}: {it.get('text')}")
        if t.get("example"):
            lines.append(str(t["example"]))
        out.append(Section("glossary", t["id"], 3, str(t.get("term") or t["id"]), "\n".join(lines) + "\n"))
    return out


@dataclass(frozen=True)
class Docs:
    sections: dict[tuple[str, str], Section]  # (file, id) → 節（文書の順）

    def get(self, file: str, section: str) -> Section | None:
        return self.sections.get((file, section))

    def of(self, file: str) -> list[Section]:
        return [s for s in self.sections.values() if s.file == file]


def label_of(file: str) -> str:
    return next(f.label for f in FILES if f.key == file)


def build(texts: dict[str, str]) -> Docs:
    """ファイルの名前 → 中身 から索引を作る（純関数。``load`` とテストが使う）。足りない・読めなければ ValueError"""
    sections: dict[tuple[str, str], Section] = {}
    for f in FILES:
        raw = texts[f.name]
        parsed = parse_glossary(json.loads(raw)) if f.key == "glossary" else parse_markdown(f.key, raw)
        if not parsed:
            raise ValueError(f.key)
        for s in parsed:
            if (s.file, s.id) in sections:
                raise ValueError(f"{f.key}: duplicate")
            sections[(s.file, s.id)] = s
    return Docs(sections)


def load(base: str | Path) -> Docs | None:
    """置き場の文書の索引（起動の 1 回）。読めない・形が違えば None（目次も道具も出さない）"""
    try:
        texts = {f.name: (Path(base) / f.name).read_text(encoding="utf-8") for f in FILES}
        return build(texts)
    except (OSError, UnicodeDecodeError, ValueError, KeyError, TypeError, AttributeError):
        return None


def toc_text(docs: Docs) -> str:
    """system に載せる目次（文書ごとに、番号と見出しを字下げで。用語集は ID と名前）"""
    out = []
    for f in FILES:
        if f.key == "glossary":
            out.append(f'## {f.label}（file="{f.key}"。section は用語の ID。答えのリンクは [[ID]]）')
            out += [f"- {s.id}: {s.title}" for s in docs.of(f.key)]
        else:
            out.append(f'## {f.label}（file="{f.key}"）')
            out += [f"{'  ' * (s.level - 2)}- {s.id} {s.title}" for s in docs.of(f.key)]
    return "\n".join(out) + "\n"


class Reader:
    """要求ごとの read_doc（1 回の発言の合計の大きさ・回数を数える）。返すのは文字列だけ。数えるのは読んだ回数と
    バイト数だけ（ログに節の ID・本文を出さない）"""

    def __init__(self, docs: Docs):
        self._docs = docs
        self._lock = threading.Lock()
        self.used_bytes = 0
        self.calls = 0
        self.permits = 0
        self.reads = 0  # 本文を返した回数

    def permit(self) -> bool:
        """フック（PreToolUse）が呼ぶ: この要求で DOC_MAX_READS 回目までなら True。超えたらフックは deny +
        continue_=False で要求を終える（呼び出しの回数 = 結果の数を有限にする。予約額の上界の前提）"""
        with self._lock:
            self.permits += 1
            return self.permits <= DOC_MAX_READS

    def __call__(self, args) -> tuple[str, bool]:
        """入力（``{"reads": [{file, section}, ...]}``。1 つだけの ``{file, section}`` も受ける）→ (返す文, 誤りか)。
        節ごとの本文か決まった誤りの文を空行でつなぐ。すべての節が誤りのときだけ誤り"""
        with self._lock:
            self.calls += 1
            if self.calls > DOC_MAX_READS:
                return ERR_TOO_MANY, True
            if isinstance(args, dict) and set(args) == {"reads"}:
                items = args["reads"]
                if not isinstance(items, list) or not 1 <= len(items) <= DOC_MAX_ITEMS:
                    return ERR_SHAPE, True
            elif isinstance(args, dict) and set(args) == {"file", "section"}:
                items = [args]
            else:
                return ERR_SHAPE, True
            parts, ok = [], False
            for item in items:
                text, err = self._one(item)
                parts.append(text)
                ok = ok or not err
            return "\n\n".join(parts), not ok

    def _one(self, item) -> tuple[str, bool]:
        if not isinstance(item, dict) or set(item) != {"file", "section"}:
            return ERR_SHAPE, True
        file, section = item.get("file"), item.get("section")
        if file not in FILE_KEYS:
            return ERR_FILE, True
        pattern = TERM_RE if file == "glossary" else SECTION_RE
        if not isinstance(section, str) or not pattern.match(section):
            return ERR_SECTION, True
        sec = self._docs.get(file, section)
        if sec is None:
            return ERR_MISSING, True
        text = sec.framed(label_of(file))
        n = nbytes(text)
        if n > DOC_READ_MAX_BYTES or self.used_bytes + n > DOC_REQUEST_MAX_BYTES:
            return ERR_TOO_MUCH, True
        self.used_bytes += n
        self.reads += 1
        return text, False
