# 手元の開発の詳しい手順

[`README.md`](../README.md) の「試してみる」で手元に立てた後の、開発者向けの手順です。値はすべて架空です。

## 接続先を変える

開発サーバー（`npm run dev`）は、環境変数が無ければ架空のプロジェクト ID `demo-loss-note` と `http://127.0.0.1:9099` の Auth のエミュレーターに繋ぎます。接続先は `VITE_FIREBASE_PROJECT_ID`・`VITE_FIREBASE_API_KEY`・`VITE_FIREBASE_AUTH_EMULATOR_URL` などで変えられます。

本番のビルド（`npm run build`）には既定値が入りません。変数で渡してください。エミュレーターには、変数で明示し、かつプロジェクト ID が `demo-` で始まるときだけ繋ぎます（[`adr-0003-login-emulator-popup.md`](adr-0003-login-emulator-popup.md)）。

## 動いているかを確かめる

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:5173/            # 画面: 200
curl -s http://localhost:5173/api/health                                   # API の生存確認: {"status":"ok"}
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/            # Firestore: 200
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9099/            # Auth: 200
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9199/            # Storage: 応答があれば動いています（501 が返ります）
```

## API を手で試す

### 記録の API を試す・データが残ることを確かめる（合成のデータ）

記録の API（`/api/trades`・`/api/instruments`・`/api/accounts`・`/api/settings`）は、要求の `Authorization: Bearer <ID トークン>` を確かめ、その利用者の記録だけを読み書きします。手元では Auth のエミュレーターが出す ID トークン（署名がありません）を受けます。本番は使える利用者の許可リスト（環境変数 `LOSS_NOTE_ALLOWED_EMAILS`。カンマ区切りのメール）にある、確かめ済みのメールの利用者だけが使え、ほかは 403 になります（未設定なら誰も使えません）。手元のエミュレーターでは、この変数が無ければ制限しません（変数を置けば本番と同じに効きます。[`infra/README.md`](../infra/README.md)「ログインと使える利用者」）。これを受けるのは、エミュレーターの接続先があり、プロジェクト ID が `demo-` で始まるときだけです（そうでない設定で接続先があると API は起動しません。[`docs/adr-0004-records-api-auth-and-storage.md`](adr-0004-records-api-auth-and-storage.md)）。

`npm run emulators` と `npm run dev:api` を起動した状態で、架空の利用者を作り、銘柄・設定・取引を 1 つずつ作ります（値はすべて架空です）。

```sh
API=http://127.0.0.1:8000/api
json() { node -pe "JSON.parse(require('fs').readFileSync(0, 'utf8')).$1"; }
# Auth のエミュレーターに架空の利用者を作り、ID トークンを取る
TOKEN=$(curl -s -X POST -H 'Content-Type: application/json' \
  'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key' \
  -d '{"email":"test@example.com","password":"synthetic-pass","returnSecureToken":true}' | json idToken)
AUTH="Authorization: Bearer $TOKEN"
# 銘柄・設定・取引（最初に口座を使ったときに、設定の資金と許容リスクから既定の口座「口座 1」ができます）
INSTRUMENT=$(curl -s -X POST -H "$AUTH" -H 'Content-Type: application/json' "$API/instruments" \
  -d '{"name":"TEST","priceCurrency":"JPY"}' | json id)
curl -s -X PUT -H "$AUTH" -H 'Content-Type: application/json' "$API/settings" \
  -d '{"capitalYen":1000000,"riskTolerancePct":1,"performanceUnit":"R"}'
curl -s -X POST -H "$AUTH" -H 'Content-Type: application/json' "$API/trades" -d '{
  "status":"closed","source":"manual","instrumentId":"'"$INSTRUMENT"'","side":"L","lc":99.5,
  "lcDecidedBeforeEntry":true,"lcMove":{"kind":"none"},"timeframeChange":"none",
  "entries":[{"price":100,"quantity":10000}],"exit":{"time":1700000000000,"price":99.5,"reason":"lc"}}'
# Storage に画像を 1 枚（中身は何でもかまいません。ファイルを作らずに本文で送ります）
curl -s -X POST -H 'Authorization: Bearer owner' -H 'Content-Type: image/png' --data-binary 'synthetic' \
  'http://127.0.0.1:9199/upload/storage/v1/b/demo-loss-note.appspot.com/o?uploadType=media&name=synthetic.png'
```

エミュレーターを Ctrl+C で止めて `npm run emulators` で起動し直し（API は動かしたままでかまいません）、同じ利用者でログインし直して読み出します。

```sh
TOKEN=$(curl -s -X POST -H 'Content-Type: application/json' \
  'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key' \
  -d '{"email":"test@example.com","password":"synthetic-pass","returnSecureToken":true}' | json idToken)
AUTH="Authorization: Bearer $TOKEN"
curl -s -H "$AUTH" "$API/trades"         # 止める前に作った取引
curl -s -H "$AUTH" "$API/instruments"    # 銘柄
curl -s -H "$AUTH" "$API/accounts"       # 口座（資金・許容リスク・資金の履歴）
curl -s -H "$AUTH" "$API/settings"       # 設定（成績の表示など）
curl -s -H 'Authorization: Bearer owner' \
  'http://127.0.0.1:9199/download/storage/v1/b/demo-loss-note.appspot.com/o/synthetic.png?alt=media'
```

トークンが無い・壊れている・期限切れなら 401、ほかの利用者の記録は 404、形に合わない本文は 400 で、何も保存しません。手元の開発サーバー（`npm run dev:api`）は要求のパス（取引・銘柄の ID を含む）をログに出しますが、記録の中身・メール・トークンは出しません。

### 決済明細の読み取りを試す（実際の AI を呼びます）

`POST /api/statement-reads` は、決済明細の画像 1 枚（PNG / JPEG・500,000 B 以下・長辺 2,000 px 以下）を本文の生のバイトで受け取り、読み取った取引を行ごとに返します（画像も結果も保存しません。[`docs/adr-0005-statement-read-api.md`](adr-0005-statement-read-api.md)）。AI を呼ぶには、Claude Agent SDK（依存グループ `ai`）と資格情報が要ります。資格情報が無いときは 503 `read_unavailable` を返し、AI は呼びません。

| 環境変数 | 中身 |
|---|---|
| `STATEMENT_READ_CREDENTIAL` | `api_key`（既定）・`oauth_token`・`federation` のどれか。どの方式の資格情報を使うか（[`docs/adr-0011-statement-read-credentials.md`](adr-0011-statement-read-credentials.md)） |
| `ANTHROPIC_API_KEY` | `api_key` のときの Anthropic API のキー |
| `CLAUDE_CODE_OAUTH_TOKEN` | `oauth_token` のときのトークン（Claude のサブスクの資格情報。本番で使うのはオーナーだけが使う間に限ります） |
| `ANTHROPIC_FEDERATION_RULE_ID`・`ANTHROPIC_ORGANIZATION_ID`（任意で `ANTHROPIC_SERVICE_ACCOUNT_ID`・`ANTHROPIC_WORKSPACE_ID`） | `federation` のときの Workload Identity Federation の識別子。ID トークンは Google Cloud のメタデータ サーバーから要求ごとに取るので、手元では使えません（本番の Cloud Run 用） |

選んだ方式の変数だけが AI を呼ぶ子のプロセスに渡ります（ほかの方式の変数が環境にあっても渡しません）。

**資格情報の選び方**: Anthropic の規約は、製品・サービスを作る開発者に API キーの認証を求め、Claude のサブスク（Free / Pro / Max）の資格情報で利用者の代わりに要求を送ることを認めていません。`oauth_token` は自分ひとりで使う間だけにし、ほかの人に使ってもらうなら `api_key` か `federation` を選んでください。迷うなら `api_key` か `federation` です（[`docs/adr-0029-ai-chat-api.md`](adr-0029-ai-chat-api.md) の「規約の注意」）。

端末 2 の `npm run dev:api` の代わりに、資格情報を環境変数に置いた端末で次を起動します（値は表示しないでください）。

```sh
cd api
uv sync --locked --group ai
GOOGLE_CLOUD_PROJECT=demo-loss-note FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 \
  uv run --locked --group ai flask --app loss_note_api.app:create_app run -p 8000
```

上の手順で ID トークンを取ったあと、架空の値の合成の明細を送ります。

```sh
curl -s -X POST -H "$AUTH" -H 'Content-Type: image/png' \
  --data-binary @tools/statement-eval/synthetic/s01.png "$API/statement-reads"
```

応答の行の `pnl`・`feesTotal` は明細に書かれた通貨のままの損益・手数料の合計で、`pnlCurrency` がその通貨（英字 3 文字か `unknown`）です。明細の上部に会社の名前が写っていれば、応答の `profile.key` はその名前から作った短い鍵です（名前そのものは返しません）。記録する画面は、その明細から作った取引を記録したあと `PUT /api/statement-profiles/<鍵>`（本文 `{"accountId": "<口座の ID>"}`）で鍵と口座を覚え、次に同じ会社の明細を貼ったとき `profile.accountId` の口座を選びます（[`docs/adr-0017-statement-profile.md`](adr-0017-statement-profile.md)）。

### AI チャットの API を試す（実際の AI を呼びます）

`POST /api/chat` は、画面が持つ会話（発言の配列）と今いる画面の名前を受け取り、AI の答えを SSE（`text/event-stream`）で少しずつ返します。会話はサーバーに保存しません（画面が毎回全部送ります）。資格情報は明細の読み取りと同じもの（上の表）で、回数と費用も明細の読み取りと同じ 1 日の上限に数えます。初めて使う前に、本人の同意を `PUT /api/chat/consent`（本文 `{"version": 1}`）で残します。同意が無いと 403 `consent_required` です（[`docs/adr-0029-ai-chat-api.md`](adr-0029-ai-chat-api.md)）。

```sh
curl -s -X PUT -H "$AUTH" -H 'Content-Type: application/json' -d '{"version": 1}' "$API/chat/consent"
curl -sN -X POST -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"messages": [{"role": "user", "content": [{"type": "text", "text": "LC とは何ですか"}]}], "context": {"screen": "home"}}' \
  "$API/chat"
```

事象は `accepted` → `progress`・`text` → `done`（失敗は `error`）の順に届きます。

AI は、使い方・判定の決まり・用語集（`docs/user-guide/`）の目次を受け取り、要る節だけを API の中の道具 `read_doc` で読んで答えます（呼び出しは事象に出ません。進み具合は `progress` の `tool`）。文書を直したら、用語集の写し `docs/user-guide/glossary.json` は画面の用語集（`ui/src/lib/glossary.ts`）から `UPDATE_FIXTURES=1 npx vitest run tests/ui/user-guide.test.ts` で作り直します。自分の取引と集計は、画面で実行する読むだけの道具（`review_period`・`find_trades`・`trade_detail`）で読みます（AI が道具を呼ぶと `done` の `stop_reason` が `tool_use` になり、画面が結果を付けて続きを送ります。結果のキーは許可リストで、金額は送りません）。記録する・編集の画面では、今の下書きを文脈の `draft` に添え、AI は入力の案の道具 `suggest_fields`で欄の値の案を出します（案は画面のカードになり、本人が ［入れる］ を押したときだけ下書きに入ります。LC・2 つの質問など判定に効く本人の欄の案は API と画面が断ります）。答えの質は、合成の質問 30 問と振り返りの場面 10 問と入力の場面 8 問を実際の AI に送る評価の道具で測れます（資格情報の環境変数が要ります。答えの本文は `data/local/` の下にだけ書きます）:

```sh
cd tools/statement-eval
uv sync --locked --group ai
STATEMENT_READ_CREDENTIAL=oauth_token uv run --locked --group ai python -m statement_eval eval-chat \
  --answers-out ../../data/local/chat-eval/answers.json
```

終わったら `(cd api && uv sync --locked)` で AI の SDK を外し、確認コマンドと同じ状態に戻します。

## 画面の検査

全画面を幅 360 / 390 / 768 / 1440px × ダーク / ライトで開き、横スクロールの量（px）と、幅 360px で押せるものの当たりが 44×44px 未満の件数、ボタン・選択肢などの中の文字のはみ出しの件数を数値で出します。画面の行き来（戻る・再読み込み・知らない URL）・テーマの記憶・ログインの門も実際のブラウザで確かめます。Auth のエミュレーター（`npm run emulators`）を起動してから流してください（架空のアカウントで自動でログインします）。1 つでも外れれば終了コードが 0 でなくなります。開発サーバーは検査が自分で立てて閉じます。

```sh
mise exec -- npx playwright install chromium   # 初回だけ（ブラウザは手元のキャッシュに入ります）
mise exec -- npm run ui:check
mise exec -- npm run ui:check -- --shots <出力先のディレクトリ>   # 各状態の画像を撮る（画像はコミットしないでください）
mise exec -- npm run ui:check -- --changed           # 変えたファイル（origin/main からの差分）の画面だけを流す
mise exec -- npm run ui:check -- --only review,record   # 画面の単位を選んで流す（単位の一覧は -- --list）
```

開発の時だけ <http://localhost:5173/dev/parts> で部品の見本（ボタン・タップ・判定のバッジ・R と円の数字・色のトークン）が開けます。本番のビルドには入りません。画面の原則は [`docs/ui-guidelines.md`](ui-guidelines.md) にあります。

## アイコン

画面に出るアプリの名前は「損失ノート」です（リポジトリ・コード・URL の名前は loss-note）。アイコンは `ui/public/` にあり、元の `favicon.svg` を直したら `node scripts/make-icons.mjs` で `favicon.ico`・`apple-touch-icon.png` と、ホーム画面に追加したときのアイコン（`icon-192.png`・`icon-512.png`・`icon-maskable-192.png`・`icon-maskable-512.png`）を作り直します（手元の Playwright の Chromium を使います）。ホーム画面に追加したときの設定は `ui/public/manifest.webmanifest` です。

## README の画像を撮り直す

`docs/images/` の画像は、画面の検査と同じ偽の記録の API と架空の値で撮ります（実際の API・AI は呼びません）。Auth のエミュレーター（`npm run emulators`）を起動してから流してください。

```sh
mise exec -- npm run readme:shots                     # 全部を撮り直す
mise exec -- npm run readme:shots -- --only hero,chat  # 名前に含む画像だけ
```

当時のチャートの相場も、種つきの乱数で作った架空の値です。`docs/images/social.png`（1280 × 640）は、リンクを SNS に貼ったときに出るカードの画像です。GitHub のリポジトリの Settings → General → Social preview に手で設定します（README には使いません）。

## ［チャートを作る］ をその場で試す

`LOSS_NOTE_CHART_SOURCES`（コンマ区切り・試す順）を付けて `npm run dev:api` を起動すると、対応する銘柄は公開の相場データから足を取って、その場でチャートになります。未設定・空なら外へつながず、「チャートの作成は、利用できません」と表示されます（使えるものの一覧は [価格のデータの取り出し元](data-sources.md)）。知らない名前は使わずに、ログ `chart_source_unknown` を出します。

```
LOSS_NOTE_CHART_SOURCES=hyperliquid npm run dev:api
```

手元で使えるのは `hyperliquid`（公開の API。鍵は要りません）だけです。`dukascopy`（公式の S3。費用は使う人の AWS アカウントに付く）は Cloud Run の実行用 SA の ID トークンで認証するので、手元では要求を送らずに「データを取得できず」になります（[`docs/adr-0037-dukascopy-s3.md`](adr-0037-dukascopy-s3.md)）。手元の AWS の資格情報は読みません。利用規約の居住地の制限は README の注意を見てください。対応する銘柄は `api/src/loss_note_api/chart_symbols.py` と `chart_dukascopy.py`、試す順と理由は [`docs/adr-0036-chart-sources.md`](adr-0036-chart-sources.md) にあります。テストは通信しません（合成の応答）。
