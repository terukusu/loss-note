# ADR-0018: ホーム画面に追加して開ける形は manifest とアイコンだけにし、サービスワーカーは置かない

- 状態: 採用
- 日付: 2026-11-19
- 関連: Issue #77、Issue #78（写真の「共有」から明細を渡す）、Issue #52（アイコン）、ADR-0003（Google ログインのポップアップ）、ADR-0009（本番の配信）、設計書 10 章「配信」「配信のヘッダ」・10.1

## 背景

記録は決済の直後にスマホで、事後に 1 回・30 秒以内で済ませたい（CLAUDE.md「目的」・設計書 1.1 の 0）。ブラウザを開いて URL を探す数秒と迷いが「後で書こう」につながるので、ホーム画面のアイコン 1 回で、URL のバーの無い窓でホームが開くようにしたい。後の #78（Web Share Target）も、ホーム画面に入れたアプリ（manifest）が前提になる。

サービスワーカー（SW）を入れると、オフラインで画面を開ける・インストールの条件を満たす、などの利点がある。一方で、記録・一覧・判定はどれも API（ログインと Firestore）が要り、オフラインで画面が開けても何もできない。SW が画面のファイルを持ち続けると、本番の直し（判定の直しなど）が次に開いたときに届かず、古い画面で記録する事故が起きうる。その事故は気づきにくく、計画と実行を比べる記録そのものを誤らせる。

## 決定

1. **Web App Manifest（`ui/public/manifest.webmanifest`）を置く**。name・short_name は「損失ノート」、`id`・`start_url`・`scope` は `/`、`display` は `standalone`、`lang` は `ja`、`theme_color`・`background_color` は画面の既定のテーマ（ダーク）の `--bg`（tokens.css。画面のテーマは OS の設定を見ないので、ライトに合わせて変えない）
2. **アイコンは favicon.svg から作る**（`scripts/make-icons.mjs`）。通常の形 `icon-192.png`・`icon-512.png`（purpose `any`。角丸・角は透過）と、マスクできる形 `icon-maskable-192.png`・`icon-maskable-512.png`（purpose `maskable`。角丸を外した不透明な四角。印の線は中心から幅の 40% の円 = 安全域の中。`tests/ui/pwa.test.ts` が画素で見る）。iPhone は今の `apple-touch-icon.png` を使う
3. **index.html の head** に `link rel="manifest"`・`meta name="theme-color"`（ダークの `--bg` 1 つ）・`meta name="apple-mobile-web-app-title"`（損失ノート）を置く。`apple-mobile-web-app-capable`・`apple-mobile-web-app-status-bar-style` は置かない（iOS は manifest の display を読む。option-simulator と同じ）。manifest の link に `crossorigin` は付けない（cookie で守る入口が無い）。iOS の版によっては状態バーが明るく出て暗い画面に馴染まないことがありうる。#77 の AC-7 で見て、馴染まなければ別の Issue で `apple-mobile-web-app-status-bar-style`（`black-translucent` など）を検討する
4. **サービスワーカーは置かない**。画面は登録せず、CSP に `worker-src` を足さない（`default-src 'none'` のまま SW・ワーカーが止まる）。Chrome はインストールに SW を求めない。更新は今の配信のまま届く: index.html は `no-cache`、`/assets/` は名前のハッシュで `immutable` なので、ホーム画面から開き直すとその時点の本番の版が出る
5. **配信**（ADR-0009 の追記）: `/manifest.webmanifest`（`application/manifest+json`）と 4 つのアイコンを、直下の決まった名前（`web.py` の `ROOT_FILES`）で置き場のファイルだけ返す（1 日のキャッシュ・無ければ 404 の JSON・index.html に戻さない）。CSP に `manifest-src 'self'` を足す（`default-src 'none'` では manifest を読めない）

## #78 で SW が要るときの条件

写真の「共有」から画像を受け取る Web Share Target は、画像を POST で受ける。ログインは画面の JS の ID トークンなので、その POST を API が直接受けても誰のものか分からない。受け口に SW が要るなら、次を守る最小の形にする（この ADR を改める）:

- SW は共有の POST（manifest の `share_target.action` の 1 つのパス）だけを受け、画像を記憶か端末の一時の置き場に渡して画面へ移す。それ以外の要求には `fetch` の扱いを持たない（キャッシュしない・`/api` を通す・画面のファイルを持たない）
- CSP に `worker-src 'self'` を足す。SW のファイルは直下の決まった名前で `no-cache` にする
- 古い SW を残さない更新（`skipWaiting` と、置き換わったら知らせる）を入れ、テストで固定する

## 選択肢

- **SW で画面のファイルをキャッシュする（オフラインで開ける）**: 起動は速くなりうるが、API が無いと記録できず、古い画面が残る事故の対策（更新の知らせ・版の照合）を足す必要がある。得るものより守るものが多い
- **vite のプラグイン（vite-plugin-pwa など）**: manifest と SW を自動で作れるが、依存が増え、SW を既定で入れる形になる。manifest 1 つとアイコンの生成は今の道具で足りる
- **`display: minimal-ui` / `browser`**: iOS ではブラウザで開く形に戻り、URL のバーが残る。ホーム画面から 1 回で記録の窓を開く目的に合わない

## 結果

- ホーム画面に追加すると、名前「損失ノート」とアイコンで、URL のバーの無い窓でホームが開く（本番で確かめるのは #77 の AC-7・AC-8）
- 本番の更新は、アプリを開き直せば届く（SW の版の管理が要らない）
- iPhone のホーム画面から開いた窓は Safari と保存先が分かれるので、その窓で 1 回ログインする。Google ログインのポップアップがその窓で動かなければ、別の Issue でその窓のログインの方式を替えるか、display を戻す（manifest の 1 行）
- それまでの逃げ道: ホーム画面の窓でログインできない・ポップアップが戻ってこないときは、窓を一度閉じ、Safari（Android は Chrome）のタブで開けば今までどおり使える。ポップアップがブロックされたときの文言にも、ホーム画面から開いたときはブラウザで開いてログインする案内を入れた（`ui/src/auth/errors.ts`）
- 画面のテーマをライトにしても theme-color はダークのまま（端末の状態バーの色）

## 追記（2026-11-20。#127・ADR-0021）

- 決定 3 の「`apple-mobile-web-app-status-bar-style` は置かない」は、`docs/ui-guidelines.md` 9.6 で置き換えた。index.html に `black-translucent` を置き、上の安全域まで画面の面を敷く（viewport の `viewport-fit=cover` と組み）。上の安全域の面は殻（`.statusbar-bg`）が描き、ダークは画面の背景をそのまま続け、ライトは状態のバーの白い文字が読めるよう暗い面にする。`apple-mobile-web-app-capable` などの全画面の meta は今までどおり置かない（manifest の display を使う）

## 追記（2026-11-24。#121 アプリとしてインストール）

- **決定 4（SW を置かない）を保つ**。今の Chrome のインストールの条件を一次資料で確かめた: web.dev「What does it take to be installable?」が挙げる `beforeinstallprompt` を出す条件は、まだ入れていない・1 回の操作と 30 秒の閲覧・HTTPS・manifest（`name` か `short_name`、192px と 512px のアイコン、`start_url`、`display` が `standalone` など）・`prefer_related_applications` が無いことだけで、SW は無い。メニューからのインストールは Chrome 108（モバイル）・112（PC）で fetch の扱いを持つ SW の条件が外れた（Chrome の blog「Revisiting Chrome's installability criteria」）。今の manifest はこの条件を満たすので、SW も CSP の `worker-src` も足さない（古い画面で記録する事故の心配も増えない）
- **設定のタブの根に区切り「アプリ」**（表示とアカウントの間）を置き、端末に合わせて 1 つを出す: ブラウザがインストールの案内の権利を渡したら ［インストール］（押すとブラウザの確認。権利は 1 回で使い切る）/ iPhone・iPad は「共有ボタンから「ホーム画面に追加」」の 1 行（iOS の Safari 以外のブラウザも共有から入れられる） / ホーム画面のアプリとして開いている（`display-mode: standalone`・iOS の `navigator.standalone`）なら「インストール済み」/ それ以外はブラウザのメニューから入れる 1 行。入れたら「インストールしました」
- **`beforeinstallprompt` は起動のとき（`main.tsx`）に受け、既定の動きを止めて持つ**。Android の Chrome が下に出す小さな帯は、記録の画面の下の帯（［記録する］）と重なるので出さない。入れ方は設定の ［インストール］ とブラウザのメニューに残る。権利の受け取りと確認は `ui/src/lib/install-prompt.ts`、状態の決め方と文言は純関数 `ui/src/lib/install.ts`、区切りの部品は `ui/src/components/InstallApp.tsx`
- 実機で ［インストール］ が出るか（操作と閲覧の条件）は、本番でオーナーが確かめる（#121 の AC-6・AC-7）。出ないときもメニューからの 1 行で入れられる

## 追記（2026-11-30。#78 写真の「共有」・ADR-0030）

- **決定 4（SW を置かない）を保ったまま #78 を作った**。上の「#78 で SW が要るときの条件」は使わなかった: 共有の POST は API が受け、記録する画面の index.html に画像を差し込んで同じ応答で返す（折り返し。保存しない・`no-store`）。ログインの前でも誰のものかを見る必要が無い（送った人に返すだけ）。CSP に `worker-src` を足していない。理由と選択肢は ADR-0030
- 決定 5 の配信に `POST /share`（と画面の URL と同じ `GET /share`）を足した。manifest に `share_target` を足した（`tests/ui/pwa.test.ts` の「共有の受け口の語が無い」の検査は、受け口の形の検査に置き換えた）

