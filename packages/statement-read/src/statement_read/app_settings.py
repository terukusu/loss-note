"""アプリ（API）の読み取りの設定。EPIC #10 の終了条件 8 をこの設定で測る（道具の ``eval --preset app``。AC-14）。

環境変数で変えられるようにしない（変えるなら終了条件 8 の測り直しとセットにする）。
"""

APP_MODEL = "claude-sonnet-5-5"
APP_EFFORT = "low"
# 締め切り（秒）。超えたら取り消す（後始末に最大約 5 秒かかる）
APP_TIMEOUT_SECONDS = 20
# 最大出力（トークン。Issue #44）。子の CLI に CLAUDE_CODE_MAX_OUTPUT_TOKENS で渡し、
# 1 回の費用の上界（予約額。pricing）を小さくする。結果（report_statement の入力）は最も長い形
# （20 行・銘柄の名前 40 字の漢字・手数料 8 欄・桁の多い数）でも JSON で約 12,000 B
# （整形しても約 15,000 B。トークン数 ≤ バイト数）。合成 14 枚の実測の出力は平均 720 トークン以下
APP_MAX_OUTPUT_TOKENS = 16_000
# チャートの時間足の読み取りの最大出力（トークン。Issue #27・ADR-0015）。結果（report_chart_timeframe の入力）は
# 2 つの欄だけで、最も長い形（表記 16 文字の漢字）でも JSON で約 80 B。明細の実測（平均 720 トークン以下）は結果の
# JSON が数百〜数千 B のときの値で、結果の外の出力（ツールの呼び出しの枠など）を含めても数百トークンに収まる見込み。
# その数倍の余裕を取る。予約額（pricing.reserve_micro_usd）を明細の半分以下にして、明細と同時に通るようにする
APP_CHART_MAX_OUTPUT_TOKENS = 2_000
# 約定の履歴の読み取りの最大出力（トークン。Issue #364・ADR-0033）。結果（report_fills の入力）は 1 枚 30 行まで
# （明細の 20 行より多い）で、最も長い行（銘柄の名前 40 字の漢字・手数料 8 欄・桁の多い数）は JSON で約 400 B、
# 30 行で約 12 KB。オプションの行（#377）は 1 行約 660〜760 B で 30 行約 20〜23 KB になるが、数字・記号・ASCII は
# 1 トークンに数文字なので実際のトークン数はこれより少ない。予約額を明細の予約額以下に収められる上限（約 16,300）の
# 内側で明細と同じ 16,000 にする（同じ予約額で数える。api/tests/test_fill_read.py・tests/test_fill_history.py で固定）
APP_FILLS_MAX_OUTPUT_TOKENS = 16_000
# 先立ての CLI（Issue #65・ADR-0013）: 使われない先立ては作ってから 10 分で捨てる（federation の ID トークンの
# 期限 1 時間より十分短く、Cloud Run が使われないインスタンスを止めるまでの目安より短い）
APP_WARM_TTL_SECONDS = 600
# 先立ての CLI が立ち上がるまでの上限（秒）。準備の要求が待つ上限も同じ
APP_WARM_STARTUP_SECONDS = 20
# 先立ての CLI が立ち上がった後、準備の要求が CLI の CPU の使用が静まるまで待つ上限（秒。Issue #99）。
# CLI は立ち上がった後も止めていた起動の仕事を続ける（手元で立ち上がりから約 1.5 秒の間に CPU 約 0.14 秒。本番は
# 手元の約 4〜9 倍遅い）。応答の後は CPU がほぼ止まるので、準備の要求の中で済ませて読み取りに持ち越さない
APP_WARM_SETTLE_SECONDS = 5

# ── 会話（AI チャット。Issue #302・ADR-0029）──
# モデルと effort。会話は 1 回の答えが短い（数百〜数千字）ので、明細と同じ Sonnet 5.5 にして予約額を 1 要求の天井
# （下の APP_CHAT_RESERVE_CEILING_MICRO_USD）の内側に収める。考える過程（adaptive。CLI の既定）も最大出力に
# 入るので、effort は low にして考える量を抑え、答えの文に出力を残す
APP_CHAT_MODEL = "claude-sonnet-5-5"
APP_CHAT_EFFORT = "low"
# 最大出力（トークン）。子の CLI に CLAUDE_CODE_MAX_OUTPUT_TOKENS で渡す（上流の max_tokens）。考える過程・答えの文・
# 道具の呼び出しの合計。締め切り（下）の中で書き終わる量に抑える（出力の速さを毎秒 70〜100 トークンとして 25〜36 秒）。
# #304 で文書を読む turn が足されて締め切りが近くなり、予約額の天井の内側に文書の読みの分を入れるため 3,000 → 2,500
# （ADR-0029 の追記。本番の first_text_ms・出力のトークン数を見て見直す）
APP_CHAT_MAX_OUTPUT_TOKENS = 2_500
# 1 要求で上流を呼ぶ回数の上限（turn）。画面で実行する道具はフックが止める（deny + continue_=False）。API の中で実行
# する文書の道具 read_doc（#304）は 1 回の応答でまとめて読ませ、読みの turn + 答えの turn の 2 回
APP_CHAT_MAX_TURNS = 2
# 予約額の式に入れる上流の呼び出しの回数。同梱の CLI 2.1.316 は、答えが最大出力に届いて止まる（stop_reason =
# max_tokens）と「続きを書け」の要求を自分で 3 回まで足す（max_turns によらない。止める変数は無い。#302 のレビューの
# 指摘 1。api/tests/test_chat_cli.py で回数を固定）ので、turn の上限 + 3 回で数える
APP_CHAT_RESERVE_TURNS = APP_CHAT_MAX_TURNS + 3
# 締め切り（秒。要求を受けてから）。締め切りの後の後始末（子を止めて一時ディレクトリを消すのを待つ上限
# APP_CHAT_CLOSE_SECONDS）と精算（Firestore の書き込み数秒）を足しても Cloud Run の 60 秒の内側（40 + 8 + 数秒）
APP_CHAT_DEADLINE_SECONDS = 40
APP_CHAT_CLOSE_SECONDS = 8
# 1 要求の予約額の天井（µUSD。EPIC #307 の 0.5 USD を、#362 でオーナーの決定により 0.75 USD に上げた。
# 解析の道具と使い方の文書を足す余り。1 日の上限は変えない）。本文の上限で届かないことをテストで固定し、
# 万一越える本文は AI を呼ばずに断る
APP_CHAT_RESERVE_CEILING_MICRO_USD = 750_000
