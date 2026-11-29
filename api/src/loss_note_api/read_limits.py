"""AI の 1 日の上限（Issue #44・ADR-0010、Issue #51・ADR-0014）の純関数。I/O・時刻・乱数を持たない（時刻は引数）。

- 日の区切りは日本時間の 0:00（UTC+9 の固定。日本に夏時間は無い）。日付は文書の ID（``YYYY-MM-DD``）
- 上限は 3 つ: 利用者ごとの回数（既定 30 回）・利用者ごとの費用（既定 3,000,000 µUSD = 3.00 USD。#51・#302）・全利用者の
  合計の費用（既定 5,000,000 µUSD = 5.00 USD。#302）。判定の順は 回数 → 利用者の費用 → 全体の費用。明細・チャートの
  読み取りと会話（#302）が同じ財布で数える（会話の分だけ上げた。EPIC #307 のオーナーの決定）
- 回数は種類ごと（#302 の決定）: 明細・チャートの読み取りは利用者ごとに 30 回を共有し（日の文書の ``count``）、会話は
  別に 50 回（``chatCount``。``count_limit``）。費用の 2 つ（利用者・全体）は種類によらず共有する。会話が明細の
  読み取りの回数を食わないため。会話の続きの要求（画面で実行した道具の結果を付けた要求）は回数に数えず、回数の上限でも止めない
  （``count_turn=False``。費用の 2 つは見る）
- 送る前に、その要求の費用の上界（予約額）を足して上限の内側のときだけ送る（等しいときは送る）
- 送った後は実額に直す（料金表の額と SDK の合計額の大きい方。どちらも無ければ予約額のまま = 多めに数える側）
- バイパスのリスト（#51）の利用者は、利用者ごとの回数・費用の上限を受けない。全体の上限（ブレーカー）は受ける。
  照らし方は使える利用者の許可リスト（``allowlist.py``）と同じ（確かめ済みのメールの完全一致）
- 金額は整数の µUSD（1 USD = 1,000,000）

上限の値とバイパスのリストは環境変数で受ける（#51・ADR-0014。ADR-0010 の決定 1 を上書き）。未設定・空なら既定値。
形の誤りは既定値に戻さず ``config_error`` に変数の名前を残し、読み取りの入口が 503 にする（閉じる側。下げるつもりの
誤記で高い既定値が効く経路を作らない）。テストは ``ReadLimits`` を差し込む。

使った量（#62）の応答は ``usage_of``（本人の日の文書だけから、判定と同じ数え方で作る。入口は ``ai_usage.py``）。
"""

import re
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal

from statement_read import app_settings, pricing
from statement_read.values import Usage

from loss_note_api import allowlist

JST = timezone(timedelta(hours=9))
PER_USER_DEFAULT = 30
PER_USER_CHAT_DEFAULT = 50
PER_USER_MICRO_USD_DEFAULT = 3_000_000
DAILY_MICRO_USD_DEFAULT = 5_000_000

# 環境変数の名前（#51。後の AI の振り返りも同じ財布で数える前提で AI と呼ぶ）
USER_COUNT_VAR = "LOSS_NOTE_AI_USER_DAILY_COUNT"
USER_CHAT_COUNT_VAR = "LOSS_NOTE_AI_USER_DAILY_CHAT_COUNT"
USER_USD_VAR = "LOSS_NOTE_AI_USER_DAILY_USD"
DAILY_USD_VAR = "LOSS_NOTE_AI_DAILY_USD"
BYPASS_EMAILS_VAR = "LOSS_NOTE_AI_BYPASS_EMAILS"

_COUNT = re.compile(r"[0-9]{1,6}")
_USD = re.compile(r"[0-9]{1,6}(\.[0-9]{1,6})?")
_MICRO = Decimal(1_000_000)

Decision = Literal["ok", "user", "user_spend", "spend"]


def _app_reserve() -> int:
    return pricing.reserve_micro_usd(app_settings.APP_MODEL, app_settings.APP_MAX_OUTPUT_TOKENS)


def _chart_reserve() -> int:
    """チャートの時間足の読み取り 1 回の費用の上界（種類ごとの指示・最大出力から出す。#27・ADR-0015）"""
    from statement_read.chart_timeframe import CHART_TASK

    return pricing.reserve_micro_usd(app_settings.APP_MODEL, app_settings.APP_CHART_MAX_OUTPUT_TOKENS, CHART_TASK)


@dataclass(frozen=True)
class ReadLimits:
    """上限の値。reserve_micro_usd は読み取り 1 回の費用の上界（アプリのモデル・最大出力から出す）。
    bypass はバイパスのリスト（正規化したメール。repr に出さない）。
    config_error は形の誤りの環境変数の名前（None = 誤り無し）"""

    per_user: int = PER_USER_DEFAULT
    daily_micro_usd: int = DAILY_MICRO_USD_DEFAULT
    reserve_micro_usd: int = field(default_factory=_app_reserve)
    model: str = app_settings.APP_MODEL
    per_user_micro_usd: int = PER_USER_MICRO_USD_DEFAULT
    bypass: frozenset[str] = field(default=frozenset(), repr=False)
    config_error: str | None = None
    # チャートの時間足の読み取りの予約額（#27。明細と同じ財布で、予約額だけ種類ごと）
    chart_reserve_micro_usd: int = field(default_factory=_chart_reserve)
    # 会話の利用者ごとの 1 日の回数（#302。読み取りの回数とは別。費用は共有）
    per_user_chat: int = PER_USER_CHAT_DEFAULT

    def for_chart(self) -> "ReadLimits":
        """チャートの時間足の読み取りの判定に使う上限（予約額だけをチャートの額に置き換えたもの）"""
        return replace(self, reserve_micro_usd=self.chart_reserve_micro_usd)

    def with_reserve(self, reserve_micro_usd: int) -> "ReadLimits":
        """予約額だけを置き換えた上限（会話の予約額は本文の大きさで要求ごとに変わる。#302）"""
        return replace(self, reserve_micro_usd=reserve_micro_usd)


def parse_count(raw: str) -> int | None:
    """回数の文字列（0〜999,999 の整数）→ 数。形が違えば None"""
    s = raw.strip()
    return int(s) if _COUNT.fullmatch(s) else None


def parse_usd(raw: str) -> int | None:
    """USD の文字列（整数部 6 桁まで・小数 6 桁まで・符号なし）→ 整数の µUSD。形が違えば None（浮動小数を通さない）"""
    s = raw.strip()
    if not _USD.fullmatch(s):
        return None
    return int(Decimal(s) * _MICRO)


def limits_from_env(env: Mapping[str, str]) -> ReadLimits:
    """環境変数 → 上限。未設定・空なら既定値。形の誤りがあれば最初の変数の名前を config_error に入れる
    （値は持たない）"""
    values: dict[str, int] = {}
    for var, key, parse in (
        (USER_COUNT_VAR, "per_user", parse_count),
        (USER_CHAT_COUNT_VAR, "per_user_chat", parse_count),
        (USER_USD_VAR, "per_user_micro_usd", parse_usd),
        (DAILY_USD_VAR, "daily_micro_usd", parse_usd),
    ):
        raw = env.get(var) or ""
        if not raw:
            continue
        got = parse(raw)
        if got is None:
            return ReadLimits(config_error=var)
        values[key] = got
    return ReadLimits(**values, bypass=allowlist.parse_allowlist(env.get(BYPASS_EMAILS_VAR)))


def is_bypass(claims: Mapping[str, object] | None, limits: ReadLimits) -> bool:
    """バイパスの利用者か。照らし方は許可リストと同じ（確かめ済みのメールがリストにあるときだけ）。リストが空なら誰も当たらない"""
    if not limits.bypass or claims is None:
        return False
    return allowlist.denial_reason(claims, limits.bypass) is None


def effective_user_micro(count: int, recorded: object, reserve_micro: int) -> int:
    """利用者の日の文書の金額 → 判定に使う計上額（#51）。0 以上の整数ならそのまま。欠け・負・整数でない値は
    「数えられない」として、その日の回数 × 予約額（1 回の費用の上界）に見積もる（多めに数える側）。
    欠けるのは #51 より前の文書と、切り戻した日に前のコードが文書を ``{count}`` で置き換えたとき。負になるのは、
    新しいコードの予約と精算の間に前のコードの予約が挟まり、精算の差し引きだけが残ったとき"""
    if isinstance(recorded, int) and not isinstance(recorded, bool) and recorded >= 0:
        return recorded
    return max(count, 0) * reserve_micro


def jst_day(now_ms: int) -> str:
    """エポックのミリ秒（UTC）→ 日本時間の日付 ``YYYY-MM-DD``"""
    return datetime.fromtimestamp(now_ms / 1000, UTC).astimezone(JST).date().isoformat()


def decide(
    user_count: int,
    spent_micro: int,
    limits: ReadLimits,
    *,
    user_spent_micro: int = 0,
    bypass: bool = False,
    count_turn: bool = True,
    count_limit: int | None = None,
) -> Decision:
    """その日の利用者の回数・全体の計上額（と利用者の計上額）→ 送るか。順は 回数（"user"）→ 利用者の費用
    （"user_spend"）→ 全体の費用（"spend"）。費用は 計上額 + 予約額 が上限を超えると止める（等しいときは送る）。
    bypass なら利用者の 2 つを飛ばす（全体は見る）。count_turn = False（会話の続きの要求。#302）は回数を見ない。
    count_limit は回数の上限（None = 読み取りの per_user。会話は per_user_chat を渡す）"""
    reserve = limits.reserve_micro_usd
    per_user = limits.per_user if count_limit is None else count_limit
    if not bypass:
        if count_turn and user_count >= per_user:
            return "user"
        if user_spent_micro + reserve > limits.per_user_micro_usd:
            return "user_spend"
    if spent_micro + reserve > limits.daily_micro_usd:
        return "spend"
    return "ok"


def settled_micro(usage: Usage | None, sdk_cost_usd: float | None, reserve: int, model: str) -> int:
    """送った後の実額（µUSD）。料金表の額と SDK の合計額の大きい方。どちらも取れなければ予約額（多めに数える側）"""
    amounts = []
    if usage is not None:
        a = pricing.cost_micro_usd(model, usage)
        if a is not None:
            amounts.append(a)
    if sdk_cost_usd is not None:
        b = pricing.usd_to_micro(sdk_cost_usd)
        if b is not None:
            amounts.append(b)
    return max(amounts) if amounts else reserve


# ── 使った量（Issue #62）──
# 本人の日の文書だけから作る（全体の日の文書は読まない = ほかの利用者の使い方を出さない）。全体の上限は「値」だけ返す
USAGE_MAX_DAYS = 31


def month_first_day(day: str) -> str:
    """日本時間の日付 ``YYYY-MM-DD`` → その月の 1 日"""
    return f"{day[:8]}01"


def _day_numbers(doc: Mapping[str, object], reserve_micro: int) -> tuple[int, int]:
    """日の文書 → (回数, 金額 µUSD)。回数は保存先の予約と同じく整数に直し（負は 0）、金額は判定と同じ見積もり
    （``effective_user_micro``。欠け・負は回数 × 予約額）"""
    raw = doc.get("count", 0)
    count = max(int(raw), 0) if isinstance(raw, int | float) and not isinstance(raw, bool) else 0
    return count, effective_user_micro(count, doc.get("microUsd"), reserve_micro)


def _chat_count(doc: Mapping[str, object]) -> int:
    """日の文書 → 会話の回数（``chatCount``。#302。整数に直し、負・型違いは 0）"""
    raw = doc.get("chatCount", 0)
    return max(int(raw), 0) if isinstance(raw, int | float) and not isinstance(raw, bool) else 0


def usage_of(today: str, days: Mapping[str, Mapping[str, object]], limits: ReadLimits, *, bypass: bool) -> dict:
    """本人の日の文書（日付 → 文書）→ 使った量の応答。今日はその日の文書、今月は今月 1 日〜今日の文書の和（ほかの日付の
    鍵は入れない）。blocked は今日の次の読み取りが本人の上限で止まるか（``decide`` の利用者の 2 段と同じ式。全体は
    見ない）。バイパスなら利用者の上限は None で、止まらない（全体の上限の値は返すが、全体の使った量は返さない）"""
    reserve = limits.reserve_micro_usd
    first = month_first_day(today)
    t_count, t_micro = _day_numbers(days.get(today, {}), reserve)
    t_chat = _chat_count(days.get(today, {}))
    m_count = m_micro = m_chat = 0
    for day, doc in days.items():
        if first <= day <= today and day.startswith(today[:8]):
            c, m = _day_numbers(doc, reserve)
            m_count += c
            m_micro += m
            m_chat += _chat_count(doc)
    return {
        "today": {"date": today, "count": t_count, "microUsd": t_micro},
        "month": {"month": today[:7], "count": m_count, "microUsd": m_micro},
        "limits": {
            "count": None if bypass else limits.per_user,
            "userMicroUsd": None if bypass else limits.per_user_micro_usd,
            "dailyMicroUsd": limits.daily_micro_usd,
        },
        "bypass": bypass,
        "blocked": {
            "count": not bypass and t_count >= limits.per_user,
            "microUsd": not bypass and t_micro + reserve > limits.per_user_micro_usd,
        },
        # 会話の回数（#303。読み取りの回数とは別の鍵 chatCount。金額は上の today / month に入っている）。blocked は次の
        # 新しい発言が本人の回数の上限で止まるか（decide の会話の回数の段と同じ式）
        "chat": {
            "today": t_chat,
            "month": m_chat,
            "limit": None if bypass else limits.per_user_chat,
            "blocked": not bypass and t_chat >= limits.per_user_chat,
        },
    }
