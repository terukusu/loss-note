"""取り込みの後に、振り返り待ちの取引へ TradingView の足を付ける管理用の道具（Issue #366・設計書 4.9・C114・ADR-0035）。

アプリ（``app.py``・``routes.py``）が import するのは I/O の無い規則の ``symbols``・``timeframes``・``slicing``・
``checks`` だけ（その場で作る ``chart_make`` が同じ規則を使う。#431・ADR-0036）。ほかは import せず、手元で
``python -m loss_note_api.bars_attach`` として動かす。
計算（記号・時間足・切り出し・検査・対象）は I/O の無い純関数（``symbols``・``timeframes``・``ohlcv``・``slicing``・
``checks``・``coverage``・``plan``・``attach`` の ``decide``）。I/O は ``__main__``（CLI・ファイル・gcloud・
Firestore）と ``identity`` の差し込みだけ。書くのは API と同じ ``bars_write.put``（検査・範囲・1 トランザクション）。
株の取引（東証の ``TSE:`` + 銘柄コード）と日付だけの決済（決済の点を見ない・保有は決済の日の 15:30 まで）は
#393・C118。作業ディレクトリをまたぐ足の置き場（``--cache``。覆う範囲・食い違い・続きの範囲は純関数 ``coverage``）は
#410・C119。足の依頼の印（C120）のある取引（答えのある取引も）を対象にし、付けられなかった理由を印に書くのは
#404 の PR-C・C122（理由は ``REASONS`` から ``changedSinceRead`` を除いた ``bars_request.FAILURE_REASONS`` だけ）。

理由の名前（報告に件数だけを出す）:
- ``noSymbol`` 記号が決まらない・``noBars`` 足が取れない・``priceMismatch`` 価格が合わない・
  ``currencyMismatch`` 通貨が合わない・``noBarAtTime`` エントリー・決済の時刻を含む足が無い・
  ``changedSinceRead`` 読んだ後に答えが入った・別の回が足を付けた・本人が依頼を取り消した（書く直前の
  トランザクションの中で見直す。印に書かない）・
  ``writeRejected`` 書き込みが断られた（範囲・大きさ・版・取引が無い。0 のはず）
"""

REASONS = ("noSymbol", "noBars", "priceMismatch", "currencyMismatch", "noBarAtTime", "changedSinceRead",
           "writeRejected")  # fmt: skip
SOURCE = "TradingView"
