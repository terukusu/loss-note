"""取引ごとの判定（記号 → 時間足 → 切り出し → 通貨・価格の検査）と書き込み（#366）。

``decide`` は純関数。``attach_all`` は保存先に ``bars_write.put``（API の入口と同じ検査・範囲・
1 トランザクション）で書く。
報告は件数だけ（付けた・理由ごと・対象外）。**付けた + 理由ごと = 対象** を ``sum_ok`` で検算する。
"""

from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field

from loss_note_api import bars, bars_write, schema
from loss_note_api.bars_attach import REASONS, SOURCE, checks, coverage, slicing
from loss_note_api.bars_attach.plan import Group, Targets, group_key, resolve
from loss_note_api.bars_attach.symbols import price_currency_of
from loss_note_api.store import InvalidRecord, Store, UnknownSchemaVersion


@dataclass(frozen=True)
class Attach:
    body: dict  # PUT /api/trades/{id}/bars と同じ本文
    checked: int = 1  # 価格・時刻を照らした点の数（0 = 通貨のほかは照らしていない。#393・C118）


@dataclass(frozen=True)
class Skip:
    reason: str


@dataclass
class Report:
    targets: int = 0
    attached: int = 0
    reasons: Counter = field(default_factory=Counter)
    excluded: dict[str, int] = field(default_factory=dict)
    timeframes: Counter = field(default_factory=Counter)
    unchecked: int = 0  # 付けた（付ける）うち、照らした点が 0 の件数

    def as_dict(self) -> dict:
        return {"targets": self.targets, "attached": self.attached,
                "reasons": {r: self.reasons.get(r, 0) for r in REASONS}, "excluded": dict(self.excluded),
                "timeframes": dict(sorted(self.timeframes.items())), "unchecked": self.unchecked,
                "sumOk": sum_ok(self)}  # fmt: skip


def sum_ok(report: Report) -> bool:
    return report.attached + sum(report.reasons.values()) == report.targets


class NotFetched(Exception):
    """取り込みが済んでいない（まだ取っていない・次のページが残る）取引がある。attach は書かずに止める"""

    def __init__(self, count: int):
        super().__init__(str(count))
        self.count = count


def unfetched(found: Targets, instruments: dict[str, dict], groups: dict[tuple[str, str], Group],
              table: dict[str, str], stuck: frozenset = frozenset(), now: int | None = None) -> int:  # fmt: skip
    """取り込みの済んでいない取引の数（wait = 決済の足がまだ確定していない取引は数えない。#410）"""
    n = 0
    for _, doc in found.items:
        inst = instruments.get((doc.get("record") or {}).get("instrumentId") or "")
        n += resolve(doc, inst, table, groups, stuck, now).status in ("fetch", "page")
    return n


def decide(doc: dict, instrument: dict | None, groups: dict[tuple[str, str], Group],
           table: dict[str, str], stuck: frozenset = frozenset(), now: int | None = None) -> Attach | Skip:  # fmt: skip
    record = doc.get("record") or {}
    r = resolve(doc, instrument, table, groups, stuck, now)
    if r.status == "wait":
        # 決済の足がまだ確定していない（次の回に頼む。理由の名前は増やさない。#410・C119）
        return Skip("noBarAtTime")
    if r.status != "ready":
        return Skip(r.status if r.status in REASONS else "noBars")
    g = groups[group_key(r.symbol, r.timeframe)]
    entry = bars.first_entry_time(record)
    # エントリーを含む続きの範囲の足だけで切り出す（穴の向こうの足を続きのように入れない。#410）
    seg = coverage.containing(g.segments, entry)
    src = seg.rows if seg is not None else g.rows
    exit_ = (record.get("exit") or {}).get("time")
    rows = slicing.slice_for(src, entry, exit_ if isinstance(exit_, int) else entry, r.timeframe)
    if not rows:
        return Skip("noBars")
    issue = checks.trade_issue(src, record, r.timeframe, g.currency, price_currency_of(doc, instrument),
                               stock=r.stock)  # fmt: skip
    if issue:
        return Skip(issue)
    body = {"timeframe": r.timeframe, "symbol": g.symbol, "source": SOURCE, "bars": rows}
    if bars.range_issues(record, body):
        return Skip("noBarAtTime")
    return Attach(body, checks.checked_points(src, record, r.timeframe, stock=r.stock))


def attach_all(store: Store, uid: str, found: Targets, instruments: dict[str, dict],
               groups: dict[tuple[str, str], Group], table: dict[str, str], clock: Callable[[], int], *,
               dry_run: bool, replace: frozenset[str] = frozenset(),
               stuck: frozenset = frozenset(), now: int | None = None) -> tuple[Report, list[dict]]:  # fmt: skip
    """対象を判定し、dry_run でなければ書く。戻り値 (報告, manifest の行 {tradeId, summary, replaced})。
    保存先が使えない（StoreUnavailable）ときは投げる（書いた分は呼ぶ側が manifest に残す = 例外の属性 written）。
    取り込みが済んでいない取引が 1 件でもあれば、何もせずに NotFetched（「足が取れない」と数えない）。
    now = 今（決済の足がまだ確定していない取引を noBarAtTime に数える。None なら見ない。#410）"""
    pending = unfetched(found, instruments, groups, table, stuck, now)
    if pending:
        raise NotFetched(pending)
    report = Report(targets=len(found.items), excluded=dict(found.excluded))
    written: list[dict] = []
    for tid, doc in found.items:
        record = doc.get("record") or {}
        d = decide(doc, instruments.get(record.get("instrumentId") or ""), groups, table, stuck, now)
        if isinstance(d, Skip):
            report.reasons[d.reason] += 1
            continue
        value, issues = schema.validate_bars(d.body)
        if value is None or issues:
            report.reasons["writeRejected"] += 1
            continue
        if dry_run:
            report.attached += 1
            report.unchecked += d.checked == 0
            report.timeframes[value["timeframe"]] += 1
            continue
        seen: dict[str, bool] = {}

        def expect(cur: dict, tid=tid, seen=seen) -> str | None:
            # 対象の条件（R1）を書く直前のトランザクションの中で見直す
            seen["replaced"] = bool(cur.get(bars.KEY))
            if (cur.get("record") or {}).get("pendingReview") is not True:
                return "changedSinceRead"
            if cur.get(bars.KEY) and tid not in replace:
                return "changedSinceRead"
            return None

        try:
            new = bars_write.put(store, uid, tid, value, clock, expect)
        except bars_write.NotTarget as e:
            report.reasons[e.reason] += 1
            continue
        except (bars.TooLarge, InvalidRecord, UnknownSchemaVersion):
            new = None
        except Exception as e:
            # 保存先が使えない・トークン切れなど: 書いた分を呼ぶ側が manifest に残す
            e.written = written  # type: ignore[attr-defined]
            raise
        if new is None:
            report.reasons["writeRejected"] += 1
            continue
        report.attached += 1
        report.unchecked += d.checked == 0
        report.timeframes[value["timeframe"]] += 1
        written.append({"tradeId": tid, "summary": new[bars.KEY], "replaced": seen.get("replaced", False)})
    return report, written
