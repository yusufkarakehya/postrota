-- The application role. infrastructure/postgres/init.sh gives it a password;
-- on managed PostgreSQL run: ALTER ROLE postrota_app LOGIN PASSWORD '...';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postrota_app') THEN
    CREATE ROLE postrota_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO postrota_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO postrota_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO postrota_app;

-- Reference data is changed by the setup script only.
REVOKE INSERT, UPDATE, DELETE ON roles, permissions, role_permissions FROM postrota_app;
-- Audit logs are append-only for the application.
REVOKE UPDATE, DELETE ON audit_logs FROM postrota_app;
-- Prisma's own table does not exist when it replays migrations in a shadow database.
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON _prisma_migrations FROM postrota_app;
  END IF;
END $$;

-- New tenant tables must call this in their migration. A test fails if one is missed.
CREATE FUNCTION enable_tenant_isolation(table_name regclass, tenant_column text DEFAULT 'organizationId')
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', table_name);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', table_name);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s USING (
       (SELECT current_setting(''app.system'', true)) = ''on''
       OR %I = (SELECT NULLIF(current_setting(''app.org_id'', true), '''')::uuid)
     )', table_name, tenant_column);
END $$;

SELECT enable_tenant_isolation('organizations', 'id');

SELECT enable_tenant_isolation(format('public.%I', c.table_name)::regclass)
FROM information_schema.columns c
JOIN information_schema.tables t USING (table_schema, table_name)
WHERE c.table_schema = 'public' AND c.column_name = 'organizationId' AND t.table_type = 'BASE TABLE';
