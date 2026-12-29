# オプションの気配の表を読む機能（Issue #445・ADR-0041）の静的テスト。モックのプロバイダなので資格情報なしで回る。値はすべて架空

mock_provider "google" {}
mock_provider "google-beta" {}

override_resource {
  target = google_storage_bucket.tfstate["bootstrap"]
}

override_resource {
  target = google_service_account.tf_plan
  values = {
    name   = "projects/example-project/serviceAccounts/sa-tf-plan@example-project.iam.gserviceaccount.com"
    email  = "sa-tf-plan@example-project.iam.gserviceaccount.com"
    member = "serviceAccount:sa-tf-plan@example-project.iam.gserviceaccount.com"
  }
}

override_resource {
  target = google_service_account.tf_apply
  values = {
    name   = "projects/example-project/serviceAccounts/sa-tf-apply@example-project.iam.gserviceaccount.com"
    email  = "sa-tf-apply@example-project.iam.gserviceaccount.com"
    member = "serviceAccount:sa-tf-apply@example-project.iam.gserviceaccount.com"
  }
}

override_resource {
  target = google_service_account.runtime
  values = {
    name   = "projects/example-project/serviceAccounts/sa-loss-note@example-project.iam.gserviceaccount.com"
    email  = "sa-loss-note@example-project.iam.gserviceaccount.com"
    member = "serviceAccount:sa-loss-note@example-project.iam.gserviceaccount.com"
  }
}

override_resource {
  target = google_iam_workload_identity_pool.github
  values = {
    name = "projects/000/locations/global/workloadIdentityPools/github"
  }
}

override_data {
  target = data.google_project.this
  values = {
    number = "123456789"
  }
}

variables {
  project_id           = "example-project"
  billing_account      = "000000-000000-000000"
  github_repository    = "example-owner/example-repo"
  github_repository_id = "123"
  github_owner_id      = "456"
}

run "defaults_off" {
  assert {
    condition     = length(google_project_service.bigquery) == 0 && length(google_project_iam_member.runtime_bigquery_jobs) == 0
    error_message = "既定では API も権限も足さない"
  }
}

run "enabled" {
  variables {
    option_prices = true
  }
  assert {
    condition     = one(google_project_service.bigquery).service == "bigquery.googleapis.com" && one(google_project_service.bigquery).disable_on_destroy == false
    error_message = "BigQuery の API だけを足し、Terraform から外しても止めない"
  }
  assert {
    condition     = one(google_project_iam_member.runtime_bigquery_jobs).role == "roles/bigquery.jobUser" && one(google_project_iam_member.runtime_bigquery_jobs).member == "serviceAccount:sa-loss-note@example-project.iam.gserviceaccount.com" && one(google_project_iam_member.runtime_bigquery_jobs).project == "example-project"
    error_message = "実行用 SA に、このプロジェクトのジョブの権限だけを付ける（データを読む権限は付けない）"
  }
}
