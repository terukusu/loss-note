# 文書の一覧

損失ノート（loss-note）の文書です。はじめての方は [README](../README.md) からどうぞ。

## 使う人へ

- [損失ノートの使い方](user-guide/guide.md) — 画面ごとの使い方
- [判定の決まり](user-guide/rules.md) — A / B / C・危ない勝ち・計画どおりの勝ちの決め方と、R・規律コストの計算

## 自分の環境で動かす人へ

- [手元の開発の詳しい手順](local-dev.md) — 接続先・API を手で試す・画面の検査・画像の作り直し
- [価格のデータの取り出し元](data-sources.md) — 何も設定しないと何が見えるか・何を設定すると何が使えるか・新しい取り出し元の足し方
- [自分の GCP に出す](../infra/README.md) — 土台の作成・デプロイ・切り戻し・バックアップからの戻し

## 作りを知りたい人へ

- [しくみと構成](architecture.md) — 全体の図・データの流れ・設計の考え方。最初に読むならこれです
- [設計書](design.md) — 決めたこと・記録の形・判定と集計の決まり・画面。長いので、目次から必要な章を開いてください
- [画面の原則](ui-guidelines.md) — 操作の規則・画面の言葉・検査の項目
- [記録の時間の計り方](record-timing-check.md) — 「30 秒で記録」の確かめ方
- [決済明細の読み取りの部品](../packages/statement-read/README.md)・[読み取りを測る道具](../tools/statement-eval/README.md)

## 設計判断（ADR）

何を選び、何を選ばなかったかと、その理由です。全部で 43 件あります。

### プロダクトの形（画面・操作）

- [0002](adr-0002-spa-routing.md) — 画面の行き来（SPA のルーター）
- [0007](adr-0007-trade-delete-undo.md) — 取引を消す [元に戻す] は、画面で隠して取り消しの時間の後に削除を送る
- [0016](adr-0016-trade-list-pages.md) — 取引の一覧は並びの鍵のカーソルでページに分け、画面は末尾に近づいたら続きを読む
- [0018](adr-0018-pwa-without-service-worker.md) — ホーム画面に追加して開ける形は manifest とアイコンだけにし、サービスワーカーは置かない
- [0019](adr-0019-drafts-in-memory.md) — 記録・編集の書きかけは、画面を移っても同じタブの記憶に残し、[キャンセル] は捨てて [元に戻す] で戻す
- [0021](adr-0021-app-shell-tabs-sheets-forms.md) — 画面をアプリの殻（下のタブ・3 つの重ね方・3 つの形）で組み、依存を足さずに作る
- [0026](adr-0026-number-font.md) — 数字の部品だけに、Inter を数字・符号・英大文字に切り出した書体を同梱する
- [0030](adr-0030-share-target.md) — 写真の「共有」は API が同じ応答に折り返して受け取り、サービスワーカーは置かない

### 記録と振り返り

- [0012](adr-0012-accounts.md) — 口座を足し、取引ごとに口座を持つ。既定の口座は読むときに設定から 1 回だけ作る
- [0022](adr-0022-emotion-tags.md) — 心理のタグを取引の文書の最上位に ID の集合で持ち、専用の入口で置き換える
- [0023](adr-0023-emotion-tag-choices.md) — 心理のタグの選択肢に出さないものを、利用者ごとの別の文書に「出さない」集合で持つ
- [0024](adr-0024-trade-reflection.md) — 取引の Good / More を取引の文書の最上位に持ち、専用の入口で置き換える
- [0025](adr-0025-data-export.md) — データの書き出しは API の 1 つの入口から読み、画面が object URL で保存する
- [0027](adr-0027-position-groups.md) — 両建て（決済の代わり）は取引の外のまとまりで結び、固定した時点の価格で 1 件として判定する
- [0031](adr-0031-notes.md) — 気づきは取引と別の記録にし、関係する取引の ID だけを持つ
- [0032](adr-0032-pending-review.md) — 振り返り待ちは record の印にし、答えの欄を持たず、判定・集計に入れない

### 取り込みと AI の読み取り

- [0001](adr-0001-statement-read-eval.md) — 決済明細の読み取りを測る道具
- [0005](adr-0005-statement-read-api.md) — 決済明細の読み取りの入口（送り口・資格情報・共有の部品・画像を残さない）
- [0010](adr-0010-statement-read-limits.md) — 本番の決済明細の読み取りは、Firestore の日の文書で回数と費用の上限を予約してから送り、資格情報は Secret Manager の入れ物 1 つに置く
- [0011](adr-0011-statement-read-credentials.md) — 明細の読み取りの資格情報は 3 つの方式から選び、子の CLI に渡す環境を方式ごとの許可リストで組み立てる
- [0013](adr-0013-statement-read-warm-cli.md) — 明細の読み取りの CLI を、CPU が割り当てられている間に 1 つ先に立て、1 回の読み取りで捨てる
- [0014](adr-0014-ai-limits-per-user-and-bypass.md) — AI の上限に利用者ごとの費用を足し、上限を受けない利用者（バイパス）のリストを持ち、上限の値を環境変数で変えられるようにする
- [0015](adr-0015-chart-timeframe-read.md) — チャートの時間足の表示の読み取りは、明細の読み取りの送り口・守り・1 日の上限を共有し、書かれた表記を純関数で列挙に直す
- [0017](adr-0017-statement-profile.md) — 決済明細から口座を選ぶ手がかりは、会社の名前から作った利用者ごとの一方向の鍵だけを覚え、損益は通貨が口座と合うときだけ流し込む
- [0033](adr-0033-fill-history-read.md) — 約定の履歴の読み取りを新しい種類として足し、組み方は画面の純関数、保存は既存の作成を 1 件ずつにする

### AI チャット

- [0029](adr-0029-ai-chat-api.md) — AI チャットの入口は、明細の読み取りの送り口の守りと 1 日の上限（同じ財布）を共有し、会話は画面が毎回全部送り、SSE で返す

### 当時のチャートと価格のデータ

- [0006](adr-0006-chart-images-api-relay.md) — 根拠の足のチャート画像は API が中継し、Firestore に取引と同じトランザクションで置く
- [0034](adr-0034-trade-bars.md) — 取引に足のデータ（OHLCV）を 1 本付けて、取引と別の文書に JSON の文字で持つ
- [0035](adr-0035-bars-attach.md) — 取り込みの後の足は、手元の管理用の道具が API と同じ書き込みで本番の Firestore に付ける
- [0036](adr-0036-chart-sources.md) — ［チャートを作る］ は、公開の相場データを順に試してその場で足を付ける
- [0037](adr-0037-dukascopy-s3.md) — 当時の足の 2 つ目の取得元は、Dukascopy の公式の S3 の 1 分足を鍵なしで読む
- [0038](adr-0038-bar-frames.md) — 当時の足は、時間足ごとに別の文書を足して 5 つから選べるようにする
- [0039](adr-0039-chart-indicators.md) — 当時のチャートの指標は画面で計算し、期間と色は利用者ごとに保存する
- [0040](adr-0040-index-bars-for-derivatives.md) — 日経 225 の先物・オプションの取引に、指数の足を当てる
- [0041](adr-0041-open-pnl.md) — 保有中の含み損益を、足の高値・安値から画面で計算する
- [0042](adr-0042-price-source-ports.md) — 足とオプションの気配の取り出し元を同じ形の口にそろえ、無いときは「利用できません」と言う
- [0043](adr-0043-iv-bars-for-nikkei-vi.md) — 日経平均VI の先物のチャートを、自分の BigQuery の表にある日経 225 の IV から描く

### オプション

- [0020](adr-0020-option-positions-legs.md) — オプションの組み合わせは今の取引の文書に「原資産の計画 + 足」で持ち、ポジション ID は取引の ID にする
- [0028](adr-0028-option-greeks.md) — オプションのポジションの向きを、option-simulator のブラック 76 を移したエントリー時の Δ とベガで示す

### 土台（ログイン・API・本番）

- [0003](adr-0003-login-emulator-popup.md) — ログイン（Auth のエミュレーターと Google ログインのポップアップ）
- [0004](adr-0004-records-api-auth-and-storage.md) — 記録の API（ID トークンの検証・エミュレーターの守り・保存の形）
- [0008](adr-0008-production-foundation.md) — 本番の土台は、プロジェクトを gcloud で作り、中身を所有者が apply する Terraform（bootstrap）に置く
- [0009](adr-0009-production-delivery.md) — 本番は 1 つの Cloud Run で画面と API を配り、CI の成功の後に承認つきでデプロイし、GitHub から切り戻せるようにする
