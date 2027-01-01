"""［チャートを作る］ でその場で足を取って付ける（Issue #431・設計書 C128・ADR-0036）。

``make_chart`` は印（``bars_request``）を書いた後に呼ぶ。取り出し元（``chart_source``）を設定の順に試す:
取引 → 記号 → 足を取る →
手元の道具と同じ時間足・切り出し・検査（``bars_attach`` の純関数 ``timeframes``・``slicing``・``checks``）→ 足の入口と
同じ書き込み（``bars_write.put``）。付かなければ印に試した理由（``tried``）を書く = 手元の道具の対象に残る。

- 取り出し元が複数なら、付いた所で終わる。どれも付かなければ、記号のあった最初の取り出し元の理由を残す
- 試す順は設定の並び。ただし取引に合う時間足をさかのぼれる取り出し元を先にする（``covers``。#432・C129）:
  並びのままだと、古い取引が直近だけの取り出し元の長い足で付いて、短い足の取れる次の取り出し元が使われない
- 付いた足は後から作り直せないので、取引に合う時間足を取れるはずの取り出し元が **一時の失敗** で終わったら、次の
  取り出し元には合う時間足だけを頼み、長い足で妥協しない（付かなければその理由を残す）。どの失敗が一時かは ``TEMPORARY``
- 日経平均VI の先物（#484・C148）: 日経 225 の IV の足が先。それが一時の失敗なら、値の種類の違う日経 225 の足へは
  進まない（``Symbol.series``。付いた足は後から替わらない）。その期間の IV が無ければ日経 225 の足で作る
- 時間足は 4 時間足が先（開いたときの時間足。#441・C131）。取れる本数の外・エントリーの前に 50 本無い・時刻を含む足が
  無い・決済の足がまだ途中のときは、保有が 48 本に入る最も短い足から長いほうへ。
  要求は取り出し元ごとに最大 3 本、全体で ``TOTAL_SECONDS`` 秒まで
- 1 分足のファイルを読む取り出し元（``bundles``）は、1 回の取得から 5 分〜4 時間の時間足を組んで一緒に保存する。
  日足は 4 時間足の期間（約 75 日）では指標の助走に足りないので、選んだときに長い期間を別に取る（#482・C147）
  ほかは画面で時間足を選んだときに 1 本ずつ取って足す（``make_frame``。歯止めと費用の上限は同じものを使う）
- 決済の足がまだ途中・取り出し元にまだ無い（``available_until``）なら要求を送らない（``forming``。後で作れる）。
  日付だけの決済は時刻が日の終わりなのでエントリーの足だけを見る。ただし足が遅れて配られる取り出し元では、決済の日
  （日本時間）の終わりまで配られていなければ ``forming``（決済の日の無いチャートを付けない）
- 1 日の費用の上限に達した取り出し元は ``budget``（日付が替われば作れる）
- 連打の歯止め（``Limiter``）はインスタンスの記憶の中: 利用者ごとに 1 分 24 回、同時に 2 本。超えたら
  待たせずに ``busy``。
  取り込みの後の自動（#439）は画面が 3 秒以上空けて 1 件ずつ送る（1 分 20 回）ので、残りの 4 回が手で押す分。
  取り出し元の規約の上限（Hyperliquid は IP ごとに 1 分 1200 の重み。約 500 本の足の要求 1 本で約 30）の半分ほど
- 同じ取引の同じ取得は、同時に 1 本だけ（時間足を足すのは ``Limiter.enter`` の job、［チャートを作る］ は印を書く前の
  ``Limiter.claim``）。2 本目は待たせずに ``busy`` で返し、画面が少し待って頼み直すと、1 本目の保存したものが見つかる。
  ［チャートを作る］ の 2 本目は 1 本目の印を書き換えない（1 本目の足が付かなくなる）。歯止めを通った後にも読み直す
- 日経 225 のオプションの振り返り待ち（#459・C139）: 足と一緒に入れた原資産の価格が長い足の値なら、残りの時間で短い
  足を 1 本だけ足して入れ直す（``_refine``）。取れなくても付いたチャートはそのまま。1 分の回数が ``REFINE_WITHIN`` に
  達していれば取りに行かない（取り込みの後の自動 1 分 20 回と合わせても ``USER_LIMIT`` に収まる）
- 短い時間足は、公開 API から日がたつと取れなくなる。チャートができた後に画面が裏で頼み、消えていくものだけを
  先に保存する（``keep_frames``。#507・C161）
- 取っている間に印・記録が変わった（取り消した・直した）取引には付けず、理由も書かない
"""

import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, replace

from loss_note_api import bar_frames, bars, bars_request, bars_write, schema, underlying_prices
from loss_note_api.bars_attach import checks, slicing, timeframes
from loss_note_api.bars_attach.symbols import price_currency_of
from loss_note_api.chart_source import ChartSource, SourceOverBudget, SourceTooWide, SourceUnavailable
from loss_note_api.chart_symbols import IV_SYMBOL, Symbol, chart_proxy
from loss_note_api.logs import log_event
from loss_note_api.store import InvalidRecord, Store, UnknownSchemaVersion

MAX_FETCHES = 3
# collect の失敗のうち、同じ取引でも後で作れるもの（一時）。値は印に残す理由（TRY_REASONS）。ここに無い失敗
# （noSymbol・noBars・noBarAtTime・priceMismatch・currencyMismatch）は恒久で、次の取り出し元の長い足に進んでよい
TEMPORARY = {
    "unavailable": "unavailable",  # 認証（sts・identityToken）・通信・断られた・形の違い・平日の欠け・時間切れ・混雑
    "budget": "budget",  # 1 日の費用の上限。日付が替われば作れる（足が無い noBars と分ける。#441）
    "forming": "forming",  # 決済の足がまだ途中・まだ配られていない
}
# 試した取り出し元の名前を印に残す前（#431）の noBars は、Hyperliquid だけで試したもの
_TRIED_BEFORE = ("Hyperliquid",)
TOTAL_SECONDS = 12.0
# エントリーの前にこれだけ足があれば足りる（移動平均 75 本・一目均衡表 77 本の線がイン・決済の所に出る）。足りなければ
# 次の取り出し元も試して、前の足が多いほうを使う（始まったばかりの記号の日足など。#482）
ENOUGH_BEFORE = 100
DAILY = bar_frames.TIMEFRAMES[-1]
# まとめて組む取り出し元で 5 分足から組む期間の上限（これより長ければ 1 時間足から）
BUNDLE_FINE_MS = 160 * 86_400_000
USER_LIMIT = 24
USER_WINDOW_SECONDS = 60.0
REFINE_WITHIN = 8
# 消えていく時間足の先の保存（#507・C161）を通す 1 分の回数。手で押す分と取り込みの列の分を残す
KEEP_WITHIN = 12
# これより先にも取れる時間足は、選んだときに取ればよい
KEEP_HORIZON_MS = 366 * 86_400_000
MAX_CONCURRENT = 2


@dataclass(frozen=True)
class Made:
    body: dict  # PUT /api/trades/{id}/bars と同じ本文
    frames: tuple[dict, ...] = ()  # 同じ 1 回の取得から組めた、ほかの時間足（同じ形。#441）
    failures: tuple[tuple[str, str], ...] = ()  # 組めなかった時間足と理由


@dataclass(frozen=True)
class NotMade:
    reason: str  # bars_request.TRY_REASONS
    temporary: bool = False  # 後で作れる失敗（TEMPORARY）
    sources: tuple[str, ...] = ()  # 試した取り出し元の名前


def _later(kind: str) -> NotMade:
    return NotMade(TEMPORARY[kind], temporary=True)


class Limiter:
    """利用者ごとの回数と同時の本数（インスタンスの記憶の中。再起動で空になる）"""

    def __init__(self, monotonic: Callable[[], float] = time.monotonic):
        self._now = monotonic
        self._lock = threading.Lock()
        self._used: dict[str, deque[float]] = {}
        self._running = 0
        self._jobs: set[tuple] = set()

    def enter(self, uid: str, job: tuple | None = None, within: int = USER_LIMIT) -> bool:
        """通れば True（終わったら同じ job で leave）。job = 同じものを 2 本走らせない取得の鍵。within = 1 分の回数が
        これ未満のときだけ通す"""
        now = self._now()
        with self._lock:
            for key in list(self._used):
                q = self._used[key]
                while q and now - q[0] >= USER_WINDOW_SECONDS:
                    q.popleft()
                if not q:
                    del self._used[key]
            q = self._used.get(uid)
            if job is not None and job in self._jobs:
                return False
            if self._running >= MAX_CONCURRENT or (q is not None and len(q) >= within):
                return False
            self._used.setdefault(uid, deque()).append(now)
            self._running += 1
            if job is not None:
                self._jobs.add(job)
            return True

    def claim(self, job: tuple) -> bool:
        """同じ取得が走っていなければ押さえて True（終わったら release）。回数・同時の本数には数えない"""
        with self._lock:
            if job in self._jobs:
                return False
            self._jobs.add(job)
            return True

    def release(self, job: tuple) -> None:
        with self._lock:
            self._jobs.discard(job)

    def leave(self, job: tuple | None = None) -> None:
        with self._lock:
            self._running -= 1
            self._jobs.discard(job)


def job_of(uid: str, trade_id: str, timeframe: str | None = None) -> tuple:
    """取得の鍵。時間足なし = ［チャートを作る］ と、まとめて組む取り出し元（どの時間足でも同じファイルを取る）"""
    return uid, trade_id, timeframe


def covers(source: ChartSource, doc: dict, now: int, tf: str = bar_frames.DEFAULT,
           before: int = slicing.MIN_BEFORE) -> bool:  # fmt: skip
    """その時間足の足を、エントリーの前 before 本までさかのぼって取れるか"""
    entry = bars.first_entry_time(doc.get("record") or {})
    if entry is None:
        return True
    step = bars.TIMEFRAME_MS[tf]
    return entry - before * step >= now - source.available_bars * step


def _exit_time(record: dict, entry: int) -> int:
    t = (record.get("exit") or {}).get("time")
    return t if isinstance(t, int) else entry


def _is_forming(source: ChartSource, record: dict, tf: str, now: int) -> bool:
    """この取引に要る最後の足が、まだ途中か取り出し元に無いか"""
    entry = bars.first_entry_time(record) or 0
    step = bars.TIMEFRAME_MS[tf]
    until = source.available_until(now)
    # 日付だけの決済は時刻が日の終わり。今までの足がある取り出し元ではエントリーの足だけを見る
    day_only = (record.get("exit") or {}).get("dateOnly") is True and until >= now
    last = entry if day_only else _exit_time(record, entry)
    return last - last % step + step > until


def _candidates(record: dict) -> list[str]:
    """チャートを作るときに試す時間足: 4 時間足 → 取引に合う時間足（保有が 48 本に入る最も短い足）から長いほうへ"""
    out: list[str] = [bar_frames.DEFAULT]
    tf: str | None = timeframes.choose(record)
    while tf is not None:
        if tf not in out:
            out.append(tf)
        tf = timeframes.step_up(tf)
    return out


def _fetch(source: ChartSource, coin: str, tf: str, start: int, end: int, deadline: float,
           record: dict) -> list[dict] | NotMade:  # fmt: skip
    entry = bars.first_entry_time(record) or 0
    try:
        return source.fetch(coin, tf, start, end, deadline, (entry, max(entry, _exit_time(record, entry))))
    except SourceTooWide:
        return NotMade("noBars")
    except SourceUnavailable as e:
        log_event(event="chart_source_failed", source=source.name, reason=e.args[0])
        return _later("budget" if isinstance(e, SourceOverBudget) else "unavailable")


def _body(symbol: Symbol, source: ChartSource, tf: str, rows: list[dict]) -> dict:
    return {"timeframe": tf, "symbol": symbol.coin, "source": source.name, "bars": rows}


def collect(source: ChartSource, symbol: Symbol, doc: dict, instrument: dict | None, now: int,
            deadline: float, *, exact: bool = False) -> Made | NotMade:  # fmt: skip
    """足を取って検査を通った本文を返す（保存しない）。exact なら 4 時間足だけ（ほかの時間足で妥協しない）"""
    source = source.session()
    record = doc.get("record") or {}
    entry = bars.first_entry_time(record)
    if entry is None:
        return NotMade("noBarAtTime")
    exit_time = _exit_time(record, entry)
    currency = price_currency_of(doc, instrument)
    # 通貨は応答を待たずに分かる（合わなければ要求を送らない）
    if issue := checks.currency_issue(symbol.currency, currency):
        return NotMade(issue)
    if source.bundles:
        return _collect_bundle(source, symbol, record, currency, now, deadline)
    until = source.available_until(now)
    reason = "noBars"
    forming = False
    fetched = 0
    for tf in _candidates(record)[: 1 if exact else None]:
        if fetched >= MAX_FETCHES:
            break
        if not covers(source, doc, now, tf):
            continue
        if _is_forming(source, record, tf, now):
            # 決済の 4 時間足がまだ途中でも、短い足ならもう作れることがある
            forming = True
            continue
        step = bars.TIMEFRAME_MS[tf]
        start, end = bar_frames.window(entry, exit_time, tf, bars.MAX_BARS)
        got = _fetch(source, symbol.coin, tf, max(start, now - source.available_bars * step),
                     min(until - until % step, end), deadline, record)  # fmt: skip
        if isinstance(got, NotMade):
            if got.temporary:
                return got
            continue
        fetched += 1
        made = _base(source, symbol, slicing.drop_forming(got, tf, until), record, currency, tf)
        if isinstance(made, Made):
            return made
        if made.reason not in ("noBars", "noBarAtTime"):
            return made
        reason = made.reason
    return _later("forming") if forming else NotMade(reason)


def _base(source, symbol: Symbol, rows: list[dict], record: dict, currency: str | None, tf: str) -> Made | NotMade:
    """初めの 1 枚（前 50 本・価格の検査は手元の道具と同じ）"""
    entry = bars.first_entry_time(record) or 0
    if slicing.bars_before(rows, entry) < slicing.MIN_BEFORE:
        return NotMade("noBars")
    if slicing.containing(rows, entry, tf) is None:  # 価格の無いエントリー（C108）は下の検査が見ない
        return NotMade("noBarAtTime")
    if symbol.tolerance is None:
        # オプション（#443・C137）と日経平均VI の先物（#469・C143）: 見るのはエントリーの足だけ
        # （決済は満期など取引時間の外が普通にある）
        issue = checks.currency_issue(symbol.currency, currency)
    else:
        issue = checks.trade_issue(rows, record, tf, symbol.currency, currency, tolerance=symbol.tolerance)
    if issue:
        return NotMade(issue)
    return Made(_body(symbol, source, tf, slicing.slice_for(rows, entry, _exit_time(record, entry), tf)))


def _bundle_plan(source: ChartSource, record: dict, now: int) -> tuple[int, int, tuple[str, ...]]:
    """まとめて取る期間（4 時間足の範囲）と、そこから組める時間足（先頭が取る足）"""
    entry = bars.first_entry_time(record) or 0
    start, end = bar_frames.window(entry, _exit_time(record, entry), bar_frames.DEFAULT, bars.MAX_BARS)
    end = min(source.available_until(now), end)
    # 保有が長い取引は 1 時間足から（5 分足の数を抑える。5 分足は選んだときに、イン付近だけを取る）
    fine = "5m" if end - start <= BUNDLE_FINE_MS else "1h"
    tfs = bar_frames.TIMEFRAMES
    return start, end, tfs[tfs.index(fine) : tfs.index(bar_frames.DEFAULT) + 1]


def _download(source: ChartSource, symbol: Symbol, record: dict, now: int,
              deadline: float) -> dict[str, list[dict]] | NotMade:  # fmt: skip
    """1 回の取得で 4 時間足の範囲の短い足を取り、梯子の時間足へ組む（時間足 → 形成中を除いた足）"""
    until = source.available_until(now)
    start, end, tfs = _bundle_plan(source, record, now)
    got = _fetch(source, symbol.coin, tfs[0], start, end - bars.TIMEFRAME_MS[tfs[0]], deadline, record)
    if isinstance(got, NotMade):
        return got
    out: dict[str, list[dict]] = {}
    rows = got
    for tf in tfs:
        rows = bar_frames.aggregate(rows, tf)
        out[tf] = slicing.drop_forming(rows, tf, until)
    return out


def _download_daily(source: ChartSource, symbol: Symbol, record: dict, now: int,
                    deadline: float) -> dict[str, list[dict]] | NotMade:  # fmt: skip
    """日足の範囲の 1 時間足を取り、4 時間足・日足へ組む。使うのは日足だけで、短い足は価格を照らすため"""
    entry = bars.first_entry_time(record) or 0
    until = source.available_until(now)
    start, end = bar_frames.window(entry, _exit_time(record, entry), DAILY)
    got = _fetch(source, symbol.coin, "1h", start, min(until, end) - bars.TIMEFRAME_MS["1h"], deadline, record)
    if isinstance(got, NotMade):
        return got
    return {tf: slicing.drop_forming(bar_frames.aggregate(got, tf), tf, until) for tf in ("1h", "4h", DAILY)}


def _cut_all(source, symbol: Symbol, record: dict, by_tf: dict[str, list[dict]]) -> tuple[dict[str, dict], dict]:
    """組んだ足 → (時間足 → 本文, 時間足 → 作らない理由)"""
    made, failed = {}, {}
    for tf, rows in by_tf.items():
        got = bar_frames.cut(rows, record, tf, symbol.tolerance)
        if isinstance(got, str):
            failed[tf] = got
        else:
            made[tf] = _body(symbol, source, tf, got)
    return made, failed


def _wrong_prices(record: dict, by_tf: dict, failed: dict[str, str]) -> bool:
    """値の違う物を長い足の値幅で見逃さないよう、保有に合う短い足でも価格を照らす（記録の時間足によらない。その足が
    組めていなければ、組めた次に長い足で見る。日足に合う長い保有は 4 時間足から見る）"""
    tf: str | None = timeframes.choose({**record, "timeframe": None})
    if tf == DAILY:
        tf = bar_frames.DEFAULT
    while tf is not None and (tf not in by_tf or failed.get(tf) in ("noBars", "noBarAtTime")):
        tf = timeframes.step_up(tf)
    return tf is not None and failed.get(tf) == "priceMismatch"


def _collect_bundle(source, symbol: Symbol, record: dict, currency, now: int, deadline: float) -> Made | NotMade:
    if _is_forming(source, record, bar_frames.DEFAULT, now):
        return _later("forming")
    by_tf = _download(source, symbol, record, now, deadline)
    if isinstance(by_tf, NotMade):
        return by_tf
    frames, failed = _cut_all(source, symbol, record, by_tf)
    if _wrong_prices(record, by_tf, failed):
        return NotMade("priceMismatch")
    first: NotMade | None = None
    for tf in _candidates(record):
        if tf not in by_tf:
            # 日足: インの 4 時間足だけが無い取引（ほかの理由なら、日足でも作れない）
            if tf != DAILY or first is None or first.reason != "noBarAtTime":
                continue
            daily = _download_daily(source, symbol, record, now, deadline)
            if isinstance(daily, NotMade):
                return daily if daily.temporary else first
            if _wrong_prices(record, daily, _cut_all(source, symbol, record, daily)[1]):
                return NotMade("priceMismatch")
            by_tf = {**by_tf, tf: daily[tf]}
        made = _base(source, symbol, by_tf[tf], record, currency, tf)
        if isinstance(made, Made):
            rest = tuple(v for k, v in frames.items() if k != tf)
            return replace(made, frames=rest, failures=tuple((k, r) for k, r in failed.items() if k != tf))
        first = first or made
        if made.reason not in ("noBars", "noBarAtTime"):
            return made
    return first or NotMade("noBars")


# ── ほかの時間足を足す（#441・C131）──


# 応答の chartProxy（画面が題・「i」・目盛りの単位を決める）: 日経 225 の足 / 日経 225 の IV の足
PROXY_PRICE, PROXY_IV = "nikkeivi", "nikkeiviIv"


def proxy_shown(store: Store, uid: str, trade_id: str, doc: dict, instrument: dict | None) -> str | None:
    """別の物の足でチャートを描く取引か（日経平均VI の先物。#469・C143、#484・C148）: 付いている足が日経 225 の IV なら
    ``PROXY_IV``、日経 225 なら ``PROXY_PRICE``（まだ足が無い取引も）。日経平均VI そのものの足（手元の道具）が付いて
    いれば None。足の文書を読むのは、日経平均VI の先物で足のある取引だけ"""
    if chart_proxy(doc, instrument) is None:
        return None
    base = store.get_bars(uid, trade_id) if doc.get(bars.KEY) else None
    if base is None:
        return PROXY_PRICE
    if base.get("symbol") == IV_SYMBOL:
        return PROXY_IV
    return PROXY_PRICE if underlying_prices.is_index_symbol(base.get("symbol")) else None


def frame_sources(store: Store, sources: tuple[ChartSource, ...], uid: str, trade_id: str, doc: dict,
                  instrument: dict | None) -> tuple[ChartSource, ...]:  # fmt: skip
    """時間足を足してよい取り出し元: 日経平均VI の先物では、付いている足と同じ値のものだけ（日経 225 の足・IV の足・
    日経平均VI そのものの足を混ぜない）。IV の足が付いた後に銘柄を直した取引には、ほかの値の足を足さない（足の記号で
    決める）"""
    if chart_proxy(doc, instrument) is None:
        base = store.get_bars(uid, trade_id) if sources and doc.get(bars.KEY) else None
        return () if base is not None and base.get("symbol") == IV_SYMBOL else sources
    shown = proxy_shown(store, uid, trade_id, doc, instrument)
    series = {PROXY_PRICE: "price", PROXY_IV: "iv"}.get(shown or "")
    return tuple(s for s in sources if (y := s.symbol_for(doc, instrument)) is not None and y.series == series)


def _capable(sources, doc: dict, instrument: dict | None) -> list[tuple[ChartSource, Symbol]]:
    """記号と通貨の合う取り出し元"""
    currency = price_currency_of(doc, instrument)
    return [(s, y) for s in sources if (y := s.symbol_for(doc, instrument)) is not None
            and checks.currency_issue(y.currency, currency) is None]  # fmt: skip


def frame_states(sources: tuple[ChartSource, ...], doc: dict, instrument: dict | None, now: int) -> dict[str, dict]:
    """5 つの時間足の状態（要求は送らない）: ``saved`` / ``ready``（選ぶと取りに行く）/ ``none`` + 理由"""
    found = _capable(sources, doc, instrument)
    marks = bar_frames.marks_of(doc)
    record = doc.get("record") or {}
    out: dict[str, dict] = {}
    for tf in bar_frames.TIMEFRAMES:
        if bar_frames.place_of(doc, tf):
            out[tf] = {"state": "saved"}
            continue
        mark = marks.get(tf) or {}
        left = [s for s, _ in found if s.name not in (mark.get("sources") or ())]
        reach = [s for s in left if covers(s, doc, now, tf, bar_frames.MIN_FRAME_BEFORE)]
        if any(not _is_forming(s, record, tf, now) for s in reach):
            out[tf] = {"state": "ready"}
            continue
        reason = ("noSymbol" if not found else "forming" if reach else mark.get("reason") or "noBars")
        out[tf] = {"state": "none", "reason": reason}
    return out


def _frame_from(source: ChartSource, symbol: Symbol, record: dict, tf: str, now: int,
                deadline: float) -> tuple[dict[str, dict], dict[str, str]] | NotMade:  # fmt: skip
    """1 つの取り出し元から: 付けられる時間足（まとめて組める取り出し元なら、ほかの時間足も）と作らない理由"""
    source = source.session()
    entry = bars.first_entry_time(record) or 0
    # まとめて取っても組めない時間足（保有の長い取引の 5分・15分）は、その時間足の範囲だけを取る
    if source.bundles and tf in _bundle_plan(source, record, now)[2]:
        by_tf = _download(source, symbol, record, now, deadline)
        if isinstance(by_tf, dict):
            made, failed = _cut_all(source, symbol, record, by_tf)
            if _wrong_prices(record, by_tf, failed):
                return {}, dict.fromkeys(by_tf, "priceMismatch")
            return made, failed
        if by_tf.temporary:
            return by_tf
    if source.bundles and tf == DAILY:
        by_tf = _download_daily(source, symbol, record, now, deadline)
        if isinstance(by_tf, NotMade):
            return by_tf if by_tf.temporary else ({}, {tf: by_tf.reason})
        made, failed = _cut_all(source, symbol, record, by_tf)
        if _wrong_prices(record, by_tf, failed):
            return {}, {tf: "priceMismatch"}
        return {k: v for k, v in made.items() if k == tf}, {k: r for k, r in failed.items() if k == tf}
    step = bars.TIMEFRAME_MS[tf]
    until = source.available_until(now)
    start, end = bar_frames.window(entry, _exit_time(record, entry), tf)
    got = _fetch(source, symbol.coin, tf, max(start, now - source.available_bars * step),
                 min(until - until % step, end), deadline, record)  # fmt: skip
    if isinstance(got, NotMade):
        return got if got.temporary else ({}, {tf: got.reason})
    return _cut_all(source, symbol, record, {tf: slicing.drop_forming(got, tf, until)})


def _before(value: dict | None, entry: int) -> int:
    """エントリーの前の足の数（無ければ -1）"""
    return slicing.bars_before(value["bars"], entry) if value else -1


def make_frame(store: Store, sources: tuple[ChartSource, ...], limiter: Limiter, uid: str, trade_id: str, doc: dict,
               tf: str, clock: Callable[[], int],
               monotonic: Callable[[], float] = time.monotonic, *,
               refine_since: float | None = None, started_at: float | None = None,
               within: int = USER_LIMIT) -> tuple[dict | None, str | None]:  # fmt: skip
    """チャートのある取引に時間足 tf を足す。戻り値は (今の取引の文書, 一時の失敗の理由)。取れないと決まった理由は
    取引の文書に残し、次からは取りに行かない（取り出し元が増えたら・取引を直したら、また取りに行く）。
    refine_since（#459）: チャートを作り始めた時刻。作った直後の入れ直しとして、残りの時間と回数の内で取る。
    started_at・within（#507）: 続けて取るときの始まりの時刻と、通す 1 分の回数"""
    refine = refine_since is not None
    entry = bars.first_entry_time(doc.get("record") or {}) or 0
    started = next((t for t in (refine_since, started_at) if t is not None), None)
    started = monotonic() if started is None else started
    now = clock()
    record = doc.get("record") or {}
    instrument = store.get_instrument(uid, record.get("instrumentId") or "")
    sources = frame_sources(store, sources, uid, trade_id, doc, instrument)
    if frame_states(sources, doc, instrument, now)[tf]["state"] != "ready":
        return doc, None
    capable = _capable(sources, doc, instrument)
    job = job_of(uid, trade_id, None if any(s.bundles for s, _ in capable) else tf)
    if not limiter.enter(uid, job, REFINE_WITHIN if refine else within):
        return doc, "busy"
    values: dict[str, dict] = {}
    failures: dict[str, str] = {}
    names: dict[str, tuple[str, ...]] = {}  # 時間足 → 実際に試した取り出し元
    later: str | None = None
    try:
        # 待っている間に、別の要求が保存した・取引が変わったかもしれない
        fresh = store.get_trade(uid, trade_id)
        if fresh is None or fresh.get("record") != record or fresh.get(bars.KEY) != doc.get(bars.KEY):
            return fresh, None
        doc = fresh
        if frame_states(sources, doc, instrument, now)[tf]["state"] != "ready":
            return doc, None
        tried = (bar_frames.marks_of(doc).get(tf) or {}).get("sources") or ()
        base_source = (store.get_bars(uid, trade_id) or {}).get("source")
        found = [(s, y) for s, y in capable
                 if s.name not in tried and covers(s, doc, now, tf, bar_frames.MIN_FRAME_BEFORE)
                 and not _is_forming(s, record, tf, now)]  # fmt: skip
        found.sort(key=lambda x: x[0].name != base_source)
        for source, symbol in found:
            got = _frame_from(source, symbol, record, tf, now, started + TOTAL_SECONDS)
            if isinstance(got, NotMade):
                later = later or got.reason
                continue
            made, failed = got
            for k in (*made, *failed):
                names[k] = (*names.get(k, ()), source.name)
            # 選んだ時間足が組めなくても、組めたほかの時間足は保存する（同じ足を取り直さない）
            for k, body in made.items():
                if bar_frames.place_of(doc, k) is None and _before(body, entry) > _before(values.get(k), entry):
                    value = schema.validate_bars(body)[0]
                    if value is not None:
                        values[k] = value
            failures = {**failed, **failures}
            if _before(values.get(tf), entry) >= ENOUGH_BEFORE:
                later = None
                break
    finally:
        limiter.leave(job)
    if later is not None:
        # 足りる足を取れたはずの取り出し元が一時の失敗: 短い足で決めない（保存した足は取り直さない）
        values.pop(tf, None)
    failures = {k: r for k, r in failures.items() if k not in values}
    if later is not None:
        failures.pop(tf, None)  # 後で取れるかもしれないので、取れないと決めない
    log_event(event="chart_frame", reason=later or failures.get(tf) or "made", ms=_ms(started, monotonic))
    if not values and not failures:
        return doc, later
    saved = bars_write.put_frames(store, uid, trade_id, doc, list(values.values()), failures, names, clock,
                                  refine=refine)  # fmt: skip
    return saved, later


def keep_targets(sources: tuple[ChartSource, ...], doc: dict, instrument: dict | None, now: int) -> list[str]:
    """先に保存しておく時間足（短い順。#507・C161）: 今は取れて、1 年以内に取れなくなるもの（公開 API が直近の
    本数だけを返す取り出し元）。決済の後の足がそろっていないものは外す（短い範囲のまま残さない）"""
    record = doc.get("record") or {}
    entry = bars.first_entry_time(record)
    if entry is None or not doc.get(bars.KEY):
        return []
    found = _capable(sources, doc, instrument)
    states = frame_states(sources, doc, instrument, now)
    before = bar_frames.MIN_FRAME_BEFORE

    def fades(s: ChartSource, tf: str) -> bool:
        end = bar_frames.window(entry, _exit_time(record, entry), tf)[1]
        return (covers(s, doc, now, tf, before) and not covers(s, doc, now + KEEP_HORIZON_MS, tf, before)
                and end <= s.available_until(now))  # fmt: skip

    ready = [tf for tf in bar_frames.TIMEFRAMES if states[tf]["state"] == "ready"]
    return [tf for tf in ready if any(fades(s, tf) for s, _ in found)]


def keep_frames(store: Store, sources: tuple[ChartSource, ...], limiter: Limiter, uid: str, trade_id: str, doc: dict,
                clock: Callable[[], int], monotonic: Callable[[], float] = time.monotonic) -> bool:  # fmt: skip
    """消えていく時間足を短い順に保存する。戻り値は、後で続きを頼むとよいか（混んでいた・時間切れ・一時の失敗）"""
    started = monotonic()
    instrument = store.get_instrument(uid, (doc.get("record") or {}).get("instrumentId") or "")
    usable = frame_sources(store, sources, uid, trade_id, doc, instrument)
    for tf in keep_targets(usable, doc, instrument, clock()):
        if monotonic() - started >= TOTAL_SECONDS / 2:
            return True
        now_doc, later = make_frame(store, sources, limiter, uid, trade_id, doc, tf, clock, monotonic,
                                    started_at=started, within=KEEP_WITHIN)  # fmt: skip
        if later is not None:
            return True
        if now_doc is None or now_doc.get("record") != doc.get("record") or not now_doc.get(bars.KEY):
            return False
        doc = now_doc
    return False


def _finer(sources: tuple[ChartSource, ...], doc: dict, instrument: dict | None, now: int) -> str | None:
    """入れた原資産の価格を入れ直せる、いちばん短い時間足（その値の時刻がすべて 1 回の取得の範囲に入るもの）"""
    marks = underlying_prices.active(doc)
    record = doc["record"]
    entry = bars.first_entry_time(record)
    if not marks or entry is None:
        return None
    times = [underlying_prices.time_of(record, f) or 0 for f in marks]
    longest = max(bar_frames.TIMEFRAMES.index(m["timeframe"]) for m in marks.values())
    states = frame_states(sources, doc, instrument, now)
    for tf in bar_frames.TIMEFRAMES[:longest]:
        start, end = bar_frames.window(entry, _exit_time(record, entry), tf)
        if states[tf]["state"] == "ready" and all(start <= t < end for t in times):
            return tf
    return None


def _refine(store: Store, sources: tuple[ChartSource, ...], limiter: Limiter, uid: str, trade_id: str, doc: dict,
            instrument: dict | None, clock: Callable[[], int], started: float, monotonic) -> dict | None:  # fmt: skip
    """チャートを作った直後: 長い足の値で入れた原資産の価格を、短い足の値に入れ直す（#459・C139）。取れなければ doc の
    まま。1 分足からまとめて組む取り出し元は、短い足があれば初めから付いているので頼まない"""
    try:
        single = tuple(s for s in sources if not s.bundles)
        tf = _finer(single, doc, instrument, clock())
        if tf is None:
            return doc
        return make_frame(store, single, limiter, uid, trade_id, doc, tf, clock, monotonic, refine_since=started)[0]
    except Exception as e:  # チャートは保存済み。入れ直しの失敗で、できたという応答を失敗にしない
        log_event(event="chart_refine", exc=type(e).__name__, ms=_ms(started, monotonic))
        return doc


def make_chart(store: Store, sources: tuple[ChartSource, ...], limiter: Limiter, uid: str, trade_id: str, doc: dict,
               clock: Callable[[], int], monotonic: Callable[[], float] = time.monotonic) -> dict | None:  # fmt: skip
    """印を書いた直後の文書 doc を受け、足を付けるか試した理由を印に書く。
    戻り値は今の取引の文書（無くなっていれば None）"""
    started = monotonic()
    request = doc[bars_request.KEY]
    instrument = store.get_instrument(uid, (doc.get("record") or {}).get("instrumentId") or "")
    result = _collect_limited(sources, limiter, uid, doc, instrument, clock(), started, monotonic)
    if isinstance(result, Made):
        try:
            saved = _attach(store, uid, trade_id, doc, request, result, clock)
        except (bars_write.NotTarget, UnknownSchemaVersion):
            # 取っている間に取り消した・直した: 付けずに今の取引を返す（できた数に入れない）
            log_event(event="chart_make", reason="changed", ms=_ms(started, monotonic))
            return store.get_trade(uid, trade_id)
        if not isinstance(saved, NotMade):
            reason = "changed" if saved is None else "made"  # None = 取っている間に消えた
            log_event(event="chart_make", reason=reason, ms=_ms(started, monotonic))
            if saved is None:
                return None
            return _refine(store, sources, limiter, uid, trade_id, saved, instrument, clock, started, monotonic)
        # 付けられない大きさ・記録（押し直しても同じ結果）: 試した取り出し元を残して ［チャートを作る］ を出し続けない
        result = replace(saved, sources=tuple(s.name for s in sources))
    log_event(event="chart_make", reason=result.reason, ms=_ms(started, monotonic))
    return bars_write.note_try(store, uid, trade_id, request, result.reason, clock, result.sources)


def can_make_now(sources: tuple[ChartSource, ...], instrument_of: Callable[[str], dict | None], doc: dict) -> bool:
    """印のある取引が、今その場で作れる銘柄か（要求は送らない）。取引を返すときに画面の ［チャートを作る］ を
    出すか・一覧に「作れない」の印を出すかを決める。見るのは、その場で試していない印と、試した後に作れるようになった
    ``noSymbol``・``noBars`` の印（記号の決まる取り出し元のうち、まだ試していないものがあるとき。同じ結果になるだけの
    ものには出さない）。取り出し元が増えたときと、対象の銘柄が増えたとき（#443）のどちらも同じ見方で拾う。
    手元の道具が ``noSymbol``・``noBars`` で付けられなかった依頼も、アプリの取り出し元で作れるなら出す（#441）。
    instrument_of は銘柄の ID → 文書（一覧では同じ銘柄を 1 回だけ読む）"""
    if not sources or bars_request.kind_of(doc) is None:
        return False
    reason = bars_request.result_of(doc)
    if reason not in (None, "noSymbol", "noBars") or bars_request.issue_of(doc) is not None:
        return False
    tried = doc[bars_request.KEY].get("tried") or {}
    done = (tried.get("sources") or _TRIED_BEFORE) if tried.get("reason") == "noBars" else ()
    instrument = instrument_of((doc.get("record") or {}).get("instrumentId") or "")
    return any(s.name not in done and s.symbol_for(doc, instrument) is not None for s in sources)


def can_retry_auto(sources: tuple[ChartSource, ...], instrument_of: Callable[[str], dict | None], doc: dict) -> bool:
    """結果の出た印のうち、自動でもう一度試してよいもの（#443・C137）: 前は「作れない」（``noSymbol``・``noBars``）で、
    今は作れる取引。試すと結果か試した取り出し元の名前が残るので、同じ取り出し元で繰り返さない"""
    if doc.get(bars_request.AUTO_OFF) is True or bars_request.result_of(doc) is None:
        return False
    return can_make_now(sources, instrument_of, doc)


def can_make_auto(sources: tuple[ChartSource, ...], instrument_of: Callable[[str], dict | None], doc: dict) -> bool:
    """答えの画面を開いたときに、押さなくても作り始めてよい取引か（要求は送らない。#439・C130）: 振り返り待ちで、足も
    作成待ちの印も無く、本人が取り消していず、記号の決まる取り出し元がある。1 度作り始めると印か足が付くので 1 回だけ。
    前は「作れない」だった印は、作れるようになった後に 1 回（``can_retry_auto``）"""
    if not sources or (doc.get("record") or {}).get("pendingReview") is not True:
        return False
    if bars_request.KEY in doc:
        return can_retry_auto(sources, instrument_of, doc)
    if not bars_request.auto_open(doc) or bars_request.issue_of(doc) is not None:
        return False
    instrument = instrument_of(doc["record"].get("instrumentId") or "")
    return any(s.symbol_for(doc, instrument) is not None for s in sources)


def _ms(started: float, monotonic: Callable[[], float]) -> float:
    return round((monotonic() - started) * 1000, 1)


def _collect_limited(sources, limiter, uid, doc, instrument, now, started, monotonic) -> Made | NotMade:
    found = [(s, symbol) for s in sources if (symbol := s.symbol_for(doc, instrument)) is not None]
    if not found:
        return NotMade("noSymbol")
    found.sort(key=lambda x: not covers(x[0], doc, now))  # 安定な並べ替え（同じなら設定の並びのまま）
    if not limiter.enter(uid):
        return NotMade("busy")
    left: NotMade | None = None
    exact = False
    waiting: str | None = None  # 一時の失敗で終わった取り出し元の値の種類
    try:
        for source, symbol in found:
            if waiting is not None and symbol.series != waiting:
                continue
            result = collect(source, symbol, doc, instrument, now, started + TOTAL_SECONDS, exact=exact)
            if isinstance(result, Made):
                return result
            exact = exact or (result.temporary and covers(source, doc, now))
            if result.temporary and waiting is None:
                waiting = symbol.series
            # 残す理由は、後で作れる失敗が先（押し直せば・待てば作れる）。同じなら先に試した方
            if left is None or (result.temporary and not left.temporary):
                left = result
    finally:
        limiter.leave()
    return replace(left, sources=tuple(s.name for s, _ in found))


def _attach(store, uid, trade_id, doc, request, made: Made, clock) -> dict | None | NotMade:
    value, issues = schema.validate_bars(made.body)
    if value is None or issues:
        return NotMade("unavailable")

    def expect(cur: dict) -> str | None:
        same = cur.get(bars_request.KEY) == request and not cur.get(bars.KEY) and cur.get("record") == doc["record"]
        return None if same else "changedSinceRead"

    frames = [v for f in made.frames if (v := schema.validate_bars(f)[0]) is not None]
    try:
        return bars_write.put(store, uid, trade_id, value, clock, expect, frames=frames,
                              failures=dict(made.failures))  # fmt: skip
    except (bars.TooLarge, InvalidRecord):
        return NotMade("noBars")
