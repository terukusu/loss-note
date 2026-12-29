"""R5 検査（#366）。純関数。L / S は見ない。

- 価格のあるエントリーと決済のそれぞれで、その時刻を含む足（開始 ≤ t ＜ 開始 + 時間足の長さ）の安値〜高値から外れた幅が
  その価格の 0.5% 以下。超えたら ``priceMismatch``、含む足が無ければ ``noBarAtTime``
- 応答の通貨と銘柄の価格の通貨（設定があるとき）が違えば ``currencyMismatch``（応答に通貨が無いときも合うとみなさない）
- 原資産の価格の無いエントリー・決済（C108）は価格を見ない
- 決済が日付だけ（``exit.dateOnly is True``）の取引は決済の点を見ない（時刻は作った日の終わり。#393・C118）
- 記号が自動の株の記号（``TSE:`` + 銘柄コード。``symbols.auto_stock``）の取引は、時刻を含む足が無い点（昼休み・
  大引けの後・PTS の夜間・出来高の無い足）を見ない。含む足がある点は 0.5% で見る（#393・C118。記号は銘柄コードから
  決まり取り違えの余地が小さい）。照らした点の数は ``checked_points`` で数え、0 で付けた件数を報告に出す
- 足を持つ取引（オプション）は、価格の幅を見ず時刻を含む足があるかだけを見る（原資産の価格は現物の指数で入ることがあり、
  mini の先物の足と基差で 0.5% を超えうる。記号は足の限月から決まる）。許容が None のときも同じ（アプリがオプションに
  日経 225 の足を当てるとき。#443・C137）
"""

from loss_note_api.bars_attach.slicing import containing

TOLERANCE = 0.005


def price_issue(rows: list[dict], t_ms: int, price: float, tf: str,
                tolerance: float | None = TOLERANCE) -> str | None:  # fmt: skip
    """tolerance が None なら価格を照らさず、時刻を含む足があるかだけを見る"""
    bar = containing(rows, t_ms, tf)
    if bar is None:
        return "noBarAtTime"
    if tolerance is None:
        return None
    gap = max(bar["low"] - price, price - bar["high"], 0)
    return "priceMismatch" if gap > abs(price) * tolerance else None


def currency_issue(resp_currency: str | None, price_currency: str | None) -> str | None:
    if not price_currency:
        return None
    return None if resp_currency is not None and resp_currency.upper() == price_currency.upper() else "currencyMismatch"


def points_of(record: dict) -> list[tuple[int, float]]:
    """価格と時刻のあるエントリーと決済 → (時刻, 価格)。日付だけの決済は含めない"""
    exit_ = record.get("exit") or {}
    out = []
    for p in [*(record.get("entries") or []), {} if exit_.get("dateOnly") is True else exit_]:
        t, price = p.get("time"), p.get("price")
        if isinstance(t, int) and isinstance(price, int | float) and not isinstance(price, bool):
            out.append((t, price))
    return out


def trade_issue(rows: list[dict], record: dict, tf: str, resp_currency: str | None,
                price_currency: str | None, *, stock: bool = False,
                tolerance: float | None = TOLERANCE) -> str | None:  # fmt: skip
    """通貨 → 価格（時刻の順）の最初の理由（無ければ None）。stock = 自動の株の記号の取引（含む足の無い点を見ない）。
    tolerance = 許容（取り出し元の記号ごとに広いものがある。chart_symbols.Symbol）"""
    issue = currency_issue(resp_currency, price_currency)
    if issue:
        return issue
    if record.get("legs"):
        tolerance = None
    for t, price in points_of(record):
        if stock and containing(rows, t, tf) is None:
            continue
        if issue := price_issue(rows, t, price, tf, tolerance):
            return issue
    return None


def checked_points(rows: list[dict], record: dict, tf: str, *, stock: bool = False) -> int:
    """照らした点の数（``trade_issue`` が見る点。stock なら含む足の無い点を数えない）"""
    return sum(1 for t, _ in points_of(record) if not stock or containing(rows, t, tf) is not None)
