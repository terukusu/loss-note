# 日経 225 の IV の表（Issue #484・ADR-0043）の Cloud Run の配線の静的テスト。モックのプロバイダなので資格情報なしで回る。値はすべて架空

mock_provider "google" {}

variables {
  project_id           = "example-project"
  firebase_auth_domain = "auth.example.test"
  image                = "asia-northeast1-docker.pkg.dev/example-project/loss-note/loss-note@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}

# 既定: 環境変数を載せない（機能ごと無い）
run "defaults" {
  assert {
    condition     = length([for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.name if startswith(e.name, "LOSS_NOTE_IV")]) == 0
    error_message = "既定では表の環境変数を載せない"
  }
}

run "enabled" {
  variables {
    iv_table    = "example-quotes.example_set.example_table"
    iv_location = "asia-northeast1"
  }
  assert {
    condition     = one([for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.value if e.name == "LOSS_NOTE_IV_TABLE"]) == "example-quotes.example_set.example_table"
    error_message = "表の場所を載せる"
  }
  assert {
    condition     = one([for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.value if e.name == "LOSS_NOTE_IV_LOCATION"]) == "asia-northeast1"
    error_message = "表の置かれた場所（リージョン）を載せる"
  }
}

# 場所だけ設定しても載せない
run "location_only" {
  variables {
    iv_location = "asia-northeast1"
  }
  assert {
    condition     = length([for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.name if startswith(e.name, "LOSS_NOTE_IV")]) == 0
    error_message = "表が無ければ載せない"
  }
}

run "table_requires_location" {
  command = plan
  variables {
    iv_table = "example-quotes.example_set.example_table"
  }
  expect_failures = [var.iv_location]
}

run "table_shape" {
  command = plan
  variables {
    iv_table    = "example_set.example_table"
    iv_location = "asia-northeast1"
  }
  expect_failures = [var.iv_table]
}

run "location_shape" {
  command = plan
  variables {
    iv_location = "tokyo; x"
  }
  expect_failures = [var.iv_location]
}

run "columns" {
  variables {
    iv_table    = "example-quotes.example_set.example_table"
    iv_location = "asia-northeast1"
    iv_columns  = "at,iv_pct"
  }
  assert {
    condition     = one([for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.value if e.name == "LOSS_NOTE_IV_COLUMNS"]) == "at,iv_pct"
    error_message = "列の名前を載せる"
  }
}

run "no_columns" {
  variables {
    iv_table    = "example-quotes.example_set.example_table"
    iv_location = "asia-northeast1"
  }
  assert {
    condition     = length([for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.name if e.name == "LOSS_NOTE_IV_COLUMNS"]) == 0
    error_message = "列の名前が空なら載せない"
  }
}

run "columns_shape" {
  command = plan
  variables {
    iv_columns = "at"
  }
  expect_failures = [var.iv_columns]
}
