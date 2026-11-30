# ADR-0030: 写真の「共有」は API が同じ応答に折り返して受け取り、サービスワーカーは置かない

- 状態: 採用
- 日付: 2026-11-30
- 関連: Issue #78、ADR-0018（ホーム画面に追加・SW を置かない）、ADR-0005（明細の画像を保存しない）、ADR-0006（チャート画像）、ADR-0009（本番の配信）、設計書 C89・7.5・10 章・10.1

## 背景

記録の中心は決済明細のスクショで、今は「アプリを開く → ［＋ 記録］ → ［スクショを選ぶ］ → 写真の一覧から探す」の手順を踏む。撮った直後のスクショの「共有」から損失ノートを選べれば、写真の一覧から探す手が無くなり、記録が「撮る → 共有 → 損失ノート」の 3 手になる（設計書 1.1 の 0 = 事後に 1 回・30 秒）。

Web Share Target（manifest の `share_target`）で画像を受けるには `method: POST`・`enctype: multipart/form-data` にする。MDN は、この POST を「サーバーの処理か、サービスワーカー（SW）の fetch の扱いのどちらでも受けられる」としている。対応しているのは Chromium（Android の Chrome 76〜・PC の Chrome 89〜）で、Safari（iOS を含む）と Firefox は対応していない（MDN の browser-compat-data `manifests/webapp/share_target`。2026-11-30 に確かめた）。共有の行き先に出るのはインストールしたアプリだけ。

ADR-0018 は SW を置かないと決め、#78 で SW が要るときの最小の形の条件を書いていた。SW の受け口は画像を Cache か IndexedDB に一時に置いて画面へ渡す形になり、端末に画像が残りうる・SW の版の管理が要る。

## 決定

1. **manifest に `share_target`** を置く: `action: "/share"`・`method: "POST"`・`enctype: "multipart/form-data"`・`params.files` = 名前 `images`・`accept` は画像（文字・URL は受けない）
2. **API が `POST /share` を受けて、同じ応答に折り返す**（`api/src/loss_note_api/share_target.py`・`web.py`。画面の置き場 `STATIC_DIR` があるときだけ）: multipart を記憶の中だけで読み（`MemoryOnlyRequest`）、記録する画面の `index.html` の `</body>` の前に `<script type="application/json" id="shared-images">{"images":[{"type","data"(base64)}],"dropped","error"}</script>` を差し込んで 200・`Cache-Control: no-store` で返す。Firestore・ディスク・ログに画像を書かない（ログは枚数だけ）。形式は先頭のバイトで決め（PNG・JPEG・WebP・GIF、ほかは `application/octet-stream`）、送ってきた Content-Type を信じない。JSON の `<` `>` `&` はエスケープして文書の中で要素を閉じない。実行されない script なので CSP は変えない。`GET /share` は画面の URL と同じ `index.html`
3. **上限**: 1 回に 8 枚（明細 1 + チャート 7 = 1 段目でまとめて選んで入る最大。超えた分は `dropped` に数える）、本文の全体 16 MiB（超えたら本文を読まずに画像なしで `error: "tooLarge"`。base64 で 4/3 倍の応答が Cloud Run の 32 MiB に収まり、1 GiB のインスタンスで並んでも足りる）
4. **ほかのサイトからの送信を受け取らない**: `Sec-Fetch-Site` が `cross-site`・`same-site` なら本文を読まずに 303 で `/record` へ。共有はブラウザが始めるので `none`、ヘッダの無い古いブラウザは受ける。受け口はログインの前なので誰のものかを見ないが、保存も AI の呼び出しもしない（送った人に返すだけ）
5. **画面は描く前に受け取る**（`ui/src/lib/share-inbox.ts` の `receiveShare`。`main.tsx` がナビゲーターを作る前に呼ぶ）: 差し込みを純関数 `share-target.ts` で検査して Blob に戻し、記憶の中の受け箱に置いて要素を消す。URL `/share` は `replaceState` で `/record` に置き換える。記録する画面の hook の層が読み込みの後に 1 回だけ取り出し、1 段目でまとめて選んだのと同じ `pickMany` に渡す（1 枚 = 明細の読み取り・2 枚以上 = 進み具合のシート。C67・C87）。画像が 1 枚も無ければ 1 段目に 1 行。ログインしていなければ記録する画面が描かれないので、ログインの後に入る。ログアウトで捨てる。端末の保存先には書かない
6. **ADR-0018 の決定 4（SW を置かない）を保つ**。CSP に `worker-src` を足さない

## 選択肢

- **最小の SW で受ける**（ADR-0018 の条件の形）: 画像が端末とサーバーを往復しない利点がある。一方で SW の登録・更新（`skipWaiting` と置き換わりの知らせ）・CSP の `worker-src`・画面へ渡す一時の置き場（Cache / IndexedDB。端末に画像が残りうる）が要り、ADR-0018 が避けた「古い SW が残る」心配が戻る。往復は決済の直後の 1 回・数 MB で、30 秒の予算に効くほどではないので採らない
- **サーバーが一時に置いて ID で渡す**: 共有の POST はログインの前（ID トークンが無い）なので誰の画像か分からず、置いた画像を守る仕組み（鍵・期限・消し方）が要る。画像を保存しない約束（ADR-0005・ADR-0006）とも合わない
- **Launch Handler・File Handling**: Android では共有の画像を受けられない（File Handling は PC だけ・共有の行き先にならない）

## 結果

- Android の Chrome でホーム画面に入れたアプリは、写真・スクショの共有の行き先に「損失ノート」が出る（実機での確かめは本番で #78 の AC-8）。入れ直さないと manifest の変更が反映されないことがある
- iPhone は対応していないので今どおり ［スクショを選ぶ］（使い方の文書に書く）
- 共有は新しいページの読み込みになる。開いていた窓に書きかけがあれば、今の「離れる前の確認」（書きかけがある間の beforeunload）に任せる
- 画像は端末 → API → 端末を 1 往復する（数 MB）。API は記憶の中だけで扱い、応答を返したら捨てる
- 開発サーバー（Vite）には受け口が無い。画面の検査は受け口の URL の文書を差し込みつきの index.html に置き換えて画面の側を見る（`ui:check` の SH1）。API の側は `api/tests/test_share_target.py`
