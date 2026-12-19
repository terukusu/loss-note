"""合成の約定の履歴（#364・設計書 C107）: 場面の表 → 描く中身（synthetic.Layout）と正解。純関数（乱数・I/O なし）。

値・銘柄名・会社の名前はすべて架空（「架空先物A」「架空証券 X」など）。実在の会社の画面の配色・ロゴは入れず、
約定の履歴の
**書き方の形**（新規と決済が別の行・「新規買」「決済売」の言葉・欄の並び・日時の書き方・時間帯）だけを真似る。

場面:

- f01: 年 / 月 / 日（日本時間）・新規と決済が別の行・L と S・損益は決済の行だけ
- f02: 日 / 月 / 年・GMT・「建」「返済」の言葉・手数料の欄が 2 つ
- f03: 1 回の新規を 2 回に分けて決済（部分の決済）と、2 回の新規を 1 回で決済
- f04: 注文の種類の欄（逆指値・成行・指値）と、小数・桁区切りのある大きな数
- f05: オプションの約定の行（限月・P / C・行使価格）と先物の行が混ざる
- f06: 1 行に建値と決済値の両方がある行（決済明細の形）が混ざる
- f07: 31 行以上（上から 30 行だけを返し truncated）
- f08: 約定の履歴でない画像（口座の残高の表）

正解の行は送り口の検査済みの形（``fill_history.check_result`` の出力と同じ鍵の名前）で持つ。値は書かれたまま。
"""

from dataclasses import dataclass

from .synthetic import Layout

TITLE = "約定の履歴（合成・架空の値）"
ISSUER = "架空証券 X"
SCORED = ("symbol", "action", "side_written", "time", "time_zone", "price", "qty", "pnl", "order_type", "form")


@dataclass(frozen=True)
class Fill:
    """架空の 1 約定。time は YYYY-MM-DDTHH:MM（正解の形）。fees は欄ごと"""

    symbol: str
    action: str  # open / close
    side_written: str  # buy / sell
    time: str
    price: str
    qty: str
    pnl: str | None = None
    fees: tuple[str, ...] = ()
    order_type: str = "unknown"
    form: str = "fill"
    entry_price: str | None = None  # round_trip の建値（描くだけ）


@dataclass(frozen=True)
class FillCase:
    file: str
    style: str  # ymd / dmy / not_fills
    fills: tuple[Fill, ...]
    order_type_column: bool = False
    fee_columns: int = 1

    @property
    def truncated(self) -> bool:
        return len(self.fills) > 30


def _f(symbol, action, side, time, price, qty, pnl=None, **kw) -> Fill:
    return Fill(symbol, action, side, time, price, qty, pnl, **kw)


def _many(n: int) -> tuple[Fill, ...]:
    """f07: n 行（新規買 → 決済売を繰り返す。決まった数列）"""
    out = []
    for i in range(n):
        day = 1 + i // 8
        hh = 9 + (i % 8)
        t = f"2026-11-{day:02d}T{hh:02d}:{(i * 7) % 60:02d}"
        if i % 2 == 0:
            out.append(_f("架空先物A", "open", "buy", t, f"{100 + i}.0", "1"))
        else:
            out.append(_f("架空先物A", "close", "sell", t, f"{100 + i}.5", "1", pnl=f"{500 + i * 10}"))
    return tuple(out)


CASES: tuple[FillCase, ...] = (
    FillCase("f01.png", "ymd", (
        _f("架空先物A", "open", "buy", "2026-11-04T09:12", "38250", "2", fees=("110",)),
        _f("架空先物A", "close", "sell", "2026-11-04T10:40", "38190", "2", pnl="-12000", fees=("110",)),
        _f("架空先物B", "open", "sell", "2026-11-05T13:05", "2450.5", "1", fees=("55",)),
        _f("架空先物B", "close", "buy", "2026-11-05T14:20", "2440.0", "1", pnl="10500", fees=("55",)),
    )),
    FillCase("f02.png", "dmy", (
        _f("KAKUUA", "open", "buy", "2026-11-03T08:30", "152.340", "10000", fees=("0", "0")),
        _f("KAKUUA", "close", "sell", "2026-11-03T11:05", "152.110", "10000", pnl="-2300", fees=("0", "0")),
        _f("KAKUUA", "open", "sell", "2026-11-07T02:15", "151.900", "5000", fees=("0", "0")),
        _f("KAKUUA", "close", "buy", "2026-11-07T04:45", "151.700", "5000", pnl="1000", fees=("0", "0")),
    ), fee_columns=2),
    FillCase("f03.png", "ymd", (
        _f("架空先物A", "open", "buy", "2026-11-10T09:00", "38000", "3"),
        _f("架空先物A", "close", "sell", "2026-11-10T09:45", "38100", "1", pnl="10000"),
        _f("架空先物A", "close", "sell", "2026-11-10T10:30", "37950", "2", pnl="-10000"),
        _f("架空先物B", "open", "sell", "2026-11-11T13:00", "2460.0", "1"),
        _f("架空先物B", "open", "sell", "2026-11-11T13:20", "2465.0", "1"),
        _f("架空先物B", "close", "buy", "2026-11-11T14:10", "2455.0", "2", pnl="15000"),
    )),
    FillCase("f04.png", "ymd", (
        _f("架空指数C", "open", "buy", "2026-11-12T22:31", "44,125.5", "1", order_type="market"),
        _f("架空指数C", "close", "sell", "2026-11-12T23:02", "44,050.0", "1", pnl="-11,325", order_type="stop"),
        _f("架空指数C", "open", "sell", "2026-11-13T21:10", "44,300.0", "2", order_type="limit"),
        _f("架空指数C", "close", "buy", "2026-11-13T22:40", "44,180.5", "2", pnl="35,850", order_type="market"),
    ), order_type_column=True),
    FillCase("f05.png", "ymd", (
        _f("架空指数A 12月限 P 37000", "open", "buy", "2026-11-17T09:05", "120", "1", form="option"),
        _f("架空先物A", "open", "buy", "2026-11-17T09:30", "38300", "1"),
        _f("架空指数A 12月限 P 37000", "close", "sell", "2026-11-17T11:00", "95", "1", pnl="-25000", form="option"),
        _f("架空先物A", "close", "sell", "2026-11-17T11:15", "38360", "1", pnl="6000"),
    )),
    FillCase("f06.png", "ymd", (
        _f("架空先物B", "open", "buy", "2026-11-18T09:10", "2470.0", "1"),
        _f("架空先物B", "close", "sell", "2026-11-18T10:00", "2475.5", "1", pnl="5500"),
        _f("架空先物A", "close", "sell", "2026-11-18T13:40", "38420", "1", pnl="-8000", form="round_trip",
           entry_price="38500"),
    )),
    FillCase("f07.png", "ymd", _many(32)),
    FillCase("f08.png", "not_fills", ()),
)


def _num(s: str | None):
    """書かれた数 → 正解の数（桁区切りを除く。整数は int）"""
    if s is None:
        return None
    v = s.replace(",", "")
    return float(v) if "." in v else int(v)


def answer_row(f: Fill, style: str) -> dict:
    return {
        "symbol": f.symbol,
        "action": f.action,
        "side_written": f.side_written,
        "time": f.time,
        "time_zone": "GMT" if style == "dmy" else "JST",
        "price": _num(f.price),
        "qty": _num(f.qty),
        "pnl": _num(f.pnl),
        "order_type": f.order_type,
        "form": f.form,
    }


def answers() -> dict:
    return {
        "images": [
            {
                "file": c.file,
                "kind": "not_fills" if c.style == "not_fills" else "fills",
                "truncated": c.truncated,
                "rows": [answer_row(f, c.style) for f in c.fills[:30]],
            }
            for c in CASES
        ]
    }


def manifest() -> dict:
    return {
        "note": "合成の約定の履歴（架空の値）。python -m statement_eval generate-fills で作り直す",
        "images": [
            {"file": c.file, "style": c.style, "rows": len(c.fills), "order_type_column": c.order_type_column}
            for c in CASES
        ],
    }


_ACTION_WORD = {
    ("ymd", "open", "buy"): "新規買",
    ("ymd", "open", "sell"): "新規売",
    ("ymd", "close", "buy"): "決済買",
    ("ymd", "close", "sell"): "決済売",
    ("dmy", "open", "buy"): "建 / 買",
    ("dmy", "open", "sell"): "建 / 売",
    ("dmy", "close", "buy"): "返済 / 買",
    ("dmy", "close", "sell"): "返済 / 売",
}
ORDER_WORD = {"stop": "逆指値", "market": "成行", "limit": "指値", "unknown": ""}


def _when(t: str, style: str) -> str:
    d, hm = t.split("T")
    y, m, dd = d.split("-")
    return f"{dd}/{m}/{y} {hm}" if style == "dmy" else f"{y}/{m}/{dd}\n{hm}"


def layout(c: FillCase) -> Layout:
    """約定の履歴の見た目の中身（セルの文字列）"""
    if c.style == "not_fills":
        return Layout(
            title="口座の残高（合成・架空の値）",
            subtitle="残高の推移",
            columns=("日付", "預り金", "評価損益", "必要証拠金"),
            cells=(
                ("2026/11/01", "1,000,000", "0", "0"),
                ("2026/11/02", "1,012,000", "-3,000", "150,000"),
                ("2026/11/03", "1,009,500", "2,500", "150,000"),
            ),
            issuer=ISSUER,
        )
    tz = "GMT" if c.style == "dmy" else "日本時間"
    cols = [f"約定日時 ({tz})", "銘柄", "売買", "数量", "約定価格"]
    cols += [f"手数料{i + 1}" for i in range(c.fee_columns)] if c.fee_columns > 1 else ["手数料"]
    cols += ["損益 (円)"]
    if c.order_type_column:
        cols.insert(5, "注文")
    cells = []
    for f in c.fills:
        price = f.price if f.form != "round_trip" else f"建 {f.entry_price}\n決済 {f.price}"
        row = [_when(f.time, c.style), f.symbol, _ACTION_WORD[(c.style, f.action, f.side_written)], f.qty, price]
        fees = list(f.fees) + [""] * (c.fee_columns - len(f.fees))
        row += fees[: c.fee_columns]
        row += [f.pnl or ""]
        if c.order_type_column:
            row.insert(5, ORDER_WORD[f.order_type])
        cells.append(tuple(row))
    return Layout(title=TITLE, subtitle=f"約定一覧・時刻は{tz}", columns=tuple(cols), cells=tuple(cells),
                  issuer=ISSUER)
