"""当時のチャートの指標の設定（#446・設計書 C136・ADR-0039）の列挙と範囲。

画面の ``core/chart-settings.ts`` と同じ（共有の fixture ``chart-settings.json`` で突き合わせる）。既定は画面だけが持つ:
保存していなければ ``None`` を返す。
"""

INDICATORS = ("ema", "rsi", "stoch", "macd")
# 線の色の ID（値はテーマごとのトークン）。判定の段の色（緑・橙・赤）と取り違える色は置かない
COLORS = ("sky", "blue", "purple", "magenta", "pink", "gray")
COLOR_KEYS = ("ema1", "ema2", "ema3", "rsi", "stochK", "stochD", "macd", "macdSignal")
PERIODS = {
    "ema1": (2, 100),
    "ema2": (2, 100),
    "ema3": (2, 100),
    "rsi": (2, 100),
    "stochK": (2, 100),
    "stochSmooth": (1, 20),
    "stochD": (1, 20),
    "macdFast": (2, 100),
    "macdSlow": (2, 100),
    "macdSignal": (2, 100),
}


def settings_of(doc: dict | None) -> dict | None:
    """保存の文書 → 設定（未保存は None）"""
    value = (doc or {}).get("settings")
    return value if isinstance(value, dict) else None
