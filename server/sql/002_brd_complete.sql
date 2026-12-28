-- CodeForge Migration 002: Abuse/Support Tickets + Retention & Auth Indexes
CREATE TABLE IF NOT EXISTS abuse_reports (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID REFERENCES tenants(id) ON DELETE SET NULL,
  reporter_id     UUID REFERENCES users(id) ON DELETE SET NULL,
  category        TEXT NOT NULL DEFAULT 'support' CHECK (category IN ('abuse', 'security', 'bug', 'billing', 'support')),
  subject         TEXT NOT NULL,
  details         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'actioned', 'dismissed')),
  resolution_note TEXT,
  reviewed_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_abuse_status ON abuse_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_verify ON users(verify_token) WHERE verify_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_reset ON users(reset_token) WHERE reset_token IS NOT NULL;
