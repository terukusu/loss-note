"""当時のチャートの指標の設定（#446・設計書 C136・ADR-0039）の列挙と範囲。

画面の ``core/chart-settings.ts`` と同じ（共有の fixture ``chart-settings.json`` で突き合わせる）。既定は画面だけが持つ:
保存していなければ ``None`` を返す。
"""

INDICATORS = ("ema", "ichimoku", "rsi", "stoch", "macd")
# 図に出す / 出さないを選べるもの（指標と、保有中の含み損益の段。#462・C140）
SHOW = (*INDICATORS, "pnl")
# 線の色の ID（値はテーマごとのトークン）。判定の段の色（緑・橙・赤）と取り違える色は置かない
COLORS = ("sky", "blue", "purple", "magenta", "pink", "gray")
COLOR_KEYS = ("ema1", "ema2", "ema3", "rsi", "stochK", "stochD", "macd", "macdSignal",
              "ichiTenkan", "ichiKijun", "ichiLagging", "ichiSpanA", "ichiSpanB")  # fmt: skip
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
    "ichiTenkan": (2, 100),
    "ichiKijun": (2, 100),
    "ichiSpan": (2, 100),
    "ichiShift": (2, 100),
}
# 後から足した鍵（含み損益 #462・一目均衡表 #477）。前からの画面は送らないので任意（無ければ画面が初めの値で読む）
LATER = {
    "show": ("pnl", "ichimoku"),
    "periods": ("ichiTenkan", "ichiKijun", "ichiSpan", "ichiShift"),
    "colors": ("ichiTenkan", "ichiKijun", "ichiLagging", "ichiSpanA", "ichiSpanB"),
}


def settings_of(doc: dict | None) -> dict | None:
    """保存の文書 → 設定（未保存は None）"""
    value = (doc or {}).get("settings")
    return value if isinstance(value, dict) else None


def carried(now: dict | None, doc: dict) -> dict:
    """書く文書。後から足した鍵を知らない画面の保存で、保存済みの選択を消さない"""
    saved = settings_of(now) or {}
    settings = dict(doc["settings"])
    for part, keys in LATER.items():
        old = saved.get(part) or {}
        kept = {k: old[k] for k in keys if k in old and k not in settings[part]}
        if kept:
            settings[part] = {**settings[part], **kept}
    return {**doc, "settings": settings}
