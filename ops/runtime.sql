-- Run with psql as the database owner after migration, in a dedicated cluster.
\set ON_ERROR_STOP on
\getenv app_password APP_DB_PASSWORD
BEGIN;
SELECT 'CREATE ROLE fo_runtime LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='fo_runtime')
\gexec
ALTER ROLE fo_runtime WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'app_password';
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO fo_runtime;
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM fo_runtime;
GRANT SELECT, INSERT ON "AuditLog", "Household", "Account", "Member", "Holding", "Price" TO fo_runtime;
GRANT SELECT ON "Entity" TO fo_runtime;
GRANT SELECT, INSERT, UPDATE ON "User", "InviteToken", "Document", "Instrument", "Valuation" TO fo_runtime;
GRANT SELECT, INSERT, DELETE ON "Session" TO fo_runtime;
COMMIT;
