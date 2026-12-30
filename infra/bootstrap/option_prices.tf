# オプションの気配の表を読む機能（#445・ADR-0041）と、日経 225 の IV の表（#484・ADR-0043）の土台。既定は無効（option_prices = false）。
# 問い合わせはこのプロジェクトで走らせる（費用もここ）ので、API と、ジョブを作る権限 roles/bigquery.jobUser だけを足す
# （プロジェクト単位でしか付けられないロール。データは読めない）。表を読む権限は別のプロジェクトにあるので、表の持ち主が
# 表 1 つだけに roles/bigquery.dataViewer を付ける（infra/README.md「オプションの気配」）。
resource "google_project_service" "bigquery" {
  count = var.option_prices ? 1 : 0

  project            = var.project_id
  service            = "bigquery.googleapis.com"
  disable_on_destroy = false
  deletion_policy    = "ABANDON"
}

resource "google_project_iam_member" "runtime_bigquery_jobs" {
  count = var.option_prices ? 1 : 0

  project = var.project_id
  role    = "roles/bigquery.jobUser"
  member  = google_service_account.runtime.member

  depends_on = [google_project_service.bigquery]
}
