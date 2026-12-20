"""R5 検査（#366）。純関数。L / S は見ない。

- 価格のあるエントリーと決済のそれぞれで、その時刻を含む足（開始 ≤ t ＜ 開始 + 時間足の長さ）の安値〜高値から外れた幅が
  その価格の 0.1% 以下。超えたら ``priceMismatch``、含む足が無ければ ``noBarAtTime``
- 応答の通貨と銘柄の価格の通貨（設定があるとき）が違えば ``currencyMismatch``（応答に通貨が無いときも合うとみなさない）
- 原資産の価格の無いエントリー・決済（C108）は価格を見ない
- 足を持つ取引（オプション）は、価格の幅を見ず時刻を含む足があるかだけを見る（原資産の価格は現物の指数で入ることがあり、
  mini の先物の足と基差で 0.1% を超えうる。記号は足の限月から決まる）
"""

from loss_note_api.bars_attach.slicing import containing

TOLERANCE = 0.001


def price_issue(rows: list[dict], t_ms: int, price: float, tf: str) -> str | None:
    bar = containing(rows, t_ms, tf)
    if bar is None:
        return "noBarAtTime"
    gap = max(bar["low"] - price, price - bar["high"], 0)
    return "priceMismatch" if gap > abs(price) * TOLERANCE else None


def currency_issue(resp_currency: str | None, price_currency: str | None) -> str | None:
    if not price_currency:
        return None
    return None if resp_currency is not None and resp_currency.upper() == price_currency.upper() else "currencyMismatch"


def points_of(record: dict) -> list[tuple[int, float]]:
    """価格と時刻のあるエントリーと決済 → (時刻, 価格)"""
    out = []
    for p in [*(record.get("entries") or []), record.get("exit") or {}]:
        t, price = p.get("time"), p.get("price")
        if isinstance(t, int) and isinstance(price, int | float) and not isinstance(price, bool):
            out.append((t, price))
    return out


def trade_issue(rows: list[dict], record: dict, tf: str, resp_currency: str | None,
                price_currency: str | None) -> str | None:  # fmt: skip
    """通貨 → 価格（時刻の順）の最初の理由（無ければ None）"""
    issue = currency_issue(resp_currency, price_currency)
    if issue:
        return issue
    legs = bool(record.get("legs"))
    for t, price in points_of(record):
        if legs:
            issue = None if containing(rows, t, tf) is not None else "noBarAtTime"
        else:
            issue = price_issue(rows, t, price, tf)
        if issue:
            return issue
    return None
