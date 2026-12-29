# オプションの気配の表（Issue #445・ADR-0041）の Cloud Run の配線の静的テスト。モックのプロバイダなので資格情報なしで回る。値はすべて架空

mock_provider "google" {}

variables {
  project_id           = "example-project"
  firebase_auth_domain = "auth.example.test"
  image                = "asia-northeast1-docker.pkg.dev/example-project/loss-note/loss-note@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}

# 既定: 環境変数を載せない（機能ごと無い）
run "defaults" {
  assert {
    condition     = length([for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.name if startswith(e.name, "LOSS_NOTE_OPTION_PRICES")]) == 0
    error_message = "既定では表の環境変数を載せない"
  }
}

run "enabled" {
  variables {
    option_prices_table    = "example-quotes.example_set.example_table"
    option_prices_location = "asia-northeast1"
  }
  assert {
    condition     = one([for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.value if e.name == "LOSS_NOTE_OPTION_PRICES_TABLE"]) == "example-quotes.example_set.example_table"
    error_message = "表の場所を載せる"
  }
  assert {
    condition     = one([for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.value if e.name == "LOSS_NOTE_OPTION_PRICES_LOCATION"]) == "asia-northeast1"
    error_message = "表の置かれた場所（リージョン）を載せる"
  }
}

# 場所だけ設定しても載せない
run "location_only" {
  variables {
    option_prices_location = "asia-northeast1"
  }
  assert {
    condition     = length([for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.name if startswith(e.name, "LOSS_NOTE_OPTION_PRICES")]) == 0
    error_message = "表が無ければ載せない"
  }
}

run "table_requires_location" {
  command = plan
  variables {
    option_prices_table = "example-quotes.example_set.example_table"
  }
  expect_failures = [var.option_prices_location]
}

run "table_shape" {
  command = plan
  variables {
    option_prices_table    = "example_set.example_table"
    option_prices_location = "asia-northeast1"
  }
  expect_failures = [var.option_prices_table]
}

run "location_shape" {
  command = plan
  variables {
    option_prices_location = "tokyo; x"
  }
  expect_failures = [var.option_prices_location]
}
