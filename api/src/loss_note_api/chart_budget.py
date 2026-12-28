"""費用の付く相場データの 1 日の上限（Issue #432・設計書 C129・ADR-0037）。全利用者の合計を UTC の日付ごとに数える。"""

from collections.abc import Callable
from datetime import UTC, datetime

from loss_note_api.chart_dukascopy import DAILY_BYTES, DAILY_FILES
from loss_note_api.chart_source import SourceUnavailable
from loss_note_api.store import Store, StoreUnavailable


def reserve_fn(store: Store, clock: Callable[[], int]) -> Callable[[int, int], bool]:
    """(ファイル数, バイト数) を今日の分に足せれば計上して True。数えられないときは送らせない（SourceUnavailable）"""

    def reserve(files: int, size: int) -> bool:
        day = datetime.fromtimestamp(clock() / 1000, UTC).strftime("%Y-%m-%d")
        try:
            return store.reserve_chart_source(day, files, size, DAILY_FILES, DAILY_BYTES)
        except StoreUnavailable:
            raise SourceUnavailable("budgetStore") from None

    return reserve
