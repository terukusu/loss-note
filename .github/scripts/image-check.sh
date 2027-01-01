#!/usr/bin/env bash
# 本番のイメージ（Dockerfile。Issue #42 の AC-4・R6）の中身と起動の検査。GCP の資格情報は使わない（Firestore・AI に触れない。
# /api は health と、トークンなしの 401 だけを見る）。ci.yml の check と deploy.yml の apply job（push の前）で共用する。
#
#   image-check.sh <ローカルのイメージ名>   例: loss-note:ci
set -euo pipefail

img="${1:?usage: $0 <image>}"
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
cid=""
cleanup() {
  if [ -n "$cid" ]; then docker rm -f "$cid" > /dev/null 2>&1 || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

fail() { echo "NG: $*" >&2; exit 1; }

# 1. gunicorn と同じ create_app() を作れること（本番の形: STATIC_DIR はイメージの値・プロジェクト ID は架空・エミュレーターの接続先なし
#    = verify。起動の準備（#60。Firestore のクライアント・公開鍵の取得）は失敗しても起動を止めないので、資格情報なしで作れる）
docker run --rm -e GOOGLE_CLOUD_PROJECT=example-project "$img" python -c '
from loss_note_api.app import create_app
from loss_note_api.runtime import decide_runtime
import os
assert decide_runtime(os.environ).mode == "verify"
assert create_app().name
assert os.environ["STATIC_DIR"] == "/app/static"' || fail "loss_note_api.app の create_app() を本番の形で作れない"
echo "ok: import（create_app・verify・STATIC_DIR=/app/static）"
# 会話で AI が読む文書（#304）: イメージの置き場（LOSS_NOTE_DOCS_DIR=/app/docs）から索引を作れ、指示に目次が入ること
docker run --rm "$img" python -c '
import os
from loss_note_api import chat
from statement_read import chat_prompt
assert os.environ["LOSS_NOTE_DOCS_DIR"] == "/app/docs"
docs = chat.docs_from_env(os.environ)
assert docs is not None and len(docs.of("glossary")) >= 20 and docs.of("guide") and docs.of("rules")
assert "# 目次" in chat_prompt.system_prompt(docs)' > /dev/null || fail "会話の文書（/app/docs）を読めない"
echo "ok: 会話の文書（/app/docs の使い方・判定の決まり・用語集）"
# gunicorn がある（CMD の入口）
docker run --rm --entrypoint gunicorn "$img" --version > /dev/null || fail "gunicorn が無い"
echo "ok: gunicorn"
# 起動の設定（CMD）のワーカーのタイムアウトが 30 秒（画面の待ち）より長い（#44 の AC-11。読み取りの締め切り 20 秒 + 後始末 約 5 秒）
cmd=$(docker inspect --format '{{json .Config.Cmd}}' "$img")
worker_timeout=$(printf '%s\n' "$cmd" | grep -oE -- '--timeout[ =][0-9]+' | grep -oE '[0-9]+$' || true)
[ -n "$worker_timeout" ] || fail "CMD に gunicorn の --timeout が無い"
[ "$worker_timeout" -gt 30 ] || fail "gunicorn の --timeout が 30 秒以下: ${worker_timeout}"
echo "ok: gunicorn の --timeout ${worker_timeout} 秒（30 秒より長い）"

# 2. 明細の読み取りの送り口（claude-agent-sdk。依存グループ ai。#44）: import でき、同梱の CLI が非 root・ネットワークなしで
#    --version に答え、その版が SDK の同梱の版と同じこと（Anthropic には触れない）
want=$(docker run --rm "$img" python -c 'from claude_agent_sdk._cli_version import __cli_version__; print(__cli_version__)') \
  || fail "claude_agent_sdk を import できない"
got=$(docker run --rm --network none -e CLAUDE_CONFIG_DIR=/tmp/claude-version-check --entrypoint sh "$img" -c \
  'exec "$(python -c "import claude_agent_sdk, os; print(os.path.join(os.path.dirname(claude_agent_sdk.__file__), \"_bundled\", \"claude\"))")" --version')
case "$got" in
  "$want"*) ;;
  *) fail "同梱の CLI の --version が ${want} でない: ${got}" ;;
esac
echo "ok: claude_agent_sdk・同梱の CLI ${want}（非 root・ネットワークなし）"

# 3. 非 root で動くこと
uid=$(docker run --rm --entrypoint id "$img" -u)
[ "$uid" != 0 ] || fail "root（uid 0）で動く"
echo "ok: uid ${uid}"

# 4. 入れてはいけないものが無いこと。.git・node_modules・.claude・Terraform の変数 / state / plan・.env・エミュレーターの書き出しは
#    イメージ全体、テスト・fixture・手元のデータ（data）・infra はアプリの置き場（/app・loss_note_api・statement_read）で探す
found=$(docker run --rm --entrypoint sh "$img" -c '
  find / -xdev \( -name .git -o -name node_modules -o -name .claude -o -name "*.tfvars" -o -name "*.tfstate" \
    -o -name "*.tfstate.*" -o -name "*.tfplan" -o -name .env -o -name ".env.*" -o -name "firebase-export-*" \
    -o -name "*-debug.log" \) -print 2>/dev/null
  pkgs=$(python -c "import os, loss_note_api, statement_read; print(os.path.dirname(loss_note_api.__file__)); print(os.path.dirname(statement_read.__file__))")
  find /app $pkgs \( -name tests -o -name fixtures -o -name data -o -name infra -o -name local -o -name "*.test.*" \
    -o -name "conftest.py" \) -print 2>/dev/null
  true')
[ -z "$found" ] || fail "イメージに入れてはいけないものがある: $(printf '%s\n' "$found" | wc -l) 件"$'\n'"$found"
# /app は会話の文書（docs。#304）と同梱の dist（static）だけ。docs は使い方・判定の決まり・用語集の 3 つだけ。static は
# index.html と assets/ と直下のアイコン 3 つ（ui/public/。#52）と manifest・そのアイコン 4 つ（#77）だけ
top=$(docker run --rm --entrypoint ls "$img" -A /app | tr '\n' ' ')
[ "$top" = "docs static " ] || fail "/app に docs・static 以外がある: ${top}"
docs_ls=$(docker run --rm --entrypoint ls "$img" -A /app/docs | tr '\n' ' ')
[ "$docs_ls" = "glossary.json guide.md rules.md " ] || fail "/app/docs に文書の 3 つ以外がある（または欠けている）: ${docs_ls}"
static_ls=$(docker run --rm --entrypoint ls "$img" -A /app/static | tr '\n' ' ')
want_ls="apple-touch-icon.png assets favicon.ico favicon.svg icon-192.png icon-512.png icon-maskable-192.png"
want_ls+=" icon-maskable-512.png index.html manifest.webmanifest "
[ "$static_ls" = "$want_ls" ] ||
  fail "/app/static に index.html・assets・アイコン・manifest 以外がある（または欠けている）: ${static_ls}"
echo "ok: 除外物 0 件・/app/static は index.html と assets/ とアイコン・manifest だけ"

# 5. 同梱の index.html と assets/ が ci.yml と同じ CSP の検査（と鍵の形の検査）を通ること。開発の時だけの値・部品の見本が無いこと（KEEP-4）
cid=$(docker create "$img")
docker cp "$cid:/app/static" "$work/static" > /dev/null
docker rm "$cid" > /dev/null
cid=""
"$here/csp-check.sh" "$work/static/index.html"
if grep -rlsF -e '127.0.0.1:9099' -e 'demo-loss-note' -e 'demo-api-key' -e '部品の見本' -- "$work/static"; then
  fail "同梱の画面に開発の時だけの値・部品の見本がある"
fi
echo "ok: 開発の時だけの値・部品の見本なし"

# 6. 起動して振り分け（例 S）とヘッダ（例 H）を状態コードで見る（GCP の資格情報なし。起動の準備の Firestore は資格情報が
#    無くて失敗し、記録には触れない）
cid=$(docker run -d -p 127.0.0.1::8080 -e GOOGLE_CLOUD_PROJECT=example-project "$img")
port=$(docker port "$cid" 8080/tcp | head -n 1 | sed 's/.*://')
base="http://127.0.0.1:${port}"
for _ in $(seq 1 30); do
  if curl -fsS -o /dev/null "$base/api/health" 2> /dev/null; then break; fi
  sleep 1
done

check() {  # パス 期待の状態 名前 [curl の引数…]（ヘッダは $work/<名前>.h、本文は $work/<名前>.body）
  local code
  code=$(curl -sS -o "$work/$3.body" -D "$work/$3.h" -w '%{http_code}' "${@:4}" "$base$1") || fail "$1 に接続できない"
  [ "$code" = "$2" ] || { docker logs "$cid" 2>&1 | tail -n 20 >&2; fail "$1 が ${code}（期待 $2）"; }
  local csp
  csp=$(grep -i '^content-security-policy:' "$work/$3.h" | sed 's/^[^:]*:[[:space:]]*//' | tr -d '\r' | tr ';' '\n' | sed 's/^ *//; s/ *$//')
  local n
  n=$(printf '%s\n' "$csp" | grep -cxE "default-src 'none'|script-src 'self'|style-src 'self'|img-src 'self'|font-src 'self'|connect-src 'self'|manifest-src 'self'|base-uri 'none'|form-action 'none'|frame-ancestors 'none'" || true)
  [ "$n" = 10 ] || fail "$1 の CSP に R3 の 8 つと manifest-src（#77）・font-src（#237）の指示が揃っていない（${n} 個）"
  # サービスワーカーは置かない（#77・ADR-0018）: worker-src を足さない
  if printf '%s\n' "$csp" | grep -qiE '^worker-src'; then fail "$1 の CSP に worker-src がある"; fi
  grep -qixE 'x-content-type-options: nosniff' <(tr -d '\r' < "$work/$3.h") || fail "$1 に nosniff が無い"
  grep -qixE 'referrer-policy: no-referrer' <(tr -d '\r' < "$work/$3.h") || fail "$1 に no-referrer が無い"
  echo "ok: $1 ${code}（CSP・nosniff・no-referrer）"
}
header() {  # 名前 ヘッダ名 → 値
  grep -i "^$2:" "$work/$1.h" | head -n 1 | sed 's/^[^:]*:[[:space:]]*//' | tr -d '\r'
}

check /api/health 200 health
# 起動の準備（#60）が gunicorn の起動の段で走り、失敗しても起動している（ログの warmup の行が 1 行）。
# 準備は裏のスレッドで走り、最初の応答を待たせない（#256）ので、行が出るまで最大 30 秒待つ
warm_lines=0
for _ in $(seq 1 60); do
  warm_lines=$(docker logs "$cid" 2>&1 | grep -c '"event":"warmup"' || true)
  [ "$warm_lines" -ge 1 ] && break
  sleep 0.5
done
[ "$warm_lines" = 1 ] || fail "起動の準備のログ（warmup）が 1 行でない（$warm_lines 行）"
echo "ok: 起動の準備（warmup の行 1 行）"
grep -q '"status":"ok"' "$work/health.body" || fail "/api/health の本文が {\"status\":\"ok\"} でない"
check / 200 index
cmp -s "$work/index.body" "$work/static/index.html" || fail "/ が同梱の index.html と違う"
[ "$(header index cache-control)" = "no-cache" ] || fail "/ の Cache-Control が no-cache でない"
check /trades/abc123 200 trade
cmp -s "$work/trade.body" "$work/static/index.html" || fail "/trades/abc123 が同梱の index.html でない"
asset=$(grep -oE '/assets/[A-Za-z0-9._-]+\.js' "$work/static/index.html" | head -n 1)
[ -n "$asset" ] || fail "index.html に /assets/*.js が無い"
check "$asset" 200 asset
case "$(header asset cache-control)" in
  *immutable*) ;;
  *) fail "${asset} の Cache-Control に immutable が無い" ;;
esac
case "$(header asset content-type)" in
  text/javascript* | application/javascript*) ;;
  *) fail "${asset} の Content-Type が JS でない" ;;
esac
# 同梱の数字の書体（#237・ADR-0026）: CSS が指す名前にハッシュの付いた woff2 が 200・font/woff2・immutable で返る
font=$(grep -ohE '/assets/inter-num-[A-Za-z0-9_-]+\.woff2' "$work"/static/assets/*.css | head -n 1 || true)
[ -n "$font" ] || fail "assets の CSS が同梱の数字の書体（/assets/inter-num-*.woff2）を指していない"
check "$font" 200 font
case "$(header font cache-control)" in
  *immutable*) ;;
  *) fail "${font} の Cache-Control に immutable が無い" ;;
esac
[ "$(header font content-type)" = "font/woff2" ] || fail "${font} の Content-Type が font/woff2 でない"
cmp -s "$work/font.body" "$work/static${font}" || fail "${font} が同梱のファイルと違う"
echo "ok: 数字の書体 ${font}（font/woff2・immutable）"
check /assets/missing-0000.js 404 missing
# 直下のアイコン（#52）: /favicon.ico は index.html でなく同梱のアイコン
check /favicon.ico 200 favicon
cmp -s "$work/favicon.body" "$work/static/favicon.ico" || fail "/favicon.ico が同梱の favicon.ico でない"
case "$(header favicon content-type)" in
  image/vnd.microsoft.icon* | image/x-icon*) ;;
  *) fail "/favicon.ico の Content-Type がアイコンでない" ;;
esac
check /apple-touch-icon.png 200 touchicon
cmp -s "$work/touchicon.body" "$work/static/apple-touch-icon.png" || fail "/apple-touch-icon.png が同梱のものでない"
# ホーム画面に追加（#77）: manifest とそのアイコンは index.html でなく同梱のファイル
check /manifest.webmanifest 200 manifest
cmp -s "$work/manifest.body" "$work/static/manifest.webmanifest" || fail "/manifest.webmanifest が同梱のものでない"
case "$(header manifest content-type)" in
  application/manifest+json*) ;;
  *) fail "/manifest.webmanifest の Content-Type が application/manifest+json でない" ;;
esac
[ "$(header manifest cache-control)" = "public, max-age=86400" ] || fail "/manifest.webmanifest の Cache-Control が 1 日でない"
for icon in icon-192 icon-512 icon-maskable-192 icon-maskable-512; do
  check "/${icon}.png" 200 "$icon"
  cmp -s "$work/${icon}.body" "$work/static/${icon}.png" || fail "/${icon}.png が同梱のものでない"
  case "$(header "$icon" content-type)" in
    image/png*) ;;
    *) fail "/${icon}.png の Content-Type が image/png でない" ;;
  esac
done
cmp -s "$work/missing.body" "$work/static/index.html" && fail "/assets/missing-0000.js が index.html を返す"
check /api/nope 404 nope
grep -q '"error":"not_found"' "$work/nope.body" || fail "/api/nope が API の 404 の JSON でない"
check /api/trades 401 trades
# 写真の「共有」（#78・ADR-0030）: POST /share は index.html に画像を差し込んで no-store で返す（CSP は同じ）。
# 別のサイトからは本文を読まずに 303 → /record、大きすぎる本文は画像なしで tooLarge。画像は合成の 8 バイトの PNG の頭 + 印
printf '\x89PNG\r\n\x1a\nIMAGE-CHECK-SHARE' > "$work/share.png"
share_b64=$(base64 -w0 < "$work/share.png")
check /share 200 share -F "images=@$work/share.png;type=image/png" -H 'Sec-Fetch-Site: none'
[ "$(header share cache-control)" = "no-store" ] || fail "POST /share の Cache-Control が no-store でない"
grep -qF '<script type="application/json" id="shared-images">{"images":[{"type":"image/png","data":"'"$share_b64"'"}],"dropped":0,"error":null}</script></body>' "$work/share.body" \
  || fail "POST /share の応答に画像の差し込みが無い"
echo "ok: POST /share 1 枚（差し込み・no-store）"
check /share 303 sharex -F "images=@$work/share.png;type=image/png" -H 'Sec-Fetch-Site: cross-site'
case "$(header sharex location)" in
  */record) ;;
  *) fail "別のサイトからの POST /share の移り先が /record でない" ;;
esac
grep -qF 'IMAGE-CHECK-SHARE' "$work/sharex.body" && fail "別のサイトからの POST /share が画像を返す"
# ログは応答より少し遅れて出ることがあるので、最大 10 秒待つ
cross=0
for _ in $(seq 1 20); do
  cross=$(docker logs "$cid" 2>&1 | grep -c '"reason":"crossSite"' || true)
  [ "$cross" -ge 1 ] && break
  sleep 0.5
done
[ "$cross" -ge 1 ] || fail "別のサイトからの POST /share のログ（crossSite）が無い"
echo "ok: POST /share 別のサイト（303 → /record・ログ crossSite）"
head -c $((13 * 1024 * 1024)) /dev/zero > "$work/share-big.bin"
check /share 200 sharebig -F "images=@$work/share-big.bin;type=image/png" -H 'Sec-Fetch-Site: none'
grep -qF '{"images":[],"dropped":0,"error":"tooLarge"}' "$work/sharebig.body" || fail "大きすぎる POST /share が tooLarge でない"
rm -f "$work/share-big.bin"
echo "ok: POST /share 大きすぎる本文（tooLarge）"
# 1 枚が上限（6 MiB）を超え、合計は上限の内側: 途中でやめた後の本文も読み捨ててから返す（送信が切られない。#78 の B2）
{ printf '\x89PNG\r\n\x1a\n'; head -c $((11 * 1024 * 1024)) /dev/zero; } > "$work/share-one.png"
check /share 200 shareone -F "images=@$work/share-one.png;type=image/png" -H 'Sec-Fetch-Site: none'
grep -qF '{"images":[],"dropped":0,"error":"tooLarge"}' "$work/shareone.body" || fail "1 枚が大きすぎる POST /share が tooLarge でない"
rm -f "$work/share-one.png"
echo "ok: POST /share 1 枚が大きすぎる（読み捨てて tooLarge）"
echo "loss-note のイメージの検査: OK"
