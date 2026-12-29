"""足の依頼の印（Issue #404・設計書 4.9・C120・ADR-0034 の追記）の純関数（I/O なし）。

取引の文書の最上位（``record`` の外）の ``barsRequest``。形は ``{requestedAt}``（依頼した時刻）で、管理用の道具が
足を付けられなかったときは ``{requestedAt, failure: {reason, at}}``（理由は ``FAILURE_REASONS``・``at`` は書いた時刻）。
``record``・``snapshot``・``schemaVersion`` は変えず、判定・R・集計に入らない（心理のタグ・Good / More・足の要約と
同じ作り）。

- 出す・出し直す: ``PUT /api/trades/{id}/bars-request``。前の印（理由も）を捨てて ``request_of(now)`` に置き換える。
  要約（``bars``）のある取引は 409 ``hasBars``、時刻のあるエントリーが無い取引は 400 ``noEntryTime``（``issue_of``）
- 取り消す: ``DELETE /api/trades/{id}/bars-request``。印が無ければ何も変えない
- 消え方: 足を付ける書き込み（``bars_write.put`` = 足の入口と管理用の道具）が同じトランザクションで ``without`` を通す。
  取引の DELETE は文書ごと消える。ほかの書き込み（取引の PUT・チャート・心理のタグ・Good / More・両建て）は保つ
- 理由を書く（#404 の PR-C・C122）: 管理用の道具が依頼の取引に足を付けられなかったとき、``bars_write.fail_request`` が
  ``failure_of`` の印に置き換える（依頼した時刻は保つ）。印の種類は ``kind_of``（理由なし ``open`` /
  理由あり ``failed``）
- その場で試した結果（#431・C128）: ［チャートを作る］ で API が公開の相場データから作れなかったときは、
  ``failure`` とは別の鍵 ``tried: {reason, at}``（理由は ``TRY_REASONS``。``noBars`` は試した取り出し元の
  名前 ``sources`` も）を足す。印の種類は ``open`` のまま =
  手元の道具の対象に残る。出し直すと消える
- 自動で作る（#439・C130）: 取り込みの後と答えの画面を開いたとき、画面が ``PUT …/bars-request?auto=true`` を送る。
  試していない取引だけが対象（``auto_open``）。振り返り待ちの作成待ちを本人が取り消したら、最上位に
  ``chartAutoOff: true`` を残し（``cancelled``）、自動では二度と作らない（［チャートを作る］ を押すか足が付くと外れる）
"""

from loss_note_api import bar_frames, bars

KEY = "barsRequest"
# 振り返り待ちの作成待ちを本人が取り消した印（取引の最上位。応答・書き出しには出さない。#439）
AUTO_OFF = "chartAutoOff"
# 要約のある取引への依頼（409 conflict の reason）
HAS_BARS = "hasBars"
# 時刻のあるエントリーが無い取引への依頼（400 invalid の kind。足の入口の範囲の検査と同じ語）
NO_ENTRY_TIME = "noEntryTime"
# 管理用の道具が付けられなかった理由（#404 の R6。書く口は道具の側 = PR-C）
FAILURE_REASONS = ("noSymbol", "noBars", "priceMismatch", "currencyMismatch", "noBarAtTime", "writeRejected")
# その場で作れなかった理由（#431・C128。書く口は chart_make だけ）: 上と同じ語の 5 つと、決済の足がまだ途中（forming）・
# 取り出し元から取れなかった（unavailable）・続けて押しすぎ（busy）・1 日の費用の上限（budget。#441）
TRY_REASONS = ("noSymbol", "noBars", "priceMismatch", "currencyMismatch", "noBarAtTime", "forming", "unavailable",
               "busy", "budget")  # fmt: skip


def issue_of(doc: dict) -> str | None:
    """依頼を出せない理由（出せれば None）。要約のある取引は ``HAS_BARS``（エントリーの時刻の有無によらない）、
    時刻のあるエントリーが 1 つも無い取引は ``NO_ENTRY_TIME``"""
    if doc.get(bars.KEY):
        return HAS_BARS
    if bars.first_entry_time(doc.get("record") or {}) is None:
        return NO_ENTRY_TIME
    return None


def request_of(now: int) -> dict:
    """出した・出し直した印（理由なし）"""
    return {"requestedAt": now}


def kind_of(doc: dict) -> str | None:
    """印の種類: 印が dict でなければ None（無い・形が崩れた = 印なしとみなす）、``failure`` が dict なら ``"failed"``、
    ほかは ``"open"``（入力を書き換えない）"""
    req = doc.get(KEY)
    if not isinstance(req, dict):
        return None
    return "failed" if isinstance(req.get("failure"), dict) else "open"


def result_of(doc: dict) -> str | None:
    """印に残っている作れなかった理由（道具の ``failure`` が先。まだ結果が無い・印が無ければ None）"""
    req = doc.get(KEY)
    if not isinstance(req, dict):
        return None
    got = req.get("failure") or req.get("tried")
    return got.get("reason") if isinstance(got, dict) else None


def is_untried(doc: dict) -> bool:
    """まだ結果の無い印を持つか（作っている間の取引もこの形）"""
    return kind_of(doc) == "open" and "tried" not in doc[KEY]


def failure_of(req: dict, reason: str, now: int) -> dict:
    """付けられなかった理由を持つ印（依頼した時刻は前の値のまま。``updatedAt`` は書き込みの側が足す）。
    reason は ``FAILURE_REASONS`` のどれか（外れたら ValueError。理由の印に決まった語のほかを書かない）"""
    if reason not in FAILURE_REASONS:
        raise ValueError(reason)
    return {"requestedAt": req["requestedAt"], "failure": {"reason": reason, "at": now}}


def tried_of(req: dict, reason: str, now: int, sources: tuple[str, ...] = ()) -> dict:
    """その場で作れなかった理由を持つ印（種類は ``open`` のまま。依頼した時刻は前の値のまま）。``noBars`` だけは試した
    取り出し元の名前 ``sources`` も残す（後で取り出し元が増えたら、もう一度その場で作れると分かる。#432）"""
    if reason not in TRY_REASONS:
        raise ValueError(reason)
    names = {"sources": list(sources)} if reason == "noBars" and sources else {}
    return {"requestedAt": req["requestedAt"], "tried": {"reason": reason, "at": now, **names}}


# その場で作れなかった理由が当てはまる事実（どれかを直したら、理由は古い）
_TRIED_FACTS = ("instrumentId", "entries", "exit", "timeframe", "contractMonth")


def after_record_change(doc: dict, old_record: dict) -> dict:
    """取引を直した後の文書: 事実（銘柄・エントリー・決済・時間足）が変わったら ``tried`` を外す（依頼は残す）。
    直した値でもう一度その場で作れるようにする（#431 の再レビュー A）。時間足ごとの取れなかった理由も同じ（#441）"""
    if all(doc["record"].get(k) == old_record.get(k) for k in _TRIED_FACTS):
        return doc
    doc = bar_frames.without_failures(doc)
    req = doc.get(KEY)
    if not isinstance(req, dict) or "tried" not in req:
        return doc
    return {**doc, KEY: {k: v for k, v in req.items() if k != "tried"}}


def without(doc: dict) -> dict:
    """印（と、取り消した印）を外した文書（入力を書き換えない。ほかの鍵と値は保つ）"""
    return {k: v for k, v in doc.items() if k not in (KEY, AUTO_OFF)}


def cancelled(doc: dict) -> dict:
    """本人が取り消した後の文書。振り返り待ちだけ ``chartAutoOff`` を残す（自動で作るのは振り返り待ちだけなので）"""
    out = without(doc)
    return {**out, AUTO_OFF: True} if (doc.get("record") or {}).get("pendingReview") is True else out


def auto_open(doc: dict) -> bool:
    """自動の要求（``?auto=true``）で作ってよいか: 本人が取り消していず、まだ結果の出ていない取引（印が無い・
    試した理由の無い作成待ち・歯止めで試せなかった ``busy``）。結果の出た取引を自動で試し直さない（例外は、作れる
    ようになった古い印 = ``chart_make.can_retry_auto``。#443）"""
    if doc.get(AUTO_OFF) is True:
        return False
    if KEY not in doc:
        return True
    if kind_of(doc) != "open":
        return False
    tried = doc[KEY].get("tried")
    return not tried or tried.get("reason") == "busy"
