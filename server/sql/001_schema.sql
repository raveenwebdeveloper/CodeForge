-- CodeForge Zero-SaaS Multi-Tenant PostgreSQL Schema (D1–D10 per BRD-DFD-CF-002 v2.0)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- D8a: SaaS Plans & Entitlements
CREATE TABLE IF NOT EXISTS plans (
  code                TEXT PRIMARY KEY CHECK (code IN ('free', 'pro', 'team', 'enterprise')),
  name                TEXT NOT NULL,
  price_cents         INTEGER NOT NULL DEFAULT 0,
  monthly_runs        INTEGER NOT NULL,
  max_concurrency     INTEGER NOT NULL DEFAULT 1,
  max_time_ms         INTEGER NOT NULL DEFAULT 5000,
  max_memory_mb       INTEGER NOT NULL DEFAULT 128,
  max_workspaces      INTEGER NOT NULL DEFAULT 1,
  max_seats           INTEGER NOT NULL DEFAULT 1,
  max_storage_mb      INTEGER NOT NULL DEFAULT 20,
  log_retention_days  INTEGER NOT NULL DEFAULT 7
);

-- D1: Users & Sessions
CREATE TABLE IF NOT EXISTS users (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name        TEXT NOT NULL,
  email               TEXT NOT NULL UNIQUE,
  password_hash       TEXT NOT NULL,
  platform_role       TEXT NOT NULL DEFAULT 'user' CHECK (platform_role IN ('user', 'support', 'platform_admin')),
  email_verified      BOOLEAN NOT NULL DEFAULT false,
  verify_token        TEXT,
  reset_token         TEXT,
  reset_expires_at    TIMESTAMPTZ,
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_sessions (
  token_hash          TEXT PRIMARY KEY,
  user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active_tenant_id    UUID,
  expires_at          TIMESTAMPTZ NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- D2: Tenants (Workspaces) & RBAC Memberships
CREATE TABLE IF NOT EXISTS tenants (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                TEXT NOT NULL,
  slug                TEXT NOT NULL UNIQUE,
  plan_code           TEXT NOT NULL DEFAULT 'free' REFERENCES plans(code),
  subscription_status TEXT NOT NULL DEFAULT 'active' CHECK (subscription_status IN ('active', 'past_due', 'cancelled')),
  owner_user_id       UUID REFERENCES users(id) ON DELETE SET NULL,
  runs_used_month     INTEGER NOT NULL DEFAULT 0 CHECK (runs_used_month >= 0),
  billing_period      TEXT NOT NULL DEFAULT to_char(now(), 'YYYY-MM'),
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memberships (
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role                TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member', 'viewer')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS tenant_invites (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email               TEXT NOT NULL,
  role                TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'viewer')),
  invite_token        TEXT NOT NULL UNIQUE,
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked')),
  invited_by          UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- D3: Projects (Tenant-Scoped)
CREATE TABLE IF NOT EXISTS projects (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  description         TEXT NOT NULL DEFAULT '',
  template_key        TEXT NOT NULL DEFAULT 'hello_world',
  is_shared           BOOLEAN NOT NULL DEFAULT false,
  share_token         TEXT UNIQUE,
  archived            BOOLEAN NOT NULL DEFAULT false,
  created_by          UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- D4: Source Files & Immutable Version Snapshots
CREATE TABLE IF NOT EXISTS source_files (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id          UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file_path           TEXT NOT NULL,
  content             TEXT NOT NULL DEFAULT '',
  version_num         INTEGER NOT NULL DEFAULT 1,
  updated_by          UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, file_path)
);

CREATE TABLE IF NOT EXISTS file_snapshots (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id          UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  label               TEXT NOT NULL,
  files_json          JSONB NOT NULL,
  created_by          UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Learning Exercises & Test Cases
CREATE TABLE IF NOT EXISTS exercises (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                TEXT NOT NULL UNIQUE,
  title               TEXT NOT NULL,
  difficulty          TEXT NOT NULL CHECK (difficulty IN ('Beginner', 'Intermediate', 'Advanced')),
  prompt              TEXT NOT NULL,
  starter_code        TEXT NOT NULL,
  tests_json          JSONB NOT NULL DEFAULT '[]'::jsonb
);

-- D5/D6: Compile Jobs, Results & Diagnostics
CREATE TABLE IF NOT EXISTS compile_jobs (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id          TEXT NOT NULL UNIQUE,
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id          UUID REFERENCES projects(id) ON DELETE SET NULL,
  user_id             UUID REFERENCES users(id) ON DELETE SET NULL,
  entry_file          TEXT NOT NULL DEFAULT 'main.c',
  source_snapshot     TEXT NOT NULL,
  stdin_text          TEXT NOT NULL DEFAULT '',
  compiler_mode       TEXT NOT NULL DEFAULT 'builtin_js_sandbox',
  status              TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'compile_error', 'runtime_error', 'time_limit', 'failed')),
  stdout_text         TEXT NOT NULL DEFAULT '',
  stderr_text         TEXT NOT NULL DEFAULT '',
  exit_code           INTEGER,
  diagnostics_json    JSONB NOT NULL DEFAULT '[]'::jsonb,
  tokens_count        INTEGER NOT NULL DEFAULT 0,
  ast_summary_json    JSONB NOT NULL DEFAULT '{}'::jsonb,
  ir_text             TEXT NOT NULL DEFAULT '',
  compile_ms          INTEGER NOT NULL DEFAULT 0,
  exec_ms             INTEGER NOT NULL DEFAULT 0,
  steps_executed      INTEGER NOT NULL DEFAULT 0,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at        TIMESTAMPTZ
);

-- D7: Usage Metering Ledger
CREATE TABLE IF NOT EXISTS usage_records (
  id                  BIGSERIAL PRIMARY KEY,
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  job_id              UUID REFERENCES compile_jobs(id) ON DELETE SET NULL,
  metric_type         TEXT NOT NULL CHECK (metric_type IN ('compile_run', 'credit_refund', 'storage_bytes')),
  amount              INTEGER NOT NULL,
  billing_period      TEXT NOT NULL,
  note                TEXT NOT NULL DEFAULT '',
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- D8b: Billing Subscriptions & Idempotent Webhook Events
CREATE TABLE IF NOT EXISTS billing_invoices (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_code           TEXT NOT NULL REFERENCES plans(code),
  amount_cents        INTEGER NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('paid', 'open', 'void')),
  provider_ref        TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS webhook_events (
  event_id            TEXT PRIMARY KEY,
  provider            TEXT NOT NULL,
  event_type          TEXT NOT NULL,
  payload_json        JSONB NOT NULL,
  processed_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- D9: Append-Only Audit Events
CREATE TABLE IF NOT EXISTS audit_events (
  id                  BIGSERIAL PRIMARY KEY,
  tenant_id           UUID,
  actor_user_id       UUID REFERENCES users(id) ON DELETE SET NULL,
  action              TEXT NOT NULL,
  entity_type         TEXT NOT NULL,
  entity_id           TEXT,
  request_id          TEXT,
  meta                JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- D10: Platform Settings & Global Kill-Switch
CREATE TABLE IF NOT EXISTS platform_settings (
  key                 TEXT PRIMARY KEY,
  value_json          JSONB NOT NULL,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Tenant-scoped compound indexes
CREATE INDEX IF NOT EXISTS idx_projects_tenant ON projects(tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_files_tenant_proj ON source_files(tenant_id, project_id);
CREATE INDEX IF NOT EXISTS idx_jobs_tenant ON compile_jobs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_tenant_period ON usage_records(tenant_id, billing_period);
CREATE INDEX IF NOT EXISTS idx_audit_tenant ON audit_events(tenant_id, id DESC);
