# 価格のデータの取り出し元

loss-note は、価格のデータが無くても使えます。このページは、自分の環境で動かす人に向けて、何も設定しないと何が見えるか、何を設定すると何が使えるようになるか、新しい取り出し元をどう足すかをまとめたものです。

## 何も設定しないとき

外の相場データへは 1 回もつなぎません。使えないのは次の 3 つだけです。

| 使えないもの | 画面の文 | 代わりにできること |
|---|---|---|
| ［チャートを作る］（当時のチャートをその場で作る） | 「チャートの作成は、利用できません」「相場データの取得元がありません」 | ［スクショを入れる］ でチャートのスクショを入れる |
| 当時のチャートに、まだ保存していない時間足を足す（手元の道具で足を付けた取引） | その時間足だけ表示されず、理由が出ます | 保存してある時間足で見る |
| オプションのポジションの「保有中の含み損益」（当時のチャートのある取引だけに出ます） | 「オプション価格の取得元が無いため、利用できません」 | なし。チャートのほかの表示は使えます |

記録・判定・振り返り・約定の履歴の取り込みなど、ほかの機能はすべて使えます。オプションでない取引の含み損益は、当時のチャートの足から計算するので、オプションの設定は要りません。

## 設定すると使えるもの

API を動かす環境変数で選びます。手元では `npm run dev:api` を起動する環境、本番では GitHub の設定（[`infra/README.md`](../infra/README.md) の「prod の変数」）から渡します。

| 使えるようになるもの | 環境変数 | 既定 | 取り出し元 |
|---|---|---|---|
| 当時のチャートをその場で作る | `LOSS_NOTE_CHART_SOURCES`（コンマ区切り・試す順） | 空 = 使わない | `hyperliquid`（公開の API。鍵は要らない）・`dukascopy`（公式の S3。Cloud Run だけ・費用は自分の AWS アカウント） |
| 〃（`dukascopy` を使うとき） | `LOSS_NOTE_DUKASCOPY_ROLE_ARN` | 空 | S3 を読む AWS のロール（`infra/README.md` の「Dukascopy の足」） |
| 日経225 オプションの含み損益 | `LOSS_NOTE_OPTION_PRICES_TABLE`・`LOSS_NOTE_OPTION_PRICES_LOCATION`（2 つとも必要） | 空 = 使わない | 自分の BigQuery の表 1 つ |
| 〃（取り出し元の名前） | `LOSS_NOTE_OPTION_PRICES_SOURCE` | 空 = `bigquery` | `bigquery` |

- `LOSS_NOTE_OPTION_PRICES_SOURCE` は、組み込みが `bigquery` の 1 つだけの間は設定しなくてかまいません。本番へ渡す道（`infra/prod/run.tf` の環境変数）はまだ置いていないので、本番で使うときに足します
- 知らない名前は使わず、起動のログ `chart_source_unknown`・`option_prices_unknown` に残します。ほかの機能は止まりません
- 設定が足りない・形が違うときも使わず、起動のログ `option_prices_unconfigured`（表の名前か場所が無い・形が違う）・`chart_source_unconfigured`（`dukascopy` のロールが無い・形が違う）に残します。設定したのに「利用できません」と出るときは、この 4 つのログを確かめてください。値はログに出ません
- 手元の道具で TradingView の足を付けることもできます（アプリからはつなぎません。[`adr-0035-bars-attach.md`](adr-0035-bars-attach.md)）
- 外へ送るのは、足では記号・時間足・期間、気配では限月の範囲・行使価格・種類・期間だけです。取引の価格・数量・利用者の情報は送りません

### 設定した後に表示される文

| 状態 | 画面の文 |
|---|---|
| 1 日の上限に達した | 「今日のデータの上限に達しました。次の朝 9 時（日本時間）から読めます」 |
| 通信の失敗など | 「オプション価格を読めませんでした。開き直すと、もう一度読みます」 |
| 対応していないオプション（日経225 以外など。設定が無くても同じ） | 「この銘柄のオプション価格には対応していません」 |
| 対応するデータの無い銘柄のチャート | 「この取引のチャートは、アプリでは作れません」 |

### 自分のオプションの価格を使う

次の列を持つ表を自分の BigQuery に用意すれば、コードを変えずに使えます: `last_trading_day`・`target_price`・`type`・`started_at`・`snapshots`・`last_at`・`mid_close`。型と意味、権限の付け方、費用の上限は [`infra/README.md`](../infra/README.md) の「オプションの気配」にあります。読むのは日経225 オプションの月次の限月（乗数 1,000）だけです。

BigQuery を読むのは Cloud Run の実行用サービス アカウントです。手元の API は資格情報を取れないので、設定しても「オプション価格を読めませんでした。開き直すと、もう一度読みます」になります。

## 利用規約

相場データの使い方は、提供元の利用規約に従います。loss-note のライセンスは、データの利用を許すものではありません。

- Hyperliquid の利用規約は、米国・カナダのオンタリオ州などの居住者の利用を認めていません。相場データをほかのアプリで使ってよいという明示の許可も書かれていません
- Dukascopy の公式の案内には、利用を許す明確なライセンス文がありません
- 自分のデータを使うときも、その提供元が保存と表示を認めているかを確かめてください

## 新しい取り出し元を足す

口は 2 つで、作りは同じです。計算・画面・保存のコードは変えません。

| | 足 | オプションの気配 |
|---|---|---|
| 口 | `ChartSource`（`api/src/loss_note_api/chart_source.py`） | `QuoteSource`（`api/src/loss_note_api/option_prices.py`） |
| 登録 | 同じファイルの `SOURCES` | 同じファイルの `SOURCES` |
| 例 | `HyperliquidSource`・`chart_dukascopy.py` | `option_bigquery.py` |
| 受け取るもの | 記号・時間足・開始・終わり・締め切り | 限月ごとの問い合わせ `MonthQuery`（最終取引日の範囲・行使価格・種類・期間）・締め切り・読めた限月を渡す先 `keep` |
| 返すもの | `{time, open, high, low, close, volume}` の並び（時刻の昇順。epoch ミリ秒） | 限月ごとに `Rows`（足ごとの 1 時間に 1 つの仲値と、気配を見ていた時間）を `keep` へ |
| 失敗 | `SourceUnavailable`（広すぎる = `SourceTooWide`・1 日の上限 = `SourceOverBudget`） | `PricesUnavailable`（1 日の上限 = `PricesOverBudget`） |

手順:

1. 口を実装します。接続先はコードに固定し、環境変数には鍵の置き場や名前だけを置きます（URL や Python のモジュール名を設定で受け取る形にはしません）
2. `SOURCES` に名前と作り方を足します。設定が足りなければ `None` を返すと「使わない」になります
3. `api/tests/test_price_sources.py` の `CHARTS` か `QUOTES` に、架空の値を返す合成の相手を 1 つ足します。どの実装にも同じ「口の約束」の検査が流れます。相手を足し忘れると失敗します
4. 足の取り出し元なら、値の出どころの説明（日経225 を扱うなら、その記号も）を画面（`ui/src/lib/bars-chart.ts` の `SOURCE_BODY`・`INDEX_NAME`）と API（`underlying_prices.INDEX_SYMBOLS`）に足し、`UPDATE_FIXTURES=1 uv run --locked pytest tests/test_price_sources.py`（`api/` で）で共有の fixture を作り直します。抜けていると検査が失敗します
5. 新しい環境変数と、2 つ目の気配の取り出し元なら `LOSS_NOTE_OPTION_PRICES_SOURCE` を、本番の `infra/prod/run.tf`・`variables.tf` と `.github/workflows/deploy.yml` に足します
6. このページの表に足します

実装が守ること（「口の約束」の検査が見るのは締め切り・失敗の形・返す形です。残りは実装ごとのテストで確かめます）:

- 締め切り `deadline`（`time.monotonic` の秒）を過ぎたら送らない。遅い相手は締め切りで見切り、同時に走らせる数を抑える（`chart_source.within`）
- 応答の大きさに上限を置き、形を 1 つずつ確かめる。1 つでも違えば全部使わない
- 転送（3xx）を追わない・環境のプロキシを使わない・自動で再試行しない
- 費用が付くなら、送る前に 1 日の上限を計上する
- 失敗の理由は短い語だけにする。応答の本文・URL・表の名前・鍵を例外やログに入れない
- 送るのは、頼まれた記号・期間・限月などだけにする

決めた理由は [`adr-0042-price-source-ports.md`](adr-0042-price-source-ports.md)、足の試す順は [`adr-0036-chart-sources.md`](adr-0036-chart-sources.md) にあります。
