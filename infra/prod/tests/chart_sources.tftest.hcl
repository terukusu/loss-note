# 公開の相場データの取り出し元（Issue #431・ADR-0036）の Cloud Run の配線の静的テスト。モックのプロバイダなので資格情報なしで回る。
# 値はすべて架空（prod.tftest.hcl と同じ）。

mock_provider "google" {}

variables {
  project_id           = "example-project"
  firebase_auth_domain = "auth.example.test"
  image                = "asia-northeast1-docker.pkg.dev/example-project/loss-note/loss-note@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}

# 既定: 環境変数を載せない（外の相場データへつながない）
run "defaults" {
  assert {
    condition     = !contains([for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.name], "LOSS_NOTE_CHART_SOURCES")
    error_message = "既定では LOSS_NOTE_CHART_SOURCES を載せない"
  }
}

run "hyperliquid" {
  variables {
    chart_sources = "hyperliquid"
  }
  assert {
    condition     = one([for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.value if e.name == "LOSS_NOTE_CHART_SOURCES"]) == "hyperliquid"
    error_message = "指定した取り出し元をそのまま載せる"
  }
}

# 知らない名前は plan で止める
run "unknown_rejected" {
  command = plan
  variables {
    chart_sources = "example"
  }
  expect_failures = [var.chart_sources]
}
