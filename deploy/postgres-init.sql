-- One-time database setup for the TallyBridge cloud (run as a PostgreSQL superuser).
-- tallybridge: the login the cloud uses. It owns the tables and has BYPASSRLS for the cloud's own
--   cross-company work (sign-in, the relay, the operator portal). Every company-scoped query runs
--   as `app` (SET LOCAL ROLE app), which has no BYPASSRLS, so row-level security applies there.
-- app: no login; the cloud switches to it inside each company transaction.
-- Change the password (or use your platform's secret manager) before production.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN CREATE ROLE app NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tallybridge') THEN
    CREATE ROLE tallybridge LOGIN BYPASSRLS PASSWORD 'change-me';
  END IF;
END $$;
GRANT app TO tallybridge;
CREATE DATABASE tallybridge OWNER tallybridge;
