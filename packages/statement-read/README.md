# statement-read: 決済明細の読み取りの部品

決済明細（約定明細）の画像 1 枚を AI で読み取るための部品です。API の読み取りの入口（`api/` の `POST /api/statement-reads`）と、読み取りを測る道具（[`tools/statement-eval/`](../../tools/statement-eval/README.md)）が uv の path 依存で同じものを使います（二重に持たないため。Issue #11・[ADR-0005](../../docs/adr-0005-statement-read-api.md)）。

| モジュール | 役割 |
|---|---|
| `prompt.py` | 読み取りの指示（system）と、画像に添える決まった文 |
| `result.py` | 結果を返すツール `report_statement` の名前・説明・入力の形と、結果の検査 `check_result` |
| `values.py` | 数・日時・向き（`opened_side`）・手数料の合計の純関数 |
| `image.py` | 画像の上限（PNG / JPEG・500,000 B・長辺 2,000 px）と、PNG / JPEG の寸法を読む純関数（Pillow なし） |
| `normalize.py` | 読み取りの結果 → API の応答の形（L / S・日本時間・手数料の合計・範囲の外の欄を空に） |
| `agent_reader.py` | Claude Agent SDK で 1 枚を読む送り口（締め切り・一時ディレクトリ・失敗の分類）。SDK は使う側の依存グループ `ai` |
| `app_settings.py` | アプリの読み取りのモデル・effort・締め切り |
| `chat.py` | 会話（AI チャット）の送り口 `ChatSender`（履歴・ストリーミング・画面で実行する道具・文書の道具。守りは `agent_reader` と共有。#302・#304） |
| `chat_docs.py` | 会話で AI が読む文書（`docs/user-guide/` の使い方・判定の決まり・用語集の写し）の索引と、文書を読む道具 `read_doc`（#304） |
| `chat_prompt.py` | 会話の指示（system。文書が読めれば目次つき・読むだけの道具の使い方・数字の規則・札・聞き取り）と文脈の包み（今日の日付・聞き取りの印・先に計算した結果も）。API と評価の道具 `eval-chat` が共有する（#304・#305） |
| `chat_tools.py` | 会話の画面で実行する読むだけの道具 3 本（`review_period`・`find_trades`・`trade_detail`）の定義・入力の検査・結果の許可リスト（6 KiB まで。#305）。結果は画面が作る |
| `chat_fill.py` | 会話の入力の案の道具 `suggest_fields`（案にできる欄の列挙・入力の検査 = 判定に効く本人の欄は断る・結果の検査）と、文脈に添える下書きの検査 `check_draft`・評価の採点の欄の形 `value_error`（#306）。案は画面がカードにし、本人が押したときだけ下書きに入る |

```sh
cd packages/statement-read
mise exec -- uv sync --locked
mise exec -- uv run --locked ruff check
mise exec -- uv run --locked pytest -q   # 実際の AI は呼びません
```
