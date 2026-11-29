<h1 align="center">損失ノート（loss-note）</h1>

<p align="center">
  <b>裁量トレードの「損失のコントロール」を振り返るための記録アプリ。</b><br>
  入る前に決めたこと（根拠・LC・数量）と実際の決済を比べて、同じ負け方を繰り返さないようにします。
</p>

<p align="center">
  <img src="docs/images/hero.webp" alt="スマホのダークテーマの画面 3 枚。左はホーム（直近の流れ「計画どおりが 3 件続いています」・今月の規律の計画どおり率 53% と規律コスト −3.2R の小さな曲線・直近の取引 3 件）、真ん中は記録する画面の 2 段目（読み取った明細の要約・チャート 2 枚・入る前に決めた LC 37765・根拠が崩れる条件・2 つの質問「そのまま」、下の帯に判定「A いい損失 −1.1R」と ［記録する］）、右は取引の詳細（判定「B 悪い損失」・LC の物差しで広げた後の LC と決済・R −1.6・理由「LC を広げた」・チャート 2 枚）" width="100%">
</p>

<p align="center">
  <sub>画面の画像はすべて、手元の開発サーバーと偽の API・架空の値（銘柄・価格・損益・明細・チャート・AI の答え）で撮影したものです。実際の売買の記録ではありません。</sub>
</p>

> [!NOTE]
> 損失ノートは売買の推奨・相場の予想をしません。判定・集計・AI の答えは、自分の記録を振り返るための参考情報です。投資判断はご自身の責任で行ってください。ライセンスは [MIT](LICENSE) です（無保証）。

---

裁量トレードでいちばん大切なのは、損失のコントロールです。エントリーの根拠が崩れたと分かる価格（LC）で決済できていて、そのときの損失が資金の 1〜2% に収まっていること。そのためには、ポジションを持つ時点で **根拠・LC（根拠が崩れる価格）・TP・数量** を決めておく必要があります。

損失ノートは、それが **できていたかを取引ごとに判定し、期間ごとに数える** 道具です。損益の大小ではなく、計画と実行を比べます。

- **記録の手間は、決済した後に 1 回・30 秒ほど** — 決済明細とチャートのスクショを入れ、入る前に決めた LC と 2 つの質問（LC を動かしたか・時間足を変えたか）に答えるだけです。明細は AI が読み取ります
- **判定** — A いい損失・B 悪い損失・C 極悪な損失・計画どおりの勝ち・危ない勝ち。勝っていても規律が崩れていれば「危ない勝ち」です
- **振り返り** — 計画どおり率と、規律コスト（LC を守っていれば失わずに済んだ R）を期間ごとに。何で崩れたか（崩れ方・心理・Good / More）から、該当する取引へたどれます
- **AI に聞く** — 使い方・言葉の意味・自分の取引の振り返りを、どの画面からでも聞けます

スマホのブラウザで使う作りで（ホーム画面に追加すると、アドレスバーの無い窓で開けます）、PC の広い画面にも合わせます。ダーク / ライトのテーマがあります。

## 記録する

### 1 段目「スクショを入れる」→ 2 段目「振り返る」

<table>
  <tr>
    <td width="50%"><img src="docs/images/record-stage1.webp" alt="ライト。記録する画面の 1 段目「スクショを入れる」。決済明細のスクショの枠（読み取りました・［スクショを変更］・［削除］）と、エントリー時・決済時のチャートの枠（どちらも 1 時間足）、下に ［振り返りへ進む］"></td>
    <td width="50%"><img src="docs/images/record-stage2.webp" alt="ライト。記録する画面の 2 段目「振り返る」。明細の要約（日経225mini・L・数量 1・イン 37,850 → 決済 37,760・明細の損益 −9,082円）、チャート 2 枚、入る前に決めた LC 37765、根拠が崩れる条件「押し目の安値を割ったら」、LC を動かしたか・時間足を変えたかはどちらも「そのまま」。下の帯に「A いい損失 −1.1R リスク 0.2%」と ［記録する］"></td>
  </tr>
  <tr>
    <td><b>スクショを入れる</b> — 決済明細のスクショを貼る（PC は Ctrl+V、スマホは選ぶ）と、AI が銘柄・L / S・イン・決済・数量・時刻・損益・手数料を読み取ります。根拠にした足のチャートも入れられ、時間足も読み取ります。何枚かをまとめて選ぶこともできます</td>
    <td><b>振り返る</b> — 手で入れるのは、入る前に決めていた LC（決めていなければ ［LC なし］）と、2 つの質問だけです。答えるとその場で判定と R が下の帯に出ます</td>
  </tr>
</table>

明細の画像とチャートは、読み取りのために AI の提供元（Anthropic）へ送りますが、損失ノートは保存しません（チャートは取引と一緒に保存します）。明細なしで、手ですべての欄を入れることもできます。

<table>
  <tr>
    <td width="50%"><img src="docs/images/record-saved.webp" alt="ダーク。記録した後のシート「記録しました」。A いい損失 −1.1R・逆指値で切れた（証拠あり）、このときの心理のチップ（平常心を選択・取り戻したい・減るのが嫌・ポジりたい・ほかの心理（17））と ［完了］"></td>
    <td width="50%"><b>記録した後</b> — 判定と一緒に「このときの心理」を 1 タップで残せます（平常心・取り戻したい・ポジりたい など）。後で振り返りの「何で崩れたか」に数えます。<br><br>オプションは、足（買い / 売り・P / C・行使価格・限月）ごとにポジションとして記録できます。両建てで決済の代わりにした取引は、本玉と結んで 1 つのまとまりとして判定します。</td>
  </tr>
</table>

## 判定を見る

<p align="center">
  <img src="docs/images/detail-pc.webp" alt="PC のダークテーマ。取引の詳細。判定「B 悪い損失」、LC の物差し（決めた LC 38,920 から広げた後の LC 38,850 まで決済が −1R を越えた区間をオレンジで）、R −1.6・リスク 0.5%・損益 −38,000円、数量 2・適正の数量 4、理由「LC を広げた（38,920 → 38,850）」、答えの札、エントリー時・決済時の 1 時間足のチャート" width="100%">
</p>

取引の詳細では、判定と理由・R・リスク（資金に対する %）・損益と、**LC の物差し**（決めた LC・イン・決済・広げた後の LC を R の目盛りに並べた図）を見ます。答えた質問の札とチャート 2 枚も同じ画面に並びます。

<table>
  <tr>
    <td width="33%"><img src="docs/images/detail-risky.webp" alt="ライト。危ない勝ちの取引の詳細。「勝っても、規律は崩れています。」「時間足を変えた」、R +1.0R は静かな形、時間足の札「長い足へ」に印"></td>
    <td width="33%"><img src="docs/images/detail-why.webp" alt="ライト。取引の詳細の「なぜ崩れたか」のカード。心理（ポジりたい・取り戻したい）、Good / More の More（根拠が揃う前に入った・数量が多すぎた）、［この取引を振り返る］、総評"></td>
    <td width="33%"><img src="docs/images/option.webp" alt="ダーク。オプションのポジション（日経225OP）の詳細。判定 A いい損失、原資産の LC の物差し、R −0.9・リスク 0.8%・損益 −71,100円、1R は LC での損失の見込みから、エントリー時の Δ と ν、足の表（買い 1 · P 37,000 · 2027-01 ほか）"></td>
  </tr>
  <tr>
    <td><b>危ない勝ち</b> — 勝っても、LC を広げた・時間足を変えたなど規律が崩れていれば「危ない勝ち」。R は目立たない形で出します</td>
    <td><b>なぜ崩れたか</b> — 心理のタグと Good / More（良かったこと・次はこうする）、総評。タグを押すと同じ心理の取引へ</td>
    <td><b>オプション</b> — 原資産の LC で判定し、1R は LC での損失の見込みから。エントリー時の Δ・ν の向きと足の表も</td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%"><img src="docs/images/trades.webp" alt="ライト。取引の一覧。2026年11月の見出し（20 件 · 計画どおり 10）、判定の印つきの行（日経225mini · L・A いい損失・−1.0R・リスク 0.5% など。両建て・オプションの足 3 の行も）"></td>
    <td width="50%"><img src="docs/images/group.webp" alt="ライト。両建てのまとまりの画面。判定「計画どおりの勝ち」+0.2R、固定の時点と価格、メンバー（本玉 日経225mini L 2・決済の代わり 日経225mini S 2）"></td>
  </tr>
  <tr>
    <td><b>取引の一覧</b> — 決済の月ごとに、判定の印・R・リスクを並べます</td>
    <td><b>両建て</b> — 本玉と決済の代わりを結ぶと、固定した時点を決済として 1 件に判定します</td>
  </tr>
</table>

## 振り返る

<table>
  <tr>
    <td width="33%"><img src="docs/images/review-top.webp" alt="ライト。振り返りのタブ（7日）。「崩れで −3.2R」・守っていれば −6.4R · 実際 −9.6R、実際の R の累積と計画どおりだったらの 2 本の曲線と差の帯、計画どおり率 53%（10 / 19 件）と判定の内訳"></td>
    <td width="33%"><img src="docs/images/review-why.webp" alt="ダーク。振り返りの「何で崩れたか」の崩れ方。LC を広げた 5 件・崩れで −3.2R の棒、件数が少ない崩れ方（LC を決めずに入った・逆指値を取消・時間足を変えた・持ち続けた・過剰リスク・金額ありきの LC）"></td>
    <td width="33%"><img src="docs/images/review-trades.webp" alt="ライト。期間の取引「LC を広げた」。5 件・規律コスト 崩れで −3.2R、B 悪い損失の取引 5 行"></td>
  </tr>
  <tr>
    <td><b>いくら</b> — 期間の規律コスト（崩れで失った R）と、実際 / 計画どおりだったらの曲線。計画どおり率と判定の内訳</td>
    <td><b>なぜ</b> — 何で崩れたかを、崩れ方・心理・More・Good で切り替えて数えます</td>
    <td><b>どの取引</b> — 行を押すと、その崩れ方・心理の取引だけを並べた画面へ。そこから 1 件ずつ詳細へ</td>
  </tr>
</table>

期間は 1 日・7 日・1 か月・3 か月・指定から選べます。表で見たいときは「数で見る」の画面もあります。ホームには今月の規律と、直近の流れ（計画どおりが何件続いているか）が出ます。

<p align="center">
  <img src="docs/images/review-pc.webp" alt="PC のダークテーマ。振り返りのタブ（7日）。崩れで −3.2R の大きな数字と、2 本の曲線と差の帯、計画どおり率 53% と内訳の帯" width="100%">
</p>

## AI に聞く

<table>
  <tr>
    <td width="50%"><img src="docs/images/chat.webp" alt="ダーク。AI に聞くの会話のシート。質問「この 1 週間、何で崩れることが多いですか」への答え（いちばん多い崩れ方は LC を広げた 5 件・崩れで −3.2R、5 件のうち 3 件に取り戻したいのタグ、次はこうする提案、用語「LC を動かしたか」へのリンク）、下に質問の欄と今日の残りの回数"></td>
    <td width="50%">画面の右上のボタンから、どの画面でも開けます。<br><br><b>使い方・言葉の意味</b> — 使い方の文書・判定の決まり・用語集を読んで答え、言葉は用語集へのリンクにします。<br><br><b>自分の取引の振り返り</b> — 期間の集計と取引を読み（金額は送りません）、何で崩れたか・次はどうするかを一緒に考えます。<br><br><b>入力の手伝い</b> — 記録する・編集の画面では欄の値の案を出し、本人が ［入れる］ を押したときだけ入ります（LC と 2 つの質問は本人が答えます）。<br><br>回数と費用には 1 日の上限があります。</td>
  </tr>
</table>

## 使い方の文書

- [損失ノートの使い方](docs/user-guide/guide.md) — 画面ごとの使い方
- [判定の決まり](docs/user-guide/rules.md) — A / B / C・危ない勝ち・計画どおりの勝ちの決め方と R の計算

アプリの「AI に聞く」も、この 2 つと用語集を読んで答えます。設計は [`docs/design.md`](docs/design.md)、画面の原則は [`docs/ui-guidelines.md`](docs/ui-guidelines.md) にあります。

## 自分の環境で動かす

誰でも clone して、自分の手元・自分の GCP のプロジェクトで動かせる作りです。構成は 1 つの Cloud Run（画面と API を同じオリジンから配る）・Firestore・Firebase Authentication（Google でログイン）で、画面は TypeScript + Vite + Preact、API は Python（Flask）です。決済明細の読み取りと「AI に聞く」は Anthropic の API を使います（資格情報が無ければ、その機能だけが使えず、手で記録できます）。

手元で動かす手順は下の「前提の道具」から、本番（GCP）に出す手順は [`infra/README.md`](infra/README.md) にあります。

### 前提の道具

- [mise](https://mise.jdx.dev/)（道具の版をそろえるために使います。リポジトリの `mise.toml` に Node 24.22.3・Java 21（Temurin 21.0.13）・uv 0.13.6・terraform 1.17.1 の版が書いてあります）
- git・curl

```sh
git clone https://github.com/<OWNER>/<REPO>.git
cd <REPO>
mise trust && mise install
mise exec -- npm ci
(cd api && mise exec -- uv sync --locked)
```

以下のコマンドは、mise を有効にしたシェル（`mise activate`）か、`mise exec -- <コマンド>` で実行してください。Python 3.13 は uv が `api/.python-version` などを見て用意します。

### 手元で動かす

端末を 3 つ開き、それぞれで次を起動します。

| 端末 | コマンド | 起動するもの |
|---|---|---|
| 1 | `npm run emulators` | Firebase のエミュレーター（Firestore 8080・Auth 9099・Storage 9199、UI 4000） |
| 2 | `npm run dev:api` | API（8000）。エミュレーター（架空のプロジェクト ID `demo-loss-note`）に繋ぎます |
| 3 | `npm run dev` | 画面の開発サーバー（5173）。`/api` は API に渡します |

エミュレーターのプロジェクト ID は架空の `demo-loss-note` です。GCP のプロジェクトやログインは要りません。初回の起動ではエミュレーターの本体（jar）を取得します。

ブラウザで <http://localhost:5173/> を開くと画面が出ます。応答は次のように確かめられます。

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:5173/            # 画面: 200
curl -s http://localhost:5173/api/health                                   # API の生存確認: {"status":"ok"}
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/            # Firestore: 200
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9099/            # Auth: 200
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9199/            # Storage: 応答があれば動いています（501 が返ります）
```

#### 取引を手で記録する

ログインして [記録する] を開き、銘柄・L / S・イン・決済・数量・決済の時刻、LC（入る前に決めていなかった・後から決めたときは［LC なし］。価格を入れると「入る前に決めていた」として記録します）、2 つのタップ（LC を動かしたか・時間足を変えたか）を入れると、判定（A / B / C・危ない勝ち・計画どおりの勝ち）・理由・R がその場で出ます。足りない欄はボタンの上に名前で出ます。[記録する] で保存し、[次の取引を記録] で次へ進みます。銘柄が一覧に無ければ、名前だけで銘柄を足します（乗数 1・価格の通貨 未設定）。入力の途中の値は端末に保存しないので、画面を離れると消えます。

#### 決済明細のスクショから記録する

記録する画面に決済明細のスクショを貼る（PC は画面を開いたまま Ctrl+V、スマホは [スクショを選ぶ]）と、画像を端末で描き直して（PNG か JPEG・500,000 B 以下・長辺 2,000 px 以下）読み取りに送り、銘柄・L / S・イン・決済・数量・時刻・損益・手数料の欄に「読み取り」の印つきで入れます。読み取りを待つ間も LC・一言・2 つのタップを入れられます。読み取りには API の AI の資格情報が要ります（下の「決済明細の読み取りを試す」）。資格情報が無いときは「今は読み取りを使えません。手で入れてください。」が出て、同じ欄に手で入れて記録できます。明細の画像と読み取りの結果は端末にもサーバーにも保存しません。

開いてから判定が出るまでの秒数の測り方は [`docs/record-timing-check.md`](docs/record-timing-check.md) にあります。

### ログイン（手元）

画面はログインしないと開けません。手元では Firebase Authentication のエミュレーターでログインします（`npm run emulators` を起動しておきます）。

1. <http://localhost:5173/> を開くとログイン画面になります。[Google でログイン] を押します
2. 開いた小さな画面（エミュレーターのログインの画面）で [Add new account] → [Auto-generate user information] → [Sign in with Google.com] を押します。架空のアカウントが作られ、ログインします（実在のメールは要りません）
3. 設定の画面の [ログアウト] でログアウトします

ログインの画面は Google の script（apis.google.com）を読み込むので、ネットに出られない環境ではログインできません（ログイン画面に「ログインのサービスにつながりません」と出ます）。エミュレーターが止まっているときも同じ文言が出ます。接続先は環境変数（`VITE_FIREBASE_PROJECT_ID`・`VITE_FIREBASE_API_KEY`・`VITE_FIREBASE_AUTH_EMULATOR_URL` など）で変えられます。開発サーバー（`npm run dev`）では、変数が無ければ架空の `demo-loss-note` と `http://127.0.0.1:9099` のエミュレーターを使います。本番のビルド（`npm run build`）には既定値が入らないので、変数で渡してください（エミュレーターには、変数で明示し、かつプロジェクト ID が `demo-` で始まるときだけ繋ぎます）（[`docs/adr-0003-login-emulator-popup.md`](docs/adr-0003-login-emulator-popup.md)）。

### 止める・データの置き場

- エミュレーターは **Ctrl+C で止めてください**。止めるときにデータを `data/local/emulator/` に書き出し、次の `npm run emulators` で読み込みます
- 強制終了（`kill -9`・端末ごと閉じるなど）では書き出さないので、**最後に Ctrl+C で止めた時点のデータに戻ります**。強制終了のあとに Firestore のエミュレーター（java）が残ってポートがふさがっていたら、その java のプロセスを止めてから起動し直してください
- `data/local/` は git に無視されていてコミットされません。画面の開発サーバーからも配りません
- データを消して最初からにするときは、エミュレーターを止めてから `data/local/emulator/` を消します

### 本番に出す（GCP）

自分の GCP プロジェクトに本番の土台（API・Terraform の state のバケット・GitHub Actions からの鍵なしの認証・コンテナイメージの置き場・Firebase・月の予算の通知）を作る手順は [`infra/README.md`](infra/README.md) にあります。本番へのデプロイ（main へのマージ → CI → 承認）・確認・切り戻し・Firestore のバックアップからの戻しの手順も同じ文書にあります。

## 開発

ディレクトリの役割・計算を置く場所・データの読み書きの経路・作業の規約は [`CLAUDE.md`](CLAUDE.md) にあります。

### 確認コマンド

個人の値（メールアドレス・ホームのパス・Cloud Run の URL など）が追跡中のファイルに無いかの検査、型検査・lint・テスト・ビルド・ビルド結果の CSP の検査（画面）と、lint・テスト（決済明細の読み取りの部品 `packages/statement-read/`、API、読み取りを測る道具 [`tools/statement-eval/`](tools/statement-eval/README.md)）、本番の土台と Cloud Run の Terraform（[`infra/`](infra/README.md)。書式・検証と、モックのプロバイダのテスト）、本番のイメージのビルドと検査（docker が要ります）をまとめて流します。API のテストは、エミュレーター（Auth・Firestore）を自分で起動して流す段もあります（Java が要ります。`npm run emulators` を動かしているとポートがぶつかるので、止めてから流してください）。AI は呼びません（資格情報は要りません）。CI（`.github/workflows/ci.yml`）も同じ検査を走らせます。

```sh
mise exec -- bash -c '.github/scripts/repo-values-check.test.sh && .github/scripts/repo-values-check.sh && npm ci && npm run check:pinned && npm run typecheck && npm run lint && npm test && npm run build && .github/scripts/csp-check.test.sh && .github/scripts/csp-check.sh dist/index.html && (cd packages/statement-read && uv sync --locked && uv run --locked ruff check && uv run --locked pytest -q) && (cd api && uv sync --locked && uv run --locked ruff check && uv run --locked pytest -q) && npm run test:api:emulator && (cd tools/statement-eval && uv sync --locked && uv run --locked ruff check && uv run --locked pytest -q) && terraform fmt -check -recursive infra && terraform -chdir=infra/bootstrap init -backend=false -input=false -no-color && terraform -chdir=infra/bootstrap validate -no-color && terraform -chdir=infra/bootstrap test -no-color && .github/scripts/tf-required-variables.sh && .github/scripts/tf-iam-grants.test.sh && .github/scripts/tf-iam-grants.sh && terraform -chdir=infra/prod init -backend=false -input=false -no-color && terraform -chdir=infra/prod validate -no-color && terraform -chdir=infra/prod test -no-color && .github/scripts/tf-required-variables.sh infra/prod project_id image firebase_auth_domain && .github/scripts/image.sh loss-note check-dockerignore && docker build -t loss-note:ci . && .github/scripts/image-check.sh loss-note:ci && .github/scripts/workflow-concurrency-check.test.sh && .github/scripts/workflow-concurrency-check.sh'
```

### API を手で試す

#### 記録の API を試す・データが残ることを確かめる（合成のデータ）

記録の API（`/api/trades`・`/api/instruments`・`/api/accounts`・`/api/settings`）は、要求の `Authorization: Bearer <ID トークン>` を確かめ、その利用者の記録だけを読み書きします。手元では Auth のエミュレーターが出す ID トークン（署名がありません）を受けます。本番は使える利用者の許可リスト（環境変数 `LOSS_NOTE_ALLOWED_EMAILS`。カンマ区切りのメール）にある、確かめ済みのメールの利用者だけが使え、ほかは 403 になります（未設定なら誰も使えません）。手元のエミュレーターでは、この変数が無ければ制限しません（変数を置けば本番と同じに効きます。[`infra/README.md`](infra/README.md)「ログインと使える利用者」）。これを受けるのは、エミュレーターの接続先があり、プロジェクト ID が `demo-` で始まるときだけです（そうでない設定で接続先があると API は起動しません。[`docs/adr-0004-records-api-auth-and-storage.md`](docs/adr-0004-records-api-auth-and-storage.md)）。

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

#### 決済明細の読み取りを試す（実際の AI を呼びます）

`POST /api/statement-reads` は、決済明細の画像 1 枚（PNG / JPEG・500,000 B 以下・長辺 2,000 px 以下）を本文の生のバイトで受け取り、読み取った取引を行ごとに返します（画像も結果も保存しません。[`docs/adr-0005-statement-read-api.md`](docs/adr-0005-statement-read-api.md)）。AI を呼ぶには、Claude Agent SDK（依存グループ `ai`）と資格情報が要ります。資格情報が無いときは 503 `read_unavailable` を返し、AI は呼びません。

| 環境変数 | 中身 |
|---|---|
| `STATEMENT_READ_CREDENTIAL` | `api_key`（既定）・`oauth_token`・`federation` のどれか。どの方式の資格情報を使うか（[`docs/adr-0011-statement-read-credentials.md`](docs/adr-0011-statement-read-credentials.md)） |
| `ANTHROPIC_API_KEY` | `api_key` のときの Anthropic API のキー |
| `CLAUDE_CODE_OAUTH_TOKEN` | `oauth_token` のときのトークン（Claude のサブスクの資格情報。本番で使うのはオーナーだけが使う間に限ります） |
| `ANTHROPIC_FEDERATION_RULE_ID`・`ANTHROPIC_ORGANIZATION_ID`（任意で `ANTHROPIC_SERVICE_ACCOUNT_ID`・`ANTHROPIC_WORKSPACE_ID`） | `federation` のときの Workload Identity Federation の識別子。ID トークンは Google Cloud のメタデータ サーバーから要求ごとに取るので、手元では使えません（本番の Cloud Run 用） |

選んだ方式の変数だけが AI を呼ぶ子のプロセスに渡ります（ほかの方式の変数が環境にあっても渡しません）。

**資格情報の選び方**: Anthropic の規約は、製品・サービスを作る開発者に API キーの認証を求め、Claude のサブスク（Free / Pro / Max）の資格情報で利用者の代わりに要求を送ることを認めていません。`oauth_token` は自分ひとりで使う間だけにし、ほかの人に使ってもらうなら `api_key` か `federation` を選んでください。迷うなら `api_key` か `federation` です（[`docs/adr-0029-ai-chat-api.md`](docs/adr-0029-ai-chat-api.md) の「規約の注意」）。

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

応答の行の `pnl`・`feesTotal` は明細に書かれた通貨のままの損益・手数料の合計で、`pnlCurrency` がその通貨（英字 3 文字か `unknown`）です。明細の上部に会社の名前が写っていれば、応答の `profile.key` はその名前から作った短い鍵です（名前そのものは返しません）。記録する画面は、その明細から作った取引を記録したあと `PUT /api/statement-profiles/<鍵>`（本文 `{"accountId": "<口座の ID>"}`）で鍵と口座を覚え、次に同じ会社の明細を貼ったとき `profile.accountId` の口座を選びます（[`docs/adr-0017-statement-profile.md`](docs/adr-0017-statement-profile.md)）。

#### AI チャットの API を試す（実際の AI を呼びます）

`POST /api/chat` は、画面が持つ会話（発言の配列）と今いる画面の名前を受け取り、AI の答えを SSE（`text/event-stream`）で少しずつ返します。会話はサーバーに保存しません（画面が毎回全部送ります）。資格情報は明細の読み取りと同じもの（上の表）で、回数と費用も明細の読み取りと同じ 1 日の上限に数えます。初めて使う前に、本人の同意を `PUT /api/chat/consent`（本文 `{"version": 1}`）で残します。同意が無いと 403 `consent_required` です（[`docs/adr-0029-ai-chat-api.md`](docs/adr-0029-ai-chat-api.md)）。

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

### 画面の検査

全画面を幅 360 / 390 / 768 / 1440px × ダーク / ライトで開き、横スクロールの量（px）と、幅 360px で押せるものの当たりが 44×44px 未満の件数、ボタン・選択肢などの中の文字のはみ出しの件数を数値で出します。画面の行き来（戻る・再読み込み・知らない URL）・テーマの記憶・ログインの門も実際のブラウザで確かめます。Auth のエミュレーター（`npm run emulators`）を起動してから流してください（架空のアカウントで自動でログインします）。1 つでも外れれば終了コードが 0 でなくなります。開発サーバーは検査が自分で立てて閉じます。

```sh
mise exec -- npx playwright install chromium   # 初回だけ（ブラウザは手元のキャッシュに入ります）
mise exec -- npm run ui:check
mise exec -- npm run ui:check -- --shots <出力先のディレクトリ>   # 各状態の画像を撮る（画像はコミットしないでください）
mise exec -- npm run ui:check -- --changed           # 変えたファイル（origin/main からの差分）の画面だけを流す
mise exec -- npm run ui:check -- --only review,record   # 画面の単位を選んで流す（単位の一覧は -- --list）
```

開発の時だけ <http://localhost:5173/dev/parts> で部品の見本（ボタン・タップ・判定のバッジ・R と円の数字・色のトークン）が開けます。本番のビルドには入りません。画面の原則は [`docs/ui-guidelines.md`](docs/ui-guidelines.md) にあります。

### アイコン

画面に出るアプリの名前は「損失ノート」です（リポジトリ・コード・URL の名前は loss-note）。アイコンは `ui/public/` にあり、元の `favicon.svg` を直したら `node scripts/make-icons.mjs` で `favicon.ico`・`apple-touch-icon.png` と、ホーム画面に追加したときのアイコン（`icon-192.png`・`icon-512.png`・`icon-maskable-192.png`・`icon-maskable-512.png`）を作り直します（手元の Playwright の Chromium を使います）。ホーム画面に追加した窓（`ui/public/manifest.webmanifest`。オフラインでは使えません）でログインできない・ログインの画面から戻ってこないときは、窓を一度閉じ、Safari（Android は Chrome）のタブで開けば今までどおり使えます。

### README の画像を撮り直す

`docs/images/` の画像は、画面の検査と同じ偽の記録の API と架空の値で撮ります（実際の API・AI は呼びません）。Auth のエミュレーター（`npm run emulators`）を起動してから流してください。

```sh
mise exec -- npm run readme:shots                     # 全部を撮り直す
mise exec -- npm run readme:shots -- --only hero,chat  # 名前に含む画像だけ
```

## ライセンス

[MIT](LICENSE)
