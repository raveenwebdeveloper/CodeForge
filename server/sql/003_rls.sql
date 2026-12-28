-- CodeForge Migration 003: PostgreSQL Row-Level Security (RLS) Defense-in-Depth
-- Safe policy: enforces tenant_id isolation whenever app.current_tenant_id is set on a session/transaction,
-- while permitting platform control-plane / pool queries when unset.

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'projects',
    'source_files',
    'file_snapshots',
    'compile_jobs',
    'usage_records',
    'billing_invoices'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format(
      $pol$
        CREATE POLICY tenant_isolation_policy ON %I
        USING (
          COALESCE(current_setting('app.current_tenant_id', true), '') = ''
          OR tenant_id::text = current_setting('app.current_tenant_id', true)
        )
        WITH CHECK (
          COALESCE(current_setting('app.current_tenant_id', true), '') = ''
          OR tenant_id::text = current_setting('app.current_tenant_id', true)
        )
      $pol$,
      tbl
    );
  END LOOP;
END $$;
