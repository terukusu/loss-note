---
name: attach-bars
description: "loss-note の一括取り込みの後に、振り返り待ちの取引へ TradingView の当時の足（OHLCV）を付ける。オーナーが「足を付けて」と頼んだとき・取り込みをした会話が続けて回すときに使う。リハーサル（エミュレーター）→ 本番の順"
argument-hint: "[emulator|prod] [決済の月 YYYY-MM（リハーサルの写し）]"
allowed-tools: [Bash, Read, Write, mcp__claude_ai_TradingView__mcp-tv-get-ohlcv, mcp__claude_ai_TradingView__mcp-tv-search-symbols]
---

# Attach Bars: $ARGUMENTS

振り返り待ちの取引に、答えの画面で LC を選ぶための当時の足を付ける（設計書 4.9「付け方」・C114・ADR-0035）。道具は `api/` の管理用のサブパッケージ `loss_note_api.bars_attach`（アプリからは import しない）。

## 守ること

- 画面・Issue・PR・handoff に出すのは **件数と理由ごとの件数だけ**。価格・足の値・銘柄の名前・証券会社の名前・取引の ID・メール・uid・プロジェクト ID・トークンを書かない
- 対応表（銘柄の ID → 記号）・取った足の応答・報告・manifest は `data/local/bars/` にだけ置く（gitignore）。作業ディレクトリは `chmod 700`
- 足は **コネクタの応答を Claude Code が保存したファイルだけ** から読む。会話に出た数を写さない。応答が会話に出た（ファイルに保存されなかった）組は取り込まない（その取引は「足が取れない」）
- 本番に書くのは、リハーサルの件数と本番の dry-run の件数をオーナーに見せて承認を得た後だけ
- `--target` は毎回明示する（既定は無い）

## 前提

- 道具の実行: `BA="mise exec -- uv run --locked --directory <リポジトリ>/api python -m loss_note_api.bars_attach"`
- 本番: 運用の gcloud の設定（`CLOUDSDK_ACTIVE_CONFIG_NAME`）にオーナーのログインがあり、`GOOGLE_CLOUD_PROJECT` に本番のプロジェクト ID が入っていること（値は表示しない）。`FIRESTORE_EMULATOR_HOST` を空にする
  - 確かめ: `gcloud auth print-access-token >/dev/null 2>&1 && echo ok || echo ログインが要る`
  - 運用の env のファイルに `GOOGLE_CLOUD_PROJECT` が無いときは、同じファイルの `TF_VAR_project_id` から渡す（`GOOGLE_CLOUD_PROJECT="$TF_VAR_project_id"`。値は表示しない。#366 のリハーサルで詰まった所）
  - ログインが要れば、メインのセッションがオーナーに頼む: `gcloud auth login --no-launch-browser` を裏で起動し、表示された URL を Slack の DM（スキル `notify-owner-slack`）で送り、オーナーが貼ったコードを渡す（`--no-browser` は使わない）
- リハーサル: エミュレーターを `npm run emulators` とぶつからないポートで起動し、`FIRESTORE_EMULATOR_HOST`・`GOOGLE_CLOUD_PROJECT=demo-loss-note` を渡す。架空の利用者の uid を `--uid` で明示する

## 手順

### 1. 数える（読むだけ）

```bash
$BA plan --target <emulator|prod> [--uid <架空の uid>] --dir <作業ディレクトリ> --table <repo>/data/local/bars/symbols.json
```

- 出るもの: 対象・対象外（答えあり・足の要約あり・エントリーの時刻なし）の数、状態ごとの数、記号の決まらない銘柄の数（`unmapped.json`）、取得の頼み（`requests.json`）
- エントリーが日付だけの取引（株の約定履歴から取り込んだもの。設計書 C115・C117）は「エントリーの時刻なし」で対象外。オーナーが答えの画面でエントリーの時刻を入れると対象になる（決済は日付だけのままでよい）
- 本番は最初に書く先の利用者を検算する（許可リスト 1 件 → Authentication 1 人・確かめ済み → `users` の下 1 人で一致）。止まったら進めない（exit 3）

### 2. 記号の決まらない銘柄（あれば）

- `unmapped.json` の銘柄ごとに `mcp-tv-search-symbols` で候補を探す。候補を対応表 `data/local/bars/symbols.json`（`{"<銘柄の ID>": "EXCHANGE:TICKER"}`）に足して 1 から。足した候補は 4 の dry-run の価格の検査で弾かれたら対応表から外す（R5 を通った記号だけを残す）
- 日経 225 の先物・オプションは道具が限月の mini の記号を決める（対応表は要らない）。期近のつなぎ（`1!`）は使わない
- 株（原資産の種類が株式・JPY・原資産が銘柄コード・オプションでない）は道具が東証の `TSE:` + 銘柄コードを決める（対応表は要らない。設計書 C118）。応答が失敗して `noBars` に数えられたら、`mcp-tv-search-symbols` で記号を確かめ、対応表に足すと上書きできる（対応表が先）

### 3. 取る → 取り込む（頼みが 0 になるまで）

- `requests.json` の 1 行ごとに `mcp-tv-get-ohlcv` を 1 回: `symbol`・`interval`・`date_from`・`date_to`・`count: 8000`・`format: "columns"`（`session` は省く）。同じ (記号, 時間足) を 2 回取らない
- 応答が保存されたファイル（`~/.claude/projects/…/tool-results/mcp-claude_ai_TradingView-mcp-tv-get-ohlcv-*.txt`）のパスを渡して取り込む:

```bash
$BA ingest --target <…> [--uid …] --dir <作業ディレクトリ> <ファイル>… [--reuse <前の作業ディレクトリ>]
```

- `--reuse` はリハーサルの応答を本番で使い回す（呼び出しの上限を節約）
- 次のページの頼みを取り込んだのに同じ `date_to` の頼みが出る（ページが進まない）ときは、道具が古い側が尽きたとみなして止める（plan に件数が出る）
- もう一度 1 の `plan`。古い側が足りなければ前のページ（`date_to` が応答の `next_date_to`）、エントリーの前に 50 本無ければ 1 段長い足の頼みが出る。0 になるまで繰り返す。1 日の上限に当たったら翌日に 1 から（付いた取引は対象外になる）

### 4. 付ける

```bash
$BA attach --target <…> [--uid …] --dir <作業ディレクトリ> --table <…> --dry-run
$BA attach --target <…> [--uid …] --dir <作業ディレクトリ> --table <…>     # 本番はオーナーの承認の後
$BA readback --target <…> [--uid …] --dir <作業ディレクトリ>
$BA attach --target <…> [--uid …] --dir <作業ディレクトリ> --table <…> --dry-run   # 対象 0 を確かめる
```

- 本番の前に、日次のバックアップが 24 時間以内にあることを確かめる（`gcloud firestore backups list`。時刻は表示しない）
- 取り込みが済んでいない取引（plan の取得の頼みが残る）が 1 件でもあれば attach は止まる（exit 2）。頼みを 0 にしてから
- 付けた + 理由ごと = 対象 を道具が検算する（合わなければ exit 4 で止まる）。readback の「合わない」は 0
- 理由: `noSymbol` 記号が決まらない・`noBars` 足が取れない・`priceMismatch` 価格が合わない・`currencyMismatch` 通貨が合わない・`noBarAtTime` 時刻を含む足が無い・`changedSinceRead` 読んだ後に答えが入った・別の回が付けた・`writeRejected` 書き込みが断られた
- 自動の `TSE:` の記号の取引は、立会の外の時刻（昼休み・大引けの後・PTS の夜間）の点を見ない（対応表で上書きした記号は今どおり）。報告の「うち照らした点が 0 の取引 N 件」（`unchecked`）は通貨のほかは照らさずに付ける件数で、オーナーに見せる件数に入れる。決済が日付だけの取引は決済の点を見ない（設計書 C118）。立会の中の PTS の約定が東証の足から 0.1% を超えると `priceMismatch`

### 5. 報告

- Issue のコメントに「付けた N / 全件 M・理由ごとの件数・取得の回数・時間足の分布」だけ
- 本番の後はオーナーに答えの画面で 1 件を開いてもらう（ローソク足とインの印）
- `git status --porcelain` に `data/local/` の外の変更が無いこと

## 止まる場面

- 書く先の利用者の検算に通らない（exit 3）・和の検算が合わない（exit 4）・保存先が使えない / Google の API の誤り（トークン切れなど。exit 5。例外は型の名前だけを出す。書いた分は manifest に残る。もう一度流せば残りだけが対象）
- バックアップが 24 時間より古い
- `--target` を決められない・本番の変数とエミュレーターの変数が混ざっている（exit 2）

## 切り戻し

```bash
$BA detach --target <…> [--uid …] --dir <作業ディレクトリ> --manifest <作業ディレクトリ>/manifest.json
```

manifest の取引だけ、要約が書いたときのままなら足の文書と要約を外す（ほかの取引・ほかの鍵は触らない）。付け直しは `attach --replace <取引の ID>…`。**付け直した取引を detach すると、前の足には戻らず足なしになる**（前の足は残していない。要れば付け直す）。

## リハーサル（AC-7 の形。本番の写しをエミュレーターで通す）

```bash
# 本番から読むだけで写す（決済の日が範囲の振り返り待ちと、銘柄・口座・設定）
$BA export-source --target prod --exit-from <YYYY-MM-01> --exit-to <翌月-01> --dir <repo>/data/local/bars/rehearsal
# エミュレーターの架空の利用者に同じ ID で入れる（emulator だけ）
$BA import-source --target emulator --uid <架空の uid> --dir <repo>/data/local/bars/rehearsal
# 以降は 1〜4 を --target emulator --uid <架空の uid> で
```
