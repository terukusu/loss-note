"""約定の履歴の読み取り（Issue #364・ADR-0033。設計書 7.5・C107）。

約定の履歴 = 新規と決済の約定が別の行に並ぶ画面（決済明細の「1 行 = 建てて決済した 1 組」とは形が違う）。
1 枚の画像から 1 行 = 1 つの約定を読む。新規と決済の突き合わせ（取引に組む）は画面の純関数
（``core/fill-match.ts``）が AI を使わずに行う。

- AI は書かれたまま返す: 新規 / 決済（``action``）・書かれた売買の向き（``side_written``）・約定の時刻
  （明細の時間帯のまま）・時間帯・価格・数量・手数料の欄・損益・通貨・注文の種類・行の形（``form``）
- 向き（L / S）への直しはこの純関数（``values.opened_side``。新規の向きは建玉そのもの、決済の向きは反対の
  建玉を閉じる。C27）
- 時刻の換算・範囲の外の欄の扱い・手数料の合計は明細の読み取り（``normalize``）と同じ
- 1 枚 30 行まで（``MAX_ROWS``。明細の 20 とは別の定数）。31 行以上写っていれば AI は上から 30 行と ``truncated``
- オプションの約定の行（``form`` = option）は原資産の名前・限月（年と月）・P / C・行使価格も読む（#377・設計書 C109）。
  欄の形と検査は決済明細の読み取りと同じ（``result._OPTION_SCHEMA``・``check_option``）。応答はオプションの行にだけ
  ``option``（限月は「YYYY-MM」。年が書かれていなければ、その行の約定の日（日本時間）から明細と同じ規則で補う =
  ``values.expiry_of``）。オプションの行の価格（プレミアム）は 0 を受ける（足の建値・決済値は 0 以上。設計書 4.7）
- 会社の名前・口座番号・残高は読まない（明細の特徴の覚え #66 は使わない）
- 形に合わない結果は全体を捨てる（``Bad``。値を持たない）

I/O・時刻・乱数を持たない。
"""

from typing import Any

from .normalize import MAX_ABS, _time, opened_for_expiry
from .result import (
    _CURRENCY_RE,
    _ISO_MINUTE_RE,
    _OPTION_SCHEMA,
    MAX_FEES,
    MAX_SYMBOL_LEN,
    UNKNOWN_CURRENCY,
    Bad,
    _is_num,
    _symbol_ok,
    check_option,
)
from .task import ReadTask
from .values import ORDER_TYPES, expiry_of, opened_side, sum_fees, time_key

TOOL_NAME = "report_fills"
MAX_ROWS = 30
KINDS = ("fills", "not_fills")
ACTIONS = ("open", "close")
SIDE_WRITTEN = ("buy", "sell")
TIME_ZONES = ("GMT", "JST", "UTC", "unknown")
# fill = 1 つの約定の行 / option = オプションの約定 / round_trip = 1 行に建値と決済値の両方がある決済明細の形
FORMS = ("fill", "option", "round_trip")
ROW_KEYS = (
    "symbol",
    "action",
    "side_written",
    "time",
    "time_zone",
    "price",
    "qty",
    "fees",
    "pnl",
    "pnl_currency",
    "order_type",
    "form",
    "option",
)

FILL_SYSTEM = """\
あなたは証券会社・FX / CFD 会社の約定の履歴（約定一覧）の画像から、約定の事実だけを読み取る係です。
答えは必ずツール report_fills を 1 回だけ呼んで返し、文章では答えません。

# 読み方
- 1 行 = 1 つの約定です。新規（建て）の約定と決済（返済）の約定は別の行です。上から順に返します
- 約定の履歴でない画像なら kind = "not_fills"、rows = [] にします
- 31 行以上写っていれば上から 30 行だけを返し、truncated = true にします（ほかは false）
- 欄に無いもの・読めないものは null にします。推測で埋めません
- 数は画面のとおりに返します（計算しない）。桁区切り・通貨の記号は除き、マイナスの記号（-・−・▲・△）は負の数にします
- action: 「新規」「新規建」「建」なら open、「決済」「返済」「仕切」「手仕舞い」なら close。どちらとも読めなければ null
- side_written: 書かれた売買の向き（買 = buy、売 = sell）。「決済売」なら sell、「新規買」なら buy。言い換えません
- time は約定の日時を、書かれた並び（日 / 月 / 年 か 年 / 月 / 日 か）を見分けて YYYY-MM-DDTHH:MM に並べ替えます。
  時間帯の換算はしません。time_zone には書かれた時間帯（GMT・JST・UTC）を、書かれていなければ unknown を入れます
- price は約定の価格、qty は約定の数量（枚・ロット・株）です
- fees は手数料・消費税の欄を、欄ごとに 1 つの数として配列で返します。合計しません。欄が無ければ null です
- pnl は書かれた損益（決済の行。新規の行は null）、pnl_currency は損益と手数料の通貨を英字 3 文字で
  （円・¥ なら JPY、$ なら USD）、書かれていなければ unknown です
- order_type は注文の種類です。「逆指値」「ストップ」なら stop、「成行」なら market、「指値」なら limit、
  書かれていなければ unknown です
- form: ふつうの約定の行は fill。限月・P / C・行使価格のあるオプションの約定は option。1 行に建値と決済値の両方が
  ある行（決済明細の形）は round_trip（price は決済値、qty は数量にします）

# オプションの約定の行
- form = option の行だけ option を返し、ほかの行は null です。symbol は今どおり書かれたまま返します
  - underlying: 銘柄名から限月・P / C・行使価格を除いた部分（書かれたまま。例「日経225OP」）
  - expiry_year・expiry_month: 限月の年と月（書かれたまま。年が 2 桁なら 2 桁、無ければ null）
  - put_call: プットは put、コールは call。strike: 行使価格
- price はプレミアム（約定の価格）のまま返します。0 と書かれていれば 0 です

# 返さないもの
- 会社の名前・氏名・口座番号・注文番号・残高・証拠金など、約定の事実の欄以外は返しません
"""

FILL_USER_TEXT = "この約定の履歴の画像を読み取り、report_fills を 1 回だけ呼んで返してください。"

TOOL_DESCRIPTION = "約定の履歴から読み取った約定を 1 行ずつ返す。答えはこのツールを 1 回だけ呼んで返す"

_NUM = {"type": ["number", "null"]}

TOOL_INPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["kind", "truncated", "rows"],
    "properties": {
        "kind": {"type": "string", "enum": list(KINDS)},
        "truncated": {"type": "boolean"},
        "rows": {
            "type": "array",
            "maxItems": MAX_ROWS,
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": list(ROW_KEYS),
                "properties": {
                    "symbol": {"type": ["string", "null"], "maxLength": MAX_SYMBOL_LEN},
                    "action": {"type": ["string", "null"], "enum": [*ACTIONS, None]},
                    "side_written": {"type": ["string", "null"], "enum": [*SIDE_WRITTEN, None]},
                    "time": {"type": ["string", "null"], "description": "YYYY-MM-DDTHH:MM（書かれた時間帯のまま）"},
                    "time_zone": {"type": ["string", "null"], "enum": [*TIME_ZONES, None]},
                    "price": _NUM,
                    "qty": _NUM,
                    "fees": {"type": ["array", "null"], "maxItems": MAX_FEES, "items": {"type": "number"}},
                    "pnl": _NUM,
                    "pnl_currency": {"type": "string", "description": "英字 3 文字（JPY・USD など）か unknown"},
                    "order_type": {"type": "string", "enum": list(ORDER_TYPES)},
                    "form": {"type": "string", "enum": list(FORMS)},
                    "option": _OPTION_SCHEMA,
                },
            },
        },
    },
}


def _enum(v, path: str, allowed: tuple, nullable: bool = True):
    if v is None and nullable:
        return None
    if not isinstance(v, str) or v not in allowed:
        raise Bad(path, "enum")
    return v


def check_row(row, path: str) -> dict:
    """1 行の検査。形が外れたら Bad。長すぎる・許さない文字の銘柄の名前はその欄だけ None（C21）"""
    if not isinstance(row, dict):
        raise Bad(path, "type")
    for k in row:
        if k not in ROW_KEYS:
            raise Bad(f"{path}.<unknown>", "unknown_key")
    sym = row.get("symbol")
    if sym is not None and not isinstance(sym, str):
        raise Bad(f"{path}.symbol", "type")
    out: dict[str, Any] = {"symbol": sym if isinstance(sym, str) and _symbol_ok(sym) else None}
    out["action"] = _enum(row.get("action"), f"{path}.action", ACTIONS)
    out["side_written"] = _enum(row.get("side_written"), f"{path}.side_written", SIDE_WRITTEN)
    out["time_zone"] = _enum(row.get("time_zone"), f"{path}.time_zone", TIME_ZONES)
    t = row.get("time")
    if t is not None and (not isinstance(t, str) or not _ISO_MINUTE_RE.match(t) or time_key(t) is None):
        raise Bad(f"{path}.time", "format")
    out["time"] = t
    for k in ("price", "qty", "pnl"):
        v = row.get(k)
        if v is not None and not _is_num(v):
            raise Bad(f"{path}.{k}", "type")
        out[k] = v
    fees = row.get("fees")
    if fees is not None:
        if not isinstance(fees, list) or len(fees) > MAX_FEES or not all(_is_num(x) for x in fees):
            raise Bad(f"{path}.fees", "type")
        fees = list(fees)
    out["fees"] = fees
    cur = row.get("pnl_currency")
    out["pnl_currency"] = cur if isinstance(cur, str) and _CURRENCY_RE.fullmatch(cur) else UNKNOWN_CURRENCY
    out["order_type"] = _enum(row.get("order_type", "unknown"), f"{path}.order_type", ORDER_TYPES, nullable=False)
    out["form"] = _enum(row.get("form", "fill"), f"{path}.form", FORMS, nullable=False)
    out["option"] = check_option(row.get("option"), f"{path}.option")
    return out


def check_result(tool_input) -> dict:
    """report_fills の入力 → {"kind", "truncated", "rows"}（検査済み）。31 行以上・形の外は Bad（値を持たない）。
    not_fills の行は捨てる"""
    path = "result"
    if not isinstance(tool_input, dict):
        raise Bad(path, "type")
    for k in tool_input:
        if k not in ("kind", "truncated", "rows"):
            raise Bad(f"{path}.<unknown>", "unknown_key")
    kind = _enum(tool_input.get("kind"), f"{path}.kind", KINDS, nullable=False)
    truncated = tool_input.get("truncated", False)
    if not isinstance(truncated, bool):
        raise Bad(f"{path}.truncated", "type")
    rows = tool_input.get("rows", [])
    if not isinstance(rows, list):
        raise Bad(f"{path}.rows", "type")
    if len(rows) > MAX_ROWS:
        raise Bad(f"{path}.rows", "size")
    checked = [check_row(r, f"{path}.rows[{i}]") for i, r in enumerate(rows)]
    fills = kind == "fills"
    return {"kind": kind, "truncated": truncated if fills else False, "rows": checked if fills else []}


_FORM_OUT = {"fill": "fill", "option": "option", "round_trip": "roundTrip"}


def _positive(v):
    return v if v is not None and 0 < v <= MAX_ABS else None


def _bounded(v):
    return v if v is not None and abs(v) <= MAX_ABS else None


def _non_negative(v):
    return v if v is not None and 0 <= v <= MAX_ABS else None


def _option(row: dict) -> dict:
    """オプションの行の応答の欄（Issue #377）。決済明細の ``normalize._option`` と同じ形から、明細だけの欄（足の向き・
    まとまりの番号）を除いたもの。限月の年が無ければ、その行の約定の日（日本時間。時間帯が読めなければ書かれた日）から補う。
    AI が欄を返さなかったオプションの行も同じ鍵をすべて null で持つ（画面が組めない行として数える）"""
    opt = row.get("option") or {}
    opened = opened_for_expiry(row.get("time"), row.get("time_zone"))
    expiry, inferred = expiry_of(opt.get("expiry_year"), opt.get("expiry_month"), opened)
    return {
        "underlying": opt.get("underlying"),
        "expiry": expiry,
        "expiryYearInferred": inferred,
        "putCall": opt.get("put_call"),
        "strike": _positive(opt.get("strike")),
    }


def fill_side(action: str | None, side_written: str | None) -> str | None:
    """新規 / 決済 × 書かれた向き → 建玉の向き（新規買 = L・新規売 = S・決済売 = L・決済買 = S）。直せなければ None"""
    if action == "open":
        return opened_side(side_written, "position")
    if action == "close":
        return opened_side(side_written, "close")
    return None


def normalize_row(row: dict) -> dict:
    """``check_row`` を通った 1 行 → 応答の 1 行。鍵の集合はオプションでない行で常に同じ（#364 の形のまま）、
    オプションの行（form = option）だけ ``option`` を足す。暦にない日時は Bad"""
    option = (row.get("form") or "fill") == "option"
    fees = row.get("fees")
    if fees is not None and any(abs(x) > MAX_ABS for x in fees):
        fees = None
    total = sum_fees(list(fees)) if fees is not None else None
    fees_total = None if total is None else (int(total) if total == total.to_integral_value() else float(total))
    out = {
        "symbol": row.get("symbol"),
        "action": row.get("action"),
        "side": fill_side(row.get("action"), row.get("side_written")),
        "time": _time(row.get("time"), row.get("time_zone")),
        # オプションの行の価格（プレミアム）は 0 を受ける（足の建値・決済値は 0 以上。設計書 4.7）
        "price": _non_negative(row.get("price")) if option else _positive(row.get("price")),
        "quantity": _positive(row.get("qty")),
        "fees": None if fees is None else list(fees),
        "feesTotal": fees_total,
        "pnl": _bounded(row.get("pnl")),
        "pnlCurrency": row.get("pnl_currency") or UNKNOWN_CURRENCY,
        "orderType": row.get("order_type") or "unknown",
        # 応答の値は API のほかの列挙と同じ camelCase（notFills と同じ）
        "form": _FORM_OUT[row.get("form") or "fill"],
    }
    if option:
        out["option"] = _option(row)
    return out


def normalize_fills(checked: dict) -> dict:
    """``check_result`` の出力 → API の応答 {"kind": "fills" | "notFills", "truncated", "rows"}。行の順序を保つ"""
    if checked.get("kind") != "fills":
        return {"kind": "notFills", "truncated": False, "rows": []}
    return {
        "kind": "fills",
        "truncated": bool(checked.get("truncated")),
        "rows": [normalize_row(r) for r in checked.get("rows") or []],
    }


FILL_TASK = ReadTask(
    system=FILL_SYSTEM,
    user_text=FILL_USER_TEXT,
    tool_name=TOOL_NAME,
    tool_description=TOOL_DESCRIPTION,
    input_schema=TOOL_INPUT_SCHEMA,
    check=check_result,
)
