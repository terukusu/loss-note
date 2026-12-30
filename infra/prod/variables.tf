# 識別子（プロジェクト ID・イメージ）に既定値は持たない（リポジトリは誰でも clone して自分のプロジェクトで使う前提。R9）。
# CI は secrets.GCP_PROJECT_ID を TF_VAR_project_id、.github/scripts/image.sh loss-note resolve の結果を TF_VAR_image で渡す
variable "project_id" {
  description = "loss-note 専用の GCP プロジェクト ID（infra/bootstrap と同じもの）"
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id))
    error_message = "project_id は GCP のプロジェクト ID の形（英小文字で始まる 6〜30 文字の英小文字・数字・-）で指定する。"
  }
}

# Cloud Run には digest でだけデプロイする（タグ参照・他のリポジトリ・他のプロジェクトのイメージを受けない）。
# イメージが未作成のときの plan は、全 0 の digest を要約のためだけに渡す（apply は必ず実物の digest で plan し直す。deploy.yml）
variable "image" {
  description = "イメージ（<region>-docker.pkg.dev/<project_id>/loss-note/loss-note@sha256:<64hex>）"
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9-]+-docker\\.pkg\\.dev/${var.project_id}/loss-note/loss-note@sha256:[0-9a-f]{64}$", var.image))
    error_message = "image は <region>-docker.pkg.dev/<project_id>/loss-note/loss-note@sha256:<64 桁の 16 進> の digest 参照で指定する。"
  }
}

# Firebase の authDomain（#43。CSP の frame-src に入れる。API も同じ形を検査し、合わなければ起動しない）。
# 既定値は持たない（R9）。CI は secrets.FIREBASE_AUTH_DOMAIN を TF_VAR_firebase_auth_domain で渡す
variable "firebase_auth_domain" {
  description = "Firebase の Web の設定の authDomain（ホスト名。例: <project_id>.firebaseapp.com）"
  type        = string

  validation {
    condition     = length(var.firebase_auth_domain) <= 253 && can(regex("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$", var.firebase_auth_domain))
    error_message = "firebase_auth_domain はホスト名（小文字の英数字・-・. のラベルを点でつなぐ。スキーム・ポート・ワイルドカードなし）で指定する。"
  }
}

variable "region" {
  description = "Cloud Run のリージョン（Artifact Registry・Firestore と同じ東京）"
  type        = string
  default     = "asia-northeast1"
}

# 最大インスタンス（R6。費用の上限。利用者はオーナー 1 人）
variable "max_instances" {
  description = "Cloud Run の最大インスタンス数"
  type        = number
  default     = 2

  validation {
    condition     = var.max_instances >= 1 && var.max_instances <= 10 && floor(var.max_instances) == var.max_instances
    error_message = "max_instances は 1〜10 の整数で指定する。"
  }
}

# 明細の読み取りのキーの参照を付けるか（#44・ADR-0010）。#55 からは statement_read_credential が空のときだけ見る後方互換の
# 切り替えで、true は statement_read_credential = "api_key" と同じ（CI は repository variable STATEMENT_READ_KEY が "true" の
# ときだけ true を渡す。deploy.yml）。版の無い参照ではインスタンスが起動しないので、既定は false
variable "statement_read_key" {
  description = "（後方互換）statement_read_credential が空のとき、true なら api_key を選ぶ"
  type        = bool
  default     = false
}

# 明細の読み取りの資格情報の方式（#55・ADR-0011）。"" = 載せない（読み取りは 503 read_unavailable・ほかの機能は動く）/
# api_key / oauth_token（Secret Manager の版を入れた後に選ぶ）/ federation（Anthropic Console でルールを作り、識別子を
# GitHub の secrets に入れた後に選ぶ）。CI は repository variable STATEMENT_READ_CREDENTIAL を渡す（値を伏せる必要の無い切り替え）
variable "statement_read_credential" {
  description = "明細の読み取りの資格情報の方式（\"\" / api_key / oauth_token / federation）"
  type        = string
  default     = ""

  validation {
    condition     = contains(["", "api_key", "oauth_token", "federation"], var.statement_read_credential)
    error_message = "statement_read_credential は \"\"・api_key・oauth_token・federation のどれか。"
  }
}

# AI の上限（#51・ADR-0014）。バイパスのリスト（Secret Manager の loss-note-ai-bypass-emails の latest）の参照を付けるか。
# 版の無い参照ではインスタンスが起動しないので、版を入れてから true にする（既定 false = 参照なし = バイパスの利用者 0 人）。
# CI は repository variable AI_LIMIT_BYPASS が "true" のときだけ true を渡す（deploy.yml）
variable "ai_limit_bypass" {
  description = "AI の上限を受けない利用者（バイパス）のリストの参照を Cloud Run に付けるか"
  type        = bool
  default     = false
}

# 上限の値（#51）。"" = 載せない（API のコードの既定: 利用者ごと 30 回・3.00 USD、全体 5.00 USD。#302）。
# 形は API と同じ（回数は 0〜999999 の整数、USD は整数部 6 桁・小数 6 桁まで）。形の誤りは plan で止める
# （API も形の誤りは読み取りを 503 にする = 閉じる側）。CI は repository variables AI_USER_DAILY_COUNT・AI_USER_DAILY_USD・
# AI_DAILY_USD を渡す（値を伏せる必要の無い数。未設定なら空）
variable "ai_user_daily_count" {
  description = "利用者ごとの 1 日の AI の回数の上限（\"\" = 既定）"
  type        = string
  default     = ""

  validation {
    condition     = can(regex("^([0-9]{1,6})?$", var.ai_user_daily_count))
    error_message = "ai_user_daily_count は 0〜999999 の整数か空。"
  }
}

variable "ai_user_daily_usd" {
  description = "利用者ごとの 1 日の AI の費用の上限（USD。\"\" = 既定）"
  type        = string
  default     = ""

  validation {
    condition     = can(regex("^([0-9]{1,6}(\\.[0-9]{1,6})?)?$", var.ai_user_daily_usd))
    error_message = "ai_user_daily_usd は USD の数（例: 1.00。整数部 6 桁・小数 6 桁まで）か空。"
  }
}

variable "ai_daily_usd" {
  description = "全利用者の合計の 1 日の AI の費用の上限（USD。\"\" = 既定）"
  type        = string
  default     = ""

  validation {
    condition     = can(regex("^([0-9]{1,6}(\\.[0-9]{1,6})?)?$", var.ai_daily_usd))
    error_message = "ai_daily_usd は USD の数（例: 2.00。整数部 6 桁・小数 6 桁まで）か空。"
  }
}

# ［チャートを作る］ でその場で足を取る公開の相場データの取り出し元（#431・ADR-0036）。試す順のコンマ区切り。空 = 使わない
# （作成待ちにするだけ）。取り出し元の利用規約が自分の居住地で使えるかは、使う人が確かめてから入れる
variable "chart_sources" {
  description = "公開の相場データの取り出し元（コンマ区切り・試す順。\"\" = 使わない / \"hyperliquid\" / \"dukascopy\" / 2 つをつなげたもの）"
  type        = string
  default     = ""

  validation {
    condition     = contains(["", "hyperliquid", "dukascopy", "hyperliquid,dukascopy", "dukascopy,hyperliquid"], var.chart_sources)
    error_message = "chart_sources は空か、hyperliquid と dukascopy をコンマでつなげたもの（空白なし）。"
  }
}

# Dukascopy の公式の S3（Requester Pays）を読む AWS のロール（#432・ADR-0037）。秘密ではないが AWS のアカウント ID を含むので、
# リポジトリに置かず GitHub の secret から受け、plan に出さない（sensitive）。作り方は infra/README.md「Dukascopy の足」
variable "dukascopy_role_arn" {
  description = "Dukascopy の S3 を読む AWS のロールの ARN（chart_sources に dukascopy があるときは必須）"
  type        = string
  default     = ""
  sensitive   = true

  validation {
    condition     = can(regex("^(arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9+=,.@_/-]{1,256})?$", var.dukascopy_role_arn))
    error_message = "dukascopy_role_arn は AWS のロールの ARN か空。"
  }
  validation {
    condition     = !(strcontains(var.chart_sources, "dukascopy") && var.dukascopy_role_arn == "")
    error_message = "chart_sources に dukascopy があるときは dukascopy_role_arn が必須。"
  }
}

# オプションの気配の表（#445・ADR-0041）。空 = 機能ごと無い。別のプロジェクトの表の名前を含むので、リポジトリに置かず GitHub の secret から
# 受け、plan に出さない（sensitive）。権限の付け方は infra/README.md「オプションの気配」
variable "option_prices_table" {
  description = "オプションの気配の BigQuery の表（<PROJECT_ID>.<DATASET>.<TABLE>。空 = 使わない）"
  type        = string
  default     = ""
  sensitive   = true

  validation {
    condition     = can(regex("^([a-z][a-z0-9-]{4,28}[a-z0-9]\\.[A-Za-z0-9_]+\\.[A-Za-z0-9_-]+)?$", var.option_prices_table))
    error_message = "option_prices_table は <PROJECT_ID>.<DATASET>.<TABLE> の形か空。"
  }
}

variable "option_prices_location" {
  description = "option_prices_table の置かれた場所（例: asia-northeast1。option_prices_table があるときは必須）"
  type        = string
  default     = ""

  validation {
    condition     = can(regex("^([A-Za-z]{2}|[a-z]+-[a-z]+[0-9]{1,2})?$", var.option_prices_location))
    error_message = "option_prices_location は asia-northeast1 のような場所の名前か空。"
  }
  validation {
    condition     = !(var.option_prices_table != "" && var.option_prices_location == "")
    error_message = "option_prices_table があるときは option_prices_location が必須。"
  }
}

# 日経 225 の IV の表（#484・ADR-0043）。空 = 使わない。表の名前の扱い（secret・sensitive）はオプションの気配と同じ
variable "iv_table" {
  description = "日経 225 の IV の BigQuery の表（<PROJECT_ID>.<DATASET>.<TABLE>。空 = 使わない）"
  type        = string
  default     = ""
  sensitive   = true

  validation {
    condition     = can(regex("^([a-z][a-z0-9-]{4,28}[a-z0-9]\\.[A-Za-z0-9_]+\\.[A-Za-z0-9_-]+)?$", var.iv_table))
    error_message = "iv_table は <PROJECT_ID>.<DATASET>.<TABLE> の形か空。"
  }
}

variable "iv_location" {
  description = "iv_table の置かれた場所（例: asia-northeast1。iv_table があるときは必須）"
  type        = string
  default     = ""

  validation {
    condition     = can(regex("^([A-Za-z]{2}|[a-z]+-[a-z]+[0-9]{1,2})?$", var.iv_location))
    error_message = "iv_location は asia-northeast1 のような場所の名前か空。"
  }
  validation {
    condition     = !(var.iv_table != "" && var.iv_location == "")
    error_message = "iv_table があるときは iv_location が必須。"
  }
}

variable "iv_columns" {
  description = "iv_table の時刻と値の列の名前（コンマ区切り。空 = time,value）"
  type        = string
  default     = ""

  validation {
    condition     = can(regex("^([A-Za-z_][A-Za-z0-9_]*,[A-Za-z_][A-Za-z0-9_]*)?$", var.iv_columns))
    error_message = "iv_columns は <時刻の列>,<値の列> の形か空。"
  }
}

# federation の識別子（#55）。ID の形は Anthropic の WIF reference（platform.claude.com/docs/en/manage-claude/wif-reference の
# 「Environment variables」: ルール fdrl_...・組織は UUID・サービスアカウント svac_...・ワークスペース wrkspc_...）に合わせる。
# 秘密ではないが利用者ごとの値なので、リポジトリに置かず GitHub の secrets から受け、plan に出さない
# （sensitive）。CI は secrets.STATEMENT_READ_FEDERATION_RULE_ID などを TF_VAR_* で渡す（未設定なら空）
variable "statement_read_federation_rule_id" {
  description = "federation のルールの ID（fdrl_ で始まる）"
  type        = string
  default     = ""
  sensitive   = true

  validation {
    condition     = can(regex("^(fdrl_[A-Za-z0-9_-]{1,128})?$", var.statement_read_federation_rule_id))
    error_message = "statement_read_federation_rule_id は fdrl_ で始まる ID か空。"
  }
  # federation を選んだら必須（空のまま deploy すると読み取りが 503 になるので plan で止める）
  validation {
    condition     = !(var.statement_read_credential == "federation" && var.statement_read_federation_rule_id == "")
    error_message = "statement_read_credential = federation のときは statement_read_federation_rule_id が必須。"
  }
}

variable "statement_read_organization_id" {
  description = "federation の Anthropic の組織の ID（UUID）"
  type        = string
  default     = ""
  sensitive   = true

  validation {
    condition     = can(regex("^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})?$", var.statement_read_organization_id))
    error_message = "statement_read_organization_id は UUID の形か空。"
  }
  validation {
    condition     = !(var.statement_read_credential == "federation" && var.statement_read_organization_id == "")
    error_message = "statement_read_credential = federation のときは statement_read_organization_id が必須。"
  }
}

variable "statement_read_service_account_id" {
  description = "federation の Anthropic のサービスアカウントの ID（svac_ で始まる。任意）"
  type        = string
  default     = ""
  sensitive   = true

  validation {
    condition     = can(regex("^(svac_[A-Za-z0-9_-]{1,128})?$", var.statement_read_service_account_id))
    error_message = "statement_read_service_account_id は svac_ で始まる ID か空。"
  }
}

variable "statement_read_workspace_id" {
  description = "federation のワークスペースの ID（wrkspc_ で始まる。ルールが複数のワークスペースに効くときだけ必須）"
  type        = string
  default     = ""
  sensitive   = true

  validation {
    condition     = can(regex("^(wrkspc_[A-Za-z0-9_-]{1,128})?$", var.statement_read_workspace_id))
    error_message = "statement_read_workspace_id は wrkspc_ で始まる ID か空。"
  }
}
