# ADR-0029: AI チャットの入口は、明細の読み取りの送り口の守りと 1 日の上限（同じ財布）を共有し、会話は画面が毎回全部送り、SSE で返す

- 状態: 採用
- 日付: 2026-11-29
- 関連: Issue #302、EPIC #307（AI チャット）、ADR-0005（読み取りの入口・共有のパッケージ）、ADR-0010（1 日の上限）、ADR-0011（資格情報の方式と子の環境）、ADR-0013（先立ての CLI）、ADR-0014（利用者ごとの上限とバイパス）、ADR-0019（書きかけはタブの記憶）、設計書 C88・8 章・8.2。移す元: option-simulator（MIT・同じオーナー）の `api/src/simulator_api/ai/agent_sdk.py`・`relay.py`・`budget.py`・`api/tests/fake_messages_api.py` と、その ADR-0001・ADR-0005

## 背景

EPIC #307 の 4 つの目的（振り返り・操作・入力・ドメイン知識）は、どれも AI と何往復かやり取りする入口の上に乗る。今の AI は明細とチャートの読み取り（1 回の要求に 1 回の答え）だけで、会話を受ける API が無い。会話は 1 回の発言が数往復の要求になりうる（画面で実行する道具の往復）、答えを待つ時間が長い、会話の中身（負け方・心理）が個人の情報、という点で読み取りと違う。守り（本人だけ・費用の上限・同意・中身を残さない・資格情報の取り違えを起こさない）を最初の 1 本で固め、#303〜#306 はその上に道具と画面を足すだけにしたい。

オーナーの決定（EPIC #307 のコメント、2026-11-29）: 費用は上限を上げて同じ財布（利用者ごとの 1 日 1.00 → 3.00 USD・全体 2.00 → 5.00 USD）。1 要求の予約額は 0.5 USD 以内を目安に式で決める。資格情報は明細の読み取りと同じ 3 方式（`api_key` / `oauth_token` / `federation`）をそのまま使い、必ず動かすのは `oauth_token` と `federation`。`oauth_token` を使うときは、従量課金の変数が子（SDK・CLI）に渡らないようにする。

## 決定

1. **送り口は共有のパッケージの `statement_read.chat.ChatSender`**（評価の道具からも使える置き場）。明細の送り口 `agent_reader` の守りをそのまま通す: 子の環境は `child_env`（選んだ方式の変数だけ。ほかの資格情報・送り先の系統の名前は子に名前ごと無い）+ `isolated_env`、親の環境に系統の名前が残っていれば送らない（`credential_names_in`。外すのはプロセスの入口の 1 回 = `scrub_process_env`）、`CLAUDE_CODE_MAX_RETRIES=0`、会話を保存しない指定 `--no-session-persistence`、組み込みのツールなし・設定を読まない・`verbatim_prompts`（利用者の文の `@パス` をファイルとして読ませない）、CLI の標準エラーは捨てる、要求ごとの一時ディレクトリはどの終わり方でも消す、取り消しは anyio の cancel scope。会話用に別の環境の組み立てを作らない。`anthropic` の SDK で Messages API を直接呼ぶ形にしない（OAuth トークンは Messages API の直接の呼び出しで 429 になる。option-simulator の ADR-0005）
2. **会話は画面が持ち、毎回全部送る**（API は状態を持たない。設計書 C88 の「保存しない」）。履歴の渡し方は SDK の `session_store`（要求ごとのメモリの `OneShotStore`）+ `resume=<新しい uuid>`。最後の発言が本人の文なら stream-json の prompt、道具の結果なら全部を履歴に入れ prompt なし + `CLAUDE_CODE_RESUME_INTERRUPTED_TURN=1`（CLI はその発言の末尾に「Continue from the tool results.」を 1 つ足す）。入力の stream は結果まで開けておく（空のまま閉じると CLI が道具の定義を落とす。option-simulator の #209）
3. **spike の結果**（本物の SDK 0.2.176・同梱の CLI 2.1.316・127.0.0.1 の偽の Messages API）:

   | 形 | 上流に届いた会話 | 一時ディレクトリ | 採否 |
   |---|---|---|---|
   | A: session_store + resume + `--no-session-persistence` | 前の発言 + 今の文（役の順のまま） | 要求ごとの一時ディレクトリには CLI の印のファイルだけ（ディレクトリごと消える）。SDK が履歴を書く `claude-resume-*` は終わった後に 0。保存の鏡（`store.append`）は 0 件（指定を外すと 13 件 = 指定が効いている） | 採る |
   | B: 履歴を prompt の文に入れる | 1 つの本人の発言の中の文 | 同じ | 役・道具の呼び出しの形を失う。採らない |
   | C: 最後が道具の結果（A + RESUME_INTERRUPTED_TURN） | tool_use・tool_result まで届き、末尾に CLI の 1 文 | 同じ | 採る（道具の定義も載る） |

   SDK は履歴を `tempfile.mkdtemp(prefix="claude-resume-")`（API のプロセスの一時ディレクトリ。Cloud Run ではメモリ）に書き、終わったら（例外・取り消しを含むすべての出口で）消す。要求ごとの一時ディレクトリの外に一時的に書く点は受け入れる（会話の中身がディスクに残らないことは結合のテストで守る）。transcript の形と `CLAUDE_CODE_RESUME_*` は文書化されていない CLI の内部に依存するので、SDK の版を固定し `api/tests/test_chat_cli.py`（依存グループ ai があるときだけ流れる）で守る
4. **考える過程（thinking）は CLI の既定**。同梱の CLI 2.1.316 は `--thinking disabled` を渡しても Sonnet 5.5 に adaptive を送った（spike で確かめた）ので、無効にはしない。考える過程の block（署名つき）と redacted_thinking は done の content にそのまま入れ、画面は次の要求の履歴にそのまま返す（前の発言の考える過程を変えると上流が断る。option-simulator の観測）。SSE には中身を出さず、進み具合 `progress {phase: "thinking"}` だけ返す
5. **入口は `POST /api/chat`（SSE）と `GET` / `PUT /api/chat/consent`**。本文は `{messages, context: {screen}}`（発言 1〜40 件・本人から始まり交互・最後は本人・本人の文 2,000 字まで・本文 48 KiB まで・知らない鍵は 400）。文脈は今いる画面の名前の列挙だけ（自由な文字列を持たせない）で、新しい発言のときだけ最後の本人の発言の先頭に `<context>` で包んで足す（`<` `>` はエスケープ）。応答の事象は `accepted {counted}`（AI を呼ぶ前）→ `progress {phase}` / `text {text}` / `tool_use {id, name, input}` → `done {stop_reason, content}` か `error {code}`。`Cache-Control: no-store`・`X-Accel-Buffering: no`。画面は ID トークンを Authorization で送るので `EventSource` ではなく fetch の ReadableStream で読む（#303）
6. **守りの順**（ここまでの失敗は AI を呼ばず数えない）: 認証・許可リスト → 資格情報と SDK（503 `chat_unavailable`）→ 上限の値の形（503）→ 本文（400 `invalid`）→ 予約額の天井（400）→ 同意（403 `consent_required`）→ 親の環境の資格情報の名前（502 `chat_failed`）→ 同時の本数（インスタンスごと 2 本。429 `chat_busy`）→ federation の ID トークン（502）→ 1 日の上限の予約（429 `chat_limited` / 503）→ SSE。締め切りは受け付けから 45 秒（精算の数秒を足しても Cloud Run の 60 秒の内側）。流し始める前の切断は `call_on_close` で同時の本数を戻す
7. **同じ財布・数え方**: 明細・チャートの読み取りと同じ日の文書・同じ判定の順（回数 → 利用者の費用 → 全体の費用）・同じバイパス。方式によらず同じ額で数える（ADR-0014）。**回数は発言ごとに 1**: 最後の発言が本人の文なら回数 +1、道具の結果の続きは +0（回数の上限でも止めない = 発言の途中で止めない。費用の 2 つは見る）。続きで回数の上限を外せないように、本人の文の後の続きは 4 往復まで（5 往復目は 400）。保存先の `reserve_read` に `count`（1 / 0）を、判定の `decide` に `count_turn` を足した。既定の上限は利用者ごと 3.00 USD・全体 5.00 USD に上げた（ADR-0010 の追記）
8. **予約額は本文の大きさから式で出す**（`pricing.chat_reserve_micro_usd`）。入力の上界 E = 指示・道具の定義・上流の会話（決まった形の JSON）・文脈の UTF-8 のバイト数 + CLI の上乗せ 20,000 トークン、t = 1 要求の上流の回数（`APP_CHAT_MAX_TURNS` = 1）、M = 最大出力 6,000。書き込み = E + (t−1)M、読み出し = (t−1)E + M(t−1)(t−2)/2、出力 = tM（option-simulator の `budget.reserve_micro_usd` の式で S = D = 0。書き込みは 1 時間の cache 作成の単価）。Sonnet 5.5 で本文 0 バイトの下限 140,000 µUSD、本文の上限いっぱい（48 KiB）で約 341,000 µUSD。天井 500,000 µUSD（`APP_CHAT_RESERVE_CEILING_MICRO_USD`）を越える本文は AI を呼ばずに 400（本文の上限で届かないことをテストで固定）
9. **モデル**: claude-sonnet-5-5・effort low（考える過程も最大出力に入るので考える量を抑える）・最大出力 6,000。設計書 8.2「聞き取りは速いもの、期間の振り返りは賢いもの」の切り替えは #305 で必要になったら足す
10. **画面で実行する道具の土台**: 道具（`ChatTool` = 名前・説明・入力の形・検査）を SDK MCP のツールとして CLI に見せ、モデルが呼んだら PreToolUse のフックが deny + `continue_=False` で止める（関数は呼ばれない前提。呼ばれたら数える）。tool_use は API が登録の検査に通して SSE と done に出し（外れたら error `bad_tool_input`）、画面が結果を付けて次の要求を送る。**#302 では道具は 0 本**（`chat_request.CHAT_TOOLS`）。#304・#305 で読むだけの道具を足し、書く道具は置かない（EPIC の終了条件 6）
11. **同意**: 初めて使うときの同意の版と時刻を `users/{uid}/settings/aiChat`（`{consentVersion, consentedAt}`）に残す。版は 1。今の版の同意が無い会話は 403 `consent_required`。端末の記録だけにしない（別の端末・守りを API に置く作法）。画面の `/api` の 403 は今「使えないアカウント」の旗を立てるので、#303 で `consent_required` を旗から外す
12. **ログ**（`event=chat`）は理由・時間・`turn`・発言の数・本人の文の字数の合計・続きの往復の数・道具の呼び出しの数・`stop`・`accepted_ms`・`spawn_ms`・`first_text_ms` などの数と決まった語だけ。会話の本文・道具の入出力・uid・メール・例外の文言は出さない。会話は保存先にも書かない（同意の文書と日の計上だけ）

## 規約の注意（資格情報）

Anthropic の文書（Claude Agent SDK の overview・Claude Code の Legal and compliance。確認日 2026-11-29。option-simulator の ADR-0001・ADR-0005 の抜粋による）は、製品・サービスを作る開発者に API キーの認証を求め、Free / Pro / Max の資格情報（サブスクの OAuth トークン）で利用者の代わりに要求を送ることを認めていない。`oauth_token` はオーナー自分専用の利用に限り（設計書 8.2・ADR-0011 と同じ）、ほかの利用者を受け入れる前に `federation` か `api_key` へ移る。clone して使う人は `api_key` か `federation` を使う（README の AI の節）。

CLI は資格情報によって prompt caching の TTL を変える（`oauth_token` は 1 時間・`api_key` は 5 分）。予約額は 1 時間の cache 作成の単価（最も高い入力の単価）で数えるので、どちらでも上界になる。

## 選択肢

- **会話を API に保存して ID で続ける**: 会話の中身が保存先に残り、削除・書き出しの形を決める必要が出る（EPIC のスコープ外）。採らない
- **履歴を本人の文の中に文で入れる（spike の B）**: CLI の内部の形に依らないが、役と道具の呼び出しの形を失い、続きの要求が作れない。採らない
- **送り口を API の中に置く**: 評価の道具（#304 の評価）が同じ守りを通せなくなる。採らない
- **回数を要求ごとに数える**: 道具の往復のある発言が 2〜5 回に数えられ、30 回がすぐ尽きる。採らない
- **会話の回数を別の財布（種類ごとの回数）にする**: 日の文書の形が変わり、AI の利用状況（#62）の数え方も変わる。オーナーの決定（同じ財布）とも違う。採らない
- **会話用の先立ての CLI を置く**: 起動の数秒を隠せるが、待たせる CLI と予約の見積もりが増える。#303 で待ち時間を測ってから決める
- **考える過程を無効にする**: 同梱の CLI が無効を送らない（spike）。採れない

## 結果

- 会話の 1 要求ごとに Firestore の読み 1（同意）とトランザクション 1（予約）と精算の書き込み 1 が増える
- 会話は明細の読み取りと同じ全体の上限（5.00 USD）を使う。会話を多く使った日は明細の読み取りが早く止まりうる（明細の予約額の 17 回分が全体に入る）。上限の値は環境変数で変えられる（ADR-0014）
- 履歴の渡し方・考える過程の扱いは CLI の版に依存する。SDK を上げるときは `api/tests/test_chat_cli.py` と `test_real_sdk_env.py` を手元で流す（CLAUDE.md「開発」）
- CLI の起動（本番で約 4.7 秒。ADR-0013）が毎回かかる。道具の往復ごとに起動し直すので、#305 はよく使う集計を先に計算して文脈に入れ、往復を減らす
- 本番の環境変数・Terraform のリソースは変えない（資格情報は明細の読み取りの設定をそのまま使う。既定の上限の値はコードで変わる）
